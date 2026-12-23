"""A head the plan gives and the user then asks back: what is stored stands,
the plan says so, and what is left of it is still a tree."""

import pytest

from plaid_agent.ud.project import load_project
from plaid_agent.ud.toolkit import call_tool
from plaid_agent.ud.tools import Workspace
from ud_fixtures import PID, ud_client


@pytest.fixture
def ws():
    client = ud_client()
    ws = Workspace(client, load_project(client, PID))
    ws.project.acyclic = True
    return ws


def run(ws, name, **args):
    return call_tool(ws, name, {'document': 'Viaje', **args})


def test_half_a_root_swap_is_not_taken_back_where_the_rest_makes_a_cycle(ws):
    out = run(ws, 'set_head', ref='s1.w4', head=0, old_root_head=4, old_root_deprel='obl')
    assert 'Planned' in out, out
    planned = list(ws.ops)
    out = run(ws, 'set_head', ref='s1.w4', head=1, deprel='obl')
    assert out.startswith('Error: s1.w4 "mar" cannot take s1.w1 "Vamos" as its head'), out
    assert ws.ops == planned
