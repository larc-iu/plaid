// The Node build of the converter that bin/plaid-convert.mjs runs: one ES
// module with everything in it, Plaid IGT's code, plaid-ui's and the client's
// included, so plain node runs it with no loader hooks and no install. Built
// for Node, so fflate is its Node build, whose zip uses worker_threads where
// the browser build would start Web Workers from blob: URLs.
//
//   npm run build   (vite from plaid-igt's node_modules, see package.json)
import { fileURLToPath } from 'node:url';
import { plaidUiDeps } from '../plaid-ui/vite.js';
import { plaidConvertDeps } from './vite.js';

const r = (p) => fileURLToPath(new URL(p, import.meta.url));
const IGT = r('../plaid-igt/');

export default {
  root: r('.'),
  logLevel: 'warn',
  plugins: [plaidUiDeps(IGT), plaidConvertDeps(IGT)],
  resolve: {
    alias: {
      '@ui': r('../plaid-ui/src'),
      '@/': `${r('../plaid-igt/src')}/`,
      '@larc-iu/plaid-client': r('../plaid-client-js/src/index.js'),
    },
  },
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: r('src/index.js'),
    outDir: r('dist'),
    emptyOutDir: true,
    minify: false,
    sourcemap: false,
    target: 'node20',
    rollupOptions: {
      output: { entryFileNames: 'plaid-convert.mjs', format: 'es', codeSplitting: false },
    },
  },
};
