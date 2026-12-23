// The thread list a Comments tab shows: every entity with comments, described
// by its anchor, split into current, on other layers and outdated, searched,
// and sorted.
//
// Pure over a CommentStore and an anchor index (see commentAnchors.js), so the
// React shell can page it with the app's list chrome and the lit-html island
// renders exactly what it is handed. Framework-agnostic, like everything else
// under domain/.

import { textIncludes } from './collation.js';
import { describeAnchor, anchorCaption } from './commentAnchors.js';

// The words of a Markdown body, for a one-line summary. A mark goes only where
// it marks something: DEM_SG and an asterisk before an ungrammatical form are
// text.
export function plainText(markdown) {
  // Code is taken out first and put back last, so nothing in it is a mark.
  const code = [];
  return String(markdown ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`+([^`]+)`+/g, (_, text) => `\uE000${code.push(text) - 1}\uE000`)
    .replace(/^[ \t]*(?:>[ \t]?)+/gm, '')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}_])__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/\*(?=[^\s*])([^*]*?)(?<=\S)\*/g, '$1')
    .replace(/(?<![\p{L}\p{N}_])_(?=[^\s_])(.*?)(?<=\S)_(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/\uE000(\d+)\uE000/g, (_, i) => code[i])
    .replace(/\s+/g, ' ')
    .trim();
}

const latest = (comments) => comments.reduce((m, c) => (c.createdAt > m ? c.createdAt : m), '');
const earliest = (comments) =>
  comments.reduce((m, c) => (m === '' || c.createdAt < m ? c.createdAt : m), '');

function describe(store, anchors, { entityType, entityId, comments }, present = null) {
  const anchor = describeAnchor(
    anchors,
    entityType,
    entityId,
    comments[0]?.anchorLabel ?? null,
    present,
  );
  return {
    entityType,
    entityId,
    comments,
    anchor,
    outdated: !!anchor.outdated,
    elsewhere: !!anchor.elsewhere,
    caption: anchorCaption(anchor),
    latestAt: latest(comments),
    firstAt: earliest(comments),
    // What search matches against: the heading, the caption, every body as it
    // was typed and as it reads, and every author's name.
    texts: [
      anchor.label,
      anchor.detail,
      comments[0]?.anchorLabel,
      ...comments.flatMap((c) => [c.body, plainText(c.body)]),
      ...comments.map((c) => store.authorName(c.authorId)),
    ].filter(Boolean),
  };
}

const byLabel = (a, b) =>
  a.anchor.label.localeCompare(b.anchor.label, undefined, { sensitivity: 'base' });

// The anchor's place in the text (see buildAnchorIndex's `order`), compared
// entry by entry; an anchor with no place (an entry, an outdated thread) sorts
// after every anchor that has one.
const byOrder = (a, b) => {
  const oa = a.anchor.order;
  const ob = b.anchor.order;
  if (!oa || !ob) return oa ? -1 : ob ? 1 : 0;
  const n = Math.max(oa.length, ob.length);
  for (let i = 0; i < n; i++) {
    const d = (oa[i] ?? -Infinity) - (ob[i] ?? -Infinity);
    if (d) return d;
  }
  return 0;
};

const comparators = {
  recent: (a, b) => (a.latestAt > b.latestAt ? -1 : a.latestAt < b.latestAt ? 1 : byLabel(a, b)),
  oldest: (a, b) => (a.firstAt < b.firstAt ? -1 : a.firstAt > b.firstAt ? 1 : byLabel(a, b)),
  // Text order: a sentence, then its values, then its words in order, each
  // before its morphemes and their values. Entries have no place in a text,
  // so they sort by form.
  position: (a, b) => byOrder(a, b) || byLabel(a, b) || (a.firstAt < b.firstAt ? -1 : 1),
};

export function sortThreads(threads, sort = 'recent') {
  return [...threads].sort(comparators[sort] ?? comparators.recent);
}

function filterThreads(threads, query = '') {
  const q = String(query ?? '').trim();
  if (!q) return threads;
  return threads.filter((t) => t.texts.some((text) => textIncludes(text, q)));
}

/**
 * Everything a Comments tab renders, from one store and one anchor index.
 *
 * `pinnedId` is the entity whose thread is always shown first and always
 * present (a document's own thread), even with no comments yet; it takes no
 * part in the search, the sort, or the counts.
 *
 * `present` is the set of ids the document still holds (`documentEntityIds`),
 * for an app whose `anchors` index only the layers it shows: a thread on one of
 * those ids that the index lacks is on another layer, not outdated. Without it,
 * every anchor the index lacks is gone.
 *
 * Returns `{ pinned, current, elsewhere, outdated, currentTotal,
 * elsewhereTotal, outdatedTotal }`: the lists are searched and sorted, the
 * totals are what they were before the search, so a count can say "3 of 12".
 */
export function threadList(
  store,
  anchors,
  { query = '', sort = 'recent', pinnedId = null, pinnedType = 'document', present = null } = {},
) {
  const index = anchors ?? new Map();
  const all = store.threads().map((t) => describe(store, index, t, present));
  const pinned = pinnedId
    ? (all.find((t) => t.entityId === pinnedId) ??
      describe(store, index, { entityType: pinnedType, entityId: pinnedId, comments: [] }))
    : null;
  const rest = all.filter((t) => t.entityId !== pinnedId);
  const current = rest.filter((t) => !t.outdated && !t.elsewhere);
  const elsewhere = rest.filter((t) => t.elsewhere);
  const outdated = rest.filter((t) => t.outdated);
  return {
    pinned,
    current: sortThreads(filterThreads(current, query), sort),
    elsewhere: sortThreads(filterThreads(elsewhere, query), sort),
    outdated: sortThreads(filterThreads(outdated, query), sort),
    currentTotal: current.length,
    elsewhereTotal: elsewhere.length,
    outdatedTotal: outdated.length,
  };
}
