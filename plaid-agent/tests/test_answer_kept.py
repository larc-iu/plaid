"""A finished answer reaches the record whatever its cards or its steps'
labels make of what they are given."""

import pytest

from fixtures import FakeClient
from plaid_agent.core import turn as turn_mod
from plaid_agent.core.agent import TurnResult
from plaid_client import PlaidAPIError
from test_service_flow import Helper, _request, _seed, _service

REPLY = 'Look at <cite doc="Text 1" ref="s1"/>.'


def _answered(monkeypatch, client, during):
    store = _seed(client)

    def fake_run_turn(cfg, kit, ws, system, transcript, on_progress, cancelled, on_text=None):
        ws.documents()
        during(ws)
        return TurnResult(REPLY, [{'role': 'assistant', 'content': REPLY}], [])
    monkeypatch.setattr(turn_mod, 'run_turn', fake_run_turn)
    helper = Helper()
    during.helper = helper
    _service().process_request(_request(client), helper)
    conv, meta = store.load('c1')
    assert meta['pending'] is None and conv['display'][-1]['text'] == REPLY
    return helper, conv['display'][-1]


def test_an_answer_citing_a_document_that_cannot_be_read_is_kept(monkeypatch):
    def during(ws):
        def refused(*a, **k):
            raise PlaidAPIError('Internal server error', 500, 'http://x', 'GET')
        monkeypatch.setattr(ws, 'doc', refused)
    helper, item = _answered(monkeypatch, FakeClient(), during)
    assert not helper.errors and not item.get('citations')


def test_an_answer_stopped_while_its_cards_are_read_is_kept(monkeypatch):
    def during(ws):
        real = ws.doc

        def slow(did):
            during.helper.cancelled = True
            during.helper.progress(50, 'Reading')
            return real(did)
        monkeypatch.setattr(ws, 'doc', slow)
    _, item = _answered(monkeypatch, FakeClient(), during)
    assert item['citations'], 'the card is built too'


WRONG = [3, 2.5, True, ['x'], {'a': 1}, [3], None, 'x']


def _apps():
    from plaid_agent.igt.service import AssistantService as Igt
    from plaid_agent.ud.service import AssistantService as Ud
    from plaid_agent.umr.service import AssistantService as Umr
    return [Igt, Ud, Umr]


@pytest.mark.parametrize('app', _apps(), ids=lambda a: a.APP)
def test_a_step_is_labelled_whatever_type_its_arguments_have(app):
    """Every tool, every argument its schema declares, each wrong type."""
    seen = 0
    for schema in app.TOOLKIT.TOOLS:
        fn = schema['function']
        props = list(fn['parameters'].get('properties') or {})
        for value in WRONG:
            args = {p: value for p in props}
            for call in (args, *({p: value} for p in props)):
                for made in (app.TRACER.describe, app.TRACER.progress, app.TRACER.call_kind):
                    assert isinstance(made(fn['name'], call), str), (fn['name'], call)
                seen += 1
    assert seen > 100
