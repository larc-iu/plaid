"""Reshaping a token beside what the plan already says of its words: a split
of a token with no UD word, and asking for the stored words back."""

import copy

import pytest

from plaid_agent.ud.project import load_project
from plaid_agent.ud.toolkit import call_tool
from plaid_agent.ud.tools import Workspace
from ud_fixtures import PID, WORD_LAYER, FakeClient, document_raw, project_raw


def _ws(without=()):
    """The fixture, with the UD words ``without`` never made."""
    raw = copy.deepcopy(document_raw())
    layer = next(tk for tk in raw['text_layers'][0]['token_layers'] if tk['id'] == WORD_LAYER)
    layer['tokens'] = [t for t in layer['tokens'] if t['id'] not in without]
    for sl in layer['span_layers']:
        sl['spans'] = [sp for sp in sl['spans'] if not set(sp['tokens']) & set(without)]
        for rl in sl.get('relation_layers') or []:
            held = {sp['id'] for sp in sl['spans']}
            rl['relations'] = [r for r in rl['relations'] if {r['source'], r['target']} <= held]
    client = FakeClient(project=project_raw(), documents={'ud1': raw})
    return Workspace(client, load_project(client, PID))


def run(ws, name, **args):
    return call_tool(ws, name, {'document': 'Viaje', **args})


SPLIT = ('split_token', {'ref': 's1.w4', 'parts': ['ma', 'r']})


@pytest.mark.parametrize('write', [('set_field', {'refs': ['s1.w4'], 'field': 'upos', 'value': 'NOUN'}),
                                   ('set_head', {'ref': 's1.w4', 'head': 's1.w1', 'deprel': 'obl'}),
                                   ('set_head', {'ref': 's1.w5 "."', 'head': 's1.w4', 'deprel': 'punct'})])
@pytest.mark.parametrize('split_first', [True, False])
def test_a_split_and_a_value_on_a_token_with_no_word_are_refused_as_they_are_planned(write, split_first):
    ws = _ws(without=('uw-3',))
    first, second = (SPLIT, write) if split_first else (write, SPLIT)
    assert 'Planned' in run(ws, first[0], **first[1])
    out = run(ws, second[0], **second[1])
    assert out.startswith('Error: This plan both splits a token that has no UD word yet and annotates its word.'), out
    assert len(ws.ops) == 1


def test_a_split_and_a_value_on_a_stored_word_are_planned_together():
    ws = _ws()
    run(ws, SPLIT[0], **SPLIT[1])
    assert 'Planned' in run(ws, 'set_field', refs=['s1.w4'], field='upos', value='PROPN')
    assert len(ws.ops) == 2


@pytest.mark.parametrize('first', [('set_words', {'ref': 's1.w4', 'forms': ['ma', 'r']}), SPLIT,
                                   ('set_words', {'ref': 's1.w4', 'forms': ['mare']})])
def test_asking_for_the_stored_words_takes_the_planned_reshape_back(first):
    ws = _ws()
    assert 'Planned' in run(ws, first[0], **first[1])
    out = run(ws, 'set_words', ref='s1.w4', forms=['mar'])
    assert out == 'Took back what this plan does to "mar" in s1: it stays "mar".', out
    assert ws.ops == []
    assert run(ws, 'set_words', ref='s1.w4', forms=['mar']).startswith('Error: Nothing to change')


def test_a_second_respelling_leaves_no_form_of_the_first():
    ws = _ws()
    run(ws, 'set_words', ref='s1.w2-3', forms=['à', 'él'])
    out = run(ws, 'set_words', ref='s1.w2-3', forms=['à', 'el'])
    assert '"à" + "el"' in out, out
    assert [(op['token_id'], op['value']) for op in ws.ops] == [('uw-2a', 'à')]
