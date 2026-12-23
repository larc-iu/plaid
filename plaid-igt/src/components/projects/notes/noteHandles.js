// A search named in an argument, "{q3}" ("{ Q3 }" too), which stands for that search's count.

const HANDLE = /\{\s*(q\d+)\s*\}/gi;

/**
 * What each handle of a note's `searches` stands for: a function from "q3" to
 * { state: 'ok', text } with the number as shown, { state: 'loading' }, or
 * { state: 'gone' } or { state: 'error' }, for which no number is to be had.
 */
export const handleReader = (searches, countFor) => {
  const patterns = new Map(searches.map((s) => [s.handle, s.pattern]));
  return (handle) => {
    if (!patterns.has(handle)) return { state: 'gone' };
    const { state, total } = countFor(patterns.get(handle));
    return state === 'ok' ? { state, text: total.toLocaleString() } : { state };
  };
};

/** Text with the handles in it told apart: [{ text, handle }], `handle` only on
 * those, or null where there is none. */
export const handleParts = (text) => {
  const parts = [];
  let at = 0;
  for (const m of text.matchAll(HANDLE)) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index) });
    parts.push({ text: m[0], handle: m[1].toLowerCase() });
    at = m.index + m[0].length;
  }
  if (!parts.length) return null;
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
};

/** Text with each handle that has a count replaced by it. */
export const fillHandles = (text, read) =>
  text.replace(HANDLE, (typed, handle) => {
    const { state, text: number } = read(handle.toLowerCase());
    return state === 'ok' ? number : typed;
  });

/** Text with each handle in `handles`, a map, replaced by the one it goes to. */
export const renameHandles = (text, handles) =>
  text.replace(HANDLE, (typed, handle) => {
    const to = handles.get(handle.toLowerCase());
    return to ? `{${to}}` : typed;
  });

/** The handles named in some texts whose reading is one of `states`, once each. */
export const handlesIn = (texts, read, states) => [
  ...new Set(
    texts
      .flatMap((text) => [...text.matchAll(HANDLE)].map((m) => m[1].toLowerCase()))
      .filter((handle) => states.includes(read(handle).state)),
  ),
];
