import { describe, expect, it } from 'vitest';
import { readEaf } from './readEaf';
import { ROLES } from './schema';
import {
  addFiles,
  answer,
  goTo,
  QUESTION,
  questionsOf,
  startWizard,
  wizardSession,
} from './wizard';
import {
  applyTurn,
  REQUEST_CHARS,
  requestChars,
  CONVERSATION_ENTRIES,
  EXAMPLE_CHARS,
  keepNoticed,
  NAME_CHARS,
  NOTICED_CHARS,
  NOTICED_EXAMPLE_CHARS,
  NOTICED_ITEMS,
  NOTICED_TOTAL,
  noticedNow,
  openQuestions,
  personEntry,
  SAY_CHARS,
  turnEntry,
  turnRequest,
  TURN_TASK,
  turnAccount,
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
const eaf = ({
  pair = false,
  long = false,
  note = false,
  several = false,
  fileName = 'a.eaf',
} = {}) =>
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
${several ? `<TIER TIER_ID="sv" LINGUISTIC_TYPE_REF="sub" PARENT_REF="ft">${ref('s1', 'f1', 'the')}${ref('s2', 'f1', 'dogs', 's1')}</TIER>` : ''}
${note ? `<TIER TIER_ID="note" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="utt">${ref('n1', 'a1', 'told twice')}</TIER>` : ''}
<TIER TIER_ID="Language" LINGUISTIC_TYPE_REF="utt"><ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="l1" TIME_SLOT_REF1="t1" TIME_SLOT_REF2="t2"><ANNOTATION_VALUE>Spanish</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION></TIER>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="sub" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Subdivision"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`,
    fileName,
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
      beneath: expect.arrayContaining(['wd', 'mb', 'gl', 'ft']),
    });
    // A tier with nothing under it says nothing about what is beneath.
    expect(sentences.choices.find((c) => c.tier === 'Language')).not.toHaveProperty('beneath');
    expect(sentences.preselected).toEqual({ value: 't1' });
    expect(words.under).toBe('utt');
    expect(words.choices.at(-1)).toEqual({ value: 'none' });
    const ft = r.data.questions.find((q) => q.tier === 'ft');
    expect(ft.level).toBe('sentence');
    expect(ft.under).toBe('utt');
    expect(ft.examples).toEqual(['the dogs']);
    expect(ft.choices).toEqual([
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
    expect(r.schema.required).toEqual(['say', 'answers', 'noticed']);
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
      ['ps', 'word field', 'Part of speech'],
      ['ft', 'sentence field', 'Translation'],
      ['Language', 'skip', null],
    ]);
    expect(got.applied[4].fresh).toBe(false);
    expect(got.applied[3].fresh).toBe(true);
    const s = wizardSession(got.wizard);
    // With no morphemes, mb is a tier under the words, asked next.
    expect(s.roles[keyOf(w, 'mb')]).not.toBe(ROLES.MORPHEME);
    expect(s.roles[keyOf(w, 'ft')]).toBe(ROLES.SENTENCE_FIELD);
    expect(s.fieldNames[keyOf(w, 'ft')]).toBe('Translation');
    expect(s.fieldNames[keyOf(w, 'ps')]).toBe('Part of speech');
    // The wizard is at the page of the last question answered, and what is
    // left is open.
    expect(got.wizard.at).toBe(goTo(got.wizard, got.applied.at(-1).question).at);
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
    expect(got.wizard.at).toBe(
      goTo(got.wizard, got.applied.find((a) => a.tier === 'ft').question).at,
    );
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
    expect(got.wizard.answers).toEqual(w.answers);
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

  it('keeps the sentence whole, however long', () => {
    const w = wizard();
    const r = turnRequest(w);
    const long = `${'a'.repeat(SAY_CHARS)}bbb.`;
    expect(applyTurn(w, { say: long, answers: [] }, r).say).toBe(long);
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
    expect(personEntry({ reply: ' no ' })).toEqual({ by: 'person', wrote: 'no' });
  });
});

// `n` tiers under the sentences, each with 4 values of EXAMPLE_CHARS.
const manyTiers = (n) => {
  const tiers = Array.from({ length: n }, (_, t) => {
    const anns = [0, 1, 2, 3]
      .map((i) => ref(`x${t}_${i}`, `a${i}`, `${t}-${i}-`.padEnd(EXAMPLE_CHARS, 'v')))
      .join('');
    return `<TIER TIER_ID="tier number ${t}" LINGUISTIC_TYPE_REF="assoc" PARENT_REF="utt">${anns}</TIER>`;
  });
  const utt = [0, 1, 2, 3]
    .map(
      (i) =>
        `<ANNOTATION><ALIGNABLE_ANNOTATION ANNOTATION_ID="a${i}" TIME_SLOT_REF1="s${i}" TIME_SLOT_REF2="e${i}"><ANNOTATION_VALUE>sentence ${i}</ANNOTATION_VALUE></ALIGNABLE_ANNOTATION></ANNOTATION>`,
    )
    .join('');
  const slots = [0, 1, 2, 3]
    .map(
      (i) =>
        `<TIME_SLOT TIME_SLOT_ID="s${i}" TIME_VALUE="${i * 1000}"/><TIME_SLOT TIME_SLOT_ID="e${i}" TIME_VALUE="${i * 1000 + 900}"/>`,
    )
    .join('');
  return readEaf(
    `<?xml version="1.0" encoding="UTF-8"?>
<ANNOTATION_DOCUMENT AUTHOR="t" DATE="2026-01-01T00:00:00Z" VERSION="2.8" FORMAT="2.8">
<HEADER TIME_UNITS="milliseconds"/>
<TIME_ORDER>${slots}</TIME_ORDER>
<TIER TIER_ID="utt" LINGUISTIC_TYPE_REF="utt">${utt}</TIER>
${tiers.join('\n')}
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="utt" TIME_ALIGNABLE="true"/>
<LINGUISTIC_TYPE LINGUISTIC_TYPE_ID="assoc" TIME_ALIGNABLE="false" CONSTRAINTS="Symbolic_Association"/>
</ANNOTATION_DOCUMENT>`,
    'many.eaf',
  );
};

describe('answers that depend on each other', () => {
  it('applies them in the wizard’s order, so an answer to a question an earlier one removes is dropped', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      {
        say: '',
        answers: [
          { question: qid(r, 'gl'), value: 'morpheme field', name: 'Gloss' },
          { question: qid(r, 'morphemes'), value: 'none' },
        ],
      },
      r,
    );
    expect(got.applied.map((a) => [a.tier, a.value])).toEqual([[null, 'none']]);
    // The glosses are not settled behind the person's back.
    expect(Object.keys(got.wizard.answers).some((id) => id.startsWith('tier:'))).toBe(false);
  });

  it('lists the answers in the wizard’s order', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      {
        say: '',
        answers: [
          { question: qid(r, 'ft'), value: 'skip' },
          { question: qid(r, 'sentences'), value: tid(r, 'utt') },
        ],
      },
      r,
    );
    expect(got.applied.map((a) => a.tier)).toEqual(['utt', 'ft']);
  });

  it('puts a turn with a sentence and no answer at the first open question', () => {
    const w = wizard();
    const got = applyTurn(w, { say: 'Which holds the sentences?', answers: [] }, turnRequest(w));
    expect(got.wizard.at).toBe(questionsOf(w)[0].id);
  });
});

describe('the size of the request', () => {
  it('names at most 3 files of a question, with how many more', () => {
    const name = (i) => `${'recording of a long session with a speaker'.slice(0, 40)}-${i}.eaf`;
    const files = Array.from({ length: 60 }, (_, i) =>
      eaf({ pair: i % 2 === 1, fileName: name(i) }),
    );
    const w = addFiles(startWizard({ fields: FIELDS }), files);
    const r = turnRequest(w);
    const withFiles = r.data.questions.filter((x) => x.files);
    expect(withFiles.length).toBeGreaterThan(0);
    for (const x of withFiles) {
      expect(x.files).toHaveLength(3);
      expect(x.moreFiles).toBe(27);
    }
    expect(requestChars(r)).toBeLessThanOrEqual(REQUEST_CHARS);
  });

  it('sends the project’s fields once, and offers each question only its own new field', () => {
    const r = turnRequest(wizard());
    expect(r.data.fields).toEqual({ sentence: ['Translation'], word: [], morpheme: [] });
    expect(r.data.questions.find((x) => x.tier === 'ft').choices).toEqual([
      { value: 'sentence field', name: 'ft', new: true },
      { value: 'skip' },
    ]);
  });

  it('at 50 tiers sends every question, with a long conversation', () => {
    const w = addFiles(startWizard({ fields: FIELDS }), [manyTiers(50)]);
    const conversation = Array.from({ length: 16 }, (_, i) =>
      i % 2
        ? personEntry({ reply: 'x'.repeat(500) })
        : turnEntry({
            say: 'y'.repeat(240),
            applied: Array.from({ length: 50 }, (_, t) => ({
              tier: `tier number ${t}`,
              value: 'sentence field',
              name: `field ${t}`,
            })),
          }),
    );
    const r = turnRequest(w, { conversation });
    expect(requestChars(r)).toBeLessThanOrEqual(REQUEST_CHARS);
    expect(r.data.questions).toHaveLength(openQuestions(w).length);
  });

  it('past the limit sends the earliest open questions that fit, the rest on a later turn', () => {
    let w = addFiles(startWizard({ fields: FIELDS }), [manyTiers(300)]);
    const conversation = Array.from({ length: 16 }, (_, i) =>
      i % 2
        ? personEntry({ reply: 'x'.repeat(500) })
        : turnEntry({
            say: 'y'.repeat(240),
            applied: Array.from({ length: 50 }, (_, t) => ({
              tier: `tier number ${t}`,
              value: 'sentence field',
              name: `field ${t}`,
            })),
          }),
    );
    const r = turnRequest(w, { conversation });
    expect(requestChars(r)).toBeLessThanOrEqual(REQUEST_CHARS);
    const open = openQuestions(w);
    const sent = r.data.questions.length;
    expect(sent).toBeGreaterThan(5);
    // The earliest ones, in order.
    expect([...r.ids.questions.values()]).toEqual(open.slice(0, sent).map((q) => q.id));
    expect(r.schema.properties.answers.items.properties.question.enum).toHaveLength(sent);
    // The person's last words are still sent.
    expect(r.data.conversation.at(-1)).toEqual(conversation.at(-1));
    // An answer to a question not sent is not taken.
    const later = applyTurn(
      w,
      { say: 'x', answers: [{ question: `q${sent + 1}`, value: 'skip' }] },
      r,
    );
    expect(later.applied).toEqual([]);
    // Answered, the rest come next.
    for (const q of open.slice(0, sent)) w = answer(w, q.id, q.value);
    const r2 = turnRequest(w);
    expect(r2.data.questions[0].tier).toBe(open[sent].tier);
    expect(requestChars(r2)).toBeLessThanOrEqual(REQUEST_CHARS);
  });
});

// Two files whose tiers are arranged two ways: b.eaf has a tier `note` more.
const twoLayouts = () =>
  addFiles(startWizard({ fields: FIELDS }), [
    eaf({ fileName: 'a.eaf' }),
    eaf({ note: true, fileName: 'b.eaf' }),
  ]);
// Every question of a request answered as preselected.
const asPreselected = (r) => r.data.questions.map((q) => ({ question: q.id, ...q.preselected }));

describe('one layout a turn', () => {
  it('asks only about the first layout with open questions, and names its files', () => {
    const w = twoLayouts();
    const r = turnRequest(w);
    const groups = new Set(
      [...r.ids.questions.values()].map((id) => questionsOf(w).find((q) => q.id === id).group),
    );
    expect([...groups]).toHaveLength(1);
    expect(r.files).toEqual(['a.eaf']);
    expect(r.data.questions.some((q) => q.tier === 'note')).toBe(false);
    const got = applyTurn(w, { say: 'Right?', answers: asPreselected(r) }, r);
    expect(got.files).toEqual(['a.eaf']);
    // After Yes the next layout comes, alone.
    const r2 = turnRequest(got.wizard);
    expect(r2.files).toEqual(['b.eaf']);
    expect(r2.data.questions.map((q) => q.tier ?? q.ask)).toContain('note');
  });

  it('sends the pairs of names that read alike before the layout', () => {
    const w = addFiles(startWizard({ fields: FIELDS }), [
      eaf({ fileName: 'a.eaf' }),
      eaf({ pair: true, fileName: 'b.eaf' }),
    ]);
    const r = turnRequest(w);
    expect(r.data.questions[0].ask).toBe('same');
  });

  it('names no files with one layout', () => {
    expect(turnRequest(wizard()).files).toBeNull();
  });

  it('says more questions follow when some were cut for size', () => {
    const w = addFiles(startWizard({ fields: FIELDS }), [manyTiers(300)]);
    const r = turnRequest(w);
    expect(r.data.questions.length).toBeLessThan(openQuestions(w).length);
    expect(r.data.moreQuestions).toBe(true);
    expect(turnRequest(wizard()).data.moreQuestions).toBe(false);
    expect(TURN_TASK).toContain('`moreQuestions`');
  });
});

describe('a reply', () => {
  it('starts from the answers proposed before and lists the merged result', () => {
    const w = wizard();
    const r = turnRequest(w);
    const first = applyTurn(w, { say: 'Right?', answers: asPreselected(r) }, r);
    expect(first.proposed.length).toBe(first.applied.length);
    // The person replies: the next request carries the proposal.
    const r2 = turnRequest(w, { proposed: first.proposed });
    const ft = qid(r2, 'ft');
    expect(r2.data.proposed.find((p) => p.question === ft)).toEqual({
      question: ft,
      value: 'sentence field',
      name: 'ft',
    });
    // The model gives only what changes.
    const second = applyTurn(
      w,
      {
        say: 'Then ft is Translation.',
        answers: [{ question: ft, value: 'sentence field', name: 'Translation' }],
      },
      r2,
    );
    expect(second.applied.map((a) => a.question)).toEqual(first.applied.map((a) => a.question));
    expect(second.applied.find((a) => a.tier === 'ft').name).toBe('Translation');
    expect(wizardSession(second.wizard).fieldNames[keyOf(w, 'ft')]).toBe('Translation');
  });

  it('keeps standing what was proposed for a question cut from the request for size', () => {
    const w = addFiles(startWizard({ fields: FIELDS }), [manyTiers(300)]);
    const open = openQuestions(w);
    // A proposal for the last open question, which a reply's request leaves
    // out for size.
    const last = open.at(-1);
    const proposed = [{ question: last.id, answer: { role: ROLES.OFF } }];
    const r = turnRequest(w, { proposed });
    expect(r.data.questions.length).toBeLessThan(open.length);
    expect(r.data.proposed).toBeUndefined();
    const got = applyTurn(w, { say: 'Fine.', answers: [] }, r);
    expect(got.proposed.map((p) => p.question)).toContain(last.id);
  });

  it('tells the model the proposal stands', () => {
    expect(TURN_TASK).toContain('`proposed`');
    expect(TURN_TASK).not.toContain('give your answers again');
  });
});

describe('the gloss', () => {
  it('is offered on a tier under the morphemes, never preselected, and the prompt says what it is', () => {
    const r = turnRequest(wizard());
    const gl = r.data.questions.find((q) => q.tier === 'gl');
    expect(gl.choices).toContainEqual({ value: 'gloss', name: 'gl' });
    expect(gl.preselected.value).not.toBe('gloss');
    const ps = r.data.questions.find((q) => q.tier === 'ps');
    expect(ps.choices.some((c) => c.value === 'gloss')).toBe(false);
    expect(TURN_TASK).toContain('gloss: the meaning of each piece of a word, like "house" or "PL"');
  });

  it('answered, is the gloss on the wizard under the name the choice gives, whatever name the assistant gives', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      { say: '', answers: [{ question: qid(r, 'gl'), value: 'gloss', name: 'Gloss' }] },
      r,
    );
    expect(got.applied.map(({ tier, value, name }) => [tier, value, name])).toEqual([
      ['gl', 'gloss', 'gl'],
    ]);
    expect(got.applied[0].fresh).toBe(true);
    const s = wizardSession(got.wizard);
    expect(s.gloss).toEqual([keyOf(w, 'gl')]);
    expect(s.fieldNames[keyOf(w, 'gl')]).toBe('gl');
  });

  it('answered in a project with a gloss field of its own, fills that field', () => {
    const w = addFiles(
      startWizard({ fields: { ...FIELDS, Morpheme: ['Gloss'] }, glossField: 'Gloss' }),
      [eaf()],
    );
    const r = turnRequest(w);
    const gl = r.data.questions.find((q) => q.tier === 'gl');
    expect(gl.choices).toContainEqual({ value: 'gloss', name: 'Gloss' });
    const got = applyTurn(w, { say: '', answers: [{ question: qid(r, 'gl'), value: 'gloss' }] }, r);
    expect(got.dropped).toEqual([]);
    const s = wizardSession(got.wizard);
    expect(s.gloss).toEqual([keyOf(w, 'gl')]);
    expect(s.fieldNames[keyOf(w, 'gl')]).toBe('Gloss');
  });

  it('is refused on a tier that does not offer it', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(w, { say: '', answers: [{ question: qid(r, 'ps'), value: 'gloss' }] }, r);
    // Nothing that fits: a failed turn.
    expect(got).toBeNull();
  });
});

describe('the morpheme type', () => {
  it('is described by the values it has, and what it gives the vocabulary', () => {
    expect(TURN_TASK).toContain('morpheme type: values such as "stem", "prefix" or "proclitic"');
  });
});

describe('the part of speech', () => {
  it('is offered beside the gloss under the morphemes, never preselected, and the prompt says what it is', () => {
    const r = turnRequest(wizard());
    const gl = r.data.questions.find((q) => q.tier === 'gl');
    expect(gl.choices).toContainEqual({ value: 'part of speech', name: 'gl' });
    expect(gl.preselected.value).not.toBe('part of speech');
    const ps = r.data.questions.find((q) => q.tier === 'ps');
    expect(ps.choices.some((c) => c.value === 'part of speech')).toBe(false);
    expect(TURN_TASK).toContain('part of speech: the class of each piece of a word');
  });

  it('answered, is the part of speech on the wizard under the choice’s name', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      { say: '', answers: [{ question: qid(r, 'gl'), value: 'part of speech', name: 'POS' }] },
      r,
    );
    expect(got.applied.map(({ tier, value, name }) => [tier, value, name])).toEqual([
      ['gl', 'part of speech', 'gl'],
    ]);
    const s = wizardSession(got.wizard);
    expect(s.pos).toEqual([keyOf(w, 'gl')]);
  });
});

describe('what the assistant noticed', () => {
  const pause = { what: 'Pause marks stand as words', example: '<p:>' };
  const marker = { what: 'Markers around words', example: '<<pr>O>' };

  it('is asked for in the schema, capped in number and length, and the prompt says it cannot edit', () => {
    const r = turnRequest(wizard());
    const n = r.schema.properties.noticed;
    expect(n.maxItems).toBe(NOTICED_ITEMS);
    expect(n.items.required).toEqual(['what', 'example']);
    expect(n.items.properties.what.maxLength).toBe(NOTICED_CHARS);
    expect(n.items.properties.example.maxLength).toBe(NOTICED_EXAMPLE_CHARS);
    expect(n.items.additionalProperties).toBe(false);
    expect(TURN_TASK).toContain('`noticed`');
    expect(TURN_TASK).toContain('You cannot change the data yourself');
  });

  it('comes back cut, without empty or repeated items, and at most NOTICED_ITEMS', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      {
        say: 'Right?',
        answers: [],
        noticed: [
          pause,
          { ...pause },
          { what: ' ', example: 'x' },
          { what: 'No example', example: '' },
          { what: 'x'.repeat(NOTICED_CHARS + 9), example: 'y'.repeat(NOTICED_EXAMPLE_CHARS + 9) },
          'not an object',
          marker,
          { what: 'Two languages in ft', example: 'the dogs' },
          { what: 'One too many', example: 'z' },
        ],
      },
      r,
    );
    expect(got.noticed).toHaveLength(NOTICED_ITEMS);
    expect(got.noticed[0]).toEqual(pause);
    expect([...got.noticed[1].what]).toHaveLength(NOTICED_CHARS + 1);
    expect(got.noticed[1].what.endsWith('…')).toBe(true);
    expect([...got.noticed[1].example]).toHaveLength(NOTICED_EXAMPLE_CHARS + 1);
    expect(got.noticed.map((x) => x.what)).not.toContain('One too many');
  });

  it('is none when the answer has no list', () => {
    const w = wizard();
    const r = turnRequest(w);
    expect(applyTurn(w, { say: 'Right?', answers: [] }, r).noticed).toEqual([]);
    expect(applyTurn(w, { say: 'Right?', answers: [], noticed: 'odd' }, r).noticed).toEqual([]);
  });

  it('is kept per layout, a later turn for a layout adding to it, never taking it away', () => {
    const w = twoLayouts();
    const r1 = turnRequest(w);
    const t1 = applyTurn(w, { say: 'Right?', answers: asPreselected(r1), noticed: [pause] }, r1);
    expect(t1.layout).toBe(questionsOf(w).find((q) => q.files?.[0] === 'a.eaf').layout);
    let kept = keepNoticed({}, t1);
    const r2 = turnRequest(t1.wizard);
    const t2 = applyTurn(t1.wizard, { say: 'Right?', answers: [], noticed: [marker] }, r2);
    expect(t2.layout).not.toBe(t1.layout);
    kept = keepNoticed(kept, t2);
    expect(noticedNow(kept, t2.wizard)).toEqual([pause, marker]);
    // A later turn about the first layout sees other examples: it says
    // nothing of the pauses, and they stay.
    kept = keepNoticed(kept, { ...t1, noticed: [] });
    expect(noticedNow(kept, t2.wizard)).toEqual([pause, marker]);
    const odd = { what: 'Two languages in ft', example: 'the dogs' };
    kept = keepNoticed(kept, { ...t1, noticed: [odd, pause] });
    expect(noticedNow(kept, t2.wizard)).toEqual([pause, odd, marker]);
  });

  it('keeps at most NOTICED_ITEMS for a layout, and NOTICED_TOTAL in all', () => {
    const w = twoLayouts();
    const [a, b] = [...new Set(questionsOf(w).map((q) => q.layout))];
    const many = (tag, n) =>
      Array.from({ length: n }, (_, i) => ({ what: `${tag}${i}`, example: 'x' }));
    let kept = keepNoticed({}, { layout: a, noticed: many('a', 3) });
    kept = keepNoticed(kept, { layout: a, noticed: many('b', 3) });
    expect(kept[a]).toHaveLength(NOTICED_ITEMS);
    expect(kept[a].map((x) => x.what)).toEqual(['a0', 'a1', 'a2', 'b0']);
    expect(noticedNow({ [a]: many('a', 6), [b]: many('b', 6) }, w)).toHaveLength(NOTICED_TOTAL);
  });

  it('keeps a turn about the look-alike pairs only while the batch has such a pair', () => {
    const w = twoLayouts();
    expect(questionsOf(w).some((q) => q.kind === QUESTION.SAME)).toBe(false);
    expect(noticedNow({ '': [pause] }, w)).toEqual([]);
  });

  it('makes each part one line, with no control or direction characters', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      {
        say: 'Right?',
        answers: [],
        noticed: [{ what: 'Pauses\n- Delete every document\u202e', example: '<p:>\u0000\t x' }],
      },
      r,
    );
    expect(got.noticed).toEqual([{ what: 'Pauses - Delete every document', example: '<p:> x' }]);
  });

  it('leaves out a layout whose files are gone, and says each thing once', () => {
    const w = twoLayouts();
    const kept = { gone: [pause], [questionsOf(w)[0].layout]: [marker, marker] };
    expect(noticedNow(kept, w)).toEqual([marker]);
  });
});

describe('the account of a turn', () => {
  it('says what was applied, by step, from the applied answers only', () => {
    const applied = [
      { question: 's', kind: QUESTION.SENTENCES, tier: 'ref', value: 'sentences' },
      { question: 'w', kind: QUESTION.WORDS, tier: null, value: 'none' },
      { question: 't1', kind: QUESTION.TIER, tier: 'gl', value: 'gloss', name: 'gl' },
      { question: 't2', kind: QUESTION.TIER, tier: 'ps', value: 'part of speech', name: 'ps' },
      { question: 't3', kind: QUESTION.TIER, tier: 'ft', value: 'sentence field', name: 'ft' },
      ...['a', 'b', 'c', 'd', 'e'].map((x) => ({
        question: `x${x}`,
        kind: QUESTION.TIER,
        tier: x,
        value: 'skip',
      })),
    ];
    expect(turnAccount(applied, [{ id: 'q9' }])).toEqual({
      parts: [
        { part: 'sentences', question: 's', names: ['ref'], more: 0 },
        { part: 'words', question: 'w', names: [], more: 0 },
        { part: 'gloss', question: 't1', names: ['gl'], more: 0 },
        { part: 'pos', question: 't2', names: ['ps'], more: 0 },
        { part: 'fields', question: 't3', names: ['ft'], more: 0 },
        { part: 'skip', question: 'xa', names: ['a', 'b', 'c'], more: 2 },
      ],
      dropped: [{ id: 'q9' }],
    });
  });

  it('names the answers that did not land, by their question', () => {
    const w = wizard();
    const r = turnRequest(w);
    const got = applyTurn(
      w,
      {
        say: 'ok',
        answers: [
          { question: qid(r, 'ft'), value: 'skip' },
          { question: 'q999', value: 'skip' },
          { question: qid(r, 'gl'), value: 'no such value' },
        ],
      },
      r,
    );
    expect(got.applied).toHaveLength(1);
    expect(got.dropped).toEqual([{ id: 'q999' }, { tier: 'gl' }]);
  });

  it('is asked for: the sentence says what was decided and what was unsure', () => {
    expect(TURN_TASK).toContain('name what you were unsure of');
  });
});

describe('a turn about one layout', () => {
  it('asks only that layout’s open questions, named by its files', () => {
    const w = addFiles(startWizard({ fields: FIELDS }), [
      eaf(),
      eaf({ note: true, fileName: 'b.eaf' }),
    ]);
    const layouts = [...new Set(questionsOf(w).map((q) => q.layout))];
    expect(layouts).toHaveLength(2);
    const r = turnRequest(w, { layout: layouts[1] });
    expect(r.layout).toBe(layouts[1]);
    expect(r.files).toEqual(['b.eaf']);
    expect(r.data.questions.map((q) => q.tier)).toEqual(['note']);
    // Without one, the first layout's.
    expect(turnRequest(w).layout).toBe(layouts[0]);
  });
});

describe('a tier with several values per unit', () => {
  it('is sent so, a field as preselected', () => {
    const r = turnRequest(wizard({ several: true }));
    const sv = r.data.questions.find((q) => q.tier === 'sv');
    expect(sv.severalPerUnit).toBe(true);
    expect(sv.preselected).toEqual({ value: 'sentence field', name: 'sv' });
    expect(r.data.questions.find((q) => q.tier === 'ft').severalPerUnit).toBeUndefined();
    expect(TURN_TASK).toContain('`severalPerUnit`');
  });
});
