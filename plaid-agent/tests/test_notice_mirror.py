"""The worker's fixed top line of a job's report (``core.job.notice``, the
owner's R4) against the job page's own (plaid-igt jobText.js ``noticeText``).

Core's own report, for a job no worker finished, carries the counts but no
``notice``, so the page builds the same line from them (REV-RPF-W-3). If one
side changed its wording the other would drift with every test of each still
green. This runs the page's function over one table of totals and compares
every line. It skips only where node cannot run.
"""

import json
import os
import subprocess

import pytest

from node_exe import node_or_skip
from plaid_agent.core.job import notice
from plaid_agent.igt.job import IgtRunner

HERE = os.path.dirname(os.path.abspath(__file__))
RUNNER = os.path.join(HERE, 'notice_mirror.mjs')

CASES = [
    {},
    {'peoples_values_changed': 0, 'words_added': 0, 'tokens_changed': 0, 'text_changes': 0},
    {'peoples_values_changed': 1},
    {'peoples_values_changed': 33},
    {'peoples_values_changed': 1234},
    {'words_added': 1},
    {'words_added': 25, 'tokens_changed': 2},
    {'tokens_changed': 1},
    {'tokens_changed': 1, 'text_changes': 1},
    {'text_changes': 3},
    {'text_changes': 1},
    {'peoples_values_changed': 2, 'words_added': 1, 'tokens_changed': 1, 'text_changes': 1},
    {'peoples_values_changed': 5, 'text_changes': 2},
    {'peoples_values_changed': None, 'words_added': None, 'text_changes': None},
    # S6-2: people's links a lexicon change took or moved outside the job's documents.
    {'peoples_values_changed': 2, 'peoples_outside': 1},
    {'peoples_values_changed': 1234, 'peoples_outside': 1001, 'words_added': 1},
    # The whole-selection step (the lead's ruling after RP4-5).
    {'documents_in_one_step': 1, 'documents_changed_in_one_step': 1, 'documents_not_all_read': 1},
    {'documents_in_one_step': 1, 'documents_changed_in_one_step': 0, 'documents_not_all_read': 0},
    {'documents_in_one_step': 45, 'documents_changed_in_one_step': 24, 'documents_not_all_read': 45,
     'peoples_values_changed': 33},
    {'documents_in_one_step': 2, 'documents_changed_in_one_step': 0, 'documents_not_all_read': 0},
    {'documents_in_one_step': 1234, 'documents_changed_in_one_step': 1001, 'documents_not_all_read': 3},
    # REV-SF2-2: fewer than the job's documents ended in the step.
    {'documents_in_one_step': 2, 'documents_in_job': 3, 'documents_changed_in_one_step': 1},
    {'documents_in_one_step': 1, 'documents_in_job': 2, 'documents_changed_in_one_step': 1},
    {'documents_in_one_step': 1, 'documents_in_job': 2, 'documents_changed_in_one_step': 0,
     'documents_not_all_read': 1},
    {'documents_in_one_step': 3, 'documents_in_job': 6, 'documents_changed_in_one_step': 0},
    {'documents_in_one_step': 45, 'documents_in_job': 45, 'documents_changed_in_one_step': 24},
    # REV-RW-1: a big piece of a plan that fills nothing ended without finishing.
    {'documents_ran_out': 1},
    {'documents_ran_out': 3, 'documents_in_one_step': 3, 'documents_changed_in_one_step': 1},
    {'documents_ran_out': 1234, 'peoples_values_changed': 2},
    # REV-RW-R2-2, R3-2: read in part, not read, failed, each true of its documents.
    {'documents_step_unchanged': 1}, {'documents_step_unchanged': 4},
    {'documents_step_not_read': 1}, {'documents_step_not_read': 7},
    {'documents_step_failed': 1}, {'documents_step_failed': 2},
    {'documents_part_failed': 1}, {'documents_part_failed': 3},
    {'documents_put_off': 1}, {'documents_put_off': 2},
    {'documents_ran_out': 1, 'documents_step_not_read': 2, 'documents_step_unchanged': 1, 'documents_step_failed': 1},
    # REV-JR2-3: documents the server never answered for.
    {'documents_unanswered': 1},
    {'documents_unanswered': 1234, 'words_added': 3},
]


def test_the_top_line_says_what_the_one_step_did():
    assert notice({'documents_in_one_step': 45, 'documents_changed_in_one_step': 24,
                   'documents_not_all_read': 45}) == (
        'The job worked on all 45 documents in one step and changed 24 of them. It did not read every sentence.')
    assert notice({'documents_in_one_step': 2, 'documents_changed_in_one_step': 0}) == (
        'The job worked on all 2 documents in one step and changed none of them.')
    assert notice({'documents_in_one_step': 1, 'documents_changed_in_one_step': 1}) == (
        'The job worked on its one document in one step and changed it.')
    assert notice({'documents_in_one_step': 1}) == 'The job worked on its one document in one step and did not change it.'
    assert 'not read through' not in str(CASES)


def test_the_top_line_says_all_only_when_it_is_all():
    """REV-SF2-2: a write put off, a document deleted or a job stopped
    between the ends leaves fewer documents ended in the step."""
    assert notice({'documents_in_one_step': 2, 'documents_in_job': 3, 'documents_changed_in_one_step': 1}) == (
        'The job worked on 2 of its 3 documents in one step and changed 1 of them.')
    assert notice({'documents_in_one_step': 1, 'documents_in_job': 2, 'documents_changed_in_one_step': 1}) == (
        'The job worked on 1 of its 2 documents in one step and changed it.')
    assert notice({'documents_in_one_step': 3, 'documents_in_job': 6}) == (
        'The job worked on 3 of its 6 documents in one step and changed none of them.')
    assert notice({'documents_in_one_step': 45, 'documents_in_job': 45, 'documents_changed_in_one_step': 24}) == (
        'The job worked on all 45 documents in one step and changed 24 of them.')


@pytest.fixture(scope='module')
def page(tmp_path_factory):
    node = node_or_skip('the report notice mirror')
    path = tmp_path_factory.mktemp('mirror') / 'cases.json'
    path.write_text(json.dumps(CASES))
    run = subprocess.run([node, RUNNER, str(path)], capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stderr
    return json.loads(run.stdout)


def test_the_page_builds_the_workers_top_line_from_the_same_counts(page):
    assert len(page) == len(CASES)
    for totals, line in zip(CASES, page):
        assert notice(totals, IgtRunner.PEOPLE_NOUNS) == line, totals


def test_the_counts_name_the_jobs_documents_beside_those_the_step_ended():
    from plaid_agent.core.job import one_step_totals
    docs = [{'state': 'done', 'counts': {'one_step': True, 'changes': 1}},
            {'state': 'done', 'counts': {'one_step': True}},
            {'state': 'gone', 'counts': {}}]
    assert one_step_totals(docs) == {'documents_in_one_step': 2, 'documents_in_job': 3,
                                     'documents_changed_in_one_step': 1, 'documents_not_all_read': 0}


def test_the_top_line_says_a_big_piece_of_a_check_ended_before_its_work_was_done():
    """REV-RW-1."""
    assert notice({'documents_ran_out': 3}) == (
        '3 documents ended before the job had done its work there: its staged changes there were written, and the '
        'rest was not done.')
    assert notice({'documents_step_not_read': 1}) == (
        '1 document was not read: the job\'s step over the documents ended before it.')
    assert notice({'documents_step_unchanged': 2}) == (
        '2 documents were read in part and not changed: the job\'s step over the documents ended before it '
        'finished them.')
    assert notice({'documents_step_failed': 2}) == '2 documents were not worked: the job\'s step over them failed.'


#: Core's own reports (no ``notice``): totals that lack the text's words, the
#: documents' rows holding them (REV D10).
REPORTS = [
    {'totals': {'text_changes': 3, 'peoples_values_changed': 0},
     'documents': [{'state': 'done', 'counts': {'words_added': 25, 'tokens_changed': 2, 'text_changes': 3}}]},
    {'totals': {}, 'documents': [{'state': 'done', 'counts': {'words_added': 1, 'peoples_values_changed': 2}},
                                 {'state': 'done', 'counts': {'tokens_changed': 4, 'ran_out': 'written'}}]},
    # S6-2: core's own report, people's links outside the job on the rows only,
    # part of the whole (REV-SJ3-4).
    {'totals': {}, 'documents': [{'state': 'done', 'counts': {'peoples_values_changed': 3, 'peoples_outside': 2}}]},
    # Each of RW's ``ran_out`` values by its own total (JOIN18, REV-JR2-7).
    {'totals': {}, 'documents': [{'state': 'done', 'counts': {'ran_out': 'put-off'}},
                                 {'state': 'done', 'counts': {'ran_out': 'unchanged'}},
                                 {'state': 'done', 'counts': {'ran_out': 'not-read'}},
                                 {'state': 'done', 'counts': {'ran_out': 'failed'}},
                                 {'state': 'done', 'counts': {'ran_out': 'part-failed'}},
                                 {'state': 'not-reached', 'counts': {'unanswered': True}}]},
    {'totals': {'words_added': 7, 'text_changes': 1},
     'documents': [{'state': 'done', 'counts': {'words_added': 25, 'one_step': True, 'changes': 1}}]},
    {'documents': []},
    {'totals': {}, 'documents': [{'state': 'not-reached', 'counts': {'unanswered': True}},
                                 {'state': 'not-reached', 'counts': {'unanswered': True}}]},
]


@pytest.fixture(scope='module')
def page_reports(tmp_path_factory):
    node = node_or_skip('the report notice mirror')
    path = tmp_path_factory.mktemp('mirror') / 'reports.json'
    path.write_text(json.dumps(REPORTS))
    run = subprocess.run([node, RUNNER, str(path), 'reports'], capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stderr
    return json.loads(run.stdout)


def test_read_job_counts_cores_own_report_as_the_page_does(page_reports):
    from plaid_agent.igt.jobread import notice_counts
    assert len(page_reports) == len(REPORTS)
    for report, line in zip(REPORTS, page_reports):
        assert notice(notice_counts(report), IgtRunner.PEOPLE_NOUNS) == line, report
    assert page_reports[0] == 'Text: 25 words added, 2 existing words or punctuation marks changed or removed.'


def test_core_own_report_counts_peoples_work_outside_the_job_in_the_whole():
    """REV-SJ3-4: a row's outside count is in no row's own count."""
    from plaid_agent.igt.jobread import notice_counts
    report = {'totals': {}, 'documents': [{'state': 'done', 'counts': {'peoples_values_changed': 3,
                                                                       'peoples_outside': 2}}]}
    assert notice(notice_counts(report)).startswith(
        "People's work: 5 values or links people wrote were changed or removed, 2 of them outside the job's "
        "documents."), notice(notice_counts(report))
