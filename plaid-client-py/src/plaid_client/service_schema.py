"""Service self-description: tasks, summary, and a parameter schema.

Python mirror of the JS client's ``serviceSchema.js``. A service advertises, in
its ``extras`` map, the tasks it serves, the products it writes, needs and
accepts (:class:`PRODUCTS`), a human summary, and a schema of
user-controllable arguments. Apps use this so that, at a fixed integration point
(a "task" like tokenize / parse / transcribe), a user can pick among services,
fill in the service's arguments, and read its summary. See the Plaid manual,
"Describing a service".

Author ``parameters`` with the :class:`Param` builders and assemble the whole
object with :func:`build_extras`; pass the result as a service's ``extras``. Keys
are snake_case here — the client transform converts them to the camelCase a JS UI
sees. A parameter's ``key`` is a string VALUE and travels verbatim, so read each
argument back under the same key you declared.
"""

import math
import re


class TASKS:
    """Controlled task vocabulary — the fixed integration-point goals.

    Whatever the task, a service should stamp everything it creates with the
    provenance convention (``stamp_inferred(service_source(id))`` — see
    :mod:`plaid_client.provenance`) so UIs can distinguish machine output until
    a human verifies it, and should honor the write contract: never destroy
    human-made or verified material without an explicit ``overwrite``
    parameter. See the manual, "Provenance".
    """
    TOKENIZE = 'tokenize'
    PARSE = 'parse'
    TRANSCRIBE = 'transcribe'
    # Propose/create vocab links for unlinked tokens.
    LINK_VOCAB = 'link-vocab'
    # Propose an interlinear analysis (morpheme segmentation + glosses) for words.
    ANALYZE = 'analyze'
    # Draft a meaning representation graph over the sentences of a document,
    # for correction by hand. The request names a ``scope`` ('document' or
    # 'sentence'), a ``sentence`` number when the scope is one sentence, and
    # ``overwrite``. See plaid-umr's drafting services.
    #
    # Apart from ``analyze`` on purpose. A task is the CONTRACT a spot offers a
    # service against, and these two share almost none of it: an analyze
    # request names the three token layers plus the language and metalanguage,
    # and writes morphemes and glosses. Both claimed ``analyze``
    # for a while, so every app offering an analyze spot offered the other
    # app's services, which could not answer the request they would have been
    # given.
    DRAFT_GRAPH = 'draft-graph'
    # Propose a free translation for each sentence.
    TRANSLATE = 'translate'
    # Propose time-aligned speech regions for a recording. The odd one out: a
    # detect-speech service RETURNS its regions and writes nothing, because a
    # time-aligned segment is a stretch of the baseline and cannot exist
    # without text. The response carries
    # ``{'segments': [{'time_begin', 'time_end', 'speaker'?}]}`` (seconds), and
    # the app holds them as proposals until a person types into one.
    DETECT_SPEECH = 'detect-speech'
    # A conversational assistant over a project (chat turns; see plaid-agent).
    ASSIST = 'assist'
    # Score one document's annotation against another document's of the same
    # text (two annotators' copies), writing a report on the scored document's
    # metadata and never an annotation. The request names the other document
    # as ``against``. See plaid-umr's AnCast service.
    COMPARE = 'compare'
    # Fill one word, morpheme or sentence field: the one the service names as
    # its ``field`` (see :func:`build_extras`). A tag service writes ``field``
    # and fills only values that are still empty. It never replaces a value,
    # a machine's or a person's.
    TAG = 'tag'


def _normalize_options(options):
    """Accept options as strings, ``(value, label)`` tuples, or dicts and
    normalize to ``[{'value', 'label'}]``."""
    out = []
    for opt in options or []:
        if isinstance(opt, dict):
            out.append({'value': opt['value'], 'label': opt.get('label', str(opt['value']))})
        elif isinstance(opt, (tuple, list)):
            value, label = opt[0], (opt[1] if len(opt) > 1 else str(opt[0]))
            out.append({'value': value, 'label': label})
        else:
            out.append({'value': opt, 'label': str(opt)})
    return out


class Param:
    """Builders for parameter descriptors. Each returns a plain dict."""

    @staticmethod
    def string(key, label, *, description=None, default='', required=False,
               placeholder=None, multiline=False):
        p = {'key': key, 'label': label, 'type': 'string',
             'default': default, 'required': required}
        if description is not None:
            p['description'] = description
        if placeholder is not None:
            p['placeholder'] = placeholder
        if multiline:
            p['multiline'] = True
        return p

    @staticmethod
    def field(key, label, scope, *, description=None, default='', required=False, role=None):
        """The name of one of the project's annotation fields at ``scope``
        (``'Sentence'``, ``'Word'`` or ``'Morpheme'``). A UI that knows the
        project offers its fields at that scope to choose from, and any other
        treats the parameter as a string. The value arrives as a string.

        ``role`` names a lexicon role (``'gloss'``, ``'definition'``, ``'pos'``)
        or, at ``'Sentence'`` scope, a sentence field's role
        (``'translation'``, ``'literalTranslation'``, ``'note'``): a UI that
        knows the project fills the parameter with the one field at ``scope``
        whose stored Lexicon field holds that role, or whose stored role it
        is, when no other value is given. A field is never chosen by its name, so a ``default``
        here is only ever an explicit choice the service makes."""
        p = {'key': key, 'label': label, 'type': 'field', 'scope': scope,
             'default': default, 'required': required}
        if role is not None:
            p['role'] = role
        if description is not None:
            p['description'] = description
        return p

    @staticmethod
    def number(key, label, *, description=None, default=None, required=False,
               min=None, max=None, step=None, slider=False):
        """A numeric argument. Set ``slider=True`` (with ``min``/``max``) to ask
        the UI for a slider to drag rather than a box to type in."""
        if default is None:
            default = min if min is not None else 0
        p = {'key': key, 'label': label, 'type': 'number',
             'default': default, 'required': required}
        if slider:
            p['slider'] = True
        if description is not None:
            p['description'] = description
        if min is not None:
            p['min'] = min
        if max is not None:
            p['max'] = max
        if step is not None:
            p['step'] = step
        return p

    @staticmethod
    def boolean(key, label, *, description=None, default=False, required=False):
        p = {'key': key, 'label': label, 'type': 'boolean',
             'default': default, 'required': required}
        if description is not None:
            p['description'] = description
        return p

    @staticmethod
    def enum(key, label, options, *, description=None, default=None, required=False):
        opts = _normalize_options(options)
        if default is None and opts:
            default = opts[0]['value']
        p = {'key': key, 'label': label, 'type': 'enum',
             'options': opts, 'default': default, 'required': required}
        if description is not None:
            p['description'] = description
        return p

    @staticmethod
    def multiselect(key, label, options, *, description=None, default=None, required=False):
        opts = _normalize_options(options)
        p = {'key': key, 'label': label, 'type': 'multiselect',
             'options': opts, 'default': list(default) if default else [],
             'required': required}
        if description is not None:
            p['description'] = description
        return p


class PRODUCTS:
    """Controlled product vocabulary: what a service's work produces or takes.

    A service names products in three lists (see :func:`build_extras`).
    ``writes`` is what it produces. ``needs`` is what must be there before it runs.
    ``accepts`` is what it uses when a request hands it, and otherwise makes
    itself. An app composes services from these. A product the document does
    not store (proposed speech segments) is handed on in the next step's
    request. A stored one (morphemes) is read from the document.

    The igt app's Speech-to-text dialog reads the three speech products
    (``segments``, ``speakers``, ``transcript``), and its Auto-analyze dialog
    reads ``morphemes``, ``glosses``, ``field`` and ``translation``. A
    tokenizer writes ``tokens``, which no dialog reads yet.
    """
    # Stretches of the recording where someone speaks. A detect-speech reply
    # carries them as ``segments``, and a request hands them on as ``regions``,
    # each ``{time_begin, time_end, speaker?}`` in seconds.
    SEGMENTS = 'segments'
    # Who speaks in each segment: the ``speaker`` of each segment handed on.
    SPEAKERS = 'speakers'
    # The text of each segment, written to the document.
    TRANSCRIPT = 'transcript'
    # The words and sentences of a document's text.
    TOKENS = 'tokens'
    # The morphemes of each word. Written to the document, so a later step
    # reads them there and is handed nothing.
    MORPHEMES = 'morphemes'
    # A gloss for each morpheme.
    GLOSSES = 'glosses'
    # One word, morpheme or sentence field, which the service names as its
    # ``field`` (see :func:`build_extras`).
    FIELD = 'field'
    # A free translation for each sentence.
    TRANSLATION = 'translation'

    ALL = ('segments', 'speakers', 'transcript', 'tokens', 'morphemes', 'glosses', 'field', 'translation')


# The products a reply of each speech task can carry. A detect-speech service
# returns segments, with a speaker on each when it says who speaks, and writes
# nothing. A transcribe service writes the transcript to the document.
_SPEECH_WRITES = {
    TASKS.DETECT_SPEECH: {PRODUCTS.SEGMENTS, PRODUCTS.SPEAKERS},
    TASKS.TRANSCRIBE: {PRODUCTS.SEGMENTS, PRODUCTS.SPEAKERS, PRODUCTS.TRANSCRIPT},
}


def _products(name, given):
    out = list(given or [])
    for p in out:
        if p not in PRODUCTS.ALL:
            raise ValueError(f'{name} names {p!r}, which is not a product (see PRODUCTS)')
    if len(set(out)) != len(out):
        raise ValueError(f'{name} names a product twice')
    return out


# The products each analysis task's service may write. A tokenizer writes
# tokens, a translator the translation and a tagger its field. An analyser
# writes morphemes and glosses, or one of them. Each but a tokenizer must say
# (no dialog reads a tokenizer's, and UD shares that task).
_ANALYSIS_WRITES = {
    TASKS.TOKENIZE: {PRODUCTS.TOKENS},
    TASKS.ANALYZE: {PRODUCTS.MORPHEMES, PRODUCTS.GLOSSES},
    TASKS.TAG: {PRODUCTS.FIELD},
    TASKS.TRANSLATE: {PRODUCTS.TRANSLATION},
}

# The analysis steps in the order they run. An analysis service is one step,
# the step of the last product it writes, and may need or accept only
# morphemes, from a step before its own. Every analysis step writes to the
# document, so needs and accepts say only when a step can run: nothing is
# handed on.
_ANALYSIS_STEPS = (PRODUCTS.MORPHEMES, PRODUCTS.GLOSSES, PRODUCTS.FIELD)

# The scopes a ``field`` names a field at.
_FIELD_SCOPES = ('Sentence', 'Word', 'Morpheme')


def _check_products(tasks, writes, needs, accepts):
    if (needs or accepts) and not writes:
        raise ValueError('needs and accepts go with writes: a service says what it makes of them')
    for name, other in (('needs', needs), ('accepts', accepts)):
        both = set(other) & set(writes)
        if both:
            raise ValueError(f'{name} and writes both name {sorted(both)}')
    both = set(needs) & set(accepts)
    if both:
        raise ValueError(f'needs and accepts both name {sorted(both)}')
    for task, allowed in {**_SPEECH_WRITES, **_ANALYSIS_WRITES}.items():
        if task not in tasks:
            continue
        if not writes:
            if task == TASKS.TOKENIZE:
                continue
            raise ValueError(f'a {task} service declares what it writes')
        if not set(writes) <= allowed:
            raise ValueError(f'a {task} service writes only {sorted(allowed)}')
    if TASKS.TRANSCRIBE in tasks and PRODUCTS.TRANSCRIPT not in writes:
        raise ValueError('a transcribe service writes the transcript')
    if any(task in tasks for task in _SPEECH_WRITES):
        _check_speech_inputs(writes, needs + accepts)
        if PRODUCTS.SPEAKERS in needs:
            raise ValueError('a speech service may accept speakers, never need them: no step is sure to make them')
    if any(task in tasks for task in _ANALYSIS_WRITES):
        _check_analysis_inputs(writes, needs, accepts)


def _check_analysis_inputs(writes, needs, accepts):
    taken = needs + accepts
    for p in taken:
        if p != PRODUCTS.MORPHEMES:
            raise ValueError(f'an analysis service needs or accepts only morphemes, not {p!r}')
    if taken:
        own = max((_ANALYSIS_STEPS.index(p) for p in writes if p in _ANALYSIS_STEPS), default=-1)
        if own <= 0:
            raise ValueError('an analysis service needs or accepts morphemes only from a step before its own')
    if writes == [PRODUCTS.GLOSSES] and PRODUCTS.MORPHEMES not in needs:
        raise ValueError('a service that glosses and does not segment needs morphemes')


# The speech steps in the order they run. A speech service is one step, the
# step of the last product it writes, and is handed only what a step before
# it makes.
_SPEECH_STEPS = (PRODUCTS.SEGMENTS, PRODUCTS.SPEAKERS, PRODUCTS.TRANSCRIPT)


def _check_speech_inputs(writes, taken):
    own = max(_SPEECH_STEPS.index(p) for p in writes)
    for p in taken:
        if p not in (PRODUCTS.SEGMENTS, PRODUCTS.SPEAKERS):
            raise ValueError(f'a speech service needs or accepts only segments or speakers, not {p!r}')
        if _SPEECH_STEPS.index(p) >= own:
            raise ValueError(f'a speech service is handed {p!r} only by a step before its own')
    if PRODUCTS.SPEAKERS in taken and PRODUCTS.SEGMENTS not in taken:
        raise ValueError('speakers are handed on segments: needs or accepts speakers with segments')


def _field(writes, field):
    if PRODUCTS.FIELD not in writes:
        if field is not None:
            raise ValueError('field goes with writes naming field')
        return None
    def text(v):
        return isinstance(v, str) and bool(v.strip())

    if not isinstance(field, dict) or field.get('scope') not in _FIELD_SCOPES or not text(field.get('name')) \
            or set(field) - {'scope', 'name', 'id'} or ('id' in field and not text(field['id'])):
        raise ValueError(f"a service that writes field names it: field={{'scope': one of {list(_FIELD_SCOPES)}, "
                         "'name': the field's name, 'id': its layer's id, optional}")
    out = {'scope': field['scope'], 'name': field['name']}
    if 'id' in field:
        out['id'] = field['id']
    return out


def build_extras(tasks, summary=None, parameters=None, extra=None, delegation=False,
                 writes=None, needs=None, accepts=None, field=None):
    """Assemble a standardized self-description ``extras`` dict.

    Args:
        tasks: Iterable of task strings (use :class:`TASKS`).
        summary: Optional rich human description (markdown).
        parameters: Optional list of :class:`Param` descriptors.
        extra: Optional dict of additional, service-specific extras to merge in.
        delegation: Declare that the service acts on the REQUESTER's behalf.
            The server then mints a short-lived token for whoever submits each
            request and delivers it with the request (``delegated_token``), so
            the service's reads and writes run under that user's permissions
            and are attributed to them; readers may drive such a service.
        writes: The products (use :class:`PRODUCTS`) the service makes. A
            ``transcribe`` or ``detect-speech`` service must say: a
            transcriber writes ``transcript``, and ``segments`` too when it
            finds its own, and a speech detector writes ``segments``, a
            speaker identifier ``speakers``, or both.
        needs: The products that must be there before the service runs. A transcriber
            that hears only inside proposed segments needs ``segments``,
            which reach it as ``regions`` (``plaid_client.workflows.asr``).
        accepts: The products the service uses when a request hands them,
            and otherwise makes itself. A transcriber that hears inside
            proposed segments when there are some and finds its own when
            there are none accepts ``segments``.
        field: The field a service that writes ``field`` fills, as
            ``{'scope': 'Word', 'name': 'POS'}``, the scope ``'Sentence'``,
            ``'Word'`` or ``'Morpheme'``, with ``'id'``, the field's layer
            id, when the service knows it. An app matches a project's field
            by ``id`` when given, else by scope and name. Given only with
            ``writes`` naming ``field``.

    An ``analyze``, ``tag`` or ``translate`` service must say what it
    writes, as a speech service must: a tagger writes ``field``, a
    translator ``translation``, and an analyser ``morphemes`` and
    ``glosses``, or one of them. One that glosses and does not segment needs
    ``morphemes``. An analysis service needs or accepts only ``morphemes``,
    and only when it writes glosses or a field. A tokenizer may say it
    writes ``tokens``.

    A product is in one list at most, and ``needs`` or ``accepts`` come with
    ``writes``. Each list is in the extras only when it names something.
    """
    tasks = list(tasks or [])
    writes = _products('writes', writes)
    needs = _products('needs', needs)
    accepts = _products('accepts', accepts)
    _check_products(tasks, writes, needs, accepts)
    field = _field(writes, field)
    extras = {'schema_version': 1, 'tasks': tasks}
    if summary is not None:
        extras['summary'] = summary
    extras['parameters'] = list(parameters or [])
    if delegation:
        extras['delegation'] = True
    if writes:
        extras['writes'] = writes
    if needs:
        extras['needs'] = needs
    if accepts:
        extras['accepts'] = accepts
    if field:
        extras['field'] = field
    if extra:
        extras.update(extra)
    return extras


def _default_for_param(param):
    ptype = param.get('type')
    opts = [o['value'] for o in (param.get('options') or [])]
    # enum/multiselect: validate the declared default against options so an
    # out-of-range default never escapes.
    if ptype == 'enum':
        d = param.get('default')
        if d is not None and d in opts:
            return d
        return opts[0] if opts else ''
    if ptype == 'multiselect':
        d = param.get('default')
        arr = d if isinstance(d, list) else []
        return [x for x in arr if x in opts] if opts else arr
    if param.get('default') is not None:
        return param['default']
    if ptype == 'number':
        return param['min'] if isinstance(param.get('min'), (int, float)) else 0
    if ptype == 'boolean':
        return False
    return ''


def default_values(parameters):
    """Default values keyed by param key — initial form/request state."""
    out = {}
    for param in parameters or []:
        if param.get('key'):
            out[param['key']] = _default_for_param(param)
    return out


#: A decimal number as a person types one: an optional sign, digits with an
#: optional fraction (or a bare fraction), an optional exponent, with spaces
#: around it allowed. ASCII digits and ASCII whitespace only, as in JS (each
#: language's \s holds characters the other's lacks).
_WS = r'[ \t\n\v\f\r]*'
_DECIMAL = re.compile(_WS + r'[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?' + _WS)


def _number_of(v):
    """``v`` as a finite number when it is one or a decimal string, else
    None. An integral value comes back as an int."""
    if isinstance(v, bool):
        return None
    if not (isinstance(v, (int, float)) or (isinstance(v, str) and _DECIMAL.fullmatch(v))):
        return None
    try:
        n = float(v)
    except (OverflowError, ValueError):     # an int past a float's range, or a
        # string float() still refuses: the default, never an error
        return None
    if not math.isfinite(n):
        return None
    return int(n) if n.is_integer() else n


def coerce(parameters, raw):
    """Coerce/validate raw values against the schema.

    Returns ``(values, errors)``: ``values`` keyed by param key (ready to merge
    into a request payload), ``errors`` keyed by param key for unmet ``required``.
    Unknown keys in ``raw`` are dropped. Mirrors the JS ``coerceParamValues``.
    """
    values = {}
    errors = {}
    src = raw or {}
    for param in parameters or []:
        key = param.get('key')
        if not key:
            continue
        v = src.get(key, _default_for_param(param))
        ptype = param.get('type')
        if ptype == 'number':
            # A finite number, or a string holding a decimal one; anything else
            # (blank, a boolean, a list, hex, an underscore, Infinity, a value
            # too large to be finite) is the param's default. The JS client's
            # coerceParamValues reads the same rule.
            n = _number_of(v)
            v = _default_for_param(param) if n is None else n
            if isinstance(param.get('min'), (int, float)):
                v = max(param['min'], v)
            if isinstance(param.get('max'), (int, float)):
                v = min(param['max'], v)
        elif ptype == 'boolean':
            v = v is True or v == 'true'
        elif ptype == 'enum':
            opts = [o['value'] for o in (param.get('options') or [])]
            if opts and v not in opts:
                v = _default_for_param(param)
        elif ptype == 'multiselect':
            opts = [o['value'] for o in (param.get('options') or [])]
            arr = v if isinstance(v, list) else ([] if v in (None, '') else [v])
            v = [x for x in arr if x in opts] if opts else arr
        else:
            v = '' if v is None else str(v)

        if param.get('required'):
            empty = v in ('', None) or (isinstance(v, list) and not v)
            if empty:
                errors[key] = f"{param.get('label', key)} is required"
        values[key] = v
    return values, errors
