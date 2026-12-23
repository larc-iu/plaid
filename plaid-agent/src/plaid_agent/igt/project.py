"""The IGT view of a Plaid project, for the assistant's tools.

Loads a project's IGT substrate (baseline text. Sentence, word and morpheme
token layers found by their shared role. Annotation fields by their igt scope;
orthographies. Lexicons) and its documents into small dataclasses, and
renders them as the compact text the model reads.

Addresses are positional, so the model never handles ids: ``s3`` is the third
sentence of a document, ``s3.w2`` its second word, ``s3.w2.m1`` that word's
first morpheme. Tokens the word layer's ``ignoredTokens`` config excludes
(punctuation, typically) are not numbered, matching the editor, which gives
them no annotation cells.
"""

import dataclasses
import re
from dataclasses import dataclass, field

from ..core.guidelines import Guideline, load as load_guidelines
from ..core.limits import MAX_SENTENCES_PER_READ
from ..core.project import declares, find_layer, join_with, value_set_rules, word_ref  # noqa: F401  (re-exported: the tools import it from here)
from ..core.bidi import plain_quote, visible
from ..core.refs import clip, read_ref, same_form
from ..core.provenance import CONTRIBUTED, UNVERIFIED, mark as _mark, review_mark  # noqa: F401
from typing import Any, Callable, Dict, List, Optional, Tuple

from plaid_client import ROLES, find_by_role, read_ignored_tokens
from plaid_client.workflows.messages import setup_incomplete
from plaid_client.workflows.igt.config import (orthography_key, read_igt, read_lexicon_field, read_scope, read_tokenize_new_text,
                                               read_vocab_fields)
from plaid_client.workflows.igt import precedence, read_tagsets, read_tagset_name, vocab_tagset_for, mode_rule, value_lines
# A clitic, as plaid-client-py's glossing reads one (the one Python copy).
from plaid_client.workflows.igt.glossing import is_clitic
from plaid_client.workflows.igt.pieces import join_typed_pieces, layout_pieces, piece_gaps_of, spelled_piece
from plaid_client.workflows.igt.senses import morpheme_morph_type
# Which tokens are left out of annotation is plaid_client's, the one Python copy
# of igtConfig.js's rule. Re-exported for the modules that read it from here.
from plaid_client.workflows.igt.ignored import is_token_ignored  # noqa: F401
# So are the characters the editor's tokenizer breaks a word at (plaid-igt's
# tokenizationUtils.js), compared with the app's by
# tests/test_igt_tokens_mirror.py.
from plaid_client.workflows.igt.word_breaks import is_js_space, is_unicode_punctuation  # noqa: F401
from .vocab import CORE_VOCAB_FIELDS, ROLE_GLOSS, fields_with_role, normalize_vocab_fields, vocab_field_summary
from ..core.tools import ValueRefusal, overview_documents

SCOPES = ('Word', 'Morpheme', 'Sentence')


def joiner(prev_type, next_type, equals_before=False):
    """The mark between two adjacent morphemes: '=' when either is a clitic
    or a "=" was typed before the second (``metadata.equalsBefore``, R47),
    plaid-ui's ``morphemeJoiner``."""
    return '=' if equals_before or is_clitic(prev_type) or is_clitic(next_type) else '-'


def said(chain) -> List[Dict[str, Any]]:
    """A word's morphemes piece by piece, in the order they are said
    (``layout_pieces``: "ge", "sag", "t"), one piece for a morpheme in one.
    ``chain`` is the morphemes in stored order, each a dict of ``form``,
    ``gaps`` (its gap list, None for one in one piece), ``type`` and
    ``equals_before``. Each piece is ``{morpheme, piece, text, spelled, type,
    equals_before, gap_before, gap_after}``, ``type`` and ``equals_before`` as
    they count at its joints: a type on no side that faces a gap, a "=" before
    the first piece alone (plaid-igt's ``typeOnSide``)."""
    out = []
    for p in layout_pieces(chain):
        m = chain[p['morpheme']]
        out.append({**p, 'spelled': spelled_piece(p), 'type': m.get('type'),
                    'equals_before': m.get('equals_before') is True and not p['gap_before']})
    return out


def joint(prev: Dict[str, Any], piece: Dict[str, Any]) -> str:
    """The mark between two adjacent pieces of :func:`said`."""
    return joiner(None if prev['gap_after'] else prev['type'], None if piece['gap_before'] else piece['type'],
                  piece['equals_before'])


def held_joints(chain) -> List[str]:
    """The mark before each morpheme of ``chain`` (:func:`said`), "" for the
    first: the one before its first piece."""
    pieces = said(chain)
    before = {}
    for i, p in enumerate(pieces):
        before.setdefault(p['morpheme'], joint(pieces[i - 1], p) if i else '')
    return [before[k] for k in range(len(chain))]


def piece_joiners(pieces, texts) -> List[str]:
    """The joint to write before each of ``pieces`` after the first, ``texts``
    what is written for each: nothing beside a text that carries its own
    marker on that side (a form stored as "m-", a gloss imported as "-PL").
    plaid-igt's ``joinerBetween`` (``domain/affixMarkers.js``): a second
    marker made "m-" + "ohpmooit" read "m--ohpmooit"."""
    return ['' if (a or '').endswith(('-', '=')) or (b or '').startswith(('-', '=')) else joint(p, q)
            for p, q, a, b in zip(pieces, pieces[1:], texts, texts[1:])]


def join_said(chain, values=None, spelled: bool = False, missing: str = '') -> str:
    """A word's morphemes in one line, in the order they are said:
    "ge-sag-t", or ``values``, one a morpheme, under each piece of it:
    "PTCP-say-PTCP" (plaid-convert's ``joinMorphemeForms`` and
    ``joinMorphemeTexts``). ``spelled`` writes the forms as an analysis is
    typed, "ge_-sag-_t". ``missing`` stands for a morpheme with none."""
    pieces = said(chain)
    texts = [(values[p['morpheme']] if values is not None else p['spelled'] if spelled else p['text']) or missing
             for p in pieces]
    return ''.join(j + t for j, t in zip([''] + piece_joiners(pieces, texts), texts))


def typed_pieces(chain, values=None) -> Optional[str]:
    """How a word holding a morpheme in several pieces is typed,
    "ge_-sag-_t", when typing it (with ``values``, one a morpheme, as its
    glosses) gives those morphemes. None for any other word."""
    if not any(m.get('gaps') for m in chain):
        return None
    pieces = said(chain)
    made = join_typed_pieces([p['spelled'] for p in pieces], same=[(values or [])[p['morpheme']] if values else None
                                                                   for p in pieces])
    if made is None or [(m['form'], m['gaps']) for m in made] != [(m['form'], m.get('gaps')) for m in chain]:
        return None
    return join_said(chain, spelled=True)


# --- project ----------------------------------------------------------------

@dataclass
class Field:
    name: str        # display name, unique in the project ("Gloss", or "Gloss (Word)" on a collision)
    layer_id: str
    scope: str       # Word | Morpheme | Sentence
    base_name: str = ''  # the layer's own name
    tagset: Optional[dict] = None  # the normalized tagset the field is held to, if any (see tagset_lines)
    #: The value-set rules stored on the layer, any app's, as core enforces
    #: them (the layer's ``constraints``).
    value_sets: List[dict] = dataclasses.field(default_factory=list)
    #: The tagset name the layer references, a dangling one included.
    tagset_name: Optional[str] = None
    #: What a merge joins two of its values with (core.project.join_with).
    join_with: str = ' | '
    #: The lexicon entry field the field pairs with (``igt.lexiconField`` on
    #: its layer), or None.
    lexicon_field: Optional[str] = None
    #: What a sentence field holds (``igt.sentenceRole`` on its layer:
    #: 'translation', 'literalTranslation' or 'note'), or None.
    sentence_role: Optional[str] = None


def _unique_field_names(entries):
    """[(layer name, layer id, scope, tagset name, tagset, value sets)] -> Fields with display names made
    unique (case-insensitively) by a scope suffix where the same layer name
    occurs in several scopes, and a further counter if a layer is literally
    named like a qualified one ("Gloss (Word)")."""
    counts = {}
    for name, *_ in entries:
        counts[name.casefold()] = counts.get(name.casefold(), 0) + 1
    out = {}
    taken = set()
    for name, lid, scope, tname, tagset, value_sets in entries:
        display = f'{name} ({scope})' if counts[name.casefold()] > 1 else name
        n = 2
        while display.casefold() in taken:
            display = f'{name} ({scope} {n})'
            n += 1
        taken.add(display.casefold())
        out[display] = Field(display, lid, scope, name, tagset, value_sets, tname)
    return out


#: The words a model puts beside a field's name to say its scope.
SCOPE_WORDS = {'word': 'Word', 'words': 'Word', 'morpheme': 'Morpheme', 'morphemes': 'Morpheme',
               'morph': 'Morpheme', 'sentence': 'Sentence', 'sentences': 'Sentence'}
_NAME_SPLIT = re.compile(r'[\s._:/()\-]+')


@dataclass
class IgtProject:
    id: str
    name: str
    text_layer_id: str
    sentence_layer_id: str
    word_layer_id: str
    morpheme_layer_id: Optional[str]
    fields: Dict[str, Field]
    orthographies: List[str]
    ignored_cfg: Optional[dict]
    # [{id, name, project, borrowed, fields: [spec], tagsets: {field name: tagset}}]: ``project`` is
    # the lexicon's home, and ``borrowed`` says it is another project's, read only here.
    vocabs: List[dict]
    document_metadata: List[str]
    # document metadata field -> tagset (dataclasses.field spelled out: the class has a field() method)
    metadata_tagsets: Dict[str, dict] = dataclasses.field(default_factory=dict)
    # Every tagset of the project by name, a list no field uses included, and
    # the tagset name each document metadata field references.
    tagsets: Dict[str, dict] = dataclasses.field(default_factory=dict)
    metadata_tagset_names: Dict[str, str] = dataclasses.field(default_factory=dict)
    # The project's own annotation manual. Loaded with the project because the
    # prompt names it every turn; see plaid_agent.core.guidelines.
    guidelines: List[Guideline] = dataclasses.field(default_factory=list)
    # "Tokenize new text" on the word layer (``igt.tokenizeNewText``): the text
    # a plan adds gets words, which the server makes (``tokenize_layer`` on the
    # text writes). On unless set to false.
    tokenize_new_text: bool = True
    # The time alignment's token layer (role ``time-alignment``), read only
    # (media.py), or None.
    alignment_layer_id: Optional[str] = None
    # The project's role lists as read with it (maintainers, writers,
    # readers), which are the rights over its own lexicons too.
    roles: Dict[str, List[str]] = dataclasses.field(default_factory=dict)
    # "Enable morphemes" as the app reads it (:func:`morphemes_enabled`). Off,
    # the Analyze grid draws no morpheme, so nothing the assistant plans may
    # write one a person would approve and never see (``morphemes_hidden``).
    morphemes_shown: bool = True
    # Links between two sentences of one document (plaid-igt
    # domain/sentenceLinks.js): the span layer holding a span on each linked
    # sentence and the relation layer of the links on it, each found by its
    # ``igt.sentenceLinks`` mark, never by name, and the labels the project
    # lists. None and [] in a project without them.
    link_ends_layer_id: Optional[str] = None
    links_layer_id: Optional[str] = None
    link_labels: List[str] = dataclasses.field(default_factory=list)

    @property
    def morphemes_hidden(self) -> bool:
        """The project has morphemes and its settings turn them off. A
        project with no morpheme layer has its own refusals ("no morpheme
        layer"), so it is not this."""
        return bool(self.morpheme_layer_id) and not self.morphemes_shown

    def field(self, name: str) -> Field:
        """Case-insensitive field lookup by display name, falling back to the
        bare layer name when that is unambiguous, and to "<name> (<scope>)"
        whichever way the project spells it. (A project may have a word-scope
        and a morpheme-scope layer both called "Gloss": they are exposed as
        "Gloss (Word)" and "Gloss (Morpheme)", and bare "Gloss" asks you to
        pick. Where there is no such clash the display name is bare "Gloss",
        but "Gloss (Word)" still names it, so one spelling works in every
        project.)"""
        key = (name or '').strip().lower()
        for f in self.fields.values():
            if f.name.lower() == key:
                return f
        base = [f for f in self.fields.values() if f.base_name.lower() == key]
        if len(base) == 1:
            return base[0]
        if len(base) > 1:
            raise ValueRefusal(f'"{name}" names several fields; say which: ' + ', '.join(f.name for f in base),
                               kind='ambiguous')
        qualified = [f for f in self.fields.values() if f'{f.base_name} ({f.scope})'.lower() == key]
        if len(qualified) == 1:
            return qualified[0]
        scoped = self._scoped(key)
        if scoped is not None:
            return scoped
        raise ValueRefusal(f'No field named "{name}". Fields: ' + self.field_list(), kind='not-found')

    def fields_sharing_name(self, name: str) -> List[Field]:
        """The fields a bare layer name stands for when it stands for several
        (a "Gloss" on words and one on morphemes), else []. For a read that
        can answer about each of them instead of asking which."""
        key = (name or '').strip().lower()
        if any(f.name.lower() == key for f in self.fields.values()):
            return []
        base = [f for f in self.fields.values() if f.base_name.lower() == key]
        return base if len(base) > 1 else []

    def _scoped(self, key: str) -> Optional[Field]:
        """A field named with its scope in words a model writes it in: "word
        gloss", "Gloss word", "morpheme.gloss", "Gloss/Morpheme". One scope
        word and the rest the layer's name, or nothing."""
        parts = [p for p in _NAME_SPLIT.split(key) if p]
        scopes = {SCOPE_WORDS[p] for p in parts if p in SCOPE_WORDS}
        rest = ' '.join(p for p in parts if p not in SCOPE_WORDS)
        if len(scopes) != 1 or not rest:
            return None
        scope = scopes.pop()
        hits = [f for f in self.fields.values()
                if f.scope == scope and ' '.join(p for p in _NAME_SPLIT.split(f.base_name.lower()) if p) == rest]
        return hits[0] if len(hits) == 1 else None

    def field_list(self) -> str:
        """The fields by scope, spelled the way they must be passed back."""
        return '; '.join(f'{scope}: ' + ', '.join(f.name for f in fs)
                         for scope in SCOPES for fs in [self.fields_by_scope(scope)] if fs) or '(none)'

    def fields_by_scope(self, scope: str) -> List[Field]:
        return [f for f in self.fields.values() if f.scope == scope]

    def gloss_field(self, scope: str) -> Optional[Field]:
        """The field that plays the role of gloss at a scope, used only as the
        DEFAULT where a tool takes a field: the first whose Lexicon field
        holds the gloss role (the role a lexicon declares for that entry
        field, none when declared without one, else for a key no lexicon
        declares the one a new lexicon's core field holds), else the
        scope's first field. At sentence scope it is the first field whose
        stored role is the translation, else the first. Never read from a
        field's name. The overview names the choice so a caller can pass
        field= instead."""
        fs = self.fields_by_scope(scope)
        if scope == 'Sentence':
            return next((f for f in fs if f.sentence_role == 'translation'), None) or (fs[0] if fs else None)
        roles = {f['name']: f['role'] for f in CORE_VOCAB_FIELDS if f.get('role')}
        # A key a lexicon declares holds the role it declares, none included: a
        # cleared role is no role. The core role holds only for a key none declares.
        declared = {}
        for v in self.vocabs:
            for f in v.get('fields') or []:
                if f.get('declared') and f['name'] not in declared:
                    declared[f['name']] = f.get('role')
        roles.update(declared)
        return next((f for f in fs if roles.get(f.lexicon_field) == ROLE_GLOSS), None) or (fs[0] if fs else None)

    @staticmethod
    def lexicon_field(vocab: dict, role: str) -> Optional[str]:
        """The lexicon entry field holding ``role`` ('gloss', 'definition',
        'pos' or 'status'), the first the lexicon declares with it, or None.
        Read from the field's stored role, never its name."""
        return next((f['name'] for f in fields_with_role(vocab.get('fields') or [], role)
                     if f.get('declared')), None)

    def read_layer_ids(self) -> List[str]:
        """The layers a document read has to carry, for ``?layers=``.

        A project may hold layers this app never parses: a relation layer, a
        span layer with no IGT scope, anything another app annotating the same
        project put there. Naming what is read keeps the server from fetching,
        serializing and compressing the rest, which is most of what a corpus
        walk costs on both ends.

        A layer carries its own content only when it is NAMED, so the text
        layer is here for the text body, each token layer for its tokens and
        its vocab links, and each field's span layer for its spans.
        """
        ids = [self.text_layer_id, self.sentence_layer_id, self.word_layer_id]
        if self.morpheme_layer_id:
            ids.append(self.morpheme_layer_id)
        if self.alignment_layer_id:
            ids.append(self.alignment_layer_id)
        ids.extend(f.layer_id for f in self.fields.values())
        ids.extend([self.link_ends_layer_id, self.links_layer_id])
        return [i for i in dict.fromkeys(ids) if i]

    def field_by_layer(self, layer_id: str) -> Optional[Field]:
        for f in self.fields.values():
            if f.layer_id == layer_id:
                return f
        return None

    def orthography(self, name: str) -> str:
        for o in self.orthographies:
            if o.lower() == (name or '').lower():
                return o
        raise ValueRefusal(f'No orthography named "{name}". Orthographies: '
                           + (', '.join(self.orthographies) or '(none)'), kind='not-found')

    def vocab(self, name: Optional[str] = None) -> dict:
        """The lexicon by (case-insensitive) name, or the only one when
        unnamed. Nothing stops two lexicons from sharing a name, so a name
        that matches more than one is refused rather than resolved to
        whichever comes first."""
        if not self.vocabs:
            raise ValueRefusal('This project has no lexicon (vocabulary).', kind='not-found')
        if name:
            named = [v for v in self.vocabs if v['name'].lower() == name.lower()]
            if len(named) == 1:
                return named[0]
            if len(named) > 1:
                raise ValueRefusal(f'Several lexicons are named "{name}", so the name does not say which. '
                                   'Use read_lexicon to see them, and address entries by entry_id.', kind='ambiguous')
            raise ValueRefusal(f'No lexicon named "{name}". Lexicons: '
                               + ', '.join(v['name'] for v in self.vocabs), kind='not-found')
        if len(self.vocabs) == 1:
            return self.vocabs[0]
        raise ValueRefusal('Several lexicons; name one: ' + ', '.join(v['name'] for v in self.vocabs), kind='ambiguous')


#: The config key (under ``igt``) that marks the two sentence-link layers,
#: and its value on each (plaid-igt domain/sentenceLinks.js).
SENTENCE_LINKS_KEY = 'sentenceLinks'
LINK_ENDS, LINKS = 'ends', 'links'


def sentence_link_layers(sentence_layer: Optional[dict]) -> Tuple[Optional[dict], Optional[dict]]:
    """(ends span layer, links relation layer) on a sentence token layer of a
    project read, each the first with its mark, or None."""
    ends = next((sl for sl in (sentence_layer or {}).get('span_layers') or []
                 if read_igt(sl.get('config'), SENTENCE_LINKS_KEY) == LINK_ENDS), None)
    links = next((rl for rl in (ends or {}).get('relation_layers') or []
                  if read_igt(rl.get('config'), SENTENCE_LINKS_KEY) == LINKS), None)
    return ends, links


def load_project(client, project_id: str) -> IgtProject:
    p = client.projects.get(project_id)
    guidelines = load_guidelines(client, project_id)
    text_layer = find_by_role(p.get('text_layers'), ROLES.BASELINE)
    if not text_layer:
        raise setup_incomplete('no baseline text layer (not set up for IGT?)')
    token_layers = text_layer.get('token_layers') or []
    sent = find_by_role(token_layers, ROLES.SENTENCE)
    word = find_by_role(token_layers, ROLES.WORD)
    morph = find_by_role(token_layers, ROLES.MORPHEME)
    aligned = find_by_role(token_layers, ROLES.TIME_ALIGNMENT)
    if not sent or not word:
        raise setup_incomplete('no sentence or word token layer (not set up for IGT?)')
    tagsets = read_tagsets(p.get('config'))
    entries = []
    for tk in (sent, word, morph):
        if not tk:
            continue
        for sl in tk.get('span_layers') or []:
            scope = read_scope(sl.get('config'))
            if scope in SCOPES:
                tname = read_tagset_name(sl.get('config'))
                entries.append((sl['name'], sl['id'], scope, tname, tagsets.get(tname) if tname else None,
                                value_set_rules(sl)))
    fields = _unique_field_names(entries)
    joins = {sl['id']: join_with(sl) for tk in (sent, word, morph) if tk for sl in tk.get('span_layers') or []}
    lexicon_fields = {sl['id']: read_lexicon_field(sl.get('config'))
                      for tk in (sent, word, morph) if tk for sl in tk.get('span_layers') or []}
    sentence_roles = {sl['id']: read_igt(sl.get('config'), 'sentenceRole')
                      for tk in (sent, word, morph) if tk for sl in tk.get('span_layers') or []}
    for f in fields.values():
        f.join_with = joins.get(f.layer_id, f.join_with)
        lf = lexicon_fields.get(f.layer_id)
        f.lexicon_field = lf if isinstance(lf, str) and lf else None
        sr = sentence_roles.get(f.layer_id)
        f.sentence_role = sr if f.scope == 'Sentence' and isinstance(sr, str) and sr else None
    link_ends, links = sentence_link_layers(sent)
    link_labels = read_igt((links or {}).get('config'), 'labels') if links else None
    metadata = [m for m in (read_igt(p.get('config'), 'documentMetadata') or []) if isinstance(m, dict) and m.get('name')]
    metadata_tagsets, metadata_tagset_names = {}, {}
    for m in metadata:
        tname = m.get('tagset')
        tname = tname.strip() if isinstance(tname, str) else ''
        if tname:
            metadata_tagset_names[m['name']] = tname
        if tname in tagsets:
            metadata_tagsets[m['name']] = tagsets[tname]
    return IgtProject(
        id=p['id'], name=p['name'],
        text_layer_id=text_layer['id'], sentence_layer_id=sent['id'], word_layer_id=word['id'],
        morpheme_layer_id=morph['id'] if morph else None,
        fields=fields,
        orthographies=[o['name'] for o in (read_igt(word.get('config'), 'orthographies') or [])],
        ignored_cfg=read_ignored_tokens(word.get('config')),
        tokenize_new_text=read_tokenize_new_text(word.get('config')),
        vocabs=[_vocab_entry(v, p['id']) for v in (p.get('vocabs') or [])],
        document_metadata=[m['name'] for m in metadata],
        metadata_tagsets=metadata_tagsets,
        tagsets=tagsets, metadata_tagset_names=metadata_tagset_names,
        guidelines=guidelines,
        alignment_layer_id=aligned['id'] if aligned else None,
        roles={k: list(p.get(k) or []) for k in ('maintainers', 'writers', 'readers')},
        morphemes_shown=morphemes_enabled(morph),
        link_ends_layer_id=link_ends['id'] if link_ends and links else None,
        links_layer_id=links['id'] if links else None,
        link_labels=[l for l in (link_labels or []) if isinstance(l, str)],
    )


#: The morpheme token layer's config key (under ``igt``) for "Enable
#: morphemes", igtConfig.js's SHOW_MORPHEMES_KEY.
SHOW_MORPHEMES_KEY = 'showInAnalyze'


def morphemes_enabled(morph_layer: Optional[dict]) -> bool:
    """Whether morphemes are enabled, by igtConfig.js's ``morphemesEnabled``
    word for word: the layer exists, and either its stored value is not
    false or it has a morpheme-scope field, which needs morphemes to be seen
    and so forces them on whatever is stored."""
    if not morph_layer:
        return False
    return (read_igt(morph_layer.get('config'), SHOW_MORPHEMES_KEY) is not False
            or any(read_scope(sl.get('config')) == 'Morpheme' for sl in morph_layer.get('span_layers') or []))


#: What the project's shape says of a project with morphemes off, in the
#: prompt and the overview: one sentence, so the model plans for words.
MORPHEMES_OFF_SAID = ('Morphemes are turned off in this project\'s settings: words are not segmented, and fields and '
                      'links go on whole words.')

#: What every change that would write a morpheme answers in a project with
#: morphemes off, and what works instead. One line, the same everywhere.
MORPHEMES_OFF = ('This project has morphemes turned off in its settings, so nothing can segment a word or change a '
                 'morpheme. Use word fields, and link the whole word (sN.wN).')


def shown_link_holder(w: 'Word'):
    """The token whose link a word shows with morphemes off, and which a
    link or unlink of the word writes to: plaid-igt's ``shownWordLink``.
    The app's auto-link puts a word's link on its only morpheme, so with
    morphemes off a word with no link of its own and exactly one stored
    morpheme carrying a link shows that link, and acts on it where it sits.
    Every other word is its own holder."""
    if w.link is not None or len(w.morphemes) != 1:
        return w
    m = w.morphemes[0]
    return m if not m.virtual and m.link is not None else w


def _vocab_entry(v: dict, project_id: str) -> dict:
    """A lexicon as the tools see it: its entry fields as full specs (name,
    type, many, scope, and the rest, read the way the app's own editor reads
    them), and for each field a tagset holds, the tagset (the vocabulary's own,
    never the project's). ``project`` is its home, the project whose roles are
    the rights over it, and ``borrowed`` says that is not ``project_id``: the
    lexicon is another project's, linked here to be read and linked to."""
    fields = normalize_vocab_fields(read_vocab_fields(v.get('config')))
    tagsets = {}
    for f in fields:
        t = vocab_tagset_for(v, f['name'])
        if t:
            tagsets[f['name']] = t
    return {'id': v['id'], 'name': v['name'], 'fields': fields, 'tagsets': tagsets,
            'all_tagsets': read_tagsets(v.get('config')),
            'project': v.get('project'), 'borrowed': v.get('project') != project_id}


# --- document ---------------------------------------------------------------

@dataclass
class Span:
    id: str
    value: str
    metadata: Optional[dict] = None
    layer_id: Optional[str] = None


@dataclass
class Link:
    id: str
    item_id: str
    form: str
    vocab_id: str
    metadata: Optional[dict] = None
    # Every token the link covers, in text order. One token is an ordinary
    # link. Two or more word tokens make a multi-word expression, one link
    # shared by all of its members (see plaid-igt's domain/mwe.js).
    tokens: List[str] = field(default_factory=list)
    # For a multi-word expression: its members as (sentence index, word
    # index), filled in when the document is parsed.
    members: List[Tuple[int, int]] = field(default_factory=list)

    @property
    def is_mwe(self) -> bool:
        return len(self.tokens) >= 2


def mwe_ref(link: 'Link', sentence_index: int) -> str:
    """How a read names the members of a multi-word expression from inside
    one sentence: ``w2+w3``, or ``s4.w1+s5.w2`` when they straddle sentences."""
    if link.members and all(si == sentence_index for si, _ in link.members):
        return '+'.join(f'w{wi}' for _, wi in link.members)
    return '+'.join(f's{si}.w{wi}' for si, wi in link.members) or '?'


@dataclass
class Morpheme:
    id: str
    index: int
    form: str
    #: The type the morpheme holds of its own (``metadata.morphType``). What
    #: it goes by is :attr:`goes_by`.
    morph_type: Optional[str]
    metadata: dict
    fields: Dict[str, Span] = field(default_factory=dict)
    link: Optional[Link] = None
    #: The morpheme of a word nobody has segmented: stored nowhere, derived
    #: as the editor derives it (plaid-igt's virtualMorpheme.js), and made
    #: by the first write that names it.
    virtual: bool = False
    #: The morph type the entry it is linked to goes by, when it goes by
    #: one, filled in from the lexicon when the workspace hands the document
    #: out (``Workspace.doc``). Not something the morpheme holds, so not part
    #: of its fingerprint.
    entry_type: Optional[str] = field(default=None, compare=False)

    @property
    def equals_before(self) -> bool:
        """Was a "=" typed before this morpheme in the grid (R47)?"""
        return (self.metadata or {}).get('equalsBefore') is True

    @property
    def gaps(self) -> Optional[List[int]]:
        """How much stands in each gap of a morpheme in several pieces
        ("ge_t" around "sag": [1]), None for one in one piece."""
        return piece_gaps_of(self.metadata)

    @property
    def goes_by(self) -> Optional[str]:
        """The morph type the morpheme goes by: its entry's, else its own. A
        linked morpheme stores no copy of its entry's type (R2)."""
        return morpheme_morph_type({'morphType': self.morph_type}, self.entry_type)


# A word nobody has segmented has no morpheme token. The editor shows one all
# the same, the whole word, under this id (plaid-igt's virtualMorpheme.js), and
# its first write makes it. The assistant reads and writes it the same way.
VIRTUAL_PREFIX = 'virtual:'


def virtual_morpheme_id(word_id: str) -> str:
    return f'{VIRTUAL_PREFIX}{word_id}'


def is_virtual(token_id) -> bool:
    return isinstance(token_id, str) and token_id.startswith(VIRTUAL_PREFIX)


def analyzed(w: 'Word') -> bool:
    """Whether a word has a segmentation of its own to show: several
    morphemes, or a stored one that differs from the word or carries a value,
    a link or a type. A one-morpheme word whose form is its surface counts
    when its morpheme holds a gloss: shown without seg= it read as
    unanalyzed, and the model segmented it again, restamping glosses a
    person had made. A word nobody segmented, or one whose lone morpheme
    holds nothing, has none."""
    if len(w.morphemes) > 1:
        return True
    return any(not m.virtual and (m.form != w.surface or m.morph_type or m.link
                                  or any(sp.value not in (None, '') for sp in m.fields.values()))
               for m in w.morphemes)


@dataclass
class Word:
    id: str
    index: int
    surface: str
    begin: int
    end: int
    text_id: str
    metadata: dict
    orthographies: Dict[str, str] = field(default_factory=dict)
    fields: Dict[str, Span] = field(default_factory=dict)
    morphemes: List[Morpheme] = field(default_factory=list)
    link: Optional[Link] = None          # the word's own, single-token link
    mwes: List[Link] = field(default_factory=list)  # multi-word expressions it belongs to

    @property
    def ref(self):
        return f'w{self.index}'


@dataclass
class SentenceLink:
    """A link from one sentence of the document to another: the ``source``
    sentence is ‹label› the ``target`` one ("s3 is ungrammatical form of
    s1"). Sentences by index, from 1. ``source_end`` and ``target_end`` are
    the spans on them that the relation joins."""
    id: str
    source: int
    target: int
    label: str
    source_end: str
    target_end: str


@dataclass
class Sentence:
    id: str
    index: int
    text: str
    begin: int
    end: int
    fields: Dict[str, Span] = field(default_factory=dict)
    words: List[Word] = field(default_factory=list)
    #: The links it is in, either end, in the order the server holds them.
    links: List[SentenceLink] = field(default_factory=list)
    #: The span on it that holds its links' ends, or None.
    link_end: Optional[str] = None
    #: The sentence token's own metadata (its provenance, for a reshape).
    metadata: dict = field(default_factory=dict)


@dataclass
class Segment:
    """One time-aligned stretch of the transcript: ``start`` and ``stop`` in
    seconds, ``begin`` and ``end`` in the text."""
    id: str
    start: float
    stop: float
    speaker: str
    begin: int
    end: int
    text: str
    #: The segment token's own metadata (its provenance among it).
    metadata: dict = field(default_factory=dict)


@dataclass
class IgtDoc:
    id: str
    name: str
    text_id: Optional[str]
    body: str
    sentences: List[Sentence]
    metadata: dict
    version: Optional[int] = None
    _index: Optional[dict] = field(default=None, repr=False, compare=False)
    # The recording's URL (its version in ``?v=``), or None without one, its
    # length in seconds as core stored it at upload (None when unknown), and
    # the time-aligned segments in text order (media.py).
    media_url: Optional[str] = None
    media_duration: Optional[float] = None
    segments: List['Segment'] = field(default_factory=list)
    #: How a sentence names the document: quoted, an inner quote escaped
    #: (core.bidi.qname), which document= reads back. Set by the workspace
    #: that loads it.
    label: Optional[str] = field(default=None, repr=False, compare=False)

    @property
    def quoted(self) -> str:
        return self.label or plain_quote(self.name)

    def sentence_segments(self, s: 'Sentence') -> List['Segment']:
        """The segments a sentence's time is read from: those wholly inside
        it, else the one segment that contains it, else none. The rule the
        ELAN export uses (plaid-igt domain/sentenceSegments.js ``sentenceTiming``)."""
        inside = [g for g in self.segments if g.begin >= s.begin and g.end <= s.end]
        if inside:
            return inside
        around = [g for g in self.segments if g.begin <= s.begin and g.end >= s.end]
        return around if len(around) == 1 else []

    def sentence_time(self, s: 'Sentence') -> Optional[Tuple[float, float]]:
        """(start, end) seconds of a sentence, over ``sentence_segments``, or None."""
        held = self.sentence_segments(s)
        return (min(g.start for g in held), max(g.stop for g in held)) if held else None

    def transcript_mark(self, s: 'Sentence') -> str:
        """The review mark of a sentence's transcript: ``~`` when a segment
        its time is read from is unconfirmed machine output, else ``^`` when
        one is a contributor's (PROVAUDIT B5)."""
        marks = {review_mark(g.metadata) for g in self.sentence_segments(s)}
        return UNVERIFIED if UNVERIFIED in marks else CONTRIBUTED if CONTRIBUTED in marks else ''

    def word_count(self):
        return sum(len(s.words) for s in self.sentences)

    def find(self, entity_id: str):
        """(sentence, word|None, morpheme|None) for a sentence, word, morpheme,
        span, or link id in this document; None when unknown."""
        if self._index is None:
            idx = {}
            for s in self.sentences:
                idx[s.id] = (s, None, None)
                for sp in s.fields.values():
                    idx[sp.id] = (s, None, None)
                for w in s.words:
                    idx[w.id] = (s, w, None)
                    for sp in w.fields.values():
                        idx[sp.id] = (s, w, None)
                    if w.link:
                        idx[w.link.id] = (s, w, None)
                    for l in w.mwes:
                        idx.setdefault(l.id, (s, w, None))  # its first member
                    for m in w.morphemes:
                        idx[m.id] = (s, w, m)
                        for sp in m.fields.values():
                            idx[sp.id] = (s, w, m)
                        if m.link:
                            idx[m.link.id] = (s, w, m)
            self._index = idx
        return self._index.get(entity_id)


def _spans_by_token(token_layer, project: IgtProject):
    """token id -> {field name: Span} over the layer's scoped fields."""
    out: Dict[str, Dict[str, Span]] = {}
    for sl in token_layer.get('span_layers') or []:
        f = project.field_by_layer(sl['id'])
        if not f:
            continue
        for sp in sl.get('spans') or []:
            for tid in sp.get('tokens') or []:
                out.setdefault(tid, {})[f.name] = Span(sp['id'], sp.get('value') if sp.get('value') is not None else '',
                                                       sp.get('metadata'), sl['id'])
    return out


def _links_by_token(token_layer):
    """(own, mwes): a token's own single-token link, and the multi-token
    links (multi-word expressions) each token is a member of, one shared
    Link object per link."""
    own: Dict[str, Link] = {}
    mwes: Dict[str, List[Link]] = {}
    for v in token_layer.get('vocabs') or []:
        for link in v.get('vocab_links') or []:
            item = link.get('vocab_item') or {}
            tokens = list(link.get('tokens') or [])
            l = Link(link['id'], item.get('id'), item.get('form') or '', v['id'], link.get('metadata'), tokens)
            if len(tokens) >= 2:
                for tid in tokens:
                    mwes.setdefault(tid, []).append(l)
            else:
                for tid in tokens:
                    own[tid] = l
    return own, mwes


def load_document(client, project: IgtProject, document_id: str) -> IgtDoc:
    raw = client.documents.get(document_id, include_body=True,
                               layers=project.read_layer_ids())
    return parse_document(raw, project)


def parse_document(raw: dict, project: IgtProject) -> IgtDoc:
    tl, word_layer = find_layer(raw.get('text_layers'), project.word_layer_id)
    _, sent_layer = find_layer(raw.get('text_layers'), project.sentence_layer_id)
    morph_layer = None
    if project.morpheme_layer_id:
        _, morph_layer = find_layer(raw.get('text_layers'), project.morpheme_layer_id)
    text = (tl or {}).get('text') or {}
    body = text.get('body') or ''
    chars = list(body)
    if not word_layer or not sent_layer:
        return IgtDoc(raw['id'], raw.get('name') or '', text.get('id'), body, [], raw.get('metadata') or {},
                      raw.get('version'))

    word_spans = _spans_by_token(word_layer, project)
    word_links, word_mwes = _links_by_token(word_layer)
    sent_spans = _spans_by_token(sent_layer, project)
    morph_spans = _spans_by_token(morph_layer, project) if morph_layer else {}
    morph_links = _links_by_token(morph_layer)[0] if morph_layer else {}
    morphs_by_extent: Dict[Tuple[int, int], List[dict]] = {}
    for m in (morph_layer or {}).get('tokens') or []:
        morphs_by_extent.setdefault((m['begin'], m['end']), []).append(m)
    for ms in morphs_by_extent.values():
        ms.sort(key=precedence)

    words = sorted(word_layer.get('tokens') or [], key=lambda t: (t['begin'], t['end']))
    sentences: List[Sentence] = []
    wi = 0
    for si, s in enumerate(sorted(sent_layer.get('tokens') or [], key=lambda t: t['begin']), start=1):
        while wi < len(words) and words[wi]['begin'] < s['begin']:
            wi += 1
        ws: List[Word] = []
        k = wi
        while k < len(words) and words[k]['begin'] < s['end']:
            w = words[k]
            k += 1
            if w['end'] > s['end']:
                continue
            surface = ''.join(chars[w['begin']:w['end']])
            if is_token_ignored(surface, project.ignored_cfg):
                continue
            meta = w.get('metadata') or {}
            morphemes = []
            chain = morphs_by_extent.get((w['begin'], w['end']), [])
            for mi, m in enumerate(chain, start=1):
                mm = m.get('metadata') or {}
                form = mm.get('form')
                # A lone morpheme with no form is the editor's default (the
                # whole word). In a longer chain a missing form is a gap.
                morphemes.append(Morpheme(
                    id=m['id'], index=mi,
                    form=form if form not in (None, '') else (surface if len(chain) == 1 else ''),
                    morph_type=mm.get('morphType'), metadata=mm,
                    fields=morph_spans.get(m['id'], {}), link=morph_links.get(m['id'])))
            if not chain and morph_layer is not None:
                # Unsegmented: the editor's derived morpheme, the whole word.
                morphemes.append(Morpheme(id=virtual_morpheme_id(w['id']), index=1, form=surface,
                                          morph_type=None, metadata={}, virtual=True))
            ws.append(Word(
                id=w['id'], index=len(ws) + 1, surface=surface, begin=w['begin'], end=w['end'],
                text_id=text.get('id'), metadata=meta,
                orthographies={o: meta.get(orthography_key(o)) for o in project.orthographies
                               if meta.get(orthography_key(o))},
                fields=word_spans.get(w['id'], {}), morphemes=morphemes, link=word_links.get(w['id']),
                mwes=list(word_mwes.get(w['id'], []))))
        sentences.append(Sentence(
            id=s['id'], index=si, text=''.join(chars[s['begin']:s['end']]).strip(),
            begin=s['begin'], end=s['end'], fields=sent_spans.get(s['id'], {}), words=ws,
            metadata=s.get('metadata') or {}))
    _parse_sentence_links(raw, project, sentences)
    # Where each multi-word expression's members sit, so a read can name them.
    at = {w.id: (s.index, w.index) for s in sentences for w in s.words}
    seen = set()
    for s in sentences:
        for w in s.words:
            for l in w.mwes:
                if l.id not in seen:
                    seen.add(l.id)
                    l.members = [at[t] for t in l.tokens if t in at]
    return IgtDoc(raw['id'], raw.get('name') or '', text.get('id'), body, sentences, raw.get('metadata') or {},
                  raw.get('version'), media_url=raw.get('media_url'),
                  media_duration=raw.get('media_duration'), segments=_segments(raw, project, chars))


def _parse_sentence_links(raw: dict, project: IgtProject, sentences: List[Sentence]) -> None:
    """Each sentence's link end and its links, from the document's
    sentence-link layers. A link whose ends do not each sit on one of its
    sentences is left out."""
    if not project.link_ends_layer_id or not project.links_layer_id:
        return
    _, sent_layer = find_layer(raw.get('text_layers'), project.sentence_layer_id)
    ends = next((sl for sl in (sent_layer or {}).get('span_layers') or []
                 if sl.get('id') == project.link_ends_layer_id), None)
    if not ends:
        return
    by_id = {s.id: s for s in sentences}
    on: Dict[str, Sentence] = {}
    for sp in ends.get('spans') or []:
        toks = sp.get('tokens') or []
        if len(toks) == 1 and toks[0] in by_id:
            on[sp['id']] = by_id[toks[0]]
            by_id[toks[0]].link_end = by_id[toks[0]].link_end or sp['id']
    rel = next((rl for rl in ends.get('relation_layers') or [] if rl.get('id') == project.links_layer_id), None)
    for r in (rel or {}).get('relations') or []:
        a, b = on.get(r.get('source')), on.get(r.get('target'))
        if not a or not b:
            continue
        link = SentenceLink(r['id'], a.index, b.index, r.get('value') if isinstance(r.get('value'), str) else '',
                            r['source'], r['target'])
        a.links.append(link)
        if b is not a:
            b.links.append(link)


#: The most links one sentence's line shows.
MAX_LINKS_SHOWN = 8


def links_line(s: Sentence) -> Optional[str]:
    """A sentence's links as a read shows them, or None: "ungrammatical form
    of s1" for one it links from, "s5 is paraphrase of this" for one linked
    to it."""
    if not s.links:
        return None
    said = [f'{l.label} s{l.target}' if l.source == s.index else f's{l.source} is {l.label} this'
            for l in s.links[:MAX_LINKS_SHOWN]]
    more = len(s.links) - MAX_LINKS_SHOWN
    return '  Sentence links: ' + '; '.join(said) + (f'; and {more} more' if more > 0 else '')


def _segments(raw: dict, project: IgtProject, chars: List[str]) -> List['Segment']:
    """The document's time-aligned segments in text order, each with a real
    stretch of time (the editor's ``hasValidTimes``), or []."""
    if not project.alignment_layer_id:
        return []
    _, layer = find_layer(raw.get('text_layers'), project.alignment_layer_id)
    out = []
    for t in sorted((layer or {}).get('tokens') or [], key=lambda t: (t['begin'], t['end'])):
        md = t.get('metadata') or {}
        b, e = md.get('timeBegin'), md.get('timeEnd')
        if not (isinstance(b, (int, float)) and isinstance(e, (int, float)) and e >= b):
            continue
        out.append(Segment(t['id'], float(b), float(e), str(md.get('speaker') or '').strip(), t['begin'], t['end'],
                           ''.join(chars[t['begin']:t['end']]), md))
    return out


# --- addressing -------------------------------------------------------------

BAD_REF = 'use s<n>, s<n>.w<n>, or s<n>.w<n>.m<n> (e.g. s3.w2.m1), or s<n>."form" for the word spelled so'
#: The affix markers a model may write around a morpheme's form, which the
#: form a morpheme stores leaves to its type.
MARKERS = '-=~.'


def parse_ref(ref: str):
    """'s3' -> (3, None, None); 's3.w2' -> (3, 2, None); 's3.w2.m1' -> (3, 2, 1).
    Read as :mod:`core.refs` reads one, so ``S3:2:1`` is ``s3.w2.m1``. A word
    named by its form has no numbers until :func:`resolve` finds it."""
    r = read_ref(ref, 'wm')
    if r is None or r.by_form:
        raise ValueRefusal(f'Bad reference "{ref}": {BAD_REF}', kind='invalid-argument')
    return (r.sentence,) + r.parts


def words_listing(s: 'Sentence', limit: int = 12) -> str:
    """A sentence's words as a refusal names them: ``w1 "kwa", w2 "tha"``."""
    out = [f'w{w.index} "{clip(w.surface)}"' for w in s.words]
    if len(out) > limit:
        out = out[:limit - 1] + ['…', out[-1]]
    return ', '.join(out)


def _has_words(s: 'Sentence', lead: str) -> str:
    n = len(s.words)
    return f'{lead} s{s.index} has {n} word{"s" if n != 1 else ""}: {words_listing(s)}'


def _example(doc: 'IgtDoc') -> str:
    for s in doc.sentences:
        for w in s.words[1:2] or s.words[:1]:
            return f' In {doc.quoted}, s{s.index}.w{w.index} is "{clip(w.surface)}".'
    return ''


def _word_by_form(s: 'Sentence', ref: str, r) -> 'Word':
    words = [w for w in s.words if same_form(r.form, w.surface)]
    if r.nth is not None:
        if 1 <= r.nth <= len(words):
            return words[r.nth - 1]
        raise ValueRefusal(f'{ref}: s{s.index} has {len(words)} word(s) spelled "{clip(r.form)}", '
                           f'so there is no #{r.nth}. {_has_words(s, "Sentence")}.', kind='not-found')
    if len(words) == 1:
        return words[0]
    if not words:
        raise ValueRefusal(f'{ref}: s{s.index} has no word "{clip(r.form)}". {_has_words(s, "Sentence")}.',
                           kind='not-found')
    raise ValueRefusal(f'{ref}: s{s.index} has {len(words)} words spelled "{clip(r.form)}": '
                       + ', '.join(f's{s.index}.w{w.index}' for w in words) + '. Name one by its number.',
                       kind='ambiguous')


def plain_ref(doc: IgtDoc, ref: str) -> str:
    """``ref`` as the place it names, with no form beside it, for a label:
    ``s15.w2`` for ``s15."do"`` and for ``s15.w2 "do"``. A reference that does
    not resolve is given back as it came."""
    r = read_ref(ref, 'wm')
    if r is None:
        return ref
    if r.by_form:
        try:
            w = resolve(doc, ref)
        except ValueError:
            return ref
        return f's{r.sentence}.w{w.index}'
    wi, mi = r.parts
    return f's{r.sentence}' + (f'.w{wi}' if wi is not None else '') + (f'.m{mi}' if mi is not None else '')


def resolve(doc: IgtDoc, ref: str):
    """-> Sentence | Word | Morpheme for a positional reference into `doc`.
    A form given beside the number has to be the one there: a reference whose
    number and form disagree is refused, never read as either."""
    r = read_ref(ref, 'wm')
    if r is None:
        raise ValueRefusal(f'Bad reference "{ref}": {BAD_REF}.' + _example(doc), kind='invalid-argument')
    si, (wi, mi) = r.sentence, r.parts
    if not 1 <= si <= len(doc.sentences):
        raise ValueRefusal(f'{ref}: document {doc.quoted} has {len(doc.sentences)} sentences', kind='not-found')
    s = doc.sentences[si - 1]
    if r.by_form:
        return _word_by_form(s, ref, r)
    if wi is None:
        return s
    if not 1 <= wi <= len(s.words):
        raise ValueRefusal(f'{ref}: {_has_words(s, "sentence")}.', kind='not-found')
    w = s.words[wi - 1]
    if mi is None:
        if r.form and not same_form(r.form, w.surface):
            where = [f's{si}.w{x.index}' for x in s.words if same_form(r.form, x.surface)]
            raise ValueRefusal(f'{ref}: s{si}.w{wi} is "{clip(w.surface)}", not "{clip(r.form)}"'
                               + (f' ("{clip(r.form)}" is {", ".join(where)})' if where else '')
                               + '. Name the word by its number, as read_document shows it.', kind='not-found')
        return w
    if not 1 <= mi <= len(w.morphemes):
        raise ValueRefusal(f'{ref}: word s{si}.w{wi} "{w.surface}" has {len(w.morphemes)} morphemes', kind='not-found')
    m = w.morphemes[mi - 1]
    if r.form and not same_form(r.form, m.form, MARKERS):
        raise ValueRefusal(f'{ref}: s{si}.w{wi}.m{mi} is "{clip(m.form)}", not "{clip(r.form)}". The word is '
                           + ' '.join(f'm{x.index} "{clip(x.form)}"' for x in w.morphemes) + '.', kind='not-found')
    return m


# --- what a read shows -------------------------------------------------------

#: The words a model writes for the parts of a word line that are not a
#: field: its morphemes, its lexicon links, every orthography.
VIEW_WORDS = {'segmentation': ('segmentation', 'seg', 'morphemes', 'analysis', 'types'),
              'links': ('links', 'link', 'lexicon', 'lexicon links', 'entries', 'mwe', 'mlinks'),
              'orthographies': ('orthographies', 'orthography')}


@dataclass(frozen=True)
class View:
    """The parts of a document a read shows, when ``fields=`` names them: the
    fields by name, the orthographies by name, and whether the segmentation
    and the lexicon links are shown. The baseline and every reference always
    are."""
    names: Tuple[str, ...]
    fields: frozenset
    orthographies: frozenset
    segmentation: bool
    links: bool

    @property
    def words(self) -> bool:
        """Whether the read has a word line to print: something on a word or
        a morpheme is named, not only sentence fields."""
        return bool(self.segmentation or self.links or self.orthographies
                    or any(scope != 'Sentence' for scope, _ in self.fields))

    def shows(self, f: 'Field') -> bool:
        return (f.scope, f.name) in self.fields

    def line(self) -> str:
        return 'Only these are shown: ' + ', '.join(self.names) + '. Anything else is left out, not missing.'


def read_view(project: IgtProject, names) -> View:
    """The view ``fields=`` names. A field is named as every tool names one (a
    bare name a word and a morpheme field share is both), an orthography by
    its name, and the rest by :data:`VIEW_WORDS`. An unknown name is refused
    with every name there is."""
    items = names if isinstance(names, list) else [names]
    fields, orthos, parts, shown = set(), set(), set(), []
    for raw in items:
        name = str(raw or '').strip()
        key = name.casefold()
        found = project.fields_sharing_name(name)
        if not found:
            try:
                found = [project.field(name)]
            except ValueError:
                found = []
        ortho = [o for o in project.orthographies if o.casefold() == key]
        part = next((p for p, words in VIEW_WORDS.items() if key in words), None)
        if found:
            fields |= {(f.scope, f.name) for f in found}
            shown += [f.name for f in found]
        elif ortho:
            orthos |= set(ortho)
            shown += ortho
        elif part == 'orthographies' and project.orthographies:
            orthos |= set(project.orthographies)
            shown += project.orthographies
        elif part:
            parts.add(part)
            shown.append(part)
        else:
            raise ValueRefusal(f'fields: nothing is called "{name}". The names are ' + view_names(project) + '.',
                               kind='not-found')
    if not shown:
        raise ValueRefusal('fields: name at least one, from ' + view_names(project) + '.', kind='invalid-argument')
    return View(tuple(dict.fromkeys(shown)), frozenset(fields), frozenset(orthos),
                'segmentation' in parts, 'links' in parts)


def view_names(project: IgtProject) -> str:
    """Every name ``fields=`` takes, as a refusal lists them."""
    out = [project.field_list()]
    if project.orthographies:
        out.append('orthographies: ' + ', '.join(project.orthographies))
    return '; '.join(out) + '; "segmentation", "links"'


# --- rendering ---------------------------------------------------------------

MISSING = '_'


def chain_of(morphemes) -> List[Dict[str, Any]]:
    """Parsed morphemes as :func:`said` lays them out."""
    return [{'form': m.form, 'gaps': m.gaps, 'type': m.goes_by, 'equals_before': m.equals_before}
            for m in morphemes]


def segmentation(w: Word) -> str:
    """The word's morphemes in the order they are said: "ge-sag-t"."""
    return join_said(chain_of(w.morphemes), missing='?')


def pieces_note(w: Word, project: IgtProject) -> Optional[str]:
    """What a word's line says of its morphemes in several pieces, whose
    pieces its segmentation shows apart: which they are, by number and whole
    form, and how the word is typed in an analysis."""
    held = [m for m in w.morphemes if m.gaps]
    if not held:
        return None
    gloss = project.gloss_field('Morpheme')
    values = [sp.value if gloss is not None and (sp := m.fields.get(gloss.name)) else '' for m in w.morphemes]
    typed = typed_pieces(chain_of(w.morphemes), values)
    return 'in pieces: ' + ', '.join(f'm{m.index} {m.form}' for m in held) + (
        f' (typed {typed})' if typed else '')


def morpheme_field_line(w: Word, name: str) -> Optional[str]:
    if not any(name in m.fields for m in w.morphemes):
        return None
    values = []
    for m in w.morphemes:
        sp = m.fields.get(name)
        values.append(_mark(sp.value, sp.metadata) if sp and sp.value != '' else MISSING)
    return join_said(chain_of(w.morphemes), values)


def segmentation_mark(w: Word) -> str:
    """The review mark of a segmentation: ``~`` when any morpheme is
    unconfirmed machine output, else ``^`` when any is a contributor's."""
    marks = {review_mark(m.metadata) for m in w.morphemes}
    return UNVERIFIED if UNVERIFIED in marks else CONTRIBUTED if CONTRIBUTED in marks else ''


def link_form(link: 'Link') -> str:
    """A link's entry by its bare form, for a read with no lexicon at hand."""
    return link.form


def render_word(w: Word, project: IgtProject, sentence_index: Optional[int] = None,
                view: Optional[View] = None, name: Callable[['Link'], str] = link_form) -> str:
    """A word's line. ``name`` gives the entry a link names, as a plan tool
    takes it back ("me#2" where several entries are spelled "me", see
    ``IgtWorkspace.link_name``)."""
    parts = [f'w{w.index} {w.surface}']
    if project.morphemes_hidden:
        return _hidden_morphemes_word(w, project, parts, sentence_index, view, name)
    seg = segmentation(w)
    if analyzed(w) and (view is None or view.segmentation):
        types = [m.goes_by for m in w.morphemes if m.goes_by]
        seg += segmentation_mark(w)
        parts.append(f'seg={seg}' + (f' types={",".join(m.goes_by or "?" for m in w.morphemes)}' if types else ''))
        note = pieces_note(w, project)
        if note:
            parts.append(note)
    for f in project.fields_by_scope('Morpheme'):
        line = morpheme_field_line(w, f.name) if view is None or view.shows(f) else None
        if line is not None:
            parts.append(f'{f.name}={line}')
    for f in project.fields_by_scope('Word'):
        sp = w.fields.get(f.name) if view is None or view.shows(f) else None
        if sp and sp.value != '':
            parts.append(f'{f.name}={_mark(sp.value, sp.metadata)}')
    for o, v in w.orthographies.items():
        if view is None or o in view.orthographies:
            parts.append(f'{o}={v}')
    if view is not None and not view.links:
        return ' | '.join(parts)
    if w.link:
        parts.append(f'link={_mark(name(w.link), w.link.metadata)}')
    for l in w.mwes:
        si = sentence_index if sentence_index is not None else (l.members[0][0] if l.members else 0)
        parts.append(f'mwe={_mark(name(l), l.metadata)} ({mwe_ref(l, si)})')
    mlinks = [f'm{m.index}:{_mark(name(m.link), m.link.metadata)}' for m in w.morphemes if m.link]
    if mlinks:
        parts.append('mlinks=' + ' '.join(mlinks))
    return ' | '.join(parts)


def _hidden_morphemes_word(w: Word, project: IgtProject, parts: List[str], sentence_index: Optional[int],
                           view: Optional[View], name: Callable[['Link'], str]) -> str:
    """A word's line with morphemes off, as the Analyze grid draws the word:
    its fields, orthographies and links, and no segmentation or morpheme
    link, which nobody there can see. The link it shows is the one its
    chip shows (:func:`shown_link_holder`), which is where a link or an
    unlink of the word writes. Such a project has no morpheme field."""
    for f in project.fields_by_scope('Word'):
        sp = w.fields.get(f.name) if view is None or view.shows(f) else None
        if sp and sp.value != '':
            parts.append(f'{f.name}={_mark(sp.value, sp.metadata)}')
    for o, v in w.orthographies.items():
        if view is None or o in view.orthographies:
            parts.append(f'{o}={v}')
    if view is not None and not view.links:
        return ' | '.join(parts)
    link = shown_link_holder(w).link
    if link:
        parts.append(f'link={_mark(name(link), link.metadata)}')
    for l in w.mwes:
        si = sentence_index if sentence_index is not None else (l.members[0][0] if l.members else 0)
        parts.append(f'mwe={_mark(name(l), l.metadata)} ({mwe_ref(l, si)})')
    return ' | '.join(parts)


def render_sentence(s: Sentence, project: IgtProject, view: Optional[View] = None,
                    time: Optional[Tuple[float, float]] = None, name: Callable[['Link'], str] = link_form,
                    time_mark: str = '') -> str:
    """A sentence, its fields and a line per word. A ``view`` that names
    only sentence fields leaves the word lines out. ``time``: where the
    sentence is in the recording (``IgtDoc.sentence_time``), shown after it
    with ``time_mark``, the review mark of its transcript
    (``IgtDoc.transcript_mark``)."""
    from .media import at_time
    lines = [f'[s{s.index}] {s.text}' + (f' @{at_time(time[0])}-{at_time(time[1])}{time_mark}' if time else '')]
    for f in project.fields_by_scope('Sentence'):
        sp = s.fields.get(f.name) if view is None or view.shows(f) else None
        if sp and sp.value != '':
            lines.append(f'  {f.name}: {_mark(sp.value, sp.metadata)}')
    said = links_line(s)
    if said:
        lines.append(said)
    if view is None or view.words:
        for w in s.words:
            lines.append('  ' + render_word(w, project, s.index, view, name))
    return '\n'.join(lines)


# Said once a turn (FORMAT_AS_BEFORE after). The addressing and how to cite
# are the prompt's, and what a tool does with a link or a ~ value is the
# tool's, so the legend says only how to read a line (FABLE-REVIEW 2026-11-12).
FORMAT_LEGEND = ('Format: [sN] baseline sentence; then sentence fields; then one line per word: '
                 'wN surface | seg=morphemes joined by - (or = at a clitic), on every analyzed word, one of '
                 'a single morpheme too (a word without seg= is unanalyzed) | <morpheme field>=values '
                 'in the same order (_ = missing) | <word field>=value | <orthography>=value | '
                 'link=lexicon entry | mwe=entry (w2+w3): a multi-word expression, one lexicon link shared '
                 'by those words | mlinks=per-morpheme entries. A trailing ~ marks a value, link, or '
                 'segmentation that is machine-made and not yet confirmed, a trailing ^ one entered by a '
                 'contributor and not yet reviewed.')

#: The legend of a project with morphemes off, whose lines hold no
#: segmentation, morpheme field or morpheme link (``_hidden_morphemes_word``).
FORMAT_LEGEND_WORDS = ('Format: [sN] baseline sentence, then sentence fields, then one line per word: '
                       'wN surface | <word field>=value | <orthography>=value | link=lexicon entry | '
                       'mwe=entry (w2+w3): a multi-word expression, one lexicon link shared by those words. A '
                       'trailing ~ marks a value or link that is machine-made and not yet confirmed, a trailing ^ '
                       'one entered by a contributor and not yet reviewed.')


def format_legend(project: IgtProject) -> str:
    """The legend a read of ``project`` prints once a turn."""
    return FORMAT_LEGEND_WORDS if project.morphemes_hidden else FORMAT_LEGEND


#: What a later read in the turn says in place of the legend, which cost
#: about a kilobyte of every read and left room for three sentences a call
#: where a project had many fields (2026-10-12 survey).
FORMAT_AS_BEFORE = 'Format as in your first read this turn.'


def render_document(doc: IgtDoc, project: IgtProject, start: int = 1, end: Optional[int] = None,
                    max_sentences: int = MAX_SENTENCES_PER_READ, ref_name: Optional[str] = None,
                    budget: Optional[int] = None, indexes: Optional[List[int]] = None,
                    shown_out: Optional[List[int]] = None, legend: Optional[bool] = True,
                    view: Optional[View] = None, recording: Optional[Tuple[bool, Optional[float]]] = None,
                    name: Callable[['Link'], str] = link_form) -> str:
    """Either a range (``start`` to ``end``) or the sentences numbered in
    ``indexes``, in that order. ``legend`` False points at the legend an
    earlier read printed instead of printing it again, and None, for a
    document after the first in one read, says nothing of it. ``view`` is
    what ``fields=`` named, None for everything. ``ref_name`` is unused (a
    document's name is its own in the project, ruling 5). ``budget`` is the most
    characters the result may hold: sentences are rendered until it is spent
    and the header names the ones shown, so the model is never told it got
    forty and handed nine."""
    n = len(doc.sentences)
    head = f'Document {plain_quote(doc.name)}: {n} sentences, {doc.word_count()} words'
    shown = {k: v for k, v in doc.metadata.items() if k in project.document_metadata and v not in (None, '')}
    if shown:
        head += ' | ' + ', '.join(f'{visible(k)}={visible(v)}' for k, v in shown.items())
    head += time_head(doc, recording)
    if n == 0:
        return head + '\n(no sentences yet)'
    if indexes is not None:
        wanted = [i for i in indexes if 1 <= i <= n][:max_sentences]
        if not wanted:
            return head + '\nNone of those sentences exist.'
    else:
        start = max(1, start)
        end = min(n, end if end is not None else start + max_sentences - 1)
        if start > n:
            return head + f'\nThe document has only {n} sentences; from_sentence={start} is past the end.'
        if end - start + 1 > max_sentences:
            end = start + max_sentences - 1
        wanted = list(range(start, end + 1))
    rendered: List[str] = []
    done: List[int] = []
    format_lines = [format_legend(project) if legend else FORMAT_AS_BEFORE] if legend is not None else []
    if view is not None:
        format_lines.append(view.line())
    used = len(head) + sum(len(x) + 1 for x in format_lines) + 250  # the showing line and the trailing note
    for i in wanted:
        s = doc.sentences[i - 1]
        text = render_sentence(s, project, view, doc.sentence_time(s) if doc.segments else None, name,
                               doc.transcript_mark(s) if doc.segments else '')
        if budget is not None and rendered and used + len(text) + 1 > budget:
            break
        rendered.append(text)
        done.append(i)
        used += len(text) + 1
    if shown_out is not None:
        shown_out.extend(done)
    left = wanted[len(done):]
    if indexes is not None:
        showing = 'Showing ' + ', '.join(f's{i}' for i in done) + '.'
        if left:
            showing += ' Not shown, as they did not fit: ' + ', '.join(f's{i}' for i in left) + '. Ask for them in another call.'
        return '\n'.join([head, *format_lines, showing] + rendered)
    end = done[-1] if done else start - 1
    lines = [head, *format_lines, f'Showing s{start}-s{end}.' + (' The rest did not fit in one call.' if left else '')]
    lines += rendered
    if end < n:
        lines.append(f'... {n - end} more sentences (read_document with from_sentence={end + 1} for the next batch).')
    return '\n'.join(lines)


def time_head(doc: IgtDoc, recording: Optional[Tuple[bool, Optional[float]]] = None) -> str:
    """What a read's header says of the recording and the time alignment,
    or ''. ``recording``: (has one, its length in seconds or None)."""
    from .media import clock, past_end
    bits = []
    if recording and recording[0]:
        past = past_end(max((g.stop for g in doc.segments), default=None), recording[1])
        bits.append((f'recording {clock(recording[1])}' + (f' ({past})' if past else ''))
                    if recording[1] is not None else 'recording of unknown length')
    if doc.segments:
        secs = sum(g.stop - g.start for g in doc.segments)
        bits.append(f'{len(doc.segments)} time-aligned segment{"s" if len(doc.segments) != 1 else ""}, '
                    f'{clock(secs)} transcribed; @start-end after a sentence is where it is in the recording, '
                    f'and a mark after it is that of its transcript')
    return (' | ' + '; '.join(bits)) if bits else ''


#: The first line of the tagsets in the chat's prompt, and what follows a
#: list cut short (a job's prompt says its own, ``prompt.build_job_prompt``).
TAGSET_LEAD = ('Tagsets: the user sees a value outside a field\'s list as invalid, so use the listed spellings, '
               'and write an unlisted value only where no listed one means the same thing.')
TAGSET_MORE = ' (project_overview lists them all)'


def tagset_lines(project: IgtProject, max_values: Optional[int] = None, lead: str = TAGSET_LEAD,
                 more: str = TAGSET_MORE) -> List[str]:
    """The tagsets in use, a block each: the fields it holds, the rule its
    mode sets, and its values, so the model proposes the project's own
    spellings. Empty when nothing is governed. Nothing is enforced on a
    plan: a value outside a list is written as proposed and shown to the
    user as invalid, which is how the user learns the list is incomplete
    or the proposal wrong, so the block asks for the listed spellings
    rather than forbidding others."""
    groups: Dict[tuple, tuple] = {}

    def use(owner: str, t: Optional[dict], where: str):
        if t:
            groups.setdefault((owner, t['name']), (t, []))[1].append(where)

    for f in project.fields.values():
        use('', f.tagset, f.name)
    for name, t in project.metadata_tagsets.items():
        use('', t, f'document metadata {name}')
    for v in project.vocabs:
        for name, t in (v.get('tagsets') or {}).items():
            use(v['id'], t, f'entry field {name}')
    if not groups:
        return []
    lines = [lead]
    by_id = {v['id']: v['name'] for v in project.vocabs}
    for (owner, name), (t, where) in groups.items():
        label = f'"{name}"' + (f' (lexicon {by_id[owner]})' if owner else '')
        lines.append(f'  {label} on {", ".join(where)}. {mode_rule(t)}')
        vl = value_lines(t, max_values)
        if max_values is not None and len(t.get('values') or []) > max_values:
            vl[-1] += more
        lines.extend('    ' + line for line in vl)
    return lines


#: How a lexicon another project lends this one is marked wherever the
#: project's lexicons are listed.
BORROWED_MARK = " (another project's lexicon: read only here, words link to its entries)"


def lexicon_label(v: dict) -> str:
    """A lexicon's name as the project's lexicons are listed, marked when it
    is another project's."""
    return v['name'] + (BORROWED_MARK if v.get('borrowed') else '')


#: What the baseline and an orthography are, under the project's
#: orthographies in the chat prompt and the overview: a person who added the
#: name of their text's own orthography got a second row, empty on every word,
#: and asked why their text was not in it.
ORTHOGRAPHIES_NOTE = ('The baseline is the text as typed on the Baseline tab. An orthography is an additional row '
                      'under every word, with its own value for each word: it starts empty and is never filled from '
                      "the baseline on its own. Orthographies are set in the project's Settings, under Text and vocab.")


def render_overview(project: IgtProject, documents: List[dict], fill: Optional[Dict[str, Any]] = None,
                    rights: Optional[str] = None) -> str:
    """The project at a glance. ``fill`` (:func:`.queries.q_field_fill`) adds
    how many of a scope's items hold a value in each field, so an empty field
    is seen before it is searched (survey item 9). ``rights`` is a line on
    what the user may change in the project's own lexicons, after them."""
    lines = [f'Project "{project.name}"']
    for scope in SCOPES:
        fs = project.fields_by_scope(scope)
        if fs:
            lines.append(f'{scope} fields: ' + ', '.join(f.name + _filled(f, scope, fill) for f in fs))
    if not project.morpheme_layer_id:
        lines.append('No morpheme layer: words cannot be segmented in this project.')
    elif project.morphemes_hidden:
        lines.append(MORPHEMES_OFF_SAID)
    defaults = [f'{scope.lower()}: {f.name}' for scope in SCOPES for f in [project.gloss_field(scope)] if f]
    if defaults and len(project.fields) > len(defaults):
        lines.append('Treated as the gloss where a tool takes no field= (' + ', '.join(defaults) + ')')
    lines.extend(tagset_lines(project))
    lines.append('Orthographies: ' + (', '.join(project.orthographies) or '(none)'))
    lines.append(ORTHOGRAPHIES_NOTE)
    lines.append('Lexicons: ' + (', '.join(lexicon_label(v)
                                           + (f' (entry fields: {", ".join(vocab_field_summary(v))})' if v.get('fields') else '')
                                           for v in project.vocabs) or '(none)'))
    if rights:
        lines.append(rights)
    if project.document_metadata:
        lines.append('Document metadata fields: ' + ', '.join(project.document_metadata))
    lines.extend(overview_documents(documents, document_lines))
    return '\n'.join(lines)


def _filled(f, scope: str, fill: Optional[Dict[str, Any]]) -> str:
    """`` (120 of 992 words filled)``, `` (empty)``, or '' without counts."""
    if not fill:
        return ''
    n = fill['filled'].get(f.layer_id, 0)
    of = fill['of'].get(scope, 0)
    if not n:
        return ' (empty)'
    return f' ({n:,} of {of:,} {scope.lower()}s filled)'


def document_lines(documents: List[dict]) -> List[str]:
    """Each document named as document= reads it back: its name, quoted,
    its own in the project (ruling 5), or its id when it has none."""
    out = []
    for d in documents:
        mod = (d.get('time_modified') or '')[:10]
        out.append(f'  {plain_quote(d["name"]) if d.get("name") else d["id"]}' + (f'  modified={mod}' if mod else ''))
    return out


# --- cutting the text the way the editor does --------------------------------

def planned_word_count(project: 'IgtProject', text: str) -> int:
    """About how many words "Tokenize new text" gives ``text`` when a plan
    writes it, for a plan card's label: its runs without whitespace, none when
    the project has it off. The server makes the words themselves."""
    return len(text.split()) if project.tokenize_new_text else 0


def split_sentences(text: str) -> List[tuple]:
    """(begin, end) code-point ranges, one sentence per line (newline plus
    following whitespace is the boundary), as the editor does."""
    out = []
    i, n = 0, len(text)
    start = 0
    while i <= n:
        if i == n or text[i] == '\n':
            if text[start:i].strip():
                out.append((start, i))
            i += 1
            while i < n and text[i].isspace():
                i += 1
            start = i
        else:
            i += 1
    return out


