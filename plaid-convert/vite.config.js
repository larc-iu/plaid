// The converter's two builds, each self-contained, so they run with no
// install and no access to this repository:
//
//   vite build                 dist/node/, for plain Node and
//                              bin/plaid-convert.mjs:
//     plaid-convert.mjs           the main entry (tool/index.js), the
//                                 package's own code alone
//     plaid-convert-server.mjs    the server entry (tool/server.js), with
//                                 Plaid IGT's, plaid-ui's and the client's
//                                 code inside
//     plaid-convert-shared-*.mjs  what the two share
//   vite build --mode browser  dist/browser/, ES modules a static page loads:
//     plaid-convert.js            the main entry, convert() on the page's thread
//     plaid-convert-server.js     the server entry
//     plaid-convert-worker.js     the Web Worker convertInWorker() starts
//     plaid-convert-in-worker.js  convertInWorker(), importing nothing
//     plaid-convert-shared-*.js   what those share
//
// `npm run build` makes both (vite from plaid-igt's node_modules).
//
// The two differ on purpose in fflate, the zip library: its Node build's
// async zip uses worker_threads, its browser build starts Web Workers from
// blob: URLs, which a page's Content Security Policy must allow
// (`worker-src blob:`, see README.md). A browser bundle in Node fails with
// "Worker is not defined", and the Node bundle needs node: modules.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { plaidUiDeps } from '../plaid-ui/vite.js';
import { plaidConvertDeps } from './vite.js';

const r = (p) => fileURLToPath(new URL(p, import.meta.url));
const IGT = r('../plaid-igt/');

// LICENSES.txt beside each build: Plaid's own licence, then that of each
// package whose code reaches the build, with its notice, since a bundle is a
// copy of them all. A package that ships no licence file has its notice in
// notices/ (saxes), and so has the Unicode data in core's casefold.txt, which
// the plan reader reads. A package with neither fails the build.
const NOTICES = { saxes: 'notices/saxes.txt' };
const licenses = () => ({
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
    const own = `Plaid: plaid-convert, and the Plaid IGT, plaid-ui and plaid-client code in it\n\n${readFileSync(r('../LICENSE'), 'utf8').trim()}`;
    const theirs = [...dirs].sort().map((dir) => {
      const { name, version, license } = JSON.parse(
        readFileSync(join(dir, 'package.json'), 'utf8'),
      );
      const file = NOTICES[name]
        ? r(NOTICES[name])
        : readdirSync(dir)
            .filter((f) => /^(licen[cs]e|copying)/i.test(f))
            .map((f) => join(dir, f))[0];
      if (!file) this.error(`${name} ships no licence file: add its notice to notices/`);
      return `${name} ${version} (${license})\n\n${readFileSync(file, 'utf8').trim()}`;
    });
    const unicode = `Unicode data (plaid-core/resources/casefold.txt)\n\n${readFileSync(r('notices/unicode.txt'), 'utf8').trim()}`;
    this.emitFile({
      type: 'asset',
      fileName: 'LICENSES.txt',
      source: [own, ...theirs, unicode].join(rule) + '\n',
    });
  },
});

// tx(), the one part of plaid-ui's language layer that needs React, is in
// i18nMarkup.js, which i18n.js re-exports. Nothing the converter runs calls
// it, but a bundler keeps a module that might do something when imported,
// and React's CommonJS with it. The module only defines tx(), so saying so
// leaves both out (closure.test.js checks that React stays out).
const treeshake = {
  moduleSideEffects: [{ test: /\/plaid-ui\/src\/lib\/i18nMarkup\.js$/, sideEffects: false }],
};

// The unminified Node build marks each module with a comment naming its
// path from the build's folder, which differs from one checkout to another
// (a node_modules linked elsewhere). The comments go, so the same code
// builds to the same bytes wherever it is built (test/public.test.js).
const noBuildPaths = () => ({
  name: 'plaid-convert-no-build-paths',
  // Before the chunks are named by their hash, so the names do not differ
  // either.
  renderChunk: (code) => ({ code: code.replace(/^\/\/#(?:end)?region\b.*\n/gm, ''), map: null }),
});

const shared = {
  root: r('.'),
  logLevel: 'warn',
  plugins: [plaidUiDeps(IGT), plaidConvertDeps(IGT), licenses(), noBuildPaths()],
  resolve: {
    alias: {
      '@ui': r('../plaid-ui/src'),
      '@/': `${r('../plaid-igt/src')}/`,
      '@larc-iu/plaid-client': r('../plaid-client-js/src/index.js'),
    },
  },
};

const node = {
  ...shared,
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: true,
    outDir: r('dist/node'),
    emptyOutDir: true,
    minify: false,
    sourcemap: false,
    target: 'node20',
    rollupOptions: {
      treeshake,
      input: {
        'plaid-convert': r('tool/index.js'),
        'plaid-convert-server': r('tool/server.js'),
      },
      output: {
        entryFileNames: '[name].mjs',
        chunkFileNames: 'plaid-convert-shared-[hash].mjs',
        format: 'es',
      },
    },
  },
};

const browser = {
  ...shared,
  // A library build leaves process.env to its consumer, and a page has none.
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: r('dist/browser'),
    emptyOutDir: true,
    target: 'es2022',
    minify: true,
    sourcemap: false,
    lib: {
      entry: {
        'plaid-convert': r('tool/index.js'),
        'plaid-convert-server': r('tool/server.js'),
        'plaid-convert-worker': r('tool/worker.js'),
        'plaid-convert-in-worker': r('tool/inWorker.js'),
      },
      formats: ['es'],
    },
    rollupOptions: {
      treeshake,
      // Whitespace too: Vite's library mode keeps it for ES output.
      output: { chunkFileNames: 'plaid-convert-shared-[hash].js', minify: true },
    },
  },
};

export default ({ mode }) => (mode === 'browser' ? browser : node);
