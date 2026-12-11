"""A node's attributes, its root mark and its variable, and an edge's move,
are structural edits: an approved plan stamps them as the umr editor stamps
the same write, with the approver's edit stamp (``Stamps.edit_stamp``), as
the igt assistant stamps a morpheme's type (PROVAUDIT A2). Under "Approve as
unverified" none of them writes a stamp, so a person's node or edge never
becomes machine work a re-run could replace."""

import copy

import pytest
from umr_fixtures import document_raw, umr_client, umr_ws

from plaid_agent.umr.plan import execute_plan
from plaid_agent.umr.toolkit import call_tool

ANN = 'ann@x.com'
PROV = ('prov', 'provSource', 'provConfirmed')
MACHINE = {'prov': 'inferred', 'provSource': 'service:umr-draft'}

ATTRS = {'document': 'Story', 'sentence': 1, 'var': 's1d', 'line': ':refer-number plural'}
ROOT = {'document': 'Story', 'sentence': 1,
        'text': '(s1d / dog :refer-number singular\n    :ARG0-of (s1b / bark-01 :aspect performance))'}
RENAME = {'document': 'Story', 'sentence': 1,
          'text': '(s1b / bark-01 :aspect performance\n    :ARG0 (s1g / dog :refer-number singular))'}


def _approve(tool, args, mode, machine=False):
    raw = copy.deepcopy(document_raw())
    if machine:
        concepts = raw['text_layers'][0]['token_layers'][2]['span_layers'][0]
        for s in concepts['spans']:
            s['metadata'] = {**s['metadata'], **MACHINE}
    client = umr_client(documents={'umr1': raw})
    ws = umr_ws(client)
    out = call_tool(ws, tool, args)
    assert out.startswith('Planned'), out
    execute_plan(client, ws.plan_payload()['ops'], source='service:umr:assist:x', label='L', project=ws.project,
                 stamp_mode=mode, contributor=ANN if mode in ('contributed', 'unverified') else None)
    return {i: ops for i, ops in client.patches('spans')}


def _stamps(ops):
    """The provenance keys a patch sets (a contributor's also deletes
    provConfirmed, which no person's node holds)."""
    return {o['path'][0]: o['value'] for o in ops if o['op'] == 'set' and o['path'][0] in PROV}


@pytest.mark.parametrize('tool,args,span', [('set_attributes', ATTRS, 'mc-d'), ('apply_penman', ROOT, 'mc-d'),
                                            ('apply_penman', RENAME, 'mc-d')])
def test_a_persons_node_stays_theirs_under_every_approval_but_a_contributors(tool, args, span):
    assert _stamps(_approve(tool, args, 'unverified')[span]) == {}
    assert _stamps(_approve(tool, args, 'verified')[span]) == {}
    assert _stamps(_approve(tool, args, 'contributed')[span]) == {'prov': 'contributed', 'provSource': f'user:{ANN}'}


@pytest.mark.parametrize('tool,args,span', [('set_attributes', ATTRS, 'mc-d'), ('apply_penman', ROOT, 'mc-d')])
def test_a_machine_node_is_confirmed_by_a_verifier_and_left_unverified_otherwise(tool, args, span):
    assert _stamps(_approve(tool, args, 'verified', machine=True)[span]) == {'provConfirmed': True}
    assert _stamps(_approve(tool, args, 'unverified', machine=True)[span]) == {}


# A concept and an attribute changed on one node in one plan: the edit stamp
# is worked out from the node as the plan has written it, so it never
# leaves a confirmation on a mark the concept's restamp took off
# (REV-PROVFIX R2-N1).
BOTH = {'document': 'Story', 'sentence': 1,
        'text': '(s1b / bark-01 :aspect performance\n    :ARG0 (s1d / cat :refer-number plural))'}


@pytest.mark.parametrize('mode', ['verified', 'human', 'unverified', 'contributed', 'machine'])
@pytest.mark.parametrize('machine', [True, False])
def test_a_concept_and_an_attribute_on_one_node_leave_a_whole_stamp(mode, machine):
    from plaid_client.metadata_ops import apply_metadata_ops
    raw = copy.deepcopy(document_raw())
    concepts = raw['text_layers'][0]['token_layers'][2]['span_layers'][0]
    if machine:
        for s in concepts['spans']:
            s['metadata'] = {**s['metadata'], **MACHINE}
    md = copy.deepcopy(next(s for s in concepts['spans'] if s['id'] == 'mc-d')['metadata'])
    client = umr_client(documents={'umr1': raw})
    ws = umr_ws(client)
    out = call_tool(ws, 'apply_penman', BOTH)
    assert out.startswith('Planned'), out
    kinds = {o['kind'] for o in ws.plan_payload()['ops']}
    assert {'set_concept', 'set_attrs'} <= kinds, kinds
    execute_plan(client, ws.plan_payload()['ops'], source='service:umr:assist:x', label='L', project=ws.project,
                 stamp_mode=mode, contributor=ANN if mode == 'contributed' else None,
                 detail={'job': 'j-1'} if mode == 'machine' else None)
    for i, ops in client.patches('spans'):
        if i == 'mc-d':
            md = apply_metadata_ops(md, ops)
    assert not (md.get('provConfirmed') and not md.get('prov')), md
