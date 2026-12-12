// Reading the start of a stretch before it is played, so that a play
// starts from bytes already in hand rather than one round trip later.
//
// A second, silent media element on the player's own link is seeked to the
// stretch. Chrome keeps what media elements read in one store per link and
// page, shared by every element on that link, so the player seeking there
// later reads those bytes and asks the server only for what follows. A
// `fetch` of the same range does not do it: the player never reads what a
// script stored in the HTTP cache, and asks the server for all of it again.
// Nothing here moves the player: its playback position is never touched. A
// play pressed while a read ahead is under way joins its request rather than
// waiting behind it.
//
// The element stays, on the same link, and each read ahead seeks it: a new
// element, or this one given its link again, reads the head of the file
// again first, a round trip and about 230 KB. With `preload="metadata"`
// Chrome reads about three seconds from where it is seeked and stops.

// Whether `ranges` (a TimeRanges) holds all of [from, to].
export const holds = (ranges, from, to) => {
  for (let i = 0; i < (ranges?.length ?? 0); i++) {
    if (ranges.start(i) <= from + 0.05 && ranges.end(i) >= to - 0.05) return true;
  }
  return false;
};

/**
 * One silent element, seeked to the newest stretch asked for.
 * @param {() => HTMLMediaElement} [make] the element, made on first use
 */
export function createReadAhead(make = () => document.createElement('audio')) {
  let el = null;
  let url = null;
  let at = null;

  const seek = () => {
    if (at !== null) el.currentTime = at;
  };

  const start = (link, time) => {
    at = time;
    if (!el) {
      el = make();
      el.muted = true;
      el.preload = 'metadata';
      el.addEventListener('loadedmetadata', seek);
    }
    if (url !== link) {
      url = link;
      el.src = link;
    } else if (el.readyState >= 1) {
      seek();
    }
  };

  // No src and a load: the element stops reading and lets the link go. What
  // it read stays in the store the player reads from.
  const stop = () => {
    if (!el || url === null) return;
    url = null;
    at = null;
    el.removeAttribute('src');
    try {
      el.load();
    } catch {
      // A test DOM has no media loading.
    }
  };

  // Whether the element holds the first two seconds from `time`, enough for
  // a play to start. Its `buffered` shows the link's whole store, what the
  // player read included, once it has the link.
  const has = (time) =>
    !!el && url !== null && holds(el.buffered, time, Math.min(time + 2, el.duration || Infinity));

  // The player sent elsewhere: a read still under way is stopped, since it
  // shares the line with the player's own. One already done is only
  // forgotten, keeping the link, so the next read ahead is a seek and not a
  // new load of the head. A seek elsewhere does not stop a read, Chrome goes
  // on with it for a while.
  const halt = () => {
    if (!el || at === null) return;
    if (has(at)) at = null;
    else stop();
  };

  // The last read, once it has finished: its time, given once, and then
  // forgotten. Null while it is under way, or when there is none.
  const finished = () => {
    if (at === null || !has(at)) return null;
    const done = at;
    at = null;
    return done;
  };

  // The last read, forgotten whether it finished or not.
  const forget = () => {
    at = null;
  };

  // Where the element was last sent, or null once it finished, was halted or
  // was let go.
  const target = () => at;

  return { start, stop, halt, has, finished, forget, target };
}
