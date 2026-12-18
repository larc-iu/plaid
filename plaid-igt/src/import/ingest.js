// Sending an import plan to core (the shape: PLAN-SHAPE.md, and
// planShape.js's checkPlan): one request to `POST /imports` per document,
// each one transaction, then the recordings.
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
import { humanizeError } from '../../../plaid-ui/src/lib/errors.js';
import { ImportCancelled } from './stamps.js';
import { mediaUploadFailure } from './mediaUpload.js';
import { finishDocument, mixedRecording, uploadRecording } from './project.js';
import { splitForIngest } from './ingestParts.js';

export { DocumentTooLarge, ingestLimitsFor, splitForIngest } from './ingestParts.js';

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
      // A notice, and a failure (a recording that did not go up): the
      // screen draws a failure as broken.
      const warnings = [];
      const failures = [];
      const warn = (text, document, failed = false) => {
        (failed ? failures : warnings).push(text);
        onWarning(text, { document, failed });
      };
      const fail = (text, document) => warn(text, document, true);
      let recordingsAdded = 0;
      const media = structure.media || [];
      for (let i = 0; i < media.length; i += 1) {
        // A stop once the documents are written leaves the recordings not
        // yet sent, and says how many: the documents are whole.
        if (shouldStop()) {
          fail(
            t('{n, plural, one {# recording not added.} other {# recordings not added.}}', {
              n: media.length - i,
            }),
            null,
          );
          return {
            projectId: structure.project.id,
            documents,
            warnings,
            failures,
            recordingsAdded,
            stopped: true,
          };
        }
        const m = media[i];
        const progress = (p) =>
          onProgress({ ...p, phase: 'media', index: i, total: media.length, doc: m.name });
        const step = (s) => progress({ step: s });
        if (m.existing) {
          if (await addRecording(client, m, { mix, mixQuality, step, progress, fail })) {
            recordingsAdded += 1;
          }
          continue;
        }
        // A recording read only now (Copy project reads each from the
        // project it copies when its turn comes). A stop is read at the top
        // of the loop, never inside a read.
        let file = m.file;
        if (!file && m.load) {
          try {
            file = await m.load(() => {});
          } catch (err) {
            fail(
              t('"{name}": the recording could not be read from the original project. {reason}', {
                name: m.name,
                reason: humanizeError(err),
              }),
              m.name,
            );
            continue;
          }
        }
        await finishDocument({
          client,
          documentId: m.documentId,
          name: m.name,
          media: file,
          tracks: m.tracks,
          // An ADPCM WAV goes up as PCM, and one no browser plays not at all.
          prepare: !!m.prepare,
          mix,
          mixQuality,
          onProgress: progress,
          progress: step,
          // A stop is read at the top of the loop, never inside an upload.
          check: () => {},
          warnings: { push: (...w) => w.forEach((x) => warn(x, m.name)) },
          failures: { push: (...w) => w.forEach((x) => fail(x, m.name)) },
        });
      }
      return {
        projectId: structure.project.id,
        documents,
        warnings,
        failures,
        recordingsAdded,
        stopped: false,
      };
    },
    { kind: operation.kind, ref: operation.ref },
  );
}

// A recording chosen for a file whose document is kept, to that document.
async function addRecording(client, m, { mix, mixQuality, step, progress, fail }) {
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
    fail(
      t('"{name}": the recording could not be added to it: {reason}', { name: m.name, reason }),
      m.name,
    );
    return false;
  }
}
