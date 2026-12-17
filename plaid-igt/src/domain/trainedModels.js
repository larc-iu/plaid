// Trained models: what a program outside the app tells a project about the
// models it trains on the project's own analyses, the switch for each field it
// may train for, and a maintainer's overrides of which documents are held out.
// All three live in project config, which every member reads. The contract is
// docs/round-2026-12-13/MODELS2-CONTRACT.md, its eighth revision above all.
//
//   config.igt.trainedModelsStatus  written by the trainer, version 2:
//     {version: 2, checkedAt, serviceId,
//      split?: {unit: 'document' | 'sentence', heldOutDocuments: [document id]},
//      units: {<unit id>: {task, layerId?, state, reason?, eligibleSentences?,
//        minimumSentences, nextTrainingSentences, heldOutBy?, model?, history: [...],
//        mainScore?, mainScoreBetter?, language?, about?}}}
//     `heldOutBy` is the field's own split, 'document' or 'sentence': a field
//     whose test documents hold too few of its checked sentences is split by
//     sentence. A model block with `testSetChanged: true` has its score over
//     an earlier test set.
//   config.igt.trainedModels        the switches: {fields: {<layer id>: true}},
//                                    a field trains only when its id maps to
//                                    exactly true.
//   config.igt.trainedModelsSplit   {<document id>: 'train' | 'held-out'}, a
//                                    document not in it is automatic.
//
// The status key is absent until a training pass reaches the project. The
// Models page shows every project all the same, its gloss fields drawn from
// the project itself. Nothing here knows which program trains or which
// service serves a model: the status names the project's control service
// itself (`serviceId`), and before any status the control service is the one
// that says it answers `host` (`controlService`). A model is offered as an
// ordinary service.
//
// Every reader here takes what it is given as untrusted: the status is written
// outside the app, so a list that is not a list, a missing key or a code the
// app does not know reads as nothing, never as a crash.
//
// Pure.

import {
  findAlignmentTokenLayer,
  findBaselineTextLayer,
  IGT_NAMESPACE,
  readTranslationLanguage,
  TRAINED_MODELS_KEY,
  TRAINED_MODELS_SPLIT_KEY,
  TRAINED_MODELS_SIDES as SIDES,
} from './igtConfig.js';
import { existingFields, fieldRolesOf } from './fieldInventory.js';

const TRAINED_MODELS_STATUS_KEY = 'trainedModelsStatus';

const MODEL_STATES = ['not-enough-data', 'training', 'ready', 'failed', 'off'];
const OUTCOMES = ['promoted', 'kept-incumbent', 'failed'];
const FAILURES = [
  'predicts-nothing',
  'out-of-memory',
  'interrupted',
  'not-scored',
  'not-started',
  'error',
];
const TRIGGERS = [
  'no-model',
  'grew',
  'held-out-changed',
  'plugin-changed',
  'language-changed',
  'model-files-missing',
  'asked',
];

// Who asked for a training: `asked` true for one a person asked for, and
// their name where the model server recorded it.
const askedBy = (e) => ({
  asked: e.asked === true,
  askedByName: e.asked === true ? str(e.askedByName) : null,
});

/**
 * The tasks the page knows, in the order of their tabs, which is the order
 * of analysis: speech-to-text, then translation, then word analysis, then
 * tagging (any other word or morpheme field). A new task takes its place in
 * that order. A unit whose task is not here is skipped, so a newer trainer
 * never breaks an older app.
 */
const TASKS = ['speech-to-text', 'translation', 'gloss', 'tag'];

/** The task of a word or morpheme field other than a gloss field: its unit has a `level`. */
export const TAG_TASK = 'tag';

/** The levels a tag unit's field can be at. */
const LEVELS = ['word', 'morpheme'];

/** The task whose examples are segments, not sentences: every count it shows says so. */
export const SPEECH_TASK = 'speech-to-text';

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' && v ? v : null);
// A count the status gives: a whole number not below zero, else null.
const count = (n) => (Number.isInteger(n) && n >= 0 ? n : null);

/** The trainer's status object, version 2, or null when the project has none. */
export const readTrainedModelsStatus = (config) => {
  const status = config?.[IGT_NAMESPACE]?.[TRAINED_MODELS_STATUS_KEY];
  return isObject(status) && status.version === 2 && isObject(status.units) ? status : null;
};

/** The layer ids of the fields switched on: each that maps to exactly `true`. */
export const fieldsSwitchedOn = (config) => {
  const fields = config?.[IGT_NAMESPACE]?.[TRAINED_MODELS_KEY]?.fields;
  if (!isObject(fields)) return new Set();
  return new Set(Object.keys(fields).filter((id) => fields[id] === true));
};

/**
 * The whole key's value with some fields switched: `changes` is an iterable
 * of `[layer id, on]`. A field switched off is left out.
 */
export const fieldSwitchesValue = (on, changes) => {
  const next = new Set(on);
  for (const [id, value] of changes) {
    if (value) next.add(id);
    else next.delete(id);
  }
  return { fields: Object.fromEntries([...next].sort().map((id) => [id, true])) };
};

/**
 * The language a person confirmed for the field of `layerId`, as the project
 * reads now (the status's `language` is as of the last pass), or null.
 */
export const fieldLanguage = (project, layerId) => {
  for (const tl of list(project?.textLayers))
    for (const tok of list(tl?.tokenLayers))
      for (const sl of list(tok?.spanLayers))
        if (sl?.id === layerId) return readTranslationLanguage(sl.config);
  return null;
};

/** The project's control service id, as the status names it, or null. */
export const controlServiceId = (status) => str(status?.serviceId);

/**
 * The project's split as of its last pass: `{unit, heldOut}`, `heldOut` a Set
 * of document ids. `unit` is null before any pass.
 */
export const readSplit = (status) => {
  const split = isObject(status?.split) ? status.split : {};
  return {
    unit: ['document', 'sentence'].includes(split.unit) ? split.unit : null,
    heldOut: new Set(list(split.heldOutDocuments).filter((id) => typeof id === 'string')),
  };
};

/** The ids of the documents held out whole, for the mark in the document list. */
export const heldOutDocumentIds = (project) => {
  const status = readTrainedModelsStatus(project?.config);
  return status ? readSplit(status).heldOut : new Set();
};

/**
 * A score as counts, `{right, words, share}`, from any object carrying
 * `heldOutCorrectWords` of `heldOutWords` (a model, a history entry, an
 * incumbent, a report). Null when the counts are missing or do not add up, so
 * nothing is shown rather than nonsense.
 */
export const modelScore = (entry) => {
  const right = count(entry?.heldOutCorrectWords);
  const words = count(entry?.heldOutWords);
  if (right === null || !words || right > words) return null;
  return { right, words, share: right / words };
};

/**
 * The baseline's figures beside a gloss model's score, from the same entry:
 * `{right, words, share, unanswered}`, the test words the baseline analyzes
 * right of `heldOutWords` (a tag model's of `baselineWords`, its own total),
 * and `unanswered` the test words it cannot answer
 * with the model's right among them, `{right, words, share}`, or null when
 * there are none or the counts are missing. Null when the entry has no
 * baseline (a training scored before baselines were recorded) or its
 * counts do not add up.
 */
export const baselineScore = (entry) => {
  const right = count(entry?.baselineCorrectWords);
  // A tag model's baseline is counted on its own answers, of its own total.
  const all = count(entry?.heldOutWords);
  const words = entry?.baselineWords !== undefined ? count(entry.baselineWords) : all;
  if (right === null || !words || right > words) return null;
  const n = count(entry?.baselineUnansweredWords);
  const got = count(entry?.correctOnBaselineUnansweredWords);
  const unanswered =
    n && n <= all && got !== null && got <= n ? { right: got, words: n, share: got / n } : null;
  return { right, words, share: right / words, unanswered };
};

/**
 * A translation entry's scores (a history entry, its incumbent, a model
 * block, a report page): `[{key, value}]` in the order given, the main score
 * first, each a number. A score the run lacks, a null, or a malformed entry
 * is left out. Nothing here knows any key.
 */
export const entryScores = (entry) =>
  list(entry?.scores)
    .filter((s) => isObject(s) && str(s.key) && typeof s.value === 'number')
    .filter((s) => Number.isFinite(s.value))
    .map((s) => ({ key: s.key, value: s.value }));

/** The score of `key` among an entry's scores, or null. */
export const scoreOf = (entry, key) => entryScores(entry).find((s) => s.key === key) ?? null;

/** One history entry, read: every field checked, unknown codes as null. */
const historyEntry = (e) => ({
  runId: str(e.runId),
  startedAt: str(e.startedAt),
  finishedAt: str(e.finishedAt),
  trigger: TRIGGERS.includes(e.trigger) ? e.trigger : null,
  outcome: OUTCOMES.includes(e.outcome) ? e.outcome : null,
  // Why its model went in or not, as recorded: the labels word the codes
  // they know, and read any other as no reason.
  outcomeReason: str(e.outcomeReason),
  ...askedBy(e),
  eligibleSentences: count(e.eligibleSentences),
  split: ['document', 'sentence'].includes(e.split) ? e.split : null,
  trainSentences: count(e.trainSentences),
  heldOutSentences: count(e.heldOutSentences),
  score: modelScore(e),
  incumbent: isObject(e.incumbent) ? { score: modelScore(e.incumbent), raw: e.incumbent } : null,
  // Why a failed training failed, as recorded, or null.
  failure: FAILURES.includes(e.failure) ? e.failure : null,
  // An error's own line, as the trainer recorded it, or null.
  failureDetail: e.failure === 'error' ? str(e.failureDetail) : null,
  inUse: e.inUse === true,
  canUse: e.canUse === true,
  recipe: e.recipe === true && !!str(e.runId),
  report: e.report === true && !!str(e.runId),
  raw: e,
});

/** A unit's history, newest first as the trainer gives it, read. */
export const historyRows = (unit) =>
  list(unit?.history)
    .filter(isObject)
    .map(historyEntry)
    .filter((e) => e.runId);

/**
 * What the service says of a unit's model: `{name, description, licence,
 * citation, url, newLanguage}`, each a string or null, or null without a name. The words are the
 * service's own, shown as they come. `url` is kept only when it is a web
 * address, since the page makes a link of it. `newLanguage` is a translation
 * field's language that the model's base has not seen, as of the last pass.
 */
const aboutModel = (a) => {
  if (!isObject(a) || !str(a.name)) return null;
  const url = str(a.url);
  return {
    name: a.name,
    description: str(a.description),
    licence: str(a.licence),
    citation: str(a.citation),
    url: url && /^https?:\/\//.test(url) ? url : null,
    newLanguage: str(a.newLanguage),
  };
};

/** The distinct models the units of one task use, in the units' order. */
export const taskModels = (units) => {
  const seen = new Map();
  for (const u of units) if (u.about && !seen.has(u.about.name)) seen.set(u.about.name, u.about);
  return [...seen.values()];
};

// A field the status does not name yet: nothing is known of its unit.
const unknownUnit = (field) => ({
  unitId: field.id,
  name: field.name,
  state: null,
  reason: null,
  eligibleSentences: null,
  minimumSentences: null,
  nextTrainingSentences: null,
  model: null,
  history: [],
  layerId: field.id,
  heldOutBy: null,
  about: null,
  mainScore: null,
  mainScoreBetter: null,
  language: null,
  level: null,
});

/**
 * The project's time-alignment token layer, `{id, name}`, found by its role
 * among the baseline text layer's token layers, or null. It is the
 * speech-to-text unit: its id is the unit's, its layer id and its switch key.
 */
const alignmentLayer = (project) => {
  const baseline = findBaselineTextLayer(list(project?.textLayers));
  const layer = findAlignmentTokenLayer(list(baseline?.tokenLayers));
  return layer && str(layer.id) ? { id: layer.id, name: str(layer.name) } : null;
};

/**
 * The units the page shows, grouped by task in the page's task order:
 * `[{task, units: [row]}]`, a task only when some unit has it. A unit is
 * shown only for a field the project still has, named by that field, in the
 * project's field order. A row is `{unitId, task, name, state, reason,
 * eligibleSentences, minimumSentences, nextTrainingSentences, model, history,
 * layerId, heldOutBy, about, mainScore, mainScoreBetter, language, level}`.
 * `heldOutBy` is `'document'`, `'sentence'` or null. `mainScore` is the
 * key of the score to headline, on a unit whose task gives a list of scores
 * (translation, speech-to-text), else null. `mainScoreBetter` is `'higher'`
 * or `'lower'`, the direction in which that score is better, or null.
 * `level` is a tag unit's `'word'` or `'morpheme'`, else null.
 *
 * A speech-to-text unit is shown only for the project's time-alignment layer
 * (found by role, never by name) and only as the status names it, as a
 * translation unit is.
 *
 * Every gloss field is a unit (the trainer's rule: a Morpheme field whose
 * Lexicon field holds the gloss role), so one the status does not name yet,
 * such as a field added since the last pass, or every one before the first
 * pass, is shown with nothing known of it. A translation unit is shown only as the status names it, since the
 * status is what says this server trains translation. A tag unit likewise.
 */
export const modelTasks = (project) => {
  const status = readTrainedModelsStatus(project?.config);
  const fields = Object.values(existingFields(project)).flat();
  const order = new Map(fields.map((f, i) => [f.id, i]));
  const names = new Map(fields.map((f) => [f.id, f.name]));
  const align = alignmentLayer(project);
  // A speech-to-text unit is the time-alignment layer's, every other a field's.
  const known = (u) =>
    u.task === SPEECH_TASK ? !!align && u.layerId === align.id : names.has(u.layerId);
  const rows = Object.entries(status?.units ?? {})
    .filter(([, u]) => isObject(u) && TASKS.includes(u.task))
    .filter(([, u]) => known(u))
    .map(([unitId, u]) => ({
      unitId,
      task: u.task,
      name: u.task === SPEECH_TASK ? align.name : (names.get(u.layerId) ?? null),
      state: MODEL_STATES.includes(u.state) ? u.state : null,
      reason: typeof u.reason === 'string' ? u.reason : null,
      eligibleSentences: count(u.eligibleSentences),
      minimumSentences: count(u.minimumSentences) || null,
      nextTrainingSentences: count(u.nextTrainingSentences),
      model: isObject(u.model) ? u.model : null,
      history: historyRows(u),
      layerId: str(u.layerId),
      heldOutBy: ['document', 'sentence'].includes(u.heldOutBy) ? u.heldOutBy : null,
      about: aboutModel(u.about),
      mainScore: str(u.mainScore),
      mainScoreBetter: ['higher', 'lower'].includes(u.mainScoreBetter) ? u.mainScoreBetter : null,
      language: str(u.language),
      level: u.task === TAG_TASK && LEVELS.includes(u.level) ? u.level : null,
    }));
  const named = new Set(rows.map((r) => r.layerId));
  const glossRoles = fieldRolesOf(project).Morpheme ?? {};
  for (const f of existingFields(project).Morpheme) {
    if (glossRoles[f.name] !== 'gloss' || named.has(f.id)) continue;
    rows.push({ ...unknownUnit(f), task: 'gloss' });
  }
  rows.sort((a, b) => (order.get(a.layerId) ?? 0) - (order.get(b.layerId) ?? 0));
  return TASKS.map((task) => ({ task, units: rows.filter((r) => r.task === task) })).filter(
    (g) => g.units.length,
  );
};

/**
 * The control service's answer to `trainings`: the project's trainings asked
 * for and not begun (`waiting`) or under way (`training`), and whether the
 * server trains another project's model. `{list, byUnit, otherProject}`:
 * `byUnit` a Map of unit id to its entry, the first one listed, and
 * `otherProject` `{since}` (since a time or null) or null. A waiting entry's
 * `ahead` is how many trainings on the server are ahead of it, or null where
 * the server does not say (one of older code). Anything malformed reads as
 * nothing.
 */
export const readTrainings = (answer) => {
  const listed = list(answer?.trainings)
    .filter(isObject)
    .filter((e) => str(e.unitId) && str(e.runId) && ['waiting', 'training'].includes(e.state))
    .map((e) => ({
      unitId: e.unitId,
      runId: e.runId,
      state: e.state,
      askedAt: str(e.askedAt),
      startedAt: str(e.startedAt),
      trigger: TRIGGERS.includes(e.trigger) ? e.trigger : null,
      ...askedBy(e),
      trainSentences: count(e.trainSentences),
      heldOutSentences: count(e.heldOutSentences),
      ahead: e.state === 'waiting' ? count(e.ahead) : null,
    }));
  const byUnit = new Map();
  for (const e of listed) if (!byUnit.has(e.unitId)) byUnit.set(e.unitId, e);
  const other = isObject(answer?.otherProject) ? { since: str(answer.otherProject.since) } : null;
  return { list: listed, byUnit, otherProject: other };
};

/** Nothing waiting or under way. */
export const NO_TRAININGS = readTrainings(null);

// A whole number of megabytes not below zero, else null.
const megabytes = (n) => (Number.isFinite(n) && n >= 0 ? Math.round(n) : null);

/**
 * The control service's answer to `host`, for the admin area: the whole model
 * host across projects. `{startedAt, code, projects, training, waiting, recent,
 * loaded, cap, gpu}`, `projects` the ids of the projects it serves, each list of `{projectId, unitId, fieldName, task, plugin,
 * runId}` plus its own times, an entry without a project or field left out.
 * `cap` is `{models}` or `{megabytes}` or null, `gpu` `{usedMb, totalMb}` or
 * null.
 */
export const readModelHost = (answer) => {
  const entries = (v, more) =>
    list(v)
      .filter(isObject)
      .filter((e) => str(e.projectId) && str(e.unitId))
      .map((e) => ({
        projectId: e.projectId,
        unitId: e.unitId,
        runId: str(e.runId),
        fieldName: str(e.fieldName),
        task: TASKS.includes(e.task) ? e.task : null,
        plugin: str(e.plugin),
        trigger: TRIGGERS.includes(e.trigger) ? e.trigger : null,
        ...more(e),
      }));
  const code = isObject(answer?.code) ? answer.code : {};
  const cap = isObject(answer?.cap) ? answer.cap : {};
  const gpu = isObject(answer?.gpu) ? answer.gpu : {};
  return {
    ...readHostActivity(answer),
    startedAt: str(answer?.startedAt),
    code: { version: str(code.version), changed: code.changed === true },
    projects: list(answer?.projects).filter((id) => typeof id === 'string'),
    training: entries(answer?.training, (e) => ({ startedAt: str(e.startedAt) })),
    waiting: entries(answer?.waiting, (e) => ({ askedAt: str(e.askedAt) })),
    recent: entries(answer?.recent, (e) => ({
      startedAt: str(e.startedAt),
      finishedAt: str(e.finishedAt),
      outcome: OUTCOMES.includes(e.outcome) ? e.outcome : null,
      outcomeReason: str(e.outcomeReason),
      failure: FAILURES.includes(e.failure) ? e.failure : null,
    })),
    loaded: entries(answer?.loaded, (e) => ({ megabytes: megabytes(e.megabytes) })),
    cap: count(cap.models)
      ? { models: cap.models }
      : megabytes(cap.megabytes)
        ? { megabytes: megabytes(cap.megabytes) }
        : null,
    gpu:
      megabytes(gpu.usedMb) !== null && megabytes(gpu.totalMb)
        ? { usedMb: megabytes(gpu.usedMb), totalMb: megabytes(gpu.totalMb) }
        : null,
  };
};

const REQUEST_RESULTS = ['done', 'failed', 'stopped', 'gone'];
const PASS_KINDS = ['nightly', 'asked', 'now'];
const PASS_ENDINGS = ['finished', 'stopped', 'failed'];
const PROBLEM_KINDS = [
  'plugin',
  'not-offered',
  'refused',
  'disconnected',
  'reconnected',
  'cannot-connect',
  'ended',
  'no-projects',
  'check-failed',
  'pass-ended',
  'not-published',
];

/**
 * What a `host` answer of version 2 (`hostVersion`) adds, read as untrusted:
 * `{requests, tasks, problems, held, lastPass, passRunning}`. `requests` are
 * the requests the models answered since the server started, newest first,
 * each once, the last ones with each task's last failures, `tasks` each
 * task's counts, `failedLastHour` and `problemsLastHour` how many requests
 * failed and problems were noted in the last hour, as of the answer,
 * `problems` the server's own, newest first, each with a `count` for an
 * event and null for a fault that stands, `overAt` when it was over or null,
 * and `projectCount` all its projects of which it names some, `held` the projects
 * another account's server holds, `lastPass` the last training pass or null,
 * with how it ended. Anything malformed reads as nothing.
 */
const readHostActivity = (answer) => {
  const request = (e) => ({
    id: count(e.id),
    at: str(e.at),
    projectId: e.projectId,
    unitId: str(e.unitId),
    fieldName: str(e.fieldName),
    task: TASKS.includes(e.task) ? e.task : null,
    requester: str(e.requester),
    ms: count(e.ms),
    result: REQUEST_RESULTS.includes(e.result) ? e.result : null,
    reason: str(e.reason),
  });
  const pass = isObject(answer?.lastPass) ? answer.lastPass : null;
  return {
    requests: list(answer?.requests)
      .filter(isObject)
      .filter((e) => str(e.projectId))
      .map(request),
    tasks: list(answer?.tasks)
      .filter(isObject)
      .filter((e) => TASKS.includes(e.task))
      .map((e) => ({
        task: e.task,
        requests: count(e.requests) ?? 0,
        failed: count(e.failed) ?? 0,
      })),
    failedLastHour: count(answer?.failedLastHour) ?? 0,
    problemsLastHour: count(answer?.problemsLastHour) ?? 0,
    problems: list(answer?.problems)
      .filter(isObject)
      .filter((e) => str(e.kind))
      .map((e) => ({
        // A kind this page has no words for reads as null, and is shown so.
        kind: PROBLEM_KINDS.includes(e.kind) ? e.kind : null,
        at: str(e.at),
        lastAt: str(e.lastAt),
        overAt: str(e.overAt),
        count: count(e.count),
        projectIds: list(e.projectIds).filter((id) => str(id)),
        projectCount: count(e.projectCount),
        plugin: str(e.plugin),
      })),
    held: list(answer?.held)
      .filter(isObject)
      .filter((e) => str(e.projectId))
      .map((e) => ({ projectId: e.projectId, holder: str(e.holder) })),
    lastPass:
      pass && PASS_KINDS.includes(pass.kind) && str(pass.startedAt)
        ? {
            kind: pass.kind,
            startedAt: pass.startedAt,
            finishedAt: str(pass.finishedAt),
            ended: PASS_ENDINGS.includes(pass.ended) ? pass.ended : null,
            trained: count(pass.trained),
            kept: count(pass.kept),
            failed: count(pass.failed),
            skipped: count(pass.skipped),
            projectsFailed: count(pass.projectsFailed),
          }
        : null,
    passRunning: answer?.passRunning === true,
  };
};

/**
 * Whether a control service answers `host`: its `extras.host`, the
 * answer's version. A server of older code lacks it.
 */
export const answersHost = (service) => count(service?.extras?.host) > 0;

/**
 * The version of the `host` answer a control service gives, 0 where it gives
 * none. Version 2 adds requests, problems, held projects and the last pass.
 */
export const hostVersion = (service) => count(service?.extras?.host) ?? 0;

/** The version of the `host` answer that tells requests, problems and passes. */
export const HOST_ACTIVITY = 2;

/** Whether the host trains or has a training waiting: what keeps its view asking. */
export const hostBusy = (host) => host.training.length > 0 || host.waiting.length > 0;

/**
 * What a unit's next training waits for: `{kind: 'minimum', n, min}` while it
 * has fewer checked sentences than a training needs, `{kind: 'more', n}` with
 * the number still to come (0 when enough have), or null when the status does
 * not say.
 */
export const nextTraining = (unit) => {
  const n = unit?.eligibleSentences;
  if (n === null || n === undefined) return null;
  const min = unit.minimumSentences;
  if (min && n < min) return { kind: 'minimum', n, min };
  const next = unit.nextTrainingSentences;
  if (next === null || next === undefined) return null;
  return { kind: 'more', n: Math.max(0, next - n) };
};

/**
 * Whether the model block's scores are over the unit's current test set:
 * true unless a later training was scored on other data and did not compare
 * itself with this model, as after a maintainer put an older model back in
 * use. Its scores are then the ones from its own training, on its test set
 * then. False without a model.
 */
export const scoredOnCurrentTest = (unit) => {
  const model = unit?.model;
  if (!model) return false;
  const latest = list(unit.history).find(
    (e) => e?.outcome === 'promoted' || e?.outcome === 'kept-incumbent',
  );
  if (!latest || latest.runId === model.runId) return true;
  return latest.outcome === 'kept-incumbent' && latest.incumbent?.raw?.runId === model.runId;
};

/**
 * A history entry by run id across every unit shown: `{unit, entry}`, or
 * `{unit, entry: null}` for a model in use whose training is older than the
 * unit's history, or null.
 */
export const findTraining = (tasks, runId) => {
  for (const g of tasks)
    for (const unit of g.units) {
      const entry = unit.history.find((e) => e.runId === runId);
      if (entry) return { unit, entry };
      if (runId && unit.model?.runId === runId) return { unit, entry: null };
    }
  return null;
};

// ---------------------------------------------------------------------------
// The split's overrides (config.igt.trainedModelsSplit).

/** A maintainer's overrides as a Map of document id to side. Anything else is dropped. */
export const readSplitOverrides = (config) => {
  const raw = config?.[IGT_NAMESPACE]?.[TRAINED_MODELS_SPLIT_KEY];
  const out = new Map();
  if (!isObject(raw)) return out;
  for (const [id, side] of Object.entries(raw)) if (SIDES.includes(side)) out.set(id, side);
  return out;
};

/**
 * The whole key's value with some documents set: `'train'` or `'held-out'`
 * puts one there, anything else (automatic) removes its entry. `changes` is
 * an iterable of `[document id, side]`.
 */
export const overridesValue = (overrides, changes) => {
  const next = new Map(overrides);
  for (const [id, side] of changes) {
    if (SIDES.includes(side)) next.set(id, side);
    else next.delete(id);
  }
  return Object.fromEntries([...next].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
};

/**
 * The control channel's `documents` answer, read: `{unit, updatedAt, byId}`,
 * `byId` a Map of document id to `{side, override, counts}`, `counts` a Map
 * of unit id to checked sentences. Null for an answer that is not an object.
 */
export const readChannelDocuments = (answer) => {
  if (!isObject(answer)) return null;
  const byId = new Map();
  for (const d of list(answer.documents)) {
    if (!isObject(d) || !str(d.documentId)) continue;
    const counts = new Map();
    for (const c of list(d.eligibleSentences))
      if (isObject(c) && str(c.unitId) && count(c.count) !== null) counts.set(c.unitId, c.count);
    byId.set(d.documentId, {
      side: ['train', 'held-out', 'sentence'].includes(d.side) ? d.side : null,
      override: SIDES.includes(d.override) ? d.override : null,
      counts,
    });
  }
  return {
    unit: ['document', 'sentence'].includes(answer.unit) ? answer.unit : null,
    updatedAt: str(answer.updatedAt),
    byId,
  };
};

/**
 * One row per project document for the Documents tab: `{id, name, side,
 * override, waiting, counts}`.
 *
 * - `side`: `'train'`, `'held-out'`, `'sentence'`, or null for a document the
 *   last pass did not place ("decided at the next training"). From the
 *   channel when it answered, else from the status's split, which names only
 *   the held-out documents.
 * - `override`: the maintainer's setting in config, or null for automatic.
 * - `waiting`: the setting differs from what the last pass applied. Known only
 *   from the channel.
 * - `counts`: checked sentences per unit id, as of the last pass, or null
 *   where it did not count the document (or without the channel).
 */
export const documentRows = (documents, status, overrides, channel) => {
  const split = readSplit(status);
  return list(documents)
    .filter((d) => isObject(d) && str(d.id))
    .map((d) => {
      const override = overrides.get(d.id) ?? null;
      if (channel) {
        const known = channel.byId.get(d.id);
        return {
          id: d.id,
          name: typeof d.name === 'string' ? d.name : '',
          side: known?.side ?? null,
          override,
          waiting: (known?.override ?? null) !== override,
          counts: known?.counts ?? null,
        };
      }
      return {
        id: d.id,
        name: typeof d.name === 'string' ? d.name : '',
        side: split.heldOut.has(d.id) ? 'held-out' : null,
        override,
        waiting: false,
        counts: null,
      };
    });
};

// ---------------------------------------------------------------------------
// A training's held-out report (the channel's `report` answer).

const text = (v) => (typeof v === 'string' ? v : '');
const analysis = (a) =>
  isObject(a) ? { morphemes: text(a.morphemes), glosses: text(a.glosses) } : null;

/**
 * A report page's sentences, read: words with their analyses, nothing
 * malformed. `position` is the sentence's number in its document, or null
 * where the report does not give it.
 */
export const reportSentences = (page) =>
  list(page?.sentences)
    .filter(isObject)
    .map((s) => ({
      documentId: str(s.documentId),
      sentenceId: str(s.sentenceId),
      position: Number.isInteger(s.position) && s.position > 0 ? s.position : null,
      words: list(s.words)
        .filter(isObject)
        .map((w) => ({
          form: text(w.form),
          expected: analysis(w.expected),
          predicted: analysis(w.predicted),
          correct: w.correct === true,
        })),
    }));

/** A report page's mix-ups, read. */
export const reportMixUps = (page) =>
  list(page?.mixUps)
    .filter((m) => isObject(m) && count(m.count) !== null)
    .map((m) => ({
      expected: analysis(m.expected),
      predicted: analysis(m.predicted),
      count: m.count,
    }));

// One TSV cell: a tab or line break inside a value would start a new column or
// line, so it becomes a space.
const cell = (v) => String(v ?? '').replace(/[\t\r\n]+/g, ' ');

/**
 * The tab-separated copy of a report's sentences, one line per word after a
 * header row: document name, sentence number (its number in its document,
 * or in a report written before the trainer gave that, its place in the
 * list, from 1), form, checked morphemes, checked glosses, the model's morphemes, the
 * model's glosses, and `wrong` or nothing. The header stays English in every
 * interface language, as every file the app writes does.
 */
const REPORT_TSV_HEADER = [
  'document',
  'sentence',
  'form',
  'correct morphemes',
  'correct glosses',
  'model morphemes',
  'model glosses',
  'wrong',
];

export const reportTsv = (sentences, documentName) => {
  const lines = [REPORT_TSV_HEADER.join('\t')];
  sentences.forEach((s, i) => {
    for (const w of s.words)
      lines.push(
        [
          documentName(s.documentId),
          s.position ?? i + 1,
          w.form,
          w.expected?.morphemes,
          w.expected?.glosses,
          w.predicted?.morphemes,
          w.predicted?.glosses,
          w.correct ? '' : 'wrong',
        ]
          .map(cell)
          .join('\t'),
      );
  });
  return `${lines.join('\n')}\n`;
};

/** Whether a report page is a tag model's (the channel says so by `task`). */
export const isTagReport = (page) => page?.task === TAG_TASK;

/**
 * A tag report page's sentences, read as a gloss report's are, each word's
 * `expected` and `predicted` its value, '' for no value.
 */
export const tagSentences = (page) =>
  list(page?.sentences)
    .filter(isObject)
    .map((s) => ({
      documentId: str(s.documentId),
      sentenceId: str(s.sentenceId),
      position: Number.isInteger(s.position) && s.position > 0 ? s.position : null,
      words: list(s.words)
        .filter(isObject)
        .map((w) => ({
          form: text(w.form),
          expected: text(w.expected),
          predicted: text(w.predicted),
          correct: w.correct === true,
        })),
    }));

/** A tag report page's mix-ups, read: `{expected, predicted, count}`, values '' for none. */
export const tagMixUps = (page) =>
  list(page?.mixUps)
    .filter((m) => isObject(m) && count(m.count) !== null)
    .map((m) => ({ expected: text(m.expected), predicted: text(m.predicted), count: m.count }));

/**
 * The tab-separated copy of a tag report's sentences, one line per word or
 * morpheme after a header row: document name, sentence number (as a gloss
 * report's), form, the correct value, the model's, and `wrong` or nothing.
 * The header stays English in every interface language.
 */
const TAG_TSV_HEADER = ['document', 'sentence', 'form', 'correct value', 'model value', 'wrong'];

export const tagTsv = (sentences, documentName) => {
  const lines = [TAG_TSV_HEADER.join('\t')];
  sentences.forEach((s, i) => {
    for (const w of s.words)
      lines.push(
        [
          documentName(s.documentId),
          s.position ?? i + 1,
          w.form,
          w.expected,
          w.predicted,
          w.correct ? '' : 'wrong',
        ]
          .map(cell)
          .join('\t'),
      );
  });
  return `${lines.join('\n')}\n`;
};

/** Whether a report page is a translation's (the channel says so by `task`). */
export const isTranslationReport = (page) => page?.task === 'translation';

const sentenceScore = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * A translation report's sentence and its glosses as word columns,
 * `[{word, gloss}]`, or null where they do not pair up. The trainer writes
 * both with one space-separated token per word and `?` for a word with no
 * gloss, which shows as an empty gloss. Where the counts differ (a word or a
 * gloss holding a space) or there are no glosses, nothing is repaired: null.
 */
export const alignedGlosses = (source, glosses) => {
  if (!source || !glosses) return null;
  const words = source.split(' ');
  const gs = glosses.split(' ');
  if (words.length !== gs.length) return null;
  return words.map((word, i) => ({ word, gloss: gs[i] === '?' ? '' : gs[i] }));
};

/**
 * A translation report page's sentences, read: `{documentId, sentenceId,
 * position, source, glosses, reference, prediction, chrf}`. `glosses` is null
 * for a sentence with no gloss line, `prediction` '' where the model gave
 * nothing, `position` the sentence's number in its document or null.
 */
export const translationSentences = (page) =>
  list(page?.sentences)
    .filter(isObject)
    .map((s) => ({
      documentId: str(s.documentId),
      sentenceId: str(s.sentenceId),
      position: Number.isInteger(s.position) && s.position > 0 ? s.position : null,
      source: text(s.source),
      glosses: str(s.glosses),
      reference: text(s.reference),
      prediction: text(s.prediction),
      chrf: sentenceScore(s.chrf),
    }));

/**
 * The tab-separated copy of a translation report's sentences, one line per
 * sentence after a header row: document name, the sentence's number in its
 * document, source, glosses, the checked translation, the model's, and the
 * sentence's chrF to one decimal place. The header stays English, as every
 * file the app writes does.
 */
const TRANSLATION_TSV_HEADER = [
  'document',
  'sentence',
  'source',
  'glosses',
  'correct translation',
  'model translation',
  'chrF',
];

export const translationTsv = (sentences, documentName) => {
  const lines = [TRANSLATION_TSV_HEADER.join('\t')];
  for (const s of sentences)
    lines.push(
      [
        documentName(s.documentId),
        s.position,
        s.source,
        s.glosses,
        s.reference,
        s.prediction,
        s.chrf === null ? '' : s.chrf.toFixed(1),
      ]
        .map(cell)
        .join('\t'),
    );
  return `${lines.join('\n')}\n`;
};

/** Whether a report page is a speech-to-text model's (the channel says so by `task`). */
export const isSpeechReport = (page) => page?.task === SPEECH_TASK;

const seconds = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * A speech-to-text report page's segments, read: `{documentId, segmentId,
 * start, end, reference, prediction, cer, cerIgnoringCase}`. `start` and
 * `end` are seconds or null, `prediction` '' where the model gave nothing,
 * `cer` the segment's character error rate (a fraction) or null, and
 * `cerIgnoringCase` the same with case ignored, or null where the report
 * has none.
 */
export const speechSegments = (page) =>
  list(page?.segments)
    .filter(isObject)
    .map((s) => ({
      documentId: str(s.documentId),
      segmentId: str(s.segmentId),
      start: seconds(s.start),
      end: seconds(s.end),
      reference: text(s.reference),
      prediction: text(s.prediction),
      cer: sentenceScore(s.cer),
      cerIgnoringCase: sentenceScore(s.cerIgnoringCase),
    }));

/**
 * The tab-separated copy of a speech-to-text report's segments, one line per
 * segment after a header row: document name, start and end in seconds, the
 * checked transcription, the model's, and the segment's CER as a percentage
 * to one decimal place, with case ignored when `ignoreCase` says so. The
 * header stays English, as every file the app writes does.
 */
const SPEECH_TSV_HEADER = [
  'document',
  'start',
  'end',
  'correct transcription',
  'model transcription',
  'CER',
];

export const speechTsv = (segments, documentName, ignoreCase = false) => {
  const lines = [SPEECH_TSV_HEADER.join('\t')];
  for (const s of segments) {
    const cer = ignoreCase ? s.cerIgnoringCase : s.cer;
    lines.push(
      [
        documentName(s.documentId),
        s.start === null ? '' : s.start.toFixed(2),
        s.end === null ? '' : s.end.toFixed(2),
        s.reference,
        s.prediction,
        cer === null ? '' : (cer * 100).toFixed(1),
      ]
        .map(cell)
        .join('\t'),
    );
  }
  return `${lines.join('\n')}\n`;
};

// Past this many cells the character table is not drawn: the texts are shown
// plain. A segment is at most 30 seconds, so a real one never comes near it.
const DIFF_CELLS = 250000;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * A character as the CER with case ignored compares it: Python's
 * `str.casefold()`, which the model server folds both texts with. Upper then
 * lower case gives it, ß as ss and a final sigma as σ included, but for the
 * dotless ı, which casefold keeps apart from i, and the capital ẞ, which it
 * folds to ss.
 */
const caseFold = (c) => (c === 'ı' ? c : c === 'ẞ' ? 'ss' : c.toUpperCase().toLowerCase());

/**
 * Where a model's text differs from the checked text, by character (code
 * point): `{reference, prediction}`, each a list of runs `{text, changed}`
 * that join back to its text. A run of `reference` is changed where the model
 * left out or replaced those characters, a run of `prediction` where it added
 * or replaced them. One edit distance alignment (the one the error rate
 * counts), ties broken by a fixed order: keep, replace, leave out, add, then
 * widened to whole graphemes (a letter and its combining marks). Null
 * when the texts are too long to compare.
 *
 * With `ignoreCase`, the texts are compared case folded as the CER with case
 * ignored compares them, so a difference of case alone is not marked, and a
 * character is changed where any of what it folds to is. The runs keep the
 * texts as they are.
 */
export const characterDiff = (reference, prediction, ignoreCase = false) => {
  // A text's characters, the code points compared, and whose each is.
  const unfold = (text) => {
    const chars = Array.from(text);
    const points = [];
    const owner = [];
    chars.forEach((c, k) => {
      for (const p of ignoreCase ? Array.from(caseFold(c)) : [c]) {
        points.push(p);
        owner.push(k);
      }
    });
    return { chars, points, owner };
  };
  const ra = unfold(reference);
  const rb = unfold(prediction);
  const a = ra.points;
  const b = rb.points;
  const n = a.length;
  const m = b.length;
  if ((n + 1) * (m + 1) > DIFF_CELLS) return null;
  const width = m + 1;
  const d = new Uint32Array((n + 1) * width);
  for (let i = 0; i <= n; i++) d[i * width] = i;
  for (let j = 0; j <= m; j++) d[j] = j;
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++)
      d[i * width + j] = Math.min(
        d[(i - 1) * width + (j - 1)] + (a[i - 1] === b[j - 1] ? 0 : 1),
        d[(i - 1) * width + j] + 1,
        d[i * width + (j - 1)] + 1,
      );
  const fa = new Array(n).fill(false);
  const fb = new Array(m).fill(false);
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const here = d[i * width + j];
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1] && here === d[(i - 1) * width + (j - 1)]) {
      i--;
      j--;
    } else if (i > 0 && j > 0 && here === d[(i - 1) * width + (j - 1)] + 1) {
      fa[--i] = true;
      fb[--j] = true;
    } else if (i > 0 && here === d[(i - 1) * width + j] + 1) {
      fa[--i] = true;
    } else {
      fb[--j] = true;
    }
  }
  // Runs by whole grapheme: a letter with a changed combining mark is marked
  // whole, so no mark is drawn apart from the letter it sits on.
  const runs = ({ chars, owner }, pointFlags) => {
    const flags = chars.map(() => false);
    pointFlags.forEach((changed, p) => {
      if (changed) flags[owner[p]] = true;
    });
    const out = [];
    let k = 0;
    for (const { segment } of GRAPHEMES.segment(chars.join(''))) {
      const size = Array.from(segment).length;
      const changed = flags.slice(k, k + size).some(Boolean);
      k += size;
      const last = out[out.length - 1];
      if (last && last.changed === changed) last.text += segment;
      else out.push({ text: segment, changed });
    }
    return out;
  };
  return { reference: runs(ra, fa), prediction: runs(rb, fb) };
};

/**
 * The project's control service among a discovery list, online, or null: the
 * one the status names (`serviceId`, from `controlServiceId`), else, before
 * any status names one, the one whose extras say it answers `host`.
 */
export const controlService = (services, serviceId) =>
  list(services).find(
    (s) =>
      isObject(s) &&
      s.online !== false &&
      (serviceId ? s.serviceId === serviceId : answersHost(s) && !!str(s.serviceId)),
  ) ?? null;

// ---------------------------------------------------------------------------
// Further scores, beside the whole-word count.

/**
 * The scores the page knows, in the order shown, the whole-word count first, by key: a `rate` (0
 * or more, may pass 1), a `share` (0 to 1), or a `count` out of the entry's
 * own `of` key. Shown only where the key holds such a value: a run scored
 * before the trainer gave them lacks them all, and shows none.
 */
const METRICS = [
  { key: 'heldOutCorrectWords', kind: 'count', of: 'heldOutWords' },
  // A tag model's baseline is of its own total (`baselineWords`), none of which is no figure.
  { key: 'baselineCorrectWords', kind: 'count', of: 'heldOutWords', ownOf: 'baselineWords' },
  // Out of the words the baseline cannot answer, none of which is no figure.
  {
    key: 'correctOnBaselineUnansweredWords',
    kind: 'count',
    of: 'baselineUnansweredWords',
    some: true,
  },
  { key: 'segmentationCorrectWords', kind: 'count', of: 'heldOutWords' },
  { key: 'glossCorrectAmongSegmentedWords', kind: 'count', of: 'segmentationCorrectWords' },
  { key: 'glossMer', kind: 'rate' },
  { key: 'segmentationF1', kind: 'share' },
];

const metricValue = (kind, v) => {
  if (kind === 'count') return count(v);
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null;
  return kind === 'share' && v > 1 ? null : v;
};

// One score of one entry: `{value, of}`, or null when absent or malformed.
const metricOf = (m, entry) => {
  if (!isObject(entry)) return null;
  const value = metricValue(m.kind, entry[m.key]);
  if (value === null) return null;
  if (m.kind !== 'count') return { value, of: null };
  const own = !!m.ownOf && entry[m.ownOf] !== undefined;
  const of = count(entry[own ? m.ownOf : m.of]);
  return of !== null && value <= of && (of > 0 || !(m.some || own)) ? { value, of } : null;
};

/**
 * The further scores an entry carries (a history entry, a model block or a
 * report page): `[{key, kind, value, of, incumbent}]`, in the page's order,
 * each only when present and well formed. `of` is a count's whole. `incumbent`
 * is the same score of the model then in use, `{value, of}`, or null.
 */
export const scoreMetrics = (entry, incumbent) =>
  METRICS.map((m) => ({ m, own: metricOf(m, entry) }))
    .filter(({ own }) => own)
    .map(({ m, own }) => ({
      key: m.key,
      kind: m.kind,
      value: own.value,
      of: own.of,
      incumbent: metricOf(m, incumbent),
    }));

// ---------------------------------------------------------------------------
// A training's recipe (the channel's `recipe` answer).

const recipeValue = (v) =>
  typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
    ? v
    : null;

// The groups the trainer writes itself. Any other group is the plug-in's own
// (its method), but for the machine it ran on and its libraries, which are
// versions.
const TRAINER_GROUPS = new Set([
  'run',
  'unit',
  'plugin',
  'code',
  'settings',
  'split',
  'split.overrides',
]);
const VERSION_GROUPS = new Set(['environment', 'libraries']);
const VERSION_KEYS = {
  plugin: ['version', 'trainingVersion', 'examplesVersion'],
  code: ['plaidModels', 'plaidModelsChanged', 'python'],
};

/**
 * A recipe read for people: `{plugin, trigger, language, split, overrides,
 * method, versions}`, null for an answer with no rows.
 *
 * - `plugin`: the method's id (`plugin / id`), or null.
 * - `trigger`: the code of what started it, or null.
 * - `language`: a translation's target, or null.
 * - `split`: `{unit, share, eligible, train, test, testDocuments, tooFew}`,
 *   each null when not given. `share` is the share of documents set aside
 *   for testing. `tooFew` is true for a field split by sentence because the
 *   test documents held too few of its checked sentences.
 * - `overrides`: `{train, test}`, document ids set by hand to each side.
 * - `method`: `[{key, value}]`, the method's own settings and rows: settings
 *   under the method's own id (`<id>.epochs`, shown without the prefix) and
 *   every group the trainer does not write. Settings of other methods and the
 *   trainer's own settings are left out.
 * - `versions`: `[{key, value}]`, the method's and the trainer's versions,
 *   the machine and the libraries, last.
 *
 * Every row is still in the answer itself, for the full record.
 */
export const trainingDetails = (answer) => {
  const rows = list(answer?.rows).filter(
    (r) => isObject(r) && typeof r.group === 'string' && typeof r.key === 'string',
  );
  if (!rows.length) return null;
  const value = (group, key) => {
    const r = rows.find((x) => x.group === group && x.key === key);
    return r ? recipeValue(r.value) : null;
  };
  const plugin = str(value('plugin', 'id'));
  const num = (v) => (typeof v === 'number' ? v : null);
  const prefix = plugin ? `${plugin}.` : null;
  const method = [];
  const versions = [];
  const overrides = { train: [], test: [] };
  for (const r of rows) {
    const v = recipeValue(r.value);
    if (r.group === 'settings' && prefix && r.key.startsWith(prefix))
      method.push({ key: r.key.slice(prefix.length), value: v });
    else if (VERSION_KEYS[r.group]?.includes(r.key))
      versions.push({ key: r.group === 'plugin' ? `${r.group}.${r.key}` : r.key, value: v });
    else if (VERSION_GROUPS.has(r.group)) versions.push({ key: r.key, value: v });
    else if (r.group === 'split.overrides') {
      if (v === 'train') overrides.train.push(r.key);
      else if (v === 'held-out') overrides.test.push(r.key);
    } else if (!TRAINER_GROUPS.has(r.group)) method.push({ key: `${r.group}.${r.key}`, value: v });
  }
  return {
    plugin,
    trigger: str(value('run', 'trigger')),
    language: str(value('unit', 'language')),
    split: {
      unit: ['document', 'sentence'].includes(value('split', 'unit'))
        ? value('split', 'unit')
        : null,
      share: num(value('split', 'heldOutShare')),
      eligible: num(value('split', 'eligibleSentences')),
      train: num(value('split', 'trainSentences')),
      test: num(value('split', 'heldOutSentences')),
      testDocuments: num(value('split', 'heldOutIds')),
      tooFew: value('split', 'tooFewHeldOut') === true,
    },
    overrides,
    method,
    versions,
  };
};

/** The full record as tab-separated text: group, key and value, one row a line. */
export const recipeTsv = (answer) =>
  `${['group\tkey\tvalue']
    .concat(
      list(answer?.rows)
        .filter((r) => isObject(r) && typeof r.group === 'string' && typeof r.key === 'string')
        .map((r) => [r.group, r.key, recipeValue(r.value) ?? ''].map(cell).join('\t')),
    )
    .join('\n')}\n`;

/**
 * A code made readable by one generic rule: words split at dots, underscores,
 * hyphens and a lower-to-upper case change, lower case, the first letter
 * capitalised. `stage.train_retrieval` reads "Stage train retrieval",
 * `heldOutShare` "Held out share". A code with a digit or a hyphen, or that
 * does not start with a letter, is an id rather than a name (a document id
 * under the split's overrides) and is left as it is.
 */
export const humanizeCode = (code) => {
  const s = String(code ?? '');
  if (!/^[A-Za-z][A-Za-z_.]*$/.test(s)) return s;
  const words = s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[._]+/)
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
