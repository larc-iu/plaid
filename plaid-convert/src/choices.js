// The choices an import asks a person, as plain data, and the reading of a
// person's answers back. Every format describes its choices in the one shape
// below, `describe` hands them out, and `convert` takes the same object back
// with values changed. This is the contract a page renders (phase 5).
//
// A choice:
//
//   { type, label, value, ...per type }
//
//   text    value is a string. `required: true` refuses a blank one, `name:
//           true` says it names something, so core's rule for names holds,
//           `nullable: true` lets null stand for `placeholder` (a default that
//           follows another choice, such as a lexicon named after the project).
//   bool    value is true or false.
//   number  value is a whole number from `min` to `max`.
//   one     value is the `value` of one of `options` ([{value, label}]).
//   some    value is a list of option values, each once. `min` is the fewest.
//   each    one answer per item of `items` ([{key, label, options?, about?,
//           also?}]), value an object by item key: one of the item's options
//           where it has them, else a string. A given value may name only
//           some keys, and the rest keep theirs. `also` lists other names an
//           answer may give an item by: a name that is no key and is `also`
//           of one item is that item's, of two or more is refused. Of two
//           answers for one item a null is none, and two others that
//           differ are refused. `about` is what the suggestion for the
//           item rests on, to show beside it. `name: true` holds each answer
//           to core's rule for names, as for a text.
//
// `value` is what the conversion uses now: the screen's own suggestion where
// nobody changed it. A format reads its choices in a fixed order, and a choice
// whose answer changes the suggestions of the ones after it (the tier picked
// for the sentences of a TextGrid, the row a table starts at) changes them
// before they are read. Each answer given holds in the end, or is refused: an
// answer the value already holds changes nothing, which is why the whole
// structure `describe` returned goes back as it is. Answers are applied in
// the order of the items, never in the order of an object's keys.

import { nameProblem } from './served/limits.js';
import { FormatError, formatMessage } from './messages.js';

/** A choice refused, with a message fit to show the person. */
export class ChoiceError extends FormatError {
  // Named, so that a page can tell it from a failure once it has crossed
  // from a worker (inWorker.js makes its own ChoiceError of the same name).
  name = 'ChoiceError';
}

const shown = (v) => JSON.stringify(v);
const own = (o, k) => Object.hasOwn(o, k);

/** A value checked against its choice, or a ChoiceError naming what is wrong. */
function check(id, spec, value) {
  const fail = (why) => {
    throw new ChoiceError(`Choice "${id}": ${why}`);
  };
  const isOption = (options, v) => options.some((o) => o.value === v);
  const optionList = (options) => options.map((o) => shown(o.value)).join(', ');
  switch (spec.type) {
    case 'text':
      if (value === null && spec.nullable) return value;
      if (typeof value !== 'string') fail(`${shown(value)} is not text.`);
      if (spec.required && !value.trim()) fail('it may not be blank.');
      return value;
    case 'bool':
      if (typeof value !== 'boolean') fail(`${shown(value)} is not true or false.`);
      return value;
    case 'number':
      if (!Number.isInteger(value) || value < spec.min || value > spec.max) {
        fail(`${shown(value)} is not a whole number from ${spec.min} to ${spec.max}.`);
      }
      return value;
    case 'one':
      if (!isOption(spec.options, value)) {
        fail(`${shown(value)} is not one of ${optionList(spec.options)}.`);
      }
      return value;
    case 'some': {
      if (!Array.isArray(value)) fail(`${shown(value)} is not a list.`);
      for (const v of value) {
        if (!isOption(spec.options, v))
          fail(`${shown(v)} is not one of ${optionList(spec.options)}.`);
      }
      if (new Set(value).size !== value.length) fail('a value is listed twice.');
      if (spec.min && value.length < spec.min) fail(`choose at least ${spec.min}.`);
      return value;
    }
    case 'each': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        fail(`${shown(value)} is not an object of answers by key.`);
      }
      const items = new Map(spec.items.map((i) => [i.key, i]));
      const also = new Map();
      for (const i of spec.items)
        for (const a of i.also ?? []) also.set(a, [...(also.get(a) ?? []), i]);
      const out = {};
      for (const [key, v] of Object.entries(value)) {
        let item = own(value, key) && items.get(key);
        if (!item && also.get(key)?.length > 1)
          fail(
            `${shown(key)} could be any of ${also
              .get(key)
              .map((i) => shown(i.key))
              .join(', ')}: give one of them.`,
          );
        if (!item) item = also.get(key)?.[0];
        if (!item)
          fail(`there is no ${shown(key)} (there are ${[...items.keys()].map(shown).join(', ')}).`);
        // Two answers for one item: a null is none, two others must agree.
        if (own(out, item.key) && out[item.key] != null && v != null && out[item.key] !== v)
          fail(`${shown(item.key)} is given two answers.`);
        if (!own(out, item.key) || out[item.key] == null) out[item.key] = v;
        if (item.options) {
          if (!isOption(item.options, v)) {
            fail(`${shown(v)} for ${shown(key)} is not one of ${optionList(item.options)}.`);
          }
        } else if (typeof v !== 'string') {
          fail(`${shown(v)} for ${shown(key)} is not text.`);
        }
      }
      return out;
    }
    default:
      throw new Error(`a choice of unknown type ${spec.type}`);
  }
}

/**
 * The reading of one set of answers against one format's choices. `given`
 * is `{id: {value}}`, as `describe` hands choices out (any other key of an
 * entry is ignored). Refuses an id the format does not have.
 */
export class Answers {
  constructor(from, given = {}) {
    if (!given || typeof given !== 'object' || Array.isArray(given)) {
      throw new ChoiceError('The choices are not an object of choices by name.');
    }
    this.from = from;
    this.input = given;
    this.described = {};
    // What the answers leave the import without, as `describe`'s problems.
    this.problems = [];
  }

  /** The answer given for `id`, checked, or undefined when none was given. */
  answer(id, spec) {
    const raw = this.raw(id);
    return raw === undefined ? undefined : check(id, spec, raw);
  }

  /** The value given for `id`, unchecked against its options, or undefined. */
  raw(id) {
    if (!own(this.input, id)) return undefined;
    const entry = this.input[id];
    if (!entry || typeof entry !== 'object' || !own(entry, 'value')) {
      throw new ChoiceError(`Choice "${id}": give it as {"value": ...}.`);
    }
    return entry.value;
  }

  /** Report a name core would refuse as a problem of choice `id`. */
  checkName(id, value, item = null) {
    const p = typeof value === 'string' ? nameProblem(value.trim()) : null;
    if (p && value.trim()) {
      this.problems.push(`Choice "${id}"${item === null ? '' : ` for ${shown(item)}`}: ${p}.`);
    }
  }

  /**
   * Describe choice `id` (its `value` the suggestion) and return the value
   * to use: the answer given, else the suggestion. An `each` answer is laid
   * over the suggestion key by key.
   */
  take(id, spec) {
    const given = this.answer(id, spec);
    const value =
      given === undefined ? spec.value : spec.type === 'each' ? { ...spec.value, ...given } : given;
    this.described[id] = { ...spec, value };
    if (spec.required && typeof value === 'string' && !value.trim()) {
      this.problems.push(`Give choice "${id}" (${formatMessage(spec.label)}) a value.`);
    }
    this.checkNames(id, spec, value);
    return value;
  }

  checkNames(id, spec, value) {
    if (!spec.name) return;
    if (spec.type === 'each') for (const [k, v] of Object.entries(value)) this.checkName(id, v, k);
    else this.checkName(id, value);
  }

  /**
   * Every answer given for an `each`, `{key: value}`, checked, for a format
   * that applies them in turn. The choice is described with its suggestion
   * until `settle` says what came of them.
   */
  given(id, spec) {
    const given = this.answer(id, spec) ?? {};
    this.described[id] = { ...spec };
    return given;
  }

  /** Set what a choice described by `changes` holds once its changes are made. */
  settle(id, value) {
    this.described[id] = { ...this.described[id], value };
    this.checkNames(id, this.described[id], value);
  }

  /** The choices described, refusing any answer given for a choice this format does not have. */
  finish() {
    const unknown = Object.keys(this.input).filter((id) => !own(this.described, id));
    if (unknown.length) {
      throw new ChoiceError(
        `${this.from} has no choice ${unknown.map(shown).join(', ')}. Its choices: ${Object.keys(
          this.described,
        ).join(', ')}.`,
      );
    }
    return this.described;
  }
}
