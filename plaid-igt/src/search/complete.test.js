import { describe, expect, it } from 'vitest';
import { accepted, completionAt, narrowed, valueOption } from './index.js';
import { lexPartial } from './lexer.js';

const target = {
  layers: { s: 'S', w: 'W', m: 'M' },
  fields: {
    s: [{ id: 't', name: 'Translation' }],
    w: [{ id: 'p', name: 'pos' }],
    m: [
      { id: 'g', name: 'gloss' },
      { id: 'e', name: 'Gloss (en)' },
      { id: 'f', name: 'form' },
    ],
  },
  lexicon: true,
  documentFields: ['Genre', 'Year made'],
};
// `|` is the caret, so an "or" is written `¦`.
const at = (marked, project = target) => {
  const caret = marked.indexOf('|');
  const src = marked.replace('|', '').replaceAll('¦', '|');
  const c = completionAt(src, caret, project);
  return c && { ...c, replaces: src.slice(c.start, c.end) };
};
const offered = (marked, project) => {
  const c = at(marked, project);
  return c?.options ? narrowed(c, c.options, 50).shown.map((o) => o.insert) : c;
};
const MORPHEME = ['gloss', '`Gloss (en)`', '`form`', 'form', 'entry'];

describe('what is offered at the caret', () => {
  it('offers the units an item can be', () => {
    for (const p of ['|', '( |', 'let A = /x/\n|']) expect(offered(p)).toEqual(['s', 'w', 'm']);
    expect(offered('s{|')).toEqual(['w', 'm']);
    expect(offered('s{ w[pos], |')).toEqual(['w', 'm']);
    expect(offered('w{ !|')).toEqual(['m']);
    // A sequence is of one unit.
    expect(offered('s{ m[] .. |')).toEqual(['m']);
    expect(offered('w{ m[] }@a |')).toEqual(['w']);
    expect(offered('m[gloss]{2} |')).toEqual(['m']);
    expect(offered('s[] |')).toEqual([]);
    expect(offered('|', { ...target, layers: { ...target.layers, m: null } })).toEqual(['s', 'w']);
  });

  it('chooses no unit until the arrows do', () => {
    expect(at('w[] |').resting).toBe(true);
    expect(at('w[|').resting).toBeUndefined();
  });

  it('offers nothing where no item starts', () => {
    for (const p of ['w|', 'w[]|', 'w[]@|', 'w[]@a|', 'w[] $ |', 'w{2|', 'let |', 'let A = |'])
      expect(at(p)).toBeNull();
    for (const p of ['# a w[|', 'w[form=/x|', 'w[form="x"|', 'w[pos |', 'm[`gloss`|', 'm[nope=|'])
      expect(at(p)).toBeNull();
  });

  it('offers the fields of the unit, the project’s first', () => {
    for (const p of ['m[|', 'm[gloss & |', 'm[gloss="a" ¦ |', 'm[!|', 'm[(|', 'w{ m[] .. m[|'])
      expect(offered(p)).toEqual(MORPHEME);
    expect(offered('w{ m[] } w[|')).toEqual(['pos', 'form', 'entry']);
    expect(offered('s[|')).toEqual(['Translation']);
    expect(offered('w[|', { ...target, lexicon: false })).toEqual(['pos', 'form']);
  });

  it('narrows a field by its start, and stops when it is there', () => {
    expect(offered('m[GL|')).toEqual(['gloss', '`Gloss (en)`']);
    expect(offered('m[`Gloss (|')).toEqual(['`Gloss (en)`']);
    expect(offered('m[entry|')).toEqual([]);
    // By any part of the name, one that starts with it first.
    const named = {
      m: [
        { id: 'a', name: 'Gloss (en)' },
        { id: 'b', name: 'English' },
      ],
    };
    expect(offered('m[en|', { ...target, fields: { ...target.fields, ...named } })).toEqual([
      'English',
      'entry',
      '`Gloss (en)`',
    ]);
    expect(at('m[gl|oss="x"]').replaces).toBe('gloss');
    expect(at('m[`Gl|').replaces).toBe('`Gl');
  });

  it('offers the states of a field', () => {
    expect(offered('m[gloss.|')).toEqual(['prov']);
    const states = ['human', 'machine', 'contributed', 'verified', 'checked'];
    expect(offered('m[gloss.prov = |')).toEqual(states);
    expect(offered('m[gloss.prov=c|')).toEqual(['contributed', 'checked']);
    expect(at('m[gloss.nope=|')).toBeNull();
  });

  it('asks for the values of the field', () => {
    expect(at('m[gloss=|').values).toEqual({ unit: 'm', field: 'gloss' });
    expect(at('m[GLOSS != |').values).toEqual({ unit: 'm', field: 'gloss' });
    expect(at('m[`gloss (EN)`="|').values).toEqual({ unit: 'm', field: '`Gloss (en)`' });
    expect(at('m[form=|').values.field).toBe('form');
    expect(at('m[`form`=|').values.field).toBe('`form`');
    expect(at('w[pos="v" & entry=|').values).toEqual({ unit: 'w', field: 'entry' });
    expect(at('s{ w[pos="v"] .. w[(pos ¦ pos=|').values).toEqual({ unit: 'w', field: 'pos' });
  });

  it('reads what is typed of a value, with its quote or without', () => {
    const typed = (p) => {
      const c = at(p);
      return [c.typed, c.replaces];
    };
    expect(typed('m[gloss="a \\"b|')).toEqual(['a "b', '"a \\"b']);
    expect(typed('m[gloss=-NEG|')).toEqual(['-NEG', '-NEG']);
    expect(typed('m[gloss=1.S|')).toEqual(['1.S', '1.S']);
    expect(typed('m[form="𐤀𐤁|"]')).toEqual(['𐤀𐤁', '"𐤀𐤁"']);
    // A closed text is replaced whole, and an open one never takes the quote
    // of the next.
    expect(typed('m[gloss="N|EG"]')).toEqual(['N', '"NEG"']);
    expect(typed('w{ m[gloss="N|] m[gloss="PST"] }')).toEqual(['N', '"N']);
    expect(typed('m[gloss="N|\n]')).toEqual(['N', '"N']);
  });

  it('offers the names given and their fields', () => {
    const p = 'w{ m[]@a } w[]@b ';
    const a = MORPHEME.map((f) => `a.${f}`);
    const b = ['b.pos', 'b.form', 'b.entry'];
    expect(offered(`${p}count by |`)).toEqual([...a, ...b, 'doc']);
    expect(offered(`${p}count by a.form, b.|`)).toEqual(b);
    expect(offered(`${p}count by a.\`Gl|`)).toEqual(['a.gloss', 'a.`Gloss (en)`']);
    const documents = ['doc', 'doc.Genre', 'doc.`Year made`'];
    expect(offered(`${p}where |`)).toEqual([...a, ...b, ...documents]);
    expect(offered(`${p}where a.form = |`)).toEqual([...a, ...b]);
    expect(offered(`${p}where a.form = b.form and doc|`)).toEqual(documents);
    expect(offered(`${p}where a.form = b.form count by b.p|`)).toEqual(['b.pos']);
    expect(at(`${p}where a.form = b.form |`)).toBeNull();
    expect(at(`${p}count |`)).toBeNull();
  });

  it('offers the fields and the values of documents', () => {
    expect(offered('w[] where doc.|')).toEqual(['doc.Genre', 'doc.`Year made`']);
    expect(at('w[] where doc = "St|').values).toEqual({ document: null });
    expect(at('w[] where doc.genre != |').values).toEqual({ document: 'Genre' });
    expect(at('w[] where doc.nope = |')).toBeNull();
  });
});

describe('the values offered', () => {
  const list = [
    { value: '-NEG', count: 9 },
    { value: 'say "no"\\', count: 5 },
    { value: 'שלום', count: 2 },
    { value: 'neg.x', count: 1 },
  ].map(valueOption);
  const typing = (typed, cap = 50) => narrowed({ typed, values: {} }, list, cap);

  it('keeps those with what is typed in them, in their order', () => {
    expect(typing('NEG').shown.map((o) => o.text)).toEqual(['-NEG', 'neg.x']);
    expect(typing('לו').shown.map((o) => o.insert)).toEqual(['"שלום"']);
  });
  it('puts the value that is exactly what is typed first, whatever the cap', () => {
    const forms = ['Ka', 'kaba', 'ka', 'e\u0301', 'E\u0301'].map((value, i) =>
      valueOption({ value, count: 80 - i }),
    );
    const first = (typed, cap = 50) =>
      narrowed({ typed, values: {} }, forms, cap).shown.map((o) => o.text);
    expect(first('ka')).toEqual(['ka', 'Ka', 'kaba']);
    expect(first('ka', 1)).toEqual(['ka']);
    expect(first('Ka')).toEqual(['Ka', 'kaba', 'ka']);
    expect(first('KA')).toEqual(['Ka', 'kaba', 'ka']);
    // The same text spelled another way is the same value to a search.
    expect(first('\u00c9')).toEqual(['E\u0301', 'e\u0301']);
  });
  it('writes a value with its quotes and escapes', () => {
    expect(typing('say').shown[0].insert).toBe('"say \\"no\\"\\\\"');
  });
  it('stops at the cap and counts the rest', () => {
    expect(typing('', 3)).toMatchObject({ shown: { length: 3 }, more: 1 });
  });
});

describe('one entry of several spelled alike', () => {
  const options = [
    { value: 'ka', count: 9 },
    { value: 'ka', count: 5, entry: { id: 'E1', number: '1', vocab: null } },
    { value: 'ka', count: 4, entry: { id: 'E2', number: '2.1', vocab: null } },
    { value: 'kaba', count: 2 },
  ].map(valueOption);
  // The pattern once row `i` of those left by what is typed is taken.
  const taking = (marked, i = 0) => {
    const c = at(marked);
    const src = marked.replace('|', '').replaceAll('¦', '|');
    const { start, end, text } = accepted(c, narrowed(c, options, 50).shown[i]);
    return src.slice(0, start) + text + src.slice(end);
  };
  const left = (typed) =>
    narrowed({ typed, values: {} }, options, 50).shown.map((o) => o.entry?.id ?? o.text);

  it('is found by its spelling and by its number, the spelling itself first', () => {
    expect(left('ka')).toEqual(['ka', 'E1', 'E2', 'kaba']);
    expect(left('ka 1')).toEqual(['E1']);
    expect(left('ka1')).toEqual(['E1']);
    expect(left('KA 2')).toEqual(['E2']);
    expect(left('ka 2.1')).toEqual(['E2']);
    expect(left('2.1')).toEqual([]);
    expect(left('ka 3')).toEqual([]);
  });
  it('is written with its spelling and its id', () => {
    const one = 'entry="ka" & entry.id="E1"';
    expect(taking('m[entry=|', 1)).toBe(`m[${one}`);
    expect(taking('m[entry="ka 1|')).toBe(`m[${one}`);
    expect(taking('m[gloss="x" & entry=ka1| & form]')).toBe(`m[gloss="x" & ${one} & form]`);
    expect(taking('w[Entry = ka1|]')).toBe('w[Entry="ka" & Entry.id="E1"]');
  });
  it('is held together after a !, and named by its id alone after !=', () => {
    expect(taking('m[!entry=ka1|]')).toBe('m[!(entry="ka" & entry.id="E1")]');
    expect(taking('m[!(entry=ka1|)]')).toBe('m[!(entry="ka" & entry.id="E1")]');
    expect(taking('m[entry!=ka1|]')).toBe('m[entry.id!="E1"]');
  });
  it('never hides a value spelled as another and its number', () => {
    const list = [
      { value: 'ka', count: 9 },
      { value: 'ka', count: 9, entry: { id: 'E1', number: '1' } },
      { value: '1SG', count: 3 },
      { value: 'ka1', count: 1 },
      { value: 'ka1x', count: 1 },
    ].map(valueOption);
    const typing = (typed) =>
      narrowed({ typed, values: {} }, list, 50).shown.map((o) => o.entry?.id ?? o.text);
    expect(typing('ka1')).toEqual(['ka1', 'E1', 'ka1x']);
    expect(typing('ka 1')).toEqual(['E1']);
    // A number alone is no part of a spelling.
    expect(typing('1')).toEqual(['1SG', 'ka1', 'ka1x']);
    expect(typing(' ')).toEqual([]);
  });
  it('takes the place of the entry the test named before', () => {
    expect(taking('m[entry="ka 2|" & entry.id="E1"]')).toBe('m[entry="ka" & entry.id="E2"]');
    expect(taking('m[entry=kab| & entry.id="E1" & form]')).toBe('m[entry="kaba" & form]');
    expect(taking('m[entry=kab| & entry.id!="E1"]')).toBe('m[entry="kaba" & entry.id!="E1"]');
    expect(taking('m[entry!=kab| & entry.id="E1"]')).toBe('m[entry!="kaba" & entry.id="E1"]');
  });
  it('is no matter of a field the project named entry', () => {
    const own = { ...target, fields: { ...target.fields, m: [{ id: 'x', name: 'entry' }] } };
    expect(at('m[`entry`=|', own).entry).toBeUndefined();
    expect(at('m[gloss=|').entry).toBeUndefined();
  });
});

describe('reading a pattern half typed', () => {
  it('gives each token its place, whatever is wrong', () => {
    const read = (src) => lexPartial(src).map((t) => [t.type, t.start, t.end, t.open ?? false]);
    expect(read('m[a="x\n’ # c')).toEqual([
      ['IDENT', 0, 1, false],
      ['[', 1, 2, false],
      ['IDENT', 2, 3, false],
      ['=', 3, 4, false],
      ['STRING', 4, 6, true],
      ['UNKNOWN', 7, 8, false],
      ['COMMENT', 9, 12, false],
      ['EOF', 12, 12, false],
    ]);
  });
});
