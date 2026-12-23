"""Applying an approved UD plan.

The mechanics are :mod:`plaid_agent.core.plan`: batching against the server's
cap, counting what was committed so a failure part-way can say how far it got,
and the provenance an approval writes. What is here is the ops themselves.

**Every kind is declared once**, in :data:`KIND` below: its required keys, the
noun the user reads, which pass of the executor applies it (or, for a scope,
what it resolves into at approval), what it writes to, what it deletes, whether
it reshapes the document, and how like ops fold into one stored op.
``SCOPES``, ``RESHAPES_DOCUMENT``, ``RESHAPES_TOKEN``,
``compact_spec``, the summary and the executor's dispatch are all read off it (see
:mod:`plaid_agent.core.opkind`).

**Two batches, not one.** A batch op cannot refer to an id produced by an
earlier op in the SAME batch, and a relation needs its endpoints' lemma spans
to exist first. So every lemma span a plan has to create goes in one batch,
and the relations go in the next.
"""

import re
from collections import Counter
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from ..core import guidelines as _guidelines
from ..core import keep as _keep
from ..core import opkind as ok
from ..core import rules, work
from ..core.bidi import qv
from ..core.opkind import OpKind
from plaid_client import metadata_ops

from .project import LEMMA_FROM_FORM, VIRTUAL_PREFIX, is_virtual

from ..core.plan import (run_plan, Minter, PlanError, Resolution, Stamps, TrackingBatcher,
                         apply_add_comment, apply_restore_document, confirm_note, ConfirmRows,
                         docs_of_op, document_names, document_phrase, executed, executing, summarize_plan)
from .project import feature_key, load_document, word_ref
from .review import all_words, confirm_targets, discard_targets, drop_arcs
from ..core.tools import ValueRefusal

# `.shape` and `.sentences` are imported where they are used rather than here:
# both reach the tools for their refusals, and the tools read this module's
# registry, so importing them at the top would close the circle.

# A kind's tag for what it does to the shape of a document. RESHAPES_DOCUMENT
# is every kind tagged SENTENCE_SHAPE: moving where sentences begin renumbers
# every sentence after them, and references are positional, so no other op in
# the plan can be trusted to still mean what it said.
SENTENCE_SHAPE = 'sentence_shape'
WORD_SHAPE = 'word_shape'      # a token's words are deleted and remade
# The documents this op names are rewritten from scratch, and no others. Not
# ok.EXCLUSIVE: a plan may write to one document and parse another, so what it
# refuses is per document rather than per plan.
DOCUMENT_SHAPE = 'document_shape'

# The passes of the executor past the first. Every relation a plan removes
# goes before any it draws (``UNHEAD``): the relation layers hold one head per
# word and no cycle, and a plan too big for one batch is written in several,
# each checked as it commits, so a boundary between two batches must never
# find a word with its new head and its old one, or a cycle the old and new
# heads make together. Heads need the ids the first batch mints; the parser
# runs outside the batches entirely.
UNHEAD = 'unhead'
IDS = 'ids'
PARSE = 'parse'

# Every pass `_execute` runs, which is the whole list a kind may be staged
# for. A kind declared outside them belongs to no pass: each pass would skip
# it, nothing would count it, and the operation label would say it was
# applied. The plan refuses before the first pass runs
# (`core.opkind.check_applicable`).
STAGES = (ok.BATCH, UNHEAD, IDS, PARSE)

# How long the parser may say nothing before the plan gives up on it. This
# measures SILENCE, not elapsed time: the parser reports progress as it goes,
# so a long document does not trip it and a parser that has died does.
PARSE_SILENCE_S = 10 * 60


# --- the executor's shared state -------------------------------------------------

class Context:
    """What one run of the executor carries between its passes."""

    def __init__(self, client, ops, stamps: Stamps, counts: Counter, notes: List[str], b: TrackingBatcher,
                 project=None):
        self.client = client
        # The project the plan writes in, which a guideline is created in.
        self.project = project
        self.ops = ops
        self.stamps = stamps
        self.stamp = stamps.stamp
        self.restamp = stamps.restamp
        self.counts = counts
        self.notes = notes
        self.b = b
        self.restores: List[Dict[str, Any]] = []
        # A contributor's approval of confirmations: values made their own
        # contribution, and another contributor's work left for a reviewer.
        self.confirm_accepted = 0
        self.confirm_left = 0
        self.confirm_rows = ConfirmRows()
        # A word's lemma span, by word id: the one it has or the id of the
        # one this plan creates.
        self.lemma_at: Dict[str, str] = {}
        # The lemmas a relation needed and the plan made from the word's form
        # (``_seed_lemmas``), which no card row counts, so the applied
        # message says them.
        self.seeded = 0
        # What this plan is ALREADY creating, by (layer, word). A relation
        # needs a lemma span to hang off, and if the same plan sets that
        # word's lemma there must not be two: the second create wins the read
        # and the value the user approved becomes invisible to every tool.
        # Keyed in the first pass and consulted in the second.
        self.creating: Dict[tuple, str] = {}
        # The UD word made for each stand-in the plan writes to, by its id
        # (``_word``).
        self.materialized: Dict[str, str] = {}
        # How many of the plan's ops certainly remove each id, for
        # `removed_by_others`.
        self._removals: Counter = Counter()
        for op in ops:
            self._removals.update(ok.removed_ids(KIND, [op], only_certain=True))
        # The discarded lemmas deleted whole (``_lemma_drops``). Their arcs go
        # with them, so the deletes of those arcs by id are left out.
        self.dropped = _lemma_drops(ops)
        for op in ops:
            if id(op) in self.dropped:
                self._removals.update(op['drop_arcs'])

    def removed_by_others(self, op, entity_id) -> bool:
        """Whether another op of the plan certainly removes ``entity_id``: a
        reshape's delete of its words takes the relations on them, and a
        delete of one of those by id is then a 404 that fails the batch."""
        mine = entity_id in ok.removed_ids(KIND, [op], only_certain=True)
        return self._removals[entity_id] > mine


def _lemma_drops(ops) -> set:
    """The discards of a lemma (``drop_arcs``, review.py) that delete its
    span, by ``id(op)``: every arc on it is one this plan deletes, and no
    other change of the plan names the word, the span or those arcs (a head
    drawn on the word hangs off the span). Any other keeps the span in
    place, valueless and the machine's."""
    unheaded = ok.removed_ids(KIND, [o for o in ops if o.get('kind') == 'del_relation'], only_certain=True)
    named: set = set()
    for o in ops:
        if o.get('kind') == 'del_relation' or o.get('discard'):
            continue
        named |= ok.written_to(KIND, o) | ok.removed_ids(KIND, [o])
        named |= {o.get(k) for k in ('lemma_span_id', 'head_lemma_span_id', 'relation_id')}
    return {id(o) for o in ops
            if o.get('discard') and o.get('drop_arcs') is not None and set(o['drop_arcs']) <= unheaded
            and not ({o.get('span_id'), o.get('token_id'), *o['drop_arcs']} & named)}


# --- what each kind does -----------------------------------------------------------

def _word(ctx: Context, op, word_id: str, at_key: str = 'virtual_at') -> str:
    """The word a write names: a stored one as it is, and the UD word a
    stand-in (``virtual:<token id>``) stands for made first, in the write's own
    batch, as the editor makes it (ConlluDocument ``_makeWords``): over its
    token, first among its words, with its lemma copied from its form, which
    a lemma or a relation the plan writes on it then uses. Made once, however
    many writes name it. ``op[at_key]`` is where, noted as the op was staged
    (tools ``place_virtual``)."""
    if not is_virtual(word_id):
        return word_id
    if word_id in ctx.materialized:
        return ctx.materialized[word_id]
    at = op.get(at_key)
    if not at:
        raise ValueError(f'{op.get("label") or op.get("kind")}: names a word with no UD word yet '
                         'without the token it is made on')
    made = ctx.materialized[word_id] = ctx.b.new_id()
    ctx.b.add(lambda batch: batch.tokens.create(at['layer_id'], at['text_id'], at['begin'], at['end'],
                                                precedence=0, id=made))
    lemma = ctx.lemma_at[made] = ctx.creating[(at['lemma_layer_id'], made)] = ctx.b.new_id()
    ctx.b.add(lambda batch: batch.spans.create(at['lemma_layer_id'], [made], at['form'], dict(LEMMA_FROM_FORM),
                                               id=lemma))
    return made


def _virtual_anchors(op) -> List[tuple]:
    """Where a stand-in's word is made (``virtual_at``, ``head_virtual_at``),
    read again from its token when the plan is applied
    (``core.fingerprint.offset_anchors``), so an edit before its sentence does
    not leave it where the token was."""
    out = []
    for at, key in (('virtual_at', 'token_id'), ('virtual_at', 'word_id'), ('head_virtual_at', 'head_id')):
        if isinstance(op.get(at), dict) and is_virtual(op.get(key)):
            out.append((at, op[key][len(VIRTUAL_PREFIX):]))
    return out


def _apply_set_span(ctx: Context, op) -> int:
    span_id, value = op.get('span_id'), op.get('value') or ''
    if not span_id and is_virtual(op.get('token_id')):
        if value == '':
            return 0  # a stand-in holds nothing to clear
        token = _word(ctx, op, op['token_id'])
        lemma = ctx.lemma_at[token]
        if ctx.creating.get((op['layer_id'], token)) == lemma:
            # The lemma the word was just made with takes the value. Any
            # other layer gets a span of its own per write: a word holds one
            # FEATS span per feature.
            ctx.b.update('spans', lemma, value=value, metadata=metadata_ops(ctx.restamp()))
        else:
            ctx.b.add(lambda batch, o=op, v=value, i=ctx.b.new_id(): batch.spans.create(
                o['layer_id'], [token], v, ctx.stamp(), id=i))
        return 1
    if span_id and value == '' and op.get('field') == 'lemma':
        # Clearing a UPOS or XPOS cell deletes its span. Lemma is the
        # exception, and it is not a cosmetic one: dependency relations hang
        # off lemma spans, so deleting one cascades every arc on that word,
        # including arcs a person drew and vouched for. A cleared lemma keeps
        # its null-valued span, exactly as the editor leaves it (ConlluDocument's
        # `updateAnnotation`) and as an unlemmatized import writes it. A
        # discard keeps the machine's stamp on it (H3-10-1): restamped, it was
        # a verified empty value that Parse refused to replace. A discard
        # whose every arc goes too deletes the span, as the grid's Discard
        # predictions does (REV-U4-1): kept, the grid still counted it for
        # review by its stamp, and Accept verified it empty.
        if id(op) in ctx.dropped:
            ctx.b.add(lambda batch, sid=span_id: batch.spans.delete(sid))
        else:
            ctx.b.update('spans', span_id, value=None,
                         metadata=None if op.get('discard') else metadata_ops(ctx.restamp()))
    elif span_id and value == '':
        ctx.b.add(lambda batch, sid=span_id: batch.spans.delete(sid))
    elif span_id:
        ctx.b.update('spans', span_id, value=value, metadata=metadata_ops(ctx.restamp()))
    elif value != '':
        made = ctx.creating[(op['layer_id'], op['token_id'])] = ctx.b.new_id()
        ctx.b.add(lambda batch, o=op, v=value, i=made: batch.spans.create(
            o['layer_id'], [o['token_id']], v, ctx.stamp(), id=i))
    else:
        return 0  # nothing to clear
    return 1


def _apply_set_deprel(ctx: Context, op) -> int:
    ctx.b.update('relations', op['relation_id'], value=op['deprel'], metadata=metadata_ops(ctx.restamp()))
    return 1


def _apply_confirm(ctx: Context, op) -> int:
    # What the piece gets is the approver's to say (`Stamps.confirm`): a
    # contributor's approval makes a machine value their own contribution and
    # leaves a contributor's work (`contributed`, read as the plan was made)
    # for a reviewer.
    frag = ctx.stamps.confirm(bool(op.get('contributed')))
    ctx.confirm_rows.add(op, 0 if frag is None else 1)
    if frag is None:
        ctx.confirm_left += 1
        return 0
    if ctx.stamps.reviewed:
        ctx.confirm_accepted += 1
    if op.get('span_id'):
        ctx.b.update('spans', op['span_id'], metadata=metadata_ops(frag))
    else:
        ctx.b.update('relations', op['relation_id'], metadata=metadata_ops(frag))
    return 1


def contributed_work(state) -> Dict[str, Any]:
    """The key a confirm op carries for a contributor's work, which a
    contributor's approval leaves for a reviewer. Nothing for machine output."""
    return {'contributed': True} if state == 'contributed' else {}


def _apply_set_words(ctx: Context, op) -> int:
    from .shape import apply_set_words, finish_set_words
    # The words, then their Form and Lemma spans naming them: one change, in
    # one batch.
    words = apply_set_words(op, ctx.b, ctx.stamp)
    finish_set_words(op, words, ctx.b, ctx.stamp)
    return 1


def _apply_split_token(ctx: Context, op) -> int:
    from .shape import apply_split_token
    apply_split_token(op, ctx.b, ctx.stamp, ctx.stamps)
    return 1


def _apply_split_sentence(ctx: Context, op) -> int:
    from .sentences import apply_split_sentence
    apply_split_sentence(op, ctx.b, ctx.stamp, ctx.stamps)
    return 1


def _apply_merge_sentences(ctx: Context, op) -> int:
    from .sentences import apply_merge_sentences
    apply_merge_sentences(op, ctx.b, ctx.stamp, ctx.stamps)
    return 1


def _suppressors(ctx: Context, op) -> None:
    """The enhanced layer's suppressors this write strands, deleted in the
    same batch as the relation they stand over.

    A suppressor is a valueless row of the enhanced layer over the same pair
    as a basic relation, saying the enhanced graph leaves that one out. It
    belongs to the relation under it: left behind, it suppresses nothing, and
    it quietly suppresses the next relation drawn over the same pair, which a
    person then sees born faded with nothing on screen saying why. The editor
    clears them at the same two moments (plaid-ud ``ConlluDocument``,
    ``createRelation`` and ``deleteRelation``, through ``suppressorIdsOver``),
    and nothing clears them later: an open no longer does.
    """
    if op.get('relation_id') and ctx.removed_by_others(op, op['relation_id']):
        return  # its relation goes with another op's delete, and they with it
    for sid in op.get('suppressor_ids') or ():
        ctx.b.add(lambda batch, i=sid: batch.relations.delete(i))


def _apply_del_relation(ctx: Context, op) -> int:
    if not ctx.removed_by_others(op, op['relation_id']):
        ctx.b.add(lambda batch, i=op['relation_id']: batch.relations.delete(i))
    _suppressors(ctx, op)
    return 1


def _seed_lemmas(ctx: Context, op, word_id: str, head_id: str) -> None:
    """The lemma spans a relation is going to need, now that ``creating``
    says which ones the plan already makes (every set_span has applied, in
    the pass before). A word with no lemma at all gets one valued with its
    FORM. The app does the same when a person draws an arc onto an
    unannotated word, except that it uses the token's surface text, which is
    wrong for a part of a multi-word token ("al" for both halves of a + el).
    The form is right in every case the surface is, and right in the case it
    is not."""
    for wid, form, existing in ((word_id, op.get('word_form') or '', op.get('lemma_span_id')),
                                (head_id, op.get('head_form') or '', op.get('head_lemma_span_id'))):
        if wid in ctx.lemma_at:
            continue
        if existing:
            ctx.lemma_at[wid] = existing
            continue
        planned = ctx.creating.get((op['lemma_layer_id'], wid))
        if planned is not None:
            # The user approved a lemma for this word in this very plan. Hang
            # the relation off THAT span rather than making a second one
            # seeded from the form.
            ctx.lemma_at[wid] = planned
            continue
        made = ctx.lemma_at[wid] = ctx.b.new_id()
        ctx.seeded += 1
        ctx.b.add(lambda batch, o=op, w=wid, f=form, i=made: batch.spans.create(
            o['lemma_layer_id'], [w], f, dict(LEMMA_FROM_FORM), id=i))


def _unhead_set_head(ctx: Context, op) -> None:
    """A new head's old relation and the suppressors over it, deleted in the
    pass before any relation is drawn (see ``UNHEAD``). An old relation
    another op of the plan takes away (a reshape of its head's token) is not
    deleted again."""
    if op.get('relabel'):
        return  # the relation stays and takes the new label
    if op.get('relation_id') and not ctx.removed_by_others(op, op['relation_id']):
        ctx.b.add(lambda batch, i=op['relation_id']: batch.relations.delete(i))
    _suppressors(ctx, op)


def _apply_set_head(ctx: Context, op) -> int:
    if op.get('relabel') and op.get('relation_id') and not ctx.removed_by_others(op, op['relation_id']):
        # The same head with a new label is the relation's own value, as the
        # editor's `updateRelation` writes it, so History reads a relabel and
        # not a removal and a creation.
        ctx.b.update('relations', op['relation_id'], value=op['deprel'], metadata=metadata_ops(ctx.restamp()))
        return 1
    # A stand-in at either end is made first, with its lemma (``_word``).
    word_id = _word(ctx, op, op['word_id'])
    head_id = _word(ctx, op, op['head_id'], 'head_virtual_at')
    _seed_lemmas(ctx, op, word_id, head_id)
    # One head per word: the old relation went in the pass before
    # (``_unhead_set_head``), so no batch boundary finds the word twice
    # headed. Its ends are the words' lemma spans, one this plan creates
    # named by its id.
    ctx.b.add(lambda batch, o=op: batch.relations.create(
        o['relation_layer_id'], ctx.lemma_at[head_id], ctx.lemma_at[word_id], o['deprel'],
        ctx.stamp(), id=ctx.b.new_id()))
    # The enhanced graph's relabel of the old relation goes to the new head
    # with it (``moved_ids``, staged by ``_stage_head``), its extras restamped
    # as the re-pointed relation is.
    for rid in op.get('moved_ids') or ():
        if not ctx.removed_by_others(op, rid):
            ctx.b.add(lambda batch, i=rid: batch.relations.set_source(i, ctx.lemma_at[head_id]))
    for rid in op.get('moved_extra_ids') or ():
        if not ctx.removed_by_others(op, rid):
            ctx.b.update('relations', rid, metadata=metadata_ops(ctx.restamp()))
    return 1


def _apply_run_parse(ctx: Context, op) -> int:
    n = 0
    for did in op['document_ids']:
        # A document parsed before this one stands, so a later failure leaves
        # the row written in part.
        _parse(ctx.client, op, did, ctx.notes, ctx.b, len(ctx.ops), parsed_before=n > 0)
        n += 1
    return n


# --- what each kind counts as -------------------------------------------------------

_FIELD_VALUE = ('field value', 'field values')
_CLEARED = ('cleared value', 'cleared values')
_DEPENDENCY = ('dependency', 'dependencies')
_RELABELED = ('relabeled dependency', 'relabeled dependencies')
_REMOVED_DEP = ('removed dependency', 'removed dependencies')


def _set_span_summary(op, n):
    return [(_FIELD_VALUE if op.get('value') else _CLEARED, n)]


def _replace_scope_summary(op, n):
    return [(_RELABELED if op.get('field') == 'deprel' else _FIELD_VALUE, n)]


def _discard_scope_summary(op, n):
    per = op.get('per_field') or {}
    heads = int(per.get('deprel') or 0)
    out = []
    if heads:
        out.append((_REMOVED_DEP, heads))
    if n - heads:
        out.append((_CLEARED, n - heads))
    return out


def _split_sentence_summary(op, n):
    out = [(('sentence split', 'sentence splits'), 1)]
    # The relations it orphans go with it, and the user should see how many
    # rather than discover it afterwards.
    gone = len(op.get('relation_ids') or [])
    if gone:
        out.append((_REMOVED_DEP, gone))
    # And what the same cut takes on the document's other layers, by count
    # only (REV-N5-APPS R9).
    others = len(op.get('other_relation_ids') or [])
    if others:
        out.append((('removed annotation', 'removed annotations'), others))
    return out


def _merge_sentences_summary(op, n):
    out = [(('sentence merge', 'sentence merges'), n)]
    # The joined sentence's fields go with it (R54), counted by name as the
    # label names them.
    gone = len(dict.fromkeys(op.get('deleted_fields') or []))
    if gone:
        out.append((('removed sentence field', 'removed sentence fields'), gone))
    return out


def _run_parse_summary(op, n):
    return [(('parsed document', 'parsed documents'), len(op.get('document_ids') or []))]


# --- how a group of like ops reads on the card ---------------------------------------
#
# One line for a whole fold, declared with the kind it folds, so a kind that
# folds without a line to show is refused when this module is imported rather
# than when a plan first grows large enough to fold.

def _refs_phrase(members, limit: int = 8) -> str:
    refs = [m.get('ref') for m in members if m.get('ref')]
    shown = ', '.join(refs[:limit])
    return shown + (f', … {len(refs) - limit} more' if len(refs) > limit else '')


def _set_span_label(first, members) -> str:
    if first.get('feature') is not None:
        what = first['value'] if first.get('value') else f'remove {first["feature"]}'
    else:
        what = f'{first["field"]} = "{first["value"]}"' if first.get('value') else f'clear {first["field"]}'
    return f'{what} on {len(members)} words ({_refs_phrase(members)})'


def _set_head_label(first, members) -> str:
    return f'{first["deprel"]} on {len(members)} words ({_refs_phrase(members)})'


def _del_relation_label(first, members) -> str:
    return f'remove the head of {len(members)} words ({_refs_phrase(members)})'


def _confirm_label(first, members) -> str:
    return f'confirm {len(members)} values ({_refs_phrase(members)})'


# --- what a kind writes to, whatever kind it is --------------------------------------
# A change the model made BY NAME beats one a scope finds at approval, so the
# resolver has to ask whether the two touch the same thing. That question
# crosses kinds (a scope's set_deprel against a set_head the model staged), so
# it cannot be `OpKind.target`, which is about superseding within one kind's
# own vocabulary. Each kind that writes to a stored span or relation names it
# the same way here, and `entity_of` is the only reader.

def _span_entity(op):
    """A word holds one span per field, except features, where it holds one
    per pair: there the pair's name says which span (``feature``)."""
    return ('span', op.get('layer_id'), op.get('token_id'), op.get('feature'))


def _relation_entity(op):
    return ('relation', op['relation_id']) if op.get('relation_id') else None


# --- what each scope stands for --------------------------------------------------
#
# A scope is stored as the predicate the model gave and resolved to per-span
# ops at approval, reading the document NOW. Each kind declares its own
# resolver beside everything else it declares, and `resolve_scopes` runs them
# without naming one.

# Each change a scope resolves to carries what it found (``rules.AS_FOUND``)
# for the digest the plan was staged with (core/rules.py): its labels name the
# word's place, which an edit elsewhere may move, and a confirmation has no
# target of its own to name what it writes to.

def _head_found(w) -> str:
    return f'deprel {qv(w.deprel or "")} head {w.head}'


def _resolve_confirm_scope(res: Resolution, op):
    did = op['document_id']
    doc = res.document(did)
    fields = list(op.get('fields') or [])
    targets, _left = confirm_targets(all_words(doc), fields, res.project)
    for sentence, w, f, span_id, relation_id, state in targets:
        ref = word_ref(sentence, w)
        found = (_head_found(w) if f == 'deprel'
                 else f'{f} {qv(next((sp.value for sp in w.spans(f) if sp.id == span_id), ""))}')
        yield {'kind': 'confirm', 'span_id': span_id, 'relation_id': relation_id,
               'token_id': w.id, 'document_id': did, 'ref': ref, **contributed_work(state),
               'label': f'confirm the head of {ref}' if f == 'deprel' else f'confirm {f} on {ref}',
               rules.AS_FOUND: f'{span_id or relation_id} {found} {state}'}


def _resolve_discard_scope(res: Resolution, op):
    did = op['document_id']
    doc = res.document(did)
    fields = list(op.get('fields') or [])
    targets, _spared = discard_targets(all_words(doc), fields)
    for sentence, w, f, span, relation_id in targets:
        ref = word_ref(sentence, w)
        if f == 'deprel':
            yield {'kind': 'del_relation', 'word_id': w.id, 'relation_id': relation_id,
                   'document_id': did, 'ref': ref,
                   'suppressor_ids': [w.suppressor_id] if w.suppressor_id else [],
                   'label': f'discard the unconfirmed head of {ref}', rules.AS_FOUND: _head_found(w)}
        else:
            yield {'kind': 'set_span', 'layer_id': span.layer_id, 'token_id': w.id,
                   'span_id': span.id, 'value': '', 'field': f, 'document_id': did, 'discard': True,
                   **drop_arcs(sentence, w, f, targets),
                   'feature': feature_key(f, span.value),
                   'ref': ref, 'label': f'discard the unconfirmed {f} on {ref}',
                   rules.AS_FOUND: f'{f} {qv(span.value)}'}


def _resolve_replace_scope(res: Resolution, op):
    from .bulk import resolve_replace
    return resolve_replace(res.client, res.project, op)


# --- whether a scope would change one value -------------------------------------
#
# ``takes(op, doc_id, sentence, word, field, span)``: whether the scope, were
# it resolved now, would change the value of ``field`` on ``word`` (``span``
# for a span, one feature pair for features; a head has none). A named value
# set to what it holds then stands against the scope as a keep (core.keep).

def _discard_takes(op, doc_id, sentence, w, field, span) -> bool:
    if op.get('document_id') != doc_id or field not in (op.get('fields') or ()):
        return False
    targets, _spared = discard_targets([(sentence, w)], [field])
    if field == 'deprel':
        return any(t[2] == 'deprel' for t in targets)
    return span is not None and any(t[3] is not None and t[3].id == span.id for t in targets)


def _replace_takes(op, doc_id, sentence, w, field, span) -> bool:
    from .bulk import spec_of
    if op.get('field') != field or op.get('document_id') not in (None, doc_id):
        return False
    cur = (w.deprel if field == 'deprel' else (span.value if span is not None else '')) or ''
    _spec, rep = spec_of(op)
    return bool(cur) and rep(cur) != cur


# --- the registry -------------------------------------------------------------------

# The workspace a kind's ``replaces`` reads, named for the annotations only:
# it imports this module.
if TYPE_CHECKING:
    from .tools import Workspace


# --- whose work a change replaces -----------------------------------------------
#
# What each kind rewrites or removes, for the card's "replace accepted work"
# line (core/work.py). A value's provenance sits on its span and a dependency's
# on its relation, which a parsed word holds as ``relation_metadata``.

def _words_by_id(ws: 'Workspace', ids) -> List[Any]:
    wanted = set(ids or [])
    return [w for doc in ws._docs.values() for s in doc.sentences for w in s.words if w.id in wanted]


def _words_work(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    """A token's words, when it is cut again: their values, and every arc
    hanging off them (``relation_ids``), the ones they head as well as their
    own heads, since the delete of their lemma spans takes both."""
    return [x for w in _words_by_id(ws, op.get('existing_word_ids'))
            for x in [sp.id for _f, sp in w.all_spans()] + [w.relation_id]] + list(op.get('relation_ids') or [])


def _replaces_set_span(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('span_id')]


def _replaces_set_head(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('relation_id')]


def _replaces_del_relation(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('relation_id')]


def _replaces_set_deprel(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return [op.get('relation_id')]


# The relations a cut leaves spanning two sentences go with it.
def _replaces_split_sentence(ws: 'Workspace', op: Dict[str, Any]) -> List[str]:
    return list(op.get('relation_ids') or [])


KIND = ok.registry([
    # The project's annotation manual. Shared with the other app: a
    # guideline has the same shape whatever the project annotates.
    *_guidelines.kinds(OpKind),
    OpKind('set_span', _FIELD_VALUE, replaces=_replaces_set_span,
           required=('layer_id', 'token_id'), apply=_apply_set_span,
           target=_span_entity, token_keys=('token_id',),
           extra={'entity': _span_entity, 'anchors': _virtual_anchors},
           deletes=lambda op: ([op['span_id']] if op.get('span_id') and (op.get('value') or '') == '' else []),
           compact_each=('token_id', 'span_id', 'ref', 'virtual_at', 'drop_arcs'), compact_label=_set_span_label,
           summary=_set_span_summary),
    OpKind('set_head', _DEPENDENCY, replaces=_replaces_set_head, stage=IDS, apply=_apply_set_head,
           required=('word_id', 'head_id', 'lemma_layer_id', 'relation_layer_id', 'deprel'),
           target=lambda op: ('head', op.get('word_id')),
           token_keys=('word_id', 'head_id'),
           extra={'entity': _relation_entity, UNHEAD: _unhead_set_head, 'anchors': _virtual_anchors},
           deletes=lambda op: ([] if op.get('relabel') else [op.get('relation_id')])
           + list(op.get('suppressor_ids') or []),
           summary=lambda op, n: [(_RELABELED if op.get('relabel') else _DEPENDENCY, n)],
           compact_each=('word_id', 'head_id', 'word_form', 'head_form', 'lemma_span_id',
                         'head_lemma_span_id', 'relation_id', 'suppressor_ids', 'ref', 'virtual_at',
                         'head_virtual_at'),
           compact_label=_set_head_label),
    OpKind('del_relation', _REMOVED_DEP, replaces=_replaces_del_relation,
           stage=UNHEAD, apply=_apply_del_relation,
           required=('relation_id',), target=lambda op: ('head', op.get('word_id')),
           token_keys=('word_id',), extra={'entity': _relation_entity},
           deletes=lambda op: [op['relation_id']] + list(op.get('suppressor_ids') or []),
           compact_each=('word_id', 'relation_id', 'suppressor_ids', 'ref'),
           compact_label=_del_relation_label, stamped=False),
    # A confirmation writes to the span or the relation it names, so one whose
    # subject another change in the same plan throws away is refused as the
    # plan is built rather than dropped from a card the user approved.
    # `token_id` is the word the value sits on, which a confirmation does not
    # need to apply itself: it is there so a plan that deletes the word can be
    # seen to delete the value, which is named nowhere else.
    OpKind('confirm', ('confirmation', 'confirmations'), replaces=None, apply=_apply_confirm,
           token_keys=('span_id', 'relation_id', 'token_id'),
           compact_each=('span_id', 'relation_id', 'token_id', 'ref', 'contributed'),
           compact_label=_confirm_label, stamped=False),
    OpKind('run_parse', ('parsed document', 'parsed documents'), replaces=None,
           stage=PARSE, apply=_apply_run_parse,
           required=('document_ids', 'service_id', 'project_id', 'language'),
           shape=DOCUMENT_SHAPE, summary=_run_parse_summary),
    OpKind('set_words', ('reshaped token', 'reshaped tokens'), replaces=_words_work,
           apply=_apply_set_words, shape=WORD_SHAPE,
           required=('token_id', 'text_id', 'forms', 'word_layer_id', 'form_layer_id', 'lemma_layer_id'),
           deletes_tokens=lambda op: list(op.get('existing_word_ids') or []),
           deletes=lambda op: list(op.get('relation_ids') or []),
           # The new words cover their token, wherever an edit before it has
           # moved it since (core.fingerprint).
           extra={'anchors': lambda op: [(None, op.get('token_id'))]}),
    # One token made several. Nothing is deleted: the words move to their
    # parts with what is on them, so it names the words only for the guard
    # against a second reshape of the same token. A second split of the same
    # token restates every cut, so it replaces the first (UD.md, 2026-10-16).
    # A split moves the words with everything on them, and replaces nothing.
    OpKind('split_token', ('split token', 'split tokens'), replaces=None,
           apply=_apply_split_token, shape=WORD_SHAPE,
           # A token with no UD word yet has no `word_ids` to move.
           required=('token_id', 'text_id', 'pieces', 'word_layer_id'),
           target=lambda op: ('split_token', op.get('token_id')),
           extra={'anchors': lambda op: [(None, op.get('token_id'))]}),
    OpKind('split_sentence', ('sentence split', 'sentence splits'), replaces=_replaces_split_sentence,
           apply=_apply_split_sentence,
           required=('document_id', 'sentence_id', 'char_pos'), shape=SENTENCE_SHAPE,
           deletes=lambda op: (list(op.get('relation_ids') or [])
                               + list(op.get('suppressor_ids') or [])),
           summary=_split_sentence_summary,
           # The cut moves with its sentence (core.fingerprint, `token_at`).
           extra={'anchors': lambda op: [('char_pos', op.get('sentence_id')),
                                         ('token_at', op.get('sentence_id'))]}),
    # A join only widens a sentence, so it takes no relation. It deletes the
    # joined sentence's fields, which its label names and its summary counts.
    OpKind('merge_sentences', ('sentence merge', 'sentence merges'), replaces=None,
           apply=_apply_merge_sentences,
           required=('document_id', 'sentence_id', 'previous_id'), shape=SENTENCE_SHAPE,
           summary=_merge_sentences_summary),
    # A second restore of the SAME document replaces the first, the way every
    # other corrected instruction does: the plan still holds one restore, and
    # a model that named the wrong as_of can say so without the user having to
    # discard the plan. IGT declares the same.
    OpKind('restore_document', ('restored document', 'restored documents'), replaces=None,
           apply=apply_restore_document,
           required=('document_id', 'as_of'), shape=ok.EXCLUSIVE,
           target=lambda op: ('restore', op.get('document_id')), stamped=False),
    # A scope names a document and fields, or a field and a pattern, and is
    # resolved to spans at approval, so the executor never sees one.
    # Resolved when approved, from the documents as they are then, and a
    # restore puts back what was there: none of them names what it replaces
    # now. A parse is a service run with its own overwrite rule.
    OpKind('confirm_scope', ('confirmation', 'confirmations'), replaces=None, stage=ok.RESOLVED, shape=ok.SCOPE,
           required=('document_id', 'fields'), resolve=_resolve_confirm_scope,
           target=lambda op: ('scope', 'confirm_scope', op.get('document_id')), stamped=False),
    # `clears` says a scope throws values away without being able to name
    # which until it is resolved, so two scopes over one document cannot share
    # a plan when either of them does.
    OpKind('discard_scope', ('discarded prediction', 'discarded predictions'), replaces=None, stage=ok.RESOLVED,
           shape=ok.SCOPE, required=('document_id', 'fields'), summary=_discard_scope_summary,
           resolve=_resolve_discard_scope,
           target=lambda op: ('scope', 'discard_scope', op.get('document_id')),
           extra={'clears': lambda op: True, 'takes': _discard_takes}, stamped=False),
    OpKind('replace_scope', _FIELD_VALUE, replaces=None, stage=ok.RESOLVED, shape=ok.SCOPE,
           required=('field', 'pattern'), summary=_replace_scope_summary,
           resolve=_resolve_replace_scope,
           target=lambda op: ('replace', op.get('field'), op.get('pattern'),
                              op.get('replacement'), op.get('document_id')),
           extra={'clears': lambda op: not (op.get('replacement') or ''), 'takes': _replace_takes}),
    OpKind('set_deprel', _RELABELED, replaces=_replaces_set_deprel,
           required=('relation_id', 'deprel'), apply=_apply_set_deprel,
           extra={'entity': _relation_entity}),
    OpKind('add_comment', ('comment', 'comments'), replaces=None, required=('entity_type', 'entity_id', 'body'),
           apply=apply_add_comment, token_keys=('entity_id',), stamped=False),
    # A value kept out of a discard or a replacement (core.keep): a span
    # by its span entity, a head by ('head', word) with its relation as the
    # entity a scope's change names.
    _keep.kind(OpKind, extra={'entity': _keep.entity}),
])

# Every table below is the registry read a different way.
# A scope is a kind that says how to resolve itself, so a new one joins every
# guard built on this by declaring a resolver.
SCOPES = ok.scopes(KIND)
RESHAPES_DOCUMENT = ok.shaped(KIND, SENTENCE_SHAPE)
RESHAPES_TOKEN = ok.shaped(KIND, WORD_SHAPE)
# Kinds that rewrite the documents they name from scratch, and kinds that own
# their whole plan. A restore is the second; a parse is only the first.
REWRITES_DOCUMENT = ok.shaped(KIND, DOCUMENT_SHAPE)
EXCLUSIVE_KINDS = ok.shaped(KIND, ok.EXCLUSIVE)


def entity_of(op: Dict[str, Any]):
    """The stored span or relation an op writes to, named the same way
    whichever kind writes it, or None where it names none."""
    spec = KIND.get(op.get('kind'))
    fn = spec.extra.get('entity') if spec is not None else None
    return fn(op) if fn else None


def scope_taking(ops: List[Dict[str, Any]], doc_id: str, sentence, word, field: str, span=None):
    """The scope among ``ops`` that would change this value were the plan
    approved now (each scope kind's ``takes``), or None."""
    for op in ops:
        spec = KIND.get(op.get('kind'))
        takes = spec.extra.get('takes') if spec is not None else None
        if takes is not None and takes(op, doc_id, sentence, word, field, span):
            return op
    return None


def scope_clears(op: Dict[str, Any]) -> bool:
    """Whether a scope throws values away. It cannot say which until it is
    resolved, so two scopes over one document are refused when either does."""
    spec = KIND.get(op.get('kind'))
    fn = spec.extra.get('clears') if spec is not None else None
    return bool(fn and fn(op))


def validate_ops(ops: List[Dict[str, Any]]) -> None:
    """Reject a malformed plan BEFORE anything is written."""
    for i, op in enumerate(ops):
        spec = ok.kind_of(KIND, op, index=i)
        kind = spec.name
        for key in spec.required:
            if not op.get(key):
                raise ValueError(f'op {i} ({kind}): missing {key}')
        if kind == 'confirm' and not (op.get('span_id') or op.get('relation_id')):
            raise ValueError(f'op {i} (confirm): needs a span_id or a relation_id')
        # A restore rewrites every layer of the document, so anything else in
        # the plan would address what it is about to replace. Read off the
        # registry's tag, so a second kind that owns its plan is refused by
        # declaring itself rather than by being named here.
        if spec.shape == ok.EXCLUSIVE and len(ops) > 1:
            raise ValueRefusal(f'op {i + 1} ({kind}): a {spec.noun[0]} must be the only op in its plan',
                               kind='conflict')
    # A parse rewrites a document from scratch, so anything else this plan
    # writes into the same document would be thrown away by it. The tools
    # refuse the combination as it is built. This is the backstop, because a
    # plan that silently lost half its changes is the worst outcome here.
    # Reshaping a token deletes and remakes its words, so an op that names one
    # of those words would be writing to something that will not exist.
    reshaped = ok.removed_tokens(KIND, ops)
    # A scope reaches every word of its document, so it clashes with any
    # reshape there that deletes words, without naming a word for the check
    # below to catch. A split deletes none (each word keeps its id and values).
    reshaped_docs = {op.get('document_id') for op in ops
                     if op.get('kind') in RESHAPES_TOKEN and op.get('kind') != 'split_token'}
    for op in ops:
        if op.get('kind') in SCOPES and docs_of_op(op) & reshaped_docs:
            raise ValueRefusal('this plan both reshapes a token and changes every matching word of its '
                               'document, and the reshape deletes some of them', kind='conflict')
    if reshaped:
        # What each kind writes to is the registry's own declaration, so a new
        # kind that names a word joins this check by declaring its keys.
        for op in ops:
            if op.get('kind') in RESHAPES_TOKEN:
                continue
            if ok.written_to(KIND, op) & reshaped:
                raise ValueRefusal('this plan both reshapes a token and annotates one of its words, '
                                   'and the reshape deletes that word', kind='conflict')
    # Two reshapes of the same token delete its words twice and then create
    # both sets, so the token ends up holding the union or the batch fails
    # outright. Either way it is not what was approved.
    seen_reshapes = set()
    for op in ops:
        if op.get('kind') not in RESHAPES_TOKEN:
            continue
        words = frozenset(op.get('existing_word_ids') or [])
        if words & seen_reshapes:
            raise ValueRefusal('this plan reshapes the same token twice; keep the one you want '
                               '(discard_plan and stage the rest again)', kind='conflict')
        seen_reshapes |= words
    # A sentence boundary moving renumbers every sentence after it, and every
    # reference in this plan is positional: s7.w2 means a different word once
    # s3 has been cut. Rather than resolve that with a rule nobody will
    # remember, a plan that moves a boundary does that and nothing else to the
    # document. The tools refuse the combination as it is built. This is the
    # backstop.
    # Per DOCUMENT: a boundary moving in one renumbers nothing in another, so a
    # plan may move one boundary and still edit a different document.
    moved: Dict[Any, int] = {}
    for op in ops:
        if op.get('kind') in RESHAPES_DOCUMENT:
            moved[op.get('document_id')] = moved.get(op.get('document_id'), 0) + 1
    if moved:
        # A merge's own head write (``with_merge``, the one root of the joined
        # sentence) names words by id, which the merge does not renumber.
        others = set().union(*(docs_of_op(op) for op in ops
                               if op.get('kind') not in RESHAPES_DOCUMENT
                               and not op.get('with_merge'))) & set(moved)
        if others:
            raise ValueRefusal('this plan both moves a sentence boundary in and edits '
                               + ', '.join(sorted(others))
                               + ', and the boundary renumbers the references the edits use', kind='conflict')
        crowded = sorted(d for d, n in moved.items() if n > 1)
        if crowded:
            raise ValueRefusal('a plan moves at most one sentence boundary per document, and this '
                               'one moves several in ' + ', '.join(crowded)
                               + ': each renumbers the sentences the next would name', kind='conflict')
    parsed = set().union(*(docs_of_op(op) for op in ops if op.get('kind') in REWRITES_DOCUMENT))
    if parsed:
        clash = set().union(*(docs_of_op(op) for op in ops
                              if op.get('kind') not in REWRITES_DOCUMENT)) & parsed
        if clash:
            raise ValueRefusal('this plan both parses and edits ' + ', '.join(sorted(clash))
                               + ', and a parse would throw the edits away', kind='conflict')


def confirmed_id(op: Dict[str, Any]) -> Optional[str]:
    """The span or relation a ``confirm`` op confirms."""
    return op.get('span_id') or op.get('relation_id')


def rewritten_id(op: Dict[str, Any]) -> Optional[str]:
    """The stored span or relation whose value an op replaces with its own,
    or None. The value a confirmation of it counted is gone then, and the new
    one is the assistant's, which nobody has reviewed."""
    kind = op.get('kind')
    if kind == 'set_span' and (op.get('value') or '') != '':
        return op.get('span_id')
    if kind == 'set_deprel' or (kind == 'set_head' and op.get('relabel')):
        return op.get('relation_id')
    return None


def _less_confirms(ops: List[Dict[str, Any]], notes: List[str]) -> List[Dict[str, Any]]:
    """``ops`` with one confirmation per value, and none of a value the plan
    writes itself, whichever came first (noted: a card could have counted it)."""
    written = {rewritten_id(op) for op in ops} - {None}
    out, seen, moot = [], set(), 0
    for op in ops:
        if op.get('kind') == 'confirm':
            on = confirmed_id(op)
            if on in written:
                moot += 1
                continue
            if on in seen:
                continue
            seen.add(on)
        out.append(op)
    if moot:
        notes.append(f'{moot} confirmation(s) left out, since the plan writes its own value there')
    return out


def normalize_ops(ops: List[Dict[str, Any]]):
    """Drop ops a later op supersedes and confirmations with nothing left to
    confirm, and say so. Returns (ops, notes)."""
    for op, doomed in zip(ops, ok.doomed_writes(KIND, ops)):
        kind = op.get('kind')
        # A change to something the OTHER ops of this plan delete. A patch of
        # a deleted span or relation is a 404 and the batch it shares is
        # atomic, so it would refuse the whole plan after the user approved
        # it. The tools refuse the pair while it is being staged, in both
        # orders, and a scope drops what an explicit change already covers,
        # so reaching here means the plan was built some way neither covers.
        # Refusing the whole plan says so, where dropping the change left a
        # card promising it.
        if doomed:
            raise ValueRefusal(f'{op.get("label") or kind}: this plan deletes what it writes to', kind='conflict')
    # What an op writes to is the registry's own declaration, the same one
    # the workspace supersedes by while the plan is built. Written here as
    # well, the two drifted: a kind declared with a target was deduped while
    # staging and not here.
    ops, notes = ok.supersede(KIND, ops)
    return _less_confirms(ops, notes), notes


def execute_plan(client, ops: List[Dict[str, Any]], *, source: str, label: str, project=None,
                 stamp_mode: str = 'verified', contributor: str = None, requester: Optional[str] = None,
                 detail: Optional[Dict[str, Any]] = None, seed: Optional[str] = None) -> Dict[str, int]:
    """Apply ``ops`` with ``client`` under one operation labelled ``label``.
    Per-kind counts of what was applied, plus ``notes``. ``detail`` is what
    the writes' provDetail names (see :class:`Stamps`). ``seed`` is the
    plan's id: every row the plan creates is named by an id drawn from it
    (:class:`Minter`), so a request sent again after its answer was lost
    names the same rows.
    Without one they are drawn from a fresh id. Raises :class:`PlanError`
    with the applied count if a later batch fails."""
    return run_plan(
        KIND, client, ops, source=source, stamp_mode=stamp_mode, contributor=contributor, detail=detail, seed=seed,
        validate=validate_ops, resolve=lambda o: resolve_scopes(client, project, o), normalize=normalize_ops,
        execute=lambda o, notes, stamps, ids, tracker: _execute(
            client, o, label=label, counts=Counter(), notes=notes, stamps=stamps, tracker=tracker, ids=ids,
            project=project))


def resolve_scopes(client, project, ops: List[Dict[str, Any]]):
    """The per-span ops a scope stands for, read from the document NOW.
    Returns (ops, notes).

    Each scope kind declares its own resolver and this dispatches on that, so
    a kind added later is resolved without being named here.

    A scope is a rule (core/rules.py): what it finds here is compared with
    what it found when it was staged, and the plan is refused whole when
    anything differs, so what is written is what the card counted. Nothing is
    written: this only reads, and a document that cannot be read refuses the
    whole plan before any batch opens."""
    notes: List[str] = []
    if not any(ok.resolver(KIND, op) for op in ops):
        return ops, notes
    if project is None:
        raise ValueError('a whole-document review needs the project to read the document with')
    keep = ok.named_beats_scope(KIND, ops, notes, target=entity_of)
    names = document_names(client, project)
    kept = kept_entities(ops)

    def check(op, found):
        # A rule must find what it found when it was staged, in every
        # document (`core.rules.check_matched`): the plan is refused whole
        # otherwise, saying which change finds what now and where. A value
        # the plan keeps out of it is no part of it, whatever it holds now.
        # A scope staged without a digest is pinned to its documents whole.
        if rules.is_rule(op):
            rules.check_matched(op, matched([o for o in found if entity_of(o) not in kept]), names)
    return ok.resolve_ops(KIND, Resolution(client, project, load_document), ops, keep, check=check), notes


def kept_entities(ops: List[Dict[str, Any]]) -> set:
    """What the plan's keeps (core.keep) hold out of its scopes, named as
    :func:`entity_of` names what a scope's change writes to."""
    return {entity_of(op) for op in ops if _keep.is_keep(op)} - {None}


def matched(found: List[Dict[str, Any]]) -> List[list]:
    """What a scope resolved to, as its digest (`core.rules.matched`): by
    document, each change as found and whether it replaces a person's work
    (``work.FLAG``, set by the resolver from what it read)."""
    return rules.matched(KIND, found, lambda o: o.get('document_id'), lambda o: int(o.get(work.FLAG) or 0))


def _execute(client, ops, *, label, counts, notes, stamps: Stamps, tracker=None,
             ids: Optional[Minter] = None, project=None) -> Dict[str, int]:
    # An unknown plan operation kind, one that should have been resolved away,
    # or one staged for a pass below that does not exist refuses before any
    # pass runs rather than being written as nothing under a label saying it
    # was applied.
    with executing(KIND, client, ops, STAGES, label, tracker=tracker, ids=ids, first=0) as b:
        ctx = Context(client, ops, stamps, counts, notes, b, project=project)

        restores = {id(op) for op in ops if op.get('kind') == 'restore_document'}

        # Each op's writes go in one batch (``Batcher.writing_for``), and it is
        # finished as soon as they are queued, so a card row counts as written
        # once the batch holding them stood, whichever later batch failed.
        # --- pass 1: the columns, the reshapes and the sentence edits ---
        ok.run_stage(KIND, ctx, ops, ok.BATCH, finish=lambda op: id(op) not in restores)
        # --- pass 2: every relation the plan removes, the removed
        # dependencies and the old relations of the new heads, before any is
        # drawn (see ``UNHEAD``) ---
        ok.run_stage(KIND, ctx, ops, UNHEAD, finish=lambda op: True)
        for op in ops:
            unhead = KIND[op['kind']].extra.get(UNHEAD)
            if unhead is not None:
                with b.writing_for(op):
                    unhead(ctx, op)
        # --- pass 3: the heads, each with the lemma spans its relation hangs
        # off. They name what pass 1 creates by its id, in the same batch, so
        # a plan under the batch's budget is written whole or not at all ---
        ok.run_stage(KIND, ctx, ops, IDS, finish=lambda op: True)
        b.flush()

        # The server's own restore, after the batch and never with it: it is
        # one operation of its own and a plan holding one holds nothing else.
        for op in ctx.restores:
            client.documents.restore(op['document_id'], op['as_of'])
            b.applied += 1
            b.finish(op)

        # --- pass 4: the parser ---
        # Last, and outside the batches, because it is not a write of ours at
        # all: it is another service rewriting whole documents, under its own
        # document lock, for as long as that takes.
        ok.run_stage(KIND, ctx, ops, PARSE, finish=lambda op: True)
        said = confirm_note(ctx.confirm_accepted, ctx.confirm_left)
        if said:
            notes.append(said)
        if ctx.seeded:
            notes.append(seeded_note(ctx.seeded))
        unwritten = ctx.confirm_rows.unwritten()
    return executed(counts, notes, unwritten)


def seeded_note(n: int) -> str:
    """The applied note of the lemmas the plan's heads needed, made from the
    words' forms and left unverified (H8-ASSISTANT-2: "6 field values, 6
    dependencies" wrote 12 spans)."""
    return (f'{n} word{"s" if n != 1 else ""} with no lemma got {"their forms" if n != 1 else "its form"} '
            f'as {"lemmas" if n != 1 else "its lemma"}, unverified')


# --- summary --------------------------------------------------------------------

def _plural(name: str, n: int) -> str:
    """"dependency" -> "dependencies", not "dependencys". The plan's own
    nouns carry their plural with them; this is for counts read off a
    server summary, where the noun is picked at run time (see `.restore`)."""
    if n == 1:
        return name
    return name[:-1] + 'ies' if name.endswith('y') else name + 's'


def summarize(ops: List[Dict[str, Any]]) -> str:
    """A plan in one phrase, for the audit label and the applied message. A
    rule is named in its own words (`core.rules.phrase`), as igt names its
    own, and everything else is counted by kind."""
    return summarize_plan(KIND, ops, count_of=ok.stored_count, common_first=True)


def _parse(client, op, document_id: str, notes: List[str], b, total: int,
           parsed_before: bool = False) -> None:
    """Ask the project's parser to re-parse one document, and wait.

    A plan may write to one document and parse another, so by the time the
    parser answers, earlier batches may already stand. The count comes from
    the batcher rather than being assumed to be zero.

    The parser writes with its own credentials, so none of its writes are in
    that count. A parser that fails after writing some of its sentences says
    how many in its own message ("230 of 300 sentences were parsed"), and the
    document's version says whether it wrote anything at all. Either way the
    row is written in part (``PlanError.partly``), never "Nothing was
    written"."""
    from plaid_client.services import request_service
    before = _version(client, document_id)
    try:
        # The parse is the parser's own run (R30): its writes are recorded as
        # the parser's, not folded into the plan's operation.
        result = request_service(client, op['project_id'], op['service_id'],
                                 {'document_id': document_id, 'language': op['language'],
                                  'overwrite': bool(op.get('overwrite'))},
                                 timeout=PARSE_SILENCE_S, no_operation=True)
    except Exception as e:  # noqa: BLE001 - whatever the service said, the user needs it
        name = document_phrase(client, document_id)
        if isinstance(e, TimeoutError) or getattr(e, 'pending', False):
            # The request outlives the call: the parse is probably still
            # running, so saying it failed would be worse than saying what is
            # true. The same when the answer was lost on the way back.
            notes.append(f'the parser stopped reporting on {name}, and may still be running')
            return
        moved = before is not None and _version(client, document_id) != before
        said = (f'the parser stopped partway through {name}: {e}' if moved
                else f'the parser refused {name}: {e}')
        if not (moved or parsed_before):
            raise PlanError(said, b.applied, total) from e
        row = op.get(ok.ROW)
        # The parser's own count of a row over one document, as it says it
        # ("230 of 300 sentences were parsed"), kept on the record for the
        # card (Luke 2026-10-16).
        counted = re.search(r'(\d+) of (\d+) sentences were parsed', str(e))
        one = len(op.get('document_ids') or []) == 1
        raise PlanError(said, b.applied, total, partly=[row] if row is not None else [],
                        partly_count=(int(counted.group(1)), int(counted.group(2)), 'sentences')
                        if counted and moved and one else None) from e
    # An empty run is an ordinary result with a reason code (R23), worded here.
    if isinstance(result, dict) and result.get('reason') == 'no-text':
        notes.append(f'{document_phrase(client, document_id)} has no text to parse')


def _version(client, document_id: str) -> Optional[int]:
    """The document's version, or None when it cannot be read."""
    try:
        return client.documents.get(document_id).get('version')
    except Exception:  # noqa: BLE001 - a missing version only loses the comparison
        return None
