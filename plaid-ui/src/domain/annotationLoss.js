// What a delete or a split takes with it, counted on every layer of a text,
// whichever app made it, the way core's cascade and layer rules take it. No
// app is named here: a count is by layer, so an annotation layer that comes
// along later is counted like every other.
//
// The input is a text layer's token layers as the document read holds them
// (`textLayers[].tokenLayers`, each with `tokens`, `spanLayers[].spans`,
// `spanLayers[].relationLayers[].relations` and `vocabs[].vocabLinks`).
//
// Deleting a token deletes, in the same transaction:
//   - every token of a layer nested (transitively) under its layer whose
//     extent lies within it (begin >= its begin, end <= its end),
//   - every span whose tokens all go (one that keeps some of its tokens is
//     only cut down to them, and counted apart, as shortened),
//   - every relation with an end on a span left with no tokens,
//   - every vocabulary link whose tokens all go (shortened, like a span, when
//     it keeps some of them).
// Deleting a stretch of text deletes every token of every layer that lies
// within it, and so all of the above for each (countTextDeleteLoss).
// Words such a delete joins (wordJoins.js) lose what is nested under them.
// Splitting a token deletes every relation on a layer that declares
// `same-ancestor` over the split token's layer and whose ends then lie in
// different halves, an end lying where the smallest begin of its span's
// tokens is (core's place).
//
// No bare imports: plaid-ud's node suite imports this file by path. The one
// import that has some is lib/i18n.js, as in DocumentModel.js.

import { PROV, PROVENANCE_KEYS, isProtected } from '../../../plaid-client-js/src/provenance.js';
import { listOf, t } from '../lib/i18n.js';

const EMPTY = () => ({
  annotations: 0,
  spans: 0,
  relations: 0,
  content: 0,
  links: 0,
  // Spans and links that keep some of their tokens: cut down, not deleted.
  shortened: { annotations: 0, links: 0 },
  // The relations that go, by id, so a write's own patch can drop them.
  relationIds: [],
  byLayer: new Map(),
});

/** Whether a count holds anything a question should name. */
export const hasLoss = (loss) =>
  Boolean(
    loss &&
      (loss.annotations || loss.links || loss.shortened?.annotations || loss.shortened?.links),
  );

// Whether `loss` takes no more than `counted` (`{ annotations, links,
// shortened: { annotations, links } }`, null for nothing), each count on its
// own: one count that grew is a loss that grew, whatever the others did. The
// one rule for a question answered before a write and the write made again
// on a newer read (plaid-igt's transcript rows, REV-G1-2).
export const lossWithin = (loss, counted) => {
  const n = (x, key) => x?.[key] ?? 0;
  const cut = (x, key) => x?.shortened?.[key] ?? 0;
  return (
    n(loss, 'annotations') <= n(counted, 'annotations') &&
    n(loss, 'links') <= n(counted, 'links') &&
    cut(loss, 'annotations') <= cut(counted, 'annotations') &&
    cut(loss, 'links') <= cut(counted, 'links')
  );
};

const bump = (map, key, n = 1) => map.set(key, (map.get(key) || 0) + n);

// A token's metadata holds something of its own beyond provenance.
export const hasOwnContent = (token) =>
  Object.keys(token?.metadata || {}).some((k) => !PROVENANCE_KEYS.includes(k));

// A token that holds a person's work, as a tokenizer service counts it:
// content of its own, or a stamp a person verified or contributed (a person's
// merge or split of a machine tokenizer's token leaves only provenance).
export const holdsPersonsWork = (token) =>
  hasOwnContent(token) || (PROV.key in (token?.metadata || {}) && isProtected(token.metadata));

// Token layer id -> the token layers directly under it.
const childrenByParent = (tokenLayers) => {
  const childrenOf = new Map();
  for (const tl of tokenLayers || []) {
    if (!tl?.parentTokenLayer) continue;
    if (!childrenOf.has(tl.parentTokenLayer)) childrenOf.set(tl.parentTokenLayer, []);
    childrenOf.get(tl.parentTokenLayer).push(tl);
  }
  return childrenOf;
};

// The token layers nested (transitively) under `layerId`.
const nestedUnder = (childrenOf, layerId) => {
  const out = [];
  const queue = [layerId];
  while (queue.length) {
    for (const child of childrenOf.get(queue.shift()) || []) {
      out.push(child);
      queue.push(child.id);
    }
  }
  return out;
};

const within = (outer, tk) => tk.begin >= outer.begin && tk.end <= outer.end;

// Every token deleting `ids` takes, with the layer it is on: the tokens
// themselves (unless `under` says they stay: true for all, or a set of the
// ids that stay) and every token of a nested layer within one.
const dyingTokens = (layers, ids, under = false) => {
  const childrenOf = childrenByParent(layers);
  const stays = under instanceof Set ? (id) => under.has(id) : () => Boolean(under);
  const dying = new Map(); // token id -> token layer id
  for (const tl of layers) {
    const given = (tl.tokens || []).filter((tk) => ids.has(tk.id));
    if (!given.length) continue;
    given.forEach((tk) => {
      if (!stays(tk.id)) dying.set(tk.id, tl.id);
    });
    for (const nested of nestedUnder(childrenOf, tl.id)) {
      for (const tk of nested.tokens || []) {
        if (given.some((g) => within(g, tk))) dying.set(tk.id, nested.id);
      }
    }
  }
  return dying;
};

// Whether a layer declares a rule of `type`, under any app's namespace.
const declares = (layer, type) =>
  Object.values(layer?.constraints || {}).some(
    (list) => Array.isArray(list) && list.some((c) => c?.type === type),
  );

/** The ids of the tokens on layers that declare `single-link`, in any namespace. */
export const singleLinkTokens = (tokenLayers) =>
  new Set(
    (tokenLayers || [])
      .filter((l) => declares(l, 'single-link'))
      .flatMap((l) => (l.tokens || []).map((tk) => tk.id)),
  );

/**
 * Core's single-link remedy (plaid-core `remedy-single-link!`), the one copy
 * on the client: `byToken` maps a token to the ids of the links it is the
 * only token of after a write, and `touched` holds the links the write cut
 * down. A token with two or more such links, one of them touched, keeps the
 * one it held alone before (untouched), else the smallest id. Answers the ids
 * of the links that go.
 */
export const singleLinkDrops = (byToken, touched) => {
  const drop = new Set();
  for (const ids of byToken.values()) {
    if (ids.length < 2 || !ids.some((id) => touched.has(id))) continue;
    const sorted = ids.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const keep = sorted.find((id) => !touched.has(id)) ?? sorted[0];
    for (const id of sorted) if (id !== keep) drop.add(id);
  }
  return drop;
};

// Whether a relation layer declares `same-ancestor` over `layerId`, under any
// app's namespace.
const keepsWithin = (rl, layerId) =>
  Object.values(rl.constraints || {}).some(
    (list) =>
      Array.isArray(list) &&
      list.some((c) => c?.type === 'same-ancestor' && c.tokenLayer === layerId),
  );

// Where core places a span: the smallest begin of its tokens, or null.
const placer = (layers) => {
  const beginOf = new Map();
  for (const tl of layers) for (const tk of tl.tokens || []) beginOf.set(tk.id, tk.begin);
  return (span) => {
    const begins = (span?.tokens || []).map((id) => beginOf.get(id)).filter(Number.isFinite);
    return begins.length ? Math.min(...begins) : null;
  };
};

// Whether the caller counts this layer (or the layer it hangs on) itself.
const skipper = (skip) => {
  const set = skip instanceof Set ? skip : new Set(skip || []);
  return (...ids) => ids.some((id) => id != null && set.has(id));
};

/**
 * Count what deleting the tokens `tokenIds` takes with it.
 *
 * @param {object[]} tokenLayers a text layer's token layers, every app's
 * @param {Iterable<string>} tokenIds the tokens deleted
 * @param {object} [options]
 * @param {boolean|Set<string>} [options.under] the given tokens stay and only
 *   what is nested under them goes (a merge or a split that takes a word's
 *   morphemes), or the set of the given ids that stay so (a merge that also
 *   deletes the punctuation tokens between its words)
 * @param {Iterable<string>} [options.skip] layer ids the caller counts itself:
 *   a token layer (its tokens, spans, relations and links), a span layer (its
 *   spans and relations) or a relation layer. The cascade still runs through
 *   them, they are only left out of the count.
 * @param {object[]} [options.vocabLinks] the links to read, when the caller
 *   holds a fresher list than the layers' own `vocabs`
 * @param {boolean|function} [options.content] also count each token that goes
 *   and holds content of its own (true: metadata beyond provenance, or a
 *   predicate on the token and its layer id)
 * @returns {{annotations: number, spans: number, relations: number,
 *   content: number, links: number, byLayer: Map<string, number>}}
 *   `annotations` is spans plus relations plus content, of what is deleted.
 *   `shortened` counts apart the spans and links only cut down. `byLayer` counts the
 *   tokens, spans and relations that go, by the id of the layer they are on,
 *   and the links by vocabulary id. The given tokens are counted under their
 *   own layer unless `under` is set.
 */
export const countDeleteLoss = (tokenLayers, tokenIds, options = {}) => {
  const { under = false, skip, vocabLinks, content = false } = options;
  const result = EMPTY();
  const layers = tokenLayers || [];
  const ids = new Set(tokenIds || []);
  if (!ids.size || !layers.length) return result;
  const skipped = skipper(skip);
  const hasContent =
    typeof content === 'function' ? content : content ? hasOwnContent : () => false;
  const dying = dyingTokens(layers, ids, under);
  if (!dying.size) return result;

  for (const tl of layers) {
    for (const tk of tl.tokens || []) {
      if (!dying.has(tk.id) || skipped(tl.id)) continue;
      bump(result.byLayer, tl.id);
      if (hasContent(tk, tl.id)) result.content += 1;
    }
  }

  // Spans on a token that goes, and the spans left with none.
  const emptied = new Set();
  for (const tl of layers) {
    for (const sl of tl.spanLayers || []) {
      for (const s of sl.spans || []) {
        const toks = Array.isArray(s.tokens) ? s.tokens : [];
        if (!toks.some((tk) => dying.has(tk))) continue;
        const gone = toks.every((tk) => dying.has(tk));
        if (gone) emptied.add(s.id);
        if (skipped(tl.id, sl.id)) continue;
        if (!gone) {
          result.shortened.annotations += 1;
          continue;
        }
        result.spans += 1;
        bump(result.byLayer, sl.id);
      }
    }
  }
  for (const tl of layers) {
    for (const sl of tl.spanLayers || []) {
      for (const rl of sl.relationLayers || []) {
        if (skipped(tl.id, sl.id, rl.id)) continue;
        for (const r of rl.relations || []) {
          if (!emptied.has(r.source) && !emptied.has(r.target)) continue;
          result.relations += 1;
          result.relationIds.push(r.id);
          bump(result.byLayer, rl.id);
        }
      }
    }
  }

  // Vocabulary links on a token that goes.
  const linkSources = vocabLinks
    ? [{ vocabId: null, links: vocabLinks }]
    : layers
        .filter((tl) => !skipped(tl.id))
        .flatMap((tl) =>
          (tl.vocabs || []).map((v) => ({ vocabId: v.id, links: v.vocabLinks || [] })),
        );
  const seen = new Set();
  // The links left the only token of a layer that declares `single-link`,
  // by that token: those on it alone already and those cut down to it, which
  // core's remedy then settles (H1-4, singleLinkDrops).
  const ruled = singleLinkTokens(layers);
  const byToken = new Map();
  const onlyOn = (tok, id) => {
    if (!byToken.has(tok)) byToken.set(tok, []);
    if (!byToken.get(tok).includes(id)) byToken.get(tok).push(id);
  };
  const cut = new Map();
  for (const { vocabId, links } of linkSources) {
    for (const link of links) {
      const toks = Array.isArray(link.tokens) ? link.tokens : [];
      if (!toks.some((tk) => dying.has(tk))) {
        if (toks.length === 1 && ruled.has(toks[0])) onlyOn(toks[0], link.id);
        continue;
      }
      if (seen.has(link.id ?? link)) continue;
      seen.add(link.id ?? link);
      if (!toks.every((tk) => dying.has(tk))) {
        const left = toks.filter((tk) => !dying.has(tk));
        if (left.length === 1 && ruled.has(left[0])) {
          onlyOn(left[0], link.id);
          cut.set(link.id, vocabId);
        } else {
          result.shortened.links += 1;
        }
        continue;
      }
      result.links += 1;
      if (vocabId) bump(result.byLayer, vocabId);
    }
  }
  const drops = singleLinkDrops(byToken, new Set(cut.keys()));
  for (const [id, vocabId] of cut) {
    if (!drops.has(id)) {
      result.shortened.links += 1;
      continue;
    }
    result.links += 1;
    if (vocabId) bump(result.byLayer, vocabId);
  }

  result.annotations = result.spans + result.relations + result.content;
  return result;
};

/**
 * Count the relations splitting `tokenId` at `position` deletes: those on a
 * relation layer that declares `same-ancestor` over the token's layer (under
 * any app's namespace) whose two ends fall in different halves. An end lies
 * at the smallest begin of its span's tokens, as core places it. A relation
 * with an end outside the token is left alone: it crosses already, or the
 * end is in no token of that layer, which crosses nothing.
 *
 * @param {object[]} tokenLayers a text layer's token layers, every app's
 * @param {string} tokenId the token split
 * @param {number} position where it is split
 * @param {object} [options]
 * @param {Iterable<string>} [options.skip] layer ids the caller counts itself
 * @returns the same shape as countDeleteLoss
 */
export const countSplitLoss = (tokenLayers, tokenId, position, options = {}) => {
  const result = EMPTY();
  const layers = tokenLayers || [];
  const skipped = skipper(options.skip);
  const owner = layers.find((tl) => (tl.tokens || []).some((tk) => tk.id === tokenId));
  const token = owner?.tokens.find((tk) => tk.id === tokenId);
  if (!token || !(token.begin < position && position < token.end)) return result;

  const tokenById = new Map();
  for (const tl of layers) for (const tk of tl.tokens || []) tokenById.set(tk.id, tk);
  // Which half of the split token a span falls in, as core places it: by the
  // smallest begin of its tokens. -1 left, 1 right, 0 outside the token.
  const side = (span) => {
    const begins = (span?.tokens || [])
      .map((id) => tokenById.get(id)?.begin)
      .filter((b) => typeof b === 'number');
    if (!begins.length) return 0;
    const place = Math.min(...begins);
    if (place < token.begin || place >= token.end) return 0;
    return place < position ? -1 : 1;
  };
  const declares = (rl) => keepsWithin(rl, owner.id);

  for (const tl of layers) {
    for (const sl of tl.spanLayers || []) {
      const spanById = new Map((sl.spans || []).map((s) => [s.id, s]));
      for (const rl of sl.relationLayers || []) {
        if (skipped(tl.id, sl.id, rl.id) || !declares(rl)) continue;
        for (const r of rl.relations || []) {
          const a = side(spanById.get(r.source));
          const b = side(spanById.get(r.target));
          if (a && b && a !== b) {
            result.relations += 1;
            result.relationIds.push(r.id);
            bump(result.byLayer, rl.id);
          }
        }
      }
    }
  }
  result.annotations = result.relations;
  return result;
};

/**
 * Count the relations a new partition of the layer `layerId` deletes: those
 * on a relation layer that declares `same-ancestor` over it whose ends lie in
 * one token of the layer today, or in none, and in two of `ranges` after. An
 * end lies at the smallest begin of its span's tokens, and an end in no range
 * crosses nothing, as in core.
 *
 * `ranges` are the planned tokens as [begin, end) pairs. When they are not
 * known in advance (a service decides them), pass 'any': every two ends at
 * different places count, which is the most the new breaks can take.
 *
 * @param {object[]} tokenLayers a text layer's token layers, every app's
 * @param {string} layerId the layer partitioned anew
 * @param {Array<[number, number]>|'any'} ranges its planned tokens
 * @param {object} [options]
 * @param {Iterable<string>} [options.skip] layer ids the caller counts itself
 * @param {Iterable<string>} [options.deleting] tokens the same run deletes,
 *   whose relations countDeleteLoss counts already: those are left out here
 * @returns the same shape as countDeleteLoss
 */
export const countPartitionLoss = (tokenLayers, layerId, ranges, options = {}) => {
  const result = EMPTY();
  const layers = tokenLayers || [];
  const skipped = skipper(options.skip);
  const current = layers.find((tl) => tl.id === layerId)?.tokens || [];
  const dying = dyingTokens(layers, new Set(options.deleting || []));
  const placeOf = placer(layers);
  const holder = (tokens) => (p) => {
    if (p == null) return null;
    const i = tokens.findIndex(([b, e]) => b <= p && p < e);
    return i === -1 ? null : i;
  };
  const now = holder(current.map((tk) => [tk.begin, tk.end]));
  const after = ranges === 'any' ? (p) => p : holder(ranges || []);
  const crosses = (anc, a, b) => {
    const x = anc(a);
    const y = anc(b);
    return x != null && y != null && x !== y;
  };

  for (const tl of layers) {
    for (const sl of tl.spanLayers || []) {
      const spanById = new Map((sl.spans || []).map((sp) => [sp.id, sp]));
      const gone = (sp) => (sp?.tokens || []).length > 0 && sp.tokens.every((tk) => dying.has(tk));
      for (const rl of sl.relationLayers || []) {
        if (skipped(tl.id, sl.id, rl.id) || !keepsWithin(rl, layerId)) continue;
        for (const r of rl.relations || []) {
          const src = spanById.get(r.source);
          const tgt = spanById.get(r.target);
          if (gone(src) || gone(tgt)) continue;
          const a = placeOf(src);
          const b = placeOf(tgt);
          if (crosses(now, a, b) || !crosses(after, a, b)) continue;
          result.relations += 1;
          result.relationIds.push(r.id);
          bump(result.byLayer, rl.id);
        }
      }
    }
  }
  result.annotations = result.relations;
  return result;
};

/**
 * Count what deleting stretches of the text takes. Core deletes every token,
 * of every layer, that lies within a deleted stretch (a zero-width one only
 * strictly inside it), and the rest follows as for a token delete. Tokens
 * that only overlap a stretch are cut down and stay.
 *
 * @param {object[]} tokenLayers a text layer's token layers, every app's
 * @param {Array<[number, number]>} ranges the deleted stretches, [begin, end)
 *   in the text as it is before the delete
 * @param {object} [options] as countDeleteLoss, plus `except`: token ids the
 *   caller deletes on purpose and does not count (a segment deleted with its
 *   text), and `joined`: the ids of the words the save joins (wordJoins.js),
 *   which stay and lose what is nested under them
 * @returns the same shape as countDeleteLoss
 */
export const countTextDeleteLoss = (tokenLayers, ranges, options = {}) => {
  const { except, joined, ...rest } = options;
  const skipIds = new Set(except || []);
  const ids = [];
  for (const tl of tokenLayers || []) {
    for (const tk of tl.tokens || []) {
      if (skipIds.has(tk.id)) continue;
      const inside = (ranges || []).some(([b, e]) =>
        tk.begin === tk.end ? b < tk.begin && tk.end < e : b <= tk.begin && tk.end <= e,
      );
      if (inside) ids.push(tk.id);
    }
  }
  const under = new Set(joined || []);
  return countDeleteLoss(tokenLayers, [...ids, ...under], under.size ? { ...rest, under } : rest);
};

/**
 * Drop the relations `ids` from a document's token layers, in place: what a
 * write's own optimistic patch does with the relations a layer rule deletes in
 * that write's transaction (the ids a split or partition count found).
 */
export const dropRelations = (tokenLayers, ids) => {
  const gone = new Set(ids || []);
  if (!gone.size) return;
  for (const tl of tokenLayers || []) {
    for (const sl of tl.spanLayers || []) {
      for (const rl of sl.relationLayers || []) {
        if (Array.isArray(rl.relations) && rl.relations.some((r) => gone.has(r.id))) {
          rl.relations = rl.relations.filter((r) => !gone.has(r.id));
        }
      }
    }
  }
};

/**
 * Show a token delete on a document's token layers, in place, as core's
 * cascade makes it, on the same walk countDeleteLoss counts: the tokens
 * `tokenIds` and every token nested under one of them go, a span or link left
 * with none of its tokens goes, one that keeps some is cut down to them (a new
 * object), and a relation with an end on a span that went goes. An id no
 * layer holds still counts as gone, so a write that took its tokens out
 * itself (a text edit) sweeps what was on them.
 *
 * @param {object[]} tokenLayers a text layer's token layers, every app's,
 *   with their `vocabs[].vocabLinks`
 * @param {Iterable<string>} tokenIds the tokens deleted
 * @param {object} [options]
 * @param {object} [options.vocabs] a table of vocabularies by id, each with
 *   `vocabLinks`, kept beside the layers: its links are swept too
 * @returns {{tokens: Set<string>, trimmedLinks: Set<string>}} every token
 *   that went, and the links cut down rather than deleted
 */
export const applyTokenDelete = (tokenLayers, tokenIds, { vocabs = null } = {}) => {
  const layers = tokenLayers || [];
  const ids = new Set(tokenIds || []);
  const dead = new Set(ids);
  for (const id of dyingTokens(layers, ids).keys()) dead.add(id);
  const trimmedLinks = new Set();
  if (!dead.size) return { tokens: dead, trimmedLinks };
  const emptied = new Set();
  const sweep = (items, onTrim, onDrop) =>
    items.flatMap((item) => {
      if (!Array.isArray(item.tokens) || !item.tokens.some((id) => dead.has(id))) return [item];
      const kept = item.tokens.filter((id) => !dead.has(id));
      if (!kept.length) {
        onDrop(item.id);
        return [];
      }
      onTrim(item.id);
      return [{ ...item, tokens: kept }];
    });
  const none = () => {};
  for (const tl of layers) {
    if (Array.isArray(tl.tokens) && tl.tokens.some((tk) => dead.has(tk.id))) {
      tl.tokens = tl.tokens.filter((tk) => !dead.has(tk.id));
    }
    for (const sl of tl.spanLayers || []) {
      if (Array.isArray(sl.spans)) sl.spans = sweep(sl.spans, none, (id) => emptied.add(id));
    }
  }
  if (emptied.size) {
    for (const tl of layers) {
      for (const sl of tl.spanLayers || []) {
        for (const rl of sl.relationLayers || []) {
          if (Array.isArray(rl.relations)) {
            rl.relations = rl.relations.filter(
              (r) => !emptied.has(r.source) && !emptied.has(r.target),
            );
          }
        }
      }
    }
  }
  const trim = (id) => trimmedLinks.add(id);
  const vocabLists = [...layers.flatMap((tl) => tl.vocabs || []), ...Object.values(vocabs || {})];
  for (const vocab of vocabLists) {
    if (Array.isArray(vocab?.vocabLinks)) vocab.vocabLinks = sweep(vocab.vocabLinks, trim, none);
  }
  return { tokens: dead, trimmedLinks };
};

/**
 * "3 annotations and 2 vocabulary links", the counts a question about a
 * delete names, or '' when there are none. Each count is its own message and
 * the two are joined as the language joins a list, so the phrase can stand
 * as a value in a whole sentence.
 */
export const lossPhrase = ({ annotations = 0, links = 0 } = {}) => {
  const parts = [];
  if (annotations) {
    parts.push(t('{n, plural, one {# annotation} other {# annotations}}', { n: annotations }));
  }
  if (links) {
    parts.push(t('{n, plural, one {# vocabulary link} other {# vocabulary links}}', { n: links }));
  }
  return parts.length ? listOf(parts) : '';
};
