"""What a turn sends back to the model on its next request is something every
server takes: no message without content, no call whose arguments are no
object, no half character."""

import json

import pytest

from plaid_agent.core import agent
from plaid_agent.core.agent import ModelConfig, run_turn
from plaid_agent.core.garble import sendable
from test_kept_plan_failure import _Ws, _call, _kit, _resp
from test_service_flow import FakeClient, Helper, _request, _seed, _service

HALF = chr(0xD83D)


def _script(monkeypatch, *answers):
    """The model's scripted answers, and every request as its UTF-8 bytes,
    which is how a client sends it."""
    sent, left = [], list(answers)

    def completion(**kwargs):
        json.dumps(kwargs['messages'], ensure_ascii=False).encode('utf-8')
        sent.append(json.loads(json.dumps(kwargs['messages'])))
        return left.pop(0)
    monkeypatch.setattr(agent.litellm, 'completion', completion)
    return sent


def test_a_plan_kept_with_an_empty_reply_leaves_a_message_with_words(monkeypatch):
    _script(monkeypatch, _resp(calls=[_call(1, 'plan_a', '{}')]), _resp(None), _resp(None), _resp(None))
    turn = run_turn(ModelConfig(model='fake/m', stream=False), _kit(), _Ws(), 'system',
                    [{'role': 'user', 'content': 'mark every np'}])
    assert turn.messages[-1]['role'] == 'assistant'
    assert turn.messages[-1]['content'] and turn.messages[-1]['content'] in turn.text


@pytest.mark.parametrize('raw', ['"x"', '5', '["np"]', '"{\\"tag\\": \\"np\\"}"'])
def test_a_call_whose_arguments_are_no_object_is_refused_and_never_run(monkeypatch, raw):
    _script(monkeypatch, _resp(calls=[_call(1, 'plan_a', raw)]), _resp('Done.'))
    ws = _Ws()
    turn = run_turn(ModelConfig(model='fake/m', stream=False), _kit(), ws, 'system',
                    [{'role': 'user', 'content': 'hi'}])
    assert not ws.ops
    assert 'arguments were not valid JSON for this tool' in turn.messages[1]['content']


@pytest.mark.parametrize('raw', ['null', '[]', '"x"', '5'])
def test_arguments_that_are_no_object_go_back_as_one(monkeypatch, raw):
    sent = _script(monkeypatch, _resp(calls=[_call(1, 'read_a', raw)]), _resp('Done.'))
    turn = run_turn(ModelConfig(model='fake/m', stream=False), _kit(), _Ws(), 'system',
                    [{'role': 'user', 'content': 'hi'}])
    assert sent[1][-2]['tool_calls'][0]['function']['arguments'] == '{}'
    assert turn.messages[0]['tool_calls'][0]['function']['arguments'] == '{}'


def test_half_a_character_in_an_argument_breaks_neither_the_turn_nor_the_next(monkeypatch):
    client = FakeClient()
    store = _seed(client)
    svc = _service()
    svc.cfg.stream = False
    svc.cfg.reply_check = False
    sent = _script(monkeypatch, _resp(calls=[_call(1, 'read_document', '{"document": "\\ud83d"}')]),
                   _resp('No such document.'), _resp('Hello.'))
    helper = Helper()
    svc.process_request(_request(client), helper)
    assert not helper.errors and helper.done[0]['message'] == 'No such document.'
    assert '<U+D83D>' in sent[1][-1]['content']
    assert json.loads(sent[1][-2]['tool_calls'][0]['function']['arguments']) == {'document': '<U+D83D>'}
    assert HALF not in str(store.load('c1')[0]['messages'])
    again = Helper(request_id='r2')
    svc.process_request({**_request(client), 'text': 'and now?'}, again)
    assert not again.errors and again.done[0]['message'] == 'Hello.'


def test_a_conversation_already_holding_half_a_character_can_be_sent():
    messages = [{'role': 'user', 'content': 'hi'}, {'role': 'tool', 'content': f'No document "{HALF}"'},
                {'role': 'assistant', 'content': None, 'tool_calls': [
                    {'id': 'c', 'function': {'name': 'x', 'arguments': '{"a": ["\\uD83D"], "b": "\\ud83d\\ude00"}'}}]}]
    out = sendable(messages)
    assert out[1]['content'] == 'No document "<U+D83D>"'
    assert json.loads(out[2]['tool_calls'][0]['function']['arguments']) == {'a': ['<U+D83D>'], 'b': '\U0001F600'}
    assert out[0] is messages[0], 'a message with none is sent as it is'
    assert HALF in messages[1]['content'], 'the record itself is not changed'
