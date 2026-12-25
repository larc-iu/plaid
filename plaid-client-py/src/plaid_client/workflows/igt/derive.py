"""Read a raw document into the shape an analysis service works on, and
classify words under the provenance write contract.

``derive`` mirrors the IGT app's ``derive.js`` for the pieces a service
needs (sentences > words > morphemes, with every span and link attached,
and the virtual morpheme of a word nobody has segmented),
``word_state`` mirrors its ``isUnanalyzedWord`` + provenance voting, and
the ignored-token rule is :mod:`.ignored`.
"""

import math
import unicodedata
from typing import Callable, Dict, List, Optional, Sequence, Tuple

from plaid_client.provenance import prov_state, MACHINE
from plaid_client.roles import read_ignored_tokens
from plaid_client.services import Refusal
from plaid_client.workflows.messages import setup_incomplete

from .config import orthography_key, read_scope
from .ignored import is_token_ignored
from .pieces import layout_pieces, piece_gaps_of, spelled_piece
from .senses import entry_morph_types, morpheme_morph_type


# --- the virtual morpheme (mirrors plaid-igt domain/virtualMorpheme.js) --------

VIRTUAL_PREFIX = 'virtual:'


def precedence(morpheme) -> float:
    """A morpheme's place in its word's chain, a sort key: its stored
    precedence, and after every stored one when it stores none, as core
    orders tokens (begin, precedence nulls last, end, id) and plaid-igt reads
    a chain (derive.js). A stored 0 stays 0 and sorts first."""
    p = morpheme.get('precedence')
    return math.inf if p is None else p


def virtual_morpheme(word_token):
    """The morpheme of a word nobody has segmented. It is not stored: it is
    the word, with the word's extent, no form of its own and no annotation,
    and its id names the word. The first write makes it a real token
    (:func:`plaid_client.workflows.igt.write.write_analyses`)."""
    return {'id': VIRTUAL_PREFIX + word_token['id'], 'virtual': True,
            'text': word_token.get('text'), 'begin': word_token['begin'], 'end': word_token['end'],
            'precedence': 1, 'metadata': {}}


# --- document walking ----------------------------------------------------------

def _find_layer(text_layers, token_layer_id):
    for tl in text_layers:
        for tk in tl.get('token_layers', []):
            if tk['id'] == token_layer_id:
                return tl, tk
    return None, None


def _span_layer(token_layer, name, scope=None):
    for sl in token_layer.get('span_layers', []):
        if sl['name'] != name:
            continue
        s = read_scope(sl.get('config'))
        if scope is None or s is None or s == scope:
            return sl
    return None


def field_layer_id(doc, token_layer_id, name, scope=None):
    """The id of the annotation field called ``name`` on a token layer, or
    None. For a service that reads a field only as context and carries on
    without it, so it can say the field was not there rather than go quiet."""
    _, layer = _find_layer(doc.get('text_layers', []), token_layer_id)
    found = _span_layer(layer, name, scope) if layer and name else None
    return found['id'] if found else None


def _links_by_token(token_layer):
    out = {}
    for v in token_layer.get('vocabs') or []:
        for link in v.get('vocab_links') or []:
            for tid in link.get('tokens') or []:
                out.setdefault(tid, []).append(link)
    return out


def _spans_by_token(token_layer):
    """token id -> [(span layer id, span)] over EVERY span layer of the token layer."""
    out = {}
    for sl in token_layer.get('span_layers', []):
        for sp in sl.get('spans', []):
            for tid in sp.get('tokens') or []:
                out.setdefault(tid, []).append((sl['id'], sp))
    return out


class NoGlossField(Refusal):
    """The gloss field a request names is not a morpheme-scope field of the
    document. A Refusal, so it reaches the requester as written; its own
    class, so a service that reads glosses only as context can go on without
    them by catching it, never by reading the message."""


def derive(doc, word_layer_id, morpheme_layer_id, sentence_layer_id, *,
           gloss_field, translation_field=None, orthography=''):
    """-> (sentences, gloss_layer_id). Each sentence: {id, translation,
    translation_span (the span of the sentence-scope ``translation_field``,
    or None), words:[{token, surface, text, morphs:[token], spans:[...], links:[...],
    morph_spans:{mid:[...]}, morph_links:{mid:[...]}}]}. A word nobody has
    segmented has one morpheme, its virtual one (:func:`virtual_morpheme`).

    ``text`` is the word as the proposer should see it: the baseline surface,
    or the named word orthography when ``orthography`` is given (the
    translation service offers that). An analyzer sends ``surface``, never an
    orthography: the morphemes it writes are in the baseline. Ignored
    tokens (punctuation) are left out. Raises ValueError with a user-facing
    message when a layer or the gloss field is missing (:class:`NoGlossField`
    for the gloss field); ``gloss_field=None``
    asks for no gloss layer (the second item is then None)."""
    tl, word_layer = _find_layer(doc['text_layers'], word_layer_id)
    if not word_layer:
        raise setup_incomplete(f'word token layer {word_layer_id} not found in document')
    _, morph_layer = _find_layer(doc['text_layers'], morpheme_layer_id)
    if not morph_layer:
        raise setup_incomplete(f'morpheme token layer {morpheme_layer_id} not found in document')
    _, sent_layer = _find_layer(doc['text_layers'], sentence_layer_id)
    if not sent_layer:
        raise setup_incomplete(f'sentence token layer {sentence_layer_id} not found in document')
    gloss_layer = _span_layer(morph_layer, gloss_field, 'Morpheme') if gloss_field else None
    if gloss_field and not gloss_layer:
        raise NoGlossField(f'No morpheme-scope field named "{gloss_field}". Set the Gloss field parameter '
                         f'to one of: {", ".join(sl["name"] for sl in morph_layer.get("span_layers", [])) or "(none)"}')
    trans_layer = _span_layer(sent_layer, translation_field, 'Sentence') if translation_field else None
    translations = {}
    if trans_layer:
        for sp in trans_layer.get('spans', []):
            for tid in sp.get('tokens') or []:
                translations[tid] = sp

    body = (tl.get('text') or {}).get('body') or ''
    text_id = (tl.get('text') or {}).get('id')
    chars = list(body)
    ignored_cfg = read_ignored_tokens(word_layer.get('config'))
    orth_key = orthography_key(orthography) if orthography else None

    word_spans = _spans_by_token(word_layer)
    word_links = _links_by_token(word_layer)
    morph_spans = _spans_by_token(morph_layer)
    morph_links = _links_by_token(morph_layer)
    morphs_by_extent: Dict[Tuple[int, int], List[dict]] = {}
    for m in morph_layer.get('tokens', []):
        morphs_by_extent.setdefault((m['begin'], m['end']), []).append(m)
    for ms in morphs_by_extent.values():
        ms.sort(key=lambda m: (precedence(m), str(m.get('id') or '')))

    words = sorted(word_layer.get('tokens', []), key=lambda t: t['begin'])
    sentences = []
    wi = 0
    for s in sorted(sent_layer.get('tokens', []), key=lambda t: t['begin']):
        while wi < len(words) and words[wi]['begin'] < s['begin']:
            wi += 1
        ws = []
        k = wi
        while k < len(words) and words[k]['begin'] < s['end']:
            w = words[k]
            k += 1
            if w['end'] > s['end']:
                continue
            surface = ''.join(chars[w['begin']:w['end']])
            if is_token_ignored(surface, ignored_cfg):
                continue
            text = surface
            if orth_key:
                text = (w.get('metadata') or {}).get(orth_key) or surface
            ms = morphs_by_extent.get((w['begin'], w['end'])) or [virtual_morpheme(w)]
            ws.append({
                'token': w, 'text_id': text_id, 'surface': surface, 'text': text, 'morphs': ms,
                'spans': word_spans.get(w['id'], []), 'links': word_links.get(w['id'], []),
                'morph_spans': {m['id']: morph_spans.get(m['id'], []) for m in ms},
                'morph_links': {m['id']: morph_links.get(m['id'], []) for m in ms},
            })
        span = translations.get(s['id'])
        sentences.append({'id': s['id'], 'translation': (span or {}).get('value') or '',
                          'translation_span': span, 'words': ws})
    return sentences, (gloss_layer['id'] if gloss_layer else None)


# --- reading a derived morpheme ----------------------------------------------

def entry_types_of(vocabularies) -> Dict[str, str]:
    """The morph type each entry goes by, its own or its headword's, by entry
    id, for the entries that go by one, over every item of each vocabulary
    (as ``client.vocab_layers.get(id, include_items=True)`` returns it). Built
    from all the items, never a filtered list: a morpheme may be linked to a
    headword a prompt leaves out."""
    out: Dict[str, str] = {}
    for vocab in vocabularies or []:
        out.update(entry_morph_types([it for it in (vocab or {}).get('items') or [] if it.get('id')]))
    return out


def project_entry_types(client, project) -> Dict[str, str]:
    """:func:`entry_types_of` every vocabulary linked to ``project``, one read
    each."""
    return entry_types_of(client.vocab_layers.get(v['id'], include_items=True)
                          for v in project.get('vocabs') or [])


def linked_entry_type(w, m, entry_types) -> Optional[str]:
    """The type of the first entry morpheme ``m`` of derived word ``w`` is
    linked to that goes by one, or None."""
    for link in (w.get('morph_links') or {}).get(m['id'], []):
        v = link.get('vocab_item')
        t = (entry_types or {}).get(v.get('id') if isinstance(v, dict) else v)
        if t:
            return t
    return None


def morph_type(w, m, entry_types=None) -> Optional[str]:
    """The morph type morpheme ``m`` of derived word ``w`` goes by: the type
    of an entry it is linked to that goes by one (``entry_types`` is
    :func:`project_entry_types`), else its own. A linked morpheme stores no
    copy of its entry's type."""
    return morpheme_morph_type(m.get('metadata'), linked_entry_type(w, m, entry_types))


def gloss_of(w, m, layer_id):
    """The first span with a value on annotation field ``layer_id`` over
    morpheme ``m`` of derived word ``w``, or None."""
    for sl, sp in (w.get('morph_spans') or {}).get(m['id'], []):
        if sl == layer_id and sp.get('value'):
            return sp
    return None


def pieces_said(w) -> List[dict]:
    """Derived word ``w`` in the order it is said, one entry a piece
    (:func:`~.pieces.layout_pieces`), each with its morpheme under ``m`` and
    under ``spelled`` the piece as a model reads it (``ge_``, ``sag``, ``_t``).
    A word with no morpheme in several pieces is its morphemes in order. A
    morpheme that stores no form, or an emptied one, is the word."""
    said = layout_pieces([{'form': (m.get('metadata') or {}).get('form') or w['surface'],
                           'gaps': piece_gaps_of(m.get('metadata'))} for m in w['morphs']])
    return [{**p, 'm': w['morphs'][p['morpheme']], 'spelled': spelled_piece(p)} for p in said]


def in_pieces(w) -> bool:
    """Whether derived word ``w`` holds a morpheme in several pieces."""
    return any(piece_gaps_of(m.get('metadata')) for m in w['morphs'])


# --- the write contract, per word ----------------------------------------------

#: The producer of an analysis copied from the project's precedent (plaid-igt
#: analysisMemory.js ANALYSIS_COPY_SOURCE): a person's analysis of the same
#: form elsewhere in the project.
ANALYSIS_COPY_SOURCE = 'rule:analysis-precedent'


def persons_form(metadata) -> Optional[str]:
    """The form a person gave a morpheme, or None: one it stores whose
    provenance is no unverified machine's. No machine splits or respells it
    (Luke's ruling, 2026-12-23). An untouched word's morpheme stores none.
    plaid-igt's ``personsForm`` (analysisMemory.js)
    is the same rule, and ``tests/persons_form_cases.json`` holds both to it."""
    form = (metadata or {}).get('form')
    return form if form and prov_state(metadata) != MACHINE else None


def typed_whole(w) -> Optional[str]:
    """The form a person gave derived word ``w`` as its one morpheme, or None.
    :func:`word_state` does not tell: such a form, equal to the word, does not
    vote there, so the word reads 'unanalyzed', or 'machine' once a machine
    has glossed it."""
    stored = [m for m in w['morphs'] if not m.get('virtual')]
    return persons_form(stored[0].get('metadata')) if len(stored) == 1 else None


def lower_form(form) -> str:
    """A form in small letters, as plaid-igt's ``lowerForm`` (lowerForm.js)
    writes it: a dotted capital I becomes a plain i."""
    return unicodedata.normalize('NFC', form or '').replace('\u0130', 'i').lower()


#: One rule for every language, since a word does not say which it is in: a
#: capital I is the capital of i and of the dotless ı, and capital SS of ss and
#: of ß. Small letters never stand for one another: "kir" is not "kır", and
#: "Masse" is not "Maße". plaid-igt's ``READINGS`` (lowerForm.js) is the same
#: rule, and ``tests/letter_case_cases.json`` holds both to it.
_READINGS = (('', ''), ('I', 'ı'), ('SS', 'ß'))


def small_letterings(form) -> Dict[str, Callable[[Optional[str]], str]]:
    """The spellings in small letters ``form`` can stand for, each with the
    function that writes a piece of the form the same way."""
    def writer(old, new):
        def write(f):
            composed = unicodedata.normalize('NFC', f or '')
            return lower_form(composed.replace(old, new) if old else composed)
        return write
    out: Dict[str, Callable[[Optional[str]], str]] = {}
    for old, new in _READINGS:
        write = writer(old, new)
        out.setdefault(write(form), write)
    return out


def same_but_for_case(a, b) -> bool:
    """Whether two forms are spelled the same, letter case aside. plaid-igt's
    ``sameButForCase`` (lowerForm.js)."""
    return not small_letterings(a).keys().isdisjoint(small_letterings(b))


def fits_typed(own: Optional[str], segments: Sequence[str]) -> bool:
    """Whether a machine's analysis in ``segments`` may be written on a word
    whose whole form a person gave as ``own`` (None for any other word): in one
    piece, spelled the same, letter case aside. plaid-igt's ``analysisFor``."""
    return not own or (len(segments) == 1 and same_but_for_case(segments[0], own))


def word_state(w):
    """'unanalyzed' | 'machine' | 'precedent' | 'protected'.

    Only what a write replaces votes: every non-default morpheme and every
    span and link on a morpheme, each with its provenance state. Word-scope
    spans and links (a word gloss, a word POS, a word's lexicon link) are
    left as they are by :func:`write_analyses`, so they protect nothing. A
    word is 'machine' only when every vote is machine-unverified,
    'protected' as soon as one piece is human-made, contributed or
    verified. An all-machine word with any piece copied from precedent
    (:data:`ANALYSIS_COPY_SOURCE`) is 'precedent': Auto-analyze copies
    precedent before it asks a model, so the model only sees what precedent
    cannot answer, and a model run leaves such a word alone unless told to
    overwrite."""
    ms = w['morphs']
    votes = []
    copied = False
    for m in ms:
        meta = m.get('metadata') or {}
        form = meta.get('form')
        nondefault = (len(ms) > 1 or meta.get('morphType') is not None
                      or (form not in (None, '') and form != w['surface']))
        pieces = ([meta] if nondefault else []) \
            + [sp.get('metadata') for _, sp in w['morph_spans'].get(m['id'], [])] \
            + [link.get('metadata') for link in w['morph_links'].get(m['id'], [])]
        for piece in pieces:
            votes.append(prov_state(piece))
            copied = copied or (piece or {}).get('provSource') == ANALYSIS_COPY_SOURCE
    if not votes:
        return 'unanalyzed'
    if not all(v == MACHINE for v in votes):
        return 'protected'
    return 'precedent' if copied else 'machine'


def select_targets(sentences, overwrite=False):
    """Which words may be written: unanalyzed and entirely machine-unverified
    ones always, protected ones and ones copied from precedent only with
    ``overwrite``. Stamps each word's ``state``
    and returns ``(targets, skipped)`` where targets is ``[(sentence, [word
    indices])]`` over sentences with at least one target and skipped counts
    ``{'protected', 'precedent'}``."""
    skipped = {'protected': 0, 'precedent': 0}
    targets = []
    for s in sentences:
        idxs = []
        for i, w in enumerate(s['words']):
            st = word_state(w)
            w['state'] = st
            if st in skipped and not overwrite:
                skipped[st] += 1
            else:
                idxs.append(i)
        if idxs:
            targets.append((s, idxs))
    return targets, skipped
