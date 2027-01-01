"""Proposed changes ("the plan") and their execution.

The assistant never writes during a chat turn. Its write tools append fully
resolved operations (ids, not positional references) to a plan that goes back
to the user with the turn. The user approves it in the UI, and the next
request carries the same operations back for :func:`execute_plan` to apply,
under one audit-log operation, with the requester's own client.

The approver chooses how a plan is written, with one of the card's two
buttons. "Approve as verified" (``stamp_mode='verified'``) writes it
machine-made (``prov: inferred`` with the assistant as ``provSource``, so the
origin stays traceable) and confirmed (``provConfirmed: true``), exactly the
state a person reaches by checking a service's output in the editor. "Approve
as unverified" (``stamp_mode='unverified'``) writes what it sets as the
assistant's proposal, unconfirmed, as a service's output is written, and makes
its confirmations as the approver makes them.
The user may instead approve a plan as HUMAN-made (``stamp_mode='human'``): nothing is
stamped, and rewritten entities lose their machine keys. When the approver is
a CONTRIBUTOR (a writer whose work the project reviews), their approval is a
contribution, not a verification: ``stamp_mode='contributed'`` with the
approver's ``contributor`` id stamps everything contributed, and rewritten
entities lose any earlier confirmation.

**Every kind is declared once**, in :data:`KIND` below: its required keys, the
noun the user reads, what applies it (or, for a scope, what it resolves into at
approval), what it writes to, what it deletes, whether it reshapes the text, and
how like operations fold into one stored operation.
``RESHAPES``, ``SCOPES``, ``EXCLUSIVE_KINDS``, the compaction spec,
the executor's dispatch and the approval card's tables are all read off it (see
:mod:`plaid_agent.core.opkind`), so adding a kind is one declaration.

Operation shapes (all keys snake_case, no id-keyed maps, so they survive the
wire's key recasing):

  set_span        {layer_id, token_id, span_id|null, value}
  set_analysis    {word_id, text_id, begin, end, morpheme_layer_id,
                   existing: [{id, span_ids: [..]}], morphemes: [{form, morph_type, fields: [{layer_id, value}]}]}
  set_orthography {word_id, key, value}
  respell         {text_id, begin, end, value}
  link            {token_id, item_id|null, new_entry_key|null, existing_link_id|null, entry_form, untype?, untype_record?, untype_after?, entry_typed?, proclitic?}   (untype: the link takes off the type the morpheme stores, R2, tools.link_untypes, untype_record: and the "=" rule's record, untype_after: the morpheme after it that only "=" made an enclitic, whose type a link to a proclitic entry takes off, tools.enclitic_right_after, entry_typed and proclitic: of a link to a planned morpheme)
                  or, for a morpheme of an analysis a set_analysis in the same plan writes, token_id null and
                  {analysis_word_id, morpheme_index (from 1), morpheme_form, reuses_morpheme_id|null}: written
                  when the plan is applied, once that analysis has minted its morphemes (see `planned_morpheme`).
                  reuses_morpheme_id is the stored first morpheme an analysis keeps as its first, at index 1.
                  entry_form is the entry's headword as the plan read it, for a refusal naming an entry gone
  unlink          {link_id, keep_type?}   (keep_type: the type the morpheme's entry gave it, written on it, Q1)
  create_entry    {vocab_id, form, metadata, key}
  set_entry_field {item_id, field, value}
  set_entry_metadata {item_id, patch}   (reserved keys on an entry: the sense tree, promoted examples, and the
                   reference repair a delete or merge carries, and a null in the patch deletes that key)
  set_doc_metadata {document_id, field, value}
  create_document {name, text, metadata}   (needs the project: text layer, token layers, ignored config)
  make_examples   {name, into|null, vocab_id, field_id|null, rows: [{text, translation?, item_id?, begin?, word?, entry?, at?}],
                   read: [[entry id, digest]], detail}   (example sentences made into a document, each with a link
                   from one word to its entry and that word as the entry's example, always a plan of its own.
                   into: the document an earlier run of it made. begin and word: the word within the sentence.
                   entry: the entry's label, on a row whose word the assistant chose, for the card.
                   at: the place of the text example it replaces. See igt/examples.py)
  merge_entries   {keep_id, remove_id, links: [{link_id, token_id}]}
  delete_entry    {item_id, links: [link_id], keep_type?, keep_on?: [morpheme id]}   (as unlink's keep_type)
  rename_entry    {item_id, form, morph_type?}   (morph_type where an untyped entry's new form's markers named one)
  rename_document {document_id, name}
  set_morpheme_form {morpheme_id, form, restamp?, respelled?, held?}   (with restamp true a direct correction of one
                   morpheme, stamped as every rewrite is, with respelled true a respelling carried into a morpheme's
                   own form, stamped as Bulk Edit stamps a respell, by ``held``, the morpheme's provenance as read)
  set_morph_type  {morpheme_id, morph_type, held?, ...}   (stamped as the editor's type change, by ``held``)
  split_word      {word_id, position, morpheme_ids, space?, held?}  (coincident morphemes deleted first, as the
                   editor does; the left part ends ``space`` before ``position``. held: the word's provenance as
                   read, absent when it has none, and both parts stamped by it as the editor's reshape is)
  merge_words     {document_id, word_id, other_ids, morpheme_ids, spans: [{layer_id, keep_id, value|null, delete_ids}],
                   links: {keep_id, delete_ids}, mwe_ids, held?}     (held: each word's provenance as read, the
                   survivor first, when any has some; the collapsed expressions' links deleted, then
                   sequential merges. spans and links say what the server's layer rules join and drop in
                   the merge's own transaction, for the card and the guards, and are not written)
  delete_word     {word_id, morpheme_ids}
  split_sentence  {sentence_id, position, held?}   (held as split_word's)
  merge_sentences {sentence_id, other_id, spans: [...], links?: {gone_end, kept_end, moves: [{id, end}], drops},
                   held?}   (held as merge_words')
                  (links: what the merge writes so both sentences keep their links, shape.link_merge)
  delete_sentence {document_id, sentence_id, old, word_ids, morpheme_ids, span_ids, link_ids, mwe_ids}
                  (its text deleted as plaid-igt deletes text, the whitespace around it with it but one
                   separator, and core's cascade takes the sentence and everything on it. Written last, from the
                   text as it reads then, the sentence found by id and checked to read ``old``. mwe_ids: the
                   multi-word expressions it would leave with one member, deleted first)
  edit_text       {document_id, text_id|null, sentence_id|null, begin, end, old, new, word_ids, morpheme_ids}
                  (append or retype: the region is re-verified against the live body, the edit goes through the
                   server's text edit as the stretches that changed, so unchanged words keep their tokens, then sentence boundaries at
                   line starts and word tokens for untokenized text in the region are created from the real result)
  confirm         {span_ids, token_ids, link_ids, on: {id: token_id}, named}   (provConfirmed on material
                  awaiting review, any origin. `on` says which token each span and link sits on. `named` marks
                  one the model named by reference, which writes to what it names; without it the op covers
                  whatever a document has awaiting review, and what the plan deletes is left out at approval)
  discard_analysis {word_id, link_ids, span_ids, morpheme_ids, reset_first_id|null, renumber: [{id, precedence}],
                    gaps?: [{id, gaps}]}
  link_phrase     {token_ids: [word ids], item_id|null, new_entry_key|null, existing_link_id|null}
                  (a multi-word expression: one link over two or more words, and unlink with token_ids is one too)
  set_morph_type  {morpheme_id, morph_type|null}   (stamped as every rewrite is)
  add_comment     {entity_type, entity_id, body, anchor_label, document_id}   (unaudited, as every comment)
  link_sentences  {document_id, source_id, target_id, value, source_end|null, target_end|null}   (a link
                   between two sentences of one document, the span on each made first where the sentence
                   has none: see igt/sentencelinks.py. No provenance, as the app writes none)
  relabel_sentence_link {document_id, link_id, value, was, sentence_id}   (value: the link's new label)
  unlink_sentences {document_id, link_id, spare_ends: [span id], sentence_id}   (the spans left holding no link go)
  restore_document {document_id, as_of}   (the server's own restore, always a plan of its own)
  set_tagset      {owner: 'project'|vocab id, was, name, before, after}   (a tagset as it will read, after null
                   to delete it, was its stored name. Settings, always a plan of their own, which the app
                   writes with the user's session before it sends the approval: see igt/tagsets.py)
  assign_tagset   {owner, field_kind: span|metadata|entry_field, key, before, after}   (a field's tagset name)
  create_field    {owner: 'project'|vocab id, scope: Word|Morpheme|Sentence|None, name}   (a new annotation field,
                   or with scope None a lexicon's entry field. Settings too, always a plan of its own, which holds
                   no tagset change either: see igt/fields.py)
  delete_word may carry link_ids: multi-word expressions the deletion would leave with one member.
  merge_entries links are [{link_id, token_ids}] so a moved multi-word expression keeps every member.
  They are what the card shows. The write is the core's merge, which moves every link the removed entry
  has when it runs.

Each also carries a human ``label`` for the approval UI.
"""

import hashlib
import json
import re
import unicodedata
from collections import Counter
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Tuple

from ..core import guidelines as _guidelines
from ..core import keep as _keep
from ..core import opkind as ok
from ..core import rules
from ..core.bidi import qv
from ..core.opkind import OpKind
from ..core.provenance import Requester
from plaid_client import PlaidAPIError, metadata_ops
from plaid_client.provenance import (FORM_PROBS_KEY, is_machine, project_role, retyped_segment_stamps,
                                     same_stored_value, surviving_provenance)
from plaid_client.workflows.igt.derive import persons_form
from plaid_client.workflows.igt.interlinear import EQUALS_BEFORE_KEY, EQUALS_TYPE_KEY, enclitic_after
from plaid_client.workflows.igt.pieces import PIECE_GAPS_KEY

from plaid_client.service import requester_message

from ..core.plan import (run_plan, CLEAR_PROV, Minter, PlanError, PlanOutOfDate, Stamps,  # noqa: F401 - PlanError is re-exported
                         TrackingBatcher, apply_add_comment, apply_restore_document, applying,
                         confirm_note, ConfirmRows, executed, executing, expand_ops,
                         summarize_plan)
from .project import VIRTUAL_PREFIX, is_virtual, virtual_morpheme_id
from .retyped import PLANNED
from .tagsets import verify_settings
from . import notes as grammar_notes
from .vocab import item_ref_fields, parent_of, ref_ids
from ..core.tools import ValueRefusal

# How a kind tags what it does to the shape of the text. RESHAPES is every
# kind tagged with one of these, so the four tools that reason about "does
# this plan already reshape that document" ask the registry rather than a
# list.
WORD_SHAPE = 'word_shape'        # a word's boundaries move
SENTENCE_SHAPE = 'sentence_shape'  # a sentence boundary moves
TEXT_SHAPE = 'text_shape'        # the baseline text itself is rewritten
ANALYSIS = 'analysis'            # a word's morpheme chain is replaced
# Not a shape: a project or lexicon setting the app writes on approval
# (a tagset), which is a plan of its own.
SETTINGS = 'settings'

# What the approval card places a change at, when it is not the document.
TOKEN = 'token'                  # a sentence, a word, a morpheme, or a value on one
ENTRY = 'entry'                  # a lexicon entry

# The passes of the executor, which is the whole list a kind may be staged
# for. IGT has one: everything it applies, it applies in the same loop. A kind
# declared for any other pass would be applied by none of them, so the plan
# refuses before the first batch opens (`core.opkind.check_applicable`).
STAGES = (ok.BATCH,)
# Written by the app before it sends the approval, never by the executor.
APP = 'app'


# --- the executor's shared state -------------------------------------------------

# The pass that writes what moves the version of every document linking an
# entry (a rename, a merge, a delete, and the repairs a delete or a merge
# carries), after every document write (`_write_lexicon`).
LEXICON = 'lexicon'
#: How the key of an entry a plan creates begins: the entry_id every later
#: change of the plan names it by, until approval makes it under an id.
NEW_ENTRY = 'new:'
# The whole key as create_entry writes it: new:<lexicon id>:<form, spaces as _>#<n>.
_NEW_ENTRY_KEY = re.compile(r'new:[^:\s]+:\S+#\d+')


def is_new_key(value) -> bool:
    """Whether ``value`` is a planned entry's key in its own shape, never
    any text that begins with "new:" (REV-SVB-7)."""
    return isinstance(value, str) and _NEW_ENTRY_KEY.fullmatch(value) is not None
#: The key on a change to an entry's fields or structure (a kind declaring
#: ``extra['pins_entry']``) holding the entry as the plan read it
#: (:func:`entry_stamp`). Such a change is written over what was read (a
#: field's value, the whole examples list, a sense order counted from the
#: tree, a headword and the type its markers name), so it is refused when the
#: entry has changed since, as a change to a document is when the document
#: has moved.
ENTRY_READ = 'entry_read'
#: The key on an entry structure change a delete or a merge carries, naming
#: the entry it removes: the change is written with it or not at all.
REPAIR_OF = 'repair_of'
#: The key on a delete or a merge of an entry holding the ids of the senses
#: directly under it as the plan read them, which its repairs free or move,
#: left out when there were none. A sense added under the entry since would
#: be left under an entry that is gone, so the plan is refused then
#: (`check_entries`).
SENSES_READ = 'senses_read'
#: The kinds of the lexicon's last batch (`_write_lexicon`).
LEXICON_KINDS = ('rename_entry', 'merge_entries', 'delete_entry')


def lexicon_last(op) -> bool:
    """Whether the executor writes ``op`` in the lexicon's last batch: a
    rename, a merge or a delete of an entry, and a repair one carries
    (`_apply_set_entry_metadata`). THE one reading of it."""
    return op.get('kind') in LEXICON_KINDS or (op.get('kind') == 'set_entry_metadata' and bool(op.get(REPAIR_OF)))


#: The key on a delete of an entry holding the ids of the entries whose
#: reference fields named it as the server had them when the plan was made,
#: left out when there were none. One that names it since would name an entry
#: that is gone, so the plan is refused then (`check_entries`).
REFS_READ = 'refs_read'


class Context:
    """What one run of the executor carries between operations: the batcher,
    the provenance stamps, and the work each pass defers to the next."""

    def __init__(self, client, project, stamps: Stamps, counts: Counter, notes: List[str], b: TrackingBatcher):
        self.client = client
        self.project = project
        self.stamps = stamps
        self.stamp = stamps.stamp
        self.restamp = stamps.restamp
        self.counts = counts
        self.notes = notes
        self.b = b
        self.pending_links: List[tuple] = []   # ([token_id, ...], new_entry_key, document, [(untype id, record)])
        # Each analysed word's new chain: the id of each of its morphemes, the
        # reused first one's or the one the plan creates. A link to a morpheme
        # the plan creates is written from it.
        self.chains: Dict[str, List[str]] = {}
        self.planned_links: List[Dict[str, Any]] = []
        # The id of each entry the plan creates, by its key, once its create
        # is queued (a link to it waits for that).
        self.entry_ids: Dict[str, str] = {}
        # The id each entry the plan creates is made under, by its key: drawn
        # at its create, or at a reference field naming it before then
        # (`planned_ids`), so the reference writes the id wherever the create
        # stands in the plan. ``new_keys`` are the keys the plan creates.
        self.made_under: Dict[str, str] = {}
        self.new_keys: frozenset = frozenset()
        self.respells: Dict[str, List[tuple]] = {}
        # The lexicon's last batch (`_write_lexicon`): what moves the version
        # of every document linking an entry, after every document write.
        self.pending_deletes: List[Dict[str, Any]] = []  # delete_entry ops
        self.pending_merges: List[Dict[str, Any]] = []   # merge_entries ops
        self.pending_renames: List[Dict[str, Any]] = []  # rename_entry ops
        self.repairs: List[Dict[str, Any]] = []          # what a delete or a merge repairs (REPAIR_OF)
        # Ops with writes after the first pass, by the pass that ends them, so
        # each is finished (TrackingBatcher.finish) only once those stand.
        self.later: Dict[str, List[Dict[str, Any]]] = {}
        self.dead_tokens: set = set()          # tokens the plan certainly deletes
        # Morphemes the plan links, rewrites in an analysis or types itself,
        # which keep no type from a link that goes (`_keep_type`).
        self.typed_later: set = set()
        # The morphemes the plan's analyses write a type on, which a link
        # of the plan to one takes off again (`_link_planned_morpheme`).
        # By id, (the type is the one the "=" rule gave, the rule's record
        # is written).
        self.analysis_typed: Dict[str, tuple] = {}
        # Of each morpheme of the plan's analyses, the one after it that only
        # "=" made an enclitic (`enclitic_after`).
        self.analysis_enclitic: Dict[str, str] = {}
        # Morphemes the plan rewrites in an analysis or types itself, whose
        # type a link to the proclitic before them leaves.
        self.types_named: set = set()
        self.text_edits: List[Dict[str, Any]] = []
        # The values planned on words of a retyped sentence, by its id
        # (`retyped`), written in the follow-up of its text edit.
        self.after_edit: Dict[str, List[Dict[str, Any]]] = {}
        self.sentence_deletes: List[Dict[str, Any]] = []
        # The tokens a value or a link of the plan is queued on. A merge of
        # one of them is written in a batch after it (`_merge`).
        self.valued: set = set()
        self.restores: List[Dict[str, Any]] = []
        self.new_docs: List[Dict[str, Any]] = []
        #: The document of example sentences (igt/examples.py).
        self.example_docs: List[Dict[str, Any]] = []
        # Once per entity, whichever ops name it. The server accepts a
        # `bulk_delete` of ids that are already gone, but a SINGLE delete of
        # one 404s, and the batch it shares is atomic: an unlink beside the
        # word deletion that takes the same link, a cleared field beside the
        # discard that deletes the same span, a merge beside a delete of the
        # same entry. Each pair is a whole plan refused after approval.
        self.gone: set = set()
        # A contributor's approval of confirmations: pieces made their own
        # contribution, and another contributor's work left for a reviewer.
        self.confirm_accepted = 0
        self.confirm_left = 0
        self.confirm_rows = ConfirmRows()
        # The morpheme made for each unsegmented word's derived one, by the
        # derived id, so every write naming it names the one token.
        self.materialized: Dict[str, str] = {}
        # The spans a merge joins a value into, (op, span id, document):
        # core's join gives each the mark of what most needs review, and
        # the approval stamps them once the merges stand (`_confirm_merged`).
        self.merged_spans: List[tuple] = []
        # The span each sentence a link of the plan joins is given, by the
        # sentence's id, when it held none (`_link_end`).
        self.link_ends: Dict[str, str] = {}

    def made_id(self, key: str) -> str:
        """The id the entry the plan creates under ``key`` is made under."""
        if key not in self.made_under:
            self.made_under[key] = self.b.new_id()
        return self.made_under[key]

    def defer(self, op, when: str = 'second') -> None:
        self.later.setdefault(when, []).append(op)

    def deferred(self, op) -> bool:
        return any(o is op for ops in self.later.values() for o in ops)

    def drop(self, resource: str, entity_id) -> None:
        if not entity_id or (resource, entity_id) in self.gone:
            return
        self.gone.add((resource, entity_id))
        self.b.add(lambda batch, i=entity_id: getattr(batch, resource).delete(i))


# --- what each kind does -----------------------------------------------------------

def _token(ctx: Context, op, token_id: str, metadata: Optional[Dict[str, Any]] = None) -> str:
    """The token a write names: a stored one as it is, and the derived
    morpheme of an unsegmented word (``virtual:<word id>``) made first, in
    the write's own batch, as the editor makes it (``_planMorphemes``): the
    word's extent, first in its chain, with ``metadata`` (a form or a type
    the write gives it) and the plan's stamp. Made once, however many writes
    name it. ``op['virtual_at']`` is the word's extent, noted as the op was
    staged."""
    if not is_virtual(token_id):
        return token_id
    if token_id in ctx.materialized:
        return ctx.materialized[token_id]
    at = op.get('virtual_at')
    if not at:
        raise ValueError(f'{op.get("label") or op.get("kind")}: names the morpheme of an unsegmented word '
                         'without the word it is made on')
    made = ctx.materialized[token_id] = ctx.b.new_id()
    meta = {**(metadata or {}), **ctx.stamp()}
    ctx.b.add(lambda batch: batch.tokens.create(at['layer_id'], at['text_id'], at['begin'], at['end'],
                                                precedence=1, metadata=meta, id=made))
    return made


def _anchors(op) -> List[tuple]:
    """Where in the text a change holds a place, and the word it was read
    from (``core.fingerprint.offset_anchors``): a new analysis's morphemes
    over its word, the derived morpheme of an unsegmented word made over it
    (``virtual_at``), and a cut inside a word or a sentence (``position``,
    with the extent it was read at, ``token_at``). Each is read from its
    token when the plan is applied, so an edit before its sentence does not
    leave it where the token was."""
    out = []
    if op.get('kind') == 'set_analysis' and op.get('word_id'):
        out.append((None, op['word_id']))
    for kind, key in (('split_word', 'word_id'), ('split_sentence', 'sentence_id')):
        if op.get('kind') == kind and op.get(key):
            out += [('position', op[key]), ('token_at', op[key])]
    if isinstance(op.get('virtual_at'), dict):
        virtual = next((op[k] for k in ('token_id', 'morpheme_id') if is_virtual(op.get(k))), None)
        if virtual:
            out.append(('virtual_at', virtual[len(VIRTUAL_PREFIX):]))
    return out


def written_before_merge(op) -> Optional[str]:
    """The word or sentence a value or a link of the plan is written on, which
    a merge of it then joins or keeps. THE one reading of it: the merge's card
    line overlays these ops (``shape._as_planned``), staging one re-stages the
    merge after it (``Workspace.add_op``) and the executor writes
    them in a batch before the merge (``_merge``, through ``Context.valued``),
    so the card names what approval writes. A rule's value never lands on a
    merged word or sentence (``bulk._refuse_merged``), so only named ops count."""
    return op.get('token_id') if op.get('kind') in ('set_span', 'link') else None


def merge_tokens(op) -> set:
    """The words or sentences a merge joins (none for any other op). A value
    or a link of the plan on one of them (:func:`written_before_merge`) is
    written in a batch before the merge (``_merge``)."""
    if op.get('kind') == 'merge_words':
        return {op['word_id'], *op.get('other_ids', ())}
    if op.get('kind') == 'merge_sentences':
        return {op['sentence_id'], op['other_id']}
    return set()


def _span_target(op):
    """What a value writes to: its layer on its token, and on a word of a
    retyped sentence the word's number as planned (``retyped``)."""
    planned = op.get(PLANNED)
    if planned is not None:
        return 'span', op.get('layer_id'), planned.get('sentence_id'), planned.get('index')
    return 'span', op.get('layer_id'), op.get('token_id')


def _apply_set_span(ctx: Context, op) -> int:
    if op.get(PLANNED) is not None:
        # On a word of a sentence the plan retypes: written in the text
        # edit's follow-up, on the word the edit leaves at its place.
        ctx.after_edit.setdefault(op[PLANNED]['sentence_id'], []).append(op)
        ctx.defer(op, 'direct')
        return 1
    span_id, value = op.get('span_id'), op.get('value') or ''
    ctx.valued.add(written_before_merge(op))
    if span_id and ('spans', span_id) in ctx.gone:
        # Deleted earlier in the plan (a discard of the word's unverified
        # analysis): the value planned after it is written as a new one.
        span_id = None
    if span_id and value == '':
        ctx.drop('spans', span_id)
    elif span_id:
        ctx.b.update('spans', span_id, value=value, metadata=metadata_ops(ctx.restamp()))
    elif value != '':
        token = _token(ctx, op, op['token_id'])
        ctx.b.add(lambda batch, o=op, v=value: batch.spans.create(o['layer_id'], [token], v, ctx.stamp(),
                                                                  id=ctx.b.new_id()))
    else:
        return 0  # nothing to clear
    return 1


def _apply_set_analysis(ctx: Context, op) -> int:
    # An unsegmented word's derived morpheme is stored nowhere: the analysis
    # makes its whole chain.
    existing = [m for m in op.get('existing') or [] if not is_virtual(m.get('id'))]
    morphemes = op.get('morphemes') or []
    layer, text_id = op['morpheme_layer_id'], op['text_id']
    begin, end = op['begin'], op['end']
    b = ctx.b
    if existing:
        m0 = existing[0]
        for m in existing[1:]:
            ctx.drop('tokens', m['id'])  # cascades spans + links
        for sid in m0.get('span_ids') or []:
            ctx.drop('spans', sid)
        first = morphemes[0]
        slots = [m0['id']]
        _note_typed(ctx, m0['id'], first)
        b.add(lambda batch, mid=m0['id'], f=first: batch.tokens.patch_metadata(
            mid, metadata_ops({'form': f['form'], 'morphType': f.get('morph_type'),
                               EQUALS_TYPE_KEY: f.get('type_from_equals'), EQUALS_BEFORE_KEY: None,
                               # The gap list is the new form's, or gone.
                               PIECE_GAPS_KEY: f.get('gaps') or None,
                               **ctx.restamp()})))
        # Keep the chain's numbering contiguous from 1 whatever the
        # first morpheme's precedence was before.
        b.add(lambda batch, mid=m0['id']: batch.tokens.update(mid, precedence=1))
        for fv in first.get('fields') or []:
            if fv.get('value') not in (None, ''):
                b.add(lambda batch, mid=m0['id'], fv=fv: batch.spans.create(
                    fv['layer_id'], [mid], fv['value'], ctx.stamp(), id=b.new_id()))
        rest = list(enumerate(morphemes))[1:]
    else:
        slots = []
        rest = list(enumerate(morphemes))
    for j, m in rest:
        meta = {'form': m['form'], **ctx.stamp()}
        if m.get('morph_type'):
            meta['morphType'] = m['morph_type']
        # A typed "=" before it, and the type the grid's rule gives (R47).
        if m.get('equals_before'):
            meta[EQUALS_BEFORE_KEY] = True
        if m.get('type_from_equals'):
            meta[EQUALS_TYPE_KEY] = m['type_from_equals']
        if m.get('gaps'):
            meta[PIECE_GAPS_KEY] = m['gaps']
        made = b.new_id()
        b.add(lambda batch, j=j, meta=meta, i=made: batch.tokens.create(
            layer, text_id, begin, end, precedence=j + 1, metadata=meta, id=i))
        slots.append(made)
        _note_typed(ctx, made, m)
        # Its glosses name it, in the same batch: the analysis is one change,
        # written whole or not at all.
        for fv in m.get('fields') or []:
            if fv.get('value') not in (None, ''):
                b.add(lambda batch, i=made, fv=fv: batch.spans.create(
                    fv['layer_id'], [i], fv['value'], ctx.stamp(), id=b.new_id()))
    ctx.chains[op['word_id']] = slots
    for k, slot in enumerate(slots):
        j = enclitic_after(morphemes, k)
        if j >= 0:
            ctx.analysis_enclitic[slot] = slots[j]
    return 1


def _apply_set_orthography(ctx: Context, op) -> int:
    ctx.b.update('tokens', op['word_id'], metadata=metadata_ops({op['key']: op.get('value') or None}))
    return 1


def _apply_respell(ctx: Context, op) -> int:
    ctx.respells.setdefault(op['text_id'], []).append((op['begin'], op['end'], op['value']))
    ctx.defer(op, f'respell:{op["text_id"]}')
    return 1


def _link_new_entry(ctx: Context, tokens: List[str], key: str, untype: List[tuple] = ()) -> None:
    ctx.b.add(lambda batch, e=ctx.entry_ids[key], t=tokens: batch.vocab_links.create(
        e, t, ctx.stamp(), id=ctx.b.new_id()))
    _untype(ctx, untype)


def _link(ctx: Context, op, tokens: List[str], untype: List[tuple] = ()) -> int:
    """The link ``op`` makes over ``tokens``, and the stored type taken off
    each morpheme of ``untype`` in its batch (:func:`_untype`)."""
    if op.get('existing_link_id'):
        ctx.drop('vocab_links', op['existing_link_id'])
    if op.get('item_id'):
        ctx.b.add(lambda batch, o=op, t=tokens: batch.vocab_links.create(o['item_id'], t, ctx.stamp(),
                                                                          id=ctx.b.new_id()))
        _untype(ctx, untype)
    elif op.get('new_entry_key') in ctx.entry_ids:
        # The entry is an earlier change of the plan, named by its id.
        _link_new_entry(ctx, tokens, op['new_entry_key'], untype)
    elif op.get('new_entry_key'):
        # A later one: written in the second pass, once it is queued.
        ctx.pending_links.append((tokens, op['new_entry_key'], ctx.b.document, list(untype)))
        ctx.defer(op)
    return 1


def _link_planned_morpheme(ctx: Context, op) -> None:
    """A link to a morpheme the plan's own analysis creates. The link it
    replaces (the kept first morpheme's) goes in the same batch, so a batch
    that fails leaves the stored link where it was."""
    slots = ctx.chains.get(op['analysis_word_id']) or []
    k = op['morpheme_index']
    if not 1 <= k <= len(slots):
        raise RuntimeError('a link names a morpheme its analysis did not create, so it was not written')
    entry = op.get('item_id') or ctx.entry_ids[op['new_entry_key']]
    ctx.drop('vocab_links', op.get('existing_link_id'))
    ctx.b.add(lambda batch, e=entry, m=slots[k - 1]: batch.vocab_links.create(
        e, [m], ctx.stamp(), id=ctx.b.new_id()))
    # A type its analysis gave it is the entry's to give now (R2).
    # An untyped entry leaves it the type the "=" rule gave (R47).
    typed = ctx.analysis_typed.get(slots[k - 1])
    if typed is not None and (op.get('entry_typed') or not typed[0]):
        _untype(ctx, [(slots[k - 1], typed[1])])
    after = ctx.analysis_enclitic.get(slots[k - 1]) if op.get('proclitic') else None
    if after:
        _untype(ctx, [(after, True)])


def _apply_link(ctx: Context, op) -> int:
    if op.get('analysis_word_id'):
        # A morpheme the plan's own analysis creates. Its analysis and the
        # entry it names are earlier changes: written now, naming their ids.
        # Otherwise in the second pass, once they are queued.
        if (op['analysis_word_id'] in ctx.chains
                and (op.get('item_id') or op.get('new_entry_key') in ctx.entry_ids)):
            _link_planned_morpheme(ctx, op)
        else:
            ctx.planned_links.append(op)
            ctx.defer(op)
        return 1
    # A linked morpheme goes by its entry's type and stores no copy of it
    # (R2), so the link takes off a type the morpheme stores (one an unlink
    # wrote, Q1). One an unsegmented word needs is made bare, as the
    # editor's _planLinkMany makes it.
    token = _token(ctx, op, op['token_id'])
    ctx.valued.add(written_before_merge(op))
    untype = [(token, bool(op.get('untype_record')))] if op.get('untype') else []
    after = op.get('untype_after')
    if after and after not in ctx.dead_tokens and after not in ctx.types_named:
        untype.append((after, True))
    return _link(ctx, op, [token], untype=untype)


def _note_typed(ctx: Context, morpheme_id: str, m: Dict[str, Any]) -> None:
    """Record a type an analysis writes on a morpheme, and whether it is
    the "=" rule's, for a link of the plan to it (`_link_planned_morpheme`)."""
    if m.get('morph_type'):
        ctx.analysis_typed[morpheme_id] = (m.get('type_from_equals') == m['morph_type'],
                                           bool(m.get('type_from_equals')))


def _untype(ctx: Context, morphemes) -> None:
    """Take a stored type off the morphemes a link of the plan names, each
    ``(id, record)``, and the "=" rule's record with it where it has one, in
    the link's batch, as the app's links do (REV-FX-VOCAB-1, -4)."""
    for m, record in morphemes:
        ops = [{'op': 'delete', 'path': ['morphType']}] + (
            [{'op': 'delete', 'path': [EQUALS_TYPE_KEY]}] if record else [])
        ctx.b.add(lambda batch, m=m, ops=ops: batch.tokens.patch_metadata(m, ops))


def _apply_link_phrase(ctx: Context, op) -> int:
    return _link(ctx, op, list(op['token_ids']))


def _apply_unlink(ctx: Context, op) -> int:
    # A link on a token the plan deletes goes with the token (a morpheme a
    # word change or a new analysis deletes), and the server refuses a delete
    # of a link it no longer has. A multi-word expression's link goes only
    # with the last of its words.
    on = op.get('token_ids') or ([op['token_id_hint']] if op.get('token_id_hint') else [])
    if on and all(t in ctx.dead_tokens for t in on):
        return 1
    ctx.drop('vocab_links', op['link_id'])
    if op.get('keep_type'):
        _keep_type(ctx, op['token_id_hint'], op['keep_type'])
    return 1


def _keep_type(ctx: Context, morpheme_id: str, morph_type: str, bulk: bool = False) -> None:
    """Write onto a morpheme whose link goes the type its entry gave it, in
    the batch that takes the link, as the app's unlink and entry delete do
    (ruling Q1): a linked morpheme stores none (R2), and without it a suffix
    lost its "-" in every export. Not on a morpheme the plan deletes, links
    again, rewrites in an analysis or gives a type of its own.

    A delete's (``bulk``) are queued as bulk updates, as the app's
    queueKeptTypes, so its thousands of them are a few sub-ops of the
    delete's own batch: one write each took a big delete past the batch
    cap, and its first thousand types landed while core refused the delete,
    on morphemes still linked (REV-FX-AGENT-IGT-1). An unlink's one is a
    write beside its link's delete."""
    if morpheme_id in ctx.dead_tokens or morpheme_id in ctx.typed_later:
        return
    ops = [{'op': 'set', 'path': ['morphType'], 'value': morph_type}]
    if bulk:
        ctx.b.update('tokens', morpheme_id, metadata=ops)
    else:
        ctx.b.add(lambda batch, m=morpheme_id: batch.tokens.patch_metadata(m, ops))


def _apply_set_morph_type(ctx: Context, op) -> int:
    # Only a direct correction stages one (set_morpheme), so it is stamped as
    # the editor's setMorphemeType stamps it, by the edit stamp of the
    # morpheme as read (``held``, ``Stamps.edit_stamp``): a verifier's
    # approval confirms a machine morpheme and leaves a person's alone, a
    # contributor's makes it their contribution, and an approval as
    # unverified writes nothing on provenance, since a type is no value the
    # assistant proposes. A type set
    # here is chosen, so the grid's record that "=" set one goes (R47).
    # A clear the morpheme's "=" types again (CL-9) writes the rule's type.
    morph_type = op.get('equals_type') or op.get('morph_type') or None
    mid = op['morpheme_id']
    if is_virtual(mid) and mid not in ctx.materialized:
        _token(ctx, op, mid, {'morphType': morph_type} if morph_type else None)
        return 1
    taken = op.get('equals_taken') or []
    ctx.b.update('tokens', _token(ctx, op, mid),
                 metadata=metadata_ops({'morphType': morph_type, EQUALS_TYPE_KEY: op.get('equals_type'),
                                        **({EQUALS_BEFORE_KEY: None} if mid in taken else {}),
                                        **(ctx.stamps.edit_stamp(ctx.b.held_now('tokens', mid, op.get('held')))
                                           or {})}))
    for other in taken:
        if other != mid:
            ctx.b.update('tokens', other, metadata=metadata_ops({EQUALS_BEFORE_KEY: None}))
    return 1


def planned_ids(ctx: Context, value):
    """``value`` (a reference field's id, or a list of them) with each key
    of an entry the plan creates replaced by the id it is made under."""
    if isinstance(value, list):
        return [planned_ids(ctx, v) for v in value]
    return ctx.made_id(value) if isinstance(value, str) and value in ctx.new_keys else value


def _apply_create_entry(ctx: Context, op) -> int:
    # An entry a person approves carries no mark, as the lexicon editor's and
    # the vocabulary import's carry none: an entry is no annotation (owner's
    # ruling, 2026-12-11). A link to it carries the approval's stamp
    # (``_link``). A job's entry carries the job's id alone
    # (``provDetail.job``, no prov), which is how the job knows its own
    # drafts and never deletes a person's entry. The Entries screen knows a
    # draft by its Status, not by a mark (REV-PROVFIX N2).
    made = ctx.entry_ids[op['key']] = ctx.made_id(op['key'])
    metadata = {k: planned_ids(ctx, v) for k, v in (op.get('metadata') or {}).items()}
    if ctx.stamps.machine:
        metadata = {**metadata, 'provDetail': {'job': ctx.stamps.detail['job']}}
    ctx.b.add(lambda batch, o=op, i=made, m=metadata: batch.vocab_items.create(
        o['vocab_id'], o['form'], m, id=i))
    return 1


def _apply_set_entry_field(ctx: Context, op) -> int:
    ctx.b.add(lambda batch, o=op: batch.vocab_items.patch_metadata(
        planned_ids(ctx, o['item_id']), metadata_ops({o['field']: planned_ids(ctx, o.get('value')) or None})))
    return 1


def _apply_set_entry_metadata(ctx: Context, op) -> int:
    # What a delete or a merge repairs is written with it, in the lexicon's
    # last batch, so the repairs stand only if the entry goes.
    if lexicon_last(op):
        ctx.repairs.append(op)
        ctx.defer(op, LEXICON)
        return 1
    _write_entry_metadata(ctx, op)
    return 1


def _write_entry_metadata(ctx: Context, op, without=frozenset()) -> None:
    # A patch, so a null clears that key and the rest of the entry's metadata
    # is left alone.
    patch = {k: v for k, v in op['metadata'].items() if k not in without}
    if patch:
        ctx.b.add(lambda batch, i=op['item_id'], p=patch: batch.vocab_items.patch_metadata(i, metadata_ops(p)))


def _written_after(ops, repair) -> frozenset:
    """The metadata keys of ``repair``'s entry that a change standing after
    it in the plan writes. That change was worked out over the repair, and
    the repair is written in the plan's last batch, so it would put its own
    value over the later one."""
    at = next((i for i, o in enumerate(ops) if o is repair), len(ops))
    keys = set()
    for o in ops[at + 1:]:
        if o.get('item_id') == repair['item_id']:
            if o.get('kind') == 'set_entry_field':
                keys.add(o['field'])
            elif o.get('kind') == 'set_entry_metadata':
                keys.update(o['metadata'])
    return frozenset(keys)


def _apply_set_doc_metadata(ctx: Context, op) -> int:
    ctx.b.add(lambda batch, o=op: batch.documents.patch_metadata(
        o['document_id'], metadata_ops({o['field']: o.get('value') or None})))
    return 1


def _apply_create_document(ctx: Context, op) -> int:
    ctx.new_docs.append(op)  # after the batches: several dependent calls
    ctx.defer(op, 'direct')
    return 1


def _apply_make_examples(ctx: Context, op) -> int:
    ctx.example_docs.append(op)  # after the batches: several dependent calls
    ctx.defer(op, 'direct')
    return 1


def _apply_merge_entries(ctx: Context, op) -> int:
    # The core's merge, once the plan's own link changes are made: it moves
    # every link the removed entry has by then, one made since the plan was
    # read included, and deletes it. Moved one by one from the links the plan
    # read, a link made in between was deleted with the entry. The op's
    # `links` are what the card shows.
    ctx.pending_merges.append(op)
    ctx.defer(op, LEXICON)
    return 1


def _apply_delete_entry(ctx: Context, op) -> int:
    # The entry's delete takes every link to it along, so its links are not
    # deleted by id. One of them can be gone already: on a morpheme a new
    # analysis or a word change in the same batch deletes, which the server
    # takes with the morpheme and then refuses to delete again. The op still
    # lists them, for what the plan removes, and for the count the delete
    # claims (`_entry_links_now`).
    ctx.pending_deletes.append(op)
    ctx.defer(op, LEXICON)
    return 1


def _apply_rename_entry(ctx: Context, op) -> int:
    ctx.pending_renames.append(op)
    ctx.defer(op, LEXICON)
    return 1


def _write_rename_entry(ctx: Context, op) -> None:
    ctx.b.add(lambda batch, o=op: batch.vocab_items.update(o['item_id'], o['form']))
    # An untyped entry whose new headword's markers named a type takes it (R27, R38).
    if op.get('morph_type'):
        ctx.b.add(lambda batch, o=op: batch.vocab_items.patch_metadata(
            o['item_id'], [{'op': 'set', 'path': ['morphType'], 'value': o['morph_type']}]))


def _apply_rename_document(ctx: Context, op) -> int:
    ctx.b.add(lambda batch, o=op: batch.documents.update(o['document_id'], o['name']))
    return 1


def _apply_set_morpheme_form(ctx: Context, op) -> int:
    # A direct correction of one morpheme (``restamp``, set_morpheme) is
    # stamped as the editor's updateMorphemeForm stamps it. A respelling
    # carried into a morpheme's form (``respelled``) is a person's change of
    # the value, stamped as Bulk Edit stamps a respell
    # (``Stamps.value_edit_stamp`` of the morpheme as read, ``held``): a
    # verifier's makes the form theirs, a contributor's marks it contributed.
    # Any other form (one written beside a kept "=") keeps the token's stamp.
    mid = op['morpheme_id']
    if is_virtual(mid) and mid not in ctx.materialized:
        _token(ctx, op, mid, {'form': op['form']})
        return 1
    if op.get('restamp'):
        stamp = ctx.restamp()
    elif op.get('respelled'):
        stamp = ctx.stamps.value_edit_stamp(ctx.b.held_now('tokens', mid, op.get('held')), changes=True,
                                            value=op['form'], probs_key=FORM_PROBS_KEY) or {}
    else:
        stamp = {}
    ctx.b.update('tokens', _token(ctx, op, mid), metadata=metadata_ops({'form': op['form'], **stamp}))
    return 1


def _stored(ids) -> List[str]:
    """The morphemes among ``ids`` that are stored: an unsegmented word's
    derived one is named by the guards and deleted by no one."""
    return [i for i in ids or [] if not is_virtual(i)]


def _split_token(ctx: Context, op, token_key: str, position: int) -> None:
    """Split the word or sentence ``op[token_key]`` at ``position``, and give
    both halves the editor's reshape stamp (``Stamps.reshape_patch``) of its
    provenance as read (``held``): nothing for an unmarked token. The new
    half holds what the server copied onto it (preserveOnSplit), so the same
    patch makes it the left half's equal."""
    made = ctx.b.new_id()
    ctx.b.add(lambda batch, o=op: batch.tokens.split(o[token_key], position, id=made))
    patch = ctx.stamps.reshape_patch(op.get('held'))
    if patch:
        for t in (op[token_key], made):
            ctx.b.add(lambda batch, t=t: batch.tokens.patch_metadata(t, metadata_ops(patch)))


def _apply_split_word(ctx: Context, op) -> int:
    if _stored(op.get('morpheme_ids')):
        ctx.b.add(lambda batch, o=op: batch.tokens.bulk_delete(_stored(o['morpheme_ids'])))
    _split_token(ctx, op, 'word_id', op['position'])
    if op.get('space'):
        ctx.b.add(lambda batch, o=op: batch.tokens.update(o['word_id'], end=o['position'] - o['space']))
    return 1


def _merge(ctx: Context, op, key: str, others: List[str]) -> int:
    # A value or a link the plan writes on one of the merged tokens is written
    # first, in a batch of its own: core joins the values and keeps one link
    # only for what a merge gathers, and refuses a span or a link written in
    # the merge's own transaction as a second one on the token (R1 S3).
    if ctx.valued & merge_tokens(op):
        ctx.b.flush()
    if _stored(op.get('morpheme_ids')):
        ctx.b.add(lambda batch, o=op: batch.tokens.bulk_delete(_stored(o['morpheme_ids'])))
    # A multi-word expression made only of the merged words would sit on one
    # word after the merge, which is no expression: it goes first.
    for lid in op.get('mwe_ids') or []:
        ctx.drop('vocab_links', lid)
    # Sequential merges into the survivor: the server runs batch ops in order,
    # so each merge sees the widened extent. Nothing follows them: the layer
    # rules igt declares make the server join the values of the spans the
    # merge gathers on the survivor and drop the extra links, in the same
    # transaction (``spans`` and ``links`` are what the card says it does).
    for oid in others:
        ctx.b.add(lambda batch, o=op, x=oid, k=key: batch.tokens.merge(o[k], x))
    # The survivor takes the provenance of the input that most needs review,
    # then the editor's reshape stamp: nothing when none was marked.
    held = list(op.get('held') or [])
    patch = ctx.stamps.reshape_patch(held[0] if held else None, surviving_provenance(held))
    if patch:
        ctx.b.add(lambda batch, o=op, k=key: batch.tokens.patch_metadata(o[k], metadata_ops(patch)))
    return 1


def _note_joined(ctx: Context, op) -> None:
    # Only a span core joins a value into (``value`` set, as the card's
    # "values combined" note says). One it keeps as stored is not the
    # approval's to stamp.
    doc = op.get('document_id') or ctx.b.document
    kept = [(op, s['keep_id'], doc) for s in op.get('spans') or []
            if s.get('keep_id') and s.get('value') is not None]
    if kept:
        ctx.merged_spans += kept
        ctx.defer(op, 'merged')


def _apply_merge_words(ctx: Context, op) -> int:
    _note_joined(ctx, op)
    return _merge(ctx, op, 'word_id', list(op['other_ids']))


def _confirm_merged(ctx: Context) -> None:
    """The approval's word on the values a merge joined. Core gives a joined
    span the mark of the value in it that most needs review. A contributor's
    approval is their edit of every value a merge of words or sentences
    joined, so each is marked contributed (``WriterPolicy.edit_stamp``), as
    the editor's merge marks it. Any other approval confirms a joined word
    value left machine-made (``Stamps.confirm``), and leaves the rest as core
    stamped it. Under "Approve as unverified" and in a job a joined value
    keeps only the mark core gives it, whoever approves (ruled 2026-12-11,
    REV-PROVFIX R2-M1). Read once the merges stand, then written in a batch
    of its own under the plan's operation."""
    if not ctx.merged_spans or ctx.stamps.machine or ctx.stamps.unverified:
        return
    ctx.b.flush()
    # The merges stand now, so a refused confirm below leaves them counted
    # as written.
    for op in ctx.later.get('merged', ()):
        ctx.b.finish(op)
    contributor = ctx.stamps.contributed
    by_doc: Dict[Optional[str], List[tuple]] = {}
    for op, sid, doc in ctx.merged_spans:
        by_doc.setdefault(doc, []).append((op, sid))
    for doc_id, pairs in by_doc.items():
        if not doc_id:
            continue
        raw = ctx.client.documents.get(doc_id, include_body=True)
        spans = {sp['id']: sp for tl in raw.get('text_layers') or [] for tk in tl.get('token_layers') or []
                 for sl in tk.get('span_layers') or [] for sp in sl.get('spans') or []}
        for op, sid in pairs:
            sp = spans.get(sid)
            if sp is None:
                continue
            if contributor:
                frag = ctx.stamps.policy.edit_stamp(sp.get('metadata') or {})
            elif op['kind'] != 'merge_words' or not is_machine(sp.get('metadata') or {}):
                continue
            else:
                frag = ctx.stamps.confirm(False)
            if frag is None:
                continue
            with ctx.b.writing_for(op):
                ctx.b.update('spans', sid, metadata=metadata_ops(frag))
    ctx.b.flush()


def _apply_merge_sentences(ctx: Context, op) -> int:
    # The merged-away sentence's links first, onto the survivor's end, in the
    # merge's own batch (shape.link_merge), so both sentences' links stay.
    links = op.get('links')
    if links:
        if links['drops']:
            ctx.b.add(lambda batch, ids=list(links['drops']): batch.relations.bulk_delete(ids))
        for m in links['moves']:
            if m['end'] == 'source':
                ctx.b.add(lambda batch, i=m['id']: batch.relations.set_source(i, links['kept_end']))
            else:
                ctx.b.add(lambda batch, i=m['id']: batch.relations.set_target(i, links['kept_end']))
        ctx.drop('spans', links['gone_end'])
    if ctx.stamps.contributed:
        _note_joined(ctx, op)
    return _merge(ctx, op, 'sentence_id', [op['other_id']])


def _apply_delete_word(ctx: Context, op) -> int:
    # A multi-word expression the deletion would leave with one member goes
    # first. The server only trims links otherwise.
    for lid in op.get('link_ids') or []:
        ctx.drop('vocab_links', lid)
    ctx.drop('tokens', op['word_id'])  # cascades morphemes, spans, links
    return 1


def _link_end(ctx: Context, sentence_id: str, held: Optional[str]) -> str:
    """The span on a sentence a link joins: the one it holds, or one made in
    the plan's batch, once however many links of the plan name the sentence
    (the layer holds one per sentence)."""
    if held:
        return held
    made = ctx.link_ends
    if sentence_id not in made:
        made[sentence_id] = new = ctx.b.new_id()
        layer = ctx.project.link_ends_layer_id
        ctx.b.add(lambda batch: batch.spans.create(layer, [sentence_id], None, id=new))
    return made[sentence_id]


def _apply_link_sentences(ctx: Context, op) -> int:
    if not ctx.project or not ctx.project.links_layer_id:
        raise PlanError('This project has no sentence links.')
    source = _link_end(ctx, op['source_id'], op.get('source_end'))
    target = _link_end(ctx, op['target_id'], op.get('target_end'))
    rid = ctx.b.new_id()
    layer = ctx.project.links_layer_id
    ctx.b.add(lambda batch, o=op: batch.relations.create(layer, source, target, o['value'], id=rid))
    return 1


def _apply_relabel_sentence_link(ctx: Context, op) -> int:
    ctx.b.add(lambda batch, o=op: batch.relations.update(o['link_id'], o['value']))
    return 1


def _apply_unlink_sentences(ctx: Context, op) -> int:
    ctx.drop('relations', op['link_id'])
    for end in op.get('spare_ends') or []:
        ctx.drop('spans', end)
    return 1


def _apply_split_sentence(ctx: Context, op) -> int:
    _split_token(ctx, op, 'sentence_id', op['position'])
    return 1


def _apply_delete_sentence(ctx: Context, op) -> int:
    # A multi-word expression the deletion would leave with one member goes
    # first, as with a deleted word.
    for lid in op.get('mwe_ids') or []:
        ctx.drop('vocab_links', lid)
    ctx.sentence_deletes.append(op)  # after every other write: see `_write_sentence_delete`
    ctx.defer(op, 'direct')
    return 1


def _apply_edit_text(ctx: Context, op) -> int:
    ctx.text_edits.append(op)  # after the batches: several dependent calls
    ctx.defer(op, 'direct')
    return 1


def _apply_confirm(ctx: Context, op) -> int:
    # What each piece gets is the approver's to say (`Stamps.confirm`): a
    # contributor's approval makes a machine proposal their own contribution
    # and leaves a contributor's work (`contributed`, read as the plan was
    # made) for a reviewer.
    theirs = set(op.get('contributed') or [])
    written = 0

    def stamp_of(i):
        nonlocal written
        frag = ctx.stamps.confirm(i in theirs)
        if frag is None:
            ctx.confirm_left += 1
            return None
        written += 1
        if ctx.stamps.reviewed:
            ctx.confirm_accepted += 1
        return frag

    for tid in op.get('token_ids') or []:
        frag = stamp_of(tid)
        if frag is not None:
            ctx.b.update('tokens', tid, metadata=metadata_ops(frag))
    for lid in op.get('link_ids') or []:
        frag = stamp_of(lid)
        if frag is not None:
            ctx.b.add(lambda batch, i=lid, f=frag: batch.vocab_links.patch_metadata(i, metadata_ops(f)))
    for sid in op.get('span_ids') or []:
        frag = stamp_of(sid)
        if frag is not None:
            ctx.b.update('spans', sid, metadata=metadata_ops(frag))
    ctx.confirm_rows.add(op, written)
    return written


def _apply_discard_analysis(ctx: Context, op) -> int:
    # The editor's discardWordAnalysis: machine links and spans go, machine
    # morphemes after the first that hold no person's work go (their spans and
    # links cascade server-side, so they are not deleted separately), a machine
    # first morpheme with no machine one left beside it is reset to the healed
    # default, and survivors are renumbered gap-free.
    for lid in op.get('link_ids') or []:
        ctx.drop('vocab_links', lid)
    for sid in op.get('span_ids') or []:
        ctx.drop('spans', sid)
    for mid in op.get('morpheme_ids') or []:
        ctx.drop('tokens', mid)
    if op.get('reset_first_id'):
        ctx.b.add(lambda batch, i=op['reset_first_id']: batch.tokens.patch_metadata(
            i, metadata_ops({'form': None, 'morphType': None, PIECE_GAPS_KEY: None, **CLEAR_PROV})))
    for g in op.get('gaps') or []:
        ctx.b.update('tokens', g['id'], metadata=metadata_ops({PIECE_GAPS_KEY: g['gaps']}))
    for k in op.get('keep_types') or []:
        _keep_type(ctx, k['id'], k['type'])
    for r in op.get('renumber') or []:
        ctx.b.add(lambda batch, r=r: batch.tokens.update(r['id'], precedence=r['precedence']))
    return 1


# --- what each kind deletes ---------------------------------------------------------

def _set_span_deletes(op):
    return [op['span_id']] if op.get('span_id') and (op.get('value') or '') == '' else []


def _set_analysis_deletes(op):
    # The survivor's spans are deleted outright and the rest ride morphemes
    # that go with them. Both are gone by the end.
    return [sid for m in (op.get('existing') or []) for sid in (m.get('span_ids') or [])]


def _set_analysis_deletes_tokens(op):
    return [m['id'] for m in (op.get('existing') or [])[1:]]


def _merge_deletes(op):
    return ([sid for sp in (op.get('spans') or []) for sid in (sp.get('delete_ids') or [])]
            + list((op.get('links') or {}).get('delete_ids') or [])
            + list(op.get('mwe_ids') or []))


def _discard_analysis_deletes(op):
    return list(op.get('link_ids') or []) + list(op.get('span_ids') or [])


# --- what a kind writes to that no key of its own names ------------------------------

def _create_entry_writes(op):
    """A new sense hangs off the entry it is a sense of, which is named inside
    the metadata it carries rather than by a key of the op. A plan that deletes
    that entry would leave the sense hanging off an id that resolves to
    nothing."""
    return [parent_of({'metadata': op.get('metadata') or {}})]


def _sense_moved_under(op):
    """The entry a structure change puts a sense under, named inside the
    patch it writes."""
    return [parent_of({'metadata': op.get('metadata') or {}})]


def _confirm_writes(op):
    """What a confirmation the model NAMED writes to: the ids it confirms, and
    the tokens they sit on, since a span or a link whose token is deleted goes
    with it without being named anywhere.

    A confirmation over a scope (a whole document, several documents) writes to
    nothing here: the model named none of this material, it stands for whatever
    in that document awaits review, and what the plan deletes is left out of it
    when the plan is applied."""
    if not op.get('named'):
        return []
    return ([i for key in ('span_ids', 'token_ids', 'link_ids') for i in (op.get(key) or [])]
            + list((op.get('on') or {}).values()))


# --- what each scope stands for ------------------------------------------------------
#
# A scope is stored as the tool and the arguments the model gave, and resolved
# to per-span ops at approval by the same function that previewed it. The kind
# declares its resolver beside everything else it declares, and
# `resolve_scopes` runs it without naming it.

class Resolution:
    """What the scopes of one plan resolve with: a workspace over the project
    the plan is being applied to, built once however many scopes it holds."""

    def __init__(self, client, project, requester=None):
        from .workspace import Workspace
        self.client = client
        self.project = project
        self.ws = Workspace(client, project)
        self.ws.requester_id = requester
        # What each rule resolved to so far, in plan order: a later rule is
        # resolved over the values the earlier ones leave.
        self.found: List[List[Dict[str, Any]]] = []
        # What the plan's keeps hold out of every rule (core.keep): set by
        # `resolve_scopes`, since this workspace holds no plan.
        self.kept: set = set()
        # By rule (its op's id): the lexicon entries the plan's changes
        # before it remove, which it is found without, as staged.
        self.removed: Dict[int, frozenset] = {}


def _resolve_bulk_scope(res: Resolution, op):
    from .bulk import resolve_rule
    from ..core.tools import ToolError
    try:
        # Over the values only the plan's earlier rules leave, a kept value
        # read as stored, as staging found it (`bulk.sync_rules`).
        found = resolve_rule(res.ws, op.get('tool'), dict(op.get('args') or {}), list(res.found), res.kept,
                             res.removed.get(id(op), frozenset()))
        # Rebuilt now, outside add_op: held to the layers' lists as staged.
        for o in found:
            res.ws.refuse_off_list(o)
    except ToolError as e:
        raise ValueRefusal(str(e), kind=e.kind) from e
    res.found.append(found)
    return found


# --- the registry -------------------------------------------------------------------

def _bulk_scope_summary(op, n):
    # A stored replacement stands for `count` changes of several kinds. A kind
    # the registry does not know shows its identifier, as `ok.summarize` does
    # for an op of one: leaving a change out of the line the user approves is
    # worse than an ugly word in it.
    return [(KIND[k].noun if k in KIND else (k, k), int(v)) for k, v in (op.get('counts') or {}).items()]


# The workspace a kind's ``replaces`` reads, named for the annotations only:
# it imports this module.
if TYPE_CHECKING:
    from .project import Morpheme
    from .workspace import Workspace


# --- whose work a change replaces -----------------------------------------------
#
# What each kind rewrites or removes, for the card's "replace accepted work"
# line (core/work.py). A value's provenance sits on its span, a link's on the
# link, a segmentation's on its morpheme tokens. A word token is the text's
# own division, not anybody's analysis, so it never counts by itself.

def _found(ws: 'Workspace', entity_id: str):
    """(sentence, word, morpheme) for an id in a document this turn read."""
    for doc in ws._docs.values():
        hit = doc.find(entity_id)
        if hit:
            return hit
    return None


def _analysis(morphemes) -> List[str]:
    """The ids of a word's analysis: each morpheme's values and link, and the
    morphemes themselves where there is a segmentation (more than one) or a
    person gave the one its form. Any other single morpheme is the word
    itself until someone segments it."""
    morphemes = [m for m in morphemes if m is not None]
    out = [sp.id for m in morphemes for sp in m.fields.values()]
    out += [m.link.id for m in morphemes if m.link]
    if len(morphemes) > 1 or any(persons_form(m.metadata) for m in morphemes):
        out += [m.id for m in morphemes]
    return out


def _morphemes(ws: 'Workspace', ids) -> List['Morpheme']:
    """The stored morphemes among ``ids``: a derived one holds no work."""
    return [hit[2] for hit in (_found(ws, i) for i in ids or [])
            if hit and hit[2] is not None and not hit[2].virtual]


def _word_and_analysis(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    """A word that goes, with its values, its link and its analysis."""
    hit = _found(ws, op.get('word_id'))
    w = hit[1] if hit else None
    out = list(op.get('link_ids') or [])
    if w is not None:
        out += [sp.id for sp in w.fields.values()] + ([w.link.id] if w.link else [])
        out += _analysis(w.morphemes)
    return out


def _replaced_orthography(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    """An orthography value is kept on the word token. Replacing one a word
    already has, with something else, replaces what someone wrote there."""
    hit = _found(ws, op.get('word_id'))
    w = hit[1] if hit else None
    if w is not None:
        metadata = w.metadata
    else:
        # A word a query returned, in a document the turn never loaded.
        _found_it, metadata = ws.metadata_of(op.get('word_id'))
    old = (metadata or {}).get(op.get('key'))
    return [op.get('word_id')] if old and old != (op.get('value') or '') else []


def _replaced_analysis(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    existing = [m.get('id') for m in op.get('existing') or []]
    found = _morphemes(ws, existing)
    out = _analysis(found)
    # Morphemes a query returned from a document the turn never loaded: a
    # segmentation is theirs where there is more than one, or a person's form,
    # as above.
    known = {m.id for m in found}
    unread = [i for i in existing if i and i not in known]
    if len(existing) > 1 or any(persons_form(ws.metadata_of(i)[1]) for i in unread):
        out += unread
    return out + [sid for m in op.get('existing') or [] for sid in m.get('span_ids') or []]


def _replaces_set_span(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('span_id')]


def _replaces_discard_analysis(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return (list(op.get('span_ids') or []) + list(op.get('link_ids') or [])
            + _analysis(_morphemes(ws, op.get('morpheme_ids'))))


# An unsegmented word's derived morpheme is stored nowhere and holds no
# one's work: its empty metadata is not a person's.
def _replaces_set_morpheme_form(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [i for i in [op.get('morpheme_id')] if not is_virtual(i)]


def _replaces_set_morph_type(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [i for i in [op.get('morpheme_id')] if not is_virtual(i)]


def _replaces_link(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('existing_link_id')]


def _replaces_link_phrase(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('existing_link_id')]


def _replaces_unlink(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('link_id')]


def _replaces_split_word(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return _analysis(_morphemes(ws, op.get('morpheme_ids')))


def _replaces_merge_words(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return (_analysis(_morphemes(ws, op.get('morpheme_ids')))
            + [sid for sp in op.get('spans') or [] for sid in sp.get('delete_ids') or []]
            + list((op.get('links') or {}).get('delete_ids') or [])
            + list(op.get('mwe_ids') or []))


def _replaces_delete_sentence(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    """A sentence that goes, with its values and its words' values, links and
    analyses."""
    hit = _found(ws, op.get('sentence_id'))
    words = hit[0].words if hit is not None else []
    return (list(op.get('span_ids') or []) + list(op.get('link_ids') or [])
            + [m.id for w in words if len(w.morphemes) > 1 for m in w.morphemes])


def _replaces_merge_sentences(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return ([sid for sp in op.get('spans') or []
            for sid in sp.get('delete_ids') or []])


# Deleting an entry takes every link to it, and a link is a person's
# judgment that this word is that entry. A merge keeps each link, moved.
def _replaces_delete_entry(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return list(op.get('links') or [])


# What a change to a lexicon needs of the person it is made for, by kind
# (``extra['lexicon_right']``): a writer of the lexicon's own project, who adds
# entries and changes anything stored on one, or a maintainer of it, who also
# renames, merges and deletes them (core's vocabulary home rules).
LEXICON_WRITER = 'writer'
LEXICON_MAINTAINER = 'maintainer'


KIND = ok.registry([
    # The project's annotation manual. Shared with the other app: a
    # guideline has the same shape whatever the project annotates.
    *_guidelines.kinds(OpKind),
    OpKind('set_span', ('field value', 'field values'), replaces=_replaces_set_span,
           required=('layer_id', 'token_id'),
           apply=_apply_set_span, target=_span_target,
           at=('token_id',), at_kind=TOKEN, token_keys=('token_id',), deletes=_set_span_deletes,
           compact_each=('token_id', 'span_id', 'value', 'doc', 'virtual_at'), extra={'anchors': _anchors}),
    OpKind('set_analysis', ('analysis', 'analyses'), replaces=_replaced_analysis,
           required=('word_id', 'text_id', 'begin', 'end', 'morpheme_layer_id', 'morphemes'),
           apply=_apply_set_analysis, target=lambda op: ('analysis', op.get('word_id')),
           at=('word_id',), at_kind=TOKEN, token_keys=('word_id',), shape=ANALYSIS,
           deletes=_set_analysis_deletes, deletes_tokens=_set_analysis_deletes_tokens,
           extra={'anchors': _anchors}),
    OpKind('set_orthography', ('orthography value', 'orthography values'), replaces=_replaced_orthography,
           required=('word_id', 'key'),
           apply=_apply_set_orthography, target=lambda op: ('orth', op.get('word_id'), op.get('key')),
           at=('word_id',), at_kind=TOKEN, token_keys=('word_id',),
           compact_each=('word_id', 'value', 'doc')),
    OpKind('respell', ('respelling', 'respellings'), replaces=None,
           required=('text_id', 'begin', 'end', 'value'),
           apply=_apply_respell, shape=TEXT_SHAPE,
           target=lambda op: ('respell', op.get('text_id'), op.get('begin'), op.get('end')),
           compact_each=('text_id', 'begin', 'end', 'value', 'doc')),
    # `token_id`, or a morpheme a planned analysis writes, named by its word
    # and place (`planned_morpheme`). validate_ops asks for one or the other.
    # The first morpheme of a word analysed before is the stored one the
    # analysis keeps, so a link to it by place and a link to it by id are one
    # target, and the later replaces the earlier.
    OpKind('link', ('lexicon link', 'lexicon links'), replaces=_replaces_link,
           apply=_apply_link, target=lambda op: ('link', op.get('token_id') or op.get('reuses_morpheme_id') or (
               'planned', op.get('analysis_word_id'), op.get('morpheme_index'))),
           # The entry as well as the word: a link to an entry the plan removes
           # is written and then taken away with it.
           at=('token_id',), at_kind=TOKEN, token_keys=('token_id', 'analysis_word_id', 'item_id'),
           deletes=lambda op: [op.get('existing_link_id')],
           extra={'names_entry': ('item_id',), 'anchors': _anchors}),
    OpKind('unlink', ('unlink', 'unlinks'), replaces=_replaces_unlink,
           required=('link_id',), apply=_apply_unlink,
           # A multi-word expression's link is its own target: unlinking it
           # never displaces a member word's own link.
           target=lambda op: (('mwe_link', op.get('link_id')) if op.get('token_ids')
                              else ('link', op.get('token_id_hint'))),
           at=('token_id_hint', 'token_ids'), at_kind=TOKEN, deletes=lambda op: [op['link_id']], stamped=False),
    OpKind('link_phrase', ('multi-word expression', 'multi-word expressions'), replaces=_replaces_link_phrase,
           required=('token_ids',),
           apply=_apply_link_phrase, target=lambda op: ('mwe', tuple(op.get('token_ids') or [])),
           at=('token_ids',), at_kind=TOKEN, token_keys=('token_ids', 'item_id'),
           deletes=lambda op: [op.get('existing_link_id')], extra={'names_entry': ('item_id',)}),
    # The lexicon: an entry is not a document's annotation.
    OpKind('create_entry', ('new lexicon entry', 'new lexicon entries'), replaces=None,
           required=('vocab_id', 'form', 'key'),
           apply=_apply_create_entry, writes=_create_entry_writes,
           extra={'hangs_off': _create_entry_writes, 'lexicon_right': LEXICON_WRITER}),
    OpKind('set_entry_field', ('entry field', 'entry fields'), replaces=None, required=('item_id', 'field'),
           apply=_apply_set_entry_field, at=('item_id',), at_kind=ENTRY, token_keys=('item_id',),
           target=lambda op: ('entry_field', op.get('item_id'), op.get('field')),
           extra={'names_entry': ('item_id',), 'pins_entry': 'item_id', 'lexicon_right': LEXICON_WRITER}),
    OpKind('set_entry_metadata', ('entry structure change', 'entry structure changes'), replaces=None,
           required=('item_id', 'metadata'), apply=_apply_set_entry_metadata, at=('item_id',), at_kind=ENTRY,
           token_keys=('item_id',), extra={'names_entry': ('item_id',), 'hangs_off': _sense_moved_under,
                                            'pins_entry': 'item_id', 'lexicon_right': LEXICON_WRITER},
           # Keyed by the keys it writes, so renumbering a sense and promoting
           # an example on one entry are two changes rather than one replacing
           # the other.
           target=lambda op: ('entry_meta', op.get('item_id'), tuple(sorted((op.get('metadata') or {}).keys())))),
    OpKind('set_doc_metadata', ('document metadata value', 'document metadata values'), replaces=None,
           required=('document_id', 'field'), apply=_apply_set_doc_metadata,
           target=lambda op: ('doc_meta', op.get('document_id'), op.get('field')), stamped=False),
    OpKind('create_document', ('new document', 'new documents'), replaces=None, required=('name', 'text'),
           apply=_apply_create_document, target=lambda op: ('create_document', op.get('name'))),
    # Example sentences made into a document, in bulk (igt/examples.py). It
    # changes many entries at once, so it is a plan of its own.
    OpKind('make_examples', ('document of examples', 'documents of examples'), replaces=None,
           required=('name', 'vocab_id', 'rows', 'read'), apply=_apply_make_examples, shape=ok.EXCLUSIVE,
           target=lambda op: ('make_examples',),
           extra={'hangs_off': lambda op: [i for i, _ in op.get('read') or []], 'pins_entries': 'read',
                  'lexicon_right': LEXICON_WRITER}),
    OpKind('merge_entries', ('merged entry', 'merged entries'), replaces=None,
           required=('keep_id', 'remove_id'),
           apply=_apply_merge_entries, at=('keep_id',), at_kind=ENTRY,
           deletes=lambda op: [op['remove_id']] + [l['link_id'] for l in op.get('links') or []],
           extra={'removes_entry': ('remove_id',), 'names_entry': ('keep_id', 'remove_id'),
                  'lexicon_right': LEXICON_MAINTAINER}, stamped=False),
    OpKind('delete_entry', ('deleted entry', 'deleted entries'), replaces=_replaces_delete_entry,
           required=('item_id',),
           apply=_apply_delete_entry, at=('item_id',), at_kind=ENTRY,
           target=lambda op: ('delete_entry', op.get('item_id')),
           deletes=lambda op: [op['item_id']] + list(op.get('links') or []),
           extra={'removes_entry': ('item_id',), 'names_entry': ('item_id',), 'lexicon_right': LEXICON_MAINTAINER}, stamped=False),
    OpKind('rename_entry', ('renamed entry', 'renamed entries'), replaces=None, required=('item_id', 'form'),
           apply=_apply_rename_entry, at=('item_id',), at_kind=ENTRY, token_keys=('item_id',),
           target=lambda op: ('rename_entry', op.get('item_id')),
           # Pinned too: it writes the headword, and the type the new one's
           # markers name, over what was read (REV-FX-R1-1).
           compact_each=('item_id', 'form', ENTRY_READ),
           extra={'names_entry': ('item_id',), 'pins_entry': 'item_id', 'lexicon_right': LEXICON_MAINTAINER}, stamped=False),
    # Settings: the app writes them on approval and the executor reads them
    # back (`_execute`), so no pass of the executor applies one.
    # Settings, not annotation: nobody's work is in a tagset's list.
    OpKind('set_tagset', ('tagset change', 'tagset changes'), replaces=None,
           required=('owner', 'was', 'name'), stage=APP, shape=SETTINGS,
           target=lambda op: ('tagset', op.get('owner'), op.get('was')), stamped=False),
    OpKind('assign_tagset', ("field's tagset", "fields' tagsets"), replaces=None,
           required=('owner', 'field_kind', 'key'), stage=APP, shape=SETTINGS,
           target=lambda op: ('tagset_field', op.get('owner'), op.get('field_kind'), op.get('key')), stamped=False),
    # A new field, created only when the user asks for one (igt/fields.py).
    # Two fields named alike but for case are one: the app refuses the second.
    OpKind('create_field', ('new field', 'new fields'), replaces=None,
           required=('owner', 'name'), stage=APP, shape=SETTINGS,
           target=lambda op: ('create_field', op.get('owner'), op.get('scope'), (op.get('name') or '').lower()),
           stamped=False),
    # A new grammar note and changes to one, written by the app and read back
    # here (igt/notes.py). All of it is marked as machine-made until the person
    # checks its claim, so approving one has no stamp to choose. The card shows
    # the text a change replaces or removes, whoever made it.
    *(OpKind(kind, noun, replaces=None, required=('id', 'user', 'note', *required), stage=APP,
             shape=grammar_notes.SHAPE, target=target, stamped=False)
      for kind, noun, required, target in (
          (grammar_notes.CREATE, ('new grammar note', 'new grammar notes'), ('text',), None),
          (grammar_notes.TEXT, ('text block', 'text blocks'), ('block', 'text'), None),
          (grammar_notes.CLAIM, ('claim', 'claims'), ('claim', 'text'), None),
          (grammar_notes.SEARCH, ('addition of searches', 'additions of searches'), ('claim', 'searches'), None),
          (grammar_notes.EXAMPLE, ('pinned example', 'pinned examples'), ('claim', 'example'), None),
          (grammar_notes.ARGUMENT, ('argument', 'arguments'), ('claim', 'argument'), grammar_notes.note_target),
          (grammar_notes.CHANGE_TITLE, ('changed title', 'changed titles'), ('text',), grammar_notes.note_target),
          (grammar_notes.CHANGE_TEXT, ('changed text block', 'changed text blocks'), ('block', 'text', 'was'),
           grammar_notes.note_target),
          (grammar_notes.CHANGE_CLAIM, ('changed claim', 'changed claims'), ('claim', 'text', 'was'),
           grammar_notes.note_target),
          (grammar_notes.CHANGE_SEARCH, ('changed search', 'changed searches'), ('claim', 'search', 'pattern', 'was'),
           grammar_notes.note_target),
          (grammar_notes.CHANGE_EXAMPLE, ('changed example', 'changed examples'), ('claim', 'example', 'was'),
           grammar_notes.note_target),
          (grammar_notes.REMOVE, ('removal', 'removals'), ('part', 'was'), None))),
    OpKind('rename_document', ('renamed document', 'renamed documents'), replaces=None,
           required=('document_id', 'name'),
           apply=_apply_rename_document, target=lambda op: ('rename_document', op.get('document_id')), stamped=False),
    # A confirmation the model NAMED (refs) is a write to what it names, and a
    # change deleting any of it is refused in both orders like every other
    # named write. One over a scope names nothing of its own, so it keeps no
    # token keys: it is resolved when the plan is applied, leaving out what the
    # plan deletes, and the applied message says how many it left out.
    # Confirming takes nothing away, a comment adds, and a new document or a
    # new sentence boundary replaces nothing anyone annotated.
    OpKind('confirm', ('confirmation', 'confirmations'), replaces=None,
           apply=_apply_confirm, writes=_confirm_writes,
           # The exact material it confirms. Confirming the same thing twice
           # in a turn (the model retrying, two tools reaching the same
           # document) used to stage two ops, and the reply counted both, so
           # the card promised twice the confirmations it would make. Two
           # confirmations that cover DIFFERENT material have different id
           # lists and both stand.
           target=lambda op: ('confirm', op.get('doc'), tuple(op.get('span_ids') or []),
                              tuple(op.get('token_ids') or []), tuple(op.get('link_ids') or [])), stamped=False),
    OpKind('discard_analysis', ('discarded analysis', 'discarded analyses'), replaces=_replaces_discard_analysis,
           required=('word_id',),
           apply=_apply_discard_analysis, target=lambda op: ('analysis', op.get('word_id')),
           at=('word_id',), at_kind=TOKEN, token_keys=('word_id',), shape=ANALYSIS,
           deletes=_discard_analysis_deletes, deletes_tokens=lambda op: list(op.get('morpheme_ids') or []), stamped=False),
    OpKind('set_morpheme_form', ('morpheme form', 'morpheme forms'), replaces=_replaces_set_morpheme_form,
           required=('morpheme_id', 'form'),
           apply=_apply_set_morpheme_form, target=lambda op: ('morph_form', op.get('morpheme_id')),
           at=('morpheme_id',), at_kind=TOKEN, token_keys=('morpheme_id',),
           compact_each=('morpheme_id', 'form', 'doc', 'virtual_at'), extra={'anchors': _anchors}),
    OpKind('set_morph_type', ('morpheme type', 'morpheme types'), replaces=_replaces_set_morph_type,
           required=('morpheme_id',),
           apply=_apply_set_morph_type, target=lambda op: ('morph_type', op.get('morpheme_id')),
           at=('morpheme_id',), at_kind=TOKEN, token_keys=('morpheme_id',), extra={'anchors': _anchors}),
    OpKind('split_word', ('split word', 'split words'), replaces=_replaces_split_word,
           required=('word_id', 'position'),
           apply=_apply_split_word, target=lambda op: ('word_shape', op.get('word_id')),
           at=('word_id',), at_kind=TOKEN, token_keys=('word_id',), shape=WORD_SHAPE,
           deletes_tokens=lambda op: list(op.get('morpheme_ids') or []),
           extra={'bulk_deleted': ('morpheme_ids',), 'reshapes': ('word_id',), 'anchors': _anchors}),
    OpKind('merge_words', ('word merge', 'word merges'), replaces=_replaces_merge_words,
           required=('word_id', 'other_ids'),
           apply=_apply_merge_words, target=lambda op: ('word_shape', op.get('word_id')),
           shape=WORD_SHAPE, deletes=_merge_deletes,
           deletes_tokens=lambda op: list(op.get('morpheme_ids') or []) + list(op.get('other_ids') or []),
           extra={'bulk_deleted': ('morpheme_ids',), 'reshapes': ('word_id', 'other_ids'), 'merge': True}),
    OpKind('delete_word', ('deleted word', 'deleted words'), replaces=_word_and_analysis, required=('word_id',),
           apply=_apply_delete_word, target=lambda op: ('word_shape', op.get('word_id')),
           at=('word_id',), at_kind=TOKEN, shape=WORD_SHAPE,
           deletes=lambda op: list(op.get('link_ids') or []),
           deletes_tokens=lambda op: list(op.get('morpheme_ids') or []) + [op['word_id']],
           extra={'bulk_deleted': ('morpheme_ids',), 'reshapes': ('word_id',)}),
    OpKind('split_sentence', ('split sentence', 'split sentences'), replaces=None,
           required=('sentence_id', 'position'),
           apply=_apply_split_sentence, target=lambda op: ('sentence_shape', op.get('sentence_id')),
           at=('sentence_id',), at_kind=TOKEN, token_keys=('sentence_id',), shape=SENTENCE_SHAPE,
           extra={'reshapes': ('sentence_id',), 'anchors': _anchors}, stamped=False),
    OpKind('merge_sentences', ('sentence merge', 'sentence merges'), replaces=_replaces_merge_sentences,
           required=('sentence_id', 'other_id'),
           apply=_apply_merge_sentences, target=lambda op: ('sentence_shape', op.get('sentence_id')),
           at=('sentence_id',), at_kind=TOKEN, shape=SENTENCE_SHAPE, deletes=_merge_deletes,
           deletes_tokens=lambda op: [op['other_id']],
           extra={'reshapes': ('sentence_id', 'other_id'), 'merge': True}),
    # The text itself goes, so the card marks it as a text rewrite, and the
    # plan is pinned to the whole document as a text edit's is.
    OpKind('delete_sentence', ('deleted sentence', 'deleted sentences'), replaces=_replaces_delete_sentence,
           required=('document_id', 'sentence_id', 'old'),
           apply=_apply_delete_sentence, target=lambda op: ('sentence_shape', op.get('sentence_id')),
           at=('sentence_id',), at_kind=TOKEN, shape=TEXT_SHAPE,
           deletes=lambda op: list(op.get('span_ids') or []) + list(op.get('link_ids') or []),
           deletes_tokens=lambda op: [op['sentence_id']] + list(op.get('word_ids') or [])
           + list(op.get('morpheme_ids') or []),
           extra={'reshapes': ('sentence_id',)}, stamped=False),
    # The only kind whose deletions are a GUESS: the server diffs the text, so
    # a word the edit names may survive with its analysis intact. Every guard
    # treats the ids as gone, but a change naming one is dropped when the plan
    # is applied rather than refused as it is built.
    # The text itself and prose: the card's Rewrite line says so already.
    OpKind('edit_text', ('text edit', 'text edits'), replaces=None,
           required=('document_id', 'begin', 'end', 'new'),
           apply=_apply_edit_text, at=('sentence_id',), at_kind=TOKEN, shape=TEXT_SHAPE,
           target=lambda op: ('edit_text', op.get('text_id'), op.get('begin'), op.get('end')),
           deletes_tokens=lambda op: list(op.get('word_ids') or []) + list(op.get('morpheme_ids') or []),
           # Only the sentence: the WORDS a text edit names are a guess, so a
           # split or a merge of one is dropped at approval rather than refused
           # here (see `certain`).
           certain=False, extra={'reshapes': ('sentence_id',)}),
    # Links between two sentences of one document (igt/sentencelinks.py). A
    # person's, as the app's are: no provenance, so one Approve.
    OpKind('link_sentences', ('sentence link', 'sentence links'), replaces=None,
           required=('document_id', 'source_id', 'target_id', 'value'),
           apply=_apply_link_sentences, at=('source_id',), at_kind=TOKEN, token_keys=('source_id', 'target_id'),
           target=lambda op: ('sentence_link', tuple(sorted((op.get('source_id'), op.get('target_id'))))),
           stamped=False),
    OpKind('relabel_sentence_link', ('relabelled sentence link', 'relabelled sentence links'), replaces=None,
           required=('document_id', 'link_id', 'value'),
           apply=_apply_relabel_sentence_link, at=('sentence_id',), at_kind=TOKEN,
           target=lambda op: ('sentence_link_label', op.get('link_id')), stamped=False),
    OpKind('unlink_sentences', ('removed sentence link', 'removed sentence links'), replaces=None,
           required=('document_id', 'link_id'),
           apply=_apply_unlink_sentences, at=('sentence_id',), at_kind=TOKEN,
           target=lambda op: ('sentence_unlink', op.get('link_id')), stamped=False),
    OpKind('add_comment', ('comment', 'comments'), replaces=None, required=('entity_type', 'entity_id', 'body'),
           apply=apply_add_comment, at=('entity_id',), at_kind=TOKEN, token_keys=('entity_id',), stamped=False),
    OpKind('restore_document', ('document restore', 'document restores'), replaces=None,
           required=('document_id', 'as_of'),
           apply=apply_restore_document, shape=ok.EXCLUSIVE,
           target=lambda op: ('restore', op.get('document_id')), stamped=False),
    # Resolved to the ops it stands for at approval, so the executor never
    # sees one. The summary counts what it stands for.
    # Resolved when approved, from the documents as they are then, and a
    # restore puts back what was there: neither names what it replaces now.
    OpKind('bulk_scope', ('corpus-wide change', 'corpus-wide changes'), replaces=None,
           required=('tool', 'args', 'counts'),
           stage=ok.RESOLVED, shape=ok.SCOPE, resolve=_resolve_bulk_scope,
           summary=_bulk_scope_summary, target=rules.target),
    # A value kept out of a rule of the plan (core.keep): placed on the card
    # at the word it keeps, writing nothing.
    _keep.kind(OpKind, at=('token_id',), at_kind=TOKEN),
])

# Every table below is the registry read a different way. None of them is
# maintained beside it.
# The kinds that move a word's boundaries, a sentence boundary, the baseline
# text, or a morpheme chain. Nothing corpus-wide may share a plan with one.
RESHAPES = ok.shaped(KIND, WORD_SHAPE, SENTENCE_SHAPE, TEXT_SHAPE, ANALYSIS)
# Kinds resolved to the ops they stand for at approval, and kinds that own
# their whole plan. A scope is a kind that says how to resolve itself, and an
# exclusive kind is the registry's tag, so a second one of either joins by
# being declared.
SCOPES = ok.scopes(KIND)
EXCLUSIVE_KINDS = ok.shaped(KIND, ok.EXCLUSIVE)
# The settings kinds, a plan of their own (`igt.tagsets`).
SETTINGS_KINDS = ok.shaped(KIND, SETTINGS)
# The kinds that write to a morpheme by id, so a plan that rewrites the chain
# those morphemes belong to knows which of its other ops are now moot.
MORPHEME_KEY = 'morpheme_id'
MORPHEME_WRITERS = tuple(name for name, keys in ok.token_keys(KIND).items() if MORPHEME_KEY in keys)


def reshaped_subjects(ops: List[Dict[str, Any]], *shapes: str, merges_only: bool = False) -> set:
    """The words and sentences the plan's shape ops re-cut, by the keys each
    kind declares (``extra['reshapes']``).

    ``shapes`` narrows it to kinds of one shape; ``merges_only`` to the kinds
    that fold two things into one. Both are the registry's own tags, so a new
    shape kind joins every rule built on this by being declared rather than by
    being added to a list beside each of them.
    """
    out: set = set()
    for op in ops:
        spec = KIND.get(op.get('kind'))
        if spec is None or (shapes and spec.shape not in shapes):
            continue
        if merges_only and not spec.extra.get('merge'):
            continue
        for key in spec.extra.get('reshapes') or ():
            value = op.get(key)
            out.update(value if isinstance(value, (list, tuple)) else ([value] if value else []))
    return out


def removed_entries(ops: List[Dict[str, Any]]) -> frozenset:
    """Lexicon entries the plan deletes or merges away. One reader, because
    the tools refuse a write to one of these and the executor refuses a merge
    into one, and the two have to mean the same set."""
    out: set = set()
    for op in ops:
        spec = KIND.get(op.get('kind'))
        for key in ((spec.extra.get('removes_entry') if spec else None) or ()):
            if op.get(key):
                out.add(op[key])
    return frozenset(out)


def named_entries(ops: List[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """The stored lexicon entries the plan's changes name (a link's entry,
    both entries of a merge, an entry whose field, structure or headword a
    change sets, one it deletes, one a new or moved sense hangs off), each
    with the first change naming it. An entry the plan creates is named by
    its key and is never here. The keys are each kind's own
    (``extra['names_entry']``), and the entry a sense hangs off is named in
    the metadata it writes (``extra['hangs_off']``)."""
    created = {op.get('key') for op in ops if op.get('kind') == 'create_entry'} - {None}
    out: Dict[str, Dict[str, Any]] = {}
    for op in ops:
        spec = KIND.get(op.get('kind'))
        if spec is None:
            continue
        named = [op.get(key) for key in (spec.extra.get('names_entry') or ())]
        named += list((spec.extra['hangs_off'](op) if 'hangs_off' in spec.extra else None) or [])
        for iid in named:
            if iid and iid not in created:
                out.setdefault(iid, op)
    return out


def _entry_named(op: Dict[str, Any]) -> str:
    """An entry the way a refusal names it: its headword as the plan read it,
    or, for a change that does not carry one, the change the user saw."""
    if op.get('entry_form'):
        return f'the lexicon entry "{op["entry_form"]}"'
    return f'a lexicon entry this plan names ("{op.get("label") or op.get("kind")}")'


#: Up to this many entries a plan names are read one by one at approval. Past
#: it, each lexicon of the project is read once, whole: a respelling carried
#: into the headwords names every entry it renames, and one read each cost
#: about 6 ms against a core on the same machine (20 s for 3000), with every
#: document of the plan held locked meanwhile.
ENTRY_READS_ONE_BY_ONE = 20


def _gone(op: Dict[str, Any], by_lexicon: bool = False) -> str:
    if by_lexicon:
        return (f"{_entry_named(op)} no longer exists in this project's lexicons (deleted, merged away or its "
                'lexicon taken out of the project since the plan was made)')
    return f'{_entry_named(op)} no longer exists (deleted or merged away since the plan was made)'


def entry_stamp(item: Dict[str, Any]) -> str:
    """An entry's headword and metadata as one short digest. Core keeps no
    version of an entry, so its content is the version."""
    raw = json.dumps([item.get('form'), item.get('metadata') or {}], sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()[:16]


def lexicon_need(op: Dict[str, Any]) -> Optional[Tuple[str, Optional[str], Optional[str]]]:
    """What ``op`` asks of the lexicon it writes: ``(right, vocab id, entry
    id)``, the lexicon named by a create (``vocab_id``) and otherwise by the
    entry the change is placed at, or None for a change that writes no lexicon
    (a link writes a document). A kind placed at an entry that declares no
    right is a maintainer's, so a kind added later is never let through by
    being left out."""
    spec = KIND.get(op.get('kind'))
    if spec is None:
        return None
    right = spec.extra.get('lexicon_right') or (LEXICON_MAINTAINER if spec.at and spec.at_kind == ENTRY else None)
    if right is None:
        return None
    if not spec.at:
        return right, op.get('vocab_id'), None
    return right, None, op.get((spec.extra.get('removes_entry') or spec.at)[0])


def pinned_entry(op: Dict[str, Any]) -> Optional[str]:
    """The entry ``op`` is written over as it was read, or None."""
    spec = KIND.get(op.get('kind'))
    key = spec.extra.get('pins_entry') if spec is not None else None
    return op.get(key) if key else None


def _pinned_moved(op: Dict[str, Any], now: Dict[str, Dict[str, Any]]) -> List[str]:
    """Which of the many entries one change pins (``extra['pins_entries']``,
    ``[entry id, digest]`` pairs) read otherwise now, the first few by name."""
    spec = KIND.get(op.get('kind'))
    key = spec.extra.get('pins_entries') if spec is not None else None
    moved = [now[i] for i, read in (op.get(key) or [] if key else []) if i in now and entry_stamp(now[i]) != read]
    out = [f'the lexicon entry "{it.get("form") or it["id"]}" changed since the plan was made' for it in moved[:3]]
    more = len(moved) - 3
    return out + ([f'{more} more entries changed since the plan was made'] if more > 0 else [])


def check_entries(client, ops: List[Dict[str, Any]], project=None, requester: Optional[str] = None) -> None:
    """Refuse the plan, before anything is written, when an entry it names is
    gone from the server, or one it changes as it read it (:data:`ENTRY_READ`)
    has changed since, or one it deletes or merges away has a sense under it
    the plan did not read (:data:`SENSES_READ`), or a lexicon it writes or
    links to is no longer one the user ``requester`` may (:func:`_lexicon_moved`).

    An entry deleted or merged away since the plan was made, where no
    document the plan pins links it, moved no version the staleness check
    reads. A link to it failed its batch: the second one, for a link to a
    morpheme the plan's own analysis creates, after the analysis had been
    written.

    A few entries are read by id. The server answers an id it no longer has
    with a 404 to an administrator, and with a 403 to anyone else and to any
    delegated token, which is also its answer for an entry in a lexicon the
    reader cannot reach. So a 403 is settled by the project's lexicons
    (``project.vocabs``): an entry none of them holds is gone, and a lexicon
    that cannot be read is a failure to read, never a deletion. Many entries
    are settled by those lexicons directly, one read each. Without a project
    a 403 counts as gone."""
    named = named_entries(ops)
    if not named:
        if project is not None:
            moved = _lexicon_moved(client, ops, project, {}, requester)
            if moved:
                raise PlanOutOfDate(moved)
        return
    vocab_ids = [v['id'] for v in (getattr(project, 'vocabs', None) or []) if v.get('id')]
    reasons = []
    # An entry that could not be read is a check that did not run, not an
    # edit: no new plan is asked for (``PlanOutOfDate.replan``).
    unread = False
    unsure: Dict[str, Dict[str, Any]] = {}
    # Each entry as it is now, by id.
    now: Dict[str, Dict[str, Any]] = {}
    # A link into a borrowed lexicon names that lexicon (``entry_lexicon``,
    # see ``tools._borrowed_lexicon``). Once the borrowing has ended, its
    # entries cannot be read here, and a 403 would read as a deletion: the
    # reason is the lexicon no longer linked (:func:`_lexicon_moved`), and the
    # entry is not read.
    unlinked = {item_id: op['entry_lexicon'] for item_id, op in named.items()
                if project is not None and op.get('entry_lexicon') and op['entry_lexicon'] not in vocab_ids}
    named = {item_id: op for item_id, op in named.items() if item_id not in unlinked}
    layers: Dict[str, List[Dict[str, Any]]] = {}

    def lexicon(vid: str) -> List[Dict[str, Any]]:
        """The items of the project's lexicon ``vid`` as they are now, read once."""
        if vid not in layers:
            try:
                layers[vid] = [{**it, 'layer': vid}
                               for it in client.vocab_layers.get(vid, include_items=True).get('items') or []]
            except Exception as e:  # noqa: BLE001 - the entries cannot be checked: the plan cannot apply
                name = next((v.get('name') for v in project.vocabs if v.get('id') == vid), None)
                where = f'the lexicon "{name}"' if name else 'a lexicon of this project'
                raise PlanOutOfDate(reasons + [f'{where} could not be read to check the entries this plan names '
                                               f'({requester_message(e)})'], replan=False) from e
        return layers[vid]
    if vocab_ids and len(named) > ENTRY_READS_ONE_BY_ONE:
        unsure = dict(named)
    else:
        for item_id, op in named.items():
            try:
                now[item_id] = client.vocab_items.get(item_id)
            except Exception as e:  # noqa: BLE001 - gone or unreadable: the plan cannot apply
                status = getattr(e, 'status', None)
                if status == 404 or (status == 403 and not vocab_ids):
                    reasons.append(_gone(op))
                elif status == 403:
                    unsure[item_id] = op
                else:
                    unread = True
                    reasons.append(f'{_entry_named(op)} could not be read ({requester_message(e)})')
    if unsure:
        held = set()
        for vid in vocab_ids:
            layer = lexicon(vid)
            held.update(it.get('id') for it in layer)
            now.update((it['id'], it) for it in layer if it.get('id') in unsure)
        reasons.extend(_gone(op, by_lexicon=True) for item_id, op in unsure.items() if item_id not in held)
    # A delete or a merge frees or moves the senses it read: one added under
    # the entry since would be left under an entry that is gone.
    removing = [op for op in ops if (KIND[op['kind']].extra.get('removes_entry') if op.get('kind') in KIND else None)]
    if removing and vocab_ids:
        under: Dict[str, set] = {}
        for vid in vocab_ids:
            for it in lexicon(vid):
                under.setdefault(parent_of(it), set()).add(it.get('id'))
        for op in removing:
            item_id = op.get(KIND[op['kind']].extra['removes_entry'][0])
            if under.get(item_id, set()) - set(op.get(SENSES_READ) or ()):
                form = (now.get(item_id) or {}).get('form')
                reasons.append(f'the lexicon entry "{form}" got a sense since the plan was made' if form
                               else f'{_entry_named(op)} got a sense since the plan was made')
        # A delete clears the references to the entry that it read
        # (:data:`REFS_READ`): one set since, another entry's variantOf pointed
        # at it, would name an entry that is gone. A merge's own write
        # repoints them.
        fields = {v['id']: item_ref_fields(v.get('fields')) for v in project.vocabs if v.get('id')}
        for op in removing:
            if op.get('kind') != 'delete_entry':
                continue
            item_id = op.get('item_id')
            read = set(op.get(REFS_READ) or ())
            if any(it.get('id') not in read and any(item_id in ref_ids(it, f) for f in fields.get(vid, ()))
                   for vid in vocab_ids for it in lexicon(vid)):
                form = (now.get(item_id) or {}).get('form')
                reasons.append(f'the lexicon entry "{form}" got a reference since the plan was made' if form
                               else f'{_entry_named(op)} got a reference since the plan was made')
    changed = set()
    for op in ops:
        reasons.extend(_pinned_moved(op, now))
        item_id = pinned_entry(op)
        item = now.get(item_id)
        if item is None or not op.get(ENTRY_READ) or item_id in changed or entry_stamp(item) == op[ENTRY_READ]:
            continue
        changed.add(item_id)
        reasons.append(f'the lexicon entry "{item.get("form") or item_id}" changed since the plan was made')
    if project is not None:
        reasons.extend(_lexicon_moved(client, ops, project,
                                      {**unlinked, **{i: it.get('layer') for i, it in now.items()}}, requester))
    if reasons:
        raise PlanOutOfDate(reasons, replan=not unread)


def _lexicon_moved(client, ops: List[Dict[str, Any]], project, layer_of: Dict[str, Optional[str]],
                   requester: Optional[str]) -> List[str]:
    """What stands, at approval, between the plan and the lexicons it writes
    or links words to, as the project has them now (``project.vocabs``,
    read for the approval): a lexicon taken out of the project, one that now
    belongs to another project (a move), which is read only here, or a right
    over a lexicon of this project the user ``requester`` no longer holds
    (:meth:`Workspace.lexicon_refusal` asked again). ``layer_of`` is the
    lexicon of each existing entry the plan names, as read for the check."""
    vocabs = {v['id']: v for v in project.vocabs if v.get('id')}
    out: List[str] = []
    admin = None

    def say(reason):
        if reason not in out:
            out.append(reason)
    for op in ops:
        need = lexicon_need(op)
        spec = KIND.get(op.get('kind'))
        if need is None:
            # A link to an entry: its lexicon must still be linked here.
            for key in (spec.extra.get('names_entry') or () if spec is not None else ()):
                vid = layer_of.get(op.get(key))
                if vid and vid not in vocabs:
                    say('a lexicon this plan links words to is no longer linked to this project')
            continue
        right, vid, item = need
        vid = vid or layer_of.get(item)
        if not vid:
            continue
        v = vocabs.get(vid)
        if v is None:
            say('a lexicon this plan changes is no longer linked to this project')
            continue
        if v.get('borrowed'):
            say(f'the lexicon "{v["name"]}" now belongs to another project and is read only here')
            continue
        role = project_role(getattr(project, 'roles', None), requester) if requester else LEXICON_MAINTAINER
        if role == LEXICON_MAINTAINER or (right == LEXICON_WRITER and role == LEXICON_WRITER):
            continue
        if admin is None:
            admin = Requester(client, requester).is_admin()
        if admin:
            continue
        say(f'only a maintainer of this project can rename, merge, delete or restore entries of the lexicon '
            f'"{v["name"]}"' if right == LEXICON_MAINTAINER
            else f'only a writer or maintainer of this project can change the lexicon "{v["name"]}"')
    return out


def move_phrase(n: int) -> str:
    """How a merge's label counts the links it moves."""
    return f'move {n} link{"s" if n != 1 else ""}'


def settle_merges(ops: List[Dict[str, Any]]) -> tuple:
    """Each merge with the moves another change in the plan takes out of its
    hands, and what was taken: ``(ops, [(merge, link, taker)])``.

    A merge moves every link of the entry it removes onto the one it keeps,
    by the ids it read. A link the plan also replaces (a link of the same
    word or morpheme to another entry), unlinks or deletes belongs to that
    change: moving it as well wrote a second link on the word or morpheme,
    or undid the unlink. A link on a token the plan deletes (a morpheme a new
    analysis replaces) has nothing to be moved onto, and a multi-word
    expression keeps the members that stay.

    Worked out from the plan as it stands, so dropping the change that took a
    link gives the merge its move back. The staged op keeps every link it
    read, and the card and the executor read what this leaves."""
    out: List[Dict[str, Any]] = []
    taken_from: List[tuple] = []
    for i, op in enumerate(ops):
        if op.get('kind') != 'merge_entries' or not op.get('links'):
            out.append(op)
            continue
        # The other changes, less one removing the same entry (a delete of
        # it, which `normalize_ops` drops beside the merge).
        others = [o for j, o in enumerate(ops) if j != i and op.get('remove_id') not in removed_entries([o])]
        gone = ok.removed_ids(KIND, others, only_certain=True)
        moves = []
        for link in op['links']:
            tokens = list(link.get('token_ids') or [])
            kept = [t for t in tokens if t not in gone]
            if link.get('link_id') in gone or (kept != tokens and (len(tokens) == 1 or len(kept) < 2)):
                taker = next((o for o in others if {link.get('link_id'), *tokens}
                              & ok.removed_ids(KIND, [o], only_certain=True)), None)
                taken_from.append((op, link, taker))
            else:
                moves.append(link if kept == tokens else {**link, 'token_ids': kept})
        if len(moves) != len(op['links']):
            label = op.get('label') or ''
            at = label.rfind(move_phrase(len(op['links'])))
            if at >= 0:
                label = label[:at] + move_phrase(len(moves)) + label[at + len(move_phrase(len(op['links']))):]
            op = {**op, 'links': moves, 'label': label}
        out.append(op)
    return out, taken_from


def refuse_two_links(ops: List[Dict[str, Any]]) -> None:
    """Refuse a plan that would write two own links on one word or morpheme,
    whichever changes they come from (links, and the links a merge moves). A
    multi-word expression is a link of its own and never counts."""
    seen: Dict[Any, Dict[str, Any]] = {}
    for op in ops:
        if op.get('kind') == 'link':
            keys = [KIND['link'].target(op)]
        elif op.get('kind') == 'merge_entries':
            keys = [('link', l['token_ids'][0]) for l in op.get('links') or [] if len(l.get('token_ids') or []) == 1]
        else:
            continue
        for key in keys:
            if key in seen:
                raise ValueRefusal(f'{op.get("label") or op["kind"]} and {seen[key].get("label") or seen[key]["kind"]} '
                                   'would write two lexicon links on one word or morpheme', kind='conflict')
            seen[key] = op


def analysed_morphemes(ops: List[Dict[str, Any]]) -> set:
    """The morphemes the plan's analyses rewrite: an analysis keeps the first
    of its word's stored chain, with the values and type it gives it, and
    deletes the rest. Of a word nobody had segmented, it replaces the derived
    morpheme (``virtual:<word id>``). A change of its own to any of them is
    moot."""
    out = set()
    for op in ops:
        if op.get('kind') != 'set_analysis':
            continue
        existing = op.get('existing') or []
        out.update(m.get('id') for m in existing)
        if not existing and op.get('word_id'):
            out.add(virtual_morpheme_id(op['word_id']))
    return out - {None}


def planned_morpheme(ops: List[Dict[str, Any]], link: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """The morpheme a link names by its word and place, in the analysis
    ``ops`` plan for that word, or None when they plan none, or none with a
    morpheme there spelt as the link read it. The spelling is the check that
    the analysis is still the one the link was made against: a later analysis
    of the same word replaces the first, and its second morpheme may be
    another morpheme altogether."""
    k = link.get('morpheme_index')
    if not isinstance(k, int) or isinstance(k, bool) or k < 1:
        return None
    for op in ops:
        if op.get('kind') == 'set_analysis' and op.get('word_id') == link.get('analysis_word_id'):
            chain = op.get('morphemes') or []
            if not (k <= len(chain) and chain[k - 1].get('form') == link.get('morpheme_form')):
                return None
            # At the first place, the stored morpheme the analysis keeps is the
            # one the link replaces the link of, so it must be the one the
            # link was made against.
            kept = ((op.get('existing') or [{}])[0] or {}).get('id') if k == 1 else None
            return chain[k - 1] if link.get('reuses_morpheme_id') == kept else None
    return None


def validate_ops(ops: List[Dict[str, Any]]) -> None:
    """Reject a malformed plan BEFORE anything is written."""
    # A rule writing values only may share a plan with a reshape of a document
    # it reaches (`bulk.values_rule`).
    from .bulk import values_rule
    reach = {d for op in ops if op.get('kind') in SCOPES and not values_rule(op)
             for d in (op.get('documents') or [])}
    if reach:
        for op in ops:
            if op.get('kind') in RESHAPES and (not op.get('doc') or op['doc'] in reach):
                raise ValueRefusal('this plan holds a corpus-wide change and reshapes a document it reaches; '
                                   'the two would meet for the first time in the batch', kind='conflict')
    # A link to an entry the plan creates is written once that entry has an
    # id, in the executor's second pass, so one naming no entry of the plan
    # would fail there with the first batch already written.
    new_keys = {op.get('key') for op in ops if op.get('kind') == 'create_entry'}
    for i, op in enumerate(ops):
        spec = ok.kind_of(KIND, op, index=i + 1)
        kind = spec.name
        for k in spec.required:
            if op.get(k) in (None, '') and not (k in ('begin', 'end') and op.get(k) == 0):
                raise ValueError(f'op {i + 1} ({kind}): missing {k}')
        if kind == 'set_analysis' and (not isinstance(op['morphemes'], list) or not op['morphemes']
                                       or any(not (m.get('form') or '').strip() for m in op['morphemes'])):
            raise ValueError(f'op {i + 1} (set_analysis): morphemes must be a non-empty list with non-empty forms')
        if kind == 'link' and not op.get('token_id'):
            if not op.get('analysis_word_id'):
                raise ValueError(f'op {i + 1} (link): missing token_id')
            if planned_morpheme(ops, op) is None:
                raise ValueRefusal(f'op {i + 1} (link): names morpheme {op.get("morpheme_index")} of an analysis '
                                   'this plan does not hold', kind='not-found')
        if kind in ('link', 'link_phrase') and not (op.get('item_id') or op.get('new_entry_key')):
            raise ValueError(f'op {i + 1} ({kind}): needs item_id or new_entry_key')
        if kind in ('link', 'link_phrase') and not op.get('item_id') and op.get('new_entry_key') not in new_keys:
            raise ValueRefusal(f'op {i + 1} ({kind}): links to an entry this plan does not create', kind='not-found')
        if kind in ('set_entry_field', 'create_entry'):
            values = [op.get('item_id'), op.get('value'), *(op.get('metadata') or {}).values()]
            named = [v for x in values for v in (x if isinstance(x, list) else [x])
                     if is_new_key(v)]
            if any(v not in new_keys for v in named):
                raise ValueRefusal(f'op {i + 1} ({kind}): names an entry this plan does not create',
                                   kind='not-found')
        if kind == 'link_phrase' and (not isinstance(op['token_ids'], list) or len(op['token_ids']) < 2):
            raise ValueError(f'op {i + 1} (link_phrase): token_ids must list two or more words')
        if kind == 'confirm' and not any(op.get(k) for k in ('span_ids', 'token_ids', 'link_ids')):
            raise ValueError(f'op {i + 1} (confirm): nothing to confirm')
        if kind == 'set_span' and op.get(PLANNED) is not None:
            # A value on a word of a retyped sentence is written in the text
            # edit's follow-up: one with no such edit in the plan (dropped,
            # or a job's edit it could not apply) has nowhere to go.
            p = op[PLANNED]
            edit = next((o for o in ops if o.get('kind') == 'edit_text' and o.get('planned_words') is not None
                         and o.get('sentence_id') == p.get('sentence_id')), None)
            if edit is None or not 1 <= (p.get('index') or 0) <= len(edit['planned_words']):
                raise ValueRefusal(f'op {i + 1} ({op.get("label") or kind}): names a word of a retyped sentence, '
                                   'and this plan holds no retype that makes it', kind='conflict')
        if kind == 'merge_words' and not isinstance(op['other_ids'], list):
            raise ValueError(f'op {i + 1} (merge_words): other_ids must be a list')
        if kind == 'edit_text' and not (op['new'] or '').strip():
            raise ValueError(f'op {i + 1} (edit_text): the new text is empty')
        if spec.shape == ok.EXCLUSIVE and len(ops) > 1:
            raise ValueRefusal(f'op {i + 1} ({kind}): a {spec.noun[0]} must be the only op in its plan',
                               kind='conflict')


def _bulk_gone(ops) -> set:
    """Tokens that go without a `delete` call of their own: taken by a
    `bulk_delete`, or cascaded by the delete of the word above them. A single
    delete of one 404s and the batch it shares is atomic, while the bulk
    tolerates ids already gone, so the single delete is the one to skip."""
    out = set()
    for op in ops:
        spec = KIND.get(op.get('kind'))
        for key in ((spec.extra.get('bulk_deleted') if spec else None) or ()):
            out.update(op.get(key) or [])
    return out


def _dead_tokens(ops) -> set:
    """Tokens (words and morphemes) the plan deletes.

    An analysis op removes morphemes too. Nothing else in the plan may
    annotate or confirm one of those: the patch lands after the delete in the
    same atomic batch and takes the whole plan down with it."""
    return ok.removed_tokens(KIND, ops)


def _doomed_ids(ops) -> set:
    """Ids other ops in the plan delete, which a confirm must not touch (a
    patch of a deleted entity fails the whole batch)."""
    return ok.removed_ids(KIND, ops)


def normalize_ops(ops: List[Dict[str, Any]]) -> tuple:
    """Resolve interactions between ops in one plan: drop links to entries the
    plan deletes or merges away, refuse a merge whose survivor is removed by
    another op, dedupe entry deletes, collapse repeated respells of one range
    (last wins) and refuse overlapping ones. Returns (ops, notes)."""
    notes: List[str] = []
    removed = removed_entries(ops)
    # Morphemes another op rewrites wholesale (set_analysis replaces the chain,
    # discard_analysis deletes or resets it): a form patch on them is moot.
    rewritten = set(analysed_morphemes(ops))
    for op in ops:
        if op.get('kind') == 'discard_analysis':
            rewritten.update(op.get('morpheme_ids') or [])
            if op.get('reset_first_id'):
                rewritten.add(op['reset_first_id'])
    for op in ops:
        if op.get('kind') == 'merge_entries' and op['keep_id'] in removed:
            raise ValueRefusal(f'merge into {op["keep_id"]}: that entry is deleted or merged away by another op in this plan',
                               kind='conflict')
    out: List[Dict[str, Any]] = []
    seen_delete = set()
    respell_at: Dict[tuple, int] = {}
    doomed = _doomed_ids(ops)
    dead = _dead_tokens(ops)
    analysed = analysed_morphemes(ops)
    certainly_doomed = ok.doomed_writes(KIND, ops)
    maybe_doomed = ok.doomed_writes(KIND, ops, only_certain=False)
    for op, certain, maybe in zip(ops, certainly_doomed, maybe_doomed):
        k = op.get('kind')
        # What this op writes to and the OTHER ops delete: the word a change
        # sits on, the entry a link points at, the span a comment is anchored
        # to, the material a confirmation the model NAMED confirms.
        # `ok.doomed_writes` is the one home of that rule, shared with ud and
        # umr, and it leaves out what this op itself removes.
        #
        # A CERTAIN delete is refused as the plan is built, in both orders, so
        # a card never promises a change that will not happen. Reaching here
        # with one means the plan was built some way the staging guard does not
        # cover, and refusing the whole plan says so rather than applying most
        # of it.
        if certain:
            raise ValueRefusal(f'{op.get("label") or k}: what it names is deleted or merged away by '
                               'another change in this plan', kind='conflict')
        # A text edit's word ids are a GUESS (the server diffs the text and
        # may keep the word), so the op is dropped rather than refused: it
        # is moot if the word goes, and the plan was already approved. A
        # confirmation covers several things and keeps the ones that survive,
        # below.
        # A value on a word of a retyped sentence names its word as planned,
        # and is written after the edit, on the word the edit leaves there.
        if maybe and k != 'confirm' and op.get(PLANNED) is None:
            notes.append(f'dropped: {op.get("label") or k} '
                         '(what it names is deleted or merged away in this plan)')
            continue
        # `.get`: the set of kinds is the registry's now, so this reads an op
        # of whatever kind declares the key rather than the two that were
        # named here, and one missing it is a plan refused by `validate_ops`
        # rather than a KeyError from three steps further on.
        if k in MORPHEME_WRITERS and op.get(MORPHEME_KEY) in rewritten:
            notes.append(f'dropped: {op.get("label") or "a morpheme change"} (that analysis is rewritten in this plan)')
            continue
        # A value on a morpheme an analysis rewrites: the analysis deletes the
        # spans the value was read from and writes its own. The tools never
        # stage one (the planned analysis takes the value), so this is a plan
        # built some other way, and the analysis's value is the one written.
        if k == 'set_span' and op.get('token_id') in analysed:
            notes.append(f'dropped: {op.get("label") or "a field value"} (that analysis is rewritten in this plan)')
            continue
        if k == 'confirm' and (doomed or dead):
            # A confirmation over a scope stands for the material awaiting
            # review in a document, which the model never named: what the plan
            # deletes is left out of it here, and the note says how much. One
            # the model DID name reaches this only for a text edit's guess,
            # since a certain delete refuses above.
            # `on` says which token each span and link sits on, because a span
            # whose token is deleted is gone without ever being named.
            on = op.get('on') or {}
            kept = {key: [i for i in (op.get(key) or [])
                          if i not in doomed and on.get(i) not in dead]
                    for key in ('span_ids', 'token_ids', 'link_ids')}
            left_out = sum(len(op.get(key) or []) - len(kept[key]) for key in kept)
            op = {**op, **kept}
            if not any(op[key] for key in ('span_ids', 'token_ids', 'link_ids')):
                notes.append(f'dropped: {op.get("label") or "a confirmation"} (everything it confirms is deleted in this plan)')
                continue
            if left_out:
                notes.append(f'{op.get("label") or "a confirmation"}: {left_out} '
                             f'annotation{"s" if left_out != 1 else ""} left unconfirmed '
                             '(deleted in this plan)')
        if k == 'delete_entry':
            if op['item_id'] in seen_delete:
                continue
            seen_delete.add(op['item_id'])
            if any(o.get('kind') == 'merge_entries' and o['remove_id'] == op['item_id'] for o in ops):
                notes.append(f'dropped: {op.get("label") or "an entry delete"} '
                             '(a merge in this plan already removes that entry)')
                continue
        if k == 'respell':
            key = (op['text_id'], op['begin'], op['end'])
            for (t, b, e), idx in respell_at.items():
                if t == op['text_id'] and (b, e) != (op['begin'], op['end']) and b < op['end'] and op['begin'] < e:
                    raise ValueRefusal(f'respellings overlap in one text ({b}-{e} and {op["begin"]}-{op["end"]})',
                                       kind='conflict')
            if key in respell_at:
                out[respell_at[key]] = op  # last wins
                continue
            respell_at[key] = len(out)
        out.append(op)
    # A link to a morpheme of an analysis dropped above has nothing to be
    # written on. Dropped with it, since the second pass would fail with the
    # first batch already written.
    kept = []
    for op in out:
        if op.get('kind') == 'link' and op.get('analysis_word_id') and planned_morpheme(out, op) is None:
            notes.append(f'dropped: {op.get("label") or "a link"} (the analysis it links a morpheme of was dropped)')
            continue
        kept.append(op)
    # A merge leaves the links the rest of the plan takes (see settle_merges).
    # The card already shows what it leaves, so this finds nothing more for a
    # plan the tools built, and one built some other way is settled here.
    kept, taken = settle_merges(kept)
    for merge, _link_, taker in taken:
        notes.append(f'{merge.get("label") or "a merge"}: leaves a link to another change in this plan'
                     + (f' ({taker["label"]})' if taker and taker.get('label') else '')
                     + ', which replaces or removes it')
    refuse_two_links(kept)
    return kept, notes


def execute_plan(client, ops: List[Dict[str, Any]], *, source: str, label: str, project=None,
                 stamp_mode: str = 'verified', contributor: str = None,
                 requester: Optional[str] = None, detail: Optional[Dict[str, Any]] = None,
                 seed: Optional[str] = None) -> Dict[str, int]:
    """Apply ``ops`` with ``client`` under one operation labelled ``label``.
    Returns per-kind counts of what was applied (plus ``notes`` for anything
    dropped). ``project`` (an IgtProject) is needed only by document-creating
    ops. ``stamp_mode`` is ``'verified'`` (machine-made, human-confirmed: the
    default), ``'unverified'`` (machine-made, unconfirmed), ``'human'`` (no
    provenance keys at all) or ``'contributed'``
    (the approver's own unreviewed work; needs ``contributor``, their user
    id). ``requester`` is the user the plan acts for: a corpus-wide change
    worked out again here leaves out what that user may not change, as its
    preview did. Raises :class:`PlanError` with the applied count if a later
    batch fails: batches are atomic individually, the plan as a whole is not.
    ``detail`` is what the writes' provDetail names (see :class:`Stamps`).
    ``seed`` is the plan's id: every row the plan creates is named by an id
    drawn from it (:class:`Minter`), so a request sent again after its
    answer was lost names the same rows. Without one they are drawn from a fresh id."""
    return run_plan(
        KIND, client, ops, source=source, stamp_mode=stamp_mode, contributor=contributor, detail=detail, seed=seed,
        validate=validate_ops, resolve=lambda o: resolve_scopes(client, project, o, requester),
        normalize=normalize_ops, check=lambda o: check_entries(client, o, project, requester),
        execute=lambda o, notes, stamps, ids, tracker: _execute(
            client, o, label=label, project=project, counts=Counter(), notes=notes, stamps=stamps, tracker=tracker,
            ids=ids))


def resolve_scopes(client, project, ops: List[Dict[str, Any]], requester: Optional[str] = None):
    """The per-span ops a stored corpus-wide change stands for, computed
    again NOW by the same function that previewed it. Approval has already
    refused the plan if a matched document moved since, so what is found
    here is what was counted.

    Each scope kind declares its own resolver and this dispatches on that, so
    a kind added later is resolved without being named here."""
    notes: List[str] = []
    if not any(ok.resolver(KIND, op) for op in ops):
        return ops, notes
    if project is None:
        raise ValueError('a corpus-wide change needs the project to read the corpus with')
    res = Resolution(client, project, requester)
    from .bulk import kept_targets
    from .queries import PLAN_OPS
    # The guards a rule runs where it is found read the plan being applied.
    setattr(res.ws, PLAN_OPS, ops)
    res.kept = kept_targets(ops)
    res.removed = {id(op): removed_entries(ops[:i]) for i, op in enumerate(ops) if rules.is_rule(op)}
    keep = rule_keep(res.ws, ops, notes)

    def check(op, found):
        # A rule must find what it found when it was staged, in every
        # document (`core.rules.check_matched`): the plan is refused whole
        # otherwise.
        if rules.is_rule(op):
            rules.check_matched(op, rules.matched(KIND, found, lambda o: o.get('doc'), res.ws.replaces_work),
                                lambda d: res.ws.corpus.doc_name(d), lambda d: _doc_name(res.ws, d))
    # A value two rules change is written once, by the later one, as staging
    # counted it (`bulk.settle_rules`).
    # A value the rules set back to what is stored is no change, never
    # written or restamped (`bulk.writes_stored`).
    from .bulk import later_rule_wins, writes_stored
    rows = {op[ok.ROW] for op in ops if rules.is_rule(op) and ok.ROW in op}
    return ok.resolve_ops(KIND, res, ops, keep, check=check,
                          final=lambda out: later_rule_wins(out, rows, ok.ROW,
                                                            lambda o: writes_stored(res.ws, o))), notes


def rule_keep(ws, ops: List[Dict[str, Any]], notes: Optional[List[str]] = None):
    """Whether a change a rule found is one it writes, given the plan ``ops``
    (:func:`core.opkind.named_beats_scope`, which notes each drop in
    ``notes``): a change the model made by name beats it, and a value on a
    morpheme an analysis of the plan rewrites is moot."""
    from .workspace import op_target
    analysed = analysed_morphemes(ops)
    return ok.named_beats_scope(
        KIND, ops, notes, target=op_target,
        moot=lambda o: 'an analysis the plan writes replaces it' if ws.moot_under(o, analysed) else None)


def _doc_name(ws, doc_id: str) -> str:
    """A document as a refusal names it: quoted, an inner quote escaped."""
    try:
        return ws.doc_label(doc_id, quote=True)
    except Exception:  # noqa: BLE001 - a name is for the sentence; the id still says which
        return qv(doc_id)


def creates_first(ops: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """``ops`` with each planned entry created before any op naming its key
    (REV-SVB-9), so a plan that stops partway never leaves a reference to an
    id not made yet: when an op names a key before its create, every create
    goes first, each after the creates it names (two that name each other
    keep their order). Otherwise ``ops`` as they are, ids and all."""
    texts = [json.dumps(o, default=str) for o in ops]
    creates = [i for i, o in enumerate(ops) if o.get('kind') == 'create_entry' and is_new_key(o.get('key'))]
    if not any(json.dumps(ops[c]['key']) in texts[i] for c in creates for i in range(c)):
        return ops
    left, order = list(creates), []
    while left:
        ready = [c for c in left if not any(json.dumps(ops[d]['key']) in texts[c] for d in left if d != c)]
        pick = ready[0] if ready else left[0]
        order.append(pick)
        left.remove(pick)
    return [ops[c] for c in order] + [o for i, o in enumerate(ops) if i not in set(creates)]


def _execute(client, ops, *, label, project, counts, notes, stamps: Stamps, tracker=None,
             ids: Optional[Minter] = None) -> Dict[str, int]:
    ops = creates_first(ops)
    # Tagset changes and new fields, each always a plan of its own, are
    # written by the app with the user's session before it sends the approval
    # (igt/tagsets.py, igt/fields.py): here they are only read back.
    if ops and all(op.get('kind') in SETTINGS_KINDS for op in ops):
        if project is None:
            raise ValueError('settings changes need the project')
        return verify_settings(client, project, ops)
    if grammar_notes.note_ops(ops):
        if project is None:
            raise ValueError('changes to a grammar note need the project')
        return grammar_notes.verify_notes(client, project.id, ops)
    # An unknown kind, one that should have been resolved away, or one staged
    # for a pass this executor does not run refuses before the first batch
    # opens rather than being written as nothing under a label saying it was
    # applied.
    with executing(KIND, client, ops, STAGES, label, tracker=tracker, ids=ids) as b:
        ctx = Context(client, project, stamps, counts, notes, b)
        ctx.new_keys = frozenset(op['key'] for op in ops if op['kind'] == 'create_entry')
        # Seeded with what goes without a delete call of its own, so a single
        # delete naming the same id is never issued beside it.
        for _tid in _bulk_gone(ops):
            ctx.gone.add(('tokens', _tid))
        # Certainly: a text edit's token deletes are a guess, and an unlink
        # skipped on a guess would leave the link. A word a merge folds away
        # is deleted, but core's merge moves its link onto the survivor, so
        # an unlink of that link is written (R1-6).
        ctx.dead_tokens = ok.removed_tokens(KIND, ops, only_certain=True) - {
            t for op in ops if KIND[op['kind']].extra.get('merge') for t in op.get('other_ids') or []}
        ctx.types_named = analysed_morphemes(ops) | {
            op.get('morpheme_id') for op in ops if op['kind'] == 'set_morph_type'} - {None}
        ctx.typed_later = ctx.types_named | {op.get('token_id') for op in ops if op['kind'] == 'link'} - {None}

        for op in ops:
            spec = KIND[op['kind']]
            # Its writes carry the version of the document it is for, when
            # the plan holds several (core.plan.Batcher.writing_for).
            with b.writing_for(op):
                n = spec.apply(ctx, op)
            n = 1 if n is None else n
            # An applier that wrote nothing (clearing a value that was not
            # there) adds no key. A zero-valued one reaches the user as
            # "0 field values" on the applied card.
            if n:
                counts[spec.noun[1]] += n
            if not ctx.deferred(op) and not any(op is r for r in ctx.restores):
                b.finish(op)

        # Second pass: what names a change the plan makes after it (a link to
        # an entry or a morpheme created later on), by the id it is made under.
        for tokens, key, document, untype in ctx.pending_links:
            with b.writing_for(document):
                _link_new_entry(ctx, tokens, key, untype)
        for op in ctx.planned_links:
            with b.writing_for(op):
                _link_planned_morpheme(ctx, op)
        b.flush()
        for op in ctx.later.get('second', ()):
            b.finish(op)
        _confirm_merged(ctx)

        # A restore is the server's own single operation over the document.
        for op in ctx.restores:
            with b.on_client(op['document_id']):
                client.documents.restore(op['document_id'], op['as_of'])
            b.applied += 1
            b.finish(op)

        # Text edits after the batches (which carry pre-edit offsets).
        # Region edits first, highest region first: each is re-verified
        # against the live body, and the tools only let a region sit after
        # every respelling of the same text, so the respellings' offsets
        # still hold afterwards.
        for op in sorted(ctx.text_edits, key=lambda o: -o['begin']):
            if project is None:
                raise ValueError('edit_text needs the project')
            values = ctx.after_edit.get(op.get('sentence_id'), []) if op.get('sentence_id') else []
            with b.on_client(op['document_id']):
                # Finished once the edit is written: a refusal of its values
                # after it leaves it counted as written (REV-RR-2).
                _write_text_edit(client, project, op, b.new_id, values=values, stamps=ctx.stamps,
                                 edited=lambda o=op: b.finish(o))
            for v in values:
                b.finish(v)
        # Whole-token replaces keep the token (and its morphemes, which share
        # its extent) and shift everything after it.
        for text_id, edits in ctx.respells.items():
            edits.sort(key=lambda e: -e[0])
            doc_id = _document_of_text(ctx.later.get(f'respell:{text_id}'))
            with b.on_client(doc_id):
                _write_respells(client, project, doc_id, text_id, edits, ctx.stamps)
            for op in ctx.later.get(f'respell:{text_id}', ()):
                b.finish(op)
        # Sentence deletions last: each finds its sentence by id in the text
        # as the writes above left it.
        for op in ctx.sentence_deletes:
            if project is None:
                raise ValueError('delete_sentence needs the project')
            with b.on_client(op['document_id']):
                _write_sentence_delete(client, project, op)
            b.finish(op)

        for op in ctx.new_docs:
            if project is None:
                raise ValueError('create_document needs the project')
            # A new document is no document the plan holds, so its writes do
            # not carry the version of the one it does (core/plan.py
            # `holding`): claimed for the new one they would all be refused.
            held, client.strict_mode_document_id = client.strict_mode_document_id, None
            try:
                create_document(client, project, op['name'], op['text'], op.get('metadata') or {},
                                b.new_id)
            finally:
                client.strict_mode_document_id = held
            b.finish(op)
        for op in ctx.example_docs:
            from .examples import write_examples
            write_examples(ctx, op)
            b.finish(op)
        _write_lexicon(ctx, ops)
        said = confirm_note(ctx.confirm_accepted, ctx.confirm_left)
        if said:
            notes.append(said)
        unwritten = ctx.confirm_rows.unwritten()
    return executed(counts, notes, unwritten)


def _write_lexicon(ctx: Context, ops) -> None:
    """The plan's last batch: the entry renames, merges and deletes, each
    with the repairs it carries (R1-3). Each moves the version of every
    document linking the entry, so it comes after every document write: a
    write of the plan's to such a document after it carried a version the
    plan had itself moved past (R1-5).

    A Delete entry reads the entry's links now, once the plan's own changes
    to them stand (`_entry_links_now`), and claims their number, so the
    server refuses it, with everything else in the batch, when a link was
    made since or the entry is linked in projects this one cannot open.
    Either way nothing of the batch is written: no sense freed and no
    reference cleared for an entry that stays."""
    if not (ctx.pending_renames or ctx.pending_merges or ctx.pending_deletes or ctx.repairs):
        return
    b = ctx.b
    b.flush()
    deletes = []
    for op in ctx.pending_deletes:
        if any(m['remove_id'] == op['item_id'] for m in ctx.pending_merges) \
                or any(d is not op and d['item_id'] == op['item_id'] for d, _n in deletes):
            continue
        links = _entry_links_now(ctx.client, ctx.project, op)
        if any(link not in set(op.get('links') or []) for link in links):
            raise PlanError(f'An entry got a link after this plan was read, so it was not '
                            f'deleted ({op.get("label") or "Delete entry"}).', b.applied, len(ops))
        deletes.append((op, len(links)))
    repairs: Dict[str, List[Dict[str, Any]]] = {}
    for op in ctx.repairs:
        repairs.setdefault(op[REPAIR_OF], []).append(op)
    # The types the deletes leave on their morphemes are written before
    # anything here moves a document's version: a rename, a merge or another
    # delete does, and a type written to that document after it is refused.
    # A plan too big for one batch keeps each delete whole instead, so no type
    # stands where the delete is then refused.
    types_first = (sum(1 + len(op.get('keep_on') or []) for op, _n in deletes) + len(ctx.pending_renames)
                   + len(ctx.pending_merges) + len(ctx.repairs)) < b.budget
    if types_first:
        for op, _n in deletes:
            with b.writing_for(op):
                for mid in op.get('keep_on') or []:
                    _keep_type(ctx, mid, op['keep_type'], bulk=True)
        b.drain()
    for op in ctx.pending_renames:
        with b.writing_for(op):
            _write_rename_entry(ctx, op)
    merged = set()
    for op in ctx.pending_merges:
        if op['remove_id'] in merged:
            continue
        merged.add(op['remove_id'])
        with b.writing_for(op):
            for r in repairs.pop(op['remove_id'], ()):
                _write_entry_metadata(ctx, r, _written_after(ops, r))
            b.add(lambda batch, k=op['keep_id'], r=op['remove_id']: batch.vocab_items.merge(k, [r]))
    try:
        # A delete's change can fill a batch, which is then sent as its
        # block ends, so the refusal is read the same wherever it comes.
        # The deletes sent, whole, before one core refuses: a delete whose
        # kept types fill a batch is sent as its block ends (REV-LAST-2).
        landed: List[Dict[str, Any]] = []
        waiting: List[Dict[str, Any]] = []
        for op, n in deletes:
            with b.writing_for(op):
                for r in repairs.pop(op['item_id'], ()):
                    _write_entry_metadata(ctx, r, _written_after(ops, r))
                for mid in (op.get('keep_on') or []) if not types_first else []:
                    _keep_type(ctx, mid, op['keep_type'], bulk=True)
                # Before the delete, which moves the versions of the
                # documents its links are in.
                b.drain()
                b.add(lambda batch, i=op['item_id'], n=n: batch.vocab_items.delete(i, expected_link_count=n))
            waiting.append(op)
            if not b.queued:
                landed, waiting = landed + waiting, []
        # A repair whose delete or merge the plan no longer holds.
        for r in [r for rs in repairs.values() for r in rs]:
            with b.writing_for(r):
                _write_entry_metadata(ctx, r, _written_after(ops, r))
        b.flush()
    except PlaidAPIError as e:
        # Every link it has in this project is one the plan read, so the
        # server counting more means links in projects this one cannot
        # open, which the assistant can neither see nor take.
        if deletes and e.status == 409 and 'links' in (e.response_data or {}):
            raise _linked_elsewhere([op for op, _n in deletes if op not in landed], landed) from e
        raise
    for op in ctx.later.get(LEXICON, ()):
        b.finish(op)


def _write_respells(client, project, doc_id, text_id, edits, stamps: Optional[Stamps]) -> None:
    """One text's whole-token replaces, and in the same batch the stamp of
    each segment whose text they change, as the editor's respell and Bulk
    Edit stamp it and as a Baseline save does (``retyped_segment_stamps``
    with the approver's value edit stamp): a respelled machine segment
    counts as checked, so a re-run of Transcribe keeps it."""
    replaces = [{'type': 'replace', 'index': bg, 'length': en - bg, 'value': v} for bg, en, v in edits]
    segments = _segments_of(client, project, doc_id) if stamps is not None else []
    stamped = retyped_segment_stamps(segments, [{'begin': bg, 'end': en} for bg, en, _v in edits],
                                     lambda md: stamps.value_edit_stamp(md, changes=True))
    if not stamped:
        client.texts.update(text_id, replaces)
        return
    with client.batched() as fb:
        fb.texts.update(text_id, replaces)
        for i in range(0, len(stamped), FORM_CHUNK):
            fb.tokens.bulk_update([{'id': s['id'], 'metadata': metadata_ops(s['metadata'])}
                                   for s in stamped[i:i + FORM_CHUNK]])


def _segments_of(client, project, doc_id) -> List[Dict[str, Any]]:
    """The document's time-aligned segments as stored, none without the layer."""
    from .project import find_layer
    if project is None or not project.alignment_layer_id or not doc_id:
        return []
    raw = client.documents.get(doc_id, include_body=True)
    _, layer = find_layer(raw.get('text_layers'), project.alignment_layer_id)
    return list((layer or {}).get('tokens') or [])


def _document_of_text(ops) -> Optional[str]:
    """The document a respelled text belongs to, as its ops name it."""
    return next((op.get('doc') for op in ops or () if op.get('doc')), None)


#: What to do about a Delete entry refused for links elsewhere: planning again
#: can only leave the delete out (W-PY3).
WITHOUT_THE_DELETE = 'Ask the assistant to plan again without the delete.'


def _linked_elsewhere(deletes: List[Dict[str, Any]], landed: List[Dict[str, Any]] = ()) -> PlanOutOfDate:
    """The refusal of ``deletes``, one of which is linked where the
    assistant cannot see, after ``landed``, the deletes sent before it."""
    if landed:
        def names(ops):
            return ', '.join(op.get('name') or 'an entry' for op in ops)
        done = f'{names(landed)} {"was" if len(landed) == 1 else "were"} deleted'
        if len(deletes) == 1:
            rest = f'{names(deletes)} is linked in projects this assistant cannot open, so it was not deleted'
        else:
            rest = (f'one of {names(deletes)} is linked in projects this assistant cannot open, so none of '
                    'them was deleted')
        return PlanOutOfDate([f'{done}, and {rest}'], then=WITHOUT_THE_DELETE, replan=False)
    if len(deletes) == 1:
        name = deletes[0].get('name')
        what = f'The entry {name}' if name else 'The entry'
        return PlanOutOfDate([f'{what} is linked in projects this assistant cannot open, so it was not '
                              f'deleted'], then=WITHOUT_THE_DELETE, replan=False)
    return PlanOutOfDate(['An entry this plan deletes is linked in projects this assistant cannot open, '
                          'so none was deleted'], then=WITHOUT_THE_DELETE, replan=False)


def _entry_links_now(client, project, op) -> List[str]:
    """The links a delete_entry takes, read after the plan's own earlier
    writes (the first ``len(op['links']) + 1`` of them). Every one must be a
    link the plan read (``op['links']``), or the delete would take a link
    someone made since, which the card never showed. The delete then claims
    their number (``expected_link_count``), so the server refuses it when a
    link is made in between, or when the entry has links in projects this one
    cannot see."""
    if project is None:
        raise ValueError('delete_entry needs the project')
    seen = set(op.get('links') or [])
    res = client.query({'where': [['link', '?l', {'item': op['item_id']}]],
                        'scope': {'project_ids': [project.id]},
                        'return': {'group': ['?l.id'], 'aggregates': [['count']]},
                        'limit': len(seen) + 1})
    return [row[0] for row in (res or {}).get('results') or []]


def create_document(client, project, name: str, text: str, metadata: Dict[str, Any], new_id):
    """Document + baseline text + sentence and word tokens, tokenized as the
    editor would (one sentence per line, and the words a Baseline save gives a
    first text, which the server makes). Each is made under an id from ``new_id()`` (a :class:`Minter`),
    and one an earlier send of the plan made is taken as made. Returns the new
    document id."""
    doc_id = new_id()
    # No metadata is none sent: a null is refused as a metadata map.
    if metadata:
        new_id.once(lambda: client.documents.create(project.id, name, metadata, id=doc_id))
    else:
        new_id.once(lambda: client.documents.create(project.id, name, id=doc_id))
    # A failure here leaves the document as made, and the plan settles as
    # partly applied.
    _seed_text(client, project, doc_id, text, new_id)
    return doc_id


def _seed_text(client, project, doc_id: str, text: str, new_id) -> str:
    """A document's first text, with sentence and word tokens. Returns the text id.

    The words are the server's: the create names the word layer when the
    project's "Tokenize new text" is on (``tokenize_layer``). The sentence
    layer is a partition, which the server takes only whole: the first
    sentence starts at 0, each runs to the start of the next, so the newline
    and the whitespace after it stay with the sentence before (as
    ``_line_starts`` says), and the last runs to the end of the text."""
    from plaid_client import compose_text
    # Composed, as the server stores it, so the sentences are measured on the
    # text that is stored.
    text = compose_text(text)[0]
    text_id = new_id()
    tokenize = project.word_layer_id if project.tokenize_new_text else None
    made, sentences = _sentence_rows(project, text_id, text, new_id)

    # One batch, as igt's own first save sends it: the words the create makes
    # sit in no sentence until the sentences are made, so a run that stopped
    # between two requests would leave them there.
    def send():
        with client.batched() as b:
            b.texts.create(project.text_layer_id, doc_id, text, id=text_id, tokenize_layer=tokenize)
            if sentences:
                b.tokens.bulk_create(sentences)

    new_id.once(send, whole=True)
    return text_id


def _sentence_rows(project, text_id: str, body: str, new_id) -> Tuple[List[tuple], List[Dict[str, Any]]]:
    """The sentence partition of a text that has none, one sentence per
    line, as igt's own saves seed it, to be made whole in one bulk create,
    since the server refuses a single token on a partitioning layer. A text of
    whitespace only is one sentence. Returns the (begin, end, id) of each and
    the bulk create's rows."""
    from .project import split_sentences
    if not body:
        return [], []
    lines = split_sentences(body)
    starts = [0] + [b for b, _ in lines[1:]]
    ends = starts[1:] + [len(body)]
    made = [(b, e, new_id()) for b, e in zip(starts, ends)]
    sentences = [{'token_layer_id': project.sentence_layer_id, 'text': text_id, 'begin': b, 'end': e,
                  'id': i} for b, e, i in made]
    return made, sentences


def _line_starts(body: str, begin: int, end: int) -> List[int]:
    """Where sentences should begin inside body[begin:end): the region's
    first non-blank position and the one after every newline in it (leading
    whitespace stays with the sentence before, as the server's gap-fill
    leaves it)."""
    i = begin
    while i < end and body[i].isspace():
        i += 1
    out = [i]
    while i < end:
        if body[i] == '\n':
            j = i + 1
            while j < end and body[j].isspace():
                j += 1
            if j < end:
                out.append(j)
            i = j
        else:
            i += 1
    return out


def _write_text_edit(client, project, op: Dict[str, Any], new_id, values=(),
                     stamps: Optional[Stamps] = None, edited=None) -> None:
    """Replace body[begin:end] (verified to still read ``old``) with ``new``
    as edits at their place (``texts.edit`` with the digest of the body read),
    so no word outside the region can be taken for the one changed, then, in
    ONE batch after it (the edit's follow-up, none when there is nothing to
    follow), respell the forms the edit respelled and give the edited region
    the sentence boundaries its line starts call for. So an edit is two
    requests at most, the edit and its follow-up. The edit names the word
    layer when the project's "Tokenize new text" is on, and the server makes
    the words of the text it types. What it creates is made under ids from
    ``new_id()``.

    ``values`` are the word values planned on the retyped sentence
    (``retyped``), written in the follow-up on the words the edit left, once
    the sentence reads as the retype planned it: the same words in the same
    order, each a word it already had where the plan says so and a new one
    where it says that. A sentence that came out otherwise is refused before
    the follow-up, so no value is written on a word it was not planned for.
    The follow-up is not sent at all then: a job reads its values as written
    once the follow-up's key landed. ``edited()`` is called once the edit
    itself is written, so a refusal after it counts the edit as written
    (REV-RR-2)."""
    from plaid_client import gaps_to_ops
    from .project import find_layer
    _refuse_values_off_their_words(op, values)
    doc_id, text_id, new = op['document_id'], op.get('text_id'), op['new']
    if not text_id:
        _seed_text(client, project, doc_id, new, new_id)
        if edited is not None:
            edited()
        return
    raw = client.documents.get(doc_id, include_body=True)
    tl, _ = find_layer(raw.get('text_layers'), project.word_layer_id)
    body = ((tl or {}).get('text') or {}).get('body') or ''
    b, e = op['begin'], op['end']
    if body[b:e] != op['old']:
        raise ValueRefusal(f'the text no longer reads "{op["old"][:40]}" at {b}-{e}; the document changed since the plan was made',
                           kind='conflict')
    before = _sole_forms(tl, project, body)
    segs_before = _segment_texts(raw, project, body)
    values_before = _word_values(raw, project)
    new_body = body[:b] + new + body[e:]
    gaps = _region_gaps(op['old'], new, b, project.ignored_cfg)
    client.texts.edit(text_id, gaps_to_ops(gaps), None,
                      base=((tl or {}).get('text') or {}).get('digest'), versioned=True,
                      tokenize_layer=project.word_layer_id if project.tokenize_new_text else None)
    if edited is not None:
        edited()
    raw = client.documents.get(doc_id, include_body=True)
    stored_tl, sent_layer = find_layer(raw.get('text_layers'), project.sentence_layer_id)
    # The server stores the body composed: text written that composes with a
    # letter beside it becomes one character with it, unless a token edge
    # falls between them, and which token takes the text is its rule's to
    # say. The region is moved onto the body it stored.
    composed = _composed_as(new_body, ((stored_tl or {}).get('text') or {}).get('body') or '')
    if composed is None:
        raise ValueRefusal('the text changed while the edit was written; its sentences were not split',
                           kind='conflict')
    new_body, at = composed
    region_end = at(b + len(new))
    b = at(b)
    forms = _followed_forms(project, before, stored_tl, people_kept=stamps is not None and stamps.machine,
                            stamps=stamps)
    sents = sorted((t['begin'], t['end'], t['id']) for t in (sent_layer or {}).get('tokens') or [])
    sent_marks = {t['id']: t.get('metadata') for t in (sent_layer or {}).get('tokens') or []}
    seeded: List[Dict[str, Any]] = []
    if not sents:
        # A text with no sentence (an empty one, or an edit that took them
        # all) gets its partition seeded, as the app's save seeds it. It is
        # measured on the body the server stored, since core refuses a
        # partition that does not end at the text's length.
        stored = ((stored_tl or {}).get('text') or {}).get('body') or ''
        sents, seeded = _sentence_rows(project, text_id, stored, new_id)
    splits = []
    for p in _line_starts(new_body, b, region_end):
        hit = next((s for s in sents if s[0] < p < s[1]), None)
        # Only a boundary that leaves text on both sides: never a blank sentence.
        if hit is None or not new_body[hit[0]:p].strip() or not new_body[p:hit[1]].strip():
            continue
        sb, se, sid = hit
        made = new_id()
        # The new piece takes what the server copies from the sentence cut
        # (preserveOnSplit).
        sent_marks[made] = sent_marks.get(sid)
        splits.append((sid, p, made))
        sents.remove(hit)
        sents.extend([(sb, p, sid), (p, se, made)])
        sents.sort()
    # A piece of a cut sentence that holds only the text typed is a sentence
    # the writer made, which carries no mark, as the Media tab's cut for a
    # new segment's text (PROVAUDIT B1), wherever the typed text sits. A
    # piece holding any of the old text keeps the mark it has.
    typed = _typed_stretches(op['old'], new, op['begin'], project.ignored_cfg, at)
    cut = {sid for sid, _p, _m in splits} | {m for _s, _p, m in splits}
    unmark = [i for x, y, i in sents
              if i in cut and any(k in (sent_marks.get(i) or {}) for k in CLEAR_PROV)
              and _holds_only(new_body, x, y, typed)]
    spans = _planned_spans(project, op, raw, values, new_id, stamps) if values else None
    retyped = _retyped_segments(raw, project, segs_before, stamps)
    planned_ids = {*spans['delete'], *(u['id'] for u in spans['update'])} if spans else set()
    joined = [u for u in _joined_values(raw, project, values_before, stamps) if u['id'] not in planned_ids]
    if not (forms or seeded or splits or spans or retyped or joined):
        return

    # Each write in order, as they were sent one by one: core runs a batch's
    # writes in order, so a split names a sentence seeded before it.
    def send():
        with client.batched() as fb:
            for i in range(0, len(forms), FORM_CHUNK):
                fb.tokens.bulk_update(forms[i:i + FORM_CHUNK])
            for i in range(0, len(retyped), FORM_CHUNK):
                fb.tokens.bulk_update(retyped[i:i + FORM_CHUNK])
            if seeded:
                fb.tokens.bulk_create(seeded)
            for sid, p, made in splits:
                fb.tokens.split(sid, p, id=made)
            for i in unmark:
                fb.tokens.patch_metadata(i, metadata_ops(CLEAR_PROV))
            if joined:
                fb.spans.bulk_update(joined)
            if spans:
                if spans['delete']:
                    fb.spans.bulk_delete(spans['delete'])
                if spans['update']:
                    fb.spans.bulk_update(spans['update'])
                for layer_id, token, value, meta, made in spans['create']:
                    fb.spans.create(layer_id, [token], value, meta, id=made)
    new_id.once(send, whole=True)


def _typed_stretches(old: str, new: str, begin: int, cfg, at) -> List[Tuple[int, int]]:
    """Where the text an edit typed lies in the body it stores: each gap's
    value (``_region_gaps``), moved by the edit's earlier gaps and onto the
    stored body by ``at``."""
    out, shift = [], 0
    for gap in _region_gaps(old, new, begin, cfg):
        start = gap['start'] + shift
        if gap['value']:
            out.append((at(start), at(start + len(gap['value']))))
        shift += len(gap['value']) - (gap['end'] - gap['start'])
    return out


def _holds_only(body: str, x: int, y: int, stretches) -> bool:
    """Whether every letter, mark and digit of ``body[x:y]`` lies in one of
    ``stretches``. Spaces and punctuation are left aside: an edit typed
    before a kept full stop leaves that stop to the piece it typed."""
    return all(unicodedata.category(ch)[0] not in 'LMN' or any(a <= i < e for a, e in stretches)
               for i, ch in enumerate(body[x:y], start=x))


def _segment_texts(raw, project, body: str) -> Dict[str, tuple]:
    """Each time-aligned segment's text in ``body`` and its metadata, by id."""
    from .project import find_layer
    if not project.alignment_layer_id:
        return {}
    _, layer = find_layer(raw.get('text_layers'), project.alignment_layer_id)
    return {t['id']: (body[t['begin']:t['end']], t.get('metadata') or {})
            for t in (layer or {}).get('tokens') or []}


def _word_values(raw, project) -> Dict[str, tuple]:
    """Each value on a word and its metadata, by the span's id."""
    from .project import find_layer
    _, layer = find_layer(raw.get('text_layers'), project.word_layer_id)
    return {sp['id']: (sp.get('value'), sp.get('metadata') or {})
            for sl in (layer or {}).get('span_layers') or [] for sp in sl.get('spans') or []}


def _joined_values(raw, project, before: Dict[str, tuple], stamps: Optional[Stamps]) -> List[Dict[str, Any]]:
    """The bulk updates that give the approval's word on each value the edit
    joined with another when it made two words one, as :func:`_confirm_merged`
    gives it on a merge's. ``raw`` is the document read after the edit,
    ``before`` :func:`_word_values` of it as it was. Someone else may have
    changed a value between the two, so one counts as joined when it holds
    one whose annotation is gone."""
    if stamps is None or stamps.machine or stamps.unverified:
        return []
    out = []
    now = _word_values(raw, project)
    gone = {str(value) for sid, (value, _md) in before.items() if sid not in now}
    for sid, (value, md) in now.items():
        if sid not in before or same_stored_value(before[sid][0], value) \
                or gone.isdisjoint([str(value), *str(value).split(' | ')]):
            continue
        if stamps.contributed:
            frag = stamps.policy.edit_stamp(md)
        else:
            frag = stamps.confirm(False) if is_machine(md) else None
        if frag is not None:
            out.append({'id': sid, 'metadata': metadata_ops(frag)})
    return out


def _retyped_segments(raw, project, before: Dict[str, tuple], stamps: Optional[Stamps]) -> List[Dict[str, Any]]:
    """The bulk updates that stamp each segment whose words the edit
    retyped, as the same edit in its Media row stamps it (the editor's
    ``segmentTextStamp``, the approver's value edit stamp,
    ``Stamps.value_edit_stamp``): a verifier's approval makes a transcriber's
    segment the person's, a contributor's marks it contributed. ``raw`` is the
    document read after the edit, ``before`` :func:`_segment_texts` of it as it
    was. A segment the edit only moved, or deleted, is not stamped."""
    from .project import find_layer
    if stamps is None or not before:
        return []
    tl, _ = find_layer(raw.get('text_layers'), project.word_layer_id)
    after = _segment_texts(raw, project, ((tl or {}).get('text') or {}).get('body') or '')
    out = []
    for sid, (text, md) in after.items():
        if sid not in before or same_stored_value(before[sid][0], text):
            continue
        patch = stamps.value_edit_stamp(md, changes=True)
        if patch:
            out.append({'id': sid, 'metadata': metadata_ops(patch)})
    return out


def _refuse_values_off_their_words(op: Dict[str, Any], values) -> None:
    """Each value planned on the retyped sentence against the word it was
    staged on, in the op's own planned words and before anything is
    written: its number in range, and the word there the one it names (the
    same id, or both a word the retype makes). A value whose number and word
    disagree refuses the whole edit, so nothing is written (REV2-GUARD S2).
    Once the edit is written, the sentence is checked word by word against
    the same list (:func:`_planned_spans`), which pins each id there."""
    planned = op.get('planned_words') or []
    nfc = lambda t: unicodedata.normalize('NFC', t or '')  # noqa: E731
    for v in values:
        p = v[PLANNED]
        k = p.get('index') or 0
        if (not 1 <= k <= len(planned) or planned[k - 1]['word_id'] != p.get('word_id')
                or nfc(planned[k - 1]['surface']) != nfc(p.get('surface'))):
            raise ValueRefusal(f'a value planned on {qv(p.get("surface") or "")} of the retyped sentence '
                               f'"{op["new"][:40]}" does not name the word at its place in the retype, so nothing of '
                               'the retype was written', kind='conflict')


def _planned_spans(project, op: Dict[str, Any], raw, values, new_id, stamps: Stamps) -> Dict[str, list]:
    """The writes of the word values planned on the sentence ``op`` retyped
    (``values``), read against the document as the edit left it (``raw``):
    ``{delete, update, create}``. Refused when the sentence does not read as
    planned (see :func:`_write_text_edit`)."""
    from .project import parse_document
    planned = op.get('planned_words')
    doc = parse_document(raw, project)
    s = next((x for x in doc.sentences if x.id == op['sentence_id']), None)
    words = s.words if s is not None else []
    had = set(op.get('word_ids') or [])
    nfc = lambda t: unicodedata.normalize('NFC', t or '')  # noqa: E731
    if planned is None or len(words) != len(planned) or any(
            nfc(w.surface) != nfc(p['surface']) or (w.id != p['word_id'] if p['word_id'] else w.id in had)
            for w, p in zip(words, planned)):
        now = ' '.join(qv(w.surface) for w in words)
        raise ValueRefusal(f'the retyped sentence "{op["new"][:40]}" reads as the words {now or "(none)"}, not as '
                           'planned, so the values planned on its words were not written', kind='conflict')
    out: Dict[str, list] = {'delete': [], 'update': [], 'create': []}
    for v in values:
        w = words[v[PLANNED]['index'] - 1]
        f = project.field_by_layer(v['layer_id'])
        held = w.fields.get(f.name) if f is not None else None
        value = v.get('value') or ''
        if held is not None and value == '':
            out['delete'].append(held.id)
        elif held is not None:
            out['update'].append({'id': held.id, 'value': value, 'metadata': metadata_ops(stamps.restamp())})
        elif value != '':
            out['create'].append((v['layer_id'], w.id, value, stamps.stamp(), new_id()))
    return out


def _write_sentence_delete(client, project, op: Dict[str, Any]) -> None:
    """Delete a sentence's text as plaid-igt deletes text, through the text
    edit with the digest of the text read (``texts.edit``, as the Baseline
    saves): the ops :func:`shape.delete_text_ops` gives, the sentence and the
    whitespace around it gone with one separator kept. Core's rules take every
    token left with no letter (the sentence, its words, their morphemes) and
    everything on them. The sentence is found by its id in the text as it is
    now and must still read ``old``, so a deletion sent again after its answer
    was lost, or one whose sentence was edited meanwhile, deletes nothing."""
    from .project import find_layer
    from .shape import delete_text_ops
    raw = client.documents.get(op['document_id'], include_body=True)
    tl, layer = find_layer(raw.get('text_layers'), project.sentence_layer_id)
    text = (tl or {}).get('text') or {}
    body = text.get('body') or ''
    s = next((t for t in (layer or {}).get('tokens') or [] if t['id'] == op['sentence_id']), None)
    if s is None or body[s['begin']:s['end']].strip() != op['old']:
        raise ValueRefusal(f'the sentence "{op["old"][:40]}" is no longer there as it was; the document changed '
                           'since the plan was made', kind='conflict')
    ops, _ = delete_text_ops(body, s['begin'], s['end'])
    client.texts.edit(text['id'], ops, None, base=text.get('digest'), versioned=True)


# Forms written per request, as the app's Baseline save sends them.
FORM_CHUNK = 500


def _extent_morphemes(tl, project) -> Tuple[list, Dict[tuple, list]]:
    """The words of text layer ``tl`` and its morphemes by their extent
    (every igt morpheme has its word's extent)."""
    words, by = [], {}
    for layer in (tl or {}).get('token_layers') or []:
        if layer.get('id') == project.word_layer_id:
            words = layer.get('tokens') or []
        elif layer.get('id') == project.morpheme_layer_id:
            for m in layer.get('tokens') or []:
                by.setdefault((m['begin'], m['end']), []).append(m)
    return words, by


def _sole_forms(tl, project, body: str) -> Dict[str, tuple]:
    """The words with one morpheme whose stored form is the word's text in
    ``body``: word id to ``(morpheme id, form)``. Mirror of plaid-igt's
    ``domain/soleMorphemeForms.js`` ``soleForms``."""
    words, by = _extent_morphemes(tl, project)
    out = {}
    for w in words:
        ms = by.get((w['begin'], w['end'])) or []
        if len(ms) != 1 or 'form' not in (ms[0].get('metadata') or {}):
            continue
        text = body[w['begin']:w['end']]
        if ms[0]['metadata']['form'] == text:
            out[w['id']] = (ms[0]['id'], text)
    return out


def _followed_forms(project, before: Dict[str, tuple], tl, people_kept: bool = False,
                    stamps: Optional[Stamps] = None) -> List[Dict[str, Any]]:
    """The writes that respell, with its word, the form of a word's one
    morpheme that spelled the whole word, the word respelled by the edit
    (Luke, H17), stamped as the app's Baseline save stamps it, the approver's
    edit of the value (``Stamps.value_edit_stamp``). ``tl`` is
    the text layer as stored after the edit. A new spelling holding
    whitespace is not followed: a morpheme form never holds a space. Mirror
    of ``followedForms``.

    ``people_kept`` (a machine writer's edit, an unattended job's): a
    morpheme that is not a machine proposal (a person's, or one a person
    confirmed) keeps its form. A job's retype changes the text, never a
    person's analysis behind their back: "gam" stays the form of the
    person's morpheme under a word the job retyped "Gam" (REV-DAY-S-6)."""
    if not before:
        return []
    body = ((tl or {}).get('text') or {}).get('body') or ''
    words, by = _extent_morphemes(tl, project)
    writes = []
    for w in words:
        was = before.get(w['id'])
        if not was:
            continue
        text = body[w['begin']:w['end']]
        if text == was[1] or not text or any(ch.isspace() for ch in text):
            continue
        ms = by.get((w['begin'], w['end'])) or []
        if len(ms) != 1 or ms[0]['id'] != was[0] or (ms[0].get('metadata') or {}).get('form') != was[1]:
            continue
        if people_kept and not is_machine(ms[0].get('metadata') or {}):
            continue
        stamp = (stamps.value_edit_stamp(ms[0].get('metadata'), changes=True, value=text,
                                         probs_key=FORM_PROBS_KEY) if stamps is not None else None) or {}
        writes.append({'id': was[0], 'metadata': metadata_ops({'form': text, **stamp})})
    return writes


def _composed_as(body: str, stored: str):
    """``(stored, at)`` when ``stored`` is ``body`` as the server composes it,
    ``at(p)`` where position ``p`` of ``body`` is in it, else None (the text
    changed meanwhile). The server composes with the edges of its tokens as
    its rule leaves them (``compose_text`` with them as cuts), so a character
    a token edge falls inside stays decomposed. Those cuts are read off
    ``stored``: a body stored as sent moved nothing, whitespace never
    composes, so ``body`` and ``stored`` are compared word by word, and in a
    word stored otherwise than composed whole the fewest cuts that give its
    stored spelling are found."""
    from plaid_client import compose_text
    if body == stored:
        return stored, (lambda p: p)
    words, kept = re.split(r'(\s)', body), re.split(r'(\s)', stored)
    if len(words) != len(kept):
        return None
    cuts, at = set(), 0
    for word, as_stored in zip(words, kept):
        found = _cuts_in(word, as_stored)
        if found is None:
            return None
        cuts.update(at + c for c in found)
        at += len(word)
    text, at = compose_text(body, cuts)
    return (text, at) if text == stored else None


def _cuts_in(word: str, stored: str):
    """The fewest positions of ``word`` where cutting it composes it to
    ``stored``, the earliest of those that tie, or None. Composing goes piece
    by piece (``compose_pieces``), so only a cut inside a piece can change
    what it gives, and the pieces are matched against ``stored`` in turn: at
    each piece's end the places ``stored`` may have reached, each with the
    best cuts that reach it."""
    from plaid_client import compose_text
    from plaid_client.text_edits import compose_pieces
    if compose_text(word)[0] == stored:
        return ()
    nfc = lambda t: unicodedata.normalize('NFC', t)  # noqa: E731
    reached = {0: ()}
    for b, e in compose_pieces(word):
        nxt = {}
        for j, cut in reached.items():
            # the ways the piece's parts, composed one by one, spell what
            # follows j in stored: from (i, k) on, word[i:...] is matched at k
            inside = {(b, j): cut}
            for i in range(b, e):
                for k, done in [(k, c) for (p, k), c in inside.items() if p == i]:
                    for m in range(i + 1, e + 1):
                        part = nfc(word[i:m])
                        if not stored.startswith(part, k):
                            continue
                        key, got = (m, k + len(part)), done + ((m,) if m < e else ())
                        have = inside.get(key)
                        if have is None or (len(got), got) < (len(have), have):
                            inside[key] = got
            for (p, k), got in inside.items():
                have = nxt.get(k)
                if p == e and (have is None or (len(got), got) < (len(have), have)):
                    nxt[k] = got
        if not nxt:
            return None
        reached = nxt
    return reached.get(len(stored))


def _region_gaps(old: str, new: str, at: int, cfg=None) -> List[Dict[str, Any]]:
    """The gaps (``{start, end, value}``, code points of the body, as Python
    strings index) that make ``new`` of ``old``, which stands at ``at`` in the
    body, read word by word (``retyped.word_gaps``): a word the two share is
    left as it is, a word changed in its place is changed letter by letter,
    and a word removed or typed goes or comes whole.
    ``cfg`` is the word layer's ignored-tokens rule, whose characters stand
    between words."""
    from .retyped import word_gaps
    return word_gaps(old, new, at, cfg)


def summarize(ops: List[Dict[str, Any]]) -> str:
    """The plan in one phrase, for the card, the audit label and the applied
    message. A rule is named in its own words (`core.rules.phrase`), the
    first few of them, and everything else is counted by kind."""
    return summarize_plan(KIND, ops, expand=expand_ops)
