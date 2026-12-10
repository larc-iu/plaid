// What a Plaid server's `POST /api/v1/imports` will take, said of a plan with
// no server: the package's statement of what the route refuses, as far as a
// plan can show it. The plan's format is docs/plan-format.md.
//
//   const { problems, unchecked } = await validate(plan, { snapshot, limits, now })
//   // problems:  [{at, message, values}], what the server would refuse
//   // unchecked: [{message, values}], what was not checked for this plan
//
// Two halves. The shape (igt/import/planShape.js's checkPlan): keys, types,
// ids, references within the plan, and, when given, the ids' dates against
// `now`, the body's size against `limits` and the parts the plan names
// without making against `snapshot`. Then the checks the small routes make
// on what is written: names, metadata and text against core's limits,
// offsets in code points, overlap modes and nesting, the layer rules,
// document names, comments and guidelines, by reading the plan as core
// would store it (planReads.js), as one body sent as an import. The first
// such refusal is the one problem it gives, as core stops at its first.
//
// That reading reads a new project. A plan that is not one is read as one
// that stands in for it, and what the stand-in cannot hold is named in
// `unchecked`, never passed over in silence:
//
//   - a vocabulary the plan does not make (borrowed, or the project's) is a
//     made one holding the entries the plan adds to it, and the entries
//     links name that the plan does not make are a made one's too, so their
//     forms, the links' tokens and the layer rules are read, but whether
//     those entries exist is not, nor the values set on them,
//   - `setConfig` cells are left out of the reading: with a snapshot they
//     are compared with it (checkPlan), on what the plan makes they are not,
//   - a plan that adds to a project is read on the project as the snapshot
//     holds it, when the snapshot holds its documents and its token layers'
//     overlap modes and parents (`snapshot.tokenLayers`, as `asStored`
//     answers), and otherwise only its shape is checked. A refusal of a
//     layer it adds is at `project`, since the stand-in lists the project's
//     layers first. Rules it declares on a layer that exists are not read,
//     since the stand-in holds none of the project's rows.
//
// It cannot know what only the server holds: who may write what, ids used
// on the server already, a dictionary address another vocabulary holds,
// what changed since `snapshot` was read, and characters newer than the
// Unicode tables of Java or of the JavaScript engine (served/compose.js).
// It assumes the body is sent as an import (`?group-kind=import`), which
// core exempts from the value-set, max-in-degree and acyclic rules.

import { checkPlan, nameHeld, unchecked as unread, writesNothing } from './igt/import/planShape.js';
import { composeData } from './served/compose.js';
import { foldName } from './served/server.js';
import { readPlan } from './planReads.js';
import { PlanGap } from './planGap.js';
import { joined, messageOf } from './messages.js';

// The id of the vocabulary that stands in for the entries links name that
// the plan does not make: a fixed UUIDv7, so validate mints nothing.
const STAND_IN_ENTRIES = '01800000-0000-7000-8000-000000000000';

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const listOf = (v) => (Array.isArray(v) ? v : []);
// The rows of a list that are maps: the snapshot is the caller's, and a row
// of another shape is not read.
const rows = (v) => listOf(v).filter(isMap);

// The seven rule types (docs/plan-format.md, Constraints). A snapshot's
// rules of another shape are not read.
const RULE_TYPES = [
  'max-in-degree',
  'acyclic',
  'same-ancestor',
  'single-span',
  'value-set',
  'coextensive',
  'single-link',
];
const isRules = (c) =>
  isMap(c) &&
  Object.values(c).every(
    (list) =>
      Array.isArray(list) && [...list].every((r) => isMap(r) && RULE_TYPES.includes(r.type)),
  );

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `v` with every string that is a UUID in lower case. Core reads an id as a
 * UUID, so one spelled in upper case is the same id in lower case. A value
 * that is a UUID by chance is lowered too, which no check here reads.
 */
const lowered = (v) => {
  if (typeof v === 'string') return UUID.test(v) ? v.toLowerCase() : v;
  if (Array.isArray(v)) return v.map(lowered);
  if (isMap(v) && Object.getPrototypeOf(v) === Object.prototype) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, lowered(x)]));
  }
  return v;
};
/** The plan with the ids of the body it sends in lower case, its own keys as they are. */
const idsInLowerCase = (plan) => {
  if (!isMap(plan)) return plan;
  const out = { ...plan };
  for (const k of ['project', 'deletedDocuments', 'documents']) {
    if (k in plan) out[k] = lowered(plan[k]);
  }
  return out;
};

/**
 * Each document of an addition named as one the snapshot holds and does not
 * delete, compared as core compares names: composed and case-folded. A
 * document with free-name is given another name.
 */
function namesHeld(plan, snapshot) {
  if (plan.project.name !== undefined || !Array.isArray(snapshot?.documents)) return [];
  const deleted = listOf(plan.deletedDocuments);
  const names = new Map();
  for (const d of snapshot.documents) {
    if (isMap(d) && !deleted.includes(d.id) && typeof d.name === 'string') {
      names.set(foldName(composeData(d.name)), d.name);
    }
  }
  return listOf(plan.documents).flatMap((d, di) => {
    if (!isMap(d) || typeof d.name !== 'string' || d.freeName) return [];
    const stored = names.get(foldName(composeData(d.name)));
    return stored === undefined ? [] : [{ at: `documents[${di}]`, ...nameHeld(stored) }];
  });
}

/** Each layer of a project's tree, with its kind. */
function* layersIn(textLayers) {
  for (const xl of listOf(textLayers)) {
    yield [xl, 'text'];
    for (const tl of listOf(xl.tokenLayers)) {
      yield [tl, 'token'];
      for (const sl of listOf(tl.spanLayers)) {
        yield [sl, 'span'];
        for (const rl of listOf(sl.relationLayers)) yield [rl, 'relation'];
      }
    }
  }
}

/** A layer of the project as the snapshot reads it, as a layer a plan makes. */
const asMade = (l, kind, tokenLayers) => {
  const out = { id: l.id, name: l.name };
  if (isMap(l.config) && Object.keys(l.config).length) out.config = l.config;
  if (kind !== 'text' && isRules(l.constraints) && Object.keys(l.constraints).length) {
    out.constraints = l.constraints;
  }
  if (kind === 'token') {
    const read = isMap(tokenLayers[l.id]) ? tokenLayers[l.id] : {};
    out.overlapMode = read.overlapMode ?? 'any';
    out.parentTokenLayer = read.parentTokenLayer ?? null;
  }
  return out;
};

/** A copy of a layer, or a tree of them, without `setConfig` cells. */
const withoutCells = (layers) =>
  JSON.parse(JSON.stringify(layers ?? []), (k, v) => (k === 'setConfig' ? undefined : v));

/**
 * The project of an addition as a project a plan makes: the snapshot's
 * layers, then the layers the plan makes, each under its parent.
 */
function projectOfAddition(plan, snapshot) {
  const read = snapshot.project;
  const known = snapshot.tokenLayers;
  const textLayers = rows(read.textLayers).map((xl) => ({
    ...asMade(xl, 'text', known),
    tokenLayers: rows(xl.tokenLayers).map((tl) => ({
      ...asMade(tl, 'token', known),
      spanLayers: rows(tl.spanLayers).map((sl) => ({
        ...asMade(sl, 'span', known),
        relationLayers: rows(sl.relationLayers).map((rl) => asMade(rl, 'relation', known)),
      })),
    })),
  }));
  const byId = new Map([...layersIn(textLayers)].map(([l]) => [l.id, l]));
  // A layer the plan makes goes under its parent, and is named by its id
  // after, so a second entry of it in the plan adds under the first.
  const add = (list, layer) => {
    const made = withoutCells(layer);
    list.push(made);
    const known = (l) => {
      if (!byId.has(l.id)) byId.set(l.id, l);
      for (const key of ['tokenLayers', 'spanLayers', 'relationLayers'])
        listOf(l[key]).forEach(known);
    };
    known(made);
  };
  const under = (id, key) => {
    const parent = byId.get(id);
    if (!Array.isArray(parent[key])) parent[key] = [];
    return parent[key];
  };
  for (const xl of listOf(plan.project.textLayers)) {
    if (xl.name !== undefined) {
      add(textLayers, xl);
      continue;
    }
    for (const tl of listOf(xl.tokenLayers)) {
      if (tl.name !== undefined) {
        add(under(xl.id, 'tokenLayers'), tl);
        continue;
      }
      for (const sl of listOf(tl.spanLayers)) {
        if (sl.name !== undefined) {
          add(under(tl.id, 'spanLayers'), sl);
          continue;
        }
        for (const rl of listOf(sl.relationLayers)) {
          if (rl.name !== undefined) add(under(sl.id, 'relationLayers'), rl);
        }
      }
    }
  }
  return { id: read.id, name: read.name, textLayers };
}

/**
 * The plan as the stored reading reads it, a new project's body, and what
 * standing it in left unread. `body` is null when nothing more is read.
 */
function readable(plan, snapshot) {
  const unchecked = [];
  const p = plan.project;
  const addition = p.name === undefined;
  const whole =
    isMap(snapshot?.project) && isMap(snapshot?.tokenLayers) && Array.isArray(snapshot?.documents);
  if (addition && !whole) {
    unchecked.push(unread.addition());
    return { body: null, unchecked };
  }
  // Rules declared on a layer the plan does not make are put on the
  // project's layer by core, against what it holds. The reading has no
  // stored rows to hold them to.
  if (
    addition &&
    [...layersIn(p.textLayers)].some(([l]) => l.name === undefined && l.constraints)
  ) {
    unchecked.push(unread.rulesOnExisting());
  }
  let project;
  if (addition) project = projectOfAddition(plan, snapshot);
  else {
    // A layer named bare ({id} alone), which core writes nothing for, is
    // left out.
    const bare = (l) => isMap(l) && l.name === undefined && Object.keys(l).length === 1;
    const LISTS = ['', 'tokenLayers', 'spanLayers', 'relationLayers'];
    const textLayers = JSON.parse(JSON.stringify(withoutCells(p.textLayers)), (k, v) =>
      Array.isArray(v) && LISTS.includes(k) ? v.filter((l) => !bare(l)) : v,
    );
    project = { id: p.id, name: p.name, textLayers };
    if (p.config !== undefined) project.config = p.config;
    if (p.setConfig?.length || [...layersIn(p.textLayers)].some(([l]) => l.setConfig?.length)) {
      unchecked.push(unread.cells());
    }
  }
  // Vocabularies: a made one as it is, one the plan does not make as a
  // made one holding the entries the plan adds to it.
  const vocabs = listOf(p.vocabs).map((v) => {
    if (v.name !== undefined && v.link === undefined) return v;
    unchecked.push(unread.vocabulary(v.id));
    if (v.setItemMetadata?.length) {
      unchecked.push(unread.itemValues());
    }
    return { id: v.id, name: `Stand-in ${v.id}`, items: v.items ?? [] };
  });
  const madeItems = new Set(vocabs.flatMap((v) => listOf(v.items).map((it) => it.id)));
  const named = new Set();
  for (const d of listOf(plan.documents)) {
    for (const l of listOf(d.vocabLinks)) if (!madeItems.has(l.vocabItem)) named.add(l.vocabItem);
  }
  // An entry the plan does not make is a vocabulary's it does not make. A
  // new project that borrows none can link to none, as the reading says.
  const elsewhere = addition || listOf(p.vocabs).some((v) => v.link);
  if (named.size && elsewhere) {
    unchecked.push(unread.entries(named.size));
    vocabs.push({
      id: STAND_IN_ENTRIES,
      name: 'Stand-in entries',
      items: [...named].map((id) => ({ id, form: '-' })),
    });
  }
  if (vocabs.length) project.vocabs = vocabs;
  if (p.guidelines !== undefined) project.guidelines = p.guidelines;
  const body = { project };
  if (plan.documents !== undefined) body.documents = plan.documents;
  return { body, unchecked, addition };
}

/**
 * What `POST /api/v1/imports` would refuse in `plan`, sent as one body as an
 * import (`?group-kind=import`). Answers `{problems, unchecked}`.
 *
 * `problems` is `[{at, message, values}]`, each a message as data
 * (`formatMessage` shows it) with `at` the part of the body in the path
 * form the route answers with (`documents[0].text-layers[0].token-layers[1]
 * .tokens[3]`). Core names a bulk write without the row's index, so its
 * `at` is the start of this one or the same. A refusal of the stored
 * reading is the server's own sentence, in English.
 *
 * `unchecked` is `[{message, values}]`, what validate did not check for this
 * plan (a borrowed vocabulary's entries, a plan that adds to a project with
 * no snapshot of it, and so on). It is empty when every check ran, and when
 * `problems` is not. Both empty means validate found nothing to refuse and
 * left nothing unchecked, not that a server will take the plan: see the
 * header for what only the server knows.
 *
 * `now` (an ISO time) checks each id's date as core does, from 2020 to an
 * hour after it. `limits` (as `/api/v1/info` serves them, camelCased:
 * `{importBodyBytes}`) checks the body's size. `snapshot` (`{project,
 * documents, vocabularies, tokenLayers}`, as `asStored` answers or the
 * client reads them) checks a plan that adds to a project that exists.
 * Each is skipped when not given.
 *
 * Pure: reads nothing but its arguments, changes none of them, and the same
 * arguments give the same answer. Async because the stored reading
 * digests each text with Web Crypto.
 */
export async function validate(plan, options) {
  const { snapshot, limits, now } = isMap(options) ? options : {};
  plan = idsInLowerCase(plan);
  const problems = checkPlan(plan, { now, limits, snapshot });
  if (!problems.length) problems.push(...namesHeld(plan, snapshot));
  const nothing = writesNothing(plan);
  if (nothing) problems.push(nothing);
  if (problems.length) return { problems, unchecked: [] };
  const { body, unchecked, addition } = readable(plan, snapshot);
  if (!body) return { problems, unchecked };
  const where = { at: '' };
  try {
    await readPlan(body, { where, checked: true, split: false });
  } catch (e) {
    // The project's layers stand first in an addition's reading, so a
    // refusal of one it adds is said of the project.
    const at = addition && where.at.startsWith('project.text-layers') ? 'project' : where.at;
    if (e instanceof PlanGap) {
      unchecked.push(unread.rest(at || '(plan)'));
    } else if (e?.status !== undefined) {
      problems.push({ at, ...joined([e.responseData?.error ?? e.message]) });
    } else if (e?.messageId !== undefined) {
      problems.push({ at, ...messageOf(e) });
    } else throw e;
  }
  return { problems, unchecked: problems.length ? [] : unchecked };
}
