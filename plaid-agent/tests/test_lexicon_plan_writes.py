"""What an approved plan of lexicon changes writes: the plan is sent over the
wire and back as the page does it, then run against a client that records its
calls."""

import pytest

from fixtures import VOCAB, FakeClient, document_raw, fake_ws, project_raw
from plaid_client.transforms import transform_request, transform_response

from plaid_agent.igt import plan as igt_plan
from plaid_agent.igt.toolkit import call_tool

FIELDS = {
    'gloss': {'inline': True, 'role': 'gloss'},
    'variantOf': {'inline': False, 'type': 'item'},
    'seeAlso': {'inline': False, 'type': 'item', 'many': True},
    'cross-reference': {'inline': False, 'type': 'item'},
    'see/also': {'inline': False, 'type': 'item'},
}


def item(id, form, **metadata):
    return {'id': id, 'form': form, 'metadata': metadata}


def lex_ws(items, more=()):
    """A workspace over a lexicon of ``items``, and over ``more`` lexicons,
    each ``(id, name, items)``."""
    raw = project_raw()
    raw['vocabs'] = [{**raw['vocabs'][0], 'id': i, 'name': n, 'config': {'igt': {'fields': dict(FIELDS)}}}
                     for i, n in [(VOCAB, 'Lexicon'), *[(i, n) for i, n, _items in more]]]
    c = FakeClient(project=raw, documents={'d1': document_raw()})
    held = {VOCAB: {'id': VOCAB, 'name': 'Lexicon', 'items': list(items)},
            **{i: {'id': i, 'name': n, 'items': list(its)} for i, n, its in more}}
    c._lexicon = held[VOCAB]
    if more:
        c._lexicons_by_id = held
    return fake_ws(c)


def plan(w, name, **args):
    out = call_tool(w, name, args)
    assert not out.startswith('Error'), out
    return out


@pytest.fixture
def written(monkeypatch):
    """``written(ws)``: the lexicon calls an approval of the plan makes, in
    order, metadata changes as ``(entry, {key: value or None})``."""
    monkeypatch.setattr(igt_plan, '_entry_links_now', lambda _c, _p, op: list(op.get('links') or []))

    def run(w):
        ops = transform_response(transform_request({'ops': w.ops}))['ops']
        w.client.calls.clear()
        igt_plan.execute_plan(w.client, ops, source='t', label='t', project=w.project)
        out = []
        for kind, payload in w.client.calls:
            if kind == 'vocab_items.patch_metadata':
                out.append((payload[0], {'/'.join(x['path']): x.get('value') for x in payload[1]}))
            elif kind.startswith('vocab_items.'):
                out.append((kind, payload))
        return out
    return run


NAMED = [item('v-kwatha', 'kwatha'), item('v-nyumba', 'nyumba'),
         item('v-phika', 'phika', **{'cross-reference': 'v-kwatha', 'see/also': 'v-kwatha'})]


def test_the_repairs_of_a_delete_and_a_merge_name_a_field_as_the_lexicon_does(written):
    w = lex_ws(NAMED)
    plan(w, 'delete_entry', entry_form='kwatha')
    assert ('v-phika', {'cross-reference': None, 'see/also': None}) in written(w)
    w = lex_ws(NAMED)
    plan(w, 'merge_entries', keep_form='nyumba', remove_form='kwatha')
    assert ('v-phika', {'cross-reference': 'v-nyumba', 'see/also': 'v-nyumba'}) in written(w)


KWATHA = [item('v-kwatha', 'kwatha', morphType='stem'), item('v-boil', 'kwatha', gloss='boil', parent='v-kwatha', senseOrder=1),
          item('v-phika', 'phika', variantOf='v-kwatha', seeAlso=['v-nyumba']), item('v-nyumba', 'nyumba')]


def lexicon_after(calls, items):
    """The stored metadata once ``calls`` are written over ``items``."""
    held = {i['id']: dict(i['metadata']) for i in items}
    for call in calls:
        if isinstance(call[1], dict) and call[0] in held:
            for k, v in call[1].items():
                if v is None:
                    held[call[0]].pop(k, None)
                else:
                    held[call[0]][k] = v
    return held


def test_a_change_planned_after_a_delete_or_merge_is_the_one_stored(written):
    for removal in ({'name': 'delete_entry', 'entry_form': 'kwatha'},
                    {'name': 'merge_entries', 'keep_form': 'phika', 'remove_form': 'kwatha'}):
        w = lex_ws(KWATHA)
        plan(w, **removal)
        plan(w, 'set_entry_field', entry_form='phika', field='variantOf', value='nyumba')
        assert lexicon_after(written(w), KWATHA)['v-phika']['variantOf'] == 'v-nyumba', removal


def test_a_sense_a_delete_freed_can_be_put_under_another_entry(written):
    w = lex_ws(KWATHA)
    plan(w, 'delete_entry', entry_form='kwatha', entry_id='v-kwatha')
    plan(w, 'make_sense_of', entry_id='v-boil', under_form='phika')
    assert lexicon_after(written(w), KWATHA)['v-boil'] == {
        'gloss': 'boil', 'parent': 'v-phika', 'senseOrder': 1, 'morphType': 'stem'}


def test_two_removals_that_repair_one_field_leave_no_entry_that_is_gone(written):
    items = [*KWATHA, item('v-moto', 'moto'), item('v-x', 'x', variantOf='v-kwatha', seeAlso=['v-kwatha', 'v-nyumba'])]
    w = lex_ws(items)
    plan(w, 'delete_entry', entry_id='v-kwatha')
    plan(w, 'merge_entries', keep_form='moto', remove_form='nyumba')
    assert lexicon_after(written(w), items)['v-x'] == {'seeAlso': ['v-moto']}


def test_a_discarded_plan_leaves_nothing_in_the_next_one():
    def stage(w):
        plan(w, 'delete_entry', entry_id='v-kwatha')
        plan(w, 'set_entry_field', entry_form='phika', field='seeAlso', value='nyumba')
        plan(w, 'senses', action='promote_example', entry_form='phika', document='Text 1', ref='s1.w1')
        return [{k: v for k, v in op.items()} for op in w.ops]
    w = lex_ws(KWATHA)
    first = stage(w)
    call_tool(w, 'discard_plan', {})
    assert w.ops == [] and 'variantOf="kwatha"' in call_tool(w, 'read_lexicon', {})
    assert stage(w) == first


def test_a_sense_moved_and_then_put_under_another_entry_comes_last_there(written):
    items = [item('p', 'p'), item('a', 'p', parent='p', senseOrder=1), item('b', 'p', parent='p', senseOrder=2),
             item('q', 'q'), item('c', 'q', parent='q', senseOrder=1), item('d', 'q', parent='q', senseOrder=2),
             item('x', 'x')]
    w = lex_ws(items)
    plan(w, 'make_sense_of', entry_id='x', under_form='p')
    plan(w, 'senses', action='move', entry_id='x', number=1)
    plan(w, 'make_sense_of', entry_id='x', under_form='q')
    assert lexicon_after(written(w), items)['x'] == {'parent': 'q', 'senseOrder': 3}
