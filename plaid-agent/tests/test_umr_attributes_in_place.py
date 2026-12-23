"""An attribute keeps its place among a node's children, so a node that holds
the value already is no change, wherever in the node the attribute stands."""

import copy

import pytest

from plaid_agent.umr.plan import execute_plan
from plaid_agent.umr.toolkit import call_tool
from umr_fixtures import document_raw, umr_client, umr_ws


def _spans(raw):
    layer = raw['text_layers'][0]['token_layers'][2]['span_layers'][0]
    return {sp['id']: sp for sp in layer['spans']}


def _ws(**attrs):
    """The fixture with the attributes given by span id."""
    raw = copy.deepcopy(document_raw())
    for sid, given in attrs.items():
        _spans(raw)[sid.replace('_', '-')]['metadata']['umr']['attrs'] = [
            {'rel': r, 'value': v, 'order': i} for i, (r, v) in enumerate(given, 1)]
    return umr_ws(umr_client(documents={'umr1': raw}))


def test_a_node_that_holds_the_value_already_is_not_rewritten():
    ws = _ws(mc_b=[(':aspect', 'performance'), (':polarity', '-')])
    out = call_tool(ws, 'set_attribute_for_concept', {'document': 'Story', 'concept': 'bark-01', 'rel': ':aspect',
                                                      'value': 'performance', 'overwrite': True})
    assert out.startswith('Nothing to change'), out
    out = call_tool(ws, 'set_attributes', {'document': 'Story', 'sentence': 1, 'var': 's1b',
                                           'line': ':polarity - :aspect performance'})
    assert out.startswith('Nothing to change'), out
    assert ws.ops == []


def test_an_overwrite_writes_only_the_node_that_differs():
    ws = _ws(mc_b=[(':aspect', 'performance'), (':polarity', '-')], mc_r=[(':aspect', 'state'), (':polarity', '-')])
    out = call_tool(ws, 'set_attribute_for_concept', {'document': 'Story', 'concept': '-01', 'rel': ':aspect',
                                                      'value': 'performance', 'overwrite': True})
    assert 'on 1 node(s)' in out and 'replacing state on 1' in out, out
    execute_plan(ws.client, ws.ops, source='s', label='l', project=ws.project)
    assert [sid for sid, _ops in ws.client.patches('spans')] == ['mc-r']


NAMED = ('set_attributes', {'document': 'Story', 'sentence': 1, 'var': 's1d',
                            'line': ':refer-number singular :refer-person 3rd'})
WIDE = ('set_attribute_for_concept', {'document': 'Story', 'concept': 'dog', 'rel': ':polarity', 'value': '-'})


@pytest.mark.parametrize('first, second', [(NAMED, WIDE), (WIDE, NAMED)])
def test_a_named_change_and_a_concept_wide_one_of_another_attribute_are_not_planned_together(first, second):
    """The named change's list is what was written, so the wider change's
    attribute was missing on that node although the card counted it."""
    ws = umr_ws()
    assert call_tool(ws, *first).startswith('Planned')
    out = call_tool(ws, *second)
    assert out.startswith('Error: One change in this plan sets :polarity on every node with a concept matching "dog", '
                          's1d among them'), out
    assert "Plan s1d's line with :polarity - in it, or plan the two in separate turns." in out, out
    assert len(ws.ops) == 1


@pytest.mark.parametrize('named_first', [True, False])
def test_the_refusal_of_the_pair_names_a_line_that_is_taken(named_first):
    ws = umr_ws()
    both = (NAMED[0], {**NAMED[1], 'line': NAMED[1]['line'] + ' :polarity -'})
    for step in ([NAMED, WIDE, both, WIDE] if named_first else [WIDE, NAMED, both]):
        out = call_tool(ws, *step)
    assert out.startswith('Planned'), out
    assert {op['kind'] for op in ws.ops} == {'set_attrs', 'attrs_scope'}


@pytest.mark.parametrize('asked_first', [True, False])
def test_the_stored_line_under_a_concept_wide_change_is_not_said_to_stay(asked_first):
    """It answered "Nothing to change", and approval changed the node."""
    ws = umr_ws()
    wide = (WIDE[0], {**WIDE[1], 'rel': ':refer-number', 'value': 'plural', 'overwrite': True})
    call_tool(ws, *wide)
    if asked_first:
        call_tool(ws, NAMED[0], {**NAMED[1], 'line': ':refer-number paucal'})
    before = list(ws.ops)
    out = call_tool(ws, NAMED[0], {**NAMED[1], 'line': ':refer-number singular'})
    assert out.startswith('Error: This plan changes :refer-number on every node with a concept matching "dog"'), out
    assert ws.ops == before


def test_a_named_change_of_the_same_attribute_stands_beside_the_concept_wide_one():
    ws = umr_ws()
    call_tool(ws, *WIDE)
    out = call_tool(ws, 'set_attributes', {'document': 'Story', 'sentence': 1, 'var': 's1d',
                                           'line': ':refer-number singular :polarity +'})
    assert not out.startswith('Error'), out
    assert len(ws.ops) == 2
