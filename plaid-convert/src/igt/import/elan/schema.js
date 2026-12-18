// The tier SCHEMA of a set of .eaf files, and the one mapping table a batch
// import is answered in. Pure.
//
// WHY ONE TABLE. Importing a corpus means answering "which tier is the gloss?"
// once, not once per file. So the files are read into one table of rows, a
// row standing for the same tier wherever it appears, and the table is
// answered once for the whole batch.
//
// The table is joined by MAPPINGS, not trees. Files exported from one FLEx
// project at different times differ in tree shape (a phrase-text tier present
// or not, a paragraph tier above it or not), and every tier below a moved one
// sits at a new path. A colleague's 23 such files split ten ways, each
// importing cleanly on its own. So each tree shape is a GROUP, its roles are
// suggested on its own tree, and the groups are joined into one mapping table
// by what their tiers become and what they are called (identityOf). A tier
// only some files have is a row only some files fill, which loses nothing.
//
// WHERE FILES DIFFER the table has more rows, never a refusal. A tier name
// suggested as one thing in some files and another in others is a row for
// each, and so is a sentence, word or morpheme tier called one thing in some
// files and another in others. Each such row is answered on its own and says
// what the tier is in the other files (`others`). Nothing is guessed across
// files beyond the joining: no near names, no majority, no file left out. A
// mapping that leaves some files without what an import needs is refused
// group by group, naming those files (validateBatch).
//
// WHAT "THE SAME TREE" MEANS, for a group. Not the same TIER_IDs: ELAN names
// tiers `basename@participant`, and a top tier is often just the speaker's name, so
// two files recorded with different speakers have no tier names in common while
// being structurally identical. A schema NODE is therefore
//
//     (base name with the participant normalized out, linguistic type, parent node)
//
// keyed by its whole path from the root, so `mb@Ana` and `mb@Bo` collapse to one
// node and a tier can only match a tier in the same position of the tree. The
// linguistic type is part of the key because EAF's LINGUISTIC_TYPE is precisely
// "a definition of a type of tier"; the base name is part of it because one type
// is routinely shared by several tiers that mean different things (our own
// exporter gives every Symbolic_Association tier the same type).

import { stereotypeOf, isAlignableStereotype } from './readEaf.js';
import { parseElanFlexTierName } from './tierNaming.js';
import { byCodePoint } from '../../view/order.js';
import { message, msg } from '../../../messages.js';

/** Roles a schema node can be mapped onto in an IGT project. */
export const ROLES = Object.freeze({
  OFF: 'off',
  UTTERANCE: 'utterance',
  ALIGNMENT: 'alignment',
  WORD: 'word',
  MORPHEME: 'morpheme',
  MORPH_TYPE: 'morphType',
  SENTENCE_FIELD: 'sentenceField',
  WORD_FIELD: 'wordField',
  MORPH_FIELD: 'morphField',
  ORTHOGRAPHY: 'orthography',
});

export const NAMED_ROLES = new Set([
  ROLES.SENTENCE_FIELD,
  ROLES.WORD_FIELD,
  ROLES.MORPH_FIELD,
  ROLES.ORTHOGRAPHY,
]);

/**
 * A FLEx segment-number tier, from ELAN's FLEx import. A segment number is the
 * sentence's position, which the document keeps, so it is never a field.
 */
export const isSegmentNumberTier = (node) => {
  const flex = parseElanFlexTierName(node.baseName);
  return flex?.level === 'phrase' && flex.itemType === 'segnum';
};

/** The scope a field role writes to, for looking a name up among the project's. */
export const SCOPE_OF_ROLE = {
  [ROLES.SENTENCE_FIELD]: 'Sentence',
  [ROLES.WORD_FIELD]: 'Word',
  [ROLES.MORPH_FIELD]: 'Morpheme',
};

/** One tier of one file, as a row's `refs` hold it. */
export const refOf = (fileName, tierId) => `${fileName}\u0000${tierId}`;

/** The tier ids a row holds in the file `fileName`. */
export const tierIdsIn = (node, fileName) =>
  (node.refs ?? []).flatMap((ref) => {
    const at = ref.indexOf('\u0000');
    return ref.slice(0, at) === fileName ? [ref.slice(at + 1)] : [];
  });

const nodeKey = (parentKey, baseName, typeRef) =>
  `${parentKey ? `${parentKey}/` : ''}${baseName}:${typeRef}`;

/**
 * The schema of one parsed .eaf: one node per distinct tier position, with the
 * tiers (one per participant) that occupy it.
 *
 * @returns {Array<{key, baseName, typeRef, stereotype, parentKey, depth,
 *                  alignable, participants: string[], tierIds: string[],
 *                  refs: string[], annotationCount: number, filledCount: number}>}
 *   filledCount is the annotations that hold any text. `refs` are the tiers as
 *   refOf names them, file and tier id: a tier id alone is shared by every
 *   file that has a tier of that name.
 */
export function tierSchema(eaf, canonical = null) {
  const byId = new Map(eaf.tiers.map((t) => [t.id, t]));
  const keyCache = new Map();
  // `canonical` folds a near-miss group onto one agreed name, which is how the
  // user says "these two spellings are the same tier". It is applied before
  // anything else looks at a name, so identity, keys and the tree all follow.
  const nameOf = (tier) => (canonical && canonical.get(foldName(tier.baseName))) || tier.baseName;

  // A tier's key is its path from the root, so position in the tree is part of
  // identity. Cycles cannot occur in a valid file but must not hang us.
  //
  // Tiers of one name under one parent are one node whatever their types:
  // two speakers' word tiers, one dividing its sentences and one in time
  // inside them, are the words of both, and one of them taken alone lost the
  // other's words. The node takes the type of the one with the most
  // annotations, the first in the file of equals. Each tier is still read by
  // its own type (buildDocuments.js childrenOn). Top tiers keep their types.
  const twinType = new Map();
  const typeAt = (parentKey, tier, seen) => {
    const at = `${parentKey}\u0000${nameOf(tier)}`;
    if (!twinType.has(at)) {
      twinType.set(at, tier.typeRef);
      const twins = eaf.tiers.filter((t) => {
        const p = t.parentRef ? byId.get(t.parentRef) : null;
        return p && nameOf(t) === nameOf(tier) && keyOf(p, new Set(seen)) === parentKey;
      });
      const most = twins.reduce(
        (best, t) => (!best || t.annotations.length > best.annotations.length ? t : best),
        null,
      );
      twinType.set(at, (most ?? tier).typeRef);
    }
    return twinType.get(at);
  };
  const keyOf = (tier, seen = new Set()) => {
    if (keyCache.has(tier.id)) return keyCache.get(tier.id);
    if (seen.has(tier.id)) return nodeKey(null, nameOf(tier), tier.typeRef);
    seen.add(tier.id);
    const parent = tier.parentRef ? byId.get(tier.parentRef) : null;
    const parentKey = parent ? keyOf(parent, seen) : null;
    const typeRef = parentKey ? typeAt(parentKey, tier, seen) : tier.typeRef;
    const key = nodeKey(parentKey, nameOf(tier), typeRef);
    keyCache.set(tier.id, key);
    typeOfKey.set(key, typeRef);
    return key;
  };
  const typeOfKey = new Map();

  const nodes = new Map();
  for (const tier of eaf.tiers) {
    const key = keyOf(tier);
    const parent = tier.parentRef ? byId.get(tier.parentRef) : null;
    let node = nodes.get(key);
    if (!node) {
      // A tier with no parent whose annotations carry their own times is
      // time-aligned whatever its type declares: a constraint says how a
      // tier depends on its parent, and some tools write one on a top tier
      // all the same (a DoReCo file cut by script gives its `ref` tier
      // Symbolic_Association), which left the file with no sentence tier to
      // suggest. Any tier of the row decides (all speakers' together, an
      // empty one first among them), below.
      const typeRef = typeOfKey.get(key) ?? tier.typeRef;
      const stereotype = stereotypeOf(eaf, { typeRef });
      node = {
        key,
        baseName: nameOf(tier),
        typeRef,
        stereotype,
        alignable: isAlignableStereotype(stereotype),
        parentKey: parent ? keyOf(parent) : null,
        depth: 0,
        participants: [],
        tierIds: [],
        refs: [],
        annotationCount: 0,
        filledCount: 0,
        manyPerParent: false,
        // It names a parent tier the file does not have.
        orphan: Boolean(tier.parentRef && !parent),
        // A top tier hung on another's very times (readEaf.js hangSameTimes).
        sameTimes: Boolean(tier.sameTimes),
      };
      nodes.set(key, node);
    }
    if (parent && severalUnderOne(tier, parent, stereotypeOf(eaf, tier))) {
      node.manyPerParent = true;
    }
    if (tier.participant && !node.participants.includes(tier.participant)) {
      node.participants.push(tier.participant);
    }
    node.tierIds.push(tier.id);
    node.refs.push(refOf(eaf.fileName, tier.id));
    node.annotationCount += tier.annotations.length;
    node.filledCount += tier.annotations.filter((a) => String(a.value ?? '').trim()).length;
    if (!parent && tier.annotations.some((a) => a.kind === 'alignable')) {
      node.stereotype = null;
      node.alignable = isAlignableStereotype(null);
    }
  }

  return orderTree([...nodes.values()]);
}

/**
 * Whether some annotation of `parent` holds more than one annotation of
 * `tier`: by reference, or, on a tier whose type `stereotype` places it by
 * time, by a child's middle inside the parent's span. A child with no time
 * of its own is not counted.
 */
function severalUnderOne(tier, parent, stereotype) {
  const byTime = Boolean(stereotype) && isAlignableStereotype(stereotype);
  const seen = new Set();
  const once = (id) => {
    if (seen.has(id)) return true;
    seen.add(id);
    return false;
  };
  const spans = parent.annotations
    .filter((a) => a.beginMs != null && a.endMs != null)
    .sort((a, b) => a.beginMs - b.beginMs);
  for (const ann of tier.annotations) {
    if (ann.ref) {
      if (once(ann.ref)) return true;
      continue;
    }
    if (!byTime || ann.beginMs == null || ann.endMs == null) continue;
    const mid = (ann.beginMs + ann.endMs) / 2;
    // The last parent that starts at or before the middle.
    let lo = 0;
    let hi = spans.length - 1;
    let at = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (spans[m].beginMs <= mid) {
        at = m;
        lo = m + 1;
      } else hi = m - 1;
    }
    if (at >= 0 && spans[at].endMs >= mid && once(spans[at].id)) return true;
  }
  return false;
}

/**
 * Nodes in tree order with their depth set, for the mapping UI: parents before
 * children, siblings in the order given. Sets `depth` on each node.
 */
function orderTree(list) {
  const byKey = new Map(list.map((n) => [n.key, n]));
  for (const node of list) {
    let depth = 0;
    let cur = node.parentKey ? byKey.get(node.parentKey) : null;
    while (cur && depth < 50) {
      depth += 1;
      cur = cur.parentKey ? byKey.get(cur.parentKey) : null;
    }
    node.depth = depth;
  }
  // Parents before children, so the UI reads as a tree, and siblings in the
  // file's order, which is the order the fields of the new project take.
  const children = new Map();
  const roots = [];
  for (const node of list) {
    if (node.parentKey && byKey.has(node.parentKey)) {
      if (!children.has(node.parentKey)) children.set(node.parentKey, []);
      children.get(node.parentKey).push(node);
    } else roots.push(node);
  }
  const ordered = new Set();
  const visit = (node) => {
    if (ordered.has(node)) return;
    ordered.add(node);
    for (const child of children.get(node.key) ?? []) visit(child);
  };
  roots.forEach(visit);
  // A cycle (an invalid file) has no root to reach it from.
  list.forEach(visit);
  return [...ordered];
}

/**
 * Groups of tier names that are NOT equal but read as though they were.
 *
 * Tier identity here is exact string equality, because that is what EAF itself
 * uses: TIER_ID carries an xsd:key and is case- and byte-sensitive, so "Phrase"
 * and "phrase" are two tiers and no amount of guessing should merge them.
 *
 * The danger is the other direction. A corpus that MEANT one tier but spelled
 * it two ways gets two rows in the mapping table that a reader cannot tell
 * apart, and whichever one is left unmapped is dropped. So names that fold
 * together are reported as near misses and the import will not proceed until
 * the user says they really are distinct.
 */

// The form a person reads a tier name as: canonical Unicode, no invisibles,
// runs of whitespace flattened, case ignored.
const foldName = (name) =>
  String(name ?? '')
    .normalize('NFC')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** How two names that fold alike actually differ, in the user's words. */
function differenceKind(a, b) {
  const strip = (x) => String(x).replace(/[\u200B-\u200D\u2060\uFEFF]/g, '');
  if (strip(a) !== a || strip(b) !== b) return 'invisible characters';
  // Equal once normalized, but not before: the same letters spelled two ways.
  if (a.normalize('NFC') === b.normalize('NFC')) return 'Unicode spelling'; // i18n-ignore: a key, which the review screen words
  if (a.toLowerCase() === b.toLowerCase()) return 'capitalization';
  if (a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim()) return 'spacing';
  return 'capitalization and spacing';
}

/**
 * Near-miss groups among a schema's tier names.
 *
 * @returns {Array<{names: string[], differsBy: string}>}
 */
function nearMisses(nodes) {
  const byFolded = new Map();
  for (const node of nodes) {
    const folded = foldName(node.baseName);
    if (!folded) continue;
    if (!byFolded.has(folded)) byFolded.set(folded, []);
    byFolded.get(folded).push(node);
  }
  const groups = [...byFolded.values()]
    .filter((group) => new Set(group.map((n) => n.baseName)).size > 1)
    .map((group) => {
      const names = [...new Set(group.map(nodeLabel))].sort(byCodePoint);
      // Renaming only merges tiers that agree on everything else identity is
      // made of. Two tiers of different LINGUISTIC_TYPEs, or at different
      // places in the tree, stay separate however they are spelled, and
      // offering to merge them would silently do nothing and leave two rows
      // reading alike, which is the thing this whole check exists to prevent.
      const sameType = new Set(group.map((n) => n.typeRef)).size === 1;
      const mergeable = sameType && new Set(group.map((n) => n.parentKey ?? '')).size === 1;
      return {
        fold: foldName(names[0]),
        names,
        differsBy: differenceKind(names[0], names[1]),
        mergeable,
        // Set only when the parents are what keeps them apart, which a merge
        // of the parents can change (nearMissesUnder).
        ...(sameType && !mergeable ? { parentsDiffer: true } : {}),
        depth: Math.min(...group.map((n) => n.depth ?? 0)),
        parents: [...new Set(group.map((n) => n.parentKey).filter(Boolean))],
      };
    });
  // A pair kept apart by parents that are themselves a pair that can be
  // merged, now or once theirs are, says to merge those first. Parents come
  // before their children, so theirs is known when a child is read.
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const byFold = new Map(groups.map((g) => [g.fold, g]));
  for (const g of [...groups].sort((a, b) => a.depth - b.depth)) {
    if (!g.parentsDiffer) continue;
    const parents = g.parents.map((k) => byKey.get(k)).filter(Boolean);
    const folds = new Set(parents.map((n) => foldName(n.baseName)));
    const names = new Set(parents.map((n) => n.baseName));
    const pair = folds.size === 1 && names.size > 1 ? byFold.get([...folds][0]) : null;
    if (pair && (pair.mergeable || pair.mergeFirst)) g.mergeFirst = true;
  }
  return groups.map(({ depth: _d, parents: _p, ...g }) => g);
}

/**
 * The tiers a set of merge decisions folds together, as compareSchemas takes
 * them: null when nothing is merged.
 */
export const canonicalOf = (choices) => {
  const merged = new Map(
    Object.entries(choices || {}).filter(([, v]) => v !== 'separate' && v !== undefined),
  );
  return merged.size ? merged : null;
};

/**
 * The near-miss `groups` a batch was read with, each with whether it can be
 * merged under the other groups' `choices`: a pair whose parents read alike
 * can be once its parents are merged. A merge chosen for a pair that no
 * longer can be is dropped, so the pair is undecided again.
 *
 * @returns {{groups, choices}}
 */
export function nearMissesUnder(files, groups, choices) {
  const kept = { ...choices };
  for (;;) {
    const now = groups.map((g) => {
      const others = Object.fromEntries(Object.entries(kept).filter(([f]) => f !== g.fold));
      const found = compareSchemas(files, canonicalOf(others)).nearMisses.find(
        (x) => x.fold === g.fold,
      );
      return found
        ? {
            ...g,
            mergeable: found.mergeable,
            parentsDiffer: found.parentsDiffer,
            mergeFirst: found.mergeFirst,
          }
        : g;
    });
    const lost = now.filter((g) => !g.mergeable && kept[g.fold] && kept[g.fold] !== 'separate');
    if (!lost.length) return { groups: now, choices: kept };
    for (const g of lost) delete kept[g.fold];
  }
}

/** A stable string identifying a schema, for grouping files. */
export const signatureOf = (nodes) =>
  nodes
    .map((n) => `${n.key}|${n.stereotype ?? ''}|${n.alone ?? ''}`)
    .sort()
    .join('\n');

/**
 * A human label for a node: the base name, else (tiers named after their
 * participants) their tier ids, the first three and an ellipsis for more.
 */
const LABEL_IDS = 3;
export const nodeLabel = (node) => {
  if (node.baseName) return node.baseName;
  const ids = [...new Set(node.tierIds ?? [])];
  return `${ids.slice(0, LABEL_IDS).join(', ')}${ids.length > LABEL_IDS ? ', …' : ''}`;
};

// The roles that give a document its shape. A group has at most one tier in
// each as suggested.
const SPINE = [ROLES.UTTERANCE, ROLES.WORD, ROLES.MORPHEME];

// What a node is across groups: its role and its name. A tier left out joins
// only a tier of the same name AND type, since nothing about it says what it
// is (and only under the same parent, joinGroups).
// A node's default alone (`alone`, compareSchemas' `defaults`) is part of
// it: tiers that would be set differently each in its own file are never
// one row.
const identityOf = (node, role) => {
  const alone = node.alone ?? '';
  if (role === ROLES.OFF) return `${role}\u0000${node.baseName}\u0000${node.typeRef}\u0000${alone}`;
  return `${role}\u0000${node.baseName}\u0000${alone}`;
};

/**
 * Join the groups' nodes into one list of ROWS, the mapping table's. The
 * largest group's nodes are rows as they are. A node of another group joins
 * the one row with its identity (identityOf). Of several such rows it joins
 * the one made from a node with its own key, the same place in the tree.
 * Otherwise it becomes a row of its own under the row its parent joined. Each
 * group gets `rowOf`, its node keys to row keys.
 *
 * A row holds every tier of every file that joined it. `files` names those
 * files in the batch's order and `fileCount` counts them.
 *
 * A row is keyed by the place in the tree it was made from (keyRows): the
 * bare place where it is that place's one row, the place and its suggested
 * role, `Paragraph:default (utterance)`, on every row where the place has
 * several. A key therefore never names a row of another role, whatever the
 * sizes or the order of the files.
 *
 * `apart` is set where the sentences, words or morphemes of some files are
 * one row and those of other files another (splitRoles). A node under such a
 * row then joins only a row under that same row, so each is drawn under the
 * parent it has in its files.
 */
function joinGroups(groups, order, apart = false) {
  const rows = new Map();
  const byIdentity = new Map();
  const suggested = {};
  const madeFrom = new Map();
  const spine = (key) => key != null && SPINE.includes(suggested[key]);
  const underSame = (row, parent) =>
    row.parentKey === parent || (!spine(row.parentKey) && !spine(parent));
  groups.forEach((group, gi) => {
    group.rowOf = new Map();
    const joined = new Set();
    for (const node of group.nodes) {
      const role = group.roles[node.key] ?? ROLES.OFF;
      const id = identityOf(node, role);
      const parent = node.parentKey ? (group.rowOf.get(node.parentKey) ?? null) : null;
      const all = byIdentity.get(id) ?? [];
      // A tier left out joins only a row under the row its parent joined.
      // Nothing about it says what it is, so the questions may make it
      // anything, and a row has one parent: a tier of sounds under the words
      // in some files and under the morphemes in others is two rows.
      const matches = all.filter((k) =>
        role === ROLES.OFF
          ? rows.get(k).parentKey === parent
          : !apart || underSame(rows.get(k), parent),
      );
      // Of several, the one made from a tier in the same place in the tree.
      const own =
        matches.length > 1 ? matches.filter((k) => madeFrom.get(k) === node.key) : matches;
      // Two tiers of one name under one parent (in one layout, such as two
      // speakers' words, one in time and one dividing the sentences): a
      // tier of that name joins none of them, and none of them joins
      // another layout's row. Which one it is is not for the name to say,
      // and a row has one role.
      const twice =
        [...rows.values()].filter((r) => r.parentKey === parent && r.baseName === node.baseName)
          .length > 1 ||
        group.nodes.filter((n) => n.parentKey === node.parentKey && n.baseName === node.baseName)
          .length > 1;
      let row = gi > 0 && own.length === 1 && !twice ? rows.get(own[0]) : null;
      // Two nodes of one group are two rows, however alike they read.
      if (row && joined.has(row.key)) row = null;
      if (row) {
        for (const id of node.tierIds) {
          if (!row.tierIds.includes(id)) row.tierIds.push(id);
        }
        row.refs.push(...node.refs);
        for (const p of node.participants) {
          if (!row.participants.includes(p)) row.participants.push(p);
        }
        row.annotationCount += node.annotationCount;
        row.filledCount += node.filledCount;
        row.manyPerParent ||= node.manyPerParent;
      } else {
        // Named for good by keyRows, once every row is made.
        const key = `\u0000${rows.size}`;
        row = {
          ...node,
          key,
          parentKey: parent,
          tierIds: [...node.tierIds],
          refs: [...node.refs],
          participants: [...node.participants],
          files: [],
          fileCount: 0,
        };
        rows.set(key, row);
        madeFrom.set(key, node.key);
        byIdentity.set(id, [...all, key]);
        suggested[key] = role;
      }
      row.files.push(...fileNames(group));
      row.fileCount += group.files.length;
      joined.add(row.key);
      group.rowOf.set(node.key, row.key);
    }
  });
  for (const row of rows.values()) row.files.sort((a, b) => order.get(a) - order.get(b));
  return keyRows(rows, madeFrom, suggested, groups);
}

/**
 * Give each row its key, a fixed rule of its place and its suggested role.
 * A place with one row is keyed by the place, `ID:utt`. A place with several
 * rows keys every one of them with its role, `ID:utt (off)` and `ID:utt
 * (utterance)`, so no row of such a place has the bare key and nothing hangs
 * on which tree shape is the largest or which file came first. A saved bare
 * key whose place now has several rows names no row and is refused. Should a
 * key still be taken (two rows of one place and one role, under split
 * parents, or a type named like a role in brackets), the role is added again.
 */
function keyRows(rows, madeFrom, suggested, groups) {
  const rowsAt = new Map();
  for (const tmp of rows.keys()) {
    const place = madeFrom.get(tmp);
    rowsAt.set(place, (rowsAt.get(place) ?? 0) + 1);
  }
  const keyOf = new Map();
  const taken = new Set();
  for (const tmp of rows.keys()) {
    const place = madeFrom.get(tmp);
    const role = suggested[tmp];
    let key = rowsAt.get(place) > 1 ? `${place} (${role})` : place;
    // Two rows of one place and role differ in their default alone.
    const alone = rows.get(tmp).alone?.split('\u0000')[0];
    if (taken.has(key) && alone) key = `${place} (${role}, ${alone})`;
    while (taken.has(key)) key = `${key} (${role})`;
    taken.add(key);
    keyOf.set(tmp, key);
  }
  const named = {};
  for (const [tmp, row] of rows) {
    row.key = keyOf.get(tmp);
    if (row.parentKey != null) row.parentKey = keyOf.get(row.parentKey);
    named[row.key] = suggested[tmp];
  }
  for (const group of groups) {
    for (const [nodeKey, tmp] of group.rowOf) group.rowOf.set(nodeKey, keyOf.get(tmp));
  }
  return { rows: orderTree([...rows.values()]), suggested: named };
}

/**
 * Whether some spine role (sentences, words, morphemes) is suggested on more
 * than one row: the tier is named one way in some files and another way in
 * others. Never so in a batch whose rows all join, which keeps its rows.
 */
const splitRoles = (suggested) => {
  const seen = new Map();
  for (const role of Object.values(suggested)) {
    if (SPINE.includes(role)) seen.set(role, (seen.get(role) ?? 0) + 1);
  }
  return [...seen.values()].some((n) => n > 1);
};

// At most this many of the rows that hold a row's tier in other files are
// named on it (`others`), the first in table order. The screen says at most
// five lines of them and counts the rest (`otherCount`).
const OTHERS_KEPT = 20;

/**
 * The rows that hold a row's tier in other files: those of the same tier
 * name, and for the sentences, words or morphemes those suggested the same
 * under another name, that share no file with it. Set on each row as
 * `others`, at most OTHERS_KEPT row keys in table order, and `otherCount`,
 * how many there are. Each row looks only at the rows it names and at those
 * that share a file with it, so a batch of many names is not read once for
 * every row.
 */
function markOthers(rows, suggested) {
  const at = new Map(rows.map((r, i) => [r.key, i]));
  const push = (map, key, row) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  };
  const byName = new Map();
  const byRole = new Map();
  const byNameAndRole = new Map();
  const byFile = new Map();
  for (const row of rows) {
    const role = suggested[row.key];
    push(byName, nodeLabel(row), row);
    if (SPINE.includes(role)) {
      push(byRole, role, row);
      push(byNameAndRole, `${role}\u0000${nodeLabel(row)}`, row);
    }
    for (const f of row.files) push(byFile, f, row);
  }
  for (const row of rows) {
    const role = suggested[row.key];
    const sameName = byName.get(nodeLabel(row));
    const sameRole = SPINE.includes(role) ? byRole.get(role) : [];
    const both = SPINE.includes(role) ? byNameAndRole.get(`${role}\u0000${nodeLabel(row)}`) : [];
    const kin = (o) =>
      nodeLabel(o) === nodeLabel(row) || (SPINE.includes(role) && suggested[o.key] === role);
    // Itself and the kin that share a file with it, which are not others.
    const near = new Set([row]);
    for (const f of row.files) for (const o of byFile.get(f)) if (kin(o)) near.add(o);
    row.otherCount = sameName.length + sameRole.length - both.length - near.size;
    // The first of the others in table order, from the two lists merged.
    const kept = [];
    let i = 0;
    let j = 0;
    while (kept.length < OTHERS_KEPT && (i < sameName.length || j < sameRole.length)) {
      const a = sameName[i];
      const b = sameRole[j];
      let next;
      if (b === undefined || (a !== undefined && at.get(a.key) <= at.get(b.key))) {
        next = a;
        i += 1;
        if (next === b) j += 1;
      } else {
        next = b;
        j += 1;
      }
      if (!near.has(next)) kept.push(next.key);
    }
    row.others = kept;
  }
}

const fileNames = (group) => group.files.map((f) => f.fileName);

/**
 * Group parsed files by schema and join the groups into one mapping table.
 *
 * Each group's roles are suggested on its own tree (suggestRoles), and the
 * rows (`nodes`) carry those suggestions as `suggested`. A tier that differs
 * between files is a row for each way it differs, each with `others` (see
 * markOthers). A mapping chosen on the rows is each group's through
 * groupRoles, and a batch is validated and built group by group
 * (validateBatch, buildElanBatch), since a field is found through its own
 * file's tree.
 *
 * `defaults(fileName, tierId)`, where given, is what each tier becomes in
 * its file alone (table.js). A node carries it as `alone`, and files or
 * tiers that differ in it are never grouped or joined: a file's tiers are
 * set in a batch as they are alone.
 *
 * `options.everySpeaker` is the ELAN screen's table's (suggestRoles).
 *
 * @returns {{files, nodes, suggested, groups, nearMisses}}
 */
export function compareSchemas(files, canonical = null, defaults = null, options = {}) {
  const groups = new Map();
  for (const eaf of files) {
    const nodes = tierSchema(eaf, canonical);
    if (defaults) {
      for (const n of nodes) n.alone = defaults(eaf.fileName, n.tierIds[0]) ?? null;
    }
    const signature = signatureOf(nodes);
    if (!groups.has(signature)) groups.set(signature, { signature, nodes, files: [] });
    const group = groups.get(signature);
    group.files.push(eaf);
    // A node holds the tiers of EVERY file that shares this schema, not just
    // the first one's. Two files with the same tiers under different speakers
    // (`Sentence@Ada`, `Sentence@Bo`) have the same schema, since a
    // participant is normalized out of a tier's name, but not the same tier
    // ids, and the import finds a file's tiers by those ids. Reading them off
    // one file left every other file in the batch importing as an empty
    // document. The counts add up for the same reason: what the mapping table
    // shows is what the batch holds.
    if (group.nodes !== nodes) {
      const byKey = new Map(group.nodes.map((n) => [n.key, n]));
      for (const node of nodes) {
        const kept = byKey.get(node.key);
        if (!kept) continue;
        for (const id of node.tierIds) if (!kept.tierIds.includes(id)) kept.tierIds.push(id);
        kept.refs.push(...node.refs);
        for (const p of node.participants) {
          if (!kept.participants.includes(p)) kept.participants.push(p);
        }
        kept.annotationCount += node.annotationCount;
        kept.filledCount += node.filledCount;
        kept.manyPerParent ||= node.manyPerParent;
      }
    }
  }
  // Largest first, and of equal size by first file name, so that nothing
  // hangs on the order the files were given in.
  const firstName = (group) => group.files.map((f) => f.fileName).sort(byCodePoint)[0];
  const list = [...groups.values()].sort(
    (a, b) => b.files.length - a.files.length || byCodePoint(firstName(a), firstName(b)),
  );
  for (const group of list) {
    group.roles = suggestRoles(group.nodes, group.files, options);
  }
  // Across every group, not just the largest: a name misspelled in one file is
  // exactly what splits a batch in two, and that pair is the one worth showing.
  const misses = nearMisses(list.flatMap((g) => g.nodes));
  const order = new Map(files.map((f, i) => [f.fileName, i]));
  let joined = joinGroups(list, order);
  if (splitRoles(joined.suggested)) joined = joinGroups(list, order, true);
  const { rows, suggested } = joined;
  markOthers(rows, suggested);
  return {
    files,
    nodes: rows,
    suggested,
    groups: list,
    nearMisses: misses,
    everySpeaker: Boolean(options.everySpeaker),
  };
}

/** A mapping chosen on the rows, as one group's own: its node keys to roles. */
export const groupRoles = (group, roles) =>
  Object.fromEntries(group.nodes.map((n) => [n.key, roles[group.rowOf.get(n.key)] ?? ROLES.OFF]));

/** Values filed under row keys (field names), filed under one group's node keys. */
export const groupValues = (group, values) =>
  Object.fromEntries(
    group.nodes
      .filter((n) => values[group.rowOf.get(n.key)] !== undefined)
      .map((n) => [n.key, values[group.rowOf.get(n.key)]]),
  );

// The problem of a mapping with no sentences. A batch names the files it
// leaves without (validateBatch).
const NO_SENTENCES = msg('Choose which tier holds the sentences. Every import needs one.');

// At most this many file names in a problem, then how many more.
const FILES_NAMED = 5;

/** Files by name, the first FILES_NAMED of them and how many more. */
export const namedFiles = (names) =>
  names.length > FILES_NAMED
    ? message('{files} and {n} more', {
        files: names.slice(0, FILES_NAMED).join(', '),
        n: names.length - FILES_NAMED,
      })
    : names.join(', ');

/** A problem of some files of a batch, with the files it is in. */
const problemIn = (problem, names, total) =>
  message('{problem} In {n} of {total} files: {files}.', {
    problem,
    n: names.length,
    total,
    files: namedFiles(names),
  });

/**
 * validateRoles over every group of a batch, each problem said once. A
 * problem that holds in some files only names them. A mapping that gives
 * some files no sentences says how many and which.
 */
export function validateBatch(comparison, roles) {
  const order = new Map(comparison.files.map((f, i) => [f.fileName, i]));
  const inOrder = (names) => [...names].sort((a, b) => order.get(a) - order.get(b));
  // Each message by what it says, since each is made anew, with its files.
  const problems = new Map();
  const add = (p, names) => {
    const key = JSON.stringify(p);
    if (!problems.has(key)) problems.set(key, { problem: p, files: new Set() });
    for (const name of names) problems.get(key).files.add(name);
  };
  const withoutSentences = [];
  for (const group of comparison.groups) {
    const own = groupRoles(group, roles);
    if (!group.nodes.some((n) => own[n.key] === ROLES.UTTERANCE)) {
      withoutSentences.push(...fileNames(group));
    }
    // On the ELAN screen's table a blank sentence tier is a file without
    // sentences, said so before the import, alone as among other files.
    const blankIsEmpty = comparison.everySpeaker;
    for (const p of validateRoles(group.nodes, own, {
      sentences: false,
      files: group.files,
      blankIsEmpty,
    })) {
      add(p, fileNames(group));
    }
  }
  const total = comparison.files.length;
  const out = [];
  if (withoutSentences.length === total) out.push(message(NO_SENTENCES));
  else if (withoutSentences.length) {
    out.push(
      message(
        '{n, plural, one {# of {total} files has} other {# of {total} files have}} no tier set to Sentences: {files}.',
        { n: withoutSentences.length, total, files: namedFiles(inOrder(withoutSentences)) },
      ),
    );
  }
  for (const { problem, files } of problems.values()) {
    out.push(files.size === total ? problem : problemIn(problem, inOrder(files), total));
  }
  return out;
}

// ---- role suggestion -------------------------------------------------------

// Tier-name conventions that recur across ELAN corpora (Toolbox/Shoebox
// lineage, and what ELAN's own interlinearization produces). Matched on the
// normalized base name, case-insensitively, as a fallback AFTER the structural
// rules — position in the tier tree is far more reliable than a name.
const NAME_HINTS = [
  [/^(mb|morph|morphemes?|mor)$/i, ROLES.MORPHEME],
  [/^(ge|gl|gloss(es)?|gls|eng)$/i, ROLES.MORPH_FIELD],
  [/^(ps|pos|category|msa)$/i, ROLES.WORD_FIELD],
  [/^(ft|tr|translations?|free|fte?)$/i, ROLES.SENTENCE_FIELD],
  [/^(wd|w|words?|tx|t|text)$/i, ROLES.WORD],
  [/^(ipa|phon(etic)?|ortho\w*)$/i, ROLES.ORTHOGRAPHY],
  [/^(note|notes|comment)$/i, ROLES.SENTENCE_FIELD],
];

const hintFor = (node) => NAME_HINTS.find(([re]) => re.test(node.baseName))?.[1] ?? null;

const isSubdivisionTier = (n) =>
  n.stereotype === 'Symbolic_Subdivision' || n.stereotype === 'Time_Subdivision';

/**
 * The likeliest words among tiers that divide a sentence tier (the ELAN
 * wizard's choices for its Words step): a subdivision the name hints call
 * words, else a tier in time inside the sentences (Included_In) the name
 * hints call words, else the subdivision with the most annotations, the first
 * of equals. A tier in time with no such name is a noise or phone tier as
 * often as words, so it is never taken by its count. Null for none.
 */
export const likeliestWords = (candidates) => {
  const subdivisions = candidates.filter(isSubdivisionTier);
  return (
    subdivisions.find((n) => hintFor(n) === ROLES.WORD) ??
    candidates.find((n) => hintFor(n) === ROLES.WORD) ??
    subdivisions.reduce(
      (best, n) => (!best || n.annotationCount > best.annotationCount ? n : best),
      null,
    )
  );
};

/**
 * The likeliest morphemes among tiers that divide a word tier (the ELAN
 * wizard's choices for its Morphemes step, `nodes` the rows they are among):
 * the first that is not a tier in time with nothing under it. A tier in time
 * under the words with no tier below it is the sounds of a forced aligner as
 * often as morphemes: across 110 real files every phone tier taken for the
 * morphemes was one, and every morpheme tier in time had its glosses under
 * it. A tier that divides the words by reference stays a candidate with
 * nothing under it, as our own export writes morphemes no one has glossed.
 * Null for none.
 */
export const likeliestMorphemes = (candidates, nodes) =>
  candidates.find(
    (n) =>
      !(n.alignable && n.stereotype) ||
      nodes.some((c) => c.parentKey === n.key && c.filledCount > 0),
  ) ?? null;

// Names that a transcription tier goes by, and names that say a tier is
// certainly NOT the transcription. Only used to break ties between equally
// plausible root tiers: a file whose tiers all hold one annotation gives the
// annotation count nothing to say, and picking alphabetically got the Abui
// sample's `gloss` tier instead of its `transcription` tier.
const TRANSCRIPTION_NAME =
  /^(transcription|utterance|phrase|sentence|speech|spch|text|tx|t|ref|default|words?|wd)$/i;
const NOT_TRANSCRIPTION_NAME =
  /^(gloss(es)?|ge|gl|translations?|ft|tr|note|notes|comment|ipa|phon(etic)?|gesture\w*)$/i;

// Ranked best-first: a transcription-ish name wins, a gloss-ish name loses, and
// the annotation count decides among equals.
const nameScore = (name, weight) =>
  (TRANSCRIPTION_NAME.test(name) ? weight : 0) - (NOT_TRANSCRIPTION_NAME.test(name) ? weight : 0);

// The tier's own name counts double, but its LINGUISTIC_TYPE counts too: the
// type is the file's schema-level declaration of what kind of tier this is, and
// it breaks ties the name cannot. In the Abui fixture three roots are all
// named plausibly (`Phrase`, `phrase`, `transcription`) and all hold one
// annotation, so without the type the winner came down to sort order and the
// filler tier won.
//
// Roots still equal after both go to one that has tiers beneath it: a template
// file's `Language` tier holds one annotation and nothing below, beside the
// utterance tier that carries the words and glosses, and file order took it.
//
// Before any name, a root with more than one annotation holding text comes
// before one with one or none. A tier of one annotation is a title, a
// language name or a stray mark, never the sentences of a file that has a
// tier of many: a template's title tier of type `Text` won over the three
// phrases with their words, and ELAN's `default` tier holding one stray
// character over 176 transcribed sentences. Among roots of one annotation
// each (the Abui sample's) the names still decide.
const rankRoots = (roots, nodes) => {
  const parents = new Set(nodes.map((n) => n.parentKey));
  return roots
    .map((n) => ({
      n,
      many: n.filledCount > 1 ? 1 : 0,
      score: nameScore(n.baseName, 2) + nameScore(n.typeRef, 1),
      children: parents.has(n.key) ? 1 : 0,
    }))
    .sort(
      (a, b) =>
        b.many - a.many ||
        b.score - a.score ||
        b.n.annotationCount - a.n.annotationCount ||
        b.children - a.children,
    )
    .map((x) => x.n);
};

/**
 * Pre-fill the mapping from the tier tree. Structure decides first: the best
 * top-level alignable node is the utterance, the subdivision beneath it is the
 * word and the one under that is the morpheme, and an alignable subdivision the
 * word did not claim is finer time alignment. Names break ties and choose
 * between the three field scopes.
 *
 * A word tier may be EITHER stereotype. Symbolic_Subdivision is what our own
 * exporter writes, but real corpora routinely give each word its own time with
 * Time_Subdivision (the Poio sample does), and treating those as alignment
 * collapsed the whole interlinear hierarchy beneath them.
 *
 * Every root that looks like an utterance is taken, not just the first: a
 * corpus may give each speaker a whole tier tree of their own, named by prefix
 * (`W-Spch`, `K-Spch`) rather than by `@participant`, and dropping the others
 * would silently discard a speaker.
 */
export function suggestRoles(nodes, files = [], { everySpeaker = false } = {}) {
  const roles = {};
  for (const n of nodes) roles[n.key] = ROLES.OFF;
  const childrenOf = (key) => nodes.filter((n) => n.parentKey === key);
  const isSubdivision = isSubdivisionTier;

  // A top-level tier with no text holds no sentences. ELAN's own FLEx import
  // writes one (a paragraph tier of blank, time-aligned annotations) with the
  // phrases Included_In it, and taking it gave a document of nothing. Such a
  // tier stands aside for its time-aligned children that do hold text.
  // On the ELAN screen's table, a top tier on the very times of a top tier
  // of more annotations, all of them blank, is that tier's value (the ids of
  // segments not transcribed yet): the blank tier is the sentences, and the
  // file a file without sentences, as its siblings that are transcribed
  // read it.
  const allTops = nodes.filter((n) => !n.parentKey && n.alignable);
  const blankTops = allTops.filter((n) => n.annotationCount > 0 && n.filledCount === 0);
  const tops = everySpeaker
    ? allTops.filter(
        (n) =>
          !blankTops.some((m) => m.annotationCount > n.annotationCount && onTimesOf(files, n, m)),
      )
    : allTops;
  const withText = tops.flatMap((n) =>
    n.filledCount > 0
      ? [n]
      : childrenOf(n.key).filter((c) => c.alignable && c.stereotype && c.filledCount > 0),
  );
  // A file in which no tier that could be the sentences holds text, such as
  // our own export of documents that have no text yet, or a file whose only
  // sentence is blank, still has a sentence tier: its top tier. Its
  // documents come back with no sentences, as they were, and the screen
  // says so. Alone and in a batch alike (table.js).
  // Elsewhere (Praat, subtitles, the importers' own reading) a batch in
  // which no tier holds any annotation at all still has a sentence tier:
  // the empty one, and a tier of blank annotations still stands aside.
  const candidates = withText.length
    ? withText
    : everySpeaker
      ? tops
      : tops.filter((n) => n.annotationCount === 0);
  const roots = rankRoots(candidates, nodes);
  if (!roots.length) return roles;

  // The best of them is the sentences, as everywhere. On the ELAN screen's
  // table another top tier is too, but only one of a speaker who has no
  // sentence tier otherwise: of the first one's linguistic type (one
  // template's tier for each speaker), of a PARTICIPANT no tier taken has (a
  // tier with none is no one's), with text, and not on the times of a tier
  // taken (onTimesOf: that is a field of each sentence). Two tiers of one
  // person (a signer's two hands, a transcription and its comments), a title
  // or a markup tier stay as they were. Elsewhere EXACTLY ONE sentence tier
  // is suggested, and mapping several is the person's choice.
  const utterances = [roots[0]];
  const speakers = new Set(roots[0].participants);
  for (const n of everySpeaker ? roots.slice(1) : []) {
    if (
      !n.parentKey &&
      n.typeRef === roots[0].typeRef &&
      n.filledCount > 0 &&
      n.participants.length > 0 &&
      !n.participants.some((p) => speakers.has(p)) &&
      !utterances.some((u) => onTimesOf(files, n, u))
    ) {
      utterances.push(n);
      for (const p of n.participants) speakers.add(p);
    }
  }

  for (const utterance of utterances) {
    roles[utterance.key] = ROLES.UTTERANCE;
    const subdivisions = childrenOf(utterance.key).filter(isSubdivision);
    const word =
      subdivisions.find((n) => hintFor(n) === ROLES.WORD) ??
      subdivisions.slice().sort((a, b) => b.annotationCount - a.annotationCount)[0] ??
      null;
    if (word) {
      roles[word.key] = ROLES.WORD;
      const morphCandidates = childrenOf(word.key)
        .filter(isSubdivision)
        .filter((n) => likeliestMorphemes([n], nodes));
      const morph =
        morphCandidates.find((n) => hintFor(n) === ROLES.MORPHEME) ?? morphCandidates[0] ?? null;
      if (morph) {
        roles[morph.key] = ROLES.MORPHEME;
        // ELAN's FLEx import gives the morph type a tier of its own.
        for (const child of childrenOf(morph.key)) {
          if (parseElanFlexTierName(child.baseName)?.itemType === 'type') {
            roles[child.key] = ROLES.MORPH_TYPE;
          }
        }
      }
    }
    // Any alignable child the word did not claim carries finer time. That is
    // Included_In as well as Time_Subdivision: both hold real times, and
    // Included_In is what our own exporter writes for its segment tier.
    for (const child of childrenOf(utterance.key)) {
      if (roles[child.key] !== ROLES.OFF) continue;
      if (child.alignable && child.stereotype) roles[child.key] = ROLES.ALIGNMENT;
    }
  }

  // Everything still unassigned becomes a field at the scope of the sentence,
  // word or morpheme it hangs from (anchorOf), except an orthography, which a
  // name has to claim explicitly.
  const scopeOfAnchor = (node) => {
    const anchorRole = roles[anchorOf(nodes, node, roles)?.key];
    if (anchorRole === ROLES.UTTERANCE) return ROLES.SENTENCE_FIELD;
    if (anchorRole === ROLES.WORD) return ROLES.WORD_FIELD;
    if (anchorRole === ROLES.MORPHEME) return ROLES.MORPH_FIELD;
    return null;
  };
  // A tier with several annotations under one parent annotation (sounds
  // under a morpheme, a doubled gloss) is suggested as any other: a field of
  // it keeps them joined, and the build says so (buildDocuments.js).
  for (const node of nodes) {
    if (roles[node.key] !== ROLES.OFF) continue;
    const flex = parseElanFlexTierName(node.baseName);
    if (isSegmentNumberTier(node)) continue;
    const scope = scopeOfAnchor(node);
    const spelling = flex?.level === 'word' && flex.itemType === 'txt';
    if ((spelling || hintFor(node) === ROLES.ORTHOGRAPHY) && scope === ROLES.WORD_FIELD) {
      roles[node.key] = ROLES.ORTHOGRAPHY;
      continue;
    }
    roles[node.key] = scope ?? ROLES.OFF;
  }
  return roles;
}

/**
 * The sentence, word or morpheme tier a tier hangs from: its parent, or, up a
 * chain of Symbolic_Association tiers, the first ancestor that is not one. A
 * field may sit below another field: the analysis tiers added to a FLEx text
 * in ELAN hang from its segment-number tier, not from the phrase, and they
 * still say something about the phrase. Null for a root.
 *
 * A tier that `roles` makes the sentences, words or morphemes is never
 * climbed past: a transcription that is a Symbolic_Association of an id tier
 * above it, picked for the sentences, is what a translation under it hangs
 * from, not the id tier.
 */
function anchorOf(nodes, node, roles = {}) {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  let cur = node.parentKey ? byKey.get(node.parentKey) : null;
  let guard = 0;
  // A root is never climbed past, whatever its type says: DoReCo's files give
  // their time-aligned root tier a type declared Symbolic_Association.
  while (
    cur &&
    cur.parentKey &&
    cur.stereotype === 'Symbolic_Association' &&
    !SPINE.includes(roles[cur.key]) &&
    guard++ < 50
  ) {
    cur = byKey.get(cur.parentKey) ?? null;
  }
  return cur ?? null;
}

/**
 * Whether every annotation of the top tier `node` sits on the very times of
 * one of `sentences`' annotations, the same speaker's, in every file of
 * `files` that has it: a translation written as a top tier of its own beside
 * its transcription. Only such a tier is a sentence field of a top tier
 * (validateRoles), read by those times (buildDocuments.js).
 */
export function onTimesOf(files, node, sentences) {
  let any = false;
  for (const file of files) {
    const tiers = new Map(file.tiers.map((x) => [x.id, x]));
    for (const id of tierIdsIn(node, file.fileName)) {
      const tier = tiers.get(id);
      if (!tier?.annotations.length) continue;
      const times = new Set(
        tierIdsIn(sentences, file.fileName)
          .map((sid) => tiers.get(sid))
          .filter((x) => x && (x.participant ?? '') === (tier.participant ?? ''))
          .flatMap((x) => x.annotations.map((a) => `${a.beginMs}\u0000${a.endMs}`)),
      );
      const on = tier.annotations.every(
        (a) => a.beginMs != null && a.endMs != null && times.has(`${a.beginMs}\u0000${a.endMs}`),
      );
      if (!on) return false;
      any = true;
    }
  }
  return any;
}

/**
 * Whether a top tier set as a sentence field is on the very times of a tier
 * set as the sentences, a top tier or one under it (onTimesOf).
 */
export const topFieldOnSentences = (files, nodes, roles, node) =>
  !node.parentKey &&
  nodes.some((n) => roles[n.key] === ROLES.UTTERANCE && onTimesOf(files, node, n));

/**
 * Whether a sentence field is a one-to-one tier (Symbolic_Association) of a
 * top tier set as a sentence field on the sentences' very times: read
 * through it, its value is on the same sentence.
 */
export const underTopField = (files, nodes, roles, node) => {
  if (node.stereotype !== 'Symbolic_Association' || !node.parentKey) return false;
  const parent = nodes.find((n) => n.key === node.parentKey);
  return (
    !!parent &&
    roles[parent.key] === ROLES.SENTENCE_FIELD &&
    topFieldOnSentences(files, nodes, roles, parent)
  );
};

/**
 * What refuses one tree's mapping, each a message. `sentences: false` leaves
 * out the problem of no sentences, which a batch says with its files.
 * `files` are the tree's parsed files, which a top tier set as a sentence
 * field is checked against (topFieldOnSentences). Without them it is refused.
 */
export function validateRoles(
  nodes,
  roles,
  { sentences = true, files = [], blankIsEmpty = false } = {},
) {
  const problems = [];
  const of = (role) => nodes.filter((n) => roles[n.key] === role);
  if (sentences && of(ROLES.UTTERANCE).length === 0) {
    problems.push(message(NO_SENTENCES));
  }
  if (of(ROLES.MORPHEME).length && !of(ROLES.WORD).length) {
    problems.push(message('A morpheme tier needs a word tier above it.'));
  }
  // Each word/morpheme tier has to sit under something that was mapped, or its
  // annotations have no parent to attach to.
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const roleOfParent = (node) =>
    node.parentKey ? roles[byKey.get(node.parentKey)?.key] : undefined;
  // The words divide the sentences, or a one-to-one tier of them (a text
  // under a tier of ids), read through it.
  const viaOne = (node) => {
    const parent = node.parentKey ? byKey.get(node.parentKey) : null;
    return (
      parent?.stereotype === 'Symbolic_Association' &&
      parent.parentKey &&
      roles[parent.parentKey] === ROLES.UTTERANCE
    );
  };
  for (const node of of(ROLES.WORD)) {
    if (roleOfParent(node) !== ROLES.UTTERANCE && !viaOne(node)) {
      problems.push(
        message('"{tier}" is words, so its parent tier must be sentences.', {
          tier: nodeLabel(node),
        }),
      );
    }
  }
  for (const node of of(ROLES.MORPHEME)) {
    if (roleOfParent(node) !== ROLES.WORD) {
      problems.push(
        message('"{tier}" is morphemes, so its parent tier must be words.', {
          tier: nodeLabel(node),
        }),
      );
    }
  }
  for (const node of of(ROLES.MORPH_TYPE)) {
    if (roleOfParent(node) !== ROLES.MORPHEME) {
      problems.push(
        message('"{tier}" is morpheme types, so its parent tier must be morphemes.', {
          tier: nodeLabel(node),
        }),
      );
    }
  }
  // A blank sentence tier with words under it is a file without sentences,
  // which the batch says (validateBatch), alone as among other files.
  const hasWords = (node) => of(ROLES.WORD).some((w) => w.parentKey === node.key);
  for (const node of of(ROLES.UTTERANCE)) {
    // A file's one sentence tier blank is a file without sentences where
    // `blankIsEmpty`. One beside another sentence tier is a mistake to say.
    const without = blankIsEmpty && of(ROLES.UTTERANCE).length === 1;
    if (!without && node.annotationCount > 0 && node.filledCount === 0 && !hasWords(node)) {
      problems.push(
        message('"{tier}" holds no text. Choose the tier that holds the sentences.', {
          tier: nodeLabel(node),
        }),
      );
    }
  }
  // A field is read off the sentence, word or morpheme it hangs from, so one
  // under anything else would import nothing and say nothing.
  const needs = [
    [
      ROLES.SENTENCE_FIELD,
      ROLES.UTTERANCE,
      msg('"{tier}" is a sentence field, so it must sit under the sentences.'),
    ],
    [
      ROLES.WORD_FIELD,
      ROLES.WORD,
      msg('"{tier}" is a word field, so it must sit under the words.'),
    ],
    [
      ROLES.ORTHOGRAPHY,
      ROLES.WORD,
      msg('"{tier}" is an orthography, so it must sit under the words.'),
    ],
    [
      ROLES.MORPH_FIELD,
      ROLES.MORPHEME,
      msg('"{tier}" is a morpheme field, so it must sit under the morphemes.'),
    ],
  ];
  for (const [role, anchorRole, problem] of needs) {
    for (const node of of(role)) {
      // A top tier as a sentence field is read by the sentences' times
      // (buildDocuments.js), so it is one only on their very times.
      if (role === ROLES.SENTENCE_FIELD && topFieldOnSentences(files, nodes, roles, node)) continue;
      // So is a one-to-one tier of such a top tier (a comment on an id),
      // read through it.
      if (role === ROLES.SENTENCE_FIELD && underTopField(files, nodes, roles, node)) continue;
      if (roles[anchorOf(nodes, node, roles)?.key] !== anchorRole) {
        problems.push(message(problem, { tier: nodeLabel(node) }));
      }
    }
  }
  return problems;
}
