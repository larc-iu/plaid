"""What applying a PENMAN text to a sentence would change.

The rule is plaid-umr's own (``UmrDocument.planPenman``), and it is a rule
rather than a merge: **nodes are matched by variable and edges by role and
target**, so a variable that goes is a node deleted and one that arrives is a
node made, and changing an edge's role is a new edge and the old one goes.
Anything else would have to guess which of two edits a rewritten graph meant.

The text is the ROOT's graph, so only what the root reaches is the text's to
delete: a second fragment the text never showed stays where it is.

One variable typed over, where it is plainly the same node (the app's
``UmrDocument._renameIn``, ported as ``_rename_in``), is a rename, as Text
mode reads it: one ``rename_node`` op writes the new variable on the node, and
the rest of the plan reads the node by its new name. The node keeps its
anchor and words, its edges and its document-level relations.

The ops this returns are the plan's own, one per change, so the card the user
approves names each of them.

**Child order is not the text's to change unless asked** (``reorder``). The
order a node's children are written in is kept for export only (the canvas
draws by anchor order), and a model re-serializing a graph writes roles in
whatever order it likes. So by default a child already there keeps its place,
and a new one, attribute or relation, goes after everything, which is the rule
the editor writes by (``place_attributes``). Applying the text's positions
instead staged "s2e: :actor s2h moves to position 2" rows that nobody asked
for, most of them only because a sibling before them came or went. With
``reorder`` the text's order is applied as written, and a relation whose place
changes is a row of its own.
"""

import re
from typing import Any, Callable, Dict, List, Optional, Tuple

from plaid_client.workflows.umr import Graph, cycle_edges, parse_penman, words_under
from plaid_client.workflows.umr.graph import CYCLE_ROLES, next_order

from .plan import attr_line
from .project import Sentence, UmrDoc, UmrProject, attrs_change, penman_of, reachable_from_root


def _children(node) -> Tuple[List[dict], List[dict]]:
    """A parsed node's children split into attributes and edges, each keeping
    its place among the node's children (the order a write stores)."""
    attrs: List[dict] = []
    edges: List[dict] = []
    for order, child in enumerate(node.children):
        if child.kind == 'node':
            edges.append({'role': child.rel, 'target': child.value, 'order': order})
        else:
            attrs.append({'rel': child.rel, 'value': child.value, 'order': order})
    return attrs, edges


def _attr_key(attrs) -> str:
    return '\n'.join(f'{a.get("rel")} {a.get("value")}' for a in attrs)


def _placed_key(attrs) -> list:
    """Attributes with their places, in place order, for comparing two sets."""
    return sorted((a.get('order') or 0, str(a.get('rel')), str(a.get('value'))) for a in attrs)


def _keep_places(old, node, old_edge_order: Dict[str, int],
                 freed: Dict[str, List[int]]) -> Tuple[List[dict], Dict[str, int]]:
    """``node``'s attributes, and the order of each relation it adds, when the
    children ``old`` already has keep their places and new ones go after them
    all, in the order the text writes them. An attribute keeps its place when
    ``old`` has one of that relation (its value may change), as the editor
    places them. A relation to a child whose old relation the text drops
    (``freed``, by the child's variable) is a role change and takes that
    relation's place, as a relabel on the canvas does."""
    freed = {var: list(orders) for var, orders in freed.items()}
    free = [(a.get('rel'), a.get('order') or 0) for a in old.attrs]
    tail = next_order(old)
    attrs: List[dict] = []
    new_edges: Dict[str, int] = {}
    for child in node.children:
        if child.kind == 'node':
            key = f'{child.rel} {child.value}'
            if key not in old_edge_order and key not in new_edges:
                if freed.get(child.value):
                    new_edges[key] = freed[child.value].pop(0)
                else:
                    new_edges[key] = tail
                    tail += 1
            continue
        at = next((i for i, (rel, _o) in enumerate(free) if rel == child.rel), None)
        if at is None:
            order = tail
            tail += 1
        else:
            order = free.pop(at)[1]
        attrs.append({'rel': child.rel, 'value': child.value, 'order': order})
    return sorted(attrs, key=lambda a: a['order']), new_edges


def _order_differs(old, node, old_edge_order: Dict[str, int]) -> bool:
    """Whether the text writes the children ``old`` already has in another
    order than they are stored in. Only children on both sides count, so a
    child added or removed moves nothing here."""
    stored_attrs = sorted((a.get('order') or 0, a.get('rel')) for a in old.attrs)
    stored = sorted([(o, 'edge ' + key) for key, o in old_edge_order.items()]
                    + [(o, 'attr ' + str(rel)) for o, rel in stored_attrs])
    written = []
    for child in node.children:
        written.append(('edge ' if child.kind == 'node' else 'attr ') + (
            f'{child.rel} {child.value}' if child.kind == 'node' else str(child.rel)))
    both = set(written) & {k for _o, k in stored}
    return [k for k in written if k in both] != [k for _o, k in stored if k in both]


def _moved(old, old_edges, attrs: List[dict], edges: List[dict]) -> Callable[[str], bool]:
    """Whether a child kept on both sides changed its place among the
    children kept on both sides, by its word (``edge <role> <target>`` or
    ``attr <rel> <value>``). A place that changed only because a child before
    it came or went is a renumber, which is no one's edit, and one that changed
    because the kept children now stand in another order is a move, and the
    person's. plaid-umr's ``movedChild`` in ``UmrDocument.planPenman``."""
    def seq(children):
        return [word for _o, word in sorted(children, key=lambda c: c[0])]
    old_seq = seq([(e.order or 0, f'edge {key}') for e, key in old_edges]
                  + [(a.get('order') or 0, f'attr {a.get("rel")} {a.get("value")}') for a in old.attrs])
    next_seq = seq([(e['order'], f'edge {e["role"]} {e["target"]}') for e in edges]
                   + [(a['order'], f'attr {a["rel"]} {a["value"]}') for a in attrs])
    kept_old = [w for w in old_seq if w in set(next_seq)]
    kept_next = [w for w in next_seq if w in set(old_seq)]

    def moved(word: str) -> bool:
        return (kept_old.index(word) if word in kept_old else -1) != \
            (kept_next.index(word) if word in kept_next else -1)
    return moved


_RANGE = re.compile(r'^([0-9]+)-([0-9]+)$')


def read_alignment(block: str) -> Dict[str, List[Tuple[int, int]]]:
    """An alignment block (each line a variable, a colon and the word ranges
    it covers, 1-based and inclusive) as the ranges of each variable. A range
    that aligns to nothing (``0-0``, UMR 1.0's ``-1--1``) or cannot be read is
    left out. plaid-umr's ``readAlignment`` (format/umrFile.js), held to it by
    ``test_umr_alignment_mirror.py``."""
    out: Dict[str, List[Tuple[int, int]]] = {}
    for line in str(block or '').split('\n'):
        trimmed = line.strip()
        if not trimmed or trimmed.startswith('#') or ':' not in trimmed:
            continue
        variable, _, ranges = trimmed.partition(':')
        spans: List[Tuple[int, int]] = []
        for piece in ranges.split(','):
            found = _RANGE.match(piece.strip())
            if found and piece.strip() != '0-0':
                spans.append((int(found.group(1)), int(found.group(2))))
        out[variable.strip()] = spans
    return out


def _kept_pieces(sentence: Sentence) -> Callable[[str], Tuple[List[dict], List[str]]]:
    """For a sentence whose graph the import kept as text, the words its
    kept alignment block gives a variable, as anchor pieces, and the ids of
    those words, which an aligned node records (``umr.words``). None for a
    variable it aligns to nothing or does not name, or once the sentence has
    nodes, since the block is written no longer then. plaid-umr's
    ``keptPieces`` in ``UmrDocument.applyPenman``: mending the graph is the
    first time anything can be anchored to the block, and the mend clears it,
    so its words would be lost with it."""
    block = sentence.raw_alignment if not sentence.nodes else None
    ranges = read_alignment(block) if isinstance(block, str) else {}
    words = sentence.words

    def pieces(var: str) -> Tuple[List[dict], List[str]]:
        out = []
        for a, b in ranges.get(var, ()):
            if 1 <= a <= b <= len(words):
                out.append({'begin': words[a - 1].begin, 'end': words[b - 1].end})
        return out, words_under([(p['begin'], p['end']) for p in out], words)
    return pieces


class GraphDiff:
    """The ops a PENMAN text stands for, and what they add up to.
    ``order_kept`` names the nodes whose children the text writes in another
    order than they are stored in, when that order was not applied (no
    ``reorder``), so the tool can say so rather than let it pass unnoticed."""

    def __init__(self, ops: List[Dict[str, Any]], errors: List[str], order_kept: List[str] = None,
                 refused: Optional[str] = None):
        self.ops = ops
        self.errors = errors
        self.order_kept = order_kept or []
        #: Why a text that reads is refused all the same (a new edge that
        #: would close a cycle, a relation written twice), with no ops.
        self.refused = refused

    @property
    def changes(self) -> int:
        return len(self.ops)


#: A parent that is the node itself, in `_rename_in`'s parent sets. No
#: variable holds a bracket.
_SELF = '(self)'


def _rename_in(doc: UmrDoc, sentence: Sentence, parsed: Graph, written) -> Tuple[Any, str]:
    """The one node the text renames and its new variable, or ``(None, '')``.
    plaid-umr's ``UmrDocument._renameIn``: exactly one variable goes and one
    arrives, with the same concept, under the same parents by the same
    relations, or both the sentence's root."""
    gone = [n for n in sentence.nodes if n.id in written and n.var not in parsed.nodes]
    olds = {n.var for n in sentence.nodes}
    fresh = [v for v in parsed.nodes if v not in olds]
    if len(gone) != 1 or len(fresh) != 1:
        return None, ''
    node, to = gone[0], fresh[0]
    if parsed.nodes[to].concept != node.concept:
        return None, ''
    # A node that is its own parent (a `:quote` edge to itself) is written
    # under its own name on both sides, old and new, so it stands as one
    # placeholder that the rename does not change.
    old_parents = set()
    for e in node.into:
        source = doc.nodes_by_id.get(e.source)
        if source is not None and source.sentence == sentence.index:
            old_parents.add(f'{e.role} {_SELF if e.source == node.id else source.var}')
    new_parents = {f'{child.rel} {_SELF if v == to else v}'
                   for v, parent in parsed.nodes.items()
                   for child in parent.children if child.kind == 'node' and child.value == to}
    if old_parents != new_parents:
        return None, ''
    # A parentless node is the root or nothing: renaming the root is a
    # rename, renaming a loose fragment's head is a guess. An edge to itself
    # makes no node a parent.
    parents = [k for k in old_parents if not k.endswith(f' {_SELF}')]
    if not parents and not (node.root and parsed.root == to):
        return None, ''
    return node, to


def _held_after(doc: UmrDoc, ids: set, renames: Dict[str, str]) -> Callable[[list], Optional[list]]:
    """What a record's held list becomes once the nodes ``ids`` are renamed
    (``renames``, old name to new) or deleted (the others), or None when it
    stays. A relation naming a deleted node goes, one naming a renamed node
    follows it, and a name another node still has or a kept graph defines is
    left. plaid-umr's ``UmrDocument._heldAfter``."""
    names, still = set(), doc.kept_variables()
    for n in doc.nodes_by_id.values():
        if n.var:
            (names if n.id in ids else still).add(n.var)

    def goes(name):
        return name in names and name not in still

    def after(had):
        if not any(goes(h.get('source')) or goes(h.get('target')) for h in had):
            return None
        out = [{**h, 'source': renames.get(h.get('source')) if goes(h.get('source')) else h.get('source'),
                'target': renames.get(h.get('target')) if goes(h.get('target')) else h.get('target')}
               for h in had]
        return [h for h in out if h['source'] and h['target']]
    return after


def _planned_held(doc: UmrDoc, planned) -> Dict[str, list]:
    """Each record's held list as the plan's earlier changes leave it (the
    last ``set_record`` on it that writes or clears the list), by record id.
    A record the plan has not touched is read as stored."""
    out: Dict[str, list] = {}
    for op in planned:
        if op.get('kind') != 'set_record' or op.get('document_id') != doc.id:
            continue
        if 'held' in (op.get('umr_set') or {}):
            out[op['record_id']] = list(op['umr_set']['held'])
        elif 'held' in (op.get('umr_unset') or ()):
            out[op['record_id']] = []
    return out


def _held_resolved(doc: UmrDoc, sentence: Sentence, project: UmrProject, ops: List[Dict[str, Any]],
                   id_by_var: Dict[str, str], gone_ids: set, renamed, renamed_to: str,
                   planned=()) -> List[Dict[str, Any]]:
    """What the apply does to the relations held by name (plaid-umr's
    ``UmrDocument._heldResolved``): a triple for each held relation the apply
    gives a new node to stand on, and a ``set_record`` per record whose list
    changes. ``id_by_var`` is the sentence's names after the apply, without
    its new nodes, which the executor knows by variable.

    ``planned`` are the plan's ops so far. A held list another apply in this
    plan already changed (a node of another sentence renamed or deleted) is
    read as that apply leaves it, and a node it renamed answers to its new
    name: each apply read the stored list, and the second whole list written
    undid the first's change. A node an earlier op of the plan makes (another
    kept graph mended, a constant added) is an end a held relation can stand
    on, named by its variable as this apply's own new nodes are, as the app's
    second apply finds the node its first made."""
    fresh = {op['var'] for op in ops if op['kind'] == 'create_node'}
    # This apply's new nodes, and the plan's earlier ones: the executor knows
    # each by its variable.
    by_var = fresh | {op['var'] for op in planned
                      if op.get('kind') == 'create_node' and op.get('document_id') == doc.id}
    elsewhere: Dict[str, str] = {}
    for n in doc.nodes_by_id.values():
        if n.sentence != sentence.index and n.id not in gone_ids and n.var:
            elsewhere.setdefault(n.var, n.id)
    for op in planned:
        if op.get('kind') == 'rename_node' and op.get('document_id') == doc.id:
            elsewhere[op['var']] = op['span_id']
    planned_held = _planned_held(doc, planned)

    def id_of(name):
        constant = doc.constant(name)
        return id_by_var.get(name) or elsewhere.get(name) or (constant.id if constant else None)

    ids = set(gone_ids) | ({renamed.id} if renamed is not None else set())
    after = _held_after(doc, ids, {renamed.var: renamed_to} if renamed is not None else {})
    triples: List[Dict[str, Any]] = []
    records: List[Dict[str, Any]] = []
    # Every record, a joined sentence's other records too, as the app reads
    # graph.records.
    for r in doc.records:
        s = doc.sentences[r.sentence - 1]
        if r.id in planned_held:
            had = planned_held[r.id]
        else:
            had = list(r.record['held']) if isinstance(r.record.get('held'), list) else []
        followed = after(had)
        held = had if followed is None else followed
        umr_set: Dict[str, Any] = {}
        unset: List[str] = []
        if not held:
            if had:
                unset.append('held')
        elif fresh:
            keep = []
            for h in held:
                ends = {side: h[side] if h[side] in fresh else
                        id_of(h[side]) or (h[side] if h[side] in by_var else None)
                        for side in ('source', 'target')}
                if not all(ends.values()) or not (h['source'] in fresh or h['target'] in fresh):
                    keep.append(h)
                    continue
                # `held`: stored as the import stores a triple, unstamped,
                # since it is the file's relation and not the approver's.
                op = {'kind': 'create_triple', 'document_id': doc.id,
                      'document_graph_layer_id': project.document_graph_layer_id,
                      'source_var': h['source'], 'target_var': h['target'], 'rel': h['rel'],
                      'group': h.get('group'), 'held': True, 'ref': f's{sentence.number}.{h["source"]}',
                      'label': f'({h["source"]} {h["rel"]} {h["target"]})'}
                for side in ('source', 'target'):
                    if ends[side] != h[side]:
                        op[f'{side}_span_id'] = ends[side]
                triples.append(op)
            if len(keep) != len(had) or followed is not None:
                if keep:
                    umr_set['held'] = keep
                else:
                    unset.append('held')
        elif followed is not None:
            umr_set['held'] = held
        # The graph kept as text, mended: its text is no longer what is kept.
        if (r.own and s is sentence and fresh and not sentence.nodes
                and isinstance(sentence.raw_graph, str)):
            unset += ['rawGraph', 'rawAlignment']
        if umr_set or unset:
            records.append({'kind': 'set_record', 'document_id': doc.id, 'record_id': r.id,
                            'ref': f's{s.number}', 'umr_set': umr_set, 'umr_unset': unset,
                            'label': (f's{s.number}: the graph kept as text is replaced'
                                      if 'rawGraph' in unset else
                                      f's{s.number}: the relations it holds by name follow the graph')})
    return triples + records


def plan_penman(doc: UmrDoc, sentence: Sentence, text: str, project: UmrProject,
                reorder: bool = False, planned=()) -> GraphDiff:
    """The plan ops that would make ``sentence``'s graph the one ``text``
    writes. ``errors`` is non-empty when the text does not parse, and the ops
    are then empty. ``reorder`` applies the order the text writes each node's
    children in; without it, children already there keep their places.
    ``planned`` are the ops the plan already holds, for the relations held by
    name (:func:`_held_resolved`)."""
    parsed: Graph = parse_penman(text)
    if parsed.errors:
        return GraphDiff([], [f'line {e.line}, column {e.col}: {e.message}' for e in parsed.errors])
    if not parsed.root:
        return GraphDiff([], ['The text has no graph.'])

    did = doc.id
    renamed, renamed_to = _rename_in(doc, sentence, parsed, reachable_from_root(doc, sentence))

    def name_of(node) -> str:
        """A node's variable as the text has it: the renamed node answers to
        its new name everywhere below, so the rest of the plan reads as
        though it had always been called that (the app's `nameOf`)."""
        return renamed_to if renamed is not None and node.id == renamed.id else node.var

    old_by_var = {name_of(n): n for n in sentence.nodes}
    new_vars = set(parsed.nodes)

    creates: List[Dict[str, Any]] = []
    updates: List[Dict[str, Any]] = []
    if renamed is not None:
        updates.append({
            'kind': 'rename_node', 'document_id': did, 'ref': f's{sentence.number}.{renamed_to}',
            'span_id': renamed.id, 'var': renamed_to, 'from_var': renamed.var,
            'umr_set': {'var': renamed_to},
            'label': f'rename {renamed.var} to {renamed_to}'})
    edges_add: List[Dict[str, Any]] = []
    edges_delete: List[Dict[str, Any]] = []
    # The pairs of nodes an edge the text drops already joined, source to
    # target, by a relation that is no cycle role, with how many such edges
    # each pair lost. A new edge between them is a relabel, as the canvas's
    # setRole has it, and closes no cycle the graph did not already hold.
    # Each dropped edge relabels one new edge: a second one beside it is an
    # edge added, which the canvas refuses inside a cycle.
    relabelled: Dict[Tuple[str, str], int] = {}
    orders: List[Dict[str, Any]] = []
    order_kept: List[str] = []

    kept_pieces = _kept_pieces(sentence)
    for var, node in parsed.nodes.items():
        attrs, edges = _children(node)
        old = old_by_var.get(var)
        old_edges = sorted(((e, f'{e.role} {name_of(doc.nodes_by_id[e.target])}')
                            for e in (old.out if old is not None else ())
                            if doc.nodes_by_id.get(e.target) is not None
                            and doc.nodes_by_id[e.target].sentence == sentence.index),
                           key=lambda pair: pair[0].order or 0)
        # The same relation twice is refused, as Text mode refuses it, save as
        # often as it is stored already: an imported file may bring two alike.
        lines: Dict[str, List[Dict[str, Any]]] = {}
        for e in edges:
            lines.setdefault(f'{e["role"]} {e["target"]}', []).append(e)
        for key, same in lines.items():
            if len(same) > max(1, sum(k == key for _e, k in old_edges)):
                return GraphDiff([], [], refused=f'The text writes {var} {key} more than once.')
        if old is None:
            create = {
                'kind': 'create_node', 'document_id': did, 'ref': f's{sentence.number}.{var}',
                'var': var, 'concept': node.concept, 'attrs': attrs,
                'node_layer_id': project.node_layer_id, 'concept_layer_id': project.concept_layer_id,
                'text_id': doc.text_id, 'sentence_id': sentence.id,
                # Aligned to no word, so the anchor stands over the whole
                # sentence (the app's rule since c6313696).
                'begin': sentence.begin, 'end': sentence.end,
                'label': f'add ({var} / {node.concept})'}
            # Unless the kept graph this mends aligned it to words: then it
            # stands on them (``pieces``) and records them (``words``).
            pieces, words = kept_pieces(var)
            if pieces:
                create['pieces'], create['words'] = pieces, words
            creates.append(create)
            for e in edges:
                edges_add.append({
                    'kind': 'create_edge', 'document_id': did, 'ref': f's{sentence.number}.{var}',
                    'relation_layer_id': project.relation_layer_id, 'source_var': var,
                    'target_var': e['target'], 'role': e['role'], 'order': e['order'],
                    'label': f'{var} {e["role"]} {e["target"]}'})
            continue

        next_by_key = {f'{e["role"]} {e["target"]}': e for e in edges}
        # The children whose relation the text drops, by variable: one the
        # text relates again by another role keeps its place.
        freed: Dict[str, List[int]] = {}
        for edge, key in old_edges:
            if key not in next_by_key:
                freed.setdefault(name_of(doc.nodes_by_id[edge.target]), []).append(edge.order or 0)
        if reorder:
            changed_attrs = _attr_key(old.attrs) != _attr_key(attrs) or \
                _placed_key(old.attrs) != _placed_key(attrs)
            new_edge_order = {f'{e["role"]} {e["target"]}': e['order'] for e in edges}
        else:
            stored_order = {key: e.order for e, key in old_edges}
            attrs, new_edge_order = _keep_places(old, node, stored_order, freed)
            changed_attrs = _placed_key(old.attrs) != _placed_key(attrs)
            if _order_differs(old, node, stored_order):
                order_kept.append(var)

        if old.concept != node.concept:
            change = {
                'kind': 'set_concept', 'document_id': did, 'ref': f's{sentence.number}.{var}',
                'span_id': old.id, 'var': var, 'concept': node.concept,
                'label': f'{var}: {old.concept or "(no concept)"} becomes {node.concept}'}
            # A concept typed over is no longer the one its vocabulary entry
            # gave, so the node forgets the entry, as the app's applyPenman
            # does: the entry check would otherwise say the entry changed.
            if ((old.metadata or {}).get('umr') or {}).get('entry'):
                change['umr_unset'] = ['entry', 'entryVocab']
            updates.append(change)
        moved = _moved(old, old_edges, attrs, edges) if reorder else None
        if changed_attrs:
            change = {
                'kind': 'set_attrs', 'document_id': did, 'ref': f's{sentence.number}.{var}',
                'span_id': old.id, 'var': var, 'attrs': attrs, 'attr_line': attr_line(attrs),
                'umr_set': {'attrs': attrs},
                'label': f'{var}: {attrs_change(old.attrs, attrs)}'}
            # The same values in the same order among the kept children, at
            # new places only because a child before them came or went: a
            # renumber, which carries no stamp, as the app's applyPenman has
            # it. Without reorder the places are kept, so only a reorder
            # renumbers.
            if reorder and _attr_key(old.attrs) == _attr_key(attrs) and not any(
                    moved(f'attr {a.get("rel")} {a.get("value")}') for a in old.attrs):
                change['renumber'] = True
            updates.append(change)

        # Each stored edge is one line of the text, so of two alike one can go.
        for edge, key in old_edges:
            wanted = lines[key].pop(0) if lines.get(key) else None
            if wanted is None:
                if edge.role not in CYCLE_ROLES:
                    pair = (var, name_of(doc.nodes_by_id[edge.target]))
                    relabelled[pair] = relabelled.get(pair, 0) + 1
                edges_delete.append({
                    'kind': 'delete_edge', 'document_id': did, 'ref': f's{sentence.number}.{var}',
                    'relation_id': edge.id, 'source': edge.source, 'target': edge.target,
                    'label': f'remove {var} {key}'})
            elif reorder and wanted['order'] != edge.order:
                # A move carries the approval's stamp, as the canvas's move
                # does, and a renumber none (``moved``).
                orders.append({
                    'kind': 'set_edge_order', 'document_id': did, 'ref': f's{sentence.number}.{var}',
                    'relation_id': edge.id, 'order': wanted['order'],
                    'moved': moved(f'edge {key}'),
                    'label': f'{var}: {key} moves to position {wanted["order"] + 1}'})
        old_keys = {key for _e, key in old_edges}
        for e in edges:
            if f'{e["role"]} {e["target"]}' not in old_keys:
                edges_add.append({
                    'kind': 'create_edge', 'document_id': did, 'ref': f's{sentence.number}.{var}',
                    'relation_layer_id': project.relation_layer_id, 'source_var': var,
                    'target_var': e['target'], 'role': e['role'],
                    'order': new_edge_order[f'{e["role"]} {e["target"]}'],
                    'source_span_id': old.id,
                    'label': f'{var} {e["role"]} {e["target"]}'})

    # The ends of a new edge, where both are nodes that already exist. A var
    # the plan is creating is left to the executor, which knows the span id
    # only once the batch that mints it has landed.
    for op in edges_add:
        for side in ('source', 'target'):
            known = old_by_var.get(op[f'{side}_var'])
            if known is not None:
                op[f'{side}_span_id'] = known.id

    written = reachable_from_root(doc, sentence)
    deletes: List[Dict[str, Any]] = []
    gone_ids = set()
    for node in sentence.nodes:
        if node.id in written and name_of(node) not in new_vars:
            gone_ids.add(node.id)
            # The server's cascade: deleting the anchor tokens takes the
            # concept span, every edge on it and every document-level triple
            # on it. Declared, so a change to one of them elsewhere in the
            # plan is refused rather than failing the approved batch, and
            # counted on the row, because a coreference chain is a loss the
            # user cannot see from "remove (s1d / dog)".
            triples = [t.id for t in node.doc_out] + [t.id for t in node.doc_in]
            edges = [e.id for e in node.out] + [e.id for e in node.into]
            label = f'remove ({node.var} / {node.concept})'
            if triples:
                label += (f' and {len(triples)} document-level relation'
                          + ('s' if len(triples) > 1 else ''))
            deletes.append({
                'kind': 'delete_node', 'document_id': did, 'ref': f's{sentence.number}.{node.var}',
                'span_id': node.id, 'var': node.var,
                'token_ids': node.piece_ids,
                'relation_ids': sorted(set(edges + triples)),
                'label': label})
    # An edge into or out of a deleted node goes with it (the server's
    # cascade), and a second delete would be a 404.
    edges_delete = [op for op in edges_delete
                    if op['source'] not in gone_ids and op['target'] not in gone_ids]

    root_ops: List[Dict[str, Any]] = []
    old_root = name_of(sentence.roots[0]) if sentence.roots else None
    if parsed.root != old_root:
        for node in sentence.nodes:
            if node.root and name_of(node) != parsed.root and node.id not in gone_ids:
                root_ops.append({
                    'kind': 'unset_root', 'document_id': did,
                    'ref': f's{sentence.number}.{name_of(node)}', 'span_id': node.id,
                    'umr_unset': ('root',),
                    'label': f'{name_of(node)} is no longer the root'})
        new_root = old_by_var.get(parsed.root)
        if new_root is None:
            for op in creates:
                if op['var'] == parsed.root:
                    op['root'] = True
                    op['label'] += ' as the root'
        else:
            root_ops.append({
                'kind': 'set_root', 'document_id': did,
                'ref': f's{sentence.number}.{parsed.root}', 'span_id': new_root.id,
                'umr_set': {'root': True},
                'label': f'{parsed.root} becomes the root of s{sentence.number}'})

    # A new edge that would close a cycle UMR does not allow is refused, as
    # Text mode refuses it (the app's rule, `cycle_edges`), judged on the
    # graph the text writes. One the graph already held stays: an imported
    # file may bring such a cycle. A relabel keeps the cycle it stood in, so
    # it closes none (`:experiencer` to `:actor` under an `:actor-of`).
    closing = set(cycle_edges(parsed))
    for op in edges_add:
        edge = (op['source_var'], op['role'], op['target_var'])
        if edge not in closing:
            continue
        if relabelled.get((edge[0], edge[2]), 0) > 0:
            relabelled[(edge[0], edge[2])] -= 1
        else:
            return GraphDiff([], [], refused=f'{edge[1]} from {edge[0]} to {edge[2]} would '
                                             f'close a cycle.')

    # Deletes first, so a variable a new node takes is free; then the marks
    # that must come off before another node wears one; then the rest.
    ops = deletes + edges_delete + root_ops + updates + creates + edges_add + orders
    id_by_var = {name_of(n): n.id for n in sentence.nodes if n.id not in gone_ids}
    ops += _held_resolved(doc, sentence, project, ops, id_by_var, gone_ids, renamed, renamed_to, planned)
    for op in ops:
        op.setdefault('sentence', sentence.index)
        op.setdefault('sentence_id', sentence.id)
        op['graph_of'] = f'{did}:{sentence.index}'
    return GraphDiff(ops, [], order_kept)


def round_trip(doc: UmrDoc, sentence: Sentence) -> str:
    """The sentence's own PENMAN. Re-applying it must plan nothing, which is
    the property every other diff rests on."""
    return penman_of(doc, sentence)
