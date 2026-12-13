"""The records file: runs, the switch to a new model and back, and each field's state."""

from plaid_models.records import Records


def test_a_run_keeps_its_json_columns(tmp_path):
    r = Records(tmp_path / 'r.sqlite')
    rid = r.add_run(project_id='p', field_id='f', plugin='lookup', status='training',
                    split={'unit': 'document', 'held_out_ids': ['d1']}, snapshot={'documents': {'d1': 3}})
    r.update_run(rid, status='trained', scores={'word_accuracy': 0.5, 'words': 4})
    run = r.run(rid)
    assert run['split'] == {'unit': 'document', 'held_out_ids': ['d1']}
    assert run['scores']['words'] == 4 and run['status'] == 'trained'
    assert r.last_run('p', 'f')['id'] == rid
    assert r.last_run('p', 'f', status='failed') is None
    assert [x['id'] for x in r.runs('p')] == [rid]


def _promoted(r, n):
    """n runs of one field, each promoted in turn, oldest first."""
    ids = []
    for _ in range(n):
        rid = r.add_run(project_id='p', field_id='f', field_name='G', plugin='lookup', plugin_version='1',
                        status='trained', decision='promoted', artifact_path='/x')
        r.promote('p', 'f', rid)
        ids.append(rid)
    return ids


def test_the_kept_models_are_the_most_recently_in_use(tmp_path):
    r = Records(tmp_path / 'r.sqlite')
    r1, r2, r3 = _promoted(r, 3)
    assert r.active('p', 'f').run_id == r3
    assert r.kept_models('p', 'f', 1) == [r2]
    assert r.kept_models('p', 'f', 5) == [r2, r1]
    assert r.kept_models('p', 'f', 0) == []
    # Putting r1 in use: r3, the one left, is now the most recently in use.
    assert r.promote('p', 'f', r1) == r3
    assert r.kept_models('p', 'f', 5) == [r3, r2]
    assert r.promote('p', 'f', r3) == r1  # and undone the same way
    assert r.kept_models('p', 'f', 5) == [r1, r2]
    r.update_run(r2, artifact_deleted=1)
    assert r.kept_models('p', 'f', 5) == [r1]
    # A candidate that never went into use is not kept.
    lost = r.add_run(project_id='p', field_id='f', field_name='G', plugin='lookup', plugin_version='1',
                     status='trained', decision='kept-incumbent', artifact_path='/x')
    assert lost not in r.kept_models('p', 'f', 5)
    r.close('p', 'f')
    assert r.kept_models('p', 'f', 5) == []


def test_a_state_says_whether_it_changed(tmp_path):
    r = Records(tmp_path / 'r.sqlite')
    assert r.set_state('p', 'f', 'ready', None, 10)
    assert not r.set_state('p', 'f', 'ready', None, 12)
    assert r.states('p')['f']['eligible'] == 12
    assert r.set_state('p', 'f', 'ready', 'kept-incumbent', 12)
    r.close('p', 'f')
    assert r.states('p') == {}


def test_two_objects_share_one_file(tmp_path):
    a, b = Records(tmp_path / 'r.sqlite'), Records(tmp_path / 'r.sqlite')
    a.promote('p', 'f', 'r1')
    assert b.all_active()[0].run_id == 'r1'


def test_a_records_file_of_an_earlier_layout_is_refused_plainly(tmp_path):
    import sqlite3
    import pytest
    path = tmp_path / 'records.sqlite'
    with sqlite3.connect(path) as c:
        c.execute('CREATE TABLE runs (id TEXT PRIMARY KEY, artifact_sha256 TEXT)')
    with pytest.raises(SystemExit, match='earlier plaid-models'):
        Records(path)
