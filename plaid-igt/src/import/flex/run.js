// Running a FLEx import against a server with no screen: planned
// (planFlexProject), then sent as the screen sends it (runPlannedImport).
// The converter, the live scripts and the fidelity drivers run this.
// Relative imports only: the drivers run it from plain node.

import { t } from '../../../../plaid-ui/src/lib/i18n.js';
import { ingestLimitsFor } from '../ingest.js';
import { runPlannedImport } from '../runProjectImport.js';
import { FLEX_FORMATS } from './choices.js';
import { flexOperation, planFlexProject } from './plan.js';

/**
 * Import `source` (`{format, ir, build}`, as the screen reads it) with
 * `choices` (planFlexProject's) into a new project on `client`'s server,
 * in requests the server takes, or send `plan` when the caller made it
 * already. `sourceName` is what the import record names. Answers what
 * runPlannedImport answers, `{projectId, result, cleared}`, with the plan
 * beside it.
 */
export async function runFlexImport({
  client,
  source,
  choices,
  plan = planFlexProject(source, choices),
  sourceName = null,
  onProjectCreated,
  onProgress,
  onWarning,
  shouldStop,
}) {
  const ran = await runPlannedImport({
    client,
    kind: FLEX_FORMATS[source.format].kind,
    source: sourceName,
    structure: plan,
    operation: flexOperation(source.format),
    limits: ingestLimitsFor(await client.server.limits()),
    onProjectCreated,
    onProgress,
    onWarning,
    shouldStop,
  });
  return { ...ran, plan };
}

/**
 * The sentence for a FLEx import core refused because the lexicon it adds to
 * (or that lexicon's field list) changed after the run read it: a 409 whose
 * `at` names one of the plan's vocabularies (`POST /imports` names the part
 * of the body it refused). Null for any other refusal. Nothing was written,
 * since the refusal is of the first request. Decided from the status and the
 * part named, never the server's words. Bulk Add has its own (PURE-CLDF): a
 * shared sentence would live in plaid-ui's humanizeError once core gives this
 * refusal a code.
 */
export const flexRefusal = (err) =>
  err?.status === 409 && /^project\.vocabs\[/.test(String(err?.responseData?.at ?? ''))
    ? t(
        'The lexicon was changed by someone else since the import started. Nothing was imported. Start the import again.',
      )
    : null;
