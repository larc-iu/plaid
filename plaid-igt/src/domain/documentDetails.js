// The document details the app itself writes, in words, for History's view of
// what an entry changed: speech detection's proposals, the speaker on each
// channel, and the text direction. Every other key is a field of the project's
// or something the app does not know, and shows as it is stored.

import { t } from '@ui/lib/i18n.js';
import { AUTO, LTR, readTextDirection } from '@ui/domain/textDirection.js';
import { BUILTIN_DETECT_SPEECH_SILERO } from './serviceDefaults.js';
import { CHANNEL_SPEAKERS_KEY, readChannelSpeakers } from './media/channelSpeakers.js';
import { formatTime } from './media/formatTime.js';
import { besideSegments, proposalId, unpackRegions } from './media/keptProposals.js';
import { VAD_METADATA_KEY } from './media/speechDetectionKey.js';

/** A stored value as text: itself, a list joined, anything else as JSON. */
export const asText = (v) =>
  v == null ? '' : typeof v === 'string' ? v : Array.isArray(v) ? v.join(', ') : JSON.stringify(v);

// Speech detection's proposals: how many are proposed, by which method (the
// built-in as the method list names it), how many are discarded, and the
// speech in those proposed. One that meets a segment (`alignmentTokens`)
// counts as neither, as on the Media tab. Null when the value is not of the
// shape the app keeps.
const proposalsSaid = (kept, alignmentTokens) => {
  if (kept == null) return '';
  const { regions: times, dismissed, methodName } = kept;
  if (!Array.isArray(times) || times.length % 2 || !times.every(Number.isFinite)) return null;
  if (!Array.isArray(dismissed) || !['string', 'undefined'].includes(typeof methodName)) {
    return null;
  }
  const regions = besideSegments(unpackRegions(kept) ?? [], alignmentTokens);
  const gone = new Set(dismissed);
  const open = regions.filter((r) => !gone.has(proposalId(r)));
  const name =
    kept.method === `builtin:${BUILTIN_DETECT_SPEECH_SILERO}` ? t('Default') : methodName;
  const values = {
    n: open.length,
    discarded: regions.length - open.length,
    time: formatTime(open.reduce((sum, r) => sum + (r.timeEnd - r.timeBegin), 0)),
  };
  return name
    ? t(
        '{n, plural, one {# proposed segment} other {# proposed segments}} from “{name}”, {discarded, number} discarded, {time} of speech',
        { ...values, name },
      )
    : t(
        '{n, plural, one {# proposed segment} other {# proposed segments}}, {discarded, number} discarded, {time} of speech',
        values,
      );
};

const channelsSaid = (value) => {
  if (value == null) return '';
  const speakers = readChannelSpeakers({ [CHANNEL_SPEAKERS_KEY]: value });
  if (!speakers) return null;
  return speakers
    .map((speaker, i) =>
      speaker
        ? t('Channel {n}: {speaker}', { n: i + 1, speaker })
        : t('Channel {n}: no speaker', { n: i + 1 }),
    )
    .join(', ');
};

const directionSaid = (value) => {
  if (value == null) return t('Automatic');
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const set = readTextDirection({ plaid: value });
  if (set === AUTO) return value.textDirection === undefined ? t('Automatic') : null;
  return set === LTR ? t('Left to right') : t('Right to left');
};

const raw = (key, before, after) => {
  const [was, now] = [asText(before), asText(after)];
  return was === now ? [] : [{ label: key, before: was, after: now }];
};

// A row in words, or the stored value when either side cannot be said.
const inWords = (key, label, saidBefore, saidAfter, before, after) => {
  const [was, now] = [saidBefore(before), saidAfter(after)];
  if (was === null || now === null) return raw(key, before, after);
  // Proposals changed in a way their summary does not count (an edge moved
  // with another, a speaker): the one summary, and that they changed.
  const same = was === now && JSON.stringify(before) !== JSON.stringify(after);
  if (same) {
    return [
      { label, before: '', after: t('{summary}. Proposed segments edited.', { summary: now }) },
    ];
  }
  return was === now ? [] : [{ label, before: was, after: now }];
};

/**
 * What an entry changed under the metadata key `key`, from `before` to
 * `after` as stored: rows of `{label, before, after}`, none when they read
 * the same. `segments` are the document's segments as of each side,
 * `{before, after}`.
 */
export function detailChanges(key, before, after, segments = {}) {
  if (key === VAD_METADATA_KEY) {
    // The segments changing alone is no change to what is kept.
    if (JSON.stringify(before) === JSON.stringify(after)) return [];
    const said = (side) => (kept) => proposalsSaid(kept, segments[side] ?? []);
    return inWords(key, t('Speech detection'), said('before'), said('after'), before, after);
  }
  if (key === CHANNEL_SPEAKERS_KEY) {
    return inWords(key, t('Speakers per channel'), channelsSaid, channelsSaid, before, after);
  }
  if (key === 'plaid') {
    // The apps' shared settings under one key, of which the direction is the
    // one a person sets.
    const rest = ({ textDirection: _, ...others } = {}) =>
      Object.keys(others).length ? others : null;
    const [was, now] = [directionSaid(before), directionSaid(after)];
    if (was === null || now === null) return raw(key, before, after);
    return [
      ...(was === now ? [] : [{ label: t('Text direction'), before: was, after: now }]),
      ...raw(key, rest(before ?? undefined), rest(after ?? undefined)),
    ];
  }
  return raw(key, before, after);
}
