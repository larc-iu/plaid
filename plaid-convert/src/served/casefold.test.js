import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// The package reads names as core folds them with core's own table, of which
// casefold.txt here is a copy, so the package imports nothing of core's.
it('is the table core folds document names with, byte for byte', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url));
  expect(read('./casefold.txt').equals(read('../../../plaid-core/resources/casefold.txt'))).toBe(
    true,
  );
});
