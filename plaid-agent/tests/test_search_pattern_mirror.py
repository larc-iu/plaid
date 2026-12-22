"""The agent's search pattern compiler (igt/pattern_syntax.py and
igt/pattern_compile.py) against plaid-igt's own (src/search), pattern for
pattern.

search_pattern hands a person a pattern with its number of hits and a link
that runs it in the Search tab. That holds only while the two read a pattern
the same way, so every case here is compiled by both and compared whole: each
query it is counted with, or the message and the place of its error.

conformance.json holds the cases chosen by hand (test_search_pattern.py).
Here each of its patterns is also compiled for every other project of the file
and with every single character taken out, so a pattern breaks at every place
it can, and patterns are put together at random from the language's parts, so
that parts meet which nobody thought of putting side by side.
"""

import json
import os
import random
import subprocess

import pytest

from node_exe import node_or_skip
from plaid_agent.igt.pattern_compile import compile_search, word_value_spec
from plaid_agent.igt.pattern_syntax import SearchPatternError, field_name, quote

HERE = os.path.dirname(os.path.abspath(__file__))
RUNNER = os.path.join(HERE, 'search_pattern_mirror.mjs')

with open(os.path.join(HERE, '../../plaid-igt/src/search/conformance.json'), encoding='utf-8') as f:
    PROJECTS = json.load(f)['projects']
TARGETS = [p['project'] for p in PROJECTS]
PATTERNS = list(dict.fromkeys(c['pattern'] for p in PROJECTS for c in p['cases']))
#: Small, so that both the branch and the depth cap are met.
LIMITS = {'queryBranches': 24, 'queryClauseDepth': 7}

RULES = [None, {'type': 'unicodePunctuation'}, {'type': 'unicodePunctuation', 'whitelist': ['ʼ', "'", 'ab', '𐐨']},
         {'type': 'blacklist', 'blacklist': ['.', '***', 'uh-huh']}, {'type': 'blacklist', 'blacklist': []}]
NAMES = ['Gloss', 'Gloss (en)', 'form', 'Entry', 'a`b\\c', 'глосса', 'x1', '1x', '_a', 'é']
TEXTS = ['a', 'say "no"', 'back\\slash', 'two\nlines', 'a\tb', '?x']


def made_up(rng: random.Random) -> str:
    """A pattern from the language's parts, most of them right."""
    def value():
        return rng.choice(['"a"', '"?b"', '/^k/', '/n.t/i', '/a|b/'])

    def cond(unit, depth=0):
        fields = {'s': ['translation'], 'w': ['pos', '`Gloss (en)`', 'form', 'entry'],
                  'm': ['gloss', 'form', 'entry', 'Note', '`form`']}[unit]
        kind = rng.random()
        if depth < 2 and kind < .3:
            return rng.choice([' & ', ' | ']).join(cond(unit, depth + 1) for _ in range(rng.randint(2, 3)))
        if kind < .4:
            return f'!({cond(unit, depth + 1)})' if depth < 2 else f'!{rng.choice(fields)}'
        f = rng.choice(fields)
        return rng.choice([f, f'!{f}', f'{f}={value()}', f'{f}!={value()}',
                           f + '.prov = ' + rng.choice(['human', 'machine', 'contributed', 'verified', 'checked'])])

    names = iter('abcdefgh')
    given = []

    def item(unit, depth, bare):
        out = unit + (f'[{cond(unit)}]' if rng.random() < .7 else '[]')
        inner = {'s': 'wm', 'w': 'm', 'm': ''}[unit]
        if inner and depth < 2 and rng.random() < .35:
            u = rng.choice(inner)
            out += '{ ' + ', '.join(part(u, depth + 1) for _ in range(rng.randint(1, 2))) + ' }'
        out += rng.choice(['', '', '', '', '?', '*', '+', '{2}', '{1,3}', '{2,}']) if unit != 's' else ''
        if bare and out[-1] not in '?*' and rng.random() < .3:
            name = next(names, None)
            if name:
                given.append((name, unit))
                out += '@' + name
        return out

    def sequence(unit, depth, bare=True):
        items = []
        for _ in range(rng.randint(1, 3) if unit != 's' else 1):
            if rng.random() < .15 and depth < 2:
                alts = ' | '.join(sequence(unit, depth + 1, False) for _ in range(rng.randint(1, 2)))
                items.append(f'( {alts} )' + rng.choice(['', '?', '{1,2}', '+']))
            else:
                items.append(item(unit, depth, bare))
        return ''.join(x + (rng.choice([' ', ' ', ' .. ']) if i < len(items) - 1 else '')
                       for i, x in enumerate(items))

    def part(unit, depth):
        if rng.random() < .15:
            return '!' + item(unit, depth, False)
        return rng.choice(['', '', '^ ']) + sequence(unit, depth) + rng.choice(['', '', ' $'])

    out = sequence(rng.choice('sswwwmmm'), 0)
    ends = []
    if len(given) > 1 and rng.random() < .5:
        (a, ua), (b, ub) = given[:2]
        ends.append(f'{a}.{"form" if ua != "s" else "translation"} {rng.choice(["=", "!="])} '
                    f'{b}.{"entry" if ub != "s" else "translation"}')
    if rng.random() < .25:
        ends.append(rng.choice(['doc = "T"', 'doc != /x/', 'doc.genre = "story"', 'doc.`Told by` != "A"']))
    if ends:
        out += ' where ' + ' and '.join(ends)
    if rng.random() < .4:
        keys = [f'{n}.{"form" if u != "s" else "translation"}' for n, u in given[:2]] + ['doc']
        out += rng.choice([' count', ' count by ' + ', '.join(rng.sample(keys, rng.randint(1, len(keys))))])
    return out


def cases():
    rng = random.Random(20261222)
    whole = [(p, t) for p in PATTERNS for t in range(len(TARGETS))]
    cut = [(p[:i] + p[i + 1:], 0) for p in PATTERNS for i in range(len(p))]
    odd = ['w[]\x85m[]', 'w[]\u00a0w[]', 'm[gloss="𐐨"] 😀', 'w[ʼa="x"]', 'm[GLOẞ="x"]', 'let a = "x" let a = "y" m[]']
    return list(dict.fromkeys(whole + cut + [(p, 0) for p in odd] + [(made_up(rng), 0) for _ in range(1500)]))


def _py(pattern, target):
    scope = {'scope': {'projectIds': [target['projectId']]}}
    try:
        plan = compile_search(pattern, target, {'query_branches': LIMITS['queryBranches'],
                                                'query_clause_depth': LIMITS['queryClauseDepth']})
    except SearchPatternError as e:
        return {'error': {'message': e.message, 'line': e.line, 'col': e.col, 'sourceLine': e.source_line}}
    values = plan.values and {**plan.values, 'queries': [{**scope, **q} for q in plan.values['queries']]}
    return json.loads(json.dumps({
        'kind': plan.kind, 'results': plan.results, 'units': plan.units, 'byDoc': {**scope, **plan.by_doc},
        'sentences': plan.sentences and {**scope, **plan.sentences}, 'values': values or None}))


@pytest.fixture(scope='module')
def app(tmp_path_factory):
    node = node_or_skip('The search pattern mirror runs plaid-igt/src/search with it.')
    path = tmp_path_factory.mktemp('patterns') / 'cases.json'
    path.write_text(json.dumps({'targets': TARGETS, 'limits': LIMITS, 'cases': cases(), 'rules': RULES,
                                'names': NAMES, 'texts': TEXTS}), encoding='utf-8')
    run = subprocess.run([node, RUNNER, str(path)], capture_output=True, text=True, timeout=300)
    assert run.returncode == 0, run.stderr
    return json.loads(run.stdout)


def test_the_port_reads_every_pattern_as_the_search_tab_does(app):
    all_cases = cases()
    differ = []
    for (pattern, t), js in zip(all_cases, app['plans'], strict=True):
        py = _py(pattern, TARGETS[t])
        if js != py:
            differ.append(f'{pattern!r} (project {t})\n  js: {json.dumps(js, ensure_ascii=False)[:700]}\n'
                          f'  py: {json.dumps(py, ensure_ascii=False)[:700]}')
    assert not differ, f'{len(differ)} of {len(all_cases)} differ:\n' + '\n'.join(differ[:6])


def test_the_cases_reach_both_answers_and_every_kind(app):
    """A mirror whose cases all fail, or all compile, compares half the code."""
    kinds = [p.get('kind', 'error') for p in app['plans']]
    assert {k: kinds.count(k) > 100 for k in set(kinds)} == {
        'error': True, 'hits': True, 'values': True, 'count': True}
    assert any((p.get('values') or {}).get('distinct') for p in app['plans'])


def test_the_words_a_project_ignores_and_what_is_quoted_are_written_alike(app):
    assert [word_value_spec(r) for r in RULES] == app['wordValues']
    assert [field_name(n) for n in NAMES] == app['names']
    assert [quote(t) for t in TEXTS] == app['texts']
