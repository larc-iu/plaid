"""The baseline a word-analysis or tag model's score is shown beside: the
fixed rule of the app's suggested analyses, scored on the model's own test
sentences by the model's own whole-word measure.

A tag model's baseline is the same rule over its units (words, or the
morphemes of a morpheme field): each test unit gets the value its form has
most often among the training sentences' units, ``''`` ("no value")
counted as a value as the model learns it. So a seen form whose most
frequent value is ``''`` is answered "no value", and only an unseen form
or a tie goes unanswered, which is scored as "no value". It is scored by
the model's own rule (``plugins.tagging.counted``) on its own answers: a
unit counts when its correct value or the baseline's answer is a value, so
its total, ``baseline_words``, may differ from the model's ``words``.
``baseline_unanswered`` is the units the baseline leaves unanswered that
count by that rule on the model's answers, and
``correct_on_baseline_unanswered`` the model's right ones among them.

For each test word, the baseline answers the analysis (morphemes and their
glosses) its form has most often among the words of the training sentences.
Only a plurality answers: when two analyses of a form are equally frequent,
it gives none. The exact form is looked up first. When it was never seen, all
the spellings that differ from it in letter case alone are counted together,
their pieces in small letters, and an analysis in one piece that is the word
takes the word's own spelling, as the app's rule does
(``resolveAnalysisForForm`` in plaid-igt's ``analysisMemory.js``). A form seen
in no letter case gets none. A word with no answer counts wrong.

The training sentences are the ones the scored model trained on (its run's
``trained_on``), as they read today, all of them: CWoMP's calibration
sentences, which its lexicon leaves out, included. The scores it adds to a run's:

- ``baseline_correct``: the test words whose baseline answer is their checked
  analysis, of the model's ``words``.
- ``baseline_unanswered``: the test words the baseline gives no answer
  (an unseen form or a tie), and ``correct_on_baseline_unanswered``: how many
  of those the model analyzed right, by the model's own verdict (its
  report's ``correct``). Left out when the model's score gave no report rows
  to read the verdicts from, or rows that do not match the words.

A plug-in's examples are read into words ``(form, analysis)`` by the reader
named for it in ``READERS``: the analysis is compared the way that plug-in's
``score`` compares the model's answer with the checked one, so the two scores
are one measure. A plug-in with no reader gets no baseline. A word whose
analysis cannot be read is ``(form, None)``: never learned, and wrong when
tested. The reader is the one of the plug-in whose examples are read (the
new training's, also when the model in use is scored beside it). The
readers live here, not in the plug-ins, so that adding the
baseline changed no plug-in's code or version, and no model trains again for
it.
"""

from collections import Counter
from typing import Callable, Dict, Hashable, Iterable, List, NamedTuple, Optional, Tuple

from plaid_client.workflows.igt import small_letterings

Word = Tuple[str, Optional[Hashable]]


def lookup_words(example: dict) -> List[Word]:
    """The lookup plug-in's example: its words' analyses as its ``key_of``
    compares them."""
    from .plugins.lookup import key_of
    return [(w['form'], key_of(w)) for w in example['words']]


def cwomp_words(example: dict) -> List[Word]:
    """A CWoMP record: each word's (morpheme, gloss) pairs as
    ``held_out_scores`` compares them. A record whose lines do not hold one
    piece per word has no analysis for any word, as that scoring counts it."""
    from .plugins.cwomp_model import decode_piece
    t, m, g = example['t'].split(), example['m'].split(), example['g'].split()
    if not len(t) == len(m) == len(g):
        return [(decode_piece(w), None) for w in t]
    return [(decode_piece(w), tuple(zip(seg.split('-'), gloss.split('-')))) for w, seg, gloss in zip(t, m, g)]


def tag_units(example: dict) -> List[Word]:
    """A tag plug-in's example (``plugins.tagging``): each unit's form and value."""
    return [(u['form'], u['value']) for u in example['units']]


def lookup_small(analysis: str, write: Callable[[str], str]) -> str:
    from .plugins.lookup import in_small_letters
    return in_small_letters(analysis, write)


def lookup_own(analysis: str, form: str) -> str:
    from .plugins.lookup import in_own_case
    return in_own_case(analysis, form)


def cwomp_small(analysis: tuple, write: Callable[[str], str]) -> tuple:
    return tuple((write(f), gloss) for f, gloss in analysis)


def cwomp_own(analysis: tuple, form: str) -> tuple:
    from .plugins.cwomp_model import encode_piece
    whole = encode_piece(form)
    return ((whole, analysis[0][1]),) if [f for f, _ in analysis] in [[f] for f in small_letterings(whole)] else analysis


def as_it_is(analysis: Hashable, *_) -> Hashable:
    return analysis


class Reader(NamedTuple):
    """How a plug-in's examples are read into words, and how an analysis is
    written in small letters (``small``) and, found from another letter case,
    for a word of its own spelling (``own``). A tag unit's value holds no
    form."""
    words: Callable[[dict], List[Word]]
    small: Callable[..., Hashable] = as_it_is
    own: Callable[[Hashable, str], Hashable] = as_it_is


#: Each word-analysis or tag plug-in's reader, by the plug-in's name.
READERS: Dict[str, Reader] = {'lookup': Reader(lookup_words, lookup_small, lookup_own),
                              'cwomp': Reader(cwomp_words, cwomp_small, cwomp_own),
                              'crf': Reader(tag_units)}


class Table(NamedTuple):
    """{form: the count of each of its analyses} by the exact spelling, and
    {small: {form: the same count}} by each spelling in small letters a form
    can stand for."""
    exact: Dict[str, Counter]
    folded: Dict[str, Dict[str, Counter]]


def winner(counts: Counter) -> Optional[Hashable]:
    """The most frequent analysis, or None on a tie."""
    top = counts.most_common(2)
    return None if len(top) > 1 and top[0][1] == top[1][1] else top[0][0]


def any_case_counts(folded: Dict[str, Dict[str, Counter]], form: str) -> Counter:
    """The counts of every spelling in small letters ``form`` can stand for,
    together. One whose words are all counted under another too is left out:
    "Ivan" alone is under "ivan" and "ıvan", and is one word, not a tie of two
    (plaid-igt's ``toldApart``, analysisMemory.js)."""
    read = [folded[f] for f in small_letterings(form) if f in folded]
    apart = [e for i, e in enumerate(read) if not any(
        e.keys() < other.keys() or (e.keys() == other.keys() and j < i) for j, other in enumerate(read))]
    return sum((c for e in apart for c in e.values()), Counter())


def build_table(words: Iterable[Word], small: Callable = as_it_is) -> Table:
    exact: Dict[str, Counter] = {}
    folded: Dict[str, Dict[str, Counter]] = {}
    for form, analysis in words:
        if analysis is not None:
            exact.setdefault(form, Counter())[analysis] += 1
            for f, write in small_letterings(form).items():
                folded.setdefault(f, {}).setdefault(form, Counter())[small(analysis, write)] += 1
    return Table(exact, folded)


def answer(table: Table, form: str, own: Callable = as_it_is) -> Optional[Hashable]:
    """The baseline's answer for ``form``, or None: the exact form first, any
    letter case only when the exact form has no entry. A tie answers nothing."""
    if form in table.exact:
        return winner(table.exact[form])
    counts = any_case_counts(table.folded, form)
    found = winner(counts) if counts else None
    return None if found is None else own(found, form)


def baseline_scores(plugin_name: str, train: Iterable[dict], held_out: Iterable[dict],
                    rows: Optional[List[dict]] = None) -> dict:
    """The baseline's scores (see above) for a model of ``plugin_name``
    trained on ``train`` and scored on ``held_out``, with ``rows`` the
    ``sentences`` its ``score`` gave. Empty for a plug-in with no reader."""
    read = READERS.get(plugin_name)
    if read is None:
        return {}
    if read.words is tag_units:
        return tag_baseline_scores(train, held_out, rows)
    table = build_table((w for ex in train for w in read.words(ex)), read.small)
    tested = [w for ex in held_out for w in read.words(ex)]
    right, unanswered = 0, []
    for i, (form, expected) in enumerate(tested):
        got = answer(table, form, read.own)
        if got is None:
            unanswered.append(i)
        elif got == expected:
            right += 1
    out = {'baseline_correct': right, 'baseline_unanswered': len(unanswered)}
    verdicts = [bool(w.get('correct')) for r in rows or [] for w in r.get('words') or []]
    if rows is not None and len(verdicts) == len(tested):
        out['correct_on_baseline_unanswered'] = sum(verdicts[i] for i in unanswered)
    return out


def tag_baseline_scores(train: Iterable[dict], held_out: Iterable[dict], rows: Optional[List[dict]] = None) -> dict:
    """A tag model's baseline (see above), with ``rows`` its ``score``'s report rows."""
    from .plugins.tagging import NO_VALUE, counted
    table = build_table(w for ex in train for w in tag_units(ex))
    tested = [w for ex in held_out for w in tag_units(ex)]
    right = total = 0
    unanswered = []
    for i, (form, expected) in enumerate(tested):
        got = answer(table, form)
        if got is None:
            unanswered.append(i)
        said = NO_VALUE if got is None else got
        if counted(expected, said):
            total += 1
            right += said == expected
    out = {'baseline_correct': right, 'baseline_words': total}
    units = [w for r in rows or [] for w in r.get('words') or []]
    if rows is not None and len(units) == len(tested):
        mine = [units[i] for i in unanswered if counted(units[i]['expected'], units[i]['predicted'])]
        out['baseline_unanswered'] = len(mine)
        out['correct_on_baseline_unanswered'] = sum(bool(u['correct']) for u in mine)
    return out


def train_side(examples: Iterable[dict], run: Optional[dict]) -> List[dict]:
    """The examples a recorded run trained on, as they read today: those
    whose sentence id its ``trained_on`` lists."""
    ids = set(((run or {}).get('trained_on') or {}).get('sentences') or ())
    return [e for e in examples if e['id'] in ids]
