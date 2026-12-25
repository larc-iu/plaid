"""Creating a field the user asked for: an annotation field of the project (a
line on words, morphemes or sentences) or an entry field of a lexicon.

One tool, ``create_field``, behind a short description, since most
conversations never make a field. It creates only: a field is renamed or
deleted in the app's settings. It is never offered to an unattended job
(``toolkit.JOB_LEFT_OUT``), and a job lists one as a proposed change, never
applied (``jobapply.SETUP_KINDS``).

A new field is settings, which the assistant's delegated token may not write
(core, H9-ACL-1). So the plan stages what the field will be, and the app
creates it with the approver's own session when they approve, through the same
save its Fields and lexicon settings make (plaid-igt ``domain/fieldPlan.js``).
The approval only reads it back (:func:`verify_fields`).

A new field is a plan of its own, apart from tagset changes and from every
other change: the page writes the field and the executor would write the rest,
and values for a field that does not exist yet have no layer to name. The
values are planned in a turn after the approval, which loads the project with
the field in it.
"""

import unicodedata
from typing import Dict, List, Optional, Tuple

from plaid_client.workflows.igt.config import is_reserved_field_name, read_scope, read_vocab_fields

from ..core.bidi import qv
from ..core.tools import ToolError, kind_of
from .project import MORPHEMES_OFF

PROJECT = 'project'
KIND = 'create_field'
#: The scopes the tool takes, and the scope each stores: a project field's
#: igt scope, or None for a lexicon's entry field.
SCOPES = {'word': 'Word', 'morpheme': 'Morpheme', 'sentence': 'Sentence', 'entry': None}

#: Core's longest name, unless its config sets another (plaid-core
#: sql/common.clj ``assert-valid-length!``), counted as Java counts a
#: string, in UTF-16 units. A core set otherwise answers at approval instead.
NAME_MAX = 500

# What JavaScript's trim() removes (ECMAScript WhiteSpace and LineTerminator):
# the app's Fields settings trim a typed name so, and this trims it the same.
_JS_TRIMMED = frozenset(map(chr, (0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0xA0, 0xFEFF, 0x2028, 0x2029)))

# Core's blank name (sql/common.clj ``visible?``): White_Space, control (Cc),
# format (Cf) and the other default-ignorable characters, less the prepended
# concatenation marks, which are drawn.
_WHITE_SPACE = frozenset([*range(0x09, 0x0E), 0x20, 0x85, 0xA0, 0x1680, *range(0x2000, 0x200B), 0x2028, 0x2029,
                          0x202F, 0x205F, 0x3000])
_IGNORABLE = frozenset([0x034F, 0x115F, 0x1160, 0x17B4, 0x17B5, *range(0x180B, 0x180E), 0x180F, 0x2065, 0x3164,
                        *range(0xFE00, 0xFE10), 0xFFA0, *range(0xFFF0, 0xFFF9), *range(0xE0000, 0xE1000)])
_DRAWN = frozenset([*range(0x0600, 0x0606), 0x06DD, 0x070F, 0x0890, 0x0891, 0x08E2, 0x110BD, 0x110CD])


def app_name(name: str) -> str:
    """``name`` as the app's Fields settings store a name typed in: composed
    (NFC, ``nameKey``) and trimmed as JavaScript's trim() trims. The one rule
    for a new field's name: the tool stages it so, and the page writes it as
    staged, so the read-back finds the same name."""
    composed = unicodedata.normalize('NFC', name)
    start, end = 0, len(composed)
    while start < end and _js_trimmed(composed[start]):
        start += 1
    while end > start and _js_trimmed(composed[end - 1]):
        end -= 1
    return composed[start:end]


def _js_trimmed(c: str) -> bool:
    return c in _JS_TRIMMED or unicodedata.category(c) == 'Zs'


def _visible(name: str) -> bool:
    """Whether core takes ``name`` as not blank (``visible?``)."""
    return any(ord(c) in _DRAWN or not (ord(c) in _WHITE_SPACE or ord(c) in _IGNORABLE
                                         or unicodedata.category(c) in ('Cc', 'Cf'))
               for c in name)


def same_name(a: str, b: str) -> bool:
    """Whether two field names are the same to the app (plaid-igt
    ``sameNameIgnoringCase``): composed, then lower-cased."""
    return unicodedata.normalize('NFC', a).lower() == unicodedata.normalize('NFC', b).lower()


#: The app's own entry fields: the key each is stored under and the label its
#: screens show it by (plaid-igt ``domain/vocabFieldLabels.js`` ``SHOWN``).
OWN_ENTRY_FIELDS = {'morphType': 'Morph Type', 'pos': 'POS', 'gloss': 'Gloss', 'definition': 'Definition',
                    'lexemeForm': 'Lexeme Form'}


def own_field_named(typed: str) -> Optional[str]:
    """The key of the app's own entry field that ``typed`` names, by its key
    or its label, in any case, or None: "POS" adds the field ``pos``, as in
    the lexicon's Fields table. Mirror of plaid-igt's ``ownFieldNamed``, in
    English."""
    return next((key for key, label in OWN_ENTRY_FIELDS.items()
                 if same_name(key, typed) or same_name(label, typed)), None)


#: The refusal of a new field beside other changes, and its chat step.
FIELDS_APART = 'A new field is a plan of its own: this plan already holds other changes.'
FIELDS_APART_NEXT = 'Finish this plan with the user first (approve or discard), then plan the field.'


def t_create_field(ws, scope: str, name: str, lexicon: Optional[str] = None) -> str:
    """PLAN: a new field, created by the app when the user approves."""
    # A job has nobody who asked for a field (the owner's ruling of
    # 2026-12-05): it is never offered the tool, and code it runs is refused.
    if getattr(ws, 'leave_it', None) is not None:
        raise ToolError('A job does not create fields. Nothing was planned.', kind='not-allowed')
    key = (scope or '').strip().lower()
    if key not in SCOPES:
        raise ToolError('scope is one of word, morpheme, sentence, entry.', kind='invalid-argument')
    field = app_name(name) if isinstance(name, str) else ''
    if not field:
        raise ToolError('name is the new field\'s name.', kind='invalid-argument')
    if key == 'entry':
        return _entry_field(ws, field, lexicon)
    if lexicon:
        raise ToolError('lexicon= goes with scope "entry" only.', kind='invalid-argument')
    return _project_field(ws, SCOPES[key], field)


def _require_maintainer(ws, where: str) -> None:
    """Refuse what the requester could not approve: the app's settings
    screens and core let only a maintainer create a field. Unknown requesters
    (no id) are left to the approval."""
    uid = getattr(ws, 'requester_id', None)
    if uid is None or ws.requester_role() == 'maintainer' or ws.requester_is_admin():
        return
    raise ToolError(f'Only a Maintainer of this project may create a field in {where}, and the user is not one.',
                    kind='not-allowed', advice='Tell them who can.')


def _project_field(ws, scope: str, name: str) -> str:
    _require_maintainer(ws, 'the project')
    if scope == 'Morpheme' and not ws.project.morpheme_layer_id:
        raise ToolError('This project has no morpheme layer, so it has no morpheme fields. Nothing was planned.',
                        kind='not-allowed')
    # A morpheme field would turn morphemes back on (the app's
    # morphemesEnabled), which only the settings switch does.
    if scope == 'Morpheme' and ws.project.morphemes_hidden:
        raise ToolError(MORPHEMES_OFF + ' Nothing was planned.', kind='not-allowed')
    # The names core refuses for a layer, as it would at approval.
    if not _visible(name):
        raise ToolError('A field name needs a visible character. Nothing was planned.', kind='invalid-argument')
    if len(name.encode('utf-16-le')) // 2 > NAME_MAX:
        raise ToolError(f'A field name is at most {NAME_MAX} characters long. Nothing was planned.',
                        kind='invalid-argument')
    taken = [f.base_name for f in ws.project.fields.values() if f.scope == scope]
    same = next((n for n in taken if same_name(n, name)), None)
    if same is not None:
        raise ToolError(f'The project already has a {scope} field {qv(same)}. Nothing was planned.',
                        kind='conflict')
    ws.add_op({'kind': KIND, 'owner': PROJECT, 'scope': scope, 'name': name,
               'label': f'New {scope} field {qv(name)}'})
    return _planned(ws)


def _entry_field(ws, name: str, lexicon: Optional[str]) -> str:
    try:
        v = ws.project.vocab(lexicon)
    except ValueError as e:
        raise ToolError(str(e), kind=kind_of(e, 'not-found'))
    if v.get('borrowed'):
        raise ToolError(f'The lexicon {qv(v["name"])} belongs to another project, and its fields are created '
                        'there, by a Maintainer of that project. Nothing was planned.', kind='not-allowed')
    _require_maintainer(ws, f'the lexicon {qv(v["name"])}')
    if is_reserved_field_name(name):
        raise ToolError(f'{qv(name)} is a reserved name, which no entry field may take. Nothing was planned.',
                        kind='invalid-argument')
    # Under the key the app stores its own fields by. The name as typed is
    # asked about too: a field already here can go by it under another key.
    key = own_field_named(name) or name
    same = next((f['name'] for f in v.get('fields') or [] if same_name(f['name'], name) or same_name(f['name'], key)),
                None)
    if same is not None:
        raise ToolError(f'The lexicon {qv(v["name"])} already has an entry field {qv(same)}. Nothing was planned.',
                        kind='conflict')
    ws.add_op({'kind': KIND, 'owner': v['id'], 'scope': None, 'name': key,
               'label': f'New entry field {qv(OWN_ENTRY_FIELDS.get(key, key))} in the lexicon {qv(v["name"])}'})
    return _planned(ws)


def _planned(ws) -> str:
    return (ws.planned_note(1) + ' Approval creates it, as a plan of its own. Nothing can be planned in it before '
            'then: tell the user that you can fill it once they approve, in a later message.')


# --- approval ------------------------------------------------------------------------

def _span_names(p) -> set:
    """(scope, name) of every annotation field the project holds now."""
    return {(read_scope(sl.get('config')), sl.get('name'))
            for tl in p.get('text_layers') or [] for tk in tl.get('token_layers') or []
            for sl in tk.get('span_layers') or [] if read_scope(sl.get('config'))}


def _held(client, project, owner: str) -> set:
    if owner == PROJECT:
        return _span_names(client.projects.get(project.id))
    fields = read_vocab_fields(client.vocab_layers.get(owner).get('config'))
    return {(None, n) for n in (fields if isinstance(fields, dict) else {})}


def field_ops(ops) -> List[dict]:
    return [op for op in ops if op.get('kind') == KIND]


def verify_fields(client, project, ops) -> Dict[str, int]:
    """What approval does with a plan of new fields: the count when every
    field exists (the app created them), and a refusal otherwise."""
    from plaid_agent.core.plan import PlanError
    held: Dict[str, set] = {}
    missing: List[Tuple[Optional[str], str]] = []
    for op in ops:
        owner = op['owner']
        if owner not in held:
            held[owner] = _held(client, project, owner)
        if (op.get('scope'), op['name']) not in held[owner]:
            missing.append((op.get('scope'), op['name']))
    if not missing:
        return {'new fields': len(ops)}
    raise PlanError('The new fields were not created: the app creates them, with your own sign-in, when the plan '
                    'is approved there. Approve it from the app', 0, len(ops))
