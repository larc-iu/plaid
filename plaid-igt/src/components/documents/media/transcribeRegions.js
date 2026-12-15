import { takesSegments } from './speechSteps.js';

// Transcription inside the proposed segments. A transcription service that
// needs or accepts segments is sent the speech-detection proposals on screen,
// and writes each one's text there, at the proposal's own times. One fixed
// rule says which proposals a request carries: a run over the whole recording
// takes every proposal, a run over one channel takes that channel's. A run
// with none transcribes its whole audio, as before. A service that declares
// neither is sent nothing.

/**
 * The proposals of one run as a request hands them on:
 * `[{timeBegin, timeEnd, speaker?}]`.
 * @param {Array} proposals  the proposals on screen (useVadProposals)
 * @param {{channel: number}|null} run  the channel, or null for the recording
 */
export function regionsOf(proposals, run) {
  return (proposals || [])
    .filter((p) => run == null || p.channel === run.channel)
    .map((p) => ({
      timeBegin: p.timeBegin,
      timeEnd: p.timeEnd,
      ...(p.speaker ? { speaker: p.speaker } : {}),
    }));
}

/**
 * The regions one run of `service` is sent.
 * @param {object|null} service  the chosen transcription service
 * @param {Array} proposals  the proposals on screen (useVadProposals)
 * @param {{channel: number}|null} run  the channel, or null for the recording
 */
export function regionsFor(service, proposals, run) {
  return takesSegments(service) ? regionsOf(proposals, run) : [];
}

/**
 * How many proposals a run over `channels` (useChosenChannels' `chosen`, null
 * for the whole recording) fills, for the dialog to say.
 */
export function regionCount(service, proposals, channels) {
  const runs = channels?.length ? channels : [null];
  return runs.reduce((n, run) => n + regionsFor(service, proposals, run).length, 0);
}
