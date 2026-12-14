"""The operator's settings: every fixed number of the trainer, with its
default here, overridable in one optional file, ``<home>/settings.toml``.

The file may set any of the keys below, each at most once, and the
``[cwomp]``, ``[nllb]`` and ``[mms]`` tables hold those plug-ins'. A key it leaves out keeps its default, and
a missing file keeps them all. An unknown key or table, a value of the wrong
type, or one out of its range stops the command with a message naming the
key: nothing is guessed and nothing falls back silently.

Each process reads the file once, at its start (``cli.main``), and every
reader asks ``current()``. A test sets other values with ``use``.
"""

import tomllib
from dataclasses import dataclass, field, fields, replace
from fractions import Fraction
from pathlib import Path
from typing import Tuple

FILE_NAME = 'settings.toml'


@dataclass(frozen=True)
class CwompSettings:
    #: The share of a training's train side set aside to pick the best epoch
    #: and to calibrate, rounded up.
    calibration_share: float = 0.1
    #: Below this many decisions on the calibration set, the model writes no
    #: probabilities rather than uncalibrated ones.
    minimum_calibration_steps: int = 50
    #: Epochs of each of CWoMP's two trainings (the paper's appendix A.1),
    #: and of a corpus under ``small_corpus_sentences``. ``--cwomp-epochs``
    #: overrides both.
    epochs: int = 100
    #: Epochs of the first training, the encoder's, on a corpus that is not
    #: small. It is most of a training's time, and on a field of 400
    #: sentences its validation recall stopped rising after about 25 of the
    #: paper's 100 epochs (measured 2026-12-13), so the default is lower.
    retrieval_epochs: int = 30
    small_corpus_epochs: int = 1000
    small_corpus_sentences: int = 100
    #: Examples per training step of the first training (the encoder's) and
    #: of the second (the pointer's): the paper's 128 and 32. Memory grows
    #: with each, so a project of long sentences on a shared card wants the
    #: first lower. Lowering it gives the encoder fewer contrasts per step.
    retrieval_batch_size: int = 128
    pointer_batch_size: int = 32
    #: The LoRA adapter the encoder is trained as: its rank, its scale and
    #: the dropout on its input.
    lora_rank: int = 16
    lora_alpha: int = 32
    lora_dropout: float = 0.05


@dataclass(frozen=True)
class NllbSettings:
    #: The share of a training's train side set aside to pick the best epoch
    #: by chrF, rounded up (the same rule and salt as CWoMP's calibration set).
    calibration_share: float = 0.1
    #: The most epochs a training runs. Early stopping usually ends it sooner.
    epochs: int = 30
    #: Epochs without a better calibration chrF before the training stops.
    patience: int = 3
    #: The learning rate of the LoRA adapter.
    learning_rate: float = 5e-4
    #: The adapter's rank, its scaling (alpha), the dropout on its input, and
    #: the layers it is added to: by default every attention projection of
    #: the encoder and the decoder.
    lora_rank: int = 16
    lora_alpha: int = 32
    lora_dropout: float = 0.05
    lora_target_modules: Tuple[str, ...] = ('q_proj', 'v_proj', 'k_proj', 'out_proj')
    #: The training's first epochs over which the learning rate rises from
    #: zero to its value, in a straight line. 0 starts at the full rate.
    warmup_epochs: float = 1.0
    #: Sentence pairs per training step, and sentences per translation batch.
    batch_size: int = 8
    #: Tokens kept of a source (words and glosses) and of a translation.
    max_source_tokens: int = 256
    max_target_tokens: int = 128
    #: Beams when translating, for calibration, scoring and serving.
    num_beams: int = 4


@dataclass(frozen=True)
class MmsSettings:
    #: The share of a training's train side set aside to pick the best epoch
    #: by character error rate, rounded up (CWoMP's rule and salt).
    calibration_share: float = 0.1
    #: The most epochs a training runs. Early stopping usually ends it sooner.
    epochs: int = 30
    #: Epochs without a lower calibration character error rate before the
    #: training stops.
    patience: int = 3
    #: The learning rate of the adapter layers and the output layer (the
    #: rate of Hugging Face's MMS adapter recipe).
    learning_rate: float = 1e-3
    #: The training's first epochs over which the learning rate rises from
    #: zero to its value, in a straight line. 0 starts at the full rate.
    warmup_epochs: float = 1.0
    #: Segments per training step, and per batch when transcribing.
    batch_size: int = 4


@dataclass(frozen=True)
class Settings:
    #: Models kept per field besides the one in use, the most recently in
    #: use, so that a maintainer may put one in use again.
    other_models_kept: int = 1
    #: Trainings a field's history shows, each with its held-out report.
    history_length: int = 10
    #: How much the checked sentences must grow before a field trains again.
    growth_share: float = 0.2
    #: Or this many more checked sentences, whichever comes first.
    growth_sentences: int = 200
    #: No training below this many checked sentences.
    minimum_sentences: int = 10
    #: No translation training below this many checked sentences: on fewer,
    #: a translation model makes text up.
    translation_minimum_sentences: int = 200
    #: No speech-to-text training below this many checked segments.
    speech_minimum_segments: int = 100
    #: A segment longer than this many seconds is no speech-to-text
    #: example. One shorter than 0.3 seconds never is.
    speech_longest_segment_seconds: float = 30.0
    #: The ffmpeg program that decodes recordings for speech-to-text: a
    #: name looked up on PATH, or an absolute path.
    ffmpeg: str = 'ffmpeg'
    #: The share of documents (or sentences) held out by the hash of their id.
    held_out_share: float = 0.1
    #: A project with fewer documents holding checked sentences is split by sentence.
    minimum_documents: int = 10
    #: A field whose held-out documents hold fewer of its checked sentences
    #: is split by sentence.
    minimum_held_out_sentences: int = 20
    #: The mix-ups a held-out report lists, most frequent first.
    report_mix_ups: int = 20
    #: How long a pass waits for another to end before it gives up.
    lock_wait_hours: float = 12.0
    #: ``serve`` drops a model nobody used for this many minutes, at its next
    #: sync. 0 keeps models loaded until room is needed.
    idle_minutes: float = 15.0
    #: A cap, in MB, on the GPU memory ``serve``'s loaded models hold, each
    #: measured as it loads. 0 is no cap: ``--max-loaded`` counts models
    #: instead. The memory a model works in while it runs is not counted, so
    #: set it below the card's real limit.
    gpu_memory_mb: int = 0
    #: Whether ``train`` posts a notice to a project's maintainers when a
    #: training ends (``plaid_models.notices``). ``--no-notify`` turns it
    #: off for one pass.
    notify: bool = True
    cwomp: CwompSettings = field(default_factory=CwompSettings)
    nllb: NllbSettings = field(default_factory=NllbSettings)
    mms: MmsSettings = field(default_factory=MmsSettings)

#: The tables of the file, each a plug-in's settings.
TABLES = ('cwomp', 'nllb', 'mms')


#: Each key's range: (lowest, whether the lowest is allowed, highest, whether
#: the highest is allowed). None is no bound.
RANGES = {
    'other_models_kept': (0, True, None, False),
    'history_length': (1, True, None, False),
    'growth_share': (0, False, None, False),
    'idle_minutes': (0, True, None, False),
    'gpu_memory_mb': (0, True, None, False),
    'growth_sentences': (1, True, None, False),
    'minimum_sentences': (2, True, None, False),
    'translation_minimum_sentences': (2, True, None, False),
    'speech_minimum_segments': (2, True, None, False),
    'speech_longest_segment_seconds': (0.3, False, None, False),
    'held_out_share': (0, False, 1, False),
    'minimum_documents': (2, True, None, False),
    'minimum_held_out_sentences': (0, True, None, False),
    'report_mix_ups': (0, True, None, False),
    'lock_wait_hours': (0, True, None, False),
    'cwomp.calibration_share': (0, False, 1, False),
    'cwomp.minimum_calibration_steps': (1, True, None, False),
    'cwomp.epochs': (1, True, None, False),
    'cwomp.retrieval_epochs': (1, True, None, False),
    'cwomp.small_corpus_epochs': (1, True, None, False),
    'cwomp.small_corpus_sentences': (0, True, None, False),
    'cwomp.retrieval_batch_size': (1, True, None, False),
    'cwomp.pointer_batch_size': (1, True, None, False),
    'cwomp.lora_rank': (1, True, None, False),
    'cwomp.lora_alpha': (1, True, None, False),
    'cwomp.lora_dropout': (0, True, 1, False),
    'nllb.calibration_share': (0, False, 1, False),
    'nllb.epochs': (1, True, None, False),
    'nllb.patience': (1, True, None, False),
    'nllb.learning_rate': (0, False, None, False),
    'nllb.lora_rank': (1, True, None, False),
    'nllb.lora_alpha': (1, True, None, False),
    'nllb.lora_dropout': (0, True, 1, False),
    'nllb.warmup_epochs': (0, True, None, False),
    'nllb.batch_size': (1, True, None, False),
    'nllb.max_source_tokens': (8, True, None, False),
    'nllb.max_target_tokens': (8, True, None, False),
    'nllb.num_beams': (1, True, None, False),
    'mms.calibration_share': (0, False, 1, False),
    'mms.epochs': (1, True, None, False),
    'mms.patience': (1, True, None, False),
    'mms.learning_rate': (0, False, None, False),
    'mms.warmup_epochs': (0, True, None, False),
    'mms.batch_size': (1, True, None, False),
}

DEFAULTS = Settings()
_current = DEFAULTS


def current() -> Settings:
    return _current


def use(settings: Settings) -> None:
    global _current
    _current = settings


def exact(share: float) -> Fraction:
    """A share as written, so that 20 grown by 0.2 is 24, not 24.000000000000004."""
    return Fraction(str(share))


def _range_text(lo, lo_in, hi, hi_in) -> str:
    parts = []
    if lo is not None:
        parts.append(f'{"at least" if lo_in else "above"} {lo}')
    if hi is not None:
        parts.append(f'{"at most" if hi_in else "below"} {hi}')
    return ' and '.join(parts)


def _value(path: Path, key: str, value, default):
    if isinstance(default, bool):
        if not isinstance(value, bool):
            raise SystemExit(f'{path}: {key} must be true or false, not {value!r}.')
        return value
    if isinstance(default, str):
        if not (isinstance(value, str) and value.strip()):
            raise SystemExit(f'{path}: {key} must be a non-empty string, not {value!r}.')
        return value
    if isinstance(default, tuple):
        if not (isinstance(value, list) and value and all(isinstance(v, str) and v for v in value)):
            raise SystemExit(f'{path}: {key} must be a list of names, not {value!r}.')
        return tuple(value)
    wants_int = isinstance(default, int)
    ok = (isinstance(value, int) if wants_int else isinstance(value, (int, float))) and not isinstance(value, bool)
    if not ok:
        raise SystemExit(f'{path}: {key} must be {"a whole number" if wants_int else "a number"}, not {value!r}.')
    lo, lo_in, hi, hi_in = RANGES[key]
    if ((lo is not None and (value < lo or (value == lo and not lo_in)))
            or (hi is not None and (value > hi or (value == hi and not hi_in)))):
        raise SystemExit(f'{path}: {key} must be {_range_text(lo, lo_in, hi, hi_in)}, not {value!r}.')
    return value


def _section(path: Path, table: dict, defaults, prefix: str) -> Tuple[dict, dict]:
    """-> (the keys of ``defaults`` that ``table`` sets, its sub-tables)."""
    known = {f.name: getattr(defaults, f.name) for f in fields(defaults)}
    values, tables = {}, {}
    for key, value in table.items():
        name = prefix + key
        if key not in known:
            raise SystemExit(f'{path}: unknown setting {name}.')
        default = known[key]
        if key in TABLES:
            if not isinstance(value, dict):
                raise SystemExit(f'{path}: {name} must be a table, [{name}].')
            tables[key] = value
        else:
            values[key] = _value(path, name, value, default)
    return values, tables


def load(path: Path) -> Settings:
    """The settings in ``path``, the defaults where it says nothing or is missing."""
    path = Path(path)
    if not path.exists():
        return DEFAULTS
    try:
        table = tomllib.loads(path.read_text(encoding='utf-8'))
    except (tomllib.TOMLDecodeError, UnicodeDecodeError) as e:
        raise SystemExit(f'{path} is not valid TOML: {e}') from None
    values, tables = _section(path, table, DEFAULTS, '')
    for name, table in tables.items():
        own, _ = _section(path, table, getattr(DEFAULTS, name), f'{name}.')
        values[name] = replace(getattr(DEFAULTS, name), **own)
    return replace(DEFAULTS, **values)


def load_home(home_path: Path) -> Settings:
    return load(Path(home_path) / FILE_NAME)

