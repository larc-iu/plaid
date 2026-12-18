// The ELAN import as a series of questions, one at a time, on top of the
// review session (session.js). The wizard screen of Plaid IGT holds one of
// these, and an assistant answers the same questions through the same
// function, so the two cannot disagree about what was asked or what an
// answer does.
//
//   let w = startWizard({ fields })
//   w = addFiles(w, parsed)
//   for (const q of questionsOf(w)) w = answer(w, q.id, q.value)
//   const s = wizardSession(w)            // what sessionBuild builds
//
// A question and its answer are plain JSON: ids, row keys, roles and field
// names, never text written for a person. The questions, in order:
//
//   same:<fold>             two tier names read alike and can be merged:
//                           'separate', or the name both are merged as
//   sentences:<layout>      which tier holds the sentences: a row key
//   words:<layout>/<row>    which tier under the sentence tier <row> is the
//                           words: a row key, or null to split at spaces
//   morphemes:<layout>/<row> which tier under the word tier <row> is the
//                           morphemes: a row key, or null
//   tier:<row key>          what any other tier becomes: {role, name}, and
//                           for a tier under the morphemes, {role, name,
//                           gloss: true}, the gloss the import's vocabulary
//                           is made from, or {role, name, pos: true}, its
//                           part of speech (each at most one tier a
//                           layout's morpheme tier, never preselected)
//
// Files are grouped by tier layout (compareSchemas' groups, largest first),
// and the sentences, words and morphemes are asked once per layout. <layout>
// is a short hash of the layout's tiers, so an answer stays with its layout
// when files come and go. A tier one layout shares with an earlier one is one
// row of the mapping table, so it is answered once: a layout whose sentences
// are such a row is not asked about them, a words or morphemes question whose
// tiers were all offered before is not asked again, and no row gets a second
// tier question. Each other top tier with text is a tier question whose
// choices are Sentences and Skip, Skip preselected, and when it is taken as sentences its own
// words and morphemes are asked next. A tier with no annotations, or a FLEx
// segment number tier, is never asked about and is not imported.
//
// Two more kinds of answer are given on the review only, where the whole
// mapping is one table: `row:<row key>` puts any role and name on a row over
// what the questions made of it, and `text:<row key>` says where a sentence
// tier's text comes from (TEXT_FROM). Answering a question again takes its
// rows back from the review.
//
// An answer is kept when a later choice makes it no longer fit (another
// sentence tier, say): the question then takes its preselected value, and
// the kept answer counts again once it fits. Back loses nothing.

import { adoptBatch, chooseNearMiss, emptySession, removeFile, TEXT_FROM } from './session.js';
import {
  isSegmentNumberTier,
  likeliestWords,
  likeliestMorphemes,
  NAMED_ROLES,
  namedFiles,
  nodeLabel,
  ROLES,
  SCOPE_OF_ROLE,
} from './schema.js';
import { defaultFieldName } from './buildDocuments.js';
import { message } from '../../../messages.js';

/** The kinds of question, the prefix of each question's id. */
export const QUESTION = Object.freeze({
  SAME: 'same',
  SENTENCES: 'sentences',
  WORDS: 'words',
  MORPHEMES: 'morphemes',
  TIER: 'tier',
});

/** The answer to a look-alike pair that keeps both tiers. */
export const SEPARATE = 'separate';

/** The step before the questions and the step after them. */
export const FILES_STEP = 'files';
export const REVIEW_STEP = 'review';

/**
 * The page of a layout's other tiers, `tiers:<layout>`: every tier question
 * of the layout on one step.
 */
export const TIERS_PAGE = 'tiers';

/**
 * The phases of the steps, in the order they come: every layout's
 * look-alike pairs, then sentences, words and morphemes, then each layout's
 * other tiers. The step strip names them, and it only ever moves forward on
 * Next.
 */
export const PHASES = Object.freeze([
  FILES_STEP,
  QUESTION.SAME,
  QUESTION.SENTENCES,
  QUESTION.WORDS,
  QUESTION.MORPHEMES,
  TIERS_PAGE,
  REVIEW_STEP,
]);

// How many example values a tier shows.
const EXAMPLES = 4;

const SPINE = [ROLES.UTTERANCE, ROLES.WORD, ROLES.MORPHEME];
const FIELD_ROLE_OF_SCOPE = Object.fromEntries(
  Object.entries(SCOPE_OF_ROLE).map(([role, scope]) => [scope, role]),
);
// The level a field hangs at, by the role of what it hangs from.
const SCOPE_OF_ANCHOR = {
  [ROLES.UTTERANCE]: 'Sentence',
  [ROLES.WORD]: 'Word',
  [ROLES.MORPHEME]: 'Morpheme',
};

/**
 * A wizard with no files.
 *
 * @param options.fields  the project's fields by scope, `{Sentence: [name],
 *   Word: [name], Morpheme: [name]}`, the choices a tier question offers.
 * @param options.newName  (row) => the name a new field for the tier is
 *   given, the tier's own (defaultFieldName) unless said.
 * @param options.schema  adoptBatch's options (skipEmptyTiers, namesFor).
 * @param options.glossField  the project's morpheme field tied to the
 *   entries' gloss, which a Gloss answer names, or null.
 * @param options.posField  the same for the entries' part of speech.
 */
export const startWizard = (options = {}) => ({
  session: emptySession(),
  answers: {},
  at: FILES_STEP,
  options,
});

/**
 * Add parsed files to the batch. A file of a name the batch has is read
 * again from the new copy. The answers stand for the rows that are still
 * there.
 */
export function addFiles(w, parsed) {
  const names = new Set(parsed.map((f) => f.fileName));
  const kept = (w.session.files ?? []).filter((f) => !names.has(f.fileName));
  let session = adoptBatch(w.session, [...kept, ...parsed], w.options.schema);
  // The look-alike answers given before, put back on the pairs the batch
  // still has. A pair under a merged pair can only be merged once its parents
  // are, so this goes round until nothing more is taken.
  const given = Object.entries(w.answers)
    .filter(([id]) => splitId(id)[0] === QUESTION.SAME)
    .map(([id, value]) => [splitId(id)[1], value]);
  for (let round = 0; round <= given.length; round += 1) {
    let changed = false;
    for (const [fold, value] of given) {
      if (session.nearMissChoices[fold] === value) continue;
      const g = session.nearMissGroups.find((x) => x.fold === fold && x.mergeable);
      if (!g || !(value === SEPARATE || g.names.includes(value))) continue;
      session = chooseNearMiss(session, fold, value, w.options.schema);
      changed = true;
    }
    if (!changed) break;
  }
  return withSession(w, session);
}

/** Drop one file from the batch. */
export const dropFile = (w, fileName) =>
  withSession(w, removeFile(w.session, fileName, w.options.schema));

// A new session, and the cursor on a step it still has.
function withSession(w, session) {
  const next = { ...w, session };
  const ids = stepsOf(next);
  return ids.includes(w.at) ? next : { ...next, at: FILES_STEP };
}

/** Each row of the mapping table by key. */
const rowsByKey = (s) => new Map((s.comparison?.nodes ?? []).map((n) => [n.key, n]));

// The examples of each row, by the table they were read from.
const examplesCache = new WeakMap();

/** Up to EXAMPLES different values a row's tiers hold, in file order. */
export function examplesOf(s, row) {
  let byRow = examplesCache.get(s.comparison);
  if (!byRow) examplesCache.set(s.comparison, (byRow = new Map()));
  if (!byRow.has(row.key)) byRow.set(row.key, readExamples(s, row, EXAMPLES));
  return byRow.get(row.key);
}

function readExamples(s, row, n) {
  const out = [];
  const refs = new Set(row.refs ?? []);
  for (const file of s.files ?? []) {
    for (const tier of file.tiers) {
      if (!refs.has(`${file.fileName}\u0000${tier.id}`)) continue;
      for (const a of tier.annotations) {
        const v = String(a.value ?? '').trim();
        if (v && !out.includes(v)) out.push(v);
        if (out.length >= n) return out;
      }
    }
  }
  return out;
}

// A tier as a question offers it: its key, name, count and examples. With
// `group`, as a candidate of that layout's step, the count is the layout's
// own, not the row's across layouts (a tier question covers the row).
// `several` where the tier has more than one value under one annotation of
// its parent (left out unless chosen).
const tierOf = (s, row, group) => {
  const node = group?.nodes.find((n) => group.rowOf.get(n.key) === row.key);
  return {
    row: row.key,
    tier: nodeLabel(row),
    count: node?.annotationCount ?? row.annotationCount,
    examples: [...examplesOf(s, row)],
    ...(row.manyPerParent ? { several: true } : {}),
  };
};

const isSubdivisionLike = (row) => row.stereotype && row.stereotype !== 'Symbolic_Association';

// A short name of a layout that stays the same while its tiers do (FNV-1a
// over compareSchemas' signature).
function layoutId(group) {
  let h = 0x811c9dc5;
  for (const ch of group.signature) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/**
 * Whether a question offers an answer: Skip, or the role of one of its
 * choices, with a name where the role takes one (a field may be given any),
 * and the gloss or the part of speech only where it is a choice.
 */
// The flags a morpheme field answer may carry, one of them at most.
const LEXICAL = ['gloss', 'pos'];

function offers(q, value) {
  if (!value || typeof value !== 'object') return false;
  if (value.role === ROLES.OFF) return true;
  if (value.gloss && value.pos) return false;
  for (const flag of LEXICAL) {
    if (value[flag] && !q.candidates.some((c) => c[flag] && c.role === value.role)) return false;
  }
  if (!q.candidates.some((c) => c.role === value.role)) return false;
  return !NAMED_ROLES.has(value.role) || typeof value.name === 'string';
}

/**
 * The sentence, word or morpheme row a row hangs from: its parent, or up a
 * chain of one-to-one tiers the first that is not one (as schema.js's
 * anchorOf, on the rows). Null for a top tier.
 */
function anchorOf(byKey, row) {
  let cur = row.parentKey ? byKey.get(row.parentKey) : null;
  let guard = 0;
  while (cur && cur.parentKey && cur.stereotype === 'Symbolic_Association' && guard++ < 50) {
    cur = byKey.get(cur.parentKey) ?? null;
  }
  return cur ?? null;
}

/**
 * Walk the questions in order with the answers given, and say what each
 * question is and what the mapping comes to. Pure: the heart of the module.
 * `upTo`, a question id, holds back every question after it: words and
 * morphemes as none, other tiers as not imported (the preview of a step).
 */
function replay(w, { upTo = null } = {}) {
  const s = w.session;
  const out = {
    questions: [],
    roles: {},
    names: { ...s.fieldNames },
    textFrom: {},
    gloss: new Set(),
    pos: new Set(),
    // The rows under a layout's morphemes, each with its layout's morpheme
    // row as "<layout>:<morpheme row>": the rows the gloss and the part of
    // speech may be.
    lexical: new Map(),
    problems: [],
  };
  if (!s.comparison) return out;
  const rows = s.comparison.nodes;
  const byKey = rowsByKey(s);
  const { answers } = w;
  const fields = w.options.fields ?? {};
  const newName = w.options.newName ?? defaultFieldName;
  const roles = out.roles;
  for (const row of rows) roles[row.key] = ROLES.OFF;
  let held = false;
  const ask = (q) => {
    out.questions.push(q);
    const value = held ? q.held : q.value;
    if (q.id === upTo) held = true;
    return value;
  };

  // The pairs of names that read alike: decided on the session itself, so
  // the rows below are already merged or not.
  for (const g of s.nearMissGroups.filter((x) => x.mergeable)) {
    const id = `${QUESTION.SAME}:${g.fold}`;
    const value = s.nearMissChoices[g.fold] ?? SEPARATE;
    ask({
      id,
      kind: QUESTION.SAME,
      phase: QUESTION.SAME,
      page: id,
      names: g.names,
      tiers: g.names.map((name) => {
        const row = rows.find((r) => nodeLabel(r) === name);
        return {
          tier: name,
          count: row?.annotationCount ?? 0,
          examples: row ? examplesOf(s, row) : [],
        };
      }),
      candidates: [SEPARATE, ...g.names],
      preselected: SEPARATE,
      value,
      held: value,
    });
  }

  const offered = { [QUESTION.WORDS]: new Set(), [QUESTION.MORPHEMES]: new Set() };
  const asked = new Set();
  // New field names answered so far, by scope, offered to later tiers.
  const made = { Sentence: [], Word: [], Morpheme: [] };
  // The tier each layout's morpheme tier has as its gloss and as its part
  // of speech, by "<layout>:<morpheme row>", and the name the first such
  // answer took (the project's field of it before that).
  const lexical = {
    gloss: { taken: new Map(), name: null, field: w.options.glossField ?? null },
    pos: { taken: new Map(), name: null, field: w.options.posField ?? null },
  };
  // The flags an answer at a slot carries: those it says, and where the
  // project has a field of the gloss or the part of speech, that one for
  // the field (the project's own field is how to say it, the one way).
  const flagsOf = (value, slot) =>
    slot && value.role === ROLES.MORPH_FIELD
      ? LEXICAL.filter(
          (f) => value[f] || (lexical[f].field != null && value.name === lexical[f].field),
        )
      : [];
  const groups = s.comparison.groups;
  // The likeliest words of layouts whose Words step another layout's was.
  const lost = [];
  // Each layout's rows and files, for what Review's answers leave unasked.
  const layouts = [];
  // The answers given to questions so far, by what the question looks like
  // (its kind, its tiers by name and its choices): a later layout's question
  // that looks the same starts at that answer.
  const carried = new Map();
  const carry = (sig, id, value) => {
    if (id in answers && !carried.has(sig)) carried.set(sig, value);
  };
  groups.forEach((group, gi) => {
    const mine = new Set(group.rowOf.values());
    const own = rows.filter((r) => mine.has(r.key));
    const files = group.files.map((f) => f.fileName);
    const layout = layoutId(group);
    layouts.push({ own, files });
    const base = { group: gi, groups: groups.length, files, layout };
    // The fields this layout's tiers are read into so far, by level: one
    // taken is never another tier's preselection (two tiers in one field
    // are a problem, sessionProblems).
    const taken = { Sentence: new Set(), Word: new Set(), Morpheme: new Set() };
    const has = (role) => own.find((r) => roles[r.key] === role) ?? null;

    // The sentences.
    const tops = own.filter(
      (r) =>
        r.filledCount > 0 && (!r.parentKey || s.comparison.suggested[r.key] === ROLES.UTTERANCE),
    );
    const topKeys = new Set(tops.map((r) => r.key));
    if (tops.length && !has(ROLES.UTTERANCE)) {
      const id = `${QUESTION.SENTENCES}:${layout}`;
      const preselected =
        tops.find((r) => s.comparison.suggested[r.key] === ROLES.UTTERANCE)?.key ?? tops[0].key;
      const given = answers[id];
      const value = tops.some((r) => r.key === given) ? given : preselected;
      const picked = ask({
        ...base,
        id,
        kind: QUESTION.SENTENCES,
        phase: QUESTION.SENTENCES,
        page: id,
        candidates: tops.map((r) => tierOf(s, r, group)),
        preselected,
        value,
        held: preselected,
      });
      roles[picked] = ROLES.UTTERANCE;
    }

    // The words under a tier, or the morphemes under a word tier. The words
    // are preselected by likeliestWords, None when it finds none. The morphemes
    // are preselected as the suggestion has it, and when the suggestion did
    // not take the word tier for words, the first tier that divides it.
    const spineStep = (kind, above, role, spawned) => {
      if (!above) return null;
      // A row this layout shares with an earlier one that took it already:
      // not asked again, and what is under it is asked here.
      const taken = own.find((r) => r.parentKey === above.key && roles[r.key] === role);
      if (taken) return taken;
      const under = own.filter(
        (r) =>
          r.parentKey === above.key &&
          r.annotationCount > 0 &&
          isSubdivisionLike(r) &&
          roles[r.key] === ROLES.OFF,
      );
      if (!under.length || under.every((r) => offered[kind].has(r.key))) return null;
      for (const r of under) offered[kind].add(r.key);
      const id = `${kind}:${layout}/${above.key}`;
      const suggestedHere = s.roles[above.key] === roles[above.key];
      // A tier as its name and type: two tiers of one name differ by type.
      const named = (r) => `${nodeLabel(r)}\u0001${r.stereotype ?? ''}`;
      const names = under.map(named);
      const sig =
        new Set(names).size === names.length
          ? [kind, nodeLabel(above), ...names].join('\u0000')
          : null;
      const preselected = carried.has(sig)
        ? (under.find((r) => named(r) === carried.get(sig))?.key ?? null)
        : kind === QUESTION.WORDS
          ? (likeliestWords(under)?.key ?? null)
          : (under.find((r) => s.roles[r.key] === role)?.key ??
            (suggestedHere ? null : (likeliestMorphemes(under, own)?.key ?? null)));
      const given = answers[id];
      const value = given === null || under.some((r) => r.key === given) ? given : preselected;
      if (sig) carry(sig, id, value ? named(byKey.get(value)) : null);
      const picked = ask({
        ...base,
        id,
        kind,
        // Asked for a second sentence tier the Other tiers page took: shown
        // after that page, among the other tiers.
        phase: spawned ? TIERS_PAGE : kind,
        page: id,
        under: above.key,
        candidates: under.map((r) => tierOf(s, r, group)),
        preselected,
        value,
        held: null,
      });
      if (picked) roles[picked] = role;
      return picked ? byKey.get(picked) : null;
    };
    const spineUnder = (sentence, spawned = false) => {
      const words = spineStep(QUESTION.WORDS, sentence, ROLES.WORD, spawned);
      spineStep(QUESTION.MORPHEMES, words, ROLES.MORPHEME, spawned);
      // Words this layout was not asked about, since an earlier layout's
      // step offered its tiers, and that came to no words here: the tier
      // that would be its words is a problem, never words lost unsaid.
      if (words || !sentence) return;
      const id = `${QUESTION.WORDS}:${layout}/${sentence.key}`;
      if (out.questions.some((q) => q.id === id)) return;
      const likely = likeliestWords(
        own.filter(
          (r) => r.parentKey === sentence.key && r.annotationCount > 0 && isSubdivisionLike(r),
        ),
      );
      if (likely) lost.push({ row: likely.key, files });
    };
    spineUnder(has(ROLES.UTTERANCE));

    // Every other tier with something in it, once.
    for (const row of own) {
      if (SPINE.includes(roles[row.key]) || !row.annotationCount || asked.has(row.key)) continue;
      if (isSegmentNumberTier(row)) continue;
      const id = `${QUESTION.TIER}:${row.key}`;
      const given = answers[id];
      // Another top tier with text: the sentences of its own, or nothing,
      // Skip unless a person says so, so a corrected Sentences answer never
      // imports two tiers as sentences by default. Two such tiers are never
      // taken for one speaker's.
      if (topKeys.has(row.key)) {
        asked.add(row.key);
        const preselected = { role: ROLES.OFF };
        const q = {
          ...base,
          id,
          kind: QUESTION.TIER,
          phase: TIERS_PAGE,
          page: `${TIERS_PAGE}:${layout}`,
          ...tierOf(s, row),
          level: null,
          candidates: [{ role: ROLES.UTTERANCE }, { role: ROLES.OFF }],
          preselected,
        };
        const picked = ask({
          ...q,
          value: given && offers(q, given) ? given : preselected,
          held: { role: ROLES.OFF },
        });
        roles[row.key] = picked.role;
        if (picked.role === ROLES.UTTERANCE) spineUnder(row, true);
        continue;
      }
      const anchor = anchorOf(byKey, row);
      const scope = SCOPE_OF_ANCHOR[roles[anchor?.key]] ?? null;
      const suggested = s.roles[row.key];
      const rare = rareRole(byKey, roles, row, suggested);
      if (!scope && !rare) continue;
      asked.add(row.key);
      const role = FIELD_ROLE_OF_SCOPE[scope];
      const existing = scope ? (fields[scope] ?? []) : [];
      const earlier = scope ? made[scope].filter((n) => !existing.includes(n)) : [];
      const suggestedName = s.fieldNames[row.key];
      // Skip only where the suggestion left the tier out under the same
      // sentences, words or morphemes. Under a tier the suggestion took for
      // something else (a word tier it read as time alignment, say), it had
      // no level to put the tier at, and the tier is a field here.
      const sameAnchor = anchor && s.roles[anchor.key] === roles[anchor.key];
      let preselected = rare
        ? rare === ROLES.ORTHOGRAPHY
          ? { role: rare, name: suggestedName }
          : { role: rare }
        : (suggested === ROLES.OFF && sameAnchor) || row.manyPerParent
          ? { role: ROLES.OFF }
          : { role, name: suggestedName };
      // The new field: named as suggested when the suggestion is no field
      // the project has, else as the tier.
      const freshName =
        preselected.role === role &&
        !existing.includes(suggestedName) &&
        !earlier.includes(suggestedName)
          ? suggestedName
          : newName(row);
      // The gloss and the part of speech, under a morpheme tier whose
      // layout has no other: the project's own field of it where it has one,
      // else a new field.
      const slot = scope === 'Morpheme' ? `${gi}:${anchor.key}` : null;
      if (slot && !out.lexical.has(row.key)) out.lexical.set(row.key, slot);
      const free = (f) => (lexical[f].taken.get(slot) ?? row.key) === row.key;
      // Never under the name of the project's own gloss or part-of-speech
      // field: that field is already the other.
      const own = new Set(LEXICAL.map((f) => lexical[f].field).filter((n) => n != null));
      const flagged = slot
        ? LEXICAL.filter((f) => free(f))
            .map((f) => ({
              role,
              name: lexical[f].field ?? lexical[f].name ?? freshName,
              [f]: true,
            }))
            .filter(
              (c) => !own.has(c.name) || LEXICAL.some((f) => c[f] && lexical[f].field === c.name),
            )
            // Nor under the name the other already fills.
            // name-ok: a field's name against the field the other fills, in one import
            .filter((c) => !LEXICAL.some((f) => !c[f] && lexical[f].name === c.name))
        : [];
      // A field the gloss or the part of speech fills is offered as that
      // alone, so no two choices read alike and do different things. A tier
      // placed on it is preselected as a new field.
      const fills = new Set(flagged.map((c) => c.name));
      // The project's own gloss or part-of-speech field is never a plain
      // field: a tier in it is that.
      const plain = (name) => !fills.has(name) && !own.has(name);
      if (preselected.role === role && !plain(preselected.name)) {
        // Placed on the project's own field by the import: that field, as
        // it was before. Placed on a field a new gloss would fill: the new
        // field.
        // name-ok: within one project, the field placed on against its own field
        const mine = slot && flagged.find((c) => c.name === preselected.name && own.has(c.name));
        preselected = mine ?? { role, name: freshName };
      }
      const candidates = [
        ...existing.filter(plain).map((name) => ({ role, name })),
        ...earlier.filter(plain).map((name) => ({ role, name })),
        ...(scope ? [{ role, name: freshName, new: true }] : []),
        ...flagged,
        ...(rare ? [preselected] : []),
        { role: ROLES.OFF },
      ];
      // An earlier answer to a tier of this name with these choices, the
      // gloss and the part of speech aside: they are never preselected.
      const sig = [QUESTION.TIER, nodeLabel(row), scope, JSON.stringify(candidates)].join('\u0000');
      const before = carried.get(sig);
      if (before && offers({ candidates }, before)) preselected = before;
      if (scope && preselected.role === role && taken[scope].has(preselected.name)) {
        preselected = { role, name: freshName };
      }
      const q = {
        ...base,
        id,
        kind: QUESTION.TIER,
        phase: TIERS_PAGE,
        page: `${TIERS_PAGE}:${layout}`,
        ...tierOf(s, row),
        level: scope,
        candidates,
        preselected,
      };
      const picked = ask({
        ...q,
        value: given && offers(q, given) ? given : preselected,
        held: { role: ROLES.OFF },
      });
      if (given && offers(q, given) && !LEXICAL.some((f) => given[f])) carry(sig, id, given);
      roles[row.key] = picked.role;
      if (scope && picked.role === role && picked.name != null) taken[scope].add(picked.name);
      if (picked.name != null) {
        out.names[row.key] = picked.name;
        if (scope && picked.role === role && !made[scope].includes(picked.name)) {
          made[scope].push(picked.name);
        }
      }
      for (const f of flagsOf(picked, slot)) {
        if (!free(f)) continue;
        out[f].add(row.key);
        lexical[f].taken.set(slot, row.key);
        lexical[f].name ??= picked.name;
      }
    }
  });

  // The review's own answers, over all of that.
  if (!held) {
    for (const [id, value] of Object.entries(answers)) {
      const [kind, key] = splitId(id);
      if (!byKey.has(key)) continue;
      if (kind === 'row') {
        roles[key] = value.role;
        if (value.name != null) out.names[key] = value.name;
        // The gloss or the part of speech, on a row under a layout's
        // morphemes only, taken off the other rows of that layout.
        const slot = out.lexical.get(key);
        const flags = flagsOf(value, slot);
        for (const f of LEXICAL) {
          out[f].delete(key);
          if (!flags.includes(f)) continue;
          for (const k of out[f]) if (out.lexical.get(k) === slot) out[f].delete(k);
          out[f].add(key);
        }
      } else if (kind === 'text') out.textFrom[key] = value;
    }
    // A layout with words but no morphemes, where a tier dividing its words
    // was never in a Morphemes step (Review made the words) and Review has
    // not answered it either: a problem, never morphemes lost unsaid.
    for (const { own, files } of layouts) {
      const words = own.find((r) => roles[r.key] === ROLES.WORD);
      if (!words || own.some((r) => roles[r.key] === ROLES.MORPHEME)) continue;
      const unasked = own.find(
        (r) =>
          r.parentKey === words.key &&
          r.annotationCount > 0 &&
          isSubdivisionLike(r) &&
          roles[r.key] === ROLES.OFF &&
          !offered[QUESTION.MORPHEMES].has(r.key) &&
          !(`row:${r.key}` in answers),
      );
      if (!unasked) continue;
      out.problems.push(
        message(
          '“{tier}” may hold the morphemes of {files}, and no step asked about it. Set it on Review.',
          {
            tier: nodeLabel(unasked),
            files: namedFiles(files),
          },
        ),
      );
    }
    for (const { row, files } of lost) {
      if (roles[row] === ROLES.WORD) continue;
      out.problems.push(
        message(
          '“{tier}” holds the words of {files}, but is answered as something else for other files.',
          {
            tier: nodeLabel(byKey.get(row)),
            files: namedFiles(files),
          },
        ),
      );
    }
  }
  return out;
}

/**
 * The rarer role a tier is preselected for, where its place in the tree
 * makes it certain and the suggestion gave it: finer time alignment under the
 * sentences, an orthography under the words, a morpheme type under the
 * morphemes. Null otherwise.
 */
function rareRole(byKey, roles, row, suggested) {
  const parentRole = roles[row.parentKey];
  if (suggested === ROLES.ALIGNMENT && parentRole === ROLES.UTTERANCE) return suggested;
  if (suggested === ROLES.MORPH_TYPE && parentRole === ROLES.MORPHEME) return suggested;
  if (suggested === ROLES.ORTHOGRAPHY && roles[anchorOf(byKey, row)?.key] === ROLES.WORD) {
    return suggested;
  }
  return null;
}

const splitId = (id) => {
  const at = id.indexOf(':');
  return [id.slice(0, at), id.slice(at + 1)];
};

/**
 * The open questions of the batch, in order, each with its `candidates`,
 * its `preselected` answer and its `value` (the answer given if it still
 * fits, else the preselected one). Every question has `id` and `kind`. The
 * sentences, words and morphemes questions and the tier questions also
 * have `group`, `groups`, `files` and `layout` (the layout they are asked
 * for, its files, and its short name, which stays while its tiers do). Their candidates, and a tier question itself, carry the tier:
 * `row`, `tier` (its name in the files), `count` and `examples`. A tier
 * question has `level` ('Sentence', 'Word', 'Morpheme' or null), and its
 * candidates are `{role, name}`, `new: true` on the one a person may rename,
 * `gloss: true` on the gloss, `pos: true` on the part of speech.
 */
export const questionsOf = (w) => replay(w).questions;

/**
 * The pages between the files and the review, in the order they are shown:
 * each a step, `{id, phase, questions, group, groups, files, layout}`. A
 * look-alike pair, a sentences, words or morphemes question is a page of its
 * own, its id the question's. A layout's tier questions are one page,
 * `tiers:<layout>`. The pages come by phase (PHASES), so the step strip only
 * ever moves forward: every layout's sentences, then words, then morphemes,
 * then each layout's other tiers, the words and morphemes of a second
 * sentence tier taken there right after its layout's page. Within a phase,
 * in the order the questions are asked, which is the order they decide in.
 */
export function pagesOf(w) {
  const questions = questionsOf(w);
  const pages = new Map();
  questions.forEach((q, i) => {
    if (!pages.has(q.page)) {
      pages.set(q.page, {
        id: q.page,
        phase: q.phase,
        questions: [],
        group: q.group ?? null,
        groups: q.groups ?? 1,
        files: q.files ?? [],
        layout: q.layout ?? null,
        first: i,
        own: q.page.startsWith(`${TIERS_PAGE}:`) ? 0 : 1,
      });
    }
    pages.get(q.page).questions.push(q);
  });
  const rank = (p) => [
    PHASES.indexOf(p.phase),
    p.phase === TIERS_PAGE ? (p.group ?? 0) : 0,
    p.phase === TIERS_PAGE ? p.own : 0,
    p.first,
  ];
  const before = (a, b) => {
    const [x, y] = [rank(a), rank(b)];
    for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
    return 0;
  };
  return [...pages.values()].sort(before).map(({ first: _, own: __, ...page }) => page);
}

/** The page a step or question id is on, or null (the files, the review). */
export const pageOf = (w, id) =>
  pagesOf(w).find((p) => p.id === id || p.questions.some((q) => q.id === id)) ?? null;

/** The phase of a step or question id (PHASES), null for none the batch has. */
export function phaseOf(w, id) {
  if (id === FILES_STEP || id === REVIEW_STEP) return id;
  return pageOf(w, id)?.phase ?? null;
}

/**
 * The question the wizard is at, or null on the files, the review or a
 * layout's other tiers (pageOf has those).
 */
export const currentQuestion = (w) =>
  w.at.startsWith(`${TIERS_PAGE}:`) ? null : (questionsOf(w).find((q) => q.id === w.at) ?? null);

/** Every step in order: the files, each page's id, the review. */
export const stepsOf = (w) => [FILES_STEP, ...pagesOf(w).map((p) => p.id), REVIEW_STEP];

/**
 * Answer a question, and move on from it when it is the one the wizard is
 * at (unless `stay`). `id` is a question's id, or a review answer
 * (`row:<key>` with `{role, name}`, `text:<key>` with a TEXT_FROM value).
 * Answering a sentences, words or morphemes question takes the review's
 * answer off each of its tiers, and a tier question its own tier's.
 * Throws for a question the batch does not have or an answer it does not
 * offer.
 */
export function answer(w, id, value, { stay = false } = {}) {
  const [kind, key] = splitId(id);
  let next;
  if (kind === 'row' || kind === 'text') {
    if (!rowsByKey(w.session).has(key)) throw new Error(`No tier ${key}`);
    if (kind === 'text' && !Object.values(TEXT_FROM).includes(value)) {
      throw new Error(`Not a text source: ${value}`);
    }
    if (kind === 'row' && !Object.values(ROLES).includes(value?.role)) {
      throw new Error(`Not a role: ${value?.role}`);
    }
    if (kind === 'row' && (value.gloss || value.pos) && value.role !== ROLES.MORPH_FIELD) {
      throw new Error(`Not a morpheme field: ${value.role}`);
    }
    if (kind === 'row' && value.gloss && value.pos)
      throw new Error('Both gloss and part of speech');
    // Last of the answers, so the review's latest answer decides.
    const { [id]: _, ...rest } = w.answers;
    next = { ...w, answers: { ...rest, [id]: value } };
  } else {
    const q = questionsOf(w).find((x) => x.id === id);
    if (!q) throw new Error(`No question ${id}`);
    if (kind === QUESTION.SAME) {
      if (!q.candidates.includes(value)) throw new Error(`Not a choice: ${value}`);
      const fold = id.slice(QUESTION.SAME.length + 1);
      next = {
        ...w,
        session: chooseNearMiss(w.session, fold, value, w.options.schema),
        answers: { ...w.answers, [id]: value },
      };
    } else {
      if (kind === QUESTION.TIER) {
        if (!offers(q, value)) throw new Error(`Not a choice: ${JSON.stringify(value)}`);
      } else if (
        !(value === null && kind !== QUESTION.SENTENCES) &&
        !q.candidates.some((c) => c.row === value)
      ) {
        throw new Error(`Not a choice: ${value}`);
      }
      const answers = { ...w.answers, [id]: value };
      const freed = kind === QUESTION.TIER ? [q.row] : q.candidates.map((c) => c.row);
      // A new sentences, words or morphemes tier, or another top tier taken
      // or let go, changes what every tier of the layout can be: the review's
      // answers on them go with it.
      const reshapes =
        (kind !== QUESTION.TIER || q.level == null) &&
        JSON.stringify(value) !== JSON.stringify(q.value);
      if (reshapes) freed.push(...w.session.comparison.groups[q.group].rowOf.values());
      for (const row of freed) delete answers[`row:${row}`];
      next = { ...w, answers };
    }
  }
  return w.at === id && !stay ? moveBy(next, id, 1) : next;
}

/**
 * Put `value` (`{role, name}`, `gloss` or `pos` on a morpheme field) on a
 * row from the Other tiers page: as its tier question's answer where the
 * question offers it, so the page, the assistant and the question read one
 * answer, else as the review's answer on the row (a role no tier question
 * offers there).
 */
export function answerRow(w, key, value) {
  const q = questionsOf(w).find((x) => x.kind === QUESTION.TIER && x.row === key);
  return q && offers(q, value)
    ? answer(w, q.id, value, { stay: true })
    : answer(w, `row:${key}`, value);
}

/**
 * The gloss or the part of speech (`flag`) of a layout's other tiers, as a
 * question of its own on that page: `{rows, value}`, `rows` the tiers under
 * the layout's morphemes that may be it (each `{row, tier}`), `value` the one
 * that is, null for None chosen, undefined while neither is. Null where the
 * page has no such tier. Asked also where the project has a field of it:
 * the answer puts the tier in that field. Never preselected: a tier is the
 * rows' own answers, read, and None is chosen only by choosing it.
 */
export function lexicalChoice(w, pageId, flag) {
  const page = pagesOf(w).find((p) => p.id === pageId);
  const rows = (page?.questions ?? [])
    .filter((q) => q.kind === QUESTION.TIER && q.level === 'Morpheme')
    .map((q) => ({ row: q.row, tier: q.tier }));
  if (!rows.length) return null;
  const s = wizardSession(w);
  const row = rows.find((r) => s[flag].includes(r.row))?.row;
  return { rows, value: row ?? (lexicalId(pageId, flag) in w.answers ? null : undefined) };
}

// The answer that says None to lexicalChoice. Its kind is no question's and no
// row's, so nothing else reads it.
const lexicalId = (pageId, flag) => `lexical:${pageId}/${flag}`;

/**
 * Answer lexicalChoice: `row` becomes the gloss or the part of speech (the
 * project's own field of it where it has one, else a morpheme field under
 * its name, or its new field's when it was not one), and every other row of
 * the page that was is a plain field again, a new one where it was in the
 * project's field. Null for none of them.
 */
export function chooseLexical(w, pageId, flag, row) {
  const choice = lexicalChoice(w, pageId, flag);
  if (!choice) throw new Error(`No ${flag} question on ${pageId}`);
  if (row != null && !choice.rows.some((r) => r.row === row))
    throw new Error(`Not a choice: ${row}`);
  const field = w.options[flag === 'gloss' ? 'glossField' : 'posField'] ?? null;
  // A row's own new field, as its question names it.
  const freshOf = (key) =>
    questionsOf(w)
      .find((x) => x.kind === QUESTION.TIER && x.row === key)
      ?.candidates.find((c) => c.new)?.name;
  let next = w;
  for (const r of choice.rows) {
    const s = wizardSession(next);
    if (r.row === row || !s[flag].includes(r.row)) continue;
    const name =
      field != null && s.fieldNames[r.row] === field
        ? (freshOf(r.row) ?? r.tier)
        : s.fieldNames[r.row];
    next = answerRow(next, r.row, { role: ROLES.MORPH_FIELD, name });
  }
  const { [lexicalId(pageId, flag)]: _, ...answers } = next.answers;
  if (row == null) return { ...next, answers: { ...answers, [lexicalId(pageId, flag)]: true } };
  next = { ...next, answers };
  const s = wizardSession(next);
  const q = questionsOf(next).find((x) => x.kind === QUESTION.TIER && x.row === row);
  const fresh = q?.candidates.find((c) => c[flag])?.name ?? q?.candidates.find((c) => c.new)?.name;
  const name =
    field ??
    (s.roles[row] === ROLES.MORPH_FIELD && s.fieldNames[row] ? s.fieldNames[row] : (fresh ?? ''));
  return answerRow(next, row, { role: ROLES.MORPH_FIELD, name, [flag]: true });
}

// The step `by` steps from `from` in the steps as they stand. Going on, a
// look-alike pair not yet answered that now comes before that step is shown
// first: an earlier merge can make one mergeable.
function moveBy(w, from, by) {
  const steps = stepsOf(w);
  const at = steps.indexOf(pageOf(w, from)?.id ?? from);
  if (at < 0) return { ...w, at: steps[0] };
  const to = Math.max(0, Math.min(steps.length - 1, at + by));
  // On from a look-alike pair, one an earlier merge made mergeable comes
  // next, wherever it is among the pairs: they are one phase, so the strip
  // does not move back. From any later step, the review names it.
  if (by > 0 && phaseOf(w, from) === QUESTION.SAME) {
    const pending = undecided(w).find((q) => q.id !== from);
    if (pending) return { ...w, at: pending.id };
  }
  return { ...w, at: steps[to] };
}

const undecided = (w) =>
  questionsOf(w).filter((q) => q.kind === QUESTION.SAME && !(q.id in w.answers));

/**
 * The look-alike pairs no answer has decided yet, each by its names. The
 * import waits for them.
 */
export const undecidedPairs = (w) => undecided(w).map((q) => q.names);

// The rows a question's answer is about, whose review answers it would take.
const rowsOf = (q) =>
  q.kind === QUESTION.TIER
    ? [q.row]
    : q.kind === QUESTION.SAME
      ? []
      : q.candidates.map((c) => c.row);

/**
 * The next step. A question not answered yet is answered with its value as
 * it stands (the preselected one), then the wizard goes on. One answered
 * before, or with a review answer on one of its tiers, is left as it is, so
 * Back and Next lose nothing.
 */
export function next(w) {
  const kept = (v, q) => q.id in v.answers || rowsOf(q).some((row) => `row:${row}` in v.answers);
  if (w.at.startsWith(`${TIERS_PAGE}:`)) {
    // Each tier of the page as it stands, in order: an answer can change
    // the tiers after it.
    let v = w;
    for (let guard = 0; guard < 500; guard += 1) {
      const open = pagesOf(v)
        .find((p) => p.id === w.at)
        ?.questions.find((q) => !kept(v, q));
      if (!open) break;
      v = answer(v, open.id, open.value, { stay: true });
    }
    return moveBy(v, w.at, 1);
  }
  const q = currentQuestion(w);
  if (!q) return moveBy(w, w.at, 1);
  return kept(w, q) ? moveBy(w, q.id, 1) : answer(w, q.id, q.value);
}

/** The step before, every answer kept. */
export const back = (w) => moveBy(w, w.at, -1);

/**
 * Go to a step by its id (FILES_STEP, REVIEW_STEP or a page's id), or to the
 * page a question is on. Unchanged for an id the batch does not have.
 */
export function goTo(w, id) {
  if (id === FILES_STEP || id === REVIEW_STEP) return { ...w, at: id };
  const page = id == null ? null : pageOf(w, id);
  return page ? { ...w, at: page.id } : w;
}

/**
 * The fields of a session (wizardSession's) answered as the gloss, by name,
 * each once: what the import's vocabulary is made from.
 */
export const glossFields = (s) => [
  ...new Set((s.gloss ?? []).map((key) => s.fieldNames?.[key]).filter(Boolean)),
];

/** The same for the part of speech. */
export const posFields = (s) => [
  ...new Set((s.pos ?? []).map((key) => s.fieldNames?.[key]).filter(Boolean)),
];

/**
 * The session the answers make, as sessionBuild builds it, with `gloss` the
 * row keys answered as the gloss, `pos` as the part of speech, and
 * `lexical` the rows either may be (under a layout's morphemes). With `preview`,
 * the questions after the one the wizard is at are held back: no words or
 * morphemes, no other tier, which is how far the answers have come. And at a
 * question of one layout of several, only that layout's files are in it, so
 * what another layout's answers leave refused does not empty the preview.
 */
export function wizardSession(w, { preview = false } = {}) {
  const s = w.session;
  if (!s.comparison) return s;
  // A page's preview shows its questions' answers: up to its last question.
  const upTo =
    preview && w.at !== REVIEW_STEP
      ? w.at === FILES_STEP
        ? ''
        : (pagesOf(w)
            .find((p) => p.id === w.at)
            ?.questions.at(-1).id ?? w.at)
      : null;
  const { roles, names, textFrom, questions, gloss, pos, lexical, problems } = replay(w, {
    upTo,
  });
  const keys = s.comparison.nodes.map((n) => n.key);
  const out = {
    ...s,
    roles,
    rolesChosen: new Set(keys),
    fieldNames: names,
    namesChosen: new Set(keys),
    textFrom,
    gloss: [...gloss].filter((key) => roles[key] === ROLES.MORPH_FIELD),
    pos: [...pos].filter((key) => roles[key] === ROLES.MORPH_FIELD),
    lexical: [...lexical.keys()],
    problems,
  };
  const step = upTo ? questions.find((q) => q.id === upTo) : null;
  if (step?.group == null || step.groups < 2) return out;
  const group = s.comparison.groups[step.group];
  return {
    ...out,
    files: group.files,
    comparison: { ...s.comparison, groups: [group], files: group.files },
  };
}
