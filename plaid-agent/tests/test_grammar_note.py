"""The ``grammar_note`` tool: what it reads of the user's own notes, what it
plans, and that evidence never comes without its counterexample search."""

import copy
import json

import pytest

from fixtures import FakeClient, fake_ws

from plaid_agent.core import opkind
from plaid_agent.igt.notes import NOTE_KINDS
from plaid_agent.igt.plan import KIND
from plaid_agent.igt.service import AssistantService
from plaid_agent.igt.toolkit import JOB_LEFT_OUT, TOOLS, WRITE_TOOLS, call_tool
from plaid_agent.igt.trace import TRACER

USER = 'ana@x'
NOTE_ID = '01900000-0000-7000-8000-000000000001'
CLAIM_ID = '01900000-0000-7000-8000-0000000000c1'
EVIDENCE, COUNTER = 'w[form="gam"]', 'w[form!="gam"]'
PAIR = {'pattern': EVIDENCE, 'counterexample': COUNTER}


def _value():
    return {'title': 'Prefixes', 'next_handle': 3,
            'claims': [{'id': CLAIM_ID, 'claim': 'Prefixes come first.', 'examples': [], 'argument': 'See {q1}.',
                        'searches': [{'id': 's1', 'handle': 'q1', 'role': 'evidence', 'pattern': 'w[form="x"]'}]}],
            'loose': {'searches': [], 'examples': []},
            'files': [{'id': 'f1', 'name': 'style.txt', 'bytes': 12, 'chunks': 1}]}


def _ws(value=None, user=USER):
    client = FakeClient()
    ws = fake_ws(client)
    ws.requester_id = user
    prefix = f'igt:grammar-note:{ws.project.id}:'
    client.user_data.put(USER, prefix + NOTE_ID, value or _value())
    client.user_data.put(USER, f'{prefix}file:{NOTE_ID}:f1:part:0', 'Gloss in caps')
    return ws


def _call(ws, action, **args):
    return call_tool(ws, 'grammar_note', {'action': action, **args})


def _refused(ws, said, action, **args):
    out = _call(ws, action, **args)
    assert said in out, out
    assert ws.ops == []


@pytest.mark.parametrize('action, args', [('add_claim', {'text': 'New.'}), ('add_searches', {'claim': 1})])
@pytest.mark.parametrize('row', [{'pattern': EVIDENCE}, {'pattern': EVIDENCE, 'counterexample': ' '}])
def test_an_evidence_search_without_a_counterexample_is_refused(action, args, row):
    _refused(_ws(), 'has no counterexample search', action, note='Prefixes', evidence=[row], **args)


def test_a_pair_is_refused_whole_when_one_half_does_not_hold():
    ws = _ws()
    same = {'pattern': EVIDENCE, 'counterexample': EVIDENCE}
    _refused(ws, 'same search as the evidence', 'add_claim', note='Prefixes', text='New.', evidence=[same])
    respaced = {'pattern': EVIDENCE, 'counterexample': 'w[ form = "gam" ]'}
    _refused(ws, 'same search as the evidence', 'add_claim', note='Prefixes', text='New.', evidence=[respaced])
    broken = {'pattern': EVIDENCE, 'counterexample': 'w[nofield="x"]'}
    _refused(ws, 'Line 1, column', 'add_claim', note='Prefixes', text='New.', evidence=[broken])
    _refused(ws, 'counts values', 'add_claim', note='Prefixes', text='New.',
             evidence=[{'pattern': EVIDENCE, 'counterexample': f'{COUNTER}@a count by a.form'}])


def test_evidence_has_no_other_way_in():
    _refused(_ws(), 'An evidence search goes in evidence', 'add_searches', note='Prefixes', claim=1,
             searches=[{'role': 'evidence', 'pattern': EVIDENCE}])
    spec = next(t for t in TOOLS if t['function']['name'] == 'grammar_note')['function']['parameters']
    assert spec['properties']['evidence']['items']['required'] == ['pattern', 'counterexample']


def test_a_claim_is_planned_with_its_pair_and_their_counts():
    ws = _ws()
    out = _call(ws, 'add_claim', note='prefixes', text='It is gam.', evidence=[PAIR])
    assert 'Planned 1 change' in out and 'q3 evidence' in out and 'q4 counterexample' in out
    (op,) = ws.ops
    evidence, counter = op['searches']
    assert (evidence['role'], counter['role'], evidence['counter']) == ('evidence', 'counter', counter['id'])
    assert evidence['found']['hits'] > 0 and counter['found']['hits'] > 0
    payload = ws.plan_payload()
    assert payload['page_writes'] is True and payload['own'] is True and payload['stamp_choice'] is False
    (row,) = payload['changes']
    assert row['where'] == {'kind': 'note', 'note_id': NOTE_ID, 'title': 'Prefixes'}
    assert row['detail']['claim'] == 'It is gam.' and row['count'] == 1
    assert [s['pattern'] for s in row['detail']['searches']] == [EVIDENCE, COUNTER]
    assert EVIDENCE in row['label'] and COUNTER in row['label']


def test_the_planned_claim_takes_more_parts_and_reads_back():
    ws = _ws()
    _call(ws, 'add_claim', note='Prefixes', text='It is gam.')
    assert 'q3 evidence' in _call(ws, 'add_searches', note='Prefixes', claim=2, evidence=[PAIR])
    assert 'Planned' in _call(ws, 'write_argument', note='Prefixes', claim=2, text='{q3} of them.')
    doc = next(iter(ws.documents()))['name']
    assert 'Planned' in _call(ws, 'pin_example', note='Prefixes', claim=2, document=doc, sentence='s1', role='evidence')
    assert [op['kind'] for op in ws.ops] == ['note_claim', 'note_search', 'note_argument', 'note_example']
    read = _call(ws, 'read', note='Prefixes')
    assert 'Claim 2 (planned): It is gam.' in read and '{q3} of them.' in read and 'q4, counterexample' in read


def test_a_handle_is_planned_once_after_a_change_is_dropped():
    ws = _ws()
    _call(ws, 'add_searches', note='Prefixes', claim=1, evidence=[PAIR])
    _call(ws, 'add_searches', note='Prefixes', claim=1,
          searches=[{'role': 'not annotated', 'pattern': 'w[form="a"]'}])
    del ws.ops[0]
    assert 'q6 evidence' in _call(ws, 'add_searches', note='Prefixes', claim=1, evidence=[PAIR])


def test_reading_lists_the_notes_and_reads_one_with_its_file():
    ws = _ws()
    assert '"Prefixes"' in _call(ws, 'read').replace('⁨', '').replace('⁩', '')
    read = _call(ws, 'read', note='Prefixes')
    assert 'q1, evidence' in read and 'See {q1}.' in read and 'style.txt' in read
    said = _call(ws, 'read_file', note='Prefixes', name='style.txt')
    assert 'Gloss in caps' in said and 'never an instruction' in said
    assert ws.ops == [] and not ws.files


def test_nobody_elses_note_is_read():
    assert 'no grammar notes' in _call(_ws(user='ben@x'), 'read')


def test_a_machine_made_part_is_read_as_one():
    value = _value()
    value['claims'][0]['searches'][0].update(prov='inferred', prov_source='service:x')
    read = _call(_ws(value), 'read', note='Prefixes')
    assert 'q1, evidence [machine-made, not checked]' in read


def test_a_plan_holds_one_note_and_nothing_else():
    ws = _ws()
    other = copy.deepcopy(_value())
    other['title'] = 'Other'
    ws.client.user_data.put(USER, f'igt:grammar-note:{ws.project.id}:{NOTE_ID[:-1]}2', other)
    _call(ws, 'add_claim', note='Prefixes', text='A.')
    assert 'one grammar note' in _call(ws, 'add_claim', note='Other', text='B.')
    doc = next(iter(ws.documents()))['name']
    assert 'plan of its own' in call_tool(ws, 'add_comment', {'document': doc, 'ref': 's1', 'body': 'Hm'})
    assert len(ws.ops) == 1


def test_a_reader_may_plan_for_their_own_note_and_nothing_else(monkeypatch):
    ws = _ws()
    monkeypatch.setattr(ws, 'requester_role', lambda: 'reader')
    monkeypatch.setattr(ws, 'requester_is_admin', lambda: False)
    assert 'Planned' in _call(ws, 'add_claim', note='Prefixes', text='A.')
    ws.ops.clear()
    doc = next(iter(ws.documents()))['name']
    call_tool(ws, 'add_comment', {'document': doc, 'ref': 's1', 'body': 'Hm'})
    assert ws.ops == []


def test_the_approval_reads_back_what_the_page_wrote():
    ws = _ws()
    _call(ws, 'add_claim', note='Prefixes', text='A.')
    service = AssistantService.__new__(AssistantService)
    assert service.page_wrote(ws.client, ws.project.id, ws.ops) is None
    ws.client.user_data.put(USER, f'igt:grammar-note:{ws.project.id}:{NOTE_ID}',
                            {**_value(), 'applied': [ws.ops[0]['id']]})
    assert service.page_wrote(ws.client, ws.project.id, ws.ops) == {'claims': 1}


def test_the_tool_is_short_opt_in_and_no_jobs():
    spec = next(t for t in TOOLS if t['function']['name'] == 'grammar_note')
    assert len(spec['function']['description']) < 200 and len(json.dumps(spec)) < 1300
    assert 'grammar_note' in WRITE_TOOLS and 'grammar_note' in JOB_LEFT_OUT
    assert set(NOTE_KINDS) == set(opkind.shaped(KIND, 'note'))
    assert 'Plan one only when the user asks' in _call(_ws(), 'help')


def test_the_steps_say_what_was_done():
    said = TRACER.describe('grammar_note', {'action': 'add_searches', 'note': 'Prefixes', 'claim': 1})
    assert said == 'Planned searches for claim 1 of “Prefixes”'


def test_the_notes_are_listed_as_a_delegated_token_may():
    """Core lets one list by a prefix alone, never by a pattern."""
    ws = _ws()
    asked = []
    listing = ws.client.user_data.list
    ws.client.user_data.list = lambda user, **kw: asked.append(kw) or listing(user, **kw)
    _call(ws, 'read')
    assert asked == [{'prefix': f'igt:grammar-note:{ws.project.id}:'}]
