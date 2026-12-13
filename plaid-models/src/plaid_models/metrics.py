"""The held-out scores every plug-in reports beside its whole-word count,
computed here once from each word's checked and predicted analysis.

A word is ``{"expected_segments", "expected_glosses", "predicted_segments",
"predicted_glosses"}``, four lists of strings: the morphemes' forms as a
person reads them (no clitic marker, no inner encoding) and their glosses.
A word the model gave nothing has two empty predicted lists.

Gloss MER and segmentation F1 follow PolyGloss (Ginn et al., "Massively
Multilingual Joint Segmentation and Glossing", ACL 2026), section 3,
"Evaluation":

- 3.1, glossing: "we compute the morpheme error rate by first inserting
  [SEP] tokens between the glosses for each word and computing the edit
  distance, normalized to the length of the gold label sequence", where "a
  score higher than 1 is possible". One sequence per sentence, gold length
  counting its [SEP] tokens. The paper does not say how sentences are
  combined: here the edit distances are summed over every held-out sentence
  and divided by the summed gold lengths (as word error rate is usually
  pooled), and nothing is clipped. This is not the clipped per-sentence
  average of the CWoMP paper that CWoMP's own ``mer`` score keeps.
- 3.2, segmentation: "the modified F1 score as defined in Mager et al.
  (2020), which computes precision based on morphemes in the predicted
  segmentation also occurring in the gold label, and vice versa for
  recall". Per word, the morphemes matched are the multiset intersection of
  the predicted and the checked forms. The paper does not say how words are
  combined: here matched, predicted and checked counts are summed over every
  held-out word before precision, recall and F1 are taken.

Two plain counts go with them: the words whose segmentation (the sequence
of forms) is right, and of those the words whose glosses are right too.
"""

from collections import Counter
from typing import Iterable, List, Optional, Sequence

SEP = object()  # a token no gloss can equal


def edit_distance(a: Sequence, b: Sequence) -> int:
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i]
        for j, y in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x != y)))
        prev = cur
    return prev[-1]


def with_separators(words: Iterable[List[str]]) -> list:
    out = []
    for k, glosses in enumerate(words):
        if k:
            out.append(SEP)
        out.extend(glosses)
    return out


def analysis_scores(sentences: Iterable[Iterable[dict]]) -> dict:
    """The scores of ``sentences``, each a list of words (see above)."""
    distance = gold_length = 0
    matched = predicted = checked = 0
    words = seg_right = gloss_right = 0
    for sentence in sentences:
        sentence = list(sentence)
        gold = with_separators(w['expected_glosses'] for w in sentence)
        pred = with_separators(w['predicted_glosses'] for w in sentence)
        distance += edit_distance(pred, gold)
        gold_length += len(gold)
        for w in sentence:
            words += 1
            g, p = list(w['expected_segments']), list(w['predicted_segments'])
            matched += sum((Counter(g) & Counter(p)).values())
            predicted += len(p)
            checked += len(g)
            if g == p:
                seg_right += 1
                if list(w['expected_glosses']) == list(w['predicted_glosses']):
                    gloss_right += 1
    precision = matched / predicted if predicted else None
    recall = matched / checked if checked else None
    return {
        'gloss_mer': distance / gold_length if gold_length else None,
        'segmentation_precision': precision,
        'segmentation_recall': recall,
        'segmentation_f1': _f1(precision, recall),
        'segmentation_correct_words': seg_right,
        'gloss_correct_among_segmented_words': gloss_right,
    }


def _f1(p: Optional[float], r: Optional[float]) -> Optional[float]:
    if p is None or r is None:
        return 0.0 if (p is None) != (r is None) else None
    return 2 * p * r / (p + r) if p + r else 0.0
