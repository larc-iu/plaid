// How a round trip runs each format: the export the app would make with every
// option on, and the import a person would get by accepting what the import
// screen suggests.
//
// Both halves call the app's own code in the order its screens do. Export is
// `runExport` with the preset the Export presets screen creates
// (ExportPresetsSettings.jsx), and import is the screen's read, build and
// setup-data derivation followed by the run that useProjectImportRun makes:
// project setup, the import record, the engine, the record cleared. Where a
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
import { executeProjectSetup } from '../../src/components/projects/setup/executeSetup.js';
import { markImportStarted, readLanguages } from '../../src/domain/igtConfig.js';
import { finishImport } from '../../src/domain/importFinish.js';
import { discoverExportLayers } from '../../src/export/exportLayers.js';
import { newPreset } from '../../src/export/presets.js';
import { runExport } from '../../src/export/runExport.js';
import { buildCldfDocuments, deriveImportOptions } from '../../src/import/cldf/buildDocuments.js';
import {
  deriveSetupData as cldfSetupData,
  runCldfImport,
} from '../../src/import/cldf/importEngine.js';
import { readCldfDataset } from '../../src/import/cldf/readDataset.js';
import {
  buildElanBatch,
  defaultFieldName,
  matchMediaFiles,
} from '../../src/import/elan/buildDocuments.js';
import {
  deriveSetupData as elanSetupData,
  runElanImport,
} from '../../src/import/elan/importEngine.js';
import { readEaf } from '../../src/import/elan/readEaf.js';
import { compareSchemas, validateBatch } from '../../src/import/elan/schema.js';
import {
  deriveSetupData as nativeSetupData,
  runNativeImport,
} from '../../src/import/native/importEngine.js';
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

// useProjectImportRun's `start`, without the React state: setup, the import
// record written as soon as the project exists, the engine, and the record
// cleared.
async function runProjectImport(client, { kind, source, setupData, vocabId = null, run }) {
  const pending = [];
  const setup = await executeProjectSetup({
    client,
    isNewProject: true,
    resumeProjectId: null,
    setupData,
    onProjectCreated: (id) => pending.push(markImportStarted(client, id, kind, source)),
  });
  await Promise.all(pending);
  if (setup.failures.length > 0) throw new Error(`setup failed: ${setup.failures.join('. ')}`);
  const projectId = setup.projectId;
  const vocab = typeof vocabId === 'function' ? await vocabId({ projectId, setup }) : vocabId;
  const res = await run({ projectId, vocabId: vocab });
  const said = res?.warnings ?? [];
  // The record cleared as the wizards clear it, with IGT's rules put in
  // force first, and the warnings the run's own did not already give.
  const { cleared, warnings } = await finishImport(client, projectId);
  if (!cleared) throw new Error('the import record could not be cleared');
  return { projectId, warnings: [...said, ...warnings.filter((w) => !said.includes(w))] };
}

async function importNative(client, bytes, name) {
  const archive = readNativeArchive(bytes);
  return runProjectImport(client, {
    kind: 'Plaid IGT archive',
    source: archive.manifest?.project?.name ?? null,
    setupData: nativeSetupData(archive.manifest, name),
    run: (ctx) => runNativeImport({ client, projectId: ctx.projectId, archive }),
  });
}

async function importCldf(client, bytes, name) {
  const dataset = readCldfDataset(bytes);
  const build = buildCldfDocuments(dataset, deriveImportOptions(dataset));
  const out = await runProjectImport(client, {
    kind: 'CLDF',
    source: dataset.title ?? null,
    setupData: cldfSetupData(build, name),
    vocabId: async ({ projectId }) =>
      ((await client.projects.get(projectId)).vocabs || [])[0]?.id ?? null,
    run: (ctx) => runCldfImport({ client, projectId: ctx.projectId, build }),
  });
  return { ...out, warnings: [...(dataset.warnings || []), ...out.warnings] };
}

const EAF = /\.eaf$/i;

// A zip's entries, or a single .eaf written bare (a one-document export with no
// recording is not zipped).
const isZip = (bytes) => bytes[0] === 0x50 && bytes[1] === 0x4b;

async function importElan(client, bytes, name) {
  const entries = isZip(bytes) ? unzipSync(bytes) : { [`${name}.eaf`]: bytes };
  const paths = Object.keys(entries).sort();
  const decoder = new TextDecoder();
  const files = paths
    .filter((p) => EAF.test(p))
    .map((p) => readEaf(decoder.decode(entries[p]), p.split('/').pop()));
  const media = paths
    .filter((p) => !EAF.test(p) && !p.endsWith('/'))
    .map((p) => new File([entries[p]], p.split('/').pop()));
  if (!files.length) throw new Error('the ELAN export holds no .eaf file');

  // The screen refuses a batch whose files read a tier differently, and asks
  // about tier names that differ only in spelling. Keeping those apart is the
  // choice that decides nothing on the files' behalf.
  const notes = [];
  const comparison = compareSchemas(files);
  if (comparison.nearMisses?.length) {
    notes.push(`near-miss tier names kept apart: ${JSON.stringify(comparison.nearMisses)}`);
  }
  if (!comparison.consistent) {
    throw new Error(
      `the ELAN import refuses the batch, files read a tier differently: ${JSON.stringify(comparison.differences)}`,
    );
  }
  const nodes = comparison.nodes;
  const roles = comparison.suggested;
  const problems = validateBatch(comparison, roles);
  if (problems.length) {
    throw new Error(`the suggested tier roles are refused: ${JSON.stringify(problems)}`);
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
  const out = await runProjectImport(client, {
    kind: 'ELAN',
    source: null,
    setupData: elanSetupData(build, name),
    run: (ctx) => runElanImport({ client, projectId: ctx.projectId, build }),
  });
  return { ...out, notes };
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
  const { archive } = read;
  const out = await runProjectImport(client, {
    kind: 'Plaid IGT archive',
    source: read.name ?? null,
    setupData: nativeSetupData(archive.manifest, name, archive.vocabularies),
    run: (ctx) => runNativeImport({ client, projectId: ctx.projectId, archive }),
  });
  return { notes: [], ...out, warnings: [...read.warnings, ...out.warnings] };
}
