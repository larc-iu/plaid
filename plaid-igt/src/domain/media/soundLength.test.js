import { describe, it, expect } from 'vitest';
import { SOUND_LENGTH_TOLERANCE, lengthsDisagree } from './soundLength.js';

// The cases MEDIAHUNT measured in Chrome: an MP3 cut off after a header naming
// 12 s (3.684 s of sound), a VBR MP3 with no header naming its length (17.761
// s by the player, 12.042 s of sound), and files that play as they should
// (a CBR MP3 with no such header, an Ogg, a WebM, each a few ms apart).
describe('lengthsDisagree', () => {
  it('holds a cut-off file and an estimated length against the sound', () => {
    expect(lengthsDisagree(12, 3.684)).toBe(true);
    expect(lengthsDisagree(17.76125, 12.042)).toBe(true);
  });

  it('lets an encoder’s padding through', () => {
    expect(lengthsDisagree(12.042375, 12.042)).toBe(false);
    expect(lengthsDisagree(12.0065, 12)).toBe(false);
    expect(lengthsDisagree(0.782133, 0.7)).toBe(false);
    expect(lengthsDisagree(12 + SOUND_LENGTH_TOLERANCE, 12)).toBe(false);
  });

  it('says nothing when either length is unknown', () => {
    expect(lengthsDisagree(Infinity, 3)).toBe(false);
    expect(lengthsDisagree(NaN, 3)).toBe(false);
    expect(lengthsDisagree(0, 3)).toBe(false);
    expect(lengthsDisagree(12, null)).toBe(false);
  });
});
