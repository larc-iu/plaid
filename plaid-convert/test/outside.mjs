// The packed package, checked from outside the repository, as someone who
// installs it meets it. CI runs it on Node 24, 22 and 20 on Linux and on
// Node 24 on Windows and macOS (ci.yml), and the release runs it on the
// tarball it then publishes (release.yml).
//
//   node --import ../plaid-igt/e2e/live/aliases.mjs test/outside.mjs inputs <dir>
//       writes the made-up inputs of test/fixtures.js, one folder per format
//       (fixtures.js needs the repository's fflate, hence the aliases)
//   node test/outside.mjs check <tarball> <inputs dir> <work dir> [--expect <digest.json>]
//       needs nothing but Node and its own npm
//
// `check` reads the tarball's file list and manifest, installs the tarball
// offline into <work dir>/proj (a folder that must not exist yet), converts
// every input to every output it can take with a fixed id source and time
// (outsideRun.mjs), and runs the command line. It writes what came out to
// <work dir>/digest.json, and with --expect fails unless that is the same as
// the digest given, which is how one Node version's bytes are held to
// another's, and one platform's to another's: CI runs `check` on Linux,
// Windows and macOS with the same tarball, inputs and digest, which the
// Linux job makes and passes on, so no other platform runs `inputs` or reads
// a fixture from its checkout. Every path is made with node:path and
// compared with / between its parts, npm is run as `node npm-cli.js` (no
// npm.cmd, no shell), and the command line is run through `npm exec`, which
// on Windows goes through the .cmd shim npm makes in place of the shebang.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const [command, ...args] = process.argv.slice(2);

const problems = [];
const expect = (ok, problem) => {
  if (!ok) problems.push(problem);
};

if (command === 'inputs') {
  const [out] = args;
  if (!out) usage();
  const { ALL, ANSWERS } = await import('./fixtures.js');
  for (const [from, files] of Object.entries(ALL())) {
    mkdirSync(join(out, from), { recursive: true });
    for (const f of files) writeFileSync(join(out, from, f.name), f.bytes);
  }
  // The answers the inputs need: which tier holds the sentences, which
  // nothing in an ELAN file or a TextGrid states.
  writeFileSync(join(out, 'answers.json'), `${JSON.stringify(ANSWERS, null, 2)}\n`);
  console.log(`inputs written to ${resolve(out)}`);
} else if (command === 'check') {
  check(...args);
} else {
  usage();
}

function usage() {
  console.error(
    'usage: node test/outside.mjs inputs <dir>\n' +
      '       node test/outside.mjs check <tarball> <inputs dir> <work dir> [--expect <digest.json>]',
  );
  process.exit(2);
}

function check(tarball, inputsDir, work, flag, expected) {
  if (!tarball || !inputsDir || !work || (flag && flag !== '--expect') || (flag && !expected)) {
    usage();
  }
  tarball = resolve(tarball);
  inputsDir = resolve(inputsDir);
  work = resolve(work);
  const proj = join(work, 'proj');
  if (existsSync(proj)) {
    console.error(`${proj} exists: give a work folder that holds no proj/`);
    process.exit(2);
  }
  mkdirSync(proj, { recursive: true });
  // The running Node's own npm, so `/path/to/node20/bin/node outside.mjs`
  // installs with Node 20's npm whatever PATH says. It is in lib/ beside
  // bin/ on Linux and macOS, and beside node.exe on Windows.
  const nodeDir = dirname(process.execPath);
  const npmCli = [
    join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ].find((f) => existsSync(f));
  if (!npmCli) {
    console.error(`no npm beside ${process.execPath}`);
    process.exit(2);
  }
  // The running Node first on PATH, for what npm starts. Windows spells the
  // variable Path, and an environment with both would be ambiguous.
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const env = { ...process.env, [pathKey]: `${nodeDir}${delimiter}${process.env[pathKey] ?? ''}` };
  const npm = (cwd, ...a) =>
    execFileSync(process.execPath, [npmCli, ...a], { cwd, encoding: 'utf8', env });

  writeFileSync(
    join(proj, 'package.json'),
    JSON.stringify({ name: 'outside', private: true, type: 'module' }, null, 2),
  );
  npm(proj, 'install', '--offline', '--no-audit', '--no-fund', tarball);

  // The install brought the package and nothing else.
  const modules = readdirSync(join(proj, 'node_modules')).filter((n) => !n.startsWith('.'));
  expect(
    JSON.stringify(modules) === '["@larc-iu"]' &&
      readdirSync(join(proj, 'node_modules', '@larc-iu')).join() === 'plaid-convert',
    `the install brought more than the package: ${modules.join(', ')}`,
  );

  // What the tarball holds, each path with / between its parts.
  const pkgDir = join(proj, 'node_modules', '@larc-iu', 'plaid-convert');
  const files = readdirSync(pkgDir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(pkgDir, join(e.parentPath, e.name)).split(sep).join('/'))
    .sort();
  for (const f of ['LICENSE', 'README.md', 'package.json', 'bin/plaid-convert.mjs']) {
    expect(files.includes(f), `the tarball has no ${f}`);
  }
  for (const f of files) {
    expect(!/server|\.map$|\.test\.|fixture|(^|\/)(src|tool|test|e2e)\//.test(f), `${f} is in it`);
    expect(
      !/\.js$/.test(f) || f.startsWith('dist/browser/'),
      `${f}: a .js file outside dist/browser/`,
    );
    const text = readFileSync(join(pkgDir, f), 'latin1');
    expect(!text.includes('/home/'), `${f} names a /home/ path`);
  }
  const licenses = readFileSync(join(pkgDir, 'dist', 'node', 'LICENSES.txt'), 'utf8');
  expect(
    licenses === readFileSync(join(pkgDir, 'dist', 'browser', 'LICENSES.txt'), 'utf8'),
    'the two builds name different notices',
  );
  const noticed = [...licenses.matchAll(/^(\S+) \d[^ ]* \(([^)]+)\)$/gm)].map((m) => m[1]);

  // The manifest.
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
  expect(!pkg.private, 'the manifest says private');
  expect(pkg.type === 'module', 'the manifest is not type: module');
  expect(pkg.license === 'MIT', 'the manifest names no MIT licence');
  expect(!Object.keys(pkg.dependencies ?? {}).length, 'the manifest has dependencies');
  for (const s of ['preinstall', 'install', 'postinstall', 'prepare']) {
    expect(!pkg.scripts?.[s], `the manifest runs ${s} on an install`);
  }
  const targets = (v) => (typeof v === 'string' ? [v] : Object.values(v).flatMap(targets));
  for (const t of targets(pkg.exports)) {
    expect(existsSync(join(pkgDir, t)), `exports names ${t}, which is not in the tarball`);
  }
  expect(!('./server' in pkg.exports), 'exports has ./server');
  const bin = join(pkgDir, pkg.bin['plaid-convert']);
  // Windows has no executable bit: npm makes a .cmd shim there instead.
  if (process.platform !== 'win32') {
    expect((statSync(bin).mode & 0o111) !== 0, 'the command line is not executable');
  }
  expect(
    readFileSync(bin, 'utf8').startsWith('#!/usr/bin/env node\n'),
    'the command line has no shebang',
  );

  // The conversions, in a process of their own in the outside folder.
  copyFileSync(join(HERE, 'outsideRun.mjs'), join(proj, 'run.mjs'));
  const run = JSON.parse(
    execFileSync(process.execPath, ['run.mjs', inputsDir], {
      cwd: proj,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
  expect(run.lift, 'no conversion wrote a LIFT lexicon');
  expect(
    run.exports['@larc-iu/plaid-convert/server'] === 'ERR_PACKAGE_PATH_NOT_EXPORTED',
    `@larc-iu/plaid-convert/server: ${run.exports['@larc-iu/plaid-convert/server']}`,
  );
  for (const sub of ['', '/in-worker', '/worker', '/package.json']) {
    const r = run.exports[`@larc-iu/plaid-convert${sub}`];
    expect(r === 'resolves', `@larc-iu/plaid-convert${sub}: ${r}`);
  }

  // The command line, as `npx plaid-convert` runs it in this folder: npm
  // exec finds the link npm made in node_modules/.bin (a .cmd shim on
  // Windows) and starts it.
  const cli = (...a) =>
    spawnSync(process.execPath, [npmCli, 'exec', '--offline', '--', 'plaid-convert', ...a], {
      cwd: proj,
      env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
  const input = (from) =>
    readdirSync(join(inputsDir, from))
      .sort()
      .map((n) => join(inputsDir, from, n));
  const said = {};
  const help = cli('--help');
  expect(help.status === 0 && /usage: plaid-convert/.test(help.stderr), '--help failed');
  const described = cli('describe', 'srt', ...input('srt'));
  expect(described.status === 0, `describe failed: ${described.stderr}`);
  said.describe = Object.keys(JSON.parse(described.stdout).choices).sort();
  const converted = cli('fwbackup', 'flextext', ...input('fwbackup'), '--out', join(work, 'out'));
  expect(converted.status === 0, `a conversion failed: ${converted.stderr}`);
  said.convert = readdirSync(join(work, 'out')).sort();
  const lifted = readFileSync(join(work, 'out', said.convert[0] ?? 'none'), 'latin1');
  expect(/\.lift/.test(lifted) && /\.flextext/.test(lifted), 'the command line wrote no LIFT');
  const answers = JSON.parse(readFileSync(join(inputsDir, 'answers.json'), 'utf8'));
  const eafChoices = join(work, 'eaf-choices.json');
  writeFileSync(eafChoices, JSON.stringify(answers.eaf));
  const lost = cli('losses', 'eaf', ...input('eaf'), '--choices', eafChoices, '--json');
  expect(lost.status === 0, `losses failed: ${lost.stderr}`);
  said.losses = JSON.parse(lost.stdout).targets.map((t) => `${t.to}: ${t.sentence}`);
  const refused = cli('srt', 'vtt', ...input('srt'), '--lang', 'fr');
  expect(refused.status === 1 && /unknown option --lang/.test(refused.stderr), '--lang taken');
  // And the link itself, through its shebang, where there is one.
  if (process.platform !== 'win32') {
    const direct = spawnSync(join(proj, 'node_modules', '.bin', 'plaid-convert'), ['--help'], {
      cwd: proj,
      env,
      encoding: 'utf8',
    });
    expect(direct.status === 0, `node_modules/.bin/plaid-convert failed: ${direct.stderr}`);
  }

  const digest = { files, noticed, names: run.names, conversions: run.lines, cli: said };
  writeFileSync(join(work, 'digest.json'), `${JSON.stringify(digest, null, 2)}\n`);
  if (expected) {
    const want = JSON.parse(readFileSync(expected, 'utf8'));
    for (const key of Object.keys({ ...want, ...digest })) {
      const a = [want[key]].flat().map((x) => JSON.stringify(x));
      const b = [digest[key]].flat().map((x) => JSON.stringify(x));
      const i = a.findIndex((x, n) => x !== b[n]);
      if (i !== -1 || a.length !== b.length) {
        const at = i === -1 ? Math.min(a.length, b.length) : i;
        problems.push(`${key} differs from ${expected} at ${at}: ${a[at]} here ${b[at]}`);
      }
    }
  }

  const made = run.lines.filter((l) => !l.startsWith(' '));
  const from = new Set(made.map((l) => l.split(' > ')[0]));
  console.log(
    `Node ${process.version}, npm ${npm(proj, '--version').trim()}: ${files.length} files, ` +
      `${made.length} outputs from ${from.size} input formats (the archive read back among them), ` +
      `the command line, ${problems.length} problems`,
  );
  if (problems.length) {
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
}
