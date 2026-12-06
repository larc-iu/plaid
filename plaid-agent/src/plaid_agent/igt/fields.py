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
    # Composed, as the app stores a field's name (nameKey), so a duplicate
    # typed in another spelling is found.
    field = unicodedata.normalize('NFC', name or '').strip() if isinstance(name, str) else ''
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
    taken = [f.base_name for f in ws.project.fields.values() if f.scope == scope]
    same = next((n for n in taken if n.casefold() == name.casefold()), None)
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
    same = next((f['name'] for f in v.get('fields') or [] if f['name'].casefold() == name.casefold()), None)
    if same is not None:
        raise ToolError(f'The lexicon {qv(v["name"])} already has an entry field {qv(same)}. Nothing was planned.',
                        kind='conflict')
    ws.add_op({'kind': KIND, 'owner': v['id'], 'scope': None, 'name': name,
               'label': f'New entry field {qv(name)} in the lexicon {qv(v["name"])}'})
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
