"""The numbers both apps are held to.

Each of these was written twice, once per app, and a number with two homes
drifts: one app was raised and the other was not, and the difference showed up
as a tool behaving differently for no reason anyone could name. A number that
is about the HARNESS (what a tool result may cost, what the engine will
return, how much one reply may fetch) belongs here. A number that is about
what an app annotates stays in the app.
"""

import threading

# The most characters one tool result may be. Past it the result is cut and
# says so, because a model that is handed a hundred kilobytes of rows loses
# the thread of the question it asked.
MAX_RESULT_CHARS = 12000

# How many results this thread has cut to MAX_RESULT_CHARS, so the loop knows
# a call's answer was cut (its round says ``cut``) without reading the answer:
# a document or a printed line may hold the words a cut ends with.
_cuts = threading.local()


def note_cut() -> None:
    _cuts.n = cuts() + 1


def cuts() -> int:
    return getattr(_cuts, 'n', 0)


def forget_cuts(n: int) -> None:
    """Back to ``n``: what code read through a tool was cut for the code,
    not for the model."""
    _cuts.n = n

# What a RENDER may cost, which is the result's budget less room for the
# header the tool writes around it (which sentences were shown, where to
# continue). The render is given this and the header is added afterwards, so
# the two together stay inside MAX_RESULT_CHARS.
RENDER_HEADER_ROOM = 100
RENDER_BUDGET = MAX_RESULT_CHARS - RENDER_HEADER_ROOM

# What the query engine will return before it stops. `group` is the backstop
# for grouped rows and `row` the hard cap for ids and entities. Both are high
# on purpose: an aggregate comes back unordered, so the whole group set has to
# arrive for the top of it to be the real top.
GROUP_LIMIT = 100000
ROW_LIMIT = 100000

# What the query tool and run_code's query() ask the engine for: the rows of
# an "ids" or "entities" answer before it is cut, and core's own time limit for
# one query (`*query-timeout-ms*` in plaid.sql.query.exec, which a test holds
# this to). The help texts read both from here.
QUERY_ROWS = 1000
QUERY_SECONDS = 30

# Seconds of computation run_code may spend: over a whole turn's calls, and in
# any one call. Time a host function spends (a load waiting on the server)
# counts toward neither. One call has a cap well under the turn's because a
# single runaway call used to take the whole turn, and every call after it
# then failed at once (survey 2026-12-01 item 2). core/sandbox.py enforces both.
CODE_TURN_SECONDS = 600.0
CODE_CALL_SECONDS = 180.0

#: The longest comment a plan may post, in characters.
COMMENT_MAX_CHARS = 10000

# How many rows a read tool shows by default, and the most it will show when
# asked: (default, cap) for every tool BOTH apps offer. Written once per app
# they drifted apart for no reason anyone could name, so one tool answered with
# a hundred rows in one app and thirty in the other.
#
# The rule for the pair: the smaller default, the larger cap. Context is the
# scarce thing, so a tool asked for nothing in particular gives the short
# answer; and nothing is taken away, because the model can always ask for more.
READ_LIMITS = {
    'list_documents': (50, 500),
    'search': (30, 200),
    'frequency_list': (30, 1000),
    'worklist': (20, 500),
    'comments': (30, 200),
    'recent_changes': (20, 100),
    'query': (50, 500),
    'read_file': (40, 500),
}

# How the audit log is walked: entries per page, newest first, and how many
# pages a filtered read will go back through before it gives up. The log of a
# corpus is long (one real project's is six thousand entries and eight
# megabytes with their ops), so a read stops as soon as it has the rows it was
# asked for.
AUDIT_PAGE = 200
AUDIT_MAX_PAGES = 10

# How many parsed documents this process keeps, across every turn and every
# user of it. Documents are what a corpus walk re-reads most, and a parsed one
# is large, so this is a memory budget as much as a hit rate: raising it is
# how an operator with room trades memory for round trips.
DOC_CACHE_SIZE = 400

# What one reply's citations may cost. A citation is resolved against the
# documents the turn already read; past that it fetches, so the fetching is
# what needs a budget.
MAX_CITATIONS = 40       # citations resolved in one reply
MAX_FOCUS = 20           # marked items in one citation
CITE_DOC_BUDGET = 8      # documents one reply's citations may fetch that the turn did not read

# Documents one change over a scope may name. Past it the model goes in
# passes, because the plan is stored in the conversation record and the
# documents it pins are stored with it.
MAX_SCOPE_DOCS = 100

# Sentences one read_document call renders. The render also has a character
# budget and says which sentences it actually showed, so this is the ceiling
# rather than the promise.
MAX_SENTENCES_PER_READ = 40

# Sentences the conversation keeps a print of (``BaseWorkspace.reads_kept``),
# in one map on its newest reply, for a later turn to tell whether a number
# read then still names the same word or sentence. About 31 bytes each in the
# record as stored (an app's print, 22 characters in the one that keeps one,
# under its number):
# 5,000 fill about 155 KB, against core's 5 MB default for a record. Past it a
# sentence keeps no print and its numbers are not checked (REV-SVB-5).
READ_PRINTS_MAX = 5000

# Numberings of a sentence's words other than the one a read prints, that an
# app's answers showed the model and the conversation keeps
# (``BaseWorkspace.numberings_kept``), oldest first. Each holds its words' ids
# and forms, about 1.6 KB for a sentence of thirty words, so 200 fill at most
# about 330 KB against core's 5 MB default for a record. Past it the oldest
# go: it is the one way a numbering still in the model's transcript stops being
# asked, and a conversation that shows the model 200 numberings it has not
# applied is not one we have seen.
NUMBERINGS_KEPT_MAX = 200

# Documents the project overview names. The rest are in list_documents, which
# pages and filters, and the overview says so.
OVERVIEW_DOCS = 50

# Characters of guideline bodies that go into the system prompt whole. Past
# it only the PINNED ones are inlined and the rest are left to the guidelines tool's read.
# Characters and not tokens: nothing in this package counts tokens, on purpose
# (see the note in core/conversation.py about what the server actually
# measures), and a per-provider-wrong token count would be worse than a plain
# length. About four thousand words, which is a whole small manual, because
# the case worth optimizing for is the project whose manual fits.
GUIDELINES_INLINE_CHARS = 24000

# Example lines a bulk answer shows before "… n more". Enough to see what the
# pattern did, few enough to leave room for the answer around it.
SAMPLE_LINES = 8

# Documents a bulk answer counts by name before "and n more documents". The
# model once invented a per-document breakdown when it was given none.
BY_DOCUMENT_LINES = 10

# Projects one conversation may read, the one it belongs to included. Each
# other project costs a paragraph of the system prompt on every turn, so this
# bounds the prompt as much as the reads. Advertised to the browser as
# ``extras.max_projects``, so the control that adds a project stops at the
# same number the service holds to.
MAX_PROJECTS = 5

# Characters of the system prompt one other project's paragraph may take. Past
# it the paragraph is cut and says where the rest is.
OTHER_PROJECT_CHARS = 3000

# Sentences one document's record in a plan may pin by fingerprint. A plan is
# stored in the conversation record, and each pinned sentence costs about
# seventy bytes there, so a plan reaching more of a document than this is
# pinned to the whole document by its version instead, as every plan was
# before sentences were pinned. An edit anywhere in it then refuses the plan.
PIN_SENTENCES_MAX = 200

# Sentences one plan may pin by fingerprint across all its documents, about
# seventy kilobytes of the record. A plan of a few thousand per-word changes
# over many documents would otherwise store a pin per sentence beside a
# thousand-odd changes, and a record past its budget is refused whole. Past
# it, the documents pinning the most are pinned by their version instead.
PIN_SENTENCES_PLAN_MAX = 1000

# The share of the model's context window the stored transcript may fill
# between turns. The rest is for the system prompt and tool schemas (measured
# and taken off separately), the next message, and the tool results the next
# turn piles up before it answers. The record's own size limit is far larger
# than any window, so this, and not that, is what keeps a long thread
# sendable.
TRANSCRIPT_WINDOW_SHARE = 0.8

# An old assistant reply longer than this many characters is cut to its first
# PRUNED_REPLY_KEPT_CHARS when the transcript is still over its share with
# every old tool result and tool call's arguments dropped (`prune`, its last
# stage). One reply in a conversation that died of its window was 17,530
# characters, and replies were a quarter of what was left. The opening keeps the
# opening, which is where a reply says what it found. The gap between the two
# figures is what makes a cut worth its marker, and a reply cut once is never
# cut again, since it is then shorter than the first figure.
PRUNED_REPLY_OVER_CHARS = 2000
PRUNED_REPLY_KEPT_CHARS = 1000

# Changes one plan may make once its rules are expanded (a rule stored as one
# change counts every change it stands for), asked when a change is staged and
# again when the plan is approved. About thirteen seconds of bulk updates at
# the measured 6,107 values in 3.9 s (Luke, 2026-10-08).
PLAN_MAX_CHANGES = 20000

# Documents one plan may reach. Approval locks each of them, one call each,
# and holds every lock until the last write (Luke, 2026-10-08).
PLAN_MAX_DOCUMENTS = 500

# The longest run of adjacent words frequency_list(ngram=...) counts, in
# every app: past a triple, a pattern search says more than a count.
NGRAM_MAX = 3

# About how many sentences of full analysis one turn does (Luke, 2026-11-11):
# a request for more is done a stretch at a time, the first in this turn
# (core.prompt.IN_STRETCHES). Four of the five output-cap failures on prod
# were whole-story requests (PROD-LOOP). 10 at first, 5 since a stretch of 10
# cost glm-5.3-flash two thirds of its output cap (BENCH-STRETCH, the owner's
# ruling the same day).
STRETCH_SENTENCES = 5


# --- unattended jobs ----------------------------------------------------------
# A job works a project's documents with no person watching, a stretch of
# sentences at a time, one fresh conversation per stretch (the jobs round of
# 2026-11-12, its SPEC and CONTRACT). Every number the worker is held to is
# here, the one home of the agent's job constants.

#: Seconds between the worker's heartbeats while it holds a job.
JOB_HEARTBEAT_S = 30
#: Seconds between the worker's asks for a job while it has none.
JOB_IDLE_POLL_S = 30
#: Target sentences one stretch analyses: the interactive stretch, the one
#: number with measurements behind it.
JOB_STRETCH_SENTENCES = STRETCH_SENTENCES
#: Sentences before a stretch's first target, handed in as context.
JOB_CONTEXT_SENTENCES = 2
#: The most characters one sentence may take as a stretch renders it. A
#: longer one is skipped (reason ``too-long``).
JOB_SENTENCE_MAX_CHARS = 4000
#: The most words a sentence a job takes may hold: every word of it is named
#: in the sentence's writing row, whose analysis core caps at
#: JOB_ANALYSIS_MAX_CHARS (about 15 characters a word). A sentence of more is
#: skipped (reason ``too-long``) (REV-B4-1).
JOB_SENTENCE_MAX_WORDS = 250
#: The most characters of guidelines a job reads. A job inlines every one in
#: every stretch, and refuses a manual past the size the assistant inlines
#: whole rather than reading part of it.
JOB_GUIDELINES_MAX_CHARS = GUIDELINES_INLINE_CHARS
#: Analyses shown per form from each source (people, earlier in the job).
JOB_PRECEDENT_PER_FORM = 3
#: The most characters the precedent block of one stretch may take.
JOB_PRECEDENT_CHARS = 8000
#: The most characters the evidence block of a piece of a job planned in
#: sentences may take: what the app shows of how its words were annotated
#: before and of the entries spelled inside them.
JOB_EVIDENCE_CHARS = 8000
#: The shortest entry form the evidence block looks for inside a word.
JOB_EVIDENCE_MIN_ENTRY = 1
#: The analysed sentences of the project most like its own that a piece of a
#: job planned in sentences is handed: the number an evaluation was run with,
#: not tuned.
JOB_SIMILAR_SENTENCES = 20
#: The most characters those sentences may take: twenty sentences of about
#: 600 characters each with their analyses, under 5,000 tokens of Latin script.
JOB_SIMILAR_CHARS = 12000
#: Model calls one stretch may make. A 21st fails the stretch.
JOB_STRETCH_MAX_ROUNDS = 20
#: The model call that carries the decide-now line.
JOB_STRETCH_DECIDE_AT_ROUNDS = 15
#: The most one call's prompt may count (a third of glm-5.3-flash's input).
JOB_CALL_MAX_PROMPT_TOKENS = 64000
#: A call whose prompt reaches this carries the decide-now line.
JOB_CALL_DECIDE_AT_TOKENS = 48000
#: The most one stretch may send over all its calls.
JOB_STRETCH_MAX_SENT_TOKENS = 600000
#: Seconds the worker waits before it asks a model that did not answer again.
JOB_MODEL_RETRY_S = 300
#: The most one model call of a job's PIECE may write, its reasoning
#: included, below the model's own cap: none (0), the worker's
#: --piece-output-tokens for an operator who wants one. The planning, the
#: report's prose and a chat always keep the model's own cap. Measured
#: 2026-11-16 (BRIEF SP): a ceiling of 12,000 made jobs slower, as long
#: calls were mostly useful work, cut and done again in more pieces.
JOB_PIECE_OUTPUT_TOKENS = 0
#: The most items one call of a piece's tool takes, where an app's tools take
#: many values or links at once (BRIEF SP item 2): the values of a field on
#: every word of a piece of five long sentences, near 1,600 tokens.
JOB_ITEMS_MAX = 100
#: Seconds between asks while people use the model.
JOB_YIELD_POLL_S = 10
#: Seconds the model must have been quiet before the worker calls it.
JOB_YIELD_QUIET_S = 60
#: Seconds after a job's last pause for people that its line still says it
#: takes turns with them, so a job yielding in bursts reads one steady line
#: (RPF-A6).
JOB_YIELD_STEADY_S = 600
#: Seconds after a write by anyone else that a document counts as in use.
JOB_PERSON_QUIET_S = 600
#: Tries for a document's lock, and the seconds between them.
JOB_LOCK_TRIES = 3
JOB_LOCK_WAIT_S = 10
#: How many times a document is put off before it ends ``in-use``, and the
#: seconds a pass that found every put-off document still in use waits.
JOB_DEFER_ROUNDS = 3
JOB_DEFER_WAIT_S = 600
#: The share of a form's job-made words one analysis needs to be made the
#: form's analysis, as (numerator, denominator), compared in whole numbers.
HARMONIZE_MAJORITY = (2, 3)
#: The most entries one list of a job's report holds. The rest are counted.
JOB_REPORT_LIST_MAX = 500
#: Core's cap on a job's report (its JSON in UTF-8, every character written
#: as itself), and what the worker keeps a report under before its prose is
#: added: what does not fit is cut, and counted (REV-JG-2).
JOB_REPORT_MAX_BYTES = 1000000
JOB_REPORT_BUDGET_BYTES = 900000
#: A call to core that failed for a while (a 5xx, a network error, 423 or
#: 429) is tried this many times in a document, waiting JOB_CORE_WAIT_S times
#: the try's number before each next one, and the document is then put off.
JOB_CORE_TRIES = 3
JOB_CORE_WAIT_S = 30
#: Core's caps on what a worker sends (CONTRACT 1, core's to set): the longest
#: decision analysis, in characters, and the most skipped sentences a
#: document row lists. The worker keeps under them, never sends past them.
JOB_ANALYSIS_MAX_CHARS = 4000
JOB_SKIPPED_PER_DOCUMENT = 500
#: The most decisions one call adds, and the most forms one lookup names
#: (core's JOB_DECISIONS_PER_CALL).
JOB_DECISIONS_PER_CALL = 1000
#: The most sentences a plan limited by a search takes (SF). Each is a
#: decision row of its own, sent in the one call that keeps the plan, its
#: summary and its instructions, so core holds the plan with all of them or
#: none: under JOB_DECISIONS_PER_CALL.
JOB_PLAN_SEARCH_MAX_SENTENCES = 900
#: The longest pattern a plan's search keeps: the plan's row holds it twice
#: (as given and as the page says it) under JOB_ANALYSIS_MAX_CHARS.
JOB_PLAN_SEARCH_PATTERN_MAX_CHARS = 200

# A job is the assistant, unattended (the owner's rulings 11 to 14 of
# 2026-11-13, fixer JG). Every part a model context is given has a budget.
#: The largest document worked as one piece, as its message renders it, in
#: the tokens the piece's budget counts (D23: in characters, a document in a
#: script of several tokens a letter passed and then failed before any call):
#: a quarter of JOB_CALL_MAX_PROMPT_TOKENS, which leaves room for the prompt,
#: the tool list and the reads. Measured on the rendered text with the prod
#: model's counter (REV-JR1-R2-1): annotated Latin-script text is about 2.7
#: characters a token, so this lets through what the old gate of 40,000
#: characters did (about 43,000 characters). Bare orthography with
#: apostrophes is about 1.7 (about 28,000 characters), CJK 1.6, Arabic 1.5,
#: Devanagari 1.4,
#: Meitei Mayek and IPA with diacritics 0.9. A larger one is worked in
#: stretches of sentences, and the report says so.
JOB_DOCUMENT_PIECE_MAX_TOKENS = JOB_CALL_MAX_PROMPT_TOKENS // 4
#: The documents the planning context is told of, one line each.
JOB_PLAN_DOCUMENT_LINES = 200
#: The most targets a planning message's document line names as holding
#: something empty, those with the most first, the rest counted (DF1 open
#: point 3: a project with many fields made long lines).
JOB_PLAN_EMPTY_TARGETS = 5
#: Core's cap on a job's setup, in characters of its compact JSON as stored
#: (plaid-core sql/job.clj ``setup-max-chars``): an app's job card is refused
#: when the setup the page builds from it would be longer, so Start job is
#: never refused for it (REV-SU-B-7).
JOB_SETUP_MAX_CHARS = 4000
#: The longest instructions the plan adds for every piece: ``plan_work``
#: cuts longer ones at their last whole sentence within it, and the plan
#: says so (BRIEF PF). They are kept as written in a decision row of their
#: own, so the cap is core's on one row (JOB_ANALYSIS_MAX_CHARS). Every piece
#: is sent them, about 1,000 to 2,000 tokens, beside guidelines of up to
#: GUIDELINES_INLINE_CHARS and a piece of up to JOB_DOCUMENT_PIECE_MAX_TOKENS
#: within JOB_CALL_MAX_PROMPT_TOKENS. The plan's own row holds the rest, its
#: documents as their places in the job (REV-JG-3).
JOB_PIECE_INSTRUCTIONS_MAX_CHARS = JOB_ANALYSIS_MAX_CHARS
#: A piece's note for the report (its last reply), cut at this length.
JOB_NOTE_MAX_CHARS = 400
#: The one report of a job that fills nothing (``report.findings``, RPF-A5):
#: the last reply of the piece that did the work, or the final context's
#: report from several pieces' replies, cut at this length. The final
#: context is handed at most JOB_FINDINGS_MERGE_CHARS of the pieces' replies.
JOB_FINDINGS_MAX_CHARS = 30000
JOB_FINDINGS_MERGE_CHARS = 60000
#: The most changes the job keeps as proposed (the report's list cap). Past
#: it a change is only counted, and the report says how many.
JOB_CHANGES_MAX = JOB_REPORT_LIST_MAX
#: A proposed change's values (what it replaces, what it writes, its words).
JOB_CHANGE_VALUE_CHARS = 300
#: Tables a piece's code may hand the report, and their size: rows, columns
#: and characters a cell keeps. The report holds at most JOB_TABLES_MAX.
JOB_TABLES_PER_PIECE = 5
JOB_TABLES_MAX = 20
JOB_TABLE_ROWS = 200
JOB_TABLE_COLUMNS = 8
JOB_TABLE_CELL_CHARS = 120
#: What the final context is given of the pieces' notes and tables, and the
#: longest prose it writes.
JOB_SUMMARY_NOTES_CHARS = 12000
JOB_SUMMARY_TABLE_CHARS = 16000
JOB_SUMMARY_MAX_CHARS = 3000
