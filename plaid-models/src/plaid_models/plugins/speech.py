"""What every speech-to-text plug-in shares: the examples it reads from a
document, the text normalisation, its held-out scores and report rows, the
decoding of a recording with ffmpeg, and a request's run under the
transcription services' write contract.

A training example is one segment of the project's time-alignment token
layer (``IgtShape.speech``) in a document that has a recording: a token with
numeric ``timeBegin`` and ``timeEnd``, at least ``SHORTEST_SEGMENT_S`` and
at most ``speech_longest_segment_seconds`` long, whose text (the stretch of
the baseline it covers, normalised) is not empty, and whose provenance says
a person made or verified it (``human`` or ``verified``, the rule the other
tasks follow). The segment's token carries that provenance: the IGT app
restamps it when a person retypes, trims or confirms the segment, from the
Media tab or from the text.

Normalisation, for training targets and for scoring alike: Unicode NFC,
every run of whitespace made one space, and no space at either end. Case
and punctuation are kept, since nothing says what a project's orthography
can lose.

Decoding. No Python audio library is used. ``decode`` runs the operator's
``ffmpeg`` (``settings.ffmpeg``) on one stretch of the recording at a time
and reads 16 kHz mono 32-bit float samples from its output, seeking by
time before the input (``-ss`` and ``-t``). A channel is taken alone with
ffmpeg's ``pan`` filter.

Write contract, per request, exactly the transcription services' (see
``plaid-igt/services/igt_transcribe_whisper.py``): the request names
``regions``, each is heard on its own and its text becomes one segment at the
region's own times (``plaid_client.workflows.asr.regions``), and the writes
go through ``AlignmentProcessor``, which replaces only machine-made segments
nobody checked unless ``overwrite``. A model here hears only inside regions,
so a request without them is refused (``NEEDS_REGIONS``). A region longer
than ``speech_longest_segment_seconds``, the longest training segment, is
not heard and stays a proposal, counted in the result's ``segments_long``.
"""

import math
import os
import shutil
import subprocess
import sys
import tempfile
import unicodedata
from array import array
from dataclasses import dataclass
from typing import Callable, Dict, List, Optional

from plaid_client import Param, find_by_role, ROLES
from plaid_client.provenance import HUMAN, PROV_DETAIL_KEY, VERIFIED, prov_state
from plaid_client.service import Refusal, held_run, machine_detail, service_source
from plaid_client.workflows.asr import (Alignment, AlignmentProcessor, apart, read_regions, transcribe_regions,
                                        written_counts)
from plaid_client.workflows.requester import requester_of

from .. import settings
from ..metrics import segment_cer, segment_cer_ignoring_case, speech_scores

#: The rate every recording is decoded to and every model hears.
SAMPLE_RATE = 16000
#: A segment shorter than this many seconds is no training example.
SHORTEST_SEGMENT_S = 0.3
#: How long one ffmpeg decode of one segment may take, in seconds.
DECODE_TIMEOUT_S = 300

NEEDS_REGIONS = ('This model transcribes inside segments only. Run it with "Detect speech" ticked, or on a '
                 'recording with proposed segments.')


def normalise(text) -> str:
    """A text as a model trains on it and is scored on: NFC, runs of
    whitespace made one space, stripped."""
    return ' '.join(unicodedata.normalize('NFC', str(text or '')).split())


def _number(x) -> Optional[float]:
    if isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x):
        return None
    return float(x)


def speech_examples(doc, ctx) -> List[dict]:
    """The training examples of one document for the speech-to-text unit
    (the token layer ``ctx.field_id``): ``{id, document_id, start, end,
    text}``, in time order. A segment's speaker is not read: a model trains
    on the recording's channels mixed."""
    if not doc.get('media_url'):
        return []
    longest = settings.current().speech_longest_segment_seconds
    out = []
    for tl in doc.get('text_layers') or []:
        body = ((tl.get('text') or {}).get('body')) or ''
        for tk in tl.get('token_layers') or []:
            if tk.get('id') != ctx.field_id:
                continue
            for t in tk.get('tokens') or []:
                meta = t.get('metadata') or {}
                start, end = _number(meta.get('timeBegin')), _number(meta.get('timeEnd'))
                if start is None or end is None or start < 0 or not (SHORTEST_SEGMENT_S <= end - start <= longest):
                    continue
                if prov_state(meta) not in (HUMAN, VERIFIED):
                    continue
                text = normalise(body[t['begin']:t['end']])
                if not text:
                    continue
                out.append({'id': t['id'], 'document_id': doc['id'], 'start': start, 'end': end, 'text': text})
    return sorted(out, key=lambda e: (e['start'], e['end'], e['id']))


def score(examples: List[dict], predictions: List[str]) -> dict:
    """The held-out scores of ``predictions`` (one per example, empty for
    none) with the report's rows under ``sentences``."""
    predictions = [normalise(p) for p in predictions]
    rows = [{'id': e['id'], 'start': e['start'], 'end': e['end'], 'reference': e['text'], 'prediction': p,
             'cer': segment_cer(p, e['text']), 'cer_ignoring_case': segment_cer_ignoring_case(p, e['text'])}
            for e, p in zip(examples, predictions)]
    return {**speech_scores(zip(predictions, (e['text'] for e in examples))), 'sentences': rows}


def parameters() -> List[dict]:
    """A speech-to-text channel's parameters: the transcription services'
    overwrite, and nothing else (the model has one language and one size)."""
    return [Param.boolean('overwrite', 'Overwrite human-edited annotations', default=False,
                          description='Also replace segments a person made or verified, '
                                      'and ones with a person\'s annotations on their text.')]


# --- decoding ------------------------------------------------------------------------

class DecodeError(RuntimeError):
    pass


def ffmpeg_problem(ffmpeg: str) -> Optional[str]:
    """Why ``ffmpeg`` (a name on PATH or an absolute path) cannot be run, or None."""
    if os.path.isabs(ffmpeg):
        ok = os.path.isfile(ffmpeg) and os.access(ffmpeg, os.X_OK)
    else:
        ok = shutil.which(ffmpeg) is not None
    if ok:
        return None
    where = ffmpeg if os.path.isabs(ffmpeg) else f'"{ffmpeg}" on PATH'
    return (f'Speech-to-text decodes recordings with ffmpeg, which was not found ({where}). Install it, '
            'or set ffmpeg in the home folder\'s settings.toml to its absolute path.')


def ffmpeg_argv(ffmpeg: str, path, start: float, end: float, channel: Optional[int] = None) -> List[str]:
    """The command line that decodes ``start`` to ``end`` seconds of the
    recording at ``path`` to 16 kHz mono float samples on stdout, of the
    recording's channels mixed, or of ``channel`` (0-based) alone."""
    start = max(0.0, float(start))
    argv = [ffmpeg, '-nostdin', '-hide_banner', '-loglevel', 'error',
            '-ss', f'{start:.3f}', '-t', f'{max(0.0, float(end) - start):.3f}', '-i', str(path), '-vn']
    argv += ['-af', f'pan=mono|c0=c{int(channel)}'] if channel is not None else ['-ac', '1']
    return argv + ['-ar', str(SAMPLE_RATE), '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1']


def samples_of(raw: bytes) -> array:
    """32-bit little-endian floats as an ``array('f')``."""
    out = array('f')
    out.frombytes(raw[:len(raw) - len(raw) % 4])
    if sys.byteorder == 'big':
        out.byteswap()
    return out


def decode(path, start: float, end: float, channel: Optional[int] = None, *, ffmpeg: Optional[str] = None,
           run: Callable = subprocess.run) -> array:
    """The samples of ``start`` to ``end`` seconds of a recording, at
    ``SAMPLE_RATE``, mono. Empty past the recording's end."""
    argv = ffmpeg_argv(ffmpeg or settings.current().ffmpeg, path, start, end, channel)
    try:
        done = run(argv, capture_output=True, timeout=DECODE_TIMEOUT_S)
    except (OSError, subprocess.SubprocessError) as e:
        raise DecodeError(f'ffmpeg could not decode the recording ({e}).') from e
    if done.returncode != 0:
        said = (done.stderr or b'').decode('utf-8', 'replace').strip().splitlines()
        raise DecodeError(f'ffmpeg could not decode the recording ({said[-1] if said else done.returncode}).')
    return samples_of(done.stdout or b'')


@dataclass
class Clip:
    """A stretch of the recording as a model hears it: its times, and its
    samples, or None for a plug-in that hears no audio."""
    start: float
    end: float
    samples: Optional[array] = None

    @property
    def duration(self) -> float:
        return self.end - self.start


class FfmpegRecording:
    """A recording cut one region at a time by ffmpeg, as
    ``transcribe_regions`` asks it. Its length is not read: a region past the
    end decodes to nothing and counts as heard empty. ``clip`` keeps the
    region's samples for ``take`` under the path it is given, where a model
    that hears files would find a file."""
    duration = math.inf

    def __init__(self, path, channel: Optional[int] = None, decode_fn: Optional[Callable] = None):
        self.path = path
        self.channel = channel
        #: ``decode`` unless a test gives another.
        self.decode = decode_fn
        self._clips: Dict[str, Clip] = {}

    def clip(self, start: float, end: float, out_path: str) -> bool:
        try:
            samples = (self.decode or decode)(self.path, start, end, self.channel)
        except DecodeError as e:
            raise Refusal(str(e)) from e
        if not len(samples):
            return False
        self._clips[out_path] = Clip(start, end, samples)
        return True

    def take(self, out_path: str) -> Clip:
        return self._clips.pop(out_path)


class UnheardRecording(FfmpegRecording):
    """A recording for a plug-in that hears no audio (the test plug-in):
    every region is a clip of its times alone, and nothing is decoded."""

    def __init__(self):
        super().__init__(None)

    def clip(self, start: float, end: float, out_path: str) -> bool:
        self._clips[out_path] = Clip(start, end, None)
        return True


# --- a request -------------------------------------------------------------------------

def require_regions(request_data: dict) -> None:
    """Refuse a request that names no regions, before anything is loaded."""
    if not request_data.get('regions'):
        raise Refusal(NEEDS_REGIONS)


def transcribe_request(client, ctx, request_data: dict, response_helper, *,
                       transcribe: Callable[[List[Clip]], List[str]], decodes_audio: bool, version: str,
                       model: str, label: str) -> None:
    """Transcribe the regions of one document's recording with
    ``transcribe`` (clips in, one text each out) and write them by the
    contract above. ``ctx.field_id`` is the time-alignment layer the model
    was trained for. A plug-in that ``decodes_audio`` gets each clip's
    samples, decoded from the recording core serves, and one that does not
    gets their times alone and no download."""
    document_id = request_data.get('document_id')
    text_layer_id = request_data.get('text_layer_id')
    alignment_layer_id = request_data.get('alignment_token_layer_id')
    sentence_layer_id = request_data.get('sentence_token_layer_id')
    for key, val in (('documentId', document_id), ('textLayerId', text_layer_id),
                     ('alignmentTokenLayerId', alignment_layer_id)):
        if not val:
            response_helper.error(f'Missing required parameter: {key}')
            return
    if alignment_layer_id != ctx.field_id:
        raise Refusal('This model writes the segments of another layer than the one asked for.')
    require_regions(request_data)
    regions, unusable = read_regions(request_data.get('regions'))
    overwrite = request_data.get('overwrite') is True
    channel = request_data.get('channel')
    channel = int(channel) if channel is not None and channel != '' else None
    speaker = (request_data.get('speaker') or '').strip() or None
    requester = requester_of(client, request_data)
    source = service_source(ctx.service_id)
    temp_dir = tempfile.mkdtemp(prefix='plaid-models-speech-')
    try:
        with held_run(client, response_helper, document_id) as run:
            response_helper.progress(5, 'Fetching document…')
            doc = client.documents.get(document_id, include_body=True)
            if not doc.get('media_url'):
                raise Refusal('The document has no media file.')
            kept, overlapping = apart(regions, speaker)
            # A region longer than any training segment is not heard: the
            # model never learnt one, and its memory grows with the square
            # of the length. It stays a proposal, counted in segments_long.
            longest = settings.current().speech_longest_segment_seconds
            too_long = sum(1 for r in kept if r.end - r.start > longest)
            kept = [r for r in kept if r.end - r.start <= longest]
            if too_long and not kept:
                raise Refusal(f'Every proposed segment is longer than {longest:g} seconds, the longest this model '
                              'hears. Split them and run it again.')
            if decodes_audio and kept:
                response_helper.progress(10, 'Downloading media file…')

                def downloaded(read, total):
                    share = (read / total) if total else 0
                    response_helper.progress(10 + int(20 * share),
                                             f'Downloading media file ({read >> 20} MB'
                                             + (f' of {total >> 20} MB)…' if total else ')…'))
                path = AlignmentProcessor().download_media_file(client, document_id, temp_dir,
                                                                on_progress=downloaded)
                recording = FfmpegRecording(path, channel)
            else:
                recording = UnheardRecording()
            detail = requester.detail(machine_detail(version, model=model))

            def hear(clip_path, _language):
                clip = recording.take(clip_path)
                [text] = transcribe([clip]) or ['']
                text = normalise(text)
                if not text:
                    return []
                return [Alignment(text=text, start=clip.start, end=clip.end,
                                  metadata={PROV_DETAIL_KEY: dict(detail)})]

            def write(alignments):
                text_layer = next((tl for tl in doc.get('text_layers') or [] if tl.get('id') == text_layer_id), None)
                word_layer = find_by_role((text_layer or {}).get('token_layers'), ROLES.WORD)
                audit = requester.label(label + (f', {speaker}' if speaker else ''))
                with response_helper.critical():
                    with client.operation(audit, kind='service-run', ref=source):
                        return AlignmentProcessor().process_alignments(
                            client, document_id, alignments, text_layer_id, alignment_layer_id,
                            sentence_layer_id, response_helper, prov_source=source, lock_percent=72,
                            word_token_layer_id=(word_layer or {}).get('id'), overwrite=overwrite)

            # A trained model hears a proposal of any length: it writes what
            # the sound gives it and nothing for near-silence, where a general
            # model makes text up, so the shared one-second floor is not its.
            done = transcribe_regions(recording, kept, hear, write, temp_dir, response_helper,
                                      speaker=speaker, detail_key=PROV_DETAIL_KEY, shortest=0.0)
            empty = done.empty + unusable
            result = {'document_id': document_id, 'status': 'success', 'tokens_created': done.written.added,
                      'segments_transcribed': done.heard, **written_counts(done.written, overlapping),
                      'segments_empty': empty, 'segments_short': done.short, 'segments_long': too_long,
                      'language': None}
            if not done.heard:
                response_helper.raise_if_cancelled()
                result['reason'] = 'no-speech'
            run.result = result
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)
