"""The CWoMP plug-in. Everything CWoMP does lives in plaid-igt's service
file, ``plaid-igt/services/igt_analyze_cwomp.py``, which this loads as a
module by its path and drives through its seams:

- ``document_records`` reads a document's training sentences,
- ``split_records`` carves CWoMP's own dev set out of the train side, which
  ``train_model`` calibrates on (held-out documents never reach it),
- ``train_model`` trains and leaves a loadable model directory,
- ``held_out_scores`` scores a model with its trained lexicon only,
- ``CwompModel`` loads one,
- ``CwompService.process_request`` answers a request, with ``model_for``
  pinned to the model this channel serves and ``field_refusal`` off, since
  the channel names its field by id and fills it in itself.

Loading the file imports plaid-client only. torch, sentence-transformers and
CWoMP's own code (a checkout outside the repo, no licence yet, not vendored)
are imported when a model is trained or loaded, so this plug-in runs in
CWoMP's environment and nowhere else needs them.

One GPU per process: ``--cwomp-device`` names it, and the process and every
training script it starts see that GPU alone (``CUDA_VISIBLE_DEVICES``),
since CWoMP's training spreads over every GPU it can see. With more than
one visible and none named, it refuses rather than take them all.
"""

import hashlib
import importlib.util
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import List, Optional, Tuple

from plaid_client import TASKS

#: The service file in this checkout: plaid-models/src/plaid_models/plugins/cwomp.py
#: is four folders below the repository's root.
DEFAULT_SERVICE = Path(__file__).resolve().parents[4] / 'plaid-igt' / 'services' / 'igt_analyze_cwomp.py'
SERVICE_ENV = 'PLAID_MODELS_CWOMP_SERVICE'


def load_service_module(path: Path):
    """The CWoMP service file as a module (a script, not an installed package)."""
    path = Path(path)
    if not path.is_file():
        raise FileNotFoundError(f'No CWoMP service file at {path}. Pass --cwomp-service.')
    spec = importlib.util.spec_from_file_location('plaid_models_igt_analyze_cwomp', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def file_digest(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes().replace(b'\r\n', b'\n')).hexdigest()[:8]


def device_visibility(device: Optional[str]) -> Tuple[Optional[str], Optional[str]]:
    """``--cwomp-device`` as (what ``CUDA_VISIBLE_DEVICES`` is set to, the
    device named inside the process). One GPU only: ``cuda:1`` or ``1`` (an
    index as ``nvidia-smi`` lists them), or a UUID such as ``GPU-5c1f...``
    (``nvidia-smi -L``), each seen inside as ``cuda:0``. ``cpu`` hides every
    GPU. None is (None, None): nothing is pinned."""
    if device is None or str(device).strip() == '':
        return None, None
    d = str(device).strip()
    if d == 'cpu':
        return '', 'cpu'
    name = d[len('cuda:'):] if d.startswith('cuda:') else d
    if name.isdigit() or name.startswith(('GPU-', 'MIG-')):
        return name, 'cuda:0'
    raise ValueError(f'--cwomp-device {d}: name one GPU, as cuda:1, 1 or a GPU UUID (nvidia-smi -L), or cpu.')


def device_files_gpu_count(dev: Path = Path('/dev')) -> int:
    """The GPUs the driver made device files for (``/dev/nvidia0``, ...)."""
    return len([p for p in dev.glob('nvidia*') if p.name[len('nvidia'):].isdigit()])


def machine_gpu_count() -> int:
    """The machine's GPUs: ``nvidia-smi -L``, else its device files, so a
    machine whose nvidia-smi is missing or failing (a unit's narrow PATH) is
    never taken for one without GPUs."""
    try:
        out = subprocess.run(['nvidia-smi', '-L'], capture_output=True, text=True, timeout=30)
        if out.returncode == 0:
            return len([line for line in out.stdout.splitlines() if line.startswith('GPU ')])
    except (OSError, subprocess.SubprocessError):
        pass
    return device_files_gpu_count()


def visible_gpu_count() -> int:
    """How many GPUs a process started now would see, without importing torch."""
    visible = os.environ.get('CUDA_VISIBLE_DEVICES')
    if visible is not None:
        return len([v for v in visible.split(',') if v.strip() and not v.strip().startswith('-')])
    return machine_gpu_count()


SPREAD_REFUSAL = ('More than one GPU is visible and no --cwomp-device names one. CWoMP\'s training spreads '
                  'over every GPU it can see, so plaid-models refuses on purpose rather than take them all. '
                  'Name one, as --cwomp-device cuda:1 or a GPU UUID from nvidia-smi -L.')


class CwompPlugin:
    name = 'cwomp'
    examples_version = '1'
    display_name = 'CWoMP'
    tasks = [TASKS.ANALYZE]

    def __init__(self, service_path: Path = None, repo: Path = None, device=None, epochs=None):
        self.service_path = Path(service_path or os.environ.get(SERVICE_ENV) or DEFAULT_SERVICE)
        self.cw = load_service_module(self.service_path)
        self.repo = Path(repo) if repo else self.cw.DEFAULT_HOME / 'repo'
        self.device = device
        #: What the caller's environment already limits CUDA to, if anything.
        #: A named device may narrow it (cpu) or repeat it, never widen it.
        self.caller_visible = os.environ.get('CUDA_VISIBLE_DEVICES')
        try:
            self.visible, self.inner_device = device_visibility(device)
        except ValueError as e:
            raise SystemExit(str(e)) from None
        self.epochs = epochs
        self.version = f'cwomp@{self.cw.CWOMP_COMMIT}+{file_digest(self.service_path)}'
        self._service = None

    @classmethod
    def add_arguments(cls, parser) -> None:
        g = parser.add_argument_group('CWoMP plug-in')
        g.add_argument('--cwomp-service', default=None,
                       help=f'igt_analyze_cwomp.py to load (default: ${SERVICE_ENV}, else this checkout\'s)')
        g.add_argument('--cwomp-repo', default=None,
                       help='The CWoMP checkout (default: ~/.cache/plaid/cwomp/repo)')
        g.add_argument('--cwomp-device', default=None,
                       help='The one GPU to use: cuda:1, 1 or a GPU UUID (nvidia-smi -L), or cpu. Required '
                            'when more than one GPU is visible')
        g.add_argument('--cwomp-epochs', type=int, default=None,
                       help='Epochs for both stages (default: CWoMP\'s, 1000 under 100 sentences, else 100)')

    @classmethod
    def from_args(cls, args) -> 'CwompPlugin':
        return cls(getattr(args, 'cwomp_service', None), getattr(args, 'cwomp_repo', None),
                   getattr(args, 'cwomp_device', None), getattr(args, 'cwomp_epochs', None))

    # --- the one GPU -----------------------------------------------------------

    def pin(self) -> None:
        """Make the named device the only one this process and every process
        it starts can see, as CUDA_VISIBLE_DEVICES: CWoMP's training scripts
        wrap their model in DataParallel over every visible GPU, whatever
        device they are told. Refuses, when no device is named and more than
        one GPU is visible. Run before torch first touches CUDA."""
        if self.visible is None:
            if visible_gpu_count() > 1:
                raise RuntimeError(SPREAD_REFUSAL)
            return
        torch = sys.modules.get('torch')
        if (torch is not None and torch.cuda.is_initialized()
                and os.environ.get('CUDA_VISIBLE_DEVICES') != self.visible):
            raise RuntimeError('CUDA was started in this process before plaid-models could pin '
                               f'--cwomp-device {self.device}. Start it again.')
        caller = self.caller_visible
        if caller is not None and self.visible != '' and caller.strip() != self.visible:
            raise RuntimeError(f'CUDA_VISIBLE_DEVICES is already "{caller}" here, and --cwomp-device '
                               f'{self.device} names another GPU. Unset it, or name the same GPU.')
        if caller is None and self.visible and not self.visible.startswith(('GPU-', 'MIG-')):
            # Indices as nvidia-smi numbers them, not CUDA's fastest-first
            # order. A caller's own setting keeps the order it was meant in.
            os.environ['CUDA_DEVICE_ORDER'] = 'PCI_BUS_ID'
        os.environ['CUDA_VISIBLE_DEVICES'] = self.visible

    def preflight(self) -> None:
        """What the commands check before a pass or a server starts."""
        try:
            self.pin()
        except RuntimeError as e:
            raise SystemExit(str(e)) from None

    # --- the service, as a request handler --------------------------------------

    @property
    def service(self):
        """One CwompService, never registered: its request path is all this uses."""
        if self._service is None:
            self._service = self.cw.CwompService()
            self._service.field_refusal = lambda model, gloss_field: None
        return self._service

    def parameters(self) -> List[dict]:
        return [p for p in self.service.extras['parameters'] if p.get('key') != 'gloss_field']

    def handle(self, model, request_data, response_helper, ctx) -> None:
        svc = self.service
        svc.client = ctx.client
        svc.service_id = ctx.service_id
        svc.model_for = lambda project_id: model
        try:
            svc.process_request(request_data, response_helper)
        finally:
            # No reference to the model outlives the request, so a model the
            # cache drops is freed.
            svc.model_for = lambda project_id: None

    # --- data, training, scoring ------------------------------------------------

    def examples(self, doc, ctx) -> List[dict]:
        return self.cw.document_records(doc, ctx.shape.layers, ctx.field_name, ctx.translation_field,
                                        ctx.entry_types)

    def _checkout(self) -> None:
        try:
            self.cw.cwomp_src(self.repo)
        except SystemExit as e:  # the command's way to say it, not a host's
            raise RuntimeError(str(e)) from None

    def train(self, examples, workdir: Path, ctx, log) -> Path:
        self.pin()
        self._checkout()
        trn, dev = self.cw.split_records(list(examples))
        log(f'{len(trn)} sentences to train on, {len(dev)} of them set aside for calibration.')
        work, staged = Path(workdir) / 'work', Path(workdir) / 'model'
        manifest = {'project_id': ctx.project_id, 'gloss_field': ctx.field_name,
                    'gloss_field_id': ctx.field_id, 'translation_field': ctx.translation_field}
        try:
            self.cw.train_model(work, staged, trn, dev, repo=self.repo, epochs=self.epochs,
                                device=self.inner_device, manifest=manifest, log=log)
        except SystemExit as e:  # a training script failed: the command's way to say it, not a host's
            raise RuntimeError(str(e)) from None
        shutil.rmtree(work, ignore_errors=True)
        return staged

    def load(self, artifact: Path):
        self.pin()
        self._checkout()
        return self.cw.CwompModel(Path(artifact), self.repo, device=self.inner_device)

    def score(self, artifact: Path, examples, log) -> dict:
        model = self.load(artifact)
        scores = self.cw.held_out_scores(model, list(examples))
        scores['words'] = sum(len(r['t'].split()) for r in examples)
        return scores
