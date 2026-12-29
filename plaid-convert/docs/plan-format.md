# Import plans

**Produced by:** `read`, `planNewProject` and `planBuiltDocument`, and every
importer of Plaid IGT · **Taken by:** `POST /api/v1/imports` on a Plaid server,
and by `validate`, `asStored` and `write` with no server (`view` reads what
`asStored` answers)

A plan is a plain object that describes a project, or an addition to one,
in the shape a Plaid server reads its own data back. Its `project` part is
shaped as `projects.get` answers, and each of its `documents` as
`documents.get(id, true)` answers, rows only. A server writes a plan in one
transaction, through the same checks its small routes make, and refuses the
whole of it or writes all of it.

**No version field.** A plan is the `/imports` body of the same Plaid
release. A plan made by one release of this package is meant for a server of
the same release, and `validate` states what that server takes.

## The shape at a glance

```
{
  project: {
    id,
    name?,                        // present: the project is made. Absent: it exists
    config?: {ns: {key: value}},  // only on a project the plan makes
    setConfig?: [Cell],           // cells, each written only if it holds `expected`
    textLayers?: [TextLayer],
    vocabs?: [Vocab],
    guidelines?: [Guideline],
  },
  deletedDocuments?: [documentId],
  documents?: [Document],

  // The client's own keys, never sent (see Client keys).
  media?, files?, warnings?, results?, rulesAfter?, commentSources?, knownItems?,
  review?, sources?, added?
}

Cell          = {namespace, key, value, expected?}
TextLayer     = {id, name?, config?, setConfig?, tokenLayers?: [TokenLayer],
                 tokenLayerOrder?: [tokenLayerId]}
TokenLayer    = {id, name?, overlapMode?, parentTokenLayer?, config?, setConfig?,
                 constraints?: {ns: [rule]}, spanLayers?: [SpanLayer]}
SpanLayer     = {id, name?, config?, setConfig?, constraints?,
                 relationLayers?: [RelationLayer]}
RelationLayer = {id, name?, config?, setConfig?, constraints?}

Document = {
  id, name, metadata?, freeName?,
  textLayers?: [{
    id,
    text?: {id, body, tokenEdges?, metadata?},
    tokenLayers?: [{
      id,
      tokens?: [{id, begin, end, precedence?, metadata?}],
      spanLayers?: [{
        id,
        spans?: [{id, tokens: [tokenId], value?, metadata?}],
        relationLayers?: [{id, relations?: [{id, source, target, value?, metadata?}]}],
      }],
    }],
  }],
  vocabLinks?: [{id, vocabItem, tokens: [tokenId], metadata?}],
  comments?: [Comment],
}

Vocab = {
  id, name?, link?: true, config?, setConfig?,
  items?: [{id, form, metadata?}],
  setItemMetadata?: [{id, metadata}],
  expected?: {timeModified},
  comments?: [Comment],
}
Comment   = {id, entityType, entityId, body, anchorLabel?}
Guideline = {id, title, body?, pinned?}
```

Every map is closed. A server refuses a key it does not name (400, "This
import names what core does not read"), and so does `validate`.

## Keys and casing

Keys are camelCase in a plan. The client sends them in kebab case
(`tokenLayers` as `token-layers`), except the contents of `metadata`,
`config` and `setConfig`, which go as written. A constraint rule's keys are
re-cased as the layer route's own `setConstraints` re-cases them.

A server's refusal names the part of the body it is about in `at`, in kebab
case (`documents[0].text-layers[0].token-layers[1].tokens`), with two
exceptions. A refusal of the body's shape (a key the schema does not name,
a value of the wrong type) has no `at` and names the path in its message,
and a broken layer rule, checked once at the end, has none.

## Ids

Every id is minted by the client, never by the server. An id a plan makes
is a UUIDv7 (RFC 9562, variant 2) whose time is from 2020-01-01 to one hour
after the server's clock, and no id is made twice in a plan. An id a plan
names without making (a layer, vocabulary, entry or document that exists)
is any UUID.

A server reads spans, relations and vocabulary links back in id order and
vocabulary entries in the order they were made, which is list order. A
UUIDv7 sorts by the time it was minted, so a planner mints the ids of each
list in the order the rows should be read back. Of two links on one token,
Plaid IGT shows the one with the larger id.

`read`, `planNewProject` and `planBuiltDocument` take `mint`, a function
answering a new id. Left out, it is a fresh UUIDv7 each call.
`sequentialIds(ms)` makes ids that repeat from run to run, for output that
is the same bytes each time.

## Made and named

A project, layer or vocabulary with a `name` is made by the plan. One
without a `name` exists already and is named by its id. A made one may take
`config`, its whole config, `{namespace: {key: value}}`. One that exists
takes `setConfig` instead: each cell is written only if it still holds
`expected` (null for a key that is absent), and the whole import is refused
with 409 when one does not. So a plan built from what was read of a project
is refused rather than merged when the project changed meanwhile.

A plan that makes its project names each of its layers by the ids it
mints. A document writes to a layer by naming that id, in a tree that
repeats the project's: a document's `textLayers[].id` is a text layer of
the project, and each `tokenLayers[].id` and `spanLayers[].id` under it a
layer of that kind under it. A layer a document names must be one the plan
makes or one the project has.

A parent layer is listed before its children, in the project and in each
document, since layers and rows are made in the order they are listed. A
text layer the plan makes may take `tokenLayerOrder`, every one of its
token layers once, when they should be read back in another order than the
one they are made in.

## Config

`config` is opaque to a server, and each namespace belongs to the app that
writes it. The `plaid` namespace holds what all apps share, and these keys
carry meaning:

| where                 | key                     | meaning                                                                                                                  |
| --------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| text and token layers | `plaid.role`            | the layer's part in the shared substrate: `baseline`, `sentence`, `word`, `syntactic-word`, `morpheme`, `time-alignment` |
| token layers          | `plaid.preserveOnSplit` | the metadata keys a token born of a split keeps                                                                          |
| the word layer        | `plaid.splitOnSpace`    | `true`: a space typed inside a word splits it, and two words whose space is deleted are joined                           |
| the word layer        | `plaid.ignoredTokens`   | `{type, whitelist, blacklist}`, the words the text's rules ignore                                                        |

The `igt` namespace is Plaid IGT's: the project's fields, orthographies,
tagsets and setup state, and on each span layer its `scope` (`Sentence`,
`Word` or `Morpheme`) and the field's settings. The Plaid IGT archive's
documentation (`plaid-igt/docs/native-format.md`, `schema`) lists them.
`planNewProject` writes them as Plaid IGT's setup does.

## Constraints

`constraints` is `{namespace: [rule]}` on a layer, each rule `{type, ...}`
of one of seven types: `max-in-degree`, `acyclic`, `same-ancestor`,
`single-span`, `value-set`, `coextensive` and `single-link`. On a layer the
plan makes, a server checks them once, after the last row of the request,
and refuses the request with 422 when its rows break one. On a layer that
exists, a server puts each namespace on it only if the layer holds none of
that namespace already (409 otherwise), and refuses the rules when the rows
it holds break them. Three rules are waived for rows an import writes (a
body sent in an operation group of kind `import`, see Sending a plan): a
value off a closed list (`value-set`), a span with more heads than
`max-in-degree` allows, and a cycle (`acyclic`). Sent otherwise, the same
rows are refused.

A rule the imported data may break is not put on a layer in the plan. It is
named in `rulesAfter` and put in force after the last request where the data
allows (see Client keys).

## Texts and offsets

`begin` and `end` count Unicode code points into the text's `body`, never
UTF-16 units: a character past U+FFFF is one. `end` is past the token's last
character. A server stores every string composed (NFC). It composes a text
except a character one of `tokenEdges` falls inside, so a mark that is a
token of its own keeps its place. Offsets are counted on the body as stored,
and a token edge inside a composed character is refused.

A document's tokens are listed with a parent layer's before its children's.
Under each layer's `overlapMode`:

- `partitioning`: the tokens tile the whole text, with no gap and no
  overlap. Only a layer with no parent may partition.
- `non-overlapping`: no two tokens of the layer overlap.
- `any`: tokens may overlap.

A token of a layer with a parent lies inside one token of the parent layer.
A token may be zero-width (`begin` equal to `end`) only on a layer that
neither partitions nor has a parent. `precedence` orders tokens that share
a place. A span's `tokens` are tokens of its token layer in this
document, and a relation's `source` and `target` are spans of its span
layer.

## Metadata

`metadata` is a map a server stores as given and never reads. Its keys are
at most 200 characters, not blank, with no control character. A map is at
most 10 levels deep, 500 keys in all, 10,240 characters in a string value
and 1 MB as JSON. Metadata may name ids this plan makes (an entry's
`parent`, a token in `examples`), whichever request makes them.

These keys carry meaning for the apps:

| on                              | key                                             | meaning                                                                                                                                  |
| ------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| word tokens                     | `orthog:<name>`                                 | the word in orthography `<name>`                                                                                                         |
| morpheme tokens                 | `form`, `morphType`                             | the morpheme's form and type                                                                                                             |
| time-alignment tokens           | `timeBegin`, `timeEnd`, `speaker`               | the segment's times, in seconds, and its speaker                                                                                         |
| spans, relations, links, tokens | `prov`, `provSource`, `provConfirmed`           | provenance: absent for a person's work, `inferred` or `contributed` with its source, `provConfirmed: true` once verified                 |
| vocabulary entries              | `parent`, `senseOrder`, `homograph`, `examples` | the entry a sense is under, its order among its siblings, an entry's order among those spelled alike, and examples (`{document, token}`) |

## The IGT substrate

Plaid IGT reads a project through the layers' roles, never their names.
A project it sets up (`planNewProject`) holds:

- one text layer, role `baseline`, whose text is the document's body,
- `sentence`, a partitioning token layer with no parent,
- `word`, non-overlapping, under `sentence`, with the rule `single-link`,
- `morpheme`, overlap `any`, under `word`, with the rules `coextensive` and
  `single-link`: each morpheme token spans its whole word, and the
  morphemes of a word are ordered by `precedence` from 1,
- `time-alignment`, non-overlapping, with no parent,
- a span layer for each field, under the layer of its scope, a field's value
  being one span on one token.

A word with no morpheme rows was never segmented. A document with an empty
body has no text and nothing under it. Other apps' layers sit beside these
as ordinary layers, each with its own config and rules.

## Documents

A document has a `name`, refused when blank or when another document of the
project holds it (compared case-folded as core folds). With `freeName:
true`, a server takes the first free name of the form "name (2)" instead.
`deletedDocuments` names documents of the project to delete before any
document is written, the way a re-import replaces one. A plan that makes
its project deletes nothing.

A document may list a layer twice at one level, and a server writes the
rows of each entry, but it takes one text for a text layer: a second
`text` on the same text layer is refused with 409.

## Vocabularies and links

A vocabulary with a `name` is made in the project, its `items` made in list
order. Entries spelled alike are numbered by that order. One that is the
project's already takes `items` to add, `setItemMetadata` (each key set on
an entry that exists), `setConfig`, and `expected: {timeModified}`, the time
`vocabLayers.get` gave: any change to the vocabulary since then refuses the
import with 409. A vocabulary of another project is borrowed with `link:
true` and takes `items`, `setConfig` and `expected`, each checked against
that project's rights. It takes no `config` and no `comments`.

`vocabLinks` is one flat list per document. A link's `tokens` are the
document's, and `vocabItem` is any entry the sender may read: one this plan
makes, the project's, or a borrowed vocabulary's.

## Comments and guidelines

A document's `comments` are about the document or one of its own rows
(`entityType` `document`, `text`, `token`, `span` or `relation`), and a
vocabulary's about its entries (`vocab-item`). A body is at most 10,000
characters, and `anchorLabel`, the text a comment is shown against, at most 200. The author is whoever sends the import and the time is when it lands.
A guideline has a title of at most 100 characters and a body of at most
20,000, made in list order.

## Client keys

These keys are the client's and are never sent. Plaid IGT's import screens
act on them:

| key              | meaning                                                                                                   |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| `media`          | recordings to upload after the documents, `[{documentId, name, file?, prepare?, load?, ...}]`             |
| `files`          | files of the project's own to upload after the recordings, `[{id, name, type, bytes?, load?}]`            |
| `warnings`       | what planning found, `[{text, document}]`                                                                 |
| `rulesAfter`     | rules put in force after the last request: `{igt: {repair}, other: [{kind, layerId, name, constraints}]}` |
| `results`        | counts written on the import record, `entriesAdded` among them                                            |
| `commentSources` | each comment's original author and times, for a reader with no server                                     |
| `knownItems`     | the entries the plan's links name and do not make                                                         |
| `sources`        | the source file of each planned document, in the order of `documents`                                     |
| `added`          | the fields and orthographies an addition makes on a project that exists                                   |
| `review`         | what an import screen shows beside what it writes                                                         |

## Sending a plan

A plan is sent as the body of `POST /api/v1/imports`, with only the keys
`project`, `deletedDocuments` and `documents`, in an operation group of kind
`import` (`?group-kind=import`, which the client's
`withOperation(message, fn, {kind: 'import'})` adds). The server answers 201
with the project's id and each document's id and stored name, or refuses
the whole request and writes nothing.

One request is at most `import-body-bytes` of JSON, 16 MB, which a server
publishes in `/api/v1/info`. Plaid IGT's sender sends a plan as several
requests: the project part with the first document, then each further
document as `{project: {id}, documents: [next]}`, each a transaction of its
own. It refuses, before sending anything, a document whose request would
pass nine tenths of the cap. After the last request it puts the rules of
`rulesAfter` in force, uploads the recordings of `media`, each under
`storedName` where the plan gives one, and then the project's own `files`, one at
a time, each under its planned id.

## Limits

A name is at most 500 UTF-16 units, and a string a server stores holds no
NUL and no unpaired surrogate. The limits of metadata, comments and
guidelines are in their sections above.

## Validation

`validate(plan, {snapshot, limits, now})` answers `{problems: [{at,
message, values}], unchecked: [{message, values}]}`. `problems` is what a
server would refuse in the plan sent as one body, as an import, and
`unchecked` what validate did not check for this plan, empty whenever
`problems` is not. Both empty means validate found nothing to refuse and
left nothing unchecked, not that a server will take the plan: what only
the server holds is below.

`at` is in the server's path form. A server names a bulk write without the
row (`...tokens`), so its `at`, when it gives one, is the same as or the
start of `validate`'s. A broken layer rule is at the document for
`validate`. A refusal found by reading the plan as a server stores it is the
server's own sentence, in English.

It checks every key and type above, every id, references within the plan,
the order of layers and rows, and `config` only on what the plan makes.
Given `now`, it dates each id. Given `limits.importBodyBytes`, it measures
the body as one request. Given `snapshot` (`{project, documents,
vocabularies, tokenLayers}`, as `asStored` answers or as the client reads a
project with its token layers), it checks the layers and vocabularies the
plan names without making, the documents it deletes, the names of the
documents it adds, and each `expected`.

It then reads the plan as a server would store it and gives the first
refusal: names, metadata and text limits, offsets, overlap and nesting, the
seven rules (three of them waived, as for an import), document names,
comments and guidelines. A plan that adds to a project is read on the
project as `snapshot` holds it, and with no snapshot that holds its
documents and token layers, only its shape is checked and `unchecked` says
so. Rules it declares on a layer that exists are not read against what the
layer holds, and `unchecked` says so. A vocabulary
the plan does not make is read as one holding the entries the plan adds to
it and the entries its links name, and `unchecked` says that whether they
exist was not checked.

It cannot know what only the server holds: who may write what, ids used on
the server already, a dictionary address another vocabulary holds, what
changed since `snapshot` was read, and characters newer than the Unicode
tables of the server's Java or of the JavaScript engine. It is stricter
than a server in two places no planner reaches: a link whose tokens are
another document's, and a relation whose spans are.
