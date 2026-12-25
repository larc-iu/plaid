"""The per-request workspace an app's tools run against.

One turn, one workspace. It holds what the turn has loaded, the plan the turn
is building, and whatever the turn opened and has to release. Reads answer
from it; a tool that proposes a change appends to ``ops`` instead of writing,
and the service hands that list to the user to approve.

What is here is the half that is the same whatever an app annotates: the
document list and how a name resolves against it, the plan's size budget, the
rule that a second change to one target replaces the first, the refusals a
plan owes itself, and the note a tool ends with. An app subclasses this and
adds how ITS documents are loaded, what a plan payload looks like, and the
refusals only it owes (:meth:`BaseWorkspace.guard_op`).
"""

import copy
import difflib
import re
import unicodedata
from contextlib import contextmanager
from typing import Any, Callable, Dict, List, Optional

from plaid_client import uuid7
from plaid_client.constraints import value_set_allows
from plaid_client.provenance import project_role

from . import docload, fingerprint as fp, garble, opkind, rules, work
from .bidi import plain_quote
from .java_regex import matcher
from .limits import PIN_SENTENCES_MAX, PIN_SENTENCES_PLAN_MAX, READ_PRINTS_MAX
from .plan import (PLAN_MAX_OPS, PlanFull, docs_of_op, keep_waiting, kept_values, plan_changes,
                   reserve as core_reserve, waiting_phrase)
from .provenance import Requester
from .tools import ToolError
from .trace import note as trace_note

# A turn that has read a page from the web plans nothing. The page is text by
# a stranger, and nothing it says gets to become a proposed change in the same
# breath: the user sees what was found first, and asks for the change
# separately if they want it.
WEB_READ_REFUSAL = (
    'This turn has read the web, so it cannot also plan changes. Tell the user what you '
    'found and what you would change, and let them ask for it. The next turn can plan it '
    'without looking anything up.')

# A workspace on a project other than the conversation's own reads and never
# stages (see core/reach.py). Said where the change was refused, with both
# names, so the model can still tell the user what it would have planned.
READ_ONLY_REFUSAL = (
    'This conversation plans changes in "{home}" only. Tell the user what you would change in '
    '"{here}" and let them make it there.')

# Nothing is staged for a Reader of the project: core refuses them every
# write, so a plan for them is refused at its first change, not at approval
# (2026-11-17 survey). The role names are the page's.
READER_REFUSAL = ('Only a Writer or Maintainer of {project} can change anything in it, and the person you are acting '
                  'for is a Reader. Nothing was planned. Tell them a Writer or Maintainer of that project has to make '
                  'this change.')

# A turn holds a plan of changes or a job card, never both (the job card,
# `job_card` below): whichever is staged first stands, and the other is
# refused with what to do instead.
JOB_CARD_REFUSAL = (
    'This turn staged a job card, and a turn holds a job card or changes, not both. Offer these changes in '
    'your reply, for the user to ask for in their next message.')


#: Characters a typed document name has in place of the stored one's.
_NAME_FOLDS = str.maketrans({'\u2019': "'", '\u2018': "'", '\u02bc': "'", '\u201c': '"', '\u201d': '"',
                             '\u2013': '-', '\u2014': '-'})


def name_key(name: str) -> str:
    """A document name as it compares with a typed one: NFC, casefolded, curly
    quotes and dashes as typed, whitespace collapsed."""
    folded = unicodedata.normalize('NFC', name).casefold().translate(_NAME_FOLDS)
    return ' '.join(folded.split())


def name_fold(name: str) -> str:
    """A document name as core keeps names apart (ruling 5): NFC, casefolded,
    NFC again, as core's ``document-names/fold``. Two names that fold alike
    cannot both be in a project. The second NFC matters: ``ſ́`` casefolds to
    a decomposed ``ś``."""
    return unicodedata.normalize('NFC', unicodedata.normalize('NFC', name).casefold())


def loose_name_key(name: str) -> str:
    """:func:`name_key` with the spaces around a colon left out."""
    return re.sub(r' ?: ?', ':', name_key(name))


def _typed(name: str, loose: bool = False) -> str:
    """:func:`name_key` (or :func:`loose_name_key`) with the case left as it
    is, for :func:`name_matcher` to fold as the server's search folds it."""
    folded = ' '.join(unicodedata.normalize('NFC', name).translate(_NAME_FOLDS).split())
    return re.sub(r' ?: ?', ':', folded) if loose else folded


def name_matcher(pattern: str) -> Callable[[Optional[str]], bool]:
    """A list_documents pattern over document names: a literal substring
    folded as :meth:`BaseWorkspace.resolve_document_id` folds a name (curly
    quotes and dashes as typed, whitespace, the spaces around a colon), its
    case read as the server's search reads it (java_regex). "Man's hunting
    story" listed nothing for a name with ’ in 3 of 3 runs (2026-10-13
    survey)."""
    tests = [(loose, matcher(_typed(pattern, loose), literal=True, case_insensitive=True)) for loose in (False, True)]
    return lambda name: any(m(_typed(name or '', loose)) for loose, m in tests)


def _quoted(text: str) -> bool:
    """Whether ``text`` is wrapped in a pair of quotes, straight or curly."""
    return len(text) >= 2 and (text[0], text[-1]) in (('"', '"'), ('\u201c', '\u201d'))


def _unquoted(text: str) -> str:
    """A quoted name without its quotes, an escaped inner quote read back
    (core.bidi.escape_name)."""
    return text[1:-1].strip().replace('\\"', '"')


#: The key a staged op carries for its card row while it is in the turn's plan,
#: built when it was staged and stored in the plan's ``changes`` only.
CARD = 'card'


#: How much of a sentence's print (``BaseWorkspace.words_print``) a reference
#: is held to: which sentence it is, then its words, then their parts.
SENTENCE, WORDS, PARTS = 1, 2, 3


def print_part(printed: Optional[str], level: int) -> Optional[str]:
    """The first ``level`` parts of a sentence's print, or None."""
    return None if printed is None else ':'.join(printed.split(':')[:level])


class BaseWorkspace:
    """What one turn holds while its tools run.

    An app answers six things: ``KIND``, its op-kind registry; ``PLAN_NOTE``,
    what counts as one change here, appended to the plan-is-full refusal;
    ``SPAN_KIND``, the kind that sets one value on one token;
    :meth:`make_corpus`, its query helper; :meth:`guard_op`, the refusals
    only it owes when something is staged; and :meth:`clash_message`, its own
    words for a change the plan deletes out from under.
    """

    KIND: Dict[str, opkind.OpKind] = {}
    PLAN_NOTE = ''
    # The app's kind for "one value on one token", which is the only kind
    # :meth:`planned_value` reads. An op of it carries ``layer_id``,
    # ``token_id`` and ``value``. Named by the app rather than here, so no kind
    # of any app's is written into the base.
    SPAN_KIND = ''
    # The app's process-wide cache of parsed documents (a docload.DocCache).
    # An app that sets none reads every document afresh every turn.
    DOC_CACHE = None
    # The app's tool for putting a document back as it was at an instant, named
    # so the change history can say what its `as_of` is for. None where the app
    # has no such tool: the instant is still printed, it is just not offered.
    RESTORE_TOOL = None
    # The fields of the app's parsed sentence that hold the id of something in
    # the document, for telling which sentences a planned change depends on
    # (core/fingerprint.py). Every parsed thing's own ``id`` is one; an app
    # whose sentence holds another entity's id under another name adds it.
    SENTENCE_ID_FIELDS: tuple = ('id',)
    # Keys of the app's changes that name something without the change
    # depending on it, beside the ones every app shares
    # (``fingerprint.ADDRESSING_KEYS``). Anything else carrying an id that no
    # sentence holds pins the change to the whole document.
    NOT_CONTENT_KEYS: tuple = ()
    # The app's sentence in the note on an attached file saying which file
    # goes in through which of its own screens (``filetools.note``).
    FILE_ROUTES = ''

    def __init__(self, client, project, on_progress=None):
        self.client = client
        self.project = project
        self.on_progress = on_progress or (lambda msg: None)
        # The user the turn acts for, set by the service. None (a script, a
        # test) asks no question of who may do what: the server still does.
        self.requester_id: Optional[str] = None
        #: the conversation the turn is in, when it is one (RPF3-C)
        self.conversation_id: Optional[str] = None
        self._requester: Optional[Requester] = None
        self._requester_reviewed: Optional[bool] = None
        self._requester_role: Optional[tuple] = None
        self._doc_list: Optional[List[dict]] = None
        self._docs: Dict[str, Any] = {}
        # The version of each document a corpus-wide change reached, as it
        # stood when the change's query read it (``note_staged_versions``).
        self._staged_versions: Dict[str, Optional[int]] = {}
        self.ops: List[Dict[str, Any]] = []
        # The trace line for the call under way, where the tool knows better
        # than its arguments what it did: a value kept out of a corpus-wide
        # change, or a planned change taken back (``core.keep``). None reads
        # the line off the arguments, as for every other call.
        self.step_label: Optional[str] = None
        # Ops superseded by a later op on the same target this turn, and how
        # many of them a note has already told the model about. Two counters
        # rather than one that is zeroed on being read, because a bulk tool
        # stages through the single-item tool and throws its notes away: what
        # those notes reported would go with them.
        self.replaced = 0
        self.reported_replaced = 0
        # What the plan certainly deletes, kept in step with `ops` as it grows
        # so the doomed-target guard is not a scan of the whole plan per op.
        self._gone: set = set()
        self._gone_at = 0
        self._view = None  # the project and its digest, for the document cache
        self._corpus = None  # the query helper, made on the first corpus-wide read
        #: document id -> the ids of the sentences a read printed to the
        #: model whole (:meth:`note_shown`): what a job's selection counts as
        #: read, never what a tool loaded (REV-JG3-1)
        self.shown: Dict[str, set] = {}
        #: What the conversation's earlier replies showed the model of each
        #: sentence (``conversation.earlier_reads``): document id -> sentence
        #: number as text -> the print of its words. Set by the service. Empty
        #: outside a conversation (a job's piece, a script).
        self.read_before: Dict[str, Dict[str, str]] = {}
        #: The other numberings of sentences' words the conversation's earlier
        #: replies showed the model, as the app kept them
        #: (:meth:`numberings_kept`, ``conversation.earlier_numberings``).
        #: Set by the service, read by the app alone. Empty outside a
        #: conversation.
        self.numberings_before: List[Any] = []
        #: The same for this turn (:meth:`note_numbered`), kept on its reply.
        self.read_now: Dict[str, Dict[int, str]] = {}
        #: What run_code's load() read this turn, the same way: it holds for
        #: the code's own plan() calls (``in_code``) and is kept on the reply,
        #: but a direct tool call in the turn is held to the earlier reads
        #: (REV-SVB-R2-6).
        self.code_now: Dict[str, Dict[int, str]] = {}
        self.in_code = False
        #: The sentences a line of this turn printed a word number of without
        #: printing them whole (:meth:`note_printed`): document id ->
        #: sentence number -> print. Kept on the reply for a sentence that has
        #: no print there, and never a reason not to ask.
        self.printed_now: Dict[str, Dict[int, str]] = {}
        #: Whether the tool call under way stages (a plan tool), set by the
        #: toolkit around each call.
        self.planning = False
        # Set when the operator configured web search. None means the web tools
        # are not offered to the model at all.
        self.web = None
        # The files the user attached to this conversation (a files.Attachments),
        # set by the service before the turn runs. Empty means the file tools are
        # not offered to the model at all, on the same rule as the web tools: a
        # model told it can read a file when there is none goes looking for one.
        self.files = None
        # Set once this turn reads a file that came from the web (a PDF that
        # read_url stored), which counts as reading the web: such a turn
        # cannot also plan, whether or not web lookup is still configured.
        self.read_untrusted = False
        # Stores what read_url fetches as a file of this conversation (a
        # files.FileKeeper), set by the service. None where nothing can be
        # stored, and then a PDF is not read.
        self.keeper = None
        # The scripts of the rare letters this turn could have copied a value
        # from, which a staged value is checked against (see core.garble).
        self.seen = garble.Seen()
        # The turn's code worker (core.sandbox.Session), opened by the first
        # run_code call and released by close().
        self.code = None
        # The turn's document reads. Made on first use so a turn that reads no
        # document opens no thread pool.
        self._reader = None
        # Per document read: which sentence each id in it belongs to.
        self._sentence_indexes: Dict[tuple, Dict[str, set]] = {}
        # Per document read: the provenance of everything in it, by id. Keyed
        # by the object's address and holding the object, so an address a
        # dropped read leaves behind is never mistaken for a new read's.
        self._entity_indexes: Dict[int, tuple] = {}
        # The provenance of things a query returned from a document the turn
        # never loaded, by id, noted where a change is staged from the row
        # (``note_metadata``), so the card can say whose work it replaces.
        self._queried_metadata: Dict[str, Any] = {}
        # The other projects this turn may read (a core.reach.Reach), or None
        # when it reads this project alone. ``home`` is False on the workspace
        # of another project, and ``writable`` False wherever nothing may be
        # staged: both are set by the reach, never by a tool.
        self.reach = None
        self.home = True
        self.writable = True
        # The text of the user's message this turn answers, set by the
        # service, so a tool can hold what it plans against values the user
        # wrote out. '' where there is none.
        self.asked = ''
        # The plan an earlier message staged that still waits on its card
        # (``plan.waiting_plan``), set by the service, and whether a staging
        # result has said this turn's plan replaces it. None where none waits.
        self.waiting: Optional[Dict[str, Any]] = None
        self.reported_waiting = False
        # The documents a call's ``documents`` argument resolved to, by the
        # name a reply uses (core.scope), for its trace. Reset per call.
        self.scoped_documents: Optional[List[str]] = None
        # The job this turn drafted for the user to start (an app's tool
        # stages it, and the reply carries it as ``job``), or None. It is
        # the turn's whole proposal: no change is staged beside it.
        self.job_card: Optional[Dict[str, Any]] = None
        # The searches this turn hands the user to run themselves (an app's
        # tool checks each, and the reply carries them as ``searches``). They
        # change nothing, so a plan or a job card may stand beside them.
        self.search_cards: List[Dict[str, Any]] = []

    def close(self) -> None:
        """Release what the turn held: the code worker and any reads still
        running, if either was opened."""
        if self.code is not None:
            self.code.close()
            self.code = None
        if self._reader is not None:
            self._reader.close()
            self._reader = None

    # --- reading documents ------------------------------------------------

    def load_doc(self, doc_id: str):
        """Read and parse one document. The app answers this. Called on worker
        threads as well as this one, so it may touch the client and the
        project and nothing else on the workspace."""
        raise NotImplementedError

    @property
    def reader(self) -> docload.Reader:
        if self._reader is None:
            cache = self.DOC_CACHE or docload.DocCache(0)
            self._reader = docload.Reader(self.load_doc, cache, self._loading)
        return self._reader

    def _loading(self, line: str) -> None:
        """The reader's line for a document it loads, unless the line the
        turn showed for the call under way (``announced``) already names it,
        with the span the call asked for."""
        shown = getattr(self, 'announced', None)
        if shown and line.endswith('…') and shown.startswith(line[:-1]):
            return
        self.on_progress(line)

    def _version_of(self, entry: dict):
        """The :class:`docload.Stamp` to cache a listed document under, or
        None to read it afresh. A client may opt out, which test doubles do:
        they reuse ids across different content, so a version means nothing
        there.

        An entry that knows its version but not when it was last written (a
        version a query answered) takes the time from the document list when
        the list holds it at that version, and is read afresh otherwise, so no
        document is cached under a key a restored database could repeat."""
        if getattr(self.client, 'no_doc_cache', False):
            return None
        entry = entry or {}
        version = entry.get('version')
        if version is None:
            return None
        if 'time_modified' in entry:
            modified = entry['time_modified']
        else:
            listed = next((d for d in self.documents() if d.get('id') == entry.get('id')), None)
            if listed is None or listed.get('version') != version:
                return None
            modified = listed.get('time_modified')
        if self._view is None or self._view[0] is not self.project:
            self._view = (self.project, docload.view_of(self.project))
        return docload.Stamp(getattr(self.client, 'base_url', None), version, modified, self._view[1])

    def read_ahead(self, wanted, *, once: bool = False) -> None:
        """Start reading documents in the background, a bounded few at a time.

        ``wanted`` is document ids or entries from :meth:`documents`, in the
        order they will be used. The ones already cached or already running are
        skipped, so passing the whole list when only some are wanted costs
        nothing for the rest.

        Only call it where every document WILL be read. A caller that stops
        early leaves a window's worth of reads that nobody wanted, which is
        exactly the cost this is supposed to save.
        """
        listed = None
        pairs = []
        for item in wanted:
            if isinstance(item, str):
                if listed is None:
                    listed = {d['id']: d for d in self.documents()}
                item = listed.get(item) or {'id': item}
            pairs.append((item['id'], self._version_of(item)))
        self.reader.read_ahead(pairs, once=once)

    # --- the corpus helper ------------------------------------------------

    def make_corpus(self):
        """The app's query helper, bound to this workspace."""
        raise NotImplementedError

    @property
    def corpus(self):
        if self._corpus is None:
            self._corpus = self.make_corpus()
        return self._corpus

    def forget_clipping(self) -> None:
        """Forget whether an earlier read in this turn was cut short by the
        engine. Called once per tool call, so each tool answers for its own
        reads rather than for the turn's."""
        if self._corpus is not None:
            self._corpus.forget_clipping()

    def unplaced_lines(self) -> List[str]:
        """The line for each document in which the reads of the tool call
        under way found something the turn's reading cannot place
        (``Corpus.note_unplaced``) and no line of the tool's own said so, and
        forget them."""
        if self._corpus is None:
            return []
        from .corpus import changed_line, hits_in
        from .history import doc_label
        return [changed_line(hits_in(n, doc_label(self, did, plain_quote)))
                for did, n in self._corpus.take_unplaced().items()]

    # --- loading ----------------------------------------------------------

    def documents(self) -> List[dict]:
        if self._doc_list is None:
            self._doc_list = list(self.client.projects.list_documents(self.project.id) or [])
        return self._doc_list

    def current_versions(self) -> Dict[str, Optional[int]]:
        """Every document's version as it stands now, read afresh: the list
        :meth:`documents` keeps is the one the turn first read."""
        return {d['id']: d.get('version')
                for d in self.client.projects.list_documents(self.project.id) or []}

    def note_staged_versions(self, versions: Dict[str, Optional[int]]) -> None:
        """Pin the documents a corpus-wide change reaches to ``versions``,
        read just before its query, so an edit after the query is refused at
        approval and one before it is not. The first reading of a document
        stands. A document the turn loaded keeps the version it was loaded
        at, which its sentence fingerprints were taken from."""
        for did, version in versions.items():
            if did not in self._docs and version is not None:
                self._staged_versions.setdefault(did, version)

    def resolve_document_id(self, document: str) -> str:
        """Accept a document id, an exact name, or an unambiguous prefix.
        Anything but text is refused first: the code's ``load()`` handed the
        ``{"id", "name"}`` pair ``documents()`` returns, and was answered with
        a Python error about ``lower``."""
        if document is not None and not isinstance(document, str):
            raise ToolError('document must be a document\'s name or id, as text. For an entry of documents(), '
                            'pass its "id".', kind='invalid-argument')
        if not document:
            raise ToolError('Name a document (id or exact name); project_overview lists them.', kind='invalid-argument')
        docs = self.documents()
        for d in docs:
            if d['id'] == document:
                return d['id']
        # Without the quotes every read and refusal prints a name in first,
        # an inner quote unescaped ('"French \\"3\\""', core.bidi.qname),
        # then as given ('"Cuento"', REV4-AGENT-6): a quoted label is the
        # document whose name it quotes, never one whose name holds the
        # quotes while another matches it exactly (REV5-AGENT-6).
        names = ([_unquoted(document)] if _quoted(document) else []) + [document]
        by_name: List[dict] = []
        # Exactly, then ignoring case as core keeps names apart (one
        # document at most, ruling 5), then as the names would be typed: a
        # model wrote "children's" for a name with ’ and
        # "COMPLETE:Pear_Story_01" for "COMPLETE: Pear_Story_01" and was
        # refused eight times (2026-10-12 survey).
        for key in (str, name_fold, name_key, loose_name_key):
            for name in names:
                by_name = [d for d in docs if key(d.get('name') or '') == key(name)]
                if by_name:
                    break
            if by_name:
                break
        if len(by_name) == 1:
            return by_name[0]['id']
        if len(by_name) > 1:
            raise ToolError(f'Several documents match {plain_quote(document)}: '
                            + ', '.join(plain_quote(d.get('name') or '') for d in by_name)
                            + '. Name one exactly.', kind='ambiguous')
        starts = [d for d in docs if name_key(d.get('name') or '').startswith(name_key(document))]
        if len(starts) == 1:
            return starts[0]['id']
        keys = {}
        for d in docs:
            keys.setdefault(name_key(d.get('name') or ''), d.get('name'))
        from .history import doc_labels
        close = ', '.join(plain_quote(keys[k]) for k in
                          difflib.get_close_matches(name_key(document), list(keys), n=5, cutoff=0.5))
        elsewhere = self._document_elsewhere(names)
        if elsewhere is not None:
            raise ToolError(elsewhere, kind='not-found')
        labels = doc_labels(self, plain_quote)
        raise ToolError(f'No document "{document}".' + (f' Closest: {close}.' if close else '') + ' Documents: '
                        + ', '.join(labels[d['id']] for d in docs[:50]), kind='not-found')

    def _document_elsewhere(self, names: List[str]) -> Optional[str]:
        """Where a document this project does not have is, among the other
        projects this turn reads: the refusal says so, rather than listing this
        project's documents, which sent a model looking here for one that is
        there (H8-ASSISTANT). None where no other project has it."""
        reach = self.reach
        if reach is None:
            return None
        here = self.project.id
        for project in [reach.home_project, *reach.others]:
            if project.id == here:
                continue
            try:
                docs = reach.workspace(project.id).documents()
            except Exception:  # noqa: BLE001 - a project that cannot be listed has nothing to say here
                continue
            for d in docs:
                stored = d.get('name') or ''
                if any(name_fold(stored) == name_fold(name) for name in names) or d.get('id') in names:
                    where = plain_quote(project.name or project.id)
                    if self.writable and project.id != reach.home_project.id:
                        return (f'{plain_quote(stored)} is in {where}, which this conversation reads '
                                'but does not change. Pass project to read it there.')
                    return f'{plain_quote(stored)} is in {where}. Pass project to read it there.'
        return None

    # --- the plan ---------------------------------------------------------

    def render(self, doc, **kw) -> str:
        """One of this app's documents as the model reads it. Takes
        ``from_sentence``/``to_sentence`` or ``indexes``, a ``budget`` in
        characters, and ``shown_out``, a list the positions of the sentences
        rendered are added to."""
        raise NotImplementedError

    #: What the tool call under way has read (`trace.note`), or None outside
    #: one. The loop sets it before each call, and a call routed to another
    #: project's workspace shares it (`reach.route`).
    reads: Optional[List[Dict[str, Any]]] = None

    def note_read(self, n: int, unit: str, of: Optional[int] = None, which: Optional[str] = None) -> None:
        """Say what the tool call under way showed the model: ``n`` of
        ``unit`` (one of `trace.UNITS`), out of ``of``, and ``which`` ones,
        for its step's label and the summary line."""
        if self.reads is not None:
            self.reads.append(trace_note(n, unit, of, which))

    def note_shown(self, doc, positions) -> None:
        """Keep the sentences of ``doc`` at ``positions`` (1-based) as shown
        to the model: called where a read's text, holding them whole, goes
        back to the model."""
        held = self.shown.setdefault(doc.id, set())
        for i in positions:
            if 1 <= i <= len(doc.sentences):
                held.add(doc.sentences[i - 1].id)
        self.note_numbered(doc, positions)

    def note_numbered(self, doc, positions, code: bool = False) -> None:
        """Keep the print of each sentence of ``doc`` at ``positions``
        (1-based) as this turn showed it to the model, every word number of
        it (REV-SVB-R2-1): only a read that prints all of them calls this
        (read_document and the app's whole-sentence reads, through
        :meth:`note_shown`, and run_code's load()). A line that prints one
        word's number calls :meth:`note_printed` instead, since a print here
        would let another number remembered from the sentence pass. A
        staging call by the numbers is then held to the sentence as shown
        (:meth:`refuse_moved_sentence`). Unlike :meth:`note_shown` it says
        nothing of what a job counts as read."""
        held = (self.code_now if code else self.read_now).setdefault(doc.id, {})
        for i in positions:
            if 1 <= i <= len(doc.sentences) and i not in held:
                printed = self.words_print(doc.sentences[i - 1])
                if printed is None:
                    return
                held[i] = printed

    def note_printed(self, doc, sentence) -> None:
        """Keep the print of ``sentence`` of ``doc``, of which a line (a
        search hit, an example) shows the model one word's number. A later
        turn holds a number into the sentence to it when no read of the whole
        sentence is kept (:meth:`reads_kept`). An older print is never
        replaced by this one: the model may still hold a number from then, and
        only a read of the whole sentence shows it the others."""
        held = self.printed_now.setdefault(doc.id, {})
        if sentence.index not in held:
            printed = self.words_print(sentence)
            if printed is not None:
                held[sentence.index] = printed

    # --- numbers read in an earlier turn ------------------------------------

    def words_print(self, sentence) -> Optional[str]:
        """A short print of a sentence, ``<which sentence>:<its words>:<their
        parts>``. The first part changes when another sentence takes its
        number, the second when a word is added, removed, joined, split or
        retyped, the third when the parts a word is split into change. A
        reference is held to as much of it as it names by number
        (:func:`print_part`): a word's number to the first two, a part's
        number within its word to all three, so a change to a word's parts
        never refuses a word's number. None where the app names no word by
        its number, and then no number is checked."""
        return None

    def reads_kept(self) -> Dict[str, Dict[str, str]]:
        """The conversation's one map of what it read (``read``), for the
        newest reply to keep: the earlier replies' map with this turn's reads
        over it, document id -> sentence number as text -> print (REV-SVB-6).
        A document no longer listed goes (all are kept when the list cannot
        be read), and so does a number past the end of a document this turn
        loaded. A sentence only part of which this turn printed
        (:meth:`note_printed`) is added where the map has none. At most
        :data:`READ_PRINTS_MAX` sentences, this turn's reads first and those
        printed in part last: a sentence past it keeps no print at all and is
        not checked, never against an older one (REV-SVB-5)."""
        merged: Dict[str, Dict[str, str]] = {d: dict(p) for d, p in self.read_before.items() if p}
        turn = [self.code_now, self.read_now]
        for read in turn:
            for doc_id, prints in read.items():
                for n, printed in prints.items():
                    merged.setdefault(doc_id, {})[str(n)] = printed
        for doc_id, prints in self.printed_now.items():
            for n, printed in prints.items():
                merged.setdefault(doc_id, {}).setdefault(str(n), printed)
        if not merged:
            return {}
        try:
            listed = {d.get('id') for d in self.documents()}
        except Exception:  # noqa: BLE001 - the reply must not be lost for a pruning (REV-SVB-R2-5)
            listed = None
        out: Dict[str, Dict[str, str]] = {}
        left = READ_PRINTS_MAX
        order = list(dict.fromkeys((d, str(n)) for read in turn[::-1] for d, prints in read.items()
                                   for n in prints))
        now = set(order)
        order += [(d, n) for d, prints in merged.items() for n in prints if (d, n) not in now]
        for doc_id, n in order:
            doc = self._docs.get(doc_id)
            if ((listed is not None and doc_id not in listed)
                    or (doc is not None and not 1 <= int(n) <= len(doc.sentences))):
                continue
            if left <= 0:
                break
            out.setdefault(doc_id, {})[n] = merged[doc_id][n]
            left -= 1
        return out

    def numberings_kept(self) -> List[Any]:
        """What the newest reply keeps (``numberings`` on the item) of the
        numberings of sentences' words, other than a read's, that this
        conversation's answers showed the model: an app that shows one (a
        change's answer listing a sentence's words as they will be once it is
        applied) holds a later turn's word numbers to it as it holds this
        turn's, since its text stays in the transcript the model reads. A
        list only the app reads, restored into :attr:`numberings_before`, the
        earlier replies' with this turn's, at most
        :data:`NUMBERINGS_KEPT_MAX` numberings. A list and never a map keyed
        by an id, since the client recases a stored value's keys. Empty here:
        an app that shows none keeps none."""
        return []

    def refuse_moved_sentence(self, doc, n: int, ref: str, words: bool = True, parts: bool = False) -> None:
        """Refuse a staging call naming sentence ``n`` (1-based) of ``doc``
        by its number, ``ref`` as given, when it is not as this conversation
        last read it (2026-11-17 survey): with ``words``, a word of it is
        named by number and its words must be as read; with ``parts`` too, a
        part of a word is named by its number within the word, and the word's
        parts must be as read as well; without either, the sentence alone is
        named and the number must still name the sentence read (REV-SVB-12). A sentence read again in this turn
        (:meth:`note_numbered`) and a sentence never read are not asked. The
        refusal names the sentences of the document that have changed since
        they were read, so one read puts them right."""
        if not self.planning or getattr(self, 'restaging', False):
            return
        before = self.read_before.get(doc.id) or {}
        now = {**((self.code_now.get(doc.id) or {}) if self.in_code else {}), **(self.read_now.get(doc.id) or {})}
        if str(n) not in before or n in now:
            return

        level = PARTS if parts else WORDS if words else SENTENCE

        def part(printed: Optional[str]) -> Optional[str]:
            return print_part(printed, level)

        def moved(k: int) -> bool:
            if k in now:
                return False
            if not 1 <= k <= len(doc.sentences):
                return True
            return part(self.words_print(doc.sentences[k - 1])) != part(before[str(k)])
        if not moved(n):
            return
        # The one named first, then at most two more and a count, each a
        # sentence the document still has.
        others = [k for k in sorted(int(k) for k in before if k.isdigit())
                  if k != n and k <= len(doc.sentences) and moved(k)]
        names = [f's{k}' for k in [n] + others[:2]]
        rest = len(others) - 2
        if rest > 0:
            listed = ', '.join(names) + f' and {rest} other sentence{"s" if rest != 1 else ""}'
        else:
            listed = names[0] if len(names) == 1 else ', '.join(names[:-1]) + ' and ' + names[-1]
        one = len(names) == 1
        where = f'{plain_quote(doc.name or "")} {ref}'
        if words:
            what = f'the words of {listed}, or their parts,' if parts else f'the words of {listed}'
            raise ToolError(f'{where}: {what} have changed since this conversation read them. Read '
                            f'{listed if one else "them"} again with read_document and name {"its" if one else "their"} '
                            'words by the numbers it shows now.', kind='conflict')
        raise ToolError(f'{where}: {listed} now name{"s another sentence" if one else " other sentences"} than when '
                        f'this conversation read {"it" if one else "them"}. Read {listed if one else "them"} again '
                        'with read_document and use the numbers it shows now.', kind='conflict')

    def sentence_position(self, doc, item) -> Optional[int]:
        """The position of the sentence a read_document argument names in
        this app's own way, or None to read it as a plain number or reference
        (``s3`` is the third): a stored sentence id, or a number the document
        gives its sentences other than their places."""
        return None

    def sentence_shown(self, doc, sentence) -> int:
        """The number the app shows for ``sentence`` and the tools take back
        (``s3``): its place, unless the app numbers it otherwise (a document
        that goes by its file's numbers)."""
        return sentence.index

    def comment_anchor(self, doc, ref: str) -> str:
        """The id of the token a comment on ``ref`` hangs off, or a refusal
        saying what a comment may sit on."""
        raise NotImplementedError

    def comment_target(self, doc, ref: str, field: Optional[str] = None) -> tuple:
        """(entity_type, entity_id) of the thread on ``ref``, or on its
        ``field`` value. Here a comment sits on a token (:meth:`comment_anchor`)
        and never on a value. An app whose comments can sit on a value
        overrides this."""
        if field:
            raise ToolError('A comment here sits on a sentence or on the document, never on one value.',
                            kind='invalid-argument')
        return 'token', self.comment_anchor(doc, ref)

    def comment_placed(self, doc, ref: Optional[str], field: Optional[str], short: str) -> Dict[str, Any]:
        """Where a planned comment sits and how its card row reads: its
        ``entity_type``, ``entity_id`` and ``anchor_label`` (the caption the
        editor gives that anchor), and its ``label``. ``short`` is the start
        of its text. Raises what refuses it here."""
        raise NotImplementedError

    def comment_ref(self, doc, comment: Dict[str, Any]) -> Optional[str]:
        """Where in ``doc`` a comment's anchor sits, as the reference the tools
        speak, or None when that anchor is gone."""
        eid = comment.get('entity_id')
        if comment.get('entity_type') == 'document':
            return '(the document)' if eid == doc.id else None
        return next((f's{self.sentence_shown(doc, s)}' for s in doc.sentences if s.id == eid), None)

    def plan_payload(self) -> Optional[Dict[str, Any]]:
        """The plan as it is stored for the user to approve, or None when
        nothing is planned: the ops as stored (:meth:`settle_for_payload`),
        the card's rows (:meth:`describe_changes`), the summary
        (:meth:`summarize`) and the documents with their versions, plus what
        :meth:`payload_extra` adds. A card row built when its change was
        staged goes in ``changes`` only."""
        if not self.ops:
            return None
        ops = self.settle_for_payload()
        changes = self.describe_changes(ops)
        # How many changes each row stands for, which the card adds up for
        # every number of changes it shows (REV-RL1-1).
        if len(changes) == len(ops):
            from .plan import row_changes
            for row, op in zip(changes, ops):
                row['count'] = row_changes(op)
        for op in ops:
            op.pop(CARD, None)
        out = {'id': uuid7(), 'summary': self.summarize(self.ops), 'ops': ops,
               'changes': changes,
               'documents': self.touched_documents()}
        # A plan of only kinds that write no value of the assistant's (a
        # confirmation, a deletion): the two approve buttons would write the
        # same, so the card offers one Approve (OpKind.stamped). An op
        # carrying ``discard`` deletes, or leaves the machine's value as the
        # machine's, so it writes no stamp either.
        if not any(self.KIND[op['kind']].stamped and not op.get('discard')
                   for op in ops if op.get('kind') in self.KIND):
            out['stamp_choice'] = False
        out.update(self.payload_extra(ops))
        return out

    def settle_for_payload(self) -> List[Dict[str, Any]]:
        """The ops as the plan stores them. A snapshot: the payload must not
        alias the live list, since it is what the user approves later. Each
        change that replaces a person's work is flagged, and large groups of
        like ops are stored as one (the summary still counts what they stand
        for). An app that settles more first says so here."""
        from .plan import compact_ops
        return compact_ops(self.mark_replaced_work(copy.deepcopy(self.ops)), opkind.compact_spec(self.KIND))

    def describe_changes(self, ops: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """The card's rows for the stored ``ops``: the app's own."""
        raise NotImplementedError

    def summarize(self, ops: List[Dict[str, Any]]) -> str:
        """The plan in one phrase: the app's own."""
        raise NotImplementedError

    def payload_extra(self, ops: List[Dict[str, Any]]) -> Dict[str, Any]:
        """What the app does to the stored ``ops`` once the card is described,
        and the keys of its own the payload carries."""
        return {}

    def touched_documents(self) -> List[Dict[str, Any]]:
        """The documents the plan refers to, with the version each was read at,
        so approval can refuse a plan made against data that has moved on."""
        out: List[Dict[str, Any]] = []
        listed = {d['id']: d for d in self.documents()}
        touched: List[str] = []
        for op in self.ops:
            for did in sorted(docs_of_op(op)):
                if did not in touched:
                    touched.append(did)
        for did in touched:
            doc = self._docs.get(did)
            # Reached by rules alone (core.rules): what they match there is
            # checked by its digest at approval, so the version may move. A
            # document holding other changes too is pinned for those.
            plain = [op for op in self.ops if did in docs_of_op(op) and not rules.is_rule(op)]
            if not plain and doc is not None:
                out.append({'id': did, 'name': doc.name, 'version': doc.version, 'rule': True})
            elif not plain and did in listed:
                out.append({'id': did, 'name': listed[did].get('name'), 'version': listed[did].get('version'),
                            'rule': True})
            elif doc is not None and self._staged_versions.get(did, doc.version) != doc.version:
                # A query of this turn saw it before someone else's edit and
                # the turn read it after: pinned to what the query saw, so
                # approval refuses the plan.
                out.append({'id': did, 'name': doc.name, 'version': self._staged_versions[did]})
            elif doc is not None:
                out.append(self.pinned({'id': did, 'name': doc.name, 'version': doc.version}, doc, plain))
            elif did in listed:
                # Matched by a corpus-wide op without being read: pinned whole
                # by the version its query saw, else by the list's.
                version = (self._staged_versions[did] if did in self._staged_versions
                           else listed[did].get('version'))
                out.append({'id': did, 'name': listed[did].get('name'), 'version': version})
        return self.cap_pins(out)

    # --- which sentences a plan depends on --------------------------------

    def sentence_index(self, doc) -> Dict[str, set]:
        """id -> the sentences of ``doc`` it appears in, once per read."""
        key = (doc.id, doc.version, id(doc))
        if key not in self._sentence_indexes:
            self._sentence_indexes[key] = fp.sentence_index(doc.sentences, self.SENTENCE_ID_FIELDS)
        return self._sentence_indexes[key]

    def op_sentences(self, op: Dict[str, Any], doc) -> Optional[set]:
        """The ids of the sentences of ``doc`` a planned change depends on, or
        None when it depends on the whole document. A scope reads the whole
        document when it is approved, so it is pinned to all of it."""
        if opkind.resolver(self.KIND, op):
            return None
        # A place in the text the plan cannot read again from its token when
        # it is applied would land wherever an edit before it moved the text.
        if not fp.offsets_follow(self.KIND, op):
            return None
        whole = {doc.id, getattr(doc, 'text_id', None)} - {None}
        return fp.sentences_of_op(op, self.sentence_index(doc), whole, self.NOT_CONTENT_KEYS)

    def sentence_print(self, doc, sentence) -> str:
        """The fingerprint of one parsed sentence: everything it holds, its
        offsets counted from its own start, so typing in an earlier sentence
        leaves it as it was (``fp.rebase_offsets`` moves what the plan
        creates to match)."""
        return fp.fingerprint(sentence, origin=sentence.begin)

    def pinned(self, entry: Dict[str, Any], doc, ops: List[Dict[str, Any]]) -> Dict[str, Any]:
        """A touched document's record, with the fingerprint of each sentence
        the plan's changes to it depend on (``sentences``), so an approval
        after an edit elsewhere in the document still goes through. Left
        without them, the whole document is pinned by its version: a change
        that is not about particular sentences, or a plan that holds one."""
        wanted: set = set()
        for op in ops:
            got = self.op_sentences(op, doc)
            if got is None:
                return entry
            wanted |= got
        if not wanted or len(wanted) > PIN_SENTENCES_MAX:
            return entry
        return {**entry, 'sentences': [{'id': s.id, 'print': self.sentence_print(doc, s)}
                                       for s in doc.sentences if s.id in wanted]}

    @staticmethod
    def cap_pins(entries: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """The plan's document records with at most
        :data:`PIN_SENTENCES_PLAN_MAX` sentences pinned between them. Every
        pinned sentence is stored in the conversation beside the plan, so past
        the cap the documents pinning the most are pinned by their version
        instead, most first, until the rest fit."""
        total = sum(len(e.get('sentences') or ()) for e in entries)
        if total <= PIN_SENTENCES_PLAN_MAX:
            return entries
        out = list(entries)
        for i in sorted(range(len(out)), key=lambda i: -len(out[i].get('sentences') or ())):
            if total <= PIN_SENTENCES_PLAN_MAX:
                break
            total -= len(out[i].get('sentences') or ())
            out[i] = {k: v for k, v in out[i].items() if k != 'sentences'}
        return out

    def current_prints(self, doc_id: str) -> Dict[str, tuple]:
        """sentence id -> (its number, its fingerprint) in the document as it
        is now, read afresh, for an approval to compare against the plan's."""
        doc = self.load_doc(doc_id)
        return {s.id: (self.sentence_shown(doc, s), self.sentence_print(doc, s)) for s in doc.sentences}

    # --- whose work a plan replaces -----------------------------------------

    def entity_index(self, doc) -> Dict[str, Any]:
        """id -> metadata for everything in ``doc`` that carries provenance."""
        held = self._entity_indexes.get(id(doc))
        if held is None or held[0] is not doc:
            held = (doc, work.entity_index(doc))
            self._entity_indexes[id(doc)] = held
        return held[1]

    def note_metadata(self, entity_id: Optional[str], metadata: Any) -> None:
        """Keep the provenance a query returned for ``entity_id``, a thing in
        a document this turn may never load, for :meth:`metadata_of`."""
        if entity_id:
            self._queried_metadata[entity_id] = metadata if isinstance(metadata, dict) else {}

    def metadata_of(self, entity_id: str):
        """(found, metadata) for a thing in any document this turn read, or
        one a query returned (:meth:`note_metadata`)."""
        for doc in self._docs.values():
            index = self.entity_index(doc)
            if entity_id in index:
                return True, index[entity_id]
        if entity_id in self._queried_metadata:
            return True, self._queried_metadata[entity_id]
        return False, None

    def replaces_work(self, op: Dict[str, Any]) -> int:
        """How many things a person made or accepted a planned change rewrites
        or removes, as a count of changes: 1 or 0 for a change of one thing,
        by its kind's ``replaces`` (``core.opkind``), and for a corpus-wide
        change the count it was staged with (``work.COUNTED``), since what it
        replaces is found again only when it is approved."""
        if work.COUNTED in op:
            return int(op.get(work.COUNTED) or 0)
        kind = self.KIND.get(op.get('kind'))
        fn = kind.replaces if kind is not None else None
        if fn is None:
            return 0
        for entity_id in fn(self, op) or ():
            if not entity_id:
                continue
            found, metadata = self.metadata_of(entity_id)
            if found and work.protected(metadata):
                return 1
        return 0

    def count_replaced_work(self, ops: List[Dict[str, Any]]) -> int:
        """How many of ``ops`` replace a person's work, for a corpus-wide
        change to carry as :data:`work.COUNTED` when it is stored as one."""
        return sum(self.replaces_work(op) for op in ops)

    def mark_replaced_work(self, ops: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """Flag, on the card's copy of the plan, each change that replaces a
        person's work, with how many changes of a person's it stands for.
        Asked before like changes are folded into groups, which leaves a
        flagged change out (``core.plan.compact_ops``)."""
        for op in ops:
            n = self.replaces_work(op)
            if n:
                op[work.FLAG] = n
        return ops

    def op_target(self, op: Dict[str, Any]):
        """What an op writes to, for last-wins replacement within one plan.
        Each kind declares its own; a kind that can supersede nothing has
        none."""
        return opkind.target_of(self.KIND, op)

    def replacing(self, op: Dict[str, Any]) -> Optional[int]:
        """The index of the planned op this one supersedes, if any: they write
        to the same thing, and the later one wins."""
        key = self.op_target(op)
        if key is None:
            return None
        return next((i for i, prev in enumerate(self.ops) if self.op_target(prev) == key), None)

    @property
    def requester(self) -> Requester:
        """The user the turn acts for (:class:`core.provenance.Requester`),
        whose administrator flag is asked of the server once."""
        if self._requester is None or self._requester.id != self.requester_id:
            self._requester = Requester(self.client, self.requester_id)
        return self._requester

    def requester_is_admin(self) -> bool:
        """Whether the user the turn acts for is an administrator. A read
        that fails answers no, so a tool refuses rather than plan what the
        server would refuse."""
        return self.requester.is_admin()

    def requester_role(self) -> Optional[str]:
        """The role of the user the turn acts for in this project
        ('maintainer', 'writer', 'reader'), from its role lists as the server
        gives them, read once, or None (no role, no user, or a read that
        failed). An app that loads the lists with its project answers from
        them."""
        if self.requester_id is None:
            return None
        if self._requester_role is None:
            try:
                role = project_role(self.client.projects.get(self.project.id), self.requester_id)
            except Exception:  # noqa: BLE001 - unknown: left to the server
                role = None
            self._requester_role = (role,)
        return self._requester_role[0]

    def refuse_reader(self, op: Optional[Dict[str, Any]] = None, tool: Optional[str] = None) -> None:
        """Nothing is staged for a Reader of the project (:data:`READER_REFUSAL`),
        unless they are an administrator. ``op`` is the change asked about, or
        ``tool`` the plan tool called, for an app with one a Reader may use. No user (a script, a test) is left
        to the server."""
        if self.requester_id is not None and self.requester_role() == 'reader' and not self.requester_is_admin():
            raise ToolError(READER_REFUSAL.format(project=plain_quote(self.project.name or '')), kind='not-allowed')

    def requester_reviewed(self) -> bool:
        """Whether the work of the user the turn acts for is reviewed in this
        project (its ``plaid.review`` lists), asked of the server once. Their
        approval is then their own contribution, not a verification. The
        approval asks again (core/approval.py ``_reviewed``): this is for what
        a tool tells the model. A read that fails answers no."""
        if self.requester_id is None:
            return False
        if self._requester_reviewed is None:
            try:
                project = self.client.projects.get(self.project.id)
                self._requester_reviewed = self.requester.reviewed(project)
            except Exception:  # noqa: BLE001 - the tool's wording only
                self._requester_reviewed = False
        return self._requester_reviewed

    def add_op(self, op: Dict[str, Any]) -> None:
        """Append a plan op. An op on a target the plan already touches
        REPLACES the earlier op (last wins), so a corrected instruction never
        yields two writes to one thing. The target key comes from the op's
        kind.

        Every tool that proposes anything comes through here, which is why the
        refusals a plan owes itself live here rather than in the tools.
        """
        self.refuse_read_only()
        self.refuse_reader(op)
        self.refuse_job_card()
        self.refuse_web_read()
        at = self.replacing(op)
        self.refuse_doomed(op, replacing=at)
        self.guard_op(op, replacing=at)
        if at is not None:
            self.ops[at] = op
            self.replaced += 1
            self._gone_at = -1
            return
        self.reserve(1)
        self.ops.append(op)
        if self._gone_at == len(self.ops) - 1:
            self._gone |= opkind.removed_ids(self.KIND, [op], only_certain=True)
            self._gone_at = len(self.ops)

    def replace_op(self, i: int, op: Dict[str, Any]) -> None:
        """Put ``op`` in the plan in place of the op at ``i``: the same change
        restated (moved to its word's new number, recounted, relabelled), not
        a new one, so what is kept about the op it replaces carries over
        (:meth:`op_replaced`)."""
        was = self.ops[i]
        self.ops[i] = op
        self.op_replaced(was, op)

    def op_replaced(self, was: Dict[str, Any], op: Dict[str, Any]) -> None:
        """``op`` restates ``was`` in the plan (:meth:`replace_op`). Nothing
        here: a workspace that keeps something about an op by its identity
        carries it over."""

    def take_back(self, ops: List[Dict[str, Any]]) -> None:
        """Take ``ops`` (these very dicts) out of the plan: a value set back
        to what is stored drops the change planned for it rather than stage
        a write restating it, which an approved plan would stamp as its
        own."""
        gone = {id(op) for op in ops}
        if gone:
            self.ops[:] = [op for op in self.ops if id(op) not in gone]
            self._gone_at = -1

    def add_ops(self, ops: List[Dict[str, Any]]) -> None:
        """Stage a tool's whole batch, or none of it.

        Both refusals are asked of the batch BEFORE any of it is staged: the
        size cap, and the change-to-something-deleted guard. Asked op by op,
        a tool naming four words where the plan deletes the fourth staged
        three of them and then answered with an error, so the user would have
        approved a change the model never told them about.
        """
        self.refuse_read_only()
        self.refuse_reader()
        self.refuse_job_card()
        self.reserve(len(ops))
        # Each op against the plan AS IT STANDS, never against the batch's own
        # earlier ops, so a tool naming four words is refused here before any
        # of them is staged rather than half-way through the loop below.
        for op in ops:
            self.refuse_doomed(op, replacing=self.replacing(op))
        # And whatever the loop still refuses (an app guard that turns on what
        # the batch holds, a clash with the batch's own earlier ops) puts the
        # plan back as it was rather than leaving part of the batch in it.
        with self.staging():
            for op in ops:
                self.add_op(op)

    def garbled(self, args: Any) -> Optional[str]:
        """Why the values the model gave a plan tool, or plan() in run_code,
        may not be staged: a broken character, or a rare script the turn never
        saw (see core.garble). Asked of the arguments and not of the op, since
        an op also carries the label and old values a tool read from the
        project, which the model never typed."""
        return garble.refusal(args, self.seen, self._file_texts)

    def _file_texts(self):
        # A file this conversation's assistant saved vouches for nothing: what
        # it holds may have been typed.
        for a in self.files or ():
            if getattr(a, 'made', False):
                continue
            try:
                yield a.text()
            except Exception:  # noqa: BLE001 - a file that cannot be read was not copied from
                continue

    def refuse_read_only(self) -> None:
        """Nothing is staged on a workspace that may only be read: another
        project's, in a conversation that belongs to one project."""
        if not self.writable:
            home = self.reach.home_project.name if self.reach is not None else ''
            raise ToolError(READ_ONLY_REFUSAL.format(home=home, here=self.project.name), kind='not-allowed')

    def refuse_web_read(self) -> None:
        """Nothing is staged in a turn that read text from the web
        wherever it is stored: neither a change nor a job card."""
        if (self.web is not None and getattr(self.web, 'read', False)) or self.read_untrusted:
            raise ToolError(WEB_READ_REFUSAL, kind='not-allowed')

    def refuse_job_card(self) -> None:
        """Nothing is staged in a turn that drafted a job card."""
        if self.job_card is not None:
            raise ToolError(JOB_CARD_REFUSAL, kind='not-allowed')

    @contextmanager
    def staging(self):
        """All of one tool call's changes, or none of them.

        A tool that stages more than once (a loop over documents, a change and
        the reference repairs it carries, a plan op beside a change to the
        plan itself) leaves the first half in the plan when the second is
        refused, while the model is told the call failed. The user is then
        offered changes nobody described to them, which is the outcome an
        approval card exists to prevent.

        :meth:`add_ops` is the same promise for one batch of like ops. Use
        this where a tool stages in more than one call.
        """
        saved = self.snapshot()
        try:
            yield
        except BaseException:
            self.restore(saved)
            raise

    def snapshot(self) -> Dict[str, Any]:
        """What :meth:`restore` puts back. An app whose tools carry state
        beside the plan (entries a plan creates, patches it builds up) adds it
        here and in :meth:`restore`, in one pair, so no tool has to remember
        which halves of the turn a rollback owes."""
        return {'ops': list(self.ops), 'replaced': self.replaced,
                'reported_replaced': self.reported_replaced}

    def restore(self, saved: Dict[str, Any]) -> None:
        self.ops[:] = saved['ops']
        self.replaced = saved['replaced']
        self.reported_replaced = saved['reported_replaced']
        # The plan changed by something other than add_op, and a restore can
        # land on the length the watermark holds with different ops under it.
        self._gone_at = -1

    def refuse_exclusive(self, kind: Optional[str], replacing: Optional[int] = None) -> None:
        """An op of a kind tagged EXCLUSIVE is the only op in its plan, BOTH
        WAYS ROUND: nothing joins a plan that holds one, and one does not join
        a plan that holds anything.

        The two halves were written apart, the first in each app's
        ``guard_op`` and the second in each app's restore tool, so a second
        exclusive kind would have got the first half by being declared and the
        second not at all. ``kind`` is what is being staged, or None where the
        caller is asking the question early, before it has built an op.
        """
        exclusive = opkind.shaped(self.KIND, opkind.EXCLUSIVE)
        planned = [o for i, o in enumerate(self.ops) if i != replacing]
        if kind in exclusive:
            if planned:
                raise ToolError(self.exclusive_message(staging_it=True), kind='conflict')
        elif any(o.get('kind') in exclusive for o in planned):
            raise ToolError(self.exclusive_message(staging_it=False), kind='conflict')

    def refuse_exclusive_early(self, op: Dict[str, Any]) -> None:
        """:meth:`refuse_exclusive` asked of the op a tool is ABOUT to stage,
        for a tool with expensive work to do first (a restore asks the server
        what it would change).

        It asks with the ``replacing`` the funnel will use, so the early
        answer and the real one cannot differ. Asked without it, an early
        refusal was stricter than the staging one: it refused a second change
        of a kind whose registry entry says the second REPLACES the first, so
        a model correcting what it had just planned had to discard the plan.
        """
        self.refuse_exclusive(op.get('kind'), replacing=self.replacing(op))

    def exclusive_message(self, staging_it: bool) -> str:
        """What to tell the model about a change that owns its whole plan.
        ``staging_it`` is True when that change is the one being staged and
        the plan already holds something else. An app names the change."""
        if staging_it:
            return ('This change rewrites what everything else in the plan addresses, so it must be a '
                    'plan of its own. Discard the plan first (discard_plan), or let the user approve '
                    'it and ask for this afterwards.')
        return ('The plan holds a change that rewrites what this one addresses, and it must be '
                'approved on its own. discard_plan first, or let the user approve it and plan this '
                'afterwards.')

    def guard_op(self, op: Dict[str, Any], replacing: Optional[int] = None) -> None:
        """The refusals only this app owes when something is staged. The
        ``replacing`` index is the op this one supersedes, which is not part of
        the plan any more."""
        self.refuse_exclusive(op.get('kind'), replacing=replacing)
        self.refuse_off_list(op)

    def staged_values(self, op: Dict[str, Any]) -> List[tuple]:
        """``(layer id, value)`` for each annotation value ``op`` writes. None
        here: an app names the kinds of its own that carry one."""
        return []

    def value_rules(self, layer_id: str) -> tuple:
        """``(field name, value-set rules)`` stored on a layer, as the server
        enforces them on a person's value. No rules by default."""
        return '', []

    def refuse_off_list(self, op: Dict[str, Any]) -> None:
        """A value a layer's stored value-set rule refuses. The plan is stamped
        a person's work, so the server would refuse the whole of it at
        approval (R1-DEBT-CORE-4). Refused here, the model can correct it."""
        for layer_id, value in self.staged_values(op):
            self.refuse_value(layer_id, value)

    def refuse_value(self, layer_id: str, value) -> None:
        """``value`` on layer ``layer_id``, refused when a stored value-set
        rule of the layer does not take it."""
        name, rules = self.value_rules(layer_id)
        for rule in rules:
            if not value_set_allows(rule, value):
                listed = list(rule.get('values') or [])
                shown = ', '.join(listed[:60]) + (f' and {len(listed) - 60} more' if len(listed) > 60 else '')
                raise ToolError(f'"{value}" is not on the list {name or "this layer"} is held to, so '
                                f'the plan would be refused. Allowed: {shown}', kind='invalid-argument')

    def reserve(self, n: int) -> None:
        """Refuse BEFORE staging what would push the plan past what a record
        can hold, so a tool never leaves half of its changes behind."""
        try:
            core_reserve(len(self.ops), n, self.PLAN_NOTE, PLAN_MAX_OPS)
        except PlanFull as e:
            raise ToolError(str(e), kind='too-large') from None
        # A rule stored as one op stands for many changes, which count too.
        from . import rules
        full = rules.too_many(self.KIND, self.ops, n)
        if full:
            raise ToolError(full, kind='too-large')

    def certainly_gone(self) -> set:
        """What the plan certainly deletes. Rebuilt whenever the plan was
        changed by something other than :meth:`add_op` (a dropped change, a
        discarded plan), which the length or the invalidated watermark says."""
        if self._gone_at != len(self.ops):
            self._gone = opkind.removed_ids(self.KIND, self.ops, only_certain=True)
            self._gone_at = len(self.ops)
        return self._gone

    def refuse_doomed(self, op: Dict[str, Any], replacing: Optional[int] = None) -> None:
        """A change to something this plan certainly deletes, or a delete of
        something this plan already changes, in either order.

        The same clash used to be found only when the plan was applied, and
        the change was then dropped from a card the user had already approved.
        """
        if replacing is None:
            planned, gone = self.ops, self.certainly_gone()
        else:
            planned, gone = [o for i, o in enumerate(self.ops) if i != replacing], None
        clash = opkind.delete_clash(self.KIND, planned, op, gone)
        if clash:
            raise ToolError(self.clash_message(*clash), kind='conflict')

    def clash_message(self, victim: Dict[str, Any], killer: Optional[Dict[str, Any]]) -> str:
        """What to tell the model when one change in the plan writes to what
        another deletes. The registry names the pair; an app overrides this
        where its own kinds have a clearer way to say what happened, so the
        wording is the app's and the rule stays the funnel's."""
        return opkind.clash_message(victim, killer)

    def planned_value(self, layer_id: str, token_id: str, current: str) -> str:
        """The value a span will have once the plan runs (a planned op wins
        over the stored value), so a second tool in the same turn reads what
        the first one planned."""
        if not self.SPAN_KIND:
            raise NotImplementedError('this app has declared no kind that sets a value on a token')
        for op in self.ops:
            if op.get('kind') == self.SPAN_KIND and op.get('layer_id') == layer_id \
                    and op.get('token_id') == token_id:
                return op.get('value') or ''
        return current

    # --- what the plan tools ask (core.plan.plan_status, discard_plan) of an
    # app whose plan holds more than its ops ------------------------------------

    def plan_view(self) -> List[Dict[str, Any]]:
        """The plan's entries as plan_status lists them: as the card will show
        them."""
        return self.ops

    def after_discard(self) -> None:
        """What the app clears with the plan's ops."""

    def warned(self, text: str) -> str:
        """``text``, a warning a planning tool adds to its answer (a change
        that removes what the user may not have asked to remove, a role the
        user named that the plan leaves out), recorded so a run_code whose
        plan() answers go unprinted still hears of it (``sandbox.Tally``)."""
        if text and text.strip():
            if not isinstance(getattr(self, 'warnings', None), list):
                self.warnings = []
            self.warnings.append(text.strip())
        return text

    def superseded_note(self) -> str:
        """The earlier changes this turn superseded that nothing has reported
        yet, and '' when there are none.

        A watermark rather than a counter it empties: a bulk tool stages
        through the single-item tool and throws its notes away, so a counter
        read there would take what those notes would have said with it.
        """
        out = self.waiting_note()
        new = self.replaced - self.reported_replaced
        if new <= 0:
            return out
        self.reported_replaced = self.replaced
        return out + (f' {new} earlier planned change{"s" if new != 1 else ""} on the same '
                      f'target{"s" if new != 1 else ""} superseded.')

    def waiting_note(self) -> str:
        """Said once, by the first staging of a turn while a plan from an
        earlier message waits: the card will hold this turn's plan alone. A
        model that added 19 changes told the user the plan held the 114 before
        them too, and the 114 never landed (2026-10-12 survey)."""
        if not self.waiting or not self.ops or self.reported_waiting:
            return ''
        self.reported_waiting = True
        return (f' This replaces {waiting_phrase(self.waiting)}, which the user can no longer approve. '
                + keep_waiting())

    def planned_note(self, n: int, what: Optional[str] = None) -> str:
        """What a tool that staged ``n`` changes says back. ``what`` says it
        instead when the changes are one row on the card (a rule's values).
        The plan's size is counted as the card counts it (``plan_changes``)."""
        view = self.plan_view()
        held, kept, rows = plan_changes(view), kept_values(view), len(view)
        # plan_status numbers the entries, not the changes.
        entries = '' if rows == held + kept else f' in {rows} numbered entr{"y" if rows == 1 else "ies"}'
        also = f' and {kept} kept value{"s" if kept != 1 else ""}' if kept else ''
        return (f'Planned {what or str(n) + " change" + ("s" if n != 1 else "")} (nothing is written until '
                f'the user approves; the plan now holds {held} change{"s" if held != 1 else ""}{also}{entries}). '
                'Describe the plan to the user in your reply.'
                + self.superseded_note())
