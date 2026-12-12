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
"""

import hashlib
import importlib.util
import os
import shutil
from pathlib import Path
from typing import List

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
        g.add_argument('--cwomp-device', default=None, help='cuda | cpu | cuda:1 (default: auto)')
        g.add_argument('--cwomp-epochs', type=int, default=None,
                       help='Epochs for both stages (default: CWoMP\'s, 1000 under 100 sentences, else 100)')

    @classmethod
    def from_args(cls, args) -> 'CwompPlugin':
        return cls(getattr(args, 'cwomp_service', None), getattr(args, 'cwomp_repo', None),
                   getattr(args, 'cwomp_device', None), getattr(args, 'cwomp_epochs', None))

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
        svc.process_request(request_data, response_helper)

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
        self._checkout()
        trn, dev = self.cw.split_records(list(examples))
        log(f'{len(trn)} sentences to train on, {len(dev)} of them set aside for calibration.')
        work, staged = Path(workdir) / 'work', Path(workdir) / 'model'
        manifest = {'project_id': ctx.project_id, 'gloss_field': ctx.field_name,
                    'gloss_field_id': ctx.field_id, 'translation_field': ctx.translation_field}
        self.cw.train_model(work, staged, trn, dev, repo=self.repo, epochs=self.epochs, device=self.device,
                            manifest=manifest, log=log)
        shutil.rmtree(work, ignore_errors=True)
        return staged

    def load(self, artifact: Path):
        self._checkout()
        return self.cw.CwompModel(Path(artifact), self.repo, device=self.device)

    def score(self, artifact: Path, examples, log) -> dict:
        model = self.load(artifact)
        scores = self.cw.held_out_scores(model, list(examples))
        scores['words'] = sum(len(r['t'].split()) for r in examples)
        return scores
