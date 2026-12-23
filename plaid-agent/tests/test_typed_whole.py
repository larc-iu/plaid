"""A whole word a person typed into the morpheme row is a person's value: the
assistant fills its empty fields and never splits or respells it, unless the
person asks for that (replace_typed) (Luke, 2026-12-23). The rule itself is
``plaid_client.workflows.igt.derive``'s, shared with the app and the
services."""

import copy

import pytest

from fixtures import FakeClient, fake_ws
from test_set_morpheme_stamp import CHECKED, MACHINE, SOURCE, _one_morpheme

from plaid_agent.igt import job, targets
from plaid_agent.igt.plan import execute_plan
from plaid_agent.igt.toolkit import call_tool

SPLIT = [{'form': 'Ali', 'fields': {'Morph Gloss': 'Ali'}}, {'form': 'di', 'fields': {'Morph Gloss': 'ERG'}}]


def ws(metadata, glossed=False):
    raw = _one_morpheme(metadata)
    if not glossed:
        for tl in raw['text_layers']:
            for tk in tl['token_layers']:
                for sl in tk.get('span_layers', []):
                    sl['spans'] = [sp for sp in sl.get('spans', []) if 'm-1a' not in (sp.get('tokens') or [])]
                for v in tk.get('vocabs', []) or []:
                    v['vocab_links'] = [l for l in v.get('vocab_links', []) if 'm-1a' not in l['tokens']]
    return fake_ws(FakeClient(documents={'d1': raw}))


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
