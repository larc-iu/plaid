"""Applying a plan: the mechanics every app's assistant shares.

What a plan CONTAINS is the app's own business, and so is the dispatch that
turns one op into client calls. What is here is the part that is the same
wherever a plan is applied, and subtle enough to want one copy of:

* batching against the server's cap on one atomic batch,
* keeping count of what was actually committed, so a failure part-way can say
  how far it got rather than leaving the user to guess,
* the provenance a plan writes, which is a cross-app convention rather than
  any one app's choice.

An app's ``execute_plan`` opens one :meth:`client.operation`, walks its own
ops with a :class:`TrackingBatcher` and a :class:`Stamps`, and lets
:class:`PlanError` out.
"""

import json
import logging
import unicodedata
import uuid
from contextlib import ExitStack, contextmanager
from typing import Any, Dict, Iterable, List, Optional, Tuple

# created_id is plaid_client's reader of a create response, kept here for a plan that reads one.
from plaid_client import DocumentLockLost, PlaidAPIError, created_id, metadata_ops, uuid7  # noqa: F401
from plaid_client.client import MAX_BATCH_OPS
from plaid_client.metadata_ops import apply_metadata_ops
from plaid_client.http import is_unknown_outcome, minted_taken
from plaid_client.ids import drawn_uuid7
from plaid_client.service import locked_for_writes

from .keep import is_keep, kept_value
from .tools import next_step
from . import opkind as ok
from .opkind import MEMBER, ROW
from plaid_client.services import UNKNOWN_OUTCOME, requester_message
from plaid_client.provenance import (CONTRIBUTED_STATE, MACHINE, PROVENANCE_KEYS, PROV_CONFIRMED_KEY,
                                     VALUE_PROBS_KEY, WriterPolicy, prov_state, provenance_of, stamp_inferred,
                                     survivor_patch)

# How an approval is recorded. The card's two buttons (the owner's ruling,
# 2026-11-12): 'verified' is "Approve as verified", the assistant made it and
# the approver confirmed it. 'unverified' is "Approve as unverified", every
# value the assistant writes is its machine proposal (unverified, the
# assistant its source), as a service's proposal is, for review later, and
# the plan's confirmations are made as under the other button.
# 'human' is the approver saying the work is their own ("Record as
# human-made", which wins over both). 'contributed' is a contributor's
# verified approval, which is their own unreviewed work rather than a
# confirmation of anyone's. 'machine' is no
# approval at all: an unattended job's writes, machine proposals nobody has
# looked at (machine-unverified, with the job named in provDetail), which a
# person reviews later as they review any service's output. Only a job asks
# for it, by name: no approval ever reaches it.
STAMP_MODES = ('verified', 'unverified', 'human', 'contributed', 'machine')
#: The provDetail key naming the job a machine write belongs to.
JOB_DETAIL_KEY = 'job'
# Fragments, sent with metadata_ops, which turns a None into a delete.
CLEAR_PROV = {k: None for k in PROVENANCE_KEYS}
CONFIRM = {PROV_CONFIRMED_KEY: True}

BATCH_OP_BUDGET = 800  # the server caps one atomic batch at 1000 ops (MAX_BATCH_OPS)
BULK_CHUNK = 1000      # entities one bulk update request carries
_UNSET = object()

# The most ops one plan may hold. A plan is stored in the conversation record,
# which has a budget and a hard cap on the server, so this is a storage limit
# rather than a matter of taste: past it the turn comes back with no plan at
# all, after the model has already announced one. Anything that reaches a
# whole document or the whole corpus is stored as a single scope op and costs
# one, so the cap bites only on ops that name their targets one by one.
PLAN_MAX_OPS = 3000


class PlanFull(Exception):
    """Staging these ops would push the plan past :data:`PLAN_MAX_OPS`."""


#: The key an app sets on a stored op that stands for ``count`` values without
#: being a rule (which its ``matched`` list says). Each is one row on the card.
MANY = 'many'


def changes_of(op: Dict[str, Any]) -> int:
    """How many changes one stored op is, the number its card row counts: a
    rule or a corpus-wide replacement is the values it changes, anything else
    one. The step summary, the progress line and the tool's note all count
    in it, so a rule over 7 values is 7 planned changes everywhere. A value
    the plan keeps out of a corpus-wide change (``core.keep``) is none."""
    if is_keep(op):
        return 0
    if isinstance(op, dict) and (isinstance(op.get('matched'), list) or op.get(MANY)):
        return int(op.get('count') or 0)
    return 1


def row_changes(op: Dict[str, Any]) -> int:
    """The changes one stored op, a card row, stands for: each member of a
    folded row counted as :func:`changes_of` counts it. The card's numbers
    add these up, and so they agree with ``proposed_count``."""
    return sum(changes_of(m) for m in expand_ops([op]))


def plan_changes(ops: List[Dict[str, Any]]) -> int:
    """The changes a plan holds (:func:`changes_of`)."""
    return sum(changes_of(op) for op in ops)


def held_changes(ws) -> int:
    """The changes a workspace's plan holds as its card counts them, each
    corpus-wide change counted as approval writes it (``ws.plan_view``):
    less the values the plan keeps out of it, or changes by name."""
    view = getattr(ws, 'plan_view', None)
    return plan_changes(view() if view is not None else (getattr(ws, 'ops', None) or []))


def kept_values(ops: List[Dict[str, Any]]) -> int:
    """How many of ``ops`` keep a value out of a corpus-wide change."""
    return sum(1 for op in ops if kept_value(op))


def _n(n: int, one: str, many: str) -> str:
    return f'{n} {one if n == 1 else many}'


def held_phrase(ops: List[Dict[str, Any]]) -> str:
    """"7 planned changes", "1 planned change and 1 kept value": what
    approval writes, and the values it leaves as they are, never one as the
    other."""
    n, k = plan_changes(ops), kept_values(ops)
    return _n(n, 'planned change', 'planned changes') + (f' and {_n(k, "kept value", "kept values")}' if k else '')


def reserve(staged: int, n: int, note: str = '', cap: int = PLAN_MAX_OPS) -> None:
    """Refuse BEFORE staging what would not fit, so a tool never leaves half
    of its changes behind. ``note`` is the app's own sentence about what
    counts as one change.

    Raises :class:`PlanFull`, which each app turns into its own tool error.
    """
    if staged + n > cap:
        raise PlanFull(
            f'That would bring the plan to {staged + n} changes, more than the {cap} one plan may '
            f'hold. Let the user approve what is planned and go on in another turn, or narrow it.'
            + (f' {note}' if note else ''))


#: A client attribute a caller sets, to a function, to send every plan
#: applied with that client as ONE request (as an unattended job sends a try):
#: the batcher then never sends before the plan's end, refuses a plan whose
#: writes do not fit one request, or that would need a second, before
#: anything is sent (:class:`TooBig`, :class:`NeedsTwo`), and calls the
#: function once, just before the request goes out, whether a batch or a
#: write the executor makes on the client itself.
ONE_REQUEST = '_one_request'


class TooBig(Exception):
    """A plan sent as one request (:data:`ONE_REQUEST`) whose writes do not
    fit one. Nothing was sent."""


class NeedsTwo(TooBig):
    """A plan sent as one request (:data:`ONE_REQUEST`) whose executor would
    send a second (a batch it closes and another after it, or a batch and a
    write on the client). Found before anything is sent: the batch the
    executor closes is held, not sent, until the plan's end. Nothing was
    sent."""


class Minter:
    """The ids an applied plan creates its rows under, drawn in order from a
    seed: the plan's own id, a UUIDv7 minted when the plan was staged.

    A create sent again after its answer was lost names the same id, so it
    is answered from its first send under its Idempotency-Key, or refused as
    ``id-taken``, and never makes a second row. The nth id is a UUIDv7 just
    after the seed, one step of its 12-bit counter each, so the ids sort in
    the order they were drawn and are dated when the plan was staged. Its 62
    random bits are a hash of the seed and n.

    A create refused ``id-taken`` for one of these ids was made by an earlier
    send of the same plan (:meth:`made`): the row it names exists, and the
    plan goes on past it.
    """

    def __init__(self, seed: str):
        u = uuid.UUID(seed)
        if u.version != 7:
            raise ValueError(f'a plan draws its ids from a UUIDv7, not {seed!r}')
        self.seed = str(u)
        self._n = 0
        self._drawn: set = set()

    def __call__(self) -> str:
        n, self._n = self._n, self._n + 1
        made = drawn_uuid7(self.seed, n)
        self._drawn.add(made)
        return made

    def made(self, error, whole: bool = False) -> bool:
        """Whether ``error`` refuses a create because an id this plan drew is
        taken: an earlier send of the plan made that row. Its answer was
        lost, and the key that would have replayed it is gone or was never
        the plan's (a batch of comments alone takes one of its own).

        For a single create, not when that row has been deleted since: the
        client's rule (``minted_taken``). For a batch or a bulk create
        (``whole``), one transaction, a taken id means the earlier send made
        all of it, whichever row the server names and whether a person
        deleted it since."""
        if not isinstance(error, PlaidAPIError):
            return False
        data = getattr(error, 'response_data', None)
        if whole:
            data = {k: v for k, v in data.items() if k != 'deleted'} if isinstance(data, dict) else data
        return minted_taken(error.status, data, self._drawn)

    def once(self, create, whole: bool = False):
        """Run ``create()``, a write made on the client that makes rows under
        ids this plan drew. Refused because an earlier send made them, it is
        taken as made and answers None. ``whole`` for a batch or a bulk
        create (see :meth:`made`)."""
        try:
            return create()
        except PlaidAPIError as e:
            if self.made(e, whole=whole):
                return None
            raise


class Batcher:
    """Queue client calls into atomic batches of at most ``budget`` ops,
    flushing as the budget fills. ``add`` takes ``fn(batch)`` and calls it with
    the open batch, which is what every write inside it must be made on: a
    write made on the client goes over the wire at once, outside the
    transaction. ``add`` returns a GLOBAL result index valid after the next
    ``flush``; ``results`` accumulates across flushes.

    ``update`` queues a value and/or metadata ops on one entity. At the
    next flush the queued updates go into the same atomic batch as ONE bulk
    sub-op per resource and chunk (``spans.bulk_update`` and its siblings),
    so a plan of thousands of updates is a handful of sub-ops instead of one
    per span, each re-dispatched through the whole server. The bulk sub-ops
    are appended after everything ``add`` queued in the batch, which is the
    order the executors need: what a pass creates or deletes comes first,
    what it rewrites on entities that already exist comes last.

    A plan over several documents holds each at its own version
    (:func:`holding`), and a write carries the version of the document it is
    for, which the executor names with :meth:`writing_for` around each op.
    A write made outside one carries none. Updates are kept per document, so
    one bulk update never reaches two of them.

    Every create names the id of its row, drawn from ``new_id``, and a later
    write names that id, in the same batch or another: nothing waits on a
    create's answer.
    """

    def __init__(self, client, budget: int = BATCH_OP_BUDGET, ids: Optional[Minter] = None):
        self.client = client
        self.budget = budget
        #: the id of the next row the plan creates (see :class:`Minter`)
        self.new_id = ids or Minter(uuid7())
        self.results: List[Any] = []
        self._pending = 0   # sub-ops in the open batch (result indexes)
        self._weight = 0    # what the open batch stands for, against the budget
        self._batch = None  # the open batch, or None between flushes
        # (document, resource) -> entity id -> the update queued on it
        self._bulk: Dict[tuple, Dict[str, Dict[str, Any]]] = {}
        # (resource, entity id) -> every metadata op the plan queued on it,
        # in order (``held_now``)
        self._written: Dict[tuple, List[Dict[str, Any]]] = {}
        #: the document the writes queued now are for (see ``writing_for``)
        self.document: Optional[str] = None
        # How deep inside one change's writes the executor is (``writing_for``
        # with an op). The budget is not checked there, so a change is never
        # cut across two batches.
        self._held = 0
        #: what a plan sent as one request calls before it (``ONE_REQUEST``)
        self.one = getattr(client, ONE_REQUEST, None)
        self._sent_one = False
        # One request: the batch the executor closed (``flush``), held until
        # the plan's end (``last``), and whether that end has come.
        self._sealed = False
        self._last = False

    @contextmanager
    def writing_for(self, op_or_document):
        """Queue the block's writes for one document: an op's, when it
        reaches exactly one (``docs_of_op``), or a document id. Under a hold
        of several documents each write then carries that document's
        version, and a batch of the plan's that lands after the apply gave up
        on it is refused over an edit made since, as a one-document plan's
        is.

        Given an op, the block is one change: its writes go in one batch,
        the budget checked once it ends, so a failure leaves the change
        whole or not written. Only a change that would take the batch past
        the server's cap (``MAX_BATCH_OPS``) is cut."""
        change = isinstance(op_or_document, dict)
        if change:
            docs = docs_of_op(op_or_document)
            document = next(iter(docs)) if len(docs) == 1 else None
        else:
            document = op_or_document
        previous, self.document = self.document, document
        if change:
            self._held += 1
        try:
            yield
        finally:
            self.document = previous
            if change:
                self._held -= 1
        if change and not self._held and self._weight >= self.budget and self.one is None:
            self.flush()

    def _sending(self) -> None:
        """A request is about to go out: a plan sent as one request calls
        its caller back. A second request cannot come: one is refused before
        anything is sent (:class:`NeedsTwo`), a write on the client is the
        plan's last (its caller sends the kinds the executor writes on the
        client each alone), so this refuses only what would be a fault of
        this module's."""
        if self.one is None:
            return
        if self._sent_one:
            raise RuntimeError('A plan sent as one request needed a second.')
        self._sent_one = True
        self.one()

    def last(self) -> None:
        """The plan's end: a plan sent as one request sends its batch now,
        the one the executor closed or the one still open."""
        if self.one is None:
            return
        self._last = True
        self.flush()

    @contextmanager
    def _stamping(self):
        """Under a hold of several documents, point strict mode at the one
        the writes queued in the block are for (a queued write takes its
        stamp when it is queued), and at none again after, so a write the
        executor makes on the client itself carries no other document's
        version."""
        held = getattr(self.client, HELD_DOCUMENTS, None)
        if not held:
            yield
            return
        self.client.strict_mode_document_id = self.document if self.document in held else None
        try:
            yield
        finally:
            self.client.strict_mode_document_id = None

    @contextmanager
    def on_client(self, document: Optional[str]):
        """For the writes the executor makes on the client itself, outside
        the batches (a text update, a restore): under a hold of several
        documents they carry ``document``'s version, as a queued write does,
        so one whose answer was lost cannot land after the apply gave up on
        it, over an edit made since."""
        if self.one is not None and (self._batch is not None or any(self._bulk.values())):
            raise NeedsTwo('A batch and a write on the client for one request.')
        previous, self.document = self.document, document
        self._sending()
        try:
            with self._stamping():
                yield
        finally:
            self.document = previous

    def add(self, fn, weight: int = 1, count: int = 1) -> int:
        """Queue what ``fn(batch)`` writes: ``count`` sub-ops, which land in
        one batch together. Returns the result index of the first."""
        if self.one is not None and self._sealed:
            raise NeedsTwo('A write after the batch was closed, for one request.')
        if self.one is not None and self._pending + count > MAX_BATCH_OPS:
            raise TooBig(f'More than {MAX_BATCH_OPS} writes for one request.')
        if self._batch is not None and self._held and self._pending + count > MAX_BATCH_OPS:
            # A change too big for one batch: the server would take this
            # write in a request of its own anyway.
            self.flush()
        if self._batch is None:
            self._batch = self.client.batch()
        with self._stamping():
            fn(self._batch)
        idx = len(self.results) + self._pending
        self._pending += count
        self._weight += weight
        if self._weight >= self.budget and (not self._held or self._pending >= MAX_BATCH_OPS) and self.one is None:
            self.flush()
        return idx

    def update(self, resource: str, entity_id: str, value: Any = _UNSET,
               metadata: Optional[List[Dict[str, Any]]] = None) -> None:
        """Queue a value and/or metadata ops (see ``plaid_client.metadata_ops``)
        on ``entity_id`` of ``resource`` ('spans', 'relations' or 'tokens').
        An earlier update of the same entity in this flush is joined: its ops
        run first, then these."""
        item = self._bulk.setdefault((self.document, resource), {}).setdefault(entity_id, {'id': entity_id})
        if value is not _UNSET:
            item['value'] = value
        if metadata:
            item.setdefault('metadata', []).extend(metadata)
            self._written.setdefault((resource, entity_id), []).extend(metadata)
        if sum(len(v) for v in self._bulk.values()) >= self.budget and self.one is None:
            self._drain()

    def held_now(self, resource: str, entity_id: str, held: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        """``held``, the entity's metadata as read, with every metadata op
        this plan queued on it so far applied: what a second stamp on the
        same entity in one write is worked out from, so two stamps never
        leave a confirmation with no mark (REV-PROVFIX R2-N1)."""
        ops = self._written.get((resource, entity_id))
        return apply_metadata_ops(held or {}, ops) if ops else dict(held or {})

    @property
    def queued(self) -> int:
        """The sub-ops queued in the open batch, not yet sent."""
        return self._pending

    def drain(self) -> None:
        """Turn the updates queued so far into bulk sub-ops now, so they come
        before what is queued next in the batch (a write that changes the
        version they are stamped with)."""
        self._drain()

    def _drain(self) -> None:
        """Turn the queued updates into bulk sub-ops of the open batch."""
        pending, self._bulk = self._bulk, {}
        for (document, resource), items in pending.items():
            entries = list(items.values())
            with self.writing_for(document):
                for i in range(0, len(entries), BULK_CHUNK):
                    chunk = entries[i:i + BULK_CHUNK]
                    self.add(lambda batch, r=resource, c=chunk: getattr(batch, r).bulk_update(c),
                             weight=len(chunk))

    def sends(self) -> bool:
        """Whether :meth:`flush` sends the open batch now: a plan sent as
        one request holds it until its end."""
        return self._batch is not None and (self.one is None or self._last)

    def flush(self) -> None:
        self._drain()
        if self._batch is None:
            return
        if self.one is not None and not self._last:
            # Closed: nothing joins it, and it goes out at the plan's end.
            self._sealed = True
            return
        self._sending()
        batch, self._batch = self._batch, None
        try:
            res = batch.submit()
        except PlaidAPIError as e:
            if not self.new_id.made(e, whole=True):
                raise
            # An earlier send of this very batch was committed, its answer
            # lost, and a batch is written whole or not at all, so one row of
            # it made means all of it was. It counts as written, and the plan
            # goes on.
            res = [None] * self._pending
        self.results.extend(res or [])
        self._pending = 0
        self._weight = 0


class Tracker:
    """Where an executor's batcher registers itself, so a failure that did not
    come out of ``flush`` can still say how much stood.

    Only a failure inside ``flush`` carries ``_applied`` out with it.
    Everything else raised mid-plan (a service refusing, an entity that could
    not be made) arrives bare, and reporting zero there told the user
    "Nothing was written" while earlier batches stood committed. The batcher
    itself is the count, and this is how :func:`applying` reaches it.
    """

    def __init__(self):
        self.batcher: Optional['TrackingBatcher'] = None

    @property
    def applied(self) -> int:
        return self.batcher.applied if self.batcher is not None else 0


class TrackingBatcher(Batcher):
    """A :class:`Batcher` that counts what has actually been committed.

    Each batch commits on its own, so a plan that fails half way has really
    written its earlier batches. The count rides out on the exception, where
    the app's ``execute_plan`` turns it into :class:`PlanError.applied`: the
    user is told what stands rather than being left to find out. A bulk
    sub-op counts for every entity it carried.
    """

    def __init__(self, client, budget: int = BATCH_OP_BUDGET, tracker: Optional[Tracker] = None,
                 ids: Optional[Minter] = None):
        super().__init__(client, budget, ids)
        self.applied = 0
        #: batches that committed
        self.flushed = 0
        # Card row (see ``opkind.ROW``): [ops from it, ops finished, batches
        # that must commit before all their writes stand].
        self._rows: Dict[Any, List[int]] = {}
        # The same for each member of a folded row (``opkind.MEMBER``), keyed
        # (row, member).
        self._members: Dict[Any, List[int]] = {}
        if tracker is not None:
            tracker.batcher = self

    def flush(self) -> None:
        self._drain()
        n = self._weight
        sending = self.sends()
        try:
            super().flush()
        except Exception as e:
            e._applied = self.applied
            # A batch whose answer was lost may have been saved all the same,
            # which counting it as not applied told the user was nothing.
            e._unknown = outcome_unknown(e)
            raise
        if sending:
            self.applied += n
            self.flushed += 1

    # A change on the card is written when every operation it became has
    # queued or sent all its writes (``finish``) and the batches holding them
    # committed. An executor calls ``expect`` with the operations it is about
    # to run, and ``finish`` for each once its last write is queued or made.

    def expect(self, ops: List[Dict[str, Any]]) -> None:
        for op in ops:
            if op.get(ROW) is not None:
                self._rows.setdefault(op[ROW], [0, 0, 0])[0] += 1
                if op.get(MEMBER) is not None:
                    self._members.setdefault((op[ROW], op[MEMBER]), [0, 0, 0])[0] += 1

    def finish(self, op: Dict[str, Any]) -> None:
        row = self._rows.get(op.get(ROW))
        if row is None:
            return
        queued = self._batch is not None or any(self._bulk.values())
        need = self.flushed + (1 if queued else 0)
        member = self._members.get((op.get(ROW), op.get(MEMBER)))
        for counts in (row, member) if member is not None else (row,):
            counts[1] += 1
            counts[2] = max(counts[2], need)

    def _stands(self, counts: List[int]) -> bool:
        n, done, need = counts
        return done == n and need <= self.flushed

    def written_rows(self) -> List[Any]:
        """The card rows every write of which stands."""
        return sorted(r for r, counts in self._rows.items() if self._stands(counts))

    def written_members(self) -> Dict[Any, int]:
        """For each card row that folds many changes, how many of them stand
        in full, where that is some and not all (a row written whole is in
        :meth:`written_rows`)."""
        out: Dict[Any, int] = {}
        for (row, _), counts in self._members.items():
            if self._stands(counts):
                out[row] = out.get(row, 0) + 1
        whole = set(self.written_rows())
        return {r: n for r, n in out.items() if r not in whole}


def outcome_unknown(error) -> bool:
    """Whether ``error`` is a write whose answer never came back (a reset, a
    timeout, a proxy's 502 or 504), so it may have been saved. A refused
    connection sent nothing, and a read wrote nothing."""
    if not isinstance(error, PlaidAPIError):
        return False
    if error.status in (502, 504):
        return is_unknown_outcome(error) and str(error.method or '').upper() != 'GET'
    return not error.status and requester_message(error) == UNKNOWN_OUTCOME


class PlanError(Exception):
    """A plan failed part-way.

    ``applied`` is how many WRITES had already been committed when it failed,
    counted in batch calls: each atomic batch commits on its own, and the
    operation label is only an audit grouping. One plan op can be several
    calls, so this is NOT a count of the plan's changes and must never be
    shown as a fraction of ``total`` (which is ops). What it is good for is
    the only question that matters here: did anything land. The write it
    failed on is not counted, and ``unknown`` says it may have landed too,
    when its answer was lost.
    """

    def __init__(self, message: str, applied: int, total: int, unknown: bool = False,
                 written: Optional[List[Any]] = None, members: Optional[Dict[Any, int]] = None,
                 partly: Optional[List[Any]] = None, partly_count: Optional[Tuple[int, int, str]] = None):
        super().__init__(message)
        self.applied = applied
        self.total = total
        #: The write it failed on got no answer, so it may have landed too.
        self.unknown = unknown
        #: The card rows written in full (``TrackingBatcher.written_rows``).
        self.written = written
        #: Of each folded row not written in full, how many of its changes
        #: were (``TrackingBatcher.written_members``).
        self.members = members
        #: The card rows another service wrote in part for the plan (a parse
        #: that stopped partway), which no batch of the plan's counts. The
        #: message says how much, in that service's words.
        self.partly = list(partly or [])
        #: How much of such a row the other service says it wrote: (written,
        #: of, unit), "234 of 300 sentences", or None when it did not say.
        self.partly_count = partly_count

    @property
    def wrote(self) -> bool:
        """Whether anything the plan asked for may stand."""
        return bool(self.applied or self.unknown or self.partly)


def run_plan(kind, client, ops: List[Dict[str, Any]], *, source: str, stamp_mode: str, contributor: Optional[str],
             detail: Optional[Dict[str, Any]], seed: Optional[str], validate, resolve, normalize, execute,
             check=None) -> Dict[str, int]:
    """Apply an approved plan, in the one order every app applies one in, so
    a step added here lands in every app: the stamps and the ids
    (:class:`Stamps`, :class:`Minter`), the ops expanded and checked
    (``validate``), their offsets rebased onto the document as it is now, the
    corpus-wide changes found again (``resolve(ops) -> (ops, notes)``), the
    plan normalized (``normalize(ops) -> (ops, notes)``), the app's last
    ``check(ops)``, and then ``execute(ops, notes, stamps, ids, tracker)``
    under :func:`applying`. ``kind`` is the app's op-kind registry."""
    from . import fingerprint as fp
    stamps = Stamps(stamp_mode, source, contributor, detail)
    ids = Minter(seed or uuid7())
    ops = expand_ops(ops)
    validate(ops)
    ops = fp.rebase_offsets(client, kind, ops)
    ops, notes = resolve(ops)
    ops, more = normalize(ops)
    notes = list(notes) + list(more)
    if check is not None:
        check(ops)
    return applying(ops, lambda tracker: execute(ops, notes, stamps, ids, tracker))


def applying(ops: List[Dict[str, Any]], run) -> Dict[str, int]:
    """Run an app's executor and let nothing out of it but :class:`PlanError`,
    carrying how much of the plan really landed.

    ``run(tracker)`` is the executor; it hands the :class:`Tracker` to its
    :class:`TrackingBatcher`. Without this an executor's own raise, after
    batches had already committed, reported nothing written.
    """
    tracker = Tracker()

    def written():
        return tracker.batcher.written_rows() if tracker.batcher is not None else []

    def members():
        return tracker.batcher.written_members() if tracker.batcher is not None else {}

    try:
        return run(tracker)
    except (PlanError, TooBig) as e:
        if isinstance(e, PlanError):
            if e.written is None:
                e.written = written()
            if e.members is None:
                e.members = members()
        raise
    except PlanOutOfDate as e:
        # Found out of date by a write the server refused: settled as out of
        # date when nothing stands, as partly applied when something does.
        if not tracker.applied:
            raise
        raise PlanError(' '.join(e.reasons), tracker.applied, len(ops), False, written(), members()) from e
    except Exception as e:  # noqa: BLE001 - every failure becomes one the user can read
        applied = getattr(e, '_applied', None)
        unknown = bool(getattr(e, '_unknown', False)) or outcome_unknown(e)
        # A client error is told the way every service tells one, without its
        # class or the server's address.
        if isinstance(e, PlaidAPIError):
            raise PlanError(requester_message(e), applied if applied is not None else tracker.applied,
                            len(ops), unknown, written(), members()) from e
        # A refusal the assistant wrote (a ToolError, a ValueRefusal) is told
        # as written. Anything else, a bare ValueError Python raised among
        # them, is a bug of its own: it reaches the user, after batches may
        # have committed, as one plain sentence, the counts beside it being
        # what they act on, and the exception with its class and traceback
        # goes to the operator's log.
        from .tools import ToolError, ValueRefusal
        authored = isinstance(e, (ValueRefusal, ToolError)) and str(e).strip()
        if not authored:
            logger.exception('A plan stopped on an error of the assistant\'s own')
        raise PlanError(str(e).strip() if authored else 'The assistant stopped on an error.',
                        applied if applied is not None else tracker.applied, len(ops), unknown,
                        written(), members()) from e


@contextmanager
def executing(kind, client, ops: List[Dict[str, Any]], stages, label: str, *, tracker=None,
              ids: Optional['Minter'] = None, first: int = 1):
    """The frame of an app's executor, around its own passes: a plan holding
    a kind no pass of ``stages`` applies is refused before anything is
    written (:func:`opkind.check_applicable`, its ops numbered from
    ``first``), and the passes run under one operation labelled ``label``
    with the :class:`TrackingBatcher` this yields, which expects ``ops``."""
    ok.check_applicable(kind, ops, stages, first=first)
    with client.operation(label):
        b = TrackingBatcher(client, tracker=tracker, ids=ids)
        b.expect(ops)
        yield b
        b.last()


def executed(counts, notes: List[str], unwritten=None) -> Dict[str, Any]:
    """What an executor answers: the per-kind counts, the rows a confirmation
    left unwritten and the notes, each only when there is one."""
    result = dict(counts)
    if unwritten:
        result['unwritten'] = unwritten
    if notes:
        result['notes'] = notes
    return result


def summarize_plan(kind, ops: List[Dict[str, Any]], *, count_of=None, common_first: bool = False,
                   expand=None) -> str:
    """A plan in one phrase, for the card, the audit label and the applied
    message. A rule is named in its own words (`core.rules.phrase`), and
    everything else is counted by kind (:func:`opkind.summarize`, with
    ``count_of`` and ``common_first``), after ``expand`` when one is given."""
    from . import rules
    named, rest = rules.named(ops)
    tail = ok.summarize(kind, expand(rest) if expand else rest, count_of, common_first=common_first) if rest else ''
    if named and tail == 'no changes':
        tail = ''
    return ', '.join(named + ([tail] if tail else [])) or ok.summarize(kind, [], count_of)


def document_names(client, project):
    """A document's name by its id, read from the project's list the first
    time one is asked for, and the id itself for one the list lacks."""
    held: Dict[str, str] = {}

    def name_of(did: str) -> str:
        if not held:
            held.update({d['id']: d.get('name') or d['id']
                         for d in client.projects.list_documents(project.id) or []})
        return held.get(did, did)
    return name_of


def document_phrase(client, document_id: str) -> str:
    """A document as the user knows it, for a line they read: by name in
    quotes, never by id, and "a document" when its name cannot be read. Only
    a failure or an empty run asks, so the read is never on a write's way."""
    try:
        name = client.documents.get(document_id).get('name')
    except Exception:  # noqa: BLE001 - a name is a nicety, never a second failure
        name = None
    return f'"{name}"' if name else 'a document'


class Stamps:
    """The provenance a plan writes, under one approval mode.

    :meth:`stamp` is merged into everything the plan CREATES. :meth:`restamp`
    is patched onto an entity the plan REWRITES, where the new value is this
    plan's whatever the entity was before: a contributor's rewrite drops the
    entity's confirmation and machine keys, keeping nothing but the
    contributed stamp.

    ``detail`` is the provDetail of the plan's machine work: the model and
    the version of the turn that proposed it. A verified write carries it as
    it is. A contributor's approval is their own work, and keeps it with the
    assistant as ``guess``, as a contributor adopting a service's guess does.
    A write recorded as human carries none.

    'verified' and 'contributed' are the editor's rules, read from the
    writer's policy (``WriterPolicy``) for a verifier or for the contributor.
    'human' is the agent's own mode. 'machine' is a machine writer's
    (``stamp_inferred``): unverified, with ``detail`` naming the job that
    wrote it, and it confirms nothing. 'unverified' writes the same stamp
    for an approval made with "Approve as unverified", with ``detail``
    naming the turn that proposed it, on what the plan writes. Its
    confirmations are the approver's, as under 'verified' (or 'contributed'
    for a reviewed approver).
    """

    def __init__(self, mode: str, source: str, contributor: Optional[str] = None,
                 detail: Optional[Dict[str, Any]] = None):
        if mode not in STAMP_MODES:
            raise ValueError(f'stamp_mode must be one of {STAMP_MODES}')
        if mode == 'contributed' and not contributor:
            raise ValueError("stamp_mode 'contributed' needs the contributor's user id")
        if mode == 'machine' and not (detail or {}).get(JOB_DETAIL_KEY):
            raise ValueError("stamp_mode 'machine' needs the job's id in detail")
        self.mode = mode
        self.source = source
        self.contributor = contributor
        self.detail = dict(detail) if detail else None
        # A confirmation is the approver's under either button: a reviewed
        # approver's, approved as unverified, still confirms as a
        # contributor's does.
        self.policy = WriterPolicy(contributor if mode in ('contributed', 'unverified') else None)

    @property
    def human(self) -> bool:
        return self.mode == 'human'

    @property
    def contributed(self) -> bool:
        return self.mode == 'contributed'

    @property
    def machine(self) -> bool:
        return self.mode == 'machine'

    @property
    def unverified(self) -> bool:
        return self.mode == 'unverified'

    @property
    def reviewed(self) -> bool:
        """The approver's work is reviewed: their confirmation makes a
        machine proposal their contribution and leaves contributors' work."""
        return self.mode in ('contributed', 'unverified') and bool(self.contributor)

    def stamp(self) -> Dict[str, Any]:
        if self.human:
            return {}
        if self.machine or self.unverified:
            return stamp_inferred(self.source, detail=self.detail)
        return self.policy.adopt_stamp(self.source, self.detail)

    def restamp(self) -> Dict[str, Any]:
        # Every key goes: what an earlier producer recorded (its detail, its
        # probability) describes a value this write replaces.
        return {**CLEAR_PROV, **self.stamp()}

    def edit_stamp(self, metadata) -> Optional[Dict[str, Any]]:
        """What a structural change the plan makes (a type) patches
        onto the entity, or None: the editor's rule, the approver's
        ``WriterPolicy.edit_stamp`` (a verifier's approval confirms machine or
        contributed work and leaves a person's alone, a contributor's makes it
        their contribution). "Approve as unverified" is about the values the
        assistant proposes, and a structural change is no value, so it writes
        nothing. A machine writer (a job) restamps only what is already
        unchecked machine work and writes nothing on anything else, so a
        person's or a checked entity never becomes the job's
        (:meth:`_machine_only`)."""
        if self.machine:
            return self._machine_only(metadata)
        if self.unverified:
            return None
        return self.policy.edit_stamp(metadata)

    def _machine_only(self, metadata) -> Optional[Dict[str, Any]]:
        """The approval's own stamp on an entity that is unchecked machine
        work, and None on anything else: a person's, a contributor's or a
        checked entity is left as it is."""
        return self.restamp() if prov_state(metadata or {}) == MACHINE else None

    def value_edit_stamp(self, metadata, changes: bool, value=None,
                         probs_key: str = VALUE_PROBS_KEY) -> Optional[Dict[str, Any]]:
        """What a person's change of a value carried by the plan (a respelling
        carried into a form) patches onto the entity: the editor's
        rule (``WriterPolicy.value_edit_stamp``), as Bulk Edit stamps it, so a
        verifier's change makes the value theirs and a contributor's marks it
        contributed. "Approve as unverified" and a machine writer (a job)
        stamp it as the assistant's own value only where it is already
        unchecked machine work, and write nothing on anything else, so a
        person's form or segment is never made machine work
        (:meth:`_machine_only`)."""
        if self.machine or self.unverified:
            return self._machine_only(metadata)
        return self.policy.value_edit_stamp(metadata, changes=changes, value=value, probs_key=probs_key)

    def reshape_stamp(self, metadata) -> Optional[Dict[str, Any]]:
        """What a split or merge of a word or sentence patches onto it, or
        None: the editor's rule (``WriterPolicy.reshape_stamp``). A token
        with no mark gets nothing, from any approval, and a marked one the
        approver's edit stamp. "Approve as unverified" never confirms, and a
        machine writer's reshape writes nothing: under both a marked token
        keeps its mark, the pieces of a split the mark they held and a
        merge's survivor the mark of the input that most needs review
        (ruled 2026-12-11, REV-PROVFIX R2-M1)."""
        if self.machine or self.unverified:
            return None
        return self.policy.reshape_stamp(metadata)

    def reshape_patch(self, held, inherited=None) -> Optional[Dict[str, Any]]:
        """The patch for a word or sentence a split leaves (both halves, the
        new one holding the provenance the server copied onto it) or a merge
        keeps: ``held`` is its provenance as read, ``inherited`` the
        provenance a merge settles on (``surviving_provenance`` of every
        input)."""
        return survivor_patch(held or {}, inherited or {}, self.reshape_stamp)

    def confirm(self, contributed_work: bool) -> Optional[Dict[str, Any]]:
        """What a confirmation patches onto one piece awaiting review, or None
        when this approval leaves it alone. ``contributed_work`` says the piece
        is a contributor's unreviewed work rather than machine output.

        The editor's rule (``WriterPolicy.confirm_stamp``): a contributor
        accepting a machine proposal makes it their own contribution, never a
        verification, and a contributor reviews no one's work, theirs or
        another contributor's. Any other approval confirms it. The policy
        says whether the piece is this writer's to review
        (``reviewable_state``) and what its confirm merges
        (``confirm_fragment``). A machine writer reviews nothing. An approval
        as unverified confirms as the approver confirms, in a mixed plan too
        (the lead's decision of 2026-11-12: the person asked for it, and
        "unverified" is the stamp on what the assistant writes). The owner's
        ruling of 2026-11-18 covers only the single Approve on a plan in which
        nothing can be marked verified or unverified."""
        if self.machine:
            return None
        if self.human:
            return dict(CONFIRM)
        if not self.policy.reviewable_state(CONTRIBUTED_STATE if contributed_work else MACHINE):
            return None
        return self.policy.confirm_fragment()


def held_of(metadatas, merge: bool = False) -> dict:
    """The provenance of the words or sentences a split (one) or a merge
    (each, the survivor first) reshapes, as read, under ``held``: what the
    executor stamps by (``Stamps.reshape_patch``). Nothing when none carries
    any, since an unmarked token's reshape writes nothing."""
    held = [provenance_of(m) for m in metadatas]
    if not any(held):
        return {}
    return {'held': held if merge else held[0]}


def confirm_preview(machine: int, theirs: int) -> str:
    """What a staged confirmation will do when the requester's work is
    reviewed, for the tool's answer: their approval makes the machine's
    annotations their own contribution and leaves contributors' work for a
    reviewer (``Stamps.confirm``)."""
    bits = []
    if machine:
        bits.append(f'{machine} machine annotation{"s" if machine != 1 else ""} will become your contribution')
    if theirs:
        bits.append(f'{theirs} contributor\'s annotation{"s" if theirs != 1 else ""} '
                    f'{"are" if theirs != 1 else "is"} left for a reviewer')
    return ', '.join(bits) + '. Your work is reviewed in this project, so nothing is marked verified.'


class ConfirmRows:
    """Which card rows of confirmations wrote something under this approval.
    A contributor's approval leaves another contributor's work alone, so a row
    of only that wrote nothing, and the card must not show it as applied."""

    def __init__(self):
        self.written: Dict[Any, int] = {}

    def add(self, op: Dict[str, Any], n: int) -> None:
        row = op.get(ROW)
        if row is not None:
            self.written[row] = self.written.get(row, 0) + n

    def unwritten(self) -> List[Any]:
        return sorted(r for r, n in self.written.items() if not n)


def confirm_note(accepted: int, left: int) -> Optional[str]:
    """The applied note of a contributor's approval of confirmations: how many
    became their own contribution and how many were left for a reviewer.
    None when there were none."""
    if not accepted and not left:
        return None
    bits = []
    if accepted:
        bits.append(f'{accepted} annotation{"s" if accepted != 1 else ""} accepted as your contribution')
    if left:
        bits.append(f'{left} contributor\'s annotation{"s" if left != 1 else ""} left for a reviewer')
    return ', '.join(bits)


# --- storing a large plan ---------------------------------------------------------
#
# A plan lives in the conversation record, which has a budget (see
# :mod:`.conversation`) and a hard cap on the server. One op per span costs
# about 600 bytes stored (the op, its label, and its row on the card), so a
# plan over one long document was several megabytes and the save was refused
# after the model had already announced the plan. Ops of one kind that differ
# only in what they name are stored as ONE op carrying the id lists, and
# expanded again when the plan is applied. The card shows such a group as one
# row, with the count in its label.

COMPACT_ABOVE = 12  # a group larger than this is stored as one op

# The keys an op carries for people or for a rule's digest (core.rules
# AS_FOUND, FOUND_ON) rather than for the write. Two ops that differ only in
# these are the same change, so they never keep ops apart.
PRESENTATION_KEYS = ('label', 'change_at', 'as_found', 'found_on')

# The key a change carries on the card's copy of a plan once it is known to
# replace a person's work (``core.work.FLAG``), named here too so folding
# does not import the module that counts it.
REPLACES_WORK = 'replaces_work'


def labelled(place: str, change: str) -> Dict[str, Any]:
    """An op's ``label`` (``<place>: <change>``) and ``change_at``, where in
    it the change starts. A reader wanting the change alone asks
    :func:`change_of`, never splits the label: a document name may itself
    hold ``": "``. With no place the label is the change."""
    if not place:
        return {'label': change, 'change_at': 0}
    return {'label': f'{place}: {change}', 'change_at': len(place) + 2}


def change_of(op: Dict[str, Any]) -> Optional[str]:
    """The change an op's label describes, without its location, or None when
    the op was not built by :func:`labelled`."""
    at = op.get('change_at')
    label = op.get('label')
    if not isinstance(at, int) or not isinstance(label, str) or not 0 <= at <= len(label):
        return None
    return label[at:]


def by_document(names: List[str], limit: int = 0) -> str:
    """How many changes land in each document, largest first: one name per
    change, so the counts are exact. ``'In 2 documents: "A" 12, "B" 8.'``,
    and past ``limit`` names ``'…, and 3 more documents (5 changes).'``."""
    from .limits import BY_DOCUMENT_LINES
    limit = limit or BY_DOCUMENT_LINES
    counts: Dict[str, int] = {}
    for name in names:
        counts[name] = counts.get(name, 0) + 1
    if not counts:
        return ''
    ranked = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    from .bidi import plain_quote
    shown = ', '.join(f'{plain_quote(name)} {n}' for name, n in ranked[:limit])
    rest = ranked[limit:]
    more = ''
    if rest:
        left = sum(n for _, n in rest)
        more = (f', and {len(rest)} more document{"s" if len(rest) != 1 else ""} '
                f'({left} change{"s" if left != 1 else ""})')
    k = len(counts)
    return f'In {k} document{"s" if k != 1 else ""}: {shown}{more}.'


def _hashable(v: Any):
    return json.dumps(v, sort_keys=True, ensure_ascii=False, default=str)


def compact_ops(ops: List[Dict[str, Any]], spec: Dict[str, Dict[str, Any]]) -> List[Dict[str, Any]]:
    """``spec`` maps an op kind to ``{'each': keys, 'label': fn}``: ``each``
    are the keys that vary per member, and ops of that kind equal in EVERY
    other key (the :data:`PRESENTATION_KEYS` aside) form a group, so a key the spec did not
    foresee keeps an op out of a group rather than being dropped from it.
    ``label(first, members)`` writes the group's line. A group at or under
    :data:`COMPACT_ABOVE` is left as it is. Order is the order of first
    appearance.

    A change flagged as replacing a person's work (``replaces_work``, see
    core/work.py) folds only with other flagged changes, never with free
    ones (Luke, 2026-10-08, revising "never folded"), and such a group carries
    how many of a person's things its members replace, so the card states the
    count and always shows the row."""
    groups: Dict[tuple, List[int]] = {}
    for i, op in enumerate(ops):
        s = spec.get(op.get('kind'))
        if s is None:
            continue
        each = set(s['each'])
        key = tuple(sorted((k, _hashable(v)) for k, v in op.items()
                           if k not in each and k not in PRESENTATION_KEYS and k != REPLACES_WORK))
        groups.setdefault(key + (('flagged', bool(op.get(REPLACES_WORK))),), []).append(i)
    replaced: Dict[int, Dict[str, Any]] = {}
    dropped: set = set()
    for key, members in groups.items():
        if len(members) <= COMPACT_ABOVE:
            continue
        first = ops[members[0]]
        s = spec[first['kind']]
        each = list(s['each'])
        group = {k: v for k, v in first.items() if k not in each and k not in PRESENTATION_KEYS}
        group.update({'items': {k: [ops[i].get(k) for i in members] for k in each},
                      'count': len(members), 'compact': True})
        flagged = sum(int(ops[i].get(REPLACES_WORK) or 0) for i in members)
        if flagged:
            group[REPLACES_WORK] = flagged
        # The line is a string, or what `labelled` returns for one.
        line = s['label'](first, [ops[i] for i in members])
        group.update(line if isinstance(line, dict) else {'label': line})
        replaced[members[0]] = group
        dropped.update(members[1:])
    out = []
    for i, op in enumerate(ops):
        if i in replaced:
            out.append(replaced[i])
        elif i not in dropped:
            out.append(op)
    return out


def expand_ops(ops: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The per-item ops a stored plan stands for. An op that was never
    compacted comes back as it is."""
    out = []
    for op in ops:
        if not op.get('compact'):
            out.append(op)
            continue
        items = op.get('items') or {}
        fixed = {k: v for k, v in op.items() if k not in ('items', 'count', 'compact')}
        for i in range(int(op.get('count') or 0)):
            # A member of a card row knows which, so a plan that stops partway
            # can count the row's changes that were written.
            out.append({**fixed, **{k: vals[i] for k, vals in items.items()},
                        **({MEMBER: i} if ROW in fixed else {})})
    return out


# --- the two appliers that are the same wherever they run -------------------------
# A ``ctx`` here is the app's own execution context: it carries the client, the
# batcher ``b``, and the list of restores to run after the batches.

ANCHOR_LABEL_MAX = 200  # the server's ceiling on a comment's caption, in code points


def _extends(ch: str) -> bool:
    """Whether ``ch`` belongs to the character before it: a combining mark,
    a zero-width joiner, a variation selector, a skin tone or an emoji tag."""
    o = ord(ch)
    return (unicodedata.category(ch).startswith('M') or o == 0x200D or 0xFE00 <= o <= 0xFE0F
            or 0x1F3FB <= o <= 0x1F3FF or 0xE0020 <= o <= 0xE007F or 0xE0100 <= o <= 0xE01EF)


def clip_caption(text: str, limit: int = ANCHOR_LABEL_MAX) -> str:
    """``text`` cut to at most ``limit`` code points, backing off so the cut
    does not fall inside a character a person sees as one, as the editor's
    clipText does. A single such character longer than ``limit`` is cut by
    code point."""
    if len(text) <= limit:
        return text
    cut = limit
    while cut > 0 and (_extends(text[cut]) or text[cut - 1] == '\u200d'):
        cut -= 1
    # A flag is a pair of regional indicators: never keep half of one.
    ri = lambda c: 0x1F1E6 <= ord(c) <= 0x1F1FF  # noqa: E731
    if cut > 0 and ri(text[cut]):
        run = 0
        while run < cut and ri(text[cut - 1 - run]):
            run += 1
        cut -= run % 2
    return text[:cut] if cut > 0 else text[:limit]


def character_start(text: str, i: int) -> int:
    """``i`` moved back to the start of the character a person sees there,
    so a cut from it never begins with a combining mark or the second half
    of a joined emoji (:func:`clip_caption` from the other side)."""
    while 0 < i < len(text) and (_extends(text[i]) or text[i - 1] == '\u200d'):
        i -= 1
    return i


def apply_add_comment(ctx, op) -> int:
    """A comment, unaudited like every comment and under the requester's name.
    The caption is shortened to the server's ceiling here, for every app."""
    label = clip_caption((op.get('anchor_label') or '').strip()).strip() or None
    ctx.b.add(lambda batch, o=op: batch.comments.create(o['entity_type'], o['entity_id'], o['body'],
                                                        anchor_label=label, id=ctx.b.new_id()))
    return 1


def apply_restore_document(ctx, op) -> int:
    """A restore runs after the batches: it is the server's own operation."""
    ctx.restores.append(op)
    return 1


class Resolution:
    """What the scopes of one plan resolve with: the client, the project, and
    the documents read so far, so two scopes over one document read it once.

    ``load`` is the app's document reader, because that is the one thing about
    reading a document that is the app's.
    """

    def __init__(self, client, project, load):
        self.client = client
        self.project = project
        self._load = load
        self._docs: Dict[str, Any] = {}

    def document(self, document_id: str):
        if document_id not in self._docs:
            self._docs[document_id] = self._load(self.client, self.project, document_id)
        return self._docs[document_id]


def docs_of_op(op: Dict[str, Any]) -> set:
    """The documents an op reaches: one, a list it carries, or every document a
    corpus-wide change matched. Every guard that reasons about what a plan
    touches asks this, the tools' as well as the executor's, so the two cannot
    drift into disagreeing about what an op reaches."""
    out = set()
    if op.get('document_id'):
        out.add(op['document_id'])
    out.update(op.get('document_ids') or [])
    out.update(op.get('documents') or [])
    return out


# --- holding the documents a plan writes ----------------------------------------
#
# A plan is applied in several requests: an app's executor needs the ids one
# batch mints before it can write what hangs off them. Between two of them the
# document is half written, and whoever opens it then sees the half. An editor
# that repairs on open can take what the first batch made for what an
# interrupted edit left and delete it, and the plan's next batch then fails on
# an id that is gone. A person's edit can land in the same gap. So an approval
# holds the lock on every document it writes, from the staleness check to the
# last write, as every multi-request writer does.

logger = logging.getLogger(__name__)

#: The attribute a client carries while a plan holds several documents: which
#: ones, each at its own version (see :func:`holding`).
HELD_DOCUMENTS = 'plan_held_documents'


class DocumentsBusy(Exception):
    """A document the plan writes could not be locked, so nothing was
    written. ``document_id`` names it. ``cause`` is None when another user
    holds it, else the failure the request met."""

    def __init__(self, document_id: str, cause: Optional[BaseException] = None):
        super().__init__(document_id)
        self.document_id = document_id
        self.cause = cause


class PlanOutOfDate(ValueError):
    """Something the plan names outside its documents is gone since it was
    made (a record the plan links to or changes, deleted or folded into
    another), so no version the staleness check reads has moved. Raised
    before anything is written, and settled like a stale document: the card
    stops offering Approve and the model is told to plan again. ``reasons``
    are sentences for the user, one per thing gone. ``then`` is what the
    user is told to do next, when planning again cannot simply redo it.
    ``replan``: what the plan names changed after it was made, so a new plan
    may be asked for at once. False for a refusal that is not an edit (a
    record linked where the assistant cannot see, one it could not read)."""

    def __init__(self, reasons: List[str], then: Optional[str] = None, replan: bool = True):
        super().__init__('; '.join(reasons))
        self.reasons = list(reasons)
        self.then = then
        self.replan = replan


class ScopeMoved(Exception):
    """A change the plan stored as a scope, found again at approval, reaches
    other documents than it did when the plan was made. ``gained`` are the
    ids it reaches now and did not, ``lost`` the ones it no longer reaches.
    Raised before anything is written.

    A document it now reaches was never pinned, checked for staleness or
    locked, and its change was not on the card the user approved. One it no
    longer reaches means the card's count is wrong."""

    def __init__(self, gained: List[str], lost: List[str]):
        super().__init__(f'reaches {gained} it did not and no longer reaches {lost}')
        self.gained = gained
        self.lost = lost


def check_reach(op: Dict[str, Any], resolved: Iterable[Dict[str, Any]], doc_of) -> None:
    """Refuse a scope whose resolved changes reach other documents than the
    ``documents`` it recorded when it was staged. ``doc_of(change)`` is the
    document a resolved change writes to, or None for one outside any
    document. A scope that recorded no set names its one document itself,
    and cannot reach another."""
    recorded = op.get('documents')
    if recorded is None:
        return
    recorded = set(recorded)
    now = {doc_of(o) for o in resolved} - {None}
    if now != recorded:
        raise ScopeMoved(sorted(now - recorded), sorted(recorded - now))


def documents_to_lock(ops: List[Dict[str, Any]], documents: Iterable[Dict[str, Any]] = (),
                      exclude: Iterable[str] = ()) -> List[str]:
    """The documents an approved plan writes, in one order for every caller:
    every document the plan was pinned to and every one an op names, less
    those reached by a kind in ``exclude``, which another service carries out
    under a lock of its own (holding that document would refuse it)."""
    ops = expand_ops(ops)
    exclude = set(exclude)
    ids = {d.get('id') for d in documents or () if isinstance(d, dict)}
    for op in ops:
        ids |= docs_of_op(op)
    for op in ops:
        if op.get('kind') in exclude:
            ids -= docs_of_op(op)
    ids.discard(None)
    return sorted(ids)


@contextmanager
def holding(client, document_ids: Iterable[str]):
    """Hold the lock on each of ``document_ids`` for the block, released on
    the way out however it ends. Raises :class:`DocumentsBusy` before the block
    runs when one of them cannot be locked, releasing what it took. A document
    that is gone or unreadable (403, 404) is passed over: nothing can be
    written to it, and the staleness check inside the block names it.

    Each is ``client.documents.locked``, renewed on a beat while the block
    runs, and a write after a lock lapsed is refused (``DocumentLockLost``).
    A block that ran to its end made every write before any lapse, so a lapse
    found only on the way out is logged rather than raised over a plan that
    was applied.

    Each document is held at the version it has once locked, and the plan's
    writes carry it, so a batch of the plan's that lands after the apply gave
    up on it is refused over an edit made since. One document is the client's
    strict mode. Over several, strict mode names one document at a time: the
    executor's :class:`Batcher` points it at the document each write is for
    (``Batcher.writing_for``), which the client keeps in ``HELD_DOCUMENTS``
    for the block."""
    document_ids = list(document_ids)
    finished = False
    try:
        with ExitStack() as stack:
            held = []
            for did in document_ids:
                try:
                    stack.enter_context(locked_for_writes(client, did))
                    held.append(did)
                except PlaidAPIError as e:
                    status = getattr(e, 'status', 0)
                    if status in (403, 404):
                        continue
                    raise DocumentsBusy(did, None if status == 423 else e) from e
            if len(held) > 1:
                # Each `locked_for_writes` put strict mode on its own document
                # and puts back what it found on the way out. In between, no
                # write is stamped until the batcher names its document.
                client.strict_mode_document_id = None
                setattr(client, HELD_DOCUMENTS, frozenset(held))
                stack.callback(setattr, client, HELD_DOCUMENTS, None)
            yield
            finished = True
    except DocumentLockLost as e:
        if not finished:
            raise
        logger.warning('The lock on document %s lapsed after the last write: %s', e.document_id, e)


# --- the plan, as the model reads it -------------------------------------------
# A plan is a list of labelled changes nobody has agreed to yet, so the model
# needs to see it and throw it away. None of that depends on what the changes
# are, so it is written once here. An app whose plan carries more than `ops`
# (entries created alongside it, say) overrides what it has to and calls back
# here. A plan is never changed after the turn that staged it (Luke
# 2026-10-17): a later message plans again, and its plan replaces the card.

#: How many of the plan's entries plan_status lists.
PLAN_STATUS_LINES = 200


#: How much of a waiting plan's summary the model is shown.
WAITING_SUMMARY_MAX = 160


def _waiting_row(change: Dict[str, Any]) -> str:
    """One row of a waiting card as plan_status lists it: its label, and a
    rule's tool and arguments, which are what staging it again takes."""
    rule = change.get('rule') if isinstance(change.get('rule'), dict) else None
    if rule is None:
        return str(change.get('label') or '')
    args = json.dumps(rule.get('args') or {}, ensure_ascii=False, sort_keys=True, default=str)
    return f'{change.get("label") or ""} ({rule.get("tool")} {args})'


def waiting_plan(display: Iterable[Any]) -> Optional[Dict[str, Any]]:
    """The plan an earlier message staged that is still waiting on its card,
    as ``{'count', 'summary', 'rows'}``, or None. The test is the one a new
    plan's turn uses to mark it replaced (`conversation.replace_undecided`):
    a plan with no status. ``rows`` are its card's rows as plan_status lists
    them."""
    waiting = [d for d in display or () if isinstance(d, dict) and isinstance(d.get('plan'), dict)
               and d.get('status') is None]
    if not waiting:
        return None
    plan = waiting[-1]['plan']
    count = plan.get('proposed_count')
    if not isinstance(count, int):
        count = len(plan.get('changes') or plan.get('ops') or [])
    summary = str(plan.get('summary') or '').strip()
    if len(summary) > WAITING_SUMMARY_MAX:
        summary = summary[:WAITING_SUMMARY_MAX - 1].rstrip() + '…'
    rows = [_waiting_row(c) for c in plan.get('changes') or () if isinstance(c, dict)]
    return {'count': count, 'summary': summary, 'rows': rows}


def waiting_phrase(waiting: Dict[str, Any], the: str = 'the') -> str:
    """"the plan of 114 changes (its summary) from your earlier message"."""
    n = waiting['count']
    summary = f' ({waiting["summary"]})' if waiting.get('summary') else ''
    return f'{the} plan of {n} change{"s" if n != 1 else ""}{summary} from your earlier message'


def plan_line(ws) -> str:
    """The one fixed line every tool result of a turn ends with: what this
    turn's plan holds, as the card counts it, or that it holds nothing.

    A reply once told the user "The plan card holds three changes" in a turn
    that had staged nothing: the model had read two documents, decided the
    values in its reasoning, and written the reply the prompt scripted
    (bench glm53-stretch-2, the stretch task's rep 1). Nothing it
    had been shown said what the plan held. Now every result does, and the
    prompt's reply rule reports the plan from it (owner, 2026-11-12: the
    prompt and what the tools tell the model, not a check of the reply).
    A turn that drafted a job card says so in the same line."""
    card = getattr(ws, 'job_card', None)
    if card is not None:
        return f'[Plan of this turn: a job card, {card["summary"]}.]'
    held = held_changes(ws)
    if held:
        return f'[Plan of this turn: {held} change{"s" if held != 1 else ""}.]'
    waiting = getattr(ws, 'waiting', None)
    if waiting:
        return (f'[Plan of this turn: nothing staged. {waiting_phrase(waiting, "The")} still waits on its '
                'card.]')
    return '[Plan of this turn: nothing staged.]'


def keep_waiting() -> str:
    """How to keep a waiting plan's changes once this turn has staged."""
    return ('To keep those changes, discard_plan and ask the user to approve that plan first, or plan them again '
            'in this turn.')


def _numbered(rows: List[str]) -> List[str]:
    out = [f'  {i}. {row}' for i, row in enumerate(rows[:PLAN_STATUS_LINES], start=1)]
    if len(rows) > PLAN_STATUS_LINES:
        out.append(f'  ... {len(rows) - PLAN_STATUS_LINES} more')
    return out


def plan_status(ws) -> str:
    """The plan's entries, each as the card will show it
    (``ws.plan_view()``).

    Each turn stages a plan of its own, which replaces the one still waiting
    from an earlier message, so that one is named too: a model told only
    "nothing is planned" said the waiting card was cleared, and one that
    added 19 changes told the user the card held the 114 before them as well
    (2026-10-12 survey). With nothing staged, the waiting card's rows are
    listed, read only, so the model can plan a corrected version in full."""
    waiting = getattr(ws, 'waiting', None)
    card = getattr(ws, 'job_card', None)
    if card is not None:
        return f'This turn drafted a job card ({card["summary"]}) and plans no changes beside it.'
    if not ws.ops:
        if waiting:
            return '\n'.join([f'Nothing is planned in this turn. {waiting_phrase(waiting, "The")} is still waiting '
                              'on its card for the user to approve or discard. Staging anything now replaces it. '
                              "Its changes, not part of this turn's plan:"] + _numbered(waiting.get('rows') or []))
        return 'Nothing is planned yet.'
    ops = ws.plan_view()
    n = len(ops)
    held, kept = plan_changes(ops), kept_values(ops)
    if not held and kept:
        # Only values kept out of a change that now finds nothing else.
        top = (f'No planned changes: the plan only keeps {_n(kept, "value", "values")} as '
                f'{"it is" if kept == 1 else "they are"}, and approval writes nothing. Its entries:')
    else:
        entries = '' if n == held + kept else f' in {_n(n, "numbered entry", "numbered entries")}'
        # A job's piece has no one who approves (REV D8): its result line
        # says what is applied and what is only proposed.
        top = f'{held_phrase(ops)}{entries}' + next_step(
            ws, ' (nothing is written until the user approves them as one plan):', ':')
    out = [top] + _numbered([op.get('label') + (f' ({op["ref"]})' if op.get('ref') else '') for op in ops])
    if waiting:
        out.append(f'This plan replaces {waiting_phrase(waiting)}: only what is listed here can be approved. '
                   + keep_waiting())
    return '\n'.join(out)


def discard_plan(ws) -> str:
    if getattr(ws, 'job_card', None) is not None:
        # The turn's proposal is a job card: it goes as a plan would.
        ws.job_card = None
        return 'Discarded the job card.'
    n = len(ws.ops)
    held = held_phrase(ws.plan_view()) if n else ''
    ws.ops.clear()
    ws.after_discard()
    # The waiting card is replaced again by whatever is staged next.
    ws.reported_waiting = False
    said = f'Discarded {held}.' if n else 'Nothing was planned.'
    waiting = getattr(ws, 'waiting', None)
    if waiting:
        said = said if n else 'Nothing was planned in this turn.'
        # Only the user discards a card (2026-10-12 survey: "the plan was
        # cleared" while it could still be approved). The next step is said
        # too: a model that read "only the user can discard it" as "the card
        # is safe" staged again and looped (2026-10-13 survey).
        said += (f' {waiting_phrase(waiting, "The")} is still waiting on its card: only the user can '
                 'discard it there. Staging anything in this turn replaces it.')
    return said
