// The choices an import asks a person, as plain data, and the reading of a
// person's answers back. Every format describes its choices in the one shape
// below, `describe` hands them out, and `convert` takes the same object back
// with values changed. This is the contract a page renders (phase 5).
//
// A choice:
//
//   { type, label, value, ...per type }
//
//   text    value is a string. `required: true` refuses a blank one,
//           `nullable: true` lets null stand for `placeholder` (a default that
//           follows another choice, such as a lexicon named after the project).
//   bool    value is true or false.
//   number  value is a whole number from `min` to `max`.
//   one     value is the `value` of one of `options` ([{value, label}]).
//   some    value is a list of option values, each once. `min` is the fewest.
//   each    one answer per item of `items` ([{key, label, options?, about?}]),
//           value an object by item key: one of the item's options where it
//           has them, else a string. A given value may name only some keys,
//           and the rest keep theirs. `about` is what the suggestion for the
//           item rests on, to show beside it.
//
// `value` is what the conversion uses now: the screen's own suggestion where
// nobody changed it. A format reads its choices in a fixed order, and a choice
// whose answer changes the suggestions of the ones after it (the tier picked
// for the sentences of a TextGrid, the row a table starts at) changes them
// before they are read. An `each` entry or a `one` given the value it already
// holds changes nothing.

/** A choice refused, with a message fit to show the person. */
export class ChoiceError extends Error {}

const shown = (v) => JSON.stringify(v);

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
      for (const [key, v] of Object.entries(value)) {
        const item = items.get(key);
        if (!item)
          fail(`there is no ${shown(key)} (there are ${[...items.keys()].map(shown).join(', ')}).`);
        if (item.options) {
          if (!isOption(item.options, v)) {
            fail(`${shown(v)} for ${shown(key)} is not one of ${optionList(item.options)}.`);
          }
        } else if (typeof v !== 'string') {
          fail(`${shown(v)} for ${shown(key)} is not text.`);
        }
      }
      return value;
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
    this.given = given;
    this.described = {};
    // What the answers leave the import without, as `describe`'s problems.
    this.problems = [];
  }

  /** The answer given for `id`, checked, or undefined when none was given. */
  answer(id, spec) {
    if (!(id in this.given)) return undefined;
    const entry = this.given[id];
    if (!entry || typeof entry !== 'object' || !('value' in entry)) {
      throw new ChoiceError(`Choice "${id}": give it as {"value": ...}.`);
    }
    return check(id, spec, entry.value);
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
      this.problems.push(`Give choice "${id}" (${spec.label}) a value.`);
    }
    return value;
  }

  /**
   * The keys of an `each` answer that differ from the suggestion, `{key:
   * value}`, for a format that applies each change in turn. The choice is
   * described with its suggestion until `settle` says what came of them.
   */
  changes(id, spec) {
    const given = this.answer(id, spec) ?? {};
    this.described[id] = { ...spec };
    return Object.fromEntries(Object.entries(given).filter(([k, v]) => spec.value[k] !== v));
  }

  /** Set what a choice described by `changes` holds once its changes are made. */
  settle(id, value) {
    this.described[id] = { ...this.described[id], value };
  }

  /** The choices described, refusing any answer given for a choice this format does not have. */
  finish() {
    const unknown = Object.keys(this.given).filter((id) => !(id in this.described));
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
