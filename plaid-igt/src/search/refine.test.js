import { describe, expect, it } from 'vitest';
import { refinePattern } from './index.js';

describe('narrowing a search to a row of its counts', () => {
  const cases = [
    ['m[gloss="-NMZ"]@a count by a.form', ['bə'], 'm[gloss="-NMZ" & form="bə"]@a'],
    ['m[]@a count by a.form', ['b"\\'], 'm[form="b\\"\\\\"]@a'],
    ['m@a count by a.gloss', ['x'], 'm[gloss="x"]@a'],
    ['m[form=/a]/ | form="b"]@a count by a.form', ['b'], 'm[(form=/a]/ | form="b") & form="b"]@a'],
    ['w{ m[gloss="N"] m@b } count by b.gloss', ['COP'], 'w{ m[gloss="N"] m[gloss="COP"]@b }'],
    [
      'm[]@a .. m[]@b where a.form = b.form count by a.`Gloss (en)`, b.`form`, doc',
      ['x', 'y', 'Story 1'],
      'm[`Gloss (en)`="x"]@a .. m[`form`="y"]@b where a.form = b.form and doc = "Story 1"',
    ],
    ['w@a count by a.form, a.pos', ['x', 'v'], 'w[form="x" & pos="v"]@a'],
    ['w[pos] # all\ncount by doc', ['A'], 'w[pos] # all\nwhere doc = "A"'],
    ['w[pos # "]\n]@a count by a.pos', ['v'], 'w[pos # "]\n & pos="v"]@a'],
    [
      '( w[entry=/k/]@a | m[entry=/k/]@a ) count by a.entry',
      [{ form: 'kai', id: 'E1' }],
      '( w[entry=/k/ & entry="kai" & entry.id="E1"]@a | m[entry=/k/ & entry="kai" & entry.id="E1"]@a )',
    ],
    [
      'm[]@a m[]@b count by a.Entry, b.form',
      [{ form: 'say "ka"', id: 'E1' }, 'x'],
      'm[Entry="say \\"ka\\"" & Entry.id="E1"]@a m[form="x"]@b',
    ],
    [
      '( w[entry="ka"]@a | m[entry="a" | entry="ka"]@a ) count by a.entry',
      [{ form: 'ka', id: 'E1' }],
      '( w[entry="ka" & entry.id="E1"]@a | m[(entry="a" | entry="ka") & entry="ka" & entry.id="E1"]@a )',
    ],
    ['w[form="𐤀"]@a w[]@b count by b.form', ['ש'], 'w[form="𐤀"]@a w[form="ש"]@b'],
  ];
  // What the pattern asks for already is not written again.
  cases.push(
    ['m[form="x" & gloss="g"]@a count by a.form', ['x'], 'm[form="x" & gloss="g"]@a'],
    [
      'm[entry="ka" & entry.id="E1"]@a count by a.entry',
      [{ form: 'ka', id: 'E1' }],
      'm[entry="ka" & entry.id="E1"]@a',
    ],
    [
      'm[!entry="ka" & form!="x"]@a count by a.entry, a.form',
      [{ form: 'ka', id: 'E1' }, 'x'],
      'm[!entry="ka" & form!="x" & entry="ka" & entry.id="E1" & form="x"]@a',
    ],
  );
  // An id is written directly after its spelling, which it makes a label. Any
  // other test the pattern has stays one.
  cases.push(
    [
      'm[(Entry = # which\n "ka" & gloss="g")]@a count by a.entry, a.form',
      [{ form: 'ka', id: 'E1' }, 'x'],
      'm[(Entry = # which\n "ka" & entry.id="E1" & gloss="g") & form="x"]@a',
    ],
    [
      'w[entry="ka" & entry.id="E1"]@a count by a.entry',
      [{ form: 'ka', id: 'E2' }],
      'w[entry="ka" & entry.id="E1" & entry="ka" & entry.id="E2"]@a',
    ],
    [
      'w[entry="ka" & entry.id!="E1"]@a count by a.entry',
      [{ form: 'ka', id: 'E2' }],
      'w[entry="ka" & entry.id="E2" & entry.id!="E1"]@a',
    ],
    [
      'w[entry="ba"]@a count by a.entry',
      [{ form: 'ka', id: 'E1' }],
      'w[entry="ba" & entry="ka" & entry.id="E1"]@a',
    ],
    [
      'let K = "ka" m[entry=K]@a count by a.entry',
      [{ form: 'ka', id: 'E1' }],
      'let K = "ka" m[entry=K & entry.id="E1"]@a',
    ],
    ['m[entry.id="E1"]@a count by a.entry', [{ form: 'ka', id: 'E1' }], 'm[entry.id="E1"]@a'],
    ['m[`entry`="ka"]@a count by a.`entry`', ['ka'], 'm[`entry`="ka"]@a'],
    [
      'm[`entry`="ka"]@a count by a.entry',
      [{ form: 'ka', id: 'E1' }],
      'm[`entry`="ka" & entry="ka" & entry.id="E1"]@a',
    ],
    ['m[form="x" | gloss="g"]@a count by a.form', ['x'], 'm[(form="x" | gloss="g") & form="x"]@a'],
    ['m[form=/x/]@a count by a.form', ['x'], 'm[form=/x/ & form="x"]@a'],
  );
  it.each(cases)('%s', (src, values, out) => expect(refinePattern(src, values)).toBe(out));

  it('leaves a pattern it cannot narrow', () => {
    expect(refinePattern('w[] count', [])).toBeNull();
    expect(refinePattern('w[', ['x'])).toBeNull();
    expect(refinePattern('w@a count by a.form', [''])).toBeNull();
  });

  it('leaves a value of a repeated unit, whose name is the first copy', () => {
    expect(refinePattern('w[]{2}@a count by a.form', ['ka'])).toBeNull();
    expect(refinePattern('m[gloss="PL"]+@a m[]@b count by a.form, b.form', ['x', 'y'])).toBeNull();
    expect(
      refinePattern('m[entry="ka"]{2}@a count by a.entry', [{ form: 'ka', id: 'E1' }]),
    ).toBeNull();
    // What needs no test of it is narrowed.
    expect(refinePattern('w[form="ka"]{2}@a count by a.form, doc', ['ka', 'A'])).toBe(
      'w[form="ka"]{2}@a where doc = "A"',
    );
    expect(refinePattern('m[gloss="PL"]+@a m[]@b count by b.form', ['y'])).toBe(
      'm[gloss="PL"]+@a m[form="y"]@b',
    );
    expect(refinePattern('w[]{1}@a count by a.form', ['ka'])).toBe('w[form="ka"]{1}@a');
  });
});
