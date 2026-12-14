// The length of a recording's sound, as decoded, against the length the
// browser's player gives it.
//
// The two agree for every file a browser plays as it should. They differ for
// a file cut off after its header (the player counts the header's length and
// stops where the sound does), for an MP3 whose frames vary in size with no
// header naming its length (the player estimates its length from the first
// frames, and a seek lands by that estimate, not where the sound is), and for
// an ADTS .aac, whose length is estimated too but whose seeks land right. No
// such file is refused: the Media tab says so under the player, to whoever
// can replace the recording. A video's length is its picture's, which its
// sound may be shorter than, so nothing is said of a video.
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
