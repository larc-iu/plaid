// When a transcript row, or a segment's block on the timeline, may skip a
// render: every prop is the same, except that its segment may be another
// object with the same id and the same metadata.
//
// A text edit moves the code-point offsets of every segment after it, so each
// of those is a new object although nothing the row shows changed: not its
// times, speaker or provenance marks (all in the metadata, which an edit that
// does not touch them leaves the very object it was, rawCopy.js), and not its
// text, which is a prop of its own. The row reads its segment's id and metadata
// only. Its handlers take the id, or read the segment as stored now
// (TranscriptList's handleFocusRow and handlePlayToggle), so the offsets of
// the object it holds never reach a write. The same holds for a block, whose
// resize writes by id and clamps against the segments as stored.
export const sameSegmentRowProps = (prev, next) => {
  for (const key in next) {
    if (key === 'token') {
      const a = prev.token;
      const b = next.token;
      if (a !== b && (a.id !== b.id || a.metadata !== b.metadata)) return false;
    } else if (!Object.is(prev[key], next[key])) {
      return false;
    }
  }
  return Object.keys(prev).length === Object.keys(next).length;
};
