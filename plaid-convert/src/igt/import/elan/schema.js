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
// importing cleanly on its own. So each tree shape is a GROUP, and the groups
// are joined into one mapping table by each tier's place under its parent,
// name and type (identityOf). No role is guessed: a tier is read by what the
// files state alone. A tier only some files have is a row only some files
// fill, which loses nothing.
//
// WHERE FILES DIFFER the table has more rows, never a refusal. Each row is
// answered on its own and says where a tier of its name is in the other
// files (`others`). Nothing is guessed across files beyond the joining: no
// near names, no majority, no file left out. A mapping that leaves some files
// without what an import needs is refused group by group, naming those files
// (validateBatch).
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
import { byCodePoint } from '../../view/order.js';
import { message, msg } from '../../../messages.js';

/** Roles a schema node can be mapped onto in an IGT project. */
export const ROLES = Object.freeze({
  OFF: 'off',
  UTTERANCE: 'utterance',
  WORD: 'word',
  MORPHEME: 'morpheme',
  MORPH_TYPE: 'morphType',
  SENTENCE_FIELD: 'sentenceField',
  WORD_FIELD: 'wordField',
  MORPH_FIELD: 'morphField',
  ORTHOGRAPHY: 'orthography',
  // A top tier of at most one annotation per file (a text's title), kept
  // as a document field under its name, as the header properties are.
  DOCUMENT_FIELD: 'documentField',
});

export const NAMED_ROLES = new Set([
  ROLES.SENTENCE_FIELD,
  ROLES.WORD_FIELD,
  ROLES.MORPH_FIELD,
  ROLES.ORTHOGRAPHY,
]);

/** The scope a field role writes to, for looking a name up among the project's. */
export const SCOPE_OF_ROLE = {
  [ROLES.SENTENCE_FIELD]: 'Sentence',
  [ROLES.WORD_FIELD]: 'Word',
  [ROLES.MORPH_FIELD]: 'Morpheme',
};

/** One tier of one file, as a row's `refs` hold it. */
export const refOf = (fileName, tierId) => `${fileName}\u0000${tierId}`;

// Each row's tier ids by file, read once per `refs` (a batch of 229 files
// asks thousands of times).
const idsByFile = new WeakMap();
/** The tier ids a row holds in the file `fileName`. */
export const tierIdsIn = (node, fileName) => {
  const refs = node.refs ?? [];
  let by = idsByFile.get(refs);
  if (!by) {
    by = new Map();
    for (const ref of refs) {
      const at = ref.indexOf('\u0000');
      const file = ref.slice(0, at);
      if (!by.has(file)) by.set(file, []);
      by.get(file).push(ref.slice(at + 1));
    }
    idsByFile.set(refs, by);
  }
  return [...(by.get(fileName) ?? [])];
};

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
export function tierSchema(eaf) {
  const byId = new Map(eaf.tiers.map((t) => [t.id, t]));
  const keyCache = new Map();
  const nameOf = (tier) => tier.baseName;

  // A tier's key is its path from the root, so position in the tree is part of
  // identity. Cycles cannot occur in a valid file but must not hang us.
  //
  // Tiers of one name under one parent are one node whatever their types:
  // two speakers' word tiers, one dividing its sentences and one in time
  // inside them, are the words of both. The node takes the type of the first
  // in the file. Each tier is still read by its own type
  // (buildDocuments.js childrenOn). Top tiers keep their types.
  const twinType = new Map();
  const typeAt = (parentKey, tier, seen) => {
    const at = `${parentKey}\u0000${nameOf(tier)}`;
    if (!twinType.has(at)) {
      twinType.set(at, tier.typeRef);
      const twin = eaf.tiers.find((t) => {
        const p = t.parentRef ? byId.get(t.parentRef) : null;
        return p && nameOf(t) === nameOf(tier) && keyOf(p, new Set(seen)) === parentKey;
      });
      twinType.set(at, (twin ?? tier).typeRef);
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
      // Symbolic_Association), which left the file with no tier that could be
      // the sentences. Any tier of the row decides (all speakers' together, an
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
        // Kept apart from the same tier of other patterns (table.js
        // keepToRow): it joins only a row kept apart with it.
        ...(tier.apart ? { apart: tier.apart } : {}),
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

/** A stable string identifying a schema, for grouping files. */
export const signatureOf = (nodes) =>
  nodes
    .map((n) => `${n.key}|${n.stereotype ?? ''}`)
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

/**
 * Each node's label among `nodes`, by key: nodeLabel, but where two nodes
 * share one, a node whose tiers are not that name alone is labelled by its
 * tier ids, so a top tier `tx` and the transcription `tx@KZ` read apart.
 */
export const shownLabels = (nodes) => {
  const count = new Map();
  for (const n of nodes) count.set(nodeLabel(n), (count.get(nodeLabel(n)) ?? 0) + 1);
  return new Map(
    nodes.map((n) => {
      const label = nodeLabel(n);
      const ids = [...new Set(n.tierIds ?? [])];
      const own = ids.length === 1 && ids[0] === label;
      return [
        n.key,
        count.get(label) > 1 && ids.length && !own ? nodeLabel({ tierIds: ids }) : label,
      ];
    }),
  );
};

// The roles that give a document its shape.
const SPINE = [ROLES.UTTERANCE, ROLES.WORD, ROLES.MORPHEME];

// What a node is across groups: its name and type, joined only under the
// same parent (joinGroups), since nothing else about it says what it is.
const identityOf = (node) => `${node.baseName}\u0000${node.typeRef}\u0000${node.apart ?? ''}`;

/**
 * Join the groups' nodes into one list of ROWS, the mapping table's. The
 * largest group's nodes are rows as they are. A node of another group joins
 * the one row of its name and type (identityOf) under the row its parent
 * joined. Of several such rows it joins the one made from a node with its
 * own key, the same place in the tree. Otherwise it becomes a row of its own.
 * Each group gets `rowOf`, its node keys to row keys.
 *
 * A row holds every tier of every file that joined it. `files` names those
 * files in the batch's order and `fileCount` counts them.
 *
 * Two tiers of one name count as one place only where their types are the
 * same too.
 */
function joinGroups(groups, order) {
  const rows = new Map();
  const byIdentity = new Map();
  const madeFrom = new Map();
  groups.forEach((group, gi) => {
    group.rowOf = new Map();
    const joined = new Set();
    for (const node of group.nodes) {
      const id = identityOf(node);
      const parent = node.parentKey ? (group.rowOf.get(node.parentKey) ?? null) : null;
      const all = byIdentity.get(id) ?? [];
      // A row has one parent: a tier of sounds under the words in some files
      // and under the morphemes in others is two rows.
      const matches = all.filter((k) => rows.get(k).parentKey === parent);
      // Of several, the one made from a tier in the same place in the tree.
      const own =
        matches.length > 1 ? matches.filter((k) => madeFrom.get(k) === node.key) : matches;
      // Two tiers of one name under one parent (in one layout, such as two
      // speakers' words, one in time and one dividing the sentences): a
      // tier of that name joins none of them, and none of them joins
      // another layout's row. Which one it is is not for the name to say.
      // Only rows of the same name AND type count: a top tier named `ev` of
      // another type in other files is another row, and does not part every
      // later `ev` from its own.
      const twice =
        [...rows.values()].filter(
          (r) =>
            r.parentKey === parent && r.baseName === node.baseName && r.typeRef === node.typeRef,
        ).length > 1 ||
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
      }
      row.files.push(...fileNames(group));
      row.fileCount += group.files.length;
      joined.add(row.key);
      group.rowOf.set(node.key, row.key);
    }
  });
  for (const row of rows.values()) row.files.sort((a, b) => order.get(a) - order.get(b));
  return keyRows(rows, madeFrom, groups);
}

/**
 * Give each row its key, a fixed rule of its place. A place with one row is
 * keyed by the place, `ID:utt`. A place with several rows keys every one of
 * them with its number there, in the order the rows were made, `ID:utt (1)`
 * and `ID:utt (2)`, so a saved bare key whose place now has several rows
 * names no row and is refused.
 */
function keyRows(rows, madeFrom, groups) {
  const rowsAt = new Map();
  for (const tmp of rows.keys()) {
    const place = madeFrom.get(tmp);
    rowsAt.set(place, (rowsAt.get(place) ?? 0) + 1);
  }
  const keyOf = new Map();
  const taken = new Set();
  const seen = new Map();
  for (const tmp of rows.keys()) {
    const place = madeFrom.get(tmp);
    const n = (seen.get(place) ?? 0) + 1;
    seen.set(place, n);
    let key = rowsAt.get(place) > 1 ? `${place} (${n})` : place;
    while (taken.has(key)) key = `${key} (${n})`;
    taken.add(key);
    keyOf.set(tmp, key);
  }
  for (const [tmp, row] of rows) {
    row.key = keyOf.get(tmp);
    if (row.parentKey != null) row.parentKey = keyOf.get(row.parentKey);
  }
  for (const group of groups) {
    for (const [nodeKey, tmp] of group.rowOf) group.rowOf.set(nodeKey, keyOf.get(tmp));
  }
  return orderTree([...rows.values()]);
}

// At most this many of the rows that hold a row's tier in other files are
// named on it (`others`), the first in table order. The screen says at most
// five lines of them and counts the rest (`otherCount`).
const OTHERS_KEPT = 20;

/**
 * The rows of a row's tier name that share no file with it: the same tier
 * in other files, at another place. Set on each row as `others`, at most
 * OTHERS_KEPT row keys in table order, and `otherCount`, how many there are.
 */
function markOthers(rows) {
  const byName = new Map();
  const byFile = new Map();
  const push = (map, key, row) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  };
  for (const row of rows) {
    push(byName, nodeLabel(row), row);
    for (const f of row.files) push(byFile, f, row);
  }
  for (const row of rows) {
    const sameName = byName.get(nodeLabel(row));
    // Itself and the rows of its name that share a file with it.
    const near = new Set([row]);
    for (const f of row.files) {
      for (const o of byFile.get(f)) if (nodeLabel(o) === nodeLabel(row)) near.add(o);
    }
    const others = sameName.filter((o) => !near.has(o));
    row.otherCount = others.length;
    row.others = others.slice(0, OTHERS_KEPT).map((o) => o.key);
  }
}

const fileNames = (group) => group.files.map((f) => f.fileName);

/**
 * Group parsed files by schema and join the groups into one mapping table.
 *
 * A tier that differs between files is a row for each way it differs, each
 * with `others` (see markOthers). A mapping chosen on the rows is each
 * group's through groupRoles, and a batch is validated and built group by
 * group (validateBatch, buildElanBatch), since a field is found through its
 * own file's tree. No role is suggested: what a row starts as is the
 * caller's (table.js structuralOf).
 *
 * Tiers of one name and different types are different rows.
 *
 * @returns {{files, nodes, groups}}
 */
export function compareSchemas(files) {
  const groups = new Map();
  for (const eaf of files) {
    const nodes = tierSchema(eaf);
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
  const order = new Map(files.map((f, i) => [f.fileName, i]));
  const rows = joinGroups(list, order);
  markOthers(rows);
  return { files, nodes: rows, groups: list };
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
export function validateBatch(
  comparison,
  roles,
  { notChosen = null, fromWords = () => false } = {},
) {
  const order = new Map(comparison.files.map((f, i) => [f.fileName, i]));
  const inOrder = (names) => [...names].sort((a, b) => order.get(a) - order.get(b));
  // Each message by what it says, since each is made anew, with its files.
  const problems = new Map();
  const add = (p, names, rows = []) => {
    const key = JSON.stringify(p);
    if (!problems.has(key)) problems.set(key, { problem: p, files: new Set(), rows: new Set() });
    for (const name of names) problems.get(key).files.add(name);
    for (const row of rows) problems.get(key).rows.add(row);
  };
  const withoutSentences = [];
  for (const group of comparison.groups) {
    const own = groupRoles(group, roles);
    if (!group.nodes.some((n) => own[n.key] === ROLES.UTTERANCE)) {
      // Files whose sentences are not chosen yet: Import waits for the
      // choice (the table's unchosenOf), which says so itself.
      if (notChosen && group.nodes.some((n) => notChosen.has(group.rowOf.get(n.key)))) continue;
      withoutSentences.push(...fileNames(group));
    }
    // A blank sentence tier is a file without sentences, said so before the
    // import, alone as among other files.
    for (const p of validateRoles(group.nodes, own, {
      sentences: false,
      files: group.files,
      blankIsEmpty: true,
      // By the row's key: whether its text is from the words (unitsOf).
      fromWords: (key) => fromWords(group.rowOf.get(key) ?? key),
    })) {
      // The rows it names, so the line links to them (RP20 H2).
      const tier = p.values?.tier;
      const rows = tier
        ? group.nodes.filter((n) => nodeLabel(n) === tier).map((n) => group.rowOf.get(n.key))
        : [];
      add(p, fileNames(group), rows.filter(Boolean));
    }
  }
  const total = comparison.files.length;
  const out = [];
  if (withoutSentences.length === total) out.push(message(NO_SENTENCES));
  else if (withoutSentences.length) {
    out.push(
      message(
        '{n, plural, one {# of {total} files has} other {# of {total} files have}} no tier set to Sentences: {files}.',
        // Every one named, so each can be found and removed (RP16 M4).
        { n: withoutSentences.length, total, files: inOrder(withoutSentences).join(', ') },
      ),
    );
  }
  for (const { problem, files, rows } of problems.values()) {
    const p = files.size === total ? problem : problemIn(problem, inOrder(files), total);
    // With the rows, the files it is in, so it is said only under the
    // patterns of those files (RP31 M3).
    out.push(
      rows.size ? message(p.message, { ...p.values, rows: [...rows], inFiles: inOrder(files) }) : p,
    );
  }
  return out;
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
export function anchorOf(nodes, node, roles = {}) {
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
 * Whether the timed annotation `child` lies in the timed annotation
 * `parent` (the owner's ruling of 2026-12-19): an interval by its midpoint,
 * the parent's end excluded, so a word a few milliseconds past its
 * sentence still has one; a point (no length) in the interval that holds
 * it, a point on a boundary in the interval that ends there, so a break at
 * a word's end is that word's. `first`, for a point: no interval ends at it
 * (the first of its sentence or word), so the one starting there holds it.
 */
export function timeIn(child, parent, first = false) {
  if (child.beginMs === child.endMs) {
    const p = child.beginMs;
    return (p > parent.beginMs && p <= parent.endMs) || (first && p === parent.beginMs);
  }
  const mid = (child.beginMs + child.endMs) / 2;
  return mid >= parent.beginMs && mid < parent.endMs;
}

/**
 * Whether a value is only a mark: blank, no letter or digit, or one
 * "<...>" (DoReCo's "<p:>"), as the build says of a sentence.
 */
export const isMark = (value) => {
  const text = String(value ?? '').trim();
  return !/[\p{L}\p{N}]/u.test(text) || /^<[^<>]*>$/u.test(text);
};

/**
 * How many of `mids` (sorted midpoints of a holder tier's annotations) lie
 * strictly inside the timed annotation `a`: a function of `a`. Strictly, so
 * a note from 0 to 3 s over sentences of 0 to 2 and 2 to 4 holds one
 * midpoint, as its mirror from 3 to 6 over 2 to 4 and 4 to 6 does.
 */
export function midpointsInside(mids) {
  const firstAbove = (at, orEqual) => {
    let lo = 0;
    let hi = mids.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (orEqual ? mids[m] < at : mids[m] <= at) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  return (a) =>
    a.beginMs == null || a.endMs == null || a.endMs <= a.beginMs
      ? 0
      : firstAbove(a.endMs, true) - firstAbove(a.beginMs, false);
}

// The distinct midpoints of `spans`, sorted: two tiers' annotations on the
// same times (two speakers' turns, two transcriptions) count once.
const midsOf = (spans) =>
  [
    ...new Set(
      spans
        .filter((a) => a.beginMs != null && a.endMs != null && a.endMs > a.beginMs)
        .map((a) => (a.beginMs + a.endMs) / 2),
    ),
  ].sort((x, y) => x - y);

// The timed annotations of `spans` sorted by start, and a function from an
// annotation to the one of them holding its midpoint (timeIn), a point by
// where it falls, or null: one tier's units, which do not overlap.
function holderIn(spans) {
  const sorted = spans
    .filter((a) => a.beginMs != null && a.endMs != null && a.endMs > a.beginMs)
    .sort((x, y) => x.beginMs - y.beginMs || y.endMs - x.endMs);
  // The last span starting at or before `at` (strictly before, `strict`).
  const lastFrom = (at, strict) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (strict ? sorted[mid].beginMs < at : sorted[mid].beginMs <= at) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  };
  return (a) => {
    if (a.beginMs === a.endMs) {
      // A point: the interval that ends at or after it and starts before it,
      // else the one starting on it.
      const before = lastFrom(a.beginMs, true);
      if (before >= 0 && timeIn(a, sorted[before])) return sorted[before];
      const at = lastFrom(a.beginMs, false);
      return at >= 0 && timeIn(a, sorted[at], true) ? sorted[at] : null;
    }
    const at = lastFrom((a.beginMs + a.endMs) / 2, false);
    return at >= 0 && timeIn(a, sorted[at]) ? sorted[at] : null;
  };
}

// Whether every annotation of `tier` is on the very times of one of `spans`.
function allOn(tier, spans) {
  const times = new Set(spans.map((a) => `${a.beginMs}\u0000${a.endMs}`));
  return tier.annotations.every(
    (a) => a.beginMs != null && a.endMs != null && times.has(`${a.beginMs}\u0000${a.endMs}`),
  );
}

/**
 * Each tier with annotations of the row `node`, in every file of `files`,
 * by whether the tiers of `holder` hold it by their times: `how` 'inside',
 * at least one annotation in one of theirs (timeIn: by its midpoint, a
 * point by where it falls), or 'on', every annotation on the very times of
 * one of theirs, one tier of the holder holding it (holderTierOf). Returns
 * `{fit, unfit}`, each `[{file, id, holder}]`, `holder` the tier id that
 * holds it, null in `unfit`. `level`, the rows of every unit of the
 * holder's level (all the rows set to Sentences): an annotation over two or
 * more of their units together is inside none (rule N). `fromWords(key)`,
 * whether the row `key` takes its text from the words, so its empty
 * annotations are units too (unitsOf), as table.js timesPlan reads them.
 */
export function timesFit(
  files,
  node,
  holder,
  how = 'inside',
  firstFit = false,
  level = null,
  fromWords = () => false,
) {
  const fit = [];
  const unfit = [];
  for (const file of files) {
    const ids = tierIdsIn(node, file.fileName);
    if (!ids.length) continue;
    const tiers = tiersById(file);
    // As units (unitsOf) where a value goes inside them, else as they are.
    const asUnits = (row) => (x) => (how === 'inside' ? unitsOf(x, fromWords(row.key)) : x);
    const holders = tierIdsIn(holder, file.fileName)
      .map((hid) => tiers.get(hid))
      .filter(Boolean)
      .map(asUnits(holder));
    // Every tier of the level's rows in the file (rule N), read once.
    let lt = null;
    const levelTiers = level
      ? () =>
          (lt ??= level.flatMap((x) =>
            tierIdsIn(x, file.fileName)
              .map((hid) => tiers.get(hid))
              .filter(Boolean)
              .map(asUnits(x)),
          ))
      : null;
    for (const id of ids) {
      const tier = tiers.get(id);
      if (!tier?.annotations.length) continue;
      const by = holderTierOf(tier, holders, how, levelTiers?.());
      (by ? fit : unfit).push({ file: file.fileName, id, holder: by });
      if (by && firstFit) return { fit, unfit };
    }
  }
  return { fit, unfit };
}

// A file's tiers by id, read once a file.
const tiersCache = new WeakMap();
const tiersById = (file) => {
  let m = tiersCache.get(file);
  if (!m) tiersCache.set(file, (m = new Map(file.tiers.map((x) => [x.id, x]))));
  return m;
};

/**
 * The id of the one tier of `holders` that holds `tier` by its times (`how`
 * as timesFit's): one of its own speaker, or, for a tier of no speaker, one
 * of any speaker. Null where none does.
 */
export function holderTierOf(tier, holders, how = 'inside', level = null) {
  return holderTiersOf(tier, holders, how, level)[0] ?? null;
}

/**
 * The units of `tier` a value can go to, as the table reads them: its
 * annotations with text, or all of them where the tier has no text at all or
 * its text is taken from the words (`textFromWords`, session.js blankIn),
 * since those sentences are made from what lies in them.
 */
export function unitsOf(tier, textFromWords = false) {
  const filled = (y) => String(y.value ?? '').trim();
  if (textFromWords || !tier.annotations.some(filled)) return tier;
  return { ...tier, annotations: tier.annotations.filter(filled) };
}

/** A value no unit takes: over two or more units (rule A), or in none. */
export const OVER = Object.freeze({ none: 'over' });
export const OUTSIDE = Object.freeze({ none: 'outside' });

/**
 * Which unit a value belongs to: the one place this is decided (the owner's
 * rules A, M and N of 2026-12-20). Among the units (sentences, words or
 * morphemes) of the tiers `list`, each `{id, participant, annotations}`, a
 * value `a` of speaker `who` goes:
 * 1. On a unit's very times: to that unit, its own speaker's first, else
 *    any speaker's.
 * 2. Rule A: holding the midpoints of two or more units, to none. The units
 *    counted are its own speaker's where `list` has a tier of that speaker,
 *    else all of them.
 * 3. Rule P (the owner's ruling of 2026-12-20, over rule M): a value of a
 *    speaker who has units in `list` goes only to that speaker's unit
 *    holding its midpoint, else to none. A value of no speaker, or of a
 *    speaker with no units in `list`, goes to the shortest unit of any
 *    speaker holding it, the earliest on a tie. No unit holds it: none.
 * A function `(a, who)` to `{id, span}`, or OVER or OUTSIDE. It takes the
 * units as given: the table passes unitsOf's, the build the sentences it
 * imports.
 */
export function placeAmong(list) {
  const key = (y) => `${y.beginMs}\u0000${y.endMs}`;
  // The units as given (unitsOf, or the build's sentences), each timed.
  const tiers = list.map((x) => ({
    id: x.id,
    who: x.participant ?? '',
    units: x.annotations.filter((y) => y.beginMs != null && y.endMs > y.beginMs),
  }));
  const exact = new Map();
  for (const t of tiers) {
    t.of = holderIn(t.units);
    for (const span of t.units)
      exact.set(key(span), [...(exact.get(key(span)) ?? []), { ...t, span }]);
  }
  const midsAmong = (ts) => midpointsInside(midsOf(ts.flatMap((t) => t.units)));
  const all = midsAmong(tiers);
  const byWho = new Map();
  const held = (who) => {
    if (!byWho.has(who)) {
      const own = tiers.filter((t) => t.who === who);
      byWho.set(who, who && own.length ? midsAmong(own) : all);
    }
    return byWho.get(who);
  };
  const ownUnits = (who) => !!who && tiers.some((t) => t.who === who && t.units.length);
  return (a, who = '') => {
    if (a.beginMs == null || a.endMs == null) return OUTSIDE;
    const on = exact.get(key(a));
    if (on) {
      const u = on.find((x) => x.who === who) ?? on[0];
      return { id: u.id, span: u.span };
    }
    if (held(who)(a) > 1) return OVER;
    const onlyOwn = ownUnits(who);
    let best = null;
    for (const t of tiers) {
      if (onlyOwn && t.who !== who) continue;
      const span = t.of(a);
      if (!span) continue;
      const c = { id: t.id, span, own: t.who === who, length: span.endMs - span.beginMs };
      if (
        !best ||
        (c.own && !best.own) ||
        (c.own === best.own &&
          (c.length < best.length ||
            (c.length === best.length && span.beginMs < best.span.beginMs)))
      )
        best = c;
    }
    return best ? { id: best.id, span: best.span } : OUTSIDE;
  };
}

/**
 * Every tier of `holders` that could hold `tier` by its times (`how` as
 * timesFit's), by id. On their very times: those of its own speaker, or,
 * for a tier of no speaker with none of its own, those of any speaker.
 * Inside: every tier placeAmong puts one of its values in, whatever the
 * speakers (rule H), its own speaker's first, then by how many.
 */
export function holderTiersOf(tier, holders, how = 'inside', level = null) {
  const who = tier.participant ?? '';
  const others = holders.filter((x) => x.id !== tier.id);
  const pick = (list) => {
    if (how === 'on') return list.filter((x) => allOn(tier, x.annotations)).map((x) => x.id);
    // Each value where placeAmong puts it among the units of the level
    // (`level`, else `list`). A tier most of whose values are over two or
    // more units (groups of words over the words, a title over two
    // speakers' sentences) is inside none of them. Of its values, not its
    // blanks or marks (DoReCo's "<p:>" on every pause, each in one pause
    // word).
    const place = placeAmong(level ? level.filter((x) => x.id !== tier.id) : list);
    const values = tier.annotations.filter(
      (a) => a.beginMs != null && a.endMs > a.beginMs && !isMark(a.value),
    );
    if (values.filter((a) => place(a, who) === OVER).length * 2 > values.length) return [];
    const n = new Map(list.map((x) => [x.id, 0]));
    for (const a of tier.annotations) {
      const p = place(a, who);
      if (p.span && n.has(p.id)) n.set(p.id, n.get(p.id) + 1);
    }
    return [...n]
      .filter(([, k]) => k > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id);
  };
  if (how !== 'inside') {
    const own = pick(others.filter((x) => (x.participant ?? '') === who));
    if (own.length || who) return own;
    return pick(others);
  }
  // By times, whatever speaker either names (the owner's rule H): its own
  // speaker's first, which win where two hold one annotation (belongingOf).
  const ids = pick(others);
  const mine = new Set(others.filter((x) => (x.participant ?? '') === who).map((x) => x.id));
  return [...ids.filter((id) => mine.has(id)), ...ids.filter((id) => !mine.has(id))];
}

/**
 * The tier of `holders` each annotation of `tier` belongs to (placeAmong,
 * rules A, M and N): a function from an annotation to `[id]`, the tier of
 * the unit that takes it where that tier is one of `ids` (holderTiersOf),
 * else `[]`.
 */
export function belongingOf(tier, holders, ids) {
  const place = placeAmong(holders.filter((x) => x.id !== tier.id));
  const who = tier.participant ?? '';
  const keep = new Set(ids);
  return (a) => {
    const p = place(a, who);
    return p.span && keep.has(p.id) ? [p.id] : [];
  };
}

/**
 * Whether every annotation of the top tier `node` sits on the very times of
 * one of `sentences`' annotations, the same speaker's, in every file of
 * `files` that has it: a translation written as a top tier of its own beside
 * its transcription. Only such a tier is a sentence field of a top tier
 * (validateRoles), read by those times (buildDocuments.js).
 */
export function onTimesOf(files, node, sentences) {
  const { fit, unfit } = timesFit(files, node, sentences, 'on');
  // Read by the times of its own speaker's sentences (buildDocuments.js).
  return fit.length > 0 && !unfit.length && fit.every((x) => sameSpeaker(files, x));
}

// Whether a tier `timesFit` fits is held by a tier of its own speaker.
function sameSpeaker(files, { file, id, holder }) {
  const f = files.find((x) => x.fileName === file);
  const by = (tid) => f?.tiers.find((x) => x.id === tid)?.participant ?? '';
  return by(id) === by(holder);
}

/**
 * Whether every annotation of the tiers of `node`, in every file of it,
 * lies inside an annotation of the tiers of `holder` (timesFit), with at
 * least one annotation. The times a TextGrid states, read as they are: a
 * word tier inside its sentences, a phone tier inside its words. On the very
 * times is inside too.
 */
export function insideTimesOf(files, node, holder) {
  const { fit, unfit } = timesFit(files, node, holder, 'inside');
  return fit.length > 0 && !unfit.length;
}

/**
 * Whether the rows `a` and `b` have one-to-one intervals (rule E on timed
 * tiers, RP27 H3): in each file holding both with text, each tier of either
 * with text has a tier of the other on the very same times, of the same
 * speaker where both name one, and at least one file does.
 */
export function sameIntervalsOf(files, a, b) {
  const timesOf = (tier) =>
    tier.annotations
      .filter((x) => x.beginMs != null && x.endMs != null)
      .map((x) => `${x.beginMs}\u0000${x.endMs}`)
      .sort()
      .join('\u0001');
  let met = false;
  for (const f of files) {
    const as = tierIdsIn(a, f.fileName);
    const bs = tierIdsIn(b, f.fileName);
    if (!as.length && !bs.length) continue;
    const tiers = tiersById(f);
    const of = (ids) =>
      ids
        .map((id) => tiers.get(id))
        .filter((x) => x?.annotations.some((y) => String(y.value ?? '').trim()))
        .map((x) => ({ who: x.participant ?? '', times: timesOf(x) }));
    const xa = of(as);
    const xb = of(bs);
    // A file with one and not the other says nothing: the swap leaves it
    // with no sentences, which the import says (as an .eaf's batch does).
    if (!xa.length || !xb.length) continue;
    const pairs = (p, q) =>
      p.every((x) =>
        q.some((y) => y.times === x.times && (!x.who || !y.who || x.who === y.who) && x.times),
      );
    if (!pairs(xa, xb) || !pairs(xb, xa)) return false;
    met = true;
  }
  return met;
}

const oneEachCache = new WeakMap();
/**
 * Whether every tier of the child row `node`, in every file of `files`,
 * holds one annotation for each annotation of its parent tier, each
 * referring to its own (a subdivision that divides none: Myaamia's orth
 * under ref), with at least one.
 */
export function oneEachOf(files, node) {
  let byFiles = oneEachCache.get(node);
  if (!byFiles) oneEachCache.set(node, (byFiles = new WeakMap()));
  if (byFiles.has(files)) return byFiles.get(files);
  let some = false;
  let all = true;
  for (const f of files) {
    const ids = tierIdsIn(node, f.fileName);
    if (!ids.length) continue;
    const tiers = new Map(f.tiers.map((x) => [x.id, x]));
    for (const id of ids) {
      const tier = tiers.get(id);
      const parent = tier?.parentRef ? tiers.get(tier.parentRef) : null;
      if (!tier || !parent) continue;
      const refs = tier.annotations.map((a) => a.ref);
      const parentIds = new Set(parent.annotations.map((a) => a.id));
      if (
        refs.length !== parentIds.size ||
        new Set(refs).size !== refs.length ||
        !refs.every((r) => r && parentIds.has(r))
      ) {
        all = false;
        break;
      }
      some = some || refs.length > 0;
    }
    if (!all) break;
  }
  const out = all && some;
  byFiles.set(files, out);
  return out;
}

/**
 * Whether a top tier set as a sentence field has, in some file, a value
 * that placeAmong puts in a sentence of a tier set as the sentences (a top
 * tier or one under it), or lies on that tier's very times (as it is
 * offered, empty annotations too). Each value goes on the sentence
 * placeAmong puts it in (buildDocuments.js), and those no sentence takes
 * are counted.
 */
export const topFieldOnSentences = (files, nodes, roles, node, fromWords = () => false) =>
  !node.parentKey &&
  nodes.some(
    (n) =>
      roles[n.key] === ROLES.UTTERANCE &&
      // A one-to-one tier under it is on its very times (a transcription
      // under a tier of ids).
      ((n.parentKey === node.key &&
        (n.stereotype === 'Symbolic_Association' || oneEachOf(files, n))) ||
        timesFit(files, node, n, 'inside', false, null, fromWords).fit.length > 0 ||
        timesFit(files, node, n, 'on').fit.length > 0),
  );

/**
 * Whether a sentence field is a tier under a top tier set as a sentence
 * field on the sentences' very times: read through it, its value is on the
 * same sentence.
 */
export const underTopField = (files, nodes, roles, node, fromWords = () => false) => {
  if (!node.parentKey) return false;
  const parent = nodes.find((n) => n.key === node.parentKey);
  return (
    !!parent &&
    roles[parent.key] === ROLES.SENTENCE_FIELD &&
    topFieldOnSentences(files, nodes, roles, parent, fromWords)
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
  { sentences = true, files = [], blankIsEmpty = false, fromWords = () => false } = {},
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
  // A row whose tiers are empty in every file of the tree, or left out of
  // them by a setting by times (table.js timesPlan, counted there), has
  // nothing to place here.
  const present = (node) =>
    !files.length ||
    files.some((f) =>
      tierIdsIn(node, f.fileName).some((id) =>
        f.tiers.some((x) => x.id === id && x.annotations.length),
      ),
    );
  for (const [role, anchorRole, problem] of needs) {
    for (const node of of(role)) {
      if (!present(node)) continue;
      // A top tier as a sentence field is read by the sentences' times
      // (buildDocuments.js), so it is one only on their very times.
      if (
        role === ROLES.SENTENCE_FIELD &&
        topFieldOnSentences(files, nodes, roles, node, fromWords)
      )
        continue;
      // So is a one-to-one tier of such a top tier (a comment on an id),
      // read through it.
      if (role === ROLES.SENTENCE_FIELD && underTopField(files, nodes, roles, node, fromWords))
        continue;
      // So is one value for each value of a sentence field (a gloss line
      // under a morph line kept on each sentence), read through it.
      if (role === ROLES.SENTENCE_FIELD) {
        const byKey = new Map(nodes.map((n) => [n.key, n]));
        let up = node;
        for (let g = 0; g < 50; g += 1) {
          const parent = up.parentKey ? byKey.get(up.parentKey) : null;
          if (!parent || roles[parent.key] !== ROLES.SENTENCE_FIELD) break;
          if (up.stereotype !== 'Symbolic_Association' && !oneEachOf(files, up)) break;
          up = parent;
        }
        if (up !== node && roles[anchorOf(nodes, up, roles)?.key] === anchorRole) continue;
      }
      if (roles[anchorOf(nodes, node, roles)?.key] !== anchorRole) {
        problems.push(message(problem, { tier: nodeLabel(node) }));
      }
    }
  }
  return problems;
}
