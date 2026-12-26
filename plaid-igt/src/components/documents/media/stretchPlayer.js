// One stretch of a document's recording played and stopped at its end, for a
// page that has no Media tab player of its own (the Analyze tab's sentence
// buttons). The recording is reached as the Media tab reaches it, through
// `documents.mediaLink` (useMediaOperations.js), and streamed from that link
// by an audio element of the player's own, made on the first play: nothing is
// fetched until then. An MP3 of variable bitrate, which the element seeks
// wrong in by seconds, is read whole instead on that first play and played
// from the copy (mp3Seekable.js). A stretch ends as the Media tab's does,
// snapped to its end and paused. Nothing loops.

import { isVariableMp3At, seekableMp3 } from '../../../domain/media/mp3Seekable.js';

// A link is asked for again this long before it expires.
const LINK_MARGIN_MS = 60_000;

/**
 * @param {object} opts
 * @param {() => Promise<{url: string, expiresAt?: string}>} opts.getLink - a
 *   new link to the recording, `client.documents.mediaLink(documentId)`
 * @param {(id: string | null, was: string | null) => void} [opts.onChange] -
 *   told the id of the stretch playing, or null, and the one before, whenever
 *   that changes
 * @param {(error: unknown) => void} [opts.onError] - told when a play fails
 * @param {(id: string | null) => void} [opts.onWaiting] - told the id of the
 *   stretch waiting for the whole recording to be read, and null once it is
 *   not waiting any more
 * @param {() => HTMLMediaElement} [opts.makeElement] - for tests
 */
export function createStretchPlayer({
  getLink,
  onChange = () => {},
  onError = () => {},
  onWaiting = () => {},
  makeElement = () => new Audio(),
}) {
  let el = null;
  let src = null;
  // The stretch asked for, `{ id, start, end }`, from the press on, while its
  // link is on its way too.
  let current = null;
  // The link in hand: the recording it is for (`key`), its URL and when it
  // expires, in ms. `source` resolves to what the element plays: the link, or
  // the recording read whole (`file`, a blob: URL), which never expires.
  let held = null;
  let waiting = null;
  let closed = false;
  let frame = null;
  // Whether the element plays the current stretch: from its play() on, until
  // a halt. The end is watched only then, since a pause or a seek of an
  // earlier play also sends a timeupdate.
  let running = false;
  // Bumped by every play and stop, so an answer to an older one does nothing.
  let ask = 0;

  const set = (next) => {
    const was = current?.id ?? null;
    current = next;
    const now = next?.id ?? null;
    if (now !== was) onChange(now, was);
  };
  const setWaiting = (id) => {
    if (id === waiting) return;
    waiting = id;
    onWaiting(id);
  };
  const letGo = () => {
    held?.reading.abort();
    if (held?.file) URL.revokeObjectURL(held.file);
    held = null;
  };
  const halt = () => {
    running = false;
    if (frame != null) cancelAnimationFrame(frame);
    frame = null;
    if (el && !el.paused) el.pause();
  };
  // The end of the stretch, or of the recording, or a pause from elsewhere,
  // ends the play. Asked every frame, and on every timeupdate too, which
  // goes on about four times a second in a hidden browser tab, where frames
  // stop.
  const checkEnd = () => {
    if (!running || !current || !el) return true;
    if (!el.paused && el.currentTime < current.end) return false;
    if (!el.paused) el.currentTime = current.end;
    halt();
    set(null);
    return true;
  };
  const tick = () => {
    frame = null;
    if (!checkEnd()) frame = requestAnimationFrame(tick);
  };
  const fresh = (key) =>
    held &&
    held.key === key &&
    (held.wholeFile || held.expiresAt == null || Date.now() < held.expiresAt - LINK_MARGIN_MS);
  const sourceOf = async (link) => {
    const { signal } = link.reading;
    if (!(await isVariableMp3At(link.url, { signal }))) return link.url;
    link.wholeFile = true;
    if (current && held === link) setWaiting(current.id);
    // Out of the HTTP cache, as the Media tab reads it (recordingReadWorker.js).
    const response = await fetch(link.url, { signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    const file = URL.createObjectURL((await seekableMp3(blob)) ?? blob);
    if (signal.aborted) URL.revokeObjectURL(file);
    else link.file = file;
    return file;
  };
  const linkFor = async (key) => {
    if (fresh(key)) return held;
    const link = await getLink();
    // Nothing is read for a page that has gone.
    if (closed) throw new Error('closed');
    // Two presses can each have asked before either link came. The second one
    // to come would stop the read begun from the first.
    if (fresh(key)) return held;
    letGo();
    const expires = Date.parse(link?.expiresAt ?? '');
    const mine = {
      key,
      url: link.url,
      expiresAt: Number.isFinite(expires) ? expires : null,
      reading: new AbortController(),
      wholeFile: false,
      file: null,
      source: null,
    };
    held = mine;
    mine.source = sourceOf(mine);
    // Told by whoever plays it, if anyone still does.
    mine.source.catch(() => {
      if (held === mine) letGo();
    });
    return mine;
  };
  const onElementError = () => {
    // A link that stopped working (expired, or the session ended) is asked
    // for again at the next play.
    letGo();
    src = null;
    if (!current) return;
    ask += 1;
    halt();
    set(null);
    onError(el?.error ?? new Error('media error'));
  };

  const stop = () => {
    ask += 1;
    halt();
    setWaiting(null);
    set(null);
  };

  return {
    /** The id of the stretch playing, or asked for and about to play. */
    get playing() {
      return current?.id ?? null;
    },

    /**
     * Play `range` (`{ start, end }`, seconds) of the recording named `key`
     * (the document's media URL, which changes with the recording), under
     * `id`. Whatever played stops first.
     */
    async play(id, range, key) {
      halt();
      ask += 1;
      const mine = ask;
      // The link is asked for before anyone is told, so the redraw that
      // shows the press does not hold the request up.
      const linked = linkFor(key);
      set({ id, start: range.start, end: range.end });
      const failed = (error) => {
        if (mine !== ask) return;
        setWaiting(null);
        set(null);
        onError(error);
      };
      let link;
      try {
        link = await linked;
      } catch (error) {
        failed(error);
        return;
      }
      if (mine !== ask) return;
      if (!el) {
        el = makeElement();
        // As the Media tab's player on a link (MediaPlayer.jsx): the header
        // and a few seconds, then only what a play needs. With `auto` Chrome
        // reads the whole recording through the link, hundreds of MB for an
        // hour of WAV, for one sentence.
        el.preload = 'metadata';
        el.addEventListener('error', onElementError);
        el.addEventListener('timeupdate', checkEnd);
      }
      const give = (url) => {
        if (src === url) return;
        src = url;
        el.src = url;
      };
      // The element reads the link's header while a short read tells whether
      // the link is what it plays.
      if (!link.file) give(link.url);
      if (link.wholeFile && !link.file) setWaiting(id);
      try {
        const source = await link.source;
        if (mine !== ask) return;
        setWaiting(null);
        give(source);
        el.currentTime = range.start;
        await el.play();
      } catch (error) {
        failed(error);
        return;
      }
      if (mine !== ask) return;
      running = true;
      if (frame == null) frame = requestAnimationFrame(tick);
    },

    stop,

    /** Stop and let the element go. */
    destroy() {
      closed = true;
      stop();
      if (el) {
        el.removeEventListener('error', onElementError);
        el.removeEventListener('timeupdate', checkEnd);
        el.removeAttribute('src');
        el.load?.();
      }
      el = null;
      src = null;
      letGo();
    },
  };
}
