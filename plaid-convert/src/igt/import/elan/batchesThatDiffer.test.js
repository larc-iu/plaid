import { describe, it, expect } from 'vitest';
import { readEaf } from './readEaf.js';
import { compareSchemas, validateBatch, ROLES } from './schema.js';
import { buildElanBatch, defaultFieldName, matchMediaFiles } from './buildDocuments.js';
import { emptySession, sessionBuild } from './session.js';
import { addFiles, BECOMES, dropFile, rowsOf, setRow, startTable } from './table.js';
import { adoptBatch, presetRoles, setRole } from '../../../../test/elanRoles.js';
import { english } from '../../../../test/english.js';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { convert, describe as describeImport } from '../../../convert.js';
import { uuidv7 } from '../../../client/ids.js';

// Batches whose files differ in every way the review has met: a tier missing,
// renamed, under another parent, of another type, speakers by the dozen, a
// tier read as two things, the sentences named two ways, names that differ
// only in case, three tree shapes at once, and a batch of one. Each says what
// the table shows, what the import gives, and that every file is imported
// whole. Every file here is made up.

// The types the files use: what ELAN calls each tier's constraint.
const TYPES = {
  utt: null,
  words: 'Symbolic_Subdivision',
  morphs: 'Symbolic_Subdivision',
  free: 'Symbolic_Association',
  note: 'Symbolic_Association',
  timed: 'Time_Subdivision',
};

/**
 * An .eaf of `tiers`, each `{id, type, parent?, participant?, values}`. A top
 * tier's values are its sentences, one string each, a second apart. A tier
 * under it reads its values at its parent's annotations: one string each for
 * an association, a list for a subdivision, so a word tier is a list per
 * sentence and its gloss tier a list per sentence too.
 */
function eafOf(tiers) {
  const slots = [];
  const paths = new Map();
  const at = (values, path) => path.reduce((v, i) => (v == null ? v : v[i]), values);
  const body = tiers.map((t) => {
    const anns = [];
    const own = [];
    if (!t.parent) {
      t.values.forEach((value, i) => {
        const s1 = `ts${slots.length + 1}`;
        slots.push([s1, i * 1000]);
        const s2 = `ts${slots.length + 1}`;
        slots.push([s2, i * 1000 + 900]);
        const id = `${t.id}-${i}`;
        own.push([i]);
        anns.push(
          `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
        );
      });
    } else {
      const parentPaths = paths.get(t.parent);
      const subdivides = TYPES[t.type] === 'Symbolic_Subdivision';
      for (const path of parentPaths) {
        const ref = `${t.parent}-${path.join('-')}`;
        if (!subdivides) {
          const value = at(t.values, path);
          if (value == null) continue;
          own.push(path);
          anns.push(
            `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${t.id}-${path.join('-')}" ANNOTATION_REF="${ref}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`,
          );
          continue;
        }
        (at(t.values, path) ?? []).forEach((value, j) => {
          const id = `${t.id}-${[...path, j].join('-')}`;
          const prev = j ? ` PREVIOUS_ANNOTATION="${t.id}-${[...path, j - 1].join('-')}"` : '';
          own.push([...path, j]);
          anns.push(
            `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${ref}"${prev}><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`,
          );
        });
      }
    }
    paths.set(t.id, own);
    const parent = t.parent ? ` PARENT_REF="${t.parent}"` : '';
    const who = t.participant ? ` PARTICIPANT="${t.participant}"` : '';
    return `<TIER TIER_ID="${t.id}" LINGUISTIC_TYPE_REF="${t.type}"${parent}${who}>${anns.join('')}</TIER>`;
  });
  const types = Object.entries(TYPES)
    .map(
      ([id, c]) =>
        `<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="${id}" TIME_ALIGNABLE="${c === null || c === 'Time_Subdivision'}"${c ? ` CONSTRAINTS="${c}"` : ''}/>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.map(([id, v]) => `<TIME_SLOT TIME_SLOT_ID="${id}" TIME_VALUE="${v}"/>`).join('')}</TIME_ORDER>
${body.join('\n')}
${types}
</ANNOTATION_DOCUMENT>`;
}

const file = (name, tiers) => readEaf(eafOf(tiers), name);

// The sentences, words and a gloss on each word, as most files here have them.
const SENTENCES = ['los perros', 'el gato'];
const WORDS = [
  ['los', 'perros'],
  ['el', 'gato'],
];
const GLOSSES = [
  ['the', 'dogs'],
  ['the', 'cat'],
];
const TRANSLATIONS = ['the dogs', 'the cat'];

const plain = ({ sentences = 'tx', words = 'wd', gloss = 'gl', translation = 'ft' } = {}) =>
  [
    { id: sentences, type: 'utt', values: SENTENCES },
    words && { id: words, type: 'words', parent: sentences, values: WORDS },
    words && gloss && { id: gloss, type: 'free', parent: words, values: GLOSSES },
    translation && { id: translation, type: 'free', parent: sentences, values: TRANSLATIONS },
  ].filter(Boolean);

/**
 * The roles a person who gives the sentences to every top tier with
 * annotations (or to the tiers named `tops`) gets: those, and what the
 * files' structure sets under them. Nothing in the files is guessed.
 */
const preset = (result, tops) => {
  const chosen = result.nodes.filter(
    (n) => !n.parentKey && n.annotationCount && (!tops || tops.includes(n.baseName)),
  );
  const roles = Object.fromEntries(chosen.map((n) => [n.key, ROLES.UTTERANCE]));
  for (const n of result.nodes) {
    if (!n.parentKey && tops && !tops.includes(n.baseName)) roles[n.key] = ROLES.OFF;
  }
  return presetRoles(result, roles, new Set(Object.keys(roles)));
};

/** The table as the screen lists it: name, files, role, the rows it points at. */
const table = (result, roles = preset(result)) =>
  result.nodes.map((n) => ({
    name: n.baseName,
    files: n.files,
    role: roles[n.key],
    others: n.others.map((k) => result.nodes.find((o) => o.key === k).baseName),
  }));

/**
 * Build the batch under `roles`, and check that every file came in
 * whole: a document each, in order, with all of its sentences (`sentences`
 * by file name where a file has more than two).
 */
const importAll = (result, roles = preset(result), sentences = {}) => {
  expect(english(validateBatch(result, roles))).toEqual([]);
  const fieldNames = Object.fromEntries(result.nodes.map((n) => [n.key, defaultFieldName(n)]));
  const built = buildElanBatch(result, roles, { fieldNames });
  expect(built.documents.map((d) => d.id)).toEqual(result.files.map((f) => f.fileName));
  for (const doc of built.documents) expect(doc.sentences).toHaveLength(sentences[doc.id] ?? 2);
  return built;
};

const sentenceFields = (doc) => doc.sentences.map((s) => s.fields);
const wordFields = (doc) => doc.words.map((w) => w.fields);

describe('a batch whose files differ', () => {
  it('a tier some files lack: a row those files do not fill', () => {
    const result = compareSchemas([
      file('a.eaf', plain()),
      file('b.eaf', plain()),
      file('c.eaf', plain({ translation: null })),
    ]);
    expect(table(result)).toEqual([
      { name: 'tx', files: ['a.eaf', 'b.eaf', 'c.eaf'], role: ROLES.UTTERANCE, others: [] },
      { name: 'wd', files: ['a.eaf', 'b.eaf', 'c.eaf'], role: ROLES.WORD, others: [] },
      { name: 'gl', files: ['a.eaf', 'b.eaf', 'c.eaf'], role: ROLES.WORD_FIELD, others: [] },
      { name: 'ft', files: ['a.eaf', 'b.eaf'], role: ROLES.SENTENCE_FIELD, others: [] },
    ]);
    const built = importAll(result);
    expect(sentenceFields(built.documents[0])).toEqual([{ ft: 'the dogs' }, { ft: 'the cat' }]);
    expect(sentenceFields(built.documents[2])).toEqual([{}, {}]);
  });

  it('a tier renamed in some files: a row for each name, nothing joined by likeness', () => {
    const result = compareSchemas([
      file('a.eaf', plain()),
      file('b.eaf', plain({ translation: 'translation' })),
    ]);
    expect(table(result).filter((r) => r.role === ROLES.SENTENCE_FIELD)).toEqual([
      { name: 'ft', files: ['a.eaf'], role: ROLES.SENTENCE_FIELD, others: [] },
      { name: 'translation', files: ['b.eaf'], role: ROLES.SENTENCE_FIELD, others: [] },
    ]);
    const built = importAll(result);
    expect(sentenceFields(built.documents[1])[0]).toEqual({ translation: 'the dogs' });
    // Named one field, both files write it.
    const ft = result.nodes.find((n) => n.baseName === 'ft').key;
    const tr = result.nodes.find((n) => n.baseName === 'translation').key;
    const one = buildElanBatch(result, preset(result), {
      fieldNames: { [ft]: 'Translation', [tr]: 'Translation' },
    });
    expect(one.schema.fields.filter((f) => f.scope === 'Sentence')).toEqual([
      { name: 'Translation', scope: 'Sentence' },
    ]);
    expect(one.documents.map((d) => d.sentences[1].fields)).toEqual([
      { Translation: 'the cat' },
      { Translation: 'the cat' },
    ]);
  });

  it('a tier under another parent: a row for each thing it is, each answered on its own', () => {
    // `note` is on the words in one file and on the sentences in the other.
    const result = compareSchemas([
      file('a.eaf', [...plain(), { id: 'note', type: 'note', parent: 'wd', values: GLOSSES }]),
      file('b.eaf', [...plain(), { id: 'note', type: 'note', parent: 'tx', values: TRANSLATIONS }]),
    ]);
    expect(table(result).filter((r) => r.name === 'note')).toEqual([
      { name: 'note', files: ['a.eaf'], role: ROLES.WORD_FIELD, others: ['note'] },
      { name: 'note', files: ['b.eaf'], role: ROLES.SENTENCE_FIELD, others: ['note'] },
    ]);
    const built = importAll(result);
    expect(wordFields(built.documents[0])[1]).toEqual({ gl: 'dogs', note: 'dogs' });
    expect(sentenceFields(built.documents[1])[1]).toEqual({ ft: 'the cat', note: 'the cat' });
    // Left out in one file only.
    const [onWords] = result.nodes.filter((n) => n.baseName === 'note');
    const off = importAll(result, { ...preset(result), [onWords.key]: ROLES.OFF });
    expect(wordFields(off.documents[0])[1]).toEqual({ gl: 'dogs' });
    expect(sentenceFields(off.documents[1])[1]).toEqual({ ft: 'the cat', note: 'the cat' });
  });

  it('a tier of another type: a row for each type, and a tier left out joins only its own type', () => {
    const result = compareSchemas([
      file('a.eaf', [...plain(), { id: 'note', type: 'note', parent: 'tx', values: SENTENCES }]),
      file('b.eaf', [...plain(), { id: 'note', type: 'free', parent: 'tx', values: SENTENCES }]),
    ]);
    // Two tree shapes, and a row for each type: what a tier becomes never
    // joins rows.
    expect(result.groups).toHaveLength(2);
    expect(table(result).filter((r) => r.name === 'note')).toEqual([
      { name: 'note', files: ['a.eaf'], role: ROLES.SENTENCE_FIELD, others: ['note'] },
      { name: 'note', files: ['b.eaf'], role: ROLES.SENTENCE_FIELD, others: ['note'] },
    ]);
    importAll(result);
    // A top tier not given the sentences left out, and a tier left out joins only its own type.
    const loose = compareSchemas([
      file('a.eaf', [...plain(), { id: 'comment', type: 'utt', values: ['', ''] }]),
      file('b.eaf', [...plain(), { id: 'comment', type: 'timed', values: ['', ''] }]),
    ]);
    const sentences = preset(loose, ['tx']);
    expect(table(loose, sentences).filter((r) => r.name === 'comment')).toEqual([
      { name: 'comment', files: ['a.eaf'], role: ROLES.OFF, others: ['comment'] },
      { name: 'comment', files: ['b.eaf'], role: ROLES.OFF, others: ['comment'] },
    ]);
    importAll(loose, sentences);
  });

  it('speakers by participant and by name, more in some files than in others', () => {
    const speaker = (who, values) => [
      { id: `tx@${who}`, type: 'utt', participant: who, values },
      { id: `ft@${who}`, type: 'free', parent: `tx@${who}`, participant: who, values },
    ];
    // By participant, one schema whatever the number of speakers.
    const byParticipant = compareSchemas([
      file('a.eaf', speaker('Ana', SENTENCES)),
      file('b.eaf', [...speaker('Ana', SENTENCES), ...speaker('Bo', ['sí', 'no'])]),
    ]);
    expect(table(byParticipant)).toEqual([
      { name: 'tx', files: ['a.eaf', 'b.eaf'], role: ROLES.UTTERANCE, others: [] },
      { name: 'ft', files: ['a.eaf', 'b.eaf'], role: ROLES.SENTENCE_FIELD, others: [] },
    ]);
    const built = importAll(byParticipant, preset(byParticipant), { 'b.eaf': 4 });
    expect(built.documents[1].body).toBe('los perros\nsí\nel gato\nno');
    // By name, a second speaker's tiers are rows of their own that only some
    // files fill, left out here.
    const byName = compareSchemas([
      file('a.eaf', plain({ sentences: 'Ana', translation: 'Ana-ft', words: null })),
      file('b.eaf', [
        ...plain({ sentences: 'Ana', translation: 'Ana-ft', words: null }),
        ...plain({ sentences: 'Bo', translation: 'Bo-ft', words: null }),
      ]),
    ]);
    const anaOnly = preset(byName, ['Ana']);
    expect(table(byName, anaOnly).map((r) => [r.name, r.files.length, r.role])).toEqual([
      ['Ana', 2, ROLES.UTTERANCE],
      ['Ana-ft', 2, ROLES.SENTENCE_FIELD],
      ['Bo', 1, ROLES.OFF],
      ['Bo-ft', 1, ROLES.OFF],
    ]);
    const bo = byName.nodes.find((n) => n.baseName === 'Bo').key;
    importAll(byName, anaOnly);
    const both = importAll(byName, { ...preset(byName), [bo]: ROLES.UTTERANCE }, { 'b.eaf': 4 });
    expect(both.documents[1].body).toBe('los perros\nlos perros\nel gato\nel gato');
  });

  it('one name read as words in one tree shape and as a field in another', () => {
    // `w` divides the sentences in one file and translates them in the other.
    const result = compareSchemas([
      file('a.eaf', [
        { id: 'tx', type: 'utt', values: SENTENCES },
        { id: 'w', type: 'words', parent: 'tx', values: WORDS },
      ]),
      file('b.eaf', [
        { id: 'tx', type: 'utt', values: SENTENCES },
        { id: 'w', type: 'free', parent: 'tx', values: TRANSLATIONS },
      ]),
    ]);
    expect(table(result)).toEqual([
      { name: 'tx', files: ['a.eaf', 'b.eaf'], role: ROLES.UTTERANCE, others: [] },
      { name: 'w', files: ['a.eaf'], role: ROLES.WORD, others: ['w'] },
      { name: 'w', files: ['b.eaf'], role: ROLES.SENTENCE_FIELD, others: ['w'] },
    ]);
    // The rows keep the keys the table had before files could differ.
    expect(result.nodes.map((n) => n.key)).toEqual(['tx:utt', 'tx:utt/w:words', 'tx:utt/w:free']);
    const built = importAll(result);
    expect(
      built.documents[0].words.map((w) => built.documents[0].body.slice(w.begin, w.end)),
    ).toEqual(['los', 'perros', 'el', 'gato']);
    expect(sentenceFields(built.documents[1])).toEqual([{ w: 'the dogs' }, { w: 'the cat' }]);
  });

  it('the sentences named two ways: a row each, each over its own rows, and a file with none named', () => {
    // A row points at the rows of its name elsewhere, never at rows that
    // only become the same thing.
    const result = compareSchemas([
      file('a.eaf', plain({ sentences: 'Phrase' })),
      file('b.eaf', plain({ sentences: 'Phrase' })),
      file('c.eaf', plain({ sentences: 'utterance' })),
    ]);
    const ab = ['a.eaf', 'b.eaf'];
    expect(table(result)).toEqual([
      { name: 'Phrase', files: ab, role: ROLES.UTTERANCE, others: [] },
      { name: 'wd', files: ab, role: ROLES.WORD, others: ['wd'] },
      { name: 'gl', files: ab, role: ROLES.WORD_FIELD, others: ['gl'] },
      { name: 'ft', files: ab, role: ROLES.SENTENCE_FIELD, others: ['ft'] },
      { name: 'utterance', files: ['c.eaf'], role: ROLES.UTTERANCE, others: [] },
      { name: 'wd', files: ['c.eaf'], role: ROLES.WORD, others: ['wd'] },
      { name: 'gl', files: ['c.eaf'], role: ROLES.WORD_FIELD, others: ['gl'] },
      { name: 'ft', files: ['c.eaf'], role: ROLES.SENTENCE_FIELD, others: ['ft'] },
    ]);
    // Each row keyed by its own tier, and drawn under the parent it has.
    expect(result.nodes.map((n) => [n.key, n.parentKey])).toEqual([
      ['Phrase:utt', null],
      ['Phrase:utt/wd:words', 'Phrase:utt'],
      ['Phrase:utt/wd:words/gl:free', 'Phrase:utt/wd:words'],
      ['Phrase:utt/ft:free', 'Phrase:utt'],
      ['utterance:utt', null],
      ['utterance:utt/wd:words', 'utterance:utt'],
      ['utterance:utt/wd:words/gl:free', 'utterance:utt/wd:words'],
      ['utterance:utt/ft:free', 'utterance:utt'],
    ]);
    const utterance = result.nodes[4];
    const built = importAll(result);
    expect(built.documents[2].body).toBe('los perros\nel gato');
    // Leaving one out names its file, and the tiers below it.
    const off = { ...preset(result), [utterance.key]: ROLES.OFF };
    expect(english(validateBatch(result, off))).toEqual([
      '1 of 3 files has no tier set to Sentences: c.eaf.',
      '"wd" is words, so its parent tier must be sentences. In 1 of 3 files: c.eaf.',
      '"ft" is a sentence field, so it must sit under the sentences. In 1 of 3 files: c.eaf.',
    ]);
    // Each names its row, so the line links to it (RP20 H2).
    expect(validateBatch(result, off)[1].values.rows).toEqual([
      result.nodes.find((n) => n.label === 'wd' || n.baseName === 'wd')?.key ?? expect.any(String),
    ]);
  });

  it('names that differ only in case or spacing: a row each, nothing joined by likeness', () => {
    const parsed = [
      file('a.eaf', plain({ sentences: 'Phrase', translation: 'ft' })),
      file('b.eaf', plain({ sentences: 'phrase', translation: 'ft ' })),
    ];
    let s = adoptBatch(emptySession(), parsed);
    expect(table(s.comparison).map((r) => [r.name, r.files, r.others])).toEqual([
      ['Phrase', ['a.eaf'], []],
      ['wd', ['a.eaf'], ['wd']],
      ['gl', ['a.eaf'], ['gl']],
      ['ft', ['a.eaf'], []],
      ['phrase', ['b.eaf'], []],
      ['wd', ['b.eaf'], ['wd']],
      ['gl', ['b.eaf'], ['gl']],
      ['ft ', ['b.eaf'], []],
    ]);
    // Apart, both import as they are.
    s = setRole(setRole(s, 'Phrase:utt', ROLES.UTTERANCE), 'phrase:utt', ROLES.UTTERANCE);
    const apart = sessionBuild(s, { media: matchMediaFiles(s.files, []) });
    expect(apart.documents.map((d) => d.sentences.length)).toEqual([2, 2]);
  });

  it('three tree shapes at once, each file whole', () => {
    const result = compareSchemas([
      file('a.eaf', plain()),
      file('b.eaf', plain()),
      file('c.eaf', [...plain(), { id: 'note', type: 'note', parent: 'wd', values: GLOSSES }]),
      file('d.eaf', [
        ...plain({ sentences: 'utt' }),
        { id: 'note', type: 'note', parent: 'utt', values: TRANSLATIONS },
      ]),
      file('e.eaf', plain({ words: 'words', gloss: 'gl' })),
    ]);
    expect(result.groups.map((g) => g.files.length)).toEqual([2, 1, 1, 1]);
    // Each row under the parent it has: a row under a row of sentences or
    // words that other files name otherwise is a row of its own.
    expect(
      table(result).map((r) => [r.name, r.files.join(' '), r.role, r.others.join(' ')]),
    ).toEqual([
      ['tx', 'a.eaf b.eaf c.eaf e.eaf', 'utterance', ''],
      ['wd', 'a.eaf b.eaf c.eaf', 'word', 'wd'],
      ['gl', 'a.eaf b.eaf c.eaf', 'wordField', 'gl gl'],
      ['note', 'c.eaf', 'wordField', 'note'],
      ['ft', 'a.eaf b.eaf c.eaf e.eaf', 'sentenceField', 'ft'],
      ['words', 'e.eaf', 'word', ''],
      ['gl', 'e.eaf', 'wordField', 'gl gl'],
      ['utt', 'd.eaf', 'utterance', ''],
      ['wd', 'd.eaf', 'word', 'wd'],
      ['gl', 'd.eaf', 'wordField', 'gl gl'],
      ['ft', 'd.eaf', 'sentenceField', 'ft'],
      ['note', 'd.eaf', 'sentenceField', 'note'],
    ]);
    const built = importAll(result);
    expect(built.documents.map((d) => d.words.length)).toEqual([4, 4, 4, 4, 4]);
    expect(wordFields(built.documents[4])[0]).toEqual({ gl: 'the' });
  });

  it('a batch of one: no row points elsewhere and a problem names no file', () => {
    const result = compareSchemas([file('a.eaf', plain())]);
    expect(result.nodes.every((n) => n.others.length === 0 && n.files.length === 1)).toBe(true);
    const tx = result.nodes[0].key;
    expect(english(validateBatch(result, { ...preset(result), [tx]: ROLES.OFF }))).toEqual([
      'Choose which tier holds the sentences. Every import needs one.',
      '"wd" is words, so its parent tier must be sentences.',
      '"ft" is a sentence field, so it must sit under the sentences.',
    ]);
    importAll(result);
  });

  it('names every file with no sentences, so each can be found (RP16 M4)', () => {
    const names = Array.from({ length: 8 }, (_, i) => `f${i + 1}.eaf`);
    const result = compareSchemas([
      file('x.eaf', plain({ sentences: 'Phrase' })),
      ...names.map((n) => file(n, plain({ sentences: 'utterance' }))),
    ]);
    // The larger group's sentences come first, and the one file's second.
    const utterance = result.nodes.find((n) => n.baseName === 'utterance');
    expect(utterance.files).toEqual(names);
    expect(
      english(validateBatch(result, { ...preset(result), [utterance.key]: ROLES.OFF }))[0],
    ).toBe(
      '8 of 9 files have no tier set to Sentences: f1.eaf, f2.eaf, f3.eaf, f4.eaf, f5.eaf, f6.eaf, f7.eaf, f8.eaf.',
    );
  });

  it('names the files that import with no sentences, and the tier left empty in each', () => {
    // Pause is filled in two files and empty in the third, one tree shape,
    // and given the sentences.
    const pause = (values) => [
      { id: 'ID', type: 'utt', values: ['1', '2'] },
      { id: 'Pause', type: 'utt', values },
    ];
    const result = compareSchemas([
      file('x.eaf', pause(['uh', 'um', 'hm'])),
      file('y.eaf', pause(['ah', 'oh', 'eh'])),
      file('z.eaf', pause(['', '', ''])),
    ]);
    expect(result.groups).toHaveLength(1);
    const pauses = preset(result, ['Pause']);
    expect(table(result, pauses).map((r) => [r.name, r.role])).toEqual([
      ['ID', ROLES.OFF],
      ['Pause', ROLES.UTTERANCE],
    ]);
    // Not a problem: the import goes ahead and says so before it runs.
    expect(validateBatch(result, pauses)).toEqual([]);
    const built = buildElanBatch(result, pauses, { fieldNames: {} });
    expect(built.documents.map((d) => d.sentences.length)).toEqual([3, 3, 0]);
    expect(english(built.warnings)).toEqual(['1 of 3 files has no sentences: z.eaf.']);
    expect(english(built.documents[2].warnings)).toEqual([
      'Skipped 3 empty annotations on the tier "Pause" in z.eaf.',
    ]);
    // Six of them: five named, then how many more.
    const many = compareSchemas([
      file('x.eaf', pause(['uh', 'um', 'hm'])),
      ...['a', 'b', 'c', 'd', 'e', 'f'].map((n) => file(`${n}.eaf`, pause(['', '', '']))),
    ]);
    expect(
      english(buildElanBatch(many, preset(many, ['Pause']), { fieldNames: {} }).warnings),
    ).toEqual(['6 of 7 files have no sentences: a.eaf, b.eaf, c.eaf, d.eaf, e.eaf and 1 more.']);
  });

  it('keeps a choice made on a split row when another file is removed', () => {
    let t = addFiles(startTable(), [
      file('b.eaf', plain({ sentences: 'Phrase' })),
      file('c.eaf', plain({ sentences: 'utterance' })),
      file('d.eaf', plain({ sentences: 'Phrase' })),
      file('e.eaf', plain({ sentences: 'utterance' })),
    ]);
    const phrase = rowsOf(t).find((r) => r.label === 'Phrase').key;
    t = setRow(t, phrase, { becomes: BECOMES.OUT });
    for (const gone of ['b.eaf', 'c.eaf']) {
      const less = dropFile(t, gone);
      const row = rowsOf(less).find((r) => r.label === 'Phrase');
      expect([row.key, row.becomes]).toEqual([phrase, BECOMES.OUT]);
    }
  });

  // REV2-TIERGATE S1: three files with Pause filled, two with ID filled and
  // a third tier.
  const pausedFile = (name) =>
    file(name, [
      { id: 'ID', type: 'utt', values: ['1', '2'] },
      { id: 'Pause', type: 'utt', values: ['uh', 'um', 'hm'] },
    ]);
  const notedFile = (name, values) =>
    file(name, [
      { id: 'ID', type: 'utt', values },
      { id: 'Pause', type: 'utt', values: ['uh'] },
      { id: 'Extra', type: 'utt', values: ['x'] },
    ]);
  const fiveFiles = () => [
    pausedFile('p1.eaf'),
    pausedFile('p2.eaf'),
    pausedFile('p3.eaf'),
    notedFile('n1.eaf', ['uno dos']),
    notedFile('n2.eaf', ['tres cuatro']),
  ];
  // The table's settings are filed by row key (table.js), so they hold as
  // files are picked again.
  const rowOf = (t, name, file) =>
    t.session.comparison.nodes.find((n) => n.baseName === name && n.files.includes(file)).key;
  const becomesOf = (t, key) => rowsOf(t).find((r) => r.key === key)?.becomes ?? null;

  it('carries a choice onto the row of the same key only, as files are picked again', () => {
    let t = addFiles(startTable(), fiveFiles());
    t = setRow(t, rowOf(t, 'ID', 'p1.eaf'), { becomes: BECOMES.SENTENCES });
    t = setRow(t, rowOf(t, 'Pause', 'p1.eaf'), { becomes: BECOMES.OUT });
    t = addFiles(t, [notedFile('n3.eaf', ['cinco']), notedFile('n4.eaf', ['seis'])]);
    // ID and Pause are one row each in both shapes, so the noted files take
    // the same settings.
    expect(becomesOf(t, rowOf(t, 'ID', 'p1.eaf'))).toBe(BECOMES.SENTENCES);
    expect(becomesOf(t, rowOf(t, 'Pause', 'p1.eaf'))).toBe(BECOMES.OUT);
    expect(becomesOf(t, rowOf(t, 'ID', 'n1.eaf'))).toBe(BECOMES.SENTENCES);
    // So too when the files are removed one by one.
    for (const gone of ['p1.eaf', 'p2.eaf', 'n1.eaf']) {
      t = dropFile(t, gone);
      expect(becomesOf(t, rowOf(t, 'ID', 'p3.eaf'))).toBe(BECOMES.SENTENCES);
      expect(becomesOf(t, rowOf(t, 'Pause', 'p3.eaf'))).toBe(BECOMES.OUT);
      expect(becomesOf(t, rowOf(t, 'ID', 'n2.eaf'))).toBe(BECOMES.SENTENCES);
    }
  });

  it('keeps a row not chosen not chosen as files come and go, and a choice on its key', () => {
    // ID and Pause are one row each in both shapes: a name and type at one
    // place is one row, whatever the tier becomes in each file.
    let t = addFiles(startTable(), fiveFiles());
    const all = () => rowsOf(t).map((r) => [r.key, r.row.fileCount, r.becomes]);
    expect(all()).toEqual([
      ['ID:utt', 5, null],
      ['Pause:utt', 5, null],
      ['Extra:utt', 2, null],
    ]);
    t = setRow(t, 'Pause:utt', { becomes: BECOMES.SENTENCES });
    t = dropFile(dropFile(t, 'p1.eaf'), 'p2.eaf');
    expect(all().map(([k, , b]) => [k, b])).toEqual([
      ['ID:utt', null],
      ['Pause:utt', BECOMES.SENTENCES],
      ['Extra:utt', null],
    ]);
    t = addFiles(t, fiveFiles());
    expect(all().map(([k, , b]) => [k, b])).toEqual([
      ['ID:utt', null],
      ['Pause:utt', BECOMES.SENTENCES],
      ['Extra:utt', null],
    ]);
  });

  it('joins a tier to the row made from its own place, so the note under ftA is one row in every file', () => {
    // The largest shape has a note under ftA and under ftB (n@A and n@B: the
    // tier n of speakers A and B, by the name rule). Two smaller shapes have
    // only ftA's note, which joins the row from its own place.
    const big = (name) =>
      file(name, [
        { id: 'tx', type: 'utt', values: SENTENCES },
        { id: 'ftA', type: 'free', parent: 'tx', values: TRANSLATIONS },
        { id: 'n@A', type: 'note', parent: 'ftA', values: ['a', 'b'] },
        { id: 'ftB', type: 'free', parent: 'tx', values: TRANSLATIONS },
        { id: 'n@B', type: 'note', parent: 'ftB', values: ['c', 'd'] },
      ]);
    const small = (name, extra) =>
      file(name, [
        { id: 'tx', type: 'utt', values: SENTENCES },
        { id: 'ftA', type: 'free', parent: 'tx', values: TRANSLATIONS },
        { id: 'n@A', type: 'note', parent: 'ftA', values: ['a', 'b'] },
        { id: extra, type: 'free', parent: 'tx', values: TRANSLATIONS },
      ]);
    const result = compareSchemas([
      big('a.eaf'),
      big('b.eaf'),
      big('c.eaf'),
      small('d.eaf', 'x'),
      small('e.eaf', 'y'),
    ]);
    const notes = result.nodes.filter((n) => n.baseName === 'n');
    expect(notes.map((n) => [n.key, n.fileCount])).toEqual([
      ['tx:utt/ftA:free/n:note', 5],
      ['tx:utt/ftB:free/n:note', 3],
    ]);
  });

  it('keys the rows of two places the same in either file order', () => {
    // As in LSE RADIS: a role tier under the sentences in one tree shape and
    // under the translation in another, a row at each place. Shapes of equal
    // size are read in the order of their first file name.
    const direct = (name) =>
      file(name, [
        { id: 'tx', type: 'utt', values: SENTENCES },
        { id: 'Rol', type: 'free', parent: 'tx', values: ['a', 'b'] },
      ]);
    const nested = (name) =>
      file(name, [
        { id: 'tx', type: 'utt', values: SENTENCES },
        { id: 'ft', type: 'free', parent: 'tx', values: TRANSLATIONS },
        { id: 'Rol', type: 'note', parent: 'ft', values: ['c', 'd'] },
      ]);
    const rows = (batch) =>
      compareSchemas(batch).nodes.map((n) => [n.key, n.fileCount, n.parentKey]);
    const one = rows([direct('a.eaf'), nested('b.eaf')]);
    expect(rows([nested('b.eaf'), direct('a.eaf')])).toEqual(one);
    expect(one.filter(([key]) => key.includes('Rol'))).toEqual([
      ['tx:utt/Rol:free', 1, 'tx:utt'],
      ['tx:utt/ft:free/Rol:note', 1, 'tx:utt/ft:free'],
    ]);
    // So with two files a shape, given in any order.
    const two = rows([direct('a.eaf'), direct('c.eaf'), nested('b.eaf'), nested('d.eaf')]);
    expect(rows([nested('d.eaf'), direct('c.eaf'), nested('b.eaf'), direct('a.eaf')])).toEqual(two);
  });

  it('names at most twenty of the rows elsewhere, and counts them all, however many names', () => {
    // A sentence tier of its own name in each of sixty files, each with a
    // translation: sixty rows named ft, under sixty rows of sentences.
    const result = compareSchemas(
      Array.from({ length: 60 }, (_, i) =>
        file(`f${i}.eaf`, plain({ sentences: `Speaker${i}`, words: null })),
      ),
    );
    const sentences = result.nodes.filter((n) => !n.parentKey);
    expect(sentences).toHaveLength(60);
    for (const row of sentences) expect(row.others).toEqual([]);
    const translations = result.nodes.filter((n) => n.baseName === 'ft');
    expect(translations.map((n) => n.fileCount)).toEqual(Array(60).fill(1));
    for (const row of translations) {
      expect(row.others).toHaveLength(20);
      expect(row.otherCount).toBe(59);
      expect(row.others).not.toContain(row.key);
    }
  });

  it('a TextGrid-like pick of the sentences reads only its own row again', () => {
    // Two rows of one tier id in different files: a pick on one is the
    // other's business in no way.
    const parsed = [
      file('a.eaf', [
        { id: 'tx', type: 'utt', values: SENTENCES },
        { id: 'w', type: 'words', parent: 'tx', values: WORDS },
      ]),
      file('b.eaf', [
        { id: 'tx', type: 'utt', values: SENTENCES },
        { id: 'w', type: 'free', parent: 'tx', values: TRANSLATIONS },
      ]),
    ];
    let s = adoptBatch(emptySession(), parsed);
    const [tx, words, field] = s.comparison.nodes;
    s = setRole(s, tx.key, ROLES.UTTERANCE);
    s = setRole(s, field.key, ROLES.OFF);
    expect(s.roles[words.key]).toBe(ROLES.WORD);
    expect(s.roles[field.key]).toBe(ROLES.OFF);
    expect([...s.rolesChosen]).toEqual([tx.key, field.key]);
  });
});

describe('the package with files that differ', () => {
  const given = (options) => ({
    mint: uuidv7,
    exportedAt: '2026-12-10T12:00:00.000Z',
    ...options,
  });
  const bytesOf = (name, tiers) => ({ name, bytes: strToU8(eafOf(tiers)) });
  // Two tree shapes of one place: Pause filled, or a note on ID.
  const paused = (name) =>
    bytesOf(name, [
      { id: 'ID', type: 'utt', values: ['1', '2'] },
      { id: 'Pause', type: 'utt', values: ['uh', 'um', 'hm'] },
    ]);
  const noted = (name) =>
    bytesOf(name, [
      { id: 'ID', type: 'utt', values: ['1', '2'] },
      { id: 'N', type: 'note', parent: 'ID', values: ['a', 'b'] },
      { id: 'Pause', type: 'utt', values: ['uh'] },
    ]);
  const files = () => [
    bytesOf('a.eaf', plain({ sentences: 'Phrase' })),
    bytesOf('b.eaf', plain({ sentences: 'Phrase' })),
    bytesOf('c.eaf', plain({ sentences: 'utterance' })),
  ];

  it('describes a row for each name, with its files and the rows of the others', async () => {
    const first = await describeImport(files(), given({ from: 'eaf' }));
    expect(first.problems.map(english)).toEqual([
      expect.stringMatching(/^Choose what each of these tiers becomes/),
    ]);
    const sentences = {
      roles: {
        value: {
          'Phrase:utt': ROLES.UTTERANCE,
          'utterance:utt': ROLES.UTTERANCE,
          'Phrase:utt/wd:words': ROLES.WORD,
          'utterance:utt/wd:words': ROLES.WORD,
        },
      },
    };
    const described = await describeImport(files(), given({ from: 'eaf', choices: sentences }));
    expect(described.problems).toEqual([]);
    const items = described.choices.roles.items;
    expect(
      items.map((i) => [i.key, i.about.fileCount, i.about.files ?? null, i.about.others ?? null]),
    ).toEqual([
      ['Phrase:utt', 2, ['a.eaf', 'b.eaf'], null],
      ['Phrase:utt/wd:words', 2, ['a.eaf', 'b.eaf'], ['utterance:utt/wd:words']],
      ['Phrase:utt/wd:words/gl:free', 2, ['a.eaf', 'b.eaf'], ['utterance:utt/wd:words/gl:free']],
      ['Phrase:utt/ft:free', 2, ['a.eaf', 'b.eaf'], ['utterance:utt/ft:free']],
      ['utterance:utt', 1, ['c.eaf'], null],
      ['utterance:utt/wd:words', 1, ['c.eaf'], ['Phrase:utt/wd:words']],
      ['utterance:utt/wd:words/gl:free', 1, ['c.eaf'], ['Phrase:utt/wd:words/gl:free']],
      ['utterance:utt/ft:free', 1, ['c.eaf'], ['Phrase:utt/ft:free']],
    ]);
    expect(items[1].about.otherCount).toBe(1);
    // Given back as described, it converts, every file whole.
    const out = await convert(
      files(),
      given({ from: 'eaf', to: 'elan', choices: described.choices }),
    );
    const eafs = Object.entries(unzipSync(out.files[0].bytes)).filter(([p]) => p.endsWith('.eaf'));
    expect(eafs).toHaveLength(3);
    for (const [, bytes] of eafs) {
      expect(strFromU8(bytes)).toContain('<ANNOTATION_VALUE>el gato</ANNOTATION_VALUE>');
    }
  });

  it('answers each row on its own', async () => {
    const choices = {
      roles: {
        value: {
          'Phrase:utt': ROLES.UTTERANCE,
          'Phrase:utt/wd:words': ROLES.WORD,
          'utterance:utt': ROLES.OFF,
        },
      },
    };
    const described = await describeImport(files(), given({ from: 'eaf', choices }));
    // What hangs under a tier left out is left out, but for the
    // translation, which may still be the sentences: it waits.
    expect(described.problems.map(english)).toEqual([
      expect.stringMatching(/Not chosen:\s+"ft" \("utterance:utt\/ft:free"\)$/),
    ]);
    await expect(
      convert(files(), given({ from: 'eaf', to: 'plaintext', choices })),
    ).rejects.toThrow(/Not chosen:\s+"ft"/);
  });

  it('keeps a choice made on a row while files are added and removed', async () => {
    // The key a batch of Phrase files alone gave its sentences still names
    // the Phrase row once other files name theirs otherwise, and a saved
    // choice of the utterance row holds with a file more or less.
    const one = { roles: { value: { 'Phrase:utt': ROLES.UTTERANCE, 'utterance:utt': ROLES.OFF } } };
    for (const batch of [
      files(),
      files().slice(1),
      [...files(), bytesOf('0.eaf', plain({ sentences: 'utterance' }))],
    ]) {
      const described = await describeImport(batch, given({ from: 'eaf', choices: one }));
      expect(described.choices.roles.value['utterance:utt']).toBe(ROLES.OFF);
      expect(described.choices.roles.value['Phrase:utt']).toBe(ROLES.UTTERANCE);
    }
  });

  it('gives the rows of two shapes the same bare keys in either file order', async () => {
    // ID and Pause in both shapes: one row each, whatever each becomes.
    const rows = async (batch) =>
      (await describeImport(batch, given({ from: 'eaf' }))).choices.roles;
    const keyed = (roles) =>
      roles.items.map((i) => [i.key, roles.value[i.key]]).sort(([a], [b]) => (a < b ? -1 : 1));
    const one = await rows([paused('p1.eaf'), noted('n1.eaf')]);
    const other = await rows([noted('n1.eaf'), paused('p1.eaf')]);
    expect(keyed(one)).toEqual(keyed(other));
    expect(keyed(one)).toEqual([
      ['ID:utt', null],
      ['ID:utt/N:note', null],
      ['Pause:utt', null],
    ]);
    // A choice saved for the paused files alone holds with the noted ones.
    const saved = { roles: { value: { 'Pause:utt': ROLES.UTTERANCE, 'ID:utt': ROLES.OFF } } };
    const roles = (
      await describeImport(
        [paused('p1.eaf'), noted('n1.eaf'), noted('n2.eaf')],
        given({ from: 'eaf', choices: saved }),
      )
    ).choices.roles;
    // Under the ids left out, the note may still be the sentences: it waits.
    expect(roles.value).toEqual({
      'ID:utt': ROLES.OFF,
      'ID:utt/N:note': null,
      'Pause:utt': ROLES.UTTERANCE,
    });
  });

  it('says before the import which files have no sentences, and converts them', async () => {
    const pause = (values) =>
      eafOf([
        { id: 'ID', type: 'utt', values: ['1', '2'] },
        { id: 'Pause', type: 'utt', values },
      ]);
    const batch = [
      { name: 'x.eaf', bytes: strToU8(pause(['uh', 'um', 'hm'])) },
      { name: 'y.eaf', bytes: strToU8(pause(['ah', 'oh', 'eh'])) },
      { name: 'z.eaf', bytes: strToU8(pause(['', '', ''])) },
    ];
    const out = await convert(
      batch,
      given({
        from: 'eaf',
        to: 'plaintext',
        choices: { roles: { value: { 'Pause:utt': ROLES.UTTERANCE, 'ID:utt': ROLES.OFF } } },
      }),
    );
    expect(out.warnings.map(english)).toEqual(
      expect.arrayContaining([
        '1 of 3 files has no sentences: z.eaf.',
        'Skipped 3 empty annotations on the tier "Pause" in z.eaf.',
      ]),
    );
  });
});
