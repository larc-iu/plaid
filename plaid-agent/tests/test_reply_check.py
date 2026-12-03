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
- A check that fails in any way lets the reply through, and so does a stop
  while it is under way: the reply was whole.
- A reply with no step left after it is not checked: the model could not act
  on the note.
- The call after a send-back that fails or comes back empty, with nothing
  planned, leaves the reply that was sent back as the turn's.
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
from plaid_agent.core.agent import (META, REPLY_CHECK_MAX_TOKENS, REPLY_CHECK_TIMEOUT_S,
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


def test_the_checks_tokens_count_when_the_turns_own_calls_report_none(monkeypatch):
    """REV-REPLY N4: the check's counts were dropped from the record when
    the turn's own calls reported nothing. The total keeps them, marked
    partial, and no fullness figure is made up."""
    ws, kit, plan, read = APPS['igt']()
    fake = Litellm([_reply(read), _reply(text=PLAIN)], [verdict(True, sent=60, received=4)])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == PLAIN
    assert out.usage == {'total': {'sent': 60, 'received': 4, 'calls': 1, 'partial': True}}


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
    # One step for the check and its note, in the reply's own round.
    assert [s['name'] for s in out.steps] == [read[0], REPLY_MISMATCH_STEP, plan[0]]
    back = out.steps[1]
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
    assert [s['name'] for s in out.steps] == [REPLY_MISMATCH_STEP]


def _no_user_twice(messages):
    roles = [m['role'] for m in messages]
    return all(not (a == b == 'user') for a, b in zip(roles, roles[1:]))


def test_a_reply_with_no_step_left_after_it_is_not_checked(monkeypatch):
    """A note sent back with the budget spent would come with no tools,
    and could not be acted on: the reply goes through (REV-REPLY S1)."""
    ws, kit, _plan, _read = APPS['igt']()
    fake = Litellm([_reply(text=CLAIM)], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake, cfg=ModelConfig(model='stub', stream=False, max_steps=1))
    assert out.text == CLAIM and fake.checked == [] and len(fake.sent) == 1


def test_a_note_sent_back_at_the_budget_is_joined_by_the_budget_line_not_followed(monkeypatch):
    """A call written as text, told at the last step: the budget's line
    joins the note in one user message, since some chat templates refuse two
    in a row (REV-REPLY S1)."""
    ws, kit, plan, _read = APPS['igt']()
    name, _args = plan
    fake = Litellm([_reply(text=f'{name}(document="x")'), _reply(text='What I found.')])
    out = _turn(monkeypatch, ws, kit, fake, cfg=ModelConfig(model='stub', stream=False, max_steps=1))
    assert out.text == 'What I found.\n\n' + agent.STEP_LIMIT_STOP
    sent = fake.sent[1]['messages']
    assert 'tools' not in fake.sent[1] and _no_user_twice(sent)
    assert sent[-1]['content'].startswith('(system) Your reply wrote a ')
    assert sent[-1]['content'].endswith('\n\n(system) You have used the tool budget for this turn. Reply now with '
                                        'what you found and what remains to do.')
    # The budget's line never enters the transcript, the note does as it was.
    assert out.messages[-2]['content'] == sent[-1]['content'].split('\n\n(system) You have used')[0]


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


def test_a_stop_as_the_reply_arrives_lets_it_through_unchecked(monkeypatch):
    ws, kit, _plan, _read = APPS['igt']()
    stop = {'now': False}

    class Stopping(Litellm):
        def __call__(self, **kwargs):
            out = super().__call__(**kwargs)
            stop['now'] = True  # the reader stops as the reply arrives
            return out

    fake = Stopping([_reply(text=CLAIM)], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake, cancelled=lambda: stop['now'])
    assert out.text == CLAIM and out.steps == []
    assert fake.checked == [], 'the check is not sent once the turn is stopped'


@pytest.mark.parametrize('stream', [False, True], ids=['unstreamed', 'streamed'])
def test_a_stop_while_the_check_is_under_way_lets_the_whole_reply_through(monkeypatch, stream):
    """The reply was whole when the check began, and a stop asks for the
    turn to end now, which it does with that reply (REV-REPLY S2)."""
    import time
    from test_agent import _real_chunk
    monkeypatch.setattr(agent, 'STREAM_INTERVAL_S', 0)
    monkeypatch.setattr(agent, 'STOP_POLL_S', 0.05)
    ws, kit, _plan, _read = APPS['igt']()
    stop = {'now': False}

    class Stopping(Litellm):
        def __call__(self, **kwargs):
            if kwargs.get('tool_choice') not in (None, 'auto'):
                stop['now'] = True
                time.sleep(0.3)
            return super().__call__(**kwargs)

    reply = iter([_real_chunk(content=CLAIM)]) if stream else _reply(text=CLAIM)
    seen = []
    fake = Stopping([reply], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake, cfg=ModelConfig(model='stub', stream=stream),
                cancelled=lambda: stop['now'], on_text=seen.append)
    assert out.text == CLAIM and out.steps == [] and len(fake.sent) == 1
    if stream:
        assert seen[-1] == CLAIM, 'the reader watched it arrive'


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


def test_the_check_is_kept_in_the_reply_round_whose_first_step_holds_the_question(monkeypatch):
    """A turn whose first call was the reply: its one step's round is the
    turn's first, with the question as received, and its call holds what the
    check was given and the note sent back. The panel reads the question and
    the instructions from the first step's round (REV-REPLY M1)."""
    ws, kit, _plan, _read = APPS['igt']()
    ws.rounds = _Keeper()
    fake = Litellm([_reply(text=CLAIM), _reply(text=PLAIN)], [verdict(False, thinking='Nothing is staged.')])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == PLAIN
    [back] = out.steps
    assert back['name'] == REPLY_MISMATCH_STEP and back['said'] == CLAIM
    first = next(r for r in ws.rounds.kept if r['id'] == back['round'])
    assert first['n'] == 1 and first['asked'] == 'x' and first['said'] == CLAIM
    assert 'aside' not in first
    [call] = first['calls']
    assert call['id'] == back['id'] and call['name'] == REPLY_MISMATCH_STEP
    given = json.loads(call['arguments'])
    assert given == {'instruction': REPLY_CHECK_INSTRUCTION.replace('{tool}', REPLY_CHECK_TOOL),
                     'plan': '[Plan of this turn: nothing staged.]', 'reply': CLAIM}
    # What the check answered, then the note, and its reasoning beside them:
    # model output is kept, as all of it is (REV2-CORE S1). The round's own
    # reasoning stays the reply's.
    assert call['result'] == '{"matches": false}\n\n' + reply_check_note('[Plan of this turn: nothing staged.]')
    assert call['thinking'] == 'Nothing is staged.' and 'thinking' not in first
    # One stored round a call: none of the check's own.
    assert [r['n'] for r in ws.rounds.kept] == sorted({r['n'] for r in ws.rounds.kept})


def test_the_checks_own_text_is_kept_with_its_call(monkeypatch):
    ws, kit, _plan, _read = APPS['igt']()
    ws.rounds = _Keeper()
    fake = Litellm([_reply(text=CLAIM), _reply(text=PLAIN)], [verdict(False, content='Nothing is on the card.')])
    out = _turn(monkeypatch, ws, kit, fake)
    [call] = next(r for r in ws.rounds.kept if r['id'] == out.steps[0]['round'])['calls']
    assert call['said'] == 'Nothing is on the card.' and 'thinking' not in call


def test_a_stop_landing_as_the_check_answers_lets_the_reply_through(monkeypatch):
    """A stop seen only once the check has said "does not match": the reply
    goes through, as with a stop while the check is under way (REV2-CORE N3)."""
    ws, kit, _plan, _read = APPS['igt']()
    stop = {'now': False}

    class Stopping(Litellm):
        def __call__(self, **kwargs):
            if kwargs.get('tool_choice') not in (None, 'auto'):
                stop['now'] = True
            return super().__call__(**kwargs)

    monkeypatch.setattr(agent, 'STOP_POLL_S', 60.0)  # the check's own wait never sees it
    fake = Stopping([_reply(text=CLAIM)], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake, cancelled=lambda: stop['now'])
    assert out.text == CLAIM and out.steps == [] and len(fake.sent) == 1 and len(fake.checked) == 1


def test_a_written_call_note_keeps_an_empty_input(monkeypatch):
    """The other note sent back keeps its call's input as it was."""
    ws, kit, plan, _read = APPS['igt']()
    ws.rounds = _Keeper()
    name, _args = plan
    fake = Litellm([_reply(text=f'{name}(document="x")'), _reply(text=PLAIN)])
    out = _turn(monkeypatch, ws, kit, fake, cfg=ModelConfig(model='stub', stream=False, reply_check=False))
    [back] = out.steps
    [call] = next(r for r in ws.rounds.kept if r['id'] == back['round'])['calls']
    assert call['arguments'] == '{}'


def test_an_empty_reply_after_a_send_back_is_asked_for_in_one_user_message(monkeypatch):
    """The note and the line asking for the reply go as one user message
    (REV-REPLY S1), and a reply then written again ends the turn."""
    ws, kit, _plan, _read = APPS['igt']()
    fake = Litellm([_reply(text=CLAIM), _reply(text=''), _reply(text=PLAIN)], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == PLAIN
    sent = fake.sent[2]['messages']
    assert _no_user_twice(sent)
    assert sent[-1]['content'] == (reply_check_note('[Plan of this turn: nothing staged.]')
                                   + '\n\n(system) Your last message was empty. Reply now with your answer to '
                                   'the user.')


def test_a_send_back_answered_by_nothing_twice_leaves_the_reply_sent_back(monkeypatch):
    """Asked twice after the note and nothing came: the turn ends with the
    reply that was sent back, not as a failed turn (REV-REPLY S3)."""
    ws, kit, _plan, _read = APPS['igt']()
    fake = Litellm([_reply(text=CLAIM), _reply(text=''), _reply(text='')], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == CLAIM and out.failure is None
    # The transcript ends in the reply, as a turn's does: the note left it.
    assert out.messages[-1] == {'role': 'assistant', 'content': CLAIM}
    assert not any(m['role'] == 'user' for m in out.messages)
    assert [s['name'] for s in out.steps] == [REPLY_MISMATCH_STEP]


@pytest.mark.parametrize('where', ['next call', 'asked again'])
def test_a_failed_call_after_a_send_back_leaves_the_reply_sent_back(monkeypatch, where):
    """A good answer the check was wrong about is not made a failed turn by
    the call after it (REV-REPLY S3)."""
    ws, kit, _plan, _read = APPS['igt']()
    err = litellm.BadRequestError('bad', model='x', llm_provider='openai')
    main = [_reply(text=CLAIM), err] if where == 'next call' else [_reply(text=CLAIM), _reply(text=''), err]
    fake = Litellm(main, [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == CLAIM and out.failure is None
    assert out.messages[-1] == {'role': 'assistant', 'content': CLAIM}


def test_a_failed_call_after_a_send_back_with_a_plan_staged_keeps_the_plan(monkeypatch):
    ws, kit, plan, _read = APPS['igt']()
    err = litellm.BadRequestError('bad', model='x', llm_provider='openai')
    fake = Litellm([_reply(plan), _reply(text=CLAIM), err], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.failure is err and out.text.startswith('(') and ws.ops


def test_a_stop_after_a_send_back_is_a_stop(monkeypatch):
    ws, kit, _plan, _read = APPS['igt']()
    fake = Litellm([_reply(text=CLAIM), TurnCancelled()], [verdict(False)])
    with pytest.raises(TurnCancelled):
        _turn(monkeypatch, ws, kit, fake)


def test_a_reply_asked_for_after_an_empty_one_is_checked(monkeypatch):
    ws, kit, _plan, _read = APPS['igt']()
    fake = Litellm([_reply(text=''), _reply(text=CLAIM), _reply(text=PLAIN)], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == PLAIN and len(fake.checked) == 1 and fake.checked[0]['messages'][1]['content'].endswith(CLAIM)
    assert _no_user_twice(fake.sent[2]['messages'])


def test_the_instruction_has_rules_for_a_waiting_plan_and_a_job_card():
    """Read by the rules for this turn's changes, a true reply about a plan
    still waiting from an earlier message, or about a job, could be judged
    wrong (REV-REPLY S4)."""
    assert ('- A reply that says a plan from an earlier message still waits for approval matches when the plan '
            'state says such a plan still waits on its card.') in REPLY_CHECK_INSTRUCTION
    assert ('- When the plan state is a job card, a reply describing that job matches, whatever numbers it '
            'gives.') in REPLY_CHECK_INSTRUCTION


def test_the_check_is_given_a_waiting_plans_line_and_a_job_cards(monkeypatch):
    ws, kit, _plan, _read = APPS['igt']()
    ws.waiting = {'count': 114, 'summary': 'gloss the verbs', 'rows': []}
    fake = Litellm([_reply(text='The plan of 114 changes still waits for your approval.')], [verdict(True)])
    _turn(monkeypatch, ws, kit, fake)
    assert 'nothing staged. The plan of 114 changes' in fake.checked[0]['messages'][1]['content']
    ws, kit, _plan, _read = APPS['igt']()
    ws.job_card = {'summary': 'glosses 340 sentences'}
    fake = Litellm([_reply(text='The job glosses 340 sentences.')], [verdict(True)])
    _turn(monkeypatch, ws, kit, fake)
    assert 'True plan state:\n[Plan of this turn: a job card, glosses 340 sentences.]' in \
        fake.checked[0]['messages'][1]['content']


def test_a_check_that_timed_out_counts_its_prompt(monkeypatch):
    """The provider took the prompt, so it counts in the turn's total as a
    failed turn call does (REV-REPLY N1)."""
    ws, kit, _plan, _read = APPS['igt']()
    monkeypatch.setattr(agent, '_sent_tokens', lambda model, kwargs, *a: 77)
    fake = Litellm([_with_usage(_reply(text=PLAIN), 1000, 20)],
                   [litellm.Timeout('t', model='x', llm_provider='openai')])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == PLAIN
    assert out.usage['total'] == {'sent': 1077, 'received': 20, 'calls': 2}


def test_an_empty_reply_after_a_send_back_with_a_plan_staged_keeps_the_plan_not_the_reply(monkeypatch):
    """The reply sent back stands in for the turn's only when nothing is
    planned. With a plan staged the card is the answer, and the reply the
    check found wrong about it is not shown beside it."""
    ws, kit, plan, _read = APPS['igt']()
    fake = Litellm([_reply(plan), _reply(text=CLAIM), _reply(text=''), _reply(text='')], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == f'({agent.EMPTY_REPLY})' and ws.ops


def test_the_reply_sent_back_stands_in_only_for_the_call_right_after_it(monkeypatch):
    """After the send-back the model went on with its tools: a failure of a
    later call fails the turn as any other does. The reply sent back was
    about a turn the model has since gone on with."""
    ws, kit, _plan, read = APPS['igt']()
    err = litellm.BadRequestError('bad', model='x', llm_provider='openai')
    fake = Litellm([_reply(text=CLAIM), _reply(read), err], [verdict(False)])
    with pytest.raises(litellm.BadRequestError):
        _turn(monkeypatch, ws, kit, fake)


def test_a_failed_calls_line_kept_beside_a_plan_is_not_checked(monkeypatch):
    """The line a failed call leaves beside a kept plan is the product's
    own, not the model's words: nothing for the check to read."""
    ws, kit, plan, _read = APPS['igt']()
    err = litellm.BadRequestError('bad', model='x', llm_provider='openai')
    fake = Litellm([_reply(plan), _reply(text=''), err], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.failure is err and out.text.startswith('(') and ws.ops
    assert fake.checked == []


@pytest.mark.parametrize('kind', ['busy', 'refused', 'bug'])
def test_a_check_that_failed_before_the_provider_worked_counts_nothing(monkeypatch, kind):
    """Only a timeout counts the check's prompt (REV-REPLY N1): a refusal,
    a busy provider or a bug never had the prompt worked on."""
    ws, kit, _plan, _read = APPS['igt']()
    monkeypatch.setattr(agent, '_sent_tokens', lambda model, kwargs, *a: 77)
    fake = Litellm([_with_usage(_reply(text=PLAIN), 1000, 20)], [_errors()[kind]])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == PLAIN
    assert out.usage['total'] == {'sent': 1000, 'received': 20, 'calls': 1}


def _cut(text):
    """A call stopped at its output limit with ``text`` written."""
    return NS(choices=[NS(message=NS(content=text, tool_calls=None), finish_reason='length')], usage=None)


def test_a_later_call_cut_beside_a_kept_plan_keeps_a_round_without_the_question(monkeypatch):
    """The round kept for what a failed second call wrote is round 2, and
    the question as received stays on round 1 only."""
    ws, kit, plan, _read = APPS['igt']()
    ws.rounds = _Keeper()
    fake = Litellm([_reply(plan), _cut('Half a re')])
    out = _turn(monkeypatch, ws, kit, fake, cfg=ModelConfig(model='stub', stream=False, reply_check=False))
    assert ws.ops and out.failure is not None
    first = ws.rounds.kept[0]
    kept = next(r for r in ws.rounds.kept if r['id'] == out.reply_round)
    assert first['n'] == 1 and first['asked'] == 'x'
    assert kept['n'] == 2 and kept['said'] == 'Half a re' and 'asked' not in kept


def test_the_round_of_a_reply_sent_back_after_an_empty_one_says_only_what_both_calls_say(monkeypatch):
    """One round stands for the empty answer and the call that asked for
    the reply. Only the first reported its tokens, so the round names no
    count: a count of one call would pass for the round's."""
    ws, kit, _plan, _read = APPS['igt']()
    ws.rounds = _Keeper()
    fake = Litellm([_with_usage(_reply(text=''), 100, 5), _reply(text=CLAIM), _reply(text=PLAIN)], [verdict(False)])
    out = _turn(monkeypatch, ws, kit, fake)
    assert out.text == PLAIN
    [back] = out.steps
    rnd = next(r for r in ws.rounds.kept if r['id'] == back['round'])
    assert rnd['said'] == CLAIM and 'began' in rnd and 'usage' not in rnd


@pytest.mark.parametrize('reasoned', [False, True])
def test_the_send_back_step_says_it_holds_reasoning_only_when_the_reply_had_some(monkeypatch, reasoned):
    """The step's round holds the reply's reasoning, if the reply call gave
    any, and the step says so for the panel to open it."""
    ws, kit, _plan, _read = APPS['igt']()
    ws.rounds = _Keeper()
    first = _reply(text=CLAIM)
    first.choices[0].message.reasoning_content = 'Counting.' if reasoned else None
    fake = Litellm([first, _reply(text=PLAIN)], [verdict(False)])
    [back] = _turn(monkeypatch, ws, kit, fake).steps
    assert back.get('thought', False) is reasoned
