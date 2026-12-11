"""documents.media_envelope reads the waveform envelope core keeps beside a
PCM WAV recording (mediaEnvelope in the JS client). The answer is the bytes,
``version`` and ``lanes`` travel as ``v`` and ``lanes``, and a 404 (no
envelope) is None rather than an error. Any other failure is raised as any
read's is."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))

import pytest

from plaid_client.client import PlaidClient
from plaid_client.http import PlaidAPIError
from plaid_client.testing import Response, recording_session

BYTES = b'PLWE\x01\x00\x02\x00'


def _client(*answers):
    client = PlaidClient('http://x', 'tok')
    session = recording_session(list(answers))
    client.session.request = session.request
    return client, session.sent


def _envelope():
    return Response(200, headers={'content-type': 'application/octet-stream',
                                  'Content-Length': str(len(BYTES))}, chunks=[BYTES])


def test_media_envelope_answers_the_bytes_with_v_and_lanes():
    client, sent = _client(_envelope())
    assert client.documents.media_envelope('d1', version='17-200', lanes=True) == BYTES
    assert sent[0]['method'] == 'GET'
    assert sent[0]['url'].startswith('http://x/api/v1/documents/d1/media/envelope')
    assert 'v=17-200' in sent[0]['url'] and 'lanes=true' in sent[0]['url']


def test_media_envelope_sends_neither_when_neither_is_given():
    client, sent = _client(_envelope())
    client.documents.media_envelope('d1')
    assert sent[0]['url'] == 'http://x/api/v1/documents/d1/media/envelope'


def test_no_envelope_is_none():
    client, _ = _client(Response(404, {'error': 'No waveform envelope for this recording'}))
    assert client.documents.media_envelope('d1') is None


def test_a_refusal_is_raised():
    client, _ = _client(Response(403, {'error': 'Forbidden'}))
    with pytest.raises(PlaidAPIError) as e:
        client.documents.media_envelope('d1')
    assert e.value.status == 403


def test_timeout_replaces_the_clients_for_this_read():
    client, _ = _client(_envelope())
    seen = []
    real = client.documents._request

    def spy(method, path, **kwargs):
        seen.append(kwargs.get('timeout'))
        return real(method, path, **kwargs)

    client.documents._request = spy
    client.documents.media_envelope('d1', timeout=0)
    assert seen == [0]
