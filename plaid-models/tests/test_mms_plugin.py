"""The MMS plug-in's parts that need no model: the vocabulary and greedy CTC
decoding, ffmpeg's command line and the decoding of its output, the checks
before a pass, the base model's digest and the refusal of another base, the
recordings a training downloads, the serving host that swaps adapters into
one base model, its recipe rows, its settings, and that importing it loads
neither torch nor transformers. Decoding a real file runs only where an
ffmpeg is on PATH."""

import json
import math
import os
import shutil
import struct
import subprocess
import sys
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

from plaid_models import settings
from plaid_models.plugins import Plugins
from plaid_models.plugins import mms
from plaid_models.plugins import speech as sp
from plaid_client.service import Refusal
from plaid_models.plugins.base_model import OTHER_BASE
from plaid_models.plugins.mms import MmsPlugin
from plaid_models.status import build_status

# --- vocabulary and CTC -----------------------------------------------------------------


def test_the_vocabulary_is_three_fixed_entries_then_the_characters_sorted():
    vocab = mms.build_vocab(['ba ab', 'cé'])
    assert vocab == ['<blank>', '<unk>', '<space>', 'a', 'b', 'c', 'é']
    assert mms.encode('ab cx', vocab) == [3, 4, mms.DELIMITER_ID, 5, mms.UNKNOWN_ID]


def test_greedy_ctc_collapses_repeats_and_drops_blanks():
    vocab = mms.build_vocab(['ab'])
    a, b, sp_, blank = 3, 4, mms.DELIMITER_ID, mms.BLANK_ID
    assert mms.ctc_greedy_decode([blank, a, a, blank, a, b, b, sp_, sp_, b, blank], vocab) == 'aab b'
    # Leading and trailing delimiters, unknowns and out-of-range indices leave nothing behind.
    assert mms.ctc_greedy_decode([sp_, a, mms.UNKNOWN_ID, 99, sp_], vocab) == 'a'
    assert mms.ctc_greedy_decode([], vocab) == ''


def test_labels_are_padded_with_minus_100():
    assert mms.pad_labels([[3, 4], [5]]) == [[3, 4], [5, -100]]
    assert mms.pad_labels([]) == []


# --- ffmpeg -------------------------------------------------------------------------------

def test_the_command_line_seeks_before_the_input_and_writes_float_samples():
    argv = sp.ffmpeg_argv('/opt/ffmpeg', 'rec.mp3', 1.25, 3.5)
    assert argv[0] == '/opt/ffmpeg'
    assert argv[argv.index('-ss') + 1] == '1.250' and argv[argv.index('-t') + 1] == '2.250'
    assert argv.index('-ss') < argv.index('-i') and argv[argv.index('-i') + 1] == 'rec.mp3'
    assert argv[argv.index('-ac') + 1] == '1' and argv[argv.index('-ar') + 1] == '16000'
    assert argv[argv.index('-f') + 1] == 'f32le' and argv[-1] == 'pipe:1'
    channel = sp.ffmpeg_argv('ffmpeg', 'rec.wav', -1.0, 2.0, channel=1)
    assert channel[channel.index('-af') + 1] == 'pan=mono|c0=c1' and '-ac' not in channel
    assert channel[channel.index('-ss') + 1] == '0.000' and channel[channel.index('-t') + 1] == '2.000'


def test_decode_reads_little_endian_floats_and_says_what_failed():
    calls = []

    def run(argv, capture_output, timeout):
        calls.append(argv)
        return SimpleNamespace(returncode=0, stdout=struct.pack('<3f', 0.5, -0.25, 1.0) + b'\x00', stderr=b'')
    out = sp.decode('r.wav', 0.0, 1.0, run=run)
    assert list(out) == [0.5, -0.25, 1.0] and calls[0][0] == 'ffmpeg'
    settings.use(settings.Settings(ffmpeg='/usr/local/bin/ffmpeg'))
    sp.decode('r.wav', 0.0, 1.0, run=run)
    assert calls[1][0] == '/usr/local/bin/ffmpeg'

    def fails(argv, capture_output, timeout):
        return SimpleNamespace(returncode=1, stdout=b'', stderr=b'something\nr.wav: Invalid data found\n')
    with pytest.raises(sp.DecodeError, match='Invalid data found'):
        sp.decode('r.wav', 0.0, 1.0, run=fails)

    def missing(argv, capture_output, timeout):
        raise FileNotFoundError('no ffmpeg')
    with pytest.raises(sp.DecodeError, match='no ffmpeg'):
        sp.decode('r.wav', 0.0, 1.0, run=missing)


def test_a_recording_that_cannot_be_decoded_is_a_refusal():
    from plaid_client.service import Refusal

    def bad(path, start, end, channel):
        raise sp.DecodeError('ffmpeg could not decode the recording (no such channel).')
    with pytest.raises(Refusal, match='no such channel'):
        sp.FfmpegRecording('r.wav', 3, decode_fn=bad).clip(0.0, 1.0, 'x')


def test_ffmpeg_is_found_on_path_or_by_absolute_path(tmp_path, monkeypatch):
    assert 'was not found ("no-such-ffmpeg-here" on PATH)' in sp.ffmpeg_problem('no-such-ffmpeg-here')
    assert 'was not found (/nowhere/ffmpeg)' in sp.ffmpeg_problem('/nowhere/ffmpeg')
    tool = tmp_path / 'ffmpeg'
    tool.write_text('#!/bin/sh\n', encoding='utf-8')
    assert sp.ffmpeg_problem(str(tool)) is not None  # not executable
    tool.chmod(0o755)
    assert sp.ffmpeg_problem(str(tool)) is None
    monkeypatch.setenv('PATH', str(tmp_path))
    assert sp.ffmpeg_problem('ffmpeg') is None


@pytest.mark.skipif(shutil.which('ffmpeg') is None, reason='no ffmpeg on PATH')
def test_a_real_ffmpeg_decodes_a_tiny_synthetic_wav(tmp_path):
    rate, seconds = 8000, 1.0
    samples = [int(10000 * math.sin(2 * math.pi * 440 * i / rate)) for i in range(int(rate * seconds))]
    data = struct.pack(f'<{len(samples)}h', *samples)
    wav = tmp_path / 'tone.wav'
    wav.write_bytes(b'RIFF' + struct.pack('<I', 36 + len(data)) + b'WAVEfmt '
                    + struct.pack('<IHHIIHH', 16, 1, 1, rate, rate * 2, 2, 16) + b'data'
                    + struct.pack('<I', len(data)) + data)
    out = sp.decode(str(wav), 0.25, 0.75, ffmpeg='ffmpeg')
    assert abs(len(out) - 8000) <= 160 and max(abs(x) for x in out) > 0.1
    assert len(sp.decode(str(wav), 5.0, 6.0, ffmpeg='ffmpeg')) == 0


# --- the plug-in's checks -----------------------------------------------------------------

def base_model(folder: Path, config='{}', size=10):
    folder.mkdir(parents=True)
    (folder / 'config.json').write_text(config, encoding='utf-8')
    (folder / 'preprocessor_config.json').write_text('{"sampling_rate": 16000}', encoding='utf-8')
    (folder / 'model.safetensors').write_bytes(b'\0' * size)


def test_preflight_wants_ffmpeg_then_the_base_model(tmp_path, monkeypatch):
    p = MmsPlugin(home=tmp_path)
    settings.use(settings.Settings(ffmpeg='/nowhere/ffmpeg'))
    with pytest.raises(SystemExit, match=r'ffmpeg, which was not found \(/nowhere/ffmpeg\)'):
        p.preflight()
    tool = tmp_path / 'ffmpeg'
    tool.write_text('#!/bin/sh\n', encoding='utf-8')
    tool.chmod(0o755)
    settings.use(settings.Settings(ffmpeg=str(tool)))
    from plaid_models.plugins import base_model as fetch
    calls = []
    monkeypatch.setattr(fetch, 'download', lambda *a: calls.append(a))
    with pytest.raises(SystemExit) as e:
        p.preflight()
    assert calls == [(mms.BASE_MODEL, p.base_folder, mms.LICENCE, mms.DOWNLOAD_FILES)]
    assert 'base-models/mms-1b-all' in str(e.value) and 'config.json, preprocessor_config.json' in str(e.value)
    base_model(p.base_folder)
    p.preflight()


def test_check_installed_names_the_missing_libraries(monkeypatch):
    monkeypatch.setattr(mms, 'missing_libraries', lambda: ['transformers'])
    with pytest.raises(SystemExit, match=r'MMS needs torch, transformers, safetensors and numpy, .*\(transformers\)'):
        MmsPlugin().check_installed()


def test_the_digest_reads_the_configs_and_the_weights_size(tmp_path):
    base_model(tmp_path / 'a')
    base_model(tmp_path / 'b', size=11)
    base_model(tmp_path / 'c', config='{"x": 1}')
    digests = {mms.base_digest(tmp_path / n) for n in 'abc'}
    assert len(digests) == 3 and None not in digests
    assert mms.base_digest(tmp_path / 'nothing') is None


def model_folder(tmp_path, base_folder, vocab=None, digest=None):
    vocab = vocab or mms.build_vocab(['ab'])
    art = tmp_path / 'model'
    art.mkdir()
    (art / mms.VOCAB_FILE).write_text(json.dumps(vocab), encoding='utf-8')
    manifest = mms.manifest_of(base=digest or mms.base_digest(base_folder), vocab=vocab, best_epoch=2,
                               calibration_cer=0.2, epochs=[], device='cpu')
    (art / mms.MANIFEST).write_text(json.dumps(manifest), encoding='utf-8')
    return art


def test_a_model_refuses_another_base_model(tmp_path, capsys):
    p = MmsPlugin(home=tmp_path)
    base_model(p.base_folder)
    art = model_folder(tmp_path, p.base_folder, digest='0' * 16)
    # Anyone who asks reads a plain refusal, with no folder or digest. The
    # server's log has both.
    with pytest.raises(Refusal) as e:
        p.load(art)
    assert str(e.value) == OTHER_BASE and str(tmp_path) not in str(e.value)
    assert 'another copy of facebook/mms-1b-all' in capsys.readouterr().err
    with pytest.raises(Refusal, match='trained again'):
        p._model_files(art)
    assert p._host is None
    manifest = json.loads((art / mms.MANIFEST).read_text())
    assert mms.base_mismatch({**manifest, 'base_model': 'x'}, p.base_folder).startswith('This model was trained on x')
    shutil.rmtree(p.base_folder)
    assert 'is not there' in mms.base_mismatch(manifest, p.base_folder)


def test_a_vocabulary_that_does_not_match_its_manifest_is_refused(tmp_path):
    base_model(tmp_path / 'base')
    art = model_folder(tmp_path, tmp_path / 'base')
    (art / mms.VOCAB_FILE).write_text(json.dumps(['a', 'b']), encoding='utf-8')
    with pytest.raises(RuntimeError, match='does not match'):
        mms.read_model_files(art)


def test_serving_without_ffmpeg_is_refused_before_anything_loads(tmp_path, capsys):
    p = MmsPlugin(home=tmp_path)
    settings.use(settings.Settings(ffmpeg='/nowhere/ffmpeg'))
    with pytest.raises(Refusal) as e:
        p.load_for_serving(tmp_path, 'r1')
    assert str(e.value) == mms.NO_FFMPEG and '/nowhere' not in str(e.value)
    assert '/nowhere/ffmpeg' in capsys.readouterr().err
    assert p._host is None


# --- recordings for training and scoring ---------------------------------------------------

class MediaClient:
    def __init__(self):
        self.asked = []
        outer = self

        class Documents:
            def get_media(self, document_id, to_path=None, **kw):
                outer.asked.append(document_id)
                Path(to_path).write_bytes(b'media of ' + document_id.encode())
                return to_path
        self.documents = Documents()


def test_each_recording_is_downloaded_once_decoded_by_segment_and_deleted(tmp_path):
    client = MediaClient()
    seen = []

    def decode(path, start, end):
        seen.append((Path(path).read_bytes().decode(), start, end))
        return [0.0] * int((end - start) * 10)
    examples = [{'id': 'a', 'document_id': 'd1', 'start': 0.0, 'end': 1.0},
                {'id': 'b', 'document_id': 'd2', 'start': 0.5, 'end': 2.5},
                {'id': 'c', 'document_id': 'd1', 'start': 2.0, 'end': 2.5}]
    out = mms.load_audio(examples, tmp_path / 'media', client, decode, lambda m: None)
    assert client.asked == ['d1', 'd2']
    assert seen == [('media of d1', 0.0, 1.0), ('media of d1', 2.0, 2.5), ('media of d2', 0.5, 2.5)]
    assert {k: len(v) for k, v in out.items()} == {'a': 10, 'b': 20, 'c': 5}
    assert list((tmp_path / 'media').iterdir()) == []


def test_a_recording_that_cannot_be_downloaded_or_decoded_leaves_its_document_out(tmp_path):
    client = MediaClient()
    real = client.documents.get_media

    def get_media(document_id, to_path=None, **kw):
        if document_id == 'gone':
            raise RuntimeError('404 Not Found')
        return real(document_id, to_path=to_path)
    client.documents.get_media = get_media

    def decode(path, start, end):
        if 'corrupt' in Path(path).read_bytes().decode():
            raise sp.DecodeError('ffmpeg could not decode the recording (Invalid data).')
        return [0.0] * 10
    said = []
    examples = [{'id': 'a', 'document_id': 'gone', 'start': 0.0, 'end': 1.0},
                {'id': 'b', 'document_id': 'corrupt', 'start': 0.0, 'end': 1.0},
                {'id': 'c', 'document_id': 'corrupt', 'start': 1.0, 'end': 2.0},
                {'id': 'd', 'document_id': 'fine', 'start': 0.0, 'end': 1.0}]
    out = mms.load_audio(examples, tmp_path / 'media', client, decode, said.append)
    assert list(out) == ['d']
    assert any('gone' in m and '404' in m for m in said)
    assert any('corrupt' in m and 'Invalid data' in m and '2 segments' in m for m in said)
    assert list((tmp_path / 'media').iterdir()) == []


def test_a_test_segment_whose_recording_cannot_be_read_fails_the_scoring(tmp_path, monkeypatch):
    """MR-PLUGINS H2: a model is scored on all its test segments or not at
    all, never on the ones that downloaded, nor on none."""
    p = MmsPlugin(home=tmp_path)
    p.client = object()
    loaded = []
    monkeypatch.setattr(p, 'load', lambda artifact: loaded.append(artifact) or 'model')
    monkeypatch.setattr(p, 'predict', lambda model, clips: ['x' for _ in clips])
    examples = [{'id': 'a', 'document_id': 'd1', 'start': 0.0, 'end': 1.0, 'text': 'x'},
                {'id': 'b', 'document_id': 'd2', 'start': 0.0, 'end': 1.0, 'text': 'y'},
                {'id': 'c', 'document_id': 'd3', 'start': 0.0, 'end': 1.0, 'text': 'z'}]
    # Some recordings read, or none.
    for heard in ({'a': [0.0] * 10}, {}):
        p.forget_scored()
        monkeypatch.setattr(mms, 'load_audio', lambda examples, folder, client, decode, log, heard=heard: heard)
        with pytest.raises(RuntimeError, match=r'recordings of (2|3) test documents could not be read'):
            p.score(tmp_path, examples, lambda m: None)
    with pytest.raises(RuntimeError, match='no test segments'):
        p.score(tmp_path, [], lambda m: None)
    # Nothing was loaded for a score that could not be made.
    assert loaded == []
    p.forget_scored()
    monkeypatch.setattr(mms, 'load_audio', lambda examples, folder, client, decode, log:
                        {e['id']: [0.0] * 10 for e in examples})
    scores = p.score(tmp_path, examples, lambda m: None)
    assert scores['segment_count'] == 3 and [r['id'] for r in scores['sentences']] == ['a', 'b', 'c']


def test_the_incumbent_is_scored_on_the_candidates_decoded_audio_until_forgotten(tmp_path, monkeypatch):
    p = MmsPlugin(home=tmp_path)
    p.client = object()
    loads = []
    monkeypatch.setattr(p, 'load', lambda artifact: str(artifact))
    monkeypatch.setattr(mms, 'load_audio', lambda examples, folder, client, decode, log:
                        loads.append([e['id'] for e in examples]) or {e['id']: [0.0] * 10 for e in examples})
    monkeypatch.setattr(p, 'predict', lambda model, clips: ['x' for _ in clips])
    held = [{'id': 'a', 'document_id': 'd1', 'start': 0.0, 'end': 1.0, 'text': 'x'}]
    p.score(tmp_path / 'candidate', held, lambda m: None)
    p.score(tmp_path / 'incumbent', held, lambda m: None)
    assert loads == [['a']]
    other = [{**held[0], 'end': 2.0}]
    p.score(tmp_path / 'candidate', other, lambda m: None)
    assert loads == [['a'], ['a']]
    p.forget_scored()
    assert p._scored is None
    p.score(tmp_path / 'candidate', other, lambda m: None)
    assert len(loads) == 3


def test_the_trained_recipe_is_the_manifests_counts(tmp_path):
    trn = [{'id': 'a', 'start': 0.0, 'end': 1.25}, {'id': 'b', 'start': 2.0, 'end': 3.0}]
    manifest = mms.manifest_of(base='x', vocab=list(mms.SPECIALS), best_epoch=1, calibration_cer=0.5, epochs=[],
                               device='cpu', trained=mms.trained_counts(trn, trn[:1], 4))
    (tmp_path / mms.MANIFEST).write_text(json.dumps(manifest))
    assert MmsPlugin.trained_recipe(tmp_path) == [
        ('model', 'trainSegments', 2), ('model', 'calibrationSegments', 1), ('model', 'trainSeconds', 2.2),
        ('model', 'segmentsWithoutAudio', 4), ('model', 'segmentsTextTooLong', 0)]
    manifest['trained'] = mms.trained_counts(trn, trn[:1], 4, 3)
    (tmp_path / mms.MANIFEST).write_text(json.dumps(manifest))
    assert ('model', 'segmentsTextTooLong', 3) in MmsPlugin.trained_recipe(tmp_path)


#: The front end of MMS 1B's config.json (wav2vec 2.0's).
CONV = {'conv_kernel': [10, 3, 3, 3, 3, 2, 2], 'conv_stride': [5, 2, 2, 2, 2, 2, 2], 'add_adapter': False}


def test_a_segment_with_more_text_than_its_audio_has_frames_is_counted_and_left_out():
    """MR-PLUGINS L4: a segment of 0.3 s holds 14 frames, so a text of
    more than 14 characters (or fewer, with doubled letters) teaches CTC
    nothing."""
    assert mms.frame_count(16000, CONV) == 49 and mms.frame_count(4800, CONV) == 14
    assert mms.frame_count(100, CONV) == 0
    assert mms.ctc_length([3, 3, 4]) == 4 and mms.ctc_length([]) == 0
    vocab = mms.build_vocab(['abcdefghijklmnop'])
    assert mms.fits_ctc(4800, 'abcdefghijklmn', vocab, CONV)
    assert not mms.fits_ctc(4800, 'abcdefghijklmno', vocab, CONV)
    # A doubled letter needs a blank between its two frames.
    assert not mms.fits_ctc(4800, 'aabcdefghijklm', vocab, CONV)
    assert mms.frame_count(16000, {**CONV, 'add_adapter': True, 'num_adapter_layers': 1, 'adapter_stride': 2}) == 25


def test_the_recipe_records_ffmpegs_version_and_huggingface_hubs(tmp_path):
    fake = tmp_path / 'ffmpeg'
    fake.write_text('#!/bin/sh\necho "ffmpeg version 6.1.1-3ubuntu5 Copyright (c) 2000-2023"\n')
    fake.chmod(0o755)
    settings.use(settings.Settings(ffmpeg=str(fake)))
    rows = {(g, k): v for g, k, v in MmsPlugin(home=tmp_path).recipe(EXAMPLES)}
    assert rows[('libraries', 'ffmpeg')] == '6.1.1-3ubuntu5' and ('libraries', 'huggingface-hub') in rows
    settings.use(settings.Settings(ffmpeg=str(tmp_path / 'none')))
    assert mms.ffmpeg_version(str(tmp_path / 'none')) is None


def test_scoring_needs_the_trainers_client(tmp_path):
    with pytest.raises(RuntimeError, match='no client'):
        MmsPlugin(home=tmp_path).score(tmp_path, [], lambda m: None)


def test_the_trainer_gives_the_plugin_its_client(tmp_path):
    import igt_fake as F
    from plaid_models.home import Home
    from plaid_models.trainer import Trainer
    client = F.FakeClient(F.project(alignment=True), [])
    plugin = MmsPlugin(home=tmp_path)
    Trainer(client, Home(tmp_path / 'home'), Plugins(made={'mms': plugin}), None, speech_plugin='mms')
    assert plugin.client is client


# --- serving: one base model, adapters swapped in -----------------------------------------

class FakeBackend:
    def __init__(self):
        self.calls = []
        self.bases = 0

    def open_base(self):
        self.bases += 1
        self.calls.append(('open_base',))
        return {'base': self.bases, 'weights': None}, 'extractor'

    def read_adapter(self, path):
        self.calls.append(('read_adapter', str(path)))
        return f'weights of {path}'

    def activate(self, model, weights):
        self.calls.append(('activate', weights))
        model['weights'] = weights


def test_adapters_share_one_base_swapped_in_and_the_last_one_drops_it():
    b = FakeBackend()
    host = mms.SpeechHost(b)
    host.attach('a', Path('/m/a'))
    host.attach('b', Path('/m/b'))
    host.attach('a', Path('/m/a'))  # already there: nothing
    assert b.calls == [('read_adapter', '/m/a'), ('open_base',), ('read_adapter', '/m/b')]
    b.calls.clear()
    assert host.run('b', lambda m, ex: (m['weights'], ex)) == ('weights of /m/b', 'extractor')
    host.run('b', lambda m, ex: None)  # in already: no copy
    host.run('a', lambda m, ex: None)
    assert b.calls == [('activate', 'weights of /m/b'), ('activate', 'weights of /m/a')]
    host.detach('a')
    assert host.active is None and host.model is not None
    b.calls.clear()
    host.run('b', lambda m, ex: None)
    assert b.calls == [('activate', 'weights of /m/b')]
    host.detach('b')
    assert host.model is None and host.extractor is None and host.adapters == {}
    with pytest.raises(RuntimeError, match='unloaded'):
        host.run('b', lambda m, ex: None)
    host.attach('c', Path('/m/c'))
    assert b.bases == 2


def test_a_bad_adapter_file_opens_no_base():
    class Bad(FakeBackend):
        def read_adapter(self, path):
            raise OSError('no such file')
    b = Bad()
    host = mms.SpeechHost(b)
    with pytest.raises(OSError):
        host.attach('a', Path('/m/a'))
    assert b.bases == 0 and host.model is None


class AdapterModel:
    """A model as ``_load_adapter_weights`` reads it."""
    KEYS = ('wav2vec2.encoder.layers.0.adapter_layer.linear_1.weight', 'lm_head.weight', 'lm_head.bias')

    def __init__(self):
        self.loaded = None

    def _get_adapters(self):
        return {k: None for k in self.KEYS}

    def load_state_dict(self, weights, strict=True):
        self.loaded = dict(weights)


def test_an_adapter_file_must_hold_every_adapter_weight_and_nothing_else():
    m = AdapterModel()
    mms._load_adapter_weights(m, {k: 1 for k in AdapterModel.KEYS})
    assert set(m.loaded) == set(AdapterModel.KEYS)
    for weights in ({}, {'lm_head.weight': 1, 'lm_head.bias': 1},
                    {**{k: 1 for k in AdapterModel.KEYS}, 'wav2vec2.feature_projection.weight': 1}):
        m = AdapterModel()
        with pytest.raises(RuntimeError, match='adapter weights'):
            mms._load_adapter_weights(m, weights)
        assert m.loaded is None


def test_an_adapter_that_fails_to_go_in_leaves_no_model_active():
    class Failing(FakeBackend):
        def activate(self, model, weights):
            if weights == 'weights of /m/b':
                model['weights'] = 'half of b'
                raise RuntimeError('bad adapter')
            super().activate(model, weights)
    host = mms.SpeechHost(Failing())
    host.attach('a', Path('/m/a'))
    host.attach('b', Path('/m/b'))
    host.run('a', lambda m, ex: None)
    with pytest.raises(RuntimeError, match='bad adapter'):
        host.run('b', lambda m, ex: None)
    assert host.active is None
    assert host.run('a', lambda m, ex: m['weights']) == 'weights of /m/a'


def test_transcription_holds_the_lock_across_projects():
    host = mms.SpeechHost(FakeBackend())
    host.attach('a', Path('/m/a'))
    host.attach('b', Path('/m/b'))
    inside, release, order = threading.Event(), threading.Event(), []

    def slow(m, ex):
        inside.set()
        release.wait(5)
        order.append('a')
    t = threading.Thread(target=lambda: host.run('a', slow))
    t.start()
    inside.wait(5)
    u = threading.Thread(target=lambda: host.run('b', lambda m, ex: order.append('b')))
    u.start()
    u.join(0.2)
    assert order == [] and u.is_alive()
    release.set()
    t.join(5)
    u.join(5)
    assert order == ['a', 'b']


def test_the_cache_counts_the_base_once_and_evicting_detaches():
    from plaid_models.cache import ModelCache
    host = mms.SpeechHost(FakeBackend())

    def adapter(name):
        host.attach(name, Path(f'/m/{name}'))
        return mms.MmsAdapter(host, name, ['<blank>', '<unk>', '<space>'], {}, 'cpu')

    class Other:
        pass
    c = ModelCache(capacity=2, on_free=lambda: None)
    for name in ('a', 'b', 'c'):
        with c.using(name, lambda name=name: adapter(name)):
            pass
    assert c.loaded() == ['a', 'b', 'c'] and set(host.adapters) == {'a', 'b', 'c'}
    with c.using('cwomp', Other):
        pass
    with c.using('cwomp2', Other):
        pass
    assert c.dropped == ['a', 'b', 'c'] and host.adapters == {} and host.model is None


def test_a_served_model_predicts_through_the_host(tmp_path, monkeypatch):
    p = MmsPlugin(home=tmp_path)
    base_model(p.base_folder)
    tool = tmp_path / 'ffmpeg'
    tool.write_text('#!/bin/sh\n', encoding='utf-8')
    tool.chmod(0o755)
    settings.use(settings.Settings(ffmpeg=str(tool)))
    art = model_folder(tmp_path, p.base_folder)
    b = FakeBackend()
    monkeypatch.setattr(mms, 'TorchBackend', lambda plugin: b)
    one = p.load_for_serving(art, '20261213T031209Z-1a2b')
    two = p.load_for_serving(art, '20261214T000000Z-ffff')
    assert one.shares is two.shares and one.name.startswith('run_20261213T031209Z_1a2b') and one.cache_weight == 0
    assert one.vocab == mms.build_vocab(['ab'])
    seen = []
    monkeypatch.setattr(MmsPlugin, '_transcribe', staticmethod(
        lambda m, ex, arrays, vocab, device, size: seen.append((m['weights'], len(arrays), size)) or ['ab']))
    assert p.predict(two, [sp.Clip(0.0, 1.0, [0.0] * 4)]) == ['ab']
    assert seen == [(f'weights of {art}', 1, 4)]


def test_a_model_loaded_again_before_its_dropped_copy_closes_keeps_its_adapter(tmp_path, monkeypatch):
    """The cache closes a dropped model after it lets go of its lock, so a
    request may load the same run again first: the late close must not take
    the new copy's adapter, or the base, away."""
    p = MmsPlugin(home=tmp_path)
    base_model(p.base_folder)
    tool = tmp_path / 'ffmpeg'
    tool.write_text('#!/bin/sh\n', encoding='utf-8')
    tool.chmod(0o755)
    settings.use(settings.Settings(ffmpeg=str(tool)))
    art = model_folder(tmp_path, p.base_folder)
    monkeypatch.setattr(mms, 'TorchBackend', lambda plugin: FakeBackend())
    monkeypatch.setattr(MmsPlugin, '_transcribe', staticmethod(lambda m, ex, arrays, vocab, device, size: ['ab']))
    old = p.load_for_serving(art, 'r1')
    new = p.load_for_serving(art, 'r1')
    old.close()
    assert p.predict(new, [sp.Clip(0.0, 1.0, [0.0] * 4)]) == ['ab']
    assert p._host.model is not None


# --- recipe, settings, about, imports ----------------------------------------------------------

EXAMPLES = [{'id': f's{i}', 'document_id': 'd', 'start': float(i), 'end': i + 1.5, 'text': 'ab ç'}
            for i in range(12)]


def test_recipe_rows_hold_no_path(tmp_path):
    p = MmsPlugin(home=tmp_path)
    rows = {(g, k): v for g, k, v in p.recipe(EXAMPLES)}
    assert rows[('model', 'baseModel')] == 'facebook/mms-1b-all' and rows[('model', 'vocabularySize')] == 6
    assert rows[('model', 'trainSegments')] + rows[('model', 'calibrationSegments')] == 12
    assert rows[('model', 'calibrationSegments')] == 2 and rows[('training', 'learningRate')] == 1e-3
    assert rows[('environment', 'device')] == 'cpu' and ('libraries', 'transformers') in rows
    assert not any(isinstance(v, str) and str(tmp_path) in v for v in rows.values())


def test_a_recipe_names_ffmpeg_by_its_file_name_alone():
    from plaid_models.recipe import settings_rows
    rows = dict(((g, k), v) for g, k, v in settings_rows(settings.Settings(ffmpeg='/opt/media/bin/ffmpeg')))
    assert rows[('settings', 'ffmpeg')] == 'ffmpeg'
    assert rows[('settings', 'mms.learning_rate')] == 1e-3


def test_settings_have_an_mms_table_and_an_ffmpeg_string(tmp_path):
    path = tmp_path / 'settings.toml'
    path.write_text('ffmpeg = "/opt/bin/ffmpeg"\nspeech_minimum_segments = 50\n'
                    'speech_longest_segment_seconds = 20.5\n[mms]\nepochs = 5\nbatch_size = 2\n', encoding='utf-8')
    s = settings.load(path)
    assert (s.ffmpeg, s.speech_minimum_segments, s.speech_longest_segment_seconds) == ('/opt/bin/ffmpeg', 50, 20.5)
    assert (s.mms.epochs, s.mms.batch_size, s.mms.learning_rate) == (5, 2, 1e-3)
    for text, message in [('ffmpeg = ""', 'ffmpeg must be a non-empty string'),
                          ('ffmpeg = 3', 'ffmpeg must be a non-empty string'),
                          ('speech_minimum_segments = 1', 'speech_minimum_segments must be at least 2'),
                          ('speech_longest_segment_seconds = 0.3', 'must be above 0.3'),
                          ('[mms]\nlearning_rate = 0', 'mms.learning_rate must be above 0'),
                          ('[mms]\nmethod = "full"', 'unknown setting mms.method')]:
        path.write_text(text + '\n', encoding='utf-8')
        with pytest.raises(SystemExit, match=message):
            settings.load(path)


def test_about_names_the_paper_and_the_licence_and_the_status_carries_it():
    about = MmsPlugin.about
    assert about['url'] == 'https://jmlr.org/papers/v25/23-1318.html'
    assert about['citation'].startswith('Pratap et al. 2024. Scaling speech technology to 1,000+ languages.')
    assert about['licence'] == 'CC-BY-NC 4.0' and 'CC-BY-NC 4.0' in about['description']
    st = build_status(['u'], {}, {}, tasks={'u': 'speech-to-text'}, abouts={'u': about})
    assert st['units']['u']['about'] == about


def test_the_plugin_is_made_from_the_command_line(tmp_path):
    from plaid_models import cli
    args = cli.parser().parse_args(['train', '--url', 'http://x', '--token-file', 't', '--home', str(tmp_path),
                                    '--speech-plugin', 'mms', '--mms-device', 'cpu'])
    p = Plugins(args).get('mms')
    assert p.base_folder == tmp_path / 'base-models' / 'mms-1b-all' and p.device == 'cpu'
    assert p.task == 'speech-to-text' and [x['key'] for x in p.parameters()] == ['overwrite']


def test_importing_the_plugin_loads_no_model_library():
    repo = Path(__file__).resolve().parents[2]
    env = {**os.environ, 'PYTHONPATH': f'{repo}/plaid-client-py/src:{repo}/plaid-models/src'}
    code = ('import sys, plaid_models.cli, plaid_models.serve, plaid_models.plugins.mms as m; '
            'm.MmsPlugin(device="cpu").recipe([{"id": "a", "document_id": "d", "start": 0.0, "end": 1.0, "text": "x"}] * 3); '
            'print(sorted(x for x in ("torch", "transformers", "safetensors", "numpy") if x in sys.modules))')
    out = subprocess.run([sys.executable, '-c', code], env=env, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip() == '[]'


def test_a_model_whose_test_recordings_cannot_be_read_never_goes_into_use(tmp_path, monkeypatch):
    """MR-PLUGINS H2 through a whole pass: the training fails with the
    scoring's reason, first model or not, and no model is in use."""
    import igt_fake as F
    from plaid_models.home import Home
    from plaid_models.trainer import Trainer

    class Stub(MmsPlugin):
        def preflight(self):
            pass

        def train(self, examples, workdir, ctx, log):
            staged = Path(workdir) / 'model'
            staged.mkdir(parents=True)
            (staged / mms.MANIFEST).write_text('{}', encoding='utf-8')
            return staged

        def load(self, artifact):
            return 'model'

        def predict(self, model, clips):
            return ['x' for _ in clips]

    monkeypatch.setattr(mms, 'load_audio', lambda examples, folder, client, decode, log: {})
    settings.use(settings.Settings(speech_minimum_segments=10))
    words = ['ev', 'su', 'gel', 'kedi']
    docs = [F.speech_document(f'd{i}', [(t, k * 2.0, k * 2.0 + 1.0, 'human') for k, t in enumerate(words)])
            for i in range(12)]
    client = F.FakeClient(F.project({'igt': {'trainedModels': {'fields': {F.ALIGN: True}}}}, alignment=True), docs)
    home = Home(tmp_path / 'home')
    Trainer(client, home, Plugins(made={'mms': Stub(home=tmp_path)}), 'lookup', speech_plugin='mms',
            log=lambda m: None).run()
    [run] = [r for r in home.records.runs() if r['field_id'] == F.ALIGN]
    assert run['status'] == 'failed' and 'could not be read' in run['reason']
    assert home.records.active(F.PID, F.ALIGN) is None
