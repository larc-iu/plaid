"""The announcements resource. What each method sends is in the shared request
table (``test_requests.py``). Here: the answer is snake_cased with the
namespace stripped, a write joins no open operation, and a write queues on a
batch while a read still goes over the wire. The twin of
plaid-client-js's test/announcements.test.js."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))

from plaid_client import http
from plaid_client.client import PlaidClient
from plaid_client.testing import recording_session


def test_an_announcement_reads_back_snake_cased_with_the_callers_read_state():
    client = PlaidClient('http://example.test', 'tok')
    client.session = recording_session([{
        'announcement/id': 'a1',
        'announcement/title': 'Downtime',
        'announcement/body': 'Down on **Friday**.',
        'announcement/important': True,
        'announcement/expires-at': None,
        'announcement/created-at': '2026-12-04T10:00:00.000000000Z',
        'announcement/created-by': 'admin@example.com',
        'announcement/updated-at': '2026-12-04T10:00:00.000000000Z',
        'announcement/read': True,
        'announcement/read-at': '2026-12-04T11:00:00.000000000Z',
    }])
    assert client.announcements.mark_read('a1') == {
        'id': 'a1',
        'title': 'Downtime',
        'body': 'Down on **Friday**.',
        'important': True,
        'expires_at': None,
        'created_at': '2026-12-04T10:00:00.000000000Z',
        'created_by': 'admin@example.com',
        'updated_at': '2026-12-04T10:00:00.000000000Z',
        'read': True,
        'read_at': '2026-12-04T11:00:00.000000000Z',
    }


def test_an_announcement_write_joins_no_open_operation():
    client = PlaidClient('http://example.test', 'tok')
    client.session = recording_session([{}])
    with client.operation('an edit'):
        client.announcements.create('T', 'B')
        client.announcements.update('a1', title='U')
        client.announcements.mark_read('a1')
    sent = client.session.sent
    assert len(sent) == 3
    for request in sent:
        assert 'group-id' not in request['url'], request['url']
        assert 'group-id' not in (request['params'] or {}), request['params']


def test_a_write_queues_on_a_batch_and_a_read_still_goes_over_the_wire(monkeypatch):
    # The pagination helpers call http.make_request directly rather than the
    # client's own _request, so the module function is what gets stubbed.
    calls = []

    def fake(client, method, path, **kwargs):
        calls.append((method, path))
        return {'entries': [], 'next_cursor': None}

    monkeypatch.setattr(http, 'make_request', fake)
    batch = PlaidClient('http://example.test', 'tok').batch()
    assert batch.announcements.mark_read('a1') == {'batched': True}
    assert len(batch.operations) == 1
    assert batch.operations[0]['path'] == '/api/v1/announcements/a1/read'

    batch.announcements.list()
    assert calls == [('GET', '/api/v1/announcements')]
    assert len(batch.operations) == 1
