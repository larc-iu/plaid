"""Each igt service declares the products it writes, which place it at a step
of Auto-analyze (or at the Tokenize button), and is handed nothing."""
import pathlib
import types

import pytest
from plaid_client import testing as servicetest

SERVICES = pathlib.Path(__file__).resolve().parent.parent


@pytest.mark.parametrize('file, cls, writes', [
    ('igt_tokenize_punkt.py', 'NLTKTokenizerService', ['tokens']),
    ('igt_analyze_llm.py', 'LLMAnalyzeService', ['morphemes', 'glosses']),
    ('igt_analyze_polygloss.py', 'PolyGlossService', ['morphemes', 'glosses']),
    ('igt_translate_llm.py', 'LLMTranslateService', ['translation']),
])
def test_each_service_declares_what_it_writes(file, cls, writes):
    nltk = types.ModuleType('nltk')
    nltk.__version__ = '3.9.1'
    nltk.data = types.SimpleNamespace(load=lambda path: object())
    nltk.download = lambda *a, **k: None
    extras = getattr(servicetest.load_service(SERVICES / file, {'nltk': nltk}), cls)().extras
    assert extras['writes'] == writes
    assert 'needs' not in extras and 'accepts' not in extras and 'field' not in extras
