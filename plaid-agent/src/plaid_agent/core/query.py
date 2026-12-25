"""The read-only escape hatch: Plaid's query language, project-scoped.

The model writes a JSON query naming layers by NAME rather than by id. This
module substitutes the ids, pins the scope to the project, runs it under the
user's own token, and renders the rows. What a layer is CALLED, and how a row
is named back to the user, are the app's: it supplies a name index and a
reference index, and everything else here is the same for every app.

The language reference is served on demand (``query_help``) so it costs
context only when a query is actually being written. ``HELP`` below is the
half that is true of every project. An app appends its own layer names and
examples.
"""

import json
import re
from typing import Any, Callable, Dict, Iterable, List, Optional

from .args import clamp_limit
from .bidi import plain_quote
from .limits import QUERY_ROWS, QUERY_SECONDS, READ_LIMITS
from .tools import ToolError, engine_refusal_kind, truncate

UUID_RE = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.I)
LAYER_SLOTS = ('layer', 'token-layer', 'text-layer', 'parent-token-layer', 'span-layer',
               'vocab-layer')

_SHOWN, _CAP = READ_LIMITS['query']
HELP = '''\
PLAID QUERY LANGUAGE (project-scoped; read-only; results limited)
Request: {"find": ["?a", ...], "where": [clause, ...], "return": "entities"|"ids"|"count"|aggregate, "limit": n,
          "order_by": [["?t.begin"], ["?t.doc", "desc"]]}   (find is left out with an aggregate return)
Variables start with "?"; the same name in two clauses is a join. Layers are named by NAME here (see the list
below); the tool turns names into ids. Scope is always this project.

Entity clauses  [kind, "?v", {constraints}]  (all constraints optional):
  ["span", "?s", {"layer": <layer name>, "value": ..., "doc": ..., "metadata": {...}}]   one annotation value
  ["token", "?t", {"layer": <layer name>, "value": <surface text>, "begin": n, "end": n, "metadata": {...}}]
  ["vocab", "?v", {"layer": <layer name>, "form": ..., "metadata": {...}}]               a vocabulary entry
  ["link", "?l", {"item": "?v" | <entry id>, "doc": ..., "metadata": {...}}]             a vocabulary link
  ["document", "?d", {"name": ..., "id": ..., "metadata": {...}}]
  ["relation", "?r", {"layer": <layer name>, "value": ..., "source": "?s1", "target": "?s2"}]
Constraint values: literal "NOUN" (equality) | list ["NOUN","PROPN"] (any of) | {"regex": "^N", "flags": "i"}
  (Java regex, substring unless anchored) | {"var": "?x"} (bind the column instead of filtering; the same ?x
  elsewhere is a join).
Metadata matches by JSON equality per key: {"metadata": {"prov": "inferred"}}; a regex runs on the value text.
  Metadata is MATCHED, never bound, so a value beginning with "?" would read as a variable and is refused:
  write {"literal": "?PL"} (one value or a list of them) for a value that really does begin with "?".
Filter by document name: ["span","?s",{"layer":"X","doc":{"var":"?dv"}}], ["document","?d",{"name":{"regex":"^Text 3"}}], ["=","?dv","?d"]
Relationship clauses  [op, "?a", "?b"]:
  ["covers", ?span, ?token]      the span sits on that token
  ["precedes", ?t1, ?t2]         ?t2 is the very next token on the same layer; ["precedes*", ...] = somewhere later
  ["within", ?child, ?parent]    one token's extent inside another's, across layers
  ["first-in"|"last-in", ?token, ?container]   the first or last token of its layer inside the container token
  ["overlaps"|"contains"|"coextensive", ?span, ?span]   spans compared by the tokens they cover
  ["vocab-link", ?token, ?vocab] the token is linked to that entry
  ["link-token", ?link, ?token]  the link covers that token; ["link-item", ?link, ?vocab]  it points at that entry
Predicates over bound terms: ["=","?a","?b"], ["!=","?s1","?s2"] (distinct entities),
  ["<"|">"|"<="|">=", "?t.begin", 5], ["~", "?s.value", "^N"] (regex on a text field),
  ["in", "?s.value", ["A","B"]].
Dot paths read fields: ?s.value ?s.doc ?s.layer ?t.begin ?t.end ?t.precedence ?t.metadata.KEY ?v.form ?d.name ?l.item
Sequences over one token layer (adjacent tokens):
  ["seq", {"layer": <layer name>}, ["span", {"layer": "A", "value": "x"}, "as", "?a"],
   ["?", ["span", {"layer": "A", "value": "y"}]], ["rep", 0, 2, ["token", {}]]]
  Elements: ["span", {...}] a token covered by such a span; ["token", {...}] the token itself; "as" names one.
["or", [clauses...], [clauses...]]   any group matches (every find var bound in each group)
["not", clause, ...]                  no joint match (variables only inside the not are existential)
["optional", clause, ...]             a joint match where there is one, else null for what only it binds: usable in find,
                                      order_by, group and a named count, not in clauses outside it; no predicates inside
Return shapes: "ids" (default), "entities" (full objects), "count" (distinct find tuples),
  aggregate {"group": ["?d"], "aggregates": [["count"], ["count","?w"], ["min","?b"], ["max","?b"], ["avg","?b"]]}
  (group by bound variables; no find). ["count"] counts matches, so extra joins inflate it; ["count","?w"] counts
  distinct ?w, and ["count","?a","?b"] distinct pairs. Its columns are named count, count_w, min_b, count_a_b.
  With an aggregate, order_by takes group keys as written and those column names, "having" filters by a column,
  and limit then keeps the top: "having": [[">=","count",3]], "order_by": [["count","desc"],["?d"]], "limit": 10.
''' + f'''\
Limits: "ids" and "entities" stop at {QUERY_ROWS} rows, and past that the answer is cut ("truncated"): count with
  "count" or an aggregate return instead, or split the where (by document, say). This tool shows the
  number of rows its own limit argument says, or else the query's "limit", default {_SHOWN}, up to {_CAP}. \
{QUERY_SECONDS} s per query.
'''


# How to see the rows past what the tool shows. The "limit" inside the query
# was read as the shown limit, and a model planned from the first 50 of 97
# rows (2026-10-13 survey).
MORE = f'the tool\'s limit argument shows up to {READ_LIMITS["query"][1]}'


class QueryRefused(Exception):
    """The query was turned down, here or by the engine, with the reason.
    ``kind`` is ``query-refused`` unless the server's answer said otherwise
    (a 5xx or a dropped connection is not the query's fault)."""

    def __init__(self, message: str, kind: str = 'query-refused'):
        super().__init__(message)
        self.kind = kind


#: The kind of layer each entity clause names in its "layer", and what a
#: refusal calls each kind.
CLAUSE_LAYER = {'span': 'span-layer', 'token': 'token-layer', 'vocab': 'vocab-layer',
                'relation': 'relation-layer', 'seq': 'token-layer'}
_KIND_CLAUSE = {'span-layer': 'span', 'token-layer': 'token', 'vocab-layer': 'vocab', 'relation-layer': 'relation'}
_KIND_WORDS = {'text-layer': 'the text layer', 'token-layer': 'a token layer', 'span-layer': 'a span layer',
               'relation-layer': 'a relation layer', 'vocab-layer': 'a vocabulary'}


def resolve_layer(value: Any, idx: Dict[str, List[tuple]], display: Callable[[str], str],
                  clause: Optional[str] = None) -> Any:
    """One layer name to its id. A name two layers share is refused by naming
    both, since guessing which was meant is worse than asking. Named in a
    ``clause`` ("span", "token", ...), only a layer of the kind it takes
    answers, and a name only another kind holds is refused by saying which
    kind it is, not by the engine's raw id."""
    if not isinstance(value, str) or value.startswith('?') or UUID_RE.match(value):
        return value
    hits = idx.get(value.casefold())
    if not hits:
        known = sorted({h[2] for hs in idx.values() for h in hs if h[2]})
        raise QueryRefused(f'No layer named "{value}". Layers: ' + ', '.join(known))
    want = CLAUSE_LAYER.get(clause) if clause else None
    if want is not None:
        mine = [h for h in hits if h[0] == want]
        if not mine:
            kind = hits[0][0]
            other = _KIND_CLAUSE.get(kind)
            raise QueryRefused(f'"{value}" is {_KIND_WORDS.get(kind, kind)}, not {_KIND_WORDS[want]}'
                               + (f': use it in a {other} clause.' if other else '.'))
        hits = mine
    ids = {h[1] for h in hits}
    if len(ids) > 1:
        raise QueryRefused(f'"{value}" names {len(ids)} layers ('
                           + ', '.join(sorted(display(i) for i in ids))
                           + '). Use the one you mean, or its id.')
    return hits[0][1]


def rewrite(node: Any, idx: Dict[str, List[tuple]], display: Callable[[str], str],
            docs: Optional[Dict[str, str]] = None, clause: Optional[str] = None) -> Any:
    """Substitute layer names with ids in every layer slot, and document names
    with ids in `doc` slots, recursively. ``clause`` is the entity clause
    whose constraints ``node`` is, which says the kind its "layer" names."""
    if isinstance(node, dict):
        out = {}
        for k, v in node.items():
            if k in LAYER_SLOTS:
                out[k] = resolve_layer(v, idx, display, clause if k == 'layer' else None)
            elif k == 'doc' and docs is not None and isinstance(v, str) and not v.startswith('?') \
                    and not UUID_RE.match(v):
                # A name nothing answers to is said out loud. Passed through as
                # written it matched no document, and the query came back with
                # zero rows and no reason, which reads as an answer about the
                # data rather than about the name.
                got = docs.get(v.casefold())
                if got is None:
                    raise QueryRefused(f'No document named "{v}". Use its exact name or its id '
                                       '(list_documents shows both).')
                out[k] = got
            else:
                out[k] = rewrite(v, idx, display, docs)
        return out
    if isinstance(node, list):
        clause_kind = node[0] if node and isinstance(node[0], str) and node[0] in CLAUSE_LAYER else None
        return [rewrite(x, idx, display, docs, clause_kind if isinstance(x, dict) else None) for x in node]
    return node


def parse_query(query: Any) -> Dict[str, Any]:
    if isinstance(query, str):
        try:
            query = json.loads(query)
        except json.JSONDecodeError as e:
            raise QueryRefused(f'query must be a JSON object ({e})')
    # A query built in run_code may hold tuples, which the wire has always
    # carried as lists. The shape checks below read them as lists too.
    query = _lists(query)
    if not isinstance(query, dict) or 'where' not in query:
        raise QueryRefused('query must be an object with at least "where" (call query_help for '
                           'the language)')
    # Only an aggregate return may omit `find`. The engine says ":find must be
    # a non-empty list of vars", which is about a JSON shape rather than about
    # what was asked for, so say it in the language the query was written in.
    ret = query.get('return')
    if not query.get('find') and not isinstance(ret, dict):
        raise QueryRefused('this query needs "find": the variables to return, e.g. "find": ["?w"]. '
                           'Only an aggregate return ({"group": [...], "aggregates": [...]}) may '
                           'leave it out, and "count" counts the distinct find tuples.')
    query = dict(query)
    # The engine refuses find beside an aggregate return, and the group names
    # the columns anyway, so a find written there out of habit is dropped
    # rather than sent back as a refusal (five times in the 2026-10-12 survey).
    if isinstance(ret, dict):
        query.pop('find', None)
    if query.get('find'):
        query['find'] = _find(query['find'])
    query['where'] = _where(query['where'])
    return query


def _lists(value: Any) -> Any:
    if isinstance(value, (list, tuple)):
        return [_lists(v) for v in value]
    if isinstance(value, dict):
        return {k: _lists(v) for k, v in value.items()}
    return value


# The entity clauses, whose second item is the variable they bind.
ENTITY_KINDS = ('span', 'token', 'vocab', 'link', 'document', 'relation')

CLAUSE_SHAPE = ('an entity as [kind, "?v", {constraints}], e.g. ["span", "?s", {"layer": "<layer name>", '
                '"value": "x"}], or a relationship or predicate as [op, "?a", "?b"], e.g. ["covers", "?s", '
                '"?t"] or ["=", "?s.value", "x"]')


def _shown(value: Any) -> str:
    text = json.dumps(value, ensure_ascii=False)
    return text if len(text) <= 120 else text[:117] + '...'


def _find(find: Any) -> List[Any]:
    """``find`` as the engine takes it. One variable written as a string is
    a list of one, which is all it can mean. Anything else that is not a
    list of variables is refused by saying what find holds: the engine's own
    ":find must be a list of vars" did not tell a model that wrote
    a kind of thing or ["doc", "ref"] what a variable is."""
    if isinstance(find, str) and find.startswith('?') and ' ' not in find.strip():
        return [find.strip()]
    if isinstance(find, list) and find and all(isinstance(v, str) and v.startswith('?') for v in find):
        return find
    raise QueryRefused('"find" lists the variables to return, each one starting with "?" and bound in "where": '
                       '"find": ["?w"] with "where": [["token", "?w", {"layer": "Word"}]]. Got ' + _shown(find) + '.')


def _where(where: Any) -> List[Any]:
    """``where`` as a list of clauses. One clause written on its own is a
    list of one. A clause written as an object is taken where it names one
    entity kind with its variable ({"span": "?s", "layer": "A"}), the only
    reading such an object has, and refused with the clause shape
    otherwise: {"A": "x", "B": "y"} could be any of several joins, and
    guessing which would answer another question."""
    if isinstance(where, list) and where and isinstance(where[0], str):
        where = [where]
    if not isinstance(where, list):
        where = [where]
    return [_clause(c) for c in where]


def _clause(clause: Any) -> Any:
    if isinstance(clause, dict):
        kinds = [k for k in clause if k in ENTITY_KINDS]
        if len(kinds) == 1 and isinstance(clause[kinds[0]], str) and clause[kinds[0]].startswith('?'):
            kind = kinds[0]
            return [kind, clause[kind], {k: v for k, v in clause.items() if k != kind}]
        raise QueryRefused('Each "where" clause is a list, not an object: ' + CLAUSE_SHAPE + '. Got '
                           + _shown(clause) + '.')
    if not isinstance(clause, list) or not clause or not isinstance(clause[0], str):
        raise QueryRefused('Each "where" clause is a list that starts with its kind or operator: ' + CLAUSE_SHAPE
                           + '. Got ' + _shown(clause) + '.')
    op = clause[0]
    name = op[1:] if op.startswith(':') else op  # the engine reads ":or" as "or"
    if op.startswith('?'):
        raise QueryRefused('A predicate puts its operator first: ["=", "?s.value", "x"], not ["?s.value", '
                           '"=", "x"]. Got ' + _shown(clause) + '.')
    if name == 'or':
        groups = clause[1:]
        if not groups or not all(isinstance(g, list) and g and all(isinstance(c, (list, dict)) for c in g)
                                 for g in groups):
            raise QueryRefused('"or" takes groups, each a list of clauses: ["or", [clause, ...], [clause, '
                               '...]], e.g. ["or", [["=", "?g.value", "A"]], [["=", "?g.value", "B"]]]. Got '
                               + _shown(clause) + '.')
        return [op, *[[_clause(c) for c in g] for g in groups]]
    if name in ('not', 'optional'):
        return [op, *[_clause(c) for c in clause[1:]]]
    return clause


def run(client, q: Dict[str, Any], project_id: str) -> Dict[str, Any]:
    """Pin the scope, refuse time travel, and run it. The engine's own reason
    for turning a query down is the most useful thing to hand back."""
    q['scope'] = {'project_ids': [project_id]}
    q.pop('as_of', None)
    q.pop('as-of', None)
    ret = q.get('return')
    if not isinstance(ret, dict) and ret != 'count':
        q['return'] = ret or 'entities'
        # The model writes this object, so the limit inside it is as likely to
        # be "20 or so" as a number.
        try:
            q['limit'] = clamp_limit(q.get('limit'), QUERY_ROWS, QUERY_ROWS)
        except ValueError as e:
            raise QueryRefused(str(e)) from None
    try:
        return client.query(q)
    except Exception as e:  # noqa: BLE001 - the engine's complaint is the answer
        msg = str(e)
        m = re.search(r'"error"\s*:\s*"([^"]+)"', msg)
        raise QueryRefused('Query rejected: ' + (m.group(1) if m else msg[:400]), kind=engine_refusal_kind(e))


def own_limit(q: Any) -> Optional[int]:
    """The "limit" a query was written with, before :func:`run` holds it to
    its cap, or None when it gives none."""
    lim = q.get('limit') if isinstance(q, dict) else None
    return lim if isinstance(lim, int) and not isinstance(lim, bool) and lim > 0 else None


def cut_by(res: Any, own: Optional[int]) -> Optional[str]:
    """What cut an answer, by a fixed rule: ``'own'`` when it stopped at the
    query's own "limit" (``own``, the answer holding exactly that many rows or
    groups), ``'cap'`` when it stopped at the engine's cap or the agent's
    (``QUERY_ROWS``), ``'count'`` for a count the engine stopped counting,
    None when it is whole."""
    if not isinstance(res, dict) or not res.get('truncated'):
        return None
    if res.get('return') == 'count':
        return 'count'
    if own is not None and len(res.get('results') or ()) == own:
        return 'own'
    return 'cap'


def cut_note(res: Any, own: Optional[int]) -> str:
    """The words a rendered answer adds when it was cut (:func:`cut_by`)."""
    by = cut_by(res, own)
    if by == 'own':
        return f' (cut at the query\'s own "limit" of {own})'
    return ' (truncated by the engine limit)' if by else ''


def cell(entity: Any, refs: Dict[str, str], layer_names: Dict[str, str]) -> str:
    """One result value, as a line of text: a positional reference where the
    app could give one, and enough of the raw entity where it could not."""
    if not isinstance(entity, dict):
        return str(entity)
    eid = entity.get('id') or '?'
    ref = refs.get(eid)
    layer = layer_names.get(entity.get('layer'), '')
    if 'form' in entity and 'tokens' not in entity:
        # A sense carries its headword's form, so the app's address for it
        # ("kwatha#1.2") is what tells several apart (2026-10-13 survey).
        return 'entry ' + (ref or f'"{entity.get("form")}"') + (f' [{layer}]' if layer else '')
    if 'tokens' in entity:
        return (ref or f'span {eid[:8]}') + f' = "{entity.get("value")}"' + ('' if ref else f' [{layer}]')
    if 'begin' in entity:
        return (ref or f'token {eid[:8]}') + f' "{entity.get("value", "")}"' \
            + ('' if ref else f' [{layer}] {entity.get("begin")}-{entity.get("end")}')
    if 'name' in entity and 'text_layers' not in entity:
        return f'document {plain_quote(entity.get("name"))}'
    if 'source' in entity:
        return f'relation "{entity.get("value")}"'
    return json.dumps(entity, ensure_ascii=False)[:120]


def render(res: Any, q: Dict[str, Any], limit: int, refs: Dict[str, str],
           layer_names: Dict[str, str], doc_names: Dict[str, str], own_limit: Optional[int] = None) -> str:
    """The engine's answer as text. Counts and groups read plainly; rows are
    rendered through ``cell``. ``own_limit`` is the "limit" the query was
    written with, which a cut answer names when it stopped there."""
    if not isinstance(res, dict):
        return json.dumps(res, ensure_ascii=False)[:4000]
    if res.get('return') == 'count':
        return f'count: {res.get("count")}' + (
            ' (truncated at the engine limit)' if res.get('truncated') else '')
    cols = res.get('columns') or []
    rows = res.get('results') or []
    if res.get('return') == 'aggregate':
        # Cut as a row answer is, and said as one is: a grouped answer read as
        # whole was the survey's partial plan (2026-11-17 item 4).
        lines = [f'{len(rows)} group{"s" if len(rows) != 1 else ""}' + cut_note(res, own_limit)
                 + ': ' + '\t'.join(cols)]
        for r in rows[:limit]:
            lines.append('  ' + '\t'.join(
                str(doc_names.get(c, c)) if isinstance(c, str) else str(c) for c in r))
        if len(rows) > limit:
            lines.append(f'  … {len(rows) - limit} more groups ({MORE})')
        return '\n'.join(lines)
    total = res.get('count', len(rows))
    header = f'{total} row{"s" if total != 1 else ""}' \
        + cut_note(res, own_limit) \
        + (f', showing {limit} ({MORE})' if len(rows) > limit else '') + ': ' + '\t'.join(cols)
    if q.get('return') == 'ids':
        return '\n'.join([header] + ['  ' + '\t'.join(str(c) for c in r) for r in rows[:limit]])
    return '\n'.join([header] + ['  ' + '\t'.join(cell(c, refs, layer_names) for c in r)
                               for r in rows[:limit]])


def layer_index(ws, aliases: Callable[[str, Dict[str, Any]], Iterable[str]]) -> Dict[str, List[tuple]]:
    """name (casefolded) -> [(kind, id, display)] over every layer the model
    may name: the project's text, token, span and relation layers and its
    lexicons by their own names, the project's text layer as "baseline", and
    whatever ``aliases(kind, layer)`` adds, which is an app's own names for its
    layers. Those are the names that matter, since a project's raw layer names
    are whatever its setup used. Relation layers sit under span layers."""
    raw = ws.client.projects.get(ws.project.id)
    idx: Dict[str, List[tuple]] = {}

    def add(kind: str, layer: Dict[str, Any], *extra: str) -> None:
        lid = layer.get('id')
        for name in (layer.get('name'), *extra, *aliases(kind, layer)):
            if name and lid and all(h[1] != lid for h in idx.get(name.casefold(), ())):
                idx.setdefault(name.casefold(), []).append((kind, lid, name))

    for tl in raw.get('text_layers') or []:
        add('text-layer', tl, *(('baseline',) if tl.get('id') == ws.project.text_layer_id else ()))
        for tk in tl.get('token_layers') or []:
            add('token-layer', tk)
            for sl in tk.get('span_layers') or []:
                add('span-layer', sl)
                for rl in sl.get('relation_layers') or []:
                    add('relation-layer', rl)
    for v in raw.get('vocabs') or []:
        add('vocab-layer', v)
    return idx


def display(idx: Dict[str, List[tuple]]) -> Callable[[str], str]:
    """How a refusal names a layer: the last name it was given, which is the
    app's own where it has one, so two layers sharing a raw name are told
    apart."""
    names = {h[1]: h[2] for hs in idx.values() for h in hs}
    return lambda lid: names.get(lid, lid)


def documents_in(rows: List[Any], limit: int, cap: int = 25) -> List[str]:
    """The documents the shown rows mention, so the app loads only those to
    build its reference index."""
    out: List[str] = []
    for r in rows[:limit]:
        for c in r:
            if isinstance(c, dict) and c.get('document') and c['document'] not in out:
                out.append(c['document'])
    return out[:cap]


def query_tool(ws, query: Any, limit: Any, layer_index: Callable, display: Callable,
               ref_index: Callable, entry_refs: Optional[Callable] = None) -> str:
    """The ``query`` tool, for every app.

    An app answers three things: what its layers are called
    (``layer_index``), how a refusal names one (``display``), and how a row is
    addressed back to the user (``ref_index``). The rest is the same wherever
    the engine is asked a question. An app whose vocabulary entries have
    addresses of their own names them with ``entry_refs(ws, entities)``.

    The tool's own ``limit`` sets the rows shown. When it is not given, a
    number written as the query's "limit" is taken for it, as a model that
    writes one means to see that many.
    """
    try:
        q = parse_query(query)
        own = own_limit(q)
        if limit in (None, '') and isinstance(q.get('limit'), int) and not isinstance(q.get('limit'), bool):
            limit = q['limit']
        limit = clamp_limit(limit, *READ_LIMITS['query'])
        idx = layer_index(ws)
        docs = {(d.get('name') or '').casefold(): d['id'] for d in ws.documents()}
        q = rewrite(q, idx, display(idx), docs)
        ws.on_progress('Running the query…')
        res = run(ws.client, q, ws.project.id)
    except QueryRefused as e:
        raise ToolError(str(e), kind=e.kind)
    # A name another document shares carries its id, which document= reads back.
    from .history import doc_labels
    doc_names = doc_labels(ws)
    rows = res.get('results') or [] if isinstance(res, dict) else []
    refs = ref_index(ws, documents_in(rows, limit))
    note_places(ws, rows[:limit])
    if entry_refs is not None:
        entries = [c for r in rows[:limit] if isinstance(r, list) for c in r
                   if isinstance(c, dict) and 'form' in c and 'tokens' not in c and c.get('id')]
        if entries:
            refs.update(entry_refs(ws, entries))
    layer_names = {h[1]: h[2] for hs in idx.values() for h in hs}
    note_rows(ws, res, limit)
    return truncate(render(res, q, limit, refs, layer_names, doc_names, own))


def note_places(ws, rows: List[Any]) -> None:
    """Keep each sentence the shown rows print a reference into
    (``BaseWorkspace.note_printed``), in the documents loaded to name them."""
    for r in rows:
        for c in r if isinstance(r, list) else ():
            doc = ws._docs.get(c.get('document')) if isinstance(c, dict) else None
            if doc is None:
                continue
            held = ws.sentence_index(doc).get(c.get('id')) or ()
            for s in doc.sentences if held else ():
                if s.id in held:
                    ws.note_printed(doc, s)


def note_rows(ws, res: Any, limit: int) -> None:
    """The rows :func:`render` shows of the engine's answer, out of all it
    returned, noted for the step's label (`BaseWorkspace.note_read`). A count
    is one row, and so is an answer that is not rows at all."""
    if not isinstance(res, dict) or res.get('return') == 'count':
        ws.note_read(1, 'row')
        return
    rows = res.get('results') or []
    total = len(rows) if res.get('return') == 'aggregate' else res.get('count', len(rows))
    ws.note_read(min(len(rows), limit), 'row', of=total)
