// What the FLEx import asks a person, and what it suggests, with no React:
// reading the picked files, the defaults the review screen starts from, and
// turning the answers into the engine's build, config and setup. The review
// screen (ImportFlexProject.jsx) and the converter both run these, so a FLEx
// import answered the screen's way is the same import in either.

import { readFwbackup } from './fwbackup.js';
import { parseFwdata } from './fwdataParser.js';
import { parseFlextextFiles } from './flextextParser.js';
import { buildDocuments } from './buildDocuments.js';
import { setupDataFor } from '../project.js';
import { readTextFile } from '@ui/lib/textFile.js';
import { sameName } from '@ui/lib/nameKey.js';
import { t } from '@ui/lib/i18n.js';

/** The import record's kind and the audit label of each FieldWorks format. Stored, not shown. */
export const FLEX_FORMATS = {
  // i18n-ignore: stored
  fwbackup: { kind: 'FLEx', operation: 'Import FLEx project' },
  // i18n-ignore: stored
  flextext: { kind: 'FLEx .flextext', operation: 'Import FLEx texts' },
};

const MEDIA_EXTENSIONS =
  /\.(wav|mp3|m4a|aac|flac|ogg|oga|opus|wma|aif|aiff|mp4|m4v|mov|avi|mkv|webm|mpg|mpeg|wmv)$/i;

/** Whether a picked file is a recording, by its type or, where the browser gives none, its extension. */
export const isMediaFile = (f) =>
  /^(audio|video)\//.test(f.type || '') || MEDIA_EXTENSIONS.test(f.name);

/**
 * Read the picked files (File objects) as `format`: a backup is one file, and
 * names its project, and the recordings its texts were timed against may come
 * with it. A .flextext is one of any number, named for the texts it holds.
 * Throws with a message fit to show.
 *
 * @param options.readyMedia  (recordings) => the recordings the import takes,
 *   the screen's readyRecordings (which refuses what no browser plays).
 * @param options.beforeParse  awaited before the synchronous parse, the
 *   screen's chance to paint its spinner.
 * @returns {{sourceName, fileCount, projectName, ir, media}}
 */
export async function readFlexFiles(
  format,
  files,
  { readyMedia = async (m) => m, beforeParse = async () => {} } = {},
) {
  if (format !== 'flextext') {
    const backups = files.filter((f) => /\.(fwbackup|zip)$/i.test(f.name));
    if (!backups.length) throw new Error(t('No .fwbackup file among those chosen'));
    if (backups.length > 1) throw new Error(t('Choose one .fwbackup file'));
    const [backup] = backups;
    const bytes = new Uint8Array(await backup.arrayBuffer());
    await beforeParse();
    const { name, xml } = readFwbackup(bytes);
    return {
      sourceName: name,
      fileCount: 1,
      projectName: name,
      ir: parseFwdata(xml),
      media: await readyMedia(files.filter(isMediaFile)),
    };
  }
  const picked = files.filter((f) => /\.flextext$/i.test(f.name));
  if (!picked.length) throw new Error(t('No .flextext files among those chosen'));
  const texts = await Promise.all(
    picked.map(async (f) => ({ name: f.name, xml: await readTextFile(f, f.name) })),
  );
  await beforeParse();
  const ir = parseFlextextFiles(texts);
  for (const f of files) {
    if (!picked.includes(f)) {
      ir.warnings.unshift(t('{file} is not a .flextext file. Not read.', { file: f.name }));
    }
  }
  const one = picked.length === 1;
  return {
    // i18n-ignore: the source named in the import record, stored
    sourceName: one ? picked[0].name : `${picked[0].name} and ${picked.length - 1} more`,
    fileCount: picked.length,
    projectName: one ? picked[0].name.replace(/\.flextext$/i, '') : '',
    ir,
    media: [],
  };
}

/** The documents of a read (buildDocuments), refused when there are none. */
export function buildFlexDocuments(format, ir) {
  const build = buildDocuments(ir);
  if (build.documents.length === 0) {
    throw new Error(
      format === 'flextext'
        ? t('No texts found in these files')
        : t('No interlinear texts found in this backup'),
    );
  }
  return build;
}

/** The analysis writing systems that actually carry data, the project's order first. */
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

/**
 * Variants and complex forms are references between entries. Off unless
 * asked for: they are FLEx's own structure, not everyone's.
 */
export const VARIANTS_BY_DEFAULT = false;

/**
 * What the review screen starts from once a file is read: every text, every
 * analysis writing system that carries data, the file's own POS language,
 * every other lexicon field the file has values for (the parser only reports
 * fields with text, so this is "keep what is there": an unticked default cost
 * the CLDF importer its POS tier and here would silently drop the notes fields
 * of a whole dictionary), each orthography named by its writing system, and a
 * new lexicon under the default name (`lexiconName` null).
 */
export const flexDefaults = (ir, build) => ({
  texts: build.documents.map((d) => d.guid),
  analysisWss: analysisWssAvailable(ir),
  posWs: ir.posWs ?? null,
  lexiconFields: ir.lexiconFields.map((f) => f.name),
  orthographyNames: Object.fromEntries(build.orthographyWss.map((ws) => [ws, ws])),
  lexiconMode: 'new',
  lexiconName: null,
  variants: VARIANTS_BY_DEFAULT,
});

/** The name of a new lexicon nobody has named. */
// i18n-ignore: a default vocabulary name, stored
export const defaultLexiconName = (projectName) => `${projectName.trim()} Lexicon`;

/** The build narrowed to the chosen texts (a Set of guids), each with its recording. */
export const selectedBuild = (build, texts, recordings) => ({
  ...build,
  documents: build.documents
    .filter((d) => texts.has(d.guid))
    .map((d) => ({ ...d, mediaFile: recordings.byFile.get(d.guid) ?? null })),
});

/** The engine's config: deriveImportConfig's, with the orthographies' names and the variants answer. */
export const runConfig = (liveConfig, orthographyNames, variants) => ({
  ...liveConfig,
  orthographies: liveConfig.orthographies.map((o) => ({
    ws: o.ws,
    name: (orthographyNames[o.ws] || o.ws).trim() || o.ws,
  })),
  variants,
});

/** The setup id of the lexicon a backup import makes. */
export const NEW_LEXICON_ID = 'new-flex-lexicon';

/**
 * The setup input for a FLEx import: the project, its orthographies, the
 * fields the config derives and `vocabularies` (none for .flextext).
 */
export const flexSetupData = ({ projectName, config, vocabularies }) =>
  setupDataFor({
    projectName: projectName.trim(),
    orthographies: config.orthographies.map((o) => o.name),
    // `ws` is the writing system this field's values are in, which is what
    // `lang` means on a field everywhere outside this importer. It is
    // recorded on the layer, so the FLEx exporters can tag each field exactly
    // instead of reading it back out of the field's name. Each field's
    // Lexicon field is the lexicon key the import writes its values under,
    // and a sentence field's role the FLEx item it holds.
    fields: config.fields.map((f) => ({
      name: f.name,
      scope: f.scope,
      lang: f.ws ?? null,
      lexiconField: f.lexiconField,
      sentenceRole: f.sentenceRole,
    })),
    vocabularies,
    documentMetadata: config.documentMetadata.map((m) => m.name),
  });

/** The lexicon setup made for the import, else the project's of that name. */
export async function madeLexiconId(client, { projectId, setup, vocabName }) {
  const made = setup.resources.vocabularies?.[0]?.id;
  if (made) return made;
  const vocabs = (await client.projects.get(projectId)).vocabs || [];
  return vocabs.find((v) => sameName(v.name, vocabName))?.id ?? null;
}

/** The refusal when the lexicon the run writes into cannot be found. */
export const lexiconMissing = () => t('The lexicon this import writes into is not on the project.');
