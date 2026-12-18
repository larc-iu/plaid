import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf.js';
import { groupRoles, ROLES } from './schema.js';
import { sessionBuild, sessionProblems, TEXT_FROM } from './session.js';
import {
  addFiles,
  answer,
  back,
  currentQuestion,
  dropFile,
  FILES_STEP,
  glossFields,
  posFields,
  goTo,
  next,
  QUESTION,
  questionsOf,
  REVIEW_STEP,
  SEPARATE,
  startWizard,
  stepsOf,
  pagesOf,
  phaseOf,
  PHASES,
  TIERS_PAGE,
  answerRow,
  lexicalChoice,
  chooseLexical,
  undecidedPairs,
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
// The id of the first question of a kind.
const idOf = (w, kind) => questionsOf(w).find((q) => q.kind === kind)?.id;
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
      QUESTION.TIER,
    ]);
    expect(
      questionsOf(w)
        .filter((q) => q.kind === QUESTION.TIER)
        .map((q) => q.tier),
    ).toEqual(['gl', 'ps', 'ft', 'Language']);
  });

  it('never asks about a tier with no annotations, and does not import it', () => {
    expect(tierQuestion(w, 'note')).toBeUndefined();
    expect(wizardSession(w).roles[keyOf(w, 'note')]).toBe(ROLES.OFF);
  });

  it('offers each candidate with its count and example values', () => {
    const q = questionsOf(w)[0];
    expect(q.id).toMatch(/^sentences:\w+$/);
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
    const words = idOf(w, QUESTION.WORDS);
    let v = next(w);
    expect(v.at).toBe(idOf(w, QUESTION.SENTENCES));
    v = answer(v, words, null, { stay: true });
    v = next(v);
    expect(v.at).toBe(words);
    expect(currentQuestion(v).value).toBe(null);
    v = back(back(v));
    expect(v.at).toBe(FILES_STEP);
    v = goTo(v, words);
    expect(currentQuestion(v).value).toBe(null);
  });

  it('moves on from the question it is at, and stays on another', () => {
    const sentences = idOf(w, QUESTION.SENTENCES);
    let v = goTo(w, sentences);
    v = answer(v, sentences, keyOf(w, 'utt'));
    expect(v.at).toBe(idOf(w, QUESTION.WORDS));
    v = answer(v, sentences, keyOf(w, 'utt'));
    expect(v.at).toBe(idOf(w, QUESTION.WORDS));
  });

  it('asks no morphemes, and makes the tiers under the words fields of the sentence, with no words', () => {
    const v = answer(w, idOf(w, QUESTION.WORDS), null);
    expect(kinds(v)).not.toContain(QUESTION.MORPHEMES);
    expect(tierQuestion(v, 'ps')).toBeUndefined();
    const wd = tierQuestion(v, 'wd');
    expect(wd.level).toBe('Sentence');
    expect(sessionProblems(wizardSession(v))).toEqual([]);
  });

  it('asks about the other top tier once another tier is the sentences, Skip preselected', () => {
    const v = answer(w, idOf(w, QUESTION.SENTENCES), keyOf(w, 'Language'));
    const utt = tierQuestion(v, 'utt');
    expect(questionsOf(v)[1]).toEqual(utt);
    expect(utt.candidates).toEqual([{ role: ROLES.UTTERANCE }, { role: ROLES.OFF }]);
    // The suggested sentences, corrected away from, are not imported twice.
    expect(utt.preselected).toEqual({ role: ROLES.OFF });
    expect(kinds(v)).toEqual([QUESTION.SENTENCES, QUESTION.TIER]);
    expect(wizardSession(v).roles[keyOf(w, 'utt')]).toBe(ROLES.OFF);
    // Taken as sentences, its words and morphemes are asked next.
    const on = answer(v, utt.id, { role: ROLES.UTTERANCE });
    expect(kinds(on).slice(0, 4)).toEqual([
      QUESTION.SENTENCES,
      QUESTION.TIER,
      QUESTION.WORDS,
      QUESTION.MORPHEMES,
    ]);
    expect(wizardSession(on).roles[keyOf(w, 'utt')]).toBe(ROLES.UTTERANCE);
  });

  it('keeps an answer that no longer fits, and takes it again once it does', () => {
    const sentences = idOf(w, QUESTION.SENTENCES);
    let v = answer(w, idOf(w, QUESTION.WORDS), null);
    v = answer(v, sentences, keyOf(w, 'Language'));
    v = answer(v, sentences, keyOf(w, 'utt'));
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
    expect(() => answer(w, idOf(w, QUESTION.SENTENCES), keyOf(w, 'ft'))).toThrow();
    expect(() => answer(w, idOf(w, QUESTION.SENTENCES), null)).toThrow();
    expect(() => answer(w, 'nothing:here', 1)).toThrow();
  });

  it('holds back what comes after the step for the preview', () => {
    const v = goTo(w, idOf(w, QUESTION.SENTENCES));
    const s = wizardSession(v, { preview: true });
    expect(s.roles[keyOf(w, 'utt')]).toBe(ROLES.UTTERANCE);
    expect(s.roles[keyOf(w, 'wd')]).toBe(ROLES.OFF);
    expect(s.roles[keyOf(w, 'ft')]).toBe(ROLES.OFF);
    expect(
      wizardSession(goTo(w, idOf(w, QUESTION.MORPHEMES)), { preview: true }).roles[keyOf(w, 'mb')],
    ).toBe(ROLES.MORPHEME);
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
    expect(qs.map((q) => q.kind)).toEqual([
      QUESTION.SENTENCES,
      QUESTION.WORDS,
      QUESTION.MORPHEMES,
      QUESTION.TIER,
      QUESTION.TIER,
      QUESTION.TIER,
      QUESTION.TIER,
      QUESTION.TIER,
    ]);
    expect(qs.slice(3).map((q) => q.tier)).toEqual(['gl', 'ps', 'ft', 'Language', 'free']);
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

describe('the fix round of the review', () => {
  const w = addFiles(startWizard(), [eaf('a.eaf')]);

  it('keeps a review answer through Back and Next', () => {
    let v = nextAll(w);
    v = answer(v, `row:${keyOf(w, 'ps')}`, { role: ROLES.ORTHOGRAPHY, name: 'IPA' });
    v = answer(v, `row:${keyOf(w, 'utt')}`, { role: ROLES.UTTERANCE });
    v = goTo(v, idOf(v, QUESTION.SENTENCES));
    v = nextAll(v);
    expect(wizardSession(v).roles[keyOf(w, 'ps')]).toBe(ROLES.ORTHOGRAPHY);
    expect(wizardSession(v).fieldNames[keyOf(w, 'ps')]).toBe('IPA');
    expect(v.answers[`row:${keyOf(w, 'utt')}`]).toEqual({ role: ROLES.UTTERANCE });
  });

  it('keeps an answer given before when Next passes its step again', () => {
    let v = answer(w, idOf(w, QUESTION.WORDS), null);
    v = goTo(v, idOf(v, QUESTION.SENTENCES));
    v = nextAll(v);
    expect(v.answers[idOf(w, QUESTION.WORDS)]).toBe(null);
  });

  it('takes back the review’s answers on a layout whose sentences, words or morphemes change', () => {
    let v = nextAll(w);
    v = answer(v, `row:${keyOf(w, 'gl')}`, { role: ROLES.MORPH_FIELD, name: 'Gloss' });
    v = answer(v, idOf(v, QUESTION.MORPHEMES), null);
    expect(v.answers[`row:${keyOf(w, 'gl')}`]).toBeUndefined();
    expect(sessionProblems(wizardSession(v))).toEqual([]);
  });

  it('refuses a tier answer at another level, or a role the step does not offer', () => {
    const ps = tierQuestion(w, 'ps').id;
    expect(() => answer(w, ps, { role: ROLES.SENTENCE_FIELD, name: 'X' })).toThrow();
    expect(() => answer(w, ps, { role: ROLES.UTTERANCE })).toThrow();
    expect(() => answer(w, ps, { role: ROLES.WORD_FIELD })).toThrow();
    expect(answer(w, ps, { role: ROLES.WORD_FIELD, name: 'POS' }).answers[ps]).toEqual({
      role: ROLES.WORD_FIELD,
      name: 'POS',
    });
  });

  it('asks nothing about a FLEx segment number tier, and does not import it', () => {
    const v = addFiles(startWizard(), [eaf('a.eaf', { names: { ft: 'A_phrase-segnum-en' } })]);
    expect(tierQuestion(v, 'A_phrase-segnum-en')).toBeUndefined();
    expect(wizardSession(v).roles[keyOf(v, 'A_phrase-segnum-en')]).toBe(ROLES.OFF);
  });

  it('keeps a layout’s answers when one of its files is removed', () => {
    let v = addFiles(startWizard(), [eaf('a.eaf'), eaf('a2.eaf')]);
    v = answer(v, idOf(v, QUESTION.WORDS), null);
    v = dropFile(v, 'a.eaf');
    expect(questionsOf(v).find((q) => q.kind === QUESTION.WORDS).value).toBe(null);
  });
});

describe('look-alike pairs when files change', () => {
  const a = eaf('a.eaf');
  const b = eaf('b.eaf', { names: { ft: 'FT' } });
  const c = eaf('c.eaf');

  it('keeps a merge when a file is added', () => {
    let v = addFiles(startWizard(), [a, b]);
    v = answer(v, 'same:ft', 'ft');
    v = addFiles(v, [c]);
    expect(questionsOf(v)[0].value).toBe('ft');
    expect(undecidedPairs(v)).toEqual([]);
  });

  it('holds the import for a pair no answer has decided', () => {
    let v = addFiles(startWizard(), [a]);
    v = nextAll(v);
    v = addFiles(v, [b]);
    expect(undecidedPairs(v)).toEqual([['FT', 'ft']]);
    v = nextAll(goTo(v, FILES_STEP));
    expect(undecidedPairs(v)).toEqual([]);
  });

  it('never goes back to a pair from a later step: the review names it', () => {
    let v = nextAll(addFiles(startWizard(), [a]));
    v = addFiles(v, [b]);
    v = next(goTo(v, idOf(v, QUESTION.SENTENCES)));
    expect(v.at).not.toBe('same:ft');
    expect(undecidedPairs(v)).toEqual([['FT', 'ft']]);
  });
});

describe('a second speaker', () => {
  const ref = (id, on, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${on}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const top = (tier, id, v) =>
    `<TIER TIER_ID="${tier}" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>`;
  const file = readEaf(
    `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
${top('Ana', 'a1', 'hola amigos')}
<TIER TIER_ID="Ana words" LINGUISTIC_TYPE_REF="sub" PARENT_REF="Ana">${ref('w1', 'a1', 'hola')}${ref('w2', 'a1', 'amigos', 'w1')}</TIER>
${top('Bea', 'b1', 'buenas tardes')}
<TIER TIER_ID="Bea words" LINGUISTIC_TYPE_REF="sub" PARENT_REF="Bea">${ref('v1', 'b1', 'buenas')}${ref('v2', 'b1', 'tardes', 'v1')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
</ANNOTATION_DOCUMENT>`,
    'two.eaf',
  );
  const w = addFiles(startWizard(), [file]);

  it('is asked about on a step of its own, Sentences or Skip, Skip preselected', () => {
    const q = tierQuestion(w, 'Bea');
    expect(q.candidates).toEqual([{ role: ROLES.UTTERANCE }, { role: ROLES.OFF }]);
    expect(q.preselected).toEqual({ role: ROLES.OFF });
  });

  it('taken as sentences, has its own words asked next', () => {
    const q = tierQuestion(w, 'Bea');
    const v = answer(w, q.id, { role: ROLES.UTTERANCE });
    const qs = questionsOf(v);
    const after = qs.slice(qs.findIndex((x) => x.tier === 'Bea') + 1);
    expect(after[0].kind).toBe(QUESTION.WORDS);
    expect(after[0].preselected).toBe(keyOf(w, 'Bea words'));
    const b = build(nextAll(v));
    expect(b.documents[0].sentences).toHaveLength(2);
  });

  it('skipped, takes nothing under it', () => {
    const v = nextAll(answer(w, tierQuestion(w, 'Bea').id, { role: ROLES.OFF }));
    expect(wizardSession(v).roles[keyOf(w, 'Bea words')]).toBe(ROLES.OFF);
    expect(build(v).documents[0].sentences).toHaveLength(1);
  });
});

describe('a word tier in time under the sentences', () => {
  // A corpus template's shape: the words are Included_In the sentence tier,
  // each with its own time, and everything else hangs under them. Tier names
  // in capitals, as such templates have them, and a second word-sized tier
  // in time that the name hints say nothing about.
  const ref = (id, on, v, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${on}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const timed = (id, s1, s2, v) =>
    `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${s1}" TIME_SLOT_REF2="${s2}"><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
  const template = ({ wordName = 'WORD' } = {}) =>
    readEaf(
      `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="400"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="Utt" LINGUISTIC_TYPE_REF="top">${timed('u1', 't1', 't3', 'kapo mitu')}</TIER>
<TIER TIER_ID="${wordName}" LINGUISTIC_TYPE_REF="inside" PARENT_REF="Utt">${timed('w1', 't1', 't2', 'kapo')}${timed('w2', 't2', 't3', 'mitu')}</TIER>
<TIER TIER_ID="BREATH" LINGUISTIC_TYPE_REF="inside" PARENT_REF="Utt">${timed('b1', 't1', 't3', 'in')}</TIER>
<TIER TIER_ID="MB" LINGUISTIC_TYPE_REF="sub" PARENT_REF="${wordName}">${ref('m1', 'w1', 'ka')}${ref('m2', 'w1', '-po', 'm1')}${ref('m3', 'w2', 'mitu')}</TIER>
<TIER TIER_ID="GL" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="MB">${ref('g1', 'm1', 'house')}${ref('g2', 'm2', '-LOC')}${ref('g3', 'm3', 'far')}</TIER>
<TIER TIER_ID="POS" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="${wordName}">${ref('p1', 'w1', 'N')}${ref('p2', 'w2', 'ADV')}</TIER>
<TIER TIER_ID="FT" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="Utt">${ref('f1', 'u1', 'far from the house')}</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="inside" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
<CONSTRAINT DESCRIPTION="" STEREOTYPE="Included_In"/>
<CONSTRAINT DESCRIPTION="" STEREOTYPE="Symbolic_Subdivision"/>
<CONSTRAINT DESCRIPTION="" STEREOTYPE="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`,
      't.eaf',
    );

  it('preselects the tier the name hints call words, and asks about everything under it', () => {
    const w = addFiles(startWizard(), [template()]);
    const words = questionsOf(w).find((q) => q.kind === QUESTION.WORDS);
    expect(words.candidates.map((c) => c.tier)).toEqual(['WORD', 'BREATH']);
    expect(words.preselected).toBe(keyOf(w, 'WORD'));
    expect(questionsOf(w).find((q) => q.kind === QUESTION.MORPHEMES).preselected).toBe(
      keyOf(w, 'MB'),
    );
    // Under the words the tiers are fields, preselected as such, though the
    // suggestion took WORD for time alignment and so left them out.
    expect(tierQuestion(w, 'GL').preselected).toEqual({ role: ROLES.MORPH_FIELD, name: 'GL' });
    expect(tierQuestion(w, 'POS').preselected).toEqual({ role: ROLES.WORD_FIELD, name: 'POS' });
    expect(tierQuestion(w, 'WORD')).toBeUndefined();
    const [doc] = build(nextAll(w)).documents;
    expect(doc.words.map((x) => doc.body.slice(x.begin, x.end))).toEqual(['kapo', 'mitu']);
    expect(doc.words[0].morphemes.map((m) => m.fields.GL)).toEqual(['house', '-LOC']);
    expect(doc.words[1].fields.POS).toBe('ADV');
  });

  it('takes a tier in time for words only by its name, else None', () => {
    const w = addFiles(startWizard(), [template({ wordName: 'X1' })]);
    const words = questionsOf(w).find((q) => q.kind === QUESTION.WORDS);
    expect(words.candidates.map((c) => c.tier)).toEqual(['X1', 'BREATH']);
    expect(words.preselected).toBe(null);
    expect(build(nextAll(w)).documents[0].body).toBe('kapo mitu');
  });

  // The review's shapes: a noise tier in time under the sentences, and a
  // subdivision beside a busier tier of phones in time.
  const shape = (tiers) =>
    readEaf(
      `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="300"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="600"/><TIME_SLOT TIME_SLOT_ID="t4" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="top">${timed('u1', 't1', 't4', 'kapo mitu sena')}</TIER>
${tiers}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="top" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="inside" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<CONSTRAINT DESCRIPTION="" STEREOTYPE="Included_In"/>
<CONSTRAINT DESCRIPTION="" STEREOTYPE="Symbolic_Subdivision"/>
</ANNOTATION_DOCUMENT>`,
      's.eaf',
    );
  const wordsOf = (w) => questionsOf(w).find((q) => q.kind === QUESTION.WORDS);

  it('never takes a noise tier in time for the words', () => {
    const w = addFiles(startWizard(), [
      shape(
        `<TIER TIER_ID="Noise" LINGUISTIC_TYPE_REF="inside" PARENT_REF="utt">${timed('n1', 't1', 't2', '[laugh]')}${timed('n2', 't2', 't3', '[cough]')}${timed('n3', 't3', 't4', '[pause]')}</TIER>`,
      ),
    ]);
    expect(wordsOf(w).preselected).toBe(null);
    expect(build(nextAll(w)).documents[0].body).toBe('kapo mitu sena');
  });

  it('takes a subdivision for the words over a busier tier in time', () => {
    const w = addFiles(startWizard(), [
      shape(
        `<TIER TIER_ID="Wort" LINGUISTIC_TYPE_REF="sub" PARENT_REF="utt">${ref('w1', 'u1', 'kapo')}${ref('w2', 'u1', 'mitu', 'w1')}</TIER>
<TIER TIER_ID="Phon" LINGUISTIC_TYPE_REF="inside" PARENT_REF="utt">${timed('p1', 't1', 't2', 'ka')}${timed('p2', 't2', 't3', 'po')}${timed('p3', 't3', 't4', 'mitu')}</TIER>`,
      ),
    ]);
    expect(wordsOf(w).preselected).toBe(keyOf(w, 'Wort'));
  });
});

describe('the preview of a step with several layouts', () => {
  // a.eaf and b.eaf differ by b.eaf's tier `x`. A layout another layout's
  // answers leave refused (a real pair of DoReCo files does: a row both
  // share is morphemes in one and under the morphemes in the other) must
  // not blank the preview of the other, so a step's preview is its layout's.
  const w = addFiles(startWizard(), [eaf('a.eaf'), eaf('b.eaf', { names: { ft: 'free' } })]);

  it('builds only the files of the step’s layout', () => {
    const v = nextAll(w);
    const first = questionsOf(v).find((q) => q.group === 0 && q.kind === QUESTION.TIER);
    const second = questionsOf(v).find((q) => q.group === 1);
    const ids = (at) =>
      sessionBuild(wizardSession(goTo(v, at), { preview: true }), { media }).documents.map(
        (d) => d.id,
      );
    expect(ids(first.id)).toEqual(['a.eaf']);
    expect(ids(second.id)).toEqual(['b.eaf']);
    // The review is the whole batch.
    expect(ids(REVIEW_STEP)).toEqual(['a.eaf', 'b.eaf']);
  });
});

// Two tiers on each morpheme, `gl` and `ge`.
const twoOnMorphemes = () =>
  readEaf(
    `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="u1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>perros</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="utt"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="w1" ANNOTATION_REF="u1"><ANNOTATION_VALUE>perros</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="m1" ANNOTATION_REF="w1"><ANNOTATION_VALUE>perro</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="m2" ANNOTATION_REF="w1" PREVIOUS_ANNOTATION="m1"><ANNOTATION_VALUE>-s</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="gl" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="g1" ANNOTATION_REF="m1"><ANNOTATION_VALUE>dog</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="ge" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="e1" ANNOTATION_REF="m1"><ANNOTATION_VALUE>Hund</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`,
    'two.eaf',
  );

describe('the gloss', () => {
  const w = addFiles(startWizard(), [eaf('a.eaf')]);

  it('builds morphemes with the type their dashes give an entry, their own type unchanged', () => {
    const [m0, m1] = build(nextAll(w)).documents[0].words[0].morphemes;
    expect(m0).not.toHaveProperty('markedType');
    expect(m1).toMatchObject({ form: 's', morphType: null, markedType: 'suffix' });
  });

  it('is a choice of a tier under the morphemes only, never preselected', () => {
    const gl = tierQuestion(w, 'gl');
    expect(gl.candidates).toContainEqual({ role: ROLES.MORPH_FIELD, name: 'gl', gloss: true });
    expect(gl.candidates).toContainEqual({ role: ROLES.MORPH_FIELD, name: 'gl', pos: true });
    expect(gl.preselected.gloss).toBeUndefined();
    expect(gl.preselected.pos).toBeUndefined();
    expect(tierQuestion(w, 'ps').candidates.some((c) => c.gloss || c.pos)).toBe(false);
    expect(tierQuestion(w, 'ft').candidates.some((c) => c.gloss || c.pos)).toBe(false);
    expect(wizardSession(nextAll(w)).gloss).toEqual([]);
  });

  it('answered, is a morpheme field the session names as the gloss', () => {
    const v = answer(w, tierQuestion(w, 'gl').id, {
      role: ROLES.MORPH_FIELD,
      name: 'gl',
      gloss: true,
    });
    const s = wizardSession(v);
    expect(s.gloss).toEqual([keyOf(w, 'gl')]);
    expect(s.roles[keyOf(w, 'gl')]).toBe(ROLES.MORPH_FIELD);
    expect(glossFields(s)).toEqual(['gl']);
    // The same field as a plain field is no gloss.
    const plain = answer(w, tierQuestion(w, 'gl').id, { role: ROLES.MORPH_FIELD, name: 'gl' });
    expect(wizardSession(plain).gloss).toEqual([]);
  });

  it('is the project’s gloss field where it has one, offered as that field, flagged, alone', () => {
    const p = addFiles(startWizard({ glossField: 'Gloss', fields: { Morpheme: ['Gloss'] } }), [
      eaf('a.eaf'),
    ]);
    const gl = tierQuestion(p, 'gl');
    expect(gl.candidates.filter((c) => c.gloss || c.name === 'Gloss')).toEqual([
      { role: ROLES.MORPH_FIELD, name: 'Gloss', gloss: true },
    ]);
    // The field by name alone is the same answer.
    const v = answer(p, gl.id, { role: ROLES.MORPH_FIELD, name: 'Gloss' });
    expect(glossFields(wizardSession(v))).toEqual(['Gloss']);
  });

  it('is the project’s gloss field still where the tier has its name, and no part of speech takes that name', () => {
    const p = addFiles(startWizard({ glossField: 'gl', fields: { Morpheme: ['gl'] } }), [
      eaf('a.eaf'),
    ]);
    const gl = tierQuestion(p, 'gl');
    expect(gl.preselected).toEqual({ role: ROLES.MORPH_FIELD, name: 'gl', gloss: true });
    expect(gl.candidates).toContainEqual({ role: ROLES.MORPH_FIELD, name: 'gl', gloss: true });
    expect(gl.candidates.some((c) => c.pos && c.name === 'gl')).toBe(false);
    expect(glossFields(wizardSession(nextAll(p)))).toEqual(['gl']);
  });

  it('is set and taken off on the review, and only as a morpheme field', () => {
    const key = keyOf(w, 'gl');
    const v = answer(w, `row:${key}`, { role: ROLES.MORPH_FIELD, name: 'Gloss', gloss: true });
    expect(glossFields(wizardSession(v))).toEqual(['Gloss']);
    const off = answer(v, `row:${key}`, { role: ROLES.MORPH_FIELD, name: 'Gloss' });
    expect(wizardSession(off).gloss).toEqual([]);
    expect(() =>
      answer(w, `row:${key}`, { role: ROLES.WORD_FIELD, name: 'Gloss', gloss: true }),
    ).toThrow();
  });

  it('is one tier a morpheme tier: a second tier under it is offered no gloss', () => {
    // Two tiers on each morpheme, `gl` and `ge`.
    const two = twoOnMorphemes();
    let v = addFiles(startWizard(), [two]);
    expect(tierQuestion(v, 'ge').candidates.some((c) => c.gloss)).toBe(true);
    v = answer(v, tierQuestion(v, 'gl').id, { role: ROLES.MORPH_FIELD, name: 'gl', gloss: true });
    expect(tierQuestion(v, 'ge').candidates.some((c) => c.gloss)).toBe(false);
    expect(() =>
      answer(v, tierQuestion(v, 'ge').id, { role: ROLES.MORPH_FIELD, name: 'ge', gloss: true }),
    ).toThrow();
    // Let go, the other tier may take it.
    v = answer(v, tierQuestion(v, 'gl').id, { role: ROLES.OFF });
    expect(tierQuestion(v, 'ge').candidates.some((c) => c.gloss)).toBe(true);
  });
});

describe('the part of speech', () => {
  const w = addFiles(startWizard(), [twoOnMorphemes()]);
  const field = (name, flag) => ({ role: ROLES.MORPH_FIELD, name, ...flag });

  it('is the project’s part-of-speech field where it has one, offered as that field, flagged, alone', () => {
    const p = addFiles(startWizard({ posField: 'POS', fields: { Morpheme: ['POS'] } }), [
      twoOnMorphemes(),
    ]);
    const ge = tierQuestion(p, 'ge');
    expect(ge.candidates.filter((c) => c.pos || c.name === 'POS')).toEqual([
      { role: ROLES.MORPH_FIELD, name: 'POS', pos: true },
    ]);
    const v = answer(p, ge.id, field('POS'));
    expect(posFields(wizardSession(v))).toEqual(['POS']);
  });

  it('answered, is a morpheme field the session names as the part of speech, one in a layout', () => {
    let v = answer(w, tierQuestion(w, 'gl').id, field('gl', { gloss: true }));
    // The gloss taken, the part of speech is still a choice of the other tier.
    expect(tierQuestion(v, 'ge').candidates.some((c) => c.gloss)).toBe(false);
    expect(tierQuestion(v, 'ge').candidates).toContainEqual(field('ge', { pos: true }));
    v = answer(v, tierQuestion(v, 'ge').id, field('ge', { pos: true }));
    const s = wizardSession(v);
    expect(s.pos).toEqual([keyOf(w, 'ge')]);
    expect(posFields(s)).toEqual(['ge']);
    expect(glossFields(s)).toEqual(['gl']);
    // Taken by gl, ge is offered neither.
    const u = answer(w, tierQuestion(w, 'gl').id, field('gl', { pos: true }));
    expect(tierQuestion(u, 'ge').candidates.some((c) => c.pos)).toBe(false);
  });

  it('is never one tier’s with the gloss', () => {
    expect(() =>
      answer(w, tierQuestion(w, 'gl').id, field('gl', { gloss: true, pos: true })),
    ).toThrow();
    expect(() =>
      answer(w, `row:${keyOf(w, 'gl')}`, field('gl', { gloss: true, pos: true })),
    ).toThrow();
  });
});

describe('the gloss and the part of speech on the review', () => {
  const w = addFiles(startWizard(), [twoOnMorphemes()]);
  const field = (name, flag) => ({ role: ROLES.MORPH_FIELD, name, ...flag });

  it('are offered only on the tiers under a layout’s morphemes', () => {
    const s = wizardSession(nextAll(w));
    expect(new Set(s.lexical)).toEqual(new Set([keyOf(w, 'gl'), keyOf(w, 'ge')]));
    // A tier off the morphemes made a morpheme field there is no gloss.
    const v = answer(nextAll(w), `row:${keyOf(w, 'wd')}`, field('wd', { gloss: true }));
    expect(wizardSession(v).gloss).toEqual([]);
  });

  it('moves to the row last chosen, taken off the other row of its layout', () => {
    let v = answer(w, tierQuestion(w, 'gl').id, field('gl', { gloss: true }));
    v = answer(nextAll(v), `row:${keyOf(w, 'ge')}`, field('ge', { gloss: true }));
    expect(wizardSession(v).gloss).toEqual([keyOf(w, 'ge')]);
    v = answer(v, `row:${keyOf(w, 'gl')}`, field('gl', { pos: true }));
    v = answer(v, `row:${keyOf(w, 'ge')}`, field('ge', { pos: true }));
    const s = wizardSession(v);
    expect(s.pos).toEqual([keyOf(w, 'ge')]);
    // ge's last answer is the part of speech: the gloss went with it.
    expect(s.gloss).toEqual([]);
  });
});

describe('a field the gloss fills', () => {
  // The project has a morpheme field "Gloss" tied to the entries' gloss, and
  // the import places gl on it, as a FieldWorks-shaped file is placed.
  const options = {
    glossField: 'Gloss',
    fields: { Morpheme: ['Gloss'] },
    schema: {
      namesFor: (nodes) =>
        Object.fromEntries(nodes.filter((n) => n.baseName === 'gl').map((n) => [n.key, 'Gloss'])),
    },
  };
  const w = addFiles(startWizard(options), [eaf('a.eaf')]);

  it('is offered once, as the project’s field, preselected where the import places the tier, which makes it the gloss', () => {
    const gl = tierQuestion(w, 'gl');
    expect(gl.candidates.filter((c) => c.name === 'Gloss')).toEqual([
      { role: ROLES.MORPH_FIELD, name: 'Gloss', gloss: true },
    ]);
    expect(gl.preselected).toEqual({ role: ROLES.MORPH_FIELD, name: 'Gloss', gloss: true });
    // Next all the way: the glosses go into "Gloss", no second field.
    const s = wizardSession(nextAll(w));
    expect(s.fieldNames[keyOf(w, 'gl')]).toBe('Gloss');
    expect(glossFields(s)).toEqual(['Gloss']);
  });

  it('is the gloss when Review names it, once in a layout', () => {
    const v = nextAll(addFiles(startWizard(options), [twoOnMorphemes()]));
    const field = (name) => ({ role: ROLES.MORPH_FIELD, name });
    let u = answer(v, `row:${keyOf(v, 'ge')}`, field('Gloss'));
    expect(wizardSession(u).gloss).toEqual([keyOf(v, 'ge')]);
    // Let go, the gloss is gl's again, as its step answered.
    u = answer(u, `row:${keyOf(v, 'ge')}`, field('ge'));
    expect(wizardSession(u).gloss).toEqual([keyOf(v, 'gl')]);
  });
});

describe('two layouts that differ under the words', () => {
  // Made-up files shaped as two DoReCo corpora are: a sentence tier `ref` in
  // time, with `tx` and `ft` on it and words `wd` in time under it. Under the
  // words, s.eaf has a tier of single sounds `ph` only, and m.eaf has
  // morphemes `mb` in time with `gl` and `ps` on them and its `ph` under the
  // morphemes.
  const WORDS = [
    [
      'los',
      0,
      800,
      [
        ['lo', 'the', 'det'],
        ['-s', 'PL', 'pl'],
      ],
    ],
    [
      'perros',
      1000,
      2000,
      [
        ['perro', 'dog', 'n'],
        ['-s', 'PL', 'pl'],
      ],
    ],
  ];
  const timed = (withMorphs, fileName) => {
    const slots = [];
    const tiers = { ref: [], tx: [], ft: [], wd: [], mb: [], gl: [], ps: [], ph: [] };
    let id = 0;
    const span = (tier, from, to, value) => {
      const a = `a${++id}`;
      slots.push(`<TIME_SLOT TIME_SLOT_ID="${a}s" TIME_VALUE="${from}"/>`);
      slots.push(`<TIME_SLOT TIME_SLOT_ID="${a}e" TIME_VALUE="${to}"/>`);
      tiers[tier].push(
        `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${a}" TIME_SLOT_REF1="${a}s" TIME_SLOT_REF2="${a}e"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
      );
      return a;
    };
    const on = (tier, ref, value) =>
      tiers[tier].push(
        `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="a${++id}" ANNOTATION_REF="${ref}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`,
      );
    // Each piece's sounds, one letter each, spread over its time.
    const sounds = (text, from, to) => {
      const letters = [...text.replace('-', '')];
      const step = Math.floor((to - from) / letters.length);
      letters.forEach((l, i) => span('ph', from + i * step, from + (i + 1) * step, l));
    };
    const ref = span('ref', 0, 2000, '1');
    on('tx', ref, 'los perros');
    on('ft', ref, 'the dogs');
    for (const [form, from, to, morphs] of WORDS) {
      span('wd', from, to, form);
      if (!withMorphs) {
        sounds(form, from, to);
        continue;
      }
      const half = Math.floor((to - from) / 2);
      morphs.forEach(([m, g, p], i) => {
        const [a, b] = [from + i * half, i ? to : from + half];
        const mm = span('mb', a, b, m);
        on('gl', mm, g);
        on('ps', mm, p);
        sounds(m, a, b);
      });
    }
    const tier = (tid, type, parent) =>
      `<TIER TIER_ID="${tid}" LINGUISTIC_TYPE_REF="${type}"${parent ? ` PARENT_REF="${parent}"` : ''}>${tiers[tid].join('')}</TIER>`;
    return readEaf(
      `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots.join('')}</TIME_ORDER>
${tier('ref', 'ref', null)}
${tier('tx', 'tx', 'ref')}
${tier('ft', 'ft', 'ref')}
${tier('wd', 'wd', 'ref')}
${withMorphs ? `${tier('mb', 'mb', 'wd')}${tier('gl', 'gl', 'mb')}${tier('ps', 'ps', 'mb')}${tier('ph', 'ph', 'mb')}` : tier('ph', 'ph', 'wd')}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="ref" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="tx" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="ft" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="wd" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="mb" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="ph" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="gl" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="ps" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`,
      fileName,
    );
  };
  const both = [timed(false, 's.eaf'), timed(true, 'm.eaf')];
  const ofLayout = (w, kind, files) =>
    questionsOf(w).find((q) => q.kind === kind && q.files.join() === files);

  it('each imports alone', () => {
    for (const f of both) {
      const v = nextAll(addFiles(startWizard(), [f]));
      expect(sessionProblems(wizardSession(v))).toEqual([]);
    }
  });

  it('asks the morphemes of a layout whose words an earlier layout answered', () => {
    // a.eaf has no morphemes, b.eaf has them: both share the words.
    const w = addFiles(startWizard(), [eaf('a.eaf', { drop: ['mb', 'gl'] }), eaf('b.eaf')]);
    const m = questionsOf(w).find((q) => q.kind === QUESTION.MORPHEMES);
    expect(m.files).toEqual(['b.eaf']);
    expect(m.preselected).toBe(keyOf(w, 'mb'));
    expect(tierQuestion(w, 'gl').level).toBe('Morpheme');
    const built = build(nextAll(w));
    const b = built.documents.find((d) => d.id === 'b.eaf');
    expect(b.words[0].morphemes.length).toBe(2);
  });

  it('asks the second layout its own morphemes, under its own tiers', () => {
    const w = addFiles(startWizard(), both);
    const sounds = keyOf(w, 'ph');
    const m = ofLayout(w, QUESTION.MORPHEMES, 'm.eaf');
    expect(m).toBeTruthy();
    expect(m.candidates.map((c) => c.tier)).toContain('mb');
    // m.eaf's sounds are a row of their own, under its morphemes.
    const phRows = w.session.comparison.nodes.filter((n) => n.baseName === 'ph');
    expect(phRows).toHaveLength(2);
    expect(
      phRows
        .map((n) => w.session.comparison.nodes.find((p) => p.key === n.parentKey).baseName)
        .sort(),
    ).toEqual(['mb', 'wd']);
    expect(sounds).toBeTruthy();
  });

  it('imports both together with the answers that import each alone', () => {
    let w = addFiles(startWizard(), both);
    // The words once, as both layouts share them, then each one's morphemes.
    const words = questionsOf(w).filter((q) => q.kind === QUESTION.WORDS);
    expect(words).toHaveLength(1);
    w = answer(w, words[0].id, words[0].candidates.find((c) => c.tier === 'wd').row);
    const s = ofLayout(w, QUESTION.MORPHEMES, 's.eaf');
    w = answer(w, s.id, null);
    const m = ofLayout(w, QUESTION.MORPHEMES, 'm.eaf');
    w = answer(w, m.id, m.candidates.find((c) => c.tier === 'mb').row);
    w = nextAll(goTo(w, FILES_STEP));
    expect(sessionProblems(wizardSession(w))).toEqual([]);
    const built = build(w);
    expect(built.documents.map((d) => d.id)).toEqual(['s.eaf', 'm.eaf']);
    const [sd, md] = built.documents;
    expect(sd.words.map((x) => x.morphemes?.length ?? 0)).toEqual([0, 0]);
    expect(md.words[1].morphemes.map((x) => x.form)).toEqual(['perro', 's']);
  });
});

describe('a layout with two word tiers of one name beside a layout with one', () => {
  // Made up, shaped as DoReCo's guri1247 FM14 and port1286 files are. In
  // two.eaf speaker A's words `wd@A` are in time with sounds `ph@A` under
  // them and speaker B's words `wd@B` divide B's sentences: two tiers `wd`
  // of different types under the sentences `ref`. In one.eaf the words `wd`
  // are in time, of A's type, with morphemes `mb` and glosses `gl` under them.
  const slot = [];
  let n = 0;
  const span = (from, to, value) => {
    const id = `s${++n}`;
    slot.push(
      `<TIME_SLOT TIME_SLOT_ID="${id}a" TIME_VALUE="${from}"/><TIME_SLOT TIME_SLOT_ID="${id}b" TIME_VALUE="${to}"/>`,
    );
    return `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="${id}" TIME_SLOT_REF1="${id}a" TIME_SLOT_REF2="${id}b"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`;
  };
  const on = (ref, value) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="r${++n}" ANNOTATION_REF="${ref}"><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const sub = (ref, value, prev) =>
    `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="d${++n}" ANNOTATION_REF="${ref}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${value}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
  const TYPES = `<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="ref" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="tx" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="wd" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="subd" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="mb" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="ph" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="gl" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>`;
  const doc = (name, tiers) => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slot.join('')}</TIME_ORDER>
${tiers}
${TYPES}
</ANNOTATION_DOCUMENT>`;
    slot.length = 0;
    return readEaf(xml, name);
  };
  const tier = (id, type, parent, anns) =>
    `<TIER TIER_ID="${id}" LINGUISTIC_TYPE_REF="${type}"${parent ? ` PARENT_REF="${parent}"` : ''}${id.includes('@') ? ` PARTICIPANT="${id.split('@')[1]}"` : ''}>${anns.join('')}</TIER>`;
  const two = (() => {
    const refA = span(0, 2000, '1');
    const idA = `s${n}`;
    const txA = on(idA, 'los perros');
    const wdA = [span(0, 900, 'los'), span(1000, 2000, 'perros')];
    const phA = [
      span(0, 300, 'l'),
      span(300, 600, 'o'),
      span(600, 900, 's'),
      span(1000, 1500, 'p'),
    ];
    const refB = span(3000, 4000, '2');
    const idB = `s${n}`;
    const txB = on(idB, 'el gato');
    const w1 = sub(idB, 'el');
    const w2 = sub(idB, 'gato', `d${n}`);
    return doc(
      'two.eaf',
      [
        tier('ref@A', 'ref', null, [refA]),
        tier('tx@A', 'tx', 'ref@A', [txA]),
        tier('wd@A', 'wd', 'ref@A', wdA),
        tier('ph@A', 'ph', 'wd@A', phA),
        tier('ref@B', 'ref', null, [refB]),
        tier('tx@B', 'tx', 'ref@B', [txB]),
        tier('wd@B', 'subd', 'ref@B', [w1, w2]),
      ].join('\n'),
    );
  })();
  const one = (() => {
    const ref = span(0, 2000, '1');
    const id = `s${n}`;
    const tx = on(id, 'los perros');
    const wd = [span(0, 900, 'los'), span(1000, 2000, 'perros')];
    const mb = [
      span(0, 400, 'lo'),
      span(400, 900, '-s'),
      span(1000, 1600, 'perro'),
      span(1600, 2000, '-s'),
    ];
    const gl = ['the', 'PL', 'dog', 'PL'].map((g, i) => on(`s${n - 3 + i}`, g));
    return doc(
      'one.eaf',
      [
        tier('ref', 'ref', null, [ref]),
        tier('tx', 'tx', 'ref', [tx]),
        tier('wd', 'wd', 'ref', wd),
        tier('mb', 'mb', 'wd', mb),
        tier('gl', 'gl', 'mb', gl),
      ].join('\n'),
    );
  })();
  const counts = (w) =>
    Object.fromEntries(
      build(w).documents.map((d) => [
        d.id,
        [d.words.length, d.words.reduce((k, x) => k + (x.morphemes?.length ?? 0), 0)],
      ]),
    );

  it('builds each file alone with its words', () => {
    expect(counts(nextAll(addFiles(startWizard(), [one])))['one.eaf']).toEqual([2, 4]);
    const alone = nextAll(addFiles(startWizard(), [two]));
    expect(sessionProblems(wizardSession(alone))).toEqual([]);
  });

  it('keeps each tier of the two-tier file at its role alone when it comes second', () => {
    const rolesOf = (w, file) => {
      const s = wizardSession(w);
      const g = s.comparison.groups.find((x) => x.files.some((f) => f.fileName === file));
      const r = groupRoles(g, s.roles);
      return Object.fromEntries(
        g.nodes.filter((x) => x.annotationCount).map((x) => [x.key, r[x.key]]),
      );
    };
    const alone = rolesOf(nextAll(addFiles(startWizard(), [two])), 'two.eaf');
    const paired = rolesOf(nextAll(addFiles(startWizard(), [one, two])), 'two.eaf');
    expect(paired).toEqual(alone);
    expect(counts(nextAll(addFiles(startWizard(), [one, two])))).toEqual({
      'one.eaf': [2, 4],
      'two.eaf': counts(nextAll(addFiles(startWizard(), [two])))['two.eaf'],
    });
  });

  it('asks the words once, and builds each layout with its words', () => {
    // two.eaf first: its larger layout (a second copy) comes first, as
    // guri1247 does beside port1286. Its two word tiers of one name are one
    // tier (tierSchema), which the other layout's word tier joins.
    const twoAgain = { ...two, fileName: 'two2.eaf' };
    const w = nextAll(addFiles(startWizard(), [two, twoAgain, one]));
    const words = questionsOf(w).filter((q) => q.kind === QUESTION.WORDS);
    expect(words.map((q) => q.files.join())).toEqual(['two.eaf,two2.eaf']);
    expect(sessionProblems(wizardSession(w))).toEqual([]);
    // Each file as it builds alone.
    const twoAlone = counts(nextAll(addFiles(startWizard(), [two])))['two.eaf'];
    expect(counts(w)).toEqual({ 'two.eaf': twoAlone, 'two2.eaf': twoAlone, 'one.eaf': [2, 4] });
  });
});

describe('words another layout answered as something else', () => {
  // a.eaf has no morphemes, b.eaf has them: both share `utt` and `wd`, and
  // the Words step is asked once, for a.eaf.
  const w = addFiles(startWizard(), [eaf('a.eaf', { drop: ['mb', 'gl'] }), eaf('b.eaf')]);

  it('is a problem naming the tier and the files, never words lost without a word', () => {
    const words = questionsOf(w).filter((q) => q.kind === QUESTION.WORDS);
    expect(words.map((q) => q.files)).toEqual([['a.eaf']]);
    const v = nextAll(answer(w, words[0].id, null));
    const problems = sessionProblems(wizardSession(v));
    expect(problems).toHaveLength(1);
    expect(problems[0].values).toEqual({ tier: 'wd', files: 'b.eaf' });
    expect(build(v)).toBeNull();
    // Words again, and there is none.
    expect(sessionProblems(wizardSession(nextAll(w)))).toEqual([]);
  });
});
describe('morphemes no step asked about after a Review answer', () => {
  // As above: a.eaf has no morphemes, b.eaf has them, both share `wd`.
  const w = addFiles(startWizard(), [eaf('a.eaf', { drop: ['mb', 'gl'] }), eaf('b.eaf')]);
  const words = questionsOf(w).find((q) => q.kind === QUESTION.WORDS);
  // Words answered None, then `wd` made the words on Review: b.eaf's Morphemes
  // step never comes.
  const v = answer(nextAll(answer(w, words.id, null)), `row:${keyOf(w, 'wd')}`, {
    role: ROLES.WORD,
  });

  it('is a problem naming the tier and the files', () => {
    const problems = sessionProblems(wizardSession(v));
    expect(problems.map((p) => p.values)).toEqual([{ tier: 'mb', files: 'b.eaf' }]);
  });

  it('goes once Review answers that tier, whatever it answers', () => {
    const kept = answer(v, `row:${keyOf(w, 'mb')}`, { role: ROLES.MORPHEME });
    expect(sessionProblems(wizardSession(kept))).toEqual([]);
    const off = answer(v, `row:${keyOf(w, 'mb')}`, { role: ROLES.OFF });
    expect(sessionProblems(wizardSession(off))).toEqual([]);
  });

  it('is none where a step asked about the morphemes', () => {
    expect(sessionProblems(wizardSession(nextAll(w)))).toEqual([]);
  });
});

describe('a top tier whose type declares a constraint', () => {
  // A file cut by script: the sentence tier has no parent and carries its own
  // times, yet its type says Symbolic_Association.
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT>
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>
<TIME_SLOT TIME_SLOT_ID="ts1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="ts2" TIME_VALUE="1000"/>
<TIME_SLOT TIME_SLOT_ID="ts3" TIME_VALUE="1000"/><TIME_SLOT TIME_SLOT_ID="ts4" TIME_VALUE="2000"/>
</TIME_ORDER>
<TIER TIER_ID="ref" LINGUISTIC_TYPE_REF="ref">
<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="ts2"><ANNOTATION_VALUE>0001</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>
<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a2" TIME_SLOT_REF1="ts3" TIME_SLOT_REF2="ts4"><ANNOTATION_VALUE>0002</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>
</TIER>
<TIER TIER_ID="tx" PARENT_REF="ref" LINGUISTIC_TYPE_REF="tx">
<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="a3" ANNOTATION_REF="a1"><ANNOTATION_VALUE>los perros</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>
<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="a4" ANNOTATION_REF="a2"><ANNOTATION_VALUE>corren</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>
</TIER>
<TIER TIER_ID="title" LINGUISTIC_TYPE_REF="plain">
<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a5" TIME_SLOT_REF1="ts1" TIME_SLOT_REF2="ts4"><ANNOTATION_VALUE>****</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>
</TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="ref" CONSTRAINTS="Symbolic_Association" TIME_ALIGNABLE="false"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="tx" CONSTRAINTS="Symbolic_Association" TIME_ALIGNABLE="false"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="plain" TIME_ALIGNABLE="true"/>
</ANNOTATION_DOCUMENT>`;

  it('is still the sentences when its annotations carry their own times', () => {
    const w = addFiles(startWizard(), [readEaf(xml, 'cut.eaf')]);
    const q = questionsOf(w).find((x) => x.kind === QUESTION.SENTENCES);
    expect(q.value).toBe(keyOf(w, 'ref'));
  });

  it('is so when any speaker’s tier of the row carries times, an empty one first', () => {
    const two = xml
      .replace(
        '<TIER TIER_ID="ref" LINGUISTIC_TYPE_REF="ref">',
        '<TIER TIER_ID="ref@A" PARTICIPANT="A" LINGUISTIC_TYPE_REF="ref"></TIER>\n<TIER TIER_ID="ref@B" PARTICIPANT="B" LINGUISTIC_TYPE_REF="ref">',
      )
      .replace(
        'TIER_ID="tx" PARENT_REF="ref"',
        'TIER_ID="tx@B" PARTICIPANT="B" PARENT_REF="ref@B"',
      );
    const w = addFiles(startWizard(), [readEaf(two, 'cut.eaf')]);
    const q = questionsOf(w).find((x) => x.kind === QUESTION.SENTENCES);
    expect(q.value).toBe(keyOf(w, 'ref'));
  });
});

describe('a later layout asked what an earlier one was', () => {
  // Two tiers dividing the words, `mb` with glosses `gl` and `mx`. b.eaf's
  // words divide its sentences where a.eaf's are in time inside them:
  // another layout, whose words the suggestion reads otherwise, so its
  // morpheme branch joins none of a.eaf's rows and is asked again.
  const file = (name, note) =>
    readEaf(
      `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="400"/><TIME_SLOT TIME_SLOT_ID="t3" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="u1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t3"><ANNOTATION_VALUE>perros</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
${
  note
    ? '<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="utt"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="w1" ANNOTATION_REF="u1"><ANNOTATION_VALUE>perros</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>'
    : '<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="inc" PARENT_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="w1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t3"><ANNOTATION_VALUE>perros</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>'
}
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="m1" ANNOTATION_REF="w1"><ANNOTATION_VALUE>perro</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="m2" ANNOTATION_REF="w1" PREVIOUS_ANNOTATION="m1"><ANNOTATION_VALUE>-s</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="gl" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="g1" ANNOTATION_REF="m1"><ANNOTATION_VALUE>dog</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="mx" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="n1" ANNOTATION_REF="w1"><ANNOTATION_VALUE>perro</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="n2" ANNOTATION_REF="w1" PREVIOUS_ANNOTATION="n1"><ANNOTATION_VALUE>-s</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>
${note ? '<TIER TIER_ID="note" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="utt"><ANNOTATION><REF_ANNOTATION ANNOTATION_ID="x1" ANNOTATION_REF="u1"><ANNOTATION_VALUE>told twice</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION></TIER>' : ''}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="inc" TIME_ALIGNABLE="true" CONSTRAINTS="Included_In"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`,
      name,
    );
  const w = addFiles(startWizard(), [
    file('a.eaf', false),
    file('a2.eaf', false),
    file('b.eaf', true),
  ]);
  const of = (v, kind) => questionsOf(v).filter((q) => q.kind === kind);

  it('starts at the earlier answer where the question has the same tiers and choices', () => {
    const morphemes = of(w, QUESTION.MORPHEMES);
    expect(morphemes).toHaveLength(2);
    const [first] = morphemes;
    const other = first.candidates.find((c) => c.row !== first.preselected);
    const v = answer(w, first.id, other.row);
    const later = of(v, QUESTION.MORPHEMES)[1];
    // The tier of the same name.
    const type = (q, row) => v.session.comparison.nodes.find((n) => n.key === row).baseName;
    expect(later.preselected).not.toBeNull();
    expect(type(later, later.preselected)).toBe(type(first, other.row));
    const kept = of(answer(w, first.id, first.preselected), QUESTION.MORPHEMES)[1];
    expect(type(kept, kept.preselected)).toBe(type(first, first.preselected));
    // None carries too.
    const none = answer(w, first.id, null);
    expect(of(none, QUESTION.MORPHEMES)[1].preselected).toBeNull();
    // Not answered, each starts at its own suggestion.
    expect(of(w, QUESTION.MORPHEMES)[1].preselected).not.toBeUndefined();
  });

  it('carries a field answer to the same tier of a later layout, but never the gloss', () => {
    const v = nextAll(w);
    const gls = questionsOf(v).filter((q) => q.kind === QUESTION.TIER && q.tier.startsWith('gl'));
    expect(gls).toHaveLength(2);
    const u = answer(v, gls[0].id, { role: ROLES.OFF });
    const later = questionsOf(u).find((q) => q.id === gls[1].id);
    expect(later.preselected).toEqual({ role: ROLES.OFF });
    const g = answer(v, gls[0].id, { ...gls[0].candidates.find((c) => c.gloss) });
    expect(questionsOf(g).find((q) => q.id === gls[1].id).preselected.gloss).toBeUndefined();
  });
});

describe('the steps of several layouts', () => {
  // Three layouts, each its own tier names, and a look-alike pair (ft, FT).
  const files = () => [
    eaf('a.eaf'),
    eaf('b.eaf', { names: { ft: 'FT' } }),
    eaf('c.eaf', { names: { utt: 'U3', wd: 'W3', mb: 'M3', gl: 'G3', ps: 'P3', ft: 'tr' } }),
  ];
  const chip = (v) => PHASES.indexOf(phaseOf(v, v.at));

  it('come by phase: pairs, sentences, words, morphemes, then each layout’s other tiers', () => {
    const v = addFiles(startWizard(), files());
    expect(v.session.comparison.groups).toHaveLength(3);
    const phases = pagesOf(v).map((p) => p.phase);
    expect(phases).toEqual([...phases].sort((x, y) => PHASES.indexOf(x) - PHASES.indexOf(y)));
    expect(pagesOf(v).filter((p) => p.phase === TIERS_PAGE)).toHaveLength(3);
  });

  it('move the strip forward only on Next, and back only on Back', () => {
    let v = addFiles(startWizard(), files());
    const seen = [chip(v)];
    for (let i = 0; i < 100 && v.at !== REVIEW_STEP; i += 1) {
      v = next(v);
      seen.push(chip(v));
    }
    expect(v.at).toBe(REVIEW_STEP);
    seen.forEach((c, i) => i && expect(c).toBeGreaterThanOrEqual(seen[i - 1]));
    const back_ = [chip(v)];
    for (let i = 0; i < 100 && v.at !== FILES_STEP; i += 1) {
      v = back(v);
      back_.push(chip(v));
    }
    expect(v.at).toBe(FILES_STEP);
    back_.forEach((c, i) => i && expect(c).toBeLessThanOrEqual(back_[i - 1]));
  });

  it('hold a merge answered first, and the pair stays in its place', () => {
    let v = addFiles(startWizard(), files());
    expect(v.at).toBe(FILES_STEP);
    v = next(v);
    expect(phaseOf(v, v.at)).toBe(QUESTION.SAME);
    v = answer(v, v.at, 'ft');
    expect(phaseOf(v, v.at)).toBe(QUESTION.SENTENCES);
  });
});

describe('a layout’s other tiers on one page', () => {
  const w = addFiles(startWizard(), [eaf('a.eaf')]);
  const page = () => pagesOf(w).find((p) => p.phase === TIERS_PAGE);

  it('hold every tier question of the layout, and Next answers each as it stands', () => {
    const tiers = page().questions.map((q) => q.tier);
    expect(tiers).toEqual(expect.arrayContaining(['gl', 'ps', 'ft']));
    expect(page().questions.every((q) => q.kind === QUESTION.TIER)).toBe(true);
    let v = goTo(w, page().id);
    expect(v.at).toBe(page().id);
    v = next(v);
    expect(v.at).toBe(REVIEW_STEP);
    for (const q of page().questions) expect(q.id in v.answers).toBe(true);
    // A tier question's id goes to its page.
    expect(goTo(w, page().questions[0].id).at).toBe(page().id);
  });

  it('take a row’s answer as its tier question’s where the question offers it', () => {
    const gl = page().questions.find((q) => q.tier === 'gl');
    const v = answerRow(w, gl.row, { role: ROLES.OFF });
    expect(v.answers[gl.id]).toEqual({ role: ROLES.OFF });
    // A role the question does not offer: the review's answer on the row.
    const u = answerRow(w, gl.row, { role: ROLES.WORD_FIELD, name: 'x' });
    expect(u.answers[`row:${gl.row}`]).toEqual({ role: ROLES.WORD_FIELD, name: 'x' });
  });

  it('ask which tier is the gloss, never preselected, one state with the rows', () => {
    const id = page().id;
    const gl = page().questions.find((q) => q.tier === 'gl');
    // Not answered yet: neither a tier nor None.
    expect(lexicalChoice(w, id, 'gloss')).toEqual({
      rows: [{ row: gl.row, tier: 'gl' }],
      value: undefined,
    });
    let v = chooseLexical(w, id, 'gloss', gl.row);
    expect(lexicalChoice(v, id, 'gloss').value).toBe(gl.row);
    expect(glossFields(wizardSession(v))).toEqual(['gl']);
    // The row made something else: the question is open again.
    const off = answerRow(v, gl.row, { role: ROLES.OFF });
    expect(lexicalChoice(off, id, 'gloss').value).toBeUndefined();
    // None: the row stays a field, no gloss, and None is the answer.
    v = chooseLexical(v, id, 'gloss', null);
    expect(lexicalChoice(v, id, 'gloss').value).toBeNull();
    expect(wizardSession(v).roles[gl.row]).toBe(ROLES.MORPH_FIELD);
    expect(glossFields(wizardSession(v))).toEqual([]);
    // A row made the gloss after None: the row is the answer.
    const again = answerRow(v, gl.row, { role: ROLES.MORPH_FIELD, name: 'gl', gloss: true });
    expect(lexicalChoice(again, id, 'gloss').value).toBe(gl.row);
    // A row that was skipped becomes the gloss field.
    const skipped = answerRow(w, gl.row, { role: ROLES.OFF });
    const g = chooseLexical(skipped, id, 'gloss', gl.row);
    expect(glossFields(wizardSession(g))).toEqual(['gl']);
  });

  it('ask it where the project has a gloss field of its own, the answer filling that field', () => {
    const p = addFiles(startWizard({ glossField: 'Gloss', fields: { Morpheme: ['Gloss'] } }), [
      eaf('a.eaf'),
    ]);
    const id = pagesOf(p).find((x) => x.phase === TIERS_PAGE).id;
    const gl = pagesOf(p)
      .find((x) => x.id === id)
      .questions.find((q) => q.tier === 'gl');
    expect(lexicalChoice(p, id, 'gloss').value).toBeUndefined();
    // Next with no answer: a new field, never a second gloss.
    expect(glossFields(wizardSession(nextAll(p)))).toEqual([]);
    const v = chooseLexical(p, id, 'gloss', gl.row);
    expect(wizardSession(v).fieldNames[gl.row]).toBe('Gloss');
    expect(glossFields(wizardSession(v))).toEqual(['Gloss']);
    expect(lexicalChoice(v, id, 'gloss').value).toBe(gl.row);
    // None: the tier leaves the project's field for its own new one.
    const u = chooseLexical(v, id, 'gloss', null);
    expect(wizardSession(u).fieldNames[gl.row]).toBe('gl');
    expect(glossFields(wizardSession(u))).toEqual([]);
    expect(lexicalChoice(u, id, 'gloss').value).toBeNull();
    // The row put in the project's field is the same answer.
    const r = answerRow(p, gl.row, { role: ROLES.MORPH_FIELD, name: 'Gloss' });
    expect(lexicalChoice(r, id, 'gloss').value).toBe(gl.row);
  });

  it('are not asked where the layout has no morphemes', () => {
    const v = addFiles(startWizard(), [eaf('a.eaf', { drop: ['mb', 'gl'] })]);
    const id = pagesOf(v).find((x) => x.phase === TIERS_PAGE).id;
    expect(lexicalChoice(v, id, 'gloss')).toBeNull();
  });
});

describe('a layout’s other tiers, among others', () => {
  it('count a candidate’s annotations in the layout’s own files, not the whole batch', () => {
    // b.eaf's sentences are its own row, its Language top tier shared with a.eaf.
    const v = addFiles(startWizard(), [eaf('a.eaf'), eaf('b.eaf', { names: { utt: 'U2' } })]);
    const sentences = questionsOf(v).filter((q) => q.kind === QUESTION.SENTENCES);
    expect(sentences).toHaveLength(2);
    const language = sentences[1].candidates.find((c) => c.tier === 'Language');
    expect(language.count).toBe(1);
    expect(v.session.comparison.nodes.find((n) => n.key === language.row).annotationCount).toBe(2);
  });

  // b.eaf's tiers sit under another sentence tier: rows of their own.
  const other = { names: { utt: 'U2', Language: 'nt' }, drop: ['ps'] };

  it('offer no part of speech under the name the gloss fills', () => {
    let v = addFiles(startWizard(), [eaf('a.eaf'), eaf('b.eaf', other)]);
    const glIn = (file) =>
      questionsOf(v).find(
        (q) => q.kind === QUESTION.TIER && q.tier === 'gl' && q.files.includes(file),
      );
    v = answer(v, glIn('a.eaf').id, { role: ROLES.MORPH_FIELD, name: 'gl', gloss: true });
    const offered = glIn('b.eaf').candidates;
    expect(offered.some((c) => c.gloss && c.name === 'gl')).toBe(true);
    expect(offered.some((c) => c.pos)).toBe(false);
  });
});
