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
For ELAN, Praat TextGrid and subtitle files the page shows the same tier
screen as Plaid IGT's import, and converts with the settings made there.

## Installation

The converter needs [Node.js](https://nodejs.org/) 20 or later, on
Windows, macOS or Linux. `npx` runs the command line without installing it,
and `npm install -g` installs it as the command `plaid-convert`:

```
npx @larc-iu/plaid-convert@beta --help
npm install -g @larc-iu/plaid-convert@beta
```

A program that calls the converter installs it in its own folder with
`npm install @larc-iu/plaid-convert@beta`. Releases are betas for now,
published on the `beta` dist-tag at the same version as Plaid and its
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

A word read from a tier with times of its own keeps them. An ELAN export
writes them on tiers of the type `Word time` under the sentences, and pairs
each annotation with its word's in the HEADER property `plaid-igt:wordTimes`.
A TextGrid export writes them as the intervals of a `Word time` tier, right
after the `Sentence` tier of the same speaker. Read back from that place, and
from no other, each goes to the next word of its sentence with the same text.
A time that would go to another word so is not written, and is counted. The
native archive keeps them all, and every other format leaves them out and
counts them. A time outside its sentence's or over the word before is not read,
and the warnings count it.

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
// Nothing in an ELAN file says which tiers hold the sentences, the words,
// the morphemes and the glosses: here, the first four.
const [s, w, m, g] = choices.roles.items;
Object.assign(choices.roles.value, {
  [s.key]: 'sentences',
  [w.key]: 'words',
  [m.key]: 'morphemes',
  [g.key]: 'glosses',
});
const { files, warnings, losses } = await convert(inputs, { from: 'eaf', to: 'flextext', choices });
for (const f of files) await writeFile(f.name, f.bytes);
console.log(warnings, losses.targets[0].sentence);
```

`files` holds one file, a zip whatever the format, with each text in a file
of its own. `warnings` are
what Plaid IGT would show after the import and the export, and `losses`
says what the conversion lost. Inputs may be `{name, bytes}` objects with
`bytes` a Uint8Array, File objects or a FileList.

## The command line

Installed with `npm install -g`, the command is `plaid-convert`. Installed
in a folder, `npx plaid-convert` runs it there, and with no install,
`npx @larc-iu/plaid-convert@beta` does the same.

```
plaid-convert describe eaf story.eaf story.wav > choices.json
plaid-convert eaf flextext story.eaf story.wav --choices choices.json --out out/
plaid-convert losses eaf story.eaf story.wav --choices choices.json
```

Before the conversion, change in `choices.json` the `null` of the tier
that holds the sentences, under `roles`, to `"sentences"`, and those of the
words and the morphemes to `"words"` and `"morphemes"`, and that of each
tier under the morphemes to `"glosses"`, a field or `"out"`. Without them
the conversion stops and names each tier still unassigned.

`describe` prints the choices the import offers, each with the value it
would use, as JSON. Change a `"value"` in that file and give it back with
`--choices`. The file may be UTF-8, or UTF-16 with a byte order mark as
Windows PowerShell 5.1 writes it. `--name` names the project, by default
the first file's name, or a Plaid IGT archive's own project name.
`--force` replaces files that exist.
The zip of a TextGrid, subtitle, ELAN, plain text or Plaid IGT archive
conversion is named `<project name>-export.zip` for each of them, so give
each format a folder of its own with `--out`. `--json` prints the report and
the files written as JSON. A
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
  // Nothing in an ELAN file says which tiers hold the sentences, the words,
  // the morphemes and the glosses: here, the first four.
  const [s, w, m, g] = choices.roles.items;
  Object.assign(choices.roles.value, {
    [s.key]: 'sentences',
    [w.key]: 'words',
    [m.key]: 'morphemes',
    [g.key]: 'glosses',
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
for all the files, one item a tier, keyed by the tier's path, and
`speakers` (below). A tier's base
name comes first, by one fixed rule: a tier named `base@speaker`, split at
the last "@" with both parts non-empty, has the base name `base@`, its speaker
`speaker`. Any other tier has its whole id as base name, its speaker the
`PARTICIPANT` the file declares. Two tiers are one item, with one setting
for all the files, only where they have the same base name, the same link
type to their parent (the ELAN constraint, none for a top tier, a TextGrid
or subtitle tier) and the same base names of the tiers above them up to the
root. The key says all three: the base names from the root down, joined by
" > ", then the link type in brackets, as `tx@ > ft@
(Symbolic_Association)`. A top tier's key is its base name, as `tx@`. A
tier whose `PARENT_REF` names no tier of the file is a top tier. So the
tiers of two speakers under their own parents are one item, and `ft` under
`tx` and `ft` under `wd` are two. An item's `about` says its base `name`,
the base names `above` it, its `parent` and its parent's key (`parentKey`),
its `stereotype`, in how many files it is (`fileCount`), how many
annotations it has and its speakers.

A `roles` value is one of 12 settings: `"sentences"`, `"words"`,
`"morphemes"`, `"glosses"`, `"entry"`, `"onMorpheme"`, `"onWord"`,
`"onSentence"`, `"spelling"`, `"morphType"`, `"onDocument"` and `"out"`.
Every item offers all 12. Nothing in the files is guessed. A value is null,
unassigned, unless a preset sets it: a tier with no annotation in any file,
or under tiers left out, is `"out"`, a subtitle file's
cues are `"sentences"`, and a tier that is one-to-one
(Symbolic_Association) under tiers of one level is a field on that level,
except a tier under a tier set to `"morphemes"`, which stays unassigned.
While any item is unassigned, `problems` holds one line naming each such
tier and saying how to answer, as `{"roles": {"value": {"tx":
"sentences"}}}`, and `convert` refuses with that line. A tier's bare base
name is taken for its key where the upload has one tier of that name.
Where it has several, the bare name is refused, and the refusal lists their
keys. Any other key is refused, and the refusal lists the keys.
At most one tier under each tier set to `"morphemes"` may be `"glosses"`,
and one `"morphType"`, since each fills one field of those morphemes. A
tier under no tier set to `"morphemes"` allows no other in its file. Two of
either that break this are a problem naming them and the tier on
`"morphemes"` they are under, and `convert` refuses.
A tier set to `"sentences"` under another set to `"sentences"` is a note
naming both, since each sentence is converted twice. Three or more, one
under another, give one note.

`fieldNames` names the field each field setting fills, the tier's base name
less a final "@" until given. Glosses fill the gloss field. A tier set to `"sentences"` keeps its
line in the field it names where the sentence is made of its words. A name
given for a tier whose setting fills no field of its own name, such as
`"glosses"`, `"words"` or `"out"`, is refused, unless it is the tier's own
name.

`speakers` names the speakers, for every tier not assigned yet or whose
setting gives a speaker a meaning: a tier set to sentences, words or
morphemes, or to a field of one of them, not `"onDocument"` or `"out"`. A
tier's speaker is the part of its name after its last "@", else its
`PARTICIPANT`, and a subtitle voice is its speaker exactly as written. Each
such speaker is one item, keyed by that name, its value
the name it is imported under: a new name renames that speaker on every
tier of every file, two speakers given one name are one speaker, and a
blank value is the files' own name again. Each tier with no speaker in some
file is one item more, keyed by the tier's name, then " in ", then its key,
as `"words in words"` (its key alone is taken where no speaker has that
name), its value a speaker for that tier where it has none: the name a
speaker is imported under, after the renames, or a speaker's own name,
which are that speaker, or any other name, a new speaker. Blank is none,
or, where two or more tiers set to `"sentences"` in a file have no speaker,
the tier's own name. So `{"speakers": {"value": {"Ana": "Ana López",
"words": "Ana López"}}}` renames Ana everywhere and puts the words of a
tier `words` with no speaker on her sentences, as `"words": "Ana"` does.
The items change with `roles`: `describe` again once the tiers are
assigned. A blank value for an item no longer offered, as `describe`
printed it before its tier was left out, is no answer.

Every annotation then has exactly one outcome. A value set to a field or to
words or morphemes climbs its ELAN links to the first sentence, word or
morpheme of the level it needs. Where its links reach none, it goes by its
own times: on the very times of a unit, to that unit, else over the middles
of two units, to none, else to the shortest unit holding its middle. A unit
holds the instants after its start up to and including its end. A
speaker's value goes only to that speaker's units where the speaker has
some. A value with no times of its own whose links reach no unit is not
imported. A sentence keeps its typed line where its words are found in it,
else it is made of its words, the line kept as a field. A sentence with no
words from a word tier gets its words from its text. A value too long for
a field is not imported. Each value not imported is counted with its
reason in the loss report (`notRead`, `notPlaced`), as are the tiers left
out (`tiersOff`). The one refusal: a file none of whose tiers is set to
`"sentences"`.

A TextGrid has no place to say a tier is a field, so our TextGrid export
writes a field's "@" as brackets: the field `Gloss@en` is the tier
`Gloss [en]`, and comes back as the field `Gloss [en]`. An "@" in a
speaker's name is written the same way.

FLEx texts whose paragraphs are in more than one writing system have one
choice more, `baselineWs`, the main writing system: the texts' other
spellings become orthographies, and a backup's headwords are read in it. Its
options show how many paragraphs are in each, with a sentence and a headword.
Its value is null until given, as `{"baselineWs": {"value": "qaa"}}`, and
`convert` refuses without it.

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
