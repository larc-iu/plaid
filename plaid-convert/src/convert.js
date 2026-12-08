// A conversion with no server: the files read by Plaid IGT's own importers,
// then written by Plaid IGT's own exporters (writeExport.js) with the preset
// its Export screen makes. A format whose importer plans what it makes (ELAN,
// TextGrid, SRT and VTT: its review has a `plan`) is written straight from
// that plan, read as the project it would make (planReads.js). The others
// are imported into the in-memory stand-in for core, and what it then holds
// is read out of it once (domain/readProject.js) and written the same way.
//
//   const described = await describe(inputs, { from: 'eaf' })
//   // { from, files, choices, problems, notes, targets }
//   described.choices.name.value = 'Story'
//   const { files, warnings, notes, losses } = await convert(inputs, {
//     from: 'eaf', to: 'flextext', choices: described.choices })
//   const report = await losses(inputs, { from: 'eaf', choices })
//
// `inputs` are `{name, bytes}` (or File objects). `describe` reads them and
// says what the import would ask (choices.js has their shape), what stops it
// (`problems`), and which output formats can take what was read (`targets`).
// `convert` takes the same choices back, any of them changed, and refuses one
// that is not on offer. `files` is what the export gives, one file (a zip
// where the format makes one) as `{name, bytes}`. `warnings` are what the
// app would show after the import and the export, `notes` what the
// conversion decided that a screen would have shown or asked.
//
// `losses` is the loss report (plaid-igt/src/fidelity/lossReport.js): the
// kinds of data the imported project holds, what the source's reader left
// out (`notRead`), and what the target has no place for. `losses()` gives
// the same report for every target on offer, importing but not exporting,
// so a page can show what each target would lose before one is chosen.

import { readLanguages } from '../../plaid-igt/src/domain/igtConfig.js';
import { discoverExportLayers } from '../../plaid-igt/src/export/exportLayers.js';
import { newPreset } from '../../plaid-igt/src/export/presets.js';
import { runExport } from '../../plaid-igt/src/export/runExport.js';
import { readsSource, writeExport } from '../../plaid-igt/src/export/writeExport.js';
import { readProject } from '../../plaid-igt/src/domain/readProject.js';
import { snapshotOfReads } from '../../plaid-igt/src/fidelity/snapshot.js';
import {
  fieldsLeftOut,
  lossReport,
  projectFeatures,
} from '../../plaid-igt/src/fidelity/lossReport.js';
import { memCore } from './core/memCore.js';
import { LIMITS } from './served/server.js';
import { readPlan } from './planReads.js';
import { unzipSync } from 'fflate';
import { IMPORTS, messagesOf, readSource, reviewSource } from './importers.js';
import { ChoiceError } from './choices.js';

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

/** The output formats that can take what a review read, in EXPORTS' order. */
const targetsOf = (review) =>
  Object.keys(EXPORTS).filter(
    (to) => (!review.lexiconOnly || to === 'plaid-igt-json') && (review.timed || !TIMED.has(to)),
  );

/** Why `to` cannot take what a review read, or null. */
const refusalOf = (review, to) => {
  if (review.lexiconOnly && to !== 'plaid-igt-json') {
    return `${EXPORTS[to]} holds texts, and a lexicon table has none: it converts to the Plaid IGT archive only.`;
  }
  if (TIMED.has(to) && !review.timed) {
    return `${EXPORTS[to]} holds times in a recording, and nothing read from these files is timed, so there is nothing to convert to it.`;
  }
  return null;
};

/**
 * Read `inputs` as format `from` and say, without converting: `choices`
 * (what the import asks, each with the value it would use, `choices` given
 * here laid over the suggestions), `problems` (what refuses the import as it
 * stands, each a sentence), `notes` (what it decides that a screen would
 * have shown) and `targets` (the output formats that can take it). Refuses a
 * choice that is not on offer, with a ChoiceError.
 */
export async function describe(inputs, { from, choices = {} } = {}) {
  const source = await readSource(from, inputs);
  const review = reviewSource(source, {
    choices,
    limits: await memCore().client.server.limits(),
  });
  return {
    from,
    files: source.files,
    choices: review.choices,
    problems: review.problems,
    notes: review.notes,
    targets: targetsOf(review),
  };
}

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

/** The preset the Export screen makes for `project` and format `to`, `options` laid over its own. */
const presetFor = (project, to, options = {}) => {
  // A preset the converter makes for the run and keeps nowhere, so it needs
  // no id of its own.
  const preset = newPreset(
    to,
    discoverExportLayers(project),
    'Converter',
    readLanguages(project.config),
    'converter',
  );
  return { ...preset, options: { ...preset.options, ...options } };
};

/**
 * The loss report for a project as it reads (`reads`, plaid-igt's
 * view/reads.js), imported from format `from`, for the export formats
 * `targets`, each exported with its preset and `options` over it. Plaid's
 * own project settings and an import's stamps count only when the source is
 * a Plaid IGT archive: from any other format the conversion's own setup and
 * import made them.
 */
export async function reportLosses(
  reads,
  { from, targets, notRead = [], options = {}, measured = {} },
) {
  const fromPlaid = from === 'native';
  const { project } = reads;
  const snapshot = await snapshotOfReads(reads, { media: false });
  const leftOut = Object.fromEntries(
    targets.map((to) => [to, fieldsLeftOut(snapshot, presetFor(project, to, options).options)]),
  );
  return lossReport(projectFeatures(snapshot, { fromPlaid }), {
    targets,
    notRead,
    fromPlaid,
    leftOut,
    measured,
    snapshot,
    source: 'files',
  });
}

/**
 * The import each export format is read back through, for the formats whose
 * loss list judges a round trip. The FLEx list judges what FieldWorks reads,
 * and Plaid's .flextext reader reads less (no LIFT, no times), so a FLEx
 * export is not read back, and nothing reads LaTeX or plain text.
 */
export const READ_BACK = Object.freeze({
  cldf: 'cldf',
  elan: 'eaf',
  textgrid: 'textgrid',
  srt: 'srt',
  vtt: 'vtt',
  'plaid-igt-json': 'native',
});

/** An export's files as the import reading it back takes them. */
export function readBackFiles(to, files) {
  if (to === 'cldf' || to === 'plaid-igt-json') return files;
  const out = [];
  for (const f of files) {
    const zipped = f.bytes[0] === 0x50 && f.bytes[1] === 0x4b;
    if (!zipped) {
      out.push(f);
      continue;
    }
    for (const [path, bytes] of Object.entries(unzipSync(f.bytes))) {
      if (path.endsWith('/')) continue;
      const name = path.split('/').pop();
      // The .flextext reader reads no LIFT, and says so of every other file.
      if (to === 'flextext' && !/\.flextext$/i.test(name)) continue;
      // A README beside the files is for the person, not the reader.
      if (/^readme/i.test(name)) continue;
      out.push({ name, bytes });
    }
  }
  return out;
}

/**
 * What reading `files`, an export to `to`, back counts of each catalog
 * feature, as a Map of id to count, or null when the converter does not read
 * that format back or its reader refuses the file.
 */
async function measureBack(to, files, fromPlaid) {
  if (!READ_BACK[to]) return null;
  try {
    const again = await importWithoutServer(readBackFiles(to, files), {
      from: READ_BACK[to],
      choices: { name: { value: 'Read back' } },
    });
    const snapshot = await snapshotOfReads(again.reads, { media: false });
    return new Map(projectFeatures(snapshot, { fromPlaid }).map((f) => [f.id, f.count]));
  } catch {
    return null;
  }
}

/** Throws when the stand-in met a request it does not model. */
const checkGaps = (imported) => {
  if (imported.gaps.length) {
    throw new Error(
      `The conversion asked what the stand-in does not model:\n${imported.gaps.join('\n')}`,
    );
  }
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

const unknownFormat = (to) =>
  `Unknown output format "${to}". Output formats: ${Object.keys(EXPORTS).join(', ')}.`;

/**
 * Export project `projectId` on `client` as format `to`, with the preset the
 * Export screen makes for it, `options` laid over the preset's own, stamped
 * with `exportedAt` (an ISO time, now unless given).
 * Returns `{files: [{name, bytes}], warnings}`.
 */
export async function exportProject(
  client,
  projectId,
  to,
  { options = {}, onProgress, exportedAt = new Date().toISOString() } = {},
) {
  if (!EXPORTS[to]) throw new Error(unknownFormat(to));
  const project = await client.projects.get(projectId);
  const out = await runExport({
    client,
    project,
    preset: presetFor(project, to, options),
    scope: { type: 'project' },
    onProgress,
    exportedAt,
  });
  return {
    files: [{ name: out.filename, bytes: new Uint8Array(await out.blob.arrayBuffer()) }],
    warnings: out.warnings ?? [],
  };
}

/**
 * Export a project as it reads (`reads`, plaid-igt's view/reads.js) as format
 * `to`, as `exportProject` exports one from a server, stamped with
 * `exportedAt` (an ISO time). The same reads and time give the same bytes.
 * Returns `{files: [{name, bytes}], warnings}`.
 */
export async function exportReads(reads, to, { options = {}, onProgress, exportedAt } = {}) {
  if (!EXPORTS[to]) throw new Error(unknownFormat(to));
  const { project } = reads;
  const out = await writeExport(readsSource(reads), {
    project,
    preset: presetFor(project, to, options),
    scope: { type: 'project' },
    exportedAt,
    onProgress,
  });
  return {
    files: [{ name: out.filename, bytes: new Uint8Array(await out.blob.arrayBuffer()) }],
    warnings: out.warnings ?? [],
  };
}

/**
 * Convert `inputs` from format `from` to format `to`, with `choices` (as
 * `describe` gives them, any changed) over the screens' suggestions and
 * `options` over the export preset's. Refuses, with a ChoiceError, a choice
 * not on offer, an import a screen would not run (`describe`'s problems), and
 * a target that cannot take what was read (a format of times when nothing is
 * timed). Throws when the stand-in met a request it does not model, even
 * where the app went on past it, since the output could then differ from
 * what Plaid gives. `onProgress` gets the import's events as
 * `{stage: 'import', phase, ...}` (phase 'read' while the files are read,
 * then those importers.js's setupProgress lists),
 * then the export's as `{stage: 'export', done, total, name}`, then
 * `{stage: 'losses'}` while the loss report is made (`losses` in the result).
 * Where the converter reads the format back (READ_BACK), the report counts
 * what really came back, which `measure: false` leaves out: then the
 * report says what the format's loss list says. `exportedAt` (an ISO time,
 * now unless given) is the time the files say they were written: the same
 * inputs, choices and time give the same bytes.
 */
export async function convert(
  inputs,
  {
    from,
    to,
    choices = {},
    options = {},
    onProgress,
    measure = true,
    exportedAt = new Date().toISOString(),
  } = {},
) {
  if (!EXPORTS[to]) throw new ChoiceError(unknownFormat(to));
  const imported = await importWithoutServer(inputs, { from, choices, to, onProgress });
  // A file of times from a source with none would be empty (CONVSCOPE 8):
  // checked again on what was imported, whatever the review expected.
  if (TIMED.has(to) && !imported.aligned) {
    throw new ChoiceError(refusalOf({ timed: false }, to));
  }
  const exported = await exportReads(imported.reads, to, {
    options,
    exportedAt,
    onProgress: onProgress && ((p) => onProgress({ stage: 'export', ...p })),
  });
  onProgress?.({ stage: 'losses' });
  const measured = measure ? await measureBack(to, exported.files, from === 'native') : null;
  const report = await reportLosses(imported.reads, {
    from,
    targets: [to],
    notRead: imported.notRead,
    options,
    measured: measured ? { [to]: measured } : {},
  });
  checkGaps(imported);
  return {
    files: exported.files,
    warnings: [...imported.warnings, ...exported.warnings],
    notes: imported.notes,
    losses: report,
  };
}

/**
 * The loss report for `inputs` read as format `from` with `choices`, for
 * every output format that can take what was imported, without exporting:
 * `{from, catalog, scope, fromPlaid, features, notRead, targets, warnings,
 * notes}`, `targets` one report per format in EXPORTS' order (lossReport.js
 * has their shape). Refuses what `convert` refuses before it exports.
 * `onProgress` gets the import's events, then `{stage: 'losses'}`.
 */
export async function losses(inputs, { from, choices = {}, onProgress } = {}) {
  const imported = await importWithoutServer(inputs, { from, choices, onProgress });
  onProgress?.({ stage: 'losses' });
  const report = await reportLosses(imported.reads, {
    from,
    targets: targetsOf(imported.review).filter((to) => imported.aligned || !TIMED.has(to)),
    notRead: imported.notRead,
  });
  checkGaps(imported);
  return {
    from,
    ...report,
    warnings: imported.warnings,
    notes: imported.notes,
  };
}

/** The ids of the time-alignment token layers a planned project makes. */
const alignmentLayers = (structure) =>
  new Set(
    (structure.project.textLayers || []).flatMap((xl) =>
      (xl.tokenLayers || [])
        .filter((tl) => tl.config?.plaid?.role === 'time-alignment')
        .map((tl) => tl.id),
    ),
  );

/** Whether a planned project holds any token on its time-alignment layer. */
const planAligned = (structure) => {
  const layers = alignmentLayers(structure);
  return (structure.documents || []).some((d) =>
    (d.textLayers || []).some((xl) =>
      (xl.tokenLayers || []).some((tl) => tl.tokens?.length && layers.has(tl.id)),
    ),
  );
};

/**
 * Import `inputs` as format `from` with no server, refusing what `describe`
 * would call a problem and, with `to`, a target that cannot take what was
 * read. A format whose importer plans what it makes is read as the project
 * its plan would make (planReads.js), any other is imported into a fresh
 * stand-in and read out of it. Answers `{reads, projectId, aligned, warnings,
 * notes, notRead, gaps, review}`, `reads` the project as it reads (plaid-igt's
 * view/reads.js), and for the stand-in's formats `client` too, the stand-in's
 * client, and `gaps`, what it met and does not model. `convert` and `losses`
 * export and report from `reads`, and the tests and the parity run compare
 * it with a core.
 */
export async function importWithoutServer(inputs, { from, choices = {}, to, onProgress } = {}) {
  onProgress?.({ stage: 'import', phase: 'read' });
  const source = await readSource(from, inputs);
  const review = reviewSource(source, { choices, limits: { ...LIMITS } });
  if (review.problems.length) throw new ChoiceError(review.problems.join('\n'));
  const refused = to && refusalOf(review, to);
  if (refused) throw new ChoiceError(refused);
  if (review.plan) {
    const structure = review.plan();
    const { reads, warnings: after } = await readPlan(structure);
    // In the order the run gives them: the plan's own, then what sending it
    // said.
    const warnings = [...(structure.warnings || []).map((w) => w.text), ...after];
    return {
      reads,
      projectId: structure.project.id,
      aligned: planAligned(structure),
      warnings,
      notes: [...review.notes],
      notRead: [...review.notRead, ...messagesOf(warnings)],
      gaps: [],
      review,
    };
  }
  const core = memCore();
  const imported = await review.run(core.client, {
    onProgress: onProgress && ((p) => onProgress({ stage: 'import', ...p })),
  });
  return {
    reads: await readProject(core.client, imported.projectId, {
      users: true,
      tokenLayers: true,
    }),
    client: core.client,
    projectId: imported.projectId,
    aligned: isAligned(core.store, imported.projectId),
    warnings: imported.warnings,
    notes: [...review.notes, ...(imported.notes ?? [])],
    notRead: [...review.notRead, ...imported.notRead],
    gaps: core.gaps,
    review,
  };
}
