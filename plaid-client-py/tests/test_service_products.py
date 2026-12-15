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
    assert 'writes' not in build_extras([TASKS.TOKENIZE])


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
        build_extras([TASKS.TOKENIZE], needs=['segments'])
    with pytest.raises(ValueError):
        build_extras([TASKS.TOKENIZE], accepts=['segments'])


def test_a_base_service_passes_the_lists_on():
    class Transcriber(BaseService):
        def process_request(self, request_data, response_helper):
            pass

    service = Transcriber('asr:x', 'X', 'x', tasks=[TASKS.TRANSCRIBE], writes=['transcript'],
                          accepts=['segments'])
    assert service.extras['writes'] == ['transcript'] and service.extras['accepts'] == ['segments']
    assert 'regions' not in service.extras and 'detect_speech_first' not in service.extras
