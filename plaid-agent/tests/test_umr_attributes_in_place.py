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
    assert len(ws.ops) == 1


def test_a_named_change_of_the_same_attribute_stands_beside_the_concept_wide_one():
    ws = umr_ws()
    call_tool(ws, *WIDE)
    out = call_tool(ws, 'set_attributes', {'document': 'Story', 'sentence': 1, 'var': 's1d',
                                           'line': ':refer-number singular :polarity +'})
    assert not out.startswith('Error'), out
    assert len(ws.ops) == 2
