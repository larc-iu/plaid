"""Base class for Plaid NLP services.

Generic scaffolding shared by all Plaid services: client/token bootstrap,
service registration, the single-request processing lock, and the CLI run loop.
A concrete service subclasses :class:`BaseService`, declares the tasks it serves
plus a summary and a parameter schema (assembled into ``extras`` automatically),
and implements :meth:`process_request`.

This consolidates what used to be each app's own ``base_service.py`` so every
service across apps builds on one SDK. App-specific frameworks (tokenization,
ASR, …) layer on top of this — they are NOT part of the client.

Two distinct kinds of "arguments", do not conflate them:
  * **CLI/operator args** (argparse) — host, project id, model paths: set once by
    whoever launches the service. Add them via :meth:`add_arguments`.
  * **Per-request user args** — the schema ``parameters`` the end user fills in
    per request, delivered in ``request_data``.
"""

import argparse
import contextlib
import hashlib
import importlib.metadata
import os
import sys
import threading
import time
from abc import ABC, abstractmethod
from typing import Any, Dict, List, Optional

from plaid_client.client import PlaidClient
from plaid_client.document_lock import DocumentLockLost
from plaid_client.http import PlaidAPIError, short_error
from plaid_client.provenance import service_source, stamp_inferred
from plaid_client.service_schema import build_extras, coerce
# requester_message and UNKNOWN_FAILURE live in services.py, beside the code
# that puts a message on the wire: `serve`'s own fallback needs them too and
# this module imports that one, not the other way round. Re-exported here
# because this is where services import them from.
from plaid_client.services import (  # noqa: F401  (Refusal, UNKNOWN_FAILURE, requester_message re-exported)
    Refusal, ServiceRegistrationError, ServiceCancelled, ServiceRequestGone,
    UNKNOWN_FAILURE, requester_message, service_error_message,
)


@contextlib.contextmanager
def progress_heartbeat(response_helper, percent, message, interval_s=20.0):
    """Keep reporting ``message`` while a single blocking call runs.

    A requester gives up after a stretch of SILENCE, not after a long run, so
    one uninterruptible call (loading a model, transcribing an hour of audio,
    parsing a whole document) has to keep talking or it will be given up on
    while it is working.

    Wrap only a call that reports NOTHING itself: the beat runs on its own
    thread, and two threads reporting on one client is a race worth not having.
    A call with a progress callback of its own is already talking. The beat's
    own ``progress`` is a cancellation checkpoint, so a stop ends the beat
    there, and the work's next checkpoint sees the same stop.

    Re-sends the same percent and message, which is what the requester's
    status line already shows: the point is the event, not new words.

    The block is given ``say(message)``, which reports a new message now and
    has the beat repeat it from then on (a model call waiting for a busy
    provider says so, and then gives the old words back). It is a
    cancellation checkpoint like any report, and the beat never reports at
    the same moment.
    """
    if response_helper is None:
        yield lambda m: None
        return
    done = threading.Event()
    lock = threading.Lock()
    said = {'message': message}

    def say(m):
        with lock:
            said['message'] = m
            response_helper.progress(percent, m)

    def beat():
        while not done.wait(interval_s):
            try:
                with lock:
                    response_helper.progress(percent, said['message'])
            except BaseException:
                # A stop landed (or the report failed). The work's own
                # checkpoint carries it from here; the beat has nothing to add.
                return

    thread = threading.Thread(target=beat, daemon=True)
    thread.start()
    try:
        yield say
    finally:
        done.set()
        # A beat already past its wait would otherwise land after the block,
        # over whatever the work reports next, and put the old words back.
        thread.join()


class PhasedProgress:
    """Progress reporting for a run in phases, each a fixed ``(low, high)``
    stretch of the bar, so the bar moves for the same reason on every
    document. A subclass declares its phases as class attributes
    (``READ, WRITE = (2, 10), (10, 100)``) and is built over the request's
    ``ResponseHelper``.

    Without a helper (a script calling the work directly) every method is a
    no-op, so no call site checks for one. ``report`` and ``count`` are
    CANCELLATION CHECKPOINTS (``ResponseHelper.progress`` raises), so every
    report in a write phase sits inside :meth:`critical`.
    """

    def __init__(self, helper=None):
        self._helper = helper

    @staticmethod
    def _percent(phase, fraction):
        low, high = phase
        return int(low + (high - low) * min(max(fraction, 0.0), 1.0))

    def report(self, phase, fraction, message):
        """Report ``message`` at ``fraction`` (0..1) through ``phase``."""
        if self._helper:
            self._helper.progress(self._percent(phase, fraction), message)

    def count(self, phase, done, total, message):
        """Report ``message`` at ``done`` of ``total`` through ``phase``."""
        if self._helper:
            low, high = phase
            self._helper.progress(low + int((high - low) * done / max(total, 1)), message)

    def critical(self):
        """The writes: a stretch that must finish once begun."""
        return self._helper.critical() if self._helper else contextlib.nullcontext()

    def heartbeat(self, phase, fraction, message):
        """Keep saying ``message`` through one blocking call that reports
        nothing of its own (:func:`progress_heartbeat`)."""
        if not self._helper:
            return contextlib.nullcontext(lambda m: None)
        return progress_heartbeat(self._helper, self._percent(phase, fraction), message)


def check_unchanged(client, document_id, version, current=None) -> None:
    """Refuse to write when the document is no longer at ``version``.

    ``version`` is one the REQUEST carries: the version the app asked its
    question at (a re-tokenize that deletes a person's work, with their leave
    for what was counted then). A service reads the document itself only
    once it holds the lock (:func:`locked_for_writes`), so its own read needs
    no such check. ``current`` saves a round trip when the caller has just
    read the document anyway.

    Raises :class:`Refusal` when it differs, so
    nothing is written at all.
    """
    if not version:
        return
    if current is None:
        current = (client.documents.get(document_id) or {}).get('version')
    if current and current != version:
        raise Refusal('The document changed after this run was asked for. Run it again.')


@contextlib.contextmanager
def locked_for_writes(client, document_id, read_version=None, response_helper=None):
    """Hold ``document_id`` for a whole run, and make every write carry the
    version the document has once it is held (strict mode).

    One rule for every service that writes a document (Luke's rulings R15
    and R17, 2026-10-24): take this BEFORE the read the run plans from and
    hold it through the last write, so no edit can land between the read and
    the write however long the model runs. The lock is renewed on a beat for
    as long as the block runs (:mod:`plaid_client.document_lock`). Send the
    result after the block, so the document is free again by the time the
    requester reads it.

    The version is what keeps out a write of this run's own that arrives
    LATE: a batch the client gave up on (a timeout, a lost answer) can still
    land after the block has released the lock and someone has edited the
    document, and it then writes offsets and ids planned against text that is
    gone. Stamped, it is refused with a 409 instead. Each write's answer moves
    the stamp on, so the run's own writes follow one another.

    ``read_version`` is a version the request carries, when the app asked a
    question at it (:func:`check_unchanged`). A document that has moved since
    is refused before anything is read.

    ``response_helper`` is the request's, when the block serves one. Once
    the requester presses Stop and no ``critical()`` block is open, the lock
    is no longer renewed: a run stuck in a model call that never reaches a
    checkpoint lets the document go within the lock window, and a write it
    makes after that is refused. A lock a stop let lapse ends the block in
    :class:`ServiceCancelled`, so the run is reported as stopped. A stopped
    run writes nothing before its next checkpoint, so nothing is left half
    done.

    A request acts only in the project of the channel it came through
    (``response_helper.project_id``), whatever document its body names: a
    document of another project is refused before it is held or read, since
    the service's own account may reach projects the requester cannot.

    Yields the :class:`~plaid_client.document_lock.DocumentLock`. Strict mode
    is put back as it was on the way out.
    """
    should_renew = None
    if response_helper is not None:
        should_renew = lambda: not response_helper.stopping  # noqa: E731
        project_id = getattr(response_helper, 'project_id', None)
        if project_id and (client.documents.get(document_id) or {}).get('project') != project_id:
            raise Refusal('This document is not in this project.')
    try:
        with client.documents.locked(document_id, should_renew=should_renew) as lock:
            current = (client.documents.get(document_id) or {}).get('version')
            check_unchanged(client, document_id, read_version, current=current)
            previous = client.strict_mode_document_id
            if current:
                client.document_versions[document_id] = current
            client.enter_strict_mode(document_id)
            try:
                yield lock
            finally:
                client.strict_mode_document_id = previous
    except DocumentLockLost as lost:
        # A lock a stop let lapse (no renewal failed, so no cause) ends the
        # run as stopped, whether the body then finished with no checkpoint
        # or a write of it was refused.
        if response_helper is not None and lost.cause is None:
            raise ServiceCancelled('The requester stopped this request') from lost
        raise


class HeldRun:
    """What :func:`held_run` yields. Set ``result`` to the run's result, or
    ``refusal`` to the words of a refusal, and it is sent once the document
    is let go."""

    def __init__(self, lock=None):
        self.lock = lock
        self.result = None
        self.refusal = None


@contextlib.contextmanager
def held_run(client, response_helper, document_id, read_version=None):
    """A whole run that reads ``document_id`` and writes it, held by
    :func:`locked_for_writes` from the first read through the last write.

    The body sets ``run.result`` (or ``run.refusal``) and may ``return``
    straight after: either is sent once the block has let the document go,
    so the document is free by the time the requester reads it, and the
    report is no cancellation checkpoint (a stop after the last write has
    nothing left to prevent). An exception sends nothing here: BaseService
    reports it.

    The lock stops being renewed once the requester presses Stop outside the
    run's writes (see :func:`locked_for_writes`).
    """
    with locked_for_writes(client, document_id, read_version, response_helper) as lock:
        run = HeldRun(lock)
        yield run
    if run.refusal is not None:
        response_helper.error(run.refusal)
    elif run.result is not None:
        with response_helper.critical():
            response_helper.progress(100, 'Done')
            response_helper.complete(run.result)


def require_held(client, document_id) -> None:
    """Refuse to go on unless ``document_id`` is held by
    :func:`locked_for_writes`. A writer the service calls (a token or an
    alignment processor) writes under the lock its caller took for the whole
    run, and one called without it would write unlocked."""
    if getattr(client, 'strict_mode_document_id', None) != document_id:
        raise RuntimeError(f'Hold document {document_id} with locked_for_writes before writing it.')


#: The core's default cap on one JSON request body (``[server]
#: max_json_body_mb``, 10 MB), for a server whose ``GET /info`` gives none.
DEFAULT_JSON_BODY_BYTES = 10 * 1024 * 1024


def batch_body_budget(client, share=0.5) -> int:
    """How many bytes of body one batch request may carry: ``share`` of the
    cap the server publishes as ``json-body-bytes`` on ``GET /info``. A write
    that grows with the document (a parse, a draft) splits its batches by
    this, since a batch splits itself at 1,000 operations but never by size,
    and one bulk create is one operation however many entries it holds. The
    rest of the cap is margin for an estimate of the body's size."""
    try:
        reported = (client.server.limits() or {}).get('json_body_bytes')
    except Exception:  # noqa: BLE001 - the limit is then the core's default
        reported = None
    cap = reported if isinstance(reported, int) and reported > 0 else DEFAULT_JSON_BODY_BYTES
    return int(cap * share)


def partly_written(written, total, done, cause) -> RuntimeError:
    """The error of a run that writes a document a group of sentences at a
    time, and failed after ``written`` of ``total`` sentences were written in
    full (``done`` says how: 'parsed', 'drafted'). ``cause`` is said after it
    as the requester would be told it."""
    return RuntimeError(f'{written} of {total} sentences were {done}, each in full. '
                        f'{requester_message(cause)}')


def _refused_as_ended(error, group_id) -> bool:
    """Whether ``error``, or an error it was raised from, is the server
    refusing a write into the operation group ``group_id`` it handed this
    service: a 403 that names the group and says the request ended, or, when
    the server restarted and forgot the request, that another caller started
    it. A refusal for another project is not one of these."""
    seen = set()
    while error is not None and id(error) not in seen:
        seen.add(id(error))
        if getattr(error, 'status', None) == 403:
            data = getattr(error, 'response_data', None) or {}
            said = str(data.get('error') or data.get('message') or '') if isinstance(data, dict) else ''
            if str(group_id) in said and ('request that has ended' in said
                                          or 'started by another user or token' in said):
                return True
        error = error.__cause__ or error.__context__
    return False


def _client_version() -> str:
    try:
        return importlib.metadata.version('larc-plaid-client')
    except importlib.metadata.PackageNotFoundError:
        return '0.0.0'  # a checkout on the path, not an installed release


#: The plaid-client release this process runs on (``0.0.0`` in a checkout).
CLIENT_VERSION = _client_version()


def service_version(path: str) -> str:
    """What a service stamps as its ``provDetail.version``: the plaid-client
    release it ran on and the first 8 hex digits of the SHA-256 of the
    service's own file, ``'1.4.0+3fa9c2d1'``. The file holds the service's
    prompt, rules and defaults, so the hash changes exactly when one of them
    does, and anyone can match it to a commit with
    ``git show <commit>:<path> | sha256sum``. Line endings are read as the
    repository stores them, so a checkout that writes CRLF (Git on Windows)
    stamps what every other machine running the same file stamps. See the
    core manual, "Provenance"."""
    with open(path, 'rb') as fh:
        digest = hashlib.sha256(fh.read().replace(b'\r\n', b'\n')).hexdigest()[:8]
    return f'{CLIENT_VERSION}+{digest}'


def machine_detail(version: str, *, model: Optional[str], **extra) -> Dict[str, Any]:
    """The ``provDetail`` of a machine write: ``model`` names what made the
    prediction (a model name, or a tool and its version such as
    ``stanza==1.9.2``), ``version`` which version of the writer ran (its
    :func:`service_version`), and ``extra`` anything else the writer records
    (language, scores). ``model=None`` is for a writer of rules held in the
    service itself, where the version says everything."""
    out: Dict[str, Any] = {} if model is None else {'model': model}
    out['version'] = version
    out.update(extra)
    return out


def _own_version(cls) -> str:
    """The :func:`service_version` of the file ``cls`` is written in, found
    through its own functions, since a service loaded from a path is not in
    ``sys.modules``. A subclass that defines no function of its own runs its
    parent's code, and has its parent's version."""
    for klass in cls.__mro__:
        if klass is BaseService or klass is object:
            break
        for value in vars(klass).values():
            code = getattr(value, '__code__', None)
            if code is not None:
                try:
                    return service_version(code.co_filename)
                except OSError:
                    return CLIENT_VERSION  # no source on disk to hash
    return CLIENT_VERSION  # a class with no file of its own (built in a REPL)


class BaseService(ABC):
    """Base class for Plaid services.

    Args:
        service_id: Unique id for the service (e.g. ``'tok:nltk-punkt'``).
        service_name: Human-readable name.
        description: Short one-line description.
        tasks: Tasks this service serves (use ``plaid_client.TASKS``).
        summary: Optional rich human description (markdown) for the UI.
        parameters: Optional list of per-request parameter descriptors
            (use ``plaid_client.Param``).
        extras: Optional dict of additional service-specific extras to merge in.
        delegation: Act on the REQUESTER's behalf. The server mints a
            short-lived token for whoever submits each request; this class
            turns it into ``request_data['requester_client']``, a
            ``PlaidClient`` authenticated as that user. Use it (not
            ``self.client``) for everything done for the request, so the work
            runs under the requester's permissions and is attributed to them.
            Readers may drive a delegating service.
        writes, needs, accepts: The products the service makes, must be
            handed, and uses when handed (see ``build_extras`` and
            ``PRODUCTS``).
        field: The field a service that writes ``field`` fills (see
            ``build_extras``).
    """

    def __init__(self, service_id: str, service_name: str, description: str, *,
                 tasks: Optional[List[str]] = None,
                 summary: Optional[str] = None,
                 parameters: Optional[List[Dict[str, Any]]] = None,
                 extras: Optional[Dict[str, Any]] = None,
                 delegation: bool = False,
                 writes: Optional[List[str]] = None,
                 needs: Optional[List[str]] = None,
                 accepts: Optional[List[str]] = None,
                 field: Optional[Dict[str, str]] = None):
        self.service_id = service_id
        self.service_name = service_name
        self.description = description
        self.delegation = delegation
        # What this service stamps as provDetail.version (see service_version).
        self.version = _own_version(type(self))
        self.extras = build_extras(tasks=tasks or [], summary=summary,
                                   parameters=parameters, extra=extras,
                                   delegation=delegation, writes=writes,
                                   needs=needs, accepts=accepts, field=field)
        # Registered, so the admin Services tab says which version is connected.
        self.extras['version'] = self.version
        self.client: Optional[PlaidClient] = None
        # One registration per served project (a service can serve many at once;
        # see :meth:`run`). The lock makes the instance single-flight ACROSS all
        # of them — each project has its own SSE reader thread, so without it two
        # projects' requests could enter :meth:`process_request` (and the shared
        # client's strict-mode and operation state) concurrently.
        self.service_registrations: List[Any] = []
        # Serve-all bookkeeping: which project each registration covers, so the
        # periodic sync pass can diff against the live project list. Failed
        # project ids are remembered only to keep the retry loop from
        # re-printing the same error every pass.
        self._registrations_by_project: Dict[str, Any] = {}
        self._sync_failed_projects: set = set()
        # Projects the server refused for good on the last attempt (no write
        # access, the id belongs to another account), as opposed to ones it
        # could not be reached for, by when (monotonic) that was.
        self._refused_projects: Dict[str, float] = {}
        # Held while a request is handled: each comes on a thread of its own.
        self._processing_lock = threading.Lock()
        # Which projects to serve: a fixed list, or None for "every project the
        # token can access" (serve-all). Set by :meth:`run`.
        self._target_projects: Optional[List[str]] = None
        self._project_names: Dict[str, str] = {}
        # Connection-state reporting. Registrations reconnect on their own, so
        # the operator's only question during an outage is whether it is
        # healing. These keep the answer to two lines per outage no matter how
        # many projects are served, instead of one pair per project.
        self._status_lock = threading.Lock()
        self._disconnected_projects: set = set()
        self._server_unreachable = False

    # --- client bootstrap ---------------------------------------------------

    @staticmethod
    def get_client(api_url: str) -> PlaidClient:
        """Return an authenticated client, reading/prompting for a token.

        Reads a ``.token`` file in the cwd; if absent, prompts and validates,
        then caches it.
        """
        try:
            with open(".token", "r") as f:
                token = f.read().strip()
        except FileNotFoundError:
            while True:
                # Prefer a NAMED API token (web UI: Profile → API Tokens): it
                # doesn't expire, survives password changes, can be revoked on
                # its own, and its name shows up as the actor in the audit log,
                # so rows a service writes are attributable to the machine.
                try:
                    token = input("Enter Plaid API token (create one in the web UI: "
                                  "Profile → API Tokens): ").strip()
                except EOFError:
                    # Started with no terminal, as by systemd or nohup.
                    print("\nNo Plaid API token. Create one in the web UI (Profile → API Tokens) "
                          f"and put it in {os.path.abspath('.token')}.")
                    raise SystemExit(1) from None
                client = PlaidClient(api_url, token)
                # A token the server REJECTS means "try again". A server that
                # cannot be reached says nothing about the token, so take it on
                # trust and let the run loop wait for the server. Otherwise a
                # service could not even be configured while Plaid is down.
                try:
                    _ = client.projects.list_page(limit=1)
                    verdict = "Token valid."
                except PlaidAPIError as e:
                    if e.status:
                        print(f"Plaid rejected that token: {e}")
                        continue
                    verdict = f"Could not reach Plaid to check the token ({e}), keeping it."
                except Exception as e:
                    verdict = f"Could not reach Plaid to check the token ({e}), keeping it."
                with open(".token", "w") as f:
                    f.write(token)
                    print(f"{verdict} Wrote token to .token")
                return client
        return PlaidClient(api_url, token)

    # --- request handling ---------------------------------------------------

    @abstractmethod
    def process_request(self, request_data: Dict[str, Any], response_helper) -> None:
        """Process one service request.

        Args:
            request_data: The request payload. Read declared parameters under the
                same key you put in the schema: each is there, coerced to its
                declared type, default, min and max as the app's dialog
                coerces it (:meth:`coerce_parameters`), so a service restates
                no default. Plus ``requester_id``, the user
                who asked. For a delegating service it also
                carries ``requester_client``, a ``PlaidClient`` authenticated as
                the user who submitted the request, and ``delegated_projects``,
                the projects that client may reach (the request's own first).
                The server refuses it everywhere else.
            response_helper: ``.progress(percent, msg)`` / ``.complete(data)`` /
                ``.error(msg)``; ``.cancelled`` turns True once the requester
                asked for the request to stop (poll it between steps of long
                work; a write under way should finish); ``.request_id``.
        """
        raise NotImplementedError

    def coerce_parameters(self, request_data: Dict[str, Any]) -> Dict[str, Any]:
        """The declared parameters' values in ``request_data``, coerced
        against the schema (:func:`~plaid_client.service_schema.coerce`, the
        twin of the app's ``coerceParamValues``): one left out takes its
        default, a number is clamped, an enum value not offered is the
        default. A string left blank whose declaration has a default takes
        the default, as a number left blank does. The rest of the request
        (document and layer ids) is not a parameter and is not touched, and a
        required value left out is the service's to refuse, in its own words."""
        params = self.extras.get('parameters') or []
        values, _errors = coerce(params, request_data)
        for param in params:
            key = param.get('key')
            if (param.get('type') == 'string' and param.get('default')
                    and isinstance(values.get(key), str) and not values[key].strip()):
                values[key] = param['default']
        return values

    def stamp_detail(self, requester=None, *, model: Optional[str], **extra) -> Dict[str, Any]:
        """The ``provDetail`` of this service's machine writes
        (:func:`machine_detail` at this service's version), with who asked
        added when ``requester`` is given (``Requester.detail``)."""
        detail = machine_detail(self.version, model=model, **extra)
        return requester.detail(detail) if requester is not None else detail

    def stamp(self, requester=None, *, model: Optional[str], **extra) -> Dict[str, Any]:
        """The machine stamp this service's writes carry:
        :func:`~plaid_client.provenance.stamp_inferred` with this service's own
        id as the source (the one its operation's ``ref`` names) and
        :meth:`stamp_detail` as the detail."""
        return stamp_inferred(service_source(self.service_id),
                              detail=self.stamp_detail(requester, model=model, **extra))

    #: Secrets to keep out of anything a requester is shown (a provider API
    #: key, say). Set in :meth:`setup`; see :func:`requester_message`.
    REQUEST_SECRETS: tuple = ()

    def request_error_message(self, error) -> str:
        """What the requester is told when a request fails.

        A :class:`Refusal` is authored: its message was written for the person
        who asked (no gloss field by that name, the document changed, human
        work would be lost), so it goes out as it stands. Anything else, a
        bare ValueError included, is a fault in the service, named by the
        service.
        """
        return service_error_message(error, self.service_name,
                                     secrets=self.REQUEST_SECRETS)

    #: Handle requests concurrently (each on its own thread) instead of
    #: single-flight. Right for an I/O-bound service such as a chat assistant
    #: waiting on a remote model; wrong for a GPU-bound one. A concurrent
    #: service must not touch shared mutable state (including the strict-mode
    #: and operation state on ``self.client``) from :meth:`process_request`;
    #: a delegating one naturally works through the per-request
    #: ``requester_client``.
    CONCURRENT = False

    def handle_service_request(self, request_data: Dict[str, Any],
                               response_helper) -> Optional[threading.Thread]:
        """Wrap :meth:`process_request` with a single-flight lock + error reporting.

        ``serve`` calls this on a thread of its own for each request, so two
        requests, of one project or of two, can race. We REJECT (don't block) a second concurrent
        request: blocking could outlast the requester's response timeout, badly
        so for slow models. The work is CPU/GPU-bound anyway — one at a time is
        the right model. (:attr:`CONCURRENT` services skip the lock and handle
        each request on a thread of its own.)

        Either way the work runs on a thread of its own, so a caller is never
        held by it (``serve`` already calls this off the SSE reader thread,
        which must stay free to read the ``service_cancel`` for the work).
        Single-flight is kept by taking the lock here and releasing it when the
        work ends.

        Returns the thread the work is running on, or ``None`` when the request
        was rejected. ``serve`` ignores it; a test joins it.
        """
        if self.CONCURRENT:
            thread = threading.Thread(target=self._handle_request,
                                      args=(request_data, response_helper), daemon=True)
            thread.start()
            return thread
        if not self._processing_lock.acquire(blocking=False):
            response_helper.error(
                f"{self.service_name} is currently processing another request. "
                f"Please try again later."
            )
            return None

        def run():
            try:
                self._handle_request(request_data, response_helper)
            finally:
                self._processing_lock.release()

        thread = threading.Thread(target=run, daemon=True)
        thread.start()
        return thread

    def _handle_request(self, request_data: Dict[str, Any], response_helper) -> None:
        """One request: delegation, operation-group adoption, process, report."""
        # Delegation: the server's per-request token for the requesting user
        # becomes a client of their own. It is only ever minted for a service
        # that declared ``delegation``, so its absence there is a hard error
        # rather than a silent fall-back to the service's own credentials.
        requester = None
        if isinstance(request_data, dict):
            token = request_data.pop('delegated_token', None)
            if token:
                requester = PlaidClient(self.client.base_url, token)
                # The server's limits as this service read them, kept current
                # by its own connection (see ServerFacts), so a request reads
                # no GET /info of its own.
                facts = getattr(self.client, '_server_facts', None)
                if facts is not None:
                    requester._server_facts = facts
                request_data['requester_client'] = requester
            elif self.delegation:
                response_helper.error(f"{self.service_name} acts on the requester's behalf but "
                                      f"the request carried no delegated token (server too old?)")
                return
        # A requester with an open logical operation propagates it as
        # ``operation_group`` (see ``request_service``); adopt it so this
        # service's writes fold under the requester's audit-log entry. The
        # service's own ``with client.operation(...)`` then flattens into it
        # (outer label wins). Popped so it never reaches process_request as a
        # stray parameter. Adopted on whichever client does the writing.
        #
        # Joined under the requester's name: core labels a group's History
        # entry from its first write, and when the service writes first (igt
        # Transcribe on a document with no transcript yet) that entry would
        # otherwise read "by <operator>" and name the person who asked
        # nowhere. When the requester wrote first, the entry already has its
        # label and this one is not used. The kind and reference come along
        # for the same reason.
        group = request_data.pop('operation_group', None) if isinstance(request_data, dict) else None
        joined = bool(group and isinstance(group, dict) and group.get('id'))
        op_client = requester or self.client
        if joined:
            from plaid_client.workflows.requester import requester_of
            message = group.get('message')
            if message:
                message = requester_of(self.client, request_data).label(message)
            op_client.begin_operation(message, group_id=group['id'],
                                      kind=group.get('kind'), ref=group.get('ref'))
        if isinstance(request_data, dict):
            request_data.update(self.coerce_parameters(request_data))
        try:
            self.process_request(request_data, response_helper)
        except ServiceRequestGone:
            # Nobody stopped it: the server no longer knows the request (this
            # service's channel dropped and the server ended it, or the
            # server restarted), so nobody waits for an answer, and a report
            # would be refused.
            print(f"{self.service_name}: the server no longer knows this request, so its work ended")
        except ServiceCancelled:
            # Asked to stop, and it did. Not a failure: the requester already
            # knows, and whatever was written before the checkpoint stands.
            print(f"{self.service_name}: request stopped by the requester")
            response_helper.stopped()
        except Exception as e:
            if joined and _refused_as_ended(e, group['id']):
                # The server keeps a request's hand-off of its operation only
                # while the request runs. It ended under this service (the
                # channel dropped and the server failed it, or the server
                # restarted), so the rest of its writes were refused. After a
                # restart the server no longer knows the request and names
                # another caller, which is almost never why here.
                print(f"{self.service_name}: the request had already ended when this service wrote "
                      f"(the connection to Plaid dropped or the server restarted), so its writes "
                      f"from then on were refused. The requester was told it failed.")
            elif isinstance(e, Refusal):
                # Written for the person who asked, and expected: one line.
                print(f"{self.service_name}: {e}")
            elif isinstance(e, PlaidAPIError) and e.status == 423:
                # Somebody else holds the document: a refusal the service
                # expects, which the lock acquire words itself (from the
                # server's 423), so one line and no tracebacks.
                print(f"{self.service_name}: {e}")
            else:
                import traceback
                print(f"Error during {self.service_name} processing: {str(e)}")
                traceback.print_exc()
            code = getattr(e, 'code', None) if isinstance(e, Refusal) else None
            if code:
                response_helper.error(self.request_error_message(e), code=code)
            else:
                response_helper.error(self.request_error_message(e))
        finally:
            if joined:
                op_client.end_operation()

    # --- registration + lifecycle ------------------------------------------

    #: How often (seconds) to re-run the reconciliation pass: in serve-all mode
    #: this re-lists projects so ones created after launch get registered on and
    #: deleted ones get dropped. Override on a subclass or instance to tune.
    PROJECT_SYNC_INTERVAL_S = 5.0

    #: How soon to re-run that pass when it could not reach the server. Short,
    #: so a service that outlived a server restart (or was started before the
    #: server came up) picks it back up promptly instead of waiting out a full
    #: sync interval. Registrations that already exist heal on their own, faster
    #: still (see ``ServiceRegistration``).
    SERVER_RETRY_INTERVAL_S = 5.0
    #: How often a project the server refused for good is asked again, in case
    #: access was given since. Each ask is a request the server refuses.
    REFUSED_RETRY_INTERVAL_S = 60.0

    def _project_label(self, project_id: str) -> str:
        """Name (when known) plus id, for operator-facing lines."""
        name = self._project_names.get(project_id)
        return f'{name} ({project_id})' if name else project_id

    def _on_channel_status(self, event: str, project_id: str, detail=None) -> None:
        """Report a registration's connection transitions to the operator.

        A registration re-opens its own channel after a server restart, so the
        only thing the operator needs to know is that it is healing and that
        restarting the service is unnecessary. Reported per SERVICE, not per
        project: an outage prints one "lost" line and one "back" line however
        many projects are served."""
        with self._status_lock:
            if event == 'registered':
                print(f"  Serving project {self._project_label(project_id)}")
            elif event == 'waiting':
                print(f"  Not connected yet for project {self._project_label(project_id)} "
                      f"({detail}). Will keep trying.")
            elif event == 'disconnected':
                first = not self._disconnected_projects
                self._disconnected_projects.add(project_id)
                if first:
                    print(f"  Lost the connection to Plaid ({detail}). Retrying every few "
                          f"seconds. This service re-registers itself as soon as the server "
                          f"is back, so there is no need to restart it.")
            elif event == 'reconnected':
                self._disconnected_projects.discard(project_id)
                if not self._disconnected_projects:
                    print(f"  Reconnected to Plaid, serving "
                          f"{len(self._registrations_by_project)} project(s) again.")
            elif event == 'stopped':
                self._disconnected_projects.discard(project_id)
                reason = str(detail).removesuffix('.')
                print(f"  Stopped serving project {self._project_label(project_id)}: "
                      f"{reason}.")

    def register_service(self, project_id: str):
        """Open the inbound request channel on one project (which registers the
        service for discovery) and start handling work. The standardized
        ``extras`` ride along for discovery. Records and returns the
        ``ServiceRegistration``; call once per project to serve several at once.

        The registration is self-healing: it reopens its channel whenever it
        drops and waits for a server that is not up yet, so this call succeeds
        (and the service stays useful) across server restarts. It raises only
        when retrying cannot help: a bad token, no write access, an unknown
        project."""
        service_info = {
            'service_id': self.service_id,
            'service_name': self.service_name,
            'description': self.description,
        }
        registration = self.client.messages.serve(
            project_id, service_info, self.handle_service_request, self.extras,
            on_status=self._on_channel_status,
        )
        self.service_registrations.append(registration)
        self._registrations_by_project[project_id] = registration
        return registration

    def _target_project_names(self) -> Optional[Dict[str, str]]:
        """The projects this service should be serving, as {id: name}, or None
        if the server could not be asked. In serve-all mode that is every
        accessible project (re-read each pass, so projects created or shared
        after launch are picked up). With explicit ids it is just those, and no
        request is needed."""
        if self._target_projects is not None:
            return {pid: self._project_names.get(pid, '') for pid in self._target_projects}
        try:
            projects = self.client.projects.list()
        except Exception as e:
            # Revoked while the service ran: it can never be served again.
            if getattr(e, 'status', None) == 401:
                self._stop_on_rejected_token(e)
            if not self._server_unreachable:
                self._server_unreachable = True
                print(f"  Cannot reach the Plaid server ({short_error(e)}). Waiting for "
                      f"it to come back, then registering automatically.")
            return None
        if self._server_unreachable:
            self._server_unreachable = False
            print("  Plaid server is reachable again.")
        return {p['id']: p.get('name', '') for p in projects}

    def _sync_served_projects(self) -> bool:
        """One reconciliation pass: make the served set match the target set.

        Registers on every target project not already served — including, in
        serve-all mode, projects created (or shared with this token) after
        launch — and stops registrations whose project is gone (deleted, or
        access revoked) so their supervisors stop retrying a dead channel.
        Per-project failures are non-fatal; the next pass retries them, and a
        project the server refused for good is asked again only every
        :attr:`REFUSED_RETRY_INTERVAL_S`. Failing
        to reach the server leaves the current set untouched (the existing
        registrations are already reconnecting on their own).

        Returns whether the pass could talk to the server."""
        current = self._target_project_names()
        if current is None:
            return False
        self._project_names.update({pid: name for pid, name in current.items() if name})

        # A registration that ended itself (the server refused its channel for
        # good, see ServiceRegistration) is dropped here, so a later pass can
        # register again if the access comes back. It already said why, so the
        # refusal the next attempt meets is not printed a second time.
        for pid, registration in list(self._registrations_by_project.items()):
            if not registration.is_running():
                del self._registrations_by_project[pid]
                try:
                    self.service_registrations.remove(registration)
                except ValueError:
                    pass
                self._sync_failed_projects.add(pid)

        for pid in [pid for pid in self._registrations_by_project if pid not in current]:
            registration = self._registrations_by_project.pop(pid)
            try:
                registration.stop()
            except Exception:
                pass
            try:
                self.service_registrations.remove(registration)
            except ValueError:
                pass
            self._disconnected_projects.discard(pid)
            print(f"  No longer serving project {self._project_label(pid)} "
                  f"(deleted or access revoked)")

        for pid in current:
            if pid in self._registrations_by_project:
                continue
            refused_at = self._refused_projects.get(pid)
            if (refused_at is not None
                    and time.monotonic() - refused_at < self.REFUSED_RETRY_INTERVAL_S):
                continue
            try:
                # Registration announces itself through _on_channel_status.
                self.register_service(pid)
            except ServiceRegistrationError as e:
                # The token, not the project: no project can be served.
                if e.status == 401:
                    self._stop_on_rejected_token(e)
                # Retrying cannot fix this one (bad token, no write access,
                # unknown project). Say so once, then let later passes stay
                # quiet unless it starts working.
                self._refused_projects[pid] = time.monotonic()
                if pid not in self._sync_failed_projects:
                    self._sync_failed_projects.add(pid)
                    print(f"  Cannot serve project {self._project_label(pid)}: {e}")
                continue
            except Exception as e:
                self._refused_projects.pop(pid, None)
                if pid not in self._sync_failed_projects:
                    self._sync_failed_projects.add(pid)
                    print(f"  Cannot serve project {self._project_label(pid)} yet, "
                          f"will keep retrying: {e}")
                continue
            self._sync_failed_projects.discard(pid)
            self._refused_projects.pop(pid, None)
        return True

    def run_service_loop(self, project_sync_interval_s: Optional[float] = None) -> None:
        """Run until Ctrl+C, re-running :meth:`_sync_served_projects` on an
        interval, then stop every registration.

        The loop never exits on its own: registrations reconnect through server
        restarts rather than ending, and in serve-all mode the service keeps
        running even while zero projects are served. A pass that could not reach
        the server is retried after :attr:`SERVER_RETRY_INTERVAL_S` instead of
        the full interval."""
        interval = project_sync_interval_s or self.PROJECT_SYNC_INTERVAL_S
        try:
            next_sync = time.monotonic() + interval
            while True:
                time.sleep(1)
                if time.monotonic() >= next_sync:
                    reached = self._sync_served_projects()
                    next_sync = time.monotonic() + (interval if reached
                                                    else self.SERVER_RETRY_INTERVAL_S)
        except KeyboardInterrupt:
            print(f"\nStopping {self.service_name}...")
        finally:
            for reg in self.service_registrations:
                try:
                    reg.stop()
                except Exception:
                    pass
            print("Service stopped.")

    # --- CLI ----------------------------------------------------------------

    def setup_parser_common_args(self, parser: argparse.ArgumentParser) -> None:
        """Add the args every service needs (project ids + API url).

        Project ids are OPTIONAL: omit them (or pass ``--all``) and the service
        registers on EVERY project the token can access — existing and future,
        since the run loop keeps re-listing projects — so it's discoverable
        everywhere without a launch per project. Pass one or more ids to serve
        just those."""
        parser.add_argument('project_ids', nargs='*', default=[], metavar='PROJECT_ID',
                            help='Project ID(s) to serve. Omit (or pass --all) to '
                                 'serve every accessible project, existing and '
                                 'future.')
        parser.add_argument('--all', action='store_true',
                            help='Serve every project the token can access, '
                                 'including ones created later (the default '
                                 'when no project ID is given).')
        parser.add_argument('--url', default='http://localhost:8080',
                            help='Plaid API URL (default: http://localhost:8080)')

    def add_arguments(self, parser: argparse.ArgumentParser) -> None:
        """Override to add service-specific CLI (operator) arguments."""
        pass

    def create_argument_parser(self) -> argparse.ArgumentParser:
        """Build the CLI parser (common args + :meth:`add_arguments`).

        Subclasses may override this entirely, but overriding
        :meth:`add_arguments` is usually enough.
        """
        parser = argparse.ArgumentParser(description=f'{self.service_name} service')
        self.setup_parser_common_args(parser)
        self.add_arguments(parser)
        return parser

    def setup(self, args) -> None:
        """Override for service-specific setup after arg parsing, before
        registration."""
        pass

    @staticmethod
    def _stop_on_rejected_token(e: Exception) -> None:
        print(f"Plaid rejected this service's token: {e}")
        print("Create an API token in the web UI (Profile → API Tokens) and put "
              "it in .token, or delete .token to be prompted for a new one.")
        raise SystemExit(1)

    def _check_credentials(self) -> None:
        """One cheap call before any expensive :meth:`setup`, to separate the
        two ways a server can refuse us.

        A token the server REJECTS is an operator error worth dying on now,
        rather than after minutes of model loading. A server that is merely
        down is not an error at all: we go on to set up and then wait for it,
        exactly as a running service waits out a restart."""
        try:
            self.client.projects.list_page(limit=1)
        except PlaidAPIError as e:
            if e.status in (401, 403):
                self._stop_on_rejected_token(e)
            self._server_unreachable = True
            print(f"  Plaid is not reachable yet ({short_error(e)}); starting anyway "
                  f"and registering as soon as it answers.")
        except Exception as e:
            self._server_unreachable = True
            print(f"  Plaid is not reachable yet ({short_error(e)}); starting anyway "
                  f"and registering as soon as it answers.")

    def run(self, args=None) -> None:
        """Main entry point: parse args, init client, set up, register on the
        target project(s), loop.

        With no project ids (or ``--all``) the service serves EVERY project the
        token can access — existing and future; with ids, just those. Server side, registration is
        project-scoped (one SSE channel per project), so universal coverage
        means one registration per project; the run loop re-lists projects
        every ``PROJECT_SYNC_INTERVAL_S`` seconds to register on projects
        created after launch (and to drop deleted ones), so new projects are
        covered without a restart. Every registration shares this instance's
        client and single-flight lock, so requests are still handled one at a
        time across all served projects.

        A service outlives the server: an unreachable server is waited for at
        startup, and every registration reopens its channel when the server
        comes back, so restarting Plaid never means restarting its services.
        Only a token the server rejects stops startup.
        """
        # A service is usually run with its output redirected (nohup, systemd,
        # a log file), where stdout is block-buffered: the connection-state
        # lines below would sit in an 8KB buffer for hours, which is exactly
        # when an operator is reading them to decide whether to restart. `run`
        # owns the process, so switch stdout to line buffering for good.
        try:
            sys.stdout.reconfigure(line_buffering=True)
        except Exception:
            pass

        parser = self.create_argument_parser()
        parsed_args = parser.parse_args(args)
        self.client = self.get_client(parsed_args.url)

        project_ids = list(getattr(parsed_args, 'project_ids', None) or [])
        serve_all = getattr(parsed_args, 'all', False) or not project_ids
        self._target_projects = None if serve_all else project_ids

        self._check_credentials()
        self.setup(parsed_args)

        print(f"Registering {self.service_name} (service_id={self.service_id}, "
              f"tasks={self.extras.get('tasks')})…")
        # Initial registration is just the first pass of the same reconciliation
        # the run loop repeats, so a server that is down now is handled the same
        # way as one that goes down later: keep trying.
        self._sync_served_projects()
        self._announce_start(serve_all)
        self.run_service_loop(project_sync_interval_s=self.PROJECT_SYNC_INTERVAL_S)

    def _announce_start(self, serve_all: bool) -> None:
        """Say what the first registration pass came to. A service named
        to projects that all refused it for good (no write access, its id
        belongs to another account) has nothing to wait for, and stops."""
        if serve_all:
            if not self.service_registrations:
                print("  No projects served yet; waiting for projects to appear…")
            print(f"{self.service_name} serving {len(self.service_registrations)} "
                  f"project(s); syncing with the project list every "
                  f"{self.PROJECT_SYNC_INTERVAL_S:g}s. Waiting for requests… "
                  f"(Press Ctrl+C to stop.)")
            return
        targets = list(self._target_projects or [])
        served = len(self._registrations_by_project)
        if targets and all(pid in self._refused_projects for pid in targets):
            print(f"{self.service_name} cannot serve "
                  + ("the project it was given" if len(targets) == 1
                     else f"any of the {len(targets)} projects it was given")
                  + ". Stopping.")
            raise SystemExit(1)
        if served == len(targets):
            where = (f"project {self._project_label(targets[0])}" if len(targets) == 1
                     else f"{len(targets)} projects")
        else:
            where = f"{served} of {len(targets)} projects"
        print(f"{self.service_name} registered on {where}. "
              f"Waiting for requests… (Press Ctrl+C to stop.)")
