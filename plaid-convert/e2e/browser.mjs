// The converter's browser build in a real browser. Both builds are made
// fresh, the browser build is served from a subfolder of a local static
// server (as a project site on GitHub Pages is, under /<repo>/) beside a
// minimal page (e2e/browser/) whose Content Security Policy is set by a meta
// tag alone, and Playwright's Chromium chooses the made-up fixtures in the
// page's file input as a person would. Each conversion runs in the page, in a
// Web Worker or on the page's thread, and its download is compared with what
// the Node build gives for the same files and choices: the same file name,
// the same files inside (ids and times masked, recordings byte for byte), the
// same warnings and notes. describe() is compared the same way.
//
// Also checked: a changed choice for each family of formats, which must change
// the output; French warnings when asked for and English otherwise (the
// browser's own language is French); a refusal reaching the page as a
// ChoiceError and a stop as an AbortError; progress; a missing worker script
// named in the error; a fetch from inside the worker refused by the page's
// policy; no policy violation and no error on the page; no request outside
// the subfolder; and the README's browser example, run as written.
//
// Run from plaid-igt, as `bb convert-browser` and the nightly do:
//   node --import ./e2e/live/aliases.mjs ../plaid-convert/e2e/browser.mjs [--keep] [--package <dir>]
// --keep leaves the built site and the downloads in the temporary folder.
// --package takes both builds from an installed copy of the package (its
// dist/) instead of building them, to try what `npm pack` makes.

import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { chromium } from 'playwright';
import { ALL, cldf } from '../test/fixtures.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VITE = join(ROOT, '../plaid-igt/node_modules/vite/bin/vite.js');
const SUBFOLDER = '/plaid-convert-test/';
const keep = process.argv.includes('--keep');
const packaged = process.argv.includes('--package')
  ? process.argv[process.argv.indexOf('--package') + 1]
  : null;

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

// ---- choices changed, one for each family of formats ------------------------------

/** Choice `id` with its value changed by `change`, the rest left to the suggestions. */
const changed = (id, change) => (choices) => ({
  [id]: { value: change(structuredClone(choices[id].value), choices[id]) },
});
const CHOOSE = {
  // ELAN: the free translation tier left out.
  elanTranslationOff: changed('roles', (v) => {
    const key = Object.keys(v).find((k) => k.endsWith('/ft:ft'));
    return { ...v, [key]: 'off' };
  }),
  // FLEx: one analysis writing system of two.
  flexEnglishOnly: changed('analysisWss', () => ['en']),
  // CLDF: a column with no CLDF term kept, as a sentence field.
  cldfSpeakerKept: changed('columns', (v) => ({ ...v, Speaker: 'Sentence' })),
  // A lexicon table: the POS column not imported.
  lexiconNoPos: changed('columns', (v) => ({ ...v, 2: '__ignore__' })),
  // Not on offer.
  flexNoSuchLanguage: () => ({ analysisWss: { value: ['xx'] } }),
};

// Every input format and every output format at least once, each way of
// running at least once, the heaviest zips on the page's thread too (where
// fflate's blob: workers meet the page's policy).
/** The formats read as a plan (importers.js `plan`), which report no setup. */
const PLANNED = new Set(['eaf', 'textgrid', 'srt', 'vtt', 'flextext']);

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
  { from: 'lexicon', to: 'plaid-igt-json', mode: 'worker' },
  { from: 'eaf', to: 'flextext', mode: 'worker', choose: 'elanTranslationOff' },
  { from: 'fwbackup', to: 'flextext', mode: 'page', choose: 'flexEnglishOnly' },
  { input: 'cldfSpeaker', from: 'cldf', to: 'cldf', mode: 'worker', choose: 'cldfSpeakerKept' },
  { from: 'lexicon', to: 'plaid-igt-json', mode: 'page', choose: 'lexiconNoPos' },
  { from: 'cldf', to: 'cldf', mode: 'worker', language: 'fr' },
  { from: 'eaf', to: 'flextext', mode: 'page', language: 'fr' },
  { from: 'flextext', to: 'srt', mode: 'worker', refused: true },
  { from: 'cldf', to: 'vtt', mode: 'page', refused: true },
  { from: 'flextext', to: 'cldf', mode: 'worker', refused: true, choose: 'flexNoSuchLanguage' },
  { from: 'fwbackup', to: 'flextext', mode: 'worker', abort: true },
  { input: 'long', from: 'srt', to: 'plaid-igt-json', mode: 'page' },
  { input: 'long', from: 'srt', to: 'plaid-igt-json', mode: 'worker' },
];

const DESCRIBE = [
  ...['eaf', 'textgrid', 'srt', 'vtt', 'flextext', 'fwbackup', 'cldf', 'lexicon', 'native'].map(
    (from) => ({ from, mode: 'worker' }),
  ),
  { input: 'cldfSpeaker', from: 'cldf', mode: 'worker', choose: 'cldfSpeakerKept' },
  { from: 'lexicon', mode: 'page', choose: 'lexiconNoPos' },
  { from: 'eaf', mode: 'page', language: 'fr' },
  { from: 'flextext', mode: 'worker', refused: true, choose: 'flexNoSuchLanguage' },
];

// A conversion that has not settled in this long has hung.
/** The loss report for every target, in Chromium against Node. */
const LOSSES = [
  { from: 'eaf', mode: 'worker' },
  { from: 'fwbackup', mode: 'page' },
  { from: 'cldf', mode: 'worker', language: 'fr' },
  { from: 'native', mode: 'page' },
];

const HUNG = 120_000;
const settledWithin = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((resolve) =>
      setTimeout(() => resolve({ error: 'did not finish', hung: true }), ms),
    ),
  ]);

/** A static server on 127.0.0.1 and a port the system picks, for `handle`. */
const serve = async (handle) => {
  const server = createServer(handle);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return server;
};

const tmp = await mkdtemp(join(tmpdir(), 'plaid-convert-browser-'));
let failed;
try {
  failed = await main();
} finally {
  if (keep) console.log(`kept in ${tmp}`);
  else await rm(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

async function main() {
  const site = join(tmp, 'site');
  const page = join(site, SUBFOLDER);
  const inputs = join(tmp, 'inputs');

  // ---- the two builds, fresh or from a package -----------------------------------

  const run = promisify(execFile);
  const started = Date.now();
  if (packaged) {
    await cp(join(packaged, 'dist/node'), join(tmp, 'node'), { recursive: true });
    await cp(join(packaged, 'dist/browser'), join(page, 'lib'), { recursive: true });
  } else {
    await run(process.execPath, [VITE, 'build', '--outDir', join(tmp, 'node')], { cwd: ROOT });
    await run(
      process.execPath,
      [VITE, 'build', '--mode', 'browser', '--outDir', join(page, 'lib')],
      { cwd: ROOT },
    );
  }
  for (const f of ['index.html', 'page.js', 'probe-worker.js']) {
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
  // The README's browser example, as written, with the build beside it.
  const readme = await readFile(join(ROOT, 'README.md'), 'utf8');
  const example = [...readme.matchAll(/<!-- readme-example: (\S+) -->\s*```\w*\n([\s\S]*?)```/g)];
  if (example.length !== 2) throw new Error('The README has not its two example files');
  for (const [, name, code] of example) {
    await mkdir(join(page, 'example'), { recursive: true });
    await writeFile(join(page, 'example', name), code);
  }
  await cp(join(page, 'lib'), join(page, 'example/plaid-convert'), { recursive: true });

  const node = await import(join(tmp, 'node/plaid-convert.mjs'));
  console.log(
    packaged
      ? `both builds from ${packaged}`
      : `built both in ${((Date.now() - started) / 1000).toFixed(1)} s`,
  );

  // ---- the inputs, as files on disk for the page's file input -------------------

  const fixtures = ALL();
  fixtures.cldfSpeaker = [cldf('lake-cldf.zip', { speaker: true })];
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
  for (const [key, files] of Object.entries(fixtures)) {
    await mkdir(join(inputs, key), { recursive: true });
    paths[key] = [];
    for (const f of files) {
      const p = join(inputs, key, f.name);
      await writeFile(p, f.bytes);
      paths[key].push(p);
    }
  }

  // ---- the servers ---------------------------------------------------------------

  const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
  };
  const outside = [];
  const served = [];
  const server = await serve(async (req, res) => {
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
  const base = `http://127.0.0.1:${server.address().port}${SUBFOLDER}`;
  // Another origin, which a worker tries to reach: it counts what arrives.
  const reached = [];
  const elsewhere = await serve((req, res) => {
    reached.push(req.url);
    res.writeHead(200, { 'access-control-allow-origin': '*' }).end('here');
  });
  const elsewhereUrl = `http://127.0.0.1:${elsewhere.address().port}/probe`;
  // Requests and errors that a case below expects, so not failures.
  const expectedUrl = (u) => u.startsWith(elsewhereUrl) || u.includes('missing-worker.js');

  // ---- the run --------------------------------------------------------------------

  const failures = [];
  const fail = (label, what) => failures.push(`${label}: ${what}`);
  const row = ([label, result, seconds]) =>
    console.log(`${label}: ${result}${seconds ? `, ${seconds} s` : ''}`);
  let rows = 0;
  const done = (r) => {
    rows += 1;
    row(r);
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
    if (!url.startsWith(base) && !/^(blob|data):/.test(url) && !expectedUrl(url)) {
      outside.push(url);
    }
  });
  const blobWorkers = [];
  tab.on('worker', (w) => {
    if (w.url().startsWith('blob:')) blobWorkers.push(w.url());
    else if (!w.url().startsWith(base)) outside.push(w.url());
  });

  const describedInNode = async (c) =>
    (await node.describe(fixtures[c.input ?? c.from], { from: c.from })).choices;

  // Each case on a page of its own. Chromium drops, silently, the eleventh
  // download one document starts within about a second (measured with this
  // page: downloads 11, 22, 33 and so on are lost at 50 ms apart, none at
  // 100 ms, none when the page is reloaded every ten). On a fast machine the
  // first ten cases took under a second, so the eleventh case's download never
  // came (the GitHub nightly of a8c4b87c5). A page of its own per case also
  // keeps the cases apart. The policy violations a page saw are kept first.
  const violations = [];
  const freshPage = async (url = base) => {
    if (tab.url().startsWith(base)) {
      violations.push(...(await tab.evaluate(() => window.violations ?? []).catch(() => [])));
    }
    await tab.goto(url);
    await tab.waitForFunction(() => window.ready === true);
  };

  try {
    for (const c of CASES) {
      const label = `convert ${c.input ?? c.from} to ${c.to} (${[c.mode, c.language, c.choose, c.refused && 'refused', c.abort && 'stopped'].filter(Boolean).join(', ')})`;
      await freshPage();
      const t0 = Date.now();
      await tab.setInputFiles('#files', paths[c.input ?? c.from]);
      const choices = c.choose ? CHOOSE[c.choose](await describedInNode(c)) : {};
      const inNode = async (cs) => {
        await node.setMessageLanguage(c.language ?? 'en');
        try {
          return await node.convert(fixtures[c.input ?? c.from], {
            from: c.from,
            to: c.to,
            choices: cs,
          });
        } catch (e) {
          return { error: e.message, choiceError: e instanceof node.ChoiceError };
        } finally {
          await node.setMessageLanguage('en');
        }
      };
      const expected = await inNode(choices);

      const settled =
        c.refused || c.abort
          ? null
          : tab.waitForEvent('download', { timeout: 60_000 }).catch((e) => e);
      const got = await settledWithin(
        tab.evaluate((args) => window.convertChosen(args), { ...c, choices }),
        HUNG,
      );
      const seconds = ((Date.now() - t0) / 1000).toFixed(1);

      if (c.abort) {
        if (got.errorName !== 'AbortError') fail(label, `not stopped: ${JSON.stringify(got)}`);
        done([label, 'stopped', seconds]);
        continue;
      }
      if (c.refused) {
        if (!expected.error) fail(label, 'Node converted what should be refused');
        if (!expected.choiceError)
          fail(label, `Node's refusal is no ChoiceError: ${expected.error}`);
        if (got.error !== expected.error) {
          fail(
            label,
            `refusal differs: ${JSON.stringify(got.error)} / ${JSON.stringify(expected.error)}`,
          );
        }
        if (!got.choiceError || got.errorName !== 'ChoiceError') {
          fail(label, `the page cannot tell a ChoiceError: ${JSON.stringify(got)}`);
        }
        done([label, got.error === expected.error ? 'the same ChoiceError' : 'DIFFERS', seconds]);
        continue;
      }
      if (got.error || expected.error) {
        fail(label, `browser: ${got.error}, Node: ${expected.error}`);
        done([label, 'FAILED', seconds]);
        continue;
      }
      const download = await settled;
      if (download instanceof Error) {
        // What the page saw and what it tried to save, so that the failure
        // explains itself.
        const tried = await tab.evaluate(() => window.downloads);
        fail(
          label,
          `no download: ${download.message.split('\n')[0]}. The page answered ${JSON.stringify({ ...got, progress: got.progress?.length })} and tried to save ${JSON.stringify(tried)}`,
        );
        done([label, 'FAILED', seconds]);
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
      // The loss report, the same in Chromium as in Node, sentences included.
      if (JSON.stringify(got.losses) !== JSON.stringify(expected.losses)) {
        problems.push(
          `loss report ${JSON.stringify(got.losses).slice(0, 300)} / ${JSON.stringify(expected.losses).slice(0, 300)}`,
        );
      }
      // The choice changed the output: the suggestions' output differs.
      if (c.choose) {
        const plain = (await inNode({})).files[0];
        if (!differences(entries(plain.name, plain.bytes), entries(want.name, want.bytes)).length) {
          problems.push(`the choice ${c.choose} changed nothing`);
        }
      }
      const first = got.progress[0];
      if (first?.stage !== 'import' || first?.phase !== 'read') {
        problems.push(`progress did not start with reading: ${JSON.stringify(first)}`);
      }
      // A format read from its plan writes nothing, so it reports only
      // reading. One written into the stand-in reports its setup, or, sent
      // as a plan (the archive, a FLEx backup), each request it sends.
      if (
        !PLANNED.has(c.from) &&
        !got.progress.some(
          (p) => p.stage === 'import' && (p.phase === 'setup' || p.phase === 'ingest'),
        )
      ) {
        problems.push('no progress of the import');
      }
      // A lexicon table makes no document, so the export has none to count.
      const exported = got.progress.filter((p) => p.stage === 'export');
      if (c.from !== 'lexicon' && !exported.some((p) => p.total > 0 && p.done === p.total)) {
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
      done([
        label,
        problems.length
          ? 'DIFFERS'
          : `same (${Object.keys(entries(want.name, bytes)).length} files)`,
        seconds,
      ]);
    }

    for (const c of DESCRIBE) {
      const label = `describe ${c.input ?? c.from} (${[c.mode, c.language, c.choose, c.refused && 'refused'].filter(Boolean).join(', ')})`;
      await tab.setInputFiles('#files', paths[c.input ?? c.from]);
      const choices = c.choose ? CHOOSE[c.choose](await describedInNode(c)) : {};
      await node.setMessageLanguage(c.language ?? 'en');
      let expected;
      try {
        expected = await node.describe(fixtures[c.input ?? c.from], { from: c.from, choices });
      } catch (e) {
        expected = { error: e.message };
      } finally {
        await node.setMessageLanguage('en');
      }
      const got = await settledWithin(
        tab.evaluate((args) => window.describeChosen(args), { ...c, choices }),
        HUNG,
      );
      if (c.refused) {
        const same = got.error === expected.error && got.choiceError;
        if (!same) fail(label, `${JSON.stringify(got)} / ${JSON.stringify(expected)}`);
        done([label, same ? 'the same ChoiceError' : 'DIFFERS']);
        continue;
      }
      const same = JSON.stringify(got) === JSON.stringify(expected);
      if (!same) {
        fail(
          label,
          `${JSON.stringify(got).slice(0, 300)} / ${JSON.stringify(expected).slice(0, 300)}`,
        );
      }
      if (c.choose) {
        const [id, { value }] = Object.entries(choices)[0];
        if (JSON.stringify(got.choices?.[id]?.value) !== JSON.stringify(value)) {
          fail(label, `the changed choice ${id} is not in the answer`);
        }
      }
      done([label, same ? `same (${Object.keys(expected.choices).length} choices)` : 'DIFFERS']);
    }

    // The loss report for every target, without converting.
    for (const c of LOSSES) {
      const label = `losses ${c.from} (${[c.mode, c.language].filter(Boolean).join(', ')})`;
      await tab.setInputFiles('#files', paths[c.from]);
      await node.setMessageLanguage(c.language ?? 'en');
      let expected;
      try {
        expected = await node.losses(fixtures[c.from], { from: c.from });
      } finally {
        await node.setMessageLanguage('en');
      }
      const got = await settledWithin(
        tab.evaluate((args) => window.lossesChosen(args), c),
        HUNG,
      );
      const same = JSON.stringify(got) === JSON.stringify(expected);
      if (!same) {
        fail(
          label,
          `${JSON.stringify(got).slice(0, 300)} / ${JSON.stringify(expected).slice(0, 300)}`,
        );
      }
      if (c.language === 'fr' && !/Ce format/.test(JSON.stringify(got))) {
        fail(label, 'no French sentence');
      }
      done([label, same ? `same (${expected.targets.length} targets)` : 'DIFFERS']);
    }

    // The snapshot the report is made from, recordings hashed with Web
    // Crypto, the same in Chromium as in Node.
    for (const from of ['eaf', 'fwbackup', 'native']) {
      await tab.setInputFiles('#files', paths[from]);
      const { reads } = await node.importWithoutServer(fixtures[from], { from });
      const want = mask(JSON.stringify(await node.snapshotOfReads(reads)));
      const got = await tab.evaluate((args) => window.snapshotChosen(args), { from });
      const same = mask(JSON.stringify(got)) === want;
      if (!same) fail(`snapshot ${from}`, 'differs from Node');
      if (from === 'eaf' && !/"sha256":"[0-9a-f]{64}"/.test(want)) {
        fail(`snapshot ${from}`, 'no recording hashed');
      }
      done([`snapshot ${from} (page)`, same ? 'the same as Node' : 'DIFFERS']);
    }

    // A worker script that is not there: named in the error.
    await tab.setInputFiles('#files', paths.srt);
    const missing = await tab.evaluate((args) => window.convertChosen(args), {
      from: 'srt',
      to: 'vtt',
      mode: 'worker',
      workerUrl: './missing-worker.js',
    });
    const named = /could not be loaded from http:\S+\/missing-worker\.js/.test(missing.error ?? '');
    if (!named) fail('missing worker', JSON.stringify(missing));
    done(['a missing worker script', named ? 'named in the error' : 'NOT NAMED']);

    // A fetch from inside a worker: refused through convertInWorker's blob:
    // shim, which takes the page's policy, and let through from a worker's
    // own URL, which does not (the control).
    const shimmed = await tab.evaluate((u) => window.probeFetch(u, { shim: true }), elsewhereUrl);
    const reachedByShim = reached.length;
    const direct = await tab.evaluate((u) => window.probeFetch(u, { shim: false }), elsewhereUrl);
    if (shimmed.fetched || reachedByShim) {
      fail(
        'fetch in the worker',
        `not refused: ${JSON.stringify(shimmed)}, ${reachedByShim} arrived`,
      );
    }
    if (!direct.fetched || reached.length !== 1) {
      fail(
        'fetch in the worker',
        `the control did not reach the other origin: ${JSON.stringify(direct)}`,
      );
    }
    done([
      'a fetch inside the worker',
      shimmed.fetched
        ? 'LET THROUGH'
        : 'refused by the page policy (a worker from its own URL: let through)',
    ]);

    // fflate zipped on the page's thread with blob: workers, which the policy
    // let through.
    if (!blobWorkers.length) fail('zip', 'no blob: worker was started on the page');

    violations.push(...(await tab.evaluate(() => window.violations)));
    for (const v of violations) if (!expectedUrl(v)) fail('Content Security Policy', v);

    // The same page with a policy that leaves blob: workers out: a zip made on
    // the page's thread never ends, and no worker starts.
    const errorsBefore = pageErrors.length;
    await tab.goto(`${base}strict.html`);
    await tab.waitForFunction(() => window.ready === true);
    await tab.setInputFiles('#files', paths.long);
    // fflate's zip waits for a worker the policy refused: given a minute.
    const strict = await settledWithin(
      tab.evaluate((args) => window.convertChosen(args), {
        from: 'srt',
        to: 'plaid-igt-json',
        mode: 'page',
      }),
      60_000,
    );
    done([
      'long to plaid-igt-json (page, no blob: workers)',
      strict.hung ? 'never ends' : strict.error ? 'refused' : 'CONVERTED',
    ]);
    if (!strict.error) fail('strict policy', 'a zip was made with blob: workers refused');
    await tab.goto(`${base}strict.html`);
    await tab.waitForFunction(() => window.ready === true);
    await tab.setInputFiles('#files', paths.srt);
    const strictWorker = await settledWithin(
      tab.evaluate((args) => window.convertChosen(args), {
        from: 'srt',
        to: 'vtt',
        mode: 'worker',
      }),
      60_000,
    );
    done([
      'srt to vtt (worker, no blob: workers)',
      strictWorker.hung ? 'NEVER ENDS' : strictWorker.error ? 'refused' : 'CONVERTED',
    ]);
    if (!strictWorker.error || strictWorker.hung) {
      fail('strict policy', `a worker without blob: ${JSON.stringify(strictWorker)}`);
    }
    // What the console reports there is the refusal expected.
    const strictErrors = pageErrors.splice(errorsBefore);
    if (!strictErrors.some((e) => /^Creating a worker from 'blob:/.test(e))) {
      fail('strict policy', `no refused worker in the console: ${JSON.stringify(strictErrors)}`);
    }

    // The README's example, as written: choose files, get a download.
    await tab.goto(`${base}example/`);
    await tab.setInputFiles('#files', paths.eaf);
    const readmeDownload = await tab.waitForEvent('download', { timeout: 60_000 }).catch((e) => e);
    if (readmeDownload instanceof Error) {
      fail('README example', `no download: ${readmeDownload.message}`);
      done(['the README example', 'FAILED']);
    } else {
      const [want] = (await node.convert(fixtures.eaf, { from: 'eaf', to: 'flextext' })).files;
      const bytes = new Uint8Array(await readFile(await readmeDownload.path()));
      const diff = differences(entries(want.name, want.bytes), entries(want.name, bytes));
      for (const d of diff) fail('README example', d);
      done(['the README example', diff.length ? 'DIFFERS' : 'runs, the same output as Node']);
    }
  } finally {
    await browser.close();
    server.close();
    elsewhere.close();
  }

  for (const e of pageErrors) if (!expectedUrl(e)) fail('page', e);
  for (const o of outside) fail('outside the subfolder', o);
  if (!served.some((p) => p.endsWith('/plaid-convert-worker.js'))) {
    fail('worker', 'the worker script was never fetched');
  }

  console.log(`${served.length} requests, all under ${SUBFOLDER}: ${outside.length === 0}`);
  if (failures.length) {
    console.error(`\n${failures.length} failures:\n${failures.join('\n')}`);
    return true;
  }
  console.log(`\n${rows} cases in Chromium, every answer the same as the Node build's`);
  return false;
}
