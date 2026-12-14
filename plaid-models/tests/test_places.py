"""How many trainings are ahead of a waiting one, as the trainings action
gives it: the training under way, the rest of its pass, then one pass per
project in the order of each project's oldest ask, a project's units in the
order a pass trains them. Nothing of another project but the count."""

import fcntl
from contextlib import contextmanager

import igt_fake as F
from plaid_models.serve import places_ahead
from test_control import Proc, ask, setup


@contextmanager
def lock(home):
    with open(home.path / 'train.lock', 'w') as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


def places(host, pid):
    [out] = ask(host, pid, {'action': 'trainings'}).results
    return {t['unitId']: t.get('ahead') for t in out['trainings'] if t['state'] == 'waiting'}


def covering(host, *pids):
    host.controls = {pid: None for pid in pids}
    return host


def taken(home, run_id):
    """As a pass's ``_wait`` leaves an ask it took up."""
    snapshot = home.records.run(run_id)['snapshot']
    home.records.update_run(run_id, plugin='lookup', snapshot={**snapshot, 'asked_at': '2026-12-14T07:00:00Z'})


def test_one_project_two_fields_train_in_the_passs_order_not_the_asks(tmp_path):
    home, host, _ = setup(tmp_path)
    covering(host, 'pa', 'pb')
    home.records.ask('pa', F.TRANS, 'Translation')
    home.records.ask('pa', F.GLOSS, 'Gloss')
    assert places(host, 'pa') == {F.GLOSS: 0, F.TRANS: 1}


def test_two_projects_the_oldest_asks_project_goes_first_with_all_its_fields(tmp_path):
    home, host, _ = setup(tmp_path)
    covering(host, 'pa', 'pb')
    home.records.ask('pb', F.GLOSS, 'Gloss')
    home.records.ask('pa', F.GLOSS, 'Gloss')
    # Asked after A's, and still trained in B's one pass, before A's.
    home.records.ask('pb', F.TRANS, 'Translation')
    assert places(host, 'pb') == {F.GLOSS: 0, F.TRANS: 1}
    assert places(host, 'pa') == {F.GLOSS: 2}


def test_a_running_pass_and_the_ones_waiting_behind_it(tmp_path):
    home, host, _ = setup(tmp_path)
    covering(host, 'pa', 'pb')
    # A's pass trains its gloss field, its translation field next.
    gloss = home.records.ask('pa', F.GLOSS, 'Gloss')
    trans = home.records.ask('pa', F.TRANS, 'Translation')
    taken(home, trans)
    home.records.update_run(gloss, status='training', started_at='2026-12-14T07:00:00Z')
    home.records.ask('pb', F.GLOSS, 'Gloss')
    # Asked on A after its pass decided: the pass does not take it up, and
    # it trains after B's, whose ask is older.
    home.records.ask('pa', F.GLOSS2, 'Gloss 2')
    with lock(home):
        assert places(host, 'pa') == {F.TRANS: 1, F.GLOSS2: 3}
        assert places(host, 'pb') == {F.GLOSS: 2}
        [out] = ask(host, 'pb', {'action': 'trainings'}).results
        assert 'pa' not in str(out) and gloss not in str(out) and trans not in str(out)
    # The lock let go: nothing trains, A's translation next.
    assert places(host, 'pa')[F.TRANS] == 0


def test_a_pass_serve_started_that_has_decided_nothing_yet_takes_every_ask_of_its_project(tmp_path):
    home, host, _ = setup(tmp_path)
    covering(host, 'pa', 'pb')
    home.records.ask('pb', F.GLOSS, 'Gloss')
    home.records.ask('pa', F.GLOSS, 'Gloss')
    home.records.ask('pa', F.TRANS, 'Translation')
    host._trainings['pa'] = (Proc(), set())
    assert places(host, 'pa') == {F.GLOSS: 0, F.TRANS: 1}
    assert places(host, 'pb') == {F.GLOSS: 2}


def test_old_pass_leftovers_have_no_place_and_count_for_no_one(tmp_path):
    home, host, _ = setup(tmp_path)
    covering(host, 'pa', 'pb')
    # A killed pass's own run, the next pass's to drop: no place.
    home.records.add_run(project_id='pa', field_id=F.TRANS, plugin='lookup', status='waiting',
                         snapshot={'trigger': 'grew', 'asked_at': '2026-12-14T06:00:00Z', 'asked': False})
    # An ask a killed pass had taken up: the next pass over its project trains it.
    taken(home, home.records.ask('pa', F.GLOSS, 'Gloss'))
    home.records.ask('pb', F.GLOSS, 'Gloss')
    # An ask on a project this server starts no pass for.
    home.records.ask('pz', F.GLOSS, 'Gloss')
    assert places(host, 'pa') == {F.GLOSS: 0, F.TRANS: None}
    assert places(host, 'pb') == {F.GLOSS: 1}


def test_places_ahead_alone():
    def run(rid, pid, field, asked=True, taken_up=False, status='waiting'):
        snapshot = {'asked': asked, **({'asked_at': 'x'} if taken_up or not asked else {})}
        return {'id': rid, 'project_id': pid, 'field_id': field, 'status': status, 'snapshot': snapshot}

    waiting = [run('a2', 'a', 'g2', taken_up=True), run('b1', 'b', 'g'), run('a3', 'a', 't', asked=False),
               run('c1', 'c', 'g'), run('b2', 'b', 't')]
    # A's pass trains g2, then its own t: B's pass, then C's.
    assert places_ahead('a', waiting, 1, 'a', {'a', 'b', 'c'}, ['g', 'g2', 't']) == {'a2': 1, 'a3': 2}
    assert places_ahead('b', waiting, 1, 'a', {'a', 'b', 'c'}, ['g', 't']) == {'b1': 3, 'b2': 4}
    assert places_ahead('c', waiting, 1, 'a', {'a', 'b', 'c'}, ['g']) == {'c1': 5}
    # No pass: A's own run is a leftover, and A's taken ask, the oldest, goes first.
    assert places_ahead('b', waiting, 0, None, {'a', 'b', 'c'}, ['g', 't']) == {'b1': 1, 'b2': 2}
    assert places_ahead('c', waiting, 0, None, {'a', 'c'}, ['g']) == {'c1': 1}


def test_an_ask_on_the_running_passs_project_after_it_decided_waits_for_a_pass_of_its_own(tmp_path):
    # A's pass trains Gloss, its only field asked for. B asks for Gloss, then
    # A for Translation: serve trains B's next, the oldest ask, then A's.
    home, host, _ = setup(tmp_path)
    covering(host, 'pa', 'pb')
    gloss = home.records.ask('pa', F.GLOSS, 'Gloss')
    taken(home, gloss)
    home.records.update_run(gloss, status='training', started_at='2026-12-14T07:00:00Z')
    home.records.ask('pb', F.GLOSS, 'Gloss')
    home.records.ask('pa', F.TRANS, 'Translation')
    with lock(home):
        assert places(host, 'pb') == {F.GLOSS: 1}
        assert places(host, 'pa') == {F.TRANS: 2}
        # Two ahead: no field of A is named.
        [out] = ask(host, 'pa', {'action': 'trainings'}).results
        assert [t['ahead'] for t in out['trainings'] if t['state'] == 'waiting'] == [2]
