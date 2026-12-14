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


#: What anyone who asks a model gets when its base model is missing here:
#: training again would not help, the operator's fetch or copy does.
BASE_MISSING = ('The model server cannot load this model now, because the model it was built on is missing '
                'there. An administrator can see why in its log.')


class OtherBase(Refusal):
    """A model refused because the base model here is not the one it was
    trained on. The trainer reads it as a model in use that cannot load."""


class Missing(str):
    """A plug-in's ``base_mismatch`` text that says the base model is not
    here at all, as against here and another: the model is not refused as
    one to train again."""


def refuse_other_base(plugin: str, problem: str) -> Refusal:
    """The refusal of a model that cannot load on the base model here:
    ``problem``, with its folder and digests, goes to the server's log, and
    the requester reads ``BASE_MISSING`` when the base is missing
    (``Missing``), else ``OTHER_BASE``."""
    print(f'{plugin}: {problem}', file=sys.stderr, flush=True)
    return Refusal(BASE_MISSING) if isinstance(problem, Missing) else OtherBase(OTHER_BASE)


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
