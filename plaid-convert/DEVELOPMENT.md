# plaid-convert in the repository

How the converter is laid out, built, tested and released inside the Plaid
repository. `README.md` is the package's page on npm and says how to use it.
This file is not in the published package.

## Layout

The package holds the pure code the apps share with it: Plaid IGT's
readers, planners and writers in `src/igt/`, plaid-ui's helpers in
`src/ui/` and the client's in `src/client/`, which the apps import through
re-exports at their old paths. Their messages are data made by
`src/messages.js`, which the apps translate where they show them.

The main entry (`tool/index.js`, with the worker's `tool/worker.js` and
`tool/inWorker.js`) and everything it reaches stay inside this folder and
import only fflate, saxes, xmlchars and intl-messageformat
(`src/boundary.test.js`). They reach no server, page or clock but what
`src/purity.test.js` lists.

`src/planReads.js` reads a plan as the project a server would make of it, in
the server's shapes and orders, and refuses what the server refuses where an
import depends on it. `src/served/` holds what it ports from the server: the
limits, the name folding, the orders, composition and the rule checks. The
rules an import puts in force after its last request are decided by the
app's own functions (`src/planRules.js`).

A plan that asks for something the reader does not model throws a
`PlanGap`: the conversion fails, never guesses. So does a rule the app would
put in force by repairing the data (a FLEx backup or a CLDF dataset whose
field holds two values on one word): the converter gives no output rather
than a changed one.

## The server entry

`tool/server.js` exports from a Plaid server and imports into one through a
client from `plaid-client-js`, running Plaid IGT's own export and import
code. It is for the repository's scripts and tests (`e2e/parity.mjs`,
`e2e/identity.mjs`, `e2e/exportIdentity.mjs`), which import the file
itself. It is not built and not in the published package, and the boundary
test exempts it by name.

```js
import { exportProject, importFiles } from './tool/server.js';

const { projectId, warnings } = await importFiles(client, { from: 'srt', files, choices });
const { files: zip } = await exportProject(client, projectId, 'elan', { now });
```

`importFiles(client, {from, files, choices})` imports into a new project as
Plaid IGT's import screen would and answers `{projectId, warnings, notes,
notRead}`. `exportProject(client, projectId, to, {options, now})` answers
`{files, warnings}`. Importing the file sets up plaid-ui's language layer
in English and adds the client's two page listeners.

## Building and packing

The build runs Vite from plaid-igt's `node_modules` and resolves fflate,
saxes, xmlchars and intl-messageformat from there too, so it works only
inside the repository with plaid-igt installed:

```
cd plaid-convert && npm run build    # dist/node and dist/browser
bb convert-pack [version]            # from the root: the tarball in dist-artifacts/, checked
```

`bb convert-pack` stamps the version when one is given, packs, puts
`package.json` back, and runs `test/outside.mjs`: the tarball installed
offline in an empty folder outside the repository, every made-up input
converted to every output it can take with a fixed id source and time, and
the command line run. The check also reads the tarball's file list and
manifest (no server bundle, no tests, no `/home/` path, every `exports`
target present, the command line executable). `bb build` runs the same
step last, unless given `--skip-convert` or `--skip-clients`.

`npm publish` in this folder is refused while the version is the
placeholder `0.0.0` (`prepublishOnly`). The release publishes the tarball
it checked, never the folder.

## Releases

A release tag publishes the converter at the client's version and on the
client's dist-tag (`.github/workflows/release.yml`). The `convert` job runs
beside the jar's build: `bb convert-pack <version>` on Node 24, then the
same tarball checked on Node 22 and 20 against the bytes Node 24 gave, and
then on Windows and macOS with Node 24 (`convert-platforms`). The
`publish-convert` job runs after the client's publish and those checks, and
publishes that tarball by npm trusted publishing, skipping a version npm
already has.

Nothing else in the release waits on these jobs. When one fails, the
jar, the clients and the GitHub Release are published as usual and the
converter is missing at that version. A flake is re-run with `gh run rerun
<run id> --failed`. A real bug leaves that version without a converter, and
the next release publishes it.

CI (`ci.yml`, the `convert-package` and `convert-platforms` jobs) runs the
same pack and checks on every push: Node 24, 22 and 20 on Linux, and Node 24
on Windows and macOS with the Linux job's tarball, inputs and digest. The
other platforms run only `check`, so they need Node and nothing else.

## Tests

The tests run under plaid-igt's vitest (`npm test` there), as plaid-ui's
do. Lint and Prettier are this package's own (`npm ci && npm run lint`).
Four runs are nightly, from the repository root:

```
bb convert-parity    # the plan reader against a private plaid-core, about a minute
bb convert-losses    # the loss report against what conversions really lose
bb convert-browser   # the browser build in Chromium against the Node build
bb convert-page      # the docs site's converter page in Chromium against the Node build
```

`page/` holds the converter's page on the docs site, hand-written HTML,
which `bb docs` copies to `_site/convert.html` with its stylesheet, script
and plaid-ui's Source Sans 3 in `_site/convert/` and the browser build in
`_site/convert/lib/`.
For ELAN, TextGrid and subtitles the page mounts Plaid IGT's own import
screen (`ElanScreen.jsx`), which `bb docs` builds from
`plaid-igt/src/convertPage/` with plaid-igt's toolchain
(`plaid-igt/vite.convert-page.config.js`) into `_site/convert/screen/`.
That build is the page's, not the package's: the package's library and
command line import none of it, and it adds no dependency to the package.
The screen gives the page its settings as the choices `roles` and
`fieldNames`, and the page converts with them as the command line does.
`e2e/page.mjs` runs that page with the network cut after it loads,
compares each download with the Node build's bytes (an upload of two
patterns of tiers set on the screen among them), and checks that the
page reaches no other host, sends nothing and keeps nothing.

`e2e/losses.mjs` converts every fixture and the kitchen sink's archives to
every format the converter reads back, reads each output back, and checks
that what the catalog no longer counts is what the report said would go
(`test/losses.js`, which `npm test` runs on the fixtures). It fails on a
disagreement `test/losses.js` does not list with its reason.

`e2e/parity.mjs` plans every format's made-up fixture, and the fidelity
kitchen sink's archives, sends each plan to a private core as the app sends
it and reads the project back, reads the same plan with no server, and
compares the snapshots, the warnings and every export.
`test/planScenarios.js` holds what core does with an import where the
reader depends on it, checked against both.

`e2e/browser.mjs` serves the browser build from a
subfolder with the README's policy, converts and describes the fixtures in
Chromium through a file input, with choices changed, and compares each
answer and download with the Node build's. It also runs the README's
browser example as written.
