"""The NLLB plug-in's parts that need no model: the language table, the
input, its settings, its recipe rows, its checks, and that importing it
loads neither torch nor transformers."""

import importlib.util
import json
import os
import re
import subprocess
import sys
from dataclasses import replace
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


def test_an_extended_language_subtag_is_the_language():
    # Cantonese is never Mandarin, however it is tagged.
    assert parse_tag('zh-yue-HK') == ('yue', None, 'HK')
    assert nllb_code('zh-yue') == 'yue_Hant' == nllb_code('yue') == nllb_code('yue-HK')
    assert nllb_code('yue-Hans') is None
    # An extended subtag the table lacks is not supported, never its macrolanguage.
    assert nllb_code('ar-arz') is None and nllb_code('zh-hak') is None
    assert nllb_code('ar') == 'arb_Arab'


def test_the_added_languages():
    assert {t: nllb_code(t) for t in ('or', 'ku', 'ckb', 'ti', 'om', 'ceb', 'sa', 'yue')} == {
        'or': 'ory_Orya', 'ku': 'kmr_Latn', 'ckb': 'ckb_Arab', 'ti': 'tir_Ethi', 'om': 'gaz_Latn',
        'ceb': 'ceb_Latn', 'sa': 'san_Deva', 'yue': 'yue_Hant'}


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
    monkeypatch.setattr(nllb, 'missing_libraries', lambda method: ['transformers'])
    with pytest.raises(SystemExit, match=r'lacks \(transformers\)'):
        NllbPlugin().check_installed()


def test_lora_needs_peft_and_full_does_not(monkeypatch):
    real = importlib.util.find_spec
    monkeypatch.setattr(importlib.util, 'find_spec', lambda m: None if m == 'peft' else real('json'))
    assert nllb.missing_libraries('lora') == ['peft'] and nllb.missing_libraries('full') == []
    with pytest.raises(SystemExit, match=r'NLLB \(lora\) needs torch, transformers and peft.*\(peft\)'):
        NllbPlugin().check_installed()
    settings.use(replace(settings.DEFAULTS, nllb=replace(settings.DEFAULTS.nllb, method='full')))
    try:
        NllbPlugin().check_installed()
    finally:
        settings.use(settings.DEFAULTS)


# --- LoRA and the methods --------------------------------------------------------------

def with_nllb(**kw):
    settings.use(replace(settings.DEFAULTS, nllb=replace(settings.DEFAULTS.nllb, **kw)))


def test_lora_is_the_default_and_its_settings_read(tmp_path):
    d = settings.DEFAULTS.nllb
    assert (d.method, d.lora_rank, d.lora_alpha, d.lora_dropout) == ('lora', 16, 32, 0.05)
    assert d.lora_target_modules == ('q_proj', 'v_proj', 'k_proj', 'out_proj')
    assert (d.learning_rate, d.lora_learning_rate, d.warmup_epochs) == (1e-4, 5e-4, 1.0)
    path = tmp_path / 'settings.toml'
    path.write_text('[nllb]\nmethod = "full"\nlora_rank = 8\nlora_target_modules = ["q_proj", "v_proj"]\n'
                    'warmup_epochs = 0\n', encoding='utf-8')
    s = settings.load(path).nllb
    assert (s.method, s.lora_rank, s.lora_target_modules, s.warmup_epochs) == ('full', 8, ('q_proj', 'v_proj'), 0)
    for text, message in (('method = "half"', "nllb.method must be one of 'lora', 'full'"),
                          ('lora_target_modules = []', 'nllb.lora_target_modules must be a list of names'),
                          ('lora_target_modules = "q_proj"', 'must be a list of names'),
                          ('lora_dropout = 1', 'nllb.lora_dropout must be at least 0 and below 1'),
                          ('lora_rank = 0', 'nllb.lora_rank must be at least 1')):
        path.write_text(f'[nllb]\n{text}\n', encoding='utf-8')
        with pytest.raises(SystemExit, match=re.escape(message)):
            settings.load(path)


def test_the_recipe_records_the_method_and_lora_settings(tmp_path):
    got = {(g, k): v for g, k, v in NllbPlugin(home=tmp_path, device='cuda:1').recipe(examples(20), 'en')}
    assert got[('training', 'method')] == 'lora' and got[('training', 'learningRate')] == 5e-4
    assert (got[('lora', 'rank')], got[('lora', 'alpha')], got[('lora', 'dropout')]) == (16, 32, 0.05)
    assert got[('lora', 'targetModules')] == 'q_proj,v_proj,k_proj,out_proj'
    assert got[('environment', 'device')] == 'cuda:1' and ('libraries', 'peft') in got
    with_nllb(method='full')
    try:
        got = {(g, k): v for g, k, v in NllbPlugin(home=tmp_path).recipe(examples(20), 'en')}
    finally:
        settings.use(settings.DEFAULTS)
    assert got[('training', 'method')] == 'full' and got[('training', 'learningRate')] == 1e-4
    assert not any(g == 'lora' for g, _k in got) and ('libraries', 'peft') not in got


def test_the_manifest_records_the_method_base_and_adapter(tmp_path):
    m = nllb.manifest_of(method='lora', language='en', target='eng_Latn', base='abc', gloss_field_id=None,
                         best_epoch=2, calibration_chrf=40.0, epochs=[], device='cpu')
    assert (m['method'], m['base_model'], m['base_digest']) == ('lora', nllb.BASE_MODEL, 'abc')
    assert m['lora'] == {'rank': 16, 'alpha': 32, 'dropout': 0.05,
                         'target_modules': ['q_proj', 'v_proj', 'k_proj', 'out_proj']}
    full = nllb.manifest_of(method='full', language='en', target='eng_Latn', base='abc', gloss_field_id=None,
                            best_epoch=2, calibration_chrf=40.0, epochs=[], device='cpu')
    assert 'lora' not in full


def test_a_lora_model_refuses_another_base_model(tmp_path):
    p = NllbPlugin(home=tmp_path)
    m = {'method': 'lora', 'base_model': nllb.BASE_MODEL, 'base_digest': None}
    assert 'not there' in nllb.base_mismatch(m, p.base_folder)
    base_model(p.base_folder)
    here = nllb.base_digest(p.base_folder)
    assert nllb.base_mismatch({**m, 'base_digest': here}, p.base_folder) is None
    assert 'another copy' in nllb.base_mismatch({**m, 'base_digest': '0' * 16}, p.base_folder)
    assert nllb.base_mismatch({**m, 'base_model': 'x/y'}, p.base_folder).startswith('This model was trained on x/y')
    # A full model holds every weight and needs no base model.
    assert nllb.base_mismatch({'method': 'full', 'base_digest': '0' * 16}, p.base_folder) is None
    # load refuses before any library is imported.
    art = tmp_path / 'model'
    art.mkdir()
    (art / nllb.MANIFEST).write_text(json.dumps({**m, 'base_digest': '0' * 16, 'target': 'eng_Latn'}),
                                     encoding='utf-8')
    with pytest.raises(RuntimeError, match='Train it again'):
        p.load(art)


def test_warmup_rises_in_a_straight_line():
    assert [nllb.warmup_factor(i, 4) for i in range(6)] == [0.25, 0.5, 0.75, 1.0, 1.0, 1.0]
    assert nllb.warmup_factor(0, 0) == 1.0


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
            'print(sorted(m for m in ("torch", "transformers", "peft") if m in sys.modules))')
    out = subprocess.run([sys.executable, '-c', code], env=env, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip() == '[]'
