"""apply_penman: what the diff plans, and what an approval writes.

The diff rule is the app's own (``UmrDocument.planPenman``): nodes are matched
BY VARIABLE and relations BY ROLE AND TARGET. Each case below is one of the
five edits that rule has to tell apart, first as plan ops and then as the
writes the executor makes against the fake client.
"""

import pytest
from plaid_client import apply_metadata_ops

from umr_fixtures import SENTENCE_1_PENMAN, document_raw, umr_client, umr_ws

from plaid_agent.umr.diff import plan_penman
from plaid_agent.umr.plan import execute_plan
from plaid_agent.umr.toolkit import call_tool


@pytest.fixture
def client():
    return umr_client()


@pytest.fixture
def ws(client):
    return umr_ws(client)


def diff_for(ws, text, sentence=1):
    doc = ws.doc('Story')
    return plan_penman(doc, doc.sentences[sentence - 1], text, ws.project)


def kinds(diff):
    return sorted(op['kind'] for op in diff.ops)


def applied(client, ws, plan=None):
    """Approve what the workspace has planned and hand back the writes."""
    payload = plan or ws.plan_payload()
    execute_plan(client, payload['ops'], source='test', label='Assistant: test',
                 project=ws.project, stamp_mode='verified', contributor=None)
    return client.writes


def landed(client, ws, span_id):
    """A span's metadata once every patch the log holds for it has landed, in
    order, over what the fixture stored."""
    meta = ws.doc('Story').nodes_by_id[span_id].metadata
    for patched, ops in client.patches('spans'):
        if patched == span_id:
            meta = apply_metadata_ops(meta, ops)
    return meta


# --- the five edits ------------------------------------------------------------

def test_the_stored_graph_written_back_plans_nothing(ws):
    """The property the other four rest on: a text the model did not change
    must not become a plan. Without it every edit would look like a rewrite."""
    assert diff_for(ws, SENTENCE_1_PENMAN).ops == []


def test_a_new_node_is_a_create_and_the_edge_that_reaches_it(ws):
    text = SENTENCE_1_PENMAN.replace('    :aspect performance)',
                                     '    :place (s1y / yard)\n    :aspect performance)')
    diff = diff_for(ws, text)
    assert kinds(diff) == ['create_edge', 'create_node']
    create = next(op for op in diff.ops if op['kind'] == 'create_node')
    assert (create['var'], create['concept']) == ('s1y', 'yard')
    # Aligned to no word: the anchor stands over the WHOLE sentence until
    # somebody anchors it on the canvas, so an edit to the text around it
    # resizes the anchor rather than deleting the node, and the sentence it
    # records is what says it is aligned to nothing.
    s1 = ws.doc('Story').sentences[0]
    assert (create['begin'], create['end']) == (s1.begin, s1.end)
    assert create['sentence_id'] == s1.id
    edge = next(op for op in diff.ops if op['kind'] == 'create_edge')
    assert (edge['source_var'], edge['role'], edge['target_var']) == ('s1b', ':place', 's1y')
    # The source exists, so the executor needs no id for it; the target does
    # not, and is left for the pass that mints it.
    assert edge['source_span_id'] == 'mc-b'
    assert 'target_span_id' not in edge


def test_a_concept_change_keeps_the_node(ws):
    diff = diff_for(ws, SENTENCE_1_PENMAN.replace('bark-01', 'bark-02'))
    assert kinds(diff) == ['set_concept']
    assert diff.ops[0]['span_id'] == 'mc-b'
    assert diff.ops[0]['concept'] == 'bark-02'


def test_an_attribute_change_rewrites_the_whole_attribute_set(ws):
    diff = diff_for(ws, SENTENCE_1_PENMAN.replace('singular', 'plural'))
    assert kinds(diff) == ['set_attrs']
    op = diff.ops[0]
    assert [(a['rel'], a['value']) for a in op['attrs']] == [(':refer-number', 'plural')]
    # The op carries only the key it changes, so the rest of the namespace
    # (the variable) is never restated.
    assert op['umr_set'] == {'attrs': op['attrs']}


def test_a_dropped_edge_deletes_the_relation_and_the_node_it_orphaned(ws):
    """The text is the root's graph, so a node the text no longer writes is
    gone with its relation. The relation delete is dropped: the server's
    cascade takes it with the node, and a second delete would be a 404."""
    diff = diff_for(ws, '(s1b / bark-01\n    :aspect performance)')
    assert kinds(diff) == ['delete_node']
    assert diff.ops[0]['token_ids'] == ['mn-2']


def test_a_re_root_moves_the_mark_off_the_old_root(ws):
    text = ('(s1y / yard\n    :place (s1b / bark-01\n        :ARG0 (s1d / dog\n'
            '            :refer-number singular)\n        :aspect performance))')
    diff = diff_for(ws, text)
    assert kinds(diff) == ['create_edge', 'create_node', 'unset_root']
    off = next(op for op in diff.ops if op['kind'] == 'unset_root')
    assert off['span_id'] == 'mc-b'
    assert off['umr_unset'] == ('root',)
    # The new root is created with the mark on it rather than patched after.
    create = next(op for op in diff.ops if op['kind'] == 'create_node')
    assert create['root'] is True


def test_a_fragment_the_root_does_not_reach_is_left_alone(ws):
    """Only what the root reaches is the text's to delete."""
    doc = ws.doc('Story')
    # s2t hangs off s2r, so writing s2r alone drops it. A node in ANOTHER
    # sentence is never reached at all.
    diff = plan_penman(doc, doc.sentences[1], '(s2r / run-01)', ws.project)
    assert kinds(diff) == ['delete_node']
    assert diff.ops[0]['var'] == 's2t'


def test_a_text_that_does_not_parse_plans_nothing_and_says_why(ws):
    diff = diff_for(ws, '(s1b / bark-01 :ARG0')
    assert diff.ops == []
    assert diff.errors and 'line 1' in diff.errors[0]


# --- the same five, as writes ----------------------------------------------------

def test_a_created_node_is_written_with_its_span_and_its_relation_in_one_batch(client, ws):
    text = SENTENCE_1_PENMAN.replace('    :aspect performance)',
                                     '    :place (s1y / yard)\n    :aspect performance)')
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1, 'text': text})
    log = applied(client, ws)
    assert [kind for kind, _ in log] == ['tokens.bulk_create', 'spans.create', 'relations.create']
    # The anchor, its span and the relation in one batch, each naming the
    # one before it by the id it is made under, so the plan is written whole
    # or not at all.
    assert [len(b) for b in client.batches] == [3]
    # The anchor covers the whole sentence, not a point at its start: core
    # deletes a zero-width token a text edit spans, and the node would go
    # with it (c6313696).
    s1 = ws.doc('Story').sentences[0]
    [[token]] = client.payloads('tokens.bulk_create')
    assert (token['begin'], token['end']) == (s1.begin, s1.end)
    [span] = [p['args'] for p in client.payloads('spans.create')]
    assert span[0] == 'm-concept' and span[2] == 'yard'
    assert span[1] == [token['id']]   # the token made beside it
    # Unaligned, so it records its sentence.
    assert span[3]['umr'] == {
        'var': 's1y', 'attrs': [], 'sentence': ws.doc('Story').sentences[0].id}
    [relation] = [p['args'] for p in client.payloads('relations.create')]
    [made] = client.payloads('spans.create')
    assert relation[:4] == ('m-rel', 'mc-b', made['kwargs']['id'], ':place')   # the span made beside it


def test_a_concept_change_is_one_span_update_carrying_the_approval_stamp(client, ws):
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1,
                                   'text': SENTENCE_1_PENMAN.replace('bark-01', 'bark-02')})
    log = applied(client, ws)
    assert client.updates('spans') == [('mc-b', 'bark-02')]
    [(_, ops)] = client.patches('spans')
    stamp = apply_metadata_ops({}, ops)
    assert stamp['provConfirmed'] is True and stamp['provSource'] == 'test'


def _with_entry():
    """The fixture with s1d (dog) picked from a vocabulary entry."""
    doc = document_raw()
    for tk in doc['text_layers'][0]['token_layers']:
        for sl in tk.get('span_layers') or []:
            for sp in sl.get('spans') or []:
                if sp['id'] == 'mc-d':
                    sp['metadata']['umr'].update({'entry': 'entry-dog', 'entryVocab': 'vocab-1'})
    return doc


def test_a_concept_typed_over_forgets_the_entry_it_was_picked_from():
    """As the app's applyPenman does (entryRecord(null)): kept, the entry
    check called the node's own concept a change of the entry, and its menu
    offered to put the entry's concept back over the approved one."""
    client = umr_client(documents={'umr1': _with_entry()})
    ws = umr_ws(client)
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1,
                                   'text': SENTENCE_1_PENMAN.replace('/ dog', '/ cat')})
    applied(client, ws)
    assert client.updates('spans') == [('mc-d', 'cat')]
    meta = landed(client, ws, 'mc-d')
    assert 'entry' not in meta['umr'] and 'entryVocab' not in meta['umr']
    assert meta['umr']['var'] == 's1d' and meta['provSource'] == 'test'
    # A node that names no entry is sent no delete for one.
    client = umr_client()
    ws = umr_ws(client)
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1,
                                   'text': SENTENCE_1_PENMAN.replace('/ dog', '/ cat')})
    applied(client, ws)
    [(_, ops)] = client.patches('spans')
    assert not [o for o in ops if o['op'] == 'delete' and o['path'][0] == 'umr']


def test_an_attribute_change_sets_the_attributes_alone(client, ws):
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1,
                                   'text': SENTENCE_1_PENMAN.replace('singular', 'plural')})
    applied(client, ws)
    [(patched, ops)] = client.patches('spans')
    assert patched == 'mc-d'
    attrs = [{'rel': ':refer-number', 'value': 'plural', 'order': 0}]
    assert [o for o in ops if o['path'][0] == 'umr'] == [
        {'op': 'set', 'path': ['umr', 'attrs'], 'value': attrs}]
    assert landed(client, ws, 'mc-d')['umr'] == {'var': 's1d', 'attrs': attrs}


def _with_self_loop():
    """The fixture with a `:quote` edge from s2t to itself."""
    from umr_fixtures import document_raw
    raw = document_raw()
    layer = raw['text_layers'][0]['token_layers'][2]['span_layers'][0]
    layer['relation_layers'][0]['relations'].append(
        {'id': 'mr-3', 'source': 'mc-t', 'target': 'mc-t', 'value': ':quote',
         'metadata': {'umr': {'order': 1}}})
    return umr_client(documents={'umr1': raw})


@pytest.mark.parametrize('loop', [False, True])
def test_a_variable_typed_over_is_renamed_in_place(loop):
    """One variable typed over, plainly the same node, is a rename as Text mode
    reads it (``_rename_in``): the new name written on the node itself. Its
    anchor over "It", its edges (the one to itself too) and its coreference
    triple all stay. It was a delete and a create: the anchor went, the new
    node stood over the whole sentence and the triple was lost."""
    client = _with_self_loop() if loop else umr_client()
    ws = umr_ws(client)
    text = ('(s2r / run-01\n    :ARG0 (s2x / thing\n        :quote s2x))' if loop
            else '(s2r / run-01\n    :ARG0 (s2x / thing))')
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 2, 'text': text})
    assert [(op['kind'], op['span_id'], op['var']) for op in ws.ops] == [
        ('rename_node', 'mc-t', 's2x')]
    # One write: the new name on the node, with the approval stamp. No token,
    # span or relation is deleted or made.
    [(name, [update])] = applied(client, ws)
    assert name == 'spans.bulk_update' and update['id'] == 'mc-t'
    assert {'op': 'set', 'path': ['umr', 'var'], 'value': 's2x'} in update['metadata']
    assert landed(client, ws, 'mc-t')['umr'] == {'var': 's2x', 'attrs': []}


def test_a_dropped_node_is_written_as_deleting_its_anchor_tokens(client, ws):
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1,
                                   'text': '(s1b / bark-01\n    :aspect performance)'})
    log = applied(client, ws)
    assert log == [('tokens.bulk_delete', ['mn-2'])]


def test_a_node_delete_declares_its_cascade_and_the_row_counts_the_triples(ws):
    """Deleting the anchor tokens takes the concept span, the edges on it and
    the document-level triples on it. The row said only "remove (s1d / dog)",
    and a coreference chain went with it that nobody approving could see."""
    diff = diff_for(ws, '(s1b / bark-01\n    :aspect performance)')
    op = next(o for o in diff.ops if o['kind'] == 'delete_node')
    # mr-1 is the :ARG0 edge into the node, md-1 the coreference triple.
    assert op['relation_ids'] == ['md-1', 'mr-1']
    assert op['label'] == 'remove (s1d / dog) and 1 document-level relation'


def test_a_re_root_takes_the_mark_off_before_the_new_root_wears_one(client, ws):
    text = ('(s1y / yard\n    :place (s1b / bark-01\n        :ARG0 (s1d / dog\n'
            '            :refer-number singular)\n        :aspect performance))')
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1, 'text': text})
    applied(client, ws)
    [(patched, ops)] = client.patches('spans')
    assert patched == 'mc-b' and {'op': 'delete', 'path': ['umr', 'root']} in ops
    assert 'root' not in landed(client, ws, 'mc-b')['umr']
    [on] = client.payloads('spans.create')
    assert on['args'][3]['umr']['root'] is True
    # The mark comes off in the same batch that puts it on, so no two nodes
    # wear it, whichever way a failure falls.
    kinds = [kind for kind, _ in client.batches[0]]
    assert 'spans.create' in kinds and kinds[-1] == 'spans.bulk_update'


def test_a_node_re_rooted_and_re_attributed_at_once_keeps_both(client, ws):
    """One plan, two ops on one node. Each was built from the node as it was
    BEFORE the plan ran, so an attribute write that restated the namespace
    dropped the root mark the root op had just put on, and a node came out of
    its own re-root not being the root. Each now sets only its own key."""
    text = ('(s1d / dog\n    :refer-number plural\n'
            '    :ARG0-of (s1b / bark-01\n        :aspect performance))')
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1, 'text': text})
    kinds_on_d = sorted(op['kind'] for op in ws.ops if op.get('span_id') == 'mc-d')
    assert kinds_on_d == ['set_attrs', 'set_root']
    applied(client, ws)
    assert 'mc-d' in [patched for patched, _ in client.patches('spans')], 'the node was never patched'
    umr = landed(client, ws, 'mc-d')['umr']
    assert umr['root'] is True and umr['var'] == 's1d'
    assert [(a['rel'], a['value']) for a in umr['attrs']] == [(':refer-number', 'plural')]


def test_the_same_sentence_cannot_be_rewritten_twice_in_one_plan(ws):
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1,
                                   'text': SENTENCE_1_PENMAN.replace('bark-01', 'bark-02')})
    out = call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1,
                                         'text': SENTENCE_1_PENMAN.replace('bark-01', 'bark-03')})
    assert 'already replaces the graph of s1' in out
    assert len(ws.ops) == 1


def test_a_plan_built_some_other_way_still_refuses_two_changes_to_one_graph(ws):
    """The backstop under the tools, for both shapes of the pair: two
    replacements, and a replacement beside a single change to one of that
    sentence's nodes."""
    from plaid_agent.umr.plan import validate_ops
    replacement = {'kind': 'set_concept', 'document_id': 'umr1', 'sentence': 1,
                   'span_id': 'mc-b', 'concept': 'bark-02', 'staging': 'a',
                   'graph_of': 'umr1:1', 'label': 'x'}
    attrs = {'kind': 'set_attrs', 'document_id': 'umr1', 'sentence': 1, 'span_id': 'mc-d',
             'staging': 'b', 'umr_set': {'attrs': []}, 'label': 'y'}
    with pytest.raises(ValueError) as e:
        validate_ops([replacement, attrs])
    assert 'two separate changes to one sentence graph' in str(e.value)
    # Each on its own, and both from ONE call, are fine.
    validate_ops([replacement])
    validate_ops([replacement, {**attrs, 'staging': 'a'}])


# --- child order ---------------------------------------------------------------

def test_a_graph_written_back_in_another_order_plans_nothing(ws):
    """PENMAN order is kept for export and the canvas draws by anchor, so a
    model re-serializing the graph with its roles in another order changes
    nothing. It used to stage "moves to position 2" rows nobody asked for."""
    text = ('(s1b / bark-01\n    :aspect performance\n    :ARG0 (s1d / dog\n'
            '        :refer-number singular))')
    assert diff_for(ws, text).ops == []


def test_a_new_child_goes_after_the_rest_and_moves_nothing(ws):
    """A new attribute or relation written first used to renumber every child
    after it, one "relation order" row each."""
    b = ws.doc('Story').nodes_by_id['mc-b']
    tail = max([e.order for e in b.out] + [a.get('order') or 0 for a in b.attrs]) + 1
    text = ('(s1b / bark-01\n    :polarity -\n    :place (s1y / yard)\n    :ARG0 (s1d / dog\n'
            '        :refer-number singular)\n    :aspect performance)')
    diff = diff_for(ws, text)
    assert kinds(diff) == ['create_edge', 'create_node', 'set_attrs']
    attrs = next(op for op in diff.ops if op['kind'] == 'set_attrs')['attrs']
    kept = next(a['order'] for a in b.attrs if a['rel'] == ':aspect')
    assert attrs == [{'rel': ':aspect', 'value': 'performance', 'order': kept},
                     {'rel': ':polarity', 'value': '-', 'order': tail}]
    edge = next(op for op in diff.ops if op['kind'] == 'create_edge')
    assert edge['order'] == tail + 1


def test_reorder_applies_the_texts_order_when_asked(ws):
    text = ('(s1b / bark-01\n    :aspect performance\n    :ARG0 (s1d / dog\n'
            '        :refer-number singular))')
    out = call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1, 'text': text})
    assert out.startswith('Nothing to change')
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1, 'text': text, 'reorder': True})
    assert sorted(op['kind'] for op in ws.ops) == ['set_attrs', 'set_edge_order']
    order = next(op for op in ws.ops if op['kind'] == 'set_edge_order')
    assert order['order'] == 1 and 'moves to position 2' in order['label']


def _drafted(*ids):
    """The fixture with the spans and relations named drafted by a machine."""
    raw = document_raw()
    for layer in raw['text_layers'][0]['token_layers']:
        for sl in layer.get('span_layers') or []:
            for e in [*sl.get('spans', []), *(r for rl in sl.get('relation_layers') or [] for r in rl['relations'])]:
                if e['id'] in ids:
                    e['metadata'] = {**(e.get('metadata') or {}), **DRAFTED}
    return umr_client(documents={'umr1': raw})


DRAFTED = {'prov': 'inferred', 'provSource': 'service:umr-draft'}


def test_a_moved_edge_carries_the_approvals_stamp_and_a_renumbered_one_none():
    """As the app's applyPenman stamps an edge whose place among the kept
    children changed (``movedChild``) with the edit stamp and leaves a pure
    renumber unstamped, so an untouched machine edge stays unverified. The
    move was written as umr.order alone, and a Draft with Overwrite could
    redraft it. A verifier's approval confirms the drafted edge it moves."""
    client = _drafted('mr-1')
    ws = umr_ws(client)
    text = ('(s1b / bark-01\n    :aspect performance\n    :ARG0 (s1d / dog\n'
            '        :refer-number singular))')
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1, 'text': text, 'reorder': True})
    applied(client, ws)
    [(rid, ops)] = client.patches('relations')
    meta = apply_metadata_ops({}, ops)
    assert rid == 'mr-1' and meta['umr'] == {'order': 1}
    assert meta == {'umr': {'order': 1}, 'provConfirmed': True}
    # An attribute put before both keeps them in their order: a renumber.
    client = umr_client()
    ws = umr_ws(client)
    text = SENTENCE_1_PENMAN.replace('bark-01', 'bark-01\n    :polarity -')
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1, 'text': text, 'reorder': True})
    applied(client, ws)
    [(rid, ops)] = client.patches('relations')
    assert rid == 'mr-1' and ops == [{'op': 'set', 'path': ['umr', 'order'], 'value': 1}]


def test_an_attribute_renumbered_by_a_reorder_carries_no_stamp(client, ws):
    """As the app's applyPenman writes an attribute set whose values and
    order among the kept children are unchanged (``renumber``): its place
    moved only because a relation came before it, so it is no one's edit and
    an untouched machine attribute stays unverified. A moved one is stamped
    (the reorder test above)."""
    text = SENTENCE_1_PENMAN.replace('bark-01', 'bark-01\n    :ARG1 (s1x / cat)')
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1, 'text': text, 'reorder': True})
    attrs = next(op for op in ws.ops if op['kind'] == 'set_attrs')
    assert attrs['renumber'] is True
    applied(client, ws)
    [ops] = [ops for sid, ops in client.patches('spans') if sid == 'mc-b']
    assert ops == [{'op': 'set', 'path': ['umr', 'attrs'],
                    'value': [{'rel': ':aspect', 'value': 'performance', 'order': 2}]}]
    # An attribute that moves past a kept relation is the person's, and
    # stamped: a verifier's approval confirms the drafted node.
    client = _drafted('mc-b')
    ws = umr_ws(client)
    text = ('(s1b / bark-01\n    :aspect performance\n    :ARG0 (s1d / dog\n'
            '        :refer-number singular))')
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1, 'text': text, 'reorder': True})
    assert not next(op for op in ws.ops if op['kind'] == 'set_attrs').get('renumber')
    applied(client, ws)
    [ops] = [ops for sid, ops in client.patches('spans') if sid == 'mc-b']
    assert apply_metadata_ops({}, ops)['provConfirmed'] is True


def test_an_order_the_text_writes_but_does_not_apply_is_said(ws):
    """Without reorder the text's child order is not applied, so a model that
    rewrote a graph because the user asked for another order would have been
    told "Nothing to change" and nothing more, and could report it done. The
    answer says the order was kept and how to apply it."""
    text = ('(s1b / bark-01\n    :aspect performance\n    :ARG0 (s1d / dog\n'
            '        :refer-number singular))')
    assert diff_for(ws, text).order_kept == ['s1b']
    out = call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1, 'text': text})
    assert out.startswith('Nothing to change') and 's1b' in out and 'reorder=true' in out
    # A change beside it says so too.
    text2 = text.replace('performance', 'activity')
    out = call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1, 'text': text2})
    assert out.startswith('Planned 1 change') and 'reorder=true' in out
    # The stored order written back, or a new child alone, says nothing of order.
    assert diff_for(ws, SENTENCE_1_PENMAN).order_kept == []
    added = SENTENCE_1_PENMAN.replace(':aspect performance)', ':aspect performance\n    :polarity -)')
    assert diff_for(ws, added).order_kept == []
    # With reorder the order is applied, so nothing is "kept".
    doc = ws.doc('Story')
    assert plan_penman(doc, doc.sentences[0], text, ws.project, reorder=True).order_kept == []


def test_a_role_change_keeps_the_childs_place(ws):
    """A role change is a delete and a create between the same two nodes. The
    create went after every sibling, so the export listed the relabelled role
    last, where a relabel on the canvas keeps its place (H39 polish)."""
    b = ws.doc('Story').nodes_by_id['mc-b']
    was = next(e.order for e in b.out if e.role == ':ARG0')
    tail = max([e.order for e in b.out] + [a.get('order') or 0 for a in b.attrs]) + 1
    text = SENTENCE_1_PENMAN.replace(':ARG0', ':actor').replace(
        ':aspect performance)', ':aspect performance\n    :place (s1y / yard))')
    diff = diff_for(ws, text)
    made = {op['target_var']: op['order'] for op in diff.ops if op['kind'] == 'create_edge'}
    assert made == {'s1d': was, 's1y': tail}
    assert 'delete_edge' in kinds(diff)
    # With reorder the text's own order is what is written.
    doc = ws.doc('Story')
    diff = plan_penman(doc, doc.sentences[0], text, ws.project, reorder=True)
    assert {op['target_var']: op['order'] for op in diff.ops if op['kind'] == 'create_edge'}['s1d'] == 0
