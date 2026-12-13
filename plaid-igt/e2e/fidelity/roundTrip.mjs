// Round trips through the formats that can read back what they write, checked
// against each format's loss list.
//
//   node --import ./e2e/live/aliases.mjs e2e/fidelity/roundTrip.mjs \
//     [--format native,cldf,elan,copy] [--out <dir>] [--keep]
//
// `copy` is Copy project, the native archive read and imported in memory, held
// to the native archive's loss list. Its second pass copies the copy, and the
// two copies' native exports are compared.
//
// The kitchen sink is built on a private core (core.mjs). Each of its projects
// but the bare one is exported with every option on, the export is imported as
// a new project the way the import screen would, and both projects are
// snapshotted from the server. The source snapshot is edited into what the
// format's loss list says should come back (src/test/fidelity/expect/), and
// every place the import's snapshot still differs is printed, with the catalog
// features whose counts moved. Any difference fails the run: either the format
// does not do what its list says, or the list says it wrong.
//
// The export is then imported again and exported a third time: a project that
// has been through the round trip should stop changing. A format whose list
// says it does not settle (`settles: false`) has what changed printed without
// failing the run.
//
// When an ELAN import refuses the project's own export (its files make one
// tier two different things), that refusal is reported as a failure and each document is
// then round-tripped on its own, so the rest of what ELAN carries is still
// checked.
//
// `--out` writes each side's finalized snapshot and the raw export there.
// PLAID_FIDELITY_CORE_URL and PLAID_FIDELITY_TOKEN point it at a running core
// (see core.mjs).

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { attribute, diffSnapshots } from '../../src/test/fidelity/compare.js';
import { expectRoundTrip } from '../../src/test/fidelity/expect/index.js';
import cldfList from '../../src/fidelity/formats/cldf.js';
import elanList from '../../src/fidelity/formats/elan.js';
import nativeList from '../../src/fidelity/formats/native.js';
import { coreForRun } from './core.mjs';
import {
  copyFromRead,
  exportDocument,
  exportProject,
  importProject,
  readForCopy,
} from './drivers.mjs';
import { canonicalExport, diffExports } from './fixedPoint.mjs';
import { buildKitchenSink } from './kitchenSink.mjs';
import { REFUSALS } from './refusals.mjs';
import { snapshotProject } from '../../src/fidelity/snapshot.js';
import { formatMessage } from '../../../plaid-convert/src/messages.js';

// A copy is the native round trip made in one step, so it keeps what the
// archive keeps, but for the training switches.
const LISTS = {
  native: nativeList,
  cldf: cldfList,
  elan: elanList,
  copy: {
    ...nativeList,
    name: 'Copy project',
    features: {
      ...nativeList.features,
      'project.trainedModelFields': {
        carried: false,
        kind: 'ruled',
        why: 'a copy starts with no field switched on, so it trains no models of its own',
        ruling: 'Copy project, ruled 2026-12-13 (copyProject.js)',
      },
    },
  },
};

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? null : process.argv[i + 1];
};
const formats = (arg('--format') ?? 'native,cldf,elan,copy').split(',');
const outDir = arg('--out');
const keep = process.argv.includes('--keep');
for (const f of formats) if (!LISTS[f]) throw new Error(`unknown format ${f}`);

const t0 = Date.now();
const secs = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;

const statusOf = (list, key) => {
  const e = list.features[key];
  if (e.carried === true) return 'carried';
  if (e.carried === 'changed') return 'changed';
  return `lost (${e.kind})`;
};

async function save(name, value) {
  if (!outDir) return;
  await mkdir(outDir, { recursive: true });
  const path = join(outDir, name);
  if (value instanceof Uint8Array) await writeFile(path, value);
  else await writeFile(path, JSON.stringify(value, null, 2));
}

/** Compare one import against its source and print the report. Returns the failure count. */
function report(label, list, source, actual, bare) {
  const { expected, actual: got } = expectRoundTrip({ list, source, actual, bare });
  const diffs = diffSnapshots(expected, got);
  const moved = attribute(expected, got);
  if (!diffs.length) {
    console.log(`  ok   ${label}`);
    return { failures: 0, expected, actual: got };
  }
  console.log(`  FAIL ${label}: ${diffs.length} difference(s)`);
  for (const m of moved) {
    console.log(
      `       ${m.key} [${statusOf(list, m.key)}]: expected ${m.expected}, got ${m.actual}`,
    );
  }
  if (!moved.length) console.log('       (no catalog count moved: the catalog does not see this)');
  for (const d of diffs) {
    console.log(
      `       ${d.path}\n           expected ${d.expected}\n           got      ${d.actual}`,
    );
  }
  return { failures: 1, expected, actual: got };
}

/** Check that a format refuses a project where it should. Returns the failure count. */
async function refusal(client, p, format, expected) {
  const label = `${p.role} project refused at ${expected.at}`;
  let stage = 'export';
  try {
    if (format === 'copy') {
      const read = await readForCopy(client, p.id);
      stage = 'import';
      await copyFromRead(client, read, p.name);
    } else {
      const exported = await exportProject(client, p.id, format);
      stage = 'import';
      await importProject(client, format, exported.bytes, p.name);
    }
    stage = 'done';
  } catch (err) {
    if (stage === expected.at && expected.message.test(err.message)) {
      console.log(`  ok   ${label}: ${err.message}`);
      return 0;
    }
    console.log(`  FAIL ${label}: refused at ${stage} instead: ${err.message}`);
    return 1;
  }
  console.log(`  FAIL ${label}: the round trip went through`);
  return 1;
}

/**
 * Compare a third export with the second. Returns the failure count, which is
 * zero for a format whose list says it does not settle (`settles: false`): the
 * run still prints what changed, so a new difference is visible, but the list
 * has already said this one does not come out even.
 */
function fixedPoint(label, list, second, third, heldSlugs) {
  const diffs = diffExports(
    canonicalExport(second.bytes, second.filename, { heldSlugs }),
    canonicalExport(third.bytes, second.filename),
  );
  if (!diffs.length) {
    console.log(`  ok   ${label}, round-tripped twice`);
    return 0;
  }
  const known = list.settles === false;
  console.log(
    known
      ? `  known ${label}, round-tripped twice: the second pass changes it again, as ${list.name}'s list says`
      : `  FAIL ${label}, round-tripped twice: the second pass changed it again`,
  );
  for (const line of diffs) console.log(`       ${line}`);
  return known ? 0 : 1;
}

/** The dictionary addresses the core holds now, before an import. */
async function heldSlugs(client) {
  const vocabs = await client.vocabLayers.list();
  return new Set(
    (vocabs || [])
      .map((v) => v.config?.dict?.slug)
      .filter((slug) => typeof slug === 'string' && slug.trim())
      .map((slug) => slug.trim()),
  );
}

const core = await coreForRun({ keep });
let failures = 0;
try {
  const client = core.client;
  console.log(`core at ${core.url} (${secs()})`);
  const built = await buildKitchenSink(client, { suffix: ` ${Date.now() % 1e6}` });
  const bareId = built.projects.find((p) => p.role === 'bare').id;
  const bare = await snapshotProject(client, bareId);
  const sources = built.projects.filter((p) => p.role !== 'bare');
  const sourceSnaps = new Map();
  for (const p of sources) sourceSnaps.set(p.role, await snapshotProject(client, p.id));
  console.log(`kitchen sink built and read (${secs()})`);

  for (const format of formats) {
    const list = LISTS[format];
    console.log(`\n${list.name}`);
    for (const p of sources) {
      // A project only some formats are meant to read back (the kitchen sink says which).
      if (p.formats && !p.formats.includes(format)) continue;
      // A project refusals.mjs lists is checked for its refusal and nothing
      // else, and skipped by a format the list does not name for it.
      if (REFUSALS[p.role]) {
        const expected = REFUSALS[p.role][format];
        if (expected) failures += await refusal(client, p, format, expected);
        continue;
      }
      const source = sourceSnaps.get(p.role);
      const label = `${p.role} project`;
      if (format === 'copy') {
        failures += await copyRoundTrip(client, list, p, source, bare, label);
        continue;
      }
      const exported = await exportProject(client, p.id, format);
      await save(`${format}.${p.role}.export`, exported.bytes);
      for (const w of exported.warnings) console.log(`       export warning: ${formatMessage(w)}`);

      let imported;
      try {
        imported = await importProject(client, format, exported.bytes, p.name);
      } catch (err) {
        failures += 1;
        console.log(`  FAIL ${label}: the import refused the export: ${err.message}`);
        if (format !== 'elan') continue;
        failures += await perDocument(client, list, p, source, bare);
        continue;
      }
      for (const w of imported.warnings) console.log(`       import warning: ${formatMessage(w)}`);
      for (const n of imported.notes) console.log(`       note: ${n}`);
      const actual = await snapshotProject(client, imported.projectId);
      const out = report(label, list, source, actual, bare);
      failures += out.failures;
      await save(`${format}.${p.role}.expected.json`, out.expected);
      await save(`${format}.${p.role}.actual.json`, out.actual);
      const again = await exportProject(client, imported.projectId, format);
      await save(`${format}.${p.role}.export2`, again.bytes);
      const held = await heldSlugs(client);
      const twice = await importProject(client, format, again.bytes, p.name);
      const third = await exportProject(client, twice.projectId, format);
      await save(`${format}.${p.role}.export3`, third.bytes);
      failures += fixedPoint(label, list, again, third, held);
    }
    console.log(`(${secs()})`);
  }
} catch (err) {
  failures += 1;
  console.error(err);
} finally {
  await core.stop();
}
console.log(
  `\n${failures ? `${failures} failure(s)` : 'all round trips match their lists'}, ${secs()}`,
);
process.exit(failures ? 1 : 0);

// Copy project, compared with its source as the native round trip is, then
// the copy copied: the two copies' native exports should be the same.
async function copyRoundTrip(client, list, p, source, bare, label) {
  let copied;
  try {
    copied = await copyFromRead(client, await readForCopy(client, p.id), p.name);
  } catch (err) {
    console.log(`  FAIL ${label}: the copy failed: ${err.message}`);
    return 1;
  }
  for (const w of copied.warnings) console.log(`       copy warning: ${formatMessage(w)}`);
  const actual = await snapshotProject(client, copied.projectId);
  const out = report(label, list, source, actual, bare);
  await save(`copy.${p.role}.expected.json`, out.expected);
  await save(`copy.${p.role}.actual.json`, out.actual);
  const again = await exportProject(client, copied.projectId, 'native');
  const held = await heldSlugs(client);
  const twice = await copyFromRead(client, await readForCopy(client, copied.projectId), p.name);
  const third = await exportProject(client, twice.projectId, 'native');
  return out.failures + fixedPoint(label, list, again, third, held);
}

// Each document exported and imported on its own, compared with the source
// narrowed to that document.
async function perDocument(client, list, p, source, bare) {
  let failed = 0;
  const docs = await client.projects.listDocuments(p.id);
  const keys = source.documents.map((d) => d.key);
  // listDocuments order is the order snapshot keys were numbered in.
  const counts = new Map();
  for (const ref of docs) {
    const n = (counts.get(ref.name) ?? 0) + 1;
    counts.set(ref.name, n);
    const key = `${ref.name}#${n}`;
    if (!keys.includes(key)) throw new Error(`no document ${key} in the source snapshot`);
    const label = `${p.role} project, document ${key}`;
    const exported = await exportDocument(client, p.id, ref.id, list.id);
    for (const w of exported.warnings) console.log(`       export warning: ${formatMessage(w)}`);
    let imported;
    try {
      imported = await importProject(client, list.id, exported.bytes, p.name);
    } catch (err) {
      failed += 1;
      console.log(`  FAIL ${label}: the import refused the export: ${err.message}`);
      continue;
    }
    for (const w of imported.warnings) console.log(`       import warning: ${formatMessage(w)}`);
    for (const n of imported.notes) console.log(`       note: ${n}`);
    const narrowed = narrowTo(source, key);
    const actual = await snapshotProject(client, imported.projectId);
    failed += report(label, list, narrowed, actual, bare).failures;
    const onlyDocument = async (projectId) =>
      exportDocument(
        client,
        projectId,
        (await client.projects.listDocuments(projectId))[0].id,
        list.id,
      );
    const again = await onlyDocument(imported.projectId);
    const held = await heldSlugs(client);
    const twice = await importProject(client, list.id, again.bytes, p.name);
    failed += fixedPoint(label, list, again, await onlyDocument(twice.projectId), held);
  }
  return failed;
}

// The source as a project holding one document: the others are dropped with
// everything in them, and an entry's promoted example into a dropped document
// is dropped too (it is exported only with the document it points into).
function narrowTo(source, key) {
  const s = structuredClone(source);
  const kept = s.documents.find((d) => d.key === key);
  s.documents = [kept];
  for (const v of s.vocabularies || []) {
    for (const it of v.items) {
      const ex = it.metadata?.examples;
      if (!Array.isArray(ex)) continue;
      it.metadata.examples = ex.filter(
        (e) => !(e && typeof e === 'object' && 'document' in e) || e.document === key,
      );
      if (!it.metadata.examples.length) delete it.metadata.examples;
    }
  }
  return s;
}
