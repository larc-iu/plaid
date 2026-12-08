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
import {
  compareSchemas,
  SCOPE_OF_ROLE,
  validateBatch,
} from '../../plaid-igt/src/import/elan/schema.js';
import { fieldWorksFieldNames } from '../../plaid-igt/src/import/elan/tierNaming.js';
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
import {
  ENRICH_FILL,
  CONFLICT_NEW,
  AMBIGUOUS_NEW,
  guessColumns,
  IGNORE,
  parseTable,
  planVocabImport,
  rowsToEntries,
} from '../../plaid-igt/src/import/vocabBulk.js';
import { readVocabFields } from '../../plaid-igt/src/domain/igtConfig.js';
import {
  exportedVocabFields,
  FIELD_TYPES,
  humanizeFieldName,
} from '../../plaid-igt/src/domain/vocabFields.js';
import { decodeText } from '../../plaid-ui/src/lib/textFile.js';
import { metadataOps } from '../../plaid-client-js/src/metadataOps.js';
import { withMintedIds } from '../../plaid-igt/src/domain/bulk.js';

/** A file as `{name, bytes}` from either shape. */
async function asBytes(file) {
  if (file.bytes) return { name: file.name, bytes: file.bytes };
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
}

/** A File (Node has the global) for `{name, bytes}`. */
const asFile = ({ name, bytes }) => new File([bytes], name);

const baseName = (name) => name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');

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
 * suggests them (`newFieldNames` and `fieldTierEntries` in useElanBatch.js,
 * copied, guarded by importers.source.test.js).
 */
const newProjectFieldNames = (nodes, roles) =>
  fieldWorksFieldNames(
    nodes
      .map((node) => ({
        key: node.key,
        name: defaultFieldName(node),
        scope: SCOPE_OF_ROLE[roles[node.key]],
      }))
      .filter((e) => e.scope),
  );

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
  return { projectId, warnings: result?.warnings ?? [], notes };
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
// A lexicon table (CSV or TSV) into a new project's vocabulary, with the
// writes Bulk Add makes (BulkAddDialog.jsx `runImport`, as the fidelity
// runner vocabTsv.mjs reproduces them): the columns guessed, the entries
// planned against an empty vocabulary, created in chunks.

const STRATEGIES = { enrich: ENRICH_FILL, conflict: CONFLICT_NEW, ambiguous: AMBIGUOUS_NEW };
const CHUNK = 500;

async function importLexicon(client, { files, name }) {
  const tables = files.filter((f) => /\.(tsv|csv|txt)$/i.test(f.name));
  if (tables.length !== 1) throw new Error('Choose one lexicon table (.tsv or .csv)');
  const [table] = tables;
  const projectName = name ?? baseName(table.name);
  const vocabName = `${projectName} Lexicon`;
  const notes = [];
  const { projectId, result } = await runProjectImport({
    client,
    kind: 'Lexicon table',
    source: table.name,
    setupData: setupDataFor({
      projectName,
      orthographies: [],
      fields: [],
      vocabularies: [{ id: 'new-lexicon', name: vocabName }],
      documentMetadata: [],
    }),
    vocabId: async ({ setup }) => setup.resources.vocabularies?.[0]?.id ?? null,
    requireVocab: 'The vocabulary this import writes into is not on the project.',
    run: async ({ vocabId }) => {
      const vocab = await client.vocabLayers.get(vocabId, true);
      const fieldNames = exportedVocabFields(readVocabFields(vocab.config))
        .filter((f) => f.type !== FIELD_TYPES.ITEM)
        .map((f) => f.name);
      const { rows } = parseTable(decodeText(table.bytes, table.name), table.name);
      const guess = guessColumns(rows, fieldNames, humanizeFieldName);
      const entries = rowsToEntries(rows, guess.mapping, {
        skip: guess.skip,
        hasHeader: guess.hasHeader,
        subHeader: guess.subHeader,
      });
      const plan = planVocabImport({
        entries,
        existingItems: vocab.items || [],
        fieldNames,
        caseInsensitive: false,
        strategies: STRATEGIES,
        overrides: {},
      });
      const ignored = guess.mapping.filter((f) => f === IGNORE);
      if (ignored.length) notes.push(`${ignored.length} column(s) of the table were not read`);
      await client.withOperation(`Bulk add to ${vocabName}`, async () => {
        const specs = withMintedIds(
          plan.creates.map((c) => ({
            vocabLayerId: vocabId,
            form: c.form,
            ...(Object.keys(c.metadata).length ? { metadata: c.metadata } : {}),
          })),
        );
        for (let i = 0; i < specs.length; i += CHUNK) {
          await client.vocabItems.bulkCreate(specs.slice(i, i + CHUNK));
        }
        for (let i = 0; i < plan.updates.length; i += CHUNK) {
          await client.vocabItems.bulkUpdate(
            plan.updates
              .slice(i, i + CHUNK)
              .map((u) => ({ id: u.id, metadata: metadataOps(u.patch) })),
          );
        }
      });
      return { imported: plan.creates.length, warnings: [] };
    },
  });
  return { projectId, warnings: result?.warnings ?? [], notes };
}

// ---------------------------------------------------------------------------

/** The import formats, by the id `convert` takes as `from`. */
export const IMPORTS = {
  fwbackup: {
    label: 'FLEx backup (.fwbackup)',
    run: (c, a) => importFlex(c, { ...a, format: 'fwbackup' }),
  },
  flextext: {
    label: 'FLEx interlinear text (.flextext)',
    run: (c, a) => importFlex(c, { ...a, format: 'flextext' }),
  },
  cldf: { label: 'CLDF dataset (.zip)', run: importCldf },
  eaf: { label: 'ELAN (.eaf)', run: importElan },
  textgrid: { label: 'Praat TextGrid', run: importElan },
  srt: { label: 'SubRip subtitles (.srt)', run: importElan },
  vtt: { label: 'WebVTT subtitles (.vtt)', run: importElan },
  native: { label: 'Plaid IGT archive (.zip)', run: importNative },
  lexicon: { label: 'Lexicon table (.tsv, .csv)', run: importLexicon },
};

/** Import `files` as format `from` into a new project on `client`. */
export async function importFiles(client, { from, files, name = null }) {
  const format = IMPORTS[from];
  if (!format) throw new Error(`Unknown import format: ${from}`);
  const read = await Promise.all(files.map(asBytes));
  return format.run(client, { files: read, name });
}
