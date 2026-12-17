"""Which examples a model trains on and which it is scored on.

The unit is the document. A document is held out when the hash of its id
falls under ``held_out_share`` (``settings``), so its role never changes as the project
grows: a new document is added to one side and nothing else moves.

A project with fewer than ``minimum_documents`` documents holding eligible
sentences, or whose documents all fall on one side, is split by sentence
instead, with the same hash of the sentence id (CWoMP's own rule). A
time-alignment segment is held out when any sentence it overlaps is, and
is on the train side when it overlaps none. A project that crosses
``minimum_documents`` changes unit once.

Every field is split the same way: by the project's unit, and by document
with the project's held-out documents. A field with few sentences in the
held-out documents is scored on those few, and a field with none on the
held-out side has nothing to score until it has one.
The documents that decide the unit are the same for every field: a
document only a tag field has examples in takes no part, and by document
its examples are on the train side unless an override puts it on the
held-out side. Overrides hold for every document with an example.

A maintainer may put a document on one side for good
(``config.igt.trainedModelsSplit``, ``{document id: "train" | "held-out"}``).
By document, an override replaces the hash for that document. By sentence,
an override puts every sentence of that document on its side, and the
other documents' sentences go by their hash as before. The project's unit
is decided first, by the hash rule with the overrides applied, and an
override never changes it otherwise. An override for a document with no
eligible sentence, or one that no longer exists, takes no part.

Everything here is fixed by the ids, the overrides, the settings and the
checked sentences alone: nothing is stored from one pass to the next.

Nothing of a held-out document or sentence reaches ``train``: the trainer
hands a plug-in the train side only, and scores on the held-out side.
"""

import hashlib
from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Tuple

from . import settings

DOCUMENT = 'document'
SENTENCE = 'sentence'

#: The two values an override may hold.
TRAIN = 'train'
HELD_OUT = 'held-out'
SIDES = (TRAIN, HELD_OUT)


def hash_fraction(id_: str) -> float:
    """Where ``id_`` falls in [0, 1]: the first 8 hex digits of its SHA-256.
    CWoMP's calibration set reads it with a salt, so it is not this split."""
    return int(hashlib.sha256(id_.encode()).hexdigest()[:8], 16) / 0xFFFFFFFF


def held_out_by_hash(id_: str) -> bool:
    return hash_fraction(id_) < settings.current().held_out_share


@dataclass
class Split:
    unit: str
    #: The held-out documents, or sentences when ``unit`` is ``sentence``, sorted.
    held_out_ids: List[str]
    train: List[dict] = field(default_factory=list)
    held_out: List[dict] = field(default_factory=list)

    @property
    def scorable(self) -> bool:
        """Whether both sides have something: a model to train and a set to score it on."""
        return bool(self.train) and bool(self.held_out)

    def manifest(self) -> dict:
        return {'unit': self.unit, 'held_out_ids': self.held_out_ids,
                'train': len(self.train), 'held_out': len(self.held_out)}


def clean_overrides(raw) -> Dict[str, str]:
    """The overrides a config value holds: entries whose value is one of
    ``SIDES``. Anything else is no override."""
    if not isinstance(raw, dict):
        return {}
    return {str(k): v for k, v in raw.items() if v in SIDES}


def project_split(documents: Iterable[str], overrides: Optional[Dict[str, str]] = None) -> Tuple[str, List[str]]:
    """-> (unit, held-out documents), sorted, for a project whose documents
    with an eligible sentence are ``documents``. By sentence, the held-out
    documents are the ones an override holds out whole."""
    overrides = overrides or {}
    docs = sorted(set(documents))

    def held(d):
        side = overrides.get(d)
        return side == HELD_OUT if side else held_out_by_hash(d)
    held_docs = [d for d in docs if held(d)]
    if len(docs) >= settings.current().minimum_documents and held_docs and len(held_docs) < len(docs):
        return DOCUMENT, held_docs
    return SENTENCE, [d for d in docs if overrides.get(d) == HELD_OUT]


#: The key of an example that is not a sentence (a time-alignment segment):
#: the ids of the sentences it overlaps (``trainer.segment_sentences``).
SENTENCE_IDS = 'sentence_ids'


def example_held_out(example: dict) -> bool:
    """By sentence, whether an example is held out by the hash: a sentence
    by its own id, a segment when any sentence it overlaps is, and never a
    segment that overlaps no sentence."""
    if SENTENCE_IDS in example:
        return any(held_out_by_hash(s) for s in example[SENTENCE_IDS])
    return held_out_by_hash(example['id'])


def split(examples_by_document: Dict[str, List[dict]], overrides: Optional[Dict[str, str]] = None,
          documents: Optional[Iterable[str]] = None) -> Split:
    """Split one field's eligible examples, each a dict with the sentence id
    as ``id`` (or, for a segment, its own id and ``SENTENCE_IDS``), keyed by
    their document's id. Documents with no example take
    no part. ``documents`` are the project's documents with an eligible
    sentence in any field, which decide the project's unit (by default the
    ones here with an example)."""
    overrides = clean_overrides(overrides)
    docs = sorted(d for d, exs in examples_by_document.items() if exs)
    deciding = docs if documents is None else list(documents)
    unit, held_docs = project_split(deciding, overrides)
    if unit == DOCUMENT:
        # An override holds for a document that does not decide the unit too.
        held = set(held_docs) | {d for d in docs if overrides.get(d) == HELD_OUT}
        return Split(DOCUMENT, sorted(d for d in held if examples_by_document.get(d)),
                     train=[e for d in docs if d not in held for e in examples_by_document[d]],
                     held_out=[e for d in docs if d in held for e in examples_by_document[d]])
    forced = {d: overrides[d] for d in docs if d in overrides}
    free = [e for d in docs if d not in forced for e in examples_by_document[d]]
    held_ids = {e['id'] for d in docs if forced.get(d) == HELD_OUT for e in examples_by_document[d]}
    held_ids |= {e['id'] for e in free if example_held_out(e)}
    examples = [e for d in docs for e in examples_by_document[d]]
    return Split(SENTENCE, sorted(held_ids),
                 train=[e for e in examples if e['id'] not in held_ids],
                 held_out=[e for e in examples if e['id'] in held_ids])


def calibration_split(examples: List[dict], share: float, salt: str) -> Tuple[List[dict], List[dict]]:
    """-> (train, calibration): ``share`` of the examples, rounded up, those
    lowest in the hash of ``salt`` and their id, so the choice has nothing
    to do with the held-out one. None with fewer than two examples, and
    never all of them. Both keep the examples' order. CWoMP's
    ``split_records`` is the same rule."""
    if len(examples) < 2:
        return list(examples), []
    count = min(len(examples) - 1, -(-len(examples) * settings.exact(share) // 1))
    chosen = {e['id'] for e in sorted(examples, key=lambda e: (hash_fraction(salt + e['id']), e['id']))[:count]}
    return [e for e in examples if e['id'] not in chosen], [e for e in examples if e['id'] in chosen]
