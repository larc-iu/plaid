"""A morpheme in several pieces (a circumfix, "ge_t" around "sag"): the
assistant reads it as one morpheme with one gloss, writes it as the grid
types it ("ge_-sag-_t"), measures every gap list anew when a word's morphemes
change, and never takes one a person made apart unasked."""

import json

import pytest

from fixtures import FakeClient, document_raw, fake_ws
from test_set_morpheme_stamp import CHECKED, MACHINE, SOURCE, as_fragment

from plaid_agent.igt import job, similar, targets
from plaid_agent.igt.citations import resolve_citations
from plaid_agent.igt.plan import execute_plan
from plaid_agent.igt.project import load_project, pieces_note, render_word, segmentation
from plaid_agent.igt.sandbox import view
from plaid_agent.igt.toolkit import TOOLS, call_tool

W1, KATAB, W4 = (0, 6), (11, 16), (18, 24)
GESAGT = [('ge_t', [1], 'ERG'), ('sag', None, 'say')]


def raw(w1=GESAGT, katab=(), w4=(), metadata=None):
    """"gesagt hat katab. gesagt.", its words analysed as given: each
    morpheme ``(form, gap list, gloss)``, with ``metadata`` on every one."""
    r = document_raw()
    text = r['text_layers'][0]
    text['text']['body'] = 'gesagt hat katab. gesagt.'
    word, morph = text['token_layers'][1], text['token_layers'][2]
    word['span_layers'][0]['spans'], word['vocabs'][0]['vocab_links'], morph['vocabs'][0]['vocab_links'] = [], [], []
    morph['tokens'], morph['span_layers'][0]['spans'] = [], []
    for at, chain in (('a', w1), ('k', katab), ('b', w4)):
        begin, end = {'a': W1, 'k': KATAB, 'b': W4}[at]
        for i, (form, gaps, gloss) in enumerate(chain, start=1):
            mid = f'{at}{i}'
            morph['tokens'].append({'id': mid, 'begin': begin, 'end': end, 'precedence': i, 'metadata': {
                'form': form, **({'pieceGaps': gaps} if gaps else {}), **(metadata or {})}})
            if gloss:
                morph['span_layers'][0]['spans'].append({'id': f'g-{mid}', 'value': gloss, 'tokens': [mid],
                                                         'metadata': dict(metadata or {})})
    return r


def ws(in_job=False, **words):
    c = FakeClient(documents={'d1': raw(**words)})
    return job.JobWorkspace(c, load_project(c, 'p1')) if in_job else fake_ws(c)


def morphs(*pairs):
    return [{'form': f, **({'fields': {'Morph Gloss': g}} if g is not None else {})} for f, g in pairs]


def analyse(w, given, ref='s1.w1', **more):
    return call_tool(w, 'set_analysis', {'document': 'd1', 'ref': ref, 'morphemes': given, **more})


def items(w, words, ref='s1'):
    return call_tool(w, 'analyze_sentence', {'document': 'd1', 'sentences': [{'ref': ref, 'words': words}]})


def planned(w):
    [op] = [o for o in w.ops if o['kind'] == 'set_analysis']
    return [(m['form'], m.get('gaps'), [fv['value'] for fv in m['fields']]) for m in op['morphemes']]


def label(w):
    return next(o['label'] for o in w.ops)


def written(w):
    w.client.calls.clear()
    execute_plan(w.client, w.ops, source=SOURCE, label='l', project=w.project)
    return w.client


TYPED = morphs(('ge_', 'ERG'), ('sag', 'say'), ('_t', 'ERG'))
ONE = [('ge_t', [1], ['ERG']), ('sag', None, ['say'])]


# --- reads ------------------------------------------------------------------------

def test_a_read_shows_the_pieces_where_they_are_said_and_names_the_morpheme():
    w = ws(katab=[('k_t_b', [1, 1], 'write'), ('a_a', [1], 'PL')])
    doc = w.doc('d1')
    said = render_word(doc.sentences[0].words[0], w.project)
    assert 'seg=ge-sag-t' in said and 'Morph Gloss=ERG-say-ERG' in said
    assert 'in pieces: m1 ge_t (typed ge_-sag-_t)' in said
    katab = doc.sentences[0].words[2]
    assert segmentation(katab) == 'k-a-t-a-b'
    assert 'in pieces: m1 k_t_b, m2 a_a' in pieces_note(katab, w.project)
    # An ordinary word's line says nothing of pieces.
    assert 'pieces' not in render_word(doc.sentences[0].words[1], w.project)


def test_an_underscore_with_no_gap_list_is_a_character_of_the_form():
    w = ws(w1=[('x_', None, 'a'), ('b', None, 'b'), ('_y', None, 'c')])
    said = render_word(w.doc('d1').sentences[0].words[0], w.project)
    assert 'seg=x_-b-_y' in said and 'pieces' not in said


def test_a_citation_shows_and_marks_every_piece():
    w = ws()
    [card] = resolve_citations(w, 'See {{Text 1 s1.w1.m1}}.')
    word = card['words'][0]
    assert (word['seg'], word['morphs'], word['joiners']) == ('ge-sag-t', ['ge', 'sag', 't'], ['-', '-'])
    assert next(l for l in word['lines'] if l['field'] == 'Morph Gloss')['parts'] == ['ERG', 'say', 'ERG']
    assert card['focus'] == [{'word': 1, 'morpheme': 1}, {'word': 1, 'morpheme': 3}]


def test_code_gets_one_morpheme_with_its_gaps():
    w = ws()
    ge, sag = view(w.doc('d1'), w.project)['sentences'][0]['words'][0]['morphemes']
    assert (ge['form'], ge['gaps'], 'gaps' in sag) == ('ge_t', [1], False)


def test_an_example_for_a_job_is_spelled_as_it_is_typed_and_a_report_as_it_is_said():
    w = ws()
    a = job.word_analysis(w.doc('d1').sentences[0].words[0])
    assert similar.word_item(a, ['Morph Gloss']) == 'ge_-sag-_t ERG-say-ERG'
    assert job.shown(a, w.project) == 'ge-sag-t ‘ERG-say-ERG’'
    plain = job.word_analysis(ws(w1=[('ge', None, 'x')]).doc('d1').sentences[0].words[0])
    assert 'gaps' not in plain['morphemes'][0]


# --- writes -----------------------------------------------------------------------

def test_the_typed_spelling_makes_one_morpheme_and_the_card_shows_the_word_as_said():
    for w, out in ((lambda w: (w, analyse(w, TYPED)))(ws(w1=[])),
                   (lambda w: (w, items(w, ['ge_-sag-_t ERG-say-ERG', '_', '_'])))(ws(w1=[]))):
        assert planned(w) == ONE, out
        assert 'ge-sag-t, Morph Gloss ERG-say-ERG' in label(w)
        assert 'differ' not in out
        client = written(w)
        made = [c for c in client.calls if c[0] == 'tokens.create']
        text = json.dumps(client.calls, default=str)
        assert text.count("pieceGaps") == 1 and 'ERG' in text, text
        assert len(made) in (0, 2)


def test_two_that_interleave_are_told_apart_by_their_glosses():
    w = ws()
    out = items(w, ['_', '_', 'k_-a_-_t_-_a-_b write-PL-write-PL-write'])
    assert planned(w) == [('k_t_b', [1, 1], ['write']), ('a_a', [1], ['PL'])], out
    w = ws()
    analyse(w, [{'form': 'k_t_b', 'gaps': [1, 1]}, {'form': 'a_a', 'gaps': [1]}], ref='s1.w3')
    assert [g for _f, g, _v in planned(w)] == [[1, 1], [1]]


def test_a_gloss_is_given_once_or_repeated_and_never_two_ways():
    w = ws(w1=[])
    analyse(w, morphs(('ge_', 'ERG'), ('sag', 'say'), ('_t', None)))
    assert planned(w) == ONE
    w = ws(w1=[])
    out = analyse(w, morphs(('ge_', 'ERG'), ('sag', 'say'), ('_t', 'PL')))
    assert out.startswith('Error') and 'one morpheme with one value' in out and w.ops == []
    out = items(w, ['ge_-sag=_t ERG-say=ERG', '_', '_'])
    assert 'no "=" before a later piece' in out and w.ops == []


def test_an_underscore_with_no_partner_and_a_words_own_literal_ones_stay_forms():
    w = ws(w1=[])
    analyse(w, morphs(('ge_', 'a'), ('sagt', 'b')))
    assert planned(w) == [('ge_', None, ['a']), ('sagt', None, ['b'])]
    literal = [('x_', None, 'a'), ('b', None, 'b'), ('_y', None, 'c')]
    w = ws(w1=literal, metadata=MACHINE)
    out = analyse(w, morphs(('x_', 'a'), ('b', 'b'), ('_y', 'c')))
    assert 'already holds that analysis' in out
    # One form changed: the two it leaves join nothing.
    analyse(w, morphs(('x_', 'a'), ('bb', 'b'), ('_y', 'c')))
    assert [g for _f, g, _v in planned(w)] == [None, None, None]
    # The whole form with its gaps says it outright.
    analyse(w, [{'form': 'x_y', 'gaps': [1]}, {'form': 'b'}])
    assert [(f, g) for f, g, _v in planned(w)] == [('x_y', [1]), ('b', None)]


def test_a_word_given_back_as_read_or_as_typed_keeps_its_morphemes():
    for given in (TYPED, morphs(('ge_t', 'ERG'), ('sag', 'say'))):
        w = ws()
        assert 'already holds that analysis' in analyse(w, given) and w.ops == []
    w = ws()
    analyse(w, morphs(('ge_', 'PL'), ('sag', 'say'), ('_t', 'PL')))
    [op] = w.ops
    assert (op['kind'], op['token_id'], op['value']) == ('set_span', 'a1', 'PL')


def test_a_whole_form_among_other_morphemes_is_asked_for_piece_by_piece():
    w = ws(metadata=MACHINE)
    out = analyse(w, morphs(('ge_t', 'ERG'), ('s', 'x'), ('ag', 'y')))
    assert out.startswith('Error') and 'ge_-sag-_t' in out


def test_a_new_segmentation_measures_the_gaps_anew_and_drops_the_old_list():
    w = ws(metadata=MACHINE)
    analyse(w, morphs(('ge_', 'ERG'), ('sa', 'x'), ('g', 'y'), ('_t', 'ERG')))
    assert planned(w)[0] == ('ge_t', [2], ['ERG'])
    w = ws(metadata=MACHINE)
    analyse(w, morphs(('ge', 'ERG'), ('sagt', 'say')))
    patch = next(as_fragment(p) for t, p in written(w).patches('tokens') if t == 'a1')
    assert patch['form'] == 'ge' and patch['pieceGaps'] is None
    # Gaps given wrong are measured, and a list that fits no form is refused.
    w = ws(w1=[])
    analyse(w, [{'form': 'ge_t', 'gaps': [4]}, {'form': 'sag'}])
    assert planned(w)[0][1] == [1]
    for bad in ({'form': 'ge_t', 'gaps': [1, 1]}, {'form': 'ge_', 'gaps': [1]}):
        assert 'gaps is one number' in analyse(w, [bad, {'form': 'sag'}])


@pytest.mark.parametrize('given', [TYPED, morphs(('ge_t', 'ERG'), ('sag', 'tell'))])
def test_a_list_that_runs_past_the_word_is_no_change_of_the_word(given):
    """The grid shows ge-sag-t for a list of 1 and of 5 alike, so a gloss is
    still set on a word a person made."""
    w = ws(w1=[('ge_t', [5], 'ERG'), ('sag', None, 'say')])
    given = [{**m, 'fields': {'Morph Gloss': 'tell'}} if m['form'] == 'sag' else m for m in given]
    out = analyse(w, given)
    assert [(o['kind'], o['token_id'], o['value']) for o in w.ops] == [('set_span', 'a2', 'tell')], out


def test_an_equals_after_a_circumfix_stands_before_its_own_morpheme():
    w = ws(w1=[])
    items(w, ['ge_-sag-_t=x ERG-say-ERG=PL', '_', '_'])
    assert 'ge-sag-t=x, Morph Gloss ERG-say-ERG=PL' in label(w)
    [op] = w.ops
    assert [m.get('equals_before') for m in op['morphemes']] == [None, None, True]


# --- what a person made -------------------------------------------------------------

SPLITS = morphs(('ge', 'ERG'), ('sag', 'say'), ('t', 'ERG'))


@pytest.mark.parametrize('metadata', [{}, CHECKED])
def test_a_persons_circumfix_is_not_taken_apart_unasked(metadata):
    w = ws(metadata=metadata)
    out = analyse(w, SPLITS)
    assert out.startswith('Error') and 'a person made a morpheme in several pieces' in out and 'ge_-sag-_t' in out
    # Nor is the word around it cut again, which would restamp the morpheme.
    assert analyse(w, morphs(('ge_', 'ERG'), ('sa', 'x'), ('g', 'y'), ('_t', 'ERG'))).startswith('Error')
    assert analyse(w, [{**TYPED[0]}, {**TYPED[1], 'equals': True}, TYPED[2]]).startswith('Error')
    assert 'not staged' in items(w, ['ge-sag-t ERG-say-ERG', '_', '_']).lower()
    assert 'left as it is' in call_tool(w, 'set_analysis_for_form', {'form': 'gesagt', 'morphemes': SPLITS,
                                                                      'document': 'd1', 'skip_analyzed': False})
    out = call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'form': 'ge_d'})
    assert out.startswith('Error') and 'in several pieces' in out
    assert not [o for o in w.ops if o.get('word_id') == 'w-1' or o.get('morpheme_id') == 'a1']
    # Asked for, the card says what goes.
    analyse(w, SPLITS, replace_typed=True)
    assert 'a person made one in several pieces' in next(o['label'] for o in w.ops if o.get('word_id') == 'w-1')


def test_a_job_has_no_way_to_and_still_glosses_it():
    w = ws(in_job=True)
    out = analyse(w, SPLITS, replace_typed=True)
    assert out.startswith('Error') and w.ops == [], out
    out = analyse(w, [TYPED[0], {'form': 'sag', 'type': 'stem', 'fields': {'Morph Gloss': 'tell'}}, TYPED[2]])
    assert 'The type "stem" is not set' in out
    [op] = w.ops
    assert (op['kind'], op['token_id'], op['value']) == ('set_span', 'a2', 'tell')
    word = w.doc('d1').sentences[0].words[0]
    assert not job.job_owned(word, 'j-1') and job.peoples_analysis(word)


def test_a_machines_is_replaced():
    w = ws(metadata=MACHINE)
    assert not targets.kept_segmentation(w.doc('d1').sentences[0].words[0])
    assert 'Planned 1' in analyse(w, SPLITS)
    assert 'a person' not in label(w)


# --- one morpheme, many words, a discard --------------------------------------------

def test_a_respelling_keeps_the_number_of_pieces():
    w = ws(metadata=MACHINE)
    for form in ('get', 'ge_'):
        out = call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'form': form})
        assert out.startswith('Error') and 'one morpheme in 2 pieces' in out
    call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'form': 'ge_d'})
    assert w.ops[0]['form'] == 'ge_d'
    w = ws(w1=[])
    analyse(w, TYPED)
    assert call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'form': 'get'}).startswith('Error')


def test_a_discard_measures_what_stays():
    r = raw(w1=[('ge_t', [2], 'ERG'), ('sa', None, 'x'), ('g', None, 'y')])
    morph = r['text_layers'][0]['token_layers'][2]
    morph['tokens'][2]['metadata'].update(MACHINE)
    morph['span_layers'][0]['spans'][2]['metadata'] = dict(MACHINE)
    w = fake_ws(FakeClient(documents={'d1': r}))
    call_tool(w, 'discard_analysis', {'document': 'd1', 'refs': ['s1.w1']})
    patch = next(as_fragment(p) for t, p in written(w).patches('tokens') if t == 'a1')
    assert patch == {'pieceGaps': [1]}
    # A machine's circumfix reset to the bare word has none.
    w = ws(metadata=MACHINE)
    call_tool(w, 'discard_analysis', {'document': 'd1', 'refs': ['s1.w1']})
    patch = next(as_fragment(p) for t, p in written(w).patches('tokens') if t == 'a1')
    assert patch['form'] is None and patch['pieceGaps'] is None


def test_one_whole_piece_in_other_capitals_takes_the_words_own_spelling():
    w = ws(w1=[])
    analyse(w, morphs(('Gesagt', 'said')))
    assert planned(w)[0][0] == 'gesagt'
    # On a word that has a form the person's or the machine's stays compared.
    items(w, ['_', 'HAT has', '_'])
    assert [o['morphemes'][0]['form'] for o in w.ops if o['kind'] == 'set_analysis'] == ['gesagt', 'hat']


def test_the_searches_say_which_form_of_a_circumfix_they_find():
    assert 's1.w1 gesagt' in call_tool(ws(), 'search', {'pattern': 'ge_t', 'where': 'morpheme'})
    for name in ('search', 'concordance'):
        schema = next(t['function'] for t in TOOLS if t['function']['name'] == name)
        assert 'a circumfix as "ge_t"' in schema['parameters']['properties']['where']['description']
    assert 'metadata.form (a circumfix as "ge_t")' in ' '.join(call_tool(ws(), 'query_help', {}).split())


def test_a_change_of_spelling_reaches_a_circumfix_piece_by_piece():
    w = ws()
    call_tool(w, 'respell_all', {'pattern': 'ge', 'replacement': 'je'})
    forms = [o['form'] for o in w.ops if o['kind'] == 'set_morpheme_form'] or _rule_forms(w)
    assert forms == ['je_t']
    w = ws()
    call_tool(w, 'replace_in_field', {'field': 'morpheme form', 'pattern': 't$', 'replacement': 'd', 'regex': True})
    assert _rule_forms(w) == ['ge_d']
    w = ws()
    out = call_tool(w, 'replace_in_field', {'field': 'morpheme form', 'pattern': '^ge$|^ge_t$', 'replacement': '',
                                            'regex': True})
    assert 'one morpheme in 2 pieces' in out and w.ops == []


def _rule_forms(w):
    """The forms a corpus-wide change of the plan finds to write."""
    w.client.calls.clear()
    execute_plan(w.client, w.ops, source=SOURCE, label='l', project=w.project)
    return [f for f in (as_fragment(p).get('form') for _t, p in w.client.patches('tokens')) if f]


def test_the_integrity_check_reads_the_word_as_it_is_said():
    out = call_tool(ws(), 'check_integrity', {'document': 'd1'})
    assert '0 words whose morpheme forms do not add up' in out, out


def test_a_new_entry_of_a_circumfix_is_typed_so():
    w = ws(w1=[])
    call_tool(w, 'analyze_sentence', {'document': 'd1', 'new_entries': True, 'sentences': [
        {'ref': 's1', 'words': ['ge_-sag-_t ERG-say-ERG', '_', '_']}]})
    made = {o['form']: o['metadata'].get('morphType') for o in w.ops if o['kind'] == 'create_entry'}
    assert made == {'ge_t': 'circumfix', 'sag': None}
    links = [o for o in w.ops if o['kind'] == 'link']
    assert [(o['morpheme_index'], o['morpheme_form']) for o in links] == [(1, 'ge_t'), (2, 'sag')]


def test_a_card_tells_one_morpheme_in_pieces_from_separate_ones_said_alike():
    w = ws(metadata=MACHINE)
    analyse(w, SPLITS)
    assert 'ge_-sag-_t → ge-sag-t' in label(w)
    w = ws(w1=[('ge', None, 'ERG'), ('sag', None, 'say'), ('t', None, 'ERG')], metadata=MACHINE)
    analyse(w, TYPED)
    assert 'ge-sag-t → ge_-sag-_t' in label(w)
