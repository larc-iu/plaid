"""The report says when a job changed what people wrote, and when it changed
the text (REV-DAY-S-3): each write's rows count the changes that change or
take away something people wrote, by its provenance in the document before
the write, and the changes to the text or its words and sentences, from the
worker's own ops, never from words. The report sums both per document and in
its totals."""

from collections import Counter

from fixtures import MGLOSS, TRANS
from job_fixtures import JobClient, Model, call, document, reply, runner, start, use

from plaid_agent.core.job import run_job
from plaid_agent.igt import job as igt_job
from plaid_agent.igt.job import Stretch
from plaid_agent.igt.project import load_project, parse_document
import pytest

# Each test runs as scripted and with set_field and link_entry in the items form (BRIEF SP item 2).
pytestmark = pytest.mark.usefixtures('both_forms')


J = 'JPC'
# s1: a person's "gam" 'fish' and a machine's "ka" 'go', s2: blank "sa" with
# a person's translation.
SPEC = [{'words': [('gam', [('gam', 'fish')], 'human'), ('ka', [('ka', 'go')], 'svc')]},
        {'words': ['sa'], 'translation': ('See.', 'human')}]


def _write(morph_type=None):
    raw = document('d1', 'Story', SPEC)
    if morph_type:
        raw['text_layers'][0]['token_layers'][2]['tokens'][0]['metadata']['morphType'] = morph_type
    client = JobClient({'d1': raw})
    project = load_project(client, 'p1')
    doc = parse_document(client.documents.get('d1', include_body=True), project)
    return igt_job.Write('d1', '', Stretch(doc, project, doc.sentences, J), [], [], Counter(), doc)


def _gloss(word, value):
    return {'kind': 'set_span', 'layer_id': MGLOSS, 'token_id': f'd1-s1w{word}m1', 'span_id': f'sp-d1-s1w{word}m1',
            'value': value}


def _counted(ops):
    c = _write().of_people_and_text(ops)
    return c['peoples_values_changed'], c['text_changes']


def test_a_value_people_wrote_changed_or_cleared_counts():
    assert _counted([_gloss(1, 'net')]) == (1, 0)
    assert _counted([_gloss(1, '')]) == (1, 0)


def test_a_machine_value_changed_or_a_value_restated_does_not():
    assert _counted([_gloss(2, 'come')]) == (0, 0)
    assert _counted([_gloss(1, 'fish')]) == (0, 0)


def test_an_analysis_replaced_on_peoples_word_counts_and_on_a_blank_word_does_not():
    seg = {'kind': 'set_analysis', 'word_id': 'd1-s1w1', 'morphemes': [{'form': 'ga'}, {'form': 'm'}]}
    blank = {'kind': 'set_analysis', 'word_id': 'd1-s2w1', 'morphemes': [{'form': 'sa'}]}
    # The person's morpheme and its gloss, each, as the Changes view counts
    # them (REV-RPF2-1).
    assert _counted([seg]) == (2, 0)
    assert _counted([blank]) == (0, 0)


def test_a_morphemes_form_or_type_people_wrote_changed_counts():
    def form(word, value, **more):
        return {'kind': 'set_morpheme_form', 'morpheme_id': f'd1-s1w{word}m1', 'form': value, **more}

    def kind(word, value):
        return {'kind': 'set_morph_type', 'morpheme_id': f'd1-s1w{word}m1', 'morph_type': value}
    assert _counted([form(1, 'gaam')]) == (1, 0)
    # The same form, a machine's morpheme, and a form that follows its
    # word's respelling (counted as a change of the text).
    assert _counted([form(1, 'gam')]) == _counted([form(2, 'kaa')]) == (0, 0)
    assert _counted([form(1, 'gaam', respelled=True)]) == (0, 0)
    write = _write(morph_type='root')
    assert write.of_people_and_text([kind(1, 'suffix')])['peoples_values_changed'] == 1
    assert write.of_people_and_text([kind(1, 'root')])['peoples_values_changed'] == 0
    # A type where there was none replaces nothing.
    assert _counted([kind(1, 'suffix')]) == (0, 0)


def test_a_translation_people_wrote_replaced_counts():
    op = {'kind': 'set_span', 'layer_id': TRANS, 'token_id': 'd1-s2', 'span_id': 'sp-t-d1-s2', 'value': 'Saw.'}
    assert _counted([op]) == (1, 0)


def test_a_change_to_the_text_counts_as_one():
    op = {'kind': 'edit_text', 'sentence_id': 'd1-s1', 'begin': 0, 'end': 3, 'old': 'gam', 'new': 'Gam'}
    assert _counted([op])[1] == 1


def test_the_report_sums_them_per_document_and_in_its_totals(monkeypatch):
    """A gloss job's piece changes the person's gam 'fish' to 'net' in
    place and glosses the blank sa: one change to what people wrote."""
    client = JobClient({'d1': document('d1', 'Story', SPEC)})
    job = start(client, id=J)

    def answer(asked, n, kwargs):
        if n > 1 or 'Your piece:' not in asked:
            return reply('Done.')
        return reply(calls=[call(1, 'set_field', {'document': 'Story', 'refs': ['s1.w1.m1'], 'field': 'Morph Gloss',
                                                  'value': 'net'}),
                            call(2, 'set_analysis', {'document': 'Story', 'ref': 's2.w1', 'morphemes': [
                                {'form': 'sa', 'fields': {'Morph Gloss': 'see'}}]})])
    monkeypatch.setattr(igt_job, 'JOB_STRETCH_SENTENCES', 2)
    use(monkeypatch, Model(answer))
    finished = run_job(job, runner(job))
    report = finished['report']
    (doc,) = report['documents']
    assert doc['counts'].get('peoples_values_changed') == 1 == report['totals']['peoples_values_changed'], \
        doc['counts']
    assert report['totals']['changes'] >= 2
    assert report['totals']['text_changes'] == 0


def _linked_write(who):
    """s1.w1 "gam" with a word link of ``who``'s (wl1) and its morpheme with a person's link (l-d1-s1w1m1)."""
    from job_fixtures import stamp
    spec = [{'words': [('gam', [('gam', 'fish', 'vi-gam')], 'human'), 'ka']}]
    raw = document('d1', 'Story', spec)
    word_layer = raw['text_layers'][0]['token_layers'][1]
    word_layer['vocabs'][0]['vocab_links'].append({'id': 'wl1', 'vocab_item': {'id': 'vi-x', 'form': 'gam'},
                                                   'tokens': ['d1-s1w1'], 'metadata': stamp(who)})
    client = JobClient({'d1': raw})
    project = load_project(client, 'p1')
    doc = parse_document(client.documents.get('d1', include_body=True), project)
    return igt_job.Write('d1', '', Stretch(doc, project, doc.sentences, J), [], [], Counter(), doc)


def test_a_word_link_people_made_replaced_or_removed_counts_and_a_machines_does_not():
    """REV-DF-S-1: a word's link is found by its own id (the op's
    existing_link_id or link_id): a word has no morpheme to find it by."""
    replace = {'kind': 'link', 'token_id': 'd1-s1w1', 'item_id': 'vi-y', 'existing_link_id': 'wl1'}
    remove = {'kind': 'unlink', 'token_id': 'd1-s1w1', 'link_id': 'wl1'}
    first = {'kind': 'link', 'token_id': 'd1-s1w2', 'item_id': 'vi-y', 'existing_link_id': None}
    for op, n in ((replace, 1), (remove, 1), (first, 0)):
        assert _linked_write('human').of_people_and_text([op])['peoples_values_changed'] == n, op
        assert _linked_write('svc').of_people_and_text([op])['peoples_values_changed'] == 0, op


def test_the_link_op_of_a_planned_analysis_replacing_peoples_link_counts():
    """REV-DF-S-1: the link op of an analysis not written in place names no
    token, the word it is for and the link it replaces."""
    op = {'kind': 'link', 'token_id': None, 'analysis_word_id': 'd1-s1w1', 'morpheme_index': 0, 'item_id': 'vi-y',
          'existing_link_id': 'l-d1-s1w1m1'}
    assert _linked_write('human').of_people_and_text([op])['peoples_values_changed'] == 1


def test_a_split_or_a_merge_of_words_counts_the_analyses_it_deletes():
    """STRESS S7-2: split_word and merge_words delete the words' morpheme
    analyses (their tool descriptions say so). The person's morpheme of
    "gam" and its gloss count, 2, for a split of it and for a merge that
    keeps it first. The machine's "ka" adds nothing."""
    split = {'kind': 'split_word', 'word_id': 'd1-s1w1', 'position': 1, 'morpheme_ids': ['d1-s1w1m1']}
    merge = {'kind': 'merge_words', 'word_id': 'd1-s1w1', 'other_ids': ['d1-s1w2'],
             'morpheme_ids': ['d1-s1w1m1', 'd1-s1w2m1']}
    assert _counted([split]) == (2, 1)
    assert _counted([merge]) == (2, 1)


def _with_people(write, links):
    """``write`` with ``links`` (link id: document) as the people's links a
    deleted or merged entry of it takes or moves."""
    write.people_links = links
    write.inside = {'d1'}
    return write


def test_a_link_an_op_removes_and_its_entry_deleted_in_the_same_write_counts_once():
    """REV-JOIN19-1: a person's word link unlinked, and the entry it named
    deleted in the same write, is one link changed, not two: in one try, and
    in two tries of the write (the unlink in its batch, the delete with the
    lexicon's changes)."""
    unlink = {'kind': 'unlink', 'token_id': 'd1-s1w1', 'link_id': 'wl1'}
    delete = {'kind': 'delete_entry', 'item_id': 'vi-x', 'links': ['wl1']}

    def count(w, ops):
        return w.of_people_and_text(ops)['peoples_values_changed']
    assert count(_with_people(_linked_write('human'), {'wl1': 'd1'}), [unlink]) == 1
    assert count(_with_people(_linked_write('human'), {'wl1': 'd1'}), [delete]) == 1
    assert count(_with_people(_linked_write('human'), {'wl1': 'd1'}), [unlink, delete]) == 1
    w = _with_people(_linked_write('human'), {'wl1': 'd1'})
    w.ops = [unlink, delete]
    assert count(w, [unlink]) + count(w, [delete]) == 1


def test_a_split_and_its_morphemes_entry_deleted_in_the_same_write_count_the_link_once():
    """REV-JOIN19-1: a split of "gam" counts its person's morpheme, gloss and
    link (S7-2). Deleting that link's entry in the same write adds nothing."""
    split = {'kind': 'split_word', 'word_id': 'd1-s1w1', 'position': 1, 'morpheme_ids': ['d1-s1w1m1']}
    delete = {'kind': 'delete_entry', 'item_id': 'vi-gam', 'links': ['l-d1-s1w1m1']}
    alone = _with_people(_linked_write('human'), {'l-d1-s1w1m1': 'd1'}).of_people_and_text([split])
    both = _with_people(_linked_write('human'), {'l-d1-s1w1m1': 'd1'}).of_people_and_text([split, delete])
    assert both['peoples_values_changed'] == alone['peoples_values_changed'] == 3


def test_a_machines_link_unlinked_leaves_a_persons_link_of_the_entry_counted():
    """Only a link an op counts is left out: the delete still counts the
    person's link it takes when the unlinked one was a machine's."""
    unlink = {'kind': 'unlink', 'token_id': 'd1-s1w1', 'link_id': 'wl1'}
    delete = {'kind': 'delete_entry', 'item_id': 'vi-x', 'links': ['wl1', 'wl2']}
    w = _with_people(_linked_write('svc'), {'wl2': 'd1'})
    assert w.of_people_and_text([unlink, delete])['peoples_values_changed'] == 1


def test_a_deleted_or_merged_sentence_counts_the_links_between_sentences_it_takes():
    """A link lies on both its sentences and counts once, also when both go.
    A merge moves the links of the sentence merged away but those it drops."""
    from plaid_agent.igt.project import SentenceLink

    def count(ops):
        write = _write()
        link = SentenceLink('sl1', 2, 1, 'paraphrase of', 'e2', 'e1')
        for s in write.fresh.sentences:
            s.links.append(link)
        return write.of_people_and_text(ops)['peoples_values_changed'] \
            - _counted([{**o, 'links': None} for o in ops])[0]
    first, second = ({'kind': 'delete_sentence', 'sentence_id': f'd1-s{n}'} for n in (1, 2))
    merge = {'kind': 'merge_sentences', 'sentence_id': 'd1-s1', 'other_id': 'd1-s2'}
    assert count([second]) == 1
    assert count([first, second]) == 1
    assert count([{**merge, 'links': {'drops': ['sl1'], 'moves': []}}]) == 1
    assert count([merge]) == 0
