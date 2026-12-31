"""The per-request workspace the interlinear tools run against.

Everything is deliberately IGT-shaped and id-free on the model's side: it
reads compact interlinear views, addresses things positionally (``s3.w2.m1``),
names fields, orthographies, and lexicon entries by name, and never sees a
layer or token id. The workspace resolves all of that against the live
project and caches what it loads for the length of one turn.

What is shared with the other app's workspace is
:class:`plaid_agent.core.workspace.BaseWorkspace`. What is here is how an
interlinear document and its lexicons are loaded, what a plan payload holds,
and the small helpers every tool module needs to read a reference or cut the
text the way the editor does.
"""

import copy
import functools
import re
import threading
from collections import OrderedDict
from contextlib import contextmanager, nullcontext
from typing import Any, Dict, List, Optional, Tuple

from plaid_client.provenance import PROVENANCE_KEYS, project_role
from plaid_client.workflows.igt.config import is_orthography_key, orthography_name
from plaid_client.workflows.igt.tagsets import (CLOSED, MIXED, gloss_reading_of, mode_rule, morpheme_gloss_reading,
                                               refused_parts, tagset_enforces)

from ..core import docload, opkind
from ..core.fingerprint import fingerprint
from ..core.bidi import plain_quote, qname, qv
from ..core.java_regex import PatternError, matcher
from ..core.plan import change_of, docs_of_op, labelled
from ..core.keep import is_keep
from ..core.refs import read_ref, same_form
from ..core.tools import ADVICE, ToolError, next_step
from ..core.workspace import BaseWorkspace

from . import fit
from .plan import (ANALYSIS, ENTRY_READ, KIND, LEXICON_MAINTAINER, LEXICON_WRITER, MORPHEME_KEY, is_new_key,
                   MORPHEME_WRITERS, SETTINGS_KINDS, TEXT_SHAPE, _found, analysed_morphemes, entry_stamp,
                   lexicon_need, pinned_entry, planned_morpheme, removed_entries, settle_merges)

# Who may change a lexicon's entries, and what a tool says to anyone else. A
# lexicon belongs to one project, its home, and its rights are that project's
# roles, as core holds them: a writer of the home adds entries and changes
# anything stored on one (its fields, type, senses, examples and homograph
# order), and only a maintainer of the home renames, merges, deletes or
# restores entries. Another project may link the lexicon (it borrows it): there
# words link to its entries and no entry is changed. The assistant reads only
# the roles of the project it works in, so a borrowed lexicon is read only here
# whoever asks, and is changed from its own project.
# Which ops need which is the registry's (``lexicon_right``), and the lexicon an
# op writes is its ``vocab_id`` or that of the entry it is placed at.
# Each refusal is its fact and the chat's step, which a job's piece is not
# told (REV-JR2-5): the chat reads the two joined by a space, as before.
MAINTAINER_ACTS = ('Only a Maintainer of {project} can rename, merge, delete or restore entries of the lexicon '
                   '{lexicon}, and the person you are acting for is not one. Nothing was planned.',
                   'Tell them a Maintainer of that project has to make this change.')
WRITER_ACTS = ('Only a Writer or Maintainer of {project} can change the lexicon {lexicon}, and the person you '
               'are acting for is {role}. Nothing was planned.',
               'Tell them a Writer or Maintainer of that project has to make this change.')
BORROWED = ('The lexicon {lexicon} belongs to another project and is read only here: words link to its entries, '
            'and no entry is added or changed. Nothing was planned.',
            'Tell the user its entries are changed in its own project, by a Writer or Maintainer of that project.')

# The kinds of field a staged value may be for besides an annotation field's
# layer (Workspace.staged_values).
DOC_FIELD = 'document metadata'
ENTRY_FIELD = 'entry field'
# The entry metadata key holding an entry's type.
MORPH_TYPE_KEY = 'morphType'


#: How the app reads an affix's gloss (``glossReadingOf``): with no fall-back,
#: the strictest reading a mixed tagset has.
BOUND_READING = {'bound': True, 'beside': []}


def tagset_rules(tagset: Optional[dict]) -> List[dict]:
    """The value-set rule a CLOSED tagset holds its field to, as core holds a
    span field to one (``field_constraints``), or none."""
    if not tagset or tagset.get('mode') != CLOSED:
        return []
    return [{'type': 'value-set', 'values': [t['value'] for t in tagset.get('values') or []],
             'delimiters': tagset.get('delimiters') or '', 'parts': 'all'}]
from .project import (BAD_REF, MARKERS, MORPHEMES_OFF, IgtProject, IgtDoc, Morpheme, Sentence, Word,
                      VIRTUAL_PREFIX, format_legend, is_virtual, shown_link_holder,
                      load_document, read_view, render_document, resolve)
from .lexview import FLEX_MORPH_TYPES, LexView, _dict_hits, entry_line
from .tagsets import SETTINGS_APART, SETTINGS_APART_NEXT
from .notes import NOTE_KINDS, TOOL as NOTE_TOOL, guard_notes, note_ops
from .fields import FIELDS_APART, FIELDS_APART_NEXT, KIND as FIELD_KIND
from .vocab import ENTRY_IMPORT_STAMP_KEYS, PARENT_KEY, RESERVED_ITEM_KEYS, fields_for_item, morph_type_of
from plaid_client.workflows.igt.senses import entry_morph_types

MAX_DOCS_PER_SEARCH = 1000

# The entry types an affix marker on a form names, as the app's morph types.
_SUFFIXES = frozenset({'suffix', 'suffixing interfix'})
_PREFIXES = frozenset({'prefix', 'prefixing interfix'})
_INFIXES = frozenset({'infix', 'infixing interfix'})
# What an entry_id is, said where one names nothing. The model is shown ids
# only where a tool gave them.
_ENTRY_ID_IS = 'entry_id takes only an id a tool gave (create_entry, or a list of candidates).'
AFFIX_TYPES = _SUFFIXES | _PREFIXES | _INFIXES | frozenset({'circumfix', 'simulfix', 'suprafix', 'clitic',
                                                            'enclitic', 'proclitic'})


def marked_types(form: str) -> frozenset:
    """The morph types the markers on ``form`` name ("-ka" a suffix, "ka-" a
    prefix, "-ka-" an infix, "=ka" an enclitic, "ka=" a proclitic), or the
    empty set for a bare form."""
    f = (form or '').strip()
    lead, trail = f[:1], f[-1:]
    if len(f) < 2:
        return frozenset()
    if lead == '-' and trail == '-':
        return _INFIXES
    if lead == '-':
        return _SUFFIXES
    if trail == '-':
        return _PREFIXES
    if lead == '=':
        return frozenset({'enclitic', 'clitic'})
    if trail == '=':
        return frozenset({'proclitic', 'clitic'})
    return frozenset()

# What counts as one change here, appended to the plan-is-full refusal.
PLAN_NOTE = ('A corpus-wide replace or respell counts as one change, and so does a whole '
             "document's confirm, however many values it covers.")

# The keys of a change that may name an unsegmented word's derived morpheme.
VIRTUAL_KEYS = ('token_id', 'morpheme_id')


def virtual_at(project: IgtProject, w: Word) -> Dict[str, Any]:
    """Where the derived morpheme of the word ``w`` is made: the morpheme
    layer, at the word's extent."""
    return {'layer_id': project.morpheme_layer_id, 'text_id': w.text_id, 'begin': w.begin, 'end': w.end}


# Parsed documents, shared across turns and users of this process. See
# plaid_agent.core.docload for what the key covers and what it does not.
_DOC_CACHE = docload.DocCache()

# Lexicons read whole, shared across turns, job pieces and users of this
# process, by server and vocabulary id: ``(time_modified, items)``. Core moves
# a vocabulary's time on every change to it or to any of its entries, so a
# copy is reused only while the vocabulary's record (a few milliseconds to
# read) gives the time it was filed under, as plaid-igt's vocabCache.js does.
# The time is read BEFORE the entries: a change landing between the two reads
# leaves the copy under the older time, and the next read takes it again. A
# job read an 8,000-entry lexicon (1.6 MB) twice a piece, 1,367 times in one
# job (SCL2-6). Every reader is handed a list of its own over the same entry
# dicts, which no reader edits (a plan's edits go to ``item_patches``).
_LEXICONS: 'OrderedDict[tuple, tuple]' = OrderedDict()
_LEXICONS_LOCK = threading.Lock()
LEXICONS_KEPT = 8


# The kinds that rewrite the text itself.
TEXT_KINDS = frozenset(opkind.shaped(KIND, TEXT_SHAPE))

# Documents a plan reaches only through query results that are read when the
# plan is made, to pin them by sentence. Past it the rest are pinned whole, by
# the version the query saw: reading every document of a corpus-wide change to
# spare its approval an edit elsewhere is not worth the wait.
PIN_LOAD_MAX = 50

# The keys of a change that name the entry it writes a link to: a link's
# entry, and the entry a merge moves every link onto.
ENTRY_TARGET_KEYS = ('item_id', 'keep_id')


def _sentence_linking(doc, entry_id: str) -> Optional[str]:
    """The id of the first sentence of ``doc`` holding a link to the entry
    ``entry_id`` (a word's own, a multi-word expression, a morpheme's)."""
    for s in doc.sentences:
        for w in s.words:
            for link in [w.link, *w.mwes, *(m.link for m in w.morphemes)]:
                if link is not None and link.item_id == entry_id:
                    return s.id
    return None


#: A headword number as the app shows it (a subscript) or as a reference
#: field writes it ("kai 1"), read after the subscripts are made digits.
NUMBERED_FORM = re.compile(r'(.+?)\s*(\d+(?:\.\d+)*)', re.S)
#: Without a subscript the number has to stand apart: "ma1" is a form a
#: tone-numbered orthography spells, not "ma" number 1.
SPACED_NUMBER = re.compile(r'(.+?)\s+(\d+(?:\.\d+)*)', re.S)
SUBSCRIPTS = str.maketrans('₀₁₂₃₄₅₆₇₈₉', '0123456789')
TO_SUBSCRIPT = str.maketrans('0123456789', '₀₁₂₃₄₅₆₇₈₉')

class Workspace(BaseWorkspace):
    """One turn's view of an interlinear project: what it has loaded, the
    lexicon it is building on, and the plan it is proposing."""

    KIND = KIND
    PLAN_NOTE = PLAN_NOTE
    SPAN_KIND = 'set_span'
    DOC_CACHE = _DOC_CACHE
    RESTORE_TOOL = 'restore_document'
    # An analysis names the text as well as its word, at the word's own
    # offsets, which the word's sentence's fingerprint holds.
    NOT_CONTENT_KEYS = ('text_id',)

    # A model handed a table of entries staged them one by one (2026-10-12
    # survey).
    FILE_ROUTES = ('A table of lexicon entries goes in through Bulk Add on the lexicon\'s page, not through a '
                   'plan. Bulk Add also takes a column of example sentences and a column of their translations, '
                   'and stores them on the entries as text. Where it will not go in as it is, '
                   'give the user a cleaned copy with save_file.')

    def __init__(self, client, project: IgtProject, on_progress=None):
        super().__init__(client, project, on_progress)
        self._lexicons: Dict[str, List[dict]] = {}
        # vocab id -> (the lexicon list read, entry_morph_types of it).
        self._entry_types: Dict[str, tuple] = {}
        self._views: Dict[tuple, tuple] = {}
        # The metadata an entry will carry once the plan runs, so a second
        # structural tool in one turn reads the tree the first is building.
        self.item_patches: Dict[str, dict] = {}
        self._patch_version = 0
        self.new_entries: Dict[str, dict] = {}  # key -> {form, vocab_id, metadata}
        # sentence id -> every listing of its words a retype's answer showed
        # this turn, each with the print of the sentence it was made from,
        # which stay in the model's context whatever the plan does after
        # (``retyped.shown_listings``). The reply keeps them for later turns
        # (``numberings_kept``).
        self.shown_listings: Dict[str, List[dict]] = {}
        # The grammar notes read this turn, by id, as they were stored then: a
        # change to one is made from what the model saw (``notes._was``).
        self.notes_read: Dict[str, dict] = {}
        # Whether a read this turn printed the format legend (``render``).
        self.legend_shown = False
        # (has a recording, its length) by document, read once a turn
        # (``media.recording_of``).
        self.recordings: Dict[str, Tuple[bool, Optional[float]]] = {}
        self._doc_ids: Dict[str, set] = {}  # document id -> every id the document contains
        # The version of each document a change was staged in from a query
        # without the turn loading it, read as the change was staged
        # (``note_versions``), so the plan is pinned to what the query saw.
        self._query_versions: Dict[str, Optional[int]] = {}
        # Links to morphemes of a planned analysis that a later change to that
        # word's analysis took out of the plan, and how many a note has told
        # the model about (the same watermark pair as `replaced`).
        self.unlinked = 0
        self.reported_unlinked = 0
        # How many links a planned merge leaves to another change (see
        # plan.settle_merges) a note has told the model about. Worked out from
        # the plan whenever a note is written, so it follows the plan down as
        # well as up.
        self.reported_left = 0
        # Changes a planned analysis took out of the plan (see `superseding`)
        # and how many of them a note has told the model about.
        self.analysis_took = 0
        self.reported_took = 0
        # What each rule of the plan found when it was staged, by its target
        # (``core.rules.target``), so a later rule reads the values it leaves.
        self.rule_found: Dict[tuple, List[Dict[str, Any]]] = {}
        # What each rule was found over (``bulk.sync_rules``): the rules
        # before it and the values the plan kept, so a rule is found again
        # exactly when either changed, however the plan changed.
        self.rule_basis: Dict[tuple, str] = {}
        # While a rule is resolved: the values the plan's earlier rules leave,
        # (layer id, token id) -> (value, the change that leaves it), which
        # ``planned_value`` reads instead of the plan's enumerated changes.
        self._rule_view: Optional[Dict[tuple, tuple]] = None
        # The value stored on each (layer id, token id) a rule found, before
        # any rule of the plan: a chained change's line reads from it to the
        # value the plan writes.
        self.stored_values: Dict[tuple, str] = {}
        # (word id, layer id) -> the values its stored morphemes hold there,
        # as a corpus-wide read found them (:meth:`held_values`).
        self.word_held: Dict[tuple, set] = {}
        # Set by a rule's resolver that read only part of what it would
        # change (``[read, of]``), for the rule to say so (H12-RULES-2).
        self.partial_read: Optional[List[int]] = None
        # Per rule of the plan: how many values of planned analyses it set
        # when it was asked, and how many it is the last to write
        # (``bulk.settle_analyses``).
        self.analysis_hits: Dict[tuple, int] = {}
        self.analysis_last: Dict[tuple, int] = {}
        # Whether a word meets a rule's condition, asked of the stored
        # project (``bulk._meets``).
        self.condition_cache: Dict[tuple, bool] = {}
        # While a rule is resolved: the lexicon entries the plan's changes
        # before it remove (``bulk.resolve_rule``), or None for the plan's.
        self.rule_removed: Optional[frozenset] = None
        # While a rule is resolved: its target (``core.rules.target``), so a
        # rule of the plan found again is not refused for reaching where it
        # reaches itself (``bulk.scope_reaches``).
        self.finding_rule: Optional[tuple] = None
        # How many new entries this turn has made, which numbers each new
        # entry's key (``lexicon``).
        self.entry_no = 0

    # --- rules (core.rules) ---------------------------------------------------

    def rule_found_before(self, key: Optional[tuple]) -> List[List[Dict[str, Any]]]:
        """What the plan's rules BEFORE ``key`` found, in plan order: every
        rule of the plan for a rule not in it yet (it goes last) or None.
        Never a later rule: approval resolves each rule over the earlier ones
        only (REV3-AGENT-1)."""
        from ..core import rules
        out = []
        for op in self.ops:
            if not rules.is_rule(op):
                continue
            t = rules.target(op)
            if t == key:
                break
            if t in self.rule_found:
                out.append(self.rule_found[t])
        return out

    @staticmethod
    def _values_left(found_lists) -> Dict[tuple, tuple]:
        out: Dict[tuple, tuple] = {}
        for found in found_lists:
            for op in found:
                if op.get('kind') == 'set_span':
                    out[(op.get('layer_id'), op.get('token_id'))] = (op.get('value') or '', op)
        return out

    @contextmanager
    def resolving_rules(self, earlier):
        """Resolve a rule over the stored values as ``earlier`` rules (their
        found changes, in plan order) leave them."""
        saved = self._rule_view
        self._rule_view = self._values_left(earlier)
        try:
            yield
        finally:
            self._rule_view = saved

    def note_stored(self, layer_id: str, token_id: str, value: Optional[str]) -> None:
        """What is stored on a value a rule found (:attr:`stored_values`)."""
        self.stored_values[(layer_id, token_id)] = value or ''

    def rule_values(self) -> Dict[tuple, tuple]:
        """(layer id, token id) -> (value, change) the plan's rules leave."""
        if self._rule_view is not None:
            return self._rule_view
        return self._values_left(self.rule_found_before(None))

    def planned_value(self, layer_id: str, token_id: str, current: str) -> str:
        """While a rule is resolved, the value its earlier rules leave (never an
        enumerated change: approval resolves without them). Otherwise an
        enumerated change wins, then the plan's rules, then what is stored."""
        if self._rule_view is not None:
            return self._rule_view.get((layer_id, token_id), (current,))[0]
        for op in self.ops:
            if op.get('kind') == self.SPAN_KIND and op.get('layer_id') == layer_id \
                    and op.get('token_id') == token_id:
                return op.get('value') or ''
            # Kept out of the plan's rules (core.keep): it stays as stored.
            if is_keep(op) and op.get('layer_id') == layer_id and op.get('token_id') == token_id:
                return current
        if any(op.get('matched') is not None for op in self.ops):
            return self.rule_values().get((layer_id, token_id), (current,))[0]
        return current

    def make_corpus(self):
        from .corpus import Corpus
        return Corpus(self)

    def op_sentences(self, op: Dict[str, Any], doc) -> Optional[set]:
        """A change to the text itself is placed by offsets into the whole
        text, which may run past the sentence it names, so it stays pinned
        to the whole document.

        A link names the entry it points at, which lives outside every
        document. Deleting that entry, merging it away or renaming it
        rewrites each link to it and moves the version of each document that
        holds one, so a sentence here that already holds a link to the entry
        is pinned beside the linked word's: one is enough to tell the entry
        is gone. Where no sentence of the document holds one, the entry's
        fate never moved this document's version either."""
        if op.get('kind') in TEXT_KINDS:
            return None
        found = super().op_sentences(op, doc)
        if found is None:
            return None
        for entry_id in {op.get(k) for k in ENTRY_TARGET_KEYS} - {None, ''}:
            holder = _sentence_linking(doc, entry_id)
            if holder is not None:
                found.add(holder)
        return found

    def words_print(self, sentence) -> Optional[str]:
        """Three parts (``BaseWorkspace.words_print``): four hex digits of the
        sentence's id, eight of its id and its words in order (each its token
        and its text), and eight of each word's morphemes' forms in order. A
        word typed in, deleted, joined, split or retyped, or another sentence
        in its place, changes the words part. A word segmented again changes
        the morphemes part alone, so it refuses a morpheme's number and never
        a word's. A value on a word or a morpheme changes neither, and nor
        does the token core makes for an unsegmented word's morpheme when a
        value is first written on it: that morpheme's form is the word's
        either way. 22 characters, one kept per sentence read."""
        return (fingerprint(sentence.id)[:4] + ':'
                + fingerprint([sentence.id, [[w.id, w.surface] for w in sentence.words]])[:8] + ':'
                + fingerprint([[[m.form, m.gaps] if m.gaps else m.form for m in w.morphemes]
                               for w in sentence.words])[:8])

    def numberings_kept(self) -> List[Any]:
        """The listings of sentences' words the conversation's retypes showed
        (``retyped.kept_listings``), held to in a later turn as in this one."""
        from .retyped import kept_listings
        return kept_listings(self)

    def doc_tag(self, doc, show: bool = True) -> str:
        """The ``"<document>" `` prefix on a printed reference: the document's
        name, quoted."""
        return f'{plain_quote(self.corpus.ref_name(doc.id))} ' if show else ''

    def doc_label(self, doc_id: str, quote: bool = False) -> str:
        """How a plan's lines name a document to the person approving them:
        its name, its own in the project (ruling 5). ``quote`` puts it in
        quotes, an inner quote escaped (for prose)."""
        name = self.corpus.doc_name(doc_id)
        return qname(name) if quote else name

    def render(self, doc, from_sentence: int = 1, to_sentence: Optional[int] = None,
               indexes: Optional[List[int]] = None, budget: Optional[int] = None,
               shown_out: Optional[List[int]] = None, fields=None, pointer: bool = True,
               max_sentences: Optional[int] = None) -> str:
        # The legend once a turn: later reads point back at it, and a later
        # document of the same read (``pointer`` False) says nothing.
        view = read_view(self.project, fields) if fields is not None else None
        legend = True if not self.legend_shown else False if pointer else None
        from .media import recording_of
        has, seconds = recording_of(self, doc.id)
        recording = (True, seconds) if has else None
        out = render_document(doc, self.project, start=from_sentence, end=to_sentence, indexes=indexes,
                              ref_name=self.corpus.ref_name(doc.id), budget=budget, shown_out=shown_out,
                              legend=legend, view=view, recording=recording, name=self.link_name,
                              **({'max_sentences': max_sentences} if max_sentences else {}))
        self.legend_shown = self.legend_shown or format_legend(self.project) in out
        return out

    # --- what a comment sits on ------------------------------------------

    def comment_caption(self, doc: IgtDoc, ref: Optional[str], field: Optional[str]) -> tuple:
        """(entity_type, entity_id, caption, what) for a comment on the
        document, a sentence, a word, a morpheme, or one of their field values.
        The caption is the editor's own (commentAnchors.js), so a thread reads
        the same in the Comments tab whoever posted it."""
        if not ref:
            if field:
                raise ToolError('field needs a ref (the annotated sentence, word, or morpheme)',
                                kind='invalid-argument')
            return 'document', doc.id, doc.name or 'This document', doc.name
        obj = resolve(doc, ref)
        if isinstance(obj, Sentence):
            s, w, m = obj, None, None
        else:
            s = resolve(doc, ref.split('.')[0])
            w = obj if isinstance(obj, Word) else resolve(doc, ref.rsplit('.', 1)[0])
            m = obj if isinstance(obj, Morpheme) else None
        where = f'sentence {s.index}'
        if field:
            f = self.project.field(field)
            sp = obj.fields.get(f.name)
            if not sp:
                raise ToolError(f'{ref} has no {f.name} value to comment on', kind='not-found')
            if isinstance(obj, Sentence):
                return 'span', sp.id, f'{f.name} of sentence {s.index}', s.text
            head = f'{f.name} of {m.form}' if m else f'{f.name} of {w.surface}'
            detail = f'in {w.surface}, {where}' if m else where
            return 'span', sp.id, f'{head}, {detail}', m.form if m else w.surface
        if isinstance(obj, Sentence):
            return 'token', s.id, f'Sentence {s.index}', s.text
        if m and m.virtual:
            raise ToolError(f'{ref}: "{w.surface}" is not segmented yet, so its morpheme is the word itself. '
                            f'Comment on the word ({ref.rsplit(".", 1)[0]}).', kind='invalid-argument')
        if m:
            return 'token', m.id, f'{m.form}, in {w.surface}, {where}', m.form
        return 'token', w.id, f'{w.surface}, {where}', w.surface

    def comment_placed(self, doc: IgtDoc, ref, field, short: str) -> Dict[str, Any]:
        # A comment reshapes nothing, so a corpus-wide change in the same plan
        # cannot collide with it. What can is its anchor: a comment on a word,
        # morpheme or value the plan deletes is refused by the certain-delete
        # guard. A text edit is the one case the guard cannot see, since what
        # it deletes is a guess, so the two are refused here.
        from .retyped import resolve_in
        from .tools import refuse_comment_and_text_edit
        if ref:
            resolve_in(self, doc, ref)
        etype, eid, caption, what = self.comment_caption(doc, ref, field)
        where = f'{self.doc_label(doc.id)} {ref} "{(what or "")[:40]}"' if ref else f'"{self.doc_label(doc.id)}"'
        refuse_comment_and_text_edit(self, eid, where, commenting=True)
        return {'entity_type': etype, 'entity_id': eid, 'anchor_label': caption,
                **labelled(where, f'comment "{short}"' + (f' (on {field})' if field else ''))}

    def comment_target(self, doc: IgtDoc, ref: str, field: Optional[str] = None) -> tuple:
        return self.comment_caption(doc, ref, field)[:2]

    def comment_ref(self, doc: IgtDoc, comment: Dict[str, Any]) -> Optional[str]:
        """A sentence, word or morpheme by its reference, and a value by its
        thing's reference and the caption it was posted with."""
        hit = doc.find(comment.get('entity_id'))
        if not hit:
            return super().comment_ref(doc, comment)
        s, w, m = hit
        ref = f's{s.index}' + (f'.w{w.index}' if w else '') + (f'.m{m.index}' if m else '')
        if comment.get('entity_type') == 'span':
            ref += ' ' + (comment.get('anchor_label') or 'value')
        return ref

    # --- loading ---------------------------------------------------------

    def load_doc(self, doc_id: str) -> IgtDoc:
        return load_document(self.client, self.project, doc_id)

    def doc(self, document: str) -> IgtDoc:
        did = self.resolve_document_id(document)
        if did not in self._docs:
            entry = next((d for d in self.documents() if d['id'] == did), {})
            self._docs[did] = self.reader.get(did, self._version_of(entry),
                                              entry.get('name') or '')
        doc = self._docs[did]
        doc.label = self.doc_label(did, quote=True)
        self.give_entry_types(doc)
        return doc

    def entry_types(self, vocab: dict) -> Dict[str, str]:
        """The morph type each entry of lexicon ``vocab`` goes by, its own or
        its headword's, for the entries that go by one, as stored."""
        items = self.lexicon(vocab)
        got = self._entry_types.get(vocab['id'])
        if got is None or got[0] is not items:
            got = self._entry_types[vocab['id']] = (items, entry_morph_types(items))
        return got[1]

    def give_entry_types(self, doc: IgtDoc) -> None:
        """Tell each linked morpheme of ``doc`` the type its entry goes by
        (``Morpheme.entry_type``): a linked morpheme stores no copy of it, and
        what it goes by is read off the entry. A lexicon is read only when a
        morpheme is linked to one of its entries."""
        by_id = {v['id']: v for v in self.project.vocabs}
        for s in doc.sentences:
            for w in s.words:
                for m in w.morphemes:
                    v = by_id.get(m.link.vocab_id) if m.link else None
                    m.entry_type = self.entry_types(v).get(m.link.item_id) if v else None

    def all_docs(self) -> List[IgtDoc]:
        docs = self.documents()
        if len(docs) > MAX_DOCS_PER_SEARCH:
            raise ToolError(f'{len(docs)} documents is too many to scan at once; name a document.', kind='too-large')
        # Every one of them is wanted, so there is nothing to guess at: start
        # them all and take them in order as they land.
        self.read_ahead(docs)
        return [self.doc(d['id']) for d in docs]

    def lexicon(self, vocab: dict) -> List[dict]:
        if vocab['id'] not in self._lexicons:
            self._lexicons[vocab['id']] = self._read_lexicon(vocab)
        return self._lexicons[vocab['id']]

    def _read_lexicon(self, vocab: dict) -> List[dict]:
        """Every entry of ``vocab``: the copy kept in this process while the
        vocabulary's time says it has not changed (``_LEXICONS``), else read
        whole. A client that opts out of the document cache (``no_doc_cache``,
        test doubles that reuse ids) or has no address never keeps one."""
        server = getattr(self.client, 'base_url', None)
        keep = server is not None and not getattr(self.client, 'no_doc_cache', False)
        key, time = (server, vocab['id']), None
        if keep:
            time = (self.client.vocab_layers.get(vocab['id']) or {}).get('time_modified')
            with _LEXICONS_LOCK:
                kept = _LEXICONS.get(key)
                if time is not None and kept is not None and kept[0] == time:
                    _LEXICONS.move_to_end(key)
                    return list(kept[1])
        self.on_progress(f'Reading lexicon "{vocab["name"]}"…')
        layer = self.client.vocab_layers.get(vocab['id'], include_items=True)
        items = list(layer.get('items') or [])
        if keep and time is not None:
            with _LEXICONS_LOCK:
                _LEXICONS[key] = (time, tuple(items))
                _LEXICONS.move_to_end(key)
                while len(_LEXICONS) > LEXICONS_KEPT:
                    _LEXICONS.popitem(last=False)
        return items

    def patch_item(self, item_id: str, metadata: dict) -> None:
        """Record the metadata an entry will have once the plan runs."""
        self.item_patches[item_id] = metadata
        self._patch_version += 1

    def doomed_entries(self) -> frozenset:
        """The entries this plan removes, by delete or by merge."""
        return removed_entries(self.ops)

    def view(self, vocab: dict, removed: bool = False) -> 'LexView':
        """A lexicon with the plan's pending metadata applied and the entries it
        removes left out, with the sense tree over what is left: what the
        lexicon screens would show once the plan is approved.

        With ``removed`` the entries the plan removes are kept, which is the
        lexicon a tool has to resolve a form against before it can say that
        this plan removes what the form names.
        """
        key = (vocab['id'], removed)
        items = self.lexicon(vocab)
        gone = frozenset() if removed else self.doomed_entries()
        got = self._views.get(key)
        if got and got[0] is items and got[1] == (self._patch_version, gone):
            return self._with_new(got[2])
        planned = [{**it, 'metadata': self.item_patches[it['id']]}
                   if it['id'] in self.item_patches else it
                   for it in items if it['id'] not in gone]
        view = LexView(vocab, planned)
        self._views[key] = (items, (self._patch_version, gone), view)
        return self._with_new(view)

    def _with_new(self, view: 'LexView') -> 'LexView':
        """``view`` naming the entries this plan creates in its lexicon by
        their forms, so a reference to one reads as the entry it names."""
        view.planned = {k: e['form'] for k, e in self.new_entries.items() if e.get('vocab_id') == view.vocab['id']}
        return view

    def view_of_item(self, item_id: str, removed: bool = False) -> Optional['LexView']:
        v = self.vocab_of_item(item_id)
        return self.view(v, removed=removed) if v else None

    def entry_name(self, item: dict) -> str:
        """How a refusal names an entry, spelled the way a tool takes it back.

        Asked of the whole lexicon, not of :meth:`view`: the view leaves out
        what the plan removes, so a refusal ABOUT a removal would have only an
        id to name it by, and no line the user could copy into a tool.
        """
        v = self.vocab_of_item(item['id'])
        if v is None:
            return f'"{item.get("form") or item["id"]}"'
        return self.view(v, removed=True).label(item['id'])

    # What a refusal of an entry_id says of ids, the chat's (a job's
    # workspace words its own).

    def entry_id_note(self) -> str:
        return _ENTRY_ID_IS

    def unknown_new_entry(self, entry_id: str) -> str:
        return (f'No entry in this plan has id {entry_id}. A new: id names an entry only within the plan that '
                'created it. Once that plan is approved, name the entry by its form, with its number if several '
                'share it ("gam#2"), as read_lexicon shows it.')

    def refuse_moved_number(self, vocabs: List[dict], form: str, suffix: Optional[str],
                            instead: str = 'Pass entry_id') -> None:
        """Refuse ``form#suffix`` when this plan has moved the numbers beside
        ``form``, so it names another entry than it did. ``instead`` is how
        the caller's tool takes an entry's id."""
        # A "#" number is a POSITION: the headword's among the entries spelled
        # alike, then its own place under that headword. It is read against the
        # plan's view, which leaves out what this plan deletes, so after a
        # planned delete the same suffix names the NEXT item along: "gam#1"
        # names the other gam, and "kwatha#1.1" the sense that was 1.2. Writing
        # to that is a change to an entry nobody asked for, with nothing said,
        # so compare what the suffix names now with what it named before the
        # plan and refuse when they differ. A number whose referent has moved
        # within the turn is not a name.
        gone = self.doomed_entries()
        if suffix is not None and (gone or self.item_patches):
            for v in vocabs:
                names_now = [it['id'] for it in _dict_hits(self.view(v), form, suffix)]
                named_before = [it['id'] for it in _dict_hits(LexView(v, self.lexicon(v)), form, suffix)]
                # A number no entry had before the plan names one entry only.
                if not named_before:
                    continue
                # It still names only the entry this plan removes. Saying THAT
                # is more use than saying the numbers moved, so it is left to
                # the refusal every caller makes about a doomed entry.
                if names_now == named_before or (not names_now and named_before
                                                 and all(i in gone for i in named_before)):
                    continue
                removed = names_now != [it['id'] for it in _dict_hits(self.view(v, removed=True), form, suffix)]
                why = 'deletes or merges away' if removed else 'moves'
                raise ToolError(
                    f'"{form}#{suffix}" is not a name any more: this plan {why} an '
                    f'entry spelled "{form}", so the numbers beside the others have moved. '
                    + ADVICE, kind='conflict',
                    code='entry-gone', advice=f'{instead}, or discard_plan and plan again without that '
                    'change.')

    def find_entry(self, form: Optional[str], lexicon: Optional[str], entry_id: Optional[str],
                   gloss: Optional[str] = None):
        """-> ('existing', item) | ('new', key). Errors list candidates.
        ``gloss`` narrows homographs to entries with that value in any field."""
        if entry_id:
            for key, e in self.new_entries.items():
                if key == entry_id:
                    return 'new', key
            for v in self.project.vocabs:
                for it in self.lexicon(v):
                    if it['id'] == entry_id:
                        return 'existing', it
            if is_new_key(entry_id):
                # A model passed the id an earlier message's plan gave a new
                # entry (2026-10-12 survey).
                raise ToolError(self.unknown_new_entry(entry_id), kind='not-found')
            # A value one of the entry's fields holds, which reads like an id,
            # or the source id an import stamped (an import's
            # "cldfEntry=e107/e107-1", which read_lexicon printed until the
            # stamps were reserved): the bench saw it passed as entry_id 21
            # times in two runs.
            for v in self.project.vocabs:
                view = self.view(v)
                for it in view.items:
                    for k, val in (it.get('metadata') or {}).items():
                        # A part of a sense's key ("e236-1" of "e236/e236-1") names it too.
                        if (k not in RESERVED_ITEM_KEYS or k in ENTRY_IMPORT_STAMP_KEYS) and isinstance(val, (str, int)) \
                                and entry_id.strip() in (str(val).strip(), *str(val).strip().split('/')[1:]):
                            name = view.label(it['id'])
                            part = '' if str(val).strip() == entry_id.strip() else 'part of '
                            what = 'import stamp' if k in ENTRY_IMPORT_STAMP_KEYS else 'field'
                            raise ToolError(f'"{entry_id}" is {part}the {k} {what} of {name}, not an id. Name it '
                                            f'with entry_form {name}, as read_lexicon numbers it. '
                                            f'{self.entry_id_note()}',
                                            kind='invalid-argument')
            raise ToolError(f'No lexicon entry with id {entry_id}. {self.entry_id_note()} Name an entry by its form '
                            'with entry_form ("gam", "gam#2", "kwatha#1.2" for a sense), as read_lexicon shows it.',
                            kind='not-found')

        if not form:
            raise ToolError('Give entry_form (or entry_id).', kind='invalid-argument')
        vocabs = [self.project.vocab(lexicon)] if lexicon else self.project.vocabs
        if not vocabs:
            raise ToolError('This project has no lexicon.', kind='not-found')
        # A "#" suffix is always the number the user is SHOWN beside the
        # form: the dotted number, which names a sense ("kwatha#1.2") or one
        # of several entries spelled alike ("gam#2").
        suffix = None
        if '#' in form:
            form, _, hn = form.rpartition('#')
            suffix = hn.strip()
        self.refuse_moved_number(vocabs, form, suffix)
        gone = self.doomed_entries()
        g = (gloss or '').strip().casefold()

        def has_gloss(meta, view=None):
            # A value one of the entry's FIELDS holds: never the morph type, the
            # provenance or a structural key, which are not what a user quotes.
            # An entry this plan is adding has no view yet, so its own keys
            # stand in for the schema.
            if not g:
                return True
            names = ([f['name'] for f in fields_for_item(view.fields, {'metadata': meta})] if view is not None
                     else [k for k in (meta or {})
                           if k not in RESERVED_ITEM_KEYS and k != 'morphType' and k not in PROVENANCE_KEYS])
            return any(isinstance((meta or {}).get(n), str) and meta[n].strip().casefold() == g for n in names)
        # With a gloss to go on, the senses are searched too: a bare form means
        # the entry, but the value that tells two apart is usually a sense's.
        hits = [(v, it) for v in vocabs
                for it in _hits_in(self, v, form, suffix, has_gloss, deep=bool(g))]
        # A sense this plan has just added carries its entry's form, so a bare
        # form would suddenly name two things. It counts only when there is
        # something to tell it apart by, exactly as an existing sense does.
        # A "#" number is one the app shows, and an entry or sense this plan
        # adds has none until it is made, so a number names only what exists.
        def planned_ok(e):
            if suffix is not None:
                return False
            if g:
                return True
            return not (e.get('metadata') or {}).get('parent')

        news = [(k, e) for k, e in self.new_entries.items()
                if fit.form_key(e['form']) == fit.form_key(form) and (not lexicon or e['vocab_id'] == vocabs[0]['id'])
                and has_gloss(e.get('metadata')) and planned_ok(e)]
        if len(hits) + len(news) == 1:
            return ('existing', hits[0][1]) if hits else ('new', news[0][0])
        if not hits and not news:
            # The lookup ran against the plan's view, which leaves out what the
            # plan removes, so a form naming only a doomed entry came back as no
            # entry at all and the caller's refusal about a doomed entry never
            # fired: the model was told to create what it had just deleted.
            # Resolve it against the lexicon as it was and hand that entry back.
            # Whether the plan may still work on it is the caller's question,
            # asked in one place (`lexicon._refuse_doomed`, and the plan's own
            # delete-clash check for a tool that only names it).
            if gone:
                was = [it for v in vocabs
                       for it in _hits_in(self, v, form, suffix, has_gloss, deep=bool(g), removed=True)
                       if it['id'] in gone]
                # Several entries spelled alike and all of them doomed: no one
                # of them is what the form names, so the refusal stays as it is.
                if len(was) == 1:
                    return 'existing', was[0]
            # A number names only what exists, so a numbered form that names
            # nothing but is spelled as an entry or sense this plan adds is
            # refused with that entry's entry_id, never "create_entry": the
            # model may have read the number off the entry_id it was given.
            if suffix is not None:
                planned = [(k, e) for k, e in self.new_entries.items()
                           if e['form'].lower() == form.lower()
                           and (not lexicon or e['vocab_id'] == vocabs[0]['id']) and has_gloss(e.get('metadata'))]
                if planned:
                    raise ToolError('\n'.join(
                        [f'No lexicon entry "{form}#{suffix}". A number names only an entry that exists. '
                         f'This plan adds "{form}": pass its entry_id.'] + self.entry_lines([], planned)),
                        kind='not-found')
            # The number as the app shows it ("kai₁") or writes it in a
            # reference field ("kai 1") says what "kai#1" says. Read only when
            # the form as given names nothing, so an entry really spelled that
            # way is still the one it names.
            if suffix is None:
                digits = form.translate(SUBSCRIPTS)
                numbered = (NUMBERED_FORM if digits != form else SPACED_NUMBER).fullmatch(digits)
                if numbered and numbered.group(1).strip():
                    return self.find_entry(f'{numbered.group(1).strip()}#{numbered.group(2)}', lexicon,
                                           None, gloss)
            if g:
                # The form names entries, just none with that value: list them
                # with their fields, as for several matches. "think" was
                # refused over a stored "think (II)" with nothing to go on
                # (2026-10-12 survey).
                spelled = [(v, it) for v in vocabs
                           for it in _hits_in(self, v, form, suffix, lambda *_: True, deep=True)]
                unglossed = [(k, e) for k, e in self.new_entries.items()
                             if e['form'].lower() == form.lower()
                             and (not lexicon or e['vocab_id'] == vocabs[0]['id'])]
                if spelled or unglossed:
                    raise ToolError('\n'.join(
                        [f'No entry "{form}" has a field valued "{gloss}". Entries spelled "{form}" (pass '
                         'entry_id, or entry_gloss as one of them gives it):']
                        + self.entry_lines(spelled, unglossed)), kind='not-found')
            hint = ''
            if suffix is not None and any(self.view(v).tree_has_form(form) for v in vocabs):
                hint = (f' Headword "{form}" has no sense {suffix}; lexicon_entry shows the senses '
                        'it has.')
            close, more = self.spelled_close(form, vocabs)
            if close:
                hint += (' Spelled close to it: ' + ', '.join(close)
                         + (f', and {more} more (read_lexicon lists them)' if more else '') + '.')
            raise ToolError(f'No lexicon entry "{form}"' + (f' with a field valued "{gloss}"' if g else '')
                            + '.' + hint + ' Use read_lexicon to look, or create_entry to add one.', kind='not-found')
        raise ToolError('\n'.join(
            [f'Several entries match "{form}"; pass entry_id, entry_gloss (a field value that singles one '
             f'out), or entry_form as the list shows it:'] + self.entry_lines(hits, news)), kind='ambiguous')

    def entry_lines(self, hits, news) -> List[str]:
        """Entries as a refusal lists them to choose from: existing ones
        ``(lexicon, item)`` with their fields, then this plan's new ones
        ``(key, entry)``."""
        lines = []
        for v, it in hits:
            view = self.view(v)
            addr = view.address(it['id'])
            shown = f' form={addr}' if addr != (it.get('form') or '') else ''
            lines.append(f'  id={it["id"]}{shown} {entry_line(it, view)} ({v["name"]})')
        for k, e in news:
            lines.append(f'  id={k} {e["form"]} (new in this plan)')
        return lines

    def spelled_close(self, form: str, vocabs, limit: int = 6) -> Tuple[List[str], int]:
        """``(offered, more)``: the headwords spelled as ``form`` is once affix
        markers, case and Unicode composition are set aside, as their
        entry_form with their type ('entry_form "ka#2" (suffix)'), and how
        many more there are past ``limit``. Offered in a refusal, never taken
        in its place, since a suffix and a root can be spelled alike and be
        two entries.

        Headwords only (a sense is offered by its headword), and those whose
        type the marker names first: "-ka" is a suffix, "ka-" a prefix, "=ka"
        and "ka=" clitics. A FLEx lexicon stores its affixes unmarked, so
        eleven entries spelled "lam" offered roots and senses first and cut
        the suffix that was meant."""
        wanted = marked_types(form)
        hits = []
        for v in vocabs:
            view = self.view(v)
            for it in view.tree.roots:
                if same_form(form, it.get('form'), MARKERS) and (it.get('form') or '') != form:
                    t = morph_type_of(view.tree, it['id']) or ''
                    hits.append((t not in wanted if wanted else bool(t) and t in AFFIX_TYPES,
                                 view.address(it['id']), t))
        hits.sort(key=lambda h: h[0])  # stable: stored order within each group
        out = []
        for _, addr, t in hits:
            shown = f'entry_form "{addr}"' + (f' ({t})' if t else '')
            if shown not in out:
                out.append(shown)
        return out[:limit], max(0, len(out) - limit)

    def entry_shown(self, item_id: Optional[str], form: str) -> str:
        """An entry as a plan card row names it: ``form`` with the number the
        app shows after it, as the app shows it (a subscript, "kai₁", a sense
        "kai₂.₁"), where the form alone does not say which entry it is: a
        sense, or a headword spelled like another. A relink between two of
        them read "kai" → "kai" before, and the card is what is approved.
        Anything else, a new entry and one the plan's lexicon no longer
        holds included, is its form."""
        v = self.vocab_of_item(item_id) if item_id else None
        view = self.view(v) if v is not None else None
        if view is None or item_id not in view.tree.by_id:
            return form
        sense = view.is_sense(item_id)
        num = view.number(item_id) if sense or item_id in view.shared else ''
        if not num:
            return form
        head = view.head_of(item_id) if sense else (view.tree.by_id[item_id].get('form') or form)
        return head + num.translate(TO_SUBSCRIPT)

    def entry_address(self, item_id: Optional[str], form: str) -> str:
        """An entry as a read names it, spelled the way a plan tool takes it
        back: ``form``, with "#" and the number the app shows where the form
        alone does not say which entry it is ("me#2" beside "me#1", a sense
        "kai#2.1"). An entry the plan's lexicon no longer holds is its form."""
        if item_id:
            for v in self.project.vocabs:
                view = self.view(v)
                if item_id in view.tree.by_id:
                    if view.is_sense(item_id) or item_id in view.shared:
                        return view.address(item_id)
                    break
        return form

    def link_name(self, link) -> str:
        """The entry a stored link names, as a read prints it (see
        :meth:`entry_address`)."""
        return self.entry_address(link.item_id, link.form)

    def vocab_of_item(self, item_id: str) -> Optional[dict]:
        """The lexicon an existing entry belongs to."""
        for v in self.project.vocabs:
            if any(it['id'] == item_id for it in self.lexicon(v)):
                return v
        return None

    def requester_role(self) -> Optional[str]:
        """The role of the user the turn acts for in this project, from its
        role lists as loaded with it, or None (no role, or no user)."""
        return project_role(self.project.roles, self.requester_id)

    def lexicon_refusal(self, v: dict, right: str) -> Optional[str]:
        """The refusal of :meth:`lexicon_refusal_parts`, its fact and its
        step joined, or None."""
        parts = self.lexicon_refusal_parts(v, right)
        return None if parts is None else ' '.join(parts)

    def lexicon_refusal_parts(self, v: dict, right: str) -> Optional[Tuple[str, str]]:
        """What a tool says, as its fact and the chat's step, when the user the turn acts for may not make a
        change needing ``right`` (``plan.LEXICON_WRITER`` or
        ``LEXICON_MAINTAINER``) to lexicon ``v``, or None when they may. A
        borrowed lexicon is read only for everyone. In the project's own, the
        role is theirs in this project, and an administrator may do anything.
        No user (a script, a test) is left to the server."""
        if v.get('borrowed'):
            return BORROWED[0].format(lexicon=qv(v['name'])), BORROWED[1]
        if self.requester_id is None:
            return None
        role = self.requester_role()
        if role == LEXICON_MAINTAINER or (right == LEXICON_WRITER and role == LEXICON_WRITER):
            return None
        if self.requester_is_admin():
            return None
        project = qv(self.project.name)
        if right == LEXICON_MAINTAINER:
            return MAINTAINER_ACTS[0].format(project=project, lexicon=qv(v['name'])), MAINTAINER_ACTS[1]
        return (WRITER_ACTS[0].format(project=project, lexicon=qv(v['name']),
                                      role='a Reader' if role == 'reader' else 'not one'), WRITER_ACTS[1])

    def lexicon_rights(self) -> Optional[str]:
        """What the overview says the user the turn acts for may change in
        the project's own lexicons, when that is less than everything, or
        None."""
        if self.requester_id is None or not any(not v.get('borrowed') for v in self.project.vocabs):
            return None
        role = self.requester_role()
        if role == LEXICON_MAINTAINER or role not in (LEXICON_WRITER, 'reader') or self.requester_is_admin():
            return None
        # A job's piece acts for its starter, and has no user (REV-JR2-5).
        who = next_step(self, 'The user', "The job's starter")
        if role == LEXICON_WRITER:
            return (who + " is a Writer here: in this project's own lexicons they may add entries and change what "
                    'is stored on them, and only a Maintainer of this project renames, merges, deletes or restores '
                    'entries.')
        # A Reader keeps grammar notes of their own (`refuse_reader`), which a job never writes.
        return who + (" is a Reader here: no change can be planned for them." if self.UNATTENDED else
                      " is a Reader here: only changes to their own grammar notes can be planned for them.")

    def can_manage_vocab(self, v: dict) -> bool:
        """Whether the user the turn acts for may rename, merge or delete
        the entries of lexicon ``v`` (see :meth:`lexicon_refusal`)."""
        return self.lexicon_refusal(v, LEXICON_MAINTAINER) is None

    def op_fields(self, op: Dict[str, Any]) -> set:
        # An orthography is named as the tools take it, without its key's prefix.
        names = super().op_fields(op)
        key = op.get('key')
        if op.get('kind') == 'set_orthography' and is_orthography_key(key):
            names.add(orthography_name(key))
        return names

    def staged_values(self, op: Dict[str, Any]) -> List[tuple]:
        """Every value ``op`` writes into a field a list may hold: an
        annotation field by its layer id, a document metadata field as
        ``(DOC_FIELD, name)`` and a lexicon entry field, its type among them,
        as ``(ENTRY_FIELD, lexicon id, name)``. :meth:`value_rules` says what
        each may take, so the one check refuses an off-list value of any of
        them (R1-1)."""
        kind = op.get('kind')
        if kind == 'set_span':
            return [(op.get('layer_id'), op.get('value'))]
        if kind == 'set_analysis':
            return [(fv.get('layer_id'), fv.get('value'))
                    for m in op.get('morphemes') or [] for fv in m.get('fields') or []]
        if kind == 'make_examples':
            return [(op.get('field_id'), r['translation']) for r in op.get('rows') or [] if r.get('translation')]
        if kind == 'set_doc_metadata':
            return [((DOC_FIELD, op.get('field')), op.get('value'))]
        if kind == 'create_document':
            return [((DOC_FIELD, k), v) for k, v in (op.get('metadata') or {}).items()]
        if kind == 'set_entry_field':
            v = self.vocab_of_item(op.get('item_id'))
            return [((ENTRY_FIELD, v['id'], op.get('field')), op.get('value'))] if v else []
        if kind == 'create_entry':
            return [((ENTRY_FIELD, op.get('vocab_id'), k), v) for k, v in (op.get('metadata') or {}).items()]
        return super().staged_values(op)

    def value_rules(self, key) -> tuple:
        """``(field name, value-set rules)`` for a key of :meth:`staged_values`:
        an annotation field's stored rules (core enforces them), and for a
        document metadata or entry field the rule its closed tagset makes, as
        the app's screens hold it. An entry's type is held to the types the
        app knows."""
        if isinstance(key, tuple) and key[0] == DOC_FIELD:
            return key[1], tagset_rules(self.project.metadata_tagsets.get(key[1]))
        if isinstance(key, tuple) and key[0] == ENTRY_FIELD:
            _kind, vocab_id, name = key
            if name == MORPH_TYPE_KEY:
                return name, [{'type': 'value-set', 'values': list(FLEX_MORPH_TYPES)}]
            v = next((x for x in self.project.vocabs if x['id'] == vocab_id), None)
            return name, tagset_rules(((v or {}).get('tagsets') or {}).get(name))
        f = self.project.field_by_layer(key) if key else None
        return (f.name, f.value_sets) if f else ('', [])

    def refuse_off_list(self, op: Dict[str, Any]) -> None:
        """The stored rules and closed lists (:meth:`value_rules`), then each
        value as the app's cells, Details page and entry editor check it
        against the field's tagset (``validateValue``), which a mixed tagset
        holds too: a part neither listed nor a lexical gloss is refused."""
        super().refuse_off_list(op)
        for name, tagset, value, reading in self.tagset_values(op):
            if not tagset_enforces(tagset):
                continue
            bad = refused_parts(value, tagset)
            # How the field reads the gloss (an affix's, a stem's beside the
            # word's other stems) only ever refuses more, and an affix's
            # reading the most, so the reading, which may load a document, is
            # looked up only when that one would refuse a part.
            if (not bad and tagset.get('mode') == MIXED and reading is not None
                    and refused_parts(value, tagset, BOUND_READING)):
                bad = refused_parts(value, tagset, reading())
            if bad:
                shown = ', '.join(qv(p) for p in dict.fromkeys(bad))
                listed = [t['value'] for t in tagset.get('values') or []]
                raise ToolError(f'{qv(value)} is not allowed in {name}, which the tagset {qv(tagset.get("name") or "")} '
                                f'governs, and the app refuses it: {shown} {"is" if len(bad) == 1 else "are"} not '
                                f'allowed there. {mode_rule(tagset)} Listed: '
                                + (', '.join(listed[:60]) + (f' and {len(listed) - 60} more' if len(listed) > 60 else '')
                                   if listed else 'nothing'), kind='invalid-argument')

    def tagset_values(self, op: Dict[str, Any]) -> List[tuple]:
        """``(field name, tagset, value, reading)`` for each value ``op``
        writes into a field a tagset governs, ``reading`` None or a function
        giving how the app reads that value (``readingTagset``): a morpheme
        field's by its morpheme and word, an entry field's by the entry's type
        and form (``entryTagsetFor``). A document metadata field's and a word
        field's are read alone."""
        kind = op.get('kind')
        out = []
        if kind == 'set_span':
            f = self.project.field_by_layer(op.get('layer_id'))
            if f is not None and f.tagset:
                reading = ((lambda: self.cell_reading(f, op.get('token_id'), op.get('doc')))
                           if f.scope == 'Morpheme' else None)
                out.append((f.name, f.tagset, op.get('value'), reading))
        elif kind == 'set_analysis':
            chain = op.get('morphemes') or []
            for j, m in enumerate(chain):
                for fv in m.get('fields') or []:
                    f = self.project.field_by_layer(fv.get('layer_id'))
                    if f is None or not f.tagset:
                        continue
                    # A value the word's morphemes already hold is carried,
                    # not changed: the app checks only a changed value, so a
                    # gloss an import left off the list does not lock the word.
                    if fv.get('value') in self.held_values(op.get('word_id'), f):
                        continue
                    word = [{'morph_type': x.get('morph_type'), 'form': x.get('form'),
                             'gloss': next((g.get('value') for g in x.get('fields') or []
                                            if g.get('layer_id') == f.layer_id), '')} for x in chain]
                    out.append((f.name, f.tagset, fv.get('value'),
                                lambda word=word, j=j: morpheme_gloss_reading(word, j)))
        elif kind == 'make_examples':
            f = self.project.field_by_layer(op.get('field_id'))
            if f is not None and f.tagset:
                out += [(f.name, f.tagset, r['translation'], None) for r in op['rows'] if r.get('translation')]
        elif kind in ('set_doc_metadata', 'create_document'):
            given = ({op.get('field'): op.get('value')} if kind == 'set_doc_metadata'
                     else (op.get('metadata') or {}))
            for k, v in given.items():
                t = self.project.metadata_tagsets.get(k)
                if t:
                    out.append((k, t, v, None))
        elif kind in ('set_entry_field', 'create_entry'):
            if kind == 'set_entry_field':
                vocab = self.vocab_of_item(op.get('item_id'))
                given = {op.get('field'): op.get('value')}
            else:
                vocab = next((x for x in self.project.vocabs if x['id'] == op.get('vocab_id')), None)
                given = op.get('metadata') or {}
            tagsets = (vocab or {}).get('tagsets') or {}
            for k, v in given.items():
                t = tagsets.get(k) if k != MORPH_TYPE_KEY else None
                if t:
                    out.append((k, t, v, lambda vocab=vocab: self.entry_reading(vocab, op)))
        return out

    def held_values(self, word_id: Optional[str], f) -> set:
        """The values word ``word_id``'s stored morphemes hold in field ``f``:
        from its document when this turn has loaded it, else as a corpus-wide
        read found them (:attr:`word_held`). The word is looked up by its id
        in each loaded document's index, not by walking every word."""
        for d in self._docs.values():
            hit = d.find(word_id) if word_id else None
            if hit and hit[1] is not None and hit[1].id == word_id:
                return {m.fields[f.name].value for m in hit[1].morphemes if f.name in m.fields}
        return self.word_held.get((word_id, f.layer_id), set())

    def entry_reading(self, vocab: dict, op: Dict[str, Any]) -> Optional[dict]:
        """How the entry editor reads a field of the entry ``op`` sets or
        creates: by the type the entry goes by (its own, else its
        headword's) and its form (``entryTagsetFor``)."""
        tree = self.view(vocab).tree
        if op.get('kind') == 'set_entry_field':
            item = tree.by_id.get(op.get('item_id')) or {}
            return gloss_reading_of(morph_type_of(tree, op.get('item_id')), item.get('form') or None)
        meta = op.get('metadata') or {}
        own = meta.get(MORPH_TYPE_KEY)
        parent = meta.get(PARENT_KEY)
        t = own if isinstance(own, str) and own else (morph_type_of(tree, parent) if parent else None)
        return gloss_reading_of(t, op.get('form') or None)

    def linked_morphemes(self, item_id: str) -> List[str]:
        """The morphemes linked to entry ``item_id`` in the documents this
        turn has loaded, which hold every link to it once its links were
        read (``q_entry_links``)."""
        return [m.id for d in self._docs.values() for s in d.sentences for w in s.words
                for m in w.morphemes if m.link is not None and m.link.item_id == item_id]

    def cell_reading(self, f, token_id: Optional[str], doc_id: Optional[str]) -> Optional[dict]:
        """How the grid reads a value of morpheme field ``f`` in the cell of
        morpheme ``token_id`` (``morphemeGlossReading``): by the type it goes
        by and its form, beside the word's other morphemes' values in that
        field as the plan leaves them. None when its document is not at hand."""
        docs = list(self._docs.values())
        if doc_id and doc_id not in self._docs:
            docs.append(self.doc(doc_id))
        for d in docs:
            for s in d.sentences:
                for w in s.words:
                    k = next((i for i, m in enumerate(w.morphemes) if m.id == token_id), None)
                    if k is None:
                        continue
                    word = [{'morph_type': m.goes_by, 'form': m.form,
                             'gloss': self.planned_value(f.layer_id, m.id, m.fields[f.name].value
                                                         if f.name in m.fields else '')}
                            for m in w.morphemes]
                    return morpheme_gloss_reading(word, k)
        return None

    def guard_op(self, op: Dict[str, Any], replacing: Optional[int] = None) -> None:
        super().guard_op(op, replacing=replacing)
        self.guard_hidden_morphemes(op)
        self.guard_morpheme_change(op, replacing=replacing)
        # Tagset changes are settings, which the app writes with the user's
        # own session when they approve, so they are a plan of their own.
        others = [o for i, o in enumerate(self.ops) if i != replacing]
        # A word of a sentence the plan retypes is renumbered once it is
        # applied: only a word value planned on it as retyped may name it.
        from .retyped import refuse_on_retyped
        refuse_on_retyped(self, op, others)
        # A new field is a plan of its own, apart from tagset changes too: the
        # app writes each kind of settings plan its own way (igt/fields.py).
        field = op.get('kind') == FIELD_KIND
        if others and any((o.get('kind') == FIELD_KIND) != field for o in others):
            raise ToolError(FIELDS_APART, kind='conflict', advice=FIELDS_APART_NEXT)
        guard_notes(op, others)
        settings = op.get('kind') in SETTINGS_KINDS
        if others and any((o.get('kind') in SETTINGS_KINDS) != settings for o in others):
            raise ToolError(SETTINGS_APART, kind='conflict', advice=SETTINGS_APART_NEXT)
        need = lexicon_need(op)
        if need is not None:
            right, vocab_id, item_id = need
            v = (next((x for x in self.project.vocabs if x['id'] == vocab_id), None) if vocab_id
                 else self.vocab_of_item(item_id) if item_id else None)
            refusal = self.lexicon_refusal_parts(v, right) if v is not None else None
            if refusal:
                # The chat's step as advice, never a job's (REV-JR2-5).
                raise ToolError(refusal[0], kind='not-allowed', advice=refusal[1])

    # --- plan --------------------------------------------------------------

    def snapshot(self) -> Dict[str, Any]:
        """The plan, plus the two things a lexicon tool builds up beside it:
        the entries the plan creates and the metadata it is patching. A
        rollback that put only the ops back left a created entry with no op to
        create it, and the next tool read a lexicon holding it.

        Both are copied all the way down: an entry a tool creates and then
        sets a field on is one dict, edited in place, so a shallow copy came
        back from a rollback carrying the edit."""
        return {**super().snapshot(), 'new_entries': copy.deepcopy(self.new_entries),
                'item_patches': copy.deepcopy(self.item_patches),
                'unlinked': self.unlinked, 'reported_unlinked': self.reported_unlinked,
                'reported_left': self.reported_left, 'analysis_took': self.analysis_took,
                'reported_took': self.reported_took,
                # What each rule found and the values stored before them.
                'rule_found': [[list(k), copy.deepcopy(v)] for k, v in self.rule_found.items() if k in self._rule_keys()],
                'rule_basis': [[list(k), v] for k, v in self.rule_basis.items() if k in self._rule_keys()],
                'stored_values': [[*k, v] for k, v in self.stored_values.items()],
                'entry_no': self.entry_no}

    def _rule_keys(self) -> set:
        from ..core import rules
        return {rules.target(op) for op in self.ops if rules.is_rule(op)}

    def restore(self, saved: Dict[str, Any]) -> None:
        super().restore(saved)
        self.new_entries = saved['new_entries']
        self.item_patches = saved['item_patches']
        self.unlinked = saved['unlinked']
        self.reported_unlinked = saved['reported_unlinked']
        self.reported_left = saved['reported_left']
        self.analysis_took = saved['analysis_took']
        self.reported_took = saved['reported_took']
        self.rule_found = {tuple(k): v for k, v in saved['rule_found']}
        self.rule_basis = {tuple(k): v for k, v in saved['rule_basis']}
        self.stored_values = {(layer, token): v for layer, token, v in saved['stored_values']}
        self.entry_no = saved['entry_no']
        self._patch_version += 1

    #: A job's workspace (job.JobWorkspace), where nobody approves a plan.
    UNATTENDED = False

    def refuse_reader(self, op: Optional[Dict[str, Any]] = None, tool: Optional[str] = None) -> None:
        """A Reader keeps grammar notes of their own, so changes to one are
        theirs to approve."""
        if (op or {}).get('kind') not in NOTE_KINDS and tool != NOTE_TOOL:
            super().refuse_reader(op, tool)

    def add_op(self, op: Dict[str, Any]) -> None:
        self.place_virtual(op)
        self.pin_entry(op)
        # When it was staged, among the named values and rules: a rule
        # rewrites a value named before it, never one named after it.
        from .bulk import SEQ, next_seq, sequenced
        if sequenced(op) and SEQ not in op:
            op[SEQ] = next_seq(self.ops)
        # A value or a link on a word or sentence a planned merge takes: the
        # merge joins it, so it is staged again after it and its line says
        # what it joins. A merge refused then takes the value out with it.
        from .plan import written_before_merge
        from .shape import merged_ids, restage_merges
        token = written_before_merge(op)
        merged = bool(token) and any(token in merged_ids(o) for o in self.ops)
        with (self.staging() if merged else nullcontext()), self.superseding([op]):
            super().add_op(op)
            # A new analysis of a word (or a discard of it) replaces the one a
            # link to one of its morphemes was made against.
            spec = KIND.get(op.get('kind'))
            if spec is not None and spec.shape == ANALYSIS:
                self.unlink_orphans()
            doc = next((d for d in self._docs.values() if d.find(token)), None) if merged else None
            if doc is not None:
                restage_merges(self, doc, [token])
        # An entry change is worked out over the ones planned before it, so
        # one that replaces an earlier one stands after the changes planned
        # since, not in the earlier one's place.
        if op.get('kind') in ('set_entry_field', 'set_entry_metadata') and self.ops[-1] is not op:
            self.ops[:] = [o for o in self.ops if o is not op] + [op]
            self._gone_at = -1

    def pin_entry(self, op: Dict[str, Any]) -> None:
        """Note on a change to an entry's fields or structure the entry as
        this turn read it from the server (``plan.ENTRY_READ``), so approval
        refuses it when the entry has changed since."""
        item_id = pinned_entry(op)
        v = self.vocab_of_item(item_id) if item_id else None
        if v is None:
            return
        op[ENTRY_READ] = entry_stamp(next(it for it in self.lexicon(v) if it['id'] == item_id))

    def add_ops(self, ops: List[Dict[str, Any]]) -> None:
        # Before the funnel asks whether any of them clashes with the plan: a
        # value planned on a morpheme the analysis deletes is superseded by
        # it, not a reason to refuse it.
        with self.superseding(ops):
            super().add_ops(ops)
        self.restage_virtual_links(ops)

    def restage_virtual_links(self, ops: List[Dict[str, Any]]) -> None:
        """A link planned on an unsegmented word's derived morpheme
        (``virtual:<word id>``) whose word one of ``ops`` analyses becomes a
        link on that analysis's first morpheme, after it: the one path a link
        staged after the analysis takes, which keeps one link on it and takes
        off a type the entry forbids (REV-SJ2-3)."""
        analysed = {op.get('word_id'): op for op in ops
                    if op.get('kind') == 'set_analysis' and op.get('morphemes')
                    and not [m for m in op.get('existing') or [] if not is_virtual(m.get('id'))]}
        if not analysed:
            return
        keep, moved = [], []
        for op in self.ops:
            word = op['token_id'][len(VIRTUAL_PREFIX):] if (op.get('kind') == 'link'
                                                             and is_virtual(op.get('token_id'))) else None
            if word not in analysed:
                keep.append(op)
                continue
            first = analysed[word]['morphemes'][0]
            moved.append({**{k: v for k, v in op.items() if k not in ('virtual_at', 'untype', 'untype_record')},
                          'token_id': None, 'analysis_word_id': word, 'morpheme_index': 1,
                          'morpheme_form': first.get('form'), 'reuses_morpheme_id': None,
                          'doc': op.get('doc') or analysed[word].get('doc')})
        if moved:
            self.ops[:] = keep + moved
            self._gone_at = -1

    def place_virtual(self, op: Dict[str, Any]) -> None:
        """Note on ``op`` the word an unsegmented word's derived morpheme is
        made on (``virtual_at``), when it writes to one: the morpheme is
        stored nowhere, so the executor makes it from this when the plan is
        applied. A change built from a query notes it where it is built."""
        if op.get('virtual_at'):
            return
        for key in VIRTUAL_KEYS:
            if not is_virtual(op.get(key)):
                continue
            hit = _found(self, op[key])
            if hit is None or hit[1] is None:
                raise ToolError(f'{op.get("label") or "That change"}: the word it is on was not read in this turn',
                                kind='conflict')
            op['virtual_at'] = virtual_at(self.project, hit[1])
            return

    @staticmethod
    def moot_under(op: Dict[str, Any], rewritten: set) -> bool:
        """Whether ``op`` changes one of the stored morphemes ``rewritten``
        on its own (a value, a form, a type), which an analysis of its word
        replaces along with the rest of the chain."""
        kind = op.get('kind')
        # A value kept out of a corpus-wide change on such a morpheme too: the
        # analysis deletes it, so nothing of it stays (REV7-PLAN-6).
        return ((kind in ('set_span', 'keep') and op.get('token_id') in rewritten)
                or (kind in MORPHEME_WRITERS and op.get(MORPHEME_KEY) in rewritten))

    @contextmanager
    def superseding(self, ops: List[Dict[str, Any]]):
        """Take out of the plan what the analyses among ``ops`` make moot
        (a value, form or type planned on a morpheme of the word they
        re-analyse), then stage them, and put the plan back if staging them is
        refused. Counted in `analysis_took`, so the note says so, rather than left
        on the card for approval to drop (a type or a form) or to fail on (a
        value on a span the analysis deletes)."""
        rewritten = analysed_morphemes(ops)
        keep = [o for o in self.ops if not self.moot_under(o, rewritten)] if rewritten else self.ops
        if len(keep) == len(self.ops):
            yield
            return
        with self.staging():
            self.analysis_took += len(self.ops) - len(keep)
            self.ops[:] = keep
            self._gone_at = -1
            yield

    def refuse_hidden_morphemes(self) -> None:
        """Refuse a tool that only segments or changes morphemes, before it
        reads anything, where the project has morphemes off."""
        if self.project.morphemes_hidden:
            raise ToolError(MORPHEMES_OFF, kind='not-allowed')

    def guard_hidden_morphemes(self, op: Dict[str, Any]) -> None:
        """With morphemes off, nothing the plan holds writes a morpheme a
        person cannot see: no analysis, no type, no form of one morpheme, no
        value or link on a morpheme. The one link a morpheme may take or lose
        is the one its word shows (``shown_link_holder``), which a link or an
        unlink of the word writes where it sits, as the app's word chip does.
        A respelling carried into a morpheme's form (no ``restamp``) keeps
        hidden data spelling the word, as the app's own respell does, so it
        stays. The tools refuse first: this is every other way in (code's
        plan(), a rule)."""
        if not self.project.morphemes_hidden:
            return
        kind = op.get('kind')
        if (kind in ('set_analysis', 'set_morph_type') or (kind == 'set_morpheme_form' and op.get('restamp'))
                or (kind == 'link' and op.get('analysis_word_id'))):
            raise ToolError(MORPHEMES_OFF, kind='not-allowed')
        token = {'link': op.get('token_id'), 'unlink': op.get('token_id_hint'),
                 'set_span': op.get('token_id')}.get(kind)
        if token is None:
            return
        if is_virtual(token):
            raise ToolError(MORPHEMES_OFF, kind='not-allowed')
        hit = _found(self, token)
        if hit is not None and hit[2] is not None and (kind == 'set_span' or shown_link_holder(hit[1]) is not hit[2]):
            raise ToolError(MORPHEMES_OFF, kind='not-allowed')

    def guard_morpheme_change(self, op: Dict[str, Any], replacing: Optional[int] = None) -> None:
        """A value, form or type for a stored morpheme a planned analysis
        rewrites: the analysis replaces that morpheme and every value on it,
        whichever runs first in the batch. The tools that read sN.wN.mN change
        the planned analysis instead, so this is any other way in."""
        planned = [o for i, o in enumerate(self.ops) if i != replacing]
        if self.moot_under(op, analysed_morphemes(planned)):
            raise ToolError(f'{op.get("label") or "That change"}: the analysis planned for this word replaces this '
                            'morpheme and every value on it. Change the planned analysis instead: set_field and '
                            'set_morpheme with sN.wN.mN name the morphemes it plans.', kind='conflict')

    def unlink_orphans(self) -> int:
        """Take out of the plan every link to a morpheme of a planned analysis
        that the plan no longer holds as the link read it: the analysis was
        discarded, or replaced by one without that morpheme at that place. Every path that changes a word's planned analysis ends here, and
        approval refuses what is left (``plan.validate_ops``)."""
        keep = [op for op in self.ops
                if not (op.get('kind') == 'link' and op.get('analysis_word_id')
                        and planned_morpheme(self.ops, op) is None)]
        gone = len(self.ops) - len(keep)
        if gone:
            self.ops[:] = keep
            self._gone_at = -1
            self.unlinked += gone
        return gone

    def plan_view(self) -> List[Dict[str, Any]]:
        # Each rule found over what the plan leaves, and each merge as the
        # card shows it: less the links another change takes.
        from .bulk import settle_rules
        from .plan import settle_merges
        settle_rules(self)
        return settle_merges(self.ops)[0]

    def after_discard(self) -> None:
        self.new_entries.clear()
        self.item_patches.clear()
        self._patch_version += 1
        super().after_discard()

    def superseded_note(self) -> str:
        out = super().superseded_note()
        took = self.analysis_took - self.reported_took
        if took > 0:
            self.reported_took = self.analysis_took
            out += (f' {took} change{"s" if took != 1 else ""} planned on the morphemes of a word this analysis '
                    f'replaces {"were" if took != 1 else "was"} taken out: the analysis writes only the forms, types '
                    'and values it gives. To keep one, give it in the analysis, or use set_field or set_morpheme '
                    'with sN.wN.mN, which now name the planned morphemes.')
        new = self.unlinked - self.reported_unlinked
        if new > 0:
            self.reported_unlinked = self.unlinked
            out += (f' {new} planned link{"s" if new != 1 else ""} to a morpheme of a planned analysis '
                    f'{"were" if new != 1 else "was"} dropped: the analysis now planned for that word has no such '
                    'morpheme at that place. Link again with link_entry sN.wN.mN if it should be.')
        _ops, left = settle_merges(self.ops)
        if len(left) > self.reported_left:
            takers = sorted({t['label'] for _m, _l, t in left if t and t.get('label')})
            out += (f' A planned merge leaves {len(left)} link{"s" if len(left) != 1 else ""} to another change in '
                    'this plan' + (f' ({"; ".join(takers)})' if takers else '')
                    + f', which replaces or removes {"them" if len(left) != 1 else "it"}, rather than moving '
                    f'{"them" if len(left) != 1 else "it"} too: a word or morpheme keeps one link. Leave that change '
                    'out (discard_plan and plan again) if the merge should move it.')
        self.reported_left = len(left)
        return out

    def exclusive_message(self, staging_it: bool) -> str:
        """A restore rewrites a document wholesale, so nothing else can be
        planned against the ids and offsets read before it: a restore is
        always a plan of its own, whichever of the two is staged first. So
        is a document of examples, which changes many entries at once."""
        if staging_it:
            return ('A restore, or a document of examples, must be a plan of its own: discard_plan first, or let the user '
                    'approve the plan so far and ask for it afterwards.')
        return ('The plan holds a restore or a document of examples, which must be approved on its own; discard_plan '
                'first, or let the user approve it and plan this afterwards.')

    def planned_respells(self, text_id: str) -> List[tuple]:
        return [(op['begin'], op['end']) for op in self.ops if op.get('kind') == 'respell' and op.get('text_id') == text_id]

    def settle_for_payload(self) -> List[Dict[str, Any]]:
        from ..core.plan import compact_ops
        from .bulk import settle_rules
        # Each rule counted as approval writes it, after every change staged
        # since it.
        settle_rules(self)
        # A snapshot: the payload must not alias the live list (discard_plan
        # clears it) since it is what the user approves later. Large groups
        # of like ops are stored as one op: a bulk respell cost over a
        # kilobyte per word stored, and the record could not hold one.
        # Each merge as it will run: less the links another change takes.
        ops = self.mark_replaced_work(copy.deepcopy(settle_merges(self.ops)[0]))
        # How the plan's named values and rules were staged is the plan's own
        # bookkeeping (bulk.SEQ, ASKED, ANALYSIS_ASKED, NAMED_EDITS): approval
        # reads none of it.
        from .bulk import ANALYSIS_ASKED, ASKED, NAMED_EDITS, SEQ
        for op in ops:
            for k in (SEQ, ASKED, ANALYSIS_ASKED, NAMED_EDITS):
                op.pop(k, None)
        spec = compact_spec(self)
        # An op a tool staged by reference (set_field, set_orthography)
        # names no document; the group it joins must, so the card can place
        # it and the label can head it.
        from .changes import _doc_of
        for op in ops:
            if op.get('kind') in spec and not op.get('doc'):
                doc_id = _doc_of(self, op)
                if doc_id:
                    op['doc'] = doc_id
        ops = compact_ops(ops, spec)
        # A group whose members share one document keeps it, so the card can
        # place the row; expansion writes each member's own back over it.
        for op in ops:
            docs = set((op.get('items') or {}).get('doc') or []) if op.get('compact') else set()
            if len(docs) == 1:
                op['doc'] = docs.pop()
        return ops

    def describe_changes(self, ops: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        # A rule's card row is built when it is staged and goes in `changes`
        # only. `labels` are not written: each row of `changes` has its label.
        from .changes import describe_changes
        return describe_changes(self, ops)

    def summarize(self, ops: List[Dict[str, Any]]) -> str:
        from .plan import summarize
        return summarize(ops)

    def payload_extra(self, ops: List[Dict[str, Any]]) -> Dict[str, Any]:
        # Tagset changes are written by the app before their approval, which
        # may come after a discard or a newer plan: their ops stay with the
        # settled plan (core.conversation.compact_plan).
        if note_ops(ops):
            # The person's own note, which their right in the project and the
            # review of their work have no say in (`own`).
            return {'page_writes': True, 'own': True}
        return {'page_writes': True} if all(op.get('kind') in SETTINGS_KINDS for op in ops) else {}

    def touched_documents(self) -> List[Dict[str, Any]]:
        """The documents the plan's ops refer to, with the version each was
        read at, so approval can refuse a plan made against stale data (ops
        carry ids and character offsets from plan time)."""
        out = []
        # Ops built from query results name their document directly.
        unloaded = {op['doc'] for op in self.ops if op.get('doc') and op['doc'] not in self._docs}
        unloaded |= {d for op in self.ops for d in (op.get('documents') or []) if d not in self._docs}
        # And every document a rule matched in, its values taken by other
        # changes or not: its digest is checked there, whichever documents
        # the turn has read (REV8-PLAN sweep, seed 224).
        unloaded |= {m[0] for op in self.ops for m in (op.get('matched') or [])
                     if isinstance(m, list) and m and isinstance(m[0], str) and m[0] not in self._docs}
        if unloaded:
            out += self._pin_unloaded(unloaded)
        for did, doc in self._docs.items():
            ids = self._doc_ids.get(did)
            if ids is None:
                ids = {doc.id, doc.text_id}
                for s in doc.sentences:
                    ids.add(s.id)
                    ids.update(sp.id for sp in s.fields.values())
                    for w in s.words:
                        ids.add(w.id)
                        ids.update(sp.id for sp in w.fields.values())
                        if w.link:
                            ids.add(w.link.id)
                        ids.update(l.id for l in w.mwes)
                        for m in w.morphemes:
                            ids.add(m.id)
                            ids.update(sp.id for sp in m.fields.values())
                            if m.link:
                                ids.add(m.link.id)
                ids.discard(None)
                self._doc_ids[did] = ids
            mine = [op for op in self.ops
                    if _op_mentions(op, ids) or did in docs_of_op(op) or op.get('doc') == did]
            if any(_op_mentions(op, ids) for op in mine):
                entry = {'id': doc.id, 'name': doc.name, 'version': doc.version}
                # Reached by rules alone: checked by what they match, not by
                # the version (see `_pin_unloaded`).
                plain = [op for op in mine if op.get('matched') is None]
                seen = self._query_versions.get(did)
                if not plain:
                    out.append({**entry, 'rule': True})
                elif seen is not None and seen != doc.version:
                    # A query of this turn saw it before someone else's edit
                    # and the turn read it after: pinned to what the query
                    # saw, so approval refuses the plan.
                    out.append({**entry, 'version': seen})
                else:
                    out.append(self.pinned(entry, doc, plain))
        return self.cap_pins(out)

    def note_versions(self, doc_ids) -> None:
        """Read, as changes are staged from a query, the version of each
        document they land in that the turn has not loaded. The first reading
        stands, so a plan is pinned to the document the query saw, not to
        whatever it has become by the end of the turn."""
        wanted = [d for d in dict.fromkeys(doc_ids)
                  if d and d not in self._docs and d not in self._query_versions]
        if wanted:
            got = self.corpus.versions(wanted)
            for d in wanted:
                self._query_versions[d] = got.get(d)

    def _pin_unloaded(self, doc_ids: set) -> List[Dict[str, Any]]:
        """The records of the documents the plan reaches only through query
        results. Each is pinned by sentence like a loaded one: it is read now
        (up to :data:`PIN_LOAD_MAX` of them), and when it is still the version
        the query saw, the sentences its changes depend on are fingerprinted
        from it. A document read at another version, or past the budget, is
        pinned whole by the version the query saw."""
        missing = [d for d in sorted(doc_ids) if d not in self._query_versions]
        versions = dict(self.corpus.versions(missing)) if missing else {}
        versions.update({d: self._query_versions[d] for d in doc_ids if d in self._query_versions})
        order = [d for d in sorted(doc_ids) if d in versions]
        ops = {d: [op for op in self.ops if op.get('doc') == d or d in (op.get('documents') or [])
                   or d in docs_of_op(op)] for d in order}
        # A corpus-wide change stored as one is found again when approved, so
        # its documents stay pinned whole and are not read for it.
        # A document reached by rules alone is recorded with `rule: true`: what
        # the rules matched there is checked by digest, so its version may
        # move. One that holds enumerated changes too is pinned for those.
        enumerated = {d: [op for op in ops[d] if not opkind.resolver(self.KIND, op)] for d in order}
        readable = [d for d in order if versions[d] is not None and enumerated[d]
                    and not any(opkind.resolver(self.KIND, op) and not op.get('matched') for op in ops[d])
                    ][:PIN_LOAD_MAX]
        # Cached by the version the query saw, so a document already read at
        # that version is not read again.
        key = {d: self._version_of({'id': d, 'version': versions[d]}) for d in readable}
        self.reader.read_ahead([(d, key[d]) for d in readable])
        out = []
        for did in order:
            entry = {'id': did, 'name': self.corpus.doc_name(did), 'version': versions[did]}
            if not enumerated[did] and all(op.get('matched') is not None for op in ops[did]):
                entry['rule'] = True
            elif did in readable:
                try:
                    doc = self.reader.get(did, key[did], entry['name'] or '')
                except Exception:  # noqa: BLE001 - unreadable now: the version alone decides
                    doc = None
                if doc is not None and doc.version == versions[did]:
                    entry = self.pinned(entry, doc, enumerated[did])
            out.append(entry)
        return out


def _op_mentions(value, ids: set) -> bool:
    if isinstance(value, str):
        return value in ids
    if isinstance(value, dict):
        return any(_op_mentions(v, ids) for k, v in value.items() if k != 'label')
    if isinstance(value, list):
        return any(_op_mentions(v, ids) for v in value)
    return False


# Distinct changes a group's line spells out before "… n more".
GROUP_LINE_CHANGES = 5


def compact_spec(ws: Workspace) -> Dict[str, Dict[str, Any]]:
    """How like ops fold into one stored op (core.plan.compact_ops), read off
    the registry: each kind says which of its keys vary per member (the
    document among them, so a bulk change over a whole corpus is one group
    and not one per document, most of which held too few to fold at all).
    The line is headed by the document when the group has one, the way every
    label is, so the card can place it the same way. Each member's change is
    read from where its label says it starts (``core.plan.labelled``), never
    by splitting the label, since a document name may hold ``": "``; and the
    same change made many times is one entry with its count."""
    def label(first, members):
        n = len(members)
        counts: Dict[str, int] = {}
        for m in members:
            change = change_of(m)
            change = change if change is not None else (m.get('label') or '')
            counts[change] = counts.get(change, 0) + 1
        distinct = list(counts.items())
        parts = [f'{k} × {c}' if k > 1 else c for c, k in distinct[:GROUP_LINE_CHANGES]]
        left = sum(k for _, k in distinct[GROUP_LINE_CHANGES:])
        listing = '; '.join(parts) + (f'; … {left} more' if left else '')
        # One change made n times says so in its count alone.
        body = listing if len(distinct) == 1 else f'{n} changes: {listing}'
        docs = {m.get('doc') for m in members} - {None}
        if len(docs) == 1:
            return labelled(ws.doc_label(next(iter(docs))), body)
        if docs:
            return labelled(f'{n} changes in {len(docs)} documents', listing)
        return labelled('', body)

    return opkind.compact_spec(KIND, label)


def op_target(op: Dict[str, Any]):
    """What an op writes to, for last-wins replacement within one plan. Each
    kind declares its own; a kind that can supersede nothing has none."""
    return opkind.target_of(KIND, op)


# --- helpers -----------------------------------------------------------------

# --- reading what the model wrote --------------------------------------------

# Where a reference starts among several in a string: an "s" that does not
# end a word ("words 3" and "Analysis 2" hold none), then its number.
_REF_START = re.compile(r'(?<![^\W_])s\d+', re.I)
# The document name a read tool prints before a reference, an inner quote
# escaped (core.bidi.escape_name: "French \"3\""), and read plain when it
# reads no other way (a name ending in a backslash, "a\").
_QUOTED_NAME = r'(?:"(?:[^"\\]|\\.)*"|"[^"]*"|“[^”]*”)'
_DOC_PREFIX = re.compile(r'^\s*' + _QUOTED_NAME + r'\s+(?=s\s*\d)', re.I)
# What separates one reference from the next in a list written as a string,
# with the next one's document name when the list was copied from a read.
_SEPARATOR = re.compile(r'(?:[,;+&|]|\b(?:and|or)\b)\s*' + _QUOTED_NAME + r'?\s*$|\s+$', re.I)


def _refs(refs) -> List[str]:
    """References as the model passes them: a list or a string, possibly
    prefixed with the document name the read tools print ('"Text 1" s3.w2').
    An item that is one reference is kept whole, so a form written beside it
    ('s3.w2 "kwa"') reaches `resolve` and is checked there rather than
    dropped. A string holding several is cut where each begins, and each
    piece, form and all, must read as one reference: "s3.w2 to s3.w5" is
    refused rather than read as two words."""
    if refs is None:
        return []
    items = [refs] if isinstance(refs, str) else [str(r) for r in refs]
    out: List[str] = []
    for item in items:
        bare = _DOC_PREFIX.sub('', item, count=1)
        if read_ref(bare, 'wm') is not None:
            out.append(bare.strip())
            continue
        starts = [m.start() for m in _REF_START.finditer(item)]
        if not starts:
            if item.strip():
                raise ToolError(f'Bad reference "{item.strip()}": {BAD_REF}', kind='invalid-argument')
            continue
        for a, b in zip(starts, starts[1:] + [len(item)]):
            piece = item[a:b]
            while True:
                cut = _SEPARATOR.sub('', piece)
                if cut == piece:
                    break
                piece = cut
            if read_ref(piece, 'wm') is None:
                raise ToolError(f'Bad reference "{piece.strip()}" in "{item.strip()}": {BAD_REF}. '
                                'Several references go in a list: ["s3.w2", "s3.w4"].', kind='invalid-argument')
            out.append(piece.strip())
    return out


@functools.lru_cache(maxsize=1024)
def _matcher(pattern: str, regex: bool, case_sensitive: bool = False, whole: bool = False):
    """Whether a value holds the pattern, read as the server reads it
    (java_regex), so a scan finds what the engine's search finds. Compiled
    once a pattern: a pattern that ignores case folds every character class
    as it compiles, a few milliseconds each, and a rule's form matcher is
    asked again for every rule the plan settles (REV8-PLAN-7)."""
    try:
        return matcher(pattern or '', literal=not regex, case_insensitive=not case_sensitive,
                       whole=whole)
    except PatternError as e:
        raise ToolError(f'That pattern cannot be used: {e}', kind='invalid-argument') from None


def _hits_in(ws: Workspace, v: dict, form: str, suffix: Optional[str], has_gloss,
             deep: bool = False, removed: bool = False) -> List[dict]:
    """The entries a form names in one lexicon, by that lexicon's own rules."""
    view = ws.view(v, removed=removed)
    return [it for it in _dict_hits(view, form, suffix, deep) if has_gloss(it.get('metadata'), view)]


def _meta_of(ws: Workspace, item: dict) -> dict:
    return ws.item_patches.get(item['id'], item.get('metadata') or {})


def _need(obj, kind, ref):
    if not isinstance(obj, kind):
        want = {Sentence: 'a sentence (sN)', Word: 'a word (sN.wN)', Morpheme: 'a morpheme (sN.wN.mN)'}[kind]
        raise ToolError(f'{ref} is not {want}', kind='invalid-argument')
    return obj


def _words_of(ws: 'Workspace', doc: IgtDoc, refs) -> List[tuple]:
    """[(ref, sentence, word)] for word references, in text order, no repeats."""
    from .retyped import resolve_in
    out = []
    seen = set()
    for ref in _refs(refs):
        w = _need(resolve_in(ws, doc, ref), Word, ref)
        if w.id in seen:
            continue
        seen.add(w.id)
        out.append((ref, _sentence_of(doc, w), w))
    out.sort(key=lambda t: t[2].begin)
    return out


def _sentence_of(doc: IgtDoc, w: Word) -> Sentence:
    for s in doc.sentences:
        if w in s.words:
            return s
    raise ToolError('internal: word not in document', kind='tool-fault')


