// Running a FLEx import against a server with no screen: planned
// (planFlexProject), then sent as the screen sends it (runPlannedImport).
// The converter, the live scripts and the fidelity drivers run this.
// Relative imports only: the drivers run it from plain node.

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
