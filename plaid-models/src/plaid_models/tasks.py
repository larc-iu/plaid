"""The tasks a model is trained for, and the units of a project.

A task is what a model does: ``gloss`` (a morphological analysis of every
word, over a gloss field), ``translation`` (a free translation of every
sentence, over the project's one translation field) or ``speech-to-text``
(the text of every time-aligned segment of a recording, over the project's
time-alignment token layer) or ``tag`` (a value for every word or every
morpheme, over one word or morpheme field other than a gloss field). A
plug-in declares the one task it trains (``task``, ``gloss`` when it says
nothing). A unit is one layer a model is trained for, named by its id (a
gloss, translation or tag field's span layer id, or the time-alignment token
layer's id), so a unit id is never shared between tasks.

Each task has a main score, the one keep-the-better compares, with its
direction (``higher_is_better``: word accuracy and chrF are better higher,
character error rate lower), and two counts: how many held-out items were
scored, and how many the model proposed anything for. A model that proposes
nothing for every held-out item fails (``predicts-nothing``).
"""

from dataclasses import dataclass
from typing import List, Optional

from .project import Field, IgtShape

GLOSS = 'gloss'
TRANSLATION = 'translation'
SPEECH = 'speech-to-text'
TAG = 'tag'


@dataclass(frozen=True)
class Task:
    code: str
    #: The record key of the main score.
    metric: str
    #: The record key of the count of held-out items scored.
    count: str
    #: The record key of the count of items the model proposed anything for.
    predicted: str
    #: Whether a higher main score is the better one.
    higher_is_better: bool = True
    #: What the unit's examples are called in what a person reads.
    items: str = 'sentences'


TASKS = {
    GLOSS: Task(GLOSS, 'word_accuracy', 'words', 'predicted_words'),
    TRANSLATION: Task(TRANSLATION, 'chrf', 'sentence_count', 'predicted_sentences'),
    SPEECH: Task(SPEECH, 'cer', 'segment_count', 'predicted_segments', higher_is_better=False,
                 items='segments'),
    # The gloss task's keys: a tag unit's ``words`` are its words or its
    # morphemes, and ``predicted_words`` those given a value.
    TAG: Task(TAG, 'word_accuracy', 'words', 'predicted_words'),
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

    @property
    def level(self) -> Optional[str]:
        return self.field.level


def project_units(shape: IgtShape, tasks) -> List[Unit]:
    """The units of a project for ``tasks``: each gloss field for ``gloss``,
    the one translation field for ``translation``, the time-alignment token
    layer for ``speech-to-text``, and each tag field for ``tag``, in that
    order."""
    out = []
    if GLOSS in tasks:
        out += [Unit(f, GLOSS) for f in shape.gloss_fields]
    if TRANSLATION in tasks and shape.translation is not None:
        out.append(Unit(shape.translation, TRANSLATION))
    if SPEECH in tasks and shape.speech is not None:
        out.append(Unit(shape.speech, SPEECH))
    if TAG in tasks:
        out += [Unit(f, TAG) for f in shape.tag_fields]
    return out


def task_field(shape: IgtShape, task: str, unit_id: str) -> Optional[Field]:
    """The layer a unit of ``task`` works on, or None when ``unit_id`` is
    not one of that task's units now (a gloss field whose Lexicon field lost
    the gloss role is a tag field, never a gloss unit)."""
    return next((u.field for u in project_units(shape, (task,)) if u.id == unit_id), None)


#: Why a translation unit cannot train: its field has no language. No
#: language is ever refused.
NO_LANGUAGE = 'no-language'


def language_problem(plugin, tag: Optional[str]) -> Optional[str]:
    """Why a translation plug-in cannot train or serve for a field whose
    confirmed language is ``tag``, as the plug-in says it, or None. A
    plug-in that says nothing takes any tag and refuses none."""
    check = getattr(plugin, 'language_problem', None)
    if check:
        return check(tag)
    return None if tag else NO_LANGUAGE


def language_code(plugin, tag: Optional[str]) -> Optional[str]:
    """The code a translation plug-in trains a field whose language is
    ``tag`` under, or None for a plug-in that has no codes or no tag."""
    code = getattr(plugin, 'language_code', None)
    return code(tag) if code and tag else None


def new_language(plugin, tag: Optional[str]) -> bool:
    """Whether a translation plug-in's base model has not seen ``tag``'s
    language and learns it from the project's translations alone."""
    knows = getattr(plugin, 'knows_language', None)
    return bool(knows and tag and not knows(tag))


def same_language(plugin, a: Optional[str], b: Optional[str]) -> bool:
    """Whether two language tags name one language as the plug-in reads
    them: the same tag, or two tags the plug-in has one code of its own for
    (``eng`` and ``en``). Two tags it knows no code for are two languages,
    whatever stand-in code it trains both under."""
    if a == b:
        return True
    if not a or not b or new_language(plugin, a) or new_language(plugin, b):
        return False
    code = language_code(plugin, a)
    return code is not None and code == language_code(plugin, b)
