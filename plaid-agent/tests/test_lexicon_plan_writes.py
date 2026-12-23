"""What an approved plan of lexicon changes writes: the plan is sent over the
wire and back as the page does it, then run against a client that records its
calls."""

import pytest

from fixtures import VOCAB, FakeClient, document_raw, fake_ws, project_raw
from plaid_client.transforms import transform_request, transform_response

from plaid_agent.igt import plan as igt_plan
from plaid_agent.igt.toolkit import call_tool

FIELDS = {
    'gloss': {'inline': True, 'role': 'gloss'},
    'variantOf': {'inline': False, 'type': 'item'},
    'seeAlso': {'inline': False, 'type': 'item', 'many': True},
    'cross-reference': {'inline': False, 'type': 'item'},
    'see/also': {'inline': False, 'type': 'item'},
}


def item(id, form, **metadata):
    return {'id': id, 'form': form, 'metadata': metadata}


def lex_ws(items, more=()):
    """A workspace over a lexicon of ``items``, and over ``more`` lexicons,
    each ``(id, name, items)``."""
    raw = project_raw()
    raw['vocabs'] = [{**raw['vocabs'][0], 'id': i, 'name': n, 'config': {'igt': {'fields': dict(FIELDS)}}}
                     for i, n in [(VOCAB, 'Lexicon'), *[(i, n) for i, n, _items in more]]]
    c = FakeClient(project=raw, documents={'d1': document_raw()})
    held = {VOCAB: {'id': VOCAB, 'name': 'Lexicon', 'items': list(items)},
            **{i: {'id': i, 'name': n, 'items': list(its)} for i, n, its in more}}
    c._lexicon = held[VOCAB]
    if more:
        c._lexicons_by_id = held
    return fake_ws(c)


def plan(w, name, **args):
    out = call_tool(w, name, args)
    assert not out.startswith('Error'), out
    return out


@pytest.fixture
def written(monkeypatch):
    """``written(ws)``: the lexicon calls an approval of the plan makes, in
    order, metadata changes as ``(entry, {key: value or None})``."""
    monkeypatch.setattr(igt_plan, '_entry_links_now', lambda _c, _p, op: list(op.get('links') or []))

    def run(w):
        ops = transform_response(transform_request({'ops': w.ops}))['ops']
        w.client.calls.clear()
        igt_plan.execute_plan(w.client, ops, source='t', label='t', project=w.project)
        out = []
        for kind, payload in w.client.calls:
            if kind == 'vocab_items.patch_metadata':
                out.append((payload[0], {'/'.join(x['path']): x.get('value') for x in payload[1]}))
            elif kind.startswith('vocab_items.'):
                out.append((kind, payload))
        return out
    return run


NAMED = [item('v-kwatha', 'kwatha'), item('v-nyumba', 'nyumba'),
         item('v-phika', 'phika', **{'cross-reference': 'v-kwatha', 'see/also': 'v-kwatha'})]


def test_the_repairs_of_a_delete_and_a_merge_name_a_field_as_the_lexicon_does(written):
    w = lex_ws(NAMED)
    plan(w, 'delete_entry', entry_form='kwatha')
    assert ('v-phika', {'cross-reference': None, 'see/also': None}) in written(w)
    w = lex_ws(NAMED)
    plan(w, 'merge_entries', keep_form='nyumba', remove_form='kwatha')
    assert ('v-phika', {'cross-reference': 'v-nyumba', 'see/also': 'v-nyumba'}) in written(w)
