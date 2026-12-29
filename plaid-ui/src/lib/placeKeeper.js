// Where the reader of a document is, kept while the document's screen changes
// what it shows (one History entry for another, an entry for the document
// now, what an entry changed for the document as of it).
//
// The place is the SENTENCE at the top of the window and not a scroll offset,
// since a sentence's height differs between two versions and two views. A
// screen that draws sentences marks each with `data-place` (the sentence's id)
// and `data-place-at` (its position in the document, from 0). The keeper reads
// the place off the page just before it changes (KeepPlace.jsx), and the
// screen drawn next lands on it once it has drawn its sentences (useKeptPlace,
// and igt's Analyze island, which is not React).
//
// A screen with no sentences on it keeps its own scroll offset instead, for
// when the reader comes back to it.

// Where the window's part below the pinned header starts.
const headerBottom = () =>
  parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;

// The first sentence with more than its last few pixels below the header.
const SLIVER = 4;

/** The sentence drawn on the page with this id, or null. */
export const placeEl = (id) => document.querySelector(`[data-place="${CSS.escape(id)}"]`);

/** `{id, at, top}` of the sentence at the top of the window, or null. */
export const topPlace = () => {
  const header = headerBottom();
  for (const el of document.querySelectorAll('[data-place]')) {
    const { top, bottom } = el.getBoundingClientRect();
    if (bottom > header + SLIVER) {
      return { id: el.dataset.place, at: Number(el.dataset.placeAt) || 0, top };
    }
  }
  return null;
};

/** The one of `items` (`[{id, at}]`) with the place's id, else the nearest by position. */
const nearestTo = (place, items) => {
  let best = null;
  for (const item of items) {
    if (item.id === place.id) return item;
    if (!best || Math.abs(item.at - place.at) < Math.abs(best.at - place.at)) best = item;
  }
  return best;
};

export const createPlaceKeeper = () => {
  // The place to land on, until a screen has.
  let pending = null;
  // The place last landed on, and the element landed on with its height in the
  // window: while it is still there the reader has not moved, and leaving
  // again carries the place they came with, not the nearest this view had.
  let landed = null;
  const offsets = new Map();
  // Whether a screen has landed since the page last changed what it shows.
  let settled = false;

  return {
    /** The page is about to stop showing `screen`: keep where the reader is. */
    leave(screen, view) {
      settled = false;
      const here = topPlace();
      if (!here) {
        // Nothing drawn yet, or a screen with no sentences. A place still
        // waiting to be landed on goes on waiting.
        offsets.set(screen, window.scrollY);
        return;
      }
      const still =
        landed?.el.isConnected &&
        Math.abs(landed.el.getBoundingClientRect().top - landed.top) <= SLIVER;
      pending = still ? landed.place : { ...here, view };
    },
    /** The page now shows `screen`: a screen with no sentences is put back where it was. */
    arrive(screen) {
      if (settled) return;
      const y = offsets.get(screen);
      if (y !== undefined && window.scrollY !== y) window.scrollTo(0, y);
    },
    /** The sentence of `items` to land on, or null when nothing waits. */
    target: (items) => (pending ? nearestTo(pending, items) : null),
    /**
     * Land on the sentence drawn as `el`, in `view`. The same sentence in the
     * view it was left in goes back to its height in the window. Any other
     * shows its start, no higher than under the header. A second call lands
     * there again, for a screen that development builds twice.
     */
    land(el, view) {
      const place = pending ?? landed?.place;
      if (!place) return;
      pending = null;
      settled = true;
      const same = el.dataset.place === place.id && view === place.view;
      const header = headerBottom();
      const { top, height } = el.getBoundingClientRect();
      // The header may have grown over what was left showing of it.
      const want =
        same && place.top + height > header + SLIVER ? place.top : Math.max(place.top, header);
      window.scrollBy(0, top - want);
      landed = { place, el, top: el.getBoundingClientRect().top };
    },
    /**
     * Keep the sentence at the top of the window where it is while `change`
     * slides the page to another width, which the text above it wraps to: the
     * browser does not hold a page still while its padding changes. For as
     * long as the slide runs, and no longer.
     */
    holdThrough(change) {
      const here = topPlace();
      change();
      if (!here || typeof ResizeObserver === 'undefined') return;
      const keep = () => {
        const el = placeEl(here.id);
        if (el) window.scrollBy(0, el.getBoundingClientRect().top - here.top);
      };
      const slides = document
        .getAnimations()
        .filter((a) => a.transitionProperty === 'padding-left');
      keep();
      const observer = new ResizeObserver(keep);
      observer.observe(document.body);
      Promise.allSettled(slides.map((a) => a.finished)).then(() => {
        keep();
        observer.disconnect();
      });
    },
    /** The reader is going somewhere of their own choosing. */
    drop() {
      pending = null;
      landed = null;
    },
  };
};
