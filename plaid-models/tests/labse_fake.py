"""A copy of LaBSE as the Hugging Face cache holds it: every file the
digest reads (``cwomp_model.LABSE_FILES``), with small contents."""
from pathlib import Path

from plaid_models.plugins import cwomp_model as cw


def make_labse(folder: Path) -> Path:
    for name, how in cw.LABSE_FILES:
        f = Path(folder) / name
        f.parent.mkdir(parents=True, exist_ok=True)
        if how == 'bytes':
            f.write_text('{"name": "%s"}' % name)
        else:
            f.write_bytes(b'0' * 64)
    return Path(folder)
