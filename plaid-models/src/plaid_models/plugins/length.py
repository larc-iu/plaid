"""The length plug-in, a speech-to-text baseline for tests: each segment
gets the text of the training segment whose length is nearest its own (ties
to the earlier one in the training's order). It hears no audio, so it needs
no ffmpeg, no download and no GPU, and runs the whole speech-to-text
pipeline in a moment. Its score is the floor a model that listens should
beat by far.
"""

import json
from pathlib import Path
from typing import List

from plaid_client import TASKS

from ..tasks import SPEECH
from . import speech as sp

ARTIFACT_FILE = 'lengths.json'


def nearest_text(memory: List[dict], duration: float) -> str:
    """The text of the remembered segment nearest ``duration`` in length, or '' with none."""
    best, best_gap = '', None
    for entry in memory:
        gap = abs(entry['duration'] - duration)
        if best_gap is None or gap < best_gap:
            best, best_gap = entry['text'], gap
    return best


class LengthPlugin:
    name = 'length'
    task = SPEECH
    version = '1'
    examples_version = '1'
    training_version = '1'
    display_name = 'Length match'
    #: It reads no samples: a request downloads and decodes nothing.
    decodes_audio = False
    about = {'name': 'Length match',
             'description': 'Gives each segment the text of the training segment closest to it in length. It '
                            'does not listen to the recording, and is here for testing.'}
    tasks = [TASKS.TRANSCRIBE]

    @classmethod
    def add_arguments(cls, parser) -> None:
        pass

    @classmethod
    def from_args(cls, args) -> 'LengthPlugin':
        return cls()

    def parameters(self) -> List[dict]:
        return sp.parameters()

    def examples(self, doc, ctx) -> List[dict]:
        return sp.speech_examples(doc, ctx)

    def recipe(self, examples) -> list:
        return [('environment', 'device', 'cpu')]

    def train(self, examples, workdir: Path, ctx, log) -> Path:
        artifact = Path(workdir) / 'model'
        artifact.mkdir(parents=True, exist_ok=True)
        memory = [{'duration': e['end'] - e['start'], 'text': e['text']} for e in examples]
        (artifact / ARTIFACT_FILE).write_text(json.dumps(memory, ensure_ascii=False), encoding='utf-8')
        log(f'{len(memory)} segments remembered.')
        return artifact

    def load(self, artifact: Path) -> List[dict]:
        return json.loads((Path(artifact) / ARTIFACT_FILE).read_text(encoding='utf-8'))

    def predict(self, model, clips) -> List[str]:
        return [nearest_text(model, c.duration) for c in clips]

    def score(self, artifact: Path, examples, log) -> dict:
        examples = list(examples)
        clips = [sp.Clip(e['start'], e['end']) for e in examples]
        return sp.score(examples, self.predict(self.load(artifact), clips))

    def handle(self, model, request_data, response_helper, ctx) -> None:
        sp.transcribe_request(ctx.client, ctx, request_data, response_helper,
                              transcribe=lambda clips: self.predict(model, clips), decodes_audio=False,
                              version=self.version, model=f'{self.name}@{self.version}',
                              label='Length match transcription')
