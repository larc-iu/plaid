# plaid-convert

Converts language-data files between the formats Plaid IGT imports and exports,
with no server. It runs Plaid IGT's own importers, project setup, import finish
and exporters, unchanged, against an in-memory stand-in for plaid-core.

Not published. It compiles plaid-igt's, plaid-ui's and plaid-client-js's
source, as the apps do.

## Use

```js
import { convert } from './src/index.js';

const { files, warnings, notes } = await convert(
  [{ name: 'story.eaf', bytes }, { name: 'story.wav', bytes: wavBytes }],
  { from: 'eaf', to: 'flextext' },
);
```

`files` are `{name, bytes}`, one file (a zip where the format makes one).
`warnings` are what the app shows after the import and the export, `notes`
what the conversion decided that the app's review screen would have asked.
`listFormats()` names every format.

Every choice an import screen asks a person is left at the screen's own
suggestion. ELAN tier names that differ only in spelling are kept apart. A
format of times (TextGrid, SRT, VTT) is refused when nothing read from the
files is timed. Several recordings of one ELAN document are not mixed (that
needs a browser), and the warnings say so. A lexicon table (Bulk Add) is not
an input yet: its planning and writes still live in the app's dialog.

From the command line, in plain Node (no browser, no loader hooks):

```
cd plaid-convert && npm run build        # once, with plaid-igt installed
node bin/plaid-convert.mjs eaf flextext story.eaf story.wav --out out/   # --force replaces
```

## The stand-in for core

`src/core/memCore.js` answers the requests the importers, setup and exporters
make, through plaid-client-js's `fakeClient` transport. It answers in core's
shapes and orders, and enforces what core enforces where an import or export
depends on it. It throws on a route, a body key or a query parameter it does
not model, and lists each in `gaps`: a conversion that met one fails.

`e2e/parity.mjs` keeps it in step with core: it imports every format's
made-up fixture, and the fidelity kitchen sink's archives, into a private core
and into the stand-in, and compares the snapshots, the warnings and every
export. It deletes what it made on core, so it can run again against a core
kept up (`PLAID_FIDELITY_CORE_URL`). `test/scenarios.js` holds what core enforces, checked against the
stand-in in the unit tests and against a private core in the parity run.

```
bb convert-parity      # from the repo root, about a minute
```

## Tests and lint

The tests run under plaid-igt's vitest (`npm test` there), as plaid-ui's do,
since they need plaid-igt's dependencies. Lint and Prettier are this package's
own: `npm ci && npm run lint`.
