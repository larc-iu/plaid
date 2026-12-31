import { describe as group, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import {
  convert as convertWith,
  describe as describeWith,
  EXPORTS,
  importWithoutServer as importWithoutServerWith,
} from '../src/convert.js';
import { uuidv7 } from '../src/client/ids.js';
import { ChoiceError } from '../src/choices.js';
import { formatMessage, isMessage } from '../src/messages.js';
import { answered, ALL, cldf, eaf, lexiconTsv, srt, wav } from './fixtures.js';
import { snapshotOfReads } from '../src/igt/fidelity/snapshotReads.js';
import { diffSnapshots } from '../../plaid-igt/src/test/fidelity/compare.js';
import { EXAMPLE, EXAMPLE_TRANSLATION, FORM, IGNORE } from '../src/igt/import/vocabBulk.js';
import { BECOMES } from '../src/igt/import/elan/settings.js';

// The package takes the ids and the time from its caller: these give
// fresh ids and one fixed time, as the converter's tool gives fresh ids
// and now.
const given = (options) => ({ mint: uuidv7, exportedAt: '2026-12-10T12:00:00.000Z', ...options });
const convert = (inputs, options) => convertWith(inputs, given(options));
const describe = (inputs, options) => describeWith(inputs, given(options));
const importWithoutServer = (inputs, options) => importWithoutServerWith(inputs, given(options));

// `describe` says what each import asks, `convert` and `importFiles` take
// the same structure back. These pin the contract: what describe hands out
// goes back unchanged, every answer that is not on offer is refused in a
// sentence, and a changed answer per format does what the screen does with it.

const TYPES = new Set(['text', 'bool', 'number', 'one', 'some', 'each']);

/**
 * Import with no server (a plan read as the project it makes) and read it
 * back as the fidelity snapshot.
 */
const imported = async (from, files, choices) => {
  const result = await importWithoutServer(files, { from, choices: answered(from, choices) });
  return { ...result, snap: await snapshotOfReads(result.reads) };
};

const textOf = (out) => {
  const [file] = out.files;
  if (file.bytes[0] !== 0x50 || file.bytes[1] !== 0x4b) return strFromU8(file.bytes);
  return Object.entries(unzipSync(file.bytes))
    .filter(([p]) => !/\.wav$/i.test(p))
    .map(([, b]) => strFromU8(b))
    .join('\n');
};

/** The described choices with `changes` ({id: value}) made. */
const changed = (described, changes) => {
  const choices = structuredClone(described.choices);
  for (const [id, value] of Object.entries(changes)) {
    choices[id].value = choices[id].type === 'each' ? { ...choices[id].value, ...value } : value;
  }
  return choices;
};

group('describe hands out what convert takes back', () => {
  for (const [from, files] of Object.entries(ALL())) {
    it(`${from}: every choice is plain data, and given back it changes nothing`, async () => {
      const described = await describe(files, { from, choices: answered(from) });
      expect(described.from).toBe(from);
      expect(described.files).toEqual(files.map((f) => f.name));
      expect(described.problems).toEqual([]);
      expect(JSON.parse(JSON.stringify(described))).toEqual(described);
      for (const [id, c] of Object.entries(described.choices)) {
        expect(TYPES.has(c.type), id).toBe(true);
        // A label is a message, shown in English (formatMessage).
        expect(typeof formatMessage(c.label), id).toBe('string');
        expect(formatMessage(c.label).trim(), id).not.toBe('');
        expect('value' in c, id).toBe(true);
      }
      // Described again with its own choices, it describes the same.
      const again = await describe(files, { from, choices: answered(from, described.choices) });
      expect(again.choices).toEqual(described.choices);
      const plain = await imported(from, files, {});
      const given = await imported(from, files, described.choices);
      expect(diffSnapshots(plain.snap, given.snap, { limit: 20 })).toEqual([]);
      expect(given.warnings).toEqual(plain.warnings);
    });
  }

  it('offers formats of times only for what is timed, and the archive only for a lexicon', async () => {
    const all = Object.keys(EXPORTS);
    const untimed = all.filter((to) => !['textgrid', 'srt', 'vtt'].includes(to));
    const targets = async (from) =>
      (await describe(ALL()[from], { from, choices: answered(from) })).targets;
    for (const from of ['eaf', 'textgrid', 'srt', 'vtt']) expect(await targets(from)).toEqual(all);
    for (const from of ['flextext', 'fwbackup', 'cldf']) {
      expect(await targets(from)).toEqual(untimed);
    }
    expect(await targets('lexicon')).toEqual(['plaid-igt-json']);
    await expect(convert(ALL().lexicon, { from: 'lexicon', to: 'cldf' })).rejects.toThrow(
      /a word list has none/,
    );
  });
});

group('a .txt is read only as a word list', () => {
  const txt = (name, lines) => ({ name, bytes: strToU8(lines.join('\n')) });
  const NOT_A_TABLE =
    /is not a table: no row has a tab, comma or semicolon\. A text file is read only as a word list\. Interlinear text is read from FLEx, ELAN, Praat TextGrid, subtitles, CLDF or a Plaid IGT archive\./;

  it('refuses running prose and interlinear lines, which have no separator in any row', async () => {
    const prose = txt('story.txt', ['Once there was a fox.', 'The fox ran into the forest.']);
    const lines = txt('igt.TXT', ['ni-ka-soma kitabu', '1SG-PRS-read book', 'I am reading a book']);
    for (const f of [prose, lines]) {
      await expect(describe([f], { from: 'lexicon' })).rejects.toThrow(ChoiceError);
      await expect(describe([f], { from: 'lexicon' })).rejects.toThrow(NOT_A_TABLE);
      await expect(convert([f], { from: 'lexicon', to: 'plaid-igt-json' })).rejects.toThrow(
        NOT_A_TABLE,
      );
    }
  });

  it('reads a .txt with a separator in a row, and a .tsv or .csv of one column', async () => {
    const tabbed = txt('words.txt', ['mbwa\tdog', 'paka\tcat']);
    expect((await describe([tabbed], { from: 'lexicon' })).targets).toEqual(['plaid-igt-json']);
    for (const name of ['forms.tsv', 'forms.csv']) {
      const one = txt(name, ['mbwa', 'paka']);
      expect((await describe([one], { from: 'lexicon' })).targets).toEqual(['plaid-igt-json']);
    }
  });
});

group('an answer not on offer is refused in a sentence', () => {
  const refuses = async (from, choices, pattern) => {
    await expect(describe(ALL()[from], { from, choices: answered(from, choices) })).rejects.toThrow(
      ChoiceError,
    );
    await expect(
      convert(ALL()[from], { from, to: 'plaintext', choices: answered(from, choices) }),
    ).rejects.toThrow(pattern);
  };

  it('a choice the format does not have', () =>
    refuses('cldf', { lexiconFields: { value: [] } }, /cldf has no choice "lexiconFields"/));
  it('an answer not given as {value}', () =>
    refuses('cldf', { name: 'Shore' }, /Choice "name": give it as \{"value": \.\.\.\}/));
  it('choices that are not an object', () =>
    refuses('cldf', ['name'], /not an object of choices by name/));
  it('text that is not text', () => refuses('eaf', { name: { value: 3 } }, /3 is not text/));
  it('a blank name', () => refuses('eaf', { name: { value: '  ' } }, /may not be blank/));
  it('a value not among the options', () =>
    refuses(
      'cldf',
      { glossScope: { value: 'Phrase' } },
      /"Phrase" is not one of "Morpheme", "Word"/,
    ));
  it('a list with a value not on offer, or twice', async () => {
    await refuses('fwbackup', { analysisWss: { value: ['de'] } }, /"de" is not one of/);
    await refuses('fwbackup', { analysisWss: { value: ['en', 'en'] } }, /listed twice/);
  });
  it('no texts at all', () => refuses('fwbackup', { texts: { value: [] } }, /at least 1/));
  it('a key an item list does not have', () =>
    refuses('eaf', { roles: { value: { nope: 'word' } } }, /there is no "nope"/));
  it('a setting that is not a setting', () =>
    refuses('eaf', { roles: { value: { A: 'gloss' } } }, /"gloss" for "A"/));
  it('a tier by an old row key, naming the tiers', () =>
    refuses(
      'eaf',
      { roles: { value: { ':utterance': 'sentences' } } },
      /there are "A", "A > wd@ \(Symbolic_Subdivision\)"/,
    ));
  it('a number out of range', () =>
    refuses('lexicon', { skip: { value: 99 } }, /not a whole number from 0 to/));
  it('true or false that is neither', () =>
    refuses('lexicon', { header: { value: 'yes' } }, /"yes" is not true or false/));
  it('a mapping the import refuses', async () => {
    const choices = { roles: { value: { A: BECOMES.OUT } } };
    const described = await describe(ALL().eaf, { from: 'eaf', choices });
    expect(described.problems.length).toBeGreaterThan(0);
    await expect(convert(ALL().eaf, { from: 'eaf', to: 'elan', choices })).rejects.toThrow(
      /Sentences/,
    );
  });
});

// The tiers of the made-up .eaf by their keys (settings.js tierKeys).
const WD = 'A > wd@ (Symbolic_Subdivision)';
const MB = 'A > wd@ > mb@ (Symbolic_Subdivision)';
const GE = 'A > wd@ > mb@ > ge@ (Symbolic_Association)';
const FT = 'A > ft@ (Symbolic_Association)';

group('tiers nothing in the files sets', () => {
  it('eaf: describes each tier not chosen, by its path, offering every setting, and converts none until answered', async () => {
    const files = ALL().eaf;
    const described = await describe(files, { from: 'eaf' });
    const names = ['A', WD, MB, GE, FT];
    // No suggestion: every tier not chosen, every setting offered.
    expect(described.choices.roles.value).toEqual(Object.fromEntries(names.map((k) => [k, null])));
    for (const item of described.choices.roles.items) {
      expect(item.options.map((o) => o.value)).toEqual([null, ...Object.values(BECOMES)]);
    }
    // One plain problem naming every tier still to choose, and how to answer.
    expect(described.problems).toHaveLength(1);
    for (const k of names) expect(described.problems[0]).toContain(JSON.stringify(k));
    expect(described.problems[0]).toContain('{"roles": {"value": {"<tier>": "<setting>"}}}');
    await expect(convert(files, { from: 'eaf', to: 'plaintext' })).rejects.toThrow(
      /Assign each of these tiers, as choice.*\n {2}"A"\n.*\n {2}"A > ft@ \(Symbolic_Association\)"$/s,
    );
    // The sentences, words and morphemes answered, the presets set the rest.
    const after = await describe(files, { from: 'eaf', choices: answered('eaf') });
    expect(after.problems).toEqual([]);
    expect(after.choices.roles.value).toEqual({
      A: BECOMES.SENTENCES,
      [WD]: BECOMES.WORDS,
      [MB]: BECOMES.MORPHEMES,
      [GE]: BECOMES.ON_MORPHEME,
      [FT]: BECOMES.ON_SENTENCE,
    });
  });

  it('eaf: takes the file describe printed back with one value changed, the rest still null', async () => {
    const files = ALL().eaf;
    const described = await describe(files, { from: 'eaf' });
    // A null given back is no answer: it stays null through the loop.
    const back = changed(described, { roles: { A: BECOMES.SENTENCES } });
    const after = await describe(files, { from: 'eaf', choices: back });
    const waiting = {
      A: BECOMES.SENTENCES,
      [WD]: null,
      [MB]: null,
      [GE]: null,
      [FT]: BECOMES.ON_SENTENCE,
    };
    expect(after.choices.roles.value).toEqual(waiting);
    expect(after.problems[0]).toContain(JSON.stringify(WD));
    const again = await describe(files, { from: 'eaf', choices: after.choices });
    expect(again.choices.roles.value).toEqual(waiting);
    // The words and morphemes answered, the words by the bare name of the
    // one tier of that name: the gloss tier under the morphemes stays
    // unassigned, no preset assigns it, and is named until answered.
    const morphs = changed(again, { roles: { 'wd@': BECOMES.WORDS, [MB]: BECOMES.MORPHEMES } });
    const unset = await describe(files, { from: 'eaf', choices: morphs });
    expect(unset.choices.roles.value[GE]).toBe(null);
    expect(unset.problems).toHaveLength(1);
    expect(unset.problems[0]).toContain(JSON.stringify(GE));
    const done = changed(unset, { roles: { [GE]: BECOMES.ON_MORPHEME } });
    const last = await describe(files, { from: 'eaf', choices: done });
    expect(last.problems).toEqual([]);
    expect(last.choices.roles.value[GE]).toBe(BECOMES.ON_MORPHEME);
    const out = await convert(files, { from: 'eaf', to: 'plaintext', choices: done });
    expect(textOf(out)).toMatch(/\S/);
  });

  it('eaf: refuses two tiers of one file set to Glosses, naming both', async () => {
    const files = ALL().eaf;
    const choices = {
      roles: {
        value: {
          A: BECOMES.SENTENCES,
          [WD]: BECOMES.WORDS,
          [MB]: BECOMES.MORPHEMES,
          [GE]: BECOMES.GLOSSES,
          [FT]: BECOMES.GLOSSES,
        },
      },
    };
    const described = await describe(files, { from: 'eaf', choices });
    expect(described.problems).toHaveLength(1);
    expect(described.problems[0]).toMatch(
      /At most one tier under each tier on "morphemes" may be "glosses"/,
    );
    // ft lies under no tier on Morphemes: its values may reach any morpheme.
    expect(described.problems[0]).toContain(`${JSON.stringify(FT)} under no tier on "morphemes":`);
    expect(described.problems[0]).toContain(
      'Assign all but one of each group otherwise, or only the tiers under no tier on "morphemes" where a group has others:',
    );
    expect(described.problems[0]).toContain(`${JSON.stringify(GE)}: "glosses"`);
    expect(described.problems[0]).toContain(`${JSON.stringify(FT)}: "glosses"`);
    await expect(convert(files, { from: 'eaf', to: 'plaintext', choices })).rejects.toThrow(
      /At most one tier under each tier on "morphemes" may be "glosses"/,
    );
    choices.roles.value[FT] = BECOMES.ON_SENTENCE;
    expect((await describe(files, { from: 'eaf', choices })).problems).toEqual([]);
  });

  it('eaf: names a tier on Sentences under another on Sentences, and still converts', async () => {
    const files = ALL().eaf;
    const choices = answered('eaf', { roles: { value: { [FT]: BECOMES.SENTENCES } } });
    const described = await describe(files, { from: 'eaf', choices });
    expect(described.problems).toEqual([]);
    expect(described.notes).toContain(
      `${JSON.stringify(FT)} is under "A", and both are assigned to Sentences. Each sentence will be converted twice.`,
    );
    const side = await describe(files, { from: 'eaf', choices: answered('eaf') });
    expect(side.notes.filter((n) => /twice/.test(n))).toEqual([]);
    // Three, one under another: one note (LOW-4).
    const three = await describe(files, {
      from: 'eaf',
      choices: answered('eaf', {
        roles: { value: { 'wd@': BECOMES.SENTENCES, 'mb@': BECOMES.SENTENCES } },
      }),
    });
    expect(three.notes.filter((n) => /assigned to Sentences/.test(n))).toEqual([
      `${JSON.stringify(MB)} is under ${JSON.stringify(WD)} and "A", and all 3 are assigned to Sentences. Each sentence will be converted 3 times.`,
    ]);
    await convert(files, { from: 'eaf', to: 'plaintext', choices });
  });

  it('eaf: says a file with no tiers as the screen says it (LOW-3)', async () => {
    const empty = eaf('bare.eaf').bytes;
    const bare = {
      name: 'bare.eaf',
      bytes: strToU8(strFromU8(empty).replace(/<TIER[\s\S]*<\/TIER>/, '')),
    };
    const described = await describe([...ALL().eaf, bare], {
      from: 'eaf',
      choices: answered('eaf'),
    });
    expect(described.problems).toEqual(['bare.eaf: This file has no tiers.']);
  });

  it('srt: the cues are the sentences, with nothing to answer', async () => {
    const described = await describe(ALL().srt, { from: 'srt' });
    expect(described.problems).toEqual([]);
    expect(Object.values(described.choices.roles.value)).toEqual([BECOMES.SENTENCES]);
  });
});

group('a changed answer does what the screen does with it', () => {
  it('fwbackup: only the English glosses, and a named lexicon', async () => {
    const files = ALL().fwbackup;
    const plain = await imported('fwbackup', files, {});
    const described = await describe(files, { from: 'fwbackup' });
    const english = await imported(
      'fwbackup',
      files,
      changed(described, { analysisWss: ['en'], lexiconName: 'Lake words' }),
    );
    expect(JSON.stringify(plain.snap)).toContain('Les poissons nagent.');
    expect(JSON.stringify(english.snap)).not.toContain('Les poissons nagent.');
    expect(english.snap.vocabularies.map((v) => v.name)).toEqual(['Lake words']);
  });

  it('flextext: only the French glosses', async () => {
    const out = await convert(ALL().flextext, {
      from: 'flextext',
      to: 'flextext',
      choices: { analysisWss: { value: ['fr'] } },
    });
    const xml = textOf(out);
    expect(xml).toContain('lang="fr"');
    expect(xml).not.toContain('<item type="gls" lang="en">fish</item>');
  });

  it('flextext: several files name no project until a name is given', async () => {
    const files = [ALL().flextext[0], { ...ALL().flextext[0], name: 'other.flextext' }];
    const described = await describe(files, { from: 'flextext' });
    expect(described.choices.name.value).toBe('');
    expect(described.problems).toEqual([expect.stringMatching(/Give choice "name"/)]);
  });

  it('cldf: the gloss kept whole on the word, and one text for everything', async () => {
    const plain = await imported('cldf', ALL().cldf, {});
    const whole = await imported('cldf', ALL().cldf, {
      glossScope: { value: 'Word' },
      groupBy: { value: '__single__' },
    });
    expect(plain.snap.documents.length).toBeGreaterThan(1);
    expect(whole.snap.documents).toHaveLength(1);
    expect(JSON.stringify(whole.snap.layers)).not.toEqual(JSON.stringify(plain.snap.layers));
  });

  it('eaf: a tier left out, and a field renamed', async () => {
    const out = await convert([eaf(), wav()], {
      from: 'eaf',
      to: 'elan',
      choices: answered('eaf', {
        roles: { value: { 'ft@': BECOMES.OUT } },
        fieldNames: { value: { 'ge@': 'Gloss' } },
      }),
    });
    const xml = textOf(out);
    expect(xml).not.toContain('The fish swim.');
    expect(xml).toMatch(/TIER_ID="[^"]*Gloss/);
  });

  it('eaf: a field name for a tier whose setting takes none is refused (H-CLI-8)', async () => {
    const run = (fieldNames) =>
      convert([eaf(), wav()], {
        from: 'eaf',
        to: 'elan',
        choices: answered('eaf', {
          roles: { value: { 'ge@': BECOMES.GLOSSES, 'ft@': BECOMES.OUT } },
          fieldNames: { value: fieldNames },
        }),
      });
    await expect(run({ 'ge@': 'Meaning' })).rejects.toThrow(
      /^Choice "fieldNames": "[^"]*ge@[^"]*" is "glosses", which takes no field name\.$/,
    );
    await expect(run({ 'ft@': 'Free' })).rejects.toThrow(
      /^Choice "fieldNames": "[^"]*ft@[^"]*" is "out", which takes no field name\.$/,
    );
    // The name the tier has anyway, as describe printed it before the
    // setting changed, says nothing.
    expect(textOf(await run({ 'ft@': 'ft' }))).not.toContain('The fish swim.');
  });

  it('textgrid: the other tier picked for the sentences, the first its field, then given back', async () => {
    const files = ALL().textgrid;
    const described = await describe(files, { from: 'textgrid' });
    const [first, second] = Object.keys(described.choices.roles.value);
    // Nothing is guessed: both tiers are top tiers and start not chosen.
    expect(described.choices.roles.value).toEqual({ [first]: null, [second]: null });
    const picked = { roles: { value: { [second]: BECOMES.SENTENCES } } };
    const after = await describe(files, { from: 'textgrid', choices: picked });
    // The other tier is not set by the times: it waits.
    expect(after.choices.roles.value).toEqual({ [first]: null, [second]: BECOMES.SENTENCES });
    const both = {
      roles: { value: { [first]: BECOMES.ON_SENTENCE, [second]: BECOMES.SENTENCES } },
    };
    const done = await describe(files, { from: 'textgrid', choices: both });
    expect(done.problems).toEqual([]);
    const choices = done.choices;
    expect((await describe(files, { from: 'textgrid', choices })).choices).toEqual(choices);
    const out = await convert(files, { from: 'textgrid', to: 'plaintext', choices });
    expect(textOf(out)).toMatch(/The\s+fish\s+swim/);
  });

  it('textgrid: a tier "name@X" is on the row "name@", of speaker X, by the name rule alone', async () => {
    const [lake] = ALL().textgrid;
    const text = strFromU8(lake.bytes).replace('name = "translation"', 'name = "translation@en"');
    const files = [{ ...lake, bytes: strToU8(text) }];
    const described = await describe(files, { from: 'textgrid' });
    expect(described.choices.speakerFromName).toBeUndefined();
    const item = described.choices.roles.items.find((i) => i.label === 'translation@');
    expect(item.about.speakers).toEqual(['en']);
  });

  it('textgrid: a tier two speakers’ sentences could hold needs no choice, the shortest sentence takes it (rule M)', async () => {
    const tier = (name, ivs) => {
      const all = [];
      let at = 0;
      for (const [b, e, x] of ivs) {
        if (b > at) all.push([at, b, '']);
        all.push([b, e, x]);
        at = e;
      }
      if (at < 6) all.push([at, 6, '']);
      return [
        '"IntervalTier"',
        `"${name}"`,
        '0',
        '6',
        String(all.length),
        ...all.flatMap(([b, e, x]) => [String(b), String(e), `"${x}"`]),
      ];
    };
    const grid = [
      'File type = "ooTextFile"',
      'Object class = "TextGrid"',
      '0',
      '6',
      '<exists>',
      '3',
      ...tier('utterance@Ana', [
        [1, 3, 'pues mira'],
        [4.5, 5.5, 'vale'],
      ]),
      ...tier('utterance@Ben', [[2, 4, 'ya lo se']]),
      ...tier('laugh', [[2.2, 2.6, 'risa']]),
    ].join('\n');
    const files = [{ name: 'h.TextGrid', bytes: strToU8(grid) }];
    const first = await describe(files, { from: 'textgrid' });
    const key = (label) => first.choices.roles.items.find((i) => i.label === label).key;
    const roles = {
      value: { [key('utterance@')]: BECOMES.SENTENCES, [key('laugh')]: BECOMES.ON_SENTENCE },
    };
    const done = await describe(files, { from: 'textgrid', choices: { roles } });
    expect(done.problems).toEqual([]);
    expect(done.choices.holder).toBeUndefined();
  });

  it('textgrid: a speaker given to a tier of none puts its words on that speaker’s sentences (choice "speakers")', async () => {
    const tier = (name, ivs) => {
      const all = [];
      let at = 0;
      for (const [b, e, x] of ivs) {
        if (b > at) all.push([at, b, '']);
        all.push([b, e, x]);
        at = e;
      }
      if (at < 6) all.push([at, 6, '']);
      return [
        '"IntervalTier"',
        `"${name}"`,
        '0',
        '6',
        String(all.length),
        ...all.flatMap(([b, e, x]) => [String(b), String(e), `"${x}"`]),
      ];
    };
    const grid = [
      'File type = "ooTextFile"',
      'Object class = "TextGrid"',
      '0',
      '6',
      '<exists>',
      '3',
      ...tier('tx@Ana', [[0, 4, 'uno dos']]),
      ...tier('tx@Ben', [[1, 2, 'tres']]),
      ...tier('words', [[1.2, 1.8, 'dos']]),
    ].join('\n');
    const files = [{ name: 'm1.TextGrid', bytes: strToU8(grid) }];
    const roles = { value: { 'tx@': BECOMES.SENTENCES, words: BECOMES.WORDS } };
    const first = await describe(files, { from: 'textgrid', choices: { roles } });
    // One item a speaker of the files, its name, and one a tier of none,
    // blank until given.
    expect(first.choices.speakers.value).toEqual({
      Ana: 'Ana',
      Ben: 'Ben',
      'words in words': '',
    });
    expect(first.choices.speakers.items.find((i) => i.key === 'words in words').also).toEqual([
      'words',
    ]);
    const text = async (speakers) =>
      textOf(
        await convert(files, {
          from: 'textgrid',
          to: 'flextext',
          choices: { roles, ...(speakers ? { speakers: { value: speakers } } : {}) },
        }),
      );
    // No speaker: in both turns by its middle, the shorter, Ben's (rule M).
    const plain = await text(null);
    const word = '<item type="txt" lang="und">tres</item>';
    expect(plain).not.toContain(word);
    // Ana's, by the tier's bare name: on her sentence, and Ben's keeps its line.
    const ana = await text({ words: 'Ana' });
    expect(ana).toContain(word);
    // Ana renamed: the words given "Ana" are renamed with her, still hers.
    const lopez = await text({ Ana: 'Ana López', words: 'Ana' });
    expect(lopez).toContain(word);
    expect(lopez).toContain('Ana López');
    expect(lopez).not.toMatch(/>Ana</);
    // Emptied, a speaker's name is the files' again. A tier of none says the
    // name its speaker is imported under.
    const described = await describe(files, {
      from: 'textgrid',
      choices: { roles, speakers: { value: { words: 'Ana', Ben: '', Ana: 'Ana López' } } },
    });
    expect(described.choices.speakers.value).toEqual({
      Ana: 'Ana López',
      Ben: 'Ben',
      'words in words': 'Ana López',
    });
    // Given the name Ana is imported under: Ana, and said so.
    expect(await text({ Ana: 'Ana López', words: 'Ana López' })).toContain(word);
    const twice = await describe(files, {
      from: 'textgrid',
      choices: {
        roles,
        speakers: { value: { Ana: 'Ana López', words: 'Ana López' } },
      },
    });
    expect(twice.choices.speakers.value['words in words']).toBe('Ana López');
    await expect(
      describe(files, { from: 'textgrid', choices: { roles, speakers: { value: { nope: 'A' } } } }),
    ).rejects.toThrow(/there is no "nope"/);
  });

  it('textgrid: the file describe printed converts once a tier of no speaker is left out (H-CLI-1)', async () => {
    const tier = (name, x) => ['"IntervalTier"', `"${name}"`, '0', '2', '1', '0', '2', `"${x}"`];
    const grid = [
      'File type = "ooTextFile"',
      'Object class = "TextGrid"',
      '0',
      '2',
      '<exists>',
      '3',
      ...tier('utt', 'ko'),
      ...tier('word', 'ko'),
      ...tier('gloss', 'go'),
    ].join('\n');
    const files = [{ name: 'g.TextGrid', bytes: strToU8(grid) }];
    const first = await describe(files, { from: 'textgrid' });
    expect(first.choices.speakers.value['gloss in gloss']).toBe('');
    for (const out of [BECOMES.OUT, BECOMES.ON_DOCUMENT]) {
      const choices = changed(first, {
        roles: { utt: BECOMES.SENTENCES, word: BECOMES.WORDS, gloss: out },
      });
      const done = await convert(files, { from: 'textgrid', to: 'flextext', choices });
      expect(textOf(done)).toContain('ko');
    }
    // A name typed for it still holds or is refused.
    const typed = changed(first, {
      roles: { utt: BECOMES.SENTENCES, word: BECOMES.WORDS, gloss: BECOMES.OUT },
      speakers: { 'gloss in gloss': 'Ana' },
    });
    await expect(
      convert(files, { from: 'textgrid', to: 'flextext', choices: typed }),
    ).rejects.toThrow(/there is no "gloss in gloss"/);
  });

  it('eaf: the file describe printed converts once a named speaker’s only tier is left out (MEDIUM-2)', async () => {
    const ann = (id, slot1, slot2, value) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${slot1}" TIME_SLOT_REF2="${slot2}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
    const files = [
      {
        name: 's.eaf',
        bytes: strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="2000"/></TIME_ORDER>
<TIER TIER_ID="tx@Ana" LINGUISTIC_TYPE_REF="utt">${ann('a1', 't1', 't2', 'ko')}</TIER>
<TIER TIER_ID="tx@Ben" LINGUISTIC_TYPE_REF="utt">${ann('b1', 't2', 't3', 'lo')}</TIER>
<TIER TIER_ID="note" LINGUISTIC_TYPE_REF="utt">${ann('n1', 't1', 't3', 'mira')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`),
      },
    ];
    const first = await describe(files, {
      from: 'eaf',
      choices: { roles: { value: { 'tx@': BECOMES.SENTENCES, note: BECOMES.ON_SENTENCE } } },
    });
    expect(first.choices.speakers.value).toMatchObject({ Ana: 'Ana', Ben: 'Ben' });
    const roles = { 'tx@': BECOMES.OUT, note: BECOMES.SENTENCES };
    const done = await convert(files, {
      from: 'eaf',
      to: 'flextext',
      choices: changed(first, { roles }),
    });
    expect(textOf(done)).toContain('mira');
    // A new name typed for a speaker no longer there is still refused.
    await expect(
      convert(files, {
        from: 'eaf',
        to: 'flextext',
        choices: changed(first, { roles, speakers: { Ana: 'Ana López' } }),
      }),
    ).rejects.toThrow(/there is no "Ana"/);
  });

  it('eaf: a bare tier name two tiers share is refused naming both (H-CLI-7)', async () => {
    const file = (name, ftParent) => ({
      name,
      bytes: strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>ko</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="tx"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="w1" ANNOTATION_REF="a1"><ANNOTATION_VALUE>ko</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="${ftParent}"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="f1" ANNOTATION_REF="${ftParent === 'tx' ? 'a1' : 'w1'}"><ANNOTATION_VALUE>go</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`),
    });
    const files = [file('h1.eaf', 'tx'), file('h2.eaf', 'wd')];
    await expect(
      describe(files, { from: 'eaf', choices: { roles: { value: { ft: BECOMES.ON_SENTENCE } } } }),
    ).rejects.toThrow(/"ft" could be any of "tx > ft \(Symbolic_Association\)", "tx > wd > ft/);
  });

  it('eaf: a sentence tier of ids is made of its words, its line kept as a field', async () => {
    const slot = (i, ms) => `<TIME_SLOT TIME_SLOT_ID="t${i}" TIME_VALUE="${ms}"/>`;
    const aligned = (id, a, b, v) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="t${a}" TIME_SLOT_REF2="t${b}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
    const files = [
      {
        name: 'k.eaf',
        bytes: strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slot(1, 0)}${slot(2, 300)}${slot(3, 600)}${slot(4, 1000)}</TIME_ORDER>
<TIER TIER_ID="ref" LINGUISTIC_TYPE_REF="ref">${aligned('r1', 1, 4, 'k01')}</TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="wd" PARENT_REF="ref">${aligned('w1', 1, 2, 'ko')}${aligned('w2', 2, 3, 'lotupa')}${aligned('w3', 3, 4, 'seri')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="ref" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="wd" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
</ANNOTATION_DOCUMENT>`),
      },
    ];
    const first = await describe(files, { from: 'eaf' });
    const [ref, wd] = Object.keys(first.choices.roles.value);
    const roles = { roles: { value: { [ref]: BECOMES.SENTENCES, [wd]: BECOMES.WORDS } } };
    const described = await describe(files, { from: 'eaf', choices: roles });
    expect(described.choices.textFrom).toBeUndefined();
    expect((await describe(files, { from: 'eaf', choices: described.choices })).choices).toEqual(
      described.choices,
    );
    // The words are not found in the line, so the sentence is made of them.
    const out = await convert(files, { from: 'eaf', to: 'plaintext', choices: roles });
    expect(textOf(out)).toMatch(/ko\s+lotupa\s+seri/);
    // The ids are kept as a sentence field, named after their tier unless
    // fieldNames names it otherwise.
    expect(textOf(out)).toContain('k01');
    expect(described.choices.fieldNames.value[ref]).toBe('ref');
    const renamed = await convert(files, {
      from: 'eaf',
      to: 'elan',
      choices: changed(described, { fieldNames: { [ref]: 'kept id' } }),
    });
    expect(textOf(renamed)).toContain('TIER_ID="kept id"');
  });

  it('srt: no recording name, under a name of its own', async () => {
    const plain = await imported('srt', [srt()], {});
    const named = await imported('srt', [srt()], {
      name: { value: 'Shore' },
      recordMediaName: { value: false },
    });
    expect(plain.snap.name).toBe('ELAN corpus');
    expect(named.snap.name).toBe('Shore');
  });

  it('native: the archive under another name', async () => {
    const archive = await convert(ALL().srt, { from: 'srt', to: 'plaid-igt-json' });
    const described = await describe(archive.files, { from: 'native' });
    expect(described.choices.name.value).toBe('ELAN corpus');
    const renamed = await imported('native', archive.files, { name: { value: 'Shore' } });
    expect(renamed.snap.name).toBe('Shore');
  });

  const entriesOf = (snap) =>
    snap.vocabularies[0].items.map((it) => [it.form, it.metadata?.gloss, it.metadata?.morphType]);

  it("lexicon: morph types in the app's own spelling, and a repeated form left out", async () => {
    const plain = await imported('lexicon', [lexiconTsv()], {});
    const entries = entriesOf(plain.snap);
    // The form without its marker, which the morph type says instead.
    expect(entries).toContainEqual(['ka', 'PL', 'suffix']);
    expect(entries).toContainEqual(['ilo', 'big', 'bound root']);
    expect(entries.filter(([form]) => form === 'tami')).toHaveLength(1);
    expect(plain.notes).toEqual([expect.stringMatching(/6 entries added, 0 filled in, 1 row/)]);
  });

  it('lexicon: a repeated form added as an entry of its own, and a column not read', async () => {
    const described = await describe([lexiconTsv()], { from: 'lexicon' });
    expect(described.choices.columns.value).toEqual({
      0: FORM,
      1: 'gloss',
      2: 'pos',
      3: 'morphType',
    });
    const more = await imported(
      'lexicon',
      [lexiconTsv()],
      changed(described, { conflict: 'new', columns: { 3: IGNORE } }),
    );
    const entries = entriesOf(more.snap);
    expect(entries.filter(([form]) => form === 'tami')).toHaveLength(2);
    // Only the suffix, whose marker says what it is.
    expect(entries.filter(([, , type]) => type)).toEqual([['ka', 'PL', 'suffix']]);
  });

  it('lexicon: an example column and its translation go onto the entry', async () => {
    const table = {
      name: 'words.tsv',
      bytes: new TextEncoder().encode('Form\tGloss\tExample\tNote\nkai\teat\tkai ni\tI eat\n'),
    };
    const described = await describe([table], { from: 'lexicon' });
    expect(described.choices.columns.value).toEqual({ 0: FORM, 1: 'gloss', 2: EXAMPLE, 3: IGNORE });
    const { snap } = await imported(
      'lexicon',
      [table],
      changed(described, { columns: { 3: EXAMPLE_TRANSLATION } }),
    );
    expect(snap.vocabularies[0].items[0].metadata).toEqual({
      gloss: 'eat',
      examples: [{ text: 'kai ni', translation: 'I eat' }],
    });
  });

  it('lexicon: starting a row lower reads the columns there', async () => {
    const described = await describe([lexiconTsv()], {
      from: 'lexicon',
      choices: { skip: { value: 1 } },
    });
    // That row is data, so nothing names the columns and they go in order.
    expect(described.choices.header.value).toBe(false);
    expect(described.choices.columns.value[0]).toBe(FORM);
  });
});

group('options in words', () => {
  // Options whose values are the code's own are labelled in the words the
  // app's import screens use. Options that are the files' own data (a
  // tier, a column, a writing system) are not checked here.
  const options = (choice) => [
    ...(choice.options ?? []),
    ...(choice.items ?? []).flatMap((i) => i.options ?? []),
  ];
  // A label made as a message is words the catalogs hold. A CLDF scope's
  // word is its value ("Sentence"), so the text alone cannot tell.
  const unlabelled = (choice) =>
    options(choice)
      .filter((o) => !isMessage(o.label))
      .map((o) => o.value);
  const sameAsValue = (choice) =>
    options(choice)
      .filter((o) => formatMessage(o.label) === String(o.value))
      .map((o) => o.value);

  it('labels every ELAN role, CLDF scope and lexicon policy in words, not by its value', async () => {
    const elan = (await describe([eaf(), wav()], { from: 'eaf', choices: answered('eaf') }))
      .choices;
    const table = (await describe([lexiconTsv()], { from: 'lexicon' })).choices;
    const corpus = (await describe([cldf('lake-cldf.zip', { speaker: true })], { from: 'cldf' }))
      .choices;
    const coded = {
      roles: elan.roles,
      glossScope: corpus.glossScope,
      columns: corpus.columns,
      enrich: table.enrich,
      conflict: table.conflict,
      ambiguous: table.ambiguous,
    };
    for (const [id, choice] of Object.entries(coded)) {
      expect(options(choice).length, id).toBeGreaterThan(0);
      expect(unlabelled(choice), id).toEqual([]);
    }
    for (const id of ['roles', 'glossScope', 'enrich', 'conflict', 'ambiguous']) {
      expect(sameAsValue(coded[id]), id).toEqual([]);
    }
    // Unassigned first, then every role.
    expect(elan.roles.items[0].options.map((o) => o.value)).toEqual([
      null,
      ...Object.values(BECOMES),
    ]);
    expect(
      formatMessage(elan.roles.items[0].options.find((o) => o.value === BECOMES.ON_SENTENCE).label),
    ).toBe('Sentence Field');
    // No answer for time alignment alone (the owner's ruling of 2026-12-20).
    expect(elan.roles.items[0].options.map((o) => o.value)).not.toContain('alignment');
  });

  it("each loss report target's counts is the sentence its own sentence ends with", async () => {
    const out = await convert([eaf(), wav()], {
      from: 'eaf',
      to: 'flextext',
      choices: answered('eaf'),
    });
    const [target] = out.losses.targets;
    const counts = formatMessage(target.counts);
    expect(counts).toMatch(/^Of the \d+ kinds of data read from these files, this format keeps/);
    expect(formatMessage(target.sentence).endsWith(` ${counts}`)).toBe(true);
  });
});
