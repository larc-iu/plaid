// The files of a note, read as a message to the assistant reads its own, and
// written back as they were.

import { readAttachment } from '@ui/components/assistant/attachments.js';

const BOM = '\uFEFF';
const BOM_BYTES = [0xef, 0xbb, 0xbf];

/**
 * A picked file as a note keeps it: { id, name, bytes, lines, parts }, and `bom` for
 * one that began with a byte order mark, which reading takes off its text.
 */
export const readFile = async (picked, budget) => {
  const { id, name, bytes, lines, parts } = await readAttachment(picked, budget);
  const start = new Uint8Array(await picked.slice(0, 3).arrayBuffer());
  const bom = BOM_BYTES.every((b, i) => start[i] === b);
  return { id, name, bytes, lines, parts, ...(bom ? { bom } : {}) };
};

/** A file of a note to save, { blob, name }, from its text. A PDF is kept as
 * text only, and is named so. */
export const downloadOf = ({ name, bom }, text) => ({
  blob: new Blob([bom ? BOM + text : text], { type: 'text/plain;charset=utf-8' }),
  name: /\.pdf$/i.test(name) ? `${name}.txt` : name,
});
