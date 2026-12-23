"""A batch over MAX_BATCH_OPS goes as consecutive requests (see
``PlaidClient._post_batch``). These pin what each request carries and what the
caller gets back."""

import json
import os
import sys
from urllib.parse import parse_qs, urlparse

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))

from plaid_client.client import MAX_BATCH_OPS, PlaidClient
from plaid_client.testing import Response, recording_session


def _version_of(path):
    values = parse_qs(urlparse(path).query).get('document-version')
    return values[0] if values else None


def _stub_batch_server(client, start):
    """Answers each batch POST as the server does: one result per op, and each
    result's X-Document-Versions header says the version after that op (every
    op bumps the document once). Returns the ops each request carried."""
    requests = []
    version = [start]

    def answer(request):
        ops = json.loads(request['data'])
        requests.append(ops)
        results = []
        for _ in ops:
            version[0] += 1
            results.append({
                'status': 200,
                'headers': {'X-Document-Versions': json.dumps({'d1': version[0]}),
                            'Content-Type': 'application/json'},
                'body': {'token/id': 't1', 'token/begin': 0,
                         'document/version': version[0]},
            })
        return (200, results)

    client.session = recording_session(answer)
    return requests


def test_a_split_strict_batch_claims_on_each_later_request_the_version_the_one_before_left():
    client = PlaidClient('http://x', 'tok')
    client.enter_strict_mode('d1')
    client.document_versions = {'d1': 21}
    requests = _stub_batch_server(client, 21)
    b = client.batch()
    for i in range(MAX_BATCH_OPS + 1):
        b.tokens.patch_metadata(f't{i}', [{'op': 'set', 'path': ['k'], 'value': i}])
    results = b.submit()

    assert len(results) == MAX_BATCH_OPS + 1
    assert len(requests) == 2
    assert all(_version_of(op['path']) == '21' for op in requests[0])
    # The first request bumped the document once per op, so the second must
    # claim what the first left, not what the document had at queue time.
    assert [_version_of(op['path']) for op in requests[1]] == [str(21 + MAX_BATCH_OPS)]
    assert client.document_versions['d1'] == 22 + MAX_BATCH_OPS


def test_a_batch_result_keeps_its_status_and_headers_and_only_its_body_is_recased():
    client = PlaidClient('http://x', 'tok')
    _stub_batch_server(client, 1)
    b = client.batch()
    b.tokens.delete('t1')
    [result] = b.submit()

    assert sorted(result['headers']) == ['Content-Type', 'X-Document-Versions']
    assert result['body'] == {'id': 't1', 'begin': 0, 'version': 2}
    assert result['status'] == 200


def _submit_failing(op_count, ok_requests, status):
    """Submit ``op_count`` deletes to a server that answers the first
    ``ok_requests`` batch POSTs and fails the next, with ``status`` or, when it
    is 0, with a dropped connection. Returns the error raised."""
    import pytest
    import requests as requests_lib

    # A lost answer is sent again under its key, at once here.
    client = PlaidClient('http://x', 'tok', retry_delays=[0, 0, 0])
    sent = []

    def answer(request):
        ops = json.loads(request['data'])
        sent.append(ops)
        if len(sent) > ok_requests:
            if status == 0:
                raise requests_lib.ConnectionError('Connection refused')
            return Response(status, {'error': 'Token t2400 not found'}, reason='Not Found')
        return (200, [{'status': 204, 'headers': {}, 'body': {'token/id': 't'}} for _ in ops])

    client.session = recording_session(answer)
    b = client.batch()
    for i in range(op_count):
        b.tokens.delete(f't{i}')
    with pytest.raises(Exception) as info:
        b.submit()
    return info.value


def test_a_split_batch_that_fails_part_way_says_how_many_operations_were_saved():
    error = _submit_failing(2500, 2, 404)
    assert error.status == 404
    assert error.committed == 2000
    assert len(error.committed_results) == 2000
    assert error.committed_results[0]['body'] == {'id': 't'}


def test_a_batch_refused_at_its_first_request_saved_nothing_and_says_so():
    error = _submit_failing(3, 0, 404)
    assert error.status == 404
    assert error.committed == 0
    assert error.committed_results == []


def test_a_connection_lost_on_a_later_request_still_reports_the_requests_before_it():
    error = _submit_failing(1500, 1, 0)
    assert error.status == 0
    assert error.committed == 1000
    assert len(error.committed_results) == 1000


def test_a_batch_whose_document_lock_is_lost_between_its_requests_sends_no_more():
    # clients-parity-r4#2: the loss was looked for only as each op was queued.
    import pytest
    from plaid_client import DocumentLockLost

    client = PlaidClient('http://x', 'tok')
    lost = DocumentLockLost('The lock on document d1 lapsed', 'd1')
    sent = []

    def answer(request):
        ops = json.loads(request['data'])
        sent.append(ops)
        client.document_lock_lost = lost
        return (200, [{'status': 204, 'headers': {}, 'body': None} for _ in ops])

    client.session = recording_session(answer)
    b = client.batch()
    for i in range(MAX_BATCH_OPS + 1):
        b.tokens.delete(f't{i}')
    with pytest.raises(DocumentLockLost) as info:
        b.submit()
    assert info.value.committed == MAX_BATCH_OPS and len(info.value.committed_results) == MAX_BATCH_OPS
    assert len(sent) == 1
    # One lost before the batch is sent sends nothing.
    client.document_lock_lost = None
    late = client.batch()
    late.tokens.delete('t1')
    client.document_lock_lost = lost
    with pytest.raises(DocumentLockLost) as info:
        late.submit()
    assert info.value.committed == 0 and len(sent) == 1
