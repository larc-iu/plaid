"""
NLTK Punkt tokenizer service

Simplified tokenization service using the tokenization framework.
This demonstrates how easy it is to create new tokenization services.
"""

from typing import List, Dict, Any, Tuple
from plaid_client import BaseService, PRODUCTS, TASKS, Param, service_source
from plaid_client.service import held_run
from plaid_client.workflows.messages import setup_incomplete
from plaid_client.workflows.requester import requester_of
from plaid_client.workflows.tokenization import TokenizerModel, TokenSpan, TokenProcessor, helpers

try:
    import nltk
except ModuleNotFoundError as e:
    if e.name != 'nltk':
        raise
    raise SystemExit('This service needs the nltk package: pip install nltk') from None


# Punkt ships pretrained sentence models for these languages. (value, label)
PUNKT_LANGUAGES = [
    ('english', 'English'), ('german', 'German'), ('french', 'French'),
    ('spanish', 'Spanish'), ('italian', 'Italian'), ('portuguese', 'Portuguese'),
    ('dutch', 'Dutch'), ('czech', 'Czech'), ('polish', 'Polish'),
    ('russian', 'Russian'), ('turkish', 'Turkish'),
]

SUMMARY = """\
Segments text into **sentences** with NLTK's pretrained *Punkt* model, then
splits each sentence into **words** with the Treebank word tokenizer.

- Sentence segmentation is language-specific. Pick the closest **Language**.
- Word tokenization uses the same Treebank rules across languages; best for
  whitespace-delimited, Latin-script text.
- **It does not read this project's settings.** Treebank splits by its own
  rules, so the characters the project calls letter-like are not honoured
  here, and English contractions are split (`don't` becomes `do` + `n't`).
  The built-in tokenizer on the Tokenize tab is the one that follows the
  project.
- **Overwrite human-edited annotations**: splitting a document that is one
  sentence makes its words again, deleting what is on the sentence, its words
  and their morphemes. A sentence found unchanged is left as it is.
  Machine-made, unverified annotations are always fair game; if any are
  human-made or human-verified, the run refuses unless this is enabled.
"""


def _punkt_tokenizer_class():
    """NLTK's PunktTokenizer, which reads the punkt_tab data, or None on an
    NLTK older than 3.8.2, which has only the punkt pickles. From 3.9 the
    pickles no longer load."""
    return getattr(getattr(getattr(nltk, 'tokenize', None), 'punkt', None), 'PunktTokenizer', None)


class NLTKPunktTokenizer(TokenizerModel):
    def __init__(self):
        self._cache: Dict[str, Any] = {}
        self._punkt = _punkt_tokenizer_class()
        self._ensure_punkt_downloaded()

    def _load(self, language: str):
        if self._punkt is not None:
            return self._punkt(language)
        return nltk.data.load(f'tokenizers/punkt/{language}.pickle')

    def _ensure_punkt_downloaded(self):
        try:
            self._cache['english'] = self._load('english')
        except LookupError:
            package = 'punkt_tab' if self._punkt is not None else 'punkt'
            print(f"Downloading NLTK {package} tokenizer...")
            nltk.download(package)
            self._cache['english'] = self._load('english')

    def _get_tokenizer(self, language: str = 'english'):
        """Load (and cache) the Punkt model for a language, falling back to
        English if that language's model isn't available."""
        if language not in self._cache:
            try:
                self._cache[language] = self._load(language)
            except LookupError:
                print(f"Punkt model for '{language}' unavailable; falling back to English.")
                self._cache[language] = self._cache['english']
        return self._cache[language]

    def tokenize_text(self, text: str, language: str = 'english') -> Tuple[List[TokenSpan], List[TokenSpan]]:
        # Treebank's rules only. The project's ignored-tokens config — which
        # characters behave as letters, which punctuation is skipped — is NOT
        # consulted, so this and the built-in tokenizer can disagree on the
        # same text. SUMMARY says so where the method is chosen; anything that
        # changes that here should change it there too.
        return helpers.spans_from_nltk_punkt(text, self._get_tokenizer(language))

    def get_model_info(self) -> Dict[str, Any]:
        """Return information about the NLTK Punkt tokenizer."""
        return {
            "name": "NLTK Punkt",
            "type": "sentence_tokenizer",
            "language": "multi",
            "description": "Pre-trained Punkt tokenizer for sentence segmentation with TreebankWordTokenizer for words"
        }


class NLTKTokenizerService(BaseService):
    """
    NLTK tokenization service implementation using the framework.
    """
    
    def __init__(self):
        super().__init__(
            service_id='tok:nltk-punkt-tokenizer',
            service_name='NLTK Punkt tokenizer',
            description='Tokenizes documents into sentences and words using NLTK\'s pre-trained Punkt tokenizer',
            tasks=[TASKS.TOKENIZE],
            writes=[PRODUCTS.TOKENS],
            summary=SUMMARY,
            parameters=[
                Param.enum('language', 'Language', PUNKT_LANGUAGES, default='english',
                           description='Pretrained Punkt model used for sentence segmentation.'),
                Param.boolean('overwrite', 'Overwrite human-edited annotations', default=False,
                              description='Allow re-segmentation to delete annotations on sentences, words '
                                          'and morphemes that a person made or verified.'),
            ],
        )
        self.tokenizer_model = NLTKPunktTokenizer()
        self.token_processor = TokenProcessor()
    
    def setup(self, args) -> None:
        """Setup tokenization-specific configuration"""
        # Update service description with model info
        model_info = self.tokenizer_model.get_model_info()
        self.description = f"Tokenizes documents using {model_info['name']} tokenizer"
    
    def process_request(self, request_data: dict, response_helper) -> None:
        """Process tokenization request"""
        # Extract required parameters
        # Request data reaches a Python service in snake_case (the client recases
        # the JS UI's camelCase keys symmetrically on the wire).
        document_id = request_data.get('document_id')
        text_layer_id = request_data.get('text_layer_id')
        primary_token_layer_id = request_data.get('primary_token_layer_id')
        sentence_layer_id = request_data.get('sentence_layer_id')
        # User-controlled arguments (declared in the service's parameter schema).
        language = request_data['language']
        overwrite = request_data['overwrite']
        requester = requester_of(self.client, request_data)
        
        # Validate required parameters
        if not document_id:
            response_helper.error("Missing required parameter: documentId")
            return
        
        if not text_layer_id:
            response_helper.error("Missing required parameter: textLayerId")
            return
        
        if not primary_token_layer_id:
            response_helper.error("Missing required parameter: primaryTokenLayerId")
            return
        
        # The document is held from the read the tokens are found in through
        # the last write, so no edit can land between them (one rule for every
        # service, Luke's ruling R15). The version the app counted its
        # overwrite question at, when it asked one, is checked as the lock is
        # taken: the leave is for that document.
        with held_run(self.client, response_helper, document_id,
                      request_data.get('expect_version')) as run:
            run.result = self._tokenize(document_id, text_layer_id, primary_token_layer_id,
                                        sentence_layer_id, language, overwrite, requester,
                                        response_helper)

    def _tokenize(self, document_id, text_layer_id, primary_token_layer_id, sentence_layer_id,
                  language, overwrite, requester, response_helper):
        """Read, tokenize and write, under the caller's lock. The result."""
        response_helper.progress(5, "Fetching document…")
        full_document = self.client.documents.get(document_id, include_body=True)

        # Find the specified text layer
        text_layer = None
        for layer in full_document.get("text_layers", []):
            if layer.get("id") == text_layer_id:
                text_layer = layer
                break

        if not text_layer:
            raise setup_incomplete(f"text layer {text_layer_id} not found in document {document_id}")

        text_content = (text_layer.get("text") or {}).get("body") or ""
        # An empty run is an ordinary result, worded by the app (Luke's
        # ruling R23).
        nothing = {"document_id": document_id, "status": "success",
                   "tokens_created": 0, "tokens_deleted": 0, "sentences_created": 0}
        if not text_content.strip():
            return {**nothing, "reason": "no-text"}

        # Tokenize with our model
        response_helper.progress(25, f"Tokenizing text ({language})…")
        sentences, words = self.tokenizer_model.tokenize_text(text_content, language)

        if not words:
            return {**nothing, "reason": "no-words"}

        response_helper.progress(30, f"Found {len(sentences)} sentences and {len(words)} words…")

        # Process tokens using the token processor. Word and sentence tokens
        # are substrate and carry no provenance stamp (provenance convention,
        # as the built-in tokenizer): the operation below names this service
        # in the audit log. The processor refuses to destroy protected
        # annotations unless `overwrite`.
        # Group every write into ONE labeled audit-log entry. `critical`
        # because a stop halfway through the rewrite would leave the
        # partition worse than either outcome.
        with response_helper.critical():
            with self.client.operation(requester.label(f"NLTK Punkt tokenization ({language})"),
                                       kind='service-run', ref=service_source(self.service_id)):
                counts = self.token_processor.process_tokens(
                    self.client, document_id, sentences, words,
                    primary_token_layer_id, sentence_layer_id, response_helper,
                    text_layer_id=text_layer_id,
                    overwrite=overwrite,
                )
        # tokens_created, tokens_deleted, sentences_created
        return {"document_id": document_id, "status": "success", **counts}


def main():
    """Main entry point"""
    service = NLTKTokenizerService()
    service.run()


if __name__ == '__main__':
    main()