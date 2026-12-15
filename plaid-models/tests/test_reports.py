"""A run's held-out report: built from the plug-in's rows, its mix-ups,
and the pages the server answers with."""

from plaid_models import reports as R


def word(form, exp, pred, ok):
    return {'form': form, 'expected': {'morphemes': exp, 'glosses': exp.upper()},
            'predicted': None if pred is None else {'morphemes': pred, 'glosses': pred.upper()}, 'correct': ok}


def rows(n):
    return [{'id': f's{i}', 'words': [word('a', 'a', 'a', True),
                                       word('b', 'b', 'c' if i % 2 else None, False) if i % 3 else
                                       word('b', 'b', 'b', True)]} for i in range(n)]


def test_a_report_counts_words_and_ranks_mix_ups():
    rep = R.build_report('r1', rows(6), {f's{i}': f'd{i % 2}' for i in range(6)})
    assert rep['heldOutWords'] == 12 and rep['heldOutCorrectWords'] == 8
    assert rep['sentences'][1]['documentId'] == 'd1' and rep['sentences'][1]['wrongWords'] == 1
    assert sorted(rep['mixUps'], key=lambda m: m['predicted'] is None) == [
        {'expected': {'morphemes': 'b', 'glosses': 'B'}, 'predicted': {'morphemes': 'c', 'glosses': 'C'}, 'count': 2},
        {'expected': {'morphemes': 'b', 'glosses': 'B'}, 'predicted': None, 'count': 2}]


def test_a_report_gives_a_sentence_its_number_where_it_is_known():
    rep = R.build_report('r1', rows(3), {}, {'s0': 4, 's2': 9})
    assert [s.get('position') for s in rep['sentences']] == [4, None, 9]
    assert 'position' not in R.build_report('r1', rows(1), {})['sentences'][0]


def test_pages_hold_the_wrong_sentences_and_say_where_the_next_starts():
    rep = R.build_report('r1', rows(30), {})
    first = R.report_page(rep, 0, 7)
    assert first['total'] == 20 and first['wrongSentences'] == 20 and first['heldOutSentences'] == 30
    assert len(first['sentences']) == 7 and first['nextOffset'] == 7
    last = R.report_page(rep, 14, 7)
    assert len(last['sentences']) == 6 and last['nextOffset'] is None
    every = R.report_page(rep, 0, 1000, wrong_only=False)
    assert every['total'] == 30 and len(every['sentences']) == 30
    assert R.report_page(rep, 0, 0)['sentences'] and len(R.report_page(rep, 0, -5)['sentences']) == 1


def test_a_speech_report_gives_each_segment_its_cer_with_case_ignored():
    rows = [{'id': 'a', 'reference': 'Kafo', 'prediction': 'kafo', 'cer': 0.25},
            {'id': 'b', 'reference': 'Kafo', 'prediction': 'kafa', 'cer': 0.5}]
    segments = R.build_speech_report('r1', rows, {})['sentences']
    assert [s['cer'] for s in segments] == [0.25, 0.5]
    assert [s['cerIgnoringCase'] for s in segments] == [0.0, 0.25]
