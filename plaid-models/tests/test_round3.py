"""Round 2026-12-13's last fixes: a model that predicts nothing fails, a
rescore keeps counts and the model block in step, serve publishes the
settings in the file, a recipe that cannot be built fails nothing, and the
lookup plug-in refuses an empty gloss."""

from pathlib import Path

import igt_fake as F
from plaid_models import planner
from plaid_models.home import Home
from plaid_models.plugins import Plugins
from plaid_models.plugins.lookup import LookupPlugin
from plaid_models.reports import read_report
from plaid_models.trainer import PREDICTS_NOTHING, Trainer
from test_control import ask, setup
from test_trainer import docs, status_of


class Silent(LookupPlugin):
    """Trains as lookup does, and then proposes nothing for any word."""
    name = 'silent'

    def score(self, artifact, examples, log):
        out = super().score(artifact, examples, log)
        out['predicted_words'] = 0
        return out


class Spy(LookupPlugin):
    name = 'spy'

    def __init__(self, accuracy=None, broken_recipe=False):
        self.accuracy, self.broken_recipe = list(accuracy or []), broken_recipe

    def recipe(self, examples):
        if self.broken_recipe:
            raise FileNotFoundError('config/hydra/train_pointer.yaml')
        return super().recipe(examples)

    def score(self, artifact, examples, log):
        out = super().score(artifact, examples, log)
        if self.accuracy:
            out['word_accuracy'] = self.accuracy.pop(0)
        return out


def run(client, home, name, plugin, **kw):
    t = Trainer(client, home, Plugins(made={name: plugin}), name, log=lambda m: None, **kw)
    t.run()
    return t


def test_a_first_model_that_predicts_nothing_fails_and_is_not_put_in_use(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, 'silent', Silent())
    [r] = home.records.runs()
    assert r['status'] == 'failed' and r['reason'] == PREDICTS_NOTHING
    assert home.records.active(F.PID, F.GLOSS) is None
    unit = status_of(client)['units'][F.GLOSS]
    assert (unit['state'], unit['reason']) == ('failed', 'predicts-nothing')
    [entry] = unit['history']
    assert entry['outcome'] == 'failed' and entry['failure'] == 'predicts-nothing' and entry['report'] is False
    # Its files go, and the same data waits like any failure.
    assert r['artifact_deleted'] == 1 or not Path(r['artifact_path'] or '/nonexistent').exists()
    t = run(client, home, 'silent', Silent())
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.FAILED_ON_THIS_DATA)


def test_a_later_model_that_predicts_nothing_leaves_the_model_in_use(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, 'silent', LookupPlugin())  # a lookup model, named silent here
    first = home.records.active(F.PID, F.GLOSS).run_id
    run(client, home, 'silent', Silent(), force=True)
    assert home.records.active(F.PID, F.GLOSS).run_id == first
    unit = status_of(client)['units'][F.GLOSS]
    assert (unit['state'], unit['reason']) == ('ready', 'last-run-failed')
    assert unit['history'][0]['failure'] == 'predicts-nothing'


def test_a_model_that_proposes_something_is_offered_whatever_its_score(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, 'spy', Spy(accuracy=[0.0]))
    assert home.records.active(F.PID, F.GLOSS) is not None


def test_a_recipe_that_cannot_be_built_fails_nothing(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    logs = []
    Trainer(client, home, Plugins(made={'spy': Spy(broken_recipe=True)}), 'spy', log=logs.append).run()
    [r] = home.records.runs()
    assert r['status'] == 'trained' and home.records.recipe(r['id']) is None
    assert any('No recipe recorded' in m for m in logs)
    assert status_of(client)['units'][F.GLOSS]['history'][0]['recipe'] is False


def test_rescore_keeps_a_history_entrys_counts_with_its_report(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, 'spy', Spy())
    run_id = home.records.active(F.PID, F.GLOSS).run_id
    held = home.records.run(run_id)['split']['held_out_ids']
    # One held-out document loses a sentence since the training.
    client.docs[held[0]] = F.document(held[0], [F.human_sentence('ev=house')], version=2)
    Trainer(client, home, Plugins(made={'spy': Spy()}), 'spy', log=lambda m: None).rescore()
    entry = next(h for h in status_of(client)['units'][F.GLOSS]['history'] if h['runId'] == run_id)
    report = read_report(home.report_path(F.PID, F.GLOSS, run_id))
    assert entry['heldOutSentences'] == len(report['sentences'])
    assert entry['heldOutWords'] == report['heldOutWords']


def test_rescore_gives_the_model_block_the_new_scores_when_the_incumbent_was_kept(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    run(client, home, 'spy', Spy())
    first = home.records.active(F.PID, F.GLOSS).run_id
    run(client, home, 'spy', Spy(accuracy=[0.1, 0.9]), force=True)  # the candidate loses
    last = home.records.last_run(F.PID, F.GLOSS)
    assert last['decision'] == planner.KEEP and home.records.active(F.PID, F.GLOSS).run_id == first
    home.records.update_run(last['id'], incumbent_scores={'word_accuracy': 0.9, 'words': 1, 'correct': 1})
    home.records.update_run(first, scores={'word_accuracy': 0.9, 'words': 1, 'correct': 1})
    Trainer(client, home, Plugins(made={'spy': Spy()}), 'spy', log=lambda m: None).rescore()
    block = status_of(client)['units'][F.GLOSS]['model']
    assert block['runId'] == first and 'glossMer' in block and 'segmentationF1' in block
    assert 'gloss_mer' in home.records.run(last['id'])['incumbent_scores']


def test_serve_publishes_the_settings_the_file_holds_now(tmp_path):
    home, host, _ = setup(tmp_path)
    first = home.records.active('pa', F.GLOSS).run_id
    run_ = home.records.run(first)
    home.records.promote('pa', F.GLOSS, home.records.add_run(**{k: v for k, v in run_.items() if k != 'id'}))
    (home.path / 'settings.toml').write_text('held_out_share = 0.3\nminimum_documents = 20\nminimum_sentences = 15\n')
    assert ask(host, 'pa', {'action': 'use', 'unit_id': F.GLOSS, 'run_id': first}).errors == []
    status = host.sync_client.projects_by_id['pa']['config']['igt']['trainedModelsStatus']
    assert status['split']['heldOutShare'] == 0.3 and status['split']['minimumDocuments'] == 20
    assert status['units'][F.GLOSS]['minimumSentences'] == 15
    # A file now refused keeps the settings in force.
    (home.path / 'settings.toml').write_text('held_out_share = 7\n')
    logs = []
    host.log = logs.append
    host.reload_settings()
    assert any('held_out_share' in m for m in logs)


def test_lookup_refuses_an_empty_gloss_as_cwomp_does():
    doc = F.document('d', [[('ev', [('ev', '  ')], 'human')]])
    sentences = LookupPlugin().examples(doc, _ctx())
    assert sentences == []


def _ctx():
    from plaid_models.plugins import FieldContext
    from plaid_models.project import igt_shape
    proj = F.project()
    return FieldContext(None, proj, igt_shape(proj), F.GLOSS, 'Gloss', 'Translation', {})
