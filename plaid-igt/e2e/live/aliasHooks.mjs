// The resolve hook behind aliases.mjs. Kept in its own file because node loads
// hooks on a separate thread and will not take them from the module that
// registers them.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = new URL('../../../', import.meta.url);
const PREFIXES = [
  ['@ui/', 'plaid-ui/src/'],
  ['@/', 'plaid-igt/src/'],
];

// The packages with no node_modules of their own for what they run: the
// shared UI package, and the converter, which runs this app's code.
const SHARED = [new URL('plaid-ui/src/', REPO).href, new URL('plaid-convert/', REPO).href];
const APP_ENTRY = new URL('plaid-igt/src/main.jsx', REPO).href;
// Not a path, a URL or a node builtin.
const BARE = /^(?![./]|node:|file:|data:)/;

// Vite resolves an extensionless import and an index file; node does neither.
// App code is written against Vite, so both turn up behind these aliases.
const withExtension = (url) => {
  const path = fileURLToPath(url);
  if (existsSync(path) && !path.endsWith('/')) return url;
  for (const candidate of [`${path}.js`, `${path}.jsx`, `${path}/index.js`]) {
    if (existsSync(candidate)) return new URL(`file://${candidate}`).href;
  }
  return url;
};

// Vite's `?raw` import, a file's text as its default export
// (domain/builtinSourceTexts.js stamps the built-in rules' source with it).
const RAW = '?raw';

export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith(RAW)) {
    const { url } = await resolve(specifier.slice(0, -RAW.length), context, nextResolve);
    return { url: url + RAW, format: 'module', shortCircuit: true };
  }
  for (const [alias, dir] of PREFIXES) {
    if (specifier.startsWith(alias)) {
      const target = new URL(dir + specifier.slice(alias.length), REPO).href;
      return nextResolve(withExtension(target), context);
    }
  }
  // A package the shared code imports by name (i18next under lib/i18n.js) is
  // installed in the app, not beside the shared code, as plaid-ui/vite.js
  // arranges for a build. So it is looked up as though the app had asked.
  if (
    BARE.test(specifier) &&
    SHARED.some((dir) => context.parentURL?.startsWith(dir)) &&
    !context.parentURL.includes('/node_modules/')
  ) {
    return nextResolve(specifier, { ...context, parentURL: APP_ENTRY });
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (!url.endsWith(RAW)) return nextLoad(url, context);
  const text = readFileSync(fileURLToPath(url.slice(0, -RAW.length)), 'utf8');
  return {
    format: 'module',
    source: `export default ${JSON.stringify(text)};`,
    shortCircuit: true,
  };
}
