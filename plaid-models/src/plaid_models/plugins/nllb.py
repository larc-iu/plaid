"""The NLLB plug-in: NLLB-200 distilled 600M fine-tuned on one project's
translations, for its translation field.

The base model is not vendored. The first training downloads it once into
``<home>/base-models/nllb-200-distilled-600M``, and every training starts
from that folder, read with ``local_files_only``. Its weights are licensed
CC-BY-NC 4.0. Training and serving need torch and
transformers, imported only when a model trains, scores or loads. The fast
tokenizer is read from ``tokenizer.json``, so sentencepiece is not needed.

Languages. NLLB names each language by a code such as ``eng_Latn``. The
target code comes from the translation field's confirmed language, usually
an ISO 639-3 code (``eng``), through the fixed tables below (the language,
and the script subtag where NLLB has more than one script for a language).
A three-letter code is read by one fixed rule (``table_key``). A two-letter
ISO 639-1 code and a longer tag with a script or region are read too. The
tables hold every language code of the base tokenizer but the source's
(Friulian, which reads as the stand-in below). The
source side is the project's object language, which NLLB does not know, so
every project's source reads as the one fixed code ``SOURCE_LANGUAGE``.
Fine-tuning teaches the model what that code stands for in the project. A
target language the tables lack, or a script of it they lack, is never
refused: it reads as the one fixed code ``UNSEEN_LANGUAGE``, learned the
same way. The manifest and the run record the field's tag and the code
used, and a model trained under the stand-in trains again once the tables
give its language a code of its own (the planner compares the codes), and
the better of the two is kept.

LoRA. A training adds a LoRA adapter to the base model's attention
projections and trains only the adapter. A model folder holds the adapter
alone, tens of megabytes, and loading it reads the base model from the home
again. The manifest records the base model's name and a digest of its config
and tokenizer, and a model refuses to load on a base model other than the
one it was trained on.

Training. A tenth of the train side, rounded up, is set aside as the
calibration set by CWoMP's rule and salt (``split.calibration_split``), so
it has nothing to do with the held-out set. After each epoch the model
translates the calibration set, and the epoch with the best corpus chrF is
kept, held in memory, and written once at the end. Training stops after
``patience`` epochs without a better one, or at ``epochs``. The learning
rate rises in a straight line over the first ``warmup_epochs``. Every
number is in ``[nllb]`` of the settings file.

Length. Nothing is ever cut. A sentence whose input (its words with its
gloss line) has more tokens than ``max_source_tokens``, or whose translation
more than ``max_target_tokens``, is left out of training and counted
(``within_limits``, the recipe's ``sentencesTooLong``). Translating, a
source past ``max_source_tokens`` is not translated, and an output that
reaches ``max_target_tokens`` without ending is dropped: both are None,
which a request reports as a sentence too long to translate
(``translation.TOO_LONG``) and scoring counts as untranslated.
"""

import gc
import hashlib
import importlib.util
import json
import random
from pathlib import Path
from typing import Callable, List, Optional, Tuple

from plaid_client import TASKS

from .. import settings
from ..home import DEFAULT_HOME
from ..metrics import corpus_chrf
from ..recipe import library_version
from ..split import calibration_split
from ..tasks import TRANSLATION
from . import base_model
from .adapters import AdapterHost, _LOADS, adapter_name  # noqa: F401 - AdapterHost is used by name from here too
from . import translation as tr
from .cwomp import code_digest, require_named_gpu, visible_gpu_count
from .cwomp_model import CALIBRATION_SALT

BASE_MODEL = 'facebook/nllb-200-distilled-600M'
LICENCE = 'CC-BY-NC 4.0, for non-commercial use'
#: Where the operator puts the base model, under the home folder.
BASE_FOLDER = Path('base-models') / 'nllb-200-distilled-600M'
#: What the base folder must hold. The weights may be either file.
BASE_FILES = ('config.json', 'tokenizer.json')
WEIGHT_FILES = ('model.safetensors', 'pytorch_model.bin')
#: The code every project's source side reads as: Friulian, a language with
#: little NLLB training data and in the Latin script, unlikely to be any
#: project's metalanguage.
SOURCE_LANGUAGE = 'fur_Latn'
#: The code a target language the tables lack reads as, so that no language
#: is ever refused: Latgalian, in the Latin script that most such languages
#: are written in, with little NLLB training data, unlikely to be any
#: project's translation language, and not the source's code. Fine-tuning
#: teaches the model what it stands for, as it does for the source.
UNSEEN_LANGUAGE = 'ltg_Latn'
MANIFEST = 'plaid-nllb.json'
LIBRARIES = ('torch', 'transformers', 'peft')

#: A BCP 47 primary language subtag (lowercase) -> its NLLB code. Two-letter
#: subtags where ISO 639-1 has one, as BCP 47 requires, and three-letter
#: ones otherwise.
LANGUAGES = {
    'af': 'afr_Latn', 'am': 'amh_Ethi', 'ar': 'arb_Arab', 'as': 'asm_Beng', 'ay': 'ayr_Latn',
    'az': 'azj_Latn', 'be': 'bel_Cyrl', 'bg': 'bul_Cyrl', 'bn': 'ben_Beng', 'bo': 'bod_Tibt',
    'bs': 'bos_Latn', 'ca': 'cat_Latn', 'cs': 'ces_Latn', 'cy': 'cym_Latn', 'da': 'dan_Latn',
    'de': 'deu_Latn', 'el': 'ell_Grek', 'en': 'eng_Latn', 'eo': 'epo_Latn', 'es': 'spa_Latn',
    'et': 'est_Latn', 'eu': 'eus_Latn', 'fa': 'pes_Arab', 'fi': 'fin_Latn', 'fj': 'fij_Latn',
    'fo': 'fao_Latn', 'fr': 'fra_Latn', 'ga': 'gle_Latn', 'gd': 'gla_Latn', 'gl': 'glg_Latn',
    'gn': 'grn_Latn', 'gu': 'guj_Gujr', 'ha': 'hau_Latn', 'he': 'heb_Hebr', 'hi': 'hin_Deva',
    'hr': 'hrv_Latn', 'ht': 'hat_Latn', 'hu': 'hun_Latn', 'hy': 'hye_Armn', 'id': 'ind_Latn',
    'ig': 'ibo_Latn', 'is': 'isl_Latn', 'it': 'ita_Latn', 'ja': 'jpn_Jpan', 'jv': 'jav_Latn',
    'ka': 'kat_Geor', 'kk': 'kaz_Cyrl', 'km': 'khm_Khmr', 'kn': 'kan_Knda', 'ko': 'kor_Hang',
    'ky': 'kir_Cyrl', 'lb': 'ltz_Latn', 'ln': 'lin_Latn', 'lo': 'lao_Laoo', 'lt': 'lit_Latn',
    'lv': 'lvs_Latn', 'mg': 'plt_Latn', 'mi': 'mri_Latn', 'mk': 'mkd_Cyrl', 'ml': 'mal_Mlym',
    'mn': 'khk_Cyrl', 'mr': 'mar_Deva', 'ms': 'zsm_Latn', 'mt': 'mlt_Latn', 'my': 'mya_Mymr',
    'nb': 'nob_Latn', 'ne': 'npi_Deva', 'nl': 'nld_Latn', 'nn': 'nno_Latn', 'no': 'nob_Latn',
    'ny': 'nya_Latn', 'oc': 'oci_Latn', 'pa': 'pan_Guru', 'pl': 'pol_Latn', 'ps': 'pbt_Arab',
    'pt': 'por_Latn', 'qu': 'quy_Latn', 'ro': 'ron_Latn', 'ru': 'rus_Cyrl', 'rw': 'kin_Latn',
    'sd': 'snd_Arab', 'si': 'sin_Sinh', 'sk': 'slk_Latn', 'sl': 'slv_Latn', 'sm': 'smo_Latn',
    'sn': 'sna_Latn', 'so': 'som_Latn', 'sq': 'als_Latn', 'sr': 'srp_Cyrl', 'st': 'sot_Latn',
    'sv': 'swe_Latn', 'sw': 'swh_Latn', 'ta': 'tam_Taml', 'te': 'tel_Telu', 'tg': 'tgk_Cyrl',
    'th': 'tha_Thai', 'tk': 'tuk_Latn', 'tl': 'tgl_Latn', 'tr': 'tur_Latn', 'tt': 'tat_Cyrl',
    'ug': 'uig_Arab', 'uk': 'ukr_Cyrl', 'ur': 'urd_Arab', 'uz': 'uzn_Latn', 'vi': 'vie_Latn',
    'wo': 'wol_Latn', 'xh': 'xho_Latn', 'yo': 'yor_Latn', 'zh': 'zho_Hans', 'zu': 'zul_Latn',
    'or': 'ory_Orya', 'ku': 'kmr_Latn', 'ti': 'tir_Ethi', 'om': 'gaz_Latn', 'sa': 'san_Deva',
    'ceb': 'ceb_Latn', 'ckb': 'ckb_Arab', 'fil': 'tgl_Latn', 'mni': 'mni_Beng', 'tpi': 'tpi_Latn',
    'yue': 'yue_Hant',
    'ak': 'aka_Latn', 'ba': 'bak_Cyrl', 'bm': 'bam_Latn', 'dz': 'dzo_Tibt', 'ee': 'ewe_Latn',
    'ff': 'fuv_Latn', 'kg': 'kon_Latn', 'ki': 'kik_Latn', 'kr': 'knc_Latn', 'ks': 'kas_Arab',
    'lg': 'lug_Latn', 'li': 'lim_Latn', 'rn': 'run_Latn', 'sc': 'srd_Latn', 'sg': 'sag_Latn',
    'ss': 'ssw_Latn', 'su': 'sun_Latn', 'tn': 'tsn_Latn', 'ts': 'tso_Latn', 'tw': 'twi_Latn',
    'yi': 'ydd_Hebr',
    'ace': 'ace_Latn', 'acm': 'acm_Arab', 'acq': 'acq_Arab', 'aeb': 'aeb_Arab', 'ajp': 'ajp_Arab',
    'apc': 'apc_Arab', 'ars': 'ars_Arab', 'ary': 'ary_Arab', 'arz': 'arz_Arab', 'ast': 'ast_Latn',
    'awa': 'awa_Deva', 'azb': 'azb_Arab', 'ban': 'ban_Latn', 'bem': 'bem_Latn', 'bho': 'bho_Deva',
    'bjn': 'bjn_Latn', 'bug': 'bug_Latn', 'cjk': 'cjk_Latn', 'crh': 'crh_Latn', 'dik': 'dik_Latn',
    'dyu': 'dyu_Latn', 'fon': 'fon_Latn', 'hne': 'hne_Deva', 'ilo': 'ilo_Latn', 'kab': 'kab_Latn',
    'kac': 'kac_Latn', 'kam': 'kam_Latn', 'kbp': 'kbp_Latn', 'kea': 'kea_Latn', 'kmb': 'kmb_Latn',
    'lij': 'lij_Latn', 'lmo': 'lmo_Latn', 'ltg': 'ltg_Latn', 'lua': 'lua_Latn', 'luo': 'luo_Latn',
    'lus': 'lus_Latn', 'mag': 'mag_Deva', 'mai': 'mai_Deva', 'min': 'min_Latn', 'mos': 'mos_Latn',
    'nso': 'nso_Latn', 'nus': 'nus_Latn', 'pag': 'pag_Latn', 'pap': 'pap_Latn', 'prs': 'prs_Arab',
    'sat': 'sat_Beng', 'scn': 'scn_Latn', 'shn': 'shn_Mymr', 'szl': 'szl_Latn', 'taq': 'taq_Latn',
    'tum': 'tum_Latn', 'tzm': 'tzm_Tfng', 'umb': 'umb_Latn', 'vec': 'vec_Latn', 'war': 'war_Latn',
    # Glottolog, and so the app's list, has only this row for Serbian, Croatian and Bosnian.
    'hbs': 'hrv_Latn',
    # Glottolog has Sardinian's four varieties and no row for the macrolanguage.
    'src': 'srd_Latn', 'sro': 'srd_Latn', 'sdc': 'srd_Latn', 'sdn': 'srd_Latn',
    # Glottolog has Kongo's three varieties and no row for the macrolanguage.
    'kng': 'kon_Latn', 'kwy': 'kon_Latn', 'ldi': 'kon_Latn',
}
#: A two-letter key of LANGUAGES -> its ISO 639-3 code. Where ISO 639-1
#: names a macrolanguage the code is the macrolanguage's (``ar`` -> ``ara``),
#: as ISO 639-3 itself pairs them. Checked against the browser's own alias
#: data by plaid-igt's translationLanguages.test.js.
ISO639_3 = {
    'af': 'afr', 'am': 'amh', 'ar': 'ara', 'as': 'asm', 'ay': 'aym', 'az': 'aze', 'be': 'bel',
    'bg': 'bul', 'bn': 'ben', 'bo': 'bod', 'bs': 'bos', 'ca': 'cat', 'cs': 'ces', 'cy': 'cym',
    'da': 'dan', 'de': 'deu', 'el': 'ell', 'en': 'eng', 'eo': 'epo', 'es': 'spa', 'et': 'est',
    'eu': 'eus', 'fa': 'fas', 'fi': 'fin', 'fj': 'fij', 'fo': 'fao', 'fr': 'fra', 'ga': 'gle',
    'gd': 'gla', 'gl': 'glg', 'gn': 'grn', 'gu': 'guj', 'ha': 'hau', 'he': 'heb', 'hi': 'hin',
    'hr': 'hrv', 'ht': 'hat', 'hu': 'hun', 'hy': 'hye', 'id': 'ind', 'ig': 'ibo', 'is': 'isl',
    'it': 'ita', 'ja': 'jpn', 'jv': 'jav', 'ka': 'kat', 'kk': 'kaz', 'km': 'khm', 'kn': 'kan',
    'ko': 'kor', 'ky': 'kir', 'lb': 'ltz', 'ln': 'lin', 'lo': 'lao', 'lt': 'lit', 'lv': 'lav',
    'mg': 'mlg', 'mi': 'mri', 'mk': 'mkd', 'ml': 'mal', 'mn': 'mon', 'mr': 'mar', 'ms': 'msa',
    'mt': 'mlt', 'my': 'mya', 'nb': 'nob', 'ne': 'nep', 'nl': 'nld', 'nn': 'nno', 'no': 'nor',
    'ny': 'nya', 'oc': 'oci', 'pa': 'pan', 'pl': 'pol', 'ps': 'pus', 'pt': 'por', 'qu': 'que',
    'ro': 'ron', 'ru': 'rus', 'rw': 'kin', 'sd': 'snd', 'si': 'sin', 'sk': 'slk', 'sl': 'slv',
    'sm': 'smo', 'sn': 'sna', 'so': 'som', 'sq': 'sqi', 'sr': 'srp', 'st': 'sot', 'sv': 'swe',
    'sw': 'swa', 'ta': 'tam', 'te': 'tel', 'tg': 'tgk', 'th': 'tha', 'tk': 'tuk', 'tl': 'tgl',
    'tr': 'tur', 'tt': 'tat', 'ug': 'uig', 'uk': 'ukr', 'ur': 'urd', 'uz': 'uzb', 'vi': 'vie',
    'wo': 'wol', 'xh': 'xho', 'yo': 'yor', 'zh': 'zho', 'zu': 'zul', 'or': 'ori', 'ku': 'kur',
    'ti': 'tir', 'om': 'orm', 'sa': 'san', 'ak': 'aka', 'ba': 'bak', 'bm': 'bam', 'dz': 'dzo',
    'ee': 'ewe', 'ff': 'ful', 'kg': 'kon', 'ki': 'kik', 'kr': 'kau', 'ks': 'kas', 'lg': 'lug',
    'li': 'lim', 'rn': 'run', 'sc': 'srd', 'sg': 'sag', 'ss': 'ssw', 'su': 'sun', 'tn': 'tsn',
    'ts': 'tso', 'tw': 'twi', 'yi': 'yid',
}
#: An individual language's ISO 639-3 code -> the two-letter key of its
#: macrolanguage, for the three macrolanguages whose NLLB code is the
#: macrolanguage's own (``zho_Hans``, ``est_Latn``, ``grn_Latn``). Each is the
#: code Glottolog, and so the app's language list, gives the language:
#: Mandarin Chinese, Estonian, Paraguayan Guarani.
MEMBERS = {'cmn': 'zh', 'ekk': 'et', 'gug': 'gn'}
#: (primary subtag, script subtag) -> NLLB code, where NLLB has another
#: script for the language than the table's. A tag with no script reads as
#: the table's one: simplified Chinese, and Acehnese, Banjar, Central Kanuri
#: and Tamasheq in the Latin script, Kashmiri in the Arabic script,
#: Serbo-Croatian in the Latin script (Croatian).
SCRIPTS = {('zh', 'Hant'): 'zho_Hant', ('ace', 'Arab'): 'ace_Arab', ('bjn', 'Arab'): 'bjn_Arab',
           ('kr', 'Arab'): 'knc_Arab', ('ks', 'Deva'): 'kas_Deva', ('taq', 'Tfng'): 'taq_Tfng',
           ('hbs', 'Cyrl'): 'srp_Cyrl'}
#: (the tag's own language subtag, script subtag) -> NLLB code: Kurdish and
#: Azerbaijani in the Arabic script are the members NLLB has written so,
#: Central Kurdish and South Azerbaijani. Only for the macrolanguage's own
#: code, never a member's (``kmr-Arab`` is Northern Kurdish, not Central).
MACRO_SCRIPTS = {('ku', 'Arab'): 'ckb_Arab', ('kur', 'Arab'): 'ckb_Arab',
                 ('az', 'Arab'): 'azb_Arab', ('aze', 'Arab'): 'azb_Arab'}
#: Chinese with one of these regions and no script is in traditional
#: characters (the likely-subtags rule of Unicode CLDR).
TRADITIONAL_REGIONS = {'TW', 'HK', 'MO'}

NO_LANGUAGE = 'no-language'


def parse_tag(tag: str):
    """-> (language, script or None, region or None) of a BCP 47 tag. An
    extended language subtag is the language: ``zh-yue`` is Cantonese
    (``yue``), never Chinese at large."""
    parts = [p for p in str(tag).replace('_', '-').split('-') if p]
    if not parts:
        return None, None, None
    script = region = None
    if len(parts) > 1 and len(parts[1]) == 3 and parts[1].isalpha():
        parts = parts[1:]
    for p in parts[1:]:
        if len(p) == 4 and p.isalpha() and script is None and region is None:
            script = p.title()
        elif (len(p) == 2 and p.isalpha()) or (len(p) == 3 and p.isdigit()):
            region = region or p.upper()
    return parts[0].lower(), script, region


def table_key(lang: Optional[str]) -> Optional[str]:
    """The key of LANGUAGES a language subtag reads as, or None. The fixed
    rule for a three-letter code, in order: a key of LANGUAGES itself
    (``ceb``), else the ISO 639-3 code of a two-letter key in ISO639_3
    (``eng`` reads as ``en``, the macrolanguage ``ara`` as ``ar``), else the
    language part of an NLLB code in LANGUAGES (``arb`` and ``pes``, the
    individual languages NLLB has for ``ar`` and ``fa``), read as the first
    key that maps to it, else a key of MEMBERS (``cmn`` reads as ``zh``).
    Nothing else, and never a guess from the data."""
    if not lang:
        return None
    if lang in LANGUAGES:
        return lang
    for key, code in ISO639_3.items():
        if code == lang:
            return key
    for key, code in LANGUAGES.items():
        if code.split('_')[0] == lang:
            return key
    return MEMBERS.get(lang)


def nllb_code(tag: Optional[str]) -> Optional[str]:
    """The NLLB code of a language tag (an ISO 639-3 or 639-1 code, with a
    script or region or without), or None when the tables lack it."""
    if not tag:
        return None
    subtag, script, region = parse_tag(tag)
    if (subtag, script) in MACRO_SCRIPTS:
        return MACRO_SCRIPTS[(subtag, script)]
    lang = table_key(subtag)
    code = LANGUAGES.get(lang)
    if code is None:
        return None
    if script is None and lang == 'zh' and region in TRADITIONAL_REGIONS:
        script = 'Hant'
    if script is None or code.endswith('_' + script):
        return code
    return SCRIPTS.get((lang, script))


def target_code(tag: str) -> str:
    """The code a field whose confirmed language is ``tag`` translates into:
    its NLLB code, else the stand-in ``UNSEEN_LANGUAGE``."""
    return nllb_code(tag) or UNSEEN_LANGUAGE


def missing_base_files(folder: Path) -> List[str]:
    """The files the base model's folder lacks."""
    folder = Path(folder)
    missing = [f for f in BASE_FILES if not (folder / f).is_file()]
    if not any((folder / f).is_file() for f in WEIGHT_FILES):
        missing.append(' or '.join(WEIGHT_FILES))
    return missing


def tokenizer_codes(folder: Path) -> set:
    """The special tokens of a tokenizer.json (NLLB's language codes are among them)."""
    try:
        data = json.loads((Path(folder) / 'tokenizer.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return set()
    return {t.get('content') for t in data.get('added_tokens') or [] if isinstance(t, dict)}


def base_digest(folder: Path) -> Optional[str]:
    """The first 16 hex digits of the SHA-256 of the base model's config and
    tokenizer, to tell which download a model started from. None when missing."""
    h = hashlib.sha256()
    try:
        for f in BASE_FILES:
            h.update((Path(folder) / f).read_bytes())
    except OSError:
        return None
    return h.hexdigest()[:16]


def missing_libraries() -> List[str]:
    return [m for m in LIBRARIES if importlib.util.find_spec(m) is None]


def base_mismatch(manifest: dict, folder: Path) -> Optional[str]:
    """Why a model cannot load on the base model in ``folder``, or None."""
    if manifest.get('base_model') != BASE_MODEL:
        return f'This model was trained on {manifest.get("base_model")}, not {BASE_MODEL}.'
    have = base_digest(folder)
    if have is None:
        return base_model.Missing(f'This model needs its base model, {BASE_MODEL}, in {folder}, and it is not there.')
    if have != manifest.get('base_digest'):
        return (f'This model was trained on another copy of {BASE_MODEL} than the one in {folder} '
                f'(digest {manifest.get("base_digest")}, here {have}). Train it again.')
    return None


def warmup_factor(step: int, warmup_steps: int) -> float:
    """The share of the learning rate at optimizer step ``step`` (from 0):
    rising in a straight line to the whole over ``warmup_steps``."""
    if warmup_steps <= 0:
        return 1.0
    return min(1.0, (step + 1) / warmup_steps)


def within_limits(examples: List[dict], source_length: Callable[[str], int],
                  target_length: Callable[[str], int]) -> Tuple[List[dict], int]:
    """-> (the examples the model can read and write whole, how many are
    not). An example is left out when its longest input (its words with its
    gloss line, when it has one) has more tokens than ``max_source_tokens``,
    or its translation more than ``max_target_tokens``: a model never learns
    from a cut sentence, nor learns to stop early. The lengths are the
    tokenizer's, special tokens included."""
    s = settings.current().nllb
    kept = [e for e in examples
            if source_length(tr.source_text(e['words'], e.get('glosses'))) <= s.max_source_tokens
            and target_length(e['translation']) <= s.max_target_tokens]
    return kept, len(examples) - len(kept)


def readable(lengths: List[int]) -> List[int]:
    """The indices of the sources whose token count is within
    ``max_source_tokens``: the others are not translated at all, since the
    model would read only their start."""
    limit = settings.current().nllb.max_source_tokens
    return [i for i, n in enumerate(lengths) if n <= limit]


def ended(row: List[int], eos_id: int) -> bool:
    """Whether a generated sequence ends of itself, with the end-of-sentence
    token after the first position (NLLB's decoder starts on that same
    token). One that does not was cut at ``max_target_tokens``."""
    return eos_id in row[1:]


def trained_counts(trn: List[dict], cal: List[dict], too_long: int) -> dict:
    """The recipe's counts of what a training used, by their recipe keys,
    after the sentences too long for the model were left out."""
    return {'trainSentences': len(trn), 'calibrationSentences': len(cal),
            'trainingPairs': len(tr.training_pairs(trn)), 'sentencesTooLong': too_long}


def manifest_of(*, language: str, target: str, base: Optional[str], gloss_field_id,
                best_epoch, calibration_chrf, epochs, device: str, trained: Optional[dict] = None) -> dict:
    """What a model folder records of itself (``MANIFEST``). ``trained``:
    the counts the training used (``trained_counts``)."""
    s = settings.current().nllb
    return {'base_model': BASE_MODEL, 'base_digest': base, 'language': language,
            'target': target, 'source': SOURCE_LANGUAGE, 'gloss_field_id': gloss_field_id,
            'best_epoch': best_epoch, 'calibration_chrf': calibration_chrf, 'device': device, 'epochs': epochs,
            'lora': {'rank': s.lora_rank, 'alpha': s.lora_alpha, 'dropout': s.lora_dropout,
                     'target_modules': list(s.lora_target_modules)},
            'trained': trained or {}}


#: Recorded with every run and declared by every channel.
VERSION = f'nllb+{code_digest(__file__, tr.__file__)}'


class NllbModel:
    """A fine-tuned model, loaded: the model, its tokenizer, its manifest and its device."""

    def __init__(self, model, tokenizer, manifest: dict, device: str):
        self.model = model
        self.tokenizer = tokenizer
        self.manifest = manifest
        self.device = device


class PeftBackend:
    """``AdapterHost``'s library calls, with peft and transformers."""

    def __init__(self, plugin: 'NllbPlugin'):
        self.plugin = plugin

    def open_base(self):
        # The target language is chosen per translation (forced_bos_token_id),
        # so one tokenizer serves every adapter.
        model, tokenizer = self.plugin._open(self.plugin.base_folder, SOURCE_LANGUAGE)
        model.to(self.plugin._device_name())
        return model, tokenizer

    def first_adapter(self, base, path, name):
        from peft import PeftModel
        return PeftModel.from_pretrained(base, str(path), adapter_name=name)

    def load_adapter(self, model, path, name):
        model.load_adapter(str(path), adapter_name=name)

    def set_adapter(self, model, name):
        model.set_adapter(name)

    def delete_adapter(self, model, name):
        model.delete_adapter(name)


class NllbAdapter:
    """A model as ``serve`` holds it: an adapter on the process's base model.
    It counts as nothing in the model cache, and its base once
    (``ModelCache``). Dropping it detaches the adapter."""
    cache_weight = 0

    def __init__(self, host: AdapterHost, name: str, manifest: dict, device: str):
        self.shares = host
        self.name = name
        self.manifest = manifest
        self.device = device

    def close(self) -> None:
        self.shares.detach(self.name)


class NllbPlugin:
    name = 'nllb'
    task = TRANSLATION
    examples_version = '1'
    training_version = '1'
    display_name = 'NLLB'
    # The archival publication, never the preprint.
    about = {'name': 'NLLB',
             'description': 'Fine-tunes Meta\'s NLLB-200 translation model (the distilled 600M version) on '
                            'the project\'s translations. It reads each sentence\'s words, and its glosses '
                            'when it has any.',
             'citation': 'NLLB Team. 2024. Scaling neural machine translation to 200 languages. '
                         'Nature 630, 841 to 846.',
             'url': 'https://www.nature.com/articles/s41586-024-07335-5'}
    tasks = [TASKS.TRANSLATE]
    version = VERSION

    def __init__(self, home=None, device: Optional[str] = None):
        self.home = Path(home).expanduser() if home else DEFAULT_HOME
        self.device = device
        #: The base model and adapters ``serve`` translates with, made at its first load.
        self._adapters: Optional[AdapterHost] = None

    @classmethod
    def add_arguments(cls, parser) -> None:
        g = parser.add_argument_group('NLLB plug-in')
        g.add_argument('--nllb-device', default=None,
                       help='Where NLLB trains and translates: cpu, cuda or cuda:N (default: cuda when a GPU '
                            'is visible, else cpu)')

    @classmethod
    def from_args(cls, args) -> 'NllbPlugin':
        return cls(getattr(args, 'home', None), getattr(args, 'nllb_device', None))

    @property
    def base_folder(self) -> Path:
        return self.home / BASE_FOLDER

    # --- checks -------------------------------------------------------------------

    def check_installed(self) -> None:
        missing = missing_libraries()
        if missing:
            raise SystemExit(f'NLLB needs torch, transformers and peft, which this Python lacks ({", ".join(missing)}). '
                             'Run plaid-models with a Python that has them, such as the one CWoMP runs under.')

    def preflight(self) -> None:
        try:
            require_named_gpu('--nllb-device', self.device)
        except RuntimeError as e:
            raise SystemExit(str(e)) from None
        if missing_base_files(self.base_folder):
            base_model.download(BASE_MODEL, self.base_folder, LICENCE)
        missing = missing_base_files(self.base_folder)
        if missing:
            raise SystemExit(f'NLLB\'s base model is not in {self.base_folder} (missing: {", ".join(missing)}).')
        codes = tokenizer_codes(self.base_folder)
        for code in (SOURCE_LANGUAGE, UNSEEN_LANGUAGE):
            if code not in codes:
                raise SystemExit(f'{self.base_folder}/tokenizer.json has no language code {code}: '
                                 f'it is not {BASE_MODEL}\'s tokenizer.')

    def language_problem(self, tag: Optional[str]) -> Optional[str]:
        """Only a field with no language: every language trains."""
        return None if tag else NO_LANGUAGE

    def language_code(self, tag: str) -> str:
        return target_code(tag)

    def knows_language(self, tag: str) -> bool:
        """Whether the base model has a code of its own for ``tag``."""
        return nllb_code(tag) is not None

    def can_train(self, examples) -> bool:
        """At least two sentences: one to train on and one to calibrate on."""
        return len(list(examples)) >= 2

    # --- data -----------------------------------------------------------------------

    def parameters(self) -> List[dict]:
        return tr.parameters(glosses=True)

    def examples(self, doc, ctx) -> List[dict]:
        return tr.translation_examples(doc, ctx)

    def _device_name(self) -> str:
        """Where NLLB runs: --nllb-device, else cuda when a GPU is visible,
        else cpu. The recipe records it and training and loading use it."""
        if self.device:
            return self.device
        require_named_gpu('--nllb-device', self.device)
        return 'cuda' if visible_gpu_count() > 0 else 'cpu'

    def recipe(self, examples, language) -> List[tuple]:
        s = settings.current().nllb
        trn, cal = calibration_split(list(examples), s.calibration_share, CALIBRATION_SALT)
        rows = [('model', 'baseModel', BASE_MODEL),
                ('model', 'baseModelDigest', base_digest(self.base_folder)),
                ('model', 'language', language),
                ('model', 'targetLanguageCode', target_code(language)),
                ('model', 'sourceLanguageCode', SOURCE_LANGUAGE),
                ('model', 'trainSentences', len(trn)),
                ('model', 'calibrationSentences', len(cal)),
                ('model', 'calibrationSalt', CALIBRATION_SALT),
                ('model', 'trainingPairs', len(tr.training_pairs(trn))),
                ('model', 'glossSeparator', tr.GLOSS_SEPARATOR),
                ('training', 'learningRate', s.learning_rate),
                ('training', 'warmupEpochs', s.warmup_epochs),
                ('training', 'optimizer', 'AdamW'),
                ('training', 'gradientClipping', 1.0),
                ('training', 'seed', 0),
                ('training', 'bestEpochBy', 'calibration chrF'),
                ('environment', 'device', self._device_name()),
                ('lora', 'rank', s.lora_rank), ('lora', 'alpha', s.lora_alpha),
                ('lora', 'dropout', s.lora_dropout), ('lora', 'targetModules', ','.join(s.lora_target_modules))]
        rows += [('libraries', name, library_version(name))
                 for name in ('torch', 'transformers', 'tokenizers', 'peft', 'huggingface-hub')]
        return rows

    # --- the model ----------------------------------------------------------------------

    def _open(self, folder: Path, target: str):
        """The base model and its tokenizer, from ``folder``."""
        from transformers import AutoModelForSeq2SeqLM, AutoTokenizer
        tokenizer = AutoTokenizer.from_pretrained(str(folder), src_lang=SOURCE_LANGUAGE,
                                                  tgt_lang=target, use_fast=True, local_files_only=True)
        model = AutoModelForSeq2SeqLM.from_pretrained(str(folder), local_files_only=True)
        return model, tokenizer

    @staticmethod
    def _translate(model, tokenizer, sources: List[str], target: str, device: str) -> List[Optional[str]]:
        """Each source's translation, or None for one too long for the model
        to read whole (``readable``) or to write whole (``ended``): a cut
        translation is never given as if it were whole."""
        if not sources:
            return []
        import torch
        s = settings.current().nllb
        out: List[Optional[str]] = [None] * len(sources)
        todo = readable([len(ids) for ids in tokenizer(list(sources))['input_ids']])
        model.eval()
        with torch.no_grad():
            for start in range(0, len(todo), s.batch_size):
                chunk = todo[start:start + s.batch_size]
                enc = tokenizer([sources[i] for i in chunk], return_tensors='pt', padding=True).to(device)
                made = model.generate(**enc, forced_bos_token_id=tokenizer.convert_tokens_to_ids(target),
                                      num_beams=s.num_beams, max_new_tokens=s.max_target_tokens)
                for i, row in zip(chunk, made.tolist()):
                    if ended(row, tokenizer.eos_token_id):
                        out[i] = tokenizer.decode(row, skip_special_tokens=True).strip()
        return out

    def train(self, examples, workdir: Path, ctx, log) -> Path:
        import torch
        s = settings.current().nllb
        if not ctx.language:
            raise RuntimeError('The translation field has no language.')
        target = target_code(ctx.language)
        trn, cal = calibration_split(list(examples), s.calibration_share, CALIBRATION_SALT)
        device = self._device_name()
        torch.manual_seed(0)
        rng = random.Random(0)
        model, tokenizer = self._open(self.base_folder, target)
        if target not in tokenizer_codes(self.base_folder):
            raise RuntimeError(f'The base tokenizer has no language code {target}.')

        def source_length(text):
            return len(tokenizer(text)['input_ids'])

        def target_length(text):
            return len(tokenizer(text_target=text)['input_ids'])
        trn, long_trn = within_limits(trn, source_length, target_length)
        cal, long_cal = within_limits(cal, source_length, target_length)
        too_long = long_trn + long_cal
        if too_long:
            log(f'{too_long} sentences are too long for the model ({s.max_source_tokens} tokens in, '
                f'{s.max_target_tokens} out), and are left out.')
        if not trn:
            raise RuntimeError('Every sentence to train on is too long for the model.')
        if not cal:
            raise RuntimeError('Every sentence set aside to choose the best epoch is too long for the model.')
        pairs = tr.training_pairs(trn)
        log(f'{len(trn)} sentences to train on ({len(pairs)} pairs), {len(cal)} set aside for calibration. '
            f'Into {target}, on {device}.')
        from peft import LoraConfig, TaskType, get_peft_model
        model = get_peft_model(model, LoraConfig(
            task_type=TaskType.SEQ_2_SEQ_LM, r=s.lora_rank, lora_alpha=s.lora_alpha,
            lora_dropout=s.lora_dropout, target_modules=list(s.lora_target_modules)))
        model.to(device)
        trained = [p for p in model.parameters() if p.requires_grad]
        optimizer = torch.optim.AdamW(trained, lr=s.learning_rate)
        steps_per_epoch = -(-len(pairs) // s.batch_size)
        warmup = round(s.warmup_epochs * steps_per_epoch)
        scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lambda step: warmup_factor(step, warmup))
        bf16 = device.startswith('cuda') and torch.cuda.is_bf16_supported()
        cal_sources = [tr.source_text(e['words'], e.get('glosses')) for e in cal]
        cal_refs = [[e['translation']] for e in cal]
        best, best_epoch, best_state, waited, epochs = -1.0, None, None, 0, []
        loss = enc = labels = None
        for epoch in range(1, s.epochs + 1):
            model.train()
            rng.shuffle(pairs)
            loss_sum = 0.0
            for start in range(0, len(pairs), s.batch_size):
                batch = pairs[start:start + s.batch_size]
                # Every pair is within the limits (within_limits): nothing is cut.
                enc = tokenizer([p[0] for p in batch], return_tensors='pt', padding=True).to(device)
                labels = tokenizer(text_target=[p[1] for p in batch], return_tensors='pt', padding=True)['input_ids']
                labels[labels == tokenizer.pad_token_id] = -100
                with torch.autocast('cuda', dtype=torch.bfloat16, enabled=bf16):
                    loss = model(**enc, labels=labels.to(device)).loss
                loss.backward()
                torch.nn.utils.clip_grad_norm_(trained, 1.0)
                optimizer.step()
                scheduler.step()
                optimizer.zero_grad()
                loss_sum += loss.item() * len(batch)
            made = [t or '' for t in self._translate(model, tokenizer, cal_sources, target, device)]
            chrf = corpus_chrf(made, cal_refs) or 0.0
            epochs.append({'epoch': epoch, 'loss': loss_sum / max(1, len(pairs)), 'calibrationChrf': chrf})
            log(f'Epoch {epoch}: loss {epochs[-1]["loss"]:.4f}, calibration chrF {chrf:.2f}.')
            if chrf > best:
                # The adapter's weights only, copied to the CPU.
                best, best_epoch, waited = chrf, epoch, 0
                best_state = {k: v.detach().to('cpu', copy=True)
                              for k, v in model.named_parameters() if v.requires_grad}
            else:
                waited += 1
                if waited >= s.patience:
                    log(f'No better calibration chrF in {waited} epochs: stopped.')
                    break
        staged = Path(workdir) / 'model'
        with torch.no_grad():
            named = dict(model.named_parameters())
            for k, v in best_state.items():
                named[k].copy_(v)
        # The adapter alone. The tokenizer is the base model's.
        model.save_pretrained(str(staged))
        g = tr.gloss_field_of(ctx.shape)
        (staged / MANIFEST).write_text(json.dumps(manifest_of(
            language=ctx.language, target=target, base=base_digest(self.base_folder),
            gloss_field_id=g.id if g else None, best_epoch=best_epoch, calibration_chrf=best, epochs=epochs,
            device=device, trained=trained_counts(trn, cal, too_long)), indent=1), encoding='utf-8')
        log(f'Kept epoch {best_epoch}, calibration chrF {best:.2f}.')
        del loss, enc, labels, model, optimizer, scheduler, trained, best_state, named
        gc.collect()
        if device.startswith('cuda'):
            torch.cuda.empty_cache()
        return staged

    @staticmethod
    def trained_recipe(artifact: Path) -> List[tuple]:
        """The recipe rows of what the training in ``artifact`` used, in place
        of the counts ``recipe`` gave before the sentences too long for the
        model were left out."""
        manifest = json.loads((Path(artifact) / MANIFEST).read_text(encoding='utf-8'))
        return [('model', k, v) for k, v in (manifest.get('trained') or {}).items()]

    def _manifest(self, artifact: Path) -> dict:
        """The model's manifest, after the refusal of another base model."""
        manifest = json.loads((Path(artifact) / MANIFEST).read_text(encoding='utf-8'))
        problem = base_mismatch(manifest, self.base_folder)
        if problem:
            raise base_model.refuse_other_base('NLLB', problem)
        return manifest

    def load(self, artifact: Path) -> NllbModel:
        """A model of its own, the adapter merged into a copy of the base: for
        the trainer's scoring."""
        artifact = Path(artifact)
        manifest = self._manifest(artifact)
        from peft import PeftModel
        base, tokenizer = self._open(self.base_folder, manifest['target'])
        # Merged into the base weights: as fast to translate with as the base model.
        model = PeftModel.from_pretrained(base, str(artifact)).merge_and_unload()
        device = self._device_name()
        model.to(device)
        return NllbModel(model, tokenizer, manifest, device)

    def load_for_serving(self, artifact: Path, key: str) -> NllbAdapter:
        """The model as ``serve`` holds it: its adapter attached to the
        process's one base model, under the name of its run."""
        manifest = self._manifest(artifact)
        if self._adapters is None:
            self._adapters = AdapterHost(PeftBackend(self))
        # A name of its own per load: the cache closes a dropped copy after
        # it lets go of its lock, and that late close must not detach a copy
        # of the same run a request loaded meanwhile.
        name = adapter_name(f'{key}-{next(_LOADS)}')
        self._adapters.attach(name, Path(artifact))
        return NllbAdapter(self._adapters, name, manifest, self._device_name())

    def predict(self, model, inputs) -> List[Optional[str]]:
        sources = [tr.source_text(words, glosses) for words, glosses in inputs]
        target = model.manifest['target']
        if isinstance(model, NllbAdapter):
            return model.shares.run(model.name, lambda m, tok: self._translate(m, tok, sources, target, model.device))
        return self._translate(model.model, model.tokenizer, sources, target, model.device)

    def score(self, artifact: Path, examples, log) -> dict:
        model = self.load(artifact)
        examples = list(examples)
        return tr.score(examples, self.predict(model, tr.inputs_of(examples)))

    def handle(self, model: NllbModel, request_data, response_helper, ctx) -> None:
        tr.translate_request(ctx.client, ctx, request_data, response_helper,
                             predict=lambda inputs: self.predict(model, inputs), version=self.version,
                             model=f'{BASE_MODEL} fine-tuned ({self.version})', label='NLLB translation',
                             gloss_field_id=model.manifest.get('gloss_field_id'))
