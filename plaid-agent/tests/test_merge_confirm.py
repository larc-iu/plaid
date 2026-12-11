"""An approved word merge confirms the values core joined as machine output
(HUNT-model M1 after e11b8fc09). Core stamps a joined span by what it holds,
so two unverified machine glosses join as machine output, and the plan the
user approved confers verified, as on every other write it makes."""

import copy

from fixtures import GLOSS, FakeClient, document_raw, fake_ws

from plaid_agent.igt.plan import execute_plan
from plaid_agent.igt.toolkit import call_tool

MACHINE = {'prov': 'inferred', 'provSource': 'service:igt:gloss', 'provProb': 0.4}


def _client(stamp):
    doc = copy.deepcopy(document_raw())
    words = doc['text_layers'][0]['token_layers'][1]
    words['span_layers'][0]['spans'] += [
        {'id': 'sp-g2', 'value': 'fish', 'tokens': ['w-2'], 'metadata': dict(stamp)},
        {'id': 'sp-g3', 'value': 'saw', 'tokens': ['w-3'], 'metadata': dict(stamp)}]
    return FakeClient(documents={'d1': doc})


def _merged(client, mode='verified', contributor=None):
    ws = fake_ws(client)
    out = call_tool(ws, 'merge_words', {'document': 'Text 1', 'refs': ['s1.w2', 's1.w3']})
    assert 'Planned' in out, out
    execute_plan(client, ws.plan_payload()['ops'], source='service:igt:assist:x', label='Assistant: merge',
                 project=ws.project, stamp_mode=mode, contributor=contributor)
    return client


def test_a_join_of_machine_values_is_confirmed_by_the_approval():
    client = _merged(_client(MACHINE))
    assert client.payloads('tokens.merge') or any(k == 'tokens.merge' for k, _ in client.writes)
    patched = [(sid, ops) for sid, ops in client.patches('spans') if sid in ('sp-g2', 'sp-g3')]
    assert patched, client.writes
    [(sid, ops)] = patched
    assert {'op': 'set', 'path': ['provConfirmed'], 'value': True} in ops, ops
    # In a batch after the merge.
    kinds = [k for batch in client.batches for k, _ in batch]
    assert kinds.index('tokens.merge') < max(i for i, k in enumerate(kinds) if k == 'spans.bulk_update')


def test_a_join_a_person_made_is_left_as_core_stamped_it():
    client = _merged(_client({}))
    assert not [sid for sid, _ in client.patches('spans') if sid in ('sp-g2', 'sp-g3')]


def test_a_merge_that_joins_nothing_leaves_a_machine_value_unconfirmed():
    # w3's gloss is blank, so core keeps w2's machine gloss as it was stored:
    # the card shows no joined value, and the approval confirms none.
    doc = copy.deepcopy(document_raw())
    words = doc['text_layers'][0]['token_layers'][1]
    words['span_layers'][0]['spans'] += [
        {'id': 'sp-g2', 'value': 'fish', 'tokens': ['w-2'], 'metadata': dict(MACHINE)},
        {'id': 'sp-g3', 'value': '', 'tokens': ['w-3']}]
    client = _merged(FakeClient(documents={'d1': doc}))
    assert any(k == 'tokens.merge' for batch in client.batches for k, _ in batch)
    assert not [sid for sid, _ in client.patches('spans') if sid in ('sp-g2', 'sp-g3')]


def test_a_refused_confirm_still_counts_the_merge_as_written(monkeypatch):
    import pytest
    from plaid_client import PlaidAPIError
    from plaid_agent.core import plan as core_plan
    from plaid_agent.core.plan import PlanError
    real = core_plan.Batcher.flush
    sent = []

    def flush(self):
        if self._batch is not None or any(self._bulk.values()):
            sent.append(1)
            if len(sent) == 2:
                raise PlaidAPIError('refused', status=409, method='POST')
        real(self)
    monkeypatch.setattr(core_plan.Batcher, 'flush', flush)
    client = _client(MACHINE)
    ws = fake_ws(client)
    assert 'Planned' in call_tool(ws, 'merge_words', {'document': 'Text 1', 'refs': ['s1.w2', 's1.w3']})
    ops = ws.plan_payload()['ops']
    for i, op in enumerate(ops):
        op['_row'] = i
    with pytest.raises(PlanError) as e:
        execute_plan(client, ops, source='service:igt:assist:x', label='Assistant: merge',
                     project=ws.project, stamp_mode='verified')
    assert any(k == 'tokens.merge' for batch in client.batches for k, _ in batch)
    assert e.value.written == [0], e.value.written


def test_a_contributors_merge_marks_the_joined_value_theirs_whatever_core_gave_it():
    # PROVAUDIT A1: a contributor's merge is their edit of the joined value.
    for stamp in ({}, MACHINE):
        client = _merged(_client(stamp), mode='contributed', contributor='bob@x.com')
        [(sid, ops)] = [(sid, ops) for sid, ops in client.patches('spans') if sid in ('sp-g2', 'sp-g3')]
        assert {'op': 'set', 'path': ['prov'], 'value': 'contributed'} in ops, ops
        assert {'op': 'set', 'path': ['provSource'], 'value': 'user:bob@x.com'} in ops, ops


def test_a_join_approved_as_unverified_or_by_a_job_keeps_the_mark_core_gave_it():
    # "Approve as unverified" never confirms, and a reviewed approver's adds
    # no contribution there: the joined value keeps the mark of the half
    # that most needs review (ruled 2026-12-11, REV-PROVFIX R2-M1). A job
    # likewise.
    for mode, contributor, detail in (('unverified', None, None), ('unverified', 'bob@x.com', None),
                                      ('machine', None, {'job': 'j-1'})):
        for stamp in ({}, MACHINE):
            client = _client(stamp)
            ws = fake_ws(client)
            call_tool(ws, 'merge_words', {'document': 'Text 1', 'refs': ['s1.w2', 's1.w3']})
            execute_plan(client, ws.plan_payload()['ops'], source='service:igt:assist:x', label='l',
                         project=ws.project, stamp_mode=mode, contributor=contributor, detail=detail)
            assert any(k == 'tokens.merge' for batch in client.batches for k, _ in batch)
            assert not [sid for sid, _ in client.patches('spans') if sid in ('sp-g2', 'sp-g3')], (mode, contributor)
