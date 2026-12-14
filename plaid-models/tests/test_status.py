"""The status object published into a project's config, in the exact shape
the app will read."""

from plaid_models.status import build_status, history_entry, publish, service_id_for


def test_the_status_of_a_ready_field_and_one_without_data():
    run = {'id': 'r1', 'field_id': 'f1', 'plugin': 'cwomp', 'finished_at': '2026-12-12T03:12:09Z',
           'split': {'unit': 'document', 'held_out_ids': ['d3'], 'train': 118, 'held_out': 14},
           'scores': {'word_accuracy': 0.8125, 'words': 96, 'correct': 78, 'mer': 0.2}}
    states = {'f1': {'state': 'ready', 'reason': None, 'eligible': 132},
              'f2': {'state': 'not-enough-data', 'reason': 'too-few-sentences', 'eligible': 4}}
    assert build_status(['f1', 'f2'], states, {'f1': run, 'f2': None}, next_at={'f1': 159},
                        split={'unit': 'document', 'held_out_documents': ['d3']}) == {
        'version': 2,
        'serviceId': 'trained-models',
        'split': {'unit': 'document', 'heldOutDocuments': ['d3'], 'heldOutShare': 0.1, 'minimumDocuments': 10,
                  'minimumHeldOutSentences': 20},
        'units': {
            'f1': {'task': 'gloss', 'layerId': 'f1', 'state': 'ready', 'eligibleSentences': 132,
                   'minimumSentences': 10, 'nextTrainingSentences': 159, 'model': {
                       'runId': 'r1', 'serviceId': 'trained-f1', 'plugin': 'cwomp',
                       'trainedAt': '2026-12-12T03:12:09Z', 'trainSentences': 118, 'heldOutSentences': 14,
                       'wordAccuracy': 0.8125, 'heldOutWords': 96, 'heldOutCorrectWords': 78,
                       'split': 'document'},
                   'history': []},
            'f2': {'task': 'gloss', 'layerId': 'f2', 'state': 'not-enough-data', 'reason': 'too-few-sentences',
                   'eligibleSentences': 4, 'minimumSentences': 10, 'nextTrainingSentences': 10, 'history': []},
        }}


def test_a_status_before_any_pass_has_no_split():
    assert 'split' not in build_status(['f1'], {'f1': {'state': 'off'}}, {})


def test_a_field_no_pass_decided_reads_its_state_from_its_switch_and_the_last_count():
    """REV-FIX-SERVE R2-L1: a field with no recorded state read
    ``not-enough-data`` with no reason, though it had 24 eligible sentences."""
    def unit(**kw):
        return build_status(['f9'], {}, {}, **kw)['units']['f9']
    # Nothing known: no state, nothing claimed.
    assert unit() == {'task': 'gloss', 'layerId': 'f9', 'minimumSentences': 10, 'nextTrainingSentences': 10,
                      'history': []}
    assert unit(on=set())['state'] == 'off'
    assert (unit(on={'f9'}, counts={'f9': 4})['state'], unit(counts={'f9': 4})['reason']) == \
        ('not-enough-data', 'too-few-sentences')
    enough = unit(on={'f9'}, counts={'f9': 24})
    assert 'state' not in enough and 'reason' not in enough and enough['eligibleSentences'] == 24
    # A recorded state stands.
    assert build_status(['f9'], {'f9': {'state': 'ready'}}, {}, on=set())['units']['f9']['state'] == 'ready'


def test_a_history_entry_of_a_kept_run_a_failed_one_and_the_one_in_use():
    kept = {'id': 'r2', 'plugin': 'lookup', 'status': 'trained', 'started_at': 'a', 'finished_at': 'b',
            'eligible': 30, 'decision': 'kept-incumbent', 'incumbent_run_id': 'r1',
            'snapshot': {'trigger': 'grew'},
            'split': {'unit': 'document', 'train': 25, 'held_out': 5},
            'scores': {'word_accuracy': 0.5, 'words': 10, 'correct': 5},
            'incumbent_scores': {'word_accuracy': 0.7, 'words': 10, 'correct': 7}}
    assert history_entry(kept, 'r1', ['r1'], True) == {
        'runId': 'r2', 'plugin': 'lookup', 'startedAt': 'a', 'finishedAt': 'b', 'trigger': 'grew',
        'outcome': 'kept-incumbent', 'eligibleSentences': 30, 'split': 'document', 'trainSentences': 25,
        'heldOutSentences': 5, 'asked': False, 'wordAccuracy': 0.5, 'heldOutWords': 10, 'heldOutCorrectWords': 5,
        'incumbent': {'runId': 'r1', 'wordAccuracy': 0.7, 'heldOutWords': 10, 'heldOutCorrectWords': 7},
        'inUse': False, 'canUse': False, 'report': True, 'recipe': False}
    # A kept model other than the one in use may be put in use, the one in use not.
    assert history_entry(kept, 'r1', ['r1', 'r2'], True)['canUse'] is True
    assert history_entry(kept, 'r2', ['r2'], True)['canUse'] is False
    failed = {'id': 'r3', 'plugin': 'lookup', 'status': 'failed', 'split': {'unit': 'sentence', 'train': 9,
                                                                           'held_out': 1}}
    entry = history_entry(failed, 'r3', ['r1'], False)
    assert entry['outcome'] == 'failed' and 'wordAccuracy' not in entry and entry['report'] is False
    assert entry['inUse'] is True and entry['trigger'] is None
    # A report a failed run left behind is not offered.
    assert history_entry(failed, None, [], True)['report'] is False
    # An incumbent that trained on part of the held-out set was not compared.
    unfair = {**kept, 'decision': 'promoted', 'incumbent_scores': None}
    assert 'incumbent' not in history_entry(unfair, 'r2', ['r1'], True)


def test_publish_writes_only_a_change():
    class Projects:
        writes = []

        def set_config(self, pid, ns, key, value, audit_message=None):
            self.writes.append((pid, ns, key, value))

    class Client:
        projects = Projects()

    project = {'id': 'p', 'config': {'igt': {'initialized': True}}}
    status = build_status(['f'], {}, {})
    assert publish(Client, project, status)
    assert not publish(Client, project, status)
    assert Projects.writes == [('p', 'igt', 'trainedModelsStatus', status)]


def test_checked_at_goes_in_with_a_write_and_alone_writes_nothing():
    class Projects:
        writes = []

        def set_config(self, pid, ns, key, value, audit_message=None):
            self.writes.append(value)

    class Client:
        projects = Projects()

    project = {'id': 'p', 'config': {'igt': {}}}
    status = build_status(['f'], {}, {})
    assert publish(Client, project, status, checked_at='2026-12-12T03:00:00Z')
    # The next night: nothing else changed, so no write, and checkedAt stays.
    assert not publish(Client, project, status, checked_at='2026-12-13T03:00:00Z')
    changed = build_status(['f'], {'f': {'state': 'off'}}, {})
    assert publish(Client, project, changed, checked_at='2026-12-14T03:00:00Z')
    assert [w['checkedAt'] for w in Projects.writes] == ['2026-12-12T03:00:00Z', '2026-12-14T03:00:00Z']
    assert 'checkedAt' not in status and 'checkedAt' not in changed


def test_the_service_id_names_the_field():
    assert service_id_for('0193-abc') == 'trained-0193-abc'


def test_every_unit_carries_the_plug_ins_word_on_its_model_and_a_later_status_keeps_it():
    from plaid_models.plugins.cwomp import CwompPlugin
    from plaid_models.status import published_about
    about = CwompPlugin.about
    assert about['name'] == 'CWoMP' and 'EMNLP 2026' in about['citation'] and about['url'].startswith('https://')
    status = build_status(['f1', 'f2'], {}, {}, about={**about, 'extra': 'dropped', 'url': ''})
    want = {k: about[k] for k in ('name', 'description', 'citation')}
    assert status['units']['f1']['about'] == want and status['units']['f2']['about'] == want
    assert 'about' not in build_status(['f1'], {}, {})['units']['f1']
    project = {'config': {'igt': {'trainedModelsStatus': status}}}
    assert published_about(project) == want and published_about({'config': {}}) is None
