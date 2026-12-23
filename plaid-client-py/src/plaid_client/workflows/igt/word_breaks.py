"""Where igt's built-in tokenizer (plaid-igt ``utils/tokenizationUtils.js``,
plaid-ui ``igtWordBreaks.js``) breaks a word, the one Python copy, which the
igt assistant and the ASR transcription read. The words a write's new text
gets ("Tokenize new text") are the server's: a text write names the word layer
(``tokenize_layer``).

``plaid-agent/tests/test_igt_tokens_mirror.py`` runs the app's tokenizer over a
case table and compares.
"""

import unicodedata
from bisect import bisect_right
from typing import List

from .ignored import is_punct_char, is_token_ignored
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
_JS_SPACE = frozenset('\t\n\v\f\r \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006'
                      '\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff')


def is_js_space(c: str) -> bool:
    """Whitespace as the editor's tokenizer reads it (JavaScript's ``\\s``
    and NEL)."""
    return c in _JS_SPACE


# The default-ignorable characters that are neither Cc nor Cf, and the format
# characters that are drawn (plaid-core ``invisible-only``).
_IGNORABLE = [(0x34f, 0x34f), (0x115f, 0x1160), (0x17b4, 0x17b5), (0x180b, 0x180d), (0x180f, 0x180f),
              (0x2065, 0x2065), (0x3164, 0x3164), (0xfe00, 0xfe0f), (0xffa0, 0xffa0), (0xfff0, 0xfff8),
              (0xe0000, 0xe0fff)]
_DRAWN_FORMAT = frozenset('\u0600\u0601\u0602\u0603\u0604\u0605\u06dd\u070f\u0890\u0891\u08e2'
                          '\U000110bd\U000110cd')


def is_invisible(s: str) -> bool:
    """Does ``s`` hold no character a reader sees (plaid-ui ``isInvisible``):
    whitespace, control and format characters such as the marks that set a
    text's direction, and the other default-ignorable ones?"""
    return all(c not in _DRAWN_FORMAT
               and (c in _JS_SPACE or unicodedata.category(c) in ('Cc', 'Cf')
                    or any(a <= ord(c) <= b for a, b in _IGNORABLE))
               for c in s)


def split_words(text: str, begin: int, end: int, cfg) -> List[tuple]:
    """(begin, end) word ranges inside one sentence: whitespace and break
    characters separate words; break characters are not tokens (they stay in
    the gap), and neither is a run the config ignores or one that shows
    nothing, as in the editor."""
    out = []

    def add(b, e):
        b, e = _trimmed(text, b, e)
        if not is_invisible(text[b:e]) and not is_token_ignored(text[b:e], cfg):
            out.append((b, e))

    i = begin
    cur = begin
    while i < end:
        c = text[i]
        if c in _JS_SPACE or _is_break_char(c, cfg):
            if i > cur:
                add(cur, i)
            i += 1
            while i < end and text[i] in _JS_SPACE:
                i += 1
            cur = i
        else:
            i += 1
    if cur < end:
        add(cur, end)
    return out


def _trimmed(text, b, e):
    while b < e and text[b] in _JS_SPACE:
        b += 1
    while e > b and text[e - 1] in _JS_SPACE:
        e -= 1
    return (b, e)
