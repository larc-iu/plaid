"""The search_pattern tool (igt/patterns.py) and the language it reads: every
case of plaid-igt's ``src/search/conformance.json``, which both readers of the
language are held to, what the tool answers, and the card it puts on the
reply."""

import json
import os

import pytest

from plaid_agent.igt.pattern_compile import compile_search
from plaid_agent.igt.pattern_syntax import SearchPatternError

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, '../../plaid-igt/src/search/conformance.json'), encoding='utf-8') as f:
    CASES = [(p['project'], c) for p in json.load(f)['projects'] for c in p['cases']]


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
