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
"""

import argparse
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Protocol, runtime_checkable

from ..project import IgtShape


@dataclass
class FieldContext:
    """One gloss field of one project, as a plug-in reads or serves it."""
    client: Any
    project: dict
    shape: IgtShape
    field_id: str
    field_name: str
    #: The project's one translation field's name, or None.
    translation_field: Optional[str]
    #: The type each vocabulary entry goes by (plaid_client ``project_entry_types``).
    entry_types: Dict[str, str] = field(default_factory=dict)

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
    from .cwomp import CwompPlugin
    from .lookup import LookupPlugin
    return {CwompPlugin.name: CwompPlugin, LookupPlugin.name: LookupPlugin}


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
