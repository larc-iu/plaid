"""Rule-shaped plans: one stored change that stands for many.

A rule is a corpus-wide tool call kept as the tool and its arguments, how
many changes it makes, where, and a digest of what it matched. It is expanded
into per-entity writes only at approval, by the service, with the same
function that previewed it (each app's scope resolver). The card shows the
rule, its total, the count in each document and a sample, and a settled plan
keeps that row, which is the whole record of what the rule proposed.

What the stored op carries beside the app's own scope keys
(``tool``, ``args``, ``count``, ``counts``, ``documents``):

``matched``   one ``[document id, changes there, digest]`` per document the
              rule changes, sorted by id. The digest is of every change there
              as ``(target, change, replaces a person's work)``, so a value
              edited, verified, added or removed since staging changes it.
              At approval the rule is resolved again and :func:`check_matched`
              refuses the whole plan when anything differs (Luke's ruling,
              2026-10-08), naming what the rule matched then and matches now.
``change``    the rule in the user's words (``"VASP" → "ASP" in Field``), for
              that refusal and for the card.

A document reached only by rules is recorded on the plan with ``rule: true``
and no sentences: its version may move, since the digest decides.

The card row (:func:`card`) is ``changes[i]`` with one more key, ``rule``:
the tool, its arguments, the total, the count per kind, every document up to
:data:`DOCUMENTS_MAX` largest first with its count (``documents_more`` says
what the rest hold), and :data:`SAMPLE_LINES` changes taken evenly down the
ranked documents, those replacing a person's work first, each an ordinary
card row with its place. A settled plan keeps it whole: it is never cut by
the settled-row cap.
"""

from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple

from . import fingerprint as fp
from . import opkind, work
from .bidi import qname, qrx, qv
from .limits import PLAN_MAX_CHANGES, PLAN_MAX_DOCUMENTS, SAMPLE_LINES
from .plan import PlanOutOfDate, Resolution, change_of, document_names

#: The key on a card row that makes it a rule's row.
RULE = 'rule'

#: Documents a rule's card row lists by name. The rest are counted.
DOCUMENTS_MAX = 200

#: Documents one refusal names before "and n more".
REASON_DOCUMENTS = 3


def is_rule(op: Dict[str, Any]) -> bool:
    """Whether a stored op is a rule (a scope staged with what it matched)."""
    return isinstance(op, dict) and isinstance(op.get('matched'), list)


def normalize(args: Dict[str, Any], flags: Sequence[str] = ()) -> Dict[str, Any]:
    """A rule's arguments as stored: each of ``flags`` a boolean, an empty
    string or a missing value as None, so the same rule asked twice is one
    stored op (its target is its tool and these)."""
    out = {}
    for k, v in args.items():
        if k in flags:
            out[k] = bool(v)
        elif v == '':
            out[k] = None
        else:
            out[k] = v
    return out


def fingerprint_args(args: Dict[str, Any]) -> str:
    return fp.fingerprint(args or {})


def target(op: Dict[str, Any]) -> tuple:
    """What a rule writes to, for last-wins replacement in a plan: the tool and
    its arguments."""
    return ('rule', op.get('tool'), fingerprint_args(op.get('args') or {}))


# --- what a rule matched ---------------------------------------------------------

#: The key a change a scope resolves to carries for the digest (:func:`matched`)
#: when its label names its place (``confirm X on s3.w2``): the change as
#: found, with no place, such as ``X "a" (machine)``. What it writes to
#: is read off the registry as for any change, and a kind with no target of
#: its own names it here too. Only the digest reads it.
AS_FOUND = 'as_found'

#: The key a change a scope resolves to carries for the digest when what it
#: writes to is named by a place that moves as text is typed elsewhere: a
#: respelling's offsets into the text. It names the same thing by what is
#: there (the word's id), so the offsets are read when the rule is found and
#: an edit elsewhere in the text leaves the digest as it was. Only the digest
#: reads it.
FOUND_ON = 'found_on'


def _fact(reg, op: Dict[str, Any], replaces: Callable[[Dict[str, Any]], int]) -> list:
    """One change as the digest reads it: what it writes to, the change as the
    card says it (the value as found and the new one), and whether it
    replaces a person's work. Its place in the document is left out, so text
    typed into another sentence does not move it."""
    change = op.get(AS_FOUND)
    if change is None:
        change = change_of(op)
    if change is None:
        change = op.get('label') or ''
    on = op.get(FOUND_ON)
    return [repr(tuple(on) if on is not None else opkind.target_of(reg, op)), change, int(replaces(op) or 0)]


def matched(reg, ops: Iterable[Dict[str, Any]], doc_of: Callable[[Dict[str, Any]], Optional[str]],
            replaces: Callable[[Dict[str, Any]], int]) -> List[list]:
    """``[[document id, changes, digest], ...]`` for what a rule resolved to,
    sorted by document id. A change outside any document counts under None."""
    by: Dict[Any, List[list]] = {}
    for op in ops:
        by.setdefault(doc_of(op), []).append(_fact(reg, op, replaces))
    return [[d, len(facts), fp.fingerprint(sorted(facts))]
            for d, facts in sorted(by.items(), key=lambda kv: (kv[0] is None, kv[0] or ''))]


def matched_in_documents(reg, ops: Iterable[Dict[str, Any]]) -> List[list]:
    """:func:`matched` for changes that name their document (``document_id``)
    and whether they replace a person's work (``work.FLAG``, set by the
    resolver from what it read)."""
    return matched(reg, ops, lambda o: o.get('document_id'), lambda o: int(o.get(work.FLAG) or 0))


def resolve_scopes(reg, client, project, ops: List[Dict[str, Any]], load: Callable,
                   digest: Callable[[List[Dict[str, Any]]], List[list]], needs_project: str, *,
                   target: Optional[Callable[[Dict[str, Any]], Any]] = None,
                   kept: Optional[Callable[[List[Dict[str, Any]]], set]] = None,
                   final: Optional[Callable[[Resolution, List[Dict[str, Any]]], List[Dict[str, Any]]]] = None):
    """The ops a scope stands for, read from the document NOW, for an app whose
    scopes each find changes in documents. Returns (ops, notes).

    Each scope kind declares its own resolver and this dispatches on that, so
    a kind added later is resolved without being named here.

    A scope is a rule: what it finds here is compared with what it found when
    it was staged (``digest``), and the plan is refused whole when anything
    differs, so what is written is what the card counted. Nothing is written:
    this only reads, and a document that cannot be read refuses the whole plan
    before any batch opens.

    ``load`` is the app's document reader, and ``needs_project`` what it says
    without a project to read with. ``target(op)`` is what an op writes to
    (by default its kind's own declaration), and ``kept(ops)`` the targets the
    plan keeps out of every scope, which no digest counts. ``final(res, ops)``
    is the app's last word over the whole result."""
    notes: List[str] = []
    if not any(opkind.resolver(reg, op) for op in ops):
        return ops, notes
    if project is None:
        raise ValueError(needs_project)
    keep = opkind.named_beats_scope(reg, ops, notes, target=target)
    name_of = document_names(client, project)
    held = kept(ops) if kept is not None else frozenset()

    def check(op, found):
        # A rule must find what it found when it was staged, in every
        # document (:func:`check_matched`): the plan is refused whole
        # otherwise, saying which change finds what now and where. A scope
        # staged without a digest is pinned to its documents whole.
        if is_rule(op):
            check_matched(op, digest([o for o in found if target(o) not in held] if held else found), name_of)
    res = Resolution(client, project, load)
    return opkind.resolve_ops(reg, res, ops, keep, check=check,
                              final=None if final is None else lambda out: final(res, out)), notes


def total(op: Dict[str, Any]) -> int:
    return int(op.get('count') or 0)


def _plural(n: int, one: str, many: str) -> str:
    return f'{n:,} {one if n == 1 else many}'


def check_matched(op: Dict[str, Any], now: List[list], name_of: Callable[[str], str],
                  label_of: Optional[Callable[[str], str]] = None) -> None:
    """Refuse the plan when a rule matches anything other than it did when
    it was staged: another document, another count, another value, or a value
    whose provenance changed. Raises :class:`PlanOutOfDate` with a sentence
    naming the rule, what it matched then and now, and where. ``label_of``,
    when given, names a document as the sentence says it, in place of the
    quoted ``name_of``."""
    then = {d: (n, digest) for d, n, digest in op.get('matched') or []}
    nowd = {d: (n, digest) for d, n, digest in now}
    if then == nowd:
        return
    raise PlanOutOfDate([moved_reason(op, then, nowd, label_of or (lambda d: qname(name_of(d))))])


def moved_reason(op: Dict[str, Any], then: Dict[Any, tuple], now: Dict[Any, tuple],
                 name_of: Callable[[str], str]) -> str:
    """The refusal in the user's words: ``Since it was planned, Field "VASP" →
    "ASP" matches 1,180 places in 17 documents, not the 1,171 shown (9 more in
    "Text 4")``. It opens with words of its own, so a field name written in
    lower case (ge) is not capitalized as the sentence's first word."""
    what = op.get('change') or op.get('label') or 'a change over the whole project'
    t_then = sum(n for n, _ in then.values())
    t_now = sum(n for n, _ in now.values())
    docs_now = len([d for d in now if d is not None])
    places = []
    for d in sorted(set(then) | set(now), key=lambda d: -abs(now.get(d, (0, ''))[0] - then.get(d, (0, ''))[0])):
        a, b = then.get(d, (0, None)), now.get(d, (0, None))
        if a == b:
            continue
        where = f'in {name_of(d)}' if d is not None else 'outside any document'
        if b[0] > a[0]:
            places.append(f'{b[0] - a[0]:,} more {where}')
        elif b[0] < a[0]:
            places.append(f'{a[0] - b[0]:,} fewer {where}')
        else:
            places.append(f'other values {where}')
    shown = places[:REASON_DOCUMENTS]
    if len(places) > REASON_DOCUMENTS:
        rest = len(places) - REASON_DOCUMENTS
        shown.append(f'and {_plural(rest, "more document", "more documents")}')
    detail = f' ({", ".join(shown)})' if shown else ''
    if t_now == t_then:
        return f'Since it was planned, {what} matches other values than the {t_then:,} shown{detail}'
    return (f'Since it was planned, {what} matches {_plural(t_now, "place", "places")} in '
            f'{_plural(docs_now, "document", "documents")}, not the {t_then:,} shown{detail}')


# --- what a plan may hold ----------------------------------------------------------

def changes_in(reg, ops: Iterable[Dict[str, Any]]) -> int:
    """How many changes a plan stands for once expanded: a rule or a folded
    group counts its members, any other op one."""
    n = 0
    for op in ops:
        spec = reg.get(op.get('kind'))
        n += opkind.stored_count(spec, op) if spec is not None else 1
    return n


def documents_in(ops: Iterable[Dict[str, Any]]) -> set:
    from .plan import docs_of_op
    out: set = set()
    for op in ops:
        out |= docs_of_op(op)
        if op.get('doc'):
            out.add(op['doc'])
        out.update(d for d in ((op.get('items') or {}).get('doc') or []) if d)
    out.discard(None)
    return out


def too_many(reg, ops: List[Dict[str, Any]], adding: int = 0, documents: Iterable[str] = ()) -> Optional[str]:
    """Why a plan holding ``ops`` and ``adding`` more changes over
    ``documents`` would be more than one plan may hold, or None.
    :data:`PLAN_MAX_CHANGES` bounds the writes approval makes,
    :data:`PLAN_MAX_DOCUMENTS` the documents it holds locked while it runs."""
    n = changes_in(reg, ops) + adding
    if n > PLAN_MAX_CHANGES:
        return (f'That would bring the plan to {n:,} changes, more than the {PLAN_MAX_CHANGES:,} one plan '
                f'may make. Narrow it (a document, a stricter pattern) and go in passes, or let the user '
                f'approve what is planned first.')
    docs = documents_in(ops) | set(documents or ())
    if len(docs) > PLAN_MAX_DOCUMENTS:
        return (f'That would bring the plan to {len(docs):,} documents, more than the {PLAN_MAX_DOCUMENTS} '
                f'one plan may reach. Go in passes by document.')
    return None


def too_big(ops: List[Dict[str, Any]], documents: Sequence[str]) -> Optional[str]:
    """Why a stored plan may not be applied, asked at approval: more changes
    once its rules are expanded than :data:`PLAN_MAX_CHANGES`, or more
    documents to hold than :data:`PLAN_MAX_DOCUMENTS`. None when it fits."""
    n = sum(int(op.get('count') or 1) if (op.get('compact') or is_rule(op)) else 1
            for op in ops if isinstance(op, dict))
    if n > PLAN_MAX_CHANGES:
        return f'The plan makes {n:,} changes, more than the {PLAN_MAX_CHANGES:,} one plan may make.'
    if len(documents) > PLAN_MAX_DOCUMENTS:
        return f'The plan reaches {len(documents):,} documents, more than the {PLAN_MAX_DOCUMENTS} one plan may reach.'
    return None


# --- the card row ----------------------------------------------------------------

def ranked(counts: Dict[str, int]) -> List[Tuple[str, int]]:
    """Documents largest first, then by id, so every reader ranks alike."""
    return sorted(counts.items(), key=lambda kv: (-kv[1], kv[0] or ''))


def _spread(ops: List[Dict[str, Any]], doc_of: Callable[[Dict[str, Any]], Optional[str]],
            n: int) -> List[Dict[str, Any]]:
    """``n`` of ``ops`` taken evenly down their documents ranked by how many
    each holds: one from each of ``n`` documents spaced along the ranking
    when there are more documents than that, else one from each in turn."""
    by: Dict[Any, List[Dict[str, Any]]] = {}
    for op in ops:
        by.setdefault(doc_of(op), []).append(op)
    order = [d for d, _ in ranked({d: len(v) for d, v in by.items()})]
    if len(order) > n:
        return [by[order[i * len(order) // n]][0] for i in range(n)]
    out: List[Dict[str, Any]] = []
    at = 0
    while len(out) < n and len(out) < len(ops):
        for d in order:
            if at < len(by[d]):
                out.append(by[d][at])
                if len(out) >= n:
                    break
        at += 1
    return out


def sample(ops: List[Dict[str, Any]], doc_of: Callable[[Dict[str, Any]], Optional[str]],
           replaces: Callable[[Dict[str, Any]], int], n: int = SAMPLE_LINES) -> List[Dict[str, Any]]:
    """``n`` of a rule's changes to show: those replacing a person's work
    first, then the rest, each taken evenly down the documents ranked by how
    many changes each holds (:func:`_spread`), never a run from the largest
    alone. A correction of a person's work replaces it everywhere, so its
    sample is spread too."""
    if len(ops) <= n:
        return list(ops)
    flagged = [op for op in ops if replaces(op)]
    picked = flagged if len(flagged) <= n else _spread(flagged, doc_of, n)
    if len(picked) < n:
        seen = {id(op) for op in picked}
        picked = picked + _spread([op for op in ops if id(op) not in seen], doc_of, n - len(picked))
    keep = {id(op) for op in picked}
    return [op for op in ops if id(op) in keep]


def card(op: Dict[str, Any], found: List[Dict[str, Any]], doc_of: Callable[[Dict[str, Any]], Optional[str]],
         name_of: Callable[[str], str], describe: Callable[[Dict[str, Any]], Dict[str, Any]],
         replaces: Callable[[Dict[str, Any]], int]) -> Dict[str, Any]:
    """The ``rule`` of a rule's card row, built from what it resolved to when
    it was staged. ``describe(change)`` is the app's card row for one change,
    for the sample."""
    counts: Dict[str, int] = {}
    for o in found:
        d = doc_of(o)
        if d is not None:
            counts[d] = counts.get(d, 0) + 1
    order = ranked(counts)
    rest = order[DOCUMENTS_MAX:]
    return {'tool': op.get('tool'), 'args': op.get('args') or {}, 'total': len(found),
            'kinds': dict(op.get('counts') or {}),
            'documents': [[d, name_of(d), n] for d, n in order[:DOCUMENTS_MAX]],
            'documents_more': [len(rest), sum(n for _, n in rest)],
            'sample': [describe(o) for o in sample(found, doc_of, replaces)]}


# --- what a rule changes, value by value ------------------------------------------

#: Distinct changes (a value as found and the value written) a rule's card and
#: tool result list. The rest are counted.
TRANSITIONS_MAX = 12

#: The key on a rule's card listing them, and the one counting the rest
#: (``[distinct changes, values]``).
TRANSITIONS = 'transitions'
TRANSITIONS_MORE = 'transitions_more'

#: The key on a rule's card naming what the rest count (``[one, many]``,
#: ``['value', 'values']``).
UNIT = 'unit'

#: Why a change is listed first: the match is part of a longer word, or it
#: matched only because case was ignored.
INSIDE_WORD = 'inside a word'
OTHER_CASE = 'other case'


def match_mode(pattern: str, regex: bool, whole: bool, case_sensitive: bool) -> str:
    """How a replacement matches, in the user's words: ``anywhere in the
    value, case-sensitive``, ``as a whole word, ignoring case``, ``the whole
    value, case-sensitive``."""
    if whole or (regex and pattern.startswith('^') and pattern.endswith('$') and not pattern.endswith('\\$')):
        where = 'the whole value'
    elif regex and pattern.startswith('\\b') and pattern.endswith('\\b'):
        where = 'as a whole word'
    else:
        where = 'anywhere in the value'
    return f'{where}, {"case-sensitive" if case_sensitive else "ignoring case"}'


def _letter(ch: str) -> bool:
    import unicodedata
    return unicodedata.category(ch)[0] in 'LM'


def surprises(pattern: str, regex: bool, whole: bool, case_sensitive: bool):
    """What a replacement finds in a value, for :func:`transitions` to note
    what is unexpected about it: ``(inside a longer word, the texts it
    matched, whether case was ignored)``. A match with a letter on both sides
    of one of its edges is part of a longer word (``PROS`` in ``PROSP:EXP``
    or ``leprosy``). The pattern is read as the server reads it
    (:mod:`.java_regex`)."""
    from .java_regex import PatternError, compile_pair, nfc
    try:
        _, found = compile_pair(pattern, literal=not regex, case_insensitive=not case_sensitive, whole=whole)
    except PatternError:
        return lambda value: (False, [], not case_sensitive)

    def seen(value: str):
        n = nfc(value or '')
        inside, texts = False, []
        for m in found.finditer(n):
            a, b = m.span()
            texts.append(m.group(0))
            if (not whole and b > a
                    and ((0 < a < len(n) and _letter(n[a - 1]) and _letter(n[a]))
                         or (0 < b < len(n) and _letter(n[b - 1]) and _letter(n[b])))):
                inside = True
        return inside, texts, not case_sensitive
    return seen


def transitions(found: List[Dict[str, Any]], pair_of: Callable[[Dict[str, Any]], Tuple[str, str]],
                seen=None, cap: int = TRANSITIONS_MAX) -> Tuple[List[Dict[str, Any]], List[int]]:
    """(every distinct change a rule makes, ``[{from, to, count, notes}]``, up
    to ``cap``, and ``[distinct changes left out, values they hold]``). A
    change with notes comes first, then the rest, each most frequent first, so
    a rewrite nobody meant is never hidden behind a thousand that look alike.

    The notes (``seen``, :func:`surprises`) mark the exceptions to how the
    rule mostly matches: :data:`INSIDE_WORD` when the match is part of a
    longer word and the rule's other changes are not all so (a letter
    respelled matches inside words everywhere), and, with case ignored,
    :data:`OTHER_CASE` when the text it matched differs only in case from the
    spelling most of its matches have (``pros`` in ``leprosy`` beside a
    thousand ``PROS``)."""
    counts: Dict[Tuple[str, str], int] = {}
    for o in found:
        pair = pair_of(o)
        counts[pair] = counts.get(pair, 0) + 1
    looks = {pair: (seen(pair[0]) if seen else (False, [], False)) for pair in counts}
    # the spelling most matches have, by the values they are in
    spelled: Dict[str, int] = {}
    for pair, (_, texts, _blind) in looks.items():
        for t in set(texts):
            spelled[t] = spelled.get(t, 0) + counts[pair]
    usual = max(spelled.items(), key=lambda kv: (kv[1], kv[0]))[0] if spelled else None
    all_inside = bool(looks) and all(inside for inside, _, _ in looks.values())
    rows = []
    for (a, b), n in counts.items():
        inside, texts, blind = looks[(a, b)]
        notes = []
        if inside and not all_inside:
            notes.append(INSIDE_WORD)
        if blind and usual is not None and any(t != usual and t.casefold() == usual.casefold() for t in texts):
            notes.append(OTHER_CASE)
        rows.append({'from': a, 'to': b, 'count': n, 'notes': notes})
    rows.sort(key=lambda r: (not r['notes'], -r['count'], r['from'], r['to']))
    rest = rows[cap:]
    return rows[:cap], [len(rest), sum(r['count'] for r in rest)]


def transition_lines(rows: List[Dict[str, Any]], more: List[int], unit: Tuple[str, str]) -> List[str]:
    """The distinct changes as the tool result says them, one a line:
    ``"PROSP:EXP" → "PROSPP:EXP" 145 values (inside a word)``."""
    out = [f'{qv(r["from"])} → {qv(r["to"])} {_plural(r["count"], *unit)}'
           + (f' ({", ".join(r["notes"])})' if r['notes'] else '') for r in rows]
    if more and more[0]:
        out.append(f'and {_plural(more[0], "more distinct change", "more distinct changes")} '
                   f'({_plural(more[1], *unit)})')
    return out


# --- a rule that read only part of what it would change -----------------------------

#: The key on a rule's card saying it covers part of what it would change.
PARTIAL = 'partial'


def partial_line(partial: List[int], unit: Tuple[str, str]) -> str:
    """The card's line for a rule that read only the first ``read`` of ``of``
    things it would change: ``Covers the first 20,000 of 66,111 words.
    Approve, then ask again for the rest.``"""
    read, of = partial
    return f'Covers the first {read:,} of {_plural(of, *unit)}. Approve, then ask again for the rest.'


# --- a pattern as a person reads it ----------------------------------------------

_META = set('\\^$.|?*+()[]{}')


def _literal(pattern: str) -> Optional[str]:
    """The text a regular expression matches when it is plain text (an
    escaped punctuation mark counts as itself), or None."""
    out, i = [], 0
    while i < len(pattern):
        ch = pattern[i]
        if ch == '\\':
            if i + 1 < len(pattern) and not pattern[i + 1].isalnum():
                out.append(pattern[i + 1])
                i += 2
                continue
            return None
        if ch in _META:
            return None
        out.append(ch)
        i += 1
    return ''.join(out) or None


def pattern_words(pattern: str, regex: bool) -> Tuple[str, bool]:
    """(what a pattern matches as a person would read it, whether that still
    needs saying it is a regular expression). ``\\bREAL\\b`` is ``"REAL" as
    a whole word``, ``^REAL$`` is ``"REAL" as the whole value``, plain text
    is itself in quotes, and anything else is ``matching "<pattern>"``."""
    if not regex:
        return qv(pattern), False
    if pattern.startswith('\\b') and pattern.endswith('\\b') and len(pattern) > 4:
        lit = _literal(pattern[2:-2])
        if lit is not None:
            return f'{qv(lit)} as a whole word', False
    if pattern.startswith('^') and pattern.endswith('$') and not pattern.endswith('\\$'):
        lit = _literal(pattern[1:-1])
        if lit is not None:
            return f'{qv(lit)} as the whole value', False
    lit = _literal(pattern)
    if lit is not None:
        return qv(lit), False
    return f'matching {qrx(pattern)}', True


def phrase(op: Dict[str, Any]) -> str:
    """A rule in the plan's summary: ``Field "VASP" → "ASP" (1,240 values)``."""
    unit = op.get('unit') or ('change', 'changes')
    return f'{op.get("change") or op.get("tool")} ({_plural(total(op), *unit)})'


def named(ops: Iterable[Dict[str, Any]]) -> Tuple[List[str], List[Dict[str, Any]]]:
    """(every rule that writes anything, as :func:`phrase` says it, every
    other op): a plan's summary names each rule in its words, however many
    there are, and counts the rest by kind (H12-RULES-3)."""
    said: List[str] = []
    rest: List[Dict[str, Any]] = []
    for op in ops:
        if is_rule(op) and op.get('change') and total(op) > 0:
            said.append(phrase(op))
        else:
            rest.append(op)
    return said, rest


#: The key on a rule's card (:func:`card`) listing the later rules of the
#: plan that change its values again, ``[[later rule in words, values], ...]``.
CHANGED_AGAIN = 'changed_again'


def count_line(n: int, unit: Tuple[str, str], documents: int, again: Optional[List[list]] = None) -> str:
    """``1,240 values in 12 documents``. With ``again`` (:data:`CHANGED_AGAIN`),
    what later rules change again is said too, so that a rule left with no
    changes of its own says why: ``0 values: its 33 values are changed again
    by Field "ASP" → "ASPX"``."""
    line = f'{_plural(n, *unit)} in {_plural(documents, "document", "documents")}'
    later = [(words, int(k)) for words, k in again or [] if int(k) > 0]
    m = sum(k for _, k in later)
    if not m:
        return line
    by = later[0][0] if len(later) == 1 else ', '.join(f'{w} ({_plural(k, *unit)})' for w, k in later)
    if n == 0:
        return f'{_plural(0, *unit)}: its {_plural(m, *unit)} {"is" if m == 1 else "are"} changed again by {by}'
    return f'{line}, and {_plural(m, *unit)} changed again by {by}'
