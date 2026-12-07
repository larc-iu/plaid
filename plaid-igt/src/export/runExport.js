// Drive a whole export: resolve the document list for the chosen scope,
// read the documents four at a time and in order (documentReads.js),
// serialize each in turn with the preset's format, and assemble the result — a
// bare file for a single document, a zip (documents/ + optional vocabularies/)
// otherwise. Three formats are dataset-level rather than per-document:
// 'plaid-igt-json' (project.json + vocabularies/*.json + documents/*.json +
// optional media/*, self-contained and re-importable regardless of scope) and
// 'cldf' (cldf-metadata.json + one CSV per component table, with every
// document's sentences folded into a single examples.csv) always produce a
// zip. 'flextext' folds the whole scope into ONE .flextext and pairs it with
// the lexicon as LIFT, so it is a zip whenever there is a lexicon to pair.
// 'latex' is one book, a chapter per document (latexBook.js), always a zip.
//
// UI-free and stub-client-testable. An export is complete or it fails: a
// document, a vocabulary or a recording the run includes that cannot be read
// (after the client's retries) or written throws, and so does anything the
// native archive carries, so no file ever goes out with a part missing and
// nothing saying so. What is left in `warnings` changes no part's presence:
// a value or character written differently, or a lexicon example's sentence
// from a document that could not be read. Cancellation throws ExportCancelled.

import { IgtDocument, loadProjectVocabularies, rebaseVocabLinks } from '../domain/IgtDocument.js';
import { readLayerIds } from '../domain/documentReads.js';
import { readInOrder } from '@ui/lib/documentReads.js';
import { shareVocabularies } from '../domain/vocabLookup.js';
import {
  MEDIA_FILE_FIELD,
  findBaselineTextLayer,
  readVocabFields,
  readLanguages,
} from '../domain/igtConfig.js';
import { otherTokenLayers } from '../domain/otherLayers.js';
import { bareMediaType, extensionForMediaType } from '../domain/media/mediaTypes.js';
import { exportedVocabFields } from '../domain/vocabFields.js';
import { discoverExportLayers, intersectSelection } from './exportLayers.js';
import { serializeDocumentPlain } from './plainTextDoc.js';
import { interlinearTextXml, flextextEnvelope, untypedInLongerWords } from './flextext.js';
import { countXmlDropped } from './xml.js';
import { buildLiftLexicon, collectExampleRefs } from './lift.js';
import { buildItemNumbers, exampleKey } from '../domain/vocabDictionary.js';
import { buildContextRows } from '../components/projects/search/searchRunner.js';
import { buildEafDocument } from './elan.js';
import { buildTextGrid } from './textgrid.js';
import { buildSubtitles } from './subtitles.js';
import { readHeaderDuration } from '../domain/media/mediaDuration.js';
import { serializeVocabTsv } from './vocabTsv.js';
import { buildCldfDataset } from './cldf.js';
import {
  buildLatexBook,
  chapterEntryIds,
  exampleNumbersOf,
  formatChapter,
  formatVocabulary,
  latexSelection,
  latexVocabulary,
  linkedEntryIds,
} from './latexBook.js';
import {
  buildProjectFile,
  serializeVocabularyNative,
  serializeDocumentNative,
} from './nativeJson.js';
import { sanitizeFilename } from '@ui/lib/download.js';
import { dedupeFilenames, assembleZip } from './files.js';
import { exportFormat, formatExt } from './presets.js';
import { countOf } from '@ui/lib/plural.js';
import { t } from '@ui/lib/i18n.js';
import { humanizeError, isUnreachable } from '@ui/lib/errors.js';

export class ExportCancelled extends Error {
  constructor() {
    super(t('Export cancelled'));
    this.name = 'ExportCancelled';
  }
}

const toJson = (obj) => JSON.stringify(obj, null, 2);

// The project's language as a tag Intl.Collator can read, else null.
const languageTag = (lang) => lang?.tag || lang?.iso639P3 || null;

// A read is tried again after a dropped connection or a 502, 503 or 504, at
// the client's own pacing for an answer that never came (1 s, 3 s, 9 s, each
// jittered), since an export fails on any read it cannot make and one blip
// would otherwise throw away a long run. The client itself retries a GET only
// on a 503, and the recording is read with plain fetch.
export const READ_RETRY_DELAYS_MS = [1000, 3000, 9000];
const passing = (error) =>
  isUnreachable(error) || /fetch failed|ECONNRESET|socket hang up/i.test(String(error?.message));

// A project copy reads each recording through this too (copyProject.js).
export async function readAgainOnBlip(read, delaysMs, checkStop) {
  for (let i = 0; ; i += 1) {
    try {
      return await read();
    } catch (error) {
      if (!passing(error) || i >= delaysMs.length) throw error;
      const delay = Math.round(delaysMs[i] * (0.5 + Math.random()));
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      checkStop();
    }
  }
}

// An XML writer drops the control characters XML cannot hold (xmlEscape), and
// the export names where it did.
const serializeXmlCounted = (serialize, onDropped) => {
  const { out, dropped } = countXmlDropped(serialize);
  if (dropped > 0) onDropped();
  return out;
};

// Each format's writer for one document, `ctx` holding what the run knows of
// it. A format with no entry writes plain text.
const countedXml = (write) => (igtDoc, ctx) =>
  serializeXmlCounted(() => write(igtDoc, ctx), ctx.onControlDropped);
const DOCUMENT_WRITERS = {
  // A CLDF dataset is assembled from every document at once, so the
  // per-document loop only collects them.
  cldf: () => null,
  latex: (igtDoc, { preset, layers, latexEntries }) =>
    formatChapter(igtDoc, latexSelection(preset.options || {}, layers), {
      entries: latexEntries,
    }),
  'plaid-igt-json': (igtDoc, { mediaFile, comments, onWarning }) =>
    toJson(serializeDocumentNative(igtDoc, { mediaFile, comments, onWarning })),
  // One <interlinear-text> block, not a whole file: the FLEx branch joins the
  // scope's blocks into a single .flextext at assembly time.
  flextext: countedXml((igtDoc, { preset, layers }) =>
    // What each field records about its own language comes from the PROJECT at
    // run time, not from the preset: it is a fact about the data, and a preset
    // saved before a field was labelled should still export it correctly.
    interlinearTextXml(igtDoc, {
      ...(preset.options || {}),
      fieldLangs: layers.fieldLangs,
    }),
  ),
  elan: countedXml((igtDoc, { preset, layers, context }) =>
    buildEafDocument(igtDoc, intersectSelection(preset.options || {}, layers), context),
  ),
  textgrid: (igtDoc, { preset, layers, context }) =>
    buildTextGrid(igtDoc, intersectSelection(preset.options || {}, layers), context),
  srt: (igtDoc, { preset, context }) => buildSubtitles(igtDoc, 'srt', preset.options, context),
  vtt: (igtDoc, { preset, context }) => buildSubtitles(igtDoc, 'vtt', preset.options, context),
  // Drop tier names that no longer exist in the project configuration.
  plaintext: (igtDoc, { preset, layers }) =>
    serializeDocumentPlain(igtDoc, intersectSelection(preset.options || {}, layers)),
};

/**
 * The FLEx archive's own instructions. Its two files have to be imported in
 * order, because the texts name their lexical entries by citation form and the
 * entries must exist first for FLEx to link the two together. Nothing in
 * either file says so.
 */
// The same note, in the README (which stays English) and among the warnings.
const untypedLine = (n) =>
  // i18n-ignore: README text in the .zip, which stays English
  `${countOf(n, 'morpheme')} in words of two or more morphemes ${n === 1 ? 'has' : 'have'} no type. FLEx reads ${n === 1 ? 'it as a stem unless its entry carries' : 'them as stems unless their entries carry'} a morph type.`;

const untypedWarning = (n) =>
  t(
    '{n, plural, one {# morpheme in words of two or more morphemes has no type. FLEx reads it as a stem unless its entry carries a morph type.} other {# morphemes in words of two or more morphemes have no type. FLEx reads them as stems unless their entries carry a morph type.}}',
    { n },
  );

const flexReadme = ({ stem, lexicon, docCount, untypedNote = null }) =>
  [
    'Exported from Plaid for FieldWorks Language Explorer (FLEx).',
    '',
    'Contents:',
    // i18n-ignore: README text in the .zip, which stays English
    `  ${stem}.lift: the lexicon (${countOf(lexicon.entryCount, 'entry', 'entries')}, ${countOf(lexicon.senseCount, 'sense')})`,
    ...(lexicon.ranges
      ? [`  ${stem}.lift-ranges: the grammatical categories the lexicon uses`]
      : []),
    `  ${stem}.flextext: ${countOf(docCount, 'interlinear text')}`, // i18n-ignore: README text in the .zip
    '',
    'Import them in this order. Each import only appears in the File > Import',
    'menu while FLEx is showing the area named here.',
    '',
    `  1. In the Lexicon area: File > Import > LIFT Lexicon, and choose ${stem}.lift`,
    ...(lexicon.ranges
      ? [`     Keep ${stem}.lift-ranges in the same folder, where FLEx reads it from.`]
      : []),
    `  2. In the Texts & Words area: File > Import > FLExText Interlinear, and choose`,
    `     ${stem}.flextext`,
    '',
    'The order matters. The texts name their lexical entries by citation form,',
    'so the entries have to be in place before the texts are imported for FLEx',
    'to link them up.',
    '',
    ...(untypedNote ? [untypedNote, ''] : []),
  ].join('\n');

/**
 * Read a document's recording through the client, which asks a busy core
 * again and answers errors in its own shape. A historical export gets the
 * current recording too: media is not versioned, and the media route refuses
 * `as-of`. The read has no timeout, since a large recording can take longer
 * than the client's 30 s to come down. The bare media path revalidates its
 * cache entry on every read, so a recording since replaced is never handed
 * back. Returns { bytes, ext, mime }.
 */
async function fetchDocumentMedia(client, documentId) {
  const blob = await client.documents.getMedia(documentId, { timeout: null });
  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    ext: extensionForMediaType(blob.type),
    // CLDF's MediaTable.Media_Type wants the media type itself, not the
    // extension the archive filename gets.
    mime: bareMediaType(blob.type),
  };
}

/**
 * Comments shaped for the native serializer, with each author's display name
 * resolved once per export and cached across documents and vocabularies.
 *
 * Only the native archive carries comments; see the export panels for why no
 * interchange format does. A comment whose anchor the file cannot represent
 * is dropped by the serializer, which reports the count through `onWarning`.
 *
 * A display name that cannot be fetched falls back to null rather than failing
 * the export: the id is the identity, the name is only a label.
 */
async function shapeComments(client, raw, nameCache) {
  const names = nameCache ?? new Map();
  for (const c of raw) {
    if (c.authorId && !names.has(c.authorId)) {
      names.set(
        c.authorId,
        await client.users
          .get(c.authorId)
          .then((u) => u?.displayName ?? null)
          .catch(() => null),
      );
    }
  }
  return raw.map((c) => ({
    id: c.id,
    entityType: c.entityType,
    entityId: c.entityId,
    anchorLabel: c.anchorLabel ?? null,
    author: { id: c.authorId ?? null, name: names.get(c.authorId) ?? null },
    body: c.body,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  }));
}

/**
 * The project with each of other apps' token layers given its overlap mode and
 * parent. A project read leaves both out, and the archive cannot describe a
 * layer to be made again without them, so each such layer is read on its own.
 * This app's own layers are made by project setup and need neither. Returns a
 * copy, leaving `project` as the caller had it.
 */
async function withTokenLayerShapes(client, project) {
  const textLayer = findBaselineTextLayer(project?.textLayers || []);
  const unread = otherTokenLayers(textLayer?.tokenLayers).filter(
    (tl) => tl.overlapMode === undefined,
  );
  if (!unread.length) return project;
  const shapes = new Map();
  for (const tl of unread) {
    const read = await client.tokenLayers.get(tl.id);
    shapes.set(tl.id, {
      overlapMode: read?.overlapMode ?? null,
      parentTokenLayer: read?.parentTokenLayer ?? null,
    });
  }
  return {
    ...project,
    textLayers: project.textLayers.map((t) =>
      t !== textLayer
        ? t
        : {
            ...t,
            tokenLayers: t.tokenLayers.map((tl) =>
              shapes.has(tl.id) ? { ...tl, ...shapes.get(tl.id) } : tl,
            ),
          },
    ),
  };
}

/** A vocabulary's entry comments, shaped for `serializeVocabularyNative`. */
async function loadVocabComments(client, vocabId, nameCache) {
  return shapeComments(client, await client.comments.listInVocab(vocabId), nameCache);
}

/**
 * The sentences behind a document's promoted examples: for each of `tokenIds`
 * this document holds, its sentence's text and translation, keyed by
 * `exampleKey`. A token that is no longer in the document yields nothing, and
 * the LIFT writer leaves that example out and says how many it dropped.
 */
function harvestExampleSentences(igtDoc, docId, tokenIds, out) {
  for (const row of buildContextRows(igtDoc, { kind: 'lexicon' }, tokenIds)) {
    for (const tokenId of row.tokenIds || []) {
      if (tokenIds.has(tokenId)) {
        out.set(exampleKey(docId, tokenId), { text: row.text, translation: row.translation });
      }
    }
  }
}

/**
 * scope: { type: 'project' } | { type: 'documents', ids: [id] } | { type: 'document', id }
 * asOf: ISO timestamp for historical (time-travel) export — only valid with
 * document scope, since the documents-list endpoint rejects `as-of`.
 * onProgress({ done, total, name }) fires before each document fetch, and
 * once more with `writing: true` when every document is read.
 * fetchMedia is injectable for tests.
 * Returns { filename, blob, warnings: [string] }. With `zip: false` the
 * native archive, or any run whose result is the plain zip of its documents,
 * returns its files instead, `{ files: [{ path, data }], warnings }`, as the
 * project copy reads them (import/native/copyProject.js). The FLEx, LaTeX and
 * CLDF zips do not take the option.
 */
export async function runExport({
  client,
  project,
  preset,
  scope,
  asOf = null,
  onProgress = () => {},
  shouldStop = () => false,
  fetchMedia = fetchDocumentMedia,
  retryDelaysMs = READ_RETRY_DELAYS_MS,
  zip = true,
}) {
  const checkStop = () => {
    if (shouldStop()) throw new ExportCancelled();
  };
  const reading = (read) => readAgainOnBlip(read, retryDelaysMs, checkStop);
  const format = exportFormat(preset.format);
  const ext = formatExt(preset.format);
  const layers = discoverExportLayers(project);
  const warnings = [];
  // The FLEx target is both files: the texts as .flextext and the lexicon as
  // LIFT, which is the only one of the two that can carry a lexicon at all.
  const wantLexicon = format.id === 'flextext' && preset.options?.lexicon !== false;
  const includeMedia = format.media && preset.options?.includeMedia !== false;
  const exportedAt = new Date().toISOString();

  // Document id list for the scope.
  let docIds;
  // A warning names a document the way the person knows it, never by its id.
  // The project scope has the names already, and the others read the list
  // only when a warning needs it.
  let docNameById = null;
  if (scope.type === 'document') docIds = [scope.id];
  else if (scope.type === 'documents') docIds = [...scope.ids];
  else {
    const listed = await client.projects.listDocuments(project.id);
    docNameById = new Map(listed.map((d) => [d.id, d.name]));
    docIds = listed.map((d) => d.id);
  }
  const docLabel = async (id) => {
    if (!docNameById) {
      try {
        const listed = await client.projects.listDocuments(project.id);
        docNameById = new Map(listed.map((d) => [d.id, d.name]));
      } catch {
        docNameById = new Map();
      }
    }
    const name = docNameById.get(id);
    return name ?? null;
  };
  checkStop();

  // Document scope downloads the bare file; project/multi-doc scopes always
  // produce a zip — and the native archive is a zip at every scope. A CLDF
  // dataset is a set of files by definition, so it is always a zip too.
  let wantZip = format.alwaysZip || scope.type !== 'document';

  // Vocabularies are fetched for the TSVs (opt-in) or the native archive
  // (always — links reference items by id), and snapshotted BEFORE the
  // document loop: the IgtDocument constructor mutates the vocabularies map
  // it's given (folding in raw-embedded links), so sharing this one with the
  // documents would grow it synthetic empty entries for failed vocabs.
  // The FLEx target says the lexicon in LIFT, so the TSV dump does not apply.
  const wantVocabTsvs = format.vocabularyTsvs && !!preset.includeVocabularies && wantZip;
  // CLDF turns the vocabularies into EntryTable/SenseTable, so it needs them
  // loaded whenever its dictionary option is on.
  const wantCldfDictionary = format.id === 'cldf' && preset.options?.dictionary !== false;
  // A LaTeX book reads the vocabularies for its vocabulary chapter, which
  // the words and morphemes of its texts link to.
  const latexVocab = format.id === 'latex' ? latexVocabulary(preset.options, project.vocabs) : null;
  const wantVocabChapter = !!latexVocab?.include && latexVocab.vocabularies.some((v) => v.on);
  // Every format reads them: a linked morpheme goes by its entry's morph type
  // (R2), which sets its joiner, its small caps and its FLEx type, and a FLEx
  // export reads each morph's cf and hn off its entry. The document GET's
  // embedded items carry no metadata.
  let vocabs = [];
  {
    // A historical export carries the vocabularies as they were at the same
    // time as the documents.
    // The loader goes on past a vocabulary it cannot read, so each of its
    // reads is the one tried again.
    const vocabLayers = {
      get: (...args) => reading(() => client.vocabLayers.get(...args)),
    };
    const loaded = await loadProjectVocabularies(
      Object.create(client, { vocabLayers: { value: vocabLayers } }),
      project,
      asOf,
    );
    // Every document of the export is handed these entry lists, so each index
    // over them is built once for the run rather than once per document.
    vocabs = Object.values(shareVocabularies(loaded.vocabularies));
    if (loaded.failedCount) {
      const names = loaded.failed.map((id) => {
        const name = (project.vocabs || []).find((v) => v.id === id)?.name;
        return name ? t('"{name}"', { name }) : t('A vocabulary');
      });
      throw new Error(t('{names} could not be read.', { names: names.join(', ') }));
    }
  }
  const vocabsById = Object.fromEntries(vocabs.map((v) => [v.id, v]));
  // A CLDF dataset names an entry's vocabulary by name alone, so two sharing a
  // name would come back as one, and an archive with two is refused by its
  // import (H2-6-2). The person renames one first (ruled a user error,
  // 2026-09-17).
  if (wantCldfDictionary || format.archive) {
    const names = new Set();
    for (const v of vocabs) {
      if (names.has(v.name)) {
        throw new Error(
          format.archive
            ? t(
                'Two vocabularies are named "{name}". Rename one to export as a Plaid IGT archive.',
                { name: v.name },
              )
            : t('Two vocabularies are named "{name}". Rename one to export as CLDF.', {
                name: v.name,
              }),
        );
      }
      names.add(v.name);
    }
  }

  // The project's annotation manual, on the same terms as comments: the native
  // archive only, and never a historical one. Guidelines ARE audited, unlike
  // comments, but `?as-of=` is document-scoped, so there is no state at `asOf`
  // to read and today's manual in a time-travelled archive would be a claim
  // about the past that nobody made.
  let guidelines = [];
  if (format.archive && !asOf) {
    try {
      guidelines = await reading(() => client.guidelines.list(project.id, { includeBodies: true }));
    } catch (err) {
      throw new Error(
        t('The guidelines could not be read: {error}', { error: humanizeError(err) }),
        {
          cause: err,
        },
      );
    }
  }
  checkStop();

  // The lexicon's promoted examples are references into documents, so the
  // sentences behind them are read out of the documents themselves: for free
  // from the ones the scope already loads, and from a fetch of their own for
  // the rest (a lexicon is exported whole, so it can point at a document this
  // export does not otherwise touch, in this project or another).
  const exampleTokensByDoc = new Map();
  if (wantLexicon) {
    for (const ref of collectExampleRefs(vocabs)) {
      if (!exampleTokensByDoc.has(ref.document)) exampleTokensByDoc.set(ref.document, new Set());
      exampleTokensByDoc.get(ref.document).add(ref.token);
    }
  }
  const inScope = new Set(docIds);
  const exampleDocIds = [...exampleTokensByDoc.keys()].filter((id) => !inScope.has(id));
  const exampleTexts = new Map();
  // The book's vocabulary: the entries its texts link to, and the example
  // number of each promoted example that is in the book.
  const latexEntries = wantVocabChapter ? chapterEntryIds(vocabs, latexVocab) : null;
  const linkedIds = new Set();
  const bookExamples = new Map();
  const wantedExamples = new Set();
  if (wantVocabChapter) {
    const chosen = new Set(latexVocab.vocabularies.filter((v) => v.on).map((v) => v.id));
    for (const ref of collectExampleRefs(vocabs.filter((v) => chosen.has(v.id)))) {
      wantedExamples.add(exampleKey(ref.document, ref.token));
    }
  }
  const progressTotal = docIds.length + exampleDocIds.length;

  // Media archive names must be decided before each doc is serialized (the
  // doc JSON records its own mediaFile path), so dedupe incrementally.
  const usedMediaNames = new Set();
  // Document file names, deduplicated the same way and as early, so a
  // recording named after its document takes the name its document file got.
  const usedDocNames = [];
  const mediaEntries = [];
  // Author display names, resolved once per export rather than per document.
  const authorNames = new Map();

  // Comments ride the native archive only, and never a historical one: they
  // are unaudited (plaid.sql.comment), so there is no state at `asOf` to
  // read. Today's comments in a time-travelled archive would carry today's
  // dates and could anchor to entities that did not yet exist.
  const wantComments = format.archive && !asOf;
  // The native archive carries every layer of the project, other apps' too.
  // Every other format writes this app's layers alone.
  const readLayers = format.archive ? null : readLayerIds(project);
  // A document and its comments are read ahead of the serializer, a few
  // documents at a time. A read's failure is kept for its turn in the loop,
  // where it fails the export.
  const readDoc = async (id) => {
    const raw = await reading(() => client.documents.get(id, true, asOf || undefined, readLayers));
    let comments = null;
    if (wantComments) {
      comments = await reading(() => client.comments.list(project.id, { documentId: id })).then(
        (list) => ({ list }),
        (error) => ({ error }),
      );
    }
    return { raw, comments };
  };

  // Documents in order, each serialized as its turn comes.
  const docFiles = [];
  // FLEx: the morphemes it will read as stems for want of a type (H5-7).
  let untypedMorphs = 0;
  // A run left early (a cancel, a throw) starts no further reads: the
  // generator starts one only when asked for the next.
  const reads = readInOrder(docIds, readDoc);
  for (let i = 0; i < docIds.length; i++) {
    checkStop();
    onProgress({ done: i, total: progressTotal, name: null });
    const { value: read, error: readError } = (await reads.next()).value;
    let igtDoc;
    try {
      if (readError) throw readError;
      const { raw } = read;
      // Vocab links ride embedded in the document GET, and the constructor
      // folds them into the vocabularies map it is handed. The items in that
      // map are the project's own, rebased so each document starts with only
      // its own links: the embedded item is a bare {id, form} and an exporter
      // that reads an entry's metadata (a lexeme form, a morph type, a
      // homograph number) finds nothing on it.
      igtDoc = new IgtDocument({
        raw,
        project,
        vocabularies: rebaseVocabLinks(vocabsById),
        client,
        projectId: project.id,
      });
    } catch (err) {
      const label = await docLabel(docIds[i]);
      const error = humanizeError(err);
      throw new Error(
        label
          ? t('"{name}" could not be read: {error}', { name: label, error })
          : t('A document could not be read: {error}', { error }),
        { cause: err },
      );
    }
    const name = igtDoc.document?.name || docIds[i];
    onProgress({ done: i, total: progressTotal, name });

    if (wantVocabChapter) {
      linkedEntryIds(igtDoc, linkedIds);
      if (wantedExamples.size) {
        exampleNumbersOf(igtDoc, docIds[i], i + 1, wantedExamples, bookExamples);
      }
    }
    const exampleTokens = exampleTokensByDoc.get(docIds[i]);
    if (exampleTokens) harvestExampleSentences(igtDoc, docIds[i], exampleTokens, exampleTexts);

    const [docFileName] = dedupeFilenames([
      ...usedDocNames,
      `${sanitizeFilename(name)}.${ext}`,
    ]).slice(-1);
    usedDocNames.push(docFileName);
    let mediaFile = null;
    let mediaEntry = null;
    let mediaType = '';
    let mediaSeconds = null;
    if (includeMedia && igtDoc.raw?.mediaUrl) {
      try {
        const { bytes, ext: mediaExt, mime } = await reading(() => fetchMedia(client, docIds[i]));
        // An .eaf names its recording, and an ELAN import keeps that name in a
        // Media file field. Written back under it, with the extension of what
        // is stored, since a recording may have been converted on the way in.
        const kept = format.keepsMediaName
          ? String(igtDoc.document?.metadata?.[MEDIA_FILE_FIELD] ?? '')
          : '';
        // Else the recording takes its document file's name.
        const keptStem = kept.replace(/\.[^./]*$/, '');
        const stem = keptStem
          ? sanitizeFilename(keptStem)
          : docFileName.slice(0, -(ext.length + 1));
        let candidate = `${stem}${mediaExt}`;
        [candidate] = dedupeFilenames([...usedMediaNames, candidate]).slice(-1);
        usedMediaNames.add(candidate);
        // A video player finds a subtitle file only in the recording's own
        // folder, under the recording's name, so there the two sit together.
        mediaFile = `${format.mediaBesideDocument ? 'documents' : 'media'}/${candidate}`;
        mediaType = mime || '';
        // Already-compressed audio/video — store, don't deflate.
        mediaEntry = { path: mediaFile, data: bytes, opts: { level: 0 } };
        // A TextGrid covers the recording from start to end, so Praat shows
        // all of it beside the tiers. A WAV or an MP4 says how long it is in
        // its header. Any other recording, the grid ends at the last segment.
        if (format.id === 'textgrid') {
          mediaSeconds = await readHeaderDuration(new Blob([bytes])).catch(() => null);
        }
      } catch (err) {
        throw new Error(
          t('The recording of "{name}" could not be read: {error}', {
            name,
            error: humanizeError(err),
          }),
          { cause: err },
        );
      }
    }

    let docComments = [];
    if (read.comments?.error) {
      const err = read.comments.error;
      throw new Error(
        t('The comments on "{name}" could not be read: {error}', {
          name,
          error: humanizeError(err),
        }),
      );
    } else if (read.comments) {
      docComments = await shapeComments(client, read.comments.list, authorNames);
    }

    const onWarning = (warning) => warnings.push(t('"{name}": {warning}', { name, warning }));
    if (format.id === 'flextext') untypedMorphs += untypedInLongerWords(igtDoc);
    try {
      docFiles.push({
        name: docFileName,
        data: (DOCUMENT_WRITERS[format.id] ?? DOCUMENT_WRITERS.plaintext)(igtDoc, {
          preset,
          layers,
          latexEntries,
          mediaFile,
          comments: docComments,
          onWarning,
          context: {
            exportedAt,
            onWarning,
            // A bundled .eaf lands in documents/ and its media in
            // media/, so the href that resolves climbs one level.
            mediaHref: mediaFile ? `../${mediaFile}` : null,
            mediaType,
            mediaSeconds,
          },
          onControlDropped: () =>
            warnings.push(t('"{name}": invisible control characters left out', { name })),
        }),
        // Only CLDF reads the documents again, all at once. Every other
        // format is done with each one here, and 400 of them held to the
        // end were 400 MB.
        igtDoc: format.dataset ? igtDoc : null,
        id: igtDoc.document?.id ?? docIds[i],
        docName: name,
        mediaFile,
        mediaType,
      });
      if (mediaEntry) mediaEntries.push(mediaEntry);
    } catch (err) {
      throw new Error(
        t('"{name}" could not be written: {error}', { name, error: String(err?.message ?? err) }),
        { cause: err },
      );
    }
  }
  // The example documents the scope did not cover, read whole: one can be in
  // another project, whose layers this project's ids do not name. One failing
  // is a warning and a few examples left out, never a failed export.
  const exampleReads = readInOrder(exampleDocIds, (id) =>
    client.documents.get(id, true, asOf || undefined),
  );
  for (const [i, docId] of exampleDocIds.entries()) {
    checkStop();
    onProgress({ done: docIds.length + i, total: progressTotal, name: null });
    const { value: raw, error: readError } = (await exampleReads.next()).value;
    try {
      if (readError) throw readError;
      const igtDoc = new IgtDocument({ raw, vocabularies: rebaseVocabLinks(vocabsById), client });
      harvestExampleSentences(igtDoc, docId, exampleTokensByDoc.get(docId), exampleTexts);
    } catch (err) {
      const label = await docLabel(docId);
      const error = humanizeError(err);
      warnings.push(
        label
          ? t('Example document "{name}" failed to load: {error}', { name: label, error })
          : t('An example document failed to load: {error}', { error }),
      );
    }
  }
  // Every document is read: what is left is writing the file (and zipping it),
  // which on a large project takes seconds with nothing else to show (SCL5-3).
  onProgress({ done: progressTotal, total: progressTotal, name: null, writing: true });
  // A single .eaf that came with media becomes a zip, so its RELATIVE_MEDIA_URL
  // resolves to a file that is actually there.
  if (!wantZip && mediaEntries.length) wantZip = true;
  // The native archive of a project with no documents still holds the
  // project: its vocabularies, settings and guidelines. Every other format
  // is its documents.
  if (!docFiles.length && !format.archive) throw new Error(t('Nothing to export'));

  // What the export is named after: the document when the run covers exactly
  // one, the project otherwise. Which radio the scope came from does not
  // matter — one document checked under "Selected documents" is the same run
  // as "This document", and was landing under the project's name.
  const stem = sanitizeFilename(
    scope.type !== 'project' && docFiles.length === 1
      ? docFiles[0].docName
      : project.name || 'project',
  );

  // FLEx: the whole scope becomes ONE .flextext (one import action in FLEx,
  // not one per document), and the lexicon rides along as LIFT beside it.
  if (format.id === 'flextext') {
    const flextext = flextextEnvelope(docFiles.map((f) => f.data));
    const untypedNote = untypedMorphs ? untypedLine(untypedMorphs) : null;
    if (untypedNote) warnings.push(untypedWarning(untypedMorphs));
    const lexicon = wantLexicon
      ? serializeXmlCounted(
          () =>
            buildLiftLexicon({
              vocabularies: vocabs,
              options: preset.options || {},
              rangesHref: `${stem}.lift-ranges`,
              exampleTexts,
            }),
          () => warnings.push(t('Invisible control characters were left out of the .lift file.')),
        )
      : null;
    // A project with no lexicon to speak of exports the texts alone rather
    // than an archive built around an empty .lift.
    if (!lexicon?.entryCount) {
      if (scope.type === 'document') {
        return {
          filename: `${stem}.flextext`,
          blob: new Blob([flextext], { type: 'text/xml;charset=utf-8' }),
          warnings,
        };
      }
      checkStop();
      return {
        filename: `${stem}-flex.zip`,
        blob: await assembleZip([{ path: `${stem}.flextext`, data: flextext }]),
        warnings,
      };
    }
    warnings.push(...lexicon.warnings);
    checkStop();
    return {
      filename: `${stem}-flex.zip`,
      blob: await assembleZip([
        { path: `${stem}.flextext`, data: flextext },
        { path: `${stem}.lift`, data: lexicon.lift },
        // FLEx looks for the ranges beside the .lift under the same stem.
        ...(lexicon.ranges ? [{ path: `${stem}.lift-ranges`, data: lexicon.ranges }] : []),
        {
          path: 'README.txt',
          data: flexReadme({ stem, lexicon, docCount: docFiles.length, untypedNote }),
        },
      ]),
      warnings,
    };
  }

  // Single document → the bare file.
  if (!wantZip) {
    const mime = format.bareType;
    return {
      filename: docFiles[0].name,
      blob: new Blob([docFiles[0].data], { type: mime }),
      warnings,
    };
  }

  // LaTeX: one book, a chapter per document in the order of the run.
  if (format.id === 'latex') {
    checkStop();
    return {
      filename: `${stem}-latex.zip`,
      blob: await assembleZip(
        buildLatexBook({
          title:
            scope.type !== 'project' && docFiles.length === 1
              ? docFiles[0].docName
              : project.name || 'Texts', // i18n-ignore: the title inside the exported book
          texts: docFiles.map((f) => ({ name: f.docName, tex: f.data })),
          projectConfig: project.config,
          vocabulary: wantVocabChapter
            ? formatVocabulary({
                vocabularies: vocabs,
                choice: latexVocab,
                used: linkedIds,
                exampleNumbers: bookExamples,
                lang: languageTag(readLanguages(project.config).object),
              })
            : null,
        }),
      ),
      warnings,
    };
  }

  // CLDF: one dataset built from every document, not a file per document.
  if (format.id === 'cldf') {
    const { files, warnings: cldfWarnings } = buildCldfDataset({
      project,
      languages: readLanguages(project?.config),
      documents: docFiles.map((f) => ({
        igtDoc: f.igtDoc,
        mediaFile: f.mediaFile,
        mediaType: f.mediaType,
      })),
      vocabularies: vocabs,
      options: preset.options || {},
      exportedAt,
    });
    warnings.push(...cldfWarnings);
    checkStop();
    return {
      filename: `${stem}-cldf.zip`,
      blob: await assembleZip([...files, ...mediaEntries]),
      warnings,
    };
  }

  const docNames = dedupeFilenames(docFiles.map((f) => f.name));
  const entries = docNames.map((name, i) => ({
    path: `documents/${name}`,
    data: docFiles[i].data,
  }));

  if (['elan', 'textgrid', 'srt', 'vtt'].includes(format.id)) entries.push(...mediaEntries);

  if (format.archive) {
    const vocabNames = dedupeFilenames(
      vocabs.map((v) => `${sanitizeFilename(v.name || v.id)}.json`),
    );
    for (const [i, vocab] of vocabs.entries()) {
      checkStop();
      const vocabName = vocab.name || vocab.id;
      // Entry comments ride the vocabulary file the way a document's ride its
      // own, and stay out of a historical archive for the same reason.
      let vocabComments = [];
      if (!asOf) {
        try {
          vocabComments = await reading(() => loadVocabComments(client, vocab.id, authorNames));
        } catch (err) {
          throw new Error(
            t('The comments on "{name}" could not be read: {error}', {
              name: vocabName,
              error: humanizeError(err),
            }),
            { cause: err },
          );
        }
      }
      entries.push({
        path: `vocabularies/${vocabNames[i]}`,
        data: toJson(
          serializeVocabularyNative(vocab, {
            comments: vocabComments,
            onWarning: (warning) =>
              warnings.push(t('"{name}": {warning}', { name: vocabName, warning })),
          }),
        ),
      });
    }
    entries.push(...mediaEntries);
    checkStop();
    const described = await withTokenLayerShapes(client, project);
    entries.unshift({
      path: 'project.json',
      data: toJson(
        buildProjectFile({
          project: described,
          documents: docFiles.map((f, i) => ({
            id: f.id,
            name: f.docName,
            file: `documents/${docNames[i]}`,
            mediaFile: f.mediaFile,
          })),
          vocabularies: vocabs.map((v, i) => ({
            id: v.id,
            name: v.name,
            file: `vocabularies/${vocabNames[i]}`,
          })),
          guidelines,
          asOf,
          exportedAt,
        }),
      ),
    });
  } else if (wantVocabTsvs) {
    // Vocab TSVs omit usage counts (the UI's counts are cross-project, which
    // would be misleading in a per-project archive).
    const names = dedupeFilenames(vocabs.map((v) => `${sanitizeFilename(v.name || v.id)}.tsv`));
    vocabs.forEach((vocab, i) => {
      const specs = exportedVocabFields(readVocabFields(vocab.config));
      const fieldNames = specs.map((f) => f.name);
      entries.push({
        path: `vocabularies/${names[i]}`,
        data: serializeVocabTsv({
          items: vocab.items || [],
          fieldNames,
          refFields: specs.filter((f) => f.type === 'item').map((f) => f.name),
          numbers: buildItemNumbers(vocab.items || []),
        }),
      });
    });
  }
  checkStop();
  if (!zip) return { files: entries, warnings };
  return {
    filename: `${stem}-export.zip`,
    blob: await assembleZip(entries),
    warnings,
  };
}
