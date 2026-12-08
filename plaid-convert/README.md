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
| `lexicon`        | Lexicon table (.tsv, .csv), into a vocabulary                  | yes   |        |
| `plaid-igt-json` | Plaid IGT archive (.zip)                                       |       | yes    |
| `latex`          | LaTeX book (.zip)                                              |       | yes    |
| `plaintext`      | Plain text                                                     |       | yes    |

`listFormats()` gives the same list. TextGrid, SRT and VTT are refused as
outputs when nothing read is timed, and a lexicon table goes only to the
archive. Several recordings of one ELAN document are not mixed into one, and
the warnings say so.

## Choices

Each import asks what Plaid IGT's import screen asks a person: which texts
and writing systems of a FLEx backup, what each ELAN tier becomes, where each
CLDF column goes, what each column of a lexicon table holds, the project's
name. `describe(files, {from})` reads the files and answers, without
converting, `{from, files, choices, problems, notes, targets}`. Each choice
has a `label`, its `options` where it has some, and a `value`: the screen's
own suggestion. `problems` are what refuses the import as it stands,
`targets` the output formats that can take it.

`convert(files, {from, to, choices})` takes the choices back, any `value`
changed, as `{id: {value}}` or as the whole `choices` that `describe` gave.
A choice left out keeps its suggestion. A choice that is not on offer, a
problem, or a target that cannot take what was read is refused with a
`ChoiceError`, whose message is fit to show the person. Any other error is a
failure of the converter.

## In Node

```js
import { readFile } from 'node:fs/promises';
import { convert, describe } from '@larc-iu/plaid-convert';

const read = async (name) => ({ name, bytes: new Uint8Array(await readFile(name)) });
const inputs = [await read('story.eaf'), await read('story.wav')];
const { choices } = await describe(inputs, { from: 'eaf' });
choices.name.value = 'Story';
const { files, warnings, notes } = await convert(inputs, { from: 'eaf', to: 'flextext', choices });
// files: [{ name, bytes }], one file, a zip where the format makes several
```

`warnings` are what Plaid IGT would show after the import and the export.
`notes` are what the conversion decided that a review screen would have
shown. Inputs may be `{name, bytes}`, File objects or a FileList. `onProgress`
gets `{stage: 'import', phase, ...}` while the files are read and imported
(`phase` is `read`, `setup`, `lexicon`, `document` with `index`, `total` and
`within`, then `done`), then `{stage: 'export', done, total, name}` as each
document is written out.

The command line does the same:

```
plaid-convert describe eaf story.eaf story.wav > choices.json   # change a "value"
plaid-convert eaf flextext story.eaf story.wav --choices choices.json --out out/ [--name Story] [--lang fr] [--force]
```

## In a browser

The browser build is in `dist/browser/`: plain ES modules, loaded by relative
URL, so the folder can be served from any path of any static host. Reading
and converting are best done in a Web Worker, which keeps the page responsive
while a large file is read. A page with the build in `plaid-convert/` beside
it:

<!-- readme-example: index.html -->

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'self'; script-src 'self'; worker-src 'self' blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
    />
    <script type="module" src="./main.js"></script>
  </head>
  <body>
    <input id="files" type="file" multiple />
  </body>
</html>
```

<!-- readme-example: main.js -->

```js
import { convertInWorker, describeInWorker } from './plaid-convert/plaid-convert-in-worker.js';

document.getElementById('files').addEventListener('change', async (e) => {
  const { choices } = await describeInWorker(e.target.files, { from: 'eaf' });
  const { files } = await convertInWorker(e.target.files, {
    from: 'eaf',
    to: 'flextext',
    choices,
    onProgress: (p) => console.log(p),
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([files[0].bytes]));
  a.download = files[0].name;
  a.click();
});
```

The code is in a file of its own because the policy above refuses inline
scripts. `convertInWorker(files, {from, to, choices, options, language,
onProgress, signal, workerUrl})` and `describeInWorker(files, {from, choices,
language, signal, workerUrl})` each start a worker, ended when it answers.
`signal` is an AbortSignal that ends the worker and rejects with an
AbortError. A refusal rejects with the `ChoiceError` that
`plaid-convert-in-worker.js` exports (also told by `error.name ===
'ChoiceError'`). A worker script that cannot be loaded rejects with a message
naming its URL. `plaid-convert-in-worker.js` imports nothing itself and
starts `plaid-convert-worker.js` from the same folder, unless `workerUrl`
names another place for a bundler that moves it. `convert()` and
`describe()` also run on the page's thread, from `plaid-convert.js`.

### What the hosting page needs

The policy in the example is what a page needs, and a meta tag can set it,
which is all a static host such as GitHub Pages allows.

- `worker-src 'self' blob:`. The converter's worker is started from a
  one-line `blob:` script that imports `plaid-convert-worker.js`, so that the
  page's policy holds inside the worker too (a worker started from its own
  URL would take its policy from that URL's response headers, and a static
  host sends none). fflate, which makes the zips, compresses each file of
  160 KB or more in a worker of its own from a `blob:` URL. Without `blob:`,
  no conversion starts in a worker, and a large export on the page's thread
  never finishes.
- `script-src 'self'`, with the code in files, as above.
- `connect-src 'none'` is not needed by the converter. It makes the browser
  refuse any request the page or the worker might make.

## Language

Warnings come out in English unless French is chosen, in Node and in the
browser alike, whatever the machine's or the browser's language. French uses
Plaid IGT's own catalogs, loaded only when chosen:

```js
import { setMessageLanguage } from '@larc-iu/plaid-convert';
await setMessageLanguage('fr'); // every call after it, in this process or page
```

In a worker, `language: 'fr'`. From the command line, `--lang fr`. The
converter's own messages (a format refused, the choices' labels, the notes)
are in English only.

## Licence

MIT, as the Plaid repository. `dist/node/LICENSES.txt` and
`dist/browser/LICENSES.txt` hold Plaid's licence and the notices of what each
build carries.

## Working on it

The package compiles plaid-igt's, plaid-ui's and plaid-client-js's source, as
the apps do, so it builds only inside the Plaid repository, with plaid-igt
installed:

```
cd plaid-convert && npm run build    # dist/node and dist/browser
bb convert-pack                      # from the root: the tarball in dist-artifacts/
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
serves the browser build from a subfolder with the policy above, converts and
describes the fixtures in Chromium through a file input, with choices
changed, and compares each answer and download with the Node build's. It
also runs the example above as written.
