"""The search_pattern tool (igt/patterns.py) and the language it reads: every
case of plaid-igt's ``src/search/conformance.json``, which both readers of the
language are held to, what the tool answers, and the card it puts on the
reply."""

import json
import os

import pytest

from fixtures import FakeClient, document_raw, fake_ws
from plaid_client import PlaidAPIError

from plaid_agent.core.trace import META, READ
from plaid_agent.igt.pattern_compile import compile_search
from plaid_agent.igt.pattern_syntax import SearchPatternError, field_name, letter_cases
from plaid_agent.igt.patterns import MAX_CARDS, t_search_pattern
from plaid_agent.igt.toolkit import JOB_LEFT_OUT, TOOLS, WRITE_TOOLS, call_tool
from plaid_agent.igt.trace import TRACER

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, '../../plaid-igt/src/search/conformance.json'), encoding='utf-8') as f:
    PROJECTS = json.load(f)['projects']
CASES = [(p['project'], c) for p in PROJECTS for c in p['cases']]
LETTER_CASES = PROJECTS[0]['letterCases']


def _read(pattern, project):
    try:
        plan = compile_search(pattern, project)
    except SearchPatternError as e:
        return {'error': {'line': e.line, 'col': e.col, 'message': e.message}}
    out = {'results': plan.results, 'where': plan.where}
    if plan.kind == 'count':
        out['output'] = 'count'
    elif plan.kind == 'values':
        scope = {'projectIds': [project['projectId']]}
        out['output'] = {**plan.values, 'queries': [{'scope': scope, **q} for q in plan.values['queries']]}
    return json.loads(json.dumps(out))


@pytest.mark.parametrize('project, case', CASES, ids=[f'{i}: {c["about"]}' for i, (_, c) in enumerate(CASES)])
def test_the_conformance_file(project, case):
    expected = {k: v for k, v in case.items() if k not in ('about', 'pattern')}
    assert _read(case['pattern'], project) == expected


@pytest.mark.parametrize('case', LETTER_CASES, ids=[c['about'] for c in LETTER_CASES])
def test_the_values_looked_up_in_other_letter_cases(case):
    assert letter_cases(case['pattern']) == case['found']


# --- the tool ------------------------------------------------------------------
# The fixture: "gam ada" and "gam baba" in Text 1, each word one morpheme but
# the first gam, which is ga-m.

def _ws(client=None):
    return fake_ws(client or FakeClient())


def _call(ws, action, pattern=None):
    return call_tool(ws, 'search_pattern', {'action': action, **({'pattern': pattern} if pattern else {})})


def test_a_checked_pattern_is_counted_and_shown_to_nobody():
    ws = _ws()
    out = _call(ws, 'check', 'w[form="gam"]')
    assert out.startswith('The pattern “w[form="gam"]” reads. '), out
    assert 'The user has not seen it.' in out
    assert ws.search_cards == []


def test_a_shown_pattern_is_on_the_reply_with_its_count():
    ws = _ws()
    checked, shown = (_call(ws, a, '  w[form="gam"]\n') for a in ('check', 'show'))
    (card,) = ws.search_cards
    hits = sum(1 for s in ws.doc('d1').sentences for w in s.words if w.surface == 'gam')
    assert hits and card == {'project': 'p1', 'pattern': 'w[form="gam"]', 'kind': 'hits', 'hits': hits,
                             'documents': card['documents'], 'sentences': card['sentences']}
    said = f'{hits} hit{"s (words)" if hits > 1 else " (word)"} in {card["sentences"]} sentence'
    assert said in checked and said in shown
    # Shown again it is the same card, and a second pattern another.
    _call(ws, 'show', 'w[form="gam"]')
    _call(ws, 'show', 's[]')
    assert [c['pattern'] for c in ws.search_cards] == ['w[form="gam"]', 's[]']
    assert 'sentences' not in ws.search_cards[1]


@pytest.mark.parametrize('pattern, said', [
    ('w[]', '4 hits (words) in 2 sentences in 1 document'),
    ('w{ m[] m[] }', '2 hits (words) in 2 sentences in 1 document'),
    ('m[] .. m[]', '4 hits (pairs of morphemes) in 2 sentences in 1 document'),
    ('w[] w[] w[]', '1 hit (set of 3 words) in 1 sentence in 1 document'),
    ('( w[] | w[] w[] )', '6 hits (sets of 1 to 2 words) in 2 sentences in 1 document'),
    ('( w[] | m[] )', '9 hits (words or morphemes) in 2 sentences in 1 document'),
    ('w[]@a count by a.form', '4 distinct values, 4 occurrences (words) in 2 sentences'),
    ('s{ m[] .. m[] }', '2 hits (sentences) in 1 document'),
])
def test_a_count_names_what_it_counts_and_the_sentences_they_are_in(pattern, said):
    checked, shown = (_call(_ws(), a, pattern) for a in ('check', 'show'))
    assert said in checked and said in shown, checked


def test_a_check_says_how_to_find_sentences_instead():
    said = 'The count is of pairs of morphemes: if the user asked for sentences, wrap the units in s{ }'
    assert said in _call(_ws(), 'check', 'm[] .. m[]')
    assert 'if the user asked for sentences' not in _call(_ws(), 'check', 's{ m[] .. m[] }')
    assert 'Where the user asks for sentences, wrap the units in s{ }, which finds each sentence once.' in \
        _call(_ws(), 'help')


def test_a_count_by_says_its_rows():
    ws = _ws()
    out = _call(ws, 'show', 'w[]@a count by a.form')
    words = [w.surface for s in ws.doc('d1').sentences for w in s.words]
    (card,) = ws.search_cards
    assert card['kind'] == 'values' and card['hits'] >= len(words) and card['values'] >= len(set(words))
    assert f'gam {words.count("gam")}' in out, out


@pytest.mark.parametrize('action', ['check', 'show'])
def test_a_value_the_project_has_in_another_letter_case_is_said_with_its_count(action):
    ws = _ws()
    n = sum(1 for s in ws.doc('d1').sentences for w in s.words if w.surface == 'gam')
    said = (f' form="GAM" matches its exact case only. This project also has "gam" {n} time{"" if n == 1 else "s"}. '
            'For any case write form=/^GAM$/i.')
    assert said in _call(ws, action, 's{ ^ w[form="GAM"] }')
    assert '`Morph Gloss`="erg" matches its exact case only. This project also has "ERG" 1 time.' in \
        _call(ws, action, 'm[`Morph Gloss`="erg"]')
    for silent in ('w[form="gam"]', 'w[form="GAM" | form="gam"]', 'w[form=/^GAM$/]', 'w[form!="GAM"]'):
        assert 'exact case' not in _call(ws, action, silent), silent


def test_letter_cases_the_server_gives_up_on_do_not_lose_the_count(monkeypatch):
    ws, real = _ws(), FakeClient.query

    def query(self, body):
        if body['return']['group'] == ['?r1.value']:
            raise PlaidAPIError('Query timed out', status=422, response_data={'code': 'query-timeout'})
        return real(self, body)
    monkeypatch.setattr(FakeClient, 'query', query)
    out = _call(ws, 'check', 'w[form="GAM"]')
    assert '0 hits' in out and 'Other letter cases were not all counted' in out, out


def _homonyms_linked():
    """The fixture with three morphemes linked to the two entries spelled gam,
    one to the first and two to the second."""
    doc = document_raw()
    morphemes = doc['text_layers'][0]['token_layers'][2]
    morphemes['vocabs'][0]['vocab_links'] += [
        {'id': f'l-g{i}', 'vocab_item': {'id': entry, 'form': 'gam'}, 'tokens': [token]}
        for i, (entry, token) in enumerate([('vi-gam', 'm-2'), ('vi-gam2', 'm-4a'), ('vi-gam2', 'm-4b')])]
    return _ws(FakeClient(documents={'d1': doc}))


def test_a_count_of_entries_says_how_each_homonym_is_searched_for():
    ws = _homonyms_linked()
    out = _call(ws, 'check', 'm[entry]@a count by a.entry')
    assert '"gam#2" (entry="gam" & entry.id="vi-gam2") 2' in out, out
    assert '"gam#1" (entry="gam" & entry.id="vi-gam") 1' in out, out
    assert '"-di" 1' in out, out


def test_a_card_counts_the_one_entry_its_id_names():
    ws = _homonyms_linked()
    for pattern in ('m[entry="gam"]', 'm[entry="gam" & entry.id="vi-gam"]', 'm[entry="gam" & entry.id="vi-gam2"]',
                    'm[entry.id!="vi-gam2"]'):
        assert _call(ws, 'show', pattern).startswith('On your reply'), pattern
    assert [c['hits'] for c in ws.search_cards] == [3, 1, 2, 2]


def test_an_entry_that_is_gone_is_refused():
    ws = _homonyms_linked()
    out = _call(ws, 'show', 'm[entry="gam" & entry.id="gone"]')
    assert out.startswith('Error: Line 1, column 26: No entry in the lexicons of this project has this id'), out
    assert ws.search_cards == []


def test_an_entry_respelled_is_found_by_its_id_and_named_as_it_is():
    ws = _homonyms_linked()
    out = _call(ws, 'check', 'm[entry="net" & entry.id="vi-gam2"]')
    assert '2 hits (morphemes) in ' in out and 'The entry with id "vi-gam2" is "gam#2".' in out, out
    # A spelling anywhere else is a test like the rest.
    assert '0 hits (morphemes) in ' in _call(ws, 'check', 'm[entry.id="vi-gam2" & entry="net"]')


@pytest.mark.parametrize('pattern, said', [
    ('w[form="gam"', 'Line 1, column 13: Expected “]” to close the bracket of line 1, column 2, but found the end '
                     'of the pattern\n  w[form="gam"\n              ^'),
    ('w[mood="x"]', 'Line 1, column 3: A word has no field “mood”. The fields of a word are “form”'),
])
@pytest.mark.parametrize('action', ['check', 'show'])
def test_a_pattern_that_does_not_read_here_is_refused_and_never_shown(action, pattern, said):
    ws = _ws()
    out = _call(ws, action, pattern)
    assert out.startswith('Error: ' + said), out
    assert ws.search_cards == []


def test_a_pattern_the_server_gives_up_on_is_not_shown(monkeypatch):
    ws = _ws()

    def give_up(body):
        raise PlaidAPIError('Query timed out', status=422, response_data={'code': 'query-timeout'})
    monkeypatch.setattr(ws.client, 'query', give_up)
    out = _call(ws, 'show', 'w[]')
    assert 'gave up on this pattern after' in out and 'Narrow it' in out, out
    assert ws.search_cards == []


def test_a_pattern_with_half_a_character_gets_no_card():
    """No address can hold one, so the page failed on drawing the card's link."""
    ws = _ws()
    out = _call(ws, 'show', 'w[form="\ud83d"]')
    assert out.startswith('Error: The pattern holds half of a character'), out
    assert ws.search_cards == []
    assert _call(ws, 'show', 'w[form="\U0001f600"]').startswith('On your reply')


def test_a_reply_shows_five_searches_at_most():
    ws = _ws()
    for i in range(MAX_CARDS):
        assert _call(ws, 'show', f'w[form="x{i}"]').startswith('On your reply')
    assert 'already shows 5 searches' in _call(ws, 'show', 'w[]')
    # One already there can be shown again.
    assert _call(ws, 'show', 'w[form="x0"]').startswith('On your reply')
    assert len(ws.search_cards) == MAX_CARDS


def test_the_manual_is_the_guides_and_names_this_projects_fields():
    ws = _ws()
    text = _call(ws, 'help')
    fields = {scope: [f.base_name for f in ws.project.fields.values() if f.scope == scope]
              for scope in ('Word', 'Morpheme', 'Sentence')}
    for names in fields.values():
        assert names and all(field_name(n) in text for n in names)
    for said in ('Conditions, inside square brackets:', '`gloss.prov = machine`', 'What is counted:'):
        assert said in text
    # Every pattern among the guide's examples reads as the manual writes it.
    target = {**CASES[0][0], 'fields': {'s': [{'id': 't', 'name': 'Translation'}], 'w': [{'id': 'p', 'name': 'POS'}],
                                        'm': [{'id': 'g', 'name': 'Gloss'}]}}
    examples = [line.split(' | ')[0].strip('`') for line in text.split('\n') if line.startswith('`')]
    patterns = [e for e in examples if e[:2] in ('w{', 'w[', 's{', 's[', 'm[') and e != 'm[]@a']
    assert len(patterns) > 9
    for p in patterns:
        compile_search(p, target)
    assert 'w[pos="v"]{ !m[gloss=/PST|PRS/] }' in patterns
    assert 'w[`Part of Speech`="v"]' in text


def test_the_manual_offers_no_morphemes_where_they_are_off():
    ws = _ws()
    assert '\n  m (morpheme): ' in _call(ws, 'help')
    ws.project.morphemes_shown = False
    text = _call(ws, 'help')
    assert '\n  m (morpheme): ' not in text and 'write no m.' in text


def test_the_schema_is_short_and_a_job_is_not_offered_it():
    schema = next(t for t in TOOLS if t['function']['name'] == 'search_pattern')
    assert len(json.dumps(schema)) < 600
    assert 'search_pattern' in JOB_LEFT_OUT and 'search_pattern' not in WRITE_TOOLS


def test_the_steps_say_what_was_done():
    assert TRACER.describe('search_pattern', {'action': 'help'}) == 'Read how search patterns work'
    assert 'Checked the search' in TRACER.describe('search_pattern', {'action': 'check', 'pattern': 'w[]'})
    assert 'Wrote the search' in TRACER.describe('search_pattern', {'action': 'show', 'pattern': 'w[]'})
    assert TRACER.call_kind('search_pattern', {'action': 'help'}) == META
    assert TRACER.call_kind('search_pattern', {'action': 'show', 'pattern': 'w[]'}) == READ


def _turn(monkeypatch, script):
    """A turn through the service, its model's answers from ``script``, and
    the reply it recorded."""
    from plaid_agent.core import agent
    from test_service_flow import Helper, _request, _seed, _service
    client = FakeClient()
    store = _seed(client)
    script = iter(script)

    def complete(*_args, **_kw):
        said = next(script)
        if isinstance(said, Exception):
            raise said
        return said
    monkeypatch.setattr(agent, '_complete', complete)
    helper = Helper()
    _service().process_request(_request(client), helper)
    return helper, store.load('c1')[0]['display'][-1]


SHOW = ('search_pattern', {'action': 'show', 'pattern': 'w[form="gam"]'})


def test_the_card_is_on_the_reply_the_service_records(monkeypatch):
    from test_nothing_planned import _reply
    helper, item = _turn(monkeypatch, [_reply(SHOW), _reply(text='Here it is.')])
    assert not helper.errors
    assert item['text'] == 'Here it is.' and item['plan'] is None
    assert [c['pattern'] for c in item['searches']] == ['w[form="gam"]']


def test_a_reply_with_no_search_has_none(monkeypatch):
    from test_nothing_planned import _reply
    _helper, item = _turn(monkeypatch, [_reply(('search_pattern', {'action': 'check', 'pattern': 'w[]'})),
                                        _reply(text='`w[]` finds every word.')])
    assert item['kind'] == 'assistant' and item['text'] and 'searches' not in item


def test_the_card_outlives_a_model_that_fails_after_it(monkeypatch):
    from test_nothing_planned import _reply
    _helper, item = _turn(monkeypatch, [_reply(SHOW), ValueError('no more')])
    assert item['kind'] == 'assistant' and item['failed'] is True
    assert [c['pattern'] for c in item['searches']] == ['w[form="gam"]']


def test_a_search_of_another_project_is_on_this_reply_and_names_that_project():
    from types import SimpleNamespace
    home, there = _ws(), _ws()
    home.reach = there.reach = SimpleNamespace(home=home)
    t_search_pattern(there, 'show', 'w[form="gam"]')
    assert there.search_cards == [] and home.search_cards[0]['project'] == there.project.id
    assert home.search_cards[0]['project_name'] == there.project.name
