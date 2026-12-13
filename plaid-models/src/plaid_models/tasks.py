"""The tasks a model is trained for, and the units of a project.

A task is what a model does: ``gloss`` (a morphological analysis of every
word, over a gloss field) or ``translation`` (a free translation of every
sentence, over the project's one translation field). A plug-in declares the
one task it trains (``task``, ``gloss`` when it says nothing). A unit is one
field a model is trained for, named by the field's span layer id, so a unit
id is never shared between tasks.

Each task has a main score, the one keep-the-better compares (higher is
better), and two counts: how many held-out items were scored, and how many
the model proposed anything for. A model that proposes nothing for every
held-out item fails (``predicts-nothing``).
"""

from dataclasses import dataclass
from typing import List, Optional

from .project import Field, IgtShape

GLOSS = 'gloss'
TRANSLATION = 'translation'


@dataclass(frozen=True)
class Task:
    code: str
    #: The record key of the main score. Higher is better.
    metric: str
    #: The record key of the count of held-out items scored.
    count: str
    #: The record key of the count of items the model proposed anything for.
    predicted: str


TASKS = {
    GLOSS: Task(GLOSS, 'word_accuracy', 'words', 'predicted_words'),
    TRANSLATION: Task(TRANSLATION, 'chrf', 'sentence_count', 'predicted_sentences'),
}


def task_of(plugin) -> str:
    """The task a plug-in trains."""
    return getattr(plugin, 'task', GLOSS)


def predicts_nothing(task: str, scores: Optional[dict]) -> bool:
    """Whether the model proposed nothing for every held-out item it was scored on."""
    t = TASKS[task]
    scores = scores or {}
    return bool(scores.get(t.count)) and scores.get(t.predicted) == 0


@dataclass(frozen=True)
class Unit:
    field: Field
    task: str

    @property
    def id(self) -> str:
        return self.field.id

    @property
    def name(self) -> str:
        return self.field.name

    @property
    def language(self) -> Optional[str]:
        return self.field.language


def project_units(shape: IgtShape, tasks) -> List[Unit]:
    """The units of a project for ``tasks``: each gloss field for ``gloss``,
    and the one translation field for ``translation``, in that order."""
    out = []
    if GLOSS in tasks:
        out += [Unit(f, GLOSS) for f in shape.gloss_fields]
    if TRANSLATION in tasks and shape.translation is not None:
        out.append(Unit(shape.translation, TRANSLATION))
    return out


#: Reasons a translation unit cannot train for its field's language.
NO_LANGUAGE = 'no-language'
LANGUAGE_NOT_SUPPORTED = 'language-not-supported'


def language_problem(plugin, tag: Optional[str]) -> Optional[str]:
    """Why a translation plug-in cannot train or serve for a field whose
    confirmed language is ``tag``, as the plug-in says it, or None. A
    plug-in that says nothing takes any tag and refuses none."""
    check = getattr(plugin, 'language_problem', None)
    if check:
        return check(tag)
    return None if tag else NO_LANGUAGE
