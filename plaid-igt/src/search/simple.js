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

/** How a row is joined to the one above, in the order a menu lists them: words
 * directly after each other, morphemes directly after each other in one word or
 * where a word ends and the next begins, later in the same word or later in the
 * same sentence, in one sentence with it, or in a sentence without it. No join
 * leaves open whether morphemes next to each other are of one word. */
const JOINS = Object.freeze(['next', 'same', 'across', 'word', 'later', 'with', 'without']);
/** The ones that a word around the morphemes says. */
const OF_WORDS = ['same', 'across', 'word'];
/** The most rows of a run that are later in the sentence beside ones that are in
 * one word: each doubles the ways the run is written (waysOf). */
const LATER_MAX = 2;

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
 * cannot be written: no sentence follows another, words are not in one word, and
 * morphemes side by side are in one word or in two. Where both units will do, as
 * between two rows that look in the lexicon, the join is one that says so. */
const unitsOfRun = (run) => {
  const joins = joinsOf(run);
  const places = run.rows.map(unitsOf);
  const shared = (list) => list.reduce((a, b) => a.filter((u) => b.includes(u)));
  if (!joins.length) return places[0];
  const either = joins.map((_, i) => shared(places.slice(i, i + 2)).includes('m'));
  if (joins.some((join, i) => (join === 'next' && either[i]) || (join === 'across' && !either[i])))
    return [];
  if (isOfWords(run) && joins.filter((join) => join === 'later').length > LATER_MAX) return [];
  const ruledOut = { s: JOINS, w: ['same', 'word'], m: ['next'] };
  return shared(places).filter((u) => !joins.some((join) => ruledOut[u].includes(join)));
};
const fits = (rows) => runsOf(rows).every((run) => unitsOfRun(run).length);

/** The joins row `i` can have, the other rows as they are. */
export const joinsFor = (rows, i) =>
  JOINS.filter((join) => fits(rows.map((row, k) => (k === i ? { ...row, join } : row))));

/** The join a row under the last starts with: the first it can have. */
export const joinUnder = (rows) => joinsFor(rows, rows.length - 1)[0];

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

const GAPS = { next: ' ', same: ' ', across: ' ', word: ' .. ', later: ' .. ' };

/** The ways a run is written of a unit, one for each list that says whether a row
 * begins another word. Morphemes with a word around them are later in the
 * sentence in a later word or later in the same one, which no one pattern says. */
const waysOf = (run, unit) => {
  if (unit !== 'm' || !isOfWords(run)) return [[]];
  return run.rows.reduce(
    (ways, { join }, i) =>
      ways.flatMap((way) =>
        (i && join === 'later' ? [true, false] : [i > 0 && join === 'across']).map((begins) => [
          ...way,
          begins,
        ]),
      ),
    [[]],
  );
};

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

  // { text, elements } of a run written of `unit`, in one of its ways.
  const writeRun = (run, unit, begins) => {
    const held = unit === 'm' && isOfWords(run);
    let text = '';
    const elements = held ? [[]] : [];
    run.rows.forEach((row, i) => {
      if (begins[i]) {
        text += row.join === 'across' ? ' $ } w{ ^ ' : ' } .. w{ ';
        elements.push([]);
      } else if (i) text += GAPS[row.join];
      text += `${unit}[${test(row)}]${nameOf(row)}`;
      elements.push([rows.indexOf(row)]);
    });
    if (held) text = `w{ ${text} }`;
    if (!run.absent) return { text, elements };
    const alone = held ? !begins.includes(true) : run.rows.length === 1;
    return { text: alone ? `!${text}` : `!( ${text} )`, elements: [] };
  };

  // The parts of a run. A run of entries alone is of words or of morphemes. It
  // is found in any of its ways, and absent in all.
  const partsOf = (run) => {
    const ways = unitsOfRun(run).flatMap((unit) =>
      waysOf(run, unit).map((begins) => writeRun(run, unit, begins)),
    );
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
