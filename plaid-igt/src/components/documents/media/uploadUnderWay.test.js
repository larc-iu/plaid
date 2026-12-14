import { describe, it, expect } from 'vitest';
import { reloadHeld } from '@ui/lib/holdReload.js';
import { setUpload, uploadOf } from './uploadUnderWay.js';

// A media upload, or the conversion before it, holds the new-version dialog
// off from its first step to its end.

describe('an upload under way', () => {
  it('holds the new-version dialog off until it ends', () => {
    const doc = { asOf: null, document: { id: 'd1' } };
    const abort = new AbortController();
    setUpload(doc, { converting: true, name: 'a.wav', fraction: 0, abort, model: doc });
    expect(reloadHeld()).toBe(true);
    // Progress and the step from converting to sending are one hold.
    setUpload(doc, { name: 'a.mp3', loaded: 0, total: 10, abort, model: doc });
    setUpload(doc, { name: 'a.mp3', loaded: 5, total: 10, abort, model: doc });
    expect(reloadHeld()).toBe(true);
    setUpload(doc, null);
    expect(uploadOf(doc)).toBe(null);
    expect(reloadHeld()).toBe(false);
    setUpload(doc, null);
    expect(reloadHeld()).toBe(false);
  });
});
