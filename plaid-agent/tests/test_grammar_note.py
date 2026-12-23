"""The ``grammar_note`` tool: what it reads of the user's own notes, what it
plans to add, change and remove, and that evidence never goes without a
counterexample search."""

import copy
import json

import pytest

from fixtures import FakeClient, fake_ws

from plaid_agent.core import opkind
from plaid_agent.igt.notes import ACTIONS, NOTE_KINDS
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


def test_a_read_says_in_its_step_what_it_showed():
    ws = _ws()
    ws.reads = []
    assert not _call(ws, 'read').startswith('Error')
    assert not _call(ws, 'read', note='Prefixes').startswith('Error')
    assert ws.reads == [{'n': 1, 'unit': 'note'}, {'n': 1, 'unit': 'claim'}]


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
    assert len(spec['function']['description']) < 200 and len(json.dumps(spec)) < 1700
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


# --- a new note, and changes to what is there -------------------------------------

def _full():
    """A note with a claim that has a pair, an example and an argument."""
    value = _value()
    value['next_handle'] = 4
    claim = value['claims'][0]
    claim['searches'][0]['label'] = 'Old label'
    claim['searches'].append({'id': 's2', 'handle': 'q2', 'role': 'counter', 'pattern': 'w[form="y"]'})
    ws = _ws(value)
    sentences = [s for d in ws.documents() for s in ws.doc(d['name']).sentences]
    claim['examples'] = [{'doc': next(iter(ws.documents()))['id'], 'sentence': sentences[0].id, 'search': 's1'}]
    _store(ws, value)
    return ws, value


def _store(ws, value):
    ws.client.user_data.put(USER, f'igt:grammar-note:{ws.project.id}:{NOTE_ID}', copy.deepcopy(value))


def _read_note():
    ws, value = _full()
    assert 'q2, counterexample' in _call(ws, 'read', note='Prefixes')
    return ws, value


def _detail(ws):
    (row,) = ws.plan_payload()['changes']
    return row['detail']


def test_a_note_is_created_with_its_claims_in_one_plan():
    ws = _ws()
    assert 'Planned 1 change' in _call(ws, 'create_note', text=' Word  order ')
    assert 'q1 evidence' in _call(ws, 'add_claim', note='word order', text='The verb is last.', evidence=[PAIR])
    created, claim = ws.ops
    assert (created['kind'], created['text']) == ('note_create', 'Word order')
    assert claim['note'] == created['note'] and claim['number'] == 1
    row = ws.plan_payload()['changes'][0]
    assert row['where'] == {'kind': 'note', 'note_id': created['note'], 'title': 'Word order', 'created': True}
    assert row['detail'] == {'title': 'Word order', 'new': True, 'note': created['note']}
    assert 'Claim 1 (planned): The verb is last.' in _call(ws, 'read', note='Word order')
    assert 'one grammar note' in _call(ws, 'add_claim', note='Prefixes', text='B.')


def test_a_note_is_created_for_someone_with_none_and_not_twice():
    ws = _ws(user='ben@x')
    assert 'create_note' in _call(ws, 'add_claim', note='Word order', text='A.')
    assert 'Planned' in _call(ws, 'create_note', text='Word order')
    _refused(_ws(), 'called', 'create_note', text='prefixes')


CHANGES = [('change_title', {'text': 'Affixes'}, 'The title'), ('change_claim', {'claim': 1, 'text': 'Other.'}, 'Claim 1'),
           ('change_search', {'claim': 1, 'search': 'q1', 'pattern': EVIDENCE}, 'q1'),
           ('change_example', {'claim': 1, 'example': 1, 'sentence': 's2'}, 'Example 1'),
           ('write_argument', {'claim': 1, 'text': 'Other.'}, 'The argument of claim 1'),
           ('remove', {'claim': 1, 'part': 'claim'}, 'Claim 1'),
           ('remove', {'claim': 1, 'part': 'search', 'search': 'q1'}, 'q1'),
           ('remove', {'claim': 1, 'part': 'example', 'example': 1}, 'Example 1'),
           ('remove', {'claim': 1, 'part': 'argument'}, 'The argument of claim 1')]


def _with_document(ws, args):
    return {**args, 'document': next(iter(ws.documents()))['name']} if 'sentence' in args else args


@pytest.mark.parametrize('action, args, part', CHANGES)
def test_what_is_there_changes_only_as_it_was_read(action, args, part):
    """Not without a reading, and not once the person edited it since."""
    ws, value = _full()
    _refused(ws, 'Read the note first', action, note='Prefixes', **_with_document(ws, args))
    _call(ws, 'read', note='Prefixes')
    edited = copy.deepcopy(value)
    claim = edited['claims'][0]
    edited['title'] = 'Prefixes '
    claim.update(claim='Mine now.', argument='Mine now.')
    claim['searches'][0].update(role='unannotated', pattern='w[form="mine"]')
    _store(ws, edited)
    _refused(ws, f'{part} was edited since you read the note', action, note='Prefixes', **_with_document(ws, args))
    _store(ws, value)
    assert 'Planned 1 change' in _call(ws, action, note='Prefixes', **_with_document(ws, args))


def test_a_claim_is_changed_only_when_all_of_it_was_shown():
    """An answer is cut at its limit, and what was cut off was not read."""
    ws, value = _full()
    first = value['claims'][0]
    long = {**first, 'id': 'c2', 'argument': 'a' * 11_000 + ' the tail'}
    last = {**first, 'id': 'c3', 'claim': 'The last claim.', 'argument': 'Short.'}
    huge = {**first, 'id': 'c4', 'argument': 'a' * 13_000}
    _store(ws, {**value, 'claims': [{**first, 'argument': 'b' * 2_000}, long, last, huge]})
    read = _call(ws, 'read', note='Prefixes')
    assert 'too long to show whole' in read and 'the tail' not in read and 'The last claim.' not in read
    unseen = 'was not shown whole when you read the note'
    _refused(ws, unseen, 'write_argument', note='Prefixes', claim=2, text='Other.')
    _refused(ws, unseen, 'remove', note='Prefixes', claim=3, part='claim')
    alone = _call(ws, 'read', note='Prefixes', claim=2)
    assert 'the tail' in alone and 'too long to show whole' not in alone and 'Claim 1' not in alone
    _refused(ws, unseen, 'remove', note='Prefixes', claim=3, part='claim')
    # The claim it did show, and the one read alone since.
    for n in (1, 2):
        assert 'Planned 1 change' in _call(ws, 'write_argument', note='Prefixes', claim=n, text='Other.')
    ws.ops.clear()
    assert 'too long to show whole' in _call(ws, 'read', note='Prefixes', claim=4)
    _refused(ws, unseen, 'write_argument', note='Prefixes', claim=4, text='Other.')


def test_a_change_carries_what_was_there_and_shows_before_and_after():
    ws, _ = _read_note()
    _call(ws, 'change_claim', note='Prefixes', claim=1, text='Prefixes come last.')
    assert ws.ops[0]['was'] == 'Prefixes come first.'
    assert _detail(ws) == {'number': 1, 'claim': 'Prefixes come last.', 'was': 'Prefixes come first.'}
    # Another text for the same claim takes the place of the first.
    _call(ws, 'change_claim', note='Prefixes', claim=1, text='Prefixes are free.')
    assert [op['was'] for op in ws.ops] == ['Prefixes come first.']


def test_a_changed_search_shows_both_patterns_with_their_counts():
    ws, _ = _read_note()
    out = _call(ws, 'change_search', note='Prefixes', claim=1, search='{q1}', pattern=EVIDENCE)
    assert 'q1 evidence' in out
    was, now = _detail(ws)['search']['was'], _detail(ws)['search']['now']
    assert (was['pattern'], was['label'], was['found']['hits']) == ('w[form="x"]', 'Old label', 0)
    assert (now['pattern'], now['label']) == (EVIDENCE, 'Old label') and now['found']['hits'] > 0
    # A label beside it is one change of the search, made from what is stored.
    _call(ws, 'change_search', note='Prefixes', claim=1, search='q1', label='')
    (op,) = ws.ops
    assert (op['pattern'], op['search_label'], op['was']['label']) == (EVIDENCE, '', 'Old label')


def test_a_changed_search_that_no_longer_read_has_no_count_before():
    ws, value = _full()
    value['claims'][0]['searches'][0]['pattern'] = 'w[nofield="x"]'
    _store(ws, value)
    _call(ws, 'read', note='Prefixes')
    _call(ws, 'change_search', note='Prefixes', claim=1, search='q1', pattern=EVIDENCE)
    assert _detail(ws)['search']['was']['found'] is None


def test_a_changed_pattern_is_checked_as_a_new_one_is():
    ws, _ = _read_note()
    change = {'note': 'Prefixes', 'claim': 1, 'search': 'q1'}
    _refused(ws, 'Line 1, column', 'change_search', pattern='w[nofield="x"]', **change)
    _refused(ws, 'already has the search', 'change_search', pattern='w[form="y"]', **change)
    _refused(ws, 'same search as the evidence', 'change_search', pattern='w[ form = "y" ]', **change)
    _refused(ws, 'counts values', 'change_search', pattern='w[form="z"]@a count by a.form', **change)
    _refused(ws, 'reads so already', 'change_search', **change)


def test_evidence_is_never_left_without_a_counterexample():
    ws, value = _read_note()
    orphaned = 'and no counterexample search'
    _refused(ws, orphaned, 'remove', note='Prefixes', claim=1, part='search', search='q2')
    # Its evidence gone first, or another counterexample there, it may go.
    _call(ws, 'remove', note='Prefixes', claim=1, part='search', search='q1')
    assert 'Planned' in _call(ws, 'remove', note='Prefixes', claim=1, part='search', search='q2')
    ws.ops.clear()
    _call(ws, 'add_searches', note='Prefixes', claim=1, searches=[{'role': 'counterexample', 'pattern': COUNTER}])
    assert 'Planned' in _call(ws, 'remove', note='Prefixes', claim=1, part='search', search='q2')
    ws.ops.clear()
    # The person's own evidence with none: another pattern asks for one.
    del value['claims'][0]['searches'][1]
    _store(ws, value)
    _call(ws, 'read', note='Prefixes')
    _refused(ws, orphaned, 'change_search', note='Prefixes', claim=1, search='q1', pattern=EVIDENCE)
    assert 'Planned' in _call(ws, 'change_search', note='Prefixes', claim=1, search='q1', label='New')


def test_a_removal_shows_all_the_text_that_goes():
    ws, _ = _read_note()
    _call(ws, 'remove', note='Prefixes', claim=1, part='claim')
    detail = _detail(ws)
    assert detail['claim'] == 'Prefixes come first.' and detail['removed']['argument'] == 'See {q1}.'
    assert [(s['handle'], s['role']) for s in detail['removed']['searches']] == [('q1', 'evidence'), ('q2', 'counter')]
    (example,) = detail['removed']['examples']
    assert example['role'] == 'evidence' and example['shown']['ref'] == 's1'
    assert 'Claim 1 (planned to be removed)' in _call(ws, 'read', note='Prefixes')
    # No part of it is changed any more, and the next claim is still claim 2.
    assert 'already removes claim 1' in _call(ws, 'change_claim', note='Prefixes', claim=1, text='B.')
    assert 'For claim 2.' in _call(ws, 'add_claim', note='Prefixes', text='New.')


def test_a_removed_search_an_argument_names_is_said():
    ws, _ = _read_note()
    out = _call(ws, 'remove', note='Prefixes', claim=1, part='search', search='q1')
    assert 'argument of claim 1 still names q1' in out
    ws.ops.clear()
    _call(ws, 'write_argument', note='Prefixes', claim=1, text='No count.')
    assert 'still names' not in _call(ws, 'remove', note='Prefixes', claim=1, part='search', search='q1')


@pytest.mark.parametrize('first, args, part', [
    ('change_claim', {'text': 'B.'}, {'part': 'claim'}),
    ('change_search', {'search': 'q1', 'label': 'New'}, {'part': 'search', 'search': 'q1'}),
    ('write_argument', {'text': 'B.'}, {'part': 'argument'})])
def test_a_plan_changes_a_part_or_removes_it(first, args, part):
    ws, _ = _read_note()
    to = {'note': 'Prefixes', 'claim': 1}
    _call(ws, first, **to, **args)
    assert 'already changes' in _call(ws, 'remove', **to, **part)
    ws.ops.clear()
    _call(ws, 'remove', **to, **part)
    assert 'already removes' in _call(ws, first, **to, **args)
    assert len(ws.ops) == 1


def test_a_part_only_planned_is_not_changed():
    ws, _ = _read_note()
    _call(ws, 'add_claim', note='Prefixes', text='New.', evidence=[PAIR])
    for action, args in (('change_claim', {'text': 'B.'}), ('change_search', {'search': 'q4', 'label': 'B'}),
                         ('remove', {'part': 'claim'})):
        assert 'only planned so far' in _call(ws, action, note='Prefixes', claim=2, **args)
    assert len(ws.ops) == 1


def test_a_whole_note_is_not_deleted():
    _refused(_read_note()[0], 'part is claim, search, example or argument', 'remove', note='Prefixes', claim=1,
             part='note')
    assert 'You cannot delete a whole note' in _call(_ws(), 'help')


def test_the_steps_of_a_change_say_what_was_done():
    def said(action, **args):
        return TRACER.describe('grammar_note', {'action': action, 'note': 'Prefixes', 'claim': 2, **args})
    assert said('create_note', text='Verbs') == 'Planned the new grammar note “Verbs”'
    assert said('change_search', search='q3') == 'Planned a change to search “q3” of “Prefixes”'
    assert said('remove', part='argument') == 'Planned to remove the argument of claim 2 of “Prefixes”'
    assert all('Worked on' not in said(a) for a in ACTIONS)


def test_the_approval_counts_each_kind_of_change():
    ws, value = _read_note()
    _call(ws, 'change_claim', note='Prefixes', claim=1, text='B.')
    _call(ws, 'remove', note='Prefixes', claim=1, part='argument')
    _store(ws, {**value, 'applied': [op['id'] for op in ws.ops]})
    service = AssistantService.__new__(AssistantService)
    assert service.page_wrote(ws.client, ws.project.id, ws.ops) == {'changed claims': 1, 'removals': 1}
