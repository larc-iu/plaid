// The identity proof of a change to the export side: every export of the
// same projects, written by the app's code at an earlier commit and by the
// code in this tree, must be the same bytes. For each project it exports every
// format with its default preset and with a preset that changes its options,
// at the project scope, the scope of two documents and of one, and one
// document as of a past time, and compares the file name, the warnings, the
// whole file and each file inside a zip. Any difference fails the run.
//
// The projects are imported once into one private core by this tree's
// importers: the fidelity kitchen sink (comments, guidelines, another app's
// layers, relations, media, the sense tree), every made-up fixture of the
// converter, and with `--real` the real files under ~/.plaid_fixtures that are
// there (FLEx backups, ELAN corpora, a CLDF dataset, Plaid IGT archives), each
// skipped when missing. Each side runs in its own node process under its own
// tree's alias hook, with its clock stopped at one time, so a file's date and
// a zip's entry times are the same on both sides and nothing is masked.
//
//   node plaid-convert/e2e/exportIdentity.mjs --base <sha> [--real] [--only <case>] [--keep]
//     [--new-env 'TZ=Asia/Tokyo LANG=sv_SE.UTF-8 LC_ALL=sv_SE.UTF-8']
//
// Each difference is told as one of content, of order alone (every differing
// file holds the same lines in another order) or of zip headers alone.
//
// Not exercised: the options no changed preset flips (ELAN tier names and
// field subsets, FLEx field, metadata and language maps, CLDF extras, the
// LaTeX rows, sentence fields and a subset of vocabularies, TextGrid field
// subsets and orthographies), `zip: false`, cancellation, retries, failed
// reads, a historical read of a state that differs from now (the as-of time
// is the end of setup), and the converter's own path (bb convert-parity).
//
// The earlier commit is checked out as a git worktree beside the repo, with
// this tree's installed packages linked in (as identity.mjs does).
// PLAID_FIDELITY_CORE_URL and PLAID_FIDELITY_TOKEN point it at a core that is
// already up.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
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
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
// The hash of a file's lines sorted, which two files share when they hold the
// same lines in another order: how `--order` tells a change of order alone.
const linesSha = (bytes) => sha(new TextDecoder().decode(bytes).split('\n').sort().join('\n'));

// The one time both sides' clocks read.
const FIXED = Date.parse('2026-12-08T12:34:56.789Z');

// ---------------------------------------------------------------------------
// The cases

const FIX = join(homedir(), '.plaid_fixtures');
const files = (paths) =>
  paths.map((p) => ({ name: basename(p), bytes: new Uint8Array(readFileSync(p)) }));
const listDir = (dir, re) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => re.test(f))
        .sort()
        .map((f) => join(dir, f))
    : [];

/** Real files, by case name: `{from, paths}`. Only those present. */
function realCases() {
  const out = {};
  const add = (name, from, paths) => {
    if (paths.length && paths.every((p) => existsSync(p))) out[name] = { from, paths };
  };
  // The four smallest FLEx sample backups, and two real projects' backups.
  const samples = listDir(join(FIX, 'fwsamples'), /\.fwbackup$/)
    .map((p) => [statSync(p).size, p])
    .sort((a, b) => a[0] - b[0])
    .slice(0, 4)
    .map(([, p]) => p);
  for (const [i, p] of samples.entries()) add(`real-fwbackup-sample${i + 1}`, 'fwbackup', [p]);
  add('real-fwbackup-sena2', 'fwbackup', [join(FIX, 'fwsamples/Sena 2 2026-06-09 1659.fwbackup')]);
  add('real-fwbackup-manipuri', 'fwbackup', [join(FIX, 'manipuri.fwbackup')]);
  add('real-flextext-lezgi', 'flextext', [join(FIX, 'lezgi.flextext')]);
  add('real-eaf-demo-build', 'eaf', listDir(join(FIX, 'demo-2026-11/build/eaf'), /\.eaf$/i));
  add(
    'real-eaf-komnzo',
    'eaf',
    listDir(join(FIX, 'demo-2026-11/src/komnzo/x/doreco_komn1238_core_v2.0'), /\.eaf$/i),
  );
  add(
    'real-textgrid-daakie',
    'textgrid',
    listDir(join(FIX, 'demo-2026-11/src/daakie/x/doreco_port1286_core_v2.0'), /\.TextGrid$/),
  );
  add('real-cldf-gitksan', 'cldf', [join(FIX, 'eval-2026-11/FAIR/zips/igt-gitksan.zip')]);
  add('real-native-kukufia', 'native', [
    join(FIX, 'round-2026-12-07/CONVSCOPE/out/kukufia-native.zip'),
  ]);
  add('real-native-sink', 'native', [
    join(FIX, 'round-2026-12-08/REV-CONV4/scratch/sink-main.zip'),
  ]);
  return out;
}

// Each format's options changed from its default preset's, as a person
// changes them on the Export screen.
const VARIANTS = {
  plaintext: (o) => ({
    includeVocabularies: true,
    options: {
      ...o,
      wordLine: 'surface',
      numberSentences: false,
      includeHeader: false,
      orthographies: [],
    },
  }),
  flextext: (o) => ({ options: { ...o, citationForms: false, lexicon: false } }),
  cldf: (o) => ({ options: { ...o, dictionary: false, includeMedia: false } }),
  elan: (o) => ({
    includeVocabularies: true,
    options: {
      ...o,
      segmentMorphemes: !o.segmentMorphemes,
      affixMarkers: false,
      perSpeaker: false,
      includeMedia: false,
    },
  }),
  textgrid: (o) => ({
    includeVocabularies: true,
    options: { ...o, wordLine: 'surface', perSpeaker: false, includeMedia: false },
  }),
  srt: (o, layers) => ({
    options: { ...o, speaker: false, includeMedia: false, sentField: layers.sentFields[0] ?? null },
  }),
  vtt: (o, layers) => ({
    options: { ...o, speaker: false, includeMedia: false, sentField: layers.sentFields[0] ?? null },
  }),
  latex: (o) => ({
    options: { ...o, includeHeader: false, vocabulary: { include: true, scope: 'all' } },
  }),
  'plaid-igt-json': (o) => ({ options: { ...o, includeMedia: false } }),
};
const FORMATS = Object.keys(VARIANTS);

// ---------------------------------------------------------------------------
// The setup: every case imported into the core, by this tree

async function runSetup(manifestPath, caseNames, real) {
  const { default: PlaidClient } = await import(`${REPO}/plaid-client-js/src/index.js`);
  const { importFiles } = await import(`${REPO}/plaid-convert/tool/server.js`);
  const fixtures = await import(`${REPO}/plaid-convert/test/fixtures.js`);
  const { buildKitchenSink } = await import(`${REPO}/plaid-igt/e2e/fidelity/kitchenSink.mjs`);
  const client = new PlaidClient(
    process.env.PLAID_FIDELITY_CORE_URL,
    process.env.PLAID_FIDELITY_TOKEN,
  );
  const made = Object.fromEntries(
    Object.entries(fixtures.ALL()).map(([from, f]) => [`made-${from}`, { from, files: f }]),
  );
  const reals = real ? realCases() : {};
  const projects = [];
  for (const name of caseNames) {
    const t0 = performance.now();
    try {
      let projectId;
      if (name === 'kitchen-sink') {
        // Every project the kitchen sink builds: the main one, a blacklist,
        // twins, a bare one and one of another app's layers alone.
        const built = await buildKitchenSink(client, { suffix: ' (export identity)' });
        for (const p of built.projects) projects.push({ name: `sink-${p.role}`, projectId: p.id });
        console.log(`  imported ${name} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
        continue;
      } else {
        const kase =
          made[name] ??
          (reals[name] && { from: reals[name].from, files: files(reals[name].paths) });
        if (!kase) continue;
        ({ projectId } = await importFiles(client, {
          from: kase.from,
          files: kase.files,
          choices: { name: { value: `export identity ${name}` } },
        }));
      }
      projects.push({ name, projectId });
      console.log(`  imported ${name} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    } catch (e) {
      console.log(`  ${name}: not imported (${String(e.message).slice(0, 160)})`);
    }
  }
  writeFileSync(manifestPath, JSON.stringify({ projects, asOf: new Date().toISOString() }));
}

// ---------------------------------------------------------------------------
// One side: every export of every project, its clock stopped

function stopClock() {
  const RealDate = Date;
  class StoppedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(FIXED);
      else super(...args);
    }
    static now() {
      return FIXED;
    }
  }
  globalThis.Date = StoppedDate;
}

async function runSide(tree, manifestPath, outDir) {
  const { default: PlaidClient } = await import(`${tree}/plaid-client-js/src/index.js`);
  const { runExport } = await import(`${tree}/plaid-igt/src/export/runExport.js`);
  const { newPreset } = await import(`${tree}/plaid-igt/src/export/presets.js`);
  const { discoverExportLayers } = await import(`${tree}/plaid-igt/src/export/exportLayers.js`);
  const { readLanguages } = await import(`${tree}/plaid-igt/src/domain/igtConfig.js`);
  const { unzipSync } = await import(`${tree}/plaid-igt/node_modules/fflate/esm/index.mjs`);
  const client = new PlaidClient(
    process.env.PLAID_FIDELITY_CORE_URL,
    process.env.PLAID_FIDELITY_TOKEN,
  );
  const { projects, asOf } = JSON.parse(readFileSync(manifestPath, 'utf8'));
  stopClock();
  for (const { name, projectId } of projects) {
    const t0 = performance.now();
    const project = await client.projects.get(projectId);
    const layers = discoverExportLayers(project);
    const docs = await client.projects.listDocuments(projectId);
    const scopes = [
      ['project', { type: 'project' }],
      ...(docs.length >= 2
        ? [['two', { type: 'documents', ids: [docs[docs.length - 1].id, docs[0].id] }]]
        : []),
      ...(docs.length ? [['one', { type: 'document', id: docs[0].id }]] : []),
    ];
    const out = {};
    let n = 0;
    for (const format of FORMATS) {
      const base = newPreset(format, layers, 'Identity', readLanguages(project.config));
      const presets = [
        ['default', base],
        ['changed', { ...base, ...VARIANTS[format](base.options || {}, layers) }],
      ];
      const runs = [];
      for (const [p, preset] of presets)
        for (const [s, scope] of scopes) runs.push([`${p}/${s}`, preset, scope, null]);
      if (docs.length && (format === 'plaid-igt-json' || format === 'elan')) {
        runs.push(['default/one-as-of', base, { type: 'document', id: docs[0].id }, asOf]);
      }
      for (const [key, preset, scope, at] of runs) {
        const record = {};
        try {
          const r = await runExport({ client, project, preset, scope, asOf: at });
          const bytes = new Uint8Array(await r.blob.arrayBuffer());
          record.filename = r.filename;
          // A warning from this tree's code is a message (src/messages.js),
          // read in English. An earlier tree's is text already.
          record.warnings = r.warnings.map(formatMessage);
          record.sha = sha(bytes);
          record.size = bytes.length;
          record.lines = linesSha(bytes);
          if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
            record.entries = Object.entries(unzipSync(bytes)).map(([path, b]) => [
              path,
              sha(b),
              b.length,
              linesSha(b),
            ]);
          }
        } catch (e) {
          record.error = String(e.message);
        }
        out[`${format}/${key}`] = record;
        n += 1;
      }
    }
    writeFileSync(join(outDir, `${name}.json`), JSON.stringify(out));
    console.log(`  ${name}: ${n} exports in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  }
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

function child(tree, args, env = {}) {
  const r = spawnSync(
    NODE,
    [
      '--max-old-space-size=6144',
      '--no-warnings',
      '--import',
      join(tree, 'plaid-igt/e2e/live/aliases.mjs'),
      fileURLToPath(import.meta.url),
      ...args,
    ],
    { stdio: 'inherit', env: { ...process.env, ...env }, cwd: join(tree, 'plaid-igt') },
  );
  if (r.status !== 0) throw new Error(`the run in ${tree} failed`);
}

// Every difference of bytes, and its kind: zip headers only, order only, or content.
const orders = [];

function compare(name, a, b) {
  const diffs = [];
  for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    const x = a[key];
    const y = b[key];
    if (!x || !y) {
      diffs.push(`${name} ${key}: only on ${x ? 'base' : 'new'}`);
      continue;
    }
    if (JSON.stringify(x) === JSON.stringify(y)) continue;
    if (x.error !== y.error) diffs.push(`${name} ${key}: error base ${x.error} / new ${y.error}`);
    if (x.filename !== y.filename)
      diffs.push(`${name} ${key}: filename ${x.filename} / ${y.filename}`);
    if (JSON.stringify(x.warnings) !== JSON.stringify(y.warnings)) {
      diffs.push(
        `${name} ${key}: warnings base ${JSON.stringify(x.warnings).slice(0, 300)} / new ${JSON.stringify(y.warnings).slice(0, 300)}`,
      );
    }
    if (x.sha !== y.sha) {
      const ex = new Map((x.entries || []).map(([p, h]) => [p, h]));
      const ey = new Map((y.entries || []).map(([p, h]) => [p, h]));
      const paths = [...new Set([...ex.keys(), ...ey.keys()])].filter(
        (p) => ex.get(p) !== ey.get(p),
      );
      const order =
        JSON.stringify((x.entries || []).map((e) => e[0])) !==
        JSON.stringify((y.entries || []).map((e) => e[0]));
      // What kind of difference it is: a zip whose files are all the same,
      // in the same order, differs in its headers alone (entry times). Else
      // it is one of order when every differing file holds the same lines in
      // another order, and otherwise one of content.
      const lx = new Map((x.entries || []).map((e) => [e[0], e[3]]));
      const ly = new Map((y.entries || []).map((e) => [e[0], e[3]]));
      let kind;
      if (x.entries && y.entries && !paths.length && !order) kind = 'zip headers only';
      else if (
        x.entries && y.entries
          ? !order && paths.every((p) => lx.get(p) && lx.get(p) === ly.get(p))
          : !x.entries && !y.entries && x.lines === y.lines
      ) {
        kind = 'order only';
      } else kind = 'content';
      orders.push({ name, key, kind, paths });
      diffs.push(
        `${name} ${key}: ${kind}${paths.length ? ` in ${paths.slice(0, 5).join(', ')}` : ''}${order ? ', entry order differs' : ''}`,
      );
    }
  }
  return diffs;
}

async function runAll() {
  const base = arg('--base');
  if (!base) throw new Error('--base <commit> is required');
  const only = arg('--only');
  // `--new-env 'TZ=Asia/Tokyo LANG=sv_SE.UTF-8'` runs the new side alone with
  // those variables, so a dependence on the machine's time zone or language
  // shows as a difference.
  const newEnv = Object.fromEntries(
    (arg('--new-env') || '')
      .split(/\s+/)
      .filter(Boolean)
      .map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]),
  );
  const real = process.argv.includes('--real');
  const keep = process.argv.includes('--keep');
  const scratch = mkdtempSync(join(process.env.TMPDIR || '/tmp', 'plaid-export-identity-'));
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
    }
    const madeNames = ['eaf', 'textgrid', 'srt', 'vtt', 'flextext', 'fwbackup', 'cldf'].map(
      (f) => `made-${f}`,
    );
    const names = ['kitchen-sink', ...madeNames, ...(real ? Object.keys(realCases()) : [])].filter(
      (n) => !only || n.startsWith(only),
    );
    const manifest = join(scratch, 'manifest.json');
    console.log('importing');
    child(REPO, [
      '--setup',
      manifest,
      '--cases',
      JSON.stringify(names),
      ...(real ? ['--real'] : []),
    ]);
    for (const [side, tree] of [
      ['base', baseTree],
      ['new', REPO],
    ]) {
      console.log(`${side} (${side === 'base' ? base : 'this tree'})`);
      mkdirSync(join(scratch, `out-${side}`));
      child(
        tree,
        ['--side', tree, '--manifest', manifest, '--out', join(scratch, `out-${side}`)],
        side === 'new' ? newEnv : {},
      );
    }
    const { projects } = JSON.parse(readFileSync(manifest, 'utf8'));
    const all = [];
    let exports = 0;
    const perFormat = {};
    for (const { name } of projects) {
      const a = JSON.parse(readFileSync(join(scratch, 'out-base', `${name}.json`), 'utf8'));
      const b = JSON.parse(readFileSync(join(scratch, 'out-new', `${name}.json`), 'utf8'));
      exports += Object.keys(b).length;
      for (const key of Object.keys(b)) {
        const f = key.split('/')[0];
        perFormat[f] ??= { exports: 0, refused: 0 };
        perFormat[f].exports += 1;
        if (b[key].error) perFormat[f].refused += 1;
      }
      all.push(...compare(name, a, b));
    }
    for (const d of all) console.log(`DIFF ${d}`);
    const count = (k) => orders.filter((o) => o.kind === k).length;
    console.log(
      `kinds: ${orders.length} exports differ in bytes: ${count('zip headers only')} in zip headers only, ${count('order only')} in the order of their lines only, ${count('content')} in content`,
    );
    for (const [f, c] of Object.entries(perFormat)) {
      console.log(
        `format ${f}: ${c.exports} exports compared (${c.refused} refused alike on both sides)`,
      );
    }
    console.log(
      `export identity: ${projects.length} projects, ${exports} exports, ${all.length} differences (${scratch})`,
    );
    process.exitCode = all.length ? 1 : 0;
  } finally {
    if (core) await core.stop();
    git('worktree', 'remove', '--force', baseTree);
    if (!keep) rmSync(scratch, { recursive: true, force: true });
  }
}

if (arg('--setup')) {
  await runSetup(arg('--setup'), JSON.parse(arg('--cases')), process.argv.includes('--real'));
} else if (arg('--side')) {
  await runSide(arg('--side'), arg('--manifest'), arg('--out'));
} else {
  await runAll();
}
