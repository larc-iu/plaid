// Documents written from the outcomes (writeDocuments.js): what they hold,
// every count a sum over the outcomes, and our own ELAN and TextGrid
// exports read back.
import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { readTextGrid } from './readTextGrid.js';
import { buildFromOutcomes, writeDocuments } from './writeDocuments.js';
import { outcomesOf } from './outcomes.js';
import { BECOMES as B, withPresets, withRename } from './settings.js';
import { matchMediaFiles } from './buildDocuments.js';
import { ELAN_FIELD_NAMES_PROPERTY } from '../../domain/elanFieldNames.js';
import { METADATA_STRING_LENGTH } from '../coreLimits.js';
import { eafXml, settingsOf, sumsOf } from '../../../../test/elanOutcomes.js';
import { buildEafDocument } from '../../export/elan.js';
import { buildTextGrid } from '../../export/textgrid.js';
import { makeAlignmentToken, makeFixtureDoc } from '../../export/testFixtures.js';

const TYPES = {
  assoc: 'Symbolic_Association',
  subdiv: 'Symbolic_Subdivision',
  incl: 'Included_In',
};

const TOOLBOX = [
  {
    id: 'tx@Ana',
    anns: [
      ['s1', 'los perros', 500, 2250],
      ['s2', 'corren', 3000, 4000],
    ],
  },
  { id: 'ft@Ana', type: 'assoc', parent: 'tx@Ana', anns: [['f1', 'the dogs', 's1']] },
  {
    id: 'wd@Ana',
    type: 'subdiv',
    parent: 'tx@Ana',
    anns: [
      ['w1', 'los', 's1'],
      ['w2', 'perros', 's1', 'w1'],
      ['w3', 'corren', 's2'],
    ],
  },
  {
    id: 'mb@Ana',
    type: 'subdiv',
    parent: 'wd@Ana',
    anns: [
      ['m1', 'perro', 'w2'],
      ['m2', '-s', 'w2', 'm1'],
      ['m3', 'corren', 'w3'],
    ],
  },
  {
    id: 'ge@Ana',
    type: 'assoc',
    parent: 'mb@Ana',
    anns: [
      ['g1', 'dog', 'm1'],
      ['g2', 'PL', 'm2'],
    ],
  },
  {
    id: 'title',
    anns: [
      ['t1', 'Dogs', 0, 100],
      ['t2', 'A story', 100, 200],
    ],
  },
];
const toolboxSet = (files) =>
  settingsOf(
    {
      'tx@': B.SENTENCES,
      'ft@': B.ON_SENTENCE,
      'wd@': B.WORDS,
      'mb@': B.MORPHEMES,
      'ge@': B.GLOSSES,
      title: B.ON_DOCUMENT,
    },
    files,
  );

describe('writeDocuments', () => {
  it('writes the sentences, words, morphemes and fields the outcomes give', () => {
    const files = [readEaf(eafXml(TOOLBOX, TYPES), 'ana.eaf')];
    const build = buildFromOutcomes(files, toolboxSet(files));
    const [doc] = build.documents;
    expect(doc.body).toBe('los perros\ncorren');
    expect(doc.sentences.map((s) => ({ ...s.fields }))).toEqual([{ ft: 'the dogs' }, {}]);
    expect(doc.words.map((w) => doc.body.slice(w.begin, w.end))).toEqual([
      'los',
      'perros',
      'corren',
    ]);
    expect(doc.words[1].morphemes.map((m) => [m.form, m.fields.Gloss])).toEqual([
      ['perro', 'dog'],
      ['s', 'PL'],
    ]);
    // "corren" with the one morpheme "corren" is unanalyzed.
    expect(doc.words[2].morphemes).toEqual([]);
    expect(build.outcomes.find((o) => o.ann === 'm3').why).toBe('sameAsWord');
    expect(doc.metadata.title).toBe('Dogs\nA story');
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd, a.speaker])).toEqual([
      [0.5, 2.25, 'Ana'],
      [3, 4, 'Ana'],
    ]);
    expect(build.stats).toMatchObject({ sentences: 2, words: 3, morphemes: 2, speakers: ['Ana'] });
    expect(sumsOf(files, build, toolboxSet(files))).toEqual([]);
  });

  it('makes a sentence of its words where they are not in its line, the line kept as a field', () => {
    const files = [
      readEaf(
        eafXml(
          [
            { id: 'tx', anns: [['s1', '0001', 0, 1000]] },
            {
              id: 'wd',
              type: 'subdiv',
              parent: 'tx',
              anns: [
                ['w1', 'ko', 's1'],
                ['w2', 'lo', 's1', 'w1'],
              ],
            },
          ],
          TYPES,
        ),
        'n.eaf',
      ),
    ];
    const settings = settingsOf({ tx: B.SENTENCES, wd: B.WORDS }, files);
    const build = buildFromOutcomes(files, settings);
    const [doc] = build.documents;
    expect(doc.body).toBe('ko lo');
    expect({ ...doc.sentences[0].fields }).toEqual({ tx: '0001' });
    expect(build.schema.fields).toEqual([{ name: 'tx', scope: 'Sentence' }]);
    expect(sumsOf(files, build, settings)).toEqual([]);
  });

  it('says how many words take their line’s capitals (H-WRITE-3)', () => {
    const files = [
      readEaf(
        eafXml(
          [
            { id: 'tx', anns: [['s1', 'Kala MUTIN pero.', 0, 1000]] },
            {
              id: 'wd',
              type: 'subdiv',
              parent: 'tx',
              anns: [
                ['w1', 'kala', 's1'],
                ['w2', 'mutin', 's1', 'w1'],
                ['w3', 'pero', 's1', 'w2'],
              ],
            },
          ],
          TYPES,
        ),
        'k.eaf',
      ),
    ];
    const build = buildFromOutcomes(files, settingsOf({ tx: B.SENTENCES, wd: B.WORDS }, files));
    const [doc] = build.documents;
    expect(doc.body).toBe('Kala MUTIN pero.');
    expect(doc.warnings).toEqual([
      {
        message:
          '{n, plural, one {# word is stored as its sentence spells it, which differs in capitals.} other {# words are stored as their sentences spell them, which differ in capitals.}}',
        values: { n: 2 },
      },
    ]);
  });

  it('makes words of a sentence no tier gives words to, by the Tokenize rule', () => {
    const files = [readEaf(eafXml([{ id: 'tx', anns: [['s1', 'ko lo', 0, 1000]] }]), 't.eaf')];
    const settings = settingsOf({ tx: B.SENTENCES }, files);
    const build = writeDocuments(files, outcomesOf(files, settings), settings);
    expect(build.documents[0].words).toHaveLength(2);
    expect(build.stats).toMatchObject({ words: 0, wordsFromText: 2 });
  });

  it('writes a field named __proto__ or constructor as any other', () => {
    const files = [
      readEaf(
        eafXml([
          { id: 'tx', anns: [['s1', 'a', 0, 1000]] },
          { id: '__proto__', anns: [['p1', 'x', 0, 1000]] },
          { id: 'constructor', anns: [['c1', 'y', 0, 1000]] },
        ]),
        'p.eaf',
      ),
    ];
    const settings = settingsOf(
      {
        tx: B.SENTENCES,
        ['__proto__']: B.ON_SENTENCE,
        constructor: B.ON_DOCUMENT,
      },
      files,
    );
    const [doc] = buildFromOutcomes(files, settings).documents;
    expect(Object.entries(doc.sentences[0].fields)).toEqual([['__proto__', 'x']]);
    expect(Object.hasOwn(doc.metadata, 'constructor') && doc.metadata.constructor).toBe('y');
  });
});

describe('our own exports read back on the build from outcomes', () => {
  const span = (v) => ({ value: v });
  const source = {
    document: { id: 'd1', name: 'Cuento', mediaUrl: null, metadata: { Source: 'notes' } },
    body: 'los perros corren',
    sortedSentences: [
      {
        id: 's1',
        begin: 0,
        end: 17,
        annotations: { Translation: span('The dogs run.') },
        tokens: [
          {
            id: 'w1',
            begin: 0,
            end: 3,
            content: 'los',
            orthographies: {},
            annotations: { POS: span('DET') },
            morphemes: [],
          },
          {
            id: 'w2',
            begin: 4,
            end: 10,
            content: 'perros',
            orthographies: {},
            annotations: { POS: span('NOUN') },
            morphemes: [
              {
                id: 'm1',
                metadata: { form: 'perro', morphType: 'stem' },
                morphType: 'stem',
                annotations: { Gloss: span('dog') },
              },
              {
                id: 'm2',
                metadata: { form: 's', morphType: 'enclitic' },
                morphType: 'enclitic',
                annotations: { Gloss: span('PL') },
              },
            ],
          },
          {
            id: 'w3',
            begin: 11,
            end: 17,
            content: 'corren',
            orthographies: {},
            annotations: { POS: span('VERB') },
            morphemes: [],
          },
        ],
      },
    ],
    alignmentTokens: [
      { id: 'a1', begin: 0, end: 17, metadata: { timeBegin: 1.25, timeEnd: 3.5, speaker: 'Ana' } },
    ],
  };

  it('reads back an .eaf of ours with its text, words, glosses, fields and times', () => {
    const xml = buildEafDocument(
      source,
      {
        orthographies: [],
        wordFields: ['POS'],
        morphFields: ['Gloss'],
        sentFields: ['Translation'],
        segmentMorphemes: true,
        affixMarkers: true,
        perSpeaker: true,
      },
      { exportedAt: '2026-01-01T00:00:00.000Z' },
    );
    const files = [readEaf(xml, 'Cuento.eaf')];
    // The person sets the sentences, words and morphemes, and the gloss tier
    // under the morphemes, which no preset assigns. The presets the rest.
    const chosen = settingsOf(
      {
        'Sentence@': B.SENTENCES,
        'Word@': B.WORDS,
        'Morph@': B.MORPHEMES,
        'Gloss@': B.ON_MORPHEME,
      },
      files,
    );
    const settings = withPresets(files, chosen);
    const build = buildFromOutcomes(files, settings);
    const [doc] = build.documents;
    expect(doc.name).toBe('Cuento');
    expect(doc.metadata.Source).toBe('notes');
    expect(doc.body).toBe('los perros corren');
    expect({ ...doc.sentences[0].fields }).toEqual({ Translation: 'The dogs run.' });
    expect(doc.words.map((w) => doc.body.slice(w.begin, w.end))).toEqual([
      'los',
      'perros',
      'corren',
    ]);
    expect(doc.words.map((w) => w.fields.POS)).toEqual(['DET', 'NOUN', 'VERB']);
    expect(doc.words[1].morphemes.map((m) => [m.form, m.fields.Gloss, m.morphType])).toEqual([
      ['perro', 'dog', null],
      ['s', 'PL', 'enclitic'],
    ]);
    expect(doc.alignments).toEqual([
      { begin: 0, end: 17, timeBegin: 1.25, timeEnd: 3.5, speaker: 'Ana' },
    ]);
    expect(build.outcomes.filter((o) => !o.to && o.why !== 'empty')).toEqual([]);
    expect(sumsOf(files, build, settings)).toEqual([]);
  });

  it('reads back a TextGrid of ours as sentences, their times and their translation', () => {
    const doc = makeFixtureDoc({ alignmentTokens: [makeAlignmentToken('a1', 0, 14, 1.25, 3.5)] });
    const text = buildTextGrid(doc, { sentFields: ['Translation'], morphFields: ['Gloss'] });
    const files = [readTextGrid(text, 'Test.TextGrid')];
    const settings = settingsOf(
      {
        Sentence: B.SENTENCES,
        Translation: B.ON_SENTENCE,
        ...Object.fromEntries(
          files[0].tiers
            .map((t) => t.id)
            .filter((id) => !['Sentence', 'Translation'].includes(id))
            .map((id) => [id, B.OUT]),
        ),
      },
      files,
    );
    const build = buildFromOutcomes(files, settings);
    const [d] = build.documents;
    expect(d.body).toBe('perros corren.');
    expect(d.sentences[0].fields.Translation).toBe('The dogs run.');
    expect(d.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([[1.25, 3.5]]);
    expect(sumsOf(files, build, settings)).toEqual([]);
  });
});

describe('writeDocuments, as RP37 to RP40 found it', () => {
  it('counts and leaves out a header property longer than core keeps, and imports the rest (L3)', () => {
    const long = 'x'.repeat(METADATA_STRING_LENGTH + 1);
    const xml = eafXml([{ id: 'tx', anns: [['s1', 'a', 0, 1000]] }]).replace(
      '<HEADER TIME_UNITS="milliseconds"/>',
      `<HEADER TIME_UNITS="milliseconds"><PROPERTY NAME="Notes">${long}</PROPERTY><PROPERTY NAME="Place">Kampala</PROPERTY></HEADER>`,
    );
    const files = [readEaf(xml, 'a.eaf')];
    const build = buildFromOutcomes(files, settingsOf({ tx: B.SENTENCES }, files));
    const [doc] = build.documents;
    expect(doc.metadata.Notes).toBeUndefined();
    expect(doc.metadata.Place).toBe('Kampala');
    const said = doc.warnings.filter((w) => w.values?.change?.names?.includes('Notes'));
    expect(said.map((w) => [w.values.change.kind, w.values.change.n])).toEqual([['tooLong', 1]]);
  });

  it('imports Ruuli’s tx and tx@A as two rows, each sentences of its own speaker (RP39 H3, RP40 H2)', () => {
    const files = [
      readEaf(
        eafXml([
          { id: 'tx', participant: 'GW106', anns: [['s1', 'first', 0, 1000]] },
          { id: 'tx@A', participant: 'GW106', anns: [['s2', 'second', 1000, 2000]] },
        ]),
        'r.eaf',
      ),
    ];
    const build = buildFromOutcomes(
      files,
      settingsOf({ tx: B.SENTENCES, 'tx@': B.SENTENCES }, files),
    );
    const [doc] = build.documents;
    expect(doc.body).toBe('first\nsecond');
    expect(doc.alignments.map((x) => x.speaker)).toEqual(['GW106', 'A']);
  });

  it('keeps Kamas’s mb and mb@PKZ apart, so each row has its own setting (RP38 H1)', () => {
    const files = [
      readEaf(
        eafXml(
          [
            { id: 'tx@PKZ', anns: [['s1', 'a b', 0, 1000]] },
            {
              id: 'mb@PKZ',
              type: 'incl',
              parent: 'tx@PKZ',
              anns: [['m1', 'a-', 0, 500]],
            },
            { id: 'mb', participant: 'PKZ', type: 'incl', anns: [['n1', 'other', 500, 1000]] },
          ],
          { incl: 'Included_In' },
        ),
        'k.eaf',
      ),
    ];
    const build = buildFromOutcomes(
      files,
      settingsOf({ 'tx@': B.SENTENCES, 'mb@': B.OUT, mb: B.ON_SENTENCE }, files),
    );
    const of = (id) => build.outcomes.find((o) => o.ann === id);
    expect([of('m1').name, of('m1').why]).toEqual(['mb@', 'leftOut']);
    expect([of('n1').name, of('n1').to, of('n1').speaker]).toEqual(['mb', 'sentenceField', 'PKZ']);
  });

  it('fills the field our export recorded, for a row chosen with no field name, its tiers of a speaker or not', () => {
    const record = `<HEADER TIME_UNITS="milliseconds"><PROPERTY NAME="${ELAN_FIELD_NAMES_PROPERTY}">{&quot;Gloss (morpheme)&quot;:&quot;Gloss&quot;}</PROPERTY></HEADER>`;
    const xml = (at) =>
      eafXml(
        [
          { id: `tx${at}`, anns: [['s1', 'a', 0, 1000]] },
          { id: `G${at}`, type: 'assoc', parent: `tx${at}`, anns: [['g1', 'x', 's1']] },
          { id: `Gloss (morpheme)${at}`, type: 'assoc', parent: `tx${at}`, anns: [] },
        ],
        { assoc: 'Symbolic_Association' },
      ).replace('<HEADER TIME_UNITS="milliseconds"/>', record);
    const files = [readEaf(xml(''), 'a.eaf'), readEaf(xml('@Ada'), 'b.eaf')];
    const settings = withPresets(
      files,
      settingsOf({ 'Gloss (morpheme)': B.ON_SENTENCE, 'Gloss (morpheme)@': B.ON_SENTENCE }, files),
    );
    expect(settings.get('tx > Gloss (morpheme) (Symbolic_Association)').field).toBe('Gloss');
    expect(settings.get('tx@ > Gloss (morpheme)@ (Symbolic_Association)').field).toBe('Gloss');
  });
});

describe('the recordings of a file', () => {
  it('gives each mixed recording the speaker of its name among the speakers as assigned', () => {
    const xml = eafXml([
      { id: 'tx@Ana', anns: [['a1', 'uno', 0, 1000]] },
      { id: 'tx@Ben', anns: [['b1', 'dos', 1000, 2000]] },
    ]).replace(
      '<HEADER TIME_UNITS="milliseconds"/>',
      '<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///ana.wav" MIME_TYPE="audio/x-wav"/><MEDIA_DESCRIPTOR MEDIA_URL="file:///lopez.wav" MIME_TYPE="audio/x-wav"/></HEADER>',
    );
    const files = [readEaf(xml, 'f.eaf')];
    const recordings = ['ana.wav', 'lopez.wav'].map((name) => ({
      name,
      size: 10,
      type: 'audio/wav',
    }));
    const m = matchMediaFiles(files, recordings);
    const speakersOfTracks = (settings) =>
      buildFromOutcomes(files, withPresets(files, settings), {
        mediaByFile: m.byFile,
        mediaTracks: m.tracks,
      }).documents[0].mediaTracks.map((t) => [t.name, t.speaker]);
    const plain = new Map([['tx@', { becomes: B.SENTENCES }]]);
    expect(speakersOfTracks(plain)).toEqual([
      ['ana.wav', 'Ana'],
      ['lopez.wav', ''],
    ]);
    // Ana given the name López: her recording is no longer hers by name.
    const renamed = withRename(plain, 'Ana', 'Lopez');
    expect(speakersOfTracks(renamed)).toEqual([
      ['ana.wav', ''],
      ['lopez.wav', 'Lopez'],
    ]);
  });

  // A file whose one sentence lies at 1 to 2 s and whose recordings are
  // `media`, `[name, type, origin]`, and `given` the files chosen.
  const withMedia = (media, given, opts = {}) => {
    const descriptors = media
      .map(
        ([url, type, origin]) =>
          `<MEDIA_DESCRIPTOR MEDIA_URL="${url}" MIME_TYPE="${type}"${origin ? ` TIME_ORIGIN="${origin}"` : ''}/>`,
      )
      .join('');
    const files = [
      readEaf(
        eafXml([{ id: 'tx', anns: [['a1', 'uno', 1000, 2000]] }]).replace(
          '<HEADER TIME_UNITS="milliseconds"/>',
          `<HEADER TIME_UNITS="milliseconds">${descriptors}</HEADER>`,
        ),
        'f.eaf',
      ),
    ];
    const recordings = given.map((name) => ({ name, size: 10, type: 'audio/wav' }));
    const m = matchMediaFiles(files, recordings, { shared: true });
    const build = buildFromOutcomes(files, new Map([['tx', { becomes: B.SENTENCES }]]), {
      mediaByFile: m.byFile,
      mediaTracks: m.tracks,
      ...opts,
    });
    return { m, doc: build.documents[0], recordings };
  };

  it('takes a recording by its whole name before one of its name without the extension, and never for two', () => {
    const { m, doc, recordings } = withMedia(
      [
        ['file:///s.mp4', 'video/mp4', 5000],
        ['file:///s.wav', 'audio/x-wav'],
      ],
      ['s.wav'],
    );
    expect(m.tracks.get('f.eaf').map((t) => [t.name, t.file])).toEqual([
      ['s.mp4', null],
      ['s.wav', recordings[0]],
    ]);
    expect(doc.alignments.map((a) => [a.timeBegin, a.timeEnd])).toEqual([[1, 2]]);
    expect(doc.metadata['Media file']).toBe('s.wav');
    // Two audio recordings of one name and one file given: no mix of it with itself.
    const two = withMedia(
      [
        ['file:///s.mp3', 'audio/mpeg'],
        ['file:///s.wav', 'audio/x-wav'],
      ],
      ['s.wav'],
    );
    expect(two.doc.mediaTracks).toBe(null);
    expect(two.doc.mediaFile).toBe(two.recordings[0]);
  });

  it('stores the recording’s name with its URL escapes read out, and never a path', () => {
    const escaped = [['file:///x/Market%20talk%20%C3%A9.wav', 'audio/x-wav']];
    const name = (media, given) => withMedia(media, given).doc.metadata['Media file'];
    expect(name(escaped, [])).toBe('Market talk é.wav');
    expect(name(escaped, ['Market talk é.wav'])).toBe('Market talk é.wav');
    // A file really named with the escapes keeps them.
    expect(name(escaped, ['Market%20talk%20%C3%A9.wav'])).toBe('Market%20talk%20%C3%A9.wav');
    expect(name([['file:///C:\\x\\Talk.wav', 'audio/x-wav']], [])).toBe('Talk.wav');
    // The name in the file stays where the recording was converted before it was chosen.
    expect(name([['file:///x/s.mp4', 'video/mp4']], ['s.mp3'])).toBe('s.mp4');
  });
});
