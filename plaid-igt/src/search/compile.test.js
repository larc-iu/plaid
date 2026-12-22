// How the compiler writes a query, where that matters beyond the meaning.
// The queries themselves are conformance.json's.
import { describe, expect, it } from 'vitest';
import conformance from './conformance.json';
import { compileSearch } from './index.js';

const { project } = conformance.projects.at(-1);
const compile = (pattern) => compileSearch(pattern, project);
/** The clauses of a kind that a query joins, those under `not` left out. */
const joined = (query, kind) => query.where.filter((c) => c[0] === kind);

// Side by side is next in the sentence and nothing more, for morphemes as for
// words. Core reads such a query from the sentence down (lead.clj) as long as
// it says nothing else of the morphemes.
describe('morphemes next to each other', () => {
  const withMorphemes = conformance.projects[0].project;
  const where = (pattern) => compileSearch(pattern, withMorphemes).byDoc().where;
  it.each(['m[] m[]', 'm[gloss="a"] m[gloss="b"]', 'm[]{4}'])('%s', (pattern) => {
    const tokens = compileSearch(pattern, withMorphemes).results;
    const said = where(pattern).filter(([kind]) => kind !== 'not');
    expect(said).toEqual(
      expect.arrayContaining(tokens.map((v) => ['token', v, { layer: 'morphemes' }])),
    );
    expect(said.filter(([kind]) => kind === 'precedes')).toEqual(
      tokens.slice(1).map((v, i) => ['precedes', tokens[i], v]),
    );
    expect(said.filter(([kind]) => kind === 'within')).toEqual(
      tokens.map((v) => ['within', v, '?S']),
    );
    // Those, and the sentence.
    expect(said).toHaveLength(3 * tokens.length);
  });
  it('are of one word only in a word', () => {
    for (const pattern of ['m[] m[]', 's{ m[] m[] }', 'm[gloss="a"]+ m[]'])
      expect(JSON.stringify(where(pattern)), pattern).not.toMatch(/"(begin|words)"/);
    expect(JSON.stringify(where('w{ m[] m[] }'))).toContain('"words"');
  });
});

describe('a name on a repeated unit', () => {
  it('is of the first copy, and each copy is a unit of its own', () => {
    const withMorphemes = conformance.projects[0].project;
    const { queries } = compileSearch('w{ m[]{2}@a } count by a.gloss', withMorphemes).values();
    const [order] = joined(queries[0], 'precedes');
    expect(order[1]).toBe('?n1');
    expect(order[2]).not.toBe('?n1');
  });
});

// A common value, joined, is read again for every token it is held against:
// "n" on 13,000 morphemes took the count of sentences 6 s, and as a condition
// 0.1 s. On a token alone its index is the fastest way in.
describe('an exact value', () => {
  it('is joined for a token alone, and a condition of the units in a sequence', () => {
    expect(joined(compile('w[pos="n"]').byDoc(), 'span')).toHaveLength(1);
    for (const pattern of ['w[pos="n"] w[pos="n"]', 'w[pos="n"] .. w[pos="v"]', 'w[pos="n"]{4}'])
      expect(joined(compile(pattern).byDoc(), 'span'), pattern).toEqual([]);
  });

  it('is a condition of the sentences counted', () => {
    for (const pattern of ['w[pos="n"]', 'w[pos="n"] w[pos="n"]', '( w[pos="n"] | w[pos="v"] )']) {
      const query = compile(pattern).sentences();
      expect(query.where.map((c) => c[0]).filter((kind) => kind !== 'not')).toEqual(['token']);
      expect(query.where[0]).toEqual(['token', '?S', { layer: project.layers.s }]);
    }
  });
});

// Core refuses a statement of more than 64 tables, or of a condition a thousand
// deep. A pattern that would write one is refused here first, at its place in
// the pattern and in the reader's language.
describe('a pattern too large for the server', () => {
  const run = (n) => Array.from({ length: n }, () => 'w[]').join(' ');
  const many = (n, op) => Array.from({ length: n }, (_, i) => `pos!="x${i}"`).join(op);
  const names = 'w[]@a w[]@b w[]@c w[]@d';
  const compared = (n) => Array(n).fill('a.pos = b.pos').join(' and ');
  it.each([
    ['a long sequence', run(41)],
    ['one repeated', 'w[]{16} w[]{16} w[]{16} w[]{16}'],
    ['one inside braces', `s{ ${run(41)} }`],
    ['one named inside braces', `s{ ${run(20)} w[]@a, ${run(20)} w[]@b } count by a.pos, b.pos`],
    ['many comparisons', `${names} where ${compared(20)}`],
    ['many conditions', `w[${many(300, ' & ')}]`],
    ['many alternatives in brackets', `w[${many(300, ' | ')}]`],
  ])('%s', (_about, pattern) => {
    expect(() => compile(pattern)).toThrow(/too large to run/);
  });
  it('and no smaller one is', () => {
    for (const pattern of [run(32), 'w[]{16} w[]{16}', `w[${many(100, ' & ')}]`])
      expect(compile(pattern).where.length).toBeGreaterThan(0);
  });
});

// The items of a pattern that can match, by which a hit's words are told apart.
describe('the elements', () => {
  const withMorphemes = conformance.projects[0].project;
  it.each([
    ['m[gloss="a"] m[gloss="b"]@x', ['m[gloss="a"]', 'm[gloss="b"]']],
    ['w[form="𐐨"] w[pos]{3}', ['w[form="𐐨"]', 'w[pos]{3}']],
    ['s{ !w[pos], !( m[] m[] ), m[gloss] }', [null, 'm[gloss]']],
    ['( w[entry] | m[entry] )', ['w[entry]', 'm[entry]']],
  ])('%s', (pattern, texts) => {
    const { elements } = compileSearch(pattern, withMorphemes);
    expect(elements.map((e) => pattern.slice(e.start, e.end))).toEqual(
      texts.map((text) => text ?? pattern),
    );
  });
  it('say what their brackets name, and whether they only hold others', () => {
    const { elements } = compileSearch('s{ w[pos & form]{ m[entry] } }', withMorphemes);
    expect(
      elements.map(({ unit, container, fields, form, entry }) => [
        unit,
        container,
        fields.map((f) => f.id),
        form,
        entry,
      ]),
    ).toEqual([
      ['s', true, [], false, false],
      ['w', false, ['pos'], true, false],
      ['m', false, [], false, []],
    ]);
  });

  it('name no field of a sentence that is only what it must not have', () => {
    const target = {
      ...withMorphemes,
      fields: { ...withMorphemes.fields, s: [{ id: 't', name: 'translation' }] },
    };
    const named = (cond) =>
      compileSearch(`s[${cond}]`, target).elements[0].fields.map((f) => f.name);
    expect(named('!translation="ka"')).toEqual([]);
    expect(named('!(translation="ka" | translation=/b/)')).toEqual([]);
    expect(named('translation="ka" & !translation=/b/')).toEqual(['translation']);
    // One that must be empty has its empty place highlighted.
    expect(named('!translation')).toEqual(['translation']);
  });

  it('say which entries a test of them can have met', () => {
    const target = { ...withMorphemes, lexicon: true, entries: [{ id: 'E1' }, { id: 'E2' }] };
    const asked = (cond) => compileSearch(`m[${cond}]`, target).elements[0].entry;
    // The spelling before an id is for the reader, and one under ! was not met.
    expect(asked('entry="ka" & entry.id="E1"')).toEqual([{ id: 'E1' }]);
    expect(asked('entry="ka" | entry.id="E1"')).toMatchObject([{ text: 'ka' }, { id: 'E1' }]);
    expect(asked('entry.id!="E1" & !entry="ka"')).toEqual([]);
    expect(asked('gloss')).toBe(false);
  });
});
