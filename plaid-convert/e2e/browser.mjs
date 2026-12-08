// The converter's browser build in a real browser. Both builds are made
// fresh, the browser build is served from a subfolder of a local static
// server (as a project site on GitHub Pages is, under /<repo>/) beside a
// minimal page (e2e/browser/) whose Content Security Policy is set by a meta
// tag alone, and Playwright's Chromium chooses the made-up fixtures in the
// page's file input as a person would. Each conversion runs in the page,
// in a Web Worker or on the page's thread, and its download is compared with
// what the Node build gives for the same files: the same file name, the same
// files inside (ids and times masked, recordings byte for byte), the same
// warnings and notes. Also checked: French warnings when asked for and
// English otherwise (the browser's own language is French), a refusal and a
// stop reaching the page as errors, progress, no Content Security Policy
// violation, no error on the page, and no request outside the subfolder.
//
// Run from plaid-igt, as `bb convert-browser` and the nightly do:
//   node --import ./e2e/live/aliases.mjs ../plaid-convert/e2e/browser.mjs [--keep] [--package <dir>]
// --keep leaves the built site and the downloads in the temporary folder.
// --package takes both builds from an installed copy of the package (its
// dist/) instead of building them, to try what `npm pack` makes.

import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { chromium } from 'playwright';
import { ALL } from '../test/fixtures.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VITE = join(ROOT, '../plaid-igt/node_modules/vite/bin/vite.js');
const SUBFOLDER = '/plaid-convert-test/';
const keep = process.argv.includes('--keep');
const packaged = process.argv.includes('--package')
  ? process.argv[process.argv.indexOf('--package') + 1]
  : null;

const tmp = await mkdtemp(join(tmpdir(), 'plaid-convert-browser-'));
const site = join(tmp, 'site');
const page = join(site, SUBFOLDER);
const inputs = join(tmp, 'inputs');

// ---- the two builds, fresh or from a package -------------------------------------

const run = promisify(execFile);
const started = Date.now();
if (packaged) {
  await cp(join(packaged, 'dist/node'), join(tmp, 'node'), { recursive: true });
  await cp(join(packaged, 'dist/browser'), join(page, 'lib'), { recursive: true });
} else {
  await run(process.execPath, [VITE, 'build', '--outDir', join(tmp, 'node')], { cwd: ROOT });
  await run(process.execPath, [VITE, 'build', '--mode', 'browser', '--outDir', join(page, 'lib')], {
    cwd: ROOT,
  });
}
for (const f of ['index.html', 'page.js']) {
  await copyFile(join(ROOT, 'e2e/browser', f), join(page, f));
}
// The same page under a policy with no blob: workers.
await writeFile(
  join(page, 'strict.html'),
  (await readFile(join(page, 'index.html'), 'utf8')).replace(
    "worker-src 'self' blob:",
    "worker-src 'self'",
  ),
);
const node = await import(join(tmp, 'node/plaid-convert.mjs'));
console.log(
  packaged
    ? `both builds from ${packaged}`
    : `built both in ${((Date.now() - started) / 1000).toFixed(1)} s`,
);

// ---- the inputs, as files on disk for the page's file input ---------------------

const fixtures = ALL();
// Subtitles long enough that an archive of them holds a file of 160 KB or
// more, which fflate deflates in a blob: worker of its own.
const clock = (s) =>
  `${new Date(s * 1000).toISOString().slice(11, 19)},${String(Math.round((s % 1) * 1000)).padStart(3, '0')}`;
fixtures.long = [
  {
    name: 'long.srt',
    bytes: strToU8(
      Array.from(
        { length: 3000 },
        (_, i) =>
          `${i + 1}\n${clock(i * 2)} --> ${clock(i * 2 + 1.5)}\nsawé tamika nela ilo ${i}\n`,
      ).join('\n'),
    ),
  },
];
// An archive to read back, made by the Node build.
fixtures.native = (await node.convert(fixtures.eaf, { from: 'eaf', to: 'plaid-igt-json' })).files;

const paths = {};
for (const [from, files] of Object.entries(fixtures)) {
  await mkdir(join(inputs, from), { recursive: true });
  paths[from] = [];
  for (const f of files) {
    const p = join(inputs, from, f.name);
    await writeFile(p, f.bytes);
    paths[from].push(p);
  }
}

// ---- a static server, answering under the subfolder only --------------------------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
};
const outside = [];
const served = [];
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (!path.startsWith(SUBFOLDER)) {
    outside.push(path);
    res.writeHead(404).end();
    return;
  }
  served.push(path);
  const file = normalize(join(site, path.endsWith('/') ? `${path}index.html` : path));
  if (!file.startsWith(site)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}${SUBFOLDER}`;

// ---- comparing outputs --------------------------------------------------------------

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const TIME = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})/g;
// The LaTeX book spells an id in letters, two to a character (latexBook.js).
const LETTER_ID = /\b[a-p]{72}\b/g;
const mask = (s) => s.replace(UUID, '#id').replace(LETTER_ID, '#id').replace(TIME, '#time');
const MEDIA = /\.(wav|mp3|ogg|flac|m4a|mp4|webm)$/i;

/** An output's files, unzipped when zipped, masked, a recording by its bytes. */
const entries = (name, bytes) => {
  const zipped = bytes[0] === 0x50 && bytes[1] === 0x4b;
  const out = {};
  for (const [p, b] of Object.entries(zipped ? unzipSync(bytes) : { [name]: bytes })) {
    out[mask(p)] = MEDIA.test(p) ? Buffer.from(b).toString('base64') : mask(strFromU8(b));
  }
  return out;
};

/** The differences between two outputs' files, as short lines. */
const differences = (a, b) => {
  const lines = [];
  for (const p of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (!(p in a)) lines.push(`${p}: only from the browser`);
    else if (!(p in b)) lines.push(`${p}: only from Node`);
    else if (a[p] !== b[p]) {
      const x = a[p].split('\n');
      const y = b[p].split('\n');
      const i = x.findIndex((l, k) => l !== y[k]);
      lines.push(
        `${p} line ${i + 1}: Node ${JSON.stringify(x[i]?.slice(0, 120))} / browser ${JSON.stringify(y[i]?.slice(0, 120))}`,
      );
    }
  }
  return lines;
};

// ---- the cases ------------------------------------------------------------------------

// Every input format and every output format at least once, each way of
// running at least once, the heaviest zips on the page's thread too (where
// fflate's blob: workers meet the page's policy).
const CASES = [
  { from: 'fwbackup', to: 'flextext', mode: 'worker' },
  { from: 'fwbackup', to: 'elan', mode: 'page' },
  { from: 'flextext', to: 'cldf', mode: 'worker' },
  { from: 'cldf', to: 'latex', mode: 'page' },
  { from: 'cldf', to: 'flextext', mode: 'worker' },
  { from: 'eaf', to: 'elan', mode: 'worker' },
  { from: 'eaf', to: 'plaid-igt-json', mode: 'page' },
  { from: 'textgrid', to: 'srt', mode: 'worker' },
  { from: 'srt', to: 'vtt', mode: 'page' },
  { from: 'vtt', to: 'textgrid', mode: 'worker' },
  { from: 'native', to: 'plaintext', mode: 'worker' },
  { from: 'native', to: 'cldf', mode: 'page' },
  { from: 'cldf', to: 'cldf', mode: 'worker', language: 'fr' },
  { from: 'eaf', to: 'flextext', mode: 'page', language: 'fr' },
  { from: 'flextext', to: 'srt', mode: 'worker', refused: true },
  { from: 'cldf', to: 'vtt', mode: 'page', refused: true },
  { from: 'fwbackup', to: 'flextext', mode: 'worker', abort: true },
  { input: 'long', from: 'srt', to: 'plaid-igt-json', mode: 'page' },
  { input: 'long', from: 'srt', to: 'plaid-igt-json', mode: 'worker' },
];

// While the ELAN review's hook is in the bundle (until phase 3 moves its
// session out, see src/closure.test.js), sonner comes with it and inserts its
// styles into the page that loads the library, which the policy refuses. That
// refusal is allowed while sonner is there, and nothing else is.
const sonnerIn = (
  await Promise.all(
    (await readdir(join(page, 'lib'))).map((f) => readFile(join(page, 'lib', f), 'utf8')),
  )
).some((code) => code.includes('data-sonner-toaster'));
const SONNER_STYLE = /^style-src-elem inline /;
const SONNER_REFUSAL = /^Applying inline style violates the following Content Security Policy/;

// A conversion that has not settled in this long has hung.
const HUNG = 120_000;
const settledWithin = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((resolve) =>
      setTimeout(() => resolve({ error: 'did not finish', hung: true }), ms),
    ),
  ]);

const failures = [];
const fail = (label, what) => failures.push(`${label}: ${what}`);
const rows = [];
const row = (r) => {
  rows.push(r);
  console.log(`${r[0]}: ${r[1]}${r[2] ? `, ${r[2]} s` : ''}`);
};

const browser = await chromium.launch();
// The browser's own language is French, so English output shows that
// nothing reads it.
const context = await browser.newContext({ acceptDownloads: true, locale: 'fr-FR' });
const tab = await context.newPage();
const pageErrors = [];
tab.on('pageerror', (e) => pageErrors.push(e.message));
tab.on('console', (m) => m.type() === 'error' && pageErrors.push(m.text()));
context.on('request', (r) => {
  const url = r.url();
  if (!url.startsWith(base) && !/^(blob|data):/.test(url)) outside.push(url);
});
const blobWorkers = [];
tab.on('worker', (w) => {
  if (w.url().startsWith('blob:')) blobWorkers.push(w.url());
  else if (!w.url().startsWith(base)) outside.push(w.url());
});

try {
  await tab.goto(base);
  await tab.waitForFunction(() => window.ready === true);

  for (const c of CASES) {
    const label = `${c.input ?? c.from} to ${c.to} (${c.mode}${c.language ? `, ${c.language}` : ''}${c.refused ? ', refused' : ''}${c.abort ? ', stopped' : ''})`;
    const t0 = Date.now();
    await tab.setInputFiles('#files', paths[c.input ?? c.from]);

    await node.setMessageLanguage(c.language ?? 'en');
    let expected;
    try {
      expected = await node.convert(fixtures[c.input ?? c.from], { from: c.from, to: c.to });
    } catch (e) {
      expected = { error: e.message };
    } finally {
      await node.setMessageLanguage('en');
    }

    const settled =
      c.refused || c.abort
        ? null
        : tab.waitForEvent('download', { timeout: 60_000 }).catch((e) => e);
    const got = await settledWithin(
      tab.evaluate((args) => window.convertChosen(args), c),
      HUNG,
    );
    const seconds = ((Date.now() - t0) / 1000).toFixed(1);

    if (c.abort) {
      if (got.errorName !== 'AbortError') fail(label, `not stopped: ${JSON.stringify(got)}`);
      row([label, 'stopped', seconds]);
      continue;
    }
    if (c.refused) {
      if (!expected.error) fail(label, 'Node converted what should be refused');
      if (got.error !== expected.error) {
        fail(
          label,
          `refusal differs: ${JSON.stringify(got.error)} / ${JSON.stringify(expected.error)}`,
        );
      }
      row([label, got.error === expected.error ? 'same refusal' : 'DIFFERS', seconds]);
      continue;
    }
    if (got.error) {
      fail(label, `browser: ${got.error}`);
      row([label, 'FAILED', seconds]);
      continue;
    }
    const download = await settled;
    if (download instanceof Error) {
      fail(label, `no download: ${download.message}`);
      row([label, 'FAILED', seconds]);
      continue;
    }
    const bytes = new Uint8Array(await readFile(await download.path()));
    const [want] = expected.files;
    const problems = [];
    if (download.suggestedFilename() !== want.name) {
      problems.push(`file name ${download.suggestedFilename()} / ${want.name}`);
    }
    problems.push(...differences(entries(want.name, want.bytes), entries(want.name, bytes)));
    if (JSON.stringify(got.warnings) !== JSON.stringify(expected.warnings)) {
      problems.push(
        `warnings ${JSON.stringify(got.warnings)} / ${JSON.stringify(expected.warnings)}`,
      );
    }
    if (JSON.stringify(got.notes) !== JSON.stringify(expected.notes)) {
      problems.push(`notes ${JSON.stringify(got.notes)} / ${JSON.stringify(expected.notes)}`);
    }
    if (c.mode === 'worker' && got.progress[0]?.stage !== 'import') {
      problems.push(`progress did not start with the import: ${JSON.stringify(got.progress[0])}`);
    }
    const exported = got.progress.filter((p) => p.stage === 'export' || c.mode === 'page');
    if (!exported.some((p) => p.total > 0 && p.done === p.total)) {
      problems.push('no progress up to the last document');
    }
    if (c.language === 'fr' && !got.warnings.some((w) => /\b(n’a|n’ont|la|les)\b/.test(w))) {
      problems.push(`no French warning: ${JSON.stringify(got.warnings)}`);
    }
    if (!c.language && got.warnings.some((w) => /\b(n’a|n’ont)\b/.test(w))) {
      problems.push('a French warning where none was asked for');
    }
    for (const p of problems) fail(label, p);
    if (keep) await download.saveAs(join(tmp, 'downloads', download.suggestedFilename()));
    row([
      label,
      problems.length ? 'DIFFERS' : `same (${Object.keys(entries(want.name, bytes)).length} files)`,
      seconds,
    ]);
  }

  // fflate zipped on the page's thread with blob: workers, which the policy
  // let through.
  if (!blobWorkers.length) fail('zip', 'no blob: worker was started on the page');

  // The same page with a policy that leaves blob: workers out: a zip made on
  // the page's thread is refused, which is why the README asks for them.
  const errorsBefore = pageErrors.length;
  await tab.goto(`${base}strict.html`);
  await tab.waitForFunction(() => window.ready === true);
  await tab.setInputFiles('#files', paths.long);
  // fflate's zip waits for a worker the policy refused, so the conversion
  // never ends: it is given a minute.
  const strict = await settledWithin(
    tab.evaluate((args) => window.convertChosen(args), {
      from: 'srt',
      to: 'plaid-igt-json',
      mode: 'page',
    }),
    60_000,
  );
  row([
    'long to plaid-igt-json (page, no blob: workers)',
    strict.hung ? 'never ends' : strict.error ? 'refused' : 'CONVERTED',
    '',
  ]);
  if (!strict.error) fail('strict policy', 'a zip was made with blob: workers refused');
  const strictViolations = await tab.evaluate(() => window.violations);
  if (!strictViolations.some((v) => /^worker-src blob/.test(v))) {
    fail('strict policy', `no worker-src refusal: ${JSON.stringify(strictViolations)}`);
  }
  // The refusal the console reports there is the one expected.
  const strictErrors = pageErrors.splice(errorsBefore);
  if (!strictErrors.some((e) => /^Creating a worker from 'blob:/.test(e))) {
    fail('strict policy', `no refused worker in the console: ${JSON.stringify(strictErrors)}`);
  }
  await tab.goto(base);
  await tab.waitForFunction(() => window.ready === true);

  const violations = await tab.evaluate(() => window.violations);
  for (const v of violations)
    if (!(sonnerIn && SONNER_STYLE.test(v))) fail('Content Security Policy', v);
} finally {
  await browser.close();
  server.close();
}

for (const e of pageErrors) if (!(sonnerIn && SONNER_REFUSAL.test(e))) fail('page', e);
if (!sonnerIn) {
  fail('allowance', 'sonner has left the bundle: delete SONNER_STYLE and SONNER_REFUSAL here');
}
for (const o of outside) fail('outside the subfolder', o);
if (!served.some((p) => p.endsWith('/plaid-convert-worker.js'))) {
  fail('worker', 'the worker script was never fetched');
}

console.log(`${served.length} requests, all under ${SUBFOLDER}: ${outside.length === 0}`);
if (keep) console.log(`kept in ${tmp}`);
else await rm(tmp, { recursive: true, force: true });

if (failures.length) {
  console.error(`\n${failures.length} failures:\n${failures.join('\n')}`);
  process.exit(1);
}
console.log(`\n${rows.length} cases in Chromium, every output the same as the Node build's`);
