// The build from outcomes over the real sets, .eaf files and TextGrids, each
// file alone: its sentences on its top tier with the most tiers under it,
// the tiers that divide them words, then morphemes, every other name as the
// presets leave it, else on every sentence where it is under the
// sentences, else left out. Asserted: every annotation one outcome
// (outcomesOf throws otherwise) and every count of the documents a sum over
// the outcomes. VALUES_COUNTED_SETS and VALUES_COUNTED_FILES name the sets
// and the most files.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fixture, haveFixture } from '../../test/fixturesDir.js';
import { readEaf, stereotypeOf } from '../../../../plaid-convert/src/igt/import/elan/readEaf.js';
import { readTextGridFile } from '../../../../plaid-convert/src/igt/import/elan/readTextGrid.js';
import {
  BECOMES as B,
  tierName,
  withPresets,
} from '../../../../plaid-convert/src/igt/import/elan/settings.js';
import { buildFromOutcomes } from '../../../../plaid-convert/src/igt/import/elan/writeDocuments.js';
import { countsOf } from '../../../../plaid-convert/src/igt/import/elan/counts.js';
import { sumsOf } from '../../../../plaid-convert/test/elanOutcomes.js';

const SETS = (
  process.env.VALUES_COUNTED_SETS ??
  'realdata/doreco-eaf,realdata/raw/doreco-more,realdata/github-eaf'
).split(',');
const LIMIT = Number(process.env.VALUES_COUNTED_FILES ?? 400);

const filesUnder = (dir) => {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(eaf|textgrid)$/i.test(name)) out.push(p);
    }
  };
  walk(dir);
  return out;
};

// The settings of one file, by tier name, as said above.
function settingsOf(parsed) {
  const byId = new Map(parsed.tiers.map((t) => [t.id, t]));
  const under = (t) => parsed.tiers.filter((x) => x.parentRef === t.id);
  const size = (t) => under(t).reduce((n, x) => n + 1 + size(x), 0);
  const tops = parsed.tiers.filter((t) => !t.parentRef && t.annotations.length);
  if (!tops.length) return null;
  const top = tops.reduce((a, b) => (size(b) > size(a) ? b : a));
  const chosen = new Map([[tierName(top).name, { becomes: B.SENTENCES }]]);
  const divides = (t) => /Subdivision|Included_In/.test(stereotypeOf(parsed, t) ?? '');
  const words = under(top).find(divides);
  if (words) {
    chosen.set(tierName(words).name, { becomes: B.WORDS });
    const morphemes = under(words).find(divides);
    if (morphemes) chosen.set(tierName(morphemes).name, { becomes: B.MORPHEMES });
  }
  const settings = withPresets([parsed], chosen);
  for (const t of parsed.tiers) {
    const { name } = tierName(t);
    if (settings.has(name)) continue;
    const parent = t.parentRef ? byId.get(t.parentRef) : null;
    settings.set(
      name,
      parent && tierName(parent).name === tierName(top).name
        ? { becomes: B.ON_SENTENCE, field: name }
        : { becomes: B.OUT },
    );
  }
  return settings;
}

const files = SETS.flatMap((s) =>
  haveFixture(fixture(s)) ? filesUnder(fixture(s)).map((p) => ({ set: s, p })) : [],
).slice(0, LIMIT);

describe.skipIf(!files.length)('the build from outcomes over the real sets', () => {
  it('gives every annotation one outcome and every count as a sum over them', async () => {
    const breaches = [];
    const gaps = [];
    let checked = 0;
    let annotations = 0;
    const reasons = {};
    for (const { p } of files) {
      const name = p.split('/').pop();
      let parsed;
      try {
        parsed = /\.textgrid$/i.test(name)
          ? await readTextGridFile(new File([readFileSync(p)], name))
          : readEaf(readFileSync(p, 'utf8'), name);
      } catch {
        continue;
      }
      const settings = settingsOf(parsed);
      if (!settings) continue;
      let build;
      try {
        build = buildFromOutcomes([parsed], settings);
      } catch (e) {
        breaches.push(`${name}: ${e.message}`);
        continue;
      }
      checked += 1;
      annotations += build.outcomes.length;
      const tiers = parsed.tiers.reduce((n, x) => n + x.annotations.length, 0);
      if (build.outcomes.length !== tiers)
        breaches.push(`${name}: ${build.outcomes.length} outcomes of ${tiers} annotations`);
      for (const [why, n] of Object.entries(countsOf(build.outcomes).all.why))
        reasons[why] = (reasons[why] ?? 0) + n;
      gaps.push(...sumsOf([parsed], build, settings));
    }
    process.stderr.write(
      `outcomes: ${checked} files, ${annotations} annotations, reasons ${JSON.stringify(reasons)}\n`,
    );
    expect(checked).toBeGreaterThan(0);
    expect(breaches).toEqual([]);
    expect(gaps).toEqual([]);
  }, 900_000);
});
