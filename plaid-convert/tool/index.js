// The converter's public surface, the package's main entry. See README.md.
//
// The package's code says what it says as data (src/messages.js). Here, at
// the tool's edge, every warning, note, problem, loss report sentence and
// refusal comes out in English (shown.js). Two results stay data on
// purpose: validate's problems and importWithoutServer's review, each shown
// with formatMessage.
//
// This is also the one place a default id source and time are taken: a
// call given no `mint` mints with the client's uuidv7, and a call that
// writes a time into a file and is given no `now` takes the clock's. The
// time is called `now` in every function here, and the package's own
// `exportedAt` inside.
//
// Everything this entry reaches is inside plaid-convert/, and importing it
// does nothing but define its functions (src/boundary.test.js). What talks
// to a Plaid server through a client is the server entry, server.js, which
// this entry does not import.

import * as library from '../src/convert.js';
import { uuidv7 } from '../src/client/ids.js';
import * as api from '../src/api.js';
import { formatMessage as english } from '../src/messages.js';
import { clock, noExportedAt, shown } from './shown.js';

// The package reads no clock and no chance (src/convert.js). Here, at the
// tool's edge, a call that names no id source mints with the client's
// uuidv7, and a conversion that names no time is written now.
const minting = (inputs, { mint = uuidv7, ...options } = {}) => [inputs, { ...options, mint }];
const timed = (inputs, { now = clock(), ...options } = {}) =>
  minting(inputs, { ...options, exportedAt: now });

// A call whose answer is shown in English.
const said =
  (call) =>
  async (...args) =>
    shown(await call(...args));

/**
 * Convert `inputs` (`[{name, bytes}]`, File objects or a FileList) from
 * format `from` to format `to`. `choices` as `describe` gives them, any
 * `value` changed, `options` over the export preset's own. `mint` makes
 * every id the import makes (a fresh UUIDv7 each call unless given,
 * `sequentialIds` for one that repeats) and `now` (an ISO time, the clock's
 * unless given) is the time the files say they
 * were written: the same inputs, choices, `mint` and `now` give the same
 * bytes. Answers `{files: [{name, bytes}], warnings, notes, losses}`, each
 * message in English. Refuses with a ChoiceError what a screen
 * would refuse, and with a PlanGap what the converter does not read.
 */
export const convert = async (...args) => {
  noExportedAt(args[1], 'convert');
  const out = await library.convert(...timed(...args));
  return {
    ...out,
    warnings: shown(out.warnings),
    notes: shown(out.notes),
    losses: shown(out.losses),
  };
};

/**
 * Read `inputs` as format `from` and say, without converting, what the
 * import would ask: `{from, files, choices, problems, notes, targets}`.
 * Each choice has its `label`, its `options` where it has some, and its
 * `value`, the screen's suggestion, `choices` given here laid over them.
 * `targets` are the output formats that can take what was read.
 */
export const describe = said((...args) => library.describe(...minting(...args)));

/**
 * The loss report for `inputs` read as format `from` with `choices`, for
 * every output format that can take what was read, without exporting.
 * README.md, "The loss report", says its shape.
 */
export const losses = said((...args) => library.losses(...minting(...args)));

/**
 * The loss report of a project as it reads (`stored`, what `asStored`
 * answers) imported from format `from`, for the formats `targets`.
 */
export const reportLosses = said(library.reportLosses);

/**
 * Export a project as it reads (`asStored`'s answer, or a server's read of
 * one) as format `to`, `options` over the export preset's own, stamped with
 * `now` (the clock's unless given). Answers `{files, warnings}`.
 */
export const exportReads = async (stored, to, { now = clock(), ...options } = {}) => {
  noExportedAt(options, 'exportReads');
  const out = await library.exportReads(stored, to, { ...options, exportedAt: now });
  return { ...out, warnings: shown(out.warnings) };
};

/**
 * Plan the import of `files` (`[{name, bytes}]`) as format `from`, with
 * `choices` over the screen's suggestions and `mint` as the id source,
 * without storing or exporting it. Answers `{plan, warnings, notes,
 * notRead}`: `plan` the body of `POST /api/v1/imports` with the client's
 * own keys beside it (docs/plan-format.md). `mint` is a fresh UUIDv7 each
 * call unless given. Pure but for `mint`.
 */
export const read = async (...args) => {
  const out = await api.read(...minting(...args));
  return {
    ...out,
    warnings: shown(out.warnings),
    notes: shown(out.notes),
    notRead: shown(out.notRead),
  };
};

/**
 * Write a new project's `plan` as format `to`, `options` over the export
 * preset's own, the files stamped with `now` (an ISO time, the clock's
 * unless given). Answers `{files: [{name, bytes}], warnings}`. The same
 * plan, options and `now` give the same bytes.
 */
export const write = async (plan, { now = clock(), ...options } = {}) => {
  const out = await api.write(plan, { ...options, now });
  return { ...out, warnings: shown(out.warnings) };
};

/**
 * What `POST /api/v1/imports` would refuse in `plan`, sent as one body as
 * an import, and what was not checked: `{problems: [{at, message,
 * values}], unchecked: [{message, values}]}`. `at` is the part of the body
 * in the path form the route answers with. `unchecked` names what this
 * plan holds that validate cannot check (a vocabulary the plan does not
 * make, rules on a layer that exists, an addition with no whole snapshot),
 * and is empty when `problems` is not. Both empty means validate found
 * nothing to refuse and nothing it left unchecked, not that a server will
 * take the plan: who may write and what changed since the snapshot only
 * the server knows. `now` (an ISO time) dates the ids, `limits`
 * (`{importBodyBytes}`) measures the body, and `snapshot` (`{project,
 * documents, vocabularies, tokenLayers}`, as `asStored` answers or the
 * client reads a project with its token layers) is what a plan that adds
 * to a project is read against, each only when given. Both lists stay
 * data: `formatMessage` shows each. Pure.
 */
export const validate = async (plan, options) => api.validate(plan, options);

/**
 * A new project's `plan` as a Plaid server would store it and read it back
 * (composed, in the server's orders, names made free): `{project,
 * documents, vocabularies, ...}` as the client's reads give them. Pure.
 */
export const asStored = async (plan) => api.asStored(plan);

/**
 * Document `documentId` of `stored` (what `asStored` answers) as every
 * exporter walks it: `{sentences, sortedSentences, alignmentTokens,
 * vocabularies, body, textDirection, ...}`. Pure and synchronous.
 */
export const { view } = api;

/**
 * The project part of a plan for a new project set up as Plaid IGT sets one
 * up, from `{projectName, orthographies, fields, vocabularies,
 * documentMetadata, ignoredTokens}`, with `mint` as the id source (a fresh
 * UUIDv7 each call unless given). Pure but
 * for `mint`.
 */
export const planNewProject = (setup, options) => api.planNewProject(...minting(setup, options));

/**
 * One document of a plan under `project` (what `planNewProject` made) from
 * a built document (`{body, sentences, words, alignments}`, offsets in code
 * points), named `name`, with `mint` as the id source. Answers `{document,
 * alignmentsSkipped}`. `mint` is a fresh UUIDv7 each call unless given. Pure
 * but for `mint`.
 */
export const planBuiltDocument = (doc, project, { mint = uuidv7, ...options } = {}) =>
  api.planBuiltDocument(doc, project, { ...options, mint });

/**
 * A message the package gives (`{message, values}`, or a problem that
 * carries one) as English text. Text is returned as it is.
 */
export const formatMessage = (m) =>
  m !== null && typeof m === 'object' && typeof m.message === 'string' && m.values
    ? english({ message: m.message, values: m.values })
    : m;

// Its `review` is the importer's own review, for the tests and the parity
// run, and stays data: the messages in it (the labels of its choices among
// them) are not shown. Read them with formatMessage (src/messages.js).
export const importWithoutServer = async (...args) => {
  const out = await library.importWithoutServer(...minting(...args));
  return {
    ...out,
    warnings: shown(out.warnings),
    notes: shown(out.notes),
    notRead: shown(out.notRead),
  };
};
export const { listFormats, EXPORTS } = library;
export { IMPORTS } from '../src/importers.js';
export { ChoiceError } from '../src/choices.js';
// The fidelity snapshot the loss report is made from, for a script (or a
// test) to read a project as the report does, as it reads (an import's
// `reads`, or what asStored answers). Reading one from a server is
// plaid-igt's snapshotProject (src/fidelity/snapshot.js).
export { snapshotOfReads } from '../src/igt/fidelity/snapshotReads.js';
export { PlanGap } from '../src/planGap.js';
export { sequentialIds } from '../src/ids.js';
