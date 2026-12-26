import { perDocument } from '../perDocument.js';

// The sentence each document was last worked on in, so Analyze opens there
// again, however the person comes back to it. Per browser, as the Media tab
// keeps its place. `index` is where the sentence stood, for when it is gone.
const sentences = perDocument(
  'plaid_igt_last_sentence',
  (kept) => typeof kept?.sentenceId === 'string' && Number.isInteger(kept.index) && kept.index >= 0,
);

/** The sentence last worked on in `documentId`, or null. */
export const readLastSentence = (documentId) => sentences.read(documentId);

/** Keep `{sentenceId, index}` as where `documentId` was last worked on. */
export const writeLastSentence = (documentId, { sentenceId, index }) =>
  sentences.write(documentId, { sentenceId, index });
