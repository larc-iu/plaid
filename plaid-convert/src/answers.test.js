import { describe as group, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { convert as convertWith, describe as describeWith } from './convert.js';
import { uuidv7 } from './client/ids.js';
import { ChoiceError } from './choices.js';
import { answered, ALL } from '../test/fixtures.js';
import { BECOMES } from './igt/import/elan/settings.js';

// The package takes the ids and the time from its caller: these give
// fresh ids and one fixed time, as the converter's tool gives fresh ids
// and now.
const given = (options) => ({ mint: uuidv7, exportedAt: '2026-12-10T12:00:00.000Z', ...options });
const convert = (inputs, options) => convertWith(inputs, given(options));
const describe = (inputs, options) => describeWith(inputs, given(options));

// How answers are read back: in the items' order whatever the keys' order,
// each one kept or refused, and the names core refuses said before a conversion is tried (REV-CONV3).

/** A TextGrid of interval tiers given as [name, [[beginMs, endMs, text], ...]]. */
const textGrid = (tiers) => {
  const s = (ms) => String(ms / 1000);
  const item = (n, label, ivs) =>
    [
      `    item [${n}]:`,
      '        class = "IntervalTier" ',
      `        name = "${label}" `,
      '        xmin = 0 ',
      '        xmax = 4 ',
      `        intervals: size = ${ivs.length} `,
      ...ivs.flatMap((iv, i) => [
        `        intervals [${i + 1}]:`,
        `            xmin = ${s(iv[0])} `,
        `            xmax = ${s(iv[1])} `,
        `            text = "${iv[2]}" `,
      ]),
    ].join('\n');
  const text = [
    'File type = "ooTextFile"',
    'Object class = "TextGrid"',
    '',
    'xmin = 0 ',
    'xmax = 4 ',
    'tiers? <exists> ',
    `size = ${tiers.length} `,
    'item []: ',
    ...tiers.map(([label, ivs], i) => item(i + 1, label, ivs)),
    '',
  ].join('\n');
  return { name: 'g.TextGrid', bytes: strToU8(text) };
};

const keyOf = (described, start) =>
  Object.keys(described.choices.roles.value).find((k) => k.startsWith(start));

group('TextGrid sentences', () => {
  // t1 holds one value, t2 the sentences, and t3 is on t2's very times.
  const files = [
    textGrid([
      [
        't1',
        [
          [0, 1000, 'a'],
          [1000, 4000, ''],
        ],
      ],
      [
        't2',
        [
          [0, 2000, 'a'],
          [2000, 4000, 'b'],
        ],
      ],
      [
        't3',
        [
          [0, 2000, 'c'],
          [2000, 4000, 'd'],
        ],
      ],
    ]),
  ];

  it('keeps an explicit off when another tier is picked for the sentences', async () => {
    const first = await describe(files, { from: 'textgrid' });
    const [t1, t3] = [
      keyOf(first, 't1'),
      Object.keys(first.choices.roles.value).find((k) => k.includes('t3')),
    ];
    // Nothing is guessed: every tier with intervals starts not chosen.
    expect(first.choices.roles.value[t1]).toBeNull();
    const pick = await describe(files, {
      from: 'textgrid',
      choices: { roles: { value: { [t3]: BECOMES.SENTENCES } } },
    });
    expect(Object.values(pick.choices.roles.value)).not.toContain(undefined);
    const kept = await describe(files, {
      from: 'textgrid',
      choices: { roles: { value: { [t3]: BECOMES.SENTENCES, [t1]: BECOMES.OUT } } },
    });
    expect(kept.choices.roles.value[t1]).toBe(BECOMES.OUT);
    expect(kept.choices.roles.value[t3]).toBe(BECOMES.SENTENCES);
    // The same answers in the other key order give the same.
    const reversed = await describe(files, {
      from: 'textgrid',
      choices: { roles: { value: { [t1]: BECOMES.OUT, [t3]: BECOMES.SENTENCES } } },
    });
    expect(reversed.choices).toEqual(kept.choices);
  });
});

group('answers the screens cannot give', () => {
  it('refuses the prototype names as choices', async () => {
    for (const json of [
      '{"__proto__": {"value": 1}}',
      '{"constructor": {"value": 1}}',
      '{"toString": {"value": 1}}',
    ]) {
      await expect(describe(ALL().srt, { from: 'srt', choices: JSON.parse(json) })).rejects.toThrow(
        ChoiceError,
      );
    }
  });

  it('refuses the sub-header of a table that has none', async () => {
    const d = await describe(ALL().lexicon, { from: 'lexicon' });
    expect('subHeader' in d.choices).toBe(false);
    await expect(
      describe(ALL().lexicon, { from: 'lexicon', choices: { subHeader: { value: true } } }),
    ).rejects.toThrow(/has no choice "subHeader"/);
  });

  it('names a CLDF column only while it is imported', async () => {
    const zip = unzipSync(ALL().cldf[0].bytes);
    const meta = JSON.parse(strFromU8(zip['cldf-metadata.json']));
    meta.tables[0].tableSchema.columns.push({ name: 'Speaker', datatype: 'string' });
    const csv = strFromU8(zip['examples.csv'])
      .split('\r\n')
      .map((l, i) => (!l ? l : i === 0 ? `${l},Speaker` : `${l},spk`))
      .join('\r\n');
    const files = [
      {
        name: 'lake.zip',
        bytes: zipSync({
          ...zip,
          'cldf-metadata.json': strToU8(JSON.stringify(meta)),
          'examples.csv': strToU8(csv),
        }),
      },
    ];
    const d = await describe(files, { from: 'cldf' });
    expect(d.choices.columns.value).toEqual({ Speaker: 'off' });
    expect(d.choices.columnNames.value).toEqual({});
    await expect(
      describe(files, { from: 'cldf', choices: { columnNames: { value: { Speaker: 'Who' } } } }),
    ).rejects.toThrow(/there is no "Speaker"/);
    const on = await describe(files, {
      from: 'cldf',
      choices: {
        columns: { value: { Speaker: 'Sentence' } },
        columnNames: { value: { Speaker: 'Who' } },
      },
    });
    expect(on.choices.columnNames.value).toEqual({ Speaker: 'Who' });
  });
});

group('two annotation files of one name', () => {
  it('are refused before converting, so the second never replaces the first (L4)', async () => {
    const [file] = ALL().eaf;
    await expect(
      describe([file, { ...file }], { from: 'eaf', choices: answered('eaf', {}) }),
    ).rejects.toThrow(/Two annotation files are named/);
  });
});

group('names core refuses', () => {
  for (const [what, choices] of [
    ['an invisible project name', { name: { value: '​' } }],
    ['a project name past 500 characters', { name: { value: 'x'.repeat(501) } }],
    ['a field name past 500 characters', { fieldNames: { value: { 'ft@': 'f'.repeat(600) } } }],
  ]) {
    it(`says ${what} before converting`, async () => {
      const d = await describe(ALL().eaf, { from: 'eaf', choices: answered('eaf', choices) });
      expect(d.problems).toEqual([expect.stringMatching(/Name (cannot be blank|is too long)/)]);
      await expect(
        convert(ALL().eaf, { from: 'eaf', to: 'elan', choices: answered('eaf', choices) }),
      ).rejects.toThrow(ChoiceError);
    });
  }
});

group('a File', () => {
  it('is read by its class, even where it has a bytes() method', async () => {
    const file = new File([ALL().srt[0].bytes], 'lake.srt');
    // As File.prototype.bytes is in Node and in browsers.
    Object.defineProperty(file, 'bytes', { value: async () => new Uint8Array(0) });
    const d = await describe([file], { from: 'srt' });
    expect(d.problems).toEqual([]);
    const out = await convert([file], { from: 'srt', to: 'vtt' });
    expect(out.files[0].bytes.length).toBeGreaterThan(0);
  });
});
