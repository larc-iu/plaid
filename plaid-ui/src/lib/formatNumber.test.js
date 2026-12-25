import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatNumber } from './formatNumber.js';
import { __test } from './i18n.js';

afterEach(() => __test.switchLanguage('en'));

describe('formatNumber', () => {
  // x-i18n-rtl-r2#3: a French page wrote "1,200" in an English browser.
  it('follows the interface language, and the browser in English', async () => {
    expect(formatNumber(1200)).toBe((1200).toLocaleString());
    await __test.switchLanguage('fr');
    expect(formatNumber(1200)).toBe((1200).toLocaleString('fr'));
    expect(formatNumber(1200)).not.toBe('1,200');
  });
});

describe('a count in a sentence', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is written as the browser writes numbers, as one alone is', async () => {
    // A browser set to German, with the interface in English.
    const own = Intl.NumberFormat;
    vi.spyOn(Intl, 'NumberFormat', 'get').mockReturnValue(
      new Proxy(own, {
        construct: (NumberFormat, [lng, ...rest]) => new NumberFormat(lng ?? 'de-DE', ...rest),
      }),
    );
    vi.resetModules();
    const { t, tx } = await import('./i18n.js');
    const message = '{n, plural, one {# word} other {# words}}, {m, number} saved';
    expect(t(message, { n: 1204, m: 5310 })).toBe('1.204 words, 5.310 saved');
    expect([tx(message, { n: 1204, m: 5310 })].flat().join('')).toBe('1.204 words, 5.310 saved');
  });
});
