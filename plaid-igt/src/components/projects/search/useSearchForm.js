import { useState } from 'react';
import { formPattern, joinsFor, settledJoins } from '@/search/index.js';
import { MATCH_TYPES } from './searchQueries.js';

/** A form's rows as an address or a saved search keeps them, each place by its
 * id, or null for none. The entries are there when a row has one, '' for a row
 * with none. */
export const keptRows = (rows) =>
  rows?.map(({ text, matchType, domain, join, entry }, i) => ({
    text,
    match: matchType,
    in: domain.id,
    ...(i ? { join } : {}),
    ...(rows.some((row) => row.entry) ? { entry: entry ?? '' } : {}),
  })) ?? null;

/** The rows kept so, or [] when they are none that can be read. */
export const rowsOf = (kept, domains) => {
  const rows = (kept ?? []).map(({ text, match, in: place, join, entry }, i) => ({
    text,
    matchType: MATCH_TYPES.find((m) => m.id === match)?.id,
    domain: domains.find((d) => d.id === place),
    join: i ? join : null,
    ...(entry ? { entry } : {}),
  }));
  const whole = rows.every(
    (row, i) => row.matchType && row.domain && (!i || joinsFor(rows, i).includes(row.join)),
  );
  return whole ? rows : [];
};

// An address keeps the rows as repeated keys, one value a row and the joins
// from the second row on.
const KEYS = ['text', 'match', 'in', 'join', 'entry'];

/** The rows an address holds, or [] when it holds none that can be read. */
export const rowsIn = (params, domains) => {
  const [texts, matches, places, joins, entries] = KEYS.map((key) => params.getAll(key));
  return rowsOf(
    texts.map((text, i) => ({
      text,
      match: matches[i],
      in: places[i],
      join: joins[i - 1],
      entry: entries[i],
    })),
    domains,
  );
};

/** Puts kept rows in an address, or takes them out for none. */
export const putRows = (params, kept) => {
  for (const key of KEYS) params.delete(key);
  for (const row of kept ?? [])
    for (const key of KEYS) if (row[key] !== undefined) params.append(key, row[key]);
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
