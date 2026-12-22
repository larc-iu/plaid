import { describe, expect, it } from 'vitest';
import { translatePattern } from '../../../plaid-ui/src/domain/javaRegex.js';
import { lex } from './lexer.js';
import { fieldName, quote, regexLiteral } from './literals.js';
import { escapeJsRegex } from '../../../plaid-ui/src/lib/jsRegex.js';
import { valueSpec } from './values.js';

const TEXTS = [
  'ka',
  '?a',
  'a"b',
  'a\\b',
  '\\',
  'a/b',
  'a.b*(c)',
  ' two  words ',
  "n't",
  'ŋá',
  '#',
  '𐀀',
];

describe('text written into a pattern', () => {
  it.each(TEXTS)('is read back as it was: %s', (text) => {
    expect(lex(quote(text))[0].value).toBe(text);
    expect(lex(fieldName(text))[0].value).toBe(text);
  });

  it.each(TEXTS)('matched anywhere in any case is the match it always was: %s', (text) => {
    const { value } = lex(regexLiteral(escapeJsRegex(text), true))[0];
    const spec = valueSpec({ regex: value.pattern, ignoreCase: value.ignoreCase });
    const before = translatePattern(text, { literal: true, caseInsensitive: true });
    expect(spec).toEqual({ regex: before.server });
  });

  it.each(['^k', 'a/b', '\\/', '[/]', '\\d+', '\\\\/x', 'a\\'])('as a regex: %s', (regex) => {
    const literal = regexLiteral(regex);
    if (regex === 'a\\') {
      expect(() => lex(literal)).toThrow('Expected a closing /');
      return;
    }
    const { value } = lex(literal)[0];
    expect(translatePattern(value.pattern).server).toBe(translatePattern(regex).server);
  });

  it('puts a field name in backticks only when it must', () => {
    expect(fieldName('Gloss')).toBe('Gloss');
    expect(fieldName('Gloss (en)')).toBe('`Gloss (en)`');
    expect(fieldName('form')).toBe('`form`');
    expect(fieldName('Entry')).toBe('`Entry`');
  });
});

describe('places', () => {
  it('are counted in code points', () => {
    const [, , , , , value] = lex('m[a="𐀀"]\n  w');
    expect(value).toMatchObject({ type: ']', line: 1, col: 8, start: 7 });
    expect(lex('m[a="𐀀"]\n  w').at(-2)).toMatchObject({ value: 'w', line: 2, col: 3 });
  });
});
