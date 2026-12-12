import importlib.util
from pathlib import Path

import pytest

# The suite tests the packages of the repo it sits in, never an installed copy
# from another checkout: `bb test` sets PYTHONPATH to this repo's sources, and a
# run that would import plaid_client or plaid_models from anywhere else stops
# here, before a test passes against the wrong code.
REPO = Path(__file__).resolve().parents[2]
for _name in ('plaid_client', 'plaid_models'):
    _spec = importlib.util.find_spec(_name)
    if _spec is None or not Path(_spec.origin).resolve().is_relative_to(REPO):
        raise pytest.UsageError(
            f'{_name} is imported from {_spec.origin if _spec else "nowhere"}, not from {REPO}. Run this suite '
            f'with PYTHONPATH={REPO}/plaid-client-py/src:{REPO}/plaid-models/src, as `bb test` does.'
        )


@pytest.fixture(autouse=True)
def no_gpu(monkeypatch):
    """No test sees a GPU, and none asks nvidia-smi: CUDA_VISIBLE_DEVICES is
    empty unless a test sets it."""
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '')
    # Set, then unset: monkeypatch then removes what a test's pin sets.
    monkeypatch.setenv('CUDA_DEVICE_ORDER', '')
    monkeypatch.delenv('CUDA_DEVICE_ORDER')
