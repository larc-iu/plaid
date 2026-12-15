"""What a service writes, needs and accepts (``build_extras``)."""

import pytest

from plaid_client import PRODUCTS, TASKS, BaseService, build_extras


def test_the_vocabulary():
    assert PRODUCTS.ALL == ('segments', 'speakers', 'transcript', 'tokens', 'morphemes', 'glosses',
                            'field', 'translation')
    assert (PRODUCTS.SEGMENTS, PRODUCTS.SPEAKERS, PRODUCTS.TRANSCRIPT) == ('segments', 'speakers', 'transcript')


def test_each_list_is_in_the_extras_only_when_it_names_something():
    extras = build_extras([TASKS.TRANSCRIBE], writes=['transcript'], needs=['segments'])
    assert extras['writes'] == ['transcript'] and extras['needs'] == ['segments']
    assert 'accepts' not in extras
    fused = build_extras([TASKS.TRANSCRIBE], writes=['segments', 'transcript'])
    assert fused['writes'] == ['segments', 'transcript'] and 'needs' not in fused
    assert 'writes' not in build_extras([TASKS.LINK_VOCAB])


@pytest.mark.parametrize('kwargs', [
    # Not a product.
    {'writes': ['transcript', 'text']},
    # Twice.
    {'writes': ['transcript', 'transcript']},
    # Needed or accepted, and written.
    {'writes': ['segments', 'transcript'], 'needs': ['segments']},
    {'writes': ['segments', 'transcript'], 'accepts': ['segments']},
    # Both needed and accepted.
    {'writes': ['transcript'], 'needs': ['segments'], 'accepts': ['segments']},
    # A transcriber says what it writes, and it writes the transcript.
    {},
    {'writes': ['segments']},
    {'writes': ['transcript', 'glosses']},
])
def test_a_transcriber_declaration_that_does_not_hold_is_refused(kwargs):
    with pytest.raises(ValueError):
        build_extras([TASKS.TRANSCRIBE], **kwargs)


def test_a_speech_detector_writes_segments_or_speakers():
    assert build_extras([TASKS.DETECT_SPEECH], writes=['segments'])['writes'] == ['segments']
    # A speaker identifier of either kind.
    assert build_extras([TASKS.DETECT_SPEECH], writes=['speakers'], needs=['segments'])['needs'] == ['segments']
    assert build_extras([TASKS.DETECT_SPEECH], writes=['segments', 'speakers'])['writes'] == ['segments', 'speakers']
    for writes in ([], ['transcript']):
        with pytest.raises(ValueError):
            build_extras([TASKS.DETECT_SPEECH], writes=writes)


@pytest.mark.parametrize('task,kwargs', [
    # Speakers never reach a transcriber without segments.
    (TASKS.TRANSCRIBE, {'writes': ['transcript'], 'needs': ['speakers']}),
    # A detector is handed nothing from a later step.
    (TASKS.DETECT_SPEECH, {'writes': ['segments'], 'needs': ['speakers']}),
    # Not a speech product.
    (TASKS.DETECT_SPEECH, {'writes': ['segments'], 'needs': ['transcript']}),
    (TASKS.DETECT_SPEECH, {'writes': ['speakers'], 'needs': ['segments', 'glosses']}),
    (TASKS.TRANSCRIBE, {'writes': ['transcript'], 'accepts': ['glosses']}),
])
def test_a_speech_service_is_handed_only_what_an_earlier_step_makes(task, kwargs):
    with pytest.raises(ValueError):
        build_extras([task], **kwargs)


def test_a_transcriber_may_accept_speakers_but_not_need_them():
    extras = build_extras([TASKS.TRANSCRIBE], writes=['transcript'], needs=['segments'], accepts=['speakers'])
    assert extras['accepts'] == ['speakers']
    with pytest.raises(ValueError):
        build_extras([TASKS.TRANSCRIBE], writes=['transcript'], needs=['segments', 'speakers'])


def test_needs_and_accepts_come_with_writes():
    with pytest.raises(ValueError):
        build_extras([TASKS.LINK_VOCAB], needs=['segments'])
    with pytest.raises(ValueError):
        build_extras([TASKS.LINK_VOCAB], accepts=['segments'])


def test_each_kind_of_analysis_service_declares_what_it_writes():
    assert build_extras([TASKS.TOKENIZE], writes=['tokens'])['writes'] == ['tokens']
    assert build_extras([TASKS.TRANSLATE], writes=['translation'])['writes'] == ['translation']
    fused = build_extras([TASKS.ANALYZE], writes=['morphemes', 'glosses'])
    assert fused['writes'] == ['morphemes', 'glosses'] and 'needs' not in fused
    assert build_extras([TASKS.ANALYZE], writes=['morphemes'])['writes'] == ['morphemes']
    glosser = build_extras([TASKS.ANALYZE], writes=['glosses'], needs=['morphemes'])
    assert glosser['needs'] == ['morphemes']
    tagger = build_extras([TASKS.TAG], writes=['field'], field={'scope': 'Word', 'name': 'POS'})
    assert tagger['field'] == {'scope': 'Word', 'name': 'POS'} and tagger['tasks'] == ['tag']
    morpheme_tagger = build_extras([TASKS.TAG], writes=['field'], needs=['morphemes'],
                                   field={'scope': 'Morpheme', 'name': 'Type'})
    assert morpheme_tagger['needs'] == ['morphemes']
    assert 'field' not in fused
    with_id = build_extras([TASKS.TAG], writes=['field'], field={'scope': 'Word', 'name': 'POS', 'id': 'sl1'})
    assert with_id['field'] == {'scope': 'Word', 'name': 'POS', 'id': 'sl1'}
    # A tokenizer may leave its products unsaid.
    assert 'writes' not in build_extras([TASKS.TOKENIZE])


@pytest.mark.parametrize('task,kwargs', [
    # Undeclared.
    (TASKS.ANALYZE, {}),
    (TASKS.TRANSLATE, {}),
    (TASKS.TAG, {}),
    # Not this task's product.
    (TASKS.TOKENIZE, {'writes': ['tokens', 'morphemes']}),
    (TASKS.ANALYZE, {'writes': ['morphemes', 'glosses', 'field'], 'field': {'scope': 'Word', 'name': 'POS'}}),
    (TASKS.TRANSLATE, {'writes': ['glosses'], 'needs': ['morphemes']}),
    (TASKS.TAG, {'writes': ['glosses'], 'needs': ['morphemes']}),
    # A glosser that does not segment needs morphemes.
    (TASKS.ANALYZE, {'writes': ['glosses']}),
    (TASKS.ANALYZE, {'writes': ['glosses'], 'accepts': ['morphemes']}),
    # Handed only morphemes, and only from a step before its own.
    (TASKS.ANALYZE, {'writes': ['morphemes'], 'needs': ['tokens']}),
    (TASKS.ANALYZE, {'writes': ['glosses'], 'needs': ['morphemes', 'translation']}),
    (TASKS.TRANSLATE, {'writes': ['translation'], 'accepts': ['morphemes']}),
    (TASKS.TOKENIZE, {'writes': ['tokens'], 'needs': ['morphemes']}),
    (TASKS.TAG, {'writes': ['field'], 'needs': ['glosses'], 'field': {'scope': 'Word', 'name': 'POS'}}),
])
def test_an_analysis_declaration_that_does_not_hold_is_refused(task, kwargs):
    with pytest.raises(ValueError):
        build_extras([task], **kwargs)


@pytest.mark.parametrize('field', [
    None,
    {'scope': 'Word'},
    {'scope': 'Word', 'name': ''},
    {'scope': 'word', 'name': 'POS'},
    {'scope': 'Word', 'name': 'POS', 'id': ''},
    {'scope': 'Word', 'name': 'POS', 'layer': 'x'},
    'POS',
])
def test_a_service_that_writes_field_names_it(field):
    with pytest.raises(ValueError):
        build_extras([TASKS.TAG], writes=['field'], field=field)


def test_field_goes_only_with_writes_naming_field():
    with pytest.raises(ValueError):
        build_extras([TASKS.ANALYZE], writes=['morphemes', 'glosses'], field={'scope': 'Word', 'name': 'POS'})


def test_a_base_service_passes_the_lists_on():
    class Transcriber(BaseService):
        def process_request(self, request_data, response_helper):
            pass

    service = Transcriber('asr:x', 'X', 'x', tasks=[TASKS.TRANSCRIBE], writes=['transcript'],
                          accepts=['segments'])
    assert service.extras['writes'] == ['transcript'] and service.extras['accepts'] == ['segments']
    assert 'regions' not in service.extras and 'detect_speech_first' not in service.extras

    class Tagger(Transcriber):
        pass

    tagger = Tagger('tag:x', 'X', 'x', tasks=[TASKS.TAG], writes=['field'], field={'scope': 'Word', 'name': 'POS'})
    assert tagger.extras['field'] == {'scope': 'Word', 'name': 'POS'}
