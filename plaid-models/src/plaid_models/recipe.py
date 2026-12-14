"""A training's recipe: everything needed to explain the run and train it
again, recorded when it starts.

A recipe is a flat ordered list of ``(group, key, value)`` rows. Each value
is a string, a number, a boolean, or None when not known. The groups the
trainer writes are ``run``, ``unit`` (the task, and a translation unit's
language), ``plugin``, ``code``, ``settings``, ``split``
and ``split.overrides``. A plug-in adds its own rows (``ModelPlugin.recipe``),
so the trainer never knows a plug-in's keys.

Nothing secret goes in: no token, no server URL, no path, no user name. The
server's URL and token are never read here.
"""

import json
import os
import platform
import subprocess
from dataclasses import fields
from importlib import metadata
from pathlib import Path
from typing import Iterable, List, Optional, Tuple

from . import settings

Row = Tuple[str, str, object]

PACKAGE = 'larc-plaid-models'


def plain(value):
    """A value as a recipe holds it: a string, a number, a boolean or None.
    Anything else (a list, a mapping) as its JSON text."""
    if value is None or isinstance(value, (str, bool, int, float)):
        return value
    return json.dumps(value, sort_keys=True, ensure_ascii=False)


def code_version() -> Tuple[Optional[str], Optional[bool]]:
    """-> (plaid-models' code version, whether its checkout has changes):
    the git commit when it runs from a checkout of the Plaid repository,
    else the installed package's version and None, else (None, None)."""
    here = Path(__file__).resolve().parent
    try:
        top = subprocess.run(['git', '-C', str(here), 'rev-parse', '--show-toplevel'],
                             capture_output=True, text=True, timeout=10)
        if top.returncode == 0 and Path(top.stdout.strip()) / 'plaid-models' / 'src' / 'plaid_models' == here:
            commit = subprocess.run(['git', '-C', str(here), 'rev-parse', 'HEAD'],
                                    capture_output=True, text=True, timeout=10).stdout.strip()
            dirty = subprocess.run(['git', '-C', str(here), 'status', '--porcelain', '--', str(here.parent.parent)],
                                   capture_output=True, text=True, timeout=10).stdout.strip()
            return commit or None, bool(dirty)
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        return metadata.version(PACKAGE), None
    except metadata.PackageNotFoundError:
        return None, None


def library_version(name: str) -> Optional[str]:
    """An installed library's version, read without importing it."""
    try:
        return metadata.version(name)
    except metadata.PackageNotFoundError:
        return None


#: Settings that may name a program by its path: a recipe records the file
#: name alone, since it holds no path.
PROGRAM_SETTINGS = ('ffmpeg',)


def settings_rows(s: Optional[settings.Settings] = None) -> List[Row]:
    """Every setting as used, defaults included, named as in settings.toml."""
    s = s or settings.current()
    rows = [('settings', f.name, os.path.basename(getattr(s, f.name)) if f.name in PROGRAM_SETTINGS
             else getattr(s, f.name)) for f in fields(s) if f.name not in settings.TABLES]
    for table in settings.TABLES:
        own = getattr(s, table)
        rows += [('settings', f'{table}.{f.name}', getattr(own, f.name)) for f in fields(own)]
    return rows


def training_recipe(*, plugin, trigger: Optional[str], digest: str, split, eligible: int,
                    overrides: dict, train_examples: Iterable[dict], task: str = 'gloss',
                    language: Optional[str] = None,
                    code: Optional[Tuple[Optional[str], Optional[bool]]] = None) -> List[Row]:
    """The recipe of a training about to start, for a unit of ``task``
    (with its field's language, for a translation unit). ``code`` is the
    pass's ``code_version()`` as read when it started, read here when not given."""
    s = settings.current()
    commit, dirty = code if code is not None else code_version()
    rows: List[Row] = [
        ('run', 'trigger', trigger),
        ('run', 'dataDigest', digest),
        ('unit', 'task', task),
        *([('unit', 'language', language)] if language is not None else []),
        ('plugin', 'id', plugin.name),
        ('plugin', 'version', plugin.version),
        ('plugin', 'trainingVersion', getattr(plugin, 'training_version', None)),
        ('plugin', 'examplesVersion', getattr(plugin, 'examples_version', None)),
        ('code', 'plaidModels', commit),
        ('code', 'plaidModelsChanged', dirty),
        ('code', 'python', platform.python_version()),
        *settings_rows(s),
        ('split', 'unit', split.unit),
        ('split', 'heldOutShare', s.held_out_share),
        ('split', 'minimumDocuments', s.minimum_documents),
        ('split', 'minimumHeldOutSentences', s.minimum_held_out_sentences),
        ('split', 'tooFewHeldOut', split.too_few_held_out),
        ('split', 'eligibleSentences', eligible),
        ('split', 'trainSentences', len(split.train)),
        ('split', 'heldOutSentences', len(split.held_out)),
        ('split', 'heldOutIds', len(split.held_out_ids)),
        *[('split.overrides', doc, side) for doc, side in sorted((overrides or {}).items())],
    ]
    own = getattr(plugin, 'recipe', None)
    if own:
        made = own(list(train_examples), language) if task == 'translation' else own(list(train_examples))
        rows += [(str(g), str(k), v) for g, k, v in made]
    return [(g, k, plain(v)) for g, k, v in rows]


def as_rows(recipe: List[Row]) -> List[dict]:
    return [{'group': g, 'key': k, 'value': v} for g, k, v in recipe]
