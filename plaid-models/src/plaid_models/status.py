"""The status object the trainer publishes into a project's config, at
``config.igt.trainedModelsStatus``, for the app to show. Every member can
read project config, and only a maintainer (or an admin) can write it.

Its shape, version 1::

    {"version": 1,
     "checkedAt": "2026-12-12T03:20:41Z",   # when the trainer last wrote this status
     "fields": {
       "<gloss field's span layer id>": {
         "state": "ready",            # not-enough-data | training | ready | failed | off
         "reason": "kept-incumbent",  # optional, a code, never prose: kept-incumbent,
                                      # last-run-failed (ready), training-failed (failed)
         "eligibleSentences": 132,    # sentences a person analyzed or verified in every word
         "minimumSentences": 10,      # eligible sentences needed before training is tried
         "model": {                   # the model in use, when there is one
           "serviceId": "trained-<field id>",
           "plugin": "cwomp",
           "trainedAt": "2026-12-12T03:12:09Z",
           "trainSentences": 118,
           "heldOutSentences": 14,
           "wordAccuracy": 0.8125,    # on the held-out sentences shown here, when scored
           "heldOutWords": 96,        # what wordAccuracy is over
           "heldOutCorrectWords": 78, # of heldOutWords, the ones analyzed correctly
           "split": "document",       # or "sentence"
           "heldOutDocuments": ["<document id>", ...]   # with split "document" only
         }}}}

When a later candidate lost to the model in use, the held-out set, its
counts and the score are that comparison's: the score shown is always over
the held-out set shown. A project with no gloss field has no status key.

``checkedAt`` is not written on its own: a nightly pass that changes
nothing else writes nothing, to keep the audit log quiet. So it reads "as
of the last change": the status was true then and has not changed since,
and it is not the time of the last pass. A field that is off keeps its
``model`` block, the last model in use.

It changes only when a state or the model in use does, so a nightly pass
that changes nothing writes nothing (core leaves no audit row for a value
the key already holds, and the trainer does not send one).
"""

from typing import Dict, Iterable, Optional

from plaid_client.workflows.igt.config import read_igt, read_igt_namespace

from .planner import KEEP, MIN_SENTENCES
from .project import STATUS_KEY
from .split import DOCUMENT

STATUS_VERSION = 1
SERVICE_PREFIX = 'trained-'


def service_id_for(field_id: str) -> str:
    """The service id of the channel that serves a field's model. Core takes
    any string as a service id (a path segment, URL-encoded by the client),
    and a field's span layer id is unique across the server."""
    return SERVICE_PREFIX + field_id


def shown_run(records, project_id: str, field_id: str, active_run: Optional[dict]) -> Optional[dict]:
    """The model in use as the app is shown it. When a later candidate lost
    to it, the comparison scored it on that day's held-out set, and those
    scores and that held-out set are shown, so the score shown is always
    over the held-out set shown. Its own training count stays its own."""
    if not active_run:
        return None
    last = records.last_run(project_id, field_id, status='trained')
    if (last and last.get('decision') == KEEP and last.get('incumbent_run_id') == active_run['id']
            and last.get('incumbent_scores')):
        own = active_run.get('split') or {}
        return {**active_run, 'scores': last['incumbent_scores'],
                'split': {**(last.get('split') or {}), 'train': own.get('train')}}
    return active_run


def model_status(run: dict) -> dict:
    split = run.get('split') or {}
    scores = run.get('scores') or {}
    out = {
        'serviceId': service_id_for(run['field_id']),
        'plugin': run['plugin'],
        'trainedAt': run.get('finished_at'),
        'trainSentences': split.get('train'),
        'heldOutSentences': split.get('held_out'),
        'wordAccuracy': scores.get('word_accuracy'),
        'heldOutWords': scores.get('words'),
        'heldOutCorrectWords': scores.get('correct'),
        'split': split.get('unit'),
    }
    if split.get('unit') == DOCUMENT:
        out['heldOutDocuments'] = list(split.get('held_out_ids') or [])
    return out


def build_status(field_ids: Iterable[str], states: Dict[str, dict], active_runs: Dict[str, Optional[dict]]) -> dict:
    """The status of a project's gloss fields: ``states`` is the records'
    field state by field id, ``active_runs`` the run of the model in use."""
    fields = {}
    for fid in field_ids:
        st = states.get(fid) or {}
        entry = {'state': st.get('state') or 'not-enough-data'}
        if st.get('reason'):
            entry['reason'] = st['reason']
        if st.get('eligible') is not None:
            entry['eligibleSentences'] = st['eligible']
        entry['minimumSentences'] = MIN_SENTENCES
        run = active_runs.get(fid)
        if run:
            entry['model'] = model_status(run)
        fields[fid] = entry
    return {'version': STATUS_VERSION, 'fields': fields}


def published_status(project: dict) -> Optional[dict]:
    return read_igt(project.get('config'), STATUS_KEY)


def publish(client, project: dict, status: dict, checked_at: Optional[str] = None) -> bool:
    """Write ``status`` into the project's config unless it is there already.
    A status with no field is no status: a project that has none yet gets no
    key (the app shows its Models page only where the key is), and one that
    lost its last gloss field has the key removed. ``checked_at`` goes in
    as ``checkedAt`` with a write and is not compared (see above). Returns
    whether it wrote.
    ``project['config']`` is kept current."""
    if not status.get('fields'):
        if published_status(project) is None:
            return False
        client.projects.delete_config(project['id'], 'igt', STATUS_KEY, audit_message='Trained models: status')
        read_igt_namespace(project.get('config')).pop(STATUS_KEY, None)
        return True
    old = dict(published_status(project) or {})
    old.pop('checkedAt', None)
    if old == status:
        return False
    if checked_at:
        status = {**status, 'checkedAt': checked_at}
    client.projects.set_config(project['id'], 'igt', STATUS_KEY, status,
                               audit_message='Trained models: status')
    project.setdefault('config', {}).setdefault('igt', {})[STATUS_KEY] = status
    return True
