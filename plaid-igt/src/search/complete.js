// What can stand at the caret of a pattern being typed.
//
// The pattern is half written most of the time, so this does not parse. It
// reads the tokens before the caret (lexPartial) and keeps the slot they leave
// open: an item, a field, a value and so on. What comes after the caret only
// says how far the word or text at the caret reaches.
//
// The options of every slot but a value come from the project (target.js). A
// value's are asked for, so `values` says which: { unit, field } or
// { document }, the field as a pattern writes it.

import { cpToUtf16, utf16ToCp } from '../../../plaid-convert/src/client/codepoint.js';
import { PROV } from '../../../plaid-convert/src/client/provenance.js';
import { HOLDS } from './check.js';
import { TT, lexPartial } from './lexer.js';
import { BUILT_IN_FIELDS, entryTests, fieldName, isEntryField, quote } from './literals.js';
import { PROV_WORDS } from './parser.js';
import { fieldNamed } from './target.js';

const UNITS = ['s', 'w', 'm'];
/** What an item can stand directly after, with no space between. */
const OPENERS = new Set(['{', '(', ',', '|', '..', '!']);
/** What no item comes after. */
const NEVER_BEFORE_ITEM = new Set(['@', '$', '.', '=', '!=', TT.UNKNOWN]);

const touching = (run) => run.every((tok, i) => !i || run[i - 1].end === tok.start);
const isName = (tok) => tok?.type === TT.IDENT || tok?.type === TT.NAME;

/** The fields of a unit, the project's own first, as { text, insert }. */
const fieldOptions = (target, unit) => [
  ...(target.fields[unit] ?? []).map((f) => ({ text: f.name, insert: fieldName(f.name) })),
  ...(unit === 's' ? [] : BUILT_IN_FIELDS)
    .filter((f) => f !== 'entry' || target.lexicon)
    .map((f) => ({ text: f, insert: f })),
];

/** The slot the tokens before the caret leave open, or null: { kind, from }
 * with what else its options depend on. Its tokens so far are those from the
 * index `from`. `names` is filled with each name given and its unit. */
function openSlot(tokens, names) {
  const top = { kind: 'sequence', units: UNITS, unit: null };
  const frames = [top];
  let section = 'items';
  let slot = { kind: 'item', frame: top };
  let i = 0;

  const open = (kind, more) => {
    slot = { kind, from: i + 1, ...more };
  };
  const close = () => {
    if (frames.length > 1) frames.pop();
    slot = frames.at(-1).kind === 'sequence' ? { kind: 'item', frame: frames.at(-1) } : null;
  };
  const runBefore = () => (slot?.from === undefined ? [] : tokens.slice(slot.from, i));

  const inBrackets = (tok, { unit }) => {
    if (tok.type === ']') {
      while (frames.length > 1 && frames.at(-1).kind === 'brackets' && frames.at(-1).inner)
        frames.pop();
      close();
    } else if (tok.type === ')') {
      if (frames.at(-1).inner) frames.pop();
      slot = null;
    } else if (['&', '|', '!', '('].includes(tok.type)) {
      if (tok.type === '(') frames.push({ kind: 'brackets', unit, inner: true });
      open('field', { unit });
    } else if (tok.type === '.' && slot?.kind === 'field') {
      open('origin');
    } else if (tok.type === '=' && slot?.kind === 'origin') {
      if (runBefore()[0]?.value === PROV.key) open('state');
      else slot = null;
    } else if ((tok.type === '=' || tok.type === '!=') && slot?.kind === 'field') {
      const [field, more] = runBefore();
      if (isName(field) && !more) open('value', { unit, field });
      else slot = null;
    }
  };

  const inItems = (tok, frame) => {
    const { type, value } = tok;
    if (type === TT.IDENT && tokens[i - 1]?.type === '@') names.set(value, frame.unit);
    else if (type === TT.IDENT && UNITS.includes(value)) frame.unit = value;
    else if (type === TT.IDENT && frame === top && ['where', 'count'].includes(value)) {
      section = value;
      if (value === 'where') open('ref', { fields: true });
      else slot = null;
    } else if (type === TT.IDENT && value === 'let' && frame === top && !top.unit) {
      // A name, = and a value, none of which is offered.
      if (tokens.length <= i + 3) slot = null;
      i += 3;
    } else if (type === '[') {
      frames.push({ kind: 'brackets', unit: frame.unit });
      open('field', { unit: frame.unit });
    } else if (type === '{' && tokens[i + 1]?.type === TT.NUMBER) {
      frames.push({ kind: 'repetition' });
      slot = null;
    } else if (type === '{' || type === '(') {
      const units = type === '(' ? frame.units : (HOLDS[frame.unit] ?? []);
      const unit = type === '(' ? frame.unit : null;
      frames.push({ kind: 'sequence', units, unit });
      slot = { kind: 'item', frame: frames.at(-1) };
    } else if (type === '}' || type === ')') {
      if (type === ')' && frames.length > 1) frames.at(-2).unit ??= frame.unit;
      close();
    } else if (type === ',' || type === '|') frame.unit = null;
  };

  const inWhere = (tok) => {
    const run = runBefore();
    const word = tok.type === TT.IDENT && run.length > 0 && run.at(-1).end < tok.start;
    if (word && tok.value === 'and') open('ref', { fields: true });
    else if (word && tok.value === 'count') {
      section = 'count';
      slot = null;
    } else if ((tok.type === '=' || tok.type === '!=') && slot?.kind === 'ref' && !slot.right) {
      const [name, , field] = run;
      if (name?.value === 'doc') open('value', { document: true, field });
      else open('ref', { right: true });
    }
  };

  for (; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const frame = frames.at(-1);
    if (section === 'where') inWhere(tok);
    else if (section === 'count') {
      if (tok.type === ',' || (tok.type === TT.IDENT && tok.value === 'by' && !slot)) open('ref');
    } else if (frame.kind === 'brackets') inBrackets(tok, frame);
    else if (frame.kind === 'sequence') inItems(tok, frame);
    else if (tok.type === '}') close();
  }
  return slot;
}

/** Which values a value slot asks for, or null when its field is none. */
const valuesOf = (slot, target) => {
  if (slot.document) {
    if (!slot.field) return { document: null };
    const list = target.documentFields.map((name) => ({ name }));
    const { field } = fieldNamed(list, slot.field.value);
    return field && { document: field.name };
  }
  const { unit, field: tok } = slot;
  const bare = tok.type === TT.IDENT && tok.value.toLowerCase();
  if (unit !== 's' && BUILT_IN_FIELDS.includes(bare))
    return bare === 'entry' && !target.lexicon ? null : { unit, field: bare };
  const { field } = fieldNamed(target.fields[unit] ?? [], tok.value);
  return field && { unit, field: fieldName(field.name) };
};

/** For a value of the pattern's own `entry`: what naming one entry there
 * (accepted) needs, or null for another field. */
const entryTest = (tokens, slot, full, held) => {
  const { field } = slot;
  if (
    slot.unit === 's' ||
    !field ||
    !isEntryField({ name: field.value, quoted: field.type === TT.NAME })
  )
    return null;
  const op = tokens[slot.from - 1].type;
  // The id written beside the spelling goes with it.
  const last = held
    ? full.indexOf(held)
    : full.findLastIndex((tok) => tok.end <= tokens.at(-1).end);
  const beside = full.slice(last + 1, last + 7);
  const ownId =
    op === '=' &&
    beside.map((tok) => tok.type).join(' ') === `& ${TT.IDENT} . ${TT.IDENT} = ${TT.STRING}` &&
    isEntryField({ name: beside[1].value }) &&
    beside[3].value === 'id';
  return {
    field: field.text,
    start: field.start,
    differs: op === '!=',
    negated: tokens[slot.from - 3]?.type === '!',
    end: ownId ? beside[5].end : null,
  };
};

const refOptions = (slot, names, target) => [
  ...[...names].flatMap(([name, unit]) =>
    fieldOptions(target, unit).map((f) => ({
      text: `${name}.${f.text}`,
      insert: `${name}.${f.insert}`,
    })),
  ),
  ...(slot.right ? [] : [{ text: 'doc', insert: 'doc' }]),
  ...(slot.fields
    ? target.documentFields.map((name) => ({
        text: `doc.${name}`,
        insert: `doc.${fieldName(name)}`,
      }))
    : []),
];

const plain = (words) => words.map((w) => ({ text: w, insert: w }));

/**
 * What can stand at `caret` (a place in the string `src`) in this project
 * (searchTarget), or null:
 *
 *   start, end  the part of `src` an option replaces, `typed` what it says
 *   options     [{ text, insert }], what it reads as and what is written, or
 *   values      which values to ask for
 *   entry       for a value of `entry`, what accepted() needs
 *   resting     nothing is typed where the pattern may as well go on another
 *               way, so no option is chosen before the arrows choose one
 */
export function completionAt(src, caret, target) {
  const at = utf16ToCp(src, caret);
  const before = lexPartial(src.slice(0, caret)).slice(0, -1);
  if (before.at(-1)?.type === TT.COMMENT && before.at(-1).end === at) return null;
  const tokens = before.filter((tok) => tok.type !== TT.COMMENT);
  const names = new Map();
  const slot = openSlot(tokens, names);
  if (!slot) return null;

  // The token the caret is in, or directly before, is replaced whole. A text
  // is one only when each text of its line is closed, or the quote that seems
  // to close it opens the next one.
  const full = lexPartial(src);
  const held = full.find((tok) => tok.end > at && tok.start <= at);
  const reaches =
    isName(held) ||
    (held?.type === TT.STRING && !full.some((tok) => tok.open && tok.line === held.line));
  const answer = (start, typed, more) => ({
    start: cpToUtf16(src, start),
    end: cpToUtf16(src, reaches && !held.open ? held.end : at),
    typed,
    ...more,
  });

  if (slot.kind === 'item') {
    const last = tokens.at(-1);
    const { unit, units } = slot.frame;
    // A sequence is of one unit, and no sentence follows another.
    const offered = (unit ? [unit] : units).filter((u) => target.layers[u]);
    const options = plain(offered.filter((u) => u !== 's' || !unit));
    if (last && last.end === at && !OPENERS.has(last.type)) return null;
    if (last && NEVER_BEFORE_ITEM.has(last.type)) return null;
    return answer(at, '', { options, resting: true });
  }

  const run = tokens.slice(slot.from);
  if (run.length && (run.at(-1).end !== at || !touching(run))) return null;
  if (run.at(-1)?.type === TT.NAME && !run.at(-1).open) return null;
  const start = run[0]?.start ?? at;
  const typed = run.map((tok) => tok.value).join('');

  if (slot.kind === 'value') {
    const values = valuesOf(slot, target);
    if (!values) return null;
    const entry = entryTest(tokens, slot, full, reaches ? held : null);
    const more = {
      values,
      ...(entry && {
        entry: {
          ...entry,
          start: cpToUtf16(src, entry.start),
          end: entry.end === null ? null : cpToUtf16(src, entry.end),
        },
      }),
    };
    const [first] = run;
    if (first?.type === TT.STRING) return first.open ? answer(start, first.value, more) : null;
    // A value typed without its quotes, such as -NEG or 1.SG.
    if (run.some((tok) => [TT.STRING, TT.REGEX, TT.NAME].includes(tok.type))) return null;
    return answer(start, run.map((tok) => tok.text).join(''), more);
  }
  if (slot.kind === 'ref') {
    const [name, dot, field, more] = run;
    if ((name && name.type !== TT.IDENT) || (dot && dot.type !== '.')) return null;
    if ((field && !isName(field)) || more) return null;
    return answer(start, typed, { options: refOptions(slot, names, target) });
  }
  if (run.length > 1 || (run.length && !isName(run[0]))) return null;
  const options = {
    field: () => fieldOptions(target, slot.unit),
    origin: () => plain([PROV.key]),
    state: () => plain(PROV_WORDS),
  }[slot.kind]();
  // The states are five words told apart by how they start.
  return answer(start, typed, { options, fromStart: slot.kind === 'state' });
}

const fold = (s) => s.normalize('NFC').toLowerCase();

/** A value as an option. One entry of several spelled alike has `entry`,
 * { id, number, vocab }, and is found by its number too (byNumber). */
export const valueOption = ({ value, count, entry }) =>
  entry
    ? {
        text: value,
        insert: entryTests({ form: value, id: entry.id }).join(' & '),
        count,
        entry: { ...entry, form: value },
      }
    : { text: value, insert: quote(value), count };

/** What taking an option writes: { start, end, text }, `text` over that part
 * of the pattern. One entry among those spelled alike is its spelling and its
 * id, in parentheses after a `!`, and after `!=` its id alone. */
export function accepted(completion, option) {
  const { start, entry } = completion;
  const end = entry?.end ?? completion.end;
  if (!entry || !option.entry) return { start, end, text: option.insert };
  const { field } = entry;
  if (entry.differs)
    return { start: entry.start, end, text: `${field}.id!=${quote(option.entry.id)}` };
  const text = entryTests(option.entry, field).join(' & ');
  return { start: entry.start, end, text: entry.negated ? `(${text})` : text };
}

/** Whether `typed` is part of an entry's spelling with its number after it, as
 * `ka 1` or `ka1`, and `whole` when it is all of both. A number alone is not:
 * every spelling with several entries has a 1. */
const byNumber = ({ text, entry }, typed) => {
  const number = entry?.number;
  if (!number || number.includes(typed.trim())) return null;
  const names = [`${text} ${number}`, `${text}${number}`].map(fold);
  return names.some((name) => name.includes(typed)) && { whole: names.includes(typed) };
};

/**
 * The options that have what is typed anywhere in them, whatever the case and
 * in the order given, but that a field or another word of the pattern that
 * starts with it comes first, and so does a value that is just that, and after
 * it an entry that is just the spelling and number typed. With `fromStart` only
 * those that start with it. At
 * most `cap`, `more` the number left out. None when the only one is there
 * already.
 */
export function narrowed(completion, options, cap) {
  const typed = fold(completion.typed);
  const fits = options.filter((option) =>
    completion.fromStart
      ? fold(option.text).startsWith(typed)
      : fold(option.text).includes(typed) || byNumber(option, typed),
  );
  if (!completion.values) {
    // Those that start with it first. Stable, so each kind keeps its order.
    const inside = ({ text }) => !fold(text).startsWith(typed);
    fits.sort((a, b) => inside(a) - inside(b));
  } else {
    // Stable, so the others keep their order.
    const just = completion.typed.normalize('NFC');
    const place = (option) =>
      option.text.normalize('NFC') === just ? 0 : byNumber(option, typed)?.whole ? 1 : 2;
    fits.sort((a, b) => place(a) - place(b));
  }
  const done = !completion.values && fits.length === 1 && fits[0].insert === completion.typed;
  return done
    ? { shown: [], more: 0 }
    : { shown: fits.slice(0, cap), more: Math.max(0, fits.length - cap) };
}
