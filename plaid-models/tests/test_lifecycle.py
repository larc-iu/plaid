"""What ends a run, a field or a project: a training that fails (an exit
included), a pass killed mid-run, a field that loses its role, a project
deleted from the server. And what the status shows of a model kept over a
candidate on a new held-out set."""

from pathlib import Path

import igt_fake as F
from plaid_models import planner
from plaid_models.channels import summary_for
from plaid_models.home import Home
from plaid_models.plugins import Plugins
from plaid_models.plugins.lookup import LookupPlugin
from plaid_models.split import hash_fraction
from plaid_models.status import shown_run
from plaid_models.trainer import TRAINING, Trainer
from test_trainer import Spy, docs, status_of, trainer


class Exits(LookupPlugin):
    """Fails as CWoMP's training steps do, with SystemExit."""
    name = 'exits'
    fail = True

    def train(self, examples, workdir, ctx, log):
        if self.fail:
            raise SystemExit('train_retrieval.py failed (exit 1).')
        return super().train(examples, workdir, ctx, log)


def exits_trainer(client, home, plugin, **kw):
    return Trainer(client, home, Plugins(made={'exits': plugin}), 'exits', log=lambda m: None, **kw)


def test_a_training_that_exits_ends_failed_not_training(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    exits_trainer(client, home, Exits()).run()
    [run] = home.records.runs()
    assert run['status'] == 'failed' and 'train_retrieval.py failed' in run['reason']
    assert status_of(client)['units'][F.GLOSS]['state'] == 'failed'
    assert status_of(client)['units'][F.GLOSS]['reason'] == 'training-failed'
    assert not (tmp_path / 'work').exists() or not any((tmp_path / 'work').iterdir())


def test_a_failure_leaves_the_model_in_use_serving(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    p = Exits()
    p.fail = False
    exits_trainer(client, home, p).run()
    first = home.records.active(F.PID, F.GLOSS).run_id
    p.fail = True
    client.docs.update({d['id']: d for d in docs(30, prefix='g')})  # grown: trains again
    exits_trainer(client, home, p).run()
    assert home.records.active(F.PID, F.GLOSS).run_id == first
    assert home.records.last_run(F.PID, F.GLOSS)['status'] == 'failed'
    st = status_of(client)['units'][F.GLOSS]
    assert st['state'] == 'ready' and st['reason'] == 'last-run-failed' and st['model']


def test_a_run_a_killed_pass_left_training_ends_failed_and_trains_again_at_the_next_pass(tmp_path):
    """MR-TRAINER H2: a pass killed during a field's first training (a
    reboot, a deploy). The next pass marked it failed, kept its digest, and
    never trained the field again on the same data."""
    from plaid_models.trainer import data_digest
    client = F.FakeClient(F.project(), docs(12, sentences_each=20))
    home = Home(tmp_path)
    from plaid_models.split import project_split
    unit, held = project_split([f'd{i}' for i in range(12)], {})
    digest = data_digest(F.GLOSS, 'lookup', LookupPlugin.version, {f'd{i}': 1 for i in range(12)}, unit, held)
    run_id = home.records.add_run(project_id=F.PID, field_id=F.GLOSS, field_name='Gloss', plugin='lookup',
                                  plugin_version=LookupPlugin.version, status=TRAINING, eligible=240,
                                  digest=digest)
    home.records.set_state(F.PID, F.GLOSS, TRAINING, None, 240)
    (home.model_dir(F.PID, F.GLOSS, run_id)).mkdir(parents=True)
    # A pass that ends the run and trains nothing (another project only).
    trainer(client, home).run(['another-project'])
    old = home.records.run(run_id)
    assert old['status'] == 'failed' and old['reason'].startswith('interrupted') and old['digest'] == digest
    assert not home.model_dir(F.PID, F.GLOSS, run_id).exists()
    entry = status_of(client)['units'][F.GLOSS]
    assert [h['failure'] for h in entry['history']] == ['interrupted']
    # Its own state, and no count: the next pass trains it whatever its count (REV-LEFT M1).
    assert (entry['state'], entry['reason'], entry['nextTrainingSentences']) == ('failed', 'training-interrupted', None)
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.NO_MODEL)
    assert status_of(client)['units'][F.GLOSS]['state'] == 'ready'
    assert home.records.active(F.PID, F.GLOSS) is not None


def test_a_growth_training_a_killed_pass_left_trains_again_for_the_same_reason(tmp_path):
    client = F.FakeClient(F.project(), docs(12, sentences_each=20))
    home = Home(tmp_path)
    trainer(client, home).run()
    first = home.records.active(F.PID, F.GLOSS).run_id
    run_id = home.records.add_run(project_id=F.PID, field_id=F.GLOSS, field_name='Gloss', plugin='lookup',
                                  plugin_version=LookupPlugin.version, status=TRAINING, eligible=240,
                                  digest='x', snapshot={'trigger': planner.GREW})
    home.records.set_state(F.PID, F.GLOSS, TRAINING, None, 240)
    trainer(client, home).run(['another-project'])
    unit = status_of(client)['units'][F.GLOSS]
    assert (unit['state'], unit['reason']) == ('ready', 'last-run-interrupted')
    # Unchanged data, no growth since the model in use: trained again all the same.
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.GREW)
    last = home.records.last_run(F.PID, F.GLOSS)
    assert last['status'] == 'trained' and last['incumbent_run_id'] == first
    t.run()
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.UNCHANGED)


class Kills(LookupPlugin):
    """A training that kills the pass that runs it, as the kernel's
    out-of-memory killer would: nothing of the pass's own handling runs."""
    name = 'lookup'

    def train(self, examples, workdir, ctx, log):
        raise KeyboardInterrupt


def test_a_training_that_kills_the_pass_is_tried_again_once_and_then_waits_like_a_failure(tmp_path):
    """REV-FIX-TRAINER H1: every pass trained it first and died there, so the
    projects after it were never reached."""
    import pytest
    client = F.FakeClient(F.project(), docs(12, sentences_each=20))
    home = Home(tmp_path)
    killer = Trainer(client, home, Plugins(made={'lookup': Kills()}), 'lookup', log=lambda m: None)
    with pytest.raises(KeyboardInterrupt):
        killer.run()
    t = Trainer(client, home, Plugins(made={'lookup': Kills()}), 'lookup', log=lambda m: None)
    with pytest.raises(KeyboardInterrupt):
        t.run()
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.NO_MODEL)
    t = trainer(client, home)
    t.run()
    # Twice stopped on the same data: it waits like a failed training.
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.FAILED_ON_THIS_DATA)
    unit = status_of(client)['units'][F.GLOSS]
    assert (unit['state'], unit['reason'], unit['nextTrainingSentences']) == ('failed', 'training-failed', None)
    # Train now tries it again.
    t = trainer(client, home, force=True)
    t.run()
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.NO_MODEL)
    assert home.records.active(F.PID, F.GLOSS) is not None


def test_one_failed_status_write_at_a_trainings_start_does_not_strand_it(tmp_path):
    """MR-TRAINER H2: core answered the publish right after the run was
    marked training with a 502, and the run stayed ``training``."""
    client = F.FakeClient(F.project(), docs(12, sentences_each=20))
    home = Home(tmp_path)
    real = client.projects.set_config
    calls = []

    def flaky(*a, **kw):
        calls.append(a)
        if len(calls) == 1:
            raise RuntimeError('502 Bad Gateway')
        return real(*a, **kw)
    client.projects.set_config = flaky
    t = trainer(client, home)
    t.run()
    [run] = home.records.runs(F.PID, F.GLOSS)
    assert run['status'] == 'trained' and home.records.active(F.PID, F.GLOSS).run_id == run['id']
    assert status_of(client)['units'][F.GLOSS]['state'] == 'ready'


class Script(LookupPlugin):
    """Trains by running a script as CWoMP's steps do (``run_step``), one
    that a test writes."""
    name = 'script'
    body = 'raise SystemExit(1)\n'

    def train(self, examples, workdir, ctx, log):
        import sys
        from plaid_models.plugins.cwomp_model import run_step
        src = Path(workdir) / 'src'
        src.mkdir(parents=True, exist_ok=True)
        (src / 'step.py').write_text(self.body)
        run_step(sys.executable, 'step.py', [], workdir, log)
        return super().train(examples, workdir, ctx, log)


def failed_entry(tmp_path, body):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    p = Script()
    p.body = body
    Trainer(client, home, Plugins(made={'script': p}), 'script', log=lambda m: None).run()
    [run] = home.records.runs()
    assert run['status'] == 'failed'
    [entry] = status_of(client)['units'][F.GLOSS]['history']
    return run, entry


def test_a_training_out_of_gpu_memory_says_so(tmp_path, capfd):
    run, entry = failed_entry(tmp_path, (
        'import sys\n'
        'print("epoch 1", flush=True)\n'
        'sys.stderr.write("Traceback (most recent call last):\\n  File \\"x.py\\", line 1\\n"\n'
        '                 "torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB.\\n")\n'
        'sys.exit(1)\n'))
    assert run['reason'] == 'out-of-memory'
    assert entry['failure'] == 'out-of-memory' and 'failureDetail' not in entry
    # The script's output still reaches the log, as it did before its end was kept.
    out, err = capfd.readouterr()
    assert 'epoch 1' in out and 'CUDA out of memory' in err


def test_a_failed_training_script_gives_its_exception_line(tmp_path):
    run, entry = failed_entry(tmp_path, (
        'import sys\n'
        'for i in range(3):\n'
        '    sys.stderr.write(f"\\r{i * 50}%|#####| step {i}")\n'
        'sys.stderr.write("\\n")\n'
        'raise ValueError("the lexicon has no entry for <unk>")\n'))
    assert run['reason'] == 'ValueError: the lexicon has no entry for <unk>'
    assert entry['failure'] == 'error' and entry['failureDetail'] == run['reason']


def test_a_training_script_stopped_by_a_signal_was_interrupted(tmp_path):
    run, entry = failed_entry(tmp_path, 'import os, signal\nos.kill(os.getpid(), signal.SIGTERM)\n')
    assert run['reason'].startswith('interrupted') and entry['failure'] == 'interrupted'
    assert 'failureDetail' not in entry


def test_a_training_script_killed_or_crashed_says_its_signal(tmp_path):
    # SIGKILL is the kernel's out-of-memory killer as often as a person: no interruption.
    run, entry = failed_entry(tmp_path, 'import os, signal\nos.kill(os.getpid(), signal.SIGKILL)\n')
    assert run['reason'] == 'step.py failed (exit -9). Killed by SIGKILL.'
    assert entry['failure'] == 'error' and entry['failureDetail'] == run['reason']


def test_the_reason_of_a_failure_raised_in_process():
    from plaid_models.failures import OUT_OF_MEMORY, failure_reason, last_line
    assert failure_reason(RuntimeError('CUDA out of memory. Tried to allocate 20.00 MiB')) == OUT_OF_MEMORY
    assert failure_reason(SystemExit('NLLB needs torch.')) == 'NLLB needs torch.'
    assert failure_reason(KeyError('gloss')) == "KeyError: 'gloss'"
    assert len(failure_reason(ValueError('x' * 1000))) == 300
    # The last line with text, when no traceback was printed.
    assert last_line('loading\n\x1b[31mno GPU found\x1b[0m\n\n') == 'no GPU found'
    assert last_line('') is None


def test_an_errors_line_is_cleaned_of_paths_and_control_characters():
    from plaid_models.failures import clean
    # A traceback's line with a path: only its last component stays.
    assert clean("FileNotFoundError: [Errno 2] No such file or directory: '/home/op/.plaid-models/p1/lex.tsv'") \
        == "FileNotFoundError: [Errno 2] No such file or directory: 'lex.tsv'"
    # Two paths, one with a line number, and a URL and a fraction left alone.
    assert clean('cannot copy /srv/plaid/work/a.bin to /mnt/data/b.bin at /opt/x/train.py:12, '
                 'see http://core:8080/api/v1 for 3/4') \
        == 'cannot copy a.bin to b.bin at train.py:12, see http://core:8080/api/v1 for 3/4'
    # Escape codes and other control characters go.
    assert clean('\x1b[31mValueError\x1b[0m: bad\x07 value\x00\tnow') == 'ValueError: bad value now'
    assert len(clean('x' * 1000)) == 300


def test_the_reason_is_never_a_progress_bar():
    from plaid_models.failures import ERROR, OUT_OF_MEMORY, StepFailed, failure_reason, last_line
    bar = 'epoch 1:  45%|####      | 9/20 [00:03<00:04]'
    assert last_line(f'loading the lexicon\n{bar}\n') == 'loading the lexicon'
    assert last_line('ready\r\nstep 1\rstep 2\rstep 3\n') == 'ready'
    # Nothing but progress: the plain Error, with no detail.
    assert failure_reason(StepFailed('step.py failed (exit 1).', 1, f'step 1\rstep 2\n{bar}\n')) == ERROR
    # Out of memory only on CUDA's or torch's own words.
    assert failure_reason(StepFailed('x', 1, 'torch.OutOfMemoryError: oops')) == OUT_OF_MEMORY
    assert failure_reason(StepFailed('x', 1, 'MemoryError: out of memory')) == 'MemoryError: out of memory'


def test_an_error_with_no_line_has_no_detail(tmp_path):
    run, entry = failed_entry(tmp_path, 'import sys\nsys.stderr.write("50%|#####| 1/2\\r")\nsys.exit(1)\n')
    assert run['reason'] == 'error'
    assert entry['failure'] == 'error' and 'failureDetail' not in entry


def test_a_killed_pass_is_published_at_once_even_for_a_project_this_pass_skips(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run_id = home.records.add_run(project_id=F.PID, field_id=F.GLOSS, field_name='Gloss', plugin='lookup',
                                  plugin_version=LookupPlugin.version, status=TRAINING, eligible=24, digest='x')
    home.records.set_state(F.PID, F.GLOSS, TRAINING, None, 24)
    trainer(client, home).run(['another-project'])
    assert home.records.run(run_id)['status'] == 'failed'
    unit = status_of(client)['units'][F.GLOSS]
    assert unit['state'] == 'failed' and unit['reason'] == 'training-interrupted'
    assert unit['nextTrainingSentences'] is None
    assert [h['failure'] for h in unit['history']] == ['interrupted']


def test_a_project_with_no_gloss_field_gets_no_status(tmp_path):
    proj = F.project()
    span = proj['text_layers'][0]['token_layers'][2]['span_layers'][0]
    del span['config']['igt']['lexiconField']
    client = F.FakeClient(proj, docs(12))
    trainer(client, Home(tmp_path)).run()
    assert client.config_writes == []


def unrole(client):
    span = client.project['text_layers'][0]['token_layers'][2]['span_layers'][0]
    del span['config']['igt']['lexiconField']


def test_a_field_that_lost_its_role_is_closed_and_its_files_deleted(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    [run] = home.records.runs()
    assert Path(run['artifact_path']).is_dir()
    unrole(client)
    trainer(client, home).run()
    [run] = home.records.runs()
    assert run['closed_at'] and run['artifact_deleted'] == 1
    assert not (home.project_models_dir(F.PID) / F.GLOSS).exists()
    assert home.records.active(F.PID, F.GLOSS) is None and home.records.states(F.PID) == {}
    # Its last field gone, the project's status key is removed, once.
    assert 'trainedModelsStatus' not in client.project['config']['igt']
    writes = len(client.config_writes)
    trainer(client, home).run()
    assert len(client.config_writes) == writes


def test_a_dry_run_closes_no_field(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    unrole(client)
    trainer(client, home, dry_run=True).run()
    assert home.records.active(F.PID, F.GLOSS) is not None


def gone_project(tmp_path):
    """A home that trained the demo project, and a server that lists only
    another project now."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    assert home.cache_dir(F.PID).is_dir() and home.project_models_dir(F.PID).is_dir()
    other = F.FakeClient(F.project(), [])
    other.project['id'] = 'p-other'
    return home, other


def test_a_project_the_server_no_longer_lists_is_pruned(tmp_path):
    home, other = gone_project(tmp_path)
    trainer(other, home).run()
    assert not home.cache_dir(F.PID).exists() and not home.project_models_dir(F.PID).exists()
    assert home.records.active(F.PID, F.GLOSS) is None
    assert all(r['closed_at'] for r in home.records.runs(F.PID))
    assert F.PID not in home.records.project_ids()


def test_nothing_is_pruned_from_a_narrowed_failed_or_maintainers_listing(tmp_path):
    from plaid_models.access import Reach
    home, other = gone_project(tmp_path)
    trainer(other, home).run(['p-other'])
    trainer(other, home, dry_run=True).run()
    # Not an admin's token: its listing misses the projects it has no role on.
    other.project['maintainers'] = ['keeper@x.com']
    Trainer(other, home, Plugins(), 'lookup', reach=Reach('keeper@x.com', False), log=lambda m: None).run()
    assert home.records.active(F.PID, F.GLOSS) is not None
    other.list_fails = True
    try:
        trainer(other, home).run()
    except ConnectionError:
        pass
    assert home.cache_dir(F.PID).is_dir() and home.project_models_dir(F.PID).is_dir()
    assert home.records.active(F.PID, F.GLOSS) is not None


def test_a_maintainers_pass_covers_only_the_projects_its_owner_maintains(tmp_path):
    """A writer's project is skipped with one line, untouched: nothing read,
    trained or published. One its owner no longer maintains is skipped too,
    its models left on disk and in use for when they maintain it again. A
    home used by another account, even an admin's, needs nothing of it."""
    from plaid_models.access import Reach
    keeper = Reach('keeper@x.com', False)
    client = F.FakeClient(F.project(), docs(12))
    client.project['maintainers'] = ['root@x.com']
    client.project['writers'] = ['keeper@x.com']
    client.base_url = 'http://plaid:8080'
    home = Home(tmp_path)
    said = []
    Trainer(client, home, Plugins(), 'lookup', reach=keeper, log=said.append).run()
    assert said == ['Demo (p1): skipped, keeper@x.com does not maintain it.']
    assert client.fetched == [] and client.config_writes == [] and home.records.runs() == []

    client.project['maintainers'] = ['root@x.com', 'keeper@x.com']
    Trainer(client, home, Plugins(), 'lookup', reach=keeper, log=said.append).run()
    assert home.records.active(F.PID, F.GLOSS) is not None and client.config_writes

    client.project['maintainers'] = ['root@x.com']
    writes = len(client.config_writes)
    Trainer(client, home, Plugins(), 'lookup', reach=keeper, log=lambda m: None).run()
    assert home.records.active(F.PID, F.GLOSS) is not None and home.project_models_dir(F.PID).is_dir()
    assert home.cache_dir(F.PID).is_dir() and len(client.config_writes) == writes

    assert not (tmp_path / 'account').exists()
    Trainer(client, home, Plugins(), 'lookup', reach=Reach('root@x.com', True), log=lambda m: None).run()
    assert home.records.active(F.PID, F.GLOSS) is not None


def test_a_kept_incumbent_shows_its_score_on_the_held_out_set_shown(tmp_path):
    client = F.FakeClient(F.project(), docs(20, sentences_each=20))
    home = Home(tmp_path)
    spy = Spy()
    trainer(client, home, 'spy', spy).run()
    first = home.records.active(F.PID, F.GLOSS).run_id
    first_run = home.records.run(first)
    # Twenty more documents, some of them held out: a new held-out set.
    client.docs.update({d['id']: d for d in docs(40, sentences_each=20)})
    assert any(hash_fraction(f'd{i}') < 0.1 for i in range(20, 40))
    spy.accuracy = [0.5, 0.9]
    trainer(client, home, 'spy', spy).run()
    last = home.records.last_run(F.PID, F.GLOSS)
    assert last['decision'] == 'kept-incumbent' and home.records.active(F.PID, F.GLOSS).run_id == first
    assert last['split']['held_out_ids'] != first_run['split']['held_out_ids']
    m = status_of(client)['units'][F.GLOSS]['model']
    assert status_of(client)['split']['heldOutDocuments'] == last['split']['held_out_ids']
    assert 'testSetChanged' not in m
    assert m['wordAccuracy'] == 0.9 and m['heldOutWords'] == last['incumbent_scores']['words']
    assert m['heldOutSentences'] == last['split']['held_out']
    assert m['trainSentences'] == first_run['split']['train'] and m['trainedAt'] == first_run['finished_at']
    shown = shown_run(home.records, F.PID, F.GLOSS, first_run)
    # The channel says the card's score, on the card's test sentences.
    said = summary_for('Spy', 'Gloss', shown)
    assert f"On {m['heldOutSentences']} test sentence" in said
    assert f"{m['heldOutCorrectWords']} of {m['heldOutWords']} words correctly" in said


def test_no_path_is_built_from_an_id_that_could_leave_its_folder(tmp_path):
    import pytest
    from plaid_models.home import Home
    home = Home(tmp_path / 'home')
    for bad in ('..', '../x', 'a/b', '', '.', None):
        with pytest.raises(ValueError):
            home.cache_dir(bad)
        with pytest.raises(ValueError):
            home.field_models_dir('p1', bad)
    # A folder with such a name, or a link, is never taken for a project.
    (tmp_path / 'outside').mkdir()
    (tmp_path / 'home' / 'cache').mkdir()
    (tmp_path / 'home' / 'cache' / 'linked').symlink_to(tmp_path / 'outside')
    (tmp_path / 'home' / 'cache' / 'we.ird').mkdir()
    assert home.known_project_dirs() == set()


def test_a_home_folder_serves_the_server_its_first_pass_named(tmp_path):
    import pytest
    import igt_fake as F
    from plaid_models.home import Home
    from plaid_models.plugins import Plugins
    from plaid_models.trainer import Trainer
    home = Home(tmp_path)
    client = F.FakeClient(F.project(), [])
    client.base_url = 'http://prod:8080/'
    Trainer(client, home, Plugins(), 'lookup', log=lambda m: None).run()
    assert (tmp_path / 'server').read_text() == 'http://prod:8080\n'
    other = F.FakeClient(F.project(), [])
    other.base_url = 'http://localhost:8085'
    with pytest.raises(SystemExit, match='holds the models of http://prod:8080'):
        Trainer(other, home, Plugins(), 'lookup', log=lambda m: None).run()


def test_a_failed_run_is_tried_again_when_the_held_out_set_changes(tmp_path):
    """The failed digest covers the split, so an override that moves a
    document tries the field again on unchanged documents."""
    client = F.FakeClient(F.project(), docs(12, sentences_each=20))
    home = Home(tmp_path)
    exits_trainer(client, home, Exits()).run()
    t = exits_trainer(client, home, Exits())
    t.run()
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.FAILED_ON_THIS_DATA)
    from plaid_models.split import project_split
    _, held = project_split([f'd{i}' for i in range(12)], {})
    client.project['config']['igt']['trainedModelsSplit'] = {held[0]: 'train'}
    t = exits_trainer(client, home, Exits())
    t.run()
    assert t.decisions[F.PID][F.GLOSS].action == planner.TRAIN


def test_a_pass_skips_a_project_another_accounts_model_server_holds(tmp_path):
    """MR-SERVE H1: another account holds the project's control service (its
    model server answers the Models page). This pass writes nothing there:
    no records, no status, no notice, and says so in one line. The claim of
    the pass's own account, its server online or briefly down, changes nothing."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    held = {'service_id': 'trained-models', 'online': True, 'claimed_by_name': 'Admin', 'claimed_by_you': False}
    client.services = {F.PID: [held]}
    said = []
    Trainer(client, home, Plugins(), 'lookup', log=said.append).run()
    assert home.records.runs(F.PID) == [] and home.records.states(F.PID) == {}
    assert client.config_writes == [] and client.notices == []
    assert 'Demo (p1): skipped, the model server of Admin holds it.' in said
    client.services = {F.PID: [{**held, 'online': False, 'claimed_by_you': True}]}
    trainer(client, home).run()
    assert home.records.active(F.PID, F.GLOSS) is not None and 'trainedModelsStatus' in client.project['config']['igt']


HELD = {'service_id': 'trained-models', 'online': True, 'claimed_by_name': 'Admin', 'claimed_by_you': False}


def test_rescore_skips_a_project_another_accounts_model_server_holds(tmp_path):
    """REV-FIX-SERVE L2: rescore published this home's records over the
    status another account's model server owns."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    run_id = home.records.active(F.PID, F.GLOSS).run_id
    scores = {'word_accuracy': 0.5, 'words': 2, 'correct': 1}
    home.records.update_run(run_id, scores=scores)
    client.services = {F.PID: [HELD]}
    client.config_writes.clear()
    said = []
    Trainer(client, home, Plugins(), 'lookup', log=said.append).rescore()
    assert home.records.run(run_id)['scores'] == scores and client.config_writes == []
    assert 'Demo (p1): skipped, the model server of Admin holds it.' in said


def test_a_killed_training_on_a_project_another_account_holds_ends_in_the_records_only(tmp_path):
    """REV-FIX-SERVE L2: the interrupted run's end published this home's
    status and a notice on a project another account's model server holds."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run_id = home.records.add_run(project_id=F.PID, field_id=F.GLOSS, field_name='Gloss', plugin='lookup',
                                  plugin_version=LookupPlugin.version, status=TRAINING, eligible=24)
    home.records.set_state(F.PID, F.GLOSS, TRAINING, None, 24)
    client.services = {F.PID: [HELD]}
    said = []
    Trainer(client, home, Plugins(), 'lookup', log=said.append).run(['another-project'])
    assert home.records.run(run_id)['status'] == 'failed'
    assert client.config_writes == [] and client.notices == []
    assert 'Project p1: not published, the model server of Admin holds it.' in said


def test_the_use_command_refuses_a_project_another_accounts_model_server_holds(tmp_path, monkeypatch):
    import pytest
    from plaid_models import cli
    from plaid_models.access import EVERY
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    first = home.records.active(F.PID, F.GLOSS).run_id
    client.services = {F.PID: [HELD]}
    client.config_writes.clear()
    monkeypatch.setattr(cli, '_client', lambda url, token_file: client)
    monkeypatch.setattr(cli, '_reach', lambda client, say=True: EVERY)
    with pytest.raises(SystemExit, match='The model server of Admin holds this project'):
        cli.main(['use', '--url', 'http://x', '--token-file', '/t', '--home', str(tmp_path),
                  '--project', F.PID, '--field', F.GLOSS, '--run', first])
    assert home.records.active(F.PID, F.GLOSS).run_id == first and client.config_writes == []
