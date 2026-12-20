import { describe, it, expect } from 'vitest';
import { importStamp, stampedSource } from './stamps.js';

// H12-IO-3: a file whose name is decomposed (macOS writes `é` as `e` and a
// combining accent) was never found again. The server stores the stamp and
// the document's name composed, and the lookup used the name as given.

const NFD = 'Kafe\u0301 nin\u0303o.eaf';
const NFC = NFD.normalize('NFC');

// What the server stores: every string composed.
const stored = (metadata) =>
  Object.fromEntries(Object.entries(metadata).map(([k, v]) => [k, String(v).normalize('NFC')]));

describe('a source named in the other Unicode spelling', () => {
  it('is stamped composed, as the server stores it', () => {
    expect(importStamp({}, NFD, 'd1').importSource).toBe(`d1:${NFC}`);
    const made = stored(importStamp({}, NFD, 'd1'));
    expect(stampedSource({ id: 'd1', name: 'Kaf\u00e9 ni\u00f1o', metadata: made })).toBe(NFC);
  });
});
