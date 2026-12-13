"""Transcription inside a person's segments: the regions a request names, the
clip of each, and what a run that stops or fails partway writes. Run::

    cd plaid-client-py && python -m pytest tests/test_asr_regions.py -q
"""

import os
import struct
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))

from plaid_client.service import Refusal, ServiceCancelled  # noqa: E402
from plaid_client.workflows.asr import (SHORTEST_REGION_S, Alignment, Region, Written,  # noqa: E402
                                        RegionsPartlyDone,
                                        SamplesRecording, WavRecording, apart, read_regions,
                                        transcribe_regions)
from plaid_client.workflows.asr import channels as ch  # noqa: E402
from plaid_client.service_schema import build_extras  # noqa: E402

np = pytest.importorskip('numpy')


def wav_file(tmp_path, frames, rate=10, name='rec.wav'):
    """A 16-bit PCM WAV of ``frames`` (one tuple of values per frame)."""
    channels = len(frames[0])
    data = b''.join(struct.pack('<' + 'h' * channels, *f) for f in frames)
    fmt = struct.pack('<HHIIHH', 1, channels, rate, rate * channels * 2, channels * 2, 16)
    body = b'fmt ' + struct.pack('<I', 16) + fmt + b'data' + struct.pack('<I', len(data)) + data
    path = tmp_path / name
    path.write_bytes(b'RIFF' + struct.pack('<I', 4 + len(body)) + b'WAVE' + body)
    return str(path)


def samples_of(path):
    with open(path, 'rb') as f:
        tag, channels, rate, bits, offset, size = ch._read_wav_header(f)
        f.seek(offset)
        raw = f.read(size)
    return (channels, rate), list(np.frombuffer(raw, dtype='<i2'))


# --- the regions a request names ---------------------------------------------

def test_no_regions_means_the_whole_recording():
    assert read_regions(None) == (None, 0)
    assert read_regions([]) == (None, 0)


def test_regions_come_in_time_order_and_unusable_ones_are_counted():
    regions, unusable = read_regions([
        {'time_begin': 4, 'time_end': 5, 'speaker': ' Ana '},
        {'time_begin': 1, 'time_end': 2},
        {'time_begin': 3, 'time_end': 3},           # ends where it begins
        {'time_begin': -1, 'time_end': -0.5},       # wholly before the recording
        {'time_begin': 'x', 'time_end': 2},
        {'time_begin': float('nan'), 'time_end': 2},
        {'time_end': 2},
        'not a region',
    ])
    assert regions == [Region(1.0, 2.0, None), Region(4.0, 5.0, 'Ana')]
    assert unusable == 6


def test_a_start_before_the_recording_is_taken_as_its_start():
    assert read_regions([{'time_begin': -0.02, 'time_end': 1.0}]) == ([Region(0.0, 1.0)], 0)


def test_a_list_with_nothing_usable_is_still_a_list_of_regions():
    assert read_regions([{'time_begin': 2, 'time_end': 1}]) == ([], 1)


def test_a_region_over_one_before_it_is_skipped_unless_the_speakers_differ():
    kept, skipped = apart([Region(0, 2), Region(1, 3), Region(3, 4)])
    assert (kept, skipped) == ([Region(0, 2), Region(3, 4)], 1)

    both = [Region(0, 2, 'Ana'), Region(1, 3, 'Ben')]
    assert apart(both) == (both, 0)
    # One voice cannot overlap itself, whether named on the region or by the
    # channel the request is for.
    assert apart([Region(0, 2, 'Ana'), Region(1, 3, 'Ana')])[1] == 1
    assert apart([Region(0, 2), Region(1, 3)], default_speaker='Ana')[1] == 1


def test_build_extras_declares_regions_only_when_asked():
    assert build_extras(['transcribe'], regions=True)['regions'] is True
    assert 'regions' not in build_extras(['transcribe'])


def test_build_extras_asks_for_detection_first_only_beside_regions():
    asked = build_extras(['transcribe'], regions=True, detect_speech_first=True)
    assert asked['detect_speech_first'] is True
    assert 'detect_speech_first' not in build_extras(['transcribe'], regions=True)
    with pytest.raises(ValueError):
        build_extras(['transcribe'], detect_speech_first=True)


# --- the clip of each region -------------------------------------------------

def test_a_wav_clip_is_the_regions_own_samples(tmp_path):
    rec = WavRecording(wav_file(tmp_path, [(v,) for v in range(20)]))   # 2 s at 10 Hz
    assert rec.duration == 2.0
    out = str(tmp_path / 'clip.wav')
    assert rec.clip(0.5, 1.2, out)
    assert samples_of(out) == ((1, 10), [5, 6, 7, 8, 9, 10, 11])


def test_a_clip_is_clamped_to_the_recording_and_one_past_its_end_is_nothing(tmp_path):
    rec = WavRecording(wav_file(tmp_path, [(v,) for v in range(20)]))
    out = str(tmp_path / 'clip.wav')
    assert rec.clip(1.7, 9.0, out)
    assert samples_of(out)[1] == [17, 18, 19]
    assert not rec.clip(2.0, 3.0, out)
    assert not rec.clip(5.0, 6.0, out)


def test_a_wav_with_several_channels_is_heard_mixed_to_one(tmp_path):
    rec = WavRecording(wav_file(tmp_path, [(10, 30), (-4, 4), (100, 200)]))
    out = str(tmp_path / 'clip.wav')
    assert rec.clip(0, 0.3, out)
    assert samples_of(out) == ((1, 10), [20, 0, 150])


def test_the_default_recording_refuses_a_file_that_is_not_a_wav(tmp_path):
    path = tmp_path / 'rec.mp3'
    path.write_bytes(b'ID3' + b'\0' * 64)
    with pytest.raises(Refusal, match='not a WAV'):
        WavRecording(str(path))


def test_decoded_samples_are_clipped_the_same_way(tmp_path):
    rec = SamplesRecording(np.array([0.0, 0.5, -0.5, 1.0, -1.0], dtype='float32'), 5)
    assert rec.duration == 1.0
    out = str(tmp_path / 'clip.wav')
    assert rec.clip(0.2, 0.8, out)
    assert samples_of(out) == ((1, 5), [16384, -16384, 32767])
    assert not rec.clip(1.0, 2.0, out)


# --- a run over the regions --------------------------------------------------

class _Helper:
    """Progress that can be stopped at a message."""

    def __init__(self, stop_at=None):
        self.beats = []
        self.stop_at = stop_at

    def progress(self, percent, message=''):
        self.beats.append((percent, message))
        if message == self.stop_at:
            raise ServiceCancelled('stopped')


def _recording():
    return SamplesRecording(np.zeros(100, dtype='float32'), 10)   # 10 s


def _hearing(said):
    """A model that hears ``said[i]`` in the i-th clip it is handed (a list of
    pieces, or an exception to raise)."""
    calls = []
    languages = []

    def hear(path, language=None):
        calls.append(path)
        languages.append(language)
        answer = said[len(calls) - 1]
        if isinstance(answer, Exception):
            raise answer
        return answer
    hear.calls = calls
    hear.languages = languages
    return hear


def _writer():
    written = []

    def write(alignments):
        written.append(list(alignments))
        return Written(added=len(alignments))
    write.written = written
    return write


def piece(text, start=0.0, end=1.0, **detail):
    return Alignment(text=text, start=start, end=end, metadata={'provDetail': detail} if detail else {})


REGIONS = [Region(1, 2), Region(3, 4.5, 'Ana'), Region(6, 7)]


def test_each_region_gets_its_own_text_at_its_own_times(tmp_path):
    hear = _hearing([[piece(' one', 0.1, 0.4, model='m', avgLogprob=-0.2),
                      piece(' two', 0.4, 0.9, model='m', avgLogprob=-0.9)],
                     [piece('three', model='m', avgLogprob=-0.1)],
                     [piece('four', model='m')]])
    write = _writer()
    result = transcribe_regions(_recording(), REGIONS, hear, write, str(tmp_path), _Helper(),
                                speaker='Ben')
    assert result == (Written(added=3), 3, 0, 0, None)
    [segments] = write.written
    assert [(s.text, s.start, s.end) for s in segments] == [
        ('one two', 1, 2), ('three', 3, 4.5), ('four', 6, 7)]
    # The model's name is the whole segment's, a score of one piece is not.
    assert segments[0].metadata == {'provDetail': {'model': 'm'}, 'speaker': 'Ben'}
    assert segments[1].metadata == {'provDetail': {'model': 'm', 'avgLogprob': -0.1},
                                    'speaker': 'Ana'}
    assert len(hear.calls) == 3


def test_a_region_heard_as_nothing_stays_out_and_is_counted(tmp_path):
    hear = _hearing([[], [], [piece('four')]])
    write = _writer()
    result = transcribe_regions(_recording(), REGIONS, hear, write, str(tmp_path), _Helper())
    assert result == (Written(added=1), 1, 2, 0, None)
    assert [s.text for s in write.written[0]] == ['four']


def test_nothing_heard_writes_nothing(tmp_path):
    write = _writer()
    result = transcribe_regions(_recording(), REGIONS, _hearing([[], [], []]), write,
                                str(tmp_path), _Helper())
    assert result == (Written(added=0), 0, 3, 0, None)
    assert write.written == []


def test_a_region_past_the_end_of_the_recording_is_not_handed_to_the_model(tmp_path):
    hear = _hearing([[piece('one')]])
    write = _writer()
    result = transcribe_regions(_recording(), [Region(1, 2), Region(10, 11)], hear, write,
                                str(tmp_path), _Helper())
    assert result == (Written(added=1), 1, 1, 0, None)
    assert len(hear.calls) == 1


def test_a_failure_partway_writes_what_was_heard_and_says_how_many(tmp_path):
    hear = _hearing([[piece('one')], RuntimeError('out of memory'), [piece('never')]])
    write = _writer()
    with pytest.raises(RegionsPartlyDone) as raised:
        transcribe_regions(_recording(), REGIONS, hear, write, str(tmp_path), _Helper())
    assert str(raised.value) == '1 of 3 segments were transcribed and written. out of memory'
    assert [[s.text for s in w] for w in write.written] == [['one']]


def test_a_failure_says_what_was_written_not_what_was_heard(tmp_path):
    # The writer skipped the one heard segment (a segment already held its
    # time), then the next clip failed.
    hear = _hearing([[piece('one')], RuntimeError('boom')])
    with pytest.raises(RegionsPartlyDone) as raised:
        transcribe_regions(_recording(), REGIONS[:2], hear, lambda alignments: Written(),
                           str(tmp_path), _Helper())
    assert str(raised.value) == '0 of 2 segments were transcribed and written. boom'


def test_text_with_no_letter_and_no_digit_is_heard_as_nothing(tmp_path):
    blank = piece('x')
    blank.text = '  '
    hear = _hearing([[piece('...')], [piece('\u200b')], [blank]])
    write = _writer()
    result = transcribe_regions(_recording(), REGIONS, hear, write, str(tmp_path), _Helper())
    assert result == (Written(added=0), 0, 3, 0, None)
    assert write.written == []


def test_a_word_in_any_script_or_a_number_is_heard(tmp_path):
    hear = _hearing([[piece('...ŋa?')], [piece('٣')], [piece('漢')]])
    write = _writer()
    assert transcribe_regions(_recording(), REGIONS, hear, write, str(tmp_path),
                              _Helper()) == (Written(added=3), 3, 0, 0, None)


def test_a_failure_before_anything_was_heard_is_raised_as_it_is(tmp_path):
    write = _writer()
    with pytest.raises(RuntimeError, match='^out of memory$'):
        transcribe_regions(_recording(), REGIONS, _hearing([RuntimeError('out of memory')]),
                           write, str(tmp_path), _Helper())
    assert write.written == []


def test_a_stop_partway_writes_what_was_heard_and_ends_as_stopped(tmp_path):
    hear = _hearing([[piece('one')], [piece('two')], [piece('three')]])
    write = _writer()
    helper = _Helper(stop_at='Transcribing segment 3 of 3…')
    with pytest.raises(ServiceCancelled):
        transcribe_regions(_recording(), REGIONS, hear, write, str(tmp_path), helper)
    assert [[s.text for s in w] for w in write.written] == [['one', 'two']]
    assert len(hear.calls) == 2


def test_a_stop_before_anything_was_heard_writes_nothing(tmp_path):
    write = _writer()
    with pytest.raises(ServiceCancelled):
        transcribe_regions(_recording(), REGIONS, _hearing([]), write, str(tmp_path),
                           _Helper(stop_at='Transcribing segment 1 of 3…'))
    assert write.written == []


def test_each_region_says_where_the_run_is(tmp_path):
    helper = _Helper()
    transcribe_regions(_recording(), REGIONS, _hearing([[], [], []]), _writer(), str(tmp_path),
                       helper)
    assert helper.beats == [(40, 'Transcribing segment 1 of 3…'),
                            (50, 'Transcribing segment 2 of 3…'),
                            (60, 'Transcribing segment 3 of 3…')]


# --- the shortest region, and one language per run ---------------------------

def test_a_region_under_a_second_is_not_heard_and_one_of_a_second_is(tmp_path):
    hear = _hearing([[piece('one')]])
    write = _writer()
    result = transcribe_regions(_recording(), [Region(1, 1.99), Region(3, 4)], hear, write,
                                str(tmp_path), _Helper())
    assert (result.written.added, result.heard, result.empty, result.short) == (1, 1, 0, 1)
    assert [(s.start, s.end) for s in write.written[0]] == [(3, 4)]
    assert len(hear.calls) == 1
    assert SHORTEST_REGION_S == 1.0


def test_the_shortest_length_is_measured_inside_the_recording(tmp_path):
    # 9.5 to 11 s of a 10 s recording is half a second of sound.
    hear = _hearing([])
    result = transcribe_regions(_recording(), [Region(9.5, 11)], hear, _writer(),
                                str(tmp_path), _Helper())
    assert (result.short, result.empty, hear.calls) == (1, 0, [])


def test_with_no_language_the_model_is_asked_once_and_every_clip_hears_it(tmp_path):
    asked = []

    def detect(recording):
        asked.append(recording)
        return 'az'
    hear = _hearing([[piece('one', model='m')], [piece('two', model='m')], [piece('3')]])
    write = _writer()
    rec = _recording()
    helper = _Helper()
    result = transcribe_regions(rec, REGIONS, hear, write, str(tmp_path), helper, detect=detect)
    assert asked == [rec]
    assert hear.languages == ['az', 'az', 'az']
    assert result.language == 'az'
    # Recorded beside the model's facts, and not invented where there are none.
    assert [s.metadata.get('provDetail') for s in write.written[0]] == [
        {'model': 'm', 'language': 'az'}, {'model': 'm', 'language': 'az'}, None]
    assert helper.beats[0] == (40, 'Detecting the language…')


def test_a_named_language_is_used_and_nothing_is_detected(tmp_path):
    hear = _hearing([[piece('one')], [], []])
    result = transcribe_regions(_recording(), REGIONS, hear, _writer(), str(tmp_path), _Helper(),
                                language='tr', detect=lambda rec: pytest.fail('detected'))
    assert hear.languages == ['tr', 'tr', 'tr']
    assert result.language == 'tr'


def test_a_model_that_detects_nothing_hears_each_clip_as_before(tmp_path):
    hear = _hearing([[piece('one')], [], []])
    result = transcribe_regions(_recording(), REGIONS, hear, _writer(), str(tmp_path), _Helper(),
                                detect=lambda rec: None)
    assert hear.languages == [None, None, None]
    assert result.language is None


def test_nothing_is_detected_when_every_region_is_too_short(tmp_path):
    result = transcribe_regions(_recording(), [Region(1, 1.5)], _hearing([]), _writer(),
                                str(tmp_path), _Helper(), detect=lambda rec: pytest.fail('detected'))
    assert (result.short, result.language) == (1, None)


def test_the_default_model_detects_no_language():
    from plaid_client.workflows.asr import ASRModel

    class Plain(ASRModel):
        def transcribe_with_alignments(self, audio_path):
            return []

        def get_model_info(self):
            return {'name': 'plain'}
    assert Plain().detect_language(_recording()) is None
