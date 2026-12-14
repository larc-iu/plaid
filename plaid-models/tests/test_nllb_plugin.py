"""The NLLB plug-in's parts that need no model: the language table, the
input, its settings, its recipe rows, its checks, and that importing it
loads neither torch nor transformers."""

import importlib.util
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

from plaid_models import settings
from plaid_models.plugins import Plugins
from plaid_models.plugins import nllb
from plaid_client.service import Refusal
from plaid_models.plugins.base_model import OTHER_BASE
from plaid_models.plugins.nllb import NllbPlugin, nllb_code, parse_tag

#: The language codes of NLLB-200's tokenizer (FAIRSEQ_LANGUAGE_CODES in
#: transformers' tokenization_nllb.py, the FLORES-200 list), 202 of them.
TOKENIZER_CODES = set('''
ace_Arab ace_Latn acm_Arab acq_Arab aeb_Arab afr_Latn ajp_Arab aka_Latn amh_Ethi apc_Arab arb_Arab
ars_Arab ary_Arab arz_Arab asm_Beng ast_Latn awa_Deva ayr_Latn azb_Arab azj_Latn bak_Cyrl bam_Latn
ban_Latn bel_Cyrl bem_Latn ben_Beng bho_Deva bjn_Arab bjn_Latn bod_Tibt bos_Latn bug_Latn bul_Cyrl
cat_Latn ceb_Latn ces_Latn cjk_Latn ckb_Arab crh_Latn cym_Latn dan_Latn deu_Latn dik_Latn dyu_Latn
dzo_Tibt ell_Grek eng_Latn epo_Latn est_Latn eus_Latn ewe_Latn fao_Latn pes_Arab fij_Latn fin_Latn
fon_Latn fra_Latn fur_Latn fuv_Latn gla_Latn gle_Latn glg_Latn grn_Latn guj_Gujr hat_Latn hau_Latn
heb_Hebr hin_Deva hne_Deva hrv_Latn hun_Latn hye_Armn ibo_Latn ilo_Latn ind_Latn isl_Latn ita_Latn
jav_Latn jpn_Jpan kab_Latn kac_Latn kam_Latn kan_Knda kas_Arab kas_Deva kat_Geor knc_Arab knc_Latn
kaz_Cyrl kbp_Latn kea_Latn khm_Khmr kik_Latn kin_Latn kir_Cyrl kmb_Latn kon_Latn kor_Hang kmr_Latn
lao_Laoo lvs_Latn lij_Latn lim_Latn lin_Latn lit_Latn lmo_Latn ltg_Latn ltz_Latn lua_Latn lug_Latn
luo_Latn lus_Latn mag_Deva mai_Deva mal_Mlym mar_Deva min_Latn mkd_Cyrl plt_Latn mlt_Latn mni_Beng
khk_Cyrl mos_Latn mri_Latn zsm_Latn mya_Mymr nld_Latn nno_Latn nob_Latn npi_Deva nso_Latn nus_Latn
nya_Latn oci_Latn gaz_Latn ory_Orya pag_Latn pan_Guru pap_Latn pol_Latn por_Latn prs_Arab pbt_Arab
quy_Latn ron_Latn run_Latn rus_Cyrl sag_Latn san_Deva sat_Beng scn_Latn shn_Mymr sin_Sinh slk_Latn
slv_Latn smo_Latn sna_Latn snd_Arab som_Latn sot_Latn spa_Latn als_Latn srd_Latn srp_Cyrl ssw_Latn
sun_Latn swe_Latn swh_Latn szl_Latn tam_Taml tat_Cyrl tel_Telu tgk_Cyrl tgl_Latn tha_Thai tir_Ethi
taq_Latn taq_Tfng tpi_Latn tsn_Latn tso_Latn tuk_Latn tum_Latn tur_Latn twi_Latn tzm_Tfng uig_Arab
ukr_Cyrl umb_Latn urd_Arab uzn_Latn vec_Latn vie_Latn war_Latn wol_Latn xho_Latn ydd_Hebr yor_Latn
yue_Hant zho_Hans zho_Hant zul_Latn
'''.split())


def test_tags_map_by_primary_language_and_script():
    assert nllb_code('en') == 'eng_Latn' and nllb_code('EN-us') == 'eng_Latn'
    assert nllb_code('pt-BR') == 'por_Latn' and nllb_code('es-419') == 'spa_Latn'
    assert nllb_code('ru') == 'rus_Cyrl' and nllb_code('fr') == 'fra_Latn'
    assert nllb_code('zh') == 'zho_Hans' and nllb_code('zh-Hant') == 'zho_Hant'
    assert nllb_code('zh-TW') == 'zho_Hant' and nllb_code('zh-Hans-TW') == 'zho_Hans'
    # A script NLLB does not have for the language, or a language it lacks.
    assert nllb_code('sr-Latn') is None and nllb_code('tlh') is None and nllb_code('') is None
    assert parse_tag('pt_br') == ('pt', None, 'BR')


def test_three_letter_iso_639_3_codes_by_the_fixed_rule():
    # The ISO 639-3 code of a two-letter key reads as that key.
    assert nllb_code('eng') == 'eng_Latn' and nllb_code('tur') == 'tur_Latn'
    assert nllb_code('fra') == 'fra_Latn' and nllb_code('deu') == 'deu_Latn'
    assert nllb_code('ENG-us') == 'eng_Latn' and nllb_code('zho-Hant') == 'zho_Hant'
    assert nllb_code('zho') == 'zho_Hans' and nllb_code('zho-TW') == 'zho_Hant'
    # A macrolanguage's code, and NLLB's individual language for it.
    assert nllb_code('ara') == 'arb_Arab' == nllb_code('arb')
    assert nllb_code('fas') == 'pes_Arab' == nllb_code('pes')
    assert nllb_code('msa') == 'zsm_Latn' and nllb_code('nor') == 'nob_Latn' == nllb_code('nob')
    # The code a pick from Glottolog's list writes, where NLLB's code is the
    # macrolanguage's: Mandarin Chinese, Estonian, Paraguayan Guarani.
    assert nllb_code('cmn') == 'zho_Hans' and nllb_code('cmn-Hant') == 'zho_Hant'
    assert nllb_code('ekk') == 'est_Latn' and nllb_code('gug') == 'grn_Latn'
    # A script NLLB does not have, or a code no table names.
    assert nllb_code('srp-Latn') is None and nllb_code('lez') is None
    assert nllb_code('lezg1247') is None
    # Every ISO 639-3 code of the table reads as its two-letter key.
    for key, code in nllb.ISO639_3.items():
        assert nllb_code(code) == nllb_code(key), code


def test_an_extended_language_subtag_is_the_language():
    # Cantonese is never Mandarin, however it is tagged.
    assert parse_tag('zh-yue-HK') == ('yue', None, 'HK')
    assert nllb_code('zh-yue') == 'yue_Hant' == nllb_code('yue') == nllb_code('yue-HK')
    assert nllb_code('yue-Hans') is None
    assert nllb_code('ar-arz') == 'arz_Arab' and nllb_code('ar') == 'arb_Arab'
    # An extended subtag the table lacks has no code, never its macrolanguage's.
    assert nllb_code('zh-hak') is None


def test_the_added_languages():
    assert {t: nllb_code(t) for t in ('or', 'ku', 'ckb', 'ti', 'om', 'ceb', 'sa', 'yue')} == {
        'or': 'ory_Orya', 'ku': 'kmr_Latn', 'ckb': 'ckb_Arab', 'ti': 'tir_Ethi', 'om': 'gaz_Latn',
        'ceb': 'ceb_Latn', 'sa': 'san_Deva', 'yue': 'yue_Hant'}


def test_the_languages_of_two_scripts_read_the_default_one_without_a_script():
    assert nllb_code('ks') == 'kas_Arab' == nllb_code('kas') and nllb_code('ks-Deva') == 'kas_Deva'
    assert nllb_code('ace') == 'ace_Latn' and nllb_code('ace-Arab') == 'ace_Arab'
    assert nllb_code('bjn') == 'bjn_Latn' and nllb_code('bjn-Arab') == 'bjn_Arab'
    assert nllb_code('knc') == 'knc_Latn' == nllb_code('kau') and nllb_code('knc-Arab') == 'knc_Arab'
    assert nllb_code('taq') == 'taq_Latn' and nllb_code('taq-Tfng') == 'taq_Tfng'
    # Macrolanguages whose NLLB code is a member's, and Twi, which CLDR reads as Akan.
    assert nllb_code('yid') == 'ydd_Hebr' == nllb_code('yi') and nllb_code('ful') == 'fuv_Latn'
    assert nllb_code('twi') == 'twi_Latn' and nllb_code('aka') == 'aka_Latn'


def test_the_glottolog_rows_of_macrolanguages_nllb_has_read_as_its_code():
    # Serbo-Croatian, Glottolog's one row for Serbian, Croatian and Bosnian.
    assert nllb_code('hbs') == 'hrv_Latn' == nllb_code('hbs-Latn') and nllb_code('hbs-Cyrl') == 'srp_Cyrl'
    assert {nllb_code(t) for t in ('src', 'sro', 'sdc', 'sdn', 'srd', 'sc')} == {'srd_Latn'}
    assert {nllb_code(t) for t in ('kng', 'kwy', 'ldi', 'kon', 'kg')} == {'kon_Latn'}
    # Kurdish and Azerbaijani in the Arabic script are NLLB's languages written so.
    assert nllb_code('ku-Arab') == 'ckb_Arab' == nllb_code('kur-Arab') and nllb_code('ku') == 'kmr_Latn'
    assert nllb_code('az-Arab') == 'azb_Arab' == nllb_code('aze-Arab') and nllb_code('az') == 'azj_Latn'
    # Only for the macrolanguage's own code: a member in the Arabic script is not the other member.
    assert nllb_code('kmr-Arab') is None and nllb_code('azj-Arab') is None
    assert NllbPlugin().language_code('kmr-Arab') == nllb.UNSEEN_LANGUAGE == NllbPlugin().language_code('azj-Arab')
    assert nllb_code('sr-Latn') is None and nllb_code('srp-Latn') is None
    # Santali in Ol Chiki stays on the stand-in.
    assert nllb_code('sat-Olck') is None


def test_no_language_is_refused():
    p = NllbPlugin()
    assert p.language_problem(None) == 'no-language' and p.language_problem('') == 'no-language'
    for tag in ('de', 'eng', 'xx', 'tlh', 'lez', 'lezg1247', 'sr-Latn', 'qaa', 'fur'):
        assert p.language_problem(tag) is None, tag
    # A language the tables lack trains under the stand-in, and only it does.
    assert p.language_code('lez') == p.language_code('tlh') == nllb.UNSEEN_LANGUAGE
    assert p.language_code('sr-Latn') == nllb.UNSEEN_LANGUAGE and p.language_code('sr') == 'srp_Cyrl'
    assert not p.knows_language('lez') and p.knows_language('eng') and p.knows_language('ltg')
    # Friulian's code is the source's, so a Friulian field's translation reads as the stand-in.
    assert p.language_code('fur') == nllb.UNSEEN_LANGUAGE


def test_the_common_three_letter_codes_train_under_their_own_code():
    """A trainer of older code read only two-letter codes and refused
    ``eng``. Every ISO 639-3 code the tables pair with a two-letter key, and
    every three-letter key, reads as an NLLB code of its own."""
    p = NllbPlugin()
    threes = set(nllb.ISO639_3.values()) | {k for k in nllb.LANGUAGES if len(k) == 3}
    assert len(threes) > 150
    for code in sorted(threes):
        assert nllb_code(code) is not None and p.knows_language(code), code
        assert p.language_code(code) != nllb.UNSEEN_LANGUAGE or code == 'ltg', code
    assert p.language_code('eng') == 'eng_Latn' and p.language_code('spa') == 'spa_Latn'
    assert p.language_code('por') == 'por_Latn' and p.language_code('ind') == 'ind_Latn'


def test_every_tag_yields_a_trainable_plan(tmp_path):
    """Every key of the tables, its ISO 639-3 code, a tag the tables lack,
    and a script they lack: each has a recipe with a target code the base
    tokenizer has, and no problem but a missing language."""
    p = NllbPlugin(home=tmp_path)
    tags = (list(nllb.LANGUAGES) + list(nllb.ISO639_3.values()) + list(nllb.MEMBERS)
            + [f'{k}-{s}' for k, s in nllb.SCRIPTS] + ['tlh', 'lez', 'lezg1247', 'qaa-x-mine', 'sr-Latn', 'fur'])
    for tag in tags:
        assert p.language_problem(tag) is None, tag
        got = {(g, k): v for g, k, v in p.recipe(examples(4), tag)}
        assert got[('model', 'targetLanguageCode')] in TOKENIZER_CODES, tag
        assert got[('model', 'targetLanguageCode')] != nllb.SOURCE_LANGUAGE, tag


def test_every_code_is_an_nllb_code_and_the_source_is_none_of_the_targets():
    codes = set(nllb.LANGUAGES.values()) | set(nllb.SCRIPTS.values())
    assert all(len(c) == 8 and c[3] == '_' for c in codes)
    assert nllb.SOURCE_LANGUAGE not in codes
    assert nllb.UNSEEN_LANGUAGE != nllb.SOURCE_LANGUAGE and nllb.UNSEEN_LANGUAGE in TOKENIZER_CODES
    # Every language code of the base tokenizer but the source's.
    assert codes | {nllb.SOURCE_LANGUAGE} == TOKENIZER_CODES


def test_the_tables_hold_every_code_of_a_base_tokenizer_that_is_here():
    """Against a downloaded base model's own tokenizer, in the folder
    PLAID_MODELS_NLLB_BASE names. Skipped without one."""
    folder = Path(os.environ.get('PLAID_MODELS_NLLB_BASE') or '/nonexistent')
    if not (folder / 'tokenizer.json').is_file():
        pytest.skip('no base model: set PLAID_MODELS_NLLB_BASE to its folder')
    have = {c for c in nllb.tokenizer_codes(folder) if re.fullmatch(r'[a-z]{3}_[A-Z][a-z]{3}', c)}
    assert have == TOKENIZER_CODES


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
    unseen = {(g, k): v for g, k, v in NllbPlugin(home=tmp_path).recipe(examples(20), 'lez')}
    assert (unseen[('model', 'language')], unseen[('model', 'targetLanguageCode')]) == ('lez', 'ltg_Latn')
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


def base_model(folder: Path, codes=(nllb.SOURCE_LANGUAGE, nllb.UNSEEN_LANGUAGE, 'eng_Latn')):
    folder.mkdir(parents=True)
    (folder / 'config.json').write_text('{}', encoding='utf-8')
    (folder / 'tokenizer.json').write_text(json.dumps({'added_tokens': [{'content': c} for c in codes]}),
                                           encoding='utf-8')
    (folder / 'model.safetensors').write_bytes(b'')


def test_preflight_downloads_a_missing_base_model_once(tmp_path, monkeypatch):
    from plaid_models.plugins import base_model as fetch
    calls = []
    monkeypatch.setattr(fetch, 'download', lambda *a: calls.append(a))
    p = NllbPlugin(home=tmp_path)
    # A download that brought nothing: the check still names what is missing.
    with pytest.raises(SystemExit) as e:
        p.preflight()
    assert calls == [(nllb.BASE_MODEL, p.base_folder, nllb.LICENCE)]
    assert 'base-models/nllb-200-distilled-600M' in str(e.value) and 'tokenizer.json' in str(e.value)
    assert 'model.safetensors or pytorch_model.bin' in str(e.value)
    base_model(p.base_folder)
    p.preflight()
    assert len(calls) == 1, 'a base model that is there is never fetched again'
    assert len(nllb.base_digest(p.base_folder)) == 16


def test_a_failed_download_says_what_to_do(tmp_path, monkeypatch, capsys):
    import sys
    import types
    from plaid_models.plugins import base_model as fetch

    def refuse(**kw):
        raise OSError('no route')
    monkeypatch.setitem(sys.modules, 'huggingface_hub', types.SimpleNamespace(snapshot_download=refuse))
    with pytest.raises(SystemExit, match='Could not download the base model some/model .*no route.*by hand'):
        fetch.download('some/model', tmp_path / 'm', 'CC-BY-NC 4.0', ('a.json',))
    assert 'licensed CC-BY-NC 4.0' in capsys.readouterr().out


def test_preflight_refuses_another_tokenizer(tmp_path):
    p = NllbPlugin(home=tmp_path)
    base_model(p.base_folder, codes=('eng_Latn',))
    with pytest.raises(SystemExit, match='no language code fur_Latn'):
        p.preflight()
    (p.base_folder / 'tokenizer.json').write_text(
        json.dumps({'added_tokens': [{'content': c} for c in (nllb.SOURCE_LANGUAGE, 'eng_Latn')]}), encoding='utf-8')
    with pytest.raises(SystemExit, match='no language code ltg_Latn'):
        p.preflight()


def test_check_installed_names_the_missing_libraries(monkeypatch):
    real = importlib.util.find_spec
    monkeypatch.setattr(importlib.util, 'find_spec', lambda m: None if m == 'peft' else real('json'))
    assert nllb.missing_libraries() == ['peft']
    with pytest.raises(SystemExit, match=r'NLLB needs torch, transformers and peft, .*lacks \(peft\)'):
        NllbPlugin().check_installed()


# --- LoRA ------------------------------------------------------------------------------

def test_lora_settings_read_and_method_is_unknown(tmp_path):
    d = settings.DEFAULTS.nllb
    assert (d.lora_rank, d.lora_alpha, d.lora_dropout) == (16, 32, 0.05)
    assert d.lora_target_modules == ('q_proj', 'v_proj', 'k_proj', 'out_proj')
    assert (d.learning_rate, d.warmup_epochs) == (5e-4, 1.0)
    path = tmp_path / 'settings.toml'
    path.write_text('[nllb]\nlora_rank = 8\nlora_target_modules = ["q_proj", "v_proj"]\nwarmup_epochs = 0\n',
                    encoding='utf-8')
    s = settings.load(path).nllb
    assert (s.lora_rank, s.lora_target_modules, s.warmup_epochs) == (8, ('q_proj', 'v_proj'), 0)
    for text, message in (('method = "lora"', 'unknown setting nllb.method'),
                          ('lora_learning_rate = 1e-3', 'unknown setting nllb.lora_learning_rate'),
                          ('lora_target_modules = []', 'nllb.lora_target_modules must be a list of names'),
                          ('lora_target_modules = "q_proj"', 'must be a list of names'),
                          ('lora_dropout = 1', 'nllb.lora_dropout must be at least 0 and below 1'),
                          ('lora_rank = 0', 'nllb.lora_rank must be at least 1')):
        path.write_text(f'[nllb]\n{text}\n', encoding='utf-8')
        with pytest.raises(SystemExit, match=re.escape(message)):
            settings.load(path)


def test_the_recipe_records_the_lora_settings(tmp_path):
    got = {(g, k): v for g, k, v in NllbPlugin(home=tmp_path, device='cuda:1').recipe(examples(20), 'en')}
    assert got[('training', 'learningRate')] == 5e-4 and ('training', 'method') not in got
    assert (got[('lora', 'rank')], got[('lora', 'alpha')], got[('lora', 'dropout')]) == (16, 32, 0.05)
    assert got[('lora', 'targetModules')] == 'q_proj,v_proj,k_proj,out_proj'
    assert got[('environment', 'device')] == 'cuda:1' and ('libraries', 'peft') in got
    assert ('libraries', 'huggingface-hub') in got


def test_the_manifest_records_the_base_and_the_adapter(tmp_path):
    m = nllb.manifest_of(language='en', target='eng_Latn', base='abc', gloss_field_id=None,
                         best_epoch=2, calibration_chrf=40.0, epochs=[], device='cpu')
    assert (m['base_model'], m['base_digest']) == (nllb.BASE_MODEL, 'abc') and 'method' not in m
    assert m['lora'] == {'rank': 16, 'alpha': 32, 'dropout': 0.05,
                         'target_modules': ['q_proj', 'v_proj', 'k_proj', 'out_proj']}


def test_a_model_refuses_another_base_model(tmp_path):
    p = NllbPlugin(home=tmp_path)
    m = {'base_model': nllb.BASE_MODEL, 'base_digest': None}
    assert 'not there' in nllb.base_mismatch(m, p.base_folder)
    base_model(p.base_folder)
    here = nllb.base_digest(p.base_folder)
    assert nllb.base_mismatch({**m, 'base_digest': here}, p.base_folder) is None
    assert 'another copy' in nllb.base_mismatch({**m, 'base_digest': '0' * 16}, p.base_folder)
    assert nllb.base_mismatch({**m, 'base_model': 'x/y'}, p.base_folder).startswith('This model was trained on x/y')
    # load refuses before any library is imported.
    art = tmp_path / 'model'
    art.mkdir()
    (art / nllb.MANIFEST).write_text(json.dumps({**m, 'base_digest': '0' * 16, 'target': 'eng_Latn'}),
                                     encoding='utf-8')
    with pytest.raises(Refusal) as e:
        p.load(art)
    assert str(e.value) == OTHER_BASE and str(tmp_path) not in str(e.value)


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
            'n.NllbPlugin(device="cpu").recipe([{"id": "a", "words": ["x"], "glosses": None, "translation": "y"}] * 3, "en"); '
            'print(sorted(m for m in ("torch", "transformers", "peft") if m in sys.modules))')
    out = subprocess.run([sys.executable, '-c', code], env=env, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip() == '[]'


# --- serving: one base model, an adapter per model ---------------------------------------

class FakeBackend:
    """Records every library call AdapterHost makes."""

    def __init__(self):
        self.calls = []
        self.bases = 0

    def open_base(self):
        self.bases += 1
        self.calls.append(('open_base',))
        return f'base{self.bases}', 'tokenizer'

    def first_adapter(self, base, path, name):
        self.calls.append(('from_pretrained', base, str(path), name))
        return {'base': base, 'adapters': {name}}

    def load_adapter(self, model, path, name):
        self.calls.append(('load_adapter', str(path), name))
        model['adapters'].add(name)

    def set_adapter(self, model, name):
        self.calls.append(('set_adapter', name))

    def delete_adapter(self, model, name):
        self.calls.append(('delete_adapter', name))
        model['adapters'].discard(name)


def test_adapters_share_one_base_and_the_last_one_drops_it():
    b = FakeBackend()
    host = nllb.AdapterHost(b)
    host.attach('a', Path('/m/a'))
    host.attach('b', Path('/m/b'))
    host.attach('a', Path('/m/a'))  # already there: nothing
    assert b.calls == [('open_base',), ('from_pretrained', 'base1', '/m/a', 'a'), ('load_adapter', '/m/b', 'b')]
    assert host.model['adapters'] == {'a', 'b'} and host.active == 'a'
    b.calls.clear()
    assert host.run('b', lambda m, tok: (m['base'], tok)) == ('base1', 'tokenizer')
    host.run('b', lambda m, tok: None)  # already active: no call
    assert b.calls == [('set_adapter', 'b')]
    b.calls.clear()
    # Detaching the active adapter makes another active before deleting it.
    host.detach('b')
    assert b.calls == [('set_adapter', 'a'), ('delete_adapter', 'b')] and host.active == 'a'
    b.calls.clear()
    host.detach('a')
    assert b.calls == [] and host.model is None and host.tokenizer is None
    with pytest.raises(RuntimeError, match='unloaded'):
        host.run('a', lambda m, tok: None)
    host.attach('c', Path('/m/c'))
    assert b.bases == 2 and host.active == 'c'


def test_translation_holds_the_lock_across_projects():
    import threading
    host = nllb.AdapterHost(FakeBackend())
    host.attach('a', Path('/m/a'))
    host.attach('b', Path('/m/b'))
    inside, order = threading.Event(), []
    release = threading.Event()

    def slow(m, tok):
        inside.set()
        release.wait(5)
        order.append('a')

    t = threading.Thread(target=lambda: host.run('a', slow))
    t.start()
    inside.wait(5)
    u = threading.Thread(target=lambda: host.run('b', lambda m, tok: order.append('b')))
    u.start()
    u.join(0.2)
    assert order == [] and u.is_alive()  # b waits for a's translation
    release.set()
    t.join(5)
    u.join(5)
    assert order == ['a', 'b']


def test_the_cache_counts_the_base_once_and_evicting_detaches():
    from plaid_models.cache import ModelCache
    host = nllb.AdapterHost(FakeBackend())

    def adapter(name):
        host.attach(name, Path(f'/m/{name}'))
        return nllb.NllbAdapter(host, name, {'target': 'eng_Latn'}, 'cpu')

    class Other:
        pass

    c = ModelCache(capacity=2, on_free=lambda: None)
    for name in ('a', 'b', 'c'):
        with c.using(name, lambda name=name: adapter(name)):
            pass
    # Three adapters and their base count as one model.
    assert c.loaded() == ['a', 'b', 'c'] and host.names == {'a', 'b', 'c'}
    with c.using('cwomp', Other):
        pass
    assert c.loaded() == ['a', 'b', 'c', 'cwomp']
    with c.using('cwomp2', Other):
        pass
    # Room for the second other model: every adapter goes, and the base with them.
    assert c.dropped == ['a', 'b', 'c'] and host.names == set() and host.model is None
    c2 = ModelCache(capacity=2, on_free=lambda: None)
    with c2.using('a', lambda: adapter('a')):
        pass
    c2.discard(lambda k: False)
    assert host.names == set()


def test_serving_refuses_another_base_model_before_attaching(tmp_path, monkeypatch):
    p = NllbPlugin(home=tmp_path)
    base_model(p.base_folder)
    art = tmp_path / 'model'
    art.mkdir()
    m = {'base_model': nllb.BASE_MODEL, 'target': 'eng_Latn'}
    (art / nllb.MANIFEST).write_text(json.dumps({**m, 'base_digest': '0' * 16}), encoding='utf-8')
    with pytest.raises(Refusal, match='trained again'):
        p.load_for_serving(art, 'r1')
    assert p._adapters is None  # nothing opened
    b = FakeBackend()
    monkeypatch.setattr(nllb, 'PeftBackend', lambda plugin: b)
    (art / nllb.MANIFEST).write_text(json.dumps({**m, 'base_digest': nllb.base_digest(p.base_folder)}),
                                     encoding='utf-8')
    one = p.load_for_serving(art, '20261213T031209Z-1a2b')
    two = p.load_for_serving(art, '20261214T000000Z-ffff')
    assert one.shares is two.shares and one.name.startswith('run_20261213T031209Z_1a2b')
    assert [c[0] for c in b.calls] == ['open_base', 'from_pretrained', 'load_adapter']
    seen = []
    monkeypatch.setattr(NllbPlugin, '_translate',
                        staticmethod(lambda m, tok, sources, target, device: seen.append(m['base']) or ['x']))
    assert p.predict(two, [(['ev'], None)]) == ['x'] and seen == ['base1']
    assert b.calls[-1] == ('set_adapter', two.name)


def test_a_model_loaded_again_before_its_dropped_copy_closes_keeps_its_adapter(tmp_path, monkeypatch):
    """The cache closes a dropped model after it lets go of its lock, so a
    request may load the same run again first: the late close must not take
    the new copy's adapter, or its base, away."""
    p = NllbPlugin(home=tmp_path)
    base_model(p.base_folder)
    art = tmp_path / 'model'
    art.mkdir()
    (art / nllb.MANIFEST).write_text(json.dumps({'base_model': nllb.BASE_MODEL, 'target': 'eng_Latn',
                                                 'base_digest': nllb.base_digest(p.base_folder)}), encoding='utf-8')
    monkeypatch.setattr(nllb, 'PeftBackend', lambda plugin: FakeBackend())
    monkeypatch.setattr(NllbPlugin, '_translate', staticmethod(lambda m, tok, sources, target, device: ['x']))
    old = p.load_for_serving(art, 'r1')
    new = p.load_for_serving(art, 'r1')
    old.close()
    assert p.predict(new, [(['ev'], None)]) == ['x']
    assert p._adapters.model is not None
