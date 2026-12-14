"""The MMS plug-in: Meta's MMS 1B (``facebook/mms-1b-all``, a wav2vec 2.0
model with a CTC output layer) adapted to one project's transcriptions, for
its time-alignment layer.

The base model is not vendored. The first training downloads it once into
``<home>/base-models/mms-1b-all``, without MMS's per-language adapter files,
which no training reads. Its weights are licensed CC-BY-NC 4.0. Training and serving need torch, transformers,
safetensors and numpy, imported only when a model trains, scores or loads.

Adapters. MMS carries its own adapter mechanism: a small attention adapter
in every transformer layer, and an output layer per language. A training
loads the base with an output layer the size of the project's vocabulary,
initialises fresh adapter layers (``init_adapter_layers``), freezes the base
(``freeze_base_model``) and trains only the adapters and the output layer
(``_get_adapters``), the Hugging Face recipe for MMS. A model folder holds
those weights alone (``adapter.safetensors``, a few MB), the vocabulary
(``vocab.json``) and the manifest (``plaid-mms.json``), never the base.
The manifest records the base's name and a digest of its config, its
preprocessor config and its weights file's size, and a model refuses to load
on a base other than the one it was trained on.

Vocabulary: the characters (code points) of the training targets, sorted,
after three fixed entries: the CTC blank (index 0, also the padding),
unknown, and the word delimiter that stands for a space. Decoding is greedy
CTC: the most likely entry per frame, repeats collapsed, blanks dropped.

Training. A tenth of the train side, rounded up, is set aside as the
calibration set by CWoMP's rule and salt (``split.calibration_split``).
After each epoch the model transcribes the calibration set, and the epoch
with the lowest corpus character error rate is kept, held in memory and
written once at the end. Training stops after ``patience`` epochs without a
lower one, or at ``epochs``. The learning rate rises in a straight line
over the first ``warmup_epochs``. Every number is in ``[mms]``.

Serving. ``serve`` loads the base once per process and keeps each served
model's adapter weights on the CPU. One lock covers choosing a model and
transcribing with it: the chosen model's weights are copied into the base
(its output layer replaced when the vocabulary size differs), so requests
run one at a time across projects. The base is dropped when the last
adapter leaves (``SpeechHost``).

Every call into torch and transformers sits in ``TorchBackend`` and in
``MmsPlugin.train`` and ``_transcribe``. Everything else is tested without
them.
"""

import gc
import hashlib
import itertools
import importlib.util
import json
import random
import re
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from typing import Callable, Dict, List, Optional

from plaid_client import TASKS
from plaid_client.service import Refusal

from .. import settings
from ..home import DEFAULT_HOME, safe_id
from ..metrics import speech_scores
from ..recipe import library_version
from ..split import calibration_split
from ..tasks import SPEECH
from . import base_model
from . import speech as sp
from .cwomp import code_digest, require_named_gpu, visible_gpu_count
from .cwomp_model import CALIBRATION_SALT

BASE_MODEL = 'facebook/mms-1b-all'
LICENCE = 'CC-BY-NC 4.0, for non-commercial use'
#: What is fetched of it: not its per-language adapters, which no training reads.
DOWNLOAD_FILES = ('config.json', 'model.safetensors', 'preprocessor_config.json', 'tokenizer_config.json',
                  'vocab.json')
#: Where the operator puts the base model, under the home folder.
BASE_FOLDER = Path('base-models') / 'mms-1b-all'
#: What the base folder must hold for a training or a load.
BASE_FILES = ('config.json', 'preprocessor_config.json', 'model.safetensors')
#: The files whose bytes the base digest reads. The weights file is counted by its size.
DIGEST_FILES = ('config.json', 'preprocessor_config.json')
ADAPTER_FILE = 'adapter.safetensors'
VOCAB_FILE = 'vocab.json'
MANIFEST = 'plaid-mms.json'
LIBRARIES = ('torch', 'transformers', 'safetensors', 'numpy')
#: What a request gets when the server cannot decode recordings.
NO_FFMPEG = 'Speech-to-text cannot run now: the model server cannot read recordings. Its administrator can fix this.'

BLANK = '<blank>'
UNKNOWN = '<unk>'
DELIMITER = '<space>'
SPECIALS = (BLANK, UNKNOWN, DELIMITER)
BLANK_ID, UNKNOWN_ID, DELIMITER_ID = 0, 1, 2


# --- the vocabulary and CTC, plain Python ---------------------------------------------

def build_vocab(texts) -> List[str]:
    """The vocabulary of a training: the three fixed entries, then every
    character of ``texts`` but the space, sorted by code point."""
    chars = sorted({c for t in texts for c in t} - {' '})
    return list(SPECIALS) + chars


def encode(text: str, vocab: List[str]) -> List[int]:
    """A normalised text as vocabulary indices: a space is the delimiter, and
    a character the vocabulary lacks is unknown."""
    index = {c: i for i, c in enumerate(vocab) if i >= len(SPECIALS)}
    return [DELIMITER_ID if c == ' ' else index.get(c, UNKNOWN_ID) for c in text]


def ctc_greedy_decode(ids, vocab: List[str]) -> str:
    """The text of one segment's best index per frame: repeats collapsed,
    blanks and unknowns dropped, the delimiter a space, then normalised."""
    out, prev = [], None
    for i in ids:
        i = int(i)
        if i != prev:
            if i == DELIMITER_ID:
                out.append(' ')
            elif i >= len(SPECIALS) and i < len(vocab):
                out.append(vocab[i])
        prev = i
    return sp.normalise(''.join(out))


def pad_labels(sequences: List[List[int]]) -> List[List[int]]:
    """Label sequences padded to one length with -100, which the CTC loss ignores."""
    width = max((len(s) for s in sequences), default=0)
    return [list(s) + [-100] * (width - len(s)) for s in sequences]


# --- the base model and the manifest -----------------------------------------------------

def missing_base_files(folder: Path) -> List[str]:
    folder = Path(folder)
    return [f for f in BASE_FILES if not (folder / f).is_file()]


def base_digest(folder: Path) -> Optional[str]:
    """The first 16 hex digits of the SHA-256 of the base's config, its
    preprocessor config and its weights file's size. None when one is missing."""
    h = hashlib.sha256()
    try:
        for f in DIGEST_FILES:
            h.update((Path(folder) / f).read_bytes())
        h.update(str((Path(folder) / 'model.safetensors').stat().st_size).encode())
    except OSError:
        return None
    return h.hexdigest()[:16]


def base_mismatch(manifest: dict, folder: Path) -> Optional[str]:
    """Why a model cannot load on the base model in ``folder``, or None."""
    if manifest.get('base_model') != BASE_MODEL:
        return f'This model was trained on {manifest.get("base_model")}, not {BASE_MODEL}.'
    have = base_digest(folder)
    if have is None:
        return base_model.Missing(f'This model needs its base model, {BASE_MODEL}, in {folder}, and it is not there.')
    if have != manifest.get('base_digest'):
        return (f'This model was trained on another copy of {BASE_MODEL} than the one in {folder} '
                f'(digest {manifest.get("base_digest")}, here {have}). Train it again.')
    return None


def missing_libraries() -> List[str]:
    return [m for m in LIBRARIES if importlib.util.find_spec(m) is None]


def warmup_factor(step: int, warmup_steps: int) -> float:
    if warmup_steps <= 0:
        return 1.0
    return min(1.0, (step + 1) / warmup_steps)


def manifest_of(*, base: Optional[str], vocab: List[str], best_epoch, calibration_cer, epochs,
                device: str, trained: Optional[dict] = None) -> dict:
    """``trained``: the counts the training used, after the segments with no
    audio were left out (``trained_counts``)."""
    return {'base_model': BASE_MODEL, 'base_digest': base, 'vocab_size': len(vocab),
            'sample_rate': sp.SAMPLE_RATE, 'best_epoch': best_epoch, 'calibration_cer': calibration_cer,
            'device': device, 'epochs': epochs, 'trained': trained or {}}


def trained_counts(trn: List[dict], cal: List[dict], left_out: int, text_too_long: int = 0) -> dict:
    """The recipe's counts of what a training used, by their recipe keys:
    ``left_out`` segments had no audio or too little, and ``text_too_long``
    had more text than their audio has frames (``fits_ctc``)."""
    return {'trainSegments': len(trn), 'calibrationSegments': len(cal),
            'trainSeconds': round(sum(e['end'] - e['start'] for e in trn), 1), 'segmentsWithoutAudio': left_out,
            'segmentsTextTooLong': text_too_long}


def frame_count(samples: int, config: dict) -> int:
    """The frames the model makes of ``samples`` samples, by its
    convolutional front end (and its adapter's strides, when it has one), as
    transformers' ``_get_feat_extract_output_lengths`` counts them."""
    n = int(samples)
    for kernel, stride in zip(config['conv_kernel'], config['conv_stride']):
        n = (n - kernel) // stride + 1
    if config.get('add_adapter'):
        for _ in range(config.get('num_adapter_layers', 3)):
            n = (n - 1) // config.get('adapter_stride', 2) + 1
    return max(0, n)


def ctc_length(labels: List[int]) -> int:
    """The fewest frames CTC needs for ``labels``: one per label, and one
    more between two equal labels in a row, for the blank that parts them."""
    return len(labels) + sum(1 for a, b in zip(labels, labels[1:]) if a == b)


def fits_ctc(samples: int, text: str, vocab: List[str], config: dict) -> bool:
    """Whether a segment's audio has frames enough for its text. One that
    has not teaches nothing: its loss is infinite, which the training reads
    as zero (``ctc_zero_infinity``), so it is left out and counted."""
    return frame_count(samples, config) >= ctc_length(encode(text, vocab))


def ffmpeg_version(ffmpeg: str) -> Optional[str]:
    """The version ``ffmpeg -version`` gives, or None."""
    try:
        out = subprocess.run([ffmpeg, '-version'], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        return None
    words = (out.stdout or '').split()
    return words[2] if out.returncode == 0 and words[:2] == ['ffmpeg', 'version'] and len(words) > 2 else None


def read_model_files(artifact: Path) -> tuple:
    """-> (manifest, vocabulary) of a model folder."""
    artifact = Path(artifact)
    manifest = json.loads((artifact / MANIFEST).read_text(encoding='utf-8'))
    vocab = json.loads((artifact / VOCAB_FILE).read_text(encoding='utf-8'))
    if len(vocab) != manifest.get('vocab_size') or list(vocab[:len(SPECIALS)]) != list(SPECIALS):
        raise RuntimeError(f'{artifact}: its vocabulary does not match its manifest.')
    return manifest, vocab


def load_audio(examples: List[dict], folder: Path, client, decode_fn: Callable, log) -> Dict[str, object]:
    """Each example's samples by id: every document's recording downloaded
    once from core into ``folder``, its segments decoded, then deleted. A
    document whose recording cannot be downloaded or decoded is left out,
    with the reason logged: its examples have no entry."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    by_doc: Dict[str, List[dict]] = {}
    for e in examples:
        by_doc.setdefault(e['document_id'], []).append(e)
    out = {}
    skipped = 0
    for doc_id, exs in by_doc.items():
        path = folder / f'{safe_id(doc_id)}.media'
        heard = {}
        try:
            client.documents.get_media(doc_id, to_path=str(path))
            for e in exs:
                heard[e['id']] = decode_fn(str(path), e['start'], e['end'])
        except Exception as e:  # noqa: BLE001 - counted by the caller: training leaves it out, scoring fails
            skipped += 1
            log(f'The recording of document {doc_id} could not be read, so its {len(exs)} segments are left out: '
                f'{e}')
            continue
        finally:
            path.unlink(missing_ok=True)
        out.update(heard)
    log(f'Decoded {len(out)} segments from {len(by_doc) - skipped} recordings.')
    return out


def require_all_heard(examples: List[dict], audio: Dict[str, object]) -> None:
    """Raise, with a reason a maintainer can act on, unless every test
    segment in ``examples`` has its audio in ``audio`` (``load_audio``): a
    model is scored on its whole test set or fails, never on part of it or
    on nothing."""
    if not examples:
        raise RuntimeError('There are no test segments to score the model on.')
    missing = [e for e in examples if e['id'] not in audio]
    if missing:
        docs = len({e['document_id'] for e in missing})
        raise RuntimeError(f'The recordings of {docs} test document{"s" if docs != 1 else ""} could not be read, so '
                           f'the model was not scored. Check that their media files play, then train again.')


#: The fewest samples the model can hear at all: one frame of its
#: convolutional front end (25 ms at 16 kHz). Anything shorter is heard empty.
FEWEST_SAMPLES = 400


#: The fewest samples a training segment's audio may have (the shortest example's length).
def shortest_samples() -> int:
    return int(sp.SHORTEST_SEGMENT_S * sp.SAMPLE_RATE)


VERSION = f'mms+{code_digest(__file__, sp.__file__)}'


# --- serving: one base per process --------------------------------------------------------

class SpeechHost:
    """A serving process's one base model and the adapters it swaps in.

    The base is opened at the first attach and dropped when the last adapter
    leaves. Each attached adapter's weights stay on the CPU. One lock covers
    attaching, detaching, and putting an adapter's weights into the base
    then transcribing with it, so transcription runs one request at a time
    across projects.

    ``backend`` makes the library calls (``TorchBackend``), so that this
    bookkeeping is tested with a fake one: ``open_base() -> (model,
    extractor)``, ``read_adapter(path) -> weights`` and
    ``activate(model, weights)``."""

    def __init__(self, backend):
        self.backend = backend
        self.lock = threading.Lock()
        self.model = None
        self.extractor = None
        self.adapters: Dict[str, object] = {}
        self.active: Optional[str] = None

    def attach(self, name: str, path: Path) -> None:
        with self.lock:
            if name in self.adapters:
                return
            weights = self.backend.read_adapter(path)
            if self.model is None:
                self.model, self.extractor = self.backend.open_base()
            self.adapters[name] = weights

    def detach(self, name: str) -> None:
        with self.lock:
            if self.adapters.pop(name, None) is None:
                return
            if self.active == name:
                self.active = None
            if not self.adapters:
                # The last one: the base goes with it, given back at the
                # cache's next free_pending.
                self.model = self.extractor = self.active = None

    def run(self, name: str, fn: Callable):
        """``fn(model, extractor)`` with adapter ``name`` in the base, under the lock."""
        with self.lock:
            if name not in self.adapters:
                raise RuntimeError('This model was unloaded since the request started.')
            if self.active != name:
                # Nobody's until the copy is done: one that fails part-way
                # leaves the base as no adapter's.
                self.active = None
                self.backend.activate(self.model, self.adapters[name])
                self.active = name
            return fn(self.model, self.extractor)


#: Numbers each serving load's adapter name.
_LOADS = itertools.count(1)


def adapter_name(key: str) -> str:
    return 'run_' + re.sub(r'\W', '_', str(key))


class MmsModel:
    """A model of its own, loaded: for the trainer's scoring."""

    def __init__(self, model, extractor, vocab: List[str], manifest: dict, device: str):
        self.model = model
        self.extractor = extractor
        self.vocab = vocab
        self.manifest = manifest
        self.device = device


class MmsAdapter:
    """A model as ``serve`` holds it: an adapter on the process's base. It
    counts as nothing in the model cache, and its base once. Dropping it
    detaches the adapter."""
    cache_weight = 0

    def __init__(self, host: SpeechHost, name: str, vocab: List[str], manifest: dict, device: str):
        self.shares = host
        self.name = name
        self.vocab = vocab
        self.manifest = manifest
        self.device = device

    def close(self) -> None:
        self.shares.detach(self.name)


class TorchBackend:
    """``SpeechHost``'s library calls."""

    def __init__(self, plugin: 'MmsPlugin'):
        self.plugin = plugin

    def open_base(self):
        model, extractor = self.plugin._open_base(None)
        model.to(self.plugin._device_name())
        model.eval()
        return model, extractor

    def read_adapter(self, path):
        from safetensors.torch import load_file
        return load_file(str(Path(path) / ADAPTER_FILE), device='cpu')

    def activate(self, model, weights):
        import torch
        size = weights['lm_head.weight'].shape[0]
        if model.lm_head.out_features != size:
            device = model.lm_head.weight.device
            model.lm_head = torch.nn.Linear(model.lm_head.in_features, size).to(device)
            model.config.vocab_size = size
        _load_adapter_weights(model, weights)


def _load_adapter_weights(model, weights) -> None:
    """Copy adapter weights into a model. The file must hold exactly the
    model's adapter weights (``_get_adapters``, the keys a training saves):
    one missing would leave the base's own, or on a served base another
    project's, in place without a word."""
    expected, given = set(model._get_adapters()), set(weights)
    if given != expected:
        missing, extra = sorted(expected - given), sorted(given - expected)
        raise RuntimeError(f'The adapter file does not hold the model\'s adapter weights (missing: {missing[:5]}, '
                           f'unexpected: {extra[:5]}).')
    model.load_state_dict(weights, strict=False)


class MmsPlugin:
    name = 'mms'
    task = SPEECH
    examples_version = '1'
    training_version = '1'
    display_name = 'MMS'
    decodes_audio = True
    # The archival publication, never the preprint.
    about = {'name': 'MMS',
             'description': 'Adapts Meta\'s MMS speech recognition model (1B parameters) to the project\'s '
                            'transcribed segments, training small adapter layers and an output layer for the '
                            'project\'s own characters. The model\'s weights are licensed CC-BY-NC 4.0, for '
                            'non-commercial use only.',
             'licence': 'CC-BY-NC 4.0',
             'citation': 'Pratap et al. 2024. Scaling speech technology to 1,000+ languages. Journal of '
                         'Machine Learning Research 25(97).',
             'url': 'https://jmlr.org/papers/v25/23-1318.html'}
    tasks = [TASKS.TRANSCRIBE]
    version = VERSION

    def __init__(self, home=None, device: Optional[str] = None):
        self.home = Path(home).expanduser() if home else DEFAULT_HOME
        self.device = device
        #: The client scoring downloads recordings with (``bind_client``).
        self.client = None
        self._host: Optional[SpeechHost] = None
        #: The last ``score``'s held-out audio, by its segments, for the next
        #: ``score`` of the same set (the incumbent's), until ``forget_scored``.
        self._scored: Optional[tuple] = None

    @classmethod
    def add_arguments(cls, parser) -> None:
        g = parser.add_argument_group('MMS plug-in')
        g.add_argument('--mms-device', default=None,
                       help='Where MMS trains and transcribes: cpu, cuda or cuda:N (default: cuda when a GPU '
                            'is visible, else cpu)')

    @classmethod
    def from_args(cls, args) -> 'MmsPlugin':
        return cls(getattr(args, 'home', None), getattr(args, 'mms_device', None))

    def bind_client(self, client) -> None:
        """The trainer's client, which ``score`` downloads recordings with."""
        self.client = client

    @property
    def base_folder(self) -> Path:
        return self.home / BASE_FOLDER

    # --- checks -------------------------------------------------------------------

    def check_installed(self) -> None:
        missing = missing_libraries()
        if missing:
            raise SystemExit(f'MMS needs torch, transformers, safetensors and numpy, which this Python lacks '
                             f'({", ".join(missing)}). Run plaid-models with a Python that has them.')

    def preflight(self) -> None:
        try:
            require_named_gpu('--mms-device', self.device)
        except RuntimeError as e:
            raise SystemExit(str(e)) from None
        problem = sp.ffmpeg_problem(settings.current().ffmpeg)
        if problem:
            raise SystemExit(problem)
        if missing_base_files(self.base_folder):
            base_model.download(BASE_MODEL, self.base_folder, LICENCE, DOWNLOAD_FILES)
        missing = missing_base_files(self.base_folder)
        if missing:
            raise SystemExit(f'MMS\'s base model is not in {self.base_folder} (missing: {", ".join(missing)}).')

    def can_train(self, examples) -> bool:
        """At least two segments: one to train on and one to calibrate on."""
        return len(list(examples)) >= 2

    # --- data -----------------------------------------------------------------------

    def parameters(self) -> List[dict]:
        return sp.parameters()

    def examples(self, doc, ctx) -> List[dict]:
        return sp.speech_examples(doc, ctx)

    def _device_name(self) -> str:
        if self.device:
            return self.device
        require_named_gpu('--mms-device', self.device)
        return 'cuda' if visible_gpu_count() > 0 else 'cpu'

    def recipe(self, examples) -> List[tuple]:
        s = settings.current().mms
        examples = list(examples)
        trn, cal = calibration_split(examples, s.calibration_share, CALIBRATION_SALT)
        rows = [('model', 'baseModel', BASE_MODEL),
                ('model', 'baseModelDigest', base_digest(self.base_folder)),
                ('model', 'method', 'MMS adapters and output layer'),
                ('model', 'vocabularySize', len(build_vocab(e['text'] for e in examples))),
                ('model', 'trainSegments', len(trn)),
                ('model', 'calibrationSegments', len(cal)),
                ('model', 'calibrationSalt', CALIBRATION_SALT),
                ('model', 'trainSeconds', round(sum(e['end'] - e['start'] for e in trn), 1)),
                ('model', 'sampleRate', sp.SAMPLE_RATE),
                ('training', 'learningRate', s.learning_rate),
                ('training', 'warmupEpochs', s.warmup_epochs),
                ('training', 'optimizer', 'AdamW'),
                ('training', 'gradientClipping', 1.0),
                ('training', 'seed', 0),
                ('training', 'bestEpochBy', 'calibration CER'),
                ('environment', 'device', self._device_name())]
        rows += [('libraries', n, library_version(n))
                 for n in ('torch', 'transformers', 'safetensors', 'numpy', 'huggingface-hub')]
        rows += [('libraries', 'ffmpeg', ffmpeg_version(settings.current().ffmpeg))]
        return rows

    def _decode(self, path, start, end):
        return sp.decode(path, start, end)

    def _work_folder(self) -> Path:
        folder = self.home / 'work'
        folder.mkdir(parents=True, exist_ok=True)
        return folder

    # --- the model ----------------------------------------------------------------------

    def _open_base(self, vocab_size: Optional[int]):
        """The base model and its feature extractor, from the home. With a
        ``vocab_size``, its output layer is made new at that size."""
        from transformers import Wav2Vec2FeatureExtractor, Wav2Vec2ForCTC
        folder = str(self.base_folder)
        extractor = Wav2Vec2FeatureExtractor.from_pretrained(folder, local_files_only=True)
        kwargs = dict(local_files_only=True, attention_dropout=0.0, hidden_dropout=0.0, feat_proj_dropout=0.0,
                      layerdrop=0.0, ctc_loss_reduction='mean', ctc_zero_infinity=True, pad_token_id=BLANK_ID)
        if vocab_size is not None:
            kwargs.update(vocab_size=vocab_size, ignore_mismatched_sizes=True)
        model = Wav2Vec2ForCTC.from_pretrained(folder, **kwargs)
        return model, extractor

    @staticmethod
    def _transcribe(model, extractor, arrays, vocab: List[str], device: str, batch_size: int) -> List[str]:
        """Greedy CTC transcriptions of ``arrays`` (16 kHz float samples). An
        array too short for the model's first layers (``FEWEST_SAMPLES``) is
        transcribed as ''."""
        import numpy as np
        import torch
        out = [''] * len(arrays)
        todo = [i for i, a in enumerate(arrays) if a is not None and len(a) >= FEWEST_SAMPLES]
        model.eval()
        with torch.no_grad():
            for start in range(0, len(todo), batch_size):
                chunk = todo[start:start + batch_size]
                enc = extractor([np.asarray(arrays[i], dtype=np.float32) for i in chunk],
                                sampling_rate=sp.SAMPLE_RATE, padding=True, return_attention_mask=True,
                                return_tensors='pt')
                mask = enc['attention_mask'].to(device)
                logits = model(enc['input_values'].to(device), attention_mask=mask).logits
                frames = model._get_feat_extract_output_lengths(mask.sum(-1)).tolist()
                best = torch.argmax(logits, dim=-1).cpu().tolist()
                for i, row, n in zip(chunk, best, frames):
                    out[i] = ctc_greedy_decode(row[:int(n)], vocab)
        return out

    def train(self, examples, workdir: Path, ctx, log) -> Path:
        import numpy as np
        import torch
        from safetensors.torch import save_file
        s = settings.current().mms
        examples = list(examples)
        vocab = build_vocab(e['text'] for e in examples)
        audio = load_audio(examples, Path(workdir) / 'media', ctx.client, self._decode, log)
        usable = [e for e in examples if len(audio.get(e['id']) or ()) >= shortest_samples()]
        if len(usable) < len(examples):
            log(f'{len(examples) - len(usable)} segments have no audio or under {sp.SHORTEST_SEGMENT_S} s of it, '
                'and are left out.')
        config = json.loads((self.base_folder / 'config.json').read_text(encoding='utf-8'))
        fitting = [e for e in usable if fits_ctc(len(audio[e['id']]), e['text'], vocab, config)]
        if len(fitting) < len(usable):
            log(f'{len(usable) - len(fitting)} segments have more text than their audio can hold, and are left out.')
        too_long, usable = len(usable) - len(fitting), fitting
        if len(usable) < 2:
            raise RuntimeError('Fewer than two segments have audio enough for their text in their recordings: '
                               'nothing to train and calibrate on.')
        trn, cal = calibration_split(usable, s.calibration_share, CALIBRATION_SALT)
        device = self._device_name()
        log(f'{len(trn)} segments to train on, {len(cal)} set aside for calibration, {len(vocab)} vocabulary '
            f'entries, on {device}.')
        torch.manual_seed(0)
        rng = random.Random(0)
        model, extractor = self._open_base(len(vocab))
        model.init_adapter_layers()
        model.freeze_base_model()
        adapters = model._get_adapters()
        for p in adapters.values():
            p.requires_grad = True
        model.to(device)
        trained = [p for p in model.parameters() if p.requires_grad]
        optimizer = torch.optim.AdamW(trained, lr=s.learning_rate)
        steps_per_epoch = -(-len(trn) // s.batch_size)
        warmup = round(s.warmup_epochs * steps_per_epoch)
        scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lambda step: warmup_factor(step, warmup))
        bf16 = device.startswith('cuda') and torch.cuda.is_bf16_supported()
        cal_audio = [audio[e['id']] for e in cal]
        cal_texts = [e['text'] for e in cal]
        best, best_epoch, best_state, waited, epochs = None, None, None, 0, []
        loss = enc = labels = None
        order = list(trn)
        for epoch in range(1, s.epochs + 1):
            model.train()
            rng.shuffle(order)
            loss_sum = 0.0
            for start in range(0, len(order), s.batch_size):
                batch = order[start:start + s.batch_size]
                enc = extractor([np.asarray(audio[e['id']], dtype=np.float32) for e in batch],
                                sampling_rate=sp.SAMPLE_RATE, padding=True, return_attention_mask=True,
                                return_tensors='pt')
                labels = torch.tensor(pad_labels([encode(e['text'], vocab) for e in batch]), dtype=torch.long)
                with torch.autocast('cuda', dtype=torch.bfloat16, enabled=bf16):
                    loss = model(enc['input_values'].to(device), attention_mask=enc['attention_mask'].to(device),
                                 labels=labels.to(device)).loss
                loss.backward()
                torch.nn.utils.clip_grad_norm_(trained, 1.0)
                optimizer.step()
                scheduler.step()
                optimizer.zero_grad()
                loss_sum += loss.item() * len(batch)
            heard = self._transcribe(model, extractor, cal_audio, vocab, device, s.batch_size)
            cer = speech_scores(zip(heard, cal_texts))['cer']
            epochs.append({'epoch': epoch, 'loss': loss_sum / max(1, len(order)), 'calibrationCer': cer})
            log(f'Epoch {epoch}: loss {epochs[-1]["loss"]:.4f}, calibration CER {cer:.4f}.')
            if best is None or cer < best:
                best, best_epoch, waited = cer, epoch, 0
                best_state = {k: v.detach().to('cpu', copy=True).contiguous()
                              for k, v in model._get_adapters().items()}
            else:
                waited += 1
                if waited >= s.patience:
                    log(f'No lower calibration CER in {waited} epochs: stopped.')
                    break
        staged = Path(workdir) / 'model'
        staged.mkdir(parents=True, exist_ok=True)
        # The adapters and the output layer alone, never the base.
        save_file(best_state, str(staged / ADAPTER_FILE), metadata={'format': 'pt'})
        (staged / VOCAB_FILE).write_text(json.dumps(vocab, ensure_ascii=False), encoding='utf-8')
        (staged / MANIFEST).write_text(json.dumps(manifest_of(
            base=base_digest(self.base_folder), vocab=vocab, best_epoch=best_epoch, calibration_cer=best,
            epochs=epochs, device=device,
            trained=trained_counts(trn, cal, len(examples) - len(usable) - too_long, too_long)), indent=1),
            encoding='utf-8')
        log(f'Kept epoch {best_epoch}, calibration CER {best:.4f}.')
        del loss, enc, labels, model, optimizer, scheduler, trained, adapters, best_state, audio
        gc.collect()
        if device.startswith('cuda'):
            torch.cuda.empty_cache()
        return staged

    @staticmethod
    def trained_recipe(artifact: Path) -> List[tuple]:
        """The recipe rows of what the training in ``artifact`` used, in place
        of the counts ``recipe`` gave before any audio was decoded."""
        manifest = json.loads((Path(artifact) / MANIFEST).read_text(encoding='utf-8'))
        return [('model', k, v) for k, v in (manifest.get('trained') or {}).items()]

    def _model_files(self, artifact: Path) -> tuple:
        """-> (manifest, vocabulary), after the refusal of another base model."""
        manifest, vocab = read_model_files(artifact)
        problem = base_mismatch(manifest, self.base_folder)
        if problem:
            raise base_model.refuse_other_base('MMS', problem)
        return manifest, vocab

    def load(self, artifact: Path) -> MmsModel:
        """A model of its own, the adapter's weights in a fresh base: for the trainer's scoring."""
        artifact = Path(artifact)
        manifest, vocab = self._model_files(artifact)
        from safetensors.torch import load_file
        model, extractor = self._open_base(len(vocab))
        _load_adapter_weights(model, load_file(str(artifact / ADAPTER_FILE), device='cpu'))
        device = self._device_name()
        model.to(device)
        model.eval()
        return MmsModel(model, extractor, vocab, manifest, device)

    def load_for_serving(self, artifact: Path, key: str) -> MmsAdapter:
        """The model as ``serve`` holds it: its adapter's weights beside the
        process's one base model, under the name of its run."""
        problem = sp.ffmpeg_problem(settings.current().ffmpeg)
        if problem:
            # Its path is for the server's log, not for whoever asked.
            print(f'MMS: {problem}', file=sys.stderr, flush=True)
            raise Refusal(NO_FFMPEG)
        manifest, vocab = self._model_files(artifact)
        if self._host is None:
            self._host = SpeechHost(TorchBackend(self))
        # A name of its own per load: the cache closes a dropped copy after
        # it lets go of its lock, and that late close must not detach a copy
        # of the same run a request loaded meanwhile.
        name = adapter_name(f'{key}-{next(_LOADS)}')
        self._host.attach(name, Path(artifact))
        return MmsAdapter(self._host, name, vocab, manifest, self._device_name())

    def predict(self, model, clips) -> List[str]:
        arrays = [c.samples for c in clips]
        size = settings.current().mms.batch_size
        if isinstance(model, MmsAdapter):
            return model.shares.run(model.name, lambda m, ex: self._transcribe(m, ex, arrays, model.vocab,
                                                                              model.device, size))
        return self._transcribe(model.model, model.extractor, arrays, model.vocab, model.device, size)

    def score(self, artifact: Path, examples, log) -> dict:
        examples = list(examples)
        if self.client is None:
            raise RuntimeError('MMS scores on recordings it downloads, and was given no client.')
        key = tuple((e['id'], e['document_id'], e['start'], e['end']) for e in examples)
        if self._scored is not None and self._scored[0] == key:
            audio = self._scored[1]
        else:
            self._scored = None
            with tempfile.TemporaryDirectory(prefix='mms-score-', dir=self._work_folder()) as folder:
                audio = load_audio(examples, Path(folder), self.client, self._decode, log)
            self._scored = (key, audio)
        # Every test segment is scored or none is: a score over the segments
        # that happened to download is not comparable with another model's,
        # nor with the count of test segments the page shows. One past its
        # recording's end is scored, as heard empty.
        require_all_heard(examples, audio)
        model = self.load(artifact)
        clips = [sp.Clip(e['start'], e['end'], audio[e['id']]) for e in examples]
        return sp.score(examples, self.predict(model, clips))

    def forget_scored(self) -> None:
        self._scored = None

    def handle(self, model, request_data, response_helper, ctx) -> None:
        sp.transcribe_request(ctx.client, ctx, request_data, response_helper,
                              transcribe=lambda clips: self.predict(model, clips), decodes_audio=True,
                              version=self.version, model=f'{BASE_MODEL} with adapters ({self.version})',
                              label='MMS transcription')
