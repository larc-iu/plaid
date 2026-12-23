"""What every tag plug-in shares: the units of a sentence for one word or
morpheme field, the examples a document gives, a unit's features, the
held-out scores and report rows, and a request's run under the tag write
contract.

A unit is one word (a word field) or one stored morpheme (a morpheme field)
of a sentence, ignored tokens left out as ``derive`` leaves them. A word
nobody segmented has no stored morpheme, so it has no unit in a morpheme
field. A unit's value is the first value of the field over its token, or
``''`` for none.

A training example is a sentence with at least one unit whose value a
person made or verified (the provenance convention) and no unit whose value
is a machine's nobody verified, or a person's contribution nobody checked.
Every unit of such a sentence is in it, and a unit with no value is learned
as ``''``, "no value": a label the model may predict, which writes nothing.

A unit's features are few and fixed: its form lowercased, its prefixes and
suffixes up to 3 characters, whether its form starts with a capital, the
lowercased forms of the units before and after it or the sentence's start
and end, and for a morpheme its gloss (the project's first gloss field in
layer order, any provenance) and its type, where it has them.

Scores (``score``): a unit of a held-out example counts when its correct
value or the model's answer is a value. A unit blank and left blank counts
not at all, so a miss (a value given none or another value) and an
addition (a blank given a value) are both wrong. They go by the gloss
task's keys: ``words`` the units counted, ``correct`` those right,
``word_accuracy`` the share (None when none counts), ``predicted_words``
those the model gave a value, and ``test_units`` every unit of the scored
sentences, blank ones included, which says how big the test set is. The report rows are the gloss report's, each
unit a word whose ``expected`` and ``predicted`` are its values, ``''`` for
none, every unit kept (so a row reads as its sentence), one blank and left
blank marked ``counted: False`` (``reports.build_tag_report``).

Write contract: a request names the document (``document_id``), with the
project and its layers' ids as the app's Tag step sends them, which the
channel's own shape stands in for. Every
sentence of it is tagged, and a value is written only into a unit whose
field holds no value, as a new span, or into an empty span already there.
A unit with a value, whoever gave it, is left alone, and so is one the
model labels "no value". Each written span is stamped machine-made, with
the value it wrote as ``provDetail.value``.
"""

from typing import Callable, Dict, List, Optional

from plaid_client.provenance import HUMAN, PROVENANCE_KEYS, VERIFIED, prov_state, stamp_inferred
from plaid_client.metadata_ops import metadata_ops
from plaid_client.service import held_run, machine_detail, service_source
from plaid_client.workflows.igt import derive, gloss_of, morph_type, project_entry_types
from plaid_client.workflows.requester import requester_of

from ..project import MORPHEME_LEVEL
from .cwomp_model import morph_form

#: The label of a unit with no value.
NO_VALUE = ''
#: Units per atomic batch of writes.
WRITE_CHUNK = 400
#: The longest prefix and suffix a feature reads, in characters.
AFFIX = 3


def _blank(span) -> bool:
    """Whether a span holds no value: none, or only whitespace."""
    return not str(span.get('value') or '').strip()


def _value_span(spans, layer_id) -> Optional[dict]:
    """The first span with a value on ``layer_id`` among ``(layer id, span)``, or None."""
    return next((sp for sl, sp in spans if sl == layer_id and not _blank(sp)), None)


def _empty_span(spans, layer_id) -> Optional[dict]:
    """A span on ``layer_id`` with no value (or only whitespace), written into rather than doubled, or None."""
    return next((sp for sl, sp in spans if sl == layer_id and _blank(sp)), None)


def sentence_units(sentence, field_id: str, level: str, gloss_layer_id: Optional[str],
                   entry_types: Optional[Dict[str, str]] = None) -> List[dict]:
    """A derived sentence's units for the field: ``{token_id, form, gloss,
    type, span (its value's span or None), empty (an empty span on the field
    or None)}``, ``gloss`` and ``type`` None for a word. A morpheme in several
    pieces is one unit, with its whole form (``ge_t``), since it holds one
    value."""
    out = []
    for w in sentence['words']:
        if level != MORPHEME_LEVEL:
            spans = w.get('spans') or []
            out.append({'token_id': w['token']['id'], 'form': w['surface'], 'gloss': None, 'type': None,
                        'span': _value_span(spans, field_id), 'empty': _empty_span(spans, field_id)})
            continue
        for m in w['morphs']:
            if m.get('virtual'):
                continue
            spans = (w.get('morph_spans') or {}).get(m['id'], [])
            gloss = ((gloss_of(w, m, gloss_layer_id) or {}).get('value') or '').strip() if gloss_layer_id else ''
            out.append({'token_id': m['id'], 'form': morph_form(w, m), 'gloss': gloss or None,
                        'type': morph_type(w, m, entry_types), 'span': _value_span(spans, field_id),
                        'empty': _empty_span(spans, field_id)})
    return out


def value_of(unit) -> str:
    return ((unit['span'] or {}).get('value') or '').strip()


def counts(units) -> bool:
    """Whether a sentence of ``units`` is a training example (see above)."""
    states = [prov_state(u['span'].get('metadata')) for u in units if value_of(u)]
    return bool(states) and all(s in (HUMAN, VERIFIED) for s in states)


def gloss_field_of(shape):
    """The gloss field a morpheme field's units read glosses from: the project's first in layer order, or None."""
    return shape.gloss_fields[0] if shape is not None and shape.gloss_fields else None


def _derive(doc, shape, level):
    """-> (sentences, the gloss layer id a morpheme field reads, or None)."""
    g = gloss_field_of(shape) if level == MORPHEME_LEVEL else None
    sentences, gloss_layer_id = derive(doc, *shape.layers, gloss_field=g.name if g else None)
    return sentences, gloss_layer_id


def tag_examples(doc, ctx) -> List[dict]:
    """The training examples of one document for a tag unit: ``{id,
    position (the sentence's number in its document, from 1), units:
    [{form, gloss, type, value}]}``."""
    level = ctx.shape.tag_field(ctx.field_id).level
    sentences, gloss_layer_id = _derive(doc, ctx.shape, level)
    out = []
    for i, s in enumerate(sentences):
        units = sentence_units(s, ctx.field_id, level, gloss_layer_id, ctx.entry_types)
        if units and counts(units):
            out.append({'id': s['id'], 'position': i + 1,
                        'units': [{'form': u['form'], 'gloss': u['gloss'], 'type': u['type'],
                                   'value': value_of(u)} for u in units]})
    return out


def features(units: List[dict]) -> List[List[str]]:
    """Each unit's features (see above), as crfsuite takes them."""
    lowered = [(u.get('form') or '').lower() for u in units]
    out = []
    for i, u in enumerate(units):
        form = u.get('form') or ''
        low = lowered[i]
        f = ['bias', 'form=' + low]
        f += [f'prefix{k}=' + low[:k] for k in range(1, AFFIX + 1) if len(low) >= k]
        f += [f'suffix{k}=' + low[-k:] for k in range(1, AFFIX + 1) if len(low) >= k]
        if form[:1].isupper():
            f.append('capitalised')
        f.append('before=' + lowered[i - 1] if i > 0 else 'start')
        f.append('after=' + lowered[i + 1] if i + 1 < len(units) else 'end')
        if u.get('gloss'):
            f.append('gloss=' + u['gloss'])
        if u.get('type'):
            f.append('type=' + u['type'])
        out.append(f)
    return out


def counted(expected: str, got: str) -> bool:
    """Whether a unit counts in a tag score: its correct value or the answer is a value."""
    return expected != NO_VALUE or got != NO_VALUE


def score(examples: List[dict], predictions: List[List[str]]) -> dict:
    """The held-out scores of ``predictions`` (one label per unit of each
    example) with the report's rows under ``sentences``."""
    words = right = given = units = 0
    rows = []
    for e, labels in zip(examples, predictions):
        units += len(e['units'])
        row = []
        for u, got in zip(e['units'], labels):
            ok = got == u['value']
            given += got != NO_VALUE
            entry = {'form': u['form'], 'expected': u['value'], 'predicted': got, 'correct': ok}
            if counted(u['value'], got):
                words += 1
                right += ok
            else:
                entry['counted'] = False
            row.append(entry)
        rows.append({'id': e['id'], 'words': row})
    return {'word_accuracy': right / words if words else None, 'words': words, 'correct': right,
            'predicted_words': given, 'test_units': units, 'sentences': rows}


def tag_result(document_id, sentences: int, *, written=0, filled=0, no_value=0) -> dict:
    """The result of a tag run, as every ``tag`` service's: ``values_written``
    the empty values filled and ``sentences_failed`` (none: the document is
    tagged whole), beside the document, its sentences and the units left
    alone: ``filled`` already held a value, ``no_value`` the model labelled
    "no value"."""
    return {'document_id': document_id, 'status': 'success', 'sentences': sentences, 'values_written': written,
            'sentences_failed': [], 'skipped': {'filled': filled, 'no_value': no_value}}


def tag_request(client, ctx, request_data: dict, response_helper, *,
                predict: Callable[[List[List[dict]]], List[List[str]]], version: str, model: str,
                label: str) -> None:
    """Tag one document's sentences with ``predict`` (units of each sentence
    in, a label per unit out) and write by the contract above. The field and
    the project's layers are the channel's (``ctx``)."""
    document_id = request_data.get('document_id')
    if not document_id:
        response_helper.error('Missing required parameter: documentId')
        return
    field = ctx.shape.tag_field(ctx.field_id)
    requester = requester_of(client, request_data)
    with held_run(client, response_helper, document_id) as run:
        response_helper.progress(3, 'Fetching document…')
        doc = client.documents.get(document_id, include_body=True)
        try:
            sentences, gloss_layer_id = _derive(doc, ctx.shape, field.level)
        except ValueError as e:  # a layer the document lacks
            run.refusal = str(e)
            return
        # A morpheme's type as the training read it, from the entry it is linked to.
        entry_types = (project_entry_types(client, client.projects.get(ctx.project_id))
                       if field.level == MORPHEME_LEVEL else None)
        by_sentence = [sentence_units(s, field.id, field.level, gloss_layer_id, entry_types) for s in sentences]
        by_sentence = [units for units in by_sentence if units]
        response_helper.progress(10, 'Tagging…')
        labels = predict(by_sentence) if by_sentence else []
        plans, filled, no_value = [], 0, 0
        for units, got in zip(by_sentence, labels):
            for u, value in zip(units, got):
                if value_of(u):
                    filled += 1
                elif value == NO_VALUE:
                    no_value += 1
                else:
                    plans.append((u, value))
        if plans:
            source = service_source(ctx.service_id)
            detail = requester.detail(machine_detail(version, model=model))
            response_helper.progress(88, 'Writing values…')
            with response_helper.critical():
                with client.operation(requester.label(f'{label} ({len(plans)} values)'),
                                      kind='service-run', ref=source):
                    for start in range(0, len(plans), WRITE_CHUNK):
                        updates, creates = [], []
                        for u, value in plans[start:start + WRITE_CHUNK]:
                            stamp = stamp_inferred(source, detail={**detail, 'value': value})
                            if u['empty']:
                                stored = u['empty'].get('metadata') or {}
                                gone: Dict[str, None] = {k: None for k in PROVENANCE_KEYS if k in stored}
                                updates.append({'id': u['empty']['id'], 'value': value,
                                                'metadata': metadata_ops({**gone, **stamp})})
                            else:
                                creates.append({'span_layer_id': field.id, 'tokens': [u['token_id']],
                                                'value': value, 'metadata': stamp})
                        with client.batched() as b:
                            if updates:
                                b.spans.bulk_update(updates)
                            if creates:
                                b.spans.bulk_create(creates)
        run.result = tag_result(document_id, len(sentences), written=len(plans), filled=filled,
                                no_value=no_value)
