"""The ``grammar_note`` tool: what it reads of the user's own notes, what it
plans to add, change and remove, and that every search is checked and counted in
the call that adds it."""

import copy
import json
from types import SimpleNamespace

import pytest

from fixtures import FakeClient, fake_ws

from plaid_agent.core import opkind
from plaid_agent.igt import notes
from plaid_agent.igt.notes import ACTIONS, NOTE_KINDS
from plaid_agent.igt.plan import KIND
from plaid_agent.igt.service import AssistantService
from plaid_agent.igt.toolkit import JOB_LEFT_OUT, TOOLS, WRITE_TOOLS, call_tool
from plaid_agent.igt.trace import TRACER

USER = 'ana@x'
NOTE_ID = '01900000-0000-7000-8000-000000000001'
CLAIM_ID = '01900000-0000-7000-8000-0000000000c1'
GAM, OTHER, NONE = 'w[form="gam"]', 'w[form!="gam"]', 'w[form="zzz"]'
PAIR = [{'pattern': GAM, 'label': 'Is gam'}, {'pattern': OTHER, 'expect_none': True}]


def _value():
    return {'title': 'Prefixes', 'next_handle': 3,
            'claims': [{'id': CLAIM_ID, 'claim': 'Prefixes come first.', 'examples': [], 'argument': 'See {q1}.',
                        'searches': [{'id': 's1', 'handle': 'q1', 'pattern': 'w[form="x"]'}]}],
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


def _claims(ws, *rows, note='Prefixes'):
    return _call(ws, 'add_claims', note=note, claims=list(rows))


def test_a_call_with_patterns_that_do_not_hold_plans_nothing_and_names_each():
    ws = _ws()
    broken = [{'text': 'A.', 'searches': [{'pattern': 'w[nofield="x"]'}, *PAIR]},
              {'text': 'B.', 'searches': [{'pattern': f'{GAM}@a count by a.form'}]}]
    for action, args in (('add_claims', {'note': 'Prefixes'}), ('create_note', {'text': 'New'})):
        out = _call(ws, action, claims=broken, **args)
        first = 1 if action == 'create_note' else 2
        assert f'Claim {first}: ' in out and 'Line 1, column' in out
        assert f'Claim {first + 1}: ' in out and 'counts values' in out
        assert out.count('Nothing was planned') == 1 and ws.ops == []
    _refused(ws, 'Line 1, column', 'add_searches', note='Prefixes', claim=1, searches=broken[0]['searches'])
    # The pattern a model wrote, with the comma it needs.
    typed = {'pattern': 's{ w{ m[form="a"] } !m[form="b"] }'}
    out = _call(ws, 'add_searches', note='Prefixes', claim=1, searches=[typed])
    assert 's{ w{ m[form="a"] }, !m[form="b"] }' in out
    assert ws.ops == []


@pytest.mark.parametrize('row, said', [
    ({'text': 'New.', 'searches': [{'role': 'x', 'pattern': GAM}]}, 'with the keys pattern, label, expect_none'),
    ({'text': 'New.', 'searches': [{'label': 'x'}]}, 'Each search has a pattern'),
    ({'text': 'New.', 'searches': [{'pattern': GAM}, {'pattern': GAM}]}, 'already has the search'),
    ({'text': 'New.', 'evidence': []}, 'with the keys text, searches, argument'),
    ({'searches': []}, 'text is the claim'), ({'text': 'Prefixes come first.'}, 'says that already')])
def test_a_claim_that_does_not_read_is_refused_whole(row, said):
    _refused(_ws(), said, 'add_claims', note='Prefixes', claims=[{'text': 'Fine.'}, row])


def test_a_claim_is_planned_with_its_searches_and_their_counts():
    ws = _ws()
    searches = [*PAIR, {'pattern': NONE, 'expect_none': 'true'}]
    out = _claims(ws, {'text': 'It is gam.', 'searches': searches}, note='prefixes')
    (op,) = ws.ops
    is_gam, other, none = op['searches']
    n = other['found']['hits']
    assert is_gam['found']['hits'] > 0 and n > 0 and none['found']['hits'] == 0
    assert (is_gam['label'], other.get('label')) == ('Is gam', None)
    assert [s.get('expect_none') for s in op['searches']] == [None, True, True]
    assert 'Planned 1 change' in out and f'HITS WHERE NONE ARE EXPECTED: q4 ({n} hits)' in out
    assert f'({n} hits, though none are expected)' in out and '(0 hits, as expected)' in out
    payload = ws.plan_payload()
    assert payload['page_writes'] is True and payload['own'] is True and payload['stamp_choice'] is False
    (row,) = payload['changes']
    assert row['where'] == {'kind': 'note', 'note_id': NOTE_ID, 'title': 'Prefixes'}
    assert row['detail']['claim'] == 'It is gam.' and row['count'] == 1
    assert [s['pattern'] for s in row['detail']['searches']] == [GAM, OTHER, NONE]
    assert row['detail']['searches'][1]['expect_none'] is True
    assert GAM in row['label'] and OTHER in row['label']


def test_nothing_is_refused_for_lacking_a_search_that_expects_none():
    ws = _ws()
    out = _claims(ws, {'text': 'A.', 'searches': PAIR[:1]})
    assert 'Planned 1 change' in out and 'NONE ARE EXPECTED' not in out


def test_the_planned_claim_takes_more_parts_and_reads_back():
    ws = _ws()
    _claims(ws, {'text': 'It is gam.'})
    assert 'q3 ' in _call(ws, 'add_searches', note='Prefixes', claim=2, searches=PAIR)
    assert 'Planned' in _call(ws, 'write_argument', note='Prefixes', claim=2, text='{q3} of them.')
    doc = next(iter(ws.documents()))['name']
    assert 'Planned' in _call(ws, 'pin_example', note='Prefixes', claim=2, document=doc, sentence='s1')
    assert [op['kind'] for op in ws.ops] == ['note_claim', 'note_search', 'note_argument', 'note_example']
    read = _call(ws, 'read', note='Prefixes')
    assert 'Claim 2 (planned): It is gam.' in read and '{q3} of them.' in read
    assert 'q4, expects no hits (planned)' in read and ', though none are expected' in read


def test_a_handle_is_planned_once_after_a_change_is_dropped():
    ws = _ws()
    _call(ws, 'add_searches', note='Prefixes', claim=1, searches=PAIR)
    _call(ws, 'add_searches', note='Prefixes', claim=1, searches=[{'pattern': 'w[form="a"]'}])
    del ws.ops[0]
    assert 'q6 ' in _call(ws, 'add_searches', note='Prefixes', claim=1, searches=PAIR)


def test_reading_lists_the_notes_and_reads_one_with_its_file():
    ws = _ws()
    assert '"Prefixes"' in _call(ws, 'read').replace('⁨', '').replace('⁩', '')
    read = _call(ws, 'read', note='Prefixes')
    assert '  q1: ' in read and 'See {q1}.' in read and 'style.txt' in read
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
    assert 'q1 [machine-made, not checked]' in read


CHECKED = {'by': USER, 'at': 'x', 'snapshot': {'claim': 'Prefixes come first.', 'searches': [
    {'id': 's1', 'handle': 'q1', 'pattern': 'w[form="x"]'}]}}


@pytest.mark.parametrize('edit, said', [
    (lambda c: c.update(argument='Another.'), 'marked as checked'),
    (lambda c: c['searches'][0].update(label='New'), 'marked as checked'),
    (lambda c: c.update(claim='Others.'), 'edited since it was checked'),
    (lambda c: c['searches'][0].update(pattern=GAM), 'edited since it was checked'),
    (lambda c: c['searches'][0].update(expect_none=True), 'edited since it was checked'),
    (lambda c: c['searches'].clear(), 'edited since it was checked'),
    (lambda c: c.update(argument_prov={'prov': 'inferred'}), 'edited since it was checked'),
    (lambda c: c['checked'].update(removed=['example']), 'edited since it was checked')])
def test_a_checked_claim_that_was_edited_since_is_read_as_one(edit, said):
    value = _value()
    claim = value['claims'][0]
    claim['checked'] = copy.deepcopy(CHECKED)
    edit(claim)
    ws = _ws(value)
    assert f'Claim 1 ({said})' in _call(ws, 'read', note='Prefixes')
    # What this plan adds is not in the note yet.
    _call(ws, 'add_searches', note='Prefixes', claim=1, searches=PAIR)
    assert f'Claim 1 ({said})' in _call(ws, 'read', note='Prefixes')


def test_a_search_past_the_limit_is_said_not_to_be_counted():
    value = _value()
    claim = value['claims'][0]
    claim['searches'] = [{'id': f's{n}', 'handle': f'q{n}', 'pattern': NONE} for n in range(1, 22)]
    ws = _ws(value)
    read = _call(ws, 'read', note='Prefixes')
    assert 'Only the first 20 searches are counted below. Read a claim by itself' in read
    (last,) = [line for line in read.splitlines() if line.startswith('  q21')]
    assert read.count('0 hits') == 20 and last.endswith(': not counted here')
    assert 'Only the first' not in _call(_ws(), 'read', note='Prefixes')


def test_a_text_block_whose_claim_is_gone_is_read_last():
    value = _value()
    value['texts'] = [{'id': 't1', 'text': 'Lost.', 'after': 'c0'}, {'id': 't2', 'text': 'Last.', 'after': CLAIM_ID}]
    read = _call(_ws(value), 'read', note='Prefixes')
    assert read.index('Claim 1') < read.index('Last.') < read.index('Lost.')


def test_a_plan_holds_one_note_and_nothing_else():
    ws = _ws()
    other = copy.deepcopy(_value())
    other['title'] = 'Other'
    ws.client.user_data.put(USER, f'igt:grammar-note:{ws.project.id}:{NOTE_ID[:-1]}2', other)
    _claims(ws, {'text': 'A.'})
    assert 'one grammar note' in _claims(ws, {'text': 'B.'}, note='Other')
    doc = next(iter(ws.documents()))['name']
    assert 'plan of its own' in call_tool(ws, 'add_comment', {'document': doc, 'ref': 's1', 'body': 'Hm'})
    assert len(ws.ops) == 1


def test_a_reader_may_plan_for_their_own_note_and_nothing_else(monkeypatch):
    ws = _ws()
    monkeypatch.setattr(ws, 'requester_role', lambda: 'reader')
    monkeypatch.setattr(ws, 'requester_is_admin', lambda: False)
    assert 'Planned' in _claims(ws, {'text': 'A.'})
    ws.ops.clear()
    doc = next(iter(ws.documents()))['name']
    call_tool(ws, 'add_comment', {'document': doc, 'ref': 's1', 'body': 'Hm'})
    assert ws.ops == []


def test_the_approval_reads_back_what_the_page_wrote():
    ws = _ws()
    _claims(ws, {'text': 'A.'})
    service = AssistantService.__new__(AssistantService)
    assert service.page_wrote(ws.client, ws.project.id, ws.ops) is None
    ws.client.user_data.put(USER, f'igt:grammar-note:{ws.project.id}:{NOTE_ID}',
                            {**_value(), 'applied': [ws.ops[0]['id']]})
    assert service.page_wrote(ws.client, ws.project.id, ws.ops) == {'claims': 1}


def test_the_tool_is_short_opt_in_and_no_jobs():
    spec = next(t for t in TOOLS if t['function']['name'] == 'grammar_note')
    assert len(spec['function']['description']) < 200 and len(json.dumps(spec)) < 2000
    assert 'grammar_note' in WRITE_TOOLS and 'grammar_note' in JOB_LEFT_OUT
    assert set(NOTE_KINDS) == set(opkind.shaped(KIND, 'note'))
    assert 'checked and counted when added' in spec['function']['description']
    said = _call(_ws(), 'help')
    assert 'Plan one only when the user asks' in said and 'do not check patterns one by one' in said


def test_the_example_of_the_help_is_a_call_that_reads():
    said = _call(_ws(), 'help')
    (line,) = [line for line in said.split('\n') if line.startswith('{"action"')]
    # This project calls the field another name.
    example = json.loads(line.replace('gloss=', '`Morph Gloss`='))
    ws = _ws()
    out = call_tool(ws, 'grammar_note', example)
    assert 'Planned 4 changes' in out, out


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
    """A note with a claim that has two searches, one that expects none, an
    example and an argument."""
    value = _value()
    value['next_handle'] = 4
    claim = value['claims'][0]
    claim['searches'][0]['label'] = 'Old label'
    claim['searches'].append({'id': 's2', 'handle': 'q2', 'expect_none': True, 'pattern': 'w[form="y"]'})
    ws = _ws(value)
    sentences = [s for d in ws.documents() for s in ws.doc(d['name']).sentences]
    claim['examples'] = [{'doc': next(iter(ws.documents()))['id'], 'sentence': sentences[0].id, 'search': 's1'}]
    _store(ws, value)
    return ws, value


def _store(ws, value):
    ws.client.user_data.put(USER, f'igt:grammar-note:{ws.project.id}:{NOTE_ID}', copy.deepcopy(value))


def _read_note():
    ws, value = _full()
    assert 'q2, expects no hits' in _call(ws, 'read', note='Prefixes')
    return ws, value


def _detail(ws):
    (row,) = ws.plan_payload()['changes']
    return row['detail']


def test_a_whole_note_is_one_call():
    ws = _ws()
    out = _call(ws, 'create_note', text=' Word  order ', claims=[
        {'text': 'The verb is last.', 'searches': PAIR, 'argument': 'All {q1}.'}, {'text': 'B.', 'searches': PAIR[:1]}])
    assert 'Planned 4 changes' in out and 'Claim 1: q1 ' in out and 'Claim 2: q3 ' in out
    # The notes there are, one nearly of this title perhaps.
    assert "The user's other notes: " in out and 'Prefixes' in out
    created, claim, argument, last = ws.ops
    assert (created['kind'], created['text']) == ('note_create', 'Word order')
    assert {op['note'] for op in ws.ops} == {created['note']}
    assert (claim['number'], last['number'], argument['argument']) == (1, 2, 'All {q1}.')
    changes = ws.plan_payload()['changes']
    row = changes[0]
    # Its claim stands right over it on the card, and is not said again.
    assert changes[2]['detail']['with_claim'] is True
    assert row['where'] == {'kind': 'note', 'note_id': created['note'], 'title': 'Word order', 'created': True}
    assert row['detail'] == {'title': 'Word order', 'new': True, 'note': created['note']}
    assert 'Claim 1 (planned): The verb is last.' in _call(ws, 'read', note='Word order')
    assert 'one grammar note' in _claims(ws, {'text': 'B.'})


def test_the_note_planned_in_the_turn_needs_no_name():
    ws = _ws()
    _refused(ws, 'exactly as it is written', 'add_claims', claims=[{'text': 'A.'}])
    _call(ws, 'create_note', text='Nafsan verbal morphology')
    assert 'Planned 1 change' in _call(ws, 'add_claims', claims=[{'text': 'A.'}])
    assert 'Planned 1 change' in _call(ws, 'add_searches', claim=1, searches=PAIR)
    assert len({op['note'] for op in ws.ops}) == 1
    # A title nearly right is not guessed at.
    out = _claims(ws, {'text': 'B.'}, note='Nafsan verb morphology')
    assert 'Nafsan verbal morphology' in out and 'Leave note out' in out and len(ws.ops) == 3


def test_a_note_goes_by_its_id_too():
    assert 'Planned 1 change' in _claims(_ws(), {'text': 'A.'}, note=NOTE_ID)


def test_a_note_is_created_for_someone_with_none_and_not_twice():
    ws = _ws(user='ben@x')
    assert 'create_note' in _claims(ws, {'text': 'A.'}, note='Word order')
    out = _call(ws, 'create_note', text='Word order')
    assert 'Planned' in out and 'other notes' not in out
    _refused(_ws(), 'called', 'create_note', text='prefixes')


CHANGES = [('change_title', {'text': 'Affixes'}, 'The title'), ('change_claim', {'claim': 1, 'text': 'Other.'}, 'Claim 1'),
           ('change_search', {'claim': 1, 'search': 'q1', 'pattern': GAM}, 'q1'),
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
    claim['searches'][0].update(pattern='w[form="mine"]')
    claim['examples'][0]['sentence'] = 'another'
    _store(ws, edited)
    _refused(ws, f'{part} was edited since you read the note', action, note='Prefixes', **_with_document(ws, args))
    _store(ws, value)
    assert 'Planned 1 change' in _call(ws, action, note='Prefixes', **_with_document(ws, args))


def test_an_edit_made_while_the_note_is_read_is_not_taken_for_read(monkeypatch):
    ws, value = _full()
    edited = copy.deepcopy(value)
    edited['claims'][0]['claim'] = 'My own fix.'
    count = notes.count_card
    monkeypatch.setattr(notes, 'count_card', lambda *a: (_store(ws, edited), count(*a))[1])
    assert 'Prefixes come first.' in _call(ws, 'read', note='Prefixes')
    _refused(ws, 'was edited since you read the note', 'change_claim', note='Prefixes', claim=1, text='Other.')


def test_a_part_put_back_to_what_the_note_has_is_no_change():
    """Approved, it would mark the user's own words as machine-made."""
    ws, value = _full()
    value['texts'] = [{'id': 't1', 'text': 'Block.', 'after': None}]
    _store(ws, value)
    _call(ws, 'read', note='Prefixes')
    on = {'note': 'Prefixes', 'claim': 1}
    for action, args, there, back in [
            ('change_title', {'note': NOTE_ID}, {'text': 'X'}, {'text': 'Prefixes'}),
            ('change_text', {'note': 'Prefixes', 'block': 1}, {'text': 'X'}, {'text': 'Block.'}),
            ('change_claim', on, {'text': 'X'}, {'text': 'Prefixes come first.'}),
            ('write_argument', on, {'text': 'X'}, {'text': 'See {q1}.'}),
            ('change_search', {**on, 'search': 'q1'}, {'label': 'X'}, {'label': 'Old label'})]:
        assert 'Planned 1 change' in _call(ws, action, **args, **there)
        out = _call(ws, action, **args, **back)
        assert 'out of the plan again' in out and 'now holds 0 changes' in out, out
        assert ws.ops == []


def test_white_space_around_a_text_of_the_user_is_no_change():
    ws, value = _full()
    value['title'] = 'Prefixes '
    value['texts'] = [{'id': 't1', 'text': 'Block.\n\n', 'after': None}]
    value['claims'][0].update(claim='Prefixes come first. ', argument='See {q1}. ')
    _store(ws, value)
    _call(ws, 'read', note='Prefixes')
    on = {'note': 'Prefixes', 'claim': 1}
    for action, args, text in [('change_title', {'note': NOTE_ID}, 'Prefixes'),
                               ('change_text', {'note': 'Prefixes', 'block': 1}, 'Block.'),
                               ('change_claim', on, 'Prefixes come first.'),
                               ('write_argument', on, 'See {q1}.')]:
        assert 'already' in _call(ws, action, **args, text=text)
        assert 'Planned 1 change' in _call(ws, action, **args, text='X')
        assert 'out of the plan again' in _call(ws, action, **args, text=text)
        assert ws.ops == []


def test_a_stored_search_that_counts_by_a_value_is_counted_and_keeps_its_pattern():
    """The user adds one in the app, where it shows its hits."""
    ws, value = _full()
    counted = f'{OTHER}@a count by a.form'
    value['claims'][0]['searches'][0]['pattern'] = counted
    _store(ws, value)
    read = _call(ws, 'read', note='Prefixes')
    assert 'counts values' not in read and 'fails' not in read
    change = {'note': 'Prefixes', 'claim': 1, 'search': 'q1'}
    assert 'Planned 1 change' in _call(ws, 'change_search', label='Forms', **change)
    (op,) = ws.ops
    plain = _call(_ws(), 'add_searches', note='Prefixes', claim=1, searches=[{'pattern': OTHER}])
    assert op['pattern'] == counted and f'({op["found"]["hits"]} hits' in plain
    _call(ws, 'change_search', pattern=GAM, **change)
    assert _detail(ws)['search']['was']['found'] == op['found']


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
    out = _call(ws, 'change_search', note='Prefixes', claim=1, search='{q1}', pattern=GAM)
    assert 'q1 “' in out
    was, now = _detail(ws)['search']['was'], _detail(ws)['search']['now']
    assert (was['pattern'], was['label'], was['found']['hits']) == ('w[form="x"]', 'Old label', 0)
    assert (now['pattern'], now['label']) == (GAM, 'Old label') and now['found']['hits'] > 0
    # A label beside it is one change of the search, made from what is stored.
    _call(ws, 'change_search', note='Prefixes', claim=1, search='q1', label='')
    (op,) = ws.ops
    assert (op['pattern'], op['search_label'], op['was']['label']) == (GAM, '', 'Old label')


def test_a_changed_search_that_no_longer_read_has_no_count_before():
    ws, value = _full()
    value['claims'][0]['searches'][0]['pattern'] = 'w[nofield="x"]'
    _store(ws, value)
    _call(ws, 'read', note='Prefixes')
    _call(ws, 'change_search', note='Prefixes', claim=1, search='q1', pattern=GAM)
    assert _detail(ws)['search']['was']['found'] is None


def test_a_changed_pattern_is_checked_as_a_new_one_is():
    ws, _ = _read_note()
    change = {'note': 'Prefixes', 'claim': 1, 'search': 'q1'}
    _refused(ws, 'Line 1, column', 'change_search', pattern='w[nofield="x"]', **change)
    _refused(ws, 'already has the search', 'change_search', pattern='w[form="y"]', **change)
    _refused(ws, 'counts values', 'change_search', pattern='w[form="z"]@a count by a.form', **change)
    _refused(ws, 'reads so already', 'change_search', **change)


def test_what_a_search_expects_is_changed_like_its_pattern():
    ws, _ = _read_note()
    out = _call(ws, 'change_search', note='Prefixes', claim=1, search='q1', pattern=GAM, expect_none=True)
    assert 'HITS WHERE NONE ARE EXPECTED: q1' in out
    search = _detail(ws)['search']
    assert (search['was']['expect_none'], search['now']['expect_none']) == (False, True)
    assert 'q1 "Old label", expects no hits (change planned)' in _plain(_call(ws, 'read', note='Prefixes'))
    # The pattern again: what it expects stays.
    _call(ws, 'change_search', note='Prefixes', claim=1, search='q1', pattern=NONE)
    assert (ws.ops[0]['pattern'], ws.ops[0]['expect_none']) == (NONE, True)
    assert 'Planned' in _call(ws, 'remove', note='Prefixes', claim=1, part='search', search='q2')


def _plain(said):
    return said.replace('\u2068', '').replace('\u2069', '')


def test_a_removal_shows_all_the_text_that_goes():
    ws, _ = _read_note()
    _call(ws, 'remove', note='Prefixes', claim=1, part='claim')
    detail = _detail(ws)
    assert detail['claim'] == 'Prefixes come first.' and detail['removed']['argument'] == 'See {q1}.'
    assert [(s['handle'], s['expect_none']) for s in detail['removed']['searches']] == [('q1', False), ('q2', True)]
    (example,) = detail['removed']['examples']
    assert example['ref'] == 's1'
    assert 'Claim 1 (planned to be removed)' in _call(ws, 'read', note='Prefixes')
    # No part of it is changed any more, and the next claim is still claim 2.
    assert 'already removes claim 1' in _call(ws, 'change_claim', note='Prefixes', claim=1, text='B.')
    assert 'Claim 2.' in _claims(ws, {'text': 'New.'})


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
    _claims(ws, {'text': 'New.', 'searches': PAIR})
    for action, args in (('change_claim', {'text': 'B.'}), ('change_search', {'search': 'q4', 'label': 'B'}),
                         ('remove', {'part': 'claim'})):
        assert 'only planned so far' in _call(ws, action, note='Prefixes', claim=2, **args)
    assert len(ws.ops) == 1


def test_a_whole_note_is_not_deleted():
    _refused(_read_note()[0], 'part is claim, search, example, argument or text', 'remove', note='Prefixes', claim=1,
             part='note')
    assert 'You cannot delete a whole note' in _call(_ws(), 'help')


def test_the_steps_of_a_change_say_what_was_done():
    def said(action, **args):
        return TRACER.describe('grammar_note', {'action': action, 'note': 'Prefixes', 'claim': 2, **args})
    assert said('create_note', text='Verbs') == 'Planned the new grammar note “Verbs”'
    assert said('create_note', text='Verbs', claims=[{}, {}]) == \
        'Planned the new grammar note “Verbs” with 2 claims'
    assert said('add_claims', claims=[{}]) == 'Planned a claim for the grammar note “Prefixes”'
    assert said('add_claims', note=None, claims=[{}, {}]) == 'Planned 2 claims for the new note'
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


# --- text blocks ------------------------------------------------------------------

def _with_texts():
    value = _value()
    value['texts'] = [{'id': 't1', 'text': 'On {q1}.', 'after': None}, {'id': 't2', 'text': 'Last.', 'after': CLAIM_ID}]
    return _ws(value)


def test_a_note_is_planned_whole_with_its_text_blocks_in_order():
    ws = _ws()
    rows = [{'prose': 'Opening.'}, {'text': 'It is gam.', 'searches': PAIR}, {'prose': '{q1} so far.'}, {'text': 'B.'}]
    out = _call(ws, 'create_note', text='New', claims=rows)
    assert 'Planned 5 changes' in out and 'Claim 1: q1' in out and 'Claim 2.' in out
    _, opening, claim, middle, last = ws.ops
    assert [op['kind'] for op in ws.ops[1:]] == ['note_text', 'note_claim', 'note_text', 'note_claim']
    assert (opening['after'], middle['after']) == (None, claim['claim'])
    rows = [r['detail'] for r in ws.plan_payload()['changes']]
    assert rows[1] == {'block': opening['block'], 'text': 'Opening.'}
    read = _call(ws, 'read', note='New')
    parts = ['Text block 1 (planned):\nOpening.', 'Claim 1 (planned)', 'Text block 2 (planned):\n{q1} so far.', 'Claim 2']
    assert [read.index(p) for p in parts] == sorted(read.index(p) for p in parts)


def test_a_text_block_takes_no_other_keys():
    _refused(_ws(), 'A text block has the key prose', 'add_claims', note='Prefixes',
             claims=[{'prose': 'x', 'text': 'y'}])


@pytest.mark.parametrize('after, place, claim', [(None, 1, CLAIM_ID), (0, 0, None), (1, 1, CLAIM_ID)])
def test_a_text_block_is_added_at_a_place(after, place, claim):
    ws = _ws()
    assert 'Planned 1 change' in _call(ws, 'add_text', note='Prefixes', text='More.', after=after)
    assert ws.ops[0]['after'] == claim
    assert ws.plan_payload()['changes'][0]['detail']['after'] == place


def test_a_text_block_is_changed_or_removed_as_it_was_read():
    ws = _with_texts()
    _refused(ws, 'Read the note first', 'change_text', note='Prefixes', block=1, text='New.')
    read = _call(ws, 'read', note='Prefixes')
    assert read.index('Text block 1:') < read.index('Claim 1') < read.index('Text block 2:')
    _refused(ws, 'has 2 text blocks', 'change_text', note='Prefixes', block=3, text='New.')
    _refused(ws, 'reads so already', 'change_text', note='Prefixes', block=2, text='Last.')
    _call(ws, 'change_text', note='Prefixes', block=1, text='New.')
    _call(ws, 'remove', note='Prefixes', part='text', block=2)
    change, remove = (r['detail'] for r in ws.plan_payload()['changes'])
    assert change == {'block': 't1', 'text': 'New.', 'was': 'On {q1}.'}
    assert remove == {'block': 't2', 'removed': {'part': 'text', 'text': 'Last.'}}
    assert 'already changes text block 1' in _call(ws, 'remove', note='Prefixes', part='text', block=1)
    assert 'already removes text block 2' in _call(ws, 'change_text', note='Prefixes', block=2, text='x')


def test_a_text_block_that_names_a_removed_search_is_said():
    ws = _with_texts()
    _call(ws, 'read', note='Prefixes')
    out = _call(ws, 'remove', note='Prefixes', claim=1, part='search', search='q1')
    assert 'Text block 1 still names q1' in out and 'The argument of claim 1 still names q1' in out


# --- links ------------------------------------------------------------------------

def _first_doc(ws):
    return ws.doc(next(iter(ws.documents()))['id'])


def _cite(doc, ref):
    return f'<cite doc="{doc.name}" ref="{ref}"/>'


def test_a_citation_in_prose_becomes_a_link_and_the_answer_says_to_what():
    ws = _ws()
    doc = _first_doc(ws)
    s = doc.sentences[0]
    word = s.words[0]
    rows = [{'prose': f'See {_cite(doc, "s1.w1")} in {_cite(doc, "s1")}.'},
            {'text': 'A.', 'argument': f'Again {_cite(doc, "s1.w1")}, {{q1}}.', 'searches': PAIR[:1]}]
    out = _call(ws, 'create_note', text='New', claims=rows)
    _, block, _, argument = ws.ops
    assert block['text'] == 'See {r1} in {r2}.' and argument['argument'] == 'Again {r1}, {q1}.'
    r1, r2 = block['links']
    assert (r1['doc'], r1['sentence'], r1['token']) == (doc.id, s.id, word.id)
    assert r1['was'] == {'text': word.surface, 'gloss': r1['was']['gloss'], 'document': doc.name, 'number': 1}
    assert 'token' not in r2 and r2['was']['text'] == ' '.join(w.surface for w in s.words)
    assert argument['links'] == [r1]
    assert out.count('{r1} is ') == 1 and word.surface in out
    assert ws.plan_payload()['changes'][1]['detail']['links'] == [r1, r2]
    assert _call(ws, 'read', note='New').count('{r1} (planned): ') == 1


def test_a_link_stays_with_a_text_that_is_planned_anew():
    ws = _with_texts()
    cite = _cite(_first_doc(ws), 's1.w1')
    _call(ws, 'read', note='Prefixes')
    for text in (f'See {cite}.', f'Do see {cite}.', 'See {r1}, yes.'):
        assert 'Links: {r1} is ' in _call(ws, 'write_argument', note='Prefixes', claim=1, text=text)
        [op] = ws.ops
        assert '{r1}' in op['argument'] and [k['handle'] for k in op['links']] == ['r1']
        assert 'planned' not in op['links'][0]
    # Another text naming it has it still once the first no longer does.
    _call(ws, 'change_text', note='Prefixes', block=1, text='{r1} here.')
    _call(ws, 'write_argument', note='Prefixes', claim=1, text='Nothing.')
    argument, block = ws.ops
    assert 'links' not in argument and [k['handle'] for k in block['links']] == ['r1']


@pytest.mark.parametrize('ref, said', [('s999', 'sentences'), ('s1.w99', 'words'), ('s1.w1.m9', 'morphemes'),
                                       ('s1.w1,w2', 'one item'), ('', 'one item')])
def test_a_citation_that_names_nothing_is_refused_with_the_reason(ref, said):
    ws = _ws()
    cite = _cite(_first_doc(ws), ref)
    for action, args in (('write_argument', {'claim': 1, 'text': cite}), ('add_text', {'text': cite}),
                         ('add_claims', {'claims': [{'text': 'A.', 'argument': cite}]})):
        out = _call(ws, action, note='Prefixes', **args)
        assert said in out and 'Nothing was planned' in out, out
        assert ws.ops == []
    _refused(ws, 'no link {r7}', 'add_text', note='Prefixes', text='See {r7}.')
    _refused(ws, 'Nothing was planned', 'add_text', note='Prefixes', text='<cite doc="Nowhere" ref="s1"/>')


@pytest.mark.parametrize('metadata, text', [({'form': 'ar'}, 'ar'), ({'form': ''}, ''), ({}, 'Gam-ar')])
def test_a_link_keeps_the_form_as_the_note_reads_it(metadata, text):
    ws = _ws()
    doc = _first_doc(ws)
    doc.sentences[1].words[0].morphemes[1].metadata = metadata
    _call(ws, 'add_text', note='Prefixes', text=_cite(doc, 's2.w1.m2'))
    assert ws.ops[0]['links'][0]['was']['text'] == text


def test_a_link_to_a_word_has_the_word_field_where_morphemes_are_turned_off():
    ws = _ws()
    ws.project.morphemes_shown = False
    word = _first_doc(ws).sentences[0].words[0]
    field = ws.project.fields_by_scope('Word')[0]
    word.fields[field.name] = SimpleNamespace(value='heron')
    assert notes._gloss(ws.project, word) == 'heron'


def test_a_claim_holds_no_citation():
    ws = _ws()
    text = f'As in {_cite(_first_doc(ws), "s1.w1")}.'
    _call(ws, 'read', note='Prefixes')
    _refused(ws, 'holds no links', 'change_claim', note='Prefixes', claim=1, text=text)
    _refused(ws, 'holds no links', 'add_claims', note='Prefixes', claims=[{'text': text}])


def test_a_link_reads_back_with_its_target_and_how_it_was():
    ws = _ws()
    doc = _first_doc(ws)
    sentence, word = doc.sentences[0], doc.sentences[0].words[0]
    was = {'text': 'old', 'gloss': 'OLD', 'document': 'Before', 'number': 4}
    value = _value()
    value['links'] = [{'handle': 'r2', 'doc': doc.id, 'sentence': sentence.id, 'token': word.id, 'was': was},
                      {'handle': 'r3', 'doc': doc.id, 'sentence': sentence.id, 'token': 'gone', 'was': was}]
    value['next_link'] = 4
    value['claims'][0]['argument'] = 'See {r2} and {r3}.'
    ws = _ws(value)
    read = _call(ws, 'read', note='Prefixes', claim=1).replace('⁨', '').replace('⁩', '')
    assert f'{{r2}}: "{doc.name}" s1.w1 "{word.surface}"' in read and 'linked when it was "old" "OLD"' in read
    assert '{r3}: deleted from its text. It was "old" "OLD" in "Before" s4' in read
    # The same item keeps its handle, another takes the next one.
    _call(ws, 'write_argument', note='Prefixes', claim=1, text=f'{{r3}} {_cite(doc, "s1.w1")} {_cite(doc, "s1")}')
    assert ws.ops[0]['argument'] == '{r3} {r2} {r4}'
    assert [k['handle'] for k in ws.ops[0]['links']] == ['r4']
