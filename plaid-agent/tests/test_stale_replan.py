"""A plan refused at approval because what it changes changed after it was
made (the owner, 2026-12-11): nothing of it is written, it settles out of
date with its reason, and the model is asked for a new plan once, in the same
request, by a question the harness writes into the conversation. Told apart
from the record's structure (versions, prints, what a rule matches), never
from a message's text."""

from types import SimpleNamespace

from fixtures import FakeClient
from plaid_client import PlaidAPIError

from plaid_agent.core import approval as approval_mod
from plaid_agent.core import turn as turn_mod
from plaid_agent.core.agent import TurnCancelled, TurnResult
from plaid_agent.core.approval import REPLAN_NOTE, replanned_from
from plaid_agent.core.conversation import (ConversationStore, assistant_item, build_meta, rewind_for_retry,
                                           user_item)
from plaid_agent.core.spend_cap import SPEND_CAP_LINE

from test_service_flow import PLAN1, Helper, _request, _seed_plan, _service

PLAN2 = '01920000-0000-7000-8000-000000000002'


def _turns(monkeypatch, reply='Here is the new plan.'):
    """run_turn replaced by one that records the transcript it was given."""
    seen = []

    def fake_run_turn(cfg, kit, ws, system, transcript, on_progress, cancelled, on_text=None):
        seen.append([dict(m) for m in transcript])
        return TurnResult(reply, [{'role': 'assistant', 'content': reply}], [])
    monkeypatch.setattr(turn_mod, 'run_turn', fake_run_turn)
    return seen


def _approve(client, request_id='r9', svc=None):
    helper = Helper(request_id=request_id)
    (svc or _service()).process_request(_request(client, approve={'plan_id': PLAN1, 'as_unverified': True}), helper)
    return helper


def test_a_plan_whose_document_changed_is_not_applied_and_the_model_is_asked_once(monkeypatch, replanned):
    seen = _turns(monkeypatch)
    client = FakeClient()
    store = _seed_plan(client)
    client._documents['d1']['version'] = 8  # an edit since the plan was made
    helper = _approve(client)

    # Said on the card, and not on the wire: the request answers as the new
    # plan's turn, with no error and no stale answer.
    assert helper.errors == [] and helper.stale == []
    assert replanned == [True]
    assert not client.payloads('spans.create') and not client.payloads('spans.update')
    conv, meta = store.load('c1')
    card, question, reply = conv['display'][1], conv['display'][2], conv['display'][3]
    assert card['status'] == 'stale' and card['replanned'] is True
    assert card['reason'] == 'Document "Text 1" has changed since the plan was made.'
    # The approval kind is not carried over: the old card says nothing of it.
    assert 'as_unverified' not in card
    # The harness's question: the note the model is given, whole, as the
    # person sees it.
    assert question['kind'] == 'user' and question['auto'] == 'replan'
    assert question['text'] == REPLAN_NOTE.format(reason=card['reason'])
    assert question['request_id'] == 'r9'
    # The model was asked once, with that note as the last message.
    assert len(seen) == 1 and seen[0][-1] == {'role': 'user', 'content': question['text']}
    assert reply['kind'] == 'assistant' and reply['text'] == 'Here is the new plan.'
    assert helper.done[-1]['kind'] == 'turn'
    # The page reads the record again on this progress, and draws a turn.
    assert any(p[1] == 'Thinking…' for p in helper.progress_log)
    assert meta['pending'] is None
    # The old plan can no longer be approved.
    again = _approve(client, request_id='r10')
    assert again.errors == ['The plan is out of date. Ask the assistant to plan again.']


def test_the_new_plan_out_of_date_too_is_said_and_not_planned_again(monkeypatch):
    seen = _turns(monkeypatch)
    client = FakeClient()
    store = ConversationStore(client, 'u@x', 'p1', 'igt')
    plan = {'id': PLAN1, 'summary': '1 field value', 'changes': [{'label': 'x'}],
            'ops': [{'kind': 'set_span', 'layer_id': 'sl-gloss', 'token_id': 'w-2', 'span_id': None,
                     'value': 'fish', 'label': 'x'}],
            'documents': [{'id': 'd1', 'name': 'Text 1', 'version': 7}]}
    item = assistant_item('Planned again.', plan, [], [], '', 'fake/model', service='igt:assist:fake')
    note = REPLAN_NOTE.format(reason='Document "Text 1" has changed since the plan was made.')
    conv = {'messages': [{'role': 'user', 'content': 'gloss gam'}, {'role': 'user', 'content': note},
                         {'role': 'assistant', 'content': 'Planned again.'}],
            'display': [user_item('gloss gam'), user_item(note, auto='replan'), item]}
    store.save('c1', conv, build_meta(None, 'c1', conv, 'igt:assist:fake', 'fake/model'))
    client._documents['d1']['version'] = 8
    helper = _approve(client)

    assert seen == [], 'no second new plan'
    assert helper.stale == [{'kind': 'stale', 'message': 'Nothing was written. Document "Text 1" has changed '
                                                        'since the plan was made. Ask the assistant to plan again.'}]
    conv, meta = store.load('c1')
    assert conv['display'][2]['status'] == 'stale' and 'replanned' not in conv['display'][2]
    assert len(conv['display']) == 3 and meta['pending'] is None
    assert conv['messages'][-1]['content'].startswith('(note) The plan was not applied:')


def test_replanned_from_reads_the_nearest_question():
    plan = {'kind': 'assistant', 'plan': {'id': 'p'}}
    assert replanned_from([user_item('a'), plan], 1) is False
    assert replanned_from([user_item('a', auto='replan'), plan], 1) is True
    assert replanned_from([user_item('a', auto='replan'), {'kind': 'assistant'}, user_item('b'), plan], 3) is False
    assert replanned_from([plan], 0) is False


def test_a_check_that_could_not_run_asks_for_no_new_plan(monkeypatch):
    seen = _turns(monkeypatch)
    client = FakeClient()
    store = _seed_plan(client)
    conv, meta = store.load('c1')
    conv['display'][1]['plan']['documents'][0]['version'] = None
    store.save('c1', conv, meta)
    helper = _approve(client)
    assert seen == []
    assert helper.stale and 'recorded without a version' in helper.stale[0]['message']
    assert not client.payloads('spans.create')


def Gone():
    return PlaidAPIError('Not found', status=404)


def test_a_deleted_document_is_a_change_too(monkeypatch, replanned):
    seen = _turns(monkeypatch)
    client = FakeClient()
    store = _seed_plan(client)
    real = client.documents.get

    def gone(doc_id, *a, **k):
        if doc_id == 'd1':
            raise Gone()
        return real(doc_id, *a, **k)
    monkeypatch.setattr(client.documents, 'get', gone)
    helper = _approve(client)
    assert len(seen) == 1 and replanned == [True] and helper.errors == []
    conv, _ = store.load('c1')
    assert 'was deleted' in conv['display'][1]['reason'] and conv['display'][1]['replanned'] is True


def test_a_rule_that_now_matches_elsewhere_is_planned_again(monkeypatch, replanned):
    seen = _turns(monkeypatch)
    client = FakeClient()
    store = _seed_plan(client)
    svc = _service()

    def moved(*a, **k):
        from plaid_agent.core.plan import ScopeMoved
        raise ScopeMoved(gained=['d1'], lost=[])
    monkeypatch.setattr(svc, 'execute_plan', moved)
    helper = _approve(client, svc=svc)
    assert len(seen) == 1 and replanned == [True] and helper.errors == []
    conv, _ = store.load('c1')
    assert conv['display'][1]['replanned'] is True and 'now also matches' in conv['display'][1]['reason']


def test_the_spend_cap_holds_on_the_new_plan(monkeypatch, replanned):
    seen = _turns(monkeypatch)
    client = FakeClient()
    store = _seed_plan(client)
    client._documents['d1']['version'] = 8
    svc = _service()
    svc.cfg.ledger = SimpleNamespace(reached=lambda: True, writable=lambda: True, total=5.0, cap=5.0)
    helper = _approve(client, svc=svc)
    assert seen == []
    assert helper.errors == [SPEND_CAP_LINE] and replanned == [True]
    conv, meta = store.load('c1')
    assert conv['display'][1]['status'] == 'stale' and conv['display'][2]['auto'] == 'replan'
    assert conv['display'][3]['kind'] == 'error' and meta['pending'] is None


def test_no_room_in_the_record_asks_for_no_new_plan(monkeypatch):
    seen = _turns(monkeypatch)
    client = FakeClient()
    store = _seed_plan(client)
    client._documents['d1']['version'] = 8
    monkeypatch.setattr(approval_mod, 'record_budget', lambda client: 10)
    helper = _approve(client)
    assert seen == []
    assert helper.stale and not helper.done
    conv, _ = store.load('c1')
    assert conv['display'][1]['status'] == 'stale' and len(conv['display']) == 2


def test_the_new_plan_can_be_stopped(monkeypatch):
    client = FakeClient()
    store = _seed_plan(client)
    client._documents['d1']['version'] = 8

    def stopped(*a, **k):
        raise TurnCancelled()
    monkeypatch.setattr(turn_mod, 'run_turn', stopped)
    helper = _approve(client)
    assert helper.done[-1] == {'kind': 'stopped'}
    conv, meta = store.load('c1')
    assert conv['display'][-1]['kind'] == 'error' and conv['display'][-1]['stopped'] is True
    assert meta['pending'] is None


def test_retry_of_the_harness_question_keeps_it_the_harness(monkeypatch):
    note = REPLAN_NOTE.format(reason='Document "Text 1" has changed since the plan was made.')
    conv = {'messages': [{'role': 'user', 'content': note}],
            'display': [user_item(note, auto='replan')]}
    _, question = rewind_for_retry(conv)
    assert question['auto'] == 'replan' and question['text'] == note


def test_a_write_the_server_refuses_says_why_and_asks_for_no_new_plan(monkeypatch):
    # Another cause: a write refused while the plan was written. Its reason is
    # said, and no new plan is asked for.
    seen = _turns(monkeypatch)
    client = FakeClient()
    store = _seed_plan(client)
    svc = _service()

    def refused(*a, **k):
        from plaid_agent.core.plan import PlanError
        raise PlanError('The server refused a change: You do not have write access to this project.', 0, 1)
    monkeypatch.setattr(svc, 'execute_plan', refused)
    helper = _approve(client, svc=svc)
    assert seen == []
    assert helper.errors == ['Failed to apply the plan: The server refused a change: You do not have write '
                             'access to this project. Nothing was written.']
    conv, meta = store.load('c1')
    assert conv['display'][1]['status'] is None and meta['pending'] is None
    # Said at the plan too, which stays approvable.
    assert conv['display'][1]['refused']['message'] == helper.errors[0]


def test_a_document_locked_elsewhere_says_so_at_the_plan(monkeypatch):
    seen = _turns(monkeypatch)
    client = FakeClient()
    store = _seed_plan(client)
    from plaid_agent.core import approval
    from contextlib import contextmanager
    from plaid_agent.core.plan import DocumentsBusy

    @contextmanager
    def busy(client, ids):
        raise DocumentsBusy('d1')
        yield
    monkeypatch.setattr(approval, 'holding', busy)
    helper = _approve(client)
    assert seen == []
    assert helper.errors == ['Nothing was written. "Text 1" is locked by another run. Try again in a minute.']
    conv, meta = store.load('c1')
    assert conv['display'][1]['status'] is None and meta['pending'] is None
    assert conv['display'][1]['refused']['message'] == helper.errors[0]


# --- Plaid's question is not the user's (REV-PLANSTALE M3) ---------------------------

def _replanned_conv():
    note = REPLAN_NOTE.format(reason='Document "Text 1" has changed since the plan was made.')
    old = {'kind': 'assistant', 'text': 'Planned.', 'status': 'stale', 'replanned': True,
           'plan': {'id': PLAN1, 'summary': '1 field value', 'changes': [{'label': 'x'}]}}
    return {'messages': [], 'display': [user_item('gloss gam'), old, user_item(note, auto='replan'),
                                        {'kind': 'assistant', 'text': 'Planned again.'}]}


def test_the_sidebar_counts_and_titles_only_the_users_messages():
    from plaid_agent.core.conversation import kept_meta, user_turns
    conv = _replanned_conv()
    assert user_turns(conv) == 1
    assert build_meta(None, 'c1', conv, 's', 'm')['turns'] == 1
    assert kept_meta({}, conv)['turns'] == 1
    # The title is the user's first message, never Plaid's question.
    conv['display'] = conv['display'][2:]
    assert build_meta(None, 'c1', conv, 's', 'm')['title'] == 'New conversation'


def test_the_research_dataset_keeps_plaids_question_apart():
    from plaid_agent.research.pseudo import Pseudonyms
    from plaid_agent.research.records import Conversations
    rows = Conversations(Pseudonyms(b'k' * 32), include_text=True)
    rows.add('u@x', 'igt', 'p1', 'c1', _replanned_conv(), None, 100, None)
    assert rows.conversations[0]['turns'] == 1
    first, second = rows.turns
    assert (first['turn'], first['asked_auto']) == (1, None)
    assert (second['turn'], second['asked_auto']) == (1, 'replan')
    assert [r['kind'] for r in rows.private if r['item_index'] in (0, 2)] == ['user', 'auto']
    assert rows.plans[0]['replanned'] is True


def test_a_record_that_moved_on_says_what_happened_to_it(monkeypatch):
    # The conversation was deleted between the check and the settling: the
    # record does not say out of date, so the answer is not a stale one.
    client = FakeClient()
    store = _seed_plan(client)
    client._documents['d1']['version'] = 8
    monkeypatch.setattr(approval_mod.Approving, '_replan', lambda self, ap, outcome: False)

    def gone(self, *a, **k):
        self.store.delete('c1')
        return False
    monkeypatch.setattr(approval_mod.Approval, 'settled', gone)
    helper = _approve(client)
    assert helper.stale == []
    assert helper.errors == ['This conversation was deleted. Nothing was written.']


# --- a page of another protocol (REV-PLANSTALE S1) -----------------------------------

import pytest  # noqa: E402

from plaid_agent.core.ops import RECORD_PROTOCOL, STALE_PAGE  # noqa: E402


@pytest.mark.parametrize('record', [RECORD_PROTOCOL - 1, None])
def test_a_page_loaded_before_the_deploy_is_told_to_reload_and_nothing_is_written(monkeypatch, record):
    # A page open over the deploy keeps the assistant it found, now running
    # the new code: it would draw a stale answer as applied. Every op names
    # the page's protocol, and any other is refused before anything is read.
    seen = _turns(monkeypatch)
    client = FakeClient()
    store = _seed_plan(client)
    client._documents['d1']['version'] = 8
    data = _request(client, approve={'plan_id': PLAN1, 'as_unverified': True})
    if record is None:
        del data['record']
    else:
        data['record'] = record
    helper = Helper(request_id='r9')
    _service().process_request(data, helper)
    assert helper.errors == [STALE_PAGE] and helper.done == [] and seen == []
    conv, meta = store.load('c1')
    assert conv['display'][1]['status'] is None and len(conv['display']) == 2
