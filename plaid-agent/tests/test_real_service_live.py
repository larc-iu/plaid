"""Plans made and approved through the assistant's own process: its command
line, a private core, delegated tokens, and a scripted model behind HTTP. What
is checked is what core holds afterwards."""

import json
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from fixtures import document_raw
from igt_rules_live import base_project, seeded
from live import core_url, live_client  # noqa: F401
from plaid_agent.core.ops import RECORD_PROTOCOL
from plaid_client import services as svc

SERVICE = 'igt:assist:scripted'


class Model:
    """An OpenAI-shaped server that answers with the next line of a script: a
    list of tool calls, or the reply's text."""

    def __init__(self):
        self.script, self.asked = [], []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['content-length'])))
                if body['messages'][-1].get('content') == 'ping':
                    said = 'pong'
                else:
                    outer.asked.append(body['messages'])
                    said = outer.script.pop(0)
                msg = {'role': 'assistant', 'content': said if isinstance(said, str) else None}
                if not isinstance(said, str):
                    msg['tool_calls'] = [{'id': f'c{len(outer.asked)}-{i}', 'type': 'function', 'function': {
                        'name': n, 'arguments': json.dumps(a)}} for i, (n, a) in enumerate(said)]
                out = json.dumps({'id': 'x', 'object': 'chat.completion', 'created': 1, 'model': 'scripted',
                                  'choices': [{'index': 0, 'message': msg, 'finish_reason': 'stop'}],
                                  'usage': {'prompt_tokens': 1, 'completion_tokens': 1, 'total_tokens': 2}}).encode()
                self.send_response(200)
                self.send_header('content-type', 'application/json')
                self.send_header('content-length', str(len(out)))
                self.end_headers()
                self.wfile.write(out)

            def log_message(self, *a):
                pass
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.url = f'http://127.0.0.1:{self.server.server_address[1]}/v1'
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


@pytest.fixture
def assistant(live_client, tmp_path):  # noqa: F811
    s, _ = seeded(live_client, base_project(), [document_raw()], name='real service')
    pid = s.project_id
    model = Model()
    (tmp_path / '.token').write_text(live_client.token)
    log = open(tmp_path / 'service.log', 'w')
    proc = subprocess.Popen([sys.executable, '-m', 'plaid_agent.igt.service', '--url', core_url(), '--model',
                             'openai/scripted', '--api-base', model.url, '--api-key', 'none', '--no-stream',
                             '--no-reply-check', '--service-id', SERVICE, pid],
                            cwd=tmp_path, stdout=log, stderr=log)
    try:
        end = time.monotonic() + 60
        while not any(x.get('service_id') == SERVICE and x.get('online')
                      for x in live_client.messages.discover_services(pid) or []):
            assert proc.poll() is None and time.monotonic() < end, (tmp_path / 'service.log').read_text()
            time.sleep(0.2)

        def ask(op, *script, **fields):
            model.script[:] = script
            return svc.request_service(live_client, pid, SERVICE, {
                'record': RECORD_PROTOCOL, 'op': op, 'conversation_id': 'c1', 'tab': 't1', **fields}, timeout=60)
        yield s, ask, model
    finally:
        proc.kill()
        proc.wait()
        log.close()
        model.server.shutdown()
        live_client.projects.delete(pid)


def test_what_is_approved_is_what_core_holds(live_client, assistant):  # noqa: F811
    s, ask, model = assistant
    pid = s.project_id
    live_client.guidelines.create(pid, 'Style', body='Gloss names as PN. Use NFC. Mark.')

    # Two passages of one guideline, in one turn.
    done = ask('send', [('guidelines', {'action': 'revise', 'title': 'Style', 'find': 'as PN', 'replace': 'as NAME'}),
                        ('guidelines', {'action': 'revise', 'title': 'Style', 'find': 'Use NFC.',
                                        'replace': 'Use NFD.'})], 'Both changed.', text='change it', create=True)
    assert len(done['plan']['ops']) == 1
    ask('approve', plan_id=done['plan']['id'])
    [g] = live_client.guidelines.list(pid, include_bodies=True)
    assert g['body'] == 'Gloss names as NAME. Use NFD. Mark.'

    # A document read under one ignored-tokens rule, then a word numbered
    # under the next in another conversation: "word 1" is the word the editor numbers 1 now.
    ask('send', [('read_document', {'document': 'Text 1'})], 'Read.', text='read it')
    word_layer = next(t['id'] for x in live_client.projects.get(pid)['text_layers'] for t in x['token_layers']
                      if (t.get('config') or {}).get('plaid', {}).get('role') == 'word')
    live_client.token_layers.set_config(word_layer, 'plaid', 'ignoredTokens',
                                        {'type': 'blacklist', 'blacklist': ['Ali-di']})
    done = ask('send', [('set_field', {'document': 'Text 1', 'refs': ['s1.w1'], 'field': 'Gloss', 'value': 'FISH'})],
               'Planned.', text='gloss word 1', conversation_id='c2', create=True)
    assert done['plan'], model.asked[-1][-1]
    assert 'gam' in done['plan']['changes'][0]['label']
    ask('approve', plan_id=done['plan']['id'], conversation_id='c2')
    stored = live_client.documents.get(s.ids['d1'], include_body=True)
    spans = [sp for x in stored['text_layers'] for t in x['token_layers'] for sl in t.get('span_layers') or []
             for sp in sl.get('spans') or [] if sp['value'] == 'FISH']
    assert [sp['tokens'] for sp in spans] == [[s.ids['w-2']]]
