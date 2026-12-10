// Read one Praat TextGrid into the IR readEaf produces, so a TextGrid goes
// through the ELAN import as it stands: the same tier review, the same roles,
// the same build. Pure: text in, structures out.
//
// THE FILE. Praat's text formats, long ("item [1]:", "xmin = 0") and short
// (the values alone), hold the same values in the same order, and Praat reads
// both by skipping everything but the values: numbers, quoted strings (a quote
// inside doubled) and the <exists> flag. So does this, and the labels and the
// "[1]" counters between them are never read. An old short file, whose type
// reads "ooTextFile short", is read the same way. The binary format is refused.
//
// THE TIER TREE. A TextGrid's tiers are flat lists of intervals, and the tree
// ELAN gives them is read off their times, by two fixed rules, against the
// tiers BEFORE each one, of the same speaker, that keep times of their own (a
// top tier or one under another by the second rule):
//
//   - Every interval with text has an interval with text of the same start and
//     end on such a tier: it hangs under the first, one value per interval
//     (Symbolic_Association). A translation tier under a transcription tier is
//     the usual case.
//   - Every interval with text lies inside one with text on such a tier: it
//     hangs under the last, the nearest before it, keeping its own times
//     (Included_In). Words under utterances and phones under words, as a
//     forced aligner writes them.
//   - Otherwise the tier is a top tier.
//
// "Before" is the order of the file, except that the review can put tiers
// first (preferTiers): a tier picked for the sentences is read as though it
// were the file's first tier, so a translation or a word tier listed before
// its transcription hangs under it once the transcription is picked.
//
// An interval with no text is the gap between annotations and is not read.
// A point tier (TextTier) has nothing ELAN can hold, so it comes in as a tier
// with no annotations, which the review lists and gives no role.
//
// SPEAKERS. A tier named "name@Speaker" (the .eaf convention, and how the
// TextGrid export names a speaker's tiers) has that speaker as participant.

import { EafError, baseTierName } from './readEaf.js';
import { decodeText } from '../../../ui/lib/textFile.js';
import { message, msg } from '../../../messages.js';

const TYPE_TOP = 'TextGrid';
const TYPE_SAME = 'TextGrid (same times)';
const TYPE_INSIDE = 'TextGrid (inside)';

const LINGUISTIC_TYPES = Object.freeze({
  [TYPE_TOP]: { constraint: null, timeAlignable: true },
  [TYPE_SAME]: { constraint: 'Symbolic_Association', timeAlignable: false },
  [TYPE_INSIDE]: { constraint: 'Included_In', timeAlignable: true },
});

// The values of a Praat text file in order: {s} a string, {n} a number, {f} a
// flag. A "!" outside a string starts a comment to the end of the line, and
// a "[...]" is a counter in a label.
function values(text, fileName) {
  const out = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '"') {
      let s = '';
      i += 1;
      for (;;) {
        if (i >= n)
          throw new EafError(
            message('{file} has a string with no closing quote.', { file: fileName }),
          );
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            s += '"';
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        s += text[i];
        i += 1;
      }
      out.push({ s });
    } else if (c === '!') {
      while (i < n && text[i] !== '\n') i += 1;
    } else if (c === '[') {
      while (i < n && text[i] !== ']') i += 1;
    } else if (c === '<') {
      const end = text.indexOf('>', i);
      out.push({ f: text.slice(i + 1, end < 0 ? n : end) });
      i = end < 0 ? n : end + 1;
    } else if (/[-+0-9.]/.test(c) && (i === 0 || !/[\p{L}_]/u.test(text[i - 1]))) {
      const m = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(text.slice(i, i + 64));
      if (m) {
        out.push({ n: Number(m[0]) });
        i += m[0].length;
      } else {
        i += 1;
      }
    } else {
      i += 1;
    }
  }
  return out;
}

const binaryError = (fileName) =>
  new EafError(
    message('{file} is a binary TextGrid. Save it from Praat as a text file.', { file: fileName }),
  );

/**
 * A picked TextGrid file read and parsed. Praat's binary format starts with
 * the bytes "ooBinaryFile" and is not text in any encoding, so it is told
 * apart here, before the bytes are decoded.
 */
export async function readTextGridFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if ([...'ooBinaryFile'].every((c, i) => bytes[i] === c.charCodeAt(0))) {
    throw binaryError(file.name);
  }
  return readTextGrid(decodeText(bytes, file.name), file.name);
}

/**
 * Parse a TextGrid. The result has readEaf's shape, so the rest of the ELAN
 * import reads it unchanged.
 */
export function readTextGrid(text, fileName = 'file.TextGrid') {
  if (/^\uFEFF?ooBinaryFile/.test(text)) throw binaryError(fileName);
  const vals = values(text, fileName);
  let at = 0;
  // `missing` is the whole sentence that says what is missing.
  const next = (kind, missing) => {
    const v = vals[at];
    if (!v || !(kind in v)) throw new EafError(message(missing, { file: fileName }));
    at += 1;
    return v[kind];
  };
  // Old short files name their type "ooTextFile short". The values that
  // follow are the same, so they are read the same way.
  const fileType = next(
    's',
    msg('{file} is not a TextGrid Plaid can read: the file type is missing.'),
  );
  if (
    (fileType !== 'ooTextFile' && fileType !== 'ooTextFile short') ||
    next('s', msg('{file} is not a TextGrid Plaid can read: the object class is missing.')) !==
      'TextGrid'
  ) {
    throw new EafError(message('{file} is not a Praat TextGrid.', { file: fileName }));
  }
  next('n', msg('{file} is not a TextGrid Plaid can read: the start time is missing.'));
  next('n', msg('{file} is not a TextGrid Plaid can read: the end time is missing.'));
  const tiers = [];
  const names = new Set();
  if (
    next('f', msg('{file} is not a TextGrid Plaid can read: whether it has tiers is missing.')) ===
    'exists'
  ) {
    const size = next(
      'n',
      msg('{file} is not a TextGrid Plaid can read: the number of tiers is missing.'),
    );
    for (let t = 0; t < size; t += 1) {
      const kind = next(
        's',
        msg('{file} is not a TextGrid Plaid can read: a tier class is missing.'),
      );
      const name = next(
        's',
        msg('{file} is not a TextGrid Plaid can read: a tier name is missing.'),
      );
      const at2 = name.lastIndexOf('@');
      const participant = at2 > 0 ? name.slice(at2 + 1).trim() : '';
      // Praat allows two tiers of one name and a tier with none. A tier is
      // known by its name from here on, so each gets one of its own.
      const base = (participant ? name.slice(0, at2) : name).trim() || `Tier ${t + 1}`;
      const full = (b) => (participant ? `${b}@${participant}` : b);
      let id = full(base);
      for (let k = 2; names.has(id); k += 1) id = full(`${base} (${k})`);
      names.add(id);
      next('n', msg('{file} is not a TextGrid Plaid can read: a tier start is missing.'));
      next('n', msg('{file} is not a TextGrid Plaid can read: a tier end is missing.'));
      const count = next(
        'n',
        msg('{file} is not a TextGrid Plaid can read: a tier size is missing.'),
      );
      const intervals = [];
      for (let k = 0; k < count; k += 1) {
        if (kind === 'IntervalTier') {
          const begin = next(
            'n',
            msg('{file} is not a TextGrid Plaid can read: an interval start is missing.'),
          );
          const end = next(
            'n',
            msg('{file} is not a TextGrid Plaid can read: an interval end is missing.'),
          );
          intervals.push({
            begin,
            end,
            value: next(
              's',
              msg('{file} is not a TextGrid Plaid can read: an interval text is missing.'),
            ),
          });
        } else {
          next('n', msg('{file} is not a TextGrid Plaid can read: a point time is missing.'));
          next('s', msg('{file} is not a TextGrid Plaid can read: a point text is missing.'));
        }
      }
      tiers.push({
        id,
        participant,
        baseName: baseTierName(id, participant),
        intervals: intervals.filter((iv) => iv.value.trim() !== ''),
      });
    }
  }

  // Milliseconds, as an .eaf has them, for building the tree. Matched on the
  // rounded value, so two tiers written from one time agree whatever the
  // decimals. The annotation's own times are kept to the microsecond in
  // seconds (beginSeconds, endSeconds), as the TextGrid export writes them.
  let seq = 0;
  for (const tier of tiers) {
    for (const iv of tier.intervals) {
      iv.id = `a${++seq}`;
      iv.beginMs = Math.round(iv.begin * 1000);
      iv.endMs = Math.round(iv.end * 1000);
    }
  }

  return withTree({
    fileName,
    documentName:
      String(fileName)
        .split(/[\\/]/)
        .pop()
        .replace(/\.textgrid$/i, '') || 'Imported text', // i18n-ignore: a document name, stored
    properties: {},
    media: [],
    linguisticTypes: { ...LINGUISTIC_TYPES },
    // The tiers as the file has them, from which the tree is read.
    textGrid: { tiers, preferred: [] },
  });
}

const keyOf = (iv) => `${iv.beginMs}:${iv.endMs}`;
const micro = (s) => Math.round(s * 1e6) / 1e6;

// The interval of `sorted` that starts last at or before iv, if it also ends
// at or after it.
const holds = (sorted, iv) => {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].beginMs <= iv.beginMs) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && sorted[lo - 1].endMs >= iv.endMs;
};

// A parsed TextGrid with its tiers in the tree the rules at the top of this
// file describe.
function withTree(grid) {
  const { tiers, preferred } = grid.textGrid;
  // The order the tiers are read in: the preferred tiers first, then the file's.
  const rank = new Map(
    tiers
      .map((tier, i) => [
        tier,
        preferred.includes(tier.id) ? preferred.indexOf(tier.id) : Infinity,
        i,
      ])
      .sort((a, b) => a[1] - b[1] || a[2] - b[2])
      .map(([tier], i) => [tier, i]),
  );
  // Each tier's intervals by their times, and in time order, so a tier of
  // twenty thousand phones is matched against its words in one pass.
  const byTimes = new Map(tiers.map((t) => [t, new Map(t.intervals.map((iv) => [keyOf(iv), iv]))]));
  const sorted = new Map(
    tiers.map((t) => [
      t,
      [...t.intervals].sort((x, y) => x.beginMs - y.beginMs || x.endMs - y.endMs),
    ]),
  );
  const onTimesOf = (tier, p) => tier.intervals.every((iv) => byTimes.get(p).has(keyOf(iv)));
  const inside = (tier, p) => tier.intervals.every((iv) => holds(sorted.get(p), iv));

  // Each tier against the tiers before it in that order, of its speaker, that
  // keep times of their own: on the times of the first, else inside the last.
  const sameAs = new Map();
  const insideOf = new Map();
  const ordered = [...tiers].sort((a, b) => rank.get(a) - rank.get(b));
  ordered.forEach((tier, i) => {
    if (!tier.intervals.length) return;
    const earlier = ordered
      .slice(0, i)
      .filter((p) => p.participant === tier.participant && !sameAs.has(p));
    const same = earlier.find((p) => onTimesOf(tier, p));
    if (same) sameAs.set(tier, same);
    else {
      const holder = earlier.findLast((p) => inside(tier, p));
      if (holder) insideOf.set(tier, holder);
    }
  });

  const out = tiers.map((tier) => {
    const base = {
      id: tier.id,
      participant: tier.participant,
      baseName: tier.baseName,
      annotator: '',
    };
    const same = sameAs.get(tier);
    if (same) {
      return {
        ...base,
        typeRef: TYPE_SAME,
        parentRef: same.id,
        annotations: tier.intervals.map((iv) => ({
          id: iv.id,
          kind: 'ref',
          value: iv.value.normalize('NFC'),
          ref: byTimes.get(same).get(keyOf(iv)).id,
          previous: null,
          slotIndex: null,
          beginMs: null,
          endMs: null,
        })),
      };
    }
    const parent = insideOf.get(tier);
    return {
      ...base,
      typeRef: parent ? TYPE_INSIDE : TYPE_TOP,
      parentRef: parent ? parent.id : null,
      annotations: tier.intervals.map((iv) => ({
        id: iv.id,
        kind: 'alignable',
        value: iv.value.normalize('NFC'),
        ref: null,
        previous: null,
        slotIndex: null,
        beginMs: iv.beginMs,
        endMs: iv.endMs,
        beginSeconds: micro(iv.begin),
        endSeconds: micro(iv.end),
      })),
    };
  });
  return { ...grid, tiers: out };
}

/**
 * A parsed file with its tree read as though the tiers `ids` came first in
 * it. The file itself when nothing moves, and when it is not a TextGrid.
 */
export function preferTiers(eaf, ids) {
  if (!eaf.textGrid) return eaf;
  const preferred = [...ids, ...eaf.textGrid.preferred.filter((id) => !ids.includes(id))];
  const next = withTree({ ...eaf, textGrid: { ...eaf.textGrid, preferred } });
  const moved = next.tiers.some(
    (t, i) => t.parentRef !== eaf.tiers[i].parentRef || t.typeRef !== eaf.tiers[i].typeRef,
  );
  return moved ? next : eaf;
}
