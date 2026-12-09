// The export code and the view are pure: nothing they import, at any depth,
// reaches a client, React, a screen or a hook, or touches the network, the
// page, storage, the clock, a timer or chance. The import graph is walked from
// every module of src/view and src/export (but runExport.js, the app's shell
// over a client, and the tests), and from the converter's reading of a plan
// (plaid-convert's planReads.js, planRules.js and served/), and each module
// reached is read for those uses. What is found must be exactly KNOWN: a new use fails, and so does a
// known one that is gone, so the list only ever shrinks. Each known one says
// why it is there and what would take it out. In the style of the
// converter's closure guard (plaid-convert/src/closure.test.js), which builds
// the bundle instead.

import { readFileSync, readdirSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(SRC, '../..');
const ALIASES = {
  '@/': join(REPO, 'plaid-igt/src/'),
  '@ui/': join(REPO, 'plaid-ui/src/'),
};

const CONVERT = join(REPO, 'plaid-convert/src');
const ROOTS = [
  ...['view', 'export'].flatMap((d) => readdirSync(join(SRC, d)).map((f) => join(SRC, d, f))),
  ...['planReads.js', 'planRules.js', 'planGap.js'].map((f) => join(CONVERT, f)),
  ...readdirSync(join(CONVERT, 'served')).map((f) => join(CONVERT, 'served', f)),
]
  .filter((f) => /\.js$/.test(f) && !/\.test\.js$/.test(f))
  .filter((f) => !/\/(runExport|testFixtures)\.js$/.test(f));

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
const CLIENT = 'the client package | @larc-iu/plaid-client';
const KNOWN = {
  // Every module that imports the client package for its pure helpers
  // (provState, provOrigin, cpSlice, ROLES, findByRole, createdIds) reaches
  // the client with them, since the package's index exports both. The
  // package's decision 2 moves those helpers into plaid-convert, which ends
  // these.
  'plaid-igt/src/domain/affixMarkers.js': [CLIENT],
  'plaid-igt/src/domain/derive.js': [CLIENT],
  'plaid-igt/src/domain/mwe.js': [CLIENT],
  'plaid-igt/src/domain/otherLayers.js': [CLIENT],
  'plaid-igt/src/export/flextext.js': [CLIENT],
  'plaid-igt/src/export/nativeJson.js': [CLIENT],
  'plaid-igt/src/view/contextRows.js': [CLIENT],
  // The import record's start time (importRecord), a writer's, beside the
  // config readers every exporter uses. Moving the record to the import
  // code ends it.
  'plaid-igt/src/domain/igtConfig.js': [CLIENT, 'the clock | startedAt: new Date().toISOString(),'],
  // newPreset's id, a new one unless the caller passes it (the converter
  // does), beside the format table every export reads.
  'plaid-igt/src/export/presets.js': [CLIENT, 'a new id | id = uuidv4(),'],
  // The converter's reading of a plan decides with the app's own functions,
  // each pure, beside others in its module that are not (CLIENT as above).
  // The rule decisions (igtConstraints.js) sit beside queueNewField, which
  // mints a field layer's id, and pull in bulk.js's withMintedIds. doublesIn
  // sits beside findDoubles, which sorts its rows for the screen in the
  // person's language. The ingest split (splitForIngest in ingest.js) sits
  // beside the sender's upload in project.js, whose import writers mint ids.
  // Moving each pure function to a module of its own ends these.
  'plaid-igt/src/domain/igtConstraints.js': [
    CLIENT,
    'a new id | const layer = newFieldLayer(field, projectConfig, uuidv7());',
  ],
  'plaid-igt/src/domain/bulk.js': [
    CLIENT,
    'a new id | export const withMintedIds = (specs) => specs.map((s) => (s.id ? s : { ...s, id: uuidv7() }));',
  ],
  'plaid-igt/src/domain/doubles.js': [
    CLIENT,
    "the person's language | a.docName.localeCompare(b.docName) ||",
  ],
  'plaid-igt/src/import/project.js': [
    CLIENT,
    'a new id | const id = uuidv7();',
    'a new id | { id: uuidv7(), ...(tokenEdges?.length ? { tokenEdges } : {}) },',
  ],
  // The warning a rule left out of force gives (notInForceText) lives beside
  // the settings screen that shows it, and the sender's own warning
  // (rulesNotSetNote) beside the sender, which runs the setup screen's
  // executor for the engines that do not plan. Moving the two warnings to
  // domain code ends these.
  'plaid-convert/src/planRules.js': [
    'a screen or a hook | ../../plaid-igt/src/components/projects/settings/refusedValues.js',
  ],
  'plaid-igt/src/import/runProjectImport.js': [
    'a screen or a hook | ../components/projects/settings/refusedValues.js',
    'a screen or a hook | ../components/projects/setup/executeSetup.js',
  ],
  'plaid-igt/src/domain/importFinish.js': [
    'a screen or a hook | ../components/projects/settings/refusedValues.js',
  ],
  // The app's recording readiness asks a browser's player and paints
  // before a conversion. The converter's reading of a plan never calls it
  // (it decides with readyRecording.js, every type playable): the module is
  // reached only through the sender's upload in import/project.js, beside
  // the ingest split the reader uses. Moving splitForIngest out of ingest.js
  // ends it.
  'plaid-igt/src/domain/media/playableRecording.js': [
    'a timer | const timer = setTimeout(() => resolve(true), timeoutMs);',
    'a timer | const timer = setTimeout(resolve, 100);',
    'a timer | setTimeout(() => {',
    "the page | const el = document.createElement(type.startsWith('video/') ? 'video' : 'audio');",
  ],
  // The tagset editor's order of values and its summaries, in the person's
  // language, beside the tagset readers the LaTeX book uses. No export calls
  // them. Moving them to the editor's code ends these.
  'plaid-igt/src/domain/tagsets.js': [
    "the person's language | .sort((a, b) => b.count - a.count || a.part.localeCompare(b.part));",
    "the person's language | const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });",
    "the person's language | return [...byValue.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));",
  ],
  // The language layer: the signed-in user's id for an error's wording, the
  // language a person chose, i18next, the list format of a running list, and
  // tx, React's half, which i18n.js re-exports (a bundler leaves it out, as
  // the converter's closure guard checks). All of it ends with the package's
  // decision 3, messages as data rendered outside.
  'plaid-ui/src/lib/errors.js': [
    "storage | return globalThis.localStorage?.getItem('userId') || null;",
  ],
  'plaid-ui/src/lib/i18n.js': [
    'a package | i18next',
    'a package | i18next-icu',
    'storage | globalThis.localStorage?.setItem(STORE_KEY, code);',
    'storage | return globalThis.localStorage?.getItem(STORE_KEY) ?? null;',
    "the person's language | return new Intl.ListFormat(lng, { type: 'conjunction' }).format(names.map(String));",
  ],
  'plaid-ui/src/lib/i18nMarkup.js': ['React or a toast | react', 'a package | i18next'],
  // countOf writes a number in the machine's own way, for the English-only
  // screens. The export writes its README's numbers itself (writeExport.js).
  'plaid-ui/src/lib/plural.js': [
    "the person's language | `${n.toLocaleString()} ${many === undefined ? plural(n, one) : n === 1 ? one : many}`;",
  ],
  // The plain text export pads columns by grapheme, which Intl.Segmenter
  // counts. Its rules are not the person's language but they are ICU's, of
  // the version the browser or Node carries. A grapheme splitter of its own
  // would end it.
  'plaid-ui/src/lib/displayWidth.js': [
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
      queue.push(next);
    }
  }
  for (const list of Object.values(found)) list.sort();
  return { found, seen };
}

it('the export code, the view and the reading of a plan reach no client, screen, network, page, clock, timer or chance', () => {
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
