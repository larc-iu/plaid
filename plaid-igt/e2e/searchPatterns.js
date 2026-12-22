// Valid search patterns written at random, over the forms and values of
// searchCorpus.js. Every construct of the language can come out. A draw the
// parser refuses (a sequence that may match nothing, say) is drawn again.

import { FORMS, GENRES, GLOSSES, POS } from './searchCorpus.js';
import { parse } from '../src/search/parser.js';
import { quote } from '../src/search/literals.js';

const FIELDS = {
  s: [['Translation', ['no dog', 'Go']]],
  w: [
    ['form', FORMS],
    ['`Part of Speech`', POS],
    ['entry', ['ka', 'ba']],
  ],
  m: [
    ['form', FORMS],
    ['gloss', GLOSSES],
    ['entry', ['ka', 'kaba']],
  ],
};
const REGEXES = ['/a$/', '/^k/i', '/^-/', '/[vn]/', '/o/', '/k.*b/'];

const write = (rnd, entries) => {
  let names = [];
  const value = (values) => (rnd.chance(0.6) ? quote(rnd.pick(values)) : rnd.pick(REGEXES));
  const test = (unit) => {
    const [field, values] = rnd.pick(FIELDS[unit]);
    if (field === 'entry' && entries.length && rnd.chance(0.4)) {
      const one = rnd.pick(entries);
      const byId = `entry.id${rnd.chance(0.25) ? '!=' : '='}${quote(one.id)}`;
      if (rnd.chance(0.4)) return `(${byId})`;
      // The spelling can be out of date, and can stand after the id.
      const spelled = `entry=${quote(rnd.chance(0.7) ? one.form : rnd.pick(values))}`;
      return `(${(rnd.chance(0.8) ? [spelled, byId] : [byId, spelled]).join(' & ')})`;
    }
    if (rnd.chance(0.15)) return field;
    if (rnd.chance(0.12))
      return `${field}.prov = ${rnd.pick(['human', 'machine', 'contributed', 'verified', 'checked'])}`;
    return `${field}${rnd.chance(0.25) ? '!=' : '='}${value(values)}`;
  };
  const cond = (unit, depth = 0) => {
    const r = rnd.int(0, 9);
    if (depth > 1 || r < 6) return test(unit);
    if (r === 6) return `!${test(unit)}`;
    if (r === 7) return `!(${cond(unit, depth + 1)})`;
    return `(${cond(unit, depth + 1)} ${rnd.pick(['&', '|'])} ${cond(unit, depth + 1)})`;
  };
  const element = (unit, depth, named) => {
    let out = unit;
    if (rnd.chance(0.75) || depth > 2) out += `[${rnd.chance(0.75) ? cond(unit) : ''}]`;
    if (unit !== 'm' && depth < 2 && rnd.chance(depth ? 0.25 : 0.4)) {
      const parts = Array.from({ length: rnd.pick([1, 1, 2]) }, () => part(unit, depth + 1, named));
      out += `{ ${parts.join(', ')} }`;
    }
    return out;
  };
  const item = (unit, depth, named) => {
    let out;
    let canName = named;
    const quantity = rnd.chance(0.2) ? rnd.pick(['?', '*', '+', '{2}', '{1,2}', '{0,1}']) : '';
    if (quantity) canName = canName && ['+', '{2}', '{1,2}'].includes(quantity);
    if (rnd.chance(0.15) && depth < 3)
      out = `( ${sequence(unit, depth + 1, false)} | ${sequence(unit, depth + 1, false)} )`;
    else {
      out = element(unit, depth, canName && !quantity);
      if (canName && rnd.chance(0.5)) {
        const name = `n${names.length + 1}`;
        names.push([name, unit]);
        return `${out}${quantity}@${name}`;
      }
    }
    return out + quantity;
  };
  const sequence = (unit, depth, named) => {
    let out = item(unit, depth, named);
    for (let i = rnd.pick([0, 0, 1, 1, 2]); i > 0; i -= 1)
      out += `${rnd.chance(0.4) ? ' .. ' : ' '}${item(unit, depth, named)}`;
    return out;
  };
  const part = (outer, depth, named) => {
    const unit = outer === 's' ? rnd.pick(['w', 'm']) : 'm';
    if (rnd.chance(0.2)) return `!${element(unit, depth, false)}`;
    if (rnd.chance(0.1)) return `!( ${sequence(unit, depth, false)} )`;
    const first = rnd.chance(0.2) ? '^ ' : '';
    return `${first}${sequence(unit, depth, named)}${rnd.chance(0.2) ? ' $' : ''}`;
  };

  const top = rnd.pick(['s', 'w', 'w', 'm', 'm']);
  let out;
  if (rnd.chance(0.08)) {
    out = `( ${element('w', 0, false)}@n1 | ${element('m', 0, false)}@n1 )`;
    names = [['n1', 'either']];
  } else out = top === 's' ? element('s', 0, true) : sequence(top, 0, true);
  const fieldOf = (unit) =>
    unit === 'either' ? rnd.pick(['form', 'entry']) : rnd.pick(FIELDS[unit])[0];
  const where = [];
  const sameKind = names.filter(([, u]) => u === names[0]?.[1] && u !== 'either');
  if (sameKind.length > 1 && rnd.chance(0.4)) {
    const field = fieldOf(sameKind[0][1]);
    where.push(`${sameKind[0][0]}.${field} ${rnd.pick(['=', '!='])} ${sameKind[1][0]}.${field}`);
  }
  if (rnd.chance(0.12)) where.push(`doc.genre ${rnd.pick(['=', '!='])} ${quote(rnd.pick(GENRES))}`);
  if (rnd.chance(0.08)) where.push(`doc = ${rnd.pick(['"Doc A"', '/b$/i'])}`);
  if (where.length) out += ` where ${where.join(' and ')}`;
  if (names.length && rnd.chance(0.6)) {
    const keys = names.slice(0, rnd.int(1, 2)).map(([n, u]) => `${n}.${fieldOf(u)}`);
    if (rnd.chance(0.2)) keys.push('doc');
    out += ` count by ${keys.join(', ')}`;
  } else if (rnd.chance(0.2)) out += rnd.chance(0.5) ? ' count' : ' count by doc';
  return out;
};

/** `n` valid patterns from `rnd` (seeded). With `entries`, [{ id, form }],
 * some name one of them by its id. */
export const randomPatterns = (rnd, n, entries = []) => {
  const out = [];
  while (out.length < n) {
    const pattern = write(rnd, entries);
    try {
      parse(pattern);
      out.push(pattern);
    } catch (err) {
      if (err.name !== 'SearchPatternError') throw err;
    }
  }
  return out;
};
