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
// NO TREE. A TextGrid's tiers are flat lists of intervals, and the format
// states no hierarchy between them, so every tier is a top tier with times
// of its own. What a tier on the very times of the sentences becomes, or one
// inside them, is a person's choice, as for any top tier of an .eaf.
//
// An interval with no text is the gap between annotations and is not read.
// A point tier (TextTier) comes in with each point an annotation of no
// length, `points` on the tier: a value on the sentence, word or morpheme
// it falls in, once that is set (table.js).
//
// SPEAKERS. A tier named "base@speaker" has that speaker, by the one fixed
// rule the .eaf reader keeps too (readEaf.js speakerOfName), which is also
// how the TextGrid export names a speaker's tiers.

import { EafError, speakerOfName } from './readEaf.js';
import { decodeText } from '../../../ui/lib/textFile.js';
import { message, msg } from '../../../messages.js';

const TYPE_TOP = 'TextGrid';

const LINGUISTIC_TYPES = Object.freeze({
  [TYPE_TOP]: { constraint: null, timeAlignable: true },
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
      const named = speakerOfName(name);
      const participant = named?.speaker ?? '';
      // Praat allows two tiers of one name and a tier with none. A tier is
      // known by its name from here on, so each gets one of its own.
      const base = named?.base ?? (name.trim() || `Tier ${t + 1}`);
      const full = (b) => (participant ? `${b}@${participant}` : b);
      let own = base;
      for (let k = 2; names.has(full(own)); k += 1) own = `${base} (${k})`;
      const id = full(own);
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
          // A point is an interval of no length (RP15 H2): offered as a value
          // on the sentence, word or morpheme it falls in (table.js).
          const at = next(
            'n',
            msg('{file} is not a TextGrid Plaid can read: a point time is missing.'),
          );
          intervals.push({
            begin: at,
            end: at,
            value: next(
              's',
              msg('{file} is not a TextGrid Plaid can read: a point text is missing.'),
            ),
          });
        }
      }
      tiers.push({
        id,
        participant,
        baseName: own,
        points: kind !== 'IntervalTier',
        nameSpeaker: participant ? { speaker: participant, base: own } : null,
        intervals: intervals.filter((iv) => iv.value.trim() !== ''),
      });
    }
  }

  // Milliseconds, as an .eaf has them. The annotation's own times are kept
  // to the microsecond in seconds (beginSeconds, endSeconds), as the TextGrid
  // export writes them.
  let seq = 0;
  const micro = (x) => Math.round(x * 1e6) / 1e6;
  return {
    fileName,
    documentName:
      String(fileName)
        .split(/[\\/]/)
        .pop()
        .replace(/\.textgrid$/i, '') || 'Imported text', // i18n-ignore: a document name, stored
    properties: {},
    media: [],
    // A TextGrid's tiers are all top tiers. The times inside them are read
    // once a tier is set (table.js insideTimesOf).
    textGrid: true,
    linguisticTypes: { ...LINGUISTIC_TYPES },
    tiers: tiers.map((tier) => ({
      id: tier.id,
      participant: tier.participant,
      baseName: tier.baseName,
      annotator: '',
      typeRef: TYPE_TOP,
      parentRef: null,
      ...(tier.points ? { points: true } : {}),
      // A speaker its name gave, which a person may turn off (table.js
      // setSpeakerFromName).
      ...(tier.nameSpeaker ? { nameSpeaker: tier.nameSpeaker } : {}),
      annotations: tier.intervals.map((iv) => ({
        id: `a${++seq}`,
        kind: 'alignable',
        value: iv.value.normalize('NFC'),
        ref: null,
        previous: null,
        slotIndex: null,
        beginMs: Math.round(iv.begin * 1000),
        endMs: Math.round(iv.end * 1000),
        beginSeconds: micro(iv.begin),
        endSeconds: micro(iv.end),
      })),
    })),
  };
}
