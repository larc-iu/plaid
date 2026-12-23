"""The consistency pass knows every word the job wrote, whichever of its
pieces wrote it last: a word a text edit added, analysed by the piece after
the edit in a sentence the job had finished, and a word a later piece
corrected."""

from job_fixtures import JobClient, Model, call, document, reply, runner, start, use

from plaid_agent.core.job import run_job
from plaid_agent.igt import job as igt_job

J = 'JVL'


class Story:
    """The document as the job's writes leave it: its words by sentence, and
    the gloss of each one analysed. Every write moves its version."""

    def __init__(self, monkeypatch, sentences):
        self.sentences, self.glosses, self.version = sentences, {}, 1
        self.client = JobClient({'d1': self.raw()})
        real = igt_job.execute_plan

        def execute(c, ops, **kw):
            self.version += 1
            for o in ops:
                if o['kind'] == 'edit_text' and not o.get('sentence_id'):
                    self.sentences.append(o['new'].strip().rstrip('.').split())
                elif o['kind'] == 'edit_text':
                    first, *made = o['new'].splitlines()
                    self.sentences[int(o['sentence_id'].split('-s')[1]) - 1] = first.rstrip('.').split()
                    # Added last here, wherever the text has them: their ids are new.
                    self.sentences += [line.rstrip('.').split() for line in made]
                elif o['kind'] == 'set_analysis':
                    self.glosses[o['word_id']] = o['morphemes'][0]['fields'][0]['value']
                elif o['kind'] == 'set_span':
                    self.glosses[o['token_id'][:-2]] = o['value']
            self.client.after_write['d1'] = self.raw()
            if any(o['kind'] == 'edit_text' for o in ops):
                # The fake has no text server: the edit is taken as written.
                self.client.writes.append('edit')
                self.client._holder('d1')['documents']['d1'] = self.raw()
                self.client.document_versions['d1'] = self.version
                return {}
            return real(c, ops, **kw)
        monkeypatch.setattr(igt_job, 'execute_plan', execute)

    def raw(self):
        def word(wid, form):
            return (form, [(form, self.glosses[wid])], J) if wid in self.glosses else form
        return document('d1', 'Story', [{'words': [word(f'd1-s{i}w{k}', f) for k, f in enumerate(words, start=1)]}
                                        for i, words in enumerate(self.sentences, start=1)], version=self.version)


def _gloss(i, ref, gloss, form='sa'):
    return call(i, 'set_analysis', {'document': 'Story', 'ref': ref, 'morphemes': [
        {'form': form, 'fields': {'Morph Gloss': gloss}}]})


def _consistent(finished, gloss, count):
    part = finished['report']['harmonize']
    assert part['left'] == [], part
    ((moved,),) = [[(c['form'], c['to'], a['analysis'], a['count']) for a in c['from']] for c in part['changed']]
    assert moved == ('sa', 'sa ‘one’', f'sa ‘{gloss}’', count), part


def test_a_word_added_by_a_text_edit_is_made_consistent_with_the_rest(monkeypatch):
    story = Story(monkeypatch, [['sa', 'sa', 'sa'], ['ka']])
    job = start(story.client, 'Add sa to s2 and gloss everything.', id=J, plan='document', edits_text=True)

    def answer(asked, n, kwargs):
        if n > 1 or 'Your piece' not in asked:
            return reply('Done.')
        if igt_job.AFTER_TEXT_LINE in asked:
            return reply(calls=[_gloss(1, 's2.w2', 'two')])
        return reply(calls=[*[_gloss(i, f's1.w{i}', 'one') for i in (1, 2, 3)],
                            call(4, 'retype_sentence', {'document': 'Story', 'ref': 's2', 'text': 'ka sa.'})])
    use(monkeypatch, Model(answer))
    finished = run_job(job, runner(job))
    assert finished['state'] == 'done', finished.get('reason')
    _consistent(finished, 'two', 1)
    assert story.glosses['d1-s2w2'] == 'one'


def test_a_word_a_later_piece_corrected_is_the_jobs_own(monkeypatch):
    monkeypatch.setattr(igt_job, 'JOB_STRETCH_SENTENCES', 5)
    story = Story(monkeypatch, [['sa']] * 7)
    job = start(story.client, 'Gloss everything.', id=J)

    def answer(asked, n, kwargs):
        if n > 1 or 'Your piece' not in asked:
            return reply('Done.')
        if 's6' in asked.split('Your piece')[1]:
            return reply(calls=[_gloss(1, 's6.w1', 'one'), _gloss(2, 's7.w1', 'one'), _gloss(3, 's1.w1', 'two')])
        return reply(calls=[_gloss(i, f's{i}.w1', 'one') for i in range(1, 6)])
    use(monkeypatch, Model(answer))
    finished = run_job(job, runner(job))
    assert finished['state'] == 'done', finished.get('reason')
    _consistent(finished, 'two', 1)
    assert set(story.glosses.values()) == {'one'}


def test_a_correction_of_a_word_a_person_changed_since_is_not_the_jobs_to_rewrite(monkeypatch):
    """A person sets s1's gloss between the pieces, as machine work is
    confirmed by hand. The later piece's write there is not vouched for."""
    monkeypatch.setattr(igt_job, 'JOB_STRETCH_SENTENCES', 5)
    story = Story(monkeypatch, [['sa']] * 7)
    job = start(story.client, 'Gloss everything.', id=J)

    def answer(asked, n, kwargs):
        if n > 1 or 'Your piece' not in asked:
            return reply('Done.')
        if 's6' in asked.split('Your piece')[1]:
            return reply(calls=[_gloss(1, 's6.w1', 'one'), _gloss(2, 's7.w1', 'one'), _gloss(3, 's1.w1', 'two')])
        return reply(calls=[_gloss(i, f's{i}.w1', 'one') for i in range(1, 6)])
    use(monkeypatch, Model(answer))
    r = runner(job)
    walk = r.pending

    def pending(doc, project, document_id, every=False):
        if story.glosses.get('d1-s5w1') and story.glosses.get('d1-s1w1') == 'one':
            story.glosses['d1-s1w1'] = 'person'
            story.client.after_write['d1'] = story.raw()
        return walk(doc, project, document_id, every=every)
    r.pending = pending
    finished = run_job(job, r)
    assert finished['state'] == 'done', finished.get('reason')
    part = finished['report']['harmonize']
    assert part['changed'] == [] and [(x['reason'], x['analyses'][0]['count']) for x in part['left']] == [('changed', 1)], \
        part
    assert story.glosses['d1-s1w1'] == 'two'
