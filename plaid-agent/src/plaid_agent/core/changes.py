"""The plan card's row for one planned change, as every app builds it.

A row is ``{label, where, change, writes_text, replaces_work}`` and, for a
rule, the card built when it was staged (``rule``). What an app says of its
own is where a change lands, the words of it beside that place, and what it
counts (``igt.changes``, ``ud.changes``, ``umr.changes``).
"""

from typing import Any, Dict, Optional

#: No ``change`` given: the row carries no such key.
_LEFT_OUT = object()


def row(op: Dict[str, Any], where: Optional[Dict[str, Any]], *, change: Any = _LEFT_OUT, writes_text: int = 0,
        replaces: Any = None, kept: bool = False, writes_nothing: bool = False) -> Dict[str, Any]:
    """The row of ``op``. ``replaces`` counts the things of a person's it
    replaces (:mod:`.work`, whose two keys mean different things, so each app
    reads its own). ``kept`` is a value kept out of a corpus-wide change: a
    row, not a change. ``writes_nothing`` is a rule settled to no value: it
    stays on the card, so its keeps hold, and no count of changes counts it."""
    return {'label': op.get('label') or '', 'where': where,
            **({} if change is _LEFT_OUT else {'change': change}),
            'writes_text': writes_text, 'replaces_work': int(replaces or 0),
            **({'rule': op['card']} if op.get('card') is not None else {}),
            **({'kept': True} if kept else {}),
            **({'writes_nothing': True} if writes_nothing else {})}


def at_document(document_id: str, name: str) -> Dict[str, Any]:
    """The place of a change to a document as a whole."""
    return {'kind': 'document', 'document_id': document_id, 'document_name': name}


def rule_place(op: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Where a rule's row stands, by the ``[id, name]`` pairs its card holds:
    its document when it matched in one, else nowhere."""
    docs = op['card'].get('documents') or []
    return at_document(*docs[0][:2]) if len(docs) == 1 else None
