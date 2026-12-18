// One turn of the assistant that leads the ELAN import wizard. Two pure halves
// around one fill request (plaid-ui components/assistant/fill.js):
//
// turnRequest says what the assistant is given: the wizard's open questions,
// each with its choices, its tiers' example values and the choice preselected
// now, what is already settled, the conversation so far and the language of
// the interface, and the schema of its answer: `say`, one or two short
// sentences for the person, `answers`, a list of {question, value, name}, and
// `noticed`, a list of {what, example}: things in the tiers' contents that
// look like they need cleaning after the import, which the finished import
// offers to take to the project's assistant (the wizard's never edits data).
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
// what the assistant says: `say` is shown whole, as it came.
//
// Plain JavaScript with relative imports only, so a script in Node can build
// the same request the page does.

import { answer, goTo, pageOf, QUESTION, questionsOf, SEPARATE, stepsOf } from './wizard.js';
import { NAMED_ROLES, nodeLabel, ROLES } from './schema.js';

/** The most characters of the assistant's sentence, as the schema says. */
export const SAY_CHARS = 240;
/** The most characters of a field name the assistant gives. */
export const NAME_CHARS = 60;
/** The most characters of a tier's example value the assistant sees. */
export const EXAMPLE_CHARS = 80;
/** The most tier names a choice lists as beneath it. */
const BENEATH_TIERS = 12;
/** The most entries of the conversation the assistant sees, the latest. */
export const CONVERSATION_ENTRIES = 16;
/** The most characters of what the person types, in the box and as sent. */
export const REPLY_CHARS = 500;
/** The most things noticed a turn gives, and the characters of each part. */
export const NOTICED_ITEMS = 4;
export const NOTICED_CHARS = 100;
export const NOTICED_EXAMPLE_CHARS = 40;
/** The most things noticed kept in all, over every layout. */
export const NOTICED_TOTAL = 8;
/** How many file names a question carries, beside the count of the rest. */
const FILE_NAMES = 3;
/**
 * The most characters of task, data and schema together. plaid-agent's fill
 * refuses a request over 100,000 (FILL_MAX_CHARS in core/fill.py): this
 * leaves room, and a request is cut to it (turnRequest), never refused.
 */
export const REQUEST_CHARS = 95_000;

// The owner, 2026-12-17: "Assistant leads, also make sure to tell it in its
// prompt to STFU: turns should be as jargon-less and short as possible while
// still advancing the task." This text is the whole of what the assistant is
// told about the wizard, beside plaid-agent's fixed line about the tool.
// i18n-ignore: sent to the model, which answers in `language`.
export const TURN_TASK = `A person is importing ELAN files into a collection of interlinear text. They may not be a linguist and may not know ELAN's words. You lead them through the questions the import asks about the files' tiers (named rows of annotations). Your answers are filled into the import's steps, where they check them and may change any. Your \`say\` goes in a chat beside the steps, where they may reply.

The data:
- \`questions\`: what is still open, each with its \`choices\` and the choice \`preselected\` now. A preselected choice is the tool's guess from the files' structure: keep it unless the examples plainly say otherwise. A tier of single sounds or letters is not morphemes (choose none). \`beneath\` names the tiers under a choice: a tier that holds only record numbers but has the words and glosses beneath it is still the sentences, and is never skipped.
  - sentences: which tier holds the sentences (the transcription).
  - words: which tier under the sentences divides them into words, or none (split at spaces).
  - morphemes: which tier under the words divides them into morphemes, or none.
  - tier: what one more tier becomes. sentence field, word field, morpheme field: one value per sentence, word or morpheme, such as a translation, a gloss, a part of speech or a note, with \`name\` the field's name: one of the project's \`fields\` at that level, one named in \`answered\`, or a short new one. skip: not imported, for a tier with nothing worth keeping, such as one language name for the whole file. sentences: a second speaker's sentences. orthography: the words in another spelling. times only: a tier that only adds times. morpheme type: values such as "stem", "prefix" or "proclitic", which give the dictionary's entries their types. gloss: the meaning of each piece of a word, like "house" or "PL", from which the import makes a dictionary: offered once under the morphemes, and only when a tier is clearly that. part of speech: the class of each piece of a word, like "n" or "v", which that dictionary's entries take: offered once under the morphemes, and only when a tier is clearly that.
  - same: two tiers whose names read alike. merge (under the \`name\` given) if they are one tier spelled two ways, keep both if not.
- \`files\`, only when the files' tiers are arranged in more than one way: a few names of the files the questions are about, and \`moreFiles\`, how many others. Each turn is about one arrangement: the others come on later turns.
- \`moreQuestions\`: true when more questions about these files come on a later turn.
- Each tier has \`examples\` of its contents and its \`annotations\` count. Decide from the contents and where the tier sits, not from its name alone. Tiers of one name under one tier are one tier, their count summed.
- \`severalPerUnit\`: the tier has more than one value under one annotation of the tier above it, so skip is preselected. As a field, its values there are joined with a space: choose that only when the examples show they belong together.
- \`answered\`: what is settled. \`conversation\`: this exchange so far, oldest first.

Each turn:
- Answer in \`answers\` every open question you are sure of. Of the rest, answer one or two with your best guess and ask about them in \`say\`. Use only the question ids and values given.
- \`say\` is at most two short sentences, in the language whose code is \`language\`. Plain everyday words. Say what you decided in a few words, and name what you were unsure of, so the person knows where to look. Name a tier by its name and show what you mean with one of its example values in quotes. The page lists every answer you gave: do not list them all again.
- When the person wrote to you, \`proposed\` holds the answers the steps show now, the person's own changes included, which stand: answer the person in \`say\` and give in \`answers\` only what changes.
- \`noticed\`: only when something in the examples truly looks like it will need cleaning after the import, such as pause marks standing as words ("<p:>"), markers wrapped around words ("<<pr>O>"), two languages mixed in one tier, or glosses that do not line up with their morphemes. Each is \`what\`, a few plain words in the language whose code is \`language\`, and \`example\`, one example value as it is written. Give what these examples show, or none: what earlier turns noticed is kept. You cannot change the data yourself: never offer to, and never mention this list in \`say\`.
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
const GLOSS = 'gloss';
const PART_OF_SPEECH = 'part of speech';
// The assistant's word for a gloss or part-of-speech choice, and back.
const flagValue = (c) => (c.gloss ? GLOSS : c.pos ? PART_OF_SPEECH : null);
const FLAG_OF_VALUE = { [GLOSS]: 'gloss', [PART_OF_SPEECH]: 'pos' };
const KEEP_BOTH = 'keep both';
const MERGE = 'merge';
const LEVEL = { Sentence: 'sentence', Word: 'word', Morpheme: 'morpheme' };
const FIELD_ROLES = new Set([ROLES.SENTENCE_FIELD, ROLES.WORD_FIELD, ROLES.MORPH_FIELD]);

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
    if (flagValue(value)) return { value: flagValue(value), name: value.name };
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
      fresh:
        !!value.name &&
        // name-ok: within one project, the answer against the fields offered
        !q.candidates.some((c) => !c.new && !flagValue(c) && c.name === value.name),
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
 * @param options.proposed  after a reply, the answers the turn before
 *   proposed (applyTurn's `proposed`), which stand unless changed
 * @returns {{task, data, schema, ids, files, layout, proposed}}
 *   `ids.questions` maps a question's short id to its id, `ids.tiers` a
 *   tier's short id to its row key. `files` are the files of the layout
 *   asked about when the files have more than one layout, else null.
 *   `layout` is that layout's short name (the wizard's), null for a turn
 *   about look-alike pairs only. `proposed` are those of the given answers
 *   whose question is still open, sent or cut for size.
 *
 * One layout a turn: the look-alike pairs still open, and the open
 * questions of `options.layout` (a layout's short name), else of the first
 * layout that has any. The next layout comes on a later turn.
 */
export function turnRequest(
  w,
  { conversation = [], language = 'en', proposed = [], layout: target = null } = {},
) {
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
  // The tiers under a tier, by name, a few of them: a tier of record numbers
  // with the words and glosses under it is still the sentences, and the
  // assistant cannot know that from the tier's own values.
  const beneath = (key) => {
    const names = [];
    const walk = (k) =>
      rows.forEach((r) => {
        if (r.parentKey !== k) return;
        names.push(nodeLabel(r));
        walk(r.key);
      });
    walk(key);
    return names.slice(0, BENEATH_TIERS);
  };
  const tierChoice = (c) => {
    const under = beneath(c.row);
    return {
      value: tierId(c.row),
      tier: c.tier,
      annotations: c.count,
      examples: examples(c.examples),
      ...(under.length ? { beneath: under } : {}),
    };
  };

  const all = openQuestions(w);
  const layout =
    all.find((q) => q.group != null && (target == null || q.layout === target)) ?? null;
  const open = all.filter((q) => q.group == null || q.group === layout?.group);
  const asked = open.map((q, i) => {
    const id = `q${i + 1}`;
    const files =
      q.groups > 1
        ? {
            files: q.files.slice(0, FILE_NAMES),
            ...(q.files.length > FILE_NAMES ? { moreFiles: q.files.length - FILE_NAMES } : {}),
          }
        : {};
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
        ...(q.several ? { severalPerUnit: true } : {}),
        // A field the project has, or one an earlier step named, is in
        // \`fields\` or \`answered\`, once: only the tier's own new field here.
        choices: q.candidates
          .filter((c) => c.new || flagValue(c) || !FIELD_ROLES.has(c.role))
          .map((c) => ({
            value: flagValue(c) ?? VALUE_OF_ROLE[c.role],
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
    return { ...out, preselected: wireValue(q, q.preselected, tierId) };
  });

  const openIds = new Set(open.map((q) => q.id));
  const answered = questionsOf(w)
    .filter((q) => !openIds.has(q.id))
    .map((q) => {
      const { kind, tier, value, name } = described(w, q, q.value);
      return { ask: kind, tier, value, ...(name != null ? { name } : {}) };
    });

  const fields = Object.fromEntries(
    Object.entries(LEVEL).map(([scope, level]) => [level, [...(w.options.fields?.[scope] ?? [])]]),
  );

  // The first `n` open questions and the conversation given.
  const make = (n, entries) => {
    const sent = asked.slice(0, n);
    const values = new Set(sent.flatMap((x) => x.choices.map((c) => c.value)));
    const shortId = new Map(sent.map((x, i) => [open[i].id, x.id]));
    const kept = proposed.filter((p) => shortId.has(p.question));
    const data = {
      language,
      fields,
      questions: sent,
      moreQuestions: n < open.length,
      answered,
      ...(kept.length
        ? {
            proposed: kept.map((p) => ({
              question: shortId.get(p.question),
              ...wireValue(
                open.find((q) => q.id === p.question),
                p.answer,
                tierId,
              ),
            })),
          }
        : {}),
      conversation: entries,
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
              question: { type: 'string', enum: sent.map((x) => x.id) },
              value: { type: 'string', enum: [...values] },
              name: { type: 'string', maxLength: NAME_CHARS },
            },
            required: ['question', 'value'],
            additionalProperties: false,
          },
        },
        noticed: {
          type: 'array',
          maxItems: NOTICED_ITEMS,
          items: {
            type: 'object',
            properties: {
              what: { type: 'string', maxLength: NOTICED_CHARS },
              example: { type: 'string', maxLength: NOTICED_EXAMPLE_CHARS },
            },
            required: ['what', 'example'],
            additionalProperties: false,
          },
        },
      },
      required: ['say', 'answers', 'noticed'],
      additionalProperties: false,
    };
    const questions = new Map(sent.map((x, i) => [x.id, open[i].id]));
    return {
      task: TURN_TASK,
      data,
      schema,
      ids: { questions, tiers },
      files: layout && layout.groups > 1 ? layout.files : null,
      layout: layout?.layout ?? null,
      // Every proposal still open, those of questions cut for size too: they
      // stand until a later turn asks them.
      proposed: proposed.filter((p) => all.some((q) => q.id === p.question)),
    };
  };
  // Over the limit, the conversation goes first down to its last exchange,
  // then the later questions (asked on a later turn), then the rest of the
  // conversation.
  let n = asked.length;
  let entries = conversation.slice(-CONVERSATION_ENTRIES);
  let request = make(n, entries);
  const over = () => requestChars(request) > REQUEST_CHARS;
  while (over() && entries.length > 2) request = make(n, (entries = entries.slice(1)));
  while (over() && n > 1) request = make((n -= 1), entries);
  while (over() && entries.length) request = make(n, (entries = entries.slice(1)));
  return request;
}

/** The characters of a request as plaid-agent counts them. */
export const requestChars = ({ task, data, schema }) =>
  task.length + JSON.stringify(data).length + JSON.stringify(schema).length;

// The wizard's value for one of the assistant's answers to `q`, or undefined
// when the answer names nothing `q` offers. `answer` checks it once more.
function wizardValue(q, given, tiers) {
  const name = typeof given.name === 'string' ? given.name.trim() : '';
  if (q.kind === QUESTION.SAME) {
    if (given.value === KEEP_BOTH) return SEPARATE;
    return given.value === MERGE && q.names.includes(name) ? name : undefined;
  }
  if (q.kind === QUESTION.TIER) {
    // The gloss or the part of speech: the field the choice names, whatever
    // name the answer gives.
    const flag = FLAG_OF_VALUE[given.value];
    if (flag) {
      const c = q.candidates.find((x) => x[flag]);
      return c ? { role: c.role, name: c.name, [flag]: true } : undefined;
    }
    const role = ROLE_OF_VALUE[given.value];
    if (!role) return undefined;
    if (role === ROLES.OFF) return { role };
    const offered = q.candidates.filter((c) => c.role === role && !flagValue(c));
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
 * @returns {{wizard, say, applied, proposed, files, layout, noticed, set, mine, dropped}|null}
 *   `applied` lists each answer kept,
 *   in order, as `{question, kind, tier, value, name, level, fresh}`:
 *   `question` the wizard's question id, `tier` the tier's name (the two
 *   names of a look-alike pair, null for no words or morphemes), `value` the
 *   assistant's word for it ('sentences', 'word field', 'skip', 'none',
 *   'merge', ...), `name` a field's or merged name. The wizard is at the
 *   furthest of the questions answered, so its preview shows them all
 *   (wizardSession holds back what comes after the step). Null when the answer holds neither a sentence
 *   nor an answer that fits.
 *   `proposed` is the same answers as the wizard takes them, `{question,
 *   answer}`, which a reply's request carries (turnRequest), and `files` and
 *   `layout` the request's. `noticed` is the assistant's list of things to
 *   clean up (noticedOf). `set` is the part of `applied` this turn's own
 *   answers made (a reply's standing answers aside), `mine` the same as
 *   `{question, answer}`, and `dropped` its answers that did not land, each
 *   `{tier}`, `{kind}` (a step's) or `{id}` (no question asked).
 */
export function applyTurn(w, reply, request) {
  if (!reply || typeof reply !== 'object') return null;
  // Kept whole: every word the model wrote is shown.
  const say = typeof reply.say === 'string' ? reply.say.trim() : '';
  const open = new Set(openQuestions(w).map((q) => q.id));
  // The order the questions are asked in, which is the order they decide in.
  const order = questionsOf(w).map((q) => q.id);
  // In the wizard's order, so an earlier question always decides first, and
  // an answer to a question it takes away is dropped. The sort is stable: of
  // two answers to one question the first given is kept.
  const given = (Array.isArray(reply.answers) ? reply.answers : [])
    .filter((a) => a && typeof a === 'object' && typeof a.value === 'string')
    .map((a) => ({ a, id: request.ids.questions.get(a.question) }))
    .filter(({ id }) => id && open.has(id));
  // After a reply, what the turn before proposed stands where the
  // assistant gave nothing new.
  const changed = new Set(given.map((x) => x.id));
  const carried = (request.proposed ?? [])
    .filter((p) => open.has(p.question) && !changed.has(p.question))
    .map((p) => ({ id: p.question, value: p.answer }));
  const ordered = [...given, ...carried].sort((x, y) => order.indexOf(x.id) - order.indexOf(y.id));
  const done = new Set();
  let applied = [];
  let next = w;
  for (const { a, id, value: kept } of ordered) {
    if (done.has(id)) continue;
    // The question as it stands now: an earlier answer may have changed it,
    // or taken it away.
    const q = questionsOf(next).find((x) => x.id === id);
    if (!q) continue;
    const value = a ? wizardValue(q, a, request.ids.tiers) : kept;
    if (value === undefined) continue;
    try {
      next = answer(next, id, value, { stay: true });
    } catch {
      continue;
    }
    done.add(id);
    const now = questionsOf(next).find((x) => x.id === id) ?? q;
    applied.push({ question: id, answer: value, ...described(next, now, value) });
  }
  // Only what is in effect once all are applied: an answer whose question is
  // gone, or stands at another value, is neither listed nor kept.
  const now = new Map(questionsOf(next).map((q) => [q.id, q]));
  const inEffect = (x) =>
    now.has(x.question) && JSON.stringify(now.get(x.question).value) === JSON.stringify(x.answer);
  const undone = applied.filter((x) => !inEffect(x)).map((x) => x.question);
  if (undone.length) {
    const answers = { ...next.answers };
    for (const id of undone) delete answers[id];
    next = { ...next, answers };
  }
  const proposed = applied
    .filter(inEffect)
    .map((x) => ({ question: x.question, answer: x.answer }));
  applied = applied.filter(inEffect).map(({ answer: _, ...x }) => x);
  // The assistant's answers that did not land: not a question asked, not a
  // choice offered, or undone by a later one.
  // What this turn's own answers set, the standing ones of a reply aside.
  const set = applied.filter((x) => changed.has(x.question));
  // The answers that did not land, each by its question: the tier, the
  // step, or, for no question asked, the id it gave.
  const landed = new Set(set.map((x) => x.question));
  const sentOf = new Map((request.data?.questions ?? []).map((x) => [x.id, x]));
  const dropped = (Array.isArray(reply.answers) ? reply.answers : [])
    .filter((a) => !landed.has(request.ids.questions.get(a?.question)))
    .map((a) => {
      const x = sentOf.get(a?.question);
      if (!x) return { id: String(a?.question ?? '') };
      return x.ask === 'tier' ? { tier: x.tier } : { kind: x.ask };
    });
  if (!say && !applied.length) return null;
  const at =
    furthest(
      next,
      applied.map((x) => x.question),
    ) ?? openQuestions(next)[0]?.id;
  return {
    wizard: at ? goTo(next, at) : next,
    say,
    applied,
    proposed,
    files: request.files ?? null,
    layout: request.layout ?? null,
    noticed: noticedOf(reply.noticed),
    set,
    mine: proposed.filter((p) => changed.has(p.question)),
    dropped,
  };
}

// The parts of a turn's account, in order, by what an applied answer is.
const ACCOUNT = ['same', 'sentences', 'words', 'morphemes', 'gloss', 'pos', 'fields', 'skip'];
// The most tier names a part lists before "and n more".
const ACCOUNT_NAMES = 3;

/**
 * What a turn set, from the answers that were applied (applyTurn's
 * `applied`), never from the assistant's words: `{parts, dropped}`, `dropped`
 * as applyTurn gives it, each part
 * `{part, question, names, more}`, `part` one of ACCOUNT, `question` the
 * first of its answers (the step to go to), `names` the tiers (none for no
 * words or morphemes), `more` how many past ACCOUNT_NAMES.
 */
export function turnAccount(applied, dropped = []) {
  const byPart = new Map();
  for (const a of applied ?? []) {
    const part =
      a.kind === QUESTION.SAME
        ? 'same'
        : a.kind !== QUESTION.TIER
          ? a.kind
          : a.value === GLOSS
            ? 'gloss'
            : a.value === PART_OF_SPEECH
              ? 'pos'
              : a.value === VALUE_OF_ROLE[ROLES.OFF]
                ? 'skip'
                : 'fields';
    if (!byPart.has(part)) byPart.set(part, { part, question: a.question, all: [] });
    const name = a.kind === QUESTION.SAME ? (a.value === MERGE ? a.name : null) : a.tier;
    if (name != null) byPart.get(part).all.push(name);
  }
  const parts = ACCOUNT.filter((p) => byPart.has(p)).map((p) => {
    const { all, ...x } = byPart.get(p);
    return {
      ...x,
      names: all.slice(0, ACCOUNT_NAMES),
      more: Math.max(0, all.length - ACCOUNT_NAMES),
    };
  });
  return { parts, dropped };
}

// Control characters and the characters that turn the writing direction.
const UNSEEN = /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
/** A text as one line: no control or direction characters, spaces as one. */
const oneLine = (text) => text.replace(UNSEEN, ' ').replace(/\s+/gu, ' ').trim();

/**
 * The things an answer noticed, as plain `{what, example}`: at most
 * NOTICED_ITEMS, each part one line (oneLine) cut to its length, one without
 * words or without an example dropped, and each once.
 */
function noticedOf(given) {
  const out = [];
  for (const x of Array.isArray(given) ? given : []) {
    if (!x || typeof x.what !== 'string' || typeof x.example !== 'string') continue;
    const what = cut(oneLine(x.what), NOTICED_CHARS);
    const example = cut(oneLine(x.example), NOTICED_EXAMPLE_CHARS);
    if (!what || !example) continue;
    if (out.some((y) => y.what === what && y.example === example)) continue;
    out.push({ what, example });
    if (out.length === NOTICED_ITEMS) break;
  }
  return out;
}

// `list` with each of `more` it does not have, up to `max` in all.
const joined = (list, more, max) => {
  const out = [...list];
  for (const x of more) {
    if (out.length >= max) break;
    if (!out.some((y) => y.what === x.what && y.example === x.example)) out.push(x);
  }
  return out;
};

/**
 * What was noticed, by layout, with a turn's list added to what the turns
 * before noticed about its layout, each thing once, the first NOTICED_ITEMS
 * kept (`turn` is applyTurn's result). Only None clears it, or the layout's
 * files leaving the batch (noticedNow).
 */
export const keepNoticed = (byLayout, turn) => {
  const layout = turn.layout ?? '';
  return {
    ...byLayout,
    [layout]: joined(byLayout[layout] ?? [], turn.noticed ?? [], NOTICED_ITEMS),
  };
};

/**
 * Everything noticed about the files the wizard has now, in the order of
 * their layouts, each thing once, the first NOTICED_TOTAL. A layout whose
 * files are gone is left out, and a turn about the look-alike pairs alone
 * once the batch has no such pair.
 */
export function noticedNow(byLayout, w) {
  const questions = questionsOf(w);
  const layouts = [...new Set(questions.filter((q) => q.layout).map((q) => q.layout))];
  const pairs = questions.some((q) => q.kind === QUESTION.SAME) ? [''] : [];
  let out = [];
  for (const layout of [...pairs, ...layouts]) {
    out = joined(out, byLayout[layout] ?? [], NOTICED_TOTAL);
  }
  return out;
}

/**
 * Of some steps, the one that comes last in the wizard, so a preview at it
 * shows every answer before it. Null for none of its steps.
 */
function furthest(w, ids) {
  let best = null;
  for (const id of ids) {
    if (stepIndex(w, id) > (best == null ? -1 : stepIndex(w, best))) best = id;
  }
  return best;
}

// Where a step, or the page a question is on, comes among the steps; -1
// for none.
function stepIndex(w, id) {
  const steps = stepsOf(w);
  const at = steps.indexOf(id);
  return at >= 0 ? at : steps.indexOf(pageOf(w, id)?.id);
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

/** The conversation's entry for the person: `{reply}` is what they wrote. */
export const personEntry = ({ reply }) => ({
  by: 'person',
  wrote: cut(String(reply).trim(), REPLY_CHARS),
});
