// Parity between the converter's reading of a plan and core itself: the same
// imports run against a private plaid-core, as the app sends them, and read
// with no server as the converter reads them (src/planReads.js), then each
// project is snapshotted by the fidelity suite's `snapshotProject` and
// `snapshotOfReads` (ids masked by construction) and exported to every
// format, and the two sides are compared. The converter's side is
// snapshotted and exported from what it reads as (`reads`), with no client.
// Any difference fails the run unless EXCEPTIONS names it with its reason,
// but for a comment's author, which is listed per case (AUTHOR_CASES).
// The import warnings are compared too.
//
// The inputs are the made-up fixtures of every import format
// (test/fixtures.js), and the fidelity kitchen sink built on the core and
// exported as a Plaid IGT archive, which holds what the fixtures cannot:
// comments, guidelines, another app's layers, relations, tagsets, the sense
// tree, media and provenance. Each fixture is imported a second time with
// a choice changed from what describe gives (CHOSEN), so the path a
// person's answers take is compared against core too. Then the scenarios of
// test/planScenarios.js, each plan sent to core as the app sends one and
// read back, check that core still gives the outcome the reader gives.
// Last, the validator's cases (test/validateScenarios.js): each plan sent
// to core as one body, and core's answer held to what validate says.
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
import { exportProject, importFiles } from '../tool/server.js';
import { uuidv7 } from '../src/client/ids.js';
import { EXPORTS, exportReads, importWithoutServer } from '../src/convert.js';
import { formatMessage } from '../src/messages.js';
import { ALL, answered, eaf, wav } from '../test/fixtures.js';
import { PLAN_SCENARIOS } from '../test/planScenarios.js';
import { VALIDATE_SCENARIOS } from '../test/validateScenarios.js';
import { validate } from '../src/validate.js';
import { readsOfPlan } from '../src/planReads.js';
import { readProject } from '../../plaid-igt/src/domain/readProject.js';
import { ingestLimitsFor } from '../../plaid-igt/src/import/ingest.js';
import { runPlannedImport } from '../../plaid-igt/src/import/runProjectImport.js';

/** The keys of a plan the server reads, as the sender sends them. */
const wireOf = ({ project, deletedDocuments, documents }) => ({
  project,
  ...(deletedDocuments ? { deletedDocuments } : {}),
  ...(documents ? { documents } : {}),
});

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? null : process.argv[i + 1];
};
const only = arg('--only');
const keep = process.argv.includes('--keep');
const noNative = process.argv.includes('--no-native');

/**
 * The differences that are known, each with why the converter differs from
 * core there by design. `case` and `where` are matched against the case name
 * and the difference's path (or the export file's name), as regular
 * expressions.
 */
const EXCEPTIONS = [];

const excepted = (caseName, where) =>
  EXCEPTIONS.find((e) => new RegExp(e.case).test(caseName) && new RegExp(e.where).test(where));

// A comment keeps the author its source names (commentSources), where core
// makes the person who imports the author of every comment. Of the kitchen
// sink's authors, core's own user is masked on both sides already. The other,
// its contributor, is put in core's user's place on the plan's side, so the
// rest is compared as before. AUTHOR_CASES lists, case by case, where that
// changes the plan's side: a change anywhere else is a difference, and so is
// a listed place where nothing changed. Each comment's author on the plan's
// side is also checked against the archive's own comment of the same body,
// so a comment given the wrong one of two authors shows too.
const SOURCE_AUTHORS = [{ email: 'contributor@example.com', name: 'Cora Contributor' }];
const AUTHORS_WHY =
  "a comment keeps its source's author, where core makes the importer the author of every comment";
const AUTHOR_CASES = {
  'native-main': ['snapshot', 'plaid-igt-json:documents/Story the dog.json'],
};
const escaped = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const asImporter = (text, user) =>
  SOURCE_AUTHORS.reduce(
    (t, a) =>
      t
        // A snapshot's comment, as JSON on one line.
        .split(`"author":${JSON.stringify(a.email)}`)
        .join(`"author":${JSON.stringify(user)}`)
        // An archive's comment, its author's id and name.
        .replace(
          new RegExp(
            `("author": \\{\\s*"id": )${escaped(JSON.stringify(a.email))}(,\\s*"name": )${escaped(JSON.stringify(a.name))}`,
            'g',
          ),
          `$1${JSON.stringify(user)}$2${JSON.stringify(user.split('@')[0])}`,
        ),
    text,
  );

/**
 * Each comment the plan reads whose author is not the author the archive
 * `bytes` gives the comment of the same body. A body the archive gives two
 * authors is not checked.
 */
function authorsAsArchived(bytes, reads) {
  const byBody = new Map();
  for (const [path, entry] of Object.entries(unzipSync(bytes))) {
    if (!/^(documents|vocabularies)\/.*\.json$/.test(path)) continue;
    for (const c of JSON.parse(strFromU8(entry)).comments || []) {
      const author = c.author?.id ?? null;
      byBody.set(c.body, byBody.has(c.body) && byBody.get(c.body) !== author ? undefined : author);
    }
  }
  const read = [...reads.comments, ...Object.values(reads.vocabComments).flat()];
  return read
    .filter((c) => byBody.get(c.body) !== undefined && byBody.get(c.body) !== c.authorId)
    .map((c) => `a comment's author is ${c.authorId}, the archive's ${byBody.get(c.body)}`);
}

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
    // The user's display name, the local part of the address by default.
    .split(`"${user.split('@')[0]}"`)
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
      return `line ${i + 1}: core ${JSON.stringify((x[i] ?? '').slice(0, 160))} / plan ${JSON.stringify((y[i] ?? '').slice(0, 160))}`;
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
  // The translation picked for the sentences, the transcription its field.
  textgrid: {
    roles: { 'translation:TextGrid': 'utterance', 'utterance:TextGrid': 'sentenceField' },
  },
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
  // The sentences of the made-up input, which nothing in an ELAN file or a
  // TextGrid states, unless the case gives them to another tier.
  const sentencesGiven = Object.values(choices.roles?.value ?? {}).includes('utterance');
  const given = sentencesGiven ? choices : answered(from, choices);
  const named = { ...given, name: { value: `${caseName} parity` } };
  let onCore;
  let onPlan;
  try {
    onCore = await importFiles(core.client, { from, files, choices: named });
  } catch (e) {
    report(caseName, 'import', 'core', `core refused the import: ${e.message}`);
    return;
  }
  // The side core is compared with: the plan as the converter reads it.
  try {
    onPlan = await importWithoutServer(files, { from, choices: named, mint: uuidv7 });
  } catch (e) {
    report(caseName, 'import', 'plan', `the plan was not read: ${e.message}`);
    return;
  }

  // A warning is a message (src/messages.js), read in English.
  const warn = (w) => w.map((x) => maskText(String(formatMessage(x)), user));
  if (stableStringify(warn(onCore.warnings)) !== stableStringify(warn(onPlan.warnings))) {
    report(
      caseName,
      'warnings',
      'import',
      `core ${JSON.stringify(warn(onCore.warnings)).slice(0, 300)} / plan ${JSON.stringify(warn(onPlan.warnings)).slice(0, 300)}`,
    );
  }

  const a = maskSnapshot(await snapshotProject(core.client, onCore.projectId), user);
  const planSnap = JSON.stringify(await snapshotOfReads(onPlan.reads));
  const b = maskSnapshot(JSON.parse(asImporter(planSnap, user)), user);
  // Where the plan's side changes, it is listed.
  const authored = new Set();
  if (asImporter(planSnap, user) !== planSnap) authored.add('snapshot');
  for (const d of diffSnapshots(a, b, { limit: 50 })) {
    report(caseName, 'snapshot', d.path, `core ${d.expected} / plan ${d.actual}`);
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
      y = await exportReads(onPlan.reads, to, { exportedAt: new Date().toISOString() });
    } catch (e) {
      y = { error: e.message };
    }
    if (x.error || y.error) {
      if (maskText(x.error ?? '', user) !== maskText(y.error ?? '', user)) {
        report(
          caseName,
          'export',
          to,
          `core ${x.error ?? 'exported'} / plan ${y.error ?? 'exported'}`,
        );
      }
      continue;
    }
    if (stableStringify(warn(x.warnings)) !== stableStringify(warn(y.warnings))) {
      report(
        caseName,
        'export warnings',
        to,
        `core ${JSON.stringify(warn(x.warnings)).slice(0, 200)} / plan ${JSON.stringify(warn(y.warnings)).slice(0, 200)}`,
      );
    }
    const ex = exportEntries(x.files, user);
    const ey = exportEntries(y.files, user);
    for (const [path, text] of Object.entries(ey)) {
      const other = asImporter(text, user);
      if (other !== text) {
        ey[path] = maskText(other, user);
        authored.add(`${to}:${path}`);
      }
    }
    for (const path of new Set([...Object.keys(ex), ...Object.keys(ey)])) {
      if (ex[path] === ey[path]) continue;
      const detail =
        ex[path] === undefined || ey[path] === undefined
          ? `only on ${ex[path] === undefined ? 'the plan' : 'core'}`
          : firstDifference(ex[path], ey[path]);
      report(caseName, 'export', `${to}:${path}`, detail);
    }
  }
  const listed = new Set(AUTHOR_CASES[caseName] || []);
  for (const where of authored) {
    if (listed.has(where)) {
      results.push({
        caseName,
        kind: 'authors',
        where,
        detail: 'comment authors',
        known: AUTHORS_WHY,
      });
    } else {
      report(caseName, 'authors', where, 'a comment keeps an author no listed case allows here');
    }
  }
  for (const where of listed) {
    if (!authored.has(where)) {
      report(caseName, 'authors', where, 'listed in AUTHOR_CASES, and no comment author differs');
    }
  }
  if (from === 'native') {
    for (const problem of authorsAsArchived(files[0].bytes, onPlan.reads)) {
      report(caseName, 'authors', 'archive', problem);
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
  // token names), masked.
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
    // no more than the plan reader assumes: a dictionary's address the
    // source still held would otherwise be taken on core alone.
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
  // The plan scenarios, each checked to be core's own outcome: the plans
  // sent to core as the app sends one and read back, and read by the reader.
  if (!only || only === 'rules') {
    const onCore = (client) => async (structure) => {
      const limits = ingestLimitsFor(await client.server.limits());
      await runPlannedImport({
        client,
        kind: 'Scenario',
        structure,
        operation: { label: 'Import scenario', kind: 'import', ref: 'format:scenario' },
        limits,
      });
      return readProject(client, structure.project.id, { users: true, tokenLayers: true });
    };
    for (const scenario of PLAN_SCENARIOS) {
      const outcome = async (importPlan) => {
        try {
          return stableStringify(await scenario.run(importPlan));
        } catch (e) {
          return `threw ${e.message}`;
        }
      };
      const want = stableStringify(scenario.expect);
      const fromCore = await outcome(onCore(core.client));
      const fromPlan = await outcome(readsOfPlan);
      if (fromCore !== want)
        report('plan scenarios', 'core', scenario.name, `expected ${want}, core gave ${fromCore}`);
      if (fromPlan !== want)
        report(
          'plan scenarios',
          'plan',
          scenario.name,
          `expected ${want}, the plan gave ${fromPlan}`,
        );
    }
    console.log(`  plan scenarios: ${PLAN_SCENARIOS.length} compared`);
  }
  // The validator's cases: each plan sent to core as one body, as an
  // import, and core's answer held to what validate says of it: taken or
  // refused alike, at the part the case names (coreAt), which is where
  // validate's own problem is or starts.
  if (!only || only === 'validate') {
    const send = (structure) =>
      core.client.withOperation(
        'Validate scenario',
        () => core.client.imports.ingest(wireOf(structure)),
        { kind: 'import', ref: 'format:scenario' },
      );
    const startsAt = (at, start) =>
      start === '' || at === start || at.startsWith(`${start}.`) || at.startsWith(`${start}[`);
    for (const scenario of VALIDATE_SCENARIOS) {
      const { plan, before } = scenario.make();
      let snapshot;
      if (before) {
        await send(before);
        // As the client reads a project, token layers and all.
        snapshot = await readProject(core.client, before.project.id, { tokenLayers: true });
        if (scenario.snapshotEdit) scenario.snapshotEdit(snapshot);
      }
      let fromCore;
      try {
        await send(plan);
        fromCore = { taken: true };
      } catch (e) {
        if (!e.status) throw e;
        fromCore = {
          status: e.status,
          at: e.responseData?.at ?? null,
          error: e.responseData?.error,
        };
      }
      const { problems, unchecked } = await validate(plan, {
        snapshot,
        now: new Date().toISOString(),
      });
      const said = problems[0];
      const coreAt = scenario.coreAt === undefined ? scenario.at : scenario.coreAt;
      const shown = said
        ? `${said.at}: ${formatMessage({ message: said.message, values: said.values })}`
        : 'taken';
      if (scenario.at === undefined) {
        if (!fromCore.taken !== !!scenario.coreRefuses) {
          report('validate', 'core', scenario.name, `core answered ${JSON.stringify(fromCore)}`);
        }
        if (unchecked.length > 0 !== !!scenario.unchecked) {
          report('validate', 'plan', scenario.name, `unchecked: ${unchecked.length}`);
        }
      } else if (fromCore.taken) {
        report('validate', 'core', scenario.name, `core took it, validate said ${shown}`);
      } else if (fromCore.at !== coreAt) {
        report(
          'validate',
          'core',
          scenario.name,
          `core refused at ${JSON.stringify(fromCore.at)} (${fromCore.status} ${fromCore.error}), the case says ${JSON.stringify(coreAt)}`,
        );
      }
      if (scenario.at === undefined ? said : !said || said.at !== scenario.at) {
        report(
          'validate',
          'plan',
          scenario.name,
          `the case says ${scenario.at}, validate said ${shown}`,
        );
      } else if (said && coreAt !== null && !startsAt(said.at, coreAt)) {
        report(
          'validate',
          'plan',
          scenario.name,
          `${said.at} does not start with core's ${coreAt}`,
        );
      }
    }
    console.log(`  validate scenarios: ${VALIDATE_SCENARIOS.length} compared`);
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
