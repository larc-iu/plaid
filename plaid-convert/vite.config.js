// The converter's two builds of its main entry (tool/index.js), each
// self-contained, so they run with no install and no access to this
// repository:
//
//   vite build                 dist/node/, for plain Node and
//                              bin/plaid-convert.mjs:
//     plaid-convert.mjs           the main entry, the package's own code alone
//   vite build --mode browser  dist/browser/, ES modules a static page loads:
//     plaid-convert.js            the main entry, convert() on the page's thread
//     plaid-convert-worker.js     the Web Worker convertInWorker() starts
//     plaid-convert-in-worker.js  convertInWorker(), importing nothing
//     plaid-convert-shared-*.js   what those share
//
// The server entry (tool/server.js) is not built: it is not in the published
// package, and the repository's scripts and tests import its source.
//
// `npm run build` makes both (vite from plaid-igt's node_modules).
//
// The two differ on purpose in fflate, the zip library: its Node build's
// async zip uses worker_threads, its browser build starts Web Workers from
// blob: URLs, which a page's Content Security Policy must allow
// (`worker-src blob:`, see README.md). A browser bundle in Node fails with
// "Worker is not defined", and the Node bundle needs node: modules.
import { fileURLToPath } from 'node:url';
import { licenses, plaidConvertDeps } from './vite.js';

const r = (p) => fileURLToPath(new URL(p, import.meta.url));
const IGT = r('../plaid-igt/');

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
  plugins: [
    plaidConvertDeps(IGT),
    // The plan reader reads core's casefold.txt.
    licenses('Plaid: plaid-convert', [
      ['Unicode data (plaid-core/resources/casefold.txt)', 'notices/unicode.txt'],
    ]),
    noBuildPaths(),
  ],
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
      input: { 'plaid-convert': r('tool/index.js') },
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
        'plaid-convert-worker': r('tool/worker.js'),
        'plaid-convert-in-worker': r('tool/inWorker.js'),
      },
      formats: ['es'],
    },
    rollupOptions: {
      // Whitespace too: Vite's library mode keeps it for ES output.
      output: { chunkFileNames: 'plaid-convert-shared-[hash].js', minify: true },
    },
  },
};

export default ({ mode }) => (mode === 'browser' ? browser : node);
