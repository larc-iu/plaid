// Each import format read and imported into a new project the way its screen
// does it, with every choice the screen asks a person left at the screen's
// own suggestion. The reading and building are Plaid IGT's own code, and the
// run is `runProjectImport`, which the screens run too. Only the defaults the
// screens compute inline are restated here, each marked with where it comes
// from (phase 3 moves them into plaid-igt beside their screens).
//
//   const imported = await importFiles(client, { from: 'eaf', files, name })
//   // { projectId, warnings, notes }
//
// `files` are `{name, bytes}` (or File objects). `name` is the project's
// name, else the screen's default. `warnings` are what the screen would
// show the person, `notes` what the converter decided that a screen would
// have asked about.

import { readFwbackup } from '../../plaid-igt/src/import/flex/fwbackup.js';
import { parseFwdata } from '../../plaid-igt/src/import/flex/fwdataParser.js';
import { parseFlextextFiles } from '../../plaid-igt/src/import/flex/flextextParser.js';
import { buildDocuments } from '../../plaid-igt/src/import/flex/buildDocuments.js';
import { deriveImportConfig, runImport } from '../../plaid-igt/src/import/flex/importEngine.js';
import { matchRecordings } from '../../plaid-igt/src/import/flex/recordings.js';
import { readCldfDataset } from '../../plaid-igt/src/import/cldf/readDataset.js';
import {
  buildCldfDocuments,
  deriveImportOptions,
} from '../../plaid-igt/src/import/cldf/buildDocuments.js';
import {
  deriveSetupData as cldfSetupData,
  runCldfImport,
} from '../../plaid-igt/src/import/cldf/importEngine.js';
import { readEaf } from '../../plaid-igt/src/import/elan/readEaf.js';
import { readTextGridFile } from '../../plaid-igt/src/import/elan/readTextGrid.js';
import { readSubtitles } from '../../plaid-igt/src/import/subtitles/readSubtitles.js';
import { compareSchemas, validateBatch } from '../../plaid-igt/src/import/elan/schema.js';
import { fieldWorksFieldNames } from '../../plaid-igt/src/import/elan/tierNaming.js';
import { fieldTierEntries } from '../../plaid-igt/src/components/projects/elan/useElanBatch.js';
import {
  buildElanBatch,
  defaultFieldName,
  matchMediaFiles,
} from '../../plaid-igt/src/import/elan/buildDocuments.js';
import {
  deriveSetupData as elanSetupData,
  runElanImport,
} from '../../plaid-igt/src/import/elan/importEngine.js';
import { readNativeArchive } from '../../plaid-igt/src/import/native/readArchive.js';
import {
  deriveSetupData as nativeSetupData,
  runNativeImport,
} from '../../plaid-igt/src/import/native/importEngine.js';
import { NATIVE_IMPORT_KIND } from '../../plaid-igt/src/domain/importFinish.js';
import { setupDataFor } from '../../plaid-igt/src/import/project.js';
import { runProjectImport } from '../../plaid-igt/src/import/runProjectImport.js';
import { decodeText } from '../../plaid-ui/src/lib/textFile.js';

/** A file as `{name, bytes}` from either shape. */
async function asBytes(file) {
  if (file.bytes) return { name: file.name, bytes: file.bytes };
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
}

/** A File (Node has the global) for `{name, bytes}`. */
const asFile = ({ name, bytes }) => new File([bytes], name);

const MEDIA = /\.(wav|mp3|m4a|aac|ogg|oga|opus|flac|mp4|m4v|mov|webm|mkv|avi)$/i;

// ---------------------------------------------------------------------------
// FLEx: .fwbackup and .flextext (ImportFlexProject.jsx)

/**
 * The analysis writing systems that carry data, the project's order first:
 * what the FLEx screen ticks when a file is read (`handleFiles` in
 * ImportFlexProject.jsx, copied, guarded by importers.source.test.js).
 */
function analysisWssAvailable(ir) {
  const used = new Set([
    ...ir.wsUsage.wordGloss,
    ...ir.wsUsage.morphGloss,
    ...ir.wsUsage.freeTranslation,
    ...ir.wsUsage.literalTranslation,
    ...ir.wsUsage.note,
    ...ir.wsUsage.lexGloss,
    ...ir.wsUsage.lexDefinition,
  ]);
  return [
    ...ir.writingSystems.analysis.filter((ws) => used.has(ws)),
    ...[...used].filter((ws) => !ir.writingSystems.analysis.includes(ws)),
  ];
}

async function importFlex(client, { format, files, name }) {
  const flextext = format === 'flextext';
  const warnings = [];
  let read;
  if (flextext) {
    const picked = files.filter((f) => /\.flextext$/i.test(f.name));
    if (!picked.length) throw new Error('No .flextext files among those chosen');
    const ir = parseFlextextFiles(
      picked.map((f) => ({ name: f.name, xml: decodeText(f.bytes, f.name) })),
    );
    for (const f of files) {
      if (!picked.includes(f)) ir.warnings.unshift(`${f.name} is not a .flextext file. Not read.`);
    }
    const one = picked.length === 1;
    read = {
      sourceName: one ? picked[0].name : `${picked[0].name} and ${picked.length - 1} more`,
      projectName: one ? picked[0].name.replace(/\.flextext$/i, '') : '',
      ir,
      media: [],
    };
  } else {
    const backups = files.filter((f) => /\.(fwbackup|zip)$/i.test(f.name));
    if (!backups.length) throw new Error('No .fwbackup file among those chosen');
    if (backups.length > 1) throw new Error('Choose one .fwbackup file');
    const { name: projectName, xml } = readFwbackup(backups[0].bytes);
    read = {
      sourceName: projectName,
      projectName,
      ir: parseFwdata(xml),
      // The screen keeps only the recordings a browser plays, converting an
      // ADPCM WAV (readyRecordings): here each is taken as it is.
      media: files.filter((f) => MEDIA.test(f.name)).map(asFile),
    };
  }
  const { ir } = read;
  const build = buildDocuments(ir);
  if (build.documents.length === 0) {
    throw new Error(
      flextext ? 'No texts found in these files' : 'No interlinear texts found in this backup',
    );
  }
  warnings.push(...ir.warnings);
  for (const d of build.documents) warnings.push(...d.warnings.map((w) => `${d.name}: ${w}`));

  const projectName = (name ?? read.projectName) || 'FLEx project';
  const maxBytes = (await client.server.limits())?.mediaFileBytes ?? null;
  const recordings = matchRecordings({
    documents: build.documents,
    selected: new Set(build.documents.map((d) => d.guid)),
    mediaFiles: read.media,
    maxBytes,
  });
  const filteredBuild = {
    ...build,
    documents: build.documents.map((d) => ({
      ...d,
      mediaFile: recordings.byFile.get(d.guid) ?? null,
    })),
  };
  const live = deriveImportConfig(ir, filteredBuild, {
    analysisWss: analysisWssAvailable(ir),
    posWs: ir.posWs ?? null,
    lexiconFields: ir.lexiconFields.map((f) => f.name),
  });
  const config = {
    ...live,
    orthographies: live.orthographies.map((o) => ({ ws: o.ws, name: o.ws })),
    variants: false,
  };
  const vocabName = flextext ? null : `${projectName} Lexicon`;
  const { projectId, result } = await runProjectImport({
    client,
    kind: flextext ? 'FLEx .flextext' : 'FLEx',
    source: read.sourceName,
    setupData: setupDataFor({
      projectName,
      orthographies: config.orthographies.map((o) => o.name),
      fields: config.fields.map((f) => ({
        name: f.name,
        scope: f.scope,
        lang: f.ws ?? null,
        lexiconField: f.lexiconField,
        sentenceRole: f.sentenceRole,
      })),
      vocabularies: flextext ? [] : [{ id: 'new-flex-lexicon', name: vocabName }],
      documentMetadata: config.documentMetadata.map((m) => m.name),
    }),
    vocabId: async ({ setup }) =>
      flextext ? null : (setup.resources.vocabularies?.[0]?.id ?? null),
    requireVocab: flextext ? null : 'The lexicon this import writes into is not on the project.',
    run: ({ projectId: id, vocabId, shouldStop, onEntriesMade }) =>
      runImport({
        operation: flextext ? 'Import FLEx texts' : 'Import FLEx project',
        format,
        client,
        projectId: id,
        build: filteredBuild,
        lexicon: ir.lexicon,
        config,
        vocabId,
        shouldStop,
        onEntriesMade,
      }),
  });
  return { projectId, warnings: [...warnings, ...(result?.warnings ?? [])], notes: [] };
}

// ---------------------------------------------------------------------------
// CLDF (ImportCldfProject.jsx)

async function importCldf(client, { files, name }) {
  const zips = files.filter((f) => /\.zip$/i.test(f.name));
  if (zips.length !== 1) throw new Error('Choose one CLDF dataset (.zip)');
  const dataset = readCldfDataset(zips[0].bytes);
  const build = buildCldfDocuments(dataset, deriveImportOptions(dataset));
  const projectName = name ?? (dataset.title || zips[0].name.replace(/\.zip$/i, ''));
  const { projectId, result } = await runProjectImport({
    client,
    kind: 'CLDF',
    source: dataset.title ?? null,
    setupData: cldfSetupData(build, projectName),
    run: ({ projectId: id, shouldStop }) =>
      runCldfImport({ client, projectId: id, build, shouldStop }),
  });
  return {
    projectId,
    warnings: [...(dataset.warnings || []), ...(build.warnings || []), ...(result?.warnings ?? [])],
    notes: [],
  };
}

// ---------------------------------------------------------------------------
// ELAN, TextGrid and subtitles (ImportElanProject.jsx and useElanBatch.js)

const ANNOTATIONS = /\.(eaf|textgrid|srt|vtt)$/i;

/**
 * A new project's field names for the tiers in a field role, as the review
 * suggests them: `newFieldNames` in useElanBatch.js, which it does not
 * export (its one line is copied, guarded by importers.source.test.js).
 */
const newProjectFieldNames = (nodes, roles) => fieldWorksFieldNames(fieldTierEntries(nodes, roles));

async function importElan(client, { files, name }) {
  const annotated = files.filter((f) => ANNOTATIONS.test(f.name));
  if (!annotated.length) throw new Error('Choose one or more .eaf, .TextGrid, .srt or .vtt files.');
  const media = files.filter((f) => !ANNOTATIONS.test(f.name)).map(asFile);
  const parsed = [];
  for (const f of annotated) {
    parsed.push(
      /\.textgrid$/i.test(f.name)
        ? await readTextGridFile(asFile(f))
        : /\.(srt|vtt)$/i.test(f.name)
          ? readSubtitles(decodeText(f.bytes, f.name), f.name)
          : readEaf(decodeText(f.bytes, f.name), f.name),
    );
  }
  const notes = [];
  const comparison = compareSchemas(parsed);
  if (!comparison.consistent) {
    throw new Error(`The files read a tier differently: ${JSON.stringify(comparison.differences)}`);
  }
  // The review holds the import until each pair of tier names that differ
  // only in spelling is merged or kept apart. Keeping them apart decides
  // nothing on the files' behalf.
  if (comparison.nearMisses?.length) {
    notes.push(
      `Tier names that differ only in spelling were kept apart: ${comparison.nearMisses
        .map((g) => g.names?.join(' / ') ?? g.fold)
        .join('; ')}`,
    );
  }
  const roles = comparison.suggested;
  const problems = validateBatch(comparison, roles);
  if (problems.length) {
    throw new Error(`The suggested tier roles are refused: ${JSON.stringify(problems)}`);
  }
  const placed = newProjectFieldNames(comparison.nodes, roles) ?? {};
  const fieldNames = Object.fromEntries(
    comparison.nodes.map((n) => [n.key, placed[n.key] ?? defaultFieldName(n)]),
  );
  const matched = matchMediaFiles(parsed, media);
  if (matched.unmatched?.length) {
    notes.push(
      `No file names these recordings: ${matched.unmatched.map((f) => f.name).join(', ')}`,
    );
  }
  const build = buildElanBatch(comparison, roles, {
    fieldNames,
    mediaByFile: matched.byFile,
    mediaTracks: matched.tracks,
    recordMediaName: true,
    ignoredTokens: undefined,
  });
  // Several recordings of one document are mixed into one in the browser
  // (OfflineAudioContext), which Node does not have, and the engine then
  // imports the document with none: said here, since the engine says nothing.
  const unmixed = build.documents.filter((d) => !d.mediaFile && d.mediaTracks?.length >= 2);
  const mixWarnings = unmixed.map(
    (d) =>
      `"${d.name}": its ${d.mediaTracks.length} recordings are mixed into one only in the browser, so it is converted with no recording.`,
  );
  const projectName = name ?? 'ELAN corpus';
  const { projectId, result } = await runProjectImport({
    client,
    kind: 'ELAN',
    source: null,
    setupData: elanSetupData(build, projectName),
    // No mix: several recordings of one document are mixed in the browser
    // (OfflineAudioContext), which Node does not have.
    run: ({ projectId: id, shouldStop }) =>
      runElanImport({ client, projectId: id, build, shouldStop }),
  });
  return { projectId, warnings: [...mixWarnings, ...(result?.warnings ?? [])], notes };
}

// ---------------------------------------------------------------------------
// The Plaid IGT archive (ImportNativeProject.jsx)

async function importNative(client, { files, name }) {
  const zips = files.filter((f) => /\.zip$/i.test(f.name));
  if (zips.length !== 1) throw new Error('Choose one Plaid IGT archive (.zip)');
  const archive = readNativeArchive(zips[0].bytes);
  const projectName =
    name ?? (archive.manifest.project?.name || zips[0].name.replace(/\.zip$/i, ''));
  const { projectId, result } = await runProjectImport({
    client,
    kind: NATIVE_IMPORT_KIND,
    source: archive.manifest?.project?.name ?? null,
    setupData: nativeSetupData(archive.manifest, projectName, archive.vocabularies),
    run: ({ projectId: id, shouldStop }) =>
      runNativeImport({ client, projectId: id, archive, shouldStop }),
  });
  return { projectId, warnings: result?.warnings ?? [], notes: [] };
}

// ---------------------------------------------------------------------------

/** The import formats, by the id `convert` takes as `from`, with the file extensions each reads. */
export const IMPORTS = {
  fwbackup: {
    label: 'FLEx backup (.fwbackup)',
    extensions: ['.fwbackup', '.zip'],
    run: (c, a) => importFlex(c, { ...a, format: 'fwbackup' }),
  },
  flextext: {
    label: 'FLEx interlinear text (.flextext)',
    extensions: ['.flextext'],
    run: (c, a) => importFlex(c, { ...a, format: 'flextext' }),
  },
  cldf: { label: 'CLDF dataset (.zip)', extensions: ['.zip'], run: importCldf },
  eaf: { label: 'ELAN (.eaf)', extensions: ['.eaf'], run: importElan },
  textgrid: { label: 'Praat TextGrid', extensions: ['.textgrid'], run: importElan },
  srt: { label: 'SubRip subtitles (.srt)', extensions: ['.srt'], run: importElan },
  vtt: { label: 'WebVTT subtitles (.vtt)', extensions: ['.vtt'], run: importElan },
  native: { label: 'Plaid IGT archive (.zip)', extensions: ['.zip'], run: importNative },
};

/** Import `files` as format `from` into a new project on `client`. */
export async function importFiles(client, { from, files, name = null }) {
  const format = IMPORTS[from];
  if (!format) {
    throw new Error(
      `Unknown input format "${from}". Input formats: ${Object.keys(IMPORTS).join(', ')}.`,
    );
  }
  const fits = (f) => format.extensions.some((e) => f.name.toLowerCase().endsWith(e));
  if (!files.some(fits)) {
    throw new Error(
      `"${from}" reads ${format.extensions.join(' or ')} files, and none of these is one: ${files
        .map((f) => f.name)
        .join(', ')}.`,
    );
  }
  const read = await Promise.all(files.map(asBytes));
  return format.run(client, { files: read, name });
}
