import json

from fixtures import applied, fake_ws, forms_written, project_raw, spans_made, FakeClient

from plaid_agent.igt.project import load_project
from plaid_agent.igt.workspace import Workspace
from plaid_agent.igt.toolkit import call_tool, TOOLS, _IMPL, WRITE_TOOLS


def values(w):
    """The span values approval writes for ``w``'s plan, by span id."""
    return dict(applied(w).updates('spans'))


def ws(client=None):
    c = client or FakeClient()
    return fake_ws(c)


def test_all_tools_registered():
    names = {t['function']['name'] for t in TOOLS}
    assert names == set(_IMPL)
    assert WRITE_TOOLS <= names
    assert len(names) >= 37 and 'field_values' not in names


def test_corpus_stats_totals_and_tables():
    out = call_tool(ws(), 'corpus_stats', {})
    assert 'Project "Demo"' in out
    assert '1 document, 2 sentences, 4 words (4 distinct forms, 4 hapax, type/token 1.00), 5 morphemes (4 distinct, 3 hapax)' in out
    assert 'Words with any analysis: 50%; linked to the lexicon: 25%' in out
    assert 'Translation 50% (1/2 sentences)' in out and 'Gloss 25% (1/4 words)' in out and 'Morph Gloss 40% (2/5 morphemes)' in out
    # One document is read whole, so its longest words are named.
    out = call_tool(ws(), 'corpus_stats', {'document': 'Text 1'})
    assert out.startswith('Document "Text 1"') and 'Longest words: Ali-di (2: Ali-di), Gam-ar (2: Gam=ar)' in out
    table = call_tool(ws(), 'corpus_stats', {'by': 'document'})
    assert table.splitlines()[0] == 'document\tsentences\twords\tanalyzed\tlinked\tMorph Gloss\tTranslation\thapax\tTTR\tDate'
    assert table.splitlines()[1] == 'Text 1\t2\t4\t50%\t25%\t40%\t50%\t100%\t1.00\t2020'
    by = call_tool(ws(), 'corpus_stats', {'by': 'date'})
    assert by.startswith('Date = 2020')
    assert 'by must be' in call_tool(ws(), 'corpus_stats', {'by': 'Genre'})


def test_frequency_list():
    out = call_tool(ws(), 'frequency_list', {'what': 'morpheme'})
    assert out.startswith('4 morpheme forms, case folded, 5 tokens. count\tdocuments\tform')
    assert '  1\t1\tAli' in out
    out = call_tool(ws(), 'frequency_list', {'what': 'Morph Gloss', 'limit': 1})
    assert '2 Morph Gloss values, 2 tokens, 3 empty (showing 1)' in out
    assert 'No field named "zzz"' in call_tool(ws(), 'frequency_list', {'what': 'zzz'})


def test_worklist_kinds():
    w = ws()
    out = call_tool(w, 'worklist', {'kind': 'unglossed'})
    # An unsegmented word's derived morpheme (akuna) is unglossed work, as
    # its empty cell in the editor's grid is.
    assert out.startswith('4 morphemes without a Morph Gloss value across 3 distinct forms')
    assert '  2\tgam\t"Text 1"' in out and '  1\takuna\t"Text 1"' in out
    out = call_tool(w, 'worklist', {'kind': 'unglossed', 'document': 'Text 1'})
    assert '  2\tgam\ts1.w2.m1, s2.w1.m1' in out and '  1\takuna\ts1.w3.m1' in out
    out = call_tool(w, 'worklist', {'kind': 'unglossed', 'field': 'Gloss'})
    assert '3 words without a Gloss value' in out and 'akuna' in out
    out = call_tool(w, 'worklist', {'kind': 'unglossed', 'field': 'Translation'})
    assert out.startswith('1 sentences without a Translation value (grouped by document)') and '  1\tText 1' in out
    out = call_tool(w, 'worklist', {'kind': 'unglossed', 'field': 'Translation', 'document': 'Text 1'})
    assert '  1\tText 1\ts2 Gam-ar.' in out
    out = call_tool(w, 'worklist', {'kind': 'unlinked', 'level': 'word'})
    assert '3 words not linked to the lexicon' in out
    out = call_tool(w, 'worklist', {'kind': 'unanalyzed'})
    assert '2 words with no analysis at all' in out and 'gam' in out and 'akuna' in out
    assert call_tool(w, 'worklist', {'kind': 'unverified'}).startswith('Nothing to do')
    assert 'kind must be' in call_tool(w, 'worklist', {'kind': 'bogus'})


def test_check_lexicon_report():
    out = call_tool(ws(), 'check_lexicon', {})
    assert out.startswith('Lexicon check: 4 entries in Lexicon, 2 links; each section capped')
    assert '2 entries never linked from a text: gam, gam' in out
    assert '0 entries without a gloss.' in out and '3 entries without a pos: -di, gam, gam' in out
    assert '1 homograph groups (0 with a repeated gloss' in out and 'gam | gloss=fish (0 links) | gam | gloss=net (0 links)' in out
    assert '0 entries whose gloss disagrees with the corpus.' in out
    assert '0 links whose form no longer contains the entry form.' in out
    only = call_tool(ws(), 'check_lexicon', {'section': 'unused'})
    assert 'section "unused"' in only and 'homograph' not in only
    assert 'section must be' in call_tool(ws(), 'check_lexicon', {'section': 'bogus'})


def test_check_integrity_report():
    c = FakeClient()
    doc = c._documents['d1']
    doc['text_layers'][0]['text']['body'] = doc['text_layers'][0]['text']['body']  # unchanged
    # a slip: rename a morpheme form so it no longer adds up
    doc['text_layers'][0]['token_layers'][2]['tokens'][1]['metadata']['form'] = 'du'
    out = call_tool(ws(c), 'check_integrity', {})
    assert '1 words whose morpheme forms do not add up to the surface' in out and 's1.w1 Ali-di ≠ Ali-du' in out
    assert '0 sentences occurring more than once.' in out and '0 sentences with no words.' in out
    assert 'All text is NFC-normalized.' in out


def test_sequence_search_matches_whole_values():
    w = ws()
    # "ERG" must not match a morpheme glossed "ERGATIVE-ish" by substring, and "Ali" must not match "Ali-di" partials
    assert call_tool(w, 'sequence_search', {'sequence': [{'Morph Gloss': 'ER'}]}) == 'No sentence matches that sequence.'
    assert '1 sentence match' in call_tool(w, 'sequence_search', {'sequence': [{'Morph Gloss': 'ER'}], 'regex': True})


def test_sequence_search():
    w = ws()
    out = call_tool(w, 'sequence_search', {'sequence': [{'Morph Gloss': 'ERG'}, {'form': 'gam'}]})
    assert out.startswith('1 sentence match') and 's1 [Ali-di] [gam] akuna' in out
    out = call_tool(w, 'sequence_search', {'sequence': [{'Gloss': 'Ali'}, {'form': 'akuna'}], 'adjacent': False})
    assert '1 sentence match' in out
    assert call_tool(w, 'sequence_search', {'sequence': [{'Gloss': 'Ali'}, {'form': 'akuna'}]}) == 'No sentence matches that sequence.'
    assert 'sequence must be' in call_tool(w, 'sequence_search', {'sequence': []})
    assert 'sentence field' in call_tool(w, 'sequence_search', {'sequence': [{'Translation': 'x'}]})


def test_bulk_plans():
    w = ws()
    out = call_tool(w, 'replace_in_field', {'field': 'Morph Gloss', 'pattern': 'ERG', 'replacement': 'PL', 'whole': True})
    assert out.startswith('Planned 1 value in 1 document') and values(w) == {'sp-m1b': 'PL'}
    out = call_tool(w, 'replace_in_field', {'field': 'Translation', 'pattern': r'(\w+)\.$', 'replacement': '$1!', 'regex': True})
    assert values(w)['sp-t1'] == 'Ali saw a fish!'
    assert call_tool(w, 'replace_in_field', {'field': 'Gloss', 'pattern': 'zzz', 'replacement': 'y'}).startswith('Nothing to change')
    # A literal replacement is text, not a re.sub template: these two raised.
    w1 = ws()
    out = call_tool(w1, 'replace_in_field', {'field': 'Gloss', 'pattern': 'Ali', 'replacement': 'back\\slash'})
    assert list(values(w1).values()) == ['back\\slash'], out
    w1 = ws()
    call_tool(w1, 'replace_in_field', {'field': 'Gloss', 'pattern': 'Ali', 'replacement': 'x\\1y'})
    assert list(values(w1).values()) == ['x\\1y']
    # And a group expands even when the pattern matches the whole value.
    w1 = ws()
    call_tool(w1, 'replace_in_field', {'field': 'Gloss', 'pattern': r'(A)(li)', 'replacement': '$2$1',
                                       'regex': True, 'whole': True})
    assert list(values(w1).values()) == ['liA']
    out = call_tool(w, 'respell_all', {'lexicon': True, 'pattern': 'a', 'replacement': 'ä'})
    # 4 words (case-insensitive, like search) + the stored morpheme forms of those words
    # (Ali, Gam, ar) + every lexicon headword the pattern hits (Ali, gam, gam), as Bulk Edit does.
    assert 'Planned 10 changes' in out and '(4 words, 3 morpheme forms, 3 lexicon headwords.)' in out
    # One rule on the card, found again at approval.
    assert w.ops[-1]['kind'] == 'bulk_scope' and w.ops[-1]['tool'] == 'respell_all'
    c = applied(w)
    [(_text, edits)] = c.payloads('texts.update')
    assert sorted(e['value'] for e in edits) == ['Gäm-är', 'gäm', 'Äli-di', 'äkunä']
    assert forms_written(c) == {'m-1a': 'Äli', 'm-4a': 'Gäm', 'm-4b': 'är'}
    assert dict(c.updates('vocab_items')) == {'vi-ali': 'Äli', 'vi-gam': 'gäm', 'vi-gam2': 'gäm'}
    assert 'Planned 3 changes' in call_tool(ws(), 'respell_all', {'pattern': 'a', 'replacement': 'ä', 'case_sensitive': True,
                                                                    'morpheme_forms': False, 'lexicon': False})
    # replace_in_field on the stored morpheme forms (derived forms are left to respell_all)
    w2 = ws()
    out = call_tool(w2, 'replace_in_field', {'field': 'morpheme form', 'pattern': 'ar', 'replacement': 'är', 'whole': True})
    assert 'Planned 1 morpheme form in 1 document' in out and forms_written(applied(w2)) == {'m-4b': 'är'}
    assert 'm2 (in "Gam-ar"): morpheme form "ar" → "är"' in out, out
    out = call_tool(w2, 'replace_in_field', {'field': 'form', 'pattern': 'gam', 'replacement': 'x',
                                             'case_sensitive': False})
    assert 'Planned 1 morpheme form in 1 document' in out and 'm1 (in "Gam-ar"): morpheme form "Gam" → "x"' in out  # m-2 has no stored form: skipped
    assert 'would become empty' in call_tool(w, 'respell_all', {'pattern': '.*', 'replacement': '', 'regex': True})
    out = call_tool(w, 'copy_to_orthography', {'orthography': 'IPA'})
    assert 'Planned 3 words in 1 document, as one row on the card' in out  # w-1 already has IPA
    # The respelling above is a rule reaching Text 1, so an analysis is planned
    # on its own.
    w = ws()
    out = call_tool(w, 'set_analysis_for_form', {'form': 'GAM', 'morphemes': [{'form': 'gam', 'fields': {'Morph Gloss': 'fish'}}]})
    # gam's one stored morpheme holds nothing of its own: written whole (FX).
    assert 'Planned 1 change' in out and w.ops[-1]['kind'] == 'set_analysis' and w.ops[-1]['word_id'] == 'w-2'
    assert 'Nothing to change' in call_tool(w, 'set_analysis_for_form', {'form': 'Ali-di', 'skip_analyzed': True,
                                                                          'morphemes': [{'form': 'Ali-di'}]})


def test_lexicon_and_document_ops():
    w = ws()
    out = call_tool(w, 'merge_entries', {'keep_form': 'Ali', 'remove_id': 'vi-erg'})
    assert '1 link(s) will move' in out
    # The merge's own op. The untyped survivor takes the type the merged entry
    # goes by in a repair after it (Merge types, Luke 2026-11-01).
    [merge] = [op for op in w.ops if op['kind'] == 'merge_entries']
    assert merge == {'kind': 'merge_entries', 'keep_id': 'vi-ali', 'remove_id': 'vi-erg',
                         'links': [{'link_id': 'l-2', 'token_ids': ['m-1b']}],
                         'label': 'Merge entry "-di" (ERG) into "Ali" (Ali): move 1 link, delete the former'}
    [typed] = [op for op in w.ops if op['kind'] == 'set_entry_metadata']
    assert typed['item_id'] == 'vi-ali' and typed['metadata'] == {'morphType': 'suffix'}
    assert 'same entry' in call_tool(w, 'merge_entries', {'keep_id': 'vi-ali', 'remove_id': 'vi-ali'})
    # Ali is what the merge above keeps, so deleting it in the same plan is
    # refused: the merge moves a link onto an entry the delete then takes away.
    assert 'merges into' in call_tool(w, 'delete_entry', {'entry_id': 'vi-ali'})
    w2 = ws()
    call_tool(w2, 'delete_entry', {'entry_id': 'vi-ali'})
    assert w2.ops[-1]['kind'] == 'delete_entry' and w2.ops[-1]['links'] == ['l-1']
    call_tool(w, 'rename_entry', {'entry_id': 'vi-gam', 'new_form': 'gam1'})
    assert w.ops[-1].pop('entry_read') and w.ops[-1] == {'kind': 'rename_entry', 'item_id': 'vi-gam', 'form': 'gam1', 'label': 'Rename entry "gam#1" (fish) → "gam1"'}
    call_tool(w, 'rename_document', {'document': 'Text 1', 'new_name': 'Text One'})
    assert w.ops[-1] == {'kind': 'rename_document', 'document_id': 'd1', 'name': 'Text One', 'label': 'Rename document "Text 1" → "Text One"'}
    assert call_tool(w, 'rename_document', {'document': 'Text 1', 'new_name': 'Text 1'}).startswith('Took back 1 planned change')


def test_recent_changes_filters():
    w = ws()
    out = call_tool(w, 'recent_changes', {'user': 'luke'})
    assert out.startswith('1 change(s), newest first.') and 'Luke G' in out
    assert 'Nothing by "nobody"' in call_tool(w, 'recent_changes', {'user': 'nobody'})
    # Nothing since then, and the reply says which window it looked in.
    assert 'since 2026-12-01' in call_tool(w, 'recent_changes', {'since': '2026-12-01'})


def test_query_rewrites_layer_names_and_scopes_to_the_project():
    c = FakeClient()
    seen = {}

    def fake_query(body):
        seen.update(body)
        return {'return': 'entities', 'columns': ['s'], 'count': 1, 'truncated': False,
                'results': [[{'id': 'sp-m1b', 'layer': 'sl-mgloss', 'document': 'd1', 'value': 'ERG', 'tokens': ['m-1b']}]]}
    c.query = fake_query
    w = ws(c)
    out = call_tool(w, 'query', {'query': {'find': ['?s'], 'where': [['span', '?s', {'layer': 'morph gloss', 'value': 'ERG'}],
                                                                     ['seq', {'layer': 'words'}, ['span', {'layer': 'Gloss'}, 'as', '?g']]]}})
    assert seen['scope'] == {'project_ids': ['p1']} and seen['return'] == 'entities' and seen['limit'] == 1000
    assert seen['where'][0][2]['layer'] == 'sl-mgloss' and seen['where'][1][1]['layer'] == 'tk-word'
    assert seen['where'][1][2][1]['layer'] == 'sl-gloss'
    assert out == '1 row: s\n  "Text 1" s1.w1.m2 Morph Gloss = "ERG"'
    assert 'No layer named "Nope"' in call_tool(
        w, 'query', {'query': {'find': ['?s'], 'where': [['span', '?s', {'layer': 'Nope'}]]}})
    assert 'must be a JSON object' in call_tool(w, 'query', {'query': 'not json'})
    # Shared with UD since the two forks became one: a query with nothing to
    # return, and a document name nothing answers to, are both said in words
    # rather than sent to the engine to come back as zero rows.
    assert 'needs "find"' in call_tool(w, 'query', {'query': {'where': [['span', '?s', {'layer': 'Gloss'}]]}})
    assert 'No document named "Text 9"' in call_tool(
        w, 'query', {'query': {'find': ['?s'], 'where': [['span', '?s', {'layer': 'Gloss', 'doc': 'Text 9'}]]}})
    assert 'has to be a number' in call_tool(
        w, 'query', {'query': {'find': ['?s'], 'where': [['span', '?s', {}]]}, 'limit': 'lots'})
    help_text = call_tool(w, 'query_help', {})
    assert 'Morpheme-scope fields (span layers on morpheme tokens): Morph Gloss' in help_text
    assert 'lexicons (vocab layers): Lexicon' in help_text and '["covers", ?span, ?token]' in help_text


def test_the_query_help_gives_the_words_clause_that_leaves_ignored_tokens_out():
    """A raw query steps onto a comma, so a count of words so many apart came
    out one short beside the Search tab's (the search benchmark's t36)."""
    project = project_raw()
    word = project['text_layers'][0]['token_layers'][1]
    word['config']['plaid']['ignoredTokens'] = {'type': 'blacklist', 'blacklist': ['gam']}
    w = ws(FakeClient(project=project))
    text = call_tool(w, 'query_help', {})
    assert '"precedes" and "seq" stop at a comma' in text
    clause = json.loads(next(line for line in text.splitlines() if line.startswith('  ["token","?t",{"layer":"words"')))

    def count(c):
        return call_tool(w, 'query', {'query': {'find': ['?t'], 'where': [c], 'return': 'count'}})
    assert (count(clause), count(['token', '?t', {'layer': 'words'}])) == ('count: 5', 'count: 6')
    example = next(line for line in text.splitlines() if '"doc":{"var":"?d"}' in line)
    assert json.dumps(clause[2]['value'], ensure_ascii=False) in example
    # The tool the help sends a set distance to passes over it.
    between = {'sequence': [{'form': '^Ali'}, {'form': '.'}, {'form': '^akuna$'}], 'regex': True}
    assert call_tool(w, 'sequence_search', between).startswith('No sentence matches')
    assert call_tool(ws(), 'sequence_search', between).startswith('1 sentence match')
    # Nothing is ignored, and nothing is said of it.
    del word['config']['plaid']['ignoredTokens']
    assert 'this project ignores' not in call_tool(ws(FakeClient(project=project)), 'query_help', {})


def test_query_count_and_aggregate_shapes():
    c = FakeClient()
    c.query = lambda body: {'return': 'count', 'count': 7, 'truncated': False}
    assert call_tool(ws(c), 'query', {'query': {'find': ['?s'], 'where': [['span', '?s', {}]], 'return': 'count'}}) == 'count: 7'
    c.query = lambda body: {'return': 'aggregate', 'columns': ['d', 'count'], 'results': [['d1', 4]], 'count': 1, 'truncated': False}
    out = call_tool(ws(c), 'query', {'query': {'where': [['token', '?t', {'layer': 'words', 'doc': {'var': '?d'}}]],
                                               'return': {'group': ['?d'], 'aggregates': [['count']]}}})
    assert out == '1 group: d\tcount\n  Text 1\t4'


def test_a_clipped_read_is_never_reported_as_the_whole_corpus():
    """Corpus.truncated was recorded on every query and read by nothing here,
    so the corpus-wide reports stated the top of an arbitrary prefix as the
    top of the corpus. An empty clipped read is the worst of them: "nothing to
    do" for a corpus that may be full of it."""
    c = FakeClient()
    c.query = lambda body: {'return': body.get('return'), 'columns': [], 'results': [], 'count': 0,
                            'truncated': True}

    def query_ws():
        return Workspace(c, load_project(c, 'p1'))

    for name, args in [('corpus_stats', {}),
                       ('frequency_list', {}),
                       ('worklist', {'kind': 'unglossed'}),
                       ('check_consistency', {'field': 'Gloss'})]:
        out = call_tool(query_ws(), name, args)
        assert 'come from part of the corpus and not all of it' in out, (name, out)
    # One document is read through the engine too, and warned about the same.
    assert 'part of the corpus' in call_tool(query_ws(), 'worklist', {'kind': 'unglossed', 'document': 'Text 1'})


def test_a_few_examples_read_to_show_do_not_mark_exact_counts_partial():
    """The engine says truncated whenever a limit is reached, so the 15
    examples check_consistency reads, or the sentences sequence_search shows,
    marked counts that came from an exact count as "part of the corpus", and
    the model told users so (2026-10-12 survey)."""
    c = FakeClient()

    def fake_query(body):
        ret = body.get('return')
        if ret == 'count':
            return {'return': 'count', 'count': 3, 'truncated': False}
        if ret == 'entities':
            return {'return': 'entities', 'columns': [], 'results': [], 'count': 0, 'truncated': True}
        return {'return': ret, 'columns': [], 'results': [], 'count': 0, 'truncated': False}
    c.query = fake_query
    for name, args in [('check_consistency', {'field': 'Gloss'}),
                       ('sequence_search', {'sequence': [{'Gloss': 'x'}]}),
                       ('search', {'pattern': 'x'}),
                       ('concordance', {'pattern': 'x'})]:
        out = call_tool(Workspace(c, load_project(c, 'p1')), name, args)
        assert 'part of the corpus' not in out, (name, out)


def test_a_failing_tool_call_leaves_no_partial_plan():
    w = ws()
    # a respelling that would empty a word
    assert 'would become empty' in call_tool(w, 'respell_all', {'pattern': '^.*$', 'regex': True,
                                                                 'replacement': ''})
    assert w.ops == []
    # a bad ref in a multi-ref call
    assert 'not a morpheme' in call_tool(w, 'set_field', {'document': 'd1', 'refs': ['s1.w1.m2', 's1.w2'], 'field': 'Morph Gloss', 'value': 'x'})
    assert w.ops == []
    # a word that would be emptied part-way through
    assert 'would become empty' in call_tool(w, 'respell_all', {'pattern': '^gam$', 'replacement': '', 'regex': True})
    assert w.ops == []


def test_second_op_on_the_same_target_replaces_the_first():
    w = ws()
    call_tool(w, 'set_field', {'document': 'd1', 'refs': 's1.w1', 'field': 'Gloss', 'value': ''})
    out = call_tool(w, 'set_field', {'document': 'd1', 'refs': 's1.w1', 'field': 'Gloss', 'value': 'X'})
    assert '1 earlier planned change on the same target superseded' in out
    assert len(w.ops) == 1 and w.ops[0]['value'] == 'X' and w.ops[0]['span_id'] == 'sp-g1'
    # replace_in_field composes with the planned value rather than the stored
    # one, and stays in the plan as a row of its own
    call_tool(w, 'replace_in_field', {'field': 'Gloss', 'pattern': 'X', 'replacement': 'Y'})
    assert [(o['kind'], o.get('value')) for o in w.ops] == [('set_span', 'Y'), ('bulk_scope', None)]
    call_tool(w, 'discard_plan', {})
    # two analyses of one word: one op
    call_tool(w, 'set_analysis', {'document': 'd1', 'ref': 's2.w1', 'morphemes': [{'form': 'gam'}, {'form': 'ar'}]})
    call_tool(w, 'set_analysis', {'document': 'd1', 'ref': 's2.w1', 'morphemes': [{'form': 'gamar'}]})
    assert sum(1 for op in w.ops if op['kind'] == 'set_analysis') == 1
    # link then unlink on one word: one op
    call_tool(w, 'link_entry', {'document': 'd1', 'refs': 's1.w2', 'entry_id': 'vi-gam'})
    call_tool(w, 'unlink_entry', {'document': 'd1', 'refs': 's1.w1'})
    call_tool(w, 'link_entry', {'document': 'd1', 'refs': 's1.w1', 'entry_id': 'vi-gam'})
    assert [op['kind'] for op in w.ops if op['kind'] in ('link', 'unlink') and (op.get('token_id') == 'w-1' or op.get('token_id_hint') == 'w-1')] == ['link']


def test_overlapping_respells_are_refused_but_repeats_replace():
    w = ws()
    call_tool(w, 'respell', {'document': 'd1', 'ref': 's1.w2', 'new_text': 'gham'})
    call_tool(w, 'respell', {'document': 'd1', 'ref': 's1.w2', 'new_text': 'ghem'})
    assert len(w.ops) == 1 and w.ops[0]['value'] == 'ghem'


def test_unverified_worklist_sees_machine_made_links():
    c = FakeClient()
    doc = c._documents['d1']
    doc['text_layers'][0]['token_layers'][1]['vocabs'][0]['vocab_links'][0]['metadata'] = {'prov': 'inferred', 'provSource': 'x'}
    out = call_tool(ws(c), 'worklist', {'kind': 'unverified'})
    assert out.startswith('1 words with annotations awaiting review') and 'ali-di' in out


def test_set_field_for_form_fills_gaps_by_default():
    w = ws()
    out = call_tool(w, 'set_field_for_form', {'form': 'GAM', 'field': 'Morph Gloss', 'value': 'fish'})
    # One rule standing for both (core.rules).
    assert 'Planned 2 values in 1 document' in out and spans_made(applied(w)) == [['m-2'], ['m-4a']]
    # existing values are left alone unless only_empty=false
    assert 'Nothing to change' in call_tool(w, 'set_field_for_form', {'form': 'di', 'field': 'Morph Gloss', 'value': 'PL'})
    call_tool(w, 'set_field_for_form', {'form': 'di', 'field': 'Morph Gloss', 'value': 'PL', 'only_empty': False})
    assert values(w)['sp-m1b'] == 'PL'
    # word fields match word surfaces
    call_tool(w, 'set_field_for_form', {'form': 'akuna', 'field': 'Gloss', 'value': 'saw'})
    assert ['w-3'] in spans_made(applied(w))
    assert 'sentence field' in call_tool(w, 'set_field_for_form', {'form': 'x', 'field': 'Translation', 'value': 'y'})


def test_formless_morphemes_in_a_chain_render_as_gaps():
    c = FakeClient()
    doc = c._documents['d1']
    doc['text_layers'][0]['token_layers'][2]['tokens'].append({'id': 'm-2b', 'text': 'text1', 'begin': 7, 'end': 10, 'precedence': 2})
    w = ws(c)
    assert 'w2 gam | seg=?-?' in call_tool(w, 'read_document', {'document': 'd1'})  # neither fixture morpheme has a form
    out = call_tool(w, 'check_integrity', {})
    assert '1 words with a morpheme that has no form (shown as ?): s1.w2 gam' in out
    assert '0 words whose morpheme forms do not add up' in out
    assert '  1\t1\tGam' in call_tool(w, 'frequency_list', {'what': 'morpheme'})  # the gap is not a form


def test_naming_a_document_lists_every_reference_not_a_sample():
    """Three examples per form is enough to SEE what is unfinished across a
    corpus; it is not enough to ACT on one document. A form unglossed ten
    times would give three references and no way to the other seven but
    reading the document, which is how the UD assistant burned a whole turn."""
    w = ws()
    # The fixture's "gam" is unglossed twice, so the cap cannot be seen on it
    # directly: what is pinned is that naming a document does not truncate.
    everywhere = call_tool(w, 'worklist', {'kind': 'unglossed'})
    here = call_tool(ws(), 'worklist', {'kind': 'unglossed', 'document': 'Text 1'})
    assert 'gam' in here
    # Whatever it shows for a form, it is the whole count for that form.
    for line in here.splitlines():
        parts = line.split('\t')
        if len(parts) == 3 and parts[0].strip().isdigit():
            n, examples = int(parts[0].strip()), parts[2]
            assert len(examples.split(', ')) == n, line
    assert everywhere  # the corpus-wide view still renders


def test_set_analysis_for_form_still_says_what_it_supersedes():
    """Staging onto the real plan means every word goes through
    `t_set_analysis`, which ends in `planned_note` and used to ZERO the
    superseded count as it reported it. The inner notes are thrown away, so
    running the tool twice over one form said nothing about the first run
    being replaced."""
    w = ws()
    first = {'form': 'GAM', 'morphemes': [{'form': 'gam', 'fields': {'Morph Gloss': 'fish'}}]}
    second = {'form': 'GAM', 'morphemes': [{'form': 'gam', 'fields': {'Morph Gloss': 'net'}}]}
    assert 'superseded' not in call_tool(w, 'set_analysis_for_form', first)
    out = call_tool(w, 'set_analysis_for_form', second)
    assert '1 earlier planned change on the same target superseded' in out
    assert len(w.ops) == 1 and w.ops[0]['morphemes'][0]['fields'][0]['value'] == 'net'
    # And it is reported once, not again on the next tool call.
    assert 'superseded' not in call_tool(w, 'set_field', {'document': 'd1', 'ref': 's1.w3',
                                                          'field': 'Gloss', 'value': 'x'})


def test_set_analysis_for_form_shows_the_guards_the_real_plan():
    """It used to stage into a scratch `ws.ops = []`, so every guard
    t_set_analysis makes looked at an empty plan: a word already being split,
    a corpus-wide change reaching the document, a restore. Now it refuses,
    and a refusal leaves the plan as it was."""
    analysis = {'form': 'GAM', 'morphemes': [{'form': 'gam', 'fields': {'Morph Gloss': 'fish'}}]}

    # w-2 is "gam", and the plan already splits it.
    w = ws()
    assert call_tool(w, 'split_word', {'document': 'd1', 'ref': 's1.w2', 'at': 1}).startswith('Planned')
    before = list(w.ops)
    out = call_tool(w, 'set_analysis_for_form', analysis)
    assert 'its analysis cannot also change' in out
    assert w.ops == before, 'a refusal leaves the plan as it was'

    # A corpus-wide change already reaches the document.
    w = ws()
    w.doc('d1')
    w.ops.append({'kind': 'bulk_scope', 'tool': 'replace_in_field', 'args': {}, 'counts': {},
                  'count': 1, 'documents': ['d1'], 'label': 'a corpus-wide change'})
    assert 'corpus-wide change' in call_tool(w, 'set_analysis_for_form', analysis)
    assert len(w.ops) == 1


def test_every_occurrence_of_a_form_folds_case_as_the_server_does():
    """Naming a document once read it in Python, with Python's full casefold,
    under which "Straß" is "STRASS". The query reads the form with the
    server's Java simple case folding, which does not make them equal, so the
    same request reached different words with and without a document named
    (H37 polish)."""
    c = FakeClient()
    c._documents['d1']['text_layers'][0]['text']['body'] = 'Ali-di gam Straß. Gam-ar.'
    w = ws(c)
    assert 'Nothing to change' in call_tool(w, 'set_field_for_form', {'form': 'STRASS', 'field': 'Gloss',
                                                                     'value': 'street', 'document': 'd1'})
    assert 'Nothing to change' not in call_tool(w, 'set_analysis_for_form', {
        'form': 'straẞ', 'document': 'd1', 'morphemes': [{'form': 'straß', 'fields': {'Morph Gloss': 'street'}}]})
    w = ws(c)
    assert 'Nothing to change' in call_tool(w, 'set_analysis_for_form', {
        'form': 'strasse', 'document': 'd1', 'morphemes': [{'form': 'x'}]})
    call_tool(w, 'set_field_for_form', {'form': ' STRAß ', 'field': 'Gloss', 'value': 'street', 'document': 'd1'})
    assert ['w-3'] in spans_made(applied(w))
    assert 's1.w3' not in call_tool(w, 'analyses_of', {'form': 'strass', 'document': 'd1'})
    assert 's1.w3' in call_tool(w, 'analyses_of', {'form': 'STRAß', 'document': 'd1'})


def test_a_gap_morpheme_is_no_form_in_corpus_stats_or_the_worklist():
    """A formless morpheme beside others is shown ?, not under its word's
    surface: corpus_stats counts it as a morpheme but not as a form, and the
    morpheme-level worklist does not list the surface for it (DEBT-AGENT-15,
    the frequency_list fix carried to the other two)."""
    c = FakeClient()
    doc = c._documents['d1']
    doc['text_layers'][0]['token_layers'][2]['tokens'].append({'id': 'm-2b', 'text': 'text1', 'begin': 7, 'end': 10, 'precedence': 2})
    w = ws(c)
    out = call_tool(w, 'corpus_stats', {})
    # gam is now one form token, not three: the gap word's two morphemes are no form.
    assert '6 morphemes (4 distinct, 4 hapax)' in out, out
    unglossed = call_tool(ws(c), 'worklist', {'kind': 'unglossed', 'field': 'Morph Gloss'})
    unlinked = call_tool(ws(c), 'worklist', {'kind': 'unlinked', 'level': 'morpheme'})
    for listing in (unglossed, unlinked):
        assert listing.startswith('3 morphemes') and '  1\tgam\t' in listing, listing


def test_a_gap_morpheme_is_not_found_or_targeted_by_its_word_form():
    """R2-QL-2: a morpheme matched by form reads the form it shows
    (shown_morph), so a gap beside others is no match for its word's
    surface, as igt's Search finds it. Alone in its word it still is."""
    c = FakeClient()
    doc = c._documents['d1']
    doc['text_layers'][0]['token_layers'][2]['tokens'].append({'id': 'm-2b', 'text': 'text1', 'begin': 7, 'end': 10, 'precedence': 2})
    w = ws(c)
    out = call_tool(w, 'set_field_for_form', {'form': 'GAM', 'field': 'Morph Gloss', 'value': 'fish'})
    assert spans_made(applied(w)) == [['m-4a']], out
    found = call_tool(ws(c), 'search', {'pattern': 'gam', 'where': 'morpheme'})
    assert 's1.w2' not in found and 's2.w1' in found, found
    # Alone in its word, a formless morpheme shows the surface and is found.
    alone = call_tool(ws(), 'search', {'pattern': 'gam', 'where': 'morpheme'})
    assert 's1.w2' in alone, alone


def test_a_bulk_analysis_card_shows_a_formless_morpheme_beside_others_as_a_gap():
    """The card's before reads a chain as the editor shows it: a morpheme with
    no stored form beside others is ?, not its word's surface."""
    c = FakeClient()
    doc = c._documents['d1']
    doc['text_layers'][0]['token_layers'][2]['tokens'].append({'id': 'm-2b', 'text': 'text1', 'begin': 7, 'end': 10, 'precedence': 2})
    w = ws(c)
    call_tool(w, 'set_analysis_for_form', {'form': 'gam', 'morphemes': [{'form': 'gam'}]})
    assert ': ?-? → ' in w.ops[0]['label'], w.ops[0]['label']


def test_homographs_with_no_gloss_are_not_called_duplicates():
    # HUNT-recent 7: two "gam" with no gloss read as one repeated gloss.
    from fixtures import lexicon_raw
    lex = lexicon_raw()
    for it in lex['items']:
        if it['form'] == 'gam':
            it['metadata'] = {'pos': 'N' if it['id'] == 'vi-gam' else 'V'}
    out = call_tool(fake_ws(FakeClient(lexicon=lex)), 'check_lexicon', {'section': 'homographs'})
    assert '1 homograph groups (0 with a repeated gloss' in out, out
