import { useState } from 'react';
import { formPattern, joinsFor, settledJoins } from '@/search/index.js';
import { MATCH_TYPES } from './searchQueries.js';

// The address keeps a form's rows as repeated keys, one value a row and the
// joins from the second row on.
const KEYS = ['text', 'match', 'in', 'join'];

/** The rows an address holds, or [] when it holds none that can be read. */
export const rowsIn = (params, domains) => {
  const [texts, matches, places, joins] = KEYS.map((key) => params.getAll(key));
  const rows = texts.map((text, i) => ({
    text,
    matchType: MATCH_TYPES.find((m) => m.id === matches[i])?.id,
    domain: domains.find((d) => d.id === places[i]),
    join: i ? joins[i - 1] : null,
  }));
  const whole = rows.every(
    (row, i) => row.matchType && row.domain && (!i || joinsFor(rows, i).includes(row.join)),
  );
  return whole ? rows : [];
};

/** Puts a form's rows in an address, or takes them out for null. */
export const putRows = (params, rows) => {
  for (const key of KEYS) params.delete(key);
  (rows ?? []).forEach((row, i) => {
    params.append('text', row.text);
    params.append('match', row.matchType);
    params.append('in', row.domain.id);
    if (i) params.append('join', row.join);
  });
};

/**
 * The state of the Search tab's form over `domains` (searchDomains): its rows
 * (src/search/simple.js), always one or more. `written(values)` is the pattern
 * for them (formPattern), '' while a row has no text. It does not read a
 * pattern back. It starts with one empty row, or with `opened`, the rows that
 * wrote one (formOf), and `show(rows)` fills it in with others, or with one
 * empty row for null.
 */
export const useSearchForm = (domains, opened = null) => {
  // A row holds its place by id, since the project is read again under it.
  const held = (row) => ({ ...row, domain: undefined, domainId: row.domain?.id });
  const placed = (row) => ({
    ...row,
    domain: domains.find((d) => d.id === row.domainId) ?? domains[0],
  });
  const empty = (like) => ({
    text: '',
    matchType: like?.matchType ?? 'contains',
    domain: like?.domain ?? domains[0],
    join: null,
  });
  const [kept, setKept] = useState(() => (opened ?? [empty()]).map(held));
  const rows = kept.map(placed);
  const keep = (next) => setKept((domains.length ? settledJoins(next) : next).map(held));
  const filled = rows.every((row) => row.text.trim() && row.domain);
  return {
    domains,
    rows,
    filled,
    written: (values = false) => (filled ? formPattern(rows, { values }) : ''),
    set: (i, change) => keep(rows.map((row, k) => (k === i ? { ...row, ...change } : row))),
    /** A row under the last, for the same place. */
    add: () => keep([...rows, { ...empty(rows.at(-1)), join: 'next' }]),
    remove: (i) => keep(rows.filter((_, k) => k !== i)),
    show: (next) => keep(next ?? [empty(rows[0])]),
  };
};
