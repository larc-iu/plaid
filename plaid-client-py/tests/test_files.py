"""The files resource: the files a project holds. What the plain methods send
is in plaid-client-js/test/fixtures/requests.json. Here: the upload's form, its
progress and its stop, what an upload with a lost answer or a taken id answers,
the bytes of a download, and the refusal of a recording's delete. The twin of
plaid-client-js's test/files.test.js."""

import os
import re
import sys
import threading

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))

from plaid_client import UploadAborted, uuid7
from plaid_client.client import PlaidClient
from plaid_client.http import PlaidAPIError
from plaid_client.testing import Response


def _row(id, **more):
    return {'id': id, 'project': 'p1', 'name': 'guide.pdf', 'type': 'application/pdf', 'size': 3,
            'sha256': 'ab', 'created-by': 'u@x.org', 'created-at': '2027-01-01T00:00:00Z', **more}


class _Session:
    """Answers each request with the next of ``answers`` (an exception is
    raised), reading an upload's body in blocks, as http.client does."""

    def __init__(self, answers):
        self.answers = list(answers)
        self.sent = []

    def request(self, **kw):
        body = kw.get('data')
        if hasattr(body, 'read'):
            body = b''.join(iter(lambda: kw['data'].read(16), b''))
        self.sent.append({**kw, 'body': body})
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


def _client(*answers):
    client = PlaidClient('http://x', 'tok')
    client.session = _Session(answers)
    return client, client.session.sent


def _sent_name(request):
    return re.search(rb'name="file"; filename="([^"]*)"', request['body']).group(1).decode()


def _lost():
    return ConnectionResetError('reset by peer')


def _taken(id, deleted=False):
    return Response(409, {'error': 'id-taken', 'id': id, 'deleted': deleted})


def test_an_upload_sends_the_id_and_the_file_as_one_form_and_answers_the_file(tmp_path):
    path = tmp_path / 'guide.pdf'
    path.write_bytes(b'abc')
    new_id = uuid7()
    client, sent = _client(Response(201, _row(new_id)))
    made = client.files.create('p1', path, 'adding the guide', id=new_id)
    assert made['id'] == new_id and made['created_by'] == 'u@x.org'
    [request] = sent
    assert request['method'] == 'POST'
    assert request['url'] == 'http://x/api/v1/projects/p1/files?audit-message=adding%20the%20guide'
    assert request['headers']['Content-Type'].startswith('multipart/form-data; boundary=')
    assert 'Idempotency-Key' not in request['headers']
    assert b'name="id"\r\n\r\n' + new_id.encode() + b'\r\n' in request['body']
    assert b'name="file"; filename="guide.pdf"\r\n\r\nabc\r\n' in request['body']


def test_an_upload_with_no_id_given_mints_one():
    client, sent = _client(Response(201, _row('f1')))
    client.files.create('p1', b'abc', name='guide.pdf')
    assert re.search(rb'name="id"\r\n\r\n[0-9a-f]{8}-[0-9a-f]{4}-7', sent[0]['body'])


def test_name_stands_in_for_the_paths_own_and_bytes_need_it(tmp_path):
    path = tmp_path / 'guide.pdf'
    path.write_bytes(b'abc')
    client, sent = _client(Response(201, _row('f1')), Response(201, _row('f1')))
    client.files.create('p1', str(path), name='other.pdf')
    client.files.create('p1', b'abc', name='notes.txt')
    with pytest.raises(TypeError):
        client.files.create('p1', b'abc')
    assert [_sent_name(r) for r in sent] == ['other.pdf', 'notes.txt']


def test_a_name_goes_as_the_server_keeps_it_composed_no_folder_no_control_character():
    names = ['cafe' + chr(0x301) + '.txt', 'a/b/c.txt', 'a' + chr(92) + 'd.txt', 'e' + chr(9) + 'f.txt']
    client, sent = _client(*[Response(201, _row('f1')) for _ in names])
    for name in names:
        client.files.create('p1', b'abc', name=name)
    assert [_sent_name(r) for r in sent] == ['caf' + chr(0xe9) + '.txt', 'c.txt', 'd.txt', 'e_f.txt']


@pytest.mark.parametrize('answer', [_lost(), Response(504, {'error': 'Gateway'})], ids=['dropped', '504'])
def test_an_upload_whose_answer_was_lost_answers_the_file_that_landed_sent_once(answer):
    new_id = uuid7()
    client, sent = _client(answer, Response(200, _row(new_id)))
    assert client.files.create('p1', b'abc', id=new_id, name='guide.pdf')['id'] == new_id
    assert [f"{r['method']} {r['url']}" for r in sent] == [
        'POST http://x/api/v1/projects/p1/files', f'GET http://x/api/v1/files/{new_id}']


def test_an_upload_whose_answer_was_lost_and_that_did_not_land_keeps_its_own_error():
    client, sent = _client(_lost(), Response(404, {'error': 'Not found'}))
    with pytest.raises(PlaidAPIError) as caught:
        client.files.create('p1', b'abc', name='guide.pdf')
    assert caught.value.status == 0
    assert len(sent) == 2


def test_an_upload_sent_again_under_an_id_that_landed_answers_that_file():
    new_id = uuid7()
    client, _ = _client(_taken(new_id), Response(200, _row(new_id)))
    assert client.files.create('p1', b'abc', id=new_id, name='guide.pdf')['id'] == new_id


def test_a_double_quote_in_a_name_is_the_same_name_however_the_form_carried_it():
    new_id = uuid7()
    client, _ = _client(_taken(new_id), Response(200, _row(new_id, name='a %22b%22.pdf')))
    assert client.files.create('p1', b'abc', id=new_id, name='a "b".pdf')['id'] == new_id


@pytest.mark.parametrize('other', [{'size': 4}, {'name': 'other.pdf'}], ids=['size', 'name'])
def test_a_taken_id_that_is_another_files_is_refused(other):
    new_id = uuid7()
    client, _ = _client(_taken(new_id), Response(200, _row(new_id, **other)))
    with pytest.raises(PlaidAPIError) as caught:
        client.files.create('p1', b'abc', id=new_id, name='guide.pdf')
    assert caught.value.status == 409


def test_a_taken_id_of_a_deleted_file_is_refused():
    new_id = uuid7()
    client, sent = _client(_taken(new_id, deleted=True))
    with pytest.raises(PlaidAPIError) as caught:
        client.files.create('p1', b'abc', id=new_id, name='guide.pdf')
    assert caught.value.status == 409 and len(sent) == 1


def test_a_refused_upload_is_not_looked_up():
    client, sent = _client(Response(413, {'error': 'File too large', 'max-bytes': 2}))
    with pytest.raises(PlaidAPIError) as caught:
        client.files.create('p1', b'abc', name='guide.pdf')
    assert caught.value.status == 413 and caught.value.response_data['max-bytes'] == 2
    assert len(sent) == 1


def test_an_upload_the_project_has_no_room_for_says_how_much_is_used():
    full = {'error': 'Over', 'project-full': True, 'project-max-bytes': 10, 'project-used-bytes': 9, 'size': 3}
    client, sent = _client(Response(413, full))
    with pytest.raises(PlaidAPIError) as caught:
        client.files.create('p1', b'abc', name='guide.pdf')
    assert caught.value.status == 413 and caught.value.response_data == full
    assert len(sent) == 1


def test_a_set_signal_stops_the_upload_and_nothing_more_is_sent():
    client, sent = _client()
    signal = threading.Event()
    with pytest.raises(UploadAborted):
        client.files.create('p1', b'abc' * 100, name='guide.pdf', signal=signal,
                            on_progress=lambda p: signal.set())
    assert sent == []


def test_a_signal_set_while_a_lost_upload_is_looked_up_raises_upload_aborted():
    signal = threading.Event()
    client, _ = _client()

    class _Drops(_Session):
        def request(self, **kw):
            if kw['method'] == 'GET':
                signal.set()
            raise _lost()

    client.session = _Drops([])
    with pytest.raises(UploadAborted):
        client.files.create('p1', b'abc', name='guide.pdf', signal=signal)


def test_an_upload_with_on_progress_reports_the_bytes():
    client, sent = _client(Response(201, _row('f1')))
    heard = []
    client.files.create('p1', b'abc', name='guide.pdf', on_progress=heard.append)
    whole = len(sent[0]['body'])
    assert len(heard) > 1 and heard[-1] == {'loaded': whole, 'total': whole}


def test_list_follows_the_pages():
    client, sent = _client(
        Response(200, {'entries': [_row('f1')], 'next-cursor': 'k'}),
        Response(200, {'entries': [_row('f2', document={'id': 'd1', 'name': 'Story'}, duration=1.5)],
                       'next-cursor': None}))
    files = client.files.list('p1')
    assert [f['id'] for f in files] == ['f1', 'f2']
    assert 'document' not in files[0]
    assert files[1]['document'] == {'id': 'd1', 'name': 'Story'} and files[1]['duration'] == 1.5
    assert 'cursor=k' in sent[1]['url']


def test_download_answers_the_bytes_or_writes_them_to_a_path(tmp_path):
    def body():
        return Response(200, headers={'content-type': 'application/pdf', 'Content-Length': '6'},
                        chunks=[b'abc', b'def'])

    client, sent = _client(body(), body())
    assert client.files.download('f1') == b'abcdef'
    assert sent[0]['url'] == 'http://x/api/v1/files/f1/content'
    heard = []
    target = str(tmp_path / 'guide.pdf')
    assert client.files.download('f1', to_path=target, on_progress=heard.append, timeout=5) == target
    with open(target, 'rb') as f:
        assert f.read() == b'abcdef'
    assert heard[-1] == {'loaded': 6, 'total': 6} and sent[1]['timeout'] == 5


def test_the_delete_of_a_recording_is_refused_with_the_document_that_uses_it():
    client, _ = _client(Response(409, {'in-use': True, 'document': {'id': 'd1', 'name': 'Story'}}))
    with pytest.raises(PlaidAPIError) as caught:
        client.files.delete('f1')
    assert caught.value.status == 409
    assert caught.value.response_data == {'in-use': True, 'document': {'id': 'd1', 'name': 'Story'}}


def test_every_write_threads_the_audit_message():
    client, sent = _client(*[Response(200, _row('f1')) for _ in range(3)])
    client.files.create('p1', b'abc', name='guide.pdf', audit_message='why')
    client.files.rename('f1', 'new.pdf', audit_message='why')
    client.files.delete('f1', audit_message='why')
    assert all(r['url'].endswith('?audit-message=why') for r in sent)


def test_rename_and_delete_queue_on_a_batch_an_upload_is_refused_a_read_goes_out():
    client, sent = _client(Response(200, _row('f1')))
    batch = client.batch()
    batch.files.rename('f1', 'new.pdf')
    batch.files.delete('f2')
    with pytest.raises(PlaidAPIError, match='cannot be used in a batch'):
        batch.files.create('p1', b'abc', name='guide.pdf')
    batch.files.get('f1')
    assert [(o['method'], o['path']) for o in batch.operations] == [
        ('PATCH', '/api/v1/files/f1'), ('DELETE', '/api/v1/files/f2')]
    batch.abort()
    assert [r['method'] for r in sent] == ['GET']
