// Running the archive import against a server: what the plan needs to read
// first, and the run itself. The plan is planNativeProject (plan.js), the
// sending is runPlannedImport. Relative imports only: the fidelity drivers
// run this from plain node.

import { NATIVE_IMPORT_KIND } from '../../domain/importFinish.js';
import { ingestLimitsFor } from '../ingest.js';
import { runPlannedImport } from '../runProjectImport.js';
import { NATIVE_OPERATION, nativeSource, planNativeProject } from './plan.js';

const dictSlug = (config) => {
  const slug = config?.dict?.slug;
  return typeof slug === 'string' ? slug.trim() : '';
};

/**
 * The dictionary addresses vocabularies on the server already have, read
 * only when an archived vocabulary has one to give (as the old engine read
 * them): what `planNativeProject` takes as `takenSlugs`.
 */
async function takenDictionarySlugs(client, archive) {
  if (!(archive.vocabularies || []).some((v) => dictSlug(v.data?.config))) return [];
  const all = await client.vocabLayers.list();
  return [...new Set((all || []).map((v) => dictSlug(v.config)).filter(Boolean))];
}

/**
 * The archive `archive` planned as project `projectName` against `client`'s
 * server (the dictionary addresses it holds read first). `sentenceLinks`
 * (`{labels}`) is what a project gets when the archive names no labels.
 */
export async function planArchiveImport(client, archive, projectName, { sentenceLinks } = {}) {
  return planNativeProject(archive, {
    projectName,
    takenSlugs: await takenDictionarySlugs(client, archive),
    sentenceLinks,
  });
}

/**
 * Import `archive` as a new project named `projectName`: planned, then sent
 * (runPlannedImport) under the archive's operation, in requests the server
 * takes. `source` is what the import record names. Answers what
 * runPlannedImport answers.
 */
export async function runArchiveImport({
  client,
  archive,
  projectName,
  source = nativeSource(archive.manifest),
  onProjectCreated,
  onProgress,
  onWarning,
  shouldStop,
}) {
  return runPlannedImport({
    client,
    kind: NATIVE_IMPORT_KIND,
    source,
    structure: await planArchiveImport(client, archive, projectName),
    operation: NATIVE_OPERATION,
    limits: ingestLimitsFor(await client.server.limits()),
    onProjectCreated,
    onProgress,
    onWarning,
    shouldStop,
  });
}
