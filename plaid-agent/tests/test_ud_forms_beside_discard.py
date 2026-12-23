"""Forms set_words names stay out of a discard planned over the document."""

import pytest

from plaid_agent.ud.plan import execute_plan
from test_ud_card_matches_apply import run, scope
from test_ud_tools import _parsed_ws


@pytest.mark.parametrize('forms, kept, written', [
    (['à', 'el'], ['uw-2b'], ['uw-2a']),
    (['a', 'el'], ['uw-2a', 'uw-2b'], []),
])
def test_forms_given_beside_a_discard_stay(forms, kept, written):
    """The answer said the token holds "à" + "el", and the discard then took
    "el", so the word read "al"."""
    ws = _parsed_ws()
    run(ws, 'discard_predictions')
    whole = scope(ws, 'discard_scope')['count']
    out = run(ws, 'set_words', ref='s1.w2-3', forms=forms)
    assert 'Nothing to change' not in out, out
    assert sorted(op['kept'][2] for op in ws.ops if op['kind'] == 'keep') == kept
    assert [op['token_id'] for op in ws.ops if op['kind'] == 'set_span'] == written
    assert scope(ws, 'discard_scope')['count'] == whole - 2
    ops = ws.plan_payload()['ops']
    execute_plan(ws.client, ops, source='s', label='l', project=ws.project)
    gone = {s for batch in ws.client.batches for kind, s in batch if kind == 'spans.delete'}
    assert not gone & {'sp-f2a', 'sp-f2b'} and 'sp-l4' in gone, gone
