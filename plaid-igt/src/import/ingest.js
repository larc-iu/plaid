// Sending an import structure to core (import/structure.js): its parts, each
// one request to `POST /imports` and one transaction, then the recordings.
//
//   ingestStructure(client, structure, opts) -> {projectId, documents, parts, warnings, recordingsAdded}
//
// One request is all or nothing, and holds core's write lock while it runs.
// So a request carries whole documents up to the server's row budget
// (`import-rows` in `/api/v1/info`) and its JSON body cap, and a structure
// past either is cut between documents into several requests, the first with
// the project. A document is never cut: one past the budget is refused
// before anything is sent (DocumentTooLarge), and a run that fails part way
// leaves the documents of the requests before it, each whole. Recordings go
// up afterwards, one upload per document, as the engines sent them: core's
// uploads are not part of a transaction, and a failed one is a warning, as
// it always was.
//
// Relative imports only: the fidelity drivers and the converter run this
// from plain node.

import { t } from '../../../plaid-ui/src/lib/i18n.js';
import { ImportCancelled } from './stamps.js';
import { mediaUploadFailure } from './mediaUpload.js';
import { finishDocument, mixedRecording, uploadRecording } from './project.js';

/** What a request may hold when the server does not say: its default JSON cap, less room. */
export const DEFAULT_INGEST_BYTES = 9 * 1024 * 1024;

/** The rows a request may create when the server does not say: core's own budget. */
export const DEFAULT_INGEST_ROWS = 10000;

/**
 * What one request may hold on a server with `limits` (`client.server.limits()`):
 * `{maxBytes, maxRows}`, its JSON body cap less a tenth for the envelope and
 * its row budget, or the defaults where it does not say.
 */
export const ingestLimitsFor = (limits) => ({
  maxBytes: limits?.jsonBodyBytes ? Math.floor(limits.jsonBodyBytes * 0.9) : DEFAULT_INGEST_BYTES,
  maxRows: limits?.importRows ?? DEFAULT_INGEST_ROWS,
});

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

/**
 * The rows a document creates as core counts them against its budget: the
 * document, its texts, tokens, spans and relations.
 */
export const rowsOf = (document) => {
  let n = 1;
  for (const xl of document.textLayers || []) {
    if (xl.text) n += 1;
    for (const tl of xl.tokenLayers || []) {
      n += tl.tokens?.length ?? 0;
      for (const sl of tl.spanLayers || []) {
        n += sl.spans?.length ?? 0;
        for (const rl of sl.relationLayers || []) n += rl.relations?.length ?? 0;
      }
    }
  }
  return n;
};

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
 * The requests that carry `structure`, in order: the first with the project
 * and the documents it replaces, each later one naming the project by id,
 * documents packed in their order while a request stays within `maxRows`
 * rows (rowsOf) and `maxBytes` bytes of JSON. Throws DocumentTooLarge, before
 * anything is sent, naming each document that is past either alone. None
 * when the structure writes nothing (every file kept as it was).
 */
export function splitForIngest(
  structure,
  { maxBytes = DEFAULT_INGEST_BYTES, maxRows = DEFAULT_INGEST_ROWS } = {},
) {
  const first = wire({ ...structure, documents: [] });
  if (!structure.documents?.length && !writesAny(first)) return [];
  const sized = (structure.documents || []).map((document) => ({
    document,
    rows: rowsOf(document),
    bytes: bytesOf(document) + 1,
  }));
  const envelope = bytesOf(first);
  const tooLarge = sized.filter((d) => d.rows > maxRows || d.bytes + envelope > maxBytes);
  if (tooLarge.length) throw new DocumentTooLarge(tooLarge.map((d) => d.document.name));
  const parts = [first];
  let bytes = envelope;
  let rows = 0;
  for (const { document, rows: n, bytes: b } of sized) {
    const last = parts.at(-1);
    if (last.documents?.length && (bytes + b > maxBytes || rows + n > maxRows)) {
      const next = { project: { id: structure.project.id }, documents: [document] };
      parts.push(next);
      bytes = bytesOf(next);
      rows = n;
      continue;
    }
    (last.documents ??= []).push(document);
    bytes += b;
    rows += n;
  }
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
        onProgress({ phase: 'ingest', part: i, parts: parts.length });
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
