"""Gloss MER and segmentation F1 as PolyGloss's released evaluation code
computes them (lecs-lab/polygloss ``src/evaluation/evaluate.py``, and
michaelpginn/glossing ``src/glossing/eval.py``), and the two plain counts,
on examples worked by hand from that code."""

import pytest

from plaid_models.metrics import analysis_scores, gloss_error_rate, morpheme_glosses, segmentation_scores


def w(es, eg, ps, pg):
    return {'expected_segments': es, 'expected_glosses': eg, 'predicted_segments': ps, 'predicted_glosses': pg}


def test_a_perfect_sentence():
    s = [[w(['ev', 'ler'], ['house', 'PL'], ['ev', 'ler'], ['house', 'PL']), w(['su'], ['water'], ['su'], ['water'])]]
    assert analysis_scores(s) == {'gloss_mer': 0.0, 'segmentation_precision': 1.0, 'segmentation_recall': 1.0,
                                  'segmentation_f1': 1.0, 'segmentation_correct_words': 2,
                                  'gloss_correct_among_segmented_words': 2, 'predicted_words': 2}


def test_mer_drops_separators_clips_each_sentence_and_averages_sentences():
    # Sentence 1. Gold "DET cat-PL run-3PL": DET cat PL run 3PL (5, [SEP] removed).
    # Predicted "DET cat run-PL": DET cat run PL. Delete PL, keep run, 3PL -> PL: 2 / 5.
    s1 = [w(['a'], ['DET'], ['a'], ['DET']), w(['b', 'c'], ['cat', 'PL'], ['b'], ['cat']),
          w(['d', 'e'], ['run', '3PL'], ['d', 'e'], ['run', 'PL'])]
    # Sentence 2. Gold "a b", predicted "c d e f g h": 6 edits / 2, clipped at 1.
    s2 = [w(['x'], ['a'], ['x'], ['c', 'd', 'e']), w(['y'], ['b'], ['y'], ['f', 'g', 'h'])]
    assert analysis_scores([s1])['gloss_mer'] == pytest.approx(2 / 5)
    assert analysis_scores([s1, s2])['gloss_mer'] == pytest.approx((2 / 5 + 1) / 2)


def test_an_empty_prediction_scores_the_gold_count_unclipped_as_released():
    # _normalized_edit_dist returns len(gold) when nothing is predicted.
    s = [[w(['ev'], ['house'], [], []), w(['su'], ['water'], [], [])]]
    out = analysis_scores(s)
    assert out['gloss_mer'] == 2
    assert out['segmentation_f1'] == 0 and out['segmentation_precision'] == 0
    assert analysis_scores([])['gloss_mer'] is None


def test_a_missing_word_is_no_word_of_the_line():
    # Predicted line "water" against gold "house-PL water": 2 deletions / 3.
    s = [[w(['ev', 'ler'], ['house', 'PL'], [], []), w(['su'], ['water'], ['su'], ['water'])]]
    out = analysis_scores(s)
    assert out['gloss_mer'] == pytest.approx(2 / 3)
    # The segmentation lines pair by position: "su" against "ev-ler" matches nothing.
    assert out['segmentation_f1'] == 0


def test_glosses_are_parsed_as_the_released_code_parses_a_line():
    assert morpheme_glosses('DET cat-PL run=3PL') == ['DET', 'cat', 'PL', 'run', '3PL']
    assert morpheme_glosses('house . ?! ??') == ['house', '??']  # punctuation-only words go, but ?? stays
    assert gloss_error_rate([], []) == 0 and gloss_error_rate(['a'], []) == 1


def test_segmentation_f1_is_polyglosss_own_test_case():
    # test_evaluate_segmentation_example in evaluate.py.
    p, r, f = segmentation_scores('t-he cat-s are run-ing', 'the cat-s are runn-ing')
    assert (p, r) == (4 / 7, 4 / 6) and f == pytest.approx(2 / ((7 / 4) + (6 / 4)))
    s = [[w(['the'], ['the'], ['t', 'he'], ['t', 'he']), w(['cat', 's'], ['cat', 'PL'], ['cat', 's'], ['cat', 'PL']),
          w(['are'], ['be'], ['are'], ['be']), w(['runn', 'ing'], ['run', 'PROG'], ['run', 'ing'], ['run', 'PROG'])]]
    out = analysis_scores(s)
    assert out['segmentation_f1'] == pytest.approx(8 / 13)
    assert out['segmentation_correct_words'] == 2 and out['gloss_correct_among_segmented_words'] == 2


def test_segmentation_scores_average_over_sentences():
    good = [w(['a'], ['A'], ['a'], ['A'])]
    bad = [w(['a', 'b'], ['A', 'B'], ['c'], ['C'])]
    assert analysis_scores([good, bad])['segmentation_f1'] == pytest.approx(0.5)


# --- translation: chrF and BLEU as sacreBLEU 2.x computes them by default -----------

import pytest  # noqa: E402

from plaid_models.metrics import (corpus_bleu, corpus_chrf, sentence_chrf, tokenize_13a,  # noqa: E402
                                  translation_scores)

#: sacreBLEU's README example (two references per sentence), whose published
#: scores are BLEU 48.53 and chrF2 59.73.
README_HYPS = ['The dog bit the man.', "It wasn't surprising.", 'The man had just bitten him.']
README_REFS = [['The dog bit the man.', 'The dog had bit the man.'],
               ['It was not unexpected.', 'No one was surprised.'],
               ['The man bit him first.', 'The man had bitten the dog.']]


def test_the_readme_example_gives_sacrebleus_published_scores():
    assert round(corpus_bleu(README_HYPS, README_REFS), 2) == 48.53
    assert round(corpus_chrf(README_HYPS, README_REFS), 2) == 59.73


def test_chrf_by_hand():
    assert sentence_chrf('ab', 'ab') == 100
    # Order 1: precision and recall 1/2. Order 2: 0 of 1. Orders 3 to 6: no n-grams, left out.
    assert sentence_chrf('ab', 'ac') == pytest.approx(25.0)
    # Whitespace is not a character of the score.
    assert sentence_chrf('a b', 'ab') == 100
    # Beta 2 weighs recall: precision 1, recall 1/2 gives 5 * 0.5 / 4.5.
    assert sentence_chrf('a', 'ab') == pytest.approx(100 * 2.5 / 4.5)
    assert sentence_chrf('', 'ab') == 0.0


def test_corpus_chrf_sums_the_statistics_rather_than_averaging_sentences():
    # Sentence by sentence 100 and 0. Summed: order 1 3 of 4, order 2 2 of 2, order 3 1 of 1.
    assert corpus_chrf(['abc', 'a'], [['abc'], ['b']]) == pytest.approx(100 * (0.75 + 1 + 1) / 3)
    assert corpus_chrf([], []) is None


def test_13a_tokenisation():
    assert tokenize_13a("It wasn't surprising.") == "It wasn't surprising ."
    assert tokenize_13a('3.5, and 3-4 or a-b') == '3.5 , and 3 - 4 or a-b'
    assert tokenize_13a('Tom &amp; "Jerry"') == 'Tom & " Jerry "'


def test_bleu_by_hand():
    assert corpus_bleu(['the cat sat on the mat'], [['the cat sat on the mat']]) == pytest.approx(100)
    assert corpus_bleu(['dog'], [['the cat']]) == 0.0
    # Five of six reference words, all n-grams matched: only the brevity penalty, exp(1 - 6/5).
    assert corpus_bleu(['the cat sat on the'], [['the cat sat on the mat']]) == pytest.approx(
        100 * __import__('math').exp(1 - 6 / 5))
    assert corpus_bleu([], []) is None


def test_translation_scores_count_what_was_predicted():
    out = translation_scores([('the house', 'the house'), ('', 'water')])
    assert out['sentence_count'] == 2 and out['predicted_sentences'] == 1
    assert out['chrf'] == corpus_chrf(['the house', ''], [['the house'], ['water']])


# --- speech-to-text ----------------------------------------------------------------------

from plaid_models.metrics import segment_cer, segment_cer_ignoring_case, speech_scores  # noqa: E402


def test_cer_and_wer_by_hand():
    # 'kedi' -> 'kedy': 1 substitution of 4 characters. 'su iç' -> 'su': 3 deletions of 5.
    s = speech_scores([('kedy', 'kedi'), ('su', 'su iç')])
    assert (s['character_errors'], s['reference_characters']) == (4, 9)
    assert s['cer'] == pytest.approx(4 / 9)
    # Words: 'kedy' for 'kedi' (1 of 1), 'iç' missing (1 of 2).
    assert (s['word_errors'], s['reference_words'], s['wer']) == (2, 3, pytest.approx(2 / 3))
    assert (s['segment_count'], s['predicted_segments']) == (2, 2)
    assert segment_cer('kedy', 'kedi') == 0.25 and segment_cer('x', '') is None


def test_cer_counts_insertions_past_one_and_an_empty_prediction_as_all_deleted():
    s = speech_scores([('abcabc', 'abc')])
    assert s['cer'] == 1.0
    s = speech_scores([('', 'abc'), ('abcd', 'abcd')])
    assert s['cer'] == pytest.approx(3 / 7) and s['predicted_segments'] == 1
    assert speech_scores([])['cer'] is None


def test_case_only_differences_are_errors_strictly_and_none_ignoring_case():
    s = speech_scores([('kafo nu', 'Kafo Nu')])
    assert (s['character_errors'], s['word_errors']) == (2, 2) and s['cer'] == pytest.approx(2 / 7)
    assert (s['character_errors_ignoring_case'], s['word_errors_ignoring_case']) == (0, 0)
    assert (s['cer_ignoring_case'], s['wer_ignoring_case']) == (0.0, 0.0)
    assert s['reference_characters_ignoring_case'] == 7
    assert segment_cer('kafo', 'Kafo') == 0.25 and segment_cer_ignoring_case('kafo', 'Kafo') == 0.0


def test_ignoring_case_still_counts_other_errors_over_the_folded_reference():
    # 'Straße' folds to 'strasse' (7 characters): 'strase' is one deletion.
    s = speech_scores([('STRASE', 'Straße')])
    assert s['character_errors_ignoring_case'] == 1 and s['reference_characters_ignoring_case'] == 7
    assert s['cer_ignoring_case'] == pytest.approx(1 / 7) and s['wer_ignoring_case'] == 1.0
    assert s['reference_characters'] == 6


def test_an_empty_reference_has_no_rate_either_way():
    s = speech_scores([('Abc', '')])
    assert s['cer'] is None and s['cer_ignoring_case'] is None and s['wer_ignoring_case'] is None
    assert segment_cer_ignoring_case('Abc', '') is None
    assert speech_scores([])['cer_ignoring_case'] is None
