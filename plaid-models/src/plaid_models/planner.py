"""The trainer's decisions, as pure functions over what it read and what
the records say: whether to train a field, whether a new model replaces the
one in use, and which models' files go.
"""

import operator
from dataclasses import dataclass
from typing import Callable, Iterable, List, Optional, Set

from . import settings
from .split import DOCUMENT, Split

#: The score a gloss model is judged by. Higher is better. Each task's is in
#: ``tasks.TASKS``.
METRIC = 'word_accuracy'

# Decisions
TRAIN = 'train'
SKIP = 'skip'
NOT_ENOUGH_DATA = 'not-enough-data'

# Reasons
NO_MODEL = 'no-model'
ASKED = 'asked'
GREW = 'grew'
HELD_OUT_CHANGED = 'held-out-changed'
PLUGIN_CHANGED = 'plugin-changed'
LANGUAGE_CHANGED = 'language-changed'
#: The model in use's files are gone from the model server.
MODEL_FILES_MISSING = 'model-files-missing'
UNCHANGED = 'unchanged'
FAILED_ON_THIS_DATA = 'failed-on-this-data'
TOO_FEW_SENTENCES = 'too-few-sentences'
NOTHING_TO_SCORE = 'nothing-to-score'


@dataclass(frozen=True)
class Active:
    """What the trainer needs of the model in use for a field."""
    #: The plug-in that trained the model in use.
    plugin: str
    eligible: int
    #: The plug-in's training version the model in use was trained with.
    training_version: Optional[str] = None
    #: The language its basis was trained for (a translation unit's), or None.
    language: Optional[str] = None
    #: The language code its basis was trained under, where the plug-in
    #: recorded one (a stand-in's, say), or None.
    language_code: Optional[str] = None
    #: What the model in use trained on, as its run records it (``trainer.trained_on``).
    trained_documents: frozenset = frozenset()
    trained_sentences: frozenset = frozenset()
    #: The ``(plug-in, training version)`` of each candidate that lost to
    #: the model in use on its basis's count: a method already compared with
    #: it on this data is not tried again until growth.
    lost_methods: frozenset = frozenset()
    #: Whether the model in use's files are gone from the model server.
    files_missing: bool = False

    def tried(self, plugin: str, training_version: Optional[str]) -> bool:
        """Whether a model of this method is in use or lost to the one in use."""
        return ((plugin, training_version) == (self.plugin, self.training_version)
                or (plugin, training_version) in self.lost_methods)


@dataclass(frozen=True)
class Decision:
    action: str
    reason: str


def minimum_sentences(task: str = 'gloss') -> int:
    """The checked sentences (segments, for speech-to-text) a unit of
    ``task`` needs before it trains."""
    s = settings.current()
    if task == 'translation':
        return s.translation_minimum_sentences
    if task == 'speech-to-text':
        return s.speech_minimum_segments
    return s.minimum_sentences


def next_training_at(basis_eligible: int, task: str = 'gloss') -> int:
    """The eligible sentences at which a field with a model retrains for
    growth: the smallest count at least ``growth_share`` above the count the
    model in use was last compared on, or ``growth_sentences`` more than it,
    whichever comes first, and never below the minimum (``settings``).
    Exact arithmetic: 20 grown by 0.2 is 24."""
    s = settings.current()
    by_share = -(-basis_eligible * (1 + settings.exact(s.growth_share)) // 1)
    return max(minimum_sentences(task), min(by_share, basis_eligible + s.growth_sentences))


def saw_held_out(documents: Iterable[str], sentences: Iterable[str], split: Split) -> bool:
    """Whether a model that trained on ``documents`` and ``sentences`` trained
    on any of ``split``'s held-out documents (by document) or sentences (by
    sentence): its score there would not be a test."""
    return overlaps(documents if split.unit == DOCUMENT else sentences, split.held_out_ids)


def plan(eligible: int, split: Split, plugin: str, active: Optional[Active],
         failed_digest: Optional[str] = None, digest: Optional[str] = None, force: bool = False,
         training_version: Optional[str] = None, language: Optional[str] = None, task: str = 'gloss',
         language_code: Optional[str] = None,
         same_language: Callable[[Optional[str], Optional[str]], bool] = operator.eq,
         retry: Optional[str] = None) -> Decision:
    """Whether to train a field now. ``eligible`` counts its eligible
    sentences, ``split`` is the split they make today, ``active`` the model
    in use (None for none). ``failed_digest`` is the data digest of the last
    run that failed, and ``digest`` today's: the same data is not tried again
    until it changes. ``force`` is a maintainer's Train now: it trains
    without the growth wait and on data a run failed on, but never under
    the minimum or with nothing to score. ``training_version`` is the
    plug-in's: a field whose model in use was trained by another plug-in or
    another training version trains again, once: the new model is compared
    with the one in use like any other (it goes in when the one in use
    cannot be scored), and a method that lost to it is not tried again
    until growth. A model in use whose files are gone trains
    again too. ``language`` is a translation unit's field's language: a
    model in use trained for another (as ``same_language`` reads the two,
    the plug-in's resolved codes) trains again, and so does one whose basis
    recorded another ``language_code`` than the plug-in gives that language
    now (a stand-in, once the plug-in has the language's own code). ``task`` is the unit's,
    whose minimum applies. ``retry`` is the trigger of the field's last run
    when a stopped pass ended it before it finished, since the run never
    failed on its data, or when it kept the model in use because it could
    not score it (``INCUMBENT_UNSCORED``): the field trains again for that
    reason, whatever started the run, a Train now included.

    A changed held-out set trains again only when the model in use trained
    on part of it, so that it can be scored again on a fair test: a
    document or sentence it trained on is now held out, which a change of
    unit or an override usually does. Held-out sentences it never saw, new
    ones or ones gone, wait for growth like any other."""
    if eligible < minimum_sentences(task):
        return Decision(NOT_ENOUGH_DATA, TOO_FEW_SENTENCES)
    if not split.scorable:
        return Decision(NOT_ENOUGH_DATA, NOTHING_TO_SCORE)
    if active is None:
        reason = NO_MODEL
    elif active.files_missing:
        reason = MODEL_FILES_MISSING
    elif not active.tried(plugin, training_version):
        reason = PLUGIN_CHANGED
    elif not same_language(active.language, language):
        reason = LANGUAGE_CHANGED
    elif active.language_code is not None and active.language_code != language_code:
        reason = LANGUAGE_CHANGED
    elif saw_held_out(active.trained_documents, active.trained_sentences, split):
        reason = HELD_OUT_CHANGED
    elif eligible >= next_training_at(active.eligible, task):
        reason = GREW
    elif force:
        return Decision(TRAIN, ASKED)
    elif retry:
        return Decision(TRAIN, retry)
    else:
        return Decision(SKIP, UNCHANGED)
    if failed_digest is not None and failed_digest == digest and not force:
        return Decision(SKIP, FAILED_ON_THIS_DATA)
    return Decision(TRAIN, reason)


# --- keep the better ------------------------------------------------------------

PROMOTE = 'promoted'
KEEP = 'kept-incumbent'

# Why a candidate went in or not (``choose``).
FIRST_MODEL = 'first-model'
BETTER = 'better'
NOT_BETTER = 'not-better'
#: Scoring the model in use failed: the candidate stays out, and the run is
#: neither a loss nor the basis of growth. The next pass trains the field
#: again for the run's own reason (``plan``'s ``retry``), and when that one
#: cannot score it either, its candidate goes in (``INCUMBENT_CANNOT_LOAD``).
INCUMBENT_UNSCORED = 'incumbent-could-not-be-scored'
# Each of these puts the candidate in use without a comparison.
#: The model in use trained on part of today's held-out set.
INCUMBENT_SAW_HELD_OUT = 'incumbent-trained-on-held-out'
#: The model in use cannot load: its files are gone, its plug-in refuses
#: it because the base model it was built on changed, or the training
#: before could not score it either.
INCUMBENT_CANNOT_LOAD = 'incumbent-cannot-load'
#: The model in use is of another plug-in or training version, and scoring
#: it failed: the method was changed on purpose, so the new one goes in.
OTHER_METHOD_UNSCORED = 'other-method-could-not-be-scored'


def choose(score: float, incumbent_score: Optional[float], no_comparison: Optional[str] = None,
           higher_is_better: bool = True) -> Decision:
    """Whether a candidate whose main score is ``score`` replaces the model
    in use. ``no_comparison`` is why the two cannot be compared and the
    candidate goes in all the same (``first-model``, ``language-changed``,
    ``incumbent-trained-on-held-out``, ``incumbent-cannot-load``,
    ``other-method-could-not-be-scored``). Otherwise a model in use with no
    score (scoring it failed) stays, and else the better score wins: the
    higher, or the lower when ``higher_is_better`` is false (an error rate).
    A tie keeps the model in use."""
    if no_comparison:
        return Decision(PROMOTE, no_comparison)
    if incumbent_score is None:
        return Decision(KEEP, INCUMBENT_UNSCORED)
    if score > incumbent_score if higher_is_better else score < incumbent_score:
        return Decision(PROMOTE, BETTER)
    return Decision(KEEP, NOT_BETTER)


def overlaps(trained_on: Iterable[str], held_out: Iterable[str]) -> bool:
    """Whether a model's training sentences or documents include any of today's held-out ones."""
    return not set(trained_on).isdisjoint(held_out)


def artifacts_to_delete(runs_with_artifacts: Iterable[str], keep: Set[str]) -> List[str]:
    """The runs of one field whose model files go: all but ``keep``, the
    model in use and the other models kept (``Records.kept_models``)."""
    return sorted(r for r in runs_with_artifacts if r not in keep)
