"""The operator's settings file: defaults, overrides, refusals, and what
each setting changes."""

from dataclasses import replace
from pathlib import Path

import pytest

import igt_fake as F
from plaid_models import planner, settings
from plaid_models.home import Home
from plaid_models.plugins import Plugins
from plaid_models.plugins import cwomp_model as cwomp
from plaid_models.reports import build_report
from plaid_models.settings import DEFAULTS, CwompSettings, Settings, load
from plaid_models.split import hash_fraction, project_split
from plaid_models.trainer import Trainer

#: The manual's example, every key set to something other than its default.
FULL = '''
other_models_kept = 3
history_length = 20
growth_share = 0.5
growth_sentences = 100
minimum_sentences = 30
held_out_share = 0.2
minimum_documents = 15
minimum_held_out_sentences = 30
report_mix_ups = 40
lock_wait_hours = 6

[cwomp]
calibration_share = 0.15
minimum_calibration_steps = 100
epochs = 50
small_corpus_epochs = 500
small_corpus_sentences = 200
'''


def write(tmp_path, text):
    path = tmp_path / 'settings.toml'
    path.write_text(text, encoding='utf-8')
    return path


def test_no_file_and_an_empty_file_are_the_defaults(tmp_path):
    assert load(tmp_path / 'settings.toml') == DEFAULTS
    assert load(write(tmp_path, '')) == DEFAULTS
    assert DEFAULTS == Settings(other_models_kept=1, history_length=10, growth_share=0.2, minimum_sentences=10,
                                held_out_share=0.1, minimum_documents=10, minimum_held_out_sentences=20,
                                report_mix_ups=20, lock_wait_hours=12.0,
                                cwomp=CwompSettings(calibration_share=0.1, minimum_calibration_steps=50,
                                                    epochs=100, small_corpus_epochs=1000,
                                                    small_corpus_sentences=100))


def test_the_full_example_sets_every_key(tmp_path):
    s = load(write(tmp_path, FULL))
    assert s == Settings(other_models_kept=3, history_length=20, growth_share=0.5, growth_sentences=100,
                         minimum_sentences=30,
                         held_out_share=0.2, minimum_documents=15, minimum_held_out_sentences=30,
                         report_mix_ups=40, lock_wait_hours=6,
                         cwomp=CwompSettings(calibration_share=0.15, minimum_calibration_steps=100, epochs=50,
                                             small_corpus_epochs=500, small_corpus_sentences=200))


def test_a_key_left_out_keeps_its_default(tmp_path):
    s = load(write(tmp_path, 'history_length = 4\n[cwomp]\nepochs = 7\n'))
    assert s == replace(DEFAULTS, history_length=4, cwomp=replace(DEFAULTS.cwomp, epochs=7))


@pytest.mark.parametrize('text, message', [
    ('histroy_length = 4', 'unknown setting histroy_length'),
    ('[lookup]\nx = 1', 'unknown setting lookup'),
    ('[cwomp]\nepoch = 1', 'unknown setting cwomp.epoch'),
    ('cwomp = 3', 'cwomp must be a table'),
    ('history_length = "10"', "history_length must be a whole number, not '10'"),
    ('history_length = 10.0', 'history_length must be a whole number, not 10.0'),
    ('history_length = true', 'history_length must be a whole number, not True'),
    ('growth_share = "0.2"', "growth_share must be a number, not '0.2'"),
    ('history_length = 0', 'history_length must be at least 1, not 0'),
    ('other_models_kept = -1', 'other_models_kept must be at least 0, not -1'),
    ('minimum_sentences = 1', 'minimum_sentences must be at least 2, not 1'),
    ('growth_share = 0', 'growth_share must be above 0, not 0'),
    ('held_out_share = 1', 'held_out_share must be above 0 and below 1, not 1'),
    ('report_mix_ups = -1', 'report_mix_ups must be at least 0, not -1'),
    ('minimum_held_out_sentences = -1', 'minimum_held_out_sentences must be at least 0, not -1'),
    ('minimum_held_out_sentences = 2.5', 'minimum_held_out_sentences must be a whole number, not 2.5'),
    ('[cwomp]\ncalibration_share = 1.5', 'cwomp.calibration_share must be above 0 and below 1, not 1.5'),
    ('history_length = ', 'is not valid TOML'),
])
def test_a_bad_file_stops_with_the_key_named(tmp_path, text, message):
    with pytest.raises(SystemExit, match=message.replace('(', r'\(').replace('.', r'\.')):
        load(write(tmp_path, text))


def test_every_command_reads_the_file_and_a_bad_one_stops_it(tmp_path, capsys):
    from plaid_models.cli import main
    write(tmp_path, 'minimum_sentences = 1\n')
    with pytest.raises(SystemExit, match='minimum_sentences must be at least 2'):
        main(['status', '--home', str(tmp_path)])
    write(tmp_path, 'minimum_sentences = 12\n')
    main(['status', '--home', str(tmp_path)])
    assert settings.current().minimum_sentences == 12


# --- what each setting changes ----------------------------------------------------

def use(**kw):
    cw = kw.pop('cwomp', None)
    settings.use(replace(DEFAULTS, **kw, **({'cwomp': replace(DEFAULTS.cwomp, **cw)} if cw else {})))


def test_growth_and_the_minimum_set_the_next_training_exactly():
    assert planner.next_training_at(20) == 24
    use(growth_share=0.1, minimum_sentences=30)
    assert planner.next_training_at(10) == 30 and planner.next_training_at(100) == 110
    assert planner.next_training_at(101) == 112


def test_growth_by_share_or_by_count_whichever_comes_first():
    # The share wins on a small field, the fixed count on a large one.
    assert DEFAULTS.growth_sentences == 200
    assert planner.next_training_at(500) == 600 and planner.next_training_at(999) == 1199
    assert planner.next_training_at(1000) == 1200
    assert planner.next_training_at(2000) == 2200 and planner.next_training_at(5000) == 5200
    use(growth_sentences=5)
    assert planner.next_training_at(20) == 24 and planner.next_training_at(100) == 105
    assert planner.next_training_at(2) == DEFAULTS.minimum_sentences


def test_growth_sentences_must_be_at_least_one(tmp_path):
    with pytest.raises(SystemExit, match='growth_sentences must be at least 1, not 0'):
        load(write(tmp_path, 'growth_sentences = 0\n'))
    with pytest.raises(SystemExit, match='growth_sentences must be a whole number'):
        load(write(tmp_path, 'growth_sentences = 2.5\n'))


def test_the_held_out_share_and_the_minimum_documents_change_the_split():
    docs = [f'doc{i}' for i in range(40)]
    unit, held = project_split(docs)
    assert unit == 'document' and held == sorted(d for d in docs if hash_fraction(d) < 0.1)
    use(held_out_share=0.5)
    assert project_split(docs)[1] == sorted(d for d in docs if hash_fraction(d) < 0.5)
    use(minimum_documents=41)
    assert project_split(docs)[0] == 'sentence'


def test_the_minimum_of_held_out_sentences_changes_a_fields_unit():
    from plaid_models.split import split
    data = {f'doc{i}': [{'id': f'doc{i}-s{k}'} for k in range(5)] for i in range(40)}  # 20 held out
    assert split(data).unit == 'document'
    use(minimum_held_out_sentences=21)
    assert split(data).unit == 'sentence'
    use(minimum_held_out_sentences=0)
    assert split({d: exs[:1] for d, exs in data.items()}).unit == 'document'


def test_the_report_lists_the_set_number_of_mix_ups():
    rows = [{'id': f's{i}', 'words': [{'form': 'w', 'expected': {'morphemes': f'a{i}', 'glosses': 'A'},
                                       'predicted': None, 'correct': False}]} for i in range(30)]
    assert len(build_report('r', rows, {})['mixUps']) == 20
    use(report_mix_ups=3)
    assert len(build_report('r', rows, {})['mixUps']) == 3


def test_cwomps_calibration_share_and_epochs():
    recs = [{'id': f's{i}', 't': 'a', 'm': 'a', 'g': 'A', 'l': ''} for i in range(40)]
    assert len(cwomp.split_records(recs)[1]) == 4
    use(cwomp={'calibration_share': 0.25})
    assert len(cwomp.split_records(recs)[1]) == 10
    use(cwomp={'calibration_share': 0.9})
    assert len(cwomp.split_records(recs[:2])[1]) == 1  # never the whole train side


def _docs(n):
    from test_trainer import docs
    return docs(n)


def test_the_minimum_reaches_the_status_and_the_planner(tmp_path):
    use(minimum_sentences=30)
    client = F.FakeClient(F.project(), _docs(12))
    t = Trainer(client, Home(tmp_path), Plugins(), 'lookup', log=lambda m: None)
    t.run()
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.NOT_ENOUGH_DATA, planner.TOO_FEW_SENTENCES)
    unit = client.project['config']['igt']['trainedModelsStatus']['units'][F.GLOSS]
    assert unit['minimumSentences'] == 30 and unit['nextTrainingSentences'] == 30


def test_more_models_are_kept_the_most_recently_in_use(tmp_path):
    import shutil
    client = F.FakeClient(F.project(), _docs(12))
    home = Home(tmp_path)
    t = Trainer(client, home, Plugins(), 'lookup', log=lambda m: None)
    t.run()
    first = home.records.run(home.records.active(F.PID, F.GLOSS).run_id)
    promoted = [first['id']]
    for i in range(3):  # three later models, each promoted in turn
        folder = Path(first['artifact_path']).with_name(f'copy{i}')
        shutil.copytree(first['artifact_path'], folder)
        run = {k: v for k, v in first.items() if k != 'id'} | {'artifact_path': str(folder)}
        promoted.append(home.records.add_run(**run))
        home.records.promote(F.PID, F.GLOSS, promoted[-1])
    use(other_models_kept=2)
    t._retain(F.PID, F.GLOSS)
    kept = [r['id'] for r in home.records.runs() if not r.get('artifact_deleted')]
    assert kept == promoted[1:]
    assert not Path(first['artifact_path']).exists()
    assert home.records.kept_models(F.PID, F.GLOSS, 2) == [promoted[2], promoted[1]]
    use(other_models_kept=0)
    t._retain(F.PID, F.GLOSS)
    assert [r['id'] for r in home.records.runs() if not r.get('artifact_deleted')] == [promoted[3]]


def test_a_lock_wait_of_zero_hours_gives_up_at_once(tmp_path, monkeypatch):
    import fcntl
    from plaid_models import trainer as trainer_module
    use(lock_wait_hours=0)
    monkeypatch.setattr(trainer_module.time, 'sleep', lambda s: pytest.fail('waited'))
    home = Home(tmp_path)
    with open(home.path / 'train.lock', 'w') as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        with pytest.raises(SystemExit, match='still was after 0 hours'):
            Trainer(F.FakeClient(F.project(), _docs(12)), home, Plugins(), 'lookup', log=lambda m: None).run()


def test_the_manuals_example_is_the_defaults(tmp_path):
    import re
    manual = (Path(__file__).resolve().parents[2] / 'plaid-core' / 'docs' / 'manual.adoc').read_text()
    section = manual[manual.index('=== Trained model settings'):]
    [example] = re.findall(r'\[source,toml\]\n----\n(.*?)----', section, re.S)[:1]
    assert load(write(tmp_path, example)) == DEFAULTS
