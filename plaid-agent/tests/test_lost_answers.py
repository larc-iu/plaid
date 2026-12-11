"""A write whose answer never came back may have been saved (conc-2026-09-29 V8).

H8-2: a plan batch the core committed, whose answer was lost, counted as not
applied. The user was told "PlaidAPIError: Network error: ... Nothing was
written", and approving again wrote the plan a second time over the first
attempt's leftovers.

H8-6: a lost answer to the service's save of the turn left the sidebar entry
unwritten, so the turn read as unfinished, and Retry asked the model the same
question twice. The save said "could not be reached.." with two periods.
"""

import pytest

from plaid_client import PlaidAPIError, testing

import test_stale_by_sentence as sbs
from fixtures import FakeClient
from test_service_flow import Helper, _request, _seed, _service

from plaid_agent.core import plan as core_plan
from plaid_agent.core import turn as turn_mod
from plaid_agent.core.agent import TurnResult
from plaid_agent.core.conversation import ConversationStore
from plaid_agent.core.ops import RECORD_PROTOCOL

APPS = sbs.APPS


def _lost(method='POST', path='/api/v1/batch'):
    # As the real client raises one: the network's own error under it.
    return PlaidAPIError(f'Network error: Remote end closed connection at http://h:8085{path}',
                         status=0, url=f'http://h:8085{path}', method=method,
                         original_error=ConnectionError('Remote end closed connection'))


@pytest.fixture(params=sorted(APPS))
def spec(request):
    return APPS[request.param]()


def _stored(spec, client):
    conv, _ = ConversationStore(client, 'u@x', spec['pid'], spec['app']).load('c1')
    return conv['display'][1]


def test_a_batch_whose_answer_was_lost_counts_as_maybe_written(spec, monkeypatch):
    client = spec['client']()
    plan, _ = sbs._plan(spec, client)
    real = core_plan.Batcher.flush

    def committed_but_unanswered(self):
        real(self)
        raise _lost()

    monkeypatch.setattr(core_plan.Batcher, 'flush', committed_but_unanswered)
    svc = spec['service']()
    spec = {**spec, 'service': lambda: svc}   # one running service, as in production
    helper = sbs._approve(spec, client, plan)
    assert not helper.errors
    [done] = helper.done
    rows = len(plan['ops'])
    assert done['message'] == (f'Partly applied: 0 of {rows} changes written. '
                               'The server did not answer for the rest.')
    item = _stored(spec, client)
    assert item['status'] == 'partial' and item['unknown'] is True

    # Approving again does not write the plan a second time.
    monkeypatch.setattr(core_plan.Batcher, 'flush', real)
    before = len(client.writes)
    sbs._approve(spec, client, plan)
    assert len(client.writes) == before


def test_a_refused_connection_still_says_nothing_was_written():
    import requests
    import urllib3
    refused = PlaidAPIError('Network error: refused at http://h:8085/api/v1/batch', status=0,
                            url='http://h:8085/api/v1/batch', method='POST',
                            original_error=requests.exceptions.ConnectionError(
                                urllib3.exceptions.MaxRetryError(
                                    None, '/', urllib3.exceptions.NewConnectionError(None, 'no'))))
    assert not core_plan.outcome_unknown(refused)
    assert core_plan.outcome_unknown(_lost())
    assert not core_plan.outcome_unknown(_lost('GET', '/api/v1/documents/d1'))


def test_a_proxy_502_or_504_on_a_write_is_an_unknown_outcome():
    # R4-3-4: a proxy answering for the server is no answer, as the client's
    # is_unknown_outcome counts it. A read answered so wrote nothing.
    for status in (502, 504):
        write = PlaidAPIError(f'HTTP {status} Bad Gateway', status=status,
                              url='http://h:8085/api/v1/batch', method='POST')
        assert core_plan.outcome_unknown(write)
        read = PlaidAPIError(f'HTTP {status} Bad Gateway', status=status,
                             url='http://h:8085/api/v1/documents/d1', method='GET')
        assert not core_plan.outcome_unknown(read)
    refused = PlaidAPIError('HTTP 500 boom', status=500, url='http://h:8085/api/v1/batch', method='POST')
    assert not core_plan.outcome_unknown(refused)


@pytest.mark.parametrize('where', ['may_approve', '_reviewed'])
def test_an_approval_whose_settings_cannot_be_read_tells_the_requester_one_scrubbed_line(spec, monkeypatch, where):
    # R4-3-6: the two refusals before a plan's first write sent str(e), which
    # for a network failure is urllib3's retry chain naming the core's host.
    import requests
    client = spec['client']()
    plan, _store = sbs._plan(spec, client)
    svc = spec['service']()

    def unreachable(*a, **k):
        raise PlaidAPIError("Network error: HTTPConnectionPool(host='core.internal', port=8085): Max retries "
                            'exceeded at http://core.internal:8085/api/v1/projects/p1', status=0,
                            url='http://core.internal:8085/api/v1/projects/p1', method='GET',
                            original_error=requests.exceptions.ConnectionError('reset'))

    monkeypatch.setattr(type(svc), where, staticmethod(unreachable) if where == '_reviewed' else unreachable)
    if where == '_reviewed':
        helper = sbs._approve({**spec, 'service': lambda: svc}, client, plan)
    else:
        # Asked by a page before it writes a plan of its own.
        svc.cfg = sbs.ModelConfig(model='fake/model')
        svc.service_id = f'{spec["app"]}:assist:fake'
        helper = Helper(request_id='r9')
        svc.process_request({'requester_client': client, 'requester_id': 'u@x', 'project_id': spec['pid'],
                             'delegated_projects': [spec['pid']], 'conversation_id': 'c1', 'record': RECORD_PROTOCOL, 'op': 'approve',
                             'plan_id': plan['id'], 'preflight': True}, helper)
    [error] = helper.errors
    text = error if isinstance(error, str) else str(error)
    assert text.startswith('Nothing was written.'), text
    assert 'core.internal' not in text and '8085' not in text and 'HTTPConnectionPool' not in text, text


def test_a_bug_in_the_assistant_reaches_the_user_without_its_class(caplog):
    # R4-3-6: the user reads one sentence, the operator's log has the class.
    def run(tracker):
        raise KeyError('x')

    with caplog.at_level('ERROR'), pytest.raises(core_plan.PlanError) as caught:
        core_plan.applying([{'kind': 'x'}], run)
    assert str(caught.value) == 'The assistant stopped on an error.'
    assert 'KeyError' in caplog.text

    # A refusal the assistant wrote is told as written, without its class.
    from plaid_agent.core.tools import ValueRefusal

    def refuse(tracker):
        raise ValueRefusal('the text no longer reads "x" at 0-1', kind='conflict')

    with pytest.raises(core_plan.PlanError) as caught:
        core_plan.applying([{'kind': 'x'}], refuse)
    assert str(caught.value) == 'the text no longer reads "x" at 0-1'


def test_a_client_error_reaches_the_user_without_its_class_or_address():
    def run(tracker):
        raise PlaidAPIError('HTTP 400 Span value is required at http://h:8085/api/v1/spans',
                            status=400, url='http://h:8085/api/v1/spans', method='POST')

    with pytest.raises(core_plan.PlanError) as caught:
        core_plan.applying([{'kind': 'x'}], run)
    assert str(caught.value) == 'HTTP 400 Span value is required'
    assert caught.value.unknown is False


def test_a_conversation_save_whose_answer_was_lost_is_sent_again():
    client = FakeClient()
    store = ConversationStore(client, 'u@x', 'p1', 'igt')
    real = client.user_data.put
    failures = [_lost('PUT', '/api/v1/users/u@x/data/k')]

    def put(user_id, key, value, version=None):
        real(user_id, key, value, version=version)
        if failures:
            raise failures.pop()

    client.user_data.put = put
    store.save('c1', {'messages': [], 'display': []}, {'id': 'c1', 'pending': None})
    conv, meta = store.load('c1')
    assert meta == {'id': 'c1', 'pending': None}


def test_a_save_while_the_server_restarts_waits_for_it(monkeypatch):
    """A1-IGT-1: a turn that ended while the server restarted saved into a
    proxy's 502 and lost the answer, though the server was back fifteen
    seconds later. Reads and writes of the record wait the restart out."""
    from plaid_agent.core import conversation as conversation_mod
    waited = []
    monkeypatch.setattr(conversation_mod, '_pause', waited.append)
    client = FakeClient()
    store = ConversationStore(client, 'u@x', 'p1', 'igt')
    real_put, real_get = client.user_data.put, client.user_data.get
    away = {'put': 3, 'get': 2}

    def put(user_id, key, value, version=None):
        if away['put']:
            away['put'] -= 1
            raise PlaidAPIError('HTTP 502 Bad Gateway', status=502, method='PUT')
        return real_put(user_id, key, value, version=version)

    def get(user_id, key):
        if away['get']:
            away['get'] -= 1
            raise PlaidAPIError('HTTP 503 Unavailable', status=503, method='GET')
        return real_get(user_id, key)

    client.user_data.put, client.user_data.get = put, get
    store.save('c1', {'messages': [], 'display': []}, {'id': 'c1', 'pending': None})
    assert store.load('c1')[1] == {'id': 'c1', 'pending': None}
    assert waited == [1.0, 2.0, 4.0, 1.0, 2.0]


def test_a_server_away_for_good_is_given_up_on(monkeypatch):
    from plaid_agent.core import conversation as conversation_mod
    waited = []
    monkeypatch.setattr(conversation_mod, '_pause', waited.append)
    client = FakeClient()
    store = ConversationStore(client, 'u@x', 'p1', 'igt')

    def put(user_id, key, value, version=None):
        raise PlaidAPIError('HTTP 504 Gateway Timeout', status=504, method='PUT')

    client.user_data.put = put
    with pytest.raises(PlaidAPIError):
        store.save('c1', {'messages': [], 'display': []}, {'id': 'c1'})
    assert sum(waited) >= conversation_mod.SERVER_AWAY_S and len(waited) < 20


def test_a_refused_conversation_save_is_not_sent_again():
    client = FakeClient()
    store = ConversationStore(client, 'u@x', 'p1', 'igt')
    calls = []

    def put(user_id, key, value, version=None):
        calls.append(key)
        raise PlaidAPIError('HTTP 413 Too large', status=413, method='PUT')

    client.user_data.put = put
    with pytest.raises(PlaidAPIError):
        store.save('c1', {'messages': [], 'display': []}, {'id': 'c1'})
    assert len(calls) == 1


def test_a_save_that_failed_says_so_with_one_period(monkeypatch):
    client = FakeClient()
    _seed(client)

    def fake_run_turn(cfg, kit, ws, system, transcript, on_progress, cancelled, on_text=None):
        return TurnResult('Two words.', [{'role': 'assistant', 'content': 'Two words.'}], [])

    monkeypatch.setattr(turn_mod, 'run_turn', fake_run_turn)
    monkeypatch.setattr(ConversationStore, 'write', lambda self, *a, **k: (_ for _ in ()).throw(
        PlaidAPIError('HTTP 413 The value is too large.', status=413, method='PUT')))
    helper = Helper()
    _service().process_request(_request(client), helper)
    [done] = helper.done
    assert '..' not in done['warning']
    assert done['warning'] == 'This answer was too large to save.'
    assert done['item']['text'] == 'Two words.', 'the answer goes out whole, shown once'

    monkeypatch.setattr(ConversationStore, 'write', lambda self, *a, **k: (_ for _ in ()).throw(
        _lost('PUT', '/api/v1/users/u@x/data/k')))
    helper = Helper()
    _service().process_request(_request(client), helper)
    assert helper.done[0]['warning'] == ('Saving the conversation got no answer, so this answer may not '
                                         'be in the record yet.')


def test_a_failed_final_save_ends_the_request_once_with_the_answer(monkeypatch):
    """A2-UD-2: the server finishes a request on its first terminal event, so
    an error sent before the answer refused the answer that followed it. The
    request now ends once, with the answer whole (the item the record would
    have held, plan and all) for the page to write, and no error."""
    client = FakeClient()
    _seed(client)

    def fake_run_turn(cfg, kit, ws, system, transcript, on_progress, cancelled, on_text=None):
        return TurnResult('Two words.', [{'role': 'assistant', 'content': 'Two words.'}], [])

    monkeypatch.setattr(turn_mod, 'run_turn', fake_run_turn)
    monkeypatch.setattr(ConversationStore, 'write', lambda self, *a, **k: (_ for _ in ()).throw(
        PlaidAPIError('HTTP 500 Internal error', status=500, method='PUT')))
    helper = Helper()
    _service().process_request(_request(client), helper)
    assert helper.errors == []
    [done] = helper.done
    assert done['kind'] == 'turn' and done['message'] == 'Two words.'
    item = done['item']
    assert item['kind'] == 'assistant' and item['text'] == 'Two words.' and item['created_at']
    assert item['service'] == 'igt:assist:fake' and 'plan' in item


def test_a_plan_over_one_document_writes_at_the_version_it_had_once_held(spec):
    """conc-2026-09-29 D9: a batch of the plan's that lands after the apply
    gave up on it is refused over an edit made since, as a service's is."""
    client = spec['client']()
    plan, _ = sbs._plan(spec, client)
    version = client._documents[spec['did']]['version']
    helper = sbs._approve(spec, client, plan)
    assert helper.done and helper.done[-1]['kind'] == 'applied', helper.errors
    writes = [kind for kind, _ in client.writes]
    assert writes and client.stamps == [(kind, spec['did'], version) for kind in writes]
    assert client.strict_mode_document_id is None


def test_a_new_document_is_written_without_the_held_documents_version():
    """A plan that edits one document and creates another holds the one, in
    strict mode. The new document's writes claimed the held one's version
    and would all have been refused."""
    from fixtures import FakeClient as IgtClient
    from plaid_agent.igt.plan import execute_plan
    from plaid_agent.igt.project import load_project
    c = IgtClient()
    project = load_project(c, 'p1')
    ops = [{'kind': 'set_doc_metadata', 'document_id': 'd1', 'field': 'Date', 'value': '', 'label': ''},
           {'kind': 'create_document', 'name': 'Text 2', 'text': 'Gam-ar.\n', 'metadata': {}, 'label': ''}]
    with core_plan.holding(c, ['d1']):
        execute_plan(c, ops, source='s', label='l', project=project)
    assert [kind for kind, _, _ in c.stamps] == ['documents.patch_metadata']


# --- which changes a plan that stopped partway wrote (Luke's ruling Q4) ------

def test_a_change_is_written_once_every_batch_holding_it_committed():
    b = core_plan.TrackingBatcher(testing.FakeClient([]))
    ops = [{'_row': 0}, {'_row': 1}, {'_row': 1}, {'_row': 2}]
    b.expect(ops)
    b.add(lambda batch: None)
    b.finish(ops[0])                 # queued, not yet sent
    assert b.written_rows() == []
    b.flush()
    assert b.written_rows() == [0]
    b.add(lambda batch: None)
    b.finish(ops[1])                 # one of row 1's two ops
    b.flush()
    assert b.written_rows() == [0], 'a change of two ops needs both'
    b.add(lambda batch: None)
    b.finish(ops[2])
    b.finish(ops[3])
    assert b.written_rows() == [0], 'its last write is still queued'
    b.flush()
    assert b.written_rows() == [0, 1, 2]


def _plan_of(spec, client, *tools):
    """sbs._plan with several changes staged in one workspace."""
    from importlib import import_module
    from plaid_agent.core.conversation import assistant_item, build_meta, user_item
    call_tool = import_module(f'plaid_agent.{spec["app"]}.toolkit').call_tool
    ws = spec['workspace'](client, spec['load'](client, spec['pid']))
    for name, args in tools:
        out = call_tool(ws, name, dict(args))
        assert ws.ops, out
    plan = ws.plan_payload()
    store = ConversationStore(client, 'u@x', spec['pid'], spec['app'])
    item = assistant_item('Planned.', plan, [], [], '', 'fake/model', service=f'{spec["app"]}:assist:fake')
    conv = {'messages': [{'role': 'user', 'content': 'do it'}], 'display': [user_item('do it'), item]}
    store.save('c1', conv, build_meta(None, 'c1', conv, f'{spec["app"]}:assist:fake', 'fake/model',
                                      pending={'kind': 'apply', 'request_id': 'r9',
                                               'plan_id': plan['id']}))
    return plan


def test_a_umr_plan_whose_first_batch_answer_was_lost_leaves_no_anchor_alone(monkeypatch):
    """A node is its anchor token and its concept span, now one batch. With
    the anchors in a batch of their own, a lost answer on it left anchors
    whose ids never came back, so nothing could take them out, and the
    editor's repair deleted them on someone's next open, under their name
    (conc-2026-09-29 F-PY leftover). A failure in the edges' batch after it
    leaves whole nodes."""
    from umr_fixtures import SENTENCE_1_PENMAN
    spec = APPS['umr']()
    client = spec['client']()
    text = SENTENCE_1_PENMAN.replace(':aspect performance)', ':ARG1 (s1c / cat)\n    :aspect performance)')
    plan = _plan_of(spec, client, ('set_attributes', {'document': 'Story', 'sentence': 2, 'var': 's2r',
                                                      'line': ':aspect state'}),
                    ('apply_penman', {'document': 'Story', 'sentence': 1, 'text': text}))
    kinds = [op['kind'] for op in plan['ops']]
    assert 'create_node' in kinds and 'create_node' != kinds[0], kinds
    real = core_plan.Batcher.flush

    def lost(self):
        real(self)
        raise _lost()

    monkeypatch.setattr(core_plan.Batcher, 'flush', lost)
    svc = spec['service']()
    spec = {**spec, 'service': lambda: svc}
    helper = sbs._approve(spec, client, plan)
    [done] = helper.done
    assert done['message'] == (f'Partly applied: 0 of {len(kinds)} changes written. '
                               'The server did not answer for the rest.')
    [first] = client.batches
    anchors = [row['id'] for kind, p in first if kind == 'tokens.bulk_create' for row in p]
    spans = [p for kind, p in first if kind == 'spans.create']
    assert anchors and sorted(t for p in spans for t in p['args'][1]) == sorted(anchors)
    assert client.payloads('tokens.bulk_delete') == []


def _second_send_fails(monkeypatch):
    real = core_plan.Batcher.flush
    sent = []

    def flush(self):
        if self._batch is not None or any(self._bulk.values()):
            sent.append(1)
            if len(sent) == 2:
                raise PlaidAPIError('HTTP 500 boom', status=500, method='POST')
        real(self)
    monkeypatch.setattr(core_plan.Batcher, 'flush', flush)


def test_an_igt_change_finished_in_the_second_batch_is_not_written_when_it_fails(monkeypatch):
    from fixtures import FakeClient as IgtClient
    from plaid_agent.igt.plan import execute_plan
    from plaid_agent.igt.project import load_project
    ops = [{'kind': 'rename_entry', 'item_id': 'vi-gam2', 'form': 'net', 'label': 'a', '_row': 0},
           {'kind': 'delete_entry', 'item_id': 'vi-erg', 'links': ['l-2'], 'label': 'b', '_row': 1},
           {'kind': 'rename_document', 'document_id': 'd1', 'name': 'Two', 'label': 'c', '_row': 2}]
    _second_send_fails(monkeypatch)
    c = IgtClient()
    with pytest.raises(core_plan.PlanError) as caught:
        execute_plan(c, ops, source='s', label='l', project=load_project(c, 'p1'))
    # The entry rename and delete are the lexicon's last batch, after every document write.
    assert caught.value.written == [2], 'the entry rename and delete are in the second batch'


def test_a_ud_head_and_the_lemma_it_hangs_on_go_in_one_batch():
    """A head on a word with no lemma needs a lemma span first. The relation
    names it by its id in the same batch, so a failure never leaves the lemma
    without the head, which took a second batch before."""
    from plaid_agent.ud.plan import execute_plan
    spec = APPS['ud']()
    client = spec['client']()
    ws = spec['workspace'](client, spec['load'](client, spec['pid']))
    from plaid_agent.ud.toolkit import call_tool
    call_tool(ws, 'set_field', {'document': 'Viaje', 'refs': ['s1.w1'], 'field': 'lemma', 'value': 'ir'})
    call_tool(ws, 'set_head', {'document': 'Viaje', 'ref': 's2.w1', 'head': 0, 'deprel': 'root'})
    execute_plan(client, ws.ops, source='s', label='l', project=ws.project)
    assert len(client.batches) == 1


def _plan_operation(client):
    [at] = [i for i, tag in enumerate(client.operation_tags) if tag['kind'] == 'assistant-plan']
    return at


def test_the_history_label_of_a_partly_applied_plan_names_what_was_written(monkeypatch):
    """The audit group was labelled with the whole plan when only part of it
    was written (conc-2026-09-29 REV-F-PY). It now names the changes written
    in full."""
    spec = APPS['igt']()
    client = spec['client']()
    # Deleting an entry is for a maintainer of the lexicon's project.
    client.project['maintainers'] = ['u@x']
    # An entry delete is in the igt executor's second batch.
    plan = _plan_of(spec, client,
                    ('set_field', {'document': 'd1', 'refs': ['s1.w2'], 'field': 'Gloss', 'value': 'fish'}),
                    ('delete_entry', {'entry_id': 'vi-gam2'}))
    _second_send_fails(monkeypatch)
    svc = spec['service']()
    spec = {**spec, 'service': lambda: svc}
    helper = sbs._approve(spec, client, plan)
    [done] = helper.done
    assert done['partial'] is True
    written = [plan['ops'][i] for i in _stored(spec, client)['written']]
    assert written and len(written) < len(plan['ops'])
    at = _plan_operation(client)
    assert client.operation_labels[at] == f'Assistant, partly applied: {svc.summarize(written)}'
    assert client.operations[at] == f'Assistant: {svc.summarize(plan["ops"])}'


def test_a_plan_with_no_change_written_in_full_says_it_is_part_of_the_plan(monkeypatch):
    spec = APPS['igt']()
    client = spec['client']()
    # The plan's one batch landed and its answer was lost, so no change is
    # known to be written in full.
    plan = _plan_of(spec, client,
                    ('set_field', {'document': 'd1', 'refs': ['s1.w2'], 'field': 'Gloss', 'value': 'fish'}))
    real = core_plan.Batcher.flush

    def lost(self):
        real(self)
        raise _lost()

    monkeypatch.setattr(core_plan.Batcher, 'flush', lost)
    svc = spec['service']()
    spec = {**spec, 'service': lambda: svc}
    sbs._approve(spec, client, plan)
    assert _stored(spec, client)['written'] == []
    assert client.operation_labels[_plan_operation(client)] == \
        f'Assistant, partly applied: part of {svc.summarize(plan["ops"])}'


# --- a plan over several documents holds each at its own version ------------

def _two_documents():
    import copy
    from fixtures import FakeClient as IgtClient, document_raw
    d2 = copy.deepcopy(document_raw())
    d2.update(id='d2', name='Text 2', version=11)
    for text_layer in d2['text_layers']:
        for token_layer in text_layer['token_layers']:
            for span_layer in token_layer.get('span_layers') or []:
                for span in span_layer.get('spans') or []:
                    span['id'] = 'd2-' + span['id']
    return IgtClient(documents={'d1': document_raw(), 'd2': d2})


def test_a_plan_over_two_documents_stamps_each_write_with_its_own_documents_version():
    """F-PY left a plan over several documents with the locks alone, so a
    batch of it that landed late was not refused (conc-2026-09-29). Each
    write now carries the version of the document it is for, and one bulk
    update never reaches two documents, which the server refuses stamped."""
    from plaid_agent.igt.plan import execute_plan
    from plaid_agent.igt.project import load_project
    c = _two_documents()
    project = load_project(c, 'p1')
    ops = [{'kind': 'set_doc_metadata', 'document_id': 'd1', 'field': 'Date', 'value': '', 'label': ''},
           {'kind': 'set_span', 'document_id': 'd1', 'layer_id': 'sl-mgloss', 'token_id': 'm-1a',
            'span_id': 'sp-m1a', 'value': 'X', 'label': ''},
           {'kind': 'set_doc_metadata', 'document_id': 'd2', 'field': 'Date', 'value': '', 'label': ''},
           {'kind': 'set_span', 'document_id': 'd2', 'layer_id': 'sl-mgloss', 'token_id': 'm-1a',
            'span_id': 'd2-sp-m1a', 'value': 'Y', 'label': ''},
           {'kind': 'rename_entry', 'item_id': 'vi-gam2', 'form': 'net', 'label': ''}]
    with core_plan.holding(c, ['d1', 'd2']):
        execute_plan(c, ops, source='s', label='l', project=project)
    assert sorted((kind, doc, version) for kind, doc, version in c.stamps) == [
        ('documents.patch_metadata', 'd1', 7), ('documents.patch_metadata', 'd2', 11),
        ('spans.bulk_update', 'd1', 7), ('spans.bulk_update', 'd2', 11)]
    # The entry rename is no document's, and carries no stamp.
    assert ('vocab_items.update', ('vi-gam2', 'net')) in c.writes
    updates = [p for kind, p in c.writes if kind == 'spans.bulk_update']
    assert sorted([item['id'] for item in p] for p in updates) == [['d2-sp-m1a'], ['sp-m1a']]
    # Strict mode is put back as it was.
    assert c.strict_mode_document_id is None
    assert getattr(c, core_plan.HELD_DOCUMENTS, None) is None


def test_a_write_made_on_the_client_under_two_held_documents_carries_no_stamp():
    """A write the executor makes itself (a text edit) is never stamped with
    the version of the document the batcher last queued for."""
    c = _two_documents()
    with core_plan.holding(c, ['d1', 'd2']):
        b = core_plan.Batcher(c)
        with b.writing_for('d1'):
            b.add(lambda batch: batch.spans.update('sp-m1a', 'X'))
        c.texts.update('t-1', [])
        b.flush()
    assert [(kind, doc) for kind, doc, _ in c.stamps] == [('spans.update', 'd1')]


def test_a_write_names_the_id_of_a_create_whichever_batch_holds_it():
    """A plan past the batch's budget goes in several batches, and a write
    naming a row the plan creates names the id the plan made it under, in the
    create's batch or a later one."""
    from fixtures import FakeClient as IgtClient
    c = IgtClient()
    b = core_plan.Batcher(c, budget=2)
    made = b.new_id()
    b.add(lambda batch: batch.spans.create('L', ['t'], 'x', id=made))
    b.add(lambda batch: batch.spans.patch_metadata(made, []))    # same batch
    b.add(lambda batch: batch.spans.patch_metadata(made, []))    # the budget flushed the create
    b.flush()
    assert [len(batch) for batch in c.batches] == [2, 1]
    assert [p for kind, p in c.calls if kind == 'spans.patch_metadata'] == [(made, []), (made, [])]
