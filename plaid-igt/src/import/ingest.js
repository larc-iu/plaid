// Sending an import structure to core (import/structure.js): its parts, each
// one request to `POST /imports` and one transaction, then the recordings.
//
//   ingestStructure(client, structure, opts) -> {projectId, documents, parts, warnings, recordingsAdded}
//
// One request is all or nothing. A structure that does not fit core's JSON
// body cap is cut between documents into several requests, the first with
// the project, so a document is never half written: a run that fails part
// way leaves the documents of the requests before it, each whole.
// Recordings go up afterwards, one upload per document, as the engines sent
// them: core's uploads are not part of a transaction, and a failed one is a
// warning, as it always was.
//
// Relative imports only: the fidelity drivers and the converter run this
// from plain node.

import { t } from '../../../plaid-ui/src/lib/i18n.js';
import { ImportCancelled } from './stamps.js';
import { mediaUploadFailure } from './mediaUpload.js';
import { finishDocument, mixedRecording, uploadRecording } from './project.js';

/** What a request may hold when the server does not say: its default JSON cap, less room. */
export const DEFAULT_INGEST_BYTES = 9 * 1024 * 1024;

/**
 * What one request may hold on a server with `limits` (`client.server.limits()`):
 * its JSON body cap less a tenth for the envelope, or the default when it
 * does not say.
 */
export const ingestBytesFor = (limits) =>
  limits?.jsonBodyBytes ? Math.floor(limits.jsonBodyBytes * 0.9) : DEFAULT_INGEST_BYTES;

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
 * documents packed in their order while a request stays under `maxBytes`
 * (JSON text). A document larger than that goes alone, for core to refuse.
 * None when the structure writes nothing (every file kept as it was).
 */
export function splitForIngest(structure, maxBytes = DEFAULT_INGEST_BYTES) {
  const first = wire({ ...structure, documents: [] });
  if (!structure.documents?.length && !writesAny(first)) return [];
  const parts = [first];
  let size = JSON.stringify(first).length;
  for (const document of structure.documents || []) {
    const n = JSON.stringify(document).length + 1;
    const last = parts.at(-1);
    if (last.documents?.length && size + n > maxBytes) {
      parts.push({ project: { id: structure.project.id }, documents: [document] });
      size = JSON.stringify(parts.at(-1)).length;
      continue;
    }
    (last.documents ??= []).push(document);
    size += n;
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
 * Answers `{projectId, documents, warnings, recordingsAdded}`: the stored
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
      const warnings = [];
      const warn = (text, document) => {
        warnings.push(text);
        onWarning(text, { document });
      };
      let recordingsAdded = 0;
      const media = structure.media || [];
      for (let i = 0; i < media.length; i += 1) {
        check();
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
          check,
          warnings: { push: (...w) => w.forEach((x) => warn(x, m.name)) },
        });
      }
      return { projectId: structure.project.id, documents, warnings, recordingsAdded };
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
