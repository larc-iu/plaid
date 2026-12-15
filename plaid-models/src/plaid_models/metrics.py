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

import math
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


# --- translation ------------------------------------------------------------------
#
# chrF and BLEU as sacreBLEU 2.x computes them by default, at corpus level,
# so that the numbers compare with published ones. No sacreBLEU is imported:
# both are written out here from its code.
#
# chrF (``sacrebleu.metrics.chrf.CHRF`` with its defaults: char_order 6,
# word_order 0, beta 2, lowercase off, whitespace off, eps_smoothing off,
# which is Popović's chrF++.py definition). Whitespace is removed from each
# line, and per order n from 1 to 6 the character n-grams of hypothesis and
# reference are counted. A sentence's statistics are per order (hypothesis
# n-grams, reference n-grams, matched n-grams, matches clipped by the
# reference's count). With several references the one giving the sentence
# the best chrF is kept. The corpus sums the statistics over sentences. The
# score: precision and recall per order, averaged over the orders where both
# sides have n-grams, then F-beta of the two averages, times 100.
#
# BLEU (``sacrebleu.metrics.bleu.BLEU`` with its defaults: tokenize 13a,
# smooth_method exp, max_ngram_order 4, lowercase off, effective_order off).
# Each line is tokenised by mteval-v13a's rules (``Tokenizer13a``), word
# n-grams up to 4 are counted, matches are clipped by the most any reference
# has, the reference length is the closest reference's (the shorter on a
# tie), and the brevity penalty applies when the corpus's hypotheses are
# shorter than its references. An order with no match counts 100 / (2^k *
# total) for its k-th such order (exp smoothing). No match at all is 0.

CHRF_ORDER = 6
CHRF_BETA = 2
BLEU_ORDER = 4


def _char_ngrams(line: str, n: int) -> Counter:
    line = ''.join(line.split())
    return Counter(line[i:i + n] for i in range(len(line) - n + 1))


def chrf_statistics(hypothesis: str, reference: str) -> List[int]:
    """[hyp, ref, match] per order, flattened, for one pair."""
    out = []
    for n in range(1, CHRF_ORDER + 1):
        h, r = _char_ngrams(hypothesis, n), _char_ngrams(reference, n)
        out += [sum(h.values()), sum(r.values()), sum((h & r).values())]
    return out


def chrf_from_statistics(stats: Sequence[int]) -> float:
    """sacreBLEU's ``CHRF._compute_f_score`` with eps_smoothing off: 0 to 100."""
    factor = CHRF_BETA ** 2
    avg_prec = avg_rec = 0.0
    effective = 0
    for i in range(CHRF_ORDER):
        n_hyp, n_ref, n_match = stats[3 * i:3 * i + 3]
        if n_hyp > 0 and n_ref > 0:
            avg_prec += n_match / n_hyp
            avg_rec += n_match / n_ref
            effective += 1
    if effective:
        avg_prec /= effective
        avg_rec /= effective
    if avg_prec + avg_rec:
        return 100 * (1 + factor) * avg_prec * avg_rec / (factor * avg_prec + avg_rec)
    return 0.0


def _best_chrf_statistics(hypothesis: str, references: Sequence[str]) -> List[int]:
    best, best_f = None, -1.0
    for ref in references:
        stats = chrf_statistics(hypothesis, ref)
        f = chrf_from_statistics(stats)
        if f > best_f:
            best, best_f = stats, f
    return best


def sentence_chrf(hypothesis: str, reference: str) -> float:
    return chrf_from_statistics(chrf_statistics(hypothesis, reference))


def corpus_chrf(hypotheses: Sequence[str], references: Sequence[Sequence[str]]) -> Optional[float]:
    """Corpus chrF of ``hypotheses``, each with its own list of references.
    None with no sentence."""
    if not hypotheses:
        return None
    total = [0] * (3 * CHRF_ORDER)
    for hyp, refs in zip(hypotheses, references):
        total = [a + b for a, b in zip(total, _best_chrf_statistics(hyp, refs))]
    return chrf_from_statistics(total)


_13A = [
    (re.compile(r'([\{-\~\[-\` -\&\(-\+\:-\@\/])'), r' \1 '),
    (re.compile(r'([^0-9])([\.,])'), r'\1 \2 '),
    (re.compile(r'([\.,])([^0-9])'), r' \1 \2'),
    (re.compile(r'([0-9])(-)'), r'\1 \2 '),
]


def tokenize_13a(line: str) -> str:
    """sacreBLEU's ``Tokenizer13a``: mteval-v13a.pl's tokenisation."""
    line = line.replace('<skipped>', '').replace('-\n', '').replace('\n', ' ')
    if '&' in line:
        line = line.replace('&quot;', '"').replace('&amp;', '&').replace('&lt;', '<').replace('&gt;', '>')
    line = f' {line} '
    for pattern, repl in _13A:
        line = pattern.sub(repl, line)
    return ' '.join(line.split())


def _word_ngrams(tokens: List[str]) -> Counter:
    return Counter(tuple(tokens[i:i + n]) for n in range(1, BLEU_ORDER + 1) for i in range(len(tokens) - n + 1))


def corpus_bleu(hypotheses: Sequence[str], references: Sequence[Sequence[str]]) -> Optional[float]:
    """Corpus BLEU of ``hypotheses``, each with its own list of references,
    0 to 100. None with no sentence."""
    if not hypotheses:
        return None
    correct, total = [0] * BLEU_ORDER, [0] * BLEU_ORDER
    sys_len = ref_len = 0
    for hyp, refs in zip(hypotheses, references):
        h = tokenize_13a(hyp.rstrip()).split()
        rs = [tokenize_13a(r.rstrip()).split() for r in refs]
        sys_len += len(h)
        closest = None
        for r in rs:
            if closest is None or abs(len(r) - len(h)) < abs(closest - len(h)) or (
                    abs(len(r) - len(h)) == abs(closest - len(h)) and len(r) < closest):
                closest = len(r)
        ref_len += closest or 0
        most = Counter()
        for r in rs:
            most |= _word_ngrams(r)
        for gram, count in _word_ngrams(h).items():
            correct[len(gram) - 1] += min(count, most.get(gram, 0))
            total[len(gram) - 1] += count
    if sys_len < ref_len:
        bp = math.exp(1 - ref_len / sys_len) if sys_len > 0 else 0.0
    else:
        bp = 1.0
    if not any(correct):
        return 0.0
    precisions = [0.0] * BLEU_ORDER
    smooth = 1.0
    for n in range(BLEU_ORDER):
        if total[n] == 0:
            break
        if correct[n] == 0:
            smooth *= 2
            precisions[n] = 100.0 / (smooth * total[n])
        else:
            precisions[n] = 100.0 * correct[n] / total[n]
    return bp * math.exp(sum(math.log(p) if p > 0 else -9999999999 for p in precisions) / BLEU_ORDER)


def translation_scores(pairs: Iterable[tuple]) -> dict:
    """The held-out scores of a translation model from ``(prediction,
    reference)`` pairs: corpus ``chrf`` (the main score) and ``bleu``, the
    count scored (``sentence_count``) and the count it proposed a non-empty
    translation for (``predicted_sentences``)."""
    pairs = [(p or '', r or '') for p, r in pairs]
    hyps = [p for p, _ in pairs]
    refs = [[r] for _, r in pairs]
    return {'chrf': corpus_chrf(hyps, refs), 'bleu': corpus_bleu(hyps, refs),
            'sentence_count': len(pairs), 'predicted_sentences': sum(1 for p in hyps if p.strip())}


# --- speech-to-text ---------------------------------------------------------------
#
# Character error rate and word error rate, at corpus level: the edit
# distance (insertions, deletions and substitutions, each costing 1) between
# each predicted text and its checked text, summed over the segments, divided
# by the checked texts' total length. In characters for CER (code points,
# spaces included), and in words split on whitespace for WER. This is the
# usual definition, the one jiwer's ``cer`` and ``wer`` compute over a list
# of sentences. Both are 0 for a perfect model and lower is better. Both can
# exceed 1 when the model writes more than is there. The texts are expected
# normalised already (``plugins.speech.normalise``): nothing here removes
# punctuation. The same figures are also given with case ignored, over the
# ``str.casefold()`` of both texts, so that "Kafo" and "kafo" count as one.
# They are extra figures for the page: the main score stays the strict CER.

def segment_cer(hypothesis: str, reference: str) -> Optional[float]:
    """One segment's character error rate, or None for an empty reference."""
    if not reference:
        return None
    return edit_distance(hypothesis, reference) / len(reference)


def segment_cer_ignoring_case(hypothesis: str, reference: str) -> Optional[float]:
    """One segment's character error rate with case ignored, or None for an
    empty reference."""
    return segment_cer(hypothesis.casefold(), reference.casefold())


def speech_scores(pairs: Iterable[tuple]) -> dict:
    """The held-out scores of ``(prediction, reference)`` pairs: ``cer`` and
    ``wer`` (None with no reference text), the counts they are over, and how
    many segments the model gave any text. Then the same with case ignored:
    ``cer_ignoring_case`` and ``wer_ignoring_case``, their error counts and
    the folded references' character count (folding may lengthen a text,
    as "ß" becomes "ss"). The word count is the same either way."""
    pairs = [(hyp or '', ref or '') for hyp, ref in pairs]
    predicted = sum(1 for hyp, _ in pairs if hyp)
    strict = _error_counts(pairs)
    folded = _error_counts([(hyp.casefold(), ref.casefold()) for hyp, ref in pairs])
    return {'cer': strict['cer'], 'wer': strict['wer'],
            'segment_count': len(pairs), 'predicted_segments': predicted,
            'reference_characters': strict['chars'], 'character_errors': strict['char_errors'],
            'reference_words': strict['words'], 'word_errors': strict['word_errors'],
            'cer_ignoring_case': folded['cer'], 'wer_ignoring_case': folded['wer'],
            'reference_characters_ignoring_case': folded['chars'],
            'character_errors_ignoring_case': folded['char_errors'],
            'word_errors_ignoring_case': folded['word_errors']}


def _error_counts(pairs: List[tuple]) -> dict:
    char_errors = chars = word_errors = words = 0
    for hyp, ref in pairs:
        char_errors += edit_distance(hyp, ref)
        chars += len(ref)
        word_errors += edit_distance(hyp.split(), ref.split())
        words += len(ref.split())
    return {'cer': char_errors / chars if chars else None, 'wer': word_errors / words if words else None,
            'chars': chars, 'char_errors': char_errors, 'words': words, 'word_errors': word_errors}
