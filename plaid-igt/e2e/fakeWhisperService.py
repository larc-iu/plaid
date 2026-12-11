"""The bundled Whisper transcription service (services/igt_transcribe_whisper.py),
run for real against a spec's core with Whisper itself replaced at its one
seam: the model "hears" the segments in the JSON file FAKE_WHISPER_SEGMENTS
names, read again at each run, so a spec can change what a second run hears.
Every other step is the service's own: the request, the document lock, the
download of the recording, the write and the result.

    FAKE_WHISPER_SEGMENTS=heard.json PLAID_SERVICE_TOKEN=... \\
        python fakeWhisperService.py PROJECT_ID --url http://127.0.0.1:PORT

The file holds a list of ``{"text", "start", "end"}``, or ``{"segments":
[...], "delay": seconds}`` for a model that takes that long to hear them,
so a spec can act while the run holds the document. Needs numpy (the
plaid-agent env has it) and PYTHONPATH on this checkout's plaid-client-py.
"""

import importlib.util
import json
import os
import pathlib
import sys
import time
import types

import numpy as np

SERVICES = pathlib.Path(__file__).resolve().parent.parent / 'services'
SEGMENTS = os.environ['FAKE_WHISPER_SEGMENTS']


class _Model:
    device = 'cpu'
    is_multilingual = True
    dims = types.SimpleNamespace(n_mels=80)

    def detect_language(self, mel):
        return None, {'es': 1.0}

    def transcribe(self, audio_path, **options):
        with open(SEGMENTS, encoding='utf-8') as f:
            heard = json.load(f)
        if isinstance(heard, dict):
            time.sleep(heard.get('delay', 0))
            heard = heard['segments']
        return {'segments': [{'avg_logprob': -0.2, 'no_speech_prob': 0.01, **s} for s in heard]}


class _Mel:
    def to(self, device):
        return self


whisper = types.ModuleType('whisper')
whisper.load_model = lambda name: _Model()
whisper.load_audio = lambda path: np.zeros(16000 * 6, dtype='float32')
whisper.audio = types.SimpleNamespace(N_SAMPLES=480000, N_FRAMES=3000)
whisper.log_mel_spectrogram = lambda samples, n_mels, padding=0: _Mel()
whisper.pad_or_trim = lambda mel, n: _Mel()
sys.modules['whisper'] = whisper

spec = importlib.util.spec_from_file_location('igt_transcribe_whisper', SERVICES / 'igt_transcribe_whisper.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

from plaid_client import PlaidClient  # noqa: E402

module.WhisperASRService.get_client = staticmethod(
    lambda url: PlaidClient(url, os.environ['PLAID_SERVICE_TOKEN']))

if __name__ == '__main__':
    module.WhisperASRService().run(sys.argv[1:])
