// One stretch of a document's recording played and stopped at its end, for a
// page that has no Media tab player of its own (the Analyze tab's sentence
// buttons). The recording is reached as the Media tab reaches it, through
// `documents.mediaLink` (useMediaOperations.js), and streamed from that link
// by an audio element of the player's own, made on the first play: nothing is
// fetched until then. A stretch ends as the Media tab's does, snapped to its
// end and paused. Nothing loops.

// A link is asked for again this long before it expires.
const LINK_MARGIN_MS = 60_000;

/**
 * @param {object} opts
 * @param {() => Promise<{url: string, expiresAt?: string}>} opts.getLink - a
 *   new link to the recording, `client.documents.mediaLink(documentId)`
 * @param {(id: string | null) => void} [opts.onChange] - told the id of the
 *   stretch playing, or null, whenever that changes
 * @param {(error: unknown) => void} [opts.onError] - told when a play fails
 * @param {() => HTMLMediaElement} [opts.makeElement] - for tests
 */
export function createStretchPlayer({
  getLink,
  onChange = () => {},
  onError = () => {},
  makeElement = () => new Audio(),
}) {
  let el = null;
  let src = null;
  // The stretch asked for, `{ id, start, end }`, from the press on, while its
  // link is on its way too.
  let current = null;
  // The link in hand: the recording it is for (`key`), its URL and when it
  // expires, in ms.
  let held = null;
  let frame = null;
  // Bumped by every play and stop, so an answer to an older one does nothing.
  let ask = 0;

  const set = (next) => {
    const was = current?.id ?? null;
    current = next;
    if ((next?.id ?? null) !== was) onChange(next?.id ?? null);
  };
  const halt = () => {
    if (frame != null) cancelAnimationFrame(frame);
    frame = null;
    if (el && !el.paused) el.pause();
  };
  const tick = () => {
    frame = null;
    if (!current || !el) return;
    // The end of the stretch, or of the recording, or a pause from elsewhere.
    if (el.paused || el.currentTime >= current.end) {
      if (!el.paused) {
        el.currentTime = current.end;
        el.pause();
      }
      set(null);
      return;
    }
    frame = requestAnimationFrame(tick);
  };
  const fresh = (key) =>
    held &&
    held.key === key &&
    (held.expiresAt == null || Date.now() < held.expiresAt - LINK_MARGIN_MS);
  const urlFor = async (key) => {
    if (fresh(key)) return held.url;
    const link = await getLink();
    const expires = Date.parse(link?.expiresAt ?? '');
    held = { key, url: link.url, expiresAt: Number.isFinite(expires) ? expires : null };
    return held.url;
  };
  const onElementError = () => {
    // A link that stopped working (expired, or the session ended) is asked
    // for again at the next play.
    held = null;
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
      set({ id, start: range.start, end: range.end });
      let url;
      try {
        url = await urlFor(key);
      } catch (error) {
        if (mine !== ask) return;
        set(null);
        onError(error);
        return;
      }
      if (mine !== ask) return;
      if (!el) {
        el = makeElement();
        el.preload = 'auto';
        el.addEventListener('error', onElementError);
      }
      if (src !== url) {
        src = url;
        el.src = url;
      }
      el.currentTime = range.start;
      try {
        await el.play();
      } catch (error) {
        if (mine !== ask) return;
        set(null);
        onError(error);
        return;
      }
      if (mine !== ask) return;
      if (frame == null) frame = requestAnimationFrame(tick);
    },

    stop,

    /** Stop and let the element go. */
    destroy() {
      stop();
      if (el) {
        el.removeEventListener('error', onElementError);
        el.removeAttribute('src');
        el.load?.();
      }
      el = null;
      src = null;
      held = null;
    },
  };
}
