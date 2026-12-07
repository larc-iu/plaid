"""replace_in_field matches text typed as text, whole value, case counting,
by equality (SQLPERF 2c): the engine's index serves an equality, where the
anchored regex read every value of the layer. The rows are the regex's, which
the live half checks on near misses: a prefix, a suffix, another case,
another normal form, regex metacharacters, spaces at either end, a value that
begins with `?`, and stored values that are not strings.
"""

import unicodedata

import pytest
from fixtures import project_raw, lexicon_raw, VOCAB, TEXT_LAYER, SENT_LAYER, WORD_LAYER, MORPH_LAYER, GLOSS
from live import live_client, seed  # noqa: F401 - fixture

import test_igt_rules as tir
from plaid_agent.core.corpus import rx
from plaid_agent.igt import queries
from plaid_agent.igt.project import load_project
from plaid_agent.igt.workspace import Workspace


def nfc(s):
    return unicodedata.normalize('NFC', s)


def nfd(s):
    return unicodedata.normalize('NFD', s)


def test_only_a_whole_case_sensitive_literal_is_an_equality():
    assert queries.equal_value('PL', False, True, True) == 'PL'
    assert queries.equal_value('PL', True, True, True) is None
    assert queries.equal_value('PL', False, False, True) is None
    assert queries.equal_value('PL', False, True, False) is None


def _record(monkeypatch):
    seen = []
    real = queries.q_replace_matches

    def recording(ws, f, spec, cap, cond=None, equal=None):
        seen.append(equal)
        return real(ws, f, spec, cap, cond, equal)
    monkeypatch.setattr(queries, 'q_replace_matches', recording)
    return seen


def test_staging_and_approval_both_send_the_equality(monkeypatch):
    seen = _record(monkeypatch)
    sent = []
    store = {'sp-g1': 'VASP', 'sp-x2': 'VASP.3SG', 'sp-x3': 'X', 'sp-y1': 'VASP', 'sp-y2': 'VASP'}
    client, w = tir._ws(store)
    engine = client.query

    def query(body):
        sent.append(body)
        return engine(body)
    client.query = query
    out = tir._replace(w, 'VASP', 'ASP', whole=True)
    assert out.startswith('Planned'), out
    assert seen == ['VASP']
    tir._approved(client, w)
    assert seen == ['VASP', 'VASP'], 'approval found the rule again through the same read'
    spans = [b for b in sent if b.get('return') == 'entities' and b['where'][0][0] == 'span']
    assert spans and all(b['where'][0][2]['value'] == ['VASP'] for b in spans)


def test_the_equality_changes_only_the_value_term(monkeypatch):
    """The read is the regex's with its value term alone changed: covers,
    the token layer, the order and the limit are the same."""
    bodies = []
    client, w = tir._ws({'sp-g1': 'VASP'})
    engine = client.query

    def query(body):
        bodies.append(body)
        return engine(body)
    client.query = query
    f = w.project.field('Gloss')
    spec = rx('VASP', whole=True, case_sensitive=True)
    queries.q_replace_matches(w, f, spec, 20000)
    queries.q_replace_matches(w, f, spec, 20000, equal='VASP')
    a, b = bodies[-2], bodies[-1]
    assert a['where'][0][2]['value'] == spec and b['where'][0][2]['value'] == ['VASP']
    a['where'][0][2]['value'] = b['where'][0][2]['value'] = None
    assert a == b
    assert b['limit'] == 20001 and b['order_by'] == [['?t.doc'], ['?t.begin']]
    assert b['where'][1:] == [['covers', '?s', '?t'], ['token', '?t', {'layer': w.corpus.scope_layer('Word')}]]


def test_regex_mode_and_ignoring_case_keep_the_regex(monkeypatch):
    seen = _record(monkeypatch)
    client, w = tir._ws({'sp-g1': 'VASP', 'sp-y1': 'VASP'})
    tir._replace(w, '^VASP$', 'ASP', regex=True)
    tir._replace(w, 'VASP', 'ASP', whole=True, case_sensitive=False)
    tir._replace(w, 'VAS', 'AS')
    assert seen == [None, None, None]


# --- the same rows on a real core ---------------------------------------------

LITERALS = [
    'PL',
    'kai',
    nfc('pʰá'),
    nfd('pʰá'),
    nfc('ŋ̈ó'),
    'a.b*c+(d)[e]{2}^$|\\x?',
    '?PL',
    '3',
    'true',
    '',
    ' PL',
]


def _near_misses(lit):
    out = [lit, 'x' + lit, lit + 'x', lit.upper(), lit.lower(), lit.swapcase(), nfc(lit), nfd(lit),
           ' ' + lit, lit + ' ', lit + '\n', lit.strip(), lit + lit]
    return out


def _values():
    vals = []
    for lit in LITERALS:
        vals += _near_misses(lit)
    # A span's value is a string, a number, a boolean or null. A zero width
    # space inside a literal's text is another text.
    vals += [3, 3.0, True, None, '"PL"', 'P' + chr(0x200b) + 'L']
    seen, out = set(), []
    for v in vals:
        k = repr(v)
        if k not in seen:
            seen.add(k)
            out.append(v)
    return out


def _document(values):
    words = [f'w{i}' for i in range(len(values))]
    body = ' '.join(words) + '.'
    toks, spans, at = [], [], 0
    for i, word in enumerate(words):
        toks.append({'id': f'w-{i}', 'begin': at, 'end': at + len(word)})
        spans.append({'id': f'sp-{i}', 'value': values[i], 'tokens': [f'w-{i}']})
        at += len(word) + 1
    return {
        'id': 'd1', 'name': 'Near misses', 'version': 1,
        'text_layers': [{
            'id': TEXT_LAYER, 'name': 'Text', 'text': {'id': 'text1', 'body': body},
            'token_layers': [
                {'id': SENT_LAYER, 'tokens': [{'id': 's-1', 'begin': 0, 'end': len(body)}], 'span_layers': []},
                {'id': WORD_LAYER, 'tokens': toks, 'span_layers': [{'id': GLOSS, 'spans': spans}]},
                {'id': MORPH_LAYER, 'tokens': [], 'span_layers': []},
            ]}],
    }


@pytest.fixture(scope='module')
def near(live_client):
    values = _values()
    s = seed(live_client, project_raw(), {'d1': _document(values)}, {VOCAB: lexicon_raw()})
    yield s, values
    s.delete()


@pytest.mark.parametrize('lit', LITERALS, ids=[repr(x) for x in LITERALS])
def test_the_equality_finds_the_rows_the_regex_finds(near, lit):
    s, values = near
    ws = Workspace(s.client, load_project(s.client, s.project_id))
    f = ws.project.field('Gloss')
    spec = rx(lit, whole=True, case_sensitive=True)

    def ids(rows):
        return [(r[0]['id'], r[1]['id']) for r in rows]
    by_regex = ids(queries.q_replace_matches(ws, f, spec, 20000))
    by_equal = ids(queries.q_replace_matches(ws, f, spec, 20000, equal=lit))
    stored_number = [(sp, tok) for sp, tok in by_regex if sp not in by_equal_spans(by_equal)]
    if lit == '3':
        # The one known difference: the regex read the JSON number 3 as the
        # text "3" and matched it, and the replacement then failed as a fault
        # on a value that is not a string. The equality leaves the number out.
        assert len(stored_number) == 1
        assert by_equal == [r for r in by_regex if r not in stored_number]
    else:
        assert by_equal == by_regex
    # The literal itself is stored, so the comparison is never of two empty reads.
    if lit != '':
        assert by_equal


def by_equal_spans(rows):
    return {sp for sp, _tok in rows}


def test_a_stored_number_is_the_one_difference(near):
    s, values = near
    ws = Workspace(s.client, load_project(s.client, s.project_id))
    f = ws.project.field('Gloss')
    rows = queries.q_replace_matches(ws, f, rx('3', whole=True, case_sensitive=True), 20000, equal='3')
    assert sorted(r[0]['value'] for r in rows) == ['3']
