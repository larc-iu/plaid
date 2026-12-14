// Readying a chosen recording for upload: what the browser cannot play is
// either made playable or refused, before a byte goes up.
//
// Every path that uploads a recording passes it through here when it is
// chosen: the Media tab, and each importer's recordings. A WAV is decided by
// its `fmt ` chunk (wavAdpcm.js): PCM, 32-bit float, A-law and mu-law go as
// they are, IMA and MS ADPCM and 64-bit float are decoded to a 16-bit PCM WAV
// of the same rate and channels (the same length, so no time in the document
// moves), and any other coding is refused by name. Anything else is asked of a media element.

import { bareMediaType, mediaTypeForName } from './mediaTypes.js';
import { convertedNote, prepareRecordingWith } from './readyRecording.js';

export { convertedNote };

const PROBE_TIMEOUT_MS = 5000;

/**
 * Whether this browser can play `file`, which is not a WAV. It is loaded into
 * a media element whatever `canPlayType` says, since that answers "maybe" for
 * every MP3 and M4A, random bytes included. Only the header is read: an error
 * that it cannot be decoded is a no, metadata is a yes, and silence until the
 * timeout is a yes, since nothing proved otherwise. Its length is not
 * questioned here: a file whose sound and length disagree plays, and the
 * Media tab says so once it is stored (soundLength.js). Outside a browser
 * everything is playable.
 */
async function browserCanPlay(file, { timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  if (typeof document === 'undefined' || typeof URL?.createObjectURL !== 'function') return true;
  const type = bareMediaType(file.type) || mediaTypeForName(file.name, '');
  const el = document.createElement(type.startsWith('video/') ? 'video' : 'audio');
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(true), timeoutMs);
      const done = (answer) => {
        clearTimeout(timer);
        resolve(answer);
      };
      el.addEventListener('loadedmetadata', () => done(true), { once: true });
      el.addEventListener(
        'error',
        () => {
          const code = el.error?.code;
          // 3: cannot be decoded. 4: no decoder for the format.
          done(!(code === 3 || code === 4));
        },
        { once: true },
      );
      el.preload = 'metadata';
      el.muted = true;
      el.src = url;
    });
  } finally {
    el.removeAttribute('src');
    el.load?.();
    URL.revokeObjectURL(url);
  }
}

// Resolves once the screen has had a chance to paint: after the next frame,
// or after a tenth of a second where frames do not come (a hidden tab).
const nextPaint = () =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, 100);
    if (typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(() =>
      setTimeout(() => {
        clearTimeout(timer);
        resolve();
      }, 0),
    );
  });

/**
 * `file` (a File or Blob with a name) ready to upload, as
 * prepareRecordingWith (readyRecording.js) gives it: `canPlay` decides a file
 * that is not a WAV (browserCanPlay unless given), and `onConvert(name)` is
 * told before a conversion, which holds the tab for about 30 ms a MB, and the
 * screen paints once before it starts. A conversion that fails is logged.
 */
export function prepareRecording(file, { canPlay = browserCanPlay, onConvert } = {}) {
  return prepareRecordingWith(file, {
    canPlay,
    onConvertFailed: (error) => console.error('Converting a recording failed:', error),
    onConvert:
      onConvert &&
      (async (name) => {
        onConvert(name);
        await nextPaint();
      }),
  });
}

/**
 * Ready several chosen recordings at once: `{ files, converted, refused }`,
 * `files` in the order given with each converted one in place of its original
 * and the refused ones left out, `converted` as `[{ name, from }]` and
 * `refused` as messages.
 */
export async function prepareRecordings(files, options) {
  const out = { files: [], converted: [], refused: [] };
  for (const file of files) {
    const ready = await prepareRecording(file, options);
    if (ready.refused) {
      out.refused.push(ready.refused);
    } else {
      out.files.push(ready.file);
      if (ready.convertedFrom) out.converted.push({ name: file.name, from: ready.convertedFrom });
    }
  }
  return out;
}
