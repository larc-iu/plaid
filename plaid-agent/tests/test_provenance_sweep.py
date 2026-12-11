"""The contributor sweep for the assistants (PROVAUDIT, gates): every kind
of planned operation of igt's, ud's and umr's assistant, and with it every
``_apply_*`` handler, is planned with its tool on a document whose every
entity is machine-made, approved once by a contributor ("contributed") and
once by a verifier ("verified"), and every entity the approval writes is
judged against the table below. The table is the specification of what each
kind stamps. A kind with no row fails, and so does a handler no kind runs.

What a row says, for each approval (the words of plaid-ui's stampLedger.js,
which the apps' sweeps use):
  C      every annotation it writes ends the contributor's work: prov
         contributed, the contributor as provSource, no provConfirmed.
  R      no annotation it writes is left awaiting review.
  NONE   it writes no stamp.
  CLEARED every entity it writes is left with no mark.
A word or sentence token the approval makes carries no mark, unless it is
the new half of a marked one (the reshape rule), and a key written on one
(an orthography) leaves its mark as it was.

A row with ``exempt`` writes no annotation (a guideline, a comment, a
restore core answers, the card's keep), and says so.

The server is modelled from the calls the fake client recorded: a create
sets the metadata, a patch applies its ops, a split copies the provenance
keys to the new half, a merge and a delete take entities away.
"""
import copy

import pytest

import fixtures as igt_fx
import ud_fixtures as ud_fx
import umr_fixtures as umr_fx
from plaid_client.metadata_ops import apply_metadata_ops
from plaid_client.provenance import PROVENANCE_KEYS, prov_state

from plaid_agent.igt import plan as igt_plan
from plaid_agent.igt.toolkit import call_tool as igt_call
from plaid_agent.ud import plan as ud_plan
from plaid_agent.ud.toolkit import call_tool as ud_call
from plaid_agent.umr import plan as umr_plan
from plaid_agent.umr.toolkit import call_tool as umr_call

C, R, NONE, CLEARED = 'contributed', 'reviewed', 'none', 'cleared'
ANN = 'ann@x.com'
MACHINE = {'prov': 'inferred', 'provSource': 'service:test', 'provProb': 0.5}
STAMP_KEYS = ('prov', 'provSource', 'provConfirmed')

NO_ANNOTATION = 'writes no annotation'

# ---- the table ---------------------------------------------------------------
#
# (app, kind): {'tool': name, 'args': {...}, 'contributor': ..., 'verifier': ...}

TABLE = {
    # igt
    ('igt', 'add_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('igt', 'revise_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('igt', 'rewrite_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('igt', 'set_span'): {'tool': 'set_field', 'args': {'document': 'd1', 'refs': ['s1.w2'], 'field': 'Gloss',
                                                        'value': 'fish'}, 'contributor': C, 'verifier': R},
    ('igt', 'set_analysis'): {'tool': 'set_analysis', 'args': {
        'document': 'd1', 'ref': 's1.w2', 'morphemes': [{'form': 'ga'}, {'form': 'm', 'fields': {'Morph Gloss': 'PL'}}]},
        'contributor': C, 'verifier': R},
    # An orthography is a key of the word token, which is not stamped.
    ('igt', 'set_orthography'): {'tool': 'set_orthography', 'args': {
        'document': 'd1', 'refs': ['s1.w1'], 'orthography': 'ipa', 'value': 'aliði'},
        'contributor': NONE, 'verifier': NONE},
    # A respelling of a word whose forms make a chain writes the text alone
    # and keeps the forms (the tool says so). One carried into a form is a
    # set_morpheme_form op, as respell_all's is, the second run of that row.
    ('igt', 'respell'): {'tool': 'respell', 'args': {'document': 'd1', 'ref': 's1.w1', 'new_text': 'Alide'},
                         'setup': 'text server', 'contributor': NONE, 'verifier': NONE},
    ('igt', 'link'): {'tool': 'link_entry', 'args': {'document': 'd1', 'refs': ['s1.w3'], 'entry_id': 'vi-gam'},
                      'contributor': C, 'verifier': R},
    ('igt', 'unlink'): {'tool': 'unlink_entry', 'args': {'document': 'd1', 'refs': ['s1.w1']},
                        'contributor': NONE, 'verifier': NONE},
    ('igt', 'link_phrase'): {'tool': 'link_phrase', 'args': {'document': 'd1', 'refs': ['s1.w2', 's1.w3'],
                                                             'entry_form': 'gam#2'}, 'contributor': C, 'verifier': R},
    # The assistant stamps an entry it makes with the approval's stamp, as
    # PROVAUDIT accepts. The lexicon editor and the vocabulary import stamp
    # none ("entries are not annotations"): a difference left for the owner.
    ('igt', 'create_entry'): {'tool': 'create_entry', 'args': {'form': 'ka-', 'type': 'prefix'},
                              'contributor': C, 'verifier': R},
    ('igt', 'set_entry_field'): {'tool': 'set_entry_field', 'args': {'entry_form': 'Ali', 'field': 'gloss',
                                                                     'value': 'plan'},
                                 'contributor': NONE, 'verifier': NONE},
    ('igt', 'set_entry_metadata'): {'exempt': f'{NO_ANNOTATION}: an entry\'s own keys (sense order, parent), never a stamp'},
    ('igt', 'set_doc_metadata'): {'tool': 'set_document_metadata', 'args': {'document': 'd1', 'field': 'Date',
                                                                            'value': '2021'},
                                  'contributor': NONE, 'verifier': NONE},
    ('igt', 'create_document'): {'tool': 'create_document', 'args': {'name': 'Text 2', 'text': 'Gam akuna.'},
                                 'contributor': NONE, 'verifier': NONE},
    ('igt', 'merge_entries'): {'tool': 'merge_entries', 'args': {'keep_form': 'gam#1', 'remove_form': 'gam#2'},
                               'contributor': NONE, 'verifier': NONE},
    ('igt', 'delete_entry'): {'tool': 'delete_entry', 'args': {'entry_id': 'vi-gam2'},
                              'contributor': NONE, 'verifier': NONE},
    ('igt', 'rename_entry'): {'tool': 'rename_entry', 'args': {'entry_id': 'vi-erg', 'new_form': '-du'},
                              'contributor': NONE, 'verifier': NONE},
    ('igt', 'rename_document'): {'tool': 'rename_document', 'args': {'document': 'd1', 'new_name': 'T'},
                                 'contributor': NONE, 'verifier': NONE},
    ('igt', 'confirm'): {'tool': 'confirm', 'args': {'document': 'd1', 'refs': ['s1.w2']},
                         'contributor': C, 'verifier': R},
    ('igt', 'discard_analysis'): {'tool': 'discard_analysis', 'args': {'document': 'd1', 'refs': ['s1.w1']},
                                  'contributor': CLEARED, 'verifier': CLEARED},
    ('igt', 'set_morpheme_form'): {'tool': 'set_morpheme', 'args': {'document': 'd1', 'ref': 's1.w1.m2', 'form': 'de'},
                                   'contributor': C, 'verifier': R,
                                   # A respelling carried into the forms (PROVAUDIT A4).
                                   'also': {'tool': 'respell_all', 'args': {'pattern': 'di', 'replacement': 'de'},
                                            'setup': 'text server'}},
    ('igt', 'set_morph_type'): {'tool': 'set_morpheme', 'args': {'document': 'd1', 'ref': 's2.w1.m2', 'type': 'suffix'},
                                'contributor': C, 'verifier': R},
    ('igt', 'split_word'): {'tool': 'split_word', 'args': {'document': 'd1', 'ref': 's1.w2', 'at': 'ga'},
                            'contributor': C, 'verifier': R},
    ('igt', 'merge_words'): {'tool': 'merge_words', 'args': {'document': 'd1', 'refs': ['s1.w2', 's1.w3']},
                             'contributor': C, 'verifier': R},
    ('igt', 'delete_word'): {'tool': 'delete_word', 'args': {'document': 'd1', 'refs': ['s1.w2']},
                             'contributor': NONE, 'verifier': NONE},
    ('igt', 'split_sentence'): {'tool': 'split_sentence', 'args': {'document': 'd1', 'ref': 's1', 'before_word': 2},
                                'contributor': C, 'verifier': R},
    ('igt', 'merge_sentences'): {'tool': 'merge_sentences', 'args': {'document': 'd1', 'ref': 's2'},
                                 'contributor': C, 'verifier': R},
    ('igt', 'delete_sentence'): {'tool': 'delete_sentence', 'args': {'document': 'd1', 'refs': ['s2']},
                                 'contributor': NONE, 'verifier': NONE},
    ('igt', 'edit_text'): {'tool': 'append_text', 'args': {'document': 'd1', 'text': 'Gam ar.'}, 'setup': 'text server',
                           'contributor': NONE, 'verifier': NONE},
    # A sentence link is a person's, a contributor's included: never stamped.
    ('igt', 'link_sentences'): {'tool': 'sentence_links', 'args': {
        'action': 'link', 'document': 'd1', 'sentence': 's2', 'other': 's1', 'label': 'paraphrase of'},
        'prepare': 'link layers', 'contributor': NONE, 'verifier': NONE},
    ('igt', 'relabel_sentence_link'): {'exempt': f'{NO_ANNOTATION}: a sentence link is never stamped, as link_sentences shows'},
    ('igt', 'unlink_sentences'): {'exempt': f'{NO_ANNOTATION}: a sentence link is never stamped, as link_sentences shows'},
    ('igt', 'add_comment'): {'exempt': f'{NO_ANNOTATION}: a comment'},
    ('igt', 'restore_document'): {'exempt': f'{NO_ANNOTATION}: core restores the document as it was'},
    ('igt', 'keep'): {'exempt': f'{NO_ANNOTATION}: the card keeps a change as stored'},

    # ud
    ('ud', 'add_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('ud', 'revise_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('ud', 'rewrite_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('ud', 'set_span'): {'tool': 'set_field', 'args': {'document': 'Viaje', 'refs': ['s1.w1'], 'field': 'upos',
                                                       'value': 'AUX'}, 'contributor': C, 'verifier': R},
    ('ud', 'set_head'): {'tool': 'set_head', 'args': {'document': 'Viaje', 'ref': 's1.w3', 'head': 1, 'deprel': 'obl'},
                         'contributor': C, 'verifier': R},
    ('ud', 'del_relation'): {'tool': 'del_relation', 'args': {'document': 'Viaje', 'refs': ['s1.w2']},
                             'contributor': NONE, 'verifier': NONE},
    ('ud', 'confirm'): {'tool': 'confirm', 'args': {'document': 'Viaje', 'refs': ['s1.w1']},
                        'contributor': C, 'verifier': R},
    ('ud', 'run_parse'): {'exempt': 'a machine run the parser service makes, under its own stamp'},
    # The words set_words and split_token make carry the approval's stamp, as
    # a parser's carry its own (test_ud_split_token pins it). The editor's
    # new words carry none, and B1's rule says a person's words carry none:
    # pending a ruling. Each new word's lemma is the form's rule value.
    ('ud', 'set_words'): {'tool': 'set_words', 'args': {'document': 'Viaje', 'ref': 's2.w1', 'forms': ['co', 'rre']},
                          'words': 'pending a ruling', 'rules': ['rule:lemma-from-form'],
                          'contributor': C, 'verifier': R},
    ('ud', 'split_token'): {'tool': 'split_token', 'args': {'document': 'Viaje', 'ref': 's1.w1', 'parts': ['Va', 'mos']},
                            'words': 'pending a ruling', 'rules': ['rule:lemma-from-form'],
                          'contributor': C, 'verifier': R},
    ('ud', 'split_sentence'): {'tool': 'split_sentence', 'args': {'document': 'Viaje', 'ref': 's1.w2'},
                               'contributor': C, 'verifier': R},
    ('ud', 'merge_sentences'): {'tool': 'merge_sentences', 'args': {'document': 'Viaje', 'ref': 's2'},
                                'contributor': C, 'verifier': R},
    ('ud', 'restore_document'): {'exempt': f'{NO_ANNOTATION}: core restores the document as it was'},
    ('ud', 'set_deprel'): {'tool': 'replace_in_field', 'args': {'field': 'deprel', 'pattern': 'obl',
                                                                'replacement': 'nmod'},
                           'setup': 'deprel engine', 'contributor': C, 'verifier': R},
    ('ud', 'add_comment'): {'exempt': f'{NO_ANNOTATION}: a comment'},
    ('ud', 'keep'): {'exempt': f'{NO_ANNOTATION}: the card keeps a change as stored'},

    # umr
    ('umr', 'add_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('umr', 'revise_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('umr', 'rewrite_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('umr', 'delete_node'): {'tool': 'apply_penman', 'args': {'document': 'Story', 'sentence': 2, 'text': '(s2r / run-01)'},
                             'contributor': NONE, 'verifier': NONE},
    ('umr', 'delete_edge'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1, 'text': '(s1b / bark-01 :aspect performance\n    :ARG1 (s1d / dog :refer-number singular))'},
        # The dog moves from :ARG0 to :ARG1: the old edge is deleted with no
        # stamp, and the new one is the writer's.
        'contributor': C, 'verifier': R},
    ('umr', 'delete_triple'): {'tool': 'delete_triple', 'args': {'document': 'Story', 'a': 's2t', 'rel': ':same-entity',
                                                                 'b': 's1d'}, 'contributor': NONE, 'verifier': NONE},
    ('umr', 'set_concept'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1,
        'text': '(s1b / bark-02 :aspect performance\n    :ARG0 (s1d / dog :refer-number singular))'},
        'contributor': C, 'verifier': R},
    ('umr', 'set_attrs'): {'tool': 'set_attributes', 'args': {'document': 'Story', 'sentence': 1, 'var': 's1d',
                                                              'line': ':refer-number plural'},
                           'contributor': C, 'verifier': R},
    # A rename, a root mark and an edge's move stamp as the canvas does: the
    # editor's edit stamp (PROVFIX, after A2).
    ('umr', 'rename_node'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1,
        'text': '(s1b / bark-01 :aspect performance\n    :ARG0 (s1g / dog :refer-number singular))'},
        'contributor': C, 'verifier': R},
    ('umr', 'set_root'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1,
        'text': '(s1d / dog :refer-number singular\n    :ARG0-of (s1b / bark-01 :aspect performance))'},
        'contributor': C, 'verifier': R},
    ('umr', 'unset_root'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1,
        'text': '(s1d / dog :refer-number singular\n    :ARG0-of (s1b / bark-01 :aspect performance))'},
        'contributor': C, 'verifier': R},
    ('umr', 'set_edge_order'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1,
        'text': '(s1b / bark-01 :aspect performance\n    :ARG1 (s1x / thing)\n    :ARG0 (s1d / dog :refer-number singular))', 'reorder': True},
        'prepare': 'second child', 'contributor': C, 'verifier': R},
    ('umr', 'create_node'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 2, 'text': '(s2r / run-01\n    :ARG0 (s2t / thing)\n    :direction (s2a / away))'},
        'contributor': C, 'verifier': R},
    ('umr', 'create_edge'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1,
        'text': '(s1b / bark-01 :aspect performance\n    :ARG0 (s1d / dog :refer-number singular)\n    :manner s1d)'},
        'contributor': C, 'verifier': R},
    ('umr', 'create_triple'): {'tool': 'add_triple', 'args': {'document': 'Story', 'a': 'author', 'rel': ':before',
                                                              'b': 'document-creation-time', 'sentence': 2},
                               'contributor': C, 'verifier': R},
    ('umr', 'set_record'): {'exempt': f'{NO_ANNOTATION}: a sentence record, which lists what the sentence writes'},
}

# ---- the apps ----------------------------------------------------------------


def _stamp_all(raw):
    for tl in raw.get('text_layers') or []:
        for layer in tl.get('token_layers') or []:
            for t in layer.get('tokens') or []:
                t['metadata'] = {**(t.get('metadata') or {}), **MACHINE}
            for sl in layer.get('span_layers') or []:
                for s in sl.get('spans') or []:
                    s['metadata'] = {**(s.get('metadata') or {}), **MACHINE}
                for rl in sl.get('relation_layers') or []:
                    for r in rl.get('relations') or []:
                        r['metadata'] = {**(r.get('metadata') or {}), **MACHINE}
            for v in layer.get('vocabs') or []:
                for link in v.get('vocab_links') or []:
                    link['metadata'] = {**(link.get('metadata') or {}), **MACHINE}
    return raw


def _with_link_layers(project, doc):
    """The project's sentence-link layers, with no link yet (test_sentence_links.py)."""
    from test_sentence_links import ENDS, LINKS, linked_project
    sent = next(t for t in doc['text_layers'][0]['token_layers'] if t['id'] == igt_fx.SENT_LAYER)
    sent['span_layers'].append({'id': ENDS, 'spans': [], 'relation_layers': [{'id': LINKS, 'relations': []}]})
    return linked_project(), doc


PREPARE = {'link layers': _with_link_layers}


def _text_server(ws):
    from test_shape import _TextServer
    _TextServer(ws.client)


def _deprel_engine(ws):
    from test_ud_tools import _engine_rows
    _engine_rows(ws, [('r-3', 'obl', 'ud1', None)])


#: What a row needs of the workspace before its tool runs: a server that
#: applies a text edit (test_shape.py), a query engine (test_ud_tools.py).
SETUP = {'text server': _text_server, 'deprel engine': _deprel_engine}


def _igt(row):
    project, doc = igt_fx.project_raw(), igt_fx.document_raw()
    if row.get('prepare'):
        project, doc = PREPARE[row['prepare']](project, doc)
    client = igt_fx.FakeClient(project=project, documents={'d1': _stamp_all(doc)})
    return client, igt_fx.fake_ws(client), igt_call, igt_plan


def _ud(row):
    client = ud_fx.FakeClient(documents={'ud1': _stamp_all(ud_fx.document_raw())})
    from plaid_agent.ud.project import load_project
    from plaid_agent.ud.workspace import Workspace
    return client, Workspace(client, load_project(client, ud_fx.PID)), ud_call, ud_plan


def _with_second_child(project, doc):
    """Sentence 1's bark-01 with a second child, s1x / thing over "The",
    after its :ARG0 dog, so a plan can move one before the other."""
    nodes = next(l for l in doc['text_layers'][0]['token_layers'] if (l.get('config') or {}).get('umr', {}).get('nodes'))
    nodes['tokens'].append({'id': 'mn-5', 'begin': 0, 'end': 3})
    concepts = nodes['span_layers'][0]
    concepts['spans'].append({'id': 'mc-x', 'value': 'thing', 'tokens': ['mn-5'],
                              'metadata': {'umr': {'var': 's1x', 'attrs': []}}})
    concepts['relation_layers'][0]['relations'].append(
        {'id': 'mr-3', 'source': 'mc-b', 'target': 'mc-x', 'value': ':ARG1', 'metadata': {'umr': {'order': 1}}})
    return project, doc


PREPARE['second child'] = _with_second_child


def _umr(row):
    project, doc = umr_fx.project_raw(), umr_fx.document_raw()
    if row.get('prepare'):
        project, doc = PREPARE[row['prepare']](project, doc)
    client = umr_fx.FakeClient(project=project, documents={'umr1': _stamp_all(doc)})
    return client, umr_fx.umr_ws(client), umr_call, umr_plan


APPS = {'igt': _igt, 'ud': _ud, 'umr': _umr}

# ---- the ledger ----------------------------------------------------------------

#: The token layers whose tokens are a document's substrate, by role: words,
#: sentences and syntactic words, and umr's node anchors and sentence records,
#: whose marks are on the concept spans.
SUBSTRATE = ('word', 'sentence', 'syntactic-word', 'umr-nodes')


def _roles(client):
    """Each token layer's role, read from the project as the apps read it."""
    out = {}
    for tl in (client.project or {}).get('text_layers') or []:
        for layer in tl.get('token_layers') or []:
            config = layer.get('config') or {}
            out[layer['id']] = 'umr-nodes' if (config.get('umr') or {}).get('nodes') else \
                (config.get('plaid') or {}).get('role') or 'annotation'
    return out


def _entities(client):
    """Every token, span, relation, lexicon link and entry the fake holds, by
    (resource, id), as (the token's role or the resource, metadata)."""
    roles = _roles(client)
    out = {}
    docs = client._documents.values() if isinstance(client._documents, dict) else client._documents
    for raw in docs:
        for tl in raw.get('text_layers') or []:
            for layer in tl.get('token_layers') or []:
                for t in layer.get('tokens') or []:
                    out[('tokens', t['id'])] = (roles.get(layer['id']), copy.deepcopy(t.get('metadata') or {}))
                for sl in layer.get('span_layers') or []:
                    for s in sl.get('spans') or []:
                        out[('spans', s['id'])] = ('span', copy.deepcopy(s.get('metadata') or {}))
                    for rl in sl.get('relation_layers') or []:
                        for r in rl.get('relations') or []:
                            out[('relations', r['id'])] = ('relation', copy.deepcopy(r.get('metadata') or {}))
                for v in layer.get('vocabs') or []:
                    for link in v.get('vocab_links') or []:
                        out[('vocab_links', link['id'])] = ('link', copy.deepcopy(link.get('metadata') or {}))
    return out, roles


def _args(payload):
    if isinstance(payload, dict) and 'args' in payload:
        return list(payload['args']), payload.get('kwargs') or {}
    if isinstance(payload, (list, tuple)):
        return list(payload), {}
    return [payload], {}


def _ledger(before, roles, calls):
    held = {k: md for k, (_, md) in before.items()}
    role_of = {k: role for k, (role, _) in before.items()}
    touched, deleted, made, split_from = set(), set(), set(), {}

    def create(resource, entity_id, metadata, layer=None):
        if entity_id is None:
            entity_id = f'anon-{len(made)}'
        key = (resource, entity_id)
        held[key] = metadata or {}
        role_of[key] = roles.get(layer) if resource == 'tokens' else resource
        touched.add(key)
        made.add(key)

    def patch(resource, entity_id, ops):
        if not ops:
            return
        key = (resource, entity_id)
        held[key] = apply_metadata_ops(held.get(key) or {}, ops)
        touched.add(key)

    for kind, payload in calls:
        resource, _, method = kind.partition('.')
        args, kwargs = _args(payload)
        if method == 'create':
            md = kwargs.get('metadata')
            if md is None:
                md = next((a for a in reversed(args) if isinstance(a, dict)), None)
            create(resource, kwargs.get('id'), md, args[0] if args else None)
        elif method == 'bulk_create':
            for e in payload or []:
                create(resource, e.get('id'), e.get('metadata'), e.get('token_layer_id') or e.get('layer_id'))
        elif method == 'patch_metadata':
            patch(resource, args[0], args[1] if len(args) > 1 else kwargs.get('ops'))
        elif method == 'bulk_update':
            for e in payload or []:
                patch(resource, e['id'], e.get('metadata'))
        elif method == 'update':
            if isinstance(payload, dict) and 'args' in payload:
                patch(resource, args[0], kwargs.get('metadata'))
        elif method == 'split':
            new = (resource, kwargs.get('id'))
            held[new] = {k: v for k, v in (held.get((resource, args[0])) or {}).items() if k in PROVENANCE_KEYS}
            role_of[new] = role_of.get((resource, args[0]))
            touched.add(new)
            made.add(new)
            split_from[new] = args[0]
        elif method == 'merge':
            others = args[1] if len(args) > 1 else kwargs.get('other_token_id')
            deleted.update((resource, i) for i in (others if isinstance(others, list) else [others]))
        elif method == 'delete':
            deleted.add((resource, args[0]))
        elif method == 'bulk_delete':
            deleted.update((resource, i) for i in (payload or []))
    return held, role_of, touched, deleted, made, split_from


def _stamp(md):
    return {k: md[k] for k in STAMP_KEYS if (md or {}).get(k) is not None}


def _judge(before, held, role_of, touched, deleted, made, split_from, expected, row):
    problems = []
    written = [k for k in touched if k not in deleted]
    for key in written:
        role, was = role_of.get(key), before.get(key, (None, {}))[1]
        md = held[key]
        if role in SUBSTRATE:
            if key in made and key not in split_from and not row.get('words'):
                if any(md.get(k) is not None for k in PROVENANCE_KEYS):
                    problems.append(f'{key}: a new {role} token is marked {_stamp(md)}')
                continue
            if _stamp(md) == _stamp(was):
                continue
        if md.get('prov') == 'inferred' and md.get('provSource') in row.get('rules', ()):
            continue  # a value a rule derives, as the editor writes it
        state = prov_state(md)
        shown = _stamp(md)
        if expected == C and not (md.get('prov') == 'contributed' and md.get('provSource') == f'user:{ANN}'
                                  and not md.get('provConfirmed')):
            problems.append(f"{key}: {shown}, not the contributor's")
        if expected == R and state not in ('human', 'verified'):
            problems.append(f"{key}: {shown} awaits review after a verifier's approval")
        if expected == CLEARED and any(md.get(k) is not None for k in PROVENANCE_KEYS):
            problems.append(f'{key}: {shown} left marked by a discard')
        if expected == NONE and shown != _stamp(was):
            problems.append(f'{key}: stamped {shown} by a kind that stamps nothing')
    if expected in (C, R) and not written:
        problems.append('wrote no entity')
    return problems


def _sweep(app, kind, row, mode):
    client, ws, call, plan = APPS[app](row)
    if row.get('setup'):
        SETUP[row['setup']](ws)
    out = call(ws, row['tool'], row['args'])
    assert out.startswith('Planned') and ws.ops, out
    ops = ws.plan_payload()['ops']
    # A corpus-wide change is planned as one scope op, which approval
    # expands into the row's kind.
    kinds = {o['kind'] for o in ops}
    assert kind.split(' ')[0] in kinds or any(k.endswith('_scope') for k in kinds), (kind, kinds)
    before, roles = _entities(client)
    start = len(client.calls)
    plan.execute_plan(client, ops, source=f'service:{app}:assist:x', label='Assistant: sweep', project=ws.project,
                      stamp_mode=mode, contributor=ANN if mode == 'contributed' else None)
    return _judge(before, *_ledger(before, roles, client.calls[start:]),
                  expected=row['contributor' if mode == 'contributed' else 'verifier'], row=row)


def test_the_table_has_a_row_for_every_kind_and_every_handler_runs_one():
    regs = {'igt': igt_plan.KIND, 'ud': ud_plan.KIND, 'umr': umr_plan.KIND}
    kinds = {(app, name) for app, reg in regs.items() for name, k in reg.items() if k.apply}
    assert set(TABLE) == kinds
    for app, mod in (('igt', igt_plan), ('ud', ud_plan), ('umr', umr_plan)):
        handlers = {n for n in dir(mod) if n.startswith('_apply_') and callable(getattr(mod, n))}
        assert handlers <= {k.apply.__name__ for k in regs[app].values() if k.apply}, app


RUN = [(app, kind, row) for (app, kind), row in TABLE.items() if not row.get('exempt')]
RUN += [(app, f'{kind} (2)', {**row, **row['also']}) for app, kind, row in list(RUN) if row.get('also')]


@pytest.mark.parametrize('app,kind,row', RUN, ids=[f'{a}:{k}' for a, k, _ in RUN])
def test_a_contributors_approval(app, kind, row):
    assert _sweep(app, kind, row, 'contributed') == []


@pytest.mark.parametrize('app,kind,row', RUN, ids=[f'{a}:{k}' for a, k, _ in RUN])
def test_a_verifiers_approval(app, kind, row):
    assert _sweep(app, kind, row, 'verified') == []
