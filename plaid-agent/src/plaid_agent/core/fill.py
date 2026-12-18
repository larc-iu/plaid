"""One structured answer, apart from any conversation (request op ``fill``).

An app asks its assistant to fill a form it would otherwise leave to the
reader, such as the tier mapping of an ELAN import. The page sends what the
model is to do, the data it reads, and a JSON schema of the answer. The
service makes one model call, forced to call one tool whose parameters are
that schema, and returns the tool's arguments as they came. It reads nothing
of the project, writes nothing, keeps no record and runs no other tool.

The answer is data for the page to check: the page holds the choices its form
allows, drops what is not one of them, and shows the rest as editable rows.
Nothing here checks the answer against the schema beyond its being a JSON
object, so there is one checker, the page's.

Request data (op ``fill``, with no conversation):
    task     what the model is to do, plain text
    data     what it reads, as JSON text
    schema   the JSON schema of the answer, an object, as JSON text

``data`` and ``schema`` go as text because the clients re-case the keys of a
request and of a result, which would change a schema's own keywords.

Result data:
    {kind: 'filled', answer}   ``answer`` the tool's arguments, as JSON text
    {kind: 'unfilled', why}    no answer, ``why`` one of :data:`WHY`, for the
                               page to say in its own words

Each request with no answer is one line in the service's log, its ``why``
and nothing of the request or the answer.

A service that takes it advertises ``extras.fill`` = :data:`FILL_PROTOCOL`.
"""

import json
import logging
import time
from dataclasses import replace
from typing import Any, Callable, Dict, Optional

import litellm

from .agent import ModelConfig, _provider_kwargs, _watched

logger = logging.getLogger(__name__)

#: The op a page sends for one structured answer.
FILL_OP = 'fill'

#: Advertised as ``extras.fill``: a page offers its form's button only for an
#: assistant that says so.
FILL_PROTOCOL = 1

#: The tool the answer is forced through.
FILL_TOOL = 'answer'

#: Seconds the call may take, or the operator's own deadline when shorter.
FILL_TIMEOUT_S = 120

#: The most the call may write, or the operator's own cap when lower.
FILL_MAX_TOKENS = 4096

#: The most characters of task, data and schema together. A form's data is
#: small. More than this is a page that sent the wrong thing.
FILL_MAX_CHARS = 100_000

#: What the model is told before the page's task.
FILL_SYSTEM = (
    'You fill in a form for a person using a linguistic annotation tool. '
    'Answer only by calling the tool `{tool}` once, with arguments that match its schema. '
    'Use only the values the schema and the data allow.'
)

#: The provider settings a fill call never takes from the service.
FILL_DROPPED = ('reasoning_effort', 'thinking')

#: How hard the model is asked to reason for a fill: as little as the provider
#: has a word for. A model that thinks by default otherwise spends the whole
#: output cap thinking and never calls the tool (seen 2026-12-17: three first
#: turns of six came back empty, each after 4,096 tokens of reasoning, and the
#: same requests answered in 8 s with this).
FILL_EFFORT = 'low'

#: Why a fill has no answer. ``busy``: the provider was at capacity after
#: every wait. ``refused``: the provider refused the request. ``timeout``:
#: no reply in time. ``empty``: the model called no tool. ``cut``: the
#: answer stopped at the output cap. ``unreadable``: the tool's arguments
#: are not a JSON object. ``too-long`` and ``bad-request``: the page's
#: request, refused before any call. ``spend-limit``: the operator's limit.
#: ``failed``: anything else.
WHY = ('busy', 'refused', 'timeout', 'empty', 'cut', 'unreadable', 'too-long', 'bad-request',
       'spend-limit', 'failed')
TOO_LONG = 'The request is too long.'
BAD_REQUEST = 'The request has no task, data or schema.'


def fill_request(request_data: Dict[str, Any]) -> Optional[tuple]:
    """``(task, data, schema)`` of a fill request, the schema parsed, or a
    str saying why it is refused (:data:`TOO_LONG` or :data:`BAD_REQUEST`)."""
    task = request_data.get('task')
    data = request_data.get('data')
    schema_text = request_data.get('schema')
    if not all(isinstance(x, str) and x.strip() for x in (task, data, schema_text)):
        return BAD_REQUEST
    if len(task) + len(data) + len(schema_text) > FILL_MAX_CHARS:
        return TOO_LONG
    try:
        schema = json.loads(schema_text)
        json.loads(data)
    except ValueError:
        return BAD_REQUEST
    if not isinstance(schema, dict) or schema.get('type') != 'object':
        return BAD_REQUEST
    return task, data, schema


def fill_kwargs(cfg: ModelConfig, task: str, data: str, schema: Dict[str, Any]) -> Dict[str, Any]:
    """The one call: the model's own provider settings without its thinking,
    with no retries, a short deadline and an output cap, and the one tool it
    must call."""
    kwargs = _provider_kwargs(cfg)
    # The service's own reasoning effort is not the fill's: `fill_call` asks
    # for the least there is.
    for key in FILL_DROPPED:
        kwargs.pop(key, None)
    kwargs['timeout'] = min(FILL_TIMEOUT_S, cfg.timeout) if cfg.timeout else FILL_TIMEOUT_S
    kwargs['max_tokens'] = min(FILL_MAX_TOKENS, cfg.max_tokens) if cfg.max_tokens else FILL_MAX_TOKENS
    kwargs['messages'] = [
        {'role': 'system', 'content': FILL_SYSTEM.replace('{tool}', FILL_TOOL)},
        {'role': 'user', 'content': f'{task}\n\nData:\n{data}'},
    ]
    kwargs['tools'] = [{'type': 'function', 'function': {
        'name': FILL_TOOL, 'description': 'Give the answer.', 'parameters': schema}}]
    kwargs['tool_choice'] = {'type': 'function', 'function': {'name': FILL_TOOL}}
    return kwargs


def _fill_call(cfg: ModelConfig, kwargs: Dict[str, Any], cancelled: Callable[[], bool]):
    """The call: once, unstreamed, watched for a stop, and charged to the
    operator's spending limit as every model call is (`_watched`). Tests
    stand in for it."""
    return _watched(replace(cfg, stream=False), kwargs, lambda t: None, cancelled)


#: The waits, in seconds, before a fill is sent again after the provider
#: said it is at capacity. A form's answer is worth half a minute.
FILL_WAITS = (3, 6, 12)


def _fill_patient(cfg: ModelConfig, kwargs: Dict[str, Any], cancelled: Callable[[], bool]):
    """The call, sent again after each of :data:`FILL_WAITS` while the
    provider answers that it is at capacity."""
    for wait in FILL_WAITS:
        try:
            return _fill_call(cfg, kwargs, cancelled)
        except litellm.RateLimitError:
            if cancelled():
                raise
            time.sleep(wait)
    return _fill_call(cfg, kwargs, cancelled)


def fill_call(cfg: ModelConfig, kwargs: Dict[str, Any], cancelled: Callable[[], bool]):
    """The fill's call with the least reasoning, and once more with no word
    about reasoning when the provider refuses the request: some refuse
    thinking beside a forced tool, and some do not know the setting. A
    provider at capacity is asked again after a wait."""
    try:
        return _fill_patient(cfg, {**kwargs, 'reasoning_effort': FILL_EFFORT}, cancelled)
    except litellm.BadRequestError:
        return _fill_patient(cfg, kwargs, cancelled)


def fill_outcome(resp) -> tuple:
    """``(answer, None)`` for the arguments of the answer's call of
    :data:`FILL_TOOL` when they are a JSON object, else ``(None, why)``:
    ``cut`` for an answer stopped at the output cap, ``unreadable`` for
    arguments that are not a JSON object, ``empty`` for no call of it."""
    choices = getattr(resp, 'choices', None) or []
    msg = getattr(choices[0], 'message', None) if choices else None
    cut = bool(choices) and getattr(choices[0], 'finish_reason', None) == 'length'
    for c in getattr(msg, 'tool_calls', None) or []:
        fn = getattr(c, 'function', None)
        if getattr(fn, 'name', None) != FILL_TOOL:
            continue
        try:
            args = json.loads(getattr(fn, 'arguments', None) or '')
        except (TypeError, ValueError):
            return None, 'cut' if cut else 'unreadable'
        return (args, None) if isinstance(args, dict) else (None, 'unreadable')
    return None, 'cut' if cut else 'empty'


def failure_why(e: BaseException) -> str:
    """Why a fill's call raised ``e``, one of :data:`WHY`."""
    if isinstance(e, litellm.RateLimitError):
        return 'busy'
    if isinstance(e, litellm.Timeout):
        return 'timeout'
    if isinstance(e, litellm.ContextWindowExceededError):
        return 'too-long'
    if isinstance(e, litellm.BadRequestError):
        return 'refused'
    return 'failed'


def unfilled(response_helper, why: str) -> None:
    """No answer: one line in the log, and the page told why."""
    logger.warning('fill: no answer (%s)', why)
    response_helper.complete({'kind': 'unfilled', 'why': why})
