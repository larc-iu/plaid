"""Transcription inside the segments a person already has.

A transcribe request may name ``regions``: stretches of the recording, each
``{time_begin, time_end, speaker?}`` in seconds, which the app sends from the
speech-detection proposals a person kept. The model then hears each region on
its own, and what it hears becomes ONE segment at the region's own times. The
times never move. The text is the model's pieces for that clip joined with a
space, and a region it hears nothing in stays a proposal (a segment cannot
exist without text).

The rules, fixed and dumb on purpose:

* Regions come in time order. One that overlaps a region before it is skipped
  unless the two could stand together (the cross-talk rule, ``may_overlap``).
* A region's audio is cut at its own edges, with no padding (the detector's
  own Padding already widened it), and clamped to the recording. A region
  wholly past the end is heard as nothing.
* A region shorter than ``SHORTEST_REGION_S`` (one second, measured after
  clamping to the recording) is not handed to the model, and its proposal
  stays. A model handed a fraction of a second of near-silence makes text
  up. There is no longest length.
* One language per run. A request that names no language has the model
  detect it once (``ASRModel.detect_language``), and every clip is heard in
  that language. A model that cannot detect hears each clip as before.
* A request that names regions never falls back to the whole recording. A
  start before 0 is taken as 0, a region with no usable times is counted as
  empty, and a list with none usable is a run that heard nothing.
* A clip heard as text with no letter and no digit (``...``, a zero-width
  space) is heard as nothing, so its proposal stays.
* A failure or a stop partway writes what was heard before it, then ends the
  run. A failure says how many segments were written.

A model hears a file, so each clip is written as a 16-bit mono WAV beside the
recording. Reading the recording is the model's business
(``ASRModel.open_recording``): the default reads a WAV here with numpy and
refuses anything else, and a model with its own decoder opens any file it
reads.
"""

import math
import os
import unicodedata
from dataclasses import dataclass
from typing import Callable, List, NamedTuple, Optional

from plaid_client.service import Refusal, ServiceCancelled, progress_heartbeat, requester_message

from .asr_model import Alignment
from .replace import Written
from .channels import WAV_FLOAT, WAV_PCM, _decode, _read_wav_header, _write_mono_wav
from .times import may_overlap


#: The shortest region handed to a model, in seconds. A shorter one stays a
#: proposal (Luke's ruling, 2026-12-08, after real Whisper made up text for
#: 33 of 36 clips of 0.4 s).
SHORTEST_REGION_S = 1.0


@dataclass
class Region:
    """A stretch of the recording to transcribe, in seconds."""
    start: float
    end: float
    speaker: Optional[str] = None


def read_regions(raw):
    """``(regions, unusable)``: the regions a request names, in time order,
    and how many it named with no usable times. ``regions`` is None when the
    request names none (absent or empty: the whole recording is transcribed,
    as before), and a list, perhaps empty, whenever it names any. A start
    before 0 is taken as 0. One with times missing, not finite, or ending
    where it begins is unusable."""
    if not raw:
        return None, 0
    out = []
    unusable = 0
    for item in raw:
        try:
            start = float(item.get('time_begin'))
            end = float(item.get('time_end'))
        except (AttributeError, TypeError, ValueError):
            unusable += 1
            continue
        # Clamped only once known finite: max(0.0, nan) is 0.0.
        if not (math.isfinite(start) and math.isfinite(end)) or end <= max(0.0, start):
            unusable += 1
            continue
        start = max(0.0, start)
        speaker = (item.get('speaker') or '').strip() or None
        out.append(Region(start, end, speaker))
    out.sort(key=lambda r: (r.start, r.end))
    return out, unusable


def apart(regions: List[Region], default_speaker: Optional[str] = None):
    """``(kept, skipped)``: the regions in time order, without any that
    overlaps one kept before it and could not stand beside it."""
    kept, skipped = [], 0
    for region in regions:
        speaker = region.speaker or default_speaker
        if any(other.start < region.end and region.start < other.end
               and not may_overlap(speaker, other.speaker or default_speaker)
               for other in kept):
            skipped += 1
            continue
        kept.append(region)
    return kept, skipped


class WavRecording:
    """A PCM WAV read a clip at a time, its channels mixed to one."""

    def __init__(self, path: str):
        self.path = path
        with open(path, 'rb') as f:
            header = _read_wav_header(f)
        if header is None:
            raise Refusal('Segments cannot be cut from this recording: it is not a WAV.')
        self.tag, self.channels, self.rate, self.bits, self.offset, size = header
        if self.tag not in (WAV_PCM, WAV_FLOAT):
            raise Refusal(f'Segments cannot be cut from this WAV (coding {self.tag:#06x}).')
        self.width = self.bits // 8
        self.frames = size // (self.width * self.channels)

    @property
    def duration(self) -> float:
        return self.frames / self.rate

    def clip(self, start: float, end: float, out_path: str) -> bool:
        """Write ``start`` to ``end`` (clamped to the recording) to
        ``out_path``. False when nothing of it is in the recording."""
        a = max(0, min(self.frames, round(start * self.rate)))
        z = max(0, min(self.frames, round(end * self.rate)))
        if z <= a:
            return False
        block = self.width * self.channels
        with open(self.path, 'rb') as f:
            f.seek(self.offset + a * block)
            raw = f.read((z - a) * block)
        refused = Refusal(f'Segments cannot be cut from this WAV ({self.bits}-bit samples).')
        samples = _decode(raw, self.tag, self.bits, self.channels, refused)
        mono = samples[:, 0] if self.channels == 1 else samples.mean(axis=1).round().astype('<i2')
        _write_mono_wav(out_path, mono, self.rate)
        return True


class SamplesRecording:
    """A recording a model has already decoded: mono float samples in
    [-1, 1] at ``rate``."""

    def __init__(self, samples, rate: int):
        self.samples = samples
        self.rate = rate

    @property
    def duration(self) -> float:
        return len(self.samples) / self.rate

    def clip(self, start: float, end: float, out_path: str) -> bool:
        import numpy as np

        n = len(self.samples)
        a = max(0, min(n, round(start * self.rate)))
        z = max(0, min(n, round(end * self.rate)))
        if z <= a:
            return False
        mono = np.clip(np.rint(np.asarray(self.samples[a:z]) * 32767), -32768, 32767)
        _write_mono_wav(out_path, mono.astype('<i2'), self.rate)
        return True


def _agreed(dicts):
    """The keys every one of ``dicts`` holds with one value."""
    first, rest = dicts[0], dicts[1:]
    return {k: v for k, v in first.items() if all(k in d and d[k] == v for d in rest)}


def has_word(text: str) -> bool:
    """Whether ``text`` holds a letter or a digit (Unicode L or N)."""
    return any(unicodedata.category(ch)[0] in 'LN' for ch in text or '')


def joined(region: Region, pieces: List[Alignment], speaker: Optional[str] = None,
           detail_key: str = 'provDetail', language: Optional[str] = None) -> Optional[Alignment]:
    """One segment at ``region``'s times holding the text of ``pieces`` (what
    the model heard in its clip), or None when it heard nothing, or nothing
    with a letter or a digit in it. The
    pieces' metadata is kept where they all agree (a model's name, say), and a
    score of one piece is not given to the whole. The run's ``language`` is
    added to a detail that holds the model's facts."""
    pieces = sorted((p for p in pieces if (p.text or '').strip()), key=lambda p: p.start)
    if not pieces:
        return None
    text = ' '.join(p.text.strip() for p in pieces)
    if not has_word(text):
        return None
    metas = [dict(p.metadata or {}) for p in pieces]
    meta = _agreed(metas)
    details = [m.get(detail_key) for m in metas]
    if all(isinstance(d, dict) for d in details):
        meta[detail_key] = _agreed(details)
        if language and meta[detail_key]:
            meta[detail_key]['language'] = language
    who = region.speaker or speaker
    if who:
        meta['speaker'] = who
    return Alignment(text=text, start=region.start, end=region.end, metadata=meta)


class RegionsPartlyDone(RuntimeError):
    """A run that failed after some regions were transcribed and written."""


class RegionsHeard(NamedTuple):
    """What a run over regions did: what ``write`` answered (a
    :class:`Written`, empty when nothing was written), the regions that gave
    text, those that gave none, those shorter than
    ``SHORTEST_REGION_S``, and the language every clip was heard in (None
    when none was named and the model detects none)."""
    written: Written
    heard: int
    empty: int
    short: int
    language: Optional[str]


def transcribe_regions(recording, regions: List[Region],
                       hear: Callable[[str, Optional[str]], List[Alignment]],
                       write: Callable[[List[Alignment]], Written], temp_dir: str, response_helper,
                       *, speaker: Optional[str] = None, percent_from: int = 40,
                       percent_to: int = 70, detail_key: str = 'provDetail',
                       language: Optional[str] = None,
                       detect: Optional[Callable[[object], Optional[str]]] = None,
                       shortest: float = SHORTEST_REGION_S) -> RegionsHeard:
    """Hear each region of ``recording`` with ``hear`` (a clip's path and the
    run's language in, the model's alignments out), then ``write`` what was
    heard (the segments, in time order), and answer a :class:`RegionsHeard`.
    ``write`` is not called when nothing was heard.

    A region shorter than ``shortest`` seconds (``SHORTEST_REGION_S`` unless
    the caller's model is safe on less) is not heard. With no
    ``language``, ``detect(recording)`` (the model's ``detect_language``)
    gives the run's one language, asked once and only when a region is long
    enough to be heard.

    Each region's progress report is a stop checkpoint. A stop or a failure
    partway writes what was heard before it and is raised again, a failure as
    :class:`RegionsPartlyDone` naming how many were done when any were."""
    heard: List[Alignment] = []
    empty = short = 0
    total = len(regions)
    clip_path = os.path.join(temp_dir, 'region.wav')

    def length(region):
        return min(region.end, recording.duration) - region.start

    try:
        if language is None and detect is not None and any(
                length(r) >= shortest for r in regions):
            message = 'Detecting the language…'
            response_helper.progress(percent_from, message)
            with progress_heartbeat(response_helper, percent_from, message):
                language = detect(recording) or None
        for i, region in enumerate(regions):
            percent = percent_from + int((percent_to - percent_from) * i / max(total, 1))
            message = f'Transcribing segment {i + 1} of {total}…'
            response_helper.progress(percent, message)
            stretch = length(region)
            if stretch <= 0:
                empty += 1          # wholly past the end: nothing to hear
                continue
            if stretch < shortest:
                short += 1
                continue
            if not recording.clip(region.start, region.end, clip_path):
                empty += 1
                continue
            with progress_heartbeat(response_helper, percent, message):
                pieces = hear(clip_path, language)
            segment = joined(region, pieces or [], speaker, detail_key, language)
            if segment is None:
                empty += 1
            else:
                heard.append(segment)
    except (Exception, ServiceCancelled) as error:
        if not heard:
            raise
        written = write(heard)
        if isinstance(error, ServiceCancelled):
            raise
        raise RegionsPartlyDone(
            f'{written.added} of {total} segments were transcribed and written. '
            f'{requester_message(error)}') from error
    written = write(heard) if heard else Written()
    return RegionsHeard(written, len(heard), empty, short, language)

