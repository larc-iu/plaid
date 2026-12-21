// The independent checker (expect.js, written from the rules alone) against
// the import's own outcomesOf over every real corpus on larc, under each
// corpus's plain setup. Skipped where the real files are absent. Reports
// counts and tier names only, never a value or a file name.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readEaf } from '../../src/igt/import/elan/readEaf.js';
import { readTextGrid } from '../../src/igt/import/elan/readTextGrid.js';
import { outcomesOf } from '../../src/igt/import/elan/outcomes.js';
import { BECOMES as B, RENAMES } from '../../src/igt/import/elan/settings.js';
import { expectOutcomes, FIELD_LIMIT, tierNameOf } from './expect.js';
import { checkFile } from './check.js';
import { REALDATA, corpora, naturalSettings } from './naturalSettings.js';

// The checker's words for the twelve settings, to the import's.
const OURS = {
  sentences: B.SENTENCES,
  words: B.WORDS,
  morphemes: B.MORPHEMES,
  glosses: B.GLOSSES,
  'once per entry': B.ENTRY,
  'on every morpheme': B.ON_MORPHEME,
  'on every word': B.ON_WORD,
  'on every sentence': B.ON_SENTENCE,
  spelling: B.SPELLING,
  'morpheme type': B.MORPH_TYPE,
  'on the document': B.ON_DOCUMENT,
  'leave out': B.OUT,
};

const read = (p) => {
  try {
    const text = readFileSync(p, 'utf8');
    const name = p.split('/').pop();
    return /\.eaf$/i.test(p) ? readEaf(text, name) : readTextGrid(text, name);
  } catch {
    return null;
  }
};

describe.skipIf(!existsSync(REALDATA))('the independent checker over the real corpora', () => {
  it('finds every annotation where the rules put it', () => {
    const kinds = new Map();
    let compared = 0;
    // Annotations the checker leaves undecided (the file's slots place them
    // in no parent) are counted apart and never compared.
    let undecided = 0;
    for (const corpus of corpora()) {
      const files = corpus.files.map(read).filter(Boolean);
      if (!files.length) continue;
      const settings = naturalSettings(corpus.id, files);
      const ours = new Map(
        [...settings].map(([name, s]) => [name, { ...s, becomes: OURS[s.becomes] ?? s.becomes }]),
      );
      for (const file of files) {
        const expected = expectOutcomes(file, settings, {
          fieldLimit: FIELD_LIMIT,
          glossField: 'Gloss',
        });
        const r = checkFile(file, outcomesOf([file], ours, { glossField: 'Gloss' }), expected);
        compared += r.compared;
        undecided += r.undecided;
        const say = (what, list) => {
          for (const d of list) {
            const k = `${corpus.id} | ${d.name ?? d.tier} | ${what}`;
            kinds.set(k, (kinds.get(k) ?? 0) + 1);
          }
        };
        say('differs', r.differences);
        say('missing', r.missing);
        say('doubled', r.doubled);
        say('unknown', r.unknown);
        say('malformed', r.malformed);
      }
    }
    console.log(`independent checker: ${compared} compared, ${undecided} undecided`);
    expect(compared).toBeGreaterThan(0);
    expect(Object.fromEntries(kinds)).toEqual({});
  }, 3_600_000);
});

// The same over a sample of every corpus with every speaker renamed, every
// second one to the name of the one before it, so two speakers become one
// (the owner, 2026-12-21: a speaker edit renames that speaker on every tier).
describe.skipIf(!existsSync(REALDATA))('the independent checker with speakers renamed', () => {
  it('finds every annotation where the rules put it', () => {
    const kinds = new Map();
    let compared = 0;
    for (const corpus of corpora()) {
      const files = corpus.files.slice(0, 3).map(read).filter(Boolean);
      if (!files.length) continue;
      const settings = naturalSettings(corpus.id, files);
      const speakers = [...new Set(files.flatMap((f) => f.tiers.map((t) => tierNameOf(t).speaker)))]
        .filter(Boolean)
        .sort();
      const renames = Object.fromEntries(
        speakers.map((sp, i) => [sp, `${speakers[i - (i % 2)]} renamed`]),
      );
      const ours = new Map(
        [...settings].map(([name, s]) => [name, { ...s, becomes: OURS[s.becomes] ?? s.becomes }]),
      ).set(RENAMES, renames);
      for (const file of files) {
        const expected = expectOutcomes(file, settings, { glossField: 'Gloss', renames });
        const theirs = outcomesOf([file], ours, { glossField: 'Gloss' });
        const r = checkFile(file, theirs, expected);
        compared += r.compared;
        // And each annotation's speaker, as renamed.
        const spoken = new Map(expected.map((o) => [`${o.tier}\u0000${o.ann}`, o.speaker]));
        r.speakers = theirs.filter((o) => spoken.get(`${o.tier}\u0000${o.ann}`) !== o.speaker);
        for (const what of [
          'differences',
          'missing',
          'doubled',
          'unknown',
          'malformed',
          'speakers',
        ]) {
          for (const d of r[what]) {
            const k = `${corpus.id} | ${d.name ?? d.tier} | ${what}`;
            kinds.set(k, (kinds.get(k) ?? 0) + 1);
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(0);
    expect(Object.fromEntries(kinds)).toEqual({});
  }, 3_600_000);
});
