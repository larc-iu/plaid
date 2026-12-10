// What the package's code reaches of the world. Nothing it imports, at any
// depth, may reach a client, React, a screen or a hook, or touch the
// network, the page, storage, the console, the clock, a timer or chance, or
// call a server through a client passed in (a parameter named `client`), or
// follow the person's language (an Intl object, a toLocale call or
// localeCompare, out for the reasons igt/view/order.js gives), but what
// KNOWN lists, so the package is pure but for KNOWN's entries. The
// import graph is walked from every module under src/ but the tests (the
// readers and planners, the writers, the view, the reading of a plan, the
// shared helpers), and each module reached is read for those uses. What is
// found must be exactly KNOWN: a new use fails, and so does a known one that
// is gone, so the list only ever shrinks. Each known one says why it is there
// and what would take it out. In the style of the converter's closure guard
// (closure.test.js), which builds the bundle instead. The walk also starts
// from the main entry's own modules in tool/ (index.js, shown.js and the
// worker's two), where the tool's defaults are taken. The server entry,
// tool/server.js, which exports from a server and imports into one through
// a client, is not walked.

import { readFileSync, readdirSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const CONVERT = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(CONVERT, '../..');
const ALIASES = {
  '@/': join(REPO, 'plaid-igt/src/'),
  '@ui/': join(REPO, 'plaid-ui/src/'),
};

// Every module under src/, at any depth, but the tests and the fixtures the
// export tests share, and the main entry's modules in tool/.
const TOOL = resolve(CONVERT, '../tool');
const ROOTS = [
  ...readdirSync(CONVERT, { recursive: true })
    .map((f) => join(CONVERT, f))
    .filter((f) => /\.js$/.test(f) && !/\.test\.js$/.test(f))
    .filter((f) => !/\/testFixtures\.js$/.test(f)),
  ...['index.js', 'shown.js', 'worker.js', 'inWorker.js'].map((f) => join(TOOL, f)),
];

// Imports that are not allowed whatever the depth.
const FORBIDDEN_IMPORTS = [
  [/^(react|react-dom|sonner)(\/|$)/, 'React or a toast'],
  [/^@larc-iu\/plaid-client$/, 'the client package'],
  [/\.jsx$/, 'a component'],
  [/\/(components|hooks)\//, 'a screen or a hook'],
  [/plaid-client-js\/src\/(index|client|http|apiProject|batch)\.js$/, 'the client'],
  // The package's messages are data (messages.js): it keeps no translator
  // and reads no interface language. The apps' language layer, and i18next
  // under it, are the apps'.
  [/^(i18next|react-i18next)(\/|$)/, 'a translator'],
  [/(^|\/)i18n(Markup)?(\.js)?$/, 'a translator'],
  // The client's id source (client/ids.js) mints from the clock and chance.
  // It lives here because the client ships it, but no module of the
  // package's may use it: ids are the caller's (a `mint`, ids.js).
  [/(^|\/)client\/ids(\.js)?$/, 'the id source'],
];
// The outside packages the package may use (the owner's decision 2). Any
// other bare import is a finding.
const PACKAGES = new Set(['fflate', 'saxes', 'xmlchars', 'intl-messageformat']);
const packageOf = (spec) =>
  spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
// Uses of the world, read line by line in a module's code with its comments
// blanked out.
const FORBIDDEN_USES = [
  [/\bfetch\s*\(/, 'fetch'],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bdocument\.(createElement|querySelector|body|getElement)/, 'the page'],
  [/\bwindow\./, 'the window'],
  [/\b(localStorage|sessionStorage)\b/, 'storage'],
  [/\bnavigator\./, 'the browser'],
  [/\bgetComputedStyle\b/, 'the page'],
  [/\bconsole\.\w+/, 'the console'],
  // A server reached through a client the caller passes in: the package
  // imports no client, but a function that takes one calls it. Every such
  // function names its parameter `client`.
  [/\bclient\s*\.\s*\w+/, 'a server, through a client passed in'],
  [/\bDate\.now\s*\(/, 'the clock'],
  // `new Date`, `new Date()`: the clock. `new Date(x)` reads x.
  [/\bnew\s+Date\b(?!\s*\(\s*[^)\s])/, 'the clock'],
  // `Date()` called without `new` is the time as a string.
  [/(?<!\bnew\s+)(?<![\w.$])Date\s*\(/, 'the clock'],
  // `const { now } = Date`, `const D = Date`: the clock under another name.
  [/=\s*Date\b(?!\s*[.(])/, 'the clock'],
  [/\bperformance\./, 'the clock'],
  // A File's date is now unless it is given one, on the same line.
  [/\bnew\s+File\s*\((?!.*\blastModified\b)/, 'the clock'],
  [/\bprocess\.hrtime\b/, 'the clock'],
  [/\bMath\.random\s*\(/, 'chance'],
  [/\b(randomUUID|getRandomValues)\b/, 'chance'],
  [/\buuidv[47]\s*\(/, 'a new id'],
  [/\b(setTimeout|setInterval)\s*\(/, 'a timer'],
  // Every Intl constructor, every toLocale call and localeCompare, whatever
  // their arguments: each follows the machine where the locale it asks for
  // is not supported, and the ICU version (view/order.js).
  [/\bIntl\s*(\.\w+|\[)/, "the person's language"],
  [/\.toLocale\w*\s*\(/, "the person's language"],
  [/\blocaleCompare\b/, "the person's language"],
  // `const { Collator } = Intl`, `const I = Intl`: Intl under another name.
  [/=\s*Intl\b(?!\s*[.[])/, "the person's language"],
  // A translator set from outside, or the interface's language read: what
  // messages.js once held for the apps (setTranslator, language()).
  [/\b(setTranslator|i18next)\b/, 'a translator'],
  [/(?<![\w.$])language\s*\(\s*\)/, 'the interface language'],
];

/**
 * `code` with every comment blanked to spaces, its lines kept in place. Read
 * in one pass, so a comment marker inside a string or another comment (a
 * `/*.json` in a line comment) starts nothing.
 */
function stripComments(code) {
  let out = '';
  let i = 0;
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  while (i < code.length) {
    const c = code[i];
    const next = code[i + 1];
    if (c === '/' && next === '/') {
      const end = code.indexOf('\n', i);
      const stop = end === -1 ? code.length : end;
      out += blank(code.slice(i, stop));
      i = stop;
    } else if (c === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end === -1 ? code.length : end + 2;
      out += blank(code.slice(i, stop));
      i = stop;
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < code.length && code[j] !== c) j += code[j] === '\\' ? 2 : 1;
      out += code.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/** Each forbidden use in `code`: `what | the line, trimmed`. */
const usesIn = (code) => {
  const out = [];
  for (const line of stripComments(code).split('\n')) {
    for (const [re, what] of FORBIDDEN_USES) {
      if (re.test(line)) out.push(`${what} | ${line.trim()}`);
    }
  }
  return out;
};

// What the walk finds today, use by use (`what | the line`), each with why it
// is there. A new use, even in a file listed here, fails, and so does a
// listed one that is gone.
const KNOWN = {
  // The client's id source, the one module here that reads the clock and
  // chance on purpose. It is the client's (plaid-client-js ships it from
  // here, stage.mjs), and the apps and the converter's tool mint with it.
  // No module of the package's imports it (FORBIDDEN_IMPORTS), so it is
  // walked only as itself.
  'plaid-convert/src/client/ids.js': [
    'a new id | export function uuidv4() {',
    'a new id | export function uuidv7() {',
    'chance | crypto.getRandomValues(b);',
    'chance | crypto.getRandomValues(b);',
    'the clock | const now = Date.now();',
  ],
  // The main entry's defaults, at the tool's edge on purpose: a call that
  // names no id source mints with the client's uuidv7, and one that names
  // no time takes the clock's. The package's own code requires both.
  'plaid-convert/tool/index.js': ['the id source | ../src/client/ids.js'],
  'plaid-convert/tool/shown.js': [
    'the clock | export const clock = () => new Date().toISOString();',
  ],
  // The plain text export pads columns by grapheme, which Intl.Segmenter
  // counts. Its rules are not the person's language but they are ICU's, of
  // the version the browser or Node carries. A grapheme splitter of its own
  // would end it.
  'plaid-convert/src/ui/lib/displayWidth.js': [
    "the person's language | segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });",
  ],
};

const specifiers = (code) => {
  const out = [];
  // A statement's own text holds no quote before its source, so a match
  // never runs across a string.
  const re =
    /(?:^|\n)\s*(?:import|export)\s[^;'"`]*?\sfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const m of code.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
};

const resolveFrom = (file, asked) => {
  // A bundler's query (`?raw`, a file read as text) names the file it reads.
  const spec = asked.split('?')[0];
  let base = null;
  if (spec.startsWith('.')) base = resolve(dirname(file), spec);
  for (const [a, to] of Object.entries(ALIASES))
    if (spec.startsWith(a)) base = to + spec.slice(a.length);
  if (!base) return null;
  for (const c of [base, `${base}.js`, `${base}.jsx`, join(base, 'index.js')]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  throw new Error(`${relative(REPO, file)}: cannot resolve ${spec}`);
};

function walk() {
  const found = {};
  const seen = new Set();
  const queue = [...ROOTS];
  const note = (file, use) => {
    const key = relative(REPO, file);
    found[key] ??= [];
    found[key].push(use);
  };
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.(js|mjs|jsx)$/.test(file)) continue;
    const code = stripComments(readFileSync(file, 'utf8'));
    for (const use of usesIn(code)) note(file, use);
    for (const spec of specifiers(code)) {
      const forbidden = FORBIDDEN_IMPORTS.find(([re]) => re.test(spec));
      if (forbidden) {
        note(file, `${forbidden[1]} | ${spec}`);
        continue;
      }
      if (!spec.startsWith('.') && !Object.keys(ALIASES).some((a) => spec.startsWith(a))) {
        if (!PACKAGES.has(packageOf(spec))) note(file, `a package | ${spec}`);
        continue;
      }
      const next = resolveFrom(file, spec);
      const bad = FORBIDDEN_IMPORTS.find(([re]) => re.test(next));
      if (bad) {
        note(file, `${bad[1]} | ${spec}`);
        continue;
      }
      // What is outside the package is not the package's (boundary.test.js
      // refuses it), so the walk stops there.
      if (!next.startsWith(`${CONVERT}/`) && !next.startsWith(`${TOOL}/`)) {
        note(file, `outside the package | ${spec}`);
        continue;
      }
      queue.push(next);
    }
  }
  for (const list of Object.values(found)) list.sort();
  return { found, seen };
}

it("the package reaches no client, screen, network, page, console, clock, timer, chance or person's language but what KNOWN lists", () => {
  const { found, seen } = walk();
  if (process.env.PURITY_DUMP) {
    writeFileSync(process.env.PURITY_DUMP, JSON.stringify(found, null, 1));
  }
  expect(seen.size).toBeGreaterThan(ROOTS.length);
  expect(found).toEqual(
    Object.fromEntries(Object.entries(KNOWN).map(([k, v]) => [k, [...v].sort()])),
  );
});

// Each kind of use, planted as the review planted them, must be found, and
// what the rules must leave alone is left alone.
it('finds every planted use', () => {
  const plants = {
    'fetch(url)': 'fetch',
    'new XMLHttpRequest()': 'XMLHttpRequest',
    'document.createElement("a")': 'the page',
    'window.open()': 'the window',
    'localStorage.getItem(k)': 'storage',
    'navigator.language': 'the browser',
    'Date.now()': 'the clock',
    'const d = new Date();': 'the clock',
    'const d = new Date;': 'the clock',
    'const s = Date();': 'the clock',
    'performance.now()': 'the clock',
    'Math.random()': 'chance',
    'crypto.randomUUID()': 'chance',
    'uuidv7()': 'a new id',
    'setTimeout(f, 1)': 'a timer',
    "new Intl.Collator('und')": "the person's language",
    "new Intl.Collator('en', { numeric: true })": "the person's language",
    'new Intl.NumberFormat().format(n)': "the person's language",
    "d.toLocaleDateString('und')": "the person's language",
    "n.toLocaleString('en')": "the person's language",
    "a.localeCompare(b, 'und')": "the person's language",
    // The second pass's plants.
    'const { now } = Date; now()': 'the clock',
    'const D = Date;': 'the clock',
    'String.prototype.localeCompare.call(a, b)': "the person's language",
    "new Intl['Collator']()": "the person's language",
    'process.hrtime.bigint()': 'the clock',
    'performance.timeOrigin': 'the clock',
    // The ids and the clock's pass (PKGPURE).
    "new File([bytes], 'a.wav')": 'the clock',
    // The fixed order's pass (PKGSORT).
    'const { Collator } = Intl;': "the person's language",
    'const I = Intl;': "the person's language",
    'xs.sort((a, b) => a.localeCompare(b))': "the person's language",
    's.toLocaleLowerCase()': "the person's language",
    // The messages' pass (PKGMSG).
    'setTranslator(t)': 'a translator',
    "i18next.t('x')": 'a translator',
    'const lng = language();': 'the interface language',
  };
  for (const [code, what] of Object.entries(plants)) {
    expect(usesIn(code), code).toEqual([`${what} | ${code}`]);
  }
  for (const fine of [
    'new Date(exportedAt)',
    'new Date(ms).toISOString()',
    'isDate(x)',
    'myDate()',
    'const d = new Date(x);',
    'const t = Date.parse(s);',
    "new File([bytes], 'a.wav', { lastModified: 0 })",
    'xs.sort(byCodePoint)',
    'const isIntl = x;',
    'const lng = options.language();',
    'messageLanguage(x)',
  ]) {
    expect(usesIn(fine), fine).toEqual([]);
  }
  expect(usesIn('// fetch(x)\nconst a = 1; /* Date.now() */')).toEqual([]);
  // A block comment's opener inside a line comment opens nothing.
  expect(usesIn('// see locales/*.json\nfetch(x)\n// */')).toEqual(['fetch | fetch(x)']);
  expect(usesIn("const s = '// not a comment'; fetch(x)")).toEqual([
    "fetch | const s = '// not a comment'; fetch(x)",
  ]);
  expect(packageOf('@scope/pkg/sub')).toBe('@scope/pkg');
  const translator = (spec) =>
    FORBIDDEN_IMPORTS.some(([re, what]) => what === 'a translator' && re.test(spec));
  for (const spec of ['i18next', 'react-i18next', '@ui/lib/i18n.js', '../ui/lib/i18nMarkup.js']) {
    expect(translator(spec), spec).toBe(true);
  }
  expect(translator('./messages.js')).toBe(false);
  const idSource = (spec) =>
    FORBIDDEN_IMPORTS.some(([re, what]) => what === 'the id source' && re.test(spec));
  for (const spec of [
    '../../client/ids.js',
    './client/ids.js',
    '/r/plaid-convert/src/client/ids.js',
  ]) {
    expect(idSource(spec), spec).toBe(true);
  }
  for (const spec of ['../../ids.js', '../../plaid-client-js/src/ids.js', './client/idsOf.js']) {
    expect(idSource(spec), spec).toBe(false);
  }
  expect(PACKAGES.has(packageOf('uuid'))).toBe(false);
});
