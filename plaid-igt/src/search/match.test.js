// What a pattern marks in a sentence. That it is what core and a reading by
// hand find is held on random patterns by e2e/search-meaning.spec.js.
import { describe, expect, it } from 'vitest';
import conformance from './conformance.json';
import { compileSearch } from './index.js';

const { project } = conformance.projects[0];

// Sentences of words "surface/pos", each with its morphemes "form.gloss" in
// brackets after it. A token is known here by its surface or form.
const rawDocument = (sentences, { links = [], mark = {} } = {}) => {
  let body = '';
  const tokens = { s: [], w: [], m: [] };
  const spans = {};
  const tag = (unit, name, token, value) => {
    const { id } = project.fields[unit].find((f) => f.name.toLowerCase() === name);
    if (value) (spans[id] ??= []).push({ tokens: [token], value, metadata: mark[token] });
  };
  for (const text of sentences) {
    const begin = body.length;
    for (const [, surface, pos, inner] of text.matchAll(/([^\s/[]+)(?:\/(\w+))?(?:\[(.*?)\])?/g)) {
      const word = { id: surface, begin: body.length, end: body.length + surface.length };
      tokens.w.push(word);
      tag('w', 'pos', surface, pos);
      (inner?.split(' ') ?? []).forEach((m, i) => {
        const [form, gloss] = m.split('.');
        const own = { ...word, id: form, precedence: i + 1, metadata: { form } };
        tokens.m.push(own);
        tag('m', 'gloss', form, gloss);
      });
      body += `${surface} `;
    }
    tokens.s.push({ id: `s${tokens.s.length + 1}`, begin, end: body.length });
  }
  const tokenLayers = Object.entries(project.layers).map(([unit, id]) => ({
    id,
    // The server lists them in no order that says anything.
    tokens: [...tokens[unit]].reverse(),
    spanLayers: project.fields[unit].map((f) => ({ id: f.id, spans: spans[f.id] ?? [] })),
    vocabs: [
      {
        vocabLinks: links
          .filter(([ids]) => tokens[unit].some((x) => ids.includes(x.id)))
          .map(([ids, form]) => ({ tokens: ids, vocabItem: { id: form, form } })),
      },
    ],
  }));
  return { textLayers: [{ text: { body }, tokenLayers }] };
};
const marked = (pattern, raw, sentence = 's1', target = project) => {
  const own = compileSearch(pattern, target).matcher(raw)(sentence);
  return [...own].map(([id, at]) => `${id} ${[...at].sort().join('+')}`).sort();
};

const doc = rawDocument(
  ['ab/N[a.X b.Y] cd/V[c.X d.Z] ef/N[e.X f.Y g.Y]', 'hi/V[h.X i.Y] jk[j.X]', 'lm/N , no/V'],
  {
    links: [
      [['ab', 'ef'], 'phrase'],
      [['c'], 'see'],
    ],
  },
);

describe('what a pattern matched in a sentence', () => {
  it.each([
    // Each token with the elements it matched, the word or sentence around too.
    ['m[gloss="X"]', ['a 0', 'c 0', 'e 0']],
    ['s{ m[gloss="Z"], w[pos="N"] }', ['ab 2', 'd 1', 'ef 2', 's1 0']],
    ['s{ w[pos="N"], w[form=/b/] }', ['ab 1+2', 'ef 1', 's1 0']],
    ['w[pos="V"]{ m[gloss="Z"] }', ['cd 0', 'd 1']],
    ['s{ w[pos="V"], !m[gloss="Q"] }', ['cd 1', 's1 0']],
    // Side by side goes over the end of a word, and a word around holds it in.
    ['m[gloss="Y"] m[gloss="X"]', ['b 0', 'c 1']],
    ['w{ m[gloss="Y"] m[gloss="X"] }', []],
    ['s{ m[gloss="Y"] m[gloss="X"] }', ['b 1', 'c 2', 's1 0']],
    ['m[gloss]{6} m[gloss="Y"]', [...'abcdef'].map((m) => `${m} 0`).concat('g 1')],
    ['w{ m[gloss]{3} }', ['e 1', 'ef 0', 'f 1', 'g 1']],
    ['m[gloss="Y"] m[gloss!="Y"]+ m[gloss="Y"]', ['b 0', 'c 1', 'd 1', 'e 1', 'f 2']],
    ['w{ m[gloss="X"] m[gloss="Y"] }', ['a 1', 'ab 0', 'b 2', 'e 1', 'ef 0', 'f 2']],
    ['m[gloss="X"] m[gloss="Y"]', ['a 0', 'b 1', 'e 0', 'f 1']],
    ['m[gloss="Z"] .. m[gloss="Y"]', ['d 0', 'f 1', 'g 1']],
    ['w{ m[gloss="Z"] $ } w{ ^ m[gloss="X"] }', ['cd 0', 'd 1', 'e 3', 'ef 2']],
    ['s{ m[gloss="Y"]{2} $ }', ['f 1', 'g 1', 's1 0']],
    // Only what stands on a whole way through is marked.
    ['m[gloss="X"] m[gloss="Y"] m[gloss="Y"]', ['e 0', 'f 1', 'g 2']],
    ['s{ ^ w[pos="N"] w[pos="V"] }', ['ab 1', 'cd 2', 's1 0']],
    ['s{ w[pos="N"] $ }', ['ef 1', 's1 0']],
    // Copies and absent ones are, where they are there.
    ['m[gloss="X"] m[gloss="Y"]+', ['a 0', 'b 1', 'e 0', 'f 1', 'g 1']],
    ['w[pos="N"] w[pos="V"]? w[pos="N"]', ['ab 0', 'cd 1', 'ef 2']],
    ['( w[pos="V"] | m[gloss="Z"] )', ['cd 0', 'd 1']],
    [
      's{ ( w[pos="V"] | m[gloss="Z"] ), m[gloss="X"] }',
      ['a 3', 'c 3', 'cd 1', 'd 2', 'e 3', 's1 0'],
    ],
    ['s{ ( ^ w[] | w[form="ef"] $ ) }', ['ab 1', 'ef 2', 's1 0']],
    // An entry of several words is each one's.
    ['w[entry="phrase"]', ['ab 0', 'ef 0']],
    ['m[entry="see"]', ['c 0']],
  ])('%s', (pattern, tokens) => expect(marked(pattern, doc)).toEqual(tokens));

  // An entry by its id, which is the form here. The spelling before the id is
  // no test, and one anywhere else is.
  it.each([
    ['w[entry.id="phrase"]', ['ab 0', 'ef 0']],
    ['m[entry="old" & entry.id="see"]', ['c 0']],
    ['m[(entry="old" & gloss="X") & entry.id="see"]', []],
    ['m[entry.id="see" & entry="old"]', []],
    ['m[entry="old" & entry.id!="phrase"]', []],
    ['m[entry.id!="phrase"]', ['c 0']],
    ['m[entry.id!="see"]', []],
    ['s{ m[!(entry="old" & entry.id="see") & gloss="X"] }', ['a 1', 'e 1', 's1 0']],
    ['m[entry="old" & entry.id="see" | gloss="Z"]', ['c 0', 'd 0']],
  ])('reads an entry named by its id: %s', (pattern, tokens) => {
    const known = { ...project, entries: [{ id: 'phrase' }, { id: 'see' }] };
    expect(marked(pattern, doc, 's1', known)).toEqual(tokens);
  });

  // Repeated `w[]` says how far apart two words are.
  it.each([
    ['w[pos="N"] w[]* w[pos="N"]', ['ab 0', 'ef 2']],
    ['w[form="ab"] w[]{1} w[]', ['ab 0', 'ef 2']],
    ['s{ w[form="ab"] w[]? w[pos="V"] }', ['ab 1', 'cd 3', 's1 0']],
    ['w[form="ab"] w[] w[]', ['ab 0', 'cd 1', 'ef 2']],
    ['w[form="ab"] w[]{2}@x', ['ab 0', 'cd 1', 'ef 1']],
    ['w[]{2}', ['ab 0', 'cd 0', 'ef 0']],
    ['s{ w[]+ }', ['ab 1', 'cd 1', 'ef 1', 's1 0']],
  ])('leaves out words that only fill a gap: %s', (pattern, tokens) =>
    expect(marked(pattern, doc)).toEqual(tokens),
  );

  it('compares the names of one match', () => {
    const same = (test) => marked(`s{ m[]@a .. m[gloss="Y"]@b } where a.${test} b.gloss`, doc);
    expect(same('gloss =')).toEqual(['b 1', 'f 1+2', 'g 2', 's1 0']);
    expect(same('gloss !=')).toEqual(['a 1', 'b 2', 'c 1', 'd 1', 'e 1', 'f 2', 'g 2', 's1 0']);
  });

  it('keeps to its sentence, and steps over a token that is no word', () => {
    expect(marked('m[gloss="X"]', doc, 's2')).toEqual(['h 0', 'j 0']);
    const ignoring = { ...project, ignored: { type: 'blacklist', blacklist: [','] } };
    expect(marked('w[pos="N"] w[pos="V"]', doc, 's3', ignoring)).toEqual(['lm 0', 'no 1']);
    expect(marked('w[!pos]', doc, 's3', ignoring)).toEqual([]);
  });

  it('reads who made a value as the clients do', () => {
    const machine = rawDocument(['ab/N cd/N'], { mark: { cd: { prov: 'inferred' } } });
    expect(marked('w[pos.prov = machine]', machine)).toEqual(['cd 0']);
    expect(marked('w[pos.prov = checked]', machine)).toEqual(['ab 0']);
  });

  // A condition the language gains has to be read here too.
  it('reads every pattern of the conformance file', () => {
    for (const { project: own, cases } of conformance.projects) {
      const raw = rawDocument([]);
      raw.textLayers[0].tokenLayers = Object.entries(own.layers).map(([unit, id]) => ({
        id,
        tokens: [{ id: unit, begin: 0, end: 1, metadata: {} }],
        vocabs: [{ vocabLinks: [{ tokens: [unit], vocabItem: { id: 'e', form: 'e' } }] }],
      }));
      raw.textLayers[0].text.body = 'x';
      for (const { pattern, error } of cases)
        if (!error)
          expect(() => compileSearch(pattern, own).matcher(raw)('s'), pattern).not.toThrow();
    }
  });
});

// As core reads one: `=` finds an empty value, nothing else does.
it('an empty value is marked where its pattern fits it', () => {
  const raw = rawDocument(['ab/N cd/V ef']);
  const { id } = project.fields.w.find((f) => f.name.toLowerCase() === 'pos');
  const layer = raw.textLayers[0].tokenLayers.find((l) => l.id === project.layers.w);
  layer.spanLayers.find((l) => l.id === id).spans.push({ tokens: ['ef'], value: '' });
  expect(marked('w[pos=/.*/]', raw)).toEqual(['ab 0', 'cd 0', 'ef 0']);
  expect(marked('w[pos=/^$/]', raw)).toEqual(['ef 0']);
  expect(marked('w[pos]', raw)).toEqual(['ab 0', 'cd 0']);
  expect(marked('w[!pos]', raw)).toEqual(['ef 0']);
  expect(marked('w[pos!="N"]', raw)).toEqual(['cd 0']);
  expect(marked('s{ w[]@a, w[]@b } where a.pos != b.pos', raw)).toEqual([
    'ab 1+2',
    'cd 1+2',
    's1 0',
  ]);
});

// As core's canonical-finder: as stored, in NFC, and for a pattern that names a
// mark in NFD with the pattern decomposed.
describe('a mark or a spelling that is canonically equivalent', () => {
  const high = '\\x{301}';
  const typed = String.fromCodePoint(0x301);
  const raw = rawDocument(['ká/N to/V'.normalize('NFC')], {
    links: [[['ká'.normalize('NFC')], 'ká'.normalize('NFC')]],
  });
  const composed = `${'ká'.normalize('NFC')} 0`;
  it.each([
    [`w[form=/${high}/]`, [composed]],
    [`w[form=/${typed}/i]`, [composed]],
    ['w[form=/\\p{M}/]', [composed]],
    [`w[form=/a${typed}/]`, [composed]],
    [`w[form=/${'á'.normalize('NFC')}/]`, [composed]],
    [`w[entry=/${typed}/]`, [composed]],
    [`w[form!=/${high}/]`, ['to 0']],
    // A pattern without a mark never finds the letter under one.
    ['w[form=/a/]', []],
    [`w[form=/${high}/] w[form="to"]`, [composed, 'to 1']],
  ])('%s', (pattern, found) => expect(marked(pattern, raw)).toEqual(found));
});
