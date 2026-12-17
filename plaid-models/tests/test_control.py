"""The control channel of a project: its documents, a training's held-out
report in pages, Train now and Use this model, who may ask for which, and that
nothing of another project is ever answered."""

import copy
import fcntl

from plaid_client import testing as servicetest

import igt_fake as F
from plaid_models.home import Home
from plaid_models.plugins import Plugins
from plaid_models.serve import (ALREADY_IN_USE, FIELD_TRAINING, NO_RECIPE, NO_REPORT, NOT_A_MAINTAINER,
                                NOT_AN_ADMIN, NOT_KEPT, NOT_THIS_UNITS, NOT_TRAINED_HERE, ControlService, Host, control_extras,
                                field_training)
from plaid_models.trainer import Trainer

MAINTAINER, WRITER, ADMIN = 'keeper@x.com', 'writer@x.com', 'root@x.com'
WORDS = ['ev=house', 'gel+iyor=come+PROG', 'kedi=cat', 'su=water', 'bak+tı=look+PST']


def docs(n, prefix='d', per=20):
    """``n`` documents of ``per`` sentences: by default the held-out ones hold enough to split by document."""
    return [F.document(f'{prefix}{i}', [F.human_sentence(*[WORDS[(i + k + j) % 5] for j in range(3)])
                                        for k in range(per)]) for i in range(n)]


def project(pid, **kw):
    p = F.project(**kw)
    p['id'] = pid
    p['maintainers'], p['writers'] = [MAINTAINER], [WRITER]
    return p


class Sync:
    """projects.get/set_config and users.get over several projects."""

    def __init__(self, *projects):
        self.projects_by_id = {p['id']: p for p in projects}
        self.writes = []
        outer = self

        class Projects:
            def get(self, pid):
                return copy.deepcopy(outer.projects_by_id[pid])

            def set_config(self, pid, ns, key, value, audit_message=None):
                outer.writes.append((pid, key))
                outer.projects_by_id[pid]['config'].setdefault(ns, {})[key] = copy.deepcopy(value)

        class Users:
            def get(self, uid):
                return {'id': uid, 'is_admin': uid == ADMIN, 'display_name': uid.split('@')[0].title()}

        self.projects, self.users = Projects(), Users()


class Proc:
    def __init__(self):
        self.done = False

    def poll(self):
        return 0 if self.done else None


def setup(tmp_path, n_a=12, n_b=12, per=20):
    """Projects A and B trained in one home, a host whose sync client sees both."""
    home = Home(tmp_path / 'home')
    a, b = project('pa'), project('pb')
    for proj, ds in ((a, docs(n_a, per=per)), (b, docs(n_b, prefix='e', per=per))):
        client = F.FakeClient(proj, ds)
        client.others = {'pa': None, 'pb': None}  # listed, so neither is pruned as gone
        Trainer(client, home, Plugins(), 'lookup', log=lambda m: None).run()
    started = []

    def popen(argv, **kwargs):
        started.append(argv)
        return Proc()

    host = Host(None, home, Plugins(), sync_client=Sync(a, b), log=lambda m: None,
                train_command=lambda pid: ['train', '--project', pid], popen=popen)
    return home, host, started


def ask(host, pid, request, requester=MAINTAINER):
    helper = servicetest.Helper(project_id=pid)
    helper.requester_id = requester
    return servicetest.run(ControlService(host, pid), {**request, 'requester_id': requester}, helper)


def test_the_channel_declares_no_task_and_delegation():
    extras = control_extras()
    assert extras['tasks'] == [] and extras['delegation'] is True
    # The admin area tells a server that answers ``host`` by this, not by asking.
    assert extras['host'] == 2


def test_documents_answers_this_projects_split_only(tmp_path):
    _home, host, _ = setup(tmp_path)
    h = ask(host, 'pa', {'action': 'documents'}, requester=WRITER)
    assert h.errors == []
    [out] = h.results
    assert out['unit'] == 'document'
    assert {d['documentId'] for d in out['documents']} == {f'd{i}' for i in range(12)}
    d0 = next(d for d in out['documents'] if d['documentId'] == 'd0')
    assert d0['eligibleSentences'] == [{'unitId': F.GLOSS, 'count': 20}]
    assert set(out['heldOutDocuments']) <= {f'd{i}' for i in range(12)}


def test_documents_of_a_project_never_trained_is_empty(tmp_path):
    _home, host, _ = setup(tmp_path)
    host.sync_client.projects_by_id['pc'] = project('pc')
    assert ask(host, 'pc', {'action': 'documents'}).results == [
        {'unit': None, 'heldOutDocuments': [], 'updatedAt': None, 'documents': []}]


def test_a_report_comes_in_pages(tmp_path):
    home, host, _ = setup(tmp_path)
    [run] = home.records.runs('pa', F.GLOSS)
    h = ask(host, 'pa', {'action': 'report', 'run_id': run['id'], 'wrong_only': False, 'limit': 1}, WRITER)
    [page] = h.results
    assert page['unitId'] == F.GLOSS and page['runId'] == run['id']
    assert page['glossMer'] == 0.0 and page['segmentationF1'] == 1.0
    assert page['segmentationCorrectWords'] == page['glossCorrectAmongSegmentedWords'] == page['heldOutWords']
    assert page['heldOutSentences'] == run['split']['held_out'] and len(page['sentences']) == 1
    assert page['nextOffset'] == (1 if run['split']['held_out'] > 1 else None)
    assert page['sentences'][0]['documentId'] in run['split']['held_out_ids']
    # Every word right: nothing wrong to show by default.
    [wrong] = ask(host, 'pa', {'action': 'report', 'run_id': run['id']}).results
    assert wrong['total'] == 0 and wrong['sentences'] == [] and wrong['nextOffset'] is None


def test_a_report_of_another_projects_run_is_never_answered(tmp_path):
    home, host, _ = setup(tmp_path)
    [run_b] = home.records.runs('pb', F.GLOSS)
    assert home.report_path('pb', F.GLOSS, run_b['id']).is_file()
    for run_id in (run_b['id'], '../pb', None, 'nope'):
        h = ask(host, 'pa', {'action': 'report', 'run_id': run_id})
        assert h.errors == [NO_REPORT] and h.results == []


def test_a_request_through_another_projects_channel_is_refused(tmp_path):
    _home, host, _ = setup(tmp_path)
    helper = servicetest.Helper(project_id='pb')
    h = servicetest.run(ControlService(host, 'pa'), {'action': 'documents'}, helper)
    assert h.errors == ['This request is not for this project.']


def test_train_now_is_a_maintainers_and_waits_its_turn(tmp_path):
    home, host, started = setup(tmp_path)
    assert ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}, WRITER).errors == [NOT_A_MAINTAINER]
    assert started == [] and home.records.waiting_runs() == []
    [out] = ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}).results
    assert out['started'] is True and out['waiting'] is False and started == [['train', '--project', 'pa']]
    [asked] = home.records.waiting_runs('pa')
    assert asked['field_id'] == F.GLOSS and asked['snapshot'] == {'trigger': 'asked', 'asked': True, 'task': 'gloss',
                                                                  'asked_by': MAINTAINER, 'asked_by_name': 'Keeper'}
    # Another project asks while that pass runs: recorded, and not started.
    [out] = ask(host, 'pb', {'action': 'train', 'unit_id': F.GLOSS}, ADMIN).results
    assert out['started'] is False and out['waiting'] is True and len(started) == 1
    # Asking again records nothing more.
    ask(host, 'pb', {'action': 'train', 'unit_id': F.GLOSS}, ADMIN)
    assert len(home.records.waiting_runs('pb')) == 1
    # The pass over A ends without taking up its ask (it stopped early): the
    # ask fails, and B's pass starts at the next sync.
    host._trainings['pa'][0].done = True
    host._reap_trainings()
    assert home.records.waiting_runs('pa') == []
    assert host.start_waiting('pb') == 'pb' and started[-1] == ['train', '--project', 'pb']
    host._trainings['pb'][0].done = True
    host._reap_trainings()
    # A nightly pass holding the lock: the ask waits, and starts once it ends.
    with open(home.path / 'train.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}).results[0]['waiting'] is True
        assert host.start_waiting() is None
    assert len(started) == 2
    assert host.start_waiting('pa') == 'pa' and len(started) == 3


def test_serve_starts_a_pass_only_for_what_a_person_asked_for(tmp_path):
    home, host, started = setup(tmp_path)
    # What a killed pass had decided to train and not begun (a watchdog's
    # kill): the next nightly's, not a pass serve starts at once.
    home.records.add_run(project_id='pa', field_id=F.GLOSS, plugin='lookup', status='waiting',
                         snapshot={'trigger': 'grew', 'asked_at': '2026-12-14T07:00:00Z', 'asked': False})
    assert host.start_waiting() is None and started == []


def test_train_now_after_a_killed_pass_is_not_lost_and_use_is_not_refused(tmp_path):
    home, host, started = setup(tmp_path)
    stale = home.records.add_run(project_id='pa', field_id=F.GLOSS, plugin='lookup', status='waiting',
                                 snapshot={'trigger': 'grew', 'asked_at': '2026-12-14T07:00:00Z', 'asked': False})
    # No pass holds the lock: the killed pass's run waits for nothing.
    assert not field_training(home, 'pa', F.GLOSS)
    with open(home.path / 'train.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert field_training(home, 'pa', F.GLOSS)
    [out] = ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}).results
    assert out['started'] is True and started == [['train', '--project', 'pa']]
    [asked] = home.records.waiting_runs('pa')
    assert asked['id'] != stale and asked['snapshot']['asked'] is True


def test_train_now_is_refused_for_a_task_this_servers_pass_does_not_train(tmp_path):
    home, host, started = setup(tmp_path)
    # A speech-only server (``--plugin none``): its pass trains no gloss field.
    host.glossing, host.speaking = False, True
    assert ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}).errors == [NOT_TRAINED_HERE]
    # A translation field an earlier pass trained, on a server that does not train translation.
    host.glossing, host.speaking = True, False
    p = project('pa', language='en')
    p['config']['igt']['trainedModels'] = {'fields': {F.GLOSS: True, F.TRANS: True}}
    host.sync_client.projects_by_id['pa'] = p
    home.records.add_run(project_id='pa', field_id=F.TRANS, plugin='length', status='trained')
    assert ask(host, 'pa', {'action': 'train', 'unit_id': F.TRANS}).errors == [NOT_TRAINED_HERE]
    assert started == [] and home.records.waiting_runs() == []
    host.translating = True
    assert ask(host, 'pa', {'action': 'train', 'unit_id': F.TRANS}).results[0]['started'] is True


def test_a_field_switched_on_asks_for_its_own_training_only(tmp_path):
    home, host, started = setup(tmp_path)
    host.sync_client.projects_by_id['pa'] = project('pa', second_gloss=True)
    host.sync_client.projects_by_id['pa']['config']['igt']['trainedModels'] = {'fields': {F.GLOSS: True}}
    [out] = ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}).results
    assert out['started'] is True
    assert [r['field_id'] for r in home.records.waiting_runs('pa')] == [F.GLOSS]
    assert ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS2}).errors == ['Training is off for this field.']


def test_the_trainings_waiting_or_under_way_say_nothing_of_another_project(tmp_path):
    home, host, _started = setup(tmp_path)
    assert ask(host, 'pa', {'action': 'trainings'}).results == [{'trainings': [], 'otherProject': None}]
    asked = home.records.ask('pa', F.GLOSS, 'Gloss')
    [out] = ask(host, 'pa', {'action': 'trainings'}).results
    [w] = out['trainings']
    assert w['runId'] == asked and w['state'] == 'waiting' and w['startedAt'] is None and w['askedAt']
    # B trains under a pass: A hears only that another project trains, and since when.
    b = home.records.add_run(project_id='pb', field_id=F.GLOSS, plugin='lookup', status='training',
                             started_at='2026-12-14T07:00:00Z', split={'train': 18, 'held_out': 6})
    with open(home.path / 'train.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        [out] = ask(host, 'pa', {'action': 'trainings'}).results
        assert out['otherProject'] == {'since': '2026-12-14T07:00:00Z'}
        assert 'pb' not in str(out) and b not in str(out)
        [mine] = ask(host, 'pb', {'action': 'trainings'}).results
        assert [t['state'] for t in mine['trainings']] == ['training'] and mine['otherProject'] is None
        assert mine['trainings'][0]['trainSentences'] == 18
    # No pass holds the lock: a run left training by a killed pass is not shown.
    [mine] = ask(host, 'pb', {'action': 'trainings'}).results
    assert mine == {'trainings': [], 'otherProject': None}


def test_train_now_asks_on_a_count_the_last_pass_found_too_low(tmp_path):
    """MR-TRAINER H3, MR-JOURNEY H1: the records' count is the last pass's.
    Checked sentences added since may be enough, so the pass decides."""
    home, host, started = setup(tmp_path, n_b=2, per=2)
    assert home.records.states('pb')[F.GLOSS]['state'] == 'not-enough-data'
    [out] = ask(host, 'pb', {'action': 'train', 'unit_id': F.GLOSS}).results
    assert out['started'] is True and started == [['train', '--project', 'pb']]
    assert [r['field_id'] for r in home.records.waiting_runs('pb')] == [F.GLOSS]


def test_train_now_refuses_off_and_a_server_that_cannot(tmp_path):
    home, host, started = setup(tmp_path)
    host.sync_client.projects_by_id['pa']['config']['igt']['trainedModels'] = {'fields': {}}
    assert ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}).errors == ['Training is off for this field.']
    # A project with training on and no pass yet may ask.
    host.sync_client.projects_by_id['pc'] = project('pc')
    assert ask(host, 'pc', {'action': 'train', 'unit_id': F.GLOSS}).results[0]['started'] is True
    host.train_command = None
    host._trainings.clear()
    home.records.drop_waiting(r['id'] for r in home.records.waiting_runs())
    host.sync_client.projects_by_id['pa']['config']['igt']['trainedModels'] = {'fields': {F.GLOSS: True}}
    assert ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}).errors == ['This server cannot start a training.']
    assert started == [['train', '--project', 'pc']]


def test_use_puts_a_kept_model_in_use_and_publishes(tmp_path):
    home, host, _ = setup(tmp_path)
    first = home.records.active('pa', F.GLOSS).run_id
    assert ask(host, 'pa', {'action': 'use', 'unit_id': F.GLOSS, 'run_id': first}).errors == [ALREADY_IN_USE]
    run = home.records.run(first)
    home.records.promote('pa', F.GLOSS, home.records.add_run(**{k: v for k, v in run.items() if k != 'id'}))
    second = home.records.active('pa', F.GLOSS).run_id
    assert second != first
    use = {'action': 'use', 'unit_id': F.GLOSS, 'run_id': first}
    assert ask(host, 'pa', use, WRITER).errors == [NOT_A_MAINTAINER]
    [out] = ask(host, 'pa', use).results
    assert out == {'unitId': F.GLOSS, 'runId': first}
    assert home.records.active('pa', F.GLOSS).run_id == first
    status = host.sync_client.projects_by_id['pa']['config']['igt']['trainedModelsStatus']
    unit = status['units'][F.GLOSS]
    assert unit['model']['runId'] == first
    assert [h['runId'] for h in unit['history'] if h['inUse']] == [first]
    # The model left stays kept, so the switch is undone the same way.
    assert [h['runId'] for h in unit['history'] if h['canUse']] == [second]
    assert ask(host, 'pa', {**use, 'run_id': second}).results == [{'unitId': F.GLOSS, 'runId': second}]
    # Refusals.
    assert ask(host, 'pa', {**use, 'run_id': 'nope'}).errors == [NOT_THIS_UNITS]
    assert ask(host, 'pa', {**use, 'run_id': None}).errors == [NOT_THIS_UNITS]
    other = home.records.active('pb', F.GLOSS).run_id
    assert ask(host, 'pa', {**use, 'run_id': other}).errors == [NOT_THIS_UNITS]
    home.records.update_run(first, artifact_deleted=1)
    assert ask(host, 'pa', use).errors == [NOT_KEPT]
    assert ask(host, 'pb', {'action': 'use', 'unit_id': 'sl-other', 'run_id': first}).errors == [
        'This project has no model in use there.']


def test_a_project_with_nothing_switched_on_answers_every_action(tmp_path):
    """The control channel is open where no field is switched on: each action
    answers there, with nothing to show or a refusal in plain words."""
    _home, host, started = setup(tmp_path)
    off = project('pc')
    off['config']['igt']['trainedModels'] = {'fields': {}}
    host.sync_client.projects_by_id['pc'] = off
    assert ask(host, 'pc', {'action': 'documents'}, requester=WRITER).results == [
        {'unit': None, 'heldOutDocuments': [], 'updatedAt': None, 'documents': []}]
    assert ask(host, 'pc', {'action': 'train', 'unit_id': F.GLOSS}).errors == ['Training is off for this field.']
    assert ask(host, 'pc', {'action': 'train', 'unit_id': F.GLOSS}, requester=WRITER).errors == [NOT_A_MAINTAINER]
    assert ask(host, 'pc', {'action': 'report', 'run_id': 'nope'}).errors == [NO_REPORT]
    assert ask(host, 'pc', {'action': 'recipe', 'run_id': 'nope'}).errors == [NO_RECIPE]
    assert ask(host, 'pc', {'action': 'use', 'unit_id': F.GLOSS, 'run_id': 'nope'}).errors == [
        'This project has no model in use there.']
    assert started == []


def test_use_waits_only_for_a_training_of_its_own_field(tmp_path):
    """MR-SERVE M2: a pass holding the lock over another project, or still
    reading documents, does not block Use this model. A training of this
    field waiting or under way does."""
    home, host, _ = setup(tmp_path)
    first = home.records.active('pa', F.GLOSS).run_id
    run = home.records.run(first)
    second = home.records.add_run(**{k: v for k, v in run.items() if k != 'id'})
    home.records.promote('pa', F.GLOSS, second)
    use = {'action': 'use', 'unit_id': F.GLOSS}
    other = home.records.add_run(project_id='pb', field_id=F.GLOSS, plugin='lookup', status='training',
                                 started_at='2026-12-14T07:00:00Z')
    with open(home.path / 'train.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert ask(host, 'pa', {**use, 'run_id': first}).results == [{'unitId': F.GLOSS, 'runId': first}]
        mine = home.records.add_run(project_id='pa', field_id=F.GLOSS, plugin='lookup', status='training',
                                    started_at='2026-12-14T07:00:00Z')
        assert ask(host, 'pa', {**use, 'run_id': second}).errors == [FIELD_TRAINING]
    # The run a killed pass left training blocks nothing once no pass holds the lock.
    assert ask(host, 'pa', {**use, 'run_id': second}).errors == []
    home.records.update_run(mine, status='failed')
    home.records.update_run(other, status='failed')
    home.records.ask('pa', F.GLOSS, 'Gloss')
    assert ask(host, 'pa', {**use, 'run_id': first}).errors == [FIELD_TRAINING]
    assert home.records.active('pa', F.GLOSS).run_id == second


def test_the_host_is_an_administrators_only(tmp_path):
    _home, host, _ = setup(tmp_path)
    for who in (MAINTAINER, WRITER, None):
        assert ask(host, 'pa', {'action': 'host'}, requester=who).errors == [NOT_AN_ADMIN]
    assert ask(host, 'pa', {'action': 'host'}, requester=ADMIN).errors == []
    # Only the requester core names counts, never one the request's data names.
    helper = servicetest.Helper(project_id='pa')
    helper.requester_id = MAINTAINER
    out = servicetest.run(ControlService(host, 'pa'), {'action': 'host', 'requester_id': ADMIN}, helper)
    assert out.errors == [NOT_AN_ADMIN] and out.results == []


def test_the_host_says_what_trains_waits_ended_and_is_loaded_across_projects(tmp_path):
    home, host, _ = setup(tmp_path)
    [idle] = ask(host, 'pa', {'action': 'host'}, requester=ADMIN).results
    assert idle['startedAt'] == host.started_at and idle['training'] == [] and idle['waiting'] == []
    assert idle['cap'] == {'models': 2} and idle['loaded'] == [] and idle['gpu'] is None
    assert set(idle['code']) == {'version', 'changed'}
    # The projects it serves: none has a control channel open in this test.
    assert idle['projects'] == []
    host.controls = {'pb': None, 'pa': None}
    assert ask(host, 'pa', {'action': 'host'}, requester=ADMIN).results[0]['projects'] == ['pa', 'pb']
    host.controls = {}
    # The setup's two first trainings ended, newest first, each named by its project.
    assert [(r['projectId'], r['outcome'], r['task'], r['plugin']) for r in idle['recent']] == [
        ('pb', 'promoted', 'gloss', 'lookup'), ('pa', 'promoted', 'gloss', 'lookup')]
    assert all(r['startedAt'] and r['finishedAt'] for r in idle['recent'])
    assert [r['outcomeReason'] for r in idle['recent']] == ['first-model', 'first-model']
    # A failure says why.
    home.records.add_run(project_id='pa', field_id=F.GLOSS, plugin='lookup', status='failed',
                         started_at='2026-12-14T09:00:00Z', finished_at='2099-01-01T00:00:00Z',
                         reason='interrupted: killed')
    # B's gloss trains under a pass of another process (the lock), A's waits behind it.
    b = home.records.add_run(project_id='pb', field_id=F.GLOSS, field_name='Gloss', plugin='lookup',
                             status='training', started_at='2026-12-14T07:00:00Z', snapshot={'trigger': 'grew'})
    with host.cache.using(home.records.active('pa', F.GLOSS).run_id, lambda: object(), kind='lookup'):
        pass
    with open(home.path / 'train.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}).results[0]['waiting'] is True
        [busy] = ask(host, 'pb', {'action': 'host'}, requester=ADMIN).results
    [now] = busy['training']
    assert (now['projectId'], now['runId'], now['fieldName'], now['startedAt'], now['trigger'], now['task']) == (
        'pb', b, 'Gloss', '2026-12-14T07:00:00Z', 'grew', 'gloss')
    [w] = busy['waiting']
    # An ask names no plug-in yet, and its task all the same.
    assert (w['projectId'], w['trigger'], w['task'], w['plugin']) == ('pa', 'asked', 'gloss', None) and w['askedAt']
    assert busy['recent'][0]['outcome'] == 'failed' and busy['recent'][0]['failure'] == 'interrupted'
    [m] = busy['loaded']
    assert (m['projectId'], m['unitId'], m['megabytes']) == ('pa', F.GLOSS, 0)
    # No pass holds the lock: a run left training by a killed pass is not under way.
    [after] = ask(host, 'pb', {'action': 'host'}, requester=ADMIN).results
    assert after['training'] == []


def test_the_gpu_is_read_only_where_a_plug_in_started_it(monkeypatch):
    import sys
    from plaid_models import cache

    class Cuda:
        def is_available(self):
            return True

        def is_initialized(self):
            return True

        def current_device(self):
            return 0

        def mem_get_info(self, i):
            return (6 * cache.MB, 10 * cache.MB)

    class Torch:
        cuda = Cuda()

    monkeypatch.setitem(sys.modules, 'torch', Torch())
    assert cache.gpu_memory() == {'usedMb': 4, 'totalMb': 10}

    def broken(i):
        raise RuntimeError('no')

    monkeypatch.setattr(Torch.cuda, 'mem_get_info', broken)
    assert cache.gpu_memory() is None
    monkeypatch.delitem(sys.modules, 'torch')
    assert cache.gpu_memory() is None


def test_an_unknown_action_is_refused(tmp_path):
    _home, host, _ = setup(tmp_path)
    assert ask(host, 'pa', {'action': 'delete'}).errors[0].startswith("Unknown action 'delete'")


def test_train_now_runs_the_servers_own_options_over_one_project():
    from plaid_models import cli
    args = cli.parser().parse_args(['serve', '--url', 'http://x', '--token-file', '/t', '--home', '/h',
                                    '--plugin', 'lookup', '--cwomp-epochs', '3', '--max-loaded', '1'])
    argv = cli.train_argv(args, 'pa')
    assert argv[1:4] == ['-m', 'plaid_models', 'train']
    assert argv[4:] == ['--home', '/h', '--url', 'http://x', '--token-file', '/t', '--plugin', 'lookup',
                        '--cwomp-epochs', '3', '--asked-only', '--project', 'pa']
    # Not --now: only the units asked for train, and no other.
    parsed = cli.parser().parse_args(argv[3:])
    assert parsed.now is False and parsed.asked_only is True


def test_now_needs_a_project(tmp_path):
    import pytest
    from plaid_models import cli
    with pytest.raises(SystemExit, match='--project'):
        cli.main(['train', '--url', 'http://x', '--token-file', '/t', '--home', str(tmp_path), '--now'])


def test_train_now_names_its_one_field_and_says_when_that_field_trains_already(tmp_path):
    home, host, started = setup(tmp_path)
    assert ask(host, 'pa', {'action': 'train'}).errors == ['Name the field to train.']
    assert home.records.waiting_runs() == [] and started == []
    # The field trains under a pass: no ask, and the answer says so.
    run = home.records.add_run(project_id='pa', field_id=F.GLOSS, plugin='lookup', status='training',
                               started_at='2026-12-14T07:00:00Z')
    with open(home.path / 'train.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        [out] = ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}).results
    assert out['training'] is True and out['started'] is False and out['waiting'] is False
    assert home.records.waiting_runs() == [] and started == []
    home.records.update_run(run, status='failed')
    [out] = ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}).results
    assert out['started'] is True and out['training'] is False



def test_train_now_on_an_id_that_is_no_field_says_so(tmp_path):
    """MR-SERVE L4."""
    home, host, started = setup(tmp_path)
    assert ask(host, 'pa', {'action': 'train', 'unit_id': 'nope'}).errors == ['This project has no such field.']
    assert home.records.waiting_runs() == [] and started == []


def test_who_asks_is_only_who_core_says(tmp_path):
    """MR-SERVE L3: a requester named in the request's data is never read."""
    home, host, started = setup(tmp_path)
    helper = servicetest.Helper(project_id='pa')
    helper.requester_id = None
    h = servicetest.run(ControlService(host, 'pa'), {'action': 'train', 'unit_id': F.GLOSS,
                                                     'requester_id': MAINTAINER}, helper)
    assert h.errors == [NOT_A_MAINTAINER] and started == []


def test_the_host_says_the_code_as_of_the_servers_start(tmp_path, monkeypatch):
    """MR-TRAINER M5: a checkout pulled after the start does not change the
    code the admin area says, which is the code that runs."""
    from plaid_models import serve
    monkeypatch.setattr(serve, 'code_version', lambda: ('started', False))
    _home, host, _ = setup(tmp_path)
    monkeypatch.setattr(serve, 'code_version', lambda: ('pulled', True))
    [out] = ask(host, 'pa', {'action': 'host'}, requester=ADMIN).results
    assert out['code'] == {'version': 'started', 'changed': False}


def test_an_ask_the_pass_did_not_take_up_fails_on_the_card(tmp_path):
    """MR-SERVE H2: the pass started for a Train now exits before it reaches
    the project. The ask fails with a reason the field's card shows, in place
    of vanishing, and is not started again."""
    from plaid_models.serve import NOT_RUN
    home, host, started = setup(tmp_path)
    [out] = ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}).results
    assert out['started'] is True
    [asked] = home.records.waiting_runs('pa')
    host._trainings['pa'][0].done = True
    host._reap_trainings()
    assert home.records.waiting_runs() == [] and host.start_waiting() is None and len(started) == 1
    run = home.records.run(asked['id'])
    assert (run['status'], run['reason']) == ('failed', NOT_RUN) and run['finished_at']
    unit = host.sync_client.projects_by_id['pa']['config']['igt']['trainedModelsStatus']['units'][F.GLOSS]
    assert (unit['state'], unit['reason']) == ('ready', 'last-run-failed')
    # A code the page words, never an English sentence (REV-FIX-SERVE L3).
    assert (unit['history'][0]['runId'], unit['history'][0]['outcome'], unit['history'][0]['failure']) == \
        (asked['id'], 'failed', 'not-started')
    assert 'failureDetail' not in unit['history'][0]
    # The model in use stays in use.
    assert unit['model']['runId'] == home.records.active('pa', F.GLOSS).run_id


def test_serve_refuses_to_start_on_a_plug_in_it_could_not_train_with(tmp_path, monkeypatch):
    """MR-SERVE H2: an unknown plug-in, one of another task, or one whose
    libraries are missing stops serve at its start with one line."""
    import pytest
    from plaid_models import cli
    from plaid_models.plugins.cwomp import CwompPlugin
    base = ['serve', '--url', 'http://x', '--token-file', str(tmp_path / 't'), '--home', str(tmp_path)]
    with pytest.raises(SystemExit, match='No plug-in "nosuch"'):
        cli.main(base + ['--plugin', 'nosuch'])
    with pytest.raises(SystemExit, match='The plug-in "memory" trains translation, not gloss.'):
        cli.main(base + ['--plugin', 'memory'])
    with pytest.raises(SystemExit, match='The plug-in "lookup" trains gloss, not speech-to-text.'):
        cli.main(base + ['--plugin', 'none', '--speech-plugin', 'lookup'])

    def missing(self):
        raise SystemExit('CWoMP needs the plaid-models[cwomp] extra')
    monkeypatch.setattr(CwompPlugin, 'check_installed', missing)
    with pytest.raises(SystemExit, match=r'CWoMP needs the plaid-models\[cwomp\] extra'):
        cli.main(base)


def test_serve_preflights_the_plug_ins_train_now_trains_with(tmp_path):
    checked = []

    class Checked:
        name = 'checked'

        def preflight(self):
            checked.append(self.name)
    host = Host(None, Home(tmp_path), Plugins(made={'checked': Checked()}), log=lambda m: None,
                train_plugins=['checked'])
    host.preflight()
    assert checked == ['checked']


def test_an_ask_the_pass_decided_and_never_began_is_left_to_the_nightly(tmp_path):
    """REV-FIX-SERVE M1: the pass reached the ask and decided it (its
    ``asked_at`` and today's digest) and was stopped before beginning it. The
    ask is dropped, not failed with that digest, so the nightly pass trains
    the field on the same data."""
    home, host, started = setup(tmp_path)
    pc = project('pc')
    host.sync_client.projects_by_id['pc'] = pc
    [out] = ask(host, 'pc', {'action': 'train', 'unit_id': F.GLOSS}).results
    assert out['started'] is True
    [asked] = home.records.waiting_runs('pc')
    # As the pass's ``_wait`` leaves it, before it was killed.
    home.records.update_run(asked['id'], plugin='lookup', digest='0b9749edb3',
                            snapshot={**asked['snapshot'], 'asked_at': asked['started_at']})
    host._trainings['pc'][0].done = True
    host._reap_trainings()
    assert home.records.waiting_runs() == [] and home.records.runs('pc') == []
    client = F.FakeClient(pc, docs(12, prefix='g'))
    client.others = {'pa': None, 'pb': None}
    Trainer(client, home, Plugins(), 'lookup', log=lambda m: None).run(['pc'])
    assert home.records.active('pc', F.GLOSS) is not None


def test_train_now_records_who_asked_and_the_trainings_say_it(tmp_path):
    home, host, _started = setup(tmp_path)
    assert ask(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}).errors == []
    [run] = home.records.waiting_runs('pa')
    assert (run['snapshot']['asked_by'], run['snapshot']['asked_by_name']) == (MAINTAINER, 'Keeper')
    [answer] = ask(host, 'pa', {'action': 'trainings'}, requester=WRITER).results
    [entry] = answer['trainings']
    assert (entry['asked'], entry['askedByName']) == (True, 'Keeper')


def ask_codes(host, pid, request, requester=MAINTAINER):
    helper = servicetest.Helper(project_id=pid)
    helper.requester_id = requester
    servicetest.run(ControlService(host, pid), {**request, 'requester_id': requester}, helper)
    return list(zip(helper.errors, helper.codes))


def test_a_refusal_goes_out_with_its_code_beside_its_sentence(tmp_path):
    """MR-PAGE M2: a French page showed the server's English refusals."""
    home, host, _started = setup(tmp_path)
    first = home.records.active('pa', F.GLOSS).run_id
    assert ask_codes(host, 'pa', {'action': 'train', 'unit_id': F.GLOSS}, WRITER) == [
        (NOT_A_MAINTAINER, 'not-a-maintainer')]
    assert ask_codes(host, 'pa', {'action': 'use', 'unit_id': F.GLOSS, 'run_id': first}) == [
        (ALREADY_IN_USE, 'already-in-use')]
    assert ask_codes(host, 'pa', {'action': 'report', 'run_id': 'nope'}) == [(NO_REPORT, 'no-report')]
    assert ask_codes(host, 'pa', {'action': 'host'}) == [(NOT_AN_ADMIN, 'not-an-admin')]
    # One the page has no code for goes out as its sentence alone.
    assert ask_codes(host, 'pa', {'action': 'nope'})[0][1] is None
