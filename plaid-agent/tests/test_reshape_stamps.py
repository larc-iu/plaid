"""A split or merge of a word or sentence in an approved plan is stamped as
the editor stamps it (the writer's policy, ``reshape_stamp``): word and
sentence tokens a person makes, splits or merges carry no mark, so an
unmarked one gets nothing under any approval, and one that already carries a
mark gets the approver's edit stamp, a merge's survivor after taking the
provenance of the input that most needs review (PROVAUDIT B1)."""

from plaid_client.testing import as_fragment

from fixtures import FakeClient, document_raw, fake_ws

from plaid_agent.igt.plan import execute_plan
from plaid_agent.igt.toolkit import call_tool

SOURCE = 'service:igt:assist:x'
MACHINE = {'prov': 'inferred', 'provSource': 'service:tokenizer'}
CONTRIBUTED = {'prov': 'contributed', 'provSource': 'user:bob@x.com', 'provConfirmed': None}


def _raw(marked=()):
    raw = document_raw()
    for tl in raw['text_layers']:
        for tk in tl['token_layers']:
            for t in tk.get('tokens', []):
                if t['id'] in marked:
                    t['metadata'] = {**(t.get('metadata') or {}), **MACHINE}
    return raw


def _run(tool, args, marked=(), mode='contributed', contributor='bob@x.com'):
    w = fake_ws(FakeClient(documents={'d1': _raw(marked)}))
    assert call_tool(w, tool, {'document': 'd1', **args}).startswith('Planned')
    w.client.calls.clear()
    execute_plan(w.client, w.ops, source=SOURCE, label='l', project=w.project, stamp_mode=mode,
                 contributor=contributor if mode == 'contributed' else None)
    return [(tid, as_fragment(p)) for tid, p in w.client.patches('tokens')
            if set(as_fragment(p)) & {'prov', 'provSource', 'provConfirmed'}]


def test_a_contributors_split_or_merge_of_unmarked_words_and_sentences_writes_no_mark():
    for mode in ('contributed', 'verified', 'unverified', 'human'):
        assert _run('split_word', {'ref': 's1.w2', 'at': 1}, mode=mode) == [], mode
        assert _run('merge_words', {'refs': ['s1.w2', 's1.w3']}, mode=mode) == [], mode
        assert _run('split_sentence', {'ref': 's1', 'before_word': 2}, mode=mode) == [], mode
        assert _run('merge_sentences', {'ref': 's2'}, mode=mode) == [], mode


def test_a_contributors_split_of_a_machine_word_makes_both_parts_theirs():
    patches = _run('split_word', {'ref': 's1.w2', 'at': 1}, marked=('w-2',))
    assert len(patches) == 2 and patches[0][0] == 'w-2' and patches[1][0] != 'w-2'
    assert all(p == {'prov': 'contributed', 'provSource': 'user:bob@x.com', 'provConfirmed': None}
               for _, p in patches)


def test_a_verifiers_merge_with_a_machine_sentence_confirms_the_machine_mark_on_the_survivor():
    patches = _run('merge_sentences', {'ref': 's2'}, marked=('s-2',), mode='verified')
    assert patches == [('s-1', {**MACHINE, 'provConfirmed': True})]


def test_a_reshape_or_respell_leaves_the_time_of_a_word_to_go_out_of_date():
    """The assistant writes no word times. The token that goes on keeps its
    ``timing`` as stored, whose ``of`` is not its text any more."""
    for tool, args in (('split_word', {'ref': 's1.w2', 'at': 1}), ('merge_words', {'refs': ['s1.w2', 's1.w3']}),
                       ('respell', {'ref': 's1.w2', 'new_text': 'gatos'})):
        raw = _raw()
        for tl in raw['text_layers']:
            for tk in tl['token_layers']:
                for t in tk.get('tokens', []):
                    if t['id'] in ('w-2', 'w-3'):
                        t['metadata'] = {**(t.get('metadata') or {}), 'timing': {'begin': 1, 'end': 2, 'of': 'x'}}
        w = fake_ws(FakeClient(documents={'d1': raw}))
        assert call_tool(w, tool, {'document': 'd1', **args}).startswith('Planned'), tool
        w.client.calls.clear()
        execute_plan(w.client, w.ops, source=SOURCE, label='l', project=w.project, stamp_mode='verified')
        assert w.client.calls, tool
        assert 'timing' not in repr(w.client.calls), tool
