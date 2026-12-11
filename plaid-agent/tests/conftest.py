import hashlib
import importlib.util
import os
import re
import tempfile
import sys
from pathlib import Path

import pytest

# The suite tests the packages of the repo it sits in, never an installed copy
# from another checkout: `bb test` sets PYTHONPATH to this repo's sources, and a
# run that would import plaid_client or plaid_agent from anywhere else stops
# here, before a test passes against the wrong code.
REPO = Path(__file__).resolve().parents[2]
for _name in ('plaid_client', 'plaid_agent'):
    _spec = importlib.util.find_spec(_name)
    if _spec is not None and not Path(_spec.origin).resolve().is_relative_to(REPO):
        raise pytest.UsageError(
            f'{_name} is imported from {_spec.origin}, outside {REPO}. Run this suite with '
            f'PYTHONPATH={REPO}/plaid-client-py/src:{REPO}/plaid-agent/src, as `bb test` does.'
        )


@pytest.fixture(autouse=True)
def plain_isolates(request, monkeypatch):
    """Plan lines without their bidi isolates (``core.bidi``), so a test
    reads ``Gloss "a" → "b"`` as written. A test marked ``isolates`` keeps
    them, and the ones in ``test_bidi_isolates.py`` check where they go."""
    if request.node.get_closest_marker('isolates') is None:
        from plaid_agent.core import bidi
        monkeypatch.setattr(bidi, 'FSI', '')
        monkeypatch.setattr(bidi, 'LRI', '')
        monkeypatch.setattr(bidi, 'PDI', '')
    yield


@pytest.fixture(autouse=True)
def no_reply_check(request, monkeypatch):
    """The reply check (``core.agent.check_the_reply``) off, so a test about
    something else sees the turn's own model calls, steps, rounds and usage
    and nothing more, and no test can reach a real model through it. A model
    config is made with the check off unless the test says otherwise, as
    --no-reply-check makes it, so no check is made and nothing is printed
    for one: a failing call printed a traceback on every turn of the suite.
    A config that turns it on all the same gets a call that fails. A test
    marked ``reply_check`` keeps the real call, with ``litellm`` faked by the
    test (``test_reply_check.py``)."""
    if request.node.get_closest_marker('reply_check') is None:
        from plaid_agent.core import agent
        made = agent.ModelConfig.__init__

        def off_by_default(self, *args, **kwargs):
            kwargs.setdefault('reply_check', False)
            made(self, *args, **kwargs)

        def off(cfg, kwargs, cancelled):
            raise AssertionError('the reply check is off in this test')

        monkeypatch.setattr(agent.ModelConfig, '__init__', off_by_default)
        monkeypatch.setattr(agent, '_reply_check_call', off)
    yield


@pytest.fixture
def fresh_document_cache():
    """An empty parsed-document cache, before and after.

    The cache is keyed by id, server, version and last write. The fake
    client opts out of it entirely (``no_doc_cache``, because fixtures reuse
    document ids with different content), so only a test that opts back IN
    needs this. It used to be autouse and ran for every test in the suite,
    which put one app's internals in the conftest every app shares.
    """
    from plaid_agent.igt import workspace
    workspace._DOC_CACHE.clear()
    yield workspace._DOC_CACHE
    workspace._DOC_CACHE.clear()


@pytest.fixture(autouse=True)
def release_code_workers(monkeypatch):
    """Every sandbox worker a test checked out goes back when the test ends.

    The service gives the turn's worker back when the turn ends
    (``Workspace.close``). A test's workspace is just dropped, and one that
    loaded a document is held by a reference cycle until the collector runs,
    with its worker. The pool holds as many workers as the machine has CPUs,
    so on a 4-CPU CI runner the fifth such test waited for a worker forever,
    and the release run of v0.2.0-alpha.27 hung for 3.5 hours in
    test_code_load_argument.py."""
    from plaid_agent.core import sandbox
    held = []
    get = sandbox.Session.get

    def tracked(self):
        held.append(self)
        return get(self)

    monkeypatch.setattr(sandbox.Session, 'get', tracked)
    yield
    for session in held:
        session.close()


# A module whose tests claim a job: core leases one job at a time across the
# whole server, and such a test claims "the next job" and expects its own.
CLAIMS_JOBS = re.compile(r'jobs\.claim\(|\.once\(|plaid_agent\.jobworker|from test_job_live\w* import')
_claims: dict = {}


@pytest.fixture(autouse=True)
def one_job_claimer_per_core(request):
    """Runs that share one core (``PLAID_TEST_URL``) take turns at the tests
    that claim a job, under a file lock named for the core's URL, so one run's
    test never claims another run's job. A private core is the run's own and
    needs no lock."""
    url = os.environ.get('PLAID_TEST_URL')
    path = getattr(request.node, 'path', None)
    if url and path not in _claims:
        try:
            _claims[path] = bool(CLAIMS_JOBS.search(path.read_text()))
        except (OSError, AttributeError):
            _claims[path] = False
    if not url or not _claims[path]:
        yield
        return
    import fcntl
    lock = Path(tempfile.gettempdir()) / f'plaid-agent-jobs-{hashlib.sha256(url.encode()).hexdigest()[:16]}.lock'
    with open(lock, 'a') as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


@pytest.fixture(params=['single', 'items'])
def both_forms(request, monkeypatch):
    """A job test run twice: as scripted, and with every set_field and
    link_entry call its model makes in the items form a job's piece takes
    (``job_fixtures.as_items``, BRIEF SP item 2), so every guard the single
    call meets is tried per item. A module opts in with
    ``pytestmark = pytest.mark.usefixtures('both_forms')``. A test whose
    assertions read the single call's own answer is marked ``single_form``
    and runs once (``pytest_collection_modifyitems``)."""
    if request.param == 'items':
        from job_fixtures import as_items
        as_items(monkeypatch)
    yield request.param


def pytest_configure(config):
    config.addinivalue_line('markers', 'isolates: keep the bidi isolates in plan lines (see plain_isolates)')
    config.addinivalue_line('markers', 'single_form: a both_forms test run in the single form only')
    config.addinivalue_line('markers', 'reply_check: keep the reply check\'s own call (see no_reply_check)')
    # A pool of two workers on every machine, as small as a CI runner's or
    # smaller, and a checkout that waits a minute at most, so a test that
    # keeps a worker fails where it is, here as on CI, rather than hanging
    # the run (release_code_workers).
    from plaid_agent.core import sandbox
    sandbox.POOL_OPTIONS.update(max_processes=2, checkout_timeout=60.0)


# An import of a module through which a test may read the session's core:
# the igt fixtures (their fake client sends its queries there), the live
# helpers, and the sweeps that build igt workspaces.
READS_CORE = re.compile(r'^\s*(?:from|import)\s+(?:fixtures|fixtures_ext|multi_fixtures|live|test_read_tools_smoke)\b',
                        re.M)


def pytest_collection_modifyitems(session, config, items):
    """The tests of modules that may read through the core run last, in their
    own order, so it boots while the others run: it takes about twenty
    seconds from source, and the first of them asked for it four seconds in."""
    seen = {}

    def reads_core(item):
        path = getattr(item, 'path', None)
        if path not in seen:
            try:
                seen[path] = bool(READS_CORE.search(path.read_text()))
            except (OSError, AttributeError):
                seen[path] = False
        return seen[path]
    items.sort(key=reads_core)
    # A test that reads a single call's own answer runs in that form only.
    once = [i for i in items if i.get_closest_marker('single_form') is not None
            and getattr(getattr(i, 'callspec', None), 'params', {}).get('both_forms') == 'items']
    if once:
        config.hook.pytest_deselected(items=once)
        items[:] = [i for i in items if i not in once]


def pytest_collection_finish(session):
    """Start booting the session's Plaid core (``live.py``) while the first
    tests run, when a collected module reads through it: the igt fixtures send
    their queries there. A run that collected none of them never boots one."""
    if session.items and ('live' in sys.modules or 'fixtures' in sys.modules):
        import live
        live.start_early()


@pytest.fixture(scope='session', autouse=True)
def _stop_the_core():
    """Stop the core the session booted, once every test is done."""
    yield
    if 'live' in sys.modules:
        sys.modules['live'].stop()


@pytest.fixture(autouse=True)
def replanned(monkeypatch):
    """Whether each approval settled out of date asked the model for a new
    plan (``Approving._replan``), in order, for a test to assert per cause.
    The new plan's turn runs with ``run_turn`` faked to a plain reply, unless
    the test fakes it itself, so no test needs a model for it."""
    from types import SimpleNamespace

    from plaid_agent.core import turn as turn_mod
    from plaid_agent.core.agent import TurnResult
    from plaid_agent.core.approval import Approving
    real_turn, real_replan, real_settle = turn_mod.run_turn, Approving._replan, Approving._settle
    seen = []

    def fake_run_turn(cfg, kit, ws, system, transcript, on_progress, cancelled, on_text=None):
        reply = 'Here is the new plan.'
        return TurnResult(reply, [{'role': 'assistant', 'content': reply}], [])

    def settle(self, ap, outcome):
        if outcome.status != 'stale':
            return real_settle(self, ap, outcome)
        seen.append(False)
        done = real_settle(self, ap, outcome)
        # Asked for a new plan, the request answers as that turn does, and
        # the reason is on the card. The test Helper files it as it files a
        # stale answer (with its refusals and in ``stale``), so a test of
        # what makes a plan out of date reads it the same either way.
        if seen[-1] and hasattr(ap.helper, 'stale'):
            ap.helper.stale.append({'kind': 'stale', 'message': outcome.message, 'replanned': True})
            ap.helper.errors.append(outcome.message)
        return done

    def replan(self, ap, outcome):
        faked = turn_mod.run_turn is real_turn
        kitless = getattr(self, 'kit', None) is None
        if faked:
            turn_mod.run_turn = fake_run_turn
        if kitless:
            # A service a test built without its tools: the turn offers none.
            self.kit = SimpleNamespace(tools_for=lambda ws: [], call_tool=None, tracer=None)
        try:
            asked = real_replan(self, ap, outcome)
        finally:
            if faked:
                turn_mod.run_turn = real_turn
            if kitless:
                self.kit = None
        if asked and seen:
            seen[-1] = True
        return asked
    monkeypatch.setattr(Approving, '_settle', settle)
    monkeypatch.setattr(Approving, '_replan', replan)
    yield seen
