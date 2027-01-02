import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  convert as convertWith,
  EXPORTS,
  exportReads,
  importWithoutServer as importWithoutServerWith,
  listFormats,
} from '../src/convert.js';
import { uuidv7 } from '../src/client/ids.js';
import { IMPORTS, readSource, reviewSource } from '../src/importers.js';
import { english } from './english.js';
import { answered, ALL, eaf, srt, wav } from './fixtures.js';
import { eafXml } from './elanOutcomes.js';
import { readEaf } from '../src/igt/import/elan/readEaf.js';
import { validateExport } from '../../plaid-igt/e2e/fidelity/validators.mjs';
import { snapshotOfReads } from '../src/igt/fidelity/snapshotReads.js';
import { diffSnapshots } from '../../plaid-igt/src/test/fidelity/compare.js';
import { expectRoundTrip } from '../../plaid-igt/src/test/fidelity/expect/index.js';
import nativeList from '../src/igt/fidelity/formats/native.js';
import { IMPORT_STAMP_KEYS } from '../src/igt/import/stamps.js';

// The package takes the ids and the time from its caller: these give
// fresh ids and one fixed time, as the converter's tool gives fresh ids
// and now.
const given = (options) => ({ mint: uuidv7, exportedAt: '2026-12-10T12:00:00.000Z', ...options });
const convert = (inputs, options) => convertWith(inputs, given(options));
const importWithoutServer = (inputs, options) => importWithoutServerWith(inputs, given(options));

const entries = (file) =>
  file.bytes[0] === 0x50 && file.bytes[1] === 0x4b
    ? Object.fromEntries(Object.entries(unzipSync(file.bytes)))
    : { [file.name]: file.bytes };
const texts = (file) =>
  Object.fromEntries(
    Object.entries(entries(file))
      .filter(([p]) => !/\.wav$/i.test(p))
      .map(([p, b]) => [p, strFromU8(b)]),
  );

// A CLDF dataset with one example, its Primary_Text blank.
const noPrimaryText = () => {
  const [file] = ALL().cldf;
  const zip = unzipSync(file.bytes);
  const path = Object.keys(zip).find((p) => /examples\.csv$/.test(p));
  const [head, first] = strFromU8(zip[path]).split('\n');
  const at = head.split(',').indexOf('Primary_Text');
  const cells = first.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((c) => c.replace(/,$/, ''));
  cells[at] = '';
  zip[path] = strToU8(`${head}\n${cells.slice(0, head.split(',').length).join(',')}\n`);
  return [{ name: file.name, bytes: zipSync(zip) }];
};

let scratch;
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'plaid-convert-'));
});
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

// The sources with times. A format of times is refused for the others.
const TIMED_SOURCES = new Set(['eaf', 'textgrid', 'srt', 'vtt']);
const TIMED_TARGETS = new Set(['textgrid', 'srt', 'vtt']);
// A word list holds no text, so only the archive takes it.
const TARGETS = (from) =>
  from === 'lexicon'
    ? ['plaid-igt-json']
    : Object.keys(EXPORTS).filter((to) => TIMED_SOURCES.has(from) || !TIMED_TARGETS.has(to));

describe('every made-up input converts to every format that can take it', () => {
  for (const [from, files] of Object.entries(ALL())) {
    for (const to of TARGETS(from)) {
      it(`${from} to ${to}`, async () => {
        const out = await convert(files, { from, to, choices: answered(from) });
        expect(out.files).toHaveLength(1);
        // The format's own validator, where there is one (an XSD or RELAX NG
        // schema through xmllint, pycldf), skipped where the tool is missing
        // unless PLAID_VALIDATORS_REQUIRED says otherwise. The LaTeX book is
        // compiled only in the nightly fidelity run.
        if (to !== 'latex') {
          const [file] = out.files;
          const results = await validateExport(scratch, `${from}-${to}`, to, {
            bytes: file.bytes,
            filename: file.name,
          });
          expect(results.filter((r) => r.state === 'fail')).toEqual([]);
        }
      }, 60_000);
    }
  }

  for (const from of ['flextext', 'fwbackup', 'cldf']) {
    for (const to of TIMED_TARGETS) {
      it(`refuses ${from} to ${to}, a format of times, since nothing in it is timed`, async () => {
        await expect(convert(ALL()[from], { from, to, choices: answered(from) })).rejects.toThrow(
          /nothing read from these files is timed/,
        );
      });
    }
  }

  it('names an unknown format and a file the format does not read', async () => {
    await expect(convert([srt()], { from: 'srt', to: 'docx' })).rejects.toThrow(
      /Unknown output format "docx"/,
    );
    await expect(convert([srt()], { from: 'toolbox', to: 'vtt' })).rejects.toThrow(
      /Unknown input format "toolbox"/,
    );
    await expect(convert([eaf()], { from: 'srt', to: 'vtt' })).rejects.toThrow(
      /"srt" reads \.srt files, and none of these is one: lake\.eaf/,
    );
  });
});

describe('what a conversion carries', () => {
  it('carries an ELAN corpus into FLEx with its words, morphemes and times', async () => {
    const out = await convert([eaf(), wav()], {
      from: 'eaf',
      to: 'flextext',
      choices: answered('eaf'),
    });
    const xml = Object.values(texts(out.files[0])).find((t) => t.includes('<document'));
    for (const form of ['tamika', 'tami', 'ka', 'sawé']) expect(xml).toContain(`>${form}</item>`);
    expect(xml).toContain('begin-time-offset="2900" end-time-offset="3800"');
    // The tiers name the fields ("ge", "ft"), and a field FLEx has no item
    // for goes as a note: the review screen is where a person renames them.
    expect(xml).toContain('>The fish swim.</item>');
  });

  it('brings a FLEx text back to FLEx with its glosses, POS and morph types', async () => {
    const out = await convert(ALL().flextext, { from: 'flextext', to: 'flextext' });
    const xml = Object.values(texts(out.files[0])).find((t) => t.includes('<document'));
    expect(xml).toContain('<item type="gls" lang="en">fish</item>');
    // The second analysis language's gloss too.
    expect(xml).toContain('<item type="gls" lang="fr">poisson</item>');
    expect(xml).toContain('<item type="pos" lang="en">n</item>');
    expect(xml).toContain('<morph type="suffix">');
  });

  // The export's sentences, words and morphemes, which an ELAN file read
  // back does not state.
  const SENTENCES = {
    roles: {
      value: {
        Sentence: 'sentences',
        Word: 'words',
        Morph: 'morphemes',
        // Under the morphemes, which no preset assigns (2026-12-21).
        'Gloss (en) (morpheme)': 'onMorpheme',
        'Gloss (fr)': 'onMorpheme',
        'POS (morpheme)': 'onMorpheme',
      },
    },
  };

  it('gives a text with no times placeholder times in ELAN, and reads them back as none', async () => {
    const out = await convert(ALL().flextext, { from: 'flextext', to: 'elan' });
    const xml = Object.values(texts(out.files[0])).find((t) => t.includes('ANNOTATION_DOCUMENT'));
    expect(xml).toContain('<PROPERTY NAME="plaid-igt:placeholderTimes">true</PROPERTY>');
    expect(xml).toContain('<TIME_SLOT TIME_SLOT_ID="ts1" TIME_VALUE="0"/>');
    expect(xml).toContain('<TIME_SLOT TIME_SLOT_ID="ts2" TIME_VALUE="2000"/>');
    expect(xml).not.toMatch(/<TIME_SLOT TIME_SLOT_ID="ts\d+"\/>/);
    expect(english(out.warnings).filter((w) => /placeholder times/.test(w))).toEqual([
      '1 document has no times. Its sentences were given placeholder times of 2 seconds each.',
    ]);
    // Through ELAN and back: still no time anywhere, and the mark is no field.
    const back = await importWithoutServer(
      [{ name: 'lake.eaf', bytes: new TextEncoder().encode(xml) }],
      { from: 'eaf', choices: SENTENCES },
    );
    const [doc] = (await snapshotOfReads(back.reads)).documents;
    expect(doc.tokens.filter((t) => t.layer === 'token:time-alignment')).toEqual([]);
    expect(doc.tokens.filter((t) => t.layer === 'token:sentence').length).toBeGreaterThan(1);
    expect(Object.keys(doc.metadata)).not.toContain('plaid-igt:placeholderTimes');
    expect(
      english(back.warnings).filter((w) => /still the placeholders a Plaid export gave it/.test(w)),
    ).toEqual([
      "The file's times are all still the placeholders a Plaid export gave it, so no time alignment is imported.",
    ]);
  });

  it('warns once of the documents given placeholder times, with their count', async () => {
    const out = await convert(ALL().flextext, { from: 'flextext', to: 'elan' });
    const xml = Object.values(texts(out.files[0])).find((t) => t.includes('ANNOTATION_DOCUMENT'));
    // Three copies of one file: two keep the mark, and one without it is
    // read with its times as real.
    const copy = (name, marked) => ({
      name: `${name}.eaf`,
      bytes: new TextEncoder().encode(
        xml
          .replace('>The lake</PROPERTY>', `>${name}</PROPERTY>`)
          .replace(
            marked ? /^$/ : /\n *<PROPERTY NAME="plaid-igt:placeholderTimes">true<\/PROPERTY>/,
            '',
          ),
      ),
    });
    const files = [copy('Uno', true), copy('Dos', false), copy('Tres', true)];
    const again = await convert(files, { from: 'eaf', to: 'elan', choices: SENTENCES });
    const said = english(again.warnings);
    expect(said.filter((w) => /have no times|has no times/.test(w))).toEqual([
      '2 documents have no times. Their sentences were given placeholder times of 2 seconds each.',
    ]);
    // Said once for both marked files: the build gives its documents'
    // losses one line for each kind (lossLines).
    expect(said.filter((w) => /still the placeholders a Plaid export gave it/.test(w))).toEqual([
      "Uno, Tres: The file's times are all still the placeholders a Plaid export gave it, so no time alignment is imported.",
    ]);
    const written = texts(again.files[0]);
    const marked = Object.entries(written)
      .filter(([, t]) => t.includes('plaid-igt:placeholderTimes'))
      .map(([p]) => p)
      .sort();
    expect(marked).toEqual(['documents/Tres.eaf', 'documents/Uno.eaf']);
  });

  it('carries decomposed and astral letters through, composed as core stores them', async () => {
    const out = await convert([eaf(), wav()], {
      from: 'eaf',
      to: 'elan',
      choices: answered('eaf'),
    });
    const xml = Object.values(texts(out.files[0])).find((t) => t.includes('ANNOTATION_DOCUMENT'));
    const composed = `p${String.fromCodePoint(0xe9)}ta`;
    expect(xml).toContain(composed);
    expect(xml).not.toContain(`pe${String.fromCodePoint(0x301)}ta`);
    expect(xml).toContain(`${String.fromCodePoint(0x10330)}ka`);
  });

  it('names the document of each warning where there are several, and none where there is one', async () => {
    const cues = '1\n00:00:01,000 --> 00:00:04,000\nuno\n\n2\n00:00:02,500 --> 00:00:06,000\ndos\n';
    const file = (name) => ({ name, bytes: new TextEncoder().encode(cues) });
    const overlap = (out) => english(out.warnings).filter((w) => /overlaps/.test(w));
    const one = await convert([file('Uno.srt')], { from: 'srt', to: 'vtt' });
    expect(overlap(one)).toEqual([expect.stringMatching(/^Utterance 2 overlaps/)]);
    const two = await convert([file('Uno.srt'), file('Dos.srt')], { from: 'srt', to: 'vtt' });
    const [said, ...more] = overlap(two);
    expect(more).toEqual([]);
    expect(said).toMatch(/^(Uno, Dos|Dos, Uno): Utterance 2 overlaps/);
  });

  it('says which recordings of a FLEx text are over the size limit, and which none names', async () => {
    const files = [
      ...ALL().fwbackup.filter((f) => !/\.wav$/i.test(f.name)),
      { name: 'stray.wav', bytes: wav('stray.wav').bytes },
    ];
    const source = await readSource('fwbackup', files);
    // The text as one FLEx timed against a recording.
    const named = 'lake.wav';
    source.value.build.documents[0].mediaName = named;
    source.value.media.push(new File([new Uint8Array(20_000_000)], named));
    const review = reviewSource(source, { limits: { mediaFileBytes: 10_000_000 }, mint: uuidv7 });
    expect(english(review.notes)).toEqual(
      expect.arrayContaining([
        `Over the 10 MB limit, and left out: ${named}`,
        'No file names these recordings: stray.wav',
      ]),
    );
  });

  it('says a general warning of a CLDF dataset once', async () => {
    const out = await convert(noPrimaryText(), { from: 'cldf', to: 'flextext' });
    expect(english(out.warnings).filter((w) => /Primary_Text/.test(w))).toHaveLength(1);
  });

  it('leaves a file beside the .eaf that is no recording out, such as ELAN’s .pfsx, and says so', async () => {
    const pfsx = { name: 'lake.pfsx', bytes: new TextEncoder().encode('<preferences/>') };
    const out = await convert([eaf(), pfsx], {
      from: 'eaf',
      to: 'elan',
      choices: answered('eaf'),
    });
    expect(out.files).toHaveLength(1);
    expect(english(out.notes)).toContain('Not read: lake.pfsx');
  });

  it('converts a document with recordings only a browser can mix with none, and says so', async () => {
    const out = await convert(
      [eaf('lake.eaf', { media: ['left.wav', 'right.wav'] }), wav('left.wav'), wav('right.wav')],
      { from: 'eaf', to: 'elan', choices: answered('eaf') },
    );
    expect(english(out.notes)).toEqual(
      expect.arrayContaining([expect.stringMatching(/names 2 recordings, which only a browser/)]),
    );
    expect(english(out.warnings)).toEqual(
      expect.arrayContaining([expect.stringMatching(/imported without media/)]),
    );
    expect(Object.keys(entries(out.files[0])).some((p) => /\.wav$/i.test(p))).toBe(false);
  });

  it('keeps the recording chosen of several, byte for byte', async () => {
    const right = wav('right.wav', 5);
    const out = await convert(
      [eaf('lake.eaf', { media: ['left.wav', 'right.wav'] }), wav('left.wav'), right],
      {
        from: 'eaf',
        to: 'elan',
        choices: answered('eaf', { recordings: { value: { 'lake.eaf': 'right.wav' } } }),
      },
    );
    const stored = Object.entries(entries(out.files[0])).filter(([p]) => /\.wav$/i.test(p));
    expect(stored).toHaveLength(1);
    expect(stored[0][1]).toEqual(right.bytes);
    expect(english(out.warnings)).toEqual(
      expect.arrayContaining([expect.stringMatching(/Its recording is the one chosen/)]),
    );
  });

  it('says nothing lost of an orthography ELAN keeps as a tier, as the list of losses does (H-CLI-5)', async () => {
    const speaker = (p, at) => [
      { id: `tx@${p}`, anns: [[`${p}1`, 'melo', at, at + 900]] },
      { id: `wd@${p}`, type: 'sub', parent: `tx@${p}`, anns: [[`${p}2`, 'melo', `${p}1`]] },
      { id: `or@${p}`, type: 'assoc', parent: `wd@${p}`, anns: [[`${p}3`, 'MELO', `${p}2`]] },
      { id: `ps@${p}`, type: 'assoc', parent: `wd@${p}`, anns: [[`${p}4`, 'n', `${p}2`]] },
    ];
    const xml = eafXml([...speaker('Ana', 0), ...speaker('Ben', 1000)], {
      sub: 'Symbolic_Subdivision',
      assoc: 'Symbolic_Association',
    });
    const files = [{ name: 'a.eaf', bytes: strToU8(xml) }];
    const choices = {
      roles: { value: { 'tx@': 'sentences', 'wd@': 'words', 'or@': 'spelling', 'ps@': 'onWord' } },
    };
    const orthographies = ({ targets: [t] }) =>
      [...t.lost, ...t.dropped].map((f) => f.id).filter((id) => /orthography/i.test(id));
    const out = await convert(files, { from: 'eaf', to: 'elan', choices });
    expect(out.losses.features.map((f) => f.id)).toContain('layers.orthography');
    expect(orthographies(out.losses)).toEqual([]);
    // An orthography the export leaves out is lost, and said.
    const without = await convert(files, {
      from: 'eaf',
      to: 'elan',
      choices,
      options: { orthographies: [] },
    });
    expect(orthographies(without.losses)).toContain('layers.orthography');
  });

  it('takes the times of words from ELAN to TextGrid and back to ELAN', async () => {
    // Two speakers who talk at once. Ana's first "pa" loses its time, which
    // overlaps that of "mi", so a TextGrid cannot hold that of the second, and
    // no word of her last sentence has one. Ben's sentence has characters that
    // XML and Praat each write in their own way, and right-to-left text.
    const speaker = (p, tx, wt) => [
      { id: `tx@${p}`, anns: tx },
      { id: `wd@${p}`, type: 'incl', parent: `tx@${p}`, anns: wt },
    ];
    const xml = eafXml(
      [
        ...speaker(
          'Ana',
          [
            ['a1', 'mi pa, pa to', 1000, 4000],
            ['a2', 'ka', 5000, 6000],
          ],
          [
            ['a3', 'mi', 1200, 1500],
            ['a4', 'pa', 1400, 1900],
            ['a5', 'pa', 2000, 2500],
            ['a6', 'to', 3000, 3500],
          ],
        ),
        ...speaker(
          'Ben',
          [['b1', 'R&amp;D &quot;שלום&quot; &lt;so&gt;', 2000, 5500]],
          [
            ['b3', 'R', 2000, 2400],
            ['b4', 'D', 2400, 2600],
            ['b5', 'שלום', 3000, 3600],
            ['b6', 'so', 4000, 5500],
          ],
        ),
      ],
      { incl: 'Included_In' },
    );
    const roles = (value) => ({ roles: { value } });
    const grid = await convert([{ name: 'a.eaf', bytes: strToU8(xml) }], {
      from: 'eaf',
      to: 'textgrid',
      choices: roles({ 'tx@': 'sentences', 'wd@': 'words' }),
    });
    expect(english(grid.warnings).filter((w) => /word time/.test(w))).toEqual([
      '"a": 1 word time was left out, because an import would give it to another word of its sentence with the same text.',
    ]);
    const unpacked = (out, ending) =>
      Object.entries(entries(out.files[0]))
        .filter(([path]) => path.endsWith(ending))
        .map(([path, bytes]) => ({ name: basename(path), bytes }));
    const back = await convert(unpacked(grid, '.TextGrid'), {
      from: 'textgrid',
      to: 'elan',
      choices: roles({
        'Sentence@': 'sentences',
        'Segment@': 'out',
        'Words@': 'out',
        'Morphemes@': 'out',
      }),
    });
    const [eafBack] = unpacked(back, '.eaf');
    const read = readEaf(strFromU8(eafBack.bytes), eafBack.name);
    const words = read.tiers.filter((t) => /^Word@/.test(t.id)).flatMap((t) => t.annotations);
    const timeOf = new Map(read.wordTimes.map((t) => [t.word, [t.beginMs, t.endMs]]));
    expect(words.map((w) => [w.value, ...(timeOf.get(w.id) ?? [])])).toEqual([
      ['mi', 1200, 1500],
      ['pa'],
      ['pa'],
      ['to', 3000, 3500],
      ['ka'],
      ['R', 2000, 2400],
      ['D', 2400, 2600],
      ['שלום', 3000, 3600],
      ['so', 4000, 5500],
    ]);
  });

  it('carries the recording over to ELAN byte for byte', async () => {
    const recording = wav();
    const out = await convert([eaf(), recording], {
      from: 'eaf',
      to: 'elan',
      choices: answered('eaf'),
    });
    const files = entries(out.files[0]);
    const stored = Object.entries(files).find(([p]) => /\.wav$/i.test(p));
    expect(stored?.[1]).toEqual(recording.bytes);
    expect(strFromU8(Object.entries(files).find(([p]) => /\.eaf$/i.test(p))[1])).toContain(
      'MEDIA_DESCRIPTOR',
    );
  });

  it('carries a FieldWorks lexicon into LIFT, every entry', async () => {
    const out = await convert(ALL().fwbackup, { from: 'fwbackup', to: 'flextext' });
    const lift = Object.entries(texts(out.files[0])).find(([p]) => p.endsWith('.lift'))[1];
    expect(lift.match(/<entry /g)).toHaveLength(6);
    for (const form of ['tami', 'ka', 'nela', 'ilo', 'sawé', 'kolu']) expect(lift).toContain(form);
  });

  it('keeps the times from subtitles to subtitles', async () => {
    const out = await convert([srt()], { from: 'srt', to: 'vtt' });
    const vtt = Object.values(texts(out.files[0])).join('\n');
    expect(vtt).toContain('00:00:00.000 --> 00:00:01.500');
    expect(vtt).toContain('00:00:02.900 --> 00:00:03.800');
  });

  it('writes speakers to WebVTT and not to SubRip unless asked', async () => {
    const voiced = {
      name: 'talk.vtt',
      bytes: new TextEncoder().encode(
        'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\n<v Ana>hola\n\n00:00:02.000 --> 00:00:03.000\n<v Ben>qué tal\n',
      ),
    };
    const text = async (to, options) =>
      Object.values(texts((await convert([voiced], { from: 'vtt', to, options })).files[0])).join(
        '\n',
      );
    expect(await text('vtt')).toContain('<v Ana>hola');
    const srt = await text('srt');
    expect(srt).toContain('\nhola\n');
    expect(srt).not.toMatch(/Ana|Ben/);
    expect(await text('srt', { speaker: true })).toContain('\nAna: hola\n');
  });

  it("reports the import's progress, then the export's, then the loss report's", async () => {
    for (const from of ['eaf', 'fwbackup', 'cldf', 'flextext']) {
      const seen = [];
      await convert(ALL()[from], {
        from,
        to: 'plaintext',
        onProgress: (p) => seen.push(p),
        choices: answered(from),
      });
      expect(seen[0]).toEqual({ stage: 'import', phase: 'read' });
      const phases = new Set(seen.filter((p) => p.stage === 'import').map((p) => p.phase));
      // A plan is read as it stands and writes nothing, so reading is all
      // it reports.
      expect([...phases]).toEqual(['read']);
      const lastImport = seen.findLastIndex((p) => p.stage === 'import');
      expect(seen.slice(lastImport + 1, -1).every((p) => p.stage === 'export')).toBe(true);
      expect(seen.at(-2)).toMatchObject({ stage: 'export' });
      expect(seen.at(-1)).toEqual({ stage: 'losses' });
      // Each crosses to a page as it is.
      expect(structuredClone(seen)).toEqual(seen);
    }
  });

  it('reads File objects as a page hands them over, not only {name, bytes}', async () => {
    const asFile = ({ name, bytes }) => new File([bytes], name);
    const out = await convert([eaf(), wav()].map(asFile), {
      from: 'eaf',
      to: 'elan',
      choices: answered('eaf'),
    });
    const files = entries(out.files[0]);
    expect(Object.entries(files).find(([p]) => /\.wav$/i.test(p))?.[1]).toEqual(wav().bytes);
    expect(out.warnings).toEqual(
      (await convert([eaf(), wav()], { from: 'eaf', to: 'elan', choices: answered('eaf') }))
        .warnings,
    );
  });

  it('names the project after its input unless told', async () => {
    const out = await convert(ALL().cldf, {
      from: 'cldf',
      to: 'plaintext',
      choices: { name: { value: 'Shore' } },
    });
    expect(out.files[0].name).toMatch(/^Shore/);
  });

  it('lists every format with its direction', () => {
    const formats = Object.fromEntries(listFormats().map((f) => [f.id, f.direction]));
    expect(formats).toMatchObject({ eaf: 'in', elan: 'out', flextext: 'both', textgrid: 'both' });
  });

  it('names the table reader a word list, and says it makes a vocabulary and no texts', () => {
    const lexicon = listFormats().find((f) => f.id === 'lexicon');
    expect(lexicon).toEqual({
      id: 'lexicon',
      label: 'Word list (.tsv, .csv, .txt), into a vocabulary',
      direction: 'in',
    });
    expect(IMPORTS.lexicon.about).toBe(
      'Each row is one word or morpheme with its gloss. The result is a vocabulary in a Plaid IGT archive, not texts.',
    );
    expect(Object.keys(IMPORTS).filter((id) => IMPORTS[id].about)).toEqual(['lexicon']);
  });
});

// REV-PKGPURE S1: the read-back that measures a conversion's losses took no
// id source once ids were passed in, the missing one was taken for a
// refusal, and every report said what the loss list says instead.
describe('a conversion measures what its output reads back as', () => {
  it('eaf to elan', async () => {
    const [report] = (
      await convert(ALL().eaf, { from: 'eaf', to: 'elan', choices: answered('eaf') })
    ).losses.targets;
    expect(report.measured).toBe(true);
    expect(report.summary).toMatchObject({ changed: 12, dropped: 0 });
  });

  it('srt to vtt', async () => {
    const [report] = (await convert(ALL().srt, { from: 'srt', to: 'vtt' })).losses.targets;
    expect(report.measured).toBe(true);
    expect(report.summary).toMatchObject({ changed: 3, dropped: 0 });
  });

  it('throws a missing id source rather than reading it as a refusal', async () => {
    await expect(
      convertWith(ALL().srt, { from: 'srt', to: 'vtt', exportedAt: '2026-12-10T12:00:00.000Z' }),
    ).rejects.toThrow(TypeError);
  });
});

describe('an archive written with no server reads back as it was', () => {
  for (const [from, files] of Object.entries(ALL())) {
    it(`${from} through the Plaid IGT archive`, async () => {
      const named = { name: { value: 'Round trip' } };
      // Each a plan read as the project it makes, both by the same reader: this
      // tests the archive writer and the native planner, and the parity run
      // holds the reader to core.
      const first = await importWithoutServer(files, { from, choices: answered(from, named) });
      const archive = await exportReads(first.reads, 'plaid-igt-json', {
        exportedAt: new Date().toISOString(),
      });
      const second = await importWithoutServer(archive.files, { from: 'native', choices: named });
      const source = await snapshotOfReads(first.reads);
      // The import's own marks, which the archive leaves out by design
      // (IMPORT_STAMP_KEYS in plaid-igt/src/import/stamps.js).
      for (const d of source.documents) for (const k of IMPORT_STAMP_KEYS) delete d.metadata[k];
      const { expected, actual } = expectRoundTrip({
        list: nativeList,
        source,
        actual: await snapshotOfReads(second.reads),
        bare: null,
        sameCore: false,
      });
      expect(diffSnapshots(expected, actual, { limit: 20 })).toEqual([]);
    });
  }
});

describe('an archive that holds files of the project', () => {
  const at = { exportedAt: '2026-01-01T00:00:00.000Z' };
  const named = { name: { value: 'Files' } };
  const LISTED = [
    { id: 'f1', name: 'Notes.txt', type: 'text/plain', file: 'files/Notes.txt' },
    { id: 'f2', name: 'Notes.txt', type: 'text/plain', file: 'files/Notes (2).txt' },
    { id: 'f3', name: 'Gone.txt', type: 'text/plain', file: '../Gone.txt' },
  ];
  const withFiles = async () => {
    const out = await convert([eaf(), wav('lake.wav')], {
      from: 'eaf',
      to: 'plaid-igt-json',
      choices: answered('eaf', named),
      measure: false,
      ...at,
    });
    const zip = unzipSync(out.files[0].bytes);
    const manifest = JSON.parse(strFromU8(zip['project.json']));
    expect(manifest).not.toHaveProperty('files');
    expect(manifest.documents[0].mediaName).toBe('lake.wav');
    manifest.files = LISTED;
    manifest.documents[0].mediaName = 'Interview';
    zip['project.json'] = strToU8(JSON.stringify(manifest));
    zip['files/Notes.txt'] = strToU8('first');
    zip['files/Notes (2).txt'] = strToU8('second');
    return [{ name: 'a.zip', bytes: zipSync(zip) }];
  };

  it('gives them to an archive made from it, and says which one it does not hold', async () => {
    const out = await convert(await withFiles(), {
      from: 'native',
      to: 'plaid-igt-json',
      measure: false,
      ...at,
    });
    const zip = unzipSync(out.files[0].bytes);
    const manifest = JSON.parse(strFromU8(zip['project.json']));
    expect(manifest.files.map((f) => [f.name, f.type, f.file, strFromU8(zip[f.file])])).toEqual([
      ['Notes.txt', 'text/plain', 'files/Notes.txt', 'first'],
      ['Notes.txt', 'text/plain', 'files/Notes (2).txt', 'second'],
    ]);
    expect(manifest.documents[0].mediaName).toBe('Interview');
    expect(english(out.warnings)).toContain(
      '"Gone.txt" is listed in the archive but is not in it.',
    );
  });

  it('is told that another format has no place for them', async () => {
    const out = await convert(await withFiles(), { from: 'native', to: 'elan', ...at });
    expect(out.losses.features.map((f) => f.id)).toContain('files.present');
    const [report] = out.losses.targets;
    expect(JSON.stringify(report)).toContain('files.present');
  });
});

describe('an archive with a link whose label is off its list', () => {
  it('reads back with its list and the link as they were', async () => {
    const at = { exportedAt: '2026-01-01T00:00:00.000Z', measure: false };
    const named = { name: { value: 'Round trip' } };
    const toArchive = (files, from) =>
      convert(files, { from, to: 'plaid-igt-json', choices: answered(from, named), ...at });
    const read = (out) =>
      Object.fromEntries(
        Object.entries(unzipSync(out.files[0].bytes)).map(([p, b]) => [
          p,
          JSON.parse(strFromU8(b)),
        ]),
      );
    const archive = read(await toArchive([eaf()], 'eaf'));
    const manifest = archive['project.json'];
    const doc = archive['documents/lake.json'];
    const [first, second] = doc.sentences.map((s) => s.id);
    manifest.schema.sentenceLinks = { labels: ['variant of'] };
    doc.sentenceLinks = [{ id: 'link-1', source: second, target: first, label: 'echo of' }];
    const zipped = zipSync(
      Object.fromEntries(
        Object.entries(archive).map(([p, j]) => [p, strToU8(JSON.stringify(j, null, 2))]),
      ),
    );
    const back = read(await toArchive([{ name: 'a.zip', bytes: zipped }], 'native'));
    expect(back['project.json'].schema.sentenceLinks).toEqual({ labels: ['variant of'] });
    expect(back['documents/lake.json'].sentenceLinks.map((l) => l.label)).toEqual(['echo of']);
  });
});

describe('the command line', () => {
  it('converts a file in plain node from a fresh build, with no loader hooks', async () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    const outDir = join(scratch, 'dist');
    // The build as `npm run build` makes it, in a child process: inside the
    // test runner the config's own `import.meta.url` reads differently.
    await promisify(execFile)(
      process.execPath,
      [
        join(root, '../plaid-igt/node_modules/vite/bin/vite.js'),
        'build',
        '--config',
        join(root, 'vite.config.js'),
        '--outDir',
        outDir,
      ],
      { cwd: root },
    );
    const input = join(scratch, 'lake.srt');
    await writeFile(input, srt().bytes);
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(root, 'bin/plaid-convert.mjs'), 'srt', 'vtt', input, '--out', join(scratch, 'out')],
      { env: { ...process.env, PLAID_CONVERT_BUILD: join(outDir, 'plaid-convert.mjs') } },
    );
    const written = stdout.trim().split('\n').at(-1);
    expect(written).toMatch(/lake/);
    const zip = new Uint8Array(await readFile(written));
    expect(Object.values(texts({ name: written, bytes: zip })).join('\n')).toContain('WEBVTT');

    // `describe` prints the choices, and the file it printed, one value
    // changed, comes back with --choices.
    const run = (args) =>
      promisify(execFile)(process.execPath, [join(root, 'bin/plaid-convert.mjs'), ...args], {
        env: { ...process.env, PLAID_CONVERT_BUILD: join(outDir, 'plaid-convert.mjs') },
      });
    const described = JSON.parse((await run(['describe', 'srt', input])).stdout);
    // The command line's own default name, which describe reports.
    expect(described.choices.name.value).toBe('lake');
    expect(described.targets).toContain('vtt');
    // Through a pipe read late, describe's text of far over 64 KiB comes
    // whole (LOW-2).
    const many = join(scratch, 'many.eaf');
    const tier = (i) =>
      `<TIER TIER_ID="tier number ${i} with a long name" LINGUISTIC_TYPE_REF="top"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a${i}" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>v</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>`;
    await writeFile(
      many,
      `<?xml version="1.0" encoding="UTF-8"?><ANNOTATION_DOCUMENT><HEADER TIME_UNITS="milliseconds"/><TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="1000"/></TIME_ORDER>${Array.from({ length: 200 }, (_, i) => tier(i)).join('')}<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/></ANNOTATION_DOCUMENT>`,
    );
    const late = spawn(
      process.execPath,
      [join(root, 'bin/plaid-convert.mjs'), 'describe', 'eaf', many],
      {
        env: { ...process.env, PLAID_CONVERT_BUILD: join(outDir, 'plaid-convert.mjs') },
      },
    );
    late.stdout.pause();
    await new Promise((done) => setTimeout(done, 1000));
    const chunks = [];
    late.stdout.on('data', (c) => chunks.push(c));
    late.stdout.resume();
    await new Promise((done) => late.on('close', done));
    const piped = Buffer.concat(chunks).toString('utf8');
    expect(piped.length).toBeGreaterThan(65536);
    expect(JSON.parse(piped).choices.roles.items).toHaveLength(200);
    // `losses` prints the loss report for every target, as a table or as JSON,
    // and a conversion prints its own after the files it wrote.
    const table = (await run(['losses', 'srt', input])).stdout;
    expect(table).toMatch(
      /WebVTT subtitles \(\.vtt\): .*Of the \d+ kinds of data read from these files/,
    );
    expect(table).toMatch(
      /Plaid IGT archive \(\.zip\): Of the \d+ kinds of data read from these files/,
    );
    expect(table.trim().split('\n').at(-1)).toMatch(/^Only the \d+ kinds of data Plaid checks for/);
    const report = JSON.parse((await run(['losses', 'srt', input, '--json'])).stdout);
    expect(report.targets.map((t) => t.to)).toEqual(described.targets);
    const converted = await run(['srt', 'cldf', input, '--out', join(scratch, 'report')]);
    expect(converted.stderr).toMatch(/CLDF dataset \(\.zip\): .*Of the \d+ kinds/);
    expect(converted.stderr).toContain('time-aligned segments.');
    expect(converted.stderr).toMatch(/^ +in document lake$/m);
    const asJson = JSON.parse(
      (await run(['srt', 'cldf', input, '--out', join(scratch, 'json'), '--json'])).stdout,
    );
    expect(asJson.files).toHaveLength(1);
    expect(asJson.losses.targets.map((t) => t.to)).toEqual(['cldf']);
    const choicesFile = join(scratch, 'choices.json');
    // Given back unchanged, it converts to what no choices give, file name and all.
    await writeFile(choicesFile, JSON.stringify(described));
    const again = await run([
      'srt',
      'vtt',
      input,
      '--out',
      join(scratch, 'again'),
      '--choices',
      choicesFile,
    ]);
    const writtenAgain = again.stdout.trim().split('\n').at(-1);
    expect(basename(writtenAgain)).toBe(basename(written));
    expect(new Uint8Array(await readFile(writtenAgain)).length).toBe(zip.length);
    described.choices.name.value = 'Shore';
    await writeFile(choicesFile, JSON.stringify(described));
    const named = await run([
      'srt',
      'vtt',
      input,
      '--out',
      join(scratch, 'out'),
      '--choices',
      choicesFile,
    ]);
    expect(named.stdout.trim().split('\n').at(-1)).toMatch(/Shore/);
    // A choice not on offer, or no choices at all, is one line, not a stack trace.
    const refusal = async (args) => {
      const e = await run(args).catch((err) => err);
      expect(e.code).toBe(1);
      return e.stderr.trim();
    };
    await writeFile(choicesFile, JSON.stringify({ name: { value: 7 } }));
    expect(await refusal(['describe', 'srt', input, '--choices', choicesFile])).toBe(
      'plaid-convert: Choice "name": 7 is not text.',
    );
    for (const held of [{ choices: 5 }, null, 'hello', [1]]) {
      await writeFile(choicesFile, JSON.stringify(held));
      expect(await refusal(['describe', 'srt', input, '--choices', choicesFile])).toMatch(
        /^plaid-convert: .* holds no choices/,
      );
    }
    expect(
      await refusal(['describe', 'srt', input, '--choices', join(scratch, 'none.json')]),
    ).toMatch(/^plaid-convert: no such file/);
    expect(await refusal(['describe', 'srt', input, '--choices'])).toMatch(
      /^plaid-convert: --choices wants a file/,
    );
    // A choices file saved with a byte order mark, UTF-8 or UTF-16 as
    // Windows PowerShell 5.1 writes `>` (H-CLI-2).
    const text = JSON.stringify(described);
    const utf16 = new Uint8Array(2 + text.length * 2);
    utf16.set([0xff, 0xfe]);
    for (let i = 0; i < text.length; i += 1) {
      utf16[2 + 2 * i] = text.charCodeAt(i) & 0xff;
      utf16[3 + 2 * i] = text.charCodeAt(i) >> 8;
    }
    for (const bytes of [utf16, new Uint8Array([0xef, 0xbb, 0xbf, ...strToU8(text)])]) {
      await writeFile(choicesFile, bytes);
      const read = JSON.parse(
        (await run(['describe', 'srt', input, '--choices', choicesFile])).stdout,
      );
      expect(read.choices.name.value).toBe('Shore');
    }
    // A Plaid IGT archive keeps its project's name, whatever its file is
    // called (H-CLI-4).
    const archived = JSON.parse(
      (await run(['srt', 'plaid-igt-json', input, '--out', join(scratch, 'arch'), '--json']))
        .stdout,
    ).files[0];
    const renamed = join(scratch, 'session.zip');
    await writeFile(renamed, await readFile(archived));
    const fromArchive = JSON.parse((await run(['describe', 'native', renamed])).stdout);
    expect(fromArchive.choices.name.value).toBe('lake');
    // --name and --out with no value, and --out naming a file, are one line
    // each (H-CLI-6).
    expect(await refusal(['srt', 'vtt', input, '--name'])).toBe(
      'plaid-convert: --name wants a project name',
    );
    expect(await refusal(['srt', 'vtt', input, '--out'])).toBe(
      'plaid-convert: --out wants a folder',
    );
    expect(await refusal(['srt', 'vtt', input, '--out', input])).toBe(
      `plaid-convert: --out ${input}: not a folder`,
    );
    // In plain node a File has a bytes() method, which is not its bytes.
    const probe = join(scratch, 'file.mjs');
    await writeFile(
      probe,
      `const { describe } = await import(${JSON.stringify(join(outDir, 'plaid-convert.mjs'))});
const tsv = 'Form\\tGloss\\ntami\\tfish\\n';
const d = await describe([new File([tsv], 't.tsv')], { from: 'lexicon' });
console.log(typeof File.prototype.bytes, d.choices.columns.value['0']);`,
    );
    const fromFile = await promisify(execFile)(process.execPath, [probe]);
    expect(fromFile.stdout.trim()).toMatch(/__form__$/);
  }, 120_000);
});
