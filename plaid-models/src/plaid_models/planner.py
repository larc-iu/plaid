"""The trainer's decisions, as pure functions over what it read and what
the records say: whether to train a field, whether a new model replaces the
one in use, and which models' files go.
"""

from dataclasses import dataclass
from typing import Iterable, List, Optional, Set

from .split import Split

#: CWoMP's own floor: below this many eligible sentences nothing trains.
MIN_SENTENCES = 10
#: Retrain once the eligible sentences grew by this share since the model in use.
GROWTH = 0.2
#: The score a model is judged by. Higher is better.
METRIC = 'word_accuracy'

# Decisions
TRAIN = 'train'
SKIP = 'skip'
NOT_ENOUGH_DATA = 'not-enough-data'

# Reasons
NO_MODEL = 'no-model'
GREW = 'grew'
HELD_OUT_CHANGED = 'held-out-changed'
PLUGIN_CHANGED = 'plugin-changed'
UNCHANGED = 'unchanged'
FAILED_ON_THIS_DATA = 'failed-on-this-data'
TOO_FEW_SENTENCES = 'too-few-sentences'
NOTHING_TO_SCORE = 'nothing-to-score'


@dataclass(frozen=True)
class Active:
    """What the trainer needs of the model in use for a field."""
    plugin: str
    eligible: int
    split_unit: str
    held_out_ids: tuple


@dataclass(frozen=True)
class Decision:
    action: str
    reason: str


def plan(eligible: int, split: Split, plugin: str, active: Optional[Active],
         failed_digest: Optional[str] = None, digest: Optional[str] = None) -> Decision:
    """Whether to train a field now. ``eligible`` counts its eligible
    sentences, ``split`` is the split they make today, ``active`` the model
    in use (None for none). ``failed_digest`` is the data digest of the last
    run that failed, and ``digest`` today's: the same data is not tried again
    until it changes."""
    if eligible < MIN_SENTENCES:
        return Decision(NOT_ENOUGH_DATA, TOO_FEW_SENTENCES)
    if not split.scorable:
        return Decision(NOT_ENOUGH_DATA, NOTHING_TO_SCORE)
    if active is None:
        reason = NO_MODEL
    elif active.plugin != plugin:
        reason = PLUGIN_CHANGED
    elif active.split_unit != split.unit or tuple(active.held_out_ids) != tuple(split.held_out_ids):
        reason = HELD_OUT_CHANGED
    elif eligible >= active.eligible * (1 + GROWTH):
        reason = GREW
    else:
        return Decision(SKIP, UNCHANGED)
    if failed_digest is not None and failed_digest == digest:
        return Decision(SKIP, FAILED_ON_THIS_DATA)
    return Decision(TRAIN, reason)


# --- keep the better ------------------------------------------------------------

PROMOTE = 'promoted'
KEEP = 'kept-incumbent'

FIRST_MODEL = 'first-model'
BETTER = 'better'
NOT_BETTER = 'not-better'
INCUMBENT_SAW_HELD_OUT = 'incumbent-trained-on-held-out'
INCUMBENT_UNSCORED = 'incumbent-could-not-be-scored'


def choose(candidate: dict, incumbent: Optional[dict], incumbent_comparable: bool = True) -> Decision:
    """Whether the candidate replaces the incumbent, both scored on the same
    current held-out set. Higher ``METRIC`` wins, and a tie keeps the
    incumbent. An incumbent that trained on part of today's held-out set (the
    split changed unit since), or that could not be scored, is no
    comparison, and the candidate goes in."""
    if incumbent is None and incumbent_comparable:
        return Decision(PROMOTE, FIRST_MODEL)
    if not incumbent_comparable:
        return Decision(PROMOTE, INCUMBENT_SAW_HELD_OUT)
    if incumbent.get(METRIC) is None:
        return Decision(PROMOTE, INCUMBENT_UNSCORED)
    if (candidate.get(METRIC) or 0) > incumbent[METRIC]:
        return Decision(PROMOTE, BETTER)
    return Decision(KEEP, NOT_BETTER)


def overlaps(trained_on: Iterable[str], held_out: Iterable[str]) -> bool:
    """Whether a model's training sentences or documents include any of today's held-out ones."""
    return not set(trained_on).isdisjoint(held_out)


def artifacts_to_delete(runs_with_artifacts: Iterable[str], active: Optional[str],
                        previous: Optional[str]) -> List[str]:
    """The runs of one field whose model files go: all but the model in use
    and the one before it, kept for a rollback."""
    keep: Set[str] = {r for r in (active, previous) if r}
    return sorted(r for r in runs_with_artifacts if r not in keep)
