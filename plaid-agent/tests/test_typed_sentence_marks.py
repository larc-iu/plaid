"""A retype that types a line break cuts its sentence in pieces. A piece that
holds only the text typed is a sentence the writer made, which carries no
mark, wherever the typed text sits: at the end, in the middle or at the
start. A piece that holds any of the old text keeps the sentence's mark,
the server's copy of it on a new piece included (PROVAUDIT B1, REV-PROVFIX
M2)."""

import copy

import pytest
from fixtures import FakeClient, document_raw, fake_ws
from test_shape import _TextServer

from plaid_agent.igt.plan import execute_plan
from plaid_agent.igt.toolkit import call_tool

MACHINE = {'prov': 'inferred', 'provSource': 'service:tokenizer'}


def _retyped(text):
    raw = document_raw()
    sents = raw['text_layers'][0]['token_layers'][0]
    for t in sents['tokens']:
        t['metadata'] = dict(MACHINE)
    c = FakeClient(documents={'d1': raw})
    _TextServer(c)
    w = fake_ws(c)
    out = call_tool(w, 'retype_sentence', {'document': 'd1', 'ref': 's1', 'text': text})
    assert out.startswith('Planned'), out
    execute_plan(c, copy.deepcopy(w.plan_payload()['ops']), source='service:igt:assist:x', label='l',
                 project=w.project, stamp_mode='verified')
    body = c._documents['d1']['text_layers'][0]['text']['body']
    splits = {p['kwargs']['id']: p['args'] for p in c.payloads('tokens.split')}
    # The pieces as the server leaves them: the cut sentence keeps the left
    # one, each split's new id the right one, each with a copy of the mark.
    marks = {'s-1': dict(MACHINE), **{i: dict(MACHINE) for i in splits}}
    for i, ops in c.patches('tokens'):
        if i in marks and any(o['path'][0] == 'prov' for o in ops):
            marks[i] = {}
    # The fake applies no split, so the cut sentence still spans every piece.
    s1 = next(t for t in c._documents['d1']['text_layers'][0]['token_layers'][0]['tokens'] if t['id'] == 's-1')
    pieces = sorted([(s1['begin'], 's-1')] + [(a[1], i) for i, a in splits.items()])
    ends = [p for p, _ in pieces[1:]] + [s1['end']]
    out = [(body[at:end].strip(), bool(marks[i])) for (at, i), end in zip(pieces, ends)]
    return out


@pytest.mark.parametrize('text, pieces', [
    # Typed at the end: the new piece is the writer's.
    ('Ali-di gam akuna.\nGam.', [('Ali-di gam akuna.', True), ('Gam.', False)]),
    # Typed in the middle: only the typed piece is unmarked.
    ('Ali-di gam\nGam.\nakuna.', [('Ali-di gam', True), ('Gam.', False), ('akuna.', True)]),
    # Typed at the start: the piece that keeps the old id is the typed one.
    ('Gam.\nAli-di gam akuna.', [('Gam.', False), ('Ali-di gam akuna.', True)]),
    # A line break alone: both pieces hold old text, and both keep the mark.
    ('Ali-di gam\nakuna.', [('Ali-di gam', True), ('akuna.', True)]),
])
def test_only_a_piece_of_typed_text_is_unmarked(text, pieces):
    assert _retyped(text) == pieces
