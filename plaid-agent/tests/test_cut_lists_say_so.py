"""What a read leaves out it says, and what it promises whole it gives whole."""

from fixtures import FakeClient, fake_ws
from igt_rules_live import base_project, seeded, workspace
from live import live_client  # noqa: F401
from test_rule_restate_live import _doc

from plaid_agent.igt import queries, stats
from plaid_agent.igt.toolkit import call_tool


def test_a_worklist_for_a_document_lists_every_reference(monkeypatch):
    refs = [f's{i}' for i in range(2, 63)]
    monkeypatch.setattr(queries, 'q_worklist', lambda *a, **k: ({'': len(refs)}, {'': refs}))
    out = call_tool(fake_ws(FakeClient()), 'worklist',
                    {'kind': 'unglossed', 'field': 'Translation', 'document': 'Text 1'})
    assert 's62' in out, out


def test_a_sequence_search_the_document_budget_cut_says_so(monkeypatch):
    docs = {f'd{i}': _doc(f'd{i}', f'Text {i}', [('gam', '', [('gam', '')])]) for i in range(12)}
    w = fake_ws(FakeClient(documents=docs))
    rows = [[{'id': f'd{i}-s0', 'document': f'd{i}'}, {'id': f'd{i}-w0'}] for i in range(12)]
    monkeypatch.setattr(w.corpus, 'count', lambda *a, **k: 12)
    monkeypatch.setattr(w.corpus, 'entities', lambda *a, **k: rows)
    monkeypatch.setattr(queries, 'ignored_values', lambda c: [])
    out = call_tool(w, 'sequence_search', {'sequence': [{'form': 'gam'}]})
    assert out.startswith('12 sentences match (showing 8):'), out
    assert 'come from the first 8 documents with matches' in out, out


def test_forms_one_character_apart():
    near = stats._one_apart
    assert near('gama', 'gamma') and near('kiitabu', 'kitabu') and near('nyumba', 'nyunba')
    assert not near('ka', 'ki') and not near('gama', 'gamaaa') and not near('nyumba', 'nyumba')


def test_a_sequence_of_five_words_reads_past_punctuation_tokens(live_client):  # noqa: F811
    words = [(x, '', [(x, '')]) for x in ('ali', ',', 'gam', '.', '.', 'di', 'akuna', ',', 'ar', 'sa')]
    other = [(x, '', [(x, '')]) for x in ('ali', 'gam', 'x', 'di', 'akuna', 'ar')]
    project = base_project()
    s, _ws = seeded(live_client, project, [_doc('d0', 'A', words), _doc('d1', 'B', other)], name='five words')
    try:
        def ask(*forms):
            return call_tool(workspace(live_client, s), 'sequence_search', {'sequence': [{'form': f} for f in forms]})
        out = ask('ali', 'gam', 'di', 'akuna', 'ar')
        assert out.startswith('1 sentence match') and '[ali] [gam] [di] [akuna] [ar] sa' in out, out
        # A word that is shown stands between "gam" and "di" in B, and "sa" follows "ar" alone.
        assert ask('ali', 'gam', 'x', 'di', 'akuna', 'ar').startswith('1 sentence match')
        assert ask('ali', 'gam', 'di', 'akuna', 'sa').startswith('No sentence matches')
        # As the shorter form of the search reads it.
        assert ask('ali', 'gam', 'di').startswith('1 sentence match')
        assert ask('gam', 'di', 'akuna', 'ar').startswith('1 sentence match')
    finally:
        s.delete()


def test_two_and_three_words_are_found_past_any_run_of_punctuation_tokens(live_client):  # noqa: F811
    """As the longer sequence and the Search tab read them. A run of marks in
    each gap was spelled out, up to four, which ran out of the server's time
    on two words of a project of 50,000."""
    marks = [(x, '', [(x, '')]) for x in ('.', '.', '.', '!', '?', ',')]
    words = [('ali', 'A', [('ali', '')]), *marks, ('gam', 'B', [('gam', '')]), (',', '', [(',', '')]),
             ('di', '', [('di', '')])]
    s, _ws = seeded(live_client, base_project(), [_doc('d0', 'A', words)], name='a long run of marks')
    try:
        def ask(*conditions):
            return call_tool(workspace(live_client, s), 'sequence_search', {'sequence': list(conditions)})
        assert ask({'form': 'ali'}, {'form': 'gam'}).startswith('1 sentence match')
        assert ask({'Gloss': 'A'}, {'Gloss': 'B'}, {'form': 'di'}).startswith('1 sentence match')
        assert ask({'form': 'ali'}, {'form': 'di'}).startswith('No sentence matches')
        assert ask({'form': 'gam'}, {'form': 'ali'}).startswith('No sentence matches')
    finally:
        s.delete()
