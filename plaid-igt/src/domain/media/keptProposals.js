// Speech detection's proposals as the document keeps them (`speechDetection`,
// speechDetectionKey.js), read back: for the Media tab, which shows them
// (useVadProposals.js), and for History, which says them (documentDetails.js).
// No React here.

/** A proposal's id, from its channel and its times to the millisecond. */
export const proposalId = (r) =>
  `vad-${Number.isInteger(r.channel) ? `${r.channel}-` : ''}${r.timeBegin.toFixed(3)}-${r.timeEnd.toFixed(3)}`;

/** The regions kept, `[{ timeBegin, timeEnd, speaker?, channel? }]`, or null when there are none. */
export const unpackRegions = (kept) => {
  const times = Array.isArray(kept?.regions) ? kept.regions : [];
  const out = [];
  for (let i = 0; i + 1 < times.length; i += 2) {
    const speaker = kept.speakers?.[i / 2] ?? undefined;
    const channel = kept.channels?.[i / 2];
    out.push({
      timeBegin: times[i],
      timeEnd: times[i + 1],
      ...(speaker ? { speaker } : {}),
      ...(Number.isInteger(channel) ? { channel } : {}),
    });
  }
  return out.length ? out : null;
};
