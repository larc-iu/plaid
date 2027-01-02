// The times of words as the ELAN and TextGrid exports write them. Both take
// only times a reader may use (usableTimings in domain/wordTimes.js), and only
// where the file holds them: inside the time the file gives the word's
// sentence, and over no other word of the same tier. The rest are left out and
// counted. Pure.

import { isCurrentTiming, readTiming, usableTimings, wordsBySegment } from '../domain/wordTimes.js';
import { hasValidTimes } from '../domain/alignmentTimes.js';
import { DEFAULT_IGNORED_TOKENS } from '../domain/igtConfig.js';
import { nextWordOf } from '../domain/textGridWordTimes.js';
import { tokenizeText } from '../utils/tokenizationUtils.js';
import { cpLength } from '../../client/codepoint.js';
import { message } from '../../messages.js';

/**
 * The times of a document's words, `{times, stored, outOfDate}`: `times` the usable
 * ones by word id, `stored` how many words have one at all, `outOfDate` how
 * many of those were set on another text than the word's.
 */
export function wordTimesOf(igtDoc) {
  const words = (igtDoc.sortedSentences || []).flatMap((s) => s.tokens || []);
  const times = new Map();
  const stored = words.filter((w) => readTiming(w.metadata));
  if (!stored.length) return { times, stored: 0, outOfDate: 0 };
  for (const { segment, words: covered } of wordsBySegment(words, igtDoc.alignmentTokens || [])) {
    const rows = covered.map((w) => ({ text: w.content, timing: readTiming(w.metadata) }));
    const usable = usableTimings(rows, segment && hasValidTimes(segment) ? segment.metadata : null);
    usable.forEach((timing, i) => timing && times.set(covered[i].id, timing));
  }
  const outOfDate = stored.filter((w) => !isCurrentTiming(readTiming(w.metadata), w.content));
  return { times, stored: stored.length, outOfDate: outOfDate.length };
}

/**
 * Which words of one tier can have their times written there, by word id:
 * `{begin, end}` in the whole numbers the file counts in (`whole`, a function
 * of seconds). `sentences` are the tier's, `{tokens, span}`, `span` the time
 * the file gives each in those numbers, null for none. In the order of their
 * times, one that overlaps the one before it is not written.
 */
export function placedWordTimes(sentences, times, whole) {
  const rows = [];
  for (const { tokens, span } of sentences) {
    for (const { id } of (span && tokens) || []) {
      const timing = times.get(id);
      if (!timing) continue;
      const begin = whole(timing.begin);
      const end = whole(timing.end);
      if (begin < end && begin >= span.begin && end <= span.end) rows.push({ id, begin, end });
    }
  }
  const placed = new Map();
  let reached = -Infinity;
  for (const { id, begin, end } of rows.sort((a, b) => a.begin - b.begin)) {
    if (begin < reached) continue;
    reached = end;
    placed.set(id, { begin, end });
  }
  return placed;
}

/**
 * The words of `sentence` whose times (`written`, as placedWordTimes gives
 * them) a TextGrid cannot hold, by id: read back, such a time would go to
 * another word of the same text (domain/textGridWordTimes.js). A TextGrid
 * states no words, so the import makes them of the sentence's `text`, by the
 * target's own rule of ignored tokens. Both the words as they are and the
 * words the default rule makes are asked.
 */
export function misreadWordTimes(sentence, text, written) {
  const words = (sentence.tokens || []).filter((w) => written.has(w.id));
  if (!words.length) return [];
  const own = sentence.tokens.map((w) => ({ text: w.content, begin: w.begin }));
  const made = tokenizeText(text, DEFAULT_IGNORED_TOKENS, [{ start: 0, end: cpLength(text) }]);
  const readings = [own, made.map((w) => ({ text: w.text, begin: sentence.begin + w.begin }))].map(
    (list) => ({ texts: list.map((w) => w.text), list, passed: 0 }),
  );
  const misread = [];
  words.sort((a, b) => written.get(a.id).begin - written.get(b.id).begin);
  for (const word of words) {
    const at = readings.map((r) => nextWordOf(r.texts, r.passed, word.content));
    if (readings.some((r, i) => at[i] >= 0 && r.list[at[i]].begin !== word.begin)) {
      misread.push(word.id);
      continue;
    }
    readings.forEach((r, i) => {
      if (at[i] >= 0) r.passed = at[i] + 1;
    });
  }
  return misread;
}

/**
 * Say what was left out of a file that holds `written` of the times
 * (wordTimesOf).
 */
export function warnWordTimes({ stored, outOfDate }, written, onWarning) {
  if (!onWarning) return;
  if (outOfDate) {
    onWarning(
      message(
        '{n, plural, one {# word time was set on another spelling of its word and was left out.} other {# word times were set on another spelling of their words and were left out.}}',
        { n: outOfDate },
      ),
    );
  }
  const unplaced = stored - outOfDate - written;
  if (unplaced) {
    onWarning(
      message(
        "{n, plural, one {# word time outside its sentence's time or overlapping another word's was left out.} other {# word times outside their sentence's time or overlapping another word's were left out.}}",
        { n: unplaced },
      ),
    );
  }
}
