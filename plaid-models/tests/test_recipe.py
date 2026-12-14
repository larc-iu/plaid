"""Each training's recipe: what it records, that nothing secret goes in, how
the channel and the CLI show it, and how long it is kept."""

import json
from dataclasses import replace

import igt_fake as F
from plaid_models import settings
from plaid_models.home import Home
from plaid_models.plugins import Plugins
from plaid_models.settings import DEFAULTS
from plaid_models.trainer import Trainer
from test_control import MAINTAINER, WRITER, ask, setup
from test_trainer import docs

SECRET_TOKEN = 'tok-0123456789abcdef'


def train(tmp_path, client=None, **kw):
    client = client or F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    Trainer(client, home, Plugins(), 'lookup', log=lambda m: None, **kw).run()
    return client, home


def table(recipe):
    return {(g, k): v for g, k, v in recipe}


def test_a_training_records_its_recipe(tmp_path):
    project = F.project({'igt': {'trainedModelsSplit': {'d3': 'held-out'}}})
    client, home = train(tmp_path, F.FakeClient(project, docs(12, sentences_each=10)))
    run = home.records.last_run(F.PID, F.GLOSS)
    recipe = home.records.recipe(run['id'])
    t = table(recipe)
    assert t[('plugin', 'id')] == 'lookup' and t[('plugin', 'trainingVersion')] == '1'
    assert t[('run', 'trigger')] == 'no-model' and t[('run', 'dataDigest')] == run['digest']
    assert t[('split', 'unit')] == 'document' and t[('split', 'heldOutShare')] == 0.1
    assert t[('split', 'minimumHeldOutSentences')] == 20 and t[('split', 'tooFewHeldOut')] is False
    assert t[('split.overrides', 'd3')] == 'held-out'
    assert t[('split', 'heldOutIds')] == len(run['split']['held_out_ids'])
    assert t[('environment', 'device')] == 'cpu'
    assert t[('code', 'python')].count('.') == 2
    # Every setting as used, defaults included, named as in settings.toml.
    names = {k for g, k in t if g == 'settings'}
    assert {'other_models_kept', 'history_length', 'held_out_share', 'cwomp.calibration_share',
            'cwomp.epochs', 'lock_wait_hours'} <= names
    assert all(isinstance(v, (str, int, float, bool)) or v is None for _, _, v in recipe)
    entry = client.project['config']['igt']['trainedModelsStatus']['units'][F.GLOSS]['history'][0]
    assert entry['recipe'] is True
    # Not in the status in config.
    assert 'dataDigest' not in json.dumps(client.project['config'])


def test_the_settings_in_force_are_recorded(tmp_path):
    settings.use(replace(DEFAULTS, minimum_sentences=12, cwomp=replace(DEFAULTS.cwomp, epochs=7)))
    _, home = train(tmp_path)
    t = table(home.records.recipe(home.records.last_run(F.PID, F.GLOSS)['id']))
    assert t[('settings', 'minimum_sentences')] == 12 and t[('settings', 'cwomp.epochs')] == 7


def test_nothing_secret_goes_in(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    client.base_url = 'https://agent:hunter2@plaid.example.org'
    client.token = SECRET_TOKEN
    _, home = train(tmp_path, client)
    text = json.dumps(home.records.recipe(home.records.last_run(F.PID, F.GLOSS)['id']))
    for secret in (SECRET_TOKEN, 'hunter2', 'agent:', 'plaid.example.org', str(tmp_path)):
        assert secret not in text


def test_the_channel_gives_the_recipe_to_every_member(tmp_path):
    home, host, _ = setup(tmp_path)
    run_id = home.records.active('pa', F.GLOSS).run_id
    h = ask(host, 'pa', {'action': 'recipe', 'run_id': run_id}, requester=WRITER)
    assert h.errors == []
    [out] = h.results
    assert out['runId'] == run_id and out['unitId'] == F.GLOSS
    rows = out['rows']
    assert rows[0] == {'group': 'run', 'key': 'status', 'value': 'trained'}
    assert {(r['group'], r['key']) for r in rows} >= {('run', 'startedAt'), ('run', 'finishedAt'),
                                                       ('plugin', 'id'), ('settings', 'history_length')}
    assert all(set(r) == {'group', 'key', 'value'} for r in rows)
    # Another project's run, an unknown one and a run without a recipe are refused alike.
    other = home.records.active('pb', F.GLOSS).run_id
    for rid in (other, 'nope', None):
        assert ask(host, 'pa', {'action': 'recipe', 'run_id': rid}).errors == ['This training has no recipe.']
    home.records.delete_recipes([run_id])
    assert ask(host, 'pa', {'action': 'recipe', 'run_id': run_id}, MAINTAINER).errors == [
        'This training has no recipe.']


def test_a_recipe_goes_when_its_run_leaves_the_history(tmp_path):
    settings.use(replace(DEFAULTS, history_length=1))
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    for _ in range(3):
        Trainer(client, home, Plugins(), 'lookup', log=lambda m: None, force=True).run()
    runs = home.records.runs(F.PID, F.GLOSS)
    # The first is in use (the others tie and lose), the last is the one shown.
    assert home.records.recipe_ids(F.PID, F.GLOSS) == {runs[0]['id'], runs[2]['id']}


def test_the_cli_prints_a_runs_recipe(tmp_path, capsys):
    from plaid_models.cli import main
    _, home = train(tmp_path)
    run_id = home.records.last_run(F.PID, F.GLOSS)['id']
    main(['status', '--home', str(tmp_path), '--run', run_id])
    rows = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert {'group': 'plugin', 'key': 'id', 'value': 'lookup'} in rows


def test_cwomps_recipe_is_what_train_passes():
    from plaid_models.plugins import cwomp_model as cw
    p = Plugins().get('cwomp')
    examples = [{'id': f's{i}', 't': 'a', 'm': 'a', 'g': 'A', 'l': ''} for i in range(40)]
    t = table(p.recipe(examples))
    assert t[('model', 'cwompCommit')] == cw.CWOMP_COMMIT
    assert (t[('model', 'trainSentences')], t[('model', 'calibrationSentences')]) == (36, 4)
    assert t[('model', 'calibrationSalt')] == cw.CALIBRATION_SALT
    assert t[('stage.train_retrieval', 'base_model')] == 'sentence-transformers/LaBSE'
    assert t[('stage.train_retrieval', 'batch_size')] == 128 and t[('stage.train_pointer', 'batch_size')] == 32
    assert t[('stage.train_retrieval', 'learning_rate')] == 2e-4 and t[('stage.train_pointer', 'learning_rate')] == 1e-4
    assert t[('stage.train_retrieval', 'num_epochs')] == 1000  # under small_corpus_sentences
    assert t[('stage.train_retrieval', 'seed')] == 42 and t[('stage.train_pointer', 'seed')] == 42
    assert t[('stage.train_pointer', 'num_heads')] == 4 and t[('stage.make_lexicons', 'language')] == cw.LANGUAGE
    assert t[('environment', 'device')] == 'cpu'
    assert ('libraries', 'torch') in t
    assert not any(k in cw.PATH_KEYS for _, k in t)
    # The overrides are the ones train_model runs the stages with.
    assert cw.stage_overrides(1000)['train_retrieval'] == [
        'language=Project', 'batch_size=128', 'num_epochs=1000', 'learning_rate=2e-4', 'warmup_steps=100',
        'lora_rank=16', 'lora_alpha=32', 'lora_dropout=0.05']
    # The adapter's settings are rows of the encoder's stage, and peft's version is recorded.
    assert (t[('stage.train_retrieval', 'lora_rank')], t[('stage.train_retrieval', 'lora_alpha')],
            t[('stage.train_retrieval', 'lora_dropout')]) == (16, 32, 0.05)
    assert ('libraries', 'peft') in t


def test_the_stage_batch_sizes_come_from_the_settings():
    from dataclasses import replace
    from plaid_models import settings
    from plaid_models.plugins import cwomp_model as cw
    before = settings.current()
    try:
        settings.use(replace(before, cwomp=replace(before.cwomp, retrieval_batch_size=48, pointer_batch_size=16)))
        steps = cw.stage_overrides(100, 30)
        assert 'batch_size=48' in steps['train_retrieval'] and 'batch_size=16' in steps['train_pointer']
    finally:
        settings.use(before)
    assert 'batch_size=128' in cw.stage_overrides(100, 30)['train_retrieval']


def test_a_report_joins_morphemes_without_doubling_their_own_boundary_marks():
    from plaid_models.reports import join_morphemes
    assert join_morphemes(['gel', 'iyor'], ['-']) == 'gel-iyor'
    assert join_morphemes(['ev', 'de'], ['=']) == 'ev=de'
    # Data that marks its own boundaries (DoReCo writes i= and -preg) is not marked twice.
    assert join_morphemes(['i=', 'preg'], ['-']) == 'i=preg'
    assert join_morphemes(['te', '-nmatun'], ['-']) == 'te-nmatun'
    assert join_morphemes(['3SG.RS=', 'make'], ['-']) == '3SG.RS=make'
    assert join_morphemes([], []) == '' and join_morphemes(['kedi'], []) == 'kedi'
