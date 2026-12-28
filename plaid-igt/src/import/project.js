// The recording of an imported document: mixed from one file per speaker, or
// converted when no browser plays it, then uploaded, with its speakers written
// after it. Every import sends its text through import/ingest.js, which calls
// these once the documents are made, so a recording that fails is a warning
// and the document stays.

import { metadataOps } from '@larc-iu/plaid-client';
import { msg, t } from '@ui/lib/i18n.js';
import { projectFullError } from '@ui/lib/projectRoom.js';
import { convertedNote, prepareRecording } from '../domain/media/playableRecording.js';
import { mediaFailedNote, mediaUploadFailure } from './mediaUpload.js';
import { ImportCancelled } from './stamps.js';
import { CHANNEL_SPEAKERS_KEY } from '../domain/media/channelSpeakers.js';

/**
 * A document's last write: its recording, if the person supplied one. A
 * failed upload is a warning that sends the person to the Media tab.
 *
 * `prepare` converts a recording no browser plays before it goes up (an ADPCM
 * WAV goes up as PCM), and refuses one it cannot convert.
 *
 * `tracks` (`[{file, offset, speaker}]`, two or more) are several recordings,
 * one per speaker, mixed by `mix` into one WAV with a channel each
 * (domain/media/mixRecordings.js) at `mixQuality`, uploaded, and followed by
 * `channelSpeakers` on the document, one entry per channel. Answers whether
 * a recording was uploaded.
 *
 * `signal` is the run's Stop: a recording not yet up is not sent, or cut off
 * (uploadRecording), and ImportCancelled thrown.
 */
export async function finishDocument({
  client,
  projectId,
  documentId,
  name,
  media = null,
  tracks = null,
  mix = null,
  mixQuality = 'full',
  prepare = false,
  onProgress = () => {},
  signal = undefined,
  warnings,
  // Where a recording that did not go up is said, `warnings` if none.
  failures = warnings,
}) {
  const mixing = tracks?.length >= 2 && mix ? tracks : null;
  if (!media && !mixing) return false;
  try {
    let recording = { file: media, speakers: null };
    if (mixing) {
      recording = await mixedRecording(mixing, { mix, quality: mixQuality, onProgress, signal });
    } else if (prepare) {
      onProgress({ step: msg('Checking recording') });
      const ready = await prepareRecording(media);
      if (ready.convertedFrom) {
        warnings?.push(convertedNote([{ name: ready.file.name, from: ready.convertedFrom }]));
      }
      if (ready.refused) {
        failures?.push(t('"{name}": {reason} Not uploaded.', { name, reason: ready.refused }));
      }
      recording.file = ready.refused ? null : ready.file;
    }
    if (!recording.file) return false;
    await uploadRecording(client, documentId, name, {
      projectId,
      ...recording,
      onProgress,
      signal,
    });
    return true;
  } catch (err) {
    if (err instanceof ImportCancelled) throw err;
    failures?.push(mediaFailedNote(name, await mediaUploadFailure(client, err)));
    return false;
  }
}

/**
 * Several recordings (`[{file, offset, speaker}]`) as the one to upload:
 * `{ file, speakers }`, the mix `mix` makes at `quality` and the speaker on
 * each of its channels. `onProgress({step})` is told what is happening. Once
 * `signal` is aborted no further file is decoded, and it throws
 * ImportCancelled.
 */
export async function mixedRecording(
  tracks,
  { mix, quality = 'full', onProgress = () => {}, signal },
) {
  const progress = (step) => onProgress({ step });
  progress(msg('Mixing recordings'));
  let file;
  try {
    file = await mix(
      tracks.map((t) => ({ file: t.file, offset: t.offset || 0 })),
      { quality, onProgress: progress, signal },
    );
  } catch (err) {
    if (signal?.aborted) throw new ImportCancelled();
    throw err;
  }
  return { file, speakers: tracks.map((t) => t.speaker || '') };
}

/** Throw the server's refusal of `file` before it is sent, when the project has no room for it. */
async function refuseUnlessRoom(client, projectId, file) {
  const full = await projectFullError(client, projectId, file.size);
  if (full) throw full;
}

/**
 * Upload `file` as the document's recording, then `speakers` (the speaker on
 * each channel of a mix) as its channelSpeakers. The list comes after the
 * upload, so a failed upload leaves none behind.
 *
 * `onProgress({step, bytes})` is told the bytes sent, `{loaded, total}`, and
 * once they are all up that the server is checking the file. `signal` cuts
 * the upload off while its bytes go up, and throws ImportCancelled: the
 * server has part of a file and stores nothing. Aborted later it does
 * nothing, as the recording may be stored by then, and the upload ends as it
 * would have.
 */
export async function uploadRecording(
  client,
  documentId,
  name,
  { projectId, file, speakers, onProgress = () => {}, signal },
) {
  await refuseUnlessRoom(client, projectId, file);
  const audit = `Import media for ${name}`; // i18n-ignore: an audit message, stored on the server
  await sendUntilStopped(
    (options) => client.documents.uploadMedia(documentId, file, audit, options),
    { sending: msg('Uploading media'), sent: msg('Checking recording'), onProgress, signal },
  );
  if (speakers) {
    await client.documents.patchMetadata(
      documentId,
      metadataOps({ [CHANNEL_SPEAKERS_KEY]: speakers }),
      `Import speakers per channel for ${name}`, // i18n-ignore: an audit message, stored on the server
    );
  }
}

/**
 * `send` (`({signal, onProgress}) => Promise`), an upload, cut off by `signal`
 * as uploadRecording says, throwing ImportCancelled. `sending` and `sent` are
 * the steps `onProgress` hears while the bytes go up and once they are all up.
 */
async function sendUntilStopped(send, { sending, sent, onProgress, signal }) {
  const cut = new AbortController();
  let allUp = false;
  const stop = () => {
    if (!allUp) cut.abort();
  };
  if (signal?.aborted) throw new ImportCancelled();
  signal?.addEventListener('abort', stop);
  onProgress({ step: sending });
  try {
    return await send({
      signal: cut.signal,
      onProgress: (bytes) => {
        allUp = bytes.total !== null && bytes.loaded >= bytes.total;
        // Sent again from the first byte after a Stop that came once it was up.
        if (signal?.aborted) stop();
        onProgress({ step: allUp ? sent : sending, bytes });
      },
    });
  } catch (err) {
    if (cut.signal.aborted) throw new ImportCancelled();
    throw err;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

/**
 * Upload `file` (a Blob) to project `projectId` as its file `name`, under the
 * planned `id`. Answers the file as stored. `onProgress` and `signal` as
 * uploadRecording's.
 */
export async function uploadProjectFile(
  client,
  projectId,
  { id, name, file, onProgress = () => {}, signal },
) {
  await refuseUnlessRoom(client, projectId, file);
  const audit = `Import file ${name}`; // i18n-ignore: an audit message, stored on the server
  return sendUntilStopped(
    (options) => client.files.create(projectId, file, { id, name, ...options }, audit),
    { sending: msg('Uploading file'), sent: msg('Saving…'), onProgress, signal },
  );
}
