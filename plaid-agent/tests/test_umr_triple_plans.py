"""Document-level relations planned one after another: which one a removal
means, a relation written the other way round, a constant made once, and a
node the same plan makes."""

import copy

import pytest

from plaid_agent.umr.toolkit import call_tool
from test_umr_file_numbers import excerpt_raw
from umr_fixtures import document_raw, umr_client, umr_ws


@pytest.fixture
def ws():
    return umr_ws()


def run(ws, name, **args):
    return call_tool(ws, name, {'document': 'Story', **args})


def test_a_removal_that_names_no_relation_asks_which_of_several():
    raw = copy.deepcopy(document_raw())
    layer = raw['text_layers'][0]['token_layers'][2]['span_layers'][0]['relation_layers'][1]
    layer['relations'].append({'id': 'md-2', 'source': 'mc-t', 'target': 'mc-d', 'value': ':subset-of',
                               'metadata': {'umr': {'group': 'coref'}}})
    ws = umr_ws(umr_client(documents={'umr1': raw}))
    out = run(ws, 'delete_triple', a='s2t', b='s1d')
    assert out.startswith('Error: (s2t … s1d) is more than one relation: :same-entity, :subset-of. Give rel'), out
    assert ws.ops == []
    run(ws, 'delete_triple', a='s2t', b='s1d', rel=':subset-of')
    assert [op['relation_id'] for op in ws.ops] == ['md-2']


def test_a_removal_that_names_no_relation_takes_the_only_one(ws):
    run(ws, 'delete_triple', a='s2t', b='s1d')
    assert [op['relation_id'] for op in ws.ops] == ['md-1']


def test_a_document_numbered_by_its_file_is_named_by_those_numbers():
    ws = umr_ws(umr_client(documents={'umr1': excerpt_raw()}))
    run(ws, 'delete_triple', a='s6t', rel=':same-entity', b='s5d')
    assert ws.ops[0]['ref'] == 's6.s6t'
    assert '(s6.s6t)' in call_tool(ws, 'plan_status', {})
    run(ws, 'set_attributes', sentence=5, var='s5d', line=':refer-number plural')
    out = run(ws, 'apply_penman', sentence=5, text='(s5b / bark-01 :ARG0 (s5d / dog) :aspect state)')
    assert 'This plan already changes s5 in "Story"' in out, out


def test_a_constant_two_relations_share_is_planned_once_and_nothing_is_superseded(ws):
    run(ws, 'add_triple', a='author', rel=':full-affirmative', b='s1b')
    out = run(ws, 'add_triple', a='author', rel=':full-affirmative', b='s2r')
    assert 'superseded' not in out, out
    assert [op['kind'] for op in ws.ops] == ['create_node', 'create_triple', 'create_triple']


def test_a_time_relation_written_the_other_way_round_takes_the_place_of_the_first(ws):
    out = run(ws, 'add_triple', a='s1b', rel=':before', b='s2r')
    assert 'write (s2r :before s1b) instead' in out
    out = run(ws, 'add_triple', a='s2r', rel=':before', b='s1b')
    assert 'in place of the planned (s1b :before s2r).' in out, out
    assert [op['label'] for op in ws.ops] == ['(s2r :before s1b)']


def test_a_time_relation_with_another_label_the_other_way_round_is_still_refused(ws):
    run(ws, 'add_triple', a='s1b', rel=':before', b='s2r')
    out = run(ws, 'add_triple', a='s2r', rel=':after', b='s1b')
    assert 'the wrong way round' in out, out
    assert [op['label'] for op in ws.ops] == ['(s1b :before s2r)']


def test_a_node_the_plan_adds_or_renames_is_said_to_be_planned(ws):
    run(ws, 'apply_penman', sentence=2, text='(s2r / run-01 :ARG0 (s2t / thing) :place (s2p / park))')
    out = run(ws, 'add_triple', a='author', rel=':full-affirmative', b='s2p')
    assert out.startswith('Error: "s2p" is a node this plan adds'), out
    call_tool(ws, 'discard_plan', {})
    run(ws, 'apply_penman', sentence=2, text='(s2r / run-01 :ARG0 (s2q / thing))')
    assert 'rename_node' in [op['kind'] for op in ws.ops]
    out = run(ws, 'add_triple', a='s1b', rel=':before', b='s2q')
    assert out.startswith('Error: "s2q" is the name this plan gives s2t'), out
    assert run(ws, 'add_triple', a='s1b', rel=':before', b='s2t').startswith('Planned')
