"""What in a document is waiting for review, and what a review does to it.

Shared by the tools (which count and name it) and the plan (which finds it
again at approval): a whole-document confirm or discard is stored as a
SCOPE, the document and the fields, not as one op per span. A document with
1300 words and four columns is over five thousand spans, and a plan that
named each of them was too large for the conversation record to hold. The
scope is a rule (core/rules.py): it keeps a digest of what it found, and
approval refuses the whole plan when it finds anything else, so what is
found at approval is what the model counted.
"""

from typing import Dict, List, Optional, Tuple

from plaid_client.provenance import prov_state

from .project import Sentence, UdDoc, Word

FIELDS = ('lemma', 'upos', 'xpos', 'features')
# What the grid holds up for review: a parser writes the forms of a multi-word
# token's words too. They are reviewed here and written by set_words alone, so
# no write tool offers the column.
REVIEW_FIELDS = ('form',) + FIELDS + ('deprel',)
WAITING = ('machine', 'contributed')


def reviewable(w: Word, field: str) -> List[tuple]:
    """``[(span, state)]`` for the field's values waiting for review: at most
    one for most fields, one per pair for features."""
    out = []
    for sp in w.spans(field):
        state = prov_state(sp.metadata)
        if state in WAITING:
            out.append((sp, state))
    return out


def relation_waiting(w: Word) -> Optional[str]:
    """The provenance state of the word's head, when it is waiting for review."""
    if not w.relation_id:
        return None
    state = prov_state(w.relation_metadata)
    return state if state in WAITING else None


def vouched_arc_hangs_on(sentence: Sentence, w: Word) -> bool:
    """True when a relation nobody has to re-check anchors on this word's lemma
    span, either as the dependent's end or as the head's, in the tree or in
    the enhanced graph."""
    if w.vouched_extra:
        return True
    if w.relation_id and prov_state(w.relation_metadata) != 'machine':
        return True
    return any(o.relation_id and o.head == w.index
               and prov_state(o.relation_metadata) != 'machine'
               for o in sentence.words)


def confirm_targets(words: List[Tuple[Sentence, Word]], fields, project) -> Tuple[List[tuple], List[tuple]]:
    """``(targets, left)``. ``targets``: ``(sentence, word, field,
    span_id|None, relation_id|None, state)`` for every value among ``words``
    that a confirmation reaches, ``state`` its provenance state (machine or
    contributed). ``left``: ``(sentence, word, field, value)`` for a
    value waiting for review that the layer's closed list does not take. A
    machine value off the list is exempt from it only while unreviewed, so
    confirming it is refused, and with it the whole batch: it stays
    unreviewed, as the app's Accept leaves it."""
    out, left = [], []
    for sentence, w in words:
        for f in fields:
            if f == 'deprel':
                continue
            for sp, state in reviewable(w, f):
                if project.allows(f, sp.value):
                    out.append((sentence, w, f, sp.id, None, state))
                else:
                    left.append((sentence, w, f, sp.value))
        state = relation_waiting(w) if 'deprel' in fields else None
        if state:
            if project.allows('deprel', w.deprel):
                out.append((sentence, w, 'deprel', None, w.relation_id, state))
            else:
                left.append((sentence, w, 'deprel', w.deprel))
    return out, left


def left_phrase(left: List[tuple], limit: int = 5) -> str:
    """The values a confirmation leaves for being off a closed list, each
    with its column and word: ``VBD (xpos, s2.w3)``. '' when there are none."""
    if not left:
        return ''
    from .project import word_ref
    items = [f'{value} ({f}, {word_ref(s, w)})' for s, w, f, value in left]
    more = f', and {len(items) - limit} more' if len(items) > limit else ''
    return 'Not on the list, left unconfirmed: ' + ', '.join(items[:limit]) + more + '.'


def discard_targets(words: List[Tuple[Sentence, Word]], fields) -> Tuple[List[tuple], int]:
    """``(sentence, word, field, span|None, relation_id|None)`` for every
    unconfirmed MACHINE value among ``words``, and how many machine lemmas
    were spared because an arc somebody vouched for hangs on them."""
    out = []
    spared = 0
    for sentence, w in words:
        for f in fields:
            if f == 'deprel':
                continue
            for sp, state in reviewable(w, f):
                if state != 'machine':
                    continue
                if f == 'lemma' and sp.value is None:
                    continue  # a lemma already discarded: nothing left to throw away
                if f == 'lemma' and vouched_arc_hangs_on(sentence, w):
                    spared += 1
                    continue
                out.append((sentence, w, f, sp, None))
        if 'deprel' in fields and relation_waiting(w) == 'machine':
            out.append((sentence, w, 'deprel', None, w.relation_id))
    return out, spared


def drop_arcs(sentence: Sentence, w: Word, field: str, targets) -> Dict[str, List[str]]:
    """What a discard of ``w``'s ``field`` carries when it is a lemma whose
    every arc is a head this same discard (``targets``) deletes:
    ``{'drop_arcs': those arcs}``, and the plan then deletes the span as the
    grid's Discard predictions deletes it (ConlluDocument ``discardTokens``),
    taking them with it. ``{}`` when an arc on it stays or a row of the
    enhanced graph hangs on it: the span then keeps its place, valueless."""
    if field != 'lemma' or w.extra_edges or any(h == w.index for o in sentence.words for h, _ in o.extra_edges):
        return {}
    arcs = [w.relation_id] if w.relation_id else []
    arcs += [o.relation_id for o in sentence.words if o is not w and o.head == w.index and o.relation_id]
    going = {t[4] for t in targets if t[2] == 'deprel'}
    return {'drop_arcs': arcs} if set(arcs) <= going else {}


def per_field(targets) -> Dict[str, int]:
    counts: Dict[str, int] = {}
    for t in targets:
        counts[t[2]] = counts.get(t[2], 0) + 1
    return counts


def counts_phrase(counts: Dict[str, int]) -> str:
    return ', '.join(f'{f} {n}' for f, n in counts.items())


def all_words(doc: UdDoc) -> List[Tuple[Sentence, Word]]:
    return [(s, w) for s in doc.sentences for w in s.words]
