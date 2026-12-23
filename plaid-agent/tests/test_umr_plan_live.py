"""An approved UMR plan applied to a real core. Every other test of the UMR
``execute_plan`` applies it to the fake client, which records the calls and
refuses nothing, so what core would refuse was found by a person pressing
Approve."""

import pytest

from live import live_client  # noqa: F401 - a fixture
from plaid_agent.umr.plan import execute_plan
from plaid_agent.umr.project import load_project
from plaid_agent.umr.toolkit import call_tool
from plaid_agent.umr.tools import Workspace
from test_umr_corpus_live import seed_umr
from umr_fixtures import document_raw


@pytest.fixture
def seeded(live_client):  # noqa: F811
    s = seed_umr(live_client, {'umr1': document_raw()}, 'umr-agent approved plan test')
    yield s
    s.delete()


def _ws(s):
    return Workspace(s.client, load_project(s.client, s.project_id))


PLAN = [
    # The dog goes, with its edge and the coreference triple on it, and a new
    # node takes its place.
    ('apply_penman', {'sentence': 1, 'text': '(s1b / bark-01 :ARG0 (s1c / cat :refer-number plural) '
                                             ':aspect performance)'}),
    ('add_triple', {'a': 's1b', 'rel': ':before', 'b': 's2r'}),
    # The first use of a constant makes its node.
    ('add_triple', {'a': 'author', 'rel': ':full-affirmative', 'b': 's1b'}),
    ('set_attributes', {'sentence': 2, 'var': 's2r', 'line': ':aspect performance'}),
]


def test_a_plan_of_new_nodes_edges_triples_and_deletions_is_stored(seeded):
    ws = _ws(seeded)
    for tool, args in PLAN:
        out = call_tool(ws, tool, {'document': 'Story', **args})
        assert out.startswith('Planned'), out
    assert [op['kind'] for op in ws.ops] == ['delete_node', 'create_node', 'create_edge', 'create_triple',
                                             'create_node', 'create_triple', 'set_attrs']
    counts = execute_plan(seeded.client, ws.plan_payload()['ops'], source='t', label='Approved', project=ws.project)
    assert counts == {'removed nodes': 1, 'nodes': 2, 'attribute sets': 1, 'relations': 1,
                      'document-level relations': 2}

    # Read back as a new turn reads it.
    after = _ws(seeded)
    doc = call_tool(after, 'read_document', {'document': 'Story'})
    for graph in ('''(s1b / bark-01
    :aspect performance
    :ARG0 (s1c / cat
        :refer-number plural))''', '''(s2r / run-01
    :ARG0 (s2t / thing)
    :aspect performance)'''):
        assert graph in doc
    triples = call_tool(after, 'document_graph', {'document': 'Story'})
    assert '(s1.s1b :before s2.s2r)' in triples and '(author :full-affirmative s1.s1b)' in triples
    assert 's1d' not in doc + triples and ':same-entity' not in triples
