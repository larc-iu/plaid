// The times of words out to ELAN and TextGrid and back in: what the files
// hold, what the import makes of them, and of files that ELAN itself saved.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildEafDocument } from './elan.js';
import { buildTextGrid } from './textgrid.js';
import { makeAlignmentToken, makeWordTimesDoc } from './testFixtures.js';
import { readEaf } from '../import/elan/readEaf.js';
import { readTextGrid } from '../import/elan/readTextGrid.js';
import { buildFromOutcomes } from '../import/elan/writeDocuments.js';
import { CHANGE, importChanges } from '../import/elan/changes.js';
import { BECOMES as B } from '../import/elan/settings.js';
import { planBuiltDocument } from '../import/projectPlan.js';
import { ELAN_WORD_TIMES_PROPERTY } from '../domain/elanFieldNames.js';
import { currentTiming } from '../domain/wordTimes.js';
import { eafXml, settingsOf, sumsOf } from '../../../test/elanOutcomes.js';
import { formatMessage } from '../../messages.js';
import { sequentialIds } from '../../ids.js';

const OPTIONS = {
  orthographies: [],
  wordFields: ['POS'],
  morphFields: [],
  sentFields: [],
  segmentMorphemes: true,
  perSpeaker: true,
  wordLine: 'both',
};

const exported = (write, doc, options = {}) => {
  const warnings = [];
  const text = write(
    doc,
    { ...OPTIONS, ...options },
    {
      exportedAt: '2026-08-31T12:00:00.000Z',
      onWarning: (m) => warnings.push(formatMessage(m)),
    },
  );
  return { text, warnings };
};

const ours = (word, sentence) =>
  Object.fromEntries(
    Object.entries({
      Sentence: B.SENTENCES,
      Segment: B.OUT,
      [word]: B.WORDS,
      Morphemes: B.OUT,
      Morph: B.MORPHEMES,
      POS: sentence ?? B.ON_WORD,
    }).flatMap(([name, becomes]) => [
      [name, becomes],
      [`${name}@`, becomes],
    ]),
  );

const imported = (file, roles) => {
  const settings = settingsOf(roles, [file]);
  const build = buildFromOutcomes([file], settings);
  const [doc] = build.documents;
  const text = (w) => [...doc.body].slice(w.begin, w.end).join('');
  return {
    doc,
    build,
    settings,
    // Each word with its time, and what that was set on where it is not the
    // word's text.
    times: doc.words.map((w) => {
      const { begin, end, of } = w.timing ?? {};
      const at = w.timing ? [text(w), begin, end] : [text(w)];
      return w.timing && of !== text(w) ? [...at, of] : at;
    }),
    changes: Object.fromEntries(
      importChanges(build)
        .filter((c) => c.kind?.startsWith('wordTime'))
        .map((c) => [c.kind, c.n]),
    ),
  };
};

const tierOf = (file, id) => file.tiers.find((t) => t.id === id);

describe('word times to ELAN', () => {
  it('stand on a tier of their own for each speaker, paired with their words', () => {
    const { text, warnings } = exported(buildEafDocument, makeWordTimesDoc());
    const types = [...text.matchAll(/<TIER TIER_ID="([^"]+)" LINGUISTIC_TYPE_REF="([^"]+)"/g)];
    expect(types.filter((m) => m[2] === 'Word time').map((m) => m[1])).toEqual([
      'Word time@Ana',
      'Word time@Ben',
      'Word time',
    ]);
    expect(text).toContain(
      '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="Word time" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"',
    );
    expect(text).toContain(
      '<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="Word" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"',
    );
    expect(text).not.toContain('PARENT_REF="Word time');
    const file = readEaf(text, 'a.eaf');
    expect(
      file.wordTimes.map(({ tier, word, value, beginMs, endMs }) => {
        const on = file.tiers.flatMap((t) => t.annotations).find((a) => a.id === word);
        return [tier, on.value, value, beginMs, endMs];
      }),
    ).toEqual([
      ['Word time@Ana', 'mi', 'mi', 1200, 1500],
      ['Word time@Ana', 'to', 'to', 2100, 2750],
      ['Word time@Ana', 'ka', 'ka', 4000, 4400],
      ['Word time@Ana', 'ti', 'ti', 4400, 4900],
      ['Word time@Ana', 'ne', 'ne', 5250, 6000],
      ['Word time@Ben', 'so', 'so', 2500, 3000],
    ]);
    expect(warnings).toEqual([
      '1 word time was set on another spelling of its word and was left out.',
      "1 word time outside its sentence's time or overlapping another word's was left out.",
    ]);
  });

  it('change nothing in a document with none to write', () => {
    const none = makeWordTimesDoc();
    for (const s of none.sortedSentences) for (const w of s.tokens) w.metadata = {};
    const { text } = exported(buildEafDocument, none);
    expect(text).not.toContain('Word time');
    expect(text).not.toContain(ELAN_WORD_TIMES_PROPERTY);
    // Only one that is out of date.
    const [, ro] = none.sortedSentences[1].tokens;
    ro.metadata = { timing: { begin: 3, end: 3.4, of: 'roo' } };
    expect(exported(buildEafDocument, none).text).toBe(text);
  });

  it('are never written in placeholder times', () => {
    // One segment over two sentences is inside neither, so no sentence has a
    // time.
    const doc = makeWordTimesDoc();
    doc.alignmentTokens = [makeAlignmentToken('a', 0, doc.body.length, 0, 9, 'Ana')];
    const { text, warnings } = exported(buildEafDocument, doc);
    expect(text).not.toContain('Word time');
    expect(warnings.at(-1)).toMatch(/^7 word times outside/);
  });

  it('on one tier for all speakers, a sentence written without its time loses them', () => {
    const { text, warnings } = exported(buildEafDocument, makeWordTimesDoc(), {
      perSpeaker: false,
    });
    const file = readEaf(text, 'a.eaf');
    expect(file.wordTimes.map((t) => t.value)).toEqual(['mi', 'to', 'ka', 'ti', 'ne']);
    expect(warnings.at(-1)).toMatch(/^2 word times outside/);
  });

  it('leave a field named Word time its name', () => {
    const doc = makeWordTimesDoc();
    doc.sortedSentences[0].tokens[0].annotations['Word time'] = { value: 'x' };
    const { text } = exported(buildEafDocument, doc, { wordFields: ['Word time'] });
    const file = readEaf(text, 'a.eaf');
    expect(tierOf(file, 'Word time@Ana').annotations.map((a) => a.value)).toEqual(['x']);
    expect(file.wordTimes[0].tier).toBe('Word time-2@Ana');
  });

  it('come back to the same words, as a person’s', () => {
    const file = readEaf(exported(buildEafDocument, makeWordTimesDoc()).text, 'a.eaf');
    expect(file.tiers.map((t) => t.id)).not.toContain('Word time@Ana');
    const { doc, build, settings, times, changes } = imported(file, ours('Word'));
    expect(times).toEqual([
      ['mi', 1.2, 1.5],
      ['pa'],
      ['to', 2.1, 2.75],
      ['so', 2.5, 3],
      ['ro'],
      ['ka', 4, 4.4],
      ['ti', 4.4, 4.9],
      ['ne', 5.25, 6],
      ['lu'],
    ]);
    expect(doc.words[2].timing).toEqual({ begin: 2.1, end: 2.75, of: 'to' });
    expect(doc.metadata).toEqual({});
    expect(changes).toEqual({ [CHANGE.WORD_TIMES]: 6 });
    expect(build.stats.wordTimes).toBe(6);
    // The words' tier names them, and the time is on the planned token.
    expect(settings.has(doc.wordTimes[0].key)).toBe(true);
    const targets = { textLayerId: 't', sentenceLayerId: 's', wordLayerId: 'w' };
    const { document } = planBuiltDocument(
      doc,
      { ...targets, spanLayerByScopeName: new Map() },
      { name: 'a', metadata: {}, mint: sequentialIds(0) },
    );
    const tokens = document.textLayers[0].tokenLayers.find((l) => l.id === 'w').tokens;
    expect(tokens.slice(0, 2).map((t) => t.metadata)).toEqual([
      { timing: { begin: 1.2, end: 1.5, of: 'mi' } },
      undefined,
    ]);
  });

  it('wait with a Words tier still unassigned, and are counted where it is left out', () => {
    const file = readEaf(exported(buildEafDocument, makeWordTimesDoc()).text, 'a.eaf');
    const without = (becomes) => {
      const roles = ours('Word');
      for (const name of ['Word', 'Word@', 'POS', 'POS@', 'Morph', 'Morph@']) {
        if (becomes) roles[name] = becomes;
        else delete roles[name];
      }
      return imported(file, roles).changes;
    };
    expect(without(null)).toEqual({});
    expect(without(B.OUT)).toEqual({ [CHANGE.WORD_TIMES_NO_WORD]: 6 });
  });
});

// Made from makeWordTimesDoc's export by ELAN's own code, in its own window:
// saved as it is, or with the time of "mi" moved, the word "ti" typed over as
// "tii", the word "ne" deleted, a time "ro" added and a tier of times renamed.
const savedByElan = (name) =>
  readEaf(
    readFileSync(resolve(import.meta.dirname, `../../../test/savedByElan/${name}.eaf`), 'utf8'),
    'a.eaf',
  );

describe('word times in a file ELAN saved', () => {
  it('come back as they were', () => {
    const plain = readEaf(exported(buildEafDocument, makeWordTimesDoc()).text, 'a.eaf');
    const was = imported(plain, ours('Word'));
    const back = imported(savedByElan('saved-7.2'), ours('Word'));
    expect(back.times).toEqual(was.times);
    expect(back.changes).toEqual(was.changes);
  });

  it.each(['edited-6.9', 'edited-7.2'])('come back moved and out of date (%s)', (name) => {
    const { times, changes, doc } = imported(savedByElan(name), ours('Word'));
    expect(times).toEqual([
      ['mi', 1.25, 1.6],
      ['pa'],
      ['to', 2.1, 2.75],
      ['so', 2.5, 3],
      ['ro'],
      ['ka', 4, 4.4],
      ['tii', 4.4, 4.9, 'ti'],
      ['lu'],
    ]);
    const tii = doc.words[6];
    expect(currentTiming({ timing: tii.timing }, 'tii')).toBeNull();
    // The time of the word deleted, and the one added with no word.
    expect(changes).toEqual({ [CHANGE.WORD_TIMES]: 5, [CHANGE.WORD_TIMES_NO_WORD]: 2 });
  });
});

describe('word times to TextGrid', () => {
  it('give each word with a time an interval, and the gaps nothing', () => {
    const { text, warnings } = exported(buildTextGrid, makeWordTimesDoc());
    const file = readTextGrid(text, 'a.TextGrid');
    expect(file.tiers.map((t) => t.id)).toEqual(
      ['@Ana', '@Ben', ''].flatMap((of) =>
        ['Sentence', 'Segment', 'Word', 'Morphemes', 'POS'].map((name) => `${name}${of}`),
      ),
    );
    expect(
      tierOf(file, 'Word@Ana').annotations.map((a) => [a.value, a.beginSeconds, a.endSeconds]),
    ).toEqual([
      ['mi', 1.2, 1.5],
      ['to', 2.1004, 2.75],
      ['ka', 4, 4.4],
      ['ti', 4.4, 4.9],
      ['ne', 5.25, 6],
    ]);
    expect(tierOf(file, 'Morphemes@Ana').annotations.map((a) => a.value)).toEqual([
      'mi pa to',
      'ka ti ne',
    ]);
    expect(warnings.slice(1)).toEqual([
      '1 word time was set on another spelling of its word and was left out.',
      "1 word time outside its sentence's time or overlapping another word's was left out.",
      '2 words with no time were left out of the Word tier.',
    ]);
  });

  it('leave a document with none as it was', () => {
    const none = makeWordTimesDoc();
    for (const s of none.sortedSentences) for (const w of s.tokens) w.metadata = {};
    const file = readTextGrid(exported(buildTextGrid, none).text, 'a.TextGrid');
    expect(tierOf(file, 'Words@Ana').annotations.map((a) => a.value)).toEqual([
      'mi pa to',
      'ka ti ne',
    ]);
    expect(tierOf(file, 'Word@Ana')).toBeUndefined();
  });

  it('are left out with no tier of words, and the count said', () => {
    const { text, warnings } = exported(buildTextGrid, makeWordTimesDoc(), {
      wordLine: 'segmented',
    });
    expect(text).not.toContain('"Word@Ana"');
    expect(warnings.at(-1)).toMatch(/^8 word times were left out\. Choose/);
  });

  it('come back to the same words where every word of a sentence has one', () => {
    const file = readTextGrid(exported(buildTextGrid, makeWordTimesDoc()).text, 'a.TextGrid');
    const { doc, times, changes } = imported(file, ours('Word', B.ON_SENTENCE));
    expect(doc.body).toBe('mi pa to.\nso ro\nka ti, ne');
    expect(times).toEqual([
      ['mi', 1.2, 1.5],
      ['to', 2.1004, 2.75],
      ['so', 2.5, 3],
      ['ka', 4, 4.4],
      ['ti', 4.4, 4.9],
      ['ne', 5.25, 6],
    ]);
    expect(changes).toEqual({ [CHANGE.WORD_TIMES]: 6 });
  });
});

describe('the times of other people’s word tiers', () => {
  const TYPES = { incl: 'Included_In', divide: 'Time_Subdivision' };
  const read = (anns, type = 'incl', sentences = [['s1', 'a b c', 1000, 3000]]) => {
    const file = readEaf(
      eafXml(
        [
          { id: 'tx', anns: sentences },
          { id: 'wd', type, parent: 'tx', anns },
        ],
        TYPES,
      ),
      'a.eaf',
    );
    const r = imported(file, { tx: B.SENTENCES, wd: B.WORDS });
    expect(sumsOf([file], r.build, r.settings)).toEqual([]);
    return r;
  };

  it.each(['incl', 'divide'])('are kept (%s)', (type) => {
    const { times, changes } = read(
      [
        ['w1', 'a', 1000, 1500],
        ['w2', 'b', 1500, 2000],
        ['w3', 'c', 2000, 3000],
      ],
      type,
    );
    expect(times).toEqual([
      ['a', 1, 1.5],
      ['b', 1.5, 2],
      ['c', 2, 3],
    ]);
    expect(changes).toEqual({ [CHANGE.WORD_TIMES]: 3 });
  });

  it('are left out one by one, each with its reason', () => {
    const { times, changes, build } = read([
      ['w1', 'a', 900, 1500],
      ['w2', 'b', 1600, 2500],
      ['w3', 'c', 2400, 2800],
    ]);
    expect(times).toEqual([['a'], ['b', 1.6, 2.5], ['c']]);
    expect(changes).toEqual({
      [CHANGE.WORD_TIMES]: 1,
      [CHANGE.WORD_TIMES_OUTSIDE]: 1,
      [CHANGE.WORD_TIMES_OVERLAP]: 1,
    });
    expect(build.documentWarnings.map((w) => formatMessage(w.text))).toEqual([
      "1 word has a time outside its sentence's time. That time is not imported.",
      "1 word has a time that overlaps another word's. That time is not imported.",
    ]);
    const empty = read([['w1', 'a', 1500, 1500]], 'incl', [['s1', 'a', 1000, 3000]]);
    expect(empty.changes).toEqual({ [CHANGE.WORD_TIMES_REVERSED]: 1 });
  });

  it('go with the time of a sentence that loses its own', () => {
    const { changes } = read(
      [
        ['w1', 'a', 1000, 1500],
        ['w2', 'b', 2600, 3500],
      ],
      'incl',
      [
        ['s1', 'a', 1000, 3000],
        ['s2', 'b', 2500, 4000],
      ],
    );
    expect(changes).toEqual({ [CHANGE.WORD_TIMES]: 1, [CHANGE.WORD_TIMES_UNTIMED]: 1 });
  });

  it('are on the word as its sentence spells it', () => {
    const { doc } = read([['w1', 'hello', 1000, 1500]], 'incl', [['s1', 'Hello.', 1000, 3000]]);
    expect(doc.words[0].timing).toEqual({ begin: 1, end: 1.5, of: 'Hello' });
  });

  it('move onto a recording that starts later than the timeline', () => {
    const file = readEaf(
      eafXml([
        { id: 'tx', anns: [['s1', 'a', 1000, 3000]] },
        { id: 'wd', anns: [['w1', 'a', 1000, 1500]] },
      ]).replace(
        '<HEADER TIME_UNITS="milliseconds"/>',
        '<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="a.wav" MIME_TYPE="audio/x-wav" TIME_ORIGIN="250"/></HEADER>',
      ),
      'a.eaf',
    );
    const recording = { name: 'a.wav' };
    const { documents } = buildFromOutcomes(
      [file],
      settingsOf({ tx: B.SENTENCES, wd: B.WORDS }, [file]),
      {
        mediaByFile: new Map([['a.eaf', recording]]),
        mediaTracks: new Map([['a.eaf', [{ name: 'a.wav', file: recording, timeOrigin: 250 }]]]),
      },
    );
    expect(documents[0].alignments[0].timeBegin).toBe(1.25);
    expect(documents[0].words[0].timing).toEqual({ begin: 1.25, end: 1.75, of: 'a' });
  });
});
