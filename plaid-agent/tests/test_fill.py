"""The ``fill`` op: one structured answer for a form, apart from any
conversation (core/fill.py).

The page sends a task, data and a JSON schema, as text. The service makes one
model call forced to one tool whose parameters are the schema, and returns
the tool's arguments as JSON text. It reads and writes nothing of the
project. A request with no answer is an ``unfilled`` result naming why, and
one line in the log naming why and nothing else. The call is charged to the
operator's spending limit, and refused once the limit is reached.

No real model: litellm's ``completion`` is faked.
"""

import json
import logging
from types import SimpleNamespace as NS

import pytest

from fixtures import FakeClient
from plaid_agent.core import agent, fill, service_cli
from plaid_agent.core.agent import ModelConfig
from plaid_agent.core.spend_cap import SpendLedger
from plaid_agent.igt.service import AssistantService

from test_spend_cap import MODEL, priced  # noqa: F401 - the fixture prices MODEL

SCHEMA = {'type': 'object', 'properties': {'rows': {'type': 'array'}, 'why': {'type': 'string'}},
          'required': ['rows', 'why']}
DATA = {'tiers': [{'id': 't1', 'name': 'tx'}]}


class Helper:
    request_id = 'r1'
    cancelled = False

    def __init__(self):
        self.done, self.errors = [], []

    def complete(self, data=None):
        self.done.append(data)

    def error(self, err, code=None):
        self.errors.append(str(err))


def _service(cfg=None):
    svc = AssistantService()
    svc.cfg = cfg or ModelConfig(model='fake/model')
    svc.service_id = 'igt:assist:fake'
    svc.kit = svc.toolkit()
    return svc


def _request(client, **over):
    body = {'requester_client': client, 'delegated_projects': ['p1'], 'requester_id': 'u@x',
            'op': 'fill', 'task': 'Map the tiers.', 'data': json.dumps(DATA), 'schema': json.dumps(SCHEMA)}
    body.update(over)
    return body


def _answer(arguments, name=fill.FILL_TOOL, usage=None):
    call = NS(id='a1', type='function', function=NS(name=name, arguments=arguments))
    msg = NS(content=None, tool_calls=[call])
    return NS(choices=[NS(message=msg, finish_reason='tool_calls')], usage=usage)


class Completion:
    def __init__(self, out):
        self.out = out
        self.sent = []

    def __call__(self, **kwargs):
        self.sent.append(kwargs)
        if isinstance(self.out, BaseException):
            raise self.out
        return self.out


def _unfilled(helper):
    """Why the request had no answer, the one thing the page was told."""
    assert helper.errors == []
    [done] = helper.done
    assert done['kind'] == 'unfilled' and set(done) == {'kind', 'why'}
    return done['why']


def _run(monkeypatch, out, cfg=None, **over):
    fake = Completion(out)
    monkeypatch.setattr(agent.litellm, 'completion', fake)
    client = FakeClient()
    helper = Helper()
    _service(cfg).process_request(_request(client, **over), helper)
    return helper, fake, client


def test_the_answer_is_the_forced_tools_arguments_as_json_text(monkeypatch):
    rows = {'rows': [{'tier': 't1', 'role': 'utterance'}], 'why': 'tx holds the text.'}
    helper, fake, client = _run(monkeypatch, _answer(json.dumps(rows)))
    assert helper.errors == []
    [done] = helper.done
    assert done['kind'] == 'filled'
    assert json.loads(done['answer']) == rows
    # One call, forced to the one tool whose parameters are the page's schema,
    # unstreamed, with no retries of the SDK's own.
    [kwargs] = fake.sent
    assert kwargs['tools'] == [{'type': 'function', 'function': {
        'name': fill.FILL_TOOL, 'description': 'Give the answer.', 'parameters': SCHEMA}}]
    assert kwargs['tool_choice'] == {'type': 'function', 'function': {'name': fill.FILL_TOOL}}
    assert kwargs['max_retries'] == 0 and 'stream' not in kwargs
    assert kwargs['timeout'] == fill.FILL_TIMEOUT_S and kwargs['max_tokens'] == fill.FILL_MAX_TOKENS
    system, user = kwargs['messages']
    assert system['role'] == 'system' and fill.FILL_TOOL in system['content']
    assert user['content'] == f'Map the tiers.\n\nData:\n{json.dumps(DATA)}'
    # Nothing of the project was asked of the client: no read, no write.
    assert client.calls == []


def test_it_needs_no_conversation_and_no_record_protocol(monkeypatch):
    helper, _fake, _client = _run(monkeypatch, _answer('{"rows": [], "why": ""}'))
    assert helper.errors == [] and helper.done[0]['kind'] == 'filled'


def _cut(arguments):
    out = _answer(arguments)
    out.choices[0].finish_reason = 'length'
    return out


@pytest.mark.parametrize('out, why', [
    (_answer('not json'), 'unreadable'),
    (_answer('[1, 2]'), 'unreadable'),
    (_cut('{"rows": [{"ti'), 'cut'),
    (_answer('{"rows": []}', name='other'), 'empty'),
    (NS(choices=[NS(message=NS(content='Tier tx is the text.', tool_calls=None), finish_reason='stop')],
        usage=None), 'empty'),
    (RuntimeError('provider down'), 'failed'),
    (agent.litellm.Timeout('slow', model='fake/model', llm_provider='fake'), 'timeout'),
])
def test_a_request_with_no_answer_says_why_and_logs_one_line_of_it(monkeypatch, caplog, out, why):
    with caplog.at_level(logging.WARNING, logger='plaid_agent.core.fill'):
        helper, _fake, _client = _run(monkeypatch, out)
    assert _unfilled(helper) == why
    # One line, the reason alone: nothing of the task, data or answer.
    [line] = [r.getMessage() for r in caplog.records if r.name == 'plaid_agent.core.fill']
    assert line == f'fill: no answer ({why})'
    assert 'tiers' not in line and 'Tier tx' not in line


@pytest.mark.parametrize('over', [
    {'task': ''},
    {'data': 'not json'},
    {'schema': '{"type": "array"}'},
    {'schema': None},
])
def test_a_request_without_task_data_or_object_schema_is_refused_before_any_call(monkeypatch, over):
    helper, fake, _client = _run(monkeypatch, _answer('{}'), **over)
    assert fake.sent == []
    assert _unfilled(helper) == 'bad-request'


def test_a_request_past_the_size_limit_is_refused_before_any_call(monkeypatch):
    helper, fake, _client = _run(monkeypatch, _answer('{}'), task='x' * fill.FILL_MAX_CHARS)
    assert fake.sent == [] and _unfilled(helper) == 'too-long'


def test_the_call_is_charged_and_refused_at_the_spending_limit(monkeypatch, tmp_path):
    ledger = SpendLedger(tmp_path / 's.json', 1.0, MODEL)
    usage = agent.litellm.Usage(prompt_tokens=500, completion_tokens=10, total_tokens=510)
    cfg = ModelConfig(model=MODEL, ledger=ledger)
    helper, _fake, _client = _run(monkeypatch, _answer('{"rows": [], "why": ""}', usage=usage), cfg=cfg)
    assert helper.done and ledger.total == pytest.approx(0.5 + 0.1)
    # Past the cap, refused before any call.
    ledger.charge({'sent': 1000, 'received': 0})
    helper, fake, _client = _run(monkeypatch, _answer('{}'), cfg=cfg)
    assert fake.sent == [] and _unfilled(helper) == 'spend-limit'


def test_the_service_advertises_that_it_fills(monkeypatch):
    svc = _service()
    monkeypatch.setattr(service_cli, 'ping_model', lambda cfg: None)
    monkeypatch.setattr(service_cli, 'spend_ledger', lambda args, sid, model: None)
    args = NS(model='fake/model', api_base=None, api_key=None, max_steps=5, temperature=None, max_tokens=None,
              no_stream=True, timeout=None, context_window=None, reasoning_effort=None, no_reply_check=True,
              service_id=None, service_name=None, model_pool=None, disclosure=None, web_search=None)
    monkeypatch.setattr(service_cli, 'build_web_config', lambda args: None)
    svc.setup(args)
    assert svc.extras['fill'] == fill.FILL_PROTOCOL


def test_the_fill_call_asks_for_the_least_reasoning_whatever_the_service_runs_with(monkeypatch):
    cfg = ModelConfig(model='fake/model', reasoning_effort='high')
    helper, fake, _client = _run(monkeypatch, _answer('{"rows": [], "why": ""}'), cfg=cfg)
    assert helper.done and helper.errors == []
    [kwargs] = fake.sent
    assert kwargs['reasoning_effort'] == fill.FILL_EFFORT and 'thinking' not in kwargs
    assert kwargs['tool_choice'] == {'type': 'function', 'function': {'name': fill.FILL_TOOL}}


def test_a_provider_that_refuses_the_request_is_asked_once_more_with_no_word_about_reasoning(monkeypatch):
    refused = agent.litellm.BadRequestError('thinking beside a forced tool', model='fake/model', llm_provider='fake')
    answers = [refused, _answer('{"rows": [], "why": ""}')]
    sent = []

    def completion(**kwargs):
        sent.append(kwargs)
        out = answers.pop(0)
        if isinstance(out, BaseException):
            raise out
        return out

    monkeypatch.setattr(agent.litellm, 'completion', completion)
    helper = Helper()
    _service(None).process_request(_request(FakeClient()), helper)
    assert helper.done and helper.errors == []
    assert [k.get('reasoning_effort') for k in sent] == [fill.FILL_EFFORT, None]


def test_a_second_refusal_is_an_answer_refused(monkeypatch):
    refused = agent.litellm.BadRequestError('no', model='fake/model', llm_provider='fake')
    helper, fake, _client = _run(monkeypatch, refused)
    assert _unfilled(helper) == 'refused' and len(fake.sent) == 2


def test_a_provider_at_capacity_is_asked_again_after_a_wait(monkeypatch):
    full = agent.litellm.RateLimitError('Model capacity reached', model='fake/model', llm_provider='fake')
    answers = [full, full, _answer('{"rows": [], "why": ""}')]
    sent, waits = [], []

    def completion(**kwargs):
        sent.append(kwargs)
        out = answers.pop(0)
        if isinstance(out, BaseException):
            raise out
        return out

    monkeypatch.setattr(agent.litellm, 'completion', completion)
    monkeypatch.setattr(fill.time, 'sleep', waits.append)
    helper = Helper()
    _service(None).process_request(_request(FakeClient()), helper)
    assert helper.done and helper.errors == []
    assert len(sent) == 3 and waits == list(fill.FILL_WAITS[:2])


def test_a_provider_still_at_capacity_after_the_waits_is_busy(monkeypatch):
    full = agent.litellm.RateLimitError('Model capacity reached', model='fake/model', llm_provider='fake')
    waits = []
    monkeypatch.setattr(fill.time, 'sleep', waits.append)
    helper, fake, _client = _run(monkeypatch, full)
    assert _unfilled(helper) == 'busy'
    assert len(fake.sent) == len(fill.FILL_WAITS) + 1 and waits == list(fill.FILL_WAITS)
