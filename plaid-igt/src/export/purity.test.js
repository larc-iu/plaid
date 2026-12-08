// The export code and the view are pure: nothing they import, at any depth,
// reaches a client, React, a screen or a hook, or touches the network, the
// page, storage, the clock, a timer or chance. The import graph is walked from
// every module of src/view and src/export (but runExport.js, the app's shell
// over a client, and the tests), and each module reached is read for those
// uses. What is found must be exactly KNOWN: a new use fails, and so does a
// known one that is gone, so the list only ever shrinks. Each known one says
// why it is there and what would take it out. In the style of the
// converter's closure guard (plaid-convert/src/closure.test.js), which builds
// the bundle instead.

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(SRC, '../..');
const ALIASES = {
  '@/': join(REPO, 'plaid-igt/src/'),
  '@ui/': join(REPO, 'plaid-ui/src/'),
};

const ROOTS = ['view', 'export']
  .flatMap((d) => readdirSync(join(SRC, d)).map((f) => join(SRC, d, f)))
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
// Uses of the world, read in a module's code with its comments left out.
const FORBIDDEN_USES = [
  [/\bfetch\s*\(/, 'fetch'],
  [/\bXMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bdocument\.(createElement|querySelector|body|getElement)/, 'the page'],
  [/\bwindow\./, 'the window'],
  [/\b(localStorage|sessionStorage)\b/, 'storage'],
  [/\bnavigator\./, 'the browser'],
  [/\bDate\.now\s*\(/, 'the clock'],
  [/\bnew Date\(\s*\)/, 'the clock'],
  [/\bperformance\.now\s*\(/, 'the clock'],
  [/\bMath\.random\s*\(/, 'chance'],
  [/\b(randomUUID|getRandomValues)\b/, 'chance'],
  [/\buuidv[47]\s*\(/, 'a new id'],
  [/\b(setTimeout|setInterval)\s*\(/, 'a timer'],
  [
    /\.localeCompare\(|\bIntl\.Collator\(\s*(\)|undefined|[a-z])|\.toLocale\w*\(\s*(\)|undefined)/,
    "the person's language",
  ],
];

// What the walk finds today, `file: [what]`, each with why it is there.
const KNOWN = {
  // Every module that imports the client package for its pure helpers
  // (provState, provOrigin, cpSlice, ROLES, findByRole, createdIds) reaches
  // the client with them, since the package's index exports both. The
  // package's decision 2 moves those helpers into plaid-convert, which ends
  // these.
  'plaid-igt/src/domain/affixMarkers.js': ['the client package'],
  'plaid-igt/src/domain/derive.js': ['the client package'],
  'plaid-igt/src/domain/mwe.js': ['the client package'],
  'plaid-igt/src/domain/otherLayers.js': ['the client package'],
  'plaid-igt/src/export/flextext.js': ['the client package'],
  'plaid-igt/src/export/nativeJson.js': ['the client package'],
  'plaid-igt/src/import/lexicon.js': ['the client package'],
  'plaid-igt/src/view/contextRows.js': ['the client package'],
  // The import record's start time (importRecord), a writer's, beside the
  // config readers every exporter uses. Moving the record to the import
  // code ends it.
  'plaid-igt/src/domain/igtConfig.js': ['the client package', 'the clock'],
  // withMintedIds, an importer's, beside the chunking a morph type's
  // reading reaches through keptMorphType.js. Never called by an export.
  'plaid-igt/src/domain/bulk.js': ['a new id', 'the client package'],
  // newPreset's id, a new one unless the caller passes it (the converter
  // does), beside the format table every export reads.
  'plaid-igt/src/export/presets.js': ['a new id', 'the client package'],
  // The signed-in user's id for an error's wording and the language a
  // person chose: messages, which the package's decision 3 makes data
  // rendered outside. Until then the export's warnings are rendered here.
  'plaid-ui/src/lib/errors.js': ['storage'],
  'plaid-ui/src/lib/i18n.js': ['storage'],
  // i18n.js re-exports tx from here, React's half of the language layer.
  // A bundler leaves it out (the converter's closure guard checks that),
  // but an import of i18n.js names it. Ends with decision 3.
  'plaid-ui/src/lib/i18nMarkup.js': ['React or a toast'],
  // The tagset editor's order of values and its summaries, in the person's
  // language, beside the tagset readers the LaTeX book uses. No export
  // calls them. Moving them to the editor's code ends it.
  'plaid-igt/src/domain/tagsets.js': ["the person's language"],
  // countOf writes a number in the machine's own way, for the English-only
  // screens. The export writes its README's numbers itself (writeExport.js).
  'plaid-ui/src/lib/plural.js': ["the person's language"],
};

const stripComments = (code) =>
  code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

const specifiers = (code) => {
  const out = [];
  const re =
    /(?:^|\n)\s*(?:import|export)\s[^;]*?\sfrom\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const m of code.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
};

const resolveFrom = (file, spec) => {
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
  const note = (file, what) => {
    const key = relative(REPO, file);
    found[key] ??= [];
    if (!found[key].includes(what)) found[key].push(what);
  };
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.(js|mjs|jsx)$/.test(file)) continue;
    const code = stripComments(readFileSync(file, 'utf8'));
    for (const [re, what] of FORBIDDEN_USES) if (re.test(code)) note(file, what);
    for (const spec of specifiers(code)) {
      const forbidden = FORBIDDEN_IMPORTS.find(([re]) => re.test(spec));
      if (forbidden) {
        note(file, forbidden[1]);
        continue;
      }
      const next = resolveFrom(file, spec);
      if (!next) continue;
      const bad = FORBIDDEN_IMPORTS.find(([re]) => re.test(next));
      if (bad) {
        note(file, bad[1]);
        continue;
      }
      queue.push(next);
    }
  }
  for (const list of Object.values(found)) list.sort();
  return { found, seen };
}

it('the export code and the view reach no client, screen, network, page, clock, timer or chance', () => {
  const { found, seen } = walk();
  expect(seen.size).toBeGreaterThan(ROOTS.length);
  expect(found).toEqual(
    Object.fromEntries(Object.entries(KNOWN).map(([k, v]) => [k, [...v].sort()])),
  );
});

it('reads each kind of use it guards against', () => {
  for (const [re, what] of FORBIDDEN_USES) {
    const sample = {
      fetch: 'fetch(url)',
      XMLHttpRequest: 'new XMLHttpRequest()',
      'the page': 'document.createElement("a")',
      'the window': 'window.open()',
      storage: 'localStorage.getItem(k)',
      'the browser': 'navigator.language',
      'the clock': ['Date.now()', 'new Date()', 'performance.now()'],
      chance: ['Math.random()', 'crypto.randomUUID()'],
      'a new id': 'uuidv7()',
      'a timer': 'setTimeout(f, 1)',
      "the person's language": [
        'a.localeCompare(b)',
        'new Intl.Collator(undefined)',
        'n.toLocaleString()',
      ],
    }[what];
    expect(
      [sample].flat().some((s) => re.test(s)),
      what,
    ).toBe(true);
  }
  expect(stripComments('// fetch(x)\nconst a = 1; /* Date.now() */')).not.toMatch(/fetch|Date/);
});
