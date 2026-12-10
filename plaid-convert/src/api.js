// The package's functions under the names its public face gives them
// (README.md, "Functions"), each a thin call of the code that already does
// the work: what an import plans (`read`), how a plan reads once a server
// has stored it (`asStored`), one document of it as the exporters walk it
// (`view`), a plan written out as a format (`write`), and a plan made by
// hand from the friendly shapes (`planNewProject`, `planBuiltDocument`).
// The tool's entry (tool/index.js) shows their messages in the language
// chosen and is what the package exports.
//
// Pure, as the rest of src/: no clock and no id source of their own. Where
// one is needed it is required (`mint`, `now`), and a call without it is
// refused with a TypeError. The tool's entry gives the defaults.

import { LIMITS } from './served/server.js';
import { ChoiceError } from './choices.js';
import { joined } from './messages.js';
import { readSource, reviewSource } from './importers.js';
import { exportReads } from './convert.js';
import { readPlan, readsOfPlan } from './planReads.js';
import { documentView } from './igt/view/documentView.js';
import {
  planBuiltDocument as planDocumentUnder,
  planNewProject as planProject,
} from './igt/import/projectPlan.js';
import { resolveIgtTargets, setupDataFor } from './igt/import/projectSetup.js';
import { requireMint } from './igt/import/mint.js';
import { PlanGap } from './planGap.js';

export { validate } from './validate.js';

/**
 * `call`, with a PlanGap said plainly: the part of the plan only a server
 * reads, with no name of the code that found it.
 */
async function serverOnly(call) {
  try {
    return await call();
  } catch (e) {
    if (!(e instanceof PlanGap)) throw e;
    const plain = new PlanGap('');
    plain.message = `Only a Plaid server reads this plan: ${e.message.replace(/^readsOfPlan: /, '')}.`;
    throw plain;
  }
}

/**
 * Read `files` (`[{name, bytes}]`, `bytes` a Uint8Array) as format `from`
 * and plan what the import would make, without storing or exporting it.
 * `choices` as `describe` gives them, any `value` changed. `mint`, required,
 * makes every id the plan holds.
 * Answers `{plan, warnings, notes, notRead}`: `plan` the `/imports` body
 * with the client's own keys beside it (docs/plan-format.md), `warnings`
 * what reading the files and planning said, `notes` what the import decided
 * that a screen would have shown, `notRead` what the reader left out.
 * Refuses, with a ChoiceError, a choice not on offer and an import
 * `describe` calls a problem. Changes none of its arguments.
 */
export async function read(files, { from, choices = {}, mint } = {}) {
  requireMint(mint, 'read');
  const source = await readSource(from, files);
  const review = reviewSource(source, { choices, limits: { ...LIMITS }, mint });
  if (review.problems.length) throw new ChoiceError(joined(review.problems, '\n'));
  const plan = review.plan();
  return {
    plan,
    warnings: [...(review.warningsBefore || []), ...(plan.warnings || []).map((w) => w.text)],
    notes: [...review.notes],
    notRead: [...review.notRead],
  };
}

/**
 * `plan`, a new project's plan, as a Plaid server would store it and read
 * it back: strings composed (NFC), map keys and rows in the server's order,
 * document names made free, the rules put in force after the last request.
 * Answers the project as the client's reads give it, `{project, documents,
 * vocabularies, comments, vocabComments, guidelines, media, users,
 * tokenLayers}`. Refuses, as the server would, what the server refuses
 * (an Error with `status` and `responseData`), and with a PlanGap a plan
 * that adds to a project that exists. Pure: the same plan reads the same.
 */
export const asStored = (plan) => serverOnly(() => readsOfPlan(plan));

/**
 * Document `documentId` of `stored` (what `asStored` answers) as every
 * exporter walks it: sentences, words, morphemes and their fields, the
 * time alignment, the links between sentences and the vocabularies with the
 * document's links. view/documentView.js says what it holds and in what
 * order. Pure and synchronous.
 */
export function view(stored, documentId) {
  const raw = (stored.documents || []).find((d) => d.id === documentId);
  if (!raw) throw new Error(`No document ${documentId} in this project`);
  const vocabularies = Object.fromEntries((stored.vocabularies || []).map((v) => [v.id, v]));
  return documentView({ raw, project: stored.project, vocabularies });
}

/**
 * Write `plan` (a new project's) as format `to` (`EXPORTS` names them), with
 * `options` over the export preset's own, the files stamped with `now` (an
 * ISO time, required). The same plan, options and time give the same bytes. Answers
 * `{files: [{name, bytes}], warnings}`: one file, a zip where the format
 * makes several, and what storing the plan and exporting it said.
 */
export async function write(plan, { to, options = {}, now, onProgress } = {}) {
  if (typeof now !== 'string') throw new TypeError('write: now, an ISO time, is required');
  const { reads, warnings } = await serverOnly(() => readPlan(plan));
  const out = await exportReads(reads, to, { options, exportedAt: now, onProgress });
  return { files: out.files, warnings: [...warnings, ...out.warnings] };
}

/**
 * The project part of a plan for a new project shaped as Plaid IGT sets
 * one up, from `setup`: `{projectName, orthographies, fields,
 * ignoredTokens, vocabularies, documentMetadata}` (import/projectSetup.js's
 * setupDataFor says each). `mint`, required, makes each id. A plan is `{project: planNewProject(...), documents}`.
 */
export const planNewProject = (setup, { mint, sentenceLinks } = {}) =>
  planProject(setupDataFor(setup), { mint: requireMint(mint, 'planNewProject'), sentenceLinks });

/**
 * One document under `project` (what `planNewProject` made, or a project as
 * the client reads it) from a built document: `{body, sentences, words,
 * alignments}` with offsets in code points, each sentence `{begin, end,
 * fields}`, each word `{begin, end, fields, morphemes}`, each morpheme
 * `{form, morphType, fields}` (import/projectPlan.js says each). `name` is
 * the document's, `metadata` its metadata, `mint` the id source (required). Answers
 * `{document, alignmentsSkipped}`.
 */
export function planBuiltDocument(doc, project, { name, metadata, mint } = {}) {
  requireMint(mint, 'planBuiltDocument');
  return planDocumentUnder(doc, resolveIgtTargets(project), { name, metadata, mint });
}
