"""Fetching a plug-in's base model from Hugging Face the first time it is
needed, into the home folder. Once only: a trained model loads only on the
copy of the base it was trained on, so a folder that has the base's files is
never fetched again."""
from pathlib import Path
from typing import Optional, Sequence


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
