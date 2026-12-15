"""What plaid-models reads off a project: whether it is an IGT project,
which of its fields have trained models switched on, its IGT layers, and its gloss
fields, found by role and named by id.

The layer a speech-to-text model writes is the baseline text layer's token
layer with the ``time-alignment`` role: its tokens are the recording's
segments, each a stretch of the text with ``timeBegin`` and ``timeEnd``.

A gloss field is a Morpheme-scope span layer whose stored Lexicon field
(``config.igt.lexiconField``) holds the ``gloss`` role in the project's
vocabularies, as plaid-convert's ``fieldRolesOf`` reads it. A field's name
is never read for what it is.

A tag field is any other Word-scope span layer of the word token layer or
Morpheme-scope span layer of the morpheme token layer: every one is listed,
the gloss fields alone excepted, by id.
"""

from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple

from plaid_client.roles import ROLES, find_by_role
from plaid_client.workflows.igt.config import (CORE_VOCAB_FIELDS, normalize_vocab_fields, read_igt,
                                               read_lexicon_field, read_scope, read_vocab_fields)

#: ``config.igt.trainedModels``: the switches the app writes, one per field,
#: ``{"fields": {"<layer id>": true}}``. A field not mapped to exactly true is off.
SWITCH_KEY = 'trainedModels'
#: ``config.igt.trainedModelsStatus``: what the trainer publishes for the app.
#: A key of its own, so the app's write of the switch and the trainer's write
#: of the status never replace each other (a config write sets one whole key).
STATUS_KEY = 'trainedModelsStatus'
#: ``config.igt.trainedModelsSplit``: a maintainer's overrides of the split,
#: ``{document id: "train" | "held-out"}``, written by the app. A key of its
#: own, for the same reason.
SPLIT_KEY = 'trainedModelsSplit'

GLOSS_ROLE = 'gloss'
#: ``config.igt.language`` on a translation field's span layer: the BCP 47 tag
#: of the language its translations are in, written by the app once a person
#: confirmed it.
LANGUAGE_KEY = 'language'
TRANSLATION_ROLE = 'translation'


def is_igt(config) -> bool:
    """Whether the project is a Plaid IGT project (``config.igt.initialized``)."""
    return read_igt(config, 'initialized') is True


def enabled_fields(config) -> set:
    """The layer ids of the fields a model is trained for:
    ``config.igt.trainedModels`` is ``{"fields": {"<layer id>": true}}``, and a
    field is on only when its id maps to exactly true. Anything else is off."""
    switch = read_igt(config, SWITCH_KEY)
    fields = switch.get('fields') if isinstance(switch, dict) else None
    if not isinstance(fields, dict):
        return set()
    return {k for k, v in fields.items() if isinstance(k, str) and v is True}


def field_enabled(config, field_id: str) -> bool:
    """Whether a model is trained for the field with this layer id."""
    return field_id in enabled_fields(config)


def read_overrides(config) -> Dict[str, str]:
    """The split overrides a project's config holds (split.clean_overrides)."""
    from .split import clean_overrides
    return clean_overrides(read_igt(config, SPLIT_KEY))


def entry_roles_by_key(vocabs) -> Dict[str, str]:
    """Each entry field's role by name over the project's vocabularies, the
    twin of plaid-convert's ``entryRolesByKey``: the core fields' roles,
    then what the first vocabulary to declare a field says of it (a field
    declared without a role has none)."""
    out = {f['name']: f['role'] for f in CORE_VOCAB_FIELDS if f.get('role')}
    declared: Dict[str, Optional[str]] = {}
    for v in vocabs or []:
        raw = read_vocab_fields((v or {}).get('config')) or {}
        if not isinstance(raw, dict):
            continue
        for f in normalize_vocab_fields(raw):
            if f['name'] in raw and f['name'] not in declared:
                declared[f['name']] = f['role']
    out.update(declared)
    return {k: r for k, r in out.items() if r}


#: A tag field's level: its values are on words or on morphemes.
WORD_LEVEL = 'word'
MORPHEME_LEVEL = 'morpheme'


@dataclass(frozen=True)
class Field:
    id: str
    name: str
    #: A translation field's language as a person confirmed it, a BCP 47 tag
    #: (``config.igt.language`` on its span layer), or None. Never read from a name.
    language: Optional[str] = None
    #: A tag field's level, ``word`` or ``morpheme``, or None for any other field.
    level: Optional[str] = None


@dataclass(frozen=True)
class IgtShape:
    """A project's IGT layers: the (word, morpheme, sentence) token layer
    ids, its gloss fields, and its one translation field or None."""
    word_layer_id: str
    morph_layer_id: str
    sent_layer_id: str
    gloss_fields: List[Field]
    translation: Optional[Field]
    #: Every sentence field holding the translation role, however many. A
    #: unit over one of them is never deleted while it holds the role, even
    #: when another field shares it and nothing trains.
    translation_field_ids: Tuple[str, ...] = ()
    #: The time-alignment token layer of the baseline text layer, the layer
    #: a speech-to-text model writes segments to, or None.
    speech: Optional[Field] = None
    #: Every word or morpheme field but the gloss fields, words' first, each
    #: in layer order, with its ``level``.
    tag_fields: Tuple[Field, ...] = ()

    @property
    def layers(self):
        return self.word_layer_id, self.morph_layer_id, self.sent_layer_id

    def field(self, field_id) -> Optional[Field]:
        return next((f for f in self.gloss_fields if f.id == field_id), None)

    def tag_field(self, field_id) -> Optional[Field]:
        return next((f for f in self.tag_fields if f.id == field_id), None)

    def unit_field(self, unit_id) -> Optional[Field]:
        """The layer a unit works on: a gloss field, the translation field,
        the time-alignment token layer, or a tag field."""
        if self.translation is not None and self.translation.id == unit_id:
            return self.translation
        if self.speech is not None and self.speech.id == unit_id:
            return self.speech
        return self.field(unit_id) or self.tag_field(unit_id)


def read_language(config) -> Optional[str]:
    """A sentence field's confirmed language, ``config.igt.language``: a
    non-empty string, or None."""
    tag = read_igt(config, LANGUAGE_KEY)
    return tag.strip() if isinstance(tag, str) and tag.strip() else None


def igt_shape(project) -> Optional[IgtShape]:
    """The project's IGT layers, or None when it has no baseline text layer
    with word, morpheme and sentence token layers."""
    baseline = find_by_role(project.get('text_layers') or [], ROLES.BASELINE)
    layers = (baseline or {}).get('token_layers') or []
    word, morph, sent = (find_by_role(layers, r) for r in (ROLES.WORD, ROLES.MORPHEME, ROLES.SENTENCE))
    if not (word and morph and sent):
        return None
    roles = entry_roles_by_key(project.get('vocabs'))
    gloss = [Field(sl['id'], sl['name']) for sl in morph.get('span_layers') or []
             if read_scope(sl.get('config')) == 'Morpheme'
             and roles.get(read_lexicon_field(sl.get('config'))) == GLOSS_ROLE]
    translations = [Field(sl['id'], sl['name'], read_language(sl.get('config'))) for sl in sent.get('span_layers') or []
                    if read_scope(sl.get('config')) == 'Sentence'
                    and read_igt(sl.get('config'), 'sentenceRole') == TRANSLATION_ROLE]
    align = find_by_role(layers, ROLES.TIME_ALIGNMENT)
    gloss_ids = {f.id for f in gloss}
    tags = tuple(Field(sl['id'], sl['name'], level=level)
                 for layer, scope, level in ((word, 'Word', WORD_LEVEL), (morph, 'Morpheme', MORPHEME_LEVEL))
                 for sl in layer.get('span_layers') or []
                 if read_scope(sl.get('config')) == scope and sl['id'] not in gloss_ids)
    # Only when one field holds the role, as the app fills a field parameter.
    return IgtShape(word['id'], morph['id'], sent['id'], gloss,
                    translations[0] if len(translations) == 1 else None, tuple(t.id for t in translations),
                    Field(align['id'], align['name']) if align else None, tags)
