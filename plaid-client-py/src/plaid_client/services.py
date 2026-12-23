"""Service coordination: discovery + server-mediated request/response RPC.

All of this runs OFF the broadcast bus (`/listen` + `/message`). A service is
present exactly while its inbound request channel (SSE) is open — that channel
is the registration; there is no separate registry or heartbeat. Discovery is a
synchronous GET. Work requests are addressed: a service receives them on its
channel and reports back via plain POSTs that the server relays to the one
waiting requester.
"""
import contextlib
import json
import logging
import os
import re
import threading
import time
import urllib.parse
import uuid

import requests
import urllib3.exceptions as urllib3_exceptions

from plaid_client.http import PlaidAPIError, retry_unknown, segment, short_error
from plaid_client.sse import SSE_CONNECT_TIMEOUT_S, abort_response
from plaid_client.transforms import transform_request, transform_response

logger = logging.getLogger(__name__)

# An absolute URL anywhere in an error message, with the phrase that introduces
# it (`... at http://host/api/v1/spans`, requests' `... for url: http://...`).
# Client and transport errors name the endpoint they called, which is the
# service operator's business and not the requester's.
_URL_IN_TEXT = re.compile(r'(?:\s+(?:at|for url:?))?\s*\b[a-zA-Z][\w+.-]*://\S+')

#: What a requester is told when an exception carries no message of its own.
#: Naming the Python class instead would say nothing they can act on.
UNKNOWN_FAILURE = 'The service could not finish this request.'


def requester_message(error, secrets=()) -> str:
    """One line about a failure that is safe to show the person who asked.

    Strips absolute URLs (so an internal host never reaches a requester's
    screen) and any ``secrets`` given (a model provider's API key can come
    back inside its own error text). The full exception, with its traceback,
    still goes to the operator's log: this is the requester's half only.

    A network failure is reported as one, rather than as urllib3's retry
    chain: the requester can do nothing with the latter and it names hosts.
    Only a connection that never opened is "could not be reached". A write
    whose answer never came (a reset, a read timeout) may have been saved,
    and says so (:data:`UNKNOWN_OUTCOME`).
    """
    if isinstance(error, PlaidAPIError):
        # Status 0 is also a refusal the client makes itself, before anything
        # is sent (a misplaced batch ref, a batch submitted twice). Only one
        # with the network's own error under it is a network failure.
        if not error.status and getattr(error, 'original_error', None) is not None:
            return _network_failure(error)
        text = str(error)
        if error.url:
            text = text.replace(f' at {error.url}', '').replace(error.url, '')
        text = text.strip().rstrip(' ,:;')
        return _redact(text, secrets) or (f'HTTP {error.status}' if error.status
                                          else UNKNOWN_FAILURE)
    text = _URL_IN_TEXT.sub('', str(error) or '').strip().rstrip(' ,:;')
    return _redact(text, secrets) or UNKNOWN_FAILURE


#: A write sent to the server whose answer never came back.
UNKNOWN_OUTCOME = 'The Plaid server did not answer. This change may or may not have been saved.'

#: The server was never reached, so nothing was sent.
UNREACHABLE = 'The Plaid server could not be reached.'

# A few reads travel as a POST (a query, a token count, token profiles, a layer rule check, the
# values a rule would refuse, signing in, looking an invite up), and saved
# nothing either way. The JS twin and plaid-ui's errors.js keep the same list
# (tests/test_read_posts.py holds the three equal).
_READ_POSTS = re.compile(r'/api/v1/(?:query|query/token-counts|login|invites/lookup|(?:token|span|relation)-layers/[^/?#]+/constraints/(?:check|refused-values)|token-layers/[^/?#]+/profiles)(?:[?#]|$)')


def _never_connected(error) -> bool:
    """Whether a status-0 failure happened before a connection opened: a
    refused connection, a name that did not resolve, a connect timeout.
    Nothing was sent then. Anything else (a reset, a read timeout) came
    after the request went out."""
    seen = set()
    cause = getattr(error, 'original_error', None)
    while cause is not None and id(cause) not in seen:
        seen.add(id(cause))
        if isinstance(cause, (requests.exceptions.ConnectTimeout, urllib3_exceptions.ConnectTimeoutError)):
            return True
        # requests wraps urllib3's MaxRetryError, whose ``reason`` is the
        # failure itself (NewConnectionError is a ConnectTimeoutError).
        reason = getattr(cause, 'reason', None)
        if isinstance(reason, urllib3_exceptions.ConnectTimeoutError):
            return True
        args = getattr(cause, 'args', ())
        cause = (args[0] if args and isinstance(args[0], BaseException)
                 else cause.__cause__ or cause.__context__)
    return False


def _network_failure(error) -> str:
    method = str(getattr(error, 'method', '') or '').upper()
    url = str(getattr(error, 'url', '') or '')
    if _never_connected(error):
        return UNREACHABLE
    if method and method not in ('GET', 'HEAD') and not _READ_POSTS.search(url):
        return UNKNOWN_OUTCOME
    return 'The Plaid server did not answer.'


class Refusal(ValueError):
    """A request refused in words written for the person who asked (no gloss
    field by that name, the document changed, human work would be lost).
    Only a Refusal is authored (:func:`service_error_message`): a bare
    ValueError is some library failing (a bad unpack, ``int('x')``, a JSON
    decode), so it reaches the requester as a fault named by the service. A
    Refusal is logged as one line, with no traceback. It is a ValueError so
    that code which catches one, as it did before Refusal, still catches it.

    ``code``, when given, goes out beside the sentence (``helper.error``), so
    an app that knows it words the refusal in its own language."""

    def __init__(self, *args, code=None):
        super().__init__(*args)
        self.code = code


def service_error_message(error, service_name='', secrets=()) -> str:
    """What the requester is told when a request fails, named by the service.

    A :class:`Refusal` is authored: its message was written for the person who
    asked (no gloss field by that name, the document changed, human work would
    be lost), so it goes out as it stands. Anything else, a bare ValueError
    included, is a fault in the service, named by the service.

    Every path that reports a failed request goes through here: ``BaseService``
    for a service built on it, and ``serve``'s own fallback for one written
    directly against the channel.
    """
    text = requester_message(error, secrets=secrets)
    if isinstance(error, Refusal) or not service_name:
        return text
    return f'{service_name}: {text}'


def _redact(text: str, secrets) -> str:
    for secret in secrets or ():
        if secret and len(str(secret)) >= 8:
            text = text.replace(str(secret), '[redacted]')
    return text.strip()

# How long to wait for a channel-open attempt to declare itself (headers back,
# or the attempt failed). Comfortably above the SSE connect timeout so a
# refused port settles well within it.
_OPEN_SETTLE_TIMEOUT_S = SSE_CONNECT_TIMEOUT_S + 5.0

# HTTP statuses that mean "this registration will never work as configured":
# a bad token, a token without write access to the project, a project that does
# not exist. Retrying those forever would hide an operator error, so they are
# raised out of `serve` instead, and a reconnect refused with one ends the
# registration (the server closes a channel whose opener lost the right to
# it). Everything else (the server being down or restarting, a 5xx, a 409 from
# an instance that has not let go yet) is transient, and the registration
# keeps retrying. The JS client's serve() uses the same set.
_PERMANENT_STATUSES = frozenset({400, 401, 403, 404, 405, 422})


#: This process, as its service channels name it to the server
#: (``instance-id``), minted once. The server lets a channel that comes back
#: after a drop go on with the requests the dropped one was serving only when
#: it names the same process, so a restarted or second process of a service
#: never inherits work it does not have. The JS twin is ``INSTANCE_ID``.
INSTANCE_ID = str(uuid.uuid4())


def _new_instance_id():
    """A forked child is another process, so another instance."""
    global INSTANCE_ID
    INSTANCE_ID = str(uuid.uuid4())


if hasattr(os, 'register_at_fork'):
    os.register_at_fork(after_in_child=_new_instance_id)


class ServiceRegistrationError(RuntimeError):
    """A service registration failed for a reason retrying cannot fix (bad
    token, insufficient permissions, unknown project)."""

    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


def discover_services(client, project_id):
    """Discover the services seen on a project — a synchronous GET.

    Returns every service ever registered on the project: currently connected
    ones carry ``online: True``; previously-seen offline ones carry
    ``online: False`` plus a ``last_seen_at`` stamp. Callers that need a
    service they can actually submit work to should filter on ``online``. A
    connected service also names who runs it, as the caller sees it:
    ``runner_name`` (the runner's display name), ``run_by_you``, and
    ``serves_you``, whether it would take the caller's requests on this
    project. A delegating service serves members other than its runner only
    where the runner is a maintainer or an admin. Every entry whose id an
    account holds gives its display name in ``claimed_by_name``, and in
    ``claimed_by_you`` whether that account is the caller's. An admin also
    gets the account in ``claimed_by`` (see :func:`release_service`), and an
    entry with ``seen: False`` for each held id whose registration was
    forgotten.
    """
    return client.messages._request('GET', f'/api/v1/projects/{segment(project_id)}/services')


def discard_service(client, project_id, service_id):
    """Forget a previously-seen (offline) service: removes its row from the
    project's persistent registry. Maintainer-only; 409 if the service is
    currently connected (it would just re-register)."""
    # out_of_band: the registry is not project data (see the note at the top
    # of http.py).
    return client.messages._request(
        'DELETE',
        f'/api/v1/projects/{segment(project_id)}/services/{segment(service_id)}',
        out_of_band=True)


def release_service(client, project_id, service_id):
    """Release a service id from the account that first registered it on the
    project. A service id belongs to that account, and the server refuses any
    other account's registration (403) until an admin releases it. The next
    account to register it then claims it. Deactivating the account releases
    every id it holds. Admin-only; 409 while the service is connected, 404
    when no account holds it. The JS twin is
    ``releaseService``."""
    # out_of_band: the registry is not project data (see the note at the top
    # of http.py).
    return client.messages._request(
        'DELETE',
        f'/api/v1/projects/{segment(project_id)}/services/{segment(service_id)}/owner',
        out_of_band=True)


def _report_event(client, project_id, request_id, body):
    """POST a progress/result/error event for an in-flight request; the server
    relays it to the waiting requester. The JS twin is ``reportRequestEvent``.

    out_of_band: these are signals to whoever is waiting, not writes to the
    project (see the note at the top of http.py). A service may report them
    on the batch it is filling, where queueing them would hold every one back
    until submit, deliver none at all if the batch aborts, and take slots in
    the batch's results. The requester would hear nothing and wait out its
    idle timeout on work that had already finished.
    """
    client.messages._request(
        'POST',
        f'/api/v1/projects/{segment(project_id)}/service-requests/'
        f'{segment(request_id)}/events',
        body=body, out_of_band=True)


def _error_status(error):
    """HTTP status behind a failed channel-open attempt, or None if it failed
    below HTTP (connection refused, timeout, DNS)."""
    return getattr(getattr(error, 'response', None), 'status_code', None)


def _server_reason(error):
    """The ``error`` a refused channel-open's body gave, or None."""
    response = getattr(error, 'response', None)
    try:
        said = response.json()
    except Exception:
        return None
    why = said.get('error') if isinstance(said, dict) else None
    return why if isinstance(why, str) else None


def _error_summary(error):
    """Why a channel-open attempt failed, for the operator. A 409 gets its own
    wording because it is the one failure another OPERATOR causes. A refusal
    that gave its reason says it (a service id another account holds says
    whose it is), as the JS client's ``serve`` does."""
    status = _error_status(error)
    if status == 409:
        return 'another instance of this service is already connected (409)'
    reason = _server_reason(error)
    if status and reason:
        return f'HTTP {status}: {reason}'
    return short_error(error)


class ServiceRegistration:
    """Handle for a running service created by ``serve``.

    Holds the inbound request channel (SSE) the service receives work on.
    Holding that channel open IS the registration — there is no separate
    registry entry or heartbeat. A supervisor thread reopens the channel if it
    drops (e.g. the server restarted), so the service self-heals: a restarted
    server is picked up within a few seconds of coming back, with no need to
    restart the service.

    Attributes:
        service_info: The registered metadata
            (service_id, service_name, description, extras).
    """

    def __init__(self, service_info, connection, client=None, project_id=None,
                 service_id=None, open_channel=None, on_status=None):
        self.service_info = service_info
        self._connection = connection
        self._client = client
        self._project_id = project_id
        self._service_id = service_id
        self._open_channel = open_channel  # () -> SSEConnection, to (re)open the channel
        self._running = True
        self._stop_event = threading.Event()
        self._supervisor_thread = None
        # The threads requests are handled on, the finished ones pruned as
        # each new one starts (a test joins them).
        self._workers = []
        # Last state REPORTED through `_on_status`, so an outage produces one
        # "lost" line and one "back" line however many retries it took.
        self._on_status = on_status
        self._connected = False
        self._ever_connected = False

    # --- status reporting ---------------------------------------------------

    def _report(self, event, detail=None):
        """Announce a connection-state transition to the owner (BaseService
        prints these). Never let a listener's failure disturb the supervisor."""
        if not self._on_status:
            return
        try:
            self._on_status(event, self._project_id, detail)
        except Exception:
            logger.debug('Service status listener raised', exc_info=True)

    def _note_connected(self):
        """Report a channel that is verifiably open. The first success is a
        registration. A later one (after the server went away and came back) is
        a reconnection, including the case where the very first attempt had to
        wait for a server that was not up yet."""
        if self._connected:
            return
        first = not self._ever_connected
        self._connected = True
        self._ever_connected = True
        self._report('registered' if first else 'reconnected')

    def _note_disconnected(self, detail):
        if not self._connected:
            return
        self._connected = False
        self._report('disconnected', detail)

    def _start_supervisor(self, check_interval_s=3.0):
        """Spawn a daemon thread that reopens the request channel whenever it
        drops (e.g. the server restarted). Reopening the channel re-registers
        the service server-side, so presence and reachability come back
        together.

        Each attempt is VERIFIED: the reopened stream is only treated (and
        reported) as connected once the server has actually answered it. An
        attempt made while the server is down settles as CLOSED within the
        connect timeout and the next tick tries again, indefinitely, so a
        service left running through an outage of any length still comes back.

        An attempt the server REFUSES for a reason retrying cannot fix (see
        ``_PERMANENT_STATUSES``: a revoked token, lost write access, a deleted
        project) ends the registration and reports ``'stopped'``."""
        def loop():
            while not self._stop_event.wait(timeout=check_interval_s):
                if not self._running:
                    break
                conn = self._connection
                # ready_state: 0 CONNECTING (an attempt is in flight, leave it
                # alone), 1 OPEN (nothing to do), 2 CLOSED (dropped or failed,
                # since stop() would have ended the loop via _stop_event).
                if conn is None or conn.ready_state != 2 or not self._open_channel:
                    continue
                self._note_disconnected(_error_summary(getattr(conn, 'error', None)))
                if not self._running:
                    break
                try:
                    self._connection = conn = self._open_channel()
                except Exception as e:
                    # The channel opener does not normally raise (it hands back
                    # a connection that settles asynchronously), so this is an
                    # unexpected local failure. Retry on the next tick.
                    logger.warning('Service channel reconnect failed for %s: %s',
                                   self._service_id, e)
                    continue
                settled = conn.wait_until_settled(timeout=_OPEN_SETTLE_TIMEOUT_S)
                if not self._running:
                    # stop() landed while this attempt was in flight, so it
                    # closed the connection this one replaced. Close ours too,
                    # or the service would stay registered server-side.
                    conn.close()
                    break
                if settled == 1:
                    self._note_connected()
                elif settled == 2 and _error_status(conn.error) in _PERMANENT_STATUSES:
                    self.stop()
                    self._report('stopped', _error_summary(conn.error))
                    break

        self._supervisor_thread = threading.Thread(target=loop, daemon=True)
        self._supervisor_thread.start()

    def stop(self):
        """Stop serving: close the request channel (which deregisters the
        service server-side)."""
        self._running = False
        self._stop_event.set()
        if self._connection:
            self._connection.close()

    def is_running(self):
        """Return whether the service is still running (it keeps running, and
        keeps retrying, while the server is unreachable)."""
        return self._running

    def is_connected(self):
        """Return whether the request channel is open RIGHT NOW, i.e. whether
        the server currently sees this service as online."""
        conn = self._connection
        return bool(self._running and conn is not None and conn.ready_state == 1)


def serve(client, project_id, service_info, on_service_request, extras=None,
          on_status=None):
    """Register a service and handle incoming work requests.

    Opens the service's dedicated request channel — which registers it for
    discovery (presence = open channel) — and handles work on it. For each
    request, runs
    ``on_service_request(data, response_helper)`` where ``response_helper`` has
    ``progress(percent, msg)`` / ``complete(data)`` / ``error(err)``. Each
    request runs on a thread of its own, never on the channel's reader thread,
    which must stay free to read the ``service_cancel`` that stops it. So two
    requests can run at once, as in the JavaScript client, and share the
    client with each other (its strict mode, operation group and document
    locks among them): a handler that must take one at a time keeps its own
    lock (``BaseService`` refuses a second).

    If ``extras`` declares ``delegation: True`` the server mints a short-lived
    token for whoever submits each request and the handler's ``data`` carries
    it as ``delegated_token``; build a ``PlaidClient`` on it to act as that
    user (their permissions, their name in the audit log). Readers may drive a
    delegating service; a plain one is writer-only.

    A server that is DOWN is not an error here: the returned registration keeps
    retrying (see :meth:`ServiceRegistration._start_supervisor`) and connects
    as soon as the server answers, so a service may be started before the
    server and survives any number of server restarts. Only a failure that
    retrying cannot fix (a bad token, no write access, an unknown project)
    raises :class:`ServiceRegistrationError`.

    Args:
        client: PlaidClient instance.
        project_id: Project UUID.
        service_info: Dict with service_id, service_name, description.
        on_service_request: Handler callback (data, response_helper).
        extras: Optional additional metadata.
        on_status: Optional callback ``(event, project_id, detail)`` for
            connection-state transitions, where event is ``'registered'``,
            ``'reconnected'``, ``'disconnected'``, ``'waiting'``, or
            ``'stopped'`` when a reconnect is refused for a reason retrying
            cannot fix, which ends the registration. Called once per
            transition, not once per retry.

    Returns:
        A ServiceRegistration with stop(), is_running() and is_connected().

    Raises:
        ServiceRegistrationError: the registration cannot succeed as
            configured (bad token, insufficient permissions, unknown project).
    """
    if extras is None:
        extras = {}
    service_id = service_info['service_id']
    service_name = service_info['service_name']
    description = service_info.get('description', '')

    full_info = {'service_id': service_id, 'service_name': service_name,
                 'description': description, 'extras': extras}
    registration = ServiceRegistration(full_info, None, client=client,
                                       project_id=project_id, service_id=service_id,
                                       on_status=on_status)

    # Discovery metadata rides the channel's query string — opening the channel
    # is the registration. Keep wire keys kebab-case (transform extras too) so
    # they round-trip like the rest of the API.
    params = {'service-name': service_name, 'description': description, 'instance-id': INSTANCE_ID}
    if extras:
        params['extras'] = json.dumps(transform_request(extras))
    query = urllib.parse.urlencode({k: v for k, v in params.items() if v})
    channel_path = (f'/api/v1/projects/{segment(project_id)}/services/'
                    f'{segment(service_id)}/requests')
    if query:
        channel_path = f'{channel_path}?{query}'

    def open_channel():
        return client.messages.listen(project_id, on_event, path=channel_path)

    # The requests this channel is serving, by id, each with the event a
    # `service_cancel` sets. The handler reads it as ``helper.cancelled``;
    # whether to stop is the handler's decision (a write under way should
    # finish), and the request still ends with whatever it reports.
    cancels = {}
    cancels_lock = threading.Lock()

    def on_event(event_type, event_data):
        if not registration._running:
            return True
        if not isinstance(event_data, dict):
            return
        if event_type == 'service_cancel':
            with cancels_lock:
                flag = cancels.get(event_data.get('request_id'))
            if flag is not None:
                flag.set()
            return
        # Beyond that the channel carries `connected` (ignored) and `service_request`.
        if event_type != 'service_request':
            return
        req_id = event_data.get('request_id')
        if not req_id:
            return
        req_data = event_data.get('data')
        # A delegating service (extras ``delegation: True``) gets a short-lived
        # token for the REQUESTING user with each request; surface it beside
        # the payload so the handler can act as that user (BaseService turns it
        # into ``request_data['requester_client']``), with the projects that
        # token reaches (``delegated_projects``: the request's own project
        # first, then the others the requester named and can read). Every
        # service is told who asked (``requester_id``), delegating or not.
        # ``project_id`` is the project of this channel, the one core checked
        # the requester may write: it replaces any the body names, so a
        # service acts in no other project, and the document lock refuses a
        # document of another one (``locked_for_writes``).
        delegated = event_data.get('delegated_token')
        delegated_projects = event_data.get('delegated_projects')
        requester = event_data.get('requester_id')
        if isinstance(req_data, dict):
            req_data = {**req_data,
                        **({'delegated_token': delegated} if delegated else {}),
                        **({'delegated_projects': delegated_projects} if delegated_projects is not None else {}),
                        **({'requester_id': requester} if requester else {}),
                        'project_id': project_id}
        cancel_flag = threading.Event()
        # Set when the server answers 404 for this request: it no longer
        # knows it, so nobody waits for the work and nobody asked it to stop.
        gone_flag = threading.Event()
        with cancels_lock:
            cancels[req_id] = cancel_flag
        channel_project_id = project_id

        class ResponseHelper:
            """Helper passed to the request handler for replying.

            Attributes:
                request_id: The request being served.
                requester_id: The user who submitted it.
                project_id: The project of the channel it came through,
                    the only one the request may act in.
                cancelled: True once the requester asked for the request to
                    stop, or the server no longer knows it (``gone``). A
                    long-running handler polls this between steps.
                gone: True once the server answered a report on the request
                    with 404: it no longer knows the request (its service
                    channel dropped and the server ended it, or the server
                    restarted), so nobody waits for the work, and nobody
                    asked it to stop (a stop the requester asked for wins).
            """
            request_id = req_id
            requester_id = requester
            project_id = channel_project_id

            _scope = CancelScope(cancel_flag.is_set, gone_flag.is_set)

            cancelled = property(lambda self: self._scope.cancelled)
            gone = property(lambda self: gone_flag.is_set() and not cancel_flag.is_set())
            stopping = property(lambda self: self._scope.stopping)
            raise_if_cancelled = lambda self: self._scope.raise_if_cancelled()  # noqa: E731
            critical = lambda self: self._scope.critical()  # noqa: E731

            def _finished(self):
                with cancels_lock:
                    cancels.pop(req_id, None)

            def progress(self, percent, msg='', **extra):
                """Send a progress update for the in-flight request. Extra
                keyword fields ride in the progress payload (a chat service
                sends the reply text so far as ``text=``).

                **This is a cancellation checkpoint**: it raises
                :class:`ServiceCancelled` if the requester has stopped the
                request, so a service that reports progress through its work
                is cancellable without doing anything else. Wrap writes in
                ``critical()`` to hold it off.

                A request the server answers 404 for is one it no longer
                knows (it ended, or the server restarted and forgot it), so
                nobody is waiting for the work: the next checkpoint raises
                :class:`ServiceRequestGone`, a :class:`ServiceCancelled` that
                says nobody asked for the stop (``gone``). Any other failure
                to send is only logged.
                """
                self.raise_if_cancelled()
                try:
                    _report_event(client, project_id, req_id,
                                  {'status': 'progress',
                                   'progress': {'percent': percent, 'message': msg, **extra}})
                except Exception as e:
                    if getattr(e, 'status', None) == 404:
                        if not gone_flag.is_set():
                            logger.warning('The server no longer knows request %s, so its work ends', req_id)
                        gone_flag.set()
                    else:
                        logger.warning('Failed to send progress update')

            def _send_last(self, body, what):
                """Send the request's last word, unless the server no longer
                knows the request: it would answer 404 again. Sent again
                while its answer goes missing: the requester would otherwise
                wait out its whole silence timeout on work that ended. One
                that landed the first time is answered 404 the second, which
                like any other 404 says nobody waits for it."""
                self._finished()
                if gone_flag.is_set():
                    return
                try:
                    retry_unknown(lambda: _report_event(client, project_id, req_id, body),
                                  getattr(client, 'retry_delays', None),
                                  on_retry=getattr(client, '_note_retry', None))
                except Exception as e:
                    if getattr(e, 'status', None) != 404:
                        logger.warning('Failed to send %s message', what)

            def complete(self, data=None):
                """Send the final successful result for the request."""
                self._send_last({'status': 'completed', 'data': data}, 'completion')

            def stopped(self, data=None):
                """End the request because it was asked to stop.

                Reported as a normal result carrying ``stopped: True``, so a
                client can tell "you stopped it" from "it broke".
                """
                self._send_last({'status': 'completed', 'data': {**(data or {}), 'stopped': True}}, 'stop')

            def error(self, error, code=None):
                """Send an error response for the request, with ``code`` beside
                it when given (a refusal's, which the requester's error carries).

                Every failure a requester is shown goes out through here,
                whoever reports it, so the scrub lives here rather than only in
                ``serve``'s fallback: a service that catches its own exception
                and calls ``helper.error(exc)`` would otherwise put the endpoint
                the client called, or the Python class that raised, on the
                requester's screen. Already-sanitized text passes through
                unchanged.
                """
                data = {'error': requester_message(error)}
                if code:
                    data['code'] = code
                self._send_last({'status': 'error', 'data': data}, 'error')

        helper = ResponseHelper()

        def run():
            try:
                on_service_request(req_data, helper)
            except ServiceRequestGone:
                # The server no longer knows the request: nobody waits for an
                # answer, and nobody asked it to stop.
                logger.info('Service %s: request %s ended, the server no longer knows it', service_id, req_id)
                helper._finished()
            except ServiceCancelled:
                # Asked to stop, and it did. Not a failure: the requester already
                # knows, and whatever was written before the checkpoint stands.
                helper.stopped()
            except Refusal as e:
                # Written for the person who asked, and expected: one line.
                logger.info('Service %s refused request %s: %s', service_id, req_id, e)
                helper.error(service_error_message(e, service_name))
            except Exception as e:
                # What reaches the requester is the sanitized half: the raw text
                # names the endpoint the client called and, for an exception with
                # no message of its own, the Python class that raised it. Neither
                # is the requester's business, and the operator's log below keeps
                # the whole thing.
                logger.exception('Service %s failed request %s', service_id, req_id)
                helper.error(service_error_message(e, service_name))

        # Off the reader thread (H2-11-2): the service_cancel for this request
        # comes down the same channel, and is read only while the reader is free.
        worker = threading.Thread(target=run, name=f'plaid-service-request-{req_id}', daemon=True)
        registration._workers = [t for t in registration._workers if t.is_alive()] + [worker]
        worker.start()

    # Open the inbound request channel; this registers the service for
    # discovery (presence = open channel). The opener hands back a connection
    # whose fate is decided asynchronously, so wait for the verdict rather than
    # assuming an object means a live registration.
    try:
        connection = open_channel()
    except Exception as e:
        raise RuntimeError(f'Failed to open service channel: {e}')

    registration._connection = connection
    registration._open_channel = open_channel

    state = connection.wait_until_settled(timeout=_OPEN_SETTLE_TIMEOUT_S)
    if state == 2:
        error = connection.error
        status = _error_status(error)
        if status in _PERMANENT_STATUSES:
            raise ServiceRegistrationError(
                f"Cannot serve '{service_id}' on project {project_id}: "
                f'{_error_summary(error)}', status=status)
        # Transient: the server is down, restarting, or still holding a stale
        # registration. Hand back a registration that keeps trying.
        registration._report('waiting', _error_summary(error))
    elif state == 1:
        registration._note_connected()

    registration._start_supervisor()
    return registration


class CancelScope:
    """The cancellation half of a :class:`ResponseHelper`.

    Split out from the transport so it can be reasoned about (and tested) on
    its own: it is just a flag, a depth counter, and one rule about when a
    checkpoint is allowed to raise.
    """

    def __init__(self, is_cancelled, is_gone=None):
        self._is_cancelled = is_cancelled
        # The server no longer knows the request (see ``ResponseHelper.gone``).
        self._is_gone = is_gone or (lambda: False)
        # Depth of nested `critical()` blocks; while non-zero, a checkpoint
        # will not raise.
        self._critical_depth = 0

    @property
    def cancelled(self):
        """True once the requester has asked the request to stop, or the
        server no longer knows it."""
        return bool(self._is_cancelled()) or bool(self._is_gone())

    @property
    def stopping(self):
        """True once a stop is asked for and no ``critical()`` block is open:
        the next checkpoint will raise."""
        return self.cancelled and self._critical_depth == 0

    def raise_if_cancelled(self):
        """Stop here if the requester has asked the request to stop.

        Raises :class:`ServiceCancelled`, or :class:`ServiceRequestGone`
        when the server no longer knows the request. A no-op inside
        ``critical()``. Call it in a long loop that reports no progress; a
        loop that does report progress is already checked.
        """
        if self.stopping:
            if self._is_gone() and not self._is_cancelled():
                raise ServiceRequestGone('The server no longer knows this request')
            raise ServiceCancelled('The requester stopped this request')

    @contextlib.contextmanager
    def critical(self):
        """A stretch that must finish once begun, usually the writes.

        Checkpoints inside it do not raise, so a half-written document is
        never left behind. Cancellation still takes effect at the first
        checkpoint after the block.
        """
        self._critical_depth += 1
        try:
            yield
        finally:
            self._critical_depth -= 1


class ServiceCancelled(BaseException):
    """Raised inside a handler when the requester has asked it to stop.

    Cooperative cancellation: nothing interrupts a handler, so the request ends
    at the next point the handler looks. ``ResponseHelper.progress`` is that
    point, which is why a long service that already reports progress needs no
    changes at all. ``serve`` catches this and ends the request as *stopped*
    rather than *failed*.

    Inherits :class:`BaseException`, NOT ``Exception``, for the same reason
    ``asyncio.CancelledError`` does: a handler that wraps its work in
    ``except Exception`` — which most do, to report a failure — would otherwise
    swallow the stop and report it as an error, and a stop caught inside a
    per-item loop would be shrugged off and the loop would carry on. A
    ``finally`` still runs, so cleanup is unaffected.
    """


class ServiceRequestGone(ServiceCancelled):
    """Raised at a checkpoint when the server no longer knows the request: it
    answered 404 to a progress report, because the service's channel dropped
    and the server ended the request, or the server restarted. Nobody waits
    for the work, and nobody asked it to stop.

    A subclass of :class:`ServiceCancelled`, so a service that catches only
    that still ends its work at the checkpoint as before. One that tells the
    two apart (an assistant recording how a turn ended) catches this first.
    ``serve`` reports nothing for it, since the server would answer 404.
    """


def request_service(client, project_id, service_id, data, timeout=10.0, on_progress=None,
                    request_id=None, on_accepted=None, project_ids=None, no_operation=False):
    """Submit work to a service and await its result.

    Streams the service's progress + result back over a single server-mediated
    response (no broadcast). ``timeout`` is in seconds and measures SILENCE:
    how long the service may say nothing. Every event it sends starts the clock
    again, so this does not cap a long run. None, 0 or a negative number is no
    limit, as for every other timeout. Raises ``RuntimeError`` if no
    service is currently connected (503) or the service reports an error,
    :class:`PlaidAPIError` when the server refuses the request (its message
    ends with the server's reason, its ``response_data`` is the body), and
    ``TimeoutError`` on timeout.
    ``on_progress``, if given, is called with each progress payload
    (``{'percent', 'message'}``).

    The request outlives this call: on a timeout (or a dropped connection)
    the service goes on, and the result can be collected later with
    :func:`attach_service_request` given the request id, which
    ``on_accepted`` receives as soon as the server has taken the request.
    Pass ``request_id`` (a UUID you mint) to know the id before submitting;
    submitting an id that names a request you already made rejoins it
    instead of starting another. Errors that leave the request alive carry
    ``pending = True``: a timeout, a dropped connection, a proxy's 502 or 504,
    a stream that ends without a result. An error without it is the end of
    the request. With ``request_id``, a request whose answer went missing is
    rejoined by that id a few times before the error is raised. One the server
    answers it does not have is over: an error with ``request_gone = True``
    when it had taken it (a restart forgets what it was running), otherwise
    the first error, without ``pending``.

    ``project_ids`` names other projects the request is about, beside
    ``project_id``. A delegating service's token is scoped to ``project_id``
    and to those of them the requester can read, and reaches nothing else.

    ``no_operation`` carries no open operation: the service's writes are a
    group of their own, not part of whatever operation the client has open.
    """
    url = (f'{client.base_url}/api/v1/projects/{segment(project_id)}/services/'
           f'{segment(service_id)}/requests')
    query = {}
    if request_id:
        query['request-id'] = request_id
    if project_ids:
        query['project-ids'] = ','.join(project_ids)
    if query:
        url += '?' + urllib.parse.urlencode(query)
    # Propagate an open logical operation (client.begin_operation) to the
    # service: its writes then fold under the requester's audit-log entry
    # (BaseService adopts the id around process_request). Its kind and
    # reference go too, so a service that writes before the requester does
    # still records them.
    #
    # ``no_operation`` sends none: the service starts a group of its own. For a
    # request that is its own action whatever else is under way, such as
    # approving an assistant's plan or starting a service run. The client holds
    # one open operation, so without it an operation open at that moment would
    # take in every write the request makes, under its kind.
    group = None if no_operation else getattr(client, '_operation_group', None)
    if group is not None and isinstance(data, dict):
        carried = {'id': group['id'], 'message': group['message']}
        carried.update({k: group[k] for k in ('kind', 'ref') if group.get(k)})
        data = {**data, 'operation_group': carried}
    body = transform_request(data) if data is not None else None
    # Set once the server is known to have taken the request.
    taken = threading.Event()

    def accepted(rid):
        taken.set()
        if on_accepted:
            on_accepted(rid)

    def submit():
        try:
            resp = requests.post(url, headers=_stream_headers(client), json=body, stream=True,
                                 timeout=(10, None))
        except Exception as e:
            # The POST may or may not have reached the server. Treat it as alive:
            # rejoining a request that was never made simply 404s.
            raise _lost_answer(RuntimeError(f'Failed to submit service request: {e}'))

        if resp.status_code == 503:
            resp.close()
            # ``not_live`` (with ``service_id``) lets a caller say it in the
            # service's own name, as the JS client's ``notLive`` does.
            err = RuntimeError(f"No live service '{service_id}' on this project")
            err.not_live, err.service_id = True, service_id
            raise err
        if not resp.ok:
            raise _refusal(resp, 'Service request', url, 'POST')
        return _await_stream(resp, timeout, on_progress, accepted)

    # A request whose id is known is rejoined when its answer goes missing, so
    # a run the service took and finished is not reported failed.
    if not request_id:
        return submit()
    # A rejoined request is one the server has, so it has been taken: its
    # ``on_accepted`` is called as the attach opens, in case the submit's own
    # `accepted` was lost with its answer.
    return _rejoin_lost(
        submit,
        lambda: _attach(client, project_id, request_id, timeout, on_progress,
                        lambda: accepted(request_id)),
        taken.is_set)


def attach_service_request(client, project_id, request_id, timeout=10.0, on_progress=None):
    """Rejoin a request made earlier (by this user) and await its result:
    the latest progress is replayed, then the result comes, or at once if the
    request already finished. Raises :class:`PlaidAPIError` with status 404
    when the request is unknown or expired (the server keeps a finished
    request's result for a while, not forever), ``RuntimeError`` if the
    service reported an error, ``TimeoutError`` on timeout. As with
    :func:`request_service`, ``timeout`` is how long the service may be silent
    (None, 0 or a negative number: no limit), and an error carrying ``pending = True`` means the request is still there
    to rejoin again."""
    return _attach(client, project_id, request_id, timeout, on_progress)


def _attach(client, project_id, request_id, timeout, on_progress, on_opened=None):
    """The attach, with ``on_opened`` called once the server has answered it
    with the request's stream, which says the server has the request."""
    url = (f'{client.base_url}/api/v1/projects/{segment(project_id)}/service-requests/'
           f'{segment(request_id)}')
    try:
        resp = requests.get(url, headers=_stream_headers(client), stream=True, timeout=(10, None))
    except Exception as e:
        raise _lost_answer(RuntimeError(f'Failed to attach to service request: {e}'))
    if not resp.ok:
        raise _refusal(resp, 'Attach to service request', url, 'GET')
    if on_opened:
        try:
            on_opened()
        except Exception:
            pass
    return _await_stream(resp, timeout, on_progress, None)


def cancel_service_request(client, project_id, request_id):
    """Ask the service to stop a request made earlier (by this user). The
    request still ends with whatever the service then reports, on the stream
    of whoever is awaiting it. 404 if unknown or expired, 409 once finished.

    out_of_band: a DELETE, but not a write. It signals a running service and
    changes no project data (see the note at the top of http.py).
    """
    return client.messages._request(
        'DELETE',
        f'/api/v1/projects/{segment(project_id)}/service-requests/{segment(request_id)}',
        out_of_band=True)


def _stream_headers(client):
    return {
        'Authorization': f'Bearer {client.token}',
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream',
    }


def _refusal(resp, what, url, method):
    """The error for a service route's answer that is not ok, as the JS
    client builds it: a :class:`PlaidAPIError` whose message ends with the
    server's reason (``{error}`` in the body), with the body as
    ``response_data``. A proxy's 502 or 504 is no answer from the server: the
    request may have been taken, and the service may be running it, so that
    error is marked still running (:func:`_lost_answer`)."""
    status = resp.status_code
    reason = getattr(resp, 'reason', '') or ''
    try:
        said = resp.json()
    except Exception:  # noqa: BLE001 - a body that is not JSON says nothing
        said = None
    resp.close()
    said = said if isinstance(said, dict) else None
    why = f": {said['error']}" if said and isinstance(said.get('error'), str) else ''
    err = PlaidAPIError(f'{what} failed: HTTP {status} {reason}{why}', status=status, url=url,
                        method=method, response_data=said, status_text=reason)
    return _lost_answer(err) if status in (502, 504) else err


def _still_running(exc):
    """Mark an error as one that leaves the request ALIVE on the server: a
    timeout, a dropped connection. The service goes on working and its result
    still waits under the request id, so a caller holding that id can rejoin it
    with :func:`attach_service_request`, and must not forget the id the way it
    forgets a request that really ended. An error without ``pending`` is the
    end of the request."""
    exc.pending = True
    return exc


def _lost_answer(exc):
    """A still-running error whose cause is that the ANSWER went missing: the
    request could not be sent or read to its end, or a proxy answered for the
    server (502, 504). Not a timeout, which is the caller's own choice to stop
    waiting. A submit whose answer was lost rejoins its request
    (:func:`_rejoin_lost`)."""
    exc.lost_answer = True
    return _still_running(exc)


# How long to wait before each attempt to rejoin a request whose answer was lost.
REJOIN_DELAYS_S = (1.0, 3.0, 9.0)


def _rejoin_lost(submit, attach, is_taken):
    """``submit()``, then attach to the request it made while its answer is
    the one that went missing. Each attempt whose answer goes missing too
    waits a little longer before the next. Attaching follows a request the
    server took to its end.

    A 404 says the server does not have it. Once ``is_taken()``, the server
    has forgotten it (a restart): it is over. Before then it may still be on
    its way in, so the remaining attempts are made, and one never found never
    reached the server: the first error stands, and is the end of it."""
    try:
        return submit()
    except Exception as err:
        if not getattr(err, 'lost_answer', False):
            raise
        first = err
    last = first
    missing = False
    for wait in REJOIN_DELAYS_S:
        time.sleep(wait)
        try:
            return attach()
        except Exception as err:
            missing = getattr(err, 'status', None) == 404
            if missing and is_taken():
                gone = RuntimeError('The server no longer has this request.')
                gone.request_gone = True
                raise gone from first
            if not missing and not getattr(err, 'lost_answer', False):
                raise
            if not missing:
                last = err
    if not missing:
        raise last
    first.pending = first.lost_answer = False
    raise first


def _await_stream(resp, timeout, on_progress, on_accepted):
    """Read a request stream to its terminal event (shared by submit and
    attach): the `accepted` event names the request, `progress` events are
    handed to ``on_progress``, and `result` / `error` end it."""
    result = {'value': None, 'error': None, 'code': None, 'resolved': False, 'pending': False}
    done = threading.Event()
    # When the service last said anything. The deadline below is measured from
    # here, not from the start of the run.
    last_word = {'at': time.monotonic()}

    def reader():
        event_type = ''
        data_buf = ''
        try:
            for line in resp.iter_lines(decode_unicode=True):
                if done.is_set():
                    break
                if line is None:
                    continue
                if line.startswith('event: '):
                    event_type = line[7:].strip()
                elif line.startswith('data: '):
                    data_buf = line[6:]
                elif line == '' and event_type and data_buf:
                    payload = transform_response(json.loads(data_buf))
                    last_word['at'] = time.monotonic()  # it spoke, so it is not hung
                    if event_type == 'accepted':
                        if on_accepted:
                            try:
                                on_accepted(payload.get('request_id'))
                            except Exception:
                                pass
                    elif event_type == 'progress':
                        if on_progress:
                            try:
                                on_progress(payload.get('progress'))
                            except Exception:
                                pass
                    elif event_type == 'result':
                        result['value'] = payload.get('data')
                        result['resolved'] = True
                        done.set()
                        return
                    elif event_type == 'error':
                        result['error'] = payload.get('error') or 'Service request failed'
                        if isinstance(payload.get('code'), str):
                            result['code'] = payload['code']
                        result['resolved'] = True
                        done.set()
                        return
                    event_type = ''
                    data_buf = ''
            if not result['resolved']:
                result['error'] = 'Service closed the connection without a result'
                result['pending'] = True
                done.set()
        except Exception as e:
            if not result['resolved']:
                result['error'] = f'Service request stream error: {e}'
                result['pending'] = True
                done.set()

    thread = threading.Thread(target=reader, daemon=True)
    thread.start()

    # `timeout` is IDLE time, meaning how long the service may say nothing. It
    # is not a deadline on the run: a service that is reporting its progress is
    # not hung. As a cap on the whole run this killed working transcriptions and
    # handed the document back as editable while the service went on writing.
    # None, 0 or a negative number is no limit, as for every other timeout.
    unlimited = not (isinstance(timeout, (int, float)) and not isinstance(timeout, bool)
                     and timeout > 0)
    finished = False
    while unlimited:
        if done.wait(timeout=1.0):
            finished = True
            break
    while not finished:
        remaining = timeout - (time.monotonic() - last_word['at'])
        if remaining <= 0:
            break
        if done.wait(timeout=remaining):
            finished = True
            break
    # Tear down the stream (unblocks the reader's iter_lines immediately).
    abort_response(resp)
    try:
        resp.close()
    except Exception:
        pass

    if not finished:
        raise _still_running(TimeoutError(f'Service request timed out after {timeout}s of silence'))
    if result['error']:
        err = RuntimeError(result['error'])
        # A refusal's code, when the service sent one beside its sentence.
        err.code = result['code']
        # The stream ended or broke before the service's last word: the
        # answer went missing, not the request.
        raise _lost_answer(err) if result['pending'] else err
    return result['value']
