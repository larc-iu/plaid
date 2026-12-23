"""What every translation plug-in shares: the examples it reads from a
document, the input a model sees for a sentence, its held-out scores and
report rows, and a request's run under the translate service's write
contract.

The input of a sentence is its words, as ``plaid-igt/services/igt_translate_llm.py``
reads them (``derive``'s ``text``, ignored tokens left out), and its gloss
line when it has one: per word, its morphemes' glosses joined by ``-``,
``?`` for a morpheme with none, and no line at all when no morpheme of the
sentence has a gloss. The gloss line is read from the project's first gloss
field in layer order, a fixed rule. A model records that field's id and
reads the same field when it serves.

A training example is a sentence with words whose translation a person
wrote or verified (the provenance convention), the same rule gloss training
follows for analyses. Its translation is the target. A model trains on
each example's words alone, and on its words with its gloss line when it
has one, so that a sentence nobody glossed yet still translates.

Write contract, per sentence, exactly the LLM translation service's: a
sentence with no translation is written, a machine-made unverified one is
replaced, and one a person wrote or verified is skipped unless
``overwrite``. A sentence the model cannot translate whole is not written,
and is one of the result's ``sentences_failed`` (``TOO_LONG``, with the code ``too-long``). Each written span is stamped machine-made, with the text it
wrote as ``provDetail.value`` and no probability.
"""

from typing import Callable, Dict, List, Optional, Sequence, Tuple

from plaid_client import Param
from plaid_client.metadata_ops import metadata_ops
from plaid_client.provenance import HUMAN, MACHINE, PROVENANCE_KEYS, VERIFIED, prov_state, stamp_inferred
from plaid_client.service import PhasedProgress, held_run, machine_detail, service_source
from plaid_client.workflows.igt import NoGlossField, derive, field_layer_id, gloss_of, pieces_said
from plaid_client.workflows.requester import requester_of

from ..metrics import sentence_chrf, translation_scores
from ..reports import join_morphemes

#: Between a sentence's words and its gloss line in a model's input.
GLOSS_SEPARATOR = ' ||| '
#: Sentences per atomic batch of writes, as the LLM translation service.
WRITE_CHUNK = 400
#: Sentences translated between two progress reports.
PREDICT_CHUNK = 16
#: The reason a sentence the model cannot read or write whole is left
#: untranslated, in its ``sentences_failed`` entry. A model's ``predict``
#: gives None for such a sentence, where it gives '' for one it had no
#: translation for.
TOO_LONG = 'too long for the model to translate whole'
#: The code beside it, which an app words in its own language.
TOO_LONG_CODE = 'too-long'

Input = Tuple[List[str], Optional[str]]


def gloss_field_of(shape):
    """The gloss field a translation model reads glosses from: the project's
    first in layer order, or None."""
    return shape.gloss_fields[0] if shape is not None and shape.gloss_fields else None


def gloss_line(sentence, gloss_layer_id) -> Optional[str]:
    """A sentence's glosses as one line, or None when no morpheme has one. A
    morpheme in several pieces has its gloss where each piece is said
    (``PTCP-say-PTCP``)."""
    if not gloss_layer_id:
        return None
    words, any_gloss = [], False
    for w in sentence['words']:
        pieces = []
        for p in pieces_said(w):
            gloss = ((gloss_of(w, p['m'], gloss_layer_id) or {}).get('value') or '').strip()
            any_gloss = any_gloss or bool(gloss)
            pieces.append(gloss or '?')
        words.append(join_morphemes(pieces, ['-'] * (len(pieces) - 1)) if pieces else '?')
    return ' '.join(words) if any_gloss else None


def source_text(words: Sequence[str], glosses: Optional[str]) -> str:
    """The text a model reads for a sentence."""
    text = ' '.join(words)
    return text + GLOSS_SEPARATOR + glosses if glosses else text


def training_pairs(examples: List[dict]) -> List[Tuple[str, str]]:
    """(source, target) pairs: each example's words alone, and its words
    with its gloss line when it has one."""
    out = []
    for e in examples:
        out.append((source_text(e['words'], None), e['translation']))
        if e.get('glosses'):
            out.append((source_text(e['words'], e['glosses']), e['translation']))
    return out


def _derive(doc, layers, gloss_field, translation_field):
    """-> (sentences, gloss layer id, the gloss field's name if the document lacks it)."""
    try:
        sentences, gloss_layer_id = derive(doc, *layers, gloss_field=gloss_field,
                                           translation_field=translation_field)
        return sentences, gloss_layer_id, None
    except NoGlossField:
        sentences, _ = derive(doc, *layers, gloss_field=None, translation_field=translation_field)
        return sentences, None, gloss_field


def translation_examples(doc, ctx) -> List[dict]:
    """The training examples of one document for a translation unit:
    ``{id, position (the sentence's number in its document, from 1), words,
    glosses (or None), translation}``."""
    g = gloss_field_of(ctx.shape)
    sentences, gloss_layer_id, _ = _derive(doc, ctx.shape.layers, g.name if g else None, ctx.field_name)
    out = []
    for i, s in enumerate(sentences):
        span = s.get('translation_span')
        text = ((span or {}).get('value') or '').strip()
        if not s['words'] or not text or prov_state((span or {}).get('metadata')) not in (HUMAN, VERIFIED):
            continue
        out.append({'id': s['id'], 'position': i + 1, 'words': [w['text'] for w in s['words']],
                    'glosses': gloss_line(s, gloss_layer_id), 'translation': text})
    return out


def score(examples: List[dict], predictions: List[Optional[str]]) -> dict:
    """The held-out scores of ``predictions`` (one per example, empty or
    None for none: a sentence too long for the model counts as one it did
    not translate) with the report's rows under ``sentences``."""
    predictions = [(p or '').strip() for p in predictions]
    rows = [{'id': e['id'], 'position': e.get('position'), 'source': ' '.join(e['words']),
             'glosses': e.get('glosses'), 'reference': e['translation'], 'prediction': p,
             'chrf': sentence_chrf(p, e['translation'])}
            for e, p in zip(examples, predictions)]
    return {**translation_scores(zip(predictions, (e['translation'] for e in examples))), 'sentences': rows}


def inputs_of(examples: List[dict]) -> List[Input]:
    """Each held-out example as the model reads it: its words and its gloss line."""
    return [(e['words'], e.get('glosses')) for e in examples]


def parameters(glosses: bool = True) -> List[dict]:
    """A translation channel's parameters. The channel serves one field and
    fills it, so there is no translation field among them."""
    out = []
    if glosses:
        out.append(Param.boolean('use_glosses', 'Use glosses', default=True,
                                 description="Give the model the sentence's morpheme glosses when it has any."))
    out.append(Param.boolean('overwrite', 'Overwrite human-edited translations', default=False,
                             description='Also replace translations a person wrote or verified.'))
    return out


def sentence_state(span) -> str:
    """'empty' | 'machine' | 'protected' for a sentence's translation span."""
    if not span or (span.get('value') or '') == '':
        return 'empty'
    return 'machine' if prov_state(span.get('metadata')) == MACHINE else 'protected'


def translation_result(document_id, sentences, skipped, *, written=0, replaced=0, failed=(), not_asked=(),
                       gloss_missing=None) -> dict:
    """The result of a ``translate`` run, the LLM translation service's shape
    (the core manual, "Service results")."""
    return {'document_id': document_id, 'status': 'success', 'sentences': sentences,
            'sentences_written': written, 'sentences_replaced': replaced,
            'skipped': {'protected': 0, 'empty': 0, **skipped}, 'sentences_failed': list(failed),
            'sentences_not_asked': list(not_asked), 'gloss_field_missing': gloss_missing}


class TranslateProgress(PhasedProgress):
    TRANSLATE = (5, 85)


def translate_request(client, ctx, request_data: dict, response_helper, *,
                      predict: Callable[[List[Input]], List[Optional[str]]], version: str, model: str, label: str,
                      gloss_field_id: Optional[str]) -> None:
    """Translate one document's sentences with ``predict`` and write them by
    the contract above. ``request_data['translation_field']`` is the field's
    name and ``request_data['translation_language']`` its language, both set
    by the host. ``gloss_field_id`` is the gloss field the model
    was trained to read, or None."""
    document_id = request_data.get('document_id')
    layers = (request_data.get('word_token_layer_id'), request_data.get('morpheme_token_layer_id'),
              request_data.get('sentence_token_layer_id'))
    for key, val in (('documentId', document_id), ('wordTokenLayerId', layers[0]),
                     ('morphemeTokenLayerId', layers[1]), ('sentenceTokenLayerId', layers[2])):
        if not val:
            response_helper.error(f'Missing required parameter: {key}')
            return
    translation_field = request_data['translation_field']
    overwrite = request_data.get('overwrite') is True
    gloss = ctx.shape.field(gloss_field_id) if ctx.shape is not None and gloss_field_id else None
    if request_data.get('use_glosses') is False:
        gloss = None
    requester = requester_of(client, request_data)
    progress = TranslateProgress(response_helper)
    with held_run(client, response_helper, document_id) as run:
        response_helper.progress(3, 'Fetching document…')
        doc = client.documents.get(document_id, include_body=True)
        sentences, gloss_layer_id, gloss_missing = _derive(doc, layers, gloss.name if gloss else None,
                                                           translation_field)
        tr_layer_id = field_layer_id(doc, layers[2], translation_field, 'Sentence')
        if not tr_layer_id:
            run.refusal = f'No sentence-scope field named "{translation_field}" in this document.'
            return
        skipped = {'protected': 0, 'empty': 0}
        targets = []
        for s in sentences:
            if not s['words']:
                skipped['empty'] += 1
                continue
            span = s['translation_span']
            st = sentence_state(span)
            if st == 'protected' and not overwrite:
                skipped['protected'] += 1
                continue
            # An empty span is written into, never doubled by a second one.
            targets.append((s, span, st))
        if not targets:
            run.result = translation_result(document_id, len(sentences), skipped, gloss_missing=gloss_missing)
            return
        texts: List[str] = []
        for start in range(0, len(targets), PREDICT_CHUNK):
            progress.count(TranslateProgress.TRANSLATE, start, len(targets),
                           f'Translating sentences ({start + 1}/{len(targets)})…')
            chunk = targets[start:start + PREDICT_CHUNK]
            texts += list(predict([([w['text'] for w in s['words']], gloss_line(s, gloss_layer_id))
                                   for s, _, _ in chunk]))
        plans, failed = [], []
        for (s, span, st), text in zip(targets, texts):
            if text is None:
                failed.append({'sentence_id': s['id'], 'reason': TOO_LONG, 'code': TOO_LONG_CODE})
                continue
            text = text.strip()
            if text:
                plans.append((s, span, st, text))
            else:
                failed.append({'sentence_id': s['id'], 'reason': 'the model gave no translation'})
        source = service_source(ctx.service_id)
        language = request_data.get('translation_language')
        detail = requester.detail(machine_detail(version, model=model, **({'language': language} if language else {})))
        response_helper.progress(88, 'Writing translations…')
        replaced = 0
        with response_helper.critical():
            with client.operation(requester.label(f'{label} ({len(plans)} sentences)'),
                                  kind='service-run', ref=source):
                for start in range(0, len(plans), WRITE_CHUNK):
                    updates, creates = [], []
                    for s, span, st, text in plans[start:start + WRITE_CHUNK]:
                        stamp = stamp_inferred(source, detail={**detail, 'value': text})
                        if span:
                            stored = span.get('metadata') or {}
                            gone: Dict[str, None] = {k: None for k in PROVENANCE_KEYS if k in stored}
                            updates.append({'id': span['id'], 'value': text,
                                            'metadata': metadata_ops({**gone, **stamp})})
                        else:
                            creates.append({'span_layer_id': tr_layer_id, 'tokens': [s['id']],
                                            'value': text, 'metadata': stamp})
                    with client.batched() as b:
                        if updates:
                            b.spans.bulk_update(updates)
                        if creates:
                            b.spans.bulk_create(creates)
                    replaced += sum(1 for _, _, st, _ in plans[start:start + WRITE_CHUNK] if st != 'empty')
        run.result = translation_result(document_id, len(sentences), skipped, written=len(plans),
                                        replaced=replaced, failed=failed, gloss_missing=gloss_missing)
