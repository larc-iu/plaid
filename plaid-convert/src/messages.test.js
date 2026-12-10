import { describe, it, expect } from 'vitest';
import { formatMessage, isMessage, joined, message } from './messages.js';

// REV-PKGMSG: a message used as text read "[object Object]" on a screen and
// no test saw it. Under the tests it throws instead.
describe('a message used as text, under the tests', () => {
  const m = message('{n, plural, one {# word} other {# words}}', { n: 2 });

  it('throws in a join, a template, String() and a +', () => {
    expect(() => [m].join('; ')).toThrow(/used as text/);
    expect(() => `${m}`).toThrow(/used as text/);
    expect(() => String(m)).toThrow(/used as text/);
    expect(() => 'x' + m).toThrow(/used as text/);
    expect(() => [joined([m, 'b'], ', ')].join('')).toThrow(/used as text/);
  });

  it('is still a message of two keys, and reads as before', () => {
    expect(Object.keys(m)).toEqual(['message', 'values']);
    expect(isMessage(m)).toBe(true);
    expect(isMessage({ ...m })).toBe(true);
    expect(JSON.parse(JSON.stringify(m))).toEqual({ message: m.message, values: { n: 2 } });
    expect(formatMessage(m)).toBe('2 words');
    expect(formatMessage(joined([m, 'b'], ', '))).toBe('2 words, b');
  });
});
