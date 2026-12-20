import { describe, it, expect } from 'vitest';
import { importStamp, priorImportsIn } from './stamps.js';

// H12-IO-3: a file whose name is decomposed (macOS writes `é` as `e` and a
// combining accent) was never found again. The server stores the stamp and
// the document's name composed, and the lookup used the name as given.

const NFD = 'Kafe\u0301 nin\u0303o.eaf';
const NFC = NFD.normalize('NFC');

// What the server stores: every string composed.
const stored = (metadata) =>
  Object.fromEntries(Object.entries(metadata).map(([k, v]) => [k, String(v).normalize('NFC')]));

describe('a source named in the other Unicode spelling', () => {
  it('is stamped composed and found by either spelling', () => {
    expect(importStamp({}, NFD, 'd1').importSource).toBe(`d1:${NFC}`);
    const made = stored(importStamp({}, NFD, 'd1'));
    const prior = priorImportsIn([{ id: 'd1', name: 'Kaf\u00e9 ni\u00f1o', metadata: made }]);
    expect(prior.find(NFD)?.id).toBe('d1');
    expect(prior.find(NFC)?.id).toBe('d1');
  });
});
