import { useStickyState } from '@ui/hooks/useStickyState.js';
import { appPrefix } from '@ui/lib/uiConfig.js';

// Ignore case on the speech-to-text scores: a choice of the reader's, kept
// in this browser and off until ticked. It changes only what the Models tab
// shows. The model, its training and which model is in use stay as they are.

const isBoolean = (v) => typeof v === 'boolean';

/** `[on, setOn]`, the remembered choice, false by default. */
export const useIgnoreCase = () =>
  useStickyState(`${appPrefix()}_models_ignore_case`, false, isBoolean);

/**
 * Whether an entry (a model block, a history entry's raw, a report page)
 * carries the scores with case ignored. Trainings scored before they were
 * recorded do not.
 */
export const hasCaseScores = (entry) => Array.isArray(entry?.scoresIgnoringCase);

/**
 * `entry` with its scores with case ignored in place of its scores, or with
 * none where it has none of those. Nothing for no entry.
 */
export const withCaseScores = (entry) =>
  entry ? { ...entry, scores: entry.scoresIgnoringCase ?? [] } : entry;
