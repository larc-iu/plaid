"""
Whisper ASR Service

Complete Whisper ASR implementation with both model and service in one file.
"""

import argparse
import tempfile
import shutil
from typing import List, Dict, Any
from plaid_client.workflows.asr import (ASRModel, Alignment, AlignmentProcessor, SamplesRecording,
                                        Written, apart, extract_channel, read_regions,
                                        transcribe_regions, written_counts)
from plaid_client import BaseService, TASKS, PRODUCTS, Param, service_source, PROV_DETAIL_KEY, ROLES, find_by_role
from plaid_client.service import Refusal, held_run, progress_heartbeat
from plaid_client.workflows.requester import requester_of

try:
    import whisper
except ModuleNotFoundError as e:
    if e.name != 'whisper':
        raise
    raise SystemExit('This service needs the openai-whisper package and the ffmpeg program: pip install openai-whisper') from None


WHISPER_MODEL_SIZES = [
    ('tiny', 'Tiny: fastest, least accurate'),
    ('base', 'Base'),
    ('small', 'Small'),
    ('medium', 'Medium'),
    ('large', 'Large: slowest, most accurate'),
]

SUMMARY = """\
OpenAI **Whisper** speech-to-text. Downloads the document's attached media,
transcribes it, and writes time-aligned segments.

- **Model size**: larger models are more accurate but slower and need more
  memory. The operator's launch `--model` sets the default and the first model
  loaded; choosing a different size per request loads/caches it on demand.
- **Language**: leave blank to auto-detect, or force an ISO code (e.g. `en`).

Each new segment's text gets a sentence of its own. A new segment over a
machine segment nobody has checked, whose text is a sentence of its own,
replaces it where it stood, with that sentence and what lies on it. A segment
a person made, edited or confirmed, one with a person's work on it or its
sentence, and one that shares its sentence are left as they are, and the new
segment over them is left out, unless **Overwrite human-edited annotations**
is on. Every other new segment is written, so beside a kept segment a stretch
whose machine text went for a neighbour may be left with no text, and the run
counts those. Every other word, sentence and annotation stays as it is.

A recording with a speaker on each channel is transcribed one channel at a
time: the app sends one request per channel, this service hears that channel
alone, and each segment it writes carries the channel's speaker.

When the document has proposed segments (from speech detection), the app sends
them, and this service hears each one on its own and writes its text there, at
the proposal's own times. The app's "Detect speech" step starts ticked on a
document with no segments and no proposals: given a whole recording, Whisper can
invent text in its silences and noise. A proposal it hears nothing in stays a proposal, and
so does one shorter than a second. With no language given, the language is
detected once, from the first 30 seconds of the recording (or the channel),
and every proposal is heard in it. Without proposals the whole recording is
transcribed.

Tokens this service creates carry provenance metadata (`prov`/`provSource`).
"""


class WhisperASRModel(ASRModel):
    """
    Simplified Whisper ASR model implementation.
    """
    
    def __init__(self, model_name: str = "base", keep_loaded: bool = True):
        """Initialize the Whisper ASR model."""
        self.model_name = model_name  # default/preferred size
        self.keep_loaded = keep_loaded
        self._models: Dict[str, Any] = {}  # size -> loaded model (cached iff keep_loaded)

        print(f"Whisper default model: {model_name} (keep_loaded={keep_loaded})")

        if self.keep_loaded:
            self.load_model(self.model_name)

    def load_model(self, model_name: str = None):
        """Load (and cache, when keep_loaded) the Whisper model of a given size."""
        name = model_name or self.model_name
        model = self._models.get(name)
        if model is None:
            print(f"Loading Whisper model '{name}'...")
            model = whisper.load_model(name)
            print(f"Whisper model '{name}' loaded on {model.device}")
            if self.keep_loaded:
                self._models[name] = model
        return model

    def transcribe_with_alignments(self, audio_path: str, model_size: str = None,
                                   language: str = None, model=None) -> List[Alignment]:
        """
        Transcribe audio and return segment-level alignments.

        Args:
            audio_path: Local path to the audio file.
            model_size: Optional per-request model size (defaults to the
                operator-configured size).
            language: Optional ISO language code to force (None = auto-detect).
            model: The model ``load_model(model_size)`` gave, when the caller
                loaded it already.
        """
        name = model_size or self.model_name
        if model is None:
            model = self.load_model(name)

        print(f"Transcribing audio file: {audio_path} (model={name}, language={language or 'auto'})")

        try:
            options = {}
            if language:
                options['language'] = language
            result = model.transcribe(audio_path, **options)

            alignments = []
            for segment in result["segments"]:
                segment_text = segment["text"].strip()
                if segment_text:
                    # Model scores ride in the provenance convention's
                    # provDetail slot (see the manual, "Provenance"): they're
                    # producer-specific extras, and avg_logprob is a raw
                    # score, NOT a calibrated probability — so no provProb.
                    detail = {
                        "model": f"whisper-{name}",
                        "avgLogprob": segment.get("avg_logprob", None),
                        "noSpeechProb": segment.get("no_speech_prob", None),
                    }
                    detail = {k: v for k, v in detail.items() if v is not None}

                    alignment = Alignment(
                        text=segment_text,
                        start=segment['start'],
                        end=segment['end'],
                        metadata={PROV_DETAIL_KEY: detail}
                    )
                    alignments.append(alignment)
            
            return alignments
            
        finally:
            if not self.keep_loaded:
                # Not cached; drop the reference so it can be reclaimed.
                del model

    def open_recording(self, audio_path: str):
        """The recording as Whisper hears it (mono, 16 kHz, through Whisper's
        own loader, the one its transcription of a file uses), so a segment
        can be cut from any file Whisper reads."""
        return SamplesRecording(whisper.load_audio(audio_path), 16000)

    def detect_language(self, recording, model_size: str = None, model=None):
        """The language of ``recording`` (an ``open_recording``), decided as
        Whisper's own transcription of a whole file decides it: English for
        an English-only model, else the most probable language of the first
        30 seconds (``whisper.transcribe``, through the same functions)."""
        if model is None:
            model = self.load_model(model_size)
        if not model.is_multilingual:
            return "en"
        mel = whisper.log_mel_spectrogram(recording.samples, model.dims.n_mels,
                                          padding=whisper.audio.N_SAMPLES)
        segment = whisper.pad_or_trim(mel, whisper.audio.N_FRAMES).to(model.device)
        # Half precision on a GPU, as transcribe's default fp16 has it.
        if getattr(model.device, "type", "cpu") != "cpu":
            segment = segment.half()
        _, probs = model.detect_language(segment)
        return max(probs, key=probs.get)

    def get_model_info(self) -> Dict[str, Any]:
        """Return information about the Whisper model."""
        return {
            "name": "Whisper",
            "model_size": self.model_name,
            "keep_loaded": self.keep_loaded,
        }
    

class WhisperASRService(BaseService):
    """
    Whisper ASR service implementation using the framework.
    """
    
    def __init__(self):
        super().__init__(
            service_id='asr:whisper-asr',
            service_name='Whisper ASR',
            description='Automatic speech recognition using OpenAI\'s Whisper',
            tasks=[TASKS.TRANSCRIBE],
            summary=SUMMARY,
            # Hears inside the proposed segments a request hands it (see
            # regions.py), and finds its own when it is handed none. The app
            # starts its detection step ticked on a fresh document: heard
            # whole, a recording's silences and noise come back as invented
            # text.
            writes=[PRODUCTS.TRANSCRIPT],
            accepts=[PRODUCTS.SEGMENTS],
            parameters=[
                Param.enum('model_size', 'Model size', WHISPER_MODEL_SIZES, default='base',
                           description='Larger models are more accurate but slower and use more memory.'),
                Param.string('language', 'Language (optional)', default='',
                             placeholder='auto-detect (e.g. en, es, de)',
                             description='ISO code to force a language; blank = auto-detect.'),
                Param.boolean('overwrite', 'Overwrite human-edited annotations', default=False,
                              description='Also replace segments a person made or verified, '
                                          'and ones with a person\'s annotations on their text.'),
            ],
        )
        self.asr_model = None
        self.alignment_processor = None

    def add_arguments(self, parser: argparse.ArgumentParser) -> None:
        """Operator arguments, on top of the ones every service takes."""
        # The default matches the `model_size` parameter's default so the
        # preloaded model is the one UI requests use.
        parser.add_argument('--model', default='base',
                            choices=['tiny', 'base', 'small', 'medium', 'large'],
                            help='Whisper model size to preload as the default (default: base)')
        parser.add_argument('--no-keep-loaded', action='store_true',
                            help='Unload model from memory after each transcription')

    def setup(self, args) -> None:
        """Setup ASR-specific configuration"""

        # Create ASR model
        keep_loaded = not args.no_keep_loaded
        self.asr_model = WhisperASRModel(model_name=args.model, keep_loaded=keep_loaded)
        self.alignment_processor = AlignmentProcessor()
        
        # Update service description with model info
        model_info = self.asr_model.get_model_info()
        self.description = f"Automatic speech recognition using {model_info['name']} {model_info['model_size']} model"
    
    def process_request(self, request_data: dict, response_helper) -> None:
        """Process ASR request"""
        # Request data reaches a Python service in snake_case (the client recases
        # the JS UI's camelCase keys symmetrically on the wire).
        document_id = request_data.get('document_id')
        text_layer_id = request_data.get('text_layer_id')
        alignment_token_layer_id = request_data.get('alignment_token_layer_id')
        sentence_token_layer_id = request_data.get('sentence_token_layer_id')
        # User-controlled arguments (declared in the service's parameter schema).
        model_size = request_data['model_size'] or None
        language = request_data['language'] or None
        overwrite = request_data['overwrite']
        # One channel of a multichannel recording, and its speaker, when the
        # app asks for a channel (0-based). Without one the whole recording
        # is transcribed as it always was.
        channel = request_data.get('channel')
        channel = int(channel) if channel is not None and channel != '' else None
        speaker = (request_data.get('speaker') or '').strip() or None
        # The proposed segments to transcribe inside, or None for the whole
        # recording (or channel).
        # A request that names regions never falls back to the whole
        # recording, even when none of them is usable.
        regions, unusable = read_regions(request_data.get('regions'))
        requester = requester_of(self.client, request_data)
        
        # Validate required parameters
        if not document_id:
            response_helper.error("Missing required parameter: documentId")
            return
        
        if not text_layer_id:
            response_helper.error("Missing required parameter: textLayerId")
            return
        
        if not alignment_token_layer_id:
            response_helper.error("Missing required parameter: alignmentTokenLayerId")
            return
        
        # Loaded (on first use downloaded) before the document is held, so
        # nobody waits on the document while it loads.
        response_helper.progress(2, f"Loading the Whisper model ({model_size or self.asr_model.model_name})…")
        with progress_heartbeat(response_helper, 2, "Loading the Whisper model…"):
            model = self.asr_model.load_model(model_size)

        temp_dir = tempfile.mkdtemp()

        try:
            # The document is held from the read of its media through the last
            # write, so no edit (a new recording, a typed segment) can land
            # while the audio is transcribed (one rule for every service,
            # Luke's ruling R15). The lock is renewed for as long as the
            # transcription takes.
            with held_run(self.client, response_helper, document_id) as run:
                run.result = self._transcribe(document_id, text_layer_id, alignment_token_layer_id,
                                              sentence_token_layer_id, model_size, language,
                                              requester, temp_dir, response_helper, model,
                                              channel=channel, speaker=speaker, regions=regions,
                                              unusable=unusable, overwrite=overwrite)

        finally:
            # Clean up temporary files. Reporting a failure is BaseService's
            # job, on the one path every service's failures take.
            try:
                shutil.rmtree(temp_dir)
            except Exception as cleanup_error:
                print(f"Failed to clean up temporary files: {cleanup_error}")

    def _transcribe(self, document_id, text_layer_id, alignment_token_layer_id,
                    sentence_token_layer_id, model_size, language, requester, temp_dir,
                    response_helper, model=None, channel=None, speaker=None, regions=None,
                    unusable=0, overwrite=False):
        """Read, transcribe and write, under the caller's lock. The result."""
        # Get the document, to learn whether it has a recording
        response_helper.progress(5, "Fetching document…")
        full_document = self.client.documents.get(document_id, include_body=True)
        
        if not full_document.get("media_url"):
            raise Refusal("The document has no media file.")

        # Download media file. A recording is often hundreds of megabytes,
        # so say how far in it is rather than going quiet until it lands.
        response_helper.progress(10, "Downloading media file…")

        def downloaded(read, total):
            share = (read / total) if total else 0
            response_helper.progress(10 + int(20 * share),
                                     f"Downloading media file ({read >> 20} MB"
                                     + (f" of {total >> 20} MB)…" if total else ")…"))

        audio_file = self.alignment_processor.download_media_file(
            self.client, document_id, temp_dir, on_progress=downloaded)

        # One channel of the recording, when asked for one: pulled out before
        # the model hears it, so the other speakers are not in its ears.
        if channel is not None:
            response_helper.progress(32, f"Taking out channel {channel + 1}…")
            audio_file = extract_channel(audio_file, channel, temp_dir)

        def write(alignments):
            return self._write(document_id, full_document, alignments, text_layer_id,
                               alignment_token_layer_id, sentence_token_layer_id, language,
                               speaker, requester, response_helper, overwrite)

        if regions is not None:
            return self._transcribe_within(regions, audio_file, write, document_id, model_size,
                                           language, model, speaker, temp_dir, response_helper,
                                           unusable)

        # Transcribe audio with ASR model. One blocking call with nothing to
        # poll inside it, and the longest stretch of this service by far: an
        # hour of audio is an hour of silence on the wire, which the
        # requester cannot tell from a wedged service, and which outlasts
        # any deadline it is willing to wait through. The heartbeat keeps
        # the request alive by saying the same thing at intervals.
        response_helper.progress(40, "Transcribing audio…")
        with progress_heartbeat(response_helper, 40, "Transcribing audio…"):
            alignments = self.asr_model.transcribe_with_alignments(
                audio_file, model_size=model_size, language=language, model=model)

        if not alignments:
            # An ordinary result (Luke's ruling R23): the app words it. A stop
            # pressed during the transcription still ends the run as stopped.
            response_helper.raise_if_cancelled()
            return {"document_id": document_id, "status": "success", "reason": "no-speech",
                    "tokens_created": 0, "segments_transcribed": 0, **written_counts(Written())}
        
        # The last point a stop costs nothing: the transcription itself is
        # one blocking call with nothing to poll inside it, so a request
        # stopped mid-transcription lands here, and stops before writing.
        response_helper.progress(70, f"Found {len(alignments)} segments…")

        # The channel's speaker, on every segment heard on it.
        if speaker:
            for alignment in alignments:
                alignment.metadata = {**(alignment.metadata or {}), 'speaker': speaker}
        written = write(alignments)
        return {
            "document_id": document_id,
            "status": "success",
            "tokens_created": written.added,
            "segments_transcribed": len(alignments),
            # What the app counts for the person: the segments put into the
            # transcript, those they replaced, and those left alone.
            **written_counts(written),
        }

    def _transcribe_within(self, regions, audio_file, write, document_id, model_size, language,
                           model, speaker, temp_dir, response_helper, unusable=0):
        """Transcribe each region on its own and write its text at its own
        times (``transcribe_regions``). Overlapping regions that could not
        stand together are skipped, the later one. Regions with no usable
        times (``unusable``) count as empty, as nothing was heard in them."""
        kept, overlapping = apart(regions, speaker)
        recording = None
        if kept:
            response_helper.progress(36, "Reading the recording…")
            with progress_heartbeat(response_helper, 36, "Reading the recording…"):
                recording = self.asr_model.open_recording(audio_file)

        def hear(clip_path, heard_in):
            return self.asr_model.transcribe_with_alignments(
                clip_path, model_size=model_size, language=heard_in, model=model)

        # One language for the run: the one asked for, else the model's one
        # detection on what is heard (the channel's own file on a channel run).
        done = transcribe_regions(
            recording, kept, hear, write, temp_dir, response_helper,
            speaker=speaker, detail_key=PROV_DETAIL_KEY, language=language,
            detect=lambda rec: self.asr_model.detect_language(
                rec, model_size=model_size, model=model))
        written, heard = done.written, done.heard
        empty = done.empty + unusable
        if not heard:
            # A stop pressed during the last region ends the run as stopped.
            response_helper.raise_if_cancelled()
            return {"document_id": document_id, "status": "success", "reason": "no-speech",
                    "tokens_created": 0, "segments_transcribed": 0,
                    **written_counts(written, overlapping), "segments_empty": empty,
                    "segments_short": done.short, "language": done.language}
        return {
            "document_id": document_id,
            "status": "success",
            "tokens_created": written.added,
            "segments_transcribed": heard,
            # Proposals that overlap one another count as skipped, beside
            # those a kept segment holds the time of.
            **written_counts(written, overlapping),
            # Proposals the model heard nothing in: they stay proposals.
            "segments_empty": empty,
            # Proposals shorter than a second, never heard: they stay too.
            "segments_short": done.short,
            # The language every proposal was heard in, or None.
            "language": done.language,
        }

    def _write(self, document_id, full_document, alignments, text_layer_id,
               alignment_token_layer_id, sentence_token_layer_id, language, speaker,
               requester, response_helper, overwrite=False):
        """Write ``alignments`` as new segments, stamped machine-made, in one
        batch, replacing what the write contract lets them replace. A
        :class:`Written`."""
        # Process alignments using the alignment processor. Created tokens
        # are stamped machine-made (provenance convention). A segment already
        # there is deleted only when a new one replaces it: each new
        # segment's sentence is split out.
        # Group every write into ONE labeled audit-log entry. `critical`
        # because the writes are one batch that a stop part-way would only
        # throw away after the transcription was paid for.
        audit_msg = requester.label(
            "Whisper ASR transcription"
            + (f" ({language})" if language else "")
            + (f", {speaker}" if speaker else ""))
        for alignment in alignments:
            scores = (alignment.metadata or {}).get(PROV_DETAIL_KEY) or {}
            alignment.metadata = {**(alignment.metadata or {}), PROV_DETAIL_KEY:
                                  self.stamp_detail(requester, **{'model': None, **scores})}
        # The word layer, whose "Tokenize new text" gives the transcribed
        # text its words, as typed text gets them.
        text_layer = next((tl for tl in full_document.get("text_layers") or []
                           if tl.get("id") == text_layer_id), None)
        word_layer = find_by_role((text_layer or {}).get("token_layers"), ROLES.WORD)
        with response_helper.critical():
            with self.client.operation(audit_msg,
                                       kind='service-run', ref=service_source(self.service_id)):
                return self.alignment_processor.process_alignments(
                    self.client, document_id, alignments, text_layer_id,
                    alignment_token_layer_id, sentence_token_layer_id, response_helper,
                    prov_source=service_source(self.service_id),
                    lock_percent=72,
                    word_token_layer_id=(word_layer or {}).get("id"),
                    overwrite=overwrite,
                )


def main():
    """Main entry point"""
    service = WhisperASRService()
    service.run()


if __name__ == '__main__':
    main()