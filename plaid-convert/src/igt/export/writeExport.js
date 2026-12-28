// An export, written from what a project reads as: the files of a preset's
// format for a scope of documents, and its warnings. Pure. Everything it
// reads comes from `source`, and the time it is stamped with from
// `exportedAt`: the same source and settings give the same bytes.
//
// What `source` answers, each part read as the run reaches it (so a large
// project is never held whole, and a part the run does not need is never
// read). Each may answer at once or with a promise.
//
//   listDocuments()           [{id, name}], the project's documents in order
//   vocabularies()            {vocabularies: {id: vocabulary with items}, failed: [id],
//                             leftOut: [{id, name}]}, `leftOut` (when any) the
//                             ones a past state goes without, each warned of
//   guidelines()              the project's guidelines with their bodies
//   readDocument(id, {layers, comments})
//                             {raw, comments}: `raw` the document as
//                             `documents.get(id, true)` reads, narrowed to
//                             `layers` (null for all), and `comments` (when
//                             asked) `{list}` or `{error}`
//   media(id)                 {bytes, ext, mime} of the document's recording
//   files()                   every file the project holds, as core lists them:
//                             [{id, name, type, document?}], a recording's
//                             `document` the {id} it belongs to
//   file(id)                  the bytes of a project file that is no recording
//   userName(id)              an author's display name, or null
//   vocabComments(id)         a vocabulary's entry comments
//   tokenLayer(id)            {overlapMode, parentTokenLayer} of a token layer
//   exampleDocument(id)       a document outside the scope, read whole
//
// The app's source reads a server through its client (runExport.js), the
// converter's reads a project held in memory (`readsSource`). Which documents
// it reads, in what order, and every byte it writes are this file's, so both
// write the same export of the same data. Each document is read into the one
// tree every exporter walks (view/documentView.js).
//
// An export is complete or it fails: a document, a vocabulary, a recording or a
// project file the run includes that cannot be read or written throws, and so does
// anything the native archive carries, so no file ever goes out with a part
// missing and nothing saying so. What is left in `warnings` changes no part's
// presence: a value or character written differently, or a lexicon example's
// sentence from a document that could not be read. Cancellation throws
// ExportCancelled.

import { documentView } from '../view/documentView.js';
import { buildContextRows } from '../view/contextRows.js';
import { narrowToLayers } from '../view/reads.js';
import { readInOrder } from '../../ui/lib/documentReads.js';
import { shareVocabularies } from '../domain/vocabLookup.js';
import { readLayerIds } from '../domain/documentReads.js';
import { getIgtLayerInfo } from '../domain/layerInfo.js';
import {
  MEDIA_FILE_FIELD,
  findBaselineTextLayer,
  readVocabFields,
  readLanguages,
} from '../domain/igtConfig.js';
import { otherTokenLayers } from '../domain/otherLayers.js';
import { bareMediaType, extensionForMediaType } from '../domain/media/mediaTypes.js';
import { readHeaderDuration } from '../domain/media/headerDuration.js';
import { exportedVocabFields } from '../domain/vocabFields.js';
import { discoverExportLayers, intersectSelection } from './exportLayers.js';
import { serializeDocumentPlain } from './plainTextDoc.js';
import { interlinearTextXml, flextextEnvelope, untypedInLongerWords } from './flextext.js';
import { countXmlDropped } from './xml.js';
import { buildLiftLexicon, collectExampleRefs } from './lift.js';
import { buildItemNumbers, exampleKey } from '../domain/vocabDictionary.js';
import { buildEafDocument, placeholderTimesWarning } from './elan.js';
import { buildTextGrid } from './textgrid.js';
import { buildSubtitles } from './subtitles.js';
import { byFolded } from '../view/order.js';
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
import { sanitizeFilename } from '../../ui/lib/filename.js';
import { fileEnding } from '../domain/fileName.js';
import { dedupeFilenames, assembleZip } from './files.js';
import { exportFormat, formatExt } from './presets.js';
import { countOf } from '../../ui/lib/plural.js';
import { FormatError, joined, message, messageOf } from '../../messages.js';
import { humanizeError } from '../../ui/lib/errors.js';

export class ExportCancelled extends FormatError {
  constructor() {
    super(message('Export cancelled'));
    this.name = 'ExportCancelled';
  }
}

// `ids` (a `?layers=` list, or null for every layer) with the two
// sentence-link layers, which a read carries only when it names them.
const withLinkLayers = (ids, project) => {
  if (!ids) return ids;
  const { sentenceLinkEnds, sentenceLinks } = getIgtLayerInfo(project);
  return [...ids, ...[sentenceLinkEnds?.id, sentenceLinks?.id].filter(Boolean)];
};

const toJson = (obj) => JSON.stringify(obj, null, 2);

// An XML writer drops the control characters XML cannot hold (xmlEscape), and
// the export names where it did.
const serializeXmlCounted = (serialize, onDropped) => {
  const { out, dropped } = countXmlDropped(serialize);
  if (dropped > 0) onDropped();
  return out;
};

// Each format's writer for one document, `ctx` holding what the run knows of
// it. A format with no entry writes plain text.
const countedXml = (write) => (view, ctx) =>
  serializeXmlCounted(() => write(view, ctx), ctx.onControlDropped);
const DOCUMENT_WRITERS = {
  // A CLDF dataset is assembled from every document at once, so the
  // per-document loop only collects them.
  cldf: () => null,
  latex: (view, { preset, layers, latexEntries, latexGlossTags }) =>
    formatChapter(view, latexSelection(preset.options || {}, layers), {
      entries: latexEntries,
      glossTags: latexGlossTags,
    }),
  'plaid-igt-json': (view, { mediaFile, comments, onWarning }) =>
    toJson(serializeDocumentNative(view, { mediaFile, comments, onWarning })),
  // One <interlinear-text> block, not a whole file: the FLEx branch joins the
  // scope's blocks into a single .flextext at assembly time.
  flextext: countedXml((view, { preset, layers }) =>
    // What each field records about its own language comes from the PROJECT at
    // run time, not from the preset: it is a fact about the data, and a preset
    // saved before a field was labelled should still export it correctly.
    interlinearTextXml(view, {
      ...(preset.options || {}),
      fieldLangs: layers.fieldLangs,
    }),
  ),
  elan: countedXml((view, { preset, layers, context }) =>
    buildEafDocument(view, intersectSelection(preset.options || {}, layers), context),
  ),
  textgrid: (view, { preset, layers, context }) =>
    buildTextGrid(view, intersectSelection(preset.options || {}, layers), context),
  srt: (view, { preset, context }) => buildSubtitles(view, 'srt', preset.options, context),
  vtt: (view, { preset, context }) => buildSubtitles(view, 'vtt', preset.options, context),
  // Drop tier names that no longer exist in the project configuration.
  plaintext: (view, { preset, layers }) =>
    serializeDocumentPlain(view, intersectSelection(preset.options || {}, layers)),
};

// The same note, in the README (which stays English) and among the warnings.
const untypedLine = (n) =>
  // i18n-ignore: README text in the .zip, which stays English
  `${countOf(n, 'morpheme')} in words of two or more morphemes ${n === 1 ? 'has' : 'have'} no type. FLEx reads ${n === 1 ? 'it as a stem unless its entry carries' : 'them as stems unless their entries carry'} a morph type.`;

const untypedWarning = (n) =>
  message(
    '{n, plural, one {# morpheme in words of two or more morphemes has no type. FLEx reads it as a stem unless its entry carries a morph type.} other {# morphemes in words of two or more morphemes have no type. FLEx reads them as stems unless their entries carry a morph type.}}',
    { n },
  );

/**
 * The FLEx archive's own instructions. Its two files have to be imported in
 * order, because the texts name their lexical entries by citation form and the
 * entries must exist first for FLEx to link the two together. Nothing in
 * either file says so.
 */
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
 * Comments shaped for the native serializer, each author's display name
 * asked of `source` once per export (`names` keeps them across documents and
 * vocabularies).
 *
 * Only the native archive carries comments. The export panels say why no
 * interchange format does. A comment whose anchor the file cannot represent
 * is dropped by the serializer, which reports the count through `onWarning`.
 *
 * A display name that cannot be read falls back to null rather than failing
 * the export: the id is the identity, the name is only a label.
 */
async function shapeComments(source, raw, names) {
  for (const c of raw) {
    if (c.authorId && !names.has(c.authorId)) {
      names.set(
        c.authorId,
        await Promise.resolve()
          .then(() => source.userName(c.authorId))
          .then((name) => name ?? null)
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
async function withTokenLayerShapes(source, project) {
  const textLayer = findBaselineTextLayer(project?.textLayers || []);
  const unread = otherTokenLayers(textLayer?.tokenLayers).filter(
    (tl) => tl.overlapMode === undefined,
  );
  if (!unread.length) return project;
  const shapes = new Map();
  for (const tl of unread) {
    const read = await source.tokenLayer(tl.id);
    shapes.set(tl.id, {
      overlapMode: read?.overlapMode ?? null,
      parentTokenLayer: read?.parentTokenLayer ?? null,
    });
  }
  return {
    ...project,
    textLayers: project.textLayers.map((tl) =>
      tl !== textLayer
        ? tl
        : {
            ...tl,
            tokenLayers: tl.tokenLayers.map((k) =>
              shapes.has(k.id) ? { ...k, ...shapes.get(k.id) } : k,
            ),
          },
    ),
  };
}

/**
 * The sentences behind a document's promoted examples: for each of `tokenIds`
 * this document holds, its sentence's text and translation, keyed by
 * `exampleKey`. A token that is no longer in the document yields nothing, and
 * the LIFT writer leaves that example out and says how many it dropped.
 */
function harvestExampleSentences(view, docId, tokenIds, out) {
  for (const row of buildContextRows(view, { kind: 'lexicon' }, tokenIds)) {
    for (const tokenId of row.tokenIds || []) {
      if (tokenIds.has(tokenId)) {
        out.set(exampleKey(docId, tokenId), { text: row.text, translation: row.translation });
      }
    }
  }
}

/** A project file's name inside the archive: safe on every system, its ending kept. */
const archiveFileName = (name) => {
  const ending = fileEnding(name);
  return `${sanitizeFilename(name.slice(0, name.length - ending.length))}${ending}`;
};

/** Whether a run of `preset` reads the documents' recordings. */
const readsMedia = (preset) => {
  const format = exportFormat(preset.format);
  return !!format.media && preset.options?.includeMedia !== false;
};

/**
 * Write the export of `scope` with `preset` from `source` (above).
 *
 * scope: { type: 'project' } | { type: 'documents', ids: [id] } | { type: 'document', id }
 * asOf: the time a historical export reads at (the source reads at it, and
 * the archive records it), null for now.
 * exportedAt: the ISO time the files say they were written, and the time
 * every zip entry is stamped with. Required: the caller's clock.
 * onProgress({ done, total, name }) fires before each document is read, and
 * once more with `writing: true` when every document is read.
 * shouldStop() is asked between steps, and a true answer throws ExportCancelled.
 *
 * Returns { filename, blob, warnings: [string] }. With `zip: false` the
 * native archive, or any run whose result is the plain zip of its documents,
 * returns its files instead, `{ files: [{ path, data }], warnings }`, as the
 * project copy reads them (import/native/copyProject.js). The FLEx, LaTeX and
 * CLDF zips do not take the option.
 */
export async function writeExport(
  source,
  {
    project,
    preset,
    scope,
    asOf = null,
    exportedAt,
    onProgress = () => {},
    shouldStop = () => false,
    zip = true,
  },
) {
  if (typeof exportedAt !== 'string') throw new TypeError('writeExport: exportedAt is required');
  const checkStop = () => {
    if (shouldStop()) throw new ExportCancelled();
  };
  const zipOf = (entries) => assembleZip(entries, { mtime: new Date(exportedAt) });
  const format = exportFormat(preset.format);
  const ext = formatExt(preset.format);
  const layers = discoverExportLayers(project);
  const warnings = [];
  // The FLEx target is both files: the texts as .flextext and the lexicon as
  // LIFT, which is the only one of the two that can carry a lexicon at all.
  const wantLexicon = format.id === 'flextext' && preset.options?.lexicon !== false;
  const includeMedia = readsMedia(preset);

  // Document id list for the scope.
  let docIds;
  // A warning names a document the way the person knows it, never by its id.
  // The project scope has the names already, and the others read the list
  // only when a warning needs it.
  let docNameById = null;
  if (scope.type === 'document') docIds = [scope.id];
  else if (scope.type === 'documents') docIds = [...scope.ids];
  else {
    const listed = await source.listDocuments();
    docNameById = new Map(listed.map((d) => [d.id, d.name]));
    // Core lists them in plain string order, "Text 10" before "Text 2". Every
    // export a person reads goes in number order, and the archive, which only
    // a program reads, stays as listed.
    const inOrder = format.archive ? listed : [...listed].sort((a, b) => byFolded(a.name, b.name));
    docIds = inOrder.map((d) => d.id);
  }
  const docLabel = async (id) => {
    if (!docNameById) {
      try {
        const listed = await source.listDocuments();
        docNameById = new Map(listed.map((d) => [d.id, d.name]));
      } catch {
        docNameById = new Map();
      }
    }
    const name = docNameById.get(id);
    return name ?? null;
  };
  checkStop();

  // Document scope downloads the bare file, and project and multi-document
  // scopes always produce a zip, as the native archive does at every scope. A CLDF
  // dataset is a set of files by definition, so it is always a zip too.
  let wantZip = format.alwaysZip || scope.type !== 'document';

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
  // embedded items carry no metadata. Each document's tree folds its own
  // links into its own copy (documentView), so these stay as read.
  let vocabs = [];
  {
    const loaded = await source.vocabularies();
    // Every document of the export is handed these entry lists, so each index
    // over them is built once for the run rather than once per document.
    vocabs = Object.values(shareVocabularies(loaded.vocabularies));
    if (loaded.failed.length) {
      const names = loaded.failed.map((id) => {
        const name = (project.vocabs || []).find((v) => v.id === id)?.name;
        return name ? message('"{name}"', { name }) : message('A vocabulary');
      });
      throw new FormatError(message('{names} could not be read.', { names: joined(names, ', ') }));
    }
    for (const { name } of loaded.leftOut || []) {
      warnings.push(
        message(
          'The vocabulary "{name}" is no longer linked to the project and could not be read. Its entries were left out.',
          { name },
        ),
      );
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
        throw new FormatError(
          format.archive
            ? message(
                'Two vocabularies are named "{name}". Rename one to export as a Plaid IGT archive.',
                { name: v.name },
              )
            : message('Two vocabularies are named "{name}". Rename one to export as CLDF.', {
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
      guidelines = await source.guidelines();
    } catch (err) {
      throw new FormatError(
        message('The guidelines could not be read: {error}', { error: humanizeError(err) }),
        {
          cause: err,
        },
      );
    }
  }
  // The archive takes the project's files with its recordings. A recording
  // stays on its document's row, under the name it is stored by, and the rest
  // are files of the project, which only an export of the whole project is. A
  // past state has none, as it has no guidelines: only today's can be read.
  const mediaNames = new Map();
  let projectFiles = [];
  if (format.archive && includeMedia) {
    let listed;
    try {
      listed = await source.files();
    } catch (err) {
      throw new FormatError(
        message('The project files could not be read: {error}', { error: humanizeError(err) }),
        { cause: err },
      );
    }
    for (const f of listed) if (f.document) mediaNames.set(f.document.id, f.name);
    if (scope.type === 'project' && !asOf) projectFiles = listed.filter((f) => !f.document);
  }
  checkStop();

  // The lexicon's promoted examples are references into documents, so the
  // sentences behind them are read out of the documents themselves: for free
  // from the ones the scope already loads, and from a read of their own for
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
  // Every other format writes this app's layers alone, the links between
  // sentences among them (the LaTeX book prints linked sentences together).
  const readLayers = format.archive ? null : withLinkLayers(readLayerIds(project), project);

  // Documents in order, each written as its turn comes.
  const docFiles = [];
  // FLEx: the morphemes it will read as stems for want of a type (H5-7).
  let untypedMorphs = 0;
  // LaTeX: the abbreviations the texts use other than as a part of speech.
  const latexGlossTags = new Set();
  // ELAN: the documents with no time, given placeholder times, warned of once.
  let placeholderDocs = 0;
  // A run left early (a cancel, a throw) starts no further reads: the
  // generator starts one only when asked for the next. A read's failure is
  // kept for its turn in the loop, where it fails the export.
  const reads = readInOrder(docIds, (id) =>
    source.readDocument(id, { layers: readLayers, comments: wantComments }),
  );
  for (let i = 0; i < docIds.length; i++) {
    checkStop();
    onProgress({ done: i, total: progressTotal, name: null });
    const { value: read, error: readError } = (await reads.next()).value;
    let view;
    try {
      if (readError) throw readError;
      // Vocab links ride embedded in the document read, and the tree folds
      // them into its own copy of the project's vocabularies, so an exporter
      // that reads an entry's metadata (a lexeme form, a morph type, a
      // homograph number) finds it on the entry a link names.
      view = documentView({ raw: read.raw, project, vocabularies: vocabsById });
    } catch (err) {
      const label = await docLabel(docIds[i]);
      const error = humanizeError(err);
      throw new FormatError(
        label
          ? message('"{name}" could not be read: {error}', { name: label, error })
          : message('A document could not be read: {error}', { error }),
        { cause: err },
      );
    }
    const name = view.document?.name || docIds[i];
    onProgress({ done: i, total: progressTotal, name });

    if (wantVocabChapter) {
      linkedEntryIds(view, linkedIds);
      if (wantedExamples.size) {
        exampleNumbersOf(view, docIds[i], i + 1, wantedExamples, bookExamples);
      }
    }
    const exampleTokens = exampleTokensByDoc.get(docIds[i]);
    if (exampleTokens) harvestExampleSentences(view, docIds[i], exampleTokens, exampleTexts);

    const [docFileName] = dedupeFilenames([
      ...usedDocNames,
      `${sanitizeFilename(name)}.${ext}`,
    ]).slice(-1);
    usedDocNames.push(docFileName);
    let mediaFile = null;
    let mediaEntry = null;
    let mediaType = '';
    let mediaSeconds = null;
    if (includeMedia && view.raw?.mediaUrl) {
      try {
        const { bytes, ext: mediaExt, mime } = await source.media(docIds[i]);
        // An .eaf names its recording, and an ELAN import keeps that name in a
        // Media file field. Written back under it, with the extension of what
        // is stored, since a recording may have been converted on the way in.
        const kept = format.keepsMediaName
          ? String(view.document?.metadata?.[MEDIA_FILE_FIELD] ?? '')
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
        // Audio and video are compressed already: stored, not deflated.
        mediaEntry = { path: mediaFile, data: bytes, opts: { level: 0 } };
        // A TextGrid covers the recording from start to end, so Praat shows
        // all of it beside the tiers. A WAV or an MP4 says how long it is in
        // its header. Any other recording, the grid ends at the last segment.
        if (format.id === 'textgrid') {
          mediaSeconds = await readHeaderDuration(new Blob([bytes])).catch(() => null);
        }
      } catch (err) {
        throw new FormatError(
          message('The recording of "{name}" could not be read: {error}', {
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
      throw new FormatError(
        message('The comments on "{name}" could not be read: {error}', {
          name,
          error: humanizeError(err),
        }),
      );
    } else if (read.comments) {
      docComments = await shapeComments(source, read.comments.list, authorNames);
    }

    const onWarning = (warning) => warnings.push(message('"{name}": {warning}', { name, warning }));
    if (format.id === 'flextext') untypedMorphs += untypedInLongerWords(view);
    try {
      docFiles.push({
        name: docFileName,
        data: (DOCUMENT_WRITERS[format.id] ?? DOCUMENT_WRITERS.plaintext)(view, {
          preset,
          layers,
          latexEntries,
          latexGlossTags,
          mediaFile,
          comments: docComments,
          onWarning,
          context: {
            exportedAt,
            onWarning,
            onPlaceholderTimes: () => {
              placeholderDocs += 1;
            },
            // A bundled .eaf lands in documents/ and its media in
            // media/, so the href that resolves climbs one level.
            mediaHref: mediaFile ? `../${mediaFile}` : null,
            mediaType,
            mediaSeconds,
          },
          onControlDropped: () =>
            warnings.push(message('"{name}": invisible control characters left out', { name })),
        }),
        // Only CLDF reads the documents again, all at once. Every other
        // format is done with each one here, and 400 of them held to the
        // end were 400 MB.
        view: format.dataset ? view : null,
        id: view.document?.id ?? docIds[i],
        docName: name,
        mediaFile,
        mediaType,
      });
      if (mediaEntry) mediaEntries.push(mediaEntry);
    } catch (err) {
      throw new FormatError(
        message('"{name}" could not be written: {error}', { name, error: messageOf(err) }),
        { cause: err },
      );
    }
  }
  // The example documents the scope did not cover, read whole: one can be in
  // another project, whose layers this project's ids do not name. One failing
  // is a warning and a few examples left out, never a failed export.
  const exampleReads = readInOrder(exampleDocIds, (id) => source.exampleDocument(id));
  for (const [i, docId] of exampleDocIds.entries()) {
    checkStop();
    onProgress({ done: docIds.length + i, total: progressTotal, name: null });
    const { value: raw, error: readError } = (await exampleReads.next()).value;
    try {
      if (readError) throw readError;
      const view = documentView({ raw, vocabularies: vocabsById });
      harvestExampleSentences(view, docId, exampleTokensByDoc.get(docId), exampleTexts);
    } catch (err) {
      const label = await docLabel(docId);
      const error = humanizeError(err);
      warnings.push(
        label
          ? message('Example document "{name}" failed to load: {error}', { name: label, error })
          : message('An example document failed to load: {error}', { error }),
      );
    }
  }
  if (placeholderDocs) warnings.push(placeholderTimesWarning(placeholderDocs));
  // Every document is read: what is left is the project's files and writing the
  // export (and zipping it),
  // which on a large project takes seconds with nothing else to show (SCL5-3).
  onProgress({ done: progressTotal, total: progressTotal, name: null, writing: true });
  // The project's files, one at a time, stored in the zip as a recording is.
  const filePaths = dedupeFilenames(projectFiles.map((f) => archiveFileName(f.name))).map(
    (name) => `files/${name}`,
  );
  const fileEntries = [];
  for (const [i, f] of projectFiles.entries()) {
    checkStop();
    try {
      fileEntries.push({ path: filePaths[i], data: await source.file(f.id), opts: { level: 0 } });
    } catch (err) {
      throw new FormatError(
        message('The file "{name}" could not be read: {error}', {
          name: f.name,
          error: humanizeError(err),
        }),
        { cause: err },
      );
    }
  }
  // A single .eaf that came with media becomes a zip, so its RELATIVE_MEDIA_URL
  // resolves to a file that is actually there.
  if (!wantZip && mediaEntries.length) wantZip = true;
  // The native archive of a project with no documents still holds the
  // project: its vocabularies, settings and guidelines. Every other format
  // is its documents.
  if (!docFiles.length && !format.archive) throw new FormatError(message('Nothing to export'));

  // What the export is named after: the document when the run covers exactly
  // one, the project otherwise. Which radio the scope came from does not
  // matter: one document checked under "Selected documents" is the same run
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
          () =>
            warnings.push(message('Invisible control characters were left out of the .lift file.')),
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
        blob: await zipOf([{ path: `${stem}.flextext`, data: flextext }]),
        warnings,
      };
    }
    warnings.push(...lexicon.warnings);
    checkStop();
    return {
      filename: `${stem}-flex.zip`,
      blob: await zipOf([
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
      blob: await zipOf(
        buildLatexBook({
          title:
            scope.type !== 'project' && docFiles.length === 1
              ? docFiles[0].docName
              : project.name || 'Texts', // i18n-ignore: the title inside the exported book
          texts: docFiles.map((f) => ({ name: f.docName, tex: f.data })),
          projectConfig: project.config,
          glossTags: latexGlossTags,
          vocabulary: wantVocabChapter
            ? formatVocabulary({
                vocabularies: vocabs,
                choice: latexVocab,
                used: linkedIds,
                exampleNumbers: bookExamples,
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
        igtDoc: f.view,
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
      blob: await zipOf([...files, ...mediaEntries]),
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
          vocabComments = await shapeComments(
            source,
            await source.vocabComments(vocab.id),
            authorNames,
          );
        } catch (err) {
          throw new FormatError(
            message('The comments on "{name}" could not be read: {error}', {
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
              warnings.push(message('"{name}": {warning}', { name: vocabName, warning })),
          }),
        ),
      });
    }
    entries.push(...mediaEntries, ...fileEntries);
    checkStop();
    const described = await withTokenLayerShapes(source, project);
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
            ...(f.mediaFile && mediaNames.has(f.id) ? { mediaName: mediaNames.get(f.id) } : {}),
          })),
          vocabularies: vocabs.map((v, i) => ({
            id: v.id,
            name: v.name,
            file: `vocabularies/${vocabNames[i]}`,
          })),
          guidelines,
          files: projectFiles.map((f, i) => ({
            id: f.id,
            name: f.name,
            type: f.type,
            file: filePaths[i],
          })),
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
    blob: await zipOf(entries),
    warnings,
  };
}

/**
 * A source (above) over a project held in memory, `reads`: what the project
 * reads as, every part in core's read shape and order (view/reads.js).
 * Answers every part at once and never fails a read.
 */
export function readsSource(reads) {
  const docs = new Map((reads.documents || []).map((d) => [d.id, d]));
  const find = (id) => {
    const d = docs.get(id);
    if (!d) throw new Error(`No document ${id} in this project`);
    return d;
  };
  const comments = reads.comments || [];
  return {
    listDocuments: () => (reads.documents || []).map((d) => ({ id: d.id, name: d.name })),
    // A copy of each, over a copy of its entry list, since a run freezes the
    // lists it is handed (shareVocabularies).
    vocabularies: () => ({
      vocabularies: Object.fromEntries(
        (reads.vocabularies || []).map((v) => [
          v.id,
          Array.isArray(v.items) ? { ...v, items: [...v.items] } : { ...v },
        ]),
      ),
      failed: [],
    }),
    guidelines: () => reads.guidelines || [],
    readDocument: (id, { layers = null, comments: withComments = false } = {}) => {
      const d = find(id);
      return {
        raw: layers ? narrowToLayers(d, layers) : d,
        comments: withComments ? { list: comments.filter((c) => c.documentId === id) } : null,
      };
    },
    media: (id) => {
      const m = reads.media?.get(id);
      if (!m) throw new Error(`No recording for document ${id}`);
      if (!m.bytes) {
        throw new Error(
          `The recording of document ${id} was read as its size and hash alone (media: 'digest'), which no export can write`,
        );
      }
      return { bytes: m.bytes, ext: extensionForMediaType(m.type), mime: bareMediaType(m.type) };
    },
    files: () => [
      ...(reads.files || []),
      ...[...(reads.media || [])]
        .filter(([, m]) => m.name)
        .map(([id, m]) => ({ name: m.name, document: { id } })),
    ],
    file: (id) => {
      const f = (reads.files || []).find((x) => x.id === id);
      if (!f?.bytes) throw new Error(`The bytes of file ${id} were not read`);
      return f.bytes;
    },
    userName: (id) => reads.users?.[id] ?? null,
    vocabComments: (id) => reads.vocabComments?.[id] || [],
    tokenLayer: (id) => {
      const shape = reads.tokenLayers?.[id];
      if (!shape) throw new Error(`No token layer ${id} in this project`);
      return shape;
    },
    exampleDocument: (id) => find(id),
  };
}
