import { describe, expect, it } from 'vitest';
import cases from './pieces.conformance.json';
import { generatedCases, layoutBySlots } from './piecesFixture.js';
import {
  gapsAfterInsert,
  gapsAfterRemove,
  gapsOfDisplay,
  joinTypedPieces,
  layoutPieces,
  pieceGapsOf,
  piecesOfForm,
  separatorsIn,
} from './pieces.js';

const rows = (morphemes) =>
  layoutPieces(morphemes).map((p) => [p.morpheme, p.piece, p.text, p.gapBefore, p.gapAfter]);

const measured = (pieces) =>
  gapsOfDisplay(pieces.map(([m]) => m)).map(({ key, gaps }) => [key, gaps]);
const stored = (morphemes) => morphemes.map(({ gaps }, i) => [i, gaps ?? []]);

const { generated } = cases;

describe('a gap list', () => {
  it.each(cases.gapLists)('$about', ({ metadata, gaps }) => {
    expect(pieceGapsOf(metadata)).toEqual(gaps);
  });
  it('is none on a morpheme with no metadata', () => {
    expect(pieceGapsOf(undefined)).toBeNull();
  });
});

describe('the pieces of a word in the order they are said', () => {
  it.each(cases.layouts)('$about', ({ morphemes, pieces, display }) => {
    expect(rows(morphemes)).toEqual(pieces);
    expect(layoutBySlots(morphemes)).toEqual(pieces);
    if (display !== false) expect(measured(pieces)).toEqual(stored(morphemes));
  });

  it('are the arrangement the gaps were counted in, for every one of up to 5 pieces and 120 longer', () => {
    expect(generated.layouts.length).toBe(195);
    for (const { morphemes, pieces } of generated.layouts) {
      expect(rows(morphemes)).toEqual(pieces);
      expect(measured(pieces)).toEqual(stored(morphemes));
    }
  });

  it('agree with the row of slots for lists no arrangement gives', () => {
    expect(generated.unruly.length).toBe(160);
    for (const { morphemes, pieces } of generated.unruly) expect(rows(morphemes)).toEqual(pieces);
  });

  it('are the forms as stored when no morpheme has a list, whatever they hold', () => {
    for (const { morphemes } of [...generated.layouts, ...generated.unruly]) {
      const plain = morphemes.map(({ form }) => ({ form, gaps: null }));
      expect(rows(plain)).toEqual(plain.map(({ form }, i) => [i, 0, form, false, false]));
    }
  });

  it('come out of the generator as the file has them', () => {
    expect(generatedCases()).toEqual(generated);
  });
});

describe('the gaps after a write', () => {
  it.each(cases.inserts)('a morpheme added: $about', ({ morphemes, at, index, gaps }) => {
    expect(gapsAfterInsert(morphemes, at)).toEqual({ index, gaps });
  });
  it.each(cases.removes)('a morpheme gone: $about', ({ morphemes, index, gaps }) => {
    expect(gapsAfterRemove(morphemes, index)).toEqual(gaps);
  });
  it('are counted off the word as it is then', () => {
    for (const { morphemes, at, index, gaps } of generated.inserts)
      expect(gapsAfterInsert(morphemes, at)).toEqual({ index, gaps });
    for (const { morphemes, index, gaps } of generated.removes)
      expect(gapsAfterRemove(morphemes, index)).toEqual(gaps);
  });
});

describe('the typed spelling', () => {
  it.each(cases.typed)('$about', ({ forms, typed, morphemes }) => {
    expect(joinTypedPieces(forms, typed)).toEqual(morphemes);
  });
});

it('a form is cut at as many "_" as it has gaps', () => {
  expect(piecesOfForm('ge_t', [1])).toEqual(['ge', 't']);
  expect(piecesOfForm('ge_t', null)).toEqual(['ge_t']);
  expect(piecesOfForm(null, [1])).toEqual(['']);
  expect(separatorsIn('a_b_c')).toBe(2);
  expect(separatorsIn(null)).toBe(0);
});
