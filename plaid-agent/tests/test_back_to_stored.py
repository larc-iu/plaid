"""Asked for the value stored after planning another, a tool takes the planned
change out of the plan. It used to compare with what is stored alone and
leave the wrong value to be written."""

import pytest

from fixtures import FakeClient, fake_ws

from plaid_agent.igt.toolkit import call_tool

D = {'document': 'Text 1'}


@pytest.mark.parametrize('name,wrong,right', [
    ('set_morpheme', {**D, 'ref': 's1.w1.m1', 'form': 'X'}, {**D, 'ref': 's1.w1.m1', 'form': 'Ali'}),
    ('respell', {**D, 'ref': 's1.w2', 'new_text': 'gham'}, {**D, 'ref': 's1.w2', 'new_text': 'gam'}),
    ('set_orthography', {**D, 'refs': ['s1.w3'], 'orthography': 'IPA', 'value': 'x'},
     {**D, 'refs': ['s1.w3'], 'orthography': 'IPA', 'value': ''}),
    ('set_document_metadata', {**D, 'field': 'Date', 'value': '1999'}, {**D, 'field': 'Date', 'value': '2020'}),
    ('rename_entry', {'entry_id': 'vi-gam', 'new_form': 'gham'}, {'entry_id': 'vi-gam', 'new_form': 'gam'}),
    ('rename_document', {**D, 'new_name': 'Text 9'}, {**D, 'new_name': 'Text 1'}),
])
def test_the_stored_value_asked_for_again_takes_the_planned_one_out(name, wrong, right):
    w = fake_ws(FakeClient())
    assert call_tool(w, name, wrong).startswith('Planned') and w.ops
    out = call_tool(w, name, right)
    assert w.ops == [] and out.startswith('Took back'), out


def test_a_link_only_planned_is_taken_out_by_unlink_entry():
    w = fake_ws(FakeClient())
    ref = next(f's1.w{x.index}' for x in w.doc('Text 1').sentences[0].words
               if not x.link and not any(m.link for m in x.morphemes))
    call_tool(w, 'link_entry', {**D, 'refs': [ref], 'entry_id': 'vi-gam'})
    assert [op['kind'] for op in w.ops] == ['link']
    out = call_tool(w, 'unlink_entry', {**D, 'refs': [ref]})
    assert w.ops == [] and f'The planned link on {ref} was taken out' in out, out
