"""Reading a search pattern: the lexer, the parser and the rules a pattern
keeps whatever the project is.

A port of plaid-igt's ``src/search/lexer.js``, ``parser.js`` and ``check.js``,
so that a pattern the assistant hands a person is read exactly as the Search
tab reads it, and refused with the same message at the same place. What it
compiles to is :mod:`.pattern_compile`. Both are held to the language's
one table of cases (plaid-igt's ``src/search/conformance.json``) by
``tests/test_search_pattern.py``, and to the JavaScript itself, over more
patterns than the table has, by ``tests/test_search_pattern_mirror.py``.

The functions stand in the order they have there and go by the same names in
snake case, so a change to one is found in the other. The tree is the same too
(parser.js documents it), as plain dicts with the same keys. ``src`` and every
place are counted in code points.
"""

import re
import unicodedata
from typing import Any, Dict, List, Optional

from plaid_client.workflows.igt.word_breaks import is_js_space

from ..core.java_regex import PatternError, translate

PROV_KEY = 'prov'


# --- errors (errors.js) ------------------------------------------------------

class SearchPatternError(Exception):
    """What is wrong with a pattern: ``line`` and ``col`` (1-based, in code
    points), and ``source_line``, the text of that line."""

    def __init__(self, message: str, line: int, col: int, source_line: str):
        super().__init__(message)
        self.message = message
        self.line = line
        self.col = col
        self.source_line = source_line


def code(text: str) -> str:
    """Pattern code in a message: in quotes, but for a text, which has its own."""
    return text if text.startswith('"') else f'“{text}”'


def list_of(items: List[str], last: str = 'and') -> str:
    """The items as an English list with no comma before the last word, as the
    app's ``listOf`` writes one."""
    items = [str(i) for i in items]
    return items[0] if len(items) == 1 else f'{", ".join(items[:-1])} {last} {items[-1]}' if items else ''


def one_of(items) -> str:
    return list_of([code(i) for i in items], 'or')


def error_at(src: str, at: Dict[str, Any], message: str) -> SearchPatternError:
    lines = src.split('\n')
    line = at['line']
    return SearchPatternError(message, line, at['col'], lines[line - 1] if line <= len(lines) else '')


# --- values (values.js, literals.js) -----------------------------------------

def quote(text: str) -> str:
    """``text`` as a quoted text of a pattern."""
    return '"' + (text.replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n').replace('\t', '\\t')) + '"'


#: The names a pattern keeps for itself inside brackets.
BUILT_IN_FIELDS = ('form', 'entry')


def is_entry_field(f: Dict[str, Any]) -> bool:
    """Whether a field in a pattern is the pattern's own ``entry``."""
    return not f['quoted'] and f['name'].lower() == 'entry'


def entry_tests(form: str, item_id: str) -> str:
    """The tests that name one entry: its spelling, to read, and its id."""
    return f'entry={quote(form)} & entry.id={quote(item_id)}'


def field_name(name: str) -> str:
    """A project's field name as it stands in a pattern: bare when it is a
    plain word, else in backticks."""
    plain = bool(name) and _name_start(name[0]) and all(_name_part(c) for c in name)
    if plain and name.lower() not in BUILT_IN_FIELDS:
        return name
    return '`' + name.replace('\\', '\\\\').replace('`', '\\`').replace('\n', '\\n') + '`'


def regex_literal(regex: str, ignore_case: bool = False) -> str:
    """A regex as a pattern writes it, ``/.../``, with ``i`` to ignore case."""
    out, i = '', 0
    while i < len(regex):
        c = regex[i]
        if c == '\\' and i + 1 < len(regex):
            i += 1
            out += '\\n' if regex[i] == '\n' else c + regex[i]
        else:
            out += {'/': '\\/', '\n': '\\n'}.get(c, c)
        i += 1
    return f'/{out}/{"i" if ignore_case else ""}'


def regex_error(v: Dict[str, Any]) -> Optional[str]:
    """Why the regex cannot be read, or None when it can."""
    try:
        translate(v['regex'], case_insensitive=v['ignoreCase'])
    except PatternError as e:
        return str(e)
    return None


def value_spec(v: Dict[str, Any]):
    """The query's constraint for a value: the text itself, or a regex."""
    if v.get('text') is not None:
        return v['text']
    return {'regex': translate(v['regex'], case_insensitive=v['ignoreCase']).server}


# --- lexer (lexer.js) --------------------------------------------------------

IDENT, NAME, STRING, REGEX, NUMBER, EOF = 'IDENT', 'NAME', 'STRING', 'REGEX', 'NUMBER', 'EOF'

#: The punctuation, longest first. A token's type is the text itself.
PUNCTUATION = ('..', '!=', '{', '}', '[', ']', '(', ')', ',', '=', '&', '|', '!', '.', '^', '$', '@', '?', '*', '+')
CURLY_QUOTES = set('“”„«»‘’')
DIGITS = set('0123456789')
#: JavaScript's ``\s``: what the tokenizer takes for space, less NEL.
_SPACE_NOT = '\x85'


def _name_start(c: str) -> bool:
    return c == '_' or unicodedata.category(c)[0] == 'L'


def _name_part(c: str) -> bool:
    return c == '_' or unicodedata.category(c)[0] in 'LMN'


def _is_space(c: str) -> bool:
    return c != _SPACE_NOT and is_js_space(c)


def lex(src: str) -> List[Dict[str, Any]]:
    """The tokens of ``src``, an EOF token last."""
    chars = src
    tokens: List[Dict[str, Any]] = []
    i, line, col = 0, 1, 1

    def advance(n: int = 1) -> None:
        nonlocal i, line, col
        for _ in range(n):
            if chars[i:i + 1] == '\n':
                line += 1
                col = 1
            else:
                col += 1
            i += 1

    def here():
        return {'line': line, 'col': col}

    def fail(message, at=None):
        raise error_at(src, at or here(), message)

    def push(kind, value, frm, start):
        tokens.append({'type': kind, 'value': value, 'text': chars[start:i], 'line': frm['line'],
                       'col': frm['col'], 'start': start, 'end': i})

    def delimited(close, escape) -> str:
        """What stands between the delimiter here and the next one, the
        escapes read by ``escape(c)``. The error of an open one is at its
        start."""
        frm = here()
        advance()
        value, escaped = '', False
        while chars[i:i + 1] != close:
            if i >= len(chars) or chars[i] == '\n':
                fail(f'Expected a closing {close} on this line but found none'
                     + (f'. {code(chr(92) + close)} does not close it, and {code(chr(92) * 2)} is a backslash'
                        if escaped else ''), frm)
            if chars[i] == '\\' and i + 1 < len(chars) and chars[i + 1] != '\n':
                value += escape(chars[i + 1])
                escaped = escaped or chars[i + 1] == close
                advance(2)
            else:
                value += chars[i]
                advance()
        advance()
        return value

    def text_escape(c):
        return {'n': '\n', 't': '\t'}.get(c, c)

    while i < len(chars):
        c = chars[i]
        if _is_space(c):
            advance()
            continue
        if c == '#':
            while i < len(chars) and chars[i] != '\n':
                advance()
            continue
        frm, start = here(), i
        if c == '"':
            value = delimited('"', text_escape)
            if not value:
                fail('Expected text between the quotes but found none. For an empty field write '
                     + code('m[!gloss]'), frm)
            push(STRING, value, frm, start)
        elif c == '`':
            value = delimited('`', text_escape)
            if not value:
                fail('Expected a field name between the backticks but found none', frm)
            push(NAME, value, frm, start)
        elif c == '/':
            pattern = delimited('/', lambda e: e if e == '/' else '\\' + e)
            if not pattern:
                fail('Expected a regular expression between the slashes but found none', frm)
            flags_at, flags = here(), ''
            while i < len(chars) and _name_part(chars[i]):
                flags += chars[i]
                advance()
            if flags and flags != 'i':
                fail('Expected “i”, to ignore case, or nothing after the regular expression but found '
                     f'“{flags}”', flags_at)
            push(REGEX, {'pattern': pattern, 'ignoreCase': flags == 'i'}, frm, start)
        elif _name_start(c):
            while i < len(chars) and _name_part(chars[i]):
                advance()
            push(IDENT, chars[start:i], frm, start)
        elif c in DIGITS:
            while i < len(chars) and chars[i] in DIGITS:
                advance()
            push(NUMBER, int(chars[start:i]), frm, start)
        else:
            mark = next((p for p in PUNCTUATION if chars.startswith(p, i)), None)
            if not mark:
                fail(f'Expected a double quote, ", but found {c}' if c == "'"
                     else f'Expected a straight quote, ", but found {c}' if c in CURLY_QUOTES
                     else f'Expected a part of a pattern but found the character “{c}”')
            advance(len(mark))
            push(mark, mark, frm, start)
    push(EOF, None, here(), i)
    return tokens


# --- parser (parser.js) ------------------------------------------------------

#: The largest number a repetition takes, core's own bound. + and * have no
#: bound for a unit. A sequence in parentheses takes less (check_search).
REPEAT_MAX = 16
UNITS = ('s', 'w', 'm')
PROV_WORDS = ('human', 'machine', 'contributed', 'verified', 'checked')


class _Parser:
    def __init__(self, src: str):
        self.src = src
        self.tokens = lex(src)
        self.lets: Dict[str, Any] = {}
        self.pos = 0

    # ---- tokens ----

    def peek(self, k: int = 0):
        return self.tokens[min(self.pos + k, len(self.tokens) - 1)]

    def at(self, kind: str, k: int = 0) -> bool:
        return self.peek(k)['type'] == kind

    def word(self, w: str) -> bool:
        return self.at(IDENT) and self.peek()['value'] == w

    def unit(self) -> bool:
        return self.at(IDENT) and self.peek()['value'] in UNITS

    def next(self):
        tok = self.peek()
        if tok['type'] != EOF:
            self.pos += 1
        return tok

    def place(self, tok=None):
        tok = tok or self.peek()
        return {'line': tok['line'], 'col': tok['col']}

    def fail(self, message: str, tok=None):
        raise error_at(self.src, tok or self.peek(), message)

    def found(self, tok=None) -> str:
        tok = tok or self.peek()
        return 'the end of the pattern' if tok['type'] == EOF else code(tok['text'])

    def expect(self, kind: str, message: Optional[str] = None):
        """The next token, of this kind. ``message`` is said before "but
        found ..." where it is not the token itself."""
        if not self.at(kind):
            self.fail(f'Expected {message or code(kind)} but found {self.found()}')
        return self.next()

    # ---- the whole ----

    def search(self):
        while self.word('let'):
            self.definition()
        if self.at(EOF):
            self.fail(f'Expected a sentence, word or morpheme, such as “w[form="..."]”, '
                      f'but found {self.found()}')

        def stray():
            if self.at(')') or self.at('}') or self.at(']'):
                self.fail(f'This {self.found()} closes nothing')
        stray()
        seq = self.sequence(lambda: self.at(EOF) or self.word('where') or self.word('count'))
        stray()
        if self.at(','):
            self.fail('A comma stands only inside braces. For parts in any order in one sentence write '
                      + code('s{ ..., ... }'))
        where = []
        if self.word('where'):
            while True:
                self.next()
                where.append(self.where_test())
                if not self.word('and'):
                    break
        if self.word('or'):
            self.fail(f'Conditions after {code("where")} are joined with {code("and")}. For either of two values '
                      f'write {code("doc = /^(A|B)$/")}')
        output = self.count() if self.word('count') else None
        if output and self.word('where'):
            self.fail(f'{code("where")} comes before {code("count")}')
        if not self.at(EOF):
            self.fail(f'Expected the end of the pattern but found {self.found()}' if where or output
                      else self.unexpected_item())
        return {'seq': seq, 'where': where, 'output': output}

    def definition(self):
        self.next()
        name = self.expect(IDENT, 'a name to define')
        if name['value'] in self.lets:
            self.fail(f'“{name["value"]}” is defined twice', name)
        self.expect('=')
        self.lets[name['value']] = self.value()

    def count(self):
        frm = self.place(self.next())
        keys = []
        if self.word('by'):
            while True:
                self.next()
                keys.append(self.key())
                if not self.at(','):
                    break
        return {'keys': keys, 'at': frm}

    def key(self):
        if self.word('doc'):
            tok = self.next()
            if self.at('.'):
                self.fail('Counting goes by document or by a field of a named unit. Write ' + one_of(['doc', 'a.form']))
            return {'doc': True, 'at': self.place(tok)}
        return self.ref()

    def ref(self):
        name = self.expect(IDENT, f'a name given with {code("@")}, such as {code("a.form")},')
        self.expect('.', f'{code(".")} and a field of “{name["value"]}”')
        return {'name': name['value'], 'field': self.field(), 'at': self.place(name)}

    def where_test(self):
        if self.word('doc'):
            frm = self.place(self.next())
            doc_field = None
            if self.at('.'):
                self.next()
                doc_field = self.field()
            return {'kind': 'doc', 'field': doc_field, 'op': self.operator(), 'value': self.value(), 'at': frm}
        left = self.ref()
        op = self.operator()
        if self.at(STRING) or self.at(REGEX):
            self.fail(f'Expected a field of another named unit but found {self.found()}. A text or a regular '
                      'expression is tested inside brackets')
        return {'kind': 'compare', 'op': op, 'left': left, 'right': self.ref(), 'at': left['at']}

    # ---- sequences ----

    def starts_item(self) -> bool:
        return self.unit() or any(self.at(c) for c in '(!^$')

    def unexpected_item(self) -> str:
        found = self.found()
        value = self.peek()['value']
        if self.at(IDENT) and value.lower() in UNITS:
            return f'Expected {code(value.lower())}, a small letter, but found {found}'
        if any(self.at(k) for k in (IDENT, NAME, STRING, REGEX)):
            return (f'Expected {code("s")} for a sentence, {code("w")} for a word or {code("m")} for a morpheme but '
                    f'found {found}')
        if self.at('['):
            return f'Expected {one_of(UNITS)} before the brackets but found {found}'
        if any(self.at(c) for c in '{?*+@'):
            return (f'Expected a unit before {found}. The order is brackets, braces, repetition, name, as in '
                    + code('w[...]{ ... }+ @a'))
        return f'Expected a unit, such as {one_of(["w[]", "m[]"])}, but found {found}'

    def sequence(self, ends):
        """Items until ``ends()``. ``..`` stands between two of them."""
        frm = self.place()
        items: List[Dict[str, Any]] = []
        loose = False
        while not ends():
            if self.at('..'):
                if not items or loose or items[-1]['kind'] == 'first':
                    self.fail(f'Expected a unit before {code("..")}')
                self.next()
                loose = True
                continue
            if not self.starts_item():
                if items and not loose and any(self.at(k) for k in (',', '|', '}', ')', EOF)):
                    break
                self.fail(self.unexpected_item())
            if loose and self.at('$'):
                self.fail(f'Expected a unit after {code("..")}')
            items.append({**self.item(), 'loose': loose})
            loose = False
        if loose:
            self.fail(f'Expected a unit after {code("..")} but found {self.found()}')
        if not items:
            self.fail(self.unexpected_item())
        return {'items': items, 'at': frm}

    def close(self, mark: str, opened, what: str):
        if not self.at(mark):
            self.fail(f'Expected {code(mark)} to close the {what} of line {opened["line"]}, column {opened["col"]}, '
                      f'but found {self.found()}')
        self.next()

    def item(self):
        frm = self.place()
        if self.at('^'):
            self.next()
            return {'kind': 'first', 'at': frm}
        if self.at('$'):
            self.next()
            return {'kind': 'last', 'at': frm}
        absent = self.at('!')
        if absent:
            self.next()
            if not (self.unit() or self.at('(')):
                self.fail(f'Expected a unit or a sequence in parentheses after {code("!")} but found {self.found()}')
        if self.at('('):
            opened = self.next()
            alts = [self.sequence(lambda: self.at('|') or self.at(')'))]
            while self.at('|'):
                self.next()
                alts.append(self.sequence(lambda: self.at('|') or self.at(')')))
            self.close(')', opened, 'parenthesis')
            quant = self.quantifier()
            if self.at('@'):
                self.fail('A name goes on a unit inside the parentheses, not on the parentheses')
            return {'kind': 'group', 'alts': alts, 'quant': quant, 'absent': absent, 'at': frm}
        tok = self.next()
        cond = None
        if self.at('['):
            opened = self.next()
            if not self.at(']'):
                cond = self.disjunction()
            self.close(']', opened, 'bracket')
        parts = parts_at = None
        if self.at('{') and not self.at(NUMBER, 1):
            opened = self.next()
            parts_at = self.place(opened)
            parts = [self.sequence(lambda: self.at(',') or self.at('}'))]
            while self.at(','):
                self.next()
                parts.append(self.sequence(lambda: self.at(',') or self.at('}')))
            self.close('}', opened, 'brace')
        quant = self.quantifier()
        end = self.tokens[self.pos - 1]['end']
        name = name_at = None
        if self.at('@'):
            self.next()
            named = self.expect(IDENT, f'a name after {code("@")}')
            name, name_at = named['value'], self.place(named)
        return {'kind': 'unit', 'unit': tok['value'], 'cond': cond, 'parts': parts, 'partsAt': parts_at,
                'quant': quant, 'name': name, 'nameAt': name_at, 'absent': absent, 'at': frm,
                'start': tok['start'], 'end': end}

    def quantifier(self):
        frm = self.place()
        simple = {'?': (0, 1), '*': (0, None), '+': (1, None)}.get(self.peek()['type'])
        if simple:
            self.next()
            return {'min': simple[0], 'max': simple[1], 'at': frm}
        if not self.at('{') or not self.at(NUMBER, 1):
            return None
        self.next()
        least = most = self.next()['value']
        if self.at(','):
            self.next()
            most = self.next()['value'] if self.at(NUMBER) else None
        self.expect('}')
        if (most or 0) > REPEAT_MAX or least > REPEAT_MAX:
            self.fail(f'The largest number a repetition takes is {REPEAT_MAX}', frm)
        if most is not None and (least > most or most == 0):
            written = str(least) if least == most else f'{least},{most}'
            self.fail(f'Expected a smaller number, then a larger one, such as {code("{2,4}")}, but found '
                      + code('{' + written + '}'), frm)
        return {'min': least, 'max': most, 'at': frm}

    # ---- conditions ----

    @staticmethod
    def joined(kind, args):
        return args[0] if len(args) == 1 else {'kind': kind, 'args': args}

    def disjunction(self):
        args = [self.conjunction()]
        while self.at('|'):
            self.next()
            args.append(self.conjunction())
        return self.joined('or', args)

    def conjunction(self):
        args = [self.condition()]
        while self.at('&'):
            self.next()
            args.append(self.condition())
        if self.at(',') or self.word('and') or self.word('or'):
            self.fail(f'Expected {one_of(["&", "|", "]"])} but found {self.found()}')
        return self.joined('and', args)

    def condition(self):
        if self.at('!'):
            self.next()
            return {'kind': 'not', 'arg': self.condition()}
        if self.at('('):
            self.next()
            inner = self.disjunction()
            self.expect(')')
            return inner
        return self.test()

    def field(self):
        if not self.at(IDENT) and not self.at(NAME):
            self.fail(f'Expected a field name but found {self.found()}')
        tok = self.next()
        return {'name': tok['value'], 'quoted': tok['type'] == NAME, 'at': self.place(tok)}

    def test(self):
        f = self.field()
        if self.at('.'):
            self.next()
            if self.word('id'):
                return self.entry_id(f)
            if not self.word(PROV_KEY):
                expected = one_of([PROV_KEY, 'id']) if is_entry_field(f) else code(PROV_KEY)
                self.fail(f'Expected {expected} but found {self.found()}')
            self.next()
            if not self.at('='):
                self.fail(f'Expected {code("=")} but found {self.found()}. For the opposite write '
                          + code('!gloss.prov = human'))
            self.next()
            if not self.at(IDENT) or self.peek()['value'] not in PROV_WORDS:
                self.fail(f'Expected {one_of(PROV_WORDS)} but found {self.found()}')
            return {'kind': 'origin', 'field': f, 'state': self.next()['value'], 'at': f['at']}
        if self.at('=') or self.at('!='):
            return {'kind': 'test', 'field': f, 'op': self.next()['type'], 'value': self.value(), 'at': f['at']}
        if (self.peek()['type'] not in ('&', '|', ')', ']', ',', EOF)
                and not self.word('and') and not self.word('or')):
            self.fail(f'Expected {one_of(["=", "!="])} after the field name but found {self.found()}. A field name '
                      f'that is not one plain word goes in backticks, such as {code("`Part of Speech`")}')
        return {'kind': 'filled', 'field': f, 'at': f['at']}

    def entry_id(self, f):
        """The entry linked to, by the id that stays its own whatever is
        spelled like it."""
        if not is_entry_field(f):
            self.fail(ONLY_ENTRY)
        self.next()
        op = self.operator()
        if not self.at(STRING):
            self.fail(f'Expected the id of an entry in quotes but found {self.found()}')
        tok = self.next()
        return {'kind': 'id', 'field': f, 'op': op, 'id': tok['value'], 'idAt': self.place(tok), 'at': f['at']}

    def operator(self) -> str:
        if not self.at('=') and not self.at('!='):
            self.fail(f'Expected {one_of(["=", "!="])} but found {self.found()}')
        return self.next()['type']

    def value(self):
        tok = self.peek()
        if tok['type'] == STRING:
            return {'text': self.next()['value']}
        if tok['type'] == REGEX:
            read = self.next()['value']
            v = {'regex': read['pattern'], 'ignoreCase': read['ignoreCase']}
            error = regex_error(v)
            if error and v['ignoreCase'] and not regex_error({**v, 'ignoreCase': False}):
                self.fail(f'Check your regex: {error} Take the “i” off its end', tok)
            if error:
                self.fail(f'Check your regex: {error}', tok)
            return v
        if tok['type'] == IDENT:
            if tok['value'] not in self.lets:
                self.fail(f'Expected a text, a regular expression or a name defined with {code("let")} but found '
                          f'{self.found()}. A text goes in quotes, such as {code(quote(tok["text"]))}')
            return self.lets[self.next()['value']]
        self.fail(f'Expected a text in quotes or a regular expression between slashes but found {self.found()}')


def parse(src: str) -> Dict[str, Any]:
    """The tree of a pattern that means something in some project, or a
    :class:`SearchPatternError`."""
    tree = _Parser(src).search()
    check_search(src, tree)
    return tree


# --- the rules (check.js) ----------------------------------------------------

#: The units a body may hold, largest first.
HOLDS = {'s': ('w', 'm'), 'w': ('m',), 'm': ()}
NAMELESS = ('doc',)
#: The most a sequence in parentheses is repeated. It is written out once for
#: each number of times, and core takes ten seconds to plan sixteen.
SEQUENCE_REPEAT_MAX = 4


def _is_unit(it) -> bool:
    return it['kind'] == 'unit'


def _is_group(it) -> bool:
    return it['kind'] == 'group'


def _is_match(it) -> bool:
    return _is_unit(it) or _is_group(it)


def _optional(it) -> bool:
    return bool(it['quant']) and it['quant']['min'] == 0


def _once_each(items) -> list:
    return list(dict.fromkeys(items))


def names_in(seq) -> List[str]:
    """The names given in a sequence, bodies included, in order."""
    out: List[str] = []
    for it in seq['items']:
        if _is_unit(it):
            out += [it['name']] if it['name'] else []
            for p in it['parts'] or []:
                out += names_in(p)
        elif _is_group(it):
            out += _names_of_group(it)
    return out


def _names_of_group(g) -> List[str]:
    return _once_each(n for a in g['alts'] for n in names_in(a))


def _first_named(seq, wanted: str):
    for it in seq['items']:
        if _is_unit(it) and it['name'] == wanted:
            return it['nameAt']
        inner = (it['parts'] or []) if _is_unit(it) else it['alts'] if _is_group(it) else []
        for s in inner:
            at = _first_named(s, wanted)
            if at:
                return at
    return None


# --- entries by their ids (entries.js) ---------------------------------------

ONLY_ENTRY = f'Only {code("entry")} has an {code("id")}'


def entry_ids_in(src: str) -> List[str]:
    """The ids of the entries a pattern names, each once and in order. None
    in a pattern with no whole tokens, which compiling refuses anyway."""
    try:
        tokens = lex(src)
    except SearchPatternError:
        return []
    out: Dict[str, None] = {}
    for tok, dot, ident, op, value in zip(tokens, tokens[1:], tokens[2:], tokens[3:], tokens[4:]):
        if (tok['type'] == IDENT and tok['value'].lower() == 'entry' and dot['type'] == '.'
                and ident['type'] == IDENT and ident['value'] == 'id' and op['type'] in ('=', '!=')
                and value['type'] == STRING):
            out[value['value']] = None
    return list(out)


def check_entries(tree, entries, resolve_field, fail) -> List[dict]:
    """Holds the entries a pattern names to the ones the project has:
    ``entries``, [{id}], at least each of :func:`entry_ids_in` that is still
    in its lexicons. One that is not is an error. Returns the spellings that
    are only for the reader: each ``entry="..."`` directly before an
    ``entry.id="..."`` it is joined to by ``&``. The id alone says which entry
    is meant, whatever it is spelled by now."""
    known = {e['id'] for e in entries or []}
    for_reading: List[dict] = []

    def visit(cond, unit):
        """``cond``: one condition, or several that must all hold."""
        if cond['kind'] == 'not':
            visit(cond['arg'], unit)
            return
        if cond['kind'] == 'or':
            for a in cond['args']:
                visit(a, unit)
            return
        before = None
        for c in _all_of(cond):
            if c['kind'] in ('not', 'or'):
                visit(c, unit)
            if c['kind'] == 'id':
                if resolve_field(c['field'], unit)['kind'] != 'entry':
                    fail(c['at'], ONLY_ENTRY)
                if c['id'] not in known:
                    fail(c['idAt'], 'No entry in the lexicons of this project has this id')
                if c['op'] == '=' and _is_spelling(before):
                    for_reading.append(before)
            before = c

    def visit_sequence(seq):
        for it in seq['items']:
            if _is_group(it):
                for a in it['alts']:
                    visit_sequence(a)
            if not _is_unit(it):
                continue
            if it['cond']:
                visit(it['cond'], it['unit'])
            for p in it['parts'] or []:
                visit_sequence(p)
    visit_sequence(tree['seq'])
    return for_reading


def _all_of(cond) -> List[dict]:
    """The conditions that must all hold for ``cond`` to, in the order
    written."""
    return [x for a in cond['args'] for x in _all_of(a)] if cond['kind'] == 'and' else [cond]


def _is_spelling(c) -> bool:
    """Whether a condition is an entry's spelling, ``entry="ka"``."""
    return bool(c) and (c['kind'] == 'test' and c['op'] == '=' and c['value'].get('text') is not None
                        and is_entry_field(c['field']))


def units_of(seq) -> List[str]:
    """The units of a sequence's items, each once."""
    out: List[str] = []
    for it in seq['items']:
        if _is_unit(it):
            out.append(it['unit'])
        elif _is_group(it):
            for a in it['alts']:
                out += units_of(a)
    return _once_each(out)


def is_choice(seq) -> bool:
    """Whether the whole search is one choice between alternatives, which may
    then be of words and of morphemes. Anywhere else a sequence is of one
    unit."""
    return len(seq['items']) == 1 and _is_group(seq['items'][0]) and not seq['items'][0]['quant']


def each_of(it) -> Optional[list]:
    """The units an item may be, one at a time, or None when it is a sequence
    in parentheses, of more than that."""
    if _is_unit(it):
        return [it]
    each = [a['items'][0] if len(a['items']) == 1 else None for a in it['alts']]
    return each if all(x and _is_unit(x) and not x['quant'] for x in each) else None


REPEATED_NAME = 'Something inside a repeated unit has no name'


def _index_of(src: str, at: Dict[str, Any]) -> int:
    """A place ``at`` of the pattern as an index in it."""
    return sum(len(text) + 1 for text in src.split('\n')[:at['line'] - 1]) + at['col'] - 1


def _with_commas(src: str, seq) -> Optional[str]:
    """The pattern with a comma between the items of a part of a sentence that
    cannot stand side by side: of two kinds of unit, or one of them absent.
    None where commas alone do not put it right."""
    matches = [it for it in seq['items'] if _is_match(it)]

    def kinds(*items):
        return len(units_of({'items': items}))

    def holds(it):
        return kinds(it) == 1 or (not it['quant'] and all(len(units_of(a)) == 1 for a in it['alts']))
    apart = [it for prev, it in zip(matches, matches[1:]) if it['absent'] or prev['absent'] or kinds(prev, it) > 1]
    if not apart or not all(holds(it) for it in matches) or any(it['loose'] for it in apart):
        return None
    out, start = '', 0
    for it in apart:
        to = _index_of(src, it['at'])
        before = src[start:to]
        # A line before may end in a comment, which a comma would go into.
        out += (before if re.search(r'\n\s*$', before) else before.rstrip()) + ', '
        start = to
    return out + src[start:]


def check_search(src: str, tree: Dict[str, Any]) -> None:
    def fail(at, message):
        raise error_at(src, at, message)

    def check_sequence(s, within, start, end, nameless, in_group=False):
        """``within``: the unit whose body this is, or None at the top level.
        ``start`` and ``end``: whether ^ and $ may stand at this sequence's own
        ends. ``nameless``: a message for a name in here, where it could match
        nothing. ``in_group``: whether this is an alternative of a group in
        parentheses."""
        items = s['items']
        matches = [it for it in items if _is_match(it)]
        n = len(items)

        for i, it in enumerate(items):
            for kind, mark, where, example, legal in (
                    ('first', '^', 'start', 'w{ ^ m[...] }', start and i == 0),
                    ('last', '$', 'end', 'w{ m[...] $ }', end and i == n - 1)):
                if it['kind'] == kind and not legal:
                    fail(it['at'], f'{code(mark)} stands at the {where} of a part of a body' if within
                         else f'{code(mark)} needs a word or sentence around it, such as {code(example)}')
        if not matches:
            fail(s['at'], 'Expected a unit beside ' + code('$' if items[0]['kind'] == 'last' else '^'))

        # One unit, small enough for the body.
        first = matches[0]
        unit: Optional[str] = None
        mixed = is_choice(s)

        def one_unit(inner, at):
            nonlocal unit
            if not unit:
                unit = inner
            elif unit != inner and within == 's':
                example = _with_commas(src, s) or f's{{ {unit}[...], {inner}[...] }}'
                fail(at, f'Parts of a sentence are separated by commas, and {code(unit)} and {code(inner)} are two '
                         f'kinds of unit. Write {code(example)}')
            elif unit != inner:
                example = f'{inner}{{ {unit}[...] }}' if unit in HOLDS[inner] else f'{unit}{{ {inner}[...] }}'
                fail(at, f'A sequence holds one kind of unit, and {code(unit)} and {code(inner)} are two kinds. For '
                         f'one inside the other write {code(example)}')

        def each_unit(seq_in):
            nonlocal unit
            for it in seq_in['items']:
                if _is_unit(it):
                    one_unit(it['unit'], it['at'])
                elif _is_group(it):
                    for a in it['alts']:
                        if mixed and seq_in is s:
                            unit = None
                        each_unit(a)
        each_unit(s)
        units = units_of(s)
        if within and any(u not in HOLDS[within] for u in units):
            fail(first['at'], f'{code(within)} holds only smaller units: {list_of([code(u) for u in HOLDS[within]])}')
        if not within and 's' in units:
            if len(units) > 1:
                fail(first['at'], 'Alternatives are of words and morphemes, not of sentences and another unit')

            def several(seq_in):
                return len(seq_in['items']) > 1 or any(
                    it.get('quant') or (_is_group(it) and any(several(a) for a in it['alts']))
                    for it in seq_in['items'])
            if several(s):
                fail(s['at'], 'A search stays inside one sentence, so one sentence cannot follow another')

        for it in matches:
            if not it['absent']:
                continue
            if not within:
                fail(it['at'], f'{code("!")} needs a place where the unit is absent, such as '
                     + code('s{ !m[...] }' if unit == 'm' else 's{ !w[...] }'))
            if in_group:
                example = f'{within}{{ !{unit}[...] }}'
                fail(it['at'], f'{code("!")} stands directly in the braces, not in parentheses, such as {code(example)}')
            if n > 1:
                fail(it['at'], f'{code("!")} stands alone in its part. Set it off with a comma, or negate the '
                               f'condition, such as {code(f"{unit}[!pos]")}')
        if all(_optional(it) for it in matches):
            fail(first['at'], 'This may match nothing at all. At least one unit must be there, without '
                 + one_of(['?', '*']))

        # Names, bodies and alternatives.
        for it in matches:
            quant = it['quant']
            no = ('An absent unit has no name' if it['absent']
                  else f'A unit with {one_of(["?", "*"])} may match nothing, so it has no name' if _optional(it)
                  else nameless)
            inside = no or (REPEATED_NAME if quant and quant['max'] != 1 else None)
            if _is_unit(it):
                if it['name'] and no:
                    fail(it['nameAt'], no)
                if it['name'] in NAMELESS:
                    fail(it['nameAt'], f'{code(it["name"])} means the document. Choose another name')
                if it['parts'] and not HOLDS[it['unit']]:
                    fail(it['partsAt'], 'A morpheme holds nothing smaller. Conditions on it go in brackets, such as '
                         + code('m[gloss="..."]'))
                for p in it['parts'] or []:
                    check_sequence(p, it['unit'], True, True, inside)
                continue
            if (quant and (quant['max'] is None or quant['max'] > SEQUENCE_REPEAT_MAX) and not each_of(it)):
                example = '{' + f'{min(quant["min"], 1)},{SEQUENCE_REPEAT_MAX}' + '}'
                fail(quant['at'], f'A sequence in parentheses is repeated at most {SEQUENCE_REPEAT_MAX} times. Write '
                     + code(example))
            for a in it['alts']:
                check_sequence(a, within, start and is_choice(s), end and is_choice(s), inside, in_group=True)
            if len(it['alts']) > 1:
                for name in _names_of_group(it):
                    if not all(name in names_in(a) for a in it['alts']):
                        fail(next(at for at in (_first_named(a, name) for a in it['alts']) if at),
                             f'{code(name)} is not in every alternative, so it may match nothing. Give each '
                             'alternative the name')

    check_sequence(tree['seq'], None, False, False, None)

    # Each name once along any one way through the pattern. A dict, for its order.
    seen: Dict[str, None] = {}

    def once(seq_in, taken):
        for it in seq_in['items']:
            if _is_unit(it):
                if it['name']:
                    if it['name'] in taken:
                        fail(it['nameAt'], f'{code(it["name"])} is given twice')
                    taken[it['name']] = None
                for p in it['parts'] or []:
                    once(p, taken)
            elif _is_group(it):
                each = []
                for a in it['alts']:
                    own = dict(taken)
                    once(a, own)
                    each.append(own)
                for own in each:
                    taken.update(own)
    once(tree['seq'], seen)

    def named(r):
        if r.get('doc') or r['name'] in seen:
            return
        fail(r['at'], f'No unit is named {code(r["name"])}. '
             + (f'The names here are {list_of([code(n) for n in seen])}' if seen
                else f'A name is given after the unit, such as {code("m[...]@" + r["name"])}'))
    for w in tree['where']:
        if w['kind'] == 'compare':
            named(w['left'])
            named(w['right'])
    for k in (tree['output'] or {}).get('keys', []):
        named(k)


# --- values in another letter case (letterCases.js) --------------------------

#: The most values of one pattern that are looked up in other cases.
LETTER_CASES_MAX = 5
_REGEX_META = set('.*+?^${}()|[]\\')


def letter_cases(src: str) -> List[Dict[str, Any]]:
    """The values a pattern looks for in their exact case, each with the search
    that counts it in any case: ``{unit, field, text, named, anyCase,
    pattern}``. letterCases.js says which values these are."""
    found: List[Dict[str, str]] = []

    def in_cond(c, unit):
        if c['kind'] == 'not':
            in_cond(c['arg'], unit)
        elif c['kind'] in ('and', 'or'):
            for a in c['args']:
                in_cond(a, unit)
        elif (c['kind'] == 'test' and c['op'] == '=' and c['value'].get('text') is not None
              and not is_entry_field(c['field'])):
            f = c['field']
            test = {'unit': unit, 'field': field_name(f['name']) if f['quoted'] else f['name'],
                    'text': c['value']['text']}
            if test not in found:
                found.append(test)

    def in_sequence(seq):
        for it in seq['items']:
            if _is_group(it):
                for a in it['alts']:
                    in_sequence(a)
            if not _is_unit(it):
                continue
            if it['cond']:
                in_cond(it['cond'], it['unit'])
            for p in it['parts'] or []:
                in_sequence(p)
    in_sequence(parse(src)['seq'])

    out = []
    for f in [f for f in found if f['text'].lower() != f['text'].upper()][:LETTER_CASES_MAX]:
        escaped = ''.join('\\' + c if c in _REGEX_META else c for c in f['text'])
        any_case = f'{f["field"]}={regex_literal(f"^{escaped}$", True)}'
        out.append({**f, 'named': [g['text'] for g in found if (g['unit'], g['field']) == (f['unit'], f['field'])],
                    'anyCase': any_case, 'pattern': f'{f["unit"]}[{any_case}]@a count by a.{f["field"]}'})
    return out
