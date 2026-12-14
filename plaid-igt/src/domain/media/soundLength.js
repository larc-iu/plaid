// The length of a recording's sound, as decoded, against the length the
// browser's player gives it.
//
// The two agree for every file a browser plays as it should. They differ for
// a file cut off after its header (the player counts the header's length and
// stops where the sound does) and for an MP3 whose frames vary in size with
// no header naming its length (the player estimates its length from the first
// frames, and a seek lands by that estimate, not where the sound is). Neither
// can be played with times that mean what they say: the upload refuses such a
// file, and the Media tab says so of one stored before it did.
//
// The decoded length is the sound itself, so it is what the waveform is drawn
// from. The player's is the clock everything else runs on: playback, the time
// shown, seeking and every segment's times.

/** Seconds the two lengths may differ by: an encoder's padding is far less. */
export const SOUND_LENGTH_TOLERANCE = 0.5;

/** Whether `playerSeconds` and `soundSeconds` are both known and differ by more than the tolerance. */
export const lengthsDisagree = (playerSeconds, soundSeconds) =>
  Number.isFinite(playerSeconds) &&
  playerSeconds > 0 &&
  Number.isFinite(soundSeconds) &&
  Math.abs(playerSeconds - soundSeconds) > SOUND_LENGTH_TOLERANCE;

/**
 * The seconds of sound in `blob`, decoded at 16 kHz as the waveform's decode
 * is (an hour of it is 230 MB, about a second's work), or null when this
 * browser cannot decode it.
 */
export async function decodedSeconds(blob) {
  const Ctx =
    typeof window !== 'undefined' &&
    (window.OfflineAudioContext || window.webkitOfflineAudioContext);
  if (!Ctx) return null;
  try {
    const decoded = await new Ctx(1, 1, 16000).decodeAudioData(await blob.arrayBuffer());
    return decoded.length / decoded.sampleRate;
  } catch {
    return null;
  }
}
