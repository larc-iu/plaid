// The audit log's name for a write of the document's speech detection
// (`speechDetection`), from what was done since the write before it
// (useVadProposals.js), in the Media tab's words. English, as every audit
// label is.

const proposed = (n) => `${n} proposed segment${n === 1 ? '' : 's'}`; // i18n-ignore: an audit label

// What a hand edit of the proposals (`reshape`) is called.
const EDITS = {
  split: 'Split proposed segment', // i18n-ignore: an audit label
  merge: 'Merge proposed segments', // i18n-ignore: an audit label
  mergeIntoSegment: 'Merge proposed segment into segment', // i18n-ignore: an audit label
  retime: 'Change times of proposed segment', // i18n-ignore: an audit label
  add: 'Add proposed segment', // i18n-ignore: an audit label
  speaker: 'Set speaker of proposed segments', // i18n-ignore: an audit label
};

/**
 * `actions` are what was done, in order: 'detect', 'clear', 'dismiss' (one
 * per proposal discarded) or one of EDITS. One write can hold several: a run
 * or a discard of everything names it whatever was done to the proposals
 * after, one kind of edit names itself, and several kinds are an edit. With
 * none, the options the proposals are worked out from were changed.
 * `payload` is what is written, or null.
 */
export function speechDetectionLabel(actions, payload) {
  const count = (payload?.regions?.length ?? 0) / 2;
  const whole = actions.findLast((a) => a === 'detect' || a === 'clear');
  if (whole === 'detect') {
    return count ? `Detect speech (${proposed(count)})` : 'Detect speech (no speech found)'; // i18n-ignore: an audit label
  }
  if (whole === 'clear' && !payload) return 'Discard proposed segments'; // i18n-ignore: an audit label
  const kinds = new Set(actions);
  if (kinds.size > 1) return 'Edit proposed segments'; // i18n-ignore: an audit label
  const [kind] = kinds;
  if (kind === 'dismiss') {
    const n = actions.length;
    return `Discard ${n === 1 ? 'proposed segment' : proposed(n)}`; // i18n-ignore: an audit label
  }
  return EDITS[kind] ?? `Change speech detection options (${proposed(count)})`; // i18n-ignore: an audit label
}
