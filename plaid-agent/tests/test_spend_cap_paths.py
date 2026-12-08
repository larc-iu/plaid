"""Every billed model call reaches the spend cap's ledger (REV-CLAUDECAP).

The review found calls the provider bills that the ledger never saw: a call
cut at its output limit, the repeat guard, a stream that failed partway, a
try that timed out and was asked again, the first failure before the loop
asks once more, a stopped call, and the startup ping's tries. Each try is
now charged where it ends (`agent.charge_try`): by the counts its provider
reported, else by the tokenizer, the whole prompt and what was written. A
refusal the provider answered with a 4xx status is not charged. These tests
turn the reviewer's probes around and add the rest, with fakes only.

Also here: a total that cannot be written (refused at startup, held in
memory later with new turns refused), and a total or cost that is not a
finite amount (REV N1), and the cache counts of two joined calls (REV N3).
"""

import json
import math
import os
import threading
import time
from types import SimpleNamespace

import litellm
import pytest

from plaid_agent.core import agent, service_cli
from plaid_agent.core.agent import (ModelConfig, TurnCancelled, TurnFailed, _joined_calls, _sent_tokens, run_turn,
                                    token_counter)
from plaid_agent.core.spend_cap import SPEND_UNRECORDED_LINE, SpendLedger
from test_spend_cap import MODEL, Script, Ws, _args, _call, _kit, _resp, _turn, _usage, priced  # noqa: F401

PROMPT = [{'role': 'user', 'content': 'hi'}]


def _prompt_cost(kwargs_messages=None):
    """What the tokenizer estimate charges for the turn's first prompt alone:
    its system note and question, at a dollar a thousand tokens."""
    kwargs = {'messages': [{'role': 'system', 'content': 'system'}] + (kwargs_messages or PROMPT)}
    return (_sent_tokens(MODEL, kwargs) or 0) * 1e-3


def _failed(tokens):
    """The dollars a failed try's prompt of ``tokens`` is charged: at the
    cache write rate, a dollar a thousand tokens before it."""
    return math.ceil(tokens * agent.FAILED_PROMPT_FACTOR) * 1e-3


def _cut(usage):
    msg = SimpleNamespace(content='long text', tool_calls=None)
    return SimpleNamespace(choices=[SimpleNamespace(message=msg, finish_reason='length')], usage=usage)


def _chunk(text):
    delta = SimpleNamespace(content=text, reasoning_content=None, tool_calls=None)
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta, finish_reason=None)], usage=None, model='x')


@pytest.fixture
def no_waits(monkeypatch):
    """The retry waits pass at once: the loop's clock moves on as it sleeps
    (as test_turn_failures' ``_no_waiting``)."""
    from plaid_client.workflows import llm
    clock = {'now': 1000.0}
    monkeypatch.setattr(agent, 'time', SimpleNamespace(monotonic=lambda: clock['now'],
                                                       sleep=lambda s: clock.update(now=clock['now'] + s)))
    monkeypatch.setattr(llm.random, 'uniform', lambda a, b: 0.0)


def _ledger(tmp_path, cap=1000.0):
    return SpendLedger(tmp_path / 's.json', cap, MODEL)


# --- calls that end in a failure of the turn ---------------------------------------

def test_a_call_cut_at_its_output_limit_is_charged_with_nothing_staged(monkeypatch, tmp_path):
    ledger = _ledger(tmp_path)
    with pytest.raises(TurnFailed):
        _turn(monkeypatch, Script(_cut(_usage(1000, 4000))), ledger)
    assert ledger.total == pytest.approx(1.0 + 40.0)


def test_a_cut_call_after_tools_ran_is_charged_beside_the_first(monkeypatch, tmp_path):
    ledger = _ledger(tmp_path)
    script = Script(_resp(calls=[_call(1, 'read')], usage=_usage(1000, 100)), _cut(_usage(1000, 4000)))
    with pytest.raises(TurnFailed):
        _turn(monkeypatch, script, ledger)
    assert ledger.total == pytest.approx(2.0 + 41.0)


def test_a_call_the_repeat_guard_ended_is_charged_for_its_prompt_and_what_it_wrote(monkeypatch, tmp_path):
    ledger = _ledger(tmp_path)
    unit = 'Make the calls first. Then reply. '
    monkeypatch.setattr(agent.litellm, 'completion', lambda **kw: iter([_chunk(unit)] * 60))
    with pytest.raises(TurnFailed, match=agent.REPEATING_LINE):
        run_turn(ModelConfig(model=MODEL, ledger=ledger), _kit(), Ws(), 'system', PROMPT)
    wrote = token_counter(MODEL)(unit * 20) * 1e-2
    assert ledger.total >= _failed(_prompt_cost() * 1000) + wrote


def test_a_stream_that_fails_partway_is_charged_for_its_prompt_and_what_it_wrote(monkeypatch, tmp_path, no_waits):
    ledger = _ledger(tmp_path)
    tries = []

    def completion(**kw):
        tries.append(1)

        def gen():
            for _ in range(50):
                yield _chunk('word ' * 20)
            raise litellm.InternalServerError('overloaded', model=MODEL, llm_provider='anthropic')
        return gen()

    monkeypatch.setattr(agent.litellm, 'completion', completion)
    with pytest.raises(Exception):
        run_turn(ModelConfig(model=MODEL, ledger=ledger), _kit(), Ws(), 'system', PROMPT)
    each = _failed(_prompt_cost() * 1000) + token_counter(MODEL)('word ' * 1000) * 1e-2
    assert ledger.total == pytest.approx(each * len(tries), rel=0.01), 'every try that streamed is charged'


def test_a_timed_out_try_asked_again_is_charged_beside_the_answer(monkeypatch, tmp_path, no_waits):
    ledger = _ledger(tmp_path)
    n = {'i': 0}
    sent = []

    def completion(**kw):
        n['i'] += 1
        if n['i'] == 1:
            sent.append(_sent_tokens(MODEL, kw) or 0)
            raise litellm.Timeout('slow', model=MODEL, llm_provider='anthropic')
        return _resp('ok', usage=_usage(1000, 100))

    monkeypatch.setattr(agent.litellm, 'completion', completion)
    run_turn(ModelConfig(model=MODEL, stream=False, ledger=ledger, timeout=5), _kit(), Ws(), 'system', PROMPT)
    assert n['i'] == 2 and sent[0] > 0
    assert ledger.total == pytest.approx(2.0 + _failed(sent[0])), 'the whole prompt of the timed-out try'


def test_the_failures_before_the_loop_asks_once_more_are_charged(monkeypatch, tmp_path, no_waits):
    """After tools ran, a call that keeps timing out is asked once more by
    the loop (`ask`). Each timed-out try is charged as the whole prompt."""
    ledger = _ledger(tmp_path)
    n = {'i': 0}
    sent = []

    def completion(**kw):
        n['i'] += 1
        if n['i'] == 1:
            return _resp(calls=[_call(1, 'read')], usage=_usage(1000, 100))
        if n['i'] < 4:
            sent.append(_sent_tokens(MODEL, kw) or 0)
            raise litellm.Timeout('slow', model=MODEL, llm_provider='anthropic')
        return _resp('ok', usage=_usage(1000, 100))

    monkeypatch.setattr(agent.litellm, 'completion', completion)
    turn = run_turn(ModelConfig(model=MODEL, stream=False, ledger=ledger, timeout=5), _kit(), Ws(), 'system',
                    PROMPT)
    assert turn.text == 'ok' and n['i'] == 4 and len(sent) == 2
    assert ledger.total == pytest.approx(2.0 + 2.0 + sum(_failed(t) for t in sent))


@pytest.mark.parametrize('refusal', [
    lambda: litellm.BadRequestError('bad', model=MODEL, llm_provider='anthropic'),
    lambda: litellm.AuthenticationError('key', model=MODEL, llm_provider='anthropic'),
])
def test_a_request_the_provider_refused_is_not_charged(monkeypatch, tmp_path, refusal):
    ledger = _ledger(tmp_path)
    monkeypatch.setattr(agent.litellm, 'completion', lambda **kw: (_ for _ in ()).throw(refusal()))
    with pytest.raises(Exception):
        run_turn(ModelConfig(model=MODEL, stream=False, ledger=ledger), _kit(), Ws(), 'system', PROMPT)
    assert ledger.total == 0


@pytest.mark.parametrize('refusal', [
    lambda: litellm.RateLimitError('slow down', model=MODEL, llm_provider='anthropic'),
    lambda: litellm.BadRequestError('bad', model=MODEL, llm_provider='anthropic'),
])
def test_a_refusal_after_the_stream_began_is_charged(monkeypatch, tmp_path, refusal):
    """A stream that produced anything was billed, whatever status ends it."""
    ledger = _ledger(tmp_path)

    def completion(**kw):
        def gen():
            for _ in range(50):
                yield _chunk('word ' * 20)
            raise refusal()
        return gen()

    monkeypatch.setattr(agent.litellm, 'completion', completion)
    kwargs = {'model': MODEL, 'messages': [{'role': 'user', 'content': 'hi'}]}
    with pytest.raises(Exception):
        agent._watched(ModelConfig(model=MODEL, ledger=ledger), kwargs, lambda t: None, lambda: False)
    assert ledger.total == pytest.approx(_failed(_sent_tokens(MODEL, kwargs))
                                         + token_counter(MODEL)('word ' * 1000) * 1e-2)


def test_a_tokenizer_that_fails_gives_way_to_a_count_of_characters(monkeypatch, tmp_path, no_waits):
    """Never zero: half the characters of the prompt's JSON, and of what was
    written, which counts high."""
    ledger = _ledger(tmp_path)
    n = {'i': 0}
    sent = []

    def completion(**kw):
        n['i'] += 1
        if n['i'] == 1:
            sent.append(len(json.dumps([kw.get('messages'), kw.get('tools')], default=str)) // 2)
            raise litellm.Timeout('slow', model=MODEL, llm_provider='anthropic')
        return _resp('ok', usage=_usage(1000, 100))

    def broken(**kw):
        raise RuntimeError('tokenizer unavailable')

    monkeypatch.setattr(agent.litellm, 'completion', completion)
    monkeypatch.setattr(agent.litellm, 'token_counter', broken)
    run_turn(ModelConfig(model=MODEL, stream=False, ledger=ledger, timeout=5), _kit(), Ws(), 'system ' * 5000,
             PROMPT)
    assert sent[0] > 10000
    assert ledger.total == pytest.approx(2.0 + _failed(sent[0]))


def test_an_unreported_answer_with_a_failing_tokenizer_is_still_charged(monkeypatch, tmp_path):
    ledger = _ledger(tmp_path)
    monkeypatch.setattr(agent.litellm, 'token_counter', lambda **kw: (_ for _ in ()).throw(RuntimeError('x')))
    _turn(monkeypatch, Script(_resp('A reply of some words.')), ledger)
    assert ledger.total > 0


def test_a_failing_charge_never_leaves_the_caller_waiting(monkeypatch, tmp_path):
    def charge(*a, **k):
        raise SystemExit('the charge failed')

    monkeypatch.setattr(agent, 'charge_try', charge)
    monkeypatch.setattr(agent.litellm, 'completion', lambda **kw: _resp('ok'))
    done = []
    t = threading.Thread(target=lambda: done.append(agent._watched(ModelConfig(model=MODEL, stream=False),
                                                                    {'messages': []}, lambda t: None,
                                                                    lambda: False)), daemon=True)
    t.start()
    t.join(5)
    assert done and done[0].choices[0].message.content == 'ok'


def test_a_busy_refusal_is_not_charged():
    e = litellm.RateLimitError('busy', model=MODEL, llm_provider='anthropic')
    assert not agent._billed(e)
    assert agent._billed(litellm.Timeout('slow', model=MODEL, llm_provider='anthropic'))
    assert agent._billed(litellm.InternalServerError('down', model=MODEL, llm_provider='anthropic'))
    assert agent._billed(TurnCancelled())


# --- stopped calls --------------------------------------------------------------------

def test_an_unstreamed_call_stopped_midway_is_charged_when_its_answer_arrives(monkeypatch, tmp_path):
    ledger = _ledger(tmp_path)
    stop = threading.Event()
    finished = threading.Event()

    def completion(**kw):
        stop.set()
        time.sleep(1.0)
        return _resp('ok', usage=_usage(10000, 1000))

    def charged(*a, **k):
        real(*a, **k)
        finished.set()

    real = agent.charge_try
    monkeypatch.setattr(agent, 'charge_try', charged)
    monkeypatch.setattr(agent.litellm, 'completion', completion)
    with pytest.raises(TurnCancelled):
        run_turn(ModelConfig(model=MODEL, stream=False, ledger=ledger), _kit(), Ws(), 'system', PROMPT,
                 cancelled=stop.is_set)
    assert finished.wait(5)
    assert ledger.total == pytest.approx(10.0 + 10.0)


def test_a_stream_stopped_midway_is_charged_for_its_prompt_and_what_it_wrote(monkeypatch, tmp_path):
    ledger = _ledger(tmp_path)
    stop = threading.Event()
    finished = threading.Event()

    def gen():
        for i in range(1000):
            if i == 5:
                stop.set()
                time.sleep(agent.STOP_POLL_S * 3)
            yield _chunk('word ' * 10)

    def charged(*a, **k):
        real(*a, **k)
        finished.set()

    real = agent.charge_try
    monkeypatch.setattr(agent, 'charge_try', charged)
    monkeypatch.setattr(agent.litellm, 'completion', lambda **kw: gen())
    with pytest.raises(TurnCancelled):
        run_turn(ModelConfig(model=MODEL, ledger=ledger), _kit(), Ws(), 'system', PROMPT, cancelled=stop.is_set)
    assert finished.wait(5)
    assert ledger.total >= _failed(_prompt_cost() * 1000) + token_counter(MODEL)('word ' * 50) * 1e-2


# --- calls beside the turn ------------------------------------------------------------------

def test_the_reply_checks_call_is_charged(monkeypatch, tmp_path):
    ledger = _ledger(tmp_path)
    monkeypatch.setattr(agent.litellm, 'completion', lambda **kw: _resp('x', usage=_usage(500, 10)))
    cfg = ModelConfig(model=MODEL, ledger=ledger)
    agent._watched(agent.replace(cfg, stream=False), agent.reply_check_kwargs(cfg, 'plan', 'reply'),
                   lambda t: None, lambda: False)
    assert ledger.total == pytest.approx(0.5 + 0.1)


def test_every_try_of_the_startup_ping_is_charged(monkeypatch, tmp_path, no_waits):
    ledger = _ledger(tmp_path)
    n = {'i': 0}

    def completion(**kw):
        n['i'] += 1
        if n['i'] == 1:
            raise litellm.InternalServerError('down', model=MODEL, llm_provider='anthropic')
        return SimpleNamespace(choices=[1], usage=_usage(10, 5))

    monkeypatch.setattr(agent.litellm, 'completion', completion)
    agent.ping_model(ModelConfig(model=MODEL, ledger=ledger))
    ping = _failed(_sent_tokens(MODEL, {'messages': [{'role': 'user', 'content': 'ping'}]}))
    assert n['i'] == 2 and ledger.total == pytest.approx(ping + 0.01 + 0.05)


# --- a total that cannot be written ------------------------------------------------------------

def _read_only(path):
    os.chmod(path, 0o500)
    return path


@pytest.mark.skipif(os.geteuid() == 0, reason='root writes anywhere')
def test_a_file_that_cannot_be_written_stops_the_service_at_startup(monkeypatch, tmp_path, capsys):
    d = tmp_path / 'ro'
    d.mkdir()
    _read_only(d)
    try:
        monkeypatch.setattr(service_cli, 'ping_model', lambda cfg: None)
        from plaid_agent.igt.service import AssistantService
        with pytest.raises(SystemExit):
            AssistantService().setup(_args(spend_cap=5.0, spend_file=str(d / 's.json')))
        assert 'cannot write its total' in capsys.readouterr().out
    finally:
        os.chmod(d, 0o700)


@pytest.mark.skipif(os.geteuid() == 0, reason='root writes anywhere')
def test_a_write_that_fails_later_keeps_the_answer_and_refuses_new_turns(monkeypatch, tmp_path, capsys):
    d = tmp_path / 'rw'
    d.mkdir()
    ledger = SpendLedger(d / 's.json', 100.0, MODEL)
    ledger.save()
    _read_only(d)
    try:
        turn = _turn(monkeypatch, Script(_resp('Done.', usage=_usage(1000, 100))), ledger)
        assert turn.text == 'Done.', 'the billed answer is kept'
        assert ledger.total == pytest.approx(2.0), 'held in memory'
        assert 'could not be written' in capsys.readouterr().out
        assert not ledger.writable()
        assert json.loads((d / 's.json').read_text())['spent_usd'] == 0
    finally:
        os.chmod(d, 0o700)
    assert ledger.writable(), 'tried again, and written'
    assert json.loads((d / 's.json').read_text())['spent_usd'] == pytest.approx(2.0)


def test_a_new_turn_is_refused_while_the_total_cannot_be_written(monkeypatch, tmp_path):
    from plaid_agent.core import turn as turn_mod
    from test_service_flow import FakeClient, Helper, _request, _seed, _service

    monkeypatch.setattr(turn_mod, 'run_turn', lambda *a, **k: (_ for _ in ()).throw(AssertionError('no turn')))
    client = FakeClient()
    _seed(client)
    svc = _service()
    ledger = _ledger(tmp_path)
    monkeypatch.setattr(ledger, 'writable', lambda: False)
    svc.cfg = ModelConfig(model=MODEL, ledger=ledger)
    helper = Helper()
    svc.process_request(_request(client), helper)
    assert helper.errors == [SPEND_UNRECORDED_LINE]


# --- amounts that are not amounts (REV N1) ---------------------------------------------------

@pytest.mark.parametrize('text', ['{"spent_usd": NaN}', '{"spent_usd": Infinity}', '{"spent_usd": -1e-9}'])
def test_a_total_that_is_not_a_finite_amount_is_refused(tmp_path, text):
    p = tmp_path / 's.json'
    p.write_text(text)
    with pytest.raises(ValueError):
        SpendLedger(p, 1.0, MODEL)


@pytest.mark.parametrize('cost', [float('nan'), float('inf'), -5.0])
def test_a_cost_that_is_not_a_finite_amount_is_not_added(tmp_path, cost, capsys):
    ledger = _ledger(tmp_path, cap=1.0)
    ledger.add(cost)
    assert ledger.total == 0 and 'not counted' in capsys.readouterr().out
    ledger.add(1.0)
    assert ledger.reached() and math.isfinite(json.loads((tmp_path / 's.json').read_text())['spent_usd'])


# --- the cache counts of two joined calls (REV N3) ------------------------------------------

def test_two_joined_calls_keep_a_cache_count_only_one_names():
    a = {'usage': {'sent': 100, 'received': 5, 'cache_read': 80}}
    b = {'usage': {'sent': 120, 'received': 7, 'cache_write': 20}}
    assert _joined_calls(a, b)['usage'] == {'sent': 220, 'received': 12, 'cache_read': 80, 'cache_write': 20}
    assert _joined_calls({'usage': {'sent': 1, 'received': 1}}, {'usage': {'sent': 1, 'received': 1}})['usage'] \
        == {'sent': 2, 'received': 2}
