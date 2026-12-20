"""One structured answer, apart from any conversation (request op ``fill``).

An app asks its assistant to fill a form it would otherwise leave to the
reader, such as the tier mapping of an ELAN import. The page sends what the
model is to do, the data it reads, and a JSON schema of the answer. The
service makes one model call, forced to call one tool whose parameters are
that schema, and returns the tool's arguments. It reads nothing
of the project, writes nothing, keeps no record and runs no other tool.

The answer is checked against the schema (:func:`schema_errors`). One that
does not match it is sent back to the model once with what does not match,
and the second answer is returned, matching or not, a mismatch logged as
``fill: answer does not match its schema (mismatch)``. The page still holds
the choices its form allows and drops what is not one of them.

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
    {kind: 'unfilled', why: 'empty', said}
                               the model wrote to the person and called no
                               tool: ``said`` is its text, whole up to
                               :data:`SAID_CHARS`, for the page to show as
                               the model's words (the transparency ruling)

While the call runs, the page is told how far it is through the service's
progress channel (:class:`FillProgress`): a phase and a count, never any of
the model's text.

Each request with no answer is one line in the service's log, its ``why``
and nothing of the request or the answer, and so is an answer returned that
does not match its schema.

A service that takes it advertises ``extras.fill`` = :data:`FILL_PROTOCOL`.
"""

import json
import logging
import time
from typing import Any, Callable, Dict, Optional

import litellm

from .agent import ModelConfig, TurnCancelled, _provider_kwargs, _watched

logger = logging.getLogger(__name__)

#: The op a page sends for one structured answer.
FILL_OP = 'fill'

#: Advertised as ``extras.fill``: a page offers its form's button only for an
#: assistant that says so.
FILL_PROTOCOL = 1

#: The tool the answer is forced through.
FILL_TOOL = 'answer'

#: Seconds the call may take, or the operator's own deadline when shorter.
FILL_TIMEOUT_S = 300

#: The most the call may write, or the operator's own cap when lower. An
#: import's answer has one entry for each tier name of the whole upload, and
#: a hundred of them do not fit in 4,096 tokens.
FILL_MAX_TOKENS = 16384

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


class FillProgress:
    """What the page is told while a fill's call runs, through ``report``
    (the service's progress channel), each time it changes: a phase and a
    count, never any of the model's text.

    - ``{phase: 'sent'}``: the request went to the model, nothing back yet.
      A call the endpoint would not stream stays so until it ends.
    - ``{phase: 'thinking', chars}``: the characters of reasoning the endpoint
      streams apart from the answer, before any of the answer.
    - ``{phase: 'writing', chars}``: the characters of the answer so far, the
      tool's arguments and any text.
    - ``{phase: 'again', chars}``: the model asked once more after an answer
      that does not match the schema, ``chars`` that answer's so far.

    The counts are read where the call waits for a stop, every
    ``STOP_POLL_S`` (half a second), so at most two a second reach the page.
    The result ends it as before."""

    def __init__(self, report: Callable[[Dict[str, Any]], None]):
        self._report = report
        self._last: Optional[Dict[str, Any]] = None
        self.again = False
        #: The stop the progress channel raised, kept to raise once the call
        #: is let go.
        self.stop: Optional[BaseException] = None
        self.chars = self.thought = 0

    def state(self) -> Dict[str, Any]:
        """The phase and count now."""
        if self.again:
            return {'phase': 'again', 'chars': self.chars}
        if self.chars:
            return {'phase': 'writing', 'chars': self.chars}
        if self.thought:
            return {'phase': 'thinking', 'chars': self.thought}
        return {'phase': 'sent'}

    def emit(self) -> None:
        """Tell the page the state when it changed. Raises as the channel
        does: a stop is a checkpoint."""
        now = self.state()
        if now != self._last:
            self._last = now
            self._report(now)

    def delta(self, d: Any) -> None:
        """Count one streamed delta, on the call's thread."""
        reasoning = getattr(d, 'reasoning_content', None)
        if isinstance(reasoning, str):
            self.thought += len(reasoning)
        content = getattr(d, 'content', None)
        if isinstance(content, str):
            self.chars += len(content)
        for c in getattr(d, 'tool_calls', None) or []:
            args = getattr(getattr(c, 'function', None), 'arguments', None)
            if isinstance(args, str):
                self.chars += len(args)

    def call(self, cfg: ModelConfig, kwargs: Dict[str, Any], cancelled: Callable[[], bool]):
        """One try, its counts from nothing, the page told as it goes. A stop
        the channel raises lets the call go, as a stop does, and is raised
        once it is let go."""
        self.chars = self.thought = 0
        self.emit()

        def watch() -> bool:
            if self.stop is None:
                try:
                    self.emit()
                except BaseException as e:  # noqa: BLE001 - the channel's stop, raised below
                    self.stop = e
            return self.stop is not None or cancelled()

        try:
            return _watched(cfg, kwargs, lambda t: None, watch, on_delta=self.delta)
        except TurnCancelled:
            if self.stop is not None:
                raise self.stop
            raise


def _fill_call(cfg: ModelConfig, kwargs: Dict[str, Any], cancelled: Callable[[], bool],
               progress: Optional[FillProgress] = None):
    """The call: once, streamed unless the operator turned streaming off,
    watched for a stop, and charged to the operator's spending limit as
    every model call is (`_watched`). An endpoint that refuses to stream is
    asked again unstreamed (`_complete_once`). ``progress`` hears it go."""
    if progress is None:
        return _watched(cfg, kwargs, lambda t: None, cancelled)
    return progress.call(cfg, kwargs, cancelled)


#: The waits, in seconds, before a fill is sent again after the provider
#: said it is at capacity. A form's answer is worth half a minute.
FILL_WAITS = (3, 6, 12)


def _fill_patient(cfg: ModelConfig, kwargs: Dict[str, Any], cancelled: Callable[[], bool],
                  progress: Optional[FillProgress] = None):
    """The call, sent again after each of :data:`FILL_WAITS` while the
    provider answers that it is at capacity."""
    for wait in FILL_WAITS:
        try:
            return _fill_call(cfg, kwargs, cancelled, progress)
        except litellm.RateLimitError:
            if cancelled():
                raise
            time.sleep(wait)
    return _fill_call(cfg, kwargs, cancelled, progress)


def fill_call(cfg: ModelConfig, kwargs: Dict[str, Any], cancelled: Callable[[], bool],
              progress: Optional[FillProgress] = None):
    """The fill's call with the least reasoning, and once more with no word
    about reasoning when the provider refuses the request: some refuse
    thinking beside a forced tool, and some do not know the setting. A
    provider at capacity is asked again after a wait."""
    try:
        # `allowed_openai_params` has the model library send the setting to an
        # endpoint it does not know takes it. Without it an older library
        # drops the setting unsaid, and the model thinks through the whole
        # output cap (seen 2026-12-20 on a 54-tier import: 56,000 characters
        # of reasoning, no answer).
        return _fill_patient(cfg, {**kwargs, 'reasoning_effort': FILL_EFFORT,
                                   'allowed_openai_params': ['reasoning_effort']}, cancelled, progress)
    except litellm.BadRequestError:
        return _fill_patient(cfg, kwargs, cancelled, progress)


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


#: The JSON types of the schema's ``type`` keyword, as Python types. A bool
#: is no number nor integer.
_TYPES = {
    'object': (dict,), 'array': (list,), 'string': (str,), 'boolean': (bool,),
    'number': (int, float), 'integer': (int,), 'null': (type(None),),
}


def schema_errors(value: Any, schema: Dict[str, Any], at: str = '') -> list:
    """Where ``value`` does not match ``schema``, one line each, naming the
    place in the value and the keyword. Only the keywords a form's schema
    uses: type, enum, const, properties, required, additionalProperties
    (false), items, minItems, maxItems, minLength and maxLength. Any other
    keyword is not checked."""
    if not isinstance(schema, dict):
        return []
    where = at or 'the answer'
    kind = schema.get('type')
    if isinstance(kind, str) and kind in _TYPES:
        is_bool = isinstance(value, bool)
        if not isinstance(value, _TYPES[kind]) or (is_bool and kind != 'boolean'):
            return [f'{where}: not of type {kind}']
    errors = []
    if 'enum' in schema and value not in schema['enum']:
        errors.append(f'{where}: not one of the values its enum allows')
    if 'const' in schema and value != schema['const']:
        errors.append(f'{where}: not its const')
    if isinstance(value, str):
        if isinstance(schema.get('maxLength'), int) and len(value) > schema['maxLength']:
            errors.append(f'{where}: longer than {schema["maxLength"]} characters')
        if isinstance(schema.get('minLength'), int) and len(value) < schema['minLength']:
            errors.append(f'{where}: shorter than {schema["minLength"]} characters')
    if isinstance(value, list):
        if isinstance(schema.get('maxItems'), int) and len(value) > schema['maxItems']:
            errors.append(f'{where}: more than {schema["maxItems"]} items')
        if isinstance(schema.get('minItems'), int) and len(value) < schema['minItems']:
            errors.append(f'{where}: fewer than {schema["minItems"]} items')
        for i, item in enumerate(value):
            errors.extend(schema_errors(item, schema.get('items'), f'{at}[{i}]'))
    if isinstance(value, dict):
        props = schema.get('properties') or {}
        for key in schema.get('required') or []:
            if key not in value:
                errors.append(f'{where}: no {key!r}, which is required')
        for key, item in value.items():
            path = f'{at}.{key}' if at else key
            if key in props:
                errors.extend(schema_errors(item, props[key], path))
            elif schema.get('additionalProperties') is False:
                errors.append(f'{path}: not a property its schema has')
    return errors


#: What the model is told of an answer that does not match the schema, with
#: one line for each place, before it is asked once more.
FILL_MISMATCH = ('These arguments do not match the schema:\n{errors}\n'
                 'Call the tool `{tool}` again with arguments that match it.')


def fill_answer(cfg: ModelConfig, kwargs: Dict[str, Any], schema: Dict[str, Any],
                cancelled: Callable[[], bool],
                report: Optional[Callable[[Dict[str, Any]], None]] = None) -> tuple:
    """``(answer, why)`` as :func:`fill_outcome` gives it, the answer checked
    against ``schema``. An answer that does not match is sent back once as the
    tool's result with :func:`schema_errors`, and the second answer is taken
    if it is a JSON object, else the first, matching or not. A mismatch kept
    is one line in the log. The call raises as :func:`fill_call` does.
    ``report`` hears how far the calls are (:class:`FillProgress`). Where the
    model called no tool and wrote text, ``why`` is ``('empty', said)``
    (:func:`said_of`)."""
    progress = FillProgress(report) if report is not None else None
    resp = fill_call(cfg, kwargs, cancelled, progress)
    answer, why = fill_outcome(resp)
    if answer is None:
        said = said_of(resp) if why == 'empty' else None
        return None, (why, said) if said else why
    errors = schema_errors(answer, schema)
    if not errors:
        return answer, None
    call_id = _call_id(resp) or 'answer-1'
    again = {**kwargs, 'messages': [
        *kwargs['messages'],
        {'role': 'assistant', 'content': None, 'tool_calls': [{
            'id': call_id, 'type': 'function',
            'function': {'name': FILL_TOOL, 'arguments': json.dumps(answer, ensure_ascii=False)}}]},
        {'role': 'tool', 'tool_call_id': call_id,
         'content': FILL_MISMATCH.replace('{errors}', '\n'.join(errors)).replace('{tool}', FILL_TOOL)},
    ]}
    if progress is not None:
        progress.again = True
    try:
        second, _why = fill_outcome(fill_call(cfg, again, cancelled, progress))
    except Exception:  # noqa: BLE001 - the first answer stands, as it came
        second = None
    if second is not None:
        answer = second
    if schema_errors(answer, schema):
        logger.warning('fill: answer does not match its schema (mismatch)')
    return answer, None


#: The most characters of the text of a model that called no tool, kept for
#: the page (``said``).
SAID_CHARS = 2000


def said_of(resp) -> Optional[str]:
    """The text the model wrote where it called no tool, trimmed and cut to
    :data:`SAID_CHARS`, or None when it wrote none."""
    choices = getattr(resp, 'choices', None) or []
    msg = getattr(choices[0], 'message', None) if choices else None
    text = getattr(msg, 'content', None)
    if not isinstance(text, str) or not text.strip():
        return None
    return text.strip()[:SAID_CHARS]


def _call_id(resp) -> Optional[str]:
    """The id of the answer's call of :data:`FILL_TOOL`, if it has one."""
    choices = getattr(resp, 'choices', None) or []
    msg = getattr(choices[0], 'message', None) if choices else None
    for c in getattr(msg, 'tool_calls', None) or []:
        if getattr(getattr(c, 'function', None), 'name', None) == FILL_TOOL:
            return getattr(c, 'id', None)
    return None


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


def unfilled(response_helper, why) -> None:
    """No answer: one line in the log, and the page told why. ``why`` may be
    ``(why, said)``, the model's text where it called no tool, which the page
    is given and the log never."""
    why, said = why if isinstance(why, tuple) else (why, None)
    logger.warning('fill: no answer (%s)', why)
    response_helper.complete({'kind': 'unfilled', 'why': why, **({'said': said} if said else {})})
