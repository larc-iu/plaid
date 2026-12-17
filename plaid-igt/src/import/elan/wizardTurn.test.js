import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf';
import { ROLES } from './schema';
import { addFiles, answer, QUESTION, questionsOf, startWizard, wizardSession } from './wizard';
import {
  applyTurn,
  CONVERSATION_ENTRIES,
  EXAMPLE_CHARS,
  NAME_CHARS,
  openQuestions,
  personEntry,
  SAY_CHARS,
  turnEntry,
  turnRequest,
  TURN_TASK,
} from './wizardTurn';

// What the assistant that leads the ELAN wizard is given for one turn, and how
// its answer is put on the wizard: only through the wizard's own `answer`,
// with whatever it refuses dropped. Fake answers only, no model.

// Sentences `utt`, words `wd`, morphemes `mb` with glosses `gl`, a part of
// speech `ps` on each word, a translation `ft` of each sentence, a top tier
// `Language` holding one value, and, with `pair`, a tier `Ft` beside `ft`
// whose name reads alike.
const ref = (id, of, v, prev) =>
  `<ANNOTATION><REF_ANNOTATION ANNOTATION_ID="${id}" ANNOTATION_REF="${of}"${prev ? ` PREVIOUS_ANNOTATION="${prev}"` : ''}><ANNOTATION_VALUE>${v}</ANNOTATION_VALUE></REF_ANNOTATION></ANNOTATION>`;
const eaf = ({ pair = false, long = false } = {}) =>
  readEaf(
    `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER><TIME_SLOT TIME_SLOT_ID="t1" TIME_VALUE="0"/><TIME_SLOT TIME_SLOT_ID="t2" TIME_VALUE="900"/></TIME_ORDER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>los perros</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<TIER TIER_ID="wd" LINGUISTIC_TYPE_REF="sub" PARENT_REF="utt">${ref('w1', 'a1', 'los')}${ref('w2', 'a1', 'perros', 'w1')}</TIER>
<TIER TIER_ID="mb" LINGUISTIC_TYPE_REF="sub" PARENT_REF="wd">${ref('m1', 'w1', 'lo')}${ref('m2', 'w1', '-s', 'm1')}${ref('m3', 'w2', 'perro')}${ref('m4', 'w2', '-s', 'm3')}</TIER>
<TIER TIER_ID="gl" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="mb">${ref('g1', 'm1', 'the')}${ref('g2', 'm2', 'PL')}${ref('g3', 'm3', 'dog')}${ref('g4', 'm4', 'PL')}</TIER>
<TIER TIER_ID="ps" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="wd">${ref('p1', 'w1', 'DET')}${ref('p2', 'w2', 'N')}</TIER>
<TIER TIER_ID="ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="utt">${ref('f1', 'a1', long ? 'x'.repeat(EXAMPLE_CHARS + 5) : 'the dogs')}</TIER>
${pair ? `<TIER TIER_ID="Ft" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="utt">${ref('f2', 'a1', 'dogs')}</TIER>` : ''}
<TIER TIER_ID="Language" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="l1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>Spanish</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`,
    'a.eaf',
  );

const FIELDS = { Sentence: ['Translation'], Word: [], Morpheme: [] };
const wizard = (opts) => addFiles(startWizard({ fields: FIELDS }), [eaf(opts)]);
const keyOf = (w, name) => w.session.comparison.nodes.find((n) => n.baseName === name)?.key;
// The short id the request gives a question of a kind, or a tier question's tier.
const qid = (request, pick) =>
  request.data.questions.find((q) => (q.ask === 'tier' ? q.tier === pick : q.ask === pick))?.id;
const tid = (request, name) =>
  request.data.questions.flatMap((q) => q.choices).find((c) => c.tier === name)?.value;

describe('the request', () => {
  it('gives the open questions with choices, examples and what is preselected', () => {
    const w = wizard();
    const r = turnRequest(w, { language: 'fr' });
    expect(r.task).toBe(TURN_TASK);
    expect(r.data.language).toBe('fr');
    expect(r.data.questions.map((q) => (q.ask === 'tier' ? q.tier : q.ask))).toEqual([
      'sentences',
      'words',
      'morphemes',
      'gl',
      'ps',
      'ft',
      'Language',
    ]);
    const [sentences, words] = r.data.questions;
    expect(sentences.choices[0]).toEqual({
      value: 't1',
      tier: 'utt',
      annotations: 1,
      examples: ['los perros'],
    });
    expect(sentences.preselected).toEqual({ value: 't1' });
    expect(words.under).toBe('utt');
    expect(words.choices.at(-1)).toEqual({ value: 'none' });
    const ft = r.data.questions.find((q) => q.tier === 'ft');
    expect(ft.level).toBe('sentence');
    expect(ft.under).toBe('utt');
    expect(ft.examples).toEqual(['the dogs']);
    expect(ft.choices).toEqual([
      { value: 'sentence field', name: 'Translation' },
      { value: 'sentence field', name: 'ft', new: true },
      { value: 'skip' },
    ]);
    const lang = r.data.questions.find((q) => q.tier === 'Language');
    expect(lang.choices).toEqual([{ value: 'sentences' }, { value: 'skip' }]);
    expect(lang.preselected).toEqual({ value: 'skip' });
    expect(r.data.answered).toEqual([]);
  });

  it('holds the answer to the questions and values given', () => {
    const r = turnRequest(wizard());
    const item = r.schema.properties.answers.items;
    expect(item.properties.question.enum).toEqual(['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7']);
    expect(item.properties.value.enum).toEqual(
      expect.arrayContaining(['t1', 'none', 'skip', 'sentence field', 'sentences']),
    );
    expect(r.schema.properties.say.maxLength).toBe(SAY_CHARS);
    expect(r.schema.required).toEqual(['say', 'answers']);
  });

  it('cuts long example values', () => {
    const r = turnRequest(wizard({ long: true }));
    const [example] = r.data.questions.find((q) => q.tier === 'ft').examples;
    expect([...example]).toHaveLength(EXAMPLE_CHARS + 1);
    expect(example.endsWith('…')).toBe(true);
  });

  it('lists what is settled apart from what is open, and the conversation', () => {
    let w = wizard();
    const words = questionsOf(w).find((q) => q.kind === QUESTION.WORDS);
    w = answer(w, words.id, null);
    const conversation = [
      turnEntry({ say: 'Hi', applied: [] }),
      personEntry({ reply: '  no words ' }),
    ];
    const r = turnRequest(w, { conversation });
    expect(r.data.answered).toEqual([{ ask: 'words', tier: null, value: 'none' }]);
    expect(r.data.questions.map((q) => q.ask)).not.toContain('words');
    expect(r.data.conversation).toEqual([
      { by: 'assistant', say: 'Hi', answers: [] },
      { by: 'person', wrote: 'no words' },
    ]);
  });

  it('sends the latest entries of a long conversation', () => {
    const conversation = Array.from({ length: CONVERSATION_ENTRIES + 3 }, (_, i) =>
      personEntry({ reply: `r${i}` }),
    );
    const sent = turnRequest(wizard(), { conversation }).data.conversation;
    expect(sent).toHaveLength(CONVERSATION_ENTRIES);
    expect(sent.at(-1)).toEqual({ by: 'person', wrote: `r${CONVERSATION_ENTRIES + 2}` });
  });

  it('asks about a pair of names that read alike', () => {
    const r = turnRequest(wizard({ pair: true }));
    const same = r.data.questions.find((q) => q.ask === 'same');
    expect(same.choices).toEqual([
      { value: 'keep both' },
      { value: 'merge', name: 'Ft' },
      { value: 'merge', name: 'ft' },
    ]);
  });
});

describe('the answer', () => {
  it('puts every valid answer on the wizard and says what it applied', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      {
        say: 'Is “the dogs” a translation?',
        answers: [
          { question: qid(r, 'sentences'), value: tid(r, 'utt') },
          { question: qid(r, 'words'), value: tid(r, 'wd') },
          { question: qid(r, 'morphemes'), value: 'none' },
          { question: qid(r, 'ft'), value: 'sentence field', name: 'Translation' },
          { question: qid(r, 'ps'), value: 'word field', name: 'Part of speech' },
          { question: qid(r, 'Language'), value: 'skip' },
        ],
      },
      r,
    );
    expect(got.say).toBe('Is “the dogs” a translation?');
    expect(got.applied.map(({ tier, value, name }) => [tier, value, name])).toEqual([
      ['utt', 'sentences', null],
      ['wd', 'words', null],
      [null, 'none', null],
      ['ft', 'sentence field', 'Translation'],
      ['ps', 'word field', 'Part of speech'],
      ['Language', 'skip', null],
    ]);
    expect(got.applied[3].fresh).toBe(false);
    expect(got.applied[4].fresh).toBe(true);
    const s = wizardSession(got.wizard);
    // With no morphemes, mb is a tier under the words, asked next.
    expect(s.roles[keyOf(w, 'mb')]).not.toBe(ROLES.MORPHEME);
    expect(s.roles[keyOf(w, 'ft')]).toBe(ROLES.SENTENCE_FIELD);
    expect(s.fieldNames[keyOf(w, 'ft')]).toBe('Translation');
    expect(s.fieldNames[keyOf(w, 'ps')]).toBe('Part of speech');
    // The wizard is at the last question answered, and what is left is open.
    expect(got.wizard.at).toBe(got.applied.at(-1).question);
    expect(openQuestions(got.wizard).map((q) => q.tier ?? q.kind)).toEqual(['mb']);
  });

  it('is at the furthest question answered, whatever the order of the answers', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      {
        say: '',
        answers: [
          { question: qid(r, 'ft'), value: 'skip' },
          { question: qid(r, 'gl'), value: 'skip' },
        ],
      },
      r,
    );
    expect(got.wizard.at).toBe(got.applied[0].question);
  });

  it('gives a field with no name the name the question offers', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      { say: '', answers: [{ question: qid(r, 'ft'), value: 'sentence field' }] },
      r,
    );
    expect(got.applied[0].name).toBe('ft');
    expect(wizardSession(got.wizard).fieldNames[keyOf(w, 'ft')]).toBe('ft');
  });

  it('drops answers to questions it was not asked', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      {
        say: 'ok',
        answers: [
          { question: 'q99', value: 'skip' },
          { question: 'sentences:x', value: 't1' },
          { question: qid(r, 'Language'), value: 'skip' },
        ],
      },
      r,
    );
    expect(got.applied.map((a) => a.tier)).toEqual(['Language']);
  });

  it('drops values a question does not offer', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      {
        say: 'ok',
        answers: [
          // Not a tier of the files, not a tier of the choices, no sentences.
          { question: qid(r, 'sentences'), value: 't99' },
          { question: qid(r, 'sentences'), value: 'none' },
          { question: qid(r, 'words'), value: tid(r, 'Language') },
          { question: qid(r, 'ft'), value: 'orthography' },
          { question: qid(r, 'ft'), value: 'sentence field', name: 'x'.repeat(NAME_CHARS + 1) },
          { question: qid(r, 'gl'), value: 42 },
          null,
          'skip',
        ],
      },
      r,
    );
    expect(got.applied).toEqual([]);
    expect(got.wizard).toBe(w);
    expect(got.say).toBe('ok');
  });

  it('drops a value at another level than the tier sits at', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      {
        say: 'ok',
        answers: [
          { question: qid(r, 'ft'), value: 'word field', name: 'Gloss' },
          { question: qid(r, 'gl'), value: 'sentence field', name: 'Translation' },
          { question: qid(r, 'morphemes'), value: tid(r, 'wd') },
        ],
      },
      r,
    );
    expect(got.applied).toEqual([]);
  });

  it('keeps the first of two answers to one question', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      {
        say: '',
        answers: [
          { question: qid(r, 'Language'), value: 'skip' },
          { question: qid(r, 'Language'), value: 'sentences' },
        ],
      },
      r,
    );
    expect(got.applied.map((a) => a.value)).toEqual(['skip']);
  });

  it('is no answer when it holds neither a sentence nor an answer that fits', () => {
    const w = wizard();
    const r = turnRequest(w);
    expect(applyTurn(w, {}, r)).toBeNull();
    expect(applyTurn(w, null, r)).toBeNull();
    expect(applyTurn(w, { say: '  ', answers: [] }, r)).toBeNull();
    expect(applyTurn(w, { say: '', answers: [{ question: 'q1', value: 'x' }] }, r)).toBeNull();
    // A sentence alone is a turn: a question back, say.
    expect(applyTurn(w, { say: 'Which is the transcription?', answers: [] }, r).applied).toEqual(
      [],
    );
  });

  it('cuts a sentence that is too long', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(w, { say: `${'a'.repeat(SAY_CHARS)}bbb`, answers: [] }, r);
    expect([...got.say]).toHaveLength(SAY_CHARS + 1);
    expect(got.say.endsWith('a…')).toBe(true);
  });

  it('drops answers to questions answered since, or gone with an earlier answer', () => {
    let w = wizard();
    const r = turnRequest(w);
    // The person answered the Language question meanwhile.
    const lang = questionsOf(w).find((q) => q.tier === 'Language');
    w = answer(w, lang.id, { role: ROLES.OFF });
    // The words question was asked under utt: with Language as the
    // sentences, it is not asked any more.
    const got = applyTurn(
      w,
      {
        say: '',
        answers: [
          { question: qid(r, 'Language'), value: 'sentences' },
          { question: qid(r, 'sentences'), value: tid(r, 'Language') },
          { question: qid(r, 'words'), value: tid(r, 'wd') },
        ],
      },
      r,
    );
    expect(got.applied.map((a) => [a.tier, a.value])).toEqual([['Language', 'sentences']]);
  });

  it('merges a pair of names that read alike, or keeps both', () => {
    const w = wizard({ pair: true });
    const r = turnRequest(w);
    const merged = applyTurn(
      w,
      { say: '', answers: [{ question: qid(r, 'same'), value: 'merge', name: 'ft' }] },
      r,
    );
    expect(merged.applied[0]).toMatchObject({ kind: QUESTION.SAME, value: 'merge', name: 'ft' });
    expect(
      questionsOf(merged.wizard).filter((q) => q.kind === QUESTION.TIER && /^f/i.test(q.tier)),
    ).toHaveLength(1);
    const kept = applyTurn(
      w,
      { say: '', answers: [{ question: qid(r, 'same'), value: 'keep both' }] },
      r,
    );
    expect(kept.applied[0]).toMatchObject({ value: 'keep both', tier: 'Ft, ft' });
    const wrong = applyTurn(
      w,
      { say: 'x', answers: [{ question: qid(r, 'same'), value: 'merge', name: 'gl' }] },
      r,
    );
    expect(wrong.applied).toEqual([]);
  });

  it('makes the conversation’s entries', () => {
    expect(
      turnEntry({
        say: 'Right?',
        applied: [{ tier: 'ft', value: 'sentence field', name: 'Translation', level: 'Sentence' }],
      }),
    ).toEqual({
      by: 'assistant',
      say: 'Right?',
      answers: [{ tier: 'ft', value: 'sentence field', name: 'Translation' }],
    });
    expect(personEntry({ yes: true })).toEqual({ by: 'person', pressed: 'Yes' });
    expect(personEntry({ no: true })).toEqual({ by: 'person', pressed: 'No' });
  });
});
