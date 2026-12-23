"""sentence_links: links between two sentences of one document (plaid-igt
domain/sentenceLinks.js). What a read shows of them, the list, the plan ops
(each refusal, the op, the card's one Approve) and what approval sends,
through the fake client. A job is never offered the tool. What a real core
keeps after an approval: test_sentence_links_live.py."""

import pytest
from fixtures import SENT_LAYER, FakeClient, applied, document_raw, fake_ws, project_raw

from plaid_agent.igt import jobapply
from plaid_agent.igt.plan import KIND
from plaid_agent.igt.project import render_document
from plaid_agent.igt.toolkit import JOB_LEFT_OUT, call_tool
from plaid_agent.igt.trace import describe_step

ENDS, LINKS = 'sl-ends', 'rl-links'
LABELS = ['ungrammatical form of', 'paraphrase of']


def linked_project(labels=LABELS):
    p = project_raw()
    sent = next(t for t in p['text_layers'][0]['token_layers'] if t['id'] == SENT_LAYER)
    # Named like a field on purpose: the layers are found by their mark.
    sent['span_layers'].append({
        'id': ENDS, 'name': 'Translation', 'config': {'igt': {'sentenceLinks': 'ends'}},
        'relation_layers': [{'id': LINKS, 'name': 'Gloss',
                             'config': {'igt': {'sentenceLinks': 'links', 'labels': list(labels)}}}]})
    return p


def linked_document(relations=()):
    """Text 1 with s2 linked to s1 as a paraphrase, unless ``relations`` says
    otherwise ((id, source end, target end, label), ends e-1 on s1, e-2 on s2)."""
    d = document_raw()
    sent = next(t for t in d['text_layers'][0]['token_layers'] if t['id'] == SENT_LAYER)
    rels = relations or [('r-1', 'e-2', 'e-1', 'paraphrase of')]
    sent['span_layers'].append({
        'id': ENDS, 'spans': [{'id': 'e-1', 'tokens': ['s-1'], 'value': None},
                              {'id': 'e-2', 'tokens': ['s-2'], 'value': None}],
        'relation_layers': [{'id': LINKS, 'relations': [
            {'id': i, 'source': s, 'target': t, 'value': v} for i, s, t, v in rels]}]})
    return d


def ws(document=None, project=None):
    return fake_ws(FakeClient(project=project or linked_project(), documents={'d1': document or linked_document()}))


def bare_ws():
    """Text 1 in a project with the link layers and no link."""
    d = linked_document()
    sent = next(t for t in d['text_layers'][0]['token_layers'] if t['id'] == SENT_LAYER)
    sent['span_layers'][-1]['spans'] = []
    sent['span_layers'][-1]['relation_layers'][0]['relations'] = []
    return ws(d)


# --- reading -------------------------------------------------------------------------

def test_a_read_shows_each_link_on_both_of_its_sentences():
    w = ws()
    text = render_document(w.doc('d1'), w.project)
    assert '[s1] Ali-di gam akuna.\n  Translation: Ali saw a fish.\n  Sentence links: s2 is paraphrase of this' in text
    assert '[s2] Gam-ar.\n  Sentence links: paraphrase of s1' in text


def test_the_layers_are_read_by_their_mark_and_named_in_the_read():
    w = ws()
    assert (w.project.link_ends_layer_id, w.project.links_layer_id) == (ENDS, LINKS)
    assert w.project.link_labels == LABELS
    assert ENDS in w.project.read_layer_ids() and LINKS in w.project.read_layer_ids()
    # Not a field, whatever it is called.
    assert all(f.layer_id != ENDS for f in w.project.fields.values())


def test_a_project_without_the_layers_reads_as_before():
    w = fake_ws(FakeClient())
    assert w.project.links_layer_id is None
    assert 'Sentence links' not in render_document(w.doc('d1'), w.project)
    out = call_tool(w, 'sentence_links', {'action': 'link', 'document': 'd1', 'sentence': 's2', 'other': 's1',
                                          'label': 'paraphrase of'})
    assert 'has to make the first sentence link' in out and not w.ops


def test_a_sentence_with_many_links_shows_a_bounded_line():
    rels = [(f'r-{i}', 'e-2', 'e-1', 'paraphrase of') for i in range(12)]
    w = ws(linked_document(rels))
    line = next(l for l in render_document(w.doc('d1'), w.project).splitlines() if l.startswith('  Sentence links') and 's1' in l)
    assert line.count('paraphrase of s1') == 8 and line.endswith('and 4 more')


def test_the_list_names_each_link_by_its_sentences():
    w = ws()
    out = call_tool(w, 'sentence_links', {'action': 'list', 'document': 'd1'})
    assert out == '1 sentence link.\n"Text 1":\n  s2 paraphrase of s1'
    out = call_tool(w, 'sentence_links', {'action': 'list', 'document': 'd1', 'label': 'ungrammatical form of'})
    assert out.startswith('No sentence links labelled')


def test_help_gives_the_manual_and_the_project_labels():
    out = call_tool(ws(), 'sentence_links', {'action': 'help'})
    assert 'never joins sentences of two documents' in out
    assert out.endswith('Labels: "ungrammatical form of", "paraphrase of"')


# --- planning ------------------------------------------------------------------------

def test_link_stages_one_op_with_the_ends_the_sentences_hold():
    w = bare_ws()
    out = call_tool(w, 'sentence_links', {'action': 'link', 'document': 'd1', 'sentence': 's2', 'other': 's1',
                                          'label': 'Ungrammatical form of'})
    assert out.startswith('Planned 1 change'), out
    [op] = w.ops
    assert (op['kind'], op['source_id'], op['target_id'], op['source_end'], op['target_end']) == (
        'link_sentences', 's-2', 's-1', None, None)
    assert op['label'] == 'Text 1 s2: link to s1 as "ungrammatical form of" (s2 is ungrammatical form of s1)'


@pytest.mark.parametrize('args, said', [
    ({'sentence': 's1', 'other': 's1', 'label': 'paraphrase of'}, 'never linked to itself'),
    ({'sentence': 's1', 'other': 's2', 'label': 'cousin of'}, '"cousin of" is not one of the project\'s labels'),
    ({'sentence': 's1', 'other': 's2', 'label': 'paraphrase of'}, 'linked already'),
    ({'sentence': 's1.w1', 'other': 's2', 'label': 'paraphrase of'}, 'not a sentence'),
    ({'sentence': 's9', 'other': 's2', 'label': 'paraphrase of'}, 's9'),
    ({'other': 's2', 'label': 'paraphrase of'}, 'needs sentence'),
])
def test_link_refuses(args, said):
    w = ws()
    out = call_tool(w, 'sentence_links', {'action': 'link', 'document': 'd1', **args})
    assert said in out and not out.startswith('Planned'), out
    assert not w.ops


def test_an_unknown_label_is_refused_with_the_list_and_never_made():
    w = bare_ws()
    out = call_tool(w, 'sentence_links', {'action': 'link', 'document': 'd1', 'sentence': 's2', 'other': 's1',
                                          'label': 'echo of'})
    assert '"ungrammatical form of", "paraphrase of"' in out and 'Settings, Annotation' in out
    assert not w.ops


def test_the_same_pair_planned_twice_is_refused():
    w = bare_ws()
    args = {'action': 'link', 'document': 'd1', 'sentence': 's2', 'other': 's1', 'label': 'paraphrase of'}
    call_tool(w, 'sentence_links', args)
    out = call_tool(w, 'sentence_links', {**args, 'sentence': 's1', 'other': 's2'})
    assert 'linked already' in out and len(w.ops) == 1


def test_relabel_and_unlink_stage_one_op_each():
    w = ws()
    call_tool(w, 'sentence_links', {'action': 'relabel', 'document': 'd1', 'sentence': 's1', 'other': 's2',
                                    'label': 'ungrammatical form of'})
    [op] = w.ops
    assert (op['kind'], op['link_id'], op['was']) == ('relabel_sentence_link', 'r-1', 'paraphrase of')
    assert op['label'] == 'Text 1 s2: relabel the link to s1: "paraphrase of" → "ungrammatical form of"'
    w2 = ws()
    call_tool(w2, 'sentence_links', {'action': 'unlink', 'document': 'd1', 'sentence': 's2', 'other': 's1'})
    [op] = w2.ops
    # The ends stay (an end holding no link is harmless).
    assert (op['kind'], op['link_id'], op['spare_ends']) == ('unlink_sentences', 'r-1', [])
    assert op['label'] == 'Text 1 s2: remove the link to s1 ("paraphrase of")'
    out = call_tool(bare_ws(), 'sentence_links', {'action': 'unlink', 'document': 'd1', 'sentence': 's2',
                                                  'other': 's1'})
    assert 'not linked' in out


def test_a_link_plan_offers_one_approve():
    w = bare_ws()
    call_tool(w, 'sentence_links', {'action': 'link', 'document': 'd1', 'sentence': 's2', 'other': 's1',
                                    'label': 'paraphrase of'})
    p = w.plan_payload()
    assert p['stamp_choice'] is False
    # What the card shows of the row (plaid-ui PlanCard: row.change, under its document).
    [row] = p['changes']
    assert row['change'] == 'link to s1 as "paraphrase of" (s2 is paraphrase of s1)'
    assert all(KIND[k].stamped is False for k in ('link_sentences', 'relabel_sentence_link', 'unlink_sentences'))


# --- what approval writes ----------------------------------------------------------------

def test_approval_makes_each_end_once_then_the_links_with_no_provenance():
    w = bare_ws()
    call_tool(w, 'sentence_links', {'action': 'link', 'document': 'd1', 'sentence': 's2', 'other': 's1',
                                    'label': 'paraphrase of'})
    c = applied(w)
    spans = c.payloads('spans.create')
    assert [(p['args'][0], p['args'][1], p['args'][2]) for p in spans] == [(ENDS, ['s-2'], None), (ENDS, ['s-1'], None)]
    [rel] = c.payloads('relations.create')
    assert rel['args'][0] == LINKS and rel['args'][3] == 'paraphrase of'
    assert [rel['args'][1], rel['args'][2]] == [s['kwargs']['id'] for s in spans]
    assert 'metadata' not in rel['kwargs'] and len(rel['args']) == 4


def test_approval_uses_the_end_a_sentence_holds():
    # A third sentence, linked to s1, which holds e-1 already.
    d = linked_document()
    tl = d['text_layers'][0]
    tl['text']['body'] += ' Gam.'
    sent = next(t for t in tl['token_layers'] if t['id'] == SENT_LAYER)
    sent['tokens'].append({'id': 's-3', 'begin': 26, 'end': 30})
    w = ws(d)
    call_tool(w, 'sentence_links', {'action': 'link', 'document': 'd1', 'sentence': 's3', 'other': 's1',
                                    'label': 'ungrammatical form of'})
    c = applied(w)
    assert [p['args'][1] for p in c.payloads('spans.create')] == [['s-3']]
    [rel] = c.payloads('relations.create')
    assert rel['args'][2] == 'e-1'


def test_approval_relabels_and_unlinks():
    w = ws()
    call_tool(w, 'sentence_links', {'action': 'relabel', 'document': 'd1', 'sentence': 's2', 'other': 's1',
                                    'label': 'ungrammatical form of'})
    c = applied(w)
    [upd] = c.payloads('relations.update')
    assert list(upd)[:2] == ['r-1', 'ungrammatical form of'], upd
    w2 = ws()
    call_tool(w2, 'sentence_links', {'action': 'unlink', 'document': 'd1', 'sentence': 's2', 'other': 's1'})
    c2 = applied(w2)
    assert [p if isinstance(p, str) else p[0] for p in c2.payloads('relations.delete')] == ['r-1']
    assert c2.payloads('spans.delete') == []


# --- jobs and the trace --------------------------------------------------------------------

def test_a_job_is_never_offered_the_tool_and_never_makes_a_link():
    assert 'sentence_links' in JOB_LEFT_OUT
    for k in ('link_sentences', 'relabel_sentence_link', 'unlink_sentences'):
        assert k in jobapply.PROPOSED_KINDS


def test_the_trace_says_what_each_action_did():
    say = lambda a: describe_step('sentence_links', a)
    assert say({'action': 'help'}) == 'Read how sentence links work'
    assert say({'action': 'link', 'sentence': 's2', 'other': 's1', 'label': 'paraphrase of', 'document': 'd1'}) \
        .startswith('Planned linking s2 to s1 as “paraphrase of”')
    assert say({'action': 'unlink', 'sentence': 's2', 'other': 's1'}).startswith('Planned removing the link')


def test_a_plan_reverses_a_link_by_unlinking_then_linking_the_pair():
    w = ws()
    call_tool(w, 'sentence_links', {'action': 'unlink', 'document': 'd1', 'sentence': 's2', 'other': 's1'})
    out = call_tool(w, 'sentence_links', {'action': 'link', 'document': 'd1', 'sentence': 's1', 'other': 's2',
                                          'label': 'paraphrase of'})
    assert out.startswith('Planned'), out
    link = w.ops[1]
    assert (link['source_end'], link['target_end']) == ('e-1', 'e-2')
    c = applied(w)
    assert [p if isinstance(p, str) else p[0] for p in c.payloads('relations.delete')] == ['r-1']
    [rel] = c.payloads('relations.create')
    assert rel['args'][1:4] == ('e-1', 'e-2', 'paraphrase of') or list(rel['args'][1:4]) == ['e-1', 'e-2', 'paraphrase of']


def test_a_merge_keeps_both_sentences_links():
    """s2 merged into s1, both holding ends: s2's link to a third sentence
    moves to s1's end, and the link between the two goes."""
    d = linked_document([('r-1', 'e-2', 'e-1', 'paraphrase of'), ('r-2', 'e-2', 'e-3', 'variant of')])
    tl = d['text_layers'][0]
    tl['text']['body'] += ' Gam.'
    sent = next(t for t in tl['token_layers'] if t['id'] == SENT_LAYER)
    sent['tokens'].append({'id': 's-3', 'begin': 26, 'end': 30})
    sent['span_layers'][-1]['spans'].append({'id': 'e-3', 'tokens': ['s-3'], 'value': None})
    w = ws(d)
    out = call_tool(w, 'merge_sentences', {'document': 'd1', 'ref': 's2'})
    assert out.startswith('Planned'), out
    [op] = w.ops
    assert op['links'] == {'gone_end': 'e-2', 'kept_end': 'e-1',
                           'moves': [{'id': 'r-2', 'end': 'source'}], 'drops': ['r-1']}
    c = applied(w)
    kinds = [k for k, _ in c.calls if k.startswith(('relations.', 'spans.delete', 'tokens.merge'))]
    assert kinds.index('relations.set_source') < kinds.index('tokens.merge')
    assert kinds.index('spans.delete') < kinds.index('tokens.merge')


def _links(w, action, a, b, **kw):
    out = call_tool(w, 'sentence_links', {'action': action, 'document': 'Text 1', 'sentence': a, 'other': b, **kw})
    assert not out.startswith('Error'), out
    return out


def test_the_stored_label_asked_for_again_takes_the_relabel_out():
    w = ws()
    _links(w, 'relabel', 's2', 's1', label=LABELS[0])
    assert 'Took back' in _links(w, 'relabel', 's2', 's1', label=LABELS[1]) and w.ops == []


def test_a_link_this_plan_makes_can_be_relabelled_and_taken_out():
    w = bare_ws()
    _links(w, 'link', 's2', 's1', label=LABELS[1])
    # Named the other way round, it keeps its direction.
    _links(w, 'relabel', 's1', 's2', label=LABELS[0])
    [op] = w.ops
    assert (op['source_id'], op['target_id'], op['value']) == ('s-2', 's-1', LABELS[0])
    assert '(s2 is ungrammatical form of s1)' in op['label'], op['label']
    assert 'Took back' in _links(w, 'unlink', 's2', 's1') and w.ops == []


def test_a_merge_leaves_out_the_links_the_plan_removes_and_removes_no_link_twice():
    merge = {'document': 'Text 1', 'ref': 's2'}
    w = ws()
    _links(w, 'unlink', 's2', 's1')
    call_tool(w, 'merge_sentences', merge)
    assert w.ops[-1]['links'] == {'gone_end': 'e-2', 'kept_end': 'e-1', 'moves': [], 'drops': []}
    # The merge removes the link itself: a new label for it goes, and none is taken after it.
    w = ws()
    _links(w, 'relabel', 's2', 's1', label=LABELS[0])
    call_tool(w, 'merge_sentences', merge)
    assert [op['kind'] for op in w.ops] == ['merge_sentences'] and w.ops[0]['links']['drops'] == ['r-1']
    for action in ('unlink', 'relabel'):
        out = call_tool(w, 'sentence_links', {'action': action, 'document': 'Text 1', 'sentence': 's2', 'other': 's1',
                                              'label': LABELS[0]})
        assert 'already removes the link' in out, out
