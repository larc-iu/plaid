"""A replacement over the features column: what it writes is a feature as every
writer of one writes it, and a word never ends up with two values of one
feature, counting what the same plan does to it. s1.w1 of the fixture holds
Number=Plur and Mood=Ind."""

import pytest

from plaid_agent.ud.plan import execute_plan
from plaid_agent.ud.project import load_project
from plaid_agent.ud.toolkit import call_tool
from plaid_agent.ud.tools import Workspace
from test_ud_tools import _feature_engine
from ud_fixtures import PID, ud_client


@pytest.fixture
def ws():
    client = ud_client()
    return Workspace(client, load_project(client, PID))


def replace(ws, span, value, replacement):
    """Replace a stored pair by another, as the engine finds it."""
    _feature_engine(ws, [(span, value, 'uw-1')])
    return call_tool(ws, 'replace_in_field', {'field': 'features', 'pattern': value, 'replacement': replacement})


def test_a_replacement_stores_a_feature_without_the_spaces_around_it(ws):
    assert replace(ws, 'sp-x1', 'Number=Plur', 'Number = Sing ').startswith('Planned 1')
    [row] = ws.plan_view()[0]['card']['transitions']
    assert row['to'] == 'Number=Sing', row
    execute_plan(ws.client, ws.plan_payload()['ops'], source='s', label='l', project=ws.project)
    assert ws.client.updates('spans') == [('sp-x1', 'Number=Sing')]


def test_a_replacement_that_only_adds_spaces_changes_nothing(ws):
    assert replace(ws, 'sp-x1', 'Number=Plur', 'Number=Plur ').startswith('Nothing to change')


def set_feature(ws, feature, value):
    return call_tool(ws, 'set_feature', {'document': 'Viaje', 'refs': ['s1.w1'], 'feature': feature, 'value': value})


def test_a_replacement_does_not_rename_onto_a_feature_the_plan_gives_the_word(ws):
    assert 'Planned' in set_feature(ws, 'Gender', 'Masc')
    out = replace(ws, 'sp-x2', 'Mood=Ind', 'Gender=Fem')
    assert out.startswith('Error: This would give 1 word(s) a second Gender.'), out
    assert len(ws.ops) == 1


def test_a_feature_a_planned_replacement_makes_is_not_given_again(ws):
    assert 'Planned' in replace(ws, 'sp-x2', 'Mood=Ind', 'Gender=Fem')
    out = set_feature(ws, 'Gender', 'Masc')
    assert out.startswith('Error: This plan already turns Mood into Gender on s1.w1'), out
    assert len(ws.ops) == 1


def test_two_replacements_do_not_make_one_feature_of_two_pairs(ws):
    assert 'Planned' in replace(ws, 'sp-x2', 'Mood=Ind', 'Gender=Fem')
    out = replace(ws, 'sp-x1', 'Number=Plur', 'Gender=Masc')
    assert out.startswith('Error: This would give 1 word(s) a second Gender.'), out
    # The same pair renamed again is one feature: the later one is written.
    assert 'Planned' in replace(ws, 'sp-x2', 'Mood=Ind', 'Gender=Masc')


def test_the_whole_bundle_given_by_name_leaves_the_replacement_nothing_to_rename(ws):
    assert 'Planned' in replace(ws, 'sp-x2', 'Mood=Ind', 'Gender=Fem')
    out = call_tool(ws, 'set_field', {'document': 'Viaje', 'refs': ['s1.w1'], 'field': 'features',
                                      'value': 'Gender=Masc|Number=Plur'})
    assert 'Planned' in out, out
