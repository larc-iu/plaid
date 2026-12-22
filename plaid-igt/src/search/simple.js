// The simple form: rows of one text, one way to match it and one place to
// look, each joined to the row above, written as a pattern. It never reads a
// pattern back: a search it wrote is known again by its rows, and by writing
// them again.
//
// A row is { text, matchType, domain, join }: matchType one of MATCH_TYPES,
// domain one of searchDomains and join one of JOINS (below), which the first row has
// no use for. A row that looks in the lexicon for exactly one entry of several
// spelled alike has `entry`, its id.

import { entryTests, fieldName, quote, regexLiteral } from './literals.js';
import { escapeJsRegex } from '../../../plaid-ui/src/lib/jsRegex.js';

/** How a row is joined to the one above: directly after it, morphemes in the
 * same word, directly after it where a word ends and the next begins, later in
 * the same word or later in the same sentence, in one sentence with it, or in a
 * sentence without it. */
const JOINS = Object.freeze(['next', 'across', 'word', 'later', 'with', 'without']);
/** The ones that a word around the morphemes says. */
const OF_WORDS = ['across', 'word'];

/** The most rows a form takes for each of its two outputs. Whatever the rows
 * are, that many are less than core refuses as too large (compile.js). */
export const ROWS_MAX = Object.freeze({ hits: 15, values: 5 });

const UNIT_OF_SCOPE = { word: 'w', morpheme: 'm', sentence: 's' };

const VALUES = {
  exact: (text) => quote(text),
  regex: (text) => regexLiteral(text),
  contains: (text) => regexLiteral(escapeJsRegex(text), true),
};

/** The units a place to look is on. Entries are linked to words and to
 * morphemes, and both are found. */
const UNITS = {
  token: () => ['w'],
  morpheme: () => ['m'],
  span: ({ scope }) => [UNIT_OF_SCOPE[scope]],
  lexicon: ({ units }) => units,
};
const unitsOf = ({ domain }) => UNITS[domain.kind](domain);

const FIELDS = {
  token: () => 'form',
  morpheme: () => 'form',
  span: ({ field }) => fieldName(field),
  lexicon: () => 'entry',
};
const fieldOf = ({ domain }) => FIELDS[domain.kind](domain);

/** The fields a place to look stands for, as completionValues.js asks for
 * their values. */
export const placeFields = (domain) =>
  unitsOf({ domain }).map((unit) => ({ unit, field: fieldOf({ domain }) }));

/** The rows in runs, one after another in the sentence. */
const runsOf = (rows) => {
  const runs = [];
  rows.forEach((row, i) => {
    if (i === 0 || row.join === 'with' || row.join === 'without')
      runs.push({ rows: [row], absent: i > 0 && row.join === 'without' });
    else runs.at(-1).rows.push(row);
  });
  return runs;
};
const joinsOf = (run) => run.rows.slice(1).map((row) => row.join);
const isOfWords = (run) => joinsOf(run).some((join) => OF_WORDS.includes(join));

/** The units a run can be of, all its rows of the same one. None when it
 * cannot be written: no sentence follows another, and a run that says where its
 * words begin and end is of morphemes, each in a word that is known. */
const unitsOfRun = (run) => {
  const joins = joinsOf(run);
  const units = run.rows.map(unitsOf).reduce((a, b) => a.filter((u) => b.includes(u)));
  if (!joins.length) return units;
  if (!isOfWords(run)) return units.filter((u) => u !== 's');
  return joins.includes('later') ? [] : units.filter((u) => u === 'm');
};
const fits = (rows) => runsOf(rows).every((run) => unitsOfRun(run).length);

/** The joins row `i` can have, the other rows as they are. */
export const joinsFor = (rows, i) =>
  JOINS.filter((join) => fits(rows.map((row, k) => (k === i ? { ...row, join } : row))));

/** The rows with each join that cannot stand made "in the same sentence",
 * which always can. */
export const settledJoins = (rows) =>
  rows.reduce((done, row) => {
    const next = [...done, row];
    return fits(next) ? next : [...done, { ...row, join: 'with' }];
  }, []);

/** The rows whose values the frequencies count, with the name each has in the
 * pattern: every row but those absent from the sentence. */
const countedRows = (rows) => {
  const counted = [];
  let ofSentence = null;
  const add = (row) => {
    let name = String.fromCharCode(97 + new Set(counted.map((c) => c.name)).size);
    // Conditions on the sentence are all on the one sentence.
    if (unitsOf(row)[0] === 's') name = ofSentence ??= name;
    const key = `${name}.${fieldOf(row)}`;
    counted.push({ row, name, key });
  };
  for (const run of runsOf(rows)) if (!run.absent) run.rows.forEach(add);
  return counted;
};

/** The places counted by the frequencies of the rows, one for each column. */
export const countedPlaces = (rows) => {
  const byKey = new Map(countedRows(rows).map(({ key, row }) => [key, row.domain]));
  return [...byKey.values()];
};

const GAPS = { next: ' ', word: ' .. ', later: ' .. ', across: ' $ } w{ ^ ' };

// { pattern, elements } for the rows, `elements` as formElements gives them.
const written = (rows, values) => {
  const runs = runsOf(rows);
  const counted = values ? countedRows(rows) : [];
  const nameOf = (row) => {
    const own = counted.find((c) => c.row === row);
    return own ? `@${own.name}` : '';
  };
  const test = (row) =>
    row.entry && row.matchType === 'exact' && row.domain.kind === 'lexicon'
      ? entryTests({ form: row.text, id: row.entry }).join(' & ')
      : `${fieldOf(row)}=${VALUES[row.matchType](row.text)}`;

  // { text, elements } of a run written of `unit`. Morphemes side by side are
  // in one word by themselves.
  const writeRun = (run, unit) => {
    const ofWords = isOfWords(run);
    let text = '';
    const elements = ofWords ? [[]] : [];
    run.rows.forEach((row, i) => {
      if (i) text += GAPS[row.join];
      if (i && row.join === 'across') elements.push([]);
      text += `${unit}[${test(row)}]${nameOf(row)}`;
      elements.push([rows.indexOf(row)]);
    });
    if (ofWords) text = `w{ ${text} }`;
    if (!run.absent) return { text, elements };
    const alone = run.rows.length === 1 || (ofWords && !joinsOf(run).includes('across'));
    return { text: alone ? `!${text}` : `!( ${text} )`, elements: [] };
  };

  // The parts of a run. A run of entries alone is of words or of morphemes:
  // found as either, and absent as both.
  const partsOf = (run) => {
    const ways = unitsOfRun(run).map((unit) => writeRun(run, unit));
    if (run.absent || ways.length === 1) return ways;
    return [
      {
        text: `( ${ways.map((way) => way.text).join(' | ')} )`,
        elements: ways.flatMap((way) => way.elements),
      },
    ];
  };

  const whole = () => {
    const isCondition = (run) => unitsOfRun(run)[0] === 's';
    const conditions = runs.filter(isCondition);
    const parts = runs.filter((run) => !isCondition(run)).flatMap(partsOf);
    if (!conditions.length && parts.length === 1) return parts[0];
    const tests = conditions.map((run) =>
      run.absent ? `!(${test(run.rows[0])})` : test(run.rows[0]),
    );
    const positive = conditions.filter((run) => !run.absent).map((run) => run.rows[0]);
    return {
      text: [
        's',
        tests.length ? `[${tests.join(' & ')}]` : '',
        parts.length ? `{ ${parts.map((part) => part.text).join(', ')} }` : '',
        positive.length ? nameOf(positive[0]) : '',
      ].join(''),
      elements: [
        positive.map((row) => rows.indexOf(row)),
        ...parts.flatMap((part) => part.elements),
      ],
    };
  };

  const { text: pattern, elements } = whole();
  const keys = [...new Set(counted.map((c) => c.key))];
  return {
    pattern: keys.length ? `${pattern} count by ${keys.join(', ')}` : pattern,
    elements,
  };
};

/**
 * The pattern for the rows. `values` asks for the values the rows take
 * together and how often each occurs, rather than for the hits.
 */
export const formPattern = (rows, { values = false } = {}) => written(rows, values).pattern;

/** For each element of that pattern (`elements` of its plan, compile.js), the
 * rows that wrote it, by index: none for a word or a sentence that is only
 * around others, and several for a sentence with a row for each condition. */
export const formElements = (rows) => written(rows, false).elements;

/** The pattern for a single row. */
export const simplePattern = (row) => formPattern([row]);

/** The form that wrote `pattern` from `rows`, { rows, values }, or null when
 * they write another. */
export const formOf = (pattern, rows) => {
  for (const values of [false, true])
    if (rows.length && fits(rows) && formPattern(rows, { values }) === pattern)
      return { rows, values };
  return null;
};
