"""The lookup plug-in: for each word form, the analysis (segmentation and
glosses) people gave it most often on the train side. A form it never saw
gets nothing. It runs on a CPU in a moment, so it exercises the whole
pipeline in tests, and its score is the baseline a learned model should
beat.

It reads training data by CWoMP's rule: a sentence counts only when every
word's morphemes and their glosses were made or verified by a person.
"""

import json
from collections import Counter
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from plaid_client import TASKS, Param
from plaid_client.provenance import HUMAN, VERIFIED, prov_state
from plaid_client.service import machine_detail
from plaid_client.workflows.igt import clitic_types, derive, gloss_of, morph_type
from plaid_client.workflows.igt.analyze import begin_analysis, finish_analysis, read_analysis_request
from plaid_client.workflows.igt.glossing import is_clitic

from ..metrics import analysis_scores
from ..reports import join_morphemes
from . import FieldContext, RequestContext
from .cwomp_model import morph_form

ARTIFACT_FILE = 'lookup.json'


def joiners_for(types: List[Optional[str]]) -> List[str]:
    """``=`` on a clitic's side of its boundary, ``-`` elsewhere."""
    def side(t):
        t = (t or '').lower()
        if not is_clitic(t):
            return None
        return 'pro' if 'pro' in t else 'en'
    sides = [side(t) for t in types]
    return ['=' if sides[i] == 'pro' or sides[i + 1] == 'en' else '-' for i in range(len(types) - 1)]


def trusted_word(w, gloss_layer_id, entry_types) -> Optional[dict]:
    """A word's analysis when a person made or verified every piece, else None."""
    segments, glosses, types = [], [], []
    for m in w['morphs']:
        meta = m.get('metadata') or {}
        if not m.get('virtual') and prov_state(meta) not in (HUMAN, VERIFIED):
            return None
        sp = gloss_of(w, m, gloss_layer_id)
        if sp is None or prov_state(sp.get('metadata')) not in (HUMAN, VERIFIED):
            return None
        gloss = (sp.get('value') or '').strip()
        form = morph_form(w, m)
        if not gloss or not form:  # no analysis, as CWoMP's trusted_analysis says
            return None
        segments.append(form)
        glosses.append(gloss)
        types.append(morph_type(w, m, entry_types))
    if not segments:
        return None
    return {'form': w['surface'], 'segments': segments, 'glosses': glosses, 'joiners': joiners_for(types)}


def as_text(a: dict) -> dict:
    """An analysis as a report shows it: morphemes and glosses, each joined
    by the analysis's own joiners."""
    return {'morphemes': join_morphemes(a['segments'], a['joiners']),
            'glosses': join_morphemes(a['glosses'], a['joiners'])}


def key_of(word: dict) -> str:
    return json.dumps([word['segments'], word['glosses'], word['joiners']], ensure_ascii=False)


class LookupPlugin:
    name = 'lookup'
    version = '1'
    # 2: a morpheme form a person emptied is no analysis, never the word.
    examples_version = '2'
    training_version = '1'
    display_name = 'Lookup'
    about = {'name': 'Lookup',
             'description': 'Gives each word the analysis it most often had in the training sentences. '
                            'It learns nothing else, and is here for testing.'}
    tasks = [TASKS.ANALYZE]

    @classmethod
    def add_arguments(cls, parser) -> None:
        pass

    @classmethod
    def from_args(cls, args) -> 'LookupPlugin':
        return cls()

    def parameters(self) -> List[dict]:
        return [Param.boolean('overwrite', 'Overwrite human-edited annotations', default=False,
                              description='Also replace copied analyses and ones a person made or verified.')]

    def examples(self, doc: dict, ctx: FieldContext) -> List[dict]:
        sentences, gloss_layer_id = derive(doc, *ctx.shape.layers, gloss_field=ctx.field_name)
        out = []
        for s in sentences:
            words = [trusted_word(w, gloss_layer_id, ctx.entry_types) for w in s['words']]
            if words and all(words):
                out.append({'id': s['id'], 'words': words})
        return out

    def recipe(self, examples) -> list:
        """No hyperparameter: it only counts."""
        return [('environment', 'device', 'cpu')]

    def train(self, examples, workdir: Path, ctx, log) -> Path:
        counts: Dict[str, Counter] = {}
        for ex in examples:
            for w in ex['words']:
                counts.setdefault(w['form'], Counter())[key_of(w)] += 1
        artifact = Path(workdir) / 'model'
        artifact.mkdir(parents=True, exist_ok=True)
        (artifact / ARTIFACT_FILE).write_text(
            json.dumps({f: dict(c) for f, c in sorted(counts.items())}, ensure_ascii=False, indent=0),
            encoding='utf-8')
        log(f'{len(counts)} word forms.')
        return artifact

    def load(self, artifact: Path) -> Dict[str, Tuple[dict, float]]:
        """{form: (analysis, its share of the form's analyses)}."""
        counts = json.loads((Path(artifact) / ARTIFACT_FILE).read_text(encoding='utf-8'))
        out = {}
        for form, c in counts.items():
            # The most frequent, ties to the first in sorted order, so a model reads the same every time.
            best = max(sorted(c), key=lambda k: c[k])
            segments, glosses, joiners = json.loads(best)
            out[form] = ({'segments': segments, 'glosses': glosses, 'joiners': joiners},
                         c[best] / sum(c.values()))
        return out

    def score(self, artifact: Path, examples, log) -> dict:
        model = self.load(artifact)
        words = right = 0
        sentences, analyses = [], []
        for ex in examples:
            row, pairs = [], []
            for w in ex['words']:
                words += 1
                got = model.get(w['form'])
                ok = bool(got) and key_of(got[0]) == key_of(w)
                right += ok
                row.append({'form': w['form'], 'expected': as_text(w),
                            'predicted': as_text(got[0]) if got else None, 'correct': ok})
                pairs.append({'expected_segments': w['segments'], 'expected_glosses': w['glosses'],
                              'predicted_segments': got[0]['segments'] if got else [],
                              'predicted_glosses': got[0]['glosses'] if got else []})
            sentences.append({'id': ex['id'], 'words': row})
            analyses.append(pairs)
        return {'word_accuracy': right / words if words else None, 'words': words, 'correct': right,
                **analysis_scores(analyses), 'sentences': sentences}

    def handle(self, model, request_data: dict, response_helper, ctx: RequestContext) -> None:
        client = ctx.client
        # It reads no translation, and declares no parameter for one.
        request_data['translation_field'] = ''
        request = read_analysis_request(client, request_data, response_helper)
        if request is None:
            return
        with begin_analysis(client, response_helper, request, fetch_percent=10) as run:
            if run is None or not run.choose_targets():
                return
            plans, replaced = [], 0
            for s, idxs in run.targets:
                for i in idxs:
                    w = s['words'][i]
                    got = model.get(w['surface'])
                    if not got:
                        run.skipped['unaligned'] += 1
                        continue
                    a, prob = got
                    plans.append({'word': w, 'sentence_id': s['id'], 'analysis': {
                        'segments': list(a['segments']), 'glosses': list(a['glosses']),
                        'joiners': list(a['joiners']), 'types': clitic_types(a['joiners'], a['glosses']),
                        'types_from_equals': True, 'probs': [prob] * len(a['segments']),
                        'surface_mismatch': False, 'degraded': False}})
                    if w['state'] != 'unanalyzed':
                        replaced += 1
            detail = request.requester.detail(machine_detail(self.version, model=f'{self.name}@{self.version}'))
            finish_analysis(client, response_helper, run, plans, service_id=ctx.service_id,
                            label='Lookup analysis', stamp_detail=detail, replaced=replaced)

