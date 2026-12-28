"""Both clients' ``files`` bundle against a real core.

Each client's own suite answers it from a fake transport, so a status, a header
or a body the core words another way passes there. Here the Python client and
the JavaScript one (``files_client.mjs``) go through the same steps on the
session's private core.
"""

import base64
import hashlib
import http.client
import http.server
import json
import subprocess
import threading
import urllib.request
from pathlib import Path

import pytest

import live
from node_exe import node_or_skip
from plaid_client import PlaidAPIError, PlaidClient, UploadAborted, uuid7

RUNNER = Path(__file__).with_name('files_client.mjs')

NAMES = {
    'plain.txt': 'plain.txt',
    'a "quoted" na\'me.txt': 'a "quoted" na\'me.txt',
    'cafe\u0301 100% + a;b=c.txt': 'caf\u00e9 100% + a;b=c.txt',
    '\u05e9\u05dc\u05d5\u05dd \u0645\u0631\u062d\u0628\u0627.pdf': '\u05e9\u05dc\u05d5\u05dd \u0645\u0631\u062d\u0628\u0627.pdf',
    '\U0001f3a4 \u4e2d.bin': '\U0001f3a4 \u4e2d.bin',
    'folder/sub\\take 1.wav': 'take 1.wav',
    'tab\there.txt': 'tab_here.txt',
}


class Refused(Exception):
    def __init__(self, status, data, stopped=False):
        super().__init__(status, data)
        self.status, self.data, self.stopped = status, data, stopped


class Py:
    def __init__(self, url, token):
        self.url, self.token = url, token

    def __call__(self, op, url=None, **a):
        files = PlaidClient(url or self.url, self.token).files
        try:
            if op == 'create':
                return files.create(a['project'], a['data'], id=a.get('id'), name=a['name'])
            if op == 'stopped':
                stop = threading.Event()
                return files.create(a['project'], bytes(a['size']), id=a['id'], name=a['name'], signal=stop,
                                    on_progress=lambda p: p['loaded'] >= 1_000_000 and stop.set())
            if op == 'download':
                return files.download(a['id'])
            if op == 'batch':
                b = PlaidClient(self.url, self.token).batch()
                for o in a['ops']:
                    o = dict(o)
                    getattr(b.files, o.pop('op'))(**{'file_id' if k == 'id' else k: v for k, v in o.items()})
                return len(b.submit())
            if op == 'limit':
                projects = PlaidClient(self.url, self.token).projects
                assert projects.set_files_limit(a['project'], a['bytes'])['id'] == a['project']
                return projects.get(a['project'])['file_usage']
            return {'list': lambda: files.list(a['project']), 'get': lambda: files.get(a['id']),
                    'rename': lambda: files.rename(a['id'], a['name']), 'delete': lambda: files.delete(a['id'])}[op]()
        except UploadAborted as e:
            raise Refused(None, None, stopped=True) from e
        except PlaidAPIError as e:
            raise Refused(e.status, e.response_data) from e

    def close(self):
        pass


class Js:
    def __init__(self, url, token):
        self.url, self.token = url, token
        self.proc = subprocess.Popen([node_or_skip('It runs the JavaScript client.'), str(RUNNER)],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding='utf-8')

    def __call__(self, op, url=None, **a):
        if 'data' in a:
            a['base64'] = base64.b64encode(a.pop('data')).decode()
        self.proc.stdin.write(json.dumps({'url': url or self.url, 'token': self.token, 'op': op, **a}) + '\n')
        self.proc.stdin.flush()
        r = json.loads(self.proc.stdout.readline())
        if 'ok' not in r:
            if r['status'] is None and r['error'] != 'AbortError':
                raise AssertionError(r)
            raise Refused(r['status'], r['data'], stopped=r['error'] == 'AbortError')
        r = r['ok']
        if op == 'download':
            return base64.b64decode(r['base64'])
        return [self._snake(f) for f in r] if isinstance(r, list) else self._snake(r)

    @staticmethod
    def _snake(f):
        renamed = {'createdBy': 'created_by', 'createdAt': 'created_at', 'usedBytes': 'used_bytes',
                   'maxBytes': 'max_bytes', 'ownLimit': 'own_limit'}
        return {renamed.get(k, k): v for k, v in f.items()} if isinstance(f, dict) else f

    def close(self):
        self.proc.stdin.close()
        self.proc.wait(10)


@pytest.fixture(params=[Py, Js], ids=['python', 'javascript'])
def files(request):
    client = request.param(live.core_url(), live.core_client().token)
    yield client
    client.close()


@pytest.fixture
def project():
    admin = live.core_client()
    pid = admin.projects.create('Files')['id']
    yield pid
    admin.projects.delete(pid)


def test_a_file_goes_up_and_comes_back(files, project):
    data = bytes(range(256)) * 40
    made = files('create', project=project, name='all bytes.bin', data=data)
    assert set(made) == {'id', 'project', 'name', 'type', 'size', 'sha256', 'created_by', 'created_at'}
    assert (made['project'], made['size'], made['sha256']) == (project, len(data), hashlib.sha256(data).hexdigest())
    assert made['created_by'] == live.core_user()
    assert files('get', id=made['id']) == made
    assert files('list', project=project) == [made]
    assert files('download', id=made['id']) == data
    assert files('rename', id=made['id'], name='cafe\u0301.bin') == {**made, 'name': 'caf\u00e9.bin'}
    assert not files('delete', id=made['id'])
    for op in ('get', 'download', 'delete'):
        with pytest.raises(Refused) as e:
            files(op, id=made['id'])
        assert e.value.status == 404


def test_the_id_of_a_deleted_file_stays_in_use(files, project):
    made = files('create', project=project, name='a.txt', data=b'abc')
    files('delete', id=made['id'])
    with pytest.raises(Refused) as e:
        files('create', project=project, name='a.txt', data=b'abc', id=made['id'])
    assert (e.value.status, e.value.data['error'], e.value.data['deleted']) == (409, 'id-taken', True)
    assert files('list', project=project) == []


def test_a_name_comes_back_as_it_was_given(files, project):
    for given, kept in NAMES.items():
        made = files('create', project=project, name=given, data=given.encode())
        assert made['name'] == kept
        # The name a client compares with is the one the core keeps, or a
        # resend would not know its own file.
        assert files('create', project=project, name=given, data=given.encode(), id=made['id']) == made
        assert files('download', id=made['id']) == given.encode()
        assert files('rename', id=made['id'], name=kept) == made
    assert sorted(f['name'] for f in files('list', project=project)) == sorted(NAMES.values())


def test_what_is_refused(files, project):
    made = files('create', project=project, name='a.txt', data=b'abc')
    for name, data in (('a.txt', b''), ('folder/', b'x'), ('  ', b'x'), ('n' * 256, b'x')):
        with pytest.raises(Refused) as e:
            files('create', project=project, name=name, data=data)
        assert (e.value.status, set(e.value.data)) == (400, {'error'})
    for name in ('', 'a/b', 'a\\b', 'a\tb', 'n' * 256):
        with pytest.raises(Refused) as e:
            files('rename', id=made['id'], name=name)
        assert e.value.status == 400
    # Another file under an id in use: never the one that is there.
    with pytest.raises(Refused) as e:
        files('create', project=project, name='a.txt', data=b'other bytes', id=made['id'])
    assert (e.value.status, e.value.data['error'], e.value.data['id']) == (409, 'id-taken', made['id'])
    assert files('list', project=project) == [made]
    assert files('download', id=made['id']) == b'abc'


def test_an_upload_is_held_to_the_projects_limit(files, project):
    files('create', project=project, name='a.txt', data=b'abc')
    usage = files('limit', project=project, bytes=5)
    assert usage == {'used_bytes': 3, 'max_bytes': 5, 'own_limit': True}
    with pytest.raises(Refused) as e:
        files('create', project=project, name='b.txt', data=b'xyz')
    said = e.value.data.pop('error')
    assert isinstance(said, str)
    assert (e.value.status, e.value.data) == (
        413, {'project-full': True, 'project-max-bytes': 5, 'project-used-bytes': 3, 'size': 3})
    assert files('limit', project=project, bytes=0) == {'used_bytes': 3, 'max_bytes': None, 'own_limit': True}
    files('create', project=project, name='b.txt', data=b'xyz')
    # The server's setting again, which the core's own configuration says.
    usage = files('limit', project=project, bytes=None)
    assert (usage['used_bytes'], usage['max_bytes'], usage['own_limit']) == (6, 5_000_000_000, False)


def test_a_recording_is_named_with_its_document_when_its_delete_is_refused(files, project):
    admin = live.core_client()
    doc = admin.documents.create(project, 'Story')['id']
    # Padding that the bytes do not name, so the name's ending decides.
    admin.documents.upload_media(doc, ('take 1.mp3', bytes(400), 'audio/mpeg'))
    [f] = files('list', project=project)
    assert (f['name'], f['type'], f['document']) == ('take 1.mp3', 'audio/mpeg', {'id': doc, 'name': 'Story'})
    with pytest.raises(Refused) as e:
        files('delete', id=f['id'])
    assert e.value.status == 409
    assert (e.value.data['in-use'], e.value.data['document']) == (True, {'id': doc, 'name': 'Story'})
    assert files('download', id=f['id']) == bytes(400)
    assert files('rename', id=f['id'], name='take 2.mp3')['document'] == f['document']


def test_a_batch_renames_and_deletes_or_does_neither(files, project):
    a, b = (files('create', project=project, name=n, data=b'x')['id'] for n in ('a', 'b'))
    with pytest.raises(Refused):
        files('batch', ops=[{'op': 'rename', 'id': a, 'name': 'c'}, {'op': 'delete', 'id': b},
                            {'op': 'delete', 'id': b}])
    assert [f['name'] for f in files('list', project=project)] == ['a', 'b']
    assert files('download', id=b) == b'x'
    assert files('batch', ops=[{'op': 'rename', 'id': a, 'name': 'c'}, {'op': 'delete', 'id': b}]) == 2
    assert [f['name'] for f in files('list', project=project)] == ['c']


def test_a_stopped_upload_stores_nothing(files, project):
    new_id = uuid7()
    with pytest.raises(Refused) as e:
        files('stopped', project=project, name='big.bin', size=60_000_000, id=new_id)
    assert e.value.stopped
    assert files('list', project=project) == []
    # And its id is free for another try.
    assert files('create', project=project, name='big.bin', data=b'x', id=new_id)['id'] == new_id


class _Loses(http.server.BaseHTTPRequestHandler):
    """Passes each request on to the core, and hangs up in place of the answer
    to an upload."""

    def _pass_on(self):
        body = self.rfile.read(int(self.headers.get('content-length') or 0))
        core = http.client.HTTPConnection(self.server.core, timeout=60)
        core.request(self.command, self.path, body or None,
                     {k: v for k, v in self.headers.items() if k.lower() in ('authorization', 'content-type')})
        answer = core.getresponse()
        data = answer.read()
        core.close()
        self.server.seen.append((self.command, answer.status))
        self.close_connection = True
        if self.command == 'POST':
            return
        self.send_response(answer.status)
        self.send_header('Content-Type', answer.getheader('Content-Type') or 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST = _pass_on

    def log_message(self, *_):
        pass


def test_an_upload_whose_answer_is_lost_is_found_and_is_one_file(files, project):
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), _Loses)
    server.core, server.seen = live.core_url().split('//')[1], []
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        made = files('create', url=f'http://127.0.0.1:{server.server_port}', project=project,
                     name='a "b" \u05e9.txt', data=b'abc')
        assert server.seen == [('POST', 201), ('GET', 200)]
        # A refusal whose answer is lost stays a lost answer.
        with pytest.raises(Refused) as e:
            files('create', url=f'http://127.0.0.1:{server.server_port}', project=project, name='a', data=b'')
        assert e.value.status == 0
        assert server.seen[2:] == [('POST', 400), ('GET', 404)]
    finally:
        server.shutdown()
        server.server_close()
    assert files('list', project=project) == [made]


def test_a_download_is_an_attachment_and_takes_a_range(project):
    files = Py(live.core_url(), live.core_client().token)
    f = files('create', project=project, name='caf\u00e9 "x".html', data=b'<html><script>1</script>')

    def read(**headers):
        r = urllib.request.Request(f'{files.url}/api/v1/files/{f["id"]}/content',
                                   headers={'Authorization': f'Bearer {files.token}', **headers})
        with urllib.request.urlopen(r) as answer:
            return answer.status, answer.headers, answer.read()

    status, headers, body = read()
    assert (status, body) == (200, b'<html><script>1</script>')
    assert headers['Content-Disposition'] == (
        "attachment; filename=\"caf_ _x_.html\"; filename*=UTF-8''caf%C3%A9%20%22x%22.html")
    assert headers['Content-Type'].startswith('text/html')
    assert (headers['X-Content-Type-Options'], headers['Content-Security-Policy']) == ('nosniff', 'sandbox')
    assert headers['ETag'] == f'"{f["sha256"]}"'
    status, headers, body = read(Range='bytes=6-13')
    assert (status, headers['Content-Range'], body) == (206, 'bytes 6-13/24', b'<script>')
