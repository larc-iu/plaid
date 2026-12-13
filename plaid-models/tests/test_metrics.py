"""PolyGloss's gloss MER and segmentation F1 (section 3 of Ginn et al.,
ACL 2026), and the two plain counts, on hand-worked examples."""

import pytest

from plaid_models.metrics import analysis_scores


def w(es, eg, ps, pg):
    return {'expected_segments': es, 'expected_glosses': eg, 'predicted_segments': ps, 'predicted_glosses': pg}


def test_a_perfect_sentence():
    s = [[w(['ev', 'ler'], ['house', 'PL'], ['ev', 'ler'], ['house', 'PL']), w(['su'], ['water'], ['su'], ['water'])]]
    assert analysis_scores(s) == {'gloss_mer': 0.0, 'segmentation_precision': 1.0, 'segmentation_recall': 1.0,
                                  'segmentation_f1': 1.0, 'segmentation_correct_words': 2,
                                  'gloss_correct_among_segmented_words': 2}


def test_mer_counts_separators_in_the_gold_length_and_is_not_clipped():
    # Gold: house PL [SEP] water (4 tokens). Predicted: a b c [SEP] d e f g (8 tokens).
    s = [[w(['ev', 'ler'], ['house', 'PL'], ['x'], ['a', 'b', 'c']), w(['su'], ['water'], ['y'], ['d', 'e', 'f', 'g'])]]
    out = analysis_scores(s)
    assert out['gloss_mer'] == pytest.approx(7 / 4)
    assert out['gloss_mer'] > 1


def test_a_missing_word_costs_its_glosses_and_the_separators_line_up():
    # Gold house PL [SEP] water, predicted [SEP] water: two deletions.
    s = [[w(['ev', 'ler'], ['house', 'PL'], [], []), w(['su'], ['water'], ['su'], ['water'])]]
    assert analysis_scores(s)['gloss_mer'] == pytest.approx(2 / 4)


def test_mer_pools_sentences_by_their_gold_lengths():
    short = [w(['a'], ['A'], ['a'], ['X'])]                     # 1 error over 1
    long = [w(['b'], ['B'], ['b'], ['B'])] * 3                   # 0 errors over 5 (3 glosses, 2 SEP)
    assert analysis_scores([short, long])['gloss_mer'] == pytest.approx(1 / 6)


def test_segmentation_f1_is_over_morphemes_pooled_over_words_with_repeats_counted_once_each():
    s = [[w(['a', 'a', 'b'], ['A', 'A', 'B'], ['a', 'c'], ['A', 'C']),   # matched 1, pred 2, gold 3
          w(['d'], ['D'], ['d'], ['X'])]]                               # matched 1, pred 1, gold 1
    out = analysis_scores(s)
    assert out['segmentation_precision'] == pytest.approx(2 / 3)
    assert out['segmentation_recall'] == pytest.approx(2 / 4)
    assert out['segmentation_f1'] == pytest.approx(2 * (2 / 3) * (1 / 2) / (2 / 3 + 1 / 2))
    assert out['segmentation_correct_words'] == 1 and out['gloss_correct_among_segmented_words'] == 0


def test_a_model_that_proposes_nothing_scores_zero_f1_and_mer_one():
    s = [[w(['ev'], ['house'], [], []), w(['su'], ['water'], [], [])]]
    out = analysis_scores(s)
    assert out['segmentation_f1'] == 0.0 and out['segmentation_precision'] is None
    assert out['gloss_mer'] == pytest.approx(2 / 3)  # the one [SEP] is predicted
    assert analysis_scores([])['gloss_mer'] is None
