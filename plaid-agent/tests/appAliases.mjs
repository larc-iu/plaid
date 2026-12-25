// What an app's own modules import through, for a script here (or in
// plaid-client-py/tests) that runs them in plain node: the `@ui/` alias, mapped
// to plaid-ui's source as vite maps it, and the client package, mapped to
// plaid-client-js's own source, so neither needs a node_modules.
//
// Import it first and statically, and load the app's modules with
// `await import` after: a module's static imports are resolved before any of
// its code runs.
import { registerHooks } from 'node:module';

const ROOT = new URL('../../', import.meta.url);

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@larc-iu/plaid-client') {
      return next(new URL('plaid-client-js/src/index.js', ROOT).href, context);
    }
    if (specifier.startsWith('@ui/')) {
      const name = specifier.slice('@ui/'.length);
      const file = /\.\w+$/.test(name) ? name : `${name}.js`;
      return next(new URL(`plaid-ui/src/${file}`, ROOT).href, context);
    }
    return next(specifier, context);
  },
});
