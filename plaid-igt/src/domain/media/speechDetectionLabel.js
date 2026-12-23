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
  clearSpeaker: 'Clear speaker of proposed segments', // i18n-ignore: an audit label
};

/**
 * `actions` are what was done, in order: 'detect', 'clear', 'dismiss' (one
 * per proposal discarded), 'options' (the detector's, which the proposals are
 * worked out from) or one of EDITS. One write can hold several. A run or a
 * discard of everything replaces whatever was done before it, and a run whose
 * proposals were edited before the write says both. One kind of edit names
 * itself, and several kinds are an edit. `payload` is what is written, or
 * null, and `shown` how many proposals the Media tab shows of it, without the
 * discarded ones and those a segment covers.
 */
export function speechDetectionLabel(actions, payload, shown) {
  if (!payload && actions.at(-1) === 'clear') return 'Discard proposed segments'; // i18n-ignore: an audit label
  const run = actions.lastIndexOf('detect');
  const since = new Set(actions.slice(run + 1));
  if (run >= 0) {
    // The options a run was worked out with are the run's.
    since.delete('options');
    if (since.size) return `Detect speech and edit proposals (${proposed(shown)})`; // i18n-ignore: an audit label
    return payload ? `Detect speech (${proposed(shown)})` : 'Detect speech (no speech found)'; // i18n-ignore: an audit label
  }
  if (since.size > 1) return 'Edit proposed segments'; // i18n-ignore: an audit label
  const [kind] = since;
  if (kind === 'dismiss') {
    const n = actions.length;
    return `Discard ${n === 1 ? 'proposed segment' : proposed(n)}`; // i18n-ignore: an audit label
  }
  return EDITS[kind] ?? `Change speech detection options (${proposed(shown)})`; // i18n-ignore: an audit label
}
