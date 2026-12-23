"""A whole word a person typed into the morpheme row is a person's value: the
assistant fills its empty fields and never splits or respells it, unless the
person asks for that (replace_typed) (Luke, 2026-12-23). The rule itself is
``plaid_client.workflows.igt.derive``'s, shared with the app and the
services."""

import copy
import json
from pathlib import Path

import pytest

from fixtures import FakeClient, fake_ws
from test_set_morpheme_stamp import CHECKED, MACHINE, SOURCE, _one_morpheme

from plaid_agent.igt import job, targets, toolkit
from plaid_agent.igt.plan import execute_plan
from plaid_agent.igt.project import load_project
from plaid_agent.igt.toolkit import call_tool
from plaid_agent.igt.tools import fits_whole
from plaid_client.workflows.igt import persons_form

SPLIT = [{'form': 'Ali', 'fields': {'Morph Gloss': 'Ali'}}, {'form': 'di', 'fields': {'Morph Gloss': 'ERG'}}]


def ws(metadata, glossed=False, in_job=False):
    raw = _one_morpheme(metadata)
    if not glossed:
        for tl in raw['text_layers']:
            for tk in tl['token_layers']:
                for sl in tk.get('span_layers', []):
                    sl['spans'] = [sp for sp in sl.get('spans', []) if 'm-1a' not in (sp.get('tokens') or [])]
                for v in tk.get('vocabs', []) or []:
                    v['vocab_links'] = [l for l in v.get('vocab_links', []) if 'm-1a' not in l['tokens']]
    c = FakeClient(documents={'d1': raw})
    return job.JobWorkspace(c, load_project(c, 'p1')) if in_job else fake_ws(c)


def analyse(w, morphemes, **more):
    return call_tool(w, 'set_analysis', {'document': 'd1', 'ref': 's1.w1', 'morphemes': morphemes, **more})


@pytest.mark.parametrize('metadata', [{}, CHECKED])
@pytest.mark.parametrize('glossed', [False, True])
def test_a_split_or_a_respelling_of_a_typed_whole_word_is_refused(metadata, glossed):
    w = ws(metadata, glossed)
    for morphemes in (SPLIT, [{'form': 'Alidi', 'fields': {'Morph Gloss': 'x'}}]):
        out = analyse(w, morphemes)
        assert out.startswith('Error') and 'a person gave this word the whole form "Ali-di"' in out, out
    out = call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'form': 'Ali'})
    assert out.startswith('Error') and 'replace_typed' in out, out
    assert w.ops == []


def test_a_machines_whole_form_is_split_as_before():
    w = ws(MACHINE)
    assert 'Planned 1' in analyse(w, SPLIT)


def test_a_person_who_asks_for_the_split_gets_it():
    w = ws({})
    assert 'Planned 1' in analyse(w, SPLIT, replace_typed=True)
    w = ws({})
    assert 'Planned 1' in call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'form': 'Ali',
                                                        'replace_typed': True})


def test_a_gloss_for_the_whole_word_is_written_on_the_morpheme_the_person_typed():
    w = ws({})
    out = analyse(w, [{'form': 'ali-di', 'type': 'stem', 'fields': {'Morph Gloss': 'by.Ali'}}])
    assert 'Planned 1' in out and 'The type "stem" is not set' in out, out
    w.client.calls.clear()
    execute_plan(w.client, w.ops, source=SOURCE, label='l', project=w.project)
    sent = str(w.client.calls)
    assert 'by.Ali' in sent
    # The morpheme is neither patched nor made again.
    assert w.client.patches('tokens') == [], sent
    assert not any('tokens' in str(c[0]) for c in w.client.calls), sent


def test_the_other_words_of_a_sentence_are_staged_and_the_typed_one_is_listed():
    w = ws({})
    doc = w.doc('d1')
    n = len(doc.sentences[0].words)
    words = ['Ali-di Ali-ERG'] + ['_'] * (n - 2) + [f'{doc.sentences[0].words[-1].surface} x']
    out = call_tool(w, 'analyze_sentence', {'document': 'd1', 'sentences': [{'ref': 's1', 'words': words}]})
    assert 'a person gave this word the whole form "Ali-di"' in out and 'Not staged: w1' in out, out
    assert 'w1' not in {o.get('word_id') for o in w.ops}


def test_one_analysis_for_a_form_leaves_the_typed_occurrences_and_counts_them():
    w = ws({})
    out = call_tool(w, 'set_analysis_for_form', {'form': 'Ali-di', 'morphemes': SPLIT})
    assert 'left as it is: a person gave the whole form' in out, out
    assert w.ops == []
    call_tool(w, 'set_analysis_for_form', {'form': 'Ali-di', 'morphemes': SPLIT, 'replace_typed': True})
    assert len(w.ops) == 1


def test_a_typed_whole_word_counts_as_a_persons_segmentation():
    for metadata, theirs in (({}, 1), (CHECKED, 1), (MACHINE, 0)):
        w = ws(metadata)
        d = w.doc('d1')
        word = d.sentences[0].words[0]
        assert (targets.typed_whole(word) is not None) == bool(theirs)
        assert job.peoples_analysis(word) == bool(theirs)
        assert not (theirs and job.job_owned(word, 'j-1'))
        seg = next(t for t in targets.fillable(w.project) if t.segments)
        assert targets.people_count([copy.copy(d.sentences[0])], seg) >= theirs


RESPELT = [{'form': 'Alidi', 'fields': {'Morph Gloss': 'x'}}]


def test_the_card_says_that_a_word_a_person_typed_is_split_or_respelled():
    """Approve is a person's yes to losing what they typed, so the line of the
    change says that it does."""
    for tool, args, said in (
            ('set_analysis', {'document': 'd1', 'ref': 's1.w1', 'morphemes': SPLIT}, 'splits'),
            ('set_analysis', {'document': 'd1', 'ref': 's1.w1', 'morphemes': RESPELT}, 'respells'),
            ('set_analysis_for_form', {'form': 'Ali-di', 'morphemes': SPLIT}, 'splits'),
            ('set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'form': 'Ali'}, 'respells')):
        w = ws({})
        call_tool(w, tool, {**args, 'replace_typed': True})
        [op] = w.ops
        assert op['label'].endswith(f'({said} a word a person typed or accepted whole)'), op['label']
        if tool == 'set_analysis' and said == 'splits':
            # The line written afresh for a value named later says it too.
            call_tool(w, 'set_field', {'document': 'd1', 'refs': ['s1.w1.m2'], 'field': 'Morph Gloss', 'value': 'E'})
            assert 'E' in w.ops[0]['label'] and 'splits a word a person' in w.ops[0]['label'], w.ops[0]['label']
    # A machine's form goes without a word, and one kept is not said to go.
    w = ws(MACHINE)
    analyse(w, SPLIT, replace_typed=True)
    assert 'a person' not in w.ops[0]['label']


def test_replace_typed_takes_no_form_that_the_analysis_keeps():
    """Given with one morpheme of the same spelling, it is nothing to replace:
    the person's morpheme stays, and only the gloss is written."""
    w = ws({})
    out = analyse(w, [{'form': 'ali-di', 'type': 'stem', 'fields': {'Morph Gloss': 'by.Ali'}}], replace_typed=True)
    assert [o['kind'] for o in w.ops] == ['set_span'] and 'is not set' in out, out


def test_a_job_never_splits_or_respells_a_typed_whole_word():
    """A job has no approval step, so nothing a person typed whole goes in one,
    whatever its model says it was asked (the owner's rule: a person's value is
    overwritten only when a person opts in). The refusal says what to give."""
    w = ws({}, in_job=True)
    for t in toolkit.job_piece_tools(w):
        assert 'replace_typed' not in str(t), t['function']['name']
    assert 'replace_typed' in str(toolkit.TOOLS)
    for more in ({}, {'replace_typed': True}):
        for morphemes in (SPLIT, RESPELT):
            out = toolkit.job_piece_call(w, 'set_analysis', {'document': 'd1', 'ref': 's1.w1',
                                                             'morphemes': morphemes, **more})
            assert out.startswith('Error') and 'a job never splits or respells it: give it as that one morpheme' in out
            assert 'replace_typed' not in out and 'user' not in out, out
        out = toolkit.job_piece_call(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'form': 'Ali', **more})
        assert out.startswith('Error') and 'a job never respells it' in out, out
        out = toolkit.job_piece_call(w, 'set_analysis_for_form', {'form': 'Ali-di', 'morphemes': SPLIT, **more})
        assert 'Nothing staged.' in out and 'which a job never splits or respells' in out, out
        assert w.ops == []
    out = toolkit.job_piece_call(w, 'set_analysis', {
        'document': 'd1', 'ref': 's1.w1', 'morphemes': [{'form': 'Ali-di', 'fields': {'Morph Gloss': 'by.Ali'}}]})
    assert [o['kind'] for o in w.ops] == ['set_span'], out


def test_the_assistant_keeps_a_whole_form_as_the_services_and_the_app_do():
    """The cases plaid-client-py's fits_typed and plaid-igt's analysisFor are
    held to, but the dotted capital I: the assistant reads a form by its one
    key for forms, which keeps the dot, so it asks for the spelling given."""
    cases = json.loads((Path(__file__).parents[2] / 'plaid-client-py/tests/persons_form_cases.json')
                       .read_text(encoding='utf-8'))
    got = {c['name']: fits_whole(persons_form(c['metadata']), c['pieces']) for c in cases}
    want = {c['name']: c['fits'] for c in cases}
    assert {k for k in got if got[k] != want[k]} == {'a dotted capital I is a small i'}
