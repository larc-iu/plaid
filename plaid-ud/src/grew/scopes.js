// What a request's match is made of, and what only filters it, as Grew has it
// (https://grew.fr/doc/request/).
//
// The `pattern` blocks together are the pattern, and a match places its nodes
// and its named edges. Each `with` then keeps the matches it holds of, and each
// `without` those it does not hold of, every block on its own. A name the
// pattern does not give is the block's own: it is no part of the match, and two
// blocks that use one name speak of two things.
//
// The compiler, the rule matcher and a rewrite's discovery all read a request
// through this, and so does the agent's port (plaid_agent/ud/grew.py).

/** The nodes one clause names, in order. */
export function nodesOfClause(item) {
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
      return [item.src.id, item.tgt.id].filter(Boolean);
    case 'dominates':
      return [item.left.id, item.right.id].filter(Boolean);
    default:
      return []; // a crossing names edges, whose own clauses name their ends
  }
}

/** The nodes a list of clauses names, in order of first mention. */
export const nodesOf = (items) => [...new Set(items.flatMap(nodesOfClause))];

/**
 * `{ pattern, withs, withouts, globals }`. `pattern` and each block have the
 * clauses (`items`), the nodes that are theirs (`nodes`) and the names written
 * `X$` as they read them (`loose`). `globals` is a list of clauses.
 *
 * A pattern node is loose wherever the request writes its `$`, and a block's own
 * node where that block does.
 */
export function scopesOf({ blocks, nonInjective = [] }) {
  const ofType = (type) => blocks.filter((b) => b.type === type);
  const items = ofType('pattern').flatMap((b) => b.items);
  const nodes = nodesOf(items);
  const loose = new Set(nonInjective.filter((id) => nodes.includes(id)));
  const filter = (block) => {
    const own = nodesOf(block.items).filter((id) => !nodes.includes(id));
    const marked = (block.nonInjective || []).filter((id) => own.includes(id));
    return { items: block.items, nodes: own, loose: new Set([...loose, ...marked]) };
  };
  return {
    pattern: { items, nodes, loose },
    withs: ofType('with').map(filter),
    withouts: ofType('without').map(filter),
    globals: ofType('global').flatMap((b) => b.items),
  };
}
