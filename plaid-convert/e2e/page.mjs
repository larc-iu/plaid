// The converter's page on the docs site (plaid-convert/page/) in Chromium,
// as `bb docs` built it into _site/: the site served from a subfolder of a
// local static server, as GitHub Pages serves it under /plaid/, and made-up
// files chosen in the page's file input as a person would choose them.
//
// Checked: each input format's files read as the format their names say (or
// as the format picked where several read them), each conversion's download
// byte for byte against what the Node build gives for the same files,
// choices, ids and time, the loss report on the page with each sentence once,
// ELAN, TextGrid and subtitles on Plaid IGT's own screen (its tiers set on
// the drawing, an upload of two patterns gone through by its tabs, the
// output format and Convert in its card) and every other format on the
// page's plain form, a changed choice reaching the conversion, another
// output format clearing the last result, a drop with no files changing
// nothing, a file the package refuses showing the package's own message
// (running prose in a .txt among them), the line a format says of itself
// under its name, and a file large enough that the zip is made in a blob:
// worker, under the page's own Content Security Policy with no violation.
// Also: a file edited and chosen again read again, a name typed while the
// page describes the files again kept whole, a failure at Convert said in
// the card, one unreadable file taken out by its button, and leaving the
// page with files chosen asking first.
//
// And what the page says of itself: no request to another host ever, during
// the load too, no request with a body, none at all once it has loaded (the
// network is cut after the load and every conversion runs without it, both
// faces load with the page so a name outside Latin-1 fetches none), and
// nothing kept: after the conversions localStorage, sessionStorage, the
// cookies, IndexedDB and the Cache API are empty and no service worker is
// registered. Also: with no converter beside it, the page says the converter
// is unavailable.
//
// The page takes the ids and time from `?now=<ISO time>`, which it reads only
// when served from 127.0.0.1 or localhost (page/convert.js).
//
// Run from plaid-igt after the page is built, as `bb convert-page` does:
//   node --import ./e2e/live/aliases.mjs ../plaid-convert/e2e/page.mjs [--site <dir>] [--keep]

import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { chromium } from 'playwright';
import { ALL, ANSWERS, answered, eaf, wav } from '../test/fixtures.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const VITE = join(ROOT, '../plaid-igt/node_modules/vite/bin/vite.js');
const arg = (name) =>
  process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null;
const SITE = normalize(arg('--site') ?? join(ROOT, '../_site'));
const keep = process.argv.includes('--keep');
const NOW = '2026-12-10T12:00:00.000Z';
const BASE_PATH = '/plaid/';
// The same site with no converter beside the page, as when it failed to build.
const BARE_PATH = '/bare/';

// Each input and the outputs it is converted to. `pick` is the format chosen
// in the page's select, where several formats read the files' extension.
const CASES = [
  { input: 'eaf', from: 'eaf', to: ['flextext', 'plaid-igt-json', 'elan', 'srt'] },
  { input: 'fwbackup', from: 'fwbackup', to: ['flextext', 'plaid-igt-json', 'cldf'] },
  { input: 'cldf', from: 'cldf', pick: true, to: ['flextext', 'plaid-igt-json', 'latex'] },
  { input: 'textgrid', from: 'textgrid', to: ['flextext', 'plaid-igt-json', 'vtt', 'plaintext'] },
  { input: 'srt', from: 'srt', to: ['flextext'] },
  { input: 'native', from: 'native', pick: true, to: ['flextext', 'plaid-igt-json', 'cldf'] },
  { input: 'lexicon', from: 'lexicon', to: ['plaid-igt-json'] },
  // An archive holding a file of 160 KB or more, which fflate deflates in a
  // blob: worker of its own.
  { input: 'long', from: 'srt', to: ['plaid-igt-json'] },
  // Letters outside Latin-1 in the file's name and text, drawn on the page
  // in the second face, which loaded with the page.
  { input: 'latin', from: 'srt', to: ['plaid-igt-json', 'plaintext'] },
];

const serve = async (handle) => {
  const server = createServer(handle);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return server;
};

const tmp = await mkdtemp(join(tmpdir(), 'plaid-convert-page-'));
let failed;
try {
  failed = await main();
} finally {
  if (keep) console.log(`kept in ${tmp}`);
  else await rm(tmp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

async function main() {
  for (const f of ['convert.html', 'convert/convert.js', 'convert/lib/plaid-convert.js']) {
    await access(join(SITE, f)).catch(() => {
      throw new Error(
        `${join(SITE, f)} is missing: build it with \`bb convert-page\` or \`bb docs\` first`,
      );
    });
  }

  // ---- the Node build and the inputs ---------------------------------------------

  await promisify(execFile)(process.execPath, [VITE, 'build', '--outDir', join(tmp, 'node')], {
    cwd: ROOT,
  });
  const node = await import(join(tmp, 'node/plaid-convert.mjs'));
  const fixed = () => ({ mint: node.sequentialIds(Date.parse(NOW)), now: NOW });

  const fixtures = ALL();
  fixtures.native = (
    await node.convert(fixtures.eaf, {
      from: 'eaf',
      to: 'plaid-igt-json',
      choices: answered('eaf'),
      ...fixed(),
    })
  ).files;
  const clock = (t) =>
    `${new Date(t * 1000).toISOString().slice(11, 19)},${String(Math.round((t % 1) * 1000)).padStart(3, '0')}`;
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
  fixtures.latin = [
    {
      name: 'łódź ŋa.srt',
      bytes: strToU8('1\n00:00:00,000 --> 00:00:01,500\nŋa łódź ẽ ǂʼ\n'),
    },
  ];
  // Two files of two patterns of tiers: river.eaf has a top tier more.
  fixtures.patterns = [eaf(), eaf('river.eaf', { media: null, note: true }), wav()];
  // Two files of one pattern, the second with a recording of its own.
  fixtures.two = [eaf(), eaf('pond.eaf', { media: 'pond.wav' }), wav()];
  // Three files of one pattern and a .txt, which only another format reads.
  fixtures.mixed = [
    ...['lake.eaf', 'pond.eaf', 'river.eaf'].map((name) => eaf(name, { media: null })),
    { name: 'notes.txt', bytes: strToU8('to do\n') },
  ];
  // A word list whose second row names its columns too.
  fixtures.twoHeaders = [
    {
      name: 'two.tsv',
      bytes: strToU8('Form\tGloss\tNote\nform\tgloss\tnote\nkelo\tstone\tx\n'),
    },
  ];
  fixtures.broken = [{ name: 'broken.eaf', bytes: strToU8('not an ELAN file') }];
  fixtures.unknown = [{ name: 'notes.pdf', bytes: strToU8('%PDF-1.4') }];
  // Running prose in a .txt, which only the word list reads, and refuses.
  fixtures.prose = [
    { name: 'story.txt', bytes: strToU8('Once there was a fox.\nThe fox ran into the forest.\n') },
  ];
  const paths = {};
  for (const [key, files] of Object.entries(fixtures)) {
    await mkdir(join(tmp, 'inputs', key), { recursive: true });
    paths[key] = [];
    for (const f of files) {
      const p = join(tmp, 'inputs', key, f.name);
      await writeFile(p, f.bytes);
      paths[key].push(p);
    }
  }

  // ---- the server ------------------------------------------------------------------

  const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.css': 'text/css; charset=utf-8',
    '.woff2': 'font/woff2',
  };
  const server = await serve(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const bare = path.startsWith(BARE_PATH);
    const under = bare ? BARE_PATH : path.startsWith(BASE_PATH) ? BASE_PATH : null;
    const file = under && normalize(join(SITE, path.slice(under.length)));
    if (!file || !file.startsWith(SITE) || (bare && file.startsWith(join(SITE, 'convert/lib/')))) {
      res.writeHead(404).end();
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
  const origin = `http://127.0.0.1:${server.address().port}`;
  const base = `${origin}${BASE_PATH}`;

  // ---- the run -----------------------------------------------------------------------

  const failures = [];
  const fail = (label, what) => failures.push(`${label}: ${what}`);
  // No host but the local server is reachable, so the fonts' stylesheet
  // fails at once rather than reaching the network.
  const browser = await chromium.launch({
    args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'],
  });
  try {
    const context = await browser.newContext({ acceptDownloads: true });
    const tab = await context.newPage();
    const errors = [];
    tab.on('pageerror', (e) => errors.push(e.message));
    const requests = [];
    const bodies = [];
    context.on('request', (r) => {
      requests.push(r.url());
      if (r.postDataBuffer()) bodies.push(r.url());
    });
    // What the page's policy refused, kept by a listener the test adds.
    await context.addInitScript(() => {
      window.violations = [];
      document.addEventListener('securitypolicyviolation', (e) =>
        window.violations.push(`${e.violatedDirective} ${e.blockedURI}`),
      );
    });

    await tab.goto(`${base}convert.html?now=${NOW}`);
    await tab.waitForSelector('#convert:not([hidden])');
    await tab.waitForLoadState('load');
    // The page's own stylesheet and faces are in force, both faces loaded
    // with the page, before any letter needs the second.
    const look = await tab.evaluate(async () => {
      await document.fonts.ready;
      return {
        font: getComputedStyle(document.body).fontFamily,
        faces: [...document.fonts].map((f) => f.status),
      };
    });
    const loaded = requests.length;
    if (
      !look.font.startsWith('"Source Sans Plaid"') ||
      look.faces.length !== 2 ||
      look.faces.some((f) => f !== 'loaded')
    ) {
      fail('look', `the page's stylesheet or faces are not in force: ${JSON.stringify(look)}`);
    }
    for (const u of requests) {
      if (!u.startsWith(base)) fail('load', `a request outside the site: ${u}`);
    }
    // The network cut: every conversion below runs without it.
    await context.setOffline(true);

    const idle = () => tab.waitForSelector('#convert[data-busy="false"]');
    const choose = async (key, pick) => {
      await tab.setInputFiles('#files', paths[key]);
      if (pick) await tab.selectOption('#from', pick);
      await idle();
    };
    // The formats whose tiers are set on Plaid IGT's screen.
    const ON_SCREEN = ['eaf', 'textgrid', 'srt', 'vtt'];
    // The screen up with its tiers drawn, or the plain form with no screen.
    const shows = async (label, from) => {
      const screened = ON_SCREEN.includes(from);
      if (screened) await tab.waitForSelector('#screen select[data-becomes]');
      const seen = await tab.evaluate(() => ({
        screen: !!document.querySelector('#screen.plaid-screen'),
        wide: document.body.classList.contains('wide'),
        cardHolds: !!document
          .querySelector('#import-card')
          ?.parentElement.contains(document.getElementById('run')),
        roles: !!document.querySelector(
          '[id^="choice-roles"], [id^="choice-fieldNames"], [id^="choice-speakers"]',
        ),
      }));
      const want = { screen: screened, wide: screened, cardHolds: screened, roles: false };
      if (JSON.stringify(seen) !== JSON.stringify(want)) {
        fail(
          label,
          `${screened ? 'the screen' : 'the plain form'} is not shown: ${JSON.stringify(seen)}`,
        );
      }
    };
    // A tier's menu on the screen by its key, the tabs gone through until
    // one shows it.
    const tierMenu = async (key) => {
      const sel = `#screen [data-row-key=${JSON.stringify(key)}] select[data-becomes]`;
      if (await tab.isVisible(sel)) return sel;
      for (const t of await tab.$$('#screen [role="tab"]')) {
        await t.click();
        if (await tab.isVisible(sel)) return sel;
      }
      throw new Error(`no menu for tier ${key}`);
    };
    // Each tier of `roles`, by its name or key as the command line takes it,
    // set on the screen as a person sets it: nothing in an ELAN file or a
    // TextGrid states which holds the sentences (ANSWERS).
    const setTiers = async (key, from, roles) => {
      const { choices } = await node.describe(fixtures[key], { from });
      for (const [tier, role] of Object.entries(roles)) {
        const item = choices.roles.items.find((i) => i.key === tier || i.also?.includes(tier));
        await tab.selectOption(await tierMenu(item.key), role);
      }
    };
    const answer = async (key, from) => {
      if (ANSWERS[from]) await setTiers(key, from, ANSWERS[from].roles.value);
    };
    const errorShown = async () =>
      (await tab.isVisible('#error')) ? tab.textContent('#error-text') : null;

    const convertOnPage = async (label, to, expected) => {
      await tab.selectOption('#to', to);
      // The screen done working out its settings, and the page done
      // describing the files with them.
      await tab.waitForSelector('#screen [data-building]', { state: 'detached' });
      await idle();
      await tab.waitForSelector('#run:not([disabled])');
      await tab.click('#run');
      await idle();
      const error = await errorShown();
      if (error) {
        fail(label, `the page says: ${error}`);
        return null;
      }
      const [download] = await Promise.all([
        tab.waitForEvent('download'),
        tab.click('#result a[download]'),
      ]);
      const bytes = new Uint8Array(await readFile(await download.path()));
      const [want] = expected.files;
      const link = (await tab.textContent('#result a[download]')).trim();
      if (link !== `Download ${want.name}`) fail(label, `the download reads ${link}`);
      if (download.suggestedFilename() !== want.name) {
        fail(label, `file name ${download.suggestedFilename()}, Node's ${want.name}`);
      }
      if (Buffer.compare(Buffer.from(bytes), Buffer.from(want.bytes)) !== 0) {
        fail(label, `${bytes.length} bytes differ from Node's ${want.bytes.length}`);
      }
      const shown = await tab.textContent('#result');
      // Each of the report's sentences is on the page once.
      const target = expected.losses.targets[0];
      for (const said of [
        target.counts,
        target.leftOut?.sentence,
        ...target.lost.map((f) => f.sentence),
        ...target.dropped.map((f) => f.sentence),
      ].filter(Boolean)) {
        const times = shown.split(said).length - 1;
        if (times !== 1) fail(label, `the page says ${times} times: ${said}`);
      }
      for (const w of expected.warnings) {
        if (!shown.includes(w)) fail(label, `warning not shown: ${w}`);
      }
      if (keep) await download.saveAs(join(tmp, 'downloads', download.suggestedFilename()));
      return want;
    };

    let lift = false;
    for (const c of CASES) {
      await choose(c.input, c.pick ? c.from : null);
      await shows(`read ${c.input}`, c.from);
      await answer(c.input, c.from);
      const format = c.pick
        ? await tab.inputValue('#from')
        : (await tab.textContent('#format-text')).trim();
      if (c.pick ? format !== c.from : format !== `Format: ${node.IMPORTS[c.from].label}`) {
        fail(`read ${c.input}`, `read as ${format}`);
      }
      // The line a format says of itself, under its name, where it has one.
      const about = (await tab.isVisible('#format-about'))
        ? (await tab.textContent('#format-about')).trim()
        : '';
      if (about !== (node.IMPORTS[c.from].about ?? '')) {
        fail(`read ${c.input}`, `the line under the format says ${JSON.stringify(about)}`);
      }
      for (const to of c.to) {
        const label = `${c.input} to ${to}`;
        const expected = await node.convert(fixtures[c.input], {
          from: c.from,
          to,
          choices: answered(c.from),
          ...fixed(),
        });
        const want = await convertOnPage(label, to, expected);
        if (want && to === 'flextext') {
          lift ||= Object.keys(unzipSync(want.bytes)).some((n) => n.endsWith('.lift'));
        }
        console.log(
          `${label}: ${failures.some((f) => f.startsWith(label)) ? 'DIFFERS' : 'same bytes'}`,
        );
      }
    }
    if (!lift) fail('LIFT', 'no FLEx conversion held a LIFT lexicon');

    // Another output format after a conversion clears its result, so the
    // download shown is never the last format's.
    {
      const label = 'another output format';
      await choose('eaf');
      await answer('eaf', 'eaf');
      await tab.selectOption('#to', 'srt');
      await tab.click('#run');
      await idle();
      const before = await tab.isVisible('#result a[download]');
      await tab.selectOption('#to', 'textgrid');
      const left = await tab.$$eval('#result a[download]', (as) => as.length);
      if (!before || left || (await tab.isVisible('#result'))) {
        fail(label, `a result was ${before ? '' : 'not '}shown, ${left} downloads left after`);
      }
      console.log(`${label}: ${left ? 'the old download stays' : 'the result is cleared'}`);
    }

    // A drop with no files (text, a link) changes nothing.
    {
      const label = 'a drop with no files';
      await tab.dispatchEvent('.drop', 'drop', {
        dataTransfer: await tab.evaluateHandle(() => {
          const d = new DataTransfer();
          d.setData('text/plain', 'some words');
          return d;
        }),
      });
      const names = await tab.textContent('#names');
      if (!(await tab.isVisible('#setup')) || !names.includes('lake.eaf')) {
        fail(label, `the files read ${JSON.stringify(names)}`);
      }
      console.log(`${label}: ${names.includes('lake.eaf') ? 'the files stay' : 'CLEARED'}`);
    }

    // A file edited after it was converted and chosen again is read again,
    // and one edited and not chosen again is said in the page's words
    // (H-PAGE-1).
    {
      const label = 'a file chosen again after it was edited';
      const [path] = paths.lexicon;
      const first = await readFile(path);
      await choose('lexicon');
      await tab.click('#run');
      await idle();
      const edited = [
        {
          name: fixtures.lexicon[0].name,
          bytes: strToU8(`${strFromU8(first)}kelo\tstone\tn\tRoot\n`),
        },
      ];
      await writeFile(path, edited[0].bytes);
      await choose('lexicon');
      const expected = await node.convert(edited, {
        from: 'lexicon',
        to: 'plaid-igt-json',
        choices: answered('lexicon'),
        ...fixed(),
      });
      await convertOnPage(label, 'plaid-igt-json', expected);
      await writeFile(path, first);
      // The same output format again, which clears the result for Convert.
      await tab.dispatchEvent('#to', 'change');
      await tab.click('#run');
      await idle();
      const shown = await errorShown();
      const want = 'A file changed after it was chosen. Choose the files again.';
      if (shown !== want) fail(`${label}, not chosen again`, `the page says ${shown}`);
      await choose('lexicon');
      console.log(
        `${label}: ${failures.some((f) => f.startsWith(label)) ? 'DIFFERS' : 'read again'}`,
      );
    }

    // Two choices changed on the page: the project's name, and the free
    // translation tier left out.
    {
      const label = 'eaf to flextext, two choices changed';
      await choose('eaf');
      await answer('eaf', 'eaf');
      // The page describes the files again once the tiers are set, which
      // draws the name's box anew: typed before, the name could be lost.
      await tab.waitForSelector('#screen [data-building]', { state: 'detached' });
      await idle();
      await tab.fill('#choice-name', 'Lake stories');
      await tab.press('#choice-name', 'Tab');
      await idle();
      // The settings in the screen's words, under its two headings.
      const sel = await tierMenu('A > ft@ (Symbolic_Association)');
      const groups = await tab.$$eval(`${sel} optgroup`, (gs) =>
        gs.map((g) => `${g.label}: ${[...g.children].map((o) => o.textContent).join(', ')}`),
      );
      const words =
        'Structure: Sentences, Words, Morphemes | Fields: Document Field, Sentence Field, Word Field, Orthography, Morpheme Field, Glosses, Morpheme Type, Vocabulary Field';
      if (groups.join(' | ') !== words) fail(label, `the settings read ${groups.join(' | ')}`);
      await tab.selectOption(sel, 'out');
      const given = answered('eaf', {
        name: { value: 'Lake stories' },
        roles: { value: { 'ft@': 'out' } },
      });
      const expected = await node.convert(fixtures.eaf, {
        from: 'eaf',
        to: 'flextext',
        choices: given,
        ...fixed(),
      });
      const plain = await node.convert(fixtures.eaf, {
        from: 'eaf',
        to: 'flextext',
        choices: answered('eaf'),
        ...fixed(),
      });
      if (
        Buffer.compare(Buffer.from(expected.files[0].bytes), Buffer.from(plain.files[0].bytes)) ===
        0
      ) {
        fail(label, 'the choices changed nothing in Node');
      }
      await convertOnPage(label, 'flextext', expected);
      console.log(
        `${label}: ${failures.some((f) => f.startsWith(label)) ? 'DIFFERS' : 'same bytes'}`,
      );
    }

    // The screen's list of values, a file it makes itself, under the page's
    // policy and with the network cut: a row for each annotation.
    {
      const label = 'eaf, the list of values';
      await choose('eaf');
      await answer('eaf', 'eaf');
      await tab.waitForSelector('#screen [data-building]', { state: 'detached' });
      const [download] = await Promise.all([
        tab.waitForEvent('download'),
        tab.click('#screen [data-value-list]'),
      ]);
      const bytes = await readFile(await download.path());
      if (bytes.subarray(0, 3).toString('hex') !== 'efbbbf') fail(label, 'no byte order mark');
      const rows = bytes.subarray(3).toString('utf8').trim().split('\r\n');
      const annotations = strFromU8(fixtures.eaf[0].bytes).match(/ANNOTATION_ID=/g).length;
      if (download.suggestedFilename() !== 'values.csv')
        fail(label, `file name ${download.suggestedFilename()}`);
      if (rows[0] !== 'File,Tier,Value,Start,End,Destination,Note')
        fail(label, `the first row reads ${rows[0]}`);
      if (rows.length !== annotations + 1)
        fail(label, `${rows.length - 1} rows, ${annotations} annotations`);
      console.log(
        `${label}: ${failures.some((f) => f.startsWith(label)) ? 'DIFFERS' : `${annotations} rows`}`,
      );
      await idle();
    }

    // The project's name typed while the page describes the files again,
    // after a tier changed on the screen, which draws the name's box anew:
    // what was typed stays whole (H-PAGE-2).
    {
      const label = 'a name typed while the page describes again';
      await choose('eaf');
      await answer('eaf', 'eaf');
      await tab.waitForSelector('#screen [data-building]', { state: 'detached' });
      await idle();
      await tab.click('#choice-name', { clickCount: 3 });
      await tab.keyboard.type('Lake');
      // Each name box the page draws, as it reads once the form is drawn.
      await tab.evaluate(() => {
        window.nameBoxes = [];
        new MutationObserver(() => {
          const box = document.getElementById('choice-name');
          if (box && !box.dataset.seen) {
            box.dataset.seen = 'true';
            window.nameBoxes.push(box.value);
          }
        }).observe(document.getElementById('choices'), { childList: true });
      });
      // A tier changed with the focus left in the name's box.
      const sel = await tierMenu('A > ft@ (Symbolic_Association)');
      await tab.$eval(sel, (s) => {
        s.value = 'out';
        s.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await tab.waitForSelector('#screen [data-building]', { state: 'detached' });
      await idle();
      const drawn = await tab.evaluate(() => window.nameBoxes);
      if (!drawn.length || drawn.some((v) => v !== 'Lake')) {
        fail(label, `the name's box was drawn reading ${JSON.stringify(drawn)}`);
      }
      await tab.keyboard.type(' stories');
      const typed = await tab.inputValue('#choice-name');
      if (typed !== 'Lake stories') fail(label, `the box reads ${JSON.stringify(typed)}`);
      await tab.keyboard.press('Tab');
      await idle();
      const expected = await node.convert(fixtures.eaf, {
        from: 'eaf',
        to: 'flextext',
        choices: answered('eaf', {
          name: { value: 'Lake stories' },
          roles: { value: { 'ft@': 'out' } },
        }),
        ...fixed(),
      });
      await convertOnPage(label, 'flextext', expected);
      console.log(
        `${label}: ${failures.some((f) => f.startsWith(label)) ? 'DIFFERS' : 'kept whole'}`,
      );
    }

    // A conversion that fails on the screen says so in the card, beside
    // Convert, in view (H-PAGE-3). The file changed on disk since it was
    // chosen, so the conversion cannot read it.
    {
      const label = 'a failure at Convert on the screen';
      const [path] = paths.eaf;
      await writeFile(path, await readFile(path));
      await tab.dispatchEvent('#to', 'change');
      await tab.click('#run');
      await idle();
      const where = await tab.evaluate(() => {
        const error = document.getElementById('error');
        const box = error.getBoundingClientRect();
        return {
          shown: !error.hidden,
          inCard: !!error.closest('section[aria-labelledby="import-card"]'),
          inView: box.top >= 0 && box.bottom <= innerHeight,
        };
      });
      if (!where.shown || !where.inCard || !where.inView) {
        fail(label, `the message is ${JSON.stringify(where)}`);
      }
      await choose('eaf');
      console.log(
        `${label}: ${failures.some((f) => f.startsWith(label)) ? 'OUT OF SIGHT' : 'in the card'}`,
      );
    }

    // One file the converter cannot read among good ones is taken out by
    // its button, and the rest convert (RP44 H5).
    {
      const label = 'one unreadable file taken out';
      await tab.setInputFiles('#files', [...paths.eaf, ...paths.broken]);
      await idle();
      const refused = await errorShown();
      if (!refused?.includes('broken.eaf')) fail(label, `the page says ${refused}`);
      const remove = '#names button[aria-label="Remove broken.eaf"]';
      if (!(await tab.isVisible(remove))) {
        fail(label, 'no button takes the file out');
      } else {
        await tab.click(remove);
        await idle();
        const names = await tab.textContent('#names');
        if (names.includes('broken.eaf') || !names.includes('lake.eaf')) {
          fail(label, `the files read ${JSON.stringify(names)}`);
        }
        if (await errorShown()) fail(label, `the page still says ${await errorShown()}`);
        await answer('eaf', 'eaf');
        const expected = await node.convert(fixtures.eaf, {
          from: 'eaf',
          to: 'flextext',
          choices: answered('eaf'),
          ...fixed(),
        });
        await convertOnPage(label, 'flextext', expected);
      }
      console.log(
        `${label}: ${failures.some((f) => f.startsWith(label)) ? 'STUCK' : 'the rest convert'}`,
      );
    }

    // A file taken out by its button leaves the tiers set and the project
    // name typed for the files that stay (RV-UI MEDIUM-1).
    {
      const label = 'a file taken out keeps what was set';
      await choose('two');
      await shows(label, 'eaf');
      const A = 'A';
      const wd = 'A > wd@ (Symbolic_Subdivision)';
      await tab.selectOption(await tierMenu(A), 'sentences');
      await tab.selectOption(await tierMenu(wd), 'words');
      await tab.waitForSelector('#screen [data-building]', { state: 'detached' });
      await idle();
      await tab.fill('#choice-name', 'Kept name');
      await tab.press('#choice-name', 'Tab');
      await idle();
      await tab.click('#names button[aria-label="Remove pond.eaf"]');
      await idle();
      await tab.waitForSelector('#screen select[data-becomes]');
      const kept = {
        names: (await tab.textContent('#names')).includes('pond.eaf'),
        A: await tab.inputValue(await tierMenu(A)),
        wd: await tab.inputValue(await tierMenu(wd)),
        name: await tab.inputValue('#choice-name'),
      };
      const want = { names: false, A: 'sentences', wd: 'words', name: 'Kept name' };
      if (JSON.stringify(kept) !== JSON.stringify(want)) {
        fail(label, `after the button the page holds ${JSON.stringify(kept)}`);
      }
      console.log(`${label}: ${failures.some((f) => f.startsWith(label)) ? 'RESET' : 'kept'}`);
    }

    // Two files taken out at once, of files the format picked is one of two
    // for: the format, the tiers and the name stay.
    {
      const label = 'two files taken out at once';
      await choose('mixed', 'eaf');
      await shows(label, 'eaf');
      await tab.selectOption(await tierMenu('A'), 'sentences');
      await tab.waitForSelector('#screen [data-building]', { state: 'detached' });
      await idle();
      await tab.fill('#choice-name', 'Kept name');
      await tab.press('#choice-name', 'Tab');
      await idle();
      await tab.evaluate(() => {
        for (const f of ['pond.eaf', 'river.eaf'])
          document.querySelector(`#names button[aria-label="Remove ${f}"]`).click();
      });
      await idle();
      await tab.waitForSelector('#screen select[data-becomes]');
      await idle();
      const held = {
        from: await tab.inputValue('#from'),
        A: await tab.inputValue(await tierMenu('A')),
        name: await tab.inputValue('#choice-name'),
      };
      const want = { from: 'eaf', A: 'sentences', name: 'Kept name' };
      if (JSON.stringify(held) !== JSON.stringify(want)) {
        fail(label, `after the buttons the page holds ${JSON.stringify(held)}`);
      }
      console.log(`${label}: ${failures.some((f) => f.startsWith(label)) ? 'RESET' : 'kept'}`);
    }

    // A choice that takes a later one away, and the form of a word list
    // given to another column and back: neither is refused.
    {
      const label = 'a choice that makes another void';
      await choose('twoHeaders');
      const uncheck = async (id) => {
        await tab.uncheck(id);
        await idle();
        const error = await errorShown();
        if (error) fail(label, `after ${id} the page says ${error}`);
      };
      await tab.fill('#choice-lexiconName', 'Kept lexicon');
      await tab.press('#choice-lexiconName', 'Tab');
      await idle();
      await uncheck('#choice-subHeader');
      await uncheck('#choice-header');
      if (await tab.isVisible('#choice-subHeader')) fail(label, 'the void choice is still asked');
      await choose('twoHeaders');
      for (const n of [1, 0]) {
        await tab.selectOption(`#choice-columns-${n}`, { label: 'the form' });
        await idle();
        const error = await errorShown();
        if (error) fail(label, `with column ${n} the form the page says ${error}`);
      }
      console.log(`${label}: ${failures.some((f) => f.startsWith(label)) ? 'REFUSED' : 'dropped'}`);
    }

    // Another output format chosen while a conversion runs: its result is not
    // shown under the new one.
    {
      const label = 'another output format while converting';
      await choose('lexicon');
      await choose('cldf', 'cldf');
      await tab.selectOption('#to', 'flextext');
      await tab.click('#run');
      await tab.selectOption('#to', 'latex');
      await idle();
      if (await tab.isVisible('#result')) fail(label, 'the first result is shown');
      if (!(await tab.isVisible('#run'))) fail(label, 'Convert is gone');
      console.log(`${label}: ${failures.some((f) => f.startsWith(label)) ? 'WRONG' : 'dropped'}`);
    }

    // Two patterns of tiers on the screen: its tabs gone through in order,
    // the tiers set on the drawing, the foot's button to the next pattern,
    // then the conversion against the command line's for the same choices.
    {
      const label = 'two patterns to flextext';
      await choose('patterns');
      await shows(label, 'eaf');
      const tabs = await tab.$$eval('#screen [role="tab"]', (ts) =>
        ts.map((t) => [t.textContent, t.getAttribute('aria-selected'), t.tagName]),
      );
      if (
        tabs.length !== 2 ||
        !tabs[0][0].startsWith('Pattern 1') ||
        tabs[0][1] !== 'true' ||
        tabs.some((t) => t[2] !== 'BUTTON')
      ) {
        fail(label, `the tabs read ${JSON.stringify(tabs)}`);
      }
      const row = (key) => `#screen [data-row-key=${JSON.stringify(key)}] select[data-becomes]`;
      if (await tab.isVisible(row('nt@'))) fail(label, 'pattern 1 shows the tier of pattern 2');
      await tab.selectOption(row('A'), 'sentences');
      await tab.selectOption(row('A > wd@ (Symbolic_Subdivision)'), 'words');
      await tab.selectOption(row('A > wd@ > mb@ (Symbolic_Subdivision)'), 'morphemes');
      // The gloss tier under the morphemes waits for a person (2026-12-21).
      if (await tab.isVisible('#screen [data-next-structure]')) {
        fail(label, 'the foot offers the next pattern with the gloss tier unassigned');
      }
      await tab.selectOption(row('A > wd@ > mb@ > ge@ (Symbolic_Association)'), 'onMorpheme');
      if (!(await tab.isDisabled('#run'))) fail(label, 'Convert is on with a tier unassigned');
      const next = (await tab.textContent('#screen [data-next-structure]')).trim();
      if (next !== 'Go to pattern 2') fail(label, `the foot reads ${next}`);
      await tab.click('#screen [data-next-structure]');
      const shown = '#screen [role="tab"][aria-selected="true"]';
      await tab
        .waitForFunction(
          (sel) => document.querySelector(sel)?.textContent.startsWith('Pattern 2'),
          shown,
          { timeout: 5000 },
        )
        .catch(() => {});
      const on = await tab.textContent(shown);
      if (!on.startsWith('Pattern 2')) fail(label, `the tab shown is ${on}`);
      await tab.selectOption(row('nt@'), 'onDocument');
      const expected = await node.convert(fixtures.patterns, {
        from: 'eaf',
        to: 'flextext',
        choices: answered('eaf', { roles: { value: { 'nt@': 'onDocument' } } }),
        ...fixed(),
      });
      await convertOnPage(label, 'flextext', expected);
      console.log(
        `${label}: ${failures.some((f) => f.startsWith(label)) ? 'DIFFERS' : 'same bytes'}`,
      );
    }

    // What the package refuses, in its own words.
    const refusal = async (label, key, from, pick) => {
      await choose(key, pick);
      const shown = await errorShown();
      const want = await node
        .describe(fixtures[key], { from })
        .then(() => null)
        .catch((e) => e.message);
      if (!want) fail(label, 'Node read it');
      else if (shown !== want)
        fail(label, `the page says ${JSON.stringify(shown)}, Node ${JSON.stringify(want)}`);
      if (await tab.isVisible('#run')) fail(label, 'Convert is offered');
      console.log(`${label}: ${shown === want ? 'the package’s message' : 'DIFFERS'}`);
    };
    await refusal('a broken ELAN file', 'broken', 'eaf', null);
    const offered = await (async () => {
      await tab.setInputFiles('#files', paths.unknown);
      return tab.$$eval('#from option', (os) => os.map((o) => o.value).filter(Boolean));
    })();
    if (offered.join() !== Object.keys(node.IMPORTS).join()) {
      fail('a file no format reads', `the formats offered are ${offered.join(', ')}`);
    }
    await refusal('a file no format reads, read as ELAN', 'unknown', 'eaf', 'eaf');
    await refusal('running prose in a .txt', 'prose', 'lexicon', null);

    // With files chosen, leaving or reloading the page asks first, since
    // what was set on them is kept nowhere (RP44 M1).
    {
      const label = 'leaving with files chosen';
      const asks = () =>
        tab.evaluate(() => {
          const e = new Event('beforeunload', { cancelable: true });
          dispatchEvent(e);
          return e.defaultPrevented;
        });
      await choose('eaf');
      if (!(await asks())) fail(label, 'the page does not ask');
      await tab.setInputFiles('#files', []);
      if (await asks()) fail(label, 'the page asks with no files chosen');
      console.log(
        `${label}: ${failures.some((f) => f.startsWith(label)) ? 'WRONG' : 'asks first'}`,
      );
    }

    // The downloads are blob: URLs the page made, which leave nothing.
    const after = requests.slice(loaded).filter((u) => !u.startsWith('blob:'));
    for (const u of after) fail('after the load', `a request: ${u}`);
    for (const u of bodies) fail('a request with a body', u);
    const outside = requests.filter((u) => !u.startsWith(origin) && !u.startsWith('blob:'));
    for (const u of outside) fail('another host', u);
    console.log(
      `requests: ${loaded} in the load, all to the site, ${after.length} after it, ${bodies.length} with a body`,
    );
    const kept = await tab.evaluate(async () => ({
      localStorage: localStorage.length,
      sessionStorage: sessionStorage.length,
      cookie: document.cookie,
      indexedDB: (await indexedDB.databases()).length,
      caches: (await caches.keys()).length,
      serviceWorkers: (await navigator.serviceWorker?.getRegistrations())?.length ?? 0,
    }));
    if (Object.values(kept).some(Boolean)) fail('kept', JSON.stringify(kept));
    console.log(`kept after the conversions: ${JSON.stringify(kept)}`);
    const violations = await tab.evaluate(() => window.violations);
    for (const v of violations) fail('the page’s policy', v);
    const policy = await tab.$eval('meta[http-equiv="Content-Security-Policy"]', (m) => m.content);
    if (!/connect-src 'none'/.test(policy)) fail('the page’s policy', policy);
    console.log(`policy violations: ${violations.length}`);
    for (const e of errors) fail('page', e);

    // The page with no converter beside it.
    await context.setOffline(false);
    const bare = await context.newPage();
    await bare.goto(`${origin}${BARE_PATH}convert.html`);
    await bare.waitForSelector('#unavailable:not([hidden])');
    if (await bare.isVisible('#convert')) fail('no converter', 'the form is shown');
    console.log(`no converter: ${(await bare.textContent('#unavailable')).trim()}`);
  } finally {
    await browser.close();
    server.close();
  }

  if (failures.length) {
    console.error(`\n${failures.length} failures:\n${failures.join('\n')}`);
    return true;
  }
  console.log('\nthe page gave the Node build’s bytes for every conversion');
  return false;
}
