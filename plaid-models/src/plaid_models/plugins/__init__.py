"""The plug-in interface every model implements, and the plug-ins there are.

A plug-in turns a field's eligible examples into a model file, scores a
model on held-out examples, loads one, and answers a request with it. The
trainer and the server know nothing else of a model, so another model
replaces CWoMP by being another plug-in.

Everything a plug-in is given about the project is a :class:`FieldContext`.
Examples are what the plug-in reads out of a document for one field, plain
JSON (they are cached between passes), each a dict whose ``id`` is its
sentence's id.

Beside :class:`ModelPlugin`'s members, a plug-in may have these, which the
host looks up with ``getattr`` and skips when absent:

- ``check_installed()``: exits with one plain line when the libraries its
  models need are not installed. ``train`` (not a dry run) and ``serve``
  (for a model of it in use) call it first.
- ``preflight()``: checks before a pass or a server starts.
- ``can_train(examples) -> bool``: False when the train side, though large
  enough, gives the model nothing to train on. The field then ends
  ``not-enough-data`` with reason ``nothing-to-score``.
- ``task``: the task it trains, ``gloss`` (the default), ``translation``,
  ``speech-to-text`` or ``tag`` (``plaid_models.tasks``). The trainer runs one plug-in
  per task.
- ``trained_recipe(artifact) -> rows``: recipe rows ``(group, key, value)``
  of what a training used, read from its model folder once it is trained.
  They replace the rows of the same keys, which ``recipe`` gave before the
  training ran (MMS: the counts after segments with no audio, or with more
  text than audio, are left out. NLLB: after sentences too long for it are).
- ``forget_scored()``: drops what ``score`` kept for the next ``score`` of
  the same held-out set (MMS's decoded audio). The trainer calls it when a
  unit's training or rescoring ends.
- ``bind_client(client)``: takes the trainer's client before any ``score``,
  for a plug-in that reads more of the server than its examples (MMS
  downloads the held-out segments' recordings).
- ``language_problem(tag) -> Optional[str]`` (translation): None when it can
  train for a field whose confirmed language is ``tag`` (a BCP 47 tag, or
  None for a field with none), else the reason code ``no-language``. No
  language is ever refused. Without it, a field with no language is
  ``no-language`` and any tag will do.
- ``language_code(tag) -> str`` (translation): the code the plug-in trains
  a field of language ``tag`` under. A run records it, and a model whose
  basis was trained under another code than today's trains again (a
  stand-in code, once the plug-in learns the language's own), and is kept
  only if it beats the model in use.
- ``knows_language(tag) -> bool`` (translation): whether the base model has
  seen the language. When it has not, the unit's ``about`` names it as
  ``newLanguage`` and the page says the model learns it from the project.

A translation plug-in differs from a gloss one in three places. Its
``score`` gives ``metrics.translation_scores`` (``chrf``, ``bleu``,
``sentence_count``, ``predicted_sentences``) and report rows as
``plaid_models.reports`` describes them. Its ``recipe`` takes the unit's
language tag after the examples. Its ``handle`` finds
``request_data['translation_field']`` set to the field's name, and writes
by the translate service's contract (``plugins.translation``), where a
prediction of None is a sentence too long to translate whole.

A speech-to-text plug-in's examples are segments (``plugins.speech``), its
``score`` gives ``metrics.speech_scores`` (``cer``, ``wer``,
``segment_count``, ``predicted_segments``, lower error rates better, and
the same rates with case ignored) and report rows ``{"id", "start",
"end", "reference", "prediction", "cer"}``,
and its ``handle`` writes by the transcription services' contract
(``plugins.speech.transcribe_request``).

A tag plug-in's examples are sentences of units, words or morphemes, each
with its field's value or ``''`` for none (``plugins.tagging``), its
``score`` gives the gloss task's keys over those units, and its ``handle``
fills the units of its field with no value (``plugins.tagging.tag_request``).
"""

import argparse
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Protocol, runtime_checkable

from ..project import IgtShape


@dataclass
class FieldContext:
    """One unit's field of one project (a gloss field, or the translation
    field), as a plug-in reads or serves it."""
    client: Any
    project: dict
    shape: IgtShape
    field_id: str
    field_name: str
    #: The project's one translation field's name, or None.
    translation_field: Optional[str]
    #: The type each vocabulary entry goes by (plaid_client ``project_entry_types``).
    entry_types: Dict[str, str] = field(default_factory=dict)
    #: A translation unit's field's confirmed language (a BCP 47 tag), or None.
    language: Optional[str] = None

    @property
    def project_id(self) -> str:
        return self.project['id']


@dataclass
class RequestContext:
    """What a plug-in's ``handle`` is given beside the request: the client,
    the channel's service id (the source its writes are stamped with), and
    the field the channel serves, by id and by its name at the time of the
    request."""
    client: Any
    service_id: str
    project_id: str
    field_id: str
    field_name: str
    #: The project's IGT layers as read for the request, when the host read them.
    shape: Optional[IgtShape] = None


@runtime_checkable
class ModelPlugin(Protocol):
    #: A short stable id, recorded with every run ("cwomp").
    name: str
    #: The version of the plug-in and its model code, recorded with every run.
    version: str
    #: Bumped when ``examples`` reads documents differently, which empties the cache.
    examples_version: str
    #: Bumped by hand when a change to training makes every model of the
    #: plug-in worth training again: each field then trains at its next pass
    #: (``plugin-changed``). ``version`` changes with any edit and retrains nothing.
    training_version: str
    #: How the service is named in the app ("CWoMP").
    display_name: str
    #: The tasks its channels declare (``plaid_client.TASKS``).
    tasks: List[str]
    #: What the Models page says of the model, in the status of every unit:
    #: ``{name, description, citation, url}``, each a string, all but
    #: ``name`` optional. ``citation`` is the work to cite, in full, and
    #: ``url`` where to read it.
    about: dict

    def parameters(self) -> List[dict]:
        """The request parameters its channels declare (``plaid_client.Param``),
        without the gloss field: a channel serves one field and fills it."""

    def examples(self, doc: dict, ctx: FieldContext) -> List[dict]:
        """The eligible examples of one document (fetched with its body) for
        the field: sentences whose every word a person analyzed or verified."""

    def train(self, examples: List[dict], workdir: Path, ctx: FieldContext,
              log: Callable[[str], None]) -> Path:
        """Train on ``examples`` (the train side only) in ``workdir``, and
        return the model's directory, inside ``workdir``. The trainer moves
        it to its place. Any dev or calibration data comes out of
        ``examples``."""

    def score(self, artifact: Path, examples: List[dict], log: Callable[[str], None]) -> dict:
        """The model's scores on held-out ``examples``: at least
        ``word_accuracy`` (0 to 1, the share of words whose whole analysis
        is right), ``words``, the count it is over, and ``correct``, how
        many of them are right, and ``predicted_words``, how many it
        proposed any analysis for (``metrics.analysis_scores`` gives it). It may add ``sentences``, the held-out
        report's rows (see ``plaid_models.reports``): the trainer takes them
        out of the scores and keeps them as the run's report."""

    def recipe(self, examples: List[dict]) -> List[tuple]:
        """The plug-in's own rows of a training's recipe (``plaid_models.recipe``),
        for a training on ``examples`` with this plug-in's options: ``(group,
        key, value)``, each value a string, number, boolean or None. Every
        hyperparameter as ``train`` will pass it, the device kind (``cpu`` or
        ``gpu``, never a serial) and its libraries' versions, read without
        importing them. Never a path, a token or a user name."""

    def load(self, artifact: Path) -> Any:
        """The model, loaded and ready to answer requests."""

    def handle(self, model: Any, request_data: dict, response_helper, ctx: RequestContext) -> None:
        """Answer one request with ``model``. ``request_data['gloss_field']``
        is set to the field's name already. Reports through ``response_helper``
        as any service does."""


def registry() -> Dict[str, type]:
    from .crf import CrfPlugin
    from .cwomp import CwompPlugin
    from .length import LengthPlugin
    from .lookup import LookupPlugin
    from .memory import MemoryPlugin
    from .mms import MmsPlugin
    from .nllb import NllbPlugin
    return {c.name: c for c in (CwompPlugin, LookupPlugin, MemoryPlugin, NllbPlugin, LengthPlugin, MmsPlugin,
                                CrfPlugin)}


def add_arguments(parser: argparse.ArgumentParser) -> None:
    """Every plug-in's own options."""
    for cls in registry().values():
        cls.add_arguments(parser)


class Plugins:
    """The plug-ins of one process, each made on first use from the parsed
    options, so a model's libraries load only when that model is used."""

    def __init__(self, args: Optional[argparse.Namespace] = None, made: Optional[Dict[str, Any]] = None):
        self.args = args
        self._made: Dict[str, Any] = dict(made or {})

    def get(self, name: str):
        if name not in self._made:
            classes = registry()
            if name not in classes:
                raise KeyError(f'No plug-in "{name}". There are: {", ".join(sorted(classes))}.')
            self._made[name] = classes[name].from_args(self.args)
        return self._made[name]

    def made(self) -> list:
        """The plug-ins made so far."""
        return list(self._made.values())
