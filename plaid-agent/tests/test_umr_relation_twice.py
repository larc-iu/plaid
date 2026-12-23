"""A relation written twice in the text of a graph (umr-app-r1#4): the canvas
and Text mode refuse it, and apply_penman stored it twice. One of two alike
that an imported file brought can be taken out, and both can stay."""

import copy

import pytest
from umr_fixtures import RELATION_LAYER, SENTENCE_1_PENMAN, document_raw, umr_client, umr_ws

from plaid_agent.umr.toolkit import call_tool


def _apply(ws, text, **kw):
    return call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1, 'text': text, **kw})


def _stored_twice():
    """Sentence 1 as a file that writes `:ARG0 s1d` twice leaves it."""
    raw = copy.deepcopy(document_raw())
    for text_layer in raw['text_layers']:
        for token_layer in text_layer['token_layers']:
            for span_layer in token_layer.get('span_layers', []):
                for layer in span_layer.get('relation_layers', []):
                    if layer['id'] == RELATION_LAYER:
                        layer['relations'].append(
                            {'id': 'mr-9', 'source': 'mc-b', 'target': 'mc-d', 'value': ':ARG0',
                             'metadata': {'umr': {'order': 7}}})
    return umr_ws(umr_client(documents={'umr1': raw}))


TWICE = SENTENCE_1_PENMAN.replace(':aspect performance', ':ARG0 s1d\n    :aspect performance')


@pytest.mark.parametrize('text', [
    TWICE,
    SENTENCE_1_PENMAN.replace(':aspect performance',
                              ':ARG1 (s1x / thing :mod s1d :mod s1d) :aspect performance'),
])
def test_a_relation_written_twice_is_refused_and_stages_nothing(text):
    ws = umr_ws()
    assert 's1d more than once' in _apply(ws, text)
    assert ws.ops == []


@pytest.mark.parametrize('reorder', [False, True])
def test_one_of_two_stored_alike_can_be_taken_out(reorder):
    ws = _stored_twice()
    _apply(ws, SENTENCE_1_PENMAN, reorder=reorder)
    assert [op['relation_id'] for op in ws.ops if op['kind'] == 'delete_edge'] == ['mr-9']
    assert not [op for op in ws.ops if op['kind'] == 'create_edge']


def test_two_stored_alike_can_stay():
    ws = _stored_twice()
    assert _apply(ws, TWICE).startswith('Nothing to change')
    assert ws.ops == []
