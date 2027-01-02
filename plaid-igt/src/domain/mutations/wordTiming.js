// Mutation mixin: the times of words, as the Align view sets them. See
// IgtDocument.js for the `this` API. Each call is one write in one batch,
// shown before the server answers. A time a person sets carries the writer's
// stamp inside `timing` (wordTimes.js), never on the word.

import { mergeMetadata } from '@larc-iu/plaid-client';
import { settledId } from '@ui/domain/pendingIds.js';
import { layoutWords } from '../alignRow.js';
import {
  clearedTime,
  confirmedTiming,
  placedTiming,
  readTiming,
  sendWordTimes,
  showWordTimes,
  timingPatch,
} from '../wordTimes.js';
import { t, msg } from '@ui/lib/i18n.js';

const PROBLEMS = {
  reversed: msg('The time ends before it begins.'),
  outside: msg('The time is outside the segment.'),
  overlap: msg('The time overlaps another word.'),
};

/** Why a word's time may not stand (`timingProblem`), as the screen says it. */
export const wordTimeProblem = (problem) => (problem ? t(PROBLEMS[problem]) : null);

// Whether the words of `entry` that `changes` names read the same in
// `segments` and would each have a time that stands there, or none.
const timesStand = (segments, entry, changes) => {
  const byId = new Map([...changes].map(([id, patch]) => [settledId(id), patch]));
  const now = segments.find((s) => settledId(s.id) === settledId(entry.id));
  const texts = new Map(entry.words.map((w) => [settledId(w.id), w.text]));
  const words = (now?.words ?? []).map((word) => {
    const patch = byId.get(settledId(word.id));
    return patch ? { ...word, metadata: mergeMetadata(word.metadata, patch) } : word;
  });
  const blocks = layoutWords(words, now?.segment).filter(({ id }) => byId.has(settledId(id)));
  return (
    blocks.length === byId.size &&
    blocks.every(
      ({ id, text, timing, state }) =>
        text === texts.get(settledId(id)) && (!timing || state === 'firm'),
    )
  );
};

export const wordTimingMutations = {
  // The segment `segmentId` with its words (alignRow.js), or null, refused.
  _alignSegment(segmentId) {
    const found = this.alignSegments.find((s) => s.id === segmentId);
    if (!found) this.refuse(t('Segment not found'));
    return found ?? null;
  },

  // `entry` is the segment the `changes` were worked out on. Going on a newer
  // version than that (somebody moved the segment's edge meanwhile, say), they
  // are refused unless each word reads the same and its new time still stands.
  _writeWordTimes(entry, changes, { review = false } = {}) {
    if (!changes.size) return true;
    const label = msg('Failed to update word times');
    if (!this._canWrite(label)) return false;
    const sameRecording = this._sameRecording(this._raw?.mediaUrl ?? null, 'Word times');
    const recheck = (fresh) => {
      const held = sameRecording(fresh);
      return held === true ? timesStand(fresh.alignSegments, entry, changes) : held;
    };
    this._applyRawPatch((next, infoNext) => showWordTimes(infoNext, changes));
    return this._queueWrite(
      label,
      () => this._client.batched(async (b) => sendWordTimes(b, changes)),
      undefined,
      { recheck, ...(review ? { kind: 'review' } : {}) },
    );
  },

  /**
   * Give words of segment `segmentId` the times a person set: `places` is
   * `[{ id, begin, end }]`. The times a word has already are accepted as they
   * are, which makes an out-of-date one current. Refused, with the reason,
   * when one would leave the segment or meet a word whose time stands.
   */
  async placeWordTimes(segmentId, places) {
    const entry = this._alignSegment(segmentId);
    if (!entry) return false;
    const changes = new Map();
    const words = entry.words.map((word) => {
      const place = places.find(({ id }) => id === word.id);
      if (!place) return word;
      const { begin, end } = place;
      const timing = placedTiming(
        readTiming(word.metadata),
        { begin, end, text: word.text },
        this.writer,
      );
      const patch = timingPatch(word.metadata, timing);
      changes.set(word.id, patch);
      return { ...word, metadata: { ...word.metadata, ...patch } };
    });
    if (changes.size !== places.length) {
      this.refuse(t('Word not found'));
      return false;
    }
    const wrong = layoutWords(words, entry.segment).find(
      ({ id, state }) => changes.has(id) && state !== 'firm',
    );
    if (wrong) {
      this.refuse(wordTimeProblem(wrong.problem));
      return false;
    }
    return this._writeWordTimes(entry, changes);
  },

  /** Take the time of word `wordId` of segment `segmentId` away. */
  async clearWordTime(segmentId, wordId) {
    const entry = this._alignSegment(segmentId);
    if (!entry) return false;
    const word = entry.words.find(({ id }) => id === wordId);
    const patch = word && clearedTime(word.metadata);
    return this._writeWordTimes(entry, new Map(patch ? [[wordId, patch]] : []));
  },

  /**
   * Mark segment `segmentId` as checked: the writer's confirm on the time of
   * every word that has something to confirm. Refused while a word has no time
   * that stands, since the segment would not be checked then.
   */
  async confirmWordTimes(segmentId) {
    const entry = this._alignSegment(segmentId);
    if (!entry) return false;
    const blocks = layoutWords(entry.words, entry.segment);
    const loose = blocks.filter(({ state }) => state !== 'firm').length;
    if (loose) {
      this.refuse(
        t('{n, plural, one {# word has} other {# words have}} no time that stands.', { n: loose }),
      );
      return false;
    }
    const changes = new Map();
    entry.words.forEach((word, i) => {
      const patch = timingPatch(word.metadata, confirmedTiming(blocks[i].timing, this.writer));
      if (Object.keys(patch).length) changes.set(word.id, patch);
    });
    return this._writeWordTimes(entry, changes, { review: true });
  },
};
