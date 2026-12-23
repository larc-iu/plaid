"""The worklist over the project counts the words it lists for a document:
a word whose lemma span is empty has no lemma, and a token no UD word is on
yet is a word with nothing on it."""

import pytest

from live import live_client  # noqa: F401 - fixture
from plaid_agent.ud.project import load_project
from plaid_agent.ud.toolkit import call_tool
from plaid_agent.ud.tools import Workspace
from test_ud_discard_live import seed_ud
from ud_fixtures import LEMMA, WORD_LAYER, document_raw


def _layer(raw, lid):
    return next(sl for sl in raw['text_layers'][0]['token_layers'][2]['span_layers'] if sl['id'] == lid)


@pytest.fixture
def ws(live_client):  # noqa: F811
    """Vamos' lemma emptied, its span and stamp the machine's, and "Corre"
    left with no UD word."""
    raw = document_raw()
    vamos = next(sp for sp in _layer(raw, LEMMA)['spans'] if sp['id'] == 'sp-l1')
    vamos.update(value=None, metadata={'prov': 'inferred', 'provSource': 'service:ud:parse'})
    words = raw['text_layers'][0]['token_layers'][2]
    assert words['id'] == WORD_LAYER
    words['tokens'] = [t for t in words['tokens'] if t['id'] != 'uw-5']
    s = seed_ud(live_client, {'ud1': raw}, 'ud-agent worklist live test')
    yield Workspace(s.client, load_project(s.client, s.project_id))
    s.delete()


# Words with none: lemma Vamos, Corre and the second full stop. UPOS Corre
# and the full stop. The heads the same two.
@pytest.mark.parametrize('field, n', [('lemma', 3), ('upos', 2), ('xpos', 7), ('features', 6), ('deprel', 2)])
def test_missing_counts_the_same_words_for_the_project_and_the_document(ws, field, n):
    assert f'{field}: {n} word(s) with none in ' in call_tool(
        ws, 'worklist', {'kind': 'missing', 'field': field, 'document': 'Viaje'})
    assert f'{field}: {n} word(s) with none, in 1 document(s)' in call_tool(
        ws, 'worklist', {'kind': 'missing', 'field': field})


def test_an_empty_machine_lemma_waits_nowhere(ws):
    for args in ({'document': 'Viaje'}, {}):
        out = call_tool(ws, 'worklist', {'kind': 'unverified', 'field': 'lemma', **args})
        assert out.startswith('Nothing is waiting for review'), out
    assert call_tool(ws, 'confirm', {'documents': ['all'], 'field': 'lemma'}).startswith(
        'Error: Nothing is waiting for review anywhere')
    assert 'upos: 1 unconfirmed machine value(s)' in call_tool(ws, 'worklist', {'field': 'upos'})
