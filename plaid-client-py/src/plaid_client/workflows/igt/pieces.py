"""Morphemes in several pieces: a circumfix (German ge-sag-t), a root under a
pattern (katab), a stem around an infix. The Python side of plaid-convert's
``ui/domain/pieces.js``, held to the same cases, ``pieces.conformance.json``
beside that file, by ``tests/test_igt_pieces_mirror.py``.

One morpheme token stands for the whole of it. Its form holds every piece
with "_" between them ("ge_t"), and its metadata's ``pieceGaps`` one number a
gap: how many positions of the word lie between that piece and the next. Only
that list makes a form several pieces. A form with "_" and no list is an
ordinary form, whatever its type says.

A word's morphemes are stored in the order of their FIRST pieces
(``precedence``). A reader that writes a word in the order it is said lays it
out with :func:`layout_pieces`, and a writer that adds, takes or moves
anything takes every gap list of the word from :func:`gaps_of_display` or the
functions on it, so nobody else does gap arithmetic. A writer that replaces a
word's whole analysis writes the lists of the new one, and the old ones go
with the morphemes that held them.

A model reads and writes such a word piece by piece, in the typed spelling of
the grid: a piece has "_" on each side that faces a gap (``ge_``, ``sag``,
``_t``), and each piece carries its morpheme's gloss. :func:`spelled_pieces`
writes it and :func:`joined_pieces` reads it back.
"""

import re
from typing import Any, Dict, Hashable, List, Optional, Sequence

#: The key of a morpheme's gap list in its metadata.
PIECE_GAPS_KEY = 'pieceGaps'

#: What stands between two pieces in a form.
PIECE_SEPARATOR = '_'

Gaps = Optional[List[int]]


def piece_gaps_of(metadata) -> Gaps:
    """A morpheme's gap list, or None when it is in one piece. Anything but a
    list of non-negative integers with at least one in it is no list."""
    gaps = (metadata or {}).get(PIECE_GAPS_KEY)
    if not isinstance(gaps, list) or not gaps:
        return None
    # A bool is an int in Python and not in JSON. 1.0 is 1 in JavaScript.
    if not all(not isinstance(n, bool) and isinstance(n, (int, float)) and n == n // 1 and n >= 0 for n in gaps):
        return None
    return [int(n) for n in gaps]


def separators_in(form) -> int:
    """How many "_" a form holds."""
    return (form or '').count(PIECE_SEPARATOR)


def pieces_of_form(form, gaps: Gaps) -> List[str]:
    """The pieces of a form under its gap list, at least one. Where the list
    and the "_" disagree the shorter is read: with a list of one gap "a_b_c"
    is "a" and "b_c", and a second gap of "a_b" is not read."""
    return (form or '').split(PIECE_SEPARATOR, len(gaps)) if gaps else [form or '']


def layout_pieces(morphemes: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The pieces of a word in the order they are said. ``morphemes`` are the
    word's morphemes in stored order, each with ``form`` and ``gaps``
    (:func:`piece_gaps_of`). Each piece is ``{morpheme, piece, text,
    gap_before, gap_after}``: the morpheme's index, the piece's index in it,
    and whether that side of the piece faces one of the morpheme's own gaps
    (true also of a gap of 0).

    Each morpheme in turn puts its first piece in the first free position, and
    each later one its gap plus one after the piece before it, or in the first
    free position from there. A position nothing fills closes up."""
    at: Dict[int, Dict[str, Any]] = {}
    free = 0
    for i, m in enumerate(morphemes):
        gaps = m.get('gaps')
        texts = pieces_of_form(m.get('form'), gaps)
        while free in at:
            free += 1
        position = free
        for k, text in enumerate(texts):
            if k:
                position += gaps[k - 1] + 1
            while position in at:
                position += 1
            at[position] = {'morpheme': i, 'piece': k, 'text': text,
                            'gap_before': k > 0, 'gap_after': k < len(texts) - 1}
    return [at[p] for p in sorted(at)]


def gaps_of_display(keys: Sequence[Hashable]) -> List[Dict[str, Any]]:
    """The inverse of :func:`layout_pieces`: ``keys`` names the morpheme of
    each piece in the order they are said, and the answer is the morphemes in
    the order they are stored, each ``{key, gaps}``, ``gaps`` empty for one in
    one piece."""
    out: Dict[Hashable, Dict[str, Any]] = {}
    last: Dict[Hashable, int] = {}
    for position, key in enumerate(keys):
        if key in out:
            out[key]['gaps'].append(position - last[key] - 1)
        else:
            out[key] = {'key': key, 'gaps': []}
        last[key] = position
    return list(out.values())


def _remeasured(morphemes, keys) -> List[Gaps]:
    """Each morpheme's list as the display ``keys`` has it, None for one with
    no list. A number past the form's last "_" stays as it is."""
    measured = {g['key']: g['gaps'] for g in gaps_of_display(keys)}
    out: List[Gaps] = []
    for i, m in enumerate(morphemes):
        gaps = m.get('gaps')
        now = measured.get(i)
        out.append([*now, *gaps[len(now):]] if gaps and now is not None else None)
    return out


def _display_keys(morphemes) -> List[int]:
    return [p['morpheme'] for p in layout_pieces(morphemes)]


def gaps_after_insert(morphemes, at: int) -> Dict[str, Any]:
    """A new morpheme of one piece shown at position ``at`` of the word (0
    before everything, the number of pieces after everything): ``{index,
    gaps}``, its index among the stored morphemes and the gap list each of
    ``morphemes`` has then. Every list is measured anew."""
    new = -1
    keys = _display_keys(morphemes)
    keys.insert(at, new)
    return {'index': next(i for i, g in enumerate(gaps_of_display(keys)) if g['key'] == new),
            'gaps': _remeasured(morphemes, keys)}


def gaps_after_remove(morphemes, index: int) -> List[Gaps]:
    """The gap list each morpheme has once morpheme ``index`` is gone with all
    its pieces: None for that one and for one with none. A gap left empty is
    0."""
    return _remeasured(morphemes, [k for k in _display_keys(morphemes) if k != index])


_TYPED = re.compile(r'(_?)([^_]+)(_?)', re.DOTALL)


def join_typed_pieces(forms: Sequence[Optional[str]], typed: Optional[Sequence[int]] = None,
                      same: Optional[Sequence[Hashable]] = None) -> Optional[List[Dict[str, Any]]]:
    """The typed spelling of a morpheme in pieces, "ge_-sag-_t" cut at its
    joints: a form that ends in "_" is open, and a later one that begins with
    "_" closes the nearest open one. One that does both ("_t_") does both.

    ``forms`` are the word's forms in the order they are typed. Answers the
    morphemes they make, in stored order, each ``{form, gaps, at}`` (``gaps``
    None for one in one piece, ``at`` the indices in ``forms`` it is made of),
    or None when nothing closes. A "_" with no partner stays part of an
    ordinary form, and so does every "_" of a form that holds one inside it.

    With ``typed``, the indices just typed, only a closing piece among them
    makes a morpheme. With ``same``, one value a form (a model's gloss of each
    piece), a closing piece takes the nearest open one of its own value, and
    the nearest of all only when there is none: that is how an interleaved
    word (katab) reads back as it was written."""
    opened: List[Dict[str, Any]] = []
    closed: List[Dict[str, Any]] = []
    for i, form in enumerate(forms):
        m = _TYPED.fullmatch(form or '')
        if not m or not (m.group(1) or m.group(3)):
            continue
        if m.group(1):
            if not opened:
                continue
            k = next((k for k in reversed(range(len(opened)))
                      if same is not None and same[opened[k]['at'][-1]] == same[i]), len(opened) - 1)
            group = opened.pop(k)
        else:
            group = {'at': [], 'texts': []}
        group['at'].append(i)
        group['texts'].append(m.group(2))
        if m.group(3):
            opened.append(group)
        elif typed is None or i in typed:
            closed.append(group)
    if not closed:
        return None
    group_at = {i: n for n, group in enumerate(closed) for i in group['at']}
    out = []
    for g in gaps_of_display([('group', group_at[i]) if i in group_at else ('form', i) for i in range(len(forms))]):
        kind, n = g['key']
        out.append({'form': forms[n], 'gaps': None, 'at': [n]} if kind == 'form' else
                   {'form': PIECE_SEPARATOR.join(closed[n]['texts']), 'gaps': g['gaps'], 'at': closed[n]['at']})
    return out


# --- what a model reads and writes ----------------------------------------------

def spelled_piece(piece) -> str:
    """A piece of :func:`layout_pieces` in the typed spelling: "_" on each
    side that faces a gap. An ordinary morpheme is its form."""
    return ((PIECE_SEPARATOR if piece['gap_before'] else '') + piece['text']
            + (PIECE_SEPARATOR if piece['gap_after'] else ''))


def joined_pieces(forms: Sequence[str], glosses: Sequence[str], joiners: Sequence[str]) -> Optional[Dict[str, Any]]:
    """A word as a model wrote it piece by piece (:func:`spelled_piece`, each
    piece with a gloss, ``joiners`` between them), as the morphemes it is:
    ``{segments, glosses, gaps, joiners, at}`` in stored order, or None when no
    pieces close and it is an ordinary word.

    A morpheme has ONE gloss: its first piece's, or the first a later piece
    gives when that is empty. The rest are copies. ``joiners[k - 1]`` is what
    stands before the first piece of morpheme ``k``. A "=" before a later
    piece says nothing and is dropped, as the grid refuses one there."""
    made = join_typed_pieces(forms, same=glosses)
    if made is None:
        return None
    return {'segments': [m['form'] for m in made],
            'glosses': [next((glosses[i] for i in m['at'] if glosses[i]), '') for m in made],
            'gaps': [m['gaps'] for m in made],
            'joiners': [joiners[m['at'][0] - 1] for m in made[1:]],
            'at': [m['at'] for m in made]}


__all__ = ['PIECE_GAPS_KEY', 'PIECE_SEPARATOR', 'piece_gaps_of', 'separators_in', 'pieces_of_form',
           'layout_pieces', 'gaps_of_display', 'gaps_after_insert', 'gaps_after_remove', 'join_typed_pieces',
           'spelled_piece', 'joined_pieces']
