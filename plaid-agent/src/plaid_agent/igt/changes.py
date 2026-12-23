"""Where each planned change lands, for the plan card in the Assistant tab.

An op carries the ids it will write to and one line for people, its
``label`` (``Text 1 s3.w2 "gam": Gloss "fish" → "carpet"``). The card wants
the parts of that line separately: the document, the sentence and word (to
link into the editor), the word itself, and the change. Rather than have
every planning tool emit them, they are derived here when the plan is
packaged, from the ids: the documents a plan touches were loaded to plan it
(that is where the ids came from), so an id resolves to its sentence, word
and morpheme. A change whose document was not loaded (a corpus-wide tool
past its loading budget) names the document alone.

``where`` is one of:
    {'kind': 'token', 'document_id', 'document_name', 'sentence_id', 'sentence', 'word', 'morpheme',
     'begin', 'surface'}     a sentence (word None), word, or morpheme
    {'kind': 'document', 'document_id', 'document_name'}
    {'kind': 'entry', 'vocab_id', 'vocab_name', 'item_id', 'form'}
    None                     nothing to link to yet (a new document)
``change`` is the label without its location, or None when the label names
no place (the card then shows the label whole). Every op that has a place is
built by ``core.plan.labelled``, which records where its change starts.
``writes_text`` counts the rewrites of the baseline itself each one stands
for, and ``replaces_work`` how many of a person's things each one replaces
(core/work.py).
"""

from typing import Any, Dict, List, Optional

from ..core import opkind, work
from ..core.keep import is_keep
from ..core.plan import change_of
from .notes import NOTE_KINDS, describe_note_op
from .plan import ENTRY, KIND, SCOPES, TEXT_SHAPE, TOKEN
from .project import Sentence, Word, Morpheme

# Which key on an op names what it lands on, read off the registry. An op over
# several tokens (a multi-word expression) is read at its first one.
_TOKEN_KINDS = opkind.located_at(KIND, TOKEN)
_ENTRY_KINDS = opkind.located_at(KIND, ENTRY)

# The ops that rewrite the baseline itself. Everything else a plan can do
# annotates the text or reshapes its tokens, and can be undone by annotating
# again; these two change the linguist's own transcription, which no
# annotation owns. The card marks them so a rewrite cannot arrive with the
# same visual weight as a gloss (see PlanCard).
_TEXT_KINDS = frozenset(opkind.shaped(KIND, TEXT_SHAPE, opkind.PROSE))


def describe_changes(ws, ops: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [describe_change(ws, op) for op in ops]


def describe_change(ws, op: Dict[str, Any]) -> Dict[str, Any]:
    if op.get('kind') in NOTE_KINDS:
        return describe_note_op(op)
    label = op.get('label') or ''
    if op.get('card') is not None:
        # A rule: its row was built when it was staged (core.rules.card).
        docs = op.get('documents') or []
        where = ({'kind': 'document', 'document_id': docs[0], 'document_name': _doc_name(ws, docs[0])}
                 if len(docs) == 1 else None)
        return {'label': label, 'where': where, 'change': op.get('change'),
                'writes_text': writes_text(op), 'replaces_work': int(op.get(work.COUNTED) or 0),
                'rule': op['card'],
                # Settled to no value (bulk.settle_rules): no count counts it.
                **({'writes_nothing': True} if op.get('count') == 0 else {})}
    where = locate(ws, op)
    # An op built by `labelled` says where its change starts. Nothing to place
    # it at shows the label whole, as a label with no place does.
    change = change_of(op) if where else None
    return {'label': label, 'where': where, 'change': change,
            'writes_text': writes_text(op), 'replaces_work': int(op.get(work.FLAG) or 0),
            # A value kept out of a corpus-wide change: a row, not a change.
            **({'kept': True} if is_keep(op) else {})}


def writes_text(op: Dict[str, Any]) -> int:
    """How many rewrites of the baseline text this op stands for. A compacted
    group keeps the kind of its members and counts them; a corpus-wide op
    stands for a count per kind."""
    if op.get('kind') in SCOPES:
        return sum(int(n or 0) for k, n in (op.get('counts') or {}).items() if k in _TEXT_KINDS)
    if op.get('kind') not in _TEXT_KINDS:
        return 0
    return int(op.get('count') or 1) if op.get('compact') else 1


# --- location -------------------------------------------------------------------

def locate(ws, op: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    kind = op.get('kind')
    if kind == 'create_document':
        return None
    # A stored group of like ops (core.plan.compact_ops) names no entity of
    # its own: it is placed at its document when its members share one.
    if op.get('compact') or kind in SCOPES:
        docs = op.get('documents') or []
        doc_id = op.get('doc') or (docs[0] if len(docs) == 1 else None)
        return {'kind': 'document', 'document_id': doc_id, 'document_name': _doc_name(ws, doc_id)} if doc_id else None
    if kind == 'create_entry':
        v = _vocab(ws, op.get('vocab_id'))
        return _entry_where(v, None, op.get('form'))
    if kind in _ENTRY_KINDS:
        item_id = _first(op, _ENTRY_KINDS[kind])
        v = ws.vocab_of_item(item_id) if item_id else None
        item = next((it for it in ws.lexicon(v) if it['id'] == item_id), None) if v else None
        return _entry_where(v, item_id, (item or {}).get('form'))
    if kind == 'merge_words':
        # The label reads at the sentence, since several words go.
        found = _find(ws, op.get('word_id'), op.get('doc'))
        if found:
            doc, s, _, _ = found
            return _token_where(ws, doc, s, None, None)
    if kind == 'respell':
        found = _find_word_at(ws, op.get('text_id'), op.get('begin'), op.get('doc'))
        if found:
            return _token_where(ws, *found)
    if kind == 'link' and op.get('analysis_word_id'):
        # A morpheme of an analysis the same plan writes: it has no token yet,
        # so the row is placed at its word and names it by its place and form
        # in that analysis, as the analysis's own row spells it.
        found = _find(ws, op['analysis_word_id'], op.get('doc'))
        if found:
            where = _token_where(ws, *found)
            return {**where, 'morpheme': op.get('morpheme_index'), 'surface': op.get('morpheme_form')}
    for key in _TOKEN_KINDS.get(kind, ()):
        found = _find(ws, _first(op, (key,)), op.get('doc') or op.get('document_id'))
        if found:
            return _token_where(ws, *found)
    if kind == 'confirm' and op.get('sentence_id'):
        found = _find(ws, op['sentence_id'], op.get('doc'))
        if found:
            doc, s, _, _ = found
            return _token_where(ws, doc, s, None, None)
    if kind == 'confirm':
        for key in ('span_ids', 'token_ids', 'link_ids'):
            ids = op.get(key) or []
            if ids and len(op.get('span_ids') or []) + len(op.get('token_ids') or []) + len(op.get('link_ids') or []) < 50:
                found = _find(ws, ids[0], op.get('doc'))
                if found:
                    return _token_where(ws, *found)
                break
    doc_id = op.get('document_id') or op.get('doc') or _doc_of(ws, op)
    if doc_id:
        return {'kind': 'document', 'document_id': doc_id, 'document_name': _doc_name(ws, doc_id)}
    return None


def _first(op: Dict[str, Any], keys) -> Optional[str]:
    """The first id the keys name. A key may hold a list (the members of a
    multi-word expression), which is read at its first entry."""
    for key in keys:
        v = op.get(key)
        if isinstance(v, (list, tuple)):
            if v:
                return v[0]
        elif v:
            return v
    return None


def _doc_of(ws, op: Dict[str, Any]) -> Optional[str]:
    """The loaded document an op's ids belong to, when no key names one."""
    for key in ('token_id', 'word_id', 'morpheme_id', 'sentence_id', 'token_id_hint', 'entity_id'):
        eid = op.get(key)
        if eid:
            for doc in ws._docs.values():
                if doc.find(eid):
                    return doc.id
    for key in ('span_ids', 'token_ids', 'link_ids'):
        for eid in op.get(key) or []:
            for doc in ws._docs.values():
                if doc.find(eid):
                    return doc.id
    text_id = op.get('text_id')
    if text_id:
        for doc in ws._docs.values():
            if doc.text_id == text_id:
                return doc.id
    return None


def _find(ws, entity_id: Optional[str], doc_id: Optional[str]):
    """(doc, sentence, word|None, morpheme|None) for an id in a loaded document."""
    if not entity_id:
        return None
    docs = [ws._docs[doc_id]] if doc_id and doc_id in ws._docs else list(ws._docs.values())
    for doc in docs:
        hit = doc.find(entity_id)
        if hit:
            return (doc,) + hit
    return None


def _find_word_at(ws, text_id: Optional[str], begin: Optional[int], doc_id: Optional[str]):
    if text_id is None or begin is None:
        return None
    docs = [ws._docs[doc_id]] if doc_id and doc_id in ws._docs else list(ws._docs.values())
    for doc in docs:
        if doc.text_id != text_id:
            continue
        for s in doc.sentences:
            for w in s.words:
                if w.begin == begin:
                    return doc, s, w, None
    return None


def _token_where(ws, doc, s: Sentence, w: Optional[Word], m: Optional[Morpheme]) -> Dict[str, Any]:
    surface = m.form if m else (w.surface if w else s.text[:40])
    return {'kind': 'token', 'document_id': doc.id, 'document_name': _doc_name(ws, doc.id),
            'sentence_id': s.id, 'sentence': s.index, 'word': w.index if w else None,
            'morpheme': m.index if m else None, 'begin': w.begin if w else s.begin, 'surface': surface}


def _entry_where(v: Optional[dict], item_id: Optional[str], form: Optional[str]) -> Dict[str, Any]:
    return {'kind': 'entry', 'vocab_id': v['id'] if v else None, 'vocab_name': v['name'] if v else None,
            'item_id': item_id, 'form': form}


def _vocab(ws, vocab_id: Optional[str]) -> Optional[dict]:
    return next((v for v in ws.project.vocabs if v['id'] == vocab_id), None)


def _doc_name(ws, doc_id: str) -> str:
    doc = ws._docs.get(doc_id)
    if doc is not None:
        return doc.name
    try:
        return ws.corpus.doc_name(doc_id)
    except Exception:  # noqa: BLE001 - a name is a nicety; the id still links
        return doc_id
