// The loss report against reality, on the made-up fixtures: every input
// converted to every format that is read back, and what came back compared
// with what the report said (test/losses.js). The nightly runs the same on
// the fidelity kitchen sink (e2e/losses.mjs).

import { describe, expect, it } from 'vitest';
import { ALL } from '../test/fixtures.js';
import {
  DISAGREEMENTS,
  READ_BACK,
  checkLosses,
  knownDisagreement,
  rowLine,
} from '../test/losses.js';
import { EXPORTS } from './convert.js';

const TIMED_SOURCES = new Set(['eaf', 'textgrid', 'srt', 'vtt']);
const TIMED_TARGETS = new Set(['textgrid', 'srt', 'vtt']);

const hit = new Set();

describe('what a conversion loses is what its loss report says', () => {
  for (const [from, files] of Object.entries(ALL())) {
    if (from === 'lexicon') continue;
    for (const to of Object.keys(READ_BACK)) {
      if (TIMED_TARGETS.has(to) && !TIMED_SOURCES.has(from)) continue;
      it(`${from} to ${to}`, async () => {
        const result = await checkLosses({ caseName: from, from, files, to });
        expect(result.readBackFailed).toBeUndefined();
        const unknown = [];
        for (const d of result.disagreements) {
          const known = knownDisagreement(from, to, d.id);
          if (known) hit.add(known);
          else unknown.push(rowLine(d));
        }
        expect(unknown).toEqual([]);
        // Every feature of the source has a verdict where there is a list.
        if (result.list) expect(result.rows.every((r) => r.verdict)).toBe(true);
      }, 60_000);
    }
  }

  it('meets every known disagreement it lists', () => {
    const unmet = DISAGREEMENTS.filter((d) => !d.nightly && !hit.has(d)).map(
      (d) => `${d.from} to ${d.to}: ${d.id}`,
    );
    expect(unmet).toEqual([]);
  });

  it('reads back the lexicon table through the archive, losing nothing', async () => {
    const result = await checkLosses({
      caseName: 'lexicon',
      from: 'lexicon',
      files: ALL().lexicon,
      to: 'plaid-igt-json',
    });
    expect(result.disagreements).toEqual([]);
    expect(result.rows.length).toBeGreaterThan(0);
  });

  it('names every export format, read back or not', () => {
    expect(Object.keys(READ_BACK).every((to) => to in EXPORTS)).toBe(true);
  });
});
