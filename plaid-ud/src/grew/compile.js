// Compile a Grew request AST (see parser.js / ast.js) into ONE Plaid query
// object suitable for `client.query()`. Pure compile-to-QL: anything that can't
// be expressed is rejected with a GrewUnsupportedError naming the feature.
//
// Data-model mapping (UD project layers, from getUdLayerInfo):
//   node  X            -> a token ?n_X on the morpheme/syntactic-word layer
//   upos/xpos/lemma    -> one span each, covering the token, on its span layer
//   FEATS Key=Value    -> one span per feature on the FEATS layer (value "Key=Value")
//   FEATS              -> any one of those spans, its whole "Key=Value"
//   form               -> the morpheme token's surface `value`
//   edge X-[r]->Y      -> a relation on the (lemma-hosted) deprel layer, with
//                         source = X's lemma span, target = Y's lemma span
//   sentence           -> a token ?S on the Sentences layer; every node is
//                         `within ?S`, scoping the whole pattern to one sentence
//
// A match is one row of what the query finds: the sentence, the pattern's nodes
// and its named edges. A `with` adds its clauses to the query under names of its
// own, which are not found, and a query's rows are distinct, so a match the block
// fits in several ways is still one. A `without` is a `not`.
//
// See docs/query.adoc for the QL clause set and its limits (or/seq expansion
// <=128 branches; nesting <=64).

import { GrewUnsupportedError } from './errors.js';
import { t } from '../../../plaid-ui/src/lib/i18n.js';
import {
  featDefinedRegex,
  featNeqRegex,
  featEqValue,
  featValueRegex,
  featurePairRegex,
  otherFeaturePairRegex,
  negatedLabelRegex,
  notExactlyRegex,
  featuresLabelRegex,
  sentenceTextRegex,
  notSentenceTextRegex,
  textRegex,
} from './regex.js';
import { splitLabel, compactLabel, bareLabel } from './edgeLabel.js';
import { serverRegex } from './userRegex.js';
import { nodesOf, scopesOf } from './scopes.js';

const COLUMN_FEATS = { upos: 'uposLayer', xpos: 'xposLayer', lemma: 'lemmaLayer' };

// The REGEXP UDF matches on `contains`, so "." means "at least one
// character": any span carrying a value, and no span carrying null.
const ANY_VALUE = { regex: '.' };
// `key = *` asks that the sentence has the key, whatever it holds, an empty
// text too.
const ANY_METADATA = { regex: '^' };
// A lexicon field with more distinct values than this is not turned into a
// value list for the search (the rule then visits every document).
const MAX_LEXICON_VALUES = 500;
const MAX_LINEAR_DISTANCE = 50;

const mentionsLexicon = (v) =>
  !!v && (v.type === 'lexref' || (v.type === 'disj' && v.items.some(mentionsLexicon)));

// A sentence's text, or a list of them, without the space at its end.
const trimmed = (v) => (Array.isArray(v) ? v.map((x) => x.trimEnd()) : v.trimEnd());

// A grouped count's rows as `{ value, count }`. Counting by an edge's label
// brings the layer back beside the value, and a relation of the enhanced layer
// is labelled the way a request names it, `E:nsubj`.
export function readCounts(results, layerInfo) {
  const enhancedId = layerInfo?.enhancedRelationLayer?.id;
  const out = [];
  for (const row of results || []) {
    const value = row[0];
    if (value == null || value === '') continue;
    const layer = row.length > 2 ? (row[1]?.id ?? row[1]) : null;
    out.push({
      value: compactLabel(value, layer != null && layer === enhancedId),
      count: Number(row[row.length - 1]) || 0,
    });
  }
  return out;
}

export function compileGrew(ast, layerInfo, opts = {}) {
  const c = new Compiler(layerInfo, opts);
  return c.compile(ast);
}

// How many alternatives `clauses` expand to, as core counts them: an `or` has
// its groups' together, and a `not` is one whatever is in it, but its own body
// is held to the same limit. Answers the widest of them.
const widestExpansion = (clauses) => {
  let widest = 1;
  const count = (list) =>
    list.reduce((n, [head, ...args]) => {
      if (head === 'not') widest = Math.max(widest, count(args));
      return head === 'or' ? n * args.reduce((sum, group) => sum + count(group), 0) : n;
    }, 1);
  return Math.max(count(clauses), widest);
};

// The edges a list of clauses names, each with the nodes at its ends.
const namedEdges = (items) =>
  new Map(
    items
      .filter((item) => item.kind === 'edge' && item.id)
      .map(({ id, src, tgt }) => [id, { srcId: src.id ?? null, tgtId: tgt.id ?? null }]),
  );

class Compiler {
  constructor(layerInfo, opts) {
    this.li = layerInfo || {};
    this.opts = opts;
    this.lexicons = null; // a rule's inline lexicons, set by compile()
    this.where = [];
    this.find = ['?S'];
    this.warnings = [];
    this.impossible = false;
    this.nFresh = 0;
    this.loose = new Set(); // pattern node ids written `X$`
    this.boundTop = new Set(); // pattern node ids, each bound at top level
    this.topLemma = new Map(); // node id -> top-level lemma span var
    this.edgesById = new Map(); // named edge id -> {srcId, tgtId}
    this.edgeLayerVar = new Map(); // named edge id -> the layer variable it was bound with
  }

  fresh(p = 'g') {
    return `?${p}${++this.nFresh}`;
  }

  layerId(key, feature) {
    const layer = this.li[key];
    if (!layer || !layer.id) {
      throw new GrewUnsupportedError(
        `layer:${feature || key}`,
        t('This project does not record {layer}. That constraint cannot be matched here.', {
          layer: feature || key,
        }),
      );
    }
    return layer.id;
  }

  compile(ast) {
    this.lexicons = ast.lexicons || null;
    const { pattern, withs, withouts, globals } = scopesOf(ast);
    this.loose = pattern.loose;
    const SENT = this.layerId('sentenceTokenLayer', 'Sentences');
    this.where.push(['token', '?S', { layer: SENT }]);

    // Bind every pattern node up front (so find vars are bound, and a filter
    // block can reference them as outer variables).
    for (const id of pattern.nodes) this.bindTopNode(id);
    this.edgesById = namedEdges(pattern.items);

    for (const item of pattern.items) this.emitClause(item, this.topCtx());
    withs.forEach((block, i) => this.emitWith(block, i + 1));
    for (const block of withouts) {
      const sub = [];
      this.emitFilter(block, this.notCtx(block, sub));
      // A block that asks nothing always holds, so nothing is without it.
      if (sub.length) this.where.push(['not', ...sub]);
      else this.impossible = true;
    }
    for (const item of globals) this.emitGlobal(item);

    // Injective matching: distinct named non-`$` nodes map to distinct tokens.
    const ids = [...pattern.nodes].sort();
    ids.forEach((id, i) => this.emitDistinct(id, ids.slice(i + 1), this.topCtx()));

    // Core's limits come in `opts.limits` (GET /info, `client.server.limits()`).
    // Without them the query is sent and core refuses it.
    const maxBranches = this.opts.limits?.queryBranches;
    const branches = widestExpansion(this.where);
    if (maxBranches != null && branches > maxBranches) {
      throw new GrewUnsupportedError(
        'branch-explosion',
        t(
          'This query expands to too many alternatives ({n} > {max}). Prefer value lists (a|b) over disjoint feature structures, or split the query.',
          { n: branches, max: maxBranches },
        ),
      );
    }

    // `countBy` turns the same pattern into a grouped aggregate: the hits are
    // not fetched at all, the server counts them by one field, and what comes
    // back is `[value, count]` pairs. Grew has `cluster` for this and it is in
    // the unsupported residue, so this is the shape UD offers instead.
    const grouped = this.opts.countBy ? this.groupClause(this.opts.countBy) : null;
    const query = grouped
      ? {
          where: [...this.where, ...grouped.where],
          // What the search lists is counted, so an edge to `*` counts once.
          return: {
            group: [grouped.variable, ...(grouped.also || [])],
            aggregates: [['count', ...this.find]],
          },
        }
      : {
          find: this.find,
          where: this.where,
          return: 'entities',
          orderBy: [
            ['?S', 'doc'],
            ['?S', 'begin'],
          ],
          limit: this.opts.limit || 200,
        };
    if (this.opts.projectId) query.scope = { projectIds: [this.opts.projectId] };
    return {
      query,
      warnings: this.warnings,
      impossible: this.impossible,
      // What the pattern named, so a caller can offer "count by" over it
      // without parsing the query text again.
      nodes: ids,
      edges: [...this.edgesById.keys()].sort(),
    };
  }

  // A `with` joins its clauses to the query, whose rows are distinct. That is the
  // fastest where edges tie its words to the pattern, and there are few ways to
  // place them. Where a word is loose in the sentence, the ways of several blocks
  // would multiply, so such a block is asked on its own: that it is not so that
  // it does not hold.
  emitWith(block, n) {
    const ctx = this.withCtx(block, n);
    const tied = this.tied(block.items);
    if (tied || block.items.some((item) => this.refusedInNot(item))) {
      this.emitFilter(block, { ...ctx, tied });
      return;
    }
    const sub = [];
    this.checkDepth(2);
    this.emitFilter(block, { ...ctx, list: sub, inNot: true, depth: 2 });
    this.where.push(['not', ['not', ...sub]]);
  }

  // Whether every word and edge of a block hangs on a word or edge of the
  // pattern by edges.
  tied(items) {
    const reached = new Set(this.boundTop);
    const edges = items.filter((item) => item.kind === 'edge' && !this.edgesById.has(item.id));
    const hangs = ({ src, tgt }) => reached.has(src.id) || reached.has(tgt.id);
    for (let before = -1; before !== reached.size; ) {
      before = reached.size;
      for (const { src, tgt } of edges.filter(hangs))
        for (const { id } of [src, tgt]) if (id) reached.add(id);
    }
    return edges.every(hangs) && nodesOf(items).every((id) => reached.has(id));
  }

  // Whether a clause is a comparison that cannot stand in a `not`.
  refusedInNot({ kind, op, left }) {
    return kind === 'featcmp' && (op !== '=' || !COLUMN_FEATS[left.feat.toLowerCase()]);
  }

  // The clauses of a `with` or `without` block, with each node of its own another
  // word than the pattern's and than the block's others.
  emitFilter({ items }, ctx) {
    for (const item of items) this.emitClause(item, ctx);
    const own = [...ctx.localBound];
    own.forEach((id, i) => this.emitDistinct(id, [...this.boundTop, ...own.slice(0, i)], ctx));
  }

  // Whether two nodes are always two words.
  toldApart(a, b, ctx) {
    return a !== b && !ctx.loose.has(a) && !ctx.loose.has(b);
  }

  // Node `id` is another word than each of `others`.
  emitDistinct(id, others, ctx) {
    for (const other of others) {
      if (this.toldApart(id, other, ctx))
        ctx.list.push(['!=', this.nodeVar(id, ctx), this.nodeVar(other, ctx)]);
    }
  }

  // The variable of a node or a named edge: the pattern's, or the block's own.
  // A `with` stands in the query itself, so its own names carry its number.
  nodeVar(id, ctx) {
    return this.boundTop.has(id) ? `?n_${id}` : `?${ctx.prefix}n_${id}`;
  }
  edgeVar(id, ctx) {
    return this.edgesById.has(id) ? `?e_${id}` : `?${ctx.prefix}e_${id}`;
  }

  newCtx(scope, list, loose) {
    return {
      scope,
      list,
      loose,
      inNot: false,
      depth: 0,
      tied: false,
      prefix: '',
      edges: new Map(),
      localBound: new Set(),
      localLemma: new Map(),
    };
  }
  topCtx() {
    return this.newCtx('top', this.where, this.loose);
  }
  withCtx({ items, loose }, n) {
    const ctx = this.newCtx('with', this.where, loose);
    return { ...ctx, prefix: `w${n}_`, edges: namedEdges(items) };
  }
  notCtx({ loose }, list) {
    return { ...this.newCtx('not', list, loose), inNot: true, depth: 1 };
  }

  // The extra `where` clauses that bind one field of one pattern node (or one
  // named edge) to a variable, for a grouped count. `spec` is
  // `{ node, field }`: `field` is a CoNLL-U column, a FEATS key, or 'label'
  // when `node` names an edge.
  groupClause(spec) {
    const variable = '?groupValue';
    const { node, field } = spec || {};
    if (!node || !field) {
      throw new GrewUnsupportedError('count-by', t('Nothing to count by.'));
    }

    if (field === 'label') {
      if (!this.edgesById.has(node)) {
        throw new GrewUnsupportedError(
          'count-by',
          t('The pattern has no edge named {name}.', { name: node }),
        );
      }
      // Grouped by layer as well, so an extra `nsubj` is counted as `E:nsubj`
      // and not into the tree's (the enhanced layer stores the bare deprel).
      // `readCounts` puts the prefix back.
      // An edge already bound through a layer variable is grouped by THAT
      // one. A second variable for the same layer would say nothing new.
      const bound = this.edgeLayerVar.get(node);
      const layer = bound || '?groupLayer';
      const cm = bound ? { value: { var: variable } } : { layer, value: { var: variable } };
      return { variable, also: [layer], where: [['relation', `?e_${node}`, cm]] };
    }

    if (!this.boundTop.has(node)) {
      throw new GrewUnsupportedError(
        'count-by',
        t('The pattern has no node named {name}.', { name: node }),
      );
    }
    const lower = String(field).toLowerCase();

    if (lower === 'form') {
      // A word's form is the Form span when it has one and the token's own text
      // otherwise, and a query cannot express "one or the other". Counting by
      // the Form span alone would silently miss every ordinary word, so this is
      // refused rather than answered wrongly.
      throw new GrewUnsupportedError(
        'count-by',
        t(
          'Counting by form is not supported: a form is a span on a multi-word token and the text itself otherwise.',
        ),
      );
    }

    const ctx = this.topCtx();
    if (COLUMN_FEATS[lower]) {
      const layer = this.layerId(COLUMN_FEATS[lower], lower);
      const span = this.fresh('grp');
      this.where.push(['span', span, { layer }]);
      this.where.push(['covers', span, this.nodeTok(node, ctx)]);
      return { variable, where: [['span', span, { value: { var: variable } }]] };
    }

    // FEATS as a whole: every feature span of the word, each its own group.
    if (lower === 'feats') {
      const span = this.fresh('grp');
      const FEATS = this.layerId('featuresLayer', 'Features');
      this.where.push(['span', span, { layer: FEATS, value: ANY_VALUE }]);
      this.where.push(['covers', span, this.nodeTok(node, ctx)]);
      return { variable, where: [['span', span, { value: { var: variable } }]] };
    }

    // A FEATS key: the span's value is the whole `Key=Value`, so the group is
    // that string. Counting `Number` gives `Number=Sing` and `Number=Plur`,
    // which is the honest answer and the one the picker's values look like.
    const FEATS = this.layerId('featuresLayer', 'Features');
    const span = this.fresh('grp');
    this.where.push(['span', span, { layer: FEATS, value: { regex: featDefinedRegex(field) } }]);
    this.where.push(['covers', span, this.nodeTok(node, ctx)]);
    return { variable, where: [['span', span, { value: { var: variable } }]] };
  }

  bindTopNode(id) {
    this.boundTop.add(id);
    const MORPH = this.layerId('morphemeTokenLayer', 'word');
    this.where.push(['token', `?n_${id}`, { layer: MORPH }]);
    this.where.push(['within', `?n_${id}`, '?S']);
    this.find.push(`?n_${id}`);
    // Node feature structures are applied in the second pass (emitClause), so
    // multiple declarations of the same node compose rather than overwrite.
  }

  // --- ensure a node token / lemma span is bound in a given scope ---

  nodeTok(id, ctx) {
    const v = this.nodeVar(id, ctx);
    if (!this.boundTop.has(id) && !ctx.localBound.has(id)) {
      const MORPH = this.layerId('morphemeTokenLayer', 'word');
      ctx.list.push(['token', v, { layer: MORPH }]);
      // Where an edge leads to the word, that it is in the sentence is a check
      // on it. Asked plainly, the server may start from it and pair all the
      // words of a sentence: 30 s for two blocks of two edges, against 0.1 s.
      const inside = ['within', v, '?S'];
      ctx.list.push(ctx.tied ? ['not', ['not', inside]] : inside);
      ctx.localBound.add(id);
    }
    return v;
  }

  lemmaSpan(id, ctx) {
    const LEMMA = this.layerId('lemmaLayer', 'Lemma');
    if (this.topLemma.has(id)) return this.topLemma.get(id);
    if (!ctx.inNot && this.boundTop.has(id)) {
      const v = `?lem_${id}`;
      this.where.push(['span', v, { layer: LEMMA }]);
      this.where.push(['covers', v, this.nodeTok(id, ctx)]);
      this.topLemma.set(id, v);
      return v;
    }
    if (ctx.localLemma.has(id)) return ctx.localLemma.get(id);
    const v = this.fresh('lem');
    ctx.list.push(['span', v, { layer: LEMMA }]);
    ctx.list.push(['covers', v, this.nodeTok(id, ctx)]);
    ctx.localLemma.set(id, v);
    return v;
  }

  // The lemma span of some word of the sentence.
  anyLemmaSpan(ctx) {
    const [v, tok] = [this.fresh('lem'), this.fresh('t')];
    ctx.list.push(['span', v, { layer: this.layerId('lemmaLayer', 'Lemma') }]);
    ctx.list.push(['covers', v, tok], ['within', tok, '?S']);
    return v;
  }

  // --- clause emitters ---

  emitClause(item, ctx) {
    switch (item.kind) {
      case 'node':
        this.nodeTok(item.id, ctx); // ensure bound (no-op for an already-bound top node)
        this.emitNodeFeatures(item, ctx);
        break;
      case 'nodefeat':
        this.emitNodeFeat(item.node, { name: item.feat, op: item.op, value: item.value }, ctx);
        break;
      case 'featcmp':
        this.emitFeatCmp(item, ctx);
        break;
      case 'edge':
        this.emitEdge(item, ctx);
        break;
      case 'dominates':
        this.emitDominates(item, ctx);
        break;
      case 'order':
        this.emitOrder(item, ctx);
        break;
      case 'dist':
        this.emitDist(item, ctx);
        break;
      case 'cross':
        this.emitCross(item, ctx);
        break;
      default:
        throw new GrewUnsupportedError(
          item.kind,
          t('Unsupported clause: {kind}', { kind: item.kind }),
        );
    }
  }

  emitNodeFeatures(node, ctx) {
    const tv = this.nodeTok(node.id, ctx);
    if (node.alts.length === 1) {
      for (const fi of node.alts[0]) this.emitFeatItem(tv, node.id, fi, ctx);
      return;
    }
    // Disjunction of feature structures -> `or` with the token re-bound per group.
    const MORPH = this.layerId('morphemeTokenLayer', 'word');
    const groups = node.alts.map((alt) => {
      const sub = [];
      const gctx = {
        ...ctx,
        list: sub,
        depth: ctx.depth + 1,
        localBound: new Set([node.id]),
        localLemma: new Map(),
      };
      this.checkDepth(gctx.depth);
      sub.push(['token', tv, { layer: MORPH }]);
      for (const fi of alt) this.emitFeatItem(tv, node.id, fi, gctx);
      return sub;
    });
    ctx.list.push(['or', ...groups]);
  }

  emitFeatItem(tv, nodeId, fi, ctx) {
    this.emitNodeFeat(nodeId, fi, ctx, tv);
  }

  emitNodeFeat(nodeId, fi, ctx, tvIn) {
    const tv = tvIn || this.nodeTok(nodeId, ctx);
    const name = fi.name;
    const lower = name.toLowerCase();

    if (lower === 'form') return this.emitFormFeat(tv, fi, ctx);
    if (lower === 'feats') return this.emitFeatsWhole(tv, fi, ctx);

    if (COLUMN_FEATS[lower]) {
      const layer = this.layerId(COLUMN_FEATS[lower], lower);
      const av = this.fresh('s');
      // A span with a null value is not a feature. The Lemma layer carries one
      // on every word a dependency relation touches, whatever the LEMMA column
      // said, because relations hang off lemma spans (ConlluDocument's
      // `needsLemma`). Testing the span's EXISTENCE therefore called every
      // headed word lemmatized and `[!lemma]` matched nothing at all on an
      // unlemmatized treebank, while the local rewrite matcher read the same
      // span as undefined (rewrite/graph.js maps a null value to undefined).
      // ANY_VALUE is what makes both engines answer alike.
      if (fi.op === 'undefined') {
        ctx.list.push(['not', ['span', av, { layer, value: ANY_VALUE }], ['covers', av, tv]]);
        return;
      }
      const cm = { layer };
      if (fi.op === '=') {
        const vc = this.valueConstraint(fi.value, ctx);
        if (vc !== undefined) cm.value = vc;
      } else if (fi.op === '<>') cm.value = { regex: notExactlyRegex(this.litValue(fi.value)) };
      // op 'defined' (and `=*`) -> the span must exist AND carry a value
      if (cm.value === undefined) cm.value = ANY_VALUE;
      ctx.list.push(['span', av, cm]);
      ctx.list.push(['covers', av, tv]);
      return;
    }

    // FEATS feature (Key=Value spans on the features layer).
    const FEATS = this.layerId('featuresLayer', 'Features');
    const av = this.fresh('f');
    if (fi.op === 'undefined') {
      ctx.list.push([
        'not',
        ['span', av, { layer: FEATS, value: { regex: featDefinedRegex(name) } }],
        ['covers', av, tv],
      ]);
      return;
    }
    let value;
    if (fi.op === 'defined') value = { regex: featDefinedRegex(name) };
    else if (fi.op === '<>') value = { regex: featNeqRegex(name, this.litValue(fi.value)) };
    else value = this.featValueConstraint(name, fi.value);
    ctx.list.push(['span', av, { layer: FEATS, value }]);
    ctx.list.push(['covers', av, tv]);
  }

  // `FEATS` names no feature: it is the word's features as a whole, each read
  // as its stored "Key=Value", and a constraint holds when one of them meets
  // it. So `[FEATS=re"Number"]` finds a word with any Number, `[FEATS=
  // "Number=Sing"]` one with exactly that feature, `[FEATS]` a word with a
  // feature and `[!FEATS]` one with none. The quick search, Count by FEATS and
  // its narrowing all write this. The local matcher reads it the same way
  // (rewrite/match.js `checkFeatsWhole`).
  emitFeatsWhole(tv, fi, ctx) {
    const FEATS = this.layerId('featuresLayer', 'Features');
    const av = this.fresh('f');
    if (fi.op === 'undefined') {
      ctx.list.push([
        'not',
        ['span', av, { layer: FEATS, value: { regex: featurePairRegex } }],
        ['covers', av, tv],
      ]);
      return;
    }
    if (mentionsLexicon(fi.value)) {
      throw new GrewUnsupportedError(
        'feats-lexicon',
        t(
          'A lexicon field cannot be matched against FEATS. Match one feature (X [Number=lex.field]).',
        ),
      );
    }
    let value;
    if (fi.op === '<>') value = { regex: otherFeaturePairRegex(this.litValue(fi.value)) };
    else if (fi.op === '=') value = this.valueConstraint(fi.value, ctx);
    if (value === undefined) value = { regex: featurePairRegex };
    ctx.list.push(['span', av, { layer: FEATS, value }]);
    ctx.list.push(['covers', av, tv]);
  }

  emitFormFeat(tv, fi, ctx) {
    if (fi.op === 'defined') return; // every token has a surface value
    if (fi.op === 'undefined') {
      throw new GrewUnsupportedError(
        '!form',
        t('Matching tokens with no surface form is not supported.'),
      );
    }
    const vc =
      fi.op === '<>'
        ? { value: { regex: notExactlyRegex(this.litValue(fi.value)) } }
        : { value: this.valueConstraint(fi.value, ctx) };
    // A word's form is its Form span where it has one, and its slice of the
    // text otherwise: the span is stored only while the two differ, which is
    // what the words inside a multiword token do. Both are asked, so a search
    // finds the words inside a contraction as readily as any other.
    const FORM = this.li.formLayer?.id;
    if (!FORM) {
      ctx.list.push(['token', tv, vc]);
      return;
    }
    const fv = this.fresh('fm');
    const any = this.fresh('fm');
    ctx.list.push([
      'or',
      [
        ['span', fv, { layer: FORM, ...vc }],
        ['covers', fv, tv],
      ],
      [
        ['token', tv, vc],
        ['not', ['span', any, { layer: FORM }], ['covers', any, tv]],
      ],
    ]);
  }

  emitFeatCmp(item, ctx) {
    // X.lemma = Y.lemma  /  X.upos <> Y.upos  — shared/compared value variables.
    const { left, op, right } = item;
    const lLayer = this.featLayerForCmp(left.feat);
    const rLayer = this.featLayerForCmp(right.feat);
    // A FEATS span is the whole "Key=Value", so only one key's compare.
    if ((lLayer.kind === 'feats' || rLayer.kind === 'feats') && left.feat !== right.feat) {
      throw new GrewUnsupportedError(
        'feats-cmp-names',
        t(
          'Comparing two different features is not supported. Compare one feature (X.Number = Y.Number).',
        ),
      );
    }
    if (op === '=') {
      const vv = this.fresh('v');
      this.bindFeatValueVar(left, lLayer, vv, ctx);
      this.bindFeatValueVar(right, rLayer, vv, ctx);
    } else {
      if (ctx.inNot) {
        throw new GrewUnsupportedError(
          'featcmp-neq-in-without',
          t('A feature inequality (X.f <> Y.f) cannot appear inside a `without` block.'),
        );
      }
      const v1 = this.fresh('v'),
        v2 = this.fresh('v');
      this.bindFeatValueVar(left, lLayer, v1, ctx);
      this.bindFeatValueVar(right, rLayer, v2, ctx);
      ctx.list.push(['!=', v1, v2]);
    }
  }

  featLayerForCmp(feat) {
    const lower = feat.toLowerCase();
    if (lower === 'form') {
      throw new GrewUnsupportedError(
        'form-cmp',
        t('Comparing `form` across nodes is not supported. Compare `lemma` instead.'),
      );
    }
    if (lower === 'feats') {
      throw new GrewUnsupportedError(
        'feats-cmp',
        t(
          'Comparing FEATS as a whole across nodes is not supported. Compare one feature (X.Number = Y.Number).',
        ),
      );
    }
    if (COLUMN_FEATS[lower])
      return { kind: 'column', layer: this.layerId(COLUMN_FEATS[lower], lower) };
    return { kind: 'feats', name: feat, layer: this.layerId('featuresLayer', 'Features') };
  }

  bindFeatValueVar(side, layerSpec, vv, ctx) {
    const tv = this.nodeTok(side.node, ctx);
    const av = this.fresh('s');
    if (layerSpec.kind === 'column') {
      ctx.list.push(['span', av, { layer: layerSpec.layer, value: { var: vv } }]);
    } else {
      // value var binds the whole "Key=Value"; require it be this feature's key.
      // Inside a `without` it is refused.
      if (ctx.inNot) {
        throw new GrewUnsupportedError(
          'feats-cmp-in-without',
          t('Comparing FEATS values across nodes is not supported inside a `without` block.'),
        );
      }
      ctx.list.push(['span', av, { layer: layerSpec.layer, value: { var: vv } }]);
      ctx.list.push(['~', `${av}.value`, featDefinedRegex(layerSpec.name)]);
    }
    ctx.list.push(['covers', av, tv]);
  }

  // The relation layers a label reads, each with the label's test on that side
  // (see edgeLabel.js). The enhanced layer always carries a value test, because
  // a suppressor is a row there with no value and is not an edge.
  edgeSides(label, ctx) {
    const split = splitLabel(label);
    const sides = [];
    if (split.basic) {
      const cm = { layer: this.layerId('relationLayer', 'Dependency') };
      const v = this.edgeValueConstraint(split.basic, ctx);
      if (v !== undefined) cm.value = v;
      sides.push(cm);
    }
    if (split.enhanced) {
      const layer = this.layerId('enhancedRelationLayer', 'enhanced dependency');
      sides.push({ layer, value: this.edgeValueConstraint(split.enhanced, ctx) ?? ANY_VALUE });
    }
    if (!sides.length) {
      throw new GrewUnsupportedError('edge-label', t('This edge label can match no edge.'));
    }
    return sides;
  }

  emitEdge(item, ctx) {
    // The root's head is the anchor node, which is no word (graph.js), and a
    // named source is bound to a word here. The server keeps a root as a loop
    // on its own word, so this clause would find nothing while the local
    // matcher finds every sentence. Refused, which sends a rewrite to read
    // every document, and tells a search the spelling that works. Every other
    // label is compiled as it is, and a rewrite asks for its roots apart
    // (rewrite/discovery.js, which writes a source on the anchor as `anchor`).
    const l = item.label;
    if (
      item.src.id &&
      l?.type === 'list' &&
      !l.negated &&
      l.labels.some((x) => bareLabel(x) === 'root')
    ) {
      throw new GrewUnsupportedError(
        'root-source',
        t(
          'The head of a root relation is not a word. Write * -[{labels}]-> {target} in a clause of its own.',
          {
            labels: l.labels.filter((x) => bareLabel(x) === 'root').join('|'),
            target: item.tgt.wild ? '*' : item.tgt.id,
          },
        ),
      );
    }
    const rv = item.id ? this.edgeVar(item.id, ctx) : this.fresh('r');
    // Only the pattern's named edges are part of a match.
    if (item.id && ctx.scope === 'top' && !this.find.includes(rv)) this.find.push(rv);
    const ends = {};
    if (item.src.id) ends.source = this.lemmaSpan(item.src.id, ctx);
    if (!item.tgt.wild) ends.target = this.lemmaSpan(item.tgt.id, ctx);
    // `* -> *` names no word, so it is tied to the sentence here, unless it asks
    // again of an edge the pattern has.
    const again = ctx.scope !== 'top' && this.edgesById.has(item.id);
    if (item.src.anchor || (!item.src.id && item.tgt.wild && !again))
      ends.target ??= this.anyLemmaSpan(ctx);
    if (item.src.anchor) ends.source = ends.target;
    const sides = this.edgeSides(item.label, ctx).map((cm) => ({ ...cm, ...ends }));
    this.emitRelation(item, rv, sides, ctx);
    // Nor is a root its own word's dependent, though it is stored as that loop.
    if (item.src.id && !(ends.target && this.toldApart(item.src.id, item.tgt.id, ctx))) {
      ctx.list.push(['!=', `${rv}.source`, `${rv}.target`]);
    }
  }

  emitRelation(item, rv, sides, ctx) {
    if (sides.length === 1) {
      ctx.list.push(['relation', rv, sides[0]]);
      return;
    }
    // Both graphs. Where the label asks the same of each (`X -> Y`, `1=nsubj`,
    // a regex), that is ONE clause on "a relation layer of the Lemma layer",
    // which costs no alternative. (It asks for a value, as the enhanced side
    // must, so a basic relation with no label at all is not found. Nothing
    // writes one.) An `or` doubles the query per edge.
    const [basic, enhanced] = sides;
    const sameTest = JSON.stringify(basic.value ?? ANY_VALUE) === JSON.stringify(enhanced.value);
    if (sameTest && this.lemmaHoldsOnlyDependencies()) {
      const lv = this.fresh('rl');
      if (item.id && ctx.scope === 'top') this.edgeLayerVar.set(item.id, lv);
      ctx.list.push(['relation', rv, { ...enhanced, layer: lv }]);
      ctx.list.push(['relation-layer', lv, { 'span-layer': this.layerId('lemmaLayer', 'Lemma') }]);
      return;
    }
    this.checkDepth(ctx.depth + 1);
    ctx.list.push(['or', ...sides.map((cm) => [['relation', rv, cm]])]);
  }

  // Whether every relation layer on the Lemma layer is one of the two this app
  // keeps there. Another app's layer on it would make "a relation layer of the
  // Lemma layer" say more than "the tree or the enhanced graph".
  lemmaHoldsOnlyDependencies() {
    const known = new Set([this.li.relationLayer?.id, this.li.enhancedRelationLayer?.id]);
    return (this.li.lemmaLayer?.relationLayers || []).every((l) => known.has(l.id));
  }

  emitDominates(item, ctx) {
    if (item.left.wild || item.right.wild) {
      throw new GrewUnsupportedError(
        'dominates-wildcard',
        t('Transitive dominance (->>) requires named endpoints.'),
      );
    }
    const a = this.lemmaSpan(item.left.id, ctx);
    const b = this.lemmaSpan(item.right.id, ctx);
    // A path runs through ONE layer. Unlabelled, that is the tree, which is
    // what dominance means in UD. A list of `E:` labels follows the extras.
    const labelled = item.label && item.label.type !== 'any';
    if (labelled && !(item.label.type === 'list' && !item.label.negated)) {
      throw new GrewUnsupportedError(
        'dominates-label',
        t(
          'A transitive edge (->>) may only carry a plain label or label list, not a regex/negation/subtype.',
        ),
      );
    }
    const split = labelled ? splitLabel(item.label) : { basic: null, enhanced: null };
    if (split.basic && split.enhanced) {
      throw new GrewUnsupportedError(
        'dominates-mixed',
        t('A transitive edge (->>) follows basic labels or E: labels, not both at once.'),
      );
    }
    const m = split.enhanced
      ? { layer: this.layerId('enhancedRelationLayer', 'enhanced dependency') }
      : { layer: this.layerId('relationLayer', 'Dependency') };
    const labels = (split.enhanced || split.basic)?.labels;
    if (labels) m.value = labels.length === 1 ? labels[0] : labels;
    if (this.toldApart(item.left.id, item.right.id, ctx)) {
      ctx.list.push(['related*', a, b, m]);
      return;
    }
    // A root is stored as a loop, which is no path from a word to itself. One
    // that is goes by another word, as it can in the enhanced graph.
    const around = [];
    const by = this.anyLemmaSpan({ ...ctx, list: around });
    around.push(['relation', this.fresh('r'), { ...m, source: a, target: by }]);
    around.push(['!=', a, by], ['related*', by, b, m]);
    if (a === b) {
      ctx.list.push(...around);
      return;
    }
    this.checkDepth(ctx.depth + 1);
    ctx.list.push([
      'or',
      [
        ['related*', a, b, m],
        ['!=', a, b],
      ],
      around,
    ]);
  }

  emitOrder(item, ctx) {
    const a = this.nodeTok(item.left, ctx);
    const b = this.nodeTok(item.right, ctx);
    ctx.list.push([item.op === '<<' ? 'precedes*' : 'precedes', a, b]);
  }

  emitDist(item, ctx) {
    const a = this.nodeTok(item.a, ctx);
    const b = this.nodeTok(item.b, ctx);
    const { fn, op, n } = item;
    if (fn === 'delta') return this.emitDelta(a, b, op, n, ctx);
    return this.emitLength(a, b, op, n, ctx);
  }

  // delta(a,b) = posB - posA. Positive chains via immediate `precedes`.
  emitDelta(a, b, op, k, ctx) {
    const chainAtLeast = (list, from, to, m) => {
      // posTo - posFrom >= m, for m >= 1
      let prev = from;
      for (let i = 1; i <= m - 1; i++) {
        prev = this.chainStep(list, prev);
      }
      list.push(['precedes*', prev, to]);
    };
    const chainExactPos = (list, from, to, m) => {
      // posTo - posFrom == m, for m >= 1
      let prev = from;
      for (let i = 1; i <= m - 1; i++) {
        prev = this.chainStep(list, prev);
      }
      list.push(['precedes', prev, to]);
    };
    const notBlock = (build) => {
      const sub = [];
      build(sub);
      this.checkDepth(ctx.depth + 1);
      ctx.list.push(['not', ...sub]);
    };

    this.checkDistBound(k);
    if (op === '=') {
      if (k === 0) ctx.list.push(['=', a, b]);
      else if (k > 0) chainExactPos(ctx.list, a, b, k);
      else chainExactPos(ctx.list, b, a, -k);
      return;
    }
    // comparisons supported for k >= 0
    if (k < 0)
      throw new GrewUnsupportedError(
        'delta-negative-threshold',
        t(
          'delta(X,Y) {op} {k} with a negative threshold is not supported. Use an exact delta or a non-negative threshold.',
          { op, k },
        ),
      );
    if (op === '>') {
      if (k === 0) ctx.list.push(['precedes*', a, b]);
      else chainAtLeast(ctx.list, a, b, k + 1);
      return;
    }
    if (op === '>=') {
      // Not before, rather than after: with `$` the two may be one word.
      if (k === 0) notBlock((sub) => sub.push(['precedes*', b, a]));
      else chainAtLeast(ctx.list, a, b, k);
      return;
    }
    if (op === '<') {
      if (k === 0) ctx.list.push(['precedes*', b, a]);
      else notBlock((sub) => chainAtLeast(sub, a, b, k));
      return;
    }
    if (op === '<=') {
      notBlock((sub) => chainAtLeast(sub, a, b, k + 1));
      return;
    }
  }

  emitLength(a, b, op, k, ctx) {
    this.checkDistBound(k);
    if (k < 0)
      throw new GrewUnsupportedError(
        'length-negative',
        t('length(X,Y) requires a non-negative number.'),
      );
    // length = |delta|. Express via delta in both directions.
    if (op === '=') {
      const g1 = [];
      this.emitDelta(a, b, '=', k, { ...ctx, list: g1 });
      const g2 = [];
      this.emitDelta(a, b, '=', -k, { ...ctx, list: g2 });
      ctx.list.push(['or', g1, g2]);
      return;
    }
    if (op === '>' || op === '>=') {
      const g1 = [];
      this.emitDelta(a, b, op, k, { ...ctx, list: g1 });
      const g2 = [];
      this.emitDelta(b, a, op, k, { ...ctx, list: g2 });
      ctx.list.push(['or', g1, g2]);
      return;
    }
    // length < k  /  length <= k  ==  -k (<|<=) delta (<|<=) k  ==  NOT(length >|>= ...)
    const strictOp = op === '<' ? '>=' : '>';
    const sub = [];
    this.emitLength(a, b, strictOp, k, { ...ctx, list: sub, depth: ctx.depth + 1, inNot: true });
    this.checkDepth(ctx.depth + 1);
    ctx.list.push(['not', ...sub]);
  }

  chainStep(list, prev) {
    const MORPH = this.layerId('morphemeTokenLayer', 'word');
    const cur = this.fresh('t');
    list.push(['token', cur, { layer: MORPH }]);
    list.push(['precedes', prev, cur]);
    return cur;
  }

  checkDistBound(k) {
    if (Math.abs(k) > MAX_LINEAR_DISTANCE) {
      throw new GrewUnsupportedError(
        'distance-too-large',
        t('delta/length distances above {max} are not supported.', { max: MAX_LINEAR_DISTANCE }),
      );
    }
  }

  emitCross(item, ctx) {
    const edge = (id) => this.edgesById.get(id) || ctx.edges.get(id);
    const e1 = edge(item.left);
    const e2 = edge(item.right);
    if (!e1 || !e2)
      throw new GrewUnsupportedError(
        'cross-unknown-edge',
        t('Edge crossing (><) needs two named edges declared in the pattern.'),
      );
    if (!e1.srcId || !e1.tgtId || !e2.srcId || !e2.tgtId) {
      throw new GrewUnsupportedError(
        'cross-wildcard',
        t('Edge crossing (><) requires both edges to have named endpoints.'),
      );
    }
    const ts = (id) => this.nodeTok(id, ctx);
    const groups = this.interleavings(ts(e1.srcId), ts(e1.tgtId), ts(e2.srcId), ts(e2.tgtId));
    ctx.list.push(['or', ...groups]);
  }

  // The orderings in which arcs {a1,a2} and {b1,b2} interleave (cross). Each
  // group is a strict-precedence chain over the four endpoint tokens.
  interleavings(a1, a2, b1, b2) {
    const chain = (w, x, y, z) => [
      ['precedes*', w, x],
      ['precedes*', x, y],
      ['precedes*', y, z],
    ];
    // a-endpoint before/after, b likewise; crossing = alternating a,b,a,b.
    return [
      chain(a1, b1, a2, b2),
      chain(a1, b2, a2, b1),
      chain(a2, b1, a1, b2),
      chain(a2, b2, a1, b1),
      chain(b1, a1, b2, a2),
      chain(b1, a2, b2, a1),
      chain(b2, a1, b1, a2),
      chain(b2, a2, b1, a1),
    ];
  }

  // --- global block ---

  emitGlobal(item) {
    if (item.kind === 'globalflag') return this.emitGlobalFlag(item);
    return this.emitGlobalMeta(item);
  }

  emitGlobalFlag(item) {
    const name = item.name;
    // Forest/acyclicity: constant-folded against the UD tree invariant (one
    // head per word, root self-loop, acyclic by construction). The parser
    // refuses is_tree and is_not_tree.
    const TRUE = new Set(['is_forest', 'is_not_cyclic']);
    const FALSE = new Set(['is_not_forest', 'is_cyclic']);
    if (TRUE.has(name)) {
      this.warnTreeInvariant();
      return;
    }
    if (FALSE.has(name)) {
      this.warnTreeInvariant();
      this.impossible = true;
      return;
    }
    if (name === 'is_projective' || name === 'is_not_projective') {
      // non-projective(S) = two arcs cross OR an arc covers the root word. The
      // arcs are scoped to ?S via `within`, so the engine localizes them to the
      // sentence's document automatically (no client-side doc correlation needed).
      const nonProj = ['or', this.crossingGroup(), this.rootCoverGroup()];
      this.checkDepth(3);
      if (name === 'is_projective') this.where.push(['not', nonProj]);
      else this.where.push(nonProj);
      return;
    }
    throw new GrewUnsupportedError(name, t('Unsupported global constraint: {name}', { name }));
  }

  warnTreeInvariant() {
    if (this._treeWarned) return;
    this._treeWarned = true;
    this.warnings.push(
      t(
        'Tree/cyclicity globals assume well-formed UD trees (one head per word, acyclic). Partially-annotated sentences may not satisfy that assumption.',
      ),
    );
  }

  // Projectivity test, in two non-recursive halves (both pure precedence over
  // endpoint tokens — no recursive `related*`, so both are fast AND legal inside
  // `not`). For a dependency tree, non-projective ⟺ two arcs cross OR an arc
  // covers the root word; either half alone misses cases the other catches.

  // "Two dependency arcs in ?S cross" — their four endpoint tokens interleave.
  crossingGroup() {
    const REL = this.layerId('relationLayer', 'Dependency');
    const e1 = this.fresh('pe'),
      e2 = this.fresh('pe');
    const h1 = this.fresh('ph'),
      d1 = this.fresh('pd'),
      h2 = this.fresh('ph'),
      d2 = this.fresh('pd');
    const h1t = this.fresh('pt'),
      d1t = this.fresh('pt'),
      h2t = this.fresh('pt'),
      d2t = this.fresh('pt');
    return [
      ['relation', e1, { layer: REL, source: h1, target: d1 }],
      ['relation', e2, { layer: REL, source: h2, target: d2 }],
      ['covers', h1, h1t],
      ['covers', d1, d1t],
      ['covers', h2, h2t],
      ['covers', d2, d2t],
      ['within', h1t, '?S'],
      ['within', d1t, '?S'],
      ['within', h2t, '?S'],
      ['within', d2t, '?S'],
      // The arcs are interchangeable, so the four orders that begin on the first
      // find every crossing.
      ['or', ...this.interleavings(h1t, d1t, h2t, d2t).slice(0, 4)],
    ];
  }

  // "A dependency arc covers the root word of ?S": the root word (the one whose
  // relation is stored as a loop, whatever its label) sits strictly between
  // some arc's endpoints.
  rootCoverGroup() {
    const REL = this.layerId('relationLayer', 'Dependency');
    const rr = this.fresh('prr'),
      rl = this.fresh('prl'),
      rt = this.fresh('prt');
    const e = this.fresh('pe'),
      h = this.fresh('ph'),
      d = this.fresh('pd'),
      ht = this.fresh('pt'),
      dt = this.fresh('pt');
    return [
      ['relation', rr, { layer: REL, source: rl, target: rl }],
      ['covers', rl, rt],
      ['within', rt, '?S'],
      ['relation', e, { layer: REL, source: h, target: d }],
      ['covers', h, ht],
      ['covers', d, dt],
      ['within', ht, '?S'],
      ['within', dt, '?S'],
      [
        'or',
        [
          ['precedes*', ht, rt],
          ['precedes*', rt, dt],
        ],
        [
          ['precedes*', dt, rt],
          ['precedes*', rt, ht],
        ],
      ],
    ];
  }

  emitGlobalMeta(item) {
    const { key, op, value } = item;
    const lower = key.toLowerCase();
    if (lower === 'text') {
      if (op === 'undefined')
        throw new GrewUnsupportedError(
          '!text',
          t('Matching sentences without text is not supported.'),
        );
      let test;
      if (op === '<>') test = { regex: notSentenceTextRegex(trimmed(this.litValue(value))) };
      else {
        const asked =
          value?.type === 'regex' ? { ...value, pattern: textRegex(value.pattern) } : value;
        test = this.valueConstraint(asked, this.topCtx());
        if (typeof test === 'string' || Array.isArray(test))
          test = { regex: sentenceTextRegex(trimmed(test)) };
      }
      this.where.push(['token', '?S', { value: test }]);
      return;
    }
    if (op === 'undefined') {
      this.where.push(['not', ['token', '?S', { metadata: { [key]: ANY_METADATA } }]]);
      return;
    }
    // A comment with no value (`# checked`) is stored as true, which is no text,
    // and a regex is matched against it as the text `1`. So `<>`, which holds of
    // it whatever is named, asks for the key and then for none of the values.
    if (op === '<>') {
      const named = { literal: this.litValue(value) };
      this.where.push(['token', '?S', { metadata: { [key]: ANY_METADATA } }]);
      this.where.push(['not', ['token', '?S', { metadata: { [key]: named } }]]);
      return;
    }
    const inner = this.valueConstraint(value) ?? ANY_METADATA;
    // A bare metadata value beginning with `?` reads as a variable, which the
    // engine refuses (400), so a value or a list of them goes as a literal.
    const spec = typeof inner === 'string' || Array.isArray(inner) ? { literal: inner } : inner;
    this.where.push(['token', '?S', { metadata: { [key]: spec } }]);
    if (value.type === 'regex')
      this.where.push(['not', ['token', '?S', { metadata: { [key]: true } }]]);
  }

  // --- value/label constraint builders ---

  valueConstraint(v, _ctx) {
    if (!v) return undefined;
    if (v.type === 'lexref') return this.lexiconValues(v);
    if (v.type === 'lit') return v.value;
    if (v.type === 'any') return undefined; // 'defined' handled by caller
    if (v.type === 'regex') return this.regexConstraint(v);
    if (v.type === 'disj') {
      if (v.items.every((it) => it.type === 'lit')) return v.items.map((it) => it.value);
      throw new GrewUnsupportedError(
        'regex-disjunction',
        t('A disjunction mixing regexes is not supported. Use separate clauses or a single regex.'),
      );
    }
    return undefined;
  }

  featValueConstraint(name, v) {
    if (v.type === 'lexref') return this.lexiconValues(v).map((x) => featEqValue(name, x));
    if (v.type === 'lit') return featEqValue(name, v.value);
    if (v.type === 'disj' && v.items.every((it) => it.type === 'lit'))
      return v.items.map((it) => featEqValue(name, it.value));
    if (v.type === 'regex') {
      const r = this.regexConstraint(v);
      return { regex: featValueRegex(name, r.regex) };
    }
    if (v.type === 'any') return { regex: featDefinedRegex(name) };
    throw new GrewUnsupportedError(
      'feature-value',
      t('Unsupported feature value for {name}.', { name }),
    );
  }

  // A person's regex, as the translator writes it for the server
  // (userRegex.js). It folds case itself, so it goes with no flags.
  regexConstraint(v) {
    return { regex: serverRegex(v) };
  }

  refuseLexicon() {
    throw new GrewUnsupportedError(
      'lexicon',
      t('A lexicon (lex.field) only works in a rewriting rule.'),
    );
  }

  // `lex.field` as a search constraint: the field's distinct values, so the
  // documents a lexicon rule could touch are found without a full scan. The
  // local matcher does the exact narrowing afterwards.
  lexiconValues(v) {
    const lex = this.lexicons?.[v.lex];
    if (!lex) this.refuseLexicon();
    if (!lex.fields.includes(v.field)) {
      throw new GrewUnsupportedError(
        'lexicon-field',
        t("Lexicon ''{lex}'' has no field ''{field}''.", { lex: v.lex, field: v.field }),
      );
    }
    const values = [...new Set(lex.entries.map((e) => e[v.field]))];
    if (!values.length || values.length > MAX_LEXICON_VALUES) {
      throw new GrewUnsupportedError(
        'lexicon-size',
        t("Lexicon ''{lex}'' is too large to narrow the search.", { lex: v.lex }),
      );
    }
    return values;
  }

  // What a `<>` compares with: a literal, or a list of them, none of which the
  // value is.
  litValue(v) {
    if (v && v.type === 'lit') return v.value;
    if (v && v.type === 'disj' && v.items.every((it) => it.type === 'lit'))
      return v.items.map((it) => it.value);
    if (v && v.type === 'lexref') this.refuseLexicon();
    if (v && (v.type === 'regex' || v.type === 'disj')) {
      throw new GrewUnsupportedError(
        'regex-inequality',
        t('A "<>" (not-equal) constraint must compare against a literal, not a regex.'),
      );
    }
    throw new GrewUnsupportedError('value', t('Expected a literal value.'));
  }

  edgeValueConstraint(label, _ctx) {
    if (!label || label.type === 'any') return undefined;
    if (label.type === 'list') {
      if (label.negated) return { regex: negatedLabelRegex(label.labels) };
      return label.labels.length === 1 ? label.labels[0] : label.labels;
    }
    if (label.type === 'regex') return this.regexConstraint(label);
    if (label.type === 'features') {
      if (!label.feats.every((f) => /^[1-9][0-9]*$/.test(f.key) && !f.neg)) {
        throw new GrewUnsupportedError(
          'edge-feature',
          t('Only numbered edge features (1=, 2=, …) and `enhanced` are supported.'),
        );
      }
      return { regex: featuresLabelRegex(label.feats) };
    }
    return undefined;
  }

  checkDepth(depth) {
    const maxDepth = this.opts.limits?.queryClauseDepth;
    if (maxDepth != null && depth > maxDepth) {
      throw new GrewUnsupportedError(
        'nesting-too-deep',
        t('Query nesting exceeds {max} levels.', { max: maxDepth }),
      );
    }
  }
}
