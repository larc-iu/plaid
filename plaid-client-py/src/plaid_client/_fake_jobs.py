"""The jobs of a server, in memory: ``client.jobs`` of a ``FakeClient``
(``plaid_client.testing``)."""

import copy
import itertools
import json
import time
from datetime import datetime, timezone

from plaid_client import client as _client
from plaid_client.http import PlaidAPIError, segment
from plaid_client.ids import uuid7
from plaid_client.transforms import transform_request, transform_response

# Core's job constants (plaid.sql.job), as the fake jobs keep them.
_JOB_APPS = ('igt',)
_JOB_ACTIVE = ('waiting', 'running', 'stopping')
_JOB_FINAL = ('done', 'cancelled', 'failed')
_JOB_LEASE_S = 120
#: core's ``resumes-max``: how many times a lapsed job is taken up again (S3-3)
_JOB_RESUMES_MAX = 10
_JOB_HEARTBEAT_S = 30
_JOB_DOCUMENTS_MAX = 500
_JOB_INSTRUCTIONS_MAX_CHARS = 2000
_JOB_SETUP_MAX_CHARS = 4000
_JOB_WORKER_SETTINGS_MAX_CHARS = 2000
_JOB_REPORT_MAX_BYTES = 1000000
_JOB_ANALYSIS_MAX_CHARS = 4000
_JOB_DECISIONS_PER_CALL = 1000
#: The form of a job's piece summaries among its decisions, the one core reads by name.
_JOB_PIECE_FORM = ' piece'
_JOB_SKIPPED_PER_DOCUMENT = 500
_JOB_COUNT_KEYS = ('translations', 'refreshed', 'words', 'links', 'entries', 'changed', 'proposed', 'changes',
                   'deletions', 'repeated', 'skipped_more', 'analyzed', 'peoples_values_changed', 'text_changes',
                   'peoples_outside', 'words_added', 'tokens_changed', 'too_long_more')


def _composed(value):
    """``value`` with every string in it, keys too, composed (NFC), as core
    composes every string of a request body."""
    import unicodedata
    if isinstance(value, str):
        return unicodedata.normalize('NFC', value)
    if isinstance(value, dict):
        return {_composed(k): _composed(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_composed(v) for v in value]
    return value


def _now_iso():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def _undo_answer(summary):
    """An undo's summary as core answers it: ``skipped_unreadable``, the rows
    left in documents or vocabularies the caller cannot read, counted and
    never named, 0 unless the given summary says (S9-3)."""
    if not isinstance(summary, dict):
        return summary
    return {**summary, 'skipped_unreadable': summary.get('skipped_unreadable', 0)}


class _FakeJobs:
    """``client.jobs`` of a ``FakeClient``: the jobs of the server, in memory,
    under core's state rules (CONTRACT 3 of the jobs round), so a job worker
    runs with no core. Every call answers as the real client hands the
    answer back (snake_case, no ``job/``) and refuses as core does, with the
    same status, ``error`` and ``code``.

    The knobs a test sets:

    - ``now``: the clock, a function answering seconds (``time.time``). A
      lease lapses ``JOB_LEASE_S`` (120) seconds after the last heartbeat.
    - ``user``: who the calls are made as, the starter of a job ``create``
      makes and the account a ``claim`` records.
    - ``can_write(user_id, project_id)``: whether the starter still writes
      the project (always, unless set). ``claim`` and ``heartbeat`` ask it,
      and settle the job ``failed``, ``starter-access``, when it says no.
    - ``model_load``: ``{pool: {'in_flight', 'last_finished_at'}}``, what
      ``model_busy`` answers (no load for a pool not named).
    - ``hidden_projects``: projects being deleted. ``claim`` passes their jobs
      over, and a worker call on one answers 404.

    A project's documents are the fixture's (``documents``, or a project of
    ``projects``), and a document row's ``name`` is read from them, None once
    the document is gone. Roles are not modelled beyond ``can_write``: any
    caller may create, cancel or call a worker route, and an unknown job is
    the admin's 404. Every call is kept in ``calls`` as ``(method, payload)``,
    apart from the client's own log, so a heartbeat thread does not mix into
    the writes a test reads. A batch's ``jobs`` is the client's: the worker's
    calls go over the wire from a batch, and a test of the worker does not
    start a job on one."""

    def __init__(self, client):
        self._client = client
        self.now = time.time
        self.user = 'user@example.com'
        self.can_write = lambda user_id, project_id: True
        self.model_load = {}
        self.hidden_projects = set()
        #: (method, payload) for each call, in order
        self.calls = []
        #: job id -> the stored job, its rows under ``documents``
        self.rows = {}
        #: job id -> {(form, key): decision row}
        self.decision_rows = {}
        self._seen = {'seen_at': None, 'model': None, 'settings': None}
        self._seq = itertools.count()
        self._tokens = itertools.count(1)

    # -- helpers --
    def _iso(self, seconds=None):
        at = self.now() if seconds is None else seconds
        return datetime.fromtimestamp(at, timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')

    def _refuse(self, status, method, path, error, **extra):
        url = f'{self._client.base_url}{path}'
        return PlaidAPIError(f'HTTP {status} {error} at {url}', status=status, url=url, method=method,
                             response_data={'error': error, **extra})

    def _documents_of(self, project_id):
        path = f'/api/v1/projects/{segment(project_id)}/documents'
        docs = self._client._project(project_id, path)['documents']
        docs = docs.values() if isinstance(docs, dict) else docs
        return {d.get('id'): d for d in docs}

    def _live_lease(self, job):
        return (job['state'] in ('running', 'stopping') and job['heartbeat_s_at'] is not None
                and self.now() - job['heartbeat_s_at'] < _JOB_LEASE_S)

    def _shape(self, job, *, documents=True, report=True):
        out = {k: copy.deepcopy(v) for k, v in job.items()
               if k not in ('documents', 'report', 'heartbeat_s_at', 'seq', 'core_failed', 'resumes',
                            'worker_id', 'worker_user')}
        out['lease_s'] = _JOB_LEASE_S
        out['lapsed'] = job['state'] in ('running', 'stopping') and not self._live_lease(job)
        out['ahead'] = (sum(1 for j in self.rows.values()
                            if j['state'] in _JOB_ACTIVE and j['seq'] < job['seq'])
                        if job['state'] == 'waiting' else None)
        if documents:
            try:
                live = self._documents_of(job['project'])
            except PlaidAPIError:
                live = {}
            out['documents'] = [{**copy.deepcopy(row), 'name': (live.get(row['document_id']) or {}).get('name')}
                                for row in job['documents']]
        if report:
            out['report'] = copy.deepcopy(job['report'])
        return out

    def _job(self, job_id, method, path):
        """The job a worker route names: 404 for one unknown or in a project
        being deleted."""
        job = self.rows.get(job_id)
        if job is None or job['project'] in self.hidden_projects:
            raise self._refuse(404, method, path, 'Job not found')
        return job

    def _held(self, job_id, worker_id, method, path):
        job = self._job(job_id, method, path)
        if job['worker_id'] != worker_id:
            raise self._refuse(409, method, path, 'Another worker holds this job.', code='job-taken')
        return job

    def _working(self, job_id, worker_id, method, path):
        """The job a document row or decision names: ``_held``'s refusals,
        and 409 ``job-finished`` once it has ended, apart from a job core
        failed whose report the worker has not sent yet."""
        job = self._held(job_id, worker_id, method, path)
        if job['state'] in _JOB_FINAL and not (job['core_failed'] and job['report'] is None):
            raise self._refuse(409, method, path, 'This job has ended.', code='job-finished')
        return job

    def _report_from_rows(self, job, stopped):
        """The report core writes itself, from the document rows."""
        rows = [copy.deepcopy(r) for r in job['documents']]
        for r in rows:
            if r['state'] != 'done' or (r['counts'] or {}).get('matched') == 0:
                # The checks list a document's sentences too long before any
                # work: none counts where the job did not get to it.
                r['skipped'] = [s for s in r['skipped'] if s.get('reason') != 'too-long']
                r['counts'] = {k: v for k, v in (r['counts'] or {}).items() if k != 'too_long_more'}
        sums = {k: sum((r['counts'] or {}).get(k, 0) for r in rows) for k in _JOB_COUNT_KEYS}
        skipped = [s for r in rows for s in r['skipped']]

        def skips(reason):
            return sum(1 for s in skipped if s.get('reason') == reason)

        return {
            'state': job['state'], 'reason': job['reason'], 'instructions': job['instructions'],
            'started_by': job['started_by'], 'model': job['model'],
            'started_at': job['started_at'], 'finished_at': job['finished_at'],
            'paused_for_people_s': None, 'paused_for_model_s': None, 'stopped': stopped,
            'totals': {
                'documents_done': sum(1 for r in rows if r['state'] == 'done'),
                'documents_in_use': sum(1 for r in rows if r['state'] == 'in-use'),
                'documents_gone': sum(1 for r in rows if r['state'] == 'gone'),
                'documents_not_reached': sum(1 for r in rows
                                             if r['state'] not in ('done', 'in-use', 'gone')),
                # The sentences written in, as the worker counts them.
                'sentences': sums['analyzed'],
                **{k: sums[k] for k in ('translations', 'refreshed', 'words', 'links', 'entries')},
                'skipped_too_long': skips('too-long'), 'skipped_failed': skips('failed'),
                'skipped_changed': skips('changed'), 'skipped_interrupted': skips('interrupted'),
                'skipped_no_answer': skips('no-answer'),
                'skipped_more': sums['skipped_more'], 'changed': sums['changed'], 'proposed': sums['proposed'],
                'changes': sums['changes'], 'deletions': sums['deletions'], 'repeated': sums['repeated'],
                'peoples_values_changed': sums['peoples_values_changed'] + sums['peoples_outside'],
                'text_changes': sums['text_changes'],
                **{k: sums[k] for k in ('peoples_outside', 'words_added', 'tokens_changed', 'too_long_more')}},
            'documents': [{k: copy.deepcopy(r[k]) for k in
                           ('document_id', 'state', 'sentences', 'targets', 'done', 'counts',
                            'skipped', 'gloss_group', 'harmonize_group')} for r in rows],
            'harmonize': {'changed': [], 'left': [], 'changed_more': 0, 'left_more': 0},
            'entries': {'created': [], 'unlinked': [], 'created_more': 0, 'unlinked_more': 0, 'lexicons': []},
        }

    def _settle_rows(self, job):
        """Every end, whoever decides it: the rows the job did not finish
        are ``not-reached``."""
        for row in job['documents']:
            if row['state'] in ('waiting', 'working', 'deferred'):
                row.update(state='not-reached', updated_at=self._iso())

    def _end(self, job, state, reason, *, stopped=_client._UNSET):
        """Settle a job as core does when core decides the end: a final
        state, its time, the worker's line cleared, the rows settled, and
        when ``stopped`` is given, the report core writes from the rows."""
        job.update(state=state, reason=reason, finished_at=self._iso(), message=None,
                   current_document=None, waiting_for=None)
        self._settle_rows(job)
        if stopped is not _client._UNSET:
            job['report'] = self._report_from_rows(job, stopped)

    # -- a person's calls --
    def create(self, project_id, app, instructions, documents=None, *, id=None, setup=None):
        path = f'/api/v1/projects/{segment(project_id)}/jobs'
        self.calls.append(('create', {'project_id': project_id, 'app': app, 'instructions': instructions,
                                      'documents': None if documents is None else list(documents), 'id': id,
                                      'setup': copy.deepcopy(setup)}))
        live = self._documents_of(project_id)
        if app not in _JOB_APPS:
            raise self._refuse(400, 'POST', path, f'Unknown app: {app}.')
        # core checks the setup before the instructions
        if setup is not None:
            if not isinstance(setup, dict):
                raise self._refuse(400, 'POST', path, 'setup: give a JSON object.')
            # core composes every string of a body (NFC), then counts the
            # characters of the compact JSON text it stores
            setup = _composed(setup)
            n = len(json.dumps(setup, ensure_ascii=False, separators=(',', ':')))
            if n > _JOB_SETUP_MAX_CHARS:
                raise self._refuse(400, 'POST', path, f'The setup is {n:,} characters as JSON. '
                                                      f"A job's setup is at most {_JOB_SETUP_MAX_CHARS:,}.")
        if not (instructions or '').strip():
            raise self._refuse(400, 'POST', path, 'instructions: say what the job is to do.')
        if len(instructions) > _JOB_INSTRUCTIONS_MAX_CHARS:
            raise self._refuse(400, 'POST', path, f'The instructions are {len(instructions):,} characters. '
                                                  f"A job's instructions are at most {_JOB_INSTRUCTIONS_MAX_CHARS:,}.")
        if documents is not None:
            if not documents:
                raise self._refuse(400, 'POST', path,
                                   'documents: give at least one document, or leave them out for all.')
            documents = list(dict.fromkeys(documents))
            outside = sum(1 for d in documents if d not in live)
            if outside == 1:
                raise self._refuse(400, 'POST', path, 'documents: 1 is not a document of this project.')
            if outside:
                raise self._refuse(400, 'POST', path, f'documents: {outside} are not documents of this project.')
            if len(documents) > _JOB_DOCUMENTS_MAX:
                raise self._refuse(400, 'POST', path, f'A job takes at most {_JOB_DOCUMENTS_MAX} documents. '
                                                      f'This one names {len(documents):,}.')
        if documents is None:
            if not live:
                raise self._refuse(400, 'POST', path, 'This project has no documents.')
            documents = [d for d, _ in sorted(live.items(), key=lambda kv: (kv[1].get('name') or '', kv[0]))]
        for other in self.rows.values():
            if other['project'] == project_id and other['state'] in _JOB_ACTIVE:
                raise self._refuse(409, 'POST', path, 'This project already has a job.', code='job-active',
                                   job=other['id'])
        if id is not None and id in self.rows:
            raise self._refuse(409, 'POST', path, 'id-taken', deleted=False)
        job_id = id or str(uuid7())
        at = self._iso()
        self.rows[job_id] = {
            'id': job_id, 'project': project_id, 'app': app,
            'instructions': instructions,
            'started_by': self.user, 'started_by_name': self.user.split('@')[0],
            'state': 'waiting', 'phase': None, 'reason': None, 'message': None, 'waiting_for': None,
            'current_document': None, 'cancelled_by': None, 'model': None,
            'created_at': at, 'started_at': None, 'heartbeat_at': None, 'finished_at': None,
            'documents': [{'document_id': d, 'position': i, 'state': 'waiting', 'sentences': None,
                           'targets': None, 'done': None, 'last_sentence': None, 'defers': 0,
                           'counts': {}, 'skipped': [], 'gloss_group': None, 'harmonize_group': None,
                           'updated_at': at} for i, d in enumerate(documents)],
            'report': None,
            'heartbeat_s_at': None, 'seq': next(self._seq), 'worker_id': None, 'worker_user': None,
            'core_failed': False,
        }
        if setup is not None:
            # kept as core keeps it, and read back as the wire gives it
            self.rows[job_id]['setup'] = transform_response(transform_request(copy.deepcopy(setup)))
        return self._shape(self.rows[job_id])

    def list(self, project_id):
        """A project's jobs, newest first, each without documents and report
        and with ``document_count``."""
        self.calls.append(('list', {'project_id': project_id}))
        self._client._project(project_id, f'/api/v1/projects/{segment(project_id)}/jobs')
        jobs = sorted((j for j in self.rows.values() if j['project'] == project_id),
                      key=lambda j: j['seq'], reverse=True)
        return [{**self._shape(j, documents=False, report=False), 'document_count': len(j['documents'])}
                for j in jobs]

    def list_page(self, project_id, *, limit=None, cursor=None):
        """One page, as the envelope the real client hands back. The cursor
        is opaque to a caller, so here it is the index the next page starts at."""
        rows = self.list(project_id)
        start = int(cursor or 0)
        end = start + (limit or 100)
        return {'entries': rows[start:end], 'next_cursor': str(end) if end < len(rows) else None}

    def iter_pages(self, project_id, *, page_size=1000):
        rows = self.list(project_id)
        for start in range(0, len(rows), page_size):
            yield rows[start:start + page_size]

    def get(self, job_id):
        self.calls.append(('get', {'job_id': job_id}))
        job = self._job(job_id, 'GET', f'/api/v1/jobs/{segment(job_id)}')
        # As core's: History holds a write under a group the job's rows name.
        groups = {g for r in job['documents'] for g in (r.get('gloss_group'), r.get('harmonize_group')) if g}
        return {**self._shape(job), 'wrote': bool(groups & getattr(self._client, 'written_groups', set()))}

    def pieces(self, job_id):
        """What the job has done so far, newest first: its decision rows of
        the form ``" piece"``, each ``{seq, piece}`` with the row's JSON read
        back as the wire gives it."""
        self.calls.append(('pieces', {'job_id': job_id}))
        self._job(job_id, 'GET', f'/api/v1/jobs/{segment(job_id)}/pieces')
        rows = [r for (form, _k), r in self.decision_rows.get(job_id, {}).items() if form == _JOB_PIECE_FORM]
        return [{'seq': r['key'], 'piece': transform_response(json.loads(r['analysis']))}
                for r in sorted(rows, key=lambda r: r['key'], reverse=True)]

    def pieces_page(self, job_id, *, limit=None, cursor=None):
        """One page, as the envelope the real client hands back. Keyset, as
        core's: the cursor is the last number of the page before, so a row
        added between two pages (newer, so above it) is never read twice."""
        rows = [r for r in self.pieces(job_id) if cursor is None or r['seq'] < cursor]
        page = rows[:limit or 100]
        return {'entries': page, 'next_cursor': page[-1]['seq'] if len(page) < len(rows) else None}

    def active(self, project_id):
        self.calls.append(('active', {'project_id': project_id}))
        for job in self.rows.values():
            if job['project'] == project_id and job['state'] in _JOB_ACTIVE:
                return self._shape(job, report=False) | {'report': None}
        return None

    def cancel(self, job_id):
        path = f'/api/v1/jobs/{segment(job_id)}/cancel'
        self.calls.append(('cancel', {'job_id': job_id}))
        job = self._job(job_id, 'POST', path)
        if job['state'] in _JOB_FINAL:
            raise self._refuse(409, 'POST', path, 'This job has ended.', code='job-finished')
        if job['cancelled_by'] is None:
            job['cancelled_by'] = self.user
        if job['state'] == 'waiting':
            self._end(job, 'cancelled', 'cancelled')
        elif not self._live_lease(job):
            self._end(job, 'cancelled', 'cancelled', stopped='without-worker')
        else:
            job['state'] = 'stopping'
        return self._shape(job)

    def undo(self, job_id, *, dry_run=False):
        """Core's undo of a whole job: refused 409 while the job is waiting,
        running or stopping, else answered with the client's ``undo_summary``
        (the fake applies nothing), recorded dry or not."""
        path = f'/api/v1/jobs/{segment(job_id)}/undo'
        self.calls.append(('undo', {'job_id': job_id, 'dry_run': dry_run}))
        job = self._job(job_id, 'POST', path)
        if job['state'] not in _JOB_FINAL:
            raise self._refuse(409, 'POST', path, 'This job has not ended. A job is undone once it has stopped.')
        summary = _undo_answer(self._client.undo_summary)
        # As core's read: the job stands undone once an undo wrote something,
        # and the undo is final (``audit.undo`` refuses its operation).
        if not dry_run and summary and summary.get('operation'):
            job['undone'] = {'operation': summary['operation'],
                             'time': _now_iso(),
                             'user': self.user}
        return summary

    def worker(self):
        self.calls.append(('worker', {}))
        return {**self._seen, 'instructions_max_chars': _JOB_INSTRUCTIONS_MAX_CHARS, 'documents_max': _JOB_DOCUMENTS_MAX}

    # -- the worker's calls --
    def claim(self, worker_id, model, apps, *, settings=None):
        self.calls.append(('claim', {'worker_id': worker_id, 'model': model, 'apps': list(apps),
                                     **({'settings': settings} if settings is not None else {})}))
        if settings is not None:
            # as core checks a claim's settings, before it notes the worker
            path = '/api/v1/jobs/claim'
            if not isinstance(settings, dict):
                raise self._refuse(400, 'POST', path, 'settings: give a JSON object.')
            settings = _composed(settings)
            n = len(json.dumps(settings, ensure_ascii=False, separators=(',', ':')))
            if n > _JOB_WORKER_SETTINGS_MAX_CHARS:
                raise self._refuse(400, 'POST', path, f'The settings are {n:,} characters as JSON. '
                                                      f"A worker's settings are at most "
                                                      f'{_JOB_WORKER_SETTINGS_MAX_CHARS:,}.')
        self._seen = {'seen_at': self._iso(), 'model': model, 'settings': settings}
        if any(self._live_lease(j) for j in self.rows.values()):
            return None
        while True:
            pool = sorted((j for j in self.rows.values()
                           if j['app'] in apps and j['project'] not in self.hidden_projects),
                          key=lambda j: j['seq'])
            job = (next((j for j in pool if j['state'] in ('running', 'stopping')), None)
                   or next((j for j in pool if j['state'] == 'waiting'), None))
            if job is None:
                return None
            if not self.can_write(job['started_by'], job['project']):
                self._end(job, 'failed', 'starter-access', stopped=None)
                continue
            if job['state'] != 'waiting' and job.get('resumes', 0) >= _JOB_RESUMES_MAX:
                # Taken up again too often (S3-3): ended as core ends it.
                if job['state'] == 'stopping':
                    self._end(job, 'cancelled', 'cancelled', stopped='without-worker')
                else:
                    self._end(job, 'failed', 'worker-lost', stopped=None)
                continue
            break
        if job['state'] != 'waiting':
            job['resumes'] = job.get('resumes', 0) + 1
        if job['state'] != 'stopping':
            job['state'] = 'running'
        job.update(worker_id=worker_id, worker_user=self.user, model=model,
                   heartbeat_at=self._iso(), heartbeat_s_at=self.now())
        if job['started_at'] is None:
            job['started_at'] = job['heartbeat_at']
        return {'job': self._shape(job), 'token': f'job-token-{next(self._tokens)}',
                'heartbeat_s': _JOB_HEARTBEAT_S}

    def heartbeat(self, job_id, worker_id, *, phase=_client._UNSET, message=_client._UNSET,
                  waiting_for=_client._UNSET, current_document=_client._UNSET):
        path = f'/api/v1/jobs/{segment(job_id)}/heartbeat'
        fields = {k: v for k, v in (('phase', phase), ('message', message), ('waiting_for', waiting_for),
                                    ('current_document', current_document)) if v is not _client._UNSET}
        self.calls.append(('heartbeat', {'job_id': job_id, 'worker_id': worker_id, **fields}))
        job = self._held(job_id, worker_id, 'POST', path)
        self._seen['seen_at'] = self._iso()
        lost = self._refuse(409, 'POST', path,
                            'The person who started this job can no longer write in this project.',
                            code='job-failed', reason='starter-access')
        if job['core_failed'] and job['report'] is None:
            raise lost
        if job['state'] in _JOB_FINAL:
            raise self._refuse(409, 'POST', path, 'This job has ended.', code='job-finished')
        if not self.can_write(job['started_by'], job['project']):
            self._end(job, 'failed', 'starter-access')
            job['core_failed'] = True
            raise lost
        # Measured as core's schema measures a string: in UTF-16 units.
        if len((fields.get('message') or '').encode('utf-16-le')) // 2 > 300:
            raise self._refuse(400, 'POST', path, 'message: at most 300 characters.')
        if fields.get('phase') not in (None, 'checking', 'planning', 'working', 'harmonizing', 'reporting'):
            raise self._refuse(400, 'POST', path, f"Unknown phase: {fields['phase']}.")
        if fields.get('waiting_for') not in (None, 'people', 'model'):
            raise self._refuse(400, 'POST', path, f"Unknown waiting-for: {fields['waiting_for']}.")
        job.update(fields)
        job.update(heartbeat_at=self._iso(), heartbeat_s_at=self.now())
        return {'state': job['state'], 'token': f'job-token-{next(self._tokens)}', 'lease_s': _JOB_LEASE_S}

    def update_document(self, job_id, document_id, worker_id, *, state=_client._UNSET,
                        sentences=_client._UNSET, targets=_client._UNSET, done=_client._UNSET,
                        last_sentence=_client._UNSET, defers=_client._UNSET, counts=_client._UNSET,
                        skipped=_client._UNSET, gloss_group=_client._UNSET,
                        harmonize_group=_client._UNSET):
        path = f'/api/v1/jobs/{segment(job_id)}/documents/{segment(document_id)}'
        fields = {k: copy.deepcopy(v) for k, v in (
            ('state', state), ('sentences', sentences), ('targets', targets), ('done', done),
            ('last_sentence', last_sentence), ('defers', defers), ('counts', counts),
            ('skipped', skipped), ('gloss_group', gloss_group), ('harmonize_group', harmonize_group))
            if v is not _client._UNSET}
        self.calls.append(('update_document', {'job_id': job_id, 'document_id': document_id,
                                               'worker_id': worker_id, **fields}))
        job = self._working(job_id, worker_id, 'PUT', path)
        row = next((r for r in job['documents'] if r['document_id'] == document_id), None)
        if row is None:
            raise self._refuse(404, 'PUT', path, 'Document not in job')
        if len(fields.get('skipped') or []) > _JOB_SKIPPED_PER_DOCUMENT:
            raise self._refuse(400, 'PUT', path, f'skipped: at most {_JOB_SKIPPED_PER_DOCUMENT} sentences.')
        row.update(fields, updated_at=self._iso())
        return self._shape(job)['documents'][row['position']]

    def finish(self, job_id, worker_id, state, report, reason=None):
        path = f'/api/v1/jobs/{segment(job_id)}/finish'
        self.calls.append(('finish', {'job_id': job_id, 'worker_id': worker_id, 'state': state,
                                      'reason': reason, 'report': copy.deepcopy(report)}))
        job = self._held(job_id, worker_id, 'POST', path)
        now = job['state']
        allowed = {'done': now == 'running',
                   'cancelled': now in ('running', 'stopping'),
                   'failed': now in ('running', 'stopping')
                   or (now == 'failed' and job['core_failed'] and job['report'] is None)}
        if not allowed.get(state):
            raise self._refuse(409, 'POST', path, f'This job cannot end as {state} now.', code='job-state')
        # Measured as core measures it: the JSON with every character
        # written as itself (``plaid.sql.common/json-text``), in UTF-8.
        wire = json.dumps(transform_request(report), ensure_ascii=False, separators=(',', ':'))
        size = len(wire.encode('utf-8'))
        if size > _JOB_REPORT_MAX_BYTES:
            raise self._refuse(400, 'POST', path, f"The report is {size:,} bytes. "
                                                  f"A job's report is at most {_JOB_REPORT_MAX_BYTES:,}.")
        if reason is None:
            reason = {'cancelled': 'cancelled', 'failed': job['reason'] if job['core_failed'] else None}.get(state)
        # A job core failed keeps the time it failed, as core keeps it.
        at = job['finished_at'] if now == 'failed' else self._iso()
        job.update(state=state, reason=reason, finished_at=at, current_document=None, waiting_for=None)
        self._settle_rows(job)
        job['report'] = transform_response(json.loads(wire))
        return self._shape(job)

    def add_decisions(self, job_id, worker_id, decisions):
        path = f'/api/v1/jobs/{segment(job_id)}/decisions'
        self.calls.append(('add_decisions', {'job_id': job_id, 'worker_id': worker_id,
                                             'decisions': copy.deepcopy(list(decisions))}))
        self._working(job_id, worker_id, 'POST', path)
        if len(decisions) > _JOB_DECISIONS_PER_CALL:
            raise self._refuse(400, 'POST', path, f'decisions: at most {_JOB_DECISIONS_PER_CALL:,} in one call.')
        for i, d in enumerate(decisions):
            if len(d['key']) > 128:
                raise self._refuse(400, 'POST', path, f'decisions: the key of {i} is over 128 characters.')
            if len(d['analysis']) > _JOB_ANALYSIS_MAX_CHARS:
                raise self._refuse(400, 'POST', path, f'decisions: the analysis of {i} is over '
                                                      f'{_JOB_ANALYSIS_MAX_CHARS:,} characters.')
        rows = self.decision_rows.setdefault(job_id, {})
        for d in decisions:
            row = rows.setdefault((d['form'], d['key']), {
                'form': d['form'], 'key': d['key'], 'analysis': d['analysis'], 'count': 0,
                'first_document': d.get('document_id'), 'first_sentence': d.get('sentence_id')})
            row['count'] += d['count']

    def lookup_decisions(self, job_id, forms):
        path = f'/api/v1/jobs/{segment(job_id)}/decisions/lookup'
        self.calls.append(('lookup_decisions', {'job_id': job_id, 'forms': list(forms)}))
        self._job(job_id, 'POST', path)
        if not forms:
            raise self._refuse(400, 'POST', path, 'forms: give at least one form.')
        if len(forms) > _JOB_DECISIONS_PER_CALL:
            raise self._refuse(400, 'POST', path, f'forms: at most {_JOB_DECISIONS_PER_CALL} in one call.')
        rows = [r for r in self.decision_rows.get(job_id, {}).values() if r['form'] in set(forms)]
        return [dict(r) for r in sorted(rows, key=lambda r: (r['form'], -r['count'], r['key']))]

    def landed(self, job_id, refs):
        """The keys of the writes the job's starter made under each seed of
        ``refs`` that landed (the client's ``landed_writes``), as core reads
        them: from its audit log for a write it audits, and from its
        idempotency store, for a day, for any (``forget_answers``). The fake
        keeps no project for a write, so it answers the starter's writes in
        any project, as core's store does for that day."""
        path = f'/api/v1/jobs/{segment(job_id)}/landed'
        self.calls.append(('landed', {'job_id': job_id, 'refs': list(refs)}))
        job = self._job(job_id, 'POST', path)
        if not refs:
            raise self._refuse(400, 'POST', path, 'refs: give at least one.')
        if len(refs) > _JOB_DECISIONS_PER_CALL:
            raise self._refuse(400, 'POST', path, f'refs: at most {_JOB_DECISIONS_PER_CALL} in one call.')
        return sorted({w['key'] for w in self._client.landed_writes if w['key'].rsplit('.', 1)[0] in set(refs)
                       and w['user'] == job['started_by']
                       and (w['audited'] or not self._client.answers_forgotten)})

    def decisions(self, job_id):
        self.calls.append(('decisions', {'job_id': job_id}))
        self._job(job_id, 'GET', f'/api/v1/jobs/{segment(job_id)}/decisions')
        rows = self.decision_rows.get(job_id, {}).values()
        return [dict(r) for r in sorted(rows, key=lambda r: (r['form'], r['key']))]

    def model_busy(self, pool):
        path = '/api/v1/jobs/model-busy'
        self.calls.append(('model_busy', {'pool': pool}))
        if not pool:
            raise self._refuse(400, 'GET', path, 'pool: name a model pool.')
        load = self.model_load.get(pool) or {}
        return {'in_flight': load.get('in_flight', 0), 'last_finished_at': load.get('last_finished_at')}
