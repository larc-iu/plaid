// A file name safe on every system. A file of its own, with no import, so
// code that names files and never shows a toast (igt's exporters, the
// converter) reaches neither the toast library nor React. download.js
// re-exports it.

/**
 * `name` as a file name every system takes (no extension handling): the
 * characters a path or a zip entry may not hold, and control characters, made
 * spaces, runs of space made one, dots trimmed from either end, and at most
 * 120 code points. `untitled` when nothing is left.
 */
export function sanitizeFilename(name) {
  const cleaned = String(name ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '');
  // Cap by code points so the cut can't strand half a surrogate pair.
  const capped = [...cleaned].slice(0, 120).join('').trim();
  return capped === '' ? 'untitled' : capped;
}
