// One turn of the assistant beside the ELAN import's table (table.js). Two
// pure halves around one fill request (plaid-ui components/assistant/fill.js):
//
// turnRequest says what the assistant is given about one set of files with
// the same tiers: each tier with where it sits, its examples, its annotation
// count, the settings its place offers and the one it has now, the project's
// fields, the conversation so far and the language of the interface, and the
// schema of its answer: `say`, one short sentence for the person, `set`, a
// list of {tier, becomes, name}, and `noticed`, a list of {what, example}:
// things in the contents that look like they need cleaning after the import,
// which the finished import offers to take to the project's assistant (this
// one never edits data).
//
// applyTurn puts the answer on the table through the table's own `setRow`,
// rows above first, and drops each setting it refuses: a tier not asked
// about, one a person set, a setting the tier's place does not offer.
// What was set comes back as plain data, for the page to say.
//
// Tiers are given as short ids (t1, t2, ...), mapped back through the
// request's own `ids`. Settings are plain words: 'glosses', 'leave out'.
// Nothing here reads what the assistant says. `say` is shown as it came, cut
// at a word to SAY_CHARS where the model wrote more, with an ellipsis (sayOf).

import {
  BECOMES,
  BY,
  examplesOf,
  groupsOf,
  NAMED,
  rowOf,
  rowsOf,
  setRow,
  setTextFrom,
  tableSession,
} from './table.js';
import { sessionProblems, TEXT_FROM } from './session.js';
import { formatMessage } from '../../../messages.js';

/** The most characters of the assistant's sentence, as the schema says. */
export const SAY_CHARS = 140;

/**
 * The assistant's sentence as the page shows it: trimmed, and where longer
 * than SAY_CHARS cut at the last space within them, an ellipsis after it
 * saying so. A first word longer than that is cut at SAY_CHARS.
 */
export function sayOf(text) {
  const chars = [...(typeof text === 'string' ? text.trim() : '')];
  if (chars.length <= SAY_CHARS) return chars.join('');
  const head = chars.slice(0, SAY_CHARS + 1).join('');
  const space = head.search(/\s\S*$/u);
  const cut = space > 0 ? head.slice(0, space) : chars.slice(0, SAY_CHARS).join('');
  return `${cut.trimEnd()}…`;
}
/** The most characters of a field name the assistant gives. */
export const NAME_CHARS = 60;
/** The most characters of a tier's example value the assistant sees. */
export const EXAMPLE_CHARS = 80;
/** The most entries of the conversation the assistant sees, the latest. */
export const CONVERSATION_ENTRIES = 16;
/** The most characters of what the person types, in the box and as sent. */
export const REPLY_CHARS = 500;
/** The most things noticed a turn gives, and the characters of each part. */
export const NOTICED_ITEMS = 4;
export const NOTICED_CHARS = 100;
export const NOTICED_EXAMPLE_CHARS = 40;
/** The most things noticed kept in all, over every set of files. */
export const NOTICED_TOTAL = 8;
/** How many file names a request carries, beside the count of the rest. */
const FILE_NAMES = 3;
/**
 * The most characters of task, data and schema together. plaid-agent's fill
 * refuses a request over 100,000 (FILL_MAX_CHARS in core/fill.py): this
 * leaves room, and a request is cut to it (turnRequest), never refused.
 */
export const REQUEST_CHARS = 95_000;

// The owner, 2026-12-17: "make sure to tell it in its prompt to STFU: turns
// should be as jargon-less and short as possible while still advancing the
// task." This text is the whole of what the assistant is told about the
// table, beside plaid-agent's fixed line about the tool.
// i18n-ignore: sent to the model, which answers in `language`.
export const TURN_TASK = `A person is importing ELAN files into a collection of interlinear text. They may not be a linguist and may not know ELAN's words. Beside you is a table with one row for each tier (a named row of annotations) of their files, and what each tier becomes in the import. The tool set only what the files' structure states for certain. Every tier whose \`becomes\` is "not chosen" is yours to set: the import waits until each one is set, and anything you leave is left for the person. Set those, and change another tier only where its contents plainly say otherwise. They see your settings in the table, where they may change any. Your \`say\` goes in a chat beside the table, where they may reply.

Decide from the contents and where each tier sits, not from its name alone:
- sentences: the transcription, one annotation a sentence. Where each speaker has a tier of their own, each of those. Where its examples are only ids or numbers ("1", "2", "ref_003") and a tier under it divides it into words, also give it \`textFromWords\` true: the sentence text is then made from its words.
- words: divides the sentences into words. morphemes: divides the words into pieces of words.
- glosses: the meaning of each piece of a word, like "house" or "PL", from which the import makes a dictionary. Only when a tier is clearly that.
- once per entry: a property of the dictionary entry rather than of each use, such as a part of speech ("n", "v", "pron"), with \`name\` the entry field it fills: one of \`entryFields\` (\`pos\` is the part of speech), or a short new one.
- on every morpheme, on every word, on every sentence: a value on each one, such as a translation, a part of speech of each word, or a note, with \`name\` the field's name: one of the project's \`fields\` at that level, or a short new one.
- spelling: another spelling of the same word, such as the word in another script.
- morpheme type: only values such as prefix, suffix, root, stem, proclitic, enclitic. Never a part of speech.
- on the document: one value for the whole file, such as the text's title.
- leave out: what is not language data, such as ids and numbers, pause or timing marks, or single sounds.

The data:
- \`tiers\`: each tier of these files, with \`under\` (the tier above it), \`annotations\` (how many), \`examples\` of its contents, \`choices\` (what it may become where it sits, once the tiers above it are set) and \`becomes\` (what it becomes now). A choice also needs the tiers above it set to fit: words under sentences, morphemes under words, glosses under morphemes. A tier of a TextGrid has no tier above it: \`inside\` lists the tiers whose intervals hold its every interval, and \`sameTimes\` those on its very times. Such a tier can be the words once a tier it is inside is the sentences, the morphemes once one is the words, a value on each word or morpheme once a tier on its times is the words or morphemes. Set the sentences and these in one answer.
  - \`fixed\`: the person set this tier. It stays as they set it, on a reply too: a setting for it is not applied.
  - \`severalPerUnit\`: more than one value under one annotation of the tier above. As a value on each unit, they are joined with a space.
  - \`speakers\`: how many speakers have this tier, all set alike.
- \`replied\`: true when this turn answers the person's reply.
- \`files\`: a few names of these files, and \`moreFiles\`, how many others. Other files with other tiers come on other turns.
- \`conversation\`: this exchange so far, oldest first. An entry of yours has \`set\`, what your answer changed, and \`notSet\`, the tiers it named that could not be set.

Each turn:
- \`set\` has a key for each tier whose setting should change, its id (\`t3\`), with \`becomes\`, a value from its \`choices\`, every "not chosen" tier among them.
- \`again\`, when given: your last answer left these tiers unset, or gave them a setting their place does not take now or the import refuses (\`refused\`: what you gave, \`why\` when the import refuses it, and \`choicesNow\`). Set exactly those, each with a value from its \`choicesNow\`, so that the reason no longer holds.
- \`say\` is ONE short sentence of at most 20 words and 140 characters, in plain everyday words, in the language whose code is \`language\`. No dashes and no semicolons. Name a tier by its name, quoting at most one short example value of a word or two. Never advise on cleaning anything after the import. The page lists every setting your \`set\` makes, and any it could not make: never list them again, and never say you changed a tier your \`set\` does not change. When the person wrote to you, answer them in \`say\`.
- \`asks\`: true when \`say\` asks the person a question, else false. The page shows \`say\` only where your \`set\` changes a tier or \`asks\` is true.
- \`noticed\`: only when something in the examples truly looks like it will need cleaning after the import, such as pause marks standing as words ("<p:>"), markers wrapped around words ("<<pr>O>"), two languages mixed in one tier, or glosses that do not line up with their morphemes. Each is \`what\`, a few plain words in the language whose code is \`language\`, and \`example\`, one example value as it is written. Give what these examples show, or none. You cannot change the data yourself: never offer to, and never mention this list in \`say\`.
- Never write the words tier type, linguistic type, stereotype, constraint, role, schema, layout, structure, pattern or node, and never an id such as t3. Never explain how the import or this tool works. Never greet, thank, apologise or sum up.`;

// What a setting is, as the assistant reads and writes it.
const VALUE_OF = {
  [BECOMES.SENTENCES]: 'sentences',
  [BECOMES.WORDS]: 'words',
  [BECOMES.MORPHEMES]: 'morphemes',
  [BECOMES.GLOSSES]: 'glosses',
  [BECOMES.ENTRY]: 'once per entry',
  [BECOMES.ON_MORPHEME]: 'on every morpheme',
  [BECOMES.ON_WORD]: 'on every word',
  [BECOMES.ON_SENTENCE]: 'on every sentence',
  [BECOMES.SPELLING]: 'spelling',
  [BECOMES.MORPH_TYPE]: 'morpheme type',
  [BECOMES.ON_DOCUMENT]: 'on the document',
  [BECOMES.OUT]: 'leave out',
};
const BECOMES_OF = Object.fromEntries(Object.entries(VALUE_OF).map(([b, v]) => [v, b]));
// A row not chosen yet, as the assistant reads it. Never a setting.
const NOT_CHOSEN = 'not chosen';

const LEVEL = { Sentence: 'sentence', Word: 'word', Morpheme: 'morpheme' };

const B = BECOMES;
const SUBDIVISIONS = new Set(['Symbolic_Subdivision', 'Time_Subdivision']);
/**
 * What a row may become once the rows above it are set, by what ELAN states
 * of it alone (table.js placeOf, over every setting of the rows above): the
 * assistant sets a row and those under it in one answer. With its choices
 * now, so nothing it may be now is missing.
 */
export function possibleChoices(r) {
  const row = r.row;
  const out = new Set(r.choices);
  if (!row.annotationCount || row.orphan) return [...out];
  if (!row.parentKey) {
    [B.SENTENCES, B.ON_SENTENCE, B.OUT].forEach((c) => out.add(c));
    // A TextGrid tier inside another's times may be what lies in it or a
    // value on it, once that one is set (table.js inTimes).
    if (r.times?.inside.length) {
      [
        B.WORDS,
        B.MORPHEMES,
        B.ON_WORD,
        B.ON_MORPHEME,
        B.GLOSSES,
        B.ENTRY,
        B.SPELLING,
        B.MORPH_TYPE,
      ].forEach((c) => out.add(c));
    }
  } else {
    [B.ON_SENTENCE, B.ON_WORD, B.ON_MORPHEME, B.GLOSSES, B.ENTRY, B.SPELLING, B.MORPH_TYPE].forEach(
      (c) => out.add(c),
    );
    if (row.stereotype && row.stereotype !== 'Symbolic_Association') {
      [B.WORDS, B.MORPHEMES].forEach((c) => out.add(c));
    }
    if (row.alignable && row.stereotype) out.add(B.SENTENCES);
    if (SUBDIVISIONS.has(row.stereotype) && !row.alignable) out.delete(B.SENTENCES);
    out.add(B.OUT);
  }
  return Object.values(B).filter((c) => out.has(c));
}

const cut = (text, n) => {
  const chars = [...text];
  return chars.length > n ? `${chars.slice(0, n).join('')}…` : text;
};

/**
 * What the assistant is asked for one turn about the files of group `group`
 * (an index into groupsOf).
 *
 * @param t  the table
 * @param options.group  which set of files with the same tiers
 * @param options.conversation  the turns so far, oldest first, as turnEntry
 *   and personEntry make them
 * @param options.language  the interface's language code ('en', 'fr')
 * @param options.replied  whether the turn answers the person's reply, which
 *   may change a row they set (applyTurn), where a first read leaves it
 * @returns {{task, data, schema, ids, files, group}}  `ids` maps a tier's
 *   short id to its row key, and so the name of a tier no other shown shares.
 *   `files` are the group's files.
 */
export function turnRequest(
  t,
  { group = 0, conversation = [], language = 'en', replied = false, again = null } = {},
) {
  const groups = groupsOf(t);
  const g = groups[group] ?? { id: null, files: [], rows: [], speakers: {} };
  const mine = new Set(g.rows);
  const rows = rowsOf(t).filter((r) => mine.has(r.key));
  const ids = new Map();
  const idOf = new Map();
  rows.forEach((r, i) => {
    ids.set(`t${i + 1}`, r.key);
    idOf.set(r.key, `t${i + 1}`);
  });
  const labelOf = new Map(rows.map((r) => [r.key, r.label]));
  // A model now and then answers with a tier's name where its id is asked.
  // A name only one tier shown has is taken as that tier.
  const counts = new Map();
  for (const r of rows) counts.set(r.label, (counts.get(r.label) ?? 0) + 1);
  for (const r of rows) if (counts.get(r.label) === 1 && !ids.has(r.label)) ids.set(r.label, r.key);
  // A structure's turn reads its own files alone: their examples, and their
  // annotations counted.
  const own = new Set(g.files);
  const ownCount = (r) => {
    let sum = 0;
    for (const file of t.session.files ?? []) {
      if (groups.length > 1 && !own.has(file.fileName)) continue;
      for (const tier of file.tiers) {
        if ((r.row.refs ?? []).includes(`${file.fileName}\u0000${tier.id}`)) {
          sum += tier.annotations.length;
        }
      }
    }
    return sum;
  };
  const tiers = (n) =>
    rows.map((r) => ({
      id: idOf.get(r.key),
      tier: r.label,
      under: r.parentKey ? (labelOf.get(r.parentKey) ?? null) : null,
      annotations: ownCount(r),
      examples: examplesOf(t, r.key, n, groups.length > 1 ? g.files : null).map((v) =>
        cut(v, EXAMPLE_CHARS),
      ),
      choices: possibleChoices(r).map((c) => VALUE_OF[c]),
      becomes: r.becomes == null ? NOT_CHOSEN : VALUE_OF[r.becomes],
      ...(r.becomes === B.SENTENCES && t.textFrom?.[r.key] === TEXT_FROM.WORDS
        ? { textFromWords: true }
        : {}),
      ...(r.name != null ? { name: r.name } : {}),
      ...(r.by === BY.PERSON ? { fixed: true } : {}),
      ...(r.row.manyPerParent ? { severalPerUnit: true } : {}),
      ...((g.speakers[r.key] ?? 1) > 1 ? { speakers: g.speakers[r.key] } : {}),
      // A TextGrid states times, not a tree: the tiers whose intervals hold
      // its every interval, and those on its very times.
      ...(r.times?.inside.length
        ? { inside: r.times.inside.map((k) => idOf.get(k)).filter(Boolean) }
        : {}),
      ...(r.times?.same.length
        ? { sameTimes: r.times.same.map((k) => idOf.get(k)).filter(Boolean) }
        : {}),
    }));
  const fields = Object.fromEntries(
    Object.entries(LEVEL).map(([scope, level]) => [level, [...(t.options.fields?.[scope] ?? [])]]),
  );
  const files =
    groups.length > 1
      ? {
          files: g.files.slice(0, FILE_NAMES),
          ...(g.files.length > FILE_NAMES ? { moreFiles: g.files.length - FILE_NAMES } : {}),
        }
      : {};
  // The tiers the answer may set: all of them, or on a second request those
  // left (`again.keys`).
  const againKeys = again ? new Set(again.keys) : null;
  const asked = againKeys ? rows.filter((r) => againKeys.has(r.key)) : rows;
  const schema = {
    type: 'object',
    properties: {
      say: { type: 'string', maxLength: SAY_CHARS },
      asks: { type: 'boolean' },
      // One key for each tier, its own choices in its enum: the service's
      // schema check (plaid-agent core/fill.py schema_errors) refuses any
      // other and asks once more. A second request for the tiers left
      // (`again`) offers each only what its place takes now.
      set: {
        type: 'object',
        properties: Object.fromEntries(
          asked.map((r) => [
            idOf.get(r.key),
            {
              type: 'object',
              properties: {
                becomes: {
                  type: 'string',
                  enum: (again ? r.choices : possibleChoices(r)).map((c) => VALUE_OF[c]),
                },
                name: { type: 'string', maxLength: NAME_CHARS },
                ...(possibleChoices(r).includes(B.SENTENCES)
                  ? { textFromWords: { type: 'boolean' } }
                  : {}),
              },
              required: ['becomes'],
              additionalProperties: false,
            },
          ]),
        ),
        additionalProperties: false,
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
    required: ['say', 'asks', 'set', 'noticed'],
    additionalProperties: false,
  };
  const make = (n, entries) => ({
    task: TURN_TASK,
    data: {
      language,
      replied,
      ...files,
      fields,
      entryFields: [...(t.options.entryFields ?? [])],
      tiers: tiers(n),
      conversation: entries,
      ...(again
        ? {
            again: {
              tiers: asked.map((r) => idOf.get(r.key)),
              refused: (again.refused ?? []).flatMap(({ key, gave, why }) => {
                const r = asked.find((x) => x.key === key);
                return r
                  ? [
                      {
                        tier: idOf.get(key),
                        gave,
                        ...(why ? { why } : {}),
                        choicesNow: r.choices.map((c) => VALUE_OF[c]),
                      },
                    ]
                  : [];
              }),
            },
          }
        : {}),
    },
    schema,
    ids,
    files: g.files,
    group: g.id,
    replied,
    again: !!again,
  });
  // Over the limit, the conversation goes first down to its last exchange,
  // then the examples down to one a tier, then the rest of the conversation.
  let entries = conversation.slice(-CONVERSATION_ENTRIES);
  let n = 4;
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

// What a row was before an answer, for the chat: null where it was not
// chosen, or could only be left out, as under a tier not chosen.
const fromOf = (r) => (r && r.choices.some((c) => c !== B.OUT) ? (r.becomes ?? null) : null);

/**
 * The assistant's answer put on the table.
 *
 * @param t  the table the request was made from
 * @param reply  the assistant's answer, an object
 * @param request  turnRequest's result for `t`
 * @returns {{table, say, asks, set, dropped, noChoice, kept, held, refused, textFromWords, unknown, noticed, group}|null}
 *   `refused` is each tier asked about whose setting did not land, with what
 *   it was given, `{key, gave}`, for a second request (turnRequest's
 *   `again`). `textFromWords` the sentence tiers whose text the answer took
 *   from their words, `{key, tier}`.
 *   `asks` whether `say` asks the person something (the model's own flag). `set`
 *   lists each setting in effect once all are put on, in table order, as
 *   `{key, tier, becomes, name}`, `tier` the tier's name. `dropped` lists
 *   the tiers asked about whose setting did not land (a choice the row does
 *   not offer), by name, each once, and `noChoice` those given a setting that
 *   is no choice at all, `{key, tier, gave}`. `kept` names the rows a person set that
 *   the answer would change, directly or by changing the tier they lie in or
 *   under: never changed, on a reply neither, and not asked about again.
 *   `held` lists those tiers not changed, `{tier, because}`, `because` the
 *   person's rows by name. Each entry of `set` has `from`, what the row was
 *   before the answer (fromOf). `unknown` counts
 *   the settings naming no tier asked about. An answer with no sentence and
 *   no setting is no change. Null when the answer is not an object.
 */
// The rows a person set that a change from `before` to `after` changes:
// what they become, or their choice lapsing.
function personRowsMoved(before, after) {
  const now = new Map(rowsOf(after).map((r) => [r.key, r]));
  return rowsOf(before)
    .filter((r) => before.by?.[r.key] === BY.PERSON)
    .filter((r) => {
      const x = now.get(r.key);
      // Nor where its setting lapses (REV R5b-M1).
      return !x || x.becomes !== r.becomes || (x.lapsed && !r.lapsed);
    })
    .map((r) => r.key);
}

export function applyTurn(t, reply, request) {
  if (!reply || typeof reply !== 'object') return null;
  const say = sayOf(reply.say);
  const order = new Map(rowsOf(t).map((r, i) => [r.key, i]));
  // `set` keyed by tier id, as the schema asks, or a list of {tier, ...}.
  const list = Array.isArray(reply.set)
    ? reply.set
    : reply.set && typeof reply.set === 'object'
      ? Object.entries(reply.set).map(([tier, a]) =>
          a && typeof a === 'object' ? { ...a, tier } : a,
        )
      : [];
  const given = list
    .filter((a) => a && typeof a === 'object' && typeof a.becomes === 'string')
    .map((a) => ({ a, key: request.ids.get(a.tier) }));
  // The sentences, then the words, then the morphemes, then rows above
  // first, so a tier set to the words is in place before what is under it
  // or inside its times. The sort is stable: of two settings of one tier the
  // first given is kept.
  const known = given.filter((x) => x.key && order.has(x.key));
  const LEVELS = [B.SENTENCES, B.WORDS, B.MORPHEMES];
  const rank = (x) => {
    const at = LEVELS.indexOf(BECOMES_OF[x.a.becomes]);
    return at < 0 ? LEVELS.length : at;
  };
  known.sort((x, y) => rank(x) - rank(y) || order.get(x.key) - order.get(y.key));
  const done = new Set();
  const tried = [];
  const kept = [];
  const held = [];
  const textFromWords = [];
  let next = t;
  for (const { a, key } of known) {
    if (done.has(key)) continue;
    const becomes = BECOMES_OF[a.becomes];
    const r = rowOf(next, key);
    // A row a person set is kept as they set it, whatever the turn gave it,
    // a setting its place does not take too: said kept, never "could not be
    // set" (RP22 M3).
    if (
      r &&
      next.by?.[key] === BY.PERSON &&
      becomes !== r.becomes &&
      !r.choices.includes(becomes)
    ) {
      kept.push(key);
      done.add(key);
      continue;
    }
    if (!becomes || !r || !r.choices.includes(becomes)) continue;
    const name = typeof a.name === 'string' ? a.name.trim() : '';
    if ([...name].length > NAME_CHARS) continue;
    // A setting the row has already is no change, and leaves it unmarked.
    // The text of the sentences from their words, asked with the setting.
    const fromWords =
      becomes === B.SENTENCES &&
      a.textFromWords === true &&
      next.textFrom?.[key] !== TEXT_FROM.WORDS;
    const same = becomes === r.becomes && (!NAMED.has(becomes) || !name || name === r.name);
    // A row a person set stays as they set it, whatever the turn, every
    // setting on it: what it becomes, its name and where its text comes
    // from. The setting is not applied, and counted.
    if (next.by?.[key] === BY.PERSON && (!same || fromWords)) {
      kept.push(key);
      done.add(key);
      continue;
    }
    if (same) {
      if (fromWords) {
        next = setTextFrom(next, key, TEXT_FROM.WORDS, BY.ASSISTANT);
        textFromWords.push(key);
      }
      done.add(key);
      continue;
    }
    const before = next;
    try {
      next = setRow(next, key, NAMED.has(becomes) && name ? { becomes, name } : { becomes }, {
        by: BY.ASSISTANT,
      });
    } catch (e) {
      // A swap that would change a row a person set (rule E): not applied,
      // and counted with that row.
      if (e?.rows?.length) {
        for (const k of e.rows) kept.push(k);
        held.push({ key, because: e.rows });
        done.add(key);
      }
      continue;
    }
    // Nor does a person's row change because the tier it lies in or under
    // does: such a setting is not applied, and counted with that row.
    const moved = personRowsMoved(before, next);
    if (moved.length) {
      next = before;
      for (const k of moved) kept.push(k);
      held.push({ key, because: moved });
      done.add(key);
      continue;
    }
    if (fromWords) {
      next = setTextFrom(next, key, TEXT_FROM.WORDS, BY.ASSISTANT);
      textFromWords.push(key);
    }
    done.add(key);
    tried.push(key);
  }
  // Only what is in effect once all are put on: a setting a later one took
  // away is neither listed nor kept.
  const set = [];
  const undone = [];
  for (const key of tried) {
    const r = rowOf(next, key);
    if (r && r.by === BY.ASSISTANT && r.becomes === next.set[key]?.becomes) {
      set.push({
        key,
        tier: r.label,
        becomes: r.becomes,
        name: r.name,
        from: fromOf(rowOf(t, key)),
      });
    } else undone.push(key);
  }
  if (undone.length) {
    const s = { ...next.set };
    const by = { ...next.by };
    for (const key of undone) {
      if (t.set[key]) s[key] = t.set[key];
      else delete s[key];
      if (t.by[key]) by[key] = t.by[key];
      else delete by[key];
    }
    next = { ...next, set: s, by };
  }
  const landed = new Set([
    ...set.map((x) => x.key),
    ...[...done].filter((k) => !tried.includes(k)),
  ]);
  // An id not asked about names no tier, and is not listed. A setting that
  // is no choice at all (a removed one, such as "times only") is said so,
  // with what was given (RP30 M3), apart from one the row does not offer.
  const asked = given.filter((x) => x.key && order.has(x.key) && !landed.has(x.key));
  const noChoice = [];
  for (const x of asked) {
    if (BECOMES_OF[x.a.becomes] || noChoice.some((y) => y.key === x.key)) continue;
    if (kept.includes(x.key)) continue;
    noChoice.push({ key: x.key, tier: rowOf(t, x.key).label, gave: String(x.a.becomes ?? '') });
  }
  const dropped = [
    ...new Set(
      asked.filter((x) => !noChoice.some((y) => y.key === x.key)).map((x) => rowOf(t, x.key).label),
    ),
  ];
  // Settings naming no tier asked about, counted.
  const unknown = given.filter((x) => !x.key || !order.has(x.key)).length;
  // What each tier not set was given, the first of it, for a second request.
  const refused = [];
  for (const x of given) {
    if (!x.key || !order.has(x.key) || landed.has(x.key)) continue;
    if (refused.some((y) => y.key === x.key)) continue;
    refused.push({ key: x.key, gave: x.a.becomes });
  }
  // The rows the settings moved with them, set by nobody (a tier under a
  // tier now the morphemes taking its place's value): said with the
  // settings, so the chat states what the table holds (RP22 M4).
  const setKeys = new Set(set.map((x) => x.key));
  const followed = [];
  if (set.length) {
    const was = new Map(rowsOf(t).map((r) => [r.key, r]));
    for (const r of rowsOf(next)) {
      const b = was.get(r.key);
      if (!b || setKeys.has(r.key) || r.by != null || b.becomes === r.becomes) continue;
      // Into or out of Leave out, from one setting to another (a preset as
      // the place offers it, after a choice above, is no news).
      if (r.becomes == null || b.becomes == null) continue;
      if (r.becomes !== B.OUT && b.becomes !== B.OUT) continue;
      followed.push({
        key: r.key,
        tier: r.label,
        becomes: r.becomes,
        name: r.name,
        from: b.becomes,
      });
    }
  }
  return {
    table: next,
    say,
    asks: reply.asks === true,
    set,
    followed,
    dropped: [...new Set(dropped)],
    noChoice,
    kept: [...new Set(kept.map((key) => rowOf(t, key).label))],
    // The tiers not changed for a person's row in or under them, each with
    // those rows.
    held: held.map((x) => ({
      tier: rowOf(t, x.key).label,
      because: [...new Set(x.because.map((k) => rowOf(t, k).label))],
    })),
    refused,
    textFromWords: textFromWords.map((key) => ({ key, tier: rowOf(next, key)?.label ?? key })),
    unknown,
    noticed: noticedOf(reply.noticed),
    group: request.group ?? null,
  };
}

/** The conversation's entry for a turn of the assistant. */
/**
 * The rows among an answer's settings (applyTurn's \`set\`) that a problem of
 * the table names, so Import would wait for them: two tiers given one field,
 * say. Each is \`{key, gave, why}\`, \`gave\` the setting as the assistant
 * wrote it and \`why\` the problem's English, for turnRequest's \`again\`.
 */
export function clashesOf(t, set) {
  const gave = new Map(set.map((x) => [x.key, VALUE_OF[x.becomes]]));
  if (!gave.size) return [];
  const out = new Map();
  for (const p of sessionProblems(tableSession(t))) {
    for (const key of p.values?.rows ?? []) {
      if (gave.has(key) && !out.has(key)) out.set(key, formatMessage(p));
    }
  }
  return [...out].map(([key, why]) => ({ key, gave: gave.get(key), why }));
}

/**
 * The table with the rows of \`set\` that still clash (clashesOf) as they
 * were in \`before\`, the table before the turn: a row nobody had set is not
 * chosen again. The assistant never leaves a row Import waits on for a
 * reason a person must find. \`undone\` is their keys.
 */
export function undoClashes(t, before, set) {
  const undone = clashesOf(t, set).map((c) => c.key);
  if (!undone.length) return { table: t, undone };
  const s = { ...t.set };
  const by = { ...t.by };
  for (const key of undone) {
    if (before.set[key]) s[key] = before.set[key];
    else delete s[key];
    if (before.by[key]) by[key] = before.by[key];
    else delete by[key];
  }
  return { table: { ...t, set: s, by }, undone };
}

export const turnEntry = ({ say, set, dropped = [], noChoice = [] }) => ({
  by: 'assistant',
  say,
  set: set.map(({ tier, becomes, name }) => ({
    tier,
    becomes: VALUE_OF[becomes],
    ...(name != null ? { name } : {}),
  })),
  ...(dropped.length || noChoice.length
    ? { notSet: [...dropped, ...noChoice.map((x) => x.tier)] }
    : {}),
});

/** The conversation's entry for the person: `{reply}` is what they wrote. */
export const personEntry = ({ reply }) => ({
  by: 'person',
  wrote: cut(String(reply).trim(), REPLY_CHARS),
});

// Control characters and the characters that turn the writing direction.
const UNSEEN = /[\p{Cc}؜‎‏‪-‮⁦-⁩]/gu;
/** A text as one line: no control or direction characters, spaces as one. */
const oneLine = (text) => text.replace(UNSEEN, ' ').replace(/\s+/gu, ' ').trim();

/**
 * The things an answer noticed, as plain `{what, example}`: at most
 * NOTICED_ITEMS, each part one line cut to its length, one without words or
 * without an example dropped, and each once.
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
 * What was noticed, by set of files (its id), with a turn's list added to
 * what the turns before noticed about those files, each thing once, the first
 * NOTICED_ITEMS kept (`turn` is applyTurn's result).
 */
export const keepNoticed = (byGroup, turn) => {
  const group = turn.group ?? '';
  return {
    ...byGroup,
    [group]: joined(byGroup[group] ?? [], turn.noticed ?? [], NOTICED_ITEMS),
  };
};

/**
 * Everything noticed about the files the table has now, by set of files in
 * the order of the sets, each thing once in its set, the first NOTICED_TOTAL
 * in all: `[{files, noticed}]`, `files` the set's file names where the table
 * has more than one set (the same thing noticed in two sets is said under
 * each), else null. A set whose files are gone, or with nothing noticed, is
 * left out.
 */
export function noticedNow(byGroup, t) {
  const groups = groupsOf(t);
  const out = [];
  let left = NOTICED_TOTAL;
  for (const g of groups) {
    const noticed = joined([], byGroup[g.id] ?? [], left);
    if (!noticed.length) continue;
    left -= noticed.length;
    out.push({ files: groups.length > 1 ? g.files : null, noticed });
  }
  return out;
}
