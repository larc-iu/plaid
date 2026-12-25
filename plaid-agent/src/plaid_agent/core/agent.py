"""The model loop: one chat turn = model call, tool calls, repeat, final text.

Provider-agnostic through litellm: ``model`` is any litellm model string
(``openai/gpt-4o``, ``anthropic/claude-...``, ``ollama/llama3``, an
OpenAI-compatible server via ``--api-base``), keys come from the usual
environment variables or ``--api-key``.

The transcript is plain OpenAI-shaped message dicts (system message excluded)
so the browser can hold it between turns and send it back. Tool calls and
results stay in it, which is what lets a later turn build on what an earlier
one read without re-reading.
"""

import json
import math
import re
import threading
from types import SimpleNamespace
import time
import traceback
from dataclasses import dataclass, field, replace
from functools import lru_cache
from typing import Any, Callable, Dict, Iterable, List, Optional

import litellm
# What passes, what a timeout is and how a call is tried again are the model
# services' own (one loop for every caller of a model). RETRIES and
# TIMEOUT_RETRIES are imported for the docstrings and tests that name them.
from plaid_client import ServiceCancelled
from plaid_client.workflows.llm import (BUSY_LINE, BUSY_WAITING, RETRIES, TIMEOUT_RETRIES,  # noqa: F401
                                        close_stream, is_busy, is_timeout, retrying, transient_errors)

from .bidi import for_model
from .garble import sendable, whole_characters
from .conversation import DROPPED, FAILED_TURN, now_iso
from .filetools import vouches
from .limits import cuts
from .prompt import REPLY_CHECK_SCHEMA, REPLY_CHECK_TOOL, reply_check_messages, reply_check_note
from .rounds import CALL_FIELDS, call_record, new_round
from .spend_cap import SPEND_CAP_LINE
from .tools import Refusal, refused
from .plan import held_changes, plan_line
from .trace import META, META_TOOLS, PLAN, Tracer, again_label, summarize_steps, trace_step

try:  # litellm raises the openai SDK's exception classes, its own included
    from openai import OpenAIError as _ProviderError
except ImportError:  # pragma: no cover - litellm depends on openai
    _ProviderError = ()

litellm.drop_params = True  # providers that lack a param get it dropped, not an error


@dataclass(frozen=True)
class Toolkit:
    """What an app lends the loop: its tools, and its words for them.

    ``tools_for(ws)`` returns the tool schemas a turn on that workspace may
    call, ``call_tool(ws, name, args)`` runs one and returns text for the
    model (every failure included, so a bad call is something the model can
    read and recover from rather than an exception up here).

    The WORKSPACE itself is the app's, and the loop asks it only one thing:
    ``ws.ops``, the changes planned so far, so progress can say when a step
    added one.
    """
    tools_for: Callable[[Any], List[Dict[str, Any]]]
    call_tool: Callable[[Any, str, Dict[str, Any]], str]
    tracer: Tracer


#: The most one model call of a turn may write when the operator states no
#: figure (--max-output-tokens), its reasoning included. A model that fell
#: into a loop was seen writing 229,501 tokens in one call, and another
#: filled its whole 262,144-token window, each for over an hour. 65,536 is
#: the most the hosted model writes in one call: people met the earlier
#: 32,768 in ordinary use (owner 2026-11-19).
DEFAULT_MAX_OUTPUT_TOKENS = 65536


#: The environment variable that turns ``ModelConfig.keep_reasoning`` on in a
#: service: the bench sets it for one arm of a run. Not a flag, so no operator
#: is offered it.
KEEP_REASONING_ENV = 'PLAID_AGENT_KEEP_REASONING'


@dataclass
class ModelConfig:
    model: str
    api_base: Optional[str] = None
    api_key: Optional[str] = None
    max_steps: int = 50
    temperature: Optional[float] = None
    # The most one model call may write, its reasoning included (the
    # operator's --max-output-tokens, else `output_cap`). A call that reaches
    # it ends the turn (`cut_line`): with no cap a model that never stops
    # writing was never stopped, since the deadline counts only silence.
    max_tokens: Optional[int] = DEFAULT_MAX_OUTPUT_TOKENS
    # Seconds one model call may take before it is abandoned (the operator's
    # --timeout, the same flag and default as the model services), None for
    # the provider's own default, which for litellm is 6000 s: long enough for
    # a request to a dead endpoint to hold a turn for over an hour.
    timeout: Optional[float] = None
    # Stream the model's text as it is written (progress events carry the
    # text so far). Off for a provider that misbehaves under streaming.
    stream: bool = True
    # Send the model's reasoning back to it on the later calls of the same
    # turn (``reasoning_content`` on its own messages), for the bench's
    # second arm (bench README, --keep-reasoning). Off by default and never
    # set by a service flag: the transcript kept between turns has none either
    # way (ruling D1). The service reads PLAID_AGENT_KEEP_REASONING=1.
    keep_reasoning: bool = False
    # How many tokens the model can be sent, as the operator stated it
    # (--context-window). None asks the model library, which knows many
    # models by name and nothing about one behind a proxy.
    context_window: Optional[int] = None
    # How hard the model should reason, in the provider's own word for it
    # (the operator's --reasoning-effort, sent as ``reasoning_effort``).
    # None sends nothing, so the provider's default holds.
    reasoning_effort: Optional[str] = None
    # Check a chat's reply against the plan the turn holds, with one short
    # model call of its own (`_run_turn`'s ``check_the_reply``, survey 2026-12-01). On unless the
    # operator turns it off (--no-reply-check). A job's turns are never
    # checked: nobody reads their replies.
    reply_check: bool = True
    # The operator's spending limit (--spend-cap, `spend_cap.SpendLedger`):
    # every call's cost is added to it, and a turn makes no model call once
    # it is reached. None, as without the flag, counts nothing.
    ledger: Optional[Any] = field(default=None, repr=False, compare=False)

    def describe(self) -> Dict[str, Any]:
        """Which model answers. The base URL stays out, as it does from the
        model services' ``describe()``: an internal endpoint is the operator's
        business, not the reader's."""
        return {'model': self.model}


def output_cap(model: str, stated: Optional[int] = None, window: Optional[int] = None) -> int:
    """The most one model call may write: the operator's figure, else
    :data:`DEFAULT_MAX_OUTPUT_TOKENS`, or less for a model litellm knows to
    write less, as a provider refuses a request that asks for more than its
    model can write. ``window`` is the operator's --context-window, half of
    which is the most a call may write unless they say otherwise: a server that
    counts the two together (vLLM) refuses every message where the cap alone
    fills it."""
    if stated:
        return stated
    try:
        info = litellm.get_model_info(model) or {}
    except Exception:  # noqa: BLE001 - an unknown model is the normal case, not an error
        info = {}
    most = info.get('max_output_tokens')
    cap = most if isinstance(most, int) and 0 < most < DEFAULT_MAX_OUTPUT_TOKENS else DEFAULT_MAX_OUTPUT_TOKENS
    return min(cap, max(1, window // 2)) if window else cap


#: What the cap line asks the reader for: one concrete narrower ask, in the
#: words the page uses for the text (survey 2026-11-17 item 1).
CUT_NEXT = 'Ask about less at a time, for example sentences 1 to 10.'


def cut_line(written: Optional[int]) -> str:
    """What the reader is told when a model call reached its output cap."""
    if not written:
        return f'The model wrote without finishing, so this turn stopped. {CUT_NEXT}'
    return f'The model wrote {written:,} tokens without finishing, so this turn stopped. {CUT_NEXT}'


PING_TIMEOUT_S = 30
# The ping's own token budget. A REASONING model spends its first tokens
# thinking, so a small budget comes back with finish_reason 'length' and no
# content at all: the ping then proves only that the provider answers, not
# that it can finish a sentence. Measured on the word "ping": gpt-oss-120b
# answers at 8 and up, glm-5.2 spends 191 tokens thinking about it and
# returns nothing until 256.
#
# An answer with no content is still accepted, because no budget is proof
# against a model that thinks for longer. This one is only large enough that
# an ordinary one gets a word out.
PING_MAX_TOKENS = 256


class ModelTooSlow(Exception):
    """The provider did not answer the startup ping inside PING_TIMEOUT_S.

    Kept apart from every other failure because it says nothing about the
    configuration: a model the operator has to wait for is not a model the
    operator has typed wrong."""
# How often the text so far is sent while the model writes. Every send is a
# request to the Plaid server that relays it to whoever is watching.
STREAM_INTERVAL_S = 0.15


# The repeat guard (`repeating`). A model that falls into a loop writes one
# short passage over and over until its output cap: glm-5.3-flash wrote "Make
# the calls first. Then reply." 1,635 times into a reply the user watched for
# minutes (PROD-LOOP, 2026-11-10). A fixed rule ends such a call: the end of
# the text (or of the reasoning), its whitespace runs read as one space, is
# one unit written REPEAT_MIN_TIMES times back to back.
#: The longest unit looked for. A loop is a sentence or two, and only the
#: last REPEAT_UNIT_MAX_CHARS * REPEAT_MIN_TIMES characters are read, so the
#: check on every chunk stays small.
REPEAT_UNIT_MAX_CHARS = 200
#: The fewest characters other than spaces a unit must have. Shorter units
#: repeat in honest output: a rule of dashes, "NOM NOM NOM", "ka-ka-ka",
#: "1, 1, 1", an empty table row.
REPEAT_UNIT_MIN_CHARS = 12
#: How many copies in a row end the call. A table or a list repeats its
#: shape, never a whole row word for word twenty times.
REPEAT_MIN_TIMES = 20
#: How much the text (or the reasoning) grows before the rule reads it again.
#: Read after every chunk it cost 0.2 to 0.3 ms of CPU a chunk, 4 to 7 s over
#: a reply of 100,000 characters in chunks of 4 (REV-PB-C). A loop runs at
#: most this much further before it is caught.
REPEAT_CHECK_CHARS = 200
_REPEAT_TAIL = REPEAT_UNIT_MAX_CHARS * REPEAT_MIN_TIMES
_SPACES = re.compile(r'\s+')

#: What the reader is told when the guard ended a call.
REPEATING_LINE = 'The model began repeating itself and was stopped.'


def repeating(text: Optional[str]) -> Optional[str]:
    """The unit the end of ``text`` repeats, by the guard's rule (see
    REPEAT_MIN_TIMES), or None. A unit that is itself a shorter unit repeated
    ("------------") is that shorter one, which is too short to count."""
    if not text:
        return None
    # Twice the tail as written, since its whitespace runs shrink to one space.
    tail = _SPACES.sub(' ', text[-2 * _REPEAT_TAIL:])
    n = len(tail)
    for p in range(1, min(REPEAT_UNIT_MAX_CHARS, n // REPEAT_MIN_TIMES) + 1):
        if tail[n - 1] != tail[n - 1 - p]:
            continue
        span = p * REPEAT_MIN_TIMES
        if tail[n - span:n - p] != tail[n - span + p:]:
            continue
        unit = tail[n - p:]
        if (unit + unit).find(unit, 1) == p and len(unit.replace(' ', '')) >= REPEAT_UNIT_MIN_CHARS:
            return unit
    return None


class Repeating(Exception):
    """Raised inside a streamed call the repeat guard ended; the call ends
    with :class:`TurnFailed` (`_complete_once`)."""


#: How litellm's own repeat guard words its error (litellm 1.102,
#: ``CustomStreamWrapper.raise_on_model_repetition``).
_LITELLM_REPEATING = 'litellm.InternalServerError: The model is repeating the same chunk = '


def litellm_repeating(e: BaseException) -> bool:
    """Whether ``e`` is litellm's own repeat guard ending a stream. After
    ``litellm.REPEATED_STREAMING_CHUNK_LIMIT`` (100) identical text chunks of
    3 or more characters in a row (a model stuck on "ka-" or a rule of
    box-drawing characters, a unit too short for :func:`repeating`), its
    stream raises an ``InternalServerError`` with that message, handed on as
    the ``original_exception`` of a ``MidStreamFallbackError``. Both are
    "service unavailable" errors, which :func:`retrying` would ask again."""
    fallback = getattr(litellm.exceptions, 'MidStreamFallbackError', ())
    inner = getattr(e, 'original_exception', None) if isinstance(e, fallback) else e
    return (isinstance(inner, litellm.InternalServerError)
            and str(getattr(inner, 'message', '')).startswith(_LITELLM_REPEATING))


def _provider_kwargs(cfg: ModelConfig) -> Dict[str, Any]:
    """What every call to this model needs: the model string, and the base and
    key when the operator gave them (else litellm reads the provider's env)."""
    # The retries are :func:`_complete`'s alone, as they are the model
    # services' (plaid_client.workflows.llm). The OpenAI SDK under litellm
    # otherwise retries a timeout, a rate limit and a server error on its own,
    # unseen by the loop, so a deadline did not say how long a call could take.
    out: Dict[str, Any] = {'model': cfg.model, 'max_retries': 0}
    if cfg.timeout:
        out['timeout'] = cfg.timeout
    if cfg.api_base:
        out['api_base'] = cfg.api_base
    if cfg.api_key:
        out['api_key'] = cfg.api_key
    if cfg.reasoning_effort:
        out['reasoning_effort'] = cfg.reasoning_effort
    return out


#: The provider prompt cache's marker, 5 minutes by default.
CACHE_MARK = {'type': 'ephemeral'}


@lru_cache(maxsize=64)
def caches_prompts(model: str) -> bool:
    """Whether a turn's requests to ``model`` are marked for the provider's
    prompt cache: a model litellm's own provider resolution names Anthropic.
    Every other provider's requests go out unmarked."""
    try:
        return litellm.get_llm_provider(model)[1] == 'anthropic'
    except Exception:  # noqa: BLE001 - a model litellm cannot place is not one it caches for
        return False


def cache_marked(cfg: ModelConfig, kwargs: Dict[str, Any]) -> Dict[str, Any]:
    """A turn's request as it is sent: for a model that caches prompts
    (`caches_prompts`), marked so the stable prefix is read from the cache
    by the next call of the turn and by the next turn within the cache's
    lifetime, and otherwise ``kwargs`` itself, unchanged.

    The provider renders the tools, then the system note, then the messages,
    and a mark caches everything before it. Three marks: on the last tool,
    which keeps the tools cached when the system note changes (a question
    asked from another document changes its focus line, and another project
    added changes its last paragraph), on the system note, and the request's
    own mark (``cache_control`` at the top level), which the provider puts on
    the last message, so each call extends the cached prefix. Nothing
    ``kwargs`` holds is changed: the tool schemas are shared."""
    if not caches_prompts(cfg.model):
        return kwargs
    out = {**kwargs, 'cache_control': dict(CACHE_MARK)}
    tools = kwargs.get('tools')
    if tools:
        out['tools'] = tools[:-1] + [{**tools[-1], 'cache_control': dict(CACHE_MARK)}]
    msgs = kwargs.get('messages') or []
    if msgs and msgs[0].get('role') == 'system':
        out['messages'] = [{**msgs[0], 'cache_control': dict(CACHE_MARK)}] + list(msgs[1:])
    return out


def missing_key(cfg: ModelConfig) -> Optional[str]:
    """The environment variables a key for ``cfg``'s model could be in, when
    there is a key to give and none was given, else None. Read once the ping
    has failed: litellm gives a missing key the class of a provider that is
    down for some providers (OpenAI, Gemini), and waiting does not heal it."""
    if cfg.api_key:
        return None
    missing = litellm.validate_environment(cfg.model).get('missing_keys') or []
    return ' or '.join(k for k in missing if k.endswith('_API_KEY')) or None


def missing_key_line(cfg: ModelConfig, names: str) -> str:
    return (f'  No provider key was given. Set {names}, or pass --api-key.'
            + (' For a server that asks for no key, pass --api-key none.' if cfg.api_base else ''))


def ping_model(cfg: ModelConfig, timeout: float = PING_TIMEOUT_S):
    """One tiny completion, before the service registers on any project.

    A typo in --model, a missing provider key, an --api-base pointing at
    nothing: each of them looks the same to a user, as a chat that fails on
    every question. The operator is watching at startup and is not watching
    then, so ask the model one question here and let the provider's own
    complaint reach the operator. Raises whatever litellm raises, except a
    timeout, which becomes :class:`ModelTooSlow` so the caller can tell a
    provider that is slow from one that is misconfigured.

    A rate limit or a provider briefly down is tried again up to
    :data:`RETRIES` more times after a jittered wait: the call sends
    ``max_retries=0``, so without this one 429 or 503 while the assistant
    starts would stop it. A busy provider is not waited for as a turn waits
    (``busy_wait=0``): the operator is watching, and a provider still busy
    after the retries raises its refusal (:func:`~plaid_client.workflows.llm.is_busy`),
    which the service starts on all the same.

    Returns the provider's answer. Each try is charged to the operator's
    spending limit (`charge_try`).
    """
    # litellm prints a banner to its issue tracker at every failed call,
    # around the line that says what failed.
    litellm.suppress_debug_info = True
    kwargs = {**_provider_kwargs(cfg), 'timeout': timeout, 'max_tokens': PING_MAX_TOKENS,
              'messages': [{'role': 'user', 'content': 'ping'}]}

    def once():
        # Each try charged to the operator's spending limit, as a turn's are.
        try:
            answer = litellm.completion(**kwargs)
        except BaseException as e:
            charge_try(cfg, kwargs, None, e)
            raise
        charge_try(cfg, kwargs, answer, None)
        return answer

    try:
        resp = retrying(once, model=cfg.model, timeout=timeout, timeout_retries=0, litellm=litellm, busy_wait=0)
    except Exception as e:
        if is_timeout(e, litellm):
            raise ModelTooSlow(str(e)) from e
        raise
    if not getattr(resp, 'choices', None):
        raise RuntimeError('the provider answered without a completion')
    return resp


def _complete(cfg: ModelConfig, kwargs: Dict[str, Any], on_text: Callable[[str], None],
              cancelled: Callable[[], bool] = lambda: False,
              on_thinking: Callable[[str], None] = lambda t: None,
              on_busy: Callable[[bool], None] = lambda waiting: None, timeout_retries: int = TIMEOUT_RETRIES,
              on_try: Callable[[], None] = lambda: None):
    """One model call, tried again as the model services try theirs
    (``plaid_client.workflows.llm.retrying``).

    A call that passes the operator's deadline is tried :data:`TIMEOUT_RETRIES`
    more times and no more: a model that did not answer in the whole window is
    down or stuck, and every try costs the reader another window. A provider
    briefly down is tried up to :data:`RETRIES` more times after a jittered
    wait. A provider that refuses the call as busy (HTTP 429) is waited for,
    up to ``BUSY_WAIT_S`` in all, with ``on_busy(True)`` as each wait begins
    and ``on_busy(False)`` as it ends. ``cancelled`` is read while the call
    waits, before every retry and during the wait, and a stop ends the call
    with :class:`TurnCancelled` at once. ``on_thinking`` receives the
    reasoning the provider streams beside the text (``reasoning_content``),
    as ``on_text`` receives the text. ``on_try()`` runs as each try after
    the first begins, once the wait before it is over, so a caller can tell
    the waits and failed tries from the try that answered."""
    def wait(delay: float) -> None:
        end = time.monotonic() + delay
        while True:
            if cancelled():
                raise TurnCancelled()
            left = end - time.monotonic()
            if left <= 0:
                return
            time.sleep(min(0.5, left))

    def again() -> None:
        on_text('')
        on_thinking('')
        on_try()

    return retrying(lambda: _watched(cfg, kwargs, on_text, cancelled, on_thinking), model=cfg.model,
                    timeout=cfg.timeout, sleep=wait, on_retry=again, litellm=litellm, on_busy=on_busy,
                    timeout_retries=timeout_retries)


#: How often a waiting model call looks for a stop, in seconds.
STOP_POLL_S = 0.5


def _watched(cfg: ModelConfig, kwargs: Dict[str, Any], on_text: Callable[[str], None],
             cancelled: Callable[[], bool], on_thinking: Callable[[str], None] = lambda t: None,
             on_delta: Optional[Callable[[Any], None]] = None):
    """One model call on a worker thread, so a stop is seen while the model
    is silent, as the model services see it (``plaid_client.workflows.llm``).
    Without this a stop waited for the call to end, up to two deadlines.

    litellm offers no way to interrupt a request in flight, so a stopped call
    is left to finish or time out on its own and its answer is dropped. A
    streamed one stops reading at its next chunk, and nothing it writes after
    the stop reaches ``on_text``.

    Every try is charged to the operator's spending limit here, where it
    ends, whatever the turn does after (`charge_try`): a stopped call too,
    once its answer arrives or its stream is closed.

    ``on_delta`` receives each streamed chunk's delta as it arrives, on the
    call's thread, and none after a stop."""
    if cancelled():
        raise TurnCancelled()
    abandoned = threading.Event()
    done = threading.Event()
    gate = threading.Lock()
    box: Dict[str, Any] = {}

    def text(t: str) -> None:
        with gate:
            if not abandoned.is_set():
                on_text(t)

    def thinking(t: str) -> None:
        with gate:
            if not abandoned.is_set():
                on_thinking(t)

    def delta(d: Any) -> None:
        with gate:
            if not abandoned.is_set() and on_delta is not None:
                on_delta(d)

    def work():
        seen: Dict[str, Any] = {}
        try:
            box['value'] = _complete_once(cfg, kwargs, text, abandoned, thinking, seen,
                                          delta if on_delta is not None else None)
        except BaseException as e:  # handed to the waiting thread as is
            box['error'] = e
        finally:
            try:
                charge_try(cfg, kwargs, box.get('value'), box.get('error'), seen.get('chunks'))
            finally:
                done.set()

    threading.Thread(target=work, name='model-call', daemon=True).start()
    while not done.wait(STOP_POLL_S):
        if cancelled():
            with gate:
                abandoned.set()
            raise TurnCancelled()
    if 'error' in box:
        raise box['error']
    return box['value']


def _billed(e: BaseException, chunks: Optional[List[Any]] = None) -> bool:
    """Whether a try that failed with ``e`` is charged: every failure but a
    request the provider answered with a refusal of its own (a 4xx status,
    a busy 429 among them), which it does not bill. A try whose stream had
    produced anything (``chunks``) is charged whatever the status, and so is
    a timeout, though litellm gives it status 408: the provider may have
    worked on the whole prompt. In doubt a try is charged, so the total
    overcounts rather than under."""
    if chunks or is_timeout(e, litellm):
        return True
    if is_busy(e, litellm) or too_long(e) or (_REFUSALS and isinstance(e, _REFUSALS)):
        return False
    status = getattr(e, 'status_code', None)
    return not (isinstance(status, int) and 400 <= status < 500)


def _streamed_output(chunks: Optional[List[Any]]) -> str:
    """What a stream had written when it ended: its text, reasoning and
    tool call pieces, joined, for the tokenizer."""
    out: List[str] = []
    for chunk in chunks or []:
        for choice in getattr(chunk, 'choices', None) or []:
            delta = getattr(choice, 'delta', None)
            for key in ('content', 'reasoning_content'):
                piece = getattr(delta, key, None)
                if isinstance(piece, str):
                    out.append(piece)
            for tc in getattr(delta, 'tool_calls', None) or []:
                fn = getattr(tc, 'function', None)
                for piece in (getattr(fn, 'name', None), getattr(fn, 'arguments', None)):
                    if isinstance(piece, str):
                        out.append(piece)
    return ''.join(out)


def _written(resp) -> str:
    """What an answer wrote: its text, reasoning and tool calls."""
    choices = getattr(resp, 'choices', None) or []
    msg = getattr(choices[0], 'message', None) if choices else None
    if msg is None:
        return ''
    calls = [[getattr(getattr(c, 'function', None), 'name', None), getattr(getattr(c, 'function', None),
                                                                            'arguments', None)]
             for c in getattr(msg, 'tool_calls', None) or []]
    return _joined(*(v if isinstance(v, str) else None
                     for v in (getattr(msg, 'reasoning_content', None), getattr(msg, 'content', None),
                               json.dumps(calls) if calls else None))) or ''


#: How much more a failed or abandoned try's prompt is charged than its
#: tokens at the input price: the cache write rate, the most a prompt
#: token costs, so the estimate errs high.
FAILED_PROMPT_FACTOR = 1.25


def _estimated(model: str, kwargs: Dict[str, Any], written: str) -> Dict[str, int]:
    """``{sent, received}`` for a try its provider gave no counts for: the
    whole prompt and what was written, by the model's tokenizer, or, should
    the tokenizer fail, by a count of characters that runs high (half the
    characters of the JSON), never zero."""
    sent = _sent_tokens(model, kwargs)
    if not sent:
        sent = len(json.dumps([kwargs.get('messages'), kwargs.get('tools')], default=str)) // 2
    try:
        received = token_counter(model)(written)
    except Exception:  # noqa: BLE001 - the fallback below counts high
        received = len(written) // 2
    return {'sent': sent, 'received': received}


def charge_try(cfg: ModelConfig, kwargs: Dict[str, Any], value: Any, error: Optional[BaseException],
               chunks: Optional[List[Any]] = None) -> None:
    """Charge one try of a model call to the operator's spending limit
    (``cfg.ledger``), where the try ends. An answer is charged by the counts
    its provider reported (`usage_of`), or, when it reported none, by the
    model's tokenizer: the whole prompt as sent and what it wrote. An answer
    cut at its output limit is an answer here, charged before the turn reads
    it. A failed or abandoned try the provider may have billed (`_billed`)
    is charged by the tokenizer: the whole prompt, at the cache write rate
    (:data:`FAILED_PROMPT_FACTOR`), and what its stream had written
    (``chunks``). A tokenizer that fails gives way to a count of characters
    (`_estimated`). Nothing here raises: a count is never a reason to fail the turn."""
    ledger = cfg.ledger
    if ledger is None:
        return
    try:
        if error is None:
            usage = usage_of(value)
            if usage is None:
                usage = _estimated(cfg.model, kwargs, _written(value))
        elif not _billed(error, chunks):
            return
        else:
            usage = _estimated(cfg.model, kwargs, _streamed_output(chunks))
            usage['sent'] = math.ceil(usage['sent'] * FAILED_PROMPT_FACTOR)
        ledger.charge(usage)
    except Exception:  # noqa: BLE001 - a count is never a reason to fail the turn
        traceback.print_exc()


def _complete_once(cfg: ModelConfig, kwargs: Dict[str, Any], on_text: Callable[[str], None],
                   abandoned: Optional[threading.Event] = None,
                   on_thinking: Callable[[str], None] = lambda t: None,
                   seen: Optional[Dict[str, Any]] = None,
                   on_delta: Optional[Callable[[Any], None]] = None):
    """One model call. Streamed when configured: the text so far goes to
    ``on_text`` at intervals and the full response is rebuilt from the
    chunks at the end (tool calls included), so the caller reads it as it
    would an unstreamed one. A provider that refuses to stream (an error
    before the first chunk) is asked again without streaming. Once
    ``abandoned`` is set a stream is closed at its next chunk.

    litellm's chunk builder joins the content pieces as they came, so two
    text runs with a tool call or a reasoning block between them would read
    as one ("segment those?Here's what I found"). The text is kept here
    instead, with a blank line at such a seam unless it already breaks.

    The reasoning a provider streams (``reasoning_content``) goes to
    ``on_thinking`` the same way, and is put on the message whole at the end,
    whichever builder put the reply together.

    A text or reasoning whose end repeats one unit (`repeating`), or
    litellm's own guard (:func:`litellm_repeating`), ends the call: the text
    so far goes to ``on_text`` and ``on_thinking`` whole, the stream is closed
    so the provider stops writing, and the call fails with
    :class:`TurnFailed` (:data:`REPEATING_LINE`), which is never tried
    again. An unstreamed call cannot be stopped this way: it ends at the
    output cap. The stream is closed on every way out of this function.

    ``seen['chunks']`` is the stream's chunks as they arrive, for the charge
    of a call that ends partway (`charge_try`). ``on_delta`` receives each
    chunk's delta as it is read, tool calls and all."""
    kwargs = {**kwargs, 'messages': sendable(kwargs['messages'])}
    if not cfg.stream:
        return litellm.completion(**kwargs)
    chunks: List[Any] = []
    if seen is not None:
        seen['chunks'] = chunks
    text = ''
    thought = ''
    seam = False  # a tool call or reasoning came after the last text piece
    last = 0.0
    last_thought = 0.0
    read_text = read_thought = 0  # how long each was when the rule last read it
    stream = None
    try:
        # The provider's own count of what it sent, the thinking included, in
        # its last chunk. A provider that has no such option has it dropped
        # (``litellm.drop_params``), not refused.
        stream = litellm.completion(**kwargs, stream=True, stream_options={'include_usage': True})
        if hasattr(stream, 'choices'):
            whole, stream = stream, None
            return whole  # a whole response (a test double, a provider that ignored stream=)
        for chunk in stream:
            if abandoned is not None and abandoned.is_set():
                raise TurnCancelled()
            chunks.append(chunk)
            choices = getattr(chunk, 'choices', None) or []
            delta = getattr(choices[0], 'delta', None) if choices else None
            if delta is not None and on_delta is not None:
                on_delta(delta)
            piece = getattr(delta, 'content', None) if delta is not None else None
            if delta is not None and any(getattr(delta, k, None) for k in _NOT_TEXT_DELTAS):
                seam = True
            reasoning = getattr(delta, 'reasoning_content', None) if delta is not None else None
            if isinstance(reasoning, str) and reasoning:
                thought += reasoning
                now = time.monotonic()
                if now - last_thought >= STREAM_INTERVAL_S:
                    last_thought = now
                    on_thinking(clean_reasoning(thought) or '')
                if len(thought) - read_thought >= REPEAT_CHECK_CHARS:
                    read_thought = len(thought)
                    unit = repeating(thought)
                    if unit is not None:
                        raise Repeating(unit)
            if piece:
                if seam and text and not text[-1].isspace() and not piece[0].isspace():
                    text += '\n\n'
                seam = False
                text += piece
                now = time.monotonic()
                if now - last >= STREAM_INTERVAL_S:
                    last = now
                    on_text(text)
                if len(text) - read_text >= REPEAT_CHECK_CHARS:
                    read_text = len(text)
                    unit = repeating(text)
                    if unit is not None:
                        raise Repeating(unit)
    except TurnCancelled:
        raise
    except Exception as e:
        if isinstance(e, Repeating):
            what = f'{REPEAT_MIN_TIMES} copies in a row of "{str(e)[:80]}"'
        elif litellm_repeating(e):
            what = f'litellm: {litellm.REPEATED_STREAMING_CHUNK_LIMIT} identical chunks in a row'
        else:
            what = None
        if what is not None:
            close_stream(stream)  # first, so the provider stops while the text is handed on
            print(f'{kwargs.get("model")}: a model call began repeating itself and was stopped ({what})')
            if thought:
                on_thinking(clean_reasoning(thought) or '')
            if text:
                on_text(text)
            raise TurnFailed(REPEATING_LINE, 'no-answer') from None
        # A timeout, a rate limit or a provider that is down is not a provider
        # that refuses to stream: asking again at once without streaming would
        # only fail the same way, and :func:`_complete` decides about retries.
        if chunks or is_timeout(e, litellm) or isinstance(e, transient_errors(litellm)) or too_long(e):
            raise
        # A call abandoned at a stop asks nothing more of the provider.
        if abandoned is not None and abandoned.is_set():
            raise TurnCancelled() from e
        return litellm.completion(**kwargs)
    finally:
        # Every way out: a stop, a reader that failed (ServiceCancelled
        # included), a provider error partway, the end of the reply. A second
        # close does nothing more.
        close_stream(stream)
    if thought:
        on_thinking(clean_reasoning(thought) or '')
    if text:
        on_text(text)
    # litellm's builder, for a model litellm knows. For one it does not (a
    # model the operator serves), each of its lookups printed litellm's
    # "Provider List" help text into the service log on every reply, so the
    # reply is put together here.
    model = str(next((getattr(c, 'model', '') for c in chunks if getattr(c, 'model', '')), '')
                or kwargs.get('model') or '')
    priced = getattr(litellm, 'model_cost', None) or {}
    if model in priced or model.split('/')[-1] in priced:
        resp = litellm.stream_chunk_builder(chunks, messages=kwargs.get('messages'))
    else:
        resp = _assembled(chunks)
    choices = getattr(resp, 'choices', None) or []
    msg = getattr(choices[0], 'message', None) if choices else None
    if text and msg is not None:
        msg.content = text
    if thought and msg is not None:
        msg.reasoning_content = thought
    return resp


def _assembled(chunks: List[Any]):
    """A streamed reply put together from its chunks, as litellm's builder
    would for the fields this module reads: the text, the tool calls (their
    pieces joined by index), the reasoning, the finish reason, and the usage
    the provider's last chunk carried."""
    text: List[str] = []
    reasoning: List[str] = []
    calls: Dict[int, Dict[str, Any]] = {}
    finish = None
    usage = None
    for chunk in chunks:
        usage = getattr(chunk, 'usage', None) or usage
        for choice in getattr(chunk, 'choices', None) or []:
            delta = getattr(choice, 'delta', None)
            if getattr(choice, 'finish_reason', None):
                finish = choice.finish_reason
            if delta is None:
                continue
            if getattr(delta, 'content', None):
                text.append(delta.content)
            if getattr(delta, 'reasoning_content', None):
                reasoning.append(delta.reasoning_content)
            for i, tc in enumerate(getattr(delta, 'tool_calls', None) or []):
                index = getattr(tc, 'index', None)
                call = calls.setdefault(index if index is not None else i,
                                        {'id': None, 'name': '', 'arguments': ''})
                call['id'] = getattr(tc, 'id', None) or call['id']
                fn = getattr(tc, 'function', None)
                if fn is not None:
                    call['name'] += getattr(fn, 'name', None) or ''
                    call['arguments'] += getattr(fn, 'arguments', None) or ''
    tool_calls = [SimpleNamespace(id=c['id'], type='function',
                                  function=SimpleNamespace(name=c['name'], arguments=c['arguments']))
                  for _i, c in sorted(calls.items())] or None
    message = SimpleNamespace(role='assistant', content=''.join(text) or None, tool_calls=tool_calls,
                              reasoning_content=''.join(reasoning) or None)
    return SimpleNamespace(choices=[SimpleNamespace(index=0, message=message,
                                                    finish_reason=finish or ('tool_calls' if tool_calls else 'stop'))],
                           usage=usage)


# Delta fields that are not the reply's text. Text on either side of one is
# two runs, not one.
_NOT_TEXT_DELTAS = ('tool_calls', 'function_call', 'reasoning_content', 'thinking_blocks')


_THINK_TAGS = re.compile(r'</?think>')


def clean_reasoning(text: Any) -> Optional[str]:
    """The reasoning as the reader is shown it: without stray ``<think>`` and
    ``</think>`` tags, which some servers send as the reasoning of a call that
    did not reason, and None when nothing else is left."""
    if not isinstance(text, str):
        return None
    return _THINK_TAGS.sub('', text).strip() or None


def _thinking_of(msg) -> Optional[str]:
    """The reasoning a provider returned beside the reply
    (``reasoning_content``), or None when it returned none. Kept in the round
    for the reader, never in the transcript the model is sent."""
    return clean_reasoning(getattr(msg, 'reasoning_content', None))


def _joined(*parts: Optional[str]) -> Optional[str]:
    return '\n\n'.join(p for p in parts if p) or None


def planned_progress(n: int) -> str:
    return f'Planned {n} change{"s" if n != 1 else ""}…'


def _message_to_dict(msg) -> Dict[str, Any]:
    """A litellm Message -> the plain dict shape we keep in the transcript.
    The reasoning is never part of it: it is not sent back to the model
    (:func:`_thinking_of` reads it for the round)."""
    out: Dict[str, Any] = {'role': 'assistant', 'content': msg.content if msg.content is not None else None}
    calls = getattr(msg, 'tool_calls', None) or []
    if calls:
        out['tool_calls'] = [{
            'id': c.id, 'type': 'function',
            'function': {'name': c.function.name, 'arguments': c.function.arguments or '{}'},
        } for c in calls]
    return out


def _clean_transcript(messages: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Keep only what the model API accepts; drop anything the UI may have
    tacked on. Tolerates a transcript that came back through the wire."""
    out = []
    for m in messages or []:
        role = m.get('role')
        if role not in ('user', 'assistant', 'tool'):
            continue
        # A settled plan's note and a tool's answer quote plan lines, read
        # without their isolates (core.bidi).
        content = m.get('content')
        d: Dict[str, Any] = {'role': role, 'content': content if role == 'assistant' else for_model(content)}
        if role == 'assistant' and m.get('tool_calls'):
            d['tool_calls'] = [{'id': c.get('id'), 'type': 'function',
                                'function': {'name': (c.get('function') or {}).get('name'),
                                             'arguments': (c.get('function') or {}).get('arguments') or '{}'}}
                               for c in m['tool_calls']]
        if role == 'tool':
            d['tool_call_id'] = m.get('tool_call_id')
            if d['content'] is None:
                d['content'] = ''
        if role == 'user' and d['content'] is None:
            d['content'] = ''
        out.append(d)
    return out


class TurnCancelled(Exception):
    """The requester asked for the turn to stop. Raised between steps or while
    a model call waits (never inside a tool), so nothing is left half done: a
    model call writes nothing."""


class TurnFailed(Exception):
    """The turn ended without an answer worth keeping. Its message is written
    for the reader, and the turn is recorded as failed (with Retry), exactly
    as a provider error would be. ``reason`` is the error item's
    (`conversation.ERROR_REASONS`), named where it is raised."""

    def __init__(self, line: str, reason: str):
        super().__init__(line)
        self.reason = reason


EMPTY_REPLY = 'The model returned an empty reply.'
#: The line of a model call that failed in a way with no line of its own
#: (`keep_the_plan`, which keeps the plan of a turn whose later call failed).
NO_ANSWER = 'The model did not answer.'
#: The line added under the reply of a turn that used its step budget.
STEP_LIMIT_STOP = '*(Stopped at the step limit.)*'
#: The line added under the reply of a turn whose same call failed, or was
#: repeated, too many times in a row (``how`` is "failed" or "was repeated").
REPEAT_STOP = '*(Stopped after the same step {how} {times} times.)*'

# How many times in a row the SAME call (same tool, same arguments) may fail
# before the turn stops. A model that repeats a refused call does not learn
# from the refusal, and every further round is a paid request that ends the
# same way.
REPEATED_FAILURES = 3

# What a plan call repeated word for word in one turn answers when it leaves
# the plan as it was: nothing is staged again, and the repeat counts toward
# the guard above. One turn was seen staging the same change seven times,
# each copy superseding the last.
ALREADY_PLANNED = ('Nothing was staged again: the same call earlier in this turn left the plan as it is now. '
                   'Do not repeat it. Plan the next change or reply to the user.')


# A reply that writes a tool call out as text instead of making it: small
# local models do this often (52 of Gemma's 137 failed bench runs, BENCH-GEMMA),
# as `set_value(...)`, `<plan_change document=...>`, `<action>set_value</action>`
# or a JSON object naming the tool. Only a tool this turn offers counts, and
# only in call syntax, so a reply naming a tool in prose is not one.
def _call_shapes(names: Iterable[str]) -> List[re.Pattern]:
    n = '|'.join(re.escape(x) for x in sorted(set(names), key=len, reverse=True) if x)
    if not n:
        return []
    return [re.compile(p) for p in (
        rf'(?<![\w.])({n})\(',
        rf'<\s*({n})(?=[\s>/])',
        rf'<(?:action|tool|tool_name|function|name)>\s*({n})\s*</',
        rf'"(?:name|tool|tool_name|function|action)"\s*:\s*"({n})"',
        # A JSON object after the name, not a pattern in an app's own query
        # syntax that a reply shows under the tool's name (`search_tool {`
        # then `pattern { ... }`).
        rf'(?m)^[ \t]*`?({n})`?[ \t]*\{{\s*"',
    )]


def _squashed(text: str) -> str:
    # Code shown is often spaced otherwise than it ran (`rows=query(...)`
    # ran, `rows = query(...)` shown), so no whitespace counts (R8A-6).
    return ''.join(text.split())


def written_call(text: Optional[str], names: Iterable[str], ran: Iterable[str] = (),
                 code: Iterable[str] = ()) -> Optional[str]:
    """The tool ``text`` writes out as a call rather than calling it, or None.
    ``names`` are the tools the turn offers.

    A call of a tool in ``ran`` (the tools whose calls went through in this
    conversation, this turn or an earlier one) is the reply restating what
    it did, not a call that did not run. A line of code that ran (``code``,
    the code of the conversation's run_code calls) is shown code, whatever
    its spacing: the sandbox's ``query(q)`` shares the query tool's name."""
    ran = set(ran)
    code = [_squashed(c) for c in code if c]
    text = text or ''
    for p in _call_shapes(names):
        for m in p.finditer(text):
            if m.group(1) in ran:
                continue
            start = text.rfind('\n', 0, m.start()) + 1
            end = text.find('\n', m.start())
            line = _squashed(text[start:end if end >= 0 else len(text)].strip(' \t`'))
            if line and any(line in c for c in code):
                continue
            return m.group(1)
    return None


def run_code_of(messages: Iterable[Dict[str, Any]]) -> List[str]:
    """The code of every run_code call in ``messages``."""
    out = []
    for m in messages:
        for c in m.get('tool_calls') or []:
            f = c.get('function') or {}
            if f.get('name') != 'run_code':
                continue
            try:
                args = json.loads(f.get('arguments') or '{}')
            except (TypeError, ValueError):
                continue
            if isinstance(args, dict) and isinstance(args.get('code'), str):
                out.append(args['code'])
    return out


def went_through(messages: Iterable[Dict[str, Any]]) -> set:
    """The tools whose calls in ``messages`` (a transcript) went through:
    answered, and not with a refusal. The transcript keeps the answer's text
    only, so an answer beginning "Error" counts as refused, and one pruned
    from the record as unknown: such a call is not counted, and a reply that
    writes it out is told it did not run (REV8-AGENT R8A-5)."""
    answered = {m.get('tool_call_id'): m.get('content') for m in messages
                if m.get('role') == 'tool'}
    out = set()
    for m in messages:
        if m.get('role') != 'assistant':
            continue
        for c in m.get('tool_calls') or []:
            text = answered.get(c.get('id'))
            name = (c.get('function') or {}).get('name')
            if name and isinstance(text, str) and text != DROPPED and not text.startswith('Error'):
                out.add(name)
    return out


#: What a chat's model is told to do after a call it wrote as text.
WRITTEN_CALL_NEXT = 'Call the tool itself now, or reply to the user without the call.'


def written_call_note(name: str, then: str = WRITTEN_CALL_NEXT) -> str:
    """What a reply that wrote ``name`` out as a call is sent back with, once
    a turn. ``then`` is what to do next: a chat's by default, the
    workspace's own where it differs (``ws.written_call_next``: a job has
    nobody to reply to)."""
    return f'(system) Your reply wrote a {name} call as text, so it did not run: nothing was done. {then}'


#: The step that note is in the trace, and its line.
WRITTEN_CALL_STEP = 'written_call'
WRITTEN_CALL_LABEL = 'Told the assistant that a tool call written as text did not run'


# The reply check. A chat's reply described a plan its turn never staged, or
# counts the card contradicted, though every tool result ends with the plan
# line (survey 2026-12-01, section 3). No product code may read the reply's
# words, so a model does: once a turn, one short call apart from the
# conversation is given the plan line and the reply (core.prompt) and
# answers through a forced tool call with one boolean. A reply it finds
# wrong is sent back once, as a call written as text is. A check that fails
# in any way lets the reply through: it may never cost the reader a turn.
#: Seconds the check may take, or the operator's own deadline when shorter.
#: The reader has watched the reply arrive and waits for this.
REPLY_CHECK_TIMEOUT_S = 20
#: The most the check may write. It answers one boolean, and a reasoning
#: model spends its first tokens thinking (see PING_MAX_TOKENS), so this
#: leaves it room to think a little and still answer.
REPLY_CHECK_MAX_TOKENS = 1024
#: The effort the check asks for when the operator sends one at all
#: (--reasoning-effort): sent only then, since a provider that was never sent
#: the word may refuse it, and a refused check checks nothing. An operator's
#: lower word is kept.
REPLY_CHECK_EFFORT = 'low'
_LOWER_EFFORTS = ('none', 'minimal', 'low')

#: The step of the note a reply that did not match is sent back with. Its
#: call holds what the check was given and, as its output, what the check
#: answered then the note, with the check's reasoning beside them: a step and
#: a round of the check's own made a turn whose first call was the reply open
#: on a round with no question in it (REV-REPLY M1).
REPLY_MISMATCH_STEP = 'reply_mismatch'
REPLY_MISMATCH_LABEL = 'Told the assistant that its reply did not match the plan'


def reply_check_kwargs(cfg: ModelConfig, plan: str, reply: str) -> Dict[str, Any]:
    """The check's one call: the model's own provider settings, with no
    retries, the check's short deadline and small output cap, the lowest
    effort the operator's configuration allows, and the one tool it must
    call."""
    kwargs = _provider_kwargs(cfg)
    kwargs['timeout'] = min(REPLY_CHECK_TIMEOUT_S, cfg.timeout) if cfg.timeout else REPLY_CHECK_TIMEOUT_S
    if cfg.reasoning_effort:
        kwargs['reasoning_effort'] = (cfg.reasoning_effort if cfg.reasoning_effort in _LOWER_EFFORTS
                                      else REPLY_CHECK_EFFORT)
    kwargs['max_tokens'] = min(REPLY_CHECK_MAX_TOKENS, cfg.max_tokens) if cfg.max_tokens else REPLY_CHECK_MAX_TOKENS
    kwargs['messages'] = reply_check_messages(plan, reply)
    kwargs['tools'] = [REPLY_CHECK_SCHEMA]
    kwargs['tool_choice'] = {'type': 'function', 'function': {'name': REPLY_CHECK_TOOL}}
    return kwargs


def _reply_check_call(cfg: ModelConfig, kwargs: Dict[str, Any], cancelled: Callable[[], bool]):
    """The check's call: once, unstreamed, so none of what it writes reaches
    the reader as the reply, and watched for a stop as every model call is
    (:func:`_watched`). Tests stand in for it."""
    return _watched(replace(cfg, stream=False), kwargs, lambda t: None, cancelled)


def reply_verdict(resp) -> tuple:
    """``(matches, arguments)`` of the check's answer: the boolean of its
    one call and the arguments as the model wrote them. ``matches`` is None
    when the answer holds no such call or its arguments are not a JSON
    object with a boolean ``matches``."""
    choices = getattr(resp, 'choices', None) or []
    msg = getattr(choices[0], 'message', None) if choices else None
    for c in getattr(msg, 'tool_calls', None) or []:
        fn = getattr(c, 'function', None)
        if getattr(fn, 'name', None) != REPLY_CHECK_TOOL:
            continue
        raw = getattr(fn, 'arguments', None)
        try:
            args = json.loads(raw or '')
        except (TypeError, ValueError):
            return None, raw
        if isinstance(args, dict) and isinstance(args.get('matches'), bool):
            return args['matches'], raw
        return None, raw
    return None, None


def named_args(ws: Any, args: Any) -> Any:
    """``args`` as a step label says them: a document the model named by its
    id named by its name, as the card names it ("in “01a0c39e-…”" read as
    an id, H17-ASSIST polish). Anything else is as the model wrote it."""
    if not isinstance(args, dict) or not hasattr(ws, 'documents'):
        return args
    keys = [k for k in ('document', 'documents') if args.get(k)]
    if not keys:
        return args
    try:
        names = {d['id']: d.get('name') or d['id'] for d in ws.documents()}
    except Exception:
        return args
    out = dict(args)
    for k in keys:
        v = out[k]
        if isinstance(v, str):
            out[k] = names.get(v, v)
        elif isinstance(v, list):
            out[k] = [names.get(x, x) if isinstance(x, str) else x for x in v]
    return out


def _holds_work(ws: Any) -> bool:
    """Whether the turn staged a plan, drafted a job card or wrote the user
    a search, each of which is the substance of the turn and outlives a failed
    model call after it (`keep_the_plan`). A card was lost this way while its
    tool's answer said it was on the reply."""
    return bool(getattr(ws, 'ops', None) or getattr(ws, 'search_cards', None)) or \
        getattr(ws, 'job_card', None) is not None


def _plan_snapshot(ws: Any) -> List[str]:
    """The plan as it stands, to tell whether a call changed it. In any order:
    a change staged again over itself may move to the end of the plan. A job
    card the turn drafted is part of it."""
    card = getattr(ws, 'job_card', None)
    return sorted(json.dumps(op, sort_keys=True, default=str) for op in getattr(ws, 'ops', None) or []) + \
        ([json.dumps(card, sort_keys=True, default=str)] if card is not None else [])


def _down_errors() -> tuple:
    """The provider failures that say the model service did not answer this
    time, by class: a rate limit, a provider briefly down or unreachable (the
    ones every model call is tried again for, `transient_errors`), a 502 from
    a gateway in front of it, and litellm's own class for a provider error it
    could not map (``litellm.APIError``, which no other litellm class
    derives from). A stream that went silent is a timeout (`is_timeout`)."""
    extra = tuple(c for c in (getattr(litellm, 'BadGatewayError', None), getattr(litellm, 'APIError', None))
                  if isinstance(c, type) and issubclass(c, Exception))
    return transient_errors(litellm) + extra


def passes_again(e: BaseException) -> bool:
    """Whether a chat's model call that failed with ``e`` after tools ran in
    its turn is tried once more (`_run_turn`'s ``ask``). A fixed list by
    class, never by the error's text: the model service did not answer
    (:func:`_down_errors`, :func:`is_busy`, :func:`is_timeout`). Never a stop
    (:class:`TurnCancelled`), never the product's own ending of a call
    (:class:`TurnFailed`: the output limit, the repeat guard, an empty reply),
    and never a request the provider refused as such (a bad request, a
    transcript too long, a refused key or content), which would be refused
    the same way again."""
    if isinstance(e, (TurnCancelled, TurnFailed)) or too_long(e):
        return False
    unmapped = getattr(litellm, 'APIError', None)
    if isinstance(unmapped, type) and type(e) is unmapped:
        # litellm's class for a status it does not map carries that status,
        # a 4xx refusal included: it passes only as a server's failure.
        status = getattr(e, 'status_code', None)
        return not isinstance(status, int) or status >= 500
    return is_busy(e, litellm) or is_timeout(e, litellm) or isinstance(e, _down_errors())


#: The trace's step for a model call tried once more (`passes_again`).
RETRY_STEP = 'model_retry'
RETRY_LABEL = 'Asked the model again: the model service did not answer'
RETRY_PROGRESS = 'Asking the model again…'

#: The line of a model service that did not answer.
SERVICE_DOWN_LINE = 'The model service did not answer.'
#: The line of a provider that refused the request itself (`_REFUSALS`).
SERVICE_REFUSED_LINE = 'The model service refused the request.'
#: The line of any other provider error.
SERVICE_FAILED_LINE = 'The model service could not answer.'

try:  # the provider's refusals of a request as such, by HTTP status (4xx); litellm's derive from these
    from openai import (AuthenticationError as _Auth, BadRequestError as _Bad, ConflictError as _Conflict,
                        NotFoundError as _NotFound, PermissionDeniedError as _Denied,
                        UnprocessableEntityError as _Unprocessable)
    _REFUSALS: tuple = (_Bad, _Auth, _Denied, _NotFound, _Conflict, _Unprocessable)
except ImportError:  # pragma: no cover - litellm depends on openai
    _REFUSALS = ()
#: What an ended turn's line adds: what the turn left, and what Retry does.
NOTHING_CHANGED = 'Nothing was changed.'
SEND_AGAIN = 'Retry to send the same message.'
#: What Retry does after a turn that kept its steps (`failed_turn_messages`):
#: the question is asked again after them (`conversation.rewind_for_retry`).
CARRY_ON = 'Retry to continue from the steps already done.'


def model_failure_line(e: BaseException, timeout: Optional[float] = None) -> Optional[str]:
    """One plain line for a failure of the model provider, or None when the
    failure is not the provider's.

    A provider's own error text is never shown: it names the library and the
    upstream ("litellm.InternalServerError: OpenAIException - ...") and can
    quote the request, the endpoint or the key it refused. The operator's log
    has the whole of it. ``timeout`` is the operator's deadline, named in the
    line the way the model services name it. A provider still busy after the
    wait for it (:func:`_complete`) says so, and when to try again."""
    if is_busy(e, litellm):
        return BUSY_LINE
    if is_timeout(e, litellm):
        return f'The model service did not answer within {timeout:g} seconds.' if timeout \
            else 'The model service did not answer in time.'
    if _ProviderError and isinstance(e, _ProviderError):
        if too_long(e):
            return TOO_LONG_LINE
        if passes_again(e):
            return SERVICE_DOWN_LINE
        return SERVICE_REFUSED_LINE if isinstance(e, _REFUSALS) else SERVICE_FAILED_LINE
    return None


def ended_line(e: BaseException, timeout: Optional[float] = None, kept: bool = False) -> Optional[str]:
    """The line of a turn that ``e`` ended with no answer, when the provider
    failed: :func:`model_failure_line`, that nothing was changed, and what
    Retry does where the model service did not answer (a busy one says when
    itself, a refused request would be refused again): it continues from the
    steps the turn kept (``kept``, :func:`failed_turn_messages`), or sends
    the same message when there are none. None when the failure is not the
    provider's."""
    line = model_failure_line(e, timeout)
    if line is None or line == TOO_LONG_LINE:
        return line
    if is_busy(e, litellm):
        # The fact before the advice: BUSY_LINE's own "Try again in a minute."
        # goes last (REV-SVA-11).
        fact, _, advice = line.partition('. ')
        return f'{fact}. {NOTHING_CHANGED} {advice}'
    if passes_again(e):
        return f'{line} {NOTHING_CHANGED} {CARRY_ON if kept else SEND_AGAIN}'
    return f'{line} {NOTHING_CHANGED}'


#: What the reader is told when a turn does not fit the model even after the
#: older tool results were dropped (`learn_window`, the loop's one retry).
TOO_LONG_LINE = 'This conversation is too long for the model. Start a new conversation.'


def too_long(e: BaseException) -> bool:
    """The provider refused the request as longer than the model takes.

    litellm tells that refusal from another bad request by the wording, and
    knows the wording of the model servers, not of a litellm proxy in front
    of one, whose refusal comes back as a plain bad request. The proxy names
    litellm's own class for it in its message, and that name is read here
    (prod, 2026-11-29: a conversation past the window was told the service
    refused it, at every message)."""
    if isinstance(e, getattr(litellm, 'ContextWindowExceededError', ())):
        return True
    return isinstance(e, getattr(litellm, 'BadRequestError', ())) and 'ContextWindowExceededError' in str(e)


# The window a provider's refusal named, per model, for this process: what a
# model behind a server litellm does not know takes, learned the first time a
# request was refused as too long (`learn_window`).
_learned: Dict[str, int] = {}
_learned_lock = threading.Lock()

# How a refusal names the window: llama-server's "the available context size
# (65536 tokens)", OpenAI's and vLLM's "maximum context length is 8192
# tokens", Anthropic's "210000 tokens > 200000 maximum", a litellm proxy's
# "Max Input Tokens=196608, Got=196945".
_NAMED_WINDOW = (re.compile(r'max input tokens\D{0,3}(\d[\d,]{2,})', re.I),
                 re.compile(r'(?:context (?:size|length|window)|context length)\D{0,30}?(\d[\d,]{2,})', re.I),
                 re.compile(r'>\s*(\d[\d,]{2,})\s*maximum', re.I))

#: The share of what was known (or sent) taken as the window when a refusal
#: names none.
UNNAMED_WINDOW_SHARE = 0.5


def _named_window(text: str) -> Optional[int]:
    for rx in _NAMED_WINDOW:
        m = rx.search(text)
        if m:
            n = int(m.group(1).replace(',', ''))
            if n > 0:
                return n
    return None


def learn_window(model: str, e: BaseException, sent: Optional[int] = None,
                 stated: Optional[int] = None) -> Optional[int]:
    """The window ``model`` takes, learned from a refusal as too long, and
    kept for this process, so the gauge and every later turn hold the
    transcript to it (`context_window`). None when nothing was learned.

    The figure the refusal names is the window. A refusal that names none
    takes a share of the window known before any refusal (``stated``, the
    operator's, or litellm's), and only when ``sent`` (what the refused
    request asked for, its output allowance included, when it could be
    counted) was under it: a refusal of more than the known window says
    nothing new, since the turn's own reads grew past it. With no window
    known nothing is learned. A share of a window learned before is never
    taken, and nothing is learned from what was sent: each unnamed refusal
    would cut the window again, for every conversation of the process, and
    a request refused for another reason (its answer allowance, say) is
    small enough to teach a window no system prompt fits in."""
    n = _named_window(str(e))
    if n is None:
        known = stated or _library_window(model)
        if not known or (sent and sent >= known):
            return None
        n = int(known * UNNAMED_WINDOW_SHARE)
    with _learned_lock:
        was = _learned.get(model)
        _learned[model] = min(was, n) if was else n
        return _learned[model]


def _sent_tokens(model: str, kwargs: Dict[str, Any], max_tokens: Optional[int] = None) -> Optional[int]:
    """What a refused request asked the window for, by the model's
    tokenizer: its messages, its tool schemas and the room it left for the
    answer. None when it cannot be counted."""
    try:
        count = token_counter(model)
        return (count(kwargs.get('messages') or []) + (count(kwargs['tools']) if kwargs.get('tools') else 0)
                + (max_tokens or 0))
    except Exception:  # noqa: BLE001 - a count is a fallback, never a reason to fail the turn
        return None


def usage_of(resp) -> Optional[Dict[str, int]]:
    """``{sent, received}`` for one model call, or None when the provider said
    nothing.

    ``sent`` is the whole prompt: system note, transcript, tool results, tool
    schemas. It is the number that decides whether the next turn fits, which is
    why it is worth keeping.

    A streamed call asks the provider for its own count (`stream_options`),
    which includes a reasoning model's thinking. A provider without that option
    has it dropped, and then a model litellm knows is counted by litellm from
    the chunks, and one it does not is unreported. Treat the figure as close
    and not exact: for "how full is this thread" that is entirely adequate, and
    it is the reason nothing here is presented to the reader as a precise
    figure.

    ``cache_read`` and ``cache_write`` are the tokens among ``sent`` the
    provider read from its prompt cache and wrote to it, when it names any
    (litellm puts Anthropic's ``cache_read_input_tokens`` and
    ``cache_creation_input_tokens`` into ``prompt_tokens`` and keeps them
    beside it). A call with none of either has neither key, so ``sent`` and
    ``received`` mean what they always did.
    """
    u = getattr(resp, 'usage', None)
    if u is None:
        return None
    sent = getattr(u, 'prompt_tokens', None)
    received = getattr(u, 'completion_tokens', None)
    if not isinstance(sent, int):
        return None
    out = {'sent': sent, 'received': received if isinstance(received, int) else 0}
    details = getattr(u, 'prompt_tokens_details', None)
    for key, names in (('cache_read', ((u, 'cache_read_input_tokens'), (details, 'cached_tokens'))),
                       ('cache_write', ((u, 'cache_creation_input_tokens'), (details, 'cache_creation_tokens')))):
        n = next((v for v in (getattr(o, a, None) for o, a in names)
                  if isinstance(v, int) and not isinstance(v, bool)), None)
        if n:
            out[key] = n
    return out


def call_usage(resp) -> Optional[Dict[str, int]]:
    """One call's counts as its round keeps them: `usage_of`'s, plus
    ``reasoning``, the tokens of thinking among those received, when the
    provider names them (the OpenAI field ``completion_tokens_details``).
    None when the provider said nothing. A separate figure from the turn's
    `Spend`, whose ``{sent, received}`` the gauge reads and keeps its shape."""
    u = usage_of(resp)
    if u is None:
        return None
    details = getattr(getattr(resp, 'usage', None), 'completion_tokens_details', None)
    reasoning = getattr(details, 'reasoning_tokens', None)
    if isinstance(reasoning, int) and not isinstance(reasoning, bool):
        u = {**u, 'reasoning': reasoning}
    return u


def _joined_calls(first: Dict[str, Any], then: Dict[str, Any]) -> Dict[str, Any]:
    """Two model calls that one round stands for (an empty answer and the
    call that asked for the reply): sent when the first was, the waits of
    both, and the counts of both added up when both were reported, since a
    count of one of them would pass for the round's. The same holds for each
    count: a reasoning count only one of them names is left out, since a
    known count and an unknown one add up to no count."""
    out: Dict[str, Any] = {}
    if 'began' in first or 'began' in then:
        out['began'] = first.get('began') or then.get('began')
    if 'waited' in first or 'waited' in then:
        out['waited'] = round(first.get('waited', 0) + then.get('waited', 0), 1)
    a, b = first.get('usage'), then.get('usage')
    if a and b:
        out['usage'] = {k: a[k] + b[k] for k in a if k in b}
        # A cache count one call does not name is none, not unknown
        # (`usage_of` leaves out a count of 0).
        for k in ('cache_read', 'cache_write'):
            if k in a or k in b:
                out['usage'][k] = a.get(k, 0) + b.get(k, 0)
    return out


def token_counter(model: str) -> Callable[[Any], int]:
    """A function giving the tokens a message, a string or any JSON value
    costs this model, by litellm's tokenizer for it (a common one for a model
    it does not know, which is close enough to budget with, never to report)."""
    def count(value: Any) -> int:
        text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
        return litellm.token_counter(model=model, text=text)
    return count


def context_window(model: str, stated: Optional[int] = None) -> Optional[int]:
    """How much this model can be sent, or None when that is not known.

    An operator can point the assistant at any model litellm can reach,
    including one behind a proxy that litellm has no record of. None means the
    caller must say the count WITHOUT a percentage: a made-up denominator would
    be worse than no denominator, because it reads as a measurement.

    ``stated`` is the operator's own figure (``--context-window``), which wins
    over litellm's: it is a fact about the deployment in front of them, where
    litellm's record is about a model of that name somewhere. Nothing else is
    tried, such as the same model under another provider's name, because that
    would be a guess.

    A window a provider's refusal named (`learn_window`) is the fact about
    the deployment as it answered, and wins when it is smaller.
    """
    with _learned_lock:
        learned = _learned.get(model)
    known = stated or _library_window(model)
    return min(learned, known) if learned and known else learned or known


def _library_window(model: str) -> Optional[int]:
    try:
        info = litellm.get_model_info(model) or {}
    except Exception:  # noqa: BLE001 - an unknown model is the normal case, not an error
        return None
    for key in ('max_input_tokens', 'max_tokens'):
        n = info.get(key)
        if isinstance(n, int) and n > 0:
            return n
    return None


@dataclass
class TurnResult:
    """One finished turn: the reply, the messages it appended to the
    transcript, and the trace of what it did (see :mod:`.trace`)."""
    text: str
    messages: List[Dict[str, Any]]
    steps: List[Dict[str, Any]]
    # What the LAST model call of the turn sent and got back, plus the window
    # it was sent into. The last call is the high-water mark: a turn's prompt
    # only grows as its tool results pile up. ``total`` is every call of the
    # turn added up, which is what the turn cost (see `Spend`).
    usage: Optional[Dict[str, Any]] = None
    # The stored round of the model call that wrote the reply, when it holds
    # something the steps' rounds do not (the question as received, on a turn
    # that called no tool, or the reasoning the reply was written with).
    reply_round: Optional[str] = None
    # That round holds the model's reasoning.
    reply_thought: bool = False
    # The turn's last model call failed after a plan was staged, and the plan
    # was kept: the failure (``text`` is its line in parentheses), and the
    # text that call had written, which the reader watched stream.
    failure: Optional[BaseException] = None
    partial: Optional[str] = None
    # An unattended turn (one with a pace) stopped because the same tool
    # call failed or was repeated REPEATED_FAILURES times: ``text`` is
    # REPEAT_STOP, never the model's (D3).
    repeat_stopped: bool = False

    @property
    def summary(self) -> str:
        return summarize_steps(self.steps)


class Spend:
    """What one turn's model calls sent and got back.

    Two figures answer two questions. The LAST call's counts are the most the
    thread has ever sent, since a turn's prompt only grows as its tool results
    accumulate, and that answers whether another turn will fit. The TOTAL over
    every call is what the turn cost: a turn of ten tool calls sends the thread
    ten times, and recording only the last call understated it about tenfold.

    A call whose provider reported nothing adds nothing, and ``total`` then
    says ``partial`` rather than passing an undercount off as the whole.

    The cache counts a provider names (``cache_read``, ``cache_write``) are
    added up in the total beside the others. The operator's spending limit
    is charged where each call ends (`charge_try`), not here.
    """

    def __init__(self):
        self.last: Optional[Dict[str, int]] = None
        self.sent = 0
        self.received = 0
        self.calls = 0
        self.unreported = 0
        self.cached: Dict[str, int] = {}

    def add(self, resp) -> None:
        self.add_usage(usage_of(resp))

    def _count(self, u: Dict[str, int]) -> None:
        self.sent += u['sent']
        self.received += u['received']
        self.calls += 1
        for key in ('cache_read', 'cache_write'):
            if u.get(key):
                self.cached[key] = self.cached.get(key, 0) + u[key]

    def add_usage(self, u: Optional[Dict[str, int]]) -> None:
        """One call's ``{sent, received}`` as its provider reported them."""
        if u is None:
            self.unreported += 1
            return
        self.last = u
        self._count(u)

    def add_aside(self, resp) -> None:
        """A call made beside the conversation (the reply check): added to
        the total, which is what the turn cost, and never taken as the last
        call's figure, which says how full the thread is and which this
        call's small prompt would understate."""
        u = usage_of(resp)
        if u is None:
            self.unreported += 1
            return
        self._count(u)

    def add_counted(self, sent: int, received: int) -> None:
        """A failed call the provider reported nothing for, counted here by
        the model's tokenizer: added to the total, which is what the turn
        cost, and not taken as the last call's figure, which the gauge shows
        as a measurement."""
        self._count({'sent': sent, 'received': received})

    def usage(self) -> Optional[Dict[str, Any]]:
        """``{sent, received, total}``: the last call of the conversation's
        own that its provider reported, and every call counted. A turn whose
        own calls reported nothing while another was counted (the reply
        check, or a failed call counted by the tokenizer) has the ``total``
        alone, since what it cost is known and how full the thread is is not
        (REV-REPLY N4). ``partial`` only when a call reported nothing, which
        the total then leaves out: a call counted by the tokenizer is in it.
        None when nothing was counted."""
        if self.calls == 0:
            return None
        total: Dict[str, Any] = {'sent': self.sent, 'received': self.received, 'calls': self.calls,
                                 **self.cached}
        if self.unreported:
            total['partial'] = True
        return {**(self.last or {}), 'total': total}


def turn_trace(e: BaseException):
    """``(steps, partial)`` of a turn that ended with ``e``: the tool calls it
    made before it failed or was stopped, and the text the model call under
    way had written, as :func:`run_turn` left them on the exception (see
    `conversation.error_item`). Empty for an exception raised anywhere
    else."""
    return list(getattr(e, 'turn_steps', None) or []), getattr(e, 'turn_partial', None) or ''


def failure_reason(e: BaseException) -> str:
    """The reason a turn that failed with ``e`` is recorded with
    (`conversation.ERROR_REASONS`): the one :class:`TurnFailed` was raised
    with, ``model`` for a failure of the model provider
    (:func:`model_failure_line` has a line for it), else ``other``."""
    if isinstance(e, TurnFailed):
        return e.reason
    return 'model' if model_failure_line(e) is not None else 'other'


def turn_messages(e: BaseException) -> List[Dict[str, Any]]:
    """The messages a turn that ended with ``e`` added to the transcript, as
    :func:`run_turn` left them on the exception: its calls and their results,
    up to the last call answered whole (:func:`answered_whole`). Empty for an
    exception raised anywhere else."""
    return list(getattr(e, 'turn_messages', None) or [])


#: What the note after a failed turn's kept steps says of what they made.
NOTHING_KEPT = 'Nothing it staged, drafted or saved was kept.'


def failed_turn_messages(e: BaseException) -> List[Dict[str, Any]]:
    """What a chat turn that failed with ``e`` leaves in the model
    transcript after its question: the calls it made and their results
    (:func:`turn_messages`) and a note that no reply followed, saying why
    when the reason is one the model can act on, each marked
    :data:`FAILED_TURN`. Nothing when the turn made no call."""
    kept = turn_messages(e)
    if not kept:
        return []
    if isinstance(e, TurnFailed) and getattr(e, 'cut_at', None):
        why = ': the model reached its output limit.'
    elif passes_again(e):
        why = ': the model service did not answer.'
    else:
        why = '.'
    # The kept results still say what the turn staged, drafted or saved
    # ("Its card is on your reply"), and a failed turn keeps none of it: a
    # plan or card kept makes the turn an answer instead (`keep_the_plan`),
    # and its saved files are discarded (core.turn). So this is true of
    # every note written (REV-SVA-2).
    note = {'role': 'user', 'content': f'(note) Your turn ended here without a reply{why} {NOTHING_KEPT}'}
    return [{**m, FAILED_TURN: True} for m in kept + [note]]


def answered_whole(new: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """``new`` up to the end of its last model message whose tool calls all
    have their results: a call with no result after it is refused by a
    provider on every later request."""
    waiting: set = set()
    whole = 0
    for i, m in enumerate(new):
        if m.get('role') == 'assistant':
            waiting = {c.get('id') for c in m.get('tool_calls') or []}
        elif m.get('role') == 'tool':
            waiting.discard(m.get('tool_call_id'))
        if not waiting:
            whole = i + 1
    return new[:whole]


def turn_reply_round(e: BaseException) -> Optional[str]:
    """The round a turn that ended with ``e`` stored for the reasoning of the
    model call under way (the reader watched it stream), or None."""
    return getattr(e, 'turn_reply_round', None)


#: Shrinks the transcript a model call was refused as too long for:
#: ``(history, new)``, the turn's earlier messages and its own so far, to a
#: shorter ``history``, or None when nothing more can go.
Shrink = Callable[[List[Dict[str, Any]], List[Dict[str, Any]]], Optional[List[Dict[str, Any]]]]


def run_turn(cfg: ModelConfig, kit: Toolkit, ws: Any, system: str, transcript: List[Dict[str, Any]],
             on_progress: Callable[[int, str], None] = lambda p, m: None,
             cancelled: Callable[[], bool] = lambda: False,
             on_text: Callable[[str], None] = lambda t: None,
             on_thinking: Optional[Callable[[str], None]] = None,
             shrink: Optional[Shrink] = None, pace: Optional[Any] = None) -> TurnResult:
    """Run one turn: model call, tool calls, repeat, final text. ``cancelled``
    is polled before every tool call and while a model call waits; once it answers
    True the turn ends with :class:`TurnCancelled`. ``on_text`` receives the
    text of the reply being written, whole each time, as it grows (and ''
    when a new model call starts). ``on_thinking`` receives the reasoning of
    the model call under way the same way (by default the round keeper's
    `RoundKeeper.think`). The reasoning is stored in the call's round
    (``thinking``) and never sent back to the model.

    Each model call is a ROUND (core/rounds.py): when ``ws.rounds`` is set
    (the service's `RoundKeeper`), each round is stored once its tool calls
    have run and before the next model call, and the steps name it.

    A turn that ends with an exception (failed, or stopped) carries the tool
    calls it made on it, for the record (:func:`turn_trace`), and stores the
    round under way when it made any. A stop seen by the client's own
    checkpoint (a progress line sent from inside a tool raises
    :class:`ServiceCancelled`, which is not an ``Exception``) carries them
    too. The reasoning the reader watched for the call under way is stored
    as a round of its own (:func:`turn_reply_round`).

    A model call the provider refuses as too long is asked once more after
    the window its refusal names is learned (`learn_window`) and ``shrink``
    (by default the workspace's, ``ws.shrink``, set by the service) dropped
    older tool results to fit it.

    ``pace`` is an unattended job's (`core.job.Pace`), None in a chat. Before
    each model call ``pace.note(rounds, kwargs)`` may raise to end the turn
    (a budget spent) or answer a line the model is sent before the call (the
    decide-now line), and ``pace.sending(kwargs)`` sees the call as it will go
    out. With a pace nobody reads the reply: the turn ends at the first
    answer with no tool calls, but for one that writes a call out as text,
    told once a turn as a chat is (with ``ws.written_call_next``), and the
    loop sends no note asking for words (an empty reply, a claimed plan, a
    call that keeps failing). A chat's turn is unchanged.

    A chat's reply is checked against the plan once a turn by one short
    model call of its own (``check_the_reply``, unless ``cfg.reply_check``
    is off), and one the check finds does not match is sent back once with
    the plan's true state, as a call written as text is."""
    trace: List[Dict[str, Any]] = []
    # ``call``: what the round of the model call last asked says of it
    # (`_run_turn`'s ``ask``), which a turn that fails or is stopped keeps.
    live: Dict[str, Any] = {'round': None, 'text': '', 'n': 1, 'call': {}}
    keeper = getattr(ws, 'rounds', None)
    if keeper is not None:
        keeper.follow(trace)
    if on_thinking is None:
        on_thinking = keeper.think if keeper is not None else (lambda t: None)
    if shrink is None:
        shrink = getattr(ws, 'shrink', None)
    try:
        return _run_turn(cfg, kit, ws, system, transcript, on_progress, cancelled, on_text, trace, live, keeper,
                         on_thinking, shrink, pace)
    except (Exception, ServiceCancelled) as e:
        rnd = live['round']
        if keeper is not None and rnd is not None and rnd['calls'] and not keeper.store(rnd):
            _unstored(trace, rnd)
        # The text of the call under way, or of a call whose tools never ran.
        partial = live['text'] or (rnd.get('said', '') if rnd is not None and not rnd['calls'] else '')
        # The reasoning of the call under way, or of a call whose tools never
        # ran, which the reader saw stream: its own round.
        reply_round = None
        thought = (rnd.get('thinking') if rnd is not None and not rnd['calls'] else None) \
            or clean_reasoning(keeper.thinking if keeper is not None else None)
        # A job's call that reached its cap: the trace says so (BRIEF SP).
        cut_at = getattr(e, 'cut_at', None) if pace is not None and isinstance(e, TurnFailed) else None
        if keeper is not None and (thought or cut_at):
            n = live['n']
            kept = new_round(n, cfg.model, _asked(_clean_transcript(transcript)) if n == 1 else None,
                             live['call'])
            if cut_at:
                kept['cut_at_tokens'] = cut_at
            if thought:
                kept['thinking'] = thought
            if partial:
                kept['said'] = partial
            if keeper.store(kept):
                reply_round = kept['id']
        try:
            e.turn_steps, e.turn_partial, e.turn_reply_round = trace, partial, reply_round
            e.turn_messages = answered_whole(live.get('new') or [])
        except AttributeError:  # an exception type that takes no attributes keeps none
            pass
        raise


def _unstored(trace: List[Dict[str, Any]], rnd: Dict[str, Any]) -> None:
    """The steps of a round the store would not take, which the panel draws
    unopenable."""
    for s in trace:
        if s.get('round') == rnd['id']:
            s['unstored'] = True


def _asked(history: List[Dict[str, Any]]) -> Optional[str]:
    """The question as the model received it: the last user message of the
    transcript it was sent."""
    for m in reversed(history):
        if m.get('role') == 'user':
            return m.get('content') if isinstance(m.get('content'), str) else json.dumps(m.get('content'))
    return None


def _run_turn(cfg, kit, ws, system, transcript, on_progress, cancelled, on_text,
              trace: List[Dict[str, Any]], live: Dict[str, Any], keeper,
              on_thinking: Callable[[str], None] = lambda t: None,
              shrink: Optional[Shrink] = None, pace: Optional[Any] = None) -> TurnResult:
    history = _clean_transcript(transcript)
    new: List[Dict[str, Any]] = []
    # What the turn added, for a turn that ends with an exception (`turn_messages`).
    live['new'] = new
    # The reasoning of this turn's own calls, by the message it came with.
    # Never part of ``new``, which is the transcript kept and sent on later
    # turns (ruling D1): only with ``cfg.keep_reasoning`` is it sent back, and
    # only to the calls of this turn (`sent`).
    thoughts: Dict[int, str] = {}

    def sent(msgs: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        if not cfg.keep_reasoning:
            return msgs
        return [{**m, 'reasoning_content': thoughts[id(m)]} if id(m) in thoughts else m for m in msgs]

    rounds = 0
    asked = _asked(history)
    # The line the reader last saw from this loop, which a wait for a busy
    # model stands in for while it lasts and then gives back.
    shown: Dict[str, Any] = {'pct': 0, 'msg': ''}
    reported = on_progress

    def on_progress(pct: int, msg: str) -> None:
        shown.update(pct=pct, msg=msg)
        reported(pct, msg)

    def on_busy(waiting: bool) -> None:
        if getattr(ws, 'model_round', None):
            ws.model_round = {**ws.model_round, 'waiting': waiting}
        reported(shown['pct'], BUSY_WAITING if waiting else shown['msg'])

    def text_seen(t: str) -> None:
        # What the model call under way has written, kept for a turn that
        # ends before the call returns (`turn_partial`).
        live['text'] = t
        on_text(t)
    # The call that last failed (or was a plan call repeated to no effect)
    # and how many times running, as (name, arguments). Only an IDENTICAL
    # repeat counts: a model that changes its arguments after a refusal is
    # trying something else.
    failing: Dict[str, Any] = {'call': None, 'times': 0, 'repeated': False}
    # The plan calls this turn has made that went through, by (name,
    # arguments), so the same one again can be told apart, each with the
    # line its tool gave, which the repeat is traced after.
    made: Dict[tuple, Optional[str]] = {}
    spend = Spend()
    # Whether this turn's model was told a call it wrote as text did not run.
    wrote_once = False
    # Whether this turn's reply was checked against the plan (`check_the_reply`).
    checked = False
    # The reply the check sent back, until the call after it has answered:
    # the turn's reply should that call fail or come back empty.
    sent_back: Optional[str] = None
    # The tools whose calls went through, in earlier turns and this one: a
    # reply that writes one out is restating it (REV7-AGENT R7A-1, R8A-5).
    ran: set = went_through(history)

    # A model call that failed after a plan was staged (`keep_the_plan`): the
    # failure and the text that call had written.
    ended: Dict[str, Any] = {'failure': None, 'partial': None}
    # The turn's reply is a line of the product's own, which stands in for
    # words the model never wrote (an empty reply after a plan, a failed
    # call's line): nothing for the reply check to read.
    stand_in = {'reply': False}

    def keep_the_plan(e: Exception, kwargs: Dict[str, Any], instead: Optional[str] = None):
        """After a model call failed with ``e``: re-raises it when nothing
        is planned. The plan is the substance of this turn, as for an empty
        reply: a failure of any model call after it was staged does not lose
        it (REV7-AGENT R7A-8). The turn's reply is then the failure's line in
        parentheses, the line a turn with nothing planned fails with, the
        text the call wrote stays on the turn (``partial``), and its tokens
        count in the turn's usage: as the provider reported them, else as
        the model's tokenizer counts what was sent and written.
        ``(reply, reasoning of the failed call)``.

        ``instead`` is the reply the check sent back when this call was the
        one after it. With nothing planned, that reply is the turn's rather
        than the failure: it was whole, the reader watched it arrive, and a
        check that was wrong would otherwise turn a good answer into a
        failed turn (REV-REPLY S3)."""
        held = _holds_work(ws)
        if not held and instead is None:
            raise e
        line = failure_line(e)
        if held:
            print(f'{cfg.model}: a model call after a staged plan failed, and the plan is kept: {line}')
        else:
            print(f'{cfg.model}: the model call after a reply was sent back failed, and that reply is the '
                  f'turn\'s: {line}')
        traceback.print_exception(e)
        partial = live['text']
        thought = clean_reasoning(keeper.thinking) if keeper is not None else None
        reported = getattr(e, 'usage', None)
        if reported is not None:
            spend.add_usage(reported)
        elif partial or thought:
            try:
                spend.add_counted(_sent_tokens(cfg.model, kwargs) or 0,
                                  token_counter(cfg.model)(_joined(thought, partial) or ''))
            except Exception:  # noqa: BLE001 - a count is never a reason to lose the plan
                traceback.print_exc()
        live['text'] = ''
        if not held:
            return reply_sent_back(instead), None
        ended.update(failure=e, partial=partial or None)
        return f'({line})', thought

    def reply_sent_back(reply: str) -> str:
        """``reply``, the one the check sent back, as the turn's reply: the
        note after it leaves the transcript, which then ends in the reply as
        a turn's does, and the trace's step keeps the note."""
        if new and new[-1].get('role') == 'user':
            new.pop()
        return reply

    def failure_line(e: BaseException) -> str:
        """The line a turn that failed with ``e`` is recorded with."""
        if isinstance(e, TurnFailed):
            return str(e)
        return model_failure_line(e, cfg.timeout) or NO_ANSWER

    def done(text: str, reply_round: Optional[str] = None, thought: bool = False) -> TurnResult:
        return TurnResult(text, new, trace, spend.usage(), reply_round, thought,
                          failure=ended['failure'], partial=ended['partial'])

    def nudged(nudge: str) -> List[Dict[str, Any]]:
        """The transcript with ``nudge`` after it. After a note sent back
        (a reply that did not match, a call written as text) the transcript
        already ends in a user message, and the nudge joins it with a blank
        line: some chat templates refuse two user messages in a row
        (REV-REPLY S1)."""
        msgs = [{'role': 'system', 'content': system}] + history + sent(new)
        last = msgs[-1]
        if last.get('role') == 'user' and isinstance(last.get('content'), str):
            return msgs[:-1] + [{**last, 'content': f'{last["content"]}\n\n{nudge}'}]
        return msgs + [{'role': 'user', 'content': nudge}]

    def ask_for_the_reply(kwargs: Dict[str, Any], nudge: str, instead: Optional[str] = None):
        """One more call, without tools, when the model owes the user words.
        ``(text, reasoning)``. ``instead`` is as `keep_the_plan` takes it,
        and is the turn's reply too when this call comes back empty."""
        kwargs = {**kwargs, 'messages': nudged(nudge)}
        kwargs.pop('tools', None)
        kwargs.pop('tool_choice', None)
        live['n'] = rounds + 1
        try:
            resp = ask(kwargs, lambda: nudged(nudge))
        except TurnCancelled:
            raise
        except Exception as e:  # noqa: BLE001 - a provider failure, a timeout, a cut reply
            return keep_the_plan(e, kwargs, instead)
        spend.add(resp)
        choice = resp.choices[0]
        thinking = _thinking_of(choice.message)
        d = _message_to_dict(choice.message)
        d.pop('tool_calls', None)
        if thinking:
            thoughts[id(d)] = thinking
        new.append(d)  # the nudge itself never enters the saved transcript
        text = (d.get('content') or '').strip()
        if not text:
            if instead is not None and not _holds_work(ws):
                # The call after a reply was sent back came back empty twice:
                # that reply is the turn's, as when the call fails.
                print(f'{cfg.model}: no reply came after a reply was sent back, and that reply is the turn\'s')
                new.pop()
                return reply_sent_back(instead), thinking
            if not _holds_work(ws):
                # Asked twice and nothing came back, and nothing was planned:
                # a failed turn, which the reader can retry, not an answer.
                raise TurnFailed(EMPTY_REPLY, 'no-answer')
            # The plan is the substance of this turn and the card shows it,
            # so keep it rather than throw it away with the missing words.
            text = f'({EMPTY_REPLY})'
            # In the transcript too: a server refuses a message that holds
            # neither text nor a call (llama-server), every later turn.
            d['content'] = text
            stand_in['reply'] = True
        return text, thinking

    def reply_round_of(n: int, thinking: Optional[str], asked_here: Optional[str] = None,
                       call: Optional[Dict[str, Any]] = None, at: Optional[str] = None):
        """The reply's own round, stored when it holds something the steps'
        rounds do not: the question as received (a turn that called no tool)
        or the reasoning. ``(round id, holds reasoning)``, or ``(None,
        False)`` when there is nothing to store or it was not stored.
        ``call`` is what the round says of its model call, by default the
        one last asked, and ``at`` when that call returned, by default now."""
        said = ended['partial']
        if keeper is None or (asked_here is None and not thinking and not said):
            return None, False
        rnd = new_round(n, cfg.model, asked_here, live['call'] if call is None else call)
        if at is not None:
            rnd['at'] = at
        if thinking:
            rnd['thinking'] = thinking
        if said:
            # What the call for the reply wrote before it failed.
            rnd['said'] = said
        if not keeper.store(rnd):
            return None, False
        return rnd['id'], bool(thinking)

    def ask(kwargs: Dict[str, Any], messages: Callable[[], List[Dict[str, Any]]]):
        """One model call, ended with :class:`TurnFailed` when it reached
        its output cap (`unless_capped`).

        In a chat, a call that fails after tools have run in this turn, in a
        way :func:`passes_again` lists, is asked once more on the turn as it
        stands, so the steps already taken are not thrown away with it
        (survey 2026-11-17 item 1). The trace says so with a step of its own
        (:data:`RETRY_LABEL`), and the provider's own words go to the
        operator's log only. A second failure ends the turn as before. A
        job's calls are not asked again here: its pieces and planning have
        their own rules (`core.job.Pace`).

        What the call's round says of it goes in ``live['call']``, a new
        dict each call, filled as it is known, so a call that fails or is
        stopped has it too (`new_round`'s ``call``). Every try after the
        first passes through here or through `asked_once`, so this is the
        one place that sees both when the call was sent and when the try
        that answered began."""
        call: Dict[str, Any] = {'began': now_iso()}
        live['call'] = call
        start = time.monotonic()
        tried: Dict[str, Optional[float]] = {'at': None}

        def try_again() -> None:
            tried['at'] = time.monotonic()

        def counted(resp):
            # Before `unless_capped`, so a call cut at its limit keeps them.
            u = call_usage(resp)
            if u is not None:
                call['usage'] = u
            return resp

        try:
            try:
                return unless_capped(counted(asked_once(kwargs, messages, on_try=try_again)),
                                     kwargs.get('max_tokens'))
            except TurnCancelled:
                raise
            except Exception as e:
                if pace is not None or not any(m.get('role') == 'tool' for m in new) or not passes_again(e):
                    raise
                print(f'{cfg.model}: a model call failed after tools ran in the turn; asking once more')
                traceback.print_exception(e)
            # Asked again outside the first failure's except block, so a second
            # failure carries no context of the first and reads as itself: a
            # timeout's context made a refused key after it read as a timeout
            # (REV-SVA-4). A timeout has had its two windows: this try is one
            # window more, not a second ladder of two (REV-SVA-3). A busy or
            # down provider keeps its waits, as slots free when others' calls end.
            trace.append({'id': f'{RETRY_STEP}-{len(trace) + 1}', 'name': RETRY_STEP, 'kind': META,
                          'label': RETRY_LABEL})
            on_progress(shown['pct'], RETRY_PROGRESS)
            try_again()
            return unless_capped(counted(asked_once({**kwargs, 'messages': messages()}, messages,
                                                    timeout_retries=0, on_try=try_again)),
                                 kwargs.get('max_tokens'))
        finally:
            if tried['at'] is not None:
                call['waited'] = round(tried['at'] - start, 1)

    def unless_capped(resp, limit: Optional[int] = None):
        """``resp``, unless the model was still writing when the call
        reached its output cap (``limit``, the call's ``max_tokens``). What
        it wrote stays for the record: its text as the turn's partial reply
        and its reasoning in a round of its own, as a stop keeps them
        (`run_turn`). A call cut off mid tool call has arguments no tool can
        read, so none of it is run. The failure carries the cap as
        ``cut_at`` (a job's piece is asked again once, ``Pace.cut``)."""
        choices = getattr(resp, 'choices', None) or []
        if not choices or getattr(choices[0], 'finish_reason', None) != 'length':
            return resp
        msg = getattr(choices[0], 'message', None)
        said = getattr(msg, 'content', None)
        if isinstance(said, str) and said.strip():
            text_seen(said)
        thought = clean_reasoning(getattr(msg, 'reasoning_content', None))
        if thought:
            on_thinking(thought)
        usage = usage_of(resp)
        limit = limit or cfg.max_tokens
        written = (usage or {}).get('received') or limit
        print(f'{cfg.model}: a model call reached the output limit '
              f'({written:,} tokens written, the limit is {limit:,})' if limit
              else f'{cfg.model}: a model call reached the output limit')
        e = TurnFailed(cut_line(written), 'output-limit')
        # What the provider counted for the call, which the turn's usage
        # adds when the turn goes on without it (`keep_the_plan`).
        e.usage = usage
        e.cut_at = limit
        raise e

    def asked_once(kwargs: Dict[str, Any], messages: Callable[[], List[Dict[str, Any]]], **ladder):
        """One model call. Refused as too long, it is asked once more on a
        transcript `shrink` cut to the window the refusal named. ``ladder``
        goes to :func:`_complete` (``timeout_retries``, ``on_try``).

        Not made once the operator's spending limit is reached: the turn
        stops as a failed call ends it, keeping what it did and what it
        staged (`keep_the_plan`), so the call that crossed the limit is the
        last. The request goes out marked for the provider's prompt cache
        where it keeps one (`cache_marked`)."""
        text_seen('')
        on_thinking('')
        if cfg.ledger is not None and cfg.ledger.reached():
            raise TurnFailed(SPEND_CAP_LINE, 'other')
        try:
            return _complete(cfg, cache_marked(cfg, kwargs), text_seen, cancelled, on_thinking, on_busy, **ladder)
        except Exception as e:
            if not too_long(e) or shrink is None:
                raise
            # Measured with the limit the call was sent with: a job piece's
            # ceiling, else the model's cap (REV-SP-7).
            learn_window(cfg.model, e, _sent_tokens(cfg.model, kwargs, kwargs.get('max_tokens') or cfg.max_tokens),
                         cfg.context_window)
            smaller = shrink(history, new)
            if smaller is None:
                raise
            print(f'{cfg.model} refused the request as too long; asking again with older parts dropped')
            history[:] = smaller
            text_seen('')
            on_thinking('')
            ladder.get('on_try', lambda: None)()
            return _complete(cfg, cache_marked(cfg, {**kwargs, 'messages': messages()}), text_seen, cancelled,
                             on_thinking, on_busy, **ladder)

    def check_the_reply(text: str) -> Optional[tuple]:
        """The reply check (:data:`REPLY_CHECK_TIMEOUT_S` and the lines
        above it): one call apart from the conversation, given the plan line
        and ``text``. When it says the reply does not match, ``(step, label,
        note, given, output, kept)``: the note to send back, and what the
        note's step keeps as its call. ``given`` is what the check was given,
        the call's input. ``output`` is what the check answered then the
        note, and ``kept`` the check's reasoning and any text it wrote: model
        output, which is kept as all of it is (ruling D1, REV2-CORE S1).
        Else None, which a check that failed in any way answers too.

        A stop while the check is under way lets the reply through as well:
        the reply was whole when the check began, and a stop asks for the
        turn to end now, which the reply does (REV-REPLY S2). Its tokens
        count in the turn's total, never as the last call's figure
        (`Spend.add_aside`). Once the operator's spending limit is reached
        no check is made, and the reply goes through."""
        if cfg.ledger is not None and cfg.ledger.reached():
            return None
        kwargs = None
        try:
            plan = plan_line(ws)
            kwargs = reply_check_kwargs(cfg, plan, text)
            resp = _reply_check_call(cfg, kwargs, cancelled)
        except TurnCancelled:
            print(f'{cfg.model}: stopped during the reply check, so the reply goes through as it is')
            return None
        except Exception as e:  # noqa: BLE001 - a failed check lets the reply through
            print(f'{cfg.model}: the reply check failed, so the reply goes through as it is')
            traceback.print_exception(e)
            if kwargs is not None and isinstance(e, litellm.Timeout):
                # The provider took the prompt and worked on it, so it counts
                # as a failed turn call does, by the tokenizer (REV-REPLY N1).
                try:
                    spend.add_counted(_sent_tokens(cfg.model, kwargs) or 0, 0)
                except Exception:  # noqa: BLE001 - a count is never a reason to fail the turn
                    traceback.print_exc()
            return None
        spend.add_aside(resp)
        matches, raw = reply_verdict(resp)
        if matches is None:
            print(f'{cfg.model}: the reply check gave no verdict, so the reply goes through as it is')
        if matches is not False:
            # A reply that passed leaves no step: one on every answer would
            # be the trace's noise, and what it would hold is the reply.
            return None
        given = json.dumps({'instruction': kwargs['messages'][0]['content'], 'plan': plan, 'reply': text},
                           ensure_ascii=False)
        note = reply_check_note(plan)
        choices = getattr(resp, 'choices', None) or []
        msg = getattr(choices[0], 'message', None) if choices else None
        kept: Dict[str, str] = {}
        thinking = _thinking_of(msg) if msg is not None else None
        if thinking:
            kept['thinking'] = thinking
        said = getattr(msg, 'content', None)
        if isinstance(said, str) and said.strip():
            kept['said'] = said.strip()
        return REPLY_MISMATCH_STEP, REPLY_MISMATCH_LABEL, note, given, f'{raw}\n\n{note}', kept

    # A job's line sent with this call (its pace's: decide now, a cut call
    # asked again), kept as the call's round's ``asked`` so the trace shows
    # every message the model was given (BRIEF RW B3).
    carried: Optional[str] = None
    while True:
        if cancelled():
            raise TurnCancelled()
        told_now, carried = carried, None
        ws.model_round = {'n': rounds + 1, 'began': now_iso(), 'waiting': False}
        on_progress(min(85, 8 + rounds * 5), 'Thinking…' if rounds == 0 else 'Thinking more…')
        kwargs: Dict[str, Any] = dict(**_provider_kwargs(cfg), tools=kit.tools_for(ws), tool_choice='auto',
                                      messages=[{'role': 'system', 'content': system}] + history + sent(new))
        if cfg.temperature is not None:
            kwargs['temperature'] = cfg.temperature
        if cfg.max_tokens:
            kwargs['max_tokens'] = cfg.max_tokens
        if pace is not None:
            note = pace.note(rounds, kwargs)
            if note:
                told_now = note if told_now is None else f'{told_now}\n\n{note}'
                new.append({'role': 'user', 'content': note})
                kwargs['messages'] = [{'role': 'system', 'content': system}] + history + sent(new)
                kwargs['tools'] = kit.tools_for(ws)
            if not kwargs['tools']:
                # A job's context with no tools (the report's prose, a piece's
                # closing call) asks for text alone: no empty tool list goes
                # to the provider.
                del kwargs['tools'], kwargs['tool_choice']
            closing = pace.sending(kwargs)
            if closing:
                # A budget spent while the piece holds staged work: this call
                # becomes its closing call, with that line and no tool
                # (BRIEF RW B2).
                told_now = closing if told_now is None else f'{told_now}\n\n{closing}'
                new.append({'role': 'user', 'content': closing})
                kwargs['messages'] = [{'role': 'system', 'content': system}] + history + sent(new)
                kwargs.pop('tools', None)
                kwargs.pop('tool_choice', None)
                pace.sending(kwargs)
        live['n'] = rounds + 1
        # The reply the check sent back, should this call (the one after it)
        # fail or come back empty with nothing planned (`keep_the_plan`).
        instead, sent_back = sent_back, None
        try:
            resp = ask(kwargs, lambda: [{'role': 'system', 'content': system}] + history + sent(new))
        except TurnCancelled:
            raise
        except Exception as e:  # noqa: BLE001 - a provider failure, a timeout, a cut reply
            cut_at = getattr(e, 'cut_at', None) if isinstance(e, TurnFailed) else None
            again = pace.cut(cut_at) if pace is not None and cut_at else None
            if again is not None:
                # A job's piece at its output limit: the call is dropped, its round
                # kept with what it wrote, and the context asked again once,
                # what it staged still staged (BRIEF SP item 1).
                thought = clean_reasoning(keeper.thinking) if keeper is not None else None
                if getattr(e, 'usage', None) is not None:
                    spend.add_usage(e.usage)
                else:
                    # Reported by no provider: the prompt by the tokenizer,
                    # and the limit it reached as what it wrote (REV-SP-8).
                    try:
                        spend.add_counted(_sent_tokens(cfg.model, kwargs) or 0, cut_at)
                    except Exception:  # noqa: BLE001 - a count is never a reason to lose the piece
                        traceback.print_exc()
                if keeper is not None:
                    kept = new_round(rounds + 1, cfg.model, asked if rounds == 0 else told_now, live['call'])
                    kept['cut_at_tokens'] = cut_at
                    if thought:
                        kept['thinking'] = thought
                    if live['text']:
                        kept['said'] = live['text']
                    keeper.store(kept)
                    keeper.thinking = ''
                live['text'] = ''
                new.append({'role': 'user', 'content': again})
                carried = again
                rounds += 1
                continue
            # What the failed call wrote and reasoned, which the reader saw
            # stream, is kept in a round of its own, as a failed turn's is.
            reply, thought = keep_the_plan(e, kwargs, instead)
            partial = ended['partial']
            kept_round = None
            if keeper is not None and (thought or partial or (pace is not None and cut_at)):
                kept = new_round(rounds + 1, cfg.model, asked if rounds == 0 else told_now, live['call'])
                if pace is not None and cut_at:
                    kept['cut_at_tokens'] = cut_at
                if thought:
                    kept['thinking'] = thought
                if partial:
                    kept['said'] = partial
                if keeper.store(kept):
                    kept_round = kept['id']
            return done(reply, kept_round, bool(kept_round and thought))
        spend.add(resp)
        choice = resp.choices[0]
        thinking = _thinking_of(choice.message)
        d = _message_to_dict(choice.message)
        if thinking:
            thoughts[id(d)] = thinking
        new.append(d)
        calls = d.get('tool_calls') or []
        asked_call = live['call']
        rnd = new_round(rounds + 1, cfg.model, asked if rounds == 0 else told_now, asked_call)
        if thinking:
            rnd['thinking'] = thinking
        if not calls:
            text = (d.get('content') or '').strip()
            if pace is None and not text:
                # Some models end a tool-heavy turn with an empty message (or
                # reasoning only). Ask once, without tools, for the reply.
                new.pop()
                text, more = ask_for_the_reply(kwargs, '(system) Your last message was empty. '
                                                       'Reply now with your answer to the user.', instead)
                thinking = _joined(thinking, more)
                # One round stands for both calls, as it holds the reasoning
                # of both: it returned when the second did, and says what
                # the two took together.
                asked_call = _joined_calls(asked_call, live['call'])
                for k in CALL_FIELDS:
                    rnd.pop(k, None)
                rnd.update(at=now_iso(), **asked_call)
            # A tool call written out as text, which did not run: once a
            # turn, the model is told and gets its tools back, in a chat and
            # in a job alike (REV-DF4-2: a job's planner that wrote plan_work
            # as text was never told). Its reply and the note stay in the
            # transcript, and the trace has a step for them, whose round
            # holds the reply and the note as sent.
            wrote = None if wrote_once else written_call(
                text, [t['function']['name'] for t in kwargs.get('tools') or [] if t.get('function')],
                ran, run_code_of(history + new))
            if pace is not None and not wrote:
                # Nobody reads a job's reply: what it staged is its answer.
                # The call's round is kept all the same, with what the model
                # wrote, so a stretch's trace holds every call (REV-J-B2 S4).
                if keeper is None:
                    return done(text)
                if text:
                    rnd['said'] = text
                kept = keeper.store(rnd)
                return done(text, rnd['id'] if kept else None, bool(kept and thinking))
            if wrote:
                wrote_once = True
                note = written_call_note(wrote, getattr(ws, 'written_call_next', WRITTEN_CALL_NEXT))
                back = (WRITTEN_CALL_STEP, WRITTEN_CALL_LABEL, note, '{}', note, {})
            elif (pace is None and cfg.reply_check and not checked and text and ended['failure'] is None
                  and not stand_in['reply'] and rounds + 1 < cfg.max_steps):
                # A chat's reply, checked against the plan once a turn, and
                # sent back the same way when it does not match. Not a line
                # that stands in for a reply (`keep_the_plan`, an empty one),
                # and not a reply with no step left after it, since the
                # model could not act on a note sent back with no tools.
                checked = True
                back = check_the_reply(text)
                if back is not None and cancelled():
                    # A stop that landed as the check answered: the reply
                    # goes through, as with a stop while it was under way.
                    print(f'{cfg.model}: stopped as the reply check answered, so the reply goes through as it is')
                    back = None
                if back is not None:
                    sent_back = text
            else:
                back = None
            if back is not None:
                step_name, label, note, given, output, kept = back
                rnd['said'] = text
                step_id = f'{step_name}-{rnd["id"]}'
                # The check's reasoning and text beside its call's input and
                # output, the round's own reasoning being the reply's.
                rnd['calls'].append({**call_record(step_id, step_name, given, output), **kept})
                step = {'id': step_id, 'name': step_name, 'kind': META, 'label': label, 'said': text}
                if keeper is not None:
                    step['round'] = rnd['id']
                    if rnd.get('thinking'):
                        step['thought'] = True
                    keeper.text = ''
                    keeper.thinking = ''
                trace.append(step)
                new.append({'role': 'user', 'content': note})
                if keeper is not None and not keeper.store(rnd):
                    _unstored(trace, rnd)
                rounds += 1
                if rounds >= cfg.max_steps:
                    text, thinking = ask_for_the_reply(kwargs, '(system) You have used the tool budget for this '
                                                               'turn. Reply now with what you found and what '
                                                               'remains to do.')
                    return done(text + '\n\n' + STEP_LIMIT_STOP, *reply_round_of(rounds + 1, thinking))
                continue
            # The reply's own round holds something only on a turn that
            # called no tool (the question as received) or when the model
            # reasoned. Its text is the reply. It returned when its call did,
            # before the reply check, whose time is not the model's answer.
            reply_round, thought = reply_round_of(rounds + 1, thinking, asked if rounds == 0 else None, asked_call,
                                                  rnd['at'])
            return done(text, reply_round, thought)
        # The text written beside the calls is the round's, and goes on its
        # first step: it is no longer the call under way's.
        said = (d.get('content') or '').strip()
        if said:
            rnd['said'] = said
        live['round'], live['text'] = rnd, ''
        rounds += 1
        for c in calls:
            if cancelled():
                raise TurnCancelled()
            name = c['function']['name']
            raw = c['function']['arguments'] or '{}'
            planned = 0
            saved_before = len(getattr(getattr(ws, 'keeper', None), 'saved', None) or ())
            key = (name, raw)
            repeated = False
            nothing = False
            already = False
            told = None
            cut = False
            saw = None
            # Whether the tool refused the call, by the type of its answer
            # (core.tools.Refusal), never by how the text begins: a read whose
            # output starts with "Error" went through.
            failed = False
            error_kind = None
            try:
                args = json.loads(raw)
                if not isinstance(args, dict):
                    if args:
                        # Refused, never run without what the model wrote.
                        raise ValueError('not an object of the tool\'s parameters')
                    # null or an empty list: a call with no arguments. Sent
                    # back as an object, as below.
                    args = {}
                    c['function']['arguments'] = '{}'
            except ValueError as e:
                args, result, failed = {}, refused(f'arguments were not valid JSON for this tool ({e})', 'invalid-argument'), True
                error_kind = result.kind
                # Sent back as they came, they are the next request's: a
                # server that reads a call's arguments (llama-server) refuses
                # the whole conversation, every retry, and the turn is lost.
                # A call cut off at the context's end did this. The call's
                # round keeps them as written.
                c['function']['arguments'] = '{}'
            else:
                key = (name, json.dumps(args, sort_keys=True, default=str))
                plan_call = kit.tracer.call_kind(name, args) == PLAN and name not in META_TOOLS
                # Counted as the card counts it, which settles each
                # corpus-wide change first: before the snapshot, so settling
                # is never read as the call's doing.
                planned_before = held_changes(ws)
                before = _plan_snapshot(ws) if plan_call else None
                # How many plan ops a call replaced on targets the plan
                # already held (``add_op``'s ``replaced``).
                replaced_before = getattr(ws, 'replaced', 0)
                line = kit.tracer.progress(name, named_args(ws, args))
                ws.model_round = None
                on_progress(min(85, 8 + rounds * 5), line)
                ws.announced = line
                # A value typed in a rare script can come out garbled, and is
                # refused before the tool sees it (see core.garble).
                why = ws.garbled(args) if plan_call and hasattr(ws, 'garbled') else None
                # What the call reads is noted here (`BaseWorkspace.note_read`).
                ws.reads = []
                ws.scoped_documents = None
                ws.step_label = None
                cuts_before = cuts()
                try:
                    result = refused(why, 'invalid-argument') if why else kit.call_tool(ws, name, args)
                    failed = isinstance(result, Refusal)
                    error_kind = result.kind if failed else None
                finally:
                    saw, ws.reads, ws.announced = ws.reads, None, None
                    told, ws.step_label = getattr(ws, 'step_label', None), None
                cut = cuts() > cuts_before
                # The lines a plan shows isolate their values (core.bidi). The
                # model reads them plain, so it never copies an isolate.
                # Nor can a request carry half a character a refusal quotes.
                result = whole_characters(for_model(result))
                # What the answer holds is text the turn can copy from, less
                # what it only echoes of the call (see core.garble).
                # A read of a file the assistant made is not, and what code read
                # from one is held against what the run printed.
                if getattr(ws, 'seen', None) is not None:
                    withheld = ws.seen.take_made()
                    if vouches(ws, name, args):
                        ws.seen.add(result, unless=args, withheld=withheld)
                # In changes as the card counts them, so a rule over 7 values
                # is 7 planned changes in the summary, not 1.
                held = held_changes(ws)
                planned = held - planned_before
                if planned:
                    on_progress(min(85, 8 + rounds * 5), planned_progress(held))
                if plan_call and not failed:
                    unchanged = _plan_snapshot(ws) == before
                    if key in made and unchanged:
                        result, repeated = ALREADY_PLANNED, True
                        # Traced as what it is, not as the first call's
                        # change made again.
                        told = again_label(made[key] or kit.tracer.describe(name, named_args(ws, args)))
                    else:
                        # A plan call that went through and left the plan as
                        # it was planned nothing, and its step says so: as
                        # already in the plan when it restated changes the
                        # plan held (CC-A T5: a link a sentence's analysis
                        # had planned, linked again), else as nothing to change.
                        nothing = unchanged
                        already = unchanged and getattr(ws, 'replaced', 0) > replaced_before
                        made[key] = told
            if not failed:
                ran.add(name)
            saved = (getattr(getattr(ws, 'keeper', None), 'saved', None) or [])[saved_before:]
            first = not rnd['calls']
            # A read held to documents is traced by the documents it resolved
            # to (core.scope), each once, not by how the call spelled them.
            scoped = getattr(ws, 'scoped_documents', None)
            traced = named_args(ws, {**args, 'documents': list(scoped)}
                                if scoped and isinstance(args, dict) and args.get('documents') is not None else args)
            ws.scoped_documents = None
            trace.append(trace_step(kit.tracer, c['id'], name, traced, failed=failed, error_kind=error_kind,
                                    planned=planned, saved=saved,
                                    saw=saw, round_id=rnd['id'] if keeper is not None else None,
                                    said=rnd.get('said') if first else None,
                                    thought=first and keeper is not None and bool(rnd.get('thinking')),
                                    nothing=(nothing or repeated) and not failed, told=told, again=repeated,
                                    already=already and not failed))
            if keeper is not None and first:
                # The round's text and reasoning are on its first step now,
                # not the call's.
                keeper.text = ''
                keeper.thinking = ''
            # Every result ends with what the plan holds (core.plan.plan_line),
            # or the line a workspace words for itself (an unattended job's,
            # which has no turn to report and no card).
            own_line = getattr(ws, 'result_line', None)
            result = f'{result}\n{own_line() if own_line is not None else plan_line(ws)}'
            new.append({'role': 'tool', 'tool_call_id': c['id'], 'content': result})
            rnd['calls'].append(call_record(c['id'], name, raw, result, cut=cut))
            if (failed or repeated) and failing['call'] == key and failing['repeated'] == repeated:
                failing['times'] += 1
            else:
                failing.update(call=key if failed or repeated else None, times=1 if failed or repeated else 0,
                               repeated=repeated)
        if keeper is not None and not keeper.store(rnd):
            _unstored(trace, rnd)
        live['round'] = None
        if pace is not None and failing['times'] >= REPEATED_FAILURES:
            stopped = done(REPEAT_STOP.format(how='was repeated' if failing['repeated'] else 'failed',
                                              times=REPEATED_FAILURES))
            stopped.repeat_stopped = True
            return stopped
        if failing['times'] >= REPEATED_FAILURES:
            what = 'been repeated' if failing['repeated'] else 'failed'
            text, thinking = ask_for_the_reply(kwargs, f'(system) The same tool call has {what} '
                                                       f'{REPEATED_FAILURES} times in a row. Do not call it again. '
                                                       'Reply now with what you found and what remains to do.')
            line = 'was repeated' if failing['repeated'] else 'failed'
            return done(text + '\n\n' + REPEAT_STOP.format(how=line, times=REPEATED_FAILURES),
                        *reply_round_of(rounds + 1, thinking))
        if rounds >= cfg.max_steps:
            text, thinking = ask_for_the_reply(kwargs, '(system) You have used the tool budget for this turn. '
                                                       'Reply now with what you found and what remains to do.')
            # The limit counts model calls, not steps (one call may take
            # several), so the line gives no number the trace would contradict.
            # Raising it is the operator's `--max-steps`, which is not named to
            # the reader.
            return done(text + '\n\n' + STEP_LIMIT_STOP, *reply_round_of(rounds + 1, thinking))
