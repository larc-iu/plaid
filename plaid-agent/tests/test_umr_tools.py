"""The toolkit's reads and its document-graph writes, over the fixture."""

import pytest
from plaid_client import apply_metadata_ops

from umr_fixtures import SENTENCE_1_PENMAN, document_raw, umr_client, umr_ws

from plaid_agent.umr.plan import execute_plan
from plaid_agent.umr.toolkit import TOOLS, WRITE_TOOLS, call_tool


@pytest.fixture
def client():
    return umr_client()


@pytest.fixture
def ws(client):
    return umr_ws(client)


def run(ws, name, **args):
    return call_tool(ws, name, args)


# --- reads --------------------------------------------------------------------

def test_the_overview_names_the_language_the_gloss_lines_and_the_documents(ws):
    out = run(ws, 'project_overview')
    assert 'Language: en' in out
    # The FILE's name for the line, not the config key: it is what the model
    # sees under every sentence.
    assert 'Word Gloss' in out
    assert '"Story"' in out


def test_a_read_shows_the_words_the_gloss_the_graph_and_the_alignment(ws):
    out = run(ws, 'read_document', document='Story')
    assert '1=The 2=dog 3=barked 4=.' in out
    assert 'Word Gloss (en): the dog bark.PST _' in out
    assert SENTENCE_1_PENMAN in out
    assert 's1d: 2-2' in out and 's1b: 3-3' in out
    # The document-level triple is written in the block of the LATER of its two
    # sentences, which is where the file writes it.
    assert out.index('(s2t :same-entity s1d)') > out.index('# sent_id = s2')


def test_a_read_takes_a_list_of_sentences_a_node_reference_included(ws):
    out = run(ws, 'read_document', document='Story', sentences=['s2.s2t'])
    assert 'Showing sentences 2.' in out
    assert '# sent_id = s1' not in out


def test_the_document_graph_is_grouped_and_names_each_end_by_its_sentence(ws):
    out = run(ws, 'document_graph', document='Story')
    assert 'coref (1):' in out
    assert '(s2.s2t :same-entity s1.s1d)' in out
    assert 'temporal (0):' in out


def test_find_nodes_narrows_by_the_engine_and_renders_from_the_documents(ws):
    """The corpus-wide read asks the engine which documents have hits, and
    loads only those to print them."""
    asked = []

    def engine(body):
        asked.append(body)
        return {'return': 'aggregate', 'results': [['umr1', 1]]}

    ws.client.query = engine
    out = run(ws, 'find_nodes', concept='dog')
    assert '"Story" s1.s1d  (dog)' in out
    assert asked and asked[0]['where'][0][0] == 'span'
    assert asked[0]['where'][0][2]['layer'] == 'm-concept'


def test_find_nodes_by_role_names_the_relation_it_matched(ws):
    ws.client.query = lambda body: {'return': 'aggregate', 'results': [['umr1', 2]]}
    out = run(ws, 'find_nodes', role=':ARG0')
    assert 's1.s1b  (bark-01) :ARG0 s1d' in out
    assert 's2.s2r  (run-01) :ARG0 s2t' in out


def test_find_nodes_by_attribute_reads_the_metadata_the_engine_cannot(ws):
    ws.client.query = lambda body: {'return': 'aggregate', 'results': [['umr1', 4]]}
    out = run(ws, 'find_nodes', attribute=':aspect')
    assert 's1.s1b  (bark-01) :aspect performance' in out
    assert 's1d' not in out


def test_a_corpus_read_shows_hits_from_documents_down_the_whole_corpus():
    """The engine ranks the documents with the most hits first, and those are
    the largest documents. Taking the top of that list showed the corpus as
    its twelve biggest texts; the documents are spread down the list instead,
    and each shows a few (the fault UD's search was fixed for)."""
    from plaid_agent.umr.corpus import RENDER_DOC_BUDGET
    docs = {}
    for i in range(30):
        raw = document_raw()
        raw['id'], raw['name'] = f'd{i}', f'Doc {i}'
        docs[f'd{i}'] = raw
    w = umr_ws(umr_client(documents=docs))
    w.client.query = lambda body: {'return': 'aggregate',
                                   'results': [[f'd{i}', 100 - i] for i in range(30)]}
    out = run(w, 'find_nodes', concept='dog', limit=24)
    names = {line.split('"')[1] for line in out.splitlines() if line.startswith('"')}
    assert len(names) == RENDER_DOC_BUDGET
    assert not names <= {f'Doc {i}' for i in range(RENDER_DOC_BUDGET)}, \
        'the twelve with the most hits are the twelve largest documents'
    # Each document shows its share and no more.
    assert all(sum(1 for line in out.splitlines() if line.startswith(f'"{name}"')) <= 2
               for name in names)


def test_find_nodes_by_attribute_says_when_it_read_only_some_of_the_documents():
    docs = {}
    for i in range(30):
        raw = document_raw()
        raw['id'], raw['name'] = f'd{i}', f'Doc {i}'
        docs[f'd{i}'] = raw
    w = umr_ws(umr_client(documents=docs))
    # What the engine counts is every node of each document.
    w.client.query = lambda body: {'return': 'aggregate', 'results': [[f'd{i}', 4] for i in range(30)]}
    out = run(w, 'find_nodes', attribute=':aspect').splitlines()
    assert out[:2] == ['12 node(s) shown from 12 document(s):',
                       'Read 12 of 30 documents. Name a document for a complete answer.'], out
    out = run(w, 'find_nodes', attribute=':polarity')
    assert out == 'No node matched.\nRead 12 of 30 documents. Name a document for a complete answer.', out


def test_find_nodes_refuses_a_request_that_names_nothing_to_look_for(ws):
    assert 'Give one of concept, role and attribute' in run(ws, 'find_nodes')


def test_find_nodes_refuses_two_things_to_look_for_at_once(ws):
    """It read the first and dropped the rest without a word."""
    out = run(ws, 'find_nodes', concept='dog', attribute=':aspect')
    assert out.startswith('Error: Give one of concept, role and attribute'), out


def test_frequency_list_counts_through_the_engine(ws):
    ws.client.query = lambda body: {'return': 'aggregate',
                                    'results': [[':ARG0', 2], [':place', 1]]}
    out = run(ws, 'frequency_list', what='role')
    assert '2  :ARG0' in out and '1  :place' in out


def test_frequency_list_counts_attributes_by_reading_the_documents(ws):
    ws.client.query = lambda body: {'return': 'aggregate', 'results': [['umr1', 4]]}
    out = run(ws, 'frequency_list', what='attribute')
    assert ':aspect performance' in out and ':refer-number singular' in out


# --- the document graph, planned --------------------------------------------------

def test_a_triple_between_two_nodes_is_one_planned_relation(ws):
    out = run(ws, 'add_triple', document='Story', a='s1b', rel=':before', b='s2r')
    assert 'temporal' in out
    assert [op['kind'] for op in ws.ops] == ['create_triple']
    op = ws.ops[0]
    assert (op['source_span_id'], op['target_span_id']) == ('mc-b', 'mc-r')
    assert op['group'] == 'temporal'


def test_a_constant_no_triple_has_used_yet_is_made_with_it(client, ws):
    run(ws, 'add_triple', document='Story', a='author', rel=':full-affirmative', b='s1b')
    assert [op['kind'] for op in ws.ops] == ['create_node', 'create_triple']
    execute_plan(client, ws.plan_payload()['ops'], source='t', label='L', project=ws.project,
                 stamp_mode='human', contributor=None)
    made = client.payloads('spans.create')[0]
    span = made['args']
    assert span[2] == 'author'
    assert span[3]['umr'] == {'var': 'author', 'attrs': [], 'constant': True}
    relation = client.payloads('relations.create')[0]['args']
    # The span made beside it in the same batch, named by its id.
    assert relation[1] == made['kwargs']['id'] and relation[2] == 'mc-b'
    assert len(client.batches) == 1


def test_a_triple_between_two_constants_says_whose_block_writes_it(ws):
    """A constant belongs to no sentence, so a triple between two of them is
    written in the block of a sentence that names it. Without that the app has
    nowhere to draw it and the export has nowhere to write it."""
    run(ws, 'add_triple', document='Story', a='author', rel=':before',
        b='document-creation-time', sentence=2)
    op = ws.ops[-1]
    assert op['kind'] == 'create_triple'
    assert op['record_id'] == 'mr-2' and op['ref'] == 's2'
    assert 'sentences' not in op


def test_a_constant_under_a_sentence_node_is_refused_with_the_right_order(ws):
    """Models write the English order, (s2r :before document-creation-time),
    where UMR puts the reference first. The refusal names the triple to write."""
    out = run(ws, 'add_triple', document='Story', a='s2r', rel=':before', b='document-creation-time')
    assert 'wrong way round' in out and '(document-creation-time :before s2r)' in out, out
    out = run(ws, 'add_triple', document='Story', a='s1b', rel=':full-affirmative', b='author')
    assert '(author :full-affirmative s1b)' in out, out
    assert ws.ops == []
    assert 'Planned' in run(ws, 'add_triple', document='Story', a='document-creation-time', rel=':before',
                            b='s2r')


def test_a_triple_that_reverses_one_in_the_plan_is_refused(ws):
    run(ws, 'add_triple', document='Story', a='s1b', rel=':before', b='s2r')
    out = run(ws, 'add_triple', document='Story', a='s2r', rel=':after', b='s1b')
    assert 'wrong way round' in out and '(s1b :after s2r)' in out, out
    assert len(ws.ops) == 1
    # A coreference triple has no reference to come first.
    assert 'wrong way round' not in run(ws, 'add_triple', document='Story', a='s1d', rel=':same-entity',
                                        b='s2t')


def test_a_triple_that_is_already_there_plans_nothing(ws):
    out = run(ws, 'add_triple', document='Story', a='s2t', rel=':same-entity', b='s1d')
    assert 'Nothing to change' in out
    assert ws.ops == []
    # A coreference is there in either direction, as the app's createTriple
    # has it: planned the other way round, it was stored twice and exported
    # twice.
    out = run(ws, 'add_triple', document='Story', a='s1d', rel=':same-entity', b='s2t')
    assert 'Nothing to change' in out and '(s2t :same-entity s1d)' in out, out
    assert ws.ops == []
    # Not so for a relation with a direction.
    assert run(ws, 'add_triple', document='Story', a='s2r', rel=':before', b='s1b').startswith('Planned')


def test_a_coreference_planned_both_ways_in_one_plan_is_planned_once(ws):
    # The app refuses the second one-by-one. Planned both ways, the plan
    # stored two triples for one pair, and the export wrote it twice.
    assert run(ws, 'add_triple', document='Story', a='s2r', rel=':same-entity', b='s1d').startswith('Planned')
    out = run(ws, 'add_triple', document='Story', a='s1d', rel=':same-entity', b='s2r')
    assert 'Nothing to change' in out and '(s2r :same-entity s1d) is already planned' in out, out
    assert len([op for op in ws.ops if op['kind'] == 'create_triple']) == 1


def test_an_end_that_is_neither_a_node_nor_a_constant_is_refused(ws):
    out = run(ws, 'add_triple', document='Story', a='s1b', rel=':before', b='nope')
    assert 'No node "nope"' in out
    assert ws.ops == []


def test_a_relation_without_its_colon_is_refused(ws):
    assert 'starts with a colon' in run(ws, 'add_triple', document='Story', a='s1b',
                                        rel='before', b='s2r')


def test_deleting_a_triple_names_the_relation_it_found(client, ws):
    out = run(ws, 'delete_triple', document='Story', a='s2t', rel=':same-entity', b='s1d')
    assert ':same-entity' in out
    assert ws.ops[0]['relation_id'] == 'md-1'
    execute_plan(client, ws.plan_payload()['ops'], source='t', label='L', project=ws.project,
                 stamp_mode='verified', contributor=None)
    assert 'md-1' in client.payloads('relations.delete')


def test_removing_a_triple_the_plan_already_cascades_is_refused_either_way(ws):
    """Deleting a node cascades the document-level triples on it, and a
    single relation delete of an id already gone is a 404 that takes the whole
    approved batch with it. The pair staged happily before, and which of the
    two orders failed was not something the model could know."""
    drop_s1d = {'document': 'Story', 'sentence': 1,
                'text': '(s1b / bark-01\n    :aspect performance)'}
    triple = {'document': 'Story', 'a': 's2t', 'rel': ':same-entity', 'b': 's1d'}
    call_tool(ws, 'apply_penman', drop_s1d)
    graph_ops = len(ws.ops)
    out = run(ws, 'delete_triple', **triple)
    assert 'this plan deletes' in out
    assert len(ws.ops) == graph_ops, 'the refused call stages nothing'

    ws.ops.clear()
    run(ws, 'delete_triple', **triple)
    out = call_tool(ws, 'apply_penman', drop_s1d)
    assert 'this plan deletes' in out
    assert len(ws.ops) == 1, 'and neither does the refused call in the other order'


def test_a_plan_built_some_other_way_still_refuses_a_doubly_deleted_relation():
    """The backstop under the staging guard, asked directly. It reads what the
    OTHER ops of the plan remove: subtracting an op's OWN removals from the
    whole-plan set instead took the relation id out of the comparison
    altogether, so the pair the guard exists for went through here in both
    orders."""
    from plaid_agent.umr.plan import validate_ops
    node = {'kind': 'delete_node', 'span_id': 'mc-d', 'token_ids': ['tk-d'],
            'relation_ids': ['md-1'], 'label': 'remove a node'}
    triple = {'kind': 'delete_triple', 'relation_id': 'md-1', 'label': 'remove a triple'}
    for ops in ([node, triple], [triple, node]):
        with pytest.raises(ValueError) as e:
            validate_ops(ops)
        assert 'this plan deletes what it writes to' in str(e.value)
    # Two single deletes of one relation are the same pair without the node:
    # the second is a 404 that takes the whole approved batch with it.
    with pytest.raises(ValueError):
        validate_ops([triple, {**triple, 'label': 'remove it again'}])
    # Each on its own stands: an op never clashes with its own deletion.
    validate_ops([node])
    validate_ops([triple])


# --- attributes -------------------------------------------------------------------

def test_set_attributes_replaces_the_whole_line_and_keeps_places(ws):
    run(ws, 'set_attributes', document='Story', sentence=1, var='s1b',
        line=':aspect state :polarity -')
    op = ws.ops[0]
    # :aspect was already there, so it keeps its place among the children; the
    # new one goes after everything.
    assert [(a['rel'], a['value'], a['order']) for a in op['attrs']] == [
        (':aspect', 'state', 1), (':polarity', '-', 2)]


def test_set_attributes_with_an_empty_line_removes_them_all(ws):
    run(ws, 'set_attributes', document='Story', sentence=1, var='s1d', line='')
    assert ws.ops[0]['umr_set'] == {'attrs': []}


def test_set_attributes_keeps_the_rest_of_the_node_when_it_is_applied(client, ws):
    """The op sets the attributes alone, so applying it leaves the variable,
    the root mark and the sentence record where they were. Restating the
    namespace from a stale read was how the node came out with none of them."""
    run(ws, 'set_attributes', document='Story', sentence=1, var='s1b', line=':polarity -')
    placed = ws.ops[0]['attrs']
    execute_plan(client, ws.plan_payload()['ops'], source='t', label='L', project=ws.project,
                 stamp_mode='verified', contributor=None)
    patched, ops = client.patches('spans')[0]
    assert patched == 'mc-b'
    assert [o for o in ops if o['path'][0] == 'umr'] == [
        {'op': 'set', 'path': ['umr', 'attrs'], 'value': placed}]
    before = ws.doc('Story').nodes_by_id['mc-b'].metadata
    assert apply_metadata_ops(before, ops)['umr'] == {'var': 's1b', 'root': True, 'attrs': placed}


def test_set_attributes_on_a_node_that_is_not_there_names_the_ones_that_are(ws):
    out = run(ws, 'set_attributes', document='Story', sentence=1, var='s9z', line=':aspect state')
    assert 'has no node "s9z"' in out and 's1d' in out


def test_set_attributes_plans_nothing_when_the_line_is_already_stored(ws):
    out = run(ws, 'set_attributes', document='Story', sentence=1, var='s1d',
              line=':refer-number singular')
    assert 'Nothing to change' in out
    assert ws.ops == []


def test_an_attribute_change_is_refused_on_a_sentence_the_plan_rewrites(ws):
    call_tool(ws, 'apply_penman', {'document': 'Story', 'sentence': 1,
                                   'text': SENTENCE_1_PENMAN.replace('bark-01', 'bark-02')})
    out = run(ws, 'set_attributes', document='Story', sentence=1, var='s1d', line=':polarity -')
    assert 'already replaces the graph of s1' in out
    assert len(ws.ops) == 1


def test_a_graph_is_refused_on_a_sentence_the_plan_already_changes(ws):
    """The other order of the same pair. It staged both, so the same two
    changes were a refusal one way round and a plan the other, and the graph
    had been worked out against attributes the plan was about to rewrite."""
    run(ws, 'set_attributes', document='Story', sentence=1, var='s1d', line=':polarity -')
    out = call_tool(ws, 'apply_penman',
                    {'document': 'Story', 'sentence': 1,
                     'text': SENTENCE_1_PENMAN.replace('bark-01', 'bark-02')})
    assert 'already changes s1 in "Story"' in out
    assert len(ws.ops) == 1, 'and the refused call stages none of its own changes'


# --- the plan itself ---------------------------------------------------------------

def test_the_plan_can_be_read_back_and_discarded(ws):
    run(ws, 'add_triple', document='Story', a='s1b', rel=':before', b='s2r')
    run(ws, 'set_attributes', document='Story', sentence=1, var='s1b', line=':aspect state')
    assert run(ws, 'plan_status').startswith('2 planned changes')
    assert 'Discarded 2' in run(ws, 'discard_plan')


def test_the_plan_card_places_every_change(ws):
    run(ws, 'add_triple', document='Story', a='s1b', rel=':before', b='s2r')
    run(ws, 'set_attributes', document='Story', sentence=2, var='s2r', line=':aspect process')
    rows = ws.plan_payload()['changes']
    assert [r['where']['kind'] for r in rows] == ['token', 'token']
    # A cross-sentence triple is filed under the LATER sentence, whose block
    # the app writes it in, not under its source's.
    assert rows[0]['where']['sentence'] == 2 and rows[0]['where']['ref'] == 's2.s2r'
    assert rows[1]['where']['surface'] == 's2r'
    assert rows[1]['where']['ref'] == 's2.s2r'


def test_a_node_row_does_not_name_its_node_twice(ws):
    """The row's place already names the node, so the change beside it drops
    the variable its label opens with. The label stays whole for the export."""
    run(ws, 'set_attributes', document='Story', sentence=2, var='s2r', line=':aspect process')
    row = ws.plan_payload()['changes'][0]
    assert row['label'] == 's2r: adds :aspect process'
    assert row['change'] == 'adds :aspect process'


def test_a_row_that_is_a_phrase_of_its_own_is_shown_whole(ws):
    run(ws, 'add_triple', document='Story', a='s1b', rel=':before', b='s2r')
    row = ws.plan_payload()['changes'][0]
    assert row['change'] is None and row['label'] == '(s1b :before s2r)'


def test_a_triple_is_placed_in_its_later_sentence_whichever_end_comes_first(ws):
    run(ws, 'add_triple', document='Story', a='s2r', rel=':after', b='s1b')
    run(ws, 'delete_triple', document='Story', a='s2t', rel=':same-entity', b='s1d')
    assert [(op['sentence'], op['ref']) for op in ws.ops] == [(2, 's2.s2r'), (2, 's2.s2t')]


def test_a_folded_group_says_what_it_does_and_names_each_node():
    """Twenty deletions used to fold into "20 changes to the graph (s3.s3a2,
    ...)", which never said they were removals or named a concept."""
    from plaid_agent.core.opkind import compact_spec
    from plaid_agent.core.plan import compact_ops
    from plaid_agent.umr.plan import KIND

    def node(i):
        return {'kind': 'delete_node', 'document_id': 'd1', 'ref': f's3.s3x{i}', 'span_id': f'sp{i}',
                'var': f's3x{i}', 'token_ids': [f't{i}'], 'relation_ids': [],
                'label': f'remove (s3x{i} / thing-{i})'}

    def concept(i):
        return {'kind': 'set_concept', 'document_id': 'd1', 'ref': f's3.s3x{i}', 'span_id': f'sp{i}',
                'var': f's3x{i}', 'concept': 'go-02', 'label': f's3x{i}: go-01 becomes go-02'}

    spec = compact_spec(KIND)
    [removed] = compact_ops([node(i) for i in range(20)], spec)
    assert removed['label'] == ('remove 20 nodes: (s3x0 / thing-0), (s3x1 / thing-1), (s3x2 / thing-2), '
                                '(s3x3 / thing-3), (s3x4 / thing-4), (s3x5 / thing-5), (s3x6 / thing-6), '
                                '(s3x7 / thing-7), … 12 more')
    [changed] = compact_ops([concept(i) for i in range(13)], spec)
    assert changed['label'].startswith('change 13 concepts: s3x0: go-01 becomes go-02, ')

    # The document-level relations a node's delete cascades are a loss the
    # canvas does not show, so the group says so once, and each node is named
    # without them. No total: a relation between two deleted nodes is on both
    # of their lines.
    cascading = [node(i) for i in range(13)]
    cascading[0]['label'] += ' and 2 document-level relations'
    cascading[5]['label'] += ' and 1 document-level relation'
    [removed] = compact_ops(cascading, spec)
    assert removed['label'].startswith('remove 13 nodes and their document-level relations: '
                                       '(s3x0 / thing-0), (s3x1 / thing-1), ')
    assert removed['label'].count('document-level') == 1


def test_what_run_code_sees_speaks_the_same_references_as_the_tools(ws):
    """Plain data, no ids: the code reaches the project through four host
    functions and can write nothing but a plan."""
    from plaid_agent.umr.sandbox import api, view

    v = view(ws.doc('Story'), ws.project)
    s = v['sentences'][0]
    assert s['ref'] == 's1' and s['words'] == ['The', 'dog', 'barked', '.']
    assert s['lines'][0]['header'] == 'Word Gloss'
    assert [n['ref'] for n in s['nodes']] == ['s1.s1d', 's1.s1b']
    assert s['relations'] == [{'source': 's1b', 'role': ':ARG0', 'target': 's1d'}]
    assert v['sentences'][1]['triples'] == [
        {'source': 's2t', 'rel': ':same-entity', 'target': 's1d', 'group': 'coref'}]
    assert sorted(api(ws)) == ['documents', 'load', 'plan', 'query']


def test_every_tool_that_plans_says_so_in_its_first_word():
    """What makes a tool a plan tool is its own description, so there is no
    second list to keep in step with the table."""
    assert 'apply_penman' in WRITE_TOOLS
    assert 'read_document' not in WRITE_TOOLS
    for t in TOOLS:
        name = t['function']['name']
        plans = t['function']['description'].startswith('PLAN:')
        assert plans == (name in WRITE_TOOLS), name


def test_apply_penman_says_the_nodes_and_roles_it_adds(ws):
    """A count alone let a draft written with :ARG0 pass, in the model's own
    report, for the :experiencer the user asked for."""
    text = SENTENCE_1_PENMAN.replace(':aspect performance)',
                                     ':aspect performance\n    :place (s1h / house :refer-number plural))')
    out = run(ws, 'apply_penman', document='Story', sentence=1, text=text)
    assert 'It adds: add (s1h / house :refer-number plural); s1b :place s1h.' in out, out
    assert 'roles and concepts against any the user named' in out


def test_apply_penman_says_the_attributes_it_sets_on_nodes_already_there(ws):
    """An attribute added to or changed on a node the graph already holds is
    named with the rest of what the plan adds."""
    text = (SENTENCE_1_PENMAN.replace(':aspect performance)', ':aspect process\n    :polarity -)')
            .replace(':refer-number singular)', ':refer-number plural)'))
    out = run(ws, 'apply_penman', document='Story', sentence=1, text=text)
    assert 'It adds: s1b: :aspect performance becomes process, adds :polarity -; ' \
           's1d: :refer-number singular becomes plural.' in out, out


def test_a_temporal_triple_says_what_it_means_in_words(ws):
    """Models wrote (s6r :before s10t) for "s6r happened before s10t". The
    answer says what the triple means, so the model can see the reversal."""
    out = run(ws, 'add_triple', document='Story', a='s1b', rel=':before', b='s2r')
    assert 'It says s2r happened before s1b.' in out, out
    assert '(s2r :before s1b)' in out


def test_apply_penman_points_out_a_plain_value_where_a_node_may_be_meant(ws):
    """Asked for "kay has a :mod ikian", a model wrote :mod "ikian" or
    :mod ikian, a value where the user meant a node. The result says so. A
    name's :op, a :polarity, a closed attribute and a number are values by
    nature and are not mentioned."""
    for written in ('"big"', 'big'):
        ws.ops.clear()
        text = SENTENCE_1_PENMAN.replace(':aspect performance)',
                                         f':aspect performance\n    :place (s1h / house :mod {written}))')
        out = run(ws, 'apply_penman', document='Story', sentence=1, text=text)
        assert out.endswith(f' A plain value, not a node: s1h :mod {written}. Where the user meant a concept, it is '
                            'a node with a new variable of its own: :mod (<variable> / big).'), out
    for child in ('(s1n / name :op1 "Rome")', '(s1h / house :polarity - :refer-number plural :quant 3)'):
        ws.ops.clear()
        text = SENTENCE_1_PENMAN.replace(':aspect performance)', f':aspect performance\n    :place {child})')
        assert 'plain value' not in run(ws, 'apply_penman', document='Story', sentence=1, text=text)


def test_a_closed_attribute_takes_only_its_listed_values(ws):
    """A model wrote :modal-strength "full-affirmative", quoted, on 33 nodes,
    and the plan was applied. A new value of :aspect, :modal-strength,
    :refer-person or :refer-number outside the list is refused, with the
    nearest listed one, by every tool that writes attributes."""
    out = run(ws, 'set_attributes', document='Story', sentence=1, var='s1b',
              line=':aspect performance :modal-strength "full-affirmative"')
    assert out.startswith('Error: s1b: \'"full-affirmative"\' is not a value of :modal-strength.'), out
    assert 'Did you mean full-affirmative?' in out and not ws.ops
    out = run(ws, 'set_attribute_for_concept', document='Story', concept='bark-01', rel=':aspect',
              value='proces', overwrite=True)
    assert "'proces' is not a value of :aspect" in out and not ws.ops
    text = SENTENCE_1_PENMAN.replace(':aspect performance)', ':aspect performance :polarity -)')
    assert run(ws, 'apply_penman', document='Story', sentence=1, text=text).startswith('Planned')



def test_apply_penman_says_which_roles_the_user_wrote_out_are_missing(ws):
    """Told to use :experiencer and :stimulus, models drafted :ARG0 and :ARG1,
    and the general reminder to check the roles did not stop them. The result
    names the roles the user's message writes out that the graph lacks."""
    ws.asked = 'Give it a :place, the house, with :refer-number plural.'
    text = SENTENCE_1_PENMAN.replace(':aspect performance)',
                                     ':aspect performance\n    :ARG2 (s1h / house :refer-number plural))')
    out = run(ws, 'apply_penman', document='Story', sentence=1, text=text)
    assert " The user's message names :place, and this graph has no such role. If it is meant for this " \
           "graph, discard_plan and plan the graph again with it." in out, out
    ws.ops.clear()
    out = run(ws, 'apply_penman', document='Story', sentence=1, text=text.replace(':ARG2', ':place'))
    assert "user's message" not in out, out


def test_set_attributes_says_plainly_what_a_line_leaves_out(ws):
    """Asked to change :aspect, models wrote a line of :aspect alone, and the
    removal of :modal-strength, said inside the change's summary, went
    unread. A line that leaves an attribute out says it removes it."""
    out = run(ws, 'set_attributes', document='Story', sentence=1, var='s1d', line=':polarity -')
    assert out.endswith(' The line leaves out :refer-number singular, so this REMOVES it. Unless the '
                        'user asked for that, plan the line again with it in it.'), out
    ws.ops.clear()
    out = run(ws, 'set_attributes', document='Story', sentence=1, var='s1d',
              line=':refer-number plural :polarity -')
    assert 'REMOVES' not in out, out


def _with_concept_do():
    """The fixture with s2t's concept "do", which "dog" also holds."""
    raw = document_raw()
    concepts = next(sl for tl in raw['text_layers'][0]['token_layers']
                    for sl in tl.get('span_layers', []) if sl['id'] == 'm-concept')
    next(sp for sp in concepts['spans'] if sp['id'] == 'mc-t')['value'] = 'do'
    w = umr_ws(umr_client(documents={'umr1': raw}))
    w.client.query = lambda body: {'return': 'aggregate', 'results': [['umr1', 2]]}
    return w


def test_find_nodes_shows_the_concept_itself_first_and_says_how_many_only_contain_it():
    """find_nodes(concept="pe") found 26 nodes on the bench, mostly person,
    raepe and yatukupe, the 6 pe nodes among them, and said nothing of it
    (build-q38-1 umr-hard-mixed-path, all three runs)."""
    out = run(_with_concept_do(), 'find_nodes', concept='do')
    lines = out.splitlines()
    assert lines[1] == '1 of the 2 are "do" itself, shown first, and 1 only contain it: whole=true finds "do" alone.'
    assert lines[2] == '"Story" s2.s2t  (do)' and lines[3] == '"Story" s1.s1d  (dog)', out
    # Asked for whole, or when every hit is the concept itself, nothing is said.
    out = run(_with_concept_do(), 'find_nodes', concept='do', whole=True)
    assert 'itself' not in out and '(dog)' not in out
    out = run(_with_concept_do(), 'find_nodes', concept='dog')
    assert 'itself' not in out


def test_find_nodes_by_role_counts_the_role_itself_apart_too():
    raw = document_raw()
    rel_layer = next(rl for tl in raw['text_layers'][0]['token_layers']
                     for sl in tl.get('span_layers', [])
                     for rl in sl.get('relation_layers', []) if rl['id'] == 'm-rel')
    next(r for r in rel_layer['relations'] if r['id'] == 'mr-1')['value'] = ':ARG0-of'
    w = umr_ws(umr_client(documents={'umr1': raw}))
    w.client.query = lambda body: {'return': 'aggregate', 'results': [['umr1', 2]]}
    out = run(w, 'find_nodes', role=':ARG0')
    lines = out.splitlines()
    assert lines[1].startswith('1 of the 2 are ":ARG0" itself, shown first'), out
    assert lines[2].startswith('"Story" s2.s2r'), out


def test_run_code_passes_on_a_warning_its_plan_calls_were_staged_with(ws):
    """plan() answers the code, and code that never printed it never saw
    "this REMOVES :aspect performance": 33 aspects went on approval (bench
    q38-2). The run's closing note says a staged call warned, and what."""
    out = run(ws, 'run_code', code="plan('set_attributes', document='Story', sentence=1, var='s1d', "
                                   "line=':polarity -')")
    assert ('plan() was called 1 time and staged. The plan now holds 1 change. 1 staged call came '
            'with a warning (it said: The line leaves out :refer-number singular, so this REMOVES it.') in out, out
    ws.ops.clear()
    out = run(ws, 'run_code', code="plan('set_attributes', document='Story', sentence=1, var='s1d', "
                                   "line=':refer-number plural')")
    assert 'warning' not in out, out


def test_apply_penman_does_not_say_a_role_it_removes_is_missing(ws):
    """Asked to remove :ARG0, the graph without it is what the user asked for
    (bench q38-2: "names :temporal" after every removal of :temporal)."""
    ws.asked = 'Remove the :ARG0 of bark-01.'
    text = '(s1b / bark-01\n    :aspect performance)'
    out = run(ws, 'apply_penman', document='Story', sentence=1, text=text)
    assert out.startswith('Planned') and "user's message" not in out, out
