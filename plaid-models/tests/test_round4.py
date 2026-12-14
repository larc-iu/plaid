"""Round 2026-12-14's trainer fixes: a model goes in only after a comparison
or for a reason of its own the status names, a method change is compared
and converges, an ask of a task the pass does not train stays, a unit that
no count trains says so, each run records the code that wrote it, and a
rescore keeps the model block's score and count of one set."""

from pathlib import Path

import igt_fake as F
from plaid_models import planner, trainer as trainer_module
from plaid_models.home import Home
from plaid_models.plugins import Plugins, base_model
from plaid_models.plugins.lookup import LookupPlugin
from plaid_models.trainer import Trainer
from test_trainer import docs, status_of


class Spy(LookupPlugin):
    """The lookup plug-in under its own name, with a training version, its
    scores as a test says, a model whose scoring raises, and a model that
    no longer loads on its base model."""
    name = 'lookup'

    def __init__(self, training_version='1', accuracy=None, fail_score_of=None, other_base=None, can=True):
        self.training_version = training_version
        self.accuracy = list(accuracy or [])
        self.fail_score_of = fail_score_of
        self.other_base = other_base
        self.can = can

    def score(self, artifact, examples, log):
        if self.fail_score_of and Path(artifact).name == self.fail_score_of:
            raise RuntimeError('CUDA error: an illegal memory access was encountered')
        if self.other_base and Path(artifact).name == self.other_base:
            raise base_model.refuse_other_base('Lookup', 'another copy of the base')
        out = super().score(artifact, examples, log)
        if self.accuracy:
            out['word_accuracy'] = self.accuracy.pop(0)
        return out

    def can_train(self, examples):
        return self.can


def run(client, home, spy=None, **kw):
    t = Trainer(client, home, Plugins(made={'lookup': spy} if spy else {}), 'lookup', log=lambda m: None, **kw)
    t.run()
    return t


def grow(client, prefix='g'):
    client.docs.update({d['id']: d for d in docs(12, prefix=prefix)})


def last_entry(client):
    return status_of(client)['units'][F.GLOSS]['history'][0]


# --- MR-TRAINER H1, MR-PAGE M4: a method change is compared, and converges ---------

def test_two_checkouts_of_different_training_versions_converge_on_the_better_model(tmp_path):
    """The reviewer's case: lookup ``training_version`` 1 trained the model
    in use. Passes of version 2, 1 and 2 followed. Each trained, and each
    put its model in use though it scored lower (0.40 against 0.95, then
    0.30 against 0.40, then 0.20 against 0.30), shown as "Success"."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, Spy('1'))
    first = home.records.active(F.PID, F.GLOSS).run_id
    decisions = []
    for version, accuracy in [('2', [0.40, 0.95]), ('1', [0.30, 0.40]), ('2', [0.20, 0.30])]:
        t = run(client, home, Spy(version, accuracy))
        decisions.append(t.decisions[F.PID][F.GLOSS])
        assert home.records.active(F.PID, F.GLOSS).run_id == first
    # Version 2 trains once and loses. Neither trains again on the same data.
    assert decisions == [planner.Decision(planner.TRAIN, planner.PLUGIN_CHANGED),
                         planner.Decision(planner.SKIP, planner.UNCHANGED),
                         planner.Decision(planner.SKIP, planner.UNCHANGED)]
    lost = home.records.last_run(F.PID, F.GLOSS)
    assert (lost['decision'], lost['decision_reason']) == (planner.KEEP, planner.NOT_BETTER)
    assert lost['incumbent_scores']['word_accuracy'] == 0.95
    assert (last_entry(client)['outcome'], last_entry(client)['outcomeReason']) == ('kept-incumbent', 'not-better')
    assert len(home.records.runs(F.PID, F.GLOSS)) == 2


def test_a_new_training_version_that_scores_better_goes_in_as_better(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, Spy('1'))
    run(client, home, Spy('2', [0.9, 0.5]))
    new = home.records.last_run(F.PID, F.GLOSS)
    assert home.records.active(F.PID, F.GLOSS).run_id == new['id']
    assert (last_entry(client)['outcome'], last_entry(client)['outcomeReason']) == ('promoted', 'better')
    # The old version's pass now finds a method it has not tried against this model: once.
    assert run(client, home, Spy('1', [0.1, 0.9])).decisions[F.PID][F.GLOSS].reason == planner.PLUGIN_CHANGED
    assert run(client, home, Spy('1')).decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.UNCHANGED)
    assert run(client, home, Spy('2')).decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.UNCHANGED)


def test_a_first_model_says_first_model(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    run(client, Home(tmp_path), Spy())
    assert (last_entry(client)['outcome'], last_entry(client)['outcomeReason']) == ('promoted', 'first-model')


# --- MR-PLUGINS H1, MR-TRAINER H1: a model in use that cannot be scored -----------

def test_a_model_in_use_that_cannot_be_scored_stays_in_use_and_the_next_pass_trains_again(tmp_path):
    """The reviewer's case: scoring the model in use raises (a transient
    CUDA error). The candidate, at 0.10, went in as ``first-model``. Kept
    out, it is neither a loss nor the basis of growth (REV H2 b)."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, Spy())
    first = home.records.active(F.PID, F.GLOSS).run_id
    grow(client)
    t = run(client, home, Spy(accuracy=[0.10], fail_score_of=first))
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.GREW)
    last = home.records.last_run(F.PID, F.GLOSS)
    assert home.records.active(F.PID, F.GLOSS).run_id == first
    assert (last['status'], last['decision'], last['decision_reason']) == \
        ('trained', planner.KEEP, planner.INCUMBENT_UNSCORED)
    unit = status_of(client)['units'][F.GLOSS]
    assert unit['history'][0]['outcomeReason'] == 'incumbent-could-not-be-scored' and 'incumbent' not in unit['history'][0]
    # Not "did not beat": the field's reason says nothing was compared (REV M1).
    assert (unit['state'], unit['reason']) == ('ready', 'incumbent-could-not-be-scored')
    # The next pass trains again, scoring working now, and compares.
    t = run(client, home, Spy(accuracy=[0.5, 0.4]))
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.GREW)
    assert home.records.active(F.PID, F.GLOSS).run_id == home.records.last_run(F.PID, F.GLOSS)['id']
    assert last_entry(client)['outcomeReason'] == 'better'


def test_a_model_in_use_that_cannot_be_scored_twice_in_a_row_is_replaced_at_the_second_pass(tmp_path):
    """REV-FIX-TRAINER R2-M1, case I: one growth, then passes with no change.
    Each trained, could not score the model in use, and kept it, so the
    field trained at every pass and the new model never went in."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, Spy())
    first = home.records.active(F.PID, F.GLOSS).run_id
    grow(client)
    t = run(client, home, Spy(accuracy=[0.9], fail_score_of=first))
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.GREW)
    assert home.records.active(F.PID, F.GLOSS).run_id == first
    t = run(client, home, Spy(accuracy=[0.9], fail_score_of=first))
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.GREW)
    second = home.records.last_run(F.PID, F.GLOSS)
    assert (second['decision'], second['decision_reason']) == (planner.PROMOTE, planner.INCUMBENT_CANNOT_LOAD)
    assert home.records.active(F.PID, F.GLOSS).run_id == second['id']
    assert last_entry(client)['outcomeReason'] == 'incumbent-cannot-load'
    # The loop ends: the next pass has nothing to train.
    t = run(client, home, Spy(fail_score_of=first))
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.UNCHANGED)
    assert len([r for r in home.records.runs(F.PID, F.GLOSS) if r['status'] == 'trained']) == 3


def _unscored_after_train_now(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, Spy())
    first = home.records.active(F.PID, F.GLOSS).run_id
    home.records.ask(F.PID, F.GLOSS, 'Gloss')
    t = run(client, home, Spy(accuracy=[0.9], fail_score_of=first))
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.ASKED)
    kept = home.records.last_run(F.PID, F.GLOSS)
    assert (kept['decision'], kept['decision_reason']) == (planner.KEEP, planner.INCUMBENT_UNSCORED)
    assert home.records.active(F.PID, F.GLOSS).run_id == first
    # The card waits for no count: the next pass trains it (REV-LEFT M1).
    unit = status_of(client)['units'][F.GLOSS]
    assert (unit['reason'], unit['nextTrainingSentences']) == (planner.INCUMBENT_UNSCORED, None)
    return client, home, first


def _replaced_and_settled(client, home, first):
    second = home.records.last_run(F.PID, F.GLOSS)
    assert (second['decision'], second['decision_reason']) == (planner.PROMOTE, planner.INCUMBENT_CANNOT_LOAD)
    assert home.records.active(F.PID, F.GLOSS).run_id == second['id']
    t = run(client, home, Spy(fail_score_of=first))
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.UNCHANGED)


def test_a_train_now_that_could_not_score_the_model_in_use_trains_again_at_the_next_nightly_pass(tmp_path):
    """REV-LEFT H1: the card said the field trains again at the next
    training, and the nightly pass skipped it as unchanged: a Train now
    has no reason that still holds the next night."""
    client, home, first = _unscored_after_train_now(tmp_path)
    t = run(client, home, Spy(accuracy=[0.9], fail_score_of=first))
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.ASKED)
    _replaced_and_settled(client, home, first)


def test_a_train_now_that_could_not_score_the_model_in_use_is_replaced_by_the_next_train_now(tmp_path):
    client, home, first = _unscored_after_train_now(tmp_path)
    home.records.ask(F.PID, F.GLOSS, 'Gloss')
    run(client, home, Spy(accuracy=[0.9], fail_score_of=first), asked_only=True)
    _replaced_and_settled(client, home, first)


def test_a_model_in_use_of_another_method_that_cannot_be_scored_is_replaced(tmp_path):
    """REV H2, case D: the plug-in changed, and the model in use cannot be
    scored. The new model was kept out and its files deleted, every growth."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, Spy('1'))
    first = home.records.active(F.PID, F.GLOSS).run_id
    t = run(client, home, Spy('2', accuracy=[0.9], fail_score_of=first))
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.PLUGIN_CHANGED)
    last = home.records.last_run(F.PID, F.GLOSS)
    assert home.records.active(F.PID, F.GLOSS).run_id == last['id']
    assert last['decision_reason'] == planner.OTHER_METHOD_UNSCORED
    assert run(client, home, Spy('2')).decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.UNCHANGED)


def test_a_model_in_use_whose_files_are_gone_trains_at_once_and_is_replaced(tmp_path):
    """REV M4: it waited for growth, unservable."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, Spy())
    first = home.records.active(F.PID, F.GLOSS).run_id
    import shutil
    shutil.rmtree(home.records.run(first)['artifact_path'])
    t = run(client, home, Spy(accuracy=[0.10]))
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.TRAIN, planner.MODEL_FILES_MISSING)
    last = home.records.last_run(F.PID, F.GLOSS)
    assert home.records.active(F.PID, F.GLOSS).run_id == last['id']
    assert last['decision_reason'] == planner.INCUMBENT_CANNOT_LOAD
    assert run(client, home, Spy()).decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.UNCHANGED)


def test_a_model_in_use_refused_for_another_base_is_replaced_at_the_next_training(tmp_path):
    """FIX-PLUGINS M6: the plug-in refuses the model in use for another base.
    The planner loads nothing to find it out: the next training does."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, Spy())
    first = home.records.active(F.PID, F.GLOSS).run_id
    assert run(client, home, Spy(other_base=first)).decisions[F.PID][F.GLOSS].action == planner.SKIP
    grow(client)
    run(client, home, Spy(accuracy=[0.10], other_base=first))
    last = home.records.last_run(F.PID, F.GLOSS)
    assert home.records.active(F.PID, F.GLOSS).run_id == last['id']
    assert last['decision_reason'] == planner.INCUMBENT_CANNOT_LOAD and last['incumbent_scores'] is None


def test_a_new_model_without_a_main_score_fails_and_never_goes_in(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, Spy(accuracy=[None]))
    [r] = home.records.runs(F.PID, F.GLOSS)
    assert r['status'] == 'failed' and r['reason'] == 'not-scored'
    assert home.records.active(F.PID, F.GLOSS) is None
    entry = last_entry(client)
    assert entry['failure'] == 'not-scored' and 'failureDetail' not in entry


# --- MR-TRAINER M1: an ask of a task this pass does not train stays ---------------

def test_a_gloss_only_pass_leaves_a_translation_ask_for_a_pass_that_trains_it(tmp_path):
    proj = F.project(language='en')
    proj['config']['igt']['trainedModels']['fields'][F.TRANS] = True
    client = F.FakeClient(proj, docs(12))
    home = Home(tmp_path)
    asked = home.records.ask(F.PID, F.TRANS, 'Translation', task='translation')
    run(client, home)  # the nightly, gloss only
    assert [r['id'] for r in home.records.waiting_runs()] == [asked]
    # Switched off, it is dropped.
    proj['config']['igt']['trainedModels']['fields'][F.TRANS] = False
    run(client, home)
    assert home.records.waiting_runs() == []


# --- MR-TRAINER M2: a unit no count trains says so --------------------------------

def test_a_unit_with_nothing_to_score_names_no_next_training(tmp_path):
    """The reviewer's case: 24 checked sentences, the plug-in cannot train
    on them (CWoMP's calibration set). The card said "Enough checked
    sentences for the next training."."""
    client = F.FakeClient(F.project(), docs(12))
    run(client, Home(tmp_path), Spy(can=False))
    unit = status_of(client)['units'][F.GLOSS]
    assert (unit['state'], unit['reason']) == ('not-enough-data', 'nothing-to-score')
    assert unit['eligibleSentences'] == 24 and unit['nextTrainingSentences'] is None


def test_a_unit_whose_growth_training_failed_names_no_next_training(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, Spy())
    assert status_of(client)['units'][F.GLOSS]['nextTrainingSentences'] == 29
    grow(client)
    run(client, home, Spy(accuracy=[None]))
    unit = status_of(client)['units'][F.GLOSS]
    assert (unit['state'], unit['reason'], unit['nextTrainingSentences']) == ('ready', 'last-run-failed', None)
    assert run(client, home, Spy()).decisions[F.PID][F.GLOSS].reason == planner.FAILED_ON_THIS_DATA
    assert status_of(client)['units'][F.GLOSS]['nextTrainingSentences'] is None


def test_a_failed_train_now_with_a_model_keeps_the_growth_count(tmp_path):
    """REV L2: the count of the next training was hidden, though growth trains it."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, Spy())
    run(client, home, Spy(accuracy=[None]), force=True)
    unit = status_of(client)['units'][F.GLOSS]
    assert (unit['reason'], unit['eligibleSentences'], unit['nextTrainingSentences']) == ('last-run-failed', 24, 29)


def test_a_method_that_lost_before_growth_is_tried_again_after_it(tmp_path):
    """REV M2: versions 1, 2 and 3 on one home. After growth, a version that
    lost to the model in use at the smaller count skipped."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, Spy('1'))
    first = home.records.active(F.PID, F.GLOSS).run_id
    run(client, home, Spy('2', [0.1, 0.9]))
    grow(client)
    assert run(client, home, Spy('3', [0.1, 0.9])).decisions[F.PID][F.GLOSS].reason == planner.PLUGIN_CHANGED
    assert run(client, home, Spy('2', [0.1, 0.9])).decisions[F.PID][F.GLOSS].reason == planner.PLUGIN_CHANGED
    assert run(client, home, Spy('2')).decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.UNCHANGED)
    assert home.records.active(F.PID, F.GLOSS).run_id == first


# --- MR-TRAINER M5: the code that wrote each run ------------------------------------

def test_every_run_records_the_code_of_its_pass_read_once(tmp_path, monkeypatch):
    calls = []

    def version():
        calls.append(1)
        return f'commit{len(calls)}', False
    monkeypatch.setattr(trainer_module, 'code_version', version)
    client = F.FakeClient(F.project(second_gloss=True), docs(12) + [F.document('few', [F.human_sentence('ev=house')])])
    home = Home(tmp_path)
    run(client, home, Spy())
    assert len(calls) == 1
    [r] = home.records.runs(F.PID, F.GLOSS)
    assert r['snapshot']['code'] == 'commit1' and r['plugin_version'] == Spy.version
    assert ('code', 'plaidModels', 'commit1') in home.records.recipe(r['id'])
    # A field with too few: its run records the code too.
    [few] = home.records.runs(F.PID, F.GLOSS2)
    assert few['status'] == 'not-enough-data' and few['snapshot']['code'] == 'commit1'


# --- MR-TRAINER L2: after rescore, the model block's score and count are of one set -

def test_rescore_leaves_a_comparison_whose_test_set_changed_as_it_was(tmp_path):
    client = F.FakeClient(F.project(), docs(12, sentences_each=20))
    home = Home(tmp_path)
    run(client, home, Spy())
    first = home.records.active(F.PID, F.GLOSS).run_id
    run(client, home, Spy(accuracy=[0.1, 0.9]), force=True)  # the candidate loses
    last = home.records.last_run(F.PID, F.GLOSS)
    assert last['decision'] == planner.KEEP and last['split']['unit'] == 'document'
    shown = {'word_accuracy': 0.9, 'words': 1, 'correct': 1}
    home.records.update_run(last['id'], incumbent_scores=shown)
    # One of its held-out documents lost all but one sentence since.
    held = last['split']['held_out_ids'][0]
    client.docs[held] = F.document(held, [F.human_sentence('ev=house')], version=2)
    Trainer(client, home, Plugins(made={'lookup': Spy()}), 'lookup', log=lambda m: None).rescore()
    block = status_of(client)['units'][F.GLOSS]['model']
    assert block['runId'] == first
    assert block['heldOutSentences'] == last['split']['held_out']
    assert (block['wordAccuracy'], block['heldOutWords']) == (0.9, 1)
    assert home.records.run(last['id'])['incumbent_scores'] == shown
