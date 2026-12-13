"""What plaid-models reads off a project: whether it is an IGT project,
whether trained models are switched off, its IGT layers, and its gloss
fields, found by role and named by id.

A gloss field is a Morpheme-scope span layer whose stored Lexicon field
(``config.igt.lexiconField``) holds the ``gloss`` role in the project's
vocabularies, as plaid-convert's ``fieldRolesOf`` reads it. A field's name
is never read for what it is.
"""

from dataclasses import dataclass
from typing import Dict, List, Optional

from plaid_client.roles import ROLES, find_by_role
from plaid_client.workflows.igt.config import (CORE_VOCAB_FIELDS, normalize_vocab_fields, read_igt,
                                               read_lexicon_field, read_scope, read_vocab_fields)

#: ``config.igt.trainedModels``: the switch the app writes, ``{"enabled": true}``
#: turning trained models on for the project. Absent, or anything else, is off.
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
TRANSLATION_ROLE = 'translation'


def is_igt(config) -> bool:
    """Whether the project is a Plaid IGT project (``config.igt.initialized``)."""
    return read_igt(config, 'initialized') is True


def models_enabled(config) -> bool:
    """Whether trained models are on for the project: off unless
    ``config.igt.trainedModels.enabled`` is exactly true."""
    switch = read_igt(config, SWITCH_KEY)
    return isinstance(switch, dict) and switch.get('enabled') is True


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


@dataclass(frozen=True)
class Field:
    id: str
    name: str


@dataclass(frozen=True)
class IgtShape:
    """A project's IGT layers: the (word, morpheme, sentence) token layer
    ids, its gloss fields, and its one translation field or None."""
    word_layer_id: str
    morph_layer_id: str
    sent_layer_id: str
    gloss_fields: List[Field]
    translation: Optional[Field]

    @property
    def layers(self):
        return self.word_layer_id, self.morph_layer_id, self.sent_layer_id

    def field(self, field_id) -> Optional[Field]:
        return next((f for f in self.gloss_fields if f.id == field_id), None)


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
    translations = [Field(sl['id'], sl['name']) for sl in sent.get('span_layers') or []
                    if read_scope(sl.get('config')) == 'Sentence'
                    and read_igt(sl.get('config'), 'sentenceRole') == TRANSLATION_ROLE]
    # Only when one field holds the role, as the app fills a field parameter.
    return IgtShape(word['id'], morph['id'], sent['id'], gloss,
                    translations[0] if len(translations) == 1 else None)
