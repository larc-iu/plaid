import { lazy } from 'react';

// A lazily loaded part whose module did not arrive. The file is gone (a page
// left open over a deploy asks for the old build's chunk, which the server no
// longer has) or the network is down. `Suspended` shows it as a line with
// Reload in the part's place. The browser gives no reliable way to tell those
// two apart, so this is any rejected dynamic import. An error thrown while the
// part RENDERS is not one of these and is left alone.
export class ModuleLoadError extends Error {
  constructor(cause) {
    super(String(cause?.message ?? cause), { cause });
    this.name = 'ModuleLoadError';
  }
}

// React.lazy for a module's NAMED export, so a screen that is rarely visited
// (an import wizard, the admin area, the export tab) is downloaded when it is
// first opened rather than with the first page. `loader` is the dynamic
// import, `name` the export. Only the import's own rejection becomes a
// ModuleLoadError: it is the second argument of the same `then`.
export const lazyNamed = (loader, name) =>
  lazy(() =>
    loader().then(
      (m) => ({ default: m[name] }),
      (e) => {
        throw new ModuleLoadError(e);
      },
    ),
  );
