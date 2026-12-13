"""The translation memory plug-in: for each sentence, the translation of the
training sentence that shares the most words with it (ties to the earlier
one), and nothing when none shares a word. It runs on a CPU in a moment, so
it exercises the whole translation pipeline in tests and on a server
without a GPU, and its score is the baseline a learned model should beat.
It reads no glosses.
"""

import json
from pathlib import Path
from typing import List

from plaid_client import TASKS

from ..tasks import TRANSLATION
from . import translation as tr

ARTIFACT_FILE = 'memory.json'


def best_match(memory: List[dict], words: List[str]) -> str:
    """The translation of the remembered sentence sharing the most distinct
    words with ``words``, or '' when none shares one."""
    wanted = set(words)
    best, best_n = '', 0
    for entry in memory:
        n = len(wanted & set(entry['words']))
        if n > best_n:
            best, best_n = entry['translation'], n
    return best


class MemoryPlugin:
    name = 'memory'
    task = TRANSLATION
    version = '1'
    examples_version = '1'
    training_version = '1'
    display_name = 'Translation memory'
    about = {'name': 'Translation memory',
             'description': 'Gives each sentence the translation of the training sentence that shares the '
                            'most words with it. It learns nothing else, and is here for testing.'}
    tasks = [TASKS.TRANSLATE]

    @classmethod
    def add_arguments(cls, parser) -> None:
        pass

    @classmethod
    def from_args(cls, args) -> 'MemoryPlugin':
        return cls()

    def parameters(self) -> List[dict]:
        return tr.parameters(glosses=False)

    def language_problem(self, tag):
        return None if tag else 'no-language'

    def examples(self, doc, ctx) -> List[dict]:
        return tr.translation_examples(doc, ctx)

    def recipe(self, examples, language) -> list:
        return [('environment', 'device', 'cpu')]

    def train(self, examples, workdir: Path, ctx, log) -> Path:
        artifact = Path(workdir) / 'model'
        artifact.mkdir(parents=True, exist_ok=True)
        memory = [{'words': e['words'], 'translation': e['translation']} for e in examples]
        (artifact / ARTIFACT_FILE).write_text(json.dumps(memory, ensure_ascii=False), encoding='utf-8')
        log(f'{len(memory)} sentences remembered.')
        return artifact

    def load(self, artifact: Path) -> List[dict]:
        return json.loads((Path(artifact) / ARTIFACT_FILE).read_text(encoding='utf-8'))

    def predict(self, model, inputs) -> List[str]:
        return [best_match(model, words) for words, _glosses in inputs]

    def score(self, artifact: Path, examples, log) -> dict:
        model = self.load(artifact)
        return tr.score(list(examples), self.predict(model, tr.inputs_of(list(examples))))

    def handle(self, model, request_data, response_helper, ctx) -> None:
        tr.translate_request(ctx.client, ctx, request_data, response_helper,
                             predict=lambda inputs: self.predict(model, inputs), version=self.version,
                             model=f'{self.name}@{self.version}', label='Translation memory', gloss_field_id=None)
