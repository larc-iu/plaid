"""The server without a core: a channel answering a request with the lookup
model, a second request waiting its turn instead of being refused, and the
sync loop opening, reopening and closing channels and forgetting stale ids."""

import copy
import threading
import time
from pathlib import Path

from plaid_client import testing as servicetest

import igt_fake as F
from plaid_models.home import Home
from plaid_models.plugins import Plugins
from plaid_models.serve import ChannelService, Host
from plaid_models.channels import channel_spec
from plaid_models.project import Field
from plaid_models.trainer import Trainer

REQUEST = {'document_id': 'q1', 'project_id': F.PID, 'word_token_layer_id': F.WORD,
           'morpheme_token_layer_id': F.MORPH, 'sentence_token_layer_id': F.SENT, 'overwrite': False}


def trained_home(tmp_path):
    """A home with a lookup model trained on twelve documents."""
    docs = [F.document(f'd{i}', [F.human_sentence('ev=house', 'gel+iyor=come+PROG', 'kedi=cat')] * 2)
            for i in range(12)]
    home = Home(tmp_path)
    Trainer(F.FakeClient(F.project(), docs), home, Plugins(), 'lookup', log=lambda m: None).run()
    return home


def request_doc():
    """`ev` and `geliyor` unanalyzed, `kedi` analyzed by a person (as `ke+di`)."""
    return F.document('q1', [[('ev', None, 'human'), ('geliyor', None, 'human'),
                              ('kedi', [('ke', 'X'), ('di', 'Y')], 'human'), ('zzz', None, 'human')]])


def channel(home, client):
    host = Host(client, home, Plugins(), log=lambda m: None)
    run = home.records.run(home.records.active(F.PID, F.GLOSS).run_id)
    spec = channel_spec(run, Field(F.GLOSS, 'Gloss'), host.plugins.get('lookup'))
    return host, ChannelService(host, spec, host.plugins.get('lookup'))


def test_a_request_writes_machine_values_and_leaves_a_persons_alone(tmp_path):
    home = trained_home(tmp_path)
    client = servicetest.FakeClient([request_doc()], project=F.project())
    host, svc = channel(home, client)
    helper = servicetest.run(svc, REQUEST)
    assert helper.errors == []
    [result] = helper.results
    assert result['words_written'] == 2 and result['skipped'] == {'protected': 1, 'precedent': 0, 'unaligned': 1}
    morphs = [c['kwargs']['metadata'] for kind, c in client.calls if kind == 'tokens.create']
    assert [m['form'] for m in morphs] == ['ev', 'gel', 'iyor']
    assert {m['prov'] for m in morphs} == {'inferred'}
    assert {m['provSource'] for m in morphs} == {f'service:trained-{F.GLOSS}'}
    assert {m['provProb'] for m in morphs} == {1.0}
    glosses = [c['args'][2] for kind, c in client.calls if kind == 'spans.create']
    assert glosses == ['house', 'come', 'PROG']
    # The person's `ke-di` is not touched.
    assert not any(kind == 'tokens.delete' for kind, _ in client.calls)
    assert host.cache.loaded() == [svc.spec.run_id]
    # The cache knows the model's kind by its plug-in, for a later run's room.
    assert set(host.cache._kind_cost) == {'lookup'}


def test_the_field_is_filled_from_the_channel_by_id(tmp_path):
    home = trained_home(tmp_path)
    renamed = F.project(gloss_name='Glosses')
    doc = request_doc()
    doc['text_layers'][0]['token_layers'][2]['span_layers'][0]['name'] = 'Glosses'
    client = servicetest.FakeClient([doc], project=renamed)
    _host, svc = channel(home, client)
    helper = servicetest.run(svc, {**REQUEST, 'gloss_field': 'Some other field'})
    assert helper.errors == [] and helper.results[0]['words_written'] == 2


def test_a_field_that_is_gone_is_refused(tmp_path):
    home = trained_home(tmp_path)
    proj = F.project()
    proj['text_layers'][0]['token_layers'][2]['span_layers'] = []
    _host, svc = channel(home, servicetest.FakeClient([request_doc()], project=proj))
    helper = servicetest.run(svc, REQUEST)
    assert helper.errors == ['The field this model was trained for is no longer a gloss field of this project.']


def test_a_second_request_waits_its_turn(tmp_path):
    home = trained_home(tmp_path)
    client = servicetest.FakeClient([request_doc()], project=F.project())
    host, svc = channel(home, client)
    gate = threading.Event()
    real = svc.plugin.handle

    def slow(*a, **kw):
        gate.wait(5)
        return real(*a, **kw)

    svc.plugin.handle = slow
    first, second = servicetest.Helper(), servicetest.Helper()
    t1 = svc.handle_service_request(dict(REQUEST), first)
    time.sleep(0.1)
    t2 = svc.handle_service_request(dict(REQUEST), second)
    time.sleep(0.1)
    assert (1, 'Waiting for one earlier request to finish…') in second.beats
    gate.set()
    t1.join(10)
    t2.join(10)
    assert first.errors == [] and second.errors == []
    assert len(first.results) == 1 and len(second.results) == 1


# --- the sync loop ---------------------------------------------------------------

class Registration:
    def __init__(self, log, key):
        self.log, self.key, self.running = log, key, True

    def stop(self):
        self.running = False
        self.log.append(('stop',) + self.key)

    def is_running(self):
        return self.running


class SyncClient:
    """projects.list/get and messages.serve/discover/discard, recorded."""

    def __init__(self, project):
        self.project = project
        self.log = []
        self.services = []
        outer = self

        class Projects:
            def list(self):
                return [{'id': outer.project['id'], 'name': outer.project['name'],
                         'config': copy.deepcopy(outer.project['config']),
                         'maintainers': list(outer.project.get('maintainers') or [])}]

            def get(self, pid):
                return copy.deepcopy(outer.project)

            def set_config(self, pid, ns, key, value, audit_message=None):
                outer.project['config'].setdefault(ns, {})[key] = copy.deepcopy(value)

        class Messages:
            def serve(self, pid, info, handler, extras, on_status=None):
                outer.log.append(('serve', pid, info['service_id'], extras['summary'][:20]))
                return Registration(outer.log, (pid, info['service_id']))

            def discover_services(self, pid):
                return outer.services

            def discard_service(self, pid, sid):
                outer.log.append(('discard', pid, sid))

        self.projects, self.messages = Projects(), Messages()


def test_the_sync_opens_a_channel_per_model_and_closes_it_when_switched_off(tmp_path):
    """Switched off, the model's channel closes and is forgotten. The control
    channel stays: it says a server runs for the project."""
    home = trained_home(tmp_path)
    sync = SyncClient(F.project())
    sync.services = [{'service_id': 'trained-old-field', 'online': False},
                     {'service_id': 'polygloss-analyzer', 'online': False}]
    host = Host(None, home, Plugins(), sync_client=sync, log=lambda m: None)
    assert host.sync()
    sid = f'trained-{F.GLOSS}'
    assert [e[:3] for e in sync.log] == [('serve', F.PID, sid), ('serve', F.PID, 'trained-models'),
                                         ('discard', F.PID, 'trained-old-field')]
    sync.log.clear()
    assert host.sync() and sync.log == []  # nothing changed, nothing done
    sync.project['config']['igt']['trainedModels'] = {'fields': {}}
    sync.services = [{'service_id': sid, 'online': False}, {'service_id': 'trained-models', 'online': True}]
    host.sync()
    assert sync.log == [('stop', F.PID, sid), ('discard', F.PID, sid)]
    assert host.channels == {} and list(host.controls) == [F.PID]


def test_a_project_with_nothing_switched_on_gets_the_control_channel(tmp_path):
    """Where no field is on yet, the control channel is open all the same, so
    the Models tab can switch on a first field. No model channel opens."""
    home = trained_home(tmp_path)
    sync = SyncClient(F.project())
    sync.project['config']['igt']['trainedModels'] = {'fields': {}}
    host = Host(None, home, Plugins(), sync_client=sync, log=lambda m: None)
    assert host.sync()
    assert [e[:3] for e in sync.log] == [('serve', F.PID, 'trained-models')]
    assert host.channels == {} and list(host.controls) == [F.PID]
    sync.log.clear()
    sync.project['config']['igt']['trainedModels'] = {'fields': {F.GLOSS: True}}
    host.sync()
    assert [e[:3] for e in sync.log] == [('serve', F.PID, f'trained-{F.GLOSS}')]


def test_a_project_never_trained_gets_a_status_of_every_unit_at_the_first_sync(tmp_path):
    """REV-FIX-PAGE: the translation and speech cards showed only after the
    first training, so a maintainer could not switch them on before it."""
    sync = SyncClient(F.project(language='en', alignment=True))
    sync.project['config']['igt']['trainedModels'] = {'fields': {}}
    host = Host(None, Home(tmp_path), Plugins(), sync_client=sync, log=lambda m: None, translating=True,
                speaking=True)
    assert host.sync()
    units = sync.project['config']['igt']['trainedModelsStatus']['units']
    assert {u['task']: u['state'] for u in units.values()} == {'gloss': 'off', 'translation': 'off',
                                                               'speech-to-text': 'off'}
    # Once: a status there is the passes' to keep.
    sync.project['config']['igt']['trainedModelsStatus']['units'].clear()
    host.sync()
    assert sync.project['config']['igt']['trainedModelsStatus']['units'] == {}


def test_a_project_that_is_not_igt_gets_no_control_channel(tmp_path):
    home = trained_home(tmp_path)
    sync = SyncClient(F.project())
    sync.project['config']['igt']['initialized'] = False
    host = Host(None, home, Plugins(), sync_client=sync, log=lambda m: None)
    assert host.sync()
    assert sync.log == [] and host.controls == {}


def test_a_busy_channel_is_closed_only_once_its_request_ends(tmp_path):
    home = trained_home(tmp_path)
    sync = SyncClient(F.project())
    host = Host(None, home, Plugins(), sync_client=sync, log=lambda m: None)
    host.sync()
    key = (F.PID, F.GLOSS)
    host.mark_busy(key, +1)
    sync.project['config']['igt']['trainedModels'] = {'fields': {}}
    host.sync()
    assert key in host.channels
    host.mark_busy(key, -1)
    host.sync()
    assert key not in host.channels


def test_a_new_model_reopens_the_channel(tmp_path):
    home = trained_home(tmp_path)
    sync = SyncClient(F.project())
    host = Host(None, home, Plugins(), sync_client=sync, log=lambda m: None)
    host.sync()
    first = host.channels[(F.PID, F.GLOSS)][0].run_id
    run = home.records.run(first)
    newer = home.records.add_run(**{k: v for k, v in run.items() if k != 'id'})
    home.records.promote(F.PID, F.GLOSS, newer)
    sync.log.clear()
    host.sync()
    assert [e[0] for e in sync.log] == ['stop', 'serve']
    assert host.channels[(F.PID, F.GLOSS)][0].run_id == newer
    assert Path(run['artifact_path']).is_dir()


def test_a_deleted_project_closes_its_channel_and_is_not_asked_again(tmp_path):
    home = trained_home(tmp_path)
    sync = SyncClient(F.project())
    host = Host(None, home, Plugins(), sync_client=sync, log=lambda m: None)
    host.sync()
    asked = []
    sync.projects.list = lambda: []
    sync.messages.discover_services = lambda pid: asked.append(pid) or (_ for _ in ()).throw(RuntimeError('404'))
    host.sync()
    host.sync()
    assert host.channels == {} and host._to_forget == {} and asked == []


def test_a_maintainers_server_serves_only_the_projects_its_owner_maintains(tmp_path):
    """A project where the token's owner is only a writer gets no channel, no
    control and no forget, and the log says so once. Made a maintainer, it is
    served. Demoted again, its channels close and nothing is asked of it."""
    from plaid_models.access import Reach
    home = trained_home(tmp_path)
    sync = SyncClient(F.project())
    sync.project['maintainers'] = ['root@x.com']
    sync.services = [{'service_id': 'trained-old-field', 'online': False}]
    said = []
    host = Host(None, home, Plugins(), sync_client=sync, log=said.append, reach=Reach('keeper@x.com', False))
    assert host.sync() and host.sync()
    assert sync.log == [] and host.channels == {} and host.controls == {}
    assert [m for m in said if 'skipped' in m] == ['Demo (p1): skipped, keeper@x.com does not maintain it.']

    sync.project['maintainers'] = ['root@x.com', 'keeper@x.com']
    host.sync()
    sid = f'trained-{F.GLOSS}'
    assert [e[:3] for e in sync.log] == [('serve', F.PID, sid), ('serve', F.PID, 'trained-models'),
                                         ('discard', F.PID, 'trained-old-field')]
    sync.log.clear()
    sync.project['maintainers'] = ['root@x.com']
    host.sync()
    host.sync()
    assert sync.log == [('stop', F.PID, sid), ('stop', F.PID, 'trained-models')]
    assert host.channels == {} and host.controls == {} and host._to_forget == {}


def test_a_maintainers_server_skips_a_project_with_nothing_switched_on_in_one_line(tmp_path):
    """An IGT project the token does not cover is said once, switched on or
    not, and gets no control channel. Covered, it gets one."""
    from plaid_models.access import Reach
    home = trained_home(tmp_path)
    sync = SyncClient(F.project())
    sync.project['config']['igt']['trainedModels'] = {'fields': {}}
    sync.project['maintainers'] = ['root@x.com']
    said = []
    host = Host(None, home, Plugins(), sync_client=sync, log=said.append, reach=Reach('keeper@x.com', False))
    assert host.sync() and host.sync() and host.sync()
    assert sync.log == [] and host.controls == {}
    assert [m for m in said if 'skipped' in m] == ['Demo (p1): skipped, keeper@x.com does not maintain it.']
    sync.project['maintainers'] = ['root@x.com', 'keeper@x.com']
    host.sync()
    assert [e[:3] for e in sync.log] == [('serve', F.PID, 'trained-models')]


def test_the_idle_time_and_the_memory_cap_come_from_settings_or_the_flags(tmp_path):
    from dataclasses import replace
    from plaid_models import settings
    home = Home(tmp_path)
    host = Host(None, home, Plugins(), log=lambda m: None)
    assert (host.cache.idle_seconds, host.cache.memory_mb) == (15 * 60, None)  # the defaults
    settings.use(replace(settings.DEFAULTS, idle_minutes=5, gpu_memory_mb=8000))
    host = Host(None, home, Plugins(), log=lambda m: None)
    assert (host.cache.idle_seconds, host.cache.memory_mb) == (300, 8000)
    host = Host(None, home, Plugins(), memory_mb=0, idle_minutes=0, log=lambda m: None)
    assert (host.cache.idle_seconds, host.cache.memory_mb) == (None, None)


def test_a_sync_drops_idle_models_and_says_what_is_held_when_it_changes(tmp_path):
    home = trained_home(tmp_path)
    sync = SyncClient(F.project())
    logged = []
    host = Host(None, home, Plugins(), sync_client=sync, idle_minutes=1, log=logged.append)
    now = [0.0]
    host.cache._clock = lambda: now[0]
    assert host.sync()
    assert logged[-1] == 'Models loaded: 0, 0 MB held, at most 2 at once.'
    [spec] = [s for s, _r, _s in host.channels.values()]
    with host.cache.using(spec.run_id, lambda: object()):
        pass
    logged.clear()
    host.sync()
    assert logged == ['Models loaded: 1, 0 MB held, at most 2 at once.']
    logged.clear()
    host.sync()
    assert logged == []  # nothing changed, nothing said
    now[0] = 61
    host.sync()
    assert logged == [f'Dropped model {spec.run_id} (idle).', 'Models loaded: 0, 0 MB held, at most 2 at once.']


def test_the_idle_and_cap_flags_refuse_a_value_below_zero(capsys):
    import pytest
    from plaid_models import cli
    base = ['serve', '--url', 'http://x', '--token-file', '/t', '--home', '/h']
    for flag in ('--idle-minutes', '--gpu-memory-mb'):
        for bad in ('-5', 'nan', 'many'):
            with pytest.raises(SystemExit):
                cli.parser().parse_args(base + [flag, bad])
        assert getattr(cli.parser().parse_args(base + [flag, '0']), flag[2:].replace('-', '_')) == 0
    assert 'below 0' in capsys.readouterr().err


def control_ask(host, request, requester='keeper@x.com'):
    from plaid_models.serve import ControlService
    helper = servicetest.Helper(project_id=F.PID)
    helper.requester_id = requester
    return servicetest.run(ControlService(host, F.PID), request, helper)


def with_maintainer(sync):
    """The sync client as the control channel needs it: users, and the status write."""
    sync.project['maintainers'] = ['keeper@x.com']

    class Users:
        def get(self, uid):
            return {'id': uid, 'is_admin': False}

    def set_config(pid, ns, key, value, audit_message=None):
        sync.project['config'].setdefault(ns, {})[key] = copy.deepcopy(value)
    sync.users = Users()
    sync.projects.set_config = set_config
    return sync


def test_use_this_model_serves_it_at_once(tmp_path):
    """MR-SERVE L2: the channel reopens on the model put in use with the
    answer, not at the next sync."""
    home = trained_home(tmp_path)
    sync = with_maintainer(SyncClient(F.project()))
    host = Host(None, home, Plugins(), sync_client=sync, log=lambda m: None)
    host.sync()
    first = host.channels[(F.PID, F.GLOSS)][0].run_id
    run = home.records.run(first)
    home.records.promote(F.PID, F.GLOSS, home.records.add_run(**{k: v for k, v in run.items() if k != 'id'}))
    host.sync()
    assert host.channels[(F.PID, F.GLOSS)][0].run_id != first
    h = control_ask(host, {'action': 'use', 'unit_id': F.GLOSS, 'run_id': first})
    assert h.errors == [] and h.results == [{'unitId': F.GLOSS, 'runId': first}]
    assert host.channels[(F.PID, F.GLOSS)][0].run_id == first


def test_an_ask_on_a_project_gone_before_any_pass_is_dropped(tmp_path):
    """MR-SERVE L1: deleted, or no longer an IGT project, before a pass took
    up its ask: the ask is dropped at the next sync. One on a listed IGT
    project stays."""
    home = trained_home(tmp_path)
    sync = SyncClient(F.project())
    said = []
    host = Host(None, home, Plugins(), sync_client=sync, log=said.append)
    home.records.ask('gone', F.GLOSS, 'Gloss')
    kept = home.records.ask(F.PID, F.GLOSS, 'Gloss')
    host.sync()
    assert [r['id'] for r in home.records.waiting_runs()] == [kept]
    assert 'Project gone is gone or no longer an IGT project: the training asked for there is dropped.' in said
    sync.project['config']['igt']['initialized'] = False
    host.sync()
    assert home.records.waiting_runs() == []


def test_a_model_whose_files_are_gone_is_not_offered_and_a_request_hears_why(tmp_path):
    """MR-SERVE M1: the folder of the model in use moved away. Its channel
    closes at the next sync, the log says so once, and a request that still
    arrives hears that the files are missing, not that the model was replaced."""
    import shutil
    from plaid_models.serve import FILES_MISSING
    home = trained_home(tmp_path)
    sync = SyncClient(F.project())
    said = []
    host = Host(None, home, Plugins(), sync_client=sync, log=said.append)
    host.sync()
    [(spec, _reg, svc)] = host.channels.values()
    folder = Path(home.records.run(spec.run_id)['artifact_path'])
    shutil.move(str(folder), str(tmp_path / 'away'))
    helper = servicetest.run(ChannelService(host, spec, svc.plugin), REQUEST)
    assert helper.errors == [FILES_MISSING]
    host.sync()
    host.sync()
    assert host.channels == {}
    assert len([m for m in said if m.startswith(f'Not offering model {spec.run_id}')]) == 1


def test_a_revoked_token_stops_serve_with_one_plain_line(tmp_path):
    """MR-SERVE M3, MR-JOURNEY L1: a 401 never heals, the token being read
    once. A server that cannot be reached is waited for."""
    import pytest
    from plaid_client import PlaidAPIError
    from plaid_models.access import reach_of
    home = trained_home(tmp_path)
    sync = SyncClient(F.project())
    host = Host(None, home, Plugins(), sync_client=sync, log=lambda m: None)

    def down():
        raise PlaidAPIError('Network error', status=0)
    sync.projects.list = down
    assert host.sync() is False

    def revoked(*a):
        raise PlaidAPIError('HTTP 401 Token revoked or unknown.', status=401)
    sync.projects.list = revoked
    with pytest.raises(SystemExit, match='The server refused the token'):
        host.sync()

    class Client:
        token = 'a.eyJ1c2VyL2lkIjoia2VlcGVyQHguY29tIn0.c'

        class users:
            get = staticmethod(revoked)
    with pytest.raises(SystemExit, match='The server refused the token'):
        reach_of(Client())


def test_a_missing_token_file_is_said_in_one_line(tmp_path):
    import pytest
    from plaid_models import cli
    missing = tmp_path / 'nope.token'
    for command in (['serve', '--plugin', 'lookup'], ['train', '--plugin', 'lookup']):
        with pytest.raises(SystemExit, match=f'Cannot read the token file {missing}: No such file or directory.'):
            cli.main(command + ['--url', 'http://x', '--token-file', str(missing), '--home', str(tmp_path)])
