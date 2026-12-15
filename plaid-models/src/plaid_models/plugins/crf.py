"""The CRF plug-in: a conditional random field over each sentence's units,
trained with python-crfsuite on a CPU in seconds, for any word or morpheme
field (``plugins.tagging`` reads the units, their features and the write
contract). It needs the ``crf`` extra (``python-crfsuite``), imported only
when a model trains or loads, so the package works without it.

Its training settings are fixed here, not settings: L1 and L2
regularisation of crfsuite's L-BFGS training, and at most so many
iterations. A recipe records all three.
"""

import importlib.util
from pathlib import Path
from typing import List

from plaid_client import TASKS

from ..recipe import library_version
from ..tasks import TAG
from . import tagging as tg

ARTIFACT_FILE = 'model.crfsuite'
#: The library's import name, and its distribution's name for its version.
LIBRARY, DISTRIBUTION = 'pycrfsuite', 'python-crfsuite'
C1 = 0.1
C2 = 0.01
MAX_ITERATIONS = 100


class CrfPlugin:
    name = 'crf'
    task = TAG
    version = '1'
    examples_version = '1'
    training_version = '1'
    display_name = 'CRF tagger'
    about = {'name': 'CRF tagger',
             'description': "Gives each word or morpheme a value, learned from the field's values in the "
                            'training sentences, the forms around it and, for a morpheme, its gloss and type.'}
    #: A ``tag`` service: it fills one field where it is empty (``writes: [field]``).
    tasks: List[str] = [TASKS.TAG]

    @classmethod
    def add_arguments(cls, parser) -> None:
        pass

    @classmethod
    def from_args(cls, args) -> 'CrfPlugin':
        return cls()

    def check_installed(self) -> None:
        if importlib.util.find_spec(LIBRARY) is None:
            raise SystemExit("The CRF tagger needs the plaid-models[crf] extra, which this Python lacks "
                             f"({LIBRARY}). Install it: pip install 'larc-plaid-models[crf]'.")

    def parameters(self) -> List[dict]:
        """None: it fills only units with no value, so there is nothing to overwrite."""
        return []

    def examples(self, doc, ctx) -> List[dict]:
        return tg.tag_examples(doc, ctx)

    def recipe(self, examples) -> list:
        return [('model', 'c1', C1), ('model', 'c2', C2), ('model', 'maxIterations', MAX_ITERATIONS),
                ('model', 'trainUnits', sum(len(e['units']) for e in examples)),
                ('environment', 'device', 'cpu'),
                ('libraries', DISTRIBUTION, library_version(DISTRIBUTION))]

    def train(self, examples, workdir: Path, ctx, log) -> Path:
        import pycrfsuite
        trainer = pycrfsuite.Trainer(verbose=False)
        for e in examples:
            trainer.append(tg.features(e['units']), [u['value'] for u in e['units']])
        trainer.set_params({'c1': C1, 'c2': C2, 'max_iterations': MAX_ITERATIONS})
        artifact = Path(workdir) / 'model'
        artifact.mkdir(parents=True, exist_ok=True)
        trainer.train(str(artifact / ARTIFACT_FILE))
        log(f'{sum(len(e["units"]) for e in examples)} units in {len(examples)} sentences.')
        return artifact

    def load(self, artifact: Path):
        import pycrfsuite
        tagger = pycrfsuite.Tagger()
        tagger.open(str(Path(artifact) / ARTIFACT_FILE))
        return tagger

    def predict(self, model, sentences: List[List[dict]]) -> List[List[str]]:
        return [model.tag(tg.features(units)) for units in sentences]

    def score(self, artifact: Path, examples, log) -> dict:
        examples = list(examples)
        return tg.score(examples, self.predict(self.load(artifact), [e['units'] for e in examples]))

    def handle(self, model, request_data, response_helper, ctx) -> None:
        tg.tag_request(ctx.client, ctx, request_data, response_helper,
                       predict=lambda sentences: self.predict(model, sentences), version=self.version,
                       model=f'{self.name}@{self.version}', label='CRF tagging')
