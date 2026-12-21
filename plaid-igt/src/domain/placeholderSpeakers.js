// Overlap on the Media tab, before diarization. Two segments may overlap in
// time only when both carry a speaker and the speakers differ
// (alignmentTimes.js), and that rule stays. What a Media action that may
// overlap (a drag that starts inside another segment, a typed time, a merge,
// a new segment from text or from a proposal) does instead of stopping is
// give every unlabelled segment in the overlaps it makes or touches a
// placeholder speaker in the same write, "Speaker N" with the lowest N no
// segment it overlaps carries. Of two unlabelled segments, the earlier is
// labelled first. Only two segments with the same speaker are still kept
// apart. A placeholder is an ordinary speaker afterwards.

const timeBeginOf = (tok) => tok.metadata?.timeBegin ?? 0;
const timeEndOf = (tok) => tok.metadata?.timeEnd ?? timeBeginOf(tok);
const speakerOf = (tok) => (tok.metadata?.speaker || '').trim();
const overlap = (a, b) => timeBeginOf(a) < timeEndOf(b) && timeEndOf(a) > timeBeginOf(b);

// Kept on the document, so in English whatever the screen's language, as the
// built-in detector's name is: one speaker is one name for every reader.
const placeholderSpeaker = (n) => `Speaker ${n}`;

/**
 * The speakers to give, `Map<id, label>`: one for each unlabelled segment
 * that is one of `changed` (ids) and overlaps another, or that overlaps one
 * of `changed`, taken in time order. An overlap elsewhere in the layer is
 * left alone.
 */
export function placeholderSpeakers(tokens, changed) {
  const list = tokens || [];
  const changedIds = new Set(changed);
  const label = new Map(list.map((tok) => [tok.id, speakerOf(tok)]));
  const overlapping = (tok) => list.filter((o) => o.id !== tok.id && overlap(o, tok));
  // A changed segment in any overlap, a neighbour only in its overlap with a
  // changed one. Found from the changed segments, a pass over the layer for
  // each: every pair of a 5,000-segment layer took most of a second a write.
  const involvedIds = new Set();
  for (const tok of list) {
    if (!changedIds.has(tok.id)) continue;
    const others = overlapping(tok);
    if (others.length) involvedIds.add(tok.id);
    for (const o of others) involvedIds.add(o.id);
  }
  const involved = list.filter((tok) => involvedIds.has(tok.id));
  const sorted = [...involved].sort(
    (a, b) => timeBeginOf(a) - timeBeginOf(b) || String(a.id).localeCompare(String(b.id)),
  );
  const given = new Map();
  for (const tok of sorted) {
    if (label.get(tok.id)) continue;
    const taken = new Set(
      overlapping(tok)
        .map((o) => label.get(o.id))
        .filter(Boolean),
    );
    let n = 1;
    while (taken.has(placeholderSpeaker(n))) n += 1;
    label.set(tok.id, placeholderSpeaker(n));
    given.set(tok.id, placeholderSpeaker(n));
  }
  return given;
}

// A speaker no segment can carry, one per segment.
const standIn = (id) => `\u0000${String(id ?? 'new')}`;

/**
 * A segment as the overlap rule sees it once it is labelled: an unlabelled
 * one carries a speaker of its own, so it may overlap any segment, and only
 * two with the same speaker are kept apart. For the checks of a Media action
 * that may overlap, never to store.
 */
export const asLabelled = (tok) =>
  speakerOf(tok) ? tok : { ...tok, metadata: { ...tok.metadata, speaker: standIn(tok.id) } };

/** Every segment of `tokens` as `asLabelled` has it. */
export const allAsLabelled = (tokens) => (tokens || []).map(asLabelled);
