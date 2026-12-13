"""The held-out scores every plug-in reports beside its whole-word count,
computed here once from each word's checked and predicted analysis.

A word is ``{"expected_segments", "expected_glosses", "predicted_segments",
"predicted_glosses"}``, four lists of strings: the morphemes' forms as a
person reads them (no clitic marker, no inner encoding) and their glosses.
A word the model gave nothing has two empty predicted lists.

Gloss MER and segmentation F1 reproduce PolyGloss's RELEASED evaluation code
(Ginn et al., "Massively Multilingual Joint Segmentation and Glossing", ACL
2026), so that the numbers compare with its tables. Where the code and the
paper's section 3 differ, this follows the code. Each sentence is written
as an IGT line, words joined by spaces and morphemes by ``-``, and parsed
as that code parses it:

- Gloss MER: PolyGloss's ``evaluate`` (lecs-lab/polygloss, commit 5eef132,
  ``src/evaluation/evaluate.py``) calls ``glossing.evaluate_glosses``, whose
  ``morphemes.error_rate`` is ``_error_rate`` (michaelpginn/glossing, commit
  07b9b9b, ``src/glossing/eval.py``), over
  ``gloss_string_to_morpheme_glosses`` (``src/glossing/igt.py``). Words that
  are only punctuation are dropped, glosses are split on ``-`` and ``=``,
  and the [SEP] tokens are removed again before the edit distance. Per
  sentence the distance is divided by the checked glosses' count and
  clipped at 1, except that an empty prediction scores the checked count
  itself and an empty checked line the predicted count, unclipped, as that
  code does. The sentences' values are averaged. The paper instead counts
  [SEP] in the length and clips nothing.
- Segmentation F1: ``_evaluate_segmentation_example`` in the same
  ``evaluate.py``. Per sentence, the words of the two lines are paired in
  order (``zip``), each split on ``-`` and ``=``, the matched morphemes per
  pair are the multiset intersection, and precision (0 with nothing
  predicted), recall and F1 are taken over the sentence. The sentences'
  values are averaged. A word the model gave nothing is no word of the
  predicted line, so, as in that code, the later words pair with the next
  checked ones.

CWoMP's own ``mer`` score (``cwomp_model.held_out_scores``) is nearly the
same number: per sentence the edit distance over the checked glosses, clipped
at 1, averaged. It differs where a sentence got nothing (1 there, the checked
count here), and it neither drops punctuation-only words nor splits a gloss
that holds a hyphen.

Three plain counts go with them: the words whose segmentation (the sequence
of forms) is right, of those the words whose glosses are right too, and the
words the model proposed any analysis for (``predicted_words``).
"""

import re
import unicodedata
from collections import Counter
from typing import Iterable, List, Optional, Sequence

BOUNDARY = re.compile('-|=')


def edit_distance(a: Sequence, b: Sequence) -> int:
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i]
        for j, y in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x != y)))
        prev = cur
    return prev[-1]


def igt_line(words: Iterable[Sequence[str]]) -> str:
    """A sentence's analyses as one IGT line: words by spaces, morphemes by -."""
    return ' '.join('-'.join(parts) for parts in words)


def _only_punctuation(word: str) -> bool:
    return all(unicodedata.category(c).startswith('P') for c in word)


def morpheme_glosses(line: str) -> List[str]:
    """``glossing.igt.gloss_string_to_morpheme_glosses`` with its [SEP]
    tokens left out, as ``_error_rate`` removes them: a word kept unless it
    is only punctuation (``\\p{P}+``) holding none of ``??``, ``'``, ``-``."""
    words = [w for w in line.split() if not _only_punctuation(w) or any(x in w for x in ('??', "'", '-'))]
    return [g for w in words for g in BOUNDARY.split(w)]


def gloss_error_rate(pred: List[str], gold: List[str]) -> float:
    """``glossing.eval._error_rate``'s ``_normalized_edit_dist``, as released."""
    if not pred:
        return len(gold)
    if not gold:
        return len(pred)
    return min(edit_distance(pred, gold) / len(gold), 1)


def segmentation_scores(pred_line: str, gold_line: str) -> tuple:
    """-> (precision, recall, F1) of one sentence, PolyGloss's
    ``_evaluate_segmentation_example``."""
    pred = [BOUNDARY.split(w) for w in pred_line.split()]
    gold = [BOUNDARY.split(w) for w in gold_line.split()]
    total_pred = sum(len(w) for w in pred)
    total_gold = sum(len(w) for w in gold)
    overlap = sum(sum((Counter(p) & Counter(g)).values()) for p, g in zip(pred, gold))
    precision = overlap / total_pred if total_pred > 0 else 0
    recall = overlap / total_gold if total_gold > 0 else 0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall > 0 else 0
    return precision, recall, f1


def analysis_scores(sentences: Iterable[Iterable[dict]]) -> dict:
    """The scores of ``sentences``, each a list of words (see above)."""
    mers, precisions, recalls, f1s = [], [], [], []
    words = seg_right = gloss_right = predicted_words = 0
    for sentence in sentences:
        sentence = list(sentence)
        if not sentence:
            continue
        mers.append(gloss_error_rate(morpheme_glosses(igt_line(w['predicted_glosses'] for w in sentence)),
                                     morpheme_glosses(igt_line(w['expected_glosses'] for w in sentence))))
        p, r, f = segmentation_scores(igt_line(w['predicted_segments'] for w in sentence),
                                      igt_line(w['expected_segments'] for w in sentence))
        precisions.append(p)
        recalls.append(r)
        f1s.append(f)
        for w in sentence:
            words += 1
            predicted_words += bool(w['predicted_segments'] or w['predicted_glosses'])
            if list(w['expected_segments']) == list(w['predicted_segments']):
                seg_right += 1
                if list(w['expected_glosses']) == list(w['predicted_glosses']):
                    gloss_right += 1

    def mean(xs):
        return sum(xs) / len(xs) if xs else None
    return {
        'gloss_mer': mean(mers),
        'segmentation_precision': mean(precisions),
        'segmentation_recall': mean(recalls),
        'segmentation_f1': mean(f1s),
        'segmentation_correct_words': seg_right,
        'gloss_correct_among_segmented_words': gloss_right,
        'predicted_words': predicted_words,
    }
