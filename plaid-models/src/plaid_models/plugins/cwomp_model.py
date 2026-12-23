"""CWoMP's model code, as the CWoMP plug-in (``cwomp.py``) trains, scores,
loads and serves it.

CWoMP (Alper, Rice, Shandilya, Palmer and Levin, EMNLP 2026,
https://cwomp.github.io) proposes a morpheme segmentation and morpheme
glosses for the words of a document, trained on the project's own analyses.
A dual encoder (LaBSE, trained contrastively, here through a LoRA adapter)
puts each word in its sentence
and each (form, gloss) morpheme of a lexicon in one space, and a small
decoder spells a word's analysis by picking lexicon entries one at a time.
It never invents a morpheme: everything it writes is an entry it was trained
on or one the project has confirmed since, which a request adds to the
lexicon without retraining (the paper's mutable lexicon).

Training runs CWoMP's own scripts (the paper's settings) on the sentences
whose words a person analyzed or verified completely, then fits one
temperature on a calibration set carved out of the train side, so that the
probabilities it writes are calibrated.

What it writes is what every analyze service writes (the morpheme chain, a
gloss span per morpheme, all stamped machine-made), through
``plaid_client.workflows.igt.write_analyses``, plus ``provProb`` on each
morpheme and its gloss: the decoder's calibrated probability for that entry
given the ones before it. A model whose calibration set was too small writes
no ``provProb``.

It also links each morpheme it writes to the vocab item people linked that
entry to, when they always linked it to the same one (``Confirmed``). An
entry is a form with its gloss, so the link names the sense, where the
built-in link step can only go by the form. Entries people never linked, or
linked to different items, get no link, and Auto-analyze's link step handles
them. It never creates an item.

Beyond the paper: CWoMP's code reads ``=`` as ``-`` and drops it, so clitics
lose their side. Here a clitic's form carries a mark the code does not split
on (U+207C) in training and in the lexicon, so a proclitic, an enclitic and
an affix of the same form are different entries, and the boundary comes back
as ``=``. The word is then typed from its ``=`` by the grid's rule, with the
rule's record (R47), as if a person had typed it: a later link to an untyped
entry keeps the clitic's type, and a later edit reads the same one.

The part of CWoMP's own code that this runs (its three training scripts,
the modules they import and the decoder's class) is vendored unmodified in
``cwomp_vendor/`` (see its NOTICE). One thing differs from the paper: the
encoder is trained as a LoRA adapter on LaBSE, by ``cwomp_lora_retrieval.py``
around CWoMP's own script, so a model is about 0.1 GB where every weight
trained made 1.8 GB of encoder alone, at the same accuracy where measured.

Importing this module imports plaid-client only. torch, sentence-transformers
and CWoMP's own code (the ``cwomp`` extra) are imported when a model is
trained or loaded.
"""

import csv
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from collections import Counter
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from plaid_client import service_source
from plaid_client.provenance import (
    prov_state, read_confidence_threshold, HUMAN, PROV_SOURCE_KEY, VERIFIED)
from plaid_client.roles import ROLES, find_by_role
from plaid_client.service import Refusal, machine_detail, service_version
from plaid_client.workflows.igt import (
    derive, project_entry_types, entry_types_of, joined_pieces, morph_type, gloss_of, clitic_types, pieces_said,
)
from plaid_client.workflows.igt.analyze import (AnalysisProgress, begin_analysis, finish_analysis,
                                                read_analysis_request)
from plaid_client.workflows.igt.glossing import is_clitic

from .. import settings
from ..failures import StepFailed
from ..metrics import analysis_scores
from ..reports import join_morphemes
from ..split import hash_fraction
from .base_model import Missing

CWOMP_COMMIT = 'f095281'
LANGUAGE = 'Project'  # the language name CWoMP's scripts are run with
LANGUAGE_CODE = 'prj'
# The calibration set is ``calibration_share`` of the train side, rounded
# up, the sentences lowest in ``calibration_rank``. It and the minimum of
# calibration steps and the epochs are the operator's (``settings``).
CALIBRATION_SALT = 'cwomp-calibration:'
LEXICON_REFRESH_S = 15 * 60
MIN_ALTERNATIVE_PROB = 0.01
#: How much of a training script's output is kept for the reason it failed.
OUTPUT_TAIL_BYTES = 64 * 1024

# Characters CWoMP's code splits a word on, and what they become inside a
# form or gloss so that they stay one piece. A clitic's form carries CLITIC on
# the side of its host.
CLITIC = chr(0x207C)  # superscript equals
# A morpheme in several pieces is learned piece by piece as it is said, each
# piece with the morpheme's gloss and OPEN on each side that faces a gap. No
# form holds this character, so a form's own "_" is never read as a gap.
OPEN = chr(0x2E1A)  # hyphen with diaeresis
INNER = {'-': chr(0x2010), '=': chr(0x2E40), ' ': chr(0x2423)}
OUTER = {v: k for k, v in INNER.items()}


# --- the lexicon's spelling ----------------------------------------------------

# Any other whitespace (a no-break or thin space, a tab) goes to a private-use
# character of its own, which str.split() leaves alone and decoding reverses.
SPACE_BASE = 0xF0000


def encode_piece(s: str) -> str:
    """A form or gloss as one unit CWoMP's code will not split."""
    return ''.join(INNER.get(c) or (chr(SPACE_BASE + ord(c)) if c.isspace() else c) for c in s)


def decode_piece(s: str) -> str:
    return ''.join(OUTER.get(c) or (chr(ord(c) - SPACE_BASE) if SPACE_BASE <= ord(c) < SPACE_BASE + 0x10000
                                    else c) for c in s)


def encode_form(form: str, morph_type: Optional[str]) -> str:
    """A morpheme's form as a lexicon entry: a proclitic marked after, an
    enclitic before, anything else as it is."""
    f = encode_piece(form)
    t = (morph_type or '').lower()
    if is_clitic(t) and 'pro' in t:
        return f + CLITIC
    if is_clitic(t):
        return CLITIC + f
    return f


def decode_form(entry_form: str) -> Tuple[str, Optional[str]]:
    """-> (form, morph type or None)."""
    if is_piece(entry_form):
        return decode_piece(entry_form.strip(OPEN)), None
    if entry_form.endswith(CLITIC) and len(entry_form) > 1:
        return decode_piece(entry_form[:-1]), 'proclitic'
    if entry_form.startswith(CLITIC) and len(entry_form) > 1:
        return decode_piece(entry_form[1:]), 'enclitic'
    return decode_piece(entry_form), None


def is_piece(entry_form: str) -> bool:
    """Whether a lexicon entry is one piece of a morpheme in several."""
    return entry_form.startswith(OPEN) or entry_form.endswith(OPEN)


def decode_pieces(picked: List[Tuple[str, str]]) -> Optional[dict]:
    """The morphemes a word's entries ``(form, gloss)`` make where some are
    pieces of one (``plaid_client.workflows.igt.joined_pieces``: one form, one
    gloss and a gap list), or None for a word with no such entry. A piece the
    model gave no partner is an ordinary morpheme."""
    if not any(is_piece(f) for f, _ in picked):
        return None
    decoded = [decode_form(f) for f, _ in picked]
    # A "_" of a form's own is no gap: it is hidden while the pieces are joined.
    own = chr(0xE000)
    marked = [('_' if f.startswith(OPEN) else '') + d.replace('_', own) + ('_' if f.endswith(OPEN) else '')
              for (f, _), (d, _t) in zip(picked, decoded)]
    glosses = [decode_piece(g) for _, g in picked]
    joiners = joiners_for([t for _, t in decoded])
    a = joined_pieces(marked, glosses, joiners) or {
        'segments': marked, 'glosses': glosses, 'joiners': joiners, 'gaps': [None] * len(marked),
        'at': [[i] for i in range(len(marked))]}
    a['segments'] = [(f if g else f.replace('_', '')).replace(own, '_') for f, g in zip(a['segments'], a['gaps'])]
    return a


def joiners_for(types: List[Optional[str]]) -> List[str]:
    return ['=' if types[i] == 'proclitic' or types[i + 1] == 'enclitic' else '-'
            for i in range(len(types) - 1)]


# --- reading a project's analyses ---------------------------------------------

def igt_layers(project) -> Tuple[str, str, str]:
    """The project's (word, morpheme, sentence) token layer ids."""
    for tl in project.get('text_layers') or []:
        tls = tl.get('token_layers') or []
        w, m, s = (find_by_role(tls, r) for r in (ROLES.WORD, ROLES.MORPHEME, ROLES.SENTENCE))
        if w and m and s:
            return w['id'], m['id'], s['id']
    raise Refusal('This project has no IGT word, morpheme and sentence layers.')


def morph_form(w, m) -> str:
    """A morpheme's form as the IGT app reads it (``morphFormOf``): its
    ``form`` whenever the key is there, even empty, else the word's surface."""
    meta = m.get('metadata') or {}
    return (meta.get('form') or '') if 'form' in meta else w['surface']


def trusted_pieces(w, gloss_layer_id, entry_types=None) -> Optional[List[Tuple[dict, Tuple[str, str]]]]:
    """A word's morphemes as lexicon entries [(morpheme, (form, gloss))] in
    the order they are said, one entry for each piece of a morpheme in several
    (its form marked with OPEN, the morpheme's gloss on each), when a person made
    or verified every piece of its analysis and every morpheme has a form and
    a gloss, else None. A word nobody segmented counts when its one morpheme
    has a person's gloss: the word is then its own form. `entry_types` is
    `project_entry_types`, for the type a linked morpheme goes by."""
    glosses = {}
    for m in w['morphs']:
        meta = m.get('metadata') or {}
        if not m.get('virtual') and prov_state(meta) not in (HUMAN, VERIFIED):
            return None
        sp = gloss_of(w, m, gloss_layer_id)
        if sp is None or prov_state(sp.get('metadata')) not in (HUMAN, VERIFIED):
            return None
        gloss = sp['value'].strip()
        if not gloss or not morph_form(w, m):
            # An empty gloss would leave the word no piece on the gloss line,
            # and every later word of the sentence would align with the
            # wrong one. An empty form, one a person cleared, is no morpheme
            # to learn, and never the whole word.
            return None
        glosses[m['id']] = encode_piece(gloss)
    out = []
    for p in pieces_said(w):
        if not p['text']:
            return None
        if p['gap_before'] or p['gap_after']:
            form = (OPEN if p['gap_before'] else '') + encode_piece(p['text']) + (OPEN if p['gap_after'] else '')
        else:
            form = encode_form(p['text'], morph_type(w, p['m'], entry_types))
        out.append((p['m'], (form, glosses[p['m']['id']])))
    return out or None


def trusted_analysis(w, gloss_layer_id, entry_types=None) -> Optional[List[Tuple[str, str]]]:
    """The entries of :func:`trusted_pieces`."""
    pieces = trusted_pieces(w, gloss_layer_id, entry_types)
    return pieces and [entry for _, entry in pieces]


def person_link(w, m, own_source=None) -> Optional[str]:
    """The vocab item a person linked morpheme `m` to, or None (no link, a
    machine's or a contributor's unreviewed link, or links to two items).
    A confirmed link this service proposed does not count: a person
    confirming a whole word confirms it unread, and counting it would let
    the service's own guesses vote for themselves."""
    items = set()
    for link in w['morph_links'].get(m['id'], []):
        meta = link.get('metadata') or {}
        state = prov_state(meta)
        if state == HUMAN or (state == VERIFIED and meta.get(PROV_SOURCE_KEY) != own_source):
            v = link.get('vocab_item')
            items.add(v.get('id') if isinstance(v, dict) else v)
    items.discard(None)
    return items.pop() if len(items) == 1 else None


class Confirmed:
    """What the project's people have confirmed: every (form, gloss) entry
    of a trusted analysis, and the vocab items they linked each entry's
    morphemes to. A morpheme CWoMP picks is one of these entries, so when
    people always linked it to one item, that item is the link to propose:
    the entry already names the sense, which a link by form alone cannot."""

    def __init__(self, own_source=None, entry_types=None):
        self.own_source = own_source
        #: project_entry_types, for the type a linked morpheme goes by.
        self.entry_types = entry_types or {}
        self.entries = set()
        self.links: Dict[Tuple[str, str], Counter] = {}

    def add_word(self, w, gloss_layer_id) -> None:
        a = trusted_pieces(w, gloss_layer_id, self.entry_types)
        if not a:
            return
        self.entries.update(entry for _, entry in a)
        for m, entry in a:
            item = person_link(w, m, self.own_source)
            if item:
                self.links.setdefault(entry, Counter())[item] += 1

    def merged(self, other: 'Confirmed') -> 'Confirmed':
        out = Confirmed(self.own_source, self.entry_types)
        out.entries = self.entries | other.entries
        for src in (self.links, other.links):
            for entry, c in src.items():
                out.links.setdefault(entry, Counter()).update(c)
        return out

    def keep_items(self, live: set) -> None:
        """Forget links to items that no longer exist."""
        for entry, c in list(self.links.items()):
            kept = Counter({i: n for i, n in c.items() if i in live})
            if kept:
                self.links[entry] = kept
            else:
                del self.links[entry]

    def link_for(self, *entries) -> Optional[str]:
        """The one item people linked a morpheme to, or None when they never
        linked it or linked it to different items. ``entries`` is its one
        entry, or one for each piece of it: the piece ge of ge_en is also one
        of ge_t, so the item is one they linked every piece to."""
        items = set.intersection(*(set(self.links.get(e) or ()) for e in entries))
        return items.pop() if len(items) == 1 else None


def sentence_record(s, gloss_layer_id, entry_types=None) -> Optional[dict]:
    """A sentence as CWoMP training data, when every word is trusted."""
    if not s['words']:
        return None
    words, segs, glosses = [], [], []
    for w in s['words']:
        a = trusted_analysis(w, gloss_layer_id, entry_types)
        if a is None:
            return None
        words.append(encode_piece(w['surface']))
        segs.append('-'.join(f for f, _ in a))
        glosses.append('-'.join(g for _, g in a))
    return {'id': s['id'], 't': ' '.join(words), 'm': ' '.join(segs), 'g': ' '.join(glosses),
            'l': ' '.join((s['translation'] or '').split())}


def calibration_rank(sentence_id: str) -> float:
    """Where a sentence stands for the calibration set: the hash of its id
    with a salt, so that the choice has nothing to do with the held-out
    one (``split.held_out_by_hash``, the same hash unsalted)."""
    return hash_fraction(CALIBRATION_SALT + sentence_id)


def document_records(doc, layers, gloss_field, translation_field, entry_types=None,
                     confirmed: Optional[Confirmed] = None) -> List[dict]:
    """One document's training records (`sentence_record`), and its words
    added to `confirmed` when given. `layers` is `igt_layers`."""
    sentences, gloss_layer_id = derive(doc, *layers, gloss_field=gloss_field,
                                       translation_field=translation_field)
    records = []
    for s in sentences:
        if confirmed is not None:
            for w in s['words']:
                confirmed.add_word(w, gloss_layer_id)
        r = sentence_record(s, gloss_layer_id, entry_types)
        if r:
            records.append(r)
    return records


def read_project(client, project_id, gloss_field, translation_field, log=print, own_source=None):
    """-> (training records, Confirmed) over every document. `own_source` is
    the service's provSource, whose links Confirmed leaves out."""
    project = client.projects.get(project_id)
    layers = igt_layers(project)
    entry_types = project_entry_types(client, project)
    records, confirmed = [], Confirmed(own_source, entry_types)
    docs = client.projects.list_documents(project_id) or []
    for n, d in enumerate(docs):
        log(f'Reading document {n + 1} of {len(docs)}: {d.get("name") or d["id"]}')
        doc = client.documents.get(d['id'], include_body=True)
        records += document_records(doc, layers, gloss_field, translation_field, entry_types, confirmed)
    return records, confirmed


def write_split(path: Path, records: List[dict]) -> None:
    """SIGMORPHON 2023 lines, which CWoMP's DataFile reads."""
    chunks = []
    for r in records:
        lines = [f'\\t {r["t"]}', f'\\m {r["m"]}', f'\\g {r["g"]}']
        if r['l']:
            lines.append(f'\\l {r["l"]}')
        chunks.append('\n'.join(lines))
    path.write_text('\n\n'.join(chunks) + '\n', encoding='utf-8')


# --- the model -----------------------------------------------------------------

def cwomp_src(repo: Path) -> Path:
    src = repo / 'src'
    if not (src / 'models' / 'pointer.py').exists():
        raise RuntimeError(f'No CWoMP code at {repo}: this install of plaid-models lacks its vendored copy.')
    if str(src) not in sys.path:
        sys.path.insert(0, str(src))
    return src


#: The encoder every model's adapter is trained on (the vendored config's
#: ``base_model``), as Hugging Face names it.
BASE_MODEL = 'sentence-transformers/LaBSE'


def labse_folder() -> Optional[Path]:
    """The folder LaBSE is read from: the Hugging Face cache's copy of
    ``BASE_MODEL``, which sentence-transformers loads it from by name, found
    without the network. None when the cache has none."""
    try:
        from huggingface_hub import snapshot_download
        return Path(snapshot_download(repo_id=BASE_MODEL, local_files_only=True))
    except Exception:  # noqa: BLE001 - not cached, or no huggingface_hub: no copy here
        return None


#: The files of LaBSE a load by name reads, each with how its digest reads
#: it: the bytes of the configs, the tokenizer and the vocabulary, and the
#: size of the weights. Only these count, so a library that fetches another
#: file of the repository later (another weight format, a README) changes
#: nothing, and only these are fetched.
LABSE_FILES = (
    ('modules.json', 'bytes'), ('config.json', 'bytes'), ('config_sentence_transformers.json', 'bytes'),
    ('sentence_bert_config.json', 'bytes'), ('tokenizer.json', 'bytes'), ('tokenizer_config.json', 'bytes'),
    ('special_tokens_map.json', 'bytes'), ('vocab.txt', 'bytes'), ('1_Pooling/config.json', 'bytes'),
    ('2_Dense/config.json', 'bytes'), ('model.safetensors', 'size'), ('2_Dense/model.safetensors', 'size'),
)


def fetch_labse() -> Optional[Path]:
    """The files of LaBSE that count (``LABSE_FILES``) fetched into the
    Hugging Face cache, as loading it by name did before a model was checked
    against it: for a first training, or a server that serves a model it did
    not train. None when they cannot be fetched, with the reason in the log."""
    print(f'Downloading the base model {BASE_MODEL} into the Hugging Face cache, once.', flush=True)
    try:
        from huggingface_hub import snapshot_download
        return Path(snapshot_download(repo_id=BASE_MODEL, allow_patterns=[f for f, _ in LABSE_FILES]))
    except Exception as e:  # noqa: BLE001 - whatever stopped it, the model refuses the same way
        print(f'Could not download the base model {BASE_MODEL}: {e}', file=sys.stderr, flush=True)
        return None


def labse_digest(folder: Optional[Path]) -> Optional[str]:
    """The first 16 hex digits of the SHA-256 of a copy of LaBSE's files
    that count (``LABSE_FILES``), each by its path, then its bytes or its
    size. None when there is no copy, or it lacks one of them."""
    if folder is None:
        return None
    h = hashlib.sha256()
    try:
        for name, how in LABSE_FILES:
            f = Path(folder) / name
            h.update(name.encode() + b'\0')
            h.update(f.read_bytes() if how == 'bytes' else str(f.stat().st_size).encode())
            h.update(b'\0')
    except OSError:
        return None
    return h.hexdigest()[:16]


def labse_here(fetch: bool) -> tuple:
    """``(folder, digest)`` of the LaBSE here. ``fetch``: fetch its files
    that count when the cache's copy has no digest, none at all or one that
    lacks a file (``fetch_labse``). Either may be None."""
    folder = labse_folder()
    digest = labse_digest(folder)
    if digest is None and fetch:
        folder = fetch_labse() or folder
        digest = labse_digest(folder)
    return folder, digest


def base_record(fetch: bool = False) -> dict:
    """What a model records of the LaBSE it is trained on. ``fetch``: fetch
    it when the cache has no whole copy (``labse_here``), as a first training must."""
    return {'base_model': BASE_MODEL, 'base_digest': labse_here(fetch)[1]}


#: Why a model cannot load when no whole copy of LaBSE is here or can be fetched, for the log.
LABSE_MISSING = (f'This model needs its base model, {BASE_MODEL}, in the Hugging Face cache. It is not there '
                 'whole and could not be downloaded: run the model server once with network access, or copy '
                 'the cache from a machine that has it.')


def base_mismatch(manifest: dict) -> Optional[str]:
    """Why a model cannot load on the LaBSE here, or None. A model that
    records no digest of its base is one of another base. A copy here with
    no digest is fetched first, as a training does."""
    if manifest.get('base_model') != BASE_MODEL:
        return f'This model was trained on {manifest.get("base_model")}, not {BASE_MODEL}.'
    folder, have = labse_here(fetch=True)
    if have is None:
        return Missing(LABSE_MISSING)
    if have != manifest.get('base_digest'):
        return (f'This model was trained on another copy of {BASE_MODEL} than the one in {folder} '
                f'(digest {manifest.get("base_digest")}, here {have}).')
    return None


class EncoderBackend:
    """``adapters.AdapterHost``'s library calls for CWoMP's encoder. The base
    is LaBSE's transformer as sentence-transformers wraps it, one in a serving
    process while any model is loaded, and an adapter is a model's encoder folder."""

    def __init__(self, device=None):
        #: As ``CwompModel``'s: a torch device name, or None for the GPU when there is one.
        self.device = device

    def open_base(self):
        import torch
        from sentence_transformers import SentenceTransformer
        device = self.device or ('cuda' if torch.cuda.is_available() else 'cpu')
        # The transformer alone: the layers around it are each model's own.
        # From the folder whose digest the models were checked against.
        folder = labse_folder()
        return SentenceTransformer(str(folder) if folder else BASE_MODEL, device=str(device))[0], None

    def first_adapter(self, base, path, name):
        base.auto_model.load_adapter(str(path), adapter_name=name)
        base.auto_model.set_adapter(name)
        return base

    def load_adapter(self, model, path, name):
        # The host chooses the adapter in use. Loading one must not, and
        # transformers puts the new one in use before it reads its weights,
        # so a load that fails there must give the old one back too.
        active = model.auto_model.active_adapters()
        try:
            model.auto_model.load_adapter(str(path), adapter_name=name)
        finally:
            model.auto_model.set_adapter(active)

    def set_adapter(self, model, name):
        model.auto_model.set_adapter(name)

    def delete_adapter(self, model, name):
        model.auto_model.delete_adapter(name)


class SharedEncoder:
    """A model's encoder as ``serve`` holds it: the process's one LaBSE with
    this model's adapter chosen for each call, then the model's own layers
    after the transformer (LaBSE's pooling, its dense layer, which trains with
    the adapter, and the normalization). ``encode`` is
    ``SentenceTransformer.encode``, under the host's lock."""

    def __init__(self, host, name: str, encoder_dir: Path, device):
        from sentence_transformers import SentenceTransformer
        from sentence_transformers.util import import_from_string
        modules = json.loads((Path(encoder_dir) / 'modules.json').read_text(encoding='utf-8'))
        own = [import_from_string(m['type']).load(str(Path(encoder_dir) / m['path'])) for m in modules[1:]]
        self.host = host
        self.name = name
        self.model = SentenceTransformer(modules=[host.model, *own], device=str(device))
        self.model.eval()

    def encode(self, *args, **kwargs):
        return self.host.run(self.name, lambda _base, _tokenizer: self.model.encode(*args, **kwargs))


class CwompModel:
    """One field's trained CWoMP: its encoder, its decoder, the lexicon it
    was trained on, and the temperature that calibrates it."""

    def __init__(self, model_dir: Path, repo: Path, device=None, shared=None):
        """`shared` is ``(host, name)`` for a model whose encoder is an
        adapter on the serving process's one LaBSE (``EncoderBackend``),
        already attached under `name`. Without it the model loads an encoder
        of its own."""
        self.dir = model_dir
        self.manifest = json.loads((model_dir / 'model.json').read_text())
        self.repo = repo
        self.device_name = device
        cwomp_src(repo)
        import torch
        from sentence_transformers import SentenceTransformer
        from models.pointer import PointerNetwork
        self.torch = torch
        self.device = torch.device(device or ('cuda' if torch.cuda.is_available() else 'cpu'))
        settings = self.manifest['settings']
        self.use_spaces = settings['use_spaces']
        self.use_transcript = settings['use_transcript']
        self.use_translation = settings['use_translation']
        encoder_dir = model_dir / self.manifest['encoder']
        if shared is None:
            self.encoder = SentenceTransformer(str(encoder_dir), device=str(self.device))
            self.encoder.eval()
        else:
            host, name = shared
            self.encoder = SharedEncoder(host, name, encoder_dir, self.device)
            #: What the model cache reads: the base it shares, counted once
            #: for all its models, and how the model leaves it.
            self.shares = host
            self.cache_weight = 0
            self.close = lambda: host.detach(name)
        ckpt = torch.load(model_dir / self.manifest['decoder'], map_location=self.device)
        self.decoder = PointerNetwork(
            embedding_dim=ckpt['embedding_dim'], vocab_size=ckpt.get('vocab_size', 0),
            num_blocks=ckpt.get('num_blocks', ckpt.get('num_decoder_blocks', 2)),
            num_heads=ckpt['num_heads'], dim_feedforward=ckpt['dim_feedforward'],
            dropout=ckpt['dropout']).to(self.device)
        self.decoder.load_state_dict(ckpt['model_state_dict'])
        self.decoder.eval()
        with torch.no_grad():
            self.bos = self.encoder.encode('[BOS]', convert_to_tensor=True, show_progress_bar=False)
            self.eos = self.encoder.encode('[EOS]', convert_to_tensor=True, show_progress_bar=False)
        self.temperature = self.manifest.get('temperature')  # None: not calibrated
        self.trained = read_lexicon(model_dir / 'lexicon.csv')
        self._embedded: Dict[Tuple[str, str], object] = {}
        self.lexicon: List[Tuple[str, str]] = []
        self.vocab = None
        self.set_lexicon(set(self.trained))

    def describe(self) -> dict:
        return {'model': f'cwomp@{CWOMP_COMMIT}', 'trainedAt': self.manifest['trained_at']}

    def passage(self, entry: Tuple[str, str]) -> str:
        from retrieval_utils import format_passage
        return format_passage({'morpheme': entry[0], 'gloss': entry[1]}, self.use_spaces)

    def query(self, word: str, transcript: str, translation: str) -> str:
        from retrieval_utils import format_query
        return format_query(word, transcript, translation, self.use_translation,
                            self.use_transcript, self.use_spaces)

    def set_lexicon(self, entries) -> None:
        """The entries the decoder picks from: the trained lexicon plus whatever
        the project has confirmed since. New entries are embedded once, and kept while they stay in it."""
        torch = self.torch
        lexicon = sorted(set(entries) | set(self.trained))
        new = [e for e in lexicon if e not in self._embedded]
        if new:
            with torch.no_grad():
                embs = self.encoder.encode([self.passage(e) for e in new], convert_to_tensor=True,
                                           batch_size=64, show_progress_bar=False)
            for e, v in zip(new, embs):
                self._embedded[e] = v
        # Only this lexicon's embeddings are kept, so a model that serves for
        # weeks holds what it uses now, not every entry it ever saw.
        self._embedded = {e: self._embedded[e] for e in lexicon}
        self.lexicon = lexicon
        self.same_form: Dict[str, List[int]] = {}
        for i, (form, _) in enumerate(lexicon):
            self.same_form.setdefault(form, []).append(i)
        self.vocab = torch.cat([torch.stack([self._embedded[e] for e in lexicon]),
                                self.eos.unsqueeze(0)]).to(self.device)

    def encode_queries(self, queries: List[str]):
        with self.torch.no_grad():
            return self.encoder.encode(queries, convert_to_tensor=True, batch_size=32,
                                       show_progress_bar=False)

    def step_logits(self, query_emb, indices: List[int]):
        """The decoder's logits after BOS and each of `indices`, teacher-forced:
        (len(indices) + 1, vocab)."""
        torch = self.torch
        ar = torch.stack([self.bos] + [self.vocab[i] for i in indices]).unsqueeze(0)
        with torch.no_grad():
            return self.decoder(ar, query_emb.unsqueeze(0), self.vocab)[0]

    def analyze(self, query_emb, max_length=20, num_beams=5):
        """-> [(form entry, gloss entry, probability or None)] for the best beam."""
        return [(d['form'], d['gloss'], d['prob'])
                for d in self.analyze_full(query_emb, max_length, num_beams)]

    def analyze_full(self, query_emb, max_length=20, num_beams=5, max_alternatives=5):
        """-> [{form, gloss, prob, alternatives}] for the best beam, where
        `alternatives` is {gloss entry: probability} over the entries of the
        same form at that step (the chosen one included, at most
        `max_alternatives`), empty when uncalibrated or when no other entry
        shares the form."""
        torch = self.torch
        eos_idx = len(self.lexicon)
        with torch.no_grad():
            beams = self.decoder.generate(vocab_embeddings=self.vocab, word_embedding=query_emb.unsqueeze(0),
                                          bos_embedding=self.bos, eos_idx=eos_idx,
                                          max_length=max_length, num_beams=num_beams)
        best = max(beams, key=lambda b: b[1])[0]
        chosen = [i for i in best if i != eos_idx]
        if not chosen:
            return []
        out = [{'form': self.lexicon[i][0], 'gloss': self.lexicon[i][1], 'prob': None,
                'form_prob': None, 'alternatives': {}} for i in chosen]
        if self.temperature:
            logits = self.step_logits(query_emb, chosen)[:len(chosen)] / self.temperature
            p = torch.softmax(logits, dim=-1)
            for k, i in enumerate(chosen):
                out[k]['prob'] = float(p[k, i])
                same = self.same_form.get(self.lexicon[i][0], [])
                # The form is right whichever of its entries is: their sum.
                out[k]['form_prob'] = min(1.0, float(sum(p[k, j] for j in same))) if same else out[k]['prob']
                if len(same) > 1:
                    ranked = sorted(same, key=lambda j: -float(p[k, j]))[:max_alternatives]
                    out[k]['alternatives'] = {self.lexicon[j][1]: float(p[k, j]) for j in ranked}
        return out


def analysis_of(picked: List[dict], confirmed: 'Confirmed', link_for) -> dict:
    """The analysis to write for one word's picks (``analyze_full``), as
    ``write_analyses`` takes it. Pieces of one morpheme are one morpheme with
    its first piece's gloss and alternatives, and it is as probable as its
    least probable piece. ``link_for(entries, prob)`` is the item for the
    entries of one morpheme, or None."""
    a = decode_pieces([(d['form'], d['gloss']) for d in picked])
    if a is None:
        forms, sides = zip(*(decode_form(d['form']) for d in picked))
        a = {'segments': list(forms), 'glosses': [decode_piece(d['gloss']) for d in picked],
             'joiners': joiners_for(list(sides)), 'gaps': None, 'at': [[i] for i in range(len(picked))]}

    def least(key):
        probs = [[picked[i][key] for i in at] for at in a['at']]
        return [None if None in ps else min(ps) for ps in probs]
    probs, form_probs = least('prob'), least('form_prob')
    said = [[picked[i] for i in at] for at in a.pop('at')]
    return {**a, 'types': clitic_types(a['joiners'], a['segments'], a['gaps']), 'types_from_equals': True,
            'probs': probs, 'form_probs': form_probs,
            'links': [link_for([(d['form'], d['gloss']) for d in ds], prob) for ds, prob in zip(said, probs)],
            'gloss_details': [alternatives_detail(ds[0], confirmed, [d['form'] for d in ds]) for ds in said],
            'surface_mismatch': False, 'degraded': False}


def alternatives_detail(picked: dict, confirmed: 'Confirmed', forms: List[str]) -> Optional[dict]:
    """What a gloss span records of the alternatives the model weighed: the
    convention's `valueProbs` (shown in igt's Alt+Down list), and
    `valueLinks`, one {value, item, prob} per alternative a person linked
    to an item, so that picking one moves the morpheme's link along with
    it. ``forms`` are the forms of the morpheme's entries, one for each piece."""
    # An alternative under 1% is noise in a list a person reads ("model 0%").
    alts = {g: p for g, p in picked['alternatives'].items()
            if p >= MIN_ALTERNATIVE_PROB or g == picked['gloss']}
    if len(alts) < 2:
        return None
    detail = {'valueProbs': {decode_piece(g): round(p, 4) for g, p in alts.items()}}
    links = [{'value': decode_piece(g), 'item': confirmed.link_for(*((f, g) for f in forms)), 'prob': round(p, 4)}
             for g, p in alts.items()]
    links = [x for x in links if x['item']]
    if links:
        detail['valueLinks'] = links
    return detail


def read_lexicon(path: Path) -> List[Tuple[str, str]]:
    with open(path, encoding='utf-8') as f:
        return [(r['morpheme'], r['gloss']) for r in csv.DictReader(f)]


# --- training ------------------------------------------------------------------

def run_step(python, script, overrides, cwd, log, gpus: Optional[str] = None):
    """Run one of CWoMP's scripts. ``gpus``, when given, is its
    ``CUDA_VISIBLE_DEVICES``: the one GPU it may use ('' for none)."""
    cmd = [python, f'src/{script}', *overrides]
    log('$ ' + ' '.join(cmd))
    # Their scripts import each other from src/, which a PYTHONSAFEPATH
    # shell leaves off the path. Everything else is this process's
    # environment, but for the GPU the script may see.
    env = {**os.environ, 'PYTHONPATH': str(Path(cwd) / 'src')}
    if gpus is not None:
        env['CUDA_VISIBLE_DEVICES'] = gpus
    # What it prints goes on to this process's own streams, as it comes, and
    # its end is kept for the reason a failed run records.
    proc = subprocess.Popen(cmd, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    tails = {'out': bytearray(), 'err': bytearray()}

    def forward(pipe, stream, tail):
        out = getattr(stream, 'buffer', None)
        writing = True
        while True:
            chunk = pipe.read1(65536)
            if not chunk:
                break
            if writing:
                # A log that cannot be written (a full disk) stops the copy
                # to it, never the reading: an unread pipe would block the
                # script, and this process with it, for good.
                try:
                    if out is not None:
                        out.write(chunk)
                    else:
                        stream.write(chunk.decode('utf-8', 'replace'))
                    stream.flush()
                except (OSError, ValueError):
                    writing = False
            tail.extend(chunk)
            del tail[:-OUTPUT_TAIL_BYTES]

    threads = [threading.Thread(target=forward, args=(proc.stdout, sys.stdout, tails['out']), daemon=True),
               threading.Thread(target=forward, args=(proc.stderr, sys.stderr, tails['err']), daemon=True)]
    for t in threads:
        t.start()
    try:
        returncode = proc.wait()
    except BaseException:
        # This process stopped (Ctrl+C): the script stops with it, as
        # subprocess.run did, and holds no GPU after the pass.
        proc.kill()
        proc.wait()
        raise
    for t in threads:
        t.join()
    if returncode != 0:
        # Its error output last: a traceback is there, and its line is the reason.
        raise StepFailed(f'{script} failed (exit {returncode}).', returncode,
                         '\n'.join(bytes(tails[k]).decode('utf-8', 'replace') for k in ('out', 'err')))


def calibrate(model: CwompModel, dev_records: List[dict], log) -> dict:
    """Fit one temperature on the calibration sentences' gold analyses (the
    decoder's own lexicon only, as trained), and measure how well the
    probabilities of its predicted analyses match how often they are right,
    before and after."""
    torch = model.torch
    index = {e: i for i, e in enumerate(model.lexicon)}
    eos_idx = len(model.lexicon)
    items = []
    for r in dev_records:
        for word, seg, gloss in zip(r['t'].split(), r['m'].split(), r['g'].split()):
            gold = list(zip(seg.split('-'), gloss.split('-')))
            if all(g in index for g in gold):
                items.append((model.query(word, r['t'], r['l']), [index[g] for g in gold]))
    steps = sum(len(g) + 1 for _, g in items)
    if steps < settings.current().cwomp.minimum_calibration_steps:
        log(f'Only {steps} held-out decisions: too few to calibrate, so the model writes no probabilities.')
        return {'temperature': None, 'held_out_words': len(items), 'held_out_steps': steps}
    embs = model.encode_queries([q for q, _ in items])
    rows, targets = [], []
    for emb, gold in zip(embs, items):
        logits = model.step_logits(emb, gold[1])
        rows.append(logits.float().cpu())
        targets.extend(gold[1] + [eos_idx])
    logits = torch.cat(rows)
    target = torch.tensor(targets)
    log_t = torch.zeros(1, requires_grad=True)
    opt = torch.optim.LBFGS([log_t], lr=0.1, max_iter=200)

    def nll():
        opt.zero_grad()
        loss = torch.nn.functional.cross_entropy(logits / log_t.exp(), target)
        loss.backward()
        return loss
    before = float(torch.nn.functional.cross_entropy(logits, target))
    opt.step(nll)
    temperature = float(log_t.exp())
    after = float(torch.nn.functional.cross_entropy(logits / temperature, target))

    # How the probabilities of PREDICTED morphemes match their accuracy.
    def ece(temp):
        conf, right = [], []
        for emb, (_, gold) in zip(embs, items):
            best = max(model.decoder.generate(
                vocab_embeddings=model.vocab, word_embedding=emb.unsqueeze(0), bos_embedding=model.bos,
                eos_idx=eos_idx, max_length=20, num_beams=5), key=lambda b: b[1])[0]
            chosen = [i for i in best if i != eos_idx]
            if not chosen:
                continue
            p = torch.softmax(model.step_logits(emb, chosen)[:len(chosen)].float() / temp, dim=-1)
            for k, i in enumerate(chosen):
                conf.append(float(p[k, i]))
                right.append(chosen[:k + 1] == gold[:k + 1])
        bins = [[] for _ in range(10)]
        for c, ok in zip(conf, right):
            bins[min(int(c * 10), 9)].append((c, ok))
        total = len(conf) or 1
        return (sum(abs(sum(c for c, _ in b) / len(b) - sum(ok for _, ok in b) / len(b)) * len(b)
                    for b in bins if b) / total,
                sum(right) / total)
    ece_before, accuracy = ece(1.0)
    ece_after, _ = ece(temperature)
    log(f'Temperature {temperature:.3f}: held-out NLL {before:.3f} -> {after:.3f}, '
        f'calibration error {ece_before:.3f} -> {ece_after:.3f}, morpheme accuracy {accuracy:.3f}')
    return {'temperature': temperature, 'held_out_words': len(items), 'held_out_steps': steps,
            'nll_before': before, 'nll_after': after, 'ece_before': ece_before,
            'ece_after': ece_after, 'morpheme_accuracy': accuracy}


def edit_distance(a, b) -> int:
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i]
        for j, y in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x != y)))
        prev = cur
    return prev[-1]


def readable(entries: List[Tuple[str, str]]) -> Tuple[List[str], List[str], dict]:
    """Lexicon entries as a person reads them: (forms, glosses, the report's
    {morphemes, glosses} joined by - and =)."""
    decoded = [decode_form(f) for f, _ in entries]
    forms = [f for f, _ in decoded]
    glosses = [decode_piece(g) for _, g in entries]
    joiners = joiners_for([t for _, t in decoded])

    return forms, glosses, {'morphemes': join_morphemes(forms, joiners),
                            'glosses': join_morphemes(glosses, joiners)}


def held_out_scores(model: CwompModel, dev_records: List[dict]) -> dict:
    """The held-out scores, every word counted (a word whose morphemes the
    lexicon lacks included), with the trained lexicon only, the paper's
    train-lexicon setting. A word is right when its predicted entries are
    its checked ones, both spelled as the lexicon spells them (the entries
    CWoMP's make_lexicons builds are the record's own pieces, unchanged:
    see the tests). ``mer`` is the CWoMP paper's: per sentence, the edit
    distance between the predicted and the gold glosses over the gold
    count, clipped at 1, averaged over sentences. ``gloss_mer`` and the
    segmentation scores are PolyGloss's (``plaid_models.metrics``). A
    sentence whose three lines do not hold one piece per word (it cannot
    happen with ``sentence_record``) counts its words wrong, and takes no part
    in the other scores."""
    mers, words, right = [], 0, 0
    sentences, analyses = [], []
    for r in dev_records:
        tw, sw, gw = r['t'].split(), r['m'].split(), r['g'].split()
        if not len(tw) == len(sw) == len(gw):
            words += len(tw)
            sentences.append({'id': r.get('id'), 'words': [
                {'form': decode_piece(w), 'expected': None, 'predicted': None, 'correct': False} for w in tw]})
            continue
        embs = model.encode_queries([model.query(w, r['t'], r['l']) for w in tw])
        pred, gold = [], []
        row, pairs = [], []
        for form, emb, seg, gloss in zip(tw, embs, sw, gw):
            picked = model.analyze(emb)
            p = [(f, g) for f, g, _ in picked]
            t = list(zip(seg.split('-'), gloss.split('-')))
            words += 1
            right += p == t
            pred += [g for _, g in p]
            gold += [g for _, g in t]
            t_forms, t_glosses, t_text = readable(t)
            p_forms, p_glosses, p_text = readable(p)
            row.append({'form': decode_piece(form), 'expected': t_text, 'predicted': p_text if p else None,
                        'correct': p == t})
            pairs.append({'expected_segments': t_forms, 'expected_glosses': t_glosses,
                          'predicted_segments': p_forms, 'predicted_glosses': p_glosses})
        sentences.append({'id': r.get('id'), 'words': row})
        analyses.append(pairs)
        if gold:
            mers.append(min(1.0, edit_distance(pred, gold) / len(gold)))
    return {'mer': sum(mers) / len(mers) if mers else None,
            'word_accuracy': right / words if words else None, 'words': words, 'correct': right,
            **analysis_scores(analyses), 'sentences': sentences}


def split_records(records: List[dict]) -> Tuple[List[dict], List[dict]]:
    """-> (train, dev): the dev (calibration) set is ``calibration_share``
    of the sentences, rounded up, those lowest in ``calibration_rank``. None
    with fewer than two sentences, and never all of them. Both keep the
    records' order."""
    if len(records) < 2:
        return list(records), []
    share = settings.exact(settings.current().cwomp.calibration_share)
    count = min(len(records) - 1, -(-len(records) * share // 1))
    chosen = {r['id'] for r in sorted(records, key=lambda r: (calibration_rank(r['id']), r['id']))[:count]}
    return ([r for r in records if r['id'] not in chosen], [r for r in records if r['id'] in chosen])


def _entries(record: dict):
    """The (morpheme, gloss) pairs of each word of a record, as CWoMP's
    scripts read them (``parse_morpheme_boundaries``, then ``clean_morpheme``),
    one list per word, None for a word whose two sides do not align."""
    def pieces(word):
        return [p for p in re.split(r'[-=]', word) if p]

    t, m, g = record['t'].split(), record['m'].split(), record['g'].split()
    if not len(t) == len(m) == len(g):
        return []
    out = []
    for seg, gloss in zip(m, g):
        ms, gs = pieces(seg), pieces(gloss)
        if len(ms) != len(gs):
            out.append(None)
            continue
        pairs = [(a.strip().strip('-=').strip(), b.strip().strip('-=').strip()) for a, b in zip(ms, gs)]
        out.append([(a, b) for a, b in pairs if a and b])
    return out


def dev_has_queries(trn: List[dict], dev: List[dict]) -> bool:
    """Whether CWoMP's retrieval training gets a query to evaluate: a dev word
    with one of its (morpheme, gloss) pairs in the lexicon of the train side.
    Without one, its InformationRetrievalEvaluator multiplies an empty query
    matrix at the first epoch's end and the training script crashes."""
    lexicon = {p for r in trn for word in _entries(r) if word for p in word}
    return any(p in lexicon for r in dev for word in _entries(r) if word for p in word)


def validation_records(trn: List[dict], dev: List[dict]) -> List[dict]:
    """The dev sentences as CWoMP's own training reads them for validation
    (``prj-dev``), less every word with no (morpheme, gloss) pair in the
    train side's lexicon. Its pointer validation drops such pairs from the
    gold, so a word with none has an empty gold, an empty guess scores it
    1.0, and the best model by that F1 could be one that predicts nothing.
    Without such words an empty guess scores 0. A sentence left with no
    word goes. Calibration still reads the whole dev set."""
    lexicon = {p for r in trn for word in _entries(r) if word for p in word}
    out = []
    for r in dev:
        entries = _entries(r)
        if not entries:
            continue
        keep = [i for i, word in enumerate(entries) if word and any(p in lexicon for p in word)]
        if not keep:
            continue
        t, m, g = r['t'].split(), r['m'].split(), r['g'].split()
        out.append(dict(r, t=' '.join(t[i] for i in keep), m=' '.join(m[i] for i in keep),
                        g=' '.join(g[i] for i in keep)))
    return out


def training_epochs(train_sentences: int, epochs: Optional[int] = None) -> int:
    """The epochs of each stage: ``--cwomp-epochs`` if given, else the
    settings' (the paper's appendix A.1: 100, and 1000 for a corpus as
    small as Gitksan's 31 sentences)."""
    cs = settings.current().cwomp
    return epochs or (cs.small_corpus_epochs if train_sentences < cs.small_corpus_sentences else cs.epochs)


def retrieval_epochs(train_sentences: int, epochs: Optional[int] = None) -> int:
    """The epochs of the encoder's training: as ``training_epochs``, but a
    corpus that is not small takes the settings' ``retrieval_epochs``."""
    cs = settings.current().cwomp
    return epochs or (cs.small_corpus_epochs if train_sentences < cs.small_corpus_sentences
                      else cs.retrieval_epochs)


#: The learning rate of the encoder's adapter. An adapter's few weights take
#: a higher one than the paper's 2e-5 for the whole encoder.
LORA_LEARNING_RATE = '2e-4'

#: The script ``train_model`` runs for the encoder's stage, and where it is
#: copied from: CWoMP's own ``train_retrieval.py`` with a LoRA adapter.
LORA_SCRIPT = 'lora_retrieval.py'
LORA_SOURCE = Path(__file__).with_name('cwomp_lora_retrieval.py')

#: The Hydra configs of CWoMP's three stages, in the vendored copy.
STAGES = ('make_lexicons', 'train_retrieval', 'train_pointer')


def stage_overrides(epochs: int, encoder_epochs: Optional[int] = None) -> Dict[str, List[str]]:
    """The Hydra overrides each stage's script is run with, ``key=value``,
    the paper's settings (appendix A.1), with the two batch sizes from the
    settings (the paper's 128 and 32 unless the operator lowered them). The
    encoder's stage trains a LoRA adapter (``cwomp_lora_retrieval.py``), at
    ``LORA_LEARNING_RATE`` in place of the paper's 2e-5 for every weight, with
    the adapter's settings. The pointer stage also gets the trained encoder's
    path."""
    cs = settings.current().cwomp
    return {
        'make_lexicons': [f'language={LANGUAGE}'],
        'train_retrieval': [f'language={LANGUAGE}', f'batch_size={cs.retrieval_batch_size}',
                            f'num_epochs={encoder_epochs or epochs}', f'learning_rate={LORA_LEARNING_RATE}',
                            'warmup_steps=100', f'lora_rank={cs.lora_rank}', f'lora_alpha={cs.lora_alpha}',
                            f'lora_dropout={cs.lora_dropout}'],
        'train_pointer': [f'language={LANGUAGE}', f'batch_size={cs.pointer_batch_size}', f'num_epochs={epochs}',
                          'learning_rate=1e-4'],
    }


#: Config keys that hold a path or a run's own folder: never in a recipe.
PATH_KEYS = {'output_dir', 'retrieval_model_path'}


def resolved_stage_config(repo: Path, stage: str, overrides: List[str]) -> Dict[str, object]:
    """A stage's config as Hydra resolves it here: the vendored YAML with
    the overrides applied (the configs have no defaults list or
    interpolation), less the path keys and the ones still unset."""
    import yaml
    config = yaml.safe_load((Path(repo) / 'config' / 'hydra' / f'{stage}.yaml').read_text(encoding='utf-8')) or {}
    for o in overrides:
        key, _, value = o.partition('=')
        config[key] = yaml.safe_load(value)

    def number(v):  # PyYAML reads 2e-5 as text, where Hydra reads a float
        if isinstance(v, str) and re.fullmatch(r'[-+]?\d+(\.\d*)?[eE][-+]?\d+', v):
            return float(v)
        return v
    return {k: number(v) for k, v in config.items() if k not in PATH_KEYS and v != '???'}


def train_model(work: Path, staged: Path, trn: List[dict], dev: List[dict], *, repo: Path,
                epochs: Optional[int], device=None, manifest: dict, log=print,
                gpus: Optional[str] = None) -> 'CwompModel':
    """Train CWoMP on `trn` in `work`, leave what serving needs in `staged`,
    and calibrate it on `dev`. `manifest` is the caller's start of
    `model.json` (project and fields), completed here in place and written.
    `device` is the torch device of the calibration in this process, and
    `gpus` the training scripts' ``CUDA_VISIBLE_DEVICES`` (``run_step``).
    Returns the model, loaded from `staged`."""
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)
    shutil.copytree(repo / 'src', work / 'src')
    shutil.copytree(repo / 'config', work / 'config')
    shutil.copy(LORA_SOURCE, work / 'src' / LORA_SCRIPT)
    (work / 'config' / 'languages.json').write_text(
        json.dumps({'language_codes': {LANGUAGE: LANGUAGE_CODE}}), encoding='utf-8')
    data = work / 'data' / 'new_languages' / LANGUAGE / 'parsed'
    data.mkdir(parents=True)
    write_split(data / f'{LANGUAGE_CODE}-train', trn)
    write_split(data / f'{LANGUAGE_CODE}-dev', validation_records(trn, dev))

    # Taken before anything trains, from the copy the scripts then load by
    # name: a file a library fetches later counts for nothing (LABSE_FILES).
    base = base_record(fetch=True)
    if base['base_digest'] is None:
        # A model that records no base would be refused at every load.
        raise RuntimeError(f'The base model {BASE_MODEL} is not in the Hugging Face cache and could not be fetched.')
    encoder_epochs = retrieval_epochs(len(trn), epochs)
    epochs = training_epochs(len(trn), epochs)
    steps = stage_overrides(epochs, encoder_epochs)
    python = sys.executable
    run_step(python, 'make_lexicons.py', steps['make_lexicons'], work, log, gpus)
    run_step(python, LORA_SCRIPT, steps['train_retrieval'], work, log, gpus)
    retrieval = work / 'outputs' / 'retrieval' / f'retrieval_{LANGUAGE}'
    encoder = retrieval if (retrieval / 'modules.json').exists() else retrieval / 'final_model'
    run_step(python, 'train_pointer.py', [*steps['train_pointer'], f'retrieval_model_path={encoder}'], work, log,
             gpus)
    # The best model by validation F1, which train_pointer saves only when an
    # epoch scores above 0, else the last epoch's.
    pointer = work / 'outputs' / 'retrieval' / f'pointer_{LANGUAGE}'
    decoder = pointer / 'best_model.pt'
    if not decoder.exists():
        log('No epoch scored above 0 on validation: the last epoch\'s decoder is kept.')
        decoder = pointer / 'final_model.pt'

    # The model directory keeps what serving needs and nothing of the run.
    if staged.exists():
        shutil.rmtree(staged)
    staged.mkdir(parents=True)
    shutil.copytree(encoder, staged / 'encoder', ignore=shutil.ignore_patterns('checkpoints', 'runs', 'eval', 'final_model'))
    shutil.copy(decoder, staged / 'decoder.pt')
    shutil.copy(work / 'outputs' / 'lexicons' / LANGUAGE / 'morpheme_lexicon_train.csv', staged / 'lexicon.csv')
    manifest.update({
        **base,
        'cwomp_commit': CWOMP_COMMIT,
        'trained_at': dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds'),
        'encoder': 'encoder', 'decoder': 'decoder.pt',
        'sentences': {'train': len(trn), 'held_out': len(dev)}, 'epochs': epochs,
        'settings': {'use_spaces': True, 'use_transcript': True, 'use_translation': True},
    })
    (staged / 'model.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
    model = CwompModel(staged, repo, device=device)
    manifest['calibration'] = calibrate(model, dev, log)
    manifest['temperature'] = manifest['calibration']['temperature']
    (staged / 'model.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
    return model


# --- a request -----------------------------------------------------------------

class AnalyzeProgress(AnalysisProgress):
    """The bar's stretch for the model's pass over the words."""

    ANALYZE = (25, 85)


class CwompAnalyzer:
    """Answers analyze requests with a loaded model. The plug-in keeps one,
    and sets ``client`` and ``service_id`` (the channel's, which its writes
    are stamped with) before each request. Between requests it keeps each
    project's confirmed entries for ``LEXICON_REFRESH_S``."""

    def __init__(self):
        self.client = None
        self.service_id = None
        #: What its writes stamp as provDetail.version: plaid-client's
        #: release and the hash of this file (``service_version``).
        self.version = service_version(__file__)
        self.confirmed: Dict[Tuple[str, str, str], Tuple[float, Confirmed]] = {}

    def confirmed_for(self, project_id, gloss_field, translation_field, progress) -> Confirmed:
        """What the project's people have confirmed (entries and their links),
        read again at most every LEXICON_REFRESH_S. The paper's mutable
        lexicon: what a person accepts reaches the next run without
        retraining."""
        key = (project_id, gloss_field, translation_field)
        at, confirmed = self.confirmed.get(key, (None, None))
        if at is None or time.monotonic() - at > LEXICON_REFRESH_S:
            _, confirmed = read_project(self.client, project_id, gloss_field, translation_field,
                                        log=progress, own_source=service_source(self.service_id))
            self.confirmed[key] = (time.monotonic(), confirmed)
        return confirmed

    def live_vocab(self, project) -> Tuple[set, Dict[str, str]]:
        """The ids of every vocab item the project's vocabularies hold now,
        and the type each entry goes by (``entry_types_of``). A link to an
        item deleted or merged away since the confirmed morphemes were read
        would refuse its whole batch, and the morpheme a link writes stores a
        type by its entry's type as it is now."""
        vocabs = [self.client.vocab_layers.get(v['id'], include_items=True)
                  for v in project.get('vocabs') or []]
        return {it['id'] for vl in vocabs for it in vl.get('items') or []}, entry_types_of(vocabs)

    def process(self, model, request_data: dict, response_helper) -> None:
        request = read_analysis_request(self.client, request_data, response_helper)
        if request is None:
            return
        progress = AnalyzeProgress(response_helper)
        project_id = request.project_id
        gloss_field, translation_field = request.gloss_field, request.translation_field

        response_helper.progress(5, 'Reading the project’s confirmed morphemes…')
        project_confirmed = self.confirmed_for(
            project_id, gloss_field, translation_field,
            lambda msg: response_helper.progress(5, msg))
        model.set_lexicon(project_confirmed.entries)

        with begin_analysis(self.client, response_helper, request, fetch_percent=20) as run:
            if run is None:
                return
            sentences, gloss_layer_id = run.sentences, run.gloss_layer_id
            # This document's own confirmed morphemes count at once.
            own = Confirmed(service_source(self.service_id), project_confirmed.entry_types)
            for s in sentences:
                for w in s['words']:
                    own.add_word(w, gloss_layer_id)
            if own.entries - set(model.lexicon):
                model.set_lexicon(set(model.lexicon) | own.entries)
            confirmed = project_confirmed.merged(own)
            project = self.client.projects.get(project_id)
            live, entry_types = self.live_vocab(project)
            confirmed.keep_items(live)
            # A link the model doubts is one more thing to undo: propose none.
            threshold = read_confidence_threshold(project.get('config'))

            def link_for(entries, prob):
                if prob is not None and prob < threshold:
                    return None
                return confirmed.link_for(*entries)

            if not run.choose_targets():
                return
            targets, skipped = run.targets, run.skipped

            jobs = []
            for s, idxs in targets:
                transcript = ' '.join(encode_piece(w['surface']) for w in s['words'])
                translation = ' '.join((s['translation'] or '').split())
                for i in idxs:
                    jobs.append((s, i, model.query(encode_piece(s['words'][i]['surface']), transcript, translation)))
            response_helper.progress(25, f'Analyzing {len(jobs)} words…')
            embs = model.encode_queries([q for _, _, q in jobs])
            plans = []
            for n, ((s, i, _), emb) in enumerate(zip(jobs, embs)):
                if n % 50 == 0:
                    progress.count(AnalyzeProgress.ANALYZE, n, len(jobs), f'Analyzing words ({n}/{len(jobs)})…')
                picked = model.analyze_full(emb)
                w = s['words'][i]
                if not picked:
                    skipped['unaligned'] = skipped.get('unaligned', 0) + 1
                    continue
                # The "=" a clitic's form is spelled with is the boundary,
                # and the "=" rule types the word from it (R47), with its
                # record, as a person typing it gets: a later link to an
                # untyped entry keeps the type, and a later edit reads the
                # same one.
                plans.append({'word': w, 'sentence_id': s['id'],
                              'analysis': analysis_of(picked, confirmed, link_for)})

            stamp_detail = machine_detail(self.version, **model.describe())
            if request.requester is not None:
                stamp_detail = request.requester.detail(stamp_detail)
            finish_analysis(self.client, response_helper, run, plans, service_id=self.service_id,
                            label='CWoMP analysis', stamp_detail=stamp_detail,
                            entry_types=entry_types)
