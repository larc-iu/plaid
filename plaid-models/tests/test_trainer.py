"""The trainer's whole pass over a fake project, with the lookup plug-in and
a spy: what trains, what is skipped and read again, the records, the
published status, keep-the-better and the kept models, and that nothing
held out reaches training."""

import json
from pathlib import Path

import pytest

import igt_fake as F
from plaid_models import planner
from plaid_models.home import Home
from plaid_models.plugins import Plugins
from plaid_models.plugins.lookup import LookupPlugin
from plaid_models import settings
from plaid_models.settings import DEFAULTS
from plaid_models.split import hash_fraction
from plaid_models.trainer import Trainer

WORDS = ['ev=house', 'gel+iyor=come+PROG', 'kedi=cat', 'su=water', 'bak+tı=look+PST']


def docs(n_docs, sentences_each=2, version=1, prefix='d'):
    out = []
    for i in range(n_docs):
        sents = [F.human_sentence(*[WORDS[(i + k + j) % len(WORDS)] for j in range(3)])
                 for k in range(sentences_each)]
        out.append(F.document(f'{prefix}{i}', sents, version=version))
    return out


class Spy(LookupPlugin):
    """The lookup plug-in, remembering what it trained on and scored, and
    scoring as a test says."""
    name = 'spy'

    def __init__(self):
        self.trained, self.scored, self.accuracy = [], [], []

    def train(self, examples, workdir, ctx, log):
        self.trained.append([e['id'] for e in examples])
        return super().train(examples, workdir, ctx, log)

    def score(self, artifact, examples, log):
        self.scored.append((Path(artifact).name, [e['id'] for e in examples]))
        out = super().score(artifact, examples, log)
        if self.accuracy:
            out['word_accuracy'] = self.accuracy.pop(0)
        return out


def trainer(client, home, plugin_name='lookup', spy=None, **kw):
    made = {'spy': spy} if spy else {}
    return Trainer(client, home, Plugins(made=made), plugin_name, log=lambda m: None, **kw)


def status_of(client):
    return client.project['config']['igt']['trainedModelsStatus']


def test_a_first_pass_trains_records_and_publishes(tmp_path):
    client = F.FakeClient(F.project(), docs(12, sentences_each=20))
    home = Home(tmp_path)
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.NO_MODEL)
    [run] = home.records.runs(F.PID, F.GLOSS)
    assert run['status'] == 'trained' and run['decision'] == 'promoted'
    assert run['plugin'] == 'lookup' and run['field_name'] == 'Gloss'
    assert run['split']['unit'] == 'document' and run['split']['held_out_ids']
    assert set(run['snapshot']['documents']) == {f'd{i}' for i in range(12)}
    assert Path(run['artifact_path']).is_dir()
    assert run['scores']['words'] > 0 and run['scores']['word_accuracy'] == 1.0
    assert home.records.active(F.PID, F.GLOSS).run_id == run['id']
    st = status_of(client)
    assert st['units'][F.GLOSS]['state'] == 'ready'
    m = st['units'][F.GLOSS]['model']
    assert m['serviceId'] == f'trained-{F.GLOSS}' and st['split']['heldOutDocuments'] == run['split']['held_out_ids']
    assert m['heldOutCorrectWords'] == m['heldOutWords'] == run['scores']['words']
    assert st['units'][F.GLOSS]['minimumSentences'] == 10 and st['checkedAt'].endswith('Z')
    # The note field holds no gloss role: not a gloss field, never trained.
    assert set(st['units']) == {F.GLOSS}


def test_a_second_pass_with_nothing_new_reads_no_document_and_writes_nothing(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    client.fetched.clear()
    writes = len(client.config_writes)
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.UNCHANGED)
    assert client.fetched == [] and len(client.config_writes) == writes
    assert len(home.records.runs(F.PID, F.GLOSS)) == 1


def test_a_changed_document_alone_is_read_again(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    client.fetched.clear()
    changed = docs(12, version=2)[3]
    client.put(changed)
    trainer(client, home).run()
    assert client.fetched == ['d3']


def test_growth_by_a_fifth_retrains_and_keeps_the_better(tmp_path):
    held = sorted(f'd{i}' for i in range(40) if hash_fraction(f'd{i}') < 0.1)
    client = F.FakeClient(F.project(), docs(20))
    home = Home(tmp_path)
    spy = Spy()
    trainer(client, home, 'spy', spy).run()
    first = home.records.active(F.PID, F.GLOSS).run_id
    # Twenty more train-side documents: past a fifth more sentences.
    client.docs.update({d['id']: d for d in docs(40) if d['id'] not in held})
    spy.accuracy = [0.5, 0.9]  # the candidate scores worse than the incumbent
    t = trainer(client, home, 'spy', spy)
    t.run()
    assert t.decisions[F.PID][F.GLOSS].reason == planner.GREW
    last = home.records.last_run(F.PID, F.GLOSS)
    assert last['decision'] == 'kept-incumbent' and last['incumbent_scores']['word_accuracy'] == 0.9
    assert home.records.active(F.PID, F.GLOSS).run_id == first
    # A losing candidate's files go.
    assert last['artifact_deleted'] == 1 and not Path(last['artifact_path']).exists()
    assert status_of(client)['units'][F.GLOSS]['reason'] == 'kept-incumbent'
    # The incumbent and the candidate were scored on the same held-out sentences.
    assert spy.scored[-1][1] == spy.scored[-2][1]


def test_promotion_keeps_one_other_model_and_deletes_the_rest(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    spy = Spy()
    paths = []
    for n in range(3):
        if n:
            client.docs.update({d['id']: d for d in docs(12 + 6 * n, prefix=f'g{n}-')})
            spy.accuracy = [0.9 + n / 100, 0.5]
        trainer(client, home, 'spy', spy).run()
        paths.append(home.records.active(F.PID, F.GLOSS).run_id)
    assert len(set(paths)) == 3
    runs = {r['id']: r for r in home.records.runs(F.PID, F.GLOSS)}
    a = home.records.active(F.PID, F.GLOSS)
    assert a.run_id == paths[2] and home.records.kept_models(F.PID, F.GLOSS, 1) == [paths[1]]
    assert runs[paths[0]]['artifact_deleted'] == 1 and not Path(runs[paths[0]]['artifact_path']).exists()
    assert Path(runs[paths[1]]['artifact_path']).is_dir()
    entries = {h['runId']: h for h in status_of(client)['units'][F.GLOSS]['history']}
    assert [r for r, h in entries.items() if h['canUse']] == [paths[1]]


def test_a_kept_model_older_than_the_history_shown_still_has_its_entry(tmp_path):
    from dataclasses import replace
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    spy = Spy()
    trainer(client, home, 'spy', spy).run()
    first = home.records.active(F.PID, F.GLOSS).run_id
    client.docs.update({d['id']: d for d in docs(12, prefix='g-')})
    spy.accuracy = [0.99, 0.5]
    trainer(client, home, 'spy', spy).run()
    settings.use(replace(DEFAULTS, history_length=1))
    trainer(client, home, 'spy', spy, force=True).run()  # a third run, which loses
    history = status_of(client)['units'][F.GLOSS]['history']
    assert len(history) == 3  # the newest, then the model in use and the kept one beyond the cap
    assert [h['runId'] for h in history if h['canUse']] == [first]


def test_nothing_held_out_reaches_training(tmp_path):
    client = F.FakeClient(F.project(), docs(30, sentences_each=20))
    home = Home(tmp_path)
    spy = Spy()
    trainer(client, home, 'spy', spy).run()
    run = home.records.last_run(F.PID, F.GLOSS)
    held_docs = set(run['split']['held_out_ids'])
    assert held_docs
    [trained] = spy.trained
    assert not {s.rsplit('-s', 1)[0] for s in trained} & held_docs
    # The lookup model holds no form seen only in held-out documents.
    held_only = {'zzheld'}
    hd = sorted(held_docs)[0]
    # Still 20 sentences, so the field stays split by document.
    client.put(F.document(hd, [F.human_sentence('zzheld=secret', 'ev=house')] * 20, version=5))
    trainer(client, home, 'lookup').run()
    for r in home.records.runs(F.PID, F.GLOSS):
        if r['plugin'] == 'lookup' and not r['artifact_deleted']:
            lexicon = json.loads((Path(r['artifact_path']) / 'lookup.json').read_text())
            assert not held_only & set(lexicon)


def test_too_few_sentences_is_not_enough_data_once(tmp_path):
    client = F.FakeClient(F.project(), docs(2))
    home = Home(tmp_path)
    trainer(client, home).run()
    trainer(client, home).run()
    runs = home.records.runs(F.PID, F.GLOSS)
    assert [r['status'] for r in runs] == ['not-enough-data']
    unit = status_of(client)['units'][F.GLOSS]
    assert unit.pop('about')['name'] == 'Lookup'
    assert unit == {
        'task': 'gloss', 'layerId': F.GLOSS, 'state': 'not-enough-data', 'reason': 'too-few-sentences',
        'eligibleSentences': 4, 'minimumSentences': 10, 'nextTrainingSentences': 10, 'heldOutBy': 'sentence', 'history': []}


def test_machine_values_never_train(tmp_path):
    sents = [[('ev', [('ev', 'house')], 'machine')] for _ in range(30)]
    client = F.FakeClient(F.project(), [F.document('d0', sents)])
    home = Home(tmp_path)
    trainer(client, home).run()
    assert status_of(client)['units'][F.GLOSS]['eligibleSentences'] == 0


def test_the_off_switch_marks_every_field_off_and_trains_nothing(tmp_path):
    client = F.FakeClient(F.project({'igt': {'trainedModels': {'fields': {}}}}, second_gloss=True), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    assert home.records.runs() == []
    assert {f: s['state'] for f, s in status_of(client)['units'].items()} == {F.GLOSS: 'off', F.GLOSS2: 'off'}


def test_a_project_that_never_set_the_switch_is_off(tmp_path):
    project = F.project(second_gloss=True)
    del project['config']['igt']['trainedModels']
    client = F.FakeClient(project, docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    assert home.records.runs() == []
    assert {f: s['state'] for f, s in status_of(client)['units'].items()} == {F.GLOSS: 'off', F.GLOSS2: 'off'}


def test_a_field_switched_off_keeps_its_last_models_block(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    model = status_of(client)['units'][F.GLOSS]['model']
    client.project['config']['igt']['trainedModels'] = {'fields': {}}
    trainer(client, home).run()
    field = status_of(client)['units'][F.GLOSS]
    assert field['state'] == 'off' and field['model'] == model


def test_each_gloss_field_is_its_own_model(tmp_path):
    client = F.FakeClient(F.project(second_gloss=True), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    st = status_of(client)['units']
    assert st[F.GLOSS]['state'] == 'ready'
    # The documents have no French glosses: nothing to train on.
    assert st[F.GLOSS2]['state'] == 'not-enough-data'


def test_a_renamed_field_keeps_its_model(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    first = home.records.active(F.PID, F.GLOSS).run_id
    client.project = F.project(gloss_name='Glosses')
    for d in client.docs.values():
        d['text_layers'][0]['token_layers'][2]['span_layers'][0]['name'] = 'Glosses'
        d['version'] += 1
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.GLOSS].action == planner.SKIP
    assert home.records.active(F.PID, F.GLOSS).run_id == first


def test_a_dry_run_writes_nothing(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    t = trainer(client, home, dry_run=True)
    t.run()
    assert t.decisions[F.PID][F.GLOSS].action == planner.TRAIN
    assert home.records.runs() == [] and client.config_writes == []
    assert not home.cache_dir(F.PID).exists()


def test_a_failed_run_is_recorded_and_not_tried_again_on_the_same_data(tmp_path):
    class Broken(LookupPlugin):
        name = 'broken'

        def train(self, *a, **kw):
            raise RuntimeError('out of memory')

    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    t = Trainer(client, home, Plugins(made={'broken': Broken()}), 'broken', log=lambda m: None)
    t.run()
    [run] = home.records.runs()
    assert run['status'] == 'failed' and run['reason'] == 'RuntimeError: out of memory'
    # The unit's state is a code. The failed entry says error, with the line as its detail.
    entry = status_of(client)['units'][F.GLOSS]
    [failed] = entry.pop('history')
    assert failed['failure'] == 'error' and failed['failureDetail'] == 'RuntimeError: out of memory'
    assert entry.pop('about')['name'] == 'Lookup'
    # MR-TRAINER M2: no count trains it until its data change, so the
    # status names none (the card said "Enough checked sentences").
    assert entry == {'task': 'gloss', 'layerId': F.GLOSS, 'state': 'failed', 'reason': 'training-failed',
                     'eligibleSentences': 24, 'minimumSentences': 10, 'nextTrainingSentences': None,
                     'heldOutBy': 'sentence'}
    assert failed['outcome'] == 'failed' and failed['report'] is False and 'wordAccuracy' not in failed
    t.run()
    assert t.decisions[F.PID][F.GLOSS].reason == planner.FAILED_ON_THIS_DATA
    assert len(home.records.runs()) == 1
    # A new version of the plug-in tries again.
    t.plugin.version = '2'
    t.run()
    assert t.decisions[F.PID][F.GLOSS].reason == planner.NO_MODEL


@pytest.mark.parametrize('n', [DEFAULTS.minimum_documents - 1])
def test_a_small_project_splits_by_sentence(tmp_path, n):
    client = F.FakeClient(F.project(), docs(n, sentences_each=3))
    home = Home(tmp_path)
    trainer(client, home).run()
    run = home.records.last_run(F.PID, F.GLOSS)
    assert run['split']['unit'] == 'sentence'
    assert status_of(client)['split'] == {'unit': 'sentence', 'heldOutDocuments': [], 'heldOutShare': 0.1,
                                          'minimumDocuments': 10, 'minimumHeldOutSentences': 20}
    assert status_of(client)['units'][F.GLOSS]['model']['split'] == 'sentence'


def test_a_kept_incumbent_is_not_trained_again_on_the_same_data(tmp_path):
    # The plan compares today's data with the last comparison's, a losing
    # candidate's included, not with the incumbent's own run: else a model
    # that keeps winning is challenged every night and the status written twice.
    held = sorted(f'd{i}' for i in range(40) if hash_fraction(f'd{i}') < 0.1)
    client = F.FakeClient(F.project(), docs(20))
    home = Home(tmp_path)
    spy = Spy()
    trainer(client, home, 'spy', spy).run()
    client.docs.update({d['id']: d for d in docs(40) if d['id'] not in held})
    spy.accuracy = [0.5, 0.9]
    trainer(client, home, 'spy', spy).run()
    writes = len(client.config_writes)
    t = trainer(client, home, 'spy', spy)
    t.run()
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.UNCHANGED)
    assert len(client.config_writes) == writes


def test_the_trainer_writes_the_status_key_and_nothing_else(tmp_path):
    client = F.FakeClient(F.project(second_gloss=True), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    client.docs.update({d['id']: d for d in docs(30, prefix='g')})
    trainer(client, home).run()
    client.project['config']['igt']['trainedModels'] = {'fields': {}}
    trainer(client, home).run()
    assert client.config_writes
    assert {(ns, key) for ns, key, _ in client.config_writes} == {('igt', 'trainedModelsStatus')}
    assert client.project['config']['igt']['trainedModels'] == {'fields': {}}


def test_one_pass_at_a_time_per_home(tmp_path, monkeypatch):
    import fcntl
    from plaid_models import trainer as trainer_module
    home = Home(tmp_path)
    slept = []
    monkeypatch.setattr(trainer_module.time, 'sleep', slept.append)
    with open(home.path / 'train.lock', 'w') as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        with pytest.raises(SystemExit, match='still was after 12 hours'):
            trainer(F.FakeClient(F.project(), docs(12)), home).run()
    assert sum(slept) == DEFAULTS.lock_wait_hours * 3600
    (home.path / 'work' / 'killed-run').mkdir(parents=True)
    trainer(F.FakeClient(F.project(), docs(12)), home).run()
    assert not (home.path / 'work' / 'killed-run').exists()


def test_a_pass_waits_for_the_lock_rather_than_skipping_every_project(tmp_path, monkeypatch):
    import fcntl
    from plaid_models import trainer as trainer_module
    home = Home(tmp_path)
    held = open(home.path / 'train.lock', 'w')
    fcntl.flock(held, fcntl.LOCK_EX)
    logs = []

    def sleep(s):  # the other pass ends while this one waits
        held.close()
    monkeypatch.setattr(trainer_module.time, 'sleep', sleep)
    client = F.FakeClient(F.project(), docs(12))
    Trainer(client, home, Plugins(), 'lookup', log=logs.append).run()
    assert any('waiting for it' in m for m in logs)
    assert home.records.active(F.PID, F.GLOSS)


def test_a_field_the_plugin_cannot_train_ends_with_nothing_to_score(tmp_path):
    """A plug-in's ``can_train`` says no (CWoMP: its calibration set has no
    word its training can evaluate): nothing trains, nothing fails, and the
    field reads not-enough-data with nothing-to-score."""
    spy = Spy()
    spy.can_train = lambda examples: False
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    t = trainer(client, home, 'spy', spy)
    t.run()
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.NOT_ENOUGH_DATA, planner.NOTHING_TO_SCORE)
    assert spy.trained == []
    [run] = home.records.runs(F.PID, F.GLOSS)
    assert run['status'] == 'not-enough-data' and run['reason'] == 'nothing-to-score'
    f = status_of(client)['units'][F.GLOSS]
    assert (f['state'], f['reason']) == ('not-enough-data', 'nothing-to-score')
    # Once it can, it trains.
    spy.can_train = lambda examples: True
    trainer(client, home, 'spy', spy).run()
    assert len(spy.trained) == 1


# --- overrides, the published split, reports, history, Train now -----------------

def test_a_document_held_out_by_an_override_never_reaches_the_train_side(tmp_path):
    spy = Spy()
    data = docs(12)
    auto_train = [d['id'] for d in data if hash_fraction(d['id']) >= 0.1]
    forced = auto_train[0]
    client = F.FakeClient(F.project({'igt': {'trainedModelsSplit': {forced: 'held-out', 'gone-doc': 'train'}}}),
                          data)
    home = Home(tmp_path)
    trainer(client, home, 'spy', spy).run()
    forced_sentences = {f'{forced}-s{k}' for k in range(2)}
    [trained] = spy.trained
    assert not forced_sentences & set(trained)
    assert forced_sentences <= set(spy.scored[0][1])
    st = status_of(client)
    assert forced in st['split']['heldOutDocuments'] and 'gone-doc' not in st['split']['heldOutDocuments']
    facts = home.records.project_split(F.PID)['documents']
    assert facts[forced] == {'eligibleSentences': {F.GLOSS: 2}, 'heldOutSentences': {F.GLOSS: 2},
                             'side': 'held-out', 'override': 'held-out'}
    assert set(facts) == {d['id'] for d in data}


def test_a_changed_override_retrains_on_the_new_held_out_set(tmp_path):
    client = F.FakeClient(F.project(), docs(12, sentences_each=20))
    home = Home(tmp_path)
    trainer(client, home).run()
    held = status_of(client)['split']['heldOutDocuments']
    client.project['config']['igt']['trainedModelsSplit'] = {held[0]: 'train', 'd5': 'held-out'} \
        if held[0] != 'd5' else {held[0]: 'train', 'd6': 'held-out'}
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.GLOSS].reason == planner.HELD_OUT_CHANGED
    assert held[0] not in status_of(client)['split']['heldOutDocuments']


def test_a_run_keeps_its_report_with_document_ids_and_mix_ups(tmp_path):
    client = F.FakeClient(F.project(), docs(12, sentences_each=20))
    home = Home(tmp_path)
    trainer(client, home).run()
    [run] = home.records.runs(F.PID, F.GLOSS)
    report = json.loads(home.report_path(F.PID, F.GLOSS, run['id']).read_text())
    held_docs = set(run['split']['held_out_ids'])
    assert {s['documentId'] for s in report['sentences']} == held_docs
    # Each sentence's number in its document, as the Analyze editor numbers it: s<i> is the (i+1)th.
    assert report['sentences'] and all(s['position'] == int(s['sentenceId'].rsplit('-s', 1)[1]) + 1
                                       for s in report['sentences'])
    assert report['heldOutWords'] == run['scores']['words'] and report['mixUps'] == []
    w = report['sentences'][0]['words'][0]
    assert set(w) == {'form', 'expected', 'predicted', 'correct'} and w['correct'] is True
    assert 'sentences' not in run['scores']
    [entry] = status_of(client)['units'][F.GLOSS]['history']
    assert entry['runId'] == run['id'] and entry['report'] is True and entry['inUse'] is True
    assert entry['trigger'] == planner.NO_MODEL and entry['outcome'] == 'promoted'


def test_reports_of_runs_off_the_history_are_deleted(tmp_path, monkeypatch):
    from dataclasses import replace
    settings.use(replace(DEFAULTS, history_length=2))
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    for _ in range(4):
        trainer(client, home, force=True).run()
    runs = home.records.runs(F.PID, F.GLOSS)
    assert len(runs) == 4
    # The first is the model in use (the later ones tie and lose to it), so
    # its report stays for model.runId though its entry fell off.
    assert home.records.active(F.PID, F.GLOSS).run_id == runs[0]['id']
    kept = sorted(p.stem for p in home.reports_dir(F.PID, F.GLOSS).glob('*.json'))
    assert kept == sorted([runs[0]['id']] + [r['id'] for r in runs[2:]])
    # The history shows the last two, and the model in use beyond them.
    assert [h['runId'] for h in status_of(client)['units'][F.GLOSS]['history']] == [runs[3]['id'], runs[2]['id'], runs[0]['id']]


def test_train_now_trains_an_unchanged_field_and_the_next_training_is_shown(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    assert status_of(client)['units'][F.GLOSS]['nextTrainingSentences'] == 29  # 24 eligible, a fifth more
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.GLOSS].action == planner.SKIP
    t = trainer(client, home, force=True)
    t.run()
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.ASKED)
    assert status_of(client)['units'][F.GLOSS]['history'][0]['trigger'] == 'asked'


def test_train_now_does_not_train_under_the_minimum(tmp_path):
    client = F.FakeClient(F.project(), docs(2))
    t = trainer(client, Home(tmp_path), force=True)
    t.run()
    assert t.decisions[F.PID][F.GLOSS].action == planner.NOT_ENOUGH_DATA


def test_the_polygloss_scores_and_the_plain_counts_are_published_per_run(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    trainer(client, Home(tmp_path)).run()
    unit = status_of(client)['units'][F.GLOSS]
    for block in (unit['model'], unit['history'][0]):
        assert block['glossMer'] == 0.0 and block['segmentationF1'] == 1.0
        assert block['segmentationCorrectWords'] == block['glossCorrectAmongSegmentedWords'] == block['heldOutWords']


def test_a_run_scored_before_the_new_scores_lacks_their_keys():
    from plaid_models.status import model_status
    run = {'id': 'r', 'field_id': 'f', 'plugin': 'cwomp', 'split': {}, 'scores': {'word_accuracy': 0.5}}
    assert not {'glossMer', 'segmentationF1', 'segmentationCorrectWords',
                'glossCorrectAmongSegmentedWords'} & set(model_status(run))


# --- rescore (round 2026-12-13) ---------------------------------------------------

def test_rescore_scores_the_model_in_use_again_on_its_own_held_out_set(tmp_path):
    """A run stored before the PolyGloss metrics gets them, its report is
    written again, and the status is republished. Nothing trains."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    run_id = home.records.active(F.PID, F.GLOSS).run_id
    old = home.records.run(run_id)
    home.records.update_run(run_id, scores={k: old['scores'][k] for k in ('word_accuracy', 'words', 'correct')})
    home.report_path(F.PID, F.GLOSS, run_id).unlink()
    # A document added since does not join the run's held-out set.
    client.docs.update({d['id']: d for d in docs(1, prefix='new')})
    t = trainer(client, home)
    t.rescore()
    run = home.records.run(run_id)
    assert run['scores'] == old['scores']
    assert run['scores']['gloss_mer'] is not None
    assert home.report_path(F.PID, F.GLOSS, run_id).exists()
    assert status_of(client)['units'][F.GLOSS]['model']['glossMer'] == run['scores']['gloss_mer']
    assert [r['id'] for r in home.records.runs()] == [run_id] and not t.decisions


def test_rescore_leaves_a_run_whose_held_out_documents_are_gone(tmp_path):
    client = F.FakeClient(F.project(), docs(12, sentences_each=20))
    home = Home(tmp_path)
    trainer(client, home).run()
    run_id = home.records.active(F.PID, F.GLOSS).run_id
    scores = {'word_accuracy': 0.5, 'words': 2, 'correct': 1}
    home.records.update_run(run_id, scores=scores)
    for d in home.records.run(run_id)['split']['held_out_ids']:
        del client.docs[d]
    trainer(client, home).rescore()
    assert home.records.run(run_id)['scores'] == scores


def test_the_rescore_command_takes_the_train_connection_and_plugin_options():
    from plaid_models.cli import parser
    args = parser().parse_args(['rescore', '--url', 'http://x', '--token-file', 't', '--project', 'p1',
                                '--plugin', 'lookup'])
    assert (args.command, args.project, args.plugin) == ('rescore', ['p1'], 'lookup')


def test_a_model_trained_before_the_plugins_training_version_trains_once_more(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    run_id = home.records.active(F.PID, F.GLOSS).run_id
    snapshot = home.records.run(run_id)['snapshot']
    assert snapshot['training_version'] == LookupPlugin.training_version
    home.records.update_run(run_id, snapshot={k: v for k, v in snapshot.items() if k != 'training_version'})
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.PLUGIN_CHANGED)
    # Compared like any other: it scores no better than the old one, which stays.
    assert home.records.active(F.PID, F.GLOSS).run_id == run_id
    made = home.records.last_run(F.PID, F.GLOSS)
    assert (made['decision'], made['decision_reason']) == (planner.KEEP, planner.NOT_BETTER)
    assert made['incumbent_scores'] is not None
    t.run()  # it waits again
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.UNCHANGED)


# --- each field's own unit -------------------------------------------------------

HASHED = ['doc16', 'doc25', 'doc26', 'doc38']  # the documents of doc0 to doc59 the hash holds out


def gloss_docs(n, each, prefix='doc', translated=None):
    """``n`` documents of ``each`` checked gloss sentences. ``translated``
    maps a document to how many of its sentences have a person's translation."""
    out = []
    for i in range(n):
        d = f'{prefix}{i}'
        specs = [[WORDS[(i + k + j) % len(WORDS)] for j in range(3)] for k in range(each)]
        t = (translated or {}).get(d, 0)
        out.append(F.document(d, [F.human_sentence(*w) for w in specs],
                              translations=[('a translation', 'human') if k < t else None for k in range(each)]))
    return out


def gloss_decision(client, home):
    t = trainer(client, home)
    t.run()
    return t.decisions[F.PID][F.GLOSS]


def test_a_short_field_never_moves_another_fields_held_out_set(tmp_path):
    """The first review's input: 60 documents of 10 checked gloss sentences,
    four held out by the hash, and a few translations added elsewhere. Only
    the gloss field trains."""
    home = Home(tmp_path)
    client = F.FakeClient(F.project(), gloss_docs(60, 10))
    assert gloss_decision(client, home) == planner.Decision(planner.TRAIN, planner.NO_MODEL)
    [run] = home.records.runs(F.PID, F.GLOSS)
    assert run['split']['unit'] == 'document' and run['split']['held_out_ids'] == HASHED
    outside = [f'doc{i}' for i in range(60) if f'doc{i}' not in HASHED][:8]
    steps = [{d: 1 for d in outside}, {d: 1 for d in outside}, {**{d: 1 for d in outside}, outside[0]: 2},
             {d: 1 for d in outside}]
    for translated in steps:
        for d in gloss_docs(60, 10, translated=translated):
            if d['id'] in outside:
                d['version'] = 2 + sum(translated.values())
                client.put(d)
        assert gloss_decision(client, home) == planner.Decision(planner.SKIP, planner.UNCHANGED)
        fields = home.records.field_splits(F.PID)
        assert fields[F.GLOSS] == {'unit': 'document', 'held_out_ids': HASHED}
        # The translation field, which holds no translation in the held-out
        # documents, is split by sentence on its own.
        assert fields[F.TRANS]['unit'] == 'sentence'
        assert status_of(client)['split']['heldOutDocuments'] == HASHED
        facts = home.records.project_split(F.PID)['documents']
        assert {d for d, f in facts.items() if f['side'] == 'held-out'} == set(HASHED)
    assert len(home.records.runs(F.PID, F.GLOSS)) == 1
    assert status_of(client)['units'][F.GLOSS]['heldOutBy'] == 'document'


def test_a_document_whose_only_checked_data_are_split_by_sentence_reads_split_by_sentence(tmp_path):
    home = Home(tmp_path)
    data = gloss_docs(60, 10)
    # doc16, held out by the hash, has translations and no gloss.
    data[16] = F.document('doc16', [[('ev', None, 'human')]] * 3, translations=[('house', 'human')] * 3)
    data[17] = gloss_docs(60, 10)[17]
    client = F.FakeClient(F.project({'igt': {'trainedModelsSplit': {'doc5': 'train'}}}), data)
    trainer(client, home).run()
    facts = home.records.project_split(F.PID)['documents']
    assert facts['doc16']['side'] == 'sentence' and facts['doc25']['side'] == 'held-out'
    assert facts['doc5']['side'] == 'train' and facts['doc4']['side'] == 'train'
    assert status_of(client)['split']['heldOutDocuments'] == ['doc25', 'doc26', 'doc38']


def test_the_change_of_unit_retrains_once_each_way(tmp_path):
    home = Home(tmp_path)
    # Four held-out documents of 4 sentences: 16, too few, by sentence.
    client = F.FakeClient(F.project(), gloss_docs(40, 4))
    assert gloss_decision(client, home).reason == planner.NO_MODEL
    first = home.records.active(F.PID, F.GLOSS).run_id
    assert home.records.run(first)['split']['unit'] == 'sentence'
    assert status_of(client)['units'][F.GLOSS]['heldOutBy'] == 'sentence'
    assert gloss_decision(client, home) == planner.Decision(planner.SKIP, planner.UNCHANGED)
    # A fifth checked sentence in each: 20, by document.
    for d in gloss_docs(40, 5):
        if d['id'] in HASHED:
            d['version'] = 2
            client.put(d)
    assert gloss_decision(client, home) == planner.Decision(planner.TRAIN, planner.HELD_OUT_CHANGED)
    second = home.records.last_run(F.PID, F.GLOSS)
    assert second['split']['unit'] == 'document' and second['split']['held_out_ids'] == HASHED
    # The model in use trained on most of the new held-out set: no
    # comparison, the new one goes in, and no score of the old one is kept.
    assert second['decision'] == 'promoted' and second['decision_reason'] == planner.INCUMBENT_SAW_HELD_OUT
    assert second['incumbent_scores'] is None
    assert gloss_decision(client, home) == planner.Decision(planner.SKIP, planner.UNCHANGED)
    # One sentence unchecked in a held-out document: 19, by sentence again.
    client.put({**gloss_docs(40, 4)[16], 'version': 3})
    assert gloss_decision(client, home) == planner.Decision(planner.TRAIN, planner.HELD_OUT_CHANGED)
    third = home.records.last_run(F.PID, F.GLOSS)
    assert third['split']['unit'] == 'sentence' and third['decision'] == 'promoted'
    assert third['incumbent_scores'] is None
    assert gloss_decision(client, home) == planner.Decision(planner.SKIP, planner.UNCHANGED)
    assert len(home.records.runs(F.PID, F.GLOSS)) == 3


def test_new_held_out_sentences_wait_for_growth(tmp_path):
    """By sentence, about one new checked sentence in ten is held out. The
    model in use never trained on it, so it waits for growth like the others,
    and its score reads as one over an earlier held-out set meanwhile."""
    home = Home(tmp_path)
    client = F.FakeClient(F.project(), gloss_docs(40, 4))
    gloss_decision(client, home)
    first = home.records.active(F.PID, F.GLOSS).run_id
    names = [f'new{k}' for k in range(400) if hash_fraction(f'new{k}') >= 0.1][:40]
    decisions, changed_unscored = [], 0
    for night, name in enumerate(names):
        client.put(F.document(name, [F.human_sentence(WORDS[night % 5], WORDS[(night + 1) % 5])]))
        decisions.append(gloss_decision(client, home))
        model = status_of(client)['units'][F.GLOSS]['model']
        if decisions[-1].action == planner.TRAIN:
            # Scored, or compared, on today's held-out set: the current one.
            assert 'testSetChanged' not in model
        elif model.get('testSetChanged'):
            changed_unscored += 1
    trains = [d for d in decisions if d.action == planner.TRAIN]
    # 160 sentences grow by a fifth at 192: the 32nd night, and only then.
    assert trains == [planner.Decision(planner.TRAIN, planner.GREW)]
    assert decisions[31] == trains[0]
    # Some nights held out a new sentence and did not train.
    assert changed_unscored > 0
    assert home.records.run(first)['split']['unit'] == 'sentence'


def test_an_override_onto_a_document_the_model_trained_on_retrains_by_sentence_too(tmp_path):
    home = Home(tmp_path)
    # Held-out documents of 3 sentences, with the override's 15: by sentence throughout.
    client = F.FakeClient(F.project(), gloss_docs(40, 3))
    gloss_decision(client, home)
    client.project['config']['igt']['trainedModelsSplit'] = {'doc3': 'held-out'}
    assert gloss_decision(client, home) == planner.Decision(planner.TRAIN, planner.HELD_OUT_CHANGED)
    run = home.records.last_run(F.PID, F.GLOSS)
    assert run['split']['unit'] == 'sentence' and {f'doc3-s{k}' for k in range(3)} <= set(run['split']['held_out_ids'])
    assert gloss_decision(client, home) == planner.Decision(planner.SKIP, planner.UNCHANGED)
    # Back to automatic: what was held out is no longer, which the model
    # never trained on, so nothing to retrain for.
    client.project['config']['igt']['trainedModelsSplit'] = {}
    assert gloss_decision(client, home) == planner.Decision(planner.SKIP, planner.UNCHANGED)
    assert status_of(client)['units'][F.GLOSS]['model']['testSetChanged'] is True
