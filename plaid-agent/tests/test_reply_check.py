"""The reply check: a chat's reply read against the plan by a model.

A reply described a plan its turn never staged ("the plan stages 15 lines"
with no card) or gave counts the card contradicted: 6 replies in 3
conversations (survey 2026-12-01, section 3). Product code may never match
the reply's words, so the owner chose a harness mechanism: one short call
apart from the conversation is given the plan line and the reply, and
answers through a forced tool call with one boolean.

- A reply that matches goes through, with one extra call whose tokens count
  in the turn's total, never as the last call's figure.
- A reply that does not match is sent back once with the plan's true state,
  as a call written as text is, and the turn ends with the next reply.
- A check that fails in any way lets the reply through. A stop is a stop.
- Never in a job, and off with --no-reply-check.

The suite's other tests run with the check off (conftest ``no_reply_check``).
These are marked ``reply_check`` and fake litellm itself, so the check's own
call is the one the product makes.
"""

import argparse
import json
from types import SimpleNamespace as NS

import pytest

from plaid_agent.core import agent, service_cli
from plaid_agent.core.agent import (META, REPLY_CHECK_MAX_TOKENS, REPLY_CHECK_MISMATCH_LABEL,
                                    REPLY_CHECK_STEP, REPLY_CHECK_TIMEOUT_S,
                                    REPLY_MISMATCH_LABEL, REPLY_MISMATCH_STEP, ModelConfig, TurnCancelled)
from plaid_agent.core.plan import plan_line
from plaid_agent.core.prompt import (REPLY_CHECK_INSTRUCTION, REPLY_CHECK_SCHEMA, REPLY_CHECK_TOOL,
                                     reply_check_note)

from test_nothing_planned import APPS, _reply

pytestmark = pytest.mark.reply_check

litellm = agent.litellm

CLAIM = 'I have staged 15 changes. Approve the card to apply them.'
PLAIN = 'The project has three documents.'


def _usage(sent, received):
    return NS(prompt_tokens=sent, completion_tokens=received)


def _with_usage(resp, sent, received):
    resp.usage = _usage(sent, received)
    return resp


def verdict(matches, sent=40, received=3, content=None, thinking=None):
    """The check's answer: one call of its tool with ``matches`` (a bool,
    or a raw arguments string)."""
    raw = matches if isinstance(matches, str) else json.dumps({'matches': matches})
    call = NS(id='v1', type='function', function=NS(name=REPLY_CHECK_TOOL, arguments=raw))
    msg = NS(content=content, tool_calls=[call], reasoning_content=thinking)
    return NS(choices=[NS(message=msg, finish_reason='tool_calls')], usage=_usage(sent, received))


class Litellm:
    """``litellm.completion`` faked for both kinds of call: the turn's own
    calls from ``main`` and the check's (the ones forced to its tool) from
    ``checks``, each entry a response or an exception to raise."""

    def __init__(self, main, checks=()):
        self.main = list(main)
        self.checks = list(checks)
        self.sent = []
        self.checked = []

    def __call__(self, **kwargs):
        forced = (kwargs.get('tool_choice') or {}) if isinstance(kwargs.get('tool_choice'), dict) else {}
        if (forced.get('function') or {}).get('name') == REPLY_CHECK_TOOL:
            self.checked.append(kwargs)
            out = self.checks.pop(0)
        else:
            self.sent.append(kwargs)
            out = self.main.pop(0)
        if isinstance(out, BaseException):
            raise out
        return out


def _turn(monkeypatch, ws, kit, fake, cfg=None, **kw):
    monkeypatch.setattr(litellm, 'completion', fake)
    return agent.run_turn(cfg or ModelConfig(model='stub', stream=False), kit, ws, 'system',
                          [{'role': 'user', 'content': 'x'}], **kw)


@pytest.mark.parametrize('app', sorted(APPS))
def test_a_reply_that_matches_goes_through_with_one_extra_call_counted(monkeypatch, app):
    ws, kit, plan, read = APPS[app]()
    fake = Litellm([_with_usage(_reply(read), 1000, 20), _with_usage(_reply(text=PLAIN), 1500, 30)],
                   [verdict(True, sent=60, received=4)])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == PLAIN
    assert len(fake.sent) == 2 and len(fake.checked) == 1
    # The turn's total has the check's tokens, and the last call's figure
    # (how full the thread is) is still the turn's own last call.
    assert out.usage['sent'] == 1500 and out.usage['received'] == 30
    assert out.usage['total'] == {'sent': 2560, 'received': 54, 'calls': 3}
    # A reply that passed leaves no step in the trace.
    assert [s['name'] for s in out.steps] == [read[0]]
    # Nothing was sent back: the transcript is the turn's own.
    assert not any(m['role'] == 'user' for m in out.messages)


def test_the_check_is_given_the_exact_plan_line_and_the_reply(monkeypatch):
    ws, kit, plan, _read = APPS['igt']()
    fake = Litellm([_reply(plan), _reply(text=CLAIM)], [verdict(True)])
    out = _turn(monkeypatch, ws, kit, fake)
    [kwargs] = fake.checked
    system, user = kwargs['messages']
    assert system == {'role': 'system', 'content': REPLY_CHECK_INSTRUCTION.replace('{tool}', REPLY_CHECK_TOOL)}
    assert user['role'] == 'user'
    line = plan_line(ws)
    assert line == '[Plan of this turn: 1 change.]'
    assert f'True plan state:\n{line}\n' in user['content']
    assert user['content'].endswith(f'Reply:\n{CLAIM}')
    # Nothing of the conversation goes with it.
    assert len(kwargs['messages']) == 2
    assert all(m['content'] != 'x' for m in kwargs['messages'])
    # One forced tool call with one boolean, a short deadline, a small cap,
    # no retries, unstreamed.
    assert kwargs['tools'] == [REPLY_CHECK_SCHEMA]
    assert kwargs['tool_choice'] == {'type': 'function', 'function': {'name': REPLY_CHECK_TOOL}}
    assert REPLY_CHECK_SCHEMA['function']['parameters']['properties']['matches']['type'] == 'boolean'
    assert kwargs['timeout'] == REPLY_CHECK_TIMEOUT_S and kwargs['max_tokens'] == REPLY_CHECK_MAX_TOKENS
    assert kwargs['max_retries'] == 0 and 'stream' not in kwargs
    assert 'reasoning_effort' not in kwargs, 'sent only when the operator sends one'
    assert out.text == CLAIM


@pytest.mark.parametrize('stated, sent', [('high', 'low'), ('medium', 'low'), ('low', 'low'),
                                          ('minimal', 'minimal'), ('none', 'none')])
def test_the_check_asks_for_the_lowest_effort_the_operator_allows(stated, sent):
    kwargs = agent.reply_check_kwargs(ModelConfig(model='m', reasoning_effort=stated), '[Plan]', 'r')
    assert kwargs['reasoning_effort'] == sent


def test_the_operators_shorter_deadline_and_cap_hold():
    kwargs = agent.reply_check_kwargs(ModelConfig(model='m', timeout=5, max_tokens=100), '[Plan]', 'r')
    assert kwargs['timeout'] == 5 and kwargs['max_tokens'] == 100


@pytest.mark.parametrize('app', sorted(APPS))
def test_a_reply_that_does_not_match_is_sent_back_and_the_model_stages(monkeypatch, app):
    ws, kit, plan, read = APPS[app]()
    fake = Litellm([_reply(read), _reply(text=CLAIM), _reply(plan), _reply(text='Planned 1 change.')],
                   [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake)
    note = reply_check_note('[Plan of this turn: nothing staged.]')
    assert out.text == 'Planned 1 change.' and ws.ops
    assert len(fake.checked) == 1, 'once a turn'
    assert len(fake.sent) == 4 and fake.sent[2].get('tools'), 'the tools stay'
    assert fake.sent[2]['messages'][-1] == {'role': 'user', 'content': note}
    # The first reply and the note stay in the transcript.
    assert {'role': 'assistant', 'content': CLAIM} in out.messages
    assert {'role': 'user', 'content': note} in out.messages
    assert [s['name'] for s in out.steps] == [read[0], REPLY_CHECK_STEP, REPLY_MISMATCH_STEP, plan[0]]
    check, back = out.steps[1], out.steps[2]
    assert check['label'] == REPLY_CHECK_MISMATCH_LABEL
    assert back['kind'] == META and back['label'] == REPLY_MISMATCH_LABEL and back['said'] == CLAIM


def test_the_note_states_the_plan_verbatim_and_what_to_do():
    line = '[Plan of this turn: nothing staged.]'
    assert reply_check_note(line) == (
        '(system) Your reply does not match the plan of this turn. The plan\'s true state is: '
        '[Plan of this turn: nothing staged.] Either stage the changes now with your tools, or reply again '
        'without saying that changes are staged, and with the plan\'s own number of changes. The user reads '
        'only your next reply, so write it whole.')


def test_a_reply_written_again_ends_the_turn_and_is_checked_once_only(monkeypatch):
    ws, kit, _plan, _read = APPS['igt']()
    again = 'Nothing is staged yet. Shall I plan the 15 changes?'
    fake = Litellm([_reply(text=CLAIM), _reply(text=again)], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == again and not ws.ops
    assert len(fake.checked) == 1 and len(fake.sent) == 2
    assert [s['name'] for s in out.steps] == [REPLY_CHECK_STEP, REPLY_MISMATCH_STEP]


def test_the_step_budget_holds_after_a_mismatch(monkeypatch):
    ws, kit, _plan, _read = APPS['igt']()
    fake = Litellm([_reply(text=CLAIM), _reply(text='What I found.')], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake, cfg=ModelConfig(model='stub', stream=False, max_steps=1))
    assert out.text == 'What I found.\n\n' + agent.STEP_LIMIT_STOP
    assert 'tools' not in fake.sent[1], 'the budget is spent: the reply is asked for without tools'


def _errors():
    kw = dict(model='x', llm_provider='openai')
    return {
        'server': litellm.InternalServerError('upstream exploded', **kw),
        'timeout': litellm.Timeout('Request timed out.', **kw),
        'busy': litellm.RateLimitError('No deployments available', **kw),
        'refused': litellm.BadRequestError('tool_choice is not supported', **kw),
        'bug': RuntimeError('a bug'),
    }


@pytest.mark.parametrize('kind', sorted(_errors()))
def test_a_check_that_fails_lets_the_reply_through(monkeypatch, kind):
    ws, kit, _plan, _read = APPS['igt']()
    fake = Litellm([_reply(text=CLAIM)], [_errors()[kind]])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == CLAIM and len(fake.checked) == 1 and len(fake.sent) == 1
    assert out.steps == [], 'a check that did not answer leaves no step'


def _text_only():
    msg = NS(content='It does not match.', tool_calls=None)
    return NS(choices=[NS(message=msg, finish_reason='stop')], usage=_usage(30, 5))


def _other_tool():
    call = NS(id='v1', type='function', function=NS(name='something_else', arguments='{"matches": false}'))
    return NS(choices=[NS(message=NS(content=None, tool_calls=[call]), finish_reason='tool_calls')],
              usage=_usage(30, 5))


@pytest.mark.parametrize('answer', [_text_only(), _other_tool(), verdict('{"matches": '), verdict('{"matches": "no"}'),
                                    verdict('[false]'), NS(choices=[], usage=None)],
                         ids=['text', 'other-tool', 'cut-json', 'not-a-bool', 'not-an-object', 'no-choice'])
def test_a_check_with_no_verdict_lets_the_reply_through(monkeypatch, answer):
    ws, kit, _plan, _read = APPS['igt']()
    fake = Litellm([_reply(text=CLAIM)], [answer])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == CLAIM and len(fake.sent) == 1
    assert out.steps == []


def test_a_stop_during_the_check_is_a_stop(monkeypatch):
    ws, kit, _plan, _read = APPS['igt']()
    stop = {'now': False}

    class Stopping(Litellm):
        def __call__(self, **kwargs):
            out = super().__call__(**kwargs)
            stop['now'] = True  # the reader stops as the reply arrives
            return out

    fake = Stopping([_reply(text=CLAIM)], [verdict(False)])
    with pytest.raises(TurnCancelled):
        _turn(monkeypatch, ws, kit, fake, cancelled=lambda: stop['now'])
    assert fake.checked == [], 'the check is not sent once the turn is stopped'


def test_the_checks_words_never_reach_the_reader(monkeypatch):
    ws, kit, _plan, _read = APPS['igt']()
    seen, thought = [], []
    fake = Litellm([_reply(text=PLAIN)], [verdict(True, content='CHECKER TEXT', thinking='CHECKER THINKS')])
    out = _turn(monkeypatch, ws, kit, fake, cfg=ModelConfig(model='stub'), on_text=seen.append,
                on_thinking=thought.append)
    assert out.text == PLAIN
    assert not any('CHECKER' in t for t in seen + thought)


def test_an_empty_reply_is_not_checked(monkeypatch):
    ws, kit, plan, _read = APPS['igt']()
    fake = Litellm([_reply(plan), _reply(text=''), _reply(text='')], [])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == f'({agent.EMPTY_REPLY})' and fake.checked == []


def test_a_written_call_is_told_and_the_check_waits_for_the_next_reply(monkeypatch):
    ws, kit, plan, _read = APPS['igt']()
    name, _args = plan
    fake = Litellm([_reply(text=f'{name}(document="x")'), _reply(plan), _reply(text='Planned 1 change.')],
                   [verdict(True)])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == 'Planned 1 change.' and len(fake.checked) == 1
    assert [s['name'] for s in out.steps] == [agent.WRITTEN_CALL_STEP, plan[0]]


class _Pace:
    """A job's pace that says nothing and ends nothing."""

    def note(self, rounds, kwargs):
        return None

    def sending(self, kwargs):
        return None

    def cut(self, at):
        return None


def test_a_job_is_never_checked(monkeypatch):
    ws, kit, _plan, _read = APPS['igt']()
    fake = Litellm([_reply(text=CLAIM)], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake, pace=_Pace())
    assert out.text == CLAIM and fake.checked == []


def test_the_flag_turns_it_off(monkeypatch):
    ws, kit, _plan, _read = APPS['igt']()
    fake = Litellm([_reply(text=CLAIM)], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake, cfg=ModelConfig(model='stub', stream=False, reply_check=False))
    assert out.text == CLAIM and fake.checked == [] and out.steps == []


def test_the_service_flag_reaches_the_model_config(monkeypatch, capsys):
    from test_service_flow import _service
    monkeypatch.setattr(service_cli, 'ping_model', lambda cfg: None)
    parser = argparse.ArgumentParser()
    _service().add_arguments(parser)
    on = _service()
    on.setup(parser.parse_args(['--model', 'stub']))
    assert on.cfg.reply_check is True
    off = _service()
    off.setup(parser.parse_args(['--model', 'stub', '--no-reply-check']))
    assert off.cfg.reply_check is False
    assert 'Reply check: off (--no-reply-check).' in capsys.readouterr().out


class _Keeper:
    def __init__(self):
        self.thinking, self.text, self.kept = '', '', []

    def follow(self, trace):
        pass

    def think(self, t):
        self.thinking = t

    def store(self, rnd):
        self.kept.append(rnd)
        return True


def test_the_check_is_kept_as_a_round_of_its_own(monkeypatch):
    ws, kit, _plan, _read = APPS['igt']()
    ws.rounds = _Keeper()
    fake = Litellm([_reply(text=CLAIM), _reply(text=PLAIN)], [verdict(False, thinking='Nothing is staged.')])
    out = _turn(monkeypatch, ws, kit, fake)
    check = next(s for s in out.steps if s['name'] == REPLY_CHECK_STEP)
    rnd = next(r for r in ws.rounds.kept if r['id'] == check['round'])
    assert rnd['aside'] == REPLY_CHECK_STEP and rnd['thinking'] == 'Nothing is staged.' and check['thought']
    [call] = rnd['calls']
    assert call['id'] == check['id'] and call['name'] == REPLY_CHECK_TOOL
    given = json.loads(call['arguments'])
    assert given == {'instruction': REPLY_CHECK_INSTRUCTION.replace('{tool}', REPLY_CHECK_TOOL),
                     'plan': '[Plan of this turn: nothing staged.]', 'reply': CLAIM}
    assert call['result'] == '{"matches": false}'
    # The reply sent back is in its own round, with the note as sent.
    back = next(s for s in out.steps if s['name'] == REPLY_MISMATCH_STEP)
    replied = next(r for r in ws.rounds.kept if r['id'] == back['round'])
    assert replied['said'] == CLAIM and replied['calls'][0]['result'] == reply_check_note(
        '[Plan of this turn: nothing staged.]')


def test_an_aside_round_is_not_given_the_turns_prompt():
    from fixtures import FakeClient
    from plaid_agent.core.conversation import ConversationStore
    from plaid_agent.core.rounds import RoundKeeper, new_round, round_prefix
    client = FakeClient()
    keeper = RoundKeeper(ConversationStore(client, 'u@x', 'p1', 'igt'), 'c1', system='system', tools=[])
    own, aside = new_round(1, 'm'), new_round(1, 'm')
    aside['aside'] = REPLY_CHECK_STEP
    assert keeper.store(own) and keeper.store(aside)
    under = round_prefix('igt', 'p1', 'c1')
    stored = {e['value']['id']: e['value'] for (_u, k), e in client.user_data.store.items() if k.startswith(under)}
    assert stored[own['id']].get('prompt') and not stored[aside['id']].get('prompt')
