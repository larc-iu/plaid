import http.client
import itertools
import json
import logging
import random
import threading
import time
from email.utils import parsedate_to_datetime
from urllib.parse import urlencode, quote

import requests
import urllib3

from plaid_client.document_lock import writes_landed, writes_started
from plaid_client.ids import uuid7
from plaid_client.transforms import transform_request, transform_response
from plaid_client.replayed import mark_replayed

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Batches: which calls a batch carries, and which go over the wire anyway.
#
# A batch is an OBJECT (``client.batch()``, or what ``with client.batched()``
# yields), a view of the client with the same resources. A write made on the
# batch queues; a call made on the client itself always goes over the wire,
# whatever batches happen to be open. So an editor, an importer and a keep-alive
# can share one client, and a write by code that knows nothing about a batch
# can never land inside it. Every call reaching this layer is one of three
# things, and the third column is what a new endpoint has to pick.
#
# 1. A WRITE of project data: an entity, its metadata, a layer, a membership,
#    a comment. This is what a batch is for, so on a batch it QUEUES. It is
#    the default and needs no flag.
#
# 2. A READ. Every GET is answered from the wire even when made on a batch:
#    the caller gets data rather than ``{'batched': True}``, it takes no slot
#    in the batch's results, and server-side it runs against the pool rather
#    than the batch's transaction connection. A read that travels as a POST
#    (``query``) says so with ``out_of_band``.
#
# 3. An OUT-OF-BAND SIGNAL: stopping a service request, reporting a service's
#    progress or result, taking or dropping a document lock, forgetting a
#    service, an admin action on the server itself. It is shaped like a write
#    but carries no project data, and its whole value is that it happens NOW.
#    Pass ``out_of_band``: made on a batch it still goes over the wire, and it
#    never joins an open logical operation. The audit group is a label for the
#    writes, and a signal that is never audited would mark the group written
#    and leave the relabel PATCH 404ing on a group nothing ever created.
#
# A broadcast message (``messages.send_message``) sits between a write and
# a signal: it stays batchable, so a message queued after the writes goes out
# after them, but it writes nothing to the audit log either. ``no_operation``
# keeps it out of an open logical operation without making it out of band.
#
# Strict mode stamps the expected document-version onto every write, queued
# or not. The server checks the first write of a batch request that names the
# document and skips the rest of that document's, so the bump one op causes
# does not 409 the next. A batch split past MAX_BATCH_OPS restamps each later
# request with the version the one before it left (see ``_post_batch``).
#
# ``no_batch`` is not part of that judgment. It marks the calls a batch cannot
# carry at all (the multipart media, file and avatar uploads, the user-data store's
# put and delete, and minting an API token or an invite, whose answer is a
# secret the server refuses to keep with a keyed batch's answer) and raises so
# the caller finds out. A
# batch inside a batch is refused by the batch itself. Never put it on a read: it turns a swallowed read into a thrown
# one, which is what the chrome hit when an unrelated import was running. A
# blobless DELETE beside an upload is not one of them: it carries nothing the
# transport cannot express, so it takes its class from the three above like
# anything else.
# ---------------------------------------------------------------------------

# Default per-request timeout (seconds). Applied to every request unless the
# client is constructed with a different ``timeout`` (None or 0 disables it). Note:
# this also bounds media up/downloads — raise it (or disable) for large files.
DEFAULT_TIMEOUT_S = 30.0

# Batch submissions get their own, longer budget. A batch runs as ONE server
# transaction holding the single SQLite write lock for its whole duration, and
# giving up on the HTTP request does not cancel it — so a short timeout buys
# nothing and costs a retry stacked on a write that is still running.
DEFAULT_BATCH_TIMEOUT_S = 180.0

# A query may run for core's own query limit (30 s, ``*query-timeout-ms*`` in
# plaid.sql.query.exec), and core then answers 422 with ``code:
# "query-timeout"`` (not 408, which a browser sends again by itself). The
# client waits a little longer than that, so the caller gets core's answer for
# a query too broad and not a timeout of its own that reads like a lost
# connection.
DEFAULT_QUERY_TIMEOUT_S = 35.0


def segment(value) -> str:
    """The one way this client puts a value into a request path: as one path
    segment, percent-encoded, every path f-string wrapping each value in it.
    An id goes into a URL as it is only while it holds no ``?``, ``#``, ``/``,
    ``%`` or space. A user id is an email, which may hold any of them, and an
    unencoded ``carol@x.org?z`` named ``carol@x.org`` to the server: a role
    change or a deactivation meant for one account landed on another
    (ACL5-2). Encoded as the JS client's ``apiPath`` encodes
    (``encodeURIComponent``, ``@`` kept), so both send the same path."""
    return quote(str(value), safe="@!'()*")


def query_timeout(client):
    """The timeout for a query: the client's own, raised to
    :data:`DEFAULT_QUERY_TIMEOUT_S` when it is shorter. A disabled timeout
    (None, 0) stays disabled, and anything that is not a number (a
    ``(connect, read)`` tuple for ``requests``) goes through as it is, as
    in :func:`wire_timeout`."""
    t = getattr(client, 'timeout', DEFAULT_TIMEOUT_S)
    if not isinstance(t, (int, float)) or isinstance(t, bool) or t <= 0:
        return t
    return max(t, DEFAULT_QUERY_TIMEOUT_S)


# Retry budget for 503 "Database busy" responses. Plaid serializes writers on a
# single SQLite write lock; a writer that cannot get it within the server's
# busy_timeout is refused with 503. That refusal is definitive — the
# transaction never opened, or was rolled back whole — so repeating the request
# is safe, including for a batch (which is all-or-nothing by construction).
BUSY_RETRIES = 4
BUSY_BACKOFF_S = 0.25
# Past that budget, a write refused because another holds the write lock
# (code ``database-busy``) keeps waiting, a try every BUSY_WAIT_STEP_S, until
# BUSY_WAIT_S has passed since its first try. Someone else's large import
# holds the lock for as long as one document takes to write, and a save made
# meanwhile is then slow rather than lost. Any other 503 gives up as before.
BUSY_WAIT_S = 180.0
BUSY_WAIT_STEP_S = 2.0


def is_lock_busy(e):
    """Whether ``e`` is core's refusal of a write that could not take the
    write lock, by its code (``database-busy``), never by its message."""
    data = e.response_data if isinstance(getattr(e, 'response_data', None), dict) else {}
    return getattr(e, 'status', None) == 503 and data.get('code') == 'database-busy'

# Sentinel distinguishing "no per-call timeout override" from an explicit
# ``timeout=None`` (which disables the timeout for that call).
_UNSET = object()


def wire_timeout(timeout):
    """The timeout to hand ``requests``: None (no timeout) for None, 0 or
    less, as the JS client reads them, and the value itself otherwise.
    ``requests`` refuses a timeout of 0 outright."""
    if isinstance(timeout, (int, float)) and not isinstance(timeout, bool) and timeout <= 0:
        return None
    return timeout


class PlaidAPIError(Exception):
    """Enriched API error raised for failed HTTP responses and network errors.

    Attributes:
        status: HTTP status code (0 for network errors).
        status_text: HTTP status reason phrase.
        url: The request URL.
        method: The HTTP method used.
        response_data: Parsed error body returned by the server, if any.
        original_error: The underlying exception for network errors, if any.
        committed: For a failed batch submit, how many of its operations were
            saved (a batch past MAX_BATCH_OPS goes as several requests, and
            the ones before the failure stay saved). None for anything else.
        committed_results: For a failed batch submit, the saved operations'
            results in queue order. None for anything else.
        idempotency_key: The Idempotency-Key a keyed write went out with,
            so a later resend under it is answered from the first send if
            that landed. None for a call that carried none.
    """

    def __init__(self, message, status=0, url='', method='', response_data=None,
                 status_text='', original_error=None):
        super().__init__(message)
        self.status = status
        self.status_text = status_text
        self.url = url
        self.method = method
        self.response_data = response_data
        self.original_error = original_error
        self.committed = None
        self.committed_results = None
        self.idempotency_key = None


def retry_while_busy(attempt, retries=BUSY_RETRIES, base_delay=BUSY_BACKOFF_S, on_retry=None,
                     wait=BUSY_WAIT_S, step=BUSY_WAIT_STEP_S):
    """Run ``attempt``, retrying while it raises a 503. Past ``retries``, a
    refusal for the write lock is tried again every ``step``
    seconds until ``wait`` seconds have passed since the first try. The
    refusal is known by its code, ``database-busy``.

    Exponential backoff with full jitter, so two clients that collide do not
    march in lockstep and collide again on every retry. ``attempt`` must
    perform the whole request: a response body is consumed once.
    ``on_retry`` hears ``{'attempt', 'retries', 'delay', 'error'}`` (delay in
    seconds) before each wait.
    """
    started = time.monotonic()
    for i in itertools.count():
        try:
            return attempt()
        except PlaidAPIError as e:
            if getattr(e, 'status', None) != 503:
                raise
            waiting = i >= retries
            if waiting and not (is_lock_busy(e) and time.monotonic() - started < wait):
                raise
            delay = step if waiting else base_delay * 2 ** i * (0.5 + random.random())
            if on_retry:
                on_retry({'attempt': i + 1, 'retries': retries, 'delay': delay, 'error': e})
            time.sleep(delay)


# ---------------------------------------------------------------------------
# The Idempotency-Key.
#
# Every write that is not a signal (``out_of_band``) or a call a batch cannot
# carry (``no_batch``: an upload, user data, a call that mints a secret) goes
# out with an ``Idempotency-Key`` header, and so does every batch request (a
# queued op has none: its batch request carries one). The server keeps the
# answer to a keyed write for a day, and the same key sent again for the same
# request is answered from it with ``Idempotent-Replayed: true``, writing
# nothing. So a
# write whose answer was lost (no response, 502, 504) can be sent again
# safely: it lands once. ``make_request`` and ``PlaidClient._post_batch`` do
# that three times themselves (``retry_unknown``), and the error that escapes
# carries the key as ``idempotency_key``.
#
# Inside a logical operation opened with ``keys`` (``client.key_seed()``), the
# nth keyed request that joins it takes the key ``<seed>.<n>`` and, from its
# first run, a pinned strict-mode stamp, so running the operation again from
# the top sends byte for byte the requests the first run sent: those that
# landed are replayed and the rest run. A request that does not join the
# operation mints its own key.
# ---------------------------------------------------------------------------

IDEMPOTENCY_HEADER = 'Idempotency-Key'
REPLAYED_HEADER = 'Idempotent-Replayed'

# Delays (seconds) before sending a keyed write again when its answer was lost.
UNKNOWN_RETRY_DELAYS_S = (1.0, 3.0, 9.0)

# What ``next_idempotency_key`` answers as the pin when nothing is pinned
# (None is a pin: the first run claimed no version).
NO_PIN = object()


def is_unknown_outcome(error):
    """Whether ``error`` leaves the outcome unknown: no response came
    (status 0), or a proxy answered for the server (502, 504). The write may
    have landed."""
    return getattr(error, 'status', None) in (0, 502, 504)


def minted_taken(status, data, minted) -> bool:
    """Whether a create refused with ``status`` and body ``data`` was made by
    an earlier send of the same work: ``409 id-taken`` for an id in
    ``minted``, the ids the work minted for its creates, and not for a row
    deleted since (there is nothing to go on with). The one rule for a lost
    answer's create, here for ``operation(minted=)`` and for the assistants'
    plans. The JS twin is ``mintedTaken``."""
    return (status == 409 and isinstance(data, dict) and data.get('error') == 'id-taken'
            and not data.get('deleted') and bool(minted) and data.get('id') in minted)


def retry_unknown(attempt, delays=None, on_retry=None):
    """Run ``attempt``, sending it again after each delay in ``delays``
    (seconds, default ``UNKNOWN_RETRY_DELAYS_S``) while it fails with an
    unknown outcome. Only for a keyed write, whose resend is answered from the
    first send when that one landed. Full jitter, as ``retry_while_busy``,
    and ``on_retry`` as there."""
    delays = UNKNOWN_RETRY_DELAYS_S if delays is None else delays
    for i in itertools.count():
        try:
            return attempt()
        except PlaidAPIError as e:
            if not is_unknown_outcome(e) or i >= len(delays):
                raise
            delay = delays[i] * (0.5 + random.random())
            if on_retry:
                on_retry({'attempt': i + 1, 'retries': len(delays), 'delay': delay, 'error': e})
            time.sleep(delay)


def next_idempotency_key(client, joins):
    """The key for the next keyed request, and the strict-mode stamp it must
    claim when an earlier run of its operation already sent it. ``joins`` says
    whether the request joins the open logical operation. One that does not
    (a comment) takes the operation's next key too when its keys say
    ``every``.

    Returns ``(key, pin, record)``: ``pin`` is ``NO_PIN`` when nothing is
    pinned, and ``record(version)`` pins what this request claimed, the first
    time."""
    group = getattr(client, '_operation_group', None)
    frame = group['frames'][-1] if group is not None else None
    keys = frame['keys'] if frame is not None and (joins or (frame['keys'] or {}).get('every')) else None
    if not keys:
        return uuid7(), NO_PIN, lambda version: None
    n = frame['count']
    frame['count'] += 1
    stamps = keys['stamps']
    pinned = n in stamps

    def record(version):
        if not pinned:
            stamps[n] = version

    return f"{keys['seed']}.{n}", (stamps[n] if pinned else NO_PIN), record


def joins_operation(client, method, out_of_band=False, no_operation=False):
    """Whether a write joins the open logical operation (see
    ``prepare_request``)."""
    return (getattr(client, '_operation_group', None) is not None and method != 'GET'
            and not out_of_band and not no_operation)


def takes_idempotency_key(method, out_of_band=False, no_batch=False):
    """Whether a call made on the client goes out with an Idempotency-Key."""
    return method != 'GET' and not out_of_band and not no_batch


def _is_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def merge_versions(held, learned, replayed=False):
    """``held`` with ``learned`` merged in, as a new dict. A replayed answer
    only raises a version: it is what the document was right after the first
    send."""
    merged = dict(held)
    if not replayed:
        merged.update(learned)
        return merged
    for doc_id, version in learned.items():
        current = merged.get(doc_id)
        if not (_is_number(current) and _is_number(version) and current >= version):
            merged[doc_id] = version
    return merged


def is_replayed(response_headers):
    """Whether an answer was replayed from a keyed write's first send."""
    return (response_headers or {}).get(REPLAYED_HEADER) == 'true'


def short_error(error):
    """One readable line for an operator.

    An HTTP failure names its status. A connection failure is unwrapped down to
    its root cause: ``requests`` reports one through urllib3's retry chain, so
    the raw string is three nested exceptions of noise around "Connection
    refused", which is the only part worth showing on a line whose job is to say
    "the server is not up yet".

    Unwrapping stops as soon as a layer says something its parent did not.
    Every wrapper in a connection chain quotes the cause it wraps, so a cause
    whose message is contained in its parent's is pure detail and worth
    descending into; one that is NOT (a chunked-stream drop bottoming out in
    ``invalid literal for int()``) is a different, less useful fact than the
    "Response ended prematurely" above it, so we keep the parent.
    """
    if error is None:
        return 'the server closed the stream'
    status = (getattr(error, 'status', 0)
              or getattr(getattr(error, 'response', None), 'status_code', None))
    if status:
        return f'HTTP {status}'
    root = error
    for _ in range(8):
        inner = (getattr(root, 'original_error', None)
                 or root.__cause__ or root.__context__)
        if inner is None or inner is root or not str(inner):
            break
        if str(inner) not in str(root):
            break
        root = inner
    return f'{type(root).__name__}: {root}'


def parse_error_body(response):
    """Read a failed response's body as parsed JSON, falling back to its text.
    A proxy's page of HTML says nothing in words, so the status text stands."""
    try:
        return response.json()
    except Exception:
        try:
            text = response.text
            return {'message': '' if text.lstrip().startswith('<') else text}
        except Exception:
            return {'message': 'Unable to read error response'}


def build_api_error(response, url, method):
    """Build a PlaidAPIError from a failed HTTP response (shared by every code path)."""
    error_data = parse_error_body(response)
    server_message = (error_data.get('error') or error_data.get('message')
                      or response.reason or 'Unknown error')
    return PlaidAPIError(
        f'HTTP {response.status_code} {server_message} at {url}',
        status=response.status_code, url=url, method=method,
        response_data=error_data, status_text=response.reason or '',
    )


def note_server_clock(client, response_headers):
    """Note how far the server's clock is from this machine's, from a
    response's Date header, for ``client.server_now()``. A time the server
    stamped (an audit entry's ``ts``) has to be judged against the server's
    clock. A response with no readable Date header leaves the last offset as
    it was."""
    try:
        at = parsedate_to_datetime((response_headers or {}).get('Date') or '')
    except (TypeError, ValueError):
        return
    if at is None or at.tzinfo is None:
        return
    client.server_clock_offset_s = at.timestamp() - time.time()


def extract_document_versions(client, response_headers, response_body=None, historical=False):
    """Extract and update document versions from response headers and body.

    ``historical`` marks a read made with ``as-of``: its body carries the
    version the document HAD then, which is not what a strict-mode write must
    claim next, so the body is ignored and only the header (always the live
    version) is learned from.
    """
    # A replayed answer (see the Idempotency-Key note above) carries the
    # versions right after the first send, and this client may have read
    # newer ones since. Keep the higher of each.
    replayed = is_replayed(response_headers)
    # Past fifty documents the server leaves the list out and says how many
    # it left out. Any version held may be one of them, so all are
    # forgotten, and make_request reads the strict-mode document's again
    # (``_learn_omitted_version``).
    if response_headers.get('X-Document-Versions-Omitted'):
        client.document_versions.clear()
        client.document_versions_omitted = True
    header = response_headers.get('X-Document-Versions')
    if header:
        try:
            versions_map = json.loads(header)
            if isinstance(versions_map, dict):
                client.document_versions.update(
                    merge_versions(client.document_versions, versions_map, replayed))
        except (json.JSONDecodeError, TypeError):
            logger.warning('Failed to parse document versions header')

    if not historical and isinstance(response_body, dict):
        doc_id = response_body.get('document/id')
        doc_version = response_body.get('document/version')
        if doc_id and doc_version:
            client.document_versions.update(
                merge_versions(client.document_versions, {doc_id: doc_version}, replayed))


def _omitted_strict_document(client):
    """The strict-mode document whose version a response left out
    (X-Document-Versions-Omitted) and the client has not learned since, or
    None. Such a write would go out unstamped, which is no check at all."""
    doc_id = getattr(client, 'strict_mode_document_id', None)
    if (doc_id and getattr(client, 'document_versions_omitted', False)
            and doc_id not in client.document_versions):
        return doc_id
    return None


_omitted_version_lock = threading.Lock()


def _learn_omitted_version(client):
    """Read the strict-mode document once to learn the version a response
    left out. Done right after that response, so the client's own large
    write is not mistaken for somebody else's edit at the next save, and
    again before a strict write when that read failed. One read at a time:
    a write made on another thread while it is in flight waits for it rather
    than going out unstamped."""
    if not _omitted_strict_document(client):
        return
    with _omitted_version_lock:
        doc_id = _omitted_strict_document(client)
        if doc_id:
            make_request(client, 'GET', f'/api/v1/documents/{segment(doc_id)}',
                         _learning_omitted_version=True)


def _learn_omitted_version_quietly(client):
    try:
        _learn_omitted_version(client)
    except Exception:  # the write went through; the next strict write asks again
        pass


class UploadAborted(Exception):
    """Raised by an upload whose ``signal`` was set while it went up. The
    upload is cut off and never sent again. Set as the last block went, the
    server may have the whole file and store it all the same."""


class _ProgressBody:
    """An encoded request body that reports how much of it has been read.

    ``http.client`` sends a file-like body by reading it in blocks, so what
    has been read is what has gone up the socket, give or take one block. Has
    a length so ``requests`` sends a Content-Length rather than chunking.
    Once ``signal`` is set, the next read raises UploadAborted, which cuts
    the request off.
    """

    def __init__(self, data, callback, signal=None):
        self._data = data
        self._pos = 0
        self._callback = callback
        self._signal = signal

    def __len__(self):
        return len(self._data)

    def read(self, size=-1):
        if self._signal is not None and self._signal.is_set():
            raise UploadAborted('The upload was stopped')
        if size is None or size < 0:
            size = len(self._data) - self._pos
        chunk = self._data[self._pos:self._pos + size]
        self._pos += len(chunk)
        if chunk and self._callback is not None:
            self._callback({'loaded': self._pos, 'total': len(self._data)})
        return chunk


def prepare_request(client, method, path, *, body=None, raw_body=None, form_data=False,
                    query_params=None, out_of_band=False, no_operation=False,
                    audit_message=None, pinned_version=NO_PIN, versioned=True):
    """Everything a request is before it goes anywhere: the URL with its query
    params and the stamps strict mode, a per-call audit message and an open
    logical operation add, plus the transformed body. Shared by the wire path
    (``make_request``) and the batch path (``queue_request``), so a queued op
    is exactly the request that would have gone out. Strict mode stamps every
    write, queued or not, and ``stamped_document`` names the document it
    stamped for (None when it stamped nothing). ``stamped_group`` is the open
    logical operation the write joined (None for none), for the caller to
    mark written once the server has taken the request. ``stamped_version``
    is the version the stamp claims (None for none).

    A resend of an operation's request claims what its first run claimed
    (``pinned_version``, None for no claim), so the two are the same request.

    Returns ``(url, request_body, stamped_document, stamped_group,
    stamped_version)``.
    """
    url = f'{client.base_url}{path}'

    # A write must not go out on a lock that lapsed. ``documents.locked()``
    # records the loss here when its keep-alive cannot renew, and from that
    # moment the block is holding nothing. Reads pass, and so do the lock
    # routes themselves, which is how the block still releases on its way out.
    lock_lost = getattr(client, 'document_lock_lost', None)
    if lock_lost is not None and method != 'GET' and not path.endswith('/lock'):
        raise lock_lost

    if query_params:
        filtered = {}
        for k, v in query_params.items():
            if v is None:
                continue
            if isinstance(v, bool):
                filtered[k] = 'true' if v else 'false'
            else:
                filtered[k] = v
        if filtered:
            url += '?' + urlencode(filtered)

    request_body = None
    if form_data:
        request_body = body
    elif raw_body is not None:
        request_body = raw_body
    elif body is not None:
        request_body = transform_request(body)

    # Strict mode: stamp the expected document-version on a write, on EVERY
    # queued write of a batch. The server validates the first write it can
    # (one whose route resolves a document) and skips the rest of that
    # document's, so the version bump a sub-op causes does not 409 the next
    # one. Stamping only the first write was silently no check at all
    # whenever that write was one the route ignores, such as a vocabulary
    # entry's metadata. ``stamped_document`` names the document the stamp is
    # for, so a batch split into several requests can restamp its later ones
    # (see ``PlaidClient._post_batch``). An out-of-band signal (a lock, a
    # service's progress, a query) is no write of the document and carries
    # none. Nor does a write with its own precondition (``versioned=False``,
    # a text edit sent with the digest of the body it was made on).
    stamped_document = None
    stamped_version = None
    if client.strict_mode_document_id and method != 'GET' and not out_of_band and versioned:
        doc_id = client.strict_mode_document_id
        doc_version = (pinned_version if pinned_version is not NO_PIN
                       else client.document_versions.get(doc_id))
        if doc_version:
            separator = '&' if '?' in url else '?'
            # ``document-version-of`` names the document the claim is about,
            # so a write in another document is not checked against it (H20-1).
            url += (f'{separator}document-version={quote(str(doc_version), safe="")}'
                    f'&document-version-of={quote(str(doc_id), safe="")}')
            stamped_document = doc_id
            stamped_version = doc_version

    # Per-call custom audit-log message, stamped on the one write it was
    # given to.
    if audit_message and method != 'GET':
        separator = '&' if '?' in url else '?'
        url += f'{separator}audit-message={quote(str(audit_message), safe="")}'

    # Logical-operation group (see client.begin_operation): stamp every write
    # with the group id; the message rides along so the server can label the
    # group lazily on whichever tagged write lands first. An out-of-band
    # signal is not one of those writes (see the note at the top of this
    # file): never audited, so a stamp does nothing server-side while
    # ``written`` promises a group that will never exist. A broadcast message
    # (``no_operation``) is never audited either. The group counts as
    # written only once such a write has been taken (``make_request``,
    # ``PlaidClient._post_batch``): a group whose only write was refused was
    # never made, and relabelling it answers 404.
    stamped_group = None
    group = getattr(client, '_operation_group', None)
    if group is not None and method != 'GET' and not out_of_band and not no_operation:
        separator = '&' if '?' in url else '?'
        url += f'{separator}group-id={quote(group["id"], safe="")}'
        if group.get('message'):
            url += f'&group-message={quote(str(group["message"]), safe="")}'
        if group.get('kind'):
            url += f'&group-kind={quote(str(group["kind"]), safe="")}'
        if group.get('ref'):
            url += f'&group-ref={quote(str(group["ref"]), safe="")}'
        stamped_group = group

    return url, request_body, stamped_document, stamped_group, stamped_version


def restamp_document_version(path, version):
    """``path`` with its strict-mode ``document-version`` claim replaced by
    ``version``, or dropped when ``version`` is unknown. For the later requests
    of a batch split past MAX_BATCH_OPS: each op was stamped with the version
    the document had when it was queued, and every request before it has since
    moved the document on."""
    base, _, query = path.partition('?')
    params = [p for p in query.split('&') if p and not p.startswith('document-version=')]
    if version is not None:
        params.append(f'document-version={quote(str(version), safe="")}')
    return f'{base}?{"&".join(params)}' if params else base


# What the transport raises for a request that got no answer: requests' own
# errors, and the socket's, urllib3's and http.client's that get past it.
# Anything else raised on the way (a value json cannot encode, a fault in this
# client) is no network error, and goes up as it is: called "Network error"
# with status 0, a caller's mistake read as core out of reach, which a job
# worker answers by dropping the job to take it up again (REV-SJ1-R2-2).
TRANSPORT_ERRORS = (requests.exceptions.RequestException, OSError, urllib3.exceptions.HTTPError,
                    http.client.HTTPException)


def network_error(e, url, method):
    """The error for a request that got no answer: a timeout, or any other
    failure to reach the server, with ``e`` as its ``original_error``."""
    if type(e).__name__ in ('Timeout', 'ConnectTimeout', 'ReadTimeout'):
        return PlaidAPIError(f'Request timed out at {url}', url=url, method=method,
                             original_error=e)
    return PlaidAPIError(f'Network error: {e} at {url}', url=url, method=method,
                         original_error=e)


def with_retries(client, attempt, *, keyed=False, no_busy_retry=False):
    """Run ``attempt`` with the client's retries: a 503 is retried (unless
    ``no_busy_retry``), and a keyed request whose answer was lost is sent
    again under its key (``retry_unknown``). Each retry is told to the
    ``on_retry`` listeners."""
    on_retry = getattr(client, '_note_retry', None)
    # No retry means no wait for the write lock either.
    busy = {'on_retry': on_retry, **({'retries': 0, 'wait': 0} if no_busy_retry else {})}
    return (retry_unknown(lambda: retry_while_busy(attempt, **busy),
                          getattr(client, 'retry_delays', None), on_retry=on_retry)
            if keyed else retry_while_busy(attempt, **busy))


DOWNLOAD_CHUNK_BYTES = 1 << 16


def _read_download(response, url, method, to_path, on_progress):
    """A streamed response's body, written to ``to_path`` (answering the
    path) or gathered in memory (answering the bytes), ``on_progress`` told
    ``{'loaded', 'total'}`` after each piece. A connection lost partway is the
    client's network error."""
    length = int((response.headers or {}).get('Content-Length') or 0)
    total = length or None
    loaded = 0
    parts = []
    pieces = response.iter_content(chunk_size=DOWNLOAD_CHUNK_BYTES)
    out = open(to_path, 'wb') if to_path is not None else None
    try:
        while True:
            # Only the read is the network's: a failed write is the disk's,
            # and goes up as it is.
            try:
                chunk = next(pieces)
            except StopIteration:
                break
            except TRANSPORT_ERRORS as e:
                raise network_error(e, url, method) from e
            if out is not None:
                out.write(chunk)
            else:
                parts.append(chunk)
            loaded += len(chunk)
            if on_progress is not None:
                on_progress({'loaded': loaded, 'total': total})
    finally:
        if out is not None:
            out.close()
    return to_path if to_path is not None else b''.join(parts)


def json_body(value, default=None) -> bytes:
    """``value`` as a request body: compact JSON in UTF-8, every letter as
    itself, the bytes the JS client's ``JSON.stringify`` sends. Escaped
    (``ensure_ascii``) a non-Latin value took three to six times its size and
    met the server's JSON body cap long before its stored-value cap
    (REV-HFC-5). A string holding a lone surrogate, which UTF-8 cannot carry,
    is sent escaped, as JSON.stringify escapes it."""
    try:
        return json.dumps(value, ensure_ascii=False, separators=(',', ':'),
                          default=default).encode('utf-8')
    except UnicodeEncodeError:
        return json.dumps(value, separators=(',', ':'), default=default).encode('ascii')


def make_request(client, method, path, *, body=None, raw_body=None, form_data=False,
                 query_params=None, no_batch=False, out_of_band=False,
                 own_transaction=False, no_operation=False, skip_response_transform=False,
                 no_auth=False, binary_response=False, audit_message=None,
                 timeout=_UNSET, on_upload_progress=None, versioned=True,
                 no_busy_retry=False, to_path=None, on_download_progress=None,
                 signal=None, _learning_omitted_version=False):
    """Generic request method handling all HTTP logic.

    Args:
        client: PlaidClient instance.
        method: HTTP method.
        path: Request path appended to the client base URL.
        body: Object body, run through transform_request.
        raw_body: Body value passed directly (no transform). Mutually
            exclusive with body.
        form_data: If True, body is multipart form data; skip Content-Type
            header.
        query_params: Dict of query param key/values to append.
        no_batch: If True, raise when made on a batch. Only for calls a
            batch cannot carry at all (see the note at the top of
            this file); never for a read. Nothing here: a call that reached
            this function is going over the wire.
        own_transaction: If True, raise when made on a batch, as
            ``no_batch``, but keyed like any write: a write that is a
            transaction of its own (an import). Nothing here either.
        out_of_band: If True, the call is a signal rather than a write of
            project data: made on a batch it still goes over the wire, and it
            never joins an open logical operation (see the note at the top of
            this file).
        no_operation: If True, the call never joins an open logical operation
            but still queues on a batch like a write. For a broadcast message,
            which is never audited.
        versioned: If False, strict mode does not stamp the call with the
            document version. For a write that carries its own precondition
            (a text edit with ``base``).
        skip_response_transform: Return raw parsed JSON (no transform_response).
        no_auth: Skip Authorization header.
        binary_response: Return raw bytes instead of JSON/text.
        to_path: With ``binary_response``, stream the body into this file
            and return the path, rather than holding it in memory.
        on_download_progress: With ``binary_response``, called with
            ``{'loaded': bytes_read, 'total': content_length}`` (total None
            when unknown) as the body arrives.
        no_busy_retry: If True, a 503 is not retried. For a query: core
            answers 503 when its queue of large queries stays full until the
            query's deadline, and asking again at once only joins the same
            queue.
        on_upload_progress: For a multipart upload, called with
            ``{'loaded': bytes_sent, 'total': body_bytes}`` as the body goes
            up (the JS client's ``on_upload_progress``), which is then
            streamed from memory in blocks.
        signal: For a multipart upload, a ``threading.Event``. Once it is set
            the body stops between two blocks, the call raises
            :class:`UploadAborted`, and nothing is sent again. The body is
            then sent as with ``on_upload_progress``. Set once the whole body
            has gone up, the call may wait for the answer or still raise
            :class:`UploadAborted`, and the server may store the file all the
            same: read the document to know.
    """
    if method != 'GET' and _omitted_strict_document(client):
        _learn_omitted_version(client)
    keyed = takes_idempotency_key(method, out_of_band, no_batch)
    joins = joins_operation(client, method, out_of_band, no_operation)
    # The ids the joined operation minted for what it creates (operation()'s
    # ``minted``): a create refused 409 id-taken for one of them was made by
    # an earlier send of this operation, and answers as made.
    group = getattr(client, '_operation_group', None)
    minted = group['frames'][-1].get('minted') if joins and group is not None else None
    key, pin, record = (next_idempotency_key(client, joins)
                        if keyed else (None, NO_PIN, None))
    url, request_body, _, stamped_group, stamped_version = prepare_request(
        client, method, path, body=body, raw_body=raw_body, form_data=form_data,
        query_params=query_params, out_of_band=out_of_band, no_operation=no_operation,
        audit_message=audit_message, pinned_version=pin, versioned=versioned)
    if keyed:
        record(stamped_version)

    headers = {}
    if not no_auth:
        headers['Authorization'] = f'Bearer {client.token}'
    if not form_data:
        headers['Content-Type'] = 'application/json'
    if keyed:
        headers[IDEMPOTENCY_HEADER] = key

    kwargs = {'method': method, 'url': url, 'headers': headers,
              'timeout': wire_timeout(timeout if timeout is not _UNSET
                                      else getattr(client, 'timeout', DEFAULT_TIMEOUT_S))}

    streamed = binary_response and (to_path is not None or on_download_progress is not None)
    if streamed:
        kwargs['stream'] = True

    encoded_upload = None
    if request_body is not None:
        if form_data:
            # request_body is a dict of {field: file_tuple} for multipart
            kwargs.pop('headers', None)
            kwargs['headers'] = {k: v for k, v in headers.items() if k != 'Content-Type'}
            # Encoded once, by requests' own encoder for ``files=``, and the
            # same bytes sent on every attempt: a file handed over open is at
            # its end after the first send, so a retry that read it again
            # sent an empty file (clients-parity-r1#1).
            from requests.models import RequestEncodingMixin
            encoded_upload, content_type = RequestEncodingMixin._encode_files(
                request_body, None)
            kwargs['headers']['Content-Type'] = content_type
            kwargs['data'] = encoded_upload
        else:
            # Here, not at the top: batch.py imports this module.
            from plaid_client.batch import _unsendable
            kwargs['data'] = json_body(request_body, _unsendable)

    # A write that lands on a held document renews its lock on the server, so
    # its keeper hears of it (document_lock.writes_landed).
    started = writes_started(client) if method != 'GET' and not out_of_band else ()

    def attempt():
        if signal is not None and signal.is_set():
            raise UploadAborted('The upload was stopped')
        if encoded_upload is not None and (on_upload_progress is not None or signal is not None):
            # A fresh body per attempt: a retried upload must start over.
            kwargs['data'] = _ProgressBody(encoded_upload, on_upload_progress, signal)
        try:
            resp = client.session.request(**kwargs)
        except UploadAborted:
            raise
        except TRANSPORT_ERRORS as e:
            if signal is not None and signal.is_set():
                raise UploadAborted('The upload was stopped') from e
            raise network_error(e, url, method)
        note_server_clock(client, getattr(resp, 'headers', None))
        # Raise a 503 from inside so retry_while_busy can see it; every other
        # failure is raised here too and simply propagates.
        if not resp.ok:
            raise build_api_error(resp, url, method)
        return resp

    try:
        response = with_retries(client, attempt, keyed=keyed, no_busy_retry=no_busy_retry)
    except PlaidAPIError as e:
        data = e.response_data if isinstance(e.response_data, dict) else {}
        # Answered as made only for a single create, the one whose answer is
        # the id alone. A bulk or a batch taken so is made whole (it is one
        # transaction), and a caller that sends one decides what it answers
        # (minted_taken, as an assistant's plan does).
        if (minted_taken(e.status, data, minted)
                and isinstance(request_body, dict) and request_body.get('id') == data.get('id')):
            if stamped_group is not None:
                stamped_group['written'] = True
            return transform_response({'id': data['id']})
        if keyed:
            e.idempotency_key = key
        raise
    # The server took it, so the operation's group exists.
    if stamped_group is not None:
        stamped_group['written'] = True

    # Binary response
    if binary_response:
        extract_document_versions(client, response.headers)
        writes_landed(client, started, is_replayed(response.headers))
        if not _learning_omitted_version:
            _learn_omitted_version_quietly(client)
        if streamed:
            return _read_download(response, url, method, to_path, on_download_progress)
        return response.content

    # JSON or text response
    content_type = response.headers.get('content-type', '')
    if 'application/json' in content_type:
        data = response.json()
        extract_document_versions(client, response.headers, data,
                                  historical=bool(query_params and query_params.get('as-of')))
        writes_landed(client, started, is_replayed(response.headers))
        if not _learning_omitted_version:
            _learn_omitted_version_quietly(client)
        answer = data if skip_response_transform else transform_response(data)
        return mark_replayed(answer) if is_replayed(response.headers) else answer
    else:
        extract_document_versions(client, response.headers)
        writes_landed(client, started, is_replayed(response.headers))
        if not _learning_omitted_version:
            _learn_omitted_version_quietly(client)
        return response.text
