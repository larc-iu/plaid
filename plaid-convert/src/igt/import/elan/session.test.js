import { describe, expect, it } from 'vitest';
import {
  adoptBatch,
  applyMapping,
  chooseNearMiss,
  emptySession,
  newFieldNames,
  readAnnotationFile,
  removeFile,
  sessionBuild,
  sessionProblems,
  setName,
  setRole,
  undecidedNearMisses,
} from './session.js';
import { readEaf } from './readEaf.js';
import { english } from '../../../../test/english.js';
import { readTextGrid } from './readTextGrid.js';
import { compareSchemas, ROLES } from './schema.js';
import { defaultFieldName, matchMediaFiles } from './buildDocuments.js';

// The review's rules, one test each, on the session the two ELAN screens hold
// (useElanBatch) and the converter runs.

const eaf = (tiers, { types = '' } = {}) => {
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
      return `<TIER TIER_ID="${t.id}" LINGUISTIC_TYPE_REF="u">${anns}</TIER>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.map(([id, v]) => `<TIME_SLOT TIME_SLOT_ID="${id}" TIME_VALUE="${v}"/>`).join('')}</TIME_ORDER>
${body}<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="u" TIME_ALIGNABLE="true"/>${types}
</ANNOTATION_DOCUMENT>`;
};

// A transcription with a translation and a word tier under it, in the shape
// ELAN's own templates give.
const TREE = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="ts1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="ts2" TIME_VALUE="1000"/></TIME_ORDER>
<TIER TIER_ID="tx" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="ts2"><ANNOTATION_VALUE>los perros</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="free" PARENT_REF="tx"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="a2" ANNOTATION_REF="a1"><ANNOTATION_VALUE>the dogs</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="note" LINGUISTIC_TYPE_REF="free" PARENT_REF="tx"></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="free" CONSTRAINTS="Symbolic_Association" TIME_ALIGNABLE="false"/>
<CONSTRAINT STEREOTYPE="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`;

const NEAR_MISS = [
  { id: 'Phrase', anns: [['a1', 'hola', 0, 100]] },
  { id: 'phrase', anns: [['a2', 'adios', 200, 300]] },
  { id: 'Bo', anns: [['b1', 'los gatos', 400, 500]] },
];

const keyOf = (s, baseName) => s.comparison.nodes.find((n) => n.baseName === baseName)?.key;
const roleOf = (s, baseName) => s.roles[keyOf(s, baseName)];
const nameOf = (s, baseName) => s.fieldNames[keyOf(s, baseName)];
const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o) && !(o instanceof Set)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

describe('adopting a batch', () => {
  it("takes the schema's suggested roles", () => {
    const parsed = [readEaf(TREE, 'story.eaf')];
    const s = adoptBatch(emptySession(), parsed);
    expect(s.roles).toEqual(compareSchemas(parsed).suggested);
    expect(roleOf(s, 'tx')).toBe(ROLES.UTTERANCE);
    expect(roleOf(s, 'ft')).toBe(ROLES.SENTENCE_FIELD);
  });

  it("names each field as a new project's would, else after its tier", () => {
    const parsed = [readEaf(TREE, 'story.eaf')];
    const s = adoptBatch(emptySession(), parsed);
    const { nodes, suggested } = compareSchemas(parsed);
    const placed = newFieldNames(nodes, suggested);
    for (const n of nodes) expect(s.fieldNames[n.key]).toBe(placed[n.key] ?? defaultFieldName(n));
  });

  it('names fields by what namesFor places, before the tier name', () => {
    const s = adoptBatch(emptySession(), [readEaf(TREE, 'story.eaf')], {
      namesFor: (nodes) => ({ [nodes.find((n) => n.baseName === 'ft').key]: 'Translation' }),
    });
    expect(nameOf(s, 'ft')).toBe('Translation');
    expect(nameOf(s, 'tx')).toBe('tx');
  });

  it('gives an empty tier no role with skipEmptyTiers, and still its suggested name', () => {
    const parsed = [readEaf(TREE, 'story.eaf')];
    const kept = adoptBatch(emptySession(), parsed);
    const skipped = adoptBatch(emptySession(), parsed, { skipEmptyTiers: true });
    expect(roleOf(kept, 'note')).toBe(ROLES.SENTENCE_FIELD);
    expect(roleOf(skipped, 'note')).toBe(ROLES.OFF);
    expect(nameOf(skipped, 'note')).toBe(nameOf(kept, 'note'));
  });

  it('keeps the roles and names already chosen for tiers that are read again', () => {
    const parsed = [readEaf(TREE, 'story.eaf')];
    let s = adoptBatch(emptySession(), parsed);
    s = setRole(s, keyOf(s, 'ft'), ROLES.OFF);
    s = setName(s, keyOf(s, 'tx'), 'Text');
    s = adoptBatch(s, [readEaf(TREE, 'again.eaf')]);
    expect(roleOf(s, 'ft')).toBe(ROLES.OFF);
    expect(nameOf(s, 'tx')).toBe('Text');
    expect([...s.rolesChosen]).toEqual([keyOf(s, 'ft')]);
    expect([...s.namesChosen]).toEqual([keyOf(s, 'tx')]);
  });

  it('suggests field names anew as files come and go, and keeps only a chosen one', () => {
    // A suggestion that depends on the set: the name says how many files.
    const namesFor = (nodes) =>
      Object.fromEntries(nodes.map((n) => [n.key, `${n.baseName} ${n.fileCount}`]));
    const parsed = [readEaf(TREE, 'story.eaf'), readEaf(TREE, 'again.eaf')];
    let s = adoptBatch(emptySession(), parsed, { namesFor });
    expect(nameOf(s, 'ft')).toBe('ft 2');
    s = setName(s, keyOf(s, 'tx'), 'Text');
    s = removeFile(s, 'again.eaf', { namesFor });
    expect(nameOf(s, 'ft')).toBe('ft 1');
    expect(nameOf(s, 'tx')).toBe('Text');
  });

  it('gives files whose sentence tiers are named differently a row each, and builds both', () => {
    const one = readEaf(eaf([{ id: 'A', anns: [['a1', 'x', 0, 100]] }]), 'one.eaf');
    // The sentences are tier A in one file and tier B in the other.
    const two = readEaf(eaf([{ id: 'B', anns: [['b1', 'y', 0, 100]] }]), 'two.eaf');
    let s = adoptBatch(emptySession(), [one, two]);
    expect(s.comparison.nodes.map((n) => [n.key, n.files, s.roles[n.key]])).toEqual([
      ['A:u', ['one.eaf'], ROLES.UTTERANCE],
      ['B:u', ['two.eaf'], ROLES.UTTERANCE],
    ]);
    expect(sessionProblems(s)).toEqual([]);
    const build = sessionBuild(s, { media: matchMediaFiles(s.files, []) });
    expect(build.documents.map((d) => d.body)).toEqual(['x', 'y']);
    // Leaving one out leaves its file with no sentences, which is said of it.
    s = setRole(s, 'B:u', ROLES.OFF);
    expect(english(sessionProblems(s))).toEqual([
      '1 of 2 files has no tier mapped to Sentences: two.eaf.',
    ]);
    expect(sessionBuild(s, { media: matchMediaFiles(s.files, []) })).toBeNull();
  });

  it('leaves the session it was given as it was', () => {
    const start = deepFreeze(adoptBatch(emptySession(), [readEaf(TREE, 'story.eaf')]));
    const before = JSON.stringify(start);
    const s = setName(setRole(start, keyOf(start, 'ft'), ROLES.OFF), keyOf(start, 'tx'), 'X');
    expect(JSON.stringify(start)).toBe(before);
    expect(roleOf(s, 'ft')).toBe(ROLES.OFF);
  });
});

describe('near misses', () => {
  const files = () => ['one.eaf', 'two.eaf'].map((n) => readEaf(eaf(NEAR_MISS), n));

  it('waits for each pair until it is decided', () => {
    let s = adoptBatch(emptySession(), files());
    expect(undecidedNearMisses(s).map((g) => g.fold)).toEqual(['phrase']);
    s = chooseNearMiss(s, 'phrase', 'separate');
    expect(undecidedNearMisses(s)).toEqual([]);
    expect(s.comparison.nodes.map((n) => n.baseName).sort()).toEqual(['Bo', 'Phrase', 'phrase']);
  });

  it('does not wait for a pair that cannot be merged', () => {
    const s = adoptBatch(emptySession(), files());
    const apart = {
      ...s,
      nearMissGroups: s.nearMissGroups.map((g) => ({ ...g, mergeable: false })),
    };
    expect(undecidedNearMisses(apart)).toEqual([]);
  });

  it('folds a merged pair into one tier under the chosen name', () => {
    const s = chooseNearMiss(adoptBatch(emptySession(), files()), 'phrase', 'Phrase');
    expect(s.nearMissChoices).toEqual({ phrase: 'Phrase' });
    expect(s.comparison.nodes.map((n) => n.baseName).sort()).toEqual(['Bo', 'Phrase']);
  });

  it('keeps the decisions and the mapping when a file is taken out', () => {
    let s = chooseNearMiss(adoptBatch(emptySession(), files()), 'phrase', 'Phrase');
    const bo = keyOf(s, 'Bo');
    const folded = keyOf(s, 'Phrase');
    s = setName(setRole(s, bo, ROLES.UTTERANCE), folded, 'Transcription');
    s = removeFile(s, 'two.eaf');
    expect(s.files.map((f) => f.fileName)).toEqual(['one.eaf']);
    expect(s.nearMissChoices).toEqual({ phrase: 'Phrase' });
    expect(s.roles[bo]).toBe(ROLES.UTTERANCE);
    expect(s.fieldNames[folded]).toBe('Transcription');
  });

  it('forgets the files and their pairs when the last file goes, and keeps the roles', () => {
    let s = adoptBatch(emptySession(), files());
    const roles = s.roles;
    s = removeFile(removeFile(s, 'one.eaf'), 'two.eaf');
    expect([s.files, s.comparison, s.nearMissGroups, s.nearMissChoices]).toEqual([
      null,
      null,
      [],
      {},
    ]);
    expect(s.roles).toEqual(roles);
  });
});

describe('giving a tier a role', () => {
  it("sets that tier's role alone, and marks it chosen", () => {
    let s = adoptBatch(emptySession(), [readEaf(TREE, 'story.eaf')]);
    const before = { ...s.roles };
    s = setRole(s, keyOf(s, 'ft'), ROLES.OFF);
    expect(s.roles).toEqual({ ...before, [keyOf(s, 'ft')]: ROLES.OFF });
    expect([...s.rolesChosen]).toEqual([keyOf(s, 'ft')]);
  });

  // A translation tier before its transcription, on the same intervals, as a
  // Praat user may order them.
  const grid = (tiers) =>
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
  const SAME_TIMES = grid([
    [
      'translation',
      [
        [0.5, 2, 'the dogs run'],
        [2.5, 4, 'the cat sleeps'],
      ],
    ],
    [
      'transcription',
      [
        [0.5, 2, 'los perros corren'],
        [2.5, 4, 'el gato duerme'],
      ],
    ],
    [
      'notes',
      [
        [0.5, 2, 'one'],
        [2.5, 4, 'two'],
      ],
    ],
  ]);
  const WORDS_FIRST = grid([
    [
      'words',
      [
        [0, 1, 'los'],
        [1, 2, 'perros'],
      ],
    ],
    ['utterance', [[0, 2, 'los perros']]],
  ]);

  it('reads a TextGrid again with the tier picked for the sentences first', () => {
    let s = adoptBatch(emptySession(), [readTextGrid(SAME_TIMES, 'Story.TextGrid')]);
    expect(roleOf(s, 'translation')).toBe(ROLES.UTTERANCE);
    s = setRole(s, keyOf(s, 'transcription'), ROLES.UTTERANCE);
    expect(
      s.comparison.nodes.map((n) => [
        n.baseName,
        n.parentKey && s.comparison.nodes.find((p) => p.key === n.parentKey).baseName,
      ]),
    ).toEqual([
      ['transcription', null],
      ['translation', 'transcription'],
      ['notes', 'transcription'],
    ]);
  });

  it('puts a whole mapping on the rows as if each were chosen, names included', () => {
    let s = adoptBatch(emptySession(), [readEaf(TREE, 'story.eaf')]);
    const tx = keyOf(s, 'tx');
    s = applyMapping(s, {
      roles: {
        [keyOf(s, 'ft')]: ROLES.SENTENCE_FIELD,
        [keyOf(s, 'note')]: ROLES.OFF,
        gone: ROLES.WORD,
      },
      names: { [keyOf(s, 'ft')]: 'Translation', gone: 'X' },
    });
    expect(s.roles).toEqual({
      [tx]: ROLES.UTTERANCE,
      [keyOf(s, 'ft')]: ROLES.SENTENCE_FIELD,
      [keyOf(s, 'note')]: ROLES.OFF,
    });
    expect(s.fieldNames[keyOf(s, 'ft')]).toBe('Translation');
    expect('gone' in s.fieldNames).toBe(false);
    expect([...s.rolesChosen].sort()).toEqual([keyOf(s, 'ft'), keyOf(s, 'note')].sort());
    expect([...s.namesChosen]).toEqual([keyOf(s, 'ft')]);
  });

  it('puts the sentences on last, so a TextGrid read again keeps the other roles of the mapping', () => {
    let s = adoptBatch(emptySession(), [readTextGrid(SAME_TIMES, 'Story.TextGrid')]);
    s = applyMapping(s, {
      roles: {
        [keyOf(s, 'transcription')]: ROLES.UTTERANCE,
        [keyOf(s, 'notes')]: ROLES.OFF,
      },
    });
    expect(roleOf(s, 'transcription')).toBe(ROLES.UTTERANCE);
    expect(roleOf(s, 'notes')).toBe(ROLES.OFF);
    expect(s.comparison.nodes.find((n) => n.baseName === 'notes').parentKey).toBe(
      keyOf(s, 'transcription'),
    );
  });

  it('keeps a chosen role marked chosen through a re-read, on the row of its first tier', () => {
    let s = adoptBatch(emptySession(), [readTextGrid(SAME_TIMES, 'Story.TextGrid')]);
    s = setRole(s, keyOf(s, 'notes'), ROLES.OFF);
    s = setRole(s, keyOf(s, 'transcription'), ROLES.UTTERANCE);
    expect(roleOf(s, 'notes')).toBe(ROLES.OFF);
    expect(s.rolesChosen.has(keyOf(s, 'notes'))).toBe(true);
    // So the choice holds when the files are picked again.
    s = adoptBatch(s, s.files);
    expect(roleOf(s, 'notes')).toBe(ROLES.OFF);
    expect(roleOf(s, 'transcription')).toBe(ROLES.UTTERANCE);
  });

  it('makes the tier that held the sentences a sentence field on the same times', () => {
    let s = adoptBatch(emptySession(), [readTextGrid(SAME_TIMES, 'Story.TextGrid')]);
    s = setRole(s, keyOf(s, 'transcription'), ROLES.UTTERANCE);
    expect(roleOf(s, 'transcription')).toBe(ROLES.UTTERANCE);
    expect(roleOf(s, 'translation')).toBe(ROLES.SENTENCE_FIELD);
    expect(sessionProblems(s)).toEqual([]);
  });

  it('makes a tier left out by the review, not the person, a field when it moves under', () => {
    // Fewer times than the transcription, so the review suggests no role for
    // it, and choosing Sentences for the transcription again reads it under.
    const file = grid([
      ['translation', [[0, 1, 'the dogs run']]],
      [
        'transcription',
        [
          [0, 1, 'los perros corren'],
          [2, 3, 'el gato duerme'],
        ],
      ],
    ]);
    let s = adoptBatch(emptySession(), [readTextGrid(file, 'S.TextGrid')]);
    expect(roleOf(s, 'transcription')).toBe(ROLES.UTTERANCE);
    expect(roleOf(s, 'translation')).toBe(ROLES.OFF);
    s = setRole(s, keyOf(s, 'transcription'), ROLES.UTTERANCE);
    expect(roleOf(s, 'translation')).toBe(ROLES.SENTENCE_FIELD);
  });

  it('keeps a tier the person left out out, when it moves under', () => {
    let s = adoptBatch(emptySession(), [readTextGrid(SAME_TIMES, 'Story.TextGrid')]);
    s = setRole(s, keyOf(s, 'notes'), ROLES.OFF);
    s = setRole(s, keyOf(s, 'transcription'), ROLES.UTTERANCE);
    expect(roleOf(s, 'notes')).toBe(ROLES.OFF);
  });

  it('makes a tier inside the times of the sentences time alignment', () => {
    let s = adoptBatch(emptySession(), [readTextGrid(WORDS_FIRST, 'W.TextGrid')]);
    s = setRole(s, keyOf(s, 'utterance'), ROLES.UTTERANCE);
    expect(roleOf(s, 'utterance')).toBe(ROLES.UTTERANCE);
    expect(roleOf(s, 'words')).toBe(ROLES.ALIGNMENT);
    const [doc] = sessionBuild(s, { media: matchMediaFiles(s.files, []) }).documents;
    expect(doc.body).toBe('los perros');
    expect(doc.alignments).toHaveLength(2);
  });

  it('keeps each field name with its tier through the new reading', () => {
    let s = adoptBatch(emptySession(), [readTextGrid(SAME_TIMES, 'Story.TextGrid')]);
    s = setName(s, keyOf(s, 'notes'), 'Comment');
    s = setRole(s, keyOf(s, 'transcription'), ROLES.UTTERANCE);
    expect(nameOf(s, 'notes')).toBe('Comment');
  });
});

describe('the build', () => {
  it('writes the recording name only when asked', () => {
    const s = adoptBatch(emptySession(), [
      readEaf(
        TREE.replace(
          '<HEADER TIME_UNITS="milliseconds"/>',
          '<HEADER TIME_UNITS="milliseconds"><MEDIA_DESCRIPTOR MEDIA_URL="file:///x/story.wav" MIME_TYPE="audio/x-wav"/></HEADER>',
        ),
        'story.eaf',
      ),
    ]);
    const media = matchMediaFiles(s.files, [new File([new Uint8Array(4)], 'story.wav')]);
    const name = (b) => JSON.stringify(b.documents[0].metadata ?? {});
    const on = sessionBuild(s, { media });
    const off = sessionBuild(s, { media, recordMediaName: false });
    expect(name(on)).toContain('story.wav');
    expect(name(off)).not.toContain('story.wav');
  });

  it('finds the words of a time subdivision whose inner slots TIME_ORDER lists last', () => {
    // ELAN's FLEx import writes each word on a Time_Subdivision of its
    // phrase: the first word starts on the phrase's start slot, each next
    // one on the slot the one before ends on, the last ends on the phrase's
    // end slot, and the inner slots, with no time, come after the phrase's
    // end slot in TIME_ORDER.
    const ann = (id, s1, s2, v) =>
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="3.0" FORMAT="3.0">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="ts1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="ts2" TIME_VALUE="100"/><TIME_SLOT TIME_SLOT_ID="ts3"/><TIME_SLOT TIME_SLOT_ID="ts4"/><TIME_SLOT TIME_SLOT_ID="ts5" TIME_VALUE="100"/><TIME_SLOT TIME_SLOT_ID="ts6" TIME_VALUE="200"/><TIME_SLOT TIME_SLOT_ID="ts7"/></TIME_ORDER>
<TIER TIER_ID="phrase" LINGUISTIC_TYPE_REF="phrase">${ann('p1', 'ts1', 'ts2', '1')}${ann('p2', 'ts5', 'ts6', '2')}</TIER>
<TIER TIER_ID="word" LINGUISTIC_TYPE_REF="word" PARENT_REF="phrase">${ann('w1', 'ts1', 'ts3', 'los')}${ann('w2', 'ts3', 'ts4', 'perros')}${ann('w3', 'ts4', 'ts2', 'corren')}${ann('w4', 'ts5', 'ts7', 'ya')}${ann('w5', 'ts7', 'ts6', 'no')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="phrase" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="word" CONSTRAINTS="Time_Subdivision" TIME_ALIGNABLE="true"/>
<CONSTRAINT STEREOTYPE="Time_Subdivision"/>
</ANNOTATION_DOCUMENT>`;
    let s = adoptBatch(emptySession(), [readEaf(xml, 'flex.eaf')]);
    s = setRole(s, keyOf(s, 'phrase'), ROLES.UTTERANCE);
    s = setRole(s, keyOf(s, 'word'), ROLES.WORD);
    const build = sessionBuild(s, { media: matchMediaFiles(s.files, []) });
    const [doc] = build.documents;
    expect(doc.words.map((w) => doc.body.slice(w.begin, w.end))).toEqual([
      'los',
      'perros',
      'corren',
      'ya',
      'no',
    ]);
    expect(english(build.warnings)).toEqual([]);
  });

  it('is null while the mapping is refused', () => {
    let s = adoptBatch(emptySession(), [readEaf(TREE, 'story.eaf')]);
    s = setRole(s, keyOf(s, 'tx'), ROLES.OFF);
    expect(sessionProblems(s).length).toBeGreaterThan(0);
    expect(sessionBuild(s, { media: matchMediaFiles(s.files, []) })).toBeNull();
  });
});

describe('reading a file', () => {
  it('reads each kind by its extension', async () => {
    const srt = await readAnnotationFile(
      new File(['1\n00:00:00,000 --> 00:00:01,000\nhola\n'], 'a.srt'),
    );
    const parsed = await readAnnotationFile(new File([TREE], 'b.eaf'));
    expect(srt.fileName).toBe('a.srt');
    expect(parsed.tiers.map((t) => t.id)).toEqual(['tx', 'ft', 'note']);
  });
});
