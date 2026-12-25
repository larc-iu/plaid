"""Changes over the whole corpus at once.

A field-wide replacement is stored as a PREDICATE (the field, the pattern,
the replacement) and resolved to spans when the plan is approved, the same
way a whole-document review is (see :mod:`.review`). Stored per span it
would not fit the record. It is a rule (core/rules.py): it keeps a digest of
what it matched in each document, and approval refuses the whole plan when it
finds anything else there, so what is written is what the card counted.

The engine applies the pattern, so only matches come back and a corpus of
any size can be searched: what is capped is the number of CHANGES one plan
may make, which is what the user has to be able to approve.
"""

from collections import Counter
from typing import Any, Callable, Dict, List, Optional, Tuple

from ..core import opkind, rules, work
from ..core.bidi import qname, qrx, qv
from ..core.keep import is_keep
from ..core.limits import SAMPLE_LINES
from ..core.provenance import unmark
from ..core.history import doc_label
from ..core.project import word_ref
from ..core.plan import MANY, by_document
from ..core.tools import ValueRefusal
from ..core.replace import replacer
from .corpus import Corpus, rx
from .grew import escape_regex
from .plan import DOCUMENT_SHAPE, KIND, SENTENCE_SHAPE, WORD_SHAPE, matched
from .settle import replace_label
from .project import (FEATURES, UdProject, feature_key, feature_refusal, normalize_feature,
                      space_refusal)
from .tools import FIELDS, ToolError, Workspace, _check_feature

REPLACE_FIELDS = FIELDS + ('deprel',)
REPLACE_MAX = 5000   # changes one plan may make; past it, narrow and go in passes


def _where(c: Corpus, field: str, spec: Dict[str, Any], document_id: Optional[str]) -> Tuple[List[Any], List[str]]:
    if field == 'deprel':
        where: List[Any] = [c.dep('?r', value=spec)]
        if document_id:
            where.append(['in', '?r.doc', [document_id]])
        return where, ['?r']
    where = [c.field(field, '?s', value=spec), c.on('?s'), c.word('?t')]
    if document_id:
        where.append(['in', '?s.doc', [document_id]])
    return where, ['?s', '?t']


def matches(c: Corpus, field: str, spec: Dict[str, Any], document_id: Optional[str], cap: int) -> List[list]:
    """The entity rows the pattern matches, ``cap + 1`` at most so the caller
    can tell a capped read from a full one."""
    where, find = _where(c, field, spec, document_id)
    return c.entities(where, find, cap + 1, [[f'{find[-1]}.doc'], [f'{find[-1]}.begin']] if field != 'deprel' else None)


def changes(rows: List[list], field: str, rep: Callable[[str], str]) -> List[Dict[str, Any]]:
    """What a replacement changes, from the rows the engine matched: one
    entry per span or relation whose value actually differs afterwards."""
    out = []
    for row in rows:
        ent = row[0]
        if not isinstance(ent, dict):
            continue
        cur = ent.get('value') or ''
        if cur == '':
            continue
        new = rep(cur)
        if new == cur:
            continue
        entry = {'id': ent['id'], 'document_id': ent.get('document'), 'old': cur, 'new': new,
                 'metadata': ent.get('metadata')}
        if field != 'deprel':
            tok = row[1] if len(row) > 1 and isinstance(row[1], dict) else {}
            entry['token_id'] = tok.get('id')
            entry['layer_id'] = ent.get('layer')
        else:
            # A root is a self-relation (head 0), so the label `root` belongs
            # to it and to nothing else.
            entry['is_root'] = bool(ent.get('source')) and ent.get('source') == ent.get('target')
        out.append(entry)
    return out


def root_rule(found: List[Dict[str, Any]]) -> Optional[str]:
    """Why a deprel replacement breaks the one-root rule set_head keeps, or
    None: `root` given to a relation with a head word, or a root relabelled to
    anything else."""
    made = sum(1 for ch in found if ch['new'] == 'root' and not ch.get('is_root'))
    unmade = sum(1 for ch in found if ch.get('is_root') and ch['new'] != 'root')
    if made:
        return (f'This would label {made} dependenc{"y" if made == 1 else "ies"} with a head word "root". '
                'The deprel "root" belongs to head 0: make a word the root with set_head (head 0).')
    if unmade:
        return (f'This would relabel {unmade} root{"s" if unmade != 1 else ""} to something else, and a root\'s '
                'deprel is "root". Give the word a head with set_head instead.')
    return None


def _replacer(field: str, *args) -> Callable[[str], str]:
    """What a replacement makes of one value of ``field``. A feature it
    changes is written as every writer of one writes it, ``Key=Value`` with
    no space around either half."""
    rep = replacer(*args)
    if field != FEATURES:
        return rep

    def pair(value: str) -> str:
        new = rep(value)
        return value if new == value else (normalize_feature(new) or (None, None, new))[2]
    return pair


def spec_of(op: Dict[str, Any]) -> Tuple[Dict[str, Any], Callable[[str], str]]:
    spec = rx(op['pattern'], regex=bool(op.get('regex')), whole=bool(op.get('whole')),
              case_sensitive=bool(op.get('case_sensitive')))
    rep = _replacer(op.get('field'), op['pattern'], op.get('replacement') or '', bool(op.get('regex')),
                    bool(op.get('whole')), bool(op.get('case_sensitive')))
    return spec, rep


def resolve_replace(client, project: UdProject, op: Dict[str, Any]) -> List[Dict[str, Any]]:
    """The per-span ops a stored replacement stands for, read from the corpus
    NOW. Approval has already refused the plan if a matched document moved,
    so this is what the preview counted."""
    from .tools import Workspace
    ws = Workspace(client, project)
    c = Corpus(ws)
    spec, rep = spec_of(op)
    field = op['field']
    rows = matches(c, field, spec, op.get('document_id'), REPLACE_MAX)
    if len(rows) > REPLACE_MAX:
        raise ValueRefusal(f'the replacement now matches more than {REPLACE_MAX} values', kind='too-large')
    found = changes(rows, field, rep)
    if field == 'deprel':
        refusal = root_rule(found)
        if refusal:
            raise ValueRefusal(refusal, kind='conflict')
    return replace_ops(found, field)


def replace_ops(found: List[Dict[str, Any]], field: str) -> List[Dict[str, Any]]:
    """The per-span ops of a replacement's changes (:func:`changes`), each
    flagged when it replaces a person's work (``work.FLAG``), as the query
    read it: what staging digests and approval finds again (core/rules.py)."""
    out = []
    for ch in found:
        flag = {work.FLAG: 1} if work.protected(ch.get('metadata')) else {}
        if field == 'deprel':
            out.append({'kind': 'set_deprel', 'relation_id': ch['id'], 'deprel': ch['new'],
                        'document_id': ch['document_id'], 'ref': None,
                        'label': f'deprel {qv(ch["old"])} → {qv(ch["new"])}',
                        # The kind has no target, so the digest names the relation here.
                        rules.FOUND_ON: ['relation', ch['id']], **flag})
        else:
            out.append({'kind': 'set_span', 'layer_id': ch['layer_id'], 'token_id': ch['token_id'],
                        'span_id': ch['id'], 'value': ch['new'], 'field': field,
                        'feature': feature_key(field, ch['old']),
                        'document_id': ch['document_id'], 'ref': None,
                        'label': f'{field} {qv(ch["old"])} → {qv(ch["new"])}', **flag})
    return out


def t_replace_in_field(ws: Workspace, field: str = None, pattern: str = None, replacement: str = None,
                       regex: bool = False, whole: bool = False, document: str = None,
                       case_sensitive: bool = True) -> str:
    """PLAN: substitute inside every value of a column that matches, across
    the project or in one document. Case counts unless the model asks
    otherwise, as in igt (H12-RULES-1)."""
    if not field:
        raise ToolError('Give field: the column to change. One of: ' + ', '.join(REPLACE_FIELDS),
                        kind='invalid-argument')
    if field not in REPLACE_FIELDS:
        raise ToolError(f'Unknown field "{field}". One of: ' + ', '.join(REPLACE_FIELDS), kind='invalid-argument')
    if replacement is None:
        raise ToolError('Give replacement: the text that takes the place of what the pattern matches '
                        '("" clears it).', kind='invalid-argument')
    replacement = unmark(replacement, 'replacement')
    if field == 'deprel' and not (replacement or '').strip():
        raise ToolError('A dependency cannot have an empty label. del_relation removes a head outright.',
                        kind='invalid-argument')
    rep = _replacer(field, pattern, replacement, bool(regex), bool(whole), bool(case_sensitive))
    spec = rx(pattern, regex=bool(regex), whole=bool(whole), case_sensitive=bool(case_sensitive))
    document_id = ws.resolve_document_id(document) if document else None
    c = ws.corpus
    ws.on_progress(f'Finding every {field} matching "{pattern}"…')
    rows = matches(c, field, spec, document_id, REPLACE_MAX)
    if len(rows) > REPLACE_MAX:
        raise ToolError(f'More than {REPLACE_MAX} {field} values match "{pattern}", more than one plan '
                        f'may change. Narrow it (a document, a stricter pattern) and go in passes.', kind='too-large')
    found = changes(rows, field, rep)
    if not found:
        return (f'Nothing to change: no {field} matches "{pattern}"' if not rows
                else f'Nothing to change: {len(rows)} {field} value(s) match "{pattern}", but the '
                     f'replacement leaves every one of them as it is')
    if field == FEATURES:
        _check_features(ws, c, found, document_id, opkind.target_of(KIND, {
            'kind': 'replace_scope', 'field': field, 'pattern': pattern, 'replacement': replacement,
            'document_id': document_id}))
    elif field == 'deprel' and root_rule(found):
        raise ToolError(root_rule(found), kind='invalid-argument')
    # Every change found changes its value, so a space in a replacement is
    # one being written (plaid-ud's spaceRefusal, REV-HFU-3).
    for value in sorted({ch['new'] for ch in found if ch['new']}):
        spaced = space_refusal(field, value)
        if spaced:
            raise ToolError(spaced, kind='invalid-argument')
    if field != FEATURES:
        # A value-set rule refuses what it does not list, whatever the pattern
        # turned the value into. The change is staged as one scope, found
        # again at approval, so it is asked here.
        layer = ws.project.relation_layer_id if field == 'deprel' else None
        for value in sorted({ch['new'] for ch in found if ch['new']}):
            ws.refuse_value(layer or ws.project.span_layers.get(field), value)
    docs = sorted({ch['document_id'] for ch in found if ch['document_id']})
    _clear_of_reshapes(ws, docs)
    names = {d['id']: d.get('name') or d['id'] for d in ws.documents()}
    # Spread down the documents as the card's sample is, each at its word.
    sample = []
    for ch in rules.sample(found, lambda ch: ch.get('document_id'),
                           lambda ch: int(work.protected(ch.get('metadata')))):
        ref = _ref_of(ws, field, ch)
        sample.append(f'{doc_label(ws, ch["document_id"], qname)}{" " + ref if ref else ""}: '
                      f'{field} {qv(ch["old"])} → {qv(ch["new"])}')
    where = f' in {doc_label(ws, document_id, qname)}' if document_id else f' in {len(docs)} document(s)'
    # What it replaces is found again only when it is approved, so the values
    # a person made or accepted are counted now, from what the query returned.
    accepted = sum(1 for ch in found if work.protected(ch.get('metadata')))
    shown = qrx(pattern) if regex else qv(pattern)
    op = {'kind': 'replace_scope', 'field': field, 'pattern': pattern, 'replacement': replacement,
          'regex': bool(regex), 'whole': bool(whole), 'case_sensitive': bool(case_sensitive),
          'document_id': document_id, 'documents': docs, 'count': len(found), MANY: True, 'ref': None,
          work.COUNTED: accepted, 'change': f'{field} {shown} → {qv(replacement)}',
          'unit': ['dependency', 'dependencies'] if field == 'deprel' else ['value', 'values'],
          # A rule (core/rules.py): what it matched, by document, found again
          # and compared at approval, so an edit elsewhere in a matched
          # document leaves it standing.
          'matched': matched(replace_ops(found, field)),
          CARD: _card(field, pattern, replacement, bool(regex), bool(whole), bool(case_sensitive),
                      found, names, lambda ch: _sample_row(ws, field, ch))}
    full = rules.too_many(KIND, ws.ops, len(found), docs)
    if full:
        raise ToolError(full, kind='too-large')
    ws.add_op({**op, 'label': replace_label(ws, op, len(found), len(docs), accepted)})
    ws.replace_found[opkind.target_of(KIND, op)] = found
    # Counted by document, never by name: two documents may share one, and
    # their counts are then told apart by id.
    labels = {did: doc_label(ws, did) for did in docs}
    counts = '' if document_id else by_document([labels[ch['document_id']]
                                                 for ch in found if ch['document_id']])
    counts = '\n' + counts if counts else ''
    return (f'Planned {len(found)} {field} change(s){where}, as one row on the card.'
            + (f' {accepted} of them replace work a person made or accepted, and the card says so.'
               if accepted else '')
            + f'{counts}\nFor example:\n  '
            + '\n  '.join(sample) + (f'\n  … {len(found) - SAMPLE_LINES} more' if len(found) > SAMPLE_LINES else '')
            + '\nsearch shows every match with its reference.' + KEEP_HINT)


#: How a value is kept out of a corpus-wide change (core.keep), said after one
#: is planned rather than in a tool description every turn pays for.
KEEP_HINT = ' To leave one value out, set it (set_field, or set_head for a head) to what it holds now.'


#: The key a replace_scope op carries for its card row while it is in the
#: turn's plan. The row goes in `changes` only (``Workspace.plan_payload``).
CARD = 'card'


def _card(field: str, pattern: str, replacement: str, regex: bool, whole: bool, case_sensitive: bool,
          found: List[Dict[str, Any]], names: Dict[str, str],
          describe: Callable[[Dict[str, Any]], Dict[str, Any]]) -> Dict[str, Any]:
    """The card row's ``rule``, as igt's corpus-wide rules have it
    (:func:`core.rules.card`): the total, the count in each document, how it
    matches, every distinct change it makes, and a sample, those replacing a
    person's work first, each row made by ``describe``."""
    kind = 'set_deprel' if field == 'deprel' else 'set_span'
    out = rules.card({'tool': 'replace_in_field', 'counts': {kind: len(found)},
                      'args': {'field': field, 'pattern': pattern, 'replacement': replacement,
                               'regex': regex, 'whole': whole, 'case_sensitive': case_sensitive}},
                     found, lambda ch: ch.get('document_id'), lambda d: names.get(d, d),
                     describe, lambda ch: int(work.protected(ch.get('metadata'))))
    out['mode'] = rules.match_mode(pattern, regex, whole, case_sensitive)
    rows, more = rules.transitions(found, lambda ch: (ch['old'], ch['new']),
                                   rules.surprises(pattern, regex, whole, case_sensitive))
    out[rules.TRANSITIONS] = rows
    out[rules.TRANSITIONS_MORE] = more
    out[rules.UNIT] = ['dependency', 'dependencies'] if field == 'deprel' else ['value', 'values']
    return out


def _sample_row(ws: Workspace, field: str, ch: Dict[str, Any]) -> Dict[str, Any]:
    """The card row of one change a replacement found, placed at its word as
    any change's row is. The query names the value, not the word's place, so
    the document is read for it: only a sample's, at most
    :data:`SAMPLE_LINES` documents."""
    from .changes import describe_change
    [op] = replace_ops([ch], field)
    ref = _ref_of(ws, field, ch)
    if ref:
        op['ref'] = ref
    return describe_change(ws, op)


def _ref_of(ws: Workspace, field: str, ch: Dict[str, Any]) -> Optional[str]:
    """The reference (``s3.w2``) of the word a replacement's change is on,
    read off its document, or None."""
    did = ch.get('document_id')
    if not did:
        return None
    for sentence in ws.doc(did).sentences:
        w = next((w for w in sentence.words
                  if (w.relation_id == ch['id'] if field == 'deprel' else w.id == ch.get('token_id'))), None)
        if w is not None:
            return word_ref(sentence, w)
    return None


def renames(found: List[Dict[str, Any]]) -> List[Tuple[Dict[str, Any], str, str]]:
    """The changes a features replacement makes that give the word another
    feature than it had: ``(change, the old name, the new one)``."""
    out = []
    for ch in found:
        old, new = feature_key(FEATURES, ch['old']), (normalize_feature(ch['new']) or (None,))[0]
        if new and new != old:
            out.append((ch, old, new))
    return out


def named_pairs(ws: Workspace) -> Dict[tuple, str]:
    """``{(word id, feature): value}`` for each pair the plan names itself,
    '' for one it removes or keeps as it is."""
    out = {}
    for op in ws.ops:
        if op.get('field') != FEATURES:
            continue
        if op.get('kind') == 'set_span':
            out[(op.get('token_id'), op.get('feature'))] = op.get('value') or ''
        elif is_keep(op):
            out[tuple(op['kept'][2:])] = ''
    return out


def planned_renames(ws: Workspace, less: Any = None) -> List[Tuple[Dict[str, Any], str, str]]:
    """:func:`renames` of every features replacement in the plan, but the one
    whose target is ``less``, and but those of a pair the plan names itself,
    which it then leaves alone."""
    from .settle import _replace_found
    named = named_pairs(ws)
    return [(ch, old, new) for op in ws.ops
            if op.get('kind') == 'replace_scope' and op.get('field') == FEATURES and ws.op_target(op) != less
            for ch, old, new in renames(_replace_found(ws, op)) if (ch['token_id'], old) not in named]


def _check_features(ws: Workspace, c: Corpus, found: List[Dict[str, Any]],
                    document_id: Optional[str], target: Any) -> None:
    """Each feature is its own span, holding one ``Feature=Value``. A
    replacement may change the value or the name, or clear the pair, but
    what it leaves must be one pair, and a name it changes to must not be one
    the word already holds, or gets from another change of this plan: the word
    would then have two values of it. ``target`` is what the replacement
    supersedes by."""
    renamed: Counter = Counter()
    for ch in found:
        if not ch['new']:
            continue
        pair = normalize_feature(ch['new'])
        if not pair or '|' in ch['new']:
            raise ToolError(f'"{ch["old"]}" would become "{ch["new"]}", which is not one feature. '
                            f'Each feature is written Feature=Value on its own.', kind='invalid-argument')
        refusal = feature_refusal(pair[2])
        if refusal:
            raise ToolError(f'"{ch["old"]}" would become "{ch["new"]}". {refusal}', kind='invalid-argument')
        _check_feature(ws, pair[0], pair[1])
    planned = named_pairs(ws)
    ids = {ch['id'] for ch in found}
    given = {(ch['token_id'], new) for ch, _old, new in planned_renames(ws, less=target) if ch['id'] not in ids}
    given |= {on for on, value in planned.items() if value}
    for ch, old, new in renames(found):
        # A pair the plan changes by name is not this replacement's to rename.
        if (ch['token_id'], old) not in planned:
            renamed[(ch['token_id'], new)] += 1
    for key in sorted({k for _t, k in renamed}):
        where = [c.field(FEATURES, '?s', value=rx(f'^{escape_regex(key)}\\s*=', regex=True,
                                                  case_sensitive=True)),
                 c.on('?s'), c.word('?t')]
        if document_id:
            where.append(['in', '?s.doc', [document_id]])
        holding = {row[0] for row in c.group(where, ['?t'])}
        twice = [t for (t, k), n in renamed.items() if k == key and (n > 1 or t in holding or (t, k) in given)]
        if twice:
            raise ToolError(f'This would give {len(twice)} word(s) a second {key}. Narrow the '
                            f'pattern, or change those words with set_feature.', kind='conflict')


# What an op that rewrites a whole document does, in the words the refusal
# uses. The SET is the registry's (every kind that reshapes a document or a
# token, and the parser, which replaces both), so a new one is never left out;
# only its phrase is written here.
_REWRITES = {'run_parse': 'parses', 'set_words': 'reshapes a token in', 'split_token': 'splits a token in',
             'split_sentence': 'moves a sentence boundary in',
             'merge_sentences': 'moves a sentence boundary in'}


def _clear_of_reshapes(ws: Workspace, docs: List[str]) -> None:
    """The refusals a corpus-wide change owes, over every document it reaches:
    the same ones `_guards` makes for one document, by id."""
    from .tools import SPLITS_KEEP_WORDS, _no_restore_planned, docs_of_op
    _no_restore_planned(ws)
    rewriting = set(opkind.shaped(KIND, SENTENCE_SHAPE, WORD_SHAPE, DOCUMENT_SHAPE, opkind.EXCLUSIVE))
    reach = set(docs)
    for op in ws.ops:
        kind = op.get('kind')
        # A split deletes no word and changes no value: each word keeps its
        # id and what is on it, so the replacement finds them as it would.
        if kind in rewriting and kind not in SPLITS_KEEP_WORDS and docs_of_op(op) & reach:
            what = _REWRITES.get(kind, 'rewrites')
            raise ToolError(f'This plan already {what} a document this replacement reaches, and that '
                            f'rewrites what the replacement would change. Apply one, then plan the other.',
                            kind='conflict')
