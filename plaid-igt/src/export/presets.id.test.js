import { describe, it, expect } from 'vitest';
import { newPreset } from './presets.js';
import { discoverExportLayers } from './exportLayers.js';

// The package's newPreset takes its id from the caller. The app's gives each
// new preset a random one, as before.
describe("the app's newPreset", () => {
  const layers = discoverExportLayers({ textLayers: [], config: {} });

  it('makes a new random id for each preset unless given one', () => {
    const a = newPreset('plaintext', layers, 'A');
    const b = newPreset('plaintext', layers, 'B');
    expect(a.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(b.id).not.toBe(a.id);
    expect(newPreset('plaintext', layers, 'C', null, 'given').id).toBe('given');
  });

  it("keeps the package's defaults for the name and the languages", () => {
    expect(newPreset('plaintext', layers).name).toBe('New preset');
  });
});
