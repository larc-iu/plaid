// Sending an import structure to core (import/structure.js): one request to
// `POST /imports` per document, each one transaction, then the recordings.
//
//   ingestStructure(client, structure, opts) -> {projectId, documents, parts, warnings, recordingsAdded}
//
// One document, one transaction, whatever its size: the first request
// carries the project (or what an addition adds to it) and the first
// document, each later one the next document. A document is never cut, and
// a run that fails part way leaves the documents of the requests before it,
// each whole. A request is held to the route's body cap (`import-body-bytes`
// in `/api/v1/info`), measured in UTF-8 bytes, and a document past it is
// refused before anything is sent (DocumentTooLarge). Recordings go up
// afterwards, one upload per document, as the engines sent them: core's
// uploads are not part of a transaction, and a failed one is a warning, as
// it always was.
//
// Relative imports only: the fidelity drivers and the converter run this
// from plain node.

import { msg, t } from '../../../plaid-ui/src/lib/i18n.js';
import { ImportCancelled } from './stamps.js';
import { mediaUploadFailure } from './mediaUpload.js';
import { finishDocument, mixedRecording, uploadRecording } from './project.js';

/** What a request may hold when the server does not say: core's own cap for the route, less room. */
export const DEFAULT_INGEST_BYTES = Math.floor(32 * 1024 * 1024 * 0.9);

/**
 * What one request may hold on a server with `limits` (`client.server.limits()`):
 * `{maxBytes}`, the import route's body cap (else the server's JSON cap)
 * less a tenth for the envelope, or the default where it does not say.
 */
export const ingestLimitsFor = (limits) => {
  const cap = limits?.importBodyBytes ?? limits?.jsonBodyBytes;
  return { maxBytes: cap ? Math.floor(cap * 0.9) : DEFAULT_INGEST_BYTES };
};

/** A document too large for one request, refused before anything is sent. */
export class DocumentTooLarge extends Error {
  constructor(names) {
    super(
      t(
        '{n, plural, one {“{names}” is too long to import. Split it into smaller documents.} other {These documents are too long to import: {names}. Split each into smaller documents.}}',
        { n: names.length, names: names.join(', ') },
      ),
    );
    this.name = 'DocumentTooLarge';
    this.documents = names;
  }
}

const utf8 = new TextEncoder();
/** The size of `value` as JSON on the wire, in UTF-8 bytes. */
const bytesOf = (value) => utf8.encode(JSON.stringify(value)).length;

/** The keys of a structure core reads. The rest (media, warnings, results) is the client's. */
const wire = ({ project, deletedDocuments, documents }) => ({
  project,
  ...(deletedDocuments?.length ? { deletedDocuments } : {}),
  ...(documents?.length ? { documents } : {}),
});

// Whether a request without documents writes anything: a project to make,
// a cell, a layer, a document to delete. Core refuses one that writes nothing.
const writesAny = ({ project, deletedDocuments }) =>
  !!(
    project.name ||
    Object.keys(project.config || {}).length ||
    project.setConfig?.length ||
    project.textLayers?.length ||
    deletedDocuments?.length
  );

/**
 * The requests that carry `structure`, in order, one per document: the
 * first with the project, the documents it replaces and the first document,
 * each later one naming the project by id and carrying the next document.
 * Throws DocumentTooLarge, before anything is sent, naming each document
 * whose request would be past `maxBytes` bytes of JSON. None when the
 * structure writes nothing (every file kept as it was).
 */
export function splitForIngest(structure, { maxBytes = DEFAULT_INGEST_BYTES } = {}) {
  const [first, ...rest] = structure.documents || [];
  const parts = [wire({ ...structure, documents: first ? [first] : [] })];
  if (!first && !writesAny(parts[0])) return [];
  for (const document of rest)
    parts.push({ project: { id: structure.project.id }, documents: [document] });
  const tooLarge = parts.filter((p) => p.documents?.length && bytesOf(p) > maxBytes);
  if (tooLarge.length) throw new DocumentTooLarge(tooLarge.map((p) => p.documents[0].name));
  return parts;
}

/**
 * Write `structure` into core: each of `parts` (splitForIngest) as one
 * request, then each recording of `structure.media`, all under one logical
 * operation (`operation`: `{label, kind, ref}`). `onPart(i, answer)` is told
 * each request's answer as it lands. A recording for a document that exists
 * (`existing`) goes up only if it has none, as the engines did, and a
 * failed upload is a warning. Several recordings on one document are mixed
 * by `mix` at `mixQuality` (domain/media/mixRecordings.js), or dropped
 * without one.
 *
 * `onWritten()` is awaited once every request has landed, before the
 * recordings. A stop after that sends no more recordings and says how many
 * were not added, rather than failing a run whose documents are written.
 *
 * Answers `{projectId, documents, warnings, recordingsAdded, stopped}`: the stored
 * name of each document, the upload warnings (strings, each also told to
 * `onWarning(text, {document})`), and how many recordings went to
 * documents that existed.
 */
export async function ingestStructure(
  client,
  structure,
  {
    operation,
    parts = splitForIngest(structure),
    onPart = () => {},
    onWritten = () => {},
    onProgress = () => {},
    onWarning = () => {},
    shouldStop = () => false,
    mix = null,
    mixQuality = 'full',
  },
) {
  const check = () => {
    if (shouldStop()) throw new ImportCancelled();
  };
  return client.withOperation(
    operation.label,
    async () => {
      const documents = [];
      for (let i = 0; i < parts.length; i += 1) {
        check();
        // The document this request writes: one request can take a while.
        onProgress({
          phase: 'ingest',
          part: i,
          parts: parts.length,
          doc: parts[i].documents?.[0]?.name ?? null,
          step: msg('Saving…'),
        });
        const answer = await client.imports.ingest(parts[i]);
        documents.push(...(answer.documents || []));
        await onPart(i, answer);
      }
      // Every document is written: what follows is the recordings.
      await onWritten();
      const warnings = [];
      const warn = (text, document) => {
        warnings.push(text);
        onWarning(text, { document });
      };
      let recordingsAdded = 0;
      const media = structure.media || [];
      for (let i = 0; i < media.length; i += 1) {
        // A stop once the documents are written leaves the recordings not
        // yet sent, and says how many: the documents are whole.
        if (shouldStop()) {
          warn(
            t('{n, plural, one {# recording not added.} other {# recordings not added.}}', {
              n: media.length - i,
            }),
            null,
          );
          return {
            projectId: structure.project.id,
            documents,
            warnings,
            recordingsAdded,
            stopped: true,
          };
        }
        const m = media[i];
        const progress = (p) =>
          onProgress({ ...p, phase: 'media', index: i, total: media.length, doc: m.name });
        const step = (s) => progress({ step: s });
        if (m.existing) {
          if (await addRecording(client, m, { mix, mixQuality, step, progress, warn })) {
            recordingsAdded += 1;
          }
          continue;
        }
        await finishDocument({
          client,
          documentId: m.documentId,
          name: m.name,
          media: m.file,
          tracks: m.tracks,
          mix,
          mixQuality,
          onProgress: progress,
          progress: step,
          // A stop is read at the top of the loop, never inside an upload.
          check: () => {},
          warnings: { push: (...w) => w.forEach((x) => warn(x, m.name)) },
        });
      }
      return {
        projectId: structure.project.id,
        documents,
        warnings,
        recordingsAdded,
        stopped: false,
      };
    },
    { kind: operation.kind, ref: operation.ref },
  );
}

// A recording chosen for a file whose document is kept, to that document.
async function addRecording(client, m, { mix, mixQuality, step, progress, warn }) {
  if (!m.file && !(m.tracks?.length >= 2 && mix)) return false;
  try {
    const recording =
      m.tracks?.length >= 2
        ? await mixedRecording(m.tracks, { mix, quality: mixQuality, progress: step })
        : { file: m.file, speakers: null };
    if (!recording.file) return false;
    await uploadRecording(client, m.documentId, m.name, { ...recording, onProgress: progress });
    return true;
  } catch (err) {
    const reason = await mediaUploadFailure(client, err);
    warn(
      t('"{name}": the recording could not be added to it: {reason}', { name: m.name, reason }),
      m.name,
    );
    return false;
  }
}
