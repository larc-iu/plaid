"""``plaid_client.workflows.igt.word_times`` against the cases plaid-convert's
``igt/domain/wordTimes.js`` is held to, ``wordTimes.conformance.json``."""

import json
import re
from pathlib import Path

import pytest

from plaid_client.provenance import WriterPolicy
from plaid_client.workflows.igt import word_times as wt

DOMAIN = Path(__file__).resolve().parents[2] / 'plaid-convert' / 'src' / 'igt' / 'domain'
FILE = DOMAIN / 'wordTimes.conformance.json'
if not FILE.exists():
    pytest.skip('plaid-convert is not beside this package', allow_module_level=True)
CASES = json.loads(FILE.read_text(encoding='utf-8'))


def about(section):
    return pytest.mark.parametrize('case', CASES[section], ids=[c['about'] for c in CASES[section]])


def test_every_section_of_the_file_is_read_here():
    assert set(CASES) == {'note', 'read', 'placed', 'confirmed', 'respelled', 'merged', 'trimmed', 'patches',
                          'problems', 'segments', 'checks'}


def test_the_shortest_time_is_the_apps():
    said = re.search(r'MIN_SEGMENT = ([\d.]+);', (DOMAIN / 'alignmentTimes.js').read_text(encoding='utf-8'))
    assert said and float(said.group(1)) == wt.MIN_SEGMENT


@about('read')
def test_read(case):
    timing = wt.read_timing(case['metadata'])
    assert timing == case['timing']
    assert wt.is_current_timing(timing, case['text']) is case['current']
    assert wt.current_timing(case['metadata'], case['text']) == (timing if case['trusted'] else None)


@about('placed')
def test_placed(case):
    got = wt.placed_timing(case['timing'], case['begin'], case['end'], case['text'], WriterPolicy(case['writer']))
    assert got == case['gives']


@about('confirmed')
def test_confirmed(case):
    assert wt.confirmed_timing(case['timing'], WriterPolicy(case['writer'])) == case['gives']


@about('respelled')
def test_respelled(case):
    assert wt.respelled_timing(case['timing'], case['was'], case['text']) == case['gives']


@about('merged')
def test_merged(case):
    assert wt.merged_timing(case['words'], case['text']) == case['gives']


@about('trimmed')
def test_trimmed(case):
    assert wt.trimmed_timing(case['timing'], case['segment']) == case['gives']


@about('patches')
def test_patch(case):
    assert wt.timing_patch(case['metadata'], case['timing']) == case['gives']


@about('problems')
def test_problem(case):
    assert wt.timing_problem(case['words'], case['index'], case, case['segment']) == case['gives']


@about('segments')
def test_words_by_segment(case):
    def tokens(extents):
        return [{'at': i, 'begin': b, 'end': e} for i, (b, e) in enumerate(extents)]
    groups = wt.words_by_segment(tokens(case['words']), tokens(case['segments']))
    assert [[w['at'] for w in g['words']] for g in groups] == case['gives']
    assert groups[-1]['segment'] is None


@about('checks')
def test_check(case):
    assert wt.check_timings(case['words'], case['segment']) == {'problems': case['problems'],
                                                               'outOfDate': case['outOfDate']}
    assert wt.usable_timings(case['words'], case['segment']) == [
        w['timing'] if i in case['usable'] else None for i, w in enumerate(case['words'])]
