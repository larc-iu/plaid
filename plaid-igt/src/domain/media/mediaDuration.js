// How long a recording is, without decoding it.
//
// Two ways, because neither covers everything.
//
// An MP4/M4A/MOV says so in its `mvhd` box, and the box chain can be WALKED
// rather than read: each box header gives its own size, so skipping a
// 250 MB `mdat` costs one 16-byte read. This matters because ffmpeg writes
// `moov` at the END by default, and a <video preload="metadata"> handed such a
// file simply never fires loadedmetadata — the case that sent this looking.
//
// A WAV says so in its `fmt ` and `data` chunks, which is worth reading for the
// same reason: an hour of uncompressed audio is hundreds of megabytes, exactly
// the file that needs converting, and Chrome will not report metadata for one
// of those either.
//
// Everything else (MP3, WebM, Ogg) goes to a media element, which reads the
// header and stops. Anything that fails all three is unknown, and a caller has
// to manage without: this only decides whether a size can be promised before a
// conversion, never whether one can happen.

import { mp4Duration, readHeaderDuration, wavDuration } from './headerDuration.js';

export { readHeaderDuration };

const ELEMENT_TIMEOUT_MS = 4000;

/** Ask the browser's own media pipeline, which reads the header and stops. */
function elementDuration(file) {
  return new Promise((resolve) => {
    let url = null;
    let el = null;
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      if (el) {
        el.removeAttribute('src');
        el.load?.();
      }
      if (url) URL.revokeObjectURL(url);
      resolve(value);
    };
    try {
      url = URL.createObjectURL(file);
      // An <audio> for audio: a <video> handed a large audio-only file reports
      // no metadata at all, which is how the WAV reader above came to exist.
      el = document.createElement(file.type?.startsWith('video/') ? 'video' : 'audio');
      el.preload = 'metadata';
      el.muted = true;
      el.addEventListener('loadedmetadata', () =>
        finish(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null),
      );
      el.addEventListener('error', () => finish(null));
      el.src = url;
      setTimeout(() => finish(null), ELEMENT_TIMEOUT_MS);
    } catch {
      finish(null);
    }
  });
}

/** Duration in seconds, or null when neither way can say. */
export async function readDuration(file) {
  return (await readHeaderDuration(file)) ?? elementDuration(file);
}

export const __test = { mp4Duration, wavDuration };
