"""UD and UMR plans made and approved through each assistant's own process: its
command line, a private core, delegated tokens, and a scripted model behind
HTTP. What is checked is what core holds afterwards."""

import json
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import private_core
from live import core_url, live_client  # noqa: F401
from plaid_agent.core.ops import RECORD_PROTOCOL
from plaid_client import services as svc
from plaid_client.provenance import prov_state
from test_ud_discard_live import seed_ud
from test_ud_tools import _parsed_raw
from test_umr_corpus_live import seed_umr
from umr_fixtures import document_raw as umr_document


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
        self.server = ThreadingHTTPServer(('127.0.0.1', private_core._free_port()), Handler)
        self.url = f'http://127.0.0.1:{self.server.server_address[1]}/v1'
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


@contextmanager
def assistant(client, app, pid, tmp_path):
    """``plan(calls, approve=…)``: one turn that makes ``calls``, whose plan is
    then approved. Returns the plan and what each call was answered."""
    service, model = f'{app}:assist:scripted', Model()
    (tmp_path / '.token').write_text(client.token)
    log = open(tmp_path / 'service.log', 'w')
    proc = subprocess.Popen([sys.executable, '-m', f'plaid_agent.{app}.service', '--url', core_url(), '--model',
                             'openai/scripted', '--api-base', model.url, '--api-key', 'none', '--no-stream',
                             '--no-reply-check', '--service-id', service, pid],
                            cwd=tmp_path, stdout=log, stderr=log)
    turns = []

    def ask(op, **fields):
        return svc.request_service(client, pid, service, {
            'record': RECORD_PROTOCOL, 'op': op, 'conversation_id': f'c{len(turns)}', 'tab': 't1', **fields},
            timeout=60)

    def plan(calls, **approval):
        turns.append(calls)
        model.script[:] = [calls, 'Planned.']
        done = ask('send', text='do it', create=True)
        said = [m['content'] for m in model.asked[-1] if m.get('role') == 'tool']
        assert done.get('plan'), said
        ask('approve', plan_id=done['plan']['id'], **approval)
        return done['plan'], said
    try:
        end = time.monotonic() + 60
        while not any(x.get('service_id') == service and x.get('online')
                      for x in client.messages.discover_services(pid) or []):
            assert proc.poll() is None and time.monotonic() < end, (tmp_path / 'service.log').read_text()
            time.sleep(0.2)
        yield plan
    finally:
        proc.kill()
        proc.wait()
        log.close()
        model.server.shutdown()
        model.server.server_close()


def _entities(client, document_id, key):
    """Every span or relation of a document as stored, by id."""
    raw = client.documents.get(document_id, include_body=True)
    layers = [sl for tl in raw['text_layers'] for tk in tl['token_layers'] for sl in tk.get('span_layers') or []]
    if key == 'relations':
        layers = [rl for sl in layers for rl in sl.get('relation_layers') or []]
    return {e['id']: e for layer in layers for e in layer.get(key) or []}


def test_a_ud_plan_stores_what_its_card_shows(live_client, tmp_path):  # noqa: F811
    s = seed_ud(live_client, {'ud1': _parsed_raw()}, 'ud service live test')
    doc = {'document': 'Viaje'}
    try:
        with assistant(live_client, 'ud', s.project_id, tmp_path) as plan:
            # A respelling half taken back, a feature written with a space, a
            # value of the plan's own beside a confirmation of everything.
            made, said = plan([
                ('set_words', {**doc, 'ref': 's1.w2-3', 'forms': ['à', 'él']}),
                ('set_words', {**doc, 'ref': 's1.w2-3', 'forms': ['à', 'el']}),
                ('set_field', {**doc, 'refs': ['s1.w4'], 'field': 'upos', 'value': 'PROPN'}),
                ('replace_in_field', {'field': 'features', 'pattern': 'Plur', 'replacement': 'Sing '}),
                ('confirm', doc)], as_unverified=True)
            spans = {k: _entities(live_client, s.ids['ud1'], 'spans')[s.ids[k]]
                     for k in ('sp-f2a', 'sp-f2b', 'sp-u3', 'sp-x1', 'sp-x2', 'sp-l1', 'sp-u1')}
            assert {k: (sp['value'], prov_state(sp['metadata'])) for k, sp in spans.items()} == {
                'sp-f2a': ('à', 'machine'), 'sp-f2b': ('el', 'verified'), 'sp-u3': ('PROPN', 'machine'),
                'sp-x1': ('Number=Sing', 'machine'), 'sp-x2': ('Mood=Ind', 'verified'),
                'sp-l1': ('ir', 'verified'), 'sp-u1': ('VERB', 'verified')}, said
            relations = _entities(live_client, s.ids['ud1'], 'relations').values()
            assert len(relations) == 5 and {prov_state(r['metadata']) for r in relations} == {'verified'}
            # 14 spans and 5 heads waited, and the plan writes three of them.
            [scope] = [op for op in made['ops'] if op['kind'] == 'confirm_scope']
            assert scope['count'] == 16, scope['label']

            # What is still the machine's goes, its form too.
            plan([('discard_predictions', doc)])
            left = _entities(live_client, s.ids['ud1'], 'spans')
            assert not {s.ids[k] for k in ('sp-f2a', 'sp-u3', 'sp-x1')} & set(left)
            assert {prov_state(sp['metadata']) for sp in left.values()} == {'verified'}
    finally:
        s.delete()


def test_a_umr_plan_stores_what_its_card_shows(live_client, tmp_path):  # noqa: F811
    raw = umr_document()
    layer = raw['text_layers'][0]['token_layers'][2]['span_layers'][0]
    held = next(sp for sp in layer['spans'] if sp['id'] == 'mc-b')
    held['metadata']['umr']['attrs'] = [{'rel': ':aspect', 'value': 'performance', 'order': 1},
                                        {'rel': ':polarity', 'value': '-', 'order': 2}]
    s = seed_umr(live_client, {'umr1': raw}, 'umr service live test')
    doc = {'document': 'Story'}
    try:
        before = _entities(live_client, s.ids['umr1'], 'spans')[s.ids['mc-b']]
        with assistant(live_client, 'umr', s.project_id, tmp_path) as plan:
            _made, said = plan([
                # Removed and asked back, planned backwards and put right.
                ('delete_triple', {**doc, 'a': 's2t', 'b': 's1d'}),
                ('add_triple', {**doc, 'a': 's2t', 'rel': ':same-entity', 'b': 's1d'}),
                ('add_triple', {**doc, 'a': 's1b', 'rel': ':before', 'b': 's2r'}),
                ('add_triple', {**doc, 'a': 's2r', 'rel': ':before', 'b': 's1b'}),
                ('add_triple', {**doc, 'a': 'author', 'rel': ':full-affirmative', 'b': 's1b'}),
                ('add_triple', {**doc, 'a': 'author', 'rel': ':full-affirmative', 'b': 's2r'}),
                # One node holds the value already, the other does not.
                ('set_attribute_for_concept', {**doc, 'concept': '-01', 'rel': ':aspect', 'value': 'performance',
                                               'overwrite': True})])
            spans = _entities(live_client, s.ids['umr1'], 'spans')
            assert spans[s.ids['mc-b']] == before, said
            run = spans[s.ids['mc-r']]
            assert [(a['rel'], a['value']) for a in run['metadata']['umr']['attrs']] == [(':aspect', 'performance')]
            names = {sid: sp['metadata']['umr']['var'] for sid, sp in spans.items()
                     if (sp.get('metadata') or {}).get('umr')}
            assert sorted(names.values()).count('author') == 1
            triples = sorted((names[r['source']], r['value'], names[r['target']])
                             for r in _entities(live_client, s.ids['umr1'], 'relations').values()
                             if r['value'] != ':ARG0')
            assert triples == [('author', ':full-affirmative', 's1b'), ('author', ':full-affirmative', 's2r'),
                               ('s2r', ':before', 's1b'), ('s2t', ':same-entity', 's1d')], said
    finally:
        s.delete()
