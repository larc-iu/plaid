// What the package's code reaches of the world. Nothing it imports, at any
// depth, may reach a client, React, a screen or a hook, or touch the
// network, the page, storage, the console, the clock, a timer or chance, or
// call a server through a client passed in (a parameter named `client`), but
// what KNOWN lists, so the package is pure but for KNOWN's entries. The
// import graph is walked from every module under src/ but the tests (the
// readers and planners, the writers, the view, the reading of a plan, the
// shared helpers), and each module reached is read for those uses. What is
// found must be exactly KNOWN: a new use fails, and so does a known one that
// is gone, so the list only ever shrinks. Each known one says why it is there
// and what would take it out. In the style of the converter's closure guard
// (closure.test.js), which builds the bundle instead. The converter's own
// export from a server and import into one are in tool/, which is not walked.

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
// export tests share.
const ROOTS = readdirSync(CONVERT, { recursive: true })
  .map((f) => join(CONVERT, f))
  .filter((f) => /\.js$/.test(f) && !/\.test\.js$/.test(f))
  .filter((f) => !/\/testFixtures\.js$/.test(f));

// Imports that are not allowed whatever the depth.
const FORBIDDEN_IMPORTS = [
  [/^(react|react-dom|sonner)(\/|$)/, 'React or a toast'],
  [/^@larc-iu\/plaid-client$/, 'the client package'],
  [/\.jsx$/, 'a component'],
  [/\/(components|hooks)\//, 'a screen or a hook'],
  [/plaid-client-js\/src\/(index|client|http|apiProject|batch)\.js$/, 'the client'],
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
  // The id source a planner (mint) and newPreset take when their caller
  // passes none, as the app's screens do. The converter passes its own (its
  // mint, and the preset id 'converter'). Every caller passing one ends these.
  'plaid-convert/src/client/ids.js': [
    'a new id | export function uuidv4() {',
    'a new id | export function uuidv7() {',
    'chance | crypto.getRandomValues(b);',
    'chance | crypto.getRandomValues(b);',
    'the clock | const now = Date.now();',
  ],
  'plaid-convert/src/igt/export/presets.js': ['a new id | id = uuidv4(),'],
  // The time a conversion's files say they were written, now unless the
  // caller gives one (the tests and the identity runs do).
  'plaid-convert/src/convert.js': ['the clock | exportedAt = new Date().toISOString(),'],
  // LIFT's writer stays in the app unedited (the brief), so the package
  // reaches it outside itself, through a re-export at the path it would have.
  // Moving lift.js in, its t() taken from messages.js, ends it.
  'plaid-convert/src/igt/export/lift.js': [
    'outside the package | ../../../../plaid-igt/src/export/lift.js',
  ],
  // humanizeError words a lock held by the signed-in person as theirs, and
  // reads who that is from storage. Passing the person in ends it.
  'plaid-convert/src/ui/lib/errors.js': [
    "storage | return globalThis.localStorage?.getItem('userId') || null;",
  ],
  // The tagset editor's order of values and its summaries, in the person's
  // language, beside the tagset readers the LaTeX book uses. Moving them to
  // the editor's code ends these.
  'plaid-convert/src/igt/domain/tagsets.js': [
    "the person's language | .sort((a, b) => b.count - a.count || a.part.localeCompare(b.part));",
    "the person's language | const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });",
    "the person's language | return [...byValue.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));",
  ],
  // Orders the readers, the loss report and the shared name collation sort
  // in, by the machine's language and ICU. An order is part of what they
  // give, and this move changes no order. A fixed collation ends them.
  'plaid-convert/src/ui/domain/collation.js': [
    "the person's language | collationKey(a).localeCompare(collationKey(b), undefined, { numeric: true });",
    "the person's language | const numericCollator = new Intl.Collator(undefined, { numeric: true });",
  ],
  'plaid-convert/src/igt/import/flex/flextextParser.js': [
    "the person's language | a.name.localeCompare(b.name, undefined, { numeric: true }),",
  ],
  'plaid-convert/src/igt/import/flex/fwdataParser.js': [
    "the person's language | .sort((a, b) => b.entries + b.senses - (a.entries + a.senses) || a.name.localeCompare(b.name));",
  ],
  'plaid-convert/src/igt/import/cldf/readDataset.js': [
    "the person's language | .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));",
  ],
  'plaid-convert/src/igt/fidelity/catalog.js': [
    "the person's language | const sorted = [...names].sort((a, b) => a.localeCompare(b));",
  ],
  // Bulk Add's operation label, which History shows, writes its count in the
  // machine's way.
  'plaid-convert/src/igt/import/vocabBulkPlan.js': [
    "the person's language | `Bulk add: ${created.toLocaleString()} ${created === 1 ? 'entry' : 'entries'} added, ${updated} updated`;",
  ],
  // countOf writes a number in the machine's own way, for the English-only
  // screens. The export writes its README's numbers itself (writeExport.js).
  // Writes to a server through the client its caller passes in, each moved
  // as it was. Moving each to the app, as updateExportPresets went back,
  // ends it. ensureLayerConstraints' declaration in one audited operation:
  'plaid-convert/src/ui/lib/layerConstraints.js': [
    'a server, through a client passed in | await client.batched((b) => toDeclare.forEach((p) => declare(b, p.entry, p.target)));',
    'a server, through a client passed in | await client.withOperation(',
    'a server, through a client passed in | const answers = await client.batched((b) =>',
  ],
  // recordProjectLanguages, the project's languages written after an import:
  'plaid-convert/src/igt/import/projectLanguages.js': [
    "a server, through a client passed in | await client.projects.setConfig(project.id, IGT_NAMESPACE, 'languages', next);",
  ],
  // Reads from a server through a client passed in, and logs what failed.
  // priorImports reads every document of a project for its import stamps:
  'plaid-convert/src/igt/import/stamps.js': [
    'a server, through a client passed in | const docs = await Promise.all(listed.map((d) => client.documents.get(d.id)));',
    'a server, through a client passed in | const listed = await client.projects.listDocuments(projectId);',
    "the console | .catch((err) => console.error('Could not read what is already imported:', err));",
  ],
  // mediaUploadFailure reads the server's upload limit for its wording:
  'plaid-convert/src/igt/import/mediaUpload.js': [
    'a server, through a client passed in | max = (await client.server.limits())?.mediaFileBytes ?? null;',
  ],
  // valueRefusals asks the server which values a rule would refuse, and
  // reachableCount logs a count it could not read:
  'plaid-convert/src/igt/domain/igtLayerRules.js': [
    'a server, through a client passed in | client.spanLayers',
    "the console | console.warn('Could not count the doubled annotations:', err);",
  ],
  // Logs a recording the browser could not convert, beside the message it
  // returns. Returning the error alone ends it.
  'plaid-convert/src/igt/domain/media/readyRecording.js': [
    "the console | console.error('Converting a recording failed:', error);",
  ],
  // isRtlBox asks the page's layout which way a field runs, false where
  // there is none. Its callers are the screens: moving it there ends it.
  'plaid-convert/src/ui/lib/bidi.js': [
    "the page | return globalThis.getComputedStyle?.(el)?.direction === 'rtl';",
  ],
  'plaid-convert/src/ui/lib/plural.js': [
    "the person's language | `${n.toLocaleString()} ${many === undefined ? plural(n, one) : n === 1 ? one : many}`;",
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
      if (!next.startsWith(`${CONVERT}/`)) {
        note(file, `outside the package | ${spec}`);
        continue;
      }
      queue.push(next);
    }
  }
  for (const list of Object.values(found)) list.sort();
  return { found, seen };
}

it('the package reaches no client, screen, network, page, console, clock, timer or chance but what KNOWN lists', () => {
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
  expect(PACKAGES.has(packageOf('uuid'))).toBe(false);
});
