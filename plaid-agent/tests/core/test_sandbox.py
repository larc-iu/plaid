"""The harness: code runs against host functions and nothing else."""

import pytest

from live import require_sandbox
from plaid_agent.core import sandbox

pytestmark = require_sandbox()


@pytest.fixture
def run():
    """The one way code runs: in a worker held for the turn, released after.

    There used to be a second path, a fresh worker per call, which no tool
    took and only these tests did. Testing a path nothing uses proves nothing
    about the one everything uses, so these go through a session too.
    """
    session = sandbox.Session()
    try:
        yield lambda code, api=None, **kw: sandbox.run(code, api or {}, session=session, **kw)
    finally:
        session.close()


def test_code_sees_the_host_functions_and_returns_what_it_prints_and_its_value(run):
    assert run('print("hello"); double(x=4) + 1', {'double': lambda x: x * 2}) == 'hello\n=> 9'


def test_the_filesystem_and_network_are_out_of_reach(run):
    with pytest.raises(sandbox.CodeError, match='PermissionError'):
        run('open("/etc/passwd").read()')


def test_a_missing_module_names_what_the_sandbox_has(run):
    with pytest.raises(sandbox.CodeError) as e:
        run('import numpy')
    assert 'ModuleNotFoundError' in str(e.value) and 'collections' in str(e.value)


def test_an_error_carries_what_was_printed_before_it(run):
    with pytest.raises(sandbox.CodeError) as e:
        run('print("so far")\nraise ValueError("boom")')
    assert 'ValueError: boom' in str(e.value) and 'Printed before it stopped:\nso far' in str(e.value)


def test_a_host_function_that_refuses_is_an_error_the_code_can_catch(run):
    def load(name):
        raise ValueError(f'No document "{name}"')
    out = run('try:\n    load("x")\nexcept ValueError as e:\n    print("caught:", e)\n', {'load': load})
    assert 'caught: No document "x"' in out


def test_output_is_capped(run):
    out = run('for i in range(5000):\n    print("x" * 10)\n')
    assert len(out) < sandbox.OUTPUT_MAX + 200 and '[truncated' in out


def test_nothing_printed_and_no_value_says_so(run):
    assert 'printed nothing' in run('x = 1')


def test_names_persist_between_calls_in_one_turn(run):
    """What one call computed is there for the next, which is the whole
    reason a turn holds one worker."""
    run('tally = {"a": 1}')
    assert run('print(tally["a"] + 1)') == '2'


def test_the_help_names_the_budget_that_actually_applies():
    """One worker per turn means one interpreter budget, and it is the one
    the help promises. The help used to name a per-call limit that belonged
    to a path no tool took."""
    text = sandbox.help_text('')
    assert f'{sandbox.CODE_TURN_SECONDS:.0f} seconds of computation' in text
    assert f'{sandbox.CODE_CALL_SECONDS:.0f} of them' in text
    assert not hasattr(sandbox, 'EXEC_SECONDS')


def test_a_method_passed_as_a_value_is_explained(run):
    """Monty calls a builtin's method but cannot hand one over, and says the
    method is missing (2026-10-12 survey)."""
    with pytest.raises(sandbox.CodeError) as e:
        run('d = {"a": 1, "b": 2}\nmax(d, key=d.get)')
    assert "has no attribute 'get'" in str(e.value) and 'key=lambda k: d[k]' in str(e.value)


def test_a_missing_method_that_is_called_gets_no_such_hint(run):
    with pytest.raises(sandbox.CodeError) as e:
        run('d = {"a": 1}\nd.nothing_here()')
    assert 'lambda' not in str(e.value)


def test_json_dumps_with_default_says_to_convert_first(run):
    with pytest.raises(sandbox.CodeError) as e:
        run('import json\njson.dumps({"a": 1}, default=str)')
    assert 'takes no default=' in str(e.value)


def test_an_unknown_name_says_names_last_one_turn(run):
    with pytest.raises(sandbox.CodeError) as e:
        run('print(tally_from_before)')
    assert 'NameError' in str(e.value) and 'earlier turn is gone' in str(e.value)


@pytest.mark.parametrize('code', [None, '', '  \n'])
def test_a_call_with_no_code_says_it_arrived_empty(run, code):
    with pytest.raises(sandbox.CodeError, match='arrived with no code'):
        run(code)


# The time limits (survey 2026-12-01 item 2): one call is cut at its own cap,
# and a turn whose time for code is spent is refused before anything runs.
# The caps are made tiny here, so nothing waits on the real ones.

LOOP = 'n = 0\nwhile True:\n    n += 1\n'


@pytest.fixture
def tiny(monkeypatch):
    monkeypatch.setattr(sandbox, 'CLOCK_TICK', 0.02)

    def caps(call, turn):
        monkeypatch.setattr(sandbox, 'CODE_CALL_SECONDS', call)
        monkeypatch.setattr(sandbox, 'CODE_TURN_SECONDS', turn)
    return caps


def test_one_call_is_cut_at_its_own_cap_and_says_what_to_do(run, tiny):
    tiny(0.5, 60.0)
    with pytest.raises(sandbox.CodeError) as e:
        run('print("started")\n' + LOOP)
    text = str(e.value)
    assert e.value.kind == 'too-large'
    assert text.startswith('The code was stopped. This one call reached its limit of 0.5 seconds of computation.')
    assert 'fewer sentences or documents' in text and 'Printed before it stopped:\nstarted' in text
    # The next call runs, in a new worker: the cut took the names with it.
    with pytest.raises(sandbox.CodeError, match='NameError'):
        run('n')
    assert run('1 + 1') == '=> 2'


def test_time_in_a_host_function_does_not_count_against_a_call(run, tiny):
    import time
    tiny(0.3, 60.0)
    assert run('wait()\n"done"', {'wait': lambda: time.sleep(0.8)}) == "=> 'done'"


def test_a_spent_turn_refuses_run_code_before_running_it(tiny):
    tiny(0.4, 0.6)
    session = sandbox.Session()
    try:
        with pytest.raises(sandbox.CodeError) as first:
            sandbox.run(LOOP, {}, session=session)
        assert 'This one call reached its limit' in str(first.value)
        with pytest.raises(sandbox.CodeError) as second:
            sandbox.run(LOOP, {}, session=session)
        assert str(second.value).startswith("The code was stopped. This turn's 0.6 seconds of computation for code "
                                            'are used up')
        ran = []
        with pytest.raises(sandbox.CodeError) as third:
            sandbox.run('note()', {'note': lambda: ran.append(1)}, session=session)
        assert third.value.kind == 'too-large' and not ran
        assert str(third.value) == sandbox.turn_spent()
        assert 'Answer now with what you have, or stage what you have' in str(third.value)
    finally:
        session.close()


def test_the_workers_own_limit_also_spends_the_turn(monkeypatch):
    """The worker's duration limit is a backstop that the host's count
    reaches first. Should it ever trip, the turn reads as spent all the same,
    rather than as a bare TimeoutError on every later call."""
    monkeypatch.setattr(sandbox, 'CLOCK_TICK', 1000.0)  # the clock never looks
    monkeypatch.setattr(sandbox, 'CODE_TURN_SECONDS', 0.5)
    session = sandbox.Session()
    try:
        with pytest.raises(sandbox.CodeError, match="This turn's 0.5 seconds of computation for code are used up"):
            sandbox.run(LOOP, {}, session=session)
        with pytest.raises(sandbox.CodeError, match='did not run this code'):
            sandbox.run('1', {}, session=session)
    finally:
        session.close()


# What the sandbox lacks, each said with what to write instead.

@pytest.mark.parametrize('code,hint', [
    ('import csv', 'save_file(name, rows) writes a .csv'),
    ('from random import choice', 'There is no random module'),
    ('"x" in globals()', 'try: tally / except NameError'),
    ('{1} <= {1, 2}', 'a.issubset(b)'),
    ('{"a": 1}.keys() < {"a", "b"}', 'a.issubset(b)'),
    ('import re\nre.subn("a", "b", "aa")', 'len(re.findall(...))'),
    ('import re\nre.compile("a").subn("b", "aa")', 'len(re.findall(...))'),
    ('xs = []\nlist.extend(xs, [1])', 'xs.extend(ys)'),
    ('list(map(str.lower, ["A"]))', 'xs.extend(ys)'),
    ('def g():\n    yield 1\nlist(g())', 'no generators: build a list'),
    ('next(x for x in [1, 2])', 'next(iter(...), None)'),
    ('next(map(str, [1]))', 'next(iter(...), None)'),
    ('next(range(3))', 'next(iter(...), None)'),
    ('next({"a": 1}.keys())', 'next(iter(...), None)'),
    ('g = (x for x in [1])\ng.__next__()', 'next(iter(...), None)'),
    ('fmt = "%5.1f"\nfmt % 2.0', 'write an f-string'),
    ('"%s and %s" % ("a", "b")', 'write an f-string'),
])
def test_a_gap_names_what_to_write_instead(run, code, hint):
    with pytest.raises(sandbox.CodeError) as e:
        run(code)
    assert hint in str(e.value)


def test_globals_gets_no_note_about_names_from_an_earlier_turn(run):
    with pytest.raises(sandbox.CodeError) as e:
        run('globals()')
    assert 'earlier turn is gone' not in str(e.value)


def test_a_missing_method_on_a_type_of_our_own_gets_no_unbound_hint(run):
    with pytest.raises(sandbox.CodeError) as e:
        run('list.nothing_here([])')
    assert 'through its type' not in str(e.value)


@pytest.mark.parametrize('code', ['str.maketrans("a", "b")', 'int.from_bytes(b"\\x01", "big")',
                                  'float.fromhex("0x1p0")', 'x = {}\nx.send(1)'])
def test_a_static_or_class_method_and_a_dicts_send_get_no_hint_to_call_on_the_value(run, code):
    """A static or class method is missing from the value too, so the hint
    to call it there sent the model to code that failed again. A dict has no
    send, which says nothing of generators (REV-PRUNE S4)."""
    with pytest.raises(sandbox.CodeError) as e:
        run(code)
    assert 'through its type' not in str(e.value) and 'next(iter(...)' not in str(e.value)


# The clock killing the worker just after the code ended: the feed has come
# back, and the clock's stop finds the call already cut. Once, for the first
# call only.

def _cut_as_it_ends(monkeypatch):
    import os
    import signal
    pids = []
    watch, stop = sandbox._Clock.watch, sandbox._Clock.stop

    def watched(self, pid):
        pids.append(pid)
        return watch(self, pid)

    def stopped(self):
        with self._lock:
            if not self._done and len(pids) == 1 and pids[0]:
                self.cut = True
                os.kill(pids[0], signal.SIGKILL)
        return stop(self)
    monkeypatch.setattr(sandbox._Clock, 'watch', watched)
    monkeypatch.setattr(sandbox._Clock, 'stop', stopped)


def test_a_call_cut_as_its_code_raises_leaves_a_live_worker_and_says_the_names_went(run, monkeypatch):
    _cut_as_it_ends(monkeypatch)
    with pytest.raises(sandbox.CodeError) as e:
        run('x = 1\nraise ValueError("boom")')
    assert 'ValueError: boom' in str(e.value) and str(e.value).endswith(sandbox.CUT_AS_IT_FAILED)
    assert 'stands' not in str(e.value), 'nothing it gave stands after an error'
    assert run('1 + 1') == '=> 2', 'the next call gets a new worker, not the dead one'


def test_a_call_cut_as_its_code_returns_keeps_its_output_and_says_the_names_went(run, monkeypatch):
    _cut_as_it_ends(monkeypatch)
    out = run('tally = {"a": 1}\nprint("built")')
    assert out == f'{sandbox.CUT_AS_IT_ENDED}\n\nbuilt'
    with pytest.raises(sandbox.CodeError, match='NameError'):
        run('tally')
    assert run('1 + 1') == '=> 2'
