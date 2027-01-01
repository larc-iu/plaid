"""``plaid_client.workflows.igt.pieces`` against the cases plaid-convert's
``ui/domain/pieces.js`` is held to: every case of ``pieces.conformance.json``,
the ones chosen by hand and the generated ones, and the "=" rule by the order
pieces are said in (``interlinear.reread_equals``). The file's own ``note``
says what each section is, and its last section, written output, is the
exports'."""

import json
from pathlib import Path

import pytest

from plaid_client.workflows.igt import (gaps_after_insert, gaps_after_remove, gaps_of_display, join_typed_pieces,
                                        joined_pieces, layout_pieces, piece_gaps_of, pieces_of_form, separators_in,
                                        spelled_piece)
from plaid_client.workflows.igt.interlinear import EQUALS_BEFORE_KEY, EQUALS_TYPE_KEY, enclitic_after, reread_equals

FILE = Path(__file__).resolve().parents[2] / 'plaid-convert' / 'src' / 'ui' / 'domain' / 'pieces.conformance.json'
if not FILE.exists():
    pytest.skip('plaid-convert is not beside this package', allow_module_level=True)
CASES = json.loads(FILE.read_text(encoding='utf-8'))
GENERATED = CASES['generated']


def about(section):
    return pytest.mark.parametrize('case', CASES[section], ids=[c['about'] for c in CASES[section]])


def rows(morphemes):
    return [[p['morpheme'], p['piece'], p['text'], p['gap_before'], p['gap_after']]
            for p in layout_pieces(morphemes)]


def measured(pieces):
    return [(g['key'], g['gaps']) for g in gaps_of_display([p[0] for p in pieces])]


def stored(morphemes):
    return [(i, m['gaps'] or []) for i, m in enumerate(morphemes)]


def test_every_section_of_the_file_is_read_here():
    """A section added to the file is one this port must answer too. The
    exports have no Python twin."""
    assert set(CASES) == {'note', 'gapLists', 'layouts', 'inserts', 'removes', 'typed', 'equals',
                          'encliticAfter', 'joined', 'generated'}
    assert set(GENERATED) == {'layouts', 'unruly', 'inserts', 'removes'}


@about('gapLists')
def test_a_gap_list(case):
    assert piece_gaps_of(case['metadata']) == case['gaps']


def test_no_metadata_has_no_gap_list():
    assert piece_gaps_of(None) is None


@about('layouts')
def test_the_pieces_in_the_order_they_are_said(case):
    assert rows(case['morphemes']) == case['pieces']
    if case.get('display') is not False:
        assert measured(case['pieces']) == stored(case['morphemes'])


def test_every_generated_arrangement():
    assert len(GENERATED['layouts']) == 195 and len(GENERATED['unruly']) == 160
    for case in GENERATED['layouts']:
        assert rows(case['morphemes']) == case['pieces']
        assert measured(case['pieces']) == stored(case['morphemes'])
        # Written piece by piece for a model and read back, with each
        # morpheme's gloss under its pieces, the word is the same, unless one
        # of its forms holds a "_" of its own.
        said = layout_pieces(case['morphemes'])
        made = joined_pieces([spelled_piece(p) for p in said], [str(p['morpheme']) for p in said],
                             ['-'] * (len(said) - 1))
        if any(m['gaps'] for m in case['morphemes']):
            assert made['segments'] == [m['form'] for m in case['morphemes']]
            assert made['gaps'] == [m['gaps'] for m in case['morphemes']]
            assert made['glosses'] == [str(i) for i in range(len(case['morphemes']))]
        else:
            assert made is None
    for case in GENERATED['unruly']:
        assert rows(case['morphemes']) == case['pieces']


@about('inserts')
def test_a_morpheme_added(case):
    assert gaps_after_insert(case['morphemes'], case['at']) == {'index': case['index'], 'gaps': case['gaps']}


@about('removes')
def test_a_morpheme_gone(case):
    assert gaps_after_remove(case['morphemes'], case['index']) == case['gaps']


def test_every_generated_write():
    assert len(GENERATED['inserts']) == len(GENERATED['removes']) == 60
    for c in GENERATED['inserts']:
        assert gaps_after_insert(c['morphemes'], c['at']) == {'index': c['index'], 'gaps': c['gaps']}
    for c in GENERATED['removes']:
        assert gaps_after_remove(c['morphemes'], c['index']) == c['gaps']


@about('typed')
def test_the_typed_spelling(case):
    assert join_typed_pieces(case['forms'], case['typed']) == case['morphemes']


def chain(case):
    return [{'form': p['metadata'].get('form'), 'gaps': piece_gaps_of(p['metadata']),
             'morph_type': p['metadata'].get('morphType'),
             'type_from_equals': p['metadata'].get(EQUALS_TYPE_KEY),
             'equals_before': p['metadata'].get(EQUALS_BEFORE_KEY) is True, 'entry_type': p.get('entryType')}
            for p in case['pieces']]


@about('equals')
def test_the_equals_rule_goes_by_where_a_piece_is_said(case):
    assert [c and {'morphType': c[0], EQUALS_TYPE_KEY: c[1]} for c in reread_equals(chain(case))] == case['changes']


@about('encliticAfter')
def test_the_enclitic_a_proclitics_link_frees(case):
    pieces = chain(case)
    assert [enclitic_after(pieces, k) for k in range(len(pieces))] == case['after']


def test_a_form_is_cut_at_as_many_marks_as_it_has_gaps():
    assert pieces_of_form('ge_t', [1]) == ['ge', 't']
    assert pieces_of_form('ge_t', None) == ['ge_t']
    assert pieces_of_form(None, [1]) == ['']
    assert (separators_in('a_b_c'), separators_in(None)) == (2, 0)


def test_a_line_break_after_the_mark_is_no_open_piece():
    """JavaScript's "$" ends a string, and Python's also stands before a last
    line break."""
    assert join_typed_pieces(['ge_\n', 'sag', '_t']) is None
