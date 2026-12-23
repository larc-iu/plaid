"""The project's read at the start of an approval or a turn fails: nothing was
written, the record says so, and the plan is still there to approve. And an
assistant that only applied another's plan leaves the conversation with it."""

import pytest

from fixtures import FakeClient
from plaid_agent.core import turn as turn_mod
from plaid_agent.core.agent import TurnResult
from plaid_client import PlaidAPIError
from test_service_flow import PLAN1, Helper, _request, _seed, _seed_plan, _service

OTHER = 'igt:assist:other'


def _fails_once(monkeypatch, target, name, also=None):
    real, left = getattr(target, name), [1]

    def call(*a, **k):
        if left[0]:
            left[0] -= 1
            raise PlaidAPIError('Internal server error', 500, 'http://x', 'GET')
        return real(*a, **k)
    monkeypatch.setattr(target, name, call)


def _approve(svc, client, rid):
    helper = Helper(request_id=rid)
    svc.process_request(_request(client, approve={'plan_id': PLAN1}), helper)
    return helper


@pytest.mark.parametrize('read', ['projects', 'guidelines'])
def test_an_approval_that_could_not_read_the_project_can_be_pressed_again(monkeypatch, read):
    client = FakeClient()
    store = _seed_plan(client)
    svc = _service()
    _fails_once(monkeypatch, getattr(client, read), 'get' if read == 'projects' else 'list')
    helper = _approve(svc, client, 'r9')
    assert helper.errors and helper.errors[0].startswith('Nothing was written. The project could not be read')
    conv, meta = store.load('c1')
    item = conv['display'][1]
    assert meta['pending'] is None and not item.get('status') and item['plan']['ops']
    assert item['refused']['message'] == helper.errors[0]
    assert not client.payloads('spans.create')
    again = _approve(svc, client, 'r10')
    assert not again.errors and again.done[0]['applied'] == 1
    assert client.payloads('spans.create'), 'the change is stored'
    assert store.load('c1')[0]['display'][1]['status'] == 'applied'


def test_a_server_away_for_the_read_and_for_the_record_leaves_the_plan_too(monkeypatch):
    client = FakeClient()
    store = _seed_plan(client)
    svc = _service()
    _fails_once(monkeypatch, client.projects, 'get')
    _fails_once(monkeypatch, svc, '_write')
    assert _approve(svc, client, 'r9').errors
    again = _approve(svc, client, 'r10')
    assert not again.errors and again.done[0]['applied'] == 1
    assert store.load('c1')[0]['display'][1]['status'] == 'applied'


def test_a_question_whose_project_could_not_be_read_ends_as_a_failed_turn(monkeypatch):
    client = FakeClient()
    store = _seed(client)
    _fails_once(monkeypatch, client.projects, 'get')
    helper = Helper()
    _service().process_request(_request(client), helper)
    assert helper.errors
    conv, meta = store.load('c1')
    assert meta['pending'] is None and conv['display'][-1]['kind'] == 'error'
    assert conv['display'][-1]['text'] == helper.errors[0]


def _stand_in():
    svc = _service()
    svc.service_id, svc.cfg.model = OTHER, 'fake/other'
    return svc


@pytest.mark.parametrize('fails', [False, True])
def test_an_assistant_that_only_applied_the_plan_does_not_keep_the_conversation(monkeypatch, fails):
    client = FakeClient()
    store = _seed_plan(client)
    was = store.load('c1')[1]
    if fails:
        _fails_once(monkeypatch, client.projects, 'get')
    _approve(_stand_in(), client, 'r9')
    meta = store.load('c1')[1]
    assert [meta.get(k) for k in ('service_id', 'model', 'version')] == [
        was.get(k) for k in ('service_id', 'model', 'version')]


def test_an_assistant_that_answers_is_the_conversations(monkeypatch):
    client = FakeClient()
    store = _seed(client)
    monkeypatch.setattr(turn_mod, 'run_turn', lambda *a, **k: TurnResult(
        'Yes.', [{'role': 'assistant', 'content': 'Yes.'}], []))
    _stand_in().process_request(_request(client), Helper())
    assert store.load('c1')[1]['service_id'] == OTHER


def test_a_server_away_for_the_review_settings_and_the_record_leaves_the_plan(monkeypatch):
    client = FakeClient()
    store = _seed_plan(client)
    svc = _service()
    _fails_once(monkeypatch, svc, '_reviewed')
    _fails_once(monkeypatch, svc, '_write')
    helper = _approve(svc, client, 'r9')
    assert helper.errors and helper.errors[0].startswith('Nothing was written.')
    again = _approve(svc, client, 'r10')
    assert not again.errors and again.done[0]['applied'] == 1
    assert store.load('c1')[0]['display'][1]['status'] == 'applied'


def test_a_plan_written_whose_record_was_not_is_recorded_before_the_next_message(monkeypatch):
    client = FakeClient()
    store = _seed_plan(client)
    svc = _service()
    _fails_once(monkeypatch, svc, '_write')
    first = _approve(svc, client, 'r9')
    assert not first.errors and first.done[0]['applied'] == 1
    written = len(client.payloads('spans.create'))
    again = _approve(svc, client, 'r10')
    assert not again.errors and again.done[0]['duplicate'] is True
    assert len(client.payloads('spans.create')) == written
    assert store.load('c1')[0]['display'][1]['status'] == 'applied'
