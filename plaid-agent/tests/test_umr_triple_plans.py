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
