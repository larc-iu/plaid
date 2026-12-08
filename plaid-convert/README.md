# plaid-convert

Converts language-data files between the formats Plaid IGT reads and writes,
in a browser or in Node, with no server. It runs Plaid IGT's own importers,
project setup and exporters, unchanged, against an in-memory stand-in for the
Plaid server.

The files never leave the machine. Everything is read and written in the
browser tab or the Node process, and the converter sends nothing anywhere.
The package holds all its code: it loads no script, font or data from
elsewhere.

## Formats

| Id               | Format                                                         | Reads | Writes |
| ---------------- | -------------------------------------------------------------- | ----- | ------ |
| `fwbackup`       | FLEx backup (.fwbackup), with recordings beside it             | yes   |        |
| `flextext`       | FLEx interlinear text (.flextext), written with a LIFT lexicon | yes   | yes    |
| `cldf`           | CLDF dataset (.zip)                                            | yes   | yes    |
| `eaf`            | ELAN (.eaf), with recordings beside it                         | yes   |        |
| `elan`           | ELAN (.eaf)                                                    |       | yes    |
| `textgrid`       | Praat TextGrid                                                 | yes   | yes    |
| `srt`            | SubRip subtitles (.srt)                                        | yes   | yes    |
| `vtt`            | WebVTT subtitles (.vtt)                                        | yes   | yes    |
| `native`         | Plaid IGT archive (.zip)                                       | yes   |        |
| `plaid-igt-json` | Plaid IGT archive (.zip)                                       |       | yes    |
| `latex`          | LaTeX book (.zip)                                              |       | yes    |
| `plaintext`      | Plain text                                                     |       | yes    |

`listFormats()` gives the same list. Every choice an import screen of Plaid
IGT asks a person is left at the screen's own suggestion. ELAN tier names that
differ only in spelling are kept apart. TextGrid, SRT and VTT are refused as
outputs when nothing read is timed. Several recordings of one ELAN document
are not mixed into one, and the warnings say so.

## In Node

```js
import { readFile } from 'node:fs/promises';
import { convert } from '@larc-iu/plaid-convert';

const read = async (name) => ({ name, bytes: new Uint8Array(await readFile(name)) });
const { files, warnings, notes } = await convert(
  [await read('story.eaf'), await read('story.wav')],
  { from: 'eaf', to: 'flextext' },
);
// files: [{ name, bytes }], one file, a zip where the format makes several
```

`warnings` are what Plaid IGT would show after the import and the export.
`notes` are what the conversion decided that a review screen would have asked.
Inputs may be `{name, bytes}` or File objects.

The command line does the same:

```
plaid-convert eaf flextext story.eaf story.wav --out out/ [--name Story] [--lang fr] [--force]
```

## In a browser

The browser build is in `dist/browser/`: plain ES modules, loaded by relative
URL, so the folder can be served from any path of any static host. A
conversion is best run in a Web Worker, which keeps the page responsive while
a large file is read:

```html
<input id="files" type="file" multiple />
<script type="module">
  import { convertInWorker } from './plaid-convert/plaid-convert-in-worker.js';

  document.getElementById('files').onchange = async (e) => {
    const { files, warnings } = await convertInWorker(e.target.files, {
      from: 'eaf',
      to: 'flextext',
      onProgress: (p) => console.log(p), // {stage: 'import'}, then {stage: 'export', done, total}
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([files[0].bytes]));
    a.download = files[0].name;
    a.click();
  };
</script>
```

`convertInWorker` imports nothing itself. It starts `plaid-convert-worker.js`
from the same folder, one worker for each conversion, ended when it is done.
It takes `signal`, an AbortSignal that ends the worker, and `workerUrl` for a
bundler that puts the worker file elsewhere. `convert()` itself also runs on
the page's thread, from `plaid-convert.js`.

### What the hosting page needs

The converter zips with fflate, which compresses each file of 160 KB or more
in a Web Worker it starts from a `blob:` URL. A page with a Content Security
Policy must allow those, or a large export never finishes. A policy that
also stops the page from sending anything can be set with a meta tag, which is
all a static host such as GitHub Pages allows:

```html
<meta
  http-equiv="Content-Security-Policy"
  content="default-src 'self'; script-src 'self'; worker-src 'self' blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
/>
```

A page that imports `plaid-convert.js` on its own thread also inserts a
stylesheet that such a policy refuses (harmless, reported in the console),
until the ELAN review's code moves out of a screen. A page that only imports
`plaid-convert-in-worker.js` does not.

## Language

Warnings come out in English unless French is chosen, in Node and in the
browser alike, whatever the machine's or the browser's language. French uses
Plaid IGT's own catalogs, loaded only when chosen:

```js
import { setMessageLanguage } from '@larc-iu/plaid-convert';
await setMessageLanguage('fr'); // every conversion after it, in this process or page
```

In a worker, `convertInWorker(files, { from, to, language: 'fr' })`. From the
command line, `--lang fr`. The converter's own messages (a format refused, the
notes) are in English only.

## Licence

MIT, as the Plaid repository. `dist/node/LICENSES.txt` and
`dist/browser/LICENSES.txt` hold Plaid's licence and those of the packages
each build carries.

## Working on it

The package compiles plaid-igt's, plaid-ui's and plaid-client-js's source, as
the apps do, so it builds only inside the Plaid repository, with plaid-igt
installed:

```
cd plaid-convert && npm run build    # dist/node and dist/browser
```

`src/core/memCore.js` is the stand-in for the server. It answers the requests
the importers, setup and exporters make, through plaid-client-js's
`fakeClient` transport, in the server's shapes and orders, and enforces what
the server enforces where an import or export depends on it. It throws on a
route, a body key or a query parameter it does not model, and lists each in
`gaps`: a conversion that met one fails.

The tests run under plaid-igt's vitest (`npm test` there), as plaid-ui's do.
Lint and Prettier are this package's own (`npm ci && npm run lint`). Two runs
are nightly, from the repository root:

```
bb convert-parity    # the stand-in against a private plaid-core, about a minute
bb convert-browser   # the browser build in Chromium against the Node build
```

`e2e/parity.mjs` imports every format's made-up fixture, and the fidelity
kitchen sink's archives, into a private core and into the stand-in, and
compares the snapshots, the warnings and every export. `test/scenarios.js`
holds what the server enforces, checked against both. `e2e/browser.mjs`
serves the browser build from a subfolder with the policy above, converts the
fixtures in Chromium through a file input, and compares each download with
the Node build's output.
