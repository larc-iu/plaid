"""Running code the model wrote, against a plain-data view of the project.

The curated reads answer the questions they were written for, and a corpus
question is often one step past them: a loop, a join, a tally over two
columns. Each such question used to cost another tool, or fifty rounds of
paging. Code answers it in ONE call.

Where it runs: a ``monty`` worker subprocess (the ``pydantic-monty``
package), a Python interpreter with no filesystem, no network, and nothing
to import beyond a small standard library. The project reaches it only
through the host functions an app lends (``documents``, ``load``, ``query``,
``plan``), and each of those is one of the assistant's own tools: ``load``
reads under the requester's token, ``plan`` stages a proposal through the
same guards as the plan tools. No client crosses the boundary, so code
cannot write, and the approval card stays the contract.

The tool exists only where the worker binary is present, the way the web
tools exist only where a search backend is configured: a model that cannot
run code is never told that it can.
"""

import ast
import atexit
import os
import re
import signal
import threading
import time
from typing import Any, Callable, Dict, Iterable, List, Optional

from .limits import (CODE_CALL_SECONDS, CODE_TURN_SECONDS, GROUP_LIMIT, MAX_RESULT_CHARS, QUERY_ROWS, cuts,
                     forget_cuts, note_cut)
from .tools import ToolError, kind_of

# Characters of output handed back. Literally every tool result's budget, not
# a number of its own that happens to match.
OUTPUT_MAX = MAX_RESULT_CHARS
# The time limits are CODE_TURN_SECONDS and CODE_CALL_SECONDS (core/limits.py),
# counted here by the host (`_Clock`, `Session.used`), which is the one count
# the refusals and the help name. The worker's own duration limit is set to the
# turn's as a backstop only: it counts the same time less the messages between
# the processes, so the host's count always reaches the limit first, and a
# worker replaced after a cut starts its own count over where the host's goes on.
# WALL_SECONDS is the pool's backstop for one stretch of code between two host
# calls, after which the pool kills the worker. A cut by the clock comes first.
WALL_SECONDS = 900.0
MEMORY_BYTES = 1024 * 1024 * 1024
MAX_SUSPENSIONS = 500_000          # host calls one run may make: a walk over a large corpus is thousands
# How often the clock looks at a running call, in seconds.
CLOCK_TICK = 0.25
# What the worker pool is opened with besides its backstop: nothing, so it
# holds as many workers as the machine has CPUs and a turn that finds them all
# held waits for one. The test suite bounds both (tests/conftest.py), so a test
# that keeps a worker fails at once rather than hanging a later one.
POOL_OPTIONS: Dict[str, Any] = {}
MODULES = ('re', 'json', 'math', 'collections', 'itertools', 'functools', 'datetime', 'unicodedata')

NAMES = ('run_code', 'code_help')


# What every turn's worker defines before the model's first run: the reader
# :func:`keyed` sends an attribute read through. Monty runs no __getattr__ and
# no subclass of dict, so a value that answers both doc["sentences"] and
# doc.sentences cannot be built. The model writes both (a quarter of the
# failed run_code calls of the 2026-10-08 benchmark were doc.sentences on
# what load() returns), so the attribute form is turned into the key form
# before the code runs. A key that is not there names the keys that are, a
# few of them for a large dict. The builtins it uses are bound when it is
# defined, so code that names a variable type or getattr (a key named
# "type" makes the first likely) does not break every attribute read after it.
# hasattr and getattr answer for a key the same way: Monty's own say False and
# the default for every key, so `if hasattr(w, "morphemes")` skipped every
# word and a count came out 0 with no error (benchmark, 2026-10-10).
READER = '_plaid_attr_'
PRELUDE = '''
def _plaid_attr_(o, name, _type=type, _dict=dict, _getattr=getattr, _len=len, _repr=repr, _str=str,
                 _AttributeError=AttributeError):
    if _type(o) is _dict:
        if name in o:
            return o[name]
        keys = [_repr(k) for k in list(o)[:20]]
        more = _len(o) - _len(keys)
        raise _AttributeError('no "' + name + '" here. Its keys: ' + ', '.join(keys)
                              + (', and ' + _str(more) + ' more' if more > 0 else ''))
    return _getattr(o, name)

def hasattr(o, name, _type=type, _dict=dict, _hasattr=hasattr):
    if _type(o) is _dict and name in o:
        return True
    return _hasattr(o, name)

def getattr(o, name, *default, _type=type, _dict=dict, _getattr=getattr):
    if _type(o) is _dict and name in o:
        return o[name]
    return _getattr(o, name, *default)
'''

# Attribute names a dict could never mean as a key in a model's code (every
# method and attribute of the builtin types), and the names that are modules
# or types rather than data. An attribute read of either kind is left as
# written, so str.lower or math.pi never pass through the reader.
_BUILTIN_ATTRS = frozenset(name for t in (str, bytes, list, tuple, dict, set, frozenset, int, float, complex,
                                          bool, BaseException, type(None), object)
                           for name in dir(t))
_MODULE_NAMES = frozenset(MODULES + ('str', 'bytes', 'list', 'tuple', 'dict', 'set', 'frozenset', 'int', 'float',
                                     'complex', 'bool', 'object', 'type'))


def _catches_attribute_error(node: ast.AST) -> bool:
    """Whether a try statement has a handler for AttributeError (by name, in
    a tuple, or a bare except): code inside it may be testing for an
    attribute on purpose, and a dict there must keep raising."""
    for h in getattr(node, 'handlers', ()):
        kinds = h.type.elts if isinstance(h.type, ast.Tuple) else [h.type]
        if h.type is None or any(isinstance(k, ast.Name) and k.id == 'AttributeError' for k in kinds):
            return True
    return False


def keyed(code: str) -> str:
    """``code`` with every attribute read that may be a key of a loaded
    document sent through the prelude's reader: ``doc.sentences`` becomes
    ``_plaid_attr_(doc, 'sentences')``, which reads the key of a dict and the
    attribute of anything else. A method call (``w.get(...)``,
    ``s.lower()``), an assignment, a builtin's own attribute, a module's, and
    a read inside a ``try`` that catches AttributeError are left alone. Only
    the dot and the name are replaced, so comments, line breaks and the line
    numbers of a traceback stay those of the code the model wrote (and
    :func:`_unkeyed` gives the traceback its own text back). Code that does
    not parse, or that binds the reader's name itself, is returned as it is."""
    try:
        tree = ast.parse(code)
    except (SyntaxError, ValueError):
        return code
    if any(isinstance(n, ast.Name) and n.id == READER and not isinstance(n.ctx, ast.Load)
           or isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and n.name == READER
           or isinstance(n, ast.alias) and (n.asname or n.name) == READER
           or isinstance(n, ast.arg) and n.arg == READER
           for n in ast.walk(tree)):
        return code
    kept = set()
    for n in ast.walk(tree):
        if isinstance(n, (ast.Try, getattr(ast, 'TryStar', ast.Try))) and _catches_attribute_error(n):
            kept.update(id(m) for b in n.body for m in ast.walk(b))
    called = {id(n.func) for n in ast.walk(tree) if isinstance(n, ast.Call)}
    reads = [n for n in ast.walk(tree)
             if isinstance(n, ast.Attribute) and isinstance(n.ctx, ast.Load) and id(n) not in called
             and id(n) not in kept and n.attr not in _BUILTIN_ATTRS
             and not (isinstance(n.value, ast.Name) and n.value.id in _MODULE_NAMES)]
    if not reads:
        return code
    src = code.encode('utf-8')
    starts, at = [], 0
    for line in src.splitlines(keepends=True):
        starts.append(at)
        at += len(line)
    starts.append(at)

    def pos(line: int, col: int) -> int:
        return starts[line - 1] + col

    edits = []
    for n in reads:
        value_end = pos(n.value.end_lineno, n.value.end_col_offset)
        end = pos(n.end_lineno, n.end_col_offset)
        # Between the value and the name: closing brackets, space, a line
        # continuation or a comment, then the dot, then the same again. The
        # first dot outside a comment is the attribute's.
        dot, i = None, value_end
        while i < end:
            c = src[i:i + 1]
            if c == b'#':
                i = src.index(b'\n', i) if b'\n' in src[i:end] else end
            elif c == b'.':
                dot = i
                break
            else:
                i += 1
        if dot is None:
            return code
        name_start = end
        while name_start > dot + 1 and (src[name_start - 1:name_start].isalnum()
                                        or src[name_start - 1] in b'_' or src[name_start - 1] >= 0x80):
            name_start -= 1
        edits.append((name_start, end, f'{n.attr!r})'.encode('utf-8')))
        edits.append((dot, dot + 1, b', '))
        edits.append((pos(n.lineno, n.col_offset), None, READER.encode() + b'('))
    for at, end, text in sorted(edits, key=lambda e: e[0], reverse=True):
        src = src[:at] + text + src[at if end is None else end:]
    return src.decode('utf-8')


def _unread(line: str) -> str:
    """One line of rewritten code with every ``_plaid_attr_(x, 'name')`` put
    back as ``x.name``."""
    opener = READER + '('
    while True:
        at = line.rfind(opener)
        if at < 0:
            return line
        depth, quote, i, comma = 0, None, at + len(opener), None
        while i < len(line):
            c = line[i]
            if quote:
                if c == '\\':
                    i += 1
                elif c == quote:
                    quote = None
            elif c in '\'"':
                quote = c
            elif c in '([{':
                depth += 1
            elif c in ')]}':
                if depth == 0:
                    break
                depth -= 1
            elif c == ',' and depth == 0:
                comma = i
            i += 1
        if i >= len(line) or comma is None:
            return line  # cut off mid-call: leave it
        name = line[comma + 1:i].strip().strip('\'"')
        line = line[:at] + line[at + len(opener):comma].rstrip() + '.' + name + line[i + 1:]


def _unkeyed(text: str) -> str:
    """A traceback of rewritten code in the code's own terms: the reader's
    own frame dropped, and each line that shows a read through it shown as
    the attribute read the model wrote (without the markers under it, which
    point at the rewritten text)."""
    if READER not in text:
        return text
    out, in_reader, after_read = [], False, False
    for line in text.split('\n'):
        if line.startswith('  File ') and line.rstrip().endswith('in ' + READER):
            in_reader = True
            continue
        if in_reader and line.startswith('    '):
            continue
        in_reader = False
        if after_read and line.strip() and set(line.strip()) <= set('~^'):
            after_read = False
            continue
        after_read = READER + '(' in line
        out.append(_unread(line) if after_read else line)
    return '\n'.join(out)


class CodeError(Exception):
    """A run that did not finish, in words the model can act on. ``kind`` is
    the refusal kind by cause: ``code-failed`` for code that raised, and
    another kind when the code never ran or the sandbox, not the code, failed."""

    def __init__(self, message: str, kind: str = 'code-failed'):
        super().__init__(message)
        self.kind = kind


_state: Dict[str, Any] = {'checked': False, 'reason': None, 'pool': None}
_lock = threading.Lock()


def available() -> Optional[str]:
    """None when code can run here, else the reason it cannot. Checked once
    per process: the answer is the operator's installation, not the turn."""
    with _lock:
        if _state['checked']:
            return _state['reason']
        _state['checked'] = True
        try:
            from pydantic_monty import Monty  # noqa: F401
            from pydantic_monty._binary import find_monty_binary
            find_monty_binary()
        except ImportError:
            _state['reason'] = 'the pydantic-monty package is not installed'
        except Exception as e:  # noqa: BLE001 - the finder's own words say where it looked
            _state['reason'] = f'the monty worker binary was not found ({e})'
        return _state['reason']


def _pool():
    """One pool of workers per process, opened on first use and closed at
    exit. A turn checks one out and gives it back when the turn ends, so no
    state leaks from one turn to the next."""
    with _lock:
        if _state['pool'] is None:
            from pydantic_monty import Monty
            pool = Monty(request_timeout=WALL_SECONDS, **POOL_OPTIONS)
            pool.__enter__()
            atexit.register(lambda: pool.__exit__(None, None, None))
            _state['pool'] = pool
        return _state['pool']


class Session:
    """One worker, held for a turn, so what one run_code call computed is
    there for the next: a tally built by a walk can be queried again without
    walking again. Opened on first use, closed by the workspace at the end
    of the turn, and replaced after a crash."""

    def __init__(self):
        self._cm = None
        self._session = None
        # Seconds of computation the turn's calls have spent (`_Clock`). It
        # outlives a worker replaced after a cut, so a cut does not give the
        # turn a fresh budget.
        self.used = 0.0

    def left(self) -> float:
        return CODE_TURN_SECONDS - self.used

    def get(self):
        if self._session is None:
            self._cm = _pool().checkout(limits={'max_duration_secs': CODE_TURN_SECONDS,
                                                 'max_memory': MEMORY_BYTES,
                                                 'max_suspensions': MAX_SUSPENSIONS})
            self._session = self._cm.__enter__()
            self._session.feed_run(PRELUDE, external_lookup={})
        return self._session

    def close(self) -> None:
        cm, self._cm, self._session = self._cm, None, None
        if cm is not None:
            try:
                cm.__exit__(None, None, None)
            except Exception:  # noqa: BLE001 - a worker that is already gone has nothing to release
                pass


class _Clock:
    """The computation one run_code call spends: its time on the clock less
    the time its host functions take, which is the server's and not the
    code's. A thread stops the worker once the call is past ``allowance``,
    because the worker can only be stopped from outside: its own duration
    limit is set once per worker, for the turn, and the pool's timeout
    restarts at every host call, so neither caps one call."""

    def __init__(self, allowance: float):
        self.allowance = allowance
        self.cut = False
        self._start = time.monotonic()
        self._host = 0.0
        self._since: Optional[float] = None  # when the host function running now began
        self._done = False
        self._lock = threading.Lock()
        self._wake = threading.Event()

    def _spent(self) -> float:
        now = time.monotonic()
        host = self._host + (now - self._since if self._since is not None else 0.0)
        return now - self._start - host

    def spent(self) -> float:
        with self._lock:
            return self._spent()

    def wrap(self, api: Dict[str, Callable]) -> Dict[str, Callable]:
        def timed(f):
            def call(*args, **kwargs):
                with self._lock:
                    self._since = time.monotonic()
                try:
                    return f(*args, **kwargs)
                finally:
                    with self._lock:
                        self._host += time.monotonic() - self._since
                        self._since = None
            return call
        return {name: timed(f) if callable(f) else f for name, f in api.items()}

    def watch(self, pid: Optional[int]) -> None:
        """Stop the worker ``pid`` once the call is past its allowance. A
        killed worker is one the pool replaces, and the feed it ran raises."""
        if not pid:
            return

        def loop():
            while not self._wake.wait(CLOCK_TICK):
                with self._lock:
                    if self._done:
                        return
                    if self._spent() >= self.allowance:
                        self.cut = True
                        try:
                            os.kill(pid, signal.SIGKILL)
                        except OSError:  # gone already: the feed has failed on its own
                            pass
                        return
        threading.Thread(target=loop, name='run_code clock', daemon=True).start()

    def stop(self) -> None:
        """The call is over: the worker is no longer the clock's to stop."""
        with self._lock:
            self._done = True
        self._wake.set()


def _seconds(n: float) -> str:
    return f'{n:.0f}' if n >= 10 else f'{n:.1f}'.rstrip('0').rstrip('.')


def turn_spent() -> str:
    """The answer to run_code once the turn's time for code is used up,
    before any code runs: the bare TimeoutError it used to get after trying
    told the model nothing, and it went on probing (survey 2026-12-01 item 2)."""
    return (f'run_code did not run this code: this turn\'s {_seconds(CODE_TURN_SECONDS)} seconds of computation '
            f'for code are used up. Answer now with what you have, or stage what you have, and say what is left '
            f'to do. The user\'s next message starts with a fresh {_seconds(CODE_TURN_SECONDS)} seconds.')


def _stopped(session: 'Session') -> str:
    """Why a run that was cut stopped: this call's limit, or the turn's."""
    if session.left() <= 0:
        return (f'The code was stopped. This turn\'s {_seconds(CODE_TURN_SECONDS)} seconds of computation for code '
                f'are used up, so run_code will not run again in this turn. Answer now with what you have, or '
                f'stage what you have, and say what is left to do.')
    return (f'The code was stopped. This one call reached its limit of {_seconds(CODE_CALL_SECONDS)} seconds of '
            f'computation. Do less in each call: fewer sentences or documents at a time, or a narrower query() '
            f'that does the counting. The names earlier calls made are gone with it, so build again what you '
            f'need. This turn has {_seconds(session.left())} of its {_seconds(CODE_TURN_SECONDS)} seconds for code '
            f'left.')


_METHOD_MISSING = re.compile(r"AttributeError: '(\w+)' object has no attribute '(\w+)'")
_BUILTIN_TYPES = {t.__name__: t for t in (str, bytes, list, tuple, dict, set, frozenset, int, float)}


#: The errors of code that reads a list as a dict (``items()["all"]``).
_LIST_MISREAD = ('list indices must be integers', "'list' object has no attribute")

#: The worker's own duration limit, the turn's (`_Clock` says why it is a backstop).
_TIME_LIMIT = re.compile(r'TimeoutError: time limit exceeded')

# What the sandbox lacks that a model's code reaches for, by the error Monty
# gives, and what to write instead (survey 2026-12-01 item 2). Each is a
# hint rather than support because it cannot be added from outside the
# interpreter: a module, a builtin, an operator on a builtin type, a method of
# a builtin module.
_MISSING_MODULE = re.compile(r"No module named '(\w+)'")
_MODULE_INSTEAD = {
    'csv': ('There is no csv module: file_rows(name) reads an attached table as dicts, and save_file(name, rows) '
            'writes a .csv or .tsv from a list of dicts or lists, quoting included.'),
    'random': ('There is no random module: for a sample, take every n-th item, as xs[::n], or the first ones in '
               'a fixed order, as sorted(xs)[:k].'),
}
# Monty's generators: a generator expression, map(), filter(), zip(),
# enumerate() and reversed() give a list, a dict's keys() a view, and no
# function can yield. The hint named only the generator expression and fired
# only on a list, and the shapes it missed recurred.
# Only a list's missing send is a generator's: any other value's is not.
_NOT_ITERATOR = re.compile(r"'\w+' object is not an iterator|object has no attribute '__next__'"
                           r"|'list' object has no attribute 'send'")
_NO_YIELD = 'does not yet support yield'
_NO_PERCENT = re.compile(r"unsupported operand type\(s\) for %: '(str|bytes)'|'str' object has no attribute '__mod__'")
_NO_INTROSPECTION = re.compile(r"NameError: name '(globals|locals|vars|dir)' is not defined")
_SET_COMPARED = re.compile(r"'[<>]=?' not supported between instances of '(set|frozenset|dict_keys|dict_items)'")
_NO_SUBN = re.compile(r"(module 're'|'re\.Pattern' object) has no attribute 'subn'")
_UNBOUND_METHOD = re.compile(r"type object '(\w+)' has no attribute '(\w+)'")


def _instance_method(type_name: str, name: str) -> bool:
    """Whether ``name`` is a method that a value of the builtin type
    ``type_name`` is called with, as str.lower is. A static or class method
    (str.maketrans, int.from_bytes, dict.fromkeys) is missing from the value
    in this sandbox too, so the hint to call it on the value sent the model
    to code that failed again (REV-PRUNE S4)."""
    t = _BUILTIN_TYPES.get(type_name)
    return t is not None and isinstance(vars(t).get(name), _METHOD_DESCRIPTOR)


#: What a builtin type holds for a method of its values (str.lower), and not
#: for a static or class method.
_METHOD_DESCRIPTOR = type(str.lower)


def _explain(e, shape: str = '', code: str = '', returns: Optional[Dict[str, str]] = None) -> str:
    """The sandbox's error, with a line about what the sandbox has where the
    error is about what it lacks, and the shape of a loaded document where
    the error is a key the code guessed. ``returns`` is an app's shape of
    what a host function that returns a list gives, by its name, said when
    code that calls it read a list as a dict."""
    text = e.display(format='traceback') if hasattr(e, 'display') else str(e)
    text = text.strip()
    if 'ModuleNotFoundError' in text or 'ImportError' in text:
        m = _MISSING_MODULE.search(text)
        if m and m.group(1) in _MODULE_INSTEAD:
            text += '\n' + _MODULE_INSTEAD[m.group(1)]
        text += ('\nThe sandbox has these modules and no others: ' + ', '.join(MODULES)
                 + ', and not every name in each of them. Everything about the project comes through '
                 'documents(), load(), query() and plan().')
    if _NOT_ITERATOR.search(text):
        text += ('\nIn this sandbox a generator expression, map(), filter(), zip(), enumerate() and reversed() '
                 'give a list, and next() takes only an iterator: write next(iter(...)) for the first item, '
                 'next(iter(...), None) where there may be none, or a for loop.')
    if _NO_YIELD in text:
        text += '\nThis sandbox has no generators: build a list in the function and return it.'
    if _NO_PERCENT.search(text):
        text += ('\nThis sandbox has no % formatting of strings: write an f-string or str.format(), as '
                 'f"{name}: {n} words" or f"{share:.1%}".')
    if _NO_INTROSPECTION.search(text):
        text += ('\nThis sandbox has no globals(), locals(), vars() or dir(). To use a name an earlier call made '
                 'if it is there: try: tally / except NameError: tally = {}.')
    if _SET_COMPARED.search(text):
        text += ('\nSets do not compare with <, <=, > or >= in this sandbox: write a.issubset(b) or '
                 'a.issuperset(b), and add a != b for a strict one. For a dict\'s keys, set(d).')
    if _NO_SUBN.search(text):
        text += ('\nThis sandbox\'s re has no subn: write re.sub(...) for the new text and len(re.findall(...)) '
                 'for how many matches it replaced.')
    m = _UNBOUND_METHOD.search(text)
    if m and _instance_method(m.group(1), m.group(2)):
        text += (f'\nA method cannot be reached through its type in this sandbox ({m.group(1)}.{m.group(2)}): '
                 f'call it on the value, as xs.extend(ys) or s.lower(), or pass a lambda, as '
                 f'map(lambda s: s.lower(), words).')
    # A builtin's method named without a call, as in max(d, key=d.get): Monty
    # can only call one, and says the method is missing (2026-10-12 survey).
    m = _METHOD_MISSING.search(text)
    if m and m.group(2) in dir(_BUILTIN_TYPES.get(m.group(1), object)) \
            and re.search(r'\.' + m.group(2) + r'\b(?!\s*\()', text[:m.start()]):
        text += ('\nA method cannot be passed as a value in this sandbox, only called: write '
                 'key=lambda k: d[k] rather than key=d.get.')
    if 'unexpected keyword argument' in text and "'default'" in text and 'JSON' in text:
        text += '\njson.dumps takes no default= here: turn each value into a str, number, list or dict first.'
    if 'NameError' in text and not _NO_INTROSPECTION.search(text):
        text += ('\nNames last only between run_code calls in one turn. A name made in an earlier turn is '
                 'gone: build it again in this code.')
    if shape and ('KeyError' in text or 'Its keys:' in text):
        text += '\nWhat load() returns:\n' + shape
    if any(m in text for m in _LIST_MISREAD):
        for name, what in (returns or {}).items():
            if re.search(r'\b' + re.escape(name) + r'\s*\(', code or ''):
                text += f'\nWhat {name}() returns is a list, one dict per item, not a dict:\n{what}'
    return text


def run(code: str, api: Dict[str, Callable], *, session: Session, shape: str = '',
        tally: Optional['Tally'] = None, returns: Optional[Dict[str, str]] = None) -> str:
    """Run ``code`` with ``api`` as its host functions, in ``session``: the
    turn's own worker, so names persist from one call to the next. Returns
    what it printed and the value of its last expression, capped. Raises
    :class:`CodeError` with the reason when it did not finish. ``shape`` is
    the app's short example of a loaded document, added to an error about a
    key the code guessed. ``tally``, when given, is told how many lines the
    code printed."""
    reason = available()
    if reason:
        raise CodeError(f'Code cannot run on this assistant: {reason}.', kind='unavailable')
    cut_before = cuts()
    # A call that arrives with an empty argument, or none, lost its code on
    # the way (2026-10-12 survey), so the answer says that rather than asking
    # for code as if none had been written.
    if code is None or isinstance(code, str) and not code.strip():
        raise CodeError('This run_code call arrived with no code. Send it again with the Python in "code".',
                        kind='invalid-argument')
    if not isinstance(code, str):
        raise CodeError('"code" is the Python to run, as one string.', kind='invalid-argument')
    if session.left() <= 0:
        raise CodeError(turn_spent(), kind='too-large')
    from pydantic_monty import CollectString
    printed = CollectString(max_bytes=4 * 1024 * 1024)
    try:
        out = _run(code, api, session, shape, tally, printed, returns)
    finally:
        # What the code's own reads cut was cut for the code, not for the
        # model, on every way out: an error or an empty run too.
        forget_cuts(cut_before)
    return _truncate(out)


def _run(code: str, api: Dict[str, Callable], session: Session, shape: str, tally, printed,
         returns: Optional[Dict[str, str]] = None) -> str:
    from pydantic_monty import MontyCrashedError, MontyRuntimeError, MontySyntaxError, MontyTypingError
    worker, source = session.get(), keyed(code)
    clock = _Clock(min(CODE_CALL_SECONDS, session.left()))
    lookup = clock.wrap(api)
    clock.watch(getattr(worker, 'worker_pid', None))
    try:
        try:
            try:
                value = worker.feed_run(source, external_lookup=dict(lookup), print_callback=printed)
            except MontySyntaxError:
                if source == code:
                    raise
                # The rewrite is never to cost a program that ran before it: code
                # Monty cannot read once rewritten (nothing of it has run) runs as
                # it was written.
                value = worker.feed_run(code, external_lookup=dict(lookup), print_callback=printed)
        finally:
            clock.stop()
            session.used += min(clock.spent(), clock.allowance)
            if clock.cut:
                # The clock killed the worker as the code ended, after the
                # feed came back: on every way out the session lets it go, so
                # the next call gets a new one, not a dead one (REV-PRUNE S2).
                session.close()
    except MontyRuntimeError as e:
        if _TIME_LIMIT.search(str(e)):
            # The worker's own backstop: the turn's time is spent by its count.
            session.used = max(session.used, CODE_TURN_SECONDS)
            raise CodeError(_stopped(session) + _partial(printed), kind='too-large')
        raise CodeError(_unkeyed(_explain(e, shape, code, returns)) + _partial(printed) + _after(clock))
    except (MontySyntaxError, MontyTypingError) as e:
        # Code that does not parse is the code's fault, said in the parser's
        # words. It used to fall through to "a fault in the tool".
        raise CodeError('The code could not be read: ' + _explain(e) + _after(clock))
    except MontyCrashedError as e:
        session.close()  # the worker is gone; the next call gets a new one, and starts over
        if clock.cut or getattr(e, 'timed_out', False):
            raise CodeError(_stopped(session) + _partial(printed), kind='too-large')
        raise CodeError('The sandbox stopped while running this code. Try again with less at once.'
                        + _partial(printed), kind='tool-fault')
    out = (printed.output or '').rstrip('\n')
    if tally is not None:
        tally.printed = len(out.splitlines())
    if value is not None:
        out = (out + '\n' if out and not out.endswith('\n') else out) + f'=> {value!r}'
    if not out.strip():
        out = 'The code ran and printed nothing, and its last line had no value. Print what you want to see.'
    # First, so a long output cut to its cap (`run`) keeps it.
    return f'{CUT_AS_IT_ENDED}\n\n{out}' if clock.cut else out


#: What a call the clock cut as it ended says with what it gave: that stands,
#: and the worker went with every name the turn's code made. Without it the
#: model read a clean run, and its next call's NameError said the name was from
#: an earlier turn (REV-PRUNE S3).
CUT_AS_IT_ENDED = ('The code reached its time limit as it ended. What it gave stands, but the names this turn\'s '
                   'code made, in this call and earlier ones, are gone: build again what the next call needs.')


#: The same after an error, where nothing the code gave stands but the error.
CUT_AS_IT_FAILED = ('The code also reached its time limit as it ended, so the names this turn\'s code made, in this '
                    'call and earlier ones, are gone: build again what the next call needs.')


def _after(clock: '_Clock') -> str:
    """:data:`CUT_AS_IT_FAILED` after an error, when the clock cut the call."""
    return f'\n\n{CUT_AS_IT_FAILED}' if clock.cut else ''


def _partial(printed) -> str:
    text = (printed.output or '').strip()
    if not text:
        return ''
    return '\n\nPrinted before it stopped:\n' + _truncate(text, OUTPUT_MAX // 4)


def _truncate(s: str, cap: int = OUTPUT_MAX) -> str:
    if len(s) <= cap:
        return s
    if cap == OUTPUT_MAX:
        note_cut()
    return s[:cap] + f'\n... [truncated: {len(s) - cap} more characters; print less, or summarize in the code]'


HELP = '''\
{shape}
run_code runs Python you write, in a sandbox with no filesystem, no network and no packages: only the
standard-library modules {modules}. It is for a question the reads do not answer directly: a loop over
many documents, a join between two columns, a tally under your own conditions, a check across the corpus.
It is not for what a single tool already answers.

The project reaches the code through the functions here and any named further down, and nothing else:
  documents()                 -> [{{"id", "name"}}, ...] every document in the project
  load(document)              -> a plain-data view of one document (its shape is below); by id, by name,
                                 or by an entry of documents()
  query(q)                    -> the engine's answer to a query object, as query_help describes it
                                 (layers by name), as a dict. Its "results" is a list of rows, and a row
                                 is a LIST, one item per find variable: [entity dict] for "entities"
                                 (the default), [id] for "ids". An aggregate's row is its group values
                                 then its aggregates, e.g. ["NOUN", 412]. "count" gives {{"count": n}}
                                 and no rows. "ids" and "entities" stop at {query_rows} rows, an aggregate
                                 at {group_rows} groups. An answer cut there raises, and so does an aggregate cut
                                 at its own "limit" without an order_by (groups then come in no order): count with an aggregate
                                 return, or split the where and query once per part.
  plan(tool, **args)          -> stage a proposal through a plan tool by name, with the same arguments
                                 the tool takes; returns the tool's own reply as text. Nothing is written:
                                 the user approves the plan afterwards, exactly as with the tools.
Names persist between run_code calls in one turn (a tally built by one call can be read by the next);
the next turn starts clean.
What load() returns is dicts and lists, and a key also reads as an attribute: doc.sentences is
doc["sentences"].
Print what you want to see; the value of the last expression is returned too. Output is capped at
{output_max} characters, so summarize in the code rather than printing everything. A turn's run_code
calls share one budget of {turn_seconds:.0f} seconds of computation between them, and one call may use
{call_seconds:.0f} of them. Loading a document is a call to the server and counts against neither, but a
walk over a very large corpus is slow, so use query() for counting where it can count, and walk a large
corpus a part per call. Errors come back as text: fix the code and run again.
Not in this sandbox, and what to write instead: % formatting (an f-string), yield (build a list),
next() on a generator expression, map() or zip(), which are lists here (next(iter(...), None)),
globals() (try: name / except NameError:), set comparison with < or <= (a.issubset(b)), re.subn
(re.sub, and len(re.findall(...)) to count), list.extend(xs, ys) (xs.extend(ys)), csv (file_rows,
save_file) and random.
'''


# Added to the help only in a turn that may read other projects.
PROJECTS_HELP = '''
OTHER PROJECTS
  documents(), load(document) and query(q) each take project="<name>" to read one of the other projects
  in this conversation: {labels}. Without it they read "{home}". plan() stages changes in "{home}" only.
'''


def help_text(app_half: str, extra: str = '', ws=None, shape: str = '') -> str:
    """The app's short example of a loaded document first, then the shared
    half, the app's half, and whatever this conversation adds to both: the
    files the user attached (see :func:`.filetools.code_help`), the files the
    turn can give the user (:func:`.filetools.save_help`), and the other
    projects the turn may read, when there are any."""
    from . import filetools
    out = (HELP.format(modules=', '.join(MODULES), output_max=OUTPUT_MAX, turn_seconds=CODE_TURN_SECONDS,
                       call_seconds=CODE_CALL_SECONDS, query_rows=QUERY_ROWS, group_rows=GROUP_LIMIT,
                       shape='{shape}').replace('{shape}\n', shape.strip('\n') + '\n\n' if shape else '')
           + app_half + extra + filetools.save_help(ws))
    reach = getattr(ws, 'reach', None)
    if reach is not None and reach.others:
        labels = reach.labels()
        out += (PROJECTS_HELP.replace('{home}', labels[0])
                .replace('{labels}', ', '.join(f'"{label}"' for label in labels[1:])))
    return out


def schemas(subject: str, functions: str = '') -> List[Dict[str, Any]]:
    """The two tool declarations, in the app's own words for what the
    project holds. ``functions`` names the app's own host functions beside
    the shared four, so the description does not say
    "nothing else" over one the help then offers."""
    return [
        {'type': 'function', 'function': {
            'name': 'run_code',
            'description': ('Run Python over a plain-data view of the project, for a question the other '
                            'reads do not answer in one call: a loop over many documents, a join between '
                            'columns, a tally under your own conditions, a check across the corpus. Code '
                            f'sees {subject} through load(document), documents(), query(q){functions} and plan(tool, '
                            '...), and nothing else: no filesystem, no network, no packages. Call code_help '
                            'first for the shape of a document and examples. Print what you want to see.'),
            'parameters': {'type': 'object', 'properties': {
                'code': {'type': 'string', 'description': 'The Python to run.'}},
                'required': ['code']}}},
        {'type': 'function', 'function': {
            'name': 'code_help',
            'description': ('What run_code can see and do: the functions available to the code, the '
                            'shape of a loaded document, the limits, and worked examples. Call it before '
                            'the first run_code of a conversation.'),
            'parameters': {'type': 'object', 'properties': {}, 'required': []}}},
    ]


def plan_proxy(ws, call_tool, write_tools) -> Callable[..., str]:
    """``plan(tool, **args)`` for the sandbox: one of the app's plan tools by
    name, through the app's own ``call_tool``, so every guard and every
    refusal applies exactly as it does when the model calls the tool."""
    def plan(tool: str, **args) -> str:
        if tool not in write_tools:
            return f'Error: "{tool}" is not a plan tool. One of: ' + ', '.join(sorted(write_tools))
        why = ws.garbled(args) if hasattr(ws, 'garbled') else None
        if why:
            return f'Error: {why}'
        # The code's own call: what its load() read holds for it.
        was, ws.in_code = getattr(ws, 'in_code', False), True
        try:
            return call_tool(ws, tool, args)
        finally:
            ws.in_code = was
    return plan


def load_proxy(ws, view: Callable[[Any], Any]) -> Callable[[str], Any]:
    """``load(document)`` for the sandbox: one document as the app's plain-data
    view, addressed by id or name.

    A run that has asked for a second document is walking the corpus rather
    than asking about one, and every ``load`` after that would otherwise wait
    a whole round trip by itself. From there the rest of the document list is
    read in the background, a bounded few at a time, so the walk overlaps its
    reads instead of queueing them. A run that wanted one or two documents
    starts nothing extra, and a run that stops early takes the unstarted reads
    with it when the turn closes.
    """
    def load(document: str):
        try:
            loaded = ws.doc(document)
            doc = view(loaded)
        except ToolError as e:
            raise ValueError(str(e))
        # The code reads every sentence's word numbers as they are now
        # (`BaseWorkspace.note_numbered`).
        if hasattr(ws, 'note_numbered'):
            ws.note_numbered(loaded, range(1, len(getattr(loaded, 'sentences', ())) + 1), code=True)
        if ws.reader.walking():
            ws.read_ahead(ws.documents(), once=True)
        return doc
    return load


def api(ws, view: Callable[[Any], Any], call_tool, write_tools,
        layer_index: Callable, display: Callable,
        view_of: Optional[Callable[[Any], Callable[[Any], Any]]] = None) -> Dict[str, Callable]:
    """The names the code runs against. An app supplies what only it knows:
    how one of its documents looks as plain data (``view``), its tool table,
    and how its layer names are read back from the project. ``view_of(ws)``
    is the view for another workspace, for an app whose view reads the
    project as well as the document; without it ``view`` serves every one.

    ``documents`` and ``query`` are the same wherever they are offered, so they
    are written here: three copies of the query wrapper is three places for the
    refusal to stop being turned into something the code can catch.

    In a turn that may read other projects, ``documents``, ``load`` and
    ``query`` each take ``project=`` as the read tools do, and ``plan`` hands
    it on to the plan tool, which refuses it (see core/reach.py).
    """
    from . import filetools
    from .query import QueryRefused, own_limit, parse_query, rewrite, run as run_query
    from .reach import target
    loads: Dict[int, Callable[[str], Any]] = {}

    def workspace(project):
        try:
            return target(ws, project)
        except ToolError as e:
            raise ValueError(str(e))

    def documents(project=None):
        return [{'id': d['id'], 'name': d.get('name') or ''} for d in workspace(project).documents()]

    def load(document, project=None):
        # An entry of documents() is what a loop over it holds, and five of
        # the benchmark's failed calls handed one in.
        if isinstance(document, dict) and ('id' in document or 'name' in document):
            document = document.get('id') or document.get('name')
        w = workspace(project)
        if id(w) not in loads:
            loads[id(w)] = load_proxy(w, view_of(w) if view_of and w is not ws else view)
        return loads[id(w)](document)

    def query(q, project=None, partial=False):
        w = workspace(project)
        try:
            parsed = parse_query(q)
            own = own_limit(parsed)
            idx = layer_index(w)
            docs = {(d.get('name') or '').casefold(): d['id'] for d in w.documents()}
            res = run_query(w.client, rewrite(parsed, idx, display(idx), docs), w.project.id)
        except (QueryRefused, ToolError) as e:
            raise ValueError(str(e))
        # A cut answer is refused unless the code asks for one: code that
        # never read "truncated" built a project-wide plan from 500 of 1,768
        # values (survey 2026-11-17 item 4). A printed line is as easily
        # missed as the key, so the code stops here (`cut_refusal`).
        why = None if partial is True else cut_refusal(res, own, bool(parsed.get('order_by') or parsed.get('order-by')))
        if why:
            raise ValueError(why)
        return res

    return {'documents': documents, 'load': load, 'query': query,
            'plan': plan_proxy(ws, call_tool, write_tools),
            **filetools.api(ws), **filetools.save_api(ws)}


#: The line of a run that read the project (`Tally.label`), as the shared
#: describer words run_code (core.trace.SHARED_DESCRIBE).
CODE_LABEL = 'Read across the corpus'


def cut_refusal(res: Any, own: Optional[int], ordered: bool = False) -> Optional[str]:
    """What query() in code raises on a cut answer, or None when it may pass.

    The fixed rule (core.query.cut_by): rows that stopped at the query's own
    "limit" are the sample the code asked for, and pass, and so do groups the
    query sorts (``ordered``), which are the top it asked for. Unsorted groups
    that stopped there do not: they come in no order, so a "limit" on an
    aggregate keeps an arbitrary part (the survey's 500 of 1,768), and the
    way on is to leave it out (an aggregate then returns GROUP_LIMIT groups at most).
    Rows or groups cut at the cap, and a count stopped at it, raise with how
    to go on: the language has no paging, so a count, or the where split, or
    the part taken knowingly."""
    from .query import cut_by
    by = cut_by(res, own)
    if by is None or (by == 'own' and (ordered or res.get('return') != 'aggregate')):
        return None
    if by == 'count':
        return (f'The count stopped at the engine\'s cap: there are at least {res.get("count")}. Split the where '
                f'(one document at a time) and count each part, or query(q, partial=True) for the capped count.')
    n = len(res.get('results') or ())
    if by == 'own':
        return (f'The query answer was cut at its own "limit" of {n} groups, and groups come in no order, so it is '
                f'an arbitrary part. Leave "limit" out for the whole answer, or give an "order_by" for the top of it.')
    if res.get('return') == 'aggregate':
        return (f'The query answer was cut at {n} groups, the most the engine returns, so it is not the whole '
                f'answer. Split the where (one document at a time) and query each part. query(q, partial=True) '
                f'returns the cut answer.')
    return (f'The query answer was cut at {n} rows, the most the engine returns, so it is not the whole answer. '
            f'Count with a "count" or aggregate return, or split the where (one document at a time) and query '
            f'each part. query(q, partial=True) returns the cut answer.')


# The host functions whose answers stage or store something rather than read
# the project, so are not text a value could be copied from.
_WRITERS = ('plan', 'save_file', 'table')


def noted(ws, api: Dict[str, Callable]) -> Dict[str, Callable]:
    """``api`` with every read's answer noted as text the code could copy a
    value from (see core.garble), which a document loaded in code and never
    printed is."""
    seen = getattr(ws, 'seen', None)
    if seen is None:
        return api

    from .filetools import READERS, made_file

    def wrap(name, f):
        def read(*args, **kwargs):
            answer = f(*args, **kwargs)
            # A file the assistant made vouches for nothing: what it holds may
            # have been typed.
            if name in READERS and made_file(ws, args[0] if args else kwargs.get('name')):
                return seen.add_made(answer)
            if name == 'files':
                mine = [r for r in answer if made_file(ws, r.get('name'))]
                seen.add_made(mine)
                seen.add([r for r in answer if r not in mine], unless=[args, kwargs])
                return answer
            return seen.add(answer, unless=[args, kwargs])
        return read
    return {name: (f if name in _WRITERS else wrap(name, f)) for name, f in api.items()}


class Tally:
    """What one run of code read and printed, for its step's label: the
    documents it loaded (each once, however often), the queries it ran, the
    rows of attached tables it read, and the lines it printed. Counted here,
    in the process the workspace lives in: the worker calls back into it for
    every read. ``counted`` names host functions an app adds whose answer is
    a list of things read, each with its unit."""

    def __init__(self, counted: Optional[Dict[str, str]] = None, reads: Iterable[str] = ()):
        self.counted = dict(counted or {})
        # An app's host functions that read the project and answer no list
        # (a recording's length): counted for the label, nothing for ``saw``.
        self.reads = tuple(reads)
        self.read_other = 0
        self.files_listed = False
        self.read: Dict[str, int] = {}
        self.documents: set = set()
        self.queries = 0
        self.rows = 0
        self.printed = 0
        # The attached files the code read, by the name it gave.
        self.files: Dict[str, None] = {}
        self.plans = 0
        self.documents_listed = False
        self.refused = 0
        self.first_refusal = ''
        # plan() calls that staged with a warning (``Workspace.warned``).
        self.warned = 0
        self.first_warning = ''
        self.ws = None
        # Whether a plan from an earlier message waited unmentioned as the run began.
        self.waiting_unsaid = False

    def wrap(self, api: Dict[str, Callable]) -> Dict[str, Callable]:
        def counted(name, f):
            def call(*args, **kwargs):
                warnings = getattr(self.ws, 'warnings', None)
                before = len(warnings) if isinstance(warnings, list) else 0
                answer = f(*args, **kwargs)
                if name == 'documents':
                    self.documents_listed = True
                elif name == 'files':
                    self.files_listed = True
                elif name in self.reads:
                    self.read_other += 1
                if name == 'load':
                    key = answer.get('id') if isinstance(answer, dict) and answer.get('id') else repr(args)
                    self.documents.add((kwargs.get('project'), key))
                elif name == 'query':
                    self.queries += 1
                elif name in ('file_rows', 'file_text'):
                    if name == 'file_rows':
                        self.rows += len(answer or ())
                    self.files.setdefault(str(args[0] if args else kwargs.get('name')), None)
                elif name in self.counted:
                    unit = self.counted[name]
                    self.read[unit] = self.read.get(unit, 0) + len(answer or ())
                elif name == 'plan':
                    self.plans += 1
                    if isinstance(answer, str) and answer.startswith('Error:'):
                        self.refused += 1
                        self.first_refusal = self.first_refusal or answer[len('Error:'):].strip()
                    else:
                        warnings = getattr(self.ws, 'warnings', None)
                        if isinstance(warnings, list) and len(warnings) > before:
                            self.warned += 1
                            self.first_warning = self.first_warning or warnings[before]
                return answer
            return call
        return {name: counted(name, f) if name in ('documents', 'load', 'query', 'files', 'file_rows', 'file_text',
                                                    'plan')
                or name in self.counted or name in self.reads
                else f
                for name, f in api.items()}

    def plan_note(self, ws) -> str:
        """What the run's plan() calls did, said after its output. plan()
        answers the code, and code that never prints the answer leaves the
        model guessing: 365 calls met the plan's cap and half of them were
        refused unseen, and a model said the plan held 133 changes when it held
        19 (2026-10-12 survey)."""
        if not self.plans:
            return ''
        from .plan import held_changes
        n, held = self.plans, held_changes(ws)
        calls = f'plan() was called {n} time{"s" if n != 1 else ""}'
        if not self.refused:
            what = ' and staged each time' if n > 1 else ' and staged'
        else:
            first = self.first_refusal if len(self.first_refusal) <= 300 else self.first_refusal[:297] + '...'
            what = (f': {n - self.refused} staged, {self.refused} refused '
                    f'({"the first" if self.refused > 1 else "it"} said: {first})')
        out = f'\n\n{calls}{what}. The plan now holds {held} change{"s" if held != 1 else ""}.'
        # A change staged with a warning reads as staged, and code that never
        # prints plan()'s answer never sees the warning: 33 aspects were
        # removed on approval that way (bench q38-2).
        if self.warned:
            first = self.first_warning if len(self.first_warning) <= 300 else self.first_warning[:297] + '...'
            out += (f' {self.warned} staged call{"s" if self.warned != 1 else ""} came with a warning '
                    f'({"the first" if self.warned > 1 else "it"} said: {first}) Act on it before you report '
                    f'the plan.')
        # The note that this turn's plan replaces the one still waiting is said
        # once, by the first staging, and here that was a plan() call whose
        # answer the code may never have printed.
        if self.waiting_unsaid and getattr(ws, 'reported_waiting', False):
            from .plan import keep_waiting, waiting_phrase
            out += (f' It replaces {waiting_phrase(ws.waiting)}, which the user can no longer approve. '
                    + keep_waiting())
        return out

    def label(self, inner: Optional[str] = None) -> str:
        """The step's line for the run, by what it read (survey 2026-11-17:
        a parse of an attached file read "Read across the corpus"): the
        corpus when it loaded a document, queried or used one of the app's
        reads, the attached files it opened by name (or listed), and a
        calculation when it read neither. A run that staged through ONE
        plan() call keeps the line the plan tool gave (``inner``). Any other
        that staged says it planned changes (REV-SVA-5): with several calls
        the line left is the last call's alone (REV-SVA-R2-1), and the step's
        own count says how many changes the run staged."""
        from .trace import plural, q
        if self.plans == 1 and inner:
            return inner
        corpus = bool(self.documents or self.queries or self.read or self.documents_listed or self.read_other)
        files = list(self.files)
        attached = (f'the attached file {q(files[0])}' if len(files) == 1
                    else plural(len(files), 'attached file') if files
                    else 'the attached files' if self.files_listed else '')
        if corpus:
            read = CODE_LABEL + (f' and {attached}' if attached else '')
        elif attached:
            read = f'Read {attached}'
        else:
            read = ''
        if self.plans:
            return f'{read} and planned changes' if read else 'Planned changes'
        return read or 'Ran a calculation'

    def note(self, ws) -> None:
        """The run's notes, in place of whatever the reads it made noted on
        their own: a tool the code called through plan() is part of the run,
        and counting what it read again would say the run read more than it
        did."""
        if getattr(ws, 'reads', None) is None:
            return
        del ws.reads[:]
        for n, unit in ((len(self.documents), 'document'), (self.queries, 'query'), (self.rows, 'row'),
                        *((n, unit) for unit, n in self.read.items())):
            if n:
                ws.note_read(n, unit)
        ws.note_read(self.printed, 'printed')


def run_tool(ws, code: Optional[str], api: Callable[[Any], Dict[str, Callable]], shape: str = '',
             counted: Optional[Dict[str, str]] = None, returns: Optional[Dict[str, str]] = None,
             reads: Iterable[str] = ()) -> str:
    """The ``run_code`` tool, for every app. One worker per turn, opened on the
    first call and released by the workspace's ``close()``; ``api(ws)`` is what
    the app lets the code see, and ``shape`` its short example of a loaded
    document, and ``counted`` the app's own reads a step label counts (and
    ``reads`` those that answer no list), and
    ``returns`` the shape of what its own list-returning functions give. What
    the run read and printed is noted (:class:`Tally`), and
    what its plan() calls did is said after its output, on an error too."""
    if getattr(ws, 'code', None) is None:
        ws.code = Session()
    tally = Tally(counted, reads)
    tally.ws = ws
    # The line a plan tool called through plan() gives, which the run's own
    # line keeps (`Tally.label`).
    before = getattr(ws, 'step_label', None)
    tally.waiting_unsaid = bool(getattr(ws, 'waiting', None)) and not getattr(ws, 'reported_waiting', False)
    try:
        out = run(code, noted(ws, tally.wrap(api(ws))), session=ws.code, shape=shape, tally=tally,
                  returns=returns)
    except CodeError as e:
        raise ToolError(str(e) + tally.plan_note(ws), kind=kind_of(e, 'code-failed'))
    tally.note(ws)
    after = getattr(ws, 'step_label', None)
    ws.step_label = tally.label(after if after != before else None)
    return out + tally.plan_note(ws)
