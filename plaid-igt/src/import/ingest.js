// Sending an import plan to core (the shape: PLAN-SHAPE.md, and
// planShape.js's checkPlan): one request to `POST /imports` per document,
// each one transaction, then the recordings, then the project's own files.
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
// it always was. The project's files go up after them, each under its planned
// id, and a failed one is said the same way.
//
// Relative imports only: the fidelity drivers and the converter run this
// from plain node.

import { msg, t } from '../../../plaid-ui/src/lib/i18n.js';
import { humanizeError } from '../../../plaid-ui/src/lib/errors.js';
import { ImportCancelled } from './stamps.js';
import { fileFailedNote, fileUploadFailure, mediaUploadFailure } from './mediaUpload.js';
import { finishDocument, mixedRecording, uploadProjectFile, uploadRecording } from './project.js';
import { nameAfterUpload } from '../domain/fileName.js';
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
 * recordings.
 *
 * `signal` is the run's Stop. Aborted while a request is out, that request
 * lands and the run throws ImportCancelled before the next. Aborted during
 * the recordings, the one going up is cut off (uploadRecording) and no more
 * are sent: the run ends and says how many were not added, rather than
 * failing with its documents written.
 *
 * `onProgress` hears `{phase: 'ingest', part, parts, doc, step}` before each
 * request, and `{phase: 'media', index, total, doc, step, bytes}` as each
 * recording is read, mixed and sent, `bytes` `{loaded, total}` where known.
 * The project's files (`structure.files`) follow the recordings in the same
 * count, `doc` the file's name.
 *
 * Answers `{projectId, documents, warnings, recordingsAdded, recordingsLeft, stopped}`: the stored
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
    signal = undefined,
    mix = null,
    mixQuality = 'full',
  },
) {
  const check = () => {
    if (signal?.aborted) throw new ImportCancelled();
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
      const files = structure.files || [];
      const uploads = media.length + files.length;
      // The recordings that are up under another name than the archive's.
      const toName = [];
      let stopped = false;
      // The recordings a stop left out, said as one failure.
      let recordingsLeft = 0;
      for (let i = 0; i < media.length; i += 1) {
        const m = media[i];
        const progress = (p) =>
          onProgress({ phase: 'media', index: i, total: uploads, doc: m.name, ...p });
        try {
          if (signal?.aborted) throw new ImportCancelled();
          if (m.existing) {
            if (
              await addRecording(client, structure.project.id, m, {
                mix,
                mixQuality,
                progress,
                signal,
                fail,
              })
            ) {
              recordingsAdded += 1;
            }
            continue;
          }
          // A recording read only now (Copy project reads each from the
          // project it copies when its turn comes). A stop inside a read is
          // taken once it is over.
          let file = m.file;
          if (!file && m.load) {
            const step = msg('Reading recording');
            progress({ step });
            try {
              file = await m.load(
                () => {
                  if (signal?.aborted) throw new ImportCancelled();
                },
                (bytes) => progress({ step, bytes }),
              );
            } catch (err) {
              if (err instanceof ImportCancelled) throw err;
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
          const added = await finishDocument({
            client,
            projectId: structure.project.id,
            documentId: m.documentId,
            name: m.name,
            media: file,
            tracks: m.tracks,
            // An ADPCM WAV goes up as PCM, and one no browser plays not at all.
            prepare: !!m.prepare,
            mix,
            mixQuality,
            onProgress: progress,
            signal,
            warnings: { push: (...w) => w.forEach((x) => warn(x, m.name)) },
            failures: { push: (...w) => w.forEach((x) => fail(x, m.name)) },
          });
          if (added && m.storedName && nameAfterUpload(file.name) !== m.storedName) {
            toName.push({ ...m, stored: nameAfterUpload(file.name) });
          }
        } catch (err) {
          if (!(err instanceof ImportCancelled)) throw err;
          // A stop once the documents are written leaves out this recording
          // and those after it, and says how many: the documents are whole.
          recordingsLeft = media.length - i;
          fail(
            t('{n, plural, one {# recording not added.} other {# recordings not added.}}', {
              n: recordingsLeft,
            }),
            null,
          );
          stopped = true;
          break;
        }
      }
      if (toName.length) await nameRecordings(client, structure.project.id, toName, fail);
      for (let i = 0; i < files.length; i += 1) {
        const f = files[i];
        const progress = (p) =>
          onProgress({
            phase: 'media',
            index: media.length + i,
            total: uploads,
            doc: f.name,
            ...p,
          });
        try {
          if (signal?.aborted) throw new ImportCancelled();
          await addFile(client, structure.project.id, f, { progress, signal, fail });
        } catch (err) {
          if (!(err instanceof ImportCancelled)) throw err;
          fail(
            t('{n, plural, one {# file not added.} other {# files not added.}}', {
              n: files.length - i,
            }),
            null,
          );
          stopped = true;
          break;
        }
      }
      return {
        projectId: structure.project.id,
        documents,
        warnings,
        failures,
        recordingsAdded,
        recordingsLeft,
        stopped,
      };
    },
    { kind: operation.kind, ref: operation.ref },
  );
}

// Run `rename`, which gives the file stored as `stored` its own `name`. Its
// bytes are in the project either way, so a failure says only which name it kept.
async function giveName(rename, { stored, name }, fail, document) {
  try {
    await rename();
  } catch (err) {
    fail(
      t('"{name}" was added as "{stored}". {reason}', {
        name,
        stored,
        reason: humanizeError(err),
      }),
      document,
    );
  }
}

// Give each recording of `media` the name the archive has for it, where its
// upload could not (recordingUploadName, nameAfterUpload).
async function nameRecordings(client, projectId, media, fail) {
  let listed = null;
  for (const m of media) {
    const { stored, storedName: name } = m;
    await giveName(
      async () => {
        listed ??= await client.files.list(projectId);
        const f = listed.find((x) => x.document?.id === m.documentId);
        if (f && f.name !== name) await client.files.rename(f.id, name);
      },
      { stored, name },
      fail,
      m.name,
    );
  }
}

// One of the project's own files. Its bytes are the archive's, or read only
// now (Copy project), and let go when it is up.
async function addFile(client, projectId, f, { progress, signal, fail }) {
  let file;
  if (f.load) {
    const step = msg('Reading file');
    progress({ step });
    try {
      file = await f.load(
        () => {
          if (signal?.aborted) throw new ImportCancelled();
        },
        (bytes) => progress({ step, bytes }),
      );
    } catch (err) {
      if (err instanceof ImportCancelled) throw err;
      fail(
        t('"{name}": the file could not be read from the original project. {reason}', {
          name: f.name,
          reason: humanizeError(err),
        }),
        null,
      );
      return;
    }
  } else {
    file = new Blob([f.bytes], { type: f.type });
  }
  let made;
  try {
    made = await uploadProjectFile(client, projectId, {
      id: f.id,
      name: f.name,
      file,
      onProgress: progress,
      signal,
    });
  } catch (err) {
    if (err instanceof ImportCancelled) throw err;
    fail(fileFailedNote(f.name, await fileUploadFailure(client, err)), null);
    return;
  }
  // name-ok: whether the server stored the name it was sent.
  if (made.name !== f.name) {
    await giveName(
      () => client.files.rename(f.id, f.name),
      { stored: made.name, name: f.name },
      fail,
      null,
    );
  }
}

// A recording chosen for a file whose document is kept, to that document.
async function addRecording(client, projectId, m, { mix, mixQuality, progress, signal, fail }) {
  if (!m.file && !(m.tracks?.length >= 2 && mix)) return false;
  try {
    const recording =
      m.tracks?.length >= 2
        ? await mixedRecording(m.tracks, { mix, quality: mixQuality, onProgress: progress, signal })
        : { file: m.file, speakers: null };
    if (!recording.file) return false;
    await uploadRecording(client, m.documentId, m.name, {
      projectId,
      ...recording,
      onProgress: progress,
      signal,
    });
    return true;
  } catch (err) {
    if (err instanceof ImportCancelled) throw err;
    const reason = await mediaUploadFailure(client, err);
    fail(
      t('"{name}": the recording could not be added to it: {reason}', { name: m.name, reason }),
      m.name,
    );
    return false;
  }
}
