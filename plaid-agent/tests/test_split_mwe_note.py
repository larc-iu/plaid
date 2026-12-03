"""JOIN18 (RL2's join item): split_sentence says what the split does to a
multi-word expression over the sentence's words, by the rule plaid-igt's
split dialog uses (sentenceSplitLoss): hidden when fewer than two of its
words stay in the sentence of its first word, shown in part when fewer than
before, never deleted."""

import pytest

from fixtures import FakeClient
from fixtures_ext import MWE_LINK, mwe_document_raw, mwe_lexicon_raw

from plaid_agent.igt.project import load_project
from plaid_agent.igt.toolkit import call_tool
from plaid_agent.igt.workspace import Workspace


def _ws(tokens):
    raw = mwe_document_raw()
    for link in raw['text_layers'][0]['token_layers'][1]['vocabs'][0]['vocab_links']:
        if link['id'] == MWE_LINK:
            link['tokens'] = tokens
    c = FakeClient(documents={'d1': raw}, lexicon=mwe_lexicon_raw())
    return Workspace(c, load_project(c, 'p1'))


@pytest.mark.parametrize('tokens,before,said', [
    # "gam akuna" over w2 and w3: a split between them leaves one word in
    # the sentence of its first word.
    (['w-2', 'w-3'], 3, ' (1 multi-word expression will not be shown until the sentences are merged again)'),
    # Both words go to the new sentence together: still drawn whole.
    (['w-2', 'w-3'], 2, ''),
    # Over w1, w2 and w3: two stay with the first.
    (['w-1', 'w-2', 'w-3'], 3,
     ' (1 multi-word expression will be shown only in part until the sentences are merged again)'),
])
def test_a_split_says_what_it_does_to_a_multi_word_expression(tokens, before, said):
    ws = _ws(tokens)
    call_tool(ws, 'split_sentence', {'document': 'd1', 'ref': 's1', 'before_word': before})
    [op] = [op for op in ws.ops if op['kind'] == 'split_sentence']
    label = op['label']
    if said:
        assert label.endswith(said), label
    else:
        assert 'multi-word' not in label, label
    # Nothing is unlinked: the expression stays.
    assert not [op for op in ws.ops if op['kind'] == 'unlink']


def _ws_without_mwe():
    raw = mwe_document_raw()
    links = raw['text_layers'][0]['token_layers'][1]['vocabs'][0]['vocab_links']
    links[:] = [link for link in links if link['id'] != MWE_LINK]
    c = FakeClient(documents={'d1': raw}, lexicon=mwe_lexicon_raw())
    return Workspace(c, load_project(c, 'p1'))


@pytest.mark.parametrize('refs,before,said', [
    (['s1.w2', 's1.w3'], 3, ' (1 multi-word expression will not be shown until the sentences are merged again)'),
    (['s1.w2', 's1.w3'], 2, ''),
    (['s1.w1', 's1.w2', 's1.w3'], 3,
     ' (1 multi-word expression will be shown only in part until the sentences are merged again)'),
])
def test_a_split_says_the_same_of_a_multi_word_expression_the_plan_links(refs, before, said):
    """The owner's rule (2026-12-03): a multi-word expression never spans
    sentences. One the same plan links earlier in the turn is cut by a split
    as one already in the document is, so the split says the same."""
    ws = _ws_without_mwe()
    call_tool(ws, 'link_phrase', {'document': 'd1', 'refs': refs, 'entry_id': 'vi-phrase'})
    call_tool(ws, 'split_sentence', {'document': 'd1', 'ref': 's1', 'before_word': before})
    [op] = [op for op in ws.ops if op['kind'] == 'split_sentence']
    label = op['label']
    if said:
        assert label.endswith(said), label
    else:
        assert 'multi-word' not in label, label


def test_a_planned_link_that_replaces_one_over_the_same_words_is_counted_once():
    # "gam akuna" over w2 and w3 is in the document, and the plan links the
    # same two words to another entry, which replaces it.
    ws = _ws(['w-2', 'w-3'])
    call_tool(ws, 'link_phrase', {'document': 'd1', 'refs': ['s1.w2', 's1.w3'], 'entry_form': 'akuna gam'})
    call_tool(ws, 'split_sentence', {'document': 'd1', 'ref': 's1', 'before_word': 3})
    [op] = [op for op in ws.ops if op['kind'] == 'split_sentence']
    assert op['label'].endswith(
        ' (1 multi-word expression will not be shown until the sentences are merged again)'), op['label']
