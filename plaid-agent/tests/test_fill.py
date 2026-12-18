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
        self.done, self.errors, self.beats = [], [], []

    def progress(self, percent, msg='', **extra):
        self.beats.append(extra)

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
    # streamed, with no retries of the SDK's own.
    [kwargs] = fake.sent
    assert kwargs['tools'] == [{'type': 'function', 'function': {
        'name': fill.FILL_TOOL, 'description': 'Give the answer.', 'parameters': SCHEMA}}]
    assert kwargs['tool_choice'] == {'type': 'function', 'function': {'name': fill.FILL_TOOL}}
    assert kwargs['max_retries'] == 0 and kwargs['stream'] is True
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
    (NS(choices=[NS(message=NS(content='', tool_calls=None), finish_reason='stop')],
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


def test_a_model_that_writes_text_and_calls_no_tool_is_said_to_the_page_and_never_logged(monkeypatch, caplog):
    out = NS(choices=[NS(message=NS(content='  I think this looks fine.\n', tool_calls=None),
                         finish_reason='stop')], usage=None)
    with caplog.at_level(logging.WARNING, logger='plaid_agent.core.fill'):
        helper, _fake, _client = _run(monkeypatch, out)
    assert helper.errors == []
    assert helper.done == [{'kind': 'unfilled', 'why': 'empty', 'said': 'I think this looks fine.'}]
    [line] = [r.getMessage() for r in caplog.records if r.name == 'plaid_agent.core.fill']
    assert line == 'fill: no answer (empty)'


def test_the_text_said_is_cut_to_its_limit(monkeypatch):
    out = NS(choices=[NS(message=NS(content='x' * (fill.SAID_CHARS + 50), tool_calls=None),
                         finish_reason='stop')], usage=None)
    helper, _fake, _client = _run(monkeypatch, out)
    assert len(helper.done[0]['said']) == fill.SAID_CHARS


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
    # Refused streamed, then unstreamed (an endpoint that refuses to stream is
    # asked so), then asked again with no word about reasoning.
    answers = [refused, refused, _answer('{"rows": [], "why": ""}')]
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
    assert [k.get('reasoning_effort') for k in sent] == [fill.FILL_EFFORT, fill.FILL_EFFORT, None]
    assert [k.get('stream', False) for k in sent] == [True, False, True]


def test_a_second_refusal_is_an_answer_refused(monkeypatch):
    refused = agent.litellm.BadRequestError('no', model='fake/model', llm_provider='fake')
    helper, fake, _client = _run(monkeypatch, refused)
    # Each ask streamed, then unstreamed.
    assert _unfilled(helper) == 'refused' and len(fake.sent) == 4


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


# The ELAN table's schema, as tableTurn.js sends it: a setting's tier is one of
# the tier ids, its setting one of the settings.
TABLE = {'type': 'object', 'properties': {
    'say': {'type': 'string', 'maxLength': 40},
    'set': {'type': 'array', 'items': {
        'type': 'object',
        'properties': {'tier': {'type': 'string', 'enum': ['t1', 't2']},
                       'becomes': {'type': 'string', 'enum': ['sentences', 'out']}},
        'required': ['tier', 'becomes'], 'additionalProperties': False}}},
    'required': ['say', 'set'], 'additionalProperties': False}


class Answers(Completion):
    """The model's answers, one for each call, in order."""

    def __call__(self, **kwargs):
        self.sent.append(kwargs)
        return self.out[len(self.sent) - 1]


def _run_answers(monkeypatch, outs):
    fake = Answers(outs)
    monkeypatch.setattr(agent.litellm, 'completion', fake)
    helper = Helper()
    _service().process_request(_request(FakeClient(), schema=json.dumps(TABLE)), helper)
    return helper, fake


def test_schema_errors_name_each_place_and_keyword():
    good = {'say': 'tx', 'set': [{'tier': 't1', 'becomes': 'sentences'}]}
    assert fill.schema_errors(good, TABLE) == []
    bad = {'say': 'x' * 41, 'set': [{'tier': 'tx', 'becomes': 'sentences'}, {'becomes': 'out', 'why': 1}, 3],
           'extra': True}
    assert fill.schema_errors(bad, TABLE) == [
        'say: longer than 40 characters',
        'set[0].tier: not one of the values its enum allows',
        'set[1]: no \'tier\', which is required',
        'set[1].why: not a property its schema has',
        'set[2]: not of type object',
        'extra: not a property its schema has',
    ]
    assert fill.schema_errors(True, {'type': 'integer'}) == ['the answer: not of type integer']
    # A keyword a form does not use is not checked.
    assert fill.schema_errors('a', {'type': 'string', 'pattern': '^b$'}) == []


def test_an_answer_that_matches_its_schema_is_one_call(monkeypatch, caplog):
    good = {'say': 'tx', 'set': [{'tier': 't1', 'becomes': 'sentences'}]}
    with caplog.at_level(logging.WARNING, logger='plaid_agent.core.fill'):
        helper, fake = _run_answers(monkeypatch, [_answer(json.dumps(good))])
    assert len(fake.sent) == 1 and json.loads(helper.done[0]['answer']) == good
    assert [r for r in caplog.records if r.name == 'plaid_agent.core.fill'] == []


def test_an_answer_that_does_not_match_is_sent_back_once_with_where_and_the_second_returned(monkeypatch, caplog):
    # A tier named by its name, not its id: what "settings named no tier" was.
    bad = {'say': 'tx', 'set': [{'tier': 'tx', 'becomes': 'sentences'}]}
    good = {'say': 'tx', 'set': [{'tier': 't1', 'becomes': 'sentences'}]}
    with caplog.at_level(logging.WARNING, logger='plaid_agent.core.fill'):
        helper, fake = _run_answers(monkeypatch, [_answer(json.dumps(bad)), _answer(json.dumps(good))])
    assert helper.done == [{'kind': 'filled', 'answer': json.dumps(good)}]
    first, second = fake.sent
    # The second call is the first with the answer and what does not match.
    assert second['messages'][:2] == first['messages']
    said, result = second['messages'][2:]
    assert said['role'] == 'assistant' and said['tool_calls'][0]['id'] == 'a1'
    assert json.loads(said['tool_calls'][0]['function']['arguments']) == bad
    assert result == {'role': 'tool', 'tool_call_id': 'a1', 'content': (
        'These arguments do not match the schema:\n'
        'set[0].tier: not one of the values its enum allows\n'
        f'Call the tool `{fill.FILL_TOOL}` again with arguments that match it.')}
    assert second['tools'] == first['tools'] and second['tool_choice'] == first['tool_choice']
    assert [r for r in caplog.records if r.name == 'plaid_agent.core.fill'] == []


@pytest.mark.parametrize('again', ['mismatch', 'unreadable', 'raises'])
def test_a_second_answer_is_never_asked_for_again_and_a_mismatch_kept_is_one_line(monkeypatch, caplog, again):
    bad = {'say': 'tx', 'set': [{'tier': 'tx', 'becomes': 'sentences'}]}
    worse = {'say': 'tx', 'set': [{'tier': 'tx', 'becomes': 'words'}]}
    second = {'mismatch': _answer(json.dumps(worse)), 'unreadable': _answer('not json'),
              'raises': None}[again]
    outs = [_answer(json.dumps(bad)), second]
    fake = Answers(outs)
    if again == 'raises':
        def fake_call(**kwargs):
            fake.sent.append(kwargs)
            if len(fake.sent) >= 2:
                raise RuntimeError('provider down')
            return outs[0]
        monkeypatch.setattr(agent.litellm, 'completion', fake_call)
    else:
        monkeypatch.setattr(agent.litellm, 'completion', fake)
    helper = Helper()
    with caplog.at_level(logging.WARNING, logger='plaid_agent.core.fill'):
        _service().process_request(_request(FakeClient(), schema=json.dumps(TABLE)), helper)
    # One ask more, streamed (a failed stream is asked once unstreamed).
    assert [k.get('stream', False) for k in fake.sent].count(True) == 2
    # The second answer where it is one, else the first: what the model has.
    kept = worse if again == 'mismatch' else bad
    assert helper.done == [{'kind': 'filled', 'answer': json.dumps(kept)}]
    [line] = [r.getMessage() for r in caplog.records if r.name == 'plaid_agent.core.fill']
    assert line == 'fill: answer does not match its schema (mismatch)'


# --- how far a fill is, told to the page while it runs ---------------------------

def _chunk(reasoning=None, arguments=None, name=None, finish=None):
    """One streamed chunk: some reasoning, or a piece of the tool's arguments."""
    calls = None
    if arguments is not None:
        calls = [NS(index=0, id='a1' if name else None, function=NS(name=name, arguments=arguments))]
    delta = NS(content=None, reasoning_content=reasoning, tool_calls=calls)
    return NS(choices=[NS(delta=delta, finish_reason=finish)], usage=None, model='fake/model')


class Streamed:
    """The model's answers, each a list of chunks streamed with a pause
    between them, one list for each call; or an exception to raise."""

    def __init__(self, *answers, pause=0.12, refuse_stream=False):
        self.answers = list(answers)
        self.pause = pause
        self.refuse_stream = refuse_stream
        self.sent = []

    def __call__(self, **kwargs):
        self.sent.append(kwargs)
        if kwargs.get('stream') and self.refuse_stream:
            raise RuntimeError('streaming is not supported')
        out = self.answers.pop(0)
        if isinstance(out, BaseException):
            raise out
        if not kwargs.get('stream'):
            args = ''.join(c.choices[0].delta.tool_calls[0].function.arguments
                           for c in out if c.choices[0].delta.tool_calls)
            return _answer(args)
        return self._stream(out)

    def _stream(self, chunks):
        import time
        for c in chunks:
            time.sleep(self.pause)
            yield c


def _pieces(answer, reasoning=()):
    """An answer streamed after some reasoning, the arguments in three pieces."""
    text = json.dumps(answer)
    third = len(text) // 3
    return ([_chunk(reasoning=r) for r in reasoning]
            + [_chunk(arguments=text[:third], name=fill.FILL_TOOL), _chunk(arguments=text[third:2 * third]),
               _chunk(arguments=text[2 * third:], finish='tool_calls')])


@pytest.fixture
def quick_polls(monkeypatch):
    # The waiting thread reads the counts at each look for a stop.
    monkeypatch.setattr(agent, 'STOP_POLL_S', 0.05)


def _run_streamed(monkeypatch, fake, schema=SCHEMA):
    monkeypatch.setattr(agent.litellm, 'completion', fake)
    helper = Helper()
    _service().process_request(_request(FakeClient(), schema=json.dumps(schema)), helper)
    return helper


def _phases(beats):
    out = []
    for b in beats:
        if not out or out[-1] != b['phase']:
            out.append(b['phase'])
    return out


def test_the_page_hears_sent_then_thinking_then_writing_with_counts_and_no_text(monkeypatch, quick_polls):
    answer = {'rows': [{'tier': 't1'}], 'why': 'tx holds the text.'}
    fake = Streamed(_pieces(answer, reasoning=['The tiers ', 'are these.']))
    helper = _run_streamed(monkeypatch, fake)
    assert helper.done == [{'kind': 'filled', 'answer': json.dumps(answer)}]
    assert _phases(helper.beats) == ['sent', 'thinking', 'writing']
    assert helper.beats[0] == {'phase': 'sent'}
    # Only a phase and a count: nothing of the model's text.
    assert all(set(b) <= {'phase', 'chars'} for b in helper.beats)
    thinking = [b['chars'] for b in helper.beats if b['phase'] == 'thinking']
    writing = [b['chars'] for b in helper.beats if b['phase'] == 'writing']
    assert thinking == sorted(thinking) and thinking[-1] <= len('The tiers are these.')
    assert writing == sorted(writing) and 0 < writing[-1] <= len(json.dumps(answer))
    # Each beat a change: never the same state twice in a row.
    assert all(a != b for a, b in zip(helper.beats, helper.beats[1:]))


def test_the_counts_reach_the_page_at_most_twice_a_second(monkeypatch):
    # The real look for a stop, half a second, and a chunk every 50 ms.
    answer = {'rows': [], 'why': 'x' * 60}
    text = json.dumps(answer)
    chunks = [_chunk(arguments=text[i:i + 3], name=fill.FILL_TOOL if i == 0 else None)
              for i in range(0, len(text), 3)]
    fake = Streamed(chunks, pause=0.05)
    import time
    began = time.monotonic()
    helper = _run_streamed(monkeypatch, fake)
    took = time.monotonic() - began
    assert helper.done[0]['kind'] == 'filled'
    writing = [b for b in helper.beats if b['phase'] == 'writing']
    assert len(chunks) > 20 and len(writing) <= took * 2 + 1


def test_an_endpoint_that_will_not_stream_leaves_the_page_at_sent_until_the_result(monkeypatch, quick_polls):
    answer = {'rows': [], 'why': ''}
    fake = Streamed(_pieces(answer), refuse_stream=True)
    helper = _run_streamed(monkeypatch, fake)
    assert helper.done == [{'kind': 'filled', 'answer': json.dumps(answer)}]
    assert helper.beats == [{'phase': 'sent'}]
    assert [k.get('stream', False) for k in fake.sent] == [True, False]


def test_a_second_ask_is_its_own_phase_with_its_own_count(monkeypatch, quick_polls):
    bad = {'say': 'tx', 'set': [{'tier': 'tx', 'becomes': 'sentences'}]}
    good = {'say': 'tx', 'set': [{'tier': 't1', 'becomes': 'sentences'}]}
    fake = Streamed(_pieces(bad), _pieces(good))
    helper = _run_streamed(monkeypatch, fake, schema=TABLE)
    assert helper.done == [{'kind': 'filled', 'answer': json.dumps(good)}]
    assert _phases(helper.beats) == ['sent', 'writing', 'again']
    again = [b['chars'] for b in helper.beats if b['phase'] == 'again']
    assert again[0] == 0 and again == sorted(again)


def test_a_stop_while_the_model_writes_ends_the_request_stopped(monkeypatch, quick_polls):
    from plaid_client.services import ServiceCancelled

    class Stopping(Helper):
        def progress(self, percent, msg='', **extra):
            super().progress(percent, msg, **extra)
            if extra['phase'] == 'writing':
                raise ServiceCancelled('stopped')

    answer = {'rows': [], 'why': 'x' * 40}
    fake = Streamed(_pieces(answer))
    monkeypatch.setattr(agent.litellm, 'completion', fake)
    helper = Stopping()
    with pytest.raises(ServiceCancelled):
        _service().process_request(_request(FakeClient()), helper)
    # Asked once, and nothing told the page an answer or a failure.
    assert len(fake.sent) == 1 and helper.done == [] and helper.errors == []
