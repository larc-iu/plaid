"""One call per sentence, not per word: analyses_of over several forms,
and set_morpheme for one morpheme's form
or type without rewriting its chain."""

import json

import pytest
from plaid_client.testing import as_fragment

from fixtures import fake_ws, FakeClient

from plaid_agent.igt.plan import execute_plan, normalize_ops
from plaid_agent.igt.toolkit import call_tool


def ws():
    return fake_ws(FakeClient())


def test_analyses_of_takes_several_forms():
    w = ws()
    out = call_tool(w, 'analyses_of', {'forms': ['gam', 'di', 'gam']})
    blocks = out.split('\n\n')
    assert len(blocks) == 2
    assert blocks[0].startswith('Word "gam": 1 occurrence') and 'Morpheme "gam": 2 occurrences' in blocks[0]
    assert blocks[1].startswith('Word "di": no occurrences.') and 'Morpheme "di": 1 occurrence' in blocks[1]
    assert call_tool(w, 'analyses_of', {'form': 'gam'}) == blocks[0]
    assert 'Give a form' in call_tool(w, 'analyses_of', {})
    assert 'At most' in call_tool(w, 'analyses_of', {'forms': [f'f{i}' for i in range(41)]})


def test_analyses_of_reads_each_form_from_the_text_twice():
    """The form's regex runs over text no index serves, so each read that
    carries it scans the project. On a 78,000-word project eight forms took
    over eight minutes at a dozen such reads a form. Its words and its
    morphemes are found once each, and every tally is held to their ids."""
    client = FakeClient()
    asked = []
    real = client.query

    def query(body):
        asked.append(json.dumps(body.get('where')))
        return real(body)
    client.query = query
    out = call_tool(fake_ws(client), 'analyses_of', {'forms': ['gam', 'di', 'zzz']})
    assert 'Morpheme "gam": 2 occurrences' in out and 'Morpheme "di": 1 occurrence' in out
    assert sum('"regex"' in w for w in asked) == 6


def test_analyses_of_reads_a_form_with_too_many_hits_from_its_pattern(monkeypatch):
    """Past PIN_MAX hits the reads keep the pattern, and say the same."""
    from plaid_agent.igt import queries
    w = ws()
    pinned = call_tool(w, 'analyses_of', {'forms': ['gam', 'di']})
    monkeypatch.setattr(queries, 'PIN_MAX', 1)
    assert call_tool(ws(), 'analyses_of', {'forms': ['gam', 'di']}) == pinned


CONCORDANCES = [{'pattern': 'gam', 'where': 'morpheme', 'limit': 1},
                {'pattern': 'gam.*', 'regex': True, 'where': 'baseline', 'limit': 1},
                {'pattern': 'ERG', 'where': 'Morph Gloss'},
                {'pattern': 'a.*', 'regex': True, 'where': 'Gloss'}]


def test_concordance_reads_its_pattern_from_the_text_once():
    """As analyses_of: the hits and the tallies over every occurrence made
    about ten reads, each carrying the pattern, 14 to 21 s a call on
    Kalamang (H17-ASSIST-6). The occurrences are found once and every read
    is held to their ids."""
    for args in CONCORDANCES:
        client = FakeClient()
        asked = []
        real = client.query

        def query(body, asked=asked, real=real):
            asked.append(json.dumps(body.get('where')))
            return real(body)
        client.query = query
        out = call_tool(fake_ws(client), 'concordance', args)
        assert 'occurrence' in out and 'No occurrences' not in out, out
        assert sum('"regex"' in w for w in asked) == 1, (args, asked)


def test_concordance_reads_a_pattern_with_too_many_hits_from_it(monkeypatch):
    """Past PIN_MAX hits the reads keep the pattern, and say the same."""
    from plaid_agent.igt import queries
    pinned = [call_tool(ws(), 'concordance', args) for args in CONCORDANCES]
    monkeypatch.setattr(queries, 'PIN_MAX', 1)
    assert [call_tool(ws(), 'concordance', args) for args in CONCORDANCES] == pinned


def _pattern_reads(tool, args):
    client = FakeClient()
    asked = []
    real = client.query

    def query(body):
        asked.append(json.dumps(body.get('where')))
        return real(body)
    client.query = query
    w = fake_ws(client)
    out = call_tool(w, tool, args)
    return sum('"regex"' in q for q in asked), out, w


def test_the_for_form_tools_read_the_form_from_the_text_once():
    """set_analysis_for_form read the form's words, then their morphemes,
    spans and links each with the form's regex again, four scans; its later
    reads take the words it found. set_field_for_form reads its units once
    for the values they hold and the ones they lack."""
    n, out, w = _pattern_reads('set_analysis_for_form', {'form': 'gam', 'morphemes': [{'form': 'ga'}, {'form': 'm'}]})
    assert n == 1 and len(w.ops) == 1, (n, out)
    n, out, w = _pattern_reads('set_field_for_form', {'form': 'gam', 'field': 'Gloss', 'value': 'fish'})
    assert n == 1 and w.ops, (n, out)
    # A morpheme field also reads the words nobody has segmented, by their form.
    n, out, w = _pattern_reads('set_field_for_form', {'form': 'gam', 'field': 'Morph Gloss', 'value': 'fish'})
    assert n == 2 and w.ops, (n, out)


def test_set_analysis_takes_one_word_and_points_a_sentence_to_analyze_sentence():
    """set_analysis is for one word (AS, 2026-11-14): its several-words form
    put whole sentences on their first word in run4, so it is gone, and its
    description names analyze_sentence for a sentence."""
    from plaid_agent.igt.toolkit import TOOLS
    w = ws()
    out = call_tool(w, 'set_analysis', {'document': 'd1', 'analyses': [
        {'ref': 's1.w2', 'morphemes': [{'form': 'gam', 'fields': {'Morph Gloss': 'fish'}}]}]})
    assert out.startswith('Error') and 'set_analysis cannot be called with those arguments' in out, out
    assert w.ops == []
    spec = next(t['function'] for t in TOOLS if t['function']['name'] == 'set_analysis')
    assert 'analyses' not in spec['parameters']['properties']
    assert 'one call per sentence' not in spec['description'] and 'analyze_sentence' in spec['description']
    assert spec['parameters']['required'] == ['document', 'ref', 'morphemes']
    out = call_tool(w, 'set_analysis', {'document': 'd1', 'ref': 's1.w3', 'morphemes': [
        {'form': 'aku', 'fields': {'Morph Gloss': 'see'}}, {'form': 'na'}]})
    assert out.startswith('Planned 1 change') and [(o['kind'], o['word_id']) for o in w.ops] == [('set_analysis', 'w-3')]


def _no_type_copy():
    """The fixture as after R2's backfill: m-1b, linked to the suffix entry
    vi-erg, holds no type of its own."""
    from fixtures import document_raw
    raw = document_raw()
    for tl in raw['text_layers']:
        for tk in tl['token_layers']:
            for t in tk.get('tokens', []):
                if t['id'] == 'm-1b':
                    t['metadata'] = {'form': 'di'}
    return raw


def test_set_morpheme_refuses_a_type_on_a_linked_morpheme_and_points_to_its_entry():
    # A linked morpheme goes by its entry's type, so a type planned on the
    # morpheme would change nothing anyone sees. The editor edits the entry.
    w = fake_ws(FakeClient(documents={'d1': _no_type_copy()}))
    for t in ('enclitic', 'suffix', ''):
        out = call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m2', 'type': t})
        assert 'linked to "-di"' in out and 'set_entry_field' in out and 'unlink_entry' in out, out
        assert '"suffix"' in out
    assert w.ops == []
    # Its form is the morpheme's own.
    assert 'Planned 1' in call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m2', 'form': 'de'})


def test_set_morpheme_set_back_to_the_stored_type_takes_the_planned_change_back():
    w = ws()
    assert 'Planned 1' in call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's2.w1.m2', 'type': 'suffix'})
    out = call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's2.w1.m2', 'type': 'enclitic'})
    assert w.ops == [] and 'Took back' in out


def test_set_morpheme_changes_form_or_type_in_place():
    w = ws()
    out = call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's2.w1.m2', 'type': 'suffix'})
    assert 'Planned 1 change' in out
    assert w.ops[-1] == {'kind': 'set_morph_type', 'morpheme_id': 'm-4b', 'morph_type': 'suffix',
                         'label': 'Text 1 s2.w1.m2 (in "Gam-ar"): morpheme type "enclitic" → "suffix"', 'change_at': 31}
    call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's2.w1.m2', 'form': 'är', 'type': ''})
    assert [o['kind'] for o in w.ops] == ['set_morph_type', 'set_morpheme_form']  # the type op was replaced (last wins)
    assert w.ops[0]['morph_type'] is None and '(cleared)' in w.ops[0]['label']
    assert w.ops[1] == {'kind': 'set_morpheme_form', 'morpheme_id': 'm-4b', 'form': 'är', 'restamp': True,
                        'label': 'Text 1 s2.w1.m2 (in "Gam-ar"): morpheme form "ar" → "är"', 'change_at': 31}
    assert 'superseded' in call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's2.w1.m2', 'form': 'är'})  # last wins
    back = call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's2.w1.m2', 'form': 'ar'})
    assert back.startswith('Took back the planned form change') and 'Planned 0 changes' in back
    assert 'is not a morpheme' in call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's2.w1', 'form': 'x'})
    assert 'Unknown morph type' in call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's2.w1.m2', 'type': 'sufix'})
    assert 'Give form and/or type' in call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's2.w1.m2'})
    # Applied as ONE metadata patch on the morpheme (the two ops merge into
    # one bulk entry, in plan order), stamped as the approved correction it
    # is; a rewrite of the chain supersedes both.
    assert [o['kind'] for o in w.ops] == ['set_morph_type']  # the form change is out of the plan
    call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's2.w1.m2', 'form': 'är'})
    assert w.ops[1]['form'] == 'är'
    c = w.client
    execute_plan(c, w.ops, source='s', label='l')
    [patch] = [p for tid, p in c.patches('tokens') if tid == 'm-4b']
    assert as_fragment(patch) == {'morphType': None, 'morphTypeFromEquals': None, 'form': 'är',
                                  'prov': 'inferred', 'provSource': 's',
                                  'provConfirmed': True, 'provProb': None, 'provDetail': None}
    # A rewrite of the chain deletes every morpheme after the first, so the two
    # form changes above are writes to something that will not be there. The
    # tools refuse the pair as it is staged; this is the backstop under that.
    rewrite = {'kind': 'set_analysis', 'word_id': 'w-4', 'text_id': 't', 'begin': 18, 'end': 24,
               'morpheme_layer_id': 'ml', 'existing': [{'id': 'm-4a', 'span_ids': []}, {'id': 'm-4b', 'span_ids': []}],
               'morphemes': [{'form': 'Gamar', 'fields': []}], 'label': ''}
    with pytest.raises(ValueError, match='deleted or merged away'):
        normalize_ops(w.ops + [rewrite])
    # Staged after them, the rewrite supersedes both: it replaces the chain
    # and every form and type on it.
    out = call_tool(w, 'set_analysis', {'document': 'd1', 'ref': 's2.w1', 'morphemes': [{'form': 'Gamar'}]})
    assert '2 changes planned on the morphemes of a word this analysis replaces were taken out' in out, out
    assert [o['kind'] for o in w.ops] == ['set_analysis']
    # The first morpheme of the chain is kept and reused, so a form change on
    # it is superseded rather than refused.
    out, notes = normalize_ops([{'kind': 'set_morpheme_form', 'morpheme_id': 'm-4a', 'form': 'G', 'label': 'f1'},
                                rewrite])
    assert [o['kind'] for o in out] == ['set_analysis'] and len(notes) == 1


def test_a_cleared_clitic_type_takes_back_the_equals_that_typed_it():
    """As the grid's clear does (R47 round 3): clearing the type of the
    clitic a typed "=" names takes away the key that records the "=", so a
    later edit in the grid does not type it again."""
    from fixtures import document_raw
    raw = document_raw()
    morphs = raw['text_layers'][0]['token_layers'][2]['tokens']
    gam = next(m for m in morphs if m['id'] == 'm-4b')
    gam['metadata'] = {'form': 'ar', 'morphType': 'enclitic', 'morphTypeFromEquals': 'enclitic',
                       'equalsBefore': True}
    w = fake_ws(FakeClient(documents={'d1': raw}))
    # the host's clear takes nothing: the "=" names the enclitic
    call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's2.w1.m1', 'type': 'stem'})
    assert 'equals_taken' not in w.ops[-1]
    call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's2.w1.m2', 'type': ''})
    assert w.ops[-1]['equals_taken'] == ['m-4b']
    c = w.client
    execute_plan(c, w.ops, source='s', label='l')
    [patch] = [p for tid, p in c.patches('tokens') if tid == 'm-4b']
    frag = as_fragment(patch)
    assert frag['morphType'] is None and frag['equalsBefore'] is None


def test_a_cleared_type_that_is_no_clitic_keeps_the_equals_and_types_the_morpheme():
    """As the grid's clear does (REV-CLITIC CL-9): the "=" stays, and the rule
    types the morpheme the cleared type had blocked."""
    from fixtures import document_raw
    raw = document_raw()
    morphs = raw['text_layers'][0]['token_layers'][2]['tokens']
    gam = next(m for m in morphs if m['id'] == 'm-4b')
    gam['metadata'] = {'form': 'ar', 'morphType': 'suffix', 'equalsBefore': True}
    w = fake_ws(FakeClient(documents={'d1': raw}))
    call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's2.w1.m2', 'type': ''})
    assert 'equals_taken' not in w.ops[-1] and w.ops[-1]['equals_type'] == 'enclitic'
    c = w.client
    execute_plan(c, w.ops, source='s', label='l')
    [patch] = [p for tid, p in c.patches('tokens') if tid == 'm-4b']
    frag = as_fragment(patch)
    assert frag['morphType'] == 'enclitic' and frag['morphTypeFromEquals'] == 'enclitic'
    assert 'equalsBefore' not in frag


def _with_equals_on_di():
    from fixtures import document_raw
    raw = document_raw()
    morphs = raw['text_layers'][0]['token_layers'][2]['tokens']
    di = next(m for m in morphs if m['id'] == 'm-1b')
    di['metadata'] = {'form': 'di', 'equalsBefore': True}
    return fake_ws(FakeClient(documents={'d1': raw}))


def _token_creates(c):
    """The metadata of every token the plan made, in order."""
    out = []
    for kind, payload in c.calls:
        if kind == 'tokens.bulk_create':
            out.extend(item.get('metadata') or {} for item in payload)
        elif kind == 'tokens.create':
            out.append(payload['kwargs'].get('metadata') or {})
    return out


def test_set_analysis_keeps_a_typed_equals_whose_boundary_stays():
    """REV-CLITIC CL-12: re-setting a word with the same boundary keeps its
    typed "=", and the rule types the pieces nobody typed, as the grid does.
    Given back as it is, the word keeps its morphemes and stages nothing
    (KM, REV-KM-1). A type given to Ali makes the analysis whole, and di
    keeps its "=" in it."""
    w = _with_equals_on_di()
    call_tool(w, 'set_analysis', {'document': 'd1', 'ref': 's1.w1',
                                  'morphemes': [{'form': 'Ali'}, {'form': 'di'}]})
    assert w.ops == []
    call_tool(w, 'set_analysis', {'document': 'd1', 'ref': 's1.w1',
                                  'morphemes': [{'form': 'Ali', 'type': 'root'}, {'form': 'di'}]})
    op = w.ops[-1]
    assert [m.get('equals_before') for m in op['morphemes']] == [None, True]
    assert 'Ali=di' in op['label']
    c = w.client
    execute_plan(c, w.ops, source='s', label='l')
    made = _token_creates(c)
    assert made[0]['equalsBefore'] is True
    assert made[0]['morphType'] == 'enclitic' and made[0]['morphTypeFromEquals'] == 'enclitic'


def test_set_analysis_states_and_drops_a_typed_equals():
    w = _with_equals_on_di()
    # a boundary moved: the "=" before "di" is not kept
    call_tool(w, 'set_analysis', {'document': 'd1', 'ref': 's1.w1',
                                  'morphemes': [{'form': 'Al'}, {'form': 'idi'}]})
    assert [m.get('equals_before') for m in w.ops[-1]['morphemes']] == [None, None]
    w = _with_equals_on_di()
    call_tool(w, 'set_analysis', {'document': 'd1', 'ref': 's1.w1',
                                  'morphemes': [{'form': 'Ali'}, {'form': 'di', 'equals': False}]})
    assert [m.get('equals_before') for m in w.ops[-1]['morphemes']] == [None, None]
    w = fake_ws(FakeClient())
    call_tool(w, 'set_analysis', {'document': 'd1', 'ref': 's1.w1',
                                  'morphemes': [{'form': 'A'}, {'form': 'li'}, {'form': 'di', 'equals': True}]})
    op = w.ops[-1]
    assert [m.get('equals_before') for m in op['morphemes']] == [None, None, True]
    assert [m.get('morph_type') for m in op['morphemes']] == [None, None, 'enclitic']


def test_set_analysis_for_form_keeps_and_states_a_typed_equals():
    """FX-CLITIC round 5: the bulk set_analysis_for_form reads "=" as
    set_analysis does, word by word, so a person's typed "=" is not lost
    across the corpus."""
    w = _with_equals_on_di()
    call_tool(w, 'set_analysis_for_form', {'form': 'Ali-di', 'morphemes': [{'form': 'Ali', 'type': 'root'}, {'form': 'di'}]})
    op = w.ops[-1]
    assert [m.get('equals_before') for m in op['morphemes']] == [None, True]
    assert [m.get('morph_type') for m in op['morphemes']] == ['root', 'enclitic']
    w = fake_ws(FakeClient())
    call_tool(w, 'set_analysis_for_form', {'form': 'akuna',
                                           'morphemes': [{'form': 'aku'}, {'form': 'na', 'equals': True}]})
    op = w.ops[-1]
    assert [m.get('equals_before') for m in op['morphemes']] == [None, True]
    assert 'equals' not in op['morphemes'][1]


def _planned(w):
    return [(m.get('morph_type'), m.get('type_from_equals'), m.get('equals_before'))
            for m in w.ops[-1]['morphemes']]


def test_set_morpheme_on_a_planned_morpheme_is_the_grids_type_list():
    """REV-CLITIC CL-15: a type chosen on a morpheme of a planned analysis
    drops the rule's record, a clitic's clear takes its "=", and any other
    clear keeps the "=", which types the morpheme again."""
    w = fake_ws(FakeClient())
    analysis = [{'form': 'A'}, {'form': 'li', 'equals': True}, {'form': 'di'}]
    call_tool(w, 'set_analysis', {'document': 'd1', 'ref': 's1.w1', 'morphemes': analysis})
    assert _planned(w) == [('proclitic', 'proclitic', None), (None, None, True), (None, None, None)]
    call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'type': 'proclitic'})
    assert _planned(w)[0] == ('proclitic', None, None)
    w = fake_ws(FakeClient())
    call_tool(w, 'set_analysis', {'document': 'd1', 'ref': 's1.w1', 'morphemes': analysis})
    call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'type': ''})
    assert _planned(w) == [(None, None, None), (None, None, None), (None, None, None)]
    w = fake_ws(FakeClient())
    call_tool(w, 'set_analysis', {'document': 'd1', 'ref': 's1.w1',
                                  'morphemes': [{'form': 'A', 'type': 'stem'}, *analysis[1:]]})
    call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'type': ''})
    assert _planned(w)[0] == ('proclitic', 'proclitic', None) and _planned(w)[1][2] is True
