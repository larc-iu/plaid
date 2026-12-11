"""The conversation record: how a chat with the assistant is stored.

A conversation lives in the user's private key/value store on the Plaid
server (``client.user_data``), private to that user and following them
across devices, under two keys per conversation. ``<app>`` is the app's own
short tag, so one user's assistants never read each other's conversations:

``<app>:assistant:<project>:meta:<id>``
    A small sidebar entry: title, timestamps, which assistant answers, how
    many turns, and ``pending`` while work is under way (the request id, so
    a browser that comes back can rejoin it).
``<app>:assistant:<project>:conv:<id>``
    The transcript the model sees (``messages``: OpenAI-shaped, tool calls
    and results included, so a later turn builds on what an earlier one
    read) and what the person sees (``display``: user, assistant, and error
    items, an assistant item carrying its plan, citations, and trace).

The service is the record's only writer. The page sends requests (a
message, a retry, an approval, a discard, a file, a rename, a delete, a
hold on the conversation) and reads. The service appends the user's message
itself, runs the turn, and writes the reply back before reporting the
request done, so the answer lands whether or not anyone is still watching
the request's stream.

The sidebar entry also says which tab may act on the conversation
(``holder: {tab, at}``, stamped by the service's clock) and how much the
transcript weighs as the server counts it (``size: {bytes, cap}``).

Keys are snake_case here and camelCase in the browser. The clients recase
them on the wire, so both sides read one record.
"""

import copy
import json
import sys
import time
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from plaid_client.http import PlaidAPIError

from .limits import PRUNED_REPLY_KEPT_CHARS, PRUNED_REPLY_OVER_CHARS
from .plan import changes_of, expand_ops
from .trace import summarize_steps

# What one stored record may weigh, when the server does not say. A turn's
# tool results are almost all of a conversation's weight and the part it can
# spare: the reply that drew conclusions from them stays, and so does every
# question and every plan. Past the budget the oldest tool results are
# dropped, in order, until it fits.
#
# This is a budget in BYTES. The record's real cap is the server's, which it
# publishes (`record_budget`), and this is the fallback for a server that does
# not. It is also what the model TRANSCRIPT is held to when the model's window
# is not known: when the server's cap was 1MB the cap bounded the transcript
# as well, and at the 5MB default or whatever an operator raises it to
# (`[user_data] max_value_mb`) it no longer does. With the window known the transcript
# is held to a share of it in tokens instead (`prune`'s ``transcript``).
CONVERSATION_BUDGET = 700_000
# The share of the server's cap the service fills, leaving room for its own
# small writes after a turn (a settle note, a discard's note, the line that
# stands in for an answer the record could not take). It appends the next
# message itself and prunes to make room for it, so a large cap needs little.
RECORD_HEADROOM = 0.9
RECORD_HEADROOM_LARGE = 0.97
# The cap from which the larger share is used.
LARGE_CAP = 2_000_000
# What a message may weigh before a record counted full refuses it outright
# (plaid-ui usage.js MESSAGE_ROOM): past it, a refused message is said to be
# too long for the room left rather than the conversation full.
MESSAGE_ROOM = 16 * 1024
DROPPED = '[This result was dropped to keep the conversation within its size limit.]'
#: What an old tool call's arguments become when the transcript is over its
#: limit with every old tool result dropped (`prune`). It is a JSON object,
#: since a provider parses every call's arguments and refuses a transcript
#: where one does not parse. It names no argument any tool takes and says it
#: is not a call to copy, because a model reads its own earlier calls as
#: examples of how to call a tool.
ARGUMENTS_DROPPED = json.dumps(
    {'dropped': '[The arguments of this earlier call were dropped to keep the conversation within its size '
                'limit. This is not a way to call the tool.]'})
#: What ends an old reply cut to its opening (`prune`, `PRUNED_REPLY_KEPT_CHARS`).
REPLY_CUT = '[The rest of this reply was dropped to keep the conversation within its size limit.]'
#: The kinds of value stored beside a conversation, under
#: ``<app>:assistant:<project>:<kind>:<conv>:``: attached and fetched files,
#: each model call's round and the instructions (core/rounds.py).
BESIDE = ('file', 'round', 'prompt')
TITLE_MAX = 60


# How long a read or a write of the record waits out a server that is away,
# in seconds: restarting (a proxy's 502, 503 or 504) or not answering at all.
# A turn that ends while the server restarts is minutes of work, and its
# answer is written only here: a save that gave up at once lost it although
# the server was back fifteen seconds later.
SERVER_AWAY_S = 120
_AWAY = (None, 0, 502, 503, 504)
_pause = time.sleep


def _patiently(call, stop: Callable[[], bool] = lambda: False):
    """``call()``, tried again while the server is away, up to
    :data:`SERVER_AWAY_S`, or until ``stop()`` says to give up. Any other
    refusal is raised at once. A put replaces the whole value, so sending it
    again stores what sending it once does."""
    waited, delay = 0.0, 1.0
    while True:
        try:
            return call()
        except PlaidAPIError as e:
            if e.status not in _AWAY or waited >= SERVER_AWAY_S or stop():
                raise
        _pause(delay)
        waited += delay
        delay = min(delay * 2, 15.0)


def conv_key(app: str, project_id: str, conv_id: str) -> str:
    return f'{app}:assistant:{project_id}:conv:{conv_id}'


def meta_key(app: str, project_id: str, conv_id: str) -> str:
    return f'{app}:assistant:{project_id}:meta:{conv_id}'


def now_iso(at: Optional[datetime] = None) -> str:
    """``at`` (now by default) as the record writes every time: UTC, to the
    millisecond, with a ``Z``, the same string a browser's
    ``Date.toISOString`` gives (plaid-ui ``itemTime``)."""
    at = at or datetime.now(timezone.utc)
    return at.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


class MissingConversation(Exception):
    """No record under the conversation's keys (never saved, or deleted)."""


class RecordMoved(Exception):
    """The record kept changing under a write that was made again on it each
    time, more times than :data:`WRITE_TRIES`."""


# How many times a write of the record is made again on what is stored when
# another writer's write landed first (a 409 on the version it was made from).
# Each try reads the record again, so only a writer racing every one of them
# runs out.
WRITE_TRIES = 8


def _moved(e: PlaidAPIError) -> bool:
    return e.status == 409


class ConversationStore:
    """Read and write one user's conversations on a project, under one app's
    key prefix.

    The service is the record's only writer, but more than one request (and
    more than one assistant process) may write it at once. A write names the version of the entry it was made from
    (``user_data.put(..., version=)``), so a write from a copy that another
    write overtook is refused (409) rather than putting back what was there
    before it. :meth:`write` then reads the record again and makes its change
    on what it finds. The store remembers, per conversation, the version and
    the value of each key as this request last read or wrote them."""

    def __init__(self, client, user_id: str, project_id: str, app: str):
        self.client = client
        self.user_id = user_id
        self.project_id = project_id
        self.app = app
        #: key -> (version, value) as last read or written here
        self._seen: Dict[str, Tuple[int, Any]] = {}

    def load(self, conv_id: str) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        """(conversation, meta). Raises :class:`MissingConversation`."""
        conv = self._get(conv_key(self.app, self.project_id, conv_id))
        meta = self._get(meta_key(self.app, self.project_id, conv_id))
        if conv is None or meta is None:
            raise MissingConversation(conv_id)
        return _record(conv), dict(meta)

    def meta(self, conv_id: str) -> Optional[Dict[str, Any]]:
        return self._get(meta_key(self.app, self.project_id, conv_id))

    def save(self, conv_id: str, conv: Dict[str, Any], meta: Dict[str, Any]) -> None:
        """The transcript first, then the sidebar entry: a reader takes the
        entry as the signal that the transcript is complete. Written whatever
        is stored, as a script or a test sets a record up. A turn writes with
        :meth:`write`."""
        self._put(conv_key(self.app, self.project_id, conv_id),
                  {'messages': conv['messages'], 'display': conv['display']})
        self._put(meta_key(self.app, self.project_id, conv_id), meta)

    def create(self, conv_id: str, conv: Dict[str, Any], meta: Dict[str, Any]) -> bool:
        """A new conversation: the transcript and then the sidebar entry, each
        written only when there is no entry under its key (version 0). False,
        writing nothing more, when the transcript's key is taken. The entry
        carries the transcript's ``size``."""
        ckey = conv_key(self.app, self.project_id, conv_id)
        value = {'messages': conv['messages'], 'display': compact_settled(conv['display'])}
        if not self._create(ckey, value):
            return False
        mkey = meta_key(self.app, self.project_id, conv_id)
        if not self._create(mkey, with_size(meta, value, value_cap(self.client))):
            raise RecordMoved(conv_id)
        return True

    def _create(self, key: str, value: Any) -> bool:
        """Put ``value`` under ``key`` only when there is nothing there.
        False when the key is taken, unless by this very value: a put whose
        answer was lost and that was sent again (`_patiently`) is refused as
        taken by its own first landing."""
        self._seen[key] = (0, None)
        try:
            self._put(key, value, guarded=True)
            return True
        except PlaidAPIError as e:
            if not _moved(e):
                raise
        self._forget(key)
        return self.read(key) == json.loads(json.dumps(value))

    def write_meta(self, conv_id: str, change: Callable[[Dict[str, Any]], Optional[Dict[str, Any]]]
                   ) -> Optional[Dict[str, Any]]:
        """Write the sidebar entry alone, ``change(entry as stored)``, made
        again on the stored one when another write landed first. The entry as
        written, or None when there is none (deleted) or ``change`` answers
        None."""
        mkey = meta_key(self.app, self.project_id, conv_id)
        self._forget(mkey)
        for _ in range(WRITE_TRIES):
            meta = self._latest(mkey)
            if not isinstance(meta, dict):
                return None
            new = change(dict(meta))
            if new is None:
                return None
            try:
                self._put(mkey, new, guarded=True)
                return new
            except PlaidAPIError as e:
                if not _moved(e):
                    raise
            self._forget(mkey)
        raise RecordMoved(conv_id)

    def delete(self, conv_id: str) -> None:
        """Every key of the conversation: its files, rounds and prompts first,
        then the transcript, then the sidebar entry last, so a delete cut
        short still lists and can be made again. A key already gone is
        skipped."""
        for key in self.beside_keys(conv_id) + [conv_key(self.app, self.project_id, conv_id),
                                               meta_key(self.app, self.project_id, conv_id)]:
            try:
                self.client.user_data.delete(self.user_id, key)
            except PlaidAPIError as e:
                if e.status != 404:
                    raise
            self._forget(key)

    def beside_keys(self, conv_id: str) -> List[str]:
        """The keys of every value stored beside the conversation: its file
        parts, its rounds and its prompts (`BESIDE`)."""
        out: List[str] = []
        for kind in BESIDE:
            prefix = f'{self.app}:assistant:{self.project_id}:{kind}:{conv_id}:'
            out += [e['key'] for e in (self.client.user_data.list(self.user_id, prefix=prefix, page_size=1000) or [])
                    if isinstance(e, dict) and e.get('key')]
        return out

    def write(self, conv_id: str, change: Callable[[Dict[str, Any]], Optional[Dict[str, Any]]],
              meta_of: Callable[[Dict[str, Any], Dict[str, Any]], Dict[str, Any]],
              request_id: Optional[str] = None) -> bool:
        """Write ``change`` of the conversation, made on the record as it is
        stored, and then the sidebar entry ``meta_of(conversation, meta as
        stored)``. False, writing nothing, when the conversation was deleted,
        when its pending marker names another request (the user moved on), or
        when ``change`` answers None. ``change`` answering the record it was
        given unchanged writes the sidebar entry alone.

        Each write names the version this request last read or wrote. When
        another write landed first (409) both keys are read again and
        ``change`` is made again on them, so ``change`` must find its own
        work already there (a lost answer to a write that landed is sent
        again and refused the same way) and leave it as it is. A sidebar
        entry refused that way is rebuilt from what is stored, over the
        transcript this request wrote. Raises :class:`RecordMoved` after
        :data:`WRITE_TRIES` refusals in a row. A transcript refused as too
        large (413) under a cap other than the one the server reports now
        (core restarted with another) is made once more, so ``change`` fits
        it to the cap there is."""
        ckey = conv_key(self.app, self.project_id, conv_id)
        mkey = meta_key(self.app, self.project_id, conv_id)
        # The sidebar entry is read afresh (it is small): it says whether the
        # user moved on while this request worked.
        self._forget(mkey)
        refitted = False
        wrote = False
        cap = None
        for _ in range(WRITE_TRIES):
            conv, meta = self._latest(ckey), self._latest(mkey)
            if not isinstance(conv, dict) or not isinstance(meta, dict) or not _owns(meta, request_id):
                return False
            current = _record(conv)
            new = change(current)
            if new is None:
                return False
            if new is not current:
                # Every settled plan as it is kept (`compact_plan`), as the
                # browser writes them too.
                new = {**new, 'display': compact_settled(new['display'])}
                cap = value_cap(self.client)
                try:
                    self._put(ckey, {'messages': new['messages'], 'display': new['display']},
                              guarded=True)
                    wrote = True
                except PlaidAPIError as e:
                    if e.status == 413 and not refitted and value_cap(self.client) != cap:
                        # The client read the cap again on the 413, and it is
                        # not the one ``change`` fitted the record to (core
                        # restarted with another): made once more, on it.
                        refitted = True
                        continue
                    if not _moved(e):
                        raise
                    self._forget(ckey, mkey)
                    continue
            break
        else:
            raise RecordMoved(conv_id)
        for _ in range(WRITE_TRIES):
            try:
                entry = meta_of(new, meta)
                # Made again on an entry another request marked since: written
                # only when it keeps that marker, never over it (REV-SW-1).
                if not _owns(meta, request_id) and _marker(entry) != _marker(meta):
                    return False
                if wrote:
                    entry = with_size(entry, new, cap)
                self._put(mkey, entry, guarded=True)
                return True
            except PlaidAPIError as e:
                if not _moved(e):
                    raise
            # Another writer wrote the entry since: built again on its entry,
            # and on the transcript as it now stands (it may hold that
            # writer's message too).
            self._forget(ckey, mkey)
            meta = self._latest(mkey)
            if not isinstance(meta, dict):
                return False
            stored = self._latest(ckey)
            if isinstance(stored, dict):
                new = _record(stored)
        raise RecordMoved(conv_id)

    def _latest(self, key: str) -> Any:
        """The value as this request last saw it, read when it has not."""
        if key not in self._seen:
            self.read(key)
        return self._seen.get(key, (0, None))[1]

    def _forget(self, *keys: str) -> None:
        for key in keys:
            self._seen.pop(key, None)

    def _put(self, key: str, value: Any, guarded: bool = False) -> None:
        """One value, sent again while the server is away (`_patiently`).
        Without this a lost answer to the transcript's put left the sidebar
        entry unwritten, and the turn read as unfinished although it was
        stored, so Retry asked the model the same question twice. And a turn
        that ended while the server restarted lost its answer.

        ``guarded`` names the version this request last read or wrote
        (0 when it saw no entry), so the write is refused (409) when another
        landed since. A write sent again after its answer was lost is refused
        the same way when the first one landed, and :meth:`write` finds its
        own change in the record."""
        version = self._seen.get(key, (0, None))[0] if guarded else None
        answer = _patiently(lambda: self.client.user_data.put(self.user_id, key, value, version=version))
        stored = (answer or {}).get('version') if isinstance(answer, dict) else None
        if isinstance(stored, int):
            self._seen[key] = (stored, json.loads(json.dumps(value)))
        else:
            self._forget(key)

    def read(self, key: str) -> Any:
        """One value under this user's keys, whatever JSON it is, or None when
        there is nothing there. Public because the conversation is not the only
        thing stored under its own prefix: the files attached to it are stored
        beside it (see :mod:`.files`), as plain strings rather than objects."""
        try:
            entry = _patiently(lambda: self.client.user_data.get(self.user_id, key))
        except PlaidAPIError as e:
            if e.status == 404:
                self._seen[key] = (0, None)
                return None
            raise
        value = (entry or {}).get('value')
        version = (entry or {}).get('version')
        if isinstance(version, int):
            self._seen[key] = (version, value)
        return value

    def _get(self, key: str) -> Optional[Dict[str, Any]]:
        value = self.read(key)
        return value if isinstance(value, dict) else None


def _record(conv: Dict[str, Any]) -> Dict[str, Any]:
    """A copy of a stored conversation for a caller to change: the store
    keeps the value as stored, which a change made in place must not touch
    (an approval writes the versions it holds onto its plan's documents)."""
    return copy.deepcopy({'messages': conv.get('messages') or [], 'display': conv.get('display') or []})


def _marker(meta: Dict[str, Any]) -> Optional[str]:
    """The request a sidebar entry's pending marker names, or None."""
    pending = meta.get('pending') if isinstance(meta, dict) else None
    return pending.get('request_id') if isinstance(pending, dict) else None


def _owns(meta: Optional[Dict[str, Any]], request_id: Optional[str]) -> bool:
    """Whether a request may write a conversation whose sidebar entry is
    ``meta``: it exists, and its pending marker names this request or none."""
    if not isinstance(meta, dict):
        return False
    pending = meta.get('pending') or {}
    marked = pending.get('request_id') if isinstance(pending, dict) else None
    return not marked or not request_id or marked == request_id


def pending_kept(prev: Optional[Dict[str, Any]], request_id: Optional[str],
                 pending: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    """The pending marker a write by ``request_id`` leaves: ``pending`` when
    it sets one, and when it clears its own (``pending`` None), the stored
    entry's ``prev`` when that names another request, which is the user's
    newer work and is kept."""
    if pending is not None:
        return pending
    marked = (prev or {}).get('pending') if isinstance(prev, dict) else None
    other = marked.get('request_id') if isinstance(marked, dict) else None
    return marked if other and other != request_id else None


# --- items ----------------------------------------------------------------------

# Every item of a conversation carries ``created_at``, when it was written
# (`now_iso`): a question when it was asked, a reply or an error when the turn
# ended. The browser stamps the items it writes the same way (plaid-ui
# ``itemTime``). A plan's own times stay where they were: its id dates its
# staging, ``settled_at`` its decision.

#: The most of a model call's unfinished text (an item's ``partial``) the
#: record keeps. A call that ran to its output cap wrote over 100,000
#: characters, much of it one sentence repeated, and the record is one value
#: under a cap (`record_budget`). The round beside the record keeps the text
#: to its own, larger budget (`rounds.fit`).
PARTIAL_MAX_CHARS = 12000


def cut_middle(text: str, keep: int) -> str:
    """``text`` with all but ``keep`` characters cut from its middle, and a
    line in their place saying how many went (the store's own wording,
    `rounds.fit`)."""
    front, back = text[:keep // 2], text[len(text) - keep // 2:] if keep // 2 else ''
    cut = len(text) - len(front) - len(back)
    return f'{front}\n[{cut} characters cut to fit the store]\n{back}'


def clipped(text: str, most: int = PARTIAL_MAX_CHARS) -> str:
    """``text`` held to ``most`` characters, cut from its middle (`cut_middle`)."""
    return text if len(text) <= most else cut_middle(text, most)


def user_item(text: str, **fields) -> Dict[str, Any]:
    """A message the user sent. ``fields`` are what it carries beside the
    text, given only when set: ``request_id`` (the request that recorded it,
    so a request sent again finds it), ``where``, ``files``, ``projects``,
    ``retry``."""
    item = {'kind': 'user', 'text': text, 'created_at': now_iso()}
    item.update({k: v for k, v in fields.items() if v})
    return item


def assistant_item(text: str, plan: Optional[Dict[str, Any]], citations: List[Dict[str, Any]],
                   steps: List[Dict[str, Any]], steps_summary: str, model: Optional[str],
                   usage: Optional[Dict[str, int]] = None,
                   context_note: str = '', version: Optional[str] = None,
                   service: Optional[str] = None, reply_round: Optional[str] = None,
                   reply_thought: bool = False, failed: bool = False,
                   partial: Optional[str] = None) -> Dict[str, Any]:
    """What the person sees of a reply. A step's own input and output are not
    repeated here: they are in the round the step names (core/rounds.py),
    stored beside the conversation. ``reply_round`` names the round of the
    model call that wrote the reply, when it was stored, and
    ``reply_thought`` says it holds the model's reasoning.

    ``usage`` is ``{sent, received, window, total}`` for the turn that
    produced this reply: ``sent`` and ``received`` are its last model call,
    ``total`` is every call added up (`agent.Spend`), and ``window`` is absent
    when the model's limit is not known. It lives
    per reply rather than on the sidebar entry so that the growth is visible
    and so that reading the newest is how you get the current figure.

    ``context_note`` says what the turn was GIVEN, as against what it did: at
    present, how much of the project's guidelines were in the prompt. It is
    per reply and not per conversation because the answer changes as the
    manual is written, and it is shown at all because a rule the model was
    never given is the one way this fails without anyone seeing it.

    ``model``, ``version`` and ``service`` name what answered: the model,
    the assistant's prompt version (``service.agent_version``) and the
    service id it answered as. All three are per reply because the operator
    can restart the service on another model or another release in the
    middle of a conversation, and a plan's writes name the one that proposed
    it, not the one running when it is approved.

    ``failed``: the turn's last model call failed after a plan was staged,
    the plan was kept, and ``text`` is the failure's line in parentheses.
    ``partial`` is the text that call had written, held to
    :data:`PARTIAL_MAX_CHARS` (`clipped`), as a failed turn's is.
    """
    item = {'kind': 'assistant', 'text': text or '', 'plan': plan, 'citations': citations or [],
            'status': None, 'model': model, 'steps': steps or [], 'steps_summary': steps_summary or '',
            'created_at': now_iso()}
    if version:
        item['version'] = version
    if service:
        item['service'] = service
    if usage:
        item['usage'] = usage
    if context_note:
        item['context_note'] = context_note
    if reply_round:
        item['reply_round'] = reply_round
        if reply_thought:
            item['reply_thought'] = True
    if failed:
        item['failed'] = True
    if partial:
        item['partial'] = clipped(partial)
    return item


def stored_reads(read: Dict[str, Dict[str, str]]) -> List[List[Any]]:
    """``BaseWorkspace.reads_kept`` as an item stores it (``read``):
    ``[[document id, {sentence number as text: print}], ...]``. A list and
    not a map keyed by document id, because the client recases the keys of a
    stored value on the way back (``a-b`` is read as ``a_b``), and a
    document's id has hyphens: keyed by it, no read was ever found again."""
    return [[doc_id, prints] for doc_id, prints in read.items()]


def earlier_reads(display: List[Dict[str, Any]]) -> Dict[str, Dict[str, str]]:
    """What the conversation's turns showed the model of each sentence,
    the newest read of each: document id -> sentence number (as text) -> the
    print of its words (``read`` on an item, :func:`stored_reads`).
    A reply's, and a failed turn's, whose tool results stay in the model
    transcript (`agent.failed_turn_messages`). A stopped turn leaves its tool
    results out, and its item carries no ``read``."""
    out: Dict[str, Dict[str, str]] = {}
    for d in display or []:
        if isinstance(d, dict) and isinstance(d.get('read'), list):
            for doc_id, prints in d['read']:
                out.setdefault(doc_id, {}).update(prints)
    return out


def earlier_numberings(display: List[Dict[str, Any]]) -> List[Any]:
    """The other numberings of sentences' words the conversation's turns
    showed the model, as the newest item that keeps any holds them
    (``numberings`` on an item, ``BaseWorkspace.numberings_kept``): each
    turn's list holds the earlier ones', so the newest is the whole. A reply's
    and a failed turn's, as for :func:`earlier_reads`. Empty when no item
    has one."""
    for d in reversed(display or []):
        if isinstance(d, dict) and isinstance(d.get('numberings'), list):
            return d['numberings']
    return []


#: Why a turn ended without an answer, as its error item records it
#: (``reason``): the person pressed Stop (``stopped``), the server dropped the
#: request or the turn never wrote its end (``connection-lost``,
#: :data:`CONNECTION_LOST_LINE`, :data:`LOST_LINE`), a model call reached its
#: output cap (``output-limit``, `agent.cut_line`), the model returned nothing
#: usable (``no-answer``: an empty reply, the repeat guard), the provider
#: failed or refused after its retries (``model``, `agent.model_failure_line`),
#: the answer was too large for the record (``too-large``, `turn.STANDIN`), or
#: anything else (``other``). A closed set, each set by the code that ends the
#: turn that way and never read from the line.
ERROR_REASONS = ('stopped', 'connection-lost', 'output-limit', 'no-answer', 'model', 'too-large', 'other')


def error_item(text: str, reason: str, model: Optional[str] = None,
               version: Optional[str] = None, service: Optional[str] = None,
               steps: Optional[List[Dict[str, Any]]] = None,
               partial: Optional[str] = None, reply_round: Optional[str] = None) -> Dict[str, Any]:
    """A turn that ended without an answer, for ``reason`` (one of
    :data:`ERROR_REASONS`). ``model``, ``version`` and ``service`` say which
    assistant it was asked of, as on an answer.

    ``steps`` are the tool calls the turn made before it failed or was
    stopped, as an answer's are (`trace.trace_step`), each naming the round
    that holds its input and output, as an answer's do. ``partial`` is the
    text the model call under way had written when the turn ended, held to
    :data:`PARTIAL_MAX_CHARS` (`clipped`). A stopped turn's messages leave
    the model transcript, so the item is the only record of them in the
    conversation. A failed turn's calls and results stay in it after the
    question, marked :data:`FAILED_TURN`, and Retry asks the question again
    after them (`rewind_for_retry`), so they are sent once and never run
    twice.
    ``reply_round`` names the round that keeps the reasoning of the model
    call under way (`agent.turn_reply_round`), as an answer's does."""
    if reason not in ERROR_REASONS:
        raise ValueError(f'unknown error reason {reason!r}')
    item: Dict[str, Any] = {'kind': 'error', 'text': text, 'reason': reason, 'created_at': now_iso()}
    if reason == 'stopped':
        item['stopped'] = True
    if steps:
        item['steps'] = steps
        item['steps_summary'] = summarize_steps(steps)
    if partial:
        item['partial'] = clipped(partial)
    if reply_round:
        item['reply_round'] = reply_round
        item['reply_thought'] = True
    if model:
        item['model'] = model
    if version:
        item['version'] = version
    if service:
        item['service'] = service
    return item


def title_from(text: str) -> str:
    t = ' '.join((text or '').split())
    return t[:TITLE_MAX - 1] + '…' if len(t) > TITLE_MAX else t


def error_facts(conv: Dict[str, Any]) -> Dict[str, Any]:
    """How many error items the conversation shows (``errors``) and the
    newest one's reason and time (``last_error``, None when there is none),
    for the admin Assistant tab's list. An item written before reasons has
    none."""
    errors = [d for d in conv['display'] if isinstance(d, dict) and d.get('kind') == 'error']
    last = errors[-1] if errors else None
    return {'errors': len(errors),
            'last_error': {'reason': last.get('reason'), 'at': last.get('created_at')} if last else None}


def build_meta(prev: Optional[Dict[str, Any]], conv_id: str, conv: Dict[str, Any], service_id: Optional[str],
               model: Optional[str], pending: Optional[Dict[str, Any]] = None,
               version: Optional[str] = None) -> Dict[str, Any]:
    """The sidebar entry after a write. The title is set once, from the first
    message; the assistant recorded is the one that answered, by its model and
    its version (``BaseAssistantService.version``), as each turn names them."""
    prev = prev or {}
    first_user = next((d for d in conv['display'] if d.get('kind') == 'user' and not d.get('auto')), None)
    return {
        'id': conv_id,
        'title': prev.get('title') or (title_from(first_user['text']) if first_user else 'New conversation'),
        'created_at': prev.get('created_at') or now_iso(),
        'updated_at': now_iso(),
        'service_id': service_id or prev.get('service_id'),
        'model': model or prev.get('model'),
        'version': version or prev.get('version'),
        'turns': user_turns(conv),
        **error_facts(conv),
        'pending': pending,
        # The document a docked conversation is about. The app writes it when
        # it opens the conversation and never again, so this rewrite is the
        # only thing that can lose it, and losing it means the panel starts a
        # new thread instead of resuming the one about this document.
        'about': prev.get('about'),
        # Which tab may act on it, and how much the transcript weighs: written
        # by other requests and by the store, never lost by this rewrite.
        'holder': prev.get('holder'),
        'size': prev.get('size'),
    }


def user_turns(conv: Dict[str, Any]) -> int:
    """The user's messages in ``conv``: a question Plaid asked (``auto``, a new
    plan after one found out of date) is not one."""
    return sum(1 for d in conv['display'] if isinstance(d, dict) and d.get('kind') == 'user' and not d.get('auto'))


def kept_meta(prev: Dict[str, Any], conv: Optional[Dict[str, Any]] = None, **fields) -> Dict[str, Any]:
    """The sidebar entry ``prev`` with ``fields`` set. With ``conv`` (the
    transcript changed), its turn count, its error counts and ``updated_at``
    follow it, so the list's order and a reader's change check see it.
    Without, they stay: a hold, a rename or a cleared marker moves nothing a
    reader rereads."""
    meta = dict(prev)
    if conv is not None:
        meta['turns'] = user_turns(conv)
        meta.update(error_facts(conv))
        meta['updated_at'] = now_iso()
    meta.update(fields)
    return meta


def with_size(meta: Dict[str, Any], conv: Dict[str, Any], cap: Optional[int]) -> Dict[str, Any]:
    """The entry with the weight of the transcript ``conv`` as the server
    counts it, against the cap on one value, for the size meter."""
    return {**meta, 'size': {'bytes': conversation_bytes(conv), 'cap': cap}}


# --- plans ----------------------------------------------------------------------

def find_plan(conv: Dict[str, Any], plan_id: str) -> Tuple[int, Optional[Dict[str, Any]]]:
    """(index, display item) of the assistant item carrying the plan, or (-1, None)."""
    for i, d in enumerate(conv['display']):
        plan = d.get('plan') if isinstance(d, dict) else None
        if plan and plan.get('id') == plan_id:
            return i, d
    return -1, None


# What a plan keeps of each change it proposed (`proposed_changes`), for a
# record that outlives its ops. At most this many changes are kept, and `proposed_count` says how many there
# were. A bulk change across a corpus is one decision, and 500 of its changes
# are about 40KB of a record whose budget is megabytes.
PROPOSED_MAX = 500
# The most characters of a proposed value kept, in code points.
PROPOSED_VALUE_MAX = 24


def _proposed_target(op: Dict[str, Any], keys: Sequence[str]) -> Optional[str]:
    for key in keys:
        v = op.get(key)
        if isinstance(v, list):
            v = v[0] if v else None
        if isinstance(v, str) and v:
            return v
    return None


def _proposed_value(op: Dict[str, Any], keys: Sequence[str]):
    for key in keys:
        v = op.get(key)
        if isinstance(v, str):
            return v if len(v) <= PROPOSED_VALUE_MAX else v[:PROPOSED_VALUE_MAX - 1] + '…'
        if isinstance(v, int) and not isinstance(v, bool):
            return v
    return None


def proposed_changes(ops: List[Dict[str, Any]], target_keys: Sequence[str], value_keys: Sequence[str],
                     other_keys: Optional[Dict[str, str]] = None) -> Tuple[List[list], int]:
    """``([kind, target id, short value], ...)`` for the changes a plan
    proposes, the first :data:`PROPOSED_MAX` of them, and how many there are.
    A kind that joins two things (a relation's second end, say) is
    ``[kind, target id, short value, other id]``, the other id read from the
    key ``other_keys`` names for that kind (a list at its first entry, None
    when the op names none yet), so each kind has one shape.

    A plan that is discarded or refused writes nothing, so the audit log never
    sees what it proposed. This is what the record keeps of it, a few dozen
    bytes a change, once ``ops`` are gone (`compact_plan`). The target is the
    first of ``target_keys`` an op names (a list read at its first entry), the
    value the first of ``value_keys`` holding a string or a whole number,
    clipped to :data:`PROPOSED_VALUE_MAX` code points. The keys are the app's
    (``BaseAssistantService.proposed_keys``). Each change's outcome is the
    plan's: approval is of the whole plan.

    A rule (``core.rules``) is not listed: ``[kind, None, None]`` would say
    nothing, and its card row says everything (tool, arguments, counts per
    document, a sample), so it adds only its total to the count. Another op
    standing for many values (``core.plan.MANY``) is listed once and counts
    them all. A keep (``core.keep``) writes nothing and is neither.
    """
    out: List[list] = []
    total = 0
    plain = []
    for op in ops:
        if not isinstance(op, dict):
            continue
        if isinstance(op.get('matched'), list):
            total += int(op.get('count') or 0)
        else:
            plain.append(op)
    for op in expand_ops(plain):
        # A value kept out of a corpus-wide change is no change and has no
        # fate to follow, nor has a change left with none to make. A change
        # standing for many counts them.
        n = changes_of(op)
        if not n:
            continue
        total += n
        if len(out) < PROPOSED_MAX:
            change = [op.get('kind'), _proposed_target(op, target_keys), _proposed_value(op, value_keys)]
            other = (other_keys or {}).get(op.get('kind'))
            if other:
                change.append(_proposed_target(op, (other,)))
            out.append(change)
    return out, total


#: How many of a settled plan's rows (``changes``) the record
#: keeps. A plan of thousands of changes kept its whole card once settled,
#: about half a kilobyte a row, and a conversation of a few such plans filled
#: the record (5MB) with cards nobody could approve any more (2026-10-08).
SETTLED_ROWS_MAX = 200


def compact_plan(item: Dict[str, Any]) -> Dict[str, Any]:
    """A settled plan's card without what only approving it needed.

    ``ops`` and ``documents`` are what approval executes and checks, and they
    were most of a long conversation's weight (Eline's 1MB thread was 618KB of
    plans). Once the plan is applied, discarded, out of date or replaced,
    nothing reads them again: the card is drawn from ``changes``, and the
    audit log is the record of what was written.
    ``op_count`` keeps the card's rows lined up with the ops they stood for
    (`planRows` in plaid-ui).
    Of ``changes`` the first :data:`SETTLED_ROWS_MAX` stay, and
    ``omitted`` says what the rest held: how many rows, how many of them
    rewrote the text and how many of a person's values they replaced, the
    totals the card states. A rule's row (``rule``, see core/rules.py) is never
    cut: it is one row, and the only record of what a rule proposed. One past
    the cap is kept after the first rows with its place on the card (``row``).
    What each change targeted and proposed stays, small, as ``proposed``
    (`proposed_changes`, written when the plan was staged), since a plan that
    wrote nothing is in no log.
    A rule row loses its ``sample``: the rule, its counts and its documents
    stay.
    A plan the page writes itself (``page_writes``, see
    `BaseAssistantService.page_wrote`) keeps its ``ops``: they are small, and
    an approval whose page wrote after a discard or a newer plan landed reads
    them to settle it applied.
    An undecided plan is never compacted: it can still be approved.
    Every write of the record runs this over every settled plan, and it
    answers the same item when there is nothing to drop.
    """
    plan = item.get('plan')
    if not plan or item.get('status') is None:
        return item
    changes = plan.get('changes') if isinstance(plan.get('changes'), list) else []
    # A rule row's sample (eight changes shown, each with its place) was three
    # quarters of the row, and twelve replaced cards kept theirs (bench q38-2):
    # once settled, the rule, its counts and its documents say what it was.
    if any(isinstance(c, dict) and isinstance(c.get('rule'), dict) and 'sample' in c['rule'] for c in changes):
        changes = [{**c, 'rule': {k: v for k, v in c['rule'].items() if k != 'sample'}}
                   if isinstance(c, dict) and isinstance(c.get('rule'), dict) else c for c in changes]
        plan = {**plan, 'changes': changes}
        item = {**item, 'plan': plan}
    rest = [(i, c) for i, c in enumerate(changes) if i >= SETTLED_ROWS_MAX]
    ruled = [{'row': i, **c} for i, c in rest if isinstance(c, dict) and c.get('rule') is not None]
    rows = len(changes) - len(ruled)
    keeps_ops = bool(plan.get('page_writes'))
    if ('ops' not in plan or keeps_ops) and 'page_writing' not in plan and rows <= SETTLED_ROWS_MAX:
        return item
    # ``page_writing`` (a ready preflight's mark, core.service) is over once settled.
    dropped_keys = ('documents', 'page_writing') + (() if keeps_ops else ('ops',))
    kept = {k: v for k, v in plan.items() if k not in dropped_keys}
    if 'ops' in plan and not keeps_ops:
        kept['op_count'] = len(plan.get('ops') or [])
    if rows > SETTLED_ROWS_MAX:
        dropped = [c for _, c in rest if isinstance(c, dict) and c.get('rule') is None]
        kept['changes'] = changes[:SETTLED_ROWS_MAX] + ruled
        kept['omitted'] = {
            'count': rows - SETTLED_ROWS_MAX,
            'writes_text': sum(int(c.get('writes_text') or 0) for c in dropped),
            'replaces_work': sum(int(c.get('replaces_work') or 0) for c in dropped),
        }
        # Rows that keep a value, or a corpus-wide change settled to none,
        # write nothing: the card's "and n more changes" leaves them out.
        held = sum(1 for c in dropped if c.get('kept') or c.get('writes_nothing'))
        if held:
            kept['omitted']['kept'] = held
        # The changes those rows stood for, when each row says (`plan_payload`).
        counts = [c.get('count') for c in dropped]
        if all(isinstance(n, int) for n in counts):
            kept['omitted']['changes'] = sum(counts)
    return {**item, 'plan': kept}


def compact_settled(display: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return [compact_plan(d) if isinstance(d, dict) else d for d in display]


def settle_plan(conv: Dict[str, Any], index: int, status: Optional[str], note: Optional[str],
                **fields) -> Dict[str, Any]:
    """A plan's outcome: the status on its card, plus a note in the model
    transcript (user role) so the next turn knows whether its proposal happened.
    A settled plan is compacted at once (`compact_plan`), and says when it was
    settled (``settled_at``)."""
    display = [(compact_plan({**d, 'status': status, 'settled_at': now_iso(), **fields}) if i == index else d)
               for i, d in enumerate(conv['display'])]
    messages = conv['messages'] + ([{'role': 'user', 'content': note}] if note else [])
    return {'messages': messages, 'display': display}


def replace_undecided(display: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Every plan still waiting for a decision, marked replaced: the turn
    staging a new plan calls this before adding its own. The model starts
    each turn with an empty plan and restates what still applies, so an older
    card left approvable offered a second, overlapping set of changes beside
    the newer one (Luke's ruling, 2026-10-05)."""
    stamp = now_iso()
    return [
        compact_plan({**d, 'status': 'replaced', 'settled_at': stamp})
        if isinstance(d, dict) and d.get('plan') and d.get('status') is None
        else d
        for d in display
    ]


# --- job cards ------------------------------------------------------------------
#
# A reply may carry a JOB CARD in place of a plan (``job``): an unattended job
# the turn drafted with the user, which the page starts as the user, with the
# card's id as the job's. The card's own ``status`` says how it ended:
# ``started`` (the job's id is the card's, ``sent_brief`` the instructions as
# core holds them, the user's edits included), ``discarded``, ``failed``
# (``reason``, and ``active_job`` when the project already had one) or
# ``replaced`` (a later turn drafted another). None while it waits.

#: How a job card can end.
JOB_CARD_ENDS = ('started', 'discarded', 'failed')


#: Names a settled card keeps (the card shows five, then "and N more" by
#: ``count``): as a settled plan drops its documents, nothing reads the rest.
JOB_CARD_SETTLED_NAMES = 5


def _settled_card(card: Dict[str, Any], **fields) -> Dict[str, Any]:
    out = {**card, **fields, 'settled_at': now_iso()}
    if isinstance(card.get('documents'), list):
        out['documents'] = card['documents'][:JOB_CARD_SETTLED_NAMES]
    return out


def find_job_card(conv: Dict[str, Any], card_id: str) -> Tuple[int, Optional[Dict[str, Any]]]:
    """(index, display item) of the reply carrying the job card ``card_id``,
    or (-1, None)."""
    for i, d in enumerate(conv['display']):
        card = d.get('job') if isinstance(d, dict) else None
        if isinstance(card, dict) and card.get('id') == card_id:
            return i, d
    return -1, None


def replace_undecided_cards(display: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Every job card still waiting, marked replaced: the turn drafting a new
    one calls this, as a new plan replaces a waiting one."""
    return [
        {**d, 'job': _settled_card(d['job'], status='replaced')}
        if isinstance(d, dict) and isinstance(d.get('job'), dict) and d['job'].get('status') is None
        else d
        for d in display
    ]


def job_card_note(card: Dict[str, Any], status: str, sent_brief: Optional[str] = None,
                  reason: Optional[str] = None) -> str:
    """What the model is told of how a job card it drafted ended, in the
    next turn, as it is told a plan's outcome."""
    if status == 'started':
        if (sent_brief or '') == (card.get('brief') or ''):
            return '(note) The user started the job with the brief as drafted.'
        return f'(note) The user changed the brief and started the job. The brief as sent:\n{sent_brief or ""}'
    if status == 'discarded':
        return '(note) The user discarded the job card. No job was started.'
    return f'(note) The job did not start: {reason or "the server refused it."}'


def job_card_settling(card_id: str, status: str, **fields):
    """The change that ends the job card ``card_id`` as ``status``
    (:data:`JOB_CARD_ENDS`), with ``fields`` on the card and the note for
    the model (`job_card_note`). A card already ended, or gone, leaves the
    record as it is."""
    def change(stored: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        index, item = find_job_card(stored, card_id)
        if item is None or item['job'].get('status') is not None:
            return stored
        card = item['job']
        note = job_card_note(card, status, sent_brief=fields.get('sent_brief'), reason=fields.get('reason'))
        display = list(stored['display'])
        display[index] = {**item, 'job': _settled_card(card, **fields, status=status)}
        return {'messages': stored['messages'] + [{'role': 'user', 'content': note}], 'display': display}
    return change


# --- what a request writes, made on the record as it is stored --------------------
#
# A request writes the record at its end, minutes after it read it, and the
# browser may have written it meanwhile (settled the turn as unanswered after
# a server restart, discarded a plan, sent a question from another tab). Each
# write is therefore a change made on the stored record
# (`ConversationStore.write`), never a copy of the one this request read.

def _same_item(a: Any, b: Any) -> bool:
    """Whether two display items are the same one: an item is not edited
    after it is written, apart from its plan, so its kind, time and text say
    which it is."""
    return (isinstance(a, dict) and isinstance(b, dict)
            and all(a.get(k) == b.get(k) for k in ('kind', 'created_at', 'text')))


def turn_ending(base: Dict[str, Any], asked: List[Dict[str, Any]], item: Dict[str, Any],
                added: Sequence[Dict[str, Any]] = (), replaces: bool = False,
                fit: Callable[[Dict[str, Any]], Dict[str, Any]] = lambda c: c, replaces_card: bool = False):
    """The change that ends a turn with ``item`` (its reply, or the error
    item of a turn that failed or was stopped), for :meth:`ConversationStore.write`.

    ``base`` is the record as the turn read it, whose last display item is
    the question. ``asked`` is what the model transcript holds up to the
    answer, the question as the turn stamped it, kept whether or not the turn
    was answered, and ``added`` what the turn adds after it.
    ``replaces``: the reply stages a plan, so every plan still waiting is
    marked replaced (`replace_undecided`). ``replaces_card``: the reply
    carries a job card, so every card still waiting is
    (`replace_undecided_cards`). ``fit`` holds the result to the
    record's budget (`prune`).

    Made on the stored record: the items before the question are taken as
    stored (a plan settled meanwhile stays as it is), an error line another
    request wrote for this question gives way to the outcome, and a note
    another request added to the transcript is kept. With one writer per
    conversation (`ops`) that is the backstop for a second assistant process
    and a late write, kept on purpose. Nothing
    is written when the question is no longer there (the conversation was
    rewound or replaced) or a newer question follows it (the user moved on),
    and the record is left as it is when it already holds ``item``."""
    n = len(base['display'])
    question = base['display'][n - 1] if n else None
    known = base['messages']

    def change(stored: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        shown = stored['display']
        if len(shown) < n or (n and not _same_item(shown[n - 1], question)):
            return None
        after = shown[n:]
        if any(_same_item(d, item) for d in after):
            return stored
        if any(isinstance(d, dict) and d.get('kind') == 'user' for d in after):
            return None
        kept = [d for d in after if not (isinstance(d, dict) and d.get('kind') == 'error')]
        earlier = replace_undecided(shown[:n]) if replaces else list(shown[:n])
        if replaces_card:
            # A card replaces every card still waiting, and every plan still
            # waiting too: approving one beside the job it led to would write
            # its changes a second time (RP-2, RPF-A2).
            earlier = replace_undecided_cards(replace_undecided(earlier))
        if item.get('read'):
            # The newest reply holds the conversation's one map of what it
            # read (BaseWorkspace.reads_kept), so the older ones' go.
            earlier = [{k: v for k, v in d.items() if k != 'read'} if isinstance(d, dict) and 'read' in d else d
                       for d in earlier]
        if item.get('numberings'):
            # The same for the numberings it showed (BaseWorkspace.numberings_kept).
            # `prune` never takes them: they stay while the answer that showed
            # one is in the model transcript, and also after pruning took that
            # answer out, when the model no longer sees it. That is kept on
            # purpose: a numbering only ever refuses a reference, and the one
            # fixed rule needs no knowing which tool result showed which.
            earlier = [{k: v for k, v in d.items() if k != 'numberings'}
                       if isinstance(d, dict) and 'numberings' in d else d for d in earlier]
        held = stored['messages']
        notes = held[len(known):] if held[:len(known)] == known else []
        return fit({'messages': list(asked) + notes + list(added), 'display': earlier + kept + [item]})
    return change


#: What the model is told of a plan the user discarded.
DISCARDED_NOTE = '(note) The user discarded the plan; nothing was changed.'

# The outcomes of a plan that wrote to the project.
WROTE = ('applied', 'partial')

#: How a plan whose approval's run died is settled (Luke's ruling R53,
#: 2026-10-29): partly applied, since any of its changes may be written. It is
#: never applied again: the user asks for the rest, as after a run that
#: stopped partway. The card's line, and what the model is told.
DIED_OUTCOME = 'Applying stopped before it finished. Some changes may be written.'
DIED_NOTE = ('(note) Applying stopped before it finished, since the assistant stopped while applying the plan: '
             'which of its changes were written is not known. Read the documents before planning any of them '
             'again.')


def plan_settling(plan_id: str, status: Optional[str] = None, note: Optional[str] = None, **fields):
    """The change an approval writes on the plan ``plan_id``: ``status``
    (with ``note`` for the model and ``fields`` on the card, `settle_plan`),
    or with no status, nothing (the request's marker is cleared beside it).
    A plan already settled (see `WROTE` and `DIED_OUTCOME` for the
    exceptions), or one that is gone, leaves the record as it is."""
    def change(stored: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        index, item = find_plan(stored, plan_id)
        if item is None or status is None:
            return stored
        was = item.get('status')
        # Another process took this run for dead and settled the plan on a
        # guess (`DIED_OUTCOME`): the run's own outcome replaces the guess.
        if status in WROTE and was == 'partial' and item.get('outcome') == DIED_OUTCOME:
            guess = ('written', 'outcome', 'contributed', 'as_unverified')
            plain = {k: v for k, v in item.items() if k not in guess}
            return settle_plan({**stored, 'display': [plain if i == index else d
                                                      for i, d in enumerate(stored['display'])]},
                               index, status, note, **fields)
        # A plan settled meanwhile keeps that outcome, unless this run
        # wrote (applied, partial) and the outcome there says it did not
        # (discarded in another tab while the run held the documents).
        if was == status or (was is not None and (status not in WROTE or was in WROTE)):
            return stored
        return settle_plan(stored, index, status, note, **fields)
    return change


#: The longest refusal kept on an undecided plan (`plan_refused`), in characters.
REFUSED_MAX = 600


def plan_refused(plan_id: str, message: str):
    """The change an approval that wrote nothing and left the plan undecided
    writes on it: why (``refused``: {message, at}), which the card shows at
    the plan beside its buttons. A plan settled meanwhile, or gone, is left
    as it is."""
    def change(stored: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        index, item = find_plan(stored, plan_id)
        if item is None or item.get('status') is not None:
            return stored
        display = list(stored['display'])
        display[index] = {**item, 'refused': {'message': str(message)[:REFUSED_MAX], 'at': now_iso()}}
        return {'messages': stored['messages'], 'display': display}
    return change


def partial_tally(written_n: int, total: int, partly_n: int = 0, were: bool = False) -> str:
    """How much of a plan that stopped partway was written, in one clause:
    "400 of 600 changes written". ``written_n`` counts each change of a folded
    row, ``partly_n`` the changes another service wrote in part (a parse that
    stopped partway), which have no count of their own here. ``were`` reads
    it as a sentence for the model rather than for the card."""
    verb = 'were written' if were else 'written'
    if not partly_n:
        return f'{written_n} of {total} changes {verb}'
    if not written_n:
        return f'{partly_n} of {total} changes {verb} in part'
    return f'{written_n} of {total} changes {verb}, and {partly_n} more in part'


def partial_note(labels: Sequence[str], written: Sequence[int], unknown: bool, why: str,
                 parts: Optional[Dict[int, Tuple[int, int]]] = None,
                 sizes: Optional[Sequence[int]] = None, partly: Sequence[int] = ()) -> str:
    """What the model is told of a plan that stopped partway (Luke's ruling
    Q4, 2026-09-29): how many of its changes were written, which, and which
    were not, so the next turn plans only what is missing. ``labels`` are the
    card's rows, ``written`` the rows written in full, ``parts`` for a row
    that folds many changes and was written in part, how many of how many,
    ``sizes`` how many changes each row folds (1 when not given), and
    ``partly`` the rows another service wrote in part. The count leads with
    changes, as the card does, not rows."""
    done = set(written)
    parts = parts or {}
    sizes = list(sizes) if sizes is not None else [1] * len(labels)
    partly = [i for i in partly if i not in done and i not in parts]

    def name(i):
        label = labels[i] or f'change {i + 1}'
        if i in parts:
            k, n = parts[i]
            label += f' ({k} of {n} written)'
        elif i in partly:
            label += ' (written in part)'
        return label

    def listed(rows):
        shown = [name(i) for i in rows[:PARTIAL_LISTED]]
        more = len(rows) - len(shown)
        return '; '.join(shown) + (f'; and {more} more' if more > 0 else '')
    yes = [i for i in range(len(labels)) if i in done]
    no = [i for i in range(len(labels)) if i not in done]
    written_n = sum(sizes[i] for i in yes) + sum(k for k, _ in parts.values())
    out = (f'(note) Applying stopped partway ({why}): '
           f'{partial_tally(written_n, sum(sizes), len(partly), were=True)}.')
    if yes:
        out += f' Written: {listed(yes)}.'
    # A change of several batches can be partly in the document (its first
    # batch committed, a later one did not), and one whose batch lost its
    # answer may be in it whole: neither is "not written".
    if no:
        out += (f' {"Not known to be written" if unknown else "Not written"} in full: {listed(no)}. '
                'Read the document before planning them again.')
    return out


#: How many changes a partial note names on each side before it counts the rest.
PARTIAL_LISTED = 20


# --- size ---------------------------------------------------------------------

def _bytes(value: Any) -> int:
    """The bytes the SERVER counts for this value: the UTF-8 bytes of its
    JSON, each character written as itself, with no space after a comma or a
    colon (H20-2). The size meter, the full state and the prune budget all read
    this figure, so a conversation outside ASCII is weighed at what is stored
    (H2-4-1). A lone surrogate, which UTF-8 cannot hold, counts as its
    ``\\uXXXX`` escape."""
    text = json.dumps(value, ensure_ascii=False, separators=(',', ':'))
    return len(text.encode('utf-8', 'backslashreplace'))


def conversation_bytes(conv: Dict[str, Any]) -> int:
    return _bytes({'messages': conv.get('messages') or [], 'display': conv.get('display') or []})


def value_cap(client) -> Optional[int]:
    """The cap the server enforces on one stored value, as it publishes it
    at ``GET /info`` (``user_data_value_bytes``), or None when it does not
    say. Read from the client every time: the client reads ``/info`` again
    when its connection to the server comes back and after a 413, so the
    figure is the one the server has now, never a copy taken at startup."""
    try:
        reported = (client.server.limits() or {}).get('user_data_value_bytes')
    except Exception:  # noqa: BLE001 - an unreachable or older server just has no figure
        return None
    return reported if isinstance(reported, int) and reported > 0 else None


def record_budget(client, default: int = CONVERSATION_BUDGET) -> int:
    """What the service may fill of the cap the server enforces on one stored
    value (`value_cap`): the cap less the room its own small writes need
    (`RECORD_HEADROOM`, `RECORD_HEADROOM_LARGE` from `LARGE_CAP`).
    A server that does not report one gets the fallback, which is what the
    budget was before anybody asked."""
    cap = value_cap(client)
    if cap is None:
        return default
    return int(cap * (RECORD_HEADROOM_LARGE if cap >= LARGE_CAP else RECORD_HEADROOM))


def prune(conv: Dict[str, Any], budget: int = CONVERSATION_BUDGET,
          transcript: Optional[Tuple[int, Callable[[Any], int]]] = None) -> Dict[str, Any]:
    """Thin the record until it fits its budget, oldest and cheapest first.

    ``transcript`` is ``(limit, measure)``: the most the model transcript
    (``messages``) may cost by ``measure``, which is the model's tokens when
    its window is known. Stage one then also drops old tool results until the
    transcript fits, whatever the record weighs. Without it the transcript is
    held to `CONVERSATION_BUDGET` bytes, which is what bounded it when the
    record's own limit was 1MB.

    A transcript still over its limit with every tool result dropped goes on,
    oldest first, in two more stages: the arguments of old tool calls become
    :data:`ARGUMENTS_DROPPED`, then an old reply longer than
    `PRUNED_REPLY_OVER_CHARS` keeps its first `PRUNED_REPLY_KEPT_CHARS` and
    :data:`REPLY_CUT`. A conversation that died of its window was two thirds
    the code of its run_code calls, with every result already dropped and
    nothing left for stage one to take. A call whose result is gone is not
    worth its code to the model, and the round beside the record keeps both
    (core/rounds.py). Neither stage touches a user message, the newest turn
    or the turn of a plan still waiting for a decision (`_kept_whole`). A
    transcript still over after them is sent as it is and refused.

    The last two stages walk `display`, because the budget counts it as well
    as `messages`: a conversation whose weight was in `display` came back
    still over budget with every tool result destroyed for nothing, and then
    the save was refused by the server. A record still over its budget after
    them, and only then, has the arguments and reply stages run for its bytes
    alone: what the model remembers goes after what only the panel shows.

    What a stage may take is the question. A tool RESULT is recoverable by
    asking again. A step TRACE is diagnostic, and its output is the `tool`
    message stage one already took. CITATIONS are the evidence a reply rests
    on, so they go last and never from the newest reply. An undecided PLAN is
    never touched at any stage: the user has not decided on it yet.

    Before any of that, and whatever the size, every settled plan is compacted
    (`compact_plan`). That is not trimming: it drops only what nothing reads.
    """
    display = conv.get('display') or []
    if any(compact_plan(d) is not d for d in display if isinstance(d, dict)):
        conv = {**conv, 'display': compact_settled(display)}
    limit, measure = transcript or (CONVERSATION_BUDGET, _bytes)
    excess = conversation_bytes(conv) - budget
    over = sum(measure(m) for m in conv['messages']) - limit
    if excess <= 0 and over <= 0:
        return conv

    dropped = _bytes(DROPPED)
    messages = []
    for m in conv['messages']:
        if (excess <= 0 and over <= 0) or m.get('role') != 'tool' or m.get('content') == DROPPED:
            messages.append(m)
            continue
        excess -= _bytes(m.get('content')) - dropped
        thinner = {**m, 'content': DROPPED}
        over -= measure(m) - measure(thinner)
        messages.append(thinner)
    # The arguments and reply stages, oldest first, until ``enough``.
    held: List[Tuple[int, int]] = []

    def thin(enough: Callable[[], bool]) -> None:
        nonlocal excess, over
        if not held:
            held.extend(_kept_whole(messages, conv.get('display') or []))
        for thinned in (_arguments_dropped, _reply_cut):
            for i in range(len(messages)):
                if enough():
                    return
                if any(start <= i < end for start, end in held):
                    continue
                m = messages[i]
                thinner = thinned(m)
                if thinner is m:
                    continue
                excess -= _bytes(m) - _bytes(thinner)
                over -= measure(m) - measure(thinner)
                messages[i] = thinner

    # Still over here, the transcript has no tool result left to drop.
    if over > 0:
        thin(lambda: over <= 0)
    if excess <= 0:
        return {**conv, 'messages': messages}

    # Stages two and three walk `display` oldest first and leave the last item
    # whole, because that is the reply on screen.
    display = list(conv.get('display') or [])
    for key in ('steps', 'citations'):
        for i in range(max(0, len(display) - 1)):
            if excess <= 0:
                break
            item = display[i]
            if item.get('kind') not in ('assistant', 'error') or not item.get(key):
                continue
            # The empty list left in its place is stored too.
            excess -= _bytes(item[key]) - _bytes([])
            display[i] = {**item, key: []}
        if excess <= 0:
            break
    # A record still over its byte budget with nothing left in `display` to
    # take: the model's old code and long replies go last, since the server
    # would refuse the save (REV-PRUNE S5). Not before the display stages: a
    # record over its cap is mostly `display`, and a step trace is diagnostic
    # where a reply cut is something the model forgets (REV2-CORE M1).
    if excess > 0:
        thin(lambda: excess <= 0)
    return {**conv, 'messages': messages, 'display': display}


def _arguments_dropped(m: Any) -> Any:
    """``m``, an assistant message, with the arguments of its tool calls
    replaced by :data:`ARGUMENTS_DROPPED`, or ``m`` itself when that saves
    nothing. Each call keeps its id, type and name, and its answer stays,
    because a provider refuses a call without its answer and an answer
    without its call. Arguments already shorter than the stub stay as they
    are, so the stage never makes a call heavier."""
    if not isinstance(m, dict) or m.get('role') != 'assistant' or not isinstance(m.get('tool_calls'), list):
        return m
    calls = []
    for c in m['tool_calls']:
        f = c.get('function') if isinstance(c, dict) else None
        args = f.get('arguments') if isinstance(f, dict) else None
        if isinstance(args, str) and len(args) > len(ARGUMENTS_DROPPED):
            c = {**c, 'function': {**f, 'arguments': ARGUMENTS_DROPPED}}
        calls.append(c)
    if all(a is b for a, b in zip(calls, m['tool_calls'])):
        return m
    return {**m, 'tool_calls': calls}


def _reply_cut(m: Any) -> Any:
    """``m``, an assistant message, with text past `PRUNED_REPLY_OVER_CHARS`
    cut to its first `PRUNED_REPLY_KEPT_CHARS` and :data:`REPLY_CUT`, or
    ``m`` itself. A cut reply is shorter than the first figure, so it is
    never cut twice."""
    if not isinstance(m, dict) or m.get('role') != 'assistant':
        return m
    content = m.get('content')
    if not isinstance(content, str) or len(content) <= PRUNED_REPLY_OVER_CHARS:
        return m
    return {**m, 'content': f'{content[:PRUNED_REPLY_KEPT_CHARS]}\n\n{REPLY_CUT}'}


def _question_at(messages: List[Dict[str, Any]], display: List[Dict[str, Any]], j: int) -> Optional[int]:
    """Where the user message of display item ``j`` (a question) is in
    ``messages``, or None when no message carries its text. Counted from the
    end, as the same words may be asked more than once ("go on"): the item
    with ``k`` questions of the same text after it is the message with ``k``
    such messages after it. A question retried after a failure can be on
    screen once more than in the transcript, and then the count lands on an
    earlier message, which keeps more whole and never less. With fewer such
    messages than that, it is the first of them, for the same reason."""
    text = display[j].get('text') or ''
    later = sum(1 for d in display[j + 1:] if isinstance(d, dict) and d.get('kind') == 'user'
                and (d.get('text') or '') == text)
    found = [i for i, m in enumerate(messages) if _is_message(m, text)]
    if not found:
        return None
    return found[-1 - later] if later < len(found) else found[0]


def _kept_whole(messages: List[Dict[str, Any]], display: List[Dict[str, Any]]) -> List[Tuple[int, int]]:
    """The ranges ``[start, end)`` of ``messages`` in which `prune` neither
    drops a call's arguments nor cuts a reply. One is the newest turn, from
    the user's last question on (as `rewind_for_retry` finds it, else from
    the last user message), which the model is answering now. Another is
    each turn whose reply holds a plan still waiting for a decision, from its
    question to the next one, since the model states such a plan again from
    its own calls when the user asks for it. A range, not everything from the
    plan on: a plan left on its card while the user asked twenty more
    questions kept all of them whole, and the transcript stayed over its
    limit (REV-PRUNE S1)."""
    newest = next((i for i in range(len(messages) - 1, -1, -1)
                   if isinstance(messages[i], dict) and messages[i].get('role') == 'user'), 0)
    questions = [j for j, d in enumerate(display) if isinstance(d, dict) and d.get('kind') == 'user']
    if questions:
        at = _question_at(messages, display, questions[-1])
        newest = min(newest, at) if at is not None else newest
    kept = [(newest, len(messages))]
    asked = None
    for j, d in enumerate(display):
        if not isinstance(d, dict):
            continue
        if d.get('kind') == 'user':
            asked = j
        elif d.get('plan') and d.get('status') is None and asked is not None:
            at = _question_at(messages, display, asked)
            if at is None:
                continue
            later = next((k for k in questions if k > asked), None)
            end = _question_at(messages, display, later) if later is not None else None
            # A next question not found, or found before this one, keeps the
            # rest whole: more whole, never less.
            kept.append((at, end if end is not None and end > at else len(messages)))
    return kept


def held_transcript(messages: List[Dict[str, Any]],
                    transcript: Optional[Tuple[int, Callable[[Any], int]]] = None,
                    display: Sequence[Dict[str, Any]] = ()) -> List[Dict[str, Any]]:
    """The model transcript held to ``transcript`` (``(limit, measure)``, as
    `prune` takes it), oldest tool results dropped first: what a turn sends,
    so a record written under another window is not sent whole. ``display``
    is the record's, which says where the newest turn and a plan still
    waiting are (`_kept_whole`). It is only read."""
    return prune({'messages': list(messages), 'display': list(display)}, sys.maxsize, transcript)['messages']


# --- sending a message again ----------------------------------------------------

def answered_last(display: List[Dict[str, Any]]) -> bool:
    """Whether the user's last message has an answer after it. Such a message
    is never sent again: the rewind would cut the model transcript back past
    an answer the reader can see (H10-RECORD-4). As plaid-ui ``answeredLast``."""
    items = [d for d in display or [] if isinstance(d, dict)]
    kinds = [d.get('kind') for d in items]
    if 'user' not in kinds:
        return False
    i = len(kinds) - 1 - kinds[::-1].index('user')
    return any(k == 'assistant' for k in kinds[i + 1:])


def _is_message(m: Any, text: str) -> bool:
    """The model's copy of a user message: the text as sent, or with the
    notes the service stamps in front of it, each ending in a blank line."""
    content = m.get('content') if isinstance(m, dict) else None
    return (isinstance(m, dict) and m.get('role') == 'user' and isinstance(content, str)
            and (content == text or content.endswith(f'\n\n{text}')))


LOST_LINE = 'No answer came back for this message.'

#: A turn whose request the server no longer knew (the assistant's connection
#: to it dropped and the server ended the request): an error the reader sends
#: again with Retry, never a stop. A turn writes nothing in the project.
CONNECTION_LOST_LINE = 'The connection to the assistant was lost before it finished. Nothing was changed.'

#: The key that marks the messages a failed turn left in the model transcript
#: (`agent.failed_turn_messages`), which Retry keeps and asks the question
#: again after (`rewind_for_retry`). The model is never sent it
#: (`agent._clean_transcript`).
FAILED_TURN = 'failed_turn'


def rewind_for_retry(conv: Dict[str, Any]) -> Optional[Tuple[Dict[str, Any], Dict[str, Any]]]:
    """What sending the user's last message again starts from, as
    ``(record, question)``, or None when there is nothing to send again
    (no message, or one with an answer after it, `answered_last`).

    The attempt that failed stays in the record: the question and the line
    saying how it ended (a turn that got no answer at all is given
    :data:`LOST_LINE`). A failed turn that left its calls, their results and
    its note after its question (marked :data:`FAILED_TURN`) keeps them, and
    the model transcript is left as it is: the question is asked again after
    them, so the retried turn carries on from the steps already done, as
    "continue" would (the owner's ruling 2026-11-18). Otherwise (a stop, a
    lost connection, a failure before any call, a record from before the
    kept steps) the model transcript goes back to before that question, so
    the model reads it once, and a note written after it (a plan decided
    since) stays. ``question`` is the display item asked again, with
    its files, the projects it read, where it was asked from and whether
    the harness asked it (``auto``, `Approving._replan`). The page's
    ``rewindForRetry`` made this before the service was the record's only
    writer."""
    display = list(conv.get('display') or [])
    kinds = [d.get('kind') if isinstance(d, dict) else None for d in display]
    if 'user' not in kinds or answered_last(display):
        return None
    i = len(kinds) - 1 - kinds[::-1].index('user')
    asked = display[i]
    text = asked.get('text') or ''
    messages = list(conv.get('messages') or [])
    last = next((k for k in range(len(messages) - 1, -1, -1) if _is_message(messages[k], text)), -1)
    after = messages[last + 1:]
    kept = any(isinstance(m, dict) and m.get(FAILED_TURN) for m in after)
    if last >= 0 and not kept and all(isinstance(m, dict) and m.get('role') == 'user' for m in after):
        messages = messages[:last] + after
    if i == len(display) - 1:
        display.append({**error_item(LOST_LINE, 'connection-lost'), 'lost': True})
    question = {k: asked[k] for k in ('text', 'files', 'projects', 'where', 'auto') if asked.get(k)}
    question.setdefault('text', text)
    return {'messages': messages, 'display': display}, question
