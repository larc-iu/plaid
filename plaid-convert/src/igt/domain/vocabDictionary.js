// The dictionary side of a vocabulary: the sense tree, references from one
// entry to another, and promoted examples. All of it is metadata on ordinary
// items, read here and nowhere else in core. Every vocabulary is a dictionary,
// so nothing here is conditional.
//
// Reserved keys (never fields, see RESERVED_ITEM_KEYS in vocabFields.js):
//   parent      the id of the entry this one is a sense of. An item with no
//               parent is an ENTRY: its form is the headword. Its senses are
//               numbered 1, 2, ..., theirs 1.1, 1.2. The entry has no sense
//               number of its own; whether its own gloss is a meaning people
//               link to, or the entry is only a container for its senses, is
//               the user's, not the app's.
//   senseOrder  an integer ordering an item among its siblings. Missing
//               orders sort after the numbered ones, in creation order.
//   homograph   an integer ordering an ENTRY among the entries spelled the
//               same. Same fallback.
//   examples    a list of example references, each {document, token}, chosen
//               from the concordance. A FLEx import and Bulk Add store
//               {text, translation} entries in the same list; those are
//               read-only text.
//
// A field of type `item` holds a reference (or, with `many`, a list of them)
// to another entry of the SAME vocabulary. References never cross vocabularies.
//
// plaid-agent's vocab mirror imports this module whole and compares every
// function it exports against the Python port, so an export with no importer
// in this tree is not spare.

import { ENTRY_ROLES, FIELD_SCOPES, FIELD_TYPES } from './vocabFields.js';
import { entryMorphType } from '../../ui/domain/morphemes.js';

export const PARENT_KEY = 'parent';
const SENSE_ORDER_KEY = 'senseOrder';
// The order of an entry among the entries that share its form. A FLEx
// import writes FLEx's homograph number here; reordering in the app
// rewrites it 1..n. Missing or zero sorts after the numbered ones.
const HOMOGRAPH_KEY = 'homograph';
export const EXAMPLES_KEY = 'examples';

/** The editorial status field a new vocabulary is seeded with, and its list. */
export const STATUS_FIELD = 'status';
export const STATUS_TAGSET = 'Status';

/**
 * The Status value of an entry a machine made and no person has looked at (a
 * job's draft). Labelled by its description in the tagset, "Machine draft".
 */
export const MACHINE_STATUS = 'machine';
// i18n-ignore: stored in the project
const MACHINE_VALUE = { value: MACHINE_STATUS, description: 'Machine draft' };

export const STATUS_VALUES = [MACHINE_STATUS, 'draft', 'reviewed', 'published'];
export const statusTagset = () => ({
  delimiters: '',
  mode: 'closed',
  // The order is the workflow, so the picker keeps it rather than sorting it
  // into draft, machine, published, reviewed. See `sortedValues`.
  ordered: true,
  values: STATUS_VALUES.map((value) =>
    value === MACHINE_STATUS ? { ...MACHINE_VALUE } : { value },
  ),
});

/**
 * The key under which a vocabulary keeps its editorial status: the first
 * field whose role is status, or null when none has it. Takes the raw
 * `igt.fields` map or a normalized field list. Every reader and writer of the
 * value asks this for the key, here and in plaid-dict.
 */
export const statusFieldKey = (fields) => {
  const list = Array.isArray(fields)
    ? fields
    : Object.entries(fields || {}).map(([name, cfg]) => ({ name, role: cfg?.role }));
  return (
    list.find((f) => typeof f?.name === 'string' && f.role === ENTRY_ROLES.STATUS)?.name ?? null
  );
};

/**
 * The Status value that marks an entry published, which plaid-dict shows.
 */
export const PUBLISHED_STATUS = 'published';

/**
 * The Status values that are reserved, like the built-in entry keys: a tagset
 * editor and a replace may not rename one or take it out of the list the
 * Status field is held to. Published is what plaid-dict shows, machine what a
 * job writes and the Entries screen filters on.
 */
export const RESERVED_STATUS_VALUES = [PUBLISHED_STATUS, MACHINE_STATUS];

/** What a refused rename or removal of a reserved value says. */
export const reservedStatusMessage = (value) =>
  `“${value}” is a reserved Status value and cannot be renamed or removed`;

/**
 * The name of the tagset a vocabulary's Status field is held to, or null.
 * Takes the raw `igt.fields` map or a normalized field list.
 */
export const statusTagsetName = (fields) => {
  const key = statusFieldKey(fields);
  if (!key) return null;
  const spec = Array.isArray(fields) ? fields.find((f) => f?.name === key) : fields?.[key];
  return typeof spec?.tagset === 'string' && spec.tagset ? spec.tagset : null;
};

const lists = (tagset, value) =>
  (tagset?.values || []).some((v) => (typeof v === 'string' ? v : v?.value) === value);

/**
 * The reserved value a change of a vocabulary's fields or tagsets takes from
 * its Status field, or null when it takes none. The field is held after the
 * change (`fieldsAfter`, a renamed tagset's repointed fields, and
 * `tagsetsAfter`) to a list without the value, and either that is another
 * tagset than the one it was held to (`fieldsBefore` and `tagsetsBefore`),
 * pointed at in the Fields table or by a plan, one the same change makes
 * included, or its own list listed it and lists it no longer, renamed or
 * edited. A rename is a change of name whose old tagset is gone after it. A
 * tagset deleted whole is not a rename, and a field pointed at none is held to
 * no list: every value still reads in both.
 */
export const dropsReservedStatus = ({ fieldsBefore, fieldsAfter, tagsetsBefore, tagsetsAfter }) => {
  const before = statusTagsetName(fieldsBefore);
  const after = statusTagsetName(fieldsAfter ?? fieldsBefore);
  const now = after ? tagsetsAfter?.[after] : null;
  if (!now) return null;
  const renamed = !!before && !!tagsetsBefore?.[before] && !tagsetsAfter?.[before];
  // Pointed at a list that is not its own list renamed: one already there,
  // or one the change makes.
  const elsewhere = after !== before && !renamed;
  return (
    RESERVED_STATUS_VALUES.find(
      (value) =>
        !lists(now, value) && (elsewhere || (!!before && lists(tagsetsBefore?.[before], value))),
    ) ?? null
  );
};

/**
 * A vocabulary's config with a Status field and its tagset, whole and ready
 * to write: what it was given, plus the field and the list wherever either is
 * missing. Both halves always come back, so a caller never asks which changed
 * (writing a null half once wiped a field inventory).
 *
 * Called where a vocabulary is CREATED, by the New vocabulary screen
 * (VocabularyDetail) and the project setup wizard (executeSetup). The backfill
 * that gives existing vocabularies the field (docs/backfills/
 * backfill_status_field.py, outside the repository) writes what this writes.
 * A field already holding the role is left as its owner arranged it, and the
 * tagset it is held to gains the machine value, first, when it lacks it (a
 * FLEx Status list keeps its own values). With no field holding the role, a
 * field keyed status (in any case) becomes the Status field: it keeps all it
 * stores and gains the role, and the tagset it is held to the values below
 * (a tagset named there that is not there is left so). Otherwise the field
 * `status` is added. A field with no tagset is held to the Status tagset, and
 * a Status tagset already there keeps its own values and gains the four the
 * field is written with, machine first and the rest after its own.
 */
export const statusFieldSeed = ({ fieldsConfig, tagsets }) => {
  if (statusFieldKey(fieldsConfig)) {
    const name = statusTagsetName(fieldsConfig);
    const held = name ? tagsets?.[name] : null;
    if (!held || lists(held, MACHINE_STATUS)) {
      return { fieldsConfig: fieldsConfig ?? {}, tagsets: tagsets ?? {} };
    }
    return {
      fieldsConfig,
      tagsets: {
        ...tagsets,
        [name]: { ...held, values: [{ ...MACHINE_VALUE }, ...(held.values || [])] },
      },
    };
  }
  const key =
    Object.keys(fieldsConfig || {}).find((k) => k.toLowerCase() === STATUS_FIELD) ?? STATUS_FIELD;
  const spec = fieldsConfig?.[key] ?? { inline: false };
  const name = typeof spec.tagset === 'string' && spec.tagset ? spec.tagset : STATUS_TAGSET;
  const existing = tagsets?.[name];
  const field = { ...spec, tagset: name, role: ENTRY_ROLES.STATUS };
  // A tagset the field names that is not there stays unnamed by any list.
  if (!existing && name !== STATUS_TAGSET) {
    return { fieldsConfig: { ...fieldsConfig, [key]: field }, tagsets: tagsets ?? {} };
  }
  const own = existing?.values || [];
  const list = existing
    ? {
        ...existing,
        // A Status tagset seeded before `ordered` existed gains it here, so an
        // older project's picker reads as the workflow too.
        ordered: existing.ordered ?? true,
        values: [
          ...(lists(existing, MACHINE_STATUS) ? [] : [{ ...MACHINE_VALUE }]),
          ...own,
          ...STATUS_VALUES.filter((v) => v !== MACHINE_STATUS && !lists(existing, v)).map(
            (value) => ({ value }),
          ),
        ],
      }
    : statusTagset();
  return {
    fieldsConfig: { ...(fieldsConfig || {}), [key]: field },
    tagsets: { ...(tagsets || {}), [name]: list },
  };
};

const isId = (v) => typeof v === 'string' && v.trim() !== '';

/** The fields that hold references to other entries. */
export const itemRefFields = (fields) => (fields || []).filter((f) => f.type === FIELD_TYPES.ITEM);

/**
 * The fields shown on an item: a headword-only field is offered on an entry
 * (a root), and on a sense only when the sense already holds a value in it,
 * so nothing an entry carries is ever out of sight or out of reach. Whether a
 * sense should carry such a value is the user's; the field's scope says where
 * the form OFFERS it, never what it hides.
 */
export const fieldsForItem = (fields, item) =>
  (fields || []).filter(
    (f) =>
      f.scope !== FIELD_SCOPES.ENTRY ||
      !parentOf(item) ||
      (item?.metadata?.[f.name] != null && item.metadata[f.name] !== ''),
  );

/** The id this item is a sense of, or null. */
export const parentOf = (item) => {
  const v = item?.metadata?.[PARENT_KEY];
  return isId(v) ? v : null;
};

/** The item's order among its siblings, or null when unnumbered. */
export const senseOrderOf = (item) => {
  const v = item?.metadata?.[SENSE_ORDER_KEY];
  return Number.isFinite(v) ? v : null;
};

/**
 * The ids a reference field holds on an item, always as a list: a single
 * field holds zero or one, a `many` field any number. Anything that is not an
 * id string is ignored.
 *
 * Reading is deliberately blind to the field's own `many`. A field changed
 * from one reference to many (or back) leaves every value in the shape the
 * old field wrote, and those are still the entries the user picked, so they
 * are read and then rewritten in the field's current shape by `withRefIds`.
 * Reading strictly is what once made that change erase every value it held.
 */
export const refIds = (item, field) => {
  const v = item?.metadata?.[field.name];
  if (Array.isArray(v)) return v.filter(isId);
  return isId(v) ? [v] : [];
};

/**
 * Write the ids back onto a metadata map, dropping the key when empty. A
 * single-reference field keeps the first id and drops the rest.
 */
export const withRefIds = (metadata, field, ids) => {
  const next = { ...(metadata || {}) };
  const clean = [...new Set((ids || []).filter(isId))];
  if (!clean.length) delete next[field.name];
  else next[field.name] = field.many ? clean : clean[0];
  return next;
};

const withParent = (metadata, parentId, order) => {
  const next = { ...(metadata || {}) };
  if (parentId) next[PARENT_KEY] = parentId;
  else delete next[PARENT_KEY];
  if (parentId && Number.isFinite(order)) next[SENSE_ORDER_KEY] = order;
  else if (!parentId) delete next[SENSE_ORDER_KEY];
  return next;
};

const isExampleRef = (e) => !!e && isId(e.document) && isId(e.token);

/** Promoted example references on an item, `{document, token}` only. */
export const exampleRefs = (item) => {
  const v = item?.metadata?.[EXAMPLES_KEY];
  return Array.isArray(v) ? v.filter(isExampleRef) : [];
};

/** The whole examples list, references and imported text alike, in order. */
export const allExamples = (item) => {
  const v = item?.metadata?.[EXAMPLES_KEY];
  return Array.isArray(v) ? v.filter((e) => isExampleRef(e) || typeof e?.text === 'string') : [];
};

/**
 * The example of `examples` whose text is `text`, compared trimmed and in
 * NFC, or undefined. A reference into a document has no text.
 */
export const exampleWithText = (examples, text) => {
  const norm = (s) => s.trim().normalize('NFC');
  return examples.find((e) => typeof e?.text === 'string' && norm(e.text) === norm(text));
};

/**
 * The key a promoted example is looked up by once its sentence has been read
 * out of the document it points into. Shared by the LIFT export and whatever
 * resolves the references for it.
 */
export const exampleKey = (document, token) => `${document}/${token}`;

/** The examples list with one reference added (a duplicate is ignored). */
export const withExampleAdded = (metadata, ref) => {
  const list = allExamples({ metadata });
  if (list.some((e) => e.document === ref.document && e.token === ref.token)) return metadata;
  return {
    ...(metadata || {}),
    [EXAMPLES_KEY]: [...list, { document: ref.document, token: ref.token }],
  };
};

/** The examples list with the example at `index` removed, key dropped when empty. */
export const withExampleRemoved = (metadata, index) => {
  const list = allExamples({ metadata }).filter((_, i) => i !== index);
  const next = { ...(metadata || {}) };
  if (list.length) next[EXAMPLES_KEY] = list;
  else delete next[EXAMPLES_KEY];
  return next;
};

// ---- the sense tree --------------------------------------------------------

/**
 * The tree over a vocabulary's items. `items` in creation order (as the
 * server returns them), which is what unnumbered siblings fall back to.
 *
 * A parent that is not in `items` counts as none: the item is a root. Nothing
 * clears such a reference on reading it. The entry form reads it as none
 * (validateVocabRefs), and its next save stores that.
 *
 * @returns {{
 *   byId: Map<string, object>,
 *   childrenOf: Map<string, object[]>,   // ordered siblings, every item has an entry
 *   parentOf: Map<string, string|null>,
 *   roots: object[],
 *   numberOf: Map<string, string>,       // "" for a root, "1", "1.2" below it
 *   depthOf: Map<string, number>,
 *   rootOf: Map<string, string>,         // the entry an item belongs to
 * }}
 */
export const buildSenseTree = (items) => {
  const list = items || [];
  const byId = new Map(list.map((it) => [it.id, it]));
  const position = new Map(list.map((it, i) => [it.id, i]));
  const parents = new Map();
  const childrenOf = new Map(list.map((it) => [it.id, []]));
  for (const it of list) {
    const p = parentOf(it);
    const ok = p && p !== it.id && byId.has(p);
    parents.set(it.id, ok ? p : null);
    if (ok) childrenOf.get(p).push(it);
  }
  // Cycles: a parent chain that never reaches a root. Every item on such a
  // chain is treated as a root.
  const rootOf = new Map();
  const depthOf = new Map();
  const resolve = (id) => {
    if (rootOf.has(id)) return rootOf.get(id);
    const chain = [];
    let cur = id;
    const seen = new Set();
    while (cur && !rootOf.has(cur)) {
      if (seen.has(cur)) {
        // cycle: cut every link on it
        for (const c of chain) {
          parents.set(c, null);
          rootOf.set(c, c);
          depthOf.set(c, 0);
        }
        return rootOf.get(id);
      }
      seen.add(cur);
      chain.push(cur);
      cur = parents.get(cur);
    }
    // The chain's root: what the resolved ancestor rolls up to, or, with no
    // resolved ancestor, the chain's own top. Every link on the chain shares
    // it (a sense listed before its headword resolves the two together).
    const base = cur ? rootOf.get(cur) : null;
    const baseDepth = cur ? depthOf.get(cur) : -1;
    const rootId = base ?? chain[chain.length - 1];
    for (let i = chain.length - 1; i >= 0; i--) {
      const c = chain[i];
      rootOf.set(c, rootId);
      depthOf.set(c, baseDepth + (chain.length - i));
    }
    return rootOf.get(id);
  };
  for (const it of list) resolve(it.id);
  // Rebuild the children lists after any cycle cuts, then order siblings.
  for (const l of childrenOf.values()) l.length = 0;
  for (const it of list) {
    const p = parents.get(it.id);
    if (p) childrenOf.get(p).push(it);
  }
  const byOrder = (a, b) => {
    const ao = senseOrderOf(a);
    const bo = senseOrderOf(b);
    if (ao != null && bo != null && ao !== bo) return ao - bo;
    if (ao != null && bo == null) return -1;
    if (ao == null && bo != null) return 1;
    return position.get(a.id) - position.get(b.id);
  };
  for (const l of childrenOf.values()) l.sort(byOrder);
  const roots = list.filter((it) => !parents.get(it.id));
  const numberOf = new Map();
  const number = (it, prefix) => {
    numberOf.set(it.id, prefix);
    childrenOf.get(it.id).forEach((c, i) => {
      number(c, prefix ? `${prefix}.${i + 1}` : String(i + 1));
    });
  };
  for (const r of roots) number(r, '');
  return { byId, childrenOf, parentOf: parents, roots, numberOf, depthOf, rootOf };
};

/**
 * Each headword's homograph number, its place among the headwords spelled the
 * same (1, 2, ...), for headwords that share their form only. What the app
 * shows as the first segment of an entry's number, and what an export that
 * writes the app's number writes (LIFT `order`, CLDF's Homograph). A stored
 * `homograph` only orders the group. `tree` may be passed to save building
 * it twice. `keyOf(headword)` is what makes two headwords homographs, the
 * form by default: flextext's `hn` passes the decorated form, since
 * FieldWorks matches a morph by its cf first and its number within that.
 *
 * @returns {Map<string, number>} headword id -> its homograph number
 */
export const buildHomographNumbers = (items, tree = buildSenseTree(items), keyOf = formKey) => {
  const out = new Map();
  for (const group of homographGroups(items, tree, keyOf).values()) {
    if (group.length > 1) group.forEach((r, i) => out.set(r.id, i + 1));
  }
  return out;
};

/**
 * One dotted number per item, the name it goes by everywhere. The first
 * segment is the HEADWORD's: its place among the
 * entries spelled the same ("a 1", "a 2"), or "1" when it is alone but has
 * senses. A sense carries its headword's segment and then its own path
 * ("a 1.2", "adidi 1.1", "adidi 1.2.1"). A lone headword with no senses has
 * no number at all. Values are strings, so the label draws them as text,
 * never as subscripts, and never as superscripts, which mark tone. `items`
 * in creation order, as the server returns them. `tree` may be passed to
 * save building it twice.
 *
 * @returns {Map<string, string>} item id -> its number, '' for a lone entry
 */
export const buildItemNumbers = (items, tree = buildSenseTree(items)) => {
  const segOf = new Map([...buildHomographNumbers(items, tree)].map(([id, n]) => [id, String(n)]));
  for (const group of homographGroups(items, tree).values()) {
    // A lone headword with senses is "1" too, so one segment always means a
    // headword and two always mean a sense: "adidi 1" over "adidi 1.1",
    // never a bare "adidi" beside an "adidi 1" that could be either.
    if (group.length === 1 && tree.childrenOf.get(group[0].id)?.length) {
      segOf.set(group[0].id, '1');
    }
  }
  const out = new Map();
  for (const it of items || []) {
    const seg = segOf.get(tree.rootOf.get(it.id)) ?? '';
    const path = tree.numberOf.get(it.id) ?? '';
    out.set(it.id, seg && path ? `${seg}.${path}` : seg || path);
  }
  return out;
};

/**
 * The name an entry goes by wherever it is written as text: its form and its
 * dotted number, "kwatha 1.2", or the bare form when it has no number. Every
 * reader of a reference field, the exports and the search box name the target
 * through this, so they cannot drift apart.
 *
 * @param {object|null} item the entry, or null for one that no longer exists ('')
 * @param {Map<string,string>|null} numbers buildItemNumbers over its vocabulary
 */
export const itemLabel = (item, numbers) => {
  if (!item) return '';
  const n = numbers?.get(item.id);
  return n ? `${item.form} ${n}` : (item.form ?? '');
};

/** An entry's stored homograph number, or null when unnumbered or zero. */
export const homographOf = (item) => {
  const v = Number(item?.metadata?.[HOMOGRAPH_KEY]);
  return Number.isFinite(v) && v > 0 ? v : null;
};

const formKey = (r) => r.form ?? '';

// form (or `keyOf`) -> the entries spelled that way, in homograph order then
// creation order. `tree` may be passed to save building it twice.
const homographGroups = (items, tree = buildSenseTree(items), keyOf = formKey) => {
  const position = new Map((items || []).map((it, i) => [it.id, i]));
  const byForm = new Map();
  for (const r of tree.roots) byForm.set(keyOf(r), [...(byForm.get(keyOf(r)) || []), r]);
  const byNumber = (a, b) => {
    const ha = homographOf(a);
    const hb = homographOf(b);
    if (ha != null && hb != null && ha !== hb) return ha - hb;
    if (ha != null && hb == null) return -1;
    if (ha == null && hb != null) return 1;
    return position.get(a.id) - position.get(b.id);
  };
  for (const g of byForm.values()) g.sort(byNumber);
  return byForm;
};

/**
 * The entries spelled like `id`'s entry, in their order: what the homograph
 * dialog lists. Empty when there is only one, since one needs no number.
 */
export const homographGroup = (items, id) => {
  const tree = buildSenseTree(items);
  const root = tree.byId.get(tree.rootOf.get(id));
  if (!root) return [];
  const group = homographGroups(items, tree).get(root.form ?? '') || [];
  return group.length > 1 ? group : [];
};

/**
 * Patches writing the homograph numbers 1..n onto `group` in the order of
 * `orderedIds`, for the entries whose number changes.
 */
export const planHomographOrder = (group, orderedIds) => {
  const byId = new Map(group.map((r) => [r.id, r]));
  const out = [];
  orderedIds.forEach((id, i) => {
    const r = byId.get(id);
    if (!r || homographOf(r) === i + 1) return;
    out.push({ id, metadata: { ...(r.metadata || {}), [HOMOGRAPH_KEY]: i + 1 } });
  });
  return out;
};

/** Every item under `id`, depth-first in sense order (not including it). */
export const descendantsOf = (tree, id) => {
  const out = [];
  const walk = (x) => {
    for (const c of tree.childrenOf.get(x) || []) {
      out.push(c);
      walk(c.id);
    }
  };
  walk(id);
  return out;
};

/**
 * The next free sense order under a parent: one past the largest numbered
 * sibling, or past the count when none is numbered.
 */
export const nextSenseOrder = (tree, parentId) => {
  const sibs = tree.childrenOf.get(parentId) || [];
  const max = Math.max(0, ...sibs.map((s) => senseOrderOf(s) ?? 0));
  return Math.max(max, sibs.length) + 1;
};

/**
 * The metadata keys that belong to an ENTRY alone: its place among the entries
 * spelled alike, the FLEx entry it came from, and every headword-only field.
 * `gloss`, `pos`, `definition`, the examples and the status stay with the sense.
 */
const ENTRY_LEVEL_KEYS = [HOMOGRAPH_KEY, 'flexEntry'];

/**
 * The keys a headword and each of its senses BOTH carry. A FLEx import writes
 * them on every sense, and the interlinear line, the auto-linker and the
 * exports read the morph type off the item a token is linked to, which is
 * the sense. See `morphTypeOf` for the item that has none of its own.
 */
const SHARED_KEYS = ['morphType', 'lexemeForm'];

/**
 * One entry's metadata split for raising a headword over it: what the new
 * headword takes, and what the entry keeps as it becomes a sense. The shared
 * keys go to both, the entry-level ones up, the rest stay. Without the split
 * the number and any headword-only field would sit on a sense, where the
 * entry form does not even show them.
 */
export const splitEntryLevel = (metadata, fields) => {
  const entryFields = new Set(
    (fields || []).filter((f) => f.scope === FIELD_SCOPES.ENTRY).map((f) => f.name),
  );
  const entry = {};
  const sense = {};
  for (const [key, value] of Object.entries(metadata || {})) {
    if (key === PARENT_KEY || key === SENSE_ORDER_KEY) continue; // placement, set by the caller
    if (SHARED_KEYS.includes(key)) {
      entry[key] = value;
      sense[key] = value;
    } else if (ENTRY_LEVEL_KEYS.includes(key) || entryFields.has(key)) {
      entry[key] = value;
    } else {
      sense[key] = value;
    }
  }
  return { entry, sense };
};

/**
 * The morph type an item is rendered and classified by: its own, else the
 * nearest ancestor's. A sense made by hand (Add sense, Set parent) carries
 * none of its own, and it is the same morph as its headword. Null when no
 * item on the chain has one.
 */
export const morphTypeOf = (tree, id) =>
  entryMorphType(
    id,
    (x) => tree.byId.get(x)?.metadata?.morphType,
    (x) => tree.parentOf.get(x),
  );

/**
 * Everything a screen or an export derives from one vocabulary's items, built
 * once: the sense tree, the dotted numbers, the id index, and the morph type
 * each item goes by. Every consumer that used to build the tree for the
 * numbers and again for the grouping asks this instead.
 */
export const lexiconView = (items) => {
  const tree = buildSenseTree(items);
  return {
    tree,
    byId: tree.byId,
    numbers: buildItemNumbers(items, tree),
    morphTypeOf: (id) => morphTypeOf(tree, id),
  };
};

// Metadata for `item` as an entry of its own, with the morph type it went by
// while a headword stood over it: a sense made by hand carries none, and
// neither do the morphemes linked to it.
const asRoot = (tree, item) => {
  const meta = withParent(item.metadata, null, null);
  const inherited = morphTypeOf(tree, item.id);
  return inherited && inherited !== meta.morphType ? { ...meta, morphType: inherited } : meta;
};

/**
 * Metadata for `item` made a sense of `parentId` (appended last), or its own
 * entry again, keeping its morph type, when `parentId` is null.
 */
export const withParentSet = (tree, item, parentId) =>
  parentId
    ? withParent(item.metadata, parentId, nextSenseOrder(tree, parentId))
    : asRoot(tree, item);

/**
 * Where a dragged item lands, as `[{id, metadata}]` patches:
 *   {kind: 'root'}            its own entry (parent and order cleared, type kept)
 *   {kind: 'into', id}        last sense of `id`
 *   {kind: 'before'|'after', id}  a sibling of `id`, just before or after it
 * A drop onto itself, or into its own subtree, moves nothing. Before or
 * after an ENTRY (a root) means into it, first or last: entries have no
 * order among themselves. Siblings are renumbered densely.
 */
export const planSenseDrop = (tree, id, target) => {
  if (!target || !tree.byId.has(id)) return [];
  const item = tree.byId.get(id);
  const inSubtree = new Set([id, ...descendantsOf(tree, id).map((d) => d.id)]);
  if (target.kind === 'root') {
    if (!tree.parentOf.get(id)) return [];
    return [{ id, metadata: asRoot(tree, item) }];
  }
  if (!tree.byId.has(target.id) || inSubtree.has(target.id)) return [];
  let parent;
  let sibs;
  let at;
  if (target.kind === 'into' || !tree.parentOf.get(target.id)) {
    parent = target.id;
    sibs = (tree.childrenOf.get(parent) || []).filter((s) => s.id !== id);
    at = target.kind === 'before' ? 0 : sibs.length;
  } else {
    parent = tree.parentOf.get(target.id);
    sibs = (tree.childrenOf.get(parent) || []).filter((s) => s.id !== id);
    at = sibs.findIndex((s) => s.id === target.id) + (target.kind === 'after' ? 1 : 0);
  }
  sibs.splice(at, 0, item);
  const moved = tree.parentOf.get(id) !== parent;
  const patches = renumbered(sibs, parent);
  // A sibling list that already stood in this order yields no patch for the
  // moved item, so make sure its new parent is written.
  if (moved && !patches.some((p) => p.id === id)) {
    patches.push({ id, metadata: withParent(item.metadata, parent, senseOrderOf(item)) });
  }
  return patches;
};

// Patches renumbering `sibs` 1..n under `p`, for those whose order changes.
const renumbered = (sibs, p) =>
  sibs
    .map((s, k) => ({ id: s.id, metadata: withParent(s.metadata, p, k + 1), was: senseOrderOf(s) }))
    .filter((x) => x.was !== x.metadata[SENSE_ORDER_KEY])
    .map(({ id: sid, metadata }) => ({ id: sid, metadata }));

/**
 * Lay out a (possibly filtered, sorted) list as a tree for display: an item
 * nests under its parent, and a hit whose ancestors are not in the list gets
 * them above it as CONTEXT rows (`context: true`), so a sense found by a
 * search still shows which entry it belongs to without the search having
 * to match the entry. Nothing that matched is hidden; nothing else is
 * listed except as context. Top-level items keep the list's order; nested
 * ones follow sense order.
 *
 * @returns {{item: object, depth: number, context?: boolean}[]}
 */
export const arrangeAsTree = (listed, tree) => {
  const shown = new Set(listed.map((it) => it.id));
  const placed = new Set();
  const out = [];
  const place = (it, depth, context = false) => {
    if (placed.has(it.id)) return;
    placed.add(it.id);
    out.push({ item: it, depth, ...(context ? { context: true } : {}) });
    for (const c of tree.childrenOf.get(it.id) || []) {
      // A child comes along when it matched, or when something under it did.
      if (shown.has(c.id) || descendantsOf(tree, c.id).some((d) => shown.has(d.id))) {
        place(c, depth + 1, !shown.has(c.id));
      }
    }
  };
  for (const it of listed) {
    if (placed.has(it.id)) continue;
    // Start from the top of its chain, so the hit sits under its context.
    const chain = [];
    let cur = it;
    while (cur) {
      chain.unshift(cur);
      const p = tree.parentOf.get(cur.id);
      cur = p ? tree.byId.get(p) : null;
    }
    place(chain[0], 0, !shown.has(chain[0].id));
  }
  return out;
};

/**
 * The items that refer to `id`, as `[{item, field}]`: `field` is a reference
 * field, or null when the item is a sense of it.
 */
export const referencesTo = (items, fields, id) => {
  const out = [];
  const refFields = itemRefFields(fields);
  for (const it of items || []) {
    if (it.id === id) continue;
    if (parentOf(it) === id) out.push({ item: it, field: null });
    for (const f of refFields) if (refIds(it, f).includes(id)) out.push({ item: it, field: f });
  }
  return out;
};

// ---- integrity ---------------------------------------------------------------

/**
 * Every reference that points nowhere, or in a circle, read as none:
 * `[{id, metadata}]`, each item's metadata as the entry form reads it, and one
 * finding per such item. An item whose parent is gone reads as an entry, and a
 * reference to a missing entry is left out of its field. Only items that read
 * otherwise than they are stored are returned, so an empty result means the
 * vocabulary is sound. Reading writes nothing: the form's next save of an item
 * stores what it read.
 */
export const validateVocabRefs = (items, fields) => {
  const list = items || [];
  const byId = new Map(list.map((it) => [it.id, it]));
  const refFields = itemRefFields(fields);
  const patches = [];
  const findings = [];
  // Parent chains that never reach a root.
  const onCycle = new Set();
  for (const it of list) {
    const seen = new Set();
    let cur = it.id;
    while (cur) {
      if (seen.has(cur)) {
        for (const c of seen) onCycle.add(c);
        break;
      }
      seen.add(cur);
      const p = parentOf(byId.get(cur));
      cur = p && byId.has(p) ? p : null;
    }
  }
  for (const it of list) {
    let meta = it.metadata || {};
    let changed = false;
    const why = [];
    const p = parentOf(it);
    if (p && (p === it.id || !byId.has(p))) {
      meta = withParent(meta, null, null);
      changed = true;
      why.push('its parent entry no longer exists');
    } else if (onCycle.has(it.id)) {
      meta = withParent(meta, null, null);
      changed = true;
      why.push('its parent chain looped back on itself');
    } else if (!p && meta[SENSE_ORDER_KEY] != null) {
      // A stray order on an entry: harmless, cleared quietly.
      meta = withParent(meta, null, null);
      changed = true;
    }
    for (const f of refFields) {
      const ids = refIds(it, f);
      const live = ids.filter((x) => x !== it.id && byId.has(x));
      const raw = meta[f.name];
      const rawOk = raw == null || (f.many ? Array.isArray(raw) && raw.every(isId) : isId(raw));
      if (live.length === ids.length && rawOk) continue;
      meta = withRefIds(meta, f, live);
      changed = true;
      // A value merely in the other shape is rewritten in this field's own,
      // which is nothing to report. A target that is gone is.
      if (live.length !== ids.length) {
        why.push(`${f.name} pointed at an entry that no longer exists`);
      }
    }
    if (!changed) continue;
    patches.push({ id: it.id, metadata: meta });
    if (why.length) findings.push({ id: it.id, form: it.form, reasons: why });
  }
  return { patches, findings };
};

/**
 * Patches for the items that refer to entries about to be deleted: their
 * senses become entries of their own, and references to them are dropped. A
 * freed sense with no morph type of its own went by its headword's, and keeps
 * it (ruling Q1: a delete does not strip a morph type).
 */
export const planDeleteRefs = (items, fields, deletedIds) => {
  const gone = new Set(deletedIds);
  const refFields = itemRefFields(fields);
  const tree = buildSenseTree(items);
  const patches = [];
  for (const it of items || []) {
    if (gone.has(it.id)) continue;
    let meta = it.metadata || {};
    let changed = false;
    const p = parentOf(it);
    if (p && gone.has(p)) {
      meta = withParent(meta, null, null);
      const inherited = morphTypeOf(tree, it.id);
      if (inherited && inherited !== meta.morphType) meta = { ...meta, morphType: inherited };
      changed = true;
    }
    for (const f of refFields) {
      const ids = refIds(it, f);
      const kept = ids.filter((x) => !gone.has(x));
      if (kept.length !== ids.length) {
        meta = withRefIds(meta, f, kept);
        changed = true;
      }
    }
    if (changed) patches.push({ id: it.id, metadata: meta });
  }
  return patches;
};

// The survivor's new parent in a merge: the parent of the topmost loser
// above it, when there is one. `undefined` leaves it where it is.
const survivorLift = (tree, survivorId, losers) => {
  const chain = [];
  const seen = new Set();
  let up = tree.parentOf.get(survivorId) ?? null;
  while (up && !seen.has(up)) {
    seen.add(up);
    chain.push(up);
    up = tree.parentOf.get(up) ?? null;
  }
  const top = chain.map((id) => losers.has(id)).lastIndexOf(true);
  return top >= 0 ? (tree.parentOf.get(chain[top]) ?? null) : undefined;
};

// A multi-word expression's types, which a merge never hands on: its links
// are on words, and the survivor's own morphemes must not go by one.
const PHRASE_TYPES = new Set(['phrase', 'discontiguous phrase']);

/**
 * The morph type a merge leaves its survivor (Luke 2026-11-01). A loser of a
 * phrase type counts as untyped here (PHRASE_TYPES). Each entry
 * goes by its own type, else its headword's (morphTypeOf), and the survivor
 * is read where the merge leaves it (lifted out from under a losing headword,
 * it no longer goes by that one). `take` is the type an untyped survivor takes
 * when every typed loser goes by the same one, so the morphemes the merge
 * moves keep it. `differs` says a typed loser goes by a type other than the
 * one the survivor ends with: the merge writes nothing for it, and the
 * losers' morphemes go by the survivor's type.
 */
export const mergeMorphType = (items, survivorId, loserIds) => {
  const losers = new Set(loserIds);
  losers.delete(survivorId);
  const tree = buildSenseTree(items);
  const lift = survivorLift(tree, survivorId, losers);
  const own = tree.byId.get(survivorId)?.metadata?.morphType;
  const above = lift === undefined ? (tree.parentOf.get(survivorId) ?? null) : lift;
  const survivor =
    typeof own === 'string' && own !== '' ? own : above ? morphTypeOf(tree, above) : null;
  const loserTypes = [
    ...new Set(
      (items || [])
        .filter((it) => losers.has(it.id))
        .map((it) => morphTypeOf(tree, it.id))
        .filter((t) => t != null && !PHRASE_TYPES.has(t)),
    ),
  ];
  const take = !survivor && loserTypes.length === 1 ? loserTypes[0] : null;
  const goesBy = survivor ?? take;
  return { take, differs: loserTypes.some((t) => t !== goesBy) };
};

/**
 * Patches for a merge: every reference to a losing entry now names the
 * survivor, the losers' senses become the survivor's (each loser's in its own
 * sense order, appended after the survivor's), a survivor that hangs
 * anywhere under a loser is lifted to where the topmost such loser stood, and
 * the losers' promoted examples are added to the survivor's, each once
 * (ruling Q2), then their text examples, less one whose text the survivor
 * already has (exampleWithText), and an untyped survivor takes the type its
 * losers go by (mergeMorphType). Losers themselves get no patch (they are deleted).
 *
 * The lift looks at the survivor's whole ancestor chain, not only its parent.
 * With a headword merged into a sense two levels down, the sense between them
 * is a loser's child and so becomes the survivor's; had the survivor kept
 * that sense as its parent, the two would have pointed at each other.
 */
export const planMergeRefs = (items, fields, survivorId, loserIds) => {
  const losers = new Set(loserIds);
  losers.delete(survivorId);
  const refFields = itemRefFields(fields);
  const tree = buildSenseTree(items);
  const survivorParent = survivorLift(tree, survivorId, losers);
  const { take } = mergeMorphType(items, survivorId, loserIds);
  // Each loser's senses, in sense order, take the orders after the survivor's.
  const orderOf = new Map();
  let order = nextSenseOrder(tree, survivorId);
  for (const it of items || []) {
    if (!losers.has(it.id)) continue;
    for (const c of tree.childrenOf.get(it.id) || []) {
      if (losers.has(c.id) || c.id === survivorId) continue;
      orderOf.set(c.id, order++);
    }
  }
  const merged = (items || []).filter((it) => losers.has(it.id));
  const carried = merged.flatMap(exampleRefs);
  const carriedTexts = merged.flatMap(allExamples).filter((e) => !isExampleRef(e));
  const patches = [];
  for (const it of items || []) {
    if (losers.has(it.id)) continue;
    let meta = it.metadata || {};
    let changed = false;
    if (it.id === survivorId) {
      if (survivorParent !== undefined) {
        meta = withParent(
          meta,
          survivorParent,
          survivorParent ? nextSenseOrder(tree, survivorParent) : null,
        );
        changed = true;
      }
      if (take) {
        meta = { ...meta, morphType: take };
        changed = true;
      }
      const have = new Set(exampleRefs(it).map((e) => exampleKey(e.document, e.token)));
      for (const ref of carried) {
        const key = exampleKey(ref.document, ref.token);
        if (have.has(key)) continue;
        have.add(key);
        meta = withExampleAdded(meta, ref);
        changed = true;
      }
      for (const example of carriedTexts) {
        const list = allExamples({ metadata: meta });
        if (exampleWithText(list, example.text)) continue;
        meta = { ...meta, [EXAMPLES_KEY]: [...list, example] };
        changed = true;
      }
    } else if (orderOf.has(it.id)) {
      meta = withParent(meta, survivorId, orderOf.get(it.id));
      changed = true;
    }
    for (const f of refFields) {
      const ids = refIds(it, f);
      if (!ids.some((x) => losers.has(x))) continue;
      const mapped = ids.map((x) => (losers.has(x) ? survivorId : x)).filter((x) => x !== it.id);
      meta = withRefIds(meta, f, mapped);
      changed = true;
    }
    if (changed) patches.push({ id: it.id, metadata: meta });
  }
  return patches;
};

/**
 * Ranked popover candidates regrouped under their headwords: each headword
 * appears once, at the place of its
 * best-ranked member, followed by the ranked members under it in tree
 * order. A headword none of whose own rank made the list is still shown
 * above its senses, marked `context`, so a sense is never listed adrift.
 * Anything not in `ranked` is left out. Rows carry the ranked item's own
 * annotations (rank fields, number) and a `depth`.
 *
 * @param {object[]} ranked items in rank order, annotated
 * @param {object[]} items the whole vocabulary, in creation order
 * @param {object} [tree] the sense tree over `items`, when the caller already
 *   holds one. This runs on every keystroke in the link popover's search, so
 *   the island passes its cached tree rather than paying for a rebuild per
 *   character on a lexicon of several thousand entries.
 * @returns {{item: object, depth: number, context?: boolean}[]}
 */
export const groupRankedByHeadword = (ranked, items, tree = buildSenseTree(items)) => {
  const byRankedId = new Map(ranked.map((it) => [it.id, it]));
  const done = new Set();
  const out = [];
  const walk = (id, depth) => {
    for (const c of tree.childrenOf.get(id) || []) {
      const hit = byRankedId.get(c.id);
      const below = descendantsOf(tree, c.id).some((d) => byRankedId.has(d.id));
      if (!hit && !below) continue;
      out.push({ item: hit ?? c, depth, ...(hit ? {} : { context: true }) });
      walk(c.id, depth + 1);
    }
  };
  for (const it of ranked) {
    const rootId = tree.rootOf.get(it.id) ?? it.id;
    if (done.has(rootId)) continue;
    done.add(rootId);
    const head = byRankedId.get(rootId);
    const root = tree.byId.get(rootId) ?? it;
    out.push({ item: head ?? root, depth: 0, ...(head ? {} : { context: true }) });
    walk(rootId, 1);
  }
  return out;
};
