"""Asking for what is stored takes the planned change back, so the card never
holds a change the assistant has said is not needed."""

import pytest

from plaid_agent.umr.toolkit import call_tool
from umr_fixtures import umr_ws


@pytest.fixture
def ws():
    return umr_ws()


def run(ws, name, **args):
    return call_tool(ws, name, {'document': 'Story', **args})


def test_attributes_set_back_to_the_stored_ones_leave_the_plan(ws):
    run(ws, 'set_attributes', sentence=1, var='s1b', line=':aspect state')
    assert len(ws.ops) == 1
    out = run(ws, 'set_attributes', sentence=1, var='s1b', line=':aspect performance')
    assert out.startswith('Took back the planned change to the attributes of s1b in s1: it stays :aspect performance')
    assert ws.ops == []
    assert run(ws, 'set_attributes', sentence=1, var='s1b',
               line=':aspect performance').startswith('Nothing to change')


def test_a_concept_wide_change_set_back_leaves_the_plan(ws):
    run(ws, 'set_attribute_for_concept', concept='run-01', rel=':aspect', value='state')
    assert len(ws.ops) == 1
    out = run(ws, 'set_attribute_for_concept', concept='run-01', rel=':aspect')
    assert out.startswith('Took back the planned :aspect change on concept "run-01"'), out
    assert ws.ops == []
