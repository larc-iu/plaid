"""``imports.ingest``: one keyed POST of the import, its layer and document
keys re-cased like any body and its config and metadata left as written, and
never queued on a batch. The server's side is plaid-core's imports-test. The
twin of plaid-client-js's test/imports.test.js."""

import json

import pytest

from plaid_client.client import PlaidClient
from plaid_client.http import PlaidAPIError
from plaid_client.testing import recording_session

BODY = {
    'project': {
        'id': 'p',
        'name': 'P',
        'config': {'igt': {'documentMetadata': [{'name': 'Speaker'}]}},
        'text_layers': [{'id': 't', 'name': 'Main Text',
                         'token_layers': [{'id': 'k', 'overlap_mode': 'partitioning'}]}],
    },
    'documents': [{
        'id': 'd', 'name': 'D', 'free_name': True, 'metadata': {'some_key': 1},
        'text_layers': [{'id': 't', 'text': {'id': 'x', 'body': 'ab'},
                         'token_layers': [{'id': 'k', 'tokens': []}]}],
    }],
}


def test_an_import_goes_as_one_keyed_request_its_envelope_recased_and_its_config_and_metadata_not():
    client = PlaidClient('http://x', 'tok')
    client.session = recording_session([{'project-id': 'p', 'documents': [{'id': 'd', 'name': 'D'}]}])
    answer = client.imports.ingest(BODY)
    assert answer == {'project_id': 'p', 'documents': [{'id': 'd', 'name': 'D'}]}
    [sent] = client.session.sent
    assert sent['method'] == 'POST'
    assert sent['url'].startswith('http://x/api/v1/imports')
    assert sent['headers'].get('Idempotency-Key')
    body = json.loads(sent['data'])
    assert body['project']['config'] == {'igt': {'documentMetadata': [{'name': 'Speaker'}]}}
    assert body['project']['text-layers'][0]['token-layers'][0]['overlap-mode'] == 'partitioning'
    assert body['documents'][0]['free-name'] is True
    assert body['documents'][0]['metadata'] == {'some_key': 1}


def test_an_import_is_never_queued_on_a_batch():
    client = PlaidClient('http://x', 'tok')
    batch = client.batch()
    with pytest.raises(PlaidAPIError, match='cannot be used in a batch'):
        batch.imports.ingest(BODY)
    batch.abort()


def test_a_cells_value_and_expected_go_as_written_their_keys_never_recased():
    client = PlaidClient('http://x', 'tok')
    client.session = recording_session([{'project-id': 'p', 'documents': []}])
    cell = {'namespace': 'igt', 'key': 'languages',
            'value': {'object': {'tag': 'x', 'iso639P3': 'abc', 'glotto_code': 'a'}},
            'expected': {'object': {'name': 'Kept', 'iso639P3': ''}}}
    client.imports.ingest({'project': {'id': 'p', 'set_config': [cell],
                                       'text_layers': [{'id': 't', 'token_layers': [
                                           {'id': 'k', 'set_config': [cell]}]}]}})
    body = json.loads(client.session.sent[0]['data'])
    assert body['project']['set-config'] == [cell]
    assert body['project']['text-layers'][0]['token-layers'][0]['set-config'] == [cell]
