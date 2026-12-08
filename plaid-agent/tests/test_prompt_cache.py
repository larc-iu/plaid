"""Prompt caching for a model whose provider is Anthropic (CLAUDECAP).

A turn's model calls each resend the whole thread. For a model litellm's own
provider resolution names Anthropic, the request is marked so the provider
reads the stable prefix (tool schemas, system note, earlier transcript) from
its cache: one mark on the last tool, one on the system note, and the
request's own top-level mark for the end of the conversation. Every other
provider's request goes out exactly as before, which these tests pin by
comparing the kwargs with those of the same turn with marking taken out.
"""

import copy
import json
from types import SimpleNamespace

import litellm
import pytest

from plaid_agent.core import agent
from plaid_agent.core.agent import ModelConfig, Spend, Toolkit, cache_marked, caches_prompts, run_turn, usage_of
from plaid_agent.core.trace import READ, Tracer

ANTHROPIC = 'anthropic/claude-plaid-test'
TOOLS = [{'type': 'function', 'function': {'name': 'read', 'description': 'Read.', 'parameters': {'type': 'object'}}},
         {'type': 'function', 'function': {'name': 'look', 'description': 'Look.', 'parameters': {'type': 'object'}}}]


def _call(i, name):
    return SimpleNamespace(id=f'c{i}', function=SimpleNamespace(name=name, arguments='{}'))


def _resp(content=None, calls=None, usage=None):
    msg = SimpleNamespace(content=content, tool_calls=calls or None)
    return SimpleNamespace(choices=[SimpleNamespace(message=msg, finish_reason='stop')], usage=usage)


def _kit():
    tracer = Tracer(kind=lambda n: READ, describe=lambda n, a: 'Looked', progress=lambda n, a: 'Working…')
    return Toolkit(tools_for=lambda ws: TOOLS, call_tool=lambda ws, n, a: f'{n} ok', tracer=tracer)


class Ws:
    def __init__(self):
        self.ops = []


def _sent(monkeypatch, model, mark=True, **cfg):
    """Every request a turn of three calls (two reads, then the reply) sent
    to ``model``, as litellm received them."""
    seen = []
    script = [_resp(calls=[_call(1, 'read')]), _resp(calls=[_call(2, 'look')]), _resp('Done.')]

    def completion(**kwargs):
        seen.append(copy.deepcopy(kwargs))
        return script[len(seen) - 1]

    monkeypatch.setattr(agent.litellm, 'completion', completion)
    if not mark:
        monkeypatch.setattr(agent, 'cache_marked', lambda cfg, kwargs: kwargs)
    run_turn(ModelConfig(model=model, stream=False, **cfg), _kit(), Ws(), 'You help.',
             [{'role': 'user', 'content': 'hi'}, {'role': 'assistant', 'content': 'Hello.'},
              {'role': 'user', 'content': 'read it'}])
    return seen


def _unmarked(value):
    """``value`` with every cache mark taken out."""
    if isinstance(value, dict):
        return {k: _unmarked(v) for k, v in value.items() if k != 'cache_control'}
    if isinstance(value, list):
        return [_unmarked(v) for v in value]
    return value


def _marks(value) -> int:
    if isinstance(value, dict):
        return ('cache_control' in value) + sum(_marks(v) for v in value.values())
    if isinstance(value, list):
        return sum(_marks(v) for v in value)
    return 0


def test_the_provider_is_litellms_own_resolution_of_the_model_string():
    assert caches_prompts(ANTHROPIC) and caches_prompts('anthropic/claude-sonnet-5-5')
    assert not caches_prompts('openai/gpt-4o')
    assert not caches_prompts('openai/claude-sonnet-5-5'), 'a name says nothing: the provider prefix decides'
    assert not caches_prompts('ollama/llama3.1')
    assert not caches_prompts('some-proxy/model-nobody-has-heard-of')


@pytest.mark.parametrize('model', ['openai/gpt-4o', 'fake/m', 'ollama/llama3.1'])
def test_another_providers_requests_are_byte_identical_to_unmarked_ones(monkeypatch, model):
    marked = _sent(monkeypatch, model, reasoning_effort='low', max_tokens=900)
    plain = _sent(monkeypatch, model, mark=False, reasoning_effort='low', max_tokens=900)
    assert len(marked) == len(plain) == 3
    assert json.dumps(marked, sort_keys=False) == json.dumps(plain, sort_keys=False)
    assert _marks(marked) == 0


def test_an_anthropic_request_carries_three_marks_and_nothing_else_differs(monkeypatch):
    marked = _sent(monkeypatch, ANTHROPIC)
    plain = _sent(monkeypatch, ANTHROPIC, mark=False)
    assert _unmarked(marked) == plain, 'the marks are the only difference'
    for kwargs in marked:
        assert kwargs['cache_control'] == {'type': 'ephemeral'}, 'the top-level mark, for the end of the thread'
        assert kwargs['messages'][0]['role'] == 'system'
        assert kwargs['messages'][0]['cache_control'] == {'type': 'ephemeral'}
        assert kwargs['tools'][-1]['cache_control'] == {'type': 'ephemeral'}
        assert all('cache_control' not in t for t in kwargs['tools'][:-1])
        assert all('cache_control' not in m for m in kwargs['messages'][1:])
        assert _marks(kwargs) == 3, 'the provider takes four at most'
    assert 'cache_control' not in TOOLS[-1], 'the shared schema is not marked in place'


def test_each_call_of_a_turn_starts_with_the_whole_request_before_it(monkeypatch):
    """A prefix match: what one call sent is the start of what the next sends,
    so the next reads it from the cache."""
    sent = _unmarked(_sent(monkeypatch, ANTHROPIC))
    for before, after in zip(sent, sent[1:]):
        assert after['tools'] == before['tools']
        assert after['messages'][:len(before['messages'])] == before['messages']


def test_a_request_with_no_tools_or_no_system_note_is_marked_where_it_can_be():
    cfg = ModelConfig(model=ANTHROPIC)
    kwargs = {'model': ANTHROPIC, 'messages': [{'role': 'user', 'content': 'hi'}]}
    out = cache_marked(cfg, kwargs)
    assert out == {**kwargs, 'cache_control': {'type': 'ephemeral'}}
    assert kwargs == {'model': ANTHROPIC, 'messages': [{'role': 'user', 'content': 'hi'}]}
    other = {'model': 'openai/gpt-4o', 'messages': []}
    assert cache_marked(ModelConfig(model='openai/gpt-4o'), other) is other


def test_litellm_puts_the_marks_where_anthropic_reads_them():
    """The installed litellm's own Anthropic transformation, without a call:
    the system note's mark on its text block, the last tool's on the tool, and
    the top-level mark passed through for automatic caching."""
    from litellm.llms.anthropic.chat.transformation import AnthropicConfig
    from litellm.utils import get_optional_params
    cfg = ModelConfig(model=ANTHROPIC)
    kwargs = cache_marked(cfg, {'messages': [{'role': 'system', 'content': 'You help.'},
                                             {'role': 'user', 'content': 'hi'}],
                                'tools': TOOLS})
    params = get_optional_params(model='claude-plaid-test', custom_llm_provider='anthropic', max_tokens=100,
                                 tools=kwargs['tools'], tool_choice='auto', cache_control=kwargs['cache_control'])
    body = AnthropicConfig().transform_request(model='claude-plaid-test', messages=copy.deepcopy(kwargs['messages']),
                                               optional_params=params, litellm_params={}, headers={})
    assert body['cache_control'] == {'type': 'ephemeral'}
    assert body['system'] == [{'type': 'text', 'text': 'You help.', 'cache_control': {'type': 'ephemeral'}}]
    assert [t.get('cache_control') for t in body['tools']] == [None, {'type': 'ephemeral'}]


def test_cache_counts_are_kept_beside_the_others_and_only_when_named():
    usage = litellm.Usage(prompt_tokens=1000, completion_tokens=50, total_tokens=1050,
                          cache_read_input_tokens=600, cache_creation_input_tokens=200)
    assert usage_of(SimpleNamespace(usage=usage)) == {'sent': 1000, 'received': 50, 'cache_read': 600,
                                                      'cache_write': 200}
    plain = litellm.Usage(prompt_tokens=1000, completion_tokens=50, total_tokens=1050)
    assert usage_of(SimpleNamespace(usage=plain)) == {'sent': 1000, 'received': 50}
    old = SimpleNamespace(prompt_tokens=10, completion_tokens=2)
    assert usage_of(SimpleNamespace(usage=old)) == {'sent': 10, 'received': 2}


def test_a_turns_total_adds_up_the_cache_counts_and_keeps_its_shape():
    spend = Spend()
    spend.add(SimpleNamespace(usage=litellm.Usage(prompt_tokens=1000, completion_tokens=50, total_tokens=1050,
                                                  cache_creation_input_tokens=900)))
    spend.add(SimpleNamespace(usage=litellm.Usage(prompt_tokens=1100, completion_tokens=40, total_tokens=1140,
                                                  cache_read_input_tokens=900, cache_creation_input_tokens=150)))
    assert spend.usage() == {'sent': 1100, 'received': 40, 'cache_read': 900, 'cache_write': 150,
                             'total': {'sent': 2100, 'received': 90, 'calls': 2, 'cache_read': 900,
                                       'cache_write': 1050}}
    plain = Spend()
    plain.add(SimpleNamespace(usage=SimpleNamespace(prompt_tokens=10, completion_tokens=2)))
    assert plain.usage() == {'sent': 10, 'received': 2, 'total': {'sent': 10, 'received': 2, 'calls': 1}}
