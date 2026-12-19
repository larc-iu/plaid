// How a round trip runs each format: the export the app would make with every
// option on, and the import a person would get by accepting what the import
// screen suggests.
//
// Both halves call the app's own code in the order its screens do. Export is
// `runExport` with the preset the Export presets screen creates
// (ExportPresetsSettings.jsx), and import is the screen's read and build,
// planned and sent to core as useProjectImportRun sends it
// (runPlannedImport). Where a
// screen asks a question (a CLDF column's mapping, an ELAN tier's role) the
// runner takes the answer the screen pre-fills.
//
//   exportProject(client, projectId, formatId) -> {bytes, warnings}
//   importProject(client, formatId, bytes, name) -> {projectId, warnings, notes}
//   readForCopy(client, projectId) then copyFromRead(client, read, name)
//     -> {projectId, warnings, notes}: Copy project (CopyProjectCard.jsx), the
//     archive read in memory and imported as its dialog does

import { File } from 'node:buffer';
import { unzipSync } from 'fflate';
import { readLanguages } from '../../src/domain/igtConfig.js';
import { runPlannedImport } from '../../src/import/runProjectImport.js';
import { discoverExportLayers } from '../../src/export/exportLayers.js';
import { newPreset } from '../../src/export/presets.js';
import { runExport } from '../../src/export/runExport.js';
import { buildCldfDocuments, deriveImportOptions } from '../../src/import/cldf/buildDocuments.js';
import { CLDF_OPERATION, cldfSource, planCldfProject } from '../../src/import/cldf/plan.js';
import { readCldfDataset } from '../../src/import/cldf/readDataset.js';
import {
  buildElanBatch,
  defaultFieldName,
  matchMediaFiles,
} from '../../src/import/elan/buildDocuments.js';
import { ELAN_OPERATION, planElanProject } from '../../src/import/elan/plan.js';
import { ingestLimitsFor } from '../../src/import/ingest.js';
import { readEaf } from '../../src/import/elan/readEaf.js';
import { compareSchemas, validateBatch } from '../../src/import/elan/schema.js';
import { presetRoles } from '../../src/import/elan/session.js';
import { readBackChoices } from '../../../plaid-convert/src/convert.js';
import { uuidv7 } from '../../../plaid-convert/src/client/ids.js';
import { runArchiveImport } from '../../src/import/native/run.js';
import { readNativeArchive } from '../../src/import/native/readArchive.js';
import { readProjectArchive } from '../../src/import/native/copyProject.js';

/**
 * The export format id each round-trip format is written with. An id that is
 * not a round-trip format (plaintext, flextext) is already an export format,
 * which is how the validator run asks for the ones nothing reads back.
 */
const EXPORT_FORMAT = { native: 'plaid-igt-json', cldf: 'cldf', elan: 'elan' };

/** The fidelity format id an export format id is written with, the inverse of the table above. */
export const formatIdOf = (exportFormatId) =>
  Object.keys(EXPORT_FORMAT).find((id) => EXPORT_FORMAT[id] === exportFormatId) ?? exportFormatId;

async function exportScope(client, projectId, formatId, scope, over = null) {
  const project = await client.projects.get(projectId);
  const preset = {
    ...newPreset(
      EXPORT_FORMAT[formatId] ?? formatId,
      discoverExportLayers(project),
      'Fidelity',
      readLanguages(project.config),
    ),
    ...(over || {}),
  };
  const result = await runExport({ client, project, preset, scope });
  return {
    bytes: new Uint8Array(await result.blob.arrayBuffer()),
    filename: result.filename,
    warnings: result.warnings,
  };
}

export const exportProject = (client, projectId, formatId, over = null) =>
  exportScope(client, projectId, formatId, { type: 'project' }, over);

export const exportDocument = (client, projectId, documentId, formatId) =>
  exportScope(client, projectId, formatId, { type: 'document', id: documentId });

// The archive planned and sent as the screen sends it (native/run.js).
async function importArchive(client, archive, name, source) {
  const { projectId, result, cleared } = await runArchiveImport({
    client,
    archive,
    projectName: name,
    source,
  });
  if (!cleared) throw new Error('the import record could not be cleared');
  return { projectId, warnings: result?.warnings ?? [] };
}

async function importNative(client, bytes, name) {
  const archive = readNativeArchive(bytes);
  return importArchive(client, archive, name, archive.manifest?.project?.name ?? null);
}

async function importCldf(client, bytes, name) {
  const dataset = readCldfDataset(bytes);
  const build = buildCldfDocuments(dataset, deriveImportOptions(dataset));
  const { projectId, result, cleared } = await runPlannedImport({
    client,
    kind: 'CLDF',
    source: cldfSource(dataset),
    structure: planCldfProject(build, name),
    operation: CLDF_OPERATION,
    limits: ingestLimitsFor(await client.server.limits()),
  });
  if (!cleared) throw new Error('the import record could not be cleared');
  return { projectId, warnings: [...(dataset.warnings || []), ...(result?.warnings ?? [])] };
}

const EAF = /\.eaf$/i;

// A zip's entries, or a single .eaf written bare (a one-document export with no
// recording is not zipped).
const isZip = (bytes) => bytes[0] === 0x50 && bytes[1] === 0x4b;

async function importElan(client, bytes, name) {
  const entries = isZip(bytes) ? unzipSync(bytes) : { [`${name}.eaf`]: bytes };
  const paths = Object.keys(entries).sort();
  const decoder = new TextDecoder();
  const eafs = paths
    .filter((p) => EAF.test(p))
    .map((p) => ({ name: p.split('/').pop(), bytes: entries[p] }));
  const files = eafs.map((f) => readEaf(decoder.decode(f.bytes), f.name));
  const media = paths
    .filter((p) => !EAF.test(p) && !p.endsWith('/'))
    .map((p) => new File([entries[p]], p.split('/').pop()));
  if (!files.length) throw new Error('the ELAN export holds no .eaf file');

  // The screen asks about tier names that differ only in spelling. Keeping
  // those apart is the choice that decides nothing on the files' behalf.
  const notes = [];
  const comparison = compareSchemas(files);
  if (comparison.nearMisses?.length) {
    notes.push(`near-miss tier names kept apart: ${JSON.stringify(comparison.nearMisses)}`);
  }
  const nodes = comparison.nodes;
  // Nothing in an ELAN file states which tier holds the sentences or the
  // segments, and a field tier with no annotations is left out unless chosen:
  // those answered as the export wrote them (readBackChoices), every other
  // tier is what the files' structure sets.
  const answers = (await readBackChoices('eaf', eafs, {}, uuidv7)).roles?.value ?? {};
  const roles = presetRoles(comparison, answers, new Set(Object.keys(answers)));
  const open = nodes.filter((n) => roles[n.key] == null).map((n) => n.key);
  if (open.length) throw new Error(`tiers the export's structure does not set: ${open}`);
  const problems = validateBatch(comparison, roles);
  if (problems.length) {
    throw new Error(`the tier roles are refused: ${JSON.stringify(problems)}`);
  }
  const fieldNames = Object.fromEntries(nodes.map((n) => [n.key, defaultFieldName(n)]));
  const matched = matchMediaFiles(files, media);
  if (matched.missing.length) notes.push(`recordings no file supplied: ${matched.missing}`);
  if (matched.unmatched.length) {
    notes.push(`recordings no .eaf names: ${matched.unmatched.map((f) => f.name)}`);
  }
  const build = buildElanBatch(comparison, roles, {
    fieldNames,
    mediaByFile: matched.byFile,
  });
  const { projectId, result, cleared } = await runPlannedImport({
    client,
    kind: 'ELAN',
    structure: planElanProject(build, name),
    operation: ELAN_OPERATION,
    limits: ingestLimitsFor(await client.server.limits()),
  });
  if (!cleared) throw new Error('the import record could not be cleared');
  return { projectId, warnings: result?.warnings ?? [], notes };
}

export async function importProject(client, formatId, bytes, name) {
  const run = { native: importNative, cldf: importCldf, elan: importElan }[formatId];
  if (!run) throw new Error(`no import driver for ${formatId}`);
  const out = await run(client, bytes, name);
  return { notes: [], ...out };
}

/** Copy project's first half: the project read as its archive, in memory. */
export async function readForCopy(client, projectId) {
  const project = await client.projects.get(projectId);
  return { name: project.name, ...(await readProjectArchive({ client, project })) };
}

/** Copy project's second half: the archive `readForCopy` read, imported as `name`. */
export async function copyFromRead(client, read, name) {
  const out = await importArchive(client, read.archive, name, read.name ?? null);
  return { notes: [], ...out, warnings: [...read.warnings, ...out.warnings] };
}
