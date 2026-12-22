// A sentence as a small mutable graph: what the local matcher reads and the
// rewriting commands change. Built from one row of `ConlluDocument.sentences`,
// so node ids are syntactic-word token ids and edge ids are relation ids, and
// every node remembers the span ids behind its features (the address book
// diff.js needs to turn a changed graph back into writes).
//
// Grew features map onto the UD columns the way the search compiler maps them
// (compile.js): `form`, `lemma`, `upos`, `xpos` are the column features (case-
// insensitive names), anything else is a FEATS key.
//
// The root is modelled as Grew models it: an anchor node at position 0 whose
// only feature is `form=__0__`, and a `root` edge from the anchor to the root
// word. The UD import stores that edge as a self-loop on the root word; the
// conversion happens here on the way in and in diff.js on the way out. So
// `X []` matches the anchor (as in Grew), `X [upos]` does not, and `shift`
// needs no special case for the root.
import { normalizeFeature } from '../../utils/feats.js';
import { isSuppressor } from '../../domain/enhancedGraph.js';
import { isEnhancedLabel, bareLabel, compactLabel } from '../edgeLabel.js';

const COLUMNS = { form: 'form', lemma: 'lemma', upos: 'upos', xpos: 'xpos' };

export const ANCHOR = '__0__';

// The column a Grew feature name addresses, or null for a FEATS key.
export const columnOf = (name) => COLUMNS[String(name).toLowerCase()] || null;

const emptyNode = (id, pos) => ({
  id,
  pos,
  form: '',
  lemma: undefined,
  upos: undefined,
  xpos: undefined,
  feats: new Map(),
  moreFeats: new Map(),
  spanIds: { form: null, lemma: null, upos: null, xpos: null, features: new Map() },
  spanMeta: { form: null, lemma: null, upos: null, xpos: null, features: new Map() },
  substring: '',
  wordId: null,
  wordHasMultiple: false,
  anchor: false,
  deleted: false,
});

export function graphFromSentence(row) {
  const nodes = new Map();
  const order = [ANCHOR];
  nodes.set(ANCHOR, { ...emptyNode(ANCHOR, 0), form: ANCHOR, anchor: true });
  for (const entry of row.tokens) {
    // A word with no UD word yet is shown in the grid (sentenceRows.js) but is
    // no node: the server's search cannot find it, and a rule has nothing to
    // write to until a write on it in the grid makes it.
    if (entry.virtual) continue;
    const id = entry.token.id;
    const n = emptyNode(id, order.length);
    for (const f of entry.feats) {
      // The same reading of a pair every writer of one uses (utils/feats.js).
      // A span holding no complete pair is not a feature: Grew's model is
      // name and value, and this graph is what a rule matches and writes back.
      const feature = normalizeFeature(f.value);
      if (!feature) continue;
      // A file may give a word one feature twice (`Case=Acc|Case=Nom`), which
      // the import keeps. The last is the feature's value and the others stand
      // beside it, each with its span: a pattern reads them all, as the search
      // does, and a command that sets or removes the feature leaves none.
      if (n.feats.has(feature.key)) {
        if (!n.moreFeats.has(feature.key)) n.moreFeats.set(feature.key, []);
        n.moreFeats.get(feature.key).push({
          value: n.feats.get(feature.key),
          spanId: n.spanIds.features.get(feature.key),
        });
      }
      n.feats.set(feature.key, feature.value);
      n.spanIds.features.set(feature.key, f.id);
      n.spanMeta.features.set(feature.key, f.metadata || null);
    }
    n.form = entry.tokenForm ?? '';
    n.lemma = entry.lemma?.value ?? undefined;
    n.upos = entry.upos?.value ?? undefined;
    n.xpos = entry.xpos?.value ?? undefined;
    // Where each current value lives on the server (null = no span yet).
    for (const col of ['form', 'lemma', 'upos', 'xpos']) {
      n.spanIds[col] = entry[col]?.id || null;
      n.spanMeta[col] = entry[col]?.metadata || null;
    }
    n.substring = entry.word ? entry.wordForm : entry.tokenForm;
    n.wordId = entry.word?.id || null;
    n.wordHasMultiple = !!entry.wordHasMultipleMorphemes;
    nodes.set(id, n);
    order.push(id);
  }

  // Relations are anchored on lemma spans; resolve them to node ids. A
  // self-loop is the import's root: an edge from the anchor here.
  const nodeByLemmaSpan = new Map();
  for (const n of nodes.values()) if (n.spanIds.lemma) nodeByLemmaSpan.set(n.spanIds.lemma, n.id);
  const edges = new Map();
  const suppressors = [];
  const resolve = (rel) => {
    const src = nodeByLemmaSpan.get(rel.source);
    const tgt = nodeByLemmaSpan.get(rel.target);
    if (!src || !tgt) return null; // an inter-sentential or dangling relation
    return { id: rel.id, src: src === tgt ? ANCHOR : src, tgt };
  };
  for (const rel of row.relations) {
    const ends = resolve(rel);
    if (ends)
      edges.set(rel.id, { ...ends, label: rel.value ?? '', metadata: rel.metadata || null });
  }
  // The enhanced layer's extra edges, labelled as Grew labels them. A
  // suppressor is not an edge: Grew has no word for a basic edge the enhanced
  // graph leaves out, so no rule sees one. They are kept beside the edges
  // only so the diff can take away one whose basic edge a rule removed.
  for (const rel of row.enhancedRelations || []) {
    const ends = resolve(rel);
    if (!ends) continue;
    if (isSuppressor(rel)) suppressors.push(ends);
    else {
      edges.set(rel.id, {
        ...ends,
        label: compactLabel(rel.value ?? '', true),
        metadata: rel.metadata || null,
      });
    }
  }
  return {
    sentence: {
      id: row.id,
      text: row.text,
      metadata: row.sentenceToken?.metadata || {},
    },
    nodes,
    order,
    edges,
    suppressors,
    nextId: 1,
  };
}

// A deep copy the commands can change while the original stays for the diff.
export function cloneGraph(g) {
  const nodes = new Map();
  for (const n of g.nodes.values()) {
    nodes.set(n.id, {
      ...n,
      feats: new Map(n.feats),
      moreFeats: new Map(n.moreFeats),
      spanIds: { ...n.spanIds, features: new Map(n.spanIds.features) },
      spanMeta: { ...n.spanMeta, features: new Map(n.spanMeta.features) },
    });
  }
  const edges = new Map();
  for (const e of g.edges.values()) edges.set(e.id, { ...e });
  return {
    sentence: g.sentence,
    nodes,
    order: [...g.order],
    edges,
    suppressors: g.suppressors,
    nextId: g.nextId,
  };
}

// Live nodes in linear order, the anchor first.
export const liveNodes = (g) => g.order.map((id) => g.nodes.get(id)).filter((n) => !n.deleted);

// Edges between words: the dependency TREE, without the anchor's root edge and
// without the enhanced graph's extra edges. The tree flags and projectivity
// are questions about the tree.
export const structureEdges = (g) =>
  [...g.edges.values()].filter(
    (e) => e.src !== ANCHOR && e.src !== e.tgt && !isEnhancedLabel(e.label),
  );

export function getFeat(node, name) {
  const col = columnOf(name);
  if (col) return node[col];
  return node.feats.get(String(name));
}

// Every value a node has under a feature name: none, one, or the several of a
// feature given twice.
export function getFeats(node, name) {
  const value = getFeat(node, name);
  if (value === undefined) return [];
  const more = columnOf(name) ? null : node.moreFeats.get(String(name));
  return [value, ...(more || []).map((m) => m.value)];
}

export function setFeat(node, name, value) {
  const col = columnOf(name);
  if (col) node[col] = value;
  else {
    node.feats.set(String(name), value);
    node.moreFeats.delete(String(name));
  }
}

export function delFeat(node, name) {
  const col = columnOf(name);
  if (col) node[col] = undefined;
  else {
    node.feats.delete(String(name));
    node.moreFeats.delete(String(name));
  }
}

// Edges in a stable order: by source position, target position, then id.
export function sortedEdges(g) {
  const pos = (id) => g.nodes.get(id)?.pos ?? 0;
  return [...g.edges.values()].sort(
    (a, b) =>
      pos(a.src) - pos(b.src) ||
      pos(a.tgt) - pos(b.tgt) ||
      String(a.id).localeCompare(String(b.id)),
  );
}

// A new edge id for an edge the commands add (never a server id).
export function freshEdgeId(g) {
  return `new-${g.nextId++}`;
}

// Whether the commands added this edge, rather than the server storing it.
export const isFresh = (e) => String(e.id).startsWith('new-');

// The UD deprel split the way Grew sees an edge label: `nsubj:pass` is
// `1=nsubj, 2=pass`. Returns ['nsubj', 'pass']. The `E:` of an enhanced edge
// is no part of the deprel (it is `enhanced=yes`), so it is left out.
export const labelParts = (label) => {
  const bare = bareLabel(label);
  return bare === '' ? [] : bare.split(':');
};
export const joinLabel = (parts) => parts.filter((p) => p != null && p !== '').join(':');
