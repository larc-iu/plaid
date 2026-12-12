"""The home folder the trainer and the server share::

    <home>/records.sqlite                       the records (records.py)
    <home>/models/<project>/<field>/<run>/      one model per training run
    <home>/work/<run>/                          a run's scratch, deleted after
    <home>/cache/<project>/<document>.json      the examples read from a document

A model's folder is written once, under its run's id, and never changed,
so the server can load whichever the records name.
"""

import hashlib
import os
from pathlib import Path

from .records import Records

DEFAULT_HOME = Path.home() / '.local' / 'share' / 'plaid-models'


class Home:
    def __init__(self, path=None):
        self.path = Path(path or DEFAULT_HOME).expanduser()
        self.path.mkdir(parents=True, exist_ok=True)
        self.records = Records(self.path / 'records.sqlite')

    def model_dir(self, project_id: str, field_id: str, run_id: str) -> Path:
        return self.path / 'models' / project_id / field_id / run_id

    def work_dir(self, run_id: str) -> Path:
        return self.path / 'work' / run_id

    def cache_dir(self, project_id: str) -> Path:
        return self.path / 'cache' / project_id


def tree_sha256(root: Path) -> str:
    """One checksum over a folder: every file's path and bytes, in path order."""
    h = hashlib.sha256()
    root = Path(root)
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames.sort()
        for name in sorted(filenames):
            p = Path(dirpath) / name
            h.update(str(p.relative_to(root)).encode() + b'\0')
            with open(p, 'rb') as f:
                for chunk in iter(lambda: f.read(1 << 20), b''):
                    h.update(chunk)
            h.update(b'\0')
    return h.hexdigest()
