"""The operator's spending limit, ``--spend-cap USD`` with ``--spend-file``
(CLAUDECAP).

Every model call's cost, priced by litellm's own price table for the model,
is added to a total kept in a JSON file. Once it reaches the cap a new turn
is refused before any model call, and a turn under way stops after the call
that crossed it, keeping what it did. A model litellm cannot price stops the
service at startup. Fakes only: the price is a test entry in litellm's table
and the model is a script.
"""

import argparse
import json
import threading
from types import SimpleNamespace

import litellm
import pytest

from plaid_agent.core import agent, service_cli
from plaid_agent.core.agent import ModelConfig, Spend, Toolkit, TurnFailed, run_turn, turn_messages
from plaid_agent.core.spend_cap import SPEND_CAP_LINE, SpendLedger, call_cost, default_spend_file, unpriced
from plaid_agent.core.trace import PLAN, READ, Tracer

MODEL = 'anthropic/claude-plaid-test'
#: A dollar a thousand tokens sent, ten a thousand written, a tenth for a
#: cache read and 1.25 for a cache write: round figures to add up by hand.
PRICES = {'litellm_provider': 'anthropic', 'mode': 'chat', 'input_cost_per_token': 1e-3,
          'output_cost_per_token': 1e-2, 'cache_read_input_token_cost': 1e-4,
          'cache_creation_input_token_cost': 1.25e-3, 'max_input_tokens': 200000, 'max_output_tokens': 64000}


@pytest.fixture(autouse=True)
def priced(monkeypatch):
    monkeypatch.setitem(litellm.model_cost, 'claude-plaid-test', PRICES)
    monkeypatch.setitem(litellm.model_cost, 'free-plaid-test',
                        {**PRICES, 'litellm_provider': 'openai', 'input_cost_per_token': 0.0,
                         'output_cost_per_token': 0.0})


def _usage(sent, received, read=None, write=None):
    return litellm.Usage(prompt_tokens=sent, completion_tokens=received, total_tokens=sent + received,
                         cache_read_input_tokens=read, cache_creation_input_tokens=write)


def _call(i, name):
    return SimpleNamespace(id=f'c{i}', function=SimpleNamespace(name=name, arguments='{}'))


def _resp(content=None, calls=None, usage=None):
    msg = SimpleNamespace(content=content, tool_calls=calls or None)
    return SimpleNamespace(choices=[SimpleNamespace(message=msg, finish_reason='stop')], usage=usage)


class Ws:
    def __init__(self):
        self.ops = []


def _kit(call_tool=lambda ws, n, a: 'ok'):
    tracer = Tracer(kind=lambda n: PLAN if n.startswith('plan') else READ,
                    describe=lambda n, a: 'Planned' if n.startswith('plan') else 'Looked',
                    progress=lambda n, a: 'Working…')
    return Toolkit(tools_for=lambda ws: [], call_tool=call_tool, tracer=tracer)


class Script:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls = 0

    def __call__(self, **kwargs):
        self.calls += 1
        return self.responses[min(self.calls, len(self.responses)) - 1]


def _turn(monkeypatch, script, ledger, call_tool=lambda ws, n, a: 'ok', ws=None):
    monkeypatch.setattr(agent.litellm, 'completion', script)
    return run_turn(ModelConfig(model=MODEL, stream=False, ledger=ledger), _kit(call_tool), ws or Ws(),
                    'system', [{'role': 'user', 'content': 'hi'}])


# --- pricing ------------------------------------------------------------------

def test_a_call_is_priced_by_litellms_table_cache_rates_included():
    assert call_cost(MODEL, 1000, 100) == pytest.approx(1.0 + 1.0)
    # 1000 sent, of which 600 read from the cache and 200 written to it.
    assert call_cost(MODEL, 1000, 100, 600, 200) == pytest.approx(0.2 + 0.06 + 0.25 + 1.0)


def test_a_model_litellm_cannot_price_is_named_as_such():
    assert unpriced(MODEL) is None
    assert 'no price' in unpriced('some-proxy/model-nobody-has-heard-of')
    assert 'at nothing' in unpriced('openai/free-plaid-test')


# --- the ledger ---------------------------------------------------------------

def test_the_total_is_kept_across_calls_and_restarts(tmp_path):
    path = tmp_path / 'spend.json'
    ledger = SpendLedger(path, 10.0, MODEL)
    assert ledger.total == 0 and not path.exists()
    ledger.charge({'sent': 1000, 'received': 100})
    ledger.charge({'sent': 1000, 'received': 0, 'cache_read': 1000})
    assert ledger.total == pytest.approx(2.1)
    assert json.loads(path.read_text())['spent_usd'] == pytest.approx(2.1)
    again = SpendLedger(path, 10.0, MODEL)
    assert again.total == pytest.approx(2.1)
    again.add(8.0)
    assert again.reached() and SpendLedger(path, 10.0, MODEL).reached()
    assert sorted(p.name for p in tmp_path.iterdir()) == ['spend.json'], 'no temporary file is left'


def test_a_file_with_no_total_is_refused(tmp_path):
    path = tmp_path / 'spend.json'
    for text in ('not json', '{}', '{"spent_usd": "4"}', '{"spent_usd": -1}', '[]'):
        path.write_text(text)
        with pytest.raises(ValueError):
            SpendLedger(path, 10.0, MODEL)


def test_turns_in_flight_at_once_lose_none_of_each_others_additions(tmp_path):
    path = tmp_path / 'spend.json'
    ledger = SpendLedger(path, 1e9, MODEL)
    gate = threading.Barrier(8)

    def turn():
        gate.wait()
        for _ in range(50):
            ledger.add(0.25)

    threads = [threading.Thread(target=turn) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert ledger.total == pytest.approx(100.0)
    assert json.loads(path.read_text())['spent_usd'] == pytest.approx(100.0)


def test_the_default_file_is_in_the_state_dir_by_service_id(monkeypatch, tmp_path):
    monkeypatch.setenv('XDG_STATE_HOME', str(tmp_path))
    assert default_spend_file('igt:assist:anthropic-claude-sonnet-5-5') == \
        tmp_path / 'plaid-agent' / 'spend-igt-assist-anthropic-claude-sonnet-5-5.json'


# --- a turn's calls -------------------------------------------------------------

def test_every_call_of_a_turn_is_charged_and_a_turn_under_the_cap_runs_as_before(monkeypatch, tmp_path):
    ledger = SpendLedger(tmp_path / 's.json', 100.0, MODEL)
    script = Script(_resp(calls=[_call(1, 'read')], usage=_usage(1000, 100)),
                    _resp('Done.', usage=_usage(2000, 10, read=1000)))
    turn = _turn(monkeypatch, script, ledger)
    assert turn.text == 'Done.' and script.calls == 2
    assert ledger.total == pytest.approx(2.0 + (1.0 + 0.1 + 0.1))


def test_a_call_with_no_usage_is_priced_by_the_tokenizer(monkeypatch, tmp_path):
    ledger = SpendLedger(tmp_path / 's.json', 100.0, MODEL)
    turn = _turn(monkeypatch, Script(_resp('A reply of some words.')), ledger)
    assert turn.usage is None, 'the turn\'s own counts are as before: nothing reported'
    assert ledger.total > 0


def test_a_turn_stops_after_the_call_that_crossed_the_cap(monkeypatch, tmp_path):
    """The call that crossed it finishes and its tool runs, and the next call
    is never made. The turn fails as a failed call ends it, its steps kept."""
    ledger = SpendLedger(tmp_path / 's.json', 1.5, MODEL)
    ran = []
    script = Script(_resp(calls=[_call(1, 'read')], usage=_usage(1000, 100)), _resp('Never.'))
    with pytest.raises(TurnFailed, match=SPEND_CAP_LINE) as exc:
        _turn(monkeypatch, script, ledger, call_tool=lambda ws, n, a: ran.append(n) or 'ok')
    assert script.calls == 1 and ran == ['read']
    assert [m['role'] for m in turn_messages(exc.value)] == ['assistant', 'tool']
    assert agent.failure_reason(exc.value) == 'other'


def test_a_turn_that_staged_a_plan_keeps_it_when_it_stops_at_the_cap(monkeypatch, tmp_path):
    ledger = SpendLedger(tmp_path / 's.json', 1.5, MODEL)

    def call_tool(ws, name, args):
        ws.ops.append({'kind': 'x'})
        return 'Planned.'

    script = Script(_resp(calls=[_call(1, 'plan_a')], usage=_usage(1000, 100)), _resp('Never.'))
    turn = _turn(monkeypatch, script, ledger, call_tool)
    assert script.calls == 1
    assert turn.text == f'({SPEND_CAP_LINE})' and turn.failure is not None


def test_a_reached_cap_makes_no_call_at_all(monkeypatch, tmp_path):
    ledger = SpendLedger(tmp_path / 's.json', 1.0, MODEL)
    ledger.add(1.0)
    script = Script(_resp('Never.'))
    with pytest.raises(TurnFailed, match=SPEND_CAP_LINE):
        _turn(monkeypatch, script, ledger)
    assert script.calls == 0


def test_no_ledger_counts_nothing_and_writes_nothing(monkeypatch, tmp_path):
    monkeypatch.setenv('XDG_STATE_HOME', str(tmp_path))
    turn = _turn(monkeypatch, Script(_resp('Done.', usage=_usage(1000, 100))), None)
    assert turn.usage == {'sent': 1000, 'received': 100, 'total': {'sent': 1000, 'received': 100, 'calls': 1}}
    assert list(tmp_path.iterdir()) == []


def test_a_spend_without_a_ledger_is_the_one_it_always_was():
    spend = Spend()
    spend.add(SimpleNamespace(usage=None))
    spend.add_counted(10, 2)
    assert spend.usage() == {'total': {'sent': 10, 'received': 2, 'calls': 1, 'partial': True}}


# --- the service's flags and startup ----------------------------------------------

def _args(**kw):
    base = dict(model=MODEL, api_base=None, api_key=None, max_steps=50, temperature=None, max_tokens=None,
                timeout=120.0, service_id=None, service_name=None, url='http://localhost:8085', web_search=None,
                web_search_key=None, web_search_url=None, spend_cap=None, spend_file=None)
    return argparse.Namespace(**{**base, **kw})


def _setup(monkeypatch, args, answer=None):
    from plaid_agent.igt.service import AssistantService
    monkeypatch.setattr(service_cli, 'ping_model', lambda cfg: answer)
    svc = AssistantService()
    svc.setup(args)
    return svc


def test_the_flags_parse(monkeypatch):
    from plaid_agent.igt.service import AssistantService
    parser = argparse.ArgumentParser()
    AssistantService().add_arguments(parser)
    args = parser.parse_args(['--model', MODEL, '--spend-cap', '100', '--spend-file', '/x/s.json'])
    assert args.spend_cap == 100.0 and args.spend_file == '/x/s.json'
    assert parser.parse_args(['--model', MODEL]).spend_cap is None
    for bad in ('0', '-5', 'lots', 'inf', 'nan'):
        with pytest.raises(SystemExit):
            parser.parse_args(['--model', MODEL, '--spend-cap', bad])


def test_startup_says_the_cap_the_file_and_the_total_and_counts_the_ping(monkeypatch, tmp_path, capsys):
    path = tmp_path / 'spend.json'
    path.write_text(json.dumps({'spent_usd': 12.5}))
    monkeypatch.setattr(agent.litellm, 'completion', lambda **kw: SimpleNamespace(choices=[1], usage=_usage(10, 5)))
    from plaid_agent.igt.service import AssistantService
    svc = AssistantService()
    svc.setup(_args(spend_cap=100.0, spend_file=str(path)))
    out = capsys.readouterr().out
    assert '$100.00' in out and str(path) in out and '$12.50' in out and 'estimate' in out
    assert 'Prompt caching: on' in out
    assert svc.cfg.ledger.total == pytest.approx(12.5 + 0.01 + 0.05)


def test_startup_on_a_reached_cap_says_turns_are_refused(monkeypatch, tmp_path, capsys):
    path = tmp_path / 'spend.json'
    path.write_text(json.dumps({'spent_usd': 100.0}))
    _setup(monkeypatch, _args(spend_cap=100.0, spend_file=str(path)))
    assert 'every turn is refused' in capsys.readouterr().out


def test_startup_takes_the_default_file_by_service_id(monkeypatch, tmp_path):
    monkeypatch.setenv('XDG_STATE_HOME', str(tmp_path))
    svc = _setup(monkeypatch, _args(spend_cap=5.0))
    assert svc.cfg.ledger.path == tmp_path / 'plaid-agent' / 'spend-igt-assist-anthropic-claude-plaid-test.json'


@pytest.mark.parametrize('model, why', [('some-proxy/model-nobody-has-heard-of', 'no price'),
                                        ('openai/free-plaid-test', 'at nothing')])
def test_a_model_litellm_cannot_price_stops_a_capped_service_at_startup(monkeypatch, tmp_path, capsys, model, why):
    with pytest.raises(SystemExit) as exc:
        _setup(monkeypatch, _args(model=model, spend_cap=5.0, spend_file=str(tmp_path / 's.json')))
    assert exc.value.code == 1
    out = capsys.readouterr().out
    assert '--spend-cap cannot count' in out and why in out
    assert not (tmp_path / 's.json').exists()


def test_an_unreadable_file_stops_the_service(monkeypatch, tmp_path, capsys):
    path = tmp_path / 's.json'
    path.write_text('{"spent_usd": "lots"}')
    with pytest.raises(SystemExit):
        _setup(monkeypatch, _args(spend_cap=5.0, spend_file=str(path)))
    assert 'cannot read its total' in capsys.readouterr().out


def test_a_service_without_the_cap_has_no_ledger(monkeypatch, tmp_path, capsys):
    monkeypatch.setenv('XDG_STATE_HOME', str(tmp_path))
    svc = _setup(monkeypatch, _args(model='some-proxy/model-nobody-has-heard-of'))
    assert svc.cfg.ledger is None and 'Spend cap' not in capsys.readouterr().out
    assert list(tmp_path.iterdir()) == []
    with pytest.raises(SystemExit):
        _setup(monkeypatch, _args(spend_file=str(tmp_path / 's.json')))


def test_a_turn_asked_once_the_cap_is_reached_is_refused_with_a_line_for_the_user(monkeypatch, tmp_path):
    """Refused before anything is read or asked, written to the record as a
    turn whose setup failed is, and answered with the line."""
    from plaid_agent.core import turn as turn_mod
    from plaid_agent.core.conversation import ConversationStore
    from test_service_flow import FakeClient, Helper, _request, _seed, _service

    def never(*a, **k):
        raise AssertionError('no turn is run')

    monkeypatch.setattr(turn_mod, 'run_turn', never)
    client = FakeClient()
    store = _seed(client)
    svc = _service()
    ledger = SpendLedger(tmp_path / 's.json', 1.0, MODEL)
    ledger.add(1.0)
    svc.cfg = ModelConfig(model=MODEL, ledger=ledger)
    helper = Helper()
    svc.process_request(_request(client), helper)
    assert helper.errors == [SPEND_CAP_LINE]
    conv, _meta = ConversationStore(client, 'u@x', 'p1', 'igt').load('c1')
    last = conv['display'][-1]
    assert last['kind'] == 'error' and last['text'] == SPEND_CAP_LINE and last['reason'] == 'other'
    assert conv['messages'][-1]['role'] == 'user', 'the question stays for the next message'
