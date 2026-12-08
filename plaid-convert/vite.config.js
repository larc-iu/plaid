// The converter's two builds, each self-contained, with Plaid IGT's code,
// plaid-ui's and the client's inside, so they run with no install and no
// access to this repository:
//
//   vite build                 dist/node/plaid-convert.mjs, for plain Node and
//                              bin/plaid-convert.mjs, with the French catalogs
//                              beside it (plaid-convert-fr-*.mjs)
//   vite build --mode browser  dist/browser/, ES modules a static page loads:
//     plaid-convert.js            the library, convert() on the page's thread
//     plaid-convert-worker.js     the Web Worker convertInWorker() starts
//     plaid-convert-in-worker.js  convertInWorker(), importing nothing
//     plaid-convert-*.js          what those share, and the French catalogs,
//                                 loaded only when French is chosen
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
// copy of them all.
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
      const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f));
      const text = file
        ? readFileSync(join(dir, file), 'utf8').trim()
        : `${license}, no licence file`;
      return `${name} ${version} (${license})\n\n${text}`;
    });
    this.emitFile({
      type: 'asset',
      fileName: 'LICENSES.txt',
      source: [own, ...theirs].join(rule) + '\n',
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

const shared = {
  root: r('.'),
  logLevel: 'warn',
  plugins: [plaidUiDeps(IGT), plaidConvertDeps(IGT), licenses()],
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
    ssr: r('src/index.js'),
    outDir: r('dist/node'),
    emptyOutDir: true,
    minify: false,
    sourcemap: false,
    target: 'node20',
    rollupOptions: {
      treeshake,
      // One file, but for the French catalogs, which load only when chosen.
      output: {
        entryFileNames: 'plaid-convert.mjs',
        chunkFileNames: 'plaid-convert-[name]-[hash].mjs',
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
        'plaid-convert': r('src/index.js'),
        'plaid-convert-worker': r('src/worker.js'),
        'plaid-convert-in-worker': r('src/inWorker.js'),
      },
      formats: ['es'],
    },
    rollupOptions: {
      treeshake,
      output: { chunkFileNames: 'plaid-convert-[name]-[hash].js' },
    },
  },
};

export default ({ mode }) => (mode === 'browser' ? browser : node);
