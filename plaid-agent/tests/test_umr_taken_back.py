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


@pytest.mark.parametrize('a, b', [('s2t', 's1d'), ('s1d', 's2t')])
def test_a_relation_removed_and_then_added_again_stays(ws, a, b):
    """A coreference reads the same in either direction."""
    run(ws, 'delete_triple', a='s2t', rel=':same-entity', b='s1d')
    assert [op['kind'] for op in ws.ops] == ['delete_triple']
    out = run(ws, 'add_triple', a=a, rel=':same-entity', b=b)
    assert out.startswith('Took back the planned removal of (s2t :same-entity s1d)'), out
    assert ws.ops == []


def test_a_planned_relation_is_taken_back_by_its_removal(ws):
    run(ws, 'add_triple', a='author', rel=':full-affirmative', b='s1b')
    run(ws, 'add_triple', a='s1b', rel=':before', b='s2r')
    assert len(ws.ops) == 3
    out = run(ws, 'delete_triple', a='author', b='s1b')
    assert out.startswith('Took back the planned document-level relation (author :full-affirmative s1b)'), out
    # The constant the plan made for it alone goes too.
    assert [op['label'] for op in ws.ops] == ['(s1b :before s2r)']
