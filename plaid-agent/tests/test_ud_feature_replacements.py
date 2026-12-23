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
