"""What a UD plan's row, summary and answer say of a confirmation or a discard
beside a named change of one of its values is what approval writes."""

import pytest

from plaid_agent.ud.plan import execute_plan
from plaid_agent.ud.toolkit import call_tool
from test_ud_tools import _parsed_ws

DOC = {'document': 'Viaje'}


def run(ws, name, **args):
    return call_tool(ws, name, {**DOC, **args})


def scope(ws, kind):
    [op] = [op for op in ws.plan_view() if op['kind'] == kind]
    return op


def applied(ws):
    return execute_plan(ws.client, ws.plan_payload()['ops'], source='s', label='l', project=ws.project)


def test_the_summary_leaves_out_a_confirmation_the_plan_overwrites():
    ws = _parsed_ws()
    run(ws, 'confirm', refs=['s1.w4'], field='upos')
    run(ws, 'confirm', refs=['s1.w4'], field='lemma')
    run(ws, 'set_field', refs=['s1.w4'], field='upos', value='PROPN')
    payload = ws.plan_payload()
    assert payload['summary'] == '1 confirmation, 1 field value', payload['summary']
    # Taking the value back brings the confirmation back.
    run(ws, 'set_field', refs=['s1.w4'], field='upos', value='NOUN')
    assert ws.plan_payload()['summary'] == '2 confirmations'


@pytest.mark.parametrize('name, args', [
    ('set_head', {'ref': 's1.w5', 'head': 's1.w4', 'deprel': 'punct'}),
    ('del_relation', {'refs': ['s1.w5']}),
    ('set_field', {'refs': ['s1.w4'], 'field': 'upos', 'value': ''}),
])
@pytest.mark.parametrize('first', [True, False])
def test_a_document_confirmation_does_not_count_what_the_plan_replaces_or_clears(name, args, first):
    ws = _parsed_ws()
    run(ws, 'confirm')
    whole = ws.ops[0]['count']
    ws = _parsed_ws()
    if first:
        run(ws, name, **args)
    out = run(ws, 'confirm')
    if not first:
        assert 'left out' not in out
        run(ws, name, **args)
    else:
        assert f'Planned confirming {whole - 1} value(s)' in out and '1 value(s) left out' in out, out
    op = scope(ws, 'confirm_scope')
    assert op['count'] == whole - 1 and op['card']['total'] == whole - 1, op['label']
    counts = applied(ws)
    assert counts['confirmations'] == whole - 1, counts


def test_a_confirmation_over_documents_counts_less_what_the_plan_writes():
    ws = _parsed_ws()
    run(ws, 'set_field', refs=['s1.w4'], field='upos', value='PROPN')
    out = call_tool(ws, 'confirm', {'documents': ['Viaje'], 'field': 'upos'})
    assert out.startswith('Planned confirming 4 value(s)'), out
    out = call_tool(ws, 'confirm', {'documents': ['Viaje'], 'field': 'lemma'})
    assert out.startswith('Planned confirming 9 value(s)'), out
    assert scope(ws, 'confirm_scope')['count'] == 9


def test_a_confirmation_over_documents_of_only_what_the_plan_writes_says_so():
    ws = _parsed_ws()
    refs = ['s1.w1', 's1.w2', 's1.w3', 's1.w4', 's1.w5']
    run(ws, 'set_field', refs=refs, field='upos', value='X')
    out = call_tool(ws, 'confirm', {'documents': ['Viaje'], 'field': 'upos'})
    assert out.startswith('Nothing more to confirm'), out
    assert [op['kind'] for op in ws.ops] == ['set_span'] * 5


def test_a_documents_worklist_counts_values_as_its_confirmation_does():
    """It counted the words with a feature waiting as the values, so 1,898
    values read as 645."""
    ws = _parsed_ws()
    out = run(ws, 'worklist', field='features')
    assert out.startswith('features: 2 unconfirmed machine value(s) on 1 word(s) in "Viaje"'), out
    assert run(ws, 'confirm', field='features').startswith('Planned confirming 2 value(s)')
