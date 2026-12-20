// Compare the import's outcomes for one file (REBUILD-DESIGN.md A2) with the
// checker's own (expect.js). Reports annotation ids, tier ids and counts,
// never a value.

const UNIT_KINDS = new Set([
  'sentence',
  'word',
  'morpheme',
  'sentenceField',
  'wordField',
  'morphemeField',
]);

const keyOf = (tier, ann) => `${tier}\u0000${ann}`;
const isBlank = (a) => String(a.value ?? '').trim() === '';

/**
 * @param file    the parsed file both were computed from
 * @param theirs  the import's outcomes for this file
 * @param ours    expectOutcomes(file, ...)
 * @returns {{
 *   annotations: number, compared: number, undecided: number,
 *   differences: Array<{tier, name, ann, expected, got}>,
 *   blankDifferences: Array<{tier, name, ann, expected, got}>,
 *   missing: Array<{tier, ann}>, doubled: Array<{tier, ann, count}>,
 *   unknown: Array<{tier, ann}>, malformed: Array<{tier, ann}>,
 *   tiers: Array<{tier, annotations, imported, notImported, adds}>,
 *   soft: {text: number, ownTimes: number},
 * }}
 */
export function checkFile(file, theirs, ours) {
  const got = new Map();
  for (const o of theirs) {
    const k = keyOf(o.tier, o.ann);
    if (!got.has(k)) got.set(k, []);
    got.get(k).push(o);
  }
  const expected = new Map(ours.map((o) => [keyOf(o.tier, o.ann), o]));
  const report = {
    annotations: 0,
    compared: 0,
    undecided: 0,
    differences: [],
    blankDifferences: [],
    missing: [],
    doubled: [],
    unknown: [],
    malformed: [],
    tiers: [],
    soft: { text: 0, ownTimes: 0 },
  };
  const known = new Set();
  const perTier = new Map();
  for (const tier of file.tiers) {
    if (!perTier.has(tier.id)) {
      perTier.set(tier.id, { tier: tier.id, annotations: 0, imported: 0, notImported: 0 });
    }
    const row = perTier.get(tier.id);
    for (const a of tier.annotations) {
      const k = keyOf(tier.id, a.id);
      known.add(k);
      const list = got.get(k) ?? [];
      const blank = isBlank(a);
      if (!blank) {
        report.annotations += 1;
        row.annotations += 1;
      }
      if (list.length === 0) {
        report.missing.push({ tier: tier.id, ann: a.id });
        continue;
      }
      if (list.length > 1) {
        report.doubled.push({ tier: tier.id, ann: a.id, count: list.length });
        continue;
      }
      const g = list[0];
      const hasTo = g.to != null;
      const hasWhy = g.why != null;
      if (hasTo === hasWhy) report.malformed.push({ tier: tier.id, ann: a.id });
      if (!blank) {
        if (hasTo) row.imported += 1;
        if (hasWhy) row.notImported += 1;
      }
      const e = expected.get(k);
      if (!e) continue;
      if (e.undecided) {
        if (!blank) report.undecided += 1;
        continue;
      }
      const differs =
        (g.to ?? null) !== e.to ||
        (g.why ?? null) !== e.why ||
        (UNIT_KINDS.has(e.to) && (g.unit ?? null) !== e.unit);
      const entry = {
        tier: tier.id,
        name: e.name,
        ann: a.id,
        expected: { to: e.to, unit: e.unit, why: e.why },
        got: { to: g.to ?? null, unit: g.unit ?? null, why: g.why ?? null },
      };
      if (blank) {
        if (differs) report.blankDifferences.push(entry);
        continue;
      }
      report.compared += 1;
      if (differs) {
        report.differences.push(entry);
        continue;
      }
      if (e.to === 'sentence' && e.text != null && g.text != null && g.text !== e.text) {
        report.soft.text += 1;
      }
      if (e.ownTimes != null && g.ownTimes != null && Boolean(g.ownTimes) !== e.ownTimes) {
        report.soft.ownTimes += 1;
      }
    }
  }
  for (const [k, list] of got) {
    if (!known.has(k)) {
      for (const o of list) report.unknown.push({ tier: o.tier, ann: o.ann });
    }
  }
  for (const row of perTier.values()) {
    report.tiers.push({ ...row, adds: row.imported + row.notImported === row.annotations });
  }
  return report;
}

/** Is the report clean: nothing differs, nothing missing, doubled, unknown or malformed, every tier adds up. */
export function clean(report) {
  return (
    report.differences.length === 0 &&
    report.missing.length === 0 &&
    report.doubled.length === 0 &&
    report.unknown.length === 0 &&
    report.malformed.length === 0 &&
    report.tiers.every((t) => t.adds)
  );
}
