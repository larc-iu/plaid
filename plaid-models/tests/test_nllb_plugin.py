"""The NLLB plug-in's parts that need no model: the language table, the
input, its settings, its recipe rows, its checks, and that importing it
loads neither torch nor transformers."""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from plaid_models import settings
from plaid_models.plugins import Plugins
from plaid_models.plugins import nllb
from plaid_models.plugins.nllb import NllbPlugin, nllb_code, parse_tag


def test_tags_map_by_primary_language_and_script():
    assert nllb_code('en') == 'eng_Latn' and nllb_code('EN-us') == 'eng_Latn'
    assert nllb_code('pt-BR') == 'por_Latn' and nllb_code('es-419') == 'spa_Latn'
    assert nllb_code('ru') == 'rus_Cyrl' and nllb_code('fr') == 'fra_Latn'
    assert nllb_code('zh') == 'zho_Hans' and nllb_code('zh-Hant') == 'zho_Hant'
    assert nllb_code('zh-TW') == 'zho_Hant' and nllb_code('zh-Hans-TW') == 'zho_Hans'
    # A script NLLB does not have for the language, or a language it lacks.
    assert nllb_code('sr-Latn') is None and nllb_code('tlh') is None and nllb_code('') is None
    assert parse_tag('pt_br') == ('pt', None, 'BR')


def test_the_plugin_owns_the_language_check():
    p = NllbPlugin()
    assert p.language_problem(None) == 'no-language'
    assert p.language_problem('xx') == 'language-not-supported'
    assert p.language_problem('de') is None


def test_every_code_is_an_nllb_code_and_the_source_is_none_of_the_targets():
    codes = set(nllb.LANGUAGES.values()) | set(nllb.SCRIPTS.values())
    assert all(len(c) == 8 and c[3] == '_' for c in codes)
    assert nllb.SOURCE_LANGUAGE not in codes


def test_settings_have_an_nllb_table(tmp_path):
    path = tmp_path / 'settings.toml'
    path.write_text('[nllb]\nepochs = 5\npatience = 2\nlearning_rate = 5e-5\n', encoding='utf-8')
    s = settings.load(path)
    assert (s.nllb.epochs, s.nllb.patience, s.nllb.learning_rate) == (5, 2, 5e-5)
    assert s.nllb.batch_size == settings.DEFAULTS.nllb.batch_size
    path.write_text('[nllb]\nbeams = 2\n', encoding='utf-8')
    with pytest.raises(SystemExit, match='unknown setting nllb.beams'):
        settings.load(path)
    path.write_text('[nllb]\npatience = 0\n', encoding='utf-8')
    with pytest.raises(SystemExit, match='nllb.patience must be at least 1'):
        settings.load(path)


def examples(n):
    return [{'id': f's{i}', 'words': ['ev'], 'glosses': 'house' if i % 2 else None, 'translation': 'home'}
            for i in range(n)]


def test_recipe_rows_name_the_languages_and_hold_no_path(tmp_path):
    rows = NllbPlugin(home=tmp_path).recipe(examples(20), 'pt-BR')
    got = {(g, k): v for g, k, v in rows}
    assert got[('model', 'language')] == 'pt-BR' and got[('model', 'targetLanguageCode')] == 'por_Latn'
    assert got[('model', 'sourceLanguageCode')] == nllb.SOURCE_LANGUAGE
    assert got[('model', 'calibrationSentences')] == 2 and got[('model', 'trainSentences')] == 18
    # Each train sentence bare, and the glossed half of them again with their glosses.
    assert 18 + 8 <= got[('model', 'trainingPairs')] <= 18 + 9
    assert got[('model', 'baseModelDigest')] is None  # nothing downloaded here
    assert got[('environment', 'device')] == 'cpu'
    assert not any(str(tmp_path) in str(v) for v in got.values())


def test_the_settings_rows_include_nllbs():
    from plaid_models.recipe import settings_rows
    keys = {k for _g, k, _v in settings_rows()}
    assert {'nllb.epochs', 'nllb.patience', 'nllb.calibration_share', 'cwomp.epochs'} <= keys


def base_model(folder: Path, codes=(nllb.SOURCE_LANGUAGE, 'eng_Latn')):
    folder.mkdir(parents=True)
    (folder / 'config.json').write_text('{}', encoding='utf-8')
    (folder / 'tokenizer.json').write_text(json.dumps({'added_tokens': [{'content': c} for c in codes]}),
                                           encoding='utf-8')
    (folder / 'model.safetensors').write_bytes(b'')


def test_preflight_names_the_missing_download(tmp_path):
    p = NllbPlugin(home=tmp_path)
    with pytest.raises(SystemExit) as e:
        p.preflight()
    assert 'base-models/nllb-200-distilled-600M' in str(e.value) and 'tokenizer.json' in str(e.value)
    assert 'model.safetensors or pytorch_model.bin' in str(e.value)
    base_model(p.base_folder)
    p.preflight()
    assert len(nllb.base_digest(p.base_folder)) == 16


def test_preflight_refuses_another_tokenizer(tmp_path):
    p = NllbPlugin(home=tmp_path)
    base_model(p.base_folder, codes=('eng_Latn',))
    with pytest.raises(SystemExit, match='no language code fur_Latn'):
        p.preflight()


def test_check_installed_names_the_missing_libraries(monkeypatch):
    monkeypatch.setattr(nllb, 'missing_libraries', lambda: ['transformers'])
    with pytest.raises(SystemExit, match=r'lacks \(transformers\)'):
        NllbPlugin().check_installed()


def test_the_plugin_is_made_from_the_command_line(tmp_path):
    from plaid_models.cli import parser
    args = parser().parse_args(['train', '--url', 'u', '--token-file', 't', '--home', str(tmp_path),
                                '--translation-plugin', 'nllb', '--nllb-device', 'cpu'])
    p = Plugins(args).get('nllb')
    assert p.base_folder == tmp_path / 'base-models' / 'nllb-200-distilled-600M' and p.device == 'cpu'
    assert p.task == 'translation' and p.about['url'].startswith('https://www.nature.com/')
    assert [x['key'] for x in p.parameters()] == ['use_glosses', 'overwrite']


def test_importing_the_plugin_loads_no_model_library():
    repo = Path(__file__).resolve().parents[2]
    env = {**os.environ, 'PYTHONPATH': f'{repo}/plaid-client-py/src:{repo}/plaid-models/src'}
    code = ('import sys, plaid_models.cli, plaid_models.plugins.nllb as n; '
            'n.NllbPlugin().recipe([{"id": "a", "words": ["x"], "glosses": None, "translation": "y"}] * 3, "en"); '
            'print(sorted(m for m in ("torch", "transformers") if m in sys.modules))')
    out = subprocess.run([sys.executable, '-c', code], env=env, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip() == '[]'
