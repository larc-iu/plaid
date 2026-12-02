"""What a round says of its model call (round 2026-12-02, SLOW-TURNS change 1).

A round's ``at`` is when its call returned. Nothing said when the call was
sent, so the time of a slow turn could not be split into the model's and the
tools', and about 700 s of 7,373 could not be placed. Each round a model call
produces now carries ``began`` (when the call was sent, written as ``at``
is), ``usage`` (the provider's own counts for that call, with ``reasoning``
when it names them, absent when it reported none) and ``waited`` (the
seconds before the try that answered: busy waits, timed-out tries, a request
refused as too long, a call asked once more after tools ran; absent when the
first try answered).

No test sleeps: a fake clock stands in for the loop's (``agent.time``) and
for the time written on the round (``now_iso``).
"""

from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from plaid_agent.core import agent
from plaid_agent.core import rounds as rounds_mod
from plaid_agent.core.agent import ModelConfig, Toolkit, TurnCancelled, run_turn
from plaid_agent.core.conversation import now_iso
from plaid_agent.core.rounds import fit, new_round
from plaid_agent.core.trace import PLAN, READ, Tracer
from plaid_client.workflows import llm

litellm = agent.litellm
KW = dict(model='x', llm_provider='openai')


class Clock:
    """The loop's clock: ``sleep`` moves it on and returns at once."""

    def __init__(self):
        self.now = 1000.0
        self.slept = []

    def monotonic(self):
        return self.now

    def time(self):
        return self.now

    def sleep(self, s):
        self.slept.append(s)
        self.now += s

    def iso(self, at=None):
        return now_iso(datetime.fromtimestamp(self.now if at is None else at, timezone.utc))


@pytest.fixture
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(agent, 'time', c)
    monkeypatch.setattr(llm.random, 'uniform', lambda a, b: 0.0)
    monkeypatch.setattr(agent, 'now_iso', lambda: c.iso())
    monkeypatch.setattr(rounds_mod, 'now_iso', lambda: c.iso())
    return c


class Keeper:
    def __init__(self):
        self.thinking, self.text, self.kept = '', '', []

    def follow(self, trace):
        pass

    def think(self, t):
        self.thinking = t

    def store(self, rnd):
        self.kept.append(dict(rnd))
        return True


class Ws:
    def __init__(self):
        self.ops = []
        self.rounds = Keeper()


def _usage(sent, received, reasoning=None):
    details = SimpleNamespace(reasoning_tokens=reasoning) if reasoning is not None else None
    return SimpleNamespace(prompt_tokens=sent, completion_tokens=received, completion_tokens_details=details)


def _resp(content=None, calls=(), thinking=None, usage=None, finish='stop'):
    tc = [SimpleNamespace(id=f'c{i}', type='function', function=SimpleNamespace(name=name, arguments='{}'))
          for i, name in enumerate(calls)]
    msg = SimpleNamespace(content=content, tool_calls=tc or None, reasoning_content=thinking)
    return SimpleNamespace(choices=[SimpleNamespace(message=msg, finish_reason=finish)], usage=usage)


def _script(monkeypatch, clock, *steps):
    """``litellm.completion`` as a list of ``(seconds the call takes, reply or
    exception)``."""
    it = iter(steps)

    def completion(**kwargs):
        took, out = next(it)
        clock.now += took
        if isinstance(out, BaseException):
            raise out
        return out
    monkeypatch.setattr(litellm, 'completion', completion)


def _kit(clock, took=3):
    def call_tool(ws, name, args):
        clock.now += took
        if name.startswith('plan'):
            ws.ops.append({'kind': 'x'})
        return 'found 3'
    tracer = Tracer(kind=lambda n: PLAN if n.startswith('plan') else READ, describe=lambda n, a: 'Looked',
                    progress=lambda n, a: 'Looking…')
    return Toolkit(tools_for=lambda ws: [], call_tool=call_tool, tracer=tracer)


def _turn(clock, ws, pace=None, shrink=None, **cfg):
    cfg = {'model': 'fake/m', 'stream': False, 'reply_check': False, **cfg}
    return run_turn(ModelConfig(**cfg), _kit(clock), ws, 'system', [{'role': 'user', 'content': 'hi'}],
                    pace=pace, shrink=shrink)


# --- the normal path ------------------------------------------------------------

def test_each_round_says_when_its_call_was_sent_and_what_the_provider_counted(monkeypatch, clock):
    _script(monkeypatch, clock,
            (4, _resp(calls=['read_a'], usage=_usage(100, 20, reasoning=12))),
            (6, _resp('Done.', thinking='so it is done', usage=_usage(150, 5))))
    ws = Ws()
    turn = _turn(clock, ws)
    assert turn.text == 'Done.'
    first, reply = ws.rounds.kept
    assert (first['began'], first['at']) == (clock.iso(1000), clock.iso(1004))
    assert first['usage'] == {'sent': 100, 'received': 20, 'reasoning': 12}
    # The tool took 3 s: the gap from one round's ``at`` to the next's ``began``.
    assert (reply['began'], reply['at']) == (clock.iso(1007), clock.iso(1013))
    assert reply['usage'] == {'sent': 150, 'received': 5}, 'no reasoning count is made up'
    assert 'waited' not in first and 'waited' not in reply, 'the first try answered'
    # The turn's usage keeps its shape: the gauge reads it.
    assert turn.usage['sent'] == 150 and 'reasoning' not in turn.usage


def test_a_call_the_provider_counted_nothing_for_has_no_usage(monkeypatch, clock):
    _script(monkeypatch, clock, (2, _resp('Hi.', thinking='a greeting')))
    ws = Ws()
    _turn(clock, ws)
    (rnd,) = ws.rounds.kept
    assert rnd['began'] == clock.iso(1000) and 'usage' not in rnd and 'waited' not in rnd


def test_the_reply_round_returned_when_its_call_did_not_after_the_check(monkeypatch, clock):
    _script(monkeypatch, clock, (4, _resp('Done.', thinking='checked', usage=_usage(80, 4))))

    def check(cfg, kwargs, cancelled):
        clock.now += 5
        raise RuntimeError('the check failed')
    monkeypatch.setattr(agent, '_reply_check_call', check)
    monkeypatch.setattr(agent, 'plan_line', lambda ws: 'Nothing is planned.')
    ws = Ws()
    turn = _turn(clock, ws, reply_check=True)
    assert turn.text == 'Done.' and clock.now == 1009, 'the check ran'
    (rnd,) = ws.rounds.kept
    assert (rnd['began'], rnd['at']) == (clock.iso(1000), clock.iso(1004))


# --- waits and tries before the one that answered -------------------------------

def _busy():
    e = litellm.RateLimitError('Rate limit exceeded. Limit type: max_parallel_requests.', **KW)
    e.litellm_response_headers = {}
    return e


def test_a_wait_for_a_busy_model_is_the_rounds_waited(monkeypatch, clock):
    _script(monkeypatch, clock, (0, _busy()), (2, _resp('Done.', thinking='t')))
    ws = Ws()
    _turn(clock, ws)
    (rnd,) = ws.rounds.kept
    assert sum(clock.slept) == 5
    assert rnd['waited'] == 5.0
    assert (rnd['began'], rnd['at']) == (clock.iso(1000), clock.iso(1007))


def test_a_try_that_timed_out_is_the_rounds_waited(monkeypatch, clock):
    _script(monkeypatch, clock, (30, litellm.Timeout('Request timed out.', **KW)), (2, _resp('Done.', thinking='t')))
    ws = Ws()
    _turn(clock, ws)
    (rnd,) = ws.rounds.kept
    assert rnd['waited'] == 30.0 and rnd['at'] == clock.iso(1032)


def test_a_request_refused_as_too_long_is_the_rounds_waited(monkeypatch, clock):
    monkeypatch.setattr(agent, '_learned', {})
    refusal = litellm.ContextWindowExceededError(
        'request (65646 tokens) exceeds the available context size (65536 tokens)', **KW)
    _script(monkeypatch, clock, (1.5, refusal), (2, _resp('Fits now.', thinking='t')))
    ws = Ws()
    turn = _turn(clock, ws, shrink=lambda history, new: list(history))
    assert turn.text == 'Fits now.'
    (rnd,) = ws.rounds.kept
    assert rnd['waited'] == 1.5


def test_a_call_asked_once_more_after_tools_ran_counts_every_try_before(monkeypatch, clock):
    timeout = litellm.Timeout('Request timed out.', **KW)
    tries = agent.TIMEOUT_RETRIES + 1  # the ladder's, all timed out, before the one more of `ask`
    _script(monkeypatch, clock, (1, _resp(calls=['read_a'])), *[(30, timeout)] * tries,
            (2, _resp('Done.', thinking='t', usage=_usage(90, 9))))
    ws = Ws()
    turn = _turn(clock, ws)
    assert turn.text == 'Done.'
    first, reply = ws.rounds.kept
    assert 'waited' not in first
    assert reply['waited'] == 30.0 * tries
    assert reply['began'] == clock.iso(1004) and reply['usage'] == {'sent': 90, 'received': 9}


# --- rounds of calls that did not answer ----------------------------------------

class Pace:
    """A job's pace that asks a cut call again once."""

    def __init__(self):
        self.cuts = []

    def note(self, rounds, kwargs):
        return None

    def sending(self, kwargs):
        return None

    def cut(self, cut_at):
        self.cuts.append(cut_at)
        return 'Your answer reached the limit. Stage less.' if len(self.cuts) == 1 else None


def test_a_cut_call_asked_again_keeps_its_count_and_start(monkeypatch, clock):
    _script(monkeypatch, clock,
            (8, _resp('half of it', usage=_usage(200, 100, reasoning=60), finish='length')),
            (2, _resp('Staged.', usage=_usage(230, 3))))
    ws = Ws()
    pace = Pace()
    turn = _turn(clock, ws, pace=pace, max_tokens=100)
    assert pace.cuts == [100] and turn.text == 'Staged.'
    cut, after = ws.rounds.kept
    assert cut['cut_at_tokens'] == 100
    assert (cut['began'], cut['at']) == (clock.iso(1000), clock.iso(1008))
    assert cut['usage'] == {'sent': 200, 'received': 100, 'reasoning': 60}
    assert after['began'] == clock.iso(1008) and after['usage'] == {'sent': 230, 'received': 3}


def _failing_after(monkeypatch, clock, *script):
    """``_complete`` scripted: each entry ``(seconds, reply or exception,
    reasoning streamed before it)``."""
    it = iter(script)

    def complete(cfg, kwargs, on_text, cancelled=None, on_thinking=None, on_busy=None, **kw):
        took, out, thought = next(it)
        if thought:
            on_thinking(thought)
        clock.now += took
        if isinstance(out, BaseException):
            raise out
        return out
    monkeypatch.setattr(agent, '_complete', complete)


def test_a_failed_call_after_a_plan_keeps_its_start_in_its_round(monkeypatch, clock):
    _failing_after(monkeypatch, clock, (1, _resp(calls=['plan_a']), None),
                   (7, litellm.AuthenticationError('bad key', **KW), 'about to answer'))
    ws = Ws()
    turn = _turn(clock, ws)
    assert turn.failure is not None
    _plan, kept = ws.rounds.kept
    assert kept['thinking'] == 'about to answer'
    assert (kept['began'], kept['at']) == (clock.iso(1004), clock.iso(1011))
    assert 'usage' not in kept and 'waited' not in kept


def test_a_failed_turn_keeps_the_start_of_the_call_under_way(monkeypatch, clock):
    _failing_after(monkeypatch, clock, (1, _resp(calls=['read_a']), None),
                   (7, litellm.AuthenticationError('bad key', **KW), 'about to answer'))
    ws = Ws()
    with pytest.raises(litellm.AuthenticationError):
        _turn(clock, ws)
    _read, kept = ws.rounds.kept
    assert (kept['began'], kept['at']) == (clock.iso(1004), clock.iso(1011))


def test_a_stopped_call_keeps_its_start(monkeypatch, clock):
    _failing_after(monkeypatch, clock, (12, TurnCancelled(), 'halfway'))
    ws = Ws()
    with pytest.raises(TurnCancelled):
        _turn(clock, ws)
    (kept,) = ws.rounds.kept
    assert (kept['began'], kept['at']) == (clock.iso(1000), clock.iso(1012))


# --- the calls that ask for the reply -------------------------------------------

def test_an_empty_answer_and_the_call_for_the_reply_are_one_round_of_both(monkeypatch, clock):
    _script(monkeypatch, clock,
            (1, _resp(calls=['read_a'])),
            (4, _resp('', thinking='nothing to say', usage=_usage(100, 30, reasoning=30))),
            (2, _resp('Here it is.', usage=_usage(110, 6, reasoning=0))))
    ws = Ws()
    turn = _turn(clock, ws)
    assert turn.text == 'Here it is.'
    _read, reply = ws.rounds.kept
    assert reply['id'] == turn.reply_round
    assert (reply['began'], reply['at']) == (clock.iso(1004), clock.iso(1010))
    assert reply['usage'] == {'sent': 210, 'received': 36, 'reasoning': 30}


def test_the_call_for_the_reply_at_the_step_limit_has_a_round_of_its_own(monkeypatch, clock):
    _script(monkeypatch, clock,
            (1, _resp(calls=['read_a'], usage=_usage(50, 5))),
            (2, _resp('Found three.', thinking='summing up', usage=_usage(70, 4))))
    ws = Ws()
    _turn(clock, ws, max_steps=1)
    first, reply = ws.rounds.kept
    assert (first['began'], first['at']) == (clock.iso(1000), clock.iso(1001))
    assert (reply['began'], reply['at']) == (clock.iso(1004), clock.iso(1006))
    assert reply['usage'] == {'sent': 70, 'received': 4}


# --- the record ------------------------------------------------------------------

def test_a_round_keeps_only_what_is_known_and_a_fitted_round_keeps_it(clock):
    bare = new_round(1, 'm', call={'began': None, 'usage': None})
    assert not {'began', 'usage', 'waited'} & set(bare)
    full = new_round(2, 'm', call={'began': clock.iso(), 'waited': 5.0, 'usage': {'sent': 1, 'received': 2}})
    assert full['began'] == clock.iso() and full['waited'] == 5.0
    # A fitted round keeps them: they are a few bytes and are never cut.
    big = {**full, 'thinking': 'x' * 5000}
    assert {k: fit(big, 2000)[k] for k in ('began', 'waited', 'usage')} == \
        {k: full[k] for k in ('began', 'waited', 'usage')}
