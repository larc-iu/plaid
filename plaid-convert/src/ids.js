// An id source that repeats: each call the next UUIDv7 of a sequence that
// starts at a given time, so a conversion run twice with the same source and
// the same `exportedAt` gives the same bytes. The ids sort in the order
// they are made, as core requires of a plan's ids, and nothing here reads
// the clock or chance.
//
//   convert(files, { from, to, exportedAt, mint: sequentialIds(Date.parse(exportedAt)) })

const hex = (n, width) => n.toString(16).padStart(width, '0');

/**
 * A function answering the next UUIDv7 of a sequence each call: `ms` (a
 * time in milliseconds) as every id's time, and a count from 1 in its last
 * bits.
 */
export function sequentialIds(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms >= 2 ** 48) {
    throw new Error('sequentialIds needs a time in milliseconds');
  }
  const time = hex(ms, 12);
  let n = 0;
  return () => {
    n += 1;
    const count = hex(n, 15);
    return `${time.slice(0, 8)}-${time.slice(8)}-7000-8${count.slice(0, 3)}-${count.slice(3)}`;
  };
}
