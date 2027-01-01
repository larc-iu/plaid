"""Tests for plaid_client.workflows.igt (the model-independent half of an
interlinear analysis service).

Run with::

    cd plaid-client-py && python -m pytest tests/ -q
"""

import json
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))

from plaid_client import apply_metadata_ops, testing  # noqa: E402

from plaid_client.workflows.igt import (
    field_layer_id,
    ParsedWord, parse_interleaved, align_words, analysis_for, clitic_types,
    derive, word_state, select_targets, is_token_ignored, chunk_plans, write_analyses, virtual_morpheme,
    fits_typed, in_pieces, persons_form, pieces_said, same_but_for_case, typed_whole,
    normalize_tagset, read_tagsets, tagset_for, vocab_tagset_for, governed_fields, mode_rule, value_lines,
)


# --- interleaved format ---------------------------------------------------------

def test_parsed_word_reads_glosses_segments_and_joiners():
    w = ParsedWord('house(ev)-PL(ler)=1PL(imiz)')
    assert w.glosses == ['house', 'PL', '1PL']
    assert w.segments == ['ev', 'ler', 'imiz']
    assert w.joiners == ['-', '=']
    assert w.surface == 'evlerimiz'
    assert not w.malformed


def test_malformed_words_degrade_to_one_morpheme_with_the_joined_gloss():
    w = ParsedWord('house-PL')
    assert w.malformed
    a = analysis_for('evler', w)
    assert a == {'segments': ['evler'], 'glosses': ['house-PL'], 'types': [None], 'joiners': [],
                 'degraded': True, 'surface_mismatch': False}


def test_analysis_for_flags_surface_mismatch_and_types_clitics():
    a = analysis_for('evlerdir', ParsedWord('house(ev)-PL(ler)=COP(dir)'))
    assert a['segments'] == ['ev', 'ler', 'dir']
    assert a['types'] == [None, None, 'enclitic']
    assert a['joiners'] == ['-', '=']
    assert not a['surface_mismatch'] and not a['degraded']
    assert analysis_for('evlerdi', ParsedWord('house(ev)-PL(ler)=COP(dir)'))['surface_mismatch']


def test_clitic_types_by_position_only():
    # R47: the grid's rule, which reads no gloss. A two-piece word is enclitic.
    assert clitic_types(['='], ['DET', 'house']) == [None, 'enclitic']
    assert clitic_types(['='], ['house', 'DET']) == [None, 'enclitic']
    assert clitic_types(['=', '-'], ['x', 'y', 'z']) == ['proclitic', None, None]  # first boundary: left is first
    assert clitic_types(['-', '='], ['x', 'y', 'z']) == [None, None, 'enclitic']


# --- alignment --------------------------------------------------------------------

def test_align_words_fast_path_and_merge_and_drop():
    outs = parse_interleaved('house(ev) come(gel)-PROG(iyor)')
    assert align_words(['ev', 'geliyor'], outs) == outs
    # the model split one input word in two: merged back with a '-' boundary
    merged = align_words(['evler'], parse_interleaved('house(ev) PL(ler)'))
    assert merged[0] is not None and merged[0].segments == ['ev', 'ler']
    # a hallucinated punctuation word is dropped; unrelated output leaves None
    mapping = align_words(['ev', 'gel'], parse_interleaved('house(ev) .(.) come(gel)'))
    assert [o.surface for o in mapping] == ['ev', 'gel']
    assert align_words(['kalem'], parse_interleaved('house(ev)')) == [None]


# --- derive + write contract ---------------------------------------------------------

MACHINE = {'prov': 'inferred', 'provSource': 'service:x'}
VERIFIED = {**MACHINE, 'provConfirmed': True}
CONTRIBUTED = {'prov': 'contributed', 'provSource': 'user:ann@x.com'}


def raw_doc(*, word_meta=None, gloss_meta=None, morph2=None):
    body = 'ev geliyor .'
    words = [
        {'id': 'w1', 'text': 't', 'begin': 0, 'end': 2, 'metadata': word_meta or {'orthog:Latin': 'EV'}},
        {'id': 'w2', 'text': 't', 'begin': 3, 'end': 10, 'metadata': {}},
        {'id': 'w3', 'text': 't', 'begin': 11, 'end': 12, 'metadata': {}},
    ]
    morphs = [
        {'id': 'm1', 'text': 't', 'begin': 0, 'end': 2, 'precedence': 1, 'metadata': {}},
        {'id': 'm2', 'text': 't', 'begin': 3, 'end': 10, 'precedence': 1, 'metadata': {'form': 'gel'}},
    ]
    if morph2:
        morphs.append({'id': 'm3', 'text': 't', 'begin': 3, 'end': 10, 'precedence': 2, 'metadata': morph2})
    gloss_spans = []
    if gloss_meta is not None:
        gloss_spans.append({'id': 'g1', 'tokens': ['m2'], 'value': 'come', 'metadata': gloss_meta})
    return {'text_layers': [{
        'text': {'id': 't', 'body': body},
        'token_layers': [
            {'id': 'sentL', 'tokens': [{'id': 's1', 'begin': 0, 'end': 12}],
             'span_layers': [{'id': 'trL', 'name': 'Translation', 'config': {'igt': {'scope': 'Sentence'}},
                              'spans': [{'id': 'tr1', 'tokens': ['s1'], 'value': 'the house is coming'}]}]},
            {'id': 'wordL', 'config': {'plaid': {'ignoredTokens': {'type': 'unicodePunctuation', 'whitelist': []}}},
             'tokens': words, 'span_layers': [], 'vocabs': []},
            {'id': 'morphL', 'tokens': morphs,
             'span_layers': [{'id': 'glossL', 'name': 'Gloss', 'config': {'igt': {'scope': 'Morpheme'}},
                              'spans': gloss_spans}],
             'vocabs': []},
        ],
    }]}


def test_derive_walks_sentences_words_morphemes_ignoring_punctuation():
    sentences, gloss_id = derive(raw_doc(), 'wordL', 'morphL', 'sentL',
                                 gloss_field='Gloss', translation_field='Translation', orthography='Latin')
    assert gloss_id == 'glossL'
    [s] = sentences
    assert s['translation'] == 'the house is coming'
    assert [w['surface'] for w in s['words']] == ['ev', 'geliyor']  # '.' ignored
    assert [w['text'] for w in s['words']] == ['EV', 'geliyor']  # orthography, surface fallback
    assert [m['id'] for m in s['words'][1]['morphs']] == ['m2']


def test_derive_rejects_a_missing_gloss_field_with_a_helpful_message():
    try:
        derive(raw_doc(), 'wordL', 'morphL', 'sentL', gloss_field='Nope')
    except ValueError as e:
        assert 'Gloss' in str(e)
    else:
        raise AssertionError('expected ValueError')


def test_field_layer_id_finds_a_field_or_says_none():
    doc = raw_doc()
    assert field_layer_id(doc, 'sentL', 'Translation') == 'trL'
    assert field_layer_id(doc, 'morphL', 'Gloss', 'Morpheme') == 'glossL'
    assert field_layer_id(doc, 'sentL', 'Translation (en)') is None
    assert field_layer_id(doc, 'sentL', '') is None
    assert field_layer_id(doc, 'nope', 'Translation') is None


def test_is_token_ignored():
    cfg = {'type': 'unicodePunctuation', 'whitelist': ['$']}
    assert is_token_ignored('.', cfg) and not is_token_ignored('$', cfg)
    assert not is_token_ignored('😀', cfg) and not is_token_ignored('ev', cfg)
    assert is_token_ignored('x', {'type': 'blacklist', 'blacklist': ['x']})
    assert not is_token_ignored('.', None)


def test_tone_letters_and_skin_tones_are_letters():
    """H16-7 (owner ruling 2026-11-17): the modifier tone letters and the emoji
    skin-tone modifiers are letters to the ignore rule, for every project."""
    from plaid_client.workflows.igt.punctuation_classes import LETTER_SYMBOLS
    assert LETTER_SYMBOLS == ((0x02E5, 0x02EB), (0x02F9, 0x02FC), (0xA700, 0xA716),
                              (0xA720, 0xA721), (0x1F3FB, 0x1F3FF))
    cfg = {'type': 'unicodePunctuation', 'whitelist': []}
    for t in ('˥˩', '˧', '꜒', '꜠', '˹', '🏽', '˥.'):
        assert not is_token_ignored(t, cfg), t
    for t in ('^', '`', '˄', '˭', '˸', '˽', '꞉'):
        assert is_token_ignored(t, cfg), t
    # A project's letter-like list still works beside them.
    glottal = {'type': 'unicodePunctuation', 'whitelist': ["'"]}
    assert not is_token_ignored("'˥", glottal) and is_token_ignored('.', glottal)


def test_tone_letters_are_every_symbol_named_tone():
    """The fixed rule behind LETTER_SYMBOLS: the modifier symbols (Sk) whose
    Unicode name says TONE, and the emoji skin-tone modifiers."""
    import unicodedata
    from plaid_client.workflows.igt.punctuation_classes import LETTER_SYMBOLS
    named = [cp for cp in range(0x110000)
             if unicodedata.category(chr(cp)) == 'Sk' and 'TONE' in unicodedata.name(chr(cp), '').split()]
    held = [cp for a, b in LETTER_SYMBOLS for cp in range(a, b + 1) if not 0x1F3FB <= cp <= 0x1F3FF]
    assert held == named


def words_of(doc):
    sentences, _ = derive(doc, 'wordL', 'morphL', 'sentL', gloss_field='Gloss')
    return sentences


def test_word_state_votes_by_provenance():
    s = words_of(raw_doc())
    assert word_state(s[0]['words'][0]) == 'unanalyzed'  # bare default morpheme, nothing attached
    assert word_state(s[0]['words'][1]) == 'protected'  # form 'gel' != surface, human-made
    s = words_of(raw_doc(gloss_meta=MACHINE, morph2=MACHINE))
    # the first morpheme's human-looking form still votes: mixed -> protected
    assert word_state(s[0]['words'][1]) == 'protected'
    doc = raw_doc(gloss_meta=MACHINE, morph2=MACHINE)
    doc['text_layers'][0]['token_layers'][2]['tokens'][1]['metadata'] = {'form': 'gel', **MACHINE}
    assert word_state(words_of(doc)[0]['words'][1]) == 'machine'
    doc['text_layers'][0]['token_layers'][2]['tokens'][1]['metadata'] = {'form': 'gel', **VERIFIED}
    assert word_state(words_of(doc)[0]['words'][1]) == 'protected'
    # A word nobody has segmented has no morpheme token. It reads as the app
    # reads it, with its virtual morpheme, and is there to analyze (R1-DEBT-CORE-1).
    doc['text_layers'][0]['token_layers'][2]['tokens'] = []
    [w0, w1] = words_of(doc)[0]['words']
    assert w0['morphs'] == [{'id': 'virtual:w1', 'virtual': True, 'text': 't', 'begin': 0, 'end': 2,
                             'precedence': 1, 'metadata': {}}]
    assert word_state(w0) == word_state(w1) == 'unanalyzed'
    targets, skipped = select_targets(words_of(doc))
    assert [idxs for _, idxs in targets] == [[0, 1]] and skipped == {'protected': 0, 'precedent': 0}


def test_select_targets_applies_the_write_contract():
    s = words_of(raw_doc())
    targets, skipped = select_targets(s, overwrite=False)
    assert [(sent['id'], idxs) for sent, idxs in targets] == [('s1', [0])]
    assert skipped == {'protected': 1, 'precedent': 0}
    assert s[0]['words'][1]['state'] == 'protected'
    targets, skipped = select_targets(s, overwrite=True)
    assert [idxs for _, idxs in targets] == [[0, 1]]
    assert skipped == {'protected': 0, 'precedent': 0}


def test_chunk_plans_respects_the_op_budget():
    s = words_of(raw_doc())
    w = s[0]['words'][0]
    plan = {'word': w, 'analysis': analysis_for('ev', ParsedWord('house(ev)'))}  # 3 ops
    assert chunk_plans([plan] * 5, budget=6) == [[plan, plan], [plan, plan], [plan]]
    assert chunk_plans([plan], budget=1) == [[plan]]  # never an empty chunk


# --- cases carried over from the PolyGloss service's own tests ------------------------

def test_align_dropped_hallucinated_and_shifted_words():
    # the model dropped the second word: 'bbb' stays None, the rest align
    m = align_words(['aaa', 'bbb', 'ccc'], parse_interleaved('A(aaa) C(ccc)'))
    assert m[0].raw == 'A(aaa)' and m[1] is None and m[2].raw == 'C(ccc)'
    # a hallucinated word in the output is skipped
    m = align_words(['aaa', 'bbb'], parse_interleaved('A(aaa) X(xxx) B(bbb)'))
    assert m[0].raw == 'A(aaa)' and m[1].raw == 'B(bbb)'
    # same count but shifted (dropped + junk appended): the fast path must not fire
    m = align_words(['aaa', 'bbb', 'ccc'], parse_interleaved('A(aaa) C(ccc) Z(zzz)'))
    assert m[0].raw == 'A(aaa)' and m[1] is None and m[2].raw == 'C(ccc)'
    # non-Latin fast path
    out = parse_interleaved('1pl.gen(чи) teacher(муаллим) friend(юлдаш)-PL(ар)-ERG(и)')
    assert align_words(['Чи', 'муаллим', 'юлдашари'], out) == out


def test_clitic_defaults_and_undecidable_interior_boundary():
    assert clitic_types(['='], ['a', 'b']) == [None, 'enclitic']  # two-piece default
    assert clitic_types(['-', '=', '-'], ['a', 'b', 'c', 'd']) == [None, None, None, None]
    assert clitic_types(['-', '='], ['house', 'PL', 'TOP']) == [None, None, 'enclitic']


def test_analysis_for_surface_mismatch_in_cyrillic():
    a = analysis_for('rixoqiil', ParsedWord('E3S(r)-esposa(ixoqiil)'))
    assert not a['degraded'] and a['segments'] == ['r', 'ixoqiil'] and not a['surface_mismatch']
    assert analysis_for('тухузвай', ParsedWord('bring(тухун)-IMPF(зва)-PTP(й)'))['surface_mismatch']


def _word(surface, morphs, spans=(), links=(), morph_spans=None, morph_links=None):
    return {
        'surface': surface, 'text': surface, 'token': {'id': 'w'},
        'morphs': morphs, 'spans': list(spans), 'links': list(links),
        'morph_spans': morph_spans or {}, 'morph_links': morph_links or {},
    }


def test_word_state_on_hand_built_words():
    assert word_state(_word('abc', [virtual_morpheme({'id': 'w', 'begin': 0, 'end': 3})])) == 'unanalyzed'
    m0 = {'id': 'm0', 'metadata': {}}
    assert word_state(_word('abc', [m0])) == 'unanalyzed'
    assert word_state(_word('abc', [{'id': 'm0', 'metadata': {'form': 'abc'}}])) == 'unanalyzed'
    # human segmentation (no prov on the morpheme tokens) -> protected
    assert word_state(_word('abc', [{'id': 'm0', 'metadata': {'form': 'ab'}},
                                     {'id': 'm1', 'metadata': {'form': 'c'}}])) == 'protected'
    ms = [{'id': 'm0', 'metadata': {'form': 'ab', **MACHINE}}, {'id': 'm1', 'metadata': {'form': 'c', **MACHINE}}]
    assert word_state(_word('abc', ms, morph_spans={'m0': [('g', {'metadata': MACHINE})]})) == 'machine'
    assert word_state(_word('abc', ms, morph_spans={'m0': [('g', {'metadata': VERIFIED})]})) == 'protected'
    # a contributor's work is a person's work: protected from machine writers
    assert word_state(_word('abc', ms, morph_spans={'m0': [('g', {'metadata': CONTRIBUTED})]})) == 'protected'
    # a human morpheme link protects even a default morpheme
    assert word_state(_word('abc', [m0], morph_links={'m0': [{'metadata': {}}]})) == 'protected'
    # word-scope spans and links are never written over, so they protect nothing
    human_word = dict(spans=[('wgloss', {'metadata': None})], links=[{'metadata': {}}])
    assert word_state(_word('abc', [m0], **human_word)) == 'unanalyzed'
    assert word_state(_word('abc', ms, **human_word)) == 'machine'


# --- tagsets ---------------------------------------------------------------------------

def raw_project():
    return {
        'id': 'p', 'config': {'igt': {
            'tagsets': {'Leipzig': {'delimiters': ' . : ', 'mode': 'mixed',
                                    'values': [{'value': ' PL ', 'description': 'plural'}, {'value': 'PL'},
                                               {'value': ''}, {'value': '1SG'}, 'junk']},
                        ' POS ': {'mode': 'closed', 'values': [{'value': 'n'}]},
                        'Odd': {'mode': 'strict', 'delimiters': 7}},
            'documentMetadata': [{'name': 'Genre', 'tagset': 'POS'}, {'name': 'Date'}, {'name': 'X', 'tagset': 'Gone'}],
        }},
        'text_layers': [{'token_layers': [
            {'id': 'morphL', 'span_layers': [
                {'id': 'glossL', 'name': 'Gloss', 'config': {'igt': {'scope': 'Morpheme', 'tagset': 'Leipzig'}}},
                {'id': 'noteL', 'name': 'Note', 'config': {'igt': {'scope': 'Morpheme'}}},
                {'id': 'oldL', 'name': 'Old', 'config': {'igt': {'scope': 'Morpheme', 'tagset': 'Gone'}}}]}]}],
        'vocabs': [{'id': 'v', 'name': 'Lex', 'config': {'igt': {
            'fields': {'pos': {'inline': True, 'tagset': 'POS'}, 'gloss': {'inline': True}},
            'tagsets': {'POS': {'mode': 'closed', 'values': [{'value': 'adj'}]}}}}}],
    }


def test_tagsets_are_read_the_way_the_editor_reads_them():
    ts = read_tagsets(raw_project()['config'])
    assert set(ts) == {'Leipzig', 'POS', 'Odd'}  # names trimmed
    leipzig = ts['Leipzig']
    assert leipzig['delimiters'] == '.:' and leipzig['mode'] == 'mixed'
    assert [v['value'] for v in leipzig['values']] == ['PL', '1SG']  # trimmed, deduped, empties and junk dropped
    assert leipzig['values'][0]['description'] == 'plural'
    assert ts['Odd'] == {'name': 'Odd', 'delimiters': '', 'mode': 'suggest', 'values': []}
    assert normalize_tagset(None)['mode'] == 'suggest'
    # A stored order is kept through a save, as the app keeps it.
    assert normalize_tagset({'ordered': True})['ordered'] is True
    assert 'ordered' not in normalize_tagset({'ordered': 'yes'})


def test_tagset_for_and_governed_fields_resolve_by_name_and_ignore_dangling_references():
    p = raw_project()
    assert tagset_for(p, 'glossL')['name'] == 'Leipzig'
    assert tagset_for(p, 'noteL') is None and tagset_for(p, 'oldL') is None and tagset_for(p, 'nope') is None
    g = governed_fields(p)
    assert [(f['kind'], f['name'], f['scope'], f['layer_id'], f['tagset']['name']) for f in g] == [
        ('span', 'Gloss', 'Morpheme', 'glossL', 'Leipzig'), ('metadata', 'Genre', 'document', None, 'POS')]
    # a vocabulary's field resolves against the vocabulary's own tagsets, never the project's
    assert [v['value'] for v in vocab_tagset_for(p['vocabs'][0], 'pos')['values']] == ['adj']
    assert vocab_tagset_for(p['vocabs'][0], 'gloss') is None


def test_tagset_rules_and_value_lines_for_a_prompt():
    leipzig = read_tagsets(raw_project()['config'])['Leipzig']
    assert mode_rule(leipzig) == ('A grammatical tag, written in capitals or digits, must be a listed '
                                  'value, and so must a known abbreviation written in lowercase beside '
                                  'a tag in the same morpheme (the pfv of sbj:3.pfv). '
                                  'A lexical gloss, an ordinary word in lowercase or in a script without capitals, '
                                  "may be anything. A composite value joins its parts with '.' or ':'.")
    assert mode_rule({'mode': 'closed', 'delimiters': ''}) == 'Only the listed values are accepted.'
    assert mode_rule({'mode': 'suggest', 'delimiters': '.:>'}).endswith("joins its parts with '.', ':' or '>'.")
    assert value_lines(leipzig) == ['PL: plural', '1SG']
    assert value_lines(leipzig, max_values=1) == ['PL: plural', '... and 1 more']


def test_write_analyses_says_where_it_is_between_batches():
    """A document of several thousand words is a dozen batches and a minute of
    writing. The requester heard nothing between "Writing analyses" and "Done",
    which is exactly how a working run looks like a wedged one."""
    seen = []
    plans = [_plan(f'w{i}') for i in range(5)]
    client = testing.FakeClient([])
    write_analyses(client, plans, 'gloss-layer', 'morph-layer', 'service:x', {},
                   on_progress=lambda done, total: seen.append((done, total)))
    assert seen and seen[0][0] == 0 and seen[-1] == (seen[-1][1], seen[-1][1])
    assert all(0 <= done <= total for done, total in seen)
    # One batch makes the morphemes and their glosses together, and every
    # write went on it.
    assert len(client.batches) == 1
    assert len(client.batches[0]) == len(client.writes)
    queued = [c[:2] for c in _batch_log(client)[0]]
    # Each word's one stored morpheme is the word itself: patched in place.
    assert queued.count(('tokens', 'delete')) == 0
    assert queued.count(('tokens', 'patch_metadata')) == 5
    assert queued.count(('tokens', 'create')) == 5
    assert queued.count(('spans', 'create')) == 10


def _plan(word_id):
    morph = {'id': f'{word_id}-m0', 'metadata': {}}
    return {
        'word': {'text_id': 't1', 'morphs': [morph], 'morph_spans': {morph['id']: []},
                 'morph_links': {}, 'surface': 'abc', 'token': {'begin': 0, 'end': 3}},
        'analysis': {'segments': ['ab', 'c'], 'glosses': ['A', 'C'], 'types': [None, None],
                     'joiners': ['-'], 'surface_mismatch': False, 'degraded': False},
        'sentence_id': 's1',
    }


def test_write_analyses_makes_the_first_morpheme_of_a_word_nobody_segmented():
    """Its morpheme is virtual, so there is nothing to patch: the first slot
    is created under a minted id, and its gloss names that id in the same
    batch. Patching the virtual id reached the server as a token that does
    not exist."""
    m0 = virtual_morpheme({'id': 'w1', 'begin': 0, 'end': 3})
    plan = {'word': {'text_id': 't1', 'morphs': [m0], 'morph_spans': {m0['id']: []},
                     'token': {'id': 'w1', 'begin': 0, 'end': 3}},
            'analysis': {'segments': ['ab', 'c'], 'glosses': ['A', 'C'], 'types': ['stem', None],
                         'joiners': ['-'], 'surface_mismatch': False, 'degraded': False}}
    client = testing.FakeClient([])
    write_analyses(client, [plan], 'gloss-layer', 'morph-layer', 'service:x', {})
    first = _batch_log(client)[0]
    creates = [c for c in first if c[:2] == ('tokens', 'create')]
    assert len(creates) == 2 and not [c for c in first if c[1] == 'patch_metadata']
    made = creates[0][3]['id']
    assert made and not made.startswith('virtual:')
    assert creates[0][2] == ('morph-layer', 't1', 0, 3)
    assert creates[0][3]['precedence'] == 1 and creates[0][3]['metadata']['form'] == 'ab'
    assert creates[0][3]['metadata']['morphType'] == 'stem'
    assert 'morphTypeFromEquals' not in creates[0][3]['metadata']  # a type "=" did not set
    assert 'equalsBefore' not in creates[1][3]['metadata']
    glosses = [c for c in first if c[:2] == ('spans', 'create')]
    assert [g[2][:3] for g in glosses] == [('gloss-layer', [made], 'A'),
                                           ('gloss-layer', [creates[1][3]['id']], 'C')]
    assert not [c for c in first if c[:2] == ('tokens', 'delete')]  # nothing stored to delete
    assert all('virtual:' not in repr(c) for b in _batch_log(client) for c in b)


def test_write_analyses_records_the_types_equals_set():
    """A type the "=" rule gave carries the record the grid reads (R47), so a
    person's later split moves it as it moves one typed in the grid."""
    m0 = virtual_morpheme({'id': 'w1', 'begin': 0, 'end': 3})
    plan = {'word': {'text_id': 't1', 'morphs': [m0], 'morph_spans': {m0['id']: []},
                     'token': {'id': 'w1', 'begin': 0, 'end': 3}},
            'analysis': analysis_for('abc', ParsedWord('A(ab)=C(c)'))}
    client = testing.FakeClient([])
    write_analyses(client, [plan], 'gloss-layer', 'morph-layer', 'service:x', {})
    creates = [c for c in _batch_log(client)[0] if c[:2] == ('tokens', 'create')]
    metas = [c[3]['metadata'] for c in creates]
    assert [m.get('morphType') for m in metas] == [None, 'enclitic']
    assert [m.get('morphTypeFromEquals') for m in metas] == [None, 'enclitic']
    # and the typed "=" itself, on the morpheme after it (REV-CLITIC CL-1)
    assert [m.get('equalsBefore') for m in metas] == [None, True]


def test_write_analyses_puts_each_segment_probability_on_its_morpheme_and_gloss():
    """A proposer's per-segment ``probs`` reach both cells as provProb, and a
    segment with None gets none."""
    m0 = virtual_morpheme({'id': 'w1', 'begin': 0, 'end': 3})
    plan = {'word': {'text_id': 't1', 'morphs': [m0], 'morph_spans': {m0['id']: []},
                     'token': {'id': 'w1', 'begin': 0, 'end': 3}},
            'analysis': {'segments': ['ab', 'c'], 'glosses': ['A', 'C'], 'types': [None, None],
                         'joiners': ['-'], 'surface_mismatch': False, 'degraded': False,
                         'probs': [0.38, None]}}
    client = testing.FakeClient([])
    write_analyses(client, [plan], 'gloss-layer', 'morph-layer', 'service:x', {})
    log = _batch_log(client)[0]
    morphs = [c[3]['metadata'] for c in log if c[:2] == ('tokens', 'create')]
    glosses = [c[2][3] for c in log if c[:2] == ('spans', 'create')]
    assert morphs[0]['provProb'] == 0.38 and glosses[0]['provProb'] == 0.38
    assert 'provProb' not in morphs[1] and 'provProb' not in glosses[1]


def test_write_analyses_links_a_morpheme_to_the_proposed_item_stamped_like_it():
    """A proposer's per-segment ``links`` become machine-made links on the new
    morphemes, with its probability, and count toward the batch budget."""
    m0 = virtual_morpheme({'id': 'w1', 'begin': 0, 'end': 3})
    plan = {'word': {'text_id': 't1', 'morphs': [m0], 'morph_spans': {m0['id']: []},
                     'token': {'id': 'w1', 'begin': 0, 'end': 3}},
            'analysis': {'segments': ['ab', 'c'], 'glosses': ['A', 'C'], 'types': [None, None],
                         'joiners': ['-'], 'surface_mismatch': False, 'degraded': False,
                         'probs': [0.8, 0.3], 'form_probs': [0.9, 0.3], 'links': ['item-ab', None],
                         'gloss_details': [{'valueProbs': {'A': 0.8, 'B': 0.1}}, None]}}
    client = testing.FakeClient([])
    write_analyses(client, [plan], 'gloss-layer', 'morph-layer', 'service:x', {'model': 'm'}, entry_types={})
    log = [c for b in _batch_log(client) for c in b]
    made = [c[3]['id'] for c in log if c[:2] == ('tokens', 'create')]
    [link] = [c for c in log if c[:2] == ('vocab_links', 'create')]
    item, tokens, meta = link[2]
    assert (item, tokens) == ('item-ab', [made[0]])
    assert meta['prov'] == 'inferred' and meta['provSource'] == 'service:x' and meta['provProb'] == 0.8
    assert meta['provDetail'] == {'model': 'm', 'vocabItem': 'item-ab'}
    assert link[3]['id']
    spans = [c[2][3] for c in log if c[:2] == ('spans', 'create')]
    assert spans[0]['provDetail'] == {'model': 'm', 'valueProbs': {'A': 0.8, 'B': 0.1}, 'value': 'A'}
    assert spans[0]['provProb'] == 0.8
    # The morpheme carries its form's probability, the gloss its entry's.
    assert [c[3]['metadata']['provProb'] for c in log if c[:2] == ('tokens', 'create')] == [0.9, 0.3]
    assert spans[1]['provDetail'] == {'model': 'm', 'value': 'C'}
    from plaid_client.workflows.igt.write import _ops_for
    assert _ops_for(plan) == 5

def _linked_clitic_metas(entry_types, analysis=None, keep=False):
    """The metadata write_analyses gives each slot of "A(ab)=C(c)", its "c"
    linked to item-c: each new morpheme's, and with ``keep`` the kept first
    one's after its patch."""
    from plaid_client.metadata_ops import apply_metadata_ops
    m0 = ({'id': 'm0', 'metadata': {'form': 'abc', **MACHINE}} if keep
          else virtual_morpheme({'id': 'w1', 'begin': 0, 'end': 3}))
    analysis = analysis or {**analysis_for('abc', ParsedWord('A(ab)=C(c)')), 'links': [None, 'item-c']}
    plan = {'word': {'text_id': 't1', 'surface': 'abc', 'morphs': [m0], 'morph_spans': {m0['id']: []},
                     'morph_links': {}, 'token': {'id': 'w1', 'begin': 0, 'end': 3}},
            'analysis': analysis}
    client = testing.FakeClient([])
    write_analyses(client, [plan], 'gloss-layer', 'morph-layer', 'service:x', {}, entry_types=entry_types)
    log = _batch_log(client)[0]
    patched = [apply_metadata_ops(m0['metadata'], c[2][1]) for c in log if c[:2] == ('tokens', 'patch_metadata')]
    return patched + [c[3]['metadata'] for c in log if c[:2] == ('tokens', 'create')]


def test_a_clitic_linked_to_an_untyped_entry_keeps_the_type_the_equals_rule_gave():
    """The app's link rule (plaid-igt vocab.js _typedMorphemes, 9c2fd1c0c):
    a morpheme linked to an untyped entry keeps the "=" rule's type and its
    record (R47 to R49), so the export keeps the "="."""
    metas = _linked_clitic_metas({})
    assert [m.get('morphType') for m in metas] == [None, 'enclitic']
    assert [m.get('morphTypeFromEquals') for m in metas] == [None, 'enclitic']


def test_a_link_to_a_proclitic_entry_leaves_the_piece_after_it_no_enclitic():
    """The app's link rule (plaid-igt vocab.js _typedMorphemes, Luke
    2027-01-01): in ab=c with ab linked to a proclitic the "=" is ab's."""
    def metas(entry_types, keep=False, line='A(ab)=C(c)', links=('item-ab', None)):
        return _linked_clitic_metas(entry_types, keep=keep, analysis={
            **analysis_for('abc', ParsedWord(line)), 'links': list(links)})
    for keep in (False, True):
        got = metas({'item-ab': 'proclitic'}, keep)
        assert [(m.get('morphType'), m.get('morphTypeFromEquals')) for m in got] == [(None, None)] * 2
        assert got[1]['equalsBefore'] is True
    assert metas({'item-ab': 'stem'})[1]['morphType'] == 'enclitic'
    got = metas({'i': 'proclitic'}, line='A(a)=B(b)=C(c)', links=('i', None, None))
    assert [m.get('morphType') for m in got] == [None, None, 'enclitic']


def test_a_clitic_linked_to_a_typed_entry_stores_no_type():
    """A linked morpheme goes by its entry's type (R2): over a typed entry the
    "=" rule's type and record would be a hidden copy, which the app's link
    takes off. The "=" typed before it stays."""
    metas = _linked_clitic_metas({'item-c': 'suffix'})
    assert [m.get('morphType') for m in metas] == [None, None]
    assert [m.get('morphTypeFromEquals') for m in metas] == [None, None]
    assert metas[1]['equalsBefore'] is True


def test_a_morpheme_linked_to_a_typed_entry_stores_no_type_of_its_own():
    """A proposer's own type (CWoMP's clitics) on a morpheme it links to a
    typed entry is a hidden copy the app's link takes off, on a new morpheme
    and on the kept first one alike. Under an untyped entry, and unlinked,
    the morpheme keeps the type it was given."""
    analysis = {'segments': ['ab', 'c'], 'glosses': ['A', 'C'], 'types': ['proclitic', 'enclitic'],
                'joiners': ['='], 'surface_mismatch': False, 'degraded': False,
                'links': ['item-ab', 'item-c']}
    for keep in (False, True):
        metas = _linked_clitic_metas({'item-ab': 'root', 'item-c': 'suffix'}, analysis, keep=keep)
        assert len(metas) == 2 and [m.get('morphType') for m in metas] == [None, None], keep
        metas = _linked_clitic_metas({}, analysis, keep=keep)
        assert [m.get('morphType') for m in metas] == ['proclitic', 'enclitic'], keep
    metas = _linked_clitic_metas({'item-c': 'suffix'}, {**analysis, 'links': [None, 'item-c']})
    assert [m.get('morphType') for m in metas] == ['proclitic', None]


def test_write_analyses_with_links_needs_the_entry_types():
    """Which type a linked morpheme stores depends on its entry's, so a
    caller that links names them."""
    import pytest
    with pytest.raises(ValueError):
        _linked_clitic_metas(None)


# --- re-analysis replaces the whole analysis (H26-SERVICES-1, -2, -3) -------------------

PRECEDENT = {'prov': 'inferred', 'provSource': 'rule:analysis-precedent'}


def _batch_log(client):
    """Each batch the fake client sent, as ``(resource, method, args,
    kwargs)`` per write."""
    def entry(kind, payload):
        resource, method = kind.split('.', 1)
        if isinstance(payload, dict) and set(payload) == {'args', 'kwargs'}:
            return resource, method, tuple(payload['args']), payload['kwargs']
        return resource, method, payload if isinstance(payload, tuple) else (payload,), {}
    return [[entry(kind, payload) for kind, payload in b] for b in client.batches]


def _analyzed_word(m0_meta, m1_meta, gloss_meta, link_meta, pos_meta):
    """`dogs` analyzed as dog-s: its first morpheme linked to an entry and
    carrying a POS value beside its gloss."""
    m0 = {'id': 'm0', 'metadata': {'form': 'dog', **m0_meta}}
    m1 = {'id': 'm1', 'metadata': {'form': 's', **m1_meta}}
    return _word('dogs', [m0, m1],
                 morph_spans={'m0': [('glossL', {'id': 'g0', 'metadata': gloss_meta}),
                                     ('posL', {'id': 'p0', 'metadata': pos_meta})],
                              'm1': [('glossL', {'id': 'g1', 'metadata': gloss_meta})]},
                 morph_links={'m0': [{'id': 'l0', 'metadata': link_meta}]})


def test_a_word_copied_from_precedent_is_left_to_its_precedent():
    """Auto-analyze copies precedent first so the model only sees what
    precedent cannot answer. The copy is machine-made, so the model step read
    it as fair game and replaced the project's own analysis with its guess,
    and the toast counted the word twice."""
    w = _analyzed_word(PRECEDENT, PRECEDENT, PRECEDENT, PRECEDENT, PRECEDENT)
    assert word_state(w) == 'precedent'
    # a later auto-link adds its own machine link: still the precedent's word
    w['morph_links']['m1'] = [{'id': 'l1', 'metadata': {'prov': 'inferred',
                                                        'provSource': 'rule:precedent-or-unique'}}]
    assert word_state(w) == 'precedent'
    s = [{'id': 's1', 'words': [w, _word('bark', [virtual_morpheme({'id': 'w2', 'begin': 5, 'end': 9})])]}]
    targets, skipped = select_targets(s, overwrite=False)
    assert [idxs for _, idxs in targets] == [[1]]
    assert skipped == {'protected': 0, 'precedent': 1}
    # Overwrite replaces it like everything else
    targets, skipped = select_targets(s, overwrite=True)
    assert [idxs for _, idxs in targets] == [[0, 1]]
    # a person's edit of one piece makes it a person's word
    w['morph_spans']['m0'][0] = ('glossL', {'id': 'g0', 'metadata': {}})
    assert word_state(w) == 'protected'
    # and a model's own analysis stays the model's to redo
    assert word_state(_analyzed_word(MACHINE, MACHINE, MACHINE, MACHINE, MACHINE)) == 'machine'


def _rewrite(word, reply):
    from plaid_client.workflows.igt import ParsedWord as _P
    word = {**word, 'text_id': 't1', 'token': {'id': 'w1', 'begin': 0, 'end': 4}}
    client = testing.FakeClient([])
    write_analyses(client, [{'word': word, 'analysis': analysis_for('dogs', _P(reply))}],
                   'glossL', 'morphL', 'service:x', {})
    return client


def _deleted(client):
    return {c[2][0] for b in _batch_log(client) for c in b if c[:2] == ('tokens', 'delete')}


def test_a_rewrite_discards_the_old_first_morpheme_with_its_link_and_fields():
    """The first morpheme was patched in place: its form became the model's,
    and its lexicon link and its other fields (a POS, a note) stayed, naming
    an entry of the old form and describing a different morpheme. A rewrite
    now deletes every old morpheme, which takes their spans and links with
    them, and makes every slot afresh."""
    for word in (_analyzed_word(MACHINE, MACHINE, MACHINE, MACHINE, MACHINE),  # a re-run
                 _analyzed_word({}, {}, {}, {}, {})):  # Overwrite over a person's work
        client = _rewrite(word, 'dogs(dogs)')
        assert _deleted(client) == {'m0', 'm1'}
        log = [c for b in _batch_log(client) for c in b]
        assert not [c for c in log if c[1] == 'patch_metadata']
        [made] = [c for c in log if c[:2] == ('tokens', 'create')]
        assert made[3]['id'] not in ('m0', 'm1')
        assert made[3]['metadata']['form'] == 'dogs'
        [gloss] = [c for c in log if c[:2] == ('spans', 'create')]
        assert gloss[2][1] == [made[3]['id']]


def test_overwrite_leaves_nothing_verified_on_what_it_rewrites():
    """Overwrite over a confirmed analysis kept provConfirmed on the first
    morpheme while giving it the model's form, so the model's segment read as
    verified, and a later machine run treated the word as protected."""
    word = _analyzed_word(VERIFIED, VERIFIED, VERIFIED, VERIFIED, VERIFIED)
    client = _rewrite(word, 'dog(dog)-PL(s)')
    log = [c for b in _batch_log(client) for c in b]
    made = [c[3]['metadata'] for c in log if c[:2] == ('tokens', 'create')]
    glosses = [c[2][3] for c in log if c[:2] == ('spans', 'create')]
    assert len(made) == 2 and len(glosses) == 2
    for meta in made + glosses:
        assert 'provConfirmed' not in meta and meta['prov'] == 'inferred'
    # Every gloss goes in the batch that makes its morpheme.
    assert len(client.batches) == 1


def test_an_unanalyzed_words_stored_morpheme_is_patched_in_place_with_what_else_it_carries():
    """REV-SVC-1. A word whose one stored morpheme is the word itself (no type,
    no span, no link) is unanalyzed, so a run writes it without Overwrite.
    Deleting and remaking that morpheme dropped every other key on it (an
    import's record, on 3,585 Biloxi morphemes) and left any comment on it
    Outdated. It is patched in place, and slots 2..n are created beside it."""
    from plaid_client.metadata_ops import apply_metadata_ops
    record = {'record': 'r-17', 'source_kind': 'default full-word morpheme'}
    m0 = {'id': 'm0', 'metadata': {'biloxi': record, 'provConfirmed': True}}
    word = _word('dogs', [m0])  # a comment anchored on m0 lives as long as m0 does
    assert word_state(word) == 'unanalyzed'
    client = _rewrite(word, 'dog(dog)-PL(s)')
    log = [c for b in _batch_log(client) for c in b]
    assert len(client.batches) == 1
    assert not [c for c in log if c[:2] == ('tokens', 'delete')]
    [patch] = [c for c in log if c[:2] == ('tokens', 'patch_metadata')]
    assert patch[2][0] == 'm0'
    after = apply_metadata_ops(m0['metadata'], patch[2][1])
    assert after['biloxi'] == record
    assert after['form'] == 'dog' and after['prov'] == 'inferred'
    assert 'provConfirmed' not in after
    [made] = [c for c in log if c[:2] == ('tokens', 'create')]
    assert made[3]['metadata']['form'] == 's' and made[3]['precedence'] == 2
    glosses = [(c[2][1], c[2][2]) for c in log if c[:2] == ('spans', 'create')]
    assert glosses == [(['m0'], 'dog'), ([made[3]['id']], 'PL')]


def test_a_kept_morpheme_is_numbered_as_igt_numbers_the_pieces_beside_it():
    """CR-SHARED-4. A kept morpheme that stores no precedence reads after
    every one that does (R4-1-2), so slots made at 2..n read before it and
    the chain was stored out of order (kitap-lar read as lar, kitap). As
    igt's nullSlots does, it is numbered past the highest stored precedence
    and the new slots after it, and one that stores a precedence keeps it
    with the new slots after it."""
    from plaid_client.workflows.igt.derive import precedence
    for stored, kept_at, made_at in ((None, 1, [2, 3]), (1, None, [2, 3]), (4, None, [5, 6])):
        m0 = {'id': 'm0', 'precedence': stored, 'metadata': {}}
        client = _rewrite(_word('dogs', [m0]), 'dog(d)-X(o)-PL(gs)')
        log = [c for b in _batch_log(client) for c in b]
        numbered = [(c[2][0], c[3]['precedence']) for c in log if c[:2] == ('tokens', 'update')]
        assert numbered == ([('m0', kept_at)] if kept_at else [])
        made = [c[3] for c in log if c[:2] == ('tokens', 'create')]
        assert [m['precedence'] for m in made] == made_at
        chain = sorted([{'id': 'm0', 'precedence': kept_at or stored, 'form': 'd'}]
                       + [{'id': m['id'], 'precedence': m['precedence'], 'form': m['metadata']['form']}
                          for m in made], key=precedence)
        assert [m['form'] for m in chain] == ['d', 'o', 'gs']


def test_a_kept_morpheme_takes_no_form_prob_outside_zero_to_one():
    """REV-R1-2. The patch of a kept morpheme wrote the raw form_prob after
    stamp_inferred had left it out, so a value every other path drops was
    stored there. It is cleared instead, as a new morpheme leaves it out."""
    from plaid_client.workflows.igt import ParsedWord as _P
    from plaid_client.metadata_ops import apply_metadata_ops
    m0 = {'id': 'm0', 'metadata': {'form': 'dogs', **MACHINE, 'provProb': 0.5}}
    word = {**_word('dogs', [m0]), 'text_id': 't1', 'token': {'id': 'w1', 'begin': 0, 'end': 4}}
    for bad in (2, -0.1, 'x', True):
        analysis = {**analysis_for('dogs', _P('dog(dog)-PL(s)')), 'form_probs': [bad, bad]}
        client = testing.FakeClient([])
        write_analyses(client, [{'word': word, 'analysis': analysis}], 'glossL', 'morphL', 'service:x', {})
        log = [c for b in _batch_log(client) for c in b]
        [patch] = [c for c in log if c[:2] == ('tokens', 'patch_metadata')]
        assert 'provProb' not in apply_metadata_ops(m0['metadata'], patch[2][1]), bad
        [made] = [c for c in log if c[:2] == ('tokens', 'create')]
        assert 'provProb' not in made[3]['metadata'], bad


def test_field_constraints_declare_a_value_set_only_for_a_closed_list():
    """plaid-igt fieldConstraints: one span per token always, the listed
    values only when the field's tagset is closed, in the list's order."""
    from plaid_client.workflows.igt.tagsets import field_constraints
    cfg = {'igt': {'tagsets': {'L': {'mode': 'closed', 'delimiters': '. :', 'values': [{'value': 'PL'}, {'value': 'ERG'}]},
                               'M': {'mode': 'mixed', 'values': [{'value': 'PL'}]}}}}
    assert field_constraints({'igt': {'tagset': 'L'}}, cfg) == [
        {'type': 'single-span'},
        {'type': 'value-set', 'values': ['PL', 'ERG'], 'delimiters': '.:', 'parts': 'all'}]
    assert field_constraints({'igt': {'tagset': 'M'}}, cfg) == [{'type': 'single-span'}]
    assert field_constraints({'igt': {'tagset': 'gone'}}, cfg) == [{'type': 'single-span'}]
    assert field_constraints({}, cfg) == [{'type': 'single-span'}]


def test_value_parts_trim_as_the_server_does():
    from plaid_client.constraints import value_parts
    assert value_parts(' 1SG . NOM', '.') == ['1SG', 'NOM']
    assert value_parts('a..b', '.') == ['a', '', 'b']
    assert value_parts('dog-PL', '') == ['dog-PL']


# --- reading a derived morpheme ---------------------------------------------------

def test_project_entry_types_come_from_every_item_of_every_vocabulary():
    """The map a reader looks a linked morpheme's type up in is built from
    all the items, a headword with no gloss of its own included (W2A2-6)."""
    from plaid_client.workflows.igt import project_entry_types

    client = testing.FakeClient([], vocabularies={
        'v1': {'id': 'v1', 'items': [{'id': 'h', 'form': 'ri', 'metadata': {'morphType': 'enclitic'}},
                                     {'id': 's', 'form': 'ri', 'metadata': {'gloss': 'and', 'parent': 'h'}},
                                     {'id': 'n', 'form': 'ev', 'metadata': {}}]},
        'v2': {'id': 'v2', 'items': [{'id': 'p', 'form': 'ka', 'metadata': {'morphType': 'prefix'}}]}})
    project = {'vocabs': [{'id': 'v1'}, {'id': 'v2'}]}
    assert project_entry_types(client, project) == {'h': 'enclitic', 's': 'enclitic', 'p': 'prefix'}


def test_a_derived_morpheme_goes_by_its_entry_s_type_and_its_first_valued_gloss():
    from plaid_client.workflows.igt import gloss_of, morph_type

    linked = {'id': 'm1', 'metadata': {'morphType': 'suffix'}}
    own = {'id': 'm2', 'metadata': {'morphType': 'suffix'}}
    w = {'morph_links': {'m1': [{'vocab_item': {'id': 'x'}}, {'vocab_item': 'h'}], 'm2': []},
         'morph_spans': {'m1': [('other', {'value': 'NO'}), ('g', {'value': ''}), ('g', {'value': 'and'})],
                         'm2': []}}
    types = {'h': 'enclitic'}
    assert morph_type(w, linked, types) == 'enclitic'
    assert morph_type(w, own, types) == 'suffix'
    assert morph_type(w, linked) == 'suffix'
    assert gloss_of(w, linked, 'g') == {'value': 'and'}
    assert gloss_of(w, own, 'g') is None


def test_clitic_types_agree_with_the_grid_on_every_short_chain():
    """The table plaid-igt's affixMarkers.test.js reads too: the grid's rule
    (rereadEquals) and this one give every chain of 1 to 6 pieces the same
    types (R47)."""
    import json
    from pathlib import Path
    table = json.loads((Path(__file__).parent / 'clitic_chains.json').read_text())
    assert len(table) == 63
    for joints, types in table.items():
        assert clitic_types(list(joints), ['x'] * (len(joints) + 1)) == types, joints
        # and the re-read the Type list runs gives a fresh chain the same types
        from plaid_client.workflows.igt.interlinear import reread_equals
        pieces = [{}] + [{'equals_before': j == '='} for j in joints]
        assert [c[0] if c else None for c in reread_equals(pieces)] == types, joints


def test_equals_of_clitic_names_the_key_that_types_a_piece():
    """plaid-igt's equalsOfClitic: the keys a clear of piece k takes away."""
    from plaid_client.workflows.igt.interlinear import equals_of_clitic

    def typed(*befores):
        return [{'equals_before': b} for b in befores]
    assert equals_of_clitic(typed(False, True), 1) == [1]  # two pieces: the enclitic
    assert equals_of_clitic(typed(False, True), 0) == []
    assert equals_of_clitic(typed(False, True, False), 0) == [1]  # the proclitic's key is after it
    assert equals_of_clitic(typed(False, False, True, False), 2) == []  # interior: types nothing
    # ge-sag-t=ni: the third morpheme stored is said last (ui/domain/pieces.js).
    circumfix = [{'form': 'ge_t', 'gaps': [1]}, {'form': 'sag'}, {'form': 'ni', 'equals_before': True}]
    assert equals_of_clitic(circumfix, 2) == [2]


def test_choose_type_is_the_grids_type_list():
    """plaid-igt's setMorphemeType over a chain (REV-CLITIC CL-9, CL-15,
    CL-16): a chosen type drops the rule's record, a clitic's clear takes its
    "=", any other clear keeps it and the rule types the piece again, and a
    piece whose entry has a type is never written."""
    from plaid_client.workflows.igt.interlinear import choose_type
    ni = {'morph_type': 'proclitic', 'type_from_equals': 'proclitic'}
    house = {'equals_before': True}
    assert choose_type([ni, house, {}], 0, 'proclitic')[0] == {'morph_type': 'proclitic',
                                                                'type_from_equals': None}
    assert choose_type([ni, house, {}], 0, None) == [
        {'morph_type': None, 'type_from_equals': None}, {'equals_before': None}, {}]
    stem = {'morph_type': 'stem'}
    assert choose_type([stem, house, {}], 0, None) == [
        {'morph_type': 'proclitic', 'type_from_equals': 'proclitic'}, {}, {}]
    linked = {'morph_type': 'stem', 'entry_type': 'stem'}
    assert choose_type([linked, house, {}], 0, None)[0] == {'morph_type': None, 'type_from_equals': None}


def _analysis_of(surface, line):
    [out] = align_words([surface], parse_interleaved(line))
    return analysis_for(surface, out)


def test_a_hyphen_inside_a_word_is_the_words_own_not_a_boundary():
    # igt-services-jobs-r1#1: "e-mail" was cut at its own hyphen, and the word
    # was left with one morpheme glossed "email(e-mail)".
    def read(surface, line):
        a = _analysis_of(surface, line)
        return a['segments'], a['glosses'], a['degraded']

    assert read('e-mail', 'email(e-mail)') == (['e-mail'], ['email'], False)
    assert read('ex-wives', 'former.wife(ex-wive)-PL(s)') == (['ex-wive', 's'], ['former.wife', 'PL'], False)
    assert read('mother-in-law', 'mother(mother)-in.law(in-law)') == (
        ['mother', 'in-law'], ['mother', 'in.law'], False)
    a = _analysis_of('evlerdir', 'house(ev)-PL(ler)=COP(dir)')
    assert (a['segments'], a['joiners']) == (['ev', 'ler', 'dir'], ['-', '='])
    # No parentheses at all is still one morpheme with the joined gloss.
    out = parse_interleaved('house-PL')[0]
    assert (out.malformed, analysis_for('evler', out)['glosses']) == (True, ['house-PL'])


def test_a_morpheme_with_no_form_leaves_the_word_as_one():
    # igt-services-jobs-r1#3: an empty morpheme was written.
    for line in ('house(ev)-PL()', 'house()-PL(ler)'):
        a = analysis_for('evler', ParsedWord(line))
        assert (a['segments'], a['glosses'], a['degraded']) == (['evler'], ['house-PL'], True)


def test_a_reply_in_decomposed_characters_is_read_composed():
    # x-unicode-offsets-r3#2
    a = _analysis_of('caf\u00e9', 'cafe\u0301(cafe\u0301)')
    assert (a['segments'], a['glosses']) == (['caf\u00e9'], ['caf\u00e9'])


# --- a whole form a person gave (Luke's ruling, 2026-12-23) --------------------

PERSONS_FORM_CASES = json.loads((Path(__file__).parent / 'persons_form_cases.json').read_text(encoding='utf-8'))


@pytest.mark.parametrize('case', PERSONS_FORM_CASES, ids=lambda c: c['name'])
def test_the_rule_for_a_whole_form_a_person_gave_is_igts(case):
    """plaid-igt's analysisMemory.test.js reads the same cases."""
    own = typed_whole(_word(case['surface'], [{'id': 'm0', 'metadata': case['metadata']}]))
    assert own == persons_form(case['metadata']) == case['form']
    assert fits_typed(own, case['pieces']) is case['fits']


LETTER_CASE_CASES = json.loads((Path(__file__).parent / 'letter_case_cases.json').read_text(encoding='utf-8'))


@pytest.mark.parametrize('case', LETTER_CASE_CASES, ids=lambda c: f"{c['a']} {c['b']}")
def test_two_spellings_are_the_same_but_for_case_as_in_igt(case):
    """plaid-igt's analysisMemory.test.js reads the same cases."""
    assert same_but_for_case(case['a'], case['b']) is case['same']
    assert same_but_for_case(case['b'], case['a']) is case['same']
    assert fits_typed(case['a'], [case['b']]) is case['same']


def _typed(gloss=None, link=None, pos=None, **meta):
    """"dogs" typed whole by a person, with what its morpheme holds."""
    spans = [(layer, {'id': i, 'value': v, 'metadata': m}) for layer, i, v, m in
             ([('glossL', 'g0', 'OLD', gloss)] if gloss is not None else [])
             + ([('posL', 'p0', 'N', pos)] if pos is not None else [])]
    links = [{'id': 'l0', 'vocab_item': {'id': 'old'}, 'metadata': link}] if link is not None else []
    return _word('dogs', [{'id': 'm0', 'metadata': {'form': 'dogs', **meta}}],
                 morph_spans={'m0': spans}, morph_links={'m0': links})


def _write_typed(word, reply, links=None, **kw):
    word = {**word, 'text_id': 't1', 'token': {'id': 'w1', 'begin': 0, 'end': 4}}
    analysis = analysis_for('dogs', ParsedWord(reply))
    client = testing.FakeClient([])
    n = write_analyses(client, [{'word': word, 'analysis': {**analysis, **({'links': links} if links else {})}}],
                       'glossL', 'morphL', 'service:x', {}, entry_types={}, **kw)
    return n, [c for b in _batch_log(client) for c in b]


def test_a_word_a_person_typed_whole_is_glossed_and_never_split():
    """The person's morpheme is not touched: not split, not deleted, and its
    form gets no machine mark, which would let the next run split it. That a
    machine has glossed the word since makes no difference."""
    for word, gone in ((_typed(), []),
                       (_typed(gloss=MACHINE, link=MACHINE, pos=MACHINE),
                        [('spans', 'delete', 'g0'), ('vocab_links', 'delete', 'l0')]),
                       (_typed(prov='contributed', provSource='user:c'), []),
                       (_typed(gloss=MACHINE, **VERIFIED), [('spans', 'delete', 'g0')])):
        assert _write_typed(word, 'dog(dog)-PL(s)') == (0, [])
        for reply in ('DOG(dogs)', 'DOG(Dogs)'):
            n, log = _write_typed(word, reply, links=['item'])
            assert n == 1 and not [c for c in log if c[0] == 'tokens']
            assert [(c[0], c[1], c[2][0]) for c in log if c[1] == 'delete'] == gone
            [gloss] = [c for c in log if c[:2] == ('spans', 'create')]
            assert gloss[2][:3] == ('glossL', ['m0'], 'DOG') and gloss[2][3]['prov'] == 'inferred'
            [link] = [c for c in log if c[:2] == ('vocab_links', 'create')]
            assert link[2][:2] == ('item', ['m0'])


def test_overwrite_splits_a_word_a_person_typed_whole():
    n, log = _write_typed(_typed(), 'dog(dog)-PL(s)', overwrite=True)
    assert n == 1 and [c[1] for c in log if c[0] == 'tokens' and c[1] != 'update'] == ['patch_metadata', 'create']


def test_a_whole_form_a_machine_wrote_may_still_be_split():
    n, log = _write_typed(_typed(**MACHINE), 'dog(dog)-PL(s)')
    assert n == 1 and len([c for c in log if c[:2] == ('tokens', 'create')]) == 1


def test_the_result_counts_a_split_not_written_as_a_word_left_alone():
    from types import SimpleNamespace as NS
    from plaid_client.workflows.igt.analyze import AnalysisRun, finish_analysis
    from plaid_client.workflows.requester import Requester
    client = testing.FakeClient([])

    class Helper:
        def progress(self, *a, **k):
            pass

        def critical(self):
            import contextlib
            return contextlib.nullcontext()
    words = [{**w, 'text_id': 't1', 'token': {'id': f'w{i}', 'begin': 0, 'end': 4}}
             for i, w in enumerate([_typed(), _typed(gloss=MACHINE), _typed(gloss=MACHINE, **MACHINE)])]
    replies = ['dog(dog)-PL(s)', 'DOG(dogs)', 'dog(dog)-PL(s)']
    run = AnalysisRun(request=NS(document_id='d', overwrite=False, morph_layer_id='morphL', requester=Requester(None, None)),
                      held=NS(result=None), doc={}, sentences=[], gloss_layer_id='glossL', translation_missing=None,
                      skipped={'protected': 2, 'precedent': 0, 'unaligned': 0})
    finish_analysis(client, Helper(), run, [{'word': w, 'analysis': analysis_for('dogs', ParsedWord(r))}
                                            for w, r in zip(words, replies)],
                    service_id='x', label='X', stamp_detail={})
    assert run.held.result['words_written'] == run.held.result['words_replaced'] == 2
    assert run.held.result['skipped']['protected'] == 3


# --- morphemes in several pieces (workflows/igt/pieces.py) ----------------------

def _circumfix(meta=None, sag=None):
    """"gesagt" as ge-sag-t, two stored morphemes, with the marks given."""
    return _word('gesagt', [{'id': 'm0', 'precedence': 1, 'metadata': {'form': 'ge_t', 'pieceGaps': [1], **(meta or {})}},
                            {'id': 'm1', 'precedence': 2, 'metadata': {'form': 'sag', **(sag or meta or {})}}],
                 morph_spans={'m0': [('glossL', {'id': 'g0', 'value': 'PTCP', 'metadata': meta or {}})],
                              'm1': [('glossL', {'id': 'g1', 'value': 'say', 'metadata': sag or meta or {}})]})


def _written(word, reply, pieces=True, **kw):
    """The word's metadata after a write of ``reply``, by new morpheme in
    order, with the glosses each got."""
    word = {**word, 'text_id': 't1', 'token': {'id': 'w1', 'begin': 0, 'end': len(word['surface'])}}
    client = testing.FakeClient([])
    write_analyses(client, [{'word': word, 'analysis': analysis_for(word['surface'], ParsedWord(reply), pieces)}],
                   'glossL', 'morphL', 'service:x', {}, **kw)
    log = [c for b in _batch_log(client) for c in b]
    made = [(c[3]['id'], c[3]['precedence'], c[3]['metadata']) for c in log if c[:2] == ('tokens', 'create')]
    held = {m['id']: m.get('metadata') or {} for m in word['morphs']}
    made += [(c[2][0], 1, apply_metadata_ops(held[c[2][0]], c[2][1])) for c in log
             if c[:2] == ('tokens', 'patch_metadata')]
    glosses = [(c[2][1][0], c[2][2]) for c in log if c[:2] == ('spans', 'create')]
    return ([(m['form'], m.get('pieceGaps'), [g for t, g in glosses if t == i])
             for i, _, m in sorted(made, key=lambda x: x[1])],
            [c[2][0] for c in log if c[:2] == ('tokens', 'delete')])


def test_a_word_in_pieces_is_read_in_the_order_it_is_said():
    assert [(p['m']['id'], p['spelled'], p['text']) for p in pieces_said(_circumfix())] == [
        ('m0', 'ge_', 'ge'), ('m1', 'sag', 'sag'), ('m0', '_t', 't')]
    plain = _word('dogs', [{'id': 'm0', 'metadata': {}}, {'id': 'm1', 'metadata': {'form': 'a_b'}}])
    assert [p['spelled'] for p in pieces_said(plain)] == ['dogs', 'a_b']
    assert in_pieces(_circumfix()) and not in_pieces(plain)


def test_a_circumfix_a_model_spells_is_one_morpheme_with_one_gloss_and_its_gaps():
    bare = _word('gesagt', [virtual_morpheme({'id': 'w1', 'begin': 0, 'end': 6})])
    assert _written(bare, 'PTCP(ge_)-say(sag)-PTCP(_t)')[0] == [('ge_t', [1], ['PTCP']), ('sag', None, ['say'])]
    # The first piece's gloss is the morpheme's, and a later one fills in an empty one.
    assert _written(bare, 'PTCP(ge_)-say(sag)-PST(_t)')[0][0] == ('ge_t', [1], ['PTCP'])
    assert _written(bare, '(ge_)-say(sag)-PST(_t)')[0][0] == ('ge_t', [1], ['PST'])
    # Pieces that interleave go by their glosses.
    katab = _word('katab', [virtual_morpheme({'id': 'w1', 'begin': 0, 'end': 5})])
    assert _written(katab, 'write(k_)-PFV(a_)-write(_t_)-PFV(_a)-write(_b)')[0] == [
        ('k_t_b', [1, 1], ['write']), ('a_a', [1], ['PFV'])]
    # Pieces that touch.
    assert _written(_word('get', bare['morphs']), 'PTCP(ge_)-PTCP(_t)')[0] == [('ge_t', [0], ['PTCP'])]
    # A "_" with no partner, and any "_" of a model that was not told the spelling, is a character.
    assert _written(bare, 'PTCP(ge_)-say(sagt)')[0] == [('ge_', None, ['PTCP']), ('sagt', None, ['say'])]
    assert [m[0] for m in _written(bare, 'PTCP(ge_)-say(sag)-PTCP(_t)', pieces=False)[0]] == ['ge_', 'sag', '_t']


def test_a_rewrite_leaves_no_old_gap_list():
    # Every stored morpheme goes, and its list with it.
    machine = _circumfix(MACHINE)
    assert _written(machine, 'PTCP(ge)-say(sagt)') == (
        [('ge', None, ['PTCP']), ('sagt', None, ['say'])], ['m0', 'm1'])
    assert _written(machine, 'PTCP(ge_)-say(sa)-X(g)-PTCP(_t)')[0][0] == ('ge_t', [2], ['PTCP'])
    # One morpheme kept in place, whose form the word is ("ge_t" the word).
    kept = _word('ge_t', [{'id': 'm0', 'precedence': 1, 'metadata': {'form': 'ge_t', 'pieceGaps': [0], **MACHINE}}])
    assert _written(kept, 'A(ge)-B(t)') == ([('ge', None, ['A']), ('t', None, ['B'])], [])


def test_a_persons_circumfix_is_left_alone_unless_the_run_overwrites():
    for mark in ({}, VERIFIED, {'prov': 'contributed', 'provSource': 'user:c'}):
        # A stem or a gloss a machine made beside it makes no difference.
        for word in (_circumfix(mark), _circumfix(mark, sag=MACHINE)):
            sentences = [{'id': 's1', 'words': [word]}]
            targets, skipped = select_targets(sentences)
            assert not targets and skipped['protected'] == 1
            assert select_targets(sentences, overwrite=True)[0]
    touching = _word('get', [{'id': 'm0', 'metadata': {'form': 'ge_t', 'pieceGaps': [0]}}])
    assert word_state(touching) == 'protected'


@pytest.mark.parametrize('given, stored', [('cats', 'Cats'), ('CATS', 'Cats'), ('Cats', 'Cats'), ('cat', 'cat')])
def test_a_whole_word_keeps_its_own_letter_case(given, stored):
    """As the app's own suggestion does (resolveAnalysisForForm). A split
    stays as the model gave it."""
    for word in (_word('Cats', [virtual_morpheme({'id': 'w1', 'begin': 0, 'end': 4})]),
                 _word('Cats', [{'id': 'm0', 'metadata': {}}]),
                 _word('Cats', [{'id': 'm0', 'metadata': {'form': 'cat', **MACHINE}}])):
        assert _written(word, f'CAT({given})')[0] == [(stored, None, ['CAT'])]
        assert [m[0] for m in _written(word, 'cat(cat)-PL(s)')[0]] == ['cat', 's']


@pytest.mark.parametrize('surface, given, stored', [
    ('ISI', '\u0131s\u0131', 'ISI'), ('STRASSE', 'stra\u00dfe', 'STRASSE'), ('kir', 'k\u0131r', 'k\u0131r'), ('Masse', 'ma\u00dfe', 'ma\u00dfe')])
def test_a_whole_word_in_capitals_keeps_its_own_spelling_with_letters_that_share_one(surface, given, stored):
    word = _word(surface, [virtual_morpheme({'id': 'w1', 'begin': 0, 'end': len(surface)})])
    assert _written(word, f'X({given})')[0] == [(stored, None, ['X'])]


def test_a_form_people_typed_for_the_word_is_stored_as_they_typed_it():
    """The app suggests "der" for "Der" where people analyzed "Der" so."""
    word = {**_word('Der', [virtual_morpheme({'id': 'w1', 'begin': 0, 'end': 3})]), 'text_id': 't1',
            'token': {'id': 'w1', 'begin': 0, 'end': 3}}
    analysis = analysis_for('Der', ParsedWord('the(der)'))

    def stored():
        client = testing.FakeClient([])
        write_analyses(client, [{'word': word, 'analysis': analysis}], 'glossL', 'morphL', 'service:x', {})
        [made] = [c for b in _batch_log(client) for c in b if c[:2] == ('tokens', 'create')]
        return made[3]['metadata']['form']
    assert stored() == 'Der'
    analysis['as_typed'] = True
    assert stored() == 'der'
