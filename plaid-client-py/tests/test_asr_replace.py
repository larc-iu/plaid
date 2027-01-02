"""Which segments a transcription run replaces (workflows/asr/replace.py),
and what the processor sends for it.

The write contract for segments: a heard segment over a machine segment
nobody has checked replaces it, a segment a person made or checked, or one
with a person's work on its text, is left alone unless the run says
``overwrite``, and a segment whose text cannot be taken out alone is left
alone whatever it says. What the core then does with the batch is checked on
a real core by plaid-agent's ``test_transcribe_replace_live.py``.

Run::

    cd plaid-client-py && python -m pytest tests/test_asr_replace.py -q
"""

import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))

from plaid_client import testing  # noqa: E402
from plaid_client.provenance import stamp_contributed, stamp_inferred  # noqa: E402
from plaid_client.service import locked_for_writes  # noqa: E402
from plaid_client.workflows.asr import Alignment, AlignmentProcessor, Written, written_counts  # noqa: E402
from plaid_client.workflows.asr.replace import plan_replacements  # noqa: E402

TEXT_LAYER, ALIGN, SENT, WORD, MORPH = 'text-layer', 'align', 'sent', 'word', 'morph'
MACHINE = stamp_inferred('service:asr:test')


def _layer(body, *, segments=(), sentences=None, words=None, morphs=(), glosses=(), translations=(),
           links=(), relations=()):
    """A text layer over ``body``. ``segments`` are ``(text, t0, t1, metadata)``
    found in the body in order. Sentences default to the transcribed layout
    (from the end of the segment before to the end of each segment, the rest
    to the last), words to each run of letters."""
    import re
    spans, pos = [], 0
    for i, (text, t0, t1, meta) in enumerate(segments):
        b = body.index(text, pos)
        pos = b + len(text)
        spans.append({'id': f'a{i}', 'begin': b, 'end': pos,
                      'metadata': {'timeBegin': t0, 'timeEnd': t1, **meta}})
    if sentences is None:
        sentences, start = [], 0
        for s in spans:
            sentences.append((start, s['end']))
            start = s['end']
        if start < len(body):
            sentences.append((start, len(body)))
    if words is None:
        words = [(m.start(), m.end()) for m in re.finditer(r'\S+', body)]
    return {
        'id': TEXT_LAYER,
        'text': {'id': 'text-1', 'body': body},
        'token_layers': [
            {'id': ALIGN, 'tokens': spans},
            {'id': SENT, 'overlap_mode': 'partitioning',
             'tokens': [{'id': f's{i}', 'begin': b, 'end': e} for i, (b, e) in enumerate(sentences)],
             'span_layers': [{'id': 'tr', 'spans': list(translations), 'relation_layers': []}]},
            {'id': WORD, 'parent_token_layer': SENT,
             'tokens': [{'id': f'w{i}', 'begin': b, 'end': e, **({'metadata': m} if m else {})}
                        for i, (b, e, *rest) in enumerate(words) for m in [rest[0] if rest else None]],
             'span_layers': [{'id': 'pos', 'spans': [], 'relation_layers': [
                 {'id': 'rel', 'relations': list(relations)}]}],
             'vocabs': [{'id': 'v', 'vocab_links': list(links)}]},
            {'id': MORPH, 'parent_token_layer': WORD,
             'tokens': [{'id': f'm{i}', 'begin': b, 'end': e, 'metadata': meta}
                        for i, (b, e, meta) in enumerate(morphs)],
             'span_layers': [{'id': 'gloss', 'spans': list(glosses), 'relation_layers': []}]},
        ],
    }


def _heard(text, start, end, speaker=None):
    return {'text': text, 'start': start, 'end': end, 'metadata': {'speaker': speaker} if speaker else {}}


def _plan(layer, heard, overwrite=False):
    segments = layer['token_layers'][0]['tokens']
    return plan_replacements(heard, segments, layer, layer['text']['body'],
                             sentence_layer_id=SENT, overwrite=overwrite)


def _tokens(layer, layer_id):
    return next(tl for tl in layer['token_layers'] if tl['id'] == layer_id)['tokens']


THREE = 'uno dos tres cuatro'
THREE_SEGMENTS = [('uno dos', 0.0, 1.0, MACHINE), ('tres', 1.0, 2.0, MACHINE), ('cuatro', 2.0, 3.0, MACHINE)]


# --- the write contract -------------------------------------------------------

def test_an_unchecked_machine_segment_is_replaced_with_its_text():
    layer = _layer(THREE, segments=THREE_SEGMENTS)
    plan = _plan(layer, [_heard('three', 1.0, 2.0)])
    assert [t['text'] for t in plan.write] == ['three']
    assert [s['id'] for s in plan.deleted] == ['a1']
    # Its text with the space before it: the sentence " tres" goes whole.
    assert plan.cuts == [(7, 12)]
    after = plan.text_layer
    assert after['text']['body'] == 'uno dos cuatro'
    assert [(t['begin'], t['end']) for t in _tokens(after, SENT)] == [(0, 7), (7, 14)]
    assert [t['id'] for t in _tokens(after, ALIGN)] == ['a0', 'a2']
    assert plan.counts == Written(added=1, replaced=1)


@pytest.mark.parametrize('stamp, why', [
    ({}, 'a person typed it'),
    ({**MACHINE, 'provConfirmed': True}, 'a verifier moved an edge or changed the speaker'),
    (stamp_contributed('u1'), 'a contributor touched it'),
])
def test_a_segment_a_person_made_or_checked_is_kept_and_the_heard_one_left_out(stamp, why):
    layer = _layer(THREE, segments=[('uno dos', 0.0, 1.0, MACHINE), ('tres', 1.0, 2.0, stamp),
                                    ('cuatro', 2.0, 3.0, MACHINE)])
    plan = _plan(layer, [_heard('three', 1.0, 2.0)])
    assert plan.write == [] and plan.deleted == [] and plan.cuts == [], why
    assert plan.counts == Written(kept=1, skipped=1)


@pytest.mark.parametrize('what', ['gloss', 'word field', 'link', 'relation', 'translation', 'orthography'])
def test_a_machine_segment_with_a_persons_work_on_its_text_is_kept(what):
    # "tres" is w2 at 8..12, its sentence s1 at 7..12.
    kwargs = {}
    if what == 'gloss':
        kwargs = dict(morphs=[(8, 12, {})], glosses=[{'id': 'g', 'tokens': ['m0'], 'value': 'three'}])
    elif what == 'word field':
        kwargs = dict(words=[(0, 3), (4, 7), (8, 12, {'form': 'tres'}), (13, 19)])
    elif what == 'link':
        kwargs = dict(links=[{'id': 'l', 'tokens': ['w2'], 'vocab_item': {'id': 'e'}}])
    elif what == 'relation':
        kwargs = dict(relations=[{'id': 'r', 'source': 'x', 'target': 'y'}])
    elif what == 'translation':
        kwargs = dict(translations=[{'id': 't', 'tokens': ['s1'], 'value': 'three'}])
    elif what == 'orthography':
        kwargs = dict(words=[(0, 3), (4, 7), (8, 12, {'orthography:IPA': 'tɾes'}), (13, 19)])
    layer = _layer(THREE, segments=THREE_SEGMENTS, **kwargs)
    if what == 'relation':
        # A person's relation between two machine spans on the word.
        pos = layer['token_layers'][2]['span_layers'][0]
        pos['spans'] = [{'id': 'x', 'tokens': ['w2'], 'value': 'N', 'metadata': MACHINE},
                        {'id': 'y', 'tokens': ['w3'], 'value': 'N', 'metadata': MACHINE}]
    plan = _plan(layer, [_heard('three', 1.0, 2.0)])
    assert plan.counts == Written(kept=1, skipped=1), what
    assert plan.deleted == []


def test_machine_work_on_its_text_does_not_keep_it():
    layer = _layer(THREE, segments=THREE_SEGMENTS,
                   morphs=[(8, 12, {'form': 'tres', **MACHINE})],
                   glosses=[{'id': 'g', 'tokens': ['m0'], 'value': 'three', 'metadata': MACHINE}],
                   links=[{'id': 'l', 'tokens': ['m0'], 'vocab_item': {'id': 'e'}, 'metadata': MACHINE}],
                   translations=[{'id': 't', 'tokens': ['s1'], 'value': 'three', 'metadata': MACHINE}])
    plan = _plan(layer, [_heard('three', 1.0, 2.0)])
    assert plan.counts == Written(added=1, replaced=1)


@pytest.mark.parametrize('mark, stays', [
    (MACHINE, False),  # an aligner's time nobody checked
    ({}, True),
    ({**MACHINE, 'provConfirmed': True}, True),
    (stamp_contributed('b@x.com'), True),
])
@pytest.mark.parametrize('word', [{}, MACHINE])
def test_the_time_of_a_word_counts_by_its_own_mark(mark, stays, word):
    timing = {'begin': 1.1, 'end': 1.9, 'of': 'tres', **mark}
    layer = _layer(THREE, segments=THREE_SEGMENTS,
                   words=[(0, 3), (4, 7), (8, 12, {**word, 'timing': timing}), (13, 19)])
    plan = _plan(layer, [_heard('three', 1.0, 2.0)])
    assert plan.counts == (Written(kept=1, skipped=1) if stays else Written(added=1, replaced=1))


def test_a_persons_work_beside_the_segment_does_not_keep_it():
    layer = _layer(THREE, segments=THREE_SEGMENTS,
                   translations=[{'id': 't', 'tokens': ['s0'], 'value': 'one two'},
                                 {'id': 't2', 'tokens': ['s2'], 'value': 'four'}])
    assert _plan(layer, [_heard('three', 1.0, 2.0)]).counts == Written(added=1, replaced=1)


def test_a_persons_translation_on_a_sentence_the_segment_shares_keeps_it():
    # One sentence over the three segments: deleting "tres" changes the
    # text a person translated.
    layer = _layer(THREE, segments=THREE_SEGMENTS, sentences=[(0, 19)],
                   translations=[{'id': 't', 'tokens': ['s0'], 'value': 'one two three four'}])
    assert _plan(layer, [_heard('three', 1.0, 2.0)]).counts == Written(kept=1, skipped=1)


@pytest.mark.parametrize('stamp', [{}, {**MACHINE, 'provConfirmed': True}, stamp_contributed('u1')])
def test_overwrite_replaces_a_persons_segment_too(stamp):
    layer = _layer(THREE, segments=[('uno dos', 0.0, 1.0, MACHINE), ('tres', 1.0, 2.0, stamp),
                                    ('cuatro', 2.0, 3.0, MACHINE)],
                   morphs=[(8, 12, {})], glosses=[{'id': 'g', 'tokens': ['m0'], 'value': 'three'}])
    plan = _plan(layer, [_heard('three', 1.0, 2.0)], overwrite=True)
    assert plan.counts == Written(added=1, replaced=1)
    assert [t['id'] for t in _tokens(plan.text_layer, MORPH)] == []


def test_a_gap_is_filled_and_nothing_is_deleted():
    layer = _layer(THREE, segments=THREE_SEGMENTS)
    plan = _plan(layer, [_heard('cinco', 3.5, 4.0)])
    assert plan.counts == Written(added=1)
    assert plan.cuts == [] and plan.text_layer['text']['body'] == THREE


def test_another_speakers_segment_is_not_in_the_way():
    layer = _layer(THREE, segments=[('uno dos', 0.0, 1.0, {**MACHINE, 'speaker': 'Ana'}),
                                    ('tres', 1.0, 2.0, MACHINE), ('cuatro', 2.0, 3.0, MACHINE)])
    plan = _plan(layer, [_heard('hola', 0.2, 0.8, 'Ben')])
    assert plan.counts == Written(added=1)


def test_the_same_speaker_over_a_machine_segment_replaces_it():
    layer = _layer(THREE, segments=[('uno dos', 0.0, 1.0, {**MACHINE, 'speaker': 'Ana'}),
                                    ('tres', 1.0, 2.0, MACHINE), ('cuatro', 2.0, 3.0, MACHINE)])
    assert _plan(layer, [_heard('one two', 0.0, 1.0, 'Ana')]).counts == Written(added=1, replaced=1)


# --- a second run --------------------------------------------------------------

def test_a_second_identical_run_changes_nothing():
    layer = _layer(THREE, segments=THREE_SEGMENTS)
    plan = _plan(layer, [_heard('uno dos', 0.0, 1.0), _heard('tres', 1.0, 2.0), _heard(' cuatro ', 2.0, 3.0)])
    assert plan.counts == Written(unchanged=3)
    assert plan.write == [] and plan.cuts == []


@pytest.mark.parametrize('heard', [
    _heard('tres', 1.0, 1.9),          # another end
    _heard('tres', 1.0, 2.0, 'Ana'),   # a speaker named
    _heard('Tres', 1.0, 2.0),          # another text
])
def test_a_segment_heard_any_other_way_is_replaced(heard):
    layer = _layer(THREE, segments=THREE_SEGMENTS)
    assert _plan(layer, [heard]).counts == Written(added=1, replaced=1)


def test_a_segment_heard_as_it_stands_is_written_again_when_another_heard_one_takes_it():
    layer = _layer(THREE, segments=THREE_SEGMENTS)
    plan = _plan(layer, [_heard('tres', 1.0, 2.0), _heard('y', 1.5, 2.5)])
    # "y" overlaps "tres" and "cuatro", which both go, so "tres" is written again.
    assert plan.counts == Written(added=2, replaced=2)


def test_a_heard_segment_over_a_kept_and_a_replaceable_one_is_left_out_and_deletes_nothing():
    layer = _layer(THREE, segments=[('uno dos', 0.0, 1.0, MACHINE), ('tres', 1.0, 2.0, {}),
                                    ('cuatro', 2.0, 3.0, MACHINE)])
    plan = _plan(layer, [_heard('x', 0.5, 1.5)])
    # No heard segment written is over "uno dos", so it stays.
    assert plan.counts == Written(kept=1, skipped=1)
    assert plan.deleted == []


# --- stretches that cannot be taken out alone ---------------------------------

def test_a_word_that_runs_past_the_segment_keeps_it_whatever_overwrite_says():
    body = 'aaabbb ccc'
    layer = _layer(body, segments=[('aaa', 0, 1, MACHINE), ('bbb', 1, 2, MACHINE), ('ccc', 2, 3, MACHINE)],
                   sentences=[(0, 10)], words=[(0, 6), (7, 10)])
    # Not a sentence of its own, so kept without overwrite, and tangled with it.
    assert _plan(layer, [_heard('B', 1, 2)]).counts == Written(kept=1, skipped=1)
    assert _plan(layer, [_heard('B', 1, 2)], overwrite=True).counts == Written(tangled=1, skipped=1)


def test_a_token_of_another_layer_across_the_sentence_edge_keeps_it_whatever_overwrite_says():
    layer = _layer(THREE, segments=THREE_SEGMENTS)
    layer['token_layers'].append({'id': 'nodes', 'tokens': [{'id': 'n1', 'begin': 5, 'end': 10}]})
    for overwrite in (False, True):
        assert _plan(layer, [_heard('three', 1, 2)], overwrite=overwrite).counts == Written(tangled=1, skipped=1)


def test_a_sentence_left_as_spaces_on_the_left_takes_the_space_after_instead():
    # Tokenize's layout: each sentence holds the space after it.
    body = 'aaa bbb ccc'
    layer = _layer(body, segments=[('aaa', 0, 1, MACHINE), ('bbb', 1, 2, MACHINE), ('ccc', 2, 3, MACHINE)],
                   sentences=[(0, 4), (4, 8), (8, 11)])
    plan = _plan(layer, [_heard('B', 1, 2)])
    assert plan.cuts == [(4, 8)]
    assert plan.text_layer['text']['body'] == 'aaa ccc'
    assert [(t['begin'], t['end']) for t in _tokens(plan.text_layer, SENT)] == [(0, 4), (4, 7)]


def test_a_sentence_with_spaces_on_both_sides_goes_whole():
    body = 'aaa  bbb  ccc'
    layer = _layer(body, segments=[('aaa', 0, 1, MACHINE), ('bbb', 1, 2, MACHINE), ('ccc', 2, 3, MACHINE)],
                   sentences=[(0, 4), (4, 9), (9, 13)])
    plan = _plan(layer, [_heard('B', 1, 2)])
    assert plan.counts == Written(added=1, replaced=1)
    assert plan.cuts == [(4, 9)] and plan.places == [(4, ' ', ' ')]


def test_a_segment_goes_with_its_whole_sentence():
    layer = _layer(' uno dos ', segments=[('uno', 0, 1, MACHINE), ('dos', 1, 2, MACHINE)])
    # At the start of the body it takes the space after it (the helper's
    # blank last sentence keeps " dos" off the end).
    assert _plan(layer, [_heard('one', 0, 1)]).cuts == [(0, 5)]
    assert _plan(layer, [_heard('two', 1, 2)]).cuts == [(4, 8)]
    only = _layer('solo', segments=[('solo', 0, 1, MACHINE)])
    plan = _plan(only, [_heard('alone', 0, 1)])
    assert plan.cuts == [(0, 4)] and plan.text_layer['text']['body'] == ''
    assert _tokens(plan.text_layer, SENT) == []


def test_neighbours_are_taken_out_right_to_left_each_in_the_body_the_one_before_left():
    layer = _layer('aaa bbb ccc ddd', segments=[('aaa', 0, 1, MACHINE), ('bbb', 1, 2, MACHINE),
                                                ('ccc', 2, 3, MACHINE), ('ddd', 3, 4, MACHINE)])
    plan = _plan(layer, [_heard('X', 0.5, 1.5), _heard('Y', 1.5, 2.5)])
    assert plan.counts == Written(added=2, replaced=3)
    assert plan.cuts == [(7, 11), (3, 7), (0, 4)]
    assert plan.text_layer['text']['body'] == 'ddd'
    # Both heard segments go where "aaa" stood, in time order.
    assert plan.places == [(0, '', ''), (0, '', ' ')]


def test_written_counts_name_every_count_for_the_result():
    assert written_counts(Written(added=2, replaced=1, kept=3, tangled=4, unchanged=5, skipped=6), 7) == {
        'segments_added': 2, 'segments_replaced': 1, 'segments_kept': 3, 'segments_tangled': 4,
        'segments_unchanged': 5, 'segments_gaps': 0, 'segments_skipped': 13}


# --- what the processor sends --------------------------------------------------

def _document(layer):
    return {'id': 'd1', 'version': 3, 'text_layers': [layer]}


def _write(layer, alignments, **kwargs):
    client = testing.FakeClient([_document(layer)])
    with locked_for_writes(client, 'd1'):
        written = AlignmentProcessor().process_alignments(
            client, 'd1', alignments, TEXT_LAYER, ALIGN, SENT, testing.Helper(),
            prov_source='service:asr:test', **kwargs)
    return client, written


def _sent(client):
    out = []
    for kind, payload in client.calls:
        args = payload['args'] if isinstance(payload, dict) and 'args' in payload else payload
        if kind == 'tokens.bulk_delete':
            out.append(('bulk_delete', list(payload)))
        elif kind == 'texts.update':
            out.append(('text_update', [(op['type'], op['index'], op['value']) for op in args[1]]))
        elif kind == 'tokens.bulk_create':
            out.append(('bulk_create', [(op['begin'], op['end']) for op in payload]))
        elif kind == 'tokens.split':
            out.append(('split', args[0], args[1]))
    return out


def test_the_replaced_segment_goes_first_then_its_text_then_the_new_text_in_one_batch():
    layer = _layer(THREE, segments=THREE_SEGMENTS)
    client, written = _write(layer, [Alignment('three', 1.0, 2.0)])
    assert written == Written(added=1, replaced=1)
    assert _sent(client) == [
        ('bulk_delete', ['a1']),
        ('text_update', [('delete', 7, 5)]),
        # Placed in "uno dos cuatro", after "uno dos".
        ('text_update', [('insert', 7, ' three')]),
        ('bulk_create', [(8, 13)]),
        ('split', 's0', 7),
    ]
    assert len(client.batches) == 1


def test_a_run_that_replaces_nothing_sends_no_delete():
    layer = _layer(THREE, segments=[(t, a, b, {}) for t, a, b, _ in THREE_SEGMENTS])
    client, written = _write(layer, [Alignment('three', 1.0, 2.0)])
    assert written == Written(kept=1, skipped=1)
    assert _sent(client) == []


def test_overwrite_is_passed_through():
    layer = _layer(THREE, segments=[(t, a, b, {}) for t, a, b, _ in THREE_SEGMENTS])
    client, written = _write(layer, [Alignment('three', 1.0, 2.0)], overwrite=True)
    assert written == Written(added=1, replaced=1)
    assert _sent(client)[0] == ('bulk_delete', ['a1'])


def test_a_refused_placement_sends_nothing_the_delete_it_would_make_included():
    # The document's segments are out of time order in the text, so the
    # heard segment at 3.5 s has no place: refused before anything is sent.
    layer = _layer('aaaaa bbbbb ccc', segments=[('aaaaa', 5.0, 6.0, MACHINE), ('bbbbb', 1.0, 2.0, {}),
                                                ('ccc', 3.0, 4.0, MACHINE)])
    client = testing.FakeClient([_document(layer)])
    with pytest.raises(ValueError) as caught:
        with locked_for_writes(client, 'd1'):
            AlignmentProcessor().process_alignments(
                client, 'd1', [Alignment('new', 3.5, 4.5)], TEXT_LAYER, ALIGN, SENT, testing.Helper(),
                prov_source='service:asr:test')
    assert 'time order' in str(caught.value)
    assert _sent(client) == []


# --- fix round (REV-RERUN) -----------------------------------------------------

def _body_after(client, body):
    """``body`` with every text update the client sent applied in order."""
    for kind, payload in client.calls:
        if kind != 'texts.update':
            continue
        args = payload['args'] if isinstance(payload, dict) and 'args' in payload else payload
        for op in args[1]:
            i = op['index']
            if op['type'] == 'delete':
                body = body[:i] + body[i + op['value']:]
            else:
                body = body[:i] + op['value'] + body[i:]
    return body


def test_s2_new_text_goes_where_the_old_text_stood_not_before_a_persons_note():
    body = 'person says [laughs] machine says'
    layer = _layer(body, segments=[('person says', 0, 1, {}), ('machine says', 2, 3, MACHINE)],
                   sentences=[(0, 20), (20, 33)],
                   translations=[{'id': 't', 'tokens': ['s0'], 'value': 'a person wrote this'}])
    client, written = _write(layer, [Alignment('MACHINE SAYS', 2, 3)])
    assert written == Written(added=1, replaced=1)
    assert _body_after(client, body) == 'person says [laughs] MACHINE SAYS'
    # The person's sentence keeps its note: the one split is at the insert.
    assert [x for x in _sent(client) if x[0] == 'split'] == [('split', 's0', 20)]


def test_s2_a_title_line_and_its_line_break_stay_above_the_transcript():
    body = 'Title line\nuno dos'
    layer = _layer(body, segments=[('uno', 0, 1, MACHINE), ('dos', 1, 2, MACHINE)],
                   sentences=[(0, 11), (11, 14), (14, 18)])
    client, written = _write(layer, [Alignment('UNO', 0, 1)])
    assert written == Written(added=1, replaced=1)
    assert _body_after(client, body) == 'Title line\nUNO dos'


def test_s2_line_breaks_between_segments_stay():
    body = 'uno\ndos\ntres'
    layer = _layer(body, segments=[('uno', 0, 1, MACHINE), ('dos', 1, 2, MACHINE), ('tres', 2, 3, MACHINE)])
    client, written = _write(layer, [Alignment('DOS-LONGER', 1, 2)])
    assert written == Written(added=1, replaced=1)
    assert _body_after(client, body) == 'uno\nDOS-LONGER\ntres'


@pytest.mark.parametrize('what', ['span', 'link'])
def test_s3_a_persons_span_or_link_on_the_segment_itself_keeps_it(what):
    layer = _layer(THREE, segments=THREE_SEGMENTS)
    align = layer['token_layers'][0]
    if what == 'span':
        align['span_layers'] = [{'id': 'note', 'spans': [{'id': 'n', 'tokens': ['a1'], 'value': 'NOTE'}],
                                 'relation_layers': []}]
    else:
        align['vocabs'] = [{'id': 'v2', 'vocab_links': [{'id': 'l', 'tokens': ['a1'], 'vocab_item': {'id': 'e'}}]}]
    assert _plan(layer, [_heard('three', 1.0, 2.0)]).counts == Written(kept=1, skipped=1)


def test_a_heard_segment_over_a_kept_one_leaves_a_counted_gap_where_its_machine_text_went():
    body = 'alpha beta gamma kappa'
    layer = _layer(body, segments=[('alpha beta gamma', 0, 2, MACHINE),
                                   ('kappa', 2.5, 4, {**MACHINE, 'provConfirmed': True})])
    client, written = _write(layer, [Alignment('ALPHA', 0, 1, {}), Alignment('BETA GAMMA KAP', 1, 3, {})])
    # ALPHA replaces "alpha beta gamma". The heard segment over "kappa" is
    # left out, so its stretch from 1 s to 2.5 s has no text: one gap.
    assert written == Written(added=1, replaced=1, kept=1, skipped=1, gaps=1)
    assert _body_after(client, body) == 'ALPHA kappa'


def test_a_chain_of_overlaps_does_not_chain_one_pass_replaces_all_but_the_heard_segment_over_the_kept_one():
    body = 'a b c d e'
    layer = _layer(body, segments=[('a', 0, 1, MACHINE), ('b', 1, 2, MACHINE), ('c', 2, 3, {}),
                                   ('d', 3, 4, MACHINE), ('e', 4, 5, MACHINE)])
    # A over a and b, B over b and c (kept), D over d alone, E over e alone.
    plan = _plan(layer, [_heard('A', 0.5, 1.5), _heard('B', 1.5, 2.5), _heard('D', 3, 4), _heard('E', 4, 5)])
    assert sorted(s['id'] for s in plan.deleted) == ['a0', 'a1', 'a3', 'a4']
    assert plan.counts == Written(added=3, replaced=4, kept=1, skipped=1, gaps=1)


def test_m1_two_machine_segments_in_one_sentence_are_kept_without_overwrite():
    layer = _layer('a17 b17 a18 b18', segments=[('a17 b17', 0, 1, MACHINE), ('a18 b18', 1, 2, MACHINE)],
                   sentences=[(0, 15)])
    assert _plan(layer, [_heard('X', 0, 1)]).counts == Written(kept=1, skipped=1)
    assert _plan(layer, [_heard('X', 0, 1)], overwrite=True).counts == Written(added=1, replaced=1)


def test_m2_a_sentence_that_ends_in_its_space_beside_a_translated_one_is_replaced():
    body = 'aa bb cc dd ee'
    layer = _layer(body, segments=[('aa bb', 0, 1, MACHINE), ('cc dd', 1, 2, MACHINE), ('ee', 2, 3, MACHINE)],
                   sentences=[(0, 6), (6, 11), (11, 14)],
                   translations=[{'id': 't', 'tokens': ['s0'], 'value': 'P-TRANS-1'}])
    plan = _plan(layer, [_heard('CC DD', 1, 2)])
    assert plan.counts == Written(added=1, replaced=1)
    assert plan.cuts == [(6, 11)]


def test_s5_new_text_whose_place_would_break_time_order_is_left_out_and_the_text_stays():
    # Ana's two segments with Ben's between them in the text. Ana heard once
    # over both: where her first stood would put it before Ben's, which
    # begins earlier, so it is left out and nothing moves.
    ana = {**MACHINE, 'speaker': 'Ana'}
    body = 'ana one ben one ana two'
    layer = _layer(body, segments=[('ana one', 0, 2, ana), ('ben one', 1, 3, {**MACHINE, 'speaker': 'Ben'}),
                                   ('ana two', 2.5, 4, ana)])
    client, written = _write(layer, [Alignment('ANA', 1.5, 4, {'speaker': 'Ana'})])
    assert written == Written(skipped=1)
    assert _body_after(client, body) == body


def _not_cut(client, after, text):
    """Whether no sentence split falls inside ``text`` (found in ``after``)."""
    at = after.index(text)
    return not [x for x in _sent(client) if x[0] == 'split' and at < x[2] < at + len(text)]


def _segments_after(client, body):
    """The text of each segment the client created, on the body as sent."""
    after = _body_after(client, body)
    made = [x for kind, payload in client.calls if kind == 'tokens.bulk_create'
            for x in payload]
    return after, [after[t['begin']:t['end']] for t in made]


def test_s5_an_extra_utterance_after_a_replaced_one_goes_after_it_and_a_note_stays():
    # The reviewer's t9: "dos" holds the person's note, so it is kept, "tres"
    # is replaced and one more utterance is heard at the end.
    body = 'uno dos\n[note]\n tres'
    layer = _layer(body, segments=[('uno', 0, 1, MACHINE), ('dos', 1, 2, MACHINE), ('tres', 2, 3, MACHINE)],
                   sentences=[(0, 3), (3, 16), (16, 21)])
    client, written = _write(layer, [Alignment('uno', 0, 1), Alignment('DOS', 1, 2), Alignment('TRES', 2, 3),
                                     Alignment('CUATRO', 3.5, 4)])
    assert written == Written(added=2, replaced=1, kept=1, unchanged=1, skipped=1)
    after, made = _segments_after(client, body)
    assert after == 'uno dos\n[note]\n TRES CUATRO'
    assert made == ['TRES', 'CUATRO']
    # The kept sentence is not cut.
    assert _not_cut(client, after, 'dos\n[note]')


@pytest.mark.parametrize('where', ['start', 'middle', 'end'])
@pytest.mark.parametrize('between', ['\n[note]\n', 'TITLE\n', '\n'])
def test_s5_an_extra_utterance_moves_no_text_between_segments(where, between):
    # Three machine rows with a person's note or a line break after "dos",
    # or a title line before "uno". Each row is heard anew, and one more
    # utterance at the start, in the gap in the middle or at the end. The
    # text between keeps its neighbours and its sentence is not cut.
    if between == 'TITLE\n':
        body, sents = 'TITLE\nuno dos tres', [(0, 10), (10, 14), (14, 18)]
    else:
        body = 'uno dos' + between + 'tres'
        sents = [(0, 4), (4, 7 + len(between)), (7 + len(between), len(body))]
    layer = _layer(body, segments=[('uno', 2, 3, MACHINE), ('dos', 3, 4, MACHINE), ('tres', 6, 7, MACHINE)],
                   sentences=sents)
    holder = next(body[a:z].strip() for a, z in sents if between in body[a:z])
    extra = {'start': (0, 1), 'middle': (4.5, 5.5), 'end': (8, 9)}[where]
    client, written = _write(layer, [Alignment('uno', 2, 3), Alignment('DOS', 3, 4), Alignment('X', *extra),
                                     Alignment('TRES', 6, 7)])
    after, made = _segments_after(client, body)
    assert after.count(between) == 1 and 'X' in made
    at = after.index(between)
    if between == 'TITLE\n':
        # Before every segment, as on a first run, the title's sentence whole.
        assert after.endswith('TITLE\nuno ' + after[at + 10:]) and 'tres' not in after
    else:
        assert after.index('TRES') > at and after.rfind('dos', 0, at) + after.rfind('DOS', 0, at) > -2
    if between != '\n':
        assert _not_cut(client, after, holder)


def test_n3_no_gap_is_counted_where_a_written_heard_segment_covers_the_removed_time():
    # The reviewer's t7 "covered": M2 is left out over "kk", but M1 covers
    # all the time of "mm" that M2 shared, so no stretch lost its text.
    layer = _layer('mm kk', segments=[('mm', 0, 2, MACHINE), ('kk', 2.5, 4, {**MACHINE, 'provConfirmed': True})])
    plan = _plan(layer, [_heard('M1', 0, 2), _heard('M2', 1.5, 3)])
    assert plan.counts == Written(added=1, replaced=1, kept=1, skipped=1, gaps=0)


def test_a_place_is_where_the_text_stood_after_a_later_delete_takes_the_space_up_to_it():
    # The e2e case: "four five!" is a person's. "three" goes first, then
    # "one two" at the start of the body takes the space after it, which
    # stood before "three". DOS goes where "three" stood, before "four five!".
    body = 'one two three four five!'
    layer = _layer(body, segments=[('one two', 0, 1.5, MACHINE), ('three', 1.5, 3, MACHINE),
                                   ('four five!', 3, 4.5, {})])
    client, written = _write(layer, [Alignment('uno', 0, 1.5), Alignment('dos', 1.5, 3),
                                     Alignment('tres', 3, 4.5)])
    assert written == Written(added=2, replaced=2, kept=1, skipped=1)
    assert _body_after(client, body) == 'uno dos four five!'
