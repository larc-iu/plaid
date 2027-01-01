"""The interleaved interlinear exchange format and its alignment back onto
the input words.

A proposer emits one line per sentence of whitespace-separated words, each
word ``GLOSS(seg)-GLOSS(seg)…`` with ``-`` or ``=`` boundaries (PolyGloss's
native output; anything else can be asked to produce it). Models drop,
merge and invent words, so the output is aligned to the input words by
surface similarity rather than trusted positionally, and a word whose
morphemes could not be parsed degrades to one morpheme carrying the joined
gloss rather than being lost.
"""

import difflib
import re
import unicodedata
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .pieces import joined_pieces, layout_pieces

# A "-" or "=" between two morphemes. One inside a parenthesis is the word's
# own, as in ``email(e-mail)``.
BOUNDARY_RE = re.compile(r'[-=](?![^()]*\))')
MORPH_RE = re.compile(r'^(.*)\((.*)\)$')
ALIGN_THRESHOLD = 0.5  # min surface similarity for an output word to count


# --- clitic side of a "=" boundary (mirrors affixMarkers.cliticSideOfBoundary) ---

def clitic_side_of_boundary(left_idx, count):
    """'left' | 'right' | None: which side of the "=" after morpheme `left_idx`
    (0-based, in a word of `count` morphemes) is the clitic. By position only,
    as the grid types it (R47): the first piece a proclitic, the last an
    enclitic, a two-piece word's last an enclitic, an interior boundary
    neither."""
    if left_idx + 1 == count - 1:
        return 'right'
    return 'left' if left_idx == 0 else None


CLITIC_TYPE_BY_SIDE = {'left': 'proclitic', 'right': 'enclitic'}

#: The morpheme metadata key that records a type "=" set, holding that type
#: (plaid-igt's EQUALS_TYPE_KEY). The grid moves or clears a type only while
#: this names it.
EQUALS_TYPE_KEY = 'morphTypeFromEquals'

#: The key (True) on the morpheme after a typed "=" (plaid-igt's
#: EQUALS_BEFORE_KEY): the grid reads the word's "=" boundaries off it.
EQUALS_BEFORE_KEY = 'equalsBefore'


def _clitic_reader(pieces):
    """A reader of a word's "=" boundaries (plaid-igt's cliticReader): for the
    key on morpheme ``j``, ``(k, side, left)``, the morpheme the rule types,
    the side of the "=" it is on and the morpheme said before the "=" (-1 for
    one in several pieces), or None. Position is where a piece is SAID
    (:func:`~.pieces.layout_pieces`): in ge-sag=ni-t, ni is the last morpheme
    stored and does not end the word. A morpheme in several pieces is never
    the clitic."""
    said = layout_pieces(pieces)
    first = {p['morpheme']: at for at, p in enumerate(said) if p['piece'] == 0}

    def several(p):
        return p['gap_before'] or p['gap_after']

    def clitic(j):
        right = first[j]
        side = clitic_side_of_boundary(right - 1, len(said))
        p = said[right - 1 if side == 'left' else right] if side else None
        if p is None or several(p):
            return None
        before = said[right - 1]
        return p['morpheme'], side, -1 if several(before) else before['morpheme']
    return clitic


def _owned_by_proclitic(pieces, typed) -> bool:
    """Is a boundary's "=" the own one of a proclitic entry's morpheme, which
    makes no enclitic of the piece after it (plaid-igt's ownedByProclitic)?"""
    _, side, left = typed
    return side == 'right' and left >= 0 and pieces[left].get('entry_type') == 'proclitic'


def enclitic_after(pieces, k) -> int:
    """The piece a link of piece ``k`` to a proclitic entry takes the enclitic
    type off (plaid-igt's encliticAfter): the one right after it, where "="
    alone made it an enclitic. -1 when there is none. ``pieces`` as for
    :func:`reread_equals`."""
    clitic = _clitic_reader(pieces)
    for j in range(1, len(pieces)):
        typed = clitic(j) if pieces[j].get('equals_before') else None
        if typed and typed[1] == 'right' and typed[2] == k:
            return typed[0] if _typed_by_equals(pieces[typed[0]]) else -1
    return -1


def equals_of_clitic(pieces, k):
    """The pieces whose "=" key types piece ``k`` (plaid-igt's
    equalsOfClitic). ``pieces`` as for :func:`reread_equals`. Clearing a
    clitic's type takes these keys away."""
    clitic = _clitic_reader(pieces)
    return [j for j in range(1, len(pieces))
            if pieces[j].get('equals_before') and (clitic(j) or (None,))[0] == k]


def clitic_types(joiners, forms, gaps=None):
    """morphType per morpheme of a chain (None = untyped) from its '='
    boundaries. ``forms`` are the morphemes' forms and ``gaps`` their gap
    lists, None for a word with no morpheme in several pieces."""
    pieces = [{'form': f, 'gaps': g, 'equals_before': k > 0 and joiners[k - 1] == '='}
              for k, (f, g) in enumerate(zip(forms, gaps or [None] * len(forms)))]
    return [c[0] if c else None for c in reread_equals(pieces)]


def _type(t):
    return t if isinstance(t, str) and t != '' else None


def _typed_by_equals(p) -> bool:
    """Did "=" set the type piece ``p`` goes by (plaid-igt's typedByEquals)?"""
    own = _type(p.get('morph_type'))
    return _type(p.get('entry_type')) is None and own is not None and p.get('type_from_equals') == own


def _is_clitic(t):
    return isinstance(t, str) and 'clitic' in t.lower()


def reread_equals(pieces):
    """plaid-igt's rereadEquals: what the "=" rule writes on each piece of a
    word, from the typed "=" before each. ``pieces`` are dicts with
    ``morph_type``, ``type_from_equals``, ``equals_before`` and
    ``entry_type``, and in a word that holds a morpheme in several pieces
    ``form`` and ``gaps`` (:func:`~.pieces.piece_gaps_of`), since the rule
    goes by where each piece is said. Per piece None, or the ``(type, record)`` the rule writes
    (``(None, None)`` takes its own away). A piece that goes by a type the rule
    did not set, its entry's included, is left alone. A "=" right after a
    piece linked to a proclitic entry types nothing after it."""
    n = len(pieces)
    want: List[Optional[str]] = [None] * n
    clitic = _clitic_reader(pieces)
    for j in range(1, n):
        typed = clitic(j) if pieces[j].get('equals_before') else None
        if typed and not _owned_by_proclitic(pieces, typed):
            want[typed[0]] = CLITIC_TYPE_BY_SIDE[typed[1]]
    out = []
    for k, p in enumerate(pieces):
        own, entry = _type(p.get('morph_type')), _type(p.get('entry_type'))
        by_rule = _typed_by_equals(p)
        free = by_rule or (own is None and entry is None)
        out.append((want[k], want[k]) if free and (own if by_rule else None) != want[k] else None)
    return out


def choose_type(pieces, k, morph_type):
    """The grid's Type list on piece ``k`` of a word (plaid-igt's
    setMorphemeType), for any writer that edits a chain the way a person does
    there. ``pieces`` as for :func:`reread_equals`. Per piece, the keys that
    change (``morph_type``, ``type_from_equals``, ``equals_before``, None
    taking one away). A chosen type drops the rule's record. Clearing a
    clitic's type takes back the "=" that typed it, clearing any other keeps
    the "=", and the rule then reads the word again."""
    changes = [{} for _ in pieces]
    if morph_type:
        changes[k] = {'morph_type': morph_type, 'type_from_equals': None}
        return changes
    after = [dict(p) for p in pieces]
    if _is_clitic(pieces[k].get('morph_type')):
        for j in equals_of_clitic(pieces, k):
            after[j]['equals_before'] = False
            changes[j]['equals_before'] = None
    after[k].update(morph_type=None, type_from_equals=None)
    changes[k].update(morph_type=None, type_from_equals=None)
    for j, c in enumerate(reread_equals(after)):
        if c:
            changes[j].update(morph_type=c[0], type_from_equals=c[1])
    return changes


# --- output parsing + alignment ----------------------------------------------

class ParsedWord:
    """One whitespace-delimited word of the proposer's output."""

    def __init__(self, raw: str):
        self.raw = raw
        parts = BOUNDARY_RE.split(raw)
        self.joiners = BOUNDARY_RE.findall(raw)
        self.glosses: List[str] = []
        self.segments: List[str] = []
        self.malformed = False
        for p in parts:
            m = MORPH_RE.match(p)
            if m:
                self.glosses.append(m.group(1))
                self.segments.append(m.group(2))
            else:
                self.glosses.append(p)
                self.segments.append('')
                self.malformed = True
        if not all(self.segments):
            self.malformed = True

    @property
    def surface(self):
        return ''.join(self.segments)

    def merged_with(self, other: 'ParsedWord') -> 'ParsedWord':
        """The model split one input word in two: rejoin with a '-' boundary."""
        return ParsedWord(self.raw + '-' + other.raw)


def parse_interleaved(text: str) -> List[ParsedWord]:
    """One output line -> its words, composed (NFC) as the app stores text."""
    return [ParsedWord(w) for w in unicodedata.normalize('NFC', text or '').split()]


def _norm(s):
    return ''.join(c for c in (s or '').casefold() if unicodedata.category(c)[0] not in 'PSZ')


def similarity(a, b):
    a, b = _norm(a), _norm(b)
    if not a and not b:
        return 1.0
    return difflib.SequenceMatcher(None, a, b).ratio()


def align_words(surfaces: List[str], outputs: List[ParsedWord]) -> List[Optional[ParsedWord]]:
    """Map each input word to an output word (or None). Fast path: same count
    and every pair similar. Otherwise a monotonic alignment (dynamic
    programming over word pairs, cost = 1 - surface similarity) that allows
    dropping an input word, dropping an output word, and merging two output
    words into one input word. Pairs below ALIGN_THRESHOLD are left unaligned."""
    n, m = len(surfaces), len(outputs)
    if n == m and all(similarity(s, o.surface) >= ALIGN_THRESHOLD for s, o in zip(surfaces, outputs)):
        return list(outputs)
    GAP_IN = 0.6  # an input word the model dropped
    GAP_OUT = 0.5  # an output word with no input (hallucinated, or punctuation)
    MERGE_PENALTY = 0.1
    MERGE_MARGIN = 0.15  # merging must beat the better single match by this much
    INF = float('inf')
    cost = [[INF] * (m + 1) for _ in range(n + 1)]
    back: List[List[Optional[Tuple[int, int, str]]]] = [[None] * (m + 1) for _ in range(n + 1)]
    cost[0][0] = 0.0
    for i in range(n + 1):
        for j in range(m + 1):
            c = cost[i][j]
            if c == INF:
                continue
            if i < n and j < m:
                v = c + (1 - similarity(surfaces[i], outputs[j].surface))
                if v < cost[i + 1][j + 1]:
                    cost[i + 1][j + 1] = v
                    back[i + 1][j + 1] = (i, j, 'match')
            if i < n and j + 1 < m:
                merged = outputs[j].surface + outputs[j + 1].surface
                sm = similarity(surfaces[i], merged)
                single = max(similarity(surfaces[i], outputs[j].surface),
                             similarity(surfaces[i], outputs[j + 1].surface))
                if sm > single + MERGE_MARGIN:
                    v = c + (1 - sm) + MERGE_PENALTY
                    if v < cost[i + 1][j + 2]:
                        cost[i + 1][j + 2] = v
                        back[i + 1][j + 2] = (i, j, 'merge')
            if i < n and c + GAP_IN < cost[i + 1][j]:
                cost[i + 1][j] = c + GAP_IN
                back[i + 1][j] = (i, j, 'skip_in')
            if j < m and c + GAP_OUT < cost[i][j + 1]:
                cost[i][j + 1] = c + GAP_OUT
                back[i][j + 1] = (i, j, 'skip_out')
    result: List[Optional[ParsedWord]] = [None] * n
    i, j = n, m
    while (i, j) != (0, 0):
        pi, pj, kind = back[i][j]
        if kind == 'match':
            o = outputs[pj]
            result[pi] = o if similarity(surfaces[pi], o.surface) >= ALIGN_THRESHOLD else None
        elif kind == 'merge':
            o = outputs[pj].merged_with(outputs[pj + 1])
            result[pi] = o if similarity(surfaces[pi], o.surface) >= ALIGN_THRESHOLD else None
        i, j = pi, pj
    return result


def analysis_for(surface: str, out: ParsedWord, pieces: bool = False) -> Dict[str, Any]:
    """The analysis to write for one word. A malformed word degrades to a
    single morpheme carrying the joined gloss, so the model's gloss is still
    reviewable and a person can split by hand.

    ``pieces`` says that the model was told the spelling of a morpheme in
    several pieces (``PTCP(ge_)-say(sag)-PTCP(_t)``), so its answer is read by
    it (:func:`~.pieces.joined_pieces`): one morpheme with one gloss and
    ``gaps``. A model that was not told means nothing by a "_"."""
    if out.malformed or len(out.glosses) != len(out.segments):
        gloss = ''.join(g + (out.joiners[k] if k < len(out.joiners) else '') for k, g in enumerate(out.glosses))
        return {'segments': [surface], 'glosses': [gloss], 'types': [None], 'joiners': [],
                'degraded': True, 'surface_mismatch': False}
    a = joined_pieces(out.segments, out.glosses, out.joiners) if pieces else None
    a = a or {'segments': list(out.segments), 'glosses': list(out.glosses), 'gaps': None,
              'joiners': list(out.joiners)}
    return {
        'segments': a['segments'],
        'glosses': a['glosses'],
        'gaps': a['gaps'],
        'types': clitic_types(a['joiners'], a['segments'], a['gaps']),
        'types_from_equals': True,
        'joiners': a['joiners'],
        'degraded': False,
        'surface_mismatch': _norm(out.surface) != _norm(surface),
    }
