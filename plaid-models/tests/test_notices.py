"""The notice a training posts to its project's maintainers: one per
training, of four kinds, a failure only when the previous training did not
fail the same way, and never a reason for a pass to fail."""

from dataclasses import replace

import pytest
from plaid_client.http import PlaidAPIError

import igt_fake as F
from plaid_models import notices, settings
from plaid_models.home import Home
from plaid_models.plugins import Plugins
from plaid_models.settings import DEFAULTS
from plaid_models.split import hash_fraction
from plaid_models.tasks import GLOSS, SPEECH, TRANSLATION
from plaid_models.trainer import TRAINING, Trainer
from test_lifecycle import Exits
from test_trainer import Spy, docs, trainer


def logged_trainer(client, home, lines, plugin='lookup', spy=None, **kw):
    made = {'spy': spy} if spy else {}
    if isinstance(plugin, Exits):
        made, plugin = {'exits': plugin}, 'exits'
    return Trainer(client, home, Plugins(made=made), plugin, log=lines.append, **kw)


def kinds(client):
    return [kw['kind'] for _, kw in client.notices]


def test_a_first_model_posts_one_notice_with_its_score_and_link(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    spy = Spy()
    spy.accuracy = [0.856]
    trainer(client, home, 'spy', spy).run()
    run_id = home.records.active(F.PID, F.GLOSS).run_id
    # The run's own count of test words, and of the test sentences they are in, as the Models tab counts them.
    words = home.records.last_run(F.PID, F.GLOSS)['scores']['words']
    sentences = home.records.last_run(F.PID, F.GLOSS)['split']['held_out']
    [(pid, kw)] = client.notices
    assert pid == F.PID
    assert kw == {
        'kind': 'models.first-model', 'to': 'maintainers',
        'title': 'The first word analysis model for Gloss is in use',
        'body': f'Score: 86%. Tested on {sentences} sentence{"" if sentences == 1 else "s"} ({words} words).',
        'link': f'/igt/projects/{F.PID}?tab=models&training={run_id}',
        'data': {'task': 'gloss', 'unitId': F.GLOSS, 'field': 'Gloss', 'runId': run_id,
                 'metric': 'wordAccuracy', 'score': 0.856, 'testCount': words, 'testSentences': sentences}}
    # A pass that trains nothing posts nothing.
    trainer(client, home, 'spy', spy).run()
    assert len(client.notices) == 1


def test_a_better_model_and_a_worse_one_each_post_their_kind_with_both_scores(tmp_path):
    held = sorted(f'd{i}' for i in range(60) if hash_fraction(f'd{i}') < 0.1)
    client = F.FakeClient(F.project(), docs(20))
    home = Home(tmp_path)
    spy = Spy()
    spy.accuracy = [0.8]
    trainer(client, home, 'spy', spy).run()
    client.docs.update({d['id']: d for d in docs(40) if d['id'] not in held})
    spy.accuracy = [0.9, 0.8]  # the candidate, then the incumbent
    trainer(client, home, 'spy', spy).run()
    client.docs.update({d['id']: d for d in docs(60) if d['id'] not in held})
    spy.accuracy = [0.7, 0.9]
    trainer(client, home, 'spy', spy).run()
    assert kinds(client) == ['models.first-model', 'models.new-model', 'models.not-better']
    new, worse = client.notices[1][1], client.notices[2][1]
    assert new['title'] == 'A new word analysis model for Gloss is in use'
    tested = [f"{r['split']['held_out']} sentence{'' if r['split']['held_out'] == 1 else 's'} ({r['scores']['words']} words)"
              for r in reversed(home.records.history(F.PID, F.GLOSS, 10))]
    assert new['body'] == f'Score: 90%. Previous model: 80%. Both tested on {tested[1]}.'
    assert new['data']['score'] == 0.9 and new['data']['previousScore'] == 0.8
    assert worse['title'] == 'The word analysis model for Gloss was trained again'
    assert worse['body'] == ('The current model stays. New model: 70%. Current model: 90%. '
                             f'Both tested on {tested[2]}.')
    assert worse['data']['runId'] == home.records.last_run(F.PID, F.GLOSS)['id']


def test_a_failure_posts_only_when_the_previous_training_did_not_fail_the_same_way(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    p = Exits()
    lines = []
    logged_trainer(client, home, lines, p).run()
    [(_, kw)] = client.notices
    run_id = home.records.last_run(F.PID, F.GLOSS)['id']
    assert kw['kind'] == 'models.training-failed'
    assert kw['title'] == 'The word analysis model for Gloss failed to train'
    assert kw['body'] == 'It stopped on an error: train_retrieval.py failed (exit 1).'
    assert kw['data'] == {'task': 'gloss', 'unitId': F.GLOSS, 'field': 'Gloss', 'runId': run_id,
                          'failure': 'error', 'failureDetail': 'train_retrieval.py failed (exit 1).'}
    assert kw['link'].endswith(f'training={run_id}')
    # The same code again, night after night: nothing more.
    for _ in range(2):
        logged_trainer(client, home, lines, p, force=True).run()
    assert len(home.records.history(F.PID, F.GLOSS, 10)) == 3
    assert len(client.notices) == 1
    assert '  Its previous training failed the same way: no notice.' in lines
    # A success between two failures: the next failure posts again.
    p.fail = False
    logged_trainer(client, home, lines, p, force=True).run()
    p.fail = True
    logged_trainer(client, home, lines, p, force=True).run()
    assert kinds(client) == ['models.training-failed', 'models.first-model', 'models.training-failed']


def test_a_failure_with_another_code_posts_again(tmp_path):
    class OutOfMemory(Exits):
        def train(self, examples, workdir, ctx, log):
            raise RuntimeError('CUDA out of memory. Tried to allocate 2.00 GiB')
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    logged_trainer(client, home, [], Exits()).run()
    logged_trainer(client, home, [], OutOfMemory(), force=True).run()
    assert kinds(client) == ['models.training-failed'] * 2
    assert client.notices[1][1]['body'] == 'Training ran out of GPU memory.'
    assert client.notices[1][1]['data']['failure'] == 'out-of-memory'
    assert 'failureDetail' not in client.notices[1][1]['data']


def _left_training(home, eligible=24):
    run_id = home.records.add_run(project_id=F.PID, field_id=F.GLOSS, field_name='Gloss', plugin='lookup',
                                  plugin_version='1', status=TRAINING, eligible=eligible, digest='x')
    home.records.set_state(F.PID, F.GLOSS, TRAINING, None, eligible)
    return run_id


def test_a_training_a_killed_pass_left_notifies_as_interrupted_once(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run_id = _left_training(home)
    # A pass that reaches no project still closes it, and notifies.
    trainer(client, home).run(['another-project'])
    [(pid, kw)] = client.notices
    assert pid == F.PID and kw['kind'] == 'models.training-failed'
    assert kw['body'] == 'It was stopped before it finished.'
    assert kw['data']['failure'] == 'interrupted' and kw['data']['runId'] == run_id
    # Killed again the same way: no second notice.
    _left_training(home)
    trainer(client, home).run(['another-project'])
    assert len(client.notices) == 1


def test_a_refused_post_is_one_log_line_and_changes_nothing(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    client.notify_error = PlaidAPIError('HTTP 403 Forbidden at x', status=403, response_data={'error': 'no'})
    home = Home(tmp_path)
    lines = []
    logged_trainer(client, home, lines).run()
    assert home.records.active(F.PID, F.GLOSS) is not None
    refused = [ln for ln in lines if 'was not posted' in ln]
    assert len(refused) == 1 and 'HTTP 403' in refused[0]


def test_a_server_without_the_route_is_said_once_per_process(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    client.notify_error = PlaidAPIError('HTTP 404 Not Found at x', status=404,
                                        response_data={'message': 'Not Found'})
    home = Home(tmp_path)
    lines = []
    logged_trainer(client, home, lines).run()
    client.docs.update({d['id']: d for d in docs(12, prefix='g')})
    logged_trainer(client, home, lines).run()
    assert len(home.records.history(F.PID, F.GLOSS, 10)) == 2
    said = [ln for ln in lines if 'no notifications' in ln]
    assert said == ['This Plaid server has no notifications: no notice is posted to maintainers.']
    assert not [ln for ln in lines if 'was not posted' in ln]


def test_an_unknown_project_is_no_old_server(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    client.notify_error = PlaidAPIError('HTTP 404 Project not found at x', status=404,
                                        response_data={'error': 'Project not found'})
    lines = []
    logged_trainer(client, Home(tmp_path), lines).run()
    assert [ln for ln in lines if 'was not posted' in ln] and not notices._said_too_old


def test_no_notify_and_the_setting_post_nothing(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    trainer(client, Home(tmp_path / 'a'), notify=False).run()
    settings.use(replace(DEFAULTS, notify=False))
    trainer(client, Home(tmp_path / 'b')).run()
    trainer(client, Home(tmp_path / 'c'), dry_run=True).run()
    assert client.notices == []


def test_the_cli_takes_no_notify_and_train_now_does_not_pass_it_on():
    from plaid_models.cli import parser, train_argv
    args = parser().parse_args(['train', '--url', 'u', '--token-file', 't', '--no-notify'])
    assert args.no_notify
    serve = parser().parse_args(['serve', '--url', 'u', '--token-file', 't'])
    assert '--no-notify' not in train_argv(serve, 'p')


def test_the_setting_is_true_or_false(tmp_path):
    (tmp_path / 'settings.toml').write_text('notify = false\n')
    assert settings.load_home(tmp_path).notify is False
    (tmp_path / 'settings.toml').write_text('notify = 1\n')
    with pytest.raises(SystemExit, match='notify must be true or false'):
        settings.load_home(tmp_path)


def test_rescore_posts_nothing(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    client.notices.clear()
    trainer(client, home).rescore()
    assert client.notices == []


@pytest.mark.parametrize('task, kind, field, scores, previous, title, body', [
    (TRANSLATION, notices.NEW_MODEL, 'Free', {'chrf': 41.44, 'sentence_count': 8}, {'chrf': 38.0},
     'A new translation model for Free is in use',
     'Score: chrF 41.4. Previous model: chrF 38.0. Both tested on 8 sentences.'),
    (SPEECH, notices.NOT_BETTER, 'Alignment', {'cer': 0.2, 'segment_count': 1}, {'cer': 0.183},
     'The speech-to-text model was trained again',
     'The current model stays. New model: CER 20.0%. Current model: CER 18.3%. Both tested on 1 segment.'),
    (SPEECH, notices.FIRST_MODEL, 'Alignment', {'cer': 0.25}, None,
     'The first speech-to-text model is in use', 'Score: CER 25.0%.'),
    (GLOSS, notices.NEW_MODEL, 'Gloss', {'word_accuracy': 0.5}, None,
     'A new word analysis model for Gloss is in use', 'Score: 50%.'),
    (GLOSS, notices.NOT_BETTER, 'Gloss', {}, None,
     'The word analysis model for Gloss was trained again', 'The current model stays.'),
])
def test_each_task_words_its_title_and_score(task, kind, field, scores, previous, title, body):
    n = notices.notice(kind, project_id='p', task=task, unit_id='u', field=field, run_id='r',
                       scores=scores, previous_scores=previous)
    assert (n['title'], n['body']) == (title, body)
    assert n['data']['metric'] == {GLOSS: 'wordAccuracy', TRANSLATION: 'chrf', SPEECH: 'cer'}[task]


def test_a_speech_model_that_transcribed_nothing_says_so():
    n = notices.notice(notices.FAILED, project_id='p', task=SPEECH, unit_id='u', field='A', run_id='r',
                       reason='predicts-nothing')
    assert n['title'] == 'The speech-to-text model failed to train'
    assert n['body'] == 'Its model transcribed nothing, so it will not be used.'


def test_a_notice_that_cannot_be_made_is_one_log_line_and_changes_nothing(tmp_path, monkeypatch):
    def broken(*a, **kw):
        raise ValueError('bad\nnotice')
    monkeypatch.setattr(notices, 'notice', broken)
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    lines = []
    logged_trainer(client, home, lines).run()
    assert home.records.active(F.PID, F.GLOSS) is not None and client.notices == []
    [line] = [ln for ln in lines if 'No notice' in ln]
    assert '\n' not in line and line.endswith('ValueError: bad notice')


def test_a_refusal_whose_message_has_lines_is_still_one_line(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    client.notify_error = RuntimeError('first\nsecond')
    lines = []
    logged_trainer(client, Home(tmp_path), lines).run()
    [line] = [ln for ln in lines if 'was not posted' in ln]
    assert line.endswith('RuntimeError: first second')


def test_a_failure_after_an_old_failed_record_with_no_reason_is_an_error_again(tmp_path):
    """A home from before reasons were recorded: its failed run reads as an
    error, so a new error posts nothing and another code posts."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    old = home.records.add_run(project_id=F.PID, field_id=F.GLOSS, field_name='Gloss', plugin='exits',
                               plugin_version='1', status='failed', eligible=24, digest='x')
    assert home.records.run(old)['reason'] is None
    logged_trainer(client, home, [], Exits(), force=True).run()
    assert client.notices == []
    _left_training(home)
    trainer(client, home).run(['another-project'])
    assert kinds(client) == ['models.training-failed']
    assert client.notices[0][1]['data']['failure'] == 'interrupted'


def test_a_failure_body_says_each_failure_code_as_the_page_does():
    from plaid_models.notices import failure_body
    assert failure_body('gloss', 'not-started', None) == 'The model server could not start it.'
    assert failure_body('speech-to-text', 'not-scored', None) == \
        'Its model got no score on the test segments, so it will not be used.'
