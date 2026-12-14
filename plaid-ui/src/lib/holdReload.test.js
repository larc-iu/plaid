import { describe, it, expect } from 'vitest';
import { holdReload, reloadHeld } from './holdReload.js';
import { createRunSlot } from '../domain/runSlot.js';

// The holds the new-version dialog waits for, beside writes on their way.

describe('holdReload', () => {
  it('holds until every hold is let go, and a release counts once', () => {
    expect(reloadHeld()).toBe(false);
    const a = holdReload();
    const b = holdReload();
    expect(reloadHeld()).toBe(true);
    a();
    a();
    expect(reloadHeld()).toBe(true);
    b();
    expect(reloadHeld()).toBe(false);
  });

  it('is held while a run is on the banner (speech detection)', () => {
    const slot = createRunSlot();
    const run = slot.show('Detect speech');
    expect(reloadHeld()).toBe(true);
    // A second run is refused and holds nothing more.
    expect(slot.show('Detect speech')).toBe(null);
    run.end();
    run.end();
    expect(reloadHeld()).toBe(false);
  });
});
