"""The CWoMP plug-in. The model code is in ``cwomp_model.py``, and the part
of CWoMP's own code it runs is vendored, unmodified, in ``cwomp_vendor/``
(see its NOTICE). This file holds what the host asks of a plug-in (its
options, its parameters, training, scoring, loading and requests) and the
one GPU.

CWoMP needs torch, sentence-transformers, Hydra and the rest of the
``cwomp`` extra (``pip install 'larc-plaid-models[cwomp]'``). Training runs
the vendored scripts with the Python plaid-models runs under, and scoring,
calibration and serving import torch in this process. Without the extra,
``train`` and ``serve`` stop at once and say so (``check_installed``).

One GPU: ``--cwomp-device`` names it. Every training script CWoMP starts
sees that GPU alone (``CUDA_VISIBLE_DEVICES`` in the script's environment),
since CWoMP's training spreads over every GPU it can see, and CWoMP's work
in this process (calibration, scoring, serving) runs on it by its torch
name. The process's own ``CUDA_VISIBLE_DEVICES`` is never changed, so the
other plug-ins' devices (``--nllb-device``, ``--mms-device``) are their own.
With more than one GPU visible and none named, it refuses rather than take
them all.

GPU numbers. Unless the caller set ``CUDA_VISIBLE_DEVICES`` or
``CUDA_DEVICE_ORDER``, ``cli.main`` sets ``CUDA_DEVICE_ORDER`` to
``PCI_BUS_ID`` before anything else (``number_gpus_as_nvidia_smi``), so that
``cuda:1`` names the GPU ``nvidia-smi`` numbers 1 for every plug-in alike.
NLLB and MMS refuse to start with more than one GPU visible and their own
device option unset (``require_named_gpu``), as CWoMP does.
"""

import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import List, Optional, Tuple

from plaid_client import TASKS, Param

from ..recipe import library_version
from . import base_model
from . import cwomp_model as cw
from .adapters import AdapterHost, _LOADS, adapter_name

#: CWoMP's own code, where its training scripts and the model expect to
#: find it: ``src/`` and ``config/``.
VENDORED = Path(__file__).resolve().parent / 'cwomp_vendor'

#: What the vendored code and the model import beyond plaid-client: the
#: ``cwomp`` extra's modules (tensorboard because the training scripts
#: import ``torch.utils.tensorboard``, datasets and accelerate because the
#: retrieval script trains with ``SentenceTransformer.fit``, peft for the
#: encoder's LoRA adapter).
LIBRARIES = ('torch', 'sentence_transformers', 'hydra', 'omegaconf', 'tqdm', 'tensorboard', 'numpy',
             'datasets', 'accelerate', 'peft')


def code_digest(*paths) -> str:
    """The first 8 hex digits of the SHA-256 of these files, line endings
    read as the repository stores them."""
    h = hashlib.sha256()
    for p in paths:
        h.update(Path(p).read_bytes().replace(b'\r\n', b'\n'))
    return h.hexdigest()[:8]


#: Recorded with every run and declared by every channel: CWoMP's commit and
#: the plug-in's own code, this file, the model's and the encoder's LoRA script.
VERSION = f'cwomp@{cw.CWOMP_COMMIT}+{code_digest(__file__, cw.__file__, cw.LORA_SOURCE)}'


def device_visibility(device: Optional[str]) -> Tuple[Optional[str], Optional[str]]:
    """``--cwomp-device`` as (what ``CUDA_VISIBLE_DEVICES`` is set to for
    CWoMP's training scripts, the device they see it as). One GPU only:
    ``cuda:1`` or ``1`` (an index as ``nvidia-smi`` lists them), or a UUID
    such as ``GPU-5c1f...`` (``nvidia-smi -L``), each seen by a script as
    ``cuda:0``. ``cpu`` hides every GPU. None is (None, None): nothing is
    pinned."""
    if device is None or str(device).strip() == '':
        return None, None
    d = str(device).strip()
    if d == 'cpu':
        return '', 'cpu'
    name = d[len('cuda:'):] if d.startswith('cuda:') else d
    if name.isdigit() or name.startswith(('GPU-', 'MIG-')):
        return name, 'cuda:0'
    raise ValueError(f'--cwomp-device {d}: name one GPU, as cuda:1, 1 or a GPU UUID (nvidia-smi -L), or cpu.')


def number_gpus_as_nvidia_smi() -> None:
    """Make ``cuda:N`` in this process, and in every process it starts, the
    GPU ``nvidia-smi`` numbers N, unless the caller set
    ``CUDA_VISIBLE_DEVICES`` (whose indices keep the order they were meant
    in) or ``CUDA_DEVICE_ORDER``. ``cli.main`` calls it first, before
    anything can start CUDA, which reads the order once."""
    if 'CUDA_VISIBLE_DEVICES' in os.environ or 'CUDA_DEVICE_ORDER' in os.environ:
        return
    os.environ['CUDA_DEVICE_ORDER'] = 'PCI_BUS_ID'


def require_named_gpu(option: str, device: Optional[str]) -> None:
    """Refuse, when ``option`` (``--nllb-device``, ``--mms-device``) names no
    device and more than one GPU is visible: nothing picks a GPU on its own."""
    if not device and visible_gpu_count() > 1:
        raise RuntimeError(f'More than one GPU is visible and no {option} names one. Name one, as {option} cuda:0, '
                           'or cpu.')


def gpu_index(uuid: str) -> Optional[int]:
    """The index ``nvidia-smi -L`` lists a GPU's UUID at, or None."""
    try:
        out = subprocess.run(['nvidia-smi', '-L'], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        return None
    for line in out.stdout.splitlines() if out.returncode == 0 else []:
        head, _, rest = line.partition(':')
        if head.startswith('GPU ') and head[4:].strip().isdigit() and f'(UUID: {uuid})' in rest:
            return int(head[4:])
    return None


def process_device(device: Optional[str], visible: Optional[str], caller: Optional[str]) -> Optional[str]:
    """The torch device CWoMP's work in this process runs on, for
    ``--cwomp-device`` ``device`` (``visible`` as ``device_visibility``
    reads it) in a process whose caller set ``CUDA_VISIBLE_DEVICES`` to
    ``caller`` (or None). The caller's one GPU is ``cuda:0``. Otherwise an
    index is itself and a UUID the index ``nvidia-smi -L`` lists it at, both
    in nvidia-smi's numbering (``number_gpus_as_nvidia_smi``)."""
    if visible is None:
        return None
    if visible == '':
        return 'cpu'
    if caller is not None:
        return 'cuda:0'
    if visible.isdigit():
        return f'cuda:{visible}'
    index = gpu_index(visible) if os.environ.get('CUDA_DEVICE_ORDER', 'PCI_BUS_ID') == 'PCI_BUS_ID' else None
    if index is None:
        raise RuntimeError(f'--cwomp-device {device}: nvidia-smi -L lists no GPU with that UUID here. Name it by '
                           'its index, or set CUDA_VISIBLE_DEVICES to the same UUID.')
    return f'cuda:{index}'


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

def missing_libraries() -> List[str]:
    """The extra's modules this Python cannot import, found without importing
    any, so nothing starts CUDA before the GPU is pinned."""
    return [m for m in LIBRARIES if importlib.util.find_spec(m) is None]


class CwompPlugin:
    name = 'cwomp'
    # 3: a morpheme form a person emptied is no analysis, never the word.
    examples_version = '3'
    # 2: the calibration set apart from the held-out one (round 2026-12-13).
    # 3: the encoder trained as a LoRA adapter.
    # 4: the adapter on the feed-forward layers as well as attention.
    # A model records a digest of the LaBSE it was trained on and loads on no
    # other. Models trained before it records one got theirs by a one-off
    # backfill (round 2026-12-14), not by training again.
    training_version = '4'
    display_name = 'CWoMP'
    # The archival publication, never the preprint, where there is one.
    about = {'name': 'CWoMP',
             'description': 'Learns a lexicon of morphemes from the project\'s analyses, and for each word '
                            'retrieves its morphemes and their glosses from that lexicon, with a confidence '
                            'for each. It trains a LoRA adapter on the LaBSE sentence encoder.',
             'citation': 'Morris Alper, Enora Rice, Bhargav Shandilya, Alexis Palmer and Lori Levin. 2026. '
                         'CWoMP: Morpheme Representation Learning for Interlinear Glossing. EMNLP 2026.',
             'url': 'https://aclanthology.org/2026.emnlp-main.675/'}
    tasks = [TASKS.ANALYZE]
    version = VERSION

    def __init__(self, device=None, epochs=None):
        #: Where CWoMP's code is, the vendored copy: ``train_model`` copies
        #: its ``src/`` and ``config/``, and ``CwompModel`` imports from ``src/``.
        self.repo = VENDORED
        #: The one LaBSE ``serve`` encodes with and the models' adapters on it,
        #: made at its first load.
        self._encoders: Optional[AdapterHost] = None
        self.device = device
        #: What the caller's environment already limits CUDA to, if anything.
        #: A named device may narrow it (cpu) or repeat it, never widen it.
        self.caller_visible = os.environ.get('CUDA_VISIBLE_DEVICES')
        try:
            #: What the training scripts' CUDA_VISIBLE_DEVICES is.
            self.visible, _ = device_visibility(device)
        except ValueError as e:
            raise SystemExit(str(e)) from None
        #: The torch device of CWoMP's work in this process, set by ``pin``.
        self.inner_device: Optional[str] = 'cpu' if self.visible == '' else None
        self.epochs = epochs
        self._analyzer = None

    @classmethod
    def add_arguments(cls, parser) -> None:
        g = parser.add_argument_group('CWoMP plug-in')
        g.add_argument('--cwomp-device', default=None,
                       help='The one GPU to use: cuda:1, 1 or a GPU UUID (nvidia-smi -L), or cpu. Required '
                            'when more than one GPU is visible')
        g.add_argument('--cwomp-epochs', type=int, default=None,
                       help='Epochs for both stages (default: settings.toml\'s [cwomp] epochs and retrieval_epochs, or small_corpus_epochs '
                            'under small_corpus_sentences)')

    @classmethod
    def from_args(cls, args) -> 'CwompPlugin':
        return cls(getattr(args, 'cwomp_device', None), getattr(args, 'cwomp_epochs', None))

    # --- the libraries ----------------------------------------------------------

    def check_installed(self) -> None:
        """What ``train`` and ``serve`` check first: one plain line when the
        ``cwomp`` extra is not installed in this Python."""
        missing = missing_libraries()
        if missing:
            raise SystemExit(f'CWoMP needs the plaid-models[cwomp] extra, which this Python lacks '
                             f'({", ".join(missing)}). Install it: pip install \'larc-plaid-models[cwomp]\', '
                             'or pip install -e \'plaid-models[cwomp]\' in a Plaid checkout.')

    # --- the one GPU -----------------------------------------------------------

    def pin(self) -> None:
        """Check the named device, and find the torch device CWoMP's work in
        this process runs on (``inner_device``). The training scripts see it
        alone (``train``): they wrap their model in DataParallel over every
        visible GPU, whatever device they are told. The process's own
        ``CUDA_VISIBLE_DEVICES`` is left as it is, for the other plug-ins.
        Refuses when no device is named and more than one GPU is visible.
        Run before torch first touches CUDA."""
        if self.visible is None:
            if visible_gpu_count() > 1:
                raise RuntimeError(SPREAD_REFUSAL)
            return
        caller = self.caller_visible
        if caller is not None and self.visible != '' and caller.strip() != self.visible:
            raise RuntimeError(f'CUDA_VISIBLE_DEVICES is already "{caller}" here, and --cwomp-device '
                               f'{self.device} names another GPU. Unset it, or name the same GPU.')
        self.inner_device = process_device(self.device, self.visible, caller)

    def preflight(self) -> None:
        """What the commands check before a pass or a server starts."""
        try:
            self.pin()
        except RuntimeError as e:
            raise SystemExit(str(e)) from None

    # --- requests -------------------------------------------------------------

    @property
    def analyzer(self) -> cw.CwompAnalyzer:
        if self._analyzer is None:
            self._analyzer = cw.CwompAnalyzer()
        return self._analyzer

    def parameters(self) -> List[dict]:
        return [
            Param.field('translation_field', 'Translation field', 'Sentence', role='translation',
                        description='The sentence-scope field holding the free translation.'),
            Param.boolean('overwrite', 'Overwrite human-edited annotations', default=False,
                          description='Also replace copied analyses and ones a person made or verified.'),
        ]

    def handle(self, model, request_data, response_helper, ctx) -> None:
        a = self.analyzer
        a.client = ctx.client
        a.service_id = ctx.service_id
        a.process(model, request_data, response_helper)

    # --- data, training, scoring ------------------------------------------------

    def examples(self, doc, ctx) -> List[dict]:
        return cw.document_records(doc, ctx.shape.layers, ctx.field_name, ctx.translation_field,
                                   ctx.entry_types)

    def recipe(self, examples) -> List[tuple]:
        """The training's own rows (``plaid_models.recipe``): CWoMP's commit,
        the calibration split, each stage's config as its script resolves it,
        the device kind and the library versions, all read from what
        ``train`` passes, none retyped."""
        trn, dev = cw.split_records(list(examples))
        epochs = cw.training_epochs(len(trn), self.epochs)
        overrides = cw.stage_overrides(epochs, cw.retrieval_epochs(len(trn), self.epochs))
        gpu = self.inner_device != 'cpu' and (self.inner_device is not None or machine_gpu_count() > 0)
        base = cw.base_record()
        rows = [('model', 'cwompCommit', cw.CWOMP_COMMIT),
                ('model', 'baseModel', base['base_model']),
                ('model', 'baseModelDigest', base['base_digest']),
                ('model', 'trainSentences', len(trn)),
                ('model', 'calibrationSentences', len(dev)),
                ('model', 'calibrationSalt', cw.CALIBRATION_SALT),
                ('model', 'epochsFromCommandLine', self.epochs)]
        for stage in cw.STAGES:
            config = cw.resolved_stage_config(self.repo, stage, overrides[stage])
            rows += [(f'stage.{stage}', k, v) for k, v in sorted(config.items())]
        rows += [('environment', 'device', 'gpu' if gpu else 'cpu')]
        rows += [('libraries', name, library_version(name))
                 for name in ('torch', 'sentence-transformers', 'transformers', 'peft', 'hydra-core', 'numpy',
                              'huggingface-hub')]
        return rows

    @staticmethod
    def trained_recipe(artifact: Path) -> List[tuple]:
        """The digest of the LaBSE the training in ``artifact`` recorded, in
        place of the one ``recipe`` read before it ran."""
        manifest = json.loads((Path(artifact) / 'model.json').read_text(encoding='utf-8'))
        return [('model', 'baseModelDigest', manifest.get('base_digest'))]

    def can_train(self, examples) -> bool:
        """Whether the calibration set ``train`` carves gives CWoMP's own
        training a word to evaluate. Without one its retrieval evaluator
        crashes at the end of the first epoch (``cw.dev_has_queries``)."""
        return cw.dev_has_queries(*cw.split_records(list(examples)))

    def train(self, examples, workdir: Path, ctx, log) -> Path:
        self.pin()
        trn, dev = cw.split_records(list(examples))
        log(f'{len(trn)} sentences to train on, {len(dev)} of them set aside for calibration.')
        work, staged = Path(workdir) / 'work', Path(workdir) / 'model'
        manifest = {'project_id': ctx.project_id, 'gloss_field': ctx.field_name,
                    'gloss_field_id': ctx.field_id, 'translation_field': ctx.translation_field}
        cw.train_model(work, staged, trn, dev, repo=self.repo, epochs=self.epochs,
                       device=self.inner_device, manifest=manifest, log=log, gpus=self.visible)
        shutil.rmtree(work, ignore_errors=True)
        return staged

    @staticmethod
    def check_base(artifact: Path) -> None:
        """Refuse a model trained on another copy of LaBSE than the one here,
        or one that records none, before anything loads."""
        manifest = json.loads((Path(artifact) / 'model.json').read_text(encoding='utf-8'))
        problem = cw.base_mismatch(manifest)
        if problem:
            raise base_model.refuse_other_base('CWoMP', problem)

    def load(self, artifact: Path):
        self.pin()
        self.check_base(artifact)
        return cw.CwompModel(Path(artifact), self.repo, device=self.inner_device)

    def load_for_serving(self, artifact: Path, key: str):
        """The model as ``serve`` holds it: its encoder's adapter attached to
        the process's one LaBSE, under the name of its run, so the base is in
        memory once however many projects have a model."""
        self.pin()
        artifact = Path(artifact)
        self.check_base(artifact)
        encoder = artifact / 'encoder'
        if self._encoders is None:
            self._encoders = AdapterHost(cw.EncoderBackend(self.inner_device))
        # A name of its own per load, as NLLB's: a dropped copy's late close
        # must not detach a copy of the same run loaded meanwhile.
        name = adapter_name(f'{key}-{next(_LOADS)}')
        self._encoders.attach(name, encoder)
        try:
            return cw.CwompModel(artifact, self.repo, device=self.inner_device, shared=(self._encoders, name))
        except BaseException:
            self._encoders.detach(name)
            raise

    def score(self, artifact: Path, examples, log) -> dict:
        model = self.load(artifact)
        return cw.held_out_scores(model, list(examples))
