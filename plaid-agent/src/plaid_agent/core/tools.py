"""Building a tool table, and deciding which of it a turn may see.

Nothing here knows what an app annotates. What it knows is the SHAPE a tool
declaration has to have, and the one rule about offering tools: a capability
the operator did not configure is not mentioned at all, so a model is never
told it can look something up or run code when it cannot.
"""

import inspect
import re
import traceback
import unicodedata
from typing import Any, Callable, Dict, List, Optional

from .args import clamp_limit, read_int, sentence_number
from .limits import MAX_RESULT_CHARS, MAX_SENTENCES_PER_READ, OVERVIEW_DOCS, READ_LIMITS, RENDER_BUDGET, note_cut
from .trace import ranges


# What kind of refusal a tool's answer is, one word from this closed list,
# stored on the conversation step (``error_kind``) so the research dataset
# reads it rather than guessing it from the refusal's wording, which the
# polish rounds reword often.
REFUSAL_KINDS = {
    'not-found': 'a name, number or reference that names nothing there',
    'ambiguous': 'a name that names several things',
    'invalid-argument': 'an argument of the wrong shape, type, level or value',
    'not-allowed': 'something this user or this assistant may not do',
    'conflict': 'a request that clashes with the plan or the data as they stand',
    'too-large': 'a request over one of the limits',
    'unavailable': 'a capability, service or server answer that is not there',
    'query-refused': 'a query the engine refused',
    'code-failed': 'run_code whose code raised',
    'tool-fault': 'a fault in the tool, not in the request',
}


def refusal_kind(kind: str) -> str:
    """``kind`` when it is one of :data:`REFUSAL_KINDS`, else a ValueError,
    so a misspelt kind fails where it is written rather than in the data."""
    if kind not in REFUSAL_KINDS:
        raise ValueError(f'refusal kind {kind!r} is not one of {sorted(REFUSAL_KINDS)}')
    return kind


class ToolError(Exception):
    """A tool-level failure whose message goes back to the model as the result.

    One class, not one per app: the workspace and the corpus helper both raise
    it from shared code, and an app that caught only its own would let those
    through as a traceback instead of as a sentence the model can act on.
    Every raise names its ``kind`` (:data:`REFUSAL_KINDS`).

    ``advice`` is the step a refusal tells a chat's model to take next when
    that step is a later turn, an approval or discard_plan, none of which an
    unattended job has: the message is ``message`` and the advice, and a job
    reads ``message`` and its own closing line instead (:func:`advised`).
    ``sentence_id`` is the sentence the refused change was for, when known.
    ``code`` says what such a refusal is about, a word of the app's closed
    set, for a fixed label a person reads in a job's report (REV-DF-S-4).
    """

    def __init__(self, message: str, *, kind: str, advice: Optional[str] = None,
                 sentence_id: Optional[str] = None, code: Optional[str] = None):
        super().__init__(with_advice(message, advice))
        self.kind = refusal_kind(kind)
        self.fact, self.advice, self.sentence_id, self.code = message, advice, sentence_id, code


#: Where a refusal's advice goes when it is not at its end.
ADVICE = '{advice}'


def with_advice(fact: str, advice: Optional[str]) -> str:
    """A refusal as a chat reads it: ``advice`` where ``fact`` holds
    :data:`ADVICE`, else after it."""
    if not advice:
        return fact.replace(' ' + ADVICE, '').replace(ADVICE, '')
    return fact.replace(ADVICE, advice) if ADVICE in fact else f'{fact} {advice}'


def advised(ws, fact: str, advice: Optional[str], sentence_id: Optional[str] = None,
            code: Optional[str] = None) -> str:
    """THE one place a refusal's next step is worded by who reads it: a
    chat's model is told ``advice`` (a later turn, an approval,
    discard_plan), an unattended job's model, which has none of them, the
    job's closing line (``ws.leave_it``), and the job keeps what was left
    (REV-DAY-SURFACE point 2). No advice, no change."""
    leave_it = getattr(ws, 'leave_it', None)
    if not advice or leave_it is None:
        return with_advice(fact, advice)
    return leave_it(with_advice(fact, None), sentence_id, code)


def next_step(ws, chat: str, job: str) -> str:
    """A tool's answer's next step worded by who reads it, as
    :func:`advised` words a refusal's: ``chat`` for a chat's model, ``job``
    for an unattended job's (a workspace with ``leave_it``), which has no
    later turn (REV-DF4-5). Nothing is kept as left: it is no refusal."""
    return job if getattr(ws, 'leave_it', None) is not None else chat


class ValueRefusal(ValueError):
    """A ValueError whose message the model reads, with its kind.

    The name and reference lookups raise ValueError, and many callers catch
    that to try another reading, so they keep its type and add the kind. A
    plain ValueError that reaches :func:`run_tool` is ``invalid-argument``.
    """

    def __init__(self, message: str, *, kind: str):
        super().__init__(message)
        self.kind = refusal_kind(kind)


class Refusal(str):
    """A tool's answer that says it did not do what was asked: "Error: ...",
    marked by its type, so a successful answer whose text happens to start
    with "Error" (a run_code that printed it) is not traced as a failed step.
    ``kind`` is what kind of refusal it is (:data:`REFUSAL_KINDS`)."""

    kind = 'tool-fault'


def refused(reason: str, kind: str) -> Refusal:
    """The answer for a call refused for ``reason``."""
    r = Refusal(f'Error: {reason}')
    r.kind = refusal_kind(kind)
    return r


def refused_for(e: Exception) -> Refusal:
    """The answer for a call refused by ``e``, of ``e``'s kind."""
    return refused(str(e), kind_of(e, 'invalid-argument'))


def kind_of(e: Exception, otherwise: str) -> str:
    """The kind ``e`` carries (a ToolError or a ValueRefusal), or
    ``otherwise`` for one that carries none."""
    kind = getattr(e, 'kind', None)
    return kind if kind in REFUSAL_KINDS else refusal_kind(otherwise)


def is_query_timeout(e: Exception) -> bool:
    """Whether ``e`` is core stopping a query or a count at its time limit:
    422 with ``code: "query-timeout"`` (SCL7-7: not 408, which a browser
    sends again by itself)."""
    data = getattr(e, 'response_data', None)
    return getattr(e, 'status', None) == 422 and isinstance(data, dict) and data.get('code') == 'query-timeout'


def kind_of_status(e: Exception, otherwise: str = 'unavailable') -> str:
    """The refusal kind for a server's answer, by its HTTP status. A query
    the engine gave up on is over its time limit."""
    if is_query_timeout(e):
        return 'too-large'
    return {403: 'not-allowed', 401: 'not-allowed', 404: 'not-found', 409: 'conflict', 413: 'too-large',
            400: 'invalid-argument', 422: 'invalid-argument',
            # A document a service holds is the data as it stands.
            423: 'conflict'}.get(getattr(e, 'status', None), otherwise)


def engine_refusal_kind(e: Exception) -> str:
    """The kind for a query the server answered with ``e``: a query the
    engine turned down (400, 422) is ``query-refused``, one it gave up on at
    its time limit ``too-large``, anything else (a 5xx, a dropped connection,
    a held document) is said by its status."""
    if getattr(e, 'status', None) in (400, 422) and not is_query_timeout(e):
        return 'query-refused'
    return kind_of_status(e)


def truncate(s: str) -> str:
    """One tool result, cut to what a turn can carry, saying what was cut and
    what to do about it. Every tool answer goes through this."""
    if len(s) <= MAX_RESULT_CHARS:
        return s
    note_cut()
    return s[:MAX_RESULT_CHARS] + (f'\n... [truncated: {len(s) - MAX_RESULT_CHARS} more characters; '
                                   f'narrow the request]')


def server_refused(what: str, e: Exception) -> ToolError:
    """A read the server would not answer, said as one sentence.

    The exception's own text carries the server's reason, which is worth
    keeping, but it also carries a URL, a Python repr, and sometimes several
    lines of them. Bounded to one line here, so every "could not be read" in
    either app reads the same and none of them hands the model a traceback.
    """
    reason = ' '.join(str(e).split())[:200]
    return ToolError(f'{what} could not be read' + (f': {reason}' if reason else '.'), kind=kind_of_status(e))


# A JSON type a schema names, as the Python a call's arguments decode to.
_JSON_TYPES = {'string': (str,), 'integer': (int,), 'number': (int, float), 'boolean': (bool,),
               'array': (list,), 'object': (dict,)}
_JSON_NAMES = {str: 'a string', int: 'a number', float: 'a number', bool: 'true or false', list: 'a list',
               dict: 'an object'}


def mistyped(args: Optional[Dict[str, Any]], schema: Optional[Dict[str, Any]]) -> Optional[str]:
    """The first argument whose JSON type is not the one ``schema`` declares,
    said for the model, or None. Asked only once a tool has failed: a tool
    that takes "2" for a number goes on taking it."""
    props = (schema or {}).get('properties') or {}
    for key, value in (args or {}).items():
        declared = (props.get(key) or {}).get('type')
        if value is None or not isinstance(declared, str) or declared not in _JSON_TYPES:
            continue
        ok = isinstance(value, _JSON_TYPES[declared]) and not (isinstance(value, bool) and declared != 'boolean')
        if not ok:
            want = {'string': 'a string', 'integer': 'a whole number', 'number': 'a number',
                    'boolean': 'true or false', 'array': 'a list', 'object': 'an object'}[declared]
            return f'{key} takes {want}, not {_JSON_NAMES.get(type(value), "that")}.'
    return None


def not_text(args: Optional[Dict[str, Any]], schema: Optional[Dict[str, Any]]) -> Optional[str]:
    """The first argument that is a list or an object where ``schema``
    declares a string, said for the model, or None. Asked before a tool runs:
    a value given as ``["dog"]`` would otherwise be planned as those very
    characters, brackets and all. ``document`` is left to the tools, which say
    what to pass for one."""
    return mistyped({k: v for k, v in (args or {}).items() if isinstance(v, (list, dict))},
                    {'properties': {k: p for k, p in ((schema or {}).get('properties') or {}).items()
                                    if p.get('type') == 'string' and k != 'document'}})


def run_tool(ws, name: str, fn_: Callable, args: Optional[Dict[str, Any]],
             after: Optional[Callable[[str], str]] = None, schema: Optional[Dict[str, Any]] = None,
             reading: bool = False) -> str:
    """Run one tool and answer with text, whatever happens.

    Every failure reaches the model as a sentence in the tools' own
    vocabulary. Python's is never part of one: an argument the tool does not
    take is answered with the tool's NAME and its parameter names (the
    binding error says the internal function's name and Python's word for the
    problem), and an unexpected failure is answered by saying so, with the
    traceback going to the operator's log where it is of use.

    ``after`` is what the app appends to a successful answer, and ``reading``
    a plan tool's call by an action that only reads, whose answer is a read's.
    ``schema`` is
    the tool's declared parameters: a failure on an argument of another JSON
    type than it declares is the request's, not the tool's.
    """
    ws.forget_clipping()
    try:
        bound = inspect.signature(fn_).bind(ws, **(args or {}))
    except TypeError:
        params = [p for p in inspect.signature(fn_).parameters if p != 'ws']
        return refused(f'{name} cannot be called with those arguments. It takes: ' + ', '.join(params) + '.',
                       'invalid-argument')
    wrong = not_text(args, schema)
    if wrong:
        return refused(f'{name}: {wrong}', 'invalid-argument')
    try:
        out = truncate(fn_(*bound.args, **bound.kwargs))
        # What the server found that the turn's reading cannot place, which
        # the tool's own lines did not say (core.corpus.changed_line).
        unplaced = getattr(ws, 'unplaced_lines', None)
        lines = unplaced() if unplaced is not None else []
        if lines:
            out = out.rstrip('\n') + '\n' + '\n'.join(lines)
        return out if reading else planned_where(ws, name, after(out) if after else out)
    except (ToolError, ValueError) as e:  # ValueError: a name or reference lookup failed
        if getattr(e, 'advice', None):
            return refused(advised(ws, e.fact, e.advice, e.sentence_id, getattr(e, 'code', None)), e.kind)
        return refused_for(e)
    except Exception as e:  # noqa: BLE001 - the model gets a sentence; the log gets the trace
        # A workspace whose caller must hear of a failure itself rather than
        # its model (an unattended job, for core refusing or out of reach)
        # says so with ``passes_up(e)``. A chat's workspace has none.
        passes_up = getattr(ws, 'passes_up', None)
        if passes_up is not None and passes_up(e):
            raise
        wrong = mistyped(args, schema)
        if wrong:
            return refused(f'{name}: {wrong}', 'invalid-argument')
        traceback.print_exc()
        # What to do next is the workspace's to say where it differs (a job
        # has nobody to tell): the chat's words are TOOL_FAULT_NEXT.
        then = getattr(ws, 'tool_fault_next', TOOL_FAULT_NEXT)
        return refused(f'{name} failed, which is a fault in the tool rather than in the request. {then}',
                       'tool-fault')


#: What a model does after a tool's own fault, in a chat.
TOOL_FAULT_NEXT = 'Tell the user, and try another way of asking rather than the same call again.'


def fn(name: str, description: str, properties: Dict[str, Any], required: List[str]) -> Dict[str, Any]:
    """One tool declaration, in the shape every provider takes."""
    return {'type': 'function', 'function': {
        'name': name, 'description': description,
        'parameters': {'type': 'object', 'properties': properties, 'required': required}}}


def limit_arg(tool: str, what: str = 'Rows') -> Dict[str, Any]:
    """The ``limit`` parameter of a read both apps offer, with the numbers the
    tool really uses.

    Written out by hand it was a third copy of :data:`core.limits.READ_LIMITS`
    (the table, the signature's own default, and this sentence), and the three
    disagreed: a schema said 30 where the tool answered with a hundred rows.
    """
    default, cap = READ_LIMITS[tool]
    return {'type': 'integer', 'description': f'{what} (default {default}, max {cap}).'}


def tools_for(ws, tools: List[Dict[str, Any]], web_tools, code_tools,
              file_tools=()) -> List[Dict[str, Any]]:
    """The tools a turn on this workspace may call.

    The web tools exist only where the operator configured a search backend,
    the code tools only where the sandbox's worker binary is installed, and the
    file tools only where the user has actually attached something, so a model
    that cannot do any of the three is never told that it can.
    """
    from . import sandbox
    hidden = set() if ws.web is not None else set(web_tools)
    if sandbox.available() is not None:
        hidden |= set(code_tools)
    if not getattr(ws, 'files', None):
        hidden |= set(file_tools)
    offered = [t for t in tools if t['function']['name'] not in hidden]
    reach = getattr(ws, 'reach', None)
    if reach is None or not reach.others:
        return offered
    # The plan tools of this turn, which route() refuses for another project
    # before they run and run_tool() answers for with the project they
    # planned in.
    reach.writers = frozenset(t['function']['name'] for t in offered if plans(t))
    from .guidelines import TOOL as GUIDELINES   # it imports this module
    return [with_project(t, reach, plan=plans(t), reads=t['function']['name'] == GUIDELINES)
            if plans(t) or reads_a_project(t, web_tools, code_tools, file_tools) else t
            for t in offered]


def plans(tool: Dict[str, Any]) -> bool:
    """Whether a tool stages a change: its description says so in its first
    word, which is what makes it a plan tool in every app."""
    return tool['function']['description'].startswith('PLAN:')


def reads_a_project(tool: Dict[str, Any], *local) -> bool:
    """Whether a tool reads the project it is handed, and so takes ``project``
    in a turn that may read several. Not a plan tool (:func:`plans` decides
    those), not a tool that acts on the plan, not a reference text, and not
    one that reads the web, the attached files or runs code, which are the
    turn's rather than a project's."""
    from .reach import PLAN_TOOLS
    name = tool['function']['name']
    if plans(tool) or name in PLAN_TOOLS or name.endswith('_help'):
        return False
    return not any(name in names for names in local)


def with_project(tool: Dict[str, Any], reach, plan: bool = False, reads: bool = False) -> Dict[str, Any]:
    """A copy of ``tool`` that also takes ``project``: one of the projects this
    turn may read, named as :meth:`core.reach.Reach.labels` names them.

    A plan tool takes it too. Without it, a change the model meant for
    another project went to the home project whenever a field of that name
    was there as well, and nothing said so. Named, the change for another
    project is refused as read-only (see :func:`core.reach.route`)."""
    labels = reach.labels()
    f = tool['function']
    params = f['parameters']
    what = (f'Which project to read, or the change is for. Changes are planned in "{labels[0]}" only. '
            f'Leave it out for "{labels[0]}".' if plan and reads else
            f'Which project the change is for. Changes are planned in "{labels[0]}" only. Leave it out '
            f'for "{labels[0]}".' if plan else
            f'Which project to read. Leave it out for "{labels[0]}".')
    prop = {'type': 'string', 'enum': labels, 'description': what}
    return {**tool, 'function': {**f, 'parameters': {
        **params, 'properties': {**params.get('properties', {}), 'project': prop}}}}


def planned_where(ws, name: str, out: str) -> str:
    """A plan tool's answer in a turn that reads other projects, headed with
    the project it planned in. The model reads several projects in such a
    turn, and a result that named none let it tell the user a change was
    planned in the project it had just read when it was planned at home."""
    reach = getattr(ws, 'reach', None)
    if reach is None or not reach.others or name not in getattr(reach, 'writers', ()):
        return out
    return f'Project "{reach.labels()[0]}" (changes are planned here only):\n{out}'


def list_documents(ws, pattern: str = None, limit: int = None, offset: int = 0) -> str:
    """The project's documents by name, a page at a time, narrowed by a
    substring. Every app lists them the same way, because a document is a
    document whatever an app puts in one."""
    return documents_page(ws, pattern, limit, offset)


_PIECES = re.compile(r'\d+|\D')


def _piece(p: str) -> tuple:
    """One piece of a name as :func:`name_key` compares it: a run of digits as
    its number, after a space or a mark and before a letter, as the apps'
    collator files digits. Other characters by code point within their kind.
    A decimal digit only, as ``\\d`` cut the piece: "①", "²" and "³" are
    digits to ``isdigit`` and refused by ``int`` (REV-SF2-1), so they are
    characters here, and no name can raise."""
    if p[0].isdecimal():
        return 1, int(p), ''
    return (2 if p.isalnum() else 0), 0, p


def name_key(name: Optional[str]) -> tuple:
    """The sort key of a document's name, in the order every app lists them
    (plaid-ui domain/collation.js ``compareNames``, tests/test_name_order.py):
    case dropped, and a run of digits, in any script, counts as its number, so
    "(2)" comes before "(10)", "2." before "10." and "Text 2" before "Text 10".
    Names that are the same that way ("02" and "2") fall back to the name
    itself. A blank name is the smallest. Marks among themselves and accented
    letters go by code point here and by the locale in the apps."""
    s = unicodedata.normalize('NFC', name or '')
    return tuple(_piece(p) for p in _PIECES.findall(s.casefold())), s


def _by_name(docs: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Documents in the order list_documents pages through them."""
    return sorted(docs, key=lambda d: name_key(d.get('name')))


def document_lines(docs: List[Dict[str, Any]]) -> List[str]:
    """One line per document, as document= reads it back: its name quoted,
    which is its own in the project (core refuses a name another document
    holds, ruling 5), or its id when it has none."""
    from .history import plain_quote
    return [f'  {plain_quote(d["name"]) if d.get("name") else d["id"]}' for d in docs]


def overview_documents(docs: List[Dict[str, Any]],
                       lines: Optional[Callable[[List[Dict[str, Any]]], List[str]]] = None) -> List[str]:
    """The project overview's document list, the same in every app: the
    count, the first :data:`OVERVIEW_DOCS` by name (the order list_documents
    pages in), one line each (``lines`` for an app that prints a document
    its own way), and where the rest are."""
    docs = _by_name(docs)
    shown = docs[:OVERVIEW_DOCS]
    more = len(docs) - len(shown)
    out = [f'Documents ({len(docs)})' + (f', the first {OVERVIEW_DOCS} by name' if more else '') + ':']
    out += (lines or document_lines)(shown)
    if more:
        out.append(f'  … {more} more, list_documents(offset={len(shown)}) for the next page')
    return out


def documents_page(ws, pattern: str = None, limit: int = None, offset: int = 0, *,
                   docs: Optional[List[Dict[str, Any]]] = None,
                   lines: Optional[Callable[[List[Dict[str, Any]]], List[str]]] = None) -> str:
    """:func:`list_documents` for an app that narrows the list further
    (``docs``) or prints a document its own way (``lines``)."""
    narrowed = docs is not None
    docs = _by_name(ws.documents() if docs is None else docs)
    if pattern:
        from .workspace import name_matcher
        matches = name_matcher(pattern)
        docs = [d for d in docs if matches(d.get('name'))]
    if not docs:
        return 'No documents matched.' if pattern or narrowed else 'The project has no documents.'
    limit = clamp_limit(limit, *READ_LIMITS['list_documents'])
    offset = read_int(offset, 'offset', 0, minimum=0)
    page = docs[offset:offset + limit]
    if not page:
        return (f'{len(docs)} document{"s" if len(docs) != 1 else ""}'
                + (' matching' if pattern or narrowed else '') + f', none from {offset + 1}.')
    ws.note_read(len(page), 'document', of=len(docs))
    out = [f'{len(docs)} document{"s" if len(docs) != 1 else ""}' + (' matching' if pattern or narrowed else '')
           + (f', showing {offset + 1}-{offset + len(page)}' if len(docs) > len(page) else '') + ':']
    if lines:
        out += lines(page)
    else:
        out += document_lines(page)
    if offset + len(page) < len(docs):
        out.append(f'  … list_documents(offset={offset + len(page)}) for the next page')
    return truncate('\n'.join(out))


def read_document(ws, document: str = None, from_sentence=None, to_sentence=None,
                  sentences=None) -> str:
    """One document, a page of sentences at a time, or the sentences named.

    Named sentences beat a range: a reader that already knows where to look
    should not have to page a long document to get there. How a sentence is
    RENDERED is the app's (:meth:`BaseWorkspace.render`); which ones, and how
    many at once, is not.
    """
    return document_page(ws, document, from_sentence, to_sentence, sentences)


def document_page(ws, document, from_sentence=None, to_sentence=None, sentences=None, **render) -> str:
    """:func:`read_document` for an app whose read takes more than which
    sentences: ``render`` goes to its workspace's render as it is (what parts
    of a sentence to show)."""
    doc = ws.doc(document)

    def position(item, name):
        if item is None or item == '':
            return None
        n = ws.sentence_position(doc, item)
        return n if n is not None else sentence_number(item, name)

    if sentences:
        named = named_sentences(ws, doc, sentences)
        out = _noted(ws, doc, lambda shown: ws.render(doc, indexes=named[:MAX_SENTENCES_PER_READ],
                                                      budget=RENDER_BUDGET, shown_out=shown, **render))
        over = sentences_named(ws, doc, named[MAX_SENTENCES_PER_READ:])
        return f'{out}\n{over} not shown: one call shows at most {MAX_SENTENCES_PER_READ} sentences. ' \
               'Ask for them in another call.' if over else out
    lo = max(1, position(from_sentence, 'from_sentence') or 1)
    hi = (position(to_sentence, 'to_sentence')
          or min(len(doc.sentences), lo + MAX_SENTENCES_PER_READ - 1))
    if hi - lo + 1 > MAX_SENTENCES_PER_READ:
        hi = lo + MAX_SENTENCES_PER_READ - 1
    return _noted(ws, doc, lambda shown: ws.render(doc, from_sentence=lo, to_sentence=hi, budget=RENDER_BUDGET,
                                                   shown_out=shown, **render))


def named_sentences(ws, doc, sentences) -> List[int]:
    """The positions of the sentences a read names, each once, in the order
    named. The caller shows at most :data:`MAX_SENTENCES_PER_READ` of them and
    names the rest (:func:`sentences_named`). An item is what the app reads as
    a sentence (`BaseWorkspace.sentence_position`), else a number or a
    reference."""
    picked = []
    for item in sentences if isinstance(sentences, list) else [sentences]:
        if item is None or item == '':
            continue
        n = ws.sentence_position(doc, item)
        picked.append(n if n is not None else sentence_number(item, 'sentences'))
    return list(dict.fromkeys(picked))


def sentences_named(ws, doc, positions: List[int]) -> str:
    """``s41, s42``: the sentences at these positions that ``doc`` has, by the
    numbers the app shows for them."""
    return ', '.join(f's{ws.sentence_shown(doc, doc.sentences[i - 1])}' for i in positions
                     if 1 <= i <= len(doc.sentences))


def _noted(ws, doc, render: Callable[[List[int]], str]) -> str:
    """A read of ``doc`` rendered, with the sentences it showed noted
    (`BaseWorkspace.note_read`) by the numbers the app shows for them."""
    shown: List[int] = []
    out = truncate(render(shown))
    ws.note_shown(doc, shown)
    if shown:
        numbers = [ws.sentence_shown(doc, doc.sentences[i - 1]) for i in shown]
        ws.note_read(len(shown), 'sentence', of=len(doc.sentences), which=ranges(numbers))
    return out
