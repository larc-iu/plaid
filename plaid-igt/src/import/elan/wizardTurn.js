// One turn of the assistant that leads the ELAN import wizard. Two pure halves
// around one fill request (plaid-ui components/assistant/fill.js):
//
// turnRequest says what the assistant is given: the wizard's open questions,
// each with its choices, its tiers' example values and the choice preselected
// now, what is already settled, the conversation so far and the language of
// the interface, and the schema of its answer: `say`, one or two short
// sentences for the person, and `answers`, a list of {question, value, name}.
//
// applyTurn puts the answer on the wizard through the wizard's own `answer`,
// one by one in the order given, and drops each answer it refuses: a question
// the request did not ask, or one answered since, a value the question does
// not offer (a tier not among its choices, a field at another level), a
// second answer to one question. What was applied comes back as plain data.
//
// The questions and tiers are given as short ids (q1, t1, ...), mapped back
// through the request's own `ids`. Values are plain words, never a person's
// display text: 'sentence field', 'skip', 'none', 'merge'. Nothing here reads
// what the assistant says: `say` is shown as it came, cut to SAY_CHARS.
//
// Plain JavaScript with relative imports only, so a script in Node can build
// the same request the page does.

import { answer, goTo, QUESTION, questionsOf, SEPARATE, stepsOf } from './wizard.js';
import { NAMED_ROLES, nodeLabel, ROLES } from './schema.js';

/** The most characters of the assistant's sentence, as the schema says. */
export const SAY_CHARS = 240;
/** The most characters of a field name the assistant gives. */
export const NAME_CHARS = 60;
/** The most characters of a tier's example value the assistant sees. */
export const EXAMPLE_CHARS = 80;
/** The most entries of the conversation the assistant sees, the latest. */
export const CONVERSATION_ENTRIES = 16;
/** The most characters of what the person types, in the box and as sent. */
export const REPLY_CHARS = 500;

// The owner, 2026-12-17: "Assistant leads, also make sure to tell it in its
// prompt to STFU: turns should be as jargon-less and short as possible while
// still advancing the task." This text is the whole of what the assistant is
// told about the wizard, beside plaid-agent's fixed line about the tool.
// i18n-ignore: sent to the model, which answers in `language`.
export const TURN_TASK = `A person is importing ELAN files into a collection of interlinear text. They may not be a linguist and may not know ELAN's words. You lead them through the questions the import asks about the files' tiers (named rows of annotations). They see your \`say\`, your answers as a list, and one sentence of their files as your answers would import it, with buttons Yes and No and a box to reply.

The data:
- \`questions\`: what is still open, each with its \`choices\` and the choice \`preselected\` now.
  - sentences: which tier holds the sentences (the transcription).
  - words: which tier under the sentences divides them into words, or none (split at spaces).
  - morphemes: which tier under the words divides them into morphemes, or none.
  - tier: what one more tier becomes. sentence field, word field, morpheme field: one value per sentence, word or morpheme, such as a translation, a gloss, a part of speech or a note, with \`name\` the field's name (one of the names offered, or a short new one). skip: not imported, for a tier with nothing worth keeping, such as one language name for the whole file. sentences: a second speaker's sentences. orthography: the words in another spelling. times only: a tier that only adds times. morpheme type: marks such as prefix or suffix.
  - same: two tiers whose names read alike. merge (under the \`name\` given) if they are one tier spelled two ways, keep both if not.
- Each tier has \`examples\` of its contents and its \`annotations\` count. Decide from the contents and where the tier sits, not from its name alone.
- \`answered\`: what is settled. \`conversation\`: this exchange so far, oldest first.

Each turn:
- Answer in \`answers\` every open question you are sure of. Of the rest, answer one or two with your best guess and ask about them in \`say\`. Use only the question ids and values given.
- \`say\` is at most two short sentences, in the language whose code is \`language\`. Plain everyday words. Name a tier by its name and show what you mean with one of its example values in quotes. Your answers are already on the screen: do not list them again. When you are sure of everything you answer, ask only whether the sentence shown looks right.
- When the person wrote to you, answer that in \`say\` and give your answers again, changed as they asked.
- Never write the words tier type, linguistic type, stereotype, constraint, role, schema or node, and never an id such as q2 or t3. Never explain how the import or this tool works. Never greet, thank, apologise or sum up.`;

// What a tier can become, as the assistant reads and writes it.
const VALUE_OF_ROLE = {
  [ROLES.OFF]: 'skip',
  [ROLES.UTTERANCE]: 'sentences',
  [ROLES.SENTENCE_FIELD]: 'sentence field',
  [ROLES.WORD_FIELD]: 'word field',
  [ROLES.MORPH_FIELD]: 'morpheme field',
  [ROLES.ORTHOGRAPHY]: 'orthography',
  [ROLES.ALIGNMENT]: 'times only',
  [ROLES.MORPH_TYPE]: 'morpheme type',
};
const ROLE_OF_VALUE = Object.fromEntries(
  Object.entries(VALUE_OF_ROLE).map(([role, value]) => [value, role]),
);
const NONE = 'none';
const KEEP_BOTH = 'keep both';
const MERGE = 'merge';
const LEVEL = { Sentence: 'sentence', Word: 'word', Morpheme: 'morpheme' };

const cut = (text, n) => {
  const chars = [...text];
  return chars.length > n ? `${chars.slice(0, n).join('')}…` : text;
};

// The rows a question's answer is about (as the wizard's own `next` reads it).
const rowsOf = (q) =>
  q.kind === QUESTION.TIER
    ? [q.row]
    : q.kind === QUESTION.SAME
      ? []
      : q.candidates.map((c) => c.row);

/**
 * The questions no one has answered yet, in order: neither the question nor,
 * on the review, any of its tiers. The assistant is asked about these.
 */
export const openQuestions = (w) =>
  questionsOf(w).filter(
    (q) => !(q.id in w.answers) && !rowsOf(q).some((row) => `row:${row}` in w.answers),
  );

const rowsByKey = (w) => new Map((w.session.comparison?.nodes ?? []).map((n) => [n.key, n]));

// A question's value as the assistant writes it: {value, name}.
function wireValue(q, value, tierId) {
  if (q.kind === QUESTION.SAME) {
    return value === SEPARATE ? { value: KEEP_BOTH } : { value: MERGE, name: value };
  }
  if (q.kind === QUESTION.TIER) {
    return value.name != null
      ? { value: VALUE_OF_ROLE[value.role], name: value.name }
      : { value: VALUE_OF_ROLE[value.role] };
  }
  return { value: value == null ? NONE : tierId(value) };
}

// A question's value as the person's list names it: the tier it is about and
// what it becomes.
function described(w, q, value) {
  const byKey = rowsByKey(w);
  if (q.kind === QUESTION.SAME) {
    const v = wireValue(q, value, null);
    return { kind: q.kind, tier: q.names.join(', '), value: v.value, name: v.name ?? null };
  }
  if (q.kind === QUESTION.TIER) {
    const v = wireValue(q, value, null);
    return {
      kind: q.kind,
      tier: q.tier,
      value: v.value,
      name: v.name ?? null,
      level: q.level,
      // name-ok: within one project, the answer against the fields offered
      fresh: !!value.name && !q.candidates.some((c) => !c.new && c.name === value.name),
    };
  }
  const row = value == null ? null : byKey.get(value);
  return {
    kind: q.kind,
    tier: row ? nodeLabel(row) : null,
    value: row ? q.kind : NONE,
    name: null,
  };
}

/**
 * What the assistant is asked for one turn.
 *
 * @param w  the wizard
 * @param options.conversation  the turns so far, oldest first, as turnEntry
 *   and personEntry make them
 * @param options.language  the interface's language code ('en', 'fr')
 * @returns {{task, data, schema, ids}}  `ids.questions` maps a question's
 *   short id to its id, `ids.tiers` a tier's short id to its row key
 */
export function turnRequest(w, { conversation = [], language = 'en' } = {}) {
  const rows = w.session.comparison?.nodes ?? [];
  const byKey = rowsByKey(w);
  const tierIds = new Map();
  const tiers = new Map();
  rows.forEach((row, i) => {
    tierIds.set(row.key, `t${i + 1}`);
    tiers.set(`t${i + 1}`, row.key);
  });
  const tierId = (key) => tierIds.get(key);
  const nameOf = (key) => (byKey.has(key) ? nodeLabel(byKey.get(key)) : null);
  const examples = (values) => values.map((v) => cut(v, EXAMPLE_CHARS));
  const tierChoice = (c) => ({
    value: tierId(c.row),
    tier: c.tier,
    annotations: c.count,
    examples: examples(c.examples),
  });

  const open = openQuestions(w);
  const questions = new Map();
  const values = new Set();
  const asked = open.map((q, i) => {
    const id = `q${i + 1}`;
    questions.set(id, q.id);
    const files = q.groups > 1 ? { files: q.files } : {};
    let out;
    if (q.kind === QUESTION.SAME) {
      out = {
        id,
        ask: 'same',
        tiers: q.tiers.map((x) => ({
          tier: x.tier,
          annotations: x.count,
          examples: examples(x.examples),
        })),
        choices: [{ value: KEEP_BOTH }, ...q.names.map((name) => ({ value: MERGE, name }))],
      };
    } else if (q.kind === QUESTION.TIER) {
      const row = byKey.get(q.row);
      out = {
        id,
        ask: 'tier',
        ...files,
        tier: q.tier,
        under: row?.parentKey ? nameOf(row.parentKey) : null,
        level: LEVEL[q.level] ?? null,
        annotations: q.count,
        examples: examples(q.examples),
        choices: q.candidates.map((c) => ({
          value: VALUE_OF_ROLE[c.role],
          ...(c.name != null ? { name: c.name } : {}),
          ...(c.new ? { new: true } : {}),
        })),
      };
    } else {
      out = {
        id,
        ask: q.kind,
        ...files,
        ...(q.under ? { under: nameOf(q.under) } : {}),
        choices: [
          ...q.candidates.map(tierChoice),
          ...(q.kind === QUESTION.SENTENCES ? [] : [{ value: NONE }]),
        ],
      };
    }
    for (const c of out.choices) values.add(c.value);
    return { ...out, preselected: wireValue(q, q.preselected, tierId) };
  });

  const openIds = new Set(open.map((q) => q.id));
  const answered = questionsOf(w)
    .filter((q) => !openIds.has(q.id))
    .map((q) => {
      const { kind, tier, value, name } = described(w, q, q.value);
      return { ask: kind, tier, value, ...(name != null ? { name } : {}) };
    });

  const data = {
    language,
    questions: asked,
    answered,
    conversation: conversation.slice(-CONVERSATION_ENTRIES),
  };
  const schema = {
    type: 'object',
    properties: {
      say: { type: 'string', maxLength: SAY_CHARS },
      answers: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            question: { type: 'string', enum: [...questions.keys()] },
            value: { type: 'string', enum: [...values] },
            name: { type: 'string', maxLength: NAME_CHARS },
          },
          required: ['question', 'value'],
          additionalProperties: false,
        },
      },
    },
    required: ['say', 'answers'],
    additionalProperties: false,
  };
  return { task: TURN_TASK, data, schema, ids: { questions, tiers } };
}

// The wizard's value for one of the assistant's answers to `q`, or undefined
// when the answer names nothing `q` offers. `answer` checks it once more.
function wizardValue(q, given, tiers) {
  const name = typeof given.name === 'string' ? given.name.trim() : '';
  if (q.kind === QUESTION.SAME) {
    if (given.value === KEEP_BOTH) return SEPARATE;
    return given.value === MERGE && q.names.includes(name) ? name : undefined;
  }
  if (q.kind === QUESTION.TIER) {
    const role = ROLE_OF_VALUE[given.value];
    if (!role) return undefined;
    if (role === ROLES.OFF) return { role };
    const offered = q.candidates.filter((c) => c.role === role);
    if (!offered.length) return undefined;
    if (!NAMED_ROLES.has(role)) return { role };
    if ([...name].length > NAME_CHARS) return undefined;
    if (name) {
      const known = offered.some((c) => !c.new && c.name === name);
      return known ? { role, name } : { role, name, new: true };
    }
    // No name: the one the question offers, the new field's where it has one.
    const c = offered.find((x) => x.new) ?? offered[0];
    return c.new ? { role, name: c.name, new: true } : { role, name: c.name };
  }
  if (given.value === NONE) return q.kind === QUESTION.SENTENCES ? undefined : null;
  return tiers.get(given.value);
}

/**
 * The assistant's answer put on the wizard.
 *
 * @param w  the wizard the request was made from
 * @param reply  the assistant's answer, an object
 * @param request  turnRequest's result for `w`
 * @returns {{wizard, say, applied}|null}  `applied` lists each answer kept,
 *   in order, as `{question, kind, tier, value, name, level, fresh}`:
 *   `question` the wizard's question id, `tier` the tier's name (the two
 *   names of a look-alike pair, null for no words or morphemes), `value` the
 *   assistant's word for it ('sentences', 'word field', 'skip', 'none',
 *   'merge', ...), `name` a field's or merged name. The wizard is at the
 *   furthest of the questions answered, so its preview shows them all
 *   (wizardSession holds back what comes after the step). Null when the answer holds neither a sentence
 *   nor an answer that fits.
 */
export function applyTurn(w, reply, request) {
  if (!reply || typeof reply !== 'object') return null;
  const say = typeof reply.say === 'string' ? cut(reply.say.trim(), SAY_CHARS) : '';
  const open = new Set(openQuestions(w).map((q) => q.id));
  const done = new Set();
  const applied = [];
  let next = w;
  for (const given of Array.isArray(reply.answers) ? reply.answers : []) {
    if (!given || typeof given !== 'object' || typeof given.value !== 'string') continue;
    const id = request.ids.questions.get(given.question);
    if (!id || !open.has(id) || done.has(id)) continue;
    // The question as it stands now: an earlier answer may have changed it,
    // or taken it away.
    const q = questionsOf(next).find((x) => x.id === id);
    if (!q) continue;
    const value = wizardValue(q, given, request.ids.tiers);
    if (value === undefined) continue;
    try {
      next = answer(next, id, value, { stay: true });
    } catch {
      continue;
    }
    done.add(id);
    const now = questionsOf(next).find((x) => x.id === id) ?? q;
    applied.push({ question: id, ...described(next, now, value) });
  }
  if (!say && !applied.length) return null;
  return {
    wizard: goTo(
      next,
      furthest(
        next,
        applied.map((a) => a.question),
      ),
    ),
    say,
    applied,
  };
}

/**
 * Of some steps, the one that comes last in the wizard, so a preview at it
 * shows every answer before it. Null for none of its steps.
 */
export function furthest(w, ids) {
  const steps = stepsOf(w);
  let best = null;
  for (const id of ids) {
    if (steps.indexOf(id) > (best == null ? -1 : steps.indexOf(best))) best = id;
  }
  return best;
}

/** The conversation's entry for a turn of the assistant. */
export const turnEntry = ({ say, applied }) => ({
  by: 'assistant',
  say,
  answers: applied.map(({ tier, value, name }) => ({
    tier,
    value,
    ...(name != null ? { name } : {}),
  })),
});

/**
 * The conversation's entry for the person: `{yes: true}` kept the answers,
 * `{no: true}` turned them down, `{reply}` is what they wrote.
 */
export const personEntry = ({ yes = false, no = false, reply = null }) =>
  reply != null
    ? { by: 'person', wrote: cut(String(reply).trim(), REPLY_CHARS) }
    : { by: 'person', pressed: yes ? 'Yes' : no ? 'No' : null };
