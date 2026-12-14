"""What the admin area's Model server tab is told besides the trainings: the
requests the models answered since ``serve`` started, the server's own
problems, the projects another account's server holds, and the last
training pass. All in memory and bounded, but the pass, which the records
keep."""

import fcntl

import pytest

from plaid_client import testing as servicetest
from plaid_client.services import ServiceRegistrationError

import igt_fake as F
from plaid_models import activity as act
from plaid_models.plugins import Plugins
from plaid_models.serve import ChannelService, Host
from plaid_models.trainer import Trainer
from test_serve import REQUEST, SyncClient, channel, request_doc, trained_home


def test_a_models_requests_are_noted_newest_first_with_how_each_ended(tmp_path):
    home = trained_home(tmp_path)
    host, svc = channel(home, servicetest.FakeClient([request_doc()], project=F.project()))
    assert servicetest.run(svc, REQUEST).errors == []
    gone = F.project()
    gone['text_layers'][0]['token_layers'][2]['span_layers'] = []
    _h, refused = channel(home, servicetest.FakeClient([request_doc()], project=gone))
    refused.host = host
    reason = 'The field this model was trained for is no longer a gloss field of this project.'
    assert servicetest.run(refused, REQUEST).errors == [reason]

    state = host.activity_state()
    failed, done = state['requests']
    assert (done['result'], done['reason'], done['projectId'], done['unitId'], done['fieldName'], done['task'],
            done['requester']) == ('done', None, F.PID, F.GLOSS, 'Gloss', 'gloss', 'asker@x.com')
    assert isinstance(done['ms'], int) and done['at']
    assert (failed['result'], failed['reason']) == ('failed', reason)
    # Nothing of what was asked: only these.
    assert set(done) == {'id', 'at', 'projectId', 'unitId', 'fieldName', 'task', 'requester', 'result', 'reason',
                         'ms'}
    assert state['tasks'] == [{'task': 'gloss', 'requests': 2, 'failed': 1}]


def test_a_request_stopped_or_forgotten_says_so():
    activity = act.Activity()
    r = activity.request(servicetest.Helper(), project_id='p', unit_id='u', field_name='G', task='gloss',
                         requester=None)
    r.helper.stopped()
    r.end()
    activity.request(servicetest.Helper(), project_id='p', unit_id='u', field_name='G', task='gloss',
                     requester=None).end()
    assert [e['result'] for e in activity.state()['requests']] == ['gone', 'stopped']


def test_the_requests_kept_are_bounded_and_the_counts_are_not():
    activity = act.Activity()

    def ask(fail):
        r = activity.request(servicetest.Helper(), project_id='p', unit_id='u', field_name=None,
                             task='translation', requester='a@x.com')
        if fail:
            r.helper.error(f'failure {fail}')
        else:
            r.helper.complete({})

    for i in range(1, 8):
        ask(i)
    for _ in range(act.REQUESTS + 50):
        ask(None)
    ask(8)
    state = activity.state()
    # The last 200, and besides them the last failures of the task, each once
    # and newest first.
    assert len(state['requests']) == act.REQUESTS + act.FAILURES - 1
    failed = [r['reason'] for r in state['requests'] if r['result'] == 'failed']
    assert failed == ['failure 8', 'failure 7', 'failure 6', 'failure 5', 'failure 4']
    ids = [r['id'] for r in state['requests']]
    assert ids == sorted(set(ids), reverse=True)
    assert state['tasks'] == [{'task': 'translation', 'requests': act.REQUESTS + 58, 'failed': 8}]


def test_a_send_that_raises_is_not_noted_as_answered():
    class Broken(servicetest.Helper):
        def complete(self, data=None):
            raise OSError('gone')

    activity = act.Activity()
    r = activity.request(Broken(), project_id='p', unit_id='u', field_name=None, task='gloss', requester=None)
    with pytest.raises(OSError):
        r.helper.complete({})
    r.end()
    assert [e['result'] for e in activity.state()['requests']] == ['gone']


def test_an_event_is_counted_into_the_earlier_one_of_its_kind_and_a_standing_fault_is_not():
    activity = act.Activity()
    for pid in ('a', 'b', 'a'):
        activity.problem(act.DISCONNECTED, pid)
    activity.problem(act.RECONNECTED, 'a')
    [back, lost] = activity.state()['problems']
    assert (lost['kind'], lost['count'], lost['projectIds']) == (act.DISCONNECTED, 3, ['a', 'b'])
    assert (back['kind'], back['count']) == (act.RECONNECTED, 1)
    # Two standing faults found at each check, in turn: one entry each, with
    # no count, the last found first.
    for _ in range(5):
        activity.problem(act.PLUGIN, 'a', plugin='cwomp')
        activity.problem(act.NO_PROJECTS)
    problems = activity.state()['problems']
    assert [(p['kind'], p['count']) for p in problems] == [
        (act.NO_PROJECTS, None), (act.PLUGIN, None), (act.RECONNECTED, 1), (act.DISCONNECTED, 3)]
    assert problems[1]['plugin'] == 'cwomp'
    # Another plug-in is another entry, and the entries are bounded.
    for i in range(act.PROBLEMS + 5):
        activity.problem(act.PLUGIN, None, plugin=f'p{i}')
    assert len(activity.state()['problems']) == act.PROBLEMS


def test_a_connection_lost_and_back_is_noted(tmp_path):
    host = Host(None, trained_home(tmp_path), Plugins(), log=lambda m: None)
    host._on_status('disconnected', 'p1', 'Connection reset')
    host._on_status('registered', 'p1', None)
    host._on_status('reconnected', 'p1', None)
    assert [p['kind'] for p in host.activity_state()['problems']] == [act.RECONNECTED, act.DISCONNECTED]


def test_a_project_another_accounts_server_holds_is_named_with_that_account(tmp_path):
    home = trained_home(tmp_path)
    sync = SyncClient(F.project())

    def refuse(pid, info, handler, extras, on_status=None):
        raise ServiceRegistrationError(f"Cannot serve '{info['service_id']}' on project {pid}: HTTP 403", status=403)

    sync.messages.serve = refuse
    sync.services = [{'service_id': 'trained-models', 'online': True, 'claimed_by_you': False,
                      'claimed_by_name': 'Ada'}]
    host = Host(None, home, Plugins(), sync_client=sync, log=lambda m: None)
    host.sync()
    state = host.activity_state()
    assert state['held'] == [{'projectId': F.PID, 'holder': 'Ada'}]
    # The model's own service was refused too: that one is a problem.
    assert [p['kind'] for p in state['problems']] == [act.REFUSED]
    # A refusal that is no claim of another account is a problem, not a held project.
    sync.services = []
    host._note_refused_control('other', ServiceRegistrationError('HTTP 404', status=404))
    assert host.activity_state()['held'] == [{'projectId': F.PID, 'holder': 'Ada'}]
    [refused] = host.activity_state()['problems']
    assert (refused['kind'], refused['count'], refused['projectIds']) == (act.REFUSED, 2, [F.PID, 'other'])


def test_a_plug_in_that_cannot_load_is_a_problem(tmp_path, monkeypatch):
    home = trained_home(tmp_path)
    host = Host(None, home, Plugins(), sync_client=SyncClient(F.project()), log=lambda m: None)

    def broken(name):
        raise RuntimeError('no such module')

    monkeypatch.setattr(host.plugins, 'get', broken)
    host.sync()
    host.sync()
    # One entry however often it is found, naming the plug-in, and nothing of
    # the error, which the log has.
    [p] = host.activity_state()['problems']
    assert p == {'kind': act.PLUGIN, 'plugin': 'lookup', 'projectIds': [F.PID], 'projectCount': 1, 'count': None,
                 'at': p['at'], 'lastAt': p['lastAt'], 'overAt': None}
    # Found no more at a check: over.
    monkeypatch.undo()
    host.sync()
    assert host.activity_state()['problems'][0]['overAt']


def test_the_last_pass_says_how_it_started_and_what_came_of_its_fields(tmp_path):
    docs = [F.document(f'd{i}', [F.human_sentence('ev=house', 'gel+iyor=come+PROG', 'kedi=cat')] * 2)
            for i in range(12)]
    home = trained_home(tmp_path)
    first = home.records.last_pass()
    assert (first['kind'], first['ended'], first['trained'], first['kept'], first['failed'], first['skipped'],
            first['projectsFailed']) == ('nightly', 'finished', 1, 0, 0, 0, 0)
    assert first['startedAt'] and first['finishedAt']
    # Nothing changed: the field is decided and not trained.
    Trainer(F.FakeClient(F.project(), docs), home, Plugins(), 'lookup', log=lambda m: None).run()
    again = home.records.last_pass()
    assert (again['trained'], again['kept'], again['failed'], again['skipped']) == (0, 0, 0, 1)
    # Trained again by --now on the same data: no better, the model in use kept.
    Trainer(F.FakeClient(F.project(), docs), home, Plugins(), 'lookup', force=True, log=lambda m: None).run()
    now = home.records.last_pass()
    assert (now['kind'], now['trained'], now['kept']) == ('now', 0, 1)
    # A dry run records no pass.
    Trainer(F.FakeClient(F.project(), docs), home, Plugins(), 'lookup', dry_run=True, log=lambda m: None).run()
    assert home.records.last_pass() == now
    Trainer(F.FakeClient(F.project(), docs), home, Plugins(), 'lookup', asked_only=True, log=lambda m: None).run()
    assert home.records.last_pass()['kind'] == 'asked'


def test_the_host_answers_the_last_pass_and_whether_one_runs(tmp_path):
    home = trained_home(tmp_path)
    host = Host(None, home, Plugins(), log=lambda m: None)
    state = host.activity_state()
    assert state['lastPass']['kind'] == 'nightly' and state['passRunning'] is False
    # A pass that began and was killed: no end, and no pass holds the lock.
    home.records.begin_pass('nightly')
    assert host.activity_state()['lastPass']['finishedAt'] is None
    with open(home.path / 'train.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert host.activity_state()['passRunning'] is True
    assert set(state) == {'requests', 'tasks', 'failedLastHour', 'problemsLastHour', 'problems', 'held', 'lastPass', 'passRunning'}


def test_a_request_through_a_channel_service_hands_on_the_noting_helper(tmp_path):
    """The service sees a helper that answers as the real one: the request's
    project and requester, and its progress."""
    home = trained_home(tmp_path)
    host, svc = channel(home, servicetest.FakeClient([request_doc()], project=F.project()))
    seen = {}
    real = svc.plugin.handle

    def handle(model, data, helper, ctx):
        seen['requester'] = helper.requester_id
        return real(model, data, helper, ctx)

    svc.plugin.handle = handle
    helper = servicetest.run(ChannelService(host, svc.spec, svc.plugin), REQUEST)
    assert helper.errors == [] and seen['requester'] == 'asker@x.com'
    assert helper.beats


def test_a_pass_says_how_it_ended(tmp_path, monkeypatch):
    """A project that raised fails the pass and is counted, an error of the
    pass fails it, Ctrl+C stops it, and a pass that cannot begin is a
    failed one, never an older pass that went well."""
    home = trained_home(tmp_path)

    def trainer():
        return Trainer(F.FakeClient(F.project(), []), home, Plugins(), 'lookup', log=lambda m: None)

    def raises(error):
        def go(*a, **k):
            raise error
        return go

    t = trainer()
    monkeypatch.setattr(t, 'project_pass', raises(RuntimeError('a bug')))
    t.run()
    last = home.records.last_pass()
    assert (last['ended'], last['projectsFailed'], last['failed']) == ('failed', 1, 0) and last['finishedAt']

    t = trainer()
    monkeypatch.setattr(t, '_run', raises(RuntimeError('a bug')))
    with pytest.raises(RuntimeError):
        t.run()
    assert home.records.last_pass()['ended'] == 'failed'

    t = trainer()
    monkeypatch.setattr(t, '_run', raises(KeyboardInterrupt()))
    with pytest.raises(KeyboardInterrupt):
        t.run()
    assert home.records.last_pass()['ended'] == 'stopped'

    t = trainer()
    monkeypatch.setattr(t, '_check_server', raises(SystemExit('Another server.')))
    with pytest.raises(SystemExit):
        t.run()
    assert home.records.last_pass()['ended'] == 'failed'


def test_a_connection_that_came_back_ends_the_loss_and_a_new_loss_is_not_over():
    activity = act.Activity()
    activity.problem(act.DISCONNECTED, 'a')
    activity.problem(act.RECONNECTED, 'a')
    back, lost = activity.state()['problems']
    assert lost['overAt'] and back['overAt'] is None
    activity.problem(act.DISCONNECTED, 'b')
    assert activity.state()['problems'][0]['overAt'] is None


def test_a_check_ends_the_standing_problems_it_does_not_find_again():
    activity = act.Activity()
    activity.begin_check()
    activity.problem(act.PLUGIN, 'a', plugin='x')
    activity.problem(act.NO_PROJECTS)
    activity.end_check()
    assert [p['overAt'] for p in activity.state()['problems']] == [None, None]
    activity.begin_check()
    activity.problem(act.PLUGIN, 'a', plugin='x')
    activity.end_check()
    plugin, projects = activity.state()['problems']
    assert plugin['overAt'] is None and projects['overAt']
    # An event is never over by a check.
    activity.problem(act.REFUSED, 'a')
    activity.begin_check()
    activity.end_check()
    assert activity.state()['problems'][0]['overAt'] is None


def test_the_failures_of_the_last_hour_are_counted(monkeypatch):
    activity = act.Activity()
    clock = [1000.0]
    monkeypatch.setattr(act.time, 'monotonic', lambda: clock[0])

    def fail():
        activity.request(servicetest.Helper(), project_id='p', unit_id='u', field_name=None, task='gloss',
                         requester=None).helper.error('no')

    fail()
    clock[0] += act.LAST_HOUR + 1
    fail()
    fail()
    state = activity.state()
    assert state['failedLastHour'] == 2 and state['tasks'][0]['failed'] == 3


def test_a_problem_names_twenty_projects_and_counts_them_all():
    activity = act.Activity()
    for i in range(25):
        activity.problem(act.DISCONNECTED, f'p{i}')
    [p] = activity.state()['problems']
    assert len(p['projectIds']) == act.PROJECT_NAMES and p['projectCount'] == 25


def test_the_problems_of_the_last_hour_are_counted_a_connection_back_aside(monkeypatch):
    activity = act.Activity()
    clock = [1000.0]
    monkeypatch.setattr(act.time, 'monotonic', lambda: clock[0])
    activity.problem(act.NO_PROJECTS)
    clock[0] += act.LAST_HOUR + 1
    activity.problem(act.DISCONNECTED, 'a')
    activity.problem(act.RECONNECTED, 'a')
    state = activity.state()
    assert state['problemsLastHour'] == 1 and len(state['problems']) == 3
    assert all(not k.startswith('_') for p in state['problems'] for k in p)
