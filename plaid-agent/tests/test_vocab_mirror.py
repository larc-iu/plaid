"""``plaid_agent.igt.vocab`` against the app's own domain modules, function by
function, over randomized lexicons.

The agent writes the sense tree, the entry references and the promoted examples
that plaid-igt reads back, and it addresses an entry by the number plaid-igt
draws beside it. Both live in JavaScript, in ``plaid-igt/src/domain``. The port
therefore has to track them, and nothing about a port announces that it has
stopped tracking: the shapes it writes stay well-formed and the agent's own
tests keep passing while the meaning underneath has moved.

That has happened repeatedly. A headword stopped being its own sense 1; numbers
grew a homograph segment; a lone headword with senses stopped being bare. Each
changed what "kwatha#1" names, each left the agent naming a different entry than
the user sees, and the agent's unit tests caught none of them, because a fixture
written against the old rule is consistent with itself.

So this compares the two implementations directly. It skips where it cannot run
(no node, or plaid-igt not installed beside the agent); it does not skip when
they disagree.

``plan_sense_set_number`` is deliberately absent: the app dropped its copy when
senses became draggable, and the agent kept a place-among-siblings gesture
because dragging is not one it has. ``plan_sense_drop`` below covers the write
those two share. See its docstring in vocab.py.
"""

import inspect
import json
import os
import random
import re
import subprocess
import tempfile
import warnings

from live import _skip_or_fail
from node_exe import node_or_skip

import pytest

from plaid_agent.igt import vocab as vocab_module
from plaid_agent.igt.vocab import (
    build_sense_tree, build_item_numbers, plan_delete_refs,
    plan_merge_refs, merge_morph_type, plan_sense_drop, next_sense_order, descendants_of, references_to,
    morph_type_of, example_refs, example_with_text, with_parent_set,
    validate_vocab_refs, homograph_group, plan_homograph_order, homograph_of,
    arrange_as_tree, normalize_vocab_fields)

HERE = os.path.dirname(os.path.abspath(__file__))
RUNNER = os.path.join(HERE, 'vocab_mirror.mjs')
DOMAIN = os.path.abspath(os.path.join(HERE, '..', '..', 'plaid-igt', 'src', 'domain'))
MODULES = os.path.abspath(os.path.join(HERE, '..', '..', 'plaid-igt', 'node_modules'))
CASES = 300


def _node() -> str:
    """The node to run the app's modules with, or a skip that says why. They
    are ESM and reach @larc-iu/plaid-client through plaid-igt's own
    node_modules."""
    if not os.path.isdir(DOMAIN) or not os.path.isdir(MODULES):
        _skip_or_fail('needs plaid-igt installed beside the agent')
    return node_or_skip("The vocabulary mirror runs plaid-igt's modules with it.")


FORMS = ['ama', 'run', 'bank', 'kita', 'x']
FIELDS = [
    {'name': 'gloss', 'inline': True, 'immutable': True, 'tagset': None, 'lang': None,
     'type': 'text', 'many': False, 'scope': 'sense'},
    {'name': 'syn', 'inline': False, 'immutable': False, 'tagset': None, 'lang': None,
     'type': 'item', 'many': False, 'scope': 'sense'},
    {'name': 'rel', 'inline': False, 'immutable': False, 'tagset': None, 'lang': None,
     'type': 'item', 'many': True, 'scope': 'sense'},
    {'name': 'note', 'inline': False, 'immutable': False, 'tagset': None, 'lang': None,
     'type': 'text', 'many': False, 'scope': 'entry'},
]


def _case(seed: int) -> dict:
    """One lexicon, built to hit the awkward shapes: parents that point at
    nothing or at themselves, chains that loop, homograph numbers that are
    missing or junk, reference fields holding the wrong type, and headwords
    that share a form."""
    r = random.Random(seed)
    ids = [f'i{k}' for k in range(r.randint(1, 14))]
    items = []
    for i in ids:
        meta = {}
        c = r.random()
        if c < 0.55:
            meta['parent'] = r.choice(ids + ['gone', i])   # real, dangling, or itself
            if r.random() < 0.75:
                meta['senseOrder'] = r.choice([1, 2, 3, 3, 7, 0, 2.5])
        elif c < 0.62:
            meta['senseOrder'] = r.randint(1, 4)           # a stray order on a headword
        if r.random() < 0.45:
            meta['homograph'] = r.choice([1, 2, 3, 0, -1, '2', 'x', None, 2.0])
        if r.random() < 0.4:
            meta['syn'] = r.choice(ids + ['gone', i, 5, None])
        if r.random() < 0.25:
            # A list where one reference is expected: what a field narrowed
            # from Entries to Entry leaves behind.
            meta['syn'] = r.sample(ids + ['gone'], r.randint(1, min(3, len(ids) + 1)))
        if r.random() < 0.4:
            meta['rel'] = r.sample(ids + ['gone', i], r.randint(1, min(3, len(ids) + 2)))
        if r.random() < 0.3:
            meta['rel'] = r.choice(['notalist', [], [None, 3]])
        if r.random() < 0.2:
            # A live bare id where the field takes many: what a field widened
            # from Entry to Entries leaves behind, which must survive.
            meta['rel'] = r.choice(ids)
        if r.random() < 0.5:
            meta['gloss'] = r.choice(FORMS)
        if r.random() < 0.3:
            meta['morphType'] = r.choice(['stem', 'suffix', '', None, 3])
        if r.random() < 0.3:
            # Promoted examples: references, a FLEx import's text entries,
            # and the junk exampleRefs leaves out.
            meta['examples'] = r.choice([
                [{'document': 'd1', 'token': 't1'}, {'text': 'a', 'translation': 'b'}],
                [{'document': 'd1'}, {'document': ' ', 'token': 't'}, 'x', None],
                # Texts a merge keeps once: decomposed, padded (a no-break
                # space, a BOM), under another translation, and blank.
                [{'text': 'k\u00e1i', 'translation': 'x'}, {'text': 'b'}],
                [{'text': '\ufeff ka\u0301i\u00a0'}, {'document': 'd1', 'token': 't2'}, {'text': 'a'}, {'text': 'b '}],
                [{'text': '\x1cb'}, {'text': ''}, {'text': 5}],
                'notalist', []])
        items.append({'id': i, 'form': r.choice(FORMS), 'metadata': meta})
    move = r.choice(ids)
    return {
        'items': items, 'fields': FIELDS,
        'deleted': r.sample(ids, r.randint(1, min(3, len(ids)))),
        'survivor': r.choice(ids), 'losers': r.sample(ids, r.randint(1, min(3, len(ids)))),
        'moveId': move, 'orderParent': r.choice(ids),
        # A search's hits, in list order: what arrange_as_tree lays out.
        'listed': r.sample(ids, r.randint(0, len(ids))),
        'drops': [{'kind': 'root'}, {'kind': 'into', 'id': r.choice(ids)},
                  {'kind': 'before', 'id': r.choice(ids)}, {'kind': 'after', 'id': r.choice(ids)},
                  {'kind': 'after', 'id': move}, None],
        'rawFields': _raw_fields(r),
    }


def _raw_fields(r: random.Random):
    """A field schema as a vocab layer stores it, including names that are
    reserved and a core field the config never names."""
    out = {}
    for name in r.sample(['gloss', 'pos', 'morphType', 'note', 'parent', 'form',
                          'seeAlso', 'gloss (ru)', 'homograph'], r.randint(0, 6)):
        out[name] = r.choice([
            {'inline': True},
            {'inline': False, 'type': 'item'},
            {'inline': False, 'type': 'item', 'many': True},
            {'inline': True, 'scope': 'entry', 'tagset': 'Status'},
            {'inline': False, 'lang': 'pt', 'type': 'text'},
            {'type': 'nonsense', 'scope': 'nonsense', 'many': 'yes'},
            {'inline': True, 'role': 'gloss'},
            {'role': 'status', 'tagset': 'Status'},
            {'role': 'pos', 'type': 'item'},
            {'role': 'nonsense'},
        ])
    return r.choice([out, None, {}])


def _merge_type_cases() -> list:
    """Merges the random lexicons rarely reach (Luke 2026-11-01): an untyped
    survivor and one typed loser, losers of two types, a typed survivor, a
    loser typed through its headword, and a sense survivor lifted out from
    under its typed losing headword."""
    def it(i, **m):
        return {'id': i, 'form': 'di', 'metadata': m}
    base = _case(0)
    shapes = [
        ([it('s'), it('l', morphType='suffix')], 's', ['l']),
        ([it('s'), it('a', morphType='suffix'), it('b', morphType='prefix')], 's', ['a', 'b']),
        ([it('s', morphType='stem'), it('l', morphType='suffix')], 's', ['l']),
        ([it('s', morphType='suffix'), it('l', morphType='suffix')], 's', ['l']),
        ([it('s'), it('h', morphType='enclitic'), it('l', parent='h', senseOrder=1)], 's', ['l']),
        ([it('l', morphType='suffix'), it('s', parent='l', senseOrder=1)], 's', ['l']),
        ([it('h', morphType='prefix'), it('s', parent='h', senseOrder=1), it('l', morphType='suffix')],
         's', ['l']),
        ([it('s'), it('p', morphType='phrase')], 's', ['p']),
        ([it('s'), it('p', morphType='discontiguous phrase'), it('l', morphType='suffix')], 's', ['p', 'l']),
        ([it('s', morphType='stem'), it('p', morphType='phrase')], 's', ['p']),
    ]
    return [dict(base, items=items, survivor=sv, losers=ls) for items, sv, ls in shapes]


def _python_side(c: dict) -> dict:
    t = build_sense_tree(c['items'])
    return {
        'numberOf': t.number_of,
        'parentOf': t.parent_of,
        'depthOf': t.depth_of,
        'rootOf': t.root_of,
        'roots': [x['id'] for x in t.roots],
        'childrenOf': {k: [x['id'] for x in v] for k, v in t.children_of.items()},
        'itemNumbers': build_item_numbers(c['items']),
        'homographOf': {it['id']: homograph_of(it) for it in c['items']},
        'homographGroup': [r['id'] for r in homograph_group(c['items'], c['moveId'])],
        'planHomographOrder': plan_homograph_order(
            homograph_group(c['items'], c['moveId']), c['losers']),
        'planSenseDrop': [plan_sense_drop(t, c['moveId'], d) for d in c['drops']],
        'nextSenseOrder': next_sense_order(t, c['orderParent']),
        'descendantsOf': [x['id'] for x in descendants_of(t, c['orderParent'])],
        'morphTypeOf': {it['id']: morph_type_of(t, it['id']) for it in c['items']},
        'exampleRefs': {it['id']: example_refs(it) for it in c['items']},
        'exampleWithText': {it['id']: example_with_text(
            [e for e in ex if isinstance(e, dict)] if isinstance(ex := it['metadata'].get('examples'), list) else [],
            'k\u00e1i') for it in c['items']},
        'withParentSet': {it['id']: with_parent_set(t, it, c['orderParent']) for it in c['items']},
        'referencesTo': [[x['item']['id'], x['field']['name'] if x['field'] else None]
                         for x in references_to(c['items'], c['fields'], c['orderParent'])],
        'planDeleteRefs': plan_delete_refs(c['items'], c['fields'], c['deleted']),
        'planMergeRefs': plan_merge_refs(c['items'], c['fields'], c['survivor'], c['losers']),
        'mergeMorphType': merge_morph_type(c['items'], c['survivor'], c['losers']),
        'validateVocabRefs': validate_vocab_refs(c['items'], c['fields'])[0],
        'validateVocabRefsFindings': validate_vocab_refs(c['items'], c['fields'])[1],
        'arrangeAsTree': [[it['id'], depth, context] for it, depth, context in arrange_as_tree(
            [it for it in c['items'] if it['id'] in c['listed']], t)],
        # `declared` is the port's own: it tells a core field the config named
        # from one injected for it, which the app reads off the raw config.
        'normalizeVocabFields': [{k: v for k, v in f.items() if k != 'declared'}
                                 for f in normalize_vocab_fields(c['rawFields'])],
    }


@pytest.fixture(scope='module')
def compared():
    node = _node()
    cases = [_case(s) for s in range(CASES)] + _merge_type_cases()
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, 'cases.json')
        with open(path, 'w', encoding='utf-8') as fh:
            json.dump(cases, fh)
        run = subprocess.run([node, RUNNER, path], capture_output=True, text=True, timeout=300)
    if run.returncode != 0:
        pytest.fail(f'the app\'s domain modules would not run:\n{run.stderr[:2000]}')
    return cases, json.loads(run.stdout), [_python_side(c) for c in cases]


# What the app exports from vocabDictionary.js and does NOT have a port, on
# purpose. Each belongs to a gesture the app has and the agent does not. A new
# name showing up unexplained is the drift this check exists to catch: the value
# comparison below can only ever run what both sides already have.
SURFACE_EXEMPT = {
    'statusFieldSeed': 'seeds a vocabulary as it is created',
    'statusTagset': 'the same seeding',
    'statusFieldKey': 'which field holds the status, asked by the app and plaid-dict',
    'splitEntryLevel': 'Add headword',
    'groupRankedByHeadword': "the link popover's list",
    'lexiconView': "one memo over the tree for the app's screens and exports",
    'itemLabel': 'form plus number as text; the port has LexView.label, spelled the way a tool takes it back',
    'exampleKey': 'keys a rendering cache',
    'buildHomographNumbers': "the homograph number an export writes (LIFT order, CLDF's Homograph, flextext's hn); "
                             'the agent writes no export, and build_item_numbers numbers the entries it names',
    'statusTagsetName': "the tagset editor's guard on the reserved values; the tagsets tool keeps its own",
    'dropsReservedStatus': 'the same guard',
    'reservedStatusMessage': "the same guard's words",
    # vocabFields.js is mostly the entry FORM: labels, controls, grouping and
    # the seeding of a new vocabulary, none of which the agent draws.
    'editableMetadata': 'the entry form',
    'fieldBaseName': 'the entry form',
    'fieldDescription': 'the entry form',
    'fieldLabel': 'the entry form',
    'fieldsToConfig': 'the Settings field table',
    'groupFieldsForForm': 'the entry form',
    'humanizeFieldName': 'the entry form',
    'isBuiltInField': 'the Settings field table',
    'reservedMetadata': 'the entry form',
    'newVocabField': 'the Settings field table: one row before its first reload',
    'exportedVocabFields': "an export file's columns, and the agent writes no export",
    'seedDefaultFields': 'a new vocabulary',
    'vocabGovernedFields': 'the Settings field table',
    'vocabTagsetByField': 'the Settings field table',
}
# Where the port did not keep the app's name.
SURFACE_ALIAS = {}
# Public in the port with nothing of the name in the app, on purpose.
PORT_ONLY = {
    'plan_sense_set_number': 'a place-among-siblings gesture, since the agent cannot drag',
    'homograph_groups': 'every group at once, called only from within vocab.py',
    'field_note': "one field's shape in prose, for a tool result",
    'field_by_name': 'a lookup the app does inline',
    'vocab_field_summary': 'the field schema in prose, for a tool result',
    'with_parent': 'module-private in the app, public here for with_parent_set',
    'stored_entry_form': "the client's entry_form (R27) as a pair, which the app's writers call directly",
}


def _snake(name: str) -> str:
    return re.sub(r'(?<!^)(?=[A-Z])', '_', name).lower()


def test_every_app_function_is_ported_or_exempted():
    """The value comparison runs the functions both sides have, so it is blind
    to one the app grew and the port never got. This is not."""
    node = _node()
    run = subprocess.run([node, RUNNER, '--surface'], capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stderr
    surface = json.loads(run.stdout)
    # The constants the port copies by hand, compared outright.
    assert sorted(vocab_module.RESERVED_ITEM_KEYS) == surface['constants']['reservedItemKeys']
    assert [f['name'] for f in vocab_module.CORE_VOCAB_FIELDS] == surface['constants']['coreVocabFields']
    # Both modules the port claims to mirror, not just the dictionary half.
    exported = [*surface['vocabDictionary'], *surface['vocabFields']]
    # Per module, so one of them coming back empty cannot hide behind the other.
    for mod in ('vocabDictionary', 'vocabFields'):
        names = surface[mod]
        assert len(names) > 10, f'the surface report for {mod} came back suspiciously small: {names}'
    # The sense tree lives in plaid_client.workflows.igt.senses and the field
    # schema in plaid_client.workflows.igt.config, which the services read
    # too, and vocab.py re-exports both.
    ported = {n for n, o in vars(vocab_module).items()
              if not n.startswith('_') and inspect.isfunction(o)
              and o.__module__ in (vocab_module.__name__, 'plaid_client.workflows.igt.senses',
                                   'plaid_client.workflows.igt.config')}
    missing = [n for n in exported
               if n not in SURFACE_EXEMPT
               and SURFACE_ALIAS.get(n, _snake(n)) not in ported]
    assert not missing, (
        'plaid-igt exports these with no counterpart in plaid_agent/igt/vocab.py: '
        f'{missing}. Port each one, or add it to SURFACE_EXEMPT here and to the '
        'module docstring with the reason.')
    # A name here that the app has since dropped is a list to tidy, not a
    # failure: failing would mean an unused function in plaid-igt cannot be
    # deleted without editing this package, and a dead function kept alive
    # costs more than a stale line in a dictionary.
    stale = [n for n in SURFACE_EXEMPT if n not in exported]
    if stale:
        warnings.warn(
            f'SURFACE_EXEMPT names functions the app no longer exports: {stale}. '
            'Remove them from the list here and from the module docstring.',
            stacklevel=2)
    # And the other way: a function invented here, or one the app renamed out
    # from under the port, both read as a name with nothing behind it.
    expected = {SURFACE_ALIAS.get(n, _snake(n)) for n in exported}
    extra = sorted(ported - expected - set(PORT_ONLY))
    assert not extra, (
        f'plaid_agent/igt/vocab.py has public functions the app does not export: {extra}. '
        'Either the app renamed one, or it belongs in PORT_ONLY with the reason.')
    gone = [n for n in PORT_ONLY if n not in ported]
    assert not gone, f'PORT_ONLY names functions the port no longer has: {gone}'
    # And a PORT_ONLY name the app has since grown is no longer port-only: it
    # needs comparing against the app's version, not exempting from it.
    adopted = sorted(n for n in PORT_ONLY if n in expected)
    assert not adopted, (
        f'the app now exports these, so they are not port-only any more: {adopted}. '
        'Drop them from PORT_ONLY and check the two implementations agree.')


def test_the_two_runners_cover_the_same_functions(compared):
    _, js, py = compared
    assert set(js[0]) == set(py[0]), 'one runner reports a function the other does not'


@pytest.mark.parametrize('key', [
    'numberOf', 'parentOf', 'depthOf', 'rootOf', 'roots', 'childrenOf',
    'itemNumbers', 'homographOf', 'homographGroup', 'planHomographOrder',
    'planSenseDrop', 'nextSenseOrder', 'descendantsOf', 'referencesTo',
    'planDeleteRefs', 'planMergeRefs', 'mergeMorphType', 'validateVocabRefs', 'validateVocabRefsFindings',
    'arrangeAsTree', 'morphTypeOf', 'exampleRefs', 'exampleWithText', 'withParentSet',
    'normalizeVocabFields',
])
def test_the_port_matches_the_app(compared, key):
    cases, js, py = compared
    for i, (a, b) in enumerate(zip(js, py)):
        if a[key] != b[key]:
            pytest.fail(
                f'{key} differs from plaid-igt on lexicon {i}.\n'
                f'  the app: {json.dumps(a[key], default=str)[:600]}\n'
                f'  the port: {json.dumps(b[key], default=str)[:600]}\n'
                f'  lexicon: {json.dumps(cases[i]["items"], default=str)[:800]}\n'
                'Update plaid_agent/igt/vocab.py to match, then check what reads it: a change to '
                'the numbering also changes what an entry_form names.')
