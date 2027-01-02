// What a sentence's play button on the Analyze tab plays. The owner's rule
// (2026-12-14), deliberately dumb: the segments (time-alignment tokens) whose
// text overlaps the sentence's, each played whole, so one that only partly
// overlaps at either edge is played from its own start or to its own end.
// One stretch from the earliest start to the latest end, straight through
// any gap between segments. No speaker or channel is looked at.

/**
 * The stretch of the recording a sentence plays, `{ start, end }` in seconds,
 * or null when it plays nothing: no recording, or no segment whose text
 * overlaps the sentence's.
 *
 * @param {{begin: number, end: number}} sentence - the sentence's offsets
 * @param {Array<{begin: number, end: number, metadata?: {timeBegin?: number, timeEnd?: number}}>} segments
 *   the document's time-alignment tokens, in any order
 * @param {boolean} hasRecording - whether the document has a recording
 */
export function sentenceStretch(sentence, segments, hasRecording) {
  if (!hasRecording || !sentence) return null;
  let start = Infinity;
  let end = -Infinity;
  for (const seg of segments || []) {
    if (!(seg.begin < sentence.end && seg.end > sentence.begin)) continue;
    const b = seg.metadata?.timeBegin;
    const e = seg.metadata?.timeEnd;
    if (!Number.isFinite(b) || !Number.isFinite(e)) continue;
    if (b < start) start = b;
    if (e > end) end = e;
  }
  return end > start ? { start, end } : null;
}

/**
 * The segment the Align view opens on from a sentence: of the ones its play
 * button plays, the one heard first. Null when it plays nothing.
 */
export function sentenceSegment(sentence, segments, hasRecording) {
  const stretch = sentenceStretch(sentence, segments, hasRecording);
  if (!stretch) return null;
  return segments.find(
    (seg) =>
      seg.begin < sentence.end &&
      seg.end > sentence.begin &&
      seg.metadata?.timeBegin === stretch.start,
  );
}
