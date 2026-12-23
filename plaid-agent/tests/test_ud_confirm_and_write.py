"""A confirmation reviews the value a person can see. Where the same plan
writes a value of its own, that one is the assistant's and nobody has reviewed
it, so nothing confirms it: whichever came first, by reference, over a
document or beside a replacement, and the card counts without it."""

import pytest

from plaid_agent.ud.plan import execute_plan
from plaid_agent.ud.toolkit import call_tool
from plaid_client.testing import as_fragment
from test_ud_tools import _parsed_ws


def run(ws, name, **args):
    return call_tool(ws, name, {'document': 'Viaje', **args})


def _apply(ws, mode='unverified'):
    counts = execute_plan(ws.client, ws.plan_payload()['ops'], source='s', label='l', project=ws.project,
                          stamp_mode=mode)
    stamps = {}
    for sid, ops in ws.client.patches('spans'):
        stamps.setdefault(sid, []).append(as_fragment(ops).get('provConfirmed'))
    return counts, stamps


SET = ('set_field', {'refs': ['s1.w4'], 'field': 'upos', 'value': 'PROPN'})
REPLACE = ('replace_in_field', {'field': 'upos', 'pattern': 'NOUN', 'replacement': 'PROPN'})
BY_REF = ('confirm', {'refs': ['s1.w4', 's1.w1'], 'field': 'upos'})
WHOLE = ('confirm', {'field': 'upos'})


@pytest.fixture
def ws(monkeypatch):
    """`replace_in_field` finds NOUN on s1.w4 through the engine, which the
    fake client has none of."""
    from plaid_agent.ud import bulk
    ws = _parsed_ws()
    doc = ws.doc('Viaje')
    w = next(w for s in doc.sentences for w in s.words if w.id == 'uw-3')
    sp = w.fields['upos']
    row = [{'id': sp.id, 'document': doc.id, 'layer': sp.layer_id, 'value': sp.value, 'metadata': sp.metadata},
           {'id': w.id}]
    monkeypatch.setattr(bulk, 'matches', lambda *a, **k: [row])
    return ws


@pytest.mark.parametrize('confirm', [BY_REF, WHOLE])
@pytest.mark.parametrize('first', [True, False])
@pytest.mark.parametrize('write', [SET, REPLACE])
def test_the_value_the_plan_writes_is_not_confirmed(ws, write, confirm, first):
    calls = [write, confirm] if first else [confirm, write]
    for name, args in calls:
        assert 'Planned' in run(ws, name, **args), (name, args)
    counts, stamps = _apply(ws)
    assert not any(stamps.get('sp-u3') or []), stamps
    assert stamps['sp-u1'] == [True], stamps


@pytest.mark.parametrize('first', [True, False])
def test_the_card_counts_the_confirmations_it_makes(ws, first):
    for name, args in ([SET, WHOLE] if first else [WHOLE, SET]):
        run(ws, name, **args)
    [op] = [op for op in ws.plan_view() if op['kind'] == 'confirm_scope']
    assert op['count'] == 4 and op['per_field'] == {'upos': 4}, op
    assert op['label'].startswith('confirm 4 values in'), op['label']
    assert op['card']['total'] == 4, op['card']


def test_a_confirmation_of_what_the_plan_writes_says_so_and_plans_nothing(ws):
    run(ws, SET[0], **SET[1])
    out = run(ws, 'confirm', refs=['s1.w4'], field='upos')
    assert out == ('Nothing more to confirm. 1 value(s) left out: this plan changes them itself, and nobody '
                   'has reviewed what it writes.')
    assert [op['kind'] for op in ws.ops] == ['set_span']


def test_a_value_is_confirmed_once(ws):
    run(ws, 'confirm', refs=['s1.w4'], field='upos')
    out = run(ws, 'confirm', refs=['s1.w4'])
    assert out.endswith('1 value(s) left out: this plan confirms them already.'), out
    named = [op.get('span_id') or op.get('relation_id') for op in ws.ops]
    assert len(named) == len(set(named)) == 3
    # A whole document takes the named ones in.
    assert 'Planned' in run(ws, 'confirm')
    assert [op['kind'] for op in ws.ops] == ['confirm_scope']
    assert run(ws, 'confirm', refs=['s1.w4']).startswith('Nothing more to confirm.')


@pytest.mark.parametrize('first', [True, False])
def test_a_relabelled_head_is_not_confirmed(ws, first):
    calls = [('set_head', {'ref': 's1.w4', 'head': 's1.w1', 'deprel': 'obj'}), ('confirm', {'field': 'deprel'})]
    for name, args in calls if first else reversed(calls):
        assert 'Planned' in run(ws, name, **args), name
    execute_plan(ws.client, ws.plan_payload()['ops'], source='s', label='l', project=ws.project, stamp_mode='unverified')
    patched = [as_fragment(ops).get('provConfirmed') for rid, ops in ws.client.patches('relations') if rid == 'r-3']
    assert not any(patched), patched
