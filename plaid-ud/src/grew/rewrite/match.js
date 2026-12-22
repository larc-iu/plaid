// Match a Grew request against one sentence graph (graph.js), clause for
// clause the way compile.js reads the same AST for the server. This is the
// matcher the rewriting engine needs: after each rule application the graph
// has changed and must be matched again before anything is written, which no
// server query can do.
//
// A match binds every top-level node id to a node and every edge clause to an
// edge (named or not, so two parallel edges give two matches, as in Grew).
// Matches come out in one deterministic order — nodes are tried in linear
// order, edges in sortedEdges order — so "the first match" is well defined
// where Grew's is arbitrary.

import { GrewUnsupportedError } from '../errors.js';
import { getFeats, liveNodes, structureEdges, sortedEdges } from './graph.js';
import { splitLabel, isEnhancedLabel, bareLabel } from '../edgeLabel.js';
import { localMatches } from '../userRegex.js';
import { t } from '../../../../plaid-ui/src/lib/i18n.js';

const analysed = new WeakMap();

// Pre-digest a rule/request AST once: positive clauses, without blocks,
// globals, top-level node ids in declaration order.
function analyse(rule) {
  let a = analysed.get(rule);
  if (a) return a;
  const positive = [];
  const withouts = [];
  const globals = [];
  for (const block of rule.blocks) {
    if (block.type === 'pattern' || block.type === 'with') positive.push(...block.items);
    else if (block.type === 'without') withouts.push(block.items);
    else if (block.type === 'global') globals.push(...block.items);
  }
  for (const item of [...positive, ...withouts.flat()]) {
    if (item.kind === 'edge') refuseEdgeFeatures(item.label);
    if (item.kind === 'dominates') refuseDominates(item);
    if (
      item.kind === 'featcmp' &&
      (isFeatsWhole(item.left.feat) || isFeatsWhole(item.right.feat))
    ) {
      throw new GrewUnsupportedError(
        'feats-cmp',
        t(
          'Comparing FEATS as a whole across nodes is not supported. Compare one feature (X.Number = Y.Number).',
        ),
      );
    }
  }
  a = {
    positive,
    withouts,
    globals,
    topNodes: nodeIdsOf(positive),
    nonInjective: new Set(rule.nonInjective || []),
    lexicons: rule.lexicons || {},
    lexConstraints: lexConstraintsOf(positive),
    withoutLex: withouts.map(lexConstraintsOf),
  };
  analysed.set(rule, a);
  return a;
}

// What a pattern may not ask is refused before any sentence is read, as the
// search refuses it: a clause met only once the ones before it hold would let
// a rule run in silence wherever they do not.
const refuseEdgeFeatures = (label) =>
  Object.values(splitLabel(label)).forEach((side) => side && refuseUnnumbered(side));

function refuseUnnumbered(label) {
  if (label.type !== 'features') return;
  if (!label.feats.every((f) => /^[1-9][0-9]*$/.test(f.key) && !f.neg)) {
    throw new GrewUnsupportedError(
      'edge-feature',
      t('Only numbered edge features (1=, 2=, …) and `enhanced` are supported.'),
    );
  }
}

function refuseDominates({ left, right, label }) {
  if (left.wild || right.wild) {
    throw new GrewUnsupportedError(
      'dominates-wildcard',
      t('Transitive dominance (->>) requires named endpoints.'),
    );
  }
  if (!label || label.type === 'any') return;
  if (label.type !== 'list' || label.negated) {
    throw new GrewUnsupportedError(
      'dominates-label',
      t(
        'A transitive edge (->>) may only carry a plain label or label list, not a regex/negation/subtype.',
      ),
    );
  }
  if (label.labels.some(isEnhancedLabel) && !label.labels.every(isEnhancedLabel)) {
    throw new GrewUnsupportedError(
      'dominates-mixed',
      t('A transitive edge (->>) follows basic labels or E: labels, not both at once.'),
    );
  }
}

// The `feat = lex.field` constraints in a clause list: each narrows the
// named lexicon to the entries whose field equals the node's feature.
function lexConstraintsOf(items) {
  const out = [];
  const add = (node, feat, op, value) => {
    if (!value || value.type !== 'lexref') return;
    if (isFeatsWhole(feat)) {
      throw new GrewUnsupportedError(
        'feats-lexicon',
        t(
          'A lexicon field cannot be matched against FEATS. Match one feature (X [Number=lex.field]).',
        ),
      );
    }
    if (op !== '=') {
      throw new GrewUnsupportedError(
        'lexicon-op',
        t('A lexicon field can only be matched with `=`.'),
      );
    }
    out.push({ node, feat, lex: value.lex, field: value.field });
  };
  for (const item of items) {
    if (item.kind === 'nodefeat') add(item.node, item.feat, item.op, item.value);
    if (item.kind !== 'node') continue;
    const hasLex = item.alts.some((alt) => alt.some((fi) => mentionsLex(fi.value)));
    if (!hasLex) continue;
    if (item.alts.length > 1) {
      throw new GrewUnsupportedError(
        'lexicon-disj',
        t('A lexicon field cannot be used inside a feature-structure disjunction.'),
      );
    }
    for (const fi of item.alts[0]) add(item.id, fi.name, fi.op, fi.value);
  }
  return out;
}

const mentionsLex = (v) =>
  !!v && (v.type === 'lexref' || (v.type === 'disj' && v.items.some(mentionsLex)));

// Narrow `base` lexicons by the constraints under `nodes`; null when one runs
// out of entries (the match fails), else the narrowed copy.
function reduceLexicons(constraints, base, graph, nodes) {
  const out = { ...base };
  for (const c of constraints) {
    const lex = out[c.lex];
    if (!lex)
      throw new GrewUnsupportedError(
        'lexicon-unknown',
        t("Unknown lexicon ''{lex}''.", { lex: c.lex }),
      );
    if (!lex.fields.includes(c.field)) {
      throw new GrewUnsupportedError(
        'lexicon-field',
        t("Lexicon ''{lex}'' has no field ''{field}''.", { lex: c.lex, field: c.field }),
      );
    }
    const held = getFeats(graph.nodes.get(nodes.get(c.node)), c.feat);
    const entries = lex.entries.filter((e) => held.includes(e[c.field]));
    if (!entries.length) return null;
    out[c.lex] = { fields: lex.fields, entries };
  }
  return out;
}

// Node ids a clause list mentions, in first-mention order.
function nodeIdsOf(items) {
  const ids = [];
  const add = (id) => {
    if (id && !ids.includes(id)) ids.push(id);
  };
  for (const item of items) {
    switch (item.kind) {
      case 'node':
        add(item.id);
        break;
      case 'nodefeat':
        add(item.node);
        break;
      case 'featcmp':
        add(item.left.node);
        add(item.right.node);
        break;
      case 'order':
        add(item.left);
        add(item.right);
        break;
      case 'dist':
        add(item.a);
        add(item.b);
        break;
      case 'edge':
      case 'dominates': {
        const l = item.kind === 'edge' ? item.src : item.left;
        const r = item.kind === 'edge' ? item.tgt : item.right;
        if (!l.wild) add(l.id);
        if (!r.wild) add(r.id);
        break;
      }
      default:
        break;
    }
  }
  return ids;
}

const nodeRefsOf = (item) => {
  switch (item.kind) {
    case 'node':
      return [item.id];
    case 'nodefeat':
      return [item.node];
    case 'featcmp':
      return [item.left.node, item.right.node];
    case 'order':
      return [item.left, item.right];
    case 'dist':
      return [item.a, item.b];
    case 'edge':
      return [item.src, item.tgt].filter((r) => !r.wild).map((r) => r.id);
    case 'dominates':
      return [item.left, item.right].filter((r) => !r.wild).map((r) => r.id);
    default:
      return [];
  }
};

// --- public API ---

/** Throws where `rule` asks what no sentence can be asked. */
export function checkRule(rule) {
  analyse(rule);
}

// Every match of `rule` in `graph`, in deterministic order. `limit` caps the
// enumeration (the engine only ever needs the first).
export function findMatches(rule, graph, { limit = Infinity } = {}) {
  const a = analyse(rule);
  const out = [];
  if (!checkGlobals(a.globals, graph)) return out;
  const ctx = { graph, nonInjective: a.nonInjective };
  solve(ctx, a.positive, a.topNodes, new Map(), new Map(), (nodes, edges) => {
    const lexicons = reduceLexicons(a.lexConstraints, a.lexicons, graph, nodes);
    if (!lexicons) return true;
    if (
      a.withouts.some((items, i) =>
        hasExtension(ctx, items, nodes, edges, a.withoutLex[i], lexicons),
      )
    )
      return true;
    out.push({ nodes: new Map(nodes), edges: new Map(edges), lexicons });
    return out.length < limit;
  });
  return out;
}

export function firstMatch(rule, graph) {
  return findMatches(rule, graph, { limit: 1 })[0] || null;
}

// --- backtracking search ---

// Bind the node variables of `items` one at a time (outer bindings fixed),
// checking each clause as soon as everything it mentions is bound. Edge
// clauses bind an edge id per qualifying edge (a branch each). `emit` is
// called per complete assignment and returns false to stop the search.
function solve(ctx, items, nodeVars, nodes, edges, emit) {
  const localVars = nodeVars.filter((v) => !nodes.has(v));
  // Clauses that mention no unbound node can be checked right away.
  const pending = items.filter((it) => it.kind !== 'cross');
  const crosses = items.filter((it) => it.kind === 'cross');
  let stopped = false;

  const step = (i, nodesB, edgesB, remaining) => {
    if (stopped) return;
    // Check every clause whose nodes are now all bound; edge clauses branch.
    const ready = remaining.filter((it) => nodeRefsOf(it).every((v) => nodesB.has(v)));
    const later = remaining.filter((it) => !ready.includes(it));
    runClauses(ctx, ready, nodesB, edgesB, (edgesC) => {
      if (stopped) return;
      if (i === localVars.length) {
        if (!crosses.every((c) => checkCross(ctx, c, edgesC))) return;
        if (emit(nodesB, edgesC) === false) stopped = true;
        return;
      }
      const v = localVars[i];
      for (const n of candidates(ctx, v, later, nodesB)) {
        if (stopped) return;
        if (!ctx.nonInjective.has(v) && isBoundNode(nodesB, n.id, ctx.nonInjective)) continue;
        nodesB.set(v, n.id);
        step(i + 1, nodesB, edgesC, later);
        nodesB.delete(v);
      }
    });
  };
  step(0, nodes, edges, pending);
}

// Is `nodeId` already the value of some injective variable?
function isBoundNode(nodes, nodeId, nonInjective) {
  for (const [v, id] of nodes) if (id === nodeId && !nonInjective.has(v)) return true;
  return false;
}

// Candidate nodes for variable `v`: the neighbours across an edge clause whose
// other endpoint is already bound, else every live node, in linear order.
function candidates(ctx, v, remaining, nodes) {
  const g = ctx.graph;
  for (const it of remaining) {
    if (it.kind !== 'edge') continue;
    const s = it.src.wild ? null : it.src.id;
    const tgt = it.tgt.wild ? null : it.tgt.id;
    if (s === v && tgt && nodes.has(tgt)) {
      const tid = nodes.get(tgt);
      return uniq(
        sortedEdges(g)
          .filter((e) => e.tgt === tid && labelMatches(it.label, e.label))
          .map((e) => g.nodes.get(e.src)),
      );
    }
    if (tgt === v && s && nodes.has(s)) {
      const sid = nodes.get(s);
      return uniq(
        sortedEdges(g)
          .filter((e) => e.src === sid && labelMatches(it.label, e.label))
          .map((e) => g.nodes.get(e.tgt)),
      );
    }
  }
  return liveNodes(g);
}

const uniq = (arr) => {
  const seen = new Set();
  return arr
    .filter((n) => n && !n.deleted && !seen.has(n.id) && seen.add(n.id))
    .sort((a, b) => a.pos - b.pos);
};

// Check the ready clauses against the bindings. Non-edge clauses are plain
// predicates; each edge clause multiplies the continuation by its qualifying
// edges. `k(edges)` runs once per consistent edge assignment.
//
// Each clause asks for an edge on its own, so two of them may be answered by
// one edge (`X -> Y; X -[obj]-> Y`), whether in one block or in a `without`
// over the pattern's own edge, as the search reads them. Two clauses that give
// one name speak of one edge.
function runClauses(ctx, ready, nodes, edges, k) {
  const plain = ready.filter((it) => it.kind !== 'edge');
  const edgeClauses = ready.filter((it) => it.kind === 'edge');
  for (const it of plain) if (!checkClause(ctx, it, nodes)) return;
  const go = (j, edgesB) => {
    if (j === edgeClauses.length) return k(edgesB);
    const it = edgeClauses[j];
    const key = it.id || it; // anonymous clauses key on their own AST node
    const qualifying = qualifyingEdges(ctx.graph, it, nodes);
    if (edgesB.has(key)) {
      if (qualifying.some((e) => e.id === edgesB.get(key))) go(j + 1, edgesB);
      return;
    }
    for (const e of qualifying) {
      edgesB.set(key, e.id);
      go(j + 1, edgesB);
      edgesB.delete(key);
    }
  };
  go(0, edges);
}

function qualifyingEdges(g, it, nodes) {
  const s = it.src.wild ? null : nodes.get(it.src.id);
  const tgt = it.tgt.wild ? null : nodes.get(it.tgt.id);
  return sortedEdges(g).filter(
    (e) =>
      (s == null || e.src === s) &&
      (tgt == null || e.tgt === tgt) &&
      labelMatches(it.label, e.label),
  );
}

// True when the `without` items can be satisfied on top of the match.
function hasExtension(ctx, items, nodes, edges, lexConstraints = [], lexicons = {}) {
  let found = false;
  const localVars = nodeIdsOf(items).filter((v) => !nodes.has(v));
  solve(ctx, items, [...nodes.keys(), ...localVars], new Map(nodes), new Map(edges), (nodesB) => {
    if (!reduceLexicons(lexConstraints, lexicons, ctx.graph, nodesB)) return true;
    found = true;
    return false;
  });
  return found;
}

// --- clause predicates ---

function checkClause(ctx, item, nodes) {
  const g = ctx.graph;
  const node = (v) => g.nodes.get(nodes.get(v));
  switch (item.kind) {
    case 'node':
      return item.alts.some((alt) => alt.every((fi) => checkFeatItem(node(item.id), fi)));
    case 'nodefeat':
      return checkFeatItem(node(item.node), { name: item.feat, op: item.op, value: item.value });
    case 'featcmp': {
      const left = getFeats(node(item.left.node), item.left.feat);
      const right = getFeats(node(item.right.node), item.right.feat);
      return left.some((l) => right.some((r) => (item.op === '=' ? l === r : l !== r)));
    }
    case 'order': {
      const a = node(item.left).pos;
      const b = node(item.right).pos;
      return item.op === '<' ? isNextLive(g, item.left, item.right, nodes) : a < b;
    }
    case 'dist': {
      const d = node(item.b).pos - node(item.a).pos;
      const x = item.fn === 'delta' ? d : Math.abs(d);
      return compare(x, item.op, item.n);
    }
    case 'dominates':
      return checkDominates(g, item, nodes);
    default:
      throw new GrewUnsupportedError(
        item.kind,
        t('Unsupported clause: {kind}', { kind: item.kind }),
      );
  }
}

// X < Y: Y is the live node right after X.
function isNextLive(g, l, r, nodes) {
  const live = liveNodes(g);
  const i = live.findIndex((n) => n.id === nodes.get(l));
  return i !== -1 && live[i + 1]?.id === nodes.get(r);
}

const compare = (x, op, n) =>
  ({ '=': x === n, '<': x < n, '<=': x <= n, '>': x > n, '>=': x >= n })[op];

// `FEATS` names the word's features as a whole, as the search compiler reads
// it (compile.js `emitFeatsWhole`): each feature is its "Key=Value", and a
// constraint holds when one of them meets it.
const isFeatsWhole = (name) => String(name).toLowerCase() === 'feats';

function checkFeatsWhole(node, fi) {
  const pairs = [...node.feats.keys()].flatMap((key) =>
    getFeats(node, key).map((value) => `${key}=${value}`),
  );
  switch (fi.op) {
    case 'defined':
      return pairs.length > 0;
    case 'undefined':
      return pairs.length === 0;
    case '=':
      return pairs.some((p) => matchValue(p, fi.value));
    case '<>':
      return pairs.some((p) => !matchValue(p, fi.value));
    default:
      return false;
  }
}

function checkFeatItem(node, fi) {
  if (isFeatsWhole(fi.name)) return checkFeatsWhole(node, fi);
  // A constraint holds when one of the values meets it, `<>` too.
  const held = getFeats(node, fi.name);
  switch (fi.op) {
    case 'defined':
      return held.length > 0;
    case 'undefined':
      return held.length === 0;
    case '=':
      // A lexicon value is settled once every node is bound (reduceLexicons).
      if (fi.value?.type === 'lexref') return held.length > 0;
      return held.some((v) => matchValue(v, fi.value));
    case '<>':
      return held.some((v) => !matchValue(v, fi.value));
    default:
      return false;
  }
}

function matchValue(actual, value) {
  switch (value.type) {
    case 'lit':
      // Canonically equivalent text is equal, as the server's equality
      // reads it (a lemma typed composed is the lemma stored decomposed).
      return String(actual).normalize('NFC') === String(value.value).normalize('NFC');
    case 'any':
      return true;
    case 'regex':
      return localMatches(value, actual);
    case 'disj':
      return value.items.some((it) => matchValue(actual, it));
    default:
      return false;
  }
}

// A user regex is a substring search, read by the translator the search's
// compiler also sends through (userRegex.js `localMatches`), so a rule
// matches what the search that found the sentence matched.

// Does an edge label satisfy a Label AST? `-[nsubj]->` is the exact label;
// `-[1=nsubj]->` is the main type, any subtype. An edge of the enhanced graph
// carries Grew's `E:` on its label here, and the label is asked of the side the
// edge belongs to (edgeLabel.js, the reading the search compiler shares).
export function labelMatches(label, actual) {
  const side = splitLabel(label)[isEnhancedLabel(actual) ? 'enhanced' : 'basic'];
  return side ? bareLabelMatches(side, bareLabel(actual)) : false;
}

function bareLabelMatches(label, actual) {
  if (label.type === 'any') return true;
  if (label.type === 'list') {
    const hit = label.labels.includes(actual);
    return label.negated ? !hit : hit;
  }
  if (label.type === 'regex') return localMatches(label, actual);
  if (label.type === 'features') {
    refuseUnnumbered(label); // a command's label comes here unread
    // Each number names a part by position: `2=pass` is the second part.
    const parts = actual.split(':');
    return label.feats.every((f) => {
      const from = Number(f.key) - 1;
      return parts.slice(from, from + f.val.split(':').length).join(':') === f.val;
    });
  }
  return false;
}

// X ->> Y: Y is reachable from X along non-loop edges (optionally with one
// of the listed labels).
function checkDominates(g, item, nodes) {
  // A path runs through one graph, as the search compiler has it: the tree
  // when unlabelled, the extras when every label is an `E:` one.
  const labelled = item.label && item.label.type !== 'any';
  const enhanced = labelled && item.label.labels.some(isEnhancedLabel);
  const allowed = labelled ? new Set(item.label.labels) : null;
  const start = nodes.get(item.left.id);
  const goal = nodes.get(item.right.id);
  return descendants(g, start, allowed, enhanced).has(goal);
}

// Nodes strictly below `start` (self-loops ignored).
function descendants(g, start, allowed = null, enhanced = false) {
  const seen = new Set();
  const queue = [start];
  while (queue.length) {
    const cur = queue.shift();
    for (const e of g.edges.values()) {
      if (e.src !== cur || e.tgt === e.src || seen.has(e.tgt)) continue;
      if (isEnhancedLabel(e.label) !== enhanced) continue;
      if (allowed && !allowed.has(e.label)) continue;
      seen.add(e.tgt);
      queue.push(e.tgt);
    }
  }
  return seen;
}

// e1 >< e2: the two edges' endpoints interleave.
function checkCross(ctx, item, edges) {
  const g = ctx.graph;
  const e1 = g.edges.get(edges.get(item.left));
  const e2 = g.edges.get(edges.get(item.right));
  if (!e1 || !e2) {
    throw new GrewUnsupportedError(
      'cross-unknown-edge',
      t('Edge crossing (><) needs two named edges declared in the pattern.'),
    );
  }
  const span = (e) => [g.nodes.get(e.src).pos, g.nodes.get(e.tgt).pos].sort((a, b) => a - b);
  const [a1, a2] = span(e1);
  const [b1, b2] = span(e2);
  return (a1 < b1 && b1 < a2 && a2 < b2) || (b1 < a1 && a1 < b2 && b2 < a2);
}

// --- global block ---

function checkGlobals(globals, g) {
  return globals.every((item) =>
    item.kind === 'globalflag' ? checkFlag(item.name, g) : checkMeta(item, g),
  );
}

function checkFlag(name, g) {
  switch (name) {
    case 'is_projective':
      return isProjective(g);
    case 'is_not_projective':
      return !isProjective(g);
    case 'is_forest':
      return isForest(g);
    case 'is_not_forest':
      return !isForest(g);
    case 'is_cyclic':
      return hasCycle(g);
    case 'is_not_cyclic':
      return !hasCycle(g);
    default:
      throw new GrewUnsupportedError(name, t('Unsupported global constraint: {name}', { name }));
  }
}

// The tree flags and projectivity read the structure between words; the
// anchor's root edge is not part of it (every sentence would be non-
// projective otherwise).
function isForest(g) {
  const heads = new Map();
  for (const e of structureEdges(g)) heads.set(e.tgt, (heads.get(e.tgt) || 0) + 1);
  if ([...heads.values()].some((n) => n > 1)) return false;
  return !hasCycle(g);
}

function hasCycle(g) {
  const out = new Map();
  for (const e of structureEdges(g)) {
    if (!out.has(e.src)) out.set(e.src, []);
    out.get(e.src).push(e.tgt);
  }
  const state = new Map(); // 1 = on stack, 2 = done
  const visit = (id) => {
    state.set(id, 1);
    for (const nxt of out.get(id) || []) {
      const s = state.get(nxt);
      if (s === 1) return true;
      if (!s && visit(nxt)) return true;
    }
    state.set(id, 2);
    return false;
  };
  for (const id of g.nodes.keys()) if (!state.get(id) && visit(id)) return true;
  return false;
}

// Projective as the search reads it (compile.js emitGlobalFlag): no two arcs of
// the tree cross and none passes over the root word, the one the anchor heads
// whatever its label. The anchor stands before every word, so such an arc
// crosses the anchor's own. A word with no head is unfinished annotation, not a
// crossing.
export function isProjective(g) {
  const pos = (id) => g.nodes.get(id).pos;
  const arcs = [...g.edges.values()]
    .filter((e) => !isEnhancedLabel(e.label))
    .map((e) => [pos(e.src), pos(e.tgt)].sort((a, b) => a - b));
  return !arcs.some(([lo, hi]) => arcs.some(([lo2, hi2]) => lo < lo2 && lo2 < hi && hi < hi2));
}

function checkMeta(item, g) {
  const { key, op, value } = item;
  const actual = key.toLowerCase() === 'text' ? g.sentence.text : g.sentence.metadata?.[key];
  if (op === 'undefined') return actual === undefined;
  if (actual === undefined) return false;
  // A comment with no value (`# checked`) is stored as true, which is no text.
  if (typeof actual !== 'string') return op === '<>' || value.type === 'any';
  const hit = key.toLowerCase() === 'text' ? matchText(actual, value) : matchValue(actual, value);
  return op === '=' ? hit : !hit;
}

// A sentence's text runs on over the space or line break before the next
// sentence, which a literal does not hold (compile.js emitGlobalMeta).
function matchText(text, value) {
  if (value.type === 'disj') return value.items.some((it) => matchText(text, it));
  if (value.type !== 'lit') return matchValue(text, value);
  return matchValue(text.trimEnd(), { ...value, value: String(value.value).trimEnd() });
}
