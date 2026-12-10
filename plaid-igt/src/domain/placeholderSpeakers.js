import { t } from '@ui/lib/i18n.js';

// Overlap on the Media tab, before diarization. Two segments may overlap in
// time only when both carry a speaker and the speakers differ
// (alignmentTimes.js), and that rule stays. What a Media action that would
// leave an unlabelled segment overlapping another does instead of stopping is
// give every such segment a placeholder speaker in the same write, "Speaker
// N" with the lowest N no segment it overlaps carries. Of two unlabelled
// segments, the earlier is labelled first. Only two segments with the same
// speaker are still kept apart. A placeholder is an ordinary speaker
// afterwards.

const timeBeginOf = (tok) => tok.metadata?.timeBegin ?? 0;
const timeEndOf = (tok) => tok.metadata?.timeEnd ?? timeBeginOf(tok);
const speakerOf = (tok) => (tok.metadata?.speaker || '').trim();
const overlap = (a, b) => timeBeginOf(a) < timeEndOf(b) && timeEndOf(a) > timeBeginOf(b);

/** The placeholder speaker `n`. */
export const placeholderSpeaker = (n) => t('Speaker {n}', { n });

/**
 * The speakers to give, `Map<id, label>`: one for each unlabelled segment of
 * `tokens` that overlaps another in time, taken in time order.
 */
export function placeholderSpeakers(tokens) {
  const list = tokens || [];
  const sorted = [...list].sort(
    (a, b) => timeBeginOf(a) - timeBeginOf(b) || String(a.id).localeCompare(String(b.id)),
  );
  const label = new Map(list.map((tok) => [tok.id, speakerOf(tok)]));
  const given = new Map();
  for (const tok of sorted) {
    if (label.get(tok.id)) continue;
    const over = list.filter((o) => o.id !== tok.id && overlap(o, tok));
    if (!over.length) continue;
    const taken = new Set(over.map((o) => label.get(o.id)).filter(Boolean));
    let n = 1;
    while (taken.has(placeholderSpeaker(n))) n += 1;
    label.set(tok.id, placeholderSpeaker(n));
    given.set(tok.id, placeholderSpeaker(n));
  }
  return given;
}

// A speaker no segment can carry, one per segment.
const standIn = (id) => `\u0000${id ?? 'new'}`;

/**
 * A segment as the overlap rule sees it once it is labelled: an unlabelled
 * one carries a speaker of its own, so it may overlap any segment, and only
 * two with the same speaker are kept apart. For the checks and clamps of a
 * Media action, never to store.
 */
export const asLabelled = (tok) =>
  speakerOf(tok) ? tok : { ...tok, metadata: { ...tok.metadata, speaker: standIn(tok.id) } };

/** Every segment of `tokens` as `asLabelled` has it. */
export const allAsLabelled = (tokens) => (tokens || []).map(asLabelled);
