"""Fetching a plug-in's base model from Hugging Face the first time it is
needed, into the home folder. Once only: a trained model loads only on the
copy of the base it was trained on, so a folder that has the base's files is
never fetched again."""
import sys
from pathlib import Path
from typing import Optional, Sequence

from plaid_client.service import Refusal

#: What anyone who asks a model gets when it cannot load on the base model
#: here. It names no folder and no digest: those go to the server's log.
OTHER_BASE = ('This model has to be trained again, because the model it was built on changed on the model '
              'server. A maintainer can train it again on the Models page.')


class OtherBase(Refusal):
    """A model refused because the base model here is not the one it was
    trained on. The trainer reads it as a model in use that cannot load."""


def refuse_other_base(plugin: str, problem: str) -> Refusal:
    """The refusal of a model whose base model here is not the one it was
    trained on: ``problem``, with its folder and digests, goes to the
    server's log, and the requester reads ``OTHER_BASE``."""
    print(f'{plugin}: {problem}', file=sys.stderr, flush=True)
    return OtherBase(OTHER_BASE)


def download(repo: str, folder: Path, licence: str, files: Optional[Sequence[str]] = None) -> None:
    """Download ``repo`` (only ``files`` of it, when given) into ``folder``,
    saying so and naming its licence first. Raises SystemExit when it fails."""
    print(f'Downloading the base model {repo} into {folder}, once. Its weights are licensed {licence}.',
          flush=True)
    try:
        from huggingface_hub import snapshot_download
        snapshot_download(repo_id=repo, local_dir=str(folder), allow_patterns=list(files) if files else None)
    except Exception as e:  # noqa: BLE001 - whatever stopped it, the operator needs the same line
        raise SystemExit(f'Could not download the base model {repo} into {folder}: {e}. This machine needs to '
                         f'reach huggingface.co for it, or copy the model into that folder by hand.') from e
