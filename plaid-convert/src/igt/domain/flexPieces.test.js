import { describe, expect, it } from 'vitest';
import { formForFlex, formFromFlex, piecesOfFlexForm } from './flexPieces.js';

describe('a circumfix as FieldWorks spells it', () => {
  it.each([
    ['ge-...-t', ['ge', 't']],
    ['ge- ... -t', ['ge', 't']],
    ['ge...t', ['ge', 't']],
    ['ge-…-t', ['ge', 't']],
    ['m-...-t na', ['m', 't na']],
    ['a-...-b-...-c', ['a', 'b', 'c']],
    ['ge-t', null],
    ['ge-...', null],
    ['...-t', null],
    ['g_e-...-t', null],
    ['', null],
    [null, null],
  ])('%s', (form, pieces) => {
    expect(piecesOfFlexForm(form)).toEqual(pieces);
    expect(formFromFlex('circumfix', form)).toBe(pieces?.join('_') ?? form);
    expect(formFromFlex('stem', form)).toBe(form);
  });

  it('is written back from the pieces, for a circumfix alone', () => {
    expect(formForFlex('circumfix', 'ge_t')).toBe('ge-...-t');
    expect(formForFlex('circumfix', 'ge-...-t')).toBe('ge-...-t');
    expect(formForFlex('circumfix', '_t')).toBe('_t');
    expect(formForFlex('stem', 'ge_t')).toBe('ge_t');
    expect(formForFlex(null, 'ge_t')).toBe('ge_t');
  });
});
