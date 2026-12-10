// What a Plaid server's `POST /api/v1/imports` will take, said of a plan with
// no server: the package's statement of what the route refuses, as far as a
// plan can show it. The plan's format is docs/plan-format.md.
//
//   const { problems } = await validate(plan, { snapshot, limits, now })
//   // problems: [{at, message, values}], empty when the plan would be taken
//
// Two halves. The shape (igt/import/planShape.js's checkPlan): keys, types,
// ids, references within the plan, and, when given, the ids' dates against
// `now`, the body's size against `limits` and the parts the plan names
// without making against `snapshot`. Then, for a plan that makes its
// project, the checks the small routes make on what is written: names,
// metadata and text against core's limits, offsets in code points, overlap
// modes and nesting, the layer rules, document names, comments and
// guidelines, by reading the plan as core would store it (planReads.js).
// The first such refusal is the one problem it gives, as core stops at its
// first.
//
// It cannot know what only the server holds: who may write what, ids used
// on the server already, a dictionary address another vocabulary holds,
// what changed since `snapshot` was read, and characters newer than the
// Unicode tables of Java or of the JavaScript engine (served/compose.js).
// A plan that adds to a project that exists gets the first half only.

import { checkPlan, writesNothing } from './igt/import/planShape.js';
import { readPlan } from './planReads.js';
import { PlanGap } from './planGap.js';
import { joined, messageOf } from './messages.js';

// The keys of a plan that go to the server. The rest is the client's.
const BODY = ['project', 'deletedDocuments', 'documents'];

/**
 * What `POST /api/v1/imports` would refuse in `plan`, sent as one body.
 * `problems` is `[{at, message, values}]`, each a message as data
 * (`formatMessage` shows it) with `at` the part of the body in the path
 * form the route answers with (`documents[0].text-layers[0].token-layers[1]
 * .tokens[3]`). Core names a bulk write without the row's index, so its
 * `at` is the start of this one or the same. Empty when the plan would be
 * taken as far as a plan can show.
 *
 * `now` (an ISO time) checks each id's date as core does, from 2020 to an
 * hour after it. `limits` (as `/api/v1/info` serves them, camelCased:
 * `{importBodyBytes}`) checks the body's size. `snapshot` (`{project,
 * documents, vocabularies}`, as `projects.get`, `projects.listDocuments`
 * and `vocabLayers.get` answer) checks a plan that adds to a project that
 * exists. Each is skipped when not given.
 *
 * Pure: reads nothing but its arguments, changes none of them, and the same
 * arguments give the same answer. Async because the stored reading
 * digests each text with Web Crypto.
 */
export async function validate(plan, { snapshot, limits, now } = {}) {
  const problems = checkPlan(plan, { now, limits, snapshot });
  const nothing = writesNothing(plan);
  if (nothing) problems.push(nothing);
  if (problems.length) return { problems };
  const body = {};
  for (const k of BODY) if (plan[k] !== undefined) body[k] = plan[k];
  const where = { at: '' };
  try {
    await readPlan(body, { where });
  } catch (e) {
    // A part of a plan the stored reading does not read (a project that
    // exists): the server decides, and this says nothing of it.
    if (e instanceof PlanGap) return { problems };
    if (e?.status !== undefined) {
      problems.push({ at: where.at, ...joined([e.responseData?.error ?? e.message]) });
    } else if (e?.messageId !== undefined) {
      problems.push({ at: where.at, ...messageOf(e) });
    } else throw e;
  }
  return { problems };
}
