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

import copy
import json
import os
import random
import subprocess

import pytest

from fixtures import FakeClient, project_raw
from node_exe import node_or_skip
from plaid_agent.igt.pattern_compile import compile_search, search_target, word_value_spec
from plaid_agent.igt.pattern_syntax import SearchPatternError, field_name, letter_cases, quote
from plaid_agent.igt.project import load_project

HERE = os.path.dirname(os.path.abspath(__file__))
RUNNER = os.path.join(HERE, 'search_pattern_mirror.mjs')

with open(os.path.join(HERE, '../../plaid-igt/src/search/conformance.json'), encoding='utf-8') as f:
    PROJECTS = json.load(f)['projects']
TARGETS = [p['project'] for p in PROJECTS]
PATTERNS = list(dict.fromkeys(c['pattern'] for p in PROJECTS for c in p['cases']))
#: Small, so that both the branch and the depth cap are met.
LIMITS = {'queryBranches': 24, 'queryClauseDepth': 7}

RULES = [None, {'type': 'unicodePunctuation'}, {'type': 'unicodePunctuation', 'whitelist': ['ʼ', "'", 'ab', '𐐨']},
         {'type': 'blacklist', 'blacklist': ['.', '***', 'uh-huh']}, {'type': 'blacklist', 'blacklist': []},
         {'type': 'blacklist', 'blacklist': ['ọ̀rẹ́', 'á', 'ɛ́', 'uh']}]
NAMES = ['Gloss', 'Gloss (en)', 'form', 'Entry', 'a`b\\c', 'глосса', 'x1', '1x', '_a', 'é']
#: Read with no limits from a server, each of a length on either side of a cap
#: the compiler keeps itself: ways to combine, tables in a join, conditions one
#: after another, clauses in all.
UNCAPPED = [*(f'm[] {"m[]? " * n}m[]' for n in range(1, 9)),
            *(f'm[{" & ".join([test] * n)}]' for test, most in (('gloss="a"', 30), ('entry="a"', 20), ('gloss', 210))
              for n in range(1, most)),
            *(f'm[{" & ".join([test] * n)}]' for test in ('entry.id="01a0-ka-1"', 'entry.id!="01a0-ka-1"')
              for n in range(1, 40)),
            *(f's{{ {", ".join(["m[form]"] * n)} }}' for n in range(200, 420, 4))]
#: One character everywhere a space, a name, a text or an escape may be.
ODD = [chr(c) for r in (range(0x20), range(0x7f, 0xc0), range(0x2000, 0x2070)) for c in r] + list('«»„‘’rtn"/`')
#: The entries of the first project of the table, one text that is no id.
IDS = ['01a0-ka-1', '01a0-ka-2', 'gone']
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
        if f == 'entry' and rng.random() < .4:
            by_id = f'entry.id{rng.choice(["=", "=", "!="])}"{rng.choice(IDS[:2] * 9 + IDS)}"'
            spelled = f'entry="{rng.choice(["ka", "a"])}"'
            return rng.choice([by_id, f'{spelled} & {by_id}', f'({spelled} & {by_id})', f'{by_id} & {spelled}',
                               f'{spelled} & {rng.choice(fields)} & {by_id}'])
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
    odd += [form.format(c) for c in ODD for form in ('w[]{}m[]', 'w[pos="{}"]', 'w[pos="\\{}"]', 'w[pos=/\\{}/i]')]
    return list(dict.fromkeys(whole + cut + [(p, 0) for p in odd] + [(made_up(rng), 0) for _ in range(1500)]))


def projects():
    """The fixture project, and what a project may have or lack that a pattern
    sees."""
    bare, full = copy.deepcopy(project_raw()), copy.deepcopy(project_raw())
    bare['vocabs'] = []
    bare['config'] = {}
    sentence, word, morpheme = bare['text_layers'][0]['token_layers']
    word['config'] = {'plaid': {'role': 'word'}}
    bare['text_layers'][0]['token_layers'] = [sentence, word]
    sentence, word, morpheme = full['text_layers'][0]['token_layers']
    full['config'] = {'igt': {'documentMetadata': [{'name': 'told_by'}, {'name': 'Told by', 'tagset': 'T'}]}}
    word['config']['plaid']['ignoredTokens'] = {'type': 'blacklist', 'blacklist': ['.', 'uh']}
    word['span_layers'] += [
        {'id': f'x{i}', 'name': name, 'config': {'igt': {'scope': 'Word'}}}
        for i, name in enumerate(['Morph Gloss', 'gloss', ' POS ', 'form'])]
    word['span_layers'].append({'id': 'none', 'name': 'No scope', 'config': {}})
    return [project_raw(), bare, full]


def _py(pattern, target, limits=LIMITS):
    scope = {'scope': {'projectIds': [target['projectId']]}}
    try:
        plan = compile_search(pattern, target, limits and {'query_branches': limits['queryBranches'],
                                                           'query_clause_depth': limits['queryClauseDepth']})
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
    path.write_text(json.dumps({'targets': TARGETS, 'limits': LIMITS, 'cases': cases(), 'uncapped': UNCAPPED,
                                'rules': RULES, 'names': NAMES, 'texts': TEXTS, 'projects': projects()}), encoding='utf-8')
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


def test_the_port_looks_up_the_same_values_in_other_letter_cases(app):
    def ours(pattern):
        try:
            return letter_cases(pattern)
        except SearchPatternError:
            return None
    patterns = [p for p, _ in cases()]
    assert [p for p, js in zip(patterns, app['letterCases'], strict=True) if js != ours(p)] == []
    assert sum(1 for js in app['letterCases'] if js) > 100


def test_the_port_keeps_the_same_caps_where_the_server_names_none(app):
    ours = [_py(p, TARGETS[0], None) for p in UNCAPPED]
    assert [p[:80] for p, a, b in zip(UNCAPPED, app['uncapped'], ours, strict=True) if a != b] == []
    said = {p['error']['message'][:40] for p in ours if 'error' in p}
    assert len(said) == 2, said


def test_a_project_is_read_alike(app):
    ours = [search_target(load_project(FakeClient(project=p), 'p1')) for p in projects()]
    # The app also holds the rule itself, to read a document with.
    theirs = [{k: v for k, v in t.items() if k != 'ignored'} for t in app['targets']]
    assert json.loads(json.dumps(ours)) == theirs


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
