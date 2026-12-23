import { needsReview } from '@larc-iu/plaid-client';
import { resolveColor, baseRel } from '../../../utils/udVocab.js';
import { provMark, PROV_MARK_COLORS } from '../../../utils/provenanceUi.js';

// The rules that go with a deprel label, apart from the drawing of one
// (ArcLabel.jsx, which is where the note on why the two live together is).
// Here rather than beside the component because a file that exports a React
// component may export nothing else.

// The highlight on the label being worked on, and on the arc under it: the
// primary, as selection is everywhere in the chrome. A CSS colour, so callers
// set it through `style`, where every browser resolves the variable.
export const ACTIVE_COLOR = 'hsl(var(--primary))';

/**
 * What colour an arc and its label are drawn in: the primary while it is the one
 * being worked on, else the hue of its provenance mark, else the DEPREL's own
 * configured colour. The mark is paired with a dashed stroke by the callers,
 * so the state never rests on colour alone (a configured DEPREL colour could
 * itself be purple).
 */
export const arcColor = (relation, active, deprelColors) => {
  if (active) return ACTIVE_COLOR;
  const mark = provMark(relation?.metadata);
  if (mark) return PROV_MARK_COLORS[mark];
  return resolveColor(baseRel(relation?.value || 'dep'), deprelColors);
};

/** An edited label, with the whitespace taken off. Empty means "write nothing". */
export const trimLabel = (v) => (v || '').trim();

/** Whether `t` is a different label from the one the relation wears. */
export const labelChanged = (relation, t) => t !== (relation?.value || 'dep');

/**
 * Whether leaving the editor writes anything: only what the human typed or
 * picked (`typed`), and of that a changed label, or the same one over material
 * still awaiting review, since re-entering a machine's own label confirms it
 * (provenance write contract). An editor opened and left writes nothing, also
 * when the label it opened on was changed by someone else meanwhile.
 */
export const commitsLabel = (relation, t, typed) =>
  Boolean(typed) && (labelChanged(relation, t) || needsReview(relation?.metadata));

/**
 * The next label along in reading order, wrapping at either end: what Tab and
 * the arrows move to.
 */
export const stepThrough = (ordered, id, delta) => {
  if (ordered.length === 0) return null;
  const i = ordered.findIndex((r) => r.id === id);
  if (i < 0) return null;
  return ordered[(i + delta + ordered.length) % ordered.length];
};

/**
 * Where the focus goes when a label's relation is deleted: the next one along,
 * or the one before it at the end of the row. Not a wrap — the row is one
 * shorter now — and it matters that it is somewhere, because focus on the page
 * body leaves every key here dead until the annotator clicks.
 */
export const afterDeleting = (ordered, id) => {
  const i = ordered.findIndex((r) => r.id === id);
  if (i < 0) return null;
  return ordered[i + 1] || ordered[i - 1] || null;
};
