"""Which segments a transcription run replaces: the write contract for
segments.

A machine writer may replace machine-made material nobody has checked, and
leaves a person's, a contributor's and a checked one alone unless the run is
told to ``overwrite`` (the core manual, "Provenance"). For a transcription the
unit is the segment, and a segment is a stretch of the baseline that words,
morphemes, a sentence and everything on them hang on. So the rules, fixed and
dumb on purpose:

* "The same stretch" is overlap in time, read by the cross-talk rule
  (``may_overlap``): a heard segment over a segment already here, unless both
  carry speakers and they differ.
* A segment already here in the way of a heard one is replaced when it is
  machine-made and unchecked (``is_machine``), its text is exactly one
  sentence up to whitespace, and nothing a person made or checked hangs on
  that sentence or on the segment itself: no span, relation or lexicon link
  that is not machine-made and unchecked (one with no stamp is a person's),
  and no token with such a stamp or, unstamped, with content of its own
  beyond provenance (words and sentences are bare), on any layer. The time of
  a word counts by its own mark. Otherwise
  it is kept: a segment that shares its sentence, or whose sentence holds
  other text, was shaped by a person. With ``overwrite`` it is replaced all
  the same.
* A segment whose text cannot be taken out alone is kept whatever
  ``overwrite`` says (``tangled``): a token of another layer runs past it,
  or, with ``overwrite`` and no sentence of its own, a word would be cut in
  two or a sentence left holding nothing but spaces.
* One pass, no chain. A heard segment with a kept or tangled segment in its
  way is left out. Every other heard segment is written, and every segment
  in its way is replaced. A replaceable segment that only left-out heard
  segments are over stays. So beside a kept segment a stretch of speech may
  be left with no text (``gaps``): only machine text nobody checked is ever
  lost, never a person's.
* A heard segment with exactly the text, times and speaker of the one
  unchecked machine segment in its way leaves that segment as it is.
* A replaced segment goes with its sentence, and at an edge of the body with
  the whitespace beside it. The core takes its words, morphemes and what
  hangs on them with it. The heard segments that replace it, and any that
  share a replaced segment with them, go in time order where the first of
  those segments' text stood, with the whitespace that stood around it, so
  text between segments, a title line and line breaks stay where they are.
  Where that place would break time order (another speaker's text between
  the segments they replace), those heard segments are left out and the
  segments they would replace stay.
* A heard segment that replaces nothing goes after the segment before it in
  time, the new ones at replaced places among them, and past the rest of
  that segment's sentence when the rest is text of no segment (a note).

The deletes are planned on the document as read and applied, here, to a copy
of it, in the order they are sent: right to left, so each is placed in the
body the ones before it left. The writer then places the heard segments in
that copy and sends the deletes and the inserts in one batch.
"""

import copy
import unicodedata
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set, Tuple

from plaid_client.provenance import MACHINE, PROV_KEY, PROVENANCE_KEYS, is_machine, prov_state
from plaid_client.workflows.igt.word_breaks import is_js_space
from plaid_client.workflows.igt.word_times import TIMING_KEY

from .times import may_overlap

#: Times closer than this, in seconds, are the same time (the app's own
#: tolerance for a segment's times).
SAME_TIME_S = 0.0005


@dataclass
class Written:
    """What one transcription write did, in segments: ``added``, the heard
    segments written. ``replaced``, the segments already here that were
    deleted for them. ``kept``, those left alone because a person made or
    checked them or something on their text (only without ``overwrite``).
    ``tangled``, those left alone because their text could not be taken out
    alone. ``unchanged``, the heard segments that were already here as they
    are. ``skipped``, the heard segments left out because a segment that
    stays holds their time, or because their place would break time order.
    ``gaps``, the heard segments left out over machine text that went for
    another heard segment, where no written heard segment covers that time:
    stretches of speech beside a kept segment that now have no text."""
    added: int = 0
    replaced: int = 0
    kept: int = 0
    tangled: int = 0
    unchanged: int = 0
    skipped: int = 0
    gaps: int = 0


@dataclass
class Plan:
    """A write planned on a document: the heard segments to write, the
    segments to delete first and the stretches of the body their deletion
    takes (in the order sent, each placed in the body the ones before it
    left), and the text layer as those deletes leave it."""
    write: List[dict]
    deleted: List[dict]
    cuts: List[Tuple[int, int]]
    text_layer: dict
    counts: Written = field(default_factory=Written)
    places: List[Optional[Tuple[int, str, str]]] = field(default_factory=list)


def _has_text(s: str) -> bool:
    return any(not is_js_space(c) for c in s)


def _token_protects(metadata) -> bool:
    """Whether a token with ``metadata`` is a person's work a run must not
    delete: a stamp that is not machine-unchecked, or, with no stamp, content
    of its own beyond provenance. A bare token (a word or a sentence, which
    nobody stamps) is not. The time of a word (``word_times.py``) has a mark
    of its own, and is read as an annotation is."""
    metadata = dict(metadata or {})
    timing = metadata.pop(TIMING_KEY, None)
    if timing is not None and _annotation_protects(timing):
        return True
    if metadata.get(PROV_KEY) is not None:
        return prov_state(metadata) != MACHINE
    return any(k not in PROVENANCE_KEYS for k in metadata)


def _annotation_protects(metadata) -> bool:
    """Whether a span, relation or lexicon link with ``metadata`` is a
    person's work: anything but machine-made and unchecked (no stamp is a
    person's)."""
    return not is_machine(metadata)


class _Hanging:
    """What hangs on each token of a text layer: the spans on it, the
    relations on those spans, and the lexicon links on it, as read."""

    def __init__(self, text_layer: dict):
        self.spans: Dict[str, List[dict]] = {}
        self.relations: Dict[str, List[dict]] = {}
        self.links: Dict[str, List[dict]] = {}
        for tl in text_layer.get('token_layers') or []:
            for sl in tl.get('span_layers') or []:
                for sp in sl.get('spans') or []:
                    for tid in sp.get('tokens') or []:
                        self.spans.setdefault(tid, []).append(sp)
                for rl in sl.get('relation_layers') or []:
                    for r in rl.get('relations') or []:
                        for end in (r.get('source'), r.get('target')):
                            self.relations.setdefault(end, []).append(r)
            for v in tl.get('vocabs') or []:
                for link in v.get('vocab_links') or []:
                    for tid in link.get('tokens') or []:
                        self.links.setdefault(tid, []).append(link)

    def protects(self, token: dict) -> bool:
        return _token_protects(token.get('metadata')) or self.holds_work(token)

    def holds_work(self, token: dict) -> bool:
        """Whether a person's span, relation or link is on ``token`` (its
        own metadata aside)."""
        tid = token.get('id')
        for sp in self.spans.get(tid, ()):
            if _annotation_protects(sp.get('metadata')):
                return True
            if any(_annotation_protects(r.get('metadata')) for r in self.relations.get(sp.get('id'), ())):
                return True
        return any(_annotation_protects(link.get('metadata')) for link in self.links.get(tid, ()))


class _Text:
    """A text layer's body and its tokens, layer by layer, as a run of
    deletes leaves them (a working copy, never sent)."""

    def __init__(self, body: str, text_layer: dict):
        self.body = body
        self.layers = [(tl.get('id'), [dict(t) for t in tl.get('tokens') or []])
                       for tl in text_layer.get('token_layers') or []]

    def find(self, token_id: str) -> Optional[dict]:
        for _, tokens in self.layers:
            for t in tokens:
                if t.get('id') == token_id:
                    return t
        return None

    def sentence_cut(self, segment: dict, sentence_layer_id: Optional[str]) -> Optional[Tuple[int, int]]:
        """The sentence ``segment``'s text is, whole, when it is exactly one
        sentence up to whitespace, else None."""
        tokens = dict(self.layers).get(sentence_layer_id) if sentence_layer_id else None
        a, z = segment['begin'], segment['end']
        for t in tokens or ():
            if t['begin'] <= a and z <= t['end']:
                if _has_text(self.body[t['begin']:a] + self.body[z:t['end']]):
                    return None
                x, y = t['begin'], t['end']
                # At an edge of the body the whitespace beside it goes too,
                # so the body never starts or ends in whitespace it did not.
                if x == 0:
                    while y < len(self.body) and is_js_space(self.body[y]):
                        y += 1
                if y == len(self.body):
                    while x > 0 and is_js_space(self.body[x - 1]):
                        x -= 1
                return (x, y)
        return None

    def stretches(self, segment: dict) -> List[Tuple[int, int]]:
        """The stretches deleting ``segment`` with its text may take, in the
        order tried: its text with the whitespace before it, then with the
        whitespace after it. Where text stands on one side only, the
        whitespace on both sides goes. Where none does, the whole body."""
        body, a, z = self.body, segment['begin'], segment['end']
        before, after = _has_text(body[:a]), _has_text(body[z:])
        x = a
        while x > 0 and is_js_space(body[x - 1]):
            x -= 1
        y = z
        while y < len(body) and is_js_space(body[y]):
            y += 1
        if before and after:
            return [(x, z), (a, y)]
        if before:
            return [(x, len(body))]
        if after:
            return [(0, y)]
        return [(0, len(body))]

    def touched(self, segment: dict, cut: Tuple[int, int], sentence_layer_id: Optional[str]):
        """The tokens deleting ``cut`` deletes or shortens (``segment``
        aside), or None when it would cut a token other than a sentence in
        two, or leave a sentence holding only whitespace."""
        x, y = cut
        out = []
        for layer_id, tokens in self.layers:
            for t in tokens:
                if t.get('id') == segment.get('id'):
                    continue
                b, e = t['begin'], t['end']
                if b == e:
                    if x < b < y:
                        out.append(t)
                    continue
                if e <= x or b >= y:
                    continue
                if x <= b and e <= y:
                    out.append(t)
                    continue
                if layer_id != sentence_layer_id:
                    return None
                left = self.body[b:x] if b < x else ''
                right = self.body[y:e] if e > y else ''
                if not _has_text(left + right):
                    return None
                # A sentence that loses only whitespace keeps its text.
                if _has_text(self.body[max(b, x):min(e, y)]):
                    out.append(t)
        return out

    def delete(self, cut: Tuple[int, int]) -> None:
        """Delete ``cut`` from the body, moving, shortening and dropping the
        tokens as the core does for a delete sent as an op
        (``plaid.algos.text.ops/token-edit``)."""
        index, value = cut[0], cut[1] - cut[0]
        ei = index + value
        self.body = self.body[:index] + self.body[ei:]
        for i, (layer_id, tokens) in enumerate(self.layers):
            kept = []
            for t in tokens:
                b, e = t['begin'], t['end']
                if b == e:
                    if e <= index:
                        kept.append(t)
                    elif not index < b < ei:
                        kept.append({**t, 'begin': b - value, 'end': e - value})
                    continue
                if index <= b and e <= ei:
                    continue
                if e <= index:
                    kept.append(t)
                elif ei <= b:
                    kept.append({**t, 'begin': b - value, 'end': e - value})
                elif b < index:
                    kept.append({**t, 'end': index if e <= ei else e - value})
                else:
                    kept.append({**t, 'begin': index, 'end': e - value})
            self.layers[i] = (layer_id, kept)

    def as_text_layer(self, text_layer: dict) -> dict:
        """``text_layer`` with this body and these tokens."""
        out = copy.deepcopy(text_layer)
        if out.get('text') is not None:
            out['text'] = {**out['text'], 'body': self.body}
        by_id = dict(self.layers)
        for tl in out.get('token_layers') or []:
            if tl.get('id') in by_id:
                tl['tokens'] = by_id[tl['id']]
        return out


def _same(heard: dict, segment: dict, body: str) -> bool:
    """Whether ``heard`` is ``segment`` as it stands: the same text, times
    and speaker."""
    meta = segment.get('metadata') or {}
    text = unicodedata.normalize('NFC', heard['text']).strip()
    return (text == body[segment['begin']:segment['end']]
            and abs(heard['start'] - (meta.get('timeBegin') or 0)) < SAME_TIME_S
            and abs(heard['end'] - (meta.get('timeEnd') or 0)) < SAME_TIME_S
            and ((heard.get('metadata') or {}).get('speaker') or '').strip()
            == (meta.get('speaker') or '').strip())


def _time(segment: dict) -> float:
    return (segment.get('metadata') or {}).get('timeBegin', 0)


def _uncovered(heard: dict, segment: dict, written: List[dict]) -> bool:
    """Whether some of the time ``heard`` and the deleted ``segment`` share
    is under no ``written`` heard segment: a stretch with no text now."""
    meta = segment.get('metadata') or {}
    at, end = max(heard['start'], meta.get('timeBegin', 0)), min(heard['end'], meta.get('timeEnd', 0))
    for w in sorted(written, key=lambda w: w['start']):
        if w['start'] <= at < w['end']:
            at = w['end']
    return at < end


def _in_way(heard: dict, segment: dict) -> bool:
    meta = segment.get('metadata') or {}
    if heard['end'] <= meta.get('timeBegin', 0) or heard['start'] >= meta.get('timeEnd', 0):
        return False
    return not may_overlap((heard.get('metadata') or {}).get('speaker'), meta.get('speaker'))


def plan_replacements(transcriptions: List[dict], segments: List[dict], text_layer: dict, body: str,
                      *, sentence_layer_id: Optional[str], overwrite: bool = False) -> Plan:
    """Plan a write of ``transcriptions`` (``{text, start, end, metadata}``)
    over a document holding ``segments`` (its alignment tokens) on
    ``text_layer`` with ``body``: which heard segments are written and where,
    which segments already here are deleted for them and how, and what is
    left alone (the module's rules)."""
    hanging = _Hanging(text_layer)
    ways = [[s for s in segments if _in_way(t, s)] for t in transcriptions]

    def cut_of(segment, text):
        """``(state, cut, touched)`` for one segment alone on ``text``."""
        found = text.sentence_cut(segment, sentence_layer_id)
        if found is None and not overwrite:
            # Not exactly one sentence: a person shaped the sentences.
            return 'kept', None, None
        tries = [found] if found is not None else text.stretches(segment)
        for cut in tries:
            touched = text.touched(segment, cut, sentence_layer_id)
            if touched is not None:
                break
        else:
            return 'tangled', None, None
        if not overwrite and (not is_machine(segment.get('metadata')) or hanging.holds_work(segment)
                              or any(hanging.protects(t) for t in touched)):
            return 'kept', None, None
        return 'replace', cut, touched

    original = _Text(body, text_layer)
    states = {}
    for way in ways:
        for s in way:
            if s['id'] not in states:
                states[s['id']] = cut_of(s, original)[0]
    unchanged_ids = {i for i, (t, way) in enumerate(zip(transcriptions, ways))
                     if len(way) == 1 and states[way[0]['id']] == 'replace' and _same(t, way[0], body)}
    # Heard segments left out because their place would break time order.
    # A document whose segments are out of time order already is refused by
    # the writer as before.
    misplaced: Set[int] = set()
    by_text = [_time(t) for t in sorted(segments, key=lambda t: t['begin'])]
    in_order = all(x <= y for x, y in zip(by_text, by_text[1:]))
    while True:
        # One pass: a heard segment over a segment that is not replaced is
        # left out, every other is written, and every segment in the way of
        # a written one goes. A segment only left-out heard segments are
        # over stays.
        out: Set[int] = misplaced | {i for i, way in enumerate(ways)
                                     if i not in unchanged_ids and any(states[s['id']] != 'replace' for s in way)}
        written = [i for i in range(len(transcriptions)) if i not in out and i not in unchanged_ids]
        deleting = {s['id']: s for i in written for s in ways[i]}
        # A heard segment found as it stands is written after all when its
        # segment goes for another heard one.
        written += [i for i in unchanged_ids if ways[i][0]['id'] in deleting]
        still = [i for i in unchanged_ids if ways[i][0]['id'] not in deleting]
        # The deletes, right to left, each on the body the ones before it
        # left. One that cannot go there as planned stays, and the plan is
        # made again.
        text = _Text(body, text_layer)
        cuts, starts, again = [], {}, False
        for s in sorted(deleting.values(), key=lambda s: s['begin'], reverse=True):
            now = text.find(s['id'])
            state, cut, _ = cut_of(now, text) if now is not None else ('tangled', None, None)
            if state != 'replace':
                states[s['id']] = state
                again = True
                break
            cuts.append(cut)
            starts[s['id']] = (len(cuts) - 1, text.body[cut[0]:now['begin']], text.body[now['end']:cut[1]])
            text.delete(cut)
        if again:
            continue

        # Where each written heard segment goes: the heard segments that
        # share a segment they replace, in time order, where the first of
        # those segments' text stood, with the whitespace that stood around
        # it. A heard segment that replaces nothing is placed by time (None).
        def after_deletes(k):
            """Where cut ``k`` stood once the deletes after it are made (each
            in the body the one before it left, and one may take the
            whitespace up to it)."""
            x = cuts[k][0]
            for a, b in cuts[k + 1:]:
                x = x - (b - a) if b <= x else min(x, a)
            return x

        groups: Dict[str, List[int]] = {}
        parent = {}

        def root(sid):
            while parent.setdefault(sid, sid) != sid:
                sid = parent[sid]
            return sid
        for i in written:
            ids = [s['id'] for s in ways[i]]
            for sid in ids[1:]:
                parent[root(sid)] = root(ids[0])
        for i in written:
            if ways[i]:
                groups.setdefault(root(ways[i][0]['id']), []).append(i)
        places: Dict[int, Tuple[int, str, str]] = {}
        staying = [t for t in (text.find(s['id']) for s in segments if s['id'] not in deleting) if t is not None]
        found = []
        for members in groups.values():
            first = min((s for i in members for s in ways[i]), key=lambda s: s['begin'])
            k, lead, trail = starts[first['id']]
            members.sort(key=lambda i: transcriptions[i]['start'])
            found.append((after_deletes(k), members, lead, trail))
        # Each place in text order. A place before a segment that stays, or
        # a group placed before it, that begins later, or after one that
        # begins earlier, would break time order (another speaker's text
        # between the segments it replaces): the group is left out, and the
        # segments it would replace stay.
        # A segment that stays where the new text goes stands after it, and
        # new text at one place goes in time order.
        fixed = [(t['begin'], _time(t), True) for t in staying]
        for at, members, lead, trail in sorted(found, key=lambda f: f[0]):
            starts_at = [transcriptions[i]['start'] for i in members]
            if in_order and any((p < at and u > min(starts_at))
                                or ((p > at or (p == at and stays)) and u < max(starts_at))
                                for p, u, stays in fixed):
                misplaced.update(members)
                again = True
                continue
            fixed += [(at, u, False) for u in starts_at]
            for k, i in enumerate(members):
                places[i] = (at, lead if k == 0 else '', trail if k == len(members) - 1 else '')
        if not again:
            break

    kept_ids = {sid for sid, st in states.items() if st == 'kept'}
    tangled_ids = {sid for sid, st in states.items() if st == 'tangled'}
    in_way_of_out = {s['id'] for i in out for s in ways[i]}
    counts = Written(
        added=len(written), replaced=len(deleting),
        kept=len(kept_ids & in_way_of_out), tangled=len(tangled_ids & in_way_of_out),
        unchanged=len(still), skipped=len(out),
        gaps=sum(1 for i in out if any(_uncovered(transcriptions[i], s, [transcriptions[j] for j in written])
                                       for s in ways[i] if s['id'] in deleting)))
    written.sort(key=lambda i: transcriptions[i]['start'])
    return Plan(write=[transcriptions[i] for i in written],
                places=[places.get(i) for i in written],
                deleted=sorted(deleting.values(), key=lambda s: s['begin']),
                cuts=cuts, text_layer=text.as_text_layer(text_layer), counts=counts)


def written_counts(written: Written, overlapping: int = 0) -> Dict[str, int]:
    """The counts a transcription service reports for ``written`` (the core
    manual, "Service results"), in snake_case: ``segments_added``,
    ``segments_replaced``, ``segments_kept``, ``segments_tangled``,
    ``segments_unchanged``, ``segments_gaps`` and ``segments_skipped``, which also
    counts the ``overlapping`` regions a run over regions left out."""
    return {
        'segments_added': written.added,
        'segments_replaced': written.replaced,
        'segments_kept': written.kept,
        'segments_tangled': written.tangled,
        'segments_unchanged': written.unchanged,
        'segments_gaps': written.gaps,
        'segments_skipped': written.skipped + overlapping,
    }
