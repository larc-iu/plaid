// Import a CLDF zip into a NEW igt project as the import screen does: the
// project planned from the build (planCldfProject) and sent by the shared
// sending code (runPlannedImport). Run from
// plaid-igt/ (build.sh copies it to plaid-igt/out/bench/):
//
//   node --import ./e2e/live/aliases.mjs out/bench/igt_import.mjs CORE TOKEN ZIP NAME
//
// Prints one JSON line: {projectId, documents: [{id, name}], stats}.
import { readFileSync } from 'node:fs';
import PlaidClient from '@larc-iu/plaid-client';
import { readCldfDataset } from '../../src/import/cldf/readDataset.js';
import { buildCldfDocuments } from '../../src/import/cldf/buildDocuments.js';
import { CLDF_OPERATION, cldfSource, planCldfProject } from '../../src/import/cldf/plan.js';
import { ingestLimitsFor } from '../../src/import/ingest.js';
import { runPlannedImport } from '../../src/import/runProjectImport.js';

const [core, token, zip, name] = process.argv.slice(2);
const client = new PlaidClient(core, token);
const dataset = readCldfDataset(new Uint8Array(readFileSync(zip)));
const build = buildCldfDocuments(dataset);
for (const w of build.warnings || []) console.error('warning:', typeof w === 'string' ? w : JSON.stringify(w));
const { projectId, result } = await runPlannedImport({
  client,
  kind: 'CLDF',
  source: cldfSource(dataset),
  structure: planCldfProject(build, name),
  operation: CLDF_OPERATION,
  limits: ingestLimitsFor(await client.server.limits()),
});
const docs = await client.projects.listDocuments(projectId);
console.log(
  JSON.stringify({
    projectId,
    documents: docs.map((d) => ({ id: d.id, name: d.name })).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })),
    stats: build.stats,
    imported: result.imported,
  }),
);
