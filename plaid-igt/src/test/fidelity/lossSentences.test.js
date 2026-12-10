// Each loss sentence pinned to its feature, rendered at a count of three
// (lost, kept two of three, and kept some of three): a sentence moved to
// another feature, or a feature's noun changed, fails here and shows in
// review as a change to lossSentences.json.

import { expect, it } from 'vitest';
import pinned from './lossSentences.json';
import { FEATURE_COPY, lostSentence, partlySentence } from '../../fidelity/lossCopy.js';
import { english } from '../../../../plaid-convert/test/english.js';

it('every feature says what it says', () => {
  const now = Object.fromEntries(
    Object.keys(FEATURE_COPY).map((id) => [
      id,
      [
        lostSentence({ id, count: 3 }),
        partlySentence({ id, count: 3, kept: 2 }),
        partlySentence({ id, count: 3 }),
      ],
    ]),
  );
  expect(english(now)).toEqual(pinned);
});
