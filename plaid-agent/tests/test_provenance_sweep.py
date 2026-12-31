"""The contributor sweep for the assistants (PROVAUDIT, gates): every kind
of planned operation of igt's, ud's and umr's assistant, and with it every
``_apply_*`` handler, is planned with its tool and approved in each of the
five approval modes (verified, unverified, human, contributed and machine,
the last a job's), and "unverified" again by a reviewed approver, on a document whose every entity is machine-made and
again on one whose every entity is a person's. Every entity the approval
writes is judged against the table below. The table is the specification of
what each kind stamps. A kind with no row fails, and so does a handler no
kind runs.

A row names the class of its write (``stamps``), and ``EXPECT`` says what
each class writes in each mode on each document, in the words of plaid-ui's
stampLedger.js, which the apps' sweeps use:
  C          prov contributed, the contributor as provSource, no
             provConfirmed: the contributor's work.
  CONFIRMED  a mark, confirmed: checked work.
  PLAIN      no mark: a person's.
  MACH       a machine's unconfirmed work.
  NONE       no stamp changed.
  CLEARED    no mark left (a discard).
The classes:
  ADOPT    the assistant's own value (a gloss, a link, a node): adopted by
           the approver, the assistant's under "unverified" and in a job.
  EDIT     a change that replaces no value (a type, a root, an edge's
           place): the editor's edit stamp. "Approve as unverified" writes
           nothing, and a job restamps only unchecked machine work.
  VALUE    a person's change of a value carried by the plan (a respelling
           into a form or a segment): the editor's value edit stamp. Under
           "unverified" and in a job, only unchecked machine work is
           restamped (REV-PROVFIX S1).
  RESHAPE  a split or merge of a word or sentence: the reshape rule, which
           marks nothing on an unmarked token.
  CONFIRM  a confirmation, of nothing on a person's document.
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

C, CONFIRMED, PLAIN, MACH, NONE, CLEARED = 'contributed', 'confirmed', 'plain', 'machine', 'none', 'cleared'
# KEPT: what it writes holds the machine stamp it held (a job's reshape),
# and it need write nothing. REFUSED: the tool plans nothing (a confirm on a
# person's document). JOB_ID: an entry a job makes carries the job's id
# alone, which is how the job knows its drafts (REV-PROVFIX N2).
KEPT, REFUSED, JOB_ID = 'kept', 'refused', 'job id'
ADOPT, EDIT, VALUE, RESHAPE, CONFIRM = 'adopt', 'edit', 'value', 'reshape', 'confirm'
MODES = ('contributed', 'verified', 'human', 'unverified', 'machine', 'unverified reviewed')
JOB = 'job-sweep'

#: What each class writes, by document (machine or person) and by mode, in
#: the order of MODES. "unverified reviewed" is "Approve as unverified" by a
#: reviewed approver. "Approve as unverified" never confirms (ruled
#: 2026-12-11, REV-PROVFIX R2-M1): a reshape keeps a marked token's mark. A
#: confirm a reviewed approver makes is their contribution, as
#: ``Stamps.confirm`` and the editor say.
EXPECT = {
    (ADOPT, 'machine'): (C, CONFIRMED, PLAIN, MACH, MACH, MACH),
    (ADOPT, 'person'): (C, CONFIRMED, PLAIN, MACH, MACH, MACH),
    (EDIT, 'machine'): (C, CONFIRMED, CONFIRMED, MACH, MACH, MACH),
    (EDIT, 'person'): (C, PLAIN, PLAIN, PLAIN, PLAIN, PLAIN),
    (VALUE, 'machine'): (C, PLAIN, PLAIN, MACH, MACH, MACH),
    (VALUE, 'person'): (C, PLAIN, PLAIN, PLAIN, PLAIN, PLAIN),
    (RESHAPE, 'machine'): (C, CONFIRMED, CONFIRMED, KEPT, KEPT, KEPT),
    (RESHAPE, 'person'): (PLAIN,) * 6,
    (CONFIRM, 'machine'): (C, CONFIRMED, CONFIRMED, CONFIRMED, NONE, C),
    (CONFIRM, 'person'): (REFUSED,) * 6,
    **{(word, doc): (word,) * 6 for word in (NONE, CLEARED) for doc in ('machine', 'person')},
}
ANN = 'ann@x.com'
MACHINE = {'prov': 'inferred', 'provSource': 'service:test', 'provProb': 0.5}
STAMP_KEYS = ('prov', 'provSource', 'provConfirmed')

NO_ANNOTATION = 'writes no annotation'

# ---- the table ---------------------------------------------------------------
#
# (app, kind): {'tool': name, 'args': {...}, 'stamps': class}. ``expect``
# overrides EXPECT for one (mode, document), ``by_resource`` names the class
# of what the write makes of another resource on the side (a new edge).

TABLE = {
    # igt
    ('igt', 'add_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('igt', 'revise_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('igt', 'rewrite_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('igt', 'set_span'): {'tool': 'set_field', 'args': {'document': 'd1', 'refs': ['s1.w2'], 'field': 'Gloss',
                                                        'value': 'fish'}, 'stamps': ADOPT},
    ('igt', 'set_analysis'): {'tool': 'set_analysis', 'args': {
        'document': 'd1', 'ref': 's1.w2', 'morphemes': [{'form': 'ga'}, {'form': 'm', 'fields': {'Morph Gloss': 'PL'}}]},
        'stamps': ADOPT},
    # An orthography is a key of the word token, which is not stamped.
    ('igt', 'set_orthography'): {'tool': 'set_orthography', 'args': {
        'document': 'd1', 'refs': ['s1.w1'], 'orthography': 'ipa', 'value': 'aliði'},
        'stamps': NONE},
    # A respelling stamps the segment whose text it changes, as a Baseline
    # save does. A word whose forms make a chain keeps them (the tool says
    # so). One carried into a form is a set_morpheme_form op, as
    # respell_all's is, the second run of that row.
    ('igt', 'respell'): {'tool': 'respell', 'args': {'document': 'd1', 'ref': 's1.w1', 'new_text': 'Alide'},
                         'prepare': 'segments', 'stamps': VALUE},
    ('igt', 'link'): {'tool': 'link_entry', 'args': {'document': 'd1', 'refs': ['s1.w3'], 'entry_id': 'vi-gam'},
                      'stamps': ADOPT},
    ('igt', 'unlink'): {'tool': 'unlink_entry', 'args': {'document': 'd1', 'refs': ['s1.w1']},
                        'stamps': NONE},
    ('igt', 'link_phrase'): {'tool': 'link_phrase', 'args': {'document': 'd1', 'refs': ['s1.w2', 's1.w3'],
                                                             'entry_form': 'gam#2'}, 'stamps': ADOPT},
    # An entry carries no mark, as the lexicon editor's and the import's
    # carry none (owner's ruling, 2026-12-11). A link to it carries its own.
    ('igt', 'create_entry'): {'tool': 'create_entry', 'args': {'form': 'ka-', 'type': 'prefix'},
                              'stamps': CLEARED,
                              'expect': {('machine', 'machine'): JOB_ID, ('machine', 'person'): JOB_ID}},
    ('igt', 'set_entry_field'): {'tool': 'set_entry_field', 'args': {'entry_form': 'Ali', 'field': 'gloss',
                                                                     'value': 'plan'},
                                 'stamps': NONE},
    # An entry's own keys (here the order of two homographs): never a stamp.
    ('igt', 'set_entry_metadata'): {'tool': 'senses', 'args': {'action': 'order_homographs', 'entry_form': 'gam#1',
                                                               'order': ['gam#2', 'gam#1']},
                                    'stamps': NONE},
    ('igt', 'set_doc_metadata'): {'tool': 'set_document_metadata', 'args': {'document': 'd1', 'field': 'Date',
                                                                            'value': '2021'},
                                  'stamps': NONE},
    ('igt', 'create_document'): {'tool': 'create_document', 'args': {'name': 'Text 2', 'text': 'Gam akuna.'},
                                 'stamps': NONE},
    ('igt', 'merge_entries'): {'tool': 'merge_entries', 'args': {'keep_form': 'gam#1', 'remove_form': 'gam#2'},
                               'stamps': NONE},
    ('igt', 'delete_entry'): {'tool': 'delete_entry', 'args': {'entry_id': 'vi-gam2'},
                              'stamps': NONE},
    ('igt', 'rename_entry'): {'tool': 'rename_entry', 'args': {'entry_id': 'vi-erg', 'new_form': '-du'},
                              'stamps': NONE},
    ('igt', 'rename_document'): {'tool': 'rename_document', 'args': {'document': 'd1', 'new_name': 'T'},
                                 'stamps': NONE},
    ('igt', 'confirm'): {'tool': 'confirm', 'args': {'document': 'd1', 'refs': ['s1.w2']},
                         'stamps': CONFIRM},
    # Nothing on a person's document is a machine's to discard.
    ('igt', 'discard_analysis'): {'tool': 'discard_analysis', 'args': {'document': 'd1', 'refs': ['s1.w1']},
                                  'stamps': CLEARED, 'expect': {(m, 'person'): REFUSED for m in MODES}},
    ('igt', 'set_morpheme_form'): {'tool': 'set_morpheme', 'args': {'document': 'd1', 'ref': 's1.w1.m2', 'form': 'de'},
                                   'stamps': ADOPT,
                                   # A respelling carried into the forms (PROVAUDIT A4).
                                   'also': {'tool': 'respell_all', 'args': {'pattern': 'di', 'replacement': 'de'},
                                            'setup': 'text server', 'stamps': VALUE}},
    ('igt', 'set_morph_type'): {'tool': 'set_morpheme', 'args': {'document': 'd1', 'ref': 's2.w1.m2', 'type': 'suffix'},
                                'stamps': EDIT},
    ('igt', 'split_word'): {'tool': 'split_word', 'args': {'document': 'd1', 'ref': 's1.w2', 'at': 'ga'},
                            'stamps': RESHAPE},
    ('igt', 'merge_words'): {'tool': 'merge_words', 'args': {'document': 'd1', 'refs': ['s1.w2', 's1.w3']},
                             'stamps': RESHAPE},
    ('igt', 'delete_word'): {'tool': 'delete_word', 'args': {'document': 'd1', 'refs': ['s1.w2']},
                             'stamps': NONE},
    ('igt', 'split_sentence'): {'tool': 'split_sentence', 'args': {'document': 'd1', 'ref': 's1', 'before_word': 2},
                                'stamps': RESHAPE},
    ('igt', 'merge_sentences'): {'tool': 'merge_sentences', 'args': {'document': 'd1', 'ref': 's2'},
                                 'stamps': RESHAPE},
    ('igt', 'delete_sentence'): {'tool': 'delete_sentence', 'args': {'document': 'd1', 'refs': ['s2']},
                                 'stamps': NONE},
    ('igt', 'edit_text'): {'tool': 'append_text', 'args': {'document': 'd1', 'text': 'Gam ar.'}, 'setup': 'text server',
                           'stamps': NONE},
    # A sentence link is a person's, a contributor's included: never stamped.
    ('igt', 'link_sentences'): {'tool': 'sentence_links', 'args': {
        'action': 'link', 'document': 'd1', 'sentence': 's2', 'other': 's1', 'label': 'paraphrase of'},
        'prepare': 'link layers', 'stamps': NONE},
    ('igt', 'relabel_sentence_link'): {'tool': 'sentence_links', 'args': {
        'action': 'relabel', 'document': 'd1', 'sentence': 's2', 'other': 's1', 'label': 'ungrammatical form of'},
        'prepare': 'a sentence link', 'stamps': NONE},
    ('igt', 'unlink_sentences'): {'tool': 'sentence_links', 'args': {
        'action': 'unlink', 'document': 'd1', 'sentence': 's2', 'other': 's1'},
        'prepare': 'a sentence link', 'stamps': NONE},
    ('igt', 'add_comment'): {'exempt': f'{NO_ANNOTATION}: a comment'},
    # Its document is made as it applies: its translations and links are
    # stamped, each mode, in test_make_examples.py.
    ('igt', 'make_examples'): {'exempt': 'needs a real server, see test_make_examples.py'},
    ('igt', 'restore_document'): {'exempt': f'{NO_ANNOTATION}: core restores the document as it was'},
    ('igt', 'keep'): {'exempt': f'{NO_ANNOTATION}: the card keeps a change as stored'},

    # ud
    ('ud', 'add_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('ud', 'revise_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('ud', 'rewrite_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('ud', 'set_span'): {'tool': 'set_field', 'args': {'document': 'Viaje', 'refs': ['s1.w1'], 'field': 'upos',
                                                       'value': 'AUX'}, 'stamps': ADOPT},
    ('ud', 'set_head'): {'tool': 'set_head', 'args': {'document': 'Viaje', 'ref': 's1.w3', 'head': 1, 'deprel': 'obl'},
                         'stamps': ADOPT},
    ('ud', 'del_relation'): {'tool': 'del_relation', 'args': {'document': 'Viaje', 'refs': ['s1.w2']},
                             'stamps': NONE},
    ('ud', 'confirm'): {'tool': 'confirm', 'args': {'document': 'Viaje', 'refs': ['s1.w1']},
                        'stamps': CONFIRM},
    ('ud', 'run_parse'): {'exempt': 'a machine run the parser service makes, under its own stamp'},
    # The words set_words and split_token make carry no mark, as the
    # editor's carry none (owner's ruling, 2026-12-11). Each new word's lemma
    # is the form's rule value.
    ('ud', 'set_words'): {'tool': 'set_words', 'args': {'document': 'Viaje', 'ref': 's2.w1', 'forms': ['co', 'rre']},
                          'rules': ['rule:lemma-from-form'],
                          'stamps': ADOPT},
    ('ud', 'split_token'): {'tool': 'split_token', 'args': {'document': 'Viaje', 'ref': 's1.w1', 'parts': ['Va', 'mos']},
                            'rules': ['rule:lemma-from-form'],
                            # The surface token split is a reshape.
                            'stamps': RESHAPE, 'by_resource': {'spans': ADOPT, 'relations': ADOPT}},
    ('ud', 'split_sentence'): {'tool': 'split_sentence', 'args': {'document': 'Viaje', 'ref': 's1.w2'},
                               'stamps': RESHAPE},
    ('ud', 'merge_sentences'): {'tool': 'merge_sentences', 'args': {'document': 'Viaje', 'ref': 's2'},
                                'stamps': RESHAPE},
    ('ud', 'restore_document'): {'exempt': f'{NO_ANNOTATION}: core restores the document as it was'},
    ('ud', 'set_deprel'): {'tool': 'replace_in_field', 'args': {'field': 'deprel', 'pattern': 'obl',
                                                                'replacement': 'nmod'},
                           'setup': 'deprel engine', 'stamps': ADOPT},
    ('ud', 'add_comment'): {'exempt': f'{NO_ANNOTATION}: a comment'},
    ('ud', 'keep'): {'exempt': f'{NO_ANNOTATION}: the card keeps a change as stored'},

    # umr
    ('umr', 'add_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('umr', 'revise_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('umr', 'rewrite_guideline'): {'exempt': f'{NO_ANNOTATION}: a guideline'},
    ('umr', 'delete_node'): {'tool': 'apply_penman', 'args': {'document': 'Story', 'sentence': 2, 'text': '(s2r / run-01)'},
                             'stamps': NONE},
    ('umr', 'delete_edge'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1, 'text': '(s1b / bark-01 :aspect performance\n    :ARG1 (s1d / dog :refer-number singular))'},
        # The dog moves from :ARG0 to :ARG1: the old edge is deleted with no
        # stamp, and the new one is the writer's.
        'stamps': ADOPT},
    ('umr', 'delete_triple'): {'tool': 'delete_triple', 'args': {'document': 'Story', 'a': 's2t', 'rel': ':same-entity',
                                                                 'b': 's1d'}, 'stamps': NONE},
    ('umr', 'set_concept'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1,
        'text': '(s1b / bark-02 :aspect performance\n    :ARG0 (s1d / dog :refer-number singular))'},
        'stamps': ADOPT},
    ('umr', 'set_attrs'): {'tool': 'set_attributes', 'args': {'document': 'Story', 'sentence': 1, 'var': 's1d',
                                                              'line': ':refer-number plural'},
                           'stamps': EDIT},
    # A rename, a root mark and an edge's move stamp as the canvas does: the
    # editor's edit stamp (PROVFIX, after A2).
    ('umr', 'rename_node'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1,
        'text': '(s1b / bark-01 :aspect performance\n    :ARG0 (s1g / dog :refer-number singular))'},
        'stamps': EDIT},
    ('umr', 'set_root'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1,
        'text': '(s1d / dog :refer-number singular\n    :ARG0-of (s1b / bark-01 :aspect performance))'},
        # The edge turned round is a new one, the assistant's.
        'stamps': EDIT, 'by_resource': {'relations': ADOPT}},
    ('umr', 'unset_root'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1,
        'text': '(s1d / dog :refer-number singular\n    :ARG0-of (s1b / bark-01 :aspect performance))'},
        # The edge turned round is a new one, the assistant's.
        'stamps': EDIT, 'by_resource': {'relations': ADOPT}},
    ('umr', 'set_edge_order'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1,
        'text': '(s1b / bark-01 :aspect performance\n    :ARG1 (s1x / thing)\n    :ARG0 (s1d / dog :refer-number singular))', 'reorder': True},
        'prepare': 'second child', 'stamps': EDIT},
    ('umr', 'create_node'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 2, 'text': '(s2r / run-01\n    :ARG0 (s2t / thing)\n    :direction (s2a / away))'},
        'stamps': ADOPT},
    ('umr', 'create_edge'): {'tool': 'apply_penman', 'args': {
        'document': 'Story', 'sentence': 1,
        'text': '(s1b / bark-01 :aspect performance\n    :ARG0 (s1d / dog :refer-number singular)\n    :manner s1d)'},
        'stamps': ADOPT},
    ('umr', 'create_triple'): {'tool': 'add_triple', 'args': {'document': 'Story', 'a': 'author', 'rel': ':before',
                                                              'b': 'document-creation-time', 'sentence': 2},
                               'stamps': ADOPT},
    # A sentence record is no one's annotation: deleting the node a
    # relation held by name points at takes it from the record, unstamped.
    ('umr', 'set_record'): {'tool': 'apply_penman', 'args': {'document': 'Story', 'sentence': 1,
                                                             'text': '(s1b / bark-01 :aspect performance)'},
                            'prepare': 'kept graph', 'stamps': NONE},
}

# ---- the apps ----------------------------------------------------------------


def _stamp_all(raw, person=False):
    """Every entity of ``raw`` machine-made, or with ``person`` a person's
    (no provenance key at all)."""
    if person:
        return _strip_all(raw)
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


def _strip_all(raw):
    def strip(md):
        return {k: v for k, v in (md or {}).items() if k not in PROVENANCE_KEYS}
    for tl in raw.get('text_layers') or []:
        for layer in tl.get('token_layers') or []:
            for t in layer.get('tokens') or []:
                t['metadata'] = strip(t.get('metadata'))
            for sl in layer.get('span_layers') or []:
                for x in sl.get('spans') or []:
                    x['metadata'] = strip(x.get('metadata'))
                for rl in sl.get('relation_layers') or []:
                    for r in rl.get('relations') or []:
                        r['metadata'] = strip(r.get('metadata'))
            for v in layer.get('vocabs') or []:
                for link in v.get('vocab_links') or []:
                    link['metadata'] = strip(link.get('metadata'))
    return raw


def _with_link_layers(project, doc):
    """The project's sentence-link layers, with no link yet (test_sentence_links.py)."""
    from test_sentence_links import ENDS, LINKS, linked_project
    sent = next(t for t in doc['text_layers'][0]['token_layers'] if t['id'] == igt_fx.SENT_LAYER)
    sent['span_layers'].append({'id': ENDS, 'spans': [], 'relation_layers': [{'id': LINKS, 'relations': []}]})
    return linked_project(), doc


def _with_segments(project, doc):
    """The time-alignment layer of test_time_alignment.py: three segments."""
    from test_time_alignment import _aligned
    return _aligned()


def _with_a_link(project, doc):
    """s2 linked to s1 as a paraphrase (test_sentence_links.py)."""
    from test_sentence_links import linked_document, linked_project
    return linked_project(), linked_document()


def _with_kept_graph(project, doc):
    """Sentence 2's graph kept as text, a relation to s1d held by name on
    its record (test_umr_held.py)."""
    from test_umr_held import _kept
    return project, _kept()


PREPARE = {'link layers': _with_link_layers, 'segments': _with_segments, 'a sentence link': _with_a_link,
           'kept graph': _with_kept_graph}


def _text_server(ws):
    from test_shape import _TextServer
    _TextServer(ws.client)


def _deprel_engine(ws):
    from test_ud_tools import _engine_rows
    _engine_rows(ws, [('r-3', 'obl', 'ud1', None)])


#: What a row needs of the workspace before its tool runs: a server that
#: applies a text edit (test_shape.py), a query engine (test_ud_tools.py).
SETUP = {'text server': _text_server, 'deprel engine': _deprel_engine}


def _igt(row, person):
    project, doc = igt_fx.project_raw(), igt_fx.document_raw()
    if row.get('prepare'):
        project, doc = PREPARE[row['prepare']](project, doc)
    client = igt_fx.FakeClient(project=project, documents={'d1': _stamp_all(doc, person)})
    return client, igt_fx.fake_ws(client), igt_call, igt_plan


def _ud(row, person):
    client = ud_fx.FakeClient(documents={'ud1': _stamp_all(ud_fx.document_raw(), person)})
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


def _umr(row, person):
    project, doc = umr_fx.project_raw(), umr_fx.document_raw()
    if row.get('prepare'):
        project, doc = PREPARE[row['prepare']](project, doc)
    client = umr_fx.FakeClient(project=project, documents={'umr1': _stamp_all(doc, person)})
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


def _judge(before, held, role_of, touched, deleted, made, split_from, expect_of, row):
    problems = []
    written = [k for k in touched if k not in deleted]
    for key in written:
        expected = expect_of(key[0])
        role, was = role_of.get(key), before.get(key, (None, {}))[1]
        md = held[key]
        if role in SUBSTRATE:
            if key in made and key not in split_from:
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
        if expected == JOB_ID and not (md.get('provDetail') == {'job': JOB}
                                       and not any(md.get(k) is not None for k in STAMP_KEYS)):
            problems.append(f"{key}: {md}, not the job's id alone")
        if expected == KEPT and state != 'machine':
            problems.append(f"{key}: {shown}, not the machine's it held")
        if expected == CONFIRMED and state != 'verified':
            problems.append(f'{key}: {shown}, not confirmed')
        if expected == PLAIN and any(md.get(k) is not None for k in PROVENANCE_KEYS):
            problems.append(f"{key}: {shown}, not a person's")
        if expected == MACH and state != 'machine':
            problems.append(f"{key}: {shown}, not a machine's")
        if expected == CLEARED and any(md.get(k) is not None for k in PROVENANCE_KEYS):
            problems.append(f'{key}: {shown} left marked by a discard')
        if expected == NONE and shown != _stamp(was):
            problems.append(f'{key}: stamped {shown} by a kind that stamps nothing')
    if expect_of(None) in (C, CONFIRMED, MACH) and not written:
        problems.append('wrote no entity')
    return problems


def _expected(row, mode, doc, resource=None):
    over = (row.get('expect') or {}).get((mode, doc))
    if over and resource is None or over and resource not in (row.get('by_resource') or {}):
        return over
    stamps = (row.get('by_resource') or {}).get(resource, row['stamps'])
    return EXPECT[(stamps, doc)][MODES.index(mode)]


def _sweep(app, kind, row, mode, doc='machine'):
    client, ws, call, plan = APPS[app](row, doc == 'person')
    if row.get('setup'):
        SETUP[row['setup']](ws)
    out = call(ws, row['tool'], row['args'])
    if _expected(row, mode, doc) == REFUSED:
        assert not out.startswith('Planned') and not ws.ops, out
        return []
    assert out.startswith('Planned') and ws.ops, out
    ops = ws.plan_payload()['ops']
    # A corpus-wide change is planned as one scope op, which approval
    # expands into the row's kind.
    kinds = {o['kind'] for o in ops}
    assert kind.split(' ')[0] in kinds or any(k.endswith('_scope') for k in kinds), (kind, kinds)
    before, roles = _entities(client)
    start = len(client.calls)
    plan.execute_plan(client, ops, source=f'service:{app}:assist:x', label='Assistant: sweep', project=ws.project,
                      stamp_mode=mode.split(' ')[0],
                      contributor=ANN if mode in ('contributed', 'unverified reviewed') else None,
                      detail={'job': JOB} if mode == 'machine' else None)
    return _judge(before, *_ledger(before, roles, client.calls[start:]),
                  expect_of=lambda resource: _expected(row, mode, doc, resource), row=row)


def test_the_table_has_a_row_for_every_kind_and_every_handler_runs_one():
    regs = {'igt': igt_plan.KIND, 'ud': ud_plan.KIND, 'umr': umr_plan.KIND}
    kinds = {(app, name) for app, reg in regs.items() for name, k in reg.items() if k.apply}
    assert set(TABLE) == kinds
    for app, mod in (('igt', igt_plan), ('ud', ud_plan), ('umr', umr_plan)):
        handlers = {n for n in dir(mod) if n.startswith('_apply_') and callable(getattr(mod, n))}
        assert handlers <= {k.apply.__name__ for k in regs[app].values() if k.apply}, app


RUN = [(app, kind, row) for (app, kind), row in TABLE.items() if not row.get('exempt')]
RUN += [(app, f'{kind} (2)', {**row, **row['also']}) for app, kind, row in list(RUN) if row.get('also')]


CASES = [(app, kind, row, mode, doc) for app, kind, row in RUN for doc in ('machine', 'person') for mode in MODES]


@pytest.mark.parametrize('app,kind,row,mode,doc', CASES, ids=[f'{a}:{k}:{m}:{d}' for a, k, _, m, d in CASES])
def test_an_approval(app, kind, row, mode, doc):
    assert _sweep(app, kind, row, mode, doc) == []
