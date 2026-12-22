// The assistant beside the ELAN import's patterns: two pure halves around one
// fill request (plaid-ui components/assistant/fill.js) for the whole batch.
//
// turnRequest says what the assistant is given: each tier once (one key of
// settings.js tierKeys), by a short id (t1, t2, ...), with its name, the
// names of the tiers above it and its ELAN type, counts, examples, its
// setting, whether a person set it, and what the import's
// outcomes say of it now. Its answer is `say`, one short sentence, `asks`,
// `set`, a setting by id, and `noticed`, things in the contents that look
// like they need cleaning after the import (this assistant never edits
// data).
//
// applyTurn puts the answer on the settings: any of the twelve settings for
// any tier, never one a person set (such an answer is counted, kept as they
// set it). What it set comes back as plain data, for the chat to say.
// Nothing here reads what the assistant says. `say` is shown as it came, cut
// at a word to SAY_CHARS (sayOf).

import {
  BECOMES,
  NAMED,
  ONCE,
  RENAMES,
  baseOf,
  carriesSpeaker,
  closedChoices,
  speakerNamed,
  withRename,
} from './settings.js';
import { REASONS } from './outcomes.js';
import { linedUp } from './linedUp.js';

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
/** The most things noticed kept in all. */
export const NOTICED_TOTAL = 8;
/**
 * The most characters of task, data and schema together. plaid-agent's fill
 * refuses a request over 100,000 (FILL_MAX_CHARS in core/fill.py): this
 * leaves room, and a request is cut to it (turnRequest), or not sent.
 */
export const REQUEST_CHARS = 95_000;

// What the task says of `stretches`, only on a request that has them.
// i18n-ignore: sent to the model.
const STRETCHES_LINE = `
- \`stretches\`: short pieces of the files, to see how the tiers line up. Each is all that lies inside one value of its first tier, a row for each \`tier\` with a value there: \`in\` is the tier its values lie in, by link or by time, and \`values\` has one list for each value of that tier, in the same order, empty where nothing lies in it (\`more\`: how many further values are not shown).`;

// The owner, 2026-12-17: "make sure to tell it in its prompt to STFU: turns
// should be as jargon-less and short as possible while still advancing the
// task." This text is the whole of what the assistant is told about the
// screen, beside plaid-agent's fixed line about the tool. The values of
// `becomes` are the wire's (VALUE_OF), each with its name in the menu.
// `stretches`: whether the request has them (turnRequest).
// i18n-ignore: sent to the model, which answers in `language`.
const taskText = (
  stretches,
) => `A person is importing ELAN, Praat TextGrid or subtitle files into a collection of interlinear text. They may not be a linguist and may not know ELAN's terms. You get the tiers of all their files. On their screen, files with the same tiers are grouped into patterns, each drawn as ELAN draws it, with a menu at the end of every tier's line. Tiers with the same name, the same link type and the same parent tiers are one tier in every file, with one setting, and are listed once. Set every tier whose \`becomes\` is "not chosen": Import stays off until each one is set. Change a tier that already has a setting only where the person asks or its contents plainly say it is wrong. The person may change any setting in its menu, and sees the result under it, in Plaid. Your \`say\` goes in a chat beside the patterns, where they may reply.

Decide from the examples, the parent tiers and the link types, never from a name alone. Each setting below is the value to give in \`becomes\`, then in brackets its name in the person's menu, the name to use in \`say\`:
- \`sentences\` (Sentences): the tier whose annotations are the sentences, usually the transcription. Where each speaker has a tier of their own, set each of them. Where a tier of words lies under it, the sentence keeps its own text where its words are found in it, else its text is made from its words and its own value, if any, is kept as a sentence field. So a tier the words lie under that holds only numbers, or is blank, is still the sentences. A translation of each sentence is never the sentences, also where no tier holds the sentence's own text: it is \`on every sentence\`, and the tier the words lie under is the sentences.
- \`words\` (Words): divides the sentences into words. \`morphemes\` (Morphemes): divides the words into morphemes.
- \`glosses\` (Glosses): the gloss of each morpheme, such as "house" (a meaning) or "PL" (a grammatical tag), from which the person may make a vocabulary. Only when the examples line up with the morphemes as glosses.
- \`once per entry\` (Vocabulary Field): a property of the morpheme's vocabulary entry rather than of each use, such as a part of speech ("n", "v", "pron"), with \`name\` the entry field it fills: one of \`entryFields\` (\`pos\` is the part of speech), else a short new one.
- \`on every morpheme\`, \`on every word\`, \`on every sentence\` (Morpheme Field, Word Field, Sentence Field): a value on each morpheme, word or sentence, such as a note, the part of speech of each word, or a translation, with \`name\` the field's name: one of the project's \`fields\` at that level, else a short new one.
- \`spelling\` (Orthography): another spelling of the same word, such as the word in another script.
- \`morpheme type\` (Morpheme Type): only values such as prefix, suffix, root, stem, proclitic, enclitic. Never a part of speech.
- Glosses and Morpheme Type each fill one fixed field of the morpheme: of the tiers under one tier set to morphemes, at most one may be glosses and one morpheme type, so each speaker's gloss tier under that speaker's own morphemes may be glosses. A tier under no tier set to morphemes may be glosses or morpheme type only where no other tier of its pattern is. A second one is not applied.
- \`on the document\` (Document Field): a value for the whole file, such as the text's title. Every value of the tier is kept, one per line.
- \`leave out\` (Leave out): not imported. For what is not language data, such as ids or timing marks. Never for the tier the words lie under where no tier between them is on sentences. A value linked to a tier left out is placed by its time only, so some of its values may not be imported. Pause marks and single sounds may be language data: decide from the examples.

A value goes to the sentence, word or morpheme it is linked to in ELAN, else to the one its time falls in. A tier with a speaker goes on that speaker's where the file has them. A tier's speaker comes from its name ("tx@Ana" is Ana's), else from the file. A speaker's name is changed on every tier at once, and two speakers given one name are one speaker.

The data:
- \`tiers\`: each tier once, with \`id\`, \`tier\` its name (a speaker's tiers "tx@Ana" and "tx@Ben" are one, "tx@"), \`under\` the names of the tiers above it (the nearest last, none for a top tier), \`type\` its link type to its parent, \`annotations\` (how many in all), \`files\` (how many files have it), \`examples\` of its contents, \`speaker\` (only for a tier with no speaker in some file: the speaker given to it there, "" for none), \`becomes\` (its setting now), \`name\` (the field it fills, where it fills one) and \`now\` (what the import does with its values as set: \`imported\`, and \`notImported\` by reason).
  - The reasons: notChosen (not set yet), leftOut (set to leave out), empty, noUnit (not inside any sentence, word or morpheme of the level its setting needs), over (in more than one of them: across two or more, or inside two of the same times), otherSpeaker (inside another speaker's only), tooLong (does not fit in its field, alone or joined with the other values of its unit), sameAsWord (a morpheme the same as its whole word), notAType (not one of the morpheme types).
  - \`fixed\`: the person set this tier. Never put it in \`set\`, on a reply too: it is not applied.
- \`speakers\`: each speaker as the files name them, with \`name\`, the name it is imported under, and \`fixed\` where the person named it.
- \`patterns\`: the tiers found together in a file, each such set once, by id.${stretches ? STRETCHES_LINE : ''}
- \`replied\`: true when this turn answers the person's reply.
- \`conversation\`: this exchange so far, oldest first. An entry of yours has \`set\`, the settings your answer made, each tier by its id, and \`rename\`, the speakers it renamed.
- \`noSentences\`, only with \`again\`: each of \`patterns\` your last answer left with no tier on sentences, with a tier the person did not set, though its words lie under a tier that no pattern with a tier on sentences has, \`pattern\` its tiers by id and \`wordsUnder\` those tiers. Every file needs a tier on sentences.

Each turn:
- \`set\` has a key for each tier whose setting should change, its id (\`t3\`), with \`becomes\` and \`name\` where the setting takes one. Every "not chosen" tier that is not fixed is among them. Give a tier \`speaker\` only where it has \`speaker\` and the examples or the person show it is one speaker's: that speaker's name.
- \`rename\`, when given: a new name for a speaker of \`speakers\` that is not fixed, by the files' name, only where the person asks or the examples show two names are one speaker.
- \`again\`, when given: the only tiers you may set this time: those your last answer left not chosen, each of which you set, and the tiers of \`noSentences\` the person did not set.
- \`say\` is ONE short sentence of at most 20 words and 140 characters, in plain everyday words, in the language whose code is \`language\`. No dashes and no semicolons. Name a tier by its name, quoting at most one short example value of a word or two. Never advise on cleaning anything after the import. The page lists every setting your \`set\` makes: never list them again, and never say you changed a tier your \`set\` does not change. The page always shows \`say\`. When the person wrote to you, answer them in \`say\`.
- \`asks\`: true when \`say\` asks the person a question, else false.
- \`noticed\`: only when something in the examples truly looks like it will need cleaning after the import, such as pause marks standing as words ("<p:>"), markers wrapped around words ("<<pr>O>"), two languages mixed in one tier, or glosses that do not line up with their morphemes. Each is \`what\`, a few plain words in the language whose code is \`language\`, and \`example\`, one example value as it is written. Give what these examples show, or an empty list. You cannot change the data yourself: never offer to, and never mention this list in \`say\`.
- In \`say\` and \`what\`, never write the words tier type, linguistic type, stereotype, constraint, role, schema, layout, structure, pattern or node, unless they are a tier's name or part of an example, and never an id such as t3. Never explain how the import or this tool works. Never greet, thank, apologise or sum up.`;
export const TURN_TASK = taskText(false);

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
// Each setting's name in the person's menu, as TURN_TASK gives it in
// brackets. A model that answers with it is taken at its word, the wire's
// value being the one the schema asks for (H-ASSISTANT-5).
const MENU_OF = {
  [BECOMES.SENTENCES]: 'Sentences',
  [BECOMES.WORDS]: 'Words',
  [BECOMES.MORPHEMES]: 'Morphemes',
  [BECOMES.GLOSSES]: 'Glosses',
  [BECOMES.ENTRY]: 'Vocabulary Field',
  [BECOMES.ON_MORPHEME]: 'Morpheme Field',
  [BECOMES.ON_WORD]: 'Word Field',
  [BECOMES.ON_SENTENCE]: 'Sentence Field',
  [BECOMES.SPELLING]: 'Orthography',
  [BECOMES.MORPH_TYPE]: 'Morpheme Type',
  [BECOMES.ON_DOCUMENT]: 'Document Field',
  [BECOMES.OUT]: 'Leave out',
};
const BECOMES_OF = Object.fromEntries(
  [...Object.entries(VALUE_OF), ...Object.entries(MENU_OF)].map(([b, v]) => [v, b]),
);
// A name not chosen yet, as the assistant reads it. Never a setting.
const NOT_CHOSEN = 'not chosen';

/** Who set a tier: a person or the assistant. A preset has no one. */
export const BY = Object.freeze({ PERSON: 'person', ASSISTANT: 'assistant' });

const LEVEL = { Sentence: 'sentence', Word: 'word', Morpheme: 'morpheme' };
const NAME = { type: 'string', maxLength: NAME_CHARS };

const cut = (text, n) => {
  const chars = [...text];
  return chars.length > n ? `${chars.slice(0, n).join('')}…` : text;
};

/**
 * What the assistant is asked for one turn about the whole batch.
 *
 * @param summary  tierSummary(files), each tier (key) once
 * @param settings  the settings in effect (withPresets), Map by key
 * @param by  who set each tier, Map by key (BY)
 * @param counts  countsOf(outcomes).byKey, what the import does now, or
 *   null where nothing is built
 * @param options.fields  the project's field names by scope, and
 *   `entryFields`, its entry fields
 * @param options.conversation  the turns so far, oldest first (turnEntry,
 *   personEntry)
 * @param options.language  the interface's language code ('en', 'fr')
 * @param options.replied  whether the turn answers the person's reply
 * @param options.again  the keys asked about once more, those a first
 *   answer left not chosen and those of `noSentences`, or null
 * @param options.noSentences  on that request, the patterns the first
 *   answer left with no tier on Sentences, `{keys, under}` of
 *   settings.js patternsWithoutSentences
 * @param options.speakers  the speakers of the files (settings.js
 *   speakerChoices)
 * @param options.defaultFields  each key's field where no name is given
 *   (settings.js defaultField), Map by key: a key not in it fills its row
 *   name's
 * @param options.stretches  the files as read (session.js), to show short
 *   stretches of them with every tier's values lined up (linedUp.js), or
 *   null for none. Left out of a request that is too big with them
 * @returns {{task, data, schema, ids, idOf, rows, current, speakers, defaultFields, groups, tooBig}}
 *   `ids` maps a short id to its key, `idOf` the reverse, `rows` each key's
 *   summary, `current` the settings it was asked with, `groups` the keys of
 *   each file with the keys above each (closedChoices), from each tier's
 *   parent in the first file that has it, `tooBig` where it is over
 *   REQUEST_CHARS at its smallest.
 */
export function turnRequest(
  summary,
  settings,
  by,
  counts,
  {
    fields = {},
    entryFields = [],
    conversation = [],
    language = 'en',
    replied = false,
    again = null,
    noSentences = [],
    speakers = { names: {}, bare: {} },
    defaultFields = new Map(),
    stretches = null,
  } = {},
) {
  const ids = new Map();
  const idOf = new Map();
  summary.forEach((n, i) => {
    ids.set(`t${i + 1}`, n.key);
    idOf.set(n.key, `t${i + 1}`);
  });
  // A model now and then answers with a tier's name where its id is asked:
  // taken where one tier has that name.
  const named = new Map();
  for (const n of summary) named.set(n.name, (named.get(n.name) ?? 0) + 1);
  for (const n of summary) {
    // name-ok: a tier's name is the file's own identifier, read for the tier it names
    if (!ids.has(n.name) && named.get(n.name) === 1) ids.set(n.name, n.key);
  }
  const tiers = (examples) =>
    summary.map((n) => {
      const s = settings.get(n.key);
      const c = counts?.get(n.key);
      return {
        id: idOf.get(n.key),
        tier: n.name,
        ...(n.above.length ? { under: n.above, type: n.stereotype } : {}),
        annotations: n.annotations,
        files: n.files.length,
        examples: n.examples.slice(0, examples).map((v) => cut(v, EXAMPLE_CHARS)),
        ...(Object.hasOwn(speakers.bare, n.key) ? { speaker: speakers.bare[n.key] } : {}),
        becomes: s ? VALUE_OF[s.becomes] : NOT_CHOSEN,
        ...(s && NAMED.has(s.becomes) ? { name: s.field || baseOf(n.name) } : {}),
        ...(by.get(n.key) === BY.PERSON ? { fixed: true } : {}),
        ...(c
          ? {
              now: {
                imported: c.imported,
                notImported: Object.fromEntries(
                  REASONS.filter((r) => c.why[r]).map((r) => [r, c.why[r]]),
                ),
              },
            }
          : {}),
      };
    });
  const asked = again ? summary.filter((n) => again.includes(n.key)) : summary;
  // The keys of each file, for the settings one file gives one tier only.
  const byFile = new Map();
  for (const n of summary) {
    for (const f of n.files) {
      if (!byFile.has(f)) byFile.set(f, new Set());
      byFile.get(f).add(n.key);
    }
  }
  // The tiers found together in a file, each such set once, by id.
  const patterns = [
    ...new Map(
      [...byFile.values()].map((keys) => {
        const list = [...keys].map((k) => idOf.get(k));
        return [list.join(' '), list];
      }),
    ).values(),
  ];
  // The conversation as sent: each tier an entry of the assistant set by its
  // id now, a tier no file has now left out (an entry keeps tiers by key).
  const sent = (entries) =>
    entries.map((e) =>
      e.set
        ? {
            ...e,
            set: e.set
              .filter((x) => idOf.has(x.key))
              .map(({ key, ...x }) => ({ tier: idOf.get(key), ...x })),
          }
        : e,
    );
  const schema = {
    type: 'object',
    properties: {
      say: { type: 'string', maxLength: SAY_CHARS },
      asks: { type: 'boolean' },
      // One key for each tier, every setting in its enum: the service's
      // schema check (plaid-agent core/fill.py schema_errors) refuses any
      // other and asks once more.
      set: {
        type: 'object',
        properties: Object.fromEntries(
          asked.map((n) => [
            idOf.get(n.key),
            {
              type: 'object',
              properties: {
                becomes: { type: 'string', enum: Object.values(VALUE_OF) },
                name: NAME,
                ...(Object.hasOwn(speakers.bare, n.key) ? { speaker: NAME } : {}),
              },
              required: ['becomes'],
              additionalProperties: false,
            },
          ]),
        ),
        additionalProperties: false,
      },
      rename: {
        type: 'object',
        properties: Object.fromEntries(Object.keys(speakers.names).map((from) => [from, NAME])),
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
  // The keys of each file with the keys above each in ELAN, nearest first,
  // for closedChoices (settings.js keyGroups), from the tiers' parents.
  const rows = new Map(summary.map((n) => [n.key, n]));
  const chainOf = (key) => {
    const chain = [];
    const seen = new Set([key]);
    for (let k = rows.get(key)?.parentKey; k && !seen.has(k); k = rows.get(k)?.parentKey) {
      seen.add(k);
      chain.push(k);
    }
    return chain;
  };
  const groups = [...byFile.values()].map(
    (keys) => new Map([...keys].map((k) => [k, [chainOf(k)]])),
  );
  let lined = stretches ? linedUp(stretches, idOf) : [];
  const make = (examples, entries) => ({
    task: taskText(lined.length > 0),
    data: {
      language,
      replied,
      fileCount: new Set(summary.flatMap((n) => n.files)).size,
      fields: Object.fromEntries(
        Object.entries(LEVEL).map(([scope, level]) => [level, [...(fields[scope] ?? [])]]),
      ),
      entryFields: [...entryFields],
      tiers: tiers(examples),
      ...(Object.keys(speakers.names).length
        ? {
            speakers: Object.entries(speakers.names).map(([speaker, name]) => ({
              speaker,
              name,
              ...(by.get(RENAMES)?.[speaker] === BY.PERSON ? { fixed: true } : {}),
            })),
          }
        : {}),
      patterns,
      ...(lined.length ? { stretches: lined } : {}),
      conversation: sent(entries),
      ...(again ? { again: asked.map((n) => idOf.get(n.key)) } : {}),
      ...(again && noSentences.length
        ? {
            noSentences: noSentences.map(({ keys, under }) => ({
              pattern: keys.map((k) => idOf.get(k)).filter(Boolean),
              ...(under.length ? { wordsUnder: under.map((k) => idOf.get(k)) } : {}),
            })),
          }
        : {}),
    },
    schema,
    ids,
    idOf,
    rows,
    current: settings,
    speakers,
    defaultFields,
    groups,
  });
  // Over the limit, the stretches go first, then the conversation down to
  // its last exchange, then the examples down to one a tier, then the rest
  // of the conversation but the person's words this turn answers. Still
  // over, the request is `tooBig`, never sent (a request with fewer tiers
  // would be another one).
  let entries = conversation.slice(-CONVERSATION_ENTRIES);
  let n = 4;
  let request = make(n, entries);
  const over = () => requestChars(request) > REQUEST_CHARS;
  if (over()) {
    lined = [];
    request = make(n, entries);
  }
  const least = replied ? 1 : 0;
  while (over() && entries.length > 2) request = make(n, (entries = entries.slice(1)));
  while (over() && n > 1) request = make((n -= 1), entries);
  while (over() && entries.length > least) request = make(n, (entries = entries.slice(1)));
  return over() ? { ...request, tooBig: true } : request;
}

/** The characters of a request as plaid-agent counts them. */
export const requestChars = ({ task, data, schema }) =>
  task.length + JSON.stringify(data).length + JSON.stringify(schema).length;

const sameSetting = (a, b) =>
  !!a && !!b && a.becomes === b.becomes && (!NAMED.has(a.becomes) || a.field === b.field);

/**
 * The assistant's answer put on the settings.
 *
 * @param state  `{chosen, by}`: the settings someone set (Map by key) and
 *   who set each (Map by key)
 * @param reply  the assistant's answer, an object
 * @param request  turnRequest's result
 * @returns {{chosen, by, say, asks, set, renamed, kept, noChoice, unknown, noticed}|null}
 *   `set` each setting it made, in the request's order, `{key, id, becomes,
 *   field, speaker, from, spoke}` (`from` the setting before, null for none,
 *   `spoke` where it changed the speaker given to the tier). `renamed` the
 *   speakers it renamed, `[[files' name, name]]`, never one a person named
 *   (RENAMES in `by`). `kept` the keys a person set, and the speakers a
 *   person named, that the answer would change, never changed.
 *   `noChoice` the keys given a setting that is none of the twelve,
 *   `{key, gave}`, one closed to them (closedChoices), `{key, gave,
 *   becomes, taken, under, loose}`, `taken` the tier that has it, `under`
 *   and `loose` why (closedChoices), or a name or speaker
 *   over NAME_CHARS, `{key, gave, long: true}`. `unknown` counts the
 *   settings naming no tier this request asked about. Null for an answer
 *   that is not as the schema says: an object with `say`, a text, and
 *   `set`, an object.
 */
export function applyTurn(state, reply, request) {
  const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  if (!isObject(reply) || !isObject(reply.set) || typeof reply.say !== 'string') return null;
  // The tiers this request asked about: a second request asks about fewer.
  const asked = new Set(Object.keys(request.schema?.properties?.set?.properties ?? {}));
  const valueOf = (a) => (Object.hasOwn(BECOMES_OF, a?.becomes) ? BECOMES_OF[a.becomes] : null);
  // Glosses and Morpheme Type last, each checked against every other setting
  // of the answer already applied, so the order of its keys changes nothing.
  const once = (a) => ONCE.includes(valueOf(a));
  const list = Object.entries(reply.set)
    .map(([tier, a]) => ({ tier, a }))
    .sort((x, y) => once(x.a) - once(y.a));
  let chosen = new Map(state.chosen);
  const by = new Map(state.by);
  const set = [];
  const kept = [];
  const noChoice = [];
  let unknown = 0;
  const done = new Set();
  const order = new Map([...new Set(request.ids.values())].map((key, i) => [key, i]));
  // The settings in effect as the answer is applied, for the settings of
  // ONCE: of two tiers of one file given one that clash (settings.js
  // closedChoices), the first applied keeps it. Applied after every other
  // setting, so the tiers on Morphemes it sets count.
  const effective = new Map(request.current);
  for (const { tier, a } of list) {
    const key = request.ids.get(tier);
    if (!key || !asked.has(request.idOf?.get(key) ?? tier)) {
      unknown += 1;
      continue;
    }
    // Of two settings of one tier, the first given.
    if (done.has(key)) continue;
    done.add(key);
    // An entry that is no object, such as {"t5": "glosses"}, sets nothing
    // and is said as not assigned.
    if (!isObject(a)) {
      noChoice.push({ key, gave: '' });
      continue;
    }
    const becomes = valueOf(a);
    const before = request.current.get(key) ?? null;
    const row = request.rows?.get(key);
    const given = typeof a.name === 'string' ? a.name.normalize('NFC').trim() : '';
    // The speaker it gives a tier with none of its own, where it differs
    // from the one given now, only for a setting a speaker means something to.
    const bare = request.speakers?.bare ?? {};
    const typed =
      Object.hasOwn(bare, key) && typeof a.speaker === 'string'
        ? a.speaker.normalize('NFC').trim()
        : null;
    const spoke = typed != null && typed !== bare[key];
    const long = [...given].length > NAME_CHARS || (spoke && [...typed].length > NAME_CHARS);
    const speaking = carriesSpeaker({ becomes }) && spoke;
    // Stored as the speaker of the files it names now (speakerNamed), so
    // the tier follows that speaker's later renames.
    const speaker = speaking ? speakerNamed(request.speakers?.names ?? {}, typed) : before?.speaker;
    const next = becomes
      ? {
          becomes,
          ...(NAMED.has(becomes)
            ? {
                field:
                  given ||
                  (before && NAMED.has(before.becomes) ? before.field : '') ||
                  request.defaultFields?.get(key) ||
                  baseOf(row?.name ?? key),
              }
            : {}),
          ...(carriesSpeaker({ becomes }) && speaker ? { speaker } : {}),
        }
      : null;
    if (by.get(key) === BY.PERSON) {
      if (!sameSetting(next, before) || speaking) kept.push(key);
      continue;
    }
    if (!next) {
      noChoice.push({ key, gave: String(a.becomes ?? '') });
      continue;
    }
    if (long) {
      noChoice.push({ key, gave: String(a.becomes), long: true });
      continue;
    }
    // A setting the tier has already is no change, and leaves it unmarked.
    if (sameSetting(next, before) && !speaking) continue;
    const closed = ONCE.includes(becomes)
      ? closedChoices(request.groups ?? [], effective)
          .get(key)
          ?.get(becomes)
      : null;
    if (closed) {
      const { other: taken, under, loose } = closed;
      noChoice.push({ key, gave: String(a.becomes), becomes, taken, under, loose });
      continue;
    }
    effective.set(key, next);
    chosen.set(key, next);
    by.set(key, BY.ASSISTANT);
    // The speaker as named in the answer, the name it is imported under.
    set.push({
      key,
      id: request.idOf?.get(key) ?? key,
      ...next,
      ...(speaking ? { speaker: typed } : {}),
      from: before,
      spoke: speaking,
    });
  }
  set.sort((x, y) => order.get(x.key) - order.get(y.key));
  // The speakers it renames, by the files' name: on every tier at once, a
  // blank name the files' own again, never one a person named.
  const names = request.speakers?.names ?? {};
  const renamed = [];
  for (const [from, to] of Object.entries(isObject(reply.rename) ? reply.rename : {})) {
    if (!Object.hasOwn(names, from) || typeof to !== 'string') {
      unknown += 1;
      continue;
    }
    const name = to.normalize('NFC').trim() || from;
    if (name === names[from]) continue;
    if (by.get(RENAMES)?.[from] === BY.PERSON) kept.push(from);
    else if ([...name].length > NAME_CHARS) noChoice.push({ key: from, gave: '', long: true });
    else {
      chosen = withRename(chosen, from, name);
      by.set(RENAMES, { ...by.get(RENAMES), [from]: BY.ASSISTANT });
      renamed.push([from, name]);
    }
  }
  return {
    chosen,
    by,
    say: sayOf(reply.say),
    asks: reply.asks === true,
    set,
    renamed,
    kept: [...new Set(kept)],
    noChoice,
    unknown,
    noticed: noticedOf(reply.noticed),
  };
}

/**
 * A turn's answer and its second request's answer, applied on it, as one:
 * the settings of the second, each tier said once with the setting it had
 * before the turn (LOW-1), a tier the second set back as it was no change, a
 * tier either answer set never also said not assigned (H-ASSISTANT-4), and
 * the second's sentence as `sayAgain` (H-ASSISTANT-2).
 */
export function mergeTurns(first, second) {
  const firstOf = new Map(first.set.map((x) => [x.key, x]));
  const again = new Set(second.set.map((x) => x.key));
  const set = [
    ...first.set.filter((x) => !again.has(x.key)),
    ...second.set.flatMap((x) => {
      const one = firstOf.get(x.key);
      if (!one) return [x];
      const spoke = one.spoke || x.spoke;
      return sameSetting(x, one.from) && !spoke ? [] : [{ ...x, from: one.from, spoke }];
    }),
  ];
  const applied = new Set([...firstOf.keys(), ...again]);
  return {
    ...second,
    say: first.say,
    sayAgain: second.say,
    asks: first.asks || second.asks,
    set,
    renamed: [...first.renamed, ...second.renamed],
    kept: [...new Set([...first.kept, ...second.kept])],
    noChoice: [...first.noChoice, ...second.noChoice].filter(
      (x, i, all) => !applied.has(x.key) && all.findIndex((y) => y.key === x.key) === i,
    ),
    unknown: first.unknown + second.unknown,
    noticed: keepNoticed(first.noticed, second.noticed),
  };
}

/**
 * The conversation's entry for a turn of the assistant, each tier by its
 * key: turnRequest gives it the tier's id of the request it is sent in.
 * `sayAgain`, the words of its second request, follows `say`.
 */
export const turnEntry = ({ say, sayAgain = '', set, renamed = [] }) => ({
  by: 'assistant',
  say: [say, sayAgain].filter(Boolean).join(' '),
  set: set.map(({ key, becomes, field, speaker, spoke }) => ({
    key,
    becomes: VALUE_OF[becomes],
    ...(field != null ? { name: field } : {}),
    ...(spoke ? { speaker: speaker ?? '' } : {}),
  })),
  ...(renamed.length ? { rename: Object.fromEntries(renamed) } : {}),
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

/** `list` with each thing of `more` it does not have, the first NOTICED_TOTAL. */
export const keepNoticed = (list, more) => {
  const out = [...list];
  for (const x of more) {
    if (out.length >= NOTICED_TOTAL) break;
    if (!out.some((y) => y.what === x.what && y.example === x.example)) out.push(x);
  }
  return out;
};
