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


def test_a_training_asked_for_says_who_asked_and_a_passs_own_says_none(tmp_path):
    """REV-FIX-PAGE: "Started by" read "Request" for Train now, and "First
    training" for a field switched on, with no word of who asked."""
    from test_trainer import status_of
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    home.records.ask(F.PID, F.GLOSS, 'Gloss', asked_by='keeper@x.com', asked_by_name='Keeper')
    trainer(client, home).run()
    units = status_of(client)['units']
    [gloss], [trans] = units[F.GLOSS]['history'], units[F.TRANS]['history']
    assert (gloss['asked'], gloss['askedByName'], gloss['trigger']) == (True, 'Keeper', 'no-model')
    assert trans['asked'] is False and 'askedByName' not in trans
    assert home.records.runs(F.PID, F.GLOSS)[0]['snapshot']['asked_by'] == 'keeper@x.com'
    # One asked for with no name known says only that it was asked for.
    home.records.ask(F.PID, F.GLOSS, 'Gloss')
    trainer(client, home).run()
    latest = status_of(client)['units'][F.GLOSS]['history'][0]
    assert (latest['asked'], latest['trigger']) == (True, 'asked') and 'askedByName' not in latest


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


def test_an_ask_a_pass_answered_since_is_not_trained_again(tmp_path):
    # An old-code pass, which knows nothing of asks, reached the unit after
    # the ask: the next pass decides it as any pass does, so an unchanged
    # unit is not trained a second time, and the ask is used up.
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    asked = home.records.ask(F.PID, F.GLOSS, 'Gloss')
    home.records.add_run(project_id=F.PID, field_id=F.GLOSS, plugin='lookup', status='not-enough-data',
                         started_at='2999-01-01T00:00:00Z')
    trainer(client, home).run()
    assert home.records.run(asked) is None
    assert [r['status'] for r in home.records.runs(F.PID, F.GLOSS)] == ['trained', 'not-enough-data']


def test_a_killed_passs_own_waiting_runs_are_dropped_and_an_ask_kept(tmp_path):
    client = F.FakeClient(F.project({'igt': {'trainedModels': {'fields': {}}}}, language='en'), tdocs(2))
    home = Home(tmp_path)
    own = home.records.add_run(project_id='gone', field_id='f', plugin='lookup', status='waiting',
                               snapshot={'trigger': 'grew', 'asked_at': '2026-12-14T07:00:00Z', 'asked': False})
    asked = home.records.ask('elsewhere', 'f', 'Gloss')
    trainer(client, home).run([F.PID])
    assert home.records.run(own) is None and home.records.run(asked)['status'] == 'waiting'


def test_the_pass_serve_starts_trains_only_the_fields_asked_for(tmp_path):
    # Both fields are due (neither has a model): the pass for a Train now on
    # the translation field trains it alone, and the nightly the other.
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    asked = home.records.ask(F.PID, F.TRANS, 'Translation')
    trainer(client, home, asked_only=True).run([F.PID])
    assert home.records.run(asked)['status'] == 'trained'
    assert home.records.runs(F.PID, F.GLOSS) == [] and home.records.waiting_runs() == []
    trainer(client, home).run()
    assert [r['status'] for r in home.records.runs(F.PID, F.GLOSS)] == ['trained']


class StopsGloss(LookupPlugin):
    name = 'stops-gloss'

    def train(self, examples, workdir, ctx, log):
        raise KeyboardInterrupt


def test_a_field_a_stopped_pass_decided_and_never_began_shows_its_count(tmp_path):
    """REV-FIX-SERVE R2-L1, live: the pass decided two fields and was
    stopped while the first trained. The second, with enough sentences and
    never trained, read ``not-enough-data`` with no reason."""
    from plaid_models.status import project_status
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    with pytest.raises(KeyboardInterrupt):
        trainer(client, home, gloss='stops-gloss', made={'stops-gloss': StopsGloss()}).run()
    assert F.TRANS not in home.records.states(F.PID)
    unit = project_status(home, F.PID, [F.TRANS], tasks={F.TRANS: 'translation'},
                          on={F.GLOSS, F.TRANS})['units'][F.TRANS]
    assert 'state' not in unit and unit['eligibleSentences'] >= unit['minimumSentences']
