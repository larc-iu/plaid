// A conversion with no server: the files read by Plaid IGT's own importers,
// then written by Plaid IGT's own exporters (writeExport.js) with the preset
// its Export screen makes. Each importer plans what it makes, and the export
// is written straight from that plan, read as the project it would make
// (planReads.js).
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

import { readLanguages } from './igt/domain/igtConfig.js';
import { discoverExportLayers } from './igt/export/exportLayers.js';
import { newPreset } from './igt/export/presets.js';
import { readsSource, writeExport } from './igt/export/writeExport.js';
import { snapshotOfReads } from './igt/fidelity/snapshotReads.js';
import { fieldsLeftOut, lossReport, projectFeatures } from './igt/fidelity/lossReport.js';
import { LIMITS } from './served/server.js';
import { readPlan } from './planReads.js';
import { unzipSync } from 'fflate';
import { IMPORTS, messagesOf, planWarnings, readSource, reviewSource } from './importers.js';
import { ChoiceError } from './choices.js';
import { joined } from './messages.js';
import { baseOf } from './igt/import/elan/settings.js';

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
    return `${EXPORTS[to]} holds texts, and a word list has none: it converts to the Plaid IGT archive only.`;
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
 * choice that is not on offer, with a ChoiceError. `mint` is the id source
 * the review plans with (required, as in `convert`).
 */
export async function describe(inputs, { from, choices = {}, mint } = {}) {
  const source = await readSource(from, inputs);
  const review = reviewSource(source, {
    choices,
    limits: { ...LIMITS },
    mint,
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

/** The preset the Export screen makes for `project` and format `to`, `options` laid over its own. */
export const presetFor = (project, to, options = {}) => {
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
 * `choices` for reading back, as format `from`, files an export wrote.
 * Nothing in an ELAN file or a TextGrid states which tier holds the
 * sentences or the segments, and a tier with no annotations is left out
 * unless chosen. So each is answered as the export wrote it.
 *
 * ELAN: the sentences on the top tiers, the segments on the one tier inside
 * them (Included_In), the words dividing the sentences and the morphemes
 * the words, each field on a one-to-one tier under what it annotates,
 * values or none. In turn: each top tier not chosen is the sentences, each
 * such tier under the sentences not chosen is left out (a sentence keeps its
 * own times alone, the owner's ruling of 2026-12-20), a dividing tier
 * under the sentences the words and one under the words the morphemes, each
 * one-to-one tier under the morphemes their field, and each one-to-one tier
 * with no annotations under the sentences, words or morphemes their field.
 * `orthographies` names those the export wrote, each a one-to-one tier under
 * the words, named for it before any other tier is.
 *
 * TextGrid: every tier is a top tier. For each speaker the export writes the
 * sentences first, then the segments, then each line on the sentences' times.
 * The segments are left out: a sentence keeps its own times alone (the
 * owner's ruling of 2026-12-20).
 */
export async function readBackChoices(from, files, choices, mint, orthographies = []) {
  if (from === 'textgrid') {
    const { roles } = (await describe(files, { from, choices, mint })).choices;
    // Our export writes the sentences first and the segments second, in
    // every file: a tier's place is its name's less any "@", so a file of
    // speakers (`Sentence@Ana`) reads as one with none (`Sentence`).
    const bases = [...new Set(roles.items.map((i) => baseOf(i.key)))];
    const answers = {};
    for (const i of roles.items) {
      const n = bases.indexOf(baseOf(i.key));
      // An empty sentence tier starts left out: it is the sentences too, as
      // in a file of the same export with some.
      if (roles.value[i.key] != null && !(n === 0 && !i.about.annotations)) continue;
      // An empty tier can only be left out (or be the sentences).
      answers[i.key] =
        n === 0
          ? 'sentences'
          : !i.about.annotations || n === 1
            ? 'out'
            : // name-ok: the tier our own export writes the times of words on
              baseOf(i.key) === 'Word'
              ? 'words'
              : 'onSentence';
    }
    return { ...choices, roles: { value: { ...choices.roles?.value, ...answers } } };
  }
  if (from !== 'eaf') return choices;
  const answer = async (given, roleOf) => {
    const { roles } = (await describe(files, { from, choices: given, mint })).choices;
    const answers = roles.items
      .map((i) => [i.key, roleOf(i, roles.value[i.key], roles.value[i.about.parentKey])])
      .filter(([, role]) => role);
    if (!answers.length) return given;
    return {
      ...given,
      roles: { value: { ...given.roles?.value, ...Object.fromEntries(answers) } },
    };
  };
  const FIELD_OF = { sentences: 'onSentence', words: 'onWord', morphemes: 'onMorpheme' };
  // A top tier with no annotations starts left out (a document with no
  // sentences): it is the sentences too.
  let given = await answer(choices, (i, role) =>
    i.about.parent == null && (role == null || (role === 'out' && !i.about.annotations))
      ? 'sentences'
      : null,
  );
  given = await answer(given, (i, role, parent) =>
    role == null && i.about.stereotype === 'Included_In' && parent === 'sentences' ? 'out' : null,
  );
  // Our export's words divide the sentences and its morphemes the words:
  // nothing presets them, so the read-back answers them.
  const divides = (i) => /Subdivision$/.test(i.about.stereotype ?? '');
  given = await answer(given, (i, role, parent) =>
    role == null && divides(i) && parent === 'sentences' ? 'words' : null,
  );
  given = await answer(given, (i, role, parent) =>
    role == null && divides(i) && parent === 'words' ? 'morphemes' : null,
  );
  // Its morpheme fields are one-to-one under the morphemes, which nothing
  // presets (the owner, 2026-12-21): the read-back answers them.
  given = await answer(given, (i, role, parent) =>
    role == null && i.about.stereotype === 'Symbolic_Association' && parent === 'morphemes'
      ? 'onMorpheme'
      : null,
  );
  given = await answer(given, (i, role, parent) =>
    role === 'out' && i.about.stereotype === 'Symbolic_Association' && !i.about.annotations
      ? (FIELD_OF[parent] ?? null)
      : null,
  );
  return answer(given, (i, role, parent) =>
    parent === 'words' &&
    i.about.stereotype === 'Symbolic_Association' &&
    // name-ok: the tier names our own export gave its orthographies
    orthographies.includes(baseOf(i.about.name))
      ? 'spelling'
      : null,
  );
}

/**
 * What reading `files`, an export to `to`, back counts of each catalog
 * feature, as a Map of id to count, or null when the converter does not read
 * that format back or its reader refuses the file. `mint` is the id source
 * the read-back plans with, `convert`'s own, and `orthographies` those the
 * export wrote (readBackChoices). A TypeError or a ReferenceError
 * is a fault of the code (a required argument missing, say), not a refusal,
 * and is thrown rather than read as one.
 */
async function measureBack(to, files, fromPlaid, mint, orthographies) {
  if (!READ_BACK[to]) return null;
  try {
    const back = readBackFiles(to, files);
    const from = READ_BACK[to];
    const choices = await readBackChoices(
      from,
      back,
      { name: { value: 'Read back' } },
      mint,
      orthographies,
    );
    const again = await importWithoutServer(back, { from, choices, mint });
    const snapshot = await snapshotOfReads(again.reads, { media: false });
    return new Map(projectFeatures(snapshot, { fromPlaid }).map((f) => [f.id, f.count]));
  } catch (e) {
    if (e instanceof TypeError || e instanceof ReferenceError) throw e;
    return null;
  }
}

/** Every format, `{id, label, direction}`. */
export const listFormats = () => {
  const ids = new Set([...Object.keys(IMPORTS), ...Object.keys(EXPORTS)]);
  return [...ids].map((id) => ({
    id,
    label: IMPORTS[id]?.label ?? EXPORTS[id],
    direction: IMPORTS[id] && EXPORTS[id] ? 'both' : IMPORTS[id] ? 'in' : 'out',
  }));
};

export const unknownFormat = (to) =>
  `Unknown output format "${to}". Output formats: ${Object.keys(EXPORTS).join(', ')}.`;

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
 * timed). Throws a PlanGap when the plan holds what the reader does not
 * read, since the output could then differ from what Plaid gives.
 * `onProgress` gets `{stage: 'import', phase: 'read'}` while the files are
 * read and planned, then the export's events as `{stage: 'export', done,
 * total, name}`, then `{stage: 'losses'}` while the loss report is made
 * (`losses` in the result).
 * Where the converter reads the format back (READ_BACK), the report counts
 * what really came back, which `measure: false` leaves out: then the
 * report says what the format's loss list says. `exportedAt` (an ISO time)
 * is the time the files say they were written, and `mint` (a function
 * answering a fresh id each call: the client's uuidv7, or sequentialIds for
 * one that repeats) the source of every id the import makes. Both are
 * required, since the package reads no clock and no chance: the same
 * inputs, choices, time and id source give the same bytes. The converter's
 * tool (tool/index.js) passes now and uuidv7 where its caller gives none.
 */
export async function convert(
  inputs,
  { from, to, choices = {}, options = {}, onProgress, measure = true, exportedAt, mint } = {},
) {
  if (typeof exportedAt !== 'string') throw new TypeError('convert: exportedAt is required');
  if (!EXPORTS[to]) throw new ChoiceError(unknownFormat(to));
  const imported = await importWithoutServer(inputs, { from, choices, to, onProgress, mint });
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
  const { orthographies } = presetFor(imported.reads.project, to, options).options;
  const measured = measure
    ? await measureBack(to, exported.files, from === 'native', mint, orthographies)
    : null;
  const report = await reportLosses(imported.reads, {
    from,
    targets: [to],
    notRead: imported.notRead,
    options,
    measured: measured ? { [to]: measured } : {},
  });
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
export async function losses(inputs, { from, choices = {}, onProgress, mint } = {}) {
  const imported = await importWithoutServer(inputs, { from, choices, onProgress, mint });
  onProgress?.({ stage: 'losses' });
  const report = await reportLosses(imported.reads, {
    from,
    targets: targetsOf(imported.review).filter((to) => imported.aligned || !TIMED.has(to)),
    notRead: imported.notRead,
  });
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
 * read. Every importer plans what it makes, and the plan is read as the
 * project it would make (planReads.js). Answers `{reads, projectId, aligned,
 * warnings, notes, notRead, review}`, `reads` the project as it reads
 * (plaid-igt's view/reads.js). `convert` and `losses` export and report from
 * `reads`, and the tests and the parity run compare it with a core.
 */
export async function importWithoutServer(
  inputs,
  { from, choices = {}, to, onProgress, mint } = {},
) {
  onProgress?.({ stage: 'import', phase: 'read' });
  const source = await readSource(from, inputs);
  const review = reviewSource(source, { choices, limits: { ...LIMITS }, mint });
  if (review.problems.length) throw new ChoiceError(joined(review.problems, '\n'));
  const refused = to && refusalOf(review, to);
  if (refused) throw new ChoiceError(refused);
  const structure = review.plan();
  const { reads, warnings: after } = await readPlan(structure);
  // In the order the run gives them: what reading the files said, the
  // plan's own, then what sending it said.
  const warnings = [...(review.warningsBefore || []), ...planWarnings(structure), ...after];
  return {
    reads,
    projectId: structure.project.id,
    aligned: planAligned(structure),
    warnings,
    notes: [...review.notes],
    // A review whose warnings its own counts name already does not count
    // them again (a table's rows with values left out).
    notRead: [...review.notRead, ...(review.warningsCounted ? [] : messagesOf(warnings))],
    review,
  };
}
