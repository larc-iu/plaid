// The loss report against reality, on the whole matrix: every made-up
// fixture and every project of the fidelity kitchen sink (which holds what
// the fixtures cannot: comments, guidelines, other apps' layers, tagsets,
// the sense tree, provenance), converted to every format that is read back,
// read back, and compared with what the report said (test/losses.js). The
// kitchen sink is built on a private core, exported as Plaid IGT archives
// and deleted, and everything after runs in the converter's stand-in.
//
// Fails on a disagreement test/losses.js does not list, and on a listed one
// that no longer occurs. Prints, without failing, what the FLEx list keeps
// and Plaid's .flextext reader does not read back, what a change a list
// names took away whole, and what TextGrid, SRT and VTT, which have no loss
// list, lose.
//
// Run from plaid-igt, as `bb convert-losses` and the nightly do:
//   node --import ./e2e/live/aliases.mjs ../plaid-convert/e2e/losses.mjs [--only <case>] [--keep]
// PLAID_FIDELITY_CORE_URL and PLAID_FIDELITY_TOKEN point it at a core that is
// already up (see plaid-igt/e2e/fidelity/core.mjs).

import { coreForRun } from '../../plaid-igt/e2e/fidelity/core.mjs';
import { exportProject as fidelityExport } from '../../plaid-igt/e2e/fidelity/drivers.mjs';
import { buildKitchenSink } from '../../plaid-igt/e2e/fidelity/kitchenSink.mjs';
import { ChoiceError } from '../src/choices.js';
import { ALL } from '../test/fixtures.js';
import {
  DISAGREEMENTS,
  READ_BACK,
  checkLosses,
  knownDisagreement,
  rowLine,
} from '../test/losses.js';

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? null : process.argv[i + 1];
};
const only = arg('--only');
const keep = process.argv.includes('--keep');

const t0 = Date.now();
const cases = Object.entries(ALL()).map(([from, files]) => ({ caseName: from, from, files }));

if (!only || only.startsWith('native')) {
  const core = await coreForRun({ keep });
  try {
    console.log(`core at ${core.url} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
    const built = await buildKitchenSink(core.client, { suffix: ` ${Date.now() % 1e6}` });
    for (const p of built.projects) {
      try {
        const { bytes } = await fidelityExport(core.client, p.id, 'native');
        cases.push({
          caseName: `native-${p.role}`,
          from: 'native',
          files: [{ name: `${p.role}.zip`, bytes }],
        });
      } catch (e) {
        // The twins project: two vocabularies of one name, refused by ruling.
        console.log(`  native-${p.role}: no archive (${e.message})`);
      }
    }
    for (const p of [...built.projects].reverse()) {
      await core.client.projects.delete(p.id).catch(() => {});
    }
  } finally {
    await core.stop();
  }
}

const unknown = [];
const hit = new Set();
const notes = [];
for (const c of cases) {
  if (only && !c.caseName.startsWith(only)) continue;
  for (const to of Object.keys(READ_BACK)) {
    let result;
    try {
      result = await checkLosses({ ...c, to });
    } catch (e) {
      // A format of times from a source with none, or a lexicon table to
      // anything but the archive: refused before anything is lost.
      if (e instanceof ChoiceError) continue;
      // A project with no document exports to the archive only, as the
      // app's Export refuses it.
      if (/^Nothing to export/.test(e.message)) {
        notes.push(`${c.caseName} to ${to}: not compared: ${e.message}`);
        continue;
      }
      unknown.push(`${c.caseName} to ${to}: failed: ${e.message}`);
      continue;
    }
    if (result.readBackFailed) {
      notes.push(`${c.caseName} to ${to}: does not read back: ${result.readBackFailed}`);
      continue;
    }
    for (const d of result.disagreements) {
      const known = knownDisagreement(c.caseName, to, d.id);
      if (known) hit.add(known);
      else unknown.push(`${c.caseName} to ${to}: ${rowLine(d)}`);
    }
    for (const r of result.unread)
      notes.push(`${c.caseName} to ${to}: not read back: ${rowLine(r)}`);
    for (const r of result.emptied)
      notes.push(`${c.caseName} to ${to}: changed to none: ${rowLine(r)}`);
    for (const r of result.vanished)
      notes.push(`${c.caseName} to ${to}: no list, lost: ${rowLine(r)}`);
    console.log(
      `  ${c.caseName} to ${to}: ${result.rows.length} features, ${result.disagreements.length} disagreements`,
    );
  }
}

for (const n of notes) console.log(`NOTE ${n}`);
for (const u of unknown) console.log(`DISAGREE ${u}`);
// A listed disagreement the run should have met and did not: the list or
// the format changed, and the entry is stale.
const stale = only
  ? []
  : DISAGREEMENTS.filter((d) => !hit.has(d)).map((d) => `${d.from} to ${d.to}: ${d.id}`);
for (const s of stale) console.log(`UNMET listed disagreement ${s}`);
console.log(
  `losses: ${unknown.length} unlisted disagreements, ${hit.size} listed met, ${stale.length} unmet (${((Date.now() - t0) / 1000).toFixed(0)}s)`,
);
process.exit(unknown.length || stale.length ? 1 : 0);
