"""Trainings asked for and waiting: a pass decides every unit of a project
first, so a unit after the one training shows waiting, takes up what a
person asked for (Train now, recorded by serve) whatever the growth rule
says, drops an ask on a unit that is off, and keeps an ask through a pass
that stops."""

import pytest

import igt_fake as F
from plaid_models.home import Home
from plaid_models.plugins import Plugins
from plaid_models.plugins.lookup import LookupPlugin
from plaid_models.plugins.memory import MemoryPlugin
from plaid_models.trainer import Trainer
from test_translation import BOTH_ON, small_translation_minimum, tdocs


@pytest.fixture(autouse=True)
def translation_minimum():
    small_translation_minimum()


class Watch(LookupPlugin):
    """The lookup plug-in, noting the project's runs as each training starts."""
    name = 'watch'

    def __init__(self, records):
        self.records, self.seen = records, []

    def train(self, examples, workdir, ctx, log):
        self.seen.append({r['field_id']: r['status'] for r in self.records.runs(F.PID)
                          if r['status'] in ('waiting', 'training')})
        return super().train(examples, workdir, ctx, log)


class Stops(MemoryPlugin):
    name = 'stops'

    def train(self, examples, workdir, ctx, log):
        raise KeyboardInterrupt


def trainer(client, home, gloss='lookup', translation='memory', made=None, **kw):
    return Trainer(client, home, Plugins(made=made or {}), gloss, translation_plugin=translation,
                   log=lambda m: None, **kw)


def test_the_second_unit_waits_while_the_first_trains(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    watch = Watch(home.records)
    trainer(client, home, gloss='watch', made={'watch': watch}).run()
    # The gloss unit trains first, the translation unit waiting behind it.
    assert watch.seen == [{F.GLOSS: 'training', F.TRANS: 'waiting'}]
    runs = {r['field_id']: r for r in home.records.runs(F.PID)}
    assert {r['status'] for r in runs.values()} == {'trained'}
    t = runs[F.TRANS]
    assert t['snapshot']['asked_at'] <= t['started_at'] and t['snapshot']['trigger'] == 'no-model'
    assert home.records.waiting_runs() == []


def test_an_ask_trains_without_growth_and_keeps_when_it_was_asked(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    # Nothing grew: a pass trains nothing.
    trainer(client, home).run()
    assert len(home.records.runs(F.PID, F.GLOSS)) == 1
    asked = home.records.ask(F.PID, F.GLOSS, 'Gloss')
    when = home.records.run(asked)['started_at']
    # A nightly pass takes it up, the translation unit staying as it was.
    trainer(client, home).run()
    run = home.records.run(asked)
    assert run['status'] == 'trained' and run['snapshot']['trigger'] == 'asked'
    assert run['snapshot']['asked_at'] == when
    assert len(home.records.runs(F.PID, F.TRANS)) == 1 and home.records.waiting_runs() == []


def test_an_ask_on_a_unit_that_is_off_or_too_small_is_dropped(tmp_path):
    client = F.FakeClient(F.project({'igt': {'trainedModels': {'fields': {F.GLOSS: True}}}}, language='en'),
                          tdocs(2))
    home = Home(tmp_path)
    off = home.records.ask(F.PID, F.TRANS, 'Translation')
    small = home.records.ask(F.PID, F.GLOSS, 'Gloss')
    trainer(client, home).run()
    assert home.records.run(off) is None and home.records.run(small) is None
    assert home.records.waiting_runs() == []


def test_a_pass_that_stops_keeps_an_ask_and_drops_its_own_waiting_runs(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    asked = home.records.ask(F.PID, F.TRANS, 'Translation')
    with pytest.raises(KeyboardInterrupt):
        trainer(client, home, translation='stops', made={'stops': Stops()}).run()
    # The gloss unit trained first. The translation ask stays for the next
    # pass, and its training is the next pass's to close as interrupted.
    assert home.records.run(asked)['status'] == 'training'
    trainer(client, home).run()
    assert home.records.run(asked)['status'] == 'failed'


def test_only_one_ask_per_unit(tmp_path):
    home = Home(tmp_path)
    assert home.records.ask('p', 'f', 'Gloss')
    assert home.records.ask('p', 'f', 'Gloss') is None
    assert len(home.records.waiting_runs('p')) == 1
    # A waiting run is not a field's last run.
    assert home.records.last_run('p', 'f') is None
