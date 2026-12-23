// Where the timeline's view goes in a zoom, so that the time at one point of
// it (the pointer, or the playhead) stays at that point.

/**
 * The time `x` pixels into the view. A browser keeps a scroll to a whole
 * pixel, so read off the view after every step of a zoom the time would creep
 * away. While the view is where the last step (`last`, from anchorScroll) put
 * it and `x` is the same, the time is that step's own.
 */
export const anchorTime = ({ scrollLeft, pixelsPerSecond }, x, last = null) =>
  last && last.x === x && last.scrollLeft === scrollLeft && last.pixelsPerSecond === pixelsPerSecond
    ? last.time
    : (scrollLeft + x) / pixelsPerSecond;

/** The scroll that puts `time` at `x` pixels into the view, never before the start. */
export const anchorScroll = (time, x, pixelsPerSecond) => Math.max(0, time * pixelsPerSecond - x);
