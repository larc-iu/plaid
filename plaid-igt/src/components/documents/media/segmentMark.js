import { PROV_STATES, provOrigin } from '@larc-iu/plaid-client';
import {
  ACCEPTS_SEGMENT,
  provConfidence,
  provDisplay,
  provTitle,
} from '../analyze/island/editor/shared.js';

// The mark on a segment's words, in the Analyze grid's language: a machine's
// unchecked segment is violet italic with a dashed underline, heavier when the
// producer's confidence is under the project's threshold, and a contributor's
// is the same shape in amber (plaid-ui's plaid-prov--* classes). The tooltip
// is the grid's for a marked value, naming Enter, which accepts the segment.
//
// A checked segment is drawn plain. The grid keeps a quiet mark on a
// confirmed cell, but nearly every machine segment ends up checked once its
// row is touched, and a mark on nearly everything marks nothing (the rule the
// link chips follow).
//
// Null for a person's segment and a checked one. `threshold` is the project's
// (DocumentModel.confidenceThreshold), `contributor` whether the person
// looking is one (IgtDocument.isContributor), `readOnly` that they cannot
// write here, so the tooltip names no key.
export function segmentMark(metadata, text, { threshold, contributor, readOnly = false }) {
  const state = provDisplay(metadata);
  if (state !== PROV_STATES.MACHINE && state !== PROV_STATES.CONTRIBUTED) return null;
  const { doubtful, note } = provConfidence(metadata, threshold);
  return {
    className:
      state === PROV_STATES.MACHINE
        ? doubtful
          ? 'plaid-prov--machine plaid-prov--doubtful'
          : 'plaid-prov--machine'
        : 'plaid-prov--contributed',
    title: provTitle(
      text,
      state,
      provOrigin(metadata),
      contributor,
      note,
      readOnly,
      ACCEPTS_SEGMENT,
    ),
  };
}
