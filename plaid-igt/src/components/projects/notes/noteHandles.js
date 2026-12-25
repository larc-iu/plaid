import { formatNumber } from '@ui/lib/formatNumber.js';

// A handle named in an argument or a text block: "{q3}" ("{ Q3 }" too) stands
// for the count of that search, and "{r1}" for a link (noteLinks.js).

/** The pattern of one, for the editor. */
export const HANDLE_PATTERN = '\\{\\s*([qr]\\d+)\\s*\\}';
const HANDLE = new RegExp(HANDLE_PATTERN, 'gi');

/**
 * What each handle of a note's `searches` stands for: a function from "q3" to
 * { state: 'ok', text } with the number as shown, { state: 'loading' }, or
 * { state: 'gone' } or { state: 'error' }, for which no number is to be had. A
 * handle of a link, "r1", is { state: 'link', link } with what it links to
 * (`standing`, useNoteLinks) once that is read.
 */
export const handleReader = (searches, countFor, links = [], standing = new Map()) => {
  const linked = new Set(links.map((l) => l.handle));
  const patterns = new Map(searches.map((s) => [s.handle, s.pattern]));
  return (handle) => {
    if (linked.has(handle)) {
      const link = standing.get(handle);
      return link ? { state: 'link', link } : { state: 'loading' };
    }
    if (!patterns.has(handle)) return { state: 'gone' };
    const { state, total } = countFor(patterns.get(handle));
    return state === 'ok' ? { state, text: formatNumber(total) } : { state };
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

/** Every handle named in some texts. */
export const handlesNamed = (texts) =>
  new Set(texts.flatMap((text) => [...text.matchAll(HANDLE)].map((m) => m[1].toLowerCase())));

/** The handles named in some texts whose reading is one of `states`, once each. */
export const handlesIn = (texts, read, states) =>
  [...handlesNamed(texts)].filter((handle) => states.includes(read(handle).state));
