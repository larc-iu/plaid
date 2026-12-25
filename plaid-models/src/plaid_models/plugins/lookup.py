"""The lookup plug-in: for each word form, the analysis (segmentation and
glosses) people gave it most often on the train side. A form it never saw
in any letter case gets nothing: the exact spelling is looked up first, then
every spelling that differs in letter case alone, counted together, as the
app's suggested analyses are (:func:`answer_for`). It runs on a CPU in a moment, so it exercises the whole
pipeline in tests, and its score is the baseline a learned model should
beat.

It reads training data by CWoMP's rule: a sentence counts only when every
word's morphemes and their glosses were made or verified by a person.

A morpheme in several pieces (ge_t) is learned and written whole, one form and
one gloss with its gap list under ``gaps``, a key only a word that holds one
has. The scores and the report read such a word piece by piece as it is said
(ge-sag-t, PTCP-say-PTCP).
"""

import json
from collections import Counter
from pathlib import Path
from typing import Callable, Dict, List, NamedTuple, Optional, Tuple

from plaid_client import TASKS, Param
from plaid_client.provenance import HUMAN, VERIFIED, prov_state
from plaid_client.service import machine_detail
from plaid_client.workflows.igt import (clitic_types, derive, gloss_of, layout_pieces, morph_type,
                                        piece_gaps_of, pieces_said, small_letterings)
from plaid_client.workflows.igt.analyze import begin_analysis, finish_analysis, read_analysis_request
from plaid_client.workflows.igt.glossing import is_clitic

from ..baseline import any_case_counts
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
    segments, glosses, gaps, types = [], [], [], []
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
        gaps.append(piece_gaps_of(meta))
        types.append(None if gaps[-1] else morph_type(w, m, entry_types))
    if not segments:
        return None
    # A joiner stands before a morpheme's first piece, after whatever is said
    # before it.
    said = pieces_said(w)
    between = joiners_for([types[p['morpheme']] for p in said])
    joiners = [between[i - 1] for i, p in enumerate(said) if i and p['piece'] == 0]
    return {'form': w['surface'], 'segments': segments, 'glosses': glosses, 'joiners': joiners,
            **({'gaps': gaps} if any(gaps) else {})}


def as_said(a: dict) -> Tuple[List[str], List[str], List[str]]:
    """An analysis piece by piece as it is said: the forms, each one's
    morpheme's gloss, and the joiners between them."""
    said = layout_pieces([{'form': f, 'gaps': g} for f, g in
                          zip(a['segments'], a.get('gaps') or [None] * len(a['segments']))])
    return ([p['text'] for p in said], [a['glosses'][p['morpheme']] for p in said],
            [a['joiners'][p['morpheme'] - 1] if p['piece'] == 0 else '-' for p in said[1:]])


def as_text(a: dict) -> dict:
    """An analysis as a report shows it: morphemes and glosses, each joined
    by the analysis's own joiners."""
    forms, glosses, joiners = as_said(a)
    return {'morphemes': join_morphemes(forms, joiners), 'glosses': join_morphemes(glosses, joiners)}


def key_of(word: dict) -> str:
    return json.dumps([word['segments'], word['glosses'], word['joiners'],
                       *([word['gaps']] if word.get('gaps') else [])], ensure_ascii=False)


def of_key(key: str) -> dict:
    segments, glosses, joiners, *gaps = json.loads(key)
    return {'segments': segments, 'glosses': glosses, 'joiners': joiners, **({'gaps': gaps[0]} if gaps else {})}


def in_small_letters(key: str, write: Callable[[str], str]) -> str:
    """The analysis of ``key`` with its forms in small letters, each written
    by ``write`` (``small_letterings``), as the app counts the spellings of a
    word that differ in letter case alone."""
    a = of_key(key)
    return key_of({**a, 'segments': [write(s) for s in a['segments']]})


def in_own_case(key: str, form: str) -> str:
    """An analysis found from another letter case for the word ``form``: one
    that is the whole word in one piece takes the word's own spelling."""
    a = of_key(key)
    return key_of({**a, 'segments': [form]}) if a['segments'] in [[f] for f in small_letterings(form)] else key


class Learned(NamedTuple):
    """``{form: (analysis key, its share of the form's analyses)}`` by the
    exact spelling, and ``{small: {form: the count of each analysis key}}``
    by each spelling in small letters a form can stand for."""
    exact: Dict[str, Tuple[str, float]]
    folded: Dict[str, Dict[str, Counter]]


def answer_for(model: Learned, form: str) -> Optional[Tuple[dict, float]]:
    """The analysis learned for ``form`` and its share, or None: its exact
    spelling first, as people typed it (``as_typed``), then any letter case
    (plaid-igt's ``resolveAnalysisForForm``)."""
    if form in model.exact:
        key, share = model.exact[form]
        return {**of_key(key), 'as_typed': True}, share
    counts = any_case_counts(model.folded, form)
    if counts:
        key, share = _most_frequent({form: counts})[form]
        return of_key(in_own_case(key, form)), share
    return None


def _most_frequent(counts: Dict[str, Counter]) -> Dict[str, Tuple[str, float]]:
    """Ties go to the first in sorted order, so a model reads the same every time."""
    out = {}
    for form, c in counts.items():
        best = max(sorted(c), key=lambda k: c[k])
        out[form] = (best, c[best] / sum(c.values()))
    return out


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

    def load(self, artifact: Path) -> Learned:
        counts = json.loads((Path(artifact) / ARTIFACT_FILE).read_text(encoding='utf-8'))
        folded: Dict[str, Dict[str, Counter]] = {}
        for form, c in counts.items():
            for small, write in small_letterings(form).items():
                own = folded.setdefault(small, {}).setdefault(form, Counter())
                for key, n in c.items():
                    own[in_small_letters(key, write)] += n
        return Learned(_most_frequent(counts), folded)

    def score(self, artifact: Path, examples, log) -> dict:
        model = self.load(artifact)
        words = right = 0
        sentences, analyses = [], []
        for ex in examples:
            row, pairs = [], []
            for w in ex['words']:
                words += 1
                got = answer_for(model, w['form'])
                ok = bool(got) and key_of(got[0]) == key_of(w)
                right += ok
                row.append({'form': w['form'], 'expected': as_text(w),
                            'predicted': as_text(got[0]) if got else None, 'correct': ok})
                forms, glosses, _ = as_said(w)
                p_forms, p_glosses, _ = as_said(got[0]) if got else ([], [], [])
                pairs.append({'expected_segments': forms, 'expected_glosses': glosses,
                              'predicted_segments': p_forms, 'predicted_glosses': p_glosses})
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
            plans = []
            for s, idxs in run.targets:
                for i in idxs:
                    w = s['words'][i]
                    got = answer_for(model, w['surface'])
                    if not got:
                        run.skipped['unaligned'] += 1
                        continue
                    a, prob = got
                    plans.append({'word': w, 'sentence_id': s['id'], 'analysis': {
                        'segments': list(a['segments']), 'glosses': list(a['glosses']),
                        'joiners': list(a['joiners']), 'gaps': a.get('gaps'), 'as_typed': a.get('as_typed'),
                        'types': clitic_types(a['joiners'], a['segments'], a.get('gaps')),
                        'types_from_equals': True, 'probs': [prob] * len(a['segments']),
                        'surface_mismatch': False, 'degraded': False}})
            detail = request.requester.detail(machine_detail(self.version, model=f'{self.name}@{self.version}'))
            finish_analysis(client, response_helper, run, plans, service_id=ctx.service_id,
                            label='Lookup analysis', stamp_detail=detail)

