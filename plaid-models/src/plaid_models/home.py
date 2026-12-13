"""The home folder the trainer and the server share::

    <home>/records.sqlite                       the records (records.py)
    <home>/models/<project>/<field>/<run>/      one model per training run
    <home>/work/<run>/                          a run's scratch, deleted after
    <home>/cache/<project>/<document>.json      the examples read from a document
    <home>/reports/<project>/<field>/<run>.json a run's held-out report (reports.py)

A model's folder is written once, under its run's id, and never changed,
so the server can load whichever the records name.
"""

import re
from pathlib import Path
from typing import Optional

from .records import Records

#: What an id that names a folder or a file here may hold: a server's UUIDs
#: and a run's ids do, and ``..``, a slash or an empty id do not, so no path
#: built from an id leaves its folder.
_ID = re.compile(r'[A-Za-z0-9_-]+')


def is_safe_id(id_) -> bool:
    return isinstance(id_, str) and bool(_ID.fullmatch(id_))


def safe_id(id_) -> str:
    if not is_safe_id(id_):
        raise ValueError(f'Not an id plaid-models names a folder by: {id_!r}')
    return id_

DEFAULT_HOME = Path.home() / '.local' / 'share' / 'plaid-models'


class Home:
    def __init__(self, path=None):
        self.path = Path(path or DEFAULT_HOME).expanduser()
        self.path.mkdir(parents=True, exist_ok=True)
        self.records = Records(self.path / 'records.sqlite')

    def model_dir(self, project_id: str, field_id: str, run_id: str) -> Path:
        return self.path / 'models' / safe_id(project_id) / safe_id(field_id) / safe_id(run_id)

    def work_dir(self, run_id: str) -> Path:
        return self.path / 'work' / safe_id(run_id)

    def cache_dir(self, project_id: str) -> Path:
        return self.path / 'cache' / safe_id(project_id)

    def project_models_dir(self, project_id: str) -> Path:
        return self.path / 'models' / safe_id(project_id)

    def field_models_dir(self, project_id: str, field_id: str) -> Path:
        return self.project_models_dir(project_id) / safe_id(field_id)

    def report_path(self, project_id: str, field_id: str, run_id: str) -> Path:
        return self.reports_dir(project_id, field_id) / f'{safe_id(run_id)}.json'

    def reports_dir(self, project_id: str, field_id: Optional[str] = None) -> Path:
        d = self.path / 'reports' / safe_id(project_id)
        return d / safe_id(field_id) if field_id is not None else d

    def known_project_dirs(self) -> set:
        """The project ids with a cache, model or report folder here."""
        out = set()
        for sub in ('cache', 'models', 'reports'):
            d = self.path / sub
            if d.is_dir():
                out |= {p.name for p in d.iterdir() if p.is_dir() and not p.is_symlink() and is_safe_id(p.name)}
        return out

