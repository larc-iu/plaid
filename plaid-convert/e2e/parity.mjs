// Parity between the converter's stand-in for core and core itself: the same
// imports run against a private plaid-core and against the stand-in, then
// each project is read back by the fidelity suite's `snapshotProject` (ids
// masked by construction) and exported to every format, and the two sides
// are compared. A format whose importer plans what it makes (ELAN, TextGrid,
// SRT, VTT) is not imported into the stand-in: its plan is sent to core's
// `/imports` on one side and read as the project it would make on the other
// (src/planReads.js), which is what the converter exports from. Every
// converter side is snapshotted and exported from what it reads as
// (`reads`), with no client. Any difference fails the run unless EXCEPTIONS
// names it with its reason. The import warnings are compared too.
//
// The inputs are the made-up fixtures of every import format
// (test/fixtures.js), and the fidelity kitchen sink built on the core and
// exported as a Plaid IGT archive, which holds what the fixtures cannot:
// comments, guidelines, another app's layers, relations, tagsets, the sense
// tree, media and provenance. Each fixture is imported a second time with
// a choice changed from the screen's suggestion (CHOSEN), so the path a
// person's answers take is compared against core too.
//
// Run from plaid-igt, as `bb convert-parity` and the nightly's `bb fidelity` do:
//   node --import ./e2e/live/aliases.mjs ../plaid-convert/e2e/parity.mjs [--only <case>] [--keep]
// PLAID_FIDELITY_CORE_URL and PLAID_FIDELITY_TOKEN point it at a core that is
// already up (see plaid-igt/e2e/fidelity/core.mjs).

import { unzipSync, strFromU8 } from 'fflate';
import { coreForRun } from '../../plaid-igt/e2e/fidelity/core.mjs';
import { exportProject as fidelityExport } from '../../plaid-igt/e2e/fidelity/drivers.mjs';
import { buildKitchenSink } from '../../plaid-igt/e2e/fidelity/kitchenSink.mjs';
import {
  snapshotOfReads,
  snapshotProject,
  stableStringify,
} from '../../plaid-igt/src/fidelity/snapshot.js';
import { diffSnapshots } from '../../plaid-igt/src/test/fidelity/compare.js';
import { memCore, STAND_IN_USER } from '../src/core/memCore.js';
import { importFiles } from '../src/importers.js';
import { EXPORTS, exportProject, exportReads, importWithoutServer } from '../src/convert.js';
import { ALL, eaf, wav } from '../test/fixtures.js';
import { SCENARIOS } from '../test/scenarios.js';

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? null : process.argv[i + 1];
};
const only = arg('--only');
const keep = process.argv.includes('--keep');
const noNative = process.argv.includes('--no-native');

/**
 * The differences that are known, each with why it is not the stand-in's to
 * fix. `case` and `where` are matched against the case name and the
 * difference's path (or the export file's name), as regular expressions.
 */
const EXCEPTIONS = [];

const excepted = (caseName, where) =>
  EXCEPTIONS.find((e) => new RegExp(e.case).test(caseName) && new RegExp(e.where).test(where));

// ---- normalizing what differs by design ---------------------------------------

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})/g;
// The LaTeX book spells an id in letters, two to a character (latexBook.js).
const LETTER_ID = /\b[a-p]{72}\b/g;

/** Text with ids, times and the user's own name masked. */
const maskText = (s, user) =>
  s
    .replace(UUID, '#id')
    .replace(LETTER_ID, '#id')
    .replace(TIME, '#time')
    .split(user)
    .join('#user')
    .split(STAND_IN_USER)
    .join('#user')
    // Each user's display name, the local part of the address by default.
    .split(`"${user.split('@')[0]}"`)
    .join('"#username"')
    .split(`"${STAND_IN_USER.split('@')[0]}"`)
    .join('"#username"');

/** A snapshot with the users' ids put the same on both sides. */
const maskSnapshot = (snap, user) => JSON.parse(maskText(JSON.stringify(snap), user));

/** An export's files as `{path: text-or-bytes}`, unzipped when zipped, masked. */
function exportEntries(files, user) {
  const out = {};
  for (const f of files) {
    const zipped = f.bytes[0] === 0x50 && f.bytes[1] === 0x4b;
    const entries = zipped ? unzipSync(f.bytes) : { [f.name]: f.bytes };
    for (const [path, bytes] of Object.entries(entries)) {
      const name = maskText(path, user);
      const text = /\.(wav|mp3|ogg|flac|m4a|mp4|webm|pdf|png|jpg)$/i.test(path)
        ? null
        : strFromU8(bytes);
      out[name] = text === null ? `bytes:${bytes.length}:${hash(bytes)}` : maskText(text, user);
    }
  }
  return out;
}

const hash = (bytes) => {
  let h = 0x811c9dc5;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193);
  return (h >>> 0).toString(16);
};

/** The first line two texts differ on, cut short. */
const firstDifference = (a, b) => {
  const x = a.split('\n');
  const y = b.split('\n');
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] !== y[i]) {
      return `line ${i + 1}: core ${JSON.stringify((x[i] ?? '').slice(0, 160))} / stand-in ${JSON.stringify((y[i] ?? '').slice(0, 160))}`;
    }
  }
  return 'same lines, different bytes';
};

/**
 * A choice changed from the screen's suggestion, per format: what the
 * describe test pins, run against core. `{id: value}`.
 */
const CHOSEN = {
  fwbackup: { analysisWss: ['en'], lexiconName: 'Lake words', variants: true },
  flextext: { analysisWss: ['fr'] },
  cldf: { glossScope: 'Word', groupBy: '__single__' },
  eaf: {
    roles: { ':utterance/ft:ft': 'off' },
    fieldNames: { ':utterance/wd:wd/mb:mb/ge:ge': 'Gloss' },
    recordMediaName: false,
  },
  // The translation picked for the sentences: the TextGrid is read again.
  textgrid: { roles: { 'utterance:TextGrid/translation:TextGrid (same times)': 'utterance' } },
  srt: { recordMediaName: false },
  vtt: { recordMediaName: false },
  lexicon: { conflict: 'new', columns: { 3: '__ignore__' } },
};
const asChoices = (values) =>
  Object.fromEntries(Object.entries(values).map(([id, value]) => [id, { value }]));

// ---- one case -------------------------------------------------------------------

const results = [];
const report = (caseName, kind, where, detail) => {
  const known = excepted(caseName, where);
  results.push({ caseName, kind, where, detail, known: known?.why ?? null });
};

async function runCase(core, caseName, { from, files, choices = {} }) {
  const user = core.user;
  const named = { ...choices, name: { value: `${caseName} parity` } };
  let onCore;
  let onMem;
  try {
    onCore = await importFiles(core.client, { from, files, choices: named });
  } catch (e) {
    report(caseName, 'import', 'core', `core refused the import: ${e.message}`);
    return;
  }
  // The side core is compared with: the plan as the converter reads it, or
  // the stand-in.
  try {
    onMem = await importWithoutServer(files, { from, choices: named });
  } catch (e) {
    report(caseName, 'import', 'stand-in', `the stand-in refused the import: ${e.message}`);
    return;
  }
  for (const g of onMem.gaps) report(caseName, 'gap', 'stand-in', g);

  const warn = (w) => w.map((x) => maskText(String(x), user));
  if (stableStringify(warn(onCore.warnings)) !== stableStringify(warn(onMem.warnings))) {
    report(
      caseName,
      'warnings',
      'import',
      `core ${JSON.stringify(warn(onCore.warnings)).slice(0, 300)} / stand-in ${JSON.stringify(warn(onMem.warnings)).slice(0, 300)}`,
    );
  }

  const a = maskSnapshot(await snapshotProject(core.client, onCore.projectId), user);
  const b = maskSnapshot(await snapshotOfReads(onMem.reads), user);
  for (const d of diffSnapshots(a, b, { limit: 50 })) {
    report(caseName, 'snapshot', d.path, `core ${d.expected} / stand-in ${d.actual}`);
  }

  for (const to of Object.keys(EXPORTS)) {
    let x;
    let y;
    try {
      x = await exportProject(core.client, onCore.projectId, to);
    } catch (e) {
      x = { error: e.message };
    }
    try {
      y = await exportReads(onMem.reads, to, { exportedAt: new Date().toISOString() });
    } catch (e) {
      y = { error: e.message };
    }
    if (x.error || y.error) {
      if (maskText(x.error ?? '', user) !== maskText(y.error ?? '', user)) {
        report(
          caseName,
          'export',
          to,
          `core ${x.error ?? 'exported'} / stand-in ${y.error ?? 'exported'}`,
        );
      }
      continue;
    }
    if (stableStringify(warn(x.warnings)) !== stableStringify(warn(y.warnings))) {
      report(
        caseName,
        'export warnings',
        to,
        `core ${JSON.stringify(warn(x.warnings)).slice(0, 200)} / stand-in ${JSON.stringify(warn(y.warnings)).slice(0, 200)}`,
      );
    }
    const ex = exportEntries(x.files, user);
    const ey = exportEntries(y.files, user);
    for (const path of new Set([...Object.keys(ex), ...Object.keys(ey)])) {
      if (ex[path] === ey[path]) continue;
      const detail =
        ex[path] === undefined || ey[path] === undefined
          ? `only on ${ex[path] === undefined ? 'the stand-in' : 'core'}`
          : firstDifference(ex[path], ey[path]);
      report(caseName, 'export', `${to}:${path}`, detail);
    }
  }
  // What the case made on core goes, its own vocabularies with it, so the
  // run can be repeated against a core kept up (PLAID_FIDELITY_CORE_URL):
  // a dictionary address an earlier run's import holds would otherwise be
  // taken on core alone.
  await core.client.projects.delete(onCore.projectId);
  console.log(`  ${caseName}: compared`);
}

// ---- the run ----------------------------------------------------------------------

const t0 = Date.now();
const core = await coreForRun({ keep });
try {
  // The user core's writes are made as (core.mjs's admin, or whoever the
  // token names), masked on both sides with the stand-in's own.
  core.user = process.env.PLAID_FIDELITY_USER ?? 'fidelity@example.com';
  console.log(`core at ${core.url} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);

  const cases = Object.entries(ALL()).flatMap(([from, files]) => [
    [from, { from, files }],
    ...(CHOSEN[from]
      ? [[`${from}-chosen`, { from, files, choices: asChoices(CHOSEN[from]) }]]
      : []),
  ]);
  // One recording kept of the two an .eaf names, which a browser would mix.
  // Two documents whose names sort against the order their ids are minted
  // in, so a reader that lists documents in another order shows.
  cases.push([
    'eaf-two-order',
    { from: 'eaf', files: [eaf('zebra.eaf', { media: null }), eaf('apple.eaf', { media: null })] },
  ]);
  cases.push([
    'eaf-recordings',
    {
      from: 'eaf',
      files: [
        eaf('lake.eaf', { media: ['left.wav', 'right.wav'] }),
        wav('left.wav'),
        wav('right.wav', 5),
      ],
      choices: asChoices({ recordings: { 'lake.eaf': 'right.wav' } }),
    },
  ]);
  // The kitchen sink, as an archive core wrote: every project it builds.
  if (!noNative && (!only || only.startsWith('native'))) {
    const built = await buildKitchenSink(core.client, { suffix: ` ${Date.now() % 1e6}` });
    for (const p of built.projects) {
      // The twins project holds two vocabularies of one name, which the
      // archive export refuses by ruling: there is no archive to import.
      try {
        const { bytes } = await fidelityExport(core.client, p.id, 'native');
        cases.push([
          `native-${p.role}`,
          { from: 'native', files: [{ name: `${p.role}.zip`, bytes }] },
        ]);
      } catch (e) {
        console.log(`  native-${p.role}: no archive (${e.message})`);
      }
    }
    // The sources go before their archives are imported, so that core holds
    // no more than the stand-in does: a dictionary's address the source
    // still held would otherwise be taken on core alone.
    for (const p of [...built.projects].reverse()) {
      await core.client.projects
        .delete(p.id)
        .catch((e) => console.log(`  ${p.role} not deleted: ${e.message}`));
    }
  }
  for (const [caseName, input] of cases) {
    if (only && !caseName.startsWith(only)) continue;
    await runCase(core, caseName, input);
  }
  // The rules, each checked to be core's own outcome on core and on the stand-in.
  if (!only || only === 'rules') {
    for (const scenario of SCENARIOS) {
      const outcome = async (client) => {
        try {
          return stableStringify(await scenario.run(client));
        } catch (e) {
          return `threw ${e.message}`;
        }
      };
      const want = stableStringify(scenario.expect);
      const onCore = await outcome(core.client);
      const onMem = await outcome(memCore().client);
      if (onCore !== want)
        report('rules', 'core', scenario.name, `expected ${want}, core gave ${onCore}`);
      if (onMem !== want)
        report('rules', 'stand-in', scenario.name, `expected ${want}, the stand-in gave ${onMem}`);
    }
    console.log(`  rules: ${SCENARIOS.length} scenarios compared`);
  }
} finally {
  await core.stop();
}

const unknown = results.filter((r) => !r.known);
const known = results.filter((r) => r.known);
for (const r of results) {
  console.log(
    `${r.known ? 'KNOWN' : 'DIFF '} ${r.caseName} ${r.kind} ${r.where}: ${r.detail}${r.known ? ` (${r.known})` : ''}`,
  );
}
const used = new Set(known.map((r) => r.known));
const stale = EXCEPTIONS.filter((e) => !used.has(e.why));
for (const e of stale) console.log(`UNUSED exception (${e.case} ${e.where}): ${e.why}`);
console.log(
  `parity: ${unknown.length} unlisted differences, ${known.length} listed, ${stale.length} unused exceptions (${((Date.now() - t0) / 1000).toFixed(0)}s)`,
);
process.exit(unknown.length || stale.length ? 1 : 0);
