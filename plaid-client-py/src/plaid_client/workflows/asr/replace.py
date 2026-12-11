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
  machine-made and unchecked (``is_machine``) and nothing a person made or
  checked hangs on its text: no span, relation or lexicon link that is not
  machine-made and unchecked (one with no stamp is a person's), and no token
  with such a stamp or, unstamped, with content of its own beyond provenance
  (words and sentences are bare), on any layer, over the stretch its deletion
  takes. Otherwise it is kept, and the heard segment is left out. With
  ``overwrite`` it is replaced all the same.
* A segment whose text cannot be taken out alone is kept whatever
  ``overwrite`` says (``tangled``): a word or another token that runs past
  the stretch would be cut in two, or a sentence would be left holding
  nothing but spaces.
* A heard segment with exactly the text, times and speaker of the one
  unchecked machine segment in its way leaves that segment as it is.
* A segment is replaced whole or not at all. Replacing it deletes its text
  with the whitespace before it (or, where that would leave a sentence of
  spaces, the whitespace after it), as the transcript's trash does, and the
  core takes the segment, its words, morphemes and a sentence of its own
  with them. The heard text is then written as any new segment is.

The deletes are planned on the document as read and applied, here, to a copy
of it, in the order they are sent: right to left, so each is placed in the
body the ones before it left. The writer then places the heard segments in
that copy, and sends the deletes and the inserts in one batch.
"""

import copy
import unicodedata
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set, Tuple

from plaid_client.provenance import MACHINE, PROV_KEY, PROVENANCE_KEYS, is_machine, prov_state
from plaid_client.workflows.igt.word_breaks import is_js_space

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
    are. ``skipped``, the heard segments left out because a kept or tangled
    segment holds their time."""
    added: int = 0
    replaced: int = 0
    kept: int = 0
    tangled: int = 0
    unchanged: int = 0
    skipped: int = 0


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


def _has_text(s: str) -> bool:
    return any(not is_js_space(c) for c in s)


def _token_protects(metadata) -> bool:
    """Whether a token with ``metadata`` is a person's work a run must not
    delete: a stamp that is not machine-unchecked, or, with no stamp, content
    of its own beyond provenance. A bare token (a word or a sentence, which
    nobody stamps) is not."""
    metadata = metadata or {}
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
        if _token_protects(token.get('metadata')):
            return True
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


def _in_way(heard: dict, segment: dict) -> bool:
    meta = segment.get('metadata') or {}
    if heard['end'] <= meta.get('timeBegin', 0) or heard['start'] >= meta.get('timeEnd', 0):
        return False
    return not may_overlap((heard.get('metadata') or {}).get('speaker'), meta.get('speaker'))


def plan_replacements(transcriptions: List[dict], segments: List[dict], text_layer: dict, body: str,
                      *, sentence_layer_id: Optional[str], overwrite: bool = False) -> Plan:
    """Plan a write of ``transcriptions`` (``{text, start, end, metadata}``)
    over a document holding ``segments`` (its alignment tokens) on
    ``text_layer`` with ``body``: which heard segments are written, which
    segments already here are deleted for them and how, and what is left
    alone (the module's rules)."""
    hanging = _Hanging(text_layer)
    ways = [[s for s in segments if _in_way(t, s)] for t in transcriptions]

    def state_of(segment, text, forced) -> str:
        """'replace', 'kept' or 'tangled', for one segment alone on ``text``."""
        if segment['id'] in forced:
            return forced[segment['id']]
        found = None
        for cut in text.stretches(segment):
            touched = text.touched(segment, cut, sentence_layer_id)
            if touched is not None:
                found = (cut, touched)
                break
        if found is None:
            return 'tangled'
        if not overwrite and (not is_machine(segment.get('metadata'))
                              or any(hanging.protects(t) for t in found[1])):
            return 'kept'
        return 'replace'

    forced: Dict[str, str] = {}
    original = _Text(body, text_layer)
    while True:
        states = {s['id']: state_of(s, original, forced) for way in ways for s in way}
        write, deleting, unchanged, blocked = [], {}, [], []
        for t, way in zip(transcriptions, ways):
            if any(states[s['id']] != 'replace' for s in way):
                blocked.append(way)
            elif len(way) == 1 and _same(t, way[0], body):
                unchanged.append((t, way[0]))
            else:
                write.append(t)
                deleting.update((s['id'], s) for s in way)
        # A heard segment found as it stands is written after all when its
        # segment goes for another heard one.
        still = []
        for t, s in unchanged:
            if s['id'] in deleting:
                write.append(t)
            else:
                still.append(t)
        # The deletes, right to left, each on the body the ones before it
        # left. A segment that cannot go alone there, or that something a
        # person made now hangs on, is kept, and the plan is made again.
        text = _Text(body, text_layer)
        cuts, again = [], False
        for s in sorted(deleting.values(), key=lambda s: s['begin'], reverse=True):
            now = text.find(s['id'])
            state = state_of(now, text, {}) if now is not None else 'tangled'
            if state != 'replace':
                forced[s['id']] = state
                again = True
                break
            cut = next(c for c in text.stretches(now) if text.touched(now, c, sentence_layer_id) is not None)
            cuts.append(cut)
            text.delete(cut)
        if again:
            continue
        stayed = {s['id']: states[s['id']] for way in blocked for s in way if states[s['id']] != 'replace'}
        counts = Written(
            added=len(write), replaced=len(deleting),
            kept=sum(1 for v in stayed.values() if v == 'kept'),
            tangled=sum(1 for v in stayed.values() if v == 'tangled'),
            unchanged=len(still), skipped=len(blocked))
        write.sort(key=lambda t: t['start'])
        return Plan(write=write, deleted=sorted(deleting.values(), key=lambda s: s['begin']),
                    cuts=cuts, text_layer=text.as_text_layer(text_layer), counts=counts)


def written_counts(written: Written, overlapping: int = 0) -> Dict[str, int]:
    """The counts a transcription service reports for ``written`` (the core
    manual, "Service results"), in snake_case: ``segments_added``,
    ``segments_replaced``, ``segments_kept``, ``segments_tangled``,
    ``segments_unchanged`` and ``segments_skipped``, which also counts the
    ``overlapping`` regions a run over regions left out."""
    return {
        'segments_added': written.added,
        'segments_replaced': written.replaced,
        'segments_kept': written.kept,
        'segments_tangled': written.tangled,
        'segments_unchanged': written.unchanged,
        'segments_skipped': written.skipped + overlapping,
    }
