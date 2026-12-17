import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { ROLES } from './schema.js';
import { sessionBuild, sessionProblems, TEXT_FROM } from './session.js';
import {
  addFiles,
  answer,
  back,
  currentQuestion,
  dropFile,
  FILES_STEP,
  goTo,
  next,
  QUESTION,
  questionsOf,
  REVIEW_STEP,
  SEPARATE,
  startWizard,
  stepsOf,
  wizardSession,
} from './wizard.js';

// The wizard's questions on made-up interlinear files: what is asked, in
// what order, what is preselected, and what each answer makes.

// An .eaf with a sentence tier `utt`, words `wd` under it, morphemes `mb`
// under them with glosses `gl`, a part of speech `ps` on each word, a
// translation `ft` and an empty `note` on each sentence, and a `Language`
// top tier holding one value. `names` renames tiers, `drop` leaves some out.
const eaf = (fileName, { names = {}, drop = [] } = {}) => {
  const n = (id) => names[id] ?? id;
  const sentences = [
    {
      text: 'los perros',
      ft: 'the dogs',
      words: [
        [
          'los',
          'DET',
          [
            ['lo', 'the'],
            ['-s', 'PL'],
          ],
        ],
        [
          'perros',
          'N',
          [
            ['perro', 'dog'],
            ['-s', 'PL'],
          ],
        ],
      ],
    },
    {
      text: 'corren',
      ft: 'they run',
      words: [
        [
          'corren',
          'V',
          [
            ['corr', 'run'],
            ['-en', '3PL'],
          ],
        ],
      ],
    },
  ];
  const slots = [];
  const tiers = { utt: [], wd: [], mb: [], gl: [], ps: [], ft: [], Language: [] };
  let id = 0;
  const ref = (on, value, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="a${++id}" ANNOTATION_REF="${on}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  sentences.forEach((s, i) => {
    slots.push(`<TIME_SLOT TIME_SLOT_ID="t${2 * i}" TIME_VALUE="${i * 1000}"/>`);
    slots.push(`<TIME_SLOT TIME_SLOT_ID="t${2 * i + 1}" TIME_VALUE="${i * 1000 + 900}"/>`);
    const u = `a${++id}`;
    tiers.utt.push(
      `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${u}" TIME_SLOT_REF1="t${2 * i}" TIME_SLOT_REF2="t${2 * i + 1}"><ANNOTATION_VALUE>${s.text}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
    );
    tiers.ft.push(ref(u, s.ft));
    let prevW = null;
    for (const [form, pos, morphs] of s.words) {
      tiers.wd.push(ref(u, form, prevW));
      const w = `a${id}`;
      prevW = w;
      tiers.ps.push(ref(w, pos));
      let prevM = null;
      for (const [m, g] of morphs) {
        tiers.mb.push(ref(w, m, prevM));
        const mm = `a${id}`;
        prevM = mm;
        tiers.gl.push(ref(mm, g));
      }
    }
  });
  slots.push(
    '<TIME_SLOT TIME_SLOT_ID="tl0" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="tl1" TIME_VALUE="1900"/>',
  );
  tiers.Language.push(
    `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="lang" TIME_SLOT_REF1="tl0" TIME_SLOT_REF2="tl1"><ANNOTATION_VALUE>Spanish</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
  );
  const tier = (tid, type, parent, anns) =>
    drop.includes(tid)
      ? ''
      : `<TIER TIER_ID="${n(tid)}" LINGUISTIC_TYPE_REF="${type}"${parent ? ` PARENT_REF="${n(parent)}"` : ''}>${anns.join('')}</TIER>`;
  return readEaf(
    `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.join('')}</TIME_ORDER>
${tier('utt', 'utt', null, tiers.utt)}
${tier('wd', 'sub', 'utt', tiers.wd)}
${tier('mb', 'sub', 'wd', tiers.mb)}
${tier('gl', 'assoc', 'mb', tiers.gl)}
${tier('ps', 'assoc', 'wd', tiers.ps)}
${tier('ft', 'assoc', 'utt', tiers.ft)}
${tier('note', 'assoc', 'utt', [])}
${tier('Language', 'utt', null, tiers.Language)}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`,
    fileName,
  );
};

const keyOf = (w, name) => w.session.comparison.nodes.find((n) => n.baseName === name)?.key;
const kinds = (w) => questionsOf(w).map((q) => q.kind);
const tierQuestion = (w, name) =>
  questionsOf(w).find((q) => q.kind === QUESTION.TIER && q.tier === name);
const media = { byFile: new Map(), tracks: new Map() };
const build = (w) => sessionBuild(wizardSession(w), { media });

// Through every question taking what is preselected.
const nextAll = (w) => {
  let out = w;
  for (let i = 0; i < 50 && out.at !== REVIEW_STEP; i += 1) out = next(out);
  return out;
};

describe('the questions of one layout', () => {
  const w = addFiles(startWizard(), [eaf('a.eaf')]);

  it('asks the sentences, words, morphemes, then each other tier with something in it', () => {
    expect(kinds(w)).toEqual([
      QUESTION.SENTENCES,
      QUESTION.WORDS,
      QUESTION.MORPHEMES,
      QUESTION.TIER,
      QUESTION.TIER,
      QUESTION.TIER,
    ]);
    expect(
      questionsOf(w)
        .filter((q) => q.kind === QUESTION.TIER)
        .map((q) => q.tier),
    ).toEqual(['gl', 'ps', 'ft']);
  });

  it('never asks about a tier with no annotations, and does not import it', () => {
    expect(tierQuestion(w, 'note')).toBeUndefined();
    expect(wizardSession(w).roles[keyOf(w, 'note')]).toBe(ROLES.OFF);
  });

  it('offers each candidate with its count and example values', () => {
    const q = questionsOf(w)[0];
    expect(q.id).toBe('sentences:a.eaf');
    expect(q.candidates.map((c) => c.tier)).toEqual(['utt', 'Language']);
    expect(q.candidates[0]).toEqual({
      row: keyOf(w, 'utt'),
      tier: 'utt',
      count: 2,
      examples: ['los perros', 'corren'],
    });
    const words = questionsOf(w)[1];
    expect(words.candidates[0].examples).toEqual(['los', 'perros', 'corren']);
  });

  it('preselects what the suggestion rule suggests', () => {
    const [sent, words, morphs] = questionsOf(w);
    expect(sent.preselected).toBe(keyOf(w, 'utt'));
    expect(words.preselected).toBe(keyOf(w, 'wd'));
    expect(morphs.preselected).toBe(keyOf(w, 'mb'));
    expect(tierQuestion(w, 'gl').preselected).toEqual({ role: ROLES.MORPH_FIELD, name: 'gl' });
    expect(tierQuestion(w, 'ps').level).toBe('Word');
    expect(tierQuestion(w, 'ft').level).toBe('Sentence');
  });

  it('builds with the preselected answers what the review session would', () => {
    const b = build(w);
    expect(b.documents[0].sentences).toHaveLength(2);
    expect(b.schema.fields.map((f) => `${f.scope}:${f.name}`).sort()).toEqual([
      'Morpheme:gl',
      'Sentence:ft',
      'Word:ps',
    ]);
  });

  it('offers the project’s fields at the tier’s level, a new field and Skip', () => {
    const v = addFiles(
      startWizard({ fields: { Sentence: ['Translation'], Word: [], Morpheme: [] } }),
      [eaf('a.eaf')],
    );
    expect(tierQuestion(v, 'ft').candidates).toEqual([
      { role: ROLES.SENTENCE_FIELD, name: 'Translation' },
      { role: ROLES.SENTENCE_FIELD, name: 'ft', new: true },
      { role: ROLES.OFF },
    ]);
  });
});

describe('answering', () => {
  const w = addFiles(startWizard(), [eaf('a.eaf')]);

  it('moves through the steps with next and back, losing nothing', () => {
    let v = next(w);
    expect(v.at).toBe('sentences:a.eaf');
    v = answer(v, 'words:a.eaf', null, { stay: true });
    v = next(v);
    expect(v.at).toBe('words:a.eaf');
    expect(currentQuestion(v).value).toBe(null);
    v = back(back(v));
    expect(v.at).toBe(FILES_STEP);
    v = goTo(v, 'words:a.eaf');
    expect(currentQuestion(v).value).toBe(null);
  });

  it('moves on from the question it is at, and stays on another', () => {
    let v = goTo(w, 'sentences:a.eaf');
    v = answer(v, 'sentences:a.eaf', keyOf(w, 'utt'));
    expect(v.at).toBe('words:a.eaf');
    v = answer(v, 'sentences:a.eaf', keyOf(w, 'utt'));
    expect(v.at).toBe('words:a.eaf');
  });

  it('asks no morphemes, and makes the tiers under the words fields of the sentence, with no words', () => {
    const v = answer(w, 'words:a.eaf', null);
    expect(kinds(v)).not.toContain(QUESTION.MORPHEMES);
    expect(tierQuestion(v, 'ps')).toBeUndefined();
    const wd = tierQuestion(v, 'wd');
    expect(wd.level).toBe('Sentence');
    expect(sessionProblems(wizardSession(v))).toEqual([]);
  });

  it('asks about the other top tier once another tier is the sentences', () => {
    const v = answer(w, 'sentences:a.eaf', keyOf(w, 'Language'));
    expect(kinds(v)).toEqual([QUESTION.SENTENCES]);
    expect(wizardSession(v).roles[keyOf(w, 'utt')]).toBe(ROLES.OFF);
  });

  it('keeps an answer that no longer fits, and takes it again once it does', () => {
    let v = answer(w, 'words:a.eaf', null);
    v = answer(v, 'sentences:a.eaf', keyOf(w, 'Language'));
    v = answer(v, 'sentences:a.eaf', keyOf(w, 'utt'));
    expect(questionsOf(v)[1].value).toBe(null);
  });

  it('puts the rarer roles on in the review, over the questions', () => {
    let v = answer(w, `row:${keyOf(w, 'ps')}`, { role: ROLES.ORTHOGRAPHY, name: 'IPA' });
    expect(wizardSession(v).roles[keyOf(w, 'ps')]).toBe(ROLES.ORTHOGRAPHY);
    expect(wizardSession(v).fieldNames[keyOf(w, 'ps')]).toBe('IPA');
    // The tier's question answered again takes it back.
    v = answer(v, tierQuestion(v, 'ps').id, { role: ROLES.OFF });
    expect(wizardSession(v).roles[keyOf(w, 'ps')]).toBe(ROLES.OFF);
  });

  it('says where a sentence tier’s text comes from on the review', () => {
    const v = answer(w, `text:${keyOf(w, 'utt')}`, TEXT_FROM.WORDS);
    expect(build(v).textFrom[keyOf(w, 'utt')].value).toBe(TEXT_FROM.WORDS);
  });

  it('refuses an answer a question does not offer', () => {
    expect(() => answer(w, 'sentences:a.eaf', keyOf(w, 'ft'))).toThrow();
    expect(() => answer(w, 'sentences:a.eaf', null)).toThrow();
    expect(() => answer(w, 'nothing:here', 1)).toThrow();
  });

  it('holds back what comes after the step for the preview', () => {
    const v = goTo(w, 'sentences:a.eaf');
    const s = wizardSession(v, { preview: true });
    expect(s.roles[keyOf(w, 'utt')]).toBe(ROLES.UTTERANCE);
    expect(s.roles[keyOf(w, 'wd')]).toBe(ROLES.OFF);
    expect(s.roles[keyOf(w, 'ft')]).toBe(ROLES.OFF);
    expect(wizardSession(goTo(w, 'morphemes:a.eaf'), { preview: true }).roles[keyOf(w, 'mb')]).toBe(
      ROLES.MORPHEME,
    );
    expect(wizardSession(goTo(w, REVIEW_STEP), { preview: true }).roles[keyOf(w, 'ft')]).toBe(
      ROLES.SENTENCE_FIELD,
    );
  });

  it('answers are plain JSON', () => {
    const v = nextAll(w);
    expect(JSON.parse(JSON.stringify(v.answers))).toEqual(v.answers);
    expect(JSON.parse(JSON.stringify(questionsOf(v)))).toEqual(questionsOf(v));
  });
});

describe('files of two layouts', () => {
  // b.eaf has no part of speech and calls its translation `free`.
  const files = [
    eaf('a.eaf'),
    eaf('a2.eaf'),
    eaf('b.eaf', { names: { ft: 'free' }, drop: ['ps'] }),
  ];
  const w = addFiles(startWizard(), files);

  it('asks for the second layout only what the first did not answer', () => {
    const qs = questionsOf(w);
    expect(qs.map((q) => q.id)).toEqual([
      'sentences:a.eaf',
      'words:a.eaf',
      'morphemes:a.eaf',
      `tier:${keyOf(w, 'gl')}`,
      `tier:${keyOf(w, 'ps')}`,
      `tier:${keyOf(w, 'ft')}`,
      `tier:${keyOf(w, 'free')}`,
    ]);
    expect(qs.at(-1).files).toEqual(['b.eaf']);
    expect(qs.at(-1).group).toBe(1);
    expect(qs[0].files).toEqual(['a.eaf', 'a2.eaf']);
  });

  it('offers a new field name answered for an earlier tier to a later one', () => {
    const v = answer(w, tierQuestion(w, 'ft').id, {
      role: ROLES.SENTENCE_FIELD,
      name: 'Translation',
    });
    expect(tierQuestion(v, 'free').candidates).toEqual([
      { role: ROLES.SENTENCE_FIELD, name: 'Translation' },
      { role: ROLES.SENTENCE_FIELD, name: 'free', new: true },
      { role: ROLES.OFF },
    ]);
  });

  it('carries an answer to the tier of the same name in the other layout', () => {
    const v = answer(w, tierQuestion(w, 'gl').id, { role: ROLES.MORPH_FIELD, name: 'Gloss' });
    const b = build(v);
    const docB = b.documents.find((d) => d.id === 'b.eaf');
    expect(docB.words[0].morphemes[0].fields.Gloss).toBe('the');
  });

  it('asks every question again after a file is dropped and added back', () => {
    const v = addFiles(dropFile(w, 'b.eaf'), [files[2]]);
    expect(questionsOf(v).map((q) => q.id)).toEqual(questionsOf(w).map((q) => q.id));
  });

  it('builds every file with the preselected answers', () => {
    expect(build(nextAll(w)).documents.map((d) => d.id)).toEqual(['a.eaf', 'a2.eaf', 'b.eaf']);
  });
});

describe('tier names that read alike', () => {
  const w = addFiles(startWizard(), [eaf('a.eaf'), eaf('b.eaf', { names: { ft: 'FT' } })]);

  it('asks first, with Keep both preselected', () => {
    const q = questionsOf(w)[0];
    expect(q.id).toBe('same:ft');
    expect(q.candidates).toEqual([SEPARATE, 'FT', 'ft']);
    expect(q.preselected).toBe(SEPARATE);
    expect(q.tiers.map((t) => t.examples[0])).toEqual(['the dogs', 'the dogs']);
  });

  it('merges the two into one tier asked about once', () => {
    const v = answer(w, 'same:ft', 'ft');
    expect(questionsOf(v)[0].value).toBe('ft');
    expect(
      questionsOf(v).filter((q) => q.kind === QUESTION.TIER && /^f/i.test(q.tier)),
    ).toHaveLength(1);
    expect(stepsOf(v)).toContain(REVIEW_STEP);
  });
});
