"""The status object published into a project's config, in the exact shape
the app will read."""

from plaid_models.status import build_status, publish, service_id_for


def test_the_status_of_a_ready_field_and_one_without_data():
    run = {'id': 'r1', 'field_id': 'f1', 'plugin': 'cwomp', 'finished_at': '2026-12-12T03:12:09Z',
           'split': {'unit': 'document', 'held_out_ids': ['d3'], 'train': 118, 'held_out': 14},
           'scores': {'word_accuracy': 0.8125, 'words': 96, 'correct': 78, 'mer': 0.2}}
    states = {'f1': {'state': 'ready', 'reason': None, 'eligible': 132},
              'f2': {'state': 'not-enough-data', 'reason': 'too-few-sentences', 'eligible': 4}}
    assert build_status(['f1', 'f2'], states, {'f1': run, 'f2': None}) == {
        'version': 1,
        'fields': {
            'f1': {'state': 'ready', 'eligibleSentences': 132, 'minimumSentences': 10, 'model': {
                'serviceId': 'trained-f1', 'plugin': 'cwomp', 'trainedAt': '2026-12-12T03:12:09Z',
                'trainSentences': 118, 'heldOutSentences': 14, 'wordAccuracy': 0.8125, 'heldOutWords': 96,
                'heldOutCorrectWords': 78, 'split': 'document', 'heldOutDocuments': ['d3']}},
            'f2': {'state': 'not-enough-data', 'reason': 'too-few-sentences', 'eligibleSentences': 4,
                   'minimumSentences': 10},
        }}


def test_a_sentence_split_names_no_sentences():
    run = {'id': 'r1', 'field_id': 'f1', 'plugin': 'lookup', 'finished_at': 't',
           'split': {'unit': 'sentence', 'held_out_ids': ['s1', 's2'], 'train': 9, 'held_out': 2},
           'scores': {'word_accuracy': 0.5, 'words': 6}}
    model = build_status(['f1'], {'f1': {'state': 'off'}}, {'f1': run})['fields']['f1']['model']
    assert model['split'] == 'sentence' and 'heldOutDocuments' not in model


def test_a_field_nothing_is_known_of_reads_not_enough_data():
    assert build_status(['f9'], {}, {}) == {'version': 1, 'fields': {
        'f9': {'state': 'not-enough-data', 'minimumSentences': 10}}}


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
