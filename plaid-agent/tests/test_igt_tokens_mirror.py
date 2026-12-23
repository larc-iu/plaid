"""The Python copies of plaid-igt's ignored-token rule and word splitter
against the app's own.

Word references (``s3.w2``) count words past the tokens the ignored-token rule
leaves out, and the agent cuts text into words as the editor does. Both
are copies of plaid-igt's JavaScript, and a copy drifts silently: the Python
ones read the zero morph as punctuation and compared whole tokens to the
letter-like list long after the app stopped (R1-DEBT-CORE-2), so a document
holding such a token had every later word reference off by one. This runs the
app's modules over one case table and compares every answer. It skips only
where node cannot run.
"""

import json
import os
import subprocess

import pytest

from node_exe import node_or_skip
from plaid_agent.igt.project import split_words
from plaid_client.workflows.igt.word_breaks import split_words as client_split_words
from plaid_client.workflows.igt import is_token_ignored
from plaid_client.workflows.igt.punctuation_classes import LETTER_SYMBOLS, PICTOGRAPHIC, PUNCT_OR_SYMBOL

HERE = os.path.dirname(os.path.abspath(__file__))
RUNNER = os.path.join(HERE, 'igt_tokens_mirror.mjs')

PUNCT = {'type': 'unicodePunctuation', 'whitelist': []}
CONFIGS = [
    None,
    PUNCT,
    {'type': 'unicodePunctuation', 'whitelist': ["'"]},
    {'type': 'unicodePunctuation', 'whitelist': ["'", '?', '-ab']},
    {'type': 'unicodePunctuation'},
    {'type': 'blacklist', 'blacklist': ['.', '--', 'x']},
    # Both lists are stored (ruling 21), and only the one `type` names is read.
    {'type': 'unicodePunctuation', 'whitelist': ["'"], 'blacklist': ['.', 'x']},
    {'type': 'blacklist', 'whitelist': ["'", '?'], 'blacklist': ["'", '--']},
    {'type': 'something-else'},
]
TOKENS = [
    '', '.', '...', ',', '?!', "'", "'.", "''", '-', '--', '-ab', 'x', 'ab', "k'a", '∅', '∅.', 'Ø', '0',
    '😀', '👍🏽', '©', '®', '™', '‼', '↔', '⌚', '〰', '〽', '⁉', '→', '=', '+', '$', '€', '§', '¶',
    '«', '»', '¿', '¡', '–', '—', '…', '。', '、', '、。', '٪', '٫', '·', '•', '★', '☆', '♪', '✓',
    'ʼ', '’', '‍', '¨', '^', '`', '~', '|', '\\', '°', '±', '×', '÷',
    # New in Unicode 16, which the app's node has and Python 3.12's
    # unicodedata (15.0) does not (REV-AGENT F2): Garay hyphen, a
    # legacy-computing symbol, a control picture.
    '\U00010d6e', '\U0001cc00', '\u2427', 'ab\U00010d6e',
    # Tone letters and skin-tone modifiers, letters since H16-7, and Sk
    # symbols that stay symbols.
    '˥˩', 'ma˥˩', 'ma˥˩.', '˧ma', '꜒꜖', '꜠', '˹', '🏽', '🏻🏿', '˄', '˭', '˸', '꞉',
]
TEXTS = [
    "Ali-di gam akuna.", "k'a b'ok?", "¿Qué tal? Bien.", "ab`cd ef", "a∅b ∅ c",
    "don't stop", "x--y x", "3.14 is pi", "« bonjour »", "hello  world ", " lead",
    "👍🏽 ok", "a→b c", "na=ka ta", "co-op", "a\tb c", "水。火、土", "𝑥y z",
    # Whitespace to JavaScript's \s and not to Python's isspace, and back.
    "a﻿b c", "a\x85b c", "a\x1cb c", "a　b c",
    "ma ˥˩ pa", "ma˥˩ pa꜒. 👍🏽 🏽",
    # A listed letter cuts no word that holds it, and is no word alone.
    "the text next x box, x.",
    # Direction marks alone between breaks, a soft hyphen, a variation
    # selector, and a drawn Arabic number sign.
    "هذا كتاب.\u200f وهذا\u200f قلم", "مدينة (Paris)\u200f \u202b جميلة", "a \u00ad b \ufe0f \u0600 \u3164",
    "a → b -- c",
]

@pytest.fixture(scope='module')
def app(tmp_path_factory):
    node = node_or_skip('the ignored-token mirror')
    path = tmp_path_factory.mktemp('mirror') / 'cases.json'
    path.write_text(json.dumps({'configs': CONFIGS, 'tokens': TOKENS, 'texts': TEXTS}))
    run = subprocess.run([node, RUNNER, str(path)], capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stderr
    return json.loads(run.stdout)


def test_both_read_the_same_character_table(app):
    """The rule's classes are one generated table, pinned to one Unicode
    version, not the runtime's: node 24.21 (Unicode 17) reads ★ as no
    pictograph where the table, and node 24.1, read it as one."""
    assert [list(r) for r in PUNCT_OR_SYMBOL] == app['tables']['punctOrSymbol']
    assert [list(r) for r in PICTOGRAPHIC] == app['tables']['pictographic']
    assert [list(r) for r in LETTER_SYMBOLS] == app['tables']['letterSymbols']


def test_is_token_ignored_answers_as_the_app_does(app):
    for cfg, answers in zip(CONFIGS, app['ignored']):
        for token, expected in zip(TOKENS, answers):
            assert is_token_ignored(token, cfg) == expected, (token, cfg)


def test_trim_ignored_edges_answers_as_the_app_does(app):
    """analyze_sentence and set_analysis read a word without the punctuation
    the app trims off a lexicon form (AS, 2026-11-14)."""
    from plaid_agent.igt.tools import trim_ignored_edges
    for cfg, answers in zip(CONFIGS, app['trimmed']):
        for token, expected in zip(TOKENS + TEXTS, answers):
            assert trim_ignored_edges(token, cfg) == expected, (token, cfg)


def test_the_word_break_class_is_the_editors_on_every_code_point(app):
    """The splitter's punctuation class is a hand copy of the editor's: it
    once kept two Sharada code points the editor had dropped."""
    from plaid_client.workflows.igt.word_breaks import is_unicode_punctuation
    out = []
    for cp in range(0x110000):
        if 0xD800 <= cp <= 0xDFFF:
            continue
        if not is_unicode_punctuation(chr(cp)):
            continue
        if out and out[-1][1] == cp - 1:
            out[-1][1] = cp
        else:
            out.append([cp, cp])
    assert out == app['tables']['breaks']


def test_the_agent_splits_with_the_clients_splitter():
    assert split_words is client_split_words


def test_split_words_cuts_text_as_the_editor_does(app):
    for cfg, answers in zip(CONFIGS, app['words']):
        for text, expected in zip(TEXTS, answers):
            assert [list(r) for r in split_words(text, 0, len(text), cfg)] == expected, (text, cfg)


def test_what_a_word_keeps_out_is_the_tokenizer_break_under_a_rule():
    """The server keeps a character out of a word typed against when the word
    layer's rule has the tokenizer break a word at it, and under no rule
    nothing (plaid-core ``:kept-out?``, Luke 2026-11-11). The assistant's
    retype card reads it from here."""
    from plaid_client.workflows.igt.word_breaks import is_kept_out
    cases = [
        (',', PUNCT, True), ('¿', PUNCT, True), ('=', PUNCT, True), ('-', PUNCT, True),
        ('→', PUNCT, False), ('a', PUNCT, False), (' ', PUNCT, False),
        ("'", {'type': 'unicodePunctuation', 'whitelist': ["'"]}, False),
        ('.', {'type': 'blacklist', 'blacklist': ['.', '--']}, True),
        (',', {'type': 'blacklist', 'blacklist': ['.', '--']}, False),
        (',', {'type': 'blacklist', 'blacklist': []}, False),
        ('x', {'type': 'blacklist', 'blacklist': ['x']}, False),
        (',', None, False), (',', {'type': 'something-else'}, False),
    ]
    for c, cfg, want in cases:
        assert is_kept_out(c, cfg) is want, (c, cfg)
