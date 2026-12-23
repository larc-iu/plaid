"""A second review of the same documents with another column widens the change
already planned for each, and says so."""

import pytest

from plaid_agent.ud.project import load_project
from plaid_agent.ud.toolkit import call_tool
from plaid_agent.ud.tools import Workspace
from test_ud_tools import _parsed_ws
from ud_fixtures import PID, ud_client


@pytest.mark.parametrize('tool, verb', [('confirm', 'confirming'), ('discard_predictions', 'discarding')])
def test_a_second_column_over_the_same_documents_is_counted(tool, verb):
    ws = _parsed_ws()
    call_tool(ws, tool, {'documents': ['Viaje'], 'field': 'upos'})
    first = ws.ops[0]['count']
    out = call_tool(ws, tool, {'documents': ['Viaje'], 'field': 'deprel'})
    [op] = ws.ops
    assert op['fields'] == ['upos', 'deprel'] and op['count'] > first
    assert out.startswith(f'Planned {verb} {op["count"]} value(s)'), out
    assert 'That counts what the plan already covered in those documents.' in out
    again = call_tool(ws, tool, {'documents': ['Viaje'], 'field': 'upos'})
    assert again.startswith('Nothing more is waiting for review'), again
    assert ws.ops[0]['count'] == op['count']


def test_with_nothing_waiting_and_nothing_planned_it_says_nothing_waits():
    client = ud_client()
    ws = Workspace(client, load_project(client, PID))
    out = call_tool(ws, 'confirm', {'documents': ['Viaje'], 'field': 'lemma'})
    assert out == 'Nothing is waiting for review in the 1 document(s) named.'
