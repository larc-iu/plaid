"""A corpus-wide change stored as one change is found again at approval, over
the whole project (IGT's bulk_scope, UD's replace_scope). The documents it
reaches then must be the ones it reached when the plan was made: those are the
documents the plan was pinned to, checked for staleness and locked. A document
that started matching since was never checked or locked, and its change was
never on the card. So such a plan is refused as out of date, with nothing
written, and so is one that no longer reaches a document it did.
"""

import copy

import pytest

import fixtures as igt_fx
import ud_fixtures as ud_fx
from test_stale_by_sentence import _approve, APPS
from test_replaced_work_corpus import _gloss_row, _igt_ws, _replace, _store
from test_apply_lock import _lock_state

from plaid_agent.core.conversation import ConversationStore
from test_service_flow import wrote, said_by


def _writes(client, since=0):
    return [k for k, _ in client.calls[since:]
            if k not in ('lock', 'unlock', 'read', 'operation') and not k.startswith('user_data')]


def _card(client, spec):
    conv, meta = ConversationStore(client, 'u@x', spec['pid'], spec['app']).load('c1')
    return conv['display'][1].get('status'), (meta or {}).get('pending')


# --- IGT --------------------------------------------------------------------------

def _second_igt_document(client):
    raw = copy.deepcopy(igt_fx.document_raw())
    raw['id'], raw['name'] = 'd2', 'Text 2'
    client._documents['d2'] = raw


def _igt_scope_plan(monkeypatch, rows):
    from plaid_agent.igt import bulk
    monkeypatch.setattr(bulk, 'PLAN_MAX_OPS', 1)
    client, ws = _igt_ws(monkeypatch, rows)
    _second_igt_document(client)
    _replace(ws)
    [op] = ws.ops
    assert op['kind'] == 'bulk_scope'
    return client, ws, op


def _requery(client, rows):
    """The query engine as it answers at approval: ``rows`` now match."""
    from test_replaced_work_corpus import _igt_engine
    _igt_engine(client, rows)


D1_ROWS = [_gloss_row('sp-g1', 'Ali', 'w-1'), _gloss_row('sp-x2', 'ali', 'w-2')]


def test_igt_a_scope_that_now_reaches_another_document_is_refused_as_out_of_date(monkeypatch, replanned):
    client, ws, op = _igt_scope_plan(monkeypatch, D1_ROWS)
    assert op['documents'] == ['d1']
    plan = _store(ws, client, igt_fx.PID, 'igt')
    # Someone types a matching gloss into Text 2 after the plan was made.
    _requery(client, D1_ROWS + [_gloss_row('sp-n1', 'Ali', 'w-1', doc='d2')])
    before = len(client.calls)
    spec = APPS['igt']()
    helper = _approve(spec, client, plan)
    assert not wrote(helper), helper.done
    assert replanned == [True]
    [said] = said_by(helper)
    assert said.startswith('Nothing was written.') and '"Text 2"' in said, said
    assert said.endswith('Ask the assistant to plan again.'), said
    assert 'd2' not in said.replace('"Text 2"', '')
    assert _writes(client, before) == []
    assert _card(client, spec) == ('stale', None)


def test_igt_a_scope_that_no_longer_reaches_a_document_is_refused_as_out_of_date(monkeypatch, replanned):
    rows = D1_ROWS + [_gloss_row('sp-n1', 'Ali', 'w-1', doc='d2')]
    client, ws, op = _igt_scope_plan(monkeypatch, rows)
    assert op['documents'] == ['d1', 'd2']
    plan = _store(ws, client, igt_fx.PID, 'igt')
    _requery(client, D1_ROWS)
    before = len(client.calls)
    helper = _approve(APPS['igt'](), client, plan)
    [said] = said_by(helper)
    assert said.startswith('Nothing was written.') and '"Text 2"' in said, said
    assert _writes(client, before) == []
    assert replanned and replanned[-1] is True, replanned


def test_igt_a_scope_that_reaches_what_it_did_writes_every_document_under_its_lock(monkeypatch):
    rows = D1_ROWS + [_gloss_row('sp-n1', 'Ali', 'w-1', doc='d2')]
    client, ws, _op = _igt_scope_plan(monkeypatch, rows)
    plan = _store(ws, client, igt_fx.PID, 'igt')
    held = []
    from plaid_agent.core import plan as core_plan
    real_flush = core_plan.TrackingBatcher.flush

    def flush(self):
        held.append((_lock_state(client, 'd1'), _lock_state(client, 'd2')))
        return real_flush(self)

    monkeypatch.setattr(core_plan.TrackingBatcher, 'flush', flush)
    helper = _approve(APPS['igt'](), client, plan)
    assert helper.done and helper.done[-1]['kind'] == 'applied', helper.errors
    assert held and all(h == (True, True) for h in held), held


# --- UD ---------------------------------------------------------------------------

def _ud_rows(spans):
    return [[{'id': i, 'value': v, 'document': d, 'layer': ud_fx.LEMMA, 'tokens': [t]},
             {'id': t, 'document': d, 'begin': 0, 'end': 1}] for i, v, t, d in spans]


def _ud_engine(client, spans):
    def engine(body):
        if body.get('return') == 'entities':
            return {'return': 'entities', 'results': _ud_rows(spans)}
        return {'return': 'aggregate', 'results': []}
    client.query = engine


UD1 = [('sp-l1', 'mar', 'uw-1', 'ud1'), ('sp-l3', 'mar', 'uw-3', 'ud1')]
UD2 = [('sp-z1', 'mar', 'uw-2', 'ud2')]


def _ud_scope_plan(spans):
    from plaid_agent.ud.project import load_project
    from plaid_agent.ud.toolkit import call_tool
    from plaid_agent.ud.tools import Workspace
    second = copy.deepcopy(ud_fx.document_raw())
    second['id'], second['name'] = 'ud2', 'Otro'
    client = ud_fx.FakeClient(documents={'ud1': ud_fx.document_raw(), 'ud2': second})
    ws = Workspace(client, load_project(client, ud_fx.PID))
    _ud_engine(client, spans)
    call_tool(ws, 'replace_in_field', {'field': 'lemma', 'pattern': 'mar', 'replacement': 'mare'})
    [op] = ws.ops
    assert op['kind'] == 'replace_scope'
    return client, ws, op


def test_ud_a_replacement_that_now_reaches_another_document_is_refused_as_out_of_date(replanned):
    client, ws, op = _ud_scope_plan(UD1)
    assert op['documents'] == ['ud1']
    plan = _store(ws, client, ud_fx.PID, 'ud')
    _ud_engine(client, UD1 + UD2)
    before = len(client.calls)
    spec = APPS['ud']()
    helper = _approve(spec, client, plan)
    assert not wrote(helper), helper.done
    assert replanned == [True]
    [said] = said_by(helper)
    assert said.startswith('Nothing was written.') and '"Otro"' in said, said
    assert said.endswith('Ask the assistant to plan again.'), said
    assert _writes(client, before) == []
    assert _card(client, spec) == ('stale', None)


def test_ud_a_replacement_that_no_longer_reaches_a_document_is_refused_as_out_of_date(replanned):
    client, ws, op = _ud_scope_plan(UD1 + UD2)
    assert op['documents'] == ['ud1', 'ud2']
    plan = _store(ws, client, ud_fx.PID, 'ud')
    _ud_engine(client, UD1)
    before = len(client.calls)
    helper = _approve(APPS['ud'](), client, plan)
    [said] = said_by(helper)
    assert said.startswith('Nothing was written.') and '"Otro"' in said, said
    assert _writes(client, before) == []
    assert replanned and replanned[-1] is True, replanned


def test_ud_a_replacement_that_reaches_what_it_did_writes_every_document_under_its_lock(monkeypatch):
    client, ws, _op = _ud_scope_plan(UD1 + UD2)
    plan = _store(ws, client, ud_fx.PID, 'ud')
    held = []
    from plaid_agent.core import plan as core_plan
    real_flush = core_plan.TrackingBatcher.flush

    def flush(self):
        held.append((_lock_state(client, 'ud1'), _lock_state(client, 'ud2')))
        return real_flush(self)

    monkeypatch.setattr(core_plan.TrackingBatcher, 'flush', flush)
    helper = _approve(APPS['ud'](), client, plan)
    assert helper.done and helper.done[-1]['kind'] == 'applied', helper.errors
    assert held and all(h == (True, True) for h in held), held


# --- UD, a stored replacement is a rule (core/rules.py) ---------------------------
#
# A replacement keeps a digest of what it matched in each document, and its
# documents are recorded `rule: true`: approval finds it again and compares,
# so an edit to a document the replacement reaches refuses the plan only when
# it changes what the replacement finds there.

def _ud_ws():
    from plaid_agent.ud.project import load_project
    from plaid_agent.ud.tools import Workspace
    client = ud_fx.FakeClient(documents={'ud1': ud_fx.document_raw()})
    return client, Workspace(client, load_project(client, ud_fx.PID))


def _ud_replace(ws):
    from plaid_agent.ud.toolkit import call_tool
    call_tool(ws, 'replace_in_field', {'field': 'lemma', 'pattern': 'mar', 'replacement': 'mare'})
    assert [op['kind'] for op in ws.ops] == ['replace_scope']


def test_ud_a_replacement_records_its_documents_as_reached_by_a_rule():
    client, ws = _ud_ws()
    _ud_engine(client, UD1)
    _ud_replace(ws)
    plan = _store(ws, client, ud_fx.PID, 'ud')
    assert plan['documents'] == [{'id': 'ud1', 'name': 'Viaje', 'version': 3, 'rule': True}]
    [op] = plan['ops']
    assert [m[:2] for m in op['matched']] == [['ud1', 2]]


def test_ud_an_edit_elsewhere_in_a_matched_document_does_not_refuse_the_replacement():
    client, ws = _ud_ws()
    _ud_engine(client, UD1)
    _ud_replace(ws)
    plan = _store(ws, client, ud_fx.PID, 'ud')
    client._documents['ud1']['version'] += 1
    helper = _approve(APPS['ud'](), client, plan)
    assert helper.done and helper.done[-1]['kind'] == 'applied', helper.errors


def test_ud_an_edit_to_a_matched_value_refuses_the_replacement_saying_what_it_finds_now(replanned):
    client, ws = _ud_ws()
    _ud_engine(client, UD1)
    _ud_replace(ws)
    plan = _store(ws, client, ud_fx.PID, 'ud')
    # A person retypes one of the two lemmas, which the replacement now finds
    # as another value.
    _ud_engine(client, [UD1[0], ('sp-l3', 'marx', 'uw-3', 'ud1')])
    client._documents['ud1']['version'] += 1
    before = len(client.calls)
    helper = _approve(APPS['ud'](), client, plan)
    [said] = said_by(helper)
    assert said.startswith('Nothing was written.'), said
    assert ('Since it was planned, lemma "mar" → "mare" matches other values than the 2 shown '
            '(other values in "Viaje")') in said, said
    assert _writes(client, before) == []
    assert replanned and replanned[-1] is True, replanned


def test_ud_a_value_typed_after_the_replacement_refuses_a_plan_that_also_names_a_change_there(replanned):
    """The turn reads the document again after a person typed a value the
    replacement would match: the change named there is pinned to that read,
    and the replacement still to what its query found."""
    from plaid_agent.ud.toolkit import call_tool
    client, ws = _ud_ws()
    _ud_engine(client, UD1)
    _ud_replace(ws)
    ws._docs.clear()  # as a document the answer's sample did not open
    [lemmas] = [sl for tl in client._documents['ud1']['text_layers'] for k in tl['token_layers']
                for sl in k.get('span_layers') or [] if sl['id'] == ud_fx.LEMMA]
    lemmas['spans'].append({'id': 'sp-l5', 'value': 'mar', 'tokens': ['uw-5']})
    client._documents['ud1']['version'] += 1
    _ud_engine(client, UD1 + [('sp-l5', 'mar', 'uw-5', 'ud1')])
    assert 'Planned' in call_tool(ws, 'set_field', {'document': 'Viaje', 'refs': ['s1.w3'], 'field': 'upos',
                                                    'value': 'NOUN'})
    plan = _store(ws, client, ud_fx.PID, 'ud')
    assert [(d['id'], d['version'], 'rule' in d) for d in plan['documents']] == [('ud1', 4, False)]
    before = len(client.calls)
    helper = _approve(APPS['ud'](), client, plan)
    [said] = said_by(helper)
    assert 'matches 3 places in 1 document, not the 2 shown (1 more in "Viaje")' in said, said
    assert _writes(client, before) == [] and replanned == [True]


def _ud_type(client, span, token, value='mar', others=UD1):
    """A person types the lemma ``value`` on ``token``: the document and the
    query engine both hold it from here on."""
    raw = client._documents['ud1']
    [lemmas] = [sl for tl in raw['text_layers'] for k in tl['token_layers'] for sl in k.get('span_layers') or []
                if sl['id'] == ud_fx.LEMMA]
    lemmas['spans'].append({'id': span, 'value': value, 'tokens': [token]})
    raw['version'] += 1
    _ud_engine(client, list(others) + [(span, value, token, 'ud1')])


def _updated(client, since):
    return [u['id'] for c in client.calls[since:] if c[0] == 'spans.bulk_update' for u in c[1]]


def test_ud_a_value_typed_after_a_replacement_is_not_written_beside_a_keep(replanned):
    """The replacement found two values, a person types a third while the
    turn runs, and one of the two is then kept: the plan stays held to the two
    it found, so the third refuses it."""
    from plaid_agent.ud.toolkit import call_tool
    client, ws = _ud_ws()
    _ud_engine(client, UD1)
    _ud_replace(ws)
    _ud_type(client, 'sp-l5', 'uw-5')
    out = call_tool(ws, 'set_field', {'document': 'Viaje', 'refs': ['s1.w4'], 'field': 'lemma', 'value': 'mar'})
    assert out.startswith('Kept'), out
    plan = _store(ws, client, ud_fx.PID, 'ud')
    assert plan['changes'][0]['rule']['total'] == 1
    before = len(client.calls)
    helper = _approve(APPS['ud'](), client, plan)
    assert _updated(client, before) == []
    [said] = said_by(helper)
    assert 'matches 2 places in 1 document, not the 1 shown (1 more in "Viaje")' in said, said
    assert replanned == [True]


def test_ud_keeping_a_value_typed_after_a_replacement_leaves_the_card_counting_what_it_found():
    """The value kept is the one the person typed, in a document the turn
    reads only then: the replacement never found it, so it is not taken off
    the count of what approval writes."""
    from plaid_agent.ud.toolkit import call_tool
    client, ws = _ud_ws()
    _ud_engine(client, UD1)
    _ud_replace(ws)
    ws._docs.clear()  # as a document the answer's sample did not open
    _ud_type(client, 'sp-l5', 'uw-5')
    out = call_tool(ws, 'set_field', {'document': 'Viaje', 'refs': ['s2.w1'], 'field': 'lemma', 'value': 'mar'})
    assert out.startswith('Kept'), out
    plan = _store(ws, client, ud_fx.PID, 'ud')
    before = len(client.calls)
    helper = _approve(APPS['ud'](), client, plan)
    assert helper.done and helper.done[-1]['kind'] == 'applied', helper.errors
    assert sorted(_updated(client, before)) == ['sp-l1', 'sp-l3']
    [rule] = [c['rule'] for c in plan['changes'] if c.get('rule')]
    assert rule['total'] == 2 and rule['transitions'][0]['count'] == 2


def test_ud_a_label_moved_to_another_dependency_refuses_the_replacement(replanned):
    """The person takes the label off one dependency and gives it to another
    in the same document: as many are found as the card counts, saying the
    same change, and one of them was never on it."""
    from plaid_agent.ud.toolkit import call_tool
    client, ws = _ud_ws()

    def engine(relation):
        client.query = lambda body: (
            {'return': 'entities', 'results': [[{'id': relation, 'value': 'obl', 'document': 'ud1',
                                                 'source': 'sp-l1', 'target': 'sp-l3'}]]}
            if body.get('return') == 'entities' else {'return': 'aggregate', 'results': []})
    engine('r-3')
    call_tool(ws, 'replace_in_field', {'field': 'deprel', 'pattern': 'obl', 'replacement': 'nmod'})
    assert [op['count'] for op in ws.ops] == [1]
    plan = _store(ws, client, ud_fx.PID, 'ud')
    engine('r-2b')
    client._documents['ud1']['version'] += 1
    before = len(client.calls)
    helper = _approve(APPS['ud'](), client, plan)
    assert _writes(client, before) == []
    [said] = said_by(helper)
    assert 'matches other values than the 1 shown (other values in "Viaje")' in said, said
    assert replanned == [True]


# --- the same steps against the other corpus-wide changes -------------------------

def test_ud_a_machine_value_made_after_a_discard_is_not_discarded_beside_a_keep(replanned):
    """A discard is counted and held to the document as the turn read it."""
    from plaid_agent.ud.toolkit import call_tool
    client, ws = _ud_ws()
    machine = {'prov': 'inferred', 'provSource': 'service:ud:parse'}
    raw = client._documents['ud1']
    [upos] = [sl for tl in raw['text_layers'] for k in tl['token_layers'] for sl in k.get('span_layers') or []
              if sl['id'] == ud_fx.UPOS]
    for i, sp in enumerate(upos['spans']):
        sp['metadata'] = dict(machine) if i < 2 else {}
    call_tool(ws, 'discard_predictions', {'document': 'Viaje', 'field': 'upos'})
    assert ws.ops[0]['count'] == 2
    upos['spans'].append({'id': 'sp-u5', 'value': 'VERB', 'tokens': ['uw-5'], 'metadata': dict(machine)})
    raw['version'] += 1
    out = call_tool(ws, 'set_field', {'document': 'Viaje', 'refs': ['s1.w1'], 'field': 'upos',
                                      'value': upos['spans'][0]['value']})
    assert out.startswith('Kept'), out
    plan = _store(ws, client, ud_fx.PID, 'ud')
    assert plan['changes'][0]['rule']['total'] == 1
    before = len(client.calls)
    helper = _approve(APPS['ud'](), client, plan)
    [said] = said_by(helper)
    assert 'matches 2 places in 1 document, not the 1 shown (1 more in "Viaje")' in said, said
    assert _writes(client, before) == [] and replanned == [True]


@pytest.mark.parametrize('read_before', [False, True])
def test_igt_a_value_typed_after_a_replacement_is_on_the_card_when_a_keep_finds_it_again(monkeypatch, replanned,
                                                                                         read_before):
    """igt finds a rule again when a value is kept out of it, and makes its
    count, card and digest from that one finding: the typed value is counted
    and sampled on the card, and approval writes the card's two. In a document
    the turn had not read before the edit, the plan is refused as well."""
    from plaid_agent.igt.toolkit import call_tool
    rows = [_gloss_row('sp-g1', 'Ali', 'w-1'), _gloss_row('sp-x2', 'Ali', 'w-2')]
    client, ws = _igt_ws(monkeypatch, rows)
    [glosses] = [sl for tl in client._documents['d1']['text_layers'] for k in tl['token_layers']
                 for sl in k.get('span_layers') or [] if sl['id'] == igt_fx.GLOSS]
    glosses['spans'].append({'id': 'sp-x2', 'value': 'Ali', 'tokens': ['w-2']})
    if read_before:
        ws.doc('Text 1')
    _replace(ws)
    assert ws.ops[0]['count'] == 2
    glosses['spans'].append({'id': 'sp-x4', 'value': 'Ali', 'tokens': ['w-4']})
    client._documents['d1']['version'] += 1
    _requery(client, rows + [_gloss_row('sp-x4', 'Ali', 'w-4')])
    out = call_tool(ws, 'set_field', {'document': 'Text 1', 'refs': ['s1.w2'], 'field': 'Gloss', 'value': 'Ali'})
    assert out.startswith('Kept'), out
    plan = _store(ws, client, igt_fx.PID, 'igt')
    [rule] = [c['rule'] for c in plan['changes'] if c.get('rule')]
    before = len(client.calls)
    helper = _approve(APPS['igt'](), client, plan)
    assert rule['total'] == 2
    assert [(c['where']['sentence'], c['where']['word']) for c in rule['sample']] == [(1, 1), (2, 1)]
    if read_before:
        assert sorted(_updated(client, before)) == ['sp-g1', 'sp-x4'], (said_by(helper), client.calls[before:])
        return
    [said] = said_by(helper)
    assert said.startswith('Nothing was written. Document "Text 1" has changed since the plan was made.'), said
    assert _writes(client, before) == [] and replanned == [True]


def test_umr_a_node_changed_after_a_concept_wide_change_refuses_the_plan(replanned):
    """umr keeps nothing out of a change over a concept: a node named with
    what it holds is refused as it is planned, and what the change found is
    counted and digested once."""
    from plaid_agent.umr.toolkit import call_tool
    spec = APPS['umr']()
    client = spec['client']()
    ws = spec['workspace'](client, spec['load'](client, spec['pid']))
    call_tool(ws, 'set_attribute_for_concept', {'document': 'Story', 'concept': 'dog|thing', 'regex': True,
                                                'rel': ':polarity', 'value': '-'})
    assert [op['count'] for op in ws.ops] == [2]
    raw = client._documents['umr1']
    [run] = [sp for tl in raw['text_layers'] for k in tl['token_layers'] for sl in k.get('span_layers') or []
             for sp in sl['spans'] if sp['id'] == 'mc-r']
    run['value'] = 'thing'
    raw['version'] += 1
    out = call_tool(ws, 'set_attributes', {'document': 'Story', 'sentence': 1, 'var': 's1d',
                                           'line': ':refer-number singular'})
    assert 'To leave it out, discard_plan' in out, out
    plan = _store(ws, client, spec['pid'], 'umr')
    assert plan['changes'][0]['rule']['total'] == 2
    before = len(client.calls)
    helper = _approve(spec, client, plan)
    [said] = said_by(helper)
    assert 'matches 3 places in 1 document, not the 2 shown (1 more in "Story")' in said, said
    assert _writes(client, before) == [] and replanned == [True]
