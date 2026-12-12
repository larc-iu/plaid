"""Which examples a model trains on and which it is scored on.

The unit is the document. A document is held out when the hash of its id
falls under ``HELD_OUT_SHARE``, so its role never changes as the project
grows: a new document is added to one side and nothing else moves.

A project with fewer than ``MIN_DOCUMENTS`` documents holding eligible
sentences, or whose documents all hash to one side, is split by sentence
instead, with the same hash of the sentence id (CWoMP's own rule). When no
sentence hashes under the share, the one with the smallest hash is held
out, so the choice is still fixed by the ids alone. A project that crosses
``MIN_DOCUMENTS`` changes unit once, and its next pass retrains, since the
held-out set changed.

Nothing of a held-out document reaches ``train``: the trainer hands a
plug-in the train side only, and scores on the held-out side.
"""

import hashlib
from dataclasses import dataclass, field
from typing import Dict, List

HELD_OUT_SHARE = 0.1
MIN_DOCUMENTS = 10

DOCUMENT = 'document'
SENTENCE = 'sentence'


def hash_fraction(id_: str) -> float:
    """Where ``id_`` falls in [0, 1]: the first 8 hex digits of its SHA-256,
    as CWoMP's ``is_dev`` reads them."""
    return int(hashlib.sha256(id_.encode()).hexdigest()[:8], 16) / 0xFFFFFFFF


def held_out_by_hash(id_: str) -> bool:
    return hash_fraction(id_) < HELD_OUT_SHARE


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


def split(examples_by_document: Dict[str, List[dict]]) -> Split:
    """Split the eligible examples, each a dict with the sentence id as
    ``id``, keyed by their document's id. Documents with no example take no
    part."""
    docs = sorted(d for d, exs in examples_by_document.items() if exs)
    held_docs = [d for d in docs if held_out_by_hash(d)]
    if len(docs) >= MIN_DOCUMENTS and held_docs and len(held_docs) < len(docs):
        held = set(held_docs)
        return Split(DOCUMENT, held_docs,
                     train=[e for d in docs if d not in held for e in examples_by_document[d]],
                     held_out=[e for d in held_docs for e in examples_by_document[d]])
    examples = [e for d in docs for e in examples_by_document[d]]
    held_ids = {e['id'] for e in examples if held_out_by_hash(e['id'])}
    if not held_ids and len(examples) > 1:
        held_ids = {min((e['id'] for e in examples), key=hash_fraction)}
    return Split(SENTENCE, sorted(held_ids),
                 train=[e for e in examples if e['id'] not in held_ids],
                 held_out=[e for e in examples if e['id'] in held_ids])
