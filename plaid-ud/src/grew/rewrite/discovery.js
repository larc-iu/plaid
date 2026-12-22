// The queries that name the documents a rule could change, so that a rewrite
// reads those and no others (runner.js).
//
// They may name a document too many, which the local matcher then finds nothing
// in, and never one too few. The search's own query is short in two ways, and
// both are made up for here:
//
// - To a rule the root anchor (graph.js) is a node, and a search has words
//   alone. Where a node could stand on the anchor by an ordinary root, labelled
//   `root`, nearly every document has a match and all of them are read. Where
//   its edges are labelled otherwise (an import keeps `0 obj`), the rule is
//   asked once more with those edges read as root relations, which are stored
//   as loops.
// - In a `without`, a lexicon field stands for the entries the pattern left,
//   which only the matcher knows. Excluding every entry's value would lose
//   sentences, so such a block is not asked at all.

import { compileGrew } from '../compile.js';
import { bareLabel } from '../edgeLabel.js';
import { localMatches } from '../userRegex.js';
import { ANCHOR } from './graph.js';

/**
 * The compiled queries of `rule`, or null where every document is to be read.
 * Throws where the search refuses the rule.
 */
export function discoveryQueries(rule, layerInfo, opts) {
  const compiled = compileGrew(withoutLexiconBlocks(rule), layerInfo, opts);
  if (compiled.impossible) return [];
  const onAnchor = anchorReadings(rule);
  if (!onAnchor) return null;
  const more = onAnchor.map((reading) => compileGrew(reading, layerInfo, opts));
  return [compiled, ...more].map((c) => c.query);
}

const isLexicon = (v) =>
  !!v && (v.type === 'lexref' || (v.type === 'disj' && v.items.some(isLexicon)));
const asksLexicon = (item) =>
  isLexicon(item.value) ||
  (item.kind === 'node' && item.alts.some((alt) => alt.some((fi) => isLexicon(fi.value))));

const withoutLexiconBlocks = (rule) => ({
  ...rule,
  blocks: rule.blocks.filter((b) => b.type !== 'without' || !b.items.some(asksLexicon)),
});

// --- a node on the root anchor ---

// The anchor has a form and no other feature.
const formIsAnchors = (v) => {
  if (v.type === 'any') return true;
  if (v.type === 'lit') return v.value === ANCHOR;
  if (v.type === 'disj') return v.items.some(formIsAnchors);
  if (v.type === 'regex') return localMatches(v, ANCHOR);
  return false;
};
const anchorHas = ({ name, op, value }) => {
  // name-ok: `form` is Grew's own feature name in a pattern, not a layer's display name.
  if (name.toLowerCase() !== 'form') return op === 'undefined';
  if (op === '=') return formIsAnchors(value);
  if (op === '<>') return !formIsAnchors(value);
  return op === 'defined';
};

// Whether an edge label could stand for an ordinary root's.
const canBeRoot = (label) => {
  if (label?.type === 'list') {
    const names = label.labels.some((l) => bareLabel(l) === 'root');
    return label.negated ? !names : names;
  }
  if (label?.type === 'features')
    return label.feats.every((f) => f.key === 'enhanced' || (f.key === '1' && f.val === 'root'));
  return label?.type === 'regex' ? localMatches(label, 'root') : true;
};

// Clause `item` with the nodes of `on` standing on the anchor: the clauses it
// leaves to ask, or null where it cannot hold. It comes before every word and
// nothing leads to it. What an order, a distance or a path says of the words
// is left out, which names more documents and never fewer.
function clauseOnAnchor(item, on) {
  switch (item.kind) {
    case 'node':
      if (!on.has(item.id)) return [item];
      return item.alts.some((alt) => alt.every(anchorHas)) ? [] : null;
    case 'nodefeat':
      if (!on.has(item.node)) return [item];
      return anchorHas({ name: item.feat, op: item.op, value: item.value }) ? [] : null;
    case 'featcmp':
      return on.has(item.left.node) || on.has(item.right.node) ? null : [item];
    case 'order':
      if (on.has(item.right)) return null;
      return on.has(item.left) ? [] : [item];
    case 'dist':
      return on.has(item.a) || on.has(item.b) ? [] : [item];
    case 'edge':
      if (on.has(item.tgt.id)) return null;
      return on.has(item.src.id) ? [{ ...item, src: { anchor: true } }] : [item];
    case 'dominates': {
      if (on.has(item.right.id)) return null;
      if (!on.has(item.left.id)) return [item];
      // A path from the anchor begins with a root relation.
      const { label } = item;
      return [{ kind: 'edge', src: { anchor: true }, tgt: { wild: true }, label }];
    }
    case 'cross':
      return [];
    default:
      return [item];
  }
}

const nodesOf = (item) => {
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
      return [item.src.id, item.tgt.id];
    case 'dominates':
      return [item.left.id, item.right.id];
    default:
      return [];
  }
};

// Every choice of nodes that can stand on the anchor together. Two nodes are
// two different ones unless one of them is written `X$`.
function anchorSets(ids, loose) {
  let sets = [new Set()];
  for (const id of ids) {
    const joined = sets
      .filter((on) => loose.has(id) || [...on].every((other) => loose.has(other)))
      .map((on) => new Set([...on, id]));
    sets = [...sets, ...joined];
  }
  return sets.filter((on) => on.size);
}

// The rule once for each such choice, without its `without` blocks, or null
// where an ordinary root will do for one.
function anchorReadings(rule) {
  const items = rule.blocks
    .filter((b) => b.type === 'pattern' || b.type === 'with')
    .flatMap((b) => b.items);
  const ids = [...new Set(items.flatMap(nodesOf).filter(Boolean))];
  const able = ids.filter((id) => items.every((item) => clauseOnAnchor(item, new Set([id]))));
  const globals = rule.blocks.filter((b) => b.type === 'global');
  const readings = [];
  for (const on of anchorSets(able, new Set(rule.nonInjective || []))) {
    // With every node on the anchor and no edge there is no word to change.
    if (on.size === ids.length && !items.some((item) => item.kind === 'edge')) continue;
    const left = items.map((item) => clauseOnAnchor(item, on));
    if (left.includes(null)) continue;
    const clauses = left.flat();
    if (clauses.every((c) => !c.src?.anchor || canBeRoot(c.label))) return null;
    readings.push({ ...rule, blocks: [{ type: 'pattern', items: clauses }, ...globals] });
  }
  return readings;
}
