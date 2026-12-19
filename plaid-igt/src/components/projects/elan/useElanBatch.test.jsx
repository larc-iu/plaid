import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { notifyError, notifyInfo } from '@/utils/feedback';
import { renderComponent } from '@ui/test/renderComponent.jsx';
import { useElanBatch } from './useElanBatch';
import { ROLES } from '@/import/elan/schema';

vi.mock('@/utils/feedback', () => ({ notifyError: vi.fn(), notifyInfo: vi.fn() }));

// Nothing is guessed: every tier with annotations starts not chosen, and the
// import waits for every one.

const eaf = (tiers) => {
  const slots = [];
  const body = tiers
    .map((t) => {
      const anns = t.anns
        .map(([id, value, begin, end]) => {
          slots.push([`ts${slots.length + 1}`, begin], [`ts${slots.length + 2}`, end]);
          const [s1, s2] = [slots[slots.length - 2][0], slots[slots.length - 1][0]];
          return `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
        })
        .join('');
      const parent = t.parent ? ` PARENT_REF="${t.parent}"` : '';
      return `<TIER TIER_ID="${t.id}" LINGUISTIC_TYPE_REF="${t.parent ? 'w' : 'u'}"${parent}>${anns}</TIER>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.map(([id, v]) => `<TIME_SLOT TIME_SLOT_ID="${id}" TIME_VALUE="${v}"/>`).join('')}</TIME_ORDER>
${body}<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="u" TIME_ALIGNABLE="true"/><LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="w" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
</ANNOTATION_DOCUMENT>`;
};

// One speaker's tier, plus a second speaker's.
const TWO_SPEAKERS = [
  { id: 'Ana', anns: [['a1', 'los perros', 0, 1000]] },
  { id: 'Bo', anns: [['b1', 'los gatos', 1000, 2000]] },
];
// Two tiers whose names differ only in case: a near miss the user decides.
const NEAR_MISS = [
  { id: 'Phrase', anns: [['a1', 'hola', 0, 100]] },
  { id: 'phrase', anns: [['a2', 'adios', 200, 300]] },
];

const picked = (tiers) => [new File([eaf(tiers)], 'corpus.eaf')];
const pickedAs = (names, tiers) => names.map((name) => new File([eaf(tiers)], name));

const Probe = ({ onReady, options }) => {
  const batch = useElanBatch(options);
  onReady(batch);
  return null;
};

const mount = async (options) => {
  let last = null;
  const view = await renderComponent(<Probe options={options} onReady={(b) => (last = b)} />);
  return { ...view, read: () => last };
};

const keyOf = (batch, baseName) => batch.nodes.find((n) => n.baseName === baseName)?.key;

describe('useElanBatch mapping', () => {
  it('starts every speaker not chosen, and counts the tiers to choose', async () => {
    const v = await mount();
    await v.step(() => v.read().readFiles(picked(TWO_SPEAKERS)));
    const batch = v.read();
    expect(batch.roles[keyOf(batch, 'Ana')]).toBeNull();
    expect(batch.roles[keyOf(batch, 'Bo')]).toBeNull();
    expect(batch.notChosen.size).toBe(2);
    await v.step(() => v.read().setRole(keyOf(v.read(), 'Ana'), ROLES.UTTERANCE));
    await v.step(() => v.read().setRole(keyOf(v.read(), 'Bo'), ROLES.OFF));
    expect(v.read().notChosen.size).toBe(0);
    await v.unmount();
  });

  it('keeps the merge decisions and the mapping when an .eaf is taken out', async () => {
    // Removing a file re-derives the schema from what is left. Dropping the
    // merge decisions there un-folds the tiers the mapping is filed under.
    const FILES = ['one.eaf', 'two.eaf'];
    const TIERS = [...NEAR_MISS, { id: 'Bo', anns: [['b1', 'los gatos', 400, 500]] }];

    const again = await mount();
    await again.step(() => again.read().readFiles(pickedAs(FILES, TIERS)));
    await again.step(() => again.read().chooseNearMiss('phrase', 'Phrase'));
    const bo = keyOf(again.read(), 'Bo');
    const folded = keyOf(again.read(), 'Phrase');
    await again.step(() => again.read().setRole(bo, ROLES.UTTERANCE));
    await again.step(() => again.read().setName(folded, 'Transcription'));
    expect(again.read().undecidedNearMisses).toEqual([]);
    await again.step(() => again.read().removeEaf('two.eaf'));
    expect(again.read().files.map((f) => f.fileName)).toEqual(['one.eaf']);
    expect(again.read().nearMissChoices).toEqual({ phrase: 'Phrase' });
    expect(again.read().undecidedNearMisses).toEqual([]);
    expect(again.read().roles[bo]).toBe(ROLES.UTTERANCE);
    expect(again.read().fieldNames[folded]).toBe('Transcription');
    await again.unmount();
  });
});

// A top tier of ids over the words: where the text comes from is the fixed
// rule's until chosen per sentence row.
describe('useElanBatch where the text comes from', () => {
  const IDS = [
    { id: 'ref', anns: [['r1', 'k01', 0, 1000]] },
    {
      id: 'wd',
      parent: 'ref',
      anns: [
        ['w1', 'ko', 0, 500],
        ['w2', 'lotupa', 500, 1000],
      ],
    },
  ];

  it('takes the words once chosen, and never places them on the ids', async () => {
    const v = await mount();
    await v.step(() => v.read().readFiles(picked(IDS)));
    const ref = keyOf(v.read(), 'ref');
    await v.step(() => v.read().setRole(ref, ROLES.UTTERANCE));
    await v.step(() => v.read().setRole(keyOf(v.read(), 'wd'), ROLES.WORD));
    expect(v.read().textFrom[ref]).toMatchObject({ value: 'tier', suggested: 'tier' });
    await v.step(() => v.read().setTextFrom(ref, 'words'));
    expect(v.read().textFrom[ref]).toEqual({
      value: 'words',
      suggested: 'tier',
      chosen: true,
      sentences: 1,
      fromWords: 1,
      files: ['corpus.eaf'],
    });
    expect(v.read().build.documents[0].body).toBe('ko lotupa');
    expect(v.read().build.documents[0].sentences[0].fields).toEqual({ ref: 'k01' });
    // The kept field is named on the sentence row, as a field row's is.
    await v.step(() => v.read().setName(ref, 'id'));
    expect(v.read().build.documents[0].sentences[0].fields).toEqual({ id: 'k01' });
    await v.step(() => v.read().setTextFrom(ref, 'tier'));
    expect(v.read().textFrom[ref]).toEqual({
      value: 'tier',
      suggested: 'tier',
      chosen: true,
      sentences: 1,
      fromWords: 1,
      files: ['corpus.eaf'],
    });
    expect(v.read().build.documents[0].body).toBe('ko lotupa');
    await v.unmount();
  });
});

// With no word tier, the words are what the Tokenize tab makes under the rule
// of the project the import writes into, and the build the review shows and
// the run writes holds them.
describe('useElanBatch words without a word tier', () => {
  const PUNCTUATED = [{ id: 'Ana', anns: [['a1', "¿k'a ama, kilu?", 0, 1000]] }];
  const wordsOf = async (options) => {
    const v = await mount(options);
    await v.step(() => v.read().readFiles(picked(PUNCTUATED)));
    await v.step(() => v.read().setRole(keyOf(v.read(), 'Ana'), ROLES.UTTERANCE));
    const [doc] = v.read().build.documents;
    await v.unmount();
    return doc.words.map((w) => [...doc.body].slice(w.begin, w.end).join(''));
  };

  it('splits by the rule a new project starts with', async () => {
    expect(await wordsOf()).toEqual(['k', 'a', 'ama', 'kilu']);
  });

  it("splits by the project's own rule", async () => {
    const rule = { type: 'unicodePunctuation', whitelist: ["'"], blacklist: [] };
    expect(await wordsOf({ ignoredTokens: rule })).toEqual(["k'a", 'ama', 'kilu']);
  });
});

// ELAN saves UTF-8, but an .eaf passed through a Windows editor can come back
// UTF-16. With its byte order mark it reads as what it is, and without one
// it is refused by name before anything is written.
describe('useElanBatch reading the files', () => {
  const utf16le = (s, bom) => {
    const out = bom ? [0xff, 0xfe] : [];
    for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xff, s.charCodeAt(i) >> 8);
    return new Uint8Array(out);
  };

  it('reads an .eaf saved as UTF-16 with a byte order mark', async () => {
    const v = await mount();
    const file = new File([utf16le(eaf(TWO_SPEAKERS), true)], 'corpus.eaf');
    await v.step(() => v.read().readFiles([file]));
    expect(keyOf(v.read(), 'Ana')).toBeTruthy();
    await v.unmount();
  });

  it('refuses an .eaf with a NUL in it, by name', async () => {
    const v = await mount();
    const file = new File([utf16le(eaf(TWO_SPEAKERS), false)], 'corpus.eaf');
    await expect(v.read().readFiles([file])).rejects.toThrow(
      'corpus.eaf holds a NUL character. Remove it, or save the file as UTF-8 if it is UTF-16, and import it again.',
    );
    await v.unmount();
  });
});

// The recordings chosen with a batch are readied as they are chosen: an ADPCM
// WAV, which no browser plays, is staged as its PCM decoding under the same
// name, so it still pairs with the .eaf that names it, and a WAV coding that
// cannot be converted is refused by name and never staged.
describe('useElanBatch recordings', () => {
  const fixture = (name, as) =>
    new File(
      [
        readFileSync(
          path.join(
            path.dirname(fileURLToPath(import.meta.url)),
            '../../../domain/media/adpcm-fixtures',
            name,
          ),
        ),
      ],
      as,
      { type: 'audio/wav' },
    );
  const named = (recording) =>
    eaf(TWO_SPEAKERS).replace(
      '<HEADER TIME_UNITS="milliseconds"/>',
      `<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///${recording}" MIME_TYPE="audio/x-wav" RELATIVE_MEDIA_URL="./${recording}"/></HEADER>`,
    );

  it('stages an ADPCM WAV as PCM, paired with its .eaf, and says so', async () => {
    notifyInfo.mockClear();
    const v = await mount();
    const adpcm = fixture('ima-stereo.wav', 'story.wav');
    await v.step(() => v.read().readFiles([new File([named('story.wav')], 'story.eaf'), adpcm]));
    const [staged] = v.read().mediaFiles;
    expect(staged.name).toBe('story.wav');
    expect(staged).not.toBe(adpcm);
    expect(staged.size).toBe(fixture('ima-stereo.ref.wav', 'x').size);
    expect(v.read().media.byFile.get('story.eaf')).toBe(staged);
    expect(notifyInfo).toHaveBeenCalledWith('Converted story.wav from IMA ADPCM to PCM WAV.');
    await v.unmount();
  });

  it('refuses a WAV it cannot convert, by name, and stages the rest', async () => {
    notifyError.mockClear();
    const v = await mount();
    await v.step(() =>
      v
        .read()
        .readFiles([
          new File([named('a.wav')], 'a.eaf'),
          fixture('g721.wav', 'a.wav'),
          fixture('pcm.wav', 'b.wav'),
        ]),
    );
    expect(v.read().mediaFiles.map((f) => f.name)).toEqual(['b.wav']);
    expect(notifyError).toHaveBeenCalledWith(
      'a.wav cannot be played in a browser (G.721 ADPCM WAV).',
    );
    await v.unmount();
  });

  it('adds nothing and throws nothing when every recording added later is refused', async () => {
    const v = await mount();
    await v.step(() => v.read().readFiles(picked(TWO_SPEAKERS)));
    let answer;
    await v.step(async () => {
      answer = await v.read().readFiles([fixture('gsm.wav', 'late.wav')]);
    });
    expect(answer).toBe(false);
    expect(v.read().mediaFiles).toEqual([]);
    await v.unmount();
  });
});

describe('useElanBatch TextGrid tiers on the same times', () => {
  // A translation tier before its transcription, on the same intervals, as a
  // Praat user may order them.
  const grid = (tiers) =>
    [
      'File type = "ooTextFile"',
      'Object class = "TextGrid"',
      '0',
      '5',
      '<exists>',
      String(tiers.length),
      ...tiers.flatMap(([name, a, b]) => [
        '"IntervalTier"',
        `"${name}"`,
        '0',
        '5',
        '2',
        '0.5',
        '2',
        `"${a}"`,
        '2.5',
        '4',
        `"${b}"`,
      ]),
    ].join('\n');
  const TRANSLATION_FIRST = grid([
    ['translation', 'the dogs run', 'the cat sleeps'],
    ['transcription', 'los perros corren', 'el gato duerme'],
    ['notes', 'one', 'two'],
  ]);

  it('takes the later tier for the sentences when it is picked, and the earlier as its field', async () => {
    const v = await mount();
    await v.step(() => v.read().readFiles([new File([TRANSLATION_FIRST], 'Story.TextGrid')]));
    const before = v.read();
    expect(before.roles[keyOf(before, 'translation')]).toBeNull();
    // Left out by the person, so it stays out through the pick.
    await v.step(() => {
      before.setRole(keyOf(before, 'notes'), ROLES.OFF);
    });
    await v.step(() => {
      const b = v.read();
      b.setRole(keyOf(b, 'transcription'), ROLES.UTTERANCE);
    });
    const after = v.read();
    expect(
      after.nodes.map((n) => [
        n.baseName,
        n.parentKey && after.nodes.find((p) => p.key === n.parentKey).baseName,
      ]),
    ).toEqual([
      ['transcription', null],
      ['translation', 'transcription'],
      ['notes', 'transcription'],
    ]);
    const roleOf = (name) => after.roles[keyOf(after, name)];
    expect([roleOf('transcription'), roleOf('translation'), roleOf('notes')]).toEqual([
      ROLES.UTTERANCE,
      ROLES.SENTENCE_FIELD,
      ROLES.OFF,
    ]);
    expect(after.problems).toEqual([]);
    const [doc] = after.build.documents;
    expect(doc.body).toBe('los perros corren\nel gato duerme');
    expect(doc.sentences.map((x) => x.fields.translation)).toEqual([
      'the dogs run',
      'the cat sleeps',
    ]);
    await v.unmount();
  });

  // A TextGrid of tiers given as [name, [[begin, end, text], ...]].
  const gridOf = (tiers) =>
    [
      'File type = "ooTextFile"',
      'Object class = "TextGrid"',
      '0',
      '6',
      '<exists>',
      String(tiers.length),
      ...tiers.flatMap(([name, ivs]) => [
        '"IntervalTier"',
        `"${name}"`,
        '0',
        '6',
        String(ivs.length),
        ...ivs.flatMap(([b, e, text]) => [String(b), String(e), `"${text}"`]),
      ]),
    ].join('\n');
  const pick = async (v, name, role) =>
    v.step(() => {
      const b = v.read();
      b.setRole(keyOf(b, name), role);
    });

  it('imports a transcription with its translation where a later tier has more times', async () => {
    const v = await mount();
    const file = gridOf([
      [
        'tx',
        [
          [0, 1, 'one'],
          [2, 3, 'two'],
        ],
      ],
      [
        'ipa',
        [
          [0, 1, 'wan'],
          [2, 3, 'tu'],
          [4, 5, 'laugh'],
        ],
      ],
      [
        'tr',
        [
          [0, 1, 'uno'],
          [2, 3, 'dos'],
        ],
      ],
    ]);
    await v.step(() => v.read().readFiles([new File([file], 'T.TextGrid')]));
    await pick(v, 'tx', ROLES.UTTERANCE);
    await pick(v, 'ipa', ROLES.OFF);
    await pick(v, 'tr', ROLES.SENTENCE_FIELD);
    const after = v.read();
    expect(after.problems).toEqual([]);
    const [doc] = after.build.documents;
    expect(doc.body).toBe('one\ntwo');
    expect(doc.sentences.map((x) => x.fields.tr)).toEqual(['uno', 'dos']);
    await v.unmount();
  });

  it('puts a word tier listed first under the utterance tier picked for the sentences', async () => {
    const v = await mount();
    const file = gridOf([
      [
        'words',
        [
          [0, 1, 'los'],
          [1, 2, 'perros'],
          [3, 4, 'el'],
          [4, 5, 'gato'],
        ],
      ],
      [
        'utterance',
        [
          [0, 2, 'los perros'],
          [3, 5, 'el gato'],
        ],
      ],
    ]);
    await v.step(() => v.read().readFiles([new File([file], 'W.TextGrid')]));
    await pick(v, 'utterance', ROLES.UTTERANCE);
    // In the times of the sentences says nothing of what a tier is.
    expect(v.read().roles[keyOf(v.read(), 'words')]).toBeNull();
    await pick(v, 'words', ROLES.ALIGNMENT);
    const after = v.read();
    expect(after.roles[keyOf(after, 'utterance')]).toBe(ROLES.UTTERANCE);
    expect(after.problems).toEqual([]);
    const [doc] = after.build.documents;
    expect(doc.body).toBe('los perros\nel gato');
    expect(doc.alignments).toHaveLength(4);
    await v.unmount();
  });

  it('puts a translation listed first under the transcription when Sentences is chosen for it again', async () => {
    const v = await mount();
    const file = gridOf([
      ['translation', [[0, 1, 'the dogs run']]],
      [
        'transcription',
        [
          [0, 1, 'los perros corren'],
          [2, 3, 'el gato duerme'],
        ],
      ],
    ]);
    await v.step(() => v.read().readFiles([new File([file], 'S.TextGrid')]));
    const before = v.read();
    expect(before.roles[keyOf(before, 'transcription')]).toBeNull();
    expect(before.roles[keyOf(before, 'translation')]).toBeNull();
    await pick(v, 'transcription', ROLES.UTTERANCE);
    const b = v.read();
    expect(b.roles[keyOf(b, 'translation')]).toBe(ROLES.SENTENCE_FIELD);
    expect(b.problems).toEqual([]);
    const [doc] = b.build.documents;
    expect(doc.sentences.map((x) => x.fields.translation ?? null)).toEqual(['the dogs run', null]);
    await v.unmount();
  });
});
