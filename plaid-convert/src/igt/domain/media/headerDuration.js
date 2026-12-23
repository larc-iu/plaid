// How long a recording is, from its own header: an MP4/M4A/MOV's `mvhd` box
// or a WAV's `fmt ` and `data` chunks. Reads only the bytes it needs and
// touches no media element, so an export runs it anywhere (mediaDuration.js
// says why each way exists, and adds the media element for the rest).

const HEADER = 16;

const readSlice = async (file, from, to) =>
  new DataView(await file.slice(from, Math.min(to, file.size)).arrayBuffer());

const typeAt = (view, at) =>
  String.fromCharCode(
    view.getUint8(at),
    view.getUint8(at + 1),
    view.getUint8(at + 2),
    view.getUint8(at + 3),
  );

/**
 * Walk the top-level box chain to `moov`, then its children to `mvhd`, and
 * read the duration off it. Null when the file is not this shape.
 */
export async function mp4Duration(file) {
  const walk = async (from, end, wanted) => {
    let at = from;
    while (at + 8 <= end) {
      const head = await readSlice(file, at, at + HEADER);
      if (head.byteLength < 8) return null;
      let size = head.getUint32(0);
      const type = typeAt(head, 4);
      let body = at + 8;
      if (size === 1) {
        if (head.byteLength < 16) return null;
        // 64-bit sizes past 2^53 cannot be a real file: the high word is 0.
        size = head.getUint32(8) * 2 ** 32 + head.getUint32(12);
        body = at + 16;
      } else if (size === 0) {
        size = end - at; // extends to the end of the file
      }
      if (size < 8) return null;
      if (type === wanted) return { body, end: at + size };
      at += size;
    }
    return null;
  };

  const moov = await walk(0, file.size, 'moov');
  if (!moov) return null;
  const mvhd = await walk(moov.body, moov.end, 'mvhd');
  if (!mvhd) return null;

  const box = await readSlice(file, mvhd.body, mvhd.body + 32);
  if (box.byteLength < 20) return null;
  const version = box.getUint8(0);
  // version 0: creation(4) modified(4) timescale(4) duration(4)
  // version 1: creation(8) modified(8) timescale(4) duration(8)
  const timescale = version === 1 ? box.getUint32(20) : box.getUint32(12);
  const duration =
    version === 1 ? box.getUint32(24) * 2 ** 32 + box.getUint32(28) : box.getUint32(16);
  if (!timescale || !duration || duration === 0xffffffff) return null;
  return duration / timescale;
}

/**
 * RIFF/WAVE: walk the chunks to `fmt ` for the byte rate and `data` for the
 * length in bytes. Null when the file is not this shape.
 */
export async function wavDuration(file) {
  const head = await readSlice(file, 0, 12);
  if (head.byteLength < 12) return null;
  if (typeAt(head, 0) !== 'RIFF' || typeAt(head, 8) !== 'WAVE') return null;

  let at = 12;
  let byteRate = 0;
  while (at + 8 <= file.size) {
    const chunk = await readSlice(file, at, at + 8);
    if (chunk.byteLength < 8) return null;
    const id = typeAt(chunk, 0);
    const size = chunk.getUint32(4, true); // RIFF is little-endian
    const body = at + 8;
    if (id === 'fmt ' && size >= 16) {
      const fmt = await readSlice(file, body, body + 16);
      byteRate = fmt.getUint32(8, true);
    } else if (id === 'data') {
      if (!byteRate) return null;
      // A streamed WAV can declare size 0, or 0xFFFFFFFF, and run to the end
      // of the file. No recording is longer than its file.
      const left = file.size - body;
      const bytes = size > 0 ? Math.min(size, left) : left;
      return bytes / byteRate;
    }
    // Chunks are padded to an even length.
    at = body + size + (size % 2);
  }
  return null;
}

/**
 * Duration in seconds from the file's own header (an MP4 family file or a
 * WAV), or null. No media element, so it runs anywhere, an export included.
 */
export async function readHeaderDuration(file) {
  for (const read of [mp4Duration, wavDuration]) {
    try {
      const seconds = await read(file);
      if (seconds) return seconds;
    } catch {
      // A truncated or unusual file: try the next way of asking.
    }
  }
  return null;
}
