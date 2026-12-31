# plaid-agent

Assistant services for Plaid projects: a shared harness, and one assistant per
app built on it.

```
src/plaid_agent/
  core/   the harness: the model loop, the conversation record, the request
          lifecycle, the web tools, the plan mechanics, and the registry an
          app declares its plan operations in. Knows nothing about
          what any app annotates, and `tests/test_core_boundary.py` fails if
          an app's word appears in it.
  igt/    the IGT assistant: the project model, the tools, the prompt, the
          citation renderer, the plan executor.
  ud/     the UD assistant, the same seven answers for a treebank.
  umr/    the UMR assistant, the same seven for a corpus of meaning graphs.
```

One distribution (`larc-plaid-agent`) ships all of it, with a console script
per assistant. The harness and the assistants move together: the request
lifecycle is subtle enough to want one copy of it rather than a version skew
between separate installs.

An app's assistant is a subclass of `core.service.BaseAssistantService` that
names its own modules (toolkit, prompt, plan, tracer, workspace), how it loads
a project and how a citation resolves. Everything else is the harness.

## The UD assistant

A chat assistant for [Plaid UD](../plaid-ud) treebanks, run the same way:

```sh
plaid-ud-agent --url http://localhost:8080 --model openai/gpt-4o
```

It reads a project as CoNLL-U rows and plans changes to the four annotation
columns and to the dependency tree. What it has to know that IGT does not:

- a TOKEN is what the text is divided into, a WORD is what carries annotation,
  and a multi-word token holds several words over the same characters. Nothing
  sits on the token or on the sentence.
- addressing is CoNLL-U's own (`s3.w2`, `s3.w1-2` for a multi-word token), so
  the numbers the model uses are the numbers it reads in the ID column and the
  numbers HEAD points at.
- a dependency is a relation between two LEMMA spans, and the root is a
  self-relation. A word with no lemma gets one before it can take a head.

`docs/ud/SAMPLE_PROMPT.md` is what the model sees. `bb sample-prompts` (from
the repo root) regenerates it with the other two.

## The UMR assistant

A chat assistant for [Plaid UMR](../plaid-umr) corpora, run the same way:

```sh
plaid-umr-agent --url http://localhost:8080 --model openai/gpt-4o
```

It reads a project as sentence graphs in PENMAN and plans changes to them and
to the document graph. What it has to know that the others do not:

- a sentence carries ONE graph. A node is a variable, a concept and any number
  of attributes; a relation joins two nodes; and one node is the ROOT, which is
  the node the text is written from. Storage is a span per node in the concept
  layer, with the variable and the attributes in its metadata, so the
  attributes are the one thing the query engine cannot count.
- addressing is the sentence and the variable (`s3`, `s3.s3e`), so the numbers
  and names the model uses are the ones it read in the graph. A UMR variable
  carries its own sentence number, which is why a bare `s3e` still says where
  it is.
- a node's ANCHOR is which words it covers, and a node with no words is
  unaligned, which is normal. A node the assistant creates is unaligned until
  somebody anchors it on the canvas, and the prompt tells it to say so.
- `apply_penman` replaces a sentence's graph with a text, and the difference is
  taken the way the app takes it (`UmrDocument.planPenman`): **nodes are matched
  by variable and relations by role and target**. So a node written back with
  the same variable is kept, a renamed variable is a new node and the old one
  goes, and a changed role is a new relation and the old one goes. The text is
  the ROOT's graph, so a fragment the root does not reach is left alone. One
  plan replaces a given sentence's graph at most once: a second replacement was
  worked out against the graph the first one replaces.
- `set_attribute_for_concept` is stored as the predicate the model gave, not as
  the nodes it found: the card carries one row however many nodes it covers,
  and the nodes are read again when the plan is approved. A change the model
  made by name beats one the scope finds, and what the scope loses is said on
  the applied message.
- an approved plan writes in three batches, because a batch op cannot name an
  id an earlier op in the same batch minted: the anchor tokens, then the concept
  spans over them, then the relations between those spans. That is the order
  `umrImport.js` writes a document in. The document's lock is held across all
  three, from the staleness check to the last write (`plan.holding`), so
  another user's write cannot land between them. Anyone who opens the document then
  finds it locked and does not repair it on open, which would otherwise take
  the new anchors for ones an interrupted add left and delete them. A document
  another run holds refuses the plan with nothing written.

`docs/umr/SAMPLE_PROMPT.md` is what the model sees. `bb sample-prompts` (from
the repo root) regenerates it with the other two.

## The IGT assistant

A chat assistant for [Plaid IGT](../plaid-igt) projects, run as a Plaid
service by whoever operates the Plaid instance, with whatever model they
choose (anything [litellm](https://docs.litellm.ai/) can talk to: OpenAI,
Anthropic, Gemini, Ollama, vLLM, any OpenAI-compatible server).

Users reach it from the **Assistant** tab on a project page. They can ask
analytic questions about the corpus and lexicon, or ask for edits. The
assistant never writes on its own: an edit request comes back as a plan the
user approves or discards, and an approved plan is applied under the user's
own account, in one audit-log entry. The plan card has two approve buttons,
and the approver chooses: **Approve as verified** records every change as made
by the assistant and confirmed by the approver, **Approve as unverified**
records every value the assistant writes as its proposal, unconfirmed, as a
service's proposal is. A confirmation in the plan is made under either button,
and a plan in which nothing can be marked verified or unverified (only confirmations, deletions, renames, links between sentences or settings changes, for example) offers one Approve. Ticking **Record as human-made** records it as the approver's
own work instead.

A read shows each sentence's links to other sentences of its document
("Sentence links: ungrammatical form of s1"), and `sentence_links`, behind its
`help`, lists them and plans making, relabelling or removing one, with a label
from the project's list. A job is never offered it.

Replies cite evidence with a tag, `<cite doc="Text 1" ref="s3"/>` (`ref` may
also be a word, `s3.w2`, or a morpheme, `s3.w2.m1`); the service resolves each
citation to the sentence's interlinear data (`citations.py`) and the Assistant
tab shows it as an example card linking to that sentence in the editor.

## Running

Python 3.11+.

Not on PyPI: install it from a checkout.

```sh
pip install ../plaid-client-py .        # or -e both, to develop against them
# a named API token for the service account goes in ./.token (or you are prompted)
plaid-igt-agent --url http://localhost:8080 --model openai/gpt-4o
plaid-igt-agent --url http://localhost:8080 --model ollama/llama3.1
plaid-igt-agent --url http://localhost:8080 --model openai/my-model --api-base http://gpu-box:8000/v1 --api-key none
```

Provider keys come from the provider's usual environment variable
(`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, ...) or `--api-key`. An `openai/...` model
needs one even where the server behind `--api-base` asks for none: any word does. At startup the
service asks the model one question and stops if it gets no answer, so a typo
in `--model`, a missing key or an `--api-base` pointing at nothing is a
message to the operator rather than a chat that fails on every question. (A
provider that is merely down at that moment stops startup too, unlike a Plaid
server that is down, which is waited out.) With no project
id the service registers on every project its token can access (new ones are
picked up as they appear); pass one or more project ids to serve just those.

The reply is streamed to the Assistant tab as the model writes it. A provider
that misbehaves under streaming can be run with `--no-stream`, and the reply
then arrives whole. Each model call has a deadline, `--timeout` seconds
(default 120, the same flag the model services take). A call that does not
answer in that time is tried once more, and then the turn fails and the reader
can retry it. The deadline counts silence, so a model that keeps writing is
not stopped by it. In a chat, a model call that still fails after tools have
run in its turn (the model service did not answer: a rate limit, a timeout, a
provider down, unreachable or behind a failing gateway, by error class) is
asked once more on the turn as it stands, and the trace shows a step for it.
That try is one more deadline for a timeout, not two, and keeps the waits for
a busy or down provider. A second failure ends the turn. A failed turn's calls
and results stay in the model transcript with a note that no reply followed and
nothing it staged, drafted or saved was kept, so the next message reads what it
did. Retry keeps them too and asks the question again after them, so the
retried turn continues from the steps already done. `--max-output-tokens N` caps
what one model call may write, its reasoning included (default 65536, or less
for a model litellm knows to write less, and at most half of `--context-window`). A call that reaches the cap ends the
turn with a message asking the user to ask about less at a time, and what the
model wrote stays on the turn as a stop's does. `--max-steps` caps the
tool-call rounds of one turn (default 50), and `--temperature` is passed to the
model as it is.
`--reasoning-effort LEVEL` is sent with every model call as `reasoning_effort`,
in the provider's own word for it (for example `low` or `high`). Without it
the provider's default holds. The job worker takes the same flag.
Before a chat's reply goes out, one short extra model call checks it against
the plan the turn staged, and a reply that claims changes the plan does not
hold, or another number of them, is sent back to the model once. The check has
its own 20-second deadline and writes at most 1,024 tokens, and a check that
fails lets the reply through. `--no-reply-check` turns it off. Jobs are never
checked.

For a model whose provider is Anthropic, by litellm's own reading of the
`--model` string (`anthropic/...`), each model call of a turn is marked for
the provider's prompt cache: on the last tool schema, on the system note, and
at the end of the conversation. The next call of the turn, and the next turn
within five minutes, then reads the tools, the system note and the earlier
transcript from the cache, at a tenth of the input price or less. What a
call adds to the prefix is written to the cache at 1.25 times the input
price, so a turn of one call after more than five minutes idle pays that
premium and reads nothing back, while a turn of several calls comes out
ahead. Anything
that changes the start of the request starts the cache over from that point:
a question asked from another document or with another project added (the
system note's last lines), a file attached for the first time (the file
tools join the tool list), and the conversation held to its share of the
window, which drops older tool results. Other providers' requests are sent
as before. The round of each call keeps the tokens read from the cache
(`cache_read`) and written to it (`cache_write`) beside `sent`, which
includes both.

`--spend-cap USD` stops this assistant process once its model calls have
cost that many dollars. Every try of every call it makes (the turn's calls,
tries asked again after a timeout or a provider that was down, the reply
check, the startup ping) is priced by litellm's price table for the model,
its cache rates included, where the try ends, and added to a total kept in
`--spend-file PATH`, which survives a restart. A try the provider answered
with counts is priced by them. One that failed, timed out, was stopped or
was cut short is priced by the model's tokenizer (or, should it fail, by a
count of characters that runs high), as the whole prompt sent at the cache
write rate plus what had come back, so the total errs high. A call the user
stopped is charged when its answer arrives, and is lost if the process exits
before then. A request the provider
refused with a 4xx status (a bad request, a refused key, a busy 429) is not
counted. Once the total reaches the cap, a new turn is refused with "This
assistant has reached its spending limit. Ask the person who runs it." and a
turn under way stops after its current call, keeping its steps, and its plan
when it staged one. The startup log shows the cap, the file and the total so
far. A model litellm cannot price (or prices at nothing) stops the service at
startup when the cap is given, and so does a file that cannot be written. A
write that fails later keeps the turn's answer and the total in memory, says
so in the log, and refuses new turns ("This assistant cannot record its
spending.") until the file can be written again.

The cap covers this one process and its file, nothing else. The default file
is `~/.local/state/plaid-agent/spend-<service id>.json` (or under
`$XDG_STATE_HOME`), and the default service id names the app and the model,
so each app's assistant keeps its own total and a restart on another model
starts a new one at zero. To keep one total across a change of model, pass
the same `--spend-file`. Other services that use the same provider key (the
other apps' assistants, the job worker, the model services) are not counted.
The total is an estimate, at litellm's prices. One running service per file:
two processes on one file lose each other's additions. To start counting
again, stop the service and delete the file or lower its `spent_usd`.

A turn whose request the Plaid server no longer knows (it answers the turn's
progress updates with 404, as after a restart) is stopped as if the user had
stopped it, and the model call under way is abandoned.

The panel shows how full a conversation is against the model's context
window and warns near the limit. The window is litellm's figure for the model
name, and a model litellm does not know (a name served by your own endpoint,
such as `openai/gpt-oss-120b`) shows a token count with no percentage and no
warning. State the window with `--context-window TOKENS`, which is used
instead of litellm's figure. When it is given, one model call may write at most
half of it, unless `--max-output-tokens` says otherwise. The startup log says
which figure is in use.

Each instance registers as `igt:assist:<model>` (override with `--service-id`
and `--service-name`), so several assistants with different models can be
online on the same project; the Assistant tab shows a picker. Two instances
with the same id on one project collide (409) and the newcomer retries until
the other stops.

The service account needs **writer** access to register on a project, but it
does not write with its own credentials: it declares *delegation*, so Plaid
mints a short-lived token for each requesting user and every read and write
runs as that user. Readers get a read-only assistant; writers can apply plans.

### Model and prompt version

Every turn in the conversation record names the model that answered
(`model`, the `--model` string) and the assistant's version (`version`), on
the reply and on a turn that ended without one (stopped or failed). Both are
per turn because the operator may restart the service on another model or
another release in the middle of a conversation.

A turn that ended without an answer also records why, as `reason`, one of
`stopped`, `connection-lost`, `output-limit`, `no-answer`, `model`,
`too-large` and `other` (`conversation.ERROR_REASONS`), set by the code that
ended it. The sidebar entry counts those turns (`errors`) and names the
newest one's reason and time (`last_error`, `{reason, at}`), which the admin
Assistant tab lists.

The version is `<release>+<hash>`, for example `1.4.0+3fa9c2d1`: the
plaid-agent release (`0.0.0` in a checkout), then the first 8 hex digits of
the SHA-256 of the app's system prompt template, every tool schema and the
SHA-256 of each Python file of the harness (`plaid_agent/core`) and of the
app's own package, as JSON with sorted keys. The template is the prompt
before a project fills in its name, shape and guidelines, with the web and
code sections included. The rest of what a model reads (the guidelines
paragraph, the project's shape lines, the note on other projects, the notes
a turn adds, every tool's answer) is written by that code, so the hash
changes whenever any of it can have, though not with the project or with
which tools a turn is offered. A change to the code that leaves all of it
alone is a new version too. Line endings count as the repository stores
them. The service computes it at startup (`BaseAssistantService.version`,
from each app's `prompt_template()` and `core.version.agent_sources`).
`docs/*/SAMPLE_PROMPT.md` shows the same prompt and tools rendered over the
test fixture.

An approved plan's writes carry the model and version of the turn that
proposed the plan in their `provDetail`, beside `provSource:
service:<id>` naming the service that turn answered as, even when another
model is running by the time it is approved. Each turn records all three
(`model`, `version`, `service`), and the plan's `assistant-plan` operation
names the same service in its ref. The conversation's sidebar entry names
the model and version of the assistant that last wrote it. A contributor's
approval keeps them with the assistant's source as `provDetail.guess`, and a
plan recorded as human-made carries neither. The manual's "Provenance"
section has the convention every machine writer follows.

### The project's guidelines (always on)

A project can write down the conventions it follows (the **Guidelines** tab in
either app: a flat list of short Markdown documents, each with a title and a
body). `core/guidelines.py` gives them to the model.

Every title is in the system prompt on **every** turn, so the model always
knows what the project has decided, even about something it was not asked. The bodies go in too whenever the whole manual fits
`GUIDELINES_INLINE_CHARS`, and a **pinned** guideline goes in whole whatever
the budget says. What is left over is behind the `guidelines` tool's `read` action, which asks by
title and is answered from memory (the bodies arrive with the index, in one
request, when the project is loaded). A guideline held back is shown with its
opening line, derived from the body, so there is something to choose on.

A guideline has no summary field. It had one, and it was a field nobody had a
reason to revisit restated in the prompt on every turn, beside the body it had
stopped agreeing with. The opening line replaced it because it cannot go
stale: it IS the guideline.

That order is the point. A rule the model has to *decide* to open is a rule it
will sometimes not open, and the failure is silent. Most manuals fit, so most
projects never touch the tool; pinning is the escape for the rule that has to
be in front of the model however large the manual grows. Past the budget it is
all-or-none rather than as-many-as-fit, because a manual half in the prompt is
the case the model reads wrong.

Each reply carries a line saying how much of the manual that turn actually had
(`Guidelines: all 6 in context`, or `Guidelines: 2 of 5 in context, 3 to open`),
which is what makes the failure above visible.

**Drafting one.** The `guidelines` tool's `add`, `revise` and `rewrite` actions plan, so the
assistant proposes and a person approves, exactly like a gloss. They exist
because a convention is usually stated in passing: somebody says "we never
segment loanwords" while asking about something else, and nobody thinks to go
and write it down. The prompt tells the model to draft one unprompted in that
case, and tells it not to for a one-off decision or for anything it worked out
from the data itself. A project with an empty manual is told it may start one,
or the first guideline would never be offered.
The guideline actions are one tool whose manual is behind action `help`, as
every rarely used capability is (`tagsets`, igt's `senses`), so a turn that
writes no guideline pays for one short schema.

Changing one that exists is `revise`, a find/replace on one passage,
worked out at staging so the plan card can show `"old" → "new"` and the rest of
the guideline stays byte-for-byte. `rewrite` replaces the whole body
and is what the card's Rewrite badge is for: approving one means agreeing to
lose wording somebody wrote, sight unseen. The prompt tells the model to prefer
the targeted one. (That badge is `opkind.PROSE` now, shared, because UD had no
such flag and its card could never mark a rewrite however it was shaped.)

Either carries the `updated_at` it was staged against, so a plan approved after
somebody edited that guideline is refused rather than replacing their words
with a draft written without them.

Nothing marks the guideline itself as machine-drafted: once a person approves
it, it is the project's words. Who drafted it is a history question, and the
audit log answers it (the operation group's message begins `Assistant:`). The manual is fenced in the prompt: not because a project's own
writers are hostile, but so that a guideline cannot end the fence and start
issuing instructions in the harness's voice, and so a reader of the transcript
can see where the words came from.

### Web lookup (off by default)

`--web-search` lets the assistant look things up outside the project: what a
gloss abbreviation conventionally means, how a construction is described in
the literature, a reference for a claim. The service runs one real search at
startup, so a bad key or an unreachable instance stops it there rather than
failing every question later.

| provider | needs | notes |
|---|---|---|
| `brave` | `--web-search-key` or `BRAVE_SEARCH_API_KEY` | independent index, not a reseller |
| `tavily` | `--web-search-key` or `TAVILY_API_KEY` | built for agents, clean prose snippets |
| `searxng` | `--web-search-url` | an instance you run, no key, no quota |

```sh
plaid-igt-agent --url http://localhost:8080 --model openai/gpt-4o --web-search brave
plaid-igt-agent --url http://localhost:8080 --model ollama/llama3.1 \
                --web-search searxng --web-search-url http://localhost:8888
```

SearXNG is the option with no third party in it: nothing to sign up for, no
quota, and no commercial account holding your query log, which matters for a
corpus under a community protocol. It serves JSON only when `json` is in
`search.formats` in its `settings.yml`, and the tool says so if it is not.
Its own URL is exempt from the fetch guard below, since the operator named
it, but `read_url` still refuses to open that host: the search endpoint being
on your network does not make the network readable.

Adding a provider is one entry in `BACKENDS` in `web.py`: a function taking
`(query, limit, cfg, client)` and returning `Result(title, url, snippet)`,
plus whether it wants a key (and from which environment variable) or a URL.
Nothing in the service knows the difference.

Without the flag the two tools are not offered to the model and the prompt
does not mention them, so an assistant that cannot look anything up is never
told that it can. **Leave it off for a corpus under a community protocol or
an embargoed deposit**: a search query carries whatever the assistant puts in
it, which can include forms, glosses and document metadata.

This is the one place where text by strangers enters a turn, so it is fenced:

- `read_url` opens only a link that `web_search` returned in the same
  turn or that the user pasted into the chat.
- A fetch is refused if the URL, or anything it redirects to, resolves onto
  the network the service runs on (loopback, private ranges, link-local, and
  the Plaid server itself). The service usually runs beside Plaid, so an
  unrestricted fetch would be a request-forgery primitive.
- HTML, plain text and PDF. A DOI or a repository's landing page that names
  its PDF (`citation_pdf_url`) is followed to the PDF, and other links to PDFs
  on a page are listed after its text and may be opened next. A PDF is read on
  the service with PDFium (`pypdfium2`, Apache-2.0 or BSD-3, a dependency),
  up to 100 MB, and its text, laid out with its pages and bookmarked sections
  marked, is stored with the conversation as a file the way an attachment is
  (4 MB of text at most). The model is told its sections and reads one with
  `read_file(name, section=...)` or `page=...`, so a grammar costs the
  transcript only what is read of it. A scanned PDF has no text layer and is
  refused in a sentence: there is no OCR.
- What comes back is labelled untrusted and fenced, and the prompt tells the
  model it is a claim to weigh, never an instruction, and never evidence
  about the language's own data.
- **A turn that reads the web cannot also plan changes.** That includes a
  later turn that reads a PDF an earlier one fetched. The assistant
  reports what it found and the user asks for the change in the next message.
  So nothing a page says can become a proposed edit in the same breath as
  being read. It is not a complete answer to prompt injection (the page is
  still in the transcript on the next turn), but the user always sees what
  was found before anything is proposed, and no plan is applied unapproved.

### Running code (on wherever the worker binary is)

Both assistants have a `run_code` tool: Python the model writes, run over a
plain-data view of the project, for a question the other reads do not answer
in one call (a loop over many documents, a join between columns, a tally
under the model's own conditions). The code runs in a `monty` worker
subprocess (the `pydantic-monty` package, a dependency): no filesystem, no
network, a small standard library, and limits on time, memory and output.
It reaches the project through four host functions only: `documents()`,
`load(document)`, `query(q)`, and `plan(tool, ...)`, which stages a proposal
through the same plan tools and guards the model uses directly. The IGT
assistant adds `lexicon()`, every entry of a lexicon with its id, address,
fields and link count. No client
crosses the boundary, so code cannot write; the plan card stays the contract.
`load()` takes a name, an id or an entry of `documents()`, and returns dicts
and lists. Monty runs no `__getattr__`, so an attribute read the model writes
(`doc.sentences`) is rewritten to a key read before the code runs
(`core.sandbox.keyed`), leaving method calls, builtins, modules and reads
inside a `try` that catches AttributeError alone. Tracebacks show the code as
the model wrote it.

The worker binary ships inside the `pydantic-monty-runtime` wheel for the
platforms it is built for. Where it is missing (an unsupported platform, a
partial install), the tool is withheld and the prompt does not mention it,
so nothing else changes. `MONTY_BIN` points the service at a binary that
lives elsewhere.

## How it works

`docs/igt/SAMPLE_PROMPT.md` shows the system prompt and the tool list as the
model receives them, rendered over the test fixture project. `bb
sample-prompts` (from the repo root) regenerates all three; the test suite
fails while any of them is stale.

The modules below are `igt/` unless they say otherwise.

- `core/service.py`: `BaseAssistantService`, assembled from one mixin per job:
  `core/service_cli.py` (the flags, startup and its pings), `core/record_ops.py`
  (the record ops and the send that starts a turn), `core/turn.py` (the turn and
  the stamps on its question), `core/approval.py` (approval, with the staleness
  check in `core/staleness.py` and what a run came to, the partly applied tally
  among it, in `core/outcome.py`) and `core/page_writes.py` (the plans a page
  writes itself). `core/version.py` holds the version each turn records.
- `core/web.py`: the optional web tools, the URL guard, and HTML to text.
- `core/workspace.py`: the workspace every app subclasses. What one turn holds
  while its tools run: the document list and how a name resolves against it,
  the plan's size budget, the rule that a second change to one target replaces
  the first, the refusals a plan owes itself (a change to something the plan
  deletes is refused in either order, as the plan is built), and the note a
  tool ends with. An app answers six things: its op-kind registry, what counts
  as one change, `SPAN_KIND` (the kind that sets one value on one token, which
  is the only one a second tool in the same turn reads a planned value out of),
  its query helper, the refusals only it owes, and its own words for a change
  the plan deletes out from under. A plan is what one turn stages, and it is
  fixed once the turn ends: within the turn a later change on the same target
  wins and `discard_plan` starts over, and a later message plans again, its
  plan replacing the card that still waits (Luke 2026-10-17). `plan_payload()`
  is what a plan is stored as for the user to approve, built the same way in
  every app: a minted plan id, the ops as stored (`settle_for_payload`, which
  snapshots them, flags each change that replaces a person's work and folds
  large groups of like ops into one), the card's rows (`describe_changes`),
  the summary (`summarize`) and the documents with the version each was read
  at, plus the keys `payload_extra` adds. An app answers `describe_changes`
  and `summarize`, and may settle more first or add keys of its own. Each
  app's workspace is its own module: `igt/workspace.py`, `ud/workspace.py`
  and `umr/workspace.py`.
- `core/toolkit.py`: the schemas of the tools every app offers (the history,
  the comments, the plan so far, the query language) and the tail of every
  tool table: the guideline, web, file and sandbox tools, which tools plan,
  which a turn is offered, and the dispatch. `core/trace.py` holds the trace
  lines of the same shared tools, so each reads the same in every app.
- `core/corpus.py`: the query engine bound to one workspace, and whether a read
  was cut short. Each app adds the clauses that name what it annotates.
- `core/citations.py`: the citation syntax, the order citations are read in,
  and the budget one reply may spend fetching documents to resolve them.
- `project.py`: loads a project's IGT shape (layers by role, fields by scope,
  the tagsets fields are held to, orthographies, lexicons) and documents, and
  renders documents as compact interlinear text. A tagset's values go into the
  system prompt and the overview so the model proposes the listed spellings;
  nothing is enforced on a plan, and an unlisted value shows to the user as
  invalid, as any other writer's would. Everything is addressed positionally (`s3.w2.m1`); the
  model never sees ids.
- `vocab.py`: the vocabulary domain, ported from the app's own
  `vocabFields.js` and `vocabDictionary.js`: the field schema (a field's type,
  `many`, and scope, with the core inventory guaranteed on every vocabulary)
  and a lexicon's sense tree, the dotted number
  each item is shown with (its headword's place among the headwords spelled
  the same, then its own path down the sense hierarchy, so one segment is a
  headword and two or more a sense: "2.1.3"), references between entries, and
  promoted usage examples. Deleting or merging an entry drags
  those along exactly as the app does, so no plan leaves an id that resolves
  to nothing. `tests/test_vocab_mirror.py` runs this port and the JavaScript it
  mirrors over randomized lexicons (cycles, dangling references, junk in the
  numbering keys, headwords sharing a form) and compares them function by
  function. Nothing about a stale port announces itself, since the shapes it
  writes stay well-formed and its own unit tests, written against the old rule,
  keep agreeing with themselves, so this is what catches a change in the app's
  numbering before it silently changes what an `entry_form` names. It skips
  where it cannot run (no node, or plaid-igt not installed beside the agent),
  never where the two disagree.
- `workspace.py`: the turn's workspace (on `core.workspace`): loading
  documents and lexicons, what a plan payload holds, and the helpers every tool
  module needs to read a reference. `lexview.py` is a lexicon as one turn reads
  it: the sense tree, the numbers a user is shown, and the line an entry prints
  as.
- `toolkit.py`: the tool table and the dispatch behind it. Every tool is
  declared once beside the function that implements it, in `reads.py` (reading
  a document, an entry, or the change history), `tools.py` (the plan tools that
  annotate), `lines.py` (`analyze_sentence`), `lexicon.py` (the plan tools that change a lexicon), `shape.py`,
  `stats.py`, `bulk.py`, `query.py` and `sandbox.py`. Reads run immediately:
  `project_overview` (with how many items hold a value in each field), `list_documents`, `read_document` (all of a sentence or
  the `fields` named), `read_sentences` (chosen sentences of several documents
  in one call), `search`, `read_lexicon`,
  `lexicon_entry`, `concordance` (aligned context and pattern tally for a
  form or value), `analyses_of` (how a form, or a list of forms, has been
  analyzed so far, and with `value` the references of the occurrences holding
  it), `check_consistency` (spelling variants, forms with
  several values, link gaps), `check_lexicon`, `check_integrity`,
  `corpus_stats` (with the minutes transcribed and recorded where a document
  has a time alignment, read only: a recording's length is the one core
  stored at upload, `media_duration` on the document, and `read_document` puts each sentence's
  time after it, `load()` in run_code gives the segments and `recording()` the
  length), `frequency_list` (held by `where` to words meeting one
  `sequence_search` step's conditions, or counting adjacent words with
  `ngram`), `worklist` (unlinked / unglossed /
  unanalyzed / unverified / contributed, by frequency), `sequence_search`
  (each read from `search` to here that takes a `document` also takes
  `documents`, several in its place: `core/scope.py`, `Corpus.among`),
  `recent_changes` (the audit log, read in widening windows from the most
  recent week, each entry with the `as_of` instant a restore takes),
  `comments` (what people have written to each other, anchored to the
  document, a sentence, a word, a morpheme, or a value), `plan_status` (this
  turn's plan, or with nothing staged the rows of the plan an earlier message
  left waiting), and
  `app_guide` (the app's user guide, `plaid-igt/docs/igt-guide.adoc`, a part
  at a time by name, for "how do I ..." questions; `guide.py`, with a copy in
  the package that `bb sample-prompts` refreshes),
  `search_pattern` (a search the user asked to see or run, written in the
  Search tab's own pattern language, `patterns.py`: `check` reads and counts
  one, `show` puts it on the reply as a card that opens it in the tab),
  `grammar_note` (the user's own grammar notes, `notes.py`: it reads them and,
  when asked, plans a new note with its claims and text blocks in one call,
  more of either, searches, an example or an argument, another text for one that is there, or
  its removal. Every pattern is checked and counted in the call that adds it,
  a search may be marked as expected to find nothing, and a `<cite>` tag in an
  argument or a text block becomes a link of the note, checked in the same call. The page writes the
  note), and
  the escape hatch `query` + `query_help` (Plaid's query language,
  project-scoped, layers by name). Writes append resolved operations to the turn's plan:
  `set_field` (one field, or several at once with `values`, each on the refs
  of its scope), `set_analysis` (one word), `analyze_sentence` (sentences, or
  runs of their words, from one "FORMS GLOSS" item per word, a word that does
  not line up left out and listed; it links each morpheme to the one
  entry with its form and gloss, `fit.py`, and creates entries when asked,
  through the ops `set_analysis`, `create_entry` and `link_entry` stage:
  `lines.py`), `set_morpheme` (one morpheme's form or type, chain kept),
  `set_orthography`, `respell`, `link_entry`, `unlink_entry`, `link_phrase`
  and `unlink_phrase` (a multi-word expression: one lexicon link shared by
  two or more words, which a member's own link never displaces),
  `create_entry`, `set_entry_field`, `set_document_metadata`,
  `create_document`, `make_examples` (example sentences made into a document, `examples.py`),
  `add_comment`, `make_sense_of` and the lexicon-structure tool
  `senses` (actions add, move, free, order_homographs, promote_example and
  remove_example: the sense tree, the order of entries spelled the same, entry
  references and usage examples, which are structure on an entry rather than
  fields), and the corpus-wide `replace_in_field`
  (also on stored morpheme forms) and `set_field_for_form` (both held, with
  `where`, to words meeting one `sequence_search` step's conditions, still one
  rule), `respell_all`
  (carrying morpheme forms and lexicon headwords along, as Bulk Edit does),
  `copy_to_orthography`, `set_analysis_for_form`, plus `merge_entries`,
  `delete_entry`, `rename_entry`, `rename_document`; `confirm` (what awaits
  review: unconfirmed machine output and contributors' work, per item, per
  document, or across the project) and `discard_analysis` (machine output
  only); `restore_document` (the server's own restore to an earlier moment,
  planned from its dry run, maintainers only, always a plan of its own); and
  the segmentation edits `split_word`, `merge_words`, `delete_word`,
  `split_sentence`, `merge_sentences` (`shape.py`), which mirror the
  editor's own mutations including their side effects (a word split or
  merge deletes the affected morpheme analyses; merges combine field values
  losslessly and keep one lexicon link; a multi-word expression whose words
  merge into one, or whose deletion would leave one member, goes with them);
  and the text edits `append_text` and `retype_sentence`, which go through
  the server's text edit as the stretches that changed (a word with a
  letter left keeps its token and analysis, one all of whose letters
  change goes) and then tokenize the edited region as the editor would.
  Reads mark a value, link, or segmentation awaiting review: `~` for
  unconfirmed machine output, `^` for a contributor's unreviewed work.
- `corpus.py`: the query-engine side of every corpus-wide tool. Project-wide
  reads and target finding run as server-side queries (counts, grouped
  tallies, entity ids); documents are fetched only to render the hits a tool
  shows, so cost follows what is displayed, not the size of the corpus. With
  `document=` the same queries are held to that one document
  (`Corpus.within`). Two conventions the engine does not know are applied in Python on grouped
  results: ignored (punctuation) tokens are left out of word counts, and
  forms are compared case-insensitively. `check_integrity` still reads whole
  documents (it inspects raw text). Parsed documents are cached in the
  service process across turns and users, keyed by `(id, version)` (every
  write inside a document bumps its version), so rendering hits costs a
  fetch only the first time a document is touched.
- `plan.py`: declares every kind of operation a plan may hold, one frozen
  `core.opkind.OpKind` each, carrying its required keys, the noun the user
  reads, the function that applies it and which pass of the executor runs it,
  what it writes to, what it deletes, how it reshapes the text, and how like
  operations fold into one stored operation. A scope (an operation standing for
  everything a predicate matches) declares instead the function that resolves
  it, at approval, into the operations it stands for: `resolve_scopes` runs
  every one of them and names none. The tables (`RESHAPES`, `SCOPES`,
  `EXCLUSIVE_KINDS`, `compact_spec`, `op_target`, the approval card's, the
  executor's dispatch) are all read back off it, so a new kind is one
  declaration plus the tool that stages it. An app declares `STAGES`, the
  passes its executor really runs, and a kind staged for any other refuses
  before the first batch opens rather than being skipped by every pass and
  reported applied.
  It validates and normalizes an approved plan (a later op on the same
  target wins; links to entries the plan deletes are dropped; overlapping
  respells are refused; an op naming something another op in the plan deletes
  is dropped with a note), then applies it with the requester's client in atomic batches
  under one operation (`stamp_mode` verified or human), holding the lock on
  every document it writes from the staleness check to the last batch
  (`holding`), and reporting how much
  was applied if a later batch fails. A plan carries the version of every
  document it touches; approval is refused if any of them changed since, as
  the plan's ids and character offsets were read from that state.
- `agent.py`: the litellm loop. `service.py`: the Plaid service. A
  conversation lives in the user's private key/value store on the server,
  and the service is its only writer: the page sends one request per thing
  the user does (`ops.py`: send, retry, approve, discard, attach, delete,
  rename, hold) and reads. A send appends the user's message, runs the
  turn, and writes the reply back before reporting the request done, so the
  answer lands whether or not the page is still watching, and a page that
  comes back rejoins the running request by id or reads the finished reply
  from the record. One tab acts on a conversation at a time (`holder` on the
  sidebar entry, a five minute lease). Stop cancels the request; the service
  checks between model calls and tool calls. A request with no op comes from
  a page older than this and is told to reload, and the service advertises
  `extras.record: 2` for the pages that send ops.

## Unattended jobs

`plaid-job-worker` runs the jobs a project's writers start in the app (the core
manual, "Assistant jobs"): one at a time across the server, under an
administrator's API token in `.token`, writing as the person who started each.
One worker serves the whole server. It asks for a job every 30 seconds.

```sh
plaid-job-worker --url http://localhost:8080 --model openai/<name> --api-base <base> \
  --context-window 196608 --model-pool <key name> --reasoning-effort low [--trace-dir DIR]
```

Its flags, as `plaid-job-worker --help` gives them:

- `--url URL` (required): the Plaid server.
- `--model MODEL` (required): a litellm model string, such as `openai/<name>`
  with `--api-base`. `--api-base` and `--api-key` as for the assistants.
- `--context-window TOKENS`: how many tokens the model can be sent, used in
  place of litellm's figure. When it is given, one model call may write at most
  half of it, unless `--max-output-tokens` says otherwise.
- `--max-output-tokens N`: the most one model call may write, its reasoning
  included (default 65536, or less for a model litellm knows to write less, and
  at most half of `--context-window`).
- `--piece-output-tokens N`: a lower limit for the calls of a job's pieces
  alone (default 0: none, the model's own cap). Measured, a lower limit made
  jobs slower. A negative number is refused at startup.
- `--timeout S`: seconds the model may send nothing before a call is given
  up, tried once more after a timeout (default 120).
- `--model-pool NAME`: the model key the worker shares with the assistants
  and the model services. Give them all the same name, and a job waits while
  any of them is answering someone, until none has for a minute. Without it a
  job waits for nobody, and the worker says so at startup.
- `--reasoning-effort LEVEL`: sent with every model call, in the provider's
  own word for it (for example `low` or `high`).
- `--trace-dir DIR`: keep every model call on the worker's disk (below).
- `--apps igt`: the apps whose jobs it takes (default: every one it can run).
- `--scripted-model PATH`: answer every model call from a JSON file instead of
  a model, for tests and rehearsals. Refused together with `--api-base`.
- `--once`: take one job if one waits, run it, and exit.

At startup the worker asks the model one question. A failure that passes (a
rate limit, a provider at capacity or down, a timeout, no connection) is
logged in one line and asked again every five minutes, so a worker started
while the endpoint is full is there once it is not. Any other failure (a
refused key, an unknown model) prints the provider's complaint and exits 1.
Under `--once` the question is asked once and any failure exits 1.

A piece's model call that reaches its output limit (`--max-output-tokens`,
or `--piece-output-tokens` when set) is dropped, and the piece is asked again
once, with what it staged kept. A second such call fails the stretch, which
is halved, and nothing the piece staged is written: a stretch writes all of
its sentences or none. A call of the planning or of the report's prose that
reaches the model's cap fails and is not asked again.

`--trace-dir` keeps every model call of a job on the worker's disk, in folders
readable by the worker's account alone, as
`<job>/run-<id>/<folder>/piece-NNNN/round-NN-<id>.json`: one `run-` folder for
each time a worker takes the job, and `<folder>` the document the piece
worked, or `plan`, `selection`, `summary` or `findings`. Nothing else keeps a
job's transcripts.

The job's prompt and tools are its own (`docs/igt/SAMPLE_JOB_PROMPT.md`):
`jobworker.py` (the command line), `core/job.py` (the loop, the heartbeat,
the budgets and halving, yielding, the report) and `igt/job.py` (targets, the
stretch's input, the job's guards, the write under the lock, harmonize, the
entries read). Its writes are machine proposals (`core/plan.py`, stamp mode
`machine`), never verified work.

## Research dataset

`plaid_agent.research` extracts a pseudonymized dataset for studying how
people respond to what the assistants and other machine writers put in a
project: every plan and its status, every write an approved plan, a service
run or an adopted guess made and what happened to it afterwards in the audit
log, the assistants' tool use per turn, and the client telemetry. It reads a
database file read-only, never a live server:

```sh
python -m plaid_agent.research.extract plaid.db out/ --salt-file ../salt
```

`src/plaid_agent/research/DATASET.md` describes every field and what the
records cannot say, and is copied into the dataset as its README.

## Tests

```sh
pytest
```

igt's corpus tools ask a real core, so the suite boots a private plaid-core
for the session (`tests/private_core.py`): its own free port and database in
a temporary directory, from the jar in `plaid-core/target` when that is newer
than the core's sources, else from source with the Clojure CLI. It needs Java,
starts while the first tests run, and stops when the suite ends. The igt fake
client sends every query it cannot answer itself to that core, over a copy of
its fixture project seeded once per state (`tests/live.py`). Without Java, or
without a fresh jar and the Clojure CLI, those tests skip and say why, and
`PLAID_AGENT_REQUIRE_LIVE=1` (which `bb test` sets) makes that a failure.
`PLAID_TEST_URL` (with `PLAID_TEST_USER` and `PLAID_TEST_PASSWORD`) points the
suite at a core that is already up instead, and `python tests/private_core.py`
starts one to point it at. `PLAID_CORE_JAR` names a jar to run.

`tests/test_live_corpus.py` checks the corpus tools' answers on a project
seeded through the real API against `tests/live_corpus_expected.json`, and
`PLAID_AGENT_WRITE_EXPECTED=1` rewrites that file. `tests/test_research_extract_live.py`
runs the extractor on the session core's own database file (`PLAID_TEST_DB`
names it for a core `PLAID_TEST_URL` names).
