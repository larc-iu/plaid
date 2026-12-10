// What importing one entry of the converter does, in a Node process of its
// own: the listeners it adds to the global object and to the process, the
// globals it defines, the handles it leaves open, and every module it loads.
// Nothing is called but the import.
//
//   node [--import <aliases>] test/imported.mjs <entry file>   prints JSON
//
// public.test.js runs it on the main entry, the source through plaid-igt's
// alias hook (which resolves the package's bare imports as the app does) and
// the Node build as it is.
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const loaded = [];
registerHooks({
  resolve(specifier, context, next) {
    const resolved = next(specifier, context);
    loaded.push(resolved.url);
    return resolved;
  },
});

// The answer's own way out, opened before anything is counted.
const out = process.stdout;
const added = [];
globalThis.addEventListener = (type) => added.push(type);
const processEvents = () => process.eventNames().reduce((n, e) => n + process.listenerCount(e), 0);
const before = {
  globals: new Set(Reflect.ownKeys(globalThis).map(String)),
  handles: process._getActiveHandles().length,
  processListeners: processEvents(),
};

await import(pathToFileURL(process.argv[2]).href);

out.write(
  JSON.stringify({
    listeners: added,
    globals: Reflect.ownKeys(globalThis)
      .map(String)
      .filter((k) => !before.globals.has(k)),
    handles: process._getActiveHandles().length - before.handles,
    processListeners: processEvents() - before.processListeners,
    loaded: [...new Set(loaded)].filter((u) => u.startsWith('file:')),
  }),
);
