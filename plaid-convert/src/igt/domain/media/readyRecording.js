// A recording made ready for upload with what decides it passed in: a WAV is
// decided by its `fmt ` chunk (wavAdpcm.js), and anything else by `canPlay`.
// No page, timer or player: playableRecording.js gives the app's choices
// (a browser's player, a paint before a conversion), and the converter
// passes its own.

import { message } from '../../../messages.js';
import { adpcmWavToPcm, readWavInfo, wavCodingName, wavVerdict } from './wavAdpcm.js';

const fileReader = (file) => async (from, to) =>
  new Uint8Array(await file.slice(from, Math.min(to, file.size)).arrayBuffer());

/**
 * `file` (a File or Blob with a name) ready to upload:
 *   `{ file, convertedFrom: null }`   — it plays as it is
 *   `{ file, convertedFrom: 'IMA ADPCM' }` — a new PCM WAV of the same name
 *   `{ refused: '<message naming the file>' }`
 *
 * `canPlay(file)` decides a file that is not a WAV. `onConvert(name)` is
 * told, and awaited, before a conversion, and `onConvertFailed(error)` is
 * told why one failed (the app logs it).
 */
export async function prepareRecordingWith(file, { canPlay, onConvert, onConvertFailed }) {
  const name = file.name || 'recording';
  const info = await readWavInfo(fileReader(file), file.size).catch(() => null);
  if (info) {
    // A WAV of no frames stores and then only fails to play (H2-3-3).
    if (!(info.dataSize >= Math.max(1, info.blockAlign)))
      return { refused: message('{name} has no audio.', { name }) };
    const verdict = wavVerdict(info);
    if (verdict === 'play') return { file, convertedFrom: null };
    if (verdict === 'convert') {
      // A file that cannot be read, or too large to decode in this tab's
      // memory, is refused like one that cannot be decoded at all, so the
      // person is told instead of the choice coming to nothing.
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (onConvert) await onConvert(name);
        const pcm = adpcmWavToPcm(info, bytes);
        return {
          file: new File([pcm], name, { type: 'audio/wav', lastModified: file.lastModified }),
          convertedFrom: wavCodingName(info.tag, info.bitsPerSample),
        };
      } catch (error) {
        onConvertFailed?.(error);
        return { refused: message('{name} could not be converted to PCM WAV.', { name }) };
      }
    }
    return {
      refused: message('{name} cannot be played in a browser ({coding} WAV).', {
        name,
        coding: wavCodingName(info.tag, info.bitsPerSample),
      }),
    };
  }
  if (await canPlay(file)) return { file, convertedFrom: null };
  return {
    refused: message(
      '{name} cannot be played in this browser. Convert it to MP3 or PCM WAV first.',
      {
        name,
      },
    ),
  };
}

/** The one line that says what was converted, or null when nothing was. */
export function convertedNote(converted) {
  if (!converted.length) return null;
  if (converted.length === 1) {
    return message('Converted {name} from {from} to PCM WAV.', {
      name: converted[0].name,
      from: converted[0].from,
    });
  }
  return message('Converted {n} recordings to PCM WAV.', { n: converted.length });
}
