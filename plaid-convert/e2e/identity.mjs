// The identity proof of a move to planned imports: the same files imported
// by the app's code at an earlier commit and by the code in this tree, into
// one private core, must make the same project. For each case it compares
// the canonical native export, a snapshot with ids masked, the import's
// warnings and the audit operations, and fails on any difference not listed
// in EXPECTED with its reason.
//
// The earlier commit (`--base`, the commit before a format moved) is checked
// out as a git worktree beside the repo, with this tree's installed packages
// linked in, and each side runs in its own node process under its own tree's
// alias hook, so each side is its own code whole. Both write to one core
// booted from this tree, whose small routes the earlier code uses as it
// always did.
//
//   node plaid-convert/e2e/identity.mjs --base <sha> [--only <case>] [--real] [--keep]
//
// `--real` adds the real files under ~/.plaid_fixtures that are there (each
// skipped when missing, so a machine without them runs the made-up ones).
// PLAID_FIDELITY_CORE_URL and PLAID_FIDELITY_TOKEN point it at a core that is
// already up, with PLAID_IDENTITY_DB its database file for the audit rows.
//
// One side, as the runner starts it:
//   node --import <tree>/plaid-igt/e2e/live/aliases.mjs identity.mjs --side <tree> --out <dir> --cases <json>

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  mkdtempSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? null : process.argv[i + 1];
};
// A warning from a tree whose messages are data (src/messages.js) is a
// message, read in English with that tree's own formatMessage. An earlier
// tree's is text already. Loaded only in a side's run, which runs under its
// tree's aliases (plaid-igt/e2e/live/aliases.mjs), so the run needs no
// install of plaid-convert.
const sideMessages = arg('--side') && join(resolve(arg('--side')), 'plaid-convert/src/messages.js');
const { formatMessage } = {
  formatMessage: (x) => x,
  ...(sideMessages && existsSync(sideMessages)
    ? { ...(await import(pathToFileURL(sideMessages).href)) }
    : {}),
};
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})/g;
const mask = (s) => String(formatMessage(s)).replace(UUID, '#id').replace(TIME, '#time');

/**
 * The differences that are known, each with why the new path is right. `case`
 * and `what` are regular expressions over the case name and the
 * difference's kind and path.
 */
const FLEX_CASE = /^(real-)?(flextext|fwbackup)/;

/** Whether a difference `d` ({name, what, detail}) is the known one `e`. */
const expectedMatches = (e, d) => {
  if (!new RegExp(e.case).test(d.name) || !new RegExp(e.what).test(d.what)) return false;
  if (e.detail && !new RegExp(e.detail).test(d.detail)) return false;
  if (e.fewer) {
    const m = /^(\d+) -> (\d+)$/.exec(d.detail);
    if (!m || Number(m[2]) >= Number(m[1])) return false;
  }
  return true;
};

const EXPECTED = [
  {
    case: '^real-native',
    what: '^audit$',
    why:
      'An archive goes as a plan: setup, the engine and its patches become one import operation of ' +
      'the same small routes. Each layer is made with its config and no field rule (where setup ' +
      'declared the rules and the engine took them off), each document with its metadata, rows and ' +
      'references written once (where the engine set metadata again and patched entries and rows ' +
      "after), the recordings with the import's audit label. The record and the vocabularies' " +
      'marks are written in the first request only when there are several.',
  },
  {
    case: '.',
    what: '^audit$',
    why:
      'One request writes what setup, the record and the engine wrote in many: the operations are those of the ' +
      'same small routes, in the order the structure lists them (each layer with its config and rules, then each ' +
      'document), under one import operation, with no import record written and cleared and no rule put in force ' +
      'after the fact (the layers hold their rules from the request that made them). Compared as the multiset of ' +
      'rows written per kind of write.',
  },
  // A FLEx case's audit is also compared row kind by row kind, whatever
  // operation a row is filed under (`audit-rows`): only these may differ, and
  // each only the way its reason says (`detail`, over "old -> new", and
  // `fewer`, the new count below the old).
  {
    case: FLEX_CASE.source,
    what: '^audit-rows layer/assoc-editor-config-pair [|] Set editor config igt/import ',
    fewer: true,
    why:
      'The import record (R57) and the mark on the vocabulary it made are written and cleared by the old run. A ' +
      'plan sent in one request writes none, and one sent in several writes the record and the mark in its ' +
      'first request and the finish at the end, fewer writes than the old run.',
  },
  {
    case: FLEX_CASE.source,
    what: '^audit-rows layer/dissoc-editor-config-pair [|] Unset editor config igt/import ',
    detail: '^[1-9][0-9]* -> 0$',
    why: 'The record and the mark the old run cleared: a plan clears them only by deleting the record.',
  },
  {
    case: FLEX_CASE.source,
    what: '^audit-rows layer/assoc-editor-config-pair [|] Set editor config igt/fields ',
    detail: '^[2-9] -> 1$',
    why:
      "The lexicon's field list is written once, as it ends, where the old run wrote the seeded list at setup, the " +
      'merged list before the items, and the variant fields after them.',
  },
  {
    case: FLEX_CASE.source,
    what: '^audit-rows vocab-item/bulk-merge ',
    detail: '^[1-9][0-9]* -> 0$',
    why:
      "A sense's place under its entry (`parent`, `senseOrder`) and an entry's variants and components are in " +
      'its metadata when it is made, where the old run patched them in after making every item.',
  },
];

// ---------------------------------------------------------------------------
// The cases

const FIX = join(homedir(), '.plaid_fixtures');
const listFiles = (dir, re) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => re.test(f))
        .sort()
        .map((f) => join(dir, f))
    : [];

/** Real files, by case name: `{from, paths}`. Only those present. */
function realCases() {
  const out = {};
  const add = (name, from, paths, choices = undefined) => {
    if (paths.length && paths.every((p) => existsSync(p))) out[name] = { from, paths, choices };
  };
  for (const [lang, dir] of [
    ['bora', 'bora/x/doreco_bora1263_core_v2.0'],
    ['daakie', 'daakie/x/doreco_port1286_core_v2.0'],
    ['komnzo', 'komnzo/x/doreco_komn1238_core_v2.0'],
  ]) {
    const d = join(FIX, 'demo-2026-11/src', dir);
    add(`real-eaf-${lang}`, 'eaf', listFiles(d, /\.eaf$/i));
    add(`real-textgrid-${lang}`, 'textgrid', listFiles(d, /\.TextGrid$/));
  }
  add('real-eaf-demo-build', 'eaf', listFiles(join(FIX, 'demo-2026-11/build/eaf'), /\.eaf$/i));
  add(
    'real-eaf-demo-main',
    'eaf',
    listFiles(join(FIX, 'demo-2026-11/build/files/main'), /\.eaf$/i),
  );
  add(
    'real-eaf-demo-unglossed',
    'eaf',
    listFiles(join(FIX, 'demo-2026-11/build/files/unglossed'), /\.eaf$/i),
  );
  add('real-eaf-onim', 'eaf', [join(FIX, 'onim/demo-blank-morphs.eaf')]);
  for (const f of listFiles(join(FIX, 'praat/work/in'), /\.TextGrid$/)) {
    add(`real-textgrid-praat-${basename(f, '.TextGrid')}`, 'textgrid', [f]);
  }
  for (const f of listFiles(join(FIX, 'praat/work/saved'), /\.TextGrid$/)) {
    add(`real-textgrid-saved-${basename(f, '.TextGrid')}`, 'textgrid', [f]);
  }
  add(
    'real-textgrid-check',
    'textgrid',
    listFiles(join(FIX, 'textgrid-check/out/documents'), /\.TextGrid$/),
  );
  const conv = join(FIX, 'round-2026-12-08/REV-CONV4/scratch');
  add('real-srt-bora', 'srt', listFiles(join(conv, 'out-bora-srt'), /\.srt$/));
  add('real-vtt-bora', 'vtt', listFiles(join(conv, 'out-bora-vtt'), /\.vtt$/));
  // Plaid IGT archives: the kitchen sink's projects as core exported them
  // (with other apps' layers, a UD-only project, a blacklist, a bare one),
  // the fidelity suite's own, and real projects' exports.
  const sink = join(FIX, 'round-2026-12-08/CONV4/scratch/sink');
  for (const f of listFiles(sink, /\.zip$/))
    add(`real-native-sink-${basename(f, '.zip')}`, 'native', [f]);
  for (const f of listFiles(join(REPO, 'plaid-igt/e2e/fidelity/fixtures'), /\.zip$/)) {
    add(`real-native-fixture-${basename(f, '.zip')}`, 'native', [f]);
  }
  const perf = join(FIX, 'round-2026-12-07/PERF-NATIVE/scratch/zips');
  for (const name of [
    'base',
    'borrower',
    'comments',
    'vocab10',
    'vocab50',
    'fields10',
    'hosted',
    'longdoc8',
  ]) {
    add(`real-native-perf-${name}`, 'native', [join(perf, `${name}.zip`)]);
  }
  add('real-native-lezgi', 'native', [
    join(FIX, 'round-2026-12-08/CORESPEED/scratch/fixtures/lezgi-native.zip'),
  ]);
  add('real-native-kukufia', 'native', [
    join(FIX, 'demo-2026-11/lanes/IGTC/downloads/kukufia/json-Kukufia-export.zip'),
  ]);
  if (process.env.PLAID_IDENTITY_LARGE) {
    add('real-native-komnzo', 'native', [
      join(FIX, 'demo-2026-11/lanes/IGTC/downloads/project/json-Komnzo-export.zip'),
    ]);
    add('real-native-perf-x5', 'native', [join(perf, 'x5.zip')]);
    add('real-native-perf-longdoc40', 'native', [join(perf, 'longdoc40.zip')]);
  }
  // FLEx: every backup and every .flextext, each a case of its own, named by
  // its path under the fixtures.
  const flexName = (f) =>
    f
      .slice(FIX.length + 1)
      .replace(/\.(fwbackup|flextext)$/i, '')
      .replace(/[^A-Za-z0-9]+/g, '-');
  for (const f of [
    ...listFiles(FIX, /\.fwbackup$/i),
    ...listFiles(join(FIX, 'fwsamples'), /\.fwbackup$/i),
  ]) {
    add(`real-fwbackup-${flexName(f)}`, 'fwbackup', [f]);
    // With variants and complex forms, but the largest, whose run is long.
    if (statSync(f).size < 40e6) {
      add(`real-fwbackup-${flexName(f)}-variants`, 'fwbackup', [f], { variants: { value: true } });
    }
  }
  for (const dir of ['', 'onim', 'onim/control', 'onim/fixed']) {
    for (const f of listFiles(join(FIX, dir), /\.flextext$/i)) {
      add(`real-flextext-${flexName(f)}`, 'flextext', [f]);
    }
  }
  // Every .flextext at the top together, as one import of several files.
  add('real-flextext-all-top', 'flextext', listFiles(FIX, /\.flextext$/i));
  return out;
}

// ---------------------------------------------------------------------------
// One side

async function runSide(tree, outDir, caseNames, real) {
  const { default: PlaidClient } = await import(`${tree}/plaid-client-js/src/index.js`);
  // The import into a server moved to plaid-convert/tool/server.js with the
  // package's move to its own code.
  const { importFiles } = await import(
    existsSync(`${tree}/plaid-convert/tool/server.js`)
      ? `${tree}/plaid-convert/tool/server.js`
      : `${tree}/plaid-convert/src/importers.js`
  );
  const fixtures = await import(`${tree}/plaid-convert/test/fixtures.js`);
  const drivers = await import(`${tree}/plaid-igt/e2e/fidelity/drivers.mjs`);
  const { canonicalExport } = await import(`${tree}/plaid-igt/e2e/fidelity/fixedPoint.mjs`);
  // The snapshot moved into src (plaid-igt/src/fidelity) after the ELAN move.
  const { snapshotProject, stableStringify } = await import(
    existsSync(`${tree}/plaid-igt/src/fidelity/snapshot.js`)
      ? `${tree}/plaid-igt/src/fidelity/snapshot.js`
      : `${tree}/plaid-igt/e2e/fidelity/snapshot.mjs`
  );
  const { DatabaseSync } = await import('node:sqlite');
  const client = new PlaidClient(
    process.env.PLAID_FIDELITY_CORE_URL,
    process.env.PLAID_FIDELITY_TOKEN,
  );
  const db = new DatabaseSync(process.env.PLAID_IDENTITY_DB, { readOnly: true });

  // Every request the side sends, counted.
  const realFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = (url, opts) => {
    requests += 1;
    return realFetch(url, opts);
  };

  // The made-up ELAN file with its transcription tier named for a language
  // (abc) and its translation tier in English, as FieldWorks names tiers.
  const langEaf = () => {
    let text = new TextDecoder().decode(fixtures.eaf('lang.eaf', { media: null }).bytes);
    text = text
      .replace('<TIER TIER_ID="A" ', '<TIER TIER_ID="Text-txt-abc" ')
      .replaceAll('PARENT_REF="A"', 'PARENT_REF="Text-txt-abc"')
      .replace('<TIER TIER_ID="ft@A" ', '<TIER TIER_ID="A-ft-eng" ');
    return { name: 'lang.eaf', bytes: new TextEncoder().encode(text) };
  };
  const made = {
    eaf: { from: 'eaf', files: [fixtures.eaf(), fixtures.wav()] },
    textgrid: { from: 'textgrid', files: [fixtures.ALL().textgrid].flat() },
    srt: { from: 'srt', files: [fixtures.ALL().srt].flat() },
    vtt: { from: 'vtt', files: [fixtures.ALL().vtt].flat() },
    'eaf-chosen': {
      from: 'eaf',
      files: [fixtures.eaf(), fixtures.wav()],
      choices: {
        roles: { value: { ':utterance/ft:ft': 'off' } },
        fieldNames: { value: { ':utterance/wd:wd/mb:mb/ge:ge': 'Gloss' } },
        recordMediaName: { value: false },
      },
    },
    'textgrid-chosen': {
      from: 'textgrid',
      files: [fixtures.ALL().textgrid].flat(),
      choices: {
        roles: { value: { 'utterance:TextGrid/translation:TextGrid (same times)': 'utterance' } },
      },
    },
    'srt-chosen': {
      from: 'srt',
      files: [fixtures.ALL().srt].flat(),
      choices: { recordMediaName: { value: false } },
    },
    'eaf-recordings': {
      from: 'eaf',
      files: [
        fixtures.eaf('lake.eaf', { media: ['left.wav', 'right.wav'] }),
        fixtures.wav('left.wav'),
        fixtures.wav('right.wav', 5),
      ],
      choices: { recordings: { value: { 'lake.eaf': 'right.wav' } } },
    },
    'eaf-two': {
      from: 'eaf',
      files: [fixtures.eaf('lake.eaf'), fixtures.eaf('lake two.eaf'), fixtures.wav()],
    },
    // On the new side, run as the screen runs it (runPlannedImport): one
    // request a document, the import record in the first and cleared after.
    'eaf-two-split': {
      from: 'eaf',
      files: [fixtures.eaf('lake.eaf'), fixtures.eaf('lake two.eaf'), fixtures.wav()],
      limits: {},
    },
    // FLEx, made up: a .flextext, and a backup plain, with the shapes real
    // projects have, with what the import never reads, and with every
    // question answered otherwise than suggested.
    flextext: { from: 'flextext', files: [fixtures.ALL().flextext].flat() },
    'flextext-chosen': {
      from: 'flextext',
      files: [fixtures.ALL().flextext].flat(),
      choices: { analysisWss: { value: ['fr'] } },
    },
    fwbackup: { from: 'fwbackup', files: [fixtures.fwbackup()] },
    'fwbackup-real-shapes': {
      from: 'fwbackup',
      files: [fixtures.fwbackup('Lake.fwbackup', { realShapes: true })],
    },
    'fwbackup-unread': {
      from: 'fwbackup',
      files: [fixtures.fwbackup('Lake.fwbackup', { unread: true })],
    },
    'fwbackup-chosen': {
      from: 'fwbackup',
      files: [fixtures.fwbackup('Lake.fwbackup', { realShapes: true })],
      choices: {
        analysisWss: { value: ['en'] },
        lexiconName: { value: 'Lake words' },
        variants: { value: true },
      },
    },
  };
  const runMod = await import(`${tree}/plaid-igt/src/import/runProjectImport.js`);
  const importers = await import(`${tree}/plaid-convert/src/importers.js`);
  // Whether this tree plans its FLEx imports (and sends them the screen's
  // way, through importFiles, like every other planned format).
  const flexPlanned = existsSync(`${tree}/plaid-igt/src/import/flex/plan.js`);
  // A case with `limits` is imported as the screen would with a server of
  // that request size, on a tree that plans its imports.
  const importCase = async (kase, choices) => {
    if (!kase.limits || !runMod.runPlannedImport) {
      return importFiles(client, { from: kase.from, files: kase.files, choices });
    }
    const review = importers.reviewSource(await importers.readSource(kase.from, kase.files), {
      choices,
      limits: await client.server.limits(),
      // An import into a server, so fresh ids, as importFiles mints them.
      // A tree before ids were passed in leaves this out.
      mint: (await import(`${tree}/plaid-client-js/src/ids.js`)).uuidv7,
    });
    const planMod = await import(`${tree}/plaid-igt/src/import/elan/plan.js`);
    const { projectId, result } = await runMod.runPlannedImport({
      client,
      kind: 'ELAN',
      structure: review.plan(),
      operation: planMod.ELAN_OPERATION,
      limits: kase.limits,
    });
    return { projectId, warnings: result.warnings, notes: review.notes };
  };
  const reals = real ? realCases() : {};

  // "Add documents from ELAN, Praat or subtitles" (ImportElanDocuments.jsx),
  // as the screen runs it on this tree: the files read and built by the
  // shared review session, then written into `projectId`.
  const session = await import(`${tree}/plaid-igt/src/import/elan/session.js`);
  const { matchMediaFiles } = await import(`${tree}/plaid-igt/src/import/elan/buildDocuments.js`);
  const { priorImports } = await import(`${tree}/plaid-igt/src/import/stamps.js`);
  const { missingFields } = await import(`${tree}/plaid-igt/src/import/elan/fieldTargets.js`);
  const projectMod = await import(`${tree}/plaid-igt/src/import/project.js`);
  const { getIgnoredTokensConfig } = await import(
    `${tree}/plaid-igt/src/utils/tokenizationUtils.js`
  );
  const planMod = existsSync(`${tree}/plaid-igt/src/import/elan/plan.js`)
    ? await import(`${tree}/plaid-igt/src/import/elan/plan.js`)
    : null;
  const ingestMod = planMod ? await import(`${tree}/plaid-igt/src/import/ingest.js`) : null;
  const engine = planMod ? null : await import(`${tree}/plaid-igt/src/import/elan/importEngine.js`);
  const addDocuments = async (projectId, files, priorMode) => {
    const asFiles = files.map((f) => new File([f.bytes], f.name));
    const { eafs, media } = session.partitionPicked(asFiles);
    const parsed = [];
    for (const f of eafs) parsed.push(await session.readAnnotationFile(f));
    let project = await client.projects.get(projectId);
    let s = session.adoptBatch(session.emptySession(), parsed);
    const build = session.sessionBuild(s, {
      media: matchMediaFiles(parsed, media),
      ignoredTokens: getIgnoredTokensConfig(project),
    });
    if (!build) throw new Error('the batch does not build');
    const prior = await priorImports(client, projectId);
    if (planMod) {
      const structure = planMod.planElanAddition(build, { project, prior }, { priorMode });
      const done = await ingestMod.ingestStructure(client, structure, {
        operation: planMod.ELAN_OPERATION,
      });
      return {
        ...structure.results,
        recordingsAdded: structure.results.recordingsAdded + done.recordingsAdded,
        warnings: [...structure.warnings.map((w) => w.text), ...done.warnings],
      };
    }
    const fields = missingFields(project, build.schema.fields);
    if (
      fields.length ||
      projectMod.missingOrthographies(project, build.schema.orthographies).length
    ) {
      await projectMod.createFields(client, project, fields);
      await projectMod.addOrthographies(client, project, build.schema.orthographies);
    }
    const res = await engine.runElanImport({ client, projectId, build, prior, priorMode });
    return res;
  };
  const additions = {
    'add-textgrid-to-eaf': { base: made.eaf, add: made.textgrid.files, mode: 'skip' },
    'add-eaf-again-skip': { base: made.eaf, add: made.eaf.files, mode: 'skip' },
    'add-eaf-again-replace': { base: made.eaf, add: made.eaf.files, mode: 'replace' },
    'add-eaf-again-copy': { base: made.eaf, add: made.eaf.files, mode: 'copy' },
    'add-srt-to-textgrid': { base: made.textgrid, add: made.srt.files, mode: 'skip' },
    // Tier names that declare languages, added to a project whose languages
    // record is there and empty (as Settings saves one with nothing typed):
    // the addition records them over the record as read, a cell whose
    // `expected` holds camelCase keys a client must not re-case.
    'add-languages-over-empty-record': {
      base: made.eaf,
      add: [langEaf()],
      mode: 'skip',
      prepare: (projectId) =>
        client.projects.setConfig(projectId, 'igt', 'languages', {
          object: {
            name: '',
            glottocode: '',
            iso639P3: '',
            tag: '',
            latitude: null,
            longitude: null,
          },
          meta: {
            name: '',
            glottocode: '',
            iso639P3: '',
            tag: '',
            latitude: null,
            longitude: null,
          },
        }),
    },
    // The same over a record that names a language and no code: left as it is.
    'add-languages-over-a-name': {
      base: made.eaf,
      add: [langEaf()],
      mode: 'skip',
      prepare: (projectId) =>
        client.projects.setConfig(projectId, 'igt', 'languages', {
          object: {
            name: 'Lake',
            glottocode: '',
            iso639P3: '',
            tag: '',
            latitude: null,
            longitude: null,
          },
          meta: {
            name: '',
            glottocode: '',
            iso639P3: '',
            tag: '',
            latitude: null,
            longitude: null,
          },
        }),
    },
  };
  const realAdd = (name, from, into) =>
    reals[from] &&
    reals[into] && {
      base: {
        from: reals[into].from,
        files: reals[into].paths.map((p) => ({
          name: basename(p),
          bytes: new Uint8Array(readFileSync(p)),
        })),
      },
      add: reals[from].paths.map((p) => ({
        name: basename(p),
        bytes: new Uint8Array(readFileSync(p)),
      })),
      mode: 'skip',
    };
  if (real) {
    additions['add-real-textgrid-daakie-to-eaf-daakie'] = realAdd(
      'x',
      'real-textgrid-daakie',
      'real-eaf-daakie',
    );
    additions['add-real-eaf-demo-main-to-eaf-demo-build'] = realAdd(
      'x',
      'real-eaf-demo-main',
      'real-eaf-demo-build',
    );
  }

  // "Add to a lexicon you maintain" (ImportFlexProject.jsx, lexicon mode
  // existing): a backup imported into a new project that borrows the lexicon
  // an earlier import made, its entries added to it. The old screen's run on
  // a tree that does not plan FLEx, the plan on one that does.
  const choicesMod = await import(`${tree}/plaid-igt/src/import/flex/choices.js`);
  const { matchRecordings } = await import(`${tree}/plaid-igt/src/import/flex/recordings.js`);
  const engineMod = flexPlanned
    ? null
    : await import(`${tree}/plaid-igt/src/import/flex/importEngine.js`);
  const intoLexicon = async (files, vocabId, projectName) => {
    const read = await choicesMod.readFlexFiles(
      'fwbackup',
      files.map((f) => new File([f.bytes], f.name)),
    );
    const build = choicesMod.buildFlexDocuments('fwbackup', read.ir);
    const d = choicesMod.flexDefaults(read.ir, build);
    const recordings = matchRecordings({
      documents: build.documents,
      selected: new Set(d.texts),
      mediaFiles: read.media,
      maxBytes: null,
    });
    const warnings = [
      ...read.ir.warnings,
      ...build.documents.flatMap((doc) =>
        doc.warnings.map((w) => `${doc.name}: ${formatMessage(w)}`),
      ),
    ];
    if (flexPlanned) {
      // As the screen runs it: the lexicon read as the run starts, the
      // import planned from it and sent.
      const { runFlexImport } = await import(`${tree}/plaid-igt/src/import/flex/run.js`);
      const existing = await client.vocabLayers.get(vocabId, true);
      const { projectId, result } = await runFlexImport({
        client,
        source: { format: 'fwbackup', ir: read.ir, build },
        choices: { projectName, recordings, lexicon: { existing } },
        sourceName: files[0].name,
      });
      return { projectId, warnings: [...warnings, ...result.warnings] };
    }
    const chosen = choicesMod.selectedBuild(build, new Set(d.texts), recordings);
    const live = engineMod.deriveImportConfig(read.ir, chosen, {
      analysisWss: d.analysisWss,
      posWs: d.posWs,
      lexiconFields: d.lexiconFields,
    });
    const config = choicesMod.runConfig(live, d.orthographyNames, d.variants);
    const vocab = await client.vocabLayers.get(vocabId);
    const { projectId, result } = await runMod.runProjectImport({
      client,
      kind: choicesMod.FLEX_FORMATS.fwbackup.kind,
      source: files[0].name,
      setupData: choicesMod.flexSetupData({
        projectName,
        config,
        vocabularies: [{ id: vocab.id, name: vocab.name, isCustom: false }],
      }),
      vocabId: vocab.id,
      run: ({ projectId: id, vocabId: v, shouldStop, onEntriesMade }) =>
        engineMod.runImport({
          operation: choicesMod.FLEX_FORMATS.fwbackup.operation,
          format: 'fwbackup',
          client,
          projectId: id,
          build: chosen,
          lexicon: read.ir.lexicon,
          config,
          vocabId: v,
          shouldStop,
          onEntriesMade,
        }),
    });
    return { projectId, warnings: [...warnings, ...(result?.warnings ?? [])] };
  };
  const realBackup = (rel) => {
    const p = join(FIX, rel);
    return existsSync(p) ? [{ name: basename(p), bytes: new Uint8Array(readFileSync(p)) }] : null;
  };
  const intoCases = {
    // The same lexicon again, with French first: every sense is there already.
    'fwbackup-into-existing-same': [fixtures.fwbackup('Lake.fwbackup', { realShapes: true })],
    // Another project's lexicon: every entry is new to it.
    ...(real && realBackup('fwsamples/Xibe_sjo.fwbackup')
      ? { 'real-fwbackup-into-existing-Xibe': realBackup('fwsamples/Xibe_sjo.fwbackup') }
      : {}),
  };
  for (const name of caseNames) {
    if (!intoCases[name]) continue;
    const out = { name };
    const first = await importCase(made.fwbackup, { name: { value: `identity ${name} home` } });
    const home = await client.projects.get(first.projectId);
    const vocabId = home.vocabs[0].id;
    const before = requests;
    const t0 = performance.now();
    let second;
    try {
      second = await intoLexicon(intoCases[name], vocabId, `identity ${name}`);
    } catch (e) {
      out.refused = mask(e.message);
    }
    if (second) {
      out.seconds = (performance.now() - t0) / 1000;
      out.requests = requests - before;
      out.warnings = second.warnings.map(mask);
      out.notes = [];
      const ex = await drivers.exportProject(client, second.projectId, 'native');
      out.native = [...canonicalExport(ex.bytes, ex.filename)].sort().map(mask);
      out.snapshot = JSON.parse(
        mask(stableStringify(await snapshotProject(client, second.projectId))),
      );
      out.audit = db
        .prepare(
          `SELECT o.op_type AS type, o.description, g.kind, g.message,
                  (SELECT count(*) FROM audit_writes a WHERE a.op_id = o.id) AS writes
             FROM operations o LEFT JOIN operation_groups g ON g.id = o.group_id
            WHERE o.project_id = ? ORDER BY o.ts, o.id`,
        )
        .all(second.projectId)
        .map((r) => ({ ...r, description: mask(r.description ?? '') }));
      await client.projects.delete(second.projectId);
    }
    await client.projects.delete(first.projectId);
    writeFileSync(join(outDir, `${name}.json`), JSON.stringify(out, null, 1));
    console.log(`  ${name}: ${out.seconds?.toFixed(1)} s, ${out.requests} requests`);
  }

  for (const name of caseNames) {
    const addition = additions[name];
    if (intoCases[name]) continue;
    if (addition) {
      const out = { name };
      const made0 = await importFiles(client, {
        from: addition.base.from,
        files: addition.base.files,
        choices: { name: { value: `identity ${name}` } },
      });
      const before = requests;
      const t0 = performance.now();
      try {
        if (addition.prepare) await addition.prepare(made0.projectId);
        const res = await addDocuments(made0.projectId, addition.add, addition.mode);
        out.seconds = (performance.now() - t0) / 1000;
        out.requests = requests - before;
        out.warnings = res.warnings.map(mask);
        out.notes = [
          JSON.stringify(Object.fromEntries(Object.entries(res).filter(([k]) => k !== 'warnings'))),
        ];
      } catch (e) {
        out.refused = mask(e.message);
      }
      const ex = await drivers.exportProject(client, made0.projectId, 'native');
      out.native = [...canonicalExport(ex.bytes, ex.filename)].sort().map(mask);
      out.snapshot = JSON.parse(
        mask(stableStringify(await snapshotProject(client, made0.projectId))),
      );
      out.audit = [];
      await client.projects.delete(made0.projectId);
      writeFileSync(join(outDir, `${name}.json`), JSON.stringify(out, null, 1));
      console.log(
        `  ${name}: ${out.seconds?.toFixed(1)} s, ${out.requests} requests${out.refused ? ` refused ${out.refused}` : ''}`,
      );
      continue;
    }
    const kase =
      made[name] ??
      (reals[name] && {
        from: reals[name].from,
        choices: reals[name].choices,
        files: reals[name].paths.map((p) => ({
          name: basename(p),
          bytes: new Uint8Array(readFileSync(p)),
        })),
      });
    if (!kase) continue;
    const out = { name };
    const before = requests;
    const t0 = performance.now();
    let imported;
    try {
      imported = await importCase(kase, {
        ...(kase.choices || {}),
        name: { value: `identity ${name}` },
      });
    } catch (e) {
      out.refused = mask(e.message);
      writeFileSync(join(outDir, `${name}.json`), JSON.stringify(out, null, 1));
      console.log(`  ${name}: refused (${e.message.slice(0, 120)})`);
      continue;
    }
    out.seconds = (performance.now() - t0) / 1000;
    out.requests = requests - before;
    out.warnings = imported.warnings.map(mask);
    out.notes = imported.notes.map(mask);
    const ex = await drivers.exportProject(client, imported.projectId, 'native');
    out.native = [...canonicalExport(ex.bytes, ex.filename)].sort().map(mask);
    out.snapshot = JSON.parse(
      mask(stableStringify(await snapshotProject(client, imported.projectId))),
    );
    out.audit = db
      .prepare(
        `SELECT o.op_type AS type, o.description, g.kind, g.message,
                (SELECT count(*) FROM audit_writes a WHERE a.op_id = o.id) AS writes
           FROM operations o LEFT JOIN operation_groups g ON g.id = o.group_id
          WHERE o.project_id = ? ORDER BY o.ts, o.id`,
      )
      .all(imported.projectId)
      .map((r) => ({ ...r, description: mask(r.description ?? '') }));
    await client.projects.delete(imported.projectId);
    writeFileSync(join(outDir, `${name}.json`), JSON.stringify(out, null, 1));
    console.log(`  ${name}: ${out.seconds.toFixed(1)} s, ${out.requests} requests`);
  }
}

// ---------------------------------------------------------------------------
// Comparing the sides

/** Rows written per kind of write and group kind, which a reordering keeps. */
const auditTally = (ops) => {
  const t = {};
  for (const o of ops || []) {
    const k = `${o.type} | ${o.description.replace(/"[^"]*"/g, '"…"')} | ${o.kind ?? '-'} ${o.message ?? '-'}`;
    t[k] = (t[k] ?? 0) + o.writes;
  }
  return t;
};

/** Rows written per kind of write, whatever operation each is filed under. */
const auditRows = (ops) => {
  const t = {};
  for (const o of ops || []) {
    const k = `${o.type} | ${o.description.replace(/"[^"]*"/g, '"…"')}`;
    t[k] = (t[k] ?? 0) + o.writes;
  }
  return t;
};

function compareCase(name, a, b) {
  const diffs = [];
  const add = (what, detail) => diffs.push({ name, what, detail });
  if (a.refused || b.refused) {
    if (a.refused !== b.refused)
      add('refused', `base ${a.refused ?? 'imported'} / new ${b.refused ?? 'imported'}`);
    if (!a.snapshot) return diffs;
  }
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const show = (x) => String(JSON.stringify(x)).slice(0, 300);
  if (!same(a.warnings, b.warnings))
    add('warnings', `base ${show(a.warnings)} / new ${show(b.warnings)}`);
  if (!same(a.notes, b.notes)) add('notes', `base ${show(a.notes)} / new ${show(b.notes)}`);
  if (!same(a.native, b.native)) {
    const x = new Set(a.native);
    const y = new Set(b.native);
    const only = (p, q) => [...p].filter((l) => !q.has(l)).slice(0, 5);
    add(
      'native',
      `only base ${JSON.stringify(only(x, y))} / only new ${JSON.stringify(only(y, x))}`,
    );
  }
  if (!same(a.snapshot, b.snapshot)) {
    const walk = (p, q, path = '') => {
      if (same(p, q)) return;
      if (p && q && typeof p === 'object' && typeof q === 'object') {
        for (const k of new Set([...Object.keys(p), ...Object.keys(q)]))
          walk(p[k], q[k], `${path}.${k}`);
        return;
      }
      add(
        `snapshot${path}`,
        `base ${JSON.stringify(p)?.slice(0, 160)} / new ${JSON.stringify(q)?.slice(0, 160)}`,
      );
    };
    walk(a.snapshot, b.snapshot);
  }
  if (FLEX_CASE.test(name)) {
    const ra = auditRows(a.audit);
    const rb = auditRows(b.audit);
    for (const k of [...new Set([...Object.keys(ra), ...Object.keys(rb)])].sort()) {
      if (ra[k] !== rb[k]) add(`audit-rows ${k}`, `${ra[k] ?? 0} -> ${rb[k] ?? 0}`);
    }
  }
  const ta = auditTally(a.audit);
  const tb = auditTally(b.audit);
  if (!same(a.audit, b.audit)) {
    const keys = [...new Set([...Object.keys(ta), ...Object.keys(tb)])].sort();
    const tally = keys
      .filter((k) => ta[k] !== tb[k])
      .map((k) => `${k}: ${ta[k] ?? 0} -> ${tb[k] ?? 0}`);
    add(
      'audit',
      tally.length ? tally.join('; ') : 'same rows per kind, in another order or grouping',
    );
  }
  return diffs;
}

// ---------------------------------------------------------------------------
// The runner

const NODE = process.execPath;

function linkModules(from, to) {
  for (const pkg of ['plaid-igt', 'plaid-client-js', 'plaid-ui', 'plaid-convert', 'plaid-ud']) {
    const src = join(from, pkg, 'node_modules');
    const dst = join(to, pkg, 'node_modules');
    if (!existsSync(src) || existsSync(dst) || !existsSync(join(to, pkg))) continue;
    mkdirSync(dst);
    for (const e of readdirSync(src)) {
      if (e === '@larc-iu') continue;
      symlinkSync(join(src, e), join(dst, e));
    }
    if (existsSync(join(src, '@larc-iu'))) {
      mkdirSync(join(dst, '@larc-iu'));
      symlinkSync('../../../plaid-client-js', join(dst, '@larc-iu', 'plaid-client'));
      symlinkSync('../../../plaid-ui', join(dst, '@larc-iu', 'plaid-ui'));
    }
  }
}

function side(tree, outDir, cases, real) {
  mkdirSync(outDir, { recursive: true });
  const r = spawnSync(
    NODE,
    [
      '--max-old-space-size=6144',
      '--no-warnings',
      '--import',
      join(tree, 'plaid-igt/e2e/live/aliases.mjs'),
      fileURLToPath(import.meta.url),
      '--side',
      tree,
      '--out',
      outDir,
      '--cases',
      JSON.stringify(cases),
      ...(real ? ['--real'] : []),
    ],
    { stdio: 'inherit', env: process.env, cwd: join(tree, 'plaid-igt') },
  );
  if (r.status !== 0) throw new Error(`the side in ${tree} failed`);
}

async function runAll() {
  const base = arg('--base');
  if (!base) throw new Error('--base <commit> is required');
  const only = arg('--only');
  const real = process.argv.includes('--real');
  const keep = process.argv.includes('--keep');
  const scratch = mkdtempSync(join(process.env.TMPDIR || '/tmp', 'plaid-identity-'));
  const baseTree = join(scratch, 'base');
  const git = (...a) => {
    const r = spawnSync('git', ['-C', REPO, ...a], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  git('worktree', 'add', '--detach', baseTree, base);
  linkModules(REPO, baseTree);
  let core = null;
  try {
    if (!process.env.PLAID_FIDELITY_CORE_URL) {
      const { coreForRun } = await import('../../plaid-igt/e2e/fidelity/core.mjs');
      core = await coreForRun({});
      process.env.PLAID_FIDELITY_CORE_URL = core.url;
      process.env.PLAID_FIDELITY_TOKEN = core.client.token;
      process.env.PLAID_IDENTITY_DB = join(core.dir, 'plaid.db');
    }
    const names = [
      'eaf',
      'eaf-chosen',
      'eaf-recordings',
      'eaf-two',
      'eaf-two-split',
      'textgrid',
      'textgrid-chosen',
      'srt',
      'srt-chosen',
      'vtt',
      'add-textgrid-to-eaf',
      'add-eaf-again-skip',
      'add-eaf-again-replace',
      'add-eaf-again-copy',
      'add-srt-to-textgrid',
      'add-languages-over-empty-record',
      'add-languages-over-a-name',
      'flextext',
      'flextext-chosen',
      'fwbackup',
      'fwbackup-real-shapes',
      'fwbackup-unread',
      'fwbackup-chosen',
      'fwbackup-into-existing-same',
      ...(real
        ? [
            'real-fwbackup-into-existing-Xibe',
            ...Object.keys(realCases()),
            'add-real-textgrid-daakie-to-eaf-daakie',
            'add-real-eaf-demo-main-to-eaf-demo-build',
          ]
        : []),
    ].filter((n) => !only || n.startsWith(only));
    console.log(`base ${base}`);
    side(baseTree, join(scratch, 'out-base'), names, real);
    console.log('new');
    side(REPO, join(scratch, 'out-new'), names, real);
    const all = [];
    const timings = [];
    for (const n of names) {
      const fa = join(scratch, 'out-base', `${n}.json`);
      const fb = join(scratch, 'out-new', `${n}.json`);
      if (!existsSync(fa) || !existsSync(fb)) continue;
      const a = JSON.parse(readFileSync(fa, 'utf8'));
      const b = JSON.parse(readFileSync(fb, 'utf8'));
      timings.push({ name: n, base: [a.seconds, a.requests], new: [b.seconds, b.requests] });
      all.push(...compareCase(n, a, b));
    }
    let unlisted = 0;
    for (const d of all) {
      const known = EXPECTED.find((e) => expectedMatches(e, d));
      if (!known) unlisted += 1;
      console.log(`${known ? 'KNOWN' : 'DIFF '} ${d.name} ${d.what}: ${d.detail}`);
    }
    for (const t of timings) {
      console.log(
        `time ${t.name}: base ${t.base[0]?.toFixed(1)} s ${t.base[1]} requests, new ${t.new[0]?.toFixed(1)} s ${t.new[1]} requests`,
      );
    }
    console.log(`identity: ${names.length} cases, ${unlisted} unlisted differences (${scratch})`);
    process.exitCode = unlisted ? 1 : 0;
  } finally {
    if (core) await core.stop();
    git('worktree', 'remove', '--force', baseTree);
    if (!keep) rmSync(scratch, { recursive: true, force: true });
  }
}

if (arg('--side')) {
  await runSide(
    arg('--side'),
    arg('--out'),
    JSON.parse(arg('--cases')),
    process.argv.includes('--real'),
  );
} else {
  await runAll();
}
