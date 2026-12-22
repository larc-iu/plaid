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
import { nodesOf, scopesOf } from '../scopes.js';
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

// Every choice of nodes that can stand on the anchor together, given whether two
// nodes may be one.
function anchorSets(ids, mayBeOne) {
  let sets = [new Set()];
  for (const id of ids) {
    const joined = sets
      .filter((on) => [...on].every((other) => mayBeOne(id, other)))
      .map((on) => new Set([...on, id]));
    sets = [...sets, ...joined];
  }
  return sets.filter((on) => on.size);
}

// The rule once for each such choice, without its `without` blocks, or null
// where an ordinary root will do for one. A node of a `with` may stand on the
// anchor as well as one of the pattern. Two blocks may use one name for two
// nodes, so a block's own node goes by the block and the name.
function anchorReadings(rule) {
  const { pattern, withs, globals } = scopesOf(rule);
  const blocks = [pattern, ...withs].map((block, b) => ({
    ...block,
    key: (id) => (pattern.nodes.includes(id) ? `0 ${id}` : `${b} ${id}`),
  }));
  const [main] = blocks;
  const owners = new Map(
    blocks.flatMap((block) => block.nodes.map((id) => [block.key(id), { block, id }])),
  );
  const mayBeOne = (a, b) => {
    const [x, y] = [owners.get(a), owners.get(b)];
    if (x.block !== y.block && x.block !== main && y.block !== main) return true;
    return x.block.loose.has(x.id) || y.block.loose.has(y.id);
  };
  // What each block leaves to ask with the nodes of `on` on the anchor, or null
  // where one of its clauses cannot hold.
  const read = (on) => {
    const left = blocks.map(({ items, nodes, key }) => {
      const names = new Set([...pattern.nodes, ...nodes].filter((id) => on.has(key(id))));
      return items.map((item) => clauseOnAnchor(item, names));
    });
    return left.flat().includes(null) ? null : left.map((clauses) => clauses.flat());
  };

  const readings = [];
  const ids = [...owners.keys()];
  const able = ids.filter((id) => read(new Set([id])));
  const hasEdge = blocks.some(({ items }) => items.some((item) => item.kind === 'edge'));
  for (const on of anchorSets(able, mayBeOne)) {
    // With every node on the anchor and no edge there is no word to change. (A
    // request with no node in its pattern matches the sentence as a whole.)
    if (pattern.nodes.length && on.size === ids.length && !hasEdge) continue;
    const left = read(on);
    if (!left) continue;
    if (left.flat().every((c) => !c.src?.anchor || canBeRoot(c.label))) return null;
    // A word whose clauses are all left out is still a word of the pattern, and
    // no block's own.
    const [clauses, ...filters] = left;
    const kept = nodesOf(clauses);
    const bare = pattern.nodes
      .filter((id) => !on.has(main.key(id)) && !kept.includes(id))
      .map((id) => ({ kind: 'node', id, alts: [[]] }));
    readings.push({
      ...rule,
      blocks: [
        { type: 'pattern', items: [...clauses, ...bare] },
        ...filters.map((items, i) => ({
          type: 'with',
          items,
          nonInjective: [...withs[i].loose],
        })),
        { type: 'global', items: globals },
      ],
    });
  }
  return readings;
}
