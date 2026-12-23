// The document details the app itself writes, in words, for History's view of
// what an entry changed: speech detection's proposals, the speaker on each
// channel, and the text direction. Every other key is a field of the project's
// or something the app does not know, and shows as it is stored.

import { t } from '@ui/lib/i18n.js';
import { AUTO, LTR, readTextDirection } from '@ui/domain/textDirection.js';
import { BUILTIN_DETECT_SPEECH_SILERO } from './serviceDefaults.js';
import { CHANNEL_SPEAKERS_KEY, readChannelSpeakers } from './media/channelSpeakers.js';
import { formatTime } from './media/formatTime.js';
import { proposalId, unpackRegions } from './media/keptProposals.js';
import { VAD_METADATA_KEY } from './media/speechDetectionKey.js';

/** A stored value as text: itself, a list joined, anything else as JSON. */
export const asText = (v) =>
  v == null ? '' : typeof v === 'string' ? v : Array.isArray(v) ? v.join(', ') : JSON.stringify(v);

// Speech detection's proposals: how many are proposed, by which method (the
// built-in as the method list names it), how many are discarded, and the
// speech in those proposed. Null when the value is not of the shape the app keeps.
const proposalsSaid = (kept) => {
  if (kept == null) return '';
  if (!Array.isArray(kept.regions) || !kept.regions.every(Number.isFinite)) return null;
  const regions = unpackRegions(kept) ?? [];
  const gone = new Set(Array.isArray(kept.dismissed) ? kept.dismissed : []);
  const open = regions.filter((r) => !gone.has(proposalId(r)));
  const name =
    kept.method === `builtin:${BUILTIN_DETECT_SPEECH_SILERO}` ? t('Default') : kept.methodName;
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
  const set = readTextDirection({ plaid: value });
  if (set === AUTO) return t('Automatic');
  return set === LTR ? t('Left to right') : t('Right to left');
};

const raw = (key, before, after) => {
  const [was, now] = [asText(before), asText(after)];
  return was === now ? [] : [{ label: key, before: was, after: now }];
};

// A row in words, or the stored value when either side cannot be said.
const inWords = (key, label, said, before, after) => {
  const [was, now] = [said(before), said(after)];
  if (was === null || now === null) return raw(key, before, after);
  // Proposals changed in a way their summary does not count (an edge moved
  // with another, a speaker): the one summary, and that they changed.
  const same = was === now && JSON.stringify(before) !== JSON.stringify(after);
  if (same) {
    return [
      { label, before: '', after: t('{summary}. Times or speakers changed.', { summary: now }) },
    ];
  }
  return was === now ? [] : [{ label, before: was, after: now }];
};

/**
 * What an entry changed under the metadata key `key`, from `before` to
 * `after` as stored: rows of `{label, before, after}`, none when they read
 * the same.
 */
export function detailChanges(key, before, after) {
  if (key === VAD_METADATA_KEY) {
    return inWords(key, t('Speech detection'), proposalsSaid, before, after);
  }
  if (key === CHANNEL_SPEAKERS_KEY) {
    return inWords(key, t('Speakers per channel'), channelsSaid, before, after);
  }
  if (key === 'plaid') {
    // The apps' shared settings under one key, of which the direction is the
    // one a person sets.
    const rest = ({ textDirection: _, ...others } = {}) =>
      Object.keys(others).length ? others : null;
    const [was, now] = [directionSaid(before), directionSaid(after)];
    return [
      ...(was === now ? [] : [{ label: t('Text direction'), before: was, after: now }]),
      ...raw(key, rest(before ?? undefined), rest(after ?? undefined)),
    ];
  }
  return raw(key, before, after);
}
