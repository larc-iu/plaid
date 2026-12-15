"""The server's decisions: which channels to open, close or reopen, what a
channel declares, and which stale ids to forget."""

import json

from plaid_models.channels import (MAX_QUERY_BYTES, PREFER_FLAG, Action, channel_spec, plan_channels,
                                   query_bytes, stale_service_ids)
from plaid_models.plugins import Plugins
from plaid_models.project import Field
from plaid_client.transforms import transform_request


def run(run_id='r1', field_id='f1', acc=0.8125, words=96, plugin='lookup'):
    return {'id': run_id, 'project_id': 'p1', 'field_id': field_id, 'plugin': plugin,
            'finished_at': '2026-12-12T03:12:09Z', 'split': {'held_out': 21},
            'scores': {'word_accuracy': acc, 'words': words, 'correct': round(acc * words)}}


def spec(run_id='r1', field_id='f1', name='Gloss', plugin='lookup'):
    return channel_spec(run(run_id, field_id, plugin=plugin), Field(field_id, name), Plugins().get(plugin))


def test_a_new_model_opens_and_a_gone_one_closes():
    a, b = spec(field_id='f1'), spec(field_id='f2')
    assert plan_channels({a.key: a}, {b.key: b}) == [Action('close', b.key), Action('open', a.key, a)]


def test_a_changed_model_or_field_name_reopens_and_the_same_does_nothing():
    a = spec()
    assert plan_channels({a.key: a}, {a.key: a}) == []
    newer = spec(run_id='r2')
    assert plan_channels({a.key: newer}, {a.key: a}) == [Action('reopen', a.key, newer)]
    renamed = spec(name='Glosses')
    assert plan_channels({a.key: renamed}, {a.key: a}) == [Action('reopen', a.key, renamed)]


def test_a_channel_serving_a_request_is_left_alone():
    a, b = spec(field_id='f1'), spec(field_id='f2')
    assert plan_channels({}, {a.key: a}, busy={a.key}) == []
    assert plan_channels({b.key: spec(run_id='r9', field_id='f2')}, {b.key: b}, busy={b.key}) == []


def test_the_extras_declare_analyze_the_score_and_the_flag():
    s = spec()
    e = s.extras
    assert s.service_id == 'trained-f1'
    assert e['tasks'] == ['analyze']
    # It segments and glosses together, and is handed nothing.
    assert e['writes'] == ['morphemes', 'glosses'] and 'needs' not in e and 'accepts' not in e
    assert e[PREFER_FLAG] is True
    assert 'request_fields' not in e
    assert [p['key'] for p in e['parameters']] == ['overwrite']
    # The Models card's words and count, no date (the app formats dates), no "held-out".
    assert 'On 21 test sentences it analyzes 78 of 96 words correctly (81%).' in e['summary']
    assert 'Gloss' in e['summary'] and '2026' not in e['summary']
    assert 'eld-out' not in e['summary']
    # On the wire, as the JavaScript client will read it (camelCase from kebab).
    assert 'prefer-when-no-default' in transform_request(e)


def test_a_translation_channel_writes_the_translation():
    e = spec(plugin='memory', name='Free translation').extras
    assert e['tasks'] == ['translate'] and e['writes'] == ['translation'] and 'needs' not in e


def test_cwomps_channel_declares_its_parameters_without_the_gloss_field():
    e = spec(plugin='cwomp').extras
    assert [p['key'] for p in e['parameters']] == ['translation_field', 'overwrite']
    assert e['version'].startswith('cwomp@')


def test_the_query_string_stays_short():
    s = spec(plugin='cwomp', name='G' * 200)
    assert query_bytes(s.service_name, s.description, s.extras) < MAX_QUERY_BYTES


def test_a_summary_too_long_for_the_query_string_is_cut_to_its_first_paragraph():
    s = spec(name='G' * 2500)
    assert '\n\n' not in s.extras['summary']


def test_stale_ids_are_this_servers_offline_ones_nobody_serves():
    found = [{'service_id': 'trained-f1', 'online': False}, {'service_id': 'trained-f2', 'online': False},
             {'service_id': 'trained-f3', 'online': True}, {'service_id': 'polygloss-analyzer', 'online': False},
             {'service_id': 'trained-f4', 'online': False, 'seen': False}]
    assert stale_service_ids(found, {'trained-f2'}) == ['trained-f1']


def test_a_spec_is_a_value():
    assert spec() == spec() and json.loads(spec().extras_json) == spec().extras


class _Records:
    """The one read ``scored_on_current_test`` makes: a field's latest trained run."""

    def __init__(self, last):
        self.last = last

    def last_run(self, project_id, field_id, status=None):
        assert status == 'trained'
        return self.last


def test_a_model_put_back_in_use_says_its_score_is_from_when_it_was_trained():
    from plaid_models.channels import scored_on_current_test, speech_summary_for, summary_for, \
        translation_summary_for
    old = run('r1')
    # Its own training is the latest, or a later one lost to it: today's test set.
    assert scored_on_current_test(_Records(None), 'p1', 'f1', old)
    assert scored_on_current_test(_Records({'id': 'r1'}), 'p1', 'f1', old)
    assert scored_on_current_test(
        _Records({'id': 'r2', 'decision': 'kept-incumbent', 'incumbent_run_id': 'r1'}), 'p1', 'f1', old)
    # A later training replaced it, and a maintainer put it back: its own set then.
    assert not scored_on_current_test(_Records({'id': 'r2', 'decision': 'promoted'}), 'p1', 'f1', old)
    assert not scored_on_current_test(
        _Records({'id': 'r3', 'decision': 'kept-incumbent', 'incumbent_run_id': 'r2'}), 'p1', 'f1', old)
    # The Models card's words for it, in each task's summary.
    assert ('On its 21 test sentences when it was trained, it analyzed 78 of 96 words correctly (81%).'
            in summary_for('Lookup', 'Gloss', old, current=False))
    translated = {**old, 'scores': {'chrf': 41.2}}
    assert ('On its 21 test sentences when it was trained: chrF 41.2 (0 to 100, higher is better).'
            in translation_summary_for('NLLB', 'Translation', translated, current=False))
    heard = {**old, 'scores': {'cer': 0.125}}
    assert ('On its 21 test segments when it was trained: character error rate 12.5% (lower is better).'
            in speech_summary_for('MMS', heard, current=False))
    s = channel_spec(old, Field('f1', 'Gloss'), Plugins().get('lookup'), current=False)
    assert 'On its 21 test sentences when it was trained, it analyzed' in s.extras['summary']
