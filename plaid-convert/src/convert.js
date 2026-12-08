// A conversion with no server: the files imported into the in-memory
// stand-in for core by Plaid IGT's own importers, then exported out of it by
// Plaid IGT's own `runExport` with the preset its Export screen makes.
//
//   const { files, warnings, notes } = await convert(inputs, { from: 'eaf', to: 'flextext' })
//
// `inputs` are `{name, bytes}` (or File objects). `files` is what the export
// gives, one file (a zip where the format makes one) as `{name, bytes}`.
// `warnings` are what the app would show after the import and the export,
// `notes` what the conversion decided that a screen would have asked.

import { readLanguages } from '../../plaid-igt/src/domain/igtConfig.js';
import { discoverExportLayers } from '../../plaid-igt/src/export/exportLayers.js';
import { newPreset } from '../../plaid-igt/src/export/presets.js';
import { runExport } from '../../plaid-igt/src/export/runExport.js';
import { memCore } from './core/memCore.js';
import { IMPORTS, importFiles } from './importers.js';

/** The export formats, by the id `convert` takes as `to` (src/export/presets.js). */
export const EXPORTS = {
  flextext: 'FLEx (.flextext, with LIFT for a lexicon)',
  cldf: 'CLDF dataset (.zip)',
  elan: 'ELAN (.eaf)',
  textgrid: 'Praat TextGrid',
  srt: 'SubRip subtitles (.srt)',
  vtt: 'WebVTT subtitles (.vtt)',
  latex: 'LaTeX book (.zip)',
  plaintext: 'Plain text',
  'plaid-igt-json': 'Plaid IGT archive (.zip)',
};

/** The formats that are a recording's times and nothing without them. */
const TIMED = new Set(['textgrid', 'srt', 'vtt']);

/** Whether the stand-in's project holds any token on its time-alignment layer. */
const isAligned = (store, projectId) => {
  const layers = new Set(
    [...store.tokenLayers.values()]
      .filter((l) => l.project === projectId && l.config?.plaid?.role === 'time-alignment')
      .map((l) => l.id),
  );
  for (const t of store.tokens.values()) if (layers.has(t.layer)) return true;
  return false;
};

/** Every format, `{id, label, direction}`. */
export const listFormats = () => {
  const ids = new Set([...Object.keys(IMPORTS), ...Object.keys(EXPORTS)]);
  return [...ids].map((id) => ({
    id,
    label: IMPORTS[id]?.label ?? EXPORTS[id],
    direction: IMPORTS[id] && EXPORTS[id] ? 'both' : IMPORTS[id] ? 'in' : 'out',
  }));
};

/**
 * Export project `projectId` on `client` as format `to`, with the preset the
 * Export screen makes for it, `options` laid over the preset's own.
 * Returns `{files: [{name, bytes}], warnings}`.
 */
export async function exportProject(client, projectId, to, { options = {}, onProgress } = {}) {
  if (!EXPORTS[to]) {
    throw new Error(
      `Unknown output format "${to}". Output formats: ${Object.keys(EXPORTS).join(', ')}.`,
    );
  }
  const project = await client.projects.get(projectId);
  const preset = newPreset(
    to,
    discoverExportLayers(project),
    'Converter',
    readLanguages(project.config),
  );
  const out = await runExport({
    client,
    project,
    preset: { ...preset, options: { ...preset.options, ...options } },
    scope: { type: 'project' },
    onProgress,
  });
  return {
    files: [{ name: out.filename, bytes: new Uint8Array(await out.blob.arrayBuffer()) }],
    warnings: out.warnings ?? [],
  };
}

/**
 * Convert `inputs` from format `from` to format `to`. A format of times
 * (TextGrid, SRT, VTT) is refused when nothing imported is timed. `name` names the
 * project, which the export names its files after (else the import's own
 * default). Throws when the stand-in met a request it does not model, even
 * where the app went on past it, since the output could then differ from
 * what Plaid gives.
 */
export async function convert(inputs, { from, to, name = null, options = {}, onProgress } = {}) {
  if (!EXPORTS[to]) {
    throw new Error(
      `Unknown output format "${to}". Output formats: ${Object.keys(EXPORTS).join(', ')}.`,
    );
  }
  const core = memCore();
  const imported = await importFiles(core.client, { from, files: inputs, name });
  // A file of times from a source with none would be empty (CONVSCOPE 8).
  if (TIMED.has(to) && !isAligned(core.store, imported.projectId)) {
    throw new Error(
      `${EXPORTS[to]} holds times in a recording, and nothing read from these files is timed, so there is nothing to convert to it.`,
    );
  }
  const exported = await exportProject(core.client, imported.projectId, to, {
    options,
    onProgress,
  });
  if (core.gaps.length) {
    throw new Error(
      `The conversion asked what the stand-in does not model:\n${core.gaps.join('\n')}`,
    );
  }
  return {
    files: exported.files,
    warnings: [...imported.warnings, ...exported.warnings],
    notes: imported.notes,
  };
}
