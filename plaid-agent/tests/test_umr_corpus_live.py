"""The UMR assistant's corpus-wide reads over a real core: what they count is
what a sentence's graph holds, and never the document graph's constants."""

import json
import re

import pytest

from live import live_client, seed  # noqa: F401 - a fixture
from plaid_agent.umr.project import load_project
from plaid_agent.umr.toolkit import call_tool
from plaid_agent.umr.tools import Workspace
from umr_fixtures import CONCEPT_LAYER, document_raw, project_raw


def seed_umr(client, documents, name):
    """The fixture project in the core, with both relation layers and every
    relation of ``documents`` (``{id: raw}``)."""
    praw = project_raw()
    # `seed` looks for a parent by role, so every token layer needs one.
    praw['text_layers'][0]['token_layers'][2]['config']['plaid'] = {'role': 'umr-node'}
    s = seed(client, praw, documents, {}, name=name)
    concepts = praw['text_layers'][0]['token_layers'][2]['span_layers'][0]
    with client.batched() as b:
        for rl in concepts['relation_layers']:
            rid = s._mint(rl['id'])
            b.relation_layers.create(s.ids[CONCEPT_LAYER], rl['name'], id=rid)
            for ns, cfg in rl['config'].items():
                for k, v in cfg.items():
                    b.relation_layers.set_config(rid, ns, k, v)
    for fid, raw in documents.items():
        layer = raw['text_layers'][0]['token_layers'][2]['span_layers'][0]
        with client.batched() as b:
            for rl in layer['relation_layers']:
                for r in rl['relations']:
                    b.relations.create(s.ids[rl['id']], s.ids[r['source']], s.ids[r['target']], r['value'],
                                       r['metadata'], id=s._mint(r['id']))
    return s


def story(k, author_node=False):
    """The fixture's document under ids of its own, with the constant
    ``author`` in its document graph."""
    # Every token, span and relation of the fixture is "m?-…", every layer "m-…".
    raw = json.loads(re.sub(r'"(m[a-z]-\w+)"', rf'"\1-{k}"', json.dumps(document_raw())))
    raw['id'], raw['name'] = f'd{k}', f'Story {k}'
    raw['text_layers'][0]['text']['id'] = f'text-{k}'
    nodes = raw['text_layers'][0]['token_layers'][2]
    nodes['tokens'].append({'id': f'mn-author-{k}', 'begin': 0, 'end': 0})
    layer = nodes['span_layers'][0]
    layer['spans'].append({'id': f'mc-author-{k}', 'value': 'author', 'tokens': [f'mn-author-{k}'],
                           'metadata': {'umr': {'var': 'author', 'constant': True, 'attrs': []}}})
    layer['relation_layers'][1]['relations'].append(
        {'id': f'md-author-{k}', 'source': f'mc-author-{k}', 'target': f'mc-b-{k}', 'value': ':full-affirmative',
         'metadata': {'umr': {'group': 'modal'}}})
    if author_node:
        next(sp for sp in layer['spans'] if sp['id'] == f'mc-d-{k}')['value'] = 'author'
    return raw


@pytest.fixture(scope='module')
def ws(live_client):  # noqa: F811
    s = seed_umr(live_client, {f'd{k}': story(k, author_node=k == 1) for k in (1, 2, 3)}, 'umr-agent corpus live test')
    yield Workspace(s.client, load_project(s.client, s.project_id))
    s.delete()


def test_a_constant_of_the_document_graph_is_no_node_of_a_sentence(ws):
    out = call_tool(ws, 'find_nodes', {'concept': 'author'})
    assert out.startswith('1 node(s) shown from 1 document(s):') and '"Story 1" s1.s1d' in out, out
    assert 'changed' not in out, out
    out = call_tool(ws, 'search', {'pattern': 'author', 'where': 'concepts'})
    assert out.startswith('1 sentence(s) shown from 1 document(s):') and 'changed' not in out, out
    rows = call_tool(ws, 'frequency_list', {'what': 'concept'}).splitlines()
    assert rows[0] == '5 distinct concept(s), 12 in all:', rows
    assert '       1  author' in rows, rows


def test_a_frequency_list_of_one_document_leaves_its_constants_out(ws):
    out = call_tool(ws, 'frequency_list', {'what': 'concept', 'document': 'Story 2'})
    assert out.startswith('4 distinct concept(s), 4 in all in "Story 2"') and 'author' not in out, out


def test_the_overview_counts_the_nodes_of_the_graphs(ws):
    assert ws.corpus.sizes()['nodes'] == 12
