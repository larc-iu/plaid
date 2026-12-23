"""A sentence the job's own text edit made is recorded as worked once the
piece after the edit has run: the walk never takes it for one nobody has
worked, which would offer a model the same edit again, without end."""

import pytest

from fixtures import TRANS
from job_fixtures import Model, call, reply, runner, start, use
from test_job_vouched_later import J, Story

from plaid_agent.core.job import run_job
from plaid_agent.igt import job as igt_job


def _job(monkeypatch, tool, args, sentences=(('ka', 'ta'), ('sa',)), **plan):
    """A model that makes the edit in every piece that is offered it."""
    story = Story(monkeypatch, [list(s) for s in sentences])
    job = start(story.client, 'Add The end to the document.', id=J, edits_text=True, **plan)
    pieces = []

    def answer(asked, n, kwargs):
        if 'Your piece' not in asked:
            return reply('Done.')
        if n == 1:
            pieces.append('after' if igt_job.AFTER_TEXT_LINE in asked else 'piece')
            assert len(pieces) < 9, 'the same edit without end'
            if tool in {t['function']['name'] for t in kwargs.get('tools') or []}:
                return reply(calls=[call(1, tool, {'document': 'Story', **args})])
        return reply('Added it.')
    use(monkeypatch, Model(answer))
    finished = run_job(job, runner(job))
    assert finished['state'] == 'done', finished.get('reason')
    (doc,) = finished['report']['documents']
    return story, finished['report'], doc, pieces


@pytest.mark.parametrize('fills', [(TRANS,), ()], ids=['fills', 'fills-nothing'])
def test_a_sentence_added_at_the_end_is_added_once_and_nothing_is_left_undone(monkeypatch, fills):
    story, report, doc, pieces = _job(monkeypatch, 'append_text', {'text': 'The end.'}, plan='document', fills=fills)
    assert story.sentences == [['ka', 'ta'], ['sa'], ['The', 'end']]
    assert pieces == (['piece', 'after'] if fills else ['piece'])
    assert 'ran_out' not in doc['counts'], doc['counts']
    assert 'the rest was not done' not in (report.get('notice') or ''), report['notice']
    assert doc['done'] == doc['targets'] == 3


def test_a_sentence_a_retype_makes_is_not_worked_again(monkeypatch):
    story, report, doc, pieces = _job(monkeypatch, 'retype_sentence', {'ref': 's2', 'text': 'sa.\nmi lu.'},
                                      plan='document', fills=(TRANS,))
    assert story.sentences == [['ka', 'ta'], ['sa'], ['mi', 'lu']]
    assert pieces == ['piece', 'after'] and 'ran_out' not in doc['counts']


def test_sentences_still_to_work_before_the_added_one_are_worked(monkeypatch):
    """In stretches: the first adds the sentence at the end of the document,
    and the sentences between are still taken."""
    monkeypatch.setattr(igt_job, 'JOB_STRETCH_SENTENCES', 1)
    from plaid_agent.igt import toolkit
    monkeypatch.setattr(toolkit, 'sentences_piece_tools',
                        lambda *a, **kw: {t['function']['name'] for t in toolkit.TOOLS})
    story = Story(monkeypatch, [['ka'], ['sa'], ['ta']])
    job = start(story.client, 'Add The end once.', id=J, edits_text=True, fills=(TRANS,))
    asked_of = []

    def answer(asked, n, kwargs):
        if 'Your piece' not in asked or n > 1:
            return reply('Done.')
        asked_of.append(asked.split('Your piece: ')[1].split('.')[0])
        if len(asked_of) == 1:
            return reply(calls=[call(1, 'append_text', {'document': 'Story', 'text': 'The end.'})])
        return reply('Nothing to add.')
    use(monkeypatch, Model(answer))
    assert run_job(job, runner(job))['state'] == 'done'
    assert asked_of == ['s1', 's4', 's2', 's3']
