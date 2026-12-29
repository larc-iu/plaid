"""Shared layer-role vocabulary for cross-app interoperability.

The Python peer of plaid-client-js's ``roles.js`` — keep the two in lockstep.

Apps that share a Plaid project agree on the *substrate* — the text and token
layers — by tagging each shared layer with a ROLE under the reserved ``plaid``
config namespace (``config.plaid.role``, a scalar). Annotations stay private to
each app under that app's own namespace. See the Plaid manual, "Layer
Interoperability". The role inventory is small and fixed:

    baseline        the primary text layer
    sentence        sentence token layer
    word            orthographic-word token layer (CoNLL-U "token")
    syntactic-word  grammatical words below the word (CoNLL-U "word" / MWT splits)
    morpheme        morpheme token layer
    time-alignment  media-timeline token layer

Only these values are understood across apps; an app may store any string but
loses interoperability for unknown values.
"""

#: The reserved config namespace for cross-app conventions.
PLAID_NAMESPACE = 'plaid'

#: The config key, under ``plaid``, holding a layer's role.
ROLE_KEY = 'role'

#: Layer config key naming the metadata keys a token born of a SPLIT inherits
#: from the token it came from. Plaid honors it without knowing what the keys
#: mean; see the manual's "Metadata Preserved Across a Split". An app declares
#: it so that a split in ANY app, including one that has never heard of these
#: keys, does not silently drop them.
PRESERVE_ON_SPLIT_KEY = 'preserveOnSplit'

#: Layer config key (true): a space typed inside a token of the text's words
#: splits it, the token going on the half sharing more letters with it, and
#: two words whose space is deleted are joined into the first of them.
#: Declared on a word layer another app shares, it holds for the whole text.
#: See the manual's "Changing a text's body".
SPLIT_ON_SPACE_KEY = 'splitOnSpace'

#: Word layer config key holding the ignored-tokens rule, ``{type, whitelist,
#: blacklist}``: under ``type: 'unicodePunctuation'`` a word made only of
#: punctuation is ignored and each one-character entry of ``whitelist`` is a
#: letter, under ``type: 'blacklist'`` the entries of ``blacklist`` are the
#: words ignored and its one-character entries the only characters that part
#: words. Plaid's text rules and the built-in tokenizer read it. See the
#: manual's "Changing a text's body".
IGNORED_TOKENS_KEY = 'ignoredTokens'


#: Project config key (False to hide): whether the project's tartan shows
#: beside its name. Absent means shown.
TARTAN_KEY = 'tartan'

#: Project config key holding the research settings, ``{telemetry}``. Client
#: events are recorded only while ``telemetry`` is True. See the manual's
#: "Research telemetry".
RESEARCH_KEY = 'research'


def read_research_telemetry(config):
    """Whether a project records research telemetry:
    ``config.plaid.research.telemetry`` is exactly True."""
    research = ((config or {}).get(PLAID_NAMESPACE) or {}).get(RESEARCH_KEY)
    return isinstance(research, dict) and research.get('telemetry') is True


class ROLES:
    """The fixed role inventory (attribute access mirrors JS ``ROLES.BASELINE``)."""
    BASELINE = 'baseline'
    SENTENCE = 'sentence'
    WORD = 'word'
    SYNTACTIC_WORD = 'syntactic-word'
    MORPHEME = 'morpheme'
    TIME_ALIGNMENT = 'time-alignment'


def read_role(config):
    """The role recorded on a layer's ``config``, or ``None``.

    Args:
        config: a layer's ``config`` dict (or None).
    """
    if not config:
        return None
    return (config.get(PLAID_NAMESPACE) or {}).get(ROLE_KEY)


def read_ignored_tokens(config):
    """The ignored-tokens rule on a word layer's ``config`` (see
    ``IGNORED_TOKENS_KEY``), or ``None``. The one reader of the key in Python.

    Args:
        config: a token layer's ``config`` dict (or None).
    """
    return ((config or {}).get(PLAID_NAMESPACE) or {}).get(IGNORED_TOKENS_KEY)


def find_by_role(layers, role):
    """The first layer in ``layers`` carrying ``role``, or ``None``.

    The single "find a layer by its role" primitive — build named finders
    (find the word token layer, etc.) on top of it. Returns ``None`` rather than
    guessing a fallback, so callers fail loudly on a missing/mistagged substrate
    instead of silently operating on the wrong layer.

    Args:
        layers: an iterable of layer dicts (each with an optional ``config``).
        role: the role to match (use a :class:`ROLES` constant).
    """
    for layer in layers or []:
        if read_role(layer.get('config')) == role:
            return layer
    return None
