# plaid-convert

Converts language-data files between the formats Plaid IGT reads and writes,
in a browser or in Node, with no server. It runs Plaid IGT's own importers and
exporters, unchanged. Every format is imported as a plan of what a Plaid
server would store, read as the project it would make (`src/planReads.js`).
A lexicon table is planned as the app's setup makes its project and Bulk Add
plans its rows. The exporters, the loss report and the snapshot read that
project held in memory (`reads`), with pure code and no client: the same
files, choices, time (`now`) and id source (`mint`) give the same bytes.

The files never leave the machine. Everything is read and written in the
browser tab or the Node process, and the converter sends nothing anywhere.
The package holds all its code: it loads no script, font or data from
elsewhere.

## Install

```
npm install @larc-iu/plaid-convert
```

The package is not published yet. Until it is, `npm pack` in this folder
makes `larc-iu-plaid-convert-<version>.tgz`, which `npm install <file>`
installs anywhere. The package is the built code in `dist/`, with every
library it uses inside it, so it installs no dependency of its own.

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

`convert(files, {from, to, choices, now, mint})` takes the choices back, any
`value` changed, as `{id: {value}}` or as the whole `choices` that
`describe` gave. `now` is the ISO time the files say they were written, the
clock's unless given. `mint` makes every id the import makes, a fresh UUIDv7
each call unless given. `sequentialIds(ms)` gives one that repeats, so a
conversion run twice with it and the same `now` gives the same bytes.
A choice left out keeps its suggestion. A choice that is not on offer, a
problem, or a target that cannot take what was read is refused with a
`ChoiceError`, whose message is fit to show the person. Any other error is a
failure of the converter.

## The loss report

Every conversion says what it loses. `convert` returns `losses` for its
target, and `losses(files, {from, choices})` gives the report for every
target on offer, importing but not exporting, so a page can show what each
target would lose before one is chosen:

```js
const report = await losses(inputs, { from: 'eaf' });
// {from, catalog, scope, fromPlaid, source, features, notRead, targets, warnings, notes}
for (const t of report.targets) console.log(t.to, t.sentence);
```

- `features`: the kinds of data read from the files that Plaid checks for,
  each `{id, group, unit, count}`. A feature some target loses or keeps only
  part of names up to five `documents`, each `{document, name, count}` with
  `document` the place in the project's list by name from 1, and
  `inDocuments`, where a count is the sum of each document's own.
- `notRead`: what the input format's reader left out, each
  `{id, kind, count, unit, sentence}` with what the reader counted beside it
  (`tiers`, `fields`, `columns`, `tables`, `label`, `details`). `kind` is
  `unread` for data (ELAN tiers given no role, FLEx texts, writing systems,
  lexicon fields and variant links not chosen, what a backup holds that
  nothing reads, what a .flextext holds that its reader does not read, a
  LIFT lexicon beside it, CLDF columns left out and tables nothing reads, a
  lexicon table's columns and rows left out) and `message` for the import's
  own warnings, which `warnings` also holds.
- `targets`: per output format
  `{to, list, check, measured, summary, sentence, lost, dropped, changed, unknown, groups, leftOut}`.
  `summary` counts the kinds of data the format keeps unchanged, changes,
  keeps only part of (`dropped`), loses, and has no verdict on (`unknown`).
  `sentence` leads with the largest losses' own sentences and ends with those
  counts. `lost` and `dropped` come largest first, each with its `sentence`,
  a dropped one with `kept`, the number that came back, or null when it is
  not known. `groups` gives a heading and sentence per group, `leftOut` the
  values the export's own settings leave out (`null` when none).
- `measured`: a conversion to a format the converter reads back (CLDF, ELAN,
  TextGrid, SRT, VTT, the archive) reads its output back and reports what
  really came back, so a feature the format's loss list calls kept but that
  came back fewer is said. `losses()` and `convert(..., {measure: false})`
  report what the lists say.
- `catalog` and `scope`: how many kinds of data the report knows of, and the
  sentence saying it counts only those. `fromPlaid` says whether Plaid's own
  project settings and an import's stamps (the tool named on a value or a
  link) count, which they do only from a Plaid IGT archive.

Every sentence is in English. The report is
`src/igt/fidelity/lossReport.js`, read from the same loss lists the
fidelity suite checks, so the app can show the same report.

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
`within`, then `done`, only `read` for a format read from its plan, and
`ingest` with `part` and `parts` for the archive and a FLEx backup, whose plans
are sent), then
`{stage: 'export', done, total, name}` as each document is written out, then
`{stage: 'losses'}` while the loss report is made.

The command line does the same:

```
plaid-convert describe eaf story.eaf story.wav > choices.json   # change a "value"
plaid-convert eaf flextext story.eaf story.wav --choices choices.json --out out/ [--name Story] [--force] [--json]
plaid-convert losses eaf story.eaf story.wav [--choices choices.json] [--json]
```

A conversion prints its loss report after the files it wrote, and `losses`
prints it for every target without converting, each as a table, or as JSON
with `--json`.

## Functions

Each function takes files as `[{name, bytes}]` (`bytes` a Uint8Array), File
objects or a FileList, and answers a promise unless said otherwise. None of
them reads the clock or makes an id unless left to: `mint` is the id source
(a fresh UUIDv7 each call unless given, `sequentialIds(ms)` for ids that
repeat), and `now` an ISO time written into the files (the clock's unless
given). Every function that writes a time calls it `now`. The same inputs,
choices, `mint` and `now` give the same bytes.

```js
import * as plaid from '@larc-iu/plaid-convert';

const now = '2026-12-10T12:00:00Z';
const mint = plaid.sequentialIds(Date.parse(now));
const files = [{ name: 'story.srt', bytes }];
```

`describe(files, {from, choices})` reads the files and answers what an
import would ask, `{from, files, choices, problems, notes, targets}`,
without converting.

```js
const { choices, targets } = await plaid.describe(files, { from: 'srt' });
```

`convert(files, {from, to, choices, options, mint, now, onProgress})`
answers `{files, warnings, notes, losses}`.

```js
const { files: out } = await plaid.convert(files, { from: 'srt', to: 'elan', choices, mint, now });
```

`losses(files, {from, choices, mint})` answers the loss report for every
target without exporting (The loss report).

`read(files, {from, choices, mint})` answers `{plan, warnings, notes,
notRead}`, where `plan` is what the import would write to a Plaid server,
in the format `docs/plan-format.md` describes.

```js
const { plan } = await plaid.read(files, { from: 'srt', choices, mint });
```

`validate(plan, {snapshot, limits, now})` answers `{problems: [{at, message,
values}], unchecked: [{message, values}]}`: what a Plaid server's `POST
/api/v1/imports` would refuse in the plan, sent as one body as an import
(see Sending a plan to a server), and what validate did not check for this
plan. Both empty means validate found nothing to refuse and left nothing
unchecked, not that a server will take the plan (who may write, and what
changed since the snapshot, only the server knows). `unchecked` names, for
instance, a vocabulary the plan borrows, whose entries only the server
holds, and every check of a plan that adds to a project when no `snapshot`
of the project (what `asStored` answers, or the client's read of it with its
documents and token layers) is given. Both stay data, and
`formatMessage(problem)` gives one as English text. A refusal found by
reading the plan as a server stores it is the server's own sentence.

```js
const { problems, unchecked } = await plaid.validate(plan, {
  now,
  limits: { importBodyBytes: 16777216 },
});
for (const p of problems) console.log(`${p.at}: ${plaid.formatMessage(p)}`);
for (const u of unchecked) console.log(`not checked: ${plaid.formatMessage(u)}`);
```

`asStored(plan)` answers the project a new project's plan makes as a Plaid
server would store it and read it back: `{project, documents, vocabularies,
...}`, as the client's reads give them. `view(stored, documentId)`,
synchronous, answers one document of it as every exporter reads it:
sentences, words, morphemes, fields, time alignment and links.

```js
const stored = await plaid.asStored(plan);
const doc = plaid.view(stored, stored.documents[0].id);
```

`write(plan, {to, options, now})` answers `{files, warnings}`, a new
project's plan exported as format `to`. `exportReads(stored, to, {options,
now})` does the same from what `asStored` answers. `asStored` and `write`
refuse, with a `PlanGap`, a plan that only a server reads: one that adds to
a project, borrows a vocabulary, sets cells or deletes documents.

```js
const { files: vtt } = await plaid.write(plan, { to: 'vtt', now });
```

`planNewProject(setup, {mint})` and `planBuiltDocument(doc, project, {name,
metadata, mint})` make a plan by hand, synchronously: the project as Plaid
IGT sets one up, from its fields and orthographies, and a document under it
from its body, sentences, words and morphemes, offsets in code points.

```js
const project = plaid.planNewProject(
  { projectName: 'Stories', fields: [{ name: 'Gloss', scope: 'Word' }] },
  { mint },
);
const { document } = plaid.planBuiltDocument(
  {
    body: 'ab cd',
    sentences: [{ begin: 0, end: 5, fields: {} }],
    words: [
      { begin: 0, end: 2, fields: { Gloss: 'one' }, morphemes: [] },
      { begin: 3, end: 5, fields: { Gloss: 'two' }, morphemes: [] },
    ],
    alignments: [],
  },
  project,
  { name: 'One', mint },
);
const handmade = { project, documents: [document] };
```

`listFormats()`, synchronous, lists the formats as `{id, label, direction}`.
`snapshotOfReads(stored, {media})` answers the snapshot the loss report is
made from. A refusal is a `ChoiceError` (a choice or an input refused) or a
`PlanGap` (something the converter does not read).

## Working with a server

The main entry reaches no server. A second entry,
`@larc-iu/plaid-convert/server`, exports from a Plaid server and imports into
one through a client from `@larc-iu/plaid-client`, running Plaid IGT's own
export and import code:

```js
import { exportProject, importFiles, snapshotProject } from '@larc-iu/plaid-convert/server';

const { projectId, warnings } = await importFiles(client, { from: 'srt', files, choices });
const { files: zip } = await exportProject(client, projectId, 'elan', { now });
```

`importFiles(client, {from, files, choices})` imports into a new project as
Plaid IGT's import screen would and answers `{projectId, warnings, notes,
notRead}`. `exportProject(client, projectId, to, {options, now})` answers
`{files, warnings}`. `snapshotProject(client, projectId, {media})` reads a
project and answers the same snapshot as `snapshotOfReads`. This entry
carries Plaid IGT's code, so it is the larger of the two, and importing it
sets up that code's language layer in English and adds two listeners to a
page.

## Sending a plan to a server

A plan goes to a Plaid server as the body of `POST /api/v1/imports`, sent
as an import: in an operation group of kind `import`
(`?group-kind=import`, which the client's `withOperation` adds). Only the
body's keys go, `project`, `deletedDocuments` and `documents`. The others
are the client's own (docs/plan-format.md, Client keys).

```js
// client: a client of @larc-iu/plaid-client, logged in to the server.
const { project, deletedDocuments, documents } = plan;
await client.withOperation(
  'Import story.srt',
  () => client.imports.ingest({ project, deletedDocuments, documents }),
  { kind: 'import' },
);
```

A request holds at most the server's `import-body-bytes` (16 MB, published
in `/api/v1/info`). Plaid IGT's own sender, which `importFiles` runs, sends
the project part with the first document, then each further document as
`{project: {id}, documents: [next]}`, each request a transaction of its
own, and then does what the client keys ask: the rules of `rulesAfter`, the
recordings of `media`. Sending the body alone leaves those undone. Sent
without the import group, the same body is refused where its values or
relations break a `value-set`, `max-in-degree` or `acyclic` rule, which
core waives for an import and which `validate` takes as waived.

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
scripts. `convertInWorker(files, {from, to, choices, options, onProgress,
signal, workerUrl})`, `describeInWorker(files, {from, choices, signal,
workerUrl})` and `lossesInWorker(files, {from, choices, onProgress, signal,
workerUrl})` each start a worker, ended when it answers.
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

Every warning, note, problem and loss report sentence is in English. The
package keeps each as data, `{message, values}` with the English pattern,
so an application can show it in another language with catalogs of its own.

## Platforms

Node 20 or later, as an ES module, from `dist/node/`. A browser that runs ES
modules and Web Workers, from `dist/browser/`. Importing the main entry
defines its functions and does nothing else. The command line is
`plaid-convert`, in Node. The same calls give the same bytes on each.

## Licence

MIT, as the Plaid repository. `dist/node/LICENSES.txt` and
`dist/browser/LICENSES.txt` hold Plaid's licence and the notices of what each
build carries.

## Working on it

The package holds the pure code the apps share with it: Plaid IGT's
readers, planners and writers in `src/igt/`, plaid-ui's helpers in
`src/ui/` and the client's in `src/client/`, which the apps import through
re-exports at their old paths. Their messages are data made by
`src/messages.js`, which the apps translate where they show them. The main
entry (`tool/index.js`, with the worker's `tool/worker.js` and
`tool/inWorker.js`) and everything it reaches stay inside this folder and
import only fflate, saxes, xmlchars and intl-messageformat
(`src/boundary.test.js`), and reach no server, page or clock but what
`src/purity.test.js` lists. The server entry, `tool/server.js`, runs the
app's own senders and is exempt by name. So the build compiles plaid-igt's
and plaid-ui's source too, for the server entry, and builds only inside the
Plaid repository, with plaid-igt installed:

```
cd plaid-convert && npm run build    # dist/node and dist/browser
bb convert-pack                      # from the root: the tarball in dist-artifacts/
```

`src/planReads.js` reads a plan as the project a server would make of it, in
the server's shapes and orders, and refuses what the server refuses where an
import depends on it. `src/served/` holds what it ports from the server: the
limits, the name folding, the orders, composition and the rule checks. The
rules an import puts in force after its last request are decided by the
app's own functions (`src/planRules.js`). A plan that asks for something the
reader does not model throws a `PlanGap`: the conversion fails, never
guesses. So does a rule the app would put in force by repairing the data
(a FLEx backup or a CLDF dataset whose field holds two values on one word):
the converter gives no output rather than a changed one.

The tests run under plaid-igt's vitest (`npm test` there), as plaid-ui's do.
Lint and Prettier are this package's own (`npm ci && npm run lint`). Two runs
are nightly, from the repository root:

```
bb convert-parity    # the plan reader against a private plaid-core, about a minute
bb convert-losses    # the loss report against what conversions really lose
bb convert-browser   # the browser build in Chromium against the Node build
```

`e2e/losses.mjs` converts every fixture and the kitchen sink's archives to
every format the converter reads back, reads each output back, and checks
that what the catalog no longer counts is what the report said would go
(`test/losses.js`, which `npm test` runs on the fixtures). It fails on a
disagreement `test/losses.js` does not list with its reason.

`e2e/parity.mjs` plans every format's made-up fixture, and the fidelity
kitchen sink's archives, sends each plan to a private core as the app sends
it and reads the project back, reads the same plan with no server, and
compares the snapshots, the warnings and every export.
`test/planScenarios.js` holds what core does with an import where the reader
depends on it, checked against both. `e2e/identity.mjs --base <commit>`
imports the same files with the app's code at an earlier commit and with
this tree's into one private core and compares what each made. `e2e/browser.mjs`
serves the browser build from a subfolder with the policy above, converts and
describes the fixtures in Chromium through a file input, with choices
changed, and compares each answer and download with the Node build's. It
also runs the example above as written.
