"""A media upload can report its progress, as in the JS client.

``requests`` cannot say how many bytes of a ``files=`` upload have gone up,
so the multipart body is encoded up front (by requests' own encoder, so it is
the same body), and with ``on_progress`` streamed from memory through a
file-like object that reports every read. Everything after the wire is the
same as for the plain path.
"""

import io

import pytest
import requests

from plaid_client.client import PlaidClient


class FakeResponse:
    ok = True
    status_code = 200
    headers = {'content-type': 'application/json'}
    text = '{"ok": true}'

    def json(self):
        return {'ok': True}


class FakeSession:
    """Reads the body the way http.client does: in blocks."""

    def __init__(self, block=7):
        self.block = block
        self.calls = []

    def request(self, **kwargs):
        body = kwargs.get('data')
        sent = b''
        if hasattr(body, 'read'):
            while True:
                chunk = body.read(self.block)
                if not chunk:
                    break
                sent += chunk
        self.calls.append({'kwargs': kwargs, 'sent': sent})
        return FakeResponse()


def make_client():
    client = PlaidClient('http://plaid.test', 'tok')
    client.session = FakeSession()
    return client


def test_upload_with_on_progress_streams_the_same_multipart_body_and_reports_bytes():
    client = make_client()
    seen = []
    result = client.documents.upload_media(
        'doc-1', ('talk.wav', io.BytesIO(b'RIFF' * 10), 'audio/wav'),
        on_progress=seen.append)

    assert result == {'ok': True}
    call = client.session.calls[0]
    kwargs = call['kwargs']
    assert kwargs['method'] == 'PUT'
    assert kwargs['url'].endswith('/api/v1/documents/doc-1/media')
    assert kwargs['headers']['Authorization'] == 'Bearer tok'
    assert kwargs['headers']['Content-Type'].startswith('multipart/form-data; boundary=')
    assert 'files' not in kwargs

    # The body is a real multipart body carrying the file, with a length so
    # requests sends Content-Length rather than chunking.
    assert b'filename="talk.wav"' in call['sent']
    assert b'RIFF' * 10 in call['sent']
    assert len(kwargs['data']) == len(call['sent'])

    # Progress: monotonic, ending exactly at the body's size.
    assert seen, 'the callback ran'
    loaded = [p['loaded'] for p in seen]
    assert loaded == sorted(loaded)
    assert loaded[-1] == len(call['sent'])
    assert all(p['total'] == len(call['sent']) for p in seen)
    assert len(seen) > 1, 'reported per block, not once at the end'


def test_an_upload_without_on_progress_sends_the_encoded_body():
    client = make_client()
    client.documents.upload_media('doc-1', ('talk.wav', io.BytesIO(b'x'), 'audio/wav'))
    kwargs = client.session.calls[0]['kwargs']
    assert isinstance(kwargs['data'], bytes) and b'filename="talk.wav"' in kwargs['data']
    assert 'files' not in kwargs
    assert kwargs['headers']['Content-Type'].startswith('multipart/form-data; boundary=')


@pytest.mark.parametrize('upload', [
    lambda c, f: c.documents.upload_media('doc-1', f),
    lambda c, f: c.documents.upload_media('doc-1', ('talk.wav', f, 'audio/wav')),
    lambda c, f: c.users.set_avatar('a@b.c', f),
], ids=['media', 'media tuple', 'avatar'])
def test_an_open_file_retried_after_a_busy_answer_is_sent_whole_again(monkeypatch, tmp_path, upload):
    # clients-parity-r1#1: the first send reads the file to its end.
    import plaid_client.http as http
    monkeypatch.setattr(http.time, 'sleep', lambda s: None)
    path = tmp_path / 'talk.wav'
    path.write_bytes(b'RIFF' * 100)
    bodies = []

    class Adapter(requests.adapters.BaseAdapter):
        def send(self, request, **kwargs):
            body = request.body
            bodies.append(body if isinstance(body, bytes) else body.read())
            resp = requests.Response()
            resp.status_code = 503 if len(bodies) == 1 else 201
            resp.headers['content-type'] = 'application/json'
            resp._content = b'{"error": "Database busy"}' if len(bodies) == 1 else b'{}'
            resp.request, resp.url = request, request.url
            return resp

        def close(self):
            pass

    client = make_client()
    client.session = requests.Session()
    client.session.mount('http://', Adapter())
    with open(path, 'rb') as f:
        upload(client, f)
    assert len(bodies) == 2
    assert b'RIFF' * 100 in bodies[0]
    assert bodies[0] == bodies[1]


def test_a_retried_upload_starts_the_body_over(monkeypatch):
    # A 503 busy refusal is retried; the second attempt must send the whole
    # body again, not the empty tail of a body already read once.
    import plaid_client.http as http
    monkeypatch.setattr(http.time, 'sleep', lambda s: None)
    client = make_client()
    attempts = []

    class BusyOnce(FakeSession):
        def request(self, **kwargs):
            resp = super().request(**kwargs)
            attempts.append(self.calls[-1]['sent'])
            if len(attempts) == 1:
                busy = FakeResponse()
                busy.ok = False
                busy.status_code = 503
                busy.text = '{"error": "Database busy"}'
                busy.json = lambda: {'error': 'Database busy'}
                busy.reason = 'Service Unavailable'
                return busy
            return resp

    client.session = BusyOnce()
    client.documents.upload_media(
        'doc-1', ('talk.wav', io.BytesIO(b'abc'), 'audio/wav'), on_progress=lambda p: None)
    assert len(attempts) == 2
    assert attempts[0] == attempts[1]
    assert b'abc' in attempts[1]


# A ``signal`` (a threading.Event) stops an upload, as the JS client's
# AbortSignal does: once set, the body stops between two blocks, the call
# raises UploadAborted, and nothing is sent again.

def test_a_set_signal_stops_the_upload_between_blocks_and_raises_upload_aborted():
    import threading

    import pytest

    from plaid_client import UploadAborted

    client = make_client()
    signal = threading.Event()
    seen = []

    def progress(p):
        seen.append(p)
        if len(seen) == 2:
            signal.set()

    with pytest.raises(UploadAborted):
        client.documents.upload_media(
            'doc-1', ('talk.wav', io.BytesIO(b'RIFF' * 40), 'audio/wav'),
            on_progress=progress, signal=signal)
    assert len(seen) == 2, 'no block was read once the signal was set'
    assert client.session.calls == [], 'the request never finished'


def test_an_upload_whose_signal_is_set_sends_nothing():
    import threading

    import pytest

    from plaid_client import UploadAborted

    client = make_client()
    signal = threading.Event()
    signal.set()
    with pytest.raises(UploadAborted):
        client.documents.upload_media('doc-1', ('talk.wav', io.BytesIO(b'x'), 'audio/wav'),
                                      signal=signal)
    assert client.session.calls == []


def test_a_set_signal_is_not_retried_as_a_busy_server_is(monkeypatch):
    import threading

    import pytest

    import plaid_client.http as http
    from plaid_client import UploadAborted

    monkeypatch.setattr(http.time, 'sleep', lambda s: None)
    client = make_client()
    signal = threading.Event()

    class BusySetsSignal(FakeSession):
        def request(self, **kwargs):
            super().request(**kwargs)
            signal.set()
            busy = FakeResponse()
            busy.ok = False
            busy.status_code = 503
            busy.text = '{"error": "Database busy"}'
            busy.json = lambda: {'error': 'Database busy'}
            busy.reason = 'Service Unavailable'
            return busy

    client.session = BusySetsSignal()
    with pytest.raises(UploadAborted):
        client.documents.upload_media('doc-1', ('talk.wav', io.BytesIO(b'x'), 'audio/wav'),
                                      signal=signal)
    assert len(client.session.calls) == 1
