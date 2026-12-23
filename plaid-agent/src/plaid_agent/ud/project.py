"""The UD project and document, as the assistant's tools see them.

A plaid-ud project is three token layers over one baseline text, bound by the
shared roles every app agrees on:

    baseline        the text
    sentence        sentences, partitioning the text
    word            the SURFACE token, CoNLL-U's "token"
    syntactic-word  the annotated word, CoNLL-U's "word"

Annotation span layers (form, lemma, upos, xpos, features) hang off the
syntactic-word layer and are bound by UD's own ``config.ud.<key>`` flags. The
dependency relation layer hangs off the LEMMA span layer, so a dependency is a
relation between two lemma spans, with a self-relation for the root.

**The full-width rule.** A syntactic word always covers the whole of its
surface token, never a sub-range: "del" is two syntactic words both spanning
the same characters, told apart by ``precedence`` and by their Form span. So a
1:1 token has exactly one syntactic word with the same extent, and a
multi-word token has several. Never take a substring as a form.

**Addressing is CoNLL-U's own.** ``s3`` is the third sentence, ``s3.w2`` the
syntactic word whose CoNLL-U id is 2 in it, and ``s3.w1-2`` the multi-word
token spanning words 1 and 2. Those are the numbers a reader sees in the
rendered sentence and the numbers the HEAD column points at, so the model
never handles an id.
"""

import re
from dataclasses import dataclass, field as dc_field
from typing import Any, Dict, List, Optional, Tuple

from plaid_client import ROLES, find_by_role
from plaid_client.constraints import value_set_allows
from plaid_client.provenance import PROVENANCE_KEYS, prov_state
from plaid_client.workflows.igt.derive import precedence
from plaid_client.workflows.messages import setup_incomplete

from ..core.bidi import plain_quote, visible
from ..core.guidelines import Guideline, load as load_guidelines
from ..core.project import declares, find_layer, value_set_rules, word_ref  # noqa: F401  (re-exported: the tools import it from here)
from ..core.provenance import review_mark
from ..core.args import sentence_number
from ..core.refs import clip, read_ref, same_form
from ..core.tools import ToolError
# A lemma copied from its word's form is a rule's guess, stamped as the editor
# stamps it, so a parse may replace it (re-exported: the plan and shape import
# it from here).
from .lemma_rule import LEMMA_FROM_FORM  # noqa: F401
from ..core.tools import ValueRefusal

UD = 'ud'
MISSING = '_'

#: Span layers under the syntactic-word layer, by their ``config.ud`` flag.
SPAN_KEYS = ('form', 'lemma', 'upos', 'xpos', 'features')
#: The one span layer a word holds SEVERAL spans of: one per ``Key=Value``
#: pair, as the app writes and reads them (plaid-ud's ``updateAnnotation``,
#: the importer, the FEATS cell, Grew). FEATS is their join.
FEATURES = 'features'
#: The relation layer's flag, on the lemma span layer.
RELATION_KEY = 'dependency'
#: The ENHANCED relation layer's flag, beside it on the lemma span layer. The
#: assistant READS this layer and never writes it: see the note on
#: :func:`_enhanced_of`.
ENHANCED_KEY = 'enhancedDependency'
#: What marks a row of that layer a suppressor rather than an extra edge
#: (``metadata.suppress``, as plaid-ud's ``enhancedGraph.js`` writes it).
SUPPRESS_KEY = 'suppress'

UPOS_TAGS = ('ADJ', 'ADP', 'ADV', 'AUX', 'CCONJ', 'DET', 'INTJ', 'NOUN', 'NUM', 'PART',
             'PRON', 'PROPN', 'PUNCT', 'SCONJ', 'SYM', 'VERB', 'X')

UNIVERSAL_DEPRELS = (
    'acl', 'advcl', 'advmod', 'amod', 'appos', 'aux', 'case', 'cc', 'ccomp', 'clf', 'compound',
    'conj', 'cop', 'csubj', 'dep', 'det', 'discourse', 'dislocated', 'expl', 'fixed', 'flat',
    'goeswith', 'iobj', 'list', 'mark', 'nmod', 'nsubj', 'nummod', 'obj', 'obl', 'orphan',
    'parataxis', 'punct', 'ref', 'reparandum', 'root', 'vocative', 'xcomp')

OPEN, CLOSED = 'open', 'closed'


def normalize_feature(raw) -> Optional[Tuple[str, str, str]]:
    """``(key, value, "key=value")`` for a typed or stored pair, both halves
    trimmed, or None when there is no complete pair. plaid-ud's
    ``normalizeFeature`` (``src/utils/feats.js``), which every writer of a
    feature there goes through."""
    text = '' if raw is None else str(raw)
    if '=' not in text:
        return None
    key, value = text.split('=', 1)
    key, value = key.strip(), value.strip()
    if not key or not value:
        return None
    return key, value, f'{key}={value}'


def feats_order(pair: str) -> Tuple[str, str]:
    """Where a pair goes in FEATS: by feature name, case aside, then by the
    pair (``Number`` before ``NumType``), as plaid-ud's ``serializeFeats``
    writes the export."""
    return (pair.split('=', 1)[0].lower(), pair)


def feature_key(field: str, value) -> Optional[str]:
    """Which feature a span of ``field`` holding ``value`` is, for naming the
    span a plan writes to: a word holds one span per field, except features,
    where it holds one per pair. None for every other field."""
    if field != FEATURES:
        return None
    pair = normalize_feature(value)
    return pair[0] if pair else (value or '')


def feature_refusal(pair: str) -> Optional[str]:
    """What is wrong with a normalized pair, or None. plaid-ud's
    ``featureRefusal``: CoNLL-U spells no space inside either half."""
    return 'A feature name and value cannot contain spaces.' if re.search(r'\s', pair) else None


#: The fields CoNLL-U spells with no space that a plan writes besides FEATS,
#: as plaid-ud's ``spaceRefusal`` names them, each with a spelling that works.
_SPACE_FREE = {
    'upos': ('A UPOS value', 'Give one tag, e.g. PROPN.'),
    'xpos': ('An XPOS value', 'Give one tag with no space in it, e.g. VBD.'),
    'deprel': ('A dependency relation', 'Join a subtype with a colon, e.g. nsubj:pass.'),
}


def space_refusal(field: str, value) -> Optional[str]:
    """The refusal for a UPOS, XPOS or deprel value with a space in it, with
    the next step, or None. plaid-ud's ``spaceRefusal`` (REV-HFU-3): a lemma
    or a form may hold a space, and no other field is refused here."""
    named = _SPACE_FREE.get(field)
    if not named or not isinstance(value, str):
        return None
    if re.search(r'\s', value):
        return f'"{value}": {named[0]} cannot contain spaces. {named[1]}'
    # An empty part ('nmod:', 'obl::', ':poss'), which a closed list, reading
    # only the part before the first colon, let through (H3-1-3).
    if field == 'deprel' and re.search(r'^:|:$|::', value):
        return (f'"{value}": A dependency relation cannot start or end with a colon, or hold two in a '
                f'row. {named[1]}')
    return None




def _ud(cfg, key):
    return ((cfg or {}).get(UD) or {}).get(key)


def _vocab(cfg, fallback=()):
    """A layer's controlled vocabulary, or the fallback when it has none."""
    v = _ud(cfg, 'vocab')
    return list(v) if isinstance(v, list) and v else list(fallback)


def _mode(cfg) -> str:
    """Whether the vocabulary is a rule or a suggestion. Anything unrecognized,
    absent included, reads as open, exactly as the app reads it."""
    return CLOSED if _ud(cfg, 'vocabMode') == CLOSED else OPEN


def _descriptions(cfg) -> Dict[str, str]:
    raw = _ud(cfg, 'vocabDescriptions')
    return dict(raw) if isinstance(raw, dict) else {}


def _inventory(cfg) -> Dict[str, List[str]]:
    """The feature inventory as ``{Feature: [values]}``. Empty when the project
    has not set one, which the app reads as "every feature is allowed"."""
    raw = _ud(cfg, 'inventory')
    out: Dict[str, List[str]] = {}
    for entry in raw if isinstance(raw, list) else []:
        if isinstance(entry, dict) and entry.get('key'):
            out[entry['key']] = list(entry.get('values') or [])
    return out


# --- project ----------------------------------------------------------------

@dataclass
class UdProject:
    id: str
    name: str
    language: str
    text_layer_id: str
    sentence_layer_id: str
    token_layer_id: str          # role `word`: the surface token
    word_layer_id: str           # role `syntactic-word`: where annotations live
    span_layers: Dict[str, str]  # 'upos' -> layer id
    relation_layer_id: Optional[str]
    # The enhanced graph's layer, where the project has one (an older project
    # gains it the first time a maintainer opens a document). Read-only here.
    enhanced_relation_layer_id: Optional[str] = None
    vocab: Dict[str, Any] = dc_field(default_factory=dict)
    modes: Dict[str, str] = dc_field(default_factory=dict)
    descriptions: Dict[str, Dict[str, str]] = dc_field(default_factory=dict)
    # The project's own annotation manual. Loaded with the project because the
    # prompt names it every turn; see plaid_agent.core.guidelines.
    guidelines: List[Guideline] = dc_field(default_factory=list)
    #: The value-set rules stored on each field's layer, any app's, as core
    #: enforces them: 'upos', 'xpos', ... and 'deprel' for the tree's layer.
    value_sets: Dict[str, List[dict]] = dc_field(default_factory=dict)
    #: Whether the tree's layer holds the acyclic rule (plaid-ud declares it).
    acyclic: bool = False
    #: Every relation layer on the lemma layer, any app's. The Grew compiler
    #: reads "a relation layer of the lemma layer" as the tree or the enhanced
    #: graph only while these are the two.
    lemma_relation_layer_ids: List[str] = dc_field(default_factory=list)

    def allows(self, field: str, value) -> bool:
        """Whether the layer's stored rules take ``value`` once it is a
        person's: a machine value off a closed list is exempt only while it is
        unreviewed, so confirming it is refused."""
        return all(value_set_allows(c, value) for c in self.value_sets.get(field) or ())

    def read_layer_ids(self) -> List[str]:
        """The layers a document read has to carry, for ``?layers=``.

        A project may hold layers this app never parses: an IGT gloss or
        morpheme layer where the two apps share a project, anything with no UD
        meaning. Naming what is read keeps the server from fetching,
        serializing and compressing the rest.

        A layer carries its own content only when it is NAMED, so the text
        layer is here for the text body, each token layer for its tokens, and
        each annotation layer for its spans or relations.
        """
        ids = [self.text_layer_id, self.sentence_layer_id, self.token_layer_id,
               self.word_layer_id, *self.span_layers.values(), self.relation_layer_id,
               self.enhanced_relation_layer_id]
        return [i for i in dict.fromkeys(ids) if i]

    def layer(self, field: str) -> str:
        """The span layer id for an annotation field, by its UD name."""
        lid = self.span_layers.get(field)
        if not lid:
            raise ValueRefusal(f'This project has no {field} layer', kind='not-found')
        return lid

    def rule(self, field: str) -> str:
        """One line saying whether a field's vocabulary is a rule or a hint."""
        values = self.vocab.get(field) or []
        if not values:
            return f'{field}: no controlled vocabulary, any value is allowed'
        closed = self.modes.get(field) == CLOSED
        how = 'ONLY these values are allowed' if closed else 'these are the expected values, others are allowed'
        return f'{field}: {how}: ' + ', '.join(values)


def load_project(client, project_id: str) -> UdProject:
    p = client.projects.get(project_id)
    guidelines = load_guidelines(client, project_id)
    text_layer = find_by_role(p.get('text_layers'), ROLES.BASELINE)
    if not text_layer:
        raise setup_incomplete('no baseline text layer (not set up for UD?)')
    token_layers = text_layer.get('token_layers') or []
    sent = find_by_role(token_layers, ROLES.SENTENCE)
    token = find_by_role(token_layers, ROLES.WORD)
    word = find_by_role(token_layers, ROLES.SYNTACTIC_WORD)
    if not sent or not token or not word:
        raise setup_incomplete('no sentence, token or word layer (not set up for UD?)')

    span_layers: Dict[str, str] = {}
    configs: Dict[str, dict] = {}
    value_sets: Dict[str, List[dict]] = {}
    for sl in word.get('span_layers') or []:
        for key in SPAN_KEYS:
            if _ud(sl.get('config'), key) is True:
                span_layers[key] = sl['id']
                configs[key] = sl.get('config') or {}
                value_sets[key] = value_set_rules(sl)
    missing = [k for k in SPAN_KEYS if k not in span_layers]
    if missing:
        raise setup_incomplete('missing the ' + ', '.join(missing) + ' layer'
                               + ('s' if len(missing) > 1 else ''))

    relation_layer_id, relation_config = None, {}
    acyclic = False
    enhanced_layer_id = None
    lemma_relations: List[str] = []
    for sl in word.get('span_layers') or []:
        if sl['id'] != span_layers['lemma']:
            continue
        for rl in sl.get('relation_layers') or []:
            lemma_relations.append(rl['id'])
            if _ud(rl.get('config'), RELATION_KEY) is True:
                relation_layer_id, relation_config = rl['id'], rl.get('config') or {}
                value_sets['deprel'] = value_set_rules(rl)
                acyclic = declares(rl, 'acyclic')
            elif _ud(rl.get('config'), ENHANCED_KEY) is True:
                enhanced_layer_id = rl['id']
    if not relation_layer_id:
        raise setup_incomplete('no dependency relation layer')

    language = _ud(p.get('config'), 'language')
    return UdProject(
        id=p['id'], name=p['name'],
        language=language.strip() if isinstance(language, str) else '',
        text_layer_id=text_layer['id'], sentence_layer_id=sent['id'],
        token_layer_id=token['id'], word_layer_id=word['id'],
        span_layers=span_layers, relation_layer_id=relation_layer_id,
        enhanced_relation_layer_id=enhanced_layer_id,
        vocab={
            'upos': _vocab(configs.get('upos'), UPOS_TAGS),
            'xpos': _vocab(configs.get('xpos')),
            'deprel': _vocab(relation_config, UNIVERSAL_DEPRELS),
            'feats': _inventory(configs.get('features')),
        },
        modes={
            'upos': _mode(configs.get('upos')), 'xpos': _mode(configs.get('xpos')),
            'deprel': _mode(relation_config), 'feats': _mode(configs.get('features')),
        },
        descriptions={
            'upos': _descriptions(configs.get('upos')), 'xpos': _descriptions(configs.get('xpos')),
            'deprel': _descriptions(relation_config),
        },
        guidelines=guidelines,
        value_sets=value_sets, acyclic=acyclic, lemma_relation_layer_ids=lemma_relations,
    )


# --- document ---------------------------------------------------------------

@dataclass
class Span:
    id: str
    value: str
    metadata: Optional[dict]
    layer_id: str


@dataclass
class Word:
    """One CoNLL-U word line: a syntactic word, where every annotation lives."""
    id: str                       # the token id on the syntactic-word layer
    index: int                    # its CoNLL-U id within the sentence, 1-based
    form: str
    fields: Dict[str, Span]       # 'lemma' -> Span, for the single-valued span layers
    token: 'Token' = None         # the surface token it belongs to
    #: Its Features spans, one per ``Key=Value`` pair, in the layer's order.
    features: List[Span] = dc_field(default_factory=list)
    head: Optional[int] = None    # the CoNLL-U id of its head, 0 for the root
    deprel: Optional[str] = None
    relation_id: Optional[str] = None
    relation_metadata: Optional[dict] = None
    #: This word's heads in the ENHANCED graph, ``[(head id, relation)]`` as
    #: CoNLL-U's DEPS column writes them. Empty where the sentence says
    #: nothing about the enhanced graph, which means it equals its tree.
    enhanced: List[Tuple[int, str]] = dc_field(default_factory=list)
    #: The suppressor lying over this word's basic relation, if there is one:
    #: the first row over its pair, as plaid-ud's ``suppressorFor`` answers.
    #: It belongs to that relation and goes when it goes: left behind it would
    #: suppress nothing, and would quietly suppress the next relation drawn
    #: over the same pair.
    suppressor_id: Optional[str] = None
    #: The enhanced layer's EXTRA edges INTO this word, ``[(head id, relation
    #: id)]``. An extra edge is a row of the enhanced layer in its own right,
    #: so unlike the tree's relation it has an id a write can name, and unlike
    #: a suppressor it is an arc. ``enhanced`` is what a reader prints, this is
    #: what a writer names.
    extra_edges: List[Tuple[int, str]] = dc_field(default_factory=list)
    #: Whether an extra edge of the enhanced graph that is not a machine's
    #: guess has this word at either end: somebody read its lemma to draw it.
    vouched_extra: bool = False
    #: A stand-in for a surface token that has no UD word yet (another app
    #: made it): the one word the first write on it makes, with no annotation
    #: and an id that is no token's, as plaid-ud's sentenceRows.js shows it.
    #: A plan that writes to it makes it (``virtual_at``, plan.py ``_word``).
    virtual: bool = False

    def spans(self, name: str) -> List[Span]:
        """The word's spans of one field that hold a value: every feature
        pair for ``features``, at most one span for any other field."""
        if name == FEATURES:
            return sorted((sp for sp in self.features if sp.value), key=lambda sp: feats_order(sp.value))
        sp = self.fields.get(name)
        return [sp] if sp and sp.value else []

    def all_spans(self) -> List[Tuple[str, Span]]:
        """``(field, span)`` for every span the word holds, valueless ones
        included."""
        return list(self.fields.items()) + [(FEATURES, sp) for sp in self.features]

    def feature_span(self, key: str) -> Optional[Span]:
        """The span holding this feature, or None."""
        return next((sp for sp in self.features
                     if (normalize_feature(sp.value) or (None,))[0] == key), None)

    def value(self, name: str) -> str:
        """A field's value. FEATS is the word's pairs joined by ``|``, sorted
        as the app's export sorts them."""
        return '|'.join(sp.value for sp in self.spans(name))

    def marked(self, name: str) -> str:
        """A field's value with its review mark, or ``_`` when it is empty.
        Each feature pair carries its own mark, since each is its own span."""
        found = self.spans(name)
        if not found:
            return MISSING
        return '|'.join(sp.value + review_mark(sp.metadata) for sp in found)

    @property
    def is_part_of_mwt(self) -> bool:
        return bool(self.token and len(self.token.words) > 1)


@dataclass
class Token:
    """A surface token. One syntactic word usually, several for a multi-word
    token, all of them covering exactly the same characters."""
    id: str
    begin: int
    end: int
    surface: str
    words: List[Word] = dc_field(default_factory=list)
    metadata: dict = dc_field(default_factory=dict)

    @property
    def ref_range(self) -> str:
        """``w2`` for a plain token, ``w1-2`` for a multi-word one."""
        if len(self.words) == 1:
            return f'w{self.words[0].index}'
        return f'w{self.words[0].index}-{self.words[-1].index}'


@dataclass
class Sentence:
    id: str
    index: int
    begin: int
    end: int
    text: str
    tokens: List[Token] = dc_field(default_factory=list)
    metadata: dict = dc_field(default_factory=dict)
    #: Whether this sentence's enhanced graph differs from its tree, which is
    #: what the stored layer holds: no rows means the two are the same, and
    #: the DEPS column is then left off the read entirely.
    has_enhanced: bool = False

    @property
    def words(self) -> List[Word]:
        return [w for t in self.tokens for w in t.words]

    def word(self, index: int) -> Optional[Word]:
        for w in self.words:
            if w.index == index:
                return w
        return None


@dataclass
class UdDoc:
    id: str
    name: str
    text_id: Optional[str]
    body: str
    sentences: List[Sentence]
    metadata: dict
    version: Optional[int]
    #: The enhanced layer's suppressors, by the pair of lemma spans each lies
    #: over, every row in the layer's order. What a writer of a BASIC relation
    #: has to look in, since a suppressor belongs to the relation under it.
    #: A pair can hold more than one row, and a split takes them all, as the
    #: editor's ``relationsCrossing`` does.
    suppressors: Dict[Tuple[str, str], List[str]] = dc_field(default_factory=dict)
    #: The sentences holding no word, as ``(id, begin, end)`` in order. They
    #: have no number and are not in ``sentences``, as the app shows no row
    #: for them. A merge across one takes it in.
    wordless: List[Tuple[str, int, int]] = dc_field(default_factory=list)
    #: Each wordless sentence's metadata, by its id: the fields a merge across
    #: it deletes.
    wordless_metadata: Dict[str, dict] = dc_field(default_factory=dict)
    #: How a sentence names the document: quoted, an inner quote escaped
    #: (core.bidi.qname), which document= reads back. Set by the workspace
    #: that loads it.
    label: Optional[str] = dc_field(default=None, repr=False, compare=False)

    @property
    def quoted(self) -> str:
        return self.label or plain_quote(self.name)

    def suppressor_over(self, source_span_id: str, target_span_id: str) -> Optional[str]:
        """The suppressor over this pair of lemma spans, if there is one: the
        first row, as plaid-ud's ``suppressorFor`` answers, which is the one a
        head write there takes with it."""
        if not source_span_id or not target_span_id:
            return None
        return next(iter(self.suppressors.get((source_span_id, target_span_id)) or ()), None)

    @property
    def word_count(self) -> int:
        return sum(len(s.words) for s in self.sentences)

    def find(self, entity_id: str):
        """The sentence, token or word with this id, or None. For turning a
        query hit or a comment's anchor back into something addressable."""
        for s in self.sentences:
            if s.id == entity_id:
                return s
            for t in s.tokens:
                if t.id == entity_id:
                    return t
                for w in t.words:
                    if w.id == entity_id:
                        return w
        return None


def _spans_by_token(token_layer, span_layers: Dict[str, str]) -> Tuple[Dict[str, Dict[str, Span]],
                                                                         Dict[str, List[Span]]]:
    """``(token id -> {field name: Span}, token id -> [feature Span])`` over
    the project's span layers. Features are a list: a word holds one span per
    pair, and keeping one per field read only the last of them."""
    by_id = {lid: name for name, lid in span_layers.items()}
    out: Dict[str, Dict[str, Span]] = {}
    feats: Dict[str, List[Span]] = {}
    for sl in token_layer.get('span_layers') or []:
        name = by_id.get(sl['id'])
        if not name:
            continue
        for sp in sl.get('spans') or []:
            for tid in sp.get('tokens') or []:
                span = Span(sp['id'], sp.get('value') if sp.get('value') is not None else '',
                            sp.get('metadata'), sl['id'])
                if name == FEATURES:
                    feats.setdefault(tid, []).append(span)
                else:
                    out.setdefault(tid, {})[name] = span
    return out, feats


def _relations(token_layer, relation_layer_id: Optional[str]) -> List[dict]:
    for sl in token_layer.get('span_layers') or []:
        for rl in sl.get('relation_layers') or []:
            if rl['id'] == relation_layer_id:
                return list(rl.get('relations') or [])
    return []


VIRTUAL_PREFIX = 'virtual:'


def virtual_word_id(token_id: str) -> str:
    """The stand-in word's id for a surface token with no UD word, the app's
    own (sentenceRows.js ``virtualWord``)."""
    return f'{VIRTUAL_PREFIX}{token_id}'


def is_virtual(word_id) -> bool:
    """Whether ``word_id`` names a stand-in word (no UD word yet)."""
    return isinstance(word_id, str) and word_id.startswith(VIRTUAL_PREFIX)


def virtual_at(project: 'UdProject', doc: 'UdDoc', word: 'Word') -> Dict[str, Any]:
    """Where the UD word a stand-in stands for is made, and what it starts
    with, as the editor makes it (ConlluDocument ``_makeWords``): over its
    token's extent, first among its words, with its lemma copied from its form
    (``LEMMA_FROM_FORM``)."""
    return {'layer_id': project.word_layer_id, 'text_id': doc.text_id, 'lemma_layer_id': project.layer('lemma'),
            'begin': word.token.begin, 'end': word.token.end, 'form': word.form}


def load_document(client, project: UdProject, document_id: str) -> UdDoc:
    raw = client.documents.get(document_id, include_body=True,
                               layers=project.read_layer_ids())
    return parse_document(raw, project)


def parse_document(raw: dict, project: UdProject) -> UdDoc:
    tl, word_layer = find_layer(raw.get('text_layers'), project.word_layer_id)
    _, token_layer = find_layer(raw.get('text_layers'), project.token_layer_id)
    _, sent_layer = find_layer(raw.get('text_layers'), project.sentence_layer_id)
    text = (tl or {}).get('text') or {}
    body = text.get('body') or ''
    chars = list(body)
    if not word_layer or not token_layer or not sent_layer:
        return UdDoc(raw['id'], raw.get('name') or '', text.get('id'), body, [],
                     raw.get('metadata') or {}, raw.get('version'))

    spans, feats = _spans_by_token(word_layer, project.span_layers)
    # The syntactic words of one surface token share its extent exactly (the
    # full-width rule), so the extent is the key, and `precedence` is the only
    # thing that orders them.
    words_at: Dict[Tuple[int, int], List[dict]] = {}
    for w in word_layer.get('tokens') or []:
        words_at.setdefault((w['begin'], w['end']), []).append(w)
    # A word that stores no precedence reads after every one that does, as
    # core orders tokens (begin, precedence nulls last, end, id) (R4-1-2).
    for group in words_at.values():
        group.sort(key=lambda w: (precedence(w), w['id']))

    tokens = sorted(token_layer.get('tokens') or [], key=lambda t: (t['begin'], t['end']))
    by_lemma_span: Dict[str, Word] = {}
    sentences: List[Sentence] = []
    wordless: List[Tuple[str, int, int]] = []
    wordless_metadata: Dict[str, dict] = {}
    ti = 0
    for s in sorted(sent_layer.get('tokens') or [], key=lambda t: t['begin']):
        while ti < len(tokens) and tokens[ti]['begin'] < s['begin']:
            ti += 1
        sent_tokens: List[Token] = []
        index = 1
        k = ti
        while k < len(tokens) and tokens[k]['begin'] < s['end']:
            t = tokens[k]
            k += 1
            if t['end'] > s['end']:
                continue
            surface = ''.join(chars[t['begin']:t['end']])
            tok = Token(id=t['id'], begin=t['begin'], end=t['end'], surface=surface,
                        metadata=t.get('metadata') or {})
            stored = words_at.get((t['begin'], t['end']), [])
            if not stored:
                # No UD word yet: the stand-in the app's grid and export show.
                tok.words.append(Word(id=virtual_word_id(t['id']), index=index, form=surface, fields={},
                                      token=tok, virtual=True))
                index += 1
            for w in stored:
                fields = spans.get(w['id'], {})
                form = fields['form'].value if fields.get('form') and fields['form'].value else surface
                word = Word(id=w['id'], index=index, form=form, fields=fields, token=tok,
                            features=feats.get(w['id'], []))
                index += 1
                tok.words.append(word)
                if fields.get('lemma'):
                    by_lemma_span[fields['lemma'].id] = word
            sent_tokens.append(tok)
        if not sent_tokens:
            # No words, so no number: plaid-ud gives such a sentence no row
            # (sentenceRows.js `sentenceHoldsWords`), and the rows after it
            # number on without a gap. The mirror test holds the two together.
            wordless.append((s['id'], s['begin'], s['end']))
            wordless_metadata[s['id']] = s.get('metadata') or {}
            continue
        sentences.append(Sentence(
            id=s['id'], index=len(sentences) + 1, begin=s['begin'], end=s['end'],
            text=''.join(chars[s['begin']:s['end']]).strip(),
            tokens=sent_tokens, metadata=s.get('metadata') or {}))

    # Dependencies are relations between LEMMA spans. A self-relation is the
    # root, which CoNLL-U writes as head 0.
    basic = _relations(word_layer, project.relation_layer_id)
    for rel in basic:
        target = by_lemma_span.get(rel.get('target'))
        source = by_lemma_span.get(rel.get('source'))
        if target is None:
            continue
        target.head = 0 if source is target else (source.index if source else None)
        target.deprel = rel.get('value') or None
        target.relation_id = rel.get('id')
        target.relation_metadata = rel.get('metadata')
    suppressors = _read_enhanced(word_layer, project, basic, by_lemma_span, sentences)
    return UdDoc(raw['id'], raw.get('name') or '', text.get('id'), body, sentences,
                 raw.get('metadata') or {}, raw.get('version'), suppressors, wordless,
                 wordless_metadata=wordless_metadata)


def _read_enhanced(word_layer, project: UdProject, basic: List[dict],
                   by_lemma_span: Dict[str, Word],
                   sentences: List[Sentence]) -> Dict[Tuple[str, str], List[str]]:
    """Fill in each word's heads in the ENHANCED graph, where the sentence has
    one.

    The stored layer holds only what DIFFERS from the tree (plaid-ud
    ``src/domain/enhancedGraph.js``, which is the one reading of this rule and
    what this ports): an EXTRA edge is an ordinary relation, and a SUPPRESSOR
    is a valueless relation over the same pair as a basic one, saying the
    enhanced graph leaves that one out. The graph is the tree, less what is
    suppressed, plus the extras, and a sentence with no rows has a graph equal
    to its tree.

    READ-ONLY, by ruling (2026-09-21): the assistant shows and cites the
    enhanced graph and has no tool that changes it. What its head ops owe the
    layer is tidying the suppressors around a basic relation they move or
    delete, and moving a relabel (a suppressor and the extras over its pair)
    to a new head with its relation, which is why the map of them comes back
    from here.
    """
    rows = _relations(word_layer, project.enhanced_relation_layer_id)
    if not rows:
        return {}
    suppressed: Dict[Tuple[str, str], List[str]] = {}
    for r in rows:
        if _suppresses(r):
            suppressed.setdefault((r.get('source'), r.get('target')), []).append(r['id'])
    basic_by_target = {r.get('target'): r for r in basic}
    extras: Dict[str, List[Tuple[int, str]]] = {}
    # The same extras by relation ID rather than deprel, which is what a write
    # naming one needs (a split deletes the extras it would leave spanning two
    # sentences, as the editor does).
    extra_ids: Dict[str, List[Tuple[int, str]]] = {}
    touched = set()
    for row in rows:
        target = by_lemma_span.get(row.get('target'))
        source = by_lemma_span.get(row.get('source'))
        if target is None:
            continue
        touched.add(target.id)
        if _suppresses(row):
            continue
        if prov_state(row.get('metadata')) != 'machine':
            target.vouched_extra = True
            if source is not None:
                source.vouched_extra = True
        head = 0 if source is target else (source.index if source else None)
        if head is None:
            continue
        # A row with no label is still an edge a split takes with it, but DEPS
        # has nothing to write for it and the app's export leaves it out.
        if row.get('value'):
            extras.setdefault(target.id, []).append((head, row['value']))
        if row.get('id'):
            extra_ids.setdefault(target.id, []).append((head, row['id']))
    for s in sentences:
        words = s.words
        if not any(w.id in touched for w in words):
            continue
        s.has_enhanced = True
        for w in words:
            edges: List[Tuple[int, str]] = []
            w.extra_edges = extra_ids.get(w.id, [])
            lemma = w.fields.get('lemma')
            rel = basic_by_target.get(lemma.id) if lemma else None
            if rel is not None:
                over = suppressed.get((rel.get('source'), rel.get('target')))
                w.suppressor_id = over[0] if over else None
            if w.head is not None and w.deprel and rel is not None and not w.suppressor_id:
                edges.append((w.head, w.deprel))
            edges += extras.get(w.id, [])
            # One head and relation once, in DEPS order: the same edge can be
            # held twice, as a basic relation nothing suppresses and as a row
            # of the enhanced layer saying the same thing.
            w.enhanced = sorted(dict.fromkeys(edges))
    return suppressed


def _suppresses(row: dict) -> bool:
    return ((row.get('metadata') or {}).get(SUPPRESS_KEY)) is True


def deps_of(w: Word) -> str:
    """One word's DEPS value: every head the enhanced graph gives it, or ``_``
    where it gives it none."""
    return '|'.join(f'{h}:{rel}' for h, rel in w.enhanced) or MISSING


# --- addressing -------------------------------------------------------------

BAD_REF = ('use s<n> for a sentence, s<n>.w<n> for a word (its CoNLL-U id within the sentence), '
           's<n>.w<n>-<n> for a multi-word token, or s<n>."form" for the word spelled so')


def parse_ref(ref: str) -> Tuple[int, Optional[int], Optional[int]]:
    """``s3`` -> (3, None, None); ``s3.w2`` -> (3, 2, None); ``s3.w1-2`` -> (3, 1, 2).
    Read as :mod:`core.refs` reads one, so ``S3:2`` is ``s3.w2``. A word named
    by its form has no numbers until :func:`resolve` finds it."""
    r = read_ref(ref, 'w', ranged=True)
    if r is None or r.by_form:
        raise ValueRefusal(f'Bad reference "{ref}": {BAD_REF} (e.g. s3.w2, s3.w1-2)', kind='invalid-argument')
    return r.sentence, r.parts[0], r.until


def words_listing(s: 'Sentence', limit: int = 12) -> str:
    """A sentence's words as a refusal names them, each with the address a
    tool takes: ``w1 "Vamos", w2-3 "al" (w2 "a", w3 "el"), w4 "mar"``."""
    out = []
    for t in s.tokens:
        if len(t.words) > 1:
            out.append(f'{t.ref_range} "{clip(t.surface)}" ('
                       + ', '.join(f'w{w.index} "{clip(w.form)}"' for w in t.words) + ')')
        else:
            out.extend(f'w{w.index} "{clip(w.form)}"' for w in t.words)
    if len(out) > limit:
        out = out[:limit - 1] + ['…', out[-1]]
    return ', '.join(out)


def has_words(s: 'Sentence', lead: str = 'sentence') -> str:
    n = len(s.words)
    return f'{lead} s{s.index} has {n} word{"s" if n != 1 else ""}: {words_listing(s)}'


def example_ref(doc: 'UdDoc') -> str:
    """A reference into ``doc`` that names a real word, for a refusal to show."""
    for s in doc.sentences:
        for w in s.words[1:2] or s.words[:1]:
            return f' In {doc.quoted}, s{s.index}.w{w.index} is "{clip(w.form)}".'
    return ''


def _by_form(s: 'Sentence', ref: str, r) -> Any:
    words = [w for w in s.words if same_form(r.form, w.form)]
    if not words:
        words = [t for t in s.tokens if len(t.words) > 1 and same_form(r.form, t.surface)]
    if r.nth is not None:
        if 1 <= r.nth <= len(words):
            return words[r.nth - 1]
        raise ValueRefusal(f'{ref}: s{s.index} has {len(words)} word(s) spelled "{clip(r.form)}", '
                           f'so there is no #{r.nth}. {has_words(s, "Sentence")}.', kind='not-found')
    if len(words) == 1:
        return words[0]
    if not words:
        raise ValueRefusal(f'{ref}: s{s.index} has no word "{clip(r.form)}". '
                           f'{has_words(s, "Sentence")}.', kind='not-found')
    addrs = [f's{s.index}.{x.ref_range}' if isinstance(x, Token) else f's{s.index}.w{x.index}' for x in words]
    raise ValueRefusal(f'{ref}: s{s.index} has {len(words)} words spelled "{clip(r.form)}": '
                       + ', '.join(addrs) + '. Name one by its number.', kind='ambiguous')


def _check_form(s: 'Sentence', ref: str, thing, form: str) -> None:
    """The form given beside a number has to be the one there. A word inside
    a multi-word token answers to its token's text too: "s1.w2 (al)" says the
    same as "s1.w2"."""
    if isinstance(thing, Token):
        if same_form(form, thing.surface) or any(same_form(form, w.form) for w in thing.words):
            return
        have = thing.surface
    else:
        if same_form(form, thing.form) or (len(thing.token.words) > 1 and same_form(form, thing.token.surface)):
            return
        have = thing.form
    where = [f's{s.index}.w{w.index}' for w in s.words if same_form(form, w.form)]
    raise ValueRefusal(f'{ref}: s{s.index}.{thing.ref_range if isinstance(thing, Token) else "w" + str(thing.index)} '
                       f'is "{clip(have)}", not "{clip(form)}"'
                       + (f' ("{clip(form)}" is {", ".join(where)})' if where else '')
                       + '. Name the word by its number, as read_document shows it.', kind='not-found')


def resolve(doc: UdDoc, ref: str):
    """-> Sentence | Word | Token for a positional reference into ``doc``."""
    r = read_ref(ref, 'w', ranged=True)
    if r is None:
        raise ValueRefusal(f'Bad reference "{ref}": {BAD_REF} (e.g. s3.w2, s3.w1-2).' + example_ref(doc),
                           kind='invalid-argument')
    si, a, b = r.sentence, r.parts[0], r.until
    if not 1 <= si <= len(doc.sentences):
        raise ValueRefusal(f'{ref}: document {doc.quoted} has {len(doc.sentences)} sentences', kind='not-found')
    s = doc.sentences[si - 1]
    if r.by_form:
        return _by_form(s, ref, r)
    if a is None:
        return s
    if b is None or b == a:
        w = s.word(a)
        if w is None:
            raise ValueRefusal(f'{ref}: {has_words(s)}.', kind='not-found')
        if r.form:
            _check_form(s, ref, w, r.form)
        return w
    for t in s.tokens:
        if t.words and t.words[0].index == a and t.words[-1].index == b:
            if r.form:
                _check_form(s, ref, t, r.form)
            return t
    raise ValueRefusal(f'{ref}: sentence s{si} has no multi-word token spanning words {a} to {b}. '
                       f'Its words: {words_listing(s)}.', kind='not-found')


# --- rendering ---------------------------------------------------------------

COLUMNS = ('ID', 'FORM', 'LEMMA', 'UPOS', 'XPOS', 'FEATS', 'HEAD', 'DEPREL')
#: The enhanced graph's column, added to a sentence that has one of its own.
#: A treebank that never touches the enhanced graph reads exactly as before.
DEPS = 'DEPS'
ALL_COLUMNS = COLUMNS + (DEPS,)


def columns_of(s: Sentence) -> Tuple[str, ...]:
    return ALL_COLUMNS if s.has_enhanced else COLUMNS


def _rows(s: Sentence) -> List[List[str]]:
    """One CoNLL-U-shaped row per surface token and per word, in reading order.
    A multi-word token gets its range line first, with empty annotation columns,
    exactly as CoNLL-U writes it."""
    width = len(columns_of(s))
    rows: List[List[str]] = []
    for t in s.tokens:
        if len(t.words) > 1:
            rows.append([f'{t.words[0].index}-{t.words[-1].index}', t.surface]
                        + [MISSING] * (width - 2))
        for w in t.words:
            head = MISSING if w.head is None else str(w.head)
            deprel = w.deprel or MISSING
            if w.deprel and w.relation_metadata is not None:
                deprel += review_mark(w.relation_metadata)
            row = [str(w.index), w.form, w.marked('lemma'), w.marked('upos'),
                   w.marked('xpos'), w.marked('features'), head, deprel]
            if s.has_enhanced:
                row.append(deps_of(w))
            rows.append(row)
    return [[visible(c) for c in r] for r in rows]


#: The line a read prints the stored ``sent_id`` under, beside the positional
#: ref, and the prefix read_document takes it back with ("sent_id=a3").
STORED_SENT_ID = 'stored sent_id'
SENT_ID_PREFIX = 'sent_id='


def by_stored_sent_id(doc: 'UdDoc', item: Any) -> Optional[int]:
    """The number of the sentence a ``sentences`` item names by its stored
    ``sent_id``, or None when the item is not that kind. ``"sent_id=12"``
    always means the stored id, so a numeric one cannot be read as a place. A
    bare item that is no positional ref ("a3") is looked up too. Raises
    ValueError when the stored id names no sentence."""
    text = str(item).strip()
    explicit = text.lower().replace(' ', '').startswith(SENT_ID_PREFIX)
    if explicit:
        text = text.split('=', 1)[1].strip()
        if not text:
            raise ValueRefusal(f'"{item}" names no sent_id: write the stored id after it, as "sent_id=a3".',
                               kind='invalid-argument')
    else:
        try:
            sentence_number(item, 'sentences')
            return None
        except ValueError:
            pass
    # A sentence that stores no sent_id is never found by one.
    found = [s.index for s in doc.sentences
             if (stored := str(s.metadata.get('sent_id') or '').strip()) and stored == text]
    if not found and not explicit:
        return None
    if len(found) == 1:
        return found[0]
    if found:
        raise ValueRefusal(f'"{text}" is the stored sent_id of {len(found)} sentences in {doc.quoted}: '
                           + ', '.join(f's{n}' for n in found) + '. Read them by those refs.', kind='ambiguous')
    raise ValueRefusal(f'No sentence in {doc.quoted} has the stored sent_id "{text}". A read prints it as '
                       f'"# {STORED_SENT_ID} = ...", beside the ref (s3) that every tool takes.', kind='not-found')


def _comment_lines(metadata: Dict[str, Any], less: Tuple[str, ...] = ()) -> List[str]:
    """Metadata as CoNLL-U comments: ``# key = value``, and ``# key`` alone
    (``# newpar``) for one the import stored as true."""
    out = []
    for k in sorted(metadata):
        v = metadata[k]
        if k in less or k in PROVENANCE_KEYS:
            continue
        if v is True:
            out.append(f'# {visible(k)}')
        elif isinstance(v, str) and v:
            out.append(f'# {visible(k)} = {visible(v)}')
    return out


def render_sentence(s: Sentence, *, header: bool = True) -> str:
    """One sentence as CoNLL-U rows, tab-separated as CoNLL-U itself is (an
    aligned layout cost nearly twice the characters, and a read is paid for
    in the model's context). ``~`` after a value means a machine made it and
    nobody has confirmed it, ``^`` means a contributor's unreviewed work."""
    rows = _rows(s)
    out = []
    if header:
        # The renderer owns these two: `sent_id` is the address the model must
        # use to refer to the sentence, whatever the corpus called it.
        out.append(f'# sent_id = s{s.index}')
        # The treebank's own id, which the export writes and a user may quote.
        stored = s.metadata.get('sent_id')
        if isinstance(stored, str) and stored.strip():
            out.append(f'# {STORED_SENT_ID} = {visible(stored.strip())}')
        out.append(f'# text = {visible(s.text)}')
        out += _comment_lines(s.metadata, ('sent_id', 'text'))
    out.append('\t'.join(columns_of(s)))
    for r in rows:
        out.append('\t'.join(r))
    return '\n'.join(out)


def render_document(doc: UdDoc, *, from_sentence: int = None, to_sentence: int = None, shown_out: list = None,
                    indexes: Optional[List[int]] = None, budget: Optional[int] = None,
                    label: Optional[str] = None) -> str:
    """A document as the model reads it.

    Either a RANGE, which keeps a long document inside one tool result without
    the model losing where it is, or an explicit list of sentence ``indexes``,
    which is what a reader wants once it knows where to look: a long document
    otherwise costs one call per page, and paging is the whole step budget.

    ``budget`` is the most characters the result may hold. Sentences are
    rendered until it is spent, and the header says which were shown and
    where to continue: cutting the text off mid-sentence under a header that
    promised forty left the model to work out what it had got.

    ``label`` names the document in the header, quoted (``"Viaje" (ud2)``
    where another document shares the name), or its quoted name.
    """
    sentences = doc.sentences
    head = label or doc.quoted
    out = [f'Document {head} ({len(sentences)} sentences, {doc.word_count} words)']
    out += _comment_lines(doc.metadata)
    if not sentences:
        out.append('The document has no sentences yet: it has not been tokenized.')
        return '\n'.join(out)

    if indexes is not None:
        picked = [i for i in indexes if 1 <= i <= len(sentences)]
        if not picked:
            out.append('None of those sentences exist.')
            return '\n'.join(out)
        wanted = picked
    else:
        lo = max(1, from_sentence or 1)
        hi = min(len(sentences), to_sentence or len(sentences))
        wanted = list(range(lo, hi + 1))
        if not wanted:
            # The words igt's read answers with.
            raise ToolError(f'The document has only {len(sentences)} sentences: from_sentence={lo} is past the '
                            f'end.' if lo > len(sentences) else
                            f'to_sentence={to_sentence} comes before from_sentence={lo}.', kind='invalid-argument')

    rendered: List[str] = []
    shown: List[int] = []
    used = sum(len(line) + 1 for line in out) + 200  # the header line to come
    for i in wanted:
        text = render_sentence(sentences[i - 1])
        if budget is not None and shown and used + len(text) + 1 > budget:
            break
        rendered.append(text)
        shown.append(i)
        used += len(text) + 1

    if shown_out is not None:
        shown_out.extend(shown)
    left = [i for i in wanted if i not in shown]
    if indexes is not None:
        head = 'Showing sentences ' + ', '.join(str(i) for i in shown) + '.'
        if left:
            head += (f' Sentences {", ".join(str(i) for i in left)} did not fit: ask for them in '
                     f'another call.')
    else:
        head = f'Showing sentences {shown[0]} to {shown[-1]}'
        if left:
            head += (f' of the {wanted[0]} to {wanted[-1]} asked for: the rest did not fit. Continue '
                     f'with from_sentence={left[0]}.')
        elif shown[0] > 1 or shown[-1] < len(sentences):
            head += '.'
        else:
            head = ''
    if head:
        out.append(head)
    for text in rendered:
        out.append('')
        out.append(text)
    return '\n'.join(out)


# --- a hit in its context ---------------------------------------------------

KWIC_SIDE = 40


def kwic(doc: UdDoc, s: Sentence, w: Word, side: int = KWIC_SIDE) -> str:
    """The word in its sentence, bracketed, with up to ``side`` characters
    either way: what a search hit needs to be read. A sentence prefix hid the
    hit whenever it fell past the cut."""
    t = w.token
    left = doc.body[max(s.begin, t.begin - side):t.begin]
    right = doc.body[t.end:min(s.end, t.end + side)]
    text = (('…' if t.begin - side > s.begin else '') + left + '[' + t.surface + ']' + right
            + ('…' if t.end + side < s.end else ''))
    return ' '.join(text.split())
