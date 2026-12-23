"""Drive a ``BaseService`` REQUEST HANDLER end to end, with no server.

This is how to test a service you have written. A service's pure helpers are
easy to test on their own, but the handler is where the contract lives (what
it writes, what it refuses, when it takes the lock, what it reports and how
many times), and it is reached only through
``BaseService.handle_service_request`` -- the one funnel every failure and
every stop passes through. So a handler test drives that, on the thread the
server would, rather than calling ``process_request`` directly.

Three pieces::

    from plaid_client import testing

    service = testing.load_service(SERVICES / 'my_service.py')
    service.client = testing.FakeClient([a_document])
    helper = testing.run(service, {'document_id': 'd1'})

    assert helper.errors == []
    assert [kind for kind, _ in service.client.writes] == ['tokens.bulk_create']

``load_service`` imports the service by path, standing in for the heavy model
libraries it imports at module level. ``FakeClient`` is enough of a
``PlaidClient`` to answer a handler and record everything it is asked to do,
in order, modelling the two things a handler test must get right: a batch
ABORTS on an exception, and ``locked()`` releases however the block ends.
``Helper`` stands in for ``serve``'s ``ResponseHelper`` with its real
cancellation semantics: ``progress`` is a cancellation checkpoint, a real
``CancelScope`` is behind ``critical()``, and EVERY terminal report is
remembered, so a test can see a request reported twice.

``FakeClient`` also answers a caller that works on a whole project, such as
plaid-agent's assistants: given its documents as a dict by id, a project, an
audit log, guidelines and comments, it reads them back and records every
write in the same ``(kind, payload)`` log.

Where the fake and the real client meet, the fake is the stricter: a write
is run through the real method first, so a call PlaidClient would refuse is
refused here the same way, and a batch refuses what the real batch refuses.
What it does NOT do is keep the documents up to date: a write is recorded,
not applied, and a later read sees the fixture as it was given. Nor does it
lose a lock, apply an ``as_of`` read, or check that an id exists before a
write names it. A delete is the exception in one way: what core would delete
with it (nested tokens, emptied spans and links, their relations) is read off
the fixture into ``cascaded``, and ``cascaded_work()`` keeps the part that is
someone's work, so a test can see what a delete takes beyond what it names. A
layer rule's remedy (``same-ancestor``, ``coextensive``) is not modelled.

It lives in the shipped package rather than beside the tests because a
test-only copy had no home either app could import from, and the two apps kept
byte-identical copies of it instead.

Its JavaScript twin is plaid-client-js's ``testing.js``, shipped as
``@larc-iu/plaid-client/testing``: ``fakeClient`` there is a real
``PlaidClient`` on a recording transport, as ``FakeClient`` here runs each
write through the real method first. ``timed`` and ``within_factor_of`` here,
``timed`` and ``withinFactorOf`` there and in plaid-core's
``plaid.test-helpers`` bound a slow case against a small one timed in the
same run, where a fixed number of seconds fails on a loaded runner.

A test of the client itself, below the bundles, puts a ``recording_session``
on a real ``PlaidClient``: each request is kept as ``requests`` was given it
and answered with a ``Response``, nothing sent. ``FakeCore`` is a small core
over a real socket, for what only one shows: a stream that drops, a cap that
changes across a restart.
"""

import contextlib
import copy
import fnmatch
import importlib.util
import inspect
import itertools
import json
import pathlib
import re
import threading
import time
import types
import sys
from datetime import datetime, timezone

from requests.structures import CaseInsensitiveDict

from plaid_client import client as _client
from plaid_client import operations as _operations
from plaid_client.document_lock import DocumentLock
from plaid_client.batch import BatchRef
from plaid_client.http import PlaidAPIError, segment
from plaid_client.ids import normalize_user_id, uuid7
from plaid_client.metadata_ops import apply_metadata_ops
from plaid_client.provenance import PROV_KEY, PROVENANCE_KEYS, is_machine, is_protected
from plaid_client.services import CancelScope, requester_message
from plaid_client.transforms import transform_request, transform_response


def load_service(path, fake_modules=None):
    """Import a service module from its ``.py`` file.

    A service is a script, not an installed module, so a test names its path::

        SERVICES = pathlib.Path(__file__).resolve().parent.parent
        service = load_service(SERVICES / 'my_service.py')

    ``fake_modules`` stands in for the heavy model libraries a service imports
    at module level (whisper, torch), so a suite runs in seconds and does not
    depend on a model being installed. The service keeps the object it
    imported, so the stand-ins come back out of ``sys.modules`` once the
    import is done.
    """
    path = pathlib.Path(path)
    saved = {}
    for mod_name, module in (fake_modules or {}).items():
        saved[mod_name] = sys.modules.get(mod_name)
        sys.modules[mod_name] = module
    try:
        spec = importlib.util.spec_from_file_location(path.stem, path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        for mod_name, prior in saved.items():
            if prior is None:
                sys.modules.pop(mod_name, None)
            else:
                sys.modules[mod_name] = prior


class Helper:
    """What a service reports to, with the real cancellation semantics."""

    request_id = 'r1'
    requester_id = 'asker@x.com'

    def __init__(self, stop_when=None, project_id=None):
        #: the project of the channel the request came through, which
        #: ``locked_for_writes`` holds the document to (None: not checked)
        self.project_id = project_id
        #: every terminal report, as ('completed', payload) / ('error', text)
        self.reports = []
        #: every progress update, as (percent, message)
        self.beats = []
        self.codes = []
        #: called with each (percent, message); returning True presses Stop,
        #: which the NEXT checkpoint sees -- the way a stop arrives over the
        #: channel while the work is running.
        self._stop_when = stop_when
        self._stopped = False
        self._scope = CancelScope(lambda: self._stopped)

    # -- the cancellation surface, as ResponseHelper exposes it --
    @property
    def cancelled(self):
        return self._scope.cancelled

    @property
    def stopping(self):
        return self._scope.stopping

    def raise_if_cancelled(self):
        self._scope.raise_if_cancelled()

    def critical(self):
        return self._scope.critical()

    def stop(self):
        """The requester pressed Stop."""
        self._stopped = True

    # -- reporting --
    def progress(self, percent, msg='', **extra):
        self.raise_if_cancelled()
        self.beats.append((percent, msg))
        if self._stop_when and self._stop_when(percent, msg):
            self._stopped = True

    def complete(self, data=None):
        self.reports.append(('completed', data))

    def stopped(self, data=None):
        self.reports.append(('completed', {**(data or {}), 'stopped': True}))

    def error(self, err, code=None):
        # The real helper scrubs here, whoever reports: a service that catches
        # its own exception reaches the requester the same way.
        self.reports.append(('error', requester_message(err)))
        #: each error's code, None where it had none, in the order reported
        self.codes.append(code)

    # -- what a test asks --
    @property
    def errors(self):
        return [text for kind, text in self.reports if kind == 'error']

    @property
    def results(self):
        return [data for kind, data in self.reports if kind == 'completed']

    @property
    def messages(self):
        return [msg for _, msg in self.beats]


def run(service, request, helper=None):
    """Drive one request the way the server does, and wait for it to end."""
    helper = helper or Helper()
    thread = service.handle_service_request(dict(request), helper)
    assert thread is not None, 'the request was rejected before it ran'
    thread.join(30)
    assert not thread.is_alive(), 'the handler never finished'
    return helper


def checked_ops(ops):
    """A metadata patch as the server takes it, a list of ops (see
    ``plaid_client.metadata_ops``), refused here as there when it is not."""
    if not isinstance(ops, list):
        raise PlaidAPIError('HTTP 400 A metadata patch is a list of ops', status=400)
    try:
        apply_metadata_ops({}, ops)
    except ValueError as e:
        raise PlaidAPIError(f'HTTP 400 {e}', status=400)
    return ops


def as_fragment(ops):
    """A recorded metadata patch read back as the object it writes, a key an
    op deletes reading as None, so a test can look a key up."""
    out = {}
    for op in checked_ops(ops):
        node = out
        *parents, last = op['path']
        for k in parents:
            node = node.setdefault(k, {})
        node[last] = op['value'] if op['op'] == 'set' else None
    return out


def timed(f, *, warm=0, runs=1):
    """``(f(), the milliseconds it took)``. With ``warm``, ``f`` runs that many
    times first, untimed. With ``runs``, that many runs are timed and the
    quickest kept, which a pause for garbage collection or another process
    touches least. Only for an ``f`` that can run again."""
    for _ in range(warm):
        f()
    best = None
    for _ in range(runs):
        t0 = time.perf_counter()
        value = f()
        ms = (time.perf_counter() - t0) * 1000
        if best is None or ms < best[1]:
            best = (value, ms)
    return best


def within_factor_of(factor, small_ms, big_ms, *, floor_ms=1, label=None):
    """Fail unless ``big_ms`` is under ``factor`` times ``small_ms``, two cases
    timed on the same machine in the same run. A loaded runner slows both, so
    the bound holds where a fixed number of seconds fails. Pick the cases so
    that the fault the test guards against grows the ratio well past
    ``factor``: a scan of every row per row goes from 10 to 100 when the big
    case is ten times the small one. ``small_ms`` counts as at least
    ``floor_ms``, so a case too quick to time cannot make the bound nothing.
    Returns ``big_ms``."""
    if not big_ms < factor * max(small_ms, floor_ms):
        raise AssertionError(f'{label + ": " if label else ""}{big_ms:.0f} ms, not under {factor} '
                             f"times the small case's {small_ms:.0f} ms")
    return big_ms


def _now_iso():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def _payload(args, kwargs):
    """What a call records: its one positional argument bare, several as a
    tuple, or ``{'args', 'kwargs'}`` when it was given keywords."""
    if kwargs:
        return {'args': args, 'kwargs': kwargs}
    return args[0] if len(args) == 1 else args


def _root(writer):
    """The client behind a writer, which is the client itself or a batch on it."""
    return getattr(writer, 'client', writer)


def _find_entity(tree, entity_id):
    """The first dict anywhere in the fixture ``tree`` whose ``id`` is
    ``entity_id``, as it was given (the fake never writes the fixture), or
    None."""
    stack = [tree]
    while stack:
        node = stack.pop()
        if isinstance(node, dict):
            if node.get('id') == entity_id:
                return node
            # Not into metadata: an id there is user data, not an entity.
            stack.extend(reversed([v for k, v in node.items() if k != 'metadata']))
        elif isinstance(node, (list, tuple)):
            stack.extend(reversed(node))
    return None


def _refused_values(documents, layer_id, rule, limit):
    """What core's ``refused-values`` answers for the layer ``layer_id`` of
    the fixture ``documents``: the stored values a value-set ``rule`` would
    refuse, an unconfirmed machine value let stay. The fake keeps no audit
    log, so it knows no import, copy or restore, and refuses those values."""
    from plaid_client.constraints import value_parts, value_set_allows
    counts, parts_of = {}, {}
    stack = [documents]
    while stack:
        node = stack.pop()
        if isinstance(node, dict):
            if node.get('id') == layer_id:
                for row in (node.get('spans') or []) + (node.get('relations') or []):
                    v, meta = row.get('value'), row.get('metadata') or {}
                    if value_set_allows(rule, v) or is_machine(meta):
                        continue
                    key = json.dumps(v, sort_keys=True)
                    counts[key] = counts.get(key, 0) + 1
                    if not isinstance(v, str):
                        parts_of[key] = []
                    elif rule.get('parts') == 'first':
                        parts_of[key] = value_parts(v, rule.get('delimiters'))[:1]
                    else:
                        parts_of[key] = [p for p in value_parts(v, rule.get('delimiters'))
                                         if p not in set(rule.get('values') or [])]
            stack.extend(v for k, v in node.items() if k != 'metadata')
        elif isinstance(node, (list, tuple)):
            stack.extend(node)
    rows = sorted(counts.items(), key=lambda kv: (-kv[1], str(json.loads(kv[0]))))
    return {'count': sum(counts.values()), 'value_count': len(rows),
            'values': [{'value': json.loads(k), 'parts': parts_of[k], 'count': n}
                       for k, n in rows[:limit or 20]]}


def _refusal(root, status, text, method, path):
    """An error spelled as the real client spells one the server sent."""
    url = f'{root.base_url}{path}'
    return PlaidAPIError(f'HTTP {status} {text} at {url}', status=status, url=url,
                         method=method, response_data={'error': text})


class _Sent(Exception):
    """The request a real resource method made, caught before it went out."""

    def __init__(self, method, path, options):
        super().__init__(method, path)
        self.method = method
        self.path = path
        self.options = options


class _Wire:
    """What a real resource method is built on here in place of a client:
    the first request it makes is caught, not sent."""

    def _request(self, method, path, **options):
        raise _Sent(method, path, options)


def _request_of(real_cls, method, args, kwargs):
    """The request the REAL ``real_cls.method(*args, **kwargs)`` would make,
    as a ``_Sent``, or None for a method that makes none when called (a
    context manager, a generator). A call the real method refuses raises its
    TypeError here, so the fake takes exactly the arguments the client does."""
    try:
        getattr(real_cls(_Wire()), method)(*args, **kwargs)
    except _Sent as sent:
        return sent
    return None


class _Batch:
    """The batch a caller writes on (``client.batched()`` / ``client.batch()``):
    the same resources as the fake client, recording into this batch's queue
    rather than the client's log until it submits. A write made on the client
    itself is never held by an open batch. A read made on a batch answers from
    the client.

    It refuses what the real ``PlaidBatch`` refuses: a write once it has been
    submitted or aborted, a second submit, nesting, a user-data write. A
    batch holding a single delete of an id an earlier delete in it already
    took, single or bulk, fails its submit with the 404 the server answers,
    and nothing in it is recorded. A guideline written on
    it changes the rows only when it submits, and an ``expected_updated_at``
    that no longer matches refuses the whole batch then."""

    def __init__(self, client):
        self.client = client
        self.queued = []
        self.results = []
        self.open = True
        self._effects = []
        self._cascade = []
        self._deleted = set()
        self._refused = None
        for name in client.RESOURCES:
            setattr(self, name, Resource(self, name))
        # The client's own resources, bound to this batch so their writes
        # queue. One a test swapped in for its own is used as it is.
        for name in ('documents', 'comments', 'guidelines', 'vocab_layers', 'vocab_items'):
            resource = getattr(client, name, None)
            if isinstance(resource, (FakeClient._Documents, FakeClient._Comments,
                                     FakeClient._Guidelines, FakeClient._VocabLayers,
                                     FakeClient._VocabItems)):
                setattr(self, name, type(resource)(self))
        if isinstance(client.user_data, FakeClient._UserData):
            self.user_data = _BatchUserData(self, client.user_data)

    def __getattr__(self, name):
        return getattr(self.client, name)

    def batch(self):
        raise PlaidAPIError('A batch is not nestable: queue on the batch you have')

    def batched(self):
        raise PlaidAPIError('A batch is not nestable: queue on the batch you have')

    def new_id(self, prefix):
        return self.client.new_id(prefix)

    def ref(self, op_index=-1, index=None):
        """The real batch's stand-in for the id a queued op will create
        (``PlaidBatch.ref``): a BatchRef for op n, or with ``index`` the k-th
        id of a bulk create. The fake records it as given."""
        n = len(self.queued) + op_index if op_index < 0 else op_index
        if not isinstance(n, int) or n < 0 or n >= len(self.queued):
            raise PlaidAPIError(f'No operation {op_index} has been queued on this batch')
        return BatchRef(self, n, index)

    def fail_if_asked(self, kind):
        self.client.fail_if_asked(kind)

    def check_open(self, path=''):
        if not self.open:
            raise PlaidAPIError(f'This batch was already submitted or aborted: {path}')

    def record(self, kind, payload=None, result=None):
        self.check_open()
        self.client.note_stamp(kind)
        self.queued.append((kind, payload))
        self.results.append(result if result is not None else {'body': {}})

    def defer(self, effect):
        """Run ``effect`` when the batch submits, where the server would."""
        self._effects.append(effect)

    def note_cascade(self, kind, taken):
        """What a queued delete takes with it, kept until the batch submits."""
        self._cascade.extend({**entry, 'by': kind} for entry in taken)

    def note_deletes(self, resource, entity_ids, single):
        """A single delete finds its row gone when an earlier delete in this
        batch took it, and the server 404s the batch. A bulk delete of a gone
        id is accepted."""
        for entity_id in entity_ids:
            key = (resource, entity_id)
            if single and key in self._deleted and self._refused is None:
                self._refused = _refusal(self.client, 404,
                                         f'{resource} {entity_id} was already deleted in this batch',
                                         'POST', '/api/v1/batch')
            self._deleted.add(key)

    def submit(self):
        if not self.open:
            raise PlaidAPIError('This batch was already submitted or aborted')
        self.open = False
        queued, effects, results = self.queued, self._effects, self.results
        cascade, self._cascade = self._cascade, []
        self.queued, self._effects, self.results = [], [], []
        if not queued:
            return self.results  # nothing is sent
        # The fake never splits a batch, so a refusal saved nothing, which
        # the real error says as ``committed`` and ``committed_results``.
        if self._refused is not None:
            self._refused.committed, self._refused.committed_results = 0, []
            raise self._refused
        # One transaction: an effect that refuses rolls back the ones before it.
        tables = self.client._guideline_tables()
        before = [[dict(r) for r in rows] for rows in tables]
        try:
            for effect in effects:
                effect()
        except BaseException as error:
            for rows, saved in zip(tables, before):
                rows[:] = saved
            if isinstance(error, PlaidAPIError):
                error.committed, error.committed_results = 0, []
            raise
        self.client.batches.append(list(queued))
        self.client.calls.extend(queued)
        self.client._landed_write(audited=any(not str(k).startswith('comments.') for k, _ in queued))
        self.client.cascaded.extend(cascade)
        self.results = results
        return self.results

    def abort(self):
        # Nothing it queued reaches the server.
        self.open = False
        self.queued = []
        self.results = []
        self._effects = []
        self._cascade = []


#: the real client's class for each resource the fake writes through, so the
#: fake accepts only a method PlaidClient has, called as PlaidClient takes it.
_REAL_RESOURCES = {
    'tokens': _client.TokensResource,
    'spans': _client.SpansResource,
    'relations': _client.RelationsResource,
    'texts': _client.TextsResource,
    'vocab_links': _client.VocabLinksResource,
    'vocab_items': _client.VocabItemsResource,
    'documents': _client.DocumentsResource,
    'token_layers': _client.TokenLayersResource,
    'span_layers': _client.SpanLayersResource,
    'relation_layers': _client.RelationLayersResource,
}

#: the keys a bulk update entry may carry, and the ones it must, per resource
#: (plaid-core's PATCH /<resource>/bulk body schemas). The server drops a key
#: outside the first set without a word, so the fake refuses it: a caller
#: sending one believes it wrote something it did not.
_BULK_UPDATE_KEYS = {
    'tokens': ({'id', 'metadata'}, {'id', 'metadata'}),
    'spans': ({'id', 'value', 'metadata'}, {'id'}),
    'relations': ({'id', 'value', 'metadata'}, {'id'}),
    'vocab_items': ({'id', 'form', 'metadata'}, {'id'}),
}


class Resource:
    """One resource of the fake client: records every write in order, as
    ``('<resource>.<method>', payload)``, and hands back plausible ids, which
    is what a batch's ``results`` carry.

    Every call is first run through the REAL resource method against a wire
    that sends nothing, which is how the fake learns what it is: a method
    PlaidClient lacks is an AttributeError, arguments it would refuse are its
    TypeError, a read nobody modelled here is a NotImplementedError rather
    than a write answering ``{}``, an out-of-band signal (a lock) goes
    straight to the client's log even from a batch, and a call the transport
    cannot batch (an upload) is refused on one.

    A create records ``{'args', 'kwargs'}``, a bulk call its list, a metadata
    patch ``(id, ops)``. Any other write records its one positional argument
    bare, several as a tuple, or ``{'args', 'kwargs'}`` when it was given
    keywords. A metadata patch, direct or in a bulk update entry, must be a
    list of ops, and a bulk update entry may carry only the keys the server
    keeps (``_BULK_UPDATE_KEYS``). A bulk create or bulk update of no
    entries, or a bulk update naming one id twice, is the server's 400.

    A metadata write answers the entity as the fixture holds it, with the
    metadata the write leaves (just ``{'id', 'metadata'}`` for an id the
    fixture does not hold). A copy or a split answers a new ``{'id'}``, as a
    create does."""

    def __init__(self, client, name):
        self._client = client
        self._name = name

    def __getattr__(self, method):
        if method.startswith('_'):
            raise AttributeError(method)
        real = _REAL_RESOURCES.get(self._name)
        if real is None or not hasattr(real, method) or method.startswith(('get', 'list')):
            raise AttributeError(f'the fake {self._name} resource has no {method!r}')

        def call(*args, **kwargs):
            return self._write(real, method, args, kwargs)
        call.__name__ = method
        return call

    def _write(self, real, method, args, kwargs):
        sent = _request_of(real, method, args, kwargs)
        if sent is None or sent.method == 'GET':
            raise NotImplementedError(
                f'the fake {self._name} resource does not model {method!r}, which is not a write')
        writer = self._client
        on_batch = isinstance(writer, _Batch)
        if sent.options.get('out_of_band'):
            # A signal, not project data: made now, and never queued.
            writer, on_batch = _root(writer), False
        elif on_batch:
            writer.check_open(sent.path)
            if sent.options.get('no_batch'):
                raise PlaidAPIError(f'This endpoint cannot be used in a batch: {sent.path}')
        arguments = inspect.signature(getattr(real, method)).bind(None, *args, **kwargs).arguments
        first = list(arguments.values())[1] if len(arguments) > 1 else None
        payload, result, answer = self._shape(writer, method, args, kwargs, arguments, first, sent)
        kind = f'{self._name}.{method}'
        writer.fail_if_asked(kind)
        writer.record(kind, payload, result)
        if on_batch and method == 'delete':
            writer.note_deletes(self._name, [first], single=True)
        elif on_batch and method == 'bulk_delete':
            writer.note_deletes(self._name, payload, single=False)
        if method in ('delete', 'bulk_delete'):
            named = [first] if method == 'delete' else list(payload)
            writer.note_cascade(kind, _cascade(_root(writer), self._name, named))
        return {'batched': True} if on_batch else answer

    def _shape(self, writer, method, args, kwargs, arguments, first, sent):
        """What a write records, what a batch's results carry for it, and
        what it answers made on the client."""
        if method in ('create', 'bulk_create'):
            self._check_create_metadata(sent)
        if method in ('create', 'delete'):
            self._check_single_on_partition(method, first, sent)
        if method == 'create':
            # A create given the id to make it under answers that id.
            new = arguments.get('id') or writer.new_id(self._name)
            if self._name == 'texts':
                _root(self._client).text_bodies[new] = arguments.get('body') or ''
            return {'args': args, 'kwargs': kwargs}, {'body': {'id': new}}, {'id': new}
        if method == 'bulk_create':
            ops = list(arguments['body'])
            if not ops:
                raise _refusal(_root(self._client), 400, f'A {self._name} bulk create needs '
                               'at least one entry', sent.method, sent.path)
            self._check_bulk_create(ops, sent)
            # An entry given the id to make it under answers that id.
            ids = [op.get('id') or writer.new_id(self._name) for op in ops]
            return ops, {'body': {'ids': ids}}, {'ids': ids}
        if method == 'bulk_update':
            items = list(arguments['body'])
            self._check_bulk_update(items, sent)
            return items, {'body': {'count': len(items)}}, {'count': len(items)}
        if method == 'bulk_delete':
            return list(arguments['body']), {'body': {}}, None
        if method in ('set_metadata', 'patch_metadata', 'delete_metadata'):
            entity = _find_entity(_root(self._client)._documents, first) or {'id': first}
            if method == 'patch_metadata':
                payload = (first, checked_ops(arguments['body']))
                metadata = apply_metadata_ops(entity.get('metadata') or {}, arguments['body'])
            else:
                payload = _payload(args, kwargs)
                metadata = dict(arguments['body']) if method == 'set_metadata' else {}
            answer = {**entity, 'metadata': metadata}
            return payload, {'body': answer}, answer
        if method in ('copy', 'split'):
            new = arguments.get('id') or writer.new_id(self._name)
            return _payload(args, kwargs), {'body': {'id': new}}, {'id': new}
        if method == 'check_constraints':
            # The fake holds no layer data, so nothing breaks a rule, and no
            # write here is ever refused with 422: a test on this fake covers
            # no constraint refusal.
            answer = {'violations': [], 'violation_count': 0}
            return _payload(args, kwargs), {'body': answer}, answer
        if method == 'refused_values':
            answer = _refused_values(_root(self._client)._documents, first, arguments.get('rule') or {},
                                     arguments.get('limit'))
            return _payload(args, kwargs), {'body': answer}, answer
        if method == 'repair_constraints':
            answer = {'repaired': [], 'locked': [], 'violations': [], 'violation_count': 0}
            return _payload(args, kwargs), {'body': answer}, answer
        return _payload(args, kwargs), {'body': {}}, {}

    #: the key naming the one layer every entry of a bulk create must share
    _BULK_LAYER_KEY = {'tokens': 'token_layer_id', 'spans': 'span_layer_id',
                       'relations': 'relation_layer_id'}

    def _check_create_metadata(self, sent):
        """The server's schema on a create: ``metadata`` may be left out, and
        when sent it is a map. A null is refused, as core refuses it."""
        body = sent.options.get('body')
        entries = body if isinstance(body, list) else [body]
        for entry in entries:
            if isinstance(entry, dict) and 'metadata' in entry and not isinstance(entry['metadata'], dict):
                raise _refusal(_root(self._client), 400,
                               'Request validation failed. metadata: invalid type',
                               sent.method, sent.path)

    def _check_single_on_partition(self, method, first, sent):
        """The server's refusal of one token made or deleted on its own on a
        partitioning layer: the partition is made whole by a bulk create, and
        changed by a split, a merge or a text edit."""
        # name-ok: the fake client's own resource name
        if self._name != 'tokens':
            return
        root = _root(self._client)
        partitioning = root.partitioning_layers()
        if method == 'create':
            layer = first
        else:
            layer = next((kl.get('id') for _, layers in root._fixture_token_layers() for kl in layers
                          if any(t.get('id') == first for t in kl.get('tokens') or [])), None)
        if layer not in partitioning:
            return
        message = ('Single token creation is not allowed on partitioning layers. '
                   'Use bulk-create to establish a partition.' if method == 'create' else
                   'Single token deletion is not allowed on partitioning layers. '
                   'Use merge-tokens endpoint.')
        raise _refusal(root, 400, message, sent.method, sent.path)

    def _check_bulk_create(self, ops, sent):
        """The server's two rules on a bulk create: every entry in one layer,
        and on a partitioning layer (the sentence layer, by its role) the
        whole of the text, in tokens with no gap and no overlap."""
        root = _root(self._client)
        key = self._BULK_LAYER_KEY.get(self._name)
        if not key:
            return
        layers = {op.get(key) for op in ops}
        if len(layers) > 1:
            noun = self._name[:-1].capitalize()
            raise _refusal(root, 400, f'{noun}s must all belong to the same layer',
                           sent.method, sent.path)
        # name-ok: the fake client's own resource name
        if self._name != 'tokens' or layers.pop() not in root.partitioning_layers():
            return
        length = root.text_length(ops[0].get('text'))
        if length is None:
            return
        spans = sorted((op['begin'], op['end']) for op in ops)
        if spans[0][0] != 0:
            raise _refusal(root, 400, "Partition must start at the extent's begin",
                           sent.method, sent.path)
        if spans[-1][1] != length:
            raise _refusal(root, 400, "Partition must end at the extent's end",
                           sent.method, sent.path)
        if any(a[1] != b[0] for a, b in zip(spans, spans[1:])):
            raise _refusal(root, 400, 'Partition requires contiguous tokens (no gaps or overlaps)',
                           sent.method, sent.path)

    def _check_bulk_update(self, items, sent):
        allowed, required = _BULK_UPDATE_KEYS[self._name]
        ids = [item.get('id') for item in items]
        if not items or len(ids) != len(set(ids)):
            raise _refusal(_root(self._client), 400, f'A {self._name} bulk update needs at least '
                           'one entry, and names each id once', sent.method, sent.path)
        for item in items:
            missing = sorted(required - set(item))
            extra = sorted(set(item) - allowed)
            if missing or extra:
                raise _refusal(_root(self._client), 400,
                               f'A {self._name} bulk update entry takes '
                               f'{", ".join(sorted(allowed))}, needs {", ".join(sorted(required))}'
                               f' (missing {missing}, not kept {extra})',
                               sent.method, sent.path)
            if 'metadata' in item:
                checked_ops(item['metadata'])


#: the kinds ``calls`` records that are not writes
_NOT_WRITES = frozenset({'operation', 'read', 'lock', 'unlock'})


class _Operation:
    """What ``with client.operation(...) as op`` yields: an ``id`` and
    ``set_message``, which refines the label only on the outermost operation,
    and only when something in it was written, as the real client's handle
    does and nothing more. The label the audit log ends up with is the
    client's ``operation_labels`` entry."""
    __slots__ = ('id', '_labels', '_index', '_outermost')

    def __init__(self, op_id, labels, index, outermost):
        self.id = op_id
        self._labels = labels
        self._index = index
        self._outermost = outermost

    def set_message(self, message):
        if self._outermost:
            self._labels[self._index] = message


def _layer_ids(doc):
    """Every layer id a document or project carries, of every kind."""
    out = set()
    for tl in (doc or {}).get('text_layers') or []:
        out.add(tl.get('id'))
        for kl in tl.get('token_layers') or []:
            out.add(kl.get('id'))
            for sl in kl.get('span_layers') or []:
                out.add(sl.get('id'))
                out.update(rl.get('id') for rl in sl.get('relation_layers') or [])
    return out


#: the layer each app nests a role's tokens under, for a fixture that does
#: not say (``parent_token_layer``): igt and ud words in the sentences,
#: morphemes and ud's syntactic words in the words
_PARENT_ROLE = {'word': 'sentence', 'morpheme': 'word', 'syntactic-word': 'word'}


def _role(layer):
    return (((layer or {}).get('config') or {}).get('plaid') or {}).get('role')


def _fixture_documents(root):
    docs = root._documents.values() if isinstance(root._documents, dict) else root._documents
    seen, out = set(), []
    for doc in [*docs, *(d for spec in (root.other_projects or {}).values()
                         for d in (spec['documents'].values()
                                   if isinstance(spec['documents'], dict)
                                   else spec['documents']))]:
        key = (doc or {}).get('id') or id(doc)
        if key not in seen:
            seen.add(key)
            out.append(doc or {})
    return out


def _cascade(root, resource, ids):
    """What the server deletes along with the ``resource`` entities ``ids``
    names, read from the fixture as given (a write is not applied, so an
    entity a test's own earlier write made is not here). Each entry is
    ``{'kind', 'id', 'entity'}``, the named entities themselves left out.

    The rules are plaid-core's (``sql/token.clj`` ``multi-delete!``): a
    token takes every token of a layer nested under its own that lies wholly
    inside it, a span or lexicon link left with none of its tokens, and every
    relation on such a span. A span takes its relations. A lexicon entry
    takes every link to it. A layer takes everything in it and in the layers
    nested under it. A token layer's parent is its ``parent_token_layer``,
    or else the one the apps nest its role under (``_PARENT_ROLE``)."""
    ids = [i for i in ids or [] if isinstance(i, str)]
    if not ids:
        return []
    roles = {}
    for holder in [root.project or {}, *_fixture_documents(root)]:
        for tl in holder.get('text_layers') or []:
            for kl in tl.get('token_layers') or []:
                if _role(kl):
                    roles[kl['id']] = _role(kl)
    out, named = [], set(ids)

    def take(kind, entity):
        if entity.get('id') not in named and all(e['id'] != entity.get('id') for e in out):
            out.append({'kind': kind, 'id': entity.get('id'), 'entity': entity})

    for doc in _fixture_documents(root):
        for tl in doc.get('text_layers') or []:
            layers = tl.get('token_layers') or []
            by_role = {roles.get(kl['id']): kl['id'] for kl in layers if roles.get(kl['id'])}

            def parent(kl):
                given = kl.get('parent_token_layer')
                if isinstance(given, dict):
                    given = given.get('id')
                return given or by_role.get(_PARENT_ROLE.get(roles.get(kl['id'])))

            def below(lid):
                kids = [kl for kl in layers if parent(kl) == lid]
                return kids + [d for kl in kids for d in below(kl['id'])]

            dying_tokens, dying_spans = set(), set()
            whole_layers = set()
            if resource in ('token_layers', 'span_layers', 'relation_layers'):
                whole_layers = set(ids)
            for kl in layers:
                hit = kl['id'] in whole_layers if resource == 'token_layers' else False
                if hit:
                    for nested in [kl, *below(kl['id'])]:
                        dying_tokens.update(t['id'] for t in nested.get('tokens') or [])
            if resource == 'tokens':
                for kl in layers:
                    for t in kl.get('tokens') or []:
                        if t['id'] not in named:
                            continue
                        dying_tokens.add(t['id'])
                        for nested in below(kl['id']):
                            for c in nested.get('tokens') or []:
                                if t['begin'] <= c['begin'] and c['end'] <= t['end']:
                                    dying_tokens.add(c['id'])
            for kl in layers:
                for t in kl.get('tokens') or []:
                    if t['id'] in dying_tokens:
                        take('tokens', t)
                for sl in kl.get('span_layers') or []:
                    for span in sl.get('spans') or []:
                        tokens = span.get('tokens') or []
                        if ((resource == 'spans' and span.get('id') in named)
                                or (resource == 'span_layers' and sl.get('id') in whole_layers)
                                or (tokens and all(x in dying_tokens for x in tokens))):
                            dying_spans.add(span['id'])
                            take('spans', span)
                for vocab in kl.get('vocabs') or []:
                    for link in vocab.get('vocab_links') or []:
                        item = link.get('vocab_item')
                        item = item.get('id') if isinstance(item, dict) else item
                        tokens = link.get('tokens') or []
                        if ((resource == 'vocab_items' and item in named)
                                or (tokens and all(x in dying_tokens for x in tokens))):
                            take('vocab_links', link)
            for kl in layers:
                for sl in kl.get('span_layers') or []:
                    for rl in sl.get('relation_layers') or []:
                        for rel in rl.get('relations') or []:
                            if (rel.get('source') in dying_spans or rel.get('target') in dying_spans
                                    or (resource == 'relation_layers' and rl.get('id') in whole_layers)):
                                take('relations', rel)
    return out


def _pruned(doc, named):
    """The server's ``?layers=`` rule (plaid-core ``doc/prune-to-layers``): a
    layer comes back when it is named or is an ancestor of a named layer, and
    carries its own text, tokens, vocab links, spans or relations only when it
    is itself named. The fixture is not changed."""
    def relation_layer(rl):
        return rl if rl.get('id') in named else None

    def span_layer(sl):
        rls = [rl for rl in sl.get('relation_layers') or [] if relation_layer(rl)]
        own = sl.get('id') in named
        if not own and not rls:
            return None
        return {**sl, 'relation_layers': rls, 'spans': (sl.get('spans') or []) if own else []}

    def token_layer(kl):
        sls = [x for x in map(span_layer, kl.get('span_layers') or []) if x]
        own = kl.get('id') in named
        if not own and not sls:
            return None
        return {**kl, 'span_layers': sls,
                'tokens': (kl.get('tokens') or []) if own else [],
                'vocabs': (kl.get('vocabs') or []) if own else []}

    def text_layer(tl):
        kls = [x for x in map(token_layer, tl.get('token_layers') or []) if x]
        own = tl.get('id') in named
        if not own and not kls:
            return None
        return {**tl, 'token_layers': kls, 'text': tl.get('text') if own else None}

    return {**doc, 'text_layers': [x for x in map(text_layer, doc.get('text_layers') or []) if x]}


def _with_end_times(entry):
    """A copy of a fixture audit entry carrying ``end_time`` on each op as the
    server sends it, where the fixture left it out: the time to read at to see
    that op done (its own ``time``, or the last ``time`` among the entry's ops
    of its ``batch_id``). An op with no ``time`` of its own takes the entry's.
    A value the fixture gives is kept."""
    ops = [dict(o) for o in entry.get('ops') or []]
    batch_end = {}
    for o in ops:
        if o.get('batch_id') and o.get('time'):
            batch_end[o['batch_id']] = max(batch_end.get(o['batch_id'], ''), o['time'])
    fallback = entry.get('end_time') or entry.get('time')
    for o in ops:
        o.setdefault('end_time', batch_end.get(o.get('batch_id')) or o.get('time') or fallback)
    out = {**entry}
    if 'ops' in entry:
        out['ops'] = ops
    return out


def _with_entry_end_time(entry, given):
    """``entry`` with the ``end_time`` the server gives it, its last op's
    (after an ``op_types`` filter, the last op the filter kept), unless the
    fixture ``given`` carried one."""
    if 'end_time' in given:
        return entry
    ops = entry.get('ops') or []
    return {**entry, 'end_time': ops[-1]['end_time'] if ops else entry.get('time')}


def _audit_filter(entries, start_time, end_time, op_types, kinds=None):
    """An audit read's filters, as the server applies them: the time range is
    inclusive at both ends, ``op_types`` keeps an entry one of whose
    operations matches, carrying only the ones that do, and ``kinds`` keeps
    whole the entries whose operation has one of those kinds."""
    wanted = set(kinds.split(',') if isinstance(kinds, str) else kinds or [])
    out = [(_with_end_times(e), e) for e in entries
           if (not start_time or (e.get('time') or '') >= start_time)
           and (not end_time or (e.get('time') or '') <= end_time)
           and (not wanted or e.get('kind') in wanted)]
    if op_types:
        types = set(op_types.split(',') if isinstance(op_types, str) else op_types)
        out = [({**e, 'ops': [o for o in e.get('ops') or [] if o.get('type') in types]}, given)
               for e, given in out]
        out = [(e, given) for e, given in out if e['ops']]
    return [_with_entry_end_time(e, given) for e, given in out]



def _undo_answer(summary):
    """An undo's summary as core answers it: ``skipped_unreadable``, the rows
    left in documents or vocabularies the caller cannot read, counted and
    never named, 0 unless the given summary says (S9-3)."""
    if not isinstance(summary, dict):
        return summary
    return {**summary, 'skipped_unreadable': summary.get('skipped_unreadable', 0)}

class _AuditLog(list):
    """The fake's audit log of its home project: the list of entries it always
    was, which also answers ``audit.changes`` and ``audit.changes_page`` from
    the fake's ``unit_changes``, as the real ``client.audit`` does from core.
    An entry the fake does not hold is the 404 core gives an administrator."""

    def __init__(self, entries, root):
        super().__init__(entries)
        self._root = root

    def _changes(self, entry_id, document_id, vocab_layer_id):
        path = f'/api/v1/audit/entries/{segment(entry_id)}/changes'
        rows = self._root.unit_changes.get(entry_id)
        if rows is None:
            raise _refusal(self._root, 404, 'Entry not found', 'GET', path)
        return [copy.deepcopy(r) for r in rows
                if (not document_id or r.get('document') == document_id)
                and (not vocab_layer_id or r.get('vocab_layer') == vocab_layer_id)]

    def changes(self, entry_id, *, document_id=None, vocab_layer_id=None):
        return self._changes(entry_id, document_id, vocab_layer_id)

    def changes_page(self, entry_id, *, document_id=None, vocab_layer_id=None, limit=None,
                     cursor=None, ceiling=None):
        """The cursor is opaque to a caller, so here it is the offset the next
        page starts at. With ``ceiling``, the first page says whether the rows
        are ``over`` it, as core's does (the fake holds only rows that show a
        change, so it counts those)."""
        rows = self._changes(entry_id, document_id, vocab_layer_id)
        start = int(cursor) if cursor else 0
        end = start + (limit or 100)
        page = {'entries': rows[start:end], 'next_cursor': str(end) if end < len(rows) else None}
        if ceiling is not None and not cursor:
            page['over'] = len(rows) > ceiling
        return page

    def _refuse_a_jobs_undo(self, entry_ids, path):
        """Core's 422 when any of ``entry_ids`` is a job's undo, which is
        final: an entry of the fake's log whose ref is ``job:<id>/undo``, or
        the operation the fake's own undo of a job answered."""
        final = {e.get('id') for e in self if re.fullmatch(r'job:[^/]+/undo', str(e.get('ref') or ''))}
        final |= {(j.get('undone') or {}).get('operation') for j in self._root.jobs.rows.values()}
        if any(i in final for i in entry_ids if i is not None):
            url = f'{self._root.base_url}{path}'
            error = "A job's undo cannot be undone."
            raise PlaidAPIError(f'HTTP 422 {error} at {url}', status=422, url=url, method='POST',
                                response_data={'error': error, 'code': 'job-undo-final'})

    def undo(self, entry_id, *, dry_run=False, document_id=None, vocab_layer_id=None):
        """The server's undo of an entry, recorded dry or not. Either way it
        answers with the fake's ``undo_summary``: what WOULD be undone, or what
        was, with ``skipped_unreadable`` (rows left where the caller cannot
        read, a count only) 0 unless it says. The fake applies nothing to its
        documents. A job's undo is refused as core refuses it, unrecorded."""
        self._root.fail_if_asked('audit.undo')
        self._refuse_a_jobs_undo([entry_id], f'/api/v1/audit/entries/{segment(entry_id)}/undo')
        answer = _undo_answer(self._root.undo_summary)
        self._root.record('audit.undo',
                          {'args': (entry_id,),
                           'kwargs': {'dry_run': dry_run, 'document_id': document_id,
                                      'vocab_layer_id': vocab_layer_id}},
                          {'body': answer})
        return answer

    def undo_entries(self, entry_ids, *, dry_run=False):
        """The server's undo of several entries as one, recorded dry or not,
        answered with the fake's ``undo_summary`` as ``undo`` is. A list naming
        a job's undo is refused whole, as core refuses it."""
        self._root.fail_if_asked('audit.undo_entries')
        self._refuse_a_jobs_undo(list(entry_ids), '/api/v1/audit/undo')
        self._root.record('audit.undo_entries',
                          {'args': (list(entry_ids),), 'kwargs': {'dry_run': dry_run}},
                          {'body': _undo_answer(self._root.undo_summary)})
        return _undo_answer(self._root.undo_summary)


class FakeClient:
    """Enough of PlaidClient to drive a handler or an assistant: documents to
    read back, and a log of everything it is asked to do, in order.

    Models the two things a handler test must get right: a batch ABORTS on an
    exception, so nothing it queued reaches the server, and ``locked()``
    releases on the way out however the block ends. A batch also refuses
    what the real one refuses (see ``_Batch``), and every write is checked
    against the real method's signature (see ``Resource``).

    ``documents`` is either a list or a dict. A list is the one document a
    handler works on, as each read finds it: the first read answers with the
    first, the next with the next, and the last is repeated. A dict is a
    project's documents by id, which is what a caller reading several asks.
    A read without ``include_body`` has no ``text_layers``, and one with
    ``layers`` has only what those layers carry, as the server answers.

    A project-level caller also finds ``project`` (``projects.get``), its
    ``audit`` log, its ``guidelines`` and ``comments``, the user's private
    store (``user_data``, kept in memory and not logged) and a document
    restore that answers, done or dry, with ``restore_summary``. The fake
    does not apply a write to the documents, the comments or the audit log: a
    later read sees the fixture as it was given. Guidelines and user data
    are the two it keeps up to date.

    A caller that reads SEVERAL projects (an assistant a user has added other
    projects to) also gives ``projects``, the other projects this user can
    read, as ``{pid: {'project', 'documents', 'guidelines', 'comments',
    'audit'}}`` (every key but ``project`` optional, ``documents`` by id).
    ``projects.get``, ``projects.list``, ``projects.list_documents``,
    ``projects.audit``, ``guidelines.list`` and ``comments.list`` then answer
    for the project they name, ``documents.get`` and ``documents.audit`` for
    the project holding the document, and a project that is neither this one
    nor in the map is the 403 the server gives a user who cannot read it.
    Without ``projects``, ``projects.get`` answers ``project`` whatever id it
    is given. ``services`` is ``{pid: [service entries]}``, what
    ``messages.discover_services`` answers for each project.

    ``vocabularies`` is ``{vid: vocabulary}``, each as the server's
    ``vocab_layers.get(..., include_items=True)`` answers (``items`` included,
    ``project`` its home project's id), and ``vocab_audit`` is ``{vid: [audit entries]}``, with a key ``(vid,
    item_id)`` for what an ``item_id=`` read answers. ``vocab_layers.get``,
    ``get_item_at``, ``audit`` and ``audit_page`` answer from them, and an
    entry restore answers, done or dry, with ``vocab_restore_summary``. An
    ``as_of`` is accepted and answered with the fixture as it is: the fake
    has no history. ``vocab_items.get`` reads one entry out of them, and an
    entry no vocabulary holds is the server's 404.

    ``unit_changes`` is ``{entry_id: [rows]}``, what ``audit.changes`` and
    ``audit.changes_page`` answer for that entry, each row as the real client
    gives it (``kind``, ``id``, ``document`` or ``vocab_layer``, ``before``,
    ``after``, ``changed_since``, ``changed_between``). The fake keeps no log
    to work them out from, so a test records them. ``audit`` stays the list of
    the home project's entries, and answers those two reads as well.

    ``audit.undo`` is recorded (``audit.undo`` among the calls, dry or not) and
    answers with ``undo_summary``, a summary as the real client gives it. An
    undo of a job's undo is refused 422 ``job-undo-final`` as core refuses it
    (an entry of ``audit`` whose ``ref`` is ``job:<id>/undo``, or the
    operation of the fake's own undo of a job).

    ``users.get`` answers any user's record, an administrator when ``admins``
    names them.

    ``jobs`` keeps the server's assistant jobs in memory under core's state
    rules, so a job worker runs with no core (see ``_FakeJobs`` for its clock
    and the other knobs a test sets).
    """

    #: resources a caller may write through, each recording under its own name.
    RESOURCES = ('tokens', 'spans', 'relations', 'texts', 'vocab_links', 'vocab_items',
                 'token_layers', 'span_layers', 'relation_layers')

    def __init__(self, documents, fails=None, *, project=None, audit=None, guidelines=None,
                 comments=None, restore_summary=None, projects=None, services=None,
                 vocabularies=None, vocab_audit=None, vocab_restore_summary=None,
                 limits=None, admins=(), unit_changes=None, undo_summary=None):
        self._documents = documents if isinstance(documents, dict) else list(documents)
        self.base_url = 'http://plaid.internal:8085'
        self.token = 'tok'
        #: (kind, payload) for everything that reached the server, in order.
        #: kind is 'lock' / 'unlock' / 'read' / 'operation' / '<resource>.<method>'.
        self.calls = []
        #: each submitted batch, as the (kind, payload) entries it sent together.
        #: An empty batch sends nothing and is not here.
        self.batches = []
        #: {'id', 'layers'} per document read
        self.reads = []
        #: {'order', 'start_time'} per paged audit read
        self.audit_pages = []
        #: the label each operation was begun with
        self.operations = []
        #: the label each operation ends with, index for index with
        #: ``operations``: the one it was begun with, or what the outermost
        #: operation's ``set_message`` refined it to
        self.operation_labels = []
        #: {'kind', 'ref'} each operation was begun with, index for index
        #: with ``operations``
        self.operation_tags = []
        #: the group ids of the operations something was written in, as the
        #: audit log holds them (a job read's ``wrote``)
        self.written_groups = set()
        #: {'tokens.bulk_create': <exception>} -- raised when that call is made.
        self.fails = dict(fails or {})
        self.project = project
        #: {entry_id: [rows]} for ``audit.changes``
        self.unit_changes = dict(unit_changes or {})
        #: what ``audit.undo`` answers
        self.undo_summary = undo_summary
        self.audit = list(audit or [])
        self.guideline_rows = list(guidelines or [])
        self.comment_rows = list(comments or [])
        self.restore_summary = restore_summary
        #: the other projects this user can read, each as ``{'project',
        #: 'documents', 'guidelines', 'comments', 'audit'}``, or None when the
        #: fake knows one project only
        self.other_projects = None if projects is None else {
            pid: {'project': spec['project'],
                  'documents': dict(spec.get('documents') or {}),
                  'guidelines': list(spec.get('guidelines') or []),
                  'comments': list(spec.get('comments') or []),
                  'audit': list(spec.get('audit') or [])}
            for pid, spec in projects.items()}
        #: {pid: [service entries]} for ``messages.discover_services``
        self.services = {pid: list(entries) for pid, entries in (services or {}).items()}
        #: {vid: vocabulary with its ``items``} for ``vocab_layers`` reads
        self.vocabularies = dict(vocabularies or {})
        #: {vid: [audit entries]} for ``vocab_layers.audit``
        self.vocab_audit = {vid: list(entries) for vid, entries in (vocab_audit or {}).items()}
        self.vocab_restore_summary = vocab_restore_summary
        #: strict mode, as the real client keeps it: the document every write
        #: is stamped for, and the versions it has learned
        self.strict_mode_document_id = None
        self.document_versions = {}
        #: ``(kind, document id, version)`` for each write asked for while
        #: strict mode was on, queued or not, in order: the stamp it carried
        self.stamps = []
        self._ids = itertools.count(1)
        self._operation_depth = 0
        #: the Idempotency-Key of each write that landed inside an operation
        #: opened with ``keys``, ``<seed>.<n>`` as the real client numbers
        #: them (a batch is one write), which ``jobs.landed`` answers from,
        #: as core answers from its audit log and its idempotency store
        self.landed_keys = []
        #: ``{key, user, audited}`` of each of them: who made it (the jobs'
        #: ``user``), and whether core audits it (a comment it does not)
        self.landed_writes = []
        #: whether the day core keeps a keyed write's answer has passed
        #: (:meth:`forget_answers`)
        self.answers_forgotten = False
        self._key_frames = []
        self.documents = FakeClient._Documents(self)
        self.projects = FakeClient._Projects(self)
        self.comments = FakeClient._Comments(self)
        self.guidelines = FakeClient._Guidelines(self)
        self.user_data = FakeClient._UserData(self.base_url)
        self.messages = FakeClient._Messages(self)
        #: the users ``users.get`` answers as administrators
        self.admins = {normalize_user_id(u) for u in admins}
        self.users = FakeClient._Users(self)
        #: the server's jobs, in memory under core's state rules (see ``_FakeJobs``)
        self.jobs = _FakeJobs(self)
        # A subclass that answers vocabulary reads its own way, as a property,
        # keeps it.
        if not isinstance(inspect.getattr_static(self, 'vocab_layers', None), property):
            self.vocab_layers = FakeClient._VocabLayers(self)
        for name in self.RESOURCES:
            setattr(self, name, Resource(self, name))
        self.tokens = FakeClient._Tokens(self)
        self.vocab_items = FakeClient._VocabItems(self)
        #: what ``server.limits()`` answers, GET /info's limits (none given:
        #: the fake reports none, as an older server would)
        self.limits = dict(limits or {})
        #: each body ``query`` was asked, in order
        self.queries = []
        #: the body of each text made by ``texts.create``, by its id
        self.text_bodies = {}
        #: what the server deletes beyond what a submitted delete names, as
        #: ``{'kind', 'id', 'entity', 'by'}`` in order (see ``_cascade``)
        self.cascaded = []
        self.server = types.SimpleNamespace(limits=lambda: dict(self.limits),
                                            info=lambda: {'limits': dict(self.limits)},
                                            refresh=lambda: {'limits': dict(self.limits)})

    # -- recording --
    def new_id(self, prefix):
        return f'{prefix}-{next(self._ids)}'

    def fail_if_asked(self, kind):
        error = self.fails.get(kind)
        if error is not None:
            raise error

    def record(self, kind, payload=None, result=None):
        self.note_stamp(kind)
        self.calls.append((kind, payload))
        if kind not in _NOT_WRITES:
            self._landed_write(audited=not str(kind).startswith('comments.'))

    def _landed_write(self, audited=True):
        """A write made inside an operation opened with ``keys`` landed:
        its key, the next of the innermost keyed operation's, is kept, with
        who made it and whether core audits it. A comment (one core does
        not audit) joins no operation, so it takes a key of the operation's
        only when its keys say ``every``, as the real client numbers it."""
        if self._key_frames and (audited or self._key_frames[-1][2]):
            frame = self._key_frames[-1]
            key = f'{frame[0]}.{frame[1]}'
            self.landed_keys.append(key)
            self.landed_writes.append({'key': key, 'user': self.jobs.user, 'audited': audited})
            frame[1] += 1

    def forget_answers(self):
        """The day core keeps each keyed write's answer has passed: ``jobs.
        landed`` answers only what core audits from now on."""
        self.answers_forgotten = True

    def note_cascade(self, kind, taken):
        """What a delete made on the client takes with it."""
        self.cascaded.extend({**entry, 'by': kind} for entry in taken)

    def cascaded_work(self):
        """The cascaded entities that carry someone's work: a span, a
        relation or a lexicon link, or a token with content of its own (keys
        beyond provenance) or a stamp a person verified or contributed. Bare
        substrate tokens are left out. An entity some write named for deletion
        itself is left out too: that one the caller chose."""
        named = set()
        for kind, payload in self.calls:
            resource, _, method = kind.partition('.')
            if method == 'delete':
                named.add((resource, payload if isinstance(payload, str) else None))
            elif method == 'bulk_delete':
                named.update((resource, i) for i in payload or [])
        out = []
        for entry in self.cascaded:
            if (entry['kind'], entry['id']) in named:
                continue
            meta = entry['entity'].get('metadata') or {}
            if entry['kind'] == 'tokens' and not (
                    any(k not in PROVENANCE_KEYS for k in meta)
                    or (PROV_KEY in meta and is_protected(meta))):
                continue
            if any(e is entry for e in out):
                continue
            out.append(entry)
        return out

    def note_stamp(self, kind):
        """Remember the strict-mode stamp a write carries, as the real client
        puts it on the request when the write is made (queued or not)."""
        if self.strict_mode_document_id and kind not in ('lock', 'unlock', 'read', 'operation'):
            doc = self.strict_mode_document_id
            self.stamps.append((kind, doc, self.document_versions.get(doc)))

    def enter_strict_mode(self, document_id):
        self.strict_mode_document_id = document_id

    def exit_strict_mode(self):
        self.strict_mode_document_id = None

    @property
    def kinds(self):
        return [kind for kind, _ in self.calls]

    @property
    def writes(self):
        """Everything that reached the server and changed something."""
        return [c for c in self.calls
                if c[0] not in ('lock', 'unlock', 'read', 'operation')]

    def payloads(self, kind):
        return [payload for k, payload in self.calls if k == kind]

    def patches(self, resource):
        """Every metadata patch that reached ``resource``, as ``(id, ops)`` in
        order, whether it was sent alone or as an entry of a bulk update."""
        out = []
        for kind, payload in self.calls:
            if kind == f'{resource}.patch_metadata':
                out.append(tuple(payload))
            elif kind == f'{resource}.bulk_update':
                out.extend((item['id'], item['metadata']) for item in payload
                           if item.get('metadata'))
        return out

    def updates(self, resource):
        """Every value written to ``resource``, as ``(id, value)`` in order,
        whether by ``update(id, value)`` or as an entry of a bulk update."""
        out = []
        for kind, payload in self.calls:
            if kind == f'{resource}.update' and isinstance(payload, tuple) and len(payload) == 2:
                out.append(payload)
            elif kind == f'{resource}.bulk_update':
                out.extend((item['id'], item['value']) for item in payload if 'value' in item)
        return out

    def document(self, index=-1):
        return self._documents[index]

    def _fixture_token_layers(self):
        docs = self._documents.values() if isinstance(self._documents, dict) else self._documents
        for holder in [self.project or {}, *docs]:
            for text_layer in (holder or {}).get('text_layers') or []:
                yield text_layer, text_layer.get('token_layers') or []

    def partitioning_layers(self):
        """The token layers the server keeps as a partition of the text: those
        whose overlap mode is ``partitioning``, as the server decides it."""
        return {layer['id'] for _, layers in self._fixture_token_layers() for layer in layers
                if layer.get('overlap_mode') == 'partitioning'}

    def text_length(self, text_id):
        """The length of a text a document holds or a create made, or None."""
        if text_id in self.text_bodies:
            return len(self.text_bodies[text_id])
        for text_layer, _ in self._fixture_token_layers():
            text = text_layer.get('text') or {}
            if text.get('id') == text_id and text.get('body') is not None:
                return len(text['body'])
        return None

    def query(self, body):
        """The one query the fake runs: the ids of a lexicon entry's links
        (``where [['link', '?l', {'item': id}]]``, grouped by ``'?l.id'``),
        answered from the documents as given, in document order, ``limit`` at
        most. Each query is kept in ``queries``. Any other is refused, as the
        server refuses a query it cannot run, so a test that needs one sets
        ``client.query`` to its own engine."""
        self.queries.append(body)
        where = body.get('where') or []
        group = (body.get('return') or {}).get('group') if isinstance(body.get('return'), dict) else None
        if not (len(where) == 1 and where[0][:1] == ['link'] and len(where[0]) == 3
                and set(where[0][2]) == {'item'} and group == [f'{where[0][1]}.id']):
            raise _refusal(self, 400, 'The fake client runs no such query', 'POST', '/api/v1/query')
        item = where[0][2]['item']
        docs = self._documents.values() if isinstance(self._documents, dict) else self._documents[-1:]
        rows = []
        for doc in docs:
            for text_layer in doc.get('text_layers') or []:
                for token_layer in text_layer.get('token_layers') or []:
                    for vocab in token_layer.get('vocabs') or []:
                        for link in vocab.get('vocab_links') or []:
                            target = link.get('vocab_item')
                            if (target.get('id') if isinstance(target, dict) else target) == item:
                                rows.append([link['id'], 1])
        rows = rows[:body['limit']] if body.get('limit') else rows
        return {'return': 'aggregate', 'columns': ['l_id', 'count'], 'results': rows,
                'count': len(rows), 'truncated': False}

    # -- which project answers --
    def _home(self):
        """This project's own fixture, in the shape of an ``other_projects``
        entry. The lists are the fake's own, so a guideline write shows."""
        return {'project': self.project, 'documents': self._documents,
                'guidelines': self.guideline_rows, 'comments': self.comment_rows,
                'audit': self.audit}

    def _project(self, project_id, path):
        """The fixture of the project ``project_id`` names. Knowing several,
        one it does not know is the server's 403 for a user who cannot read
        it. Knowing one, every id is that one."""
        if self.other_projects is None or project_id == (self.project or {}).get('id'):
            return self._home()
        if project_id in self.other_projects:
            return self.other_projects[project_id]
        raise _refusal(self, 403, 'You do not have access to this project', 'GET', path)

    def _holder(self, document_id):
        """The fixture of the project holding the document: another
        project's when one of them has it, else this one's."""
        for spec in (self.other_projects or {}).values():
            if document_id in spec['documents']:
                return spec
        return self._home()

    def _guideline_tables(self):
        """Every project's guideline rows, this one's first."""
        return [self.guideline_rows,
                *(spec['guidelines'] for spec in (self.other_projects or {}).values())]

    # -- the client surface --
    def batch(self, *, timeout=_client._UNSET):
        # ``timeout`` is the real client's per-batch wait, accepted and ignored.
        return _Batch(self)

    @contextlib.contextmanager
    def batched(self, *, timeout=_client._UNSET):
        batch = _Batch(self)
        try:
            yield batch
        except BaseException:
            batch.abort()
            raise
        batch.submit()

    def key_seed(self):
        """The real client's seed for an operation's Idempotency-Keys. The
        fake sends no headers, so ``keys`` is accepted and ignored."""
        return {'seed': uuid7(), 'stamps': {}}

    @contextlib.contextmanager
    def operation(self, message, *, kind=None, ref=None, group_id=None, keys=None, minted=None):
        # The real client refuses a kind the server would, before the block.
        _operations._check_operation_kind(kind)
        self.operations.append(message)
        self.operation_tags.append({'kind': kind, 'ref': ref})
        self.operation_labels.append(message)
        self.record('operation', message)
        op = _Operation(group_id or f'op-{len(self.operations)}', self.operation_labels,
                        len(self.operations) - 1, self._operation_depth == 0)
        start = len(self.calls)
        self._operation_depth += 1
        frame = [keys['seed'], 0, bool(keys.get('every'))] if keys else None
        if frame is not None:
            self._key_frames.append(frame)
        try:
            yield op
        finally:
            self._operation_depth -= 1
            if frame is not None:
                self._key_frames.remove(frame)
            # The real client relabels a group only once a write joined it,
            # since a group nothing wrote to does not exist on the server.
            if self._operation_depth == 0 and not any(
                    kind not in _NOT_WRITES for kind, _ in self.calls[start:]):
                self.operation_labels[op._index] = message
            if any(kind not in _NOT_WRITES for kind, _ in self.calls[start:]):
                self.written_groups.add(op.id)

    @property
    def audit(self):
        """The home project's audit entries, which also answer
        ``audit.changes`` (see ``_AuditLog``)."""
        return self._audit

    @audit.setter
    def audit(self, entries):
        self._audit = _AuditLog(entries or [], self)

    def _audit_page(self, entries, order, limit, cursor, start_time, ops_limit=None,
                    entry_id=None):
        """One page of ``entries`` in time order. The cursor is opaque to a
        caller, so here it is the offset the next page starts at. Every entry
        has ``op_count``, ``ops_limit`` keeps its oldest operations, and
        ``entry_id`` reads that one entry, as the server does."""
        self.audit_pages.append({'order': order, 'start_time': start_time})
        entries = [{**e, 'op_count': len(e.get('ops') or []),
                    'ops': (e.get('ops') or [])[:ops_limit] if ops_limit else e.get('ops') or []}
                   for e in entries if not entry_id or e.get('id') == entry_id]
        if entry_id:
            return {'entries': entries, 'next_cursor': None}
        entries = sorted(entries, key=lambda e: e.get('time') or '', reverse=(order == 'desc'))
        start = int(cursor) if cursor else 0
        end = start + limit if limit else len(entries)
        return {'entries': entries[start:end],
                'next_cursor': str(end) if end < len(entries) else None}

    class _Documents(Resource):
        """Reads answer from the fixture. Writes record like any resource's,
        and queue when made on a batch."""

        def __init__(self, writer):
            super().__init__(writer, 'documents')
            self._root = _root(writer)

        def get(self, document_id, *, include_body=None, as_of=None, layers=None):
            """The fixture document, shaped as the server shapes a read (see
            ``_pruned``). ``as_of`` is accepted and answered with the fixture as
            it is: the fake has no history."""
            root = self._root
            root.reads.append({'id': document_id, 'layers': layers})
            root.record('read', document_id)
            path = f'/api/v1/documents/{segment(document_id)}'
            named = _client._csv_param(layers)
            if named and not include_body:
                raise _refusal(root, 400, '?layers= selects which layers a body read returns, '
                               'so it requires include-body=true.', 'GET', path)
            holder = root._holder(document_id)
            documents = holder['documents']
            if isinstance(documents, dict):
                if document_id not in documents:
                    raise _refusal(root, 404, 'Document not found', 'GET', path)
                doc = documents[document_id]
            else:
                doc = documents[min(len(root.reads) - 1, len(documents) - 1)]
            if not include_body:
                return {k: v for k, v in doc.items() if k != 'text_layers'}
            if not named:
                return doc
            named = set(named.split(','))
            unknown = sorted(named - _layer_ids(doc) - _layer_ids(holder['project']))
            if unknown:
                raise _refusal(root, 400, 'No such layer in this document\'s project: '
                               + ', '.join(unknown), 'GET', path)
            return _pruned(doc, named)

        @contextlib.contextmanager
        def locked(self, document_id, *, keep_alive=True, should_renew=None):
            # The lock routes are out-of-band signals: made on the client, and
            # logged straight through. The fake's lock is never lost.
            self._root.calls.append(('lock', document_id))
            try:
                yield DocumentLock(document_id)
            finally:
                self._root.calls.append(('unlock', document_id))

        def audit(self, document_id, *, start_time=None, end_time=None, op_types=None,
                  kinds=None):
            entries = [e for e in self._root._holder(document_id)['audit']
                       if any(d['id'] == document_id for d in e.get('documents', []))]
            return _audit_filter(entries, start_time, end_time, op_types, kinds)

        def audit_page(self, document_id, *, start_time=None, end_time=None,
                       op_types=None, kinds=None, order=None, limit=None, cursor=None,
                       ops_limit=None, entry_id=None):
            entries = self.audit(document_id, start_time=start_time, end_time=end_time,
                                 op_types=op_types, kinds=kinds)
            return self._root._audit_page(entries, order, limit, cursor, start_time, ops_limit,
                                          entry_id)

        def restore(self, document_id, as_of, *, dry_run=False, audit_message=None):
            """The server's restore, recorded dry or not. Either way it answers
            with ``restore_summary``: what WOULD change, or what did."""
            path = f'/api/v1/documents/{segment(document_id)}/restore'
            writer = self._client
            if isinstance(writer, _Batch):
                writer.check_open(path)
            return self._record_write('restore',
                                      {'args': (document_id, as_of), 'kwargs': {'dry_run': dry_run}},
                                      {'body': self._root.restore_summary},
                                      self._root.restore_summary)

        def _record_write(self, method, payload, result, answer):
            writer = self._client
            writer.fail_if_asked(f'documents.{method}')
            writer.record(f'documents.{method}', payload, result)
            return {'batched': True} if isinstance(writer, _Batch) else answer

    class _Projects:
        def __init__(self, client):
            self._client = client

        def get(self, id, *, as_of=None):
            """``as_of`` is accepted and answered with the fixture as it is, as
            the document read does."""
            return self._client._project(id, f'/api/v1/projects/{segment(id)}')['project']

        def list(self):
            c = self._client
            home = [c.project] if c.project else []
            return home + [spec['project'] for spec in (c.other_projects or {}).values()]

        def audit(self, project_id, *, start_time=None, end_time=None, op_types=None,
                  kinds=None):
            spec = self._client._project(project_id, f'/api/v1/projects/{segment(project_id)}/audit')
            return _audit_filter(spec['audit'], start_time, end_time, op_types, kinds)

        def audit_page(self, project_id, *, start_time=None, end_time=None,
                       op_types=None, kinds=None, order=None, limit=None, cursor=None,
                       ops_limit=None, entry_id=None):
            entries = self.audit(project_id, start_time=start_time, end_time=end_time,
                                 op_types=op_types, kinds=kinds)
            return self._client._audit_page(entries, order, limit, cursor, start_time, ops_limit,
                                            entry_id)

        def list_documents(self, id, *, as_of=None):
            docs = self._client._project(id, f'/api/v1/projects/{segment(id)}/documents')['documents']
            docs = docs.values() if isinstance(docs, dict) else docs
            return [{'id': d.get('id'), 'name': d.get('name'), 'version': d.get('version'),
                     'time_created': d.get('time_created'),
                     'time_modified': d.get('time_modified')} for d in docs]

    class _VocabLayers:
        """A vocabulary's reads, its log and the restore of one entry. Reads
        answer from ``vocabularies`` and ``vocab_audit`` (a vocabulary the fake
        does not hold is the server's 404). The restore records like any
        write, and queues when made on a batch."""

        def __init__(self, writer):
            self._client = writer
            self._root = _root(writer)

        def _vocabulary(self, id, path):
            vocabulary = self._root.vocabularies.get(id)
            if vocabulary is None:
                raise _refusal(self._root, 404, 'Vocab layer not found', 'GET', path)
            return vocabulary

        def get(self, id, *, include_items=None, as_of=None):
            vocabulary = self._vocabulary(id, f'/api/v1/vocab-layers/{segment(id)}')
            if include_items:
                return copy.deepcopy(vocabulary)
            return copy.deepcopy({k: v for k, v in vocabulary.items() if k != 'items'})

        def get_item_at(self, id, item_id, as_of):
            path = f'/api/v1/vocab-layers/{segment(id)}/items/{segment(item_id)}'
            for item in self._vocabulary(id, path).get('items') or []:
                if item.get('id') == item_id:
                    return copy.deepcopy(item)
            raise _refusal(self._root, 404, 'The entry did not exist at that time.', 'GET', path)

        def audit(self, id, *, start_time=None, end_time=None, op_types=None, item_id=None,
                  kinds=None):
            self._vocabulary(id, f'/api/v1/vocab-layers/{segment(id)}/audit')
            key = (id, item_id) if item_id else id
            return _audit_filter(self._root.vocab_audit.get(key, []), start_time, end_time,
                                 op_types, kinds)

        def audit_page(self, id, *, start_time=None, end_time=None,
                       op_types=None, kinds=None, order=None, limit=None, cursor=None,
                       ops_limit=None, entry_id=None, item_id=None):
            entries = self.audit(id, start_time=start_time, end_time=end_time, op_types=op_types,
                                 item_id=item_id, kinds=kinds)
            return self._root._audit_page(entries, order, limit, cursor, start_time, ops_limit,
                                          entry_id)

        def restore_item(self, id, item_id, as_of, *, dry_run=False, audit_message=None):
            """The server's entry restore, recorded dry or not. Either way it
            answers with ``vocab_restore_summary``: what WOULD change, or what
            did."""
            writer = self._client
            if isinstance(writer, _Batch):
                writer.check_open(f'/api/v1/vocab-layers/{segment(id)}/items/{segment(item_id)}/restore')
            summary = self._root.vocab_restore_summary
            writer.fail_if_asked('vocab_layers.restore_item')
            writer.record('vocab_layers.restore_item',
                          {'args': (id, item_id, as_of), 'kwargs': {'dry_run': dry_run}},
                          {'body': summary})
            return {'batched': True} if isinstance(writer, _Batch) else summary

    class _VocabItems(Resource):
        """One entry read by id, answered from ``vocabularies`` as the server
        shapes it (the entry with its vocabulary as ``layer``). An entry no
        vocabulary holds, deleted or merged away, is the server's 404 (an
        administrator's answer: anyone else gets a 403, which a test gives
        through ``fails``). Writes record like any resource's, and queue when
        made on a batch."""

        def __init__(self, writer):
            super().__init__(writer, 'vocab_items')
            self._root = _root(writer)

        def get(self, id):
            root = self._root
            root.fail_if_asked('vocab_items.get')
            for vid, vocabulary in root.vocabularies.items():
                for item in vocabulary.get('items') or []:
                    if item.get('id') == id:
                        return copy.deepcopy({**item, 'layer': vid})
            raise _refusal(root, 404, 'Vocab item not found', 'GET', f'/api/v1/vocab-items/{segment(id)}')

    class _Tokens(Resource):
        """One token read by id, answered from the documents as the fixture
        holds them now: the document a read would answer (the last one read,
        for a list), else any project's. A token no document holds is the
        server's 404. Writes record like any resource's, and queue when made
        on a batch."""

        def __init__(self, writer):
            super().__init__(writer, 'tokens')
            self._root = _root(writer)

        def get(self, token_id):
            root = self._root
            root.fail_if_asked('tokens.get')
            for spec in [root._home(), *(root.other_projects or {}).values()]:
                documents = spec['documents']
                if isinstance(documents, dict):
                    trees = list(documents.values())
                else:
                    trees = [documents[max(0, min(len(root.reads) - 1, len(documents) - 1))]] if documents else []
                for tree in trees:
                    for layer in (kl for tl in tree.get('text_layers') or []
                                  for kl in tl.get('token_layers') or []):
                        for token in layer.get('tokens') or []:
                            if token.get('id') == token_id:
                                return copy.deepcopy({**token, 'token_layer': layer.get('id')})
            raise _refusal(root, 404, 'Token not found', 'GET', f'/api/v1/tokens/{segment(token_id)}')

    class _Comments:
        """The project's comments, read from the fixture. A comment posted is
        recorded, queued when made on a batch, and not added to the rows a
        later ``list`` reads."""

        def __init__(self, writer):
            self._writer = writer
            self._root = _root(writer)

        def list(self, project_id, *, document_id=None, entity_type=None, entity_id=None):
            rows = self._root._project(project_id, f'/api/v1/projects/{segment(project_id)}/comments')
            return [r for r in rows['comments']
                    if (not document_id or r.get('document_id') == document_id)
                    and (not entity_type or r.get('entity_type') == entity_type)
                    and (not entity_id or r.get('entity_id') == entity_id)]

        def create(self, entity_type, entity_id, body, *, anchor_label=None, id=None):
            writer = self._writer
            on_batch = isinstance(writer, _Batch)
            if on_batch:
                writer.check_open('/api/v1/comments')
            new = id or writer.new_id('comments')
            writer.fail_if_asked('comments.create')
            kwargs = {} if anchor_label is None else {'anchor_label': anchor_label}
            if id is not None:
                kwargs['id'] = id
            comment = {'id': new, 'entity_type': entity_type, 'entity_id': entity_id,
                       'body': body, 'anchor_label': anchor_label, 'edited': False}
            writer.record('comments.create',
                          {'args': (entity_type, entity_id, body), 'kwargs': kwargs},
                          {'body': comment})
            return {'batched': True} if on_batch else comment

    class _Guidelines:
        """The project's annotation manual. A write is recorded like any
        other and changes the rows, at once on the client and when the batch
        submits on a batch."""

        def __init__(self, writer):
            self._writer = writer
            self._root = _root(writer)

        def _rows(self, project_id):
            path = f'/api/v1/projects/{segment(project_id)}/guidelines'
            return self._root._project(project_id, path)['guidelines']

        def _table(self, guideline_id, method):
            """The rows of whichever project holds the guideline."""
            for rows in self._root._guideline_tables():
                if any(r.get('id') == guideline_id for r in rows):
                    return rows
            raise _refusal(self._root, 404, 'Guideline not found', method,
                           f'/api/v1/guidelines/{segment(guideline_id)}')

        def _row(self, guideline_id, method):
            rows = self._table(guideline_id, method)
            return next(r for r in rows if r.get('id') == guideline_id)

        def _write(self, kind, path, payload, result, effect):
            """Record a write and apply ``effect``, now on the client and at
            submit on a batch, where the server checks what it checks."""
            writer = self._writer
            on_batch = isinstance(writer, _Batch)
            if on_batch:
                writer.check_open(path)
            writer.fail_if_asked(kind)
            if on_batch:
                writer.record(kind, payload, result)
                writer.defer(effect)
                return {'batched': True}
            answer = effect()
            writer.record(kind, payload, result)
            return answer

        def list(self, project_id, *, include_bodies=None):
            out = []
            for r in self._rows(project_id):
                row = {'project': project_id, 'created_at': r.get('updated_at'), **r}
                if not include_bodies:
                    row = {k: v for k, v in row.items() if k != 'body'} | {
                        'body_chars': len(r.get('body') or '')}
                out.append(row)
            return out

        def get(self, guideline_id):
            return dict(self._row(guideline_id, 'GET'))

        def create(self, project_id, title, *, body=None, pinned=None, audit_message=None,
                   id=None):
            new = id or self._writer.new_id('guidelines')
            now = _now_iso()
            row = {'id': new, 'project': project_id, 'title': title, 'body': body or '',
                   'pinned': bool(pinned), 'created_at': now, 'updated_at': now}

            rows = self._rows(project_id)

            def effect():
                rows.append(row)
                return {'id': new}
            kwargs = {'body': body or ''}
            if id is not None:
                kwargs['id'] = id
            return self._write('guidelines.create', f'/api/v1/projects/{segment(project_id)}/guidelines',
                               {'args': (project_id, title), 'kwargs': kwargs},
                               {'body': {'id': new}}, effect)

        def update(self, guideline_id, *, title=None, body=None, pinned=None,
                   expected_updated_at=None, audit_message=None):
            """The server's own rule: given ``expected_updated_at`` and no
            longer matching, nothing is written and this is a 409. Omitted, the
            write is unconditional."""
            changed = {k: v for k, v in (('title', title), ('body', body), ('pinned', pinned))
                       if v is not None}
            path = f'/api/v1/guidelines/{segment(guideline_id)}'

            def effect():
                row = self._row(guideline_id, 'PATCH')
                if expected_updated_at and expected_updated_at != row.get('updated_at'):
                    raise _refusal(self._root, 409, 'This guideline was changed by someone '
                                   'else after you opened it', 'PATCH', path)
                row.update(changed)
                row['updated_at'] = _now_iso()
                return dict(row)
            return self._write('guidelines.update', path,
                               {'args': (guideline_id,),
                                'kwargs': {'expected_updated_at': expected_updated_at, **changed}},
                               {'body': {'id': guideline_id}}, effect)

        def delete(self, guideline_id, audit_message=None):
            path = f'/api/v1/guidelines/{segment(guideline_id)}'

            def effect():
                self._table(guideline_id, 'DELETE').remove(self._row(guideline_id, 'DELETE'))
            return self._write('guidelines.delete', path, guideline_id, {'body': {}}, effect)

    class _Messages:
        """Service discovery, answered from ``services``. The route is
        reader-gated, so a project the fake does not know is a 403."""

        def __init__(self, client):
            self._client = client

        def discover_services(self, project_id):
            c = self._client
            c._project(project_id, f'/api/v1/projects/{segment(project_id)}/services')
            return [dict(s) for s in c.services.get(project_id, [])]

    class _Users:
        """A user's record, as the server answers a token reading its own:
        an administrator when ``admins`` names them."""

        def __init__(self, client):
            self._client = client

        def get(self, id):
            uid = normalize_user_id(id)
            return {'id': uid, 'username': uid, 'is_admin': uid in self._client.admins}

    class _UserData:
        """The user's private key/value store, in memory and not logged. A
        value comes back as the real client hands it back: its keys recased
        on the way out and in (``kebab-key`` reads ``kebab_key``, ``ns/k``
        reads ``k``), apart from what sits under ``metadata``."""

        def __init__(self, base_url='http://plaid.internal:8085'):
            self.base_url = base_url
            #: (user_id, key) -> {'value', 'updated_at', 'version'}
            #: The user id as the server stores it (`normalize_user_id`).
            self.store = {}

        def _missing(self, user_id, key, method):
            return _refusal(self, 404, 'No such entry', method,
                            f'/api/v1/users/{segment(user_id)}/data/{segment(key)}')

        def get(self, user_id, key):
            entry = self.store.get((normalize_user_id(user_id), key))
            if entry is None:
                raise self._missing(user_id, key, 'GET')
            return {'key': key, 'updated_at': entry['updated_at'],
                    'version': entry.get('version', 1),
                    'value': copy.deepcopy(entry['value'])}

        def put(self, user_id, key, value, version=None):
            """As the server: every write raises the version, and one naming
            a version the entry is no longer at (0: there is an entry) is
            refused with 409 and the stored version."""
            was = self.store.get((normalize_user_id(user_id), key))
            stored = was.get('version', 1) if was else 0
            if version is not None and version != stored:
                return self._version_mismatch(user_id, key, stored, was)
            wire = json.loads(json.dumps(transform_request(value)))
            entry = {'value': transform_response(wire), 'updated_at': _now_iso(), 'version': stored + 1}
            self.store[(normalize_user_id(user_id), key)] = entry
            return {'key': key, 'updated_at': entry['updated_at'], 'version': entry['version']}

        def _version_mismatch(self, user_id, key, stored, was):
            path = f'/api/v1/users/{segment(user_id)}/data/{segment(key)}'
            raise PlaidAPIError(f'HTTP 409 version-mismatch at {self.base_url}{path}', status=409,
                                url=f'{self.base_url}{path}', method='PUT',
                                response_data={'error': 'version-mismatch', 'version': stored,
                                               'updated_at': was['updated_at'] if was else None})

        def delete(self, user_id, key):
            if self.store.pop((normalize_user_id(user_id), key), None) is None:
                raise self._missing(user_id, key, 'DELETE')

        def _entries(self, user_id, prefix, pattern, include_values):
            """Every matching entry, ordered by key like the server's listing."""
            rows = [{'key': k, 'updated_at': e['updated_at'], 'version': e.get('version', 1),
                     **({'value': copy.deepcopy(e['value'])} if include_values else {})}
                    for (u, k), e in self.store.items()
                    if u == normalize_user_id(user_id)
                    and (not prefix or k.startswith(prefix))
                    and (not pattern or fnmatch.fnmatchcase(k, pattern))]
            rows.sort(key=lambda r: r['key'])
            return rows

        def list(self, user_id, *, prefix=None, pattern=None, include_values=False,
                 page_size=100):
            """The full flat list, as the real client's auto-paginating list.

            ``pattern`` is a GLOB over the whole key (``*`` any run, ``?`` one
            character). ``page_size`` only sets how many entries a request
            carries, so here it is accepted and unused.
            """
            return self._entries(user_id, prefix, pattern, include_values)

        def list_page(self, user_id, *, prefix=None, pattern=None, include_values=False,
                      limit=None, cursor=None):
            """One page, as the envelope the real client hands back. The cursor
            is opaque to a caller, so it is the last key of the page it came
            from."""
            rows = self._entries(user_id, prefix, pattern, include_values)
            if cursor is not None:
                rows = [r for r in rows if r['key'] > cursor]
            page, rest = rows[:limit or 100], rows[limit or 100:]
            return {'entries': page,
                    'next_cursor': page[-1]['key'] if rest else None}


# Core's job constants (plaid.sql.job), as the fake jobs keep them.
_JOB_APPS = ('igt',)
_JOB_ACTIVE = ('waiting', 'running', 'stopping')
_JOB_FINAL = ('done', 'cancelled', 'failed')
_JOB_LEASE_S = 120
#: core's ``resumes-max``: how many times a lapsed job is taken up again (S3-3)
_JOB_RESUMES_MAX = 10
_JOB_HEARTBEAT_S = 30
_JOB_DOCUMENTS_MAX = 500
_JOB_INSTRUCTIONS_MAX_CHARS = 2000
_JOB_SETUP_MAX_CHARS = 4000
_JOB_WORKER_SETTINGS_MAX_CHARS = 2000


def _composed(value):
    """``value`` with every string in it, keys too, composed (NFC), as core
    composes every string of a request body."""
    import unicodedata
    if isinstance(value, str):
        return unicodedata.normalize('NFC', value)
    if isinstance(value, dict):
        return {_composed(k): _composed(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_composed(v) for v in value]
    return value
_JOB_REPORT_MAX_BYTES = 1000000
_JOB_ANALYSIS_MAX_CHARS = 4000
_JOB_DECISIONS_PER_CALL = 1000
#: The form of a job's piece summaries among its decisions, the one core reads by name.
_JOB_PIECE_FORM = ' piece'
_JOB_SKIPPED_PER_DOCUMENT = 500
_JOB_COUNT_KEYS = ('translations', 'refreshed', 'words', 'links', 'entries', 'changed', 'proposed', 'changes',
                   'deletions', 'repeated', 'skipped_more', 'analyzed', 'peoples_values_changed', 'text_changes',
                   'peoples_outside', 'words_added', 'tokens_changed', 'too_long_more')


class _FakeJobs:
    """``client.jobs`` of a ``FakeClient``: the jobs of the server, in memory,
    under core's state rules (CONTRACT 3 of the jobs round), so a job worker
    runs with no core. Every call answers as the real client hands the
    answer back (snake_case, no ``job/``) and refuses as core does, with the
    same status, ``error`` and ``code``.

    The knobs a test sets:

    - ``now``: the clock, a function answering seconds (``time.time``). A
      lease lapses ``JOB_LEASE_S`` (120) seconds after the last heartbeat.
    - ``user``: who the calls are made as, the starter of a job ``create``
      makes and the account a ``claim`` records.
    - ``can_write(user_id, project_id)``: whether the starter still writes
      the project (always, unless set). ``claim`` and ``heartbeat`` ask it,
      and settle the job ``failed``, ``starter-access``, when it says no.
    - ``model_load``: ``{pool: {'in_flight', 'last_finished_at'}}``, what
      ``model_busy`` answers (no load for a pool not named).
    - ``hidden_projects``: projects being deleted. ``claim`` passes their jobs
      over, and a worker call on one answers 404.

    A project's documents are the fixture's (``documents``, or a project of
    ``projects``), and a document row's ``name`` is read from them, None once
    the document is gone. Roles are not modelled beyond ``can_write``: any
    caller may create, cancel or call a worker route, and an unknown job is
    the admin's 404. Every call is kept in ``calls`` as ``(method, payload)``,
    apart from the client's own log, so a heartbeat thread does not mix into
    the writes a test reads. A batch's ``jobs`` is the client's: the worker's
    calls go over the wire from a batch, and a test of the worker does not
    start a job on one."""

    def __init__(self, client):
        self._client = client
        self.now = time.time
        self.user = 'user@example.com'
        self.can_write = lambda user_id, project_id: True
        self.model_load = {}
        self.hidden_projects = set()
        #: (method, payload) for each call, in order
        self.calls = []
        #: job id -> the stored job, its rows under ``documents``
        self.rows = {}
        #: job id -> {(form, key): decision row}
        self.decision_rows = {}
        self._seen = {'seen_at': None, 'model': None, 'settings': None}
        self._seq = itertools.count()
        self._tokens = itertools.count(1)

    # -- helpers --
    def _iso(self, seconds=None):
        at = self.now() if seconds is None else seconds
        return datetime.fromtimestamp(at, timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')

    def _refuse(self, status, method, path, error, **extra):
        url = f'{self._client.base_url}{path}'
        return PlaidAPIError(f'HTTP {status} {error} at {url}', status=status, url=url, method=method,
                             response_data={'error': error, **extra})

    def _documents_of(self, project_id):
        path = f'/api/v1/projects/{segment(project_id)}/documents'
        docs = self._client._project(project_id, path)['documents']
        docs = docs.values() if isinstance(docs, dict) else docs
        return {d.get('id'): d for d in docs}

    def _live_lease(self, job):
        return (job['state'] in ('running', 'stopping') and job['heartbeat_s_at'] is not None
                and self.now() - job['heartbeat_s_at'] < _JOB_LEASE_S)

    def _shape(self, job, *, documents=True, report=True):
        out = {k: copy.deepcopy(v) for k, v in job.items()
               if k not in ('documents', 'report', 'heartbeat_s_at', 'seq', 'core_failed', 'resumes',
                            'worker_id', 'worker_user')}
        out['lease_s'] = _JOB_LEASE_S
        out['lapsed'] = job['state'] in ('running', 'stopping') and not self._live_lease(job)
        out['ahead'] = (sum(1 for j in self.rows.values()
                            if j['state'] in _JOB_ACTIVE and j['seq'] < job['seq'])
                        if job['state'] == 'waiting' else None)
        if documents:
            try:
                live = self._documents_of(job['project'])
            except PlaidAPIError:
                live = {}
            out['documents'] = [{**copy.deepcopy(row), 'name': (live.get(row['document_id']) or {}).get('name')}
                                for row in job['documents']]
        if report:
            out['report'] = copy.deepcopy(job['report'])
        return out

    def _job(self, job_id, method, path):
        """The job a worker route names: 404 for one unknown or in a project
        being deleted."""
        job = self.rows.get(job_id)
        if job is None or job['project'] in self.hidden_projects:
            raise self._refuse(404, method, path, 'Job not found')
        return job

    def _held(self, job_id, worker_id, method, path):
        job = self._job(job_id, method, path)
        if job['worker_id'] != worker_id:
            raise self._refuse(409, method, path, 'Another worker holds this job.', code='job-taken')
        return job

    def _working(self, job_id, worker_id, method, path):
        """The job a document row or decision names: ``_held``'s refusals,
        and 409 ``job-finished`` once it has ended, apart from a job core
        failed whose report the worker has not sent yet."""
        job = self._held(job_id, worker_id, method, path)
        if job['state'] in _JOB_FINAL and not (job['core_failed'] and job['report'] is None):
            raise self._refuse(409, method, path, 'This job has ended.', code='job-finished')
        return job

    def _report_from_rows(self, job, stopped):
        """The report core writes itself, from the document rows."""
        rows = [copy.deepcopy(r) for r in job['documents']]
        for r in rows:
            if r['state'] != 'done' or (r['counts'] or {}).get('matched') == 0:
                # The checks list a document's sentences too long before any
                # work: none counts where the job did not get to it.
                r['skipped'] = [s for s in r['skipped'] if s.get('reason') != 'too-long']
                r['counts'] = {k: v for k, v in (r['counts'] or {}).items() if k != 'too_long_more'}
        sums = {k: sum((r['counts'] or {}).get(k, 0) for r in rows) for k in _JOB_COUNT_KEYS}
        skipped = [s for r in rows for s in r['skipped']]

        def skips(reason):
            return sum(1 for s in skipped if s.get('reason') == reason)

        return {
            'state': job['state'], 'reason': job['reason'], 'instructions': job['instructions'],
            'started_by': job['started_by'], 'model': job['model'],
            'started_at': job['started_at'], 'finished_at': job['finished_at'],
            'paused_for_people_s': None, 'paused_for_model_s': None, 'stopped': stopped,
            'totals': {
                'documents_done': sum(1 for r in rows if r['state'] == 'done'),
                'documents_in_use': sum(1 for r in rows if r['state'] == 'in-use'),
                'documents_gone': sum(1 for r in rows if r['state'] == 'gone'),
                'documents_not_reached': sum(1 for r in rows
                                             if r['state'] not in ('done', 'in-use', 'gone')),
                # The sentences written in, as the worker counts them.
                'sentences': sums['analyzed'],
                **{k: sums[k] for k in ('translations', 'refreshed', 'words', 'links', 'entries')},
                'skipped_too_long': skips('too-long'), 'skipped_failed': skips('failed'),
                'skipped_changed': skips('changed'), 'skipped_interrupted': skips('interrupted'),
                'skipped_no_answer': skips('no-answer'),
                'skipped_more': sums['skipped_more'], 'changed': sums['changed'], 'proposed': sums['proposed'],
                'changes': sums['changes'], 'deletions': sums['deletions'], 'repeated': sums['repeated'],
                'peoples_values_changed': sums['peoples_values_changed'] + sums['peoples_outside'],
                'text_changes': sums['text_changes'],
                **{k: sums[k] for k in ('peoples_outside', 'words_added', 'tokens_changed', 'too_long_more')}},
            'documents': [{k: copy.deepcopy(r[k]) for k in
                           ('document_id', 'state', 'sentences', 'targets', 'done', 'counts',
                            'skipped', 'gloss_group', 'harmonize_group')} for r in rows],
            'harmonize': {'changed': [], 'left': [], 'changed_more': 0, 'left_more': 0},
            'entries': {'created': [], 'unlinked': [], 'created_more': 0, 'unlinked_more': 0, 'lexicons': []},
        }

    def _settle_rows(self, job):
        """Every end, whoever decides it: the rows the job did not finish
        are ``not-reached``."""
        for row in job['documents']:
            if row['state'] in ('waiting', 'working', 'deferred'):
                row.update(state='not-reached', updated_at=self._iso())

    def _end(self, job, state, reason, *, stopped=_client._UNSET):
        """Settle a job as core does when core decides the end: a final
        state, its time, the worker's line cleared, the rows settled, and
        when ``stopped`` is given, the report core writes from the rows."""
        job.update(state=state, reason=reason, finished_at=self._iso(), message=None,
                   current_document=None, waiting_for=None)
        self._settle_rows(job)
        if stopped is not _client._UNSET:
            job['report'] = self._report_from_rows(job, stopped)

    # -- a person's calls --
    def create(self, project_id, app, instructions, documents=None, *, id=None, setup=None):
        path = f'/api/v1/projects/{segment(project_id)}/jobs'
        self.calls.append(('create', {'project_id': project_id, 'app': app, 'instructions': instructions,
                                      'documents': None if documents is None else list(documents), 'id': id,
                                      'setup': copy.deepcopy(setup)}))
        live = self._documents_of(project_id)
        if app not in _JOB_APPS:
            raise self._refuse(400, 'POST', path, f'Unknown app: {app}.')
        # core checks the setup before the instructions
        if setup is not None:
            if not isinstance(setup, dict):
                raise self._refuse(400, 'POST', path, 'setup: give a JSON object.')
            # core composes every string of a body (NFC), then counts the
            # characters of the compact JSON text it stores
            setup = _composed(setup)
            n = len(json.dumps(setup, ensure_ascii=False, separators=(',', ':')))
            if n > _JOB_SETUP_MAX_CHARS:
                raise self._refuse(400, 'POST', path, f'The setup is {n:,} characters as JSON. '
                                                      f"A job's setup is at most {_JOB_SETUP_MAX_CHARS:,}.")
        if not (instructions or '').strip():
            raise self._refuse(400, 'POST', path, 'instructions: say what the job is to do.')
        if len(instructions) > _JOB_INSTRUCTIONS_MAX_CHARS:
            raise self._refuse(400, 'POST', path, f'The instructions are {len(instructions):,} characters. '
                                                  f"A job's instructions are at most {_JOB_INSTRUCTIONS_MAX_CHARS:,}.")
        if documents is not None:
            if not documents:
                raise self._refuse(400, 'POST', path,
                                   'documents: give at least one document, or leave them out for all.')
            documents = list(dict.fromkeys(documents))
            outside = sum(1 for d in documents if d not in live)
            if outside == 1:
                raise self._refuse(400, 'POST', path, 'documents: 1 is not a document of this project.')
            if outside:
                raise self._refuse(400, 'POST', path, f'documents: {outside} are not documents of this project.')
            if len(documents) > _JOB_DOCUMENTS_MAX:
                raise self._refuse(400, 'POST', path, f'A job takes at most {_JOB_DOCUMENTS_MAX} documents. '
                                                      f'This one names {len(documents):,}.')
        if documents is None:
            if not live:
                raise self._refuse(400, 'POST', path, 'This project has no documents.')
            documents = [d for d, _ in sorted(live.items(), key=lambda kv: (kv[1].get('name') or '', kv[0]))]
        for other in self.rows.values():
            if other['project'] == project_id and other['state'] in _JOB_ACTIVE:
                raise self._refuse(409, 'POST', path, 'This project already has a job.', code='job-active',
                                   job=other['id'])
        if id is not None and id in self.rows:
            raise self._refuse(409, 'POST', path, 'id-taken', deleted=False)
        job_id = id or str(uuid7())
        at = self._iso()
        self.rows[job_id] = {
            'id': job_id, 'project': project_id, 'app': app,
            'instructions': instructions,
            'started_by': self.user, 'started_by_name': self.user.split('@')[0],
            'state': 'waiting', 'phase': None, 'reason': None, 'message': None, 'waiting_for': None,
            'current_document': None, 'cancelled_by': None, 'model': None,
            'created_at': at, 'started_at': None, 'heartbeat_at': None, 'finished_at': None,
            'documents': [{'document_id': d, 'position': i, 'state': 'waiting', 'sentences': None,
                           'targets': None, 'done': None, 'last_sentence': None, 'defers': 0,
                           'counts': {}, 'skipped': [], 'gloss_group': None, 'harmonize_group': None,
                           'updated_at': at} for i, d in enumerate(documents)],
            'report': None,
            'heartbeat_s_at': None, 'seq': next(self._seq), 'worker_id': None, 'worker_user': None,
            'core_failed': False,
        }
        if setup is not None:
            # kept as core keeps it, and read back as the wire gives it
            self.rows[job_id]['setup'] = transform_response(transform_request(copy.deepcopy(setup)))
        return self._shape(self.rows[job_id])

    def list(self, project_id):
        """A project's jobs, newest first, each without documents and report
        and with ``document_count``."""
        self.calls.append(('list', {'project_id': project_id}))
        self._client._project(project_id, f'/api/v1/projects/{segment(project_id)}/jobs')
        jobs = sorted((j for j in self.rows.values() if j['project'] == project_id),
                      key=lambda j: j['seq'], reverse=True)
        return [{**self._shape(j, documents=False, report=False), 'document_count': len(j['documents'])}
                for j in jobs]

    def list_page(self, project_id, *, limit=None, cursor=None):
        """One page, as the envelope the real client hands back. The cursor
        is opaque to a caller, so here it is the index the next page starts at."""
        rows = self.list(project_id)
        start = int(cursor or 0)
        end = start + (limit or 100)
        return {'entries': rows[start:end], 'next_cursor': str(end) if end < len(rows) else None}

    def iter_pages(self, project_id, *, page_size=1000):
        rows = self.list(project_id)
        for start in range(0, len(rows), page_size):
            yield rows[start:start + page_size]

    def get(self, job_id):
        self.calls.append(('get', {'job_id': job_id}))
        job = self._job(job_id, 'GET', f'/api/v1/jobs/{segment(job_id)}')
        # As core's: History holds a write under a group the job's rows name.
        groups = {g for r in job['documents'] for g in (r.get('gloss_group'), r.get('harmonize_group')) if g}
        return {**self._shape(job), 'wrote': bool(groups & getattr(self._client, 'written_groups', set()))}

    def pieces(self, job_id):
        """What the job has done so far, newest first: its decision rows of
        the form ``" piece"``, each ``{seq, piece}`` with the row's JSON read
        back as the wire gives it."""
        self.calls.append(('pieces', {'job_id': job_id}))
        self._job(job_id, 'GET', f'/api/v1/jobs/{segment(job_id)}/pieces')
        rows = [r for (form, _k), r in self.decision_rows.get(job_id, {}).items() if form == _JOB_PIECE_FORM]
        return [{'seq': r['key'], 'piece': transform_response(json.loads(r['analysis']))}
                for r in sorted(rows, key=lambda r: r['key'], reverse=True)]

    def pieces_page(self, job_id, *, limit=None, cursor=None):
        """One page, as the envelope the real client hands back. Keyset, as
        core's: the cursor is the last number of the page before, so a row
        added between two pages (newer, so above it) is never read twice."""
        rows = [r for r in self.pieces(job_id) if cursor is None or r['seq'] < cursor]
        page = rows[:limit or 100]
        return {'entries': page, 'next_cursor': page[-1]['seq'] if len(page) < len(rows) else None}

    def active(self, project_id):
        self.calls.append(('active', {'project_id': project_id}))
        for job in self.rows.values():
            if job['project'] == project_id and job['state'] in _JOB_ACTIVE:
                return self._shape(job, report=False) | {'report': None}
        return None

    def cancel(self, job_id):
        path = f'/api/v1/jobs/{segment(job_id)}/cancel'
        self.calls.append(('cancel', {'job_id': job_id}))
        job = self._job(job_id, 'POST', path)
        if job['state'] in _JOB_FINAL:
            raise self._refuse(409, 'POST', path, 'This job has ended.', code='job-finished')
        if job['cancelled_by'] is None:
            job['cancelled_by'] = self.user
        if job['state'] == 'waiting':
            self._end(job, 'cancelled', 'cancelled')
        elif not self._live_lease(job):
            self._end(job, 'cancelled', 'cancelled', stopped='without-worker')
        else:
            job['state'] = 'stopping'
        return self._shape(job)

    def undo(self, job_id, *, dry_run=False):
        """Core's undo of a whole job: refused 409 while the job is waiting,
        running or stopping, else answered with the client's ``undo_summary``
        (the fake applies nothing), recorded dry or not."""
        path = f'/api/v1/jobs/{segment(job_id)}/undo'
        self.calls.append(('undo', {'job_id': job_id, 'dry_run': dry_run}))
        job = self._job(job_id, 'POST', path)
        if job['state'] not in _JOB_FINAL:
            raise self._refuse(409, 'POST', path, 'This job has not ended. A job is undone once it has stopped.')
        summary = _undo_answer(self._client.undo_summary)
        # As core's read: the job stands undone once an undo wrote something,
        # and the undo is final (``audit.undo`` refuses its operation).
        if not dry_run and summary and summary.get('operation'):
            job['undone'] = {'operation': summary['operation'],
                             'time': _now_iso(),
                             'user': self.user}
        return summary

    def worker(self):
        self.calls.append(('worker', {}))
        return {**self._seen, 'instructions_max_chars': _JOB_INSTRUCTIONS_MAX_CHARS, 'documents_max': _JOB_DOCUMENTS_MAX}

    # -- the worker's calls --
    def claim(self, worker_id, model, apps, *, settings=None):
        self.calls.append(('claim', {'worker_id': worker_id, 'model': model, 'apps': list(apps),
                                     **({'settings': settings} if settings is not None else {})}))
        if settings is not None:
            # as core checks a claim's settings, before it notes the worker
            path = '/api/v1/jobs/claim'
            if not isinstance(settings, dict):
                raise self._refuse(400, 'POST', path, 'settings: give a JSON object.')
            settings = _composed(settings)
            n = len(json.dumps(settings, ensure_ascii=False, separators=(',', ':')))
            if n > _JOB_WORKER_SETTINGS_MAX_CHARS:
                raise self._refuse(400, 'POST', path, f'The settings are {n:,} characters as JSON. '
                                                      f"A worker's settings are at most "
                                                      f'{_JOB_WORKER_SETTINGS_MAX_CHARS:,}.')
        self._seen = {'seen_at': self._iso(), 'model': model, 'settings': settings}
        if any(self._live_lease(j) for j in self.rows.values()):
            return None
        while True:
            pool = sorted((j for j in self.rows.values()
                           if j['app'] in apps and j['project'] not in self.hidden_projects),
                          key=lambda j: j['seq'])
            job = (next((j for j in pool if j['state'] in ('running', 'stopping')), None)
                   or next((j for j in pool if j['state'] == 'waiting'), None))
            if job is None:
                return None
            if not self.can_write(job['started_by'], job['project']):
                self._end(job, 'failed', 'starter-access', stopped=None)
                continue
            if job['state'] != 'waiting' and job.get('resumes', 0) >= _JOB_RESUMES_MAX:
                # Taken up again too often (S3-3): ended as core ends it.
                if job['state'] == 'stopping':
                    self._end(job, 'cancelled', 'cancelled', stopped='without-worker')
                else:
                    self._end(job, 'failed', 'worker-lost', stopped=None)
                continue
            break
        if job['state'] != 'waiting':
            job['resumes'] = job.get('resumes', 0) + 1
        if job['state'] != 'stopping':
            job['state'] = 'running'
        job.update(worker_id=worker_id, worker_user=self.user, model=model,
                   heartbeat_at=self._iso(), heartbeat_s_at=self.now())
        if job['started_at'] is None:
            job['started_at'] = job['heartbeat_at']
        return {'job': self._shape(job), 'token': f'job-token-{next(self._tokens)}',
                'heartbeat_s': _JOB_HEARTBEAT_S}

    def heartbeat(self, job_id, worker_id, *, phase=_client._UNSET, message=_client._UNSET,
                  waiting_for=_client._UNSET, current_document=_client._UNSET):
        path = f'/api/v1/jobs/{segment(job_id)}/heartbeat'
        fields = {k: v for k, v in (('phase', phase), ('message', message), ('waiting_for', waiting_for),
                                    ('current_document', current_document)) if v is not _client._UNSET}
        self.calls.append(('heartbeat', {'job_id': job_id, 'worker_id': worker_id, **fields}))
        job = self._held(job_id, worker_id, 'POST', path)
        self._seen['seen_at'] = self._iso()
        lost = self._refuse(409, 'POST', path,
                            'The person who started this job can no longer write in this project.',
                            code='job-failed', reason='starter-access')
        if job['core_failed'] and job['report'] is None:
            raise lost
        if job['state'] in _JOB_FINAL:
            raise self._refuse(409, 'POST', path, 'This job has ended.', code='job-finished')
        if not self.can_write(job['started_by'], job['project']):
            self._end(job, 'failed', 'starter-access')
            job['core_failed'] = True
            raise lost
        # Measured as core's schema measures a string: in UTF-16 units.
        if len((fields.get('message') or '').encode('utf-16-le')) // 2 > 300:
            raise self._refuse(400, 'POST', path, 'message: at most 300 characters.')
        if fields.get('phase') not in (None, 'checking', 'planning', 'working', 'harmonizing', 'reporting'):
            raise self._refuse(400, 'POST', path, f"Unknown phase: {fields['phase']}.")
        if fields.get('waiting_for') not in (None, 'people', 'model'):
            raise self._refuse(400, 'POST', path, f"Unknown waiting-for: {fields['waiting_for']}.")
        job.update(fields)
        job.update(heartbeat_at=self._iso(), heartbeat_s_at=self.now())
        return {'state': job['state'], 'token': f'job-token-{next(self._tokens)}', 'lease_s': _JOB_LEASE_S}

    def update_document(self, job_id, document_id, worker_id, *, state=_client._UNSET,
                        sentences=_client._UNSET, targets=_client._UNSET, done=_client._UNSET,
                        last_sentence=_client._UNSET, defers=_client._UNSET, counts=_client._UNSET,
                        skipped=_client._UNSET, gloss_group=_client._UNSET,
                        harmonize_group=_client._UNSET):
        path = f'/api/v1/jobs/{segment(job_id)}/documents/{segment(document_id)}'
        fields = {k: copy.deepcopy(v) for k, v in (
            ('state', state), ('sentences', sentences), ('targets', targets), ('done', done),
            ('last_sentence', last_sentence), ('defers', defers), ('counts', counts),
            ('skipped', skipped), ('gloss_group', gloss_group), ('harmonize_group', harmonize_group))
            if v is not _client._UNSET}
        self.calls.append(('update_document', {'job_id': job_id, 'document_id': document_id,
                                               'worker_id': worker_id, **fields}))
        job = self._working(job_id, worker_id, 'PUT', path)
        row = next((r for r in job['documents'] if r['document_id'] == document_id), None)
        if row is None:
            raise self._refuse(404, 'PUT', path, 'Document not in job')
        if len(fields.get('skipped') or []) > _JOB_SKIPPED_PER_DOCUMENT:
            raise self._refuse(400, 'PUT', path, f'skipped: at most {_JOB_SKIPPED_PER_DOCUMENT} sentences.')
        row.update(fields, updated_at=self._iso())
        return self._shape(job)['documents'][row['position']]

    def finish(self, job_id, worker_id, state, report, reason=None):
        path = f'/api/v1/jobs/{segment(job_id)}/finish'
        self.calls.append(('finish', {'job_id': job_id, 'worker_id': worker_id, 'state': state,
                                      'reason': reason, 'report': copy.deepcopy(report)}))
        job = self._held(job_id, worker_id, 'POST', path)
        now = job['state']
        allowed = {'done': now == 'running',
                   'cancelled': now in ('running', 'stopping'),
                   'failed': now in ('running', 'stopping')
                   or (now == 'failed' and job['core_failed'] and job['report'] is None)}
        if not allowed.get(state):
            raise self._refuse(409, 'POST', path, f'This job cannot end as {state} now.', code='job-state')
        # Measured as core measures it: the JSON with every character
        # written as itself (``plaid.sql.common/json-text``), in UTF-8.
        wire = json.dumps(transform_request(report), ensure_ascii=False, separators=(',', ':'))
        size = len(wire.encode('utf-8'))
        if size > _JOB_REPORT_MAX_BYTES:
            raise self._refuse(400, 'POST', path, f"The report is {size:,} bytes. "
                                                  f"A job's report is at most {_JOB_REPORT_MAX_BYTES:,}.")
        if reason is None:
            reason = {'cancelled': 'cancelled', 'failed': job['reason'] if job['core_failed'] else None}.get(state)
        # A job core failed keeps the time it failed, as core keeps it.
        at = job['finished_at'] if now == 'failed' else self._iso()
        job.update(state=state, reason=reason, finished_at=at, current_document=None, waiting_for=None)
        self._settle_rows(job)
        job['report'] = transform_response(json.loads(wire))
        return self._shape(job)

    def add_decisions(self, job_id, worker_id, decisions):
        path = f'/api/v1/jobs/{segment(job_id)}/decisions'
        self.calls.append(('add_decisions', {'job_id': job_id, 'worker_id': worker_id,
                                             'decisions': copy.deepcopy(list(decisions))}))
        self._working(job_id, worker_id, 'POST', path)
        if len(decisions) > _JOB_DECISIONS_PER_CALL:
            raise self._refuse(400, 'POST', path, f'decisions: at most {_JOB_DECISIONS_PER_CALL:,} in one call.')
        for i, d in enumerate(decisions):
            if len(d['key']) > 128:
                raise self._refuse(400, 'POST', path, f'decisions: the key of {i} is over 128 characters.')
            if len(d['analysis']) > _JOB_ANALYSIS_MAX_CHARS:
                raise self._refuse(400, 'POST', path, f'decisions: the analysis of {i} is over '
                                                      f'{_JOB_ANALYSIS_MAX_CHARS:,} characters.')
        rows = self.decision_rows.setdefault(job_id, {})
        for d in decisions:
            row = rows.setdefault((d['form'], d['key']), {
                'form': d['form'], 'key': d['key'], 'analysis': d['analysis'], 'count': 0,
                'first_document': d.get('document_id'), 'first_sentence': d.get('sentence_id')})
            row['count'] += d['count']

    def lookup_decisions(self, job_id, forms):
        path = f'/api/v1/jobs/{segment(job_id)}/decisions/lookup'
        self.calls.append(('lookup_decisions', {'job_id': job_id, 'forms': list(forms)}))
        self._job(job_id, 'POST', path)
        if not forms:
            raise self._refuse(400, 'POST', path, 'forms: give at least one form.')
        if len(forms) > _JOB_DECISIONS_PER_CALL:
            raise self._refuse(400, 'POST', path, f'forms: at most {_JOB_DECISIONS_PER_CALL} in one call.')
        rows = [r for r in self.decision_rows.get(job_id, {}).values() if r['form'] in set(forms)]
        return [dict(r) for r in sorted(rows, key=lambda r: (r['form'], -r['count'], r['key']))]

    def landed(self, job_id, refs):
        """The keys of the writes the job's starter made under each seed of
        ``refs`` that landed (the client's ``landed_writes``), as core reads
        them: from its audit log for a write it audits, and from its
        idempotency store, for a day, for any (``forget_answers``). The fake
        keeps no project for a write, so it answers the starter's writes in
        any project, as core's store does for that day."""
        path = f'/api/v1/jobs/{segment(job_id)}/landed'
        self.calls.append(('landed', {'job_id': job_id, 'refs': list(refs)}))
        job = self._job(job_id, 'POST', path)
        if not refs:
            raise self._refuse(400, 'POST', path, 'refs: give at least one.')
        if len(refs) > _JOB_DECISIONS_PER_CALL:
            raise self._refuse(400, 'POST', path, f'refs: at most {_JOB_DECISIONS_PER_CALL} in one call.')
        return sorted({w['key'] for w in self._client.landed_writes if w['key'].rsplit('.', 1)[0] in set(refs)
                       and w['user'] == job['started_by']
                       and (w['audited'] or not self._client.answers_forgotten)})

    def decisions(self, job_id):
        self.calls.append(('decisions', {'job_id': job_id}))
        self._job(job_id, 'GET', f'/api/v1/jobs/{segment(job_id)}/decisions')
        rows = self.decision_rows.get(job_id, {}).values()
        return [dict(r) for r in sorted(rows, key=lambda r: (r['form'], r['key']))]

    def model_busy(self, pool):
        path = '/api/v1/jobs/model-busy'
        self.calls.append(('model_busy', {'pool': pool}))
        if not pool:
            raise self._refuse(400, 'GET', path, 'pool: name a model pool.')
        load = self.model_load.get(pool) or {}
        return {'in_flight': load.get('in_flight', 0), 'last_finished_at': load.get('last_finished_at')}


class _BatchUserData:
    """The user's store reached through a batch: a read goes over the wire as
    on the client, and a write is refused, as the real batch refuses it."""

    def __init__(self, batch, store):
        self._batch = batch
        self._store = store

    def _refuse(self, user_id, key):
        path = f'/api/v1/users/{segment(user_id)}/data/{segment(key)}'
        self._batch.check_open(path)
        raise PlaidAPIError(f'This endpoint cannot be used in a batch: {path}')

    def get(self, user_id, key):
        return self._store.get(user_id, key)

    def put(self, user_id, key, value, version=None):
        self._refuse(user_id, key)

    def delete(self, user_id, key):
        self._refuse(user_id, key)

    def list(self, user_id, *, prefix=None, pattern=None, include_values=False,
             page_size=100):
        return self._store.list(user_id, prefix=prefix, pattern=pattern,
                                include_values=include_values, page_size=page_size)

    def list_page(self, user_id, *, prefix=None, pattern=None, include_values=False,
                  limit=None, cursor=None):
        return self._store.list_page(user_id, prefix=prefix, pattern=pattern,
                                     include_values=include_values, limit=limit, cursor=cursor)


# -- the wire, for a test of the client itself --

class Response:
    """An answer as ``requests`` gives it, as much of one as
    ``plaid_client.http`` reads: ``status_code``, ``ok``, ``reason``,
    ``headers`` (as case-blind as requests'), ``text``, ``content``, ``json()``
    and ``iter_content()``. A
    dict or list ``body`` goes as JSON, ``bytes`` as they are, and no body as
    none, whose ``json()`` raises as an empty answer's does."""

    def __init__(self, status=200, body=None, headers=None, *, reason=None, chunks=None):
        self.status_code = status
        self.ok = status < 400
        self.reason = reason if reason is not None else ('OK' if self.ok else 'Error')
        self._body = body
        if chunks is not None:
            self.content = b''.join(chunks)
        elif isinstance(body, bytes):
            self.content = body
        elif body is None:
            self.content = b''
        else:
            self.content = json.dumps(body).encode()
        self._chunks = chunks if chunks is not None else [self.content]
        self.text = self.content.decode('utf-8', errors='replace')
        json_body = body is not None and not isinstance(body, bytes) and chunks is None
        self.headers = CaseInsensitiveDict(
            {**({'content-type': 'application/json'} if json_body else {}), **(headers or {})})

    def json(self):
        if self._body is None or isinstance(self._body, bytes):
            return json.loads(self.text)
        return self._body

    def iter_content(self, chunk_size=None):
        yield from self._chunks


class RecordingSession:
    """A ``requests`` session that sends nothing. Each request is kept in
    ``sent`` as the keywords the client gave ``requests``, with ``method``,
    ``url``, ``params``, ``json``, ``data`` and ``headers`` always there (None
    when not given), and answered by ``answers``:

    - nothing: an empty 200 JSON object;
    - a function of the request (the same dict ``sent`` keeps), which returns
      an answer;
    - a list: each request takes the next, and the last is repeated.

    An answer is a ``Response``, a ``(status, body)`` or ``(status, body,
    headers)`` tuple, or a body alone, answered 200. A function may also
    raise, which is a request that never came back.

    Put it on a client with ``client.session = recording_session(...)``."""

    def __init__(self, answers=None):
        self.sent = []
        self._answers = answers

    def request(self, **kw):
        request = {'method': None, 'url': '', 'params': None, 'json': None, 'data': None,
                   'headers': None, **kw}
        self.sent.append(request)
        answers = self._answers
        if callable(answers):
            answer = answers(request)
        elif isinstance(answers, list):
            answer = answers[min(len(self.sent), len(answers)) - 1]
        else:
            answer = {} if answers is None else answers
        if isinstance(answer, Response):
            return answer
        if isinstance(answer, tuple):
            return Response(*answer)
        return Response(200, answer)

    def post(self, url, **kw):
        return self.request(method='POST', url=url, **kw)

    def close(self):
        pass


def recording_session(answers=None):
    """A ``RecordingSession`` answering ``answers``."""
    return RecordingSession(answers)


class FakeCore:
    """A small core over real HTTP, for what only a socket shows: a stream
    that drops, a cap that changes across a restart. ``GET /api/v1/info``
    answers ``cap`` as the user-data value limit, a ``.../listen`` stream
    stays open until :meth:`restart` ends it, and one user's private data
    (``/data/<key>``) is kept, refused with 413 over ``cap`` and with 409 on
    a stale ``version``, as core refuses it. ``info_reads`` counts the info
    reads and ``refused`` the 413s."""

    def __init__(self, cap):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        from urllib.parse import parse_qs, unquote, urlparse

        self.cap = cap
        self.info_reads = 0
        self.refused = 0
        self.data = {}
        self.restarted = threading.Event()
        core = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.0'

            def log_message(self, *args):
                pass

            def _json(self, status, body):
                out = json.dumps(body).encode()
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(out)))
                self.end_headers()
                self.wfile.write(out)

            def _key(self):
                path = urlparse(self.path)
                return unquote(path.path.rsplit('/data/', 1)[-1]), parse_qs(path.query)

            def do_GET(self):
                if self.path == '/api/v1/info':
                    core.info_reads += 1
                    return self._json(200, {'version': 't', 'limits': {'user-data-value-bytes': core.cap}})
                if self.path.endswith('/listen'):
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/event-stream')
                    self.end_headers()
                    try:
                        self.wfile.write(b'event: connected\ndata: {"client-id": "c"}\n\n')
                        self.wfile.flush()
                        while not core.restarted.wait(0.05):
                            self.wfile.write(b': keepalive\n\n')
                            self.wfile.flush()
                    except OSError:
                        pass
                    return
                key, _ = self._key()
                if key not in core.data:
                    return self._json(404, {'error': 'not found'})
                version, value = core.data[key]
                self._json(200, {'key': key, 'version': version, 'value': value})

            def do_PUT(self):
                key, query = self._key()
                raw = self.rfile.read(int(self.headers.get('Content-Length') or 0))
                if len(raw) > core.cap:
                    core.refused += 1
                    return self._json(413, {'error': f'Value exceeds {core.cap} bytes'})
                version = core.data.get(key, (0, None))[0]
                if 'version' in query and int(query['version'][0]) != version:
                    return self._json(409, {'error': 'version-mismatch', 'version': version})
                core.data[key] = (version + 1, json.loads(raw))
                self._json(200, {'key': key, 'version': version + 1})

            def do_DELETE(self):
                key, _ = self._key()
                core.data.pop(key, None)
                self._json(200, {})

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.daemon_threads = True
        self.url = f'http://127.0.0.1:{self.server.server_address[1]}'
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def restart(self, cap):
        """Every open stream ends, and core comes back with ``cap``."""
        self.cap = cap
        self.restarted.set()
        time.sleep(0.2)
        self.restarted.clear()

    def stored_bytes(self, key):
        """How many bytes the value stored under ``key`` takes as JSON."""
        return len(json.dumps(self.data[key][1], ensure_ascii=False, separators=(',', ':')).encode())

    def close(self):
        self.restarted.set()
        self.server.shutdown()
        self.server.server_close()
