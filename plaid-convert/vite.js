import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** This package's root, for the app configs that compile and test it. */
export const PLAID_CONVERT_ROOT = fileURLToPath(new URL('.', import.meta.url));

/**
 * Resolve this package's own bare imports (fflate, saxes, xmlchars,
 * intl-messageformat, vitest) from the app that compiles it, as plaid-ui's `plaidUiDeps` does for that package: the code
 * the converter runs is plaid-igt's, installed in plaid-igt. The package's
 * own `node_modules` holds its lint and format tools, and intl-messageformat
 * for what reaches messages.js without a bundler: plaid-ui's language layer
 * under an app's `node --test`.
 */
export const plaidConvertDeps = (appRoot) => ({
  name: 'plaid-convert-deps',
  enforce: 'pre',
  async resolveId(id, importer, options) {
    if (!importer?.startsWith(PLAID_CONVERT_ROOT) || importer.includes('/node_modules/'))
      return null;
    if (id[0] === '.' || id[0] === '/' || id[0] === '\0') return null;
    return (
      (await this.resolve(id, path.join(appRoot, 'index.html'), { ...options, skipSelf: true })) ??
      null
    );
  },
});

const own = (p) => fileURLToPath(new URL(p, import.meta.url));

// A package that ships no licence file has its notice in notices/.
const NOTICES = {
  saxes: 'notices/saxes.txt',
  'react-remove-scroll-bar': 'notices/react-remove-scroll-bar.txt',
};

/**
 * LICENSES.txt beside a build: Plaid's own licence under `title`, then that
 * of each package whose code reaches the build, with its notice, since a
 * bundle is a copy of them all, then `more`, each `[title, notice file]`
 * (in this folder). A package with neither a licence file nor a notice in
 * notices/ fails the build. The converter's builds (vite.config.js) and the
 * ELAN screen of its page (plaid-igt/vite.convert-page.config.js) take it.
 */
export const licenses = (title, more = []) => ({
  name: 'plaid-convert-licenses',
  generateBundle(_, bundle) {
    const dirs = new Set();
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== 'chunk') continue;
      for (const [id, m] of Object.entries(chunk.modules)) {
        const pkg = /^\0?(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(id);
        if (pkg && m.renderedLength > 0) dirs.add(pkg[1]);
      }
    }
    const rule = `\n\n${'-'.repeat(72)}\n\n`;
    const plaid = `${title}\n\n${readFileSync(own('../LICENSE'), 'utf8').trim()}`;
    const theirs = [...dirs].sort().map((dir) => {
      const { name, version, license } = JSON.parse(
        readFileSync(path.join(dir, 'package.json'), 'utf8'),
      );
      const file = NOTICES[name]
        ? own(NOTICES[name])
        : readdirSync(dir)
            .filter((f) => /^(licen[cs]e|copying)/i.test(f))
            .map((f) => path.join(dir, f))[0];
      if (!file) this.error(`${name} ships no licence file: add its notice to notices/`);
      return `${name} ${version} (${license})\n\n${readFileSync(file, 'utf8').trim()}`;
    });
    const rest = more.map(([t, f]) => `${t}\n\n${readFileSync(own(f), 'utf8').trim()}`);
    this.emitFile({
      type: 'asset',
      fileName: 'LICENSES.txt',
      source: [plaid, ...theirs, ...rest].join(rule) + '\n',
    });
  },
});
