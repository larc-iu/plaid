# Plaid IGT JSON — the native export format

**Format id:** `plaid-igt` · **Current version:** 1 · **Produced by:** the Export wizard's
"Plaid IGT JSON (lossless .zip archive)" format · **Serializer:** `src/export/nativeJson.js`

Plaid IGT JSON is a lossless archive of an IGT project, expressed in IGT terms —
sentences > words > morphemes, annotation fields by scope, orthographies, lexicon
items and links, time alignment, and provenance — rather than as a dump of the
underlying substrate (layers/tokens/spans). It is designed for archival and for
re-import (Projects → New Project → "Import a Plaid IGT archive").

**What "lossless" covers.** The archive captures the IGT substrate: the baseline
text layer, the role-tagged sentence/word/morpheme/time-alignment token layers,
every span layer attached to them (scoped or not), the linked vocabularies, and
the project's IGT configuration. It also carries, without understanding it,
everything other Plaid apps sharing the project keep on the baseline text layer:
their token, span and relation layers with their config, the tokens, spans and
relations on them, and their project config (see Other apps' layers). It does
NOT capture additional text layers or anything on them, users or permissions
(the review lists in the project's `plaid` namespace, which name users, among
them), or document history. Comments ride along as a faithful record (author,
body, both timestamps), but re-import cannot restore their authorship. See
Comments.

## Versioning policy

- `formatVersion` (integer, in `project.json`) governs the whole archive.
- **Breaking** changes — key renames, semantic changes, removed guarantees — bump it.
- **Additive** optional keys do NOT bump it. Consumers must ignore unknown keys.
- Version 1 is frozen by this document.

## Archive layout

```
project.json                 manifest + project identity + IGT schema + layer-id map
vocabularies/<name>.json     one per project vocabulary
documents/<name>.json        one per exported document
media/<name>.<ext>           embedded document media (optional, default on)
files/<name>.<ext>           the project's other files (with the media, whole-project exports only)
```

The export is **always a zip**, even when a single document is exported: document
files reference vocabulary items by id, the schema in `project.json` is needed to
interpret field and orthography names, and media needs a container. Filenames are
sanitized display labels, deduplicated with ` (2)` suffixes — **ids are identity,
names are labels**; the manifest in `project.json` maps ids to archive paths.
Media file extensions come from the served content type (the server's `mediaUrl`
is a bare endpoint path with no filename); extensions matter on re-import, where
the upload's media type is validated from its filename.
A path in `files/` keeps the ending of the file's name.

## Global conventions

- Keys are camelCase; user-defined field/orthography names appear verbatim as object keys.
- A `metadata` key is **omitted when empty** (absent = `{}`).
- All character offsets are **Unicode code points** into the owning document's `baseline.body`.
- All times are **seconds** (floats).
- Every id in the archive is a **correlation key**, not a value to write back: a
  re-importer creates fresh entities and maps old ids to new ones. That includes
  an id another app keeps inside metadata (see References in metadata).
- A document's `id` is required and unique within the archive, so a reader
  refuses an archive in which one is missing or repeated.

## project.json

| key | meaning |
|---|---|
| `format`, `formatVersion` | `"plaid-igt"`, integer version |
| `exportedAt` | ISO timestamp of the export |
| `asOf` | ISO timestamp when this is a historical (time-travel) export, else `null` |
| `project` | `{id, name, igt}` of the source project. `igt` says whether this app set the project up (it holds `config.igt`). An import of an archive whose `igt` is false runs none of igt's setup: it makes the project, its baseline text layer and the shared token layers the archive names, each with its role, and writes no igt config, field or rule, so a project only plaid-ud or plaid-umr set up comes back with exactly its own layers and config. An archive without the key is taken for igt's |
| `schema.orthographies` | `[{name}]` — non-baseline orthographies on the word layer |
| `schema.fields` | `{sentence, word, morpheme}` → `[{name, tagset?, lang?, lexiconField?, sentenceRole?, language?, inList?, trainModel?}]` annotation fields by scope. `tagset` names the tagset governing the field, and is absent when none does; `lang` is the writing system the field records its values are in (`config.igt.lang`), absent when it records none. `lexiconField` is the lexicon entry field the field pairs with (`config.igt.lexiconField`), null when none. An import gives a field whose record lacks the key the Lexicon field its name proposes, as setup does. `sentenceRole`, on sentence fields only, is what the field holds (`config.igt.sentenceRole`: `translation`, `literalTranslation` or `note`), null when none, and a sentence field whose record lacks the key gets the role its name proposes. `language`, on sentence fields only, is the translation language a person confirmed for trained models (`config.igt.language`, a BCP 47 tag), absent when none, and an import never proposes one. `inList` is `true` when the document list shows the field's progress (`config.igt.inList`), absent when it does not. `trainModel` is `true` when the field is switched on for model training (its layer id in the project's `config.igt.trainedModels.fields`), absent when it is not, and an import switches the field it makes on by its new id |
| `schema.ignoredTokens` | the word layer's ignored-token config as stored (`config.plaid.ignoredTokens`, `{type, whitelist, blacklist}`, a list it lacks left out: `type` is `'unicodePunctuation'` or `'blacklist'` and names the list in force, and the other list is kept for switching back), or `null` |
| `schema.documentMetadata` | `[{name, tagset?, inList?}]` enabled document metadata fields (`inList: true` on one shown as a column of the document list), or `[]` |
| `schema.autoAnalysis` | the project's stored auto-analysis config, `null` when unset |
| `schema.tagsets` | the project's tagsets, `{name: {delimiters, mode, values}}`, `null` when unset |
| `schema.languages` | the project's `{object, meta}` language identity, `null` when unset |
| `schema.speakers` | the project's known speaker labels, `null` when unset |
| `schema.serviceDefaults` | the project's stored service defaults, `null` when unset |
| `schema.compose` | the project's own backslash compose codes, `{codes: [{code, char, description?}]}`, `null` when unset. These layer over the built-in codes, so only the project's own are carried |
| `schema.exportPresets` | the project's saved export presets (stored under config key `export`), `null` when unset |
| `schema.trainSpeechModel` | `true` when the time-alignment layer is switched on for speech-to-text model training (its layer id in `config.igt.trainedModels.fields`), absent when it is not. An import switches on the time-alignment layer it makes, by its new id. Copy project drops it |
| `schema.sentenceLinks` | `{labels: [string]}`: the labels a link between two sentences may take, in the project's order (`config.igt.labels` on the sentence-links relation layer), `null` for a project without the sentence-link layers. See Sentence links |
| `layers` | substrate layer ids (`baselineText`, `sentence`, `word`, `morpheme`, `timeAlignment`, `spanLayers: [{id, name, scope}]`) — **informative only**, for debugging and correlation |
| `layers.names` | what this app's layers are called, by the same keys, `null` for a layer the project lacks. A re-importer renames the layers setup made to these, since a project another app set up first names them its own way |
| `layers.tokenLayerOrder` | every token layer on the baseline text in the project's order, `{role}` for this app's and `{id}` (an `otherLayers.tokenLayers` id) for another app's. A re-importer shifts the layers into this order once they all exist |
| `otherConfig` | every project config namespace other than `igt`, verbatim, `plaid` without its `review` key, `{}` when there is none. See Other apps' layers |
| `otherLayers` | `{config, spanLayers, tokenLayers}`: other apps' layers and settings on the baseline text layer. See Other apps' layers |
| `documents` | manifest: `[{id, name, file, mediaFile, mediaName?, trainModelSide?}]` (`mediaFile` null when no media was embedded). `mediaName` is the name the project keeps the recording under, present only with an embedded recording. An import gives the recording that name, and without the key it is named after its file in the archive. `trainModelSide` is `train` or `held-out` when a maintainer put the document on that side of the model trainer's split (`config.igt.trainedModelsSplit`), absent when it is automatic. An import writes it back by the new document id. The trainer's status (`config.igt.trainedModelsStatus`) is not carried, since its models stay on the server |
| `vocabularies` | manifest: `[{id, name, file}]` |
| `files` | `[{id, name, type, file}]`: the files the project holds that are no document's recording, in the order of their names, `file` the path of the bytes in the archive. **Omitted when there are none**, when media is left out, and from an export of chosen documents or of a past state. See Project files |

## Project files

A file of the project (`files.list`) is either a document's recording, which is
`mediaFile` and `mediaName` on that document's row, or a file of its own, which is
a row of `files`. Two files may share a name, and each has its own path. Who added
a file and when are not in the archive: after an import they are the importer and
the time of the import.

A reader treats the list by fixed rules:

- `file` is only looked up among the archive's entries. A row whose path is not
  there (`../notes.txt`, or an entry somebody deleted) is left out with a warning
  that names it. An entry under `files/` that no row lists is ignored.
- A name is kept as the server keeps an upload's: the part after the last `/` or
  `\`, composed (NFC), each control character `_`. A row with no name takes the name
  of its path.
- `type` is informative: a server works a file's type out again from its bytes and
  its name.

## vocabularies/*.json

```jsonc
{ "id": "…", "name": "Lexicon",
  "fields": [{ "name": "morphType", "inline": false, "role": null },
             { "name": "gloss", "inline": true, "role": "gloss" },
             { "name": "pos", "inline": true, "tagset": "POS", "role": "pos" },
             { "name": "variantOf", "inline": false, "type": "item", "many": true,
               "scope": "entry" }, …],
  "tagsets": { "POS": { "delimiters": "", "mode": "closed", "values": [{ "value": "n" }, …] } },
  "items":  [{ "id": "…", "form": "perro", "metadata": { "gloss": "dog", … } }, …],
  "comments": [{ "id": "…", "anchor": { "type": "vocab-item", "id": "…" }, … }] }
```

- `fields` is the field list as the vocabulary stores it (`config.igt.fields`), in
  its order, and `null` when the vocabulary lists none. The built-in fields the
  editor shows whether listed or not (morphType, gloss) are not added, so an
  import writes back exactly the list that was there, or none. A field's `tagset`
  names one of the vocabulary's own tagsets and is absent when none governs it;
  `lang` (a FLEx custom field's writing system) is likewise present only when set.
  A field that refers to entries is `type: "item"` (its values are ids of other
  entries in the SAME vocabulary), `many: true` (a list of them rather than one),
  and `scope` is `"entry"` (shown on a headword, not on its senses) or `"sense"`,
  each written only when stored. `role` (`gloss`,
  `definition`, `pos` or `status`) says what the field's values are, and is always
  written, `null` for none. On import a field whose record lacks the key is given
  the role its name proposes, since the import makes the field.
- `tagsets` is the vocabulary's own tagset map, the same shape as the project's
  `schema.tagsets`, `null` when it has none. A vocabulary carries its own because it
  is shared across projects. On import the map replaces the new vocabulary's
  whole, so a seeded list the archive's fields do not use does not linger.
- `config`, when present, holds every config namespace on the vocabulary other than
  `igt`, verbatim (`{ "dict": { "title": …, "slug": … } }` is plaid-dict's publication
  record). Each key is written back as it was, so a dictionary is still one after a
  round trip.
- Item `metadata` is exported wholesale (custom fields, FLEx guids, examples, …).
  Nine of its keys are structure rather than fields, never editable as one
  (`RESERVED_ITEM_KEYS` in vocabFields.js): `form`, `parent`, `senseOrder`,
  `homograph`, `examples`, `flexEntry`, `flexSense`, and the two import stamps
  `cldfEntry` and `nativeImportId`. The importer writes `nativeImportId` itself,
  and the exporter leaves it out, since it is a stamp rather than data.
  `parent` and `examples` hold ids, as does every `type: "item"` field, and the importer
  REWRITES all three, since every id in the archive is replaced on the way in:
  `parent` (the entry this one is a sense of), that field's value, and each
  entry of `examples`,
  which is either `{document, token}` (a sentence promoted from a corpus) or
  `{text, translation}` (an example a FLEx import carried in, left alone).
  `senseOrder` and `homograph` are ordinals rather than ids and travel as they
  are, though `senseOrder` is dropped alongside a `parent` that did not survive.
  `flexEntry` and `flexSense` are FLEx's own guids and mean nothing here.
  The rewrite is a LAST pass, after every document has been created, and a
  reference whose target is not in the archive is dropped and counted in the
  import's warnings.
- **Items keep the order the server returned them in, and that order is
  contractual.** It is creation order, which is what homonym subscripts
  (form₁, form₂, …) are numbered by, so a re-importer must recreate items **in
  array order** to preserve them.
- **Never re-sort items by id.** An earlier version of this spec claimed UUIDv7
  ids encode creation order. They do so only across MILLISECONDS, and a bulk
  write puts thousands of items inside a single millisecond where the remainder
  of the id is random. Sorting by id was measured shuffling a 4,591-item lexicon
  down to 9 items still in place, so every export/import cycle permuted the
  whole vocabulary (fixed 2026-08-31).
- `comments` — the comments on the vocabulary's entries, the same node shape as a
  document's (see Comments) with `anchor.type` always `vocab-item`; **omitted
  entirely when there are none**.

## documents/*.json

Top level: `id`, `name`, `version` (debugging only), `mediaFile` (archive path or
null), `metadata` (**the raw document metadata, wholesale** — including keys not in
`schema.documentMetadata`, e.g. `flexImported` — except the marks an import
leaves, `importSource` and `importDone`, which are left out), `baseline` (`{textId, body, metadata?}`,
where `textId` is null when the document has no text row and set for a text whose
body is empty),
`sentences`, `alignment`, three completeness sections (below), `sentenceLinks` when the
document holds a link between two of its sentences (see Sentence links), and
`otherLayers` when the document holds anything of another app's (see Other apps'
layers).

The document metadata is one flat map with no namespaces, and every key in it is
carried, whichever app wrote it. The baseline text's own `metadata` is carried the
same way.

### Sentences, words, morphemes

```jsonc
{ "id": "…", "begin": 0, "end": 14, "metadata": { … },
  "fields": { "Translation": { "id": "<spanId>", "value": "…", "metadata": { "prov": "…" } } },
  "words": [{
    "id": "…", "begin": 0, "end": 6, "text": "perros",
    "orthographies": { "Translit": "…" },
    "metadata": { … },
    "fields": { "POS": { "id": "…", "value": "NOUN" } },
    "vocab": { "linkId": "…", "vocabId": "…", "itemId": "…", "metadata": { … } },
    "morphemes": [{
      "id": "…", "begin": 0, "end": 6, "precedence": 1, "text": "perros",
      "form": "perro", "morphType": "stem",
      "metadata": { … }, "fields": { … }, "vocab": { … } }] }] }
```

- `text` is the surface slice — informative; `baseline.body` + offsets are authoritative.
- **Morphemes are full-width**: they share their word's extent and are ordered by
  1-based `precedence`; the segment text lives in `form`.
- **`precedence`** is written on a sentence, word, morpheme or segment only when
  the stored token has one, and a re-importer writes it only when present. A
  morpheme without one is read as 1 by the editor, but it is stored as unset
  and comes back unset.
- **`form` present-vs-absent matters**: the key is omitted when the morpheme has no
  stored form (display falls back to the surface text); `"form": ""` means a stored,
  deliberately empty form. `morphType` is likewise omitted when absent.
- **Field entries** are `{id, value, metadata?}`. The span id makes provenance
  round-trippable, and identifies multi-token spans: entries sharing one span id
  across several tokens denote a **single** span over the union of those tokens — a
  re-importer creates it once, with all token ids. When an `extraSpans` record
  carries the same id as field entries, the `extraSpans` record is
  **authoritative** (it holds the span's complete token list — e.g. a span that
  also reaches a token outside the tree); the field entries are then display
  duplicates and must not produce a second span. Fields with no annotation are
  simply absent (no `null` placeholders).
- **Orthography lifting**: for each configured orthography `N`, the token-metadata
  key `orthog:<N>` is moved to `orthographies[N]`. An orthography with no stored
  key is absent (unset ≠ `""`). Unconfigured `orthog:*` keys stay in `metadata`.
  Re-import: token metadata = `metadata` ∪ the reconstituted `orthog:<N>` keys.
- **Word times**: a word's time on the recording is the `timing` key of its `metadata`,
  `{"begin": 12.41, "end": 12.87, "of": "palan"}`, with the provenance keys of the time
  inside it. `begin` and `end` are seconds, and `of` is the word's text when the time was
  set. A time whose `of` is not the word's `text` (compared in NFC) is out of date: it is
  archived as stored, and a reader must not use it as the word's time.
- **Vocab links**: a link is inlined as `vocab` iff it targets exactly that one
  token, carries an item, and is the LAST such link for the token — matching
  what the editor displays when data holds several links on one token. All other
  links (multi-token, item-less, displaced earlier links, and links whose token
  is not in the tree) are in `extraVocabLinks`. `metadata` is the full raw link
  metadata (see Provenance).

### alignment

```jsonc
[{ "id": "…", "begin": 0, "end": 14, "timeBegin": 1.25, "timeEnd": 3.5, "metadata": { … } }]
```

Time-alignment spans: character extent over the baseline plus times in seconds.
Alignment extents are independent of the sentence partition. Residual alignment
token metadata (anything besides `timeBegin`/`timeEnd`) rides in `metadata`.
`timeBegin`/`timeEnd` are omitted when the stored token lacks them, and a
re-importer writes only the ones present.

### Completeness sections

Everything in the project that the sentence tree cannot express, so the archive is
lossless even for unusual data:

- `extraVocabLinks` — `[{id, vocabId, itemId, tokens, metadata?}]`: every link
  not inlined in the tree — multi-token links, displaced or item-less links,
  and links on tokens outside the tree (orphan, sentence, alignment).
- `extraSpans` — `[{id, layer: {id, name, scope}, tokens, value, metadata?}]`:
  duplicate spans (beyond the first per layer+token), spans on layers with
  no/unknown scope (including span layers on the time-alignment layer), and the
  authoritative full records of tree spans whose membership reaches a non-tree
  token. `layer.id` is the source layer id (correlation); re-importers resolve
  the layer by scope+name.
- `orphanTokens` — `[{layer, id, begin, end, precedence?, metadata}]`: tokens
  outside every sentence extent, or morphemes matching no word extent. Metadata is
  raw here (no orthography/form lifting).
- `comments` — `[{id, anchor: {type, id}, anchorLabel, author: {id, name}, body,
  createdAt, updatedAt}]`, **omitted entirely when the document has none**. See
  Comments below.

## Sentence links

A sentence link says that one sentence of a document is, for example, an
ungrammatical form or a paraphrase of another sentence of the same document. A
document file lists them by sentence id:

```json
"sentenceLinks": [
  {"id": "0195a3c1-…", "source": "0195a3b0-…", "target": "0195a3af-…",
   "label": "ungrammatical form of"}
]
```

- `source` and `target` are the ids of two of the document's sentences in
  `sentences` (correlation keys, like every id here). The link reads from the
  source to the target: the source sentence is an ungrammatical form of the
  target.
- `label` is the relation's value, one of `schema.sentenceLinks.labels` when the
  project's rule held it, carried as stored either way. `metadata` is present
  when the relation holds any.
- The key is absent when the document holds no link.

In the project, each link is a relation in the relation layer marked
`config.igt.sentenceLinks = "links"`, between two spans of the span layer marked
`config.igt.sentenceLinks = "ends"` on the sentence token layer, one span on each
linked sentence. The archive carries the links, not the spans, and a span on a
sentence that holds no link is not carried. Neither layer is a field, so neither
appears in `schema.fields`, `extraSpans` or `otherLayers`.

On import, the project the archive is planned into holds both layers, as every
new project does, with `schema.sentenceLinks.labels` as their list and the rule
that holds the links to it. A link keeps its label when the list lacks it, since
an import's values are exempt from the rule, and the list stays the archive's.
An archive from before the key gets the default labels, and `null`
makes neither layer, so a link in such an archive is skipped and counted in a
warning.

Each document's links are planned with its sentences: a span on each linked
sentence, one per sentence, then the relations. A link naming a sentence the
document does not hold is skipped and counted in a warning.

## Other apps' layers

Several Plaid apps can share one project. Each finds the shared layers by their role
(`config.plaid.role`) and keeps its own layers and settings under its own config
namespace. This app owns the baseline text layer, the four role-tagged token layers
on it (the first layer found for each role), and the annotation fields on those.
Everything else on the baseline text layer belongs to some other app, and the
archive carries it as plain Plaid data without knowing which app that is or what
any of it means. Config is written back key by key exactly as it was, so the app
that owns a layer finds it again by whatever it looks for.

### In project.json

```jsonc
"otherConfig": { "<namespace>": { "<key>": … } },
"otherLayers": {
  "config": { "baseline": { "<namespace>": { … } }, "word": { … } },
  "spanLayers": [{ "id": "…", "tokenLayer": "word", "scope": null, "name": "…",
                   "config": { … }, "relationLayers": [{ "id": "…", "name": "…", "config": { … } }] }],
  "tokenLayers": [{ "id": "…", "name": "…", "overlapMode": "any", "parent": null,
                    "config": { … },
                    "spanLayers": [{ "id": "…", "name": "…", "config": { … },
                                     "relationLayers": [{ "id": "…", "name": "…", "config": { … } }] }] }]
}
```

- `otherConfig` holds every project config namespace other than `igt` (this app's
  own, carried in `schema`). `plaid` goes without `review` (whose work is
  reviewed, which names users) and without `research` (the telemetry opt-in,
  consent that belongs to the project where the collection happens): `tartan`
  is carried.
- `otherLayers.config` holds what this app's own text and token layers keep under
  namespaces other than `igt`, keyed by role (`baseline`, `sentence`, `word`,
  `morpheme`, `time-alignment`), `plaid` without `role` and without
  `ignoredTokens`, which is `schema.ignoredTokens` (a word layer's `splitOnSpace`
  and `preserveOnSplit` are carried). Project setup writes `igt`, the roles and
  the ignored-tokens rule itself, and the import does not write a `plaid.review`, a
  `plaid.research` or a `plaid.role` an archive names.
- `otherLayers.spanLayers` lists the span layers on this app's own token layers
  that are no annotation field (`scope` null), and any field that carries relation
  layers or config in another namespace (`scope` set). `tokenLayer` is the role of
  the token layer it sits on. `config` holds every namespace but `igt`. The spans
  on these layers are in each document's `extraSpans` (a field's are in the tree),
  so only the layer, its config and its relation layers are described here.
- `otherLayers.tokenLayers` lists every other token layer on the baseline text
  layer, **each after the layer it is nested in**. `overlapMode` is `any`,
  `non-overlapping` or `partitioning`. `parent` is `null` for a root layer,
  `{role}` when the parent is one of this app's token layers, and `{id}` when it is
  another layer in this list. `config` is verbatim, `plaid` included.
- A relation layer is `{id, name, config}`, its config verbatim, and hangs on the
  span layer whose `relationLayers` it is in.
- `constraints`, on any layer described here, holds the layer rules it keeps
  (plaid-core's layer constraints) as `{"<namespace>": [rule, …]}`, every namespace
  but `igt`, and is absent when it keeps none. `otherLayers.constraints` holds the
  same for this app's own token layers, keyed by role. A rule names a layer by its
  id here. The import declares each layer's rules again once every document is in,
  with each archive layer id in a rule replaced by the id of the layer made for it.
  A rule the imported data breaks is left out, and the import warns.
- Every `id` is the source layer's, a correlation key the document files use.

### In a document file

```jsonc
"otherLayers": {
  "tokens":    [{ "layer": "<token layer id>",
                  "tokens": [{ "id", "begin", "end", "precedence"?, "metadata"? }] }],
  "spans":     [{ "layer": "<span layer id>",
                  "spans": [{ "id", "tokens", "value", "metadata"? }] }],
  "relations": [{ "layer": "<relation layer id>",
                  "relations": [{ "id", "source", "target", "value", "metadata"? }] }]
}
```

- Each entry names its layer by the id `project.json` describes it under. Ids
  are values here as everywhere else in the archive, never object keys.
- `tokens` holds the tokens of the layers in `otherLayers.tokenLayers`, as the
  server holds them, layers parents first. A zero-width token (`begin` equal to
  `end`) stays one. `precedence` is omitted when unset.
- `spans` holds the spans of the span layers on those token layers. A span's
  `tokens` are ids from its own layer's entry in `tokens`.
- `relations` holds the relations of **every** relation layer, whichever span layer
  it hangs on. `source` and `target` are span ids from `spans`, from `extraSpans`,
  or from a field entry in the tree.
- Only layers holding something are listed, and the key is omitted entirely when a
  document holds nothing of another app's.

## Comments

Comments (discussion anchored to an entity, not annotation of it) are the one
part of the archive that records a PERSON rather than a piece of language, and
they behave unlike everything else here.

- `anchor.type` is one of `document`, `text`, `token`, `span`, `relation` in a
  document file and `vocab-item` in a vocabulary file, the anchor types this
  archive can represent. `anchor.id` always names a node in the same file, which
  for a token, span or relation may be one in `otherLayers`.
- **A comment whose anchor is not in the file is dropped at export**, counted in
  one warning per file. A comment outlives its anchor on the server, so a
  project holds comments on deleted words, annotations and entries. A project
  can also hold entities this archive does not carry (anything on a text layer
  other than the baseline). A re-importer would have nothing to hang either on,
  and the server refuses a comment on a missing anchor, so the archive does not
  pretend to carry them. The importer still
  skips, with a warning, any comment whose anchor it cannot resolve (an archive
  edited by hand).
- `author.id` is the user's id, which **is their email address**. `author.name`
  is their display name at export time, or `null` — a label, since display names
  change and the id is the identity. An archive therefore contains personal data
  even when the linguistic content is public.
- `createdAt` / `updatedAt` are the server's own timestamps. A comment is
  "edited" iff they differ.
- `anchorLabel` is the caption the comment was posted with (what it is about,
  in words: "Gloss of ktab, sentence 4"), or `null`. It is what the comment
  shows once its anchor is gone, so it is carried and re-posted verbatim.
- **A historical (`asOf`) export omits comments entirely.** They are unaudited
  (`plaid.sql.comment`), so there is no state at `asOf` to read; today's comments
  in a time-travelled archive would carry today's dates and could anchor to
  entities that did not yet exist.
- **A historical (`asOf`) export carries the project and its vocabularies as
  they were at `asOf`**, like its documents. A vocabulary taken off the project
  since that the person can no longer read is left out, and the export says so.

### Attribution does not survive re-import

`plaid.sql.comment/create!` stamps `author_id` from the authenticated caller and
both timestamps from the clock, with no override, so that nobody — maintainers
and admins included — can put words in another user's mouth. An importer is
therefore unable to restore either.

Every imported comment is consequently authored by whoever ran the import and
dated then. The original attribution survives only as a Markdown blockquote the
importer prepends to the body:

```
> Imported from an archive. Originally posted by Ada Lovelace <ada@example.com> on 2026-08-14.

<the original body, untouched>
```

A comment whose body already opens with such a note, written by an earlier
import, is posted as it is and gains no second one, so the first author and date
survive every export and import cycle (ruled 2026-10-24). A comment close enough to the server's
10,000-character ceiling that the note would breach it is imported unchanged
rather than truncated, and the import reports how many.

## Provenance

The cross-app provenance convention rides verbatim in span and link `metadata`:
`prov` (`inferred` or `contributed`), `provSource`, `provConfirmed` (plus
`provProb`/`provDetail` where present). Absent provenance keys mean a verifier
entered it. The exporter never rewrites these. Whose work is reviewed
(`config.plaid.review`) names users, so it goes with permissions: not archived.

## Re-import contract

Implemented by `src/import/native/plan.js` (UI: Projects → New Project →
"Import a Plaid IGT archive"), which plans the whole project with nothing
written, every new id minted up front, and sends it to core's `POST /imports`,
the project with the first document and each later document in a request of
its own. The steps below are what the plan holds, in the order core writes
it. Since every id is known before anything is written, each reference in
metadata is written as the new id the first time, and what steps 3 and 4 say
is "corrected" or "written again" is written once, already corrected.

1. Project setup from `schema` (orthographies, fields by scope, document
   metadata; one vocabulary per `vocabularies/*.json`, each made as a vocabulary
   of the new project, one the exported project linked from another project
   included), then `ignoredTokens` on the
   word layer exactly as the archive stores it (none when it is null), then the stored
   project config the wizard does not cover, written verbatim: `autoAnalysis`,
   `tagsets`, `languages`, `speakers`, `serviceDefaults`, `compose`, `export`, and
   `documentMetadata` again (the wizard creates it as bare `{name}` rows, so the
   archive's version is written over it to restore each field's `tagset`).
   Each governed field's `tagset` is then set on its own span layer. Then other
   apps' settings and layers (see Other apps' layers), once for the project:
   `otherConfig` key by key with `projects.setConfig`, `otherLayers.config` on this
   app's own layers by role, each `otherLayers.spanLayers` entry found (a field, by
   scope and name) or made on its token layer, and each `otherLayers.tokenLayers`
   entry made in list order with its overlap mode and its parent (a role resolved
   to the new project's layer, an id to the layer made for it earlier), then its
   span layers, then the relation layers on any of these. Config goes back key by
   key with `setConfig`. A layer whose parent cannot be resolved is skipped with a
   warning, and so is everything nested in it.
2. Per vocabulary: write `fields` (with each `tagset`/`lang`, `type`/`many`/
   `scope` and `role`) and `tagsets`, or for `fields: null` remove the field list
   and tagsets setup seeded, then create items **in array order**, mapping old item
   ids to new. Item
   metadata is written as it stands here, ids and all, and corrected in step 4.
   The importer stamps each created item's metadata with `nativeImportId` (the
   archive item id) as provenance, unless the metadata is at core's key cap
   (500 keys, counted at every level). Then `comments.create` per archived
   entry comment, against the mapped item id (see Comments).
3. Per document: `documents.create(name, metadata)` → `texts.create(body)` →
   `tokens.bulkCreate` for sentences, words (metadata ∪ reconstituted `orthog:*`),
   morphemes (`form`/`morphType` folded back into metadata, `precedence` as
   given), orphan tokens, and alignment tokens (times folded back) →
   `spans.bulkCreate` (dedupe field entries by span id; `extraSpans` records are
   authoritative when their id collides with field entries, and an `extraSpans`
   record whose `layer.id` is described in `otherLayers.spanLayers` goes on the
   layer made for it) → the document's `sentenceLinks` (a span on each linked
   sentence in one `spans.bulkCreate`, then `relations.bulkCreate`) → other apps'
   data from `otherLayers`: `tokens.bulkCreate`
   per token layer in manifest order (a `partitioning` layer in one request, since
   the server checks that one request covers the text, every other layer in
   chunks), `spans.bulkCreate` per span layer with token ids mapped old to new,
   then `relations.bulkCreate` per relation layer with `source` and `target`
   mapped through the same span map this app's annotations went into (what cannot
   be mapped is skipped and counted in a warning) →
   `vocabLinks.create(itemId, tokens, metadata)` for inline and extra links →
   `comments.create` per archived comment (anchors resolved through the same
   old→new maps; see Comments) → upload media from `mediaFile` → the document's
   metadata written again, now that what it names in the document exists.
   Other apps' layers are made once per project, not per document. The project's
   `files` are uploaded once every document and recording is in, one at a time,
   each under a new id (see Project files).
4. Per vocabulary, LAST, once every document exists: rewrite the ids inside item
   metadata as the entry holds it now, through the maps built above (`parent`,
   every `type: "item"` field,
   and each `{document, token}` example, whose document AND token both have to
   have arrived). `senseOrder` is not an id and is only dropped when its
   `parent` is. What did not survive is dropped and counted in a warning. This
   runs after the documents because an example points into one. Any other value
   in item metadata that names an entry or a document of the archive is
   rewritten too (see References in metadata), `nativeImportId` excepted. Then
   what names a later document and other apps' project settings are pointed at
   what the import made, and the layer rules of other apps and of this one are
   declared again.
5. All offsets are code points; never re-derive them from UTF-16 indices.
6. References in metadata are rewritten throughout (below).

The project carries an import record (`config.igt.import`, `{kind, source,
startedAt, vocabsMade}`) from the request that makes it until the whole import
has run, the rules put in force and the recordings sent. `vocabsMade` lists the vocabularies setup made, each as soon as it exists,
and each of those carries `config.igt.import = {projectId}` until the record
goes. An import that stops leaves both there. A project with the record does not
open, nor does a vocabulary with the mark: the project is deleted
(`DELETE /projects/:id`), which deletes the vocabularies setup made with it,
since they belong to it, and imported again, never carried on. Core refuses the
delete while another project links one of them.

### References in metadata

An app may keep the id of another entity in an entity's metadata: an annotation
naming the sentence token it belongs to, a document naming another document of
the project. The archive writes metadata as it is, and every entity gets a new id
on import, so a re-importer treats a metadata value that is **exactly** the archive
id of a token, span, relation or document the archive carries as a reference to
it, and writes that entity's new id in its place. The rule covers the metadata of
documents, texts, tokens, spans, relations and vocabulary links, and of
vocabulary items (step 4), where an entry id counts too.

- Only a whole string value counts, found through objects and arrays at any
  depth. A key, a longer string holding an id, and a value of any other type are
  data and are written as they are.
- A token, span or relation is found in the same document. A document is found
  among the archive's documents.
- A reference may point forward, at something made after the entity holding it
  (a token naming an annotation, a document naming a document imported after
  it). What exists when an entity is written is rewritten then. What names
  something later in the same document is patched once the document's last
  entity exists. What names a later document is patched once every document is
  in, from what the server holds.

## Non-goals

Deliberately not in the archive: cross-project vocabulary usage counts, server
users/permissions, document history, and text layers other than the baseline with
everything on them.

Not promised for older archives: an archive exported before 2026-09-30 can hold
shapes the project's layer rules now refuse (a morpheme matching no word, a
duplicate annotation, two annotations in one field sharing some of their tokens, an
annotation or link on such an orphan, two links on one token). Re-import follows
the rules and does not restore those shapes, so such an archive does not round-trip
identically. This is the one exception to the archive's round-trip guarantee
(ruling, 2026-10-16).
