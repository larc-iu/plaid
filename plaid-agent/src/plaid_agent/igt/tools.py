"""The plan tools that annotate: field values, analyses, spellings, lexicon
links, confirmations, comments, and a document restore.

A tool here writes nothing. It resolves what the model named against the
workspace and appends operations to the plan (see :mod:`.plan`), which the
service returns with the turn for the user to approve. The refusals a plan
owes itself live with the workspace and with the registry; the ones that are
about interlinear text (a word cannot be reshaped and re-analysed at once, a
respelling cannot overlap another) live here.
"""

import unicodedata
from typing import Any, Dict, List, Optional, Tuple

from plaid_client.constraints import value_set_allows
from plaid_client.provenance import prov_state, is_machine, needs_review, CONTRIBUTED_STATE
from plaid_client.workflows.igt.config import orthography_key
from plaid_client.workflows.igt.glossing import is_zero_morph
from plaid_client.workflows.igt.ignored import is_ignorable_char
from plaid_client.workflows.igt.derive import persons_form
from plaid_client.workflows.igt.interlinear import EQUALS_TYPE_KEY, choose_type, enclitic_after, reread_equals
from plaid_client.workflows.igt.pieces import gaps_of_display, join_typed_pieces, layout_pieces, pieces_of_form, separators_in

from ..core import history, keep, opkind
from ..core.args import read_bool
from ..core.keep import is_keep
from ..core.bidi import plain_quote, qv
from ..core.workspace import name_fold
from ..core.scope import review_documents
from ..core.plan import by_document, change_of, confirm_preview, held_changes, held_of, labelled
from ..core.provenance import unmark
from ..core.refs import read_ref, same_form
from ..core.tools import ADVICE, ToolError, kind_of, next_step

from .plan import (ANALYSIS, KIND, MORPHEME_KEY, MORPHEME_WRITERS, TEXT_SHAPE, WORD_SHAPE, analysed_morphemes,
                   reshaped_subjects)
from .targets import holds_nothing, unsegmented  # noqa: F401 - the keep rule's, one rule with targets.unsegmented
from .targets import Kept, kept_segmentation, typed_whole
from .project import (IgtDoc, Sentence, Word, Morpheme, Link, MARKERS, MORPHEMES_OFF, parse_ref, resolve, mwe_ref,
                      chain_of, held_joints, is_virtual, join_said, plain_ref, planned_word_count, shown_link_holder,
                      split_sentences)
from .fit import form_key
from .lexview import morph_type
from .workspace import Workspace, _need, _refs, _sentence_of, _words_of
from .vocab import morph_type_of
from .retyped import (TwoReadings, old_value, planned_ref, planned_value, refuse_listed_otherwise, renumbered,
                      resolve_in)


# --- write tools (plan only) ---------------------------------------------------

def t_set_field(ws: Workspace, document: str, refs, field: Optional[str] = None, value: Optional[str] = None,
                values: Optional[dict] = None) -> str:
    """PLAN: one field's value on ``refs``, or several fields at once
    (``values``: field name to value), each on the refs of its own scope, so
    retagging a word and its morpheme is one call (survey item 3). One plan
    step per field and target, staged together: a bad field or ref leaves
    nothing planned."""
    # A ref named twice is one target (H16-IGT-TOOLS-9).
    refs = list(dict.fromkeys(_refs(refs)))
    # A job numbers its set_field calls, so what one leaves out is cleared
    # only by a later one (``JobWorkspace.left``).
    begin = getattr(ws, 'begin_value_call', None)
    if begin is not None:
        begin()
    if values is not None:
        if not isinstance(values, dict) or not values:
            raise ToolError('values maps field names to values, e.g. {"Gloss": "conj", "POS": "conj"}.',
                            kind='invalid-argument')
        if field is not None or value is not None:
            raise ToolError(one_shape(ws), kind='invalid-argument')
        pairs, named = [], {}
        for name, val in values.items():
            if read_ref(name, 'wm') is not None and not _is_field(ws, name):
                raise ToolError(f'values: "{name}" is a reference, not a field. {one_shape(ws)}',
                                kind='invalid-argument')
            f = _field_named(ws, name)
            if val is None:
                raise ToolError(f'values: "{name}" has no value. Give it one ("" clears the field).',
                                kind='invalid-argument')
            if f.layer_id in named:
                raise ToolError(f'values: "{named[f.layer_id]}" and "{name}" both name the field {f.name}. '
                                'Give it once.', kind='invalid-argument')
            named[f.layer_id] = name
            pairs.append((f, val))
    else:
        if field is None:
            raise ToolError('Give field and value, or values (a map of field names to values).',
                            kind='invalid-argument')
        if value is None:
            raise ToolError('Give value ("" clears the field).', kind='invalid-argument')
        pairs = [(_field_named(ws, field), value)]
    doc = ws.doc(document)
    several = values is not None
    if several:
        _refuse_unmatched_scopes(doc, refs, [f for f, _ in pairs])
    staged: List[Dict[str, Any]] = []
    dropped: List[Dict[str, Any]] = []
    kept: List[str] = []
    took: List[str] = []
    already: List[str] = []
    # References that name one word as read and another once retyped: left
    # out of every field, the rest staged, and all of them named in one
    # answer (GUARD-DESIGN option B). Refusing the whole call at the first
    # cost one conversation a round per sentence.
    unsure: Dict[str, TwoReadings] = {}
    # Each field and value each of them was left out of, for a job's report.
    unsure_fields: List[Tuple[TwoReadings, Any, str]] = []
    edits = 0
    with ws.staging():
        for f, val in pairs:
            val = '' if val is None else unmark(str(val), f.name)
            kind = {'Word': Word, 'Morpheme': Morpheme, 'Sentence': Sentence}[f.scope]
            for ref in refs:
                if several and _scope_of(doc, ref) != f.scope:
                    continue
                # A word of a sentence the plan retypes is one of the sentence
                # as PLANNED, and its value is written once the retype is.
                planned = planned_ref(ws, doc, ref, f'{ws.doc_label(doc.id)} {ref}')
                if isinstance(planned, TwoReadings):
                    if f.scope != 'Word':
                        raise ToolError(f'{ref} is a word, and {f.name} is a {f.scope.lower()} field',
                                        kind='invalid-argument')
                    unsure[ref] = planned
                    unsure_fields.append((planned, f, val))
                    continue
                if planned is not None:
                    _stage_planned(ws, doc, ref, f, val, planned, staged, dropped, took)
                    continue
                # A morpheme of a word whose analysis the plan writes is one of
                # the PLANNED chain, and its value goes into that analysis.
                place = _planned_place(ws, doc, ref) if f.scope == 'Morpheme' else None
                if place is not None:
                    edits += edit_planned_morpheme(ws, doc, ref, place, field=f, value=val)
                    continue
                obj = _need(resolve_in(ws, doc, ref), kind, ref)
                old = obj.fields.get(f.name)
                what = obj.text if isinstance(obj, Sentence) else (obj.surface if isinstance(obj, Word) else obj.form)
                target = ('span', f.layer_id, obj.id)
                mine = [op for op in ws.ops if ws.op_target(op) == target]
                if (old.value if old else '') == val:
                    # What it holds already. Planning it again would restate it
                    # and restamp its provenance as the plan's (Eline
                    # 2026-10-07), so it is left out, and set back to what is
                    # stored the earlier planned change is taken back. A rule
                    # of the plan that would change it is the one exception:
                    # the user is keeping it out of that rule, which a keep
                    # says without writing (core.keep, Luke 2026-10-16).
                    # An empty value is kept as well: a rule that fills
                    # empty fields would write it (REV2-AGENT-1).
                    from .bulk import rule_taking
                    shown = qv(val) if val else 'empty'
                    # A keep a rule left of a named change (bulk.ASKED) is
                    # that change: named now, it is kept for good.
                    from .bulk import ASKED
                    if rule_taking(ws, target) is not None:
                        if not any(is_keep(op) and not op.get(ASKED) for op in mine):
                            lab = labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)} {qv(what[:40])}', f'{f.name} stays {shown}')
                            staged.append(keep.op(target, lab['label'], change_at=lab['change_at'],
                                                  layer_id=f.layer_id, token_id=obj.id))
                            kept.append(f'{f.name} {shown} on {ref}')
                        else:
                            already.append(f'{f.name} {shown} on {ref}')
                    elif mine:
                        dropped += mine
                        # A keep left with nothing to keep the value out of
                        # goes quietly: it planned nothing to take back.
                        if any(not is_keep(op) or op.get(ASKED) for op in mine):
                            took.append(f'{f.name} on {ref}')
                    continue
                if any(op.get('kind') == 'set_span' and (op.get('value') or '') == val and not op.get('asked')
                       for op in mine):
                    continue
                staged.append(span_op(ws, doc, ref, what, f, obj.id, old, val))
        leave_unsure = getattr(ws, 'leave_unsure', None)
        if leave_unsure is not None:
            # A job has no later turn to send them in: what it reports at
            # its end names each one no later call of the piece staged.
            for u, f, val in unsure_fields:
                leave_unsure(u, f, val)
        if unsure and len(unsure) == len(refs):
            raise ToolError(_unsure_said(unsure, len(refs)) + ' Nothing was planned.', kind='conflict')
        ws.add_ops(staged)
        if begin is not None:
            ws.note_values_staged(staged)
        ws.take_back(dropped)
        # A keep staged, taken back or superseded by a value named on the
        # same target changes what a later rule reads (REV3-AGENT-2).
        from .bulk import sync_rules
        sync_rules(ws)
    n = len([op for op in staged if not is_keep(op)]) + edits
    # Led by what was left out, so the model reads it before the count of
    # what was planned and stages only those again.
    lead = _unsure_said(unsure, len(refs)) + ' ' if unsure else ''
    rest = len(refs) - len(unsure)
    others = f' on the other {rest} reference{"s" if rest != 1 else ""}' if unsure else ''
    if not (n or kept or took):
        if unsure:
            ws.step_label = f'Planned nothing. {_unsure_line(unsure)}'
        if already:
            return (f'{lead}Nothing to change{others}: the plan already keeps {", ".join(already)} out of the '
                    'corpus-wide change.')
        if unsure:
            held = held_changes(ws)
            return (f'{lead}Nothing to change{others}: each value named there already holds what was given. '
                    f'The plan now holds {held} change{"s" if held != 1 else ""}.' + ws.superseded_note())
        return 'Nothing to change: every value named already holds what was given.' + ws.superseded_note()
    said, line = [], []
    if lead:
        said.append(lead.strip())
        line.append(_unsure_line(unsure))
    if n:
        said.append(ws.planned_note(n, f'{n} change{"s" if n != 1 else ""}{others}' if unsure else None))
    if kept:
        said.append(f'Kept {", ".join(kept)}: the corpus-wide change in the plan leaves '
                    f'{"it" if len(kept) == 1 else "them"} out, and approval writes nothing to '
                    f'{"it" if len(kept) == 1 else "them"}.')
        line.append(f'Kept {", ".join(kept)}')
    if took:
        said.append(f'Took back the planned change to {", ".join(took)}: '
                    f'{"it keeps its" if len(took) == 1 else "they keep their"} stored value.')
        line.append(f'Took back the planned change to {", ".join(took)}')
    if line:
        ws.step_label = '. '.join(([f'Planned {n} change{"s" if n != 1 else ""}'] if n else []) + line)
    if not n:
        held = held_changes(ws)
        said.append(f'The plan now holds {held} change{"s" if held != 1 else ""}.')
    return ' '.join(said)


def _unsure_said(unsure: Dict[str, TwoReadings], total: int) -> str:
    """What set_field says of the references it left out because each names
    different words in the numberings of its sentence the model was shown
    (as read, each retype's listing): how many of the call's, and each with
    its words and the reference that names each alone."""
    k = len(unsure)
    said = ' '.join(u.said for u in unsure.values())
    if total == 1:
        return f'Not planned, in a sentence this plan retypes: {said}'
    what = 'which names' if k == 1 else 'each naming'
    of = f'the {k} references' if k == total else f'{k} of {total} references'
    return f'Not planned: {of}, {what} different words in the numberings of a sentence this plan retypes. {said}'


def _unsure_line(unsure: Dict[str, TwoReadings]) -> str:
    """The step's line for the references left out (``_unsure_said``)."""
    return f'Not planned: {", ".join(unsure)} (different words in different numberings)'


def _stage_planned(ws: Workspace, doc, ref: str, f, val: str, planned, staged, dropped, took) -> None:
    """``f`` = ``val`` on a word of a sentence the plan retypes, as the
    retype plans it (``retyped.planned_ref``). A value the word holds already
    is no change, and takes back one planned for it."""
    s, k, entry, _edit = planned
    if f.scope != 'Word':
        raise ToolError(f'{ref} is a word, and {f.name} is a {f.scope.lower()} field', kind='invalid-argument')
    old = old_value(doc, entry['word_id'], f)
    op = planned_value(ws, doc, s, k, entry, f, val, old=old)
    mine = [o for o in ws.ops if ws.op_target(o) == ws.op_target(op)]
    # The word holds the value already, as stored or as planned: a job counts
    # this call as giving it, for a value it left out (``JobWorkspace.left``).
    held = getattr(ws, 'note_value_held', None)
    if (old.value if old else '') == val:
        if mine:
            dropped += mine
            took.append(f'{f.name} on {ref}')
        if held is not None:
            held(op)
        return
    if any((o.get('value') or '') == val for o in mine):
        if held is not None:
            held(op)
        return
    staged.append(op)


# A value of its own on each ref was written as values keyed by ref, beside
# field, in 4 of 6 runs of bench igt-gloss-word (glm53-stretch-3). Told
# "Give field and value, or values, not both", the model dropped field, was
# told "No field named "s7.w13.m1"", and only then made one call per morpheme.
ONE_SHAPE = ('values maps field names to the one value each takes on every ref, in place of field and value. A '
             'value of its own on each ref takes one call per ref, with field, refs and value.')
#: The same for a job's piece, whose set_field takes items (BRIEF SP item 2).
ONE_SHAPE_JOB = ('values maps field names to the one value each takes on every ref, in place of field and value. A '
                 'value of its own on each ref goes in items, e.g. [{"ref": "s1.w2", "value": "dog"}], with field '
                 'beside them.')


def one_shape(ws) -> str:
    """:data:`ONE_SHAPE` worded by who reads it (``core.tools.next_step``)."""
    from ..core.tools import next_step
    return next_step(ws, ONE_SHAPE, ONE_SHAPE_JOB)


def _is_field(ws: Workspace, name: str) -> bool:
    try:
        ws.project.field(name)
        return True
    except ValueError:
        return False


def _field_named(ws: Workspace, name: str):
    """The field ``name`` names, or a refusal that points an orthography's
    name to set_orthography."""
    try:
        return ws.project.field(name)
    except ValueError as e:
        try:
            ortho = ws.project.orthography(name)
        except ValueError:
            raise e from None
        raise ToolError(f'"{ortho}" is an orthography, not a field: set it with set_orthography.',
                        kind='invalid-argument') from None


def _scope_of(doc, ref: str) -> str:
    """The scope a reference names: Sentence, Word or Morpheme. A morpheme of
    a planned analysis need not exist yet, so the shape of the reference
    decides, and resolving it is left to the caller."""
    r = read_ref(ref, 'wm')
    if r is not None and r.by_form:
        # Only a word is named by its form, and one a planned retype makes
        # is not in the sentence as read to resolve.
        return 'Word'
    if r is None:
        obj = resolve(doc, ref)
        return 'Sentence' if isinstance(obj, Sentence) else 'Word' if isinstance(obj, Word) else 'Morpheme'
    _wi, mi = r.parts
    return 'Sentence' if _wi is None else 'Word' if mi is None else 'Morpheme'


def _refuse_unmatched_scopes(doc, refs: List[str], fields) -> None:
    """With several fields, each goes to the refs of its scope. A field with
    no ref of its scope, or a ref no field applies to, is a mistake to say
    rather than skip."""
    scopes = {ref: _scope_of(doc, ref) for ref in refs}
    for f in fields:
        if f.scope not in scopes.values():
            raise ToolError(f'"{f.name}" is a {f.scope} field and no ref is a {f.scope.lower()} '
                            f'({_REF_SHAPE[f.scope]}). Refs given: {", ".join(refs) or "none"}.',
                            kind='invalid-argument')
    named = {f.scope for f in fields}
    for ref, scope in scopes.items():
        if scope not in named:
            raise ToolError(f'{ref} is a {scope.lower()}, and no field in values is a {scope} field. Fields given: '
                            + ', '.join(f'{f.name} ({f.scope})' for f in fields) + '.', kind='invalid-argument')


_REF_SHAPE = {'Sentence': 'sN', 'Word': 'sN.wN', 'Morpheme': 'sN.wN.mN'}


def span_op(ws: Workspace, doc, ref: str, what: str, f, token_id: str, old, value: str) -> Dict[str, Any]:
    """A set_span op with its human label. ``old`` is the current Span or None."""
    return value_op(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)} {qv(what[:40])}', f, token_id,
                    old.id if old else None, old.value if old else None, value)


def value_op(place: str, f, token_id: str, span_id: Optional[str], old: Optional[str], value: str) -> Dict[str, Any]:
    """A set_span op on ``token_id``, its label set_field's line at
    ``place``: the field, the value it holds (``old``, on span ``span_id``)
    and the value it gets."""
    return {'kind': 'set_span', 'layer_id': f.layer_id, 'token_id': token_id, 'span_id': span_id, 'value': value,
            **labelled(place, f'{f.name} ' + (f'{qv(old)} → {qv(value)}' if old else f'= {qv(value)}')
                       + (' (cleared)' if value == '' else ''))}


def in_place_form(place: str, held: Dict[str, Any], form: str) -> Dict[str, Any]:
    """A set_morpheme_form op writing ``form`` on ``held``, a morpheme of a
    kept chain that held none (:func:`in_place`, :func:`held_chain`'s
    shape). The form is the writer's value, so it is stamped as the values
    written beside it are (REV-DF3-1), unless the morpheme holds a "=" of
    its own: a token's stamp is the whole token's, and the "=" is not the
    call's (the keep rule kept it), so the form is then written as a
    respelling is and the token keeps the stamp it has (REV-DF4-6)."""
    return {'kind': 'set_morpheme_form', 'morpheme_id': held['id'], 'form': form,
            **({} if held.get('equals_before') else {'restamp': True}),
            **labelled(place, f'morpheme form = {qv(form)}')}


def fits_kept(own: Kept, out: List[Dict[str, Any]]) -> bool:
    """Whether the morphemes ``out`` (:func:`with_pieces`) keep what a person
    made of the word's segmentation (``own``, ``targets.Kept``): one morpheme
    of the spelling of the whole form they gave it, letter case aside, and
    with a morpheme in several pieces they made, the word's morphemes as they
    are, of the same spelling and the same pieces."""
    if own.whole and not (len(out) == 1 and form_key(out[0]['form']) == form_key(own.whole)):
        return False
    return own.chain is None or (
        len(out) == len(own.chain) and all((not form or form_key(m['form']) == form_key(form))
                                           and (m.get('gaps') or None) == (gaps or None)
                                           for m, (form, gaps) in zip(out, own.chain)))


def asked_to_replace(ws: Workspace, replace_typed) -> bool:
    """Whether a whole form a person gave may go: in a chat, where the user
    asked and the plan waits for their approval. A job has neither."""
    return not ws.UNATTENDED and read_bool(replace_typed, 'replace_typed')


def refuse_undoing(ws: Workspace, own: Kept, out: List[Dict[str, Any]]) -> Optional[str]:
    """What is wrong with the analysis ``out`` of a word whose segmentation a
    person made as ``own``, or None (:func:`fits_kept`): no machine splits or
    respells a whole form of theirs, nor takes a morpheme in several pieces of
    theirs apart (Luke's rulings, 2026-12-23)."""
    return None if fits_kept(own, out) else undoes(ws, own)


def undoes(ws: Workspace, own: Kept) -> str:
    """:func:`refuse_undoing`'s words."""
    if own.chain:
        shown = qv(_spelled(own.chain))
        what = 'a person made a morpheme in several pieces here'
        if ws.UNATTENDED:
            return f'{what}, and a job never changes the word\'s morphemes then: give them as they are, {shown}'
        return (f'{what}: give the word\'s morphemes as they are, {shown}, or, only when the user asks to change '
                'them, use set_analysis with replace_typed: true')
    if ws.UNATTENDED:
        return (f'a person gave this word the whole form {qv(own.whole)}, and a job never splits or respells it: give '
                'it as that one morpheme')
    return (f'a person gave this word the whole form {qv(own.whole)}: give it as that one morpheme, or, only when the '
            'user asks to split or respell it, use set_analysis with replace_typed: true')


def _spelled(chain) -> str:
    """The morphemes ``(form, gap list)`` as they are typed, "ge_-sag-_t"."""
    return join_said([{'form': f, 'gaps': g} for f, g in chain], spelled=True)


#: What a change's line on the card says when it takes a whole form a person
#: gave (:func:`said_of_typed`), so that approving it is an informed yes.
SPLITS_TYPED = ' (splits a word a person typed or accepted whole)'
RESPELLS_TYPED = ' (respells a word a person typed or accepted whole)'
#: The same for a word with a morpheme in several pieces a person made, and
#: for one of those morphemes.
CHANGES_PIECES = ' (changes the morphemes of a word where a person made one in several pieces)'
RESPELLS_PIECES = ' (respells a morpheme in several pieces that a person made)'


def said_of_kept(own: Kept, out: List[Dict[str, Any]]) -> str:
    """What the line of the analysis ``out`` says of the segmentation a
    person made as ``own``, '' when it keeps it."""
    if fits_kept(own, out):
        return ''
    if own.chain:
        return CHANGES_PIECES
    return SPLITS_TYPED if len(out) > 1 else RESPELLS_TYPED


def keep_typed(own: Kept, held: List[Dict[str, Any]],
               out: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], str]:
    """``out`` for a word whose segmentation a person made (``own``), its
    morphemes ``held`` kept: a type given is left out, since writing one here
    would replace the morphemes and their marks. With what the answer says of
    it."""
    if not own:
        return out, ''
    kept, types = [], []
    for h, m in zip(held, out):
        if m.get('morph_type') and not m.get('type_from_equals') and m['morph_type'] != h['type']:
            types.append(m['morph_type'])
            m = {k: v for k, v in m.items() if k != 'morph_type'}
        kept.append(m)
    if not types:
        return out, ''
    return kept, (f' The type {", ".join(qv(t) for t in types)} is not set: a person gave this word its '
                  f'{"morphemes" if len(out) > 1 else "form"}. set_morpheme sets it.')


def t_set_analysis(ws: Workspace, document: str, ref: str, morphemes: list, replace_typed: bool = False) -> str:
    """PLAN: one word's analysis. A sentence, or a run of its words, is
    analyze_sentence's (lines.py): this tool's several-words form put whole
    sentences on their first word in run4 of the job pilot (AS,
    2026-11-14)."""
    doc = ws.doc(document)
    r = str(ref or '').strip()
    staged = word_analysis_op(ws, doc, ref, parse_analysis(ws, morphemes),
                              asked_to_replace(ws, replace_typed))
    with ws.staging():
        took = staged.stage(ws)
    what = ('analysis' if any(o.get('kind') in _ANALYSIS_KINDS for o in staged.back)
            else 'change to the values')
    if not staged.ops:
        if took:
            return (f'Took back the planned {what} of {r}: it keeps the analysis it holds, which is the one '
                    f'given.{entries_note(staged.entries)} The plan now holds {held_changes(ws)} '
                    f'change{"s" if held_changes(ws) != 1 else ""}.{staged.note}')
        return f'Nothing to change: {r} already holds that analysis.{staged.note}' + confirm_hint(ws)
    if staged.whole:
        return ws.planned_note(1) + staged.note
    # The morphemes it keeps: the answer says what changes, set_field's lines,
    # and a stored link kept beside a gloss its entry no longer fits (REV-KM-4).
    from .lines import kept_link_note
    gloss = ws.project.gloss_field('Morpheme')
    stays = ''
    for o in staged.ops:
        hit = doc.find(o['token_id']) if gloss is not None and o.get('layer_id') == gloss.layer_id else None
        if hit and hit[2] is not None and o.get('value'):
            s_, w_, m_ = hit
            stays += kept_link_note(ws, f's{s_.index}.w{w_.index}.m{m_.index}', m_, m_.form, o['value'])
    return (ws.planned_note(len(staged.ops)) + ' ' + '; '.join(staged.lines) + '.' + stays
            + (f' Took back the planned {what} of {r}.' if took else '') + entries_note(staged.entries) + staged.note)


class Staged:
    """What a word's analysis stages (:func:`word_analysis_op`): ``ops``, the
    planned changes it takes back (``back``), ``whole`` when ``ops`` is one
    set_analysis replacing the chain (else values on the morphemes the word
    keeps, :func:`in_place`, each said in ``lines``), and the allomorphy
    ``note`` (or, for kept morphemes, :func:`keep_typed`'s)."""

    def __init__(self, ops: List[Dict[str, Any]], back: List[Dict[str, Any]], whole: bool, note: str = '',
                 lines: Optional[List[str]] = None):
        self.ops, self.back, self.whole, self.note = ops, back, whole, note
        #: Each value op as the answer says it: the morpheme, the change.
        self.lines = lines or []
        #: The forms of the planned entries taken out with ``back``.
        self.entries: List[str] = []

    def stage(self, ws: Workspace) -> bool:
        """Take ``back`` out of the plan (with the links made against an
        analysis it takes back), then stage ``ops``. True if anything was
        taken back. Call inside ``ws.staging()``."""
        if self.back:
            self.entries = take_back(ws, self.back)
        if self.ops:
            ws.add_ops(self.ops)
        return bool(self.back)


def confirm_hint(ws: Workspace) -> str:
    """In chat, where a person may give an analysis back to have it
    verified: the tool that does that."""
    return '' if ws.UNATTENDED else ' confirm verifies what it holds.'


def take_back(ws: Workspace, ops: List[Dict[str, Any]]) -> List[str]:
    """Take ``ops`` out of the plan, the links made against an analysis
    among them (``unlink_orphans``), and the entries the plan creates that
    only those links used (REV-L2B-5): nothing else in the plan names their
    key. The forms of the entries taken out."""
    import json
    linked = {o.get('new_entry_key') for o in ws.ops if o.get('kind') in ('link', 'link_phrase')} - {None}
    ws.take_back(ops)
    ws.unlink_orphans()
    # Every other op, another planned entry's create included: its reference
    # field may name this one (REV-SVB-8).
    gone = [o for o in ws.ops if o.get('kind') == 'create_entry' and o.get('key') in linked
            and not any(json.dumps(o['key']) in json.dumps(r, default=str) for r in ws.ops if r is not o)]
    ws.take_back(gone)
    for o in gone:
        ws.new_entries.pop(o['key'], None)
    return [o.get('form') or '' for o in gone]


def entries_note(forms: List[str]) -> str:
    """What an answer says of the planned entries a take-back took out."""
    if not forms:
        return ''
    return (f' The planned entr{"y" if len(forms) == 1 else "ies"} {", ".join(qv(f) for f in forms)} '
            f'{"was" if len(forms) == 1 else "were"} taken out with {"it" if len(forms) == 1 else "them"}.')


def word_analysis_op(ws: Workspace, doc: IgtDoc, ref: str, parsed: List[Dict[str, Any]],
                     replace_typed: bool = False) -> Staged:
    """What word ``ref``'s analysis for the morphemes ``parse_analysis``
    read stages, with every refusal a word's analysis owes (no morpheme
    layer, a plan that reshapes the word or holds a corpus-wide change over
    the document, forms too long for the word), and the allomorphy note.
    THE rule (:func:`in_place`): when the word keeps its morphemes, only the
    values that differ are set, each a set_field change on its morpheme
    (none when it restates the word), and a change the plan holds for it is
    taken back. Else one set_analysis replaces the chain. Stages nothing:
    set_analysis and analyze_sentence stage what it gives, so the two make
    the same ops."""
    if not ws.project.morpheme_layer_id:
        raise ToolError('This project has no morpheme layer.', kind='not-found')
    ws.refuse_hidden_morphemes()
    reshape_guards(ws, doc)
    r = str(ref or '').strip()
    w = _need(resolve_in(ws, doc, r), Word, r)
    refuse_shape_and_analysis(ws, w.id, r, analysing=True)
    parsed, wrong = with_pieces([(x.form, x.gaps) for x in w.morphemes if not x.virtual], parsed)
    if wrong:
        raise ToolError(f'{r} {qv(w.surface)}: {wrong}.', kind='invalid-argument')
    misfit = surface_misfit(w.surface, said_forms(parsed), ws.project.ignored_cfg)
    if misfit:
        raise ToolError(f'{r} {qv(w.surface)}: {misfit}, too long for one word. Give the word\'s own morphemes: a '
                        'sentence or a run of words takes analyze_sentence.', kind='invalid-argument')
    if unsegmented(w):
        parsed = in_own_spelling(w.surface, parsed)
    made = kept_segmentation(w)
    wrong = refuse_undoing(ws, made, parsed)
    if wrong and not replace_typed:
        raise ToolError(f'{r} {qv(w.surface)}: {wrong}.', kind='not-allowed')
    own = Kept() if wrong else made
    held = held_chain(w)
    out, note = keep_typed(own, held, stage_equals(
        [(x.form, x.equals_before) for x in w.morphemes if not x.virtual], parsed,
        next((x.entry_type for x in w.morphemes if not x.virtual), None)))
    changes = None if not own and plan_retypes(ws, {h['id'] for h in held}) else in_place(
        held, out, [m.get('equals') for m in parsed])
    if changes is None and own:
        # The morphemes are the same and a joint is not: "=" for "-".
        if not replace_typed:
            raise ToolError(f'{r} {qv(w.surface)}: {undoes(ws, own)}.', kind='not-allowed')
        note = ''
    if changes is not None:
        s = doc.find(w.id)[0]
        refs = [f's{s.index}.w{w.index}.m{c["index"] + 1} {qv(held[c["index"]]["form"][:40])}' for c in changes]
        ops = [(in_place_form(f'{ws.doc_label(doc.id)} {at}', held[c['index']], c['form']) if 'form' in c
                else value_op(f'{ws.doc_label(doc.id)} {at}', ws.project.field_by_layer(c['layer_id']),
                              held[c['index']]['id'], c['span_id'], c['old'], c['value'])) | {ANALYSIS_OF: w.id}
               for at, c in zip(refs, changes)]
        return Staged(ops, in_place_back(ws, w.id, held, out), False, note,
                      lines=[f'{at}: {change_of(o)}' for at, o in zip(refs, ops)])
    # A derived morpheme (an unsegmented word's) is stored nowhere, so
    # there is nothing for the analysis to keep or delete.
    existing = [{'id': m.id, 'span_ids': [sp.id for sp in m.fields.values()]} for m in w.morphemes
                if not m.virtual]
    had_values = sum(1 for m in w.morphemes for sp in m.fields.values() if sp.value != '')
    op, note = analysis_op(ws, f'{ws.doc_label(doc.id)} {r} {qv(w.surface)}', w.surface, w.id, w.text_id,
                           w.begin, w.end, existing, chain_of(w.morphemes) if existing else [], had_values, out, made)
    return Staged([op], [], True, note)


#: The surface check (AS, 2026-11-14), one fixed rule: a word's forms,
#: joined, the zero morph and spaces left out, may be at most twice as long as
#: the word plus this many characters. Generous to allomorphy (the longest
#: gold analysis of the Gitksan fixture is 1.4 times its word, "waayt" as
#: wag̲a-yt), and far short of a sentence on one word ("Sim" given 55
#: characters in run4).
SURFACE_SLACK = 3


def trim_ignored_edges(content: str, cfg) -> str:
    """plaid-igt's ``trimIgnoredEdges`` (igtConfig.js): ``content`` without
    the punctuation the project's ignored-token rule ignores at either edge,
    a letter-like character never trimmed. Under ``blacklist`` or no rule
    nothing is trimmed, and an all-punctuation form is returned as it is.
    The JavaScript is the original, ``test_igt_tokens_mirror`` compares."""
    s = content or ''
    if not cfg or cfg.get('type') != 'unicodePunctuation':
        return s
    chars = list(s)
    start, end = 0, len(chars)
    while start < end and is_ignorable_char(chars[start], cfg):
        start += 1
    while end > start and is_ignorable_char(chars[end - 1], cfg):
        end -= 1
    return s if start >= end else ''.join(chars[start:end])


def surface_misfit(surface: str, forms: List[str], cfg) -> Optional[str]:
    """What is wrong when ``forms`` cannot be an analysis of the word
    ``surface`` by :data:`SURFACE_SLACK`'s rule, else None. Lengths are in
    characters after NFC, the word read as :func:`trim_ignored_edges` leaves
    it."""
    word = unicodedata.normalize('NFC', trim_ignored_edges(surface, cfg)).replace(' ', '')
    joined = unicodedata.normalize('NFC', ''.join(f for f in forms if not is_zero_morph(f))).replace(' ', '')
    if len(joined) <= 2 * len(word) + SURFACE_SLACK:
        return None
    return f'forms "{"".join(forms)}" are over twice as long as "{surface}" plus {SURFACE_SLACK}'


# A word's BOUNDARIES change (a split, a merge, a delete, a text edit over it)
# or its MORPHEME CHAIN does. Never both in one plan. Both sets are the
# registry's shape tags, so a new kind of either joins them by being declared.
_ANALYSIS_KINDS = opkind.shaped(KIND, ANALYSIS)


def _sentence_of_word(ws: Workspace, ids: set) -> Optional[str]:
    """The id of the sentence that holds one of the words ``ids``, among the
    documents the workspace read, or None."""
    for doc in (getattr(ws, '_docs', None) or {}).values():
        for s in getattr(doc, 'sentences', ()):
            if any(w.id in ids for w in s.words):
                return s.id
    return None


def refuse_shape_and_analysis(ws: Workspace, word_id, ref: str, *, analysing: bool) -> None:
    """A word's boundaries and its morpheme chain cannot both change in one plan.

    A reshape deletes the word's morphemes by the ids it read before the plan
    ran, and an analysis op reuses the first of those ids and deletes the rest.
    So whichever goes second asks the server to delete a morpheme that is
    already gone, and the batch it shares fails atomically, after the user has
    approved the plan. The analysis also leaves a morpheme the reshape does not
    know about, for the server to cascade-split into nonsense, which is the
    very thing a reshape deletes them to prevent.
    """
    ids = {word_id} if isinstance(word_id, str) else set(word_id or ())
    if analysing:
        advice = 'discard_plan to start over, or plan the two in separate turns.'
        if ids & reshaped_subjects(ws.ops, WORD_SHAPE):
            raise ToolError(f'{ref} is split, merged or deleted in this plan, so its analysis cannot also change: '
                            'a boundary change deletes the word\'s morphemes.', kind='conflict',
                            code='text', advice=advice, sentence_id=_sentence_of_word(ws, ids))
        if ids & _text_edit_names(ws):
            # A retype names every word of its sentence as gone, a guess
            # until it runs: a word it keeps keeps its morphemes (RPF3-B).
            raise ToolError(f'{ref} is in a sentence retyped in this plan, so its analysis cannot also change in '
                            'this plan.', kind='conflict', code='retyped', advice=advice,
                            sentence_id=_sentence_of_word(ws, ids))
    elif any(op.get('kind') in _ANALYSIS_KINDS and op.get('word_id') in ids for op in ws.ops):
        raise ToolError(f'{ref} has an analysis change in this plan, so its boundaries cannot also change: a '
                        'boundary change deletes the morphemes that analysis writes.', kind='conflict',
                        code='shape', advice='discard_plan to start over, or plan the two in separate turns.')


# A text edit names every word and morpheme of the region it rewrites, and
# the plan treats all of them as deleted. It is a GUESS: the edit goes to the
# server as the stretches that changed, so an unchanged word keeps its token
# and its analysis, and which words those are is not known until the edit runs.
_TEXT_SHAPE_KINDS = opkind.shaped(KIND, TEXT_SHAPE)


def _text_edit_names(ws: Workspace) -> set:
    """Words and morphemes a text edit in the plan names as deleted."""
    return opkind.removed_tokens(KIND, [op for op in ws.ops if op.get('kind') in _TEXT_SHAPE_KINDS])


def refuse_comment_and_text_edit(ws: Workspace, ids, where: str, *, commenting: bool) -> None:
    """A comment and a text edit over the word it is anchored to cannot share
    one plan.

    `normalize_ops` drops an op that names something the plan deletes, so the
    comment disappeared with a note after the user had approved a card
    promising it, in both orders. The edit's word ids are a guess and the
    word usually survives, but the plan cannot tell, and every other guard
    over a text edit treats those ids as deleted too
    (:func:`refuse_shape_and_analysis`). So the two are refused here, where
    the model can still put them in separate turns.
    """
    ids = {ids} if isinstance(ids, str) else set(ids or ())
    if commenting:
        clash = ids & _text_edit_names(ws)
    else:
        clash = ids & {op.get('entity_id') for op in ws.ops if op.get('kind') == 'add_comment'}
    if clash:
        raise ToolError(f'{where}: this plan rewrites the text over a word it also comments on, and the '
                        'rewrite may take the word the comment is anchored to.', kind='conflict',
                        code='text' if commenting else 'shape', advice='discard_plan to start over, or plan the two in separate turns.')


def parse_analysis(ws: Workspace, morphemes: list) -> List[Dict[str, Any]]:
    """The validated morpheme list of a set_analysis call."""
    if not morphemes or not isinstance(morphemes, list):
        raise ToolError('morphemes must be a non-empty list of {form, type?, fields?}', kind='invalid-argument')
    out = []
    for i, m in enumerate(morphemes):
        if not isinstance(m, dict) or not (m.get('form') or '').strip():
            raise ToolError('each morpheme needs a non-empty form', kind='invalid-argument')
        if i == len(morphemes) - 1 and isinstance(m.get('form'), str):
            # A read marks a segmentation once, after its last form.
            m = {**m, 'form': unmark(m['form'], 'form')}
        if m.get('type'):
            m = {**m, 'type': morph_type(m['type'])}
        fvals = []
        for name, val in (m.get('fields') or {}).items():
            f = ws.project.field(name)
            if f.scope != 'Morpheme':
                raise ToolError(f'"{f.name}" is a {f.scope} field, not a morpheme field; use set_field for it',
                                kind='invalid-argument')
            fvals.append({'layer_id': f.layer_id, 'value': '' if val is None else unmark(str(val), f.name)})
        form = m['form'].strip()
        gaps = m.get('gaps')
        if gaps and (not isinstance(gaps, list) or any(isinstance(g, bool) or not isinstance(g, int) or g < 0
                                                       for g in gaps) or len(gaps) != separators_in(form)
                     or '' in pieces_of_form(form, gaps)):
            raise ToolError(f'{qv(form)}: gaps is one number for each "_" between two pieces of the form, how many pieces of other '
                            'morphemes stand there ("ge_t" around "sag": [1]).', kind='invalid-argument')
        out.append({'form': form, 'morph_type': m.get('type') or None, 'fields': fvals,
                    **({'gaps': list(gaps)} if gaps else {}),
                    **({'equals': m['equals']} if isinstance(m.get('equals'), bool) else {})})
    return out


def said_forms(out: List[Dict[str, Any]]) -> List[str]:
    """The pieces of the morphemes ``out`` in the order they are said."""
    return [p['text'] for p in layout_pieces(out)]


def with_pieces(stored, given: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], Optional[str]]:
    """The morphemes ``given`` (:func:`parse_analysis`) with those spelled in
    several pieces put together, and what is wrong with them, or None. The
    typed spelling is the grid's: "ge_", "sag", "_t" are "ge_t" around "sag"
    (``join_typed_pieces``), a "_" with no partner is a character of its form.
    ``stored`` is the word's morphemes as ``(form, gap list)``.

    The word's own forms given back are those morphemes as they are, a
    "ge_t" in its pieces and an "x_" beside a "_y" two morphemes. Among other
    forms, only a closing piece the word does not already hold as a form of
    its own closes one, as a cell the grid's typing leaves alone joins
    nothing. The pieces of a morpheme are given its one gloss: a piece left
    without is fine, two different ones are refused. Every gap list is
    measured anew from the order the pieces stand in, and the word's own
    morphemes in the order it holds them keep the lists it stores."""
    forms = [m['form'] for m in given]
    if any(m.get('gaps') for m in given):
        out = given
    elif len(forms) == len(stored) and all(form_key(f) == form_key(s or '') for f, (s, _g) in zip(forms, stored)):
        out = [{**m, 'gaps': g} if g else m for m, (_s, g) in zip(given, stored)]
    elif not any('_' in f for f in forms):
        return given, None
    else:
        whole = {form_key(s) for s, g in stored if g}
        literal = {form_key(s or '') for s, g in stored if not g}
        same = [tuple(sorted((fv['layer_id'], fv['value']) for fv in m['fields'] if fv['value'] != '')) for m in given]
        made = join_typed_pieces(forms, typed=[i for i, f in enumerate(forms) if form_key(f) not in literal], same=same)
        out = []
        for m in made or [{'form': f, 'gaps': None, 'at': [i]} for i, f in enumerate(forms)]:
            parts = [given[i] for i in m['at']]
            if not m['gaps'] and form_key(m['form']) in whole:
                return given, (f'{qv(m["form"])} is one morpheme in several pieces: give each piece where it is said, '
                               f'as the word is typed now, {qv(_spelled(stored))}')
            if any(p.get('equals') for p in parts[1:]):
                return given, f'no "=" before a later piece of {qv(m["form"])}'
            fields: Dict[str, str] = {}
            for fv in (fv for p in parts for fv in p['fields']):
                if fv['value'] and fields.get(fv['layer_id']) not in (None, '', fv['value']):
                    return given, (f'the pieces of {qv(m["form"])} are one morpheme with one value, not '
                                   f'{qv(fields[fv["layer_id"]])} and {qv(fv["value"])}')
                fields[fv['layer_id']] = fields.get(fv['layer_id']) or fv['value']
            out.append({**parts[0], 'form': m['form'], 'fields': [{'layer_id': k, 'value': v} for k, v in fields.items()],
                        'morph_type': next((p['morph_type'] for p in parts if p.get('morph_type')), None),
                        **({'gaps': m['gaps']} if m['gaps'] else {})})
    order = _order_of([(m['form'], m.get('gaps')) for m in out])
    if [g['key'] for g in order] != list(range(len(out))):
        return given, 'the morphemes are not in the order of their first pieces'
    if order == _order_of(stored) and all(form_key(m['form']) == form_key(s or '') for m, (s, _g) in zip(out, stored)):
        return [{**m, 'gaps': g} if g else m for m, (_s, g) in zip(out, stored)], None
    return [{**m, 'gaps': g['gaps']} if m.get('gaps') else m for m, g in zip(out, order)], None


def _order_of(chain) -> List[Dict[str, Any]]:
    """``gaps_of_display`` of the morphemes ``(form, gap list)`` as they are said."""
    return gaps_of_display([p['morpheme'] for p in layout_pieces([{'form': f, 'gaps': g} for f, g in chain])])


def in_own_spelling(surface: str, out: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """``out`` for a word nobody segmented: given back as one whole morpheme
    in other letter case, it takes the word's own spelling, as accepting the
    app's own suggestion does."""
    if len(out) == 1 and not out[0].get('gaps') and form_key(out[0]['form']) == form_key(surface):
        return [{**out[0], 'form': surface}]
    return out


def stage_equals(chain, out: List[Dict[str, Any]], first_type: Optional[str] = None) -> List[Dict[str, Any]]:
    """The typed "=" of one word's new analysis (REV-CLITIC CL-12), as the
    grid keeps them, for set_analysis and set_analysis_for_form alike.
    ``chain`` is the word's stored morphemes as ``(form, equals before)``
    pairs, ``out`` what parse_analysis read. A morpheme's ``equals`` states a
    "=" before it, and without it the morpheme keeps the "=" the chain had at
    the same place (the forms before it the same). The pieces nobody typed are
    then typed by the grid's rule (``reread_equals``), with its record.
    ``first_type`` is the type of the entry the word's first stored morpheme
    is linked to, which the analysis keeps with its link, so after a
    proclitic's "=" nothing is an enclitic, as in the grid. Returns
    a copy: one ``out`` serves every word of a bulk call."""
    kept, prefix = set(), ''
    for i, (form, before) in enumerate(chain):
        if before and i > 0:
            kept.add(prefix)
        prefix += form or ''
    staged, befores, prefix = [], [], ''
    for j, m in enumerate(out):
        m = dict(m)
        stated = m.pop('equals', None)
        befores.append(j > 0 and (stated if stated is not None else prefix in kept))
        prefix += m['form']
        staged.append(m)
    changes = reread_equals([{'form': m['form'], 'gaps': m.get('gaps'), 'equals_before': before,
                              'entry_type': first_type if j == 0 else None}
                             for j, (m, before) in enumerate(zip(staged, befores))])
    for m, before, change in zip(staged, befores, changes):
        if before:
            m['equals_before'] = True
        if change and not m.get('morph_type'):
            m['morph_type'] = m['type_from_equals'] = change[0]
    return staged


#: A link the call would make to an entry it creates, which no morpheme
#: holds yet (analyze_sentence's link pass, ``lines``).
NEW_ENTRY = object()


#: The key on a value set by an analysis that keeps the word's morphemes
#: (:func:`in_place`): the word whose analysis it is, so a job counts the
#: word analysed as it counts one whose chain an analysis replaces.
ANALYSIS_OF = 'analysis_of'
#: The key on a link analyze_sentence stages on a morpheme a word keeps:
#: ``[layer id, gloss]``, the gloss it was fitted to. A later analysis of the
#: word naming another gloss there takes it back (``in_place_back``, REV-KM-2).
FITTED_TO = 'fitted_to'


def held_chain(w: Word) -> List[Dict[str, Any]]:
    """Word ``w``'s stored morphemes as :func:`in_place` compares them: id,
    form, its gap list, a "=" before it, the type it goes by, its values and their spans
    by layer, the entry it is linked to, and whether it holds nothing of its
    own (:func:`holds_nothing`). A derived morpheme is stored nowhere, so it
    is not one."""
    return [{'id': m.id, 'form': m.form, 'gaps': m.gaps, 'equals_before': m.equals_before, 'type': m.goes_by,
             'values': {sp.layer_id: sp.value for sp in m.fields.values()},
             'spans': {sp.layer_id: sp.id for sp in m.fields.values()},
             'link': m.link.item_id if m.link else None,
             'bare': holds_nothing(m.metadata, [sp.value for sp in m.fields.values()], m.link)}
            for m in w.morphemes if not m.virtual]


def _same_text(a, b) -> bool:
    return unicodedata.normalize('NFC', a or '') == unicodedata.normalize('NFC', b or '')


def in_place(held: List[Dict[str, Any]], staged: List[Dict[str, Any]],
             stated: Optional[List[Optional[bool]]] = None) -> Optional[List[Dict[str, Any]]]:
    """THE rule of an analysis that keeps the word's morphemes (KM, after
    REV-L2-1), compared BY PLACE: the word's stored morphemes (``held``,
    :func:`held_chain`) are as many as the ones given (``staged``, as
    :func:`stage_equals` leaves them), and each holds the same form in the
    same pieces by the
    app's own key (``fit.form_key``: a case-only difference is the same
    form, and the stored one is kept, REV-DAY-S-1),
    the same "=" before it, and the type given if one is. A joint the call
    states (``stated``, the ``equals`` each morpheme was given, None where
    none) is compared with the joint the word shows there, "=" before or
    after a clitic too (``project.held_joints``). Then the values
    given that differ from what the morpheme holds, each ``{index (from 0),
    layer_id, span_id, old, value}`` (an empty value clears), and nothing
    else is written: no morpheme is deleted or made, a value or a link the
    call does not name stays as it is with its provenance. ``[]`` restates
    the word. None when the shape differs: the analysis replaces the chain.
    None too when the word's one morpheme has nothing of its own
    (:func:`holds_nothing`): the word has no analysis yet to keep. A
    morpheme holding nothing inside a longer chain keeps the chain
    (REV-DF-D-8: a person's chain is never replaced for it): it has no form
    to differ, and the form given is written on it, ``{index, form}``."""
    if not held or len(held) != len(staged) or (len(held) == 1 and held[0].get('bare')):
        return None
    out = []
    marks = held_joints(held)
    for k, (h, m) in enumerate(zip(held, staged)):
        if (h.get('gaps') or None) != (m.get('gaps') or None):
            return None
        if h.get('bare'):
            if m['form']:
                out.append({'index': k, 'form': m['form']})
        elif form_key(h['form'] or '') != form_key(m['form'] or ''):
            return None
        said = stated[k] if stated else None
        if k and isinstance(said, bool):
            if (marks[k] == '=') != said:
                return None
        elif k and bool(h['equals_before']) != (m.get('equals_before') is True):
            return None
        # Only a type the call gave: one stage_equals filled in by the "="
        # rule says the joint, compared above (REV-KM-1).
        if m.get('morph_type') and not m.get('type_from_equals') and m['morph_type'] != h['type']:
            return None
        for fv in m.get('fields') or []:
            old = h['values'].get(fv['layer_id'])
            if not _same_text(old, fv.get('value')):
                out.append({'index': k, 'layer_id': fv['layer_id'], 'span_id': h['spans'].get(fv['layer_id']),
                            'old': old, 'value': fv.get('value') or ''})
    return out


def in_place_back(ws: Workspace, word_id: str, held: List[Dict[str, Any]],
                  staged: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """What an analysis that keeps the word's morphemes takes out of the
    plan: an analysis or a discard of the word the plan holds (the analysis
    given is the one it keeps), and a value planned on one of its morphemes
    that the call names as the value the morpheme holds (set_field's rule
    for a value set back to what is stored). A value it names otherwise
    replaces the planned one, and one it does not name stays planned."""
    named = {(h['id'], fv['layer_id']) for h, m in zip(held, staged) for fv in m.get('fields') or []
             if _same_text(h['values'].get(fv['layer_id']), fv.get('value'))}
    given = {(h['id'], fv['layer_id']): fv.get('value') for h, m in zip(held, staged) for fv in m.get('fields') or []}

    def refitted(o) -> bool:
        # A link fitted to a gloss the call now names otherwise: the call's
        # own link pass decides afresh (REV-KM-2).
        at = o.get(FITTED_TO)
        return (o.get('kind') == 'link' and o.get(ANALYSIS_OF) == word_id and isinstance(at, list) and len(at) == 2
                and (o.get('token_id'), at[0]) in given and not _same_text(given[(o['token_id'], at[0])], at[1]))
    return [o for o in ws.ops
            if (o.get('kind') in _ANALYSIS_KINDS and o.get('word_id') == word_id)
            or (o.get('kind') == 'set_span' and (o.get('token_id'), o.get('layer_id')) in named)
            or refitted(o)]


def plan_retypes(ws: Workspace, morpheme_ids: set) -> bool:
    """Whether the plan holds a change of its own to the form or the type of
    one of the stored morphemes ``morpheme_ids``. Then an analysis of the
    word replaces the chain, superseding it: :func:`in_place` compares with
    what the word holds, and the plan no longer leaves it so."""
    return any(o.get('kind') in MORPHEME_WRITERS and o.get(MORPHEME_KEY) in morpheme_ids for o in ws.ops)


def analysis_op(ws: Workspace, head: str, surface: str, word_id: str, text_id: str, begin: int, end: int,
                existing: List[Dict[str, Any]], current: List[Dict[str, Any]], had_values: int, out: List[Dict[str, Any]],
                own: Kept = Kept()):
    """A set_analysis op with its label, and the allomorphy note if the forms
    do not add up to the surface. ``current`` is the word's stored morphemes
    (``project.chain_of``), empty when it has none. ``own`` is the segmentation a person made
    (``targets.kept_segmentation``), which the label says is taken."""
    joined = ''.join(said_forms(out))
    # Case and a hyphen the word itself has are no allomorphy (REV-LAS-7).
    word = trim_ignored_edges(surface, ws.project.ignored_cfg)
    if joined.replace(' ', '').lower() != word.replace(' ', '').replace('-', '').lower():
        note = f' (note: forms "{joined}" differ from the surface "{surface}"; that is allowed for allomorphy)'
    else:
        note = ''
    chain = [{**m, 'type': m.get('morph_type')} for m in out]
    desc, was = join_said(chain), join_said(current, missing='?')
    if was == desc and [c.get('gaps') for c in current] != [c.get('gaps') for c in chain]:
        # Said alike, and a morpheme in several pieces on one side alone: the
        # typed spelling tells the two apart.
        desc, was = join_said(chain, spelled=True), join_said(current, spelled=True, missing='?')
    gloss_bits = []
    for f in ws.project.fields_by_scope('Morpheme'):
        vals = [next((fv['value'] for fv in m['fields'] if fv['layer_id'] == f.layer_id), '_') for m in out]
        if any(v not in ('', '_') for v in vals):
            gloss_bits.append(f'{f.name} {join_said(chain, [v or "_" for v in vals])}')
    op = {'kind': 'set_analysis', 'word_id': word_id, 'text_id': text_id, 'begin': begin, 'end': end,
          'morpheme_layer_id': ws.project.morpheme_layer_id, 'existing': existing, 'morphemes': out,
          **labelled(head, (f'{was} → ' if was else '')
                     + desc + (', ' + ', '.join(gloss_bits) if gloss_bits else '')
                     + (f' (replaces {had_values} existing morpheme value{"s" if had_values != 1 else ""})'
                        if had_values else '') + said_of_kept(own, out))}
    return op, note


def back_to_stored(ws: Workspace, ops: List[Dict[str, Any]], staged: int = 0,
                   stays: str = 'the stored value stays') -> str:
    """What a tool answers when it was asked for the value stored: each of
    ``ops``, changes of the plan that write another, is taken out of it.
    ``staged`` is how many changes the same call planned."""
    ws.take_back(list(ops))
    n = len({id(op) for op in ops})
    return (f'Took back {n} planned change{"s" if n != 1 else ""}: {stays}. ' if n else '') \
        + ws.planned_note(staged)


def planned_instead(ws: Workspace, op: Dict[str, Any]) -> List[Dict[str, Any]]:
    """The planned change ``op`` would replace, as a list of one or none."""
    at = ws.replacing(op)
    return [ws.ops[at]] if at is not None else []


def t_set_orthography(ws: Workspace, document: str, refs, orthography: str, value: str) -> str:
    o = ws.project.orthography(orthography)
    doc = ws.doc(document)
    staged: List[Dict[str, Any]] = []
    back: List[Dict[str, Any]] = []
    for ref in _refs(refs):
        w = _need(resolve_in(ws, doc, ref), Word, ref)
        old = w.orthographies.get(o, '')
        op = {'kind': 'set_orthography', 'word_id': w.id, 'key': orthography_key(o), 'value': value or '',
              **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)} {qv(w.surface)}',
                         f'{o} ' + (f'{qv(old)} → {qv(value)}' if old else f'= {qv(value)}'))}
        if old == (value or ''):
            back += planned_instead(ws, op)
        else:
            staged.append(op)
    ws.add_ops(staged)
    return back_to_stored(ws, back, len(staged))


def has_own_form(m: Morpheme) -> bool:
    """A morpheme whose form is stored (not derived from the word's surface)."""
    return (m.metadata or {}).get('form') not in (None, '')


def morpheme_form_op(ws: Workspace, doc, ref: str, w: Word, m: Morpheme, new: str) -> Dict[str, Any]:
    return {'kind': 'set_morpheme_form', 'morpheme_id': m.id, 'form': new, **held_of([m.metadata]),
            **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)}.m{m.index} (in {qv(w.surface)})',
                       f'morpheme form {qv(m.form)} → {qv(new)}')}


def t_respell(ws: Workspace, document: str, ref: str, new_text: str, morpheme_forms: bool = True) -> str:
    doc = ws.doc(document)
    w = _need(resolve_in(ws, doc, ref), Word, ref)
    # Not stripped: a space at an end is refused, as the page refuses it (REV-HFT-R2-4).
    new_text = new_text or ''
    if not new_text.strip():
        raise ToolError('new_text must not be empty (to remove a word from the text, retype_sentence without it; '
                        'delete_word removes only the token)', kind='invalid-argument')
    if new_text == w.surface:
        # With the planned respelling go the morpheme forms it carried along.
        own = {m.id for m in w.morphemes}
        back = planned_instead(ws, {'kind': 'respell', 'text_id': w.text_id, 'begin': w.begin, 'end': w.end})
        return back_to_stored(ws, back + [op for op in ws.ops if back and op.get('kind') == 'set_morpheme_form'
                                          and op.get('respelled') and op.get('morpheme_id') in own])
    from .queries import respell_refusal
    refused = respell_refusal(new_text, ws.project.ignored_cfg)
    if refused:
        raise ToolError(f'{ref}: {refused}.', kind='invalid-argument')
    check_respell_overlap(ws, w.text_id, w.begin, w.end, f'{ws.doc_label(doc.id)} {ref}')
    staged = [{'kind': 'respell', 'text_id': w.text_id, 'begin': w.begin, 'end': w.end, 'value': new_text,
               'doc': doc.id, **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)}', f'respell {qv(w.surface)} → {qv(new_text)}')}]
    # A single-morpheme own form spelt like the word follows it. A longer
    # chain cannot be re-derived from a whole-word replacement.
    kept = []
    analysed = analysed_morphemes(ws.ops)
    for m in w.morphemes:
        # A morpheme the planned analysis rewrites takes the form it gives.
        if not has_own_form(m) or m.id in analysed:
            continue
        if morpheme_forms and m.form == w.surface:
            staged.append({**morpheme_form_op(ws, doc, ref, w, m, new_text), 'respelled': True})
        else:
            kept.append(m.form)
    ws.add_ops(staged)
    note = ws.planned_note(len(staged))
    # With morphemes off the kept forms are not seen and the tools that
    # respell them are not offered: nothing to say of them.
    if kept and not ws.project.morphemes_hidden:
        note += (f' Morpheme forms {", ".join(kept)} are kept as they are; use set_analysis to respell them, '
                 'or respell_all with a pattern to carry the change into morpheme forms.')
    return note


def check_respell_overlap(ws: Workspace, text_id: str, begin: int, end: int, where: str) -> None:
    """A respell may repeat an already planned range (last wins) but never
    overlap a different one: the server applies text edits sequentially and
    overlapping ranges would corrupt the text."""
    for b, e in ws.planned_respells(text_id):
        if (b, e) != (begin, end) and b < end and begin < e:
            # The chat's step as advice, which a job never reads (D24), the
            # chat's text as it was (REV-JR2-8).
            raise ToolError(f'{where}: overlaps a respelling already planned for {b}-{e} in the same text; {ADVICE}',
                            kind='conflict', code='text', advice='discard_plan or narrow the pattern')
    for op in ws.ops:
        if op.get('kind') == 'edit_text' and op.get('text_id') == text_id and op['begin'] < end:
            raise ToolError(f'{where}: a sentence before or at this point is retyped or appended in this plan; '
                            f'{ADVICE}', kind='conflict', code='text', advice='respell it in a separate plan')
    doc = next((d for d in ws._docs.values() if d.text_id == text_id), None)
    refuse_text_in_deleted_sentence(ws, doc, begin, end, where)
    # A word this plan splits, merges or deletes is cut again before the
    # respelling lands, and the respelling replaces the range as read: a
    # respelling of one of two merged words wrote "silinasxwt.asxwt." (bench
    # q38-2). The two go in plans of their own, in either order (the shape
    # tools refuse the reverse, ``refuse_shape_and_respell``).
    reshaped = reshaped_subjects(ws.ops, WORD_SHAPE)
    if doc is not None and reshaped:
        for sentence in doc.sentences:
            for w in sentence.words:
                if w.id in reshaped and w.begin < end and begin < w.end:
                    raise ToolError(f'{where}: this plan already splits, merges or deletes this word.',
                                    kind='conflict', code='text', sentence_id=sentence.id,
                                    advice='Plan the respelling on its own once that is applied.')
    no_scope_reaches(ws, doc.id if doc is not None else None, where, placed=True)


def deleted_sentences(ws: Workspace, doc) -> List[Sentence]:
    """The sentences of ``doc`` the plan deletes (``delete_sentence``), as
    read."""
    if doc is None:
        return []
    ids = {op.get('sentence_id') for op in ws.ops if op.get('kind') == 'delete_sentence'}
    return [s for s in doc.sentences if s.id in ids]


def refuse_text_in_deleted_sentence(ws: Workspace, doc, begin: int, end: int, where: str) -> None:
    """A text edit or a respelling inside a sentence the plan deletes. The
    deletion is written last, from the text as it reads then, and checks that
    the sentence still reads as it was read: an edit inside it would have it
    refused after the rest of the plan was written. The other order is
    refused by ``delete_sentence`` itself."""
    for s in deleted_sentences(ws, doc):
        if begin < max(s.end, s.begin + 1) and s.begin < max(end, begin + 1):
            raise ToolError(f'{where}: this plan deletes s{s.index}, which this would change.', kind='conflict',
                            code='text', advice='Plan one of them, or discard_plan to start over', sentence_id=s.id)


def refuse_shape_and_respell(ws: Workspace, words, where: str) -> None:
    """A split, merge or delete of a word a planned respelling covers: the
    other order of :func:`check_respell_overlap`'s refusal."""
    for w in words:
        for b, e in ws.planned_respells(w.text_id):
            if b < w.end and w.begin < e:
                raise ToolError(f'{where}: this plan already respells this word.', kind='conflict', code='shape',
                                advice='Plan the split, merge or delete on its own once that is applied.')


def reshape_guards(ws: Workspace, doc, where: Optional[str] = None) -> None:
    """The refusals every tool that reshapes text or words owes, whichever
    tool stages it.

    Kept in one place because the hole they leave is invisible: four of the
    nine kinds plan.RESHAPES names reached a document without passing through
    here, so a sentence split or an analysis could join a plan holding a
    corpus-wide change that reaches the same document, and the two met for the
    first time inside the batch, after the user had approved it.
    """
    no_scope_reaches(ws, doc.id, where or ws.doc_label(doc.id))


def no_scope_reaches(ws: Workspace, doc_id: Optional[str], where: str, placed: bool = False) -> None:
    """A corpus-wide change stored as one op (bulk.scope_reaches) is resolved
    to words only at approval, so nothing that reshapes a document it reaches
    can share its plan: the two would meet for the first time in the batch.

    Approval (``plan.validate_ops``) reads a reshape that names no document
    as one in every document, and only a respelling names its own
    (``placed``), so any other reshape is refused here while such a change is
    planned anywhere, as approval would refuse it (REV8-PLAN-5)."""
    from .bulk import scope_reaches
    if scope_reaches(ws, doc_id if placed else None):
        what = ('reaches this document' if scope_reaches(ws, doc_id)
                else 'rewrites text, which nothing that reshapes words can share a plan with')
        raise ToolError(f'{where}: this plan already holds a corpus-wide change that {what}. '
                        'Apply it first, then plan this.', kind='conflict')


def _borrowed_lexicon(ws: Workspace, kind: str, target) -> Dict[str, Any]:
    """``{'entry_lexicon': id}`` for a link to an existing entry of a lexicon
    this project borrows, else nothing. That lexicon's own project may end the
    borrowing before approval, and then the entry cannot be read here to learn
    its lexicon (core refuses it as it refuses a deleted one): the approval
    check (``plan.check_entries``) says the lexicon is no longer linked. An
    entry of the project's own lexicon needs nothing, as its own lexicon
    cannot be unlinked from it."""
    if kind != 'existing':
        return {}
    v = ws.vocab_of_item(target['id'])
    return {'entry_lexicon': v['id']} if v and v.get('borrowed') else {}


def _entry_named(ws: Workspace, entry_form, lexicon, entry_id, entry_gloss):
    """The entry a link names. A read marks a link's entry ("link=Ali^"), so a
    form copied from one names the entry without its mark, unless an entry is
    spelled with that last character itself."""
    try:
        return ws.find_entry(entry_form, lexicon, entry_id, entry_gloss)
    except ToolError:
        bare = unmark(entry_form, 'entry form') if isinstance(entry_form, str) and not entry_id else entry_form
        if bare == entry_form:
            raise
        return ws.find_entry(bare, lexicon, entry_id, entry_gloss)


def t_link_entry(ws: Workspace, document: str, refs, entry_form: Optional[str] = None,
                 lexicon: Optional[str] = None, entry_id: Optional[str] = None,
                 entry_gloss: Optional[str] = None) -> str:
    doc = ws.doc(document)
    kind, target = _entry_named(ws, entry_form, lexicon, entry_id, entry_gloss)
    form = target.get('form') if kind == 'existing' else ws.new_entries[target]['form']
    shown = ws.entry_shown(target['id'], form) if kind == 'existing' else form
    if kind == 'existing' and any(o.get('kind') == 'delete_entry' and o.get('item_id') == target['id']
                                  for o in ws.ops):
        # Its links go with it, so a link to it would be a silent no-op, or
        # a link deleted again (VERIFY-LAST-1).
        raise ToolError(f'{qv(shown)} is deleted in this plan, so nothing can be linked to it. Link another '
                        'entry, or take the delete out of the plan first.', kind='conflict')
    entry_type = _entry_goes_by(ws, kind, target)
    entry_typed = entry_type is not None
    staged: List[Dict[str, Any]] = []
    inside: List[str] = []
    # Links back to the entry a thing is already linked to: whatever the plan
    # holds for that link (a link to another entry, an unlink) comes out, and
    # nothing is written, so a person's link stays theirs.
    back: List[tuple] = []
    # Morphemes spelled otherwise than the entry (morpheme i, entry t), said
    # as set_analysis says it: a link to the wrong entry went unseen (bench
    # q38-2).
    unlike: List[str] = []
    # Stored morphemes this links, or links back: a type the plan gives one
    # (set_morpheme, allowed while its link was planned to go) comes out, as
    # a linked morpheme stores none (R2) and the link takes a stored one off.
    linking: List[tuple] = []
    for ref in _refs(refs):
        place = _planned_place(ws, doc, ref)
        if place is not None:
            op = {**_planned_link_op(ws, doc, ref, place, kind, target, form, shown), 'entry_typed': entry_typed,
                  **({'proclitic': True} if entry_type == 'proclitic' else {})}
            if op.get('existing_link_id') and kind == 'existing' and place.kept.link.item_id == target['id']:
                back.append((ref, ws.op_target(op)))
            else:
                staged.append(op)
            continue
        obj = _resolve_for_link(ws, doc, ref)
        if isinstance(obj, Sentence):
            raise ToolError(f'{ref}: link words (sN.wN) or morphemes (sN.wN.mN), not sentences',
                            kind='invalid-argument')
        if _planned_phrase_over(ws, obj.id):
            raise ToolError(f'{ref} is part of a multi-word expression planned in this turn; a word keeps its own '
                            f'link inside one{ADVICE}', kind='conflict',
                            code='expression', advice=', so discard_plan first if you meant to replace it')
        # The token the link is written on: the item named, or with
        # morphemes off the one a word's link shows from (_link_holder).
        holder = _link_holder(ws, obj, ref)
        if isinstance(holder, Morpheme):
            linking.append((ref, holder.id))
        if kind == 'existing' and holder.link and holder.link.item_id == target['id']:
            back.append((ref, ws.op_target({'kind': 'link', 'token_id': holder.id})))
            continue
        what = obj.surface if isinstance(obj, Word) else obj.form
        if not isinstance(obj, Word) and _bare_form(what) != _bare_form(form):
            unlike.append(f'{ref} {qv(what)}')
        if isinstance(obj, Word) and obj.mwes:
            inside.append(f'{ref} stays inside ' + ', '.join(f'"{l.form}"' for l in obj.mwes))
        untype = {}
        if isinstance(holder, Morpheme) and link_untypes(holder, entry_typed):
            untype = {'untype': True, **({'untype_record': True}
                                         if (holder.metadata or {}).get(EQUALS_TYPE_KEY) is not None else {})}
        if isinstance(holder, Morpheme) and entry_type == 'proclitic':
            after = enclitic_right_after(doc, holder)
            untype.update({'untype_after': after.id} if after is not None else {})
        if is_virtual(holder.id):
            # Read when an analysis planned later takes the link over
            # (Workspace.restage_virtual_links), as a planned morpheme's are.
            untype = {'entry_typed': entry_typed, **({'proclitic': True} if entry_type == 'proclitic' else {})}
        staged.append({'kind': 'link', 'token_id': holder.id, **untype,
                       'item_id': target['id'] if kind == 'existing' else None, **_borrowed_lexicon(ws, kind, target),
                       'new_entry_key': target if kind == 'new' else None,
                       'existing_link_id': holder.link.id if holder.link else None, 'entry_form': form,
                       **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)} {qv(what)}',
                                  'link ' + (f'{qv(_linked(ws, holder.link))} → ' if holder.link else '')
                                  + qv(shown))})
    typed = {mid: ref for ref, mid in linking}
    types = [op for op in ws.ops if op.get('kind') == 'set_morph_type' and op.get('morpheme_id') in typed]
    with ws.staging():
        taken = _take_out(ws, [key for _, key in back])
        ws.add_ops(staged)
        ws.take_back(types)
    note = ws.planned_note(len(staged))
    if types:
        note += (f' The type planned on {", ".join(typed[op["morpheme_id"]] for op in types)} was taken out of the '
                 'plan: a linked morpheme goes by its entry\'s type.')
    if taken:
        note += (f' {", ".join(ref for ref, key in back if key in taken)} already linked to "{form}": the '
                 'planned change to that link was taken out of the plan.')
    if inside:
        note += ' (' + '; '.join(inside) + ': a word\'s own link and a multi-word expression are separate; unlink_phrase removes the latter)'
    if unlike:
        note += (f' {", ".join(unlike)} {"is" if len(unlike) == 1 else "are"} not spelled as the entry '
                 f'{qv(shown)}: check that it is the entry meant.')
    return note


def _link_holder(ws: Workspace, obj, ref: str):
    """The token a link or an unlink of ``obj`` writes to. With morphemes
    on, ``obj`` itself. With them off, a morpheme is refused, since nobody
    can see one, and a word is the token its link shows from
    (``shown_link_holder``): its only morpheme when that holds the word's
    link, so a relink replaces that link and never adds a second beside
    it, as the app's word chip does."""
    if not ws.project.morphemes_hidden:
        return obj
    if isinstance(obj, Morpheme):
        raise ToolError(f'{ref}: {MORPHEMES_OFF}', kind='not-allowed')
    return shown_link_holder(obj) if isinstance(obj, Word) else obj


def _bare_form(form: Optional[str]) -> str:
    """A form without its affix marks and case, to tell a morpheme spelled
    like its entry (di, -di) from one spelled otherwise."""
    return (form or '').strip().strip('-=~').casefold()


def _take_out(ws: Workspace, targets) -> set:
    """Take out of the plan every op on one of ``targets``. The targets that
    had one."""
    wanted = set(targets) - {None}
    if not wanted:
        return set()
    hit = {ws.op_target(op) for op in ws.ops} & wanted
    if hit:
        ws.ops[:] = [op for op in ws.ops if ws.op_target(op) not in hit]
        ws._gone_at = -1
    return hit


def _planned_analysis_of(ws: Workspace, word_id: str) -> Optional[Dict[str, Any]]:
    return next((op for op in ws.ops if op.get('kind') == 'set_analysis' and op.get('word_id') == word_id), None)


class _Place:
    """Morpheme ``index`` of the analysis ``analysis`` this plan writes for
    ``word``: ``morpheme`` is its planned {form, ...}, and ``kept`` the stored
    morpheme the analysis keeps in that place (the first, when the word was
    analysed before), or None for one the analysis creates."""

    def __init__(self, word: Word, analysis: Dict[str, Any], index: int, kept: Optional[Morpheme]):
        self.word, self.analysis, self.index, self.kept = word, analysis, index, kept
        self.morpheme = analysis['morphemes'][index - 1]


def _planned_place(ws: Workspace, doc: IgtDoc, ref: str) -> Optional[_Place]:
    """What ``sN.wN.mN`` names in a word whose analysis this plan writes, or
    None when ``ref`` is not a morpheme of such a word.

    Most of those morphemes do not exist until the plan is applied, so a
    change to one names the word and the place, and the executor finds the
    morpheme once the analysis has minted it (``plan.planned_morpheme``).
    ``sN.wN.mN`` of such a word means the PLANNED chain: it is the one the
    model just wrote, and the chain as stored is on its way out."""
    r = read_ref(ref, 'wm')
    # A word named by its form is a word, never a place in an analysis. What
    # is not a reference at all is `resolve`'s to refuse.
    if r is None or r.by_form:
        return None
    si, (wi, mi) = r.sentence, r.parts
    if mi is None or wi is None:
        return None
    w = _need(resolve(doc, f's{si}.w{wi}'), Word, ref)
    analysis = _planned_analysis_of(ws, w.id)
    if analysis is None:
        return None
    chain = analysis.get('morphemes') or []
    if not 1 <= mi <= len(chain):
        raise ToolError(f'{ref}: the analysis this plan gives "{w.surface}" has {len(chain)} '
                        f'morpheme{"s" if len(chain) != 1 else ""} (the planned analysis is the one '
                        f'sN.wN.mN names while it is in the plan)', kind='not-found')
    renumbered(ws, doc, ref, w)
    # Named by its word's number, which resolve_in holds to every numbering
    # of the sentence the conversation showed: so is a morpheme of a planned
    # analysis, which is found here and not there.
    refuse_listed_otherwise(ws, doc, ref, r, w)
    # A form written beside the number is a check, here as in `resolve`.
    given = r.form
    if given and not same_form(given, chain[mi - 1].get('form'), MARKERS):
        raise ToolError(f'{ref}: in the analysis this plan gives "{w.surface}", m{mi} is '
                        f'"{chain[mi - 1].get("form")}", not "{given}".', kind='not-found')
    # The analysis keeps its own first stored morpheme (``existing[0]``) as
    # its first and deletes the rest, so that one is what m1 names, and
    # every later place is a new morpheme with no link yet. Found by the id
    # the analysis names rather than by place in this reading of the word,
    # which the executor would not agree with if the two orders differed.
    first = (analysis.get('existing') or [None])[0]
    kept = None
    if mi == 1 and first:
        kept = next((m for m in w.morphemes if m.id == first['id']), None)
        if kept is None:
            raise ToolError(f'{ref}: the analysis planned for "{w.surface}" was made from another reading of the '
                            'document. Plan the analysis again (set_analysis), then link.', kind='conflict')
    return _Place(w, analysis, mi, kept)


def _linked(ws: Workspace, link: Link) -> str:
    """The entry a stored link names, as a card row shows it."""
    return ws.entry_shown(link.item_id, link.form)


def _entry_goes_by(ws: Workspace, kind: str, target) -> Optional[str]:
    """The morph type the entry a link names goes by: a stored one's own,
    else its headword's, and one the plan creates its own, as the app reads
    an entry its batch makes (entryTypeOf in mutations/vocab.js)."""
    if kind == 'existing':
        view = ws.view_of_item(target['id'])
        return morph_type_of(view.tree, target['id']) if view is not None else None
    own = (ws.new_entries[target].get('metadata') or {}).get('morphType')
    return own if isinstance(own, str) and own else None


def link_untypes(m: Morpheme, entry_typed: bool) -> bool:
    """Whether a link takes the type morpheme ``m`` stores off it (R2, and
    the "=" rule, R47 to R49): it goes by a typed entry's type alone, and an
    untyped entry leaves it the type the "=" before it gave, and no other."""
    if m.morph_type is None:
        return False
    return entry_typed or (m.metadata or {}).get(EQUALS_TYPE_KEY) != m.morph_type


def enclitic_right_after(doc: IgtDoc, m: Morpheme) -> Optional[Morpheme]:
    """The morpheme right after ``m`` that only the typed "=" made an
    enclitic, whose type a link of ``m`` to a proclitic entry takes off, as
    the app's links do (plaid-igt's encliticAfter), or None."""
    word = next((w for s in doc.sentences for w in s.words if any(x.id == m.id for x in w.morphemes)), None)
    if word is None:
        return None
    k = next(i for i, x in enumerate(word.morphemes) if x.id == m.id)
    j = enclitic_after([{'form': x.form, 'gaps': x.gaps, 'morph_type': x.morph_type, 'entry_type': x.entry_type,
                         'type_from_equals': (x.metadata or {}).get(EQUALS_TYPE_KEY),
                         'equals_before': x.equals_before} for x in word.morphemes], k)
    return word.morphemes[j] if j >= 0 else None


def _planned_link_op(ws: Workspace, doc: IgtDoc, ref: str, place: _Place, kind: str, target, form: str,
                     shown: str):
    """The link op for a morpheme of a planned analysis (see _planned_place).
    ``shown`` is the entry as the card names it (``Workspace.entry_shown``)."""
    old = place.kept.link if place.kept is not None else None
    m = place.morpheme
    return {'kind': 'link', 'token_id': None, 'analysis_word_id': place.word.id, 'morpheme_index': place.index,
            'morpheme_form': m['form'], 'reuses_morpheme_id': place.kept.id if place.kept is not None else None,
            'doc': doc.id,
            'item_id': target['id'] if kind == 'existing' else None, **_borrowed_lexicon(ws, kind, target),
            'new_entry_key': target if kind == 'new' else None,
            'existing_link_id': old.id if old else None, 'entry_form': form,
            **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)} {qv(m["form"])}',
                       'link ' + (f'{qv(_linked(ws, old))} → ' if old else '') + f'{qv(shown)}')}


_UNSET = object()


def edit_planned_morpheme(ws: Workspace, doc: IgtDoc, ref: str, place: _Place, *, field=None,
                          value: Optional[str] = None, form: Optional[str] = None, morph_type=_UNSET) -> int:
    """Name a value of ``field``, a ``form`` or a ``morph_type`` (None clears
    it) for morpheme ``place.index`` of the analysis the plan holds for its
    word, in that analysis. 1 when the plan changed, else 0.

    It is a request of its own on the analysis (``bulk.name_on_analysis``):
    a rule staged before it that leaves the plan does not take it back. A
    planned link to that morpheme follows a new form (``plan.planned_morpheme``
    checks the form it read)."""
    from .bulk import FORM, TYPE, name_on_analysis
    k = place.index - 1
    if field is not None:
        what, new = field.layer_id, value or ''
    elif form is not None:
        what, new = FORM, form
    elif morph_type is not _UNSET:
        what, new = TYPE, morph_type or None
    else:
        return 0
    if form is not None:
        same_pieces(ref, place.morpheme['form'], place.morpheme.get('gaps'), form)
    if form is not None and form != place.morpheme['form']:
        # Before the analysis is staged again, which drops a link whose form
        # it no longer finds.
        w = place.word
        si, wi, _mi = parse_ref(ref)
        for i, op in enumerate(ws.ops):
            if (op.get('kind') == 'link' and op.get('analysis_word_id') == w.id
                    and op.get('morpheme_index') == place.index):
                change = change_of(op)
                ws.replace_op(i, {**op, 'morpheme_form': form,
                                  **(labelled(f'{ws.doc_label(doc.id)} s{si}.w{wi}.m{place.index} {qv(form)}',
                                              change) if change is not None else {})})
    return name_on_analysis(ws, place.analysis, k, what, new)


def same_pieces(ref: str, form: str, gaps, new: str) -> None:
    """Refuse a new form of a morpheme in several pieces that would have
    more or fewer of them, or an empty one, as the grid and Bulk Edit do."""
    if gaps and (separators_in(new) != separators_in(form) or '' in pieces_of_form(new, gaps)):
        raise ToolError(f'{ref} is one morpheme in {len(gaps) + 1} pieces, {qv(form)}: give its whole form with as many '
                        '"_". set_analysis changes its pieces.', kind='invalid-argument')


def gaps_after_discard(w: Word, gone: List[str], reset_first: Optional[str]) -> List[Dict[str, Any]]:
    """The gap list of each morpheme in several pieces that a discard on word
    ``w`` leaves with another one: ``{id, gaps}``. The morphemes ``gone`` are
    out of the word, and one reset to the bare word is in one piece."""
    keys = []
    for p in layout_pieces(chain_of(w.morphemes)):
        mid = w.morphemes[p['morpheme']].id
        if mid not in gone and not (mid == reset_first and mid in keys):
            keys.append(mid)
    now = {g['key']: g['gaps'] for g in gaps_of_display(keys)}
    return [{'id': m.id, 'gaps': now[m.id]} for m in w.morphemes
            if m.gaps and m.id in now and m.id != reset_first and now[m.id] != m.gaps]


def left_for_analysis(n: int) -> str:
    """What a tool over stored morphemes says about the ones it left alone
    because a planned analysis rewrites them."""
    if not n:
        return ''
    return (f'\n{n} morpheme{"s" if n != 1 else ""} of words whose analysis this plan rewrites '
            f'{"were" if n != 1 else "was"} left as planned: set_field or set_morpheme with sN.wN.mN change the '
            'planned analysis.')


def _resolve_for_link(ws: Workspace, doc: IgtDoc, ref: str):
    """``resolve_in``, saying how to link a morpheme that does not exist yet."""
    try:
        return resolve_in(ws, doc, ref)
    except ValueError as e:
        r = read_ref(ref, 'wm')
        if r is None or r.by_form or r.parts[1] is None:
            raise
        raise ToolError(f'{e}. To link a morpheme the word does not have yet, plan its analysis first '
                        '(set_analysis), then link sN.wN.mN in the same plan.', kind=kind_of(e, 'not-found')) from None


def _planned_phrase_over(ws: Workspace, token_id: str) -> bool:
    return any(op.get('kind') == 'link_phrase' and token_id in (op.get('token_ids') or []) for op in ws.ops)


def _mwe_desc(l: Link, s: Sentence) -> str:
    return f'"{l.form}" ({mwe_ref(l, s.index)})'


def t_unlink_entry(ws: Workspace, document: str, refs) -> str:
    doc = ws.doc(document)
    staged: List[Dict[str, Any]] = []
    only_mwe: List[str] = []
    # A morpheme of a planned analysis that has no stored link: what comes out
    # is the link the plan holds for it, if any.
    planned: List[tuple] = []
    for ref in _refs(refs):
        place = _planned_place(ws, doc, ref)
        if place is not None:
            kept = place.kept
            if kept is not None and kept.link:
                staged.append({'kind': 'unlink', 'link_id': kept.link.id, 'token_id_hint': kept.id,
                               **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)} {qv(place.morpheme["form"])}',
                                          f'unlink {qv(_linked(ws, kept.link))}')})
            else:
                planned.append((ref, ws.op_target({'kind': 'link', 'token_id': None, 'analysis_word_id': place.word.id,
                                                   'morpheme_index': place.index,
                                                   'reuses_morpheme_id': kept.id if kept is not None else None})))
            continue
        obj = resolve_in(ws, doc, ref)
        if isinstance(obj, Sentence):
            continue
        holder = _link_holder(ws, obj, ref)
        if not holder.link:
            link = ws.op_target({'kind': 'link', 'token_id': holder.id})
            if any(ws.op_target(op) == link for op in ws.ops):
                planned.append((ref, link))
                continue
            if isinstance(obj, Word) and obj.mwes:
                s = _sentence_of(doc, obj)
                only_mwe.append(f'{ref} has no link of its own; it is a member of the multi-word expression '
                                + ', '.join(_mwe_desc(l, s) for l in obj.mwes) + ' (unlink_phrase removes that)')
            continue
        what = obj.surface if isinstance(obj, Word) else obj.form
        # The morpheme keeps the type its entry gave it (ruling Q1).
        keep = {'keep_type': holder.entry_type} if isinstance(holder, Morpheme) and holder.entry_type else {}
        staged.append({'kind': 'unlink', 'link_id': holder.link.id, 'token_id_hint': holder.id, **keep,
                       **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)} {qv(what)}',
                                  f'unlink {qv(_linked(ws, holder.link))}')})
    if only_mwe and not staged and not planned:
        raise ToolError('; '.join(only_mwe), kind='not-found')
    from .shape import restage_merges
    with ws.staging():
        taken = _take_out(ws, [key for _, key in planned])
        ws.add_ops(staged)
        # A planned merge of an unlinked word keeps another link, or none,
        # and runs after the unlink.
        restage_merges(ws, doc, [op['token_id_hint'] for op in staged])
    note = ws.planned_note(len(staged))
    if taken:
        note += (f' The planned link on {", ".join(ref for ref, key in planned if key in taken)} was taken out '
                 'of the plan.')
    return note + (' ' + '; '.join(only_mwe) if only_mwe else '')


def _sentences_split_or_merged(ws: Workspace) -> Dict[str, str]:
    """The sentences the plan splits or merges (a merge's both), each with
    what the plan does to it ("splits", "merges")."""
    out: Dict[str, str] = {}
    for op in ws.ops:
        if op.get('kind') == 'split_sentence':
            out.setdefault(op.get('sentence_id'), 'splits')
        elif op.get('kind') == 'merge_sentences':
            out.setdefault(op.get('sentence_id'), 'merges')
            out.setdefault(op.get('other_id'), 'merges')
    return out


def t_link_phrase(ws: Workspace, document: str, refs, entry_form: Optional[str] = None,
                  lexicon: Optional[str] = None, entry_id: Optional[str] = None,
                  entry_gloss: Optional[str] = None) -> str:
    """PLAN: one lexicon link over two or more words (a multi-word
    expression), the editor's gather-and-link gesture. The words keep their
    own links; a multi-word expression already over exactly these words is
    replaced, any other one they belong to stays."""
    doc = ws.doc(document)
    words = _words_of(ws, doc, refs)
    if len(words) < 2:
        raise ToolError('A multi-word expression needs two or more distinct words, e.g. ["s3.w2", "s3.w3"]',
                        kind='invalid-argument')
    # Which sentence a word is in changes when a planned split or merge of
    # its sentence is applied, so the one-sentence rule below cannot be
    # judged until then.
    reshaped = _sentences_split_or_merged(ws)
    for _, sn, _ in words:
        if sn.id in reshaped:
            raise ToolError(f'{ws.doc_label(doc.id)} s{sn.index}: this plan {reshaped[sn.id]} s{sn.index}, so which '
                            'sentence its words are in changes when it is applied.', kind='conflict', code='text',
                            advice='Plan it once the plan is applied, and read the sentence again.',
                            sentence_id=sn.id)
    # One sentence only, as the editor rules: it draws an expression in one
    # sentence and refuses one over words of two.
    if any(sn is not words[0][1] for _, sn, _ in words):
        raise ToolError('A multi-word expression stays within one sentence: '
                        + ', '.join(r for r, _, _ in words) + ' are in different sentences',
                        kind='invalid-argument')
    kind, target = _entry_named(ws, entry_form, lexicon, entry_id, entry_gloss)
    form = target.get('form') if kind == 'existing' else ws.new_entries[target]['form']
    token_ids = [w.id for _, _, w in words]
    existing = None
    for _, _, w in words:
        for l in w.mwes:
            if sorted(l.tokens) == sorted(token_ids):
                existing = l
    if existing is not None and kind == 'existing' and existing.item_id == target['id']:
        return back_to_stored(ws, [op for op in ws.ops
                                   if (op.get('kind') == 'unlink' and op.get('link_id') == existing.id)
                                   or (op.get('kind') == 'link_phrase' and op.get('existing_link_id') == existing.id)])
    s = words[0][1]
    surfaces = ' '.join(w.surface for _, _, w in words)
    where = '+'.join(f'w{w.index}' for _, _, w in words)
    # A planned unlink of the link being replaced would delete it twice. The
    # drop and the op that replaces it are one change or none: a refused
    # add_op used to leave the plan short an unlink nobody had been told about.
    with ws.staging():
        if existing is not None:
            before = len(ws.ops)
            ws.ops[:] = [op for op in ws.ops
                         if not (op.get('kind') == 'unlink' and op.get('link_id') == existing.id)]
            ws.replaced += before - len(ws.ops)
        ws.add_op({'kind': 'link_phrase', 'token_ids': token_ids,
                   'item_id': target['id'] if kind == 'existing' else None, **_borrowed_lexicon(ws, kind, target),
                   'new_entry_key': target if kind == 'new' else None,
                   'existing_link_id': existing.id if existing is not None else None, 'entry_form': form,
                   **labelled(f'{ws.doc_label(doc.id)} s{s.index} {where} {qv(surfaces)}',
                              'link phrase ' + (f'{qv(_linked(ws, existing))} → ' if existing is not None else '')
                              + '"' + (ws.entry_shown(target['id'], form) if kind == 'existing' else form) + '"')})
    return ws.planned_note(1)


def t_unlink_phrase(ws: Workspace, document: str, refs) -> str:
    """PLAN: remove a multi-word expression (the link shared by its member
    words); the words' own links stay. Name any member, or several members
    where a word sits in more than one expression."""
    doc = ws.doc(document)
    words = _words_of(ws, doc, refs)
    if not words:
        raise ToolError('Name at least one member word, e.g. ["s3.w2"]', kind='invalid-argument')
    named = {w.id for _, _, w in words}
    candidates: Dict[str, Link] = {}
    for _, _, w in words:
        for l in w.mwes:
            candidates[l.id] = l
    s = words[0][1]
    if not candidates:
        raise ToolError(', '.join(r for r, _, _ in words) + ' belong to no multi-word expression'
                        + (' (unlink_entry removes a word\'s own link)' if any(w.link for _, _, w in words) else ''),
                        kind='not-found')
    # Every named word must be a member. Among the expressions they name,
    # the one containing all of them wins, else ask.
    full = [l for l in candidates.values() if named <= set(l.tokens)]
    if len(full) != 1:
        raise ToolError('Several multi-word expressions include those words: '
                        + '; '.join(_mwe_desc(l, s) for l in candidates.values())
                        + '. Name a member set that belongs to just one of them.', kind='ambiguous')
    l = full[0]
    ws.add_op({'kind': 'unlink', 'link_id': l.id, 'token_id_hint': l.tokens[0], 'token_ids': list(l.tokens),
               **labelled(f'{ws.doc_label(doc.id)} s{s.index} {mwe_ref(l, s.index)}',
                          f'unlink phrase {qv(_linked(ws, l))}')})
    return ws.planned_note(1)


def t_set_document_metadata(ws: Workspace, document: str, field: str, value: str) -> str:
    names = ws.project.document_metadata
    name = next((n for n in names if n.lower() == (field or '').lower()), None)
    if not name:
        raise ToolError(f'No document metadata field "{field}". Fields: ' + (', '.join(names) or '(none configured)'),
                        kind='not-found')
    doc = ws.doc(document)
    old = doc.metadata.get(name, '')
    value = '' if value is None else str(value)
    op = {'kind': 'set_doc_metadata', 'document_id': doc.id, 'field': name, 'value': value,
          **labelled(ws.doc_label(doc.id), f'{name} ' + (f'{qv(old)} → {qv(value)}' if old else f'= {qv(value)}'))}
    if (old or '') == value:
        return back_to_stored(ws, planned_instead(ws, op))
    ws.add_op(op)
    return ws.planned_note(1)


def t_create_document(ws: Workspace, name: str, text: str, metadata: Optional[dict] = None) -> str:
    """PLAN: a new document from raw text. One sentence per line, and the words
    a Baseline save gives a first text, which the server makes."""
    name = (name or '').strip()
    if not name:
        raise ToolError('name must not be empty', kind='invalid-argument')
    clash = next((d for d in ws.documents() if name_fold(d.get('name') or '') == name_fold(name)), None)
    if clash is not None:
        raise ToolError(f'A document named {plain_quote(clash.get("name"))} already exists. Pick a different name.',
                        kind='conflict')
    text = (text or '').replace('\r\n', '\n')
    if not text.strip():
        raise ToolError('text must not be empty', kind='invalid-argument')
    meta = {}
    for k, v in (metadata or {}).items():
        n = next((x for x in ws.project.document_metadata if x.lower() == k.lower()), None)
        if not n:
            raise ToolError(f'No document metadata field "{k}". Fields: ' + (', '.join(ws.project.document_metadata) or '(none)'),
                            kind='not-found')
        meta[n] = '' if v is None else str(v)
    sents = split_sentences(text)
    words = planned_word_count(ws.project, text)
    ws.add_op({'kind': 'create_document', 'name': name, 'text': text, 'metadata': meta,
               'label': f'New document {qv(name)}: {len(sents)} sentence{"s" if len(sents) != 1 else ""}, {words} words'})
    # A job only lists a new document as proposed (REV-JR2-5).
    return ws.planned_note(1) + f' ({len(sents)} sentences, {words} words' + next_step(
        ws, ' will be tokenized.)', '.)')


PIECE_KEYS = ('span_ids', 'token_ids', 'link_ids')


def _empty_pieces() -> Dict[str, Any]:
    return {'span_ids': [], 'token_ids': [], 'link_ids': [], 'on': {}, 'left': [], 'contributed': []}


def _has_pieces(pieces) -> bool:
    return any(pieces[k] for k in PIECE_KEYS)


def _review_pieces(obj, f=None, into=None, project=None) -> Dict[str, list]:
    """Ids of the pieces of a sentence, word, or morpheme (a sentence includes
    its words) that await review: spans (only field ``f`` when given), links,
    multi-word expressions, and token metadata (only when no field is named).
    A multi-word expression is listed once however many members are seen.
    Each piece that is a contributor's work, not machine output, is listed
    again under ``contributed``: a contributor's approval leaves it for a
    reviewer (``Stamps.confirm``).

    A value the field's closed tagset does not take is left out and listed
    under ``left`` as ``(value, field, what it is on)``: off the list, a
    machine value is exempt only while it is unreviewed, so confirming it is
    refused, and with it the whole batch. It stays unreviewed, as the app's
    own confirm leaves it."""
    out = into if into is not None else _empty_pieces()
    for name, sp in obj.fields.items():
        if (f is None or name == f.name) and needs_review(sp.metadata):
            field = project.field_by_layer(sp.layer_id) if project is not None else None
            if field is not None and not all(value_set_allows(c, sp.value) for c in field.value_sets):
                out['left'].append((sp.value, name, _what(obj)[:40]))
                continue
            out['span_ids'].append(sp.id)
            _note_contributed(out, sp.id, sp.metadata)
            # Which token carries it. A span on a token another op in the plan
            # deletes is gone without ever being named, and confirming it after
            # the delete fails the whole batch.
            out['on'][sp.id] = obj.id
    if isinstance(obj, Sentence):
        if f is None or f.scope != 'Sentence':
            for w in obj.words:
                _review_pieces(w, f, out, project)
        return out
    if f is None:
        if obj.link and needs_review(obj.link.metadata):
            out['link_ids'].append(obj.link.id)
            _note_contributed(out, obj.link.id, obj.link.metadata)
            out['on'][obj.link.id] = obj.id
        for l in getattr(obj, 'mwes', ()):
            if needs_review(l.metadata) and l.id not in out['link_ids']:
                out['link_ids'].append(l.id)
                _note_contributed(out, l.id, l.metadata)
        if needs_review(obj.metadata):
            out['token_ids'].append(obj.id)
            _note_contributed(out, obj.id, obj.metadata)
    if isinstance(obj, Word):
        if project is not None and project.morphemes_hidden:
            # With morphemes off a word's morphemes are not seen, so they are
            # not vouched for, as the app's accept leaves them: only the link
            # the word shows from its only morpheme is (shown_link_holder),
            # and that morpheme's own provenance, which the link vouches for
            # (plaid-igt's _reviewableIdsOf).
            holder = shown_link_holder(obj)
            if holder is not obj and f is None:
                if needs_review(holder.link.metadata):
                    out['link_ids'].append(holder.link.id)
                    _note_contributed(out, holder.link.id, holder.link.metadata)
                    out['on'][holder.link.id] = holder.id
                if needs_review(holder.metadata):
                    out['token_ids'].append(holder.id)
                    _note_contributed(out, holder.id, holder.metadata)
            return out
        for m in obj.morphemes:
            _review_pieces(m, f, out, project)
    return out


def _note_contributed(out, piece_id: str, metadata) -> None:
    if prov_state(metadata) == CONTRIBUTED_STATE:
        out['contributed'].append(piece_id)


def _pieces_label(pieces: Dict[str, list]) -> str:
    bits = []
    for key, noun in (('span_ids', 'value'), ('link_ids', 'link'), ('token_ids', 'segmentation')):
        n = len(pieces[key])
        if n:
            bits.append(f'{n} {noun}{"s" if n != 1 else ""}')
    return ', '.join(bits)


def _what(obj) -> str:
    return obj.text if isinstance(obj, Sentence) else (obj.surface if isinstance(obj, Word) else obj.form)


def _left_phrase(left: List[tuple], limit: int = 5) -> str:
    """What a confirmation leaves for being off a closed tagset, each value
    with its field and what it is on: ``PST (Gloss, ka)``. '' for none."""
    if not left:
        return ''
    items = [f'{value} ({field}, {what})' if what else f'{value} ({field})' for value, field, what in left]
    more = f', and {len(items) - limit} more' if len(items) > limit else ''
    return 'Not in the tagset, left unconfirmed: ' + ', '.join(items[:limit]) + more + '.'


def _left_label(left: List[tuple]) -> str:
    return f', {len(left)} not in the tagset left unconfirmed' if left else ''


def _document_confirm_op(ws: Workspace, doc: IgtDoc, f, left: List[tuple]) -> Optional[Dict[str, Any]]:
    pieces = _empty_pieces()
    for s in doc.sentences:
        _review_pieces(s, f, pieces, ws.project)
    mine = pieces.pop('left')
    left.extend(mine)
    if not _has_pieces(pieces):
        return None
    return {'kind': 'confirm', **pieces, 'doc': doc.id,
            **labelled(ws.doc_label(doc.id), f'confirm {_pieces_label(pieces)}' + (f' ({f.name})' if f else '')
                       + _left_label(mine))}


def t_confirm(ws: Workspace, document: Optional[str] = None, refs=None, field: Optional[str] = None,
              documents=None) -> str:
    """PLAN: mark annotations awaiting review (machine-made and unconfirmed,
    or a contributor's) as verified, after checking them. `documents` names
    several, or "all" for every document with such material: a plan over
    the whole project is asked for in words, never staged by omission."""
    f = ws.project.field(field) if field else None
    staged: List[Dict[str, Any]] = []
    left: List[tuple] = []
    refs = _refs(refs)
    if refs and not document:
        raise ToolError('refs need a document', kind='invalid-argument')
    if not document and not documents:
        raise ToolError('Name a document, or documents: a list of names, or ["all"] for every document with '
                        'annotations awaiting review.', kind='invalid-argument')
    if not document:
        # Only the WORD "all" means the whole project (core.scope.is_all). The
        # documents with reviewable spans or morphemes are found by query, then
        # each is read so links and multi-word expressions count too.
        from .queries import q_review_docs
        ids = review_documents(ws, documents, lambda: q_review_docs(ws, f),
                               'Confirm document by document, or narrow with field.')
        docs = [ws.doc(i) for i in ids]
        for doc in docs:
            op = _document_confirm_op(ws, doc, f, left)
            if op:
                staged.append(op)
    elif refs:
        doc = ws.doc(document)
        for ref in refs:
            obj = resolve_in(ws, doc, ref)
            if isinstance(obj, Morpheme) and ws.project.morphemes_hidden:
                raise ToolError(f'{ref}: {MORPHEMES_OFF}', kind='not-allowed')
            pieces = _review_pieces(obj, f, project=ws.project)
            mine = pieces.pop('left')
            left.extend(mine)
            if not _has_pieces(pieces):
                continue
            # `named`: the model chose this material by reference, so it is a
            # write to it, and a change in the same plan that deletes any of it
            # is refused as the plan is built. A confirmation of a whole
            # document names nothing and carries no such flag.
            staged.append({'kind': 'confirm', **pieces, 'named': True,
                           # A sentence named whole: its row is placed at
                           # the sentence, not at the word its first id is on.
                           **({'sentence_id': obj.id} if isinstance(obj, Sentence) else {}),
                           **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)} {qv(_what(obj)[:40])}',
                                      f'confirm {_pieces_label(pieces)}' + (f' ({f.name})' if f else '')
                                      + _left_label(mine))})
    else:
        op = _document_confirm_op(ws, ws.doc(document), f, left)
        if op:
            staged.append(op)
    ws.add_ops(staged)

    def size(op):
        return sum(len(v) for k, v in op.items() if k.endswith('_ids'))
    n = sum(size(op) for op in staged)
    if not staged:
        if left:
            return _left_phrase(left) + ' Nothing else awaits review there.'
        return 'Nothing to confirm: no annotations awaiting review there.'
    if ws.requester_reviewed():
        theirs = sum(len(op.get('contributed') or []) for op in staged)
        out = ws.planned_note(len(staged)) + f' ({confirm_preview(n - theirs, theirs)})'
    else:
        out = ws.planned_note(len(staged)) + f' ({n} annotation{"s" if n != 1 else ""} will be marked verified.)'
    if left:
        out += ' ' + _left_phrase(left)
    if not document and len(staged) > 1:
        out += '\n' + by_document([ws.doc_label(op['doc']) for op in staged for _ in range(size(op))])
    return out


def t_discard_analysis(ws: Workspace, document: str, refs) -> str:
    """PLAN: delete a word's unverified machine-made analysis (the editor's
    discard gesture): its machine links, values, and morphemes go; human and
    verified pieces stay, with the morpheme they are on."""
    doc = ws.doc(document)
    reshape_guards(ws, doc)
    words: List[tuple] = []
    for ref in _refs(refs):
        obj = resolve_in(ws, doc, ref)
        if isinstance(obj, Sentence):
            words.extend((f'{ref}.{w.ref}', w) for w in obj.words)
        elif isinstance(obj, Word):
            words.append((ref, obj))
        else:
            raise ToolError(f'{ref}: discard_analysis works on words (sN.wN), not single morphemes',
                            kind='invalid-argument')
    staged: List[Dict[str, Any]] = []
    kept = False
    for ref, w in words:
        refuse_shape_and_analysis(ws, w.id, ref, analysing=True)
        link_ids, span_ids, morpheme_ids = [], [], []
        reset_first = None

        def attached(t):
            if t.link and is_machine(t.link.metadata):
                link_ids.append(t.link.id)
            span_ids.extend(sp.id for sp in t.fields.values() if is_machine(sp.metadata))
        attached(w)
        survivors = []
        if ws.project.morphemes_hidden:
            # As the app's discard with morphemes off: the word's own work,
            # and the link it shows from its only morpheme, whose morpheme is
            # reset as a proposed first morpheme is. No other morpheme is
            # touched, since nobody sees it.
            holder = shown_link_holder(w)
            if holder is not w:
                if is_machine(holder.link.metadata):
                    link_ids.append(holder.link.id)
                if is_machine(holder.metadata):
                    reset_first = holder.id
        else:
            for i, m in enumerate(w.morphemes):
                # One that holds a person's link or value stays: deleting it
                # would take that work with it.
                if i > 0 and is_machine(m.metadata) and not (
                        (m.link and not is_machine(m.link.metadata))
                        or any(not is_machine(sp.metadata) for sp in m.fields.values())):
                    morpheme_ids.append(m.id)  # spans and links cascade with the token
                    continue
                survivors.append(m)
                attached(m)
            # Beside a machine morpheme that stays, a first one keeps its form.
            if (survivors and is_machine(survivors[0].metadata)
                    and not any(is_machine(m.metadata) for m in survivors[1:])):
                reset_first = survivors[0].id
            elif any(is_machine(m.metadata) for m in survivors):
                kept = True
        gaps = gaps_after_discard(w, morpheme_ids, reset_first)
        renumber = [{'id': m.id, 'precedence': i + 1} for i, m in enumerate(survivors) if m.index != i + 1]
        if not (link_ids or span_ids or morpheme_ids or reset_first):
            continue
        # A morpheme that stays keeps the type its entry gave it (ruling Q1).
        keep_types = [{'id': m.id, 'type': m.entry_type} for m in w.morphemes
                      if m.link and m.link.id in link_ids and m.entry_type
                      and m.id != reset_first and m.id not in morpheme_ids]
        bits = _pieces_label({'span_ids': span_ids, 'link_ids': link_ids, 'token_ids': []})
        if ws.project.morphemes_hidden:
            # The morpheme under the link the word shows, reset as the app's
            # discard resets it: named as hidden, since nobody sees it.
            if reset_first:
                bits = (bits + ', ' if bits else '') + 'the machine mark on its hidden morpheme'
        elif morpheme_ids or reset_first:
            bits = (bits + ', ' if bits else '') + 'the segmentation'
        staged.append({'kind': 'discard_analysis', 'word_id': w.id, 'link_ids': link_ids, 'span_ids': span_ids,
                       'morpheme_ids': morpheme_ids, 'reset_first_id': reset_first, 'renumber': renumber,
                       **({'keep_types': keep_types} if keep_types else {}),
                       **({'gaps': gaps} if gaps else {}),
                       **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)} {qv(w.surface)}', f'discard unverified {bits}')})
    # A value planned earlier on a span the discard deletes is taken out: the
    # discard, staged after it, is the last word, and the value's write would
    # name a span the same batch has deleted.
    doomed = {sid for op in staged for sid in op['span_ids']}
    taken = [o for o in ws.ops if o.get('kind') == 'set_span' and o.get('span_id') in doomed]
    with ws.staging():
        ws.take_back(taken)
        ws.add_ops(staged)
    if not staged and kept:
        return ("Nothing to discard: a machine-made morpheme that holds a person's gloss or link stays, and there is "
                'no other machine-made, unconfirmed analysis there.')
    if not staged:
        return 'Nothing to discard: no machine-made, unconfirmed analysis there.'
    note = ws.planned_note(len(staged))
    if taken:
        note += (f' {len(taken)} value{"s" if len(taken) != 1 else ""} planned on what it discards '
                 f'{"were" if len(taken) != 1 else "was"} taken out of the plan.')
    return note


def t_set_morpheme(ws: Workspace, document: str, ref: str, form: Optional[str] = None,
                   type: Optional[str] = None, replace_typed: bool = False) -> str:
    """PLAN: change one morpheme's form and/or type in place, keeping the
    chain and every value on it (set_analysis replaces the whole chain). A
    whole form a person gave is not respelled, unless replace_typed."""
    ws.refuse_hidden_morphemes()
    doc = ws.doc(document)
    ref = (ref or '').strip()
    if form is None and type is None:
        raise ToolError('Give form and/or type.', kind='invalid-argument')
    new = None
    if form is not None:
        new = str(form).strip()
        if not new:
            raise ToolError('form must not be empty (set_analysis to remove a morpheme from the chain)',
                            kind='invalid-argument')
    t = (morph_type(type) if str(type).strip() else None) if type is not None else None
    if _planned_place(ws, doc, ref) is not None:
        # A morpheme of the analysis this plan writes for the word: the
        # change goes into that analysis (the stored morpheme is on its way
        # out, or is the first one the analysis keeps and rewrites).
        n = 0
        with ws.staging():
            if new is not None:
                n += edit_planned_morpheme(ws, doc, ref, _planned_place(ws, doc, ref), form=new)
            if type is not None:
                n += edit_planned_morpheme(ws, doc, ref, _planned_place(ws, doc, ref), morph_type=t)
        return ws.planned_note(n)
    m = _need(resolve_in(ws, doc, ref), Morpheme, ref)
    # The plan unlinks it: the type is its own then, and this one stands over
    # the one the unlink would keep from the entry (Q1).
    # So does a planned delete of its entry, which takes the link (REV-LAST-5).
    goes_at = max((i for i, o in enumerate(ws.ops) if m.link is not None and (
        (o.get('kind') == 'unlink' and o.get('link_id') == m.link.id)
        or (o.get('kind') == 'delete_entry' and o.get('item_id') == m.link.item_id))), default=-1)
    # A link the plan makes after any of those leaves it linked, as a stored
    # one does (W2-R): the type would be a hidden copy (R2).
    planned = max(((i, o) for i, o in enumerate(ws.ops) if o.get('kind') == 'link' and o.get('token_id') == m.id),
                  key=lambda p: p[0], default=None)
    linked_later = planned is not None and planned[0] > goes_at
    unlinking = goes_at >= 0 and not linked_later
    if type is not None and linked_later:
        lo = planned[1]
        kind = 'existing' if lo.get('item_id') else 'new'
        t_ = _entry_goes_by(ws, kind, {'id': lo['item_id']} if kind == 'existing' else lo.get('new_entry_key'))
        view = ws.view_of_item(lo['item_id']) if kind == 'existing' else None
        entry = view.label(lo['item_id']) if view is not None else qv(lo.get('entry_form') or '')
        goes = f'goes by its type {qv(t_)}' if t_ else 'has no type'
        raise ToolError(f'{ref} is linked to {entry} in this plan, which {goes}, and a linked morpheme\'s type is '
                        f'its entry\'s. Set it with set_entry_field (field "morphType") on {entry}, or take the '
                        f'link out of the plan to give this morpheme a type of its own.', kind='conflict')
    if type is not None and m.link is not None and not unlinking:
        # A linked morpheme's type is its entry's, as the editor's type row
        # edits the entry: a type planned on the morpheme would change nothing
        # anyone sees.
        vocab = next((v for v in ws.project.vocabs if v['id'] == m.link.vocab_id), None)
        entry = ws.view(vocab).label(m.link.item_id) if vocab else 'a lexicon entry'
        goes = f'goes by its type {qv(m.entry_type)}' if m.entry_type else 'has no type'
        raise ToolError(f'{ref} is linked to {entry}, which {goes}, and a linked morpheme\'s type is its '
                        f'entry\'s. Set it with set_entry_field (field "morphType") on {entry}, or '
                        f'unlink_entry first to give this morpheme a type of its own.', kind='conflict')
    word_ref_ = ref.rsplit('.', 1)[0]
    w = resolve(doc, word_ref_)
    refuse_shape_and_analysis(ws, w.id, word_ref_, analysing=True)
    if new is not None:
        same_pieces(ref, m.form, m.gaps, new)
    in_pieces = bool(m.gaps and persons_form(m.metadata))
    respells = new is not None and new != m.form and (in_pieces or typed_whole(w) is not None)
    if respells and not asked_to_replace(ws, replace_typed):
        raise ToolError(f'{ref} (in {qv(w.surface)}): a person '
                        + (f'made this the morpheme {qv(m.form)} in several pieces' if in_pieces else
                           f'gave this word the whole form {qv(m.form)}')
                        + (', and a job never respells it. Leave the form as it is.' if ws.UNATTENDED else
                           '. Only when the user asks to respell it, replace_typed: true.'), kind='not-allowed')
    staged: List[Dict[str, Any]] = []
    dropped: List[Dict[str, Any]] = []
    if new is not None:
        # A correction of this one morpheme: stamped when applied, unlike a
        # respelling carried into the forms.
        op = {**morpheme_form_op(ws, doc, word_ref_, w, m, new), 'restamp': True}
        if respells:
            op['label'] += RESPELLS_PIECES if in_pieces else RESPELLS_TYPED
        if new != m.form:
            staged.append(op)
        else:
            dropped += planned_instead(ws, op)
    if type is not None:
        op = {'kind': 'set_morph_type', 'morpheme_id': m.id, 'morph_type': t, **held_of([m.metadata]),
              **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)} (in {qv(w.surface)})',
                         'morpheme type ' + (f'{qv(m.morph_type)} → ' if m.morph_type else '= ')
                         + (qv(t) if t else '(cleared)'))}
        if t is None:
            # As the grid's Type list does (choose_type, REV-CLITIC CL-9,
            # CL-16): clearing a clitic's type takes back the "=" that types
            # it, and clearing any other type keeps the "=", which then types
            # this morpheme unless its entry has a type.
            k = next(i for i, x in enumerate(w.morphemes) if x.id == m.id)
            changes = choose_type([{'morph_type': x.morph_type, 'form': x.form, 'gaps': x.gaps,
                                    'entry_type': None if unlinking and x.id == m.id else x.entry_type,
                                    'type_from_equals': (x.metadata or {}).get('morphTypeFromEquals'),
                                    'equals_before': x.equals_before} for x in w.morphemes], k, None)
            taken = [w.morphemes[j].id for j, c in enumerate(changes) if 'equals_before' in c]
            if taken:
                op['equals_taken'] = taken
            if changes[k].get('morph_type'):
                op['equals_type'] = changes[k]['morph_type']
                op['label'] += f' (its "=" makes it {op["equals_type"]})'
        # The type the "=" rule gave, chosen as it stands, loses its record.
        ruled = t is not None and (m.metadata or {}).get('morphTypeFromEquals') == t
        if t != (m.morph_type or None) or ruled or unlinking:
            staged.append(op)
        else:
            # Set back to what it holds: the type change planned for it goes.
            dropped += planned_instead(ws, op)
    ws.add_ops(staged)
    ws.take_back(dropped)
    if dropped:
        what = ' and '.join(k for k, n in (('form', 'set_morpheme_form'), ('type', 'set_morph_type'))
                            if any(op['kind'] == n for op in dropped))
        return (f'Took back the planned {what} change to {ref}: it keeps its stored {what}. '
                + ws.planned_note(len(staged)))
    return ws.planned_note(len(staged))


# --- comments -------------------------------------------------------------------


# --- restore ------------------------------------------------------------------------

def _restore_lines(ws: Workspace, summary: dict) -> List[str]:
    """The dry run's counts, as the editor's restore dialog lists them, in
    this app's names for its layers."""
    roles = {ws.project.sentence_layer_id: 'sentence', ws.project.word_layer_id: 'word',
             ws.project.morpheme_layer_id: 'morpheme'}

    def span_phrase(layer_id, n):
        f = ws.project.field_by_layer(layer_id)
        return f'{n} {f.name if f else "annotation"} value{"s" if n != 1 else ""}'

    return history.restore_lines(
        summary,
        tokens=lambda layer_id, n: f'{n} {roles.get(layer_id, "token")}{"s" if n != 1 else ""}',
        spans=span_phrase,
        relations=lambda n: f'{n} relation{"s" if n != 1 else ""}',
        links=lambda n: f'{n} lexicon link{"s" if n != 1 else ""}')


def t_restore_document(ws: Workspace, document: str, as_of: str) -> str:
    """PLAN: put a document back as it was at a moment in its history. Shared
    with every app (core/history.py), naming this one's layers."""
    return history.restore_document(ws, document, as_of, lines=lambda s: _restore_lines(ws, s),
                                    extra=lambda doc: {'doc': doc.id})


