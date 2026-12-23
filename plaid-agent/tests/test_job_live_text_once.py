"""A sentence a job adds, on a real core that stops answering or whose worker
dies on the way: added once, and its words analysed by the piece after the
edit.

Runs on the session's core (``live.py``), or the one PLAID_TEST_URL names."""

import time
import types
import uuid

import plaid_client.http
import pytest
import requests

from fixtures import MGLOSS
from job_fixtures import Model, call, document, job_project, plan_row, reply, text_edits, use
from live import core_url, login, seed

from plaid_client import PlaidClient
from plaid_agent.core.agent import ModelConfig
from plaid_agent.core.job import Job, run_job
from plaid_agent.igt.job import AFTER_TEXT_LINE, IgtRunner
from plaid_agent.jobworker import count_chars
from test_job_live_after_text import WORKER, _morphemes

PLANS = ['selection', 'document']


class Crash(BaseException):
    """The worker's process dies here."""


class Wire:
    """Every request of the test, ``fault(method, path)`` answering for one:
    ``refuse`` (503, never sent), ``crash`` (sent, then the worker dies) or
    None."""

    def __init__(self, monkeypatch):
        self.fault, self.lock = None, None
        real = requests.Session.request

        def request(session, method, url, **kw):
            path = url.split('/api/v1')[-1].split('?')[0]
            if '/lock?new-lock-id=' in url:
                self.lock = lambda: real(session, 'DELETE', url.replace('new-lock-id', 'lock-id'), **kw)
            what = self.fault and self.fault(method.upper(), path)
            if what == 'refuse':
                r = requests.Response()
                r.status_code, r._content, r.url = 503, b'{"error":"busy"}', url
                r.headers['content-type'] = 'application/json'
                r.request = requests.Request(method, url).prepare()
                return r
            answer = real(session, method, url, **kw)
            if what == 'crash':
                raise Crash()
            return answer
        monkeypatch.setattr(requests.Session, 'request', request)
        monkeypatch.setattr(plaid_client.http, 'time', types.SimpleNamespace(**{**vars(time), 'sleep': lambda s: None}))


@pytest.fixture
def story(monkeypatch):
    """``run(plan, fault)``: the job, its worker started
    again after a crash; ``(finished, words, pieces)``."""
    text_edits(monkeypatch)
    wire, admin, made_ = Wire(monkeypatch), login(), []
    offset, waits = {'s': 3600.0}, []

    def run(plan, fault):
        email = f'job-once-{uuid.uuid4().hex[:8]}@example.org'
        admin.users.create(email, 'job-once-pass-1', False)
        writer = PlaidClient.login(core_url(), email, 'job-once-pass-1')
        s = seed(admin, job_project(), {'dA': document('dA', 'Alpha', [{'words': ['ka', 'ta']}, {'words': ['sa']}])},
                 {'v1': {'id': 'v1', 'name': 'Lexicon', 'project': 'p1', 'items': []}}, name=f'once {email[9:17]}')
        made_.append(s)
        admin.projects.add_writer(s.project_id, email)
        pieces = []

        def gloss(i, ref, form):
            return call(i, 'set_analysis', {'document': 'Alpha', 'ref': ref, 'morphemes': [
                {'form': form, 'fields': {'Morph Gloss': 'G' + form}}]})

        def answer(asked, n, kwargs):
            if 'Your piece' not in asked or n > 1:
                return reply('Done.')
            pieces.append('after' if AFTER_TEXT_LINE in asked else 'piece')
            assert len(pieces) < 9, 'the same piece without end'
            if pieces[-1] == 'after':
                return reply(calls=[gloss(1, 's3.w1', 'Fine'), gloss(2, 's3.w2', 'end')])
            calls = [gloss(1, 's1.w1', 'ka'), gloss(2, 's1.w2', 'ta'), gloss(3, 's2.w1', 'sa')]
            if 'append_text' in {t['function']['name'] for t in kwargs.get('tools') or []}:
                calls.append(call(4, 'append_text', {'document': 'Alpha', 'text': 'Fine end.'}))
            return reply(calls=calls)
        use(monkeypatch, Model(answer))
        made = writer.jobs.create(s.project_id, 'igt', 'Add Fine end and gloss everything.')
        claimed = admin.jobs.claim(WORKER, 'fake/m', ['igt'])
        assert claimed['job']['id'] == made['id']
        admin.jobs.add_decisions(made['id'], WORKER, [plan_row(plan, fills=('segmentation', MGLOSS), ids=s.ids)])

        def wait(seconds):
            offset['s'] += seconds
            waits.append(seconds)

        def work():
            job = Job(admin, {**claimed, 'job': {**claimed['job'], **admin.jobs.get(made['id'])}}, WORKER,
                      client_for=lambda token: PlaidClient(core_url(), token), model='fake/m', sleep=wait,
                      now=lambda: time.time() + offset['s'])
            job.rows = {d['document_id']: dict(d) for d in job.job['documents']}
            return run_job(job, IgtRunner(job, ModelConfig(model='fake/m', stream=False, max_steps=1000),
                                          count=count_chars, write_summary=False))
        wire.fault = lambda method, path: fault(method, path, pieces, waits)
        try:
            finished = work()
        except Crash:
            wire.fault = None
            wire.lock()  # it runs out
            offset['s'] += 200
            finished = work()
        wire.fault = None
        assert finished['state'] == 'done', finished.get('reason')
        return finished, _morphemes(admin, s), pieces
    yield run
    wire.fault = None
    for s in made_:
        s.delete()


@pytest.mark.parametrize('plan', PLANS)
@pytest.mark.parametrize('after', [('PATCH', '/texts/'), ('DELETE', '/lock')], ids=['landed', 'written'])
def test_a_worker_lost_after_the_sentence_landed_does_not_add_it_again(story, plan, after):
    hit = []

    def fault(method, path, pieces, waits):
        if any(p == 'after' for p in pieces) or not pieces or hit or method != after[0] or after[1] not in path:
            return None
        hit.append(path)
        return 'crash'
    finished, words, pieces = story(plan, fault)
    assert hit and [w for w, _ in words] == ['ka', 'ta', 'sa', 'Fine', 'end'], words
    assert all(len(m) == 1 for _, m in words[:3]), words
    assert finished['report']['totals']['words_added'] == 2


@pytest.mark.parametrize('plan', PLANS)
def test_added_words_are_analysed_after_the_write_of_the_piece_after_it_met_trouble(story, plan):
    """The piece after the edit has answered, and core then refuses one round
    of its write's calls (the lock let go)."""
    from_, refused = {}, []

    def fault(method, path, pieces, waits):
        if 'after' not in pieces or not (from_ or path.startswith('/tokens/')):
            return None
        from_.setdefault('waits', len(waits))
        if len(waits) > from_['waits'] or path.endswith(('/heartbeat', '/lock')):
            return None
        refused.append(path)
        return 'refuse'
    _, words, _ = story(plan, fault)
    assert refused
    assert [(w, [g for _, g in m]) for w, m in words] == [(w, [f'G{w}']) for w in ('ka', 'ta', 'sa', 'Fine', 'end')]
