"""Each corpus-wide change of a ud plan counted as approval writes it.

A discard of a document's predictions (``discard_scope``) and a replacement
over a field (``replace_scope``) are stored as one op each, with the count
their preview found. At approval a change the plan names on one of those
values wins, and so does a value the plan keeps out of it (core.keep,
:func:`core.opkind.named_beats_scope`). So the row, the plan's summary, the
applied message and History would count values approval never writes.

:func:`settle_scopes` takes them out, as igt's ``settle_rules`` does for a
rule: each scope keeps what its preview found (:data:`FOUND`) and its count,
line and card are that less every value a named op or a keep of the plan
stands on. Asked of the documents the turn has read, through each scope
kind's own ``takes`` (:func:`ud.plan.scope_taking`), so a value counts out
exactly when approval would leave it out.
"""

import copy
from typing import Any, Dict, List, Optional, Tuple

from ..core import rules, work
from ..core.bidi import qname, qrx, qv
from ..core.history import doc_label
from ..core.keep import is_keep
from ..core.opkind import removed_ids
from ..core.project import word_ref
from ..core.trace import plural
from .plan import KIND, SCOPES, confirmed_id, entity_of, kept_entities, rewritten_id
from .project import FEATURES
from .review import all_words, confirm_targets, counts_phrase, per_field

#: The key a scope op keeps what its preview found under, before anything
#: the plan names is taken out: ``{count, per_field, counted, card}``.
FOUND = 'found'

#: The kinds settled by the values the plan names or keeps: the scopes that
#: change values. A confirmation writes none, and is counted less the values
#: the plan writes itself (:func:`_settle_confirms`).
SETTLED = ('discard_scope', 'replace_scope')


def _index(doc, cache: Optional[Dict[str, Dict[Any, tuple]]]) -> Dict[Any, tuple]:
    """Each word of ``doc`` by its id and by its relation's, built once per
    document in ``cache``."""
    if cache is not None and doc.id in cache:
        return cache[doc.id]
    out: Dict[Any, tuple] = {}
    for s in doc.sentences:
        for w in s.words:
            out[w.id] = (s, w)
            if w.relation_id:
                out.setdefault(('relation', w.relation_id), (s, w))
    if cache is not None:
        cache[doc.id] = out
    return out


def value_place(ws, op: Dict[str, Any], cache: Optional[dict] = None) -> Optional[Tuple[str, Any, Any, str, Any]]:
    """``(document id, sentence, word, field, span)`` of the stored value an
    op names, as a scope's ``takes`` asks, or None for an op that names no
    one value (or one in a document the turn has not read). ``cache`` holds
    each document's words by id across calls."""
    doc = ws._docs.get(op.get('document_id'))
    if doc is None:
        return None
    words = _index(doc, cache)
    kind = op.get('kind')
    feature = op.get('feature')
    if is_keep(op):
        kept = list(op.get('kept') or [])
        if kept[:1] == ['head'] and len(kept) == 2:
            found, field = words.get(kept[1]), 'deprel'
        elif kept[:1] == ['span'] and len(kept) == 4:
            found, field, feature = words.get(kept[2]), op.get('field'), kept[3]
        else:
            return None
    elif kind == 'set_span':
        found, field = words.get(op.get('token_id')), op.get('field')
    elif kind in ('set_head', 'del_relation'):
        found, field = words.get(op.get('word_id')), 'deprel'
    elif kind == 'set_deprel':
        found, field = words.get(('relation', op.get('relation_id'))), 'deprel'
    else:
        return None
    if found is None or not field:
        return None
    sentence, w = found
    if field == 'deprel':
        span = None
    elif field == FEATURES:
        span = w.feature_span(feature) if feature else None
    else:
        span = w.fields.get(field)
    return doc.id, sentence, w, field, span


def _found(op: Dict[str, Any]) -> Dict[str, Any]:
    if op.get(FOUND) is not None:
        return op[FOUND]
    return {'count': int(op.get('count') or 0), 'per_field': dict(op.get('per_field') or {}),
            'counted': int(op.get(work.COUNTED) or 0),
            **({'card': copy.deepcopy(op['card'])} if op.get('card') is not None else {})}


def settle_scopes(ws) -> None:
    """Each scope in ``ws.ops`` counted as approval writes it, in place: a
    discard or replacement less the values a named op or a keep of the plan
    stands on, a confirmation less those the plan writes itself."""
    _settle_changes(ws)
    _settle_confirms(ws)


def _settle_changes(ws) -> None:
    idx = [i for i, op in enumerate(ws.ops) if op.get('kind') in SETTLED]
    if not idx:
        return
    named = []
    cache: Dict[str, Dict[Any, tuple]] = {}
    for op in ws.ops:
        if op.get('kind') in SCOPES:
            continue
        ent = entity_of(op)
        if ent is None:
            continue
        place = value_place(ws, op, cache)
        if place is not None:
            named.append((ent, place))
    later = _later_replaced(ws, idx)
    for i in idx:
        op = ws.ops[i]
        takes = KIND[op['kind']].extra['takes']
        taken: Dict[Any, tuple] = {}
        for ent, place in named:
            if ent not in taken and takes(op, *place):
                taken[ent] = place
        found = _found(op)
        again = [ch for ent, ch in later.get(i, ()) if ent not in taken]
        if not taken and not again and op.get(FOUND) is None:
            continue
        if op['kind'] == 'discard_scope':
            out = _discard(ws, op, found, taken)
        else:
            out = _replace(ws, op, _less_again(ws, op, found, again) if again else found, list(taken.values()))
            out[FOUND] = found
        if out != op:
            ws.ops[i] = out


def rewritten_ids(ws, removed: bool = True) -> set:
    """The stored spans and relations the plan gives a value of its own, by a
    named change or by a replacement over a field, and with ``removed`` those
    it takes away (a value cleared, a head removed or replaced). A
    whole-document confirmation leaves out both. One that names a value the
    plan takes away is refused as it is staged."""
    out = {rewritten_id(op) for op in ws.ops}
    if removed:
        out |= removed_ids(KIND, ws.ops, only_certain=True)
    kept = kept_entities(ws.ops)
    for op in ws.ops:
        if op.get('kind') == 'replace_scope' and (op.get('replacement') or ''):
            from .bulk import replace_ops
            chs = _replace_found(ws, op)
            out |= {rewritten_id(o) for o in replace_ops(chs, op['field']) if entity_of(o) not in kept}
    return out - {None}


def standing(ws) -> List[Dict[str, Any]]:
    """The plan's changes less each named confirmation of a value the plan
    changes itself, which approval leaves out."""
    if not any(op.get('kind') == 'confirm' for op in ws.ops):
        return ws.ops
    ids = rewritten_ids(ws)
    return [op for op in ws.ops if op.get('kind') != 'confirm' or confirmed_id(op) not in ids]


def confirm_label(ws, document_id: str, n: int, per: Dict[str, int], left: int) -> str:
    """A whole-document confirmation's row."""
    where = doc_label(ws, document_id, qname)
    if not n:
        return f'confirm nothing in {where}: the plan changes every value waiting for review itself'
    off = f', {left} off the list left unconfirmed' if left else ''
    return f'confirm {n} values in {where} ({counts_phrase(per)}{off})'


def _settle_confirms(ws) -> None:
    idx = [i for i, op in enumerate(ws.ops) if op.get('kind') == 'confirm_scope']
    if not idx:
        return
    ids = rewritten_ids(ws)
    for i in idx:
        op = ws.ops[i]
        if not ids and op.get(FOUND) is None:
            continue
        targets, off = confirm_targets(all_words(ws.doc(op['document_id'])), op.get('fields') or [], ws.project)
        left = [t for t in targets if (t[3] or t[4]) not in ids]
        if len(left) == len(targets) and op.get(FOUND) is None:
            continue
        per = per_field(left)
        out = {**op, FOUND: _found(op), 'count': len(left), 'per_field': per,
               'label': confirm_label(ws, op['document_id'], len(left), per, len(off))}
        out.pop('contributed_count', None)
        theirs = sum(1 for t in left if t[5] == 'contributed')
        if theirs:
            out['contributed_count'] = theirs
        if op.get('card') is not None:
            out['card'] = rule_card(ws, op, [o for o in scope_found(ws, op) if confirmed_id(o) not in ids])
        ws.ops[i] = out


def _later_replaced(ws, idx: List[int]) -> Dict[int, List[tuple]]:
    """For each replacement at ``idx`` in the plan, the changes it found that
    a later replacement of the same field finds too, as ``(entity, change)``:
    approval writes the later one there, so the value is counted once, on the
    later row, as igt counts a value two rules change."""
    from .bulk import replace_ops
    found: Dict[int, List[tuple]] = {}
    for i in idx:
        op = ws.ops[i]
        if op['kind'] != 'replace_scope':
            continue
        chs = _replace_found(ws, op)
        found[i] = [(entity_of(o), ch) for o, ch in zip(replace_ops(chs, op['field']), chs)]
    out: Dict[int, List[tuple]] = {}
    seen: Dict[str, set] = {}
    for i in sorted(found, reverse=True):
        field = ws.ops[i]['field']
        mine = seen.setdefault(field, set())
        hit = [(ent, ch) for ent, ch in found[i] if ent in mine]
        if hit:
            out[i] = hit
        mine.update(ent for ent, _ch in found[i])
    return out


def _replace_found(ws, op: Dict[str, Any]) -> List[Dict[str, Any]]:
    """What the replacement ``op`` found when it was staged, or, for one
    carried from an earlier turn, what its query finds."""
    from .bulk import REPLACE_MAX, changes, matches, spec_of
    from ..core import opkind
    key = opkind.target_of(KIND, op)
    store = getattr(ws, 'replace_found', None)
    if store is None:
        return []
    if key not in store:
        spec, rep = spec_of(op)
        store[key] = changes(matches(ws.corpus, op['field'], spec, op.get('document_id'), REPLACE_MAX),
                             op['field'], rep)
    return store[key]


def _less_again(ws, op: Dict[str, Any], found: Dict[str, Any], again: List[Dict[str, Any]]) -> Dict[str, Any]:
    """``found`` less the changes ``again`` a later replacement makes, which
    its row counts: the count, the person's work among them, the card's
    documents and changes, and its sample's rows."""
    out = copy.deepcopy(found)
    out['count'] = max(0, out['count'] - len(again))
    out['counted'] = max(0, out['counted'] - sum(1 for ch in again if work.protected(ch.get('metadata'))))
    card = out.get('card')
    if card is not None:
        for ch in again:
            _less(card, ch['document_id'], ch['old'], ch['new'])
        gone = {(ch['document_id'], _ref_of(ws, op['field'], ch), f'{op["field"]} {qv(ch["old"])} → {qv(ch["new"])}')
                for ch in again}
        card['sample'] = [r for r in card.get('sample') or []
                          if ((r.get('where') or {}).get('document_id'), (r.get('where') or {}).get('ref'),
                              r.get('label')) not in gone]
    return out


def _ref_of(ws, field: str, ch: Dict[str, Any]) -> Optional[str]:
    """The word reference of a change a replacement found, in a document the
    turn has read, else None."""
    doc = ws._docs.get(ch.get('document_id'))
    if doc is None:
        return None
    for sentence in doc.sentences:
        for w in sentence.words:
            if (w.relation_id == ch['id']) if field == 'deprel' else (w.id == ch.get('token_id')):
                return word_ref(sentence, w)
    return None


def _discard(ws, op, found, taken: Dict[Any, tuple]) -> Dict[str, Any]:
    per = dict(found['per_field'])
    for _d, _s, _w, field, _span in taken.values():
        per[field] = per.get(field, 0) - 1
    per = {f: n for f, n in per.items() if n > 0}
    n = max(0, found['count'] - len(taken))
    out = {**op, FOUND: found, 'count': n, 'per_field': per,
           'label': discard_label(ws, op['document_id'], n, per)}
    if op.get('card') is not None:
        # Its card counts and samples what approval writes: what it finds in
        # the document less the values the plan names or keeps.
        left = [o for o in scope_found(ws, op) if entity_of(o) not in taken]
        out['card'] = rule_card(ws, op, left)
    return out


# --- a scope as a rule (core/rules.py) ------------------------------------------------

def _fields_words(fields) -> str:
    """The values a review scope covers, as its change says them."""
    from .review import REVIEW_FIELDS
    return 'values' if set(fields or ()) >= set(REVIEW_FIELDS) else f'{", ".join(fields or ())} values'


def scope_found(ws, op: Dict[str, Any]) -> List[Dict[str, Any]]:
    """What a whole-document scope resolves to now, by the resolver approval
    runs (``ud.plan``), read from the document as the turn loaded it."""
    from ..core import opkind
    from ..core.plan import Resolution
    ctx = Resolution(ws.client, ws.project, lambda _c, _p, did: ws.doc(did))
    return list(opkind.resolver(KIND, op)(ctx, op))


def rule_card(ws, op: Dict[str, Any], found: List[Dict[str, Any]]) -> Dict[str, Any]:
    """The card row's ``rule`` of a whole-document scope
    (:func:`core.rules.card`): its total, its document and a sample of what
    it changes, each placed at its word."""
    from .changes import describe_change
    counts: Dict[str, int] = {}
    for o in found:
        counts[o['kind']] = counts.get(o['kind'], 0) + 1
    tool = 'confirm' if op['kind'] == 'confirm_scope' else 'discard_predictions'
    out = rules.card({'tool': tool, 'args': {'document': op['document_id'], 'fields': list(op.get('fields') or [])},
                      'counts': counts},
                     found, lambda o: o.get('document_id'), lambda d: ws.doc(d).name,
                     lambda o: describe_change(ws, o), lambda o: int(o.get(work.FLAG) or 0))
    out[rules.UNIT] = ['value', 'values']
    return out


def as_rule(ws, op: Dict[str, Any]) -> Dict[str, Any]:
    """A whole-document confirm or discard staged as a rule: ``op`` with
    what it matched (``matched``, the digest approval compares), the change
    in words and its card row."""
    from .plan import matched
    found = scope_found(ws, op)
    where = doc_label(ws, op['document_id'], qname)
    what = _fields_words(op.get('fields'))
    change = (f'confirm the {what} waiting for review in {where}' if op['kind'] == 'confirm_scope'
              else f'discard the unconfirmed machine {what} in {where}')
    out = {**op, 'matched': matched(found), 'change': change, 'unit': ['value', 'values']}
    out['card'] = rule_card(ws, out, found)
    return out


def discard_label(ws, document_id: str, n: int, per: Dict[str, int]) -> str:
    """A whole-document discard's row."""
    where = doc_label(ws, document_id, qname)
    if not n:
        return f'discard nothing in {where}: the plan names every unconfirmed machine value it found'
    return f'discard {n} unconfirmed machine values in {where} ({counts_phrase(per)})'


def replace_label(ws, op: Dict[str, Any], n: int, docs: int, accepted: int) -> str:
    """A field-wide replacement's row."""
    shown = qrx(op['pattern']) if op.get('regex') else qv(op['pattern'])
    where = (f' in {doc_label(ws, op["document_id"], qname)}' if op.get('document_id')
             else f' in {plural(docs, "document")}')
    return (f'{op["field"]}: replace {shown} with {qv(op.get("replacement") or "")} on {plural(n, "value")}{where}'
            + work.counted_phrase(accepted))


def _replace(ws, op, found, taken) -> Dict[str, Any]:
    from .bulk import spec_of
    _spec, rep = spec_of(op)
    n = max(0, found['count'] - len(taken))
    accepted = found['counted']
    card = copy.deepcopy(found.get('card'))
    for doc_id, sentence, w, field, span in taken:
        meta = w.relation_metadata if field == 'deprel' else (span.metadata if span is not None else None)
        if work.protected(meta):
            accepted -= 1
        if card is None:
            continue
        old = (w.deprel if field == 'deprel' else (span.value if span is not None else '')) or ''
        _less(card, doc_id, old, rep(old))
        # Nor is it in the sample, which shows what approval writes.
        line = f'{op["field"]} {qv(old)} → {qv(rep(old))}'
        card['sample'] = [r for r in card.get('sample') or []
                          if not ((r.get('where') or {}).get('document_id') == doc_id
                                  and (r.get('where') or {}).get('ref') == word_ref(sentence, w) and r.get('label') == line)]
    out = {**op, FOUND: found, 'count': n, work.COUNTED: max(0, accepted)}
    if card is not None:
        card['total'] = n
        card['kinds'] = {k: n for k in card.get('kinds') or {}}
        out['card'] = card
        docs = len(card.get('documents') or []) + int((card.get('documents_more') or [0, 0])[0])
    else:
        docs = len(op.get('documents') or [])
    out['label'] = replace_label(ws, op, n, docs, max(0, accepted))
    return out


def _less(card: Dict[str, Any], doc_id: str, old: str, new: str) -> None:
    """One value out of a replacement's card: its document's count and its
    change's, or the counts of those the card lists without naming."""
    docs = card.get('documents') or []
    row = next((d for d in docs if d[0] == doc_id), None)
    if row is not None:
        row[2] -= 1
        card['documents'] = sorted((d for d in docs if d[2] > 0), key=lambda d: (-d[2], d[0] or ''))
    else:
        more = card.get('documents_more') or [0, 0]
        card['documents_more'] = [more[0], max(0, more[1] - 1)]
    rows: List[Dict[str, Any]] = card.get(rules.TRANSITIONS) or []
    t = next((r for r in rows if r['from'] == old and r['to'] == new), None)
    if t is not None:
        t['count'] -= 1
        # In the order rules.transitions gives them.
        card[rules.TRANSITIONS] = sorted((r for r in rows if r['count'] > 0),
                                         key=lambda r: (not r['notes'], -r['count'], r['from'], r['to']))
    else:
        more = card.get(rules.TRANSITIONS_MORE) or [0, 0]
        card[rules.TRANSITIONS_MORE] = [more[0], max(0, more[1] - 1)]


def digested(ws, ops: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """``ops``, a copy of the plan for its record, with each rule's digest
    (``matched``) taken over what it finds less the values the plan keeps out
    of it (core.keep), as approval reads it (``ud.plan.resolve_scopes``): a
    kept value is no part of the change, whatever it holds by then. Only the
    documents a keep is in are read again, by the rule's own reader."""
    from .plan import kept_entities, matched
    keeps = [op for op in ops if is_keep(op)]
    if not keeps:
        return ops
    kept = kept_entities(ops)
    places = []
    for k in keeps:
        if k.get('document_id'):
            ws.doc(k['document_id'])
        place = value_place(ws, k)
        if place is not None:
            places.append(place)
    for op in ops:
        if not rules.is_rule(op):
            continue
        takes = KIND[op['kind']].extra.get('takes')
        docs = {p[0] for p in places if takes is not None and takes(op, *p)}
        if not docs:
            continue
        by = {m[0]: m for m in op['matched']}
        for d in sorted(docs):
            got = matched([o for o in _found_in(ws, op, d)
                           if o.get('document_id') == d and entity_of(o) not in kept])
            if got:
                by[d] = got[0]
            else:
                by.pop(d, None)
        op['matched'] = [by[d] for d in sorted(by, key=lambda d: (d is None, d or ''))]
    return ops


def _found_in(ws, op: Dict[str, Any], doc_id: str) -> List[Dict[str, Any]]:
    """What a rule resolves to in one document now, read once a turn."""
    held = ws.__dict__.setdefault('_rule_found_in', {})
    key = (rules.fingerprint_args({k: v for k, v in op.items() if k in ('kind', 'field', 'pattern', 'replacement',
                                                                         'regex', 'whole', 'case_sensitive',
                                                                         'document_id', 'fields')}), doc_id)
    if key not in held:
        if op['kind'] == 'replace_scope':
            from .bulk import REPLACE_MAX, changes, matches, replace_ops, spec_of
            spec, rep = spec_of(op)
            held[key] = replace_ops(changes(matches(ws.corpus, op['field'], spec, doc_id, REPLACE_MAX),
                                            op['field'], rep), op['field'])
        else:
            held[key] = scope_found(ws, op)
    return held[key]
