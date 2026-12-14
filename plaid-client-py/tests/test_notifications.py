"""The notifications resource and ``projects.notify``. What each method sends
is in the shared request table (``test_requests.py``). Here: the answer is
snake_cased with the namespace stripped, the page keeps its unread count, and
no write joins an open operation. The twin of plaid-client-js's
test/notifications.test.js."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))

from plaid_client.client import PlaidClient
from plaid_client.testing import recording_session

WIRE_NOTICE = {
    'notification/id': 'n1',
    'notification/recipient': 'a@x.org',
    'notification/project': 'p1',
    'notification/project-name': 'Tsez',
    'notification/kind': 'models.training-failed',
    'notification/title': 'Training failed',
    'notification/body': 'Out of memory.',
    'notification/link': '/igt/projects/p1?tab=models',
    'notification/data': {'runs': 2},
    'notification/created-at': '2026-12-14T10:00:00.000000000Z',
    'notification/created-by': 'admin@example.com',
    'notification/read': False,
    'notification/read-at': None,
}


def test_a_page_of_notifications_reads_back_snake_cased_with_the_unread_count():
    client = PlaidClient('http://example.test', 'tok')
    client.session = recording_session([{'entries': [WIRE_NOTICE], 'next-cursor': None,
                                         'unread-count': 1}])
    page = client.notifications.list_page(limit=100)
    assert page['unread_count'] == 1
    assert page['next_cursor'] is None
    assert page['entries'] == [{
        'id': 'n1',
        'recipient': 'a@x.org',
        'project': 'p1',
        'project_name': 'Tsez',
        'kind': 'models.training-failed',
        'title': 'Training failed',
        'body': 'Out of memory.',
        'link': '/igt/projects/p1?tab=models',
        'data': {'runs': 2},
        'created_at': '2026-12-14T10:00:00.000000000Z',
        'created_by': 'admin@example.com',
        'read': False,
        'read_at': None,
    }]


def test_a_notification_write_joins_no_open_operation():
    client = PlaidClient('http://example.test', 'tok')
    client.session = recording_session([{'count': 1}])
    with client.operation('an edit'):
        client.projects.notify('p1', kind='k', title='T', to='maintainers')
        client.notifications.mark_read('n1')
        client.notifications.mark_all_read()
        client.notifications.delete('n1')
    sent = client.session.sent
    assert len(sent) == 4
    for request in sent:
        assert 'group-id' not in request['url'], request['url']
        assert 'group-id' not in (request['params'] or {}), request['params']


def _sent_body(request):
    import json
    if request['json'] is not None:
        return request['json']
    data = request['data']
    return json.loads(data.decode() if isinstance(data, bytes) else data)


def test_data_passes_verbatim_both_ways_as_metadata_does():
    data = {'model_name': 'gloss', 'case-marker': 1, 'nested': {'run_id': 2}}
    page = {'entries': [{**WIRE_NOTICE, 'notification/data': data}], 'next-cursor': None,
            'unread-count': 1}
    client = PlaidClient('http://example.test', 'tok')
    client.session = recording_session([{'count': 1}, page, page, page])
    client.projects.notify('p1', kind='k', title='T', to='maintainers', data=data)
    assert _sent_body(client.session.sent[0])['data'] == data
    assert client.notifications.list_page()['entries'][0]['data'] == data
    assert client.notifications.list()[0]['data'] == data
    first = next(iter(client.notifications.iter_pages()))[0]
    assert first['data'] == data
    assert first['project_name'] == 'Tsez'


def test_mark_read_answers_the_notice_with_its_data_verbatim():
    data = {'model-name': 'gloss'}
    client = PlaidClient('http://example.test', 'tok')
    client.session = recording_session([{**WIRE_NOTICE, 'notification/data': data}])
    n = client.notifications.mark_read('n1')
    assert n['data'] == data
    assert n['read_at'] is None
