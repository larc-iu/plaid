import { describe, it, expect, afterEach } from 'vitest';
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
