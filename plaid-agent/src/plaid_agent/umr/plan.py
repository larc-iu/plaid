"""Applying an approved UMR plan.

The mechanics are :mod:`plaid_agent.core.plan`: batching against the server's
cap, counting what was committed so a failure part-way can say how far it got,
and the provenance an approval writes. What is here is the ops themselves,
each declared once in :data:`KIND` (see :mod:`plaid_agent.core.opkind`).

**One batch.** A node is its anchor token and the concept span over it, the
span naming the anchor by the id the plan makes it under (``Batcher.new_id``),
and an edge or a triple names a new node's span the same way, so a plan is
written whole or not at all. Only a plan past the batch's budget goes in
several, and a write in a later one names the same id.
"""

import re
from collections import Counter
from dataclasses import replace as dc_replace
from functools import lru_cache
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Tuple

from plaid_client import metadata_ops

from ..core import guidelines as _guidelines
from ..core import opkind as ok
from ..core import rules, work
from ..core.opkind import OpKind
from ..core.java_regex import matcher
from ..core.plan import (run_plan, Minter, PlanError, Resolution, Stamps, TrackingBatcher, docs_of_op,
                         document_names, executed, executing, summarize_plan)
from .project import load_document, node_ref, with_attribute
from ..core.tools import ValueRefusal

UMR = 'umr'

# The second pass: edges and triples, queued after every new node, whose span
# they may name.
LINKS = 'links'

#: Every pass ``_execute`` runs, which is the whole list a kind may be staged
#: for. A kind declared outside them belongs to no pass: each pass would skip
#: it, nothing would count it, and the operation label would say it was
#: applied.
STAGES = (ok.BATCH, LINKS)


# --- the executor's shared state ---------------------------------------------

class Context:
    """What one run of the executor carries between its passes."""

    def __init__(self, client, project, ops, stamps: Stamps, counts: Counter,
                 notes: List[str], b: TrackingBatcher):
        self.client = client
        self.project = project
        self.ops = ops
        self.stamps = stamps
        self.stamp = stamps.stamp
        self.restamp = stamps.restamp
        self.counts = counts
        self.notes = notes
        self.b = b
        # (document, variable) -> the id of the new node's concept span.
        self.span_at: Dict[tuple, str] = {}
        # (document, sentence token) -> the record a triple between two
        # constants is listed in: its id and the list as written so far.
        self.records: Dict[tuple, Dict[str, Any]] = {}
        # document -> its constants as they stand now: var -> concept span id.
        self._constants: Dict[str, Dict[str, str]] = {}
        # document -> the metadata of its spans and relations by id, as
        # stored when the plan is applied (``metadata_now``).
        self._metadata: Dict[str, Dict[str, Dict[str, Any]]] = {}

    def metadata_now(self, document_id: str, entity_id: str) -> Dict[str, Any]:
        """The stored metadata of a span or relation, read once per
        document, which an edit stamp is worked out from as the editor works
        it out from the node it holds. Empty for one the plan makes."""
        if document_id not in self._metadata:
            raw = self.client.documents.get(document_id, include_body=True)
            found: Dict[str, Dict[str, Any]] = {}
            for tl in raw.get('text_layers') or []:
                for layer in tl.get('token_layers') or []:
                    for sl in layer.get('span_layers') or []:
                        for s in sl.get('spans') or []:
                            found[s['id']] = s.get('metadata') or {}
                        for rl in sl.get('relation_layers') or []:
                            for r in rl.get('relations') or []:
                                found[r['id']] = r.get('metadata') or {}
            self._metadata[document_id] = found
        return self._metadata[document_id].get(entity_id) or {}

    def edit_stamp_ops(self, op, entity_id: str) -> List[Dict[str, Any]]:
        """The editor's edit stamp for a structural change of a node or an
        edge (``Stamps.edit_stamp``): a verifier's approval confirms machine
        or contributed work and leaves a person's alone, a contributor's
        makes it theirs, and "Approve as unverified" writes none, so a
        person's node never becomes replaceable machine work."""
        resource = 'relations' if entity_id == op.get('relation_id') else 'spans'
        held = self.b.held_now(resource, entity_id, self.metadata_now(op['document_id'], entity_id))
        stamp = self.stamps.edit_stamp(held)
        return metadata_ops(stamp) if stamp else []

    def constant_now(self, document_id: str, var: str) -> Optional[str]:
        """The span of the constant ``var`` the document holds now, or None.
        Read once per document, when the plan first makes a constant in it.
        A plan applied with no project to read it by (a test's) reads nothing."""
        if self.project is None:
            return None
        if document_id not in self._constants:
            doc = load_document(self.client, self.project, document_id)
            self._constants[document_id] = {c.var: c.id for c in doc.constants}
        return self._constants[document_id].get(var)

    def end_of(self, op: Dict[str, Any], side: str):
        """One end of an edge or a triple: the span it already has, or the
        one this plan is creating for that variable."""
        known = op.get(f'{side}_span_id')
        if known:
            return known
        var = op.get(f'{side}_var')
        found = self.span_at.get((op['document_id'], var))
        if not found:
            raise ValueRefusal(f'{op.get("label") or "an edge"}: no node {var} to hang it on', kind='not-found')
        return found


# --- what each kind does ------------------------------------------------------

def _apply_delete_node(ctx: Context, op) -> int:
    """Deleting a node's anchor tokens takes the concept span and every
    relation on it with them, which is the server's cascade and the same write
    the editor makes."""
    ids = list(op.get('token_ids') or [])
    if not ids:
        return 0
    ctx.b.add(lambda batch, i=ids: batch.tokens.bulk_delete(i), weight=len(ids))
    return 1


def _apply_delete_relation(ctx: Context, op) -> int:
    ctx.b.add(lambda batch, i=op['relation_id']: batch.relations.delete(i))
    return 1


def _apply_set_concept(ctx: Context, op) -> int:
    """The new concept, restamped. A node picked from a vocabulary entry
    forgets it (``umr_unset``, the app's ``entryRecord(null)``), since the
    concept is no longer the entry's."""
    ops = metadata_ops(ctx.restamp())
    ops += [{'op': 'delete', 'path': [UMR, k]} for k in op.get('umr_unset') or ()]
    ctx.b.update('spans', op['span_id'], value=op['concept'], metadata=ops)
    return 1


def _apply_span_meta(ctx: Context, op) -> int:
    """The keys of a node's ``umr`` metadata an op changes: ``umr_unset`` are
    deleted and ``umr_set`` are written, each by its own path, so the rest of
    the namespace stays. Two ops on one node in a plan (its attributes and its
    root mark, which can arrive from a graph diff and an attribute scope) each
    touch only their own key and cannot undo each other. An attribute set a
    reorder only renumbers (``renumber``) carries no stamp, so an untouched
    machine attribute stays unverified, as the app writes it. Any other
    change carries the editor's edit stamp (``Context.edit_stamp_ops``), as
    the canvas stamps a root mark, an attribute or a rename."""
    ops = [] if op.get('renumber') else ctx.edit_stamp_ops(op, op['span_id'])
    ops += [{'op': 'delete', 'path': [UMR, k]} for k in op.get('umr_unset') or ()]
    ops += [{'op': 'set', 'path': [UMR, k], 'value': v} for k, v in (op.get('umr_set') or {}).items()]
    ctx.b.update('spans', op['span_id'], metadata=ops)
    return 1


def _apply_set_edge_order(ctx: Context, op) -> int:
    """An edge's new place among its node's children. A move (``moved``)
    carries the editor's edit stamp, as a move on the canvas does. A renumber,
    a place that changed only because a child before it came or went, carries
    none, so an untouched machine edge stays unverified."""
    ops = [{'op': 'set', 'path': [UMR, 'order'], 'value': op['order']}]
    if op.get('moved'):
        ops += ctx.edit_stamp_ops(op, op['relation_id'])
    ctx.b.update('relations', op['relation_id'], metadata=ops)
    return 1


def _node_anchors(op) -> List[Tuple[Optional[str], str]]:
    """A new node's anchor is its sentence's extent, read from the sentence
    when the plan is applied. A constant's point at the text's start belongs
    to no sentence."""
    if op.get('constant') or not op.get('sentence_id'):
        return []
    return [(None, op['sentence_id'])]


def _apply_create_node(ctx: Context, op) -> int:
    """The anchor token and the concept span over it, in one batch: the span
    names the anchor by the id the plan makes it under. Written in two
    batches, a failure or a lost answer between them left anchors with no
    node, which the editor's repair deleted on someone's next open, under
    their name.

    A node made here is aligned to no word, so its anchor stands over the
    WHOLE of its sentence, exactly as the editor makes one before a person
    anchors it to words (``UmrDocument.piecesFor``). It stood on a point at
    the sentence's start until ``c6313696``: core deletes a zero-width token
    a deletion spans, so an edit in another app that joined two sentences took
    the node with it. A constant belongs to no sentence and keeps its point at
    the text's start, which is what the editor gives one.

    A node of a graph kept as text that the file's alignment block aligned
    to words (``pieces``, diff.py ``_kept_pieces``) stands on those words and
    its hold, from where they begin to the sentence's end (``holdFor`` in
    plaid-umr's sentenceGraph.js), and records the words (``words``), as the
    app's applyPenman makes it.

    A constant the document has gained since the plan was made (on the
    canvas, or by another plan) is the one the plan's triples hang on, and
    no second is made: constants are judged by name, so a document never
    has two (plaid-umr's umrRebase.js, H2-10-1)."""
    begin = op.get('begin') or 0
    end = op.get('end') or begin
    meta: Dict[str, Any] = {'var': op['var'], 'attrs': list(op.get('attrs') or [])}
    if op.get('constant'):
        meta['constant'] = True
    if op.get('root'):
        meta['root'] = True
    pieces = [{'begin': p['begin'], 'end': p['end']} for p in op.get('pieces') or ()]
    if pieces:
        meta['words'] = list(op.get('words') or [])
        pieces.append({'begin': min(p['begin'] for p in pieces), 'end': end,
                       'metadata': {UMR: {'hold': True}}})
    else:
        pieces = [{'begin': begin, 'end': end}]
        # A node aligned to no word records its sentence, as the editor
        # does: the record is what says so, and the anchor stands over the
        # whole sentence, so an edit to the text around it resizes the
        # anchor rather than taking the node with it.
        if op.get('sentence_id') and not op.get('constant'):
            meta['sentence'] = op['sentence_id']

    anchors = [ctx.b.new_id() for _ in pieces]
    span = ctx.b.new_id()
    # Asked once the ids are drawn, so the rows made after it are named as on
    # a first send, and a resend finds the constant its first send made.
    if op.get('constant'):
        there = ctx.constant_now(op['document_id'], op['var'])
        if there:
            ctx.span_at[(op['document_id'], op['var'])] = there
            if there != span:
                ctx.notes.append(f'the constant {op["var"]} was already in the document, so it was not added again')
            return 0

    def queue(batch, o=op, m=meta):
        batch.tokens.bulk_create([{'token_layer_id': o['node_layer_id'], 'text': o['text_id'], **p, 'id': a}
                                  for p, a in zip(pieces, anchors)])
        batch.spans.create(o['concept_layer_id'], anchors, o.get('concept') or '',
                           {**ctx.stamp(), UMR: m}, id=span)

    ctx.b.add(queue, weight=1 + len(anchors), count=2)
    ctx.span_at[(op['document_id'], op['var'])] = span
    return 1


def _apply_create_edge(ctx: Context, op) -> int:
    ctx.b.add(lambda batch, o=op: batch.relations.create(
        o['relation_layer_id'], ctx.end_of(o, 'source'), ctx.end_of(o, 'target'),
        o['role'], {**ctx.stamp(), UMR: {'order': o.get('order') or 0}}, id=ctx.b.new_id()))
    return 1


def _apply_create_triple(ctx: Context, op) -> int:
    """A triple between two constants is listed in the record of the sentence
    whose block writes it, in the batch that makes it, as the editor does: the
    record's whole list as the plan read it, with every triple this plan has
    added to it so far, or a new record over the sentence when it has none.

    A relation a graph kept as text held by name, made real by a mend
    (``held``), is stored as the import stores a triple, with no stamp: it
    is the file's, not the approver's (the app's ``_heldResolved``)."""
    meta: Dict[str, Any] = {'group': op['group']}
    stamp = {} if op.get('held') else ctx.stamp()
    triple = ctx.b.new_id()

    def queue(batch, o=op):
        batch.relations.create(
            o['document_graph_layer_id'], ctx.end_of(o, 'source'),
            ctx.end_of(o, 'target'), o['rel'], {**stamp, UMR: meta}, id=triple)
        if 'record_triples' not in o:
            return
        key = (o['document_id'], o.get('sentence_id'))
        record = ctx.records.get(key)
        if record is None:
            record = {'id': o.get('record_id'), 'triples': list(o['record_triples'])}
            ctx.records[key] = record
        record['triples'].append(triple)
        if record['id']:
            batch.tokens.patch_metadata(record['id'], [
                {'op': 'set', 'path': [UMR, 'triples'], 'value': list(record['triples'])}])
        else:
            record['id'] = ctx.b.new_id()
            batch.tokens.bulk_create([{
                'id': record['id'], 'token_layer_id': o['node_layer_id'],
                'text': o['text_id'], 'begin': o['begin'], 'end': o['end'],
                'metadata': {UMR: {'triples': list(record['triples'])}}}])

    ctx.b.add(queue, count=2 if 'record_triples' in op else 1)
    return 1


def _apply_set_record(ctx: Context, op) -> int:
    """The keys of a sentence record's ``umr`` metadata an apply changes (the
    relations it holds by name, the graph it kept as text), each by its own
    path, unstamped: a record is no one's annotation."""
    ops = [{'op': 'delete', 'path': [UMR, k]} for k in op.get('umr_unset') or ()]
    ops += [{'op': 'set', 'path': [UMR, k], 'value': v} for k, v in (op.get('umr_set') or {}).items()]
    ctx.b.update('tokens', op['record_id'], metadata=ops)
    return 1


def _record_anchors(op) -> List[Tuple[Optional[str], str]]:
    """A new record stands over its sentence, read from the sentence when the
    plan is applied."""
    if 'record_triples' not in op or op.get('record_id') or not op.get('sentence_id'):
        return []
    return [(None, op['sentence_id'])]


# --- what a scope stands for --------------------------------------------------
#
# A scope is stored as the predicate the model gave and resolved to per-node
# ops at approval, reading the document NOW. Each kind declares its own
# resolver beside everything else it declares, and `resolve_scopes` runs them
# without naming one.

def concept_matches(op: Dict[str, Any], concept: str) -> bool:
    """Whether a node's concept is one this scope names. The pattern is stored
    as the model wrote it, so the preview and the resolution read it the same
    way."""
    pattern = op.get('concept') or ''
    if not pattern:
        return False
    return _matcher(pattern, not op.get('regex'), not op.get('case_sensitive'), bool(op.get('whole')))(concept)


@lru_cache(maxsize=64)
def _matcher(pattern: str, literal: bool, case_insensitive: bool, whole: bool):
    """A scope's pattern compiled once, not once a node: compiling one that
    ignores case folds every character class, about 17 ms, and a document of
    1,400 nodes asked it of each."""
    return matcher(pattern, literal=literal, case_insensitive=case_insensitive, whole=whole)


def holds(node, rel: str) -> List[str]:
    """The values ``node`` holds under ``rel``, in its own order."""
    return [str(a.get('value')) for a in node.attrs if a.get('rel') == rel]


def placed_key(attrs) -> list:
    """Attributes with their places, in place order, for comparing two sets:
    the list itself may hold them in any sequence."""
    return sorted((a.get('order') or 0, str(a.get('rel')), str(a.get('value'))) for a in attrs)


def attrs_scope_targets(doc, op: Dict[str, Any]):
    """The nodes in ``doc`` this scope changes, with the attributes each ends
    up with. One reader, because the tool previews the count on the card and
    the resolver stages the changes, and the two have to mean the same set.

    A scope that SETS a value leaves a node that already has the attribute
    alone unless the op says ``overwrite`` (ruling umr-assist-where-missing),
    so "add :aspect where missing" can never replace a value a person chose.
    A scope that removes the attribute acts on the nodes that have it."""
    rel, value = op.get('rel') or '', op.get('value') or ''
    for s in doc.sentences:
        for node in s.nodes:
            if node.constant or not concept_matches(op, node.concept):
                continue
            if value and not op.get('overwrite') and holds(node, rel):
                continue
            placed = with_attribute(node, rel, value)
            if placed_key(node.attrs) == placed_key(placed):
                continue
            yield s, node, placed


def attrs_scope_held(doc, op: Dict[str, Any]) -> List[Tuple[Any, Any]]:
    """The (sentence, node) pairs the scope's concept matches that already
    have its attribute, and so are left alone when it does not overwrite."""
    rel = op.get('rel') or ''
    return [(s, node) for s in doc.sentences for node in s.nodes
            if not node.constant and concept_matches(op, node.concept) and holds(node, rel)]


def replacing_phrase(targets, rel: str) -> str:
    """What a scope's targets held under ``rel`` before it, counted by value,
    most common first: "process on 5, state on 2". Empty when none of them
    held it, so a scope that only adds says nothing here."""
    counts: Counter = Counter()
    for _s, node, _placed in targets:
        was = holds(node, rel)
        if was:
            counts[' '.join(was)] += 1
    return ', '.join(f'{v} on {n}' for v, n in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])))


def attr_line(attrs) -> str:
    """A node's attributes as one line, ``:aspect state :polarity -``, empty
    for none. A set_attrs change carries it (``attr_line``) so a settled plan
    keeps what the attributes became (``proposed``), where its ``attrs`` list
    is not kept."""
    return ' '.join(f'{a.get("rel")} {a.get("value")}' for a in attrs or [])


def _resolve_attrs_scope(res: Resolution, op):
    """One ``set_attrs`` per node the scope changes. Each carries what it
    found (``rules.AS_FOUND``: its concept and what it holds under the
    attribute, before and after) for
    the digest the scope was staged with (core/rules.py), and is flagged
    (``work.FLAG``) where it takes a value from a person's node, as
    ``tools._replaced_attrs`` counts it."""
    did = op['document_id']
    doc = res.document(did)
    rel, value = op.get('rel') or '', op.get('value') or ''
    index = None
    for s, node, placed in attrs_scope_targets(doc, op):
        shown = f'{rel} {value}' if value else f'{rel} removed'
        kept = {(a.get('rel'), str(a.get('value'))) for a in placed}
        lost = any((a.get('rel'), str(a.get('value'))) not in kept for a in node.attrs)
        if lost and index is None:
            index = work.entity_index(doc)
        flag = {work.FLAG: 1} if lost and work.protected(index.get(node.id)) else {}
        yield {'kind': 'set_attrs', 'document_id': did, 'ref': node_ref(s, node),
               'sentence': s.index, 'sentence_id': s.id, 'span_id': node.id, 'var': node.var,
               'attrs': placed, 'attr_line': attr_line(placed), 'umr_set': {'attrs': placed},
               'label': f'{node.var}: {shown}', SCOPE_CHANGE: [rel, value],
               rules.AS_FOUND: f'{node.concept} {rel} {" ".join(holds(node, rel))} → {value}', **flag}


#: On a ``set_attrs`` a rule resolved to, the one attribute the rule changes,
#: ``[rel, value]`` (an empty value removes it), so a later rule over the same
#: node can make its change over the list the earlier one leaves
#: (:func:`later_rule_over_earlier`).
SCOPE_CHANGE = 'scope_change'


def later_rule_over_earlier(res: Resolution, ops: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """``ops`` as approval resolved them, where two rules set attributes on
    one node: the later one's change made over the list the earlier one
    leaves, and written once, by the later one, as igt's ``later_rule_wins``
    has it. Each rule read the stored node and wrote its whole attribute list,
    so the last list written dropped the earlier rule's attribute
    (``:refer-person 3rd`` then ``:polarity -`` on every dog wrote only
    ``:polarity``), though the card showed both."""
    out: List[Dict[str, Any]] = []
    at: Dict[str, int] = {}
    gone: set = set()
    for op in ops:
        change = op.get(SCOPE_CHANGE)
        if op.get('kind') != 'set_attrs' or change is None:
            out.append(op)
            continue
        i = at.get(op['span_id'])
        if i is not None:
            was = out[i]
            node = res.document(op['document_id']).nodes_by_id[op['span_id']]
            placed = with_attribute(dc_replace(node, attrs=was['attrs']), *change)
            flag = max(int(was.get(work.FLAG) or 0), int(op.get(work.FLAG) or 0))
            op = {**op, 'attrs': placed, 'attr_line': attr_line(placed), 'umr_set': {'attrs': placed},
                  **({work.FLAG: flag} if flag else {})}
            gone.add(i)
        at[op['span_id']] = len(out)
        out.append(op)
    return [op for i, op in enumerate(out) if i not in gone]


def matched(found: List[Dict[str, Any]]) -> List[list]:
    """What a scope resolved to, as its digest (`core.rules.matched`)."""
    return rules.matched(KIND, found, lambda o: o.get('document_id'), lambda o: int(o.get(work.FLAG) or 0))


def _attrs_scope_summary(op, n):
    """A scope counts as the attribute sets its preview found, so the approval
    line says how many nodes it stands for rather than one scope."""
    return [(_ATTRS, n)]


# --- what a group of like ops reads as ----------------------------------------

def _labels_phrase(lines, limit: int = 8) -> str:
    shown = ', '.join(lines[:limit])
    return shown + (f', … {len(lines) - limit} more' if len(lines) > limit else '')


def _kind_label(verb: str, noun: Tuple[str, str], drop: str = ''):
    """A folded group's line, saying what the group does and naming each
    member by its own line, so it still names each node and its concept:
    "remove 20 nodes: (s3a2 / about), (s3d / date-entity), …". One generic
    line for every kind hid that a group was twenty deletions. ``drop`` is
    the verb every member's line starts with, said once for the group."""
    def label(first, members) -> str:
        n = len(members)
        lines = []
        for m in members:
            line = m.get('label') or m.get('ref') or ''
            lines.append(line[len(drop):] if drop and line.startswith(drop) else line)
        return f'{verb} {n} {noun[0] if n == 1 else noun[1]}: {_labels_phrase(lines)}'
    return label


_CASCADE = re.compile(r' and (\d+) document-level relations?$')


def _delete_nodes_label(first, members) -> str:
    """A group of node deletions. Each member's line may end with the
    document-level relations its cascade takes ("remove (s1d / dog) and 2
    document-level relations"), a loss the reader cannot see on the canvas,
    so the group says so once instead of after every node. Without a number:
    a relation between two of the deleted nodes is on both lines, so a sum
    would count it twice."""
    lines, cascades = [], False
    for m in members:
        line = m.get('label') or m.get('ref') or ''
        if line.startswith('remove '):
            line = line[len('remove '):]
        found = _CASCADE.search(line)
        if found:
            cascades = True
            line = line[:found.start()]
        lines.append(line)
    n = len(members)
    head = f'remove {n} node{"" if n == 1 else "s"}'
    if cascades:
        head += ' and their document-level relations'
    return f'{head}: {_labels_phrase(lines)}'


# --- the registry --------------------------------------------------------------

_NODE = ('node', 'nodes')
_EDGE = ('relation', 'relations')
_TRIPLE = ('document-level relation', 'document-level relations')
_CONCEPT = ('concept', 'concepts')
_ATTRS = ('attribute set', 'attribute sets')
_ROOT = ('root', 'roots')

# The workspace a kind's ``replaces`` reads, named for the annotations only:
# it imports this module.
if TYPE_CHECKING:
    from .project import GNode
    from .tools import Workspace


# --- whose work a change replaces -----------------------------------------------
#
# What each kind rewrites or removes, for the card's "replace accepted work"
# line (core/work.py). A node's provenance sits on its concept span, an edge's
# and a triple's on the relation.

def _node_of(ws: 'Workspace', op: Dict[str, Any]) -> Optional['GNode']:
    doc = ws._docs.get(op.get('document_id'))
    return doc.nodes_by_id.get(op.get('span_id')) if doc is not None else None


def _replaced_attrs(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    """A node's attributes are its work only where a value it held goes or
    changes: adding one beside them replaces nothing."""
    node = _node_of(ws, op)
    if node is None:
        return []
    kept = {(a.get('rel'), str(a.get('value'))) for a in op.get('attrs') or []}
    lost = [a for a in node.attrs if (a.get('rel'), str(a.get('value'))) not in kept]
    return [node.id] if lost else []


def _replaces_set_concept(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('span_id')]


# A new name over the one a person gave the node.
def _replaces_rename_node(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('span_id')]


def _replaces_unset_root(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('span_id')]


def _replaces_delete_node(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('span_id')] + list(op.get('relation_ids') or [])


def _replaces_delete_edge(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('relation_id')]


def _replaces_set_edge_order(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('relation_id')]


def _replaces_delete_triple(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('relation_id')]


KIND = ok.registry([
    # The project's annotation manual. Shared with the other apps: a guideline
    # has the same shape whatever the project annotates.
    *_guidelines.kinds(OpKind),
    # What a node delete really removes: the concept span, the anchor tokens
    # the write names, and the cascade the server runs over them (every edge
    # and every document-level triple on the node). All of it is declared, so
    # a plan that also touches one of those relations is refused as it is
    # built instead of failing the batch the user approved.
    OpKind('delete_node', ('removed node', 'removed nodes'), replaces=_replaces_delete_node,
           required=('token_ids',),
           apply=_apply_delete_node,
           target=lambda op: ('node', op.get('span_id')),
           deletes=lambda op: [op.get('span_id')] + list(op.get('relation_ids') or []),
           deletes_tokens=lambda op: list(op.get('token_ids') or []),
           compact_each=('span_id', 'token_ids', 'relation_ids', 'var', 'ref', 'label'),
           compact_label=_delete_nodes_label, stamped=False),
    # `relation_id` is named as something the op NEEDS as well as something it
    # removes: a single relation delete of an id already gone is a 404 that
    # takes its whole batch with it, so a plan holding this and a node delete
    # that cascades the same relation is refused in either order (the pair
    # staged happily before, and one of the two orders failed at approval).
    OpKind('delete_edge', ('removed relation', 'removed relations'), replaces=_replaces_delete_edge,
           required=('relation_id',),
           apply=_apply_delete_relation,
           target=lambda op: ('edge-gone', op.get('relation_id')),
           token_keys=('relation_id',),
           deletes=lambda op: [op['relation_id']],
           compact_each=('relation_id', 'source', 'target', 'ref', 'label'),
           compact_label=_kind_label('remove', ('relation', 'relations'), drop='remove '), stamped=False),
    OpKind('delete_triple', ('removed document-level relation',
                             'removed document-level relations'), replaces=_replaces_delete_triple,
           required=('relation_id',), apply=_apply_delete_relation,
           target=lambda op: ('triple-gone', op.get('relation_id')),
           token_keys=('relation_id',),
           deletes=lambda op: [op['relation_id']], stamped=False),
    OpKind('set_concept', _CONCEPT, replaces=_replaces_set_concept,
           required=('span_id',), apply=_apply_set_concept,
           target=lambda op: ('concept', op.get('span_id')), token_keys=('span_id',),
           compact_each=('span_id', 'var', 'concept', 'umr_unset', 'ref', 'label'),
           compact_label=_kind_label('change', ('concept', 'concepts'))),
    OpKind('set_attrs', _ATTRS, replaces=_replaced_attrs, required=('span_id',), apply=_apply_span_meta,
           target=lambda op: ('attrs', op.get('span_id')), token_keys=('span_id',),
           compact_each=('span_id', 'var', 'attrs', 'attr_line', 'umr_set', 'renumber', 'ref', 'label'),
           compact_label=_kind_label('set attributes on', ('node', 'nodes'))),
    # A variable typed over in a graph text and read as a rename: the new name
    # written on the node itself, as Text mode writes it, so the node keeps its
    # anchor, its edges and its document-level relations.
    OpKind('rename_node', ('renamed node', 'renamed nodes'), replaces=_replaces_rename_node,
           required=('span_id', 'var'),
           apply=_apply_span_meta,
           target=lambda op: ('var', op.get('span_id')), token_keys=('span_id',),
           compact_each=('span_id', 'var', 'from_var', 'umr_set', 'ref', 'label'),
           compact_label=_kind_label('rename', _NODE, drop='rename ')),
    # A root mark put on a node takes nothing: the node that loses it is the
    # plan's unset_root.
    OpKind('set_root', _ROOT, replaces=None, required=('span_id',), apply=_apply_span_meta,
           target=lambda op: ('root-on', op.get('span_id')), token_keys=('span_id',)),
    OpKind('unset_root', _ROOT, replaces=_replaces_unset_root, required=('span_id',), apply=_apply_span_meta,
           target=lambda op: ('root-off', op.get('span_id')), token_keys=('span_id',)),
    OpKind('set_edge_order', ('relation order', 'relation orders'), replaces=_replaces_set_edge_order,
           required=('relation_id',),
           apply=_apply_set_edge_order, target=lambda op: ('order', op.get('relation_id')),
           token_keys=('relation_id',),
           compact_each=('relation_id', 'order', 'moved', 'ref', 'label'),
           compact_label=_kind_label('reorder', ('relation', 'relations'))),
    OpKind('create_node', _NODE, replaces=None,
           required=('var', 'node_layer_id', 'concept_layer_id', 'text_id'),
           apply=_apply_create_node,
           target=lambda op: ('new-node', op.get('document_id'), op.get('var')),
           compact_each=('var', 'concept', 'attrs', 'begin', 'end', 'pieces', 'words', 'root', 'ref', 'label'),
           compact_label=_kind_label('add', ('node', 'nodes'), drop='add '),
           # A node of a sentence stands over the whole of it, wherever an
           # edit before it has moved it since (core.fingerprint).
           extra={'anchors': _node_anchors}),
    OpKind('create_edge', _EDGE, replaces=None, stage=LINKS, required=('relation_layer_id', 'role'),
           apply=_apply_create_edge,
           target=lambda op: ('new-edge', op.get('document_id'), op.get('source_var'),
                              op.get('role'), op.get('target_var')),
           token_keys=('source_span_id', 'target_span_id'),
           compact_each=('source_var', 'target_var', 'role', 'order', 'source_span_id',
                         'target_span_id', 'ref', 'label'),
           compact_label=_kind_label('add', ('relation', 'relations'))),
    OpKind('create_triple', _TRIPLE, replaces=None, stage=LINKS,
           required=('document_graph_layer_id', 'rel', 'group'), apply=_apply_create_triple,
           target=lambda op: ('new-triple', op.get('document_id'), op.get('source_var'),
                              op.get('rel'), op.get('target_var')),
           token_keys=('source_span_id', 'target_span_id', 'record_id'),
           # A new record stands over the whole of its sentence, wherever an
           # edit before it has moved it since (core.fingerprint).
           extra={'anchors': _record_anchors}),
    # What an apply does to a sentence record: the relations a graph kept as
    # text holds by name follow a rename and go with a delete, and a mend of
    # the kept graph clears its text (the app's `_heldResolved`).
    OpKind('set_record', ('sentence record', 'sentence records'), replaces=None, required=('record_id',),
           apply=_apply_set_record, target=lambda op: ('record', op.get('record_id'), op.get('graph_of')),
           token_keys=('record_id',)),
    # One attribute over every node in a document whose concept matches,
    # stored as the predicate the model gave and resolved to one `set_attrs`
    # per node at approval, so the card carries one row rather than two
    # hundred and the values written are the ones in the document NOW.
    # Counted when it is staged, change by change (``work.COUNTED``).
    OpKind('attrs_scope', _ATTRS, replaces=None, stage=ok.RESOLVED, shape=ok.SCOPE,
           required=('document_id', 'concept', 'rel'), resolve=_resolve_attrs_scope,
           summary=_attrs_scope_summary,
           target=lambda op: ('attrs_scope', op.get('document_id'), op.get('concept'),
                              op.get('rel'))),
])

SCOPES = ok.scopes(KIND)
EXCLUSIVE_KINDS = ok.shaped(KIND, ok.EXCLUSIVE)
#: Kinds a graph replacement stages. Everything one ``apply_penman`` call
#: stages carries ``graph_of``, and the tools refuse a second call over the
#: same sentence.
GRAPH_KINDS = ('delete_node', 'delete_edge', 'rename_node', 'set_concept', 'set_attrs',
               'set_root', 'unset_root', 'set_edge_order', 'create_node', 'create_edge', 'set_record')


def graphs_of_op(op: Dict[str, Any]) -> set:
    """The sentence graphs an op rewrites, as ``document:sentence``."""
    return {op['graph_of']} if op.get('graph_of') else set()


def sentence_graph_key(op: Dict[str, Any]) -> str:
    """The sentence graph a single-node change belongs to, written the way
    ``graph_of`` is, so the two can be compared."""
    if op.get('document_id') and op.get('sentence'):
        return f'{op["document_id"]}:{op["sentence"]}'
    return ''


def validate_ops(ops: List[Dict[str, Any]]) -> None:
    """Reject a malformed plan BEFORE anything is written."""
    for i, op in enumerate(ops):
        spec = ok.kind_of(KIND, op, index=i)
        for key in spec.required:
            if not op.get(key):
                raise ValueError(f'op {i} ({spec.name}): missing {key}')
        if spec.shape == ok.EXCLUSIVE and len(ops) > 1:
            raise ValueRefusal(f'op {i + 1} ({spec.name}): a {spec.noun[0]} must be the only op '
                               f'in its plan', kind='conflict')
    # A sentence graph replaced by one call and changed by another. Whichever
    # was staged second was worked out against a graph the other replaces, so
    # its variables and its ids mean something else by the time it runs. The
    # tools refuse the pair in either order as the plan is built; this is the
    # backstop, because a plan that silently applied half of each is the worst
    # outcome here.
    # One call stages many ops over one graph, so what is counted is the
    # STAGING, not the ops: each call tags its ops with its own id.
    replaced = {key for op in ops for key in graphs_of_op(op)}
    stagings: Dict[str, set] = {}
    for op in ops:
        keys = graphs_of_op(op)
        if not keys and op.get('kind') in GRAPH_KINDS:
            # A change to one node of a graph another call replaces.
            keys = {k for k in [sentence_graph_key(op)] if k in replaced}
        for key in keys:
            stagings.setdefault(key, set()).add(op.get('staging') or '')
    crowded = sorted(k for k, v in stagings.items() if len(v) > 1)
    if crowded:
        raise ValueRefusal('this plan holds two separate changes to one sentence graph: '
                           + ', '.join(crowded), kind='conflict')
    # A change to something the plan deletes. The tools refuse the pair in
    # either order as it is staged; reaching here means the plan was built some
    # way neither covers.
    for op, doomed in zip(ops, ok.doomed_writes(KIND, ops)):
        # What the OTHER ops remove: an op never clashes with its own
        # deletion, since a delete of a relation names it so that a SECOND
        # delete of the same one is refused (ok.doomed_writes).
        if doomed:
            raise ValueRefusal(f'{op.get("label") or op.get("kind")}: this plan deletes what '
                               f'it writes to', kind='conflict')


def normalize_ops(ops: List[Dict[str, Any]]):
    """Drop ops a later op supersedes, and say so. Returns (ops, notes)."""
    return ok.supersede(KIND, ops)


def execute_plan(client, ops: List[Dict[str, Any]], *, source: str, label: str, project=None,
                 stamp_mode: str = 'verified', contributor: str = None, requester: Optional[str] = None,
                 detail: Optional[Dict[str, Any]] = None, seed: Optional[str] = None) -> Dict[str, int]:
    """Apply ``ops`` with ``client`` under one operation labelled ``label``.
    Per-kind counts of what was applied, plus ``notes``. ``detail`` is what
    the writes' provDetail names (see :class:`Stamps`). ``seed`` is the
    plan's id: every row the plan creates is named by an id drawn from it
    (:class:`Minter`), so a request sent again after its answer was lost
    names the same rows.
    Without one they are drawn from a fresh id. Raises :class:`PlanError`
    with the applied count if a later batch fails."""
    return run_plan(
        KIND, client, ops, source=source, stamp_mode=stamp_mode, contributor=contributor, detail=detail, seed=seed,
        validate=validate_ops, resolve=lambda o: resolve_scopes(client, project, o), normalize=normalize_ops,
        execute=lambda o, notes, stamps, ids, tracker: _execute(
            client, project, o, label=label, counts=Counter(), notes=notes, stamps=stamps, tracker=tracker,
            ids=ids))


def resolve_scopes(client, project, ops: List[Dict[str, Any]]):
    """The per-node ops a scope stands for, read from the document NOW.
    Returns (ops, notes).

    Each scope kind declares its own resolver and this dispatches on that, so
    a kind added later is resolved without being named here.

    A scope is a rule (core/rules.py): what it finds here is compared with
    what it found when it was staged, and the plan is refused whole when
    anything differs, so what is written is what the card counted. Nothing is
    written: this only reads, and a document that cannot be read refuses the
    whole plan before any batch opens.
    """
    notes: List[str] = []
    if not any(ok.resolver(KIND, op) for op in ops):
        return ops, notes
    if project is None:
        raise ValueError('a change over a whole document needs the project to read it with')
    keep = ok.named_beats_scope(KIND, ops, notes)
    name_of = document_names(client, project)

    def check(op, found):
        # A rule must find what it found when it was staged
        # (`core.rules.check_matched`): the plan is refused whole otherwise,
        # saying which change finds what now. A scope staged without a
        # digest is pinned to its document whole.
        if rules.is_rule(op):
            rules.check_matched(op, matched(found), name_of)
    res = Resolution(client, project, load_document)
    return ok.resolve_ops(KIND, res, ops, keep, check=check,
                          final=lambda out: later_rule_over_earlier(res, out)), notes


def _execute(client, project, ops, *, label, counts, notes, stamps: Stamps,
             tracker=None, ids: Optional[Minter] = None) -> Dict[str, int]:
    # An unknown kind, one that should have been resolved away, or one staged
    # for a pass that does not exist refuses before any pass runs, rather than
    # being written as nothing under a label saying it was applied.
    with executing(KIND, client, ops, STAGES, label, tracker=tracker, ids=ids, first=0) as b:
        ctx = Context(client, project, ops, stamps, counts, notes, b)

        # Deletes, values, metadata and every new node, then the relations,
        # which name a new node's span by its id: one batch, unless the
        # plan is past the batch's budget. Each op's writes are in one batch,
        # and it is finished as soon as they are queued, so a card row counts
        # as written once the batch holding them stood, whichever later batch
        # failed.
        ok.run_stage(KIND, ctx, ops, ok.BATCH, finish=lambda op: True)
        ok.run_stage(KIND, ctx, ops, LINKS, finish=lambda op: True)
        b.flush()
    return executed(counts, notes)


def summarize(ops: List[Dict[str, Any]]) -> str:
    """A plan in one phrase, for the audit label and the applied message. A
    rule is named in its own words (`core.rules.phrase`), as igt names its
    own, and everything else is counted by kind."""
    return summarize_plan(KIND, ops, count_of=ok.stored_count, common_first=True)


__all__ = ['KIND', 'STAGES', 'GRAPH_KINDS', 'SCOPES', 'EXCLUSIVE_KINDS', 'Context',
           'PlanError', 'Resolution', 'attrs_scope_held', 'attrs_scope_targets', 'concept_matches',
           'docs_of_op', 'holds', 'replacing_phrase',
           'graphs_of_op', 'execute_plan', 'normalize_ops', 'resolve_scopes',
           'sentence_graph_key', 'summarize', 'validate_ops']
