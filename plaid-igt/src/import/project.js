// The recording of an imported document: mixed from one file per speaker, or
// converted when no browser plays it, then uploaded, with its speakers written
// after it. Every import sends its text through import/ingest.js, which calls
// these once the documents are made, so a recording that fails is a warning
// and the document stays.

import { metadataOps } from '@larc-iu/plaid-client';
import { msg, t } from '@ui/lib/i18n.js';
import { convertedNote, prepareRecording } from '../domain/media/playableRecording.js';
import { mediaFailedNote, mediaUploadFailure } from './mediaUpload.js';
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
 */
export async function finishDocument({
  client,
  documentId,
  name,
  media = null,
  tracks = null,
  mix = null,
  mixQuality = 'full',
  prepare = false,
  onProgress,
  progress = () => {},
  check = () => {},
  warnings,
  // Where a recording that did not go up is said, `warnings` if none.
  failures = warnings,
}) {
  const mixing = tracks?.length >= 2 && mix ? tracks : null;
  if (!media && !mixing) return false;
  check();
  try {
    let recording = { file: media, speakers: null };
    if (mixing) {
      recording = await mixedRecording(mixing, { mix, quality: mixQuality, progress });
    } else if (prepare) {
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
    progress(msg('Uploading media'));
    await uploadRecording(client, documentId, name, { ...recording, onProgress });
    return true;
  } catch (err) {
    failures?.push(mediaFailedNote(name, await mediaUploadFailure(client, err)));
    return false;
  }
}

/**
 * Several recordings (`[{file, offset, speaker}]`) as the one to upload:
 * `{ file, speakers }`, the mix `mix` makes at `quality` and the speaker on
 * each of its channels. `progress(step)` is told what is happening.
 */
export async function mixedRecording(tracks, { mix, quality = 'full', progress = () => {} }) {
  progress(msg('Mixing recordings'));
  const file = await mix(
    tracks.map((t) => ({ file: t.file, offset: t.offset || 0 })),
    { quality, onProgress: progress },
  );
  return { file, speakers: tracks.map((t) => t.speaker || '') };
}

/**
 * Upload `file` as the document's recording, then `speakers` (the speaker on
 * each channel of a mix) as its channelSpeakers. The list comes after the
 * upload, so a failed upload leaves none behind.
 */
export async function uploadRecording(client, documentId, name, { file, speakers, onProgress }) {
  const audit = `Import media for ${name}`; // i18n-ignore: an audit message, stored on the server
  await client.documents.uploadMedia(documentId, file, audit, {
    onProgress: (bytes) =>
      onProgress?.({ phase: 'document', doc: name, step: msg('Uploading media'), bytes }),
  });
  if (speakers) {
    await client.documents.patchMetadata(
      documentId,
      metadataOps({ [CHANNEL_SPEAKERS_KEY]: speakers }),
      `Import speakers per channel for ${name}`, // i18n-ignore: an audit message, stored on the server
    );
  }
}
