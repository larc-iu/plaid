"""Where igt's built-in tokenizer (plaid-igt ``utils/tokenizationUtils.js``,
plaid-ui ``igtWordBreaks.js``) breaks a word, the one Python copy, which the
igt assistant and the ASR transcription read: its characters only. The words a write's new text
gets ("Tokenize new text") are the server's: a text write names the word layer
(``tokenize_layer``).

``plaid-agent/tests/test_igt_tokens_mirror.py`` runs the app's tokenizer over a
case table and compares.
"""

from bisect import bisect_right

from ...constraints import JS_TRIMMED
from .ignored import is_punct_char
from .punctuation_classes import WORD_BREAK

_BREAK_STARTS = [a for a, _ in WORD_BREAK]


def is_unicode_punctuation(c: str) -> bool:
    """The editor's rule for a punctuation character (tokenizationUtils.js),
    from the generated break class."""
    if len(c) != 1:
        return False
    i = bisect_right(_BREAK_STARTS, ord(c)) - 1
    return i >= 0 and ord(c) <= WORD_BREAK[i][1]


def _is_break_char(c: str, cfg) -> bool:
    """Does this character end a word (the editor's shouldTokenizeCharacter,
    with its exact punctuation class)? Unless whitelisted; or, under a
    blacklist config, a listed character that is punctuation. A listed letter
    ignores the token that is that letter, and cuts no word."""
    punct = is_unicode_punctuation(c)
    if not cfg:
        return punct
    if cfg.get('type') == 'unicodePunctuation':
        return punct and c not in (cfg.get('whitelist') or [])
    if cfg.get('type') == 'blacklist':
        return c in (cfg.get('blacklist') or []) and (punct or is_punct_char(c))
    return punct


def is_kept_out(c: str, cfg) -> bool:
    """Does a word typed against keep this character out of it? The server's
    text-edit rule (plaid-core ``ignored-rule``, ``:kept-out?``, Luke
    2026-11-11): under the word layer's ignored-tokens rule, a character
    the tokenizer breaks a word at, and under no rule none."""
    if not isinstance(cfg, dict) or cfg.get('type') not in ('unicodePunctuation', 'blacklist'):
        return False
    return _is_break_char(c, cfg)


# JavaScript's ``\s`` (what its ``trim`` strips) and NEL (U+0085), which the
# editor's tokenizer reads as whitespace (plaid-ui ``isWordSpace``, plaid-core
# ``space?``). Python's ``str.isspace`` differs at the edges: it takes the
# information separators U+001C to U+001F, and not U+FEFF.
WORD_SPACE = frozenset(JS_TRIMMED) | {'\x85'}


def is_js_space(c: str) -> bool:
    """Whitespace as the editor's tokenizer reads it (JavaScript's ``\\s``
    and NEL)."""
    return c in WORD_SPACE
