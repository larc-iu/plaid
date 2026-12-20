# @larc-iu/plaid-convert

Converts language-data files between the formats that
[Plaid](https://larc-iu.github.io/plaid/) IGT reads and writes: FLEx, CLDF,
ELAN, Praat TextGrid, subtitles, LaTeX, plain text and Plaid IGT archives.
It runs Plaid IGT's own importers and exporters, in Node or in a browser.

The files never leave the machine. Everything is read and written in the
Node process or the browser tab, and the package sends nothing anywhere and
loads no script, font or data from elsewhere.

Without Node, the same conversions run in a web page at
https://larc-iu.github.io/plaid/convert.html, where the files stay in the
browser.

## Installation

The converter needs [Node.js](https://nodejs.org/) 20 or later, on
Windows, macOS or Linux. `npx` runs the command line without installing it,
and `npm install -g` installs it as the command `plaid-convert`:

```
npx @larc-iu/plaid-convert@alpha --help
npm install -g @larc-iu/plaid-convert@alpha
```

A program that calls the converter installs it in its own folder with
`npm install @larc-iu/plaid-convert@alpha`. Releases are alphas for now,
published on the `alpha` dist-tag at the same version as Plaid and its
client, `@larc-iu/plaid-client`. The package brings no dependency of its
own. In a browser it needs ES modules and Web Workers.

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
| `lexicon`        | Word list (.tsv, .csv, .txt), into a vocabulary                | yes   |        |
| `plaid-igt-json` | Plaid IGT archive (.zip)                                       |       | yes    |
| `latex`          | LaTeX book (.zip)                                              |       | yes    |
| `plaintext`      | Plain text                                                     |       | yes    |

`listFormats()` gives the same list. A word list is a table of one word or
morpheme per row, with its gloss and other fields, read into a vocabulary
with no texts: it goes only to the archive, and a .txt with no tab, comma or
semicolon in any row is refused. TextGrid, SRT and VTT are refused as
outputs when nothing read is timed. Several recordings of one ELAN document
are not mixed into one, and the warnings say so. An ELAN document with no time at all is written with
placeholder times, 2 seconds per sentence in order, and the HEADER property
`plaid-igt:placeholderTimes`. Reading `eaf` drops those times only while every
sentence still has one of those 2-second spans, so a sentence deleted in ELAN
changes nothing. A file where a time was moved or a sentence added at other
times keeps all its times. TextGrid has no such mark, since a TextGrid holds
only what has a time.

An SRT export writes no speaker unless `options.speaker` is `true`: SubRip has
no place for one, and the name written before the text reads back as part of
it. A VTT export writes each speaker as a voice, `<v Ana>`, unless
`options.speaker` is `false`.

## Conversion in Node

```js
import { readFile, writeFile } from 'node:fs/promises';
import { convert, describe } from '@larc-iu/plaid-convert';

const read = async (name) => ({ name, bytes: new Uint8Array(await readFile(name)) });
const inputs = [await read('story.eaf'), await read('story.wav')];
const { choices } = await describe(inputs, { from: 'eaf' });
choices.name.value = 'Story';
// Nothing in an ELAN file says which tiers hold the sentences, the words and
// the morphemes: here, the first three.
const [s, w, m] = choices.roles.items;
Object.assign(choices.roles.value, { [s.key]: 'utterance', [w.key]: 'word', [m.key]: 'morpheme' });
const { files, warnings, losses } = await convert(inputs, { from: 'eaf', to: 'flextext', choices });
for (const f of files) await writeFile(f.name, f.bytes);
console.log(warnings, losses.targets[0].sentence);
```

`files` holds one file, a zip where the format makes several. `warnings` are
what Plaid IGT would show after the import and the export, and `losses`
says what the conversion lost. Inputs may be `{name, bytes}` objects with
`bytes` a Uint8Array, File objects or a FileList.

## The command line

Installed with `npm install -g`, the command is `plaid-convert`. Installed
in a folder, `npx plaid-convert` runs it there, and with no install,
`npx @larc-iu/plaid-convert@alpha` does the same.

```
plaid-convert describe eaf story.eaf story.wav > choices.json
plaid-convert eaf flextext story.eaf story.wav --choices choices.json --out out/
plaid-convert losses eaf story.eaf story.wav --choices choices.json
```

Before the conversion, change in `choices.json` the `null` of the tier
that holds the sentences, under `roles`, to `"utterance"`, and those of the
words and the morphemes to `"word"` and `"morpheme"`. Without them the
conversion stops and names each tier still to choose.

`describe` prints the choices the import offers, each with the value it
would use, as JSON. Change a `"value"` in that file and give it back with
`--choices`. `--name` names the project, `--force` replaces files that
exist, and `--json` prints the report and the files written as JSON. A
conversion prints its loss report after the files it wrote, and `losses`
prints it for every output format without converting.

## Conversion in a browser

The browser build is in `dist/browser/` of the installed package: plain ES
modules that load each other by relative URL, so the folder can be served
from any path of any static host. Copy it beside the page, here as
`plaid-convert/`. Reading and converting are best done in a Web Worker,
which keeps the page responsive while a large file is read.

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
  // Nothing in an ELAN file says which tiers hold the sentences, the words
  // and the morphemes: here, the first three.
  const [s, w, m] = choices.roles.items;
  Object.assign(choices.roles.value, {
    [s.key]: 'utterance',
    [w.key]: 'word',
    [m.key]: 'morpheme',
  });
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
scripts. `convertInWorker` takes `from`, `to`, `choices`, `options` and
`onProgress` as `convert` does, `describeInWorker` takes `from` and
`choices`, and `lossesInWorker` takes `from`, `choices` and `onProgress`.
None takes `mint` or `now`, so the worker's ids and time are the defaults,
and `convertInWorker` always measures. Each also takes `workerUrl` and
`signal`, an AbortSignal that ends the worker and rejects with an
AbortError. Each starts a worker
and ends it when it answers. A refusal rejects with the `ChoiceError` that
`plaid-convert-in-worker.js` exports, also told by `error.name ===
'ChoiceError'`.

`plaid-convert-in-worker.js` imports nothing itself and starts
`plaid-convert-worker.js` from the same folder. A bundler that moves that
file must be told where it put it, with the option `workerUrl`. The package
names the two files `@larc-iu/plaid-convert/in-worker` and
`@larc-iu/plaid-convert/worker`. `convert()` and `describe()` also run on
the page's thread, from `plaid-convert.js`, the package's main entry in a
browser.

### The hosting page's policy

The policy in the example is what a page needs, and a meta tag can set it,
which is all a static host such as GitHub Pages allows.

- `worker-src 'self' blob:`. The converter's worker is started from a
  one-line `blob:` script that imports `plaid-convert-worker.js`, so that the
  page's policy holds inside the worker too. fflate, which makes the zips,
  compresses each file of 160 KB or more in a worker of its own from a
  `blob:` URL. Without `blob:`, no conversion starts in a worker, and a
  large export on the page's thread never finishes.
- `script-src 'self'`, with the code in files, as above.
- `connect-src 'none'` is not needed by the converter. It makes the browser
  refuse any request the page or the worker might make.

## Choices

Each import asks what Plaid IGT's import screen asks a person: which texts
and writing systems of a FLEx backup, what each ELAN tier becomes, where each
CLDF column goes, what each column of a word list holds, the project's
name. `describe(files, {from})` reads the files and answers, without
converting, `{from, files, choices, problems, notes, targets}`. Each choice
has a `label`, its `options` where it has some, and a `value`, what the
import uses as it stands. `problems` are what refuses the import as it
stands, and `targets` the output formats that can take it.

The ELAN, TextGrid and subtitle imports ask `roles` and `fieldNames` once
for all the files, one item a tier. Nothing in the files is guessed. A
tier's `roles` value is null, not chosen, unless what the files state sets
it: a tier with no annotations, or under a tier left out, is left out
(`"off"`), a subtitle file's cues are the sentences, and a one-to-one tier
(Symbolic_Association) under a tier given the sentences, the words or the
morphemes is a field of it. Every other tier, the words and morphemes
included and every top tier of an ELAN file or a TextGrid among them, waits
for an answer: its options are null and every role. While any
tier is not chosen, `problems` holds one line naming each such tier with its
key and saying how to answer, as `{"roles": {"value": {":utterance":
"utterance"}}}`, and `convert` refuses with that line. There is no default.
A tier answered for the sentences, words or morphemes then sets the
one-to-one tiers under it as fields. A TextGrid states no tree, so each of its tiers is a top tier, and an
.eaf's top tiers state none between them: for both,
what a tier may be follows from the answers given for the others, by
times alone and per speaker. Such an answer holds where it fits at least one
tier of the row: the row's tiers it does not fit are left out and counted
in the losses, and a tier of no speaker may lie inside a tier of any speaker. Once a tier is answered `"utterance"`, a tier
whose every interval lies inside its intervals may be `"word"`, and one on
its very intervals `"sentenceField"`. Once one is `"word"`, a tier inside
its intervals may be `"morpheme"` and one on them `"wordField"` or `"orthography"`, and once one is `"morpheme"`, a tier on
its intervals `"morphField"`, `"morphType"` or the glosses. The sentences
are set first, then the words, then the morphemes, whatever the order of
the answers. A refusal says what the tier can be given the other answers.
Nothing is set by times alone.
An annotation goes to a sentence by these rules, in order, and there is
nothing more to answer. On the very times of a sentence, it goes to that
one, its own speaker's first, else any speaker's. Over the middles of two
or more sentences, of its own speaker where it has a tier answered
`"utterance"`, else of every such tier together, it is in none and counted.
Otherwise, of a speaker with sentences in the file, it goes only to that
speaker's sentence holding its middle, else to none. Of no speaker, or of a
speaker with none, it goes to the shortest sentence holding it, else to the
one that starts first. An
empty annotation counts only on a tier with no text at all, or on one
whose `textFrom` is `"words"`, and a sentence field's value goes only to a
sentence imported. The same holds for the words and the morphemes, tier by
tier. The words of a sentence are in the order of their times, whichever
tier they come from, and at one time in the order of their tiers in the
file. Two tiers on the very times of each other cannot both be answered
`"utterance"`: the answer is refused, naming both. A
tier answered `"documentField"` gives one field of the document holding
every value of the tier in time order, one a line. A sentence has one time range,
its own annotation's times: no tier cuts it into pieces, and the times of
words, morphemes and other tiers are not kept, counted in the losses. There
is no answer for time alignment alone: `"alignment"` is refused as any
unknown answer is.

One fixed rule of names holds in ELAN and TextGrid files alike: a tier
named `base@speaker`, split at the last "@" with both parts non-empty, is
the tier `base` of speaker `speaker`. Its rows, field names and joining go
by `base`, so the tiers of two speakers are one item. In an ELAN file a
`PARTICIPANT` the file declares is the speaker when it differs. No other
separator is read. A field is named after its tier's name less its
speaker, and a tier our own export named keeps its field's name. A
TextGrid has no place to say a tier is a field, so our TextGrid export
writes a field's "@" as brackets: the field `Gloss@en` is the tier
`Gloss [en]`, and comes back as the field `Gloss [en]`.

Where files differ there are more items. Tiers of one name and type under
the same parent row are one item, and any other tier is an item of its own,
so a tier at two places, or of two types, is an item for each, and a tier
under such an item is an item under it. An item says in `about.fileCount`
how many files have it, and one in only some files names them in
`about.files`. `about.others` lists up to twenty items of the same name
elsewhere, and `about.otherCount` counts them all. An item is keyed by its
tier's place in the tree. Where two or more items share a place, every one
of them is keyed by the place and its number there, as `Paragraph:default
(1)` and `Paragraph:default (2)`, and none by the place alone. Tree shapes
with equally many files are read in the order of their first file name, so
the keys do not depend on the order the files are given in. An answer given
to an item holds as files are added or removed while its key is there. A key
that is gone is refused, so an answer saved with a bare key is refused once
its place has several items.

Where a sentence item has words below it, `textFrom` asks, for each such
item, whether its text is the tier's own values (`"tier"`) or its words
joined as FLEx joins a phrase (`"words"`). Left out, a sentence takes the
words only in a file whose values of the tier are all blank, and where the
words of a sentence are not all found in its own value, that sentence takes
its words. With the words, the tier's own values are kept as a sentence
field, which `fieldNames` names for the sentence item as it names a field
item's. A sentence with no words takes its own value as its text, with no
words and no field. The kept field is the same field as a sentence field
item of that name. Where both have a value in one sentence, the field item's
is imported, and the sentence item's values so lost are counted in
`notRead` (`keptReplaced`).

`convert(files, {from, to, choices})` takes the choices back, any `value`
changed, as `{id: {value}}` or as the whole `choices` that `describe` gave.
A choice left out keeps the value `describe` gives. A choice that is not on offer, a
problem, or a target that cannot take what was read is refused with a
`ChoiceError`, whose message is fit to show the person. Any other error is a
failure of the converter.

## Ids and time

Every function that makes ids takes `mint`, the id source, a fresh UUIDv7
each call unless given. Every function that writes a time into a file takes
`now`, an ISO time, the clock's unless given. `sequentialIds(ms)` gives an
id source that repeats, so the same inputs, choices, `mint` and `now` give
the same bytes on any machine.

```js
import * as plaid from '@larc-iu/plaid-convert';

const now = '2026-12-10T12:00:00Z';
const mint = plaid.sequentialIds(Date.parse(now));
```

## The loss report

Every conversion says what it loses. `convert` answers `losses` for its
target, and `losses(files, {from, choices})` gives the report for every
target on offer, importing but not exporting, so a page can show what each
target would lose before one is chosen:

```js
const report = await plaid.losses(inputs, { from: 'eaf' });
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
  `unread` for data the reader left out (ELAN tiers given no role, FLEx
  texts and writing systems not chosen, CLDF columns and tables nothing
  reads, a word list's columns and rows left out, and the like) and
  `message` for the import's own warnings, which `warnings` also holds.
- `targets`: per output format
  `{to, list, check, measured, summary, sentence, counts, lost, dropped, changed, unknown, groups, leftOut}`.
  `summary` counts the kinds of data the format keeps unchanged, changes,
  keeps only part of (`dropped`), loses, and has no verdict on (`unknown`).
  `sentence` leads with the largest losses' own sentences and ends with
  those counts, the sentence `counts` holds alone. `lost` and `dropped`
  come largest first, each with its `sentence`, a dropped one with `kept`,
  the number that came back, or null when it is not known.
- `measured`: a conversion to a format the converter reads back (CLDF,
  ELAN, TextGrid, SRT, VTT, the archive) reads its output back and reports
  what really came back. `losses()` and `convert(..., {measure: false})`
  report what the format's loss list says.
- `catalog` and `scope`: how many kinds of data the report knows of, and
  the sentence saying it counts only those. `fromPlaid` says whether Plaid's
  own project settings and an import's stamps count, which they do only
  from a Plaid IGT archive.

## Functions

Each function takes files as `[{name, bytes}]`, File objects or a FileList,
and answers a promise unless said otherwise. `mint` and `now` are as in
Ids and time.

- `describe(files, {from, choices, mint})`: what an import would ask,
  `{from, files, choices, problems, notes, targets}`, without converting.
- `convert(files, {from, to, choices, options, mint, now, onProgress, measure})`:
  `{files, warnings, notes, losses}`. `options` are the export's own
  settings over its defaults. `onProgress` gets `{stage: 'import', ...}`
  while the files are read, `{stage: 'export', done, total, name}` as each
  document is written and `{stage: 'losses'}` while the report is made.
- `losses(files, {from, choices, mint})`: the loss report for every target,
  without exporting.
- `read(files, {from, choices, mint})`: `{plan, warnings, notes, notRead}`,
  where `plan` is what the import would write to a Plaid server (see Plans).
- `validate(plan, {snapshot, limits, now})`: `{problems, unchecked}`, what a
  Plaid server would refuse in the plan and what validate did not check.
- `asStored(plan)`: the project a new project's plan makes, as a Plaid
  server would store it and read it back, `{project, documents,
vocabularies, ...}`.
- `view(stored, documentId)`, synchronous: one document of a stored project
  as every exporter reads it, with its sentences, words, morphemes, fields,
  time alignment and links.
- `write(plan, {to, options, now})`: `{files, warnings}`, a new project's
  plan exported as format `to`. `exportReads(stored, to, {options, now})`
  does the same from what `asStored` answers.
- `reportLosses(stored, {from, targets})`: the loss report of a stored
  project for the formats `targets`.
- `planNewProject(setup, {mint})` and `planBuiltDocument(doc, project,
{name, metadata, mint})`, synchronous: a plan made by hand, a project as
  Plaid IGT sets one up and a document under it, offsets in code points.
- `snapshotOfReads(stored, {media})`: the snapshot the loss report is made
  from.
- `importWithoutServer(files, {from, choices, mint})`: the import as a
  stored project, `reads` as `asStored` answers, with its `warnings`,
  `notes`, `notRead` and the importer's `review`.
- `listFormats()`, synchronous: the formats as `{id, label, direction}`.
  `IMPORTS` and `EXPORTS` are the import and export formats by id, with an
  import's `about` a line saying what it is where it has one.
- `formatMessage(message)`: a problem or other message kept as data, as
  English text.

A refusal is a `ChoiceError` (a choice or an input refused) or a `PlanGap`
(something the converter does not read). `asStored` and `write` refuse,
with a `PlanGap`, a plan that only a server reads: one that adds to a
project, borrows a vocabulary, sets cells or deletes documents.

```js
const files = [{ name: 'story.srt', bytes: new Uint8Array(await readFile('story.srt')) }];
const { plan } = await plaid.read(files, { from: 'srt', mint });
const { problems } = await plaid.validate(plan, { now });
for (const p of problems) console.log(`${p.at}: ${plaid.formatMessage(p)}`);
const stored = await plaid.asStored(plan);
const doc = plaid.view(stored, stored.documents[0].id);
const { files: vtt } = await plaid.write(plan, { to: 'vtt', now });
```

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

## Plans

A plan is a plain object that describes a project, in the shape a Plaid
server reads its own data back. Plaid's import route, `POST
/api/v1/imports`, takes it as its body. [The plan
format](https://github.com/larc-iu/plaid/blob/master/plaid-convert/docs/plan-format.md)
describes every key, and the package holds the same file as
`docs/plan-format.md`.

`validate` answers what a server's import route would refuse in a plan
sent as one body. Both lists empty means validate found nothing to refuse
and left nothing unchecked, not that a server will take the plan: who may
write, and what changed since the `snapshot`, only the server knows.
`unchecked` names, for instance, a vocabulary the plan borrows, and every
check of a plan that adds to a project when no `snapshot` of it is given.

## Plaid servers

The package reaches no server. It reads files and writes files, and
sending a plan to a Plaid server, or reading a project from one, is for the
client, [`@larc-iu/plaid-client`](https://www.npmjs.com/package/@larc-iu/plaid-client).
A plan goes as the body of `POST /api/v1/imports`, with only its keys
`project`, `deletedDocuments` and `documents`, in an operation group of kind
`import`:

```js
// client: a PlaidClient from @larc-iu/plaid-client, logged in to the server.
const { project, deletedDocuments, documents } = plan;
await client.withOperation(
  'Import story.srt',
  () => client.imports.ingest({ project, deletedDocuments, documents }),
  { kind: 'import' },
);
```

A request holds at most the server's `import-body-bytes` (16 MB, published
in `/api/v1/info`). Plaid IGT's own import screens send a large plan as
several requests, then upload the recordings and put in force the rules
that the plan's client keys name. Sending the body alone leaves those
undone (see Client keys in the plan format).

## Language

Every warning, note, problem and loss report sentence is in English. The
package keeps each as data, `{message, values}` with the English pattern,
so an application can show it in another language with catalogs of its own.

## Supported platforms

Node 20, 22 and 24 on Linux, and Node 24 on Windows and macOS, are tested,
each with the packed package installed in an empty folder and the command
line run. Browsers that run ES modules and Web Workers take
`dist/browser/`, and Chromium is tested. Importing the package defines its
functions and does nothing else. The same calls give the same bytes on
each.

## Licence

MIT, as the Plaid repository (`LICENSE`). The built files carry the code of
fflate, saxes, xmlchars, intl-messageformat with its `@formatjs` parsers,
and Unicode case-folding data. `dist/node/LICENSES.txt` and
`dist/browser/LICENSES.txt` hold each one's licence and notice.

## Development

The package lives in the [Plaid
repository](https://github.com/larc-iu/plaid/tree/master/plaid-convert) and
builds only there.
[DEVELOPMENT.md](https://github.com/larc-iu/plaid/blob/master/plaid-convert/DEVELOPMENT.md)
says how it is built, tested and released.
