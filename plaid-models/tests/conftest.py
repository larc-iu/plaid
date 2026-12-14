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
def default_settings():
    """Every test starts from the default settings, whatever one set."""
    from plaid_models import settings
    settings.use(settings.DEFAULTS)
    yield
    settings.use(settings.DEFAULTS)


@pytest.fixture(autouse=True)
def notices_said_nothing():
    """Every test starts with a process that has not said its server lacks notifications."""
    from plaid_models import notices
    notices._said_too_old = False
    yield
    notices._said_too_old = False


@pytest.fixture(autouse=True)
def no_gpu(monkeypatch):
    """No test sees a GPU, and none asks nvidia-smi or the machine's device
    files: CUDA_VISIBLE_DEVICES is unset (as an operator who set nothing),
    and the machine counts none, unless a test says otherwise."""
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '')
    monkeypatch.delenv('CUDA_VISIBLE_DEVICES')
    monkeypatch.setattr('plaid_models.plugins.cwomp.machine_gpu_count', lambda: 0)
    # Set, then unset: monkeypatch then removes what a test's pin sets.
    monkeypatch.setenv('CUDA_DEVICE_ORDER', '')
    monkeypatch.delenv('CUDA_DEVICE_ORDER')


@pytest.fixture(autouse=True)
def no_base_model_download(monkeypatch):
    """No test fetches a base model: a plug-in that finds its base missing
    asks Hugging Face for it, which here refuses."""
    import sys
    import types

    def refuse(**kw):
        raise RuntimeError('a test tried to download a base model')
    monkeypatch.setitem(sys.modules, 'huggingface_hub', types.SimpleNamespace(snapshot_download=refuse))
