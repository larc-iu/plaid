"""The Whisper transcribe service's REQUEST HANDLER, driven end to end.

Whisper itself is replaced at its one seam (``whisper.load_model``), and the
document and its recording at the client, so a whole run --
fetch, download, transcribe, write, report -- happens in milliseconds with no
model and no server.

Run: pytest plaid-igt/services/tests
"""

import argparse
import pathlib
import threading
import types

import pytest
from plaid_client import testing as servicetest
from plaid_client.http import PlaidAPIError
from plaid_client.service import service_version

SERVICES = pathlib.Path(__file__).resolve().parent.parent

DOC = 'd1'
TEXT_LAYER = 'text-layer'
ALIGN_LAYER = 'align-layer'
SENTENCE_LAYER = 'sentence-layer'
MEDIA_URL = '/api/v1/documents/d1/media?v=3'
SOURCE = 'service:asr:whisper-asr'

REQUEST = {
    'document_id': DOC,
    'text_layer_id': TEXT_LAYER,
    'alignment_token_layer_id': ALIGN_LAYER,
    'sentence_token_layer_id': SENTENCE_LAYER,
    'model_size': 'small',
    'language': 'tr',
    'overwrite': False,
}

SEGMENTS = [
    {'text': ' evler geliyor', 'start': 0.0, 'end': 1.5,
     'avg_logprob': -0.25, 'no_speech_prob': 0.01},
    {'text': ' kedi uyuyor', 'start': 1.5, 'end': 3.0,
     'avg_logprob': -0.4, 'no_speech_prob': 0.02},
]


# --- the seams ---------------------------------------------------------------

class _Transcriber:
    """Stands in for a loaded Whisper model."""

    device = 'cpu'
    is_multilingual = True
    dims = types.SimpleNamespace(n_mels=128)
    #: What language detection finds, as Whisper's per-language probabilities.
    language_probs = {'tr': 0.1, 'az': 0.8, 'en': 0.1}

    def __init__(self, calls, segments, before_return=None):
        self._calls = calls
        self._segments = segments
        self._before_return = before_return

    def detect_language(self, mel):
        self._calls.append(('detect_language', mel))
        return None, dict(self.language_probs)

    def transcribe(self, audio_path, **options):
        self._calls.append(('transcribe', audio_path, options))
        if self._before_return:
            self._before_return()
        # ``segments`` may be a function of the call's number, for a model
        # that hears something else in each clip it is handed.
        if callable(self._segments):
            n = sum(1 for c in self._calls if c[0] == 'transcribe') - 1
            return {'segments': self._segments(n, audio_path)}
        return {'segments': self._segments}


def fake_whisper(segments=SEGMENTS, before_return=None, audio_seconds=10.0):
    """A ``whisper`` module that loads instantly and transcribes to order.
    Its ``load_audio`` decodes any file to ``audio_seconds`` of silence."""
    module = types.ModuleType('whisper')
    module.calls = []
    module.load_model = lambda name: (
        module.calls.append(('load_model', name))
        or _Transcriber(module.calls, segments, before_return))

    def load_audio(path):
        import numpy as np
        module.calls.append(('load_audio', path))
        return np.zeros(int(audio_seconds * 16000), dtype='float32')
    module.load_audio = load_audio

    # Whisper's own language detection seams, as its transcribe uses them.
    class _Mel:
        def __init__(self, what):
            self.what = what

        def to(self, device):
            return self
    module.audio = types.SimpleNamespace(N_SAMPLES=480000, N_FRAMES=3000)
    module.log_mel_spectrogram = lambda samples, n_mels, padding=0: (
        module.calls.append(('log_mel_spectrogram', len(samples), n_mels, padding))
        or _Mel('mel'))
    module.pad_or_trim = lambda mel, n: (
        module.calls.append(('pad_or_trim', n)) or _Mel('first 30 s'))
    return module


def load_whisper(segments=SEGMENTS, before_return=None, audio_seconds=10.0):
    module = fake_whisper(segments, before_return, audio_seconds)
    service = servicetest.load_service(SERVICES / 'igt_transcribe_whisper.py',
                                       {'whisper': module})
    return service, module


def _media(monkeypatch, size=3 << 20, chunks=3):
    """A recording that arrives in ``chunks`` pieces through the client's
    ``documents.get_media``, recording what it was asked."""
    seen = {}

    def get_media(self, document_id, *, to_path=None, on_progress=None, timeout=None):
        self._root.record('read', document_id)
        seen.update(document_id=document_id, timeout=timeout)
        piece = b'\0' * (size // chunks)
        with open(to_path, 'wb') as f:
            for n in range(1, chunks + 1):
                f.write(piece)
                if on_progress:
                    on_progress({'loaded': n * len(piece), 'total': size})
        return to_path

    monkeypatch.setattr(servicetest.FakeClient._Documents, 'get_media', get_media,
                        raising=False)
    return seen


def _document(*, body='', media_url=MEDIA_URL, sentences=(), align=(), sentence_spans=()):
    return {
        'id': DOC,
        'version': 58,
        'media_url': media_url,
        'text_layers': [{
            'id': TEXT_LAYER,
            'text': {'id': 'text-1', 'body': body},
            'token_layers': [
                {'id': ALIGN_LAYER, 'name': 'Alignment',
                 'tokens': [{'id': f'a{i}', 'begin': b, 'end': e,
                             'metadata': {'timeBegin': tb, 'timeEnd': te}}
                            for i, (b, e, tb, te) in enumerate(align)]},
                {'id': SENTENCE_LAYER, 'name': 'Sentences',
                 'tokens': [{'id': f's{i}', 'begin': b, 'end': e}
                            for i, (b, e) in enumerate(sentences)],
                 'span_layers': [{'id': 'note', 'name': 'Note', 'spans': list(sentence_spans)}],
                 'vocabs': []},
            ],
        }],
    }


def _service(module, fails=None, documents=None, model='base'):
    service = module.WhisperASRService()
    service.setup(argparse.Namespace(model=model, no_keep_loaded=False))
    service.client = servicetest.FakeClient(documents or [_document()], fails=fails)
    return service


# --- the happy path ----------------------------------------------------------

def test_a_transcription_lands_stamped_machine_made_and_never_confirmed(monkeypatch):
    _media(monkeypatch)
    module, whisper = load_whisper()
    service = _service(module)
    helper = servicetest.run(service, REQUEST)

    assert helper.errors == []
    [result] = helper.results
    assert result['status'] == 'success'
    assert result['document_id'] == DOC
    assert result['segments_transcribed'] == 2
    assert result['tokens_created'] == 2
    assert (result['segments_added'], result['segments_skipped']) == (2, 0)
    assert 'stopped' not in result

    # The text gained both segments, and each got an alignment token stamped
    # machine-made with the model's own scores in provDetail.
    [update] = service.client.payloads('texts.update')
    (text_id, edits) = update['args']
    assert text_id == 'text-1'
    # The document has no word layer, so the update names none.
    assert update['kwargs'] == {'tokenize_layer': None}
    assert [op['value'] for op in edits] == ['evler geliyor', ' kedi uyuyor']

    [ops] = [ops for ops in service.client.payloads('tokens.bulk_create')
             if ops[0]['token_layer_id'] == ALIGN_LAYER]
    assert [(op['begin'], op['end']) for op in ops] == [(0, 13), (14, 25)]
    for op, segment in zip(ops, SEGMENTS):
        meta = op['metadata']
        assert meta['prov'] == 'inferred'
        assert meta['provSource'] == SOURCE
        assert 'provConfirmed' not in meta
        assert 'provProb' not in meta          # avg_logprob is not a probability
        assert meta['provDetail'] == {'model': 'whisper-small',
                                      'version': service_version(module.__file__),
                                      'avgLogprob': segment['avg_logprob'],
                                      'noSpeechProb': segment['no_speech_prob']}
        assert meta['timeBegin'] == segment['start'] and meta['timeEnd'] == segment['end']

    # The per-request model size is what got loaded, and the language was forced.
    assert ('load_model', 'small') in whisper.calls
    assert [call[2] for call in whisper.calls if call[0] == 'transcribe'] == [{'language': 'tr'}]
    # One audit entry names the run, and the writes sit under it.
    assert service.client.operations == ['Whisper ASR transcription (tr)']


def test_the_transcription_names_who_asked_in_history_and_on_what_it_writes(monkeypatch):
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module)
    service.client.users = types.SimpleNamespace(
        get=lambda uid: {'id': uid, 'display_name': 'second'})
    servicetest.run(service, {**REQUEST, 'requester_id': 'second@x.com'})

    assert service.client.operations == ['Whisper ASR transcription (tr), requested by second']
    [ops] = [ops for ops in service.client.payloads('tokens.bulk_create')
             if ops[0]['token_layer_id'] == ALIGN_LAYER]
    for op in ops:
        assert op['metadata']['provDetail']['requestedBy'] == 'second@x.com'
        assert op['metadata']['provDetail']['model'] == 'whisper-small'


def test_the_token_and_the_sentence_partition_go_in_one_batch(monkeypatch):
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module)
    servicetest.run(service, REQUEST)
    kinds = [kind for kind, _ in service.client.writes]
    # text edit, the alignment tokens, then the sentence partition reset --
    # all of it queued and submitted together.
    assert kinds == ['texts.update', 'tokens.bulk_create', 'tokens.bulk_create']
    assert service.client.operations == ['Whisper ASR transcription (tr)']


def _with_word_layer(doc, tokenize=None):
    config = {'plaid': {'role': 'word'}, 'igt': {}}
    if tokenize is not None:
        config['igt']['tokenizeNewText'] = tokenize
    doc['text_layers'][0]['token_layers'].append(
        {'id': 'word-layer', 'name': 'Words', 'config': config, 'tokens': []})
    return doc


def test_a_run_over_a_persons_segments_adds_nothing_and_says_so(monkeypatch):
    """REV-N5-APPS R6: the app said "Transcription complete" for a run that
    wrote nothing. The result counts the segments added, the heard ones
    skipped and the person's segments kept (they carry no machine stamp)."""
    _media(monkeypatch)
    module, _ = load_whisper()
    doc = _document(body='evler geliyor kedi uyuyor', sentences=[(0, 25)],
                    align=[(0, 13, 0.0, 2.5), (14, 25, 2.5, 5.0)])
    service = _service(module, documents=[doc])
    helper = servicetest.run(service, REQUEST)
    assert helper.errors == []
    [result] = helper.results
    assert (result['segments_added'], result['segments_skipped'], result['segments_kept'],
            result['segments_replaced']) == (0, 2, 2, 0)
    assert service.client.payloads('texts.update') == []


def _machine_document(stamp=None):
    """A document a first run transcribed: two segments stamped machine-made
    (or with ``stamp``), each with a sentence of its own."""
    doc = _document(body='evler geliyor kedi uyuyor', sentences=[(0, 13), (13, 25)],
                    align=[(0, 13, 0.0, 1.5), (14, 25, 1.5, 3.0)])
    for token in doc['text_layers'][0]['token_layers'][0]['tokens']:
        token['metadata'].update(stamp if stamp is not None else {'prov': 'inferred', 'provSource': SOURCE})
    return doc


def test_the_service_declares_overwrite_off_by_default():
    module, _ = load_whisper()
    [param] = [p for p in _service(module).extras['parameters'] if p['key'] == 'overwrite']
    assert (param['type'], param['default'], param['label']) == (
        'boolean', False, 'Overwrite human-edited annotations')


def test_a_second_run_replaces_its_own_unchecked_segments_and_says_so(monkeypatch):
    _media(monkeypatch)
    module, _ = load_whisper(segments=[
        {'text': ' evler gelir', 'start': 0.0, 'end': 1.5},
        {'text': ' kedi uyur', 'start': 1.5, 'end': 3.0}])
    service = _service(module, documents=[_machine_document()])
    helper = servicetest.run(service, REQUEST)
    assert helper.errors == []
    [result] = helper.results
    assert (result['segments_added'], result['segments_replaced'], result['segments_kept'],
            result['segments_unchanged'], result['segments_skipped']) == (2, 2, 0, 0, 0)
    assert [sorted(ids) for ids in service.client.payloads('tokens.bulk_delete')] == [['a0', 'a1']]
    deletes, inserts = service.client.payloads('texts.update')
    # The deletes go as a save of their own, with no word layer named.
    assert [op['type'] for op in deletes[1]] == ['delete', 'delete']
    assert [op['value'] for op in inserts['args'][1]] == ['evler gelir', ' kedi uyur']
    assert service.client.operations == ['Whisper ASR transcription (tr)']


def test_a_second_identical_run_writes_nothing(monkeypatch):
    _media(monkeypatch)
    module, _ = load_whisper(segments=[
        {'text': ' evler geliyor', 'start': 0.0, 'end': 1.5},
        {'text': ' kedi uyuyor', 'start': 1.5, 'end': 3.0}])
    service = _service(module, documents=[_machine_document()])
    helper = servicetest.run(service, REQUEST)
    [result] = helper.results
    assert (result['segments_added'], result['segments_unchanged']) == (0, 2)
    assert service.client.writes == []


@pytest.mark.parametrize('overwrite', [False, True])
def test_checked_segments_are_kept_unless_the_run_says_overwrite(monkeypatch, overwrite):
    _media(monkeypatch)
    module, _ = load_whisper(segments=[
        {'text': ' evler gelir', 'start': 0.0, 'end': 1.5},
        {'text': ' kedi uyur', 'start': 1.5, 'end': 3.0}])
    checked = {'prov': 'inferred', 'provSource': SOURCE, 'provConfirmed': True}
    service = _service(module, documents=[_machine_document(checked)])
    helper = servicetest.run(service, {**REQUEST, 'overwrite': overwrite})
    [result] = helper.results
    if overwrite:
        assert (result['segments_added'], result['segments_replaced'], result['segments_kept']) == (2, 2, 0)
    else:
        assert (result['segments_added'], result['segments_replaced'], result['segments_kept'],
                result['segments_skipped']) == (0, 0, 2, 2)
        assert service.client.writes == []


@pytest.mark.parametrize('tokenize, layer', [(None, 'word-layer'), (False, None)])
def test_the_transcribed_text_gets_the_words_of_tokenize_new_text(monkeypatch, tokenize, layer):
    """The word layer, found by its role, is named on the text update, so the
    server makes the text's words, unless the project has the setting off.
    The service writes no word of its own."""
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module, documents=[_with_word_layer(_document(), tokenize)])
    helper = servicetest.run(service, REQUEST)
    assert helper.errors == []
    [update] = service.client.payloads('texts.update')
    assert update['kwargs'] == {'tokenize_layer': layer}
    made = [op for ops in service.client.payloads('tokens.bulk_create') for op in ops
            if op['token_layer_id'] == 'word-layer']
    assert made == []


# --- the lock ----------------------------------------------------------------

def test_the_lock_is_taken_before_the_writes_and_released_after_them(monkeypatch):
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module)
    servicetest.run(service, REQUEST)
    kinds = service.client.kinds
    assert kinds.count('lock') == 1 and kinds.count('unlock') == 1
    writes = [i for i, k in enumerate(kinds) if k.startswith(('texts.', 'tokens.'))]
    assert kinds.index('lock') < min(writes)
    assert kinds.index('unlock') > max(writes)


def test_the_lock_is_released_when_a_write_fails(monkeypatch):
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module, fails={'tokens.bulk_create': PlaidAPIError(
        'HTTP 500 Internal error at http://plaid.internal:8085/api/v1/tokens/bulk',
        status=500, url='http://plaid.internal:8085/api/v1/tokens/bulk', method='POST')})
    helper = servicetest.run(service, REQUEST)

    assert service.client.kinds[-1] == 'unlock'
    # The batch aborted, so not even the text edit that preceded the failure
    # reached the server.
    assert service.client.writes == []
    assert len(helper.errors) == 1


def test_a_run_stopped_before_the_writes_writes_nothing_and_hands_the_lock_back(monkeypatch):
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module)
    # Stop during the transcription: the checkpoint that follows it is the last
    # one before anything is written.
    helper = servicetest.Helper(stop_when=lambda pct, msg: msg.startswith('Transcribing'))
    servicetest.run(service, REQUEST, helper)

    assert service.client.kinds.count('lock') == 1
    assert service.client.kinds[-1] == 'unlock'
    assert [kind for kind, _ in service.client.writes] == []
    assert helper.reports == [('completed', {'stopped': True})]


# --- the plan is built from a read taken under the lock ----------------------

def test_the_whole_run_is_held_from_the_first_read(monkeypatch):
    """R15: the document is held from the read of its media through the last
    write, so no edit (a new recording, a typed segment) lands while the audio
    is transcribed. Every read the run makes, the media URL's and the one each
    write is planned from, is under the lock."""
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module)
    helper = servicetest.run(service, REQUEST)

    kinds = service.client.kinds
    reads = [i for i, k in enumerate(kinds) if k == 'read']
    assert kinds.count('lock') == 1
    assert kinds.index('lock') < reads[0]
    assert kinds.index('unlock') > reads[-1]
    assert helper.results[0]['segments_added'] >= 0


def test_a_document_that_moved_under_the_lock_is_what_the_run_writes_against(monkeypatch):
    """The same fact from the other side: the second read is the one the plan
    uses, so a segment that collides in time with a token added since the
    first read is dropped rather than written twice."""
    _media(monkeypatch)
    module, _ = load_whisper()
    before = _document()
    after = _document(body='evler geliyor', align=[(0, 13, 0.0, 1.5)])
    service = _service(module, documents=[before, after, after])
    helper = servicetest.run(service, REQUEST)

    [result] = helper.results
    assert result['tokens_created'] == 1          # the colliding segment was dropped
    [ops] = [ops for ops in service.client.payloads('tokens.bulk_create')
             if ops[0]['token_layer_id'] == ALIGN_LAYER]
    assert [op['metadata']['timeBegin'] for op in ops] == [1.5]


# --- refusals ----------------------------------------------------------------

def test_a_document_with_no_media_is_refused_once_in_its_own_words(monkeypatch):
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module, documents=[_document(media_url=None)])
    helper = servicetest.run(service, REQUEST)

    assert helper.reports == [('error', 'The document has no media file.')]
    assert service.client.writes == []


def test_a_missing_parameter_is_reported_once_and_nothing_is_read(monkeypatch):
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'alignment_token_layer_id': None})

    assert helper.reports == [('error', 'Missing required parameter: alignmentTokenLayerId')]
    assert service.client.calls == []


def test_a_persons_sentence_work_stays(monkeypatch):
    """REV-R4-TOK F1: the run used to delete every sentence and make a new
    partition (refused when a person's sentence annotation was on one, and
    taking every nested word with it when not). It now deletes nothing and
    splits the new segments' sentences out."""
    _media(monkeypatch)
    module, _ = load_whisper()
    human = {'id': 'sp1', 'tokens': ['s0'], 'value': 'a note', 'metadata': {}}
    doc = _document(body='already here', sentences=[(0, 12)],
                    align=[(0, 12, 9.0, 10.0)], sentence_spans=[human])
    service = _service(module, documents=[doc])
    helper = servicetest.run(service, REQUEST)

    assert helper.errors == []
    kinds = [kind for kind, _ in service.client.writes]
    assert 'tokens.bulk_delete' not in kinds
    assert 'tokens.split' in kinds


def test_a_failure_reaches_the_requester_once_without_an_internal_url(monkeypatch):
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module, fails={'texts.update': PlaidAPIError(
        'HTTP 400 Text edit out of range at http://plaid.internal:8085/api/v1/texts/text-1',
        status=400, url='http://plaid.internal:8085/api/v1/texts/text-1', method='PATCH')})
    helper = servicetest.run(service, REQUEST)

    assert helper.errors == ['Whisper ASR: HTTP 400 Text edit out of range']
    assert 'plaid.internal' not in helper.errors[0] and 'http' not in helper.errors[0]


def test_a_download_failure_names_what_failed_and_not_where(monkeypatch):
    module, _ = load_whisper()
    service = _service(module)

    def get_media(self, document_id, **kwargs):
        raise PlaidAPIError('HTTP 404 Media file not found at '
                            'http://plaid.internal:8085/api/v1/documents/d1/media',
                            status=404, method='GET',
                            url='http://plaid.internal:8085/api/v1/documents/d1/media')

    monkeypatch.setattr(servicetest.FakeClient._Documents, 'get_media', get_media,
                        raising=False)
    helper = servicetest.run(service, REQUEST)

    assert len(helper.errors) == 1
    assert helper.errors[0] == ("The document's media file could not be downloaded "
                                '(HTTP 404 Media file not found).')
    assert 'plaid.internal' not in helper.errors[0]


def test_a_recording_with_no_speech_in_it_is_an_empty_result(monkeypatch):
    # Luke's ruling R23: an empty run is an ordinary result with zero counts
    # and a reason code, and the app words it.
    _media(monkeypatch)
    module, _ = load_whisper(segments=[])
    service = _service(module)
    helper = servicetest.run(service, REQUEST)

    assert helper.errors == []
    [result] = helper.results
    assert result['reason'] == 'no-speech'
    assert (result['segments_transcribed'], result['segments_added'],
            result['segments_skipped'], result['tokens_created']) == (0, 0, 0, 0)
    assert service.client.writes == []


def test_a_stop_during_a_transcription_that_found_no_speech_ends_as_stopped(monkeypatch):
    # REV-W3F F5: Stop pressed while Whisper runs, and the recording has no
    # speech. The run is stopped, not a failure and not a result.
    _media(monkeypatch)
    helper = servicetest.Helper()
    module, _ = load_whisper(segments=[], before_return=helper.stop)
    service = _service(module)
    servicetest.run(service, REQUEST, helper)

    assert helper.errors == []
    assert helper.reports[-1] == ('completed', {'stopped': True})
    assert service.client.writes == []


def test_the_requested_model_loads_before_the_document_is_held(monkeypatch):
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module)
    calls = service.client.calls
    loaded_under = []
    load = service.asr_model.load_model

    def load_model(name=None):
        loaded_under.append(('lock', DOC) in calls and ('unlock', DOC) not in calls)
        return load(name)

    service.asr_model.load_model = load_model
    helper = servicetest.run(service, REQUEST)

    assert helper.errors == []
    assert loaded_under == [False]


# --- progress through the long stretches -------------------------------------

def test_the_bar_only_ever_goes_forward(monkeypatch):
    # The lock step inside the alignment processor reported 2, from when that
    # call was the first thing a run did. After a transcription the bar ran 70,
    # then 2, then 75.
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module)
    helper = servicetest.run(service, REQUEST)

    percents = [pct for pct, _ in helper.beats]
    assert percents == sorted(percents), helper.beats
    assert percents[-1] == 100
    assert (72, 'Writing the transcription…') in helper.beats


def test_the_download_says_how_far_in_it_is(monkeypatch):
    seen = _media(monkeypatch, size=30 << 20, chunks=3)
    module, _ = load_whisper()
    service = _service(module)
    helper = servicetest.run(service, REQUEST)

    downloads = [(pct, msg) for pct, msg in helper.beats if msg.startswith('Downloading')]
    assert downloads[0] == (10, 'Downloading media file…')
    assert [msg for _, msg in downloads[1:]] == [
        'Downloading media file (10 MB of 30 MB)…',
        'Downloading media file (20 MB of 30 MB)…',
        'Downloading media file (30 MB of 30 MB)…',
    ]
    assert [pct for pct, _ in downloads[1:]] == [16, 23, 30]
    # Read through the client, which asks a busy core again, with stall
    # budgets rather than a cap on the whole download.
    assert seen == {'document_id': DOC, 'timeout': (15, 60)}


def test_the_transcription_keeps_talking_while_it_runs(monkeypatch):
    """One blocking call, an hour of audio, nothing to poll inside it. The
    heartbeat is the only thing between a working run and a requester who
    gives up on the silence."""
    _media(monkeypatch)
    beaten = threading.Event()
    module, _ = load_whisper(before_return=lambda: beaten.wait(5))
    # The beat's interval is an argument, so a test can ask for it in
    # milliseconds rather than waiting out the real 20 seconds.
    real_heartbeat = module.progress_heartbeat
    module.progress_heartbeat = (
        lambda helper, percent, message, interval_s=0.01:
        real_heartbeat(helper, percent, message, interval_s=0.01))

    class _Counting(servicetest.Helper):
        def progress(self, percent, msg='', **extra):
            super().progress(percent, msg, **extra)
            if self.messages.count('Transcribing audio…') >= 3:
                beaten.set()

    service = _service(module)
    helper = servicetest.run(service, REQUEST, _Counting())

    assert beaten.is_set(), 'the blocking call went quiet'
    assert helper.messages.count('Transcribing audio…') >= 3
    assert helper.errors == [] and len(helper.results) == 1
    # …and the beat stops with the block rather than running on into the writes.
    after_writing = helper.messages[helper.messages.index('Done'):]
    assert 'Transcribing audio…' not in after_writing


# --- stopping ----------------------------------------------------------------

@pytest.mark.parametrize('stop_at', ['Fetching document…', 'Downloading media file…',
                                     'Transcribing audio…'])
def test_a_stop_before_the_writes_ends_the_run_with_one_report(monkeypatch, stop_at):
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module)
    helper = servicetest.run(
        service, REQUEST, servicetest.Helper(stop_when=lambda pct, msg: msg == stop_at))

    assert helper.reports == [('completed', {'stopped': True})]
    assert service.client.writes == []


def test_a_stop_that_lands_in_the_writes_is_ignored_and_the_run_finishes(monkeypatch):
    """Luke's ruling: a stop with nothing left to prevent is silently ignored.
    Everything from the lock to the final report sits in one critical block, so
    a stop pressed while the document is half-written finishes the job and
    reports what it did rather than calling a written document stopped."""
    _media(monkeypatch)
    module, _ = load_whisper()
    service = _service(module)
    helper = servicetest.run(
        service, REQUEST,
        servicetest.Helper(stop_when=lambda pct, msg: msg == 'Saving…'))

    assert helper.cancelled, 'the stop never landed, so this proves nothing'
    [result] = helper.results
    assert result['status'] == 'success' and 'stopped' not in result
    assert result['tokens_created'] == 2
    assert service.client.kinds[-1] == 'unlock'


def test_a_second_request_is_rejected_rather_than_queued(monkeypatch):
    """The model is one shared, single-flight resource. A concurrent request is
    told to try again, not made to wait past its requester's deadline."""
    _media(monkeypatch)
    release = threading.Event()
    module, _ = load_whisper(before_return=lambda: release.wait(5))
    service = _service(module)

    first = servicetest.Helper()
    thread = service.handle_service_request(dict(REQUEST), first)
    second = servicetest.Helper()
    for _ in range(500):                       # wait for the first to be in flight
        if first.beats:
            break
        release.wait(0.01)
    assert service.handle_service_request(dict(REQUEST), second) is None
    assert len(second.errors) == 1 and 'another request' in second.errors[0]
    release.set()
    thread.join(10)
    assert len(first.results) == 1


# --- one channel of a recording with a speaker on each -----------------------

def _wav(frames, rate=16000):
    """A 16-bit PCM WAV of ``frames`` (one value per channel each)."""
    import struct
    channels = len(frames[0])
    data = b''.join(struct.pack('<' + 'h' * channels, *f) for f in frames)
    fmt = struct.pack('<HHIIHH', 1, channels, rate, rate * channels * 2, channels * 2, 16)
    body = b'fmt ' + struct.pack('<I', 16) + fmt + b'data' + struct.pack('<I', len(data)) + data
    return b'RIFF' + struct.pack('<I', 4 + len(body)) + b'WAVE' + body


def _wav_media(monkeypatch, frames):
    """A recording that arrives as a real WAV through ``documents.get_media``."""
    def get_media(self, document_id, *, to_path=None, on_progress=None, timeout=None):
        self._root.record('read', document_id)
        with open(to_path, 'wb') as f:
            f.write(_wav(frames))
        return to_path

    monkeypatch.setattr(servicetest.FakeClient._Documents, 'get_media', get_media,
                        raising=False)


def test_a_request_for_one_channel_hears_that_channel_alone_and_writes_its_speaker(monkeypatch):
    pytest.importorskip('numpy')
    from plaid_client.workflows.asr import channels as ch
    _wav_media(monkeypatch, [(1, 10), (2, 20), (3, 30)])
    # The channel's file is read while the model has it: the service removes
    # its temp dir once the run ends.
    heard = {}

    def peek():
        path = heard['whisper'].calls[-1][1]
        with open(path, 'rb') as f:
            header = ch._read_wav_header(f)
            f.seek(header[4])
            heard['header'] = header[:4]
            heard['samples'] = list(f.read(header[5]))
    module, whisper = load_whisper(before_return=peek)
    heard['whisper'] = whisper
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'channel': 1, 'speaker': 'Ben'})

    assert helper.errors == []
    # The model was handed the channel's own file, not the recording: mono,
    # the same rate, the second channel's samples.
    [(_, audio_path, _)] = [c for c in whisper.calls if c[0] == 'transcribe']
    assert audio_path.endswith('channel-1.wav')
    assert heard['header'] == (1, 1, 16000, 16)
    assert heard['samples'] == [10, 0, 20, 0, 30, 0]
    # Every segment carries the channel's speaker, and the run names it.
    [ops] = [ops for ops in service.client.payloads('tokens.bulk_create')
             if ops[0]['token_layer_id'] == ALIGN_LAYER]
    assert [op['metadata']['speaker'] for op in ops] == ['Ben', 'Ben']
    assert service.client.operations == ['Whisper ASR transcription (tr), Ben']
    assert 'Taking out channel 2…' in helper.messages


def test_a_request_without_a_channel_runs_as_before(monkeypatch):
    _media(monkeypatch)
    module, whisper = load_whisper()
    service = _service(module)
    helper = servicetest.run(service, REQUEST)
    assert helper.errors == []
    [(_, audio_path, _)] = [c for c in whisper.calls if c[0] == 'transcribe']
    assert audio_path.endswith('media')
    [ops] = [ops for ops in service.client.payloads('tokens.bulk_create')
             if ops[0]['token_layer_id'] == ALIGN_LAYER]
    assert all('speaker' not in op['metadata'] for op in ops)


def test_a_channel_the_recording_does_not_have_is_refused_in_the_requesters_words(monkeypatch):
    pytest.importorskip('numpy')
    _wav_media(monkeypatch, [(1, 10)])
    module, _ = load_whisper()
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'channel': 3, 'speaker': ''})
    assert helper.reports == [('error', 'The recording has 2 channels, not a channel 4.')]
    assert service.client.writes == []


def test_the_other_speakers_segments_do_not_stand_in_a_channels_way(monkeypatch):
    """Ana's segment holds 0 to 1.5 s. Ben's channel hears something over
    the same stretch: written, with his speaker, where an unlabelled run was
    skipped (the cross-talk rule)."""
    pytest.importorskip('numpy')
    _wav_media(monkeypatch, [(1, 10), (2, 20)])
    module, _ = load_whisper()
    doc = _document(body='evler geliyor', sentences=[(0, 13)], align=[(0, 13, 0.0, 1.5)])
    doc['text_layers'][0]['token_layers'][0]['tokens'][0]['metadata']['speaker'] = 'Ana'
    service = _service(module, documents=[doc])
    helper = servicetest.run(service, {**REQUEST, 'channel': 1, 'speaker': 'Ben'})
    [result] = helper.results
    assert (result['segments_added'], result['segments_skipped']) == (2, 0)


# --- inside the proposed segments --------------------------------------------

def _clip_seconds(path):
    """How long the clip the model was handed is."""
    from plaid_client.workflows.asr import channels as ch
    with open(path, 'rb') as f:
        _, channels, rate, bits, _, size = ch._read_wav_header(f)
    return size / (channels * rate * bits // 8)


def _heard(texts, lengths=None):
    """A model that hears ``texts[n]`` in the n-th clip (None: nothing), and
    notes each clip's length in ``lengths``."""
    def segments(n, path):
        if lengths is not None:
            lengths.append(round(_clip_seconds(path), 3))
        text = texts[n]
        if isinstance(text, Exception):
            raise text
        return [] if text is None else [
            {'text': f' {text}', 'start': 0.0, 'end': 0.5, 'avg_logprob': -0.3,
             'no_speech_prob': 0.05}]
    return segments


def _regions(*spans):
    return [{'time_begin': b, 'time_end': e, **({'speaker': sp[0]} if sp else {})}
            for b, e, *sp in spans]


def _segments_written(service):
    return [op for ops in service.client.payloads('tokens.bulk_create') for op in ops
            if op['token_layer_id'] == ALIGN_LAYER]


def test_the_service_writes_the_transcript_and_accepts_segments():
    # It hears inside the regions a request names, and the whole recording
    # without them.
    pytest.importorskip('numpy')
    module, _ = load_whisper()
    extras = _service(module).extras
    assert extras['writes'] == ['transcript'] and extras['accepts'] == ['segments']
    assert 'needs' not in extras


def test_each_proposal_gets_its_text_at_its_own_times(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    lengths = []
    module, whisper = load_whisper(segments=_heard(['bir', 'iki', 'üç'], lengths))
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'regions': _regions(
        (0.5, 1.75), (2.0, 3.5, 'Ana'), (4.0, 5.25))})

    assert helper.errors == []
    [result] = helper.results
    assert result == {'document_id': DOC, 'status': 'success', 'tokens_created': 3,
                      'segments_transcribed': 3, 'segments_added': 3,
                      'segments_replaced': 0, 'segments_kept': 0, 'segments_tangled': 0,
                      'segments_unchanged': 0, 'segments_gaps': 0,
                      'segments_skipped': 0, 'segments_empty': 0,
                      'segments_short': 0, 'language': 'tr'}
    # Each clip is the proposal's own stretch, heard on its own.
    assert lengths == [1.25, 1.5, 1.25]
    # The recording was decoded once, by Whisper's own loader.
    assert [c[1][-5:] for c in whisper.calls if c[0] == 'load_audio'] == ['media']
    ops = _segments_written(service)
    assert [(op['metadata']['timeBegin'], op['metadata']['timeEnd']) for op in ops] == [
        (0.5, 1.75), (2.0, 3.5), (4.0, 5.25)]
    [update] = service.client.payloads('texts.update')
    assert [op['value'] for op in update['args'][1]] == ['bir', ' iki', ' üç']
    for op in ops:
        meta = op['metadata']
        assert meta['prov'] == 'inferred' and meta['provSource'] == SOURCE
        assert 'provConfirmed' not in meta and 'provProb' not in meta
        assert meta['provDetail'] == {'model': 'whisper-small',
                                      'version': service_version(module.__file__),
                                      'avgLogprob': -0.3, 'noSpeechProb': 0.05,
                                      'language': 'tr'}
    assert [op['metadata'].get('speaker') for op in ops] == [None, 'Ana', None]
    assert service.client.operations == ['Whisper ASR transcription (tr)']
    assert [c[2] for c in whisper.calls if c[0] == 'transcribe'] == [{'language': 'tr'}] * 3


def test_a_proposal_heard_as_nothing_stays_a_proposal(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, _ = load_whisper(segments=_heard([None, 'iki']))
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'regions': _regions((0, 1), (2, 3))})
    [result] = helper.results
    assert (result['segments_added'], result['segments_empty']) == (1, 1)
    assert [op['metadata']['timeBegin'] for op in _segments_written(service)] == [2]


def test_proposals_with_no_speech_in_any_are_an_empty_result(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, _ = load_whisper(segments=_heard([None, None]))
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'regions': _regions((0, 1), (2, 3))})
    [result] = helper.results
    assert result['reason'] == 'no-speech'
    assert (result['segments_added'], result['segments_empty']) == (0, 2)
    assert service.client.writes == []


def test_a_segment_with_text_is_never_written_over(monkeypatch):
    """A proposal over a segment already here (typed since the app read the
    document) is skipped under the lock, and the segment's text stays."""
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, _ = load_whisper(segments=_heard(['bir', 'iki']))
    doc = _document(body='evler', sentences=[(0, 5)], align=[(0, 5, 0.0, 1.0)])
    service = _service(module, documents=[doc])
    helper = servicetest.run(service, {**REQUEST, 'regions': _regions((0.5, 1.5), (2, 3))})
    [result] = helper.results
    assert (result['segments_transcribed'], result['segments_added'],
            result['segments_skipped']) == (2, 1, 1)
    [update] = service.client.payloads('texts.update')
    assert [(op['type'], op['value']) for op in update['args'][1]] == [('insert', ' iki')]
    assert [op['metadata']['timeBegin'] for op in _segments_written(service)] == [2]


def test_overlapping_proposals_keep_the_earlier_one_unless_the_speakers_differ(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, whisper = load_whisper(segments=_heard(['bir', 'iki', 'üç']))
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'regions': _regions(
        (0, 2), (1, 3), (4, 6, 'Ana'), (5, 7, 'Ben'))})
    [result] = helper.results
    assert (result['segments_added'], result['segments_skipped']) == (3, 1)
    # The skipped one was never handed to the model.
    assert len([c for c in whisper.calls if c[0] == 'transcribe']) == 3
    assert [op['metadata']['timeBegin'] for op in _segments_written(service)] == [0, 4, 5]


def test_a_proposal_past_the_end_is_heard_as_nothing_and_one_over_it_is_cut_short(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    lengths = []
    module, _ = load_whisper(segments=_heard(['bir'], lengths), audio_seconds=5.0)
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'regions': _regions((3.5, 6), (7, 8))})
    [result] = helper.results
    assert (result['segments_added'], result['segments_empty']) == (1, 1)
    assert lengths == [1.5]
    # The segment keeps the proposal's times, past the end or not.
    [op] = _segments_written(service)
    assert (op['metadata']['timeBegin'], op['metadata']['timeEnd']) == (3.5, 6)


def test_a_failure_partway_keeps_what_was_done_and_says_so(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, _ = load_whisper(segments=_heard(['bir', RuntimeError('CUDA out of memory'), 'üç']))
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'regions': _regions((0, 1), (2, 3), (4, 5))})
    assert helper.errors == [
        'Whisper ASR: 1 of 3 segments were transcribed and written. CUDA out of memory']
    assert [op['metadata']['timeBegin'] for op in _segments_written(service)] == [0]
    assert service.client.kinds[-1] == 'unlock'


def test_a_stop_partway_keeps_what_was_done_and_ends_as_stopped(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, _ = load_whisper(segments=_heard(['bir', 'iki', 'üç']))
    service = _service(module)
    helper = servicetest.run(
        service, {**REQUEST, 'regions': _regions((0, 1), (2, 3), (4, 5))},
        # Pressed while the second is heard, seen before the third.
        servicetest.Helper(stop_when=lambda pct, msg: msg == 'Transcribing segment 2 of 3…'))
    assert helper.reports == [('completed', {'stopped': True})]
    assert [op['metadata']['timeBegin'] for op in _segments_written(service)] == [0, 2]
    assert service.client.kinds[-1] == 'unlock'


def test_a_channels_proposals_are_cut_from_that_channel_and_take_its_speaker(monkeypatch):
    pytest.importorskip('numpy')
    _wav_media(monkeypatch, [(1, 10), (2, 20), (3, 30)])
    module, whisper = load_whisper(segments=_heard(['bir', 'iki']))
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'channel': 1, 'speaker': 'Ben',
                                       'regions': _regions((0, 1), (2, 3, 'Kim'))})
    assert helper.errors == []
    [path] = [c[1] for c in whisper.calls if c[0] == 'load_audio']
    assert path.endswith('channel-1.wav')
    assert [op['metadata']['speaker'] for op in _segments_written(service)] == ['Ben', 'Kim']


@pytest.mark.parametrize('regions', [None, []])
def test_no_proposals_transcribes_the_whole_recording_as_before(monkeypatch, regions):
    _media(monkeypatch)
    module, whisper = load_whisper()
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'regions': regions})
    [result] = helper.results
    assert 'segments_empty' not in result and result['segments_added'] == 2
    assert [c[1] for c in whisper.calls if c[0] == 'transcribe'][0].endswith('media')
    assert not [c for c in whisper.calls if c[0] == 'load_audio']


def test_a_region_starting_before_the_recording_is_heard_from_its_start(monkeypatch):
    """F1: a start of -0.02 s was dropped, and the request then fell back
    to the whole recording."""
    pytest.importorskip('numpy')
    _media(monkeypatch)
    lengths = []
    module, whisper = load_whisper(segments=_heard(['bir'], lengths))
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'regions': _regions((-0.02, 1.0))})
    [result] = helper.results
    assert (result['segments_added'], result['segments_empty']) == (1, 0)
    assert lengths == [1.0]
    [op] = _segments_written(service)
    assert (op['metadata']['timeBegin'], op['metadata']['timeEnd']) == (0.0, 1.0)
    assert [c[1] for c in whisper.calls if c[0] == 'transcribe'][0].endswith('region.wav')


def test_regions_with_none_usable_never_fall_back_to_the_whole_recording(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, whisper = load_whisper()
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'regions': _regions((2.0, 1.0))})
    [result] = helper.results
    assert result['reason'] == 'no-speech'
    assert (result['segments_added'], result['segments_empty']) == (0, 1)
    assert not [c for c in whisper.calls if c[0] in ('transcribe', 'load_audio')]
    assert service.client.writes == []


def test_an_unusable_region_of_two_is_counted(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, _ = load_whisper(segments=_heard(['bir']))
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'regions': [
        {'time_begin': 1.0, 'time_end': 2.0}, {'time_begin': 'x', 'time_end': 3.0}]})
    [result] = helper.results
    assert (result['segments_added'], result['segments_skipped'],
            result['segments_empty']) == (1, 0, 1)


def test_a_failure_after_a_clash_says_nothing_was_written(monkeypatch):
    """F2: the heard region clashed with a segment already here, so the
    writer skipped it, and then the next clip failed."""
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, _ = load_whisper(segments=_heard(['bir', RuntimeError('boom')]))
    doc = _document(body='evler', sentences=[(0, 5)], align=[(0, 5, 0.0, 1.0)])
    service = _service(module, documents=[doc])
    helper = servicetest.run(service, {**REQUEST, 'regions': _regions((0.5, 1.5), (2, 3))})
    assert helper.errors == ['Whisper ASR: 0 of 2 segments were transcribed and written. boom']
    assert service.client.payloads('texts.update') == []


def test_punctuation_alone_stays_a_proposal_on_regions_only(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, _ = load_whisper(segments=_heard(['...', '\u200b', 'iki']))
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'regions': _regions((0, 1), (2, 3), (4, 5))})
    [result] = helper.results
    assert (result['segments_added'], result['segments_empty']) == (1, 2)
    assert [op['metadata']['timeBegin'] for op in _segments_written(service)] == [4]


# --- the shortest region, and one language per run ---------------------------

def test_a_proposal_under_a_second_stays_and_one_of_a_second_is_heard(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    lengths = []
    module, _ = load_whisper(segments=_heard(['bir'], lengths))
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'regions': _regions((1.0, 1.99), (3.0, 4.0))})
    [result] = helper.results
    assert (result['segments_added'], result['segments_short'],
            result['segments_empty']) == (1, 1, 0)
    assert lengths == [1.0]
    assert [op['metadata']['timeBegin'] for op in _segments_written(service)] == [3.0]


def test_proposals_all_under_a_second_are_an_empty_result_that_says_so(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, whisper = load_whisper()
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'language': '',
                                       'regions': _regions((1.0, 1.4), (2.0, 2.4))})
    [result] = helper.results
    assert (result['reason'], result['segments_short'], result['segments_empty']) == (
        'no-speech', 2, 0)
    # Nothing is heard, so nothing is detected either.
    assert not [c for c in whisper.calls if c[0] in ('transcribe', 'detect_language')]


def test_with_no_language_whisper_detects_once_and_hears_every_proposal_in_it(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, whisper = load_whisper(segments=_heard(['bir', 'iki', 'üç']))
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'language': '',
                                       'regions': _regions((0, 1), (2, 3), (4, 5))})
    [result] = helper.results
    assert result['language'] == 'az'
    # Whisper's own way: the log-mel of the recording, its first 30 s, once.
    assert [c for c in whisper.calls if c[0] in ('log_mel_spectrogram', 'pad_or_trim')] == [
        ('log_mel_spectrogram', 160000, 128, 480000), ('pad_or_trim', 3000)]
    assert len([c for c in whisper.calls if c[0] == 'detect_language']) == 1
    assert [c[2] for c in whisper.calls if c[0] == 'transcribe'] == [{'language': 'az'}] * 3
    assert {op['metadata']['provDetail']['language'] for op in _segments_written(service)} == {'az'}


def test_a_named_language_is_passed_through_and_nothing_is_detected(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, whisper = load_whisper(segments=_heard(['bir']))
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'regions': _regions((0, 1))})
    assert helper.results[0]['language'] == 'tr'
    assert not [c for c in whisper.calls if c[0] == 'detect_language']
    assert [c[2] for c in whisper.calls if c[0] == 'transcribe'] == [{'language': 'tr'}]


def test_an_english_only_model_is_heard_as_english_without_detection(monkeypatch):
    pytest.importorskip('numpy')
    _media(monkeypatch)
    module, whisper = load_whisper(segments=_heard(['one']))
    service = _service(module)
    monkeypatch.setattr(service.asr_model.load_model('small'), 'is_multilingual', False,
                        raising=False)
    helper = servicetest.run(service, {**REQUEST, 'language': '', 'regions': _regions((0, 1))})
    assert helper.results[0]['language'] == 'en'
    assert not [c for c in whisper.calls if c[0] == 'detect_language']


def test_a_channel_run_detects_on_the_channel_it_hears(monkeypatch):
    pytest.importorskip('numpy')
    _wav_media(monkeypatch, [(1, 10), (2, 20), (3, 30)])
    module, whisper = load_whisper(segments=_heard(['bir']))
    service = _service(module)
    servicetest.run(service, {**REQUEST, 'language': '', 'channel': 1, 'speaker': 'Ben',
                              'regions': _regions((0, 1))})
    # The one decode is the channel's file, and detection reads that decode.
    [path] = [c[1] for c in whisper.calls if c[0] == 'load_audio']
    assert path.endswith('channel-1.wav')
    assert len([c for c in whisper.calls if c[0] == 'detect_language']) == 1


def test_no_proposals_with_no_language_runs_as_before(monkeypatch):
    _media(monkeypatch)
    module, whisper = load_whisper()
    service = _service(module)
    helper = servicetest.run(service, {**REQUEST, 'language': ''})
    assert 'language' not in helper.results[0]
    assert not [c for c in whisper.calls if c[0] == 'detect_language']
    assert [c[2] for c in whisper.calls if c[0] == 'transcribe'] == [{}]


def test_the_script_without_whisper_says_what_to_install(monkeypatch):
    import runpy
    import sys
    monkeypatch.setitem(sys.modules, 'whisper', None)  # as if it were not installed
    with pytest.raises(SystemExit, match='pip install openai-whisper'):
        runpy.run_path(str(pathlib.Path(__file__).resolve().parents[1] / 'igt_transcribe_whisper.py'))
