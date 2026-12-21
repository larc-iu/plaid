// The ELAN screen of the converter's page (plaid-convert/page/), built from
// this app's own components with this app's toolchain: one ES module,
// convert-screen.js, exporting mountScreen (src/convertPage/screen.jsx), its
// stylesheet, convert-screen.css, and LICENSES.txt for what it bundles. `bb convert-page` and `bb docs` build
// it into _site/convert/screen/:
//
//   node node_modules/vite/bin/vite.js build -c vite.convert-page.config.js --outDir <dir>
//
// The page is a static file under a Content Security Policy that allows no
// inline script or style and no fetch once loaded, and it keeps its own look
// around the screen. So the stylesheet is the app's Tailwind, with every
// rule that names no class (the reset, the theme's :root and body) in an
// @scope of the screen and the popovers it opens, and with no @font-face:
// the page loads its own two faces of Source Sans 3 with itself.
import { fileURLToPath } from 'node:url';
import autoprefixer from 'autoprefixer';
import tailwindcss from 'tailwindcss';
import animate from 'tailwindcss-animate';
import appConfig from './vite.config.js';
import tailwindConfig from './tailwind.config.js';
import { PLAID_UI_CONTENT } from '../plaid-ui/tailwind.preset.js';
import { licenses } from '../plaid-convert/vite.js';

const r = (p) => fileURLToPath(new URL(p, import.meta.url));

// Where the screen's rules hold: the screen and the popovers Radix puts at
// the end of the body, but not the page's own controls the screen's card
// holds (`.page-slot`, see src/convertPage/PageScreen.jsx), which keep the
// page's look.
const SCOPE = '(.plaid-screen, [data-radix-popper-content-wrapper]) to (.page-slot)';

// The rule's selectors that name no class, the root's as :scope.
const classless = (rule) =>
  rule.selectors
    .filter((s) => !s.includes('.'))
    .map((s) => (/^(html|:root|:host|body)$/.test(s.trim()) ? ':scope' : s));

/**
 * Every rule that names no class moved into an @scope of the screen, with
 * those next to each other in one, and @font-face dropped.
 */
const scopeToScreen = () => ({
  postcssPlugin: 'plaid-convert-page-scope',
  OnceExit(root, { AtRule }) {
    root.walkAtRules('font-face', (rule) => rule.remove());
    const moved = [];
    root.walkRules((rule) => {
      if (rule.parent?.type === 'atrule' && /keyframes$|^scope$/.test(rule.parent.name)) return;
      const bare = classless(rule);
      if (!bare.length) return;
      const kept = rule.selectors.filter((s) => s.includes('.'));
      const inScope = rule.clone({ selectors: bare });
      if (kept.length) {
        rule.selectors = kept;
        rule.after(inScope);
      } else rule.replaceWith(inScope);
      moved.push(inScope);
    });
    for (const rule of moved) {
      const prev = rule.prev();
      if (prev?.type === 'atrule' && prev.name === 'scope' && prev.params === SCOPE) {
        prev.append(rule.remove());
      } else {
        const scope = new AtRule({ name: 'scope', params: SCOPE });
        rule.replaceWith(scope);
        scope.append(rule);
      }
    }
  },
});
scopeToScreen.postcss = true;

export default (env) => {
  const app = appConfig({ command: 'build', mode: 'production', ...env });
  return {
    root: r('.'),
    logLevel: 'warn',
    publicDir: false,
    plugins: [...app.plugins, licenses('Plaid: the ELAN screen of the converter page (plaid-igt)')],
    resolve: app.resolve,
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    css: {
      postcss: {
        plugins: [
          tailwindcss({
            ...tailwindConfig,
            // The screen's sources and plaid-ui's, and no typography: the
            // screen has no prose.
            content: [
              r('src/components/projects/elan/**/*.{js,jsx}'),
              r('src/convertPage/**/*.{js,jsx}'),
              PLAID_UI_CONTENT,
            ],
            plugins: [animate],
          }),
          scopeToScreen(),
          autoprefixer(),
        ],
      },
    },
    build: {
      outDir: r('dist/convert-page'),
      emptyOutDir: true,
      target: 'es2022',
      minify: true,
      sourcemap: false,
      cssCodeSplit: false,
      lib: {
        entry: { 'convert-screen': r('src/convertPage/screen.jsx') },
        formats: ['es'],
        cssFileName: 'convert-screen',
      },
      rollupOptions: {
        output: { chunkFileNames: 'convert-screen-[hash].js', minify: true },
      },
    },
  };
};
