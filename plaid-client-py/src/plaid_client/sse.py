import json
import logging
import socket
import threading
import time

import requests

from plaid_client.http import segment, short_error
from plaid_client.transforms import transform_response

logger = logging.getLogger(__name__)

# A live SSE stream is never silent for long: the server sends a keepalive
# comment on service channels (every 25s) and a heartbeat event on the /listen
# bus (every 30s). So if NOTHING arrives for longer than this, the connection is
# dead — the server was killed without closing the socket, the network dropped
# it, or a reconnect caught the server mid-restart (port accepting, app not yet
# streaming) — and we must surface that as a drop so the registration supervisor
# can reopen it. With the old ``timeout=None`` such a silent drop blocked
# ``iter_lines`` (or the header read) forever: ``ready_state`` never reached
# CLOSED, so the supervisor never reconnected and the service never healed.
# Read timeout is comfortably above both server cadences (avoids false trips on a
# healthy idle stream); connect timeout fails a dead port fast so reconnect
# attempts keep cycling instead of wedging.
SSE_READ_TIMEOUT_S = 60.0
SSE_CONNECT_TIMEOUT_S = 10.0


def abort_response(resp):
    """Shut down the TCP socket under a streaming `requests` response so a
    read blocked in another thread's ``iter_lines()`` unblocks immediately.

    ``requests.Response.close()`` does NOT reliably wake a ``recv()`` blocked in
    another thread, so closing a stream that is idle between events can hang
    until the next byte arrives. ``socket.shutdown()`` interrupts it at once.
    The socket's location inside urllib3 varies by version, so probe the known
    shapes (``raw._connection.sock`` then ``raw._fp.fp.raw._sock``) and fall
    back silently. Used by both SSEConnection.close() and the streaming
    request_service() reader."""
    raw = getattr(resp, 'raw', None)
    if raw is None:
        return
    try:
        conn = getattr(raw, '_connection', None)
        sock = getattr(conn, 'sock', None) if conn is not None else None
        if sock is None:
            inner = getattr(getattr(raw, '_fp', None), 'fp', None)
            sr = getattr(inner, 'raw', None)
            sock = getattr(sr, '_sock', None) if sr is not None else None
        if sock is not None:
            sock.shutdown(socket.SHUT_RDWR)
    except Exception:
        pass


def event_payload(event_type, parsed):
    """Project a parsed SSE ``data:`` object onto what a listener callback sees.

    The envelope is API surface and gets the usual ``transform_response``
    recasing. A ``message`` event's ``data`` is NOT: it is opaque application
    data (whatever ``send_message`` was handed), so its keys must survive
    verbatim, exactly as ``metadata`` and ``config`` do elsewhere. Without
    this, a key written ``case-marker`` reaches a Python listener as
    ``case_marker`` and a JavaScript listener as ``caseMarker``, so the same
    broadcast reads differently depending on the reader's language.
    """
    payload = transform_response(parsed)
    if event_type == 'message' and isinstance(parsed, dict) and 'data' in parsed:
        payload['data'] = parsed['data']
    return payload


# Connection failures are reported once at WARNING and then at DEBUG while the
# same failure repeats. A supervisor retries every few seconds for as long as
# the server is away, and a 409 can persist for as long as another instance
# holds the registration, so an outage must not scroll the operator's terminal.
# Cleared when the stream next opens, so the NEXT outage warns again. The URL's
# query string (service metadata) is never logged.
_last_connection_error = {}


def _stream_key(url):
    """Dedup key for a stream: its path, without the query string."""
    return (url or '').split('?', 1)[0]


def _note_connection_opened(url):
    """A stream opened: forget its last failure so the next outage is reported
    at WARNING rather than swallowed as a repeat."""
    _last_connection_error.pop(_stream_key(url), None)


def _log_connection_error(e, url=None):
    status = getattr(getattr(e, 'response', None), 'status_code', None)
    where = _stream_key(url or getattr(getattr(e, 'request', None), 'url', ''))
    if status == 409:
        msg = (f'service registration rejected (409) for {where}: another instance holds '
               f'this service id on the project; will retry until it stops')
    else:
        msg = f'SSE connection error for {where}: {short_error(e)}'
    if _last_connection_error.get(where) == msg:
        logger.debug('%s (repeat)', msg)
    else:
        _last_connection_error[where] = msg
        logger.warning(msg)


def read_events(response, stopped):
    """The events of a streaming response, as ``(event_type, data)`` with
    ``data`` as sent. An event with no type or no data is passed over.
    ``stopped()`` is asked at each line, and ends the reading."""
    event_type = data = ''
    for line in response.iter_lines(decode_unicode=True):
        if stopped():
            return
        if line is None:
            continue
        if line.startswith('event: '):
            event_type = line[7:].strip()
        elif line.startswith('data: '):
            data = line[6:]
        elif line == '' and event_type and data:
            yield event_type, data
            event_type = data = ''


class StreamClosed(ConnectionError):
    """What :attr:`SSEConnection.error` holds when the server ended the stream
    (for instance because its opener lost the right to it), as opposed to a
    close made on this side, which leaves ``error`` None."""


def _tell(client, hook):
    """Tell the client a stream of its own dropped or opened (a stand-in
    client in a test may not listen)."""
    note = getattr(client, hook, None)
    if note is None:
        return
    try:
        note()
    except Exception:  # noqa: BLE001 - the stream must not die of it
        logger.debug('Stream hook %s raised', hook, exc_info=True)


class SSEConnection:
    """SSE connection to the listen endpoint using streaming requests.

    Automatically handles heartbeat confirmations and event parsing. The
    connection runs on a background daemon thread, started in the constructor.

    Constructor args:
        client: PlaidClient instance.
        project_id: Project UUID.
        on_event: Callback (event_type, data). Return True to stop.

    The ``ready_state`` property mirrors the JS readyState values:
    0 (CONNECTING), 1 (OPEN), 2 (CLOSED).

    The constructor returns as soon as the reader thread is started, so
    ``ready_state`` is 0 at that point and the connection's fate is not yet
    known. Callers that need the outcome (a service registration deciding
    whether it is actually online) call :meth:`wait_until_settled`, which
    blocks until the stream is OPEN or has failed, and then read
    :attr:`error` for the reason.
    """

    def __init__(self, client, project_id, on_event, path=None):
        self._start_time = time.time()
        self._is_connected = False
        self._is_closed = False
        self._client_id = None
        self._event_stats = {'audit-log': 0, 'message': 0, 'heartbeat': 0, 'connected': 0, 'other': 0}
        self._stop_event = threading.Event()
        self._response = None
        self._ready_state = 0  # CONNECTING
        # Set once the connection attempt has an outcome (OPEN, or CLOSED
        # because it failed), so a caller can wait for the fate of a
        # connection the constructor only started. `error` holds the
        # exception that closed a failed attempt, or None.
        self._settled = threading.Event()
        self.error = None

        self._client = client
        self._project_id = project_id
        self._on_event = on_event
        # Which stream to open. Defaults to the project audit/message bus
        # (/listen); service request channels pass their own path. Only the
        # /listen stream emits `heartbeat` events needing a POST confirmation —
        # other streams keep themselves alive with ignored SSE comments.
        self._path = path or f'/api/v1/projects/{segment(project_id)}/listen'

        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    @property
    def ready_state(self):
        """Current connection state: 0 CONNECTING, 1 OPEN, 2 CLOSED."""
        return self._ready_state

    def wait_until_settled(self, timeout=None):
        """Block until the connection is OPEN or has failed; return
        ``ready_state``.

        Returns 0 if `timeout` elapsed while still CONNECTING, which is what
        a restarting server looks like: the socket is accepted but nothing has
        answered yet. On 2 (CLOSED), :attr:`error` says why.
        """
        self._settled.wait(timeout=timeout)
        return self._ready_state

    def close(self):
        """Close the connection and abort the underlying stream."""
        if not self._is_closed:
            self._is_closed = True
            self._is_connected = False
            self._ready_state = 2  # CLOSED
            self._settled.set()
            self._stop_event.set()
            # Unblock the reader's iter_lines() first, then release the
            # response — otherwise close() can hang waiting on the in-flight
            # blocking read.
            abort_response(self._response)
            if self._response:
                try:
                    self._response.close()
                except Exception:
                    pass

    def get_stats(self):
        """Return connection statistics.

        Returns:
            A dict with ``duration_seconds``, ``is_connected``, ``is_closed``,
            ``client_id``, ``events`` (per-type event counts), and
            ``ready_state``.
        """
        return {
            'duration_seconds': time.time() - self._start_time,
            'is_connected': self._is_connected,
            'is_closed': self._is_closed,
            'client_id': self._client_id,
            'events': dict(self._event_stats),
            'ready_state': self._ready_state,
        }

    def _send_heartbeat(self):
        if not self._client_id or self._is_closed:
            return
        try:
            requests.post(
                f'{self._client.base_url}/api/v1/projects/{segment(self._project_id)}/heartbeat',
                headers={
                    'Authorization': f'Bearer {self._client.token}',
                    'Content-Type': 'application/json',
                },
                json={'client-id': self._client_id},
                timeout=10,
            )
        except Exception:
            pass

    def _run(self):
        try:
            url = f'{self._client.base_url}{self._path}'
            self._url = url
            headers = {
                'Authorization': f'Bearer {self._client.token}',
                'Accept': 'text/event-stream',
                'Cache-Control': 'no-cache',
            }

            # Finite read timeout so a silently-dropped stream is detected (see
            # SSE_READ_TIMEOUT_S) instead of blocking forever; finite connect
            # timeout so a reconnect to a not-yet-ready server fails fast and
            # retries rather than wedging.
            self._response = requests.get(
                url, headers=headers, stream=True,
                timeout=(SSE_CONNECT_TIMEOUT_S, SSE_READ_TIMEOUT_S))
            self._response.raise_for_status()

            self._is_connected = True
            self._ready_state = 1  # OPEN
            self._settled.set()
            _note_connection_opened(url)
            # After a drop the server may have restarted with other limits.
            _tell(self._client, '_note_stream_opened')

            for event_type, data in read_events(self._response, self._stop_event.is_set):
                try:
                    self._event_stats[event_type] = self._event_stats.get(event_type, 0) + 1

                    if event_type == 'connected':
                        parsed = json.loads(data)
                        self._client_id = parsed.get('client-id') or parsed.get('clientId')
                    elif event_type == 'heartbeat':
                        threading.Thread(target=self._send_heartbeat, daemon=True).start()
                    else:
                        parsed = json.loads(data)
                        should_stop = self._on_event(event_type, event_payload(event_type, parsed))
                        if should_stop is True:
                            self.close()
                            return
                except Exception as e:
                    logger.warning('Failed to parse SSE event data: %s', e)

            if not self._is_closed and not self._stop_event.is_set():
                # The server ended the stream. Say so, so a caller can tell it
                # from a close of its own.
                self.error = StreamClosed('The server closed the stream')

        except Exception as e:
            self.error = e
            if not self._is_closed:
                _log_connection_error(e, getattr(self, '_url', None))
        finally:
            # Ended without a close() of this side's own: a drop.
            dropped = not self._is_closed
            self._is_connected = False
            self._is_closed = True
            self._ready_state = 2  # CLOSED
            self._settled.set()
            if dropped:
                _tell(self._client, '_note_stream_dropped')
