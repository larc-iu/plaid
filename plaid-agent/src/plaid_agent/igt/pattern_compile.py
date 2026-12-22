"""A parsed search pattern and a project to core queries.

A port of plaid-igt's ``src/search/compile.js``, with the parts of
``formQueries.js`` and ``target.js`` it stands on. compile.js says how each
part of a pattern is written and why. The functions stand in the order they
have there, under the same names in snake case, and the variables of a query
are numbered in the same order, so the queries compare whole
(``tests/test_search_pattern_mirror.py``).

Left out is what only the app asks of a plan: the hits themselves, what their
brackets show, and the plan for a change (Bulk Edit). The assistant counts a
pattern for a person, and the Search tab lists the hits.
"""

import json
import unicodedata
from typing import Any, Callable, Dict, List, Optional

from plaid_client.workflows.igt.glossing import ZERO_MORPH
from plaid_client.workflows.igt.punctuation_classes import LETTER_SYMBOLS

from .pattern_syntax import (BUILT_IN_FIELDS, PROV_KEY, check_entries, code, each_of, error_at, field_name,
                             is_choice, list_of, parse, units_of, value_spec)

CONFIRMED_KEY = 'provConfirmed'
CONTRIBUTED = 'contributed'

#: The most rows and groups core answers with.
ROW_CAP = 100000
#: The most ways a pattern's alternatives and repetitions may combine, when
#: the server does not say (GET /info query-branches).
BRANCH_CAP = 128
#: What one query may hold: clauses in all, tables in one join, and conditions
#: one after another.
CLAUSE_CAP = 3500
TABLE_CAP = 40
CHAIN_CAP = 400

#: Any value that is filled in.
FILLED = {'regex': '.'}


# --- the project (target.js, igtConfig.js) -----------------------------------

def word_value_spec(cfg: Optional[Dict[str, Any]]) -> Optional[Dict[str, str]]:
    """The query value a word's surface has and an ignored token's has not, or
    None: igtConfig.js's ``wordValueSpec``."""
    def cp(c):
        return '\\x{' + format(ord(c), 'x') + '}'
    kind = (cfg or {}).get('type')
    if kind == 'unicodePunctuation':
        letters = [c for c in [ZERO_MORPH, *(cfg.get('whitelist') or [])] if len(c) == 1]
        symbols = ''.join(f'{cp(chr(a))}-{cp(chr(b))}' for a, b in LETTER_SYMBOLS)
        return {'regex': '[^\\p{P}\\p{S}]|[\\p{IsExtended_Pictographic}' + symbols + ''.join(map(cp, letters)) + ']'}
    if kind == 'blacklist' and cfg.get('blacklist'):
        listed = '|'.join(''.join(map(cp, w)) for w in cfg['blacklist'])
        return {'regex': f'^(?!(?:{listed})\\z)'}
    return None


def search_target(project) -> Dict[str, Any]:
    """The project (:class:`.project.IgtProject`) as a pattern sees it, with
    target.js's keys: a field goes by its layer's own name, as the Search tab
    shows it."""
    def fields(scope):
        return [{'id': f.layer_id, 'name': f.base_name} for f in project.fields.values() if f.scope == scope]
    return {
        'projectId': project.id,
        'layers': {'s': project.sentence_layer_id, 'w': project.word_layer_id, 'm': project.morpheme_layer_id},
        'fields': {'s': fields('Sentence'), 'w': fields('Word'), 'm': fields('Morpheme')},
        'wordValue': word_value_spec(project.ignored_cfg),
        'lexicon': bool(project.vocabs),
        'documentFields': list(project.document_metadata),
    }


def field_list(target: Dict[str, Any], unit: str) -> List[str]:
    """The unit's fields as a pattern writes them."""
    built_in = [] if unit == 's' else ['form'] + (['entry'] if target['lexicon'] else [])
    return built_in + [field_name(f['name']) for f in target['fields'][unit]]


# --- forms (formQueries.js) --------------------------------------------------

def metadata_spec(spec):
    """A value under ``metadata``: a bare string beginning with "?" reads there
    as a variable, so an exact string is written as a literal."""
    return {'literal': spec} if isinstance(spec, str) else spec


def formless_alone(layer: str, spec, doc, token: str, prefix: str) -> List[list]:
    """A stored morpheme with no form of its own shows its word's surface when
    it is alone in its word, so a form is matched by that surface."""
    def at(v, **extra):
        return ['token', v, {'layer': layer, 'doc': doc, 'begin': {'var': f'{prefix}b'},
                             'end': {'var': f'{prefix}e'}, **extra}]
    return [
        at(token, value=spec),
        ['not', ['token', token, {'metadata': {'form': FILLED}}]],
        ['not', at(f'{prefix}a'), at(f'{prefix}z'), ['precedes', f'{prefix}a', f'{prefix}z']],
    ]


# --- the plan ----------------------------------------------------------------

class Plan:
    """What compile.js's plan says of the counts. ``kind`` is 'hits', 'count'
    or 'values', ``results`` the result variables, ``units`` the units they
    are of. A query is ``{where, return, limit}``: the project's scope is the
    caller's to add."""

    def __init__(self, kind: str, results: List[str], units: List[str], where: List[list],
                 sentences: Optional[Dict[str, Any]], values: Optional[Dict[str, Any]]):
        self.kind = kind
        self.results = results
        self.units = units
        self.where = where
        #: One row [sentences], or None when a result is a sentence.
        self.sentences = sentences
        #: For ``count by``: {queries, keys, distinct}. A query answers rows
        #: [...key columns, results], or, when ``distinct`` is set,
        #: [...key columns, ...result ids], to count here.
        self.values = values

    @property
    def by_doc(self) -> Dict[str, Any]:
        """Rows [document id, results]."""
        return {'where': self.where, 'return': {'group': [f'{self.results[0]}.doc'],
                                                'aggregates': [['count', *self.results]]}, 'limit': ROW_CAP}


def _same_text(a: str, b: str) -> bool:
    return unicodedata.normalize('NFC', a) == unicodedata.normalize('NFC', b)


def _fold(s: str) -> str:
    return unicodedata.normalize('NFC', s).lower()


def _not(*clauses) -> list:
    return ['not', *clauses]


def _some(*alts) -> list:
    """"There is one" of any of these alternatives, each a list of clauses."""
    return _not(*[_not(*c) for c in alts])


def _flat(lists) -> list:
    return [x for each in lists for x in each]


LOOSE = 'loose'
ANY = 'any'
NOTHING: Dict[str, Any] = {'nodes': [], 'slots': [], 'trail': None}
UNIT_WORDS = {'s': ('sentence', 'sentences'), 'w': ('word', 'words'), 'm': ('morpheme', 'morphemes')}
BINDS = ('token', 'span', 'vocab', 'link', 'document')


def compile_search(src: str, target: Dict[str, Any], limits: Optional[Dict[str, Any]] = None) -> Plan:
    """Compile ``src`` for a project (:func:`search_target`). ``limits`` is the
    server's (``client.server.limits()``). Raises a
    :class:`~.pattern_syntax.SearchPatternError`."""
    tree = parse(src)
    branch_cap = (limits or {}).get('query_branches') or BRANCH_CAP
    depth_cap = (limits or {}).get('query_clause_depth')
    layers = target['layers']

    def fail(at, message):
        raise error_at(src, at, message)

    counter = 0

    def fresh(letter: str) -> str:
        nonlocal counter
        counter += 1
        return f'?{letter}{counter}'

    # ---- the project's part: units and fields ----

    def layer_of(it):
        return layers[it['unit']] or fail(it['at'], f'This project has no {UNIT_WORDS[it["unit"]][1]}')

    # Whether the project ignores tokens of the item's layer, and the clause
    # that `v` is none of them.
    def ignores(it) -> bool:
        return it['unit'] == 'w' and bool(target['wordValue'])

    def is_word(v):
        return ['token', v, {'value': target['wordValue']}]

    # One of the fields by the name typed: the one spelled so, else the one
    # spelled so but for case. Two that fit equally is `many`.
    def by_name(fields, name):
        exact = [f for f in fields if _same_text(f['name'], name)]
        found = exact or [f for f in fields if _fold(f['name']) == _fold(name)]
        return (found[0] if len(found) == 1 else None), len(found) > 1

    def many_named(f, names):
        fail(f['at'], f'More than one field is named {code(f["name"])}. The fields here are '
             + list_of([code(n) for n in names]))

    def resolve_field(f, unit) -> Dict[str, Any]:
        bare = None if f['quoted'] else f['name'].lower()
        if unit != 's' and bare in BUILT_IN_FIELDS:
            if bare == 'entry' and not target['lexicon']:
                fail(f['at'], 'This project has no lexicon')
            return {'kind': bare}
        field, many = by_name(target['fields'][unit], f['name'])
        if field:
            return {'kind': 'span', **field}
        names = field_list(target, unit)
        if many:
            many_named(f, names)
        if not names:
            fail(f['at'], 'A sentence has no fields in this project')
        one = UNIT_WORDS[unit][0]
        fail(f['at'], f'A {one} has no field {code(f["name"])}. The fields of a {one} are '
             + list_of([code(n) for n in names]))

    def document_field(f) -> str:
        fields = [{'name': n} for n in target['documentFields']]
        field, many = by_name(fields, f['name'])
        if field:
            return field['name']
        names = [field_name(x['name']) for x in fields]
        if many:
            many_named(f, names)
        if not names:
            fail(f['at'], 'Documents have no fields in this project')
        fail(f['at'], f'Documents have no field {code(f["name"])}. The document fields are '
             + list_of([code(n) for n in names]))

    for_reading = check_entries(tree, target.get('entries'), resolve_field, fail)

    # ---- conditions ----

    def formless(v, spec):
        doc = {'var': fresh('d')}
        return formless_alone(layers['m'], spec, doc, v, fresh('f'))

    def has_form(v, spec):
        return ['token', v, {'metadata': {'form': metadata_spec(spec)}}]

    # The provenance of what `base` finds, `has(metadata)` a clause on the
    # entity that carries it, as the clients' provState reads it.
    def prov_clauses(state, base, has):
        marked = has({PROV_KEY: FILLED})
        confirmed = has({CONFIRMED_KEY: True})
        contributed = has({PROV_KEY: {'literal': CONTRIBUTED}})
        return base + {
            'human': [_not(marked)],
            'verified': [marked, confirmed],
            'contributed': [contributed, _not(confirmed)],
            # Any other `prov` reads as a machine's.
            'machine': [marked, _not(contributed), _not(confirmed)],
            'checked': [_not(marked, _not(confirmed))],
        }[state]

    def test_alternatives(c, v, unit) -> List[list]:
        """The alternatives, each a list of clauses, that make a test true of
        ``v``."""
        f = resolve_field(c['field'], unit)
        spec = value_spec(c['value']) if c['kind'] == 'test' else FILLED
        differs = c['kind'] == 'test' and c['op'] == '!='
        if f['kind'] == 'span':
            s = fresh('s')
            clauses = [['span', s, {'layer': f['id'], 'value': FILLED if differs else spec}], ['covers', s, v]]
            if c['kind'] == 'origin':
                return [prov_clauses(c['state'], clauses, lambda metadata: ['span', s, {'metadata': metadata}])]
            return [clauses + [_not(['span', s, {'value': spec}])] if differs else clauses]
        if f['kind'] == 'entry':
            if c['kind'] == 'origin':
                li, e = fresh('l'), fresh('e')
                base = [['vocab', e, {}], ['link', li, {}], ['link-item', li, e], ['link-token', li, v]]
                return [prov_clauses(c['state'], base, lambda metadata: ['link', li, {'metadata': metadata}])]

            def linked(constraint):
                e = fresh('e')
                return [['vocab', e, constraint], ['vocab-link', v, e]]

            def linked_to(item_id):
                li = fresh('l')
                return [['link', li, {'item': item_id}], ['link-token', li, v]]
            if c['kind'] == 'id':
                return [linked_to(c['id']) if c['op'] == '=' else linked({}) + [_not(*linked_to(c['id']))]]
            if differs:
                return [linked({}) + [_not(*linked({'form': spec}))]]
            return [linked({} if c['kind'] == 'filled' else {'form': spec})]

        def on_token(metadata):
            return ['token', v, {'metadata': metadata}]
        if unit == 'w':
            if c['kind'] == 'origin':
                return [prov_clauses(c['state'], [], on_token)]
            matches = ['token', v, {'value': spec}]
            return [[_not(matches) if differs else matches]]
        if c['kind'] == 'origin':
            return [prov_clauses(c['state'], [has_form(v, FILLED)], on_token),
                    prov_clauses(c['state'], formless(v, FILLED), on_token)]
        if differs:
            return [[has_form(v, FILLED), _not(has_form(v, spec))],
                    formless(v, FILLED) + [_not(['token', v, {'value': spec}])]]
        return [[has_form(v, spec)], formless(v, spec)]

    def is_exact(c, unit) -> bool:
        return c.get('op') == '=' and (c['kind'] == 'id' or (
            c['kind'] == 'test' and c['value'].get('text') is not None
            and resolve_field(c['field'], unit)['kind'] != 'form'))

    def on_word(c, unit) -> bool:
        return unit == 'w' and resolve_field(c['field'], unit)['kind'] == 'form'

    def tests(c) -> list:
        """The tests among several conditions that must all hold."""
        return [a for a in c['args'] if not any(a is r for r in for_reading)]

    def holds(c, v, unit, join=True) -> list:
        """Clauses that hold when a condition does."""
        if not c:
            return []
        if c['kind'] == 'and':
            return _flat(holds(a, v, unit, join) for a in tests(c))
        if c['kind'] == 'or':
            return [_not(*_flat(fails(a, v, unit) for a in c['args']))]
        if c['kind'] == 'not':
            return fails(c['arg'], v, unit)
        alts = test_alternatives(c, v, unit)
        # Joined: an exact value, and a word's own form, which binds nothing.
        if len(alts) == 1 and ((join and is_exact(c, unit)) or on_word(c, unit)):
            return alts[0]
        return [_some(*alts)]

    def fails(c, v, unit) -> list:
        """Clauses that hold when it does not."""
        if c['kind'] == 'not':
            return holds(c['arg'], v, unit)
        if c['kind'] == 'or':
            return _flat(fails(a, v, unit) for a in c['args'])
        if c['kind'] == 'and':
            return [_not(*_flat(holds(a, v, unit) for a in tests(c)))]
        return [_not(*alt) for alt in test_alternatives(c, v, unit)]

    # ---- sequences written out ----

    def too_many(at):
        fail(at, 'The alternatives and repetitions here combine in too many ways. Use fewer, or a smaller '
                 f'repetition such as {code("{1,3}")}')

    def join(a, b):
        return LOOSE if a == LOOSE or b == LOOSE else b if a is None else a

    def after(link, f):
        if not link:
            return f
        if not f['nodes']:
            return {**f, 'trail': join(link, f['trail'])}
        head, *rest = f['nodes']
        return {**f, 'nodes': [{**head, 'link': join(link, head['link'])}, *rest]}

    def append(a, f):
        if not f['nodes']:
            return {**a, 'trail': join(a['trail'], f['trail'])}
        return {'nodes': a['nodes'] + after(a['trail'], f)['nodes'],
                'slots': a['slots'] + [i + len(a['nodes']) for i in f['slots']], 'trail': f['trail']}

    def combine(lists, at):
        """Every combination of one fragment from each list, joined end to end."""
        acc = [NOTHING]
        for each in lists:
            if len(acc) * len(each) > branch_cap:
                too_many(at)
            acc = [append(a, f) for a in acc for f in each]
        return acc

    # An item repeated without end is a run: no token between the two ends
    # that is not one of these.
    def run_of(each):
        return ANY if any(not x['cond'] and not x['parts'] for x in each) else each

    def ways_of(it, least, most) -> List[Dict[str, Any]]:
        """The ways an item can be matched. A fragment has ``nodes`` ({it,
        copy, link}), ``slots`` (the indexes of the nodes always there, one
        list as long in every way), and ``trail``, a link left over at its
        end."""
        if it['kind'] == 'unit':
            one = [{'nodes': [{'it': it, 'copy': 0, 'link': None}], 'slots': [0], 'trail': None}]
        else:
            ways = _flat(ways_of_seq(a) for a in it['alts'])
            width = max(len(w['slots']) for w in ways)
            # An alternative of fewer items stands in the missing ones with its last.
            one = [{**w, 'slots': _padded(w['slots'], width)} for w in ways]

        def copies(n):
            return combine([[{**f, 'nodes': [{**node, 'copy': node['copy'] or k} for node in f['nodes']],
                              'slots': f['slots'] if k < least else []} for f in one] for k in range(n)], it['at'])
        each = each_of(it) if most is None else None
        out = []
        if each:
            # None at all, or the least number and a run after the last of them.
            if not least:
                out.append(NOTHING)
            out += [{**f, 'trail': run_of(each)} for f in copies(least or 1)]
        else:
            for n in range(least, most + 1):
                out += copies(n)
                if len(out) > branch_cap:
                    too_many(it['at'])
        return [after(LOOSE if it['loose'] else None, f) for f in out]

    def ways_of_seq(seq, whole=False, condition=False):
        """``whole`` when nothing stands around this sequence. A repetition at
        its end is then held to its least, and an item that may be absent at
        either end says nothing, unless ^ or $ ties it down. In a condition,
        where only its being there counts, so is a repetition at its start."""
        items = [it for it in seq['items'] if it['kind'] in ('unit', 'group')]
        first = seq['items'][0]['kind'] == 'first'
        last = seq['items'][-1]['kind'] == 'last'
        quant = [(it['quant']['min'], it['quant']['max']) if it['quant'] else (1, 1) for it in items]

        def trim(order, every):
            for i in order:
                if every or not quant[i][0]:
                    quant[i] = (quant[i][0], quant[i][0])
                if quant[i][0]:
                    break
        order = list(range(len(items)))
        if whole and not first:
            trim(order, condition)
        if whole and not last:
            trim(order[::-1], True)
        return [{**f, 'first': first, 'last': last}
                for f in combine([ways_of(it, *quant[i]) for i, it in enumerate(items)], seq['at'])]

    def ways_of_part(seq, condition=False):
        """A lone group holds its alternatives' own ^ and $."""
        if is_choice(seq):
            return _flat(ways_of_part(a, condition) for a in seq['items'][0]['alts'])
        return ways_of_seq(seq, whole=True, condition=condition)

    # ---- names that are used ----

    output_keys = (tree['output'] or {}).get('keys', [])
    used = list(dict.fromkeys(r['name'] for r in [
        *_flat([w['left'], w['right']] for w in tree['where'] if w['kind'] == 'compare'),
        *(k for k in output_keys if not k.get('doc'))]))

    def uses_name(seq) -> bool:
        return any((it['name'] in used or any(uses_name(p) for p in it['parts'] or [])) if it['kind'] == 'unit'
                   else it['kind'] == 'group' and any(uses_name(a) for a in it['alts']) for it in seq['items'])

    # ---- clauses of a sequence ----

    def none_but(it, each, where: Callable[[str], list]):
        """No unit like ``it`` that is not one of ``each``, held between by the
        clauses ``where(y)``."""
        y = fresh('y')
        return _not(['token', y, {'layer': layer_of(it)}], *where(y),
                    *[_not(*holds(x['cond'], y, x['unit'], False), *body_conditions(x, y)) for x in each],
                    *([_some([is_word(y)])] if ignores(it) else []))

    def in_one_word(tokens):
        """That tokens are of one word, which all of a word's morphemes extend
        over."""
        begin, end = {'var': fresh('b')}, {'var': fresh('e')}
        return [['token', v, {'begin': begin, 'end': end}] for v in tokens]

    def held_in_words(way, vars_, container):
        """That the morphemes of a way are, but for those with ``..`` between,
        and with them a run that goes on to the end of the container."""
        held = []
        for i, node in enumerate(way['nodes']):
            if node['it']['unit'] != 'm':
                continue
            if not i or node['link'] == LOOSE:
                held.append([])
            held[-1].append(vars_[i])
        out = _flat(in_one_word(run) for run in held if len(run) > 1)
        if container and way['last'] and held and way['trail'] and way['trail'] != LOOSE:
            y = fresh('y')
            out.append(_not(['token', y, {'layer': layers['m']}], ['within', y, container],
                            ['precedes*', vars_[-1], y], _not(*in_one_word([vars_[-1], y]))))
        return out

    def placed(way, vars_, container, of):
        """How a way's nodes sit in their container and in order, and that its
        words are words. ``of`` is the container's unit."""
        out = []
        nodes = way['nodes']
        around = container or (layers['s'] and '?S')
        for i, node in enumerate(nodes):
            it, link = node['it'], node['link']
            if container:
                is_first = way['first'] and i == 0 and not link
                is_last = way['last'] and i == len(nodes) - 1 and not way['trail']
                if (not is_first and not is_last) or ignores(it):
                    out.append(['within', vars_[i], container])

                def end(at, order):
                    if ignores(it):
                        return none_but(it, [], lambda y: [['within', y, container], order(y)])
                    return [at, vars_[i], container]
                if is_first:
                    out.append(end('first-in', lambda y: ['precedes*', y, vars_[i]]))
                if is_last:
                    out.append(end('last-in', lambda y: ['precedes*', vars_[i], y]))
            if not i:
                continue
            direct = not link and not ignores(it)
            out.append(['precedes' if direct else 'precedes*', vars_[i - 1], vars_[i]])
            if not direct and link not in (LOOSE, ANY):
                out.append(none_but(it, link or [], lambda y: [
                    *([['within', y, around]] if ignores(it) and around else []),
                    ['precedes*', vars_[i - 1], y], ['precedes*', y, vars_[i]]]))
        if of != 'w':
            out += held_in_words(way, vars_, container)
        if container and way['last'] and way['trail'] and way['trail'] not in (LOOSE, ANY):
            out.append(none_but(way['trail'][0], way['trail'], lambda y: [
                ['precedes*', vars_[-1], y], ['within', y, container]]))
        for i, node in enumerate(nodes):
            if ignores(node['it']):
                out.append(_some([is_word(vars_[i])]))
        return out

    def condition_ways(seq, container, of):
        """A part as conditions: one list of clauses for each way it can be
        there."""
        out = []
        for way in ways_of_part(seq, True):
            nodes = way['nodes']
            vars_ = [fresh('x') for _ in nodes]
            clauses = []
            for i, node in enumerate(nodes):
                it = node['it']
                clauses += [['token', vars_[i], {'layer': layer_of(it)}],
                            *holds(it['cond'], vars_[i], it['unit'], len(nodes) == 1),
                            *body_conditions(it, vars_[i])]
            out.append(clauses + placed(way, vars_, container, of))
        return out

    def part_condition(part, container, of):
        if part['items'][0].get('absent'):
            present = {**part, 'items': [{**part['items'][0], 'absent': False}]}
            return [_not(*c) for c in condition_ways(present, container, of)]
        return [_some(*condition_ways(part, container, of))]

    def body_conditions(it, v, parts=None):
        return _flat(part_condition(p, v, it['unit']) for p in (it['parts'] if parts is None else parts) or [])

    def joined_ways(ways, container, var_of, of=None):
        """A sequence joined: one alternative for each way, {clauses, names,
        tokens, vars, way}. ``var_of(i, way, node)`` names a node's variable."""
        out = []
        for way in ways:
            nodes = way['nodes']
            vars_ = [var_of(i, way, node) for i, node in enumerate(nodes)]
            alts = [{'clauses': [], 'names': {}, 'vars': vars_, 'way': way,
                     'tokens': [{'v': vars_[i], 'unit': node['it']['unit']} for i, node in enumerate(nodes)]}]
            for i, node in enumerate(nodes):
                it, v = node['it'], vars_[i]
                parts = it['parts'] or []
                own = [['token', v, {'layer': layer_of(it)}],
                       *holds(it['cond'], v, it['unit'], not container and len(nodes) == 1),
                       *body_conditions(it, v, [p for p in parts if not uses_name(p)])]
                name = {it['name']: {'v': v, 'unit': it['unit']}} if it['name'] and node['copy'] == 0 else {}
                alts = [{**a, 'clauses': a['clauses'] + own, 'names': {**a['names'], **name}} for a in alts]
                for p in parts:
                    if not uses_name(p):
                        continue
                    inner = joined_ways(ways_of_part(p), v, lambda _i, _w, n: (
                        f'?n{used.index(n["it"]["name"]) + 1}' if n['copy'] == 0 and n['it']['name'] in used
                        else fresh('x')), it['unit'])
                    if len(alts) * len(inner) > branch_cap:
                        too_many(p['at'])
                    alts = [{**a, 'clauses': a['clauses'] + b['clauses'], 'names': {**a['names'], **b['names']},
                             'tokens': a['tokens'] + b['tokens']} for a in alts for b in inner]
            place = placed(way, vars_, container, of)
            out += [{**a, 'clauses': a['clauses'] + place} for a in alts]
        return out

    # ---- the top level ----

    ways = ways_of_part(tree['seq'])
    if len(ways) > branch_cap:
        too_many(tree['seq']['at'])
    width = max(len(w['slots']) for w in ways)
    ways = [{**w, 'slots': _padded(w['slots'], width)} for w in ways]
    results = [f'?r{i + 1}' for i in range(width)]
    units = units_of(tree['seq'])
    of_sentences = units[0] == 's'
    sentence = results[0] if of_sentences else '?S'

    def result_var(i, way, _node):
        return results[way['slots'].index(i)] if i in way['slots'] else fresh('x')

    def top(a):
        # A result variable with no item of its own is the item it stands in with.
        stand_ins = []
        for k, node in enumerate(a['way']['slots']):
            if a['vars'][node] != results[k]:
                stand_ins += [['token', results[k], {'layer': layer_of(a['way']['nodes'][node]['it'])}],
                              ['=', results[k], a['vars'][node]]]
        clauses = a['clauses'] + stand_ins
        in_sentence = not of_sentences and len(a['tokens']) > 1 and layers['s']
        if in_sentence:
            clauses = clauses + [['token', sentence, {'layer': layers['s']}]]
        if in_sentence or of_sentences:
            direct = {c[1] for c in clauses if c[0] not in ('token', 'not', 'or') and c[2] == sentence}
            clauses = clauses + [['within', t['v'], sentence] for t in a['tokens']
                                 if t['v'] != sentence and t['v'] not in direct]
        return {**a, 'clauses': clauses, 'stand_ins': stand_ins}
    alternatives = [top(a) for a in joined_ways(ways, None, result_var)]

    def readings(r, names, label=None):
        """The ways a field of a named item can be read: {clauses, path,
        entity}."""
        v, unit = names[r['name']]['v'], names[r['name']]['unit']
        f = resolve_field(r['field'], unit)
        if f['kind'] == 'span':
            s = label or fresh('s')
            return [{'clauses': [['span', s, {'layer': f['id'], 'value': FILLED}], ['covers', s, v]],
                     'path': f'{s}.value'}]
        if f['kind'] == 'entry':
            e = label or fresh('e')
            return [{'clauses': [['vocab', e, {}], ['vocab-link', v, e]], 'path': f'{e}.form', 'entity': e}]
        if unit == 'w':
            return [{'clauses': [], 'path': f'{v}.value'}]
        return [{'clauses': [has_form(v, FILLED)], 'path': f'{v}.metadata.form'},
                {'clauses': formless(v, FILLED), 'path': f'{v}.value'}]

    def widen(alts, choices_of, at):
        out = [{**a, 'clauses': a['clauses'] + c['clauses'], 'paths': a.get('paths', []) + c.get('paths', [])}
               for a in alts for c in choices_of(a)]
        if len(out) > branch_cap:
            too_many(at)
        return out

    everywhere: List[list] = []
    for w in tree['where']:
        if w['kind'] == 'compare':
            def compared(a):
                # The right side is read again beside each reading of the left.
                return [{'clauses': [*le['clauses'], *ri['clauses'], [w['op'], le['path'], ri['path']]]}
                        for le in readings(w['left'], a['names']) for ri in readings(w['right'], a['names'])]
            alternatives = widen(alternatives, compared, w['at'])
            continue
        spec = value_spec(w['value'])
        name = document_field(w['field']) if w['field'] else None

        def constraint(value):
            return {'metadata': {name: metadata_spec(value)}} if name else {'name': value}
        if w['op'] == '=':
            everywhere.append(['document', '?D', constraint(spec)])
        else:
            everywhere += [['document', '?D', constraint(FILLED)], _not(['document', '?D', constraint(spec)])]

    # ---- queries ----

    def either(lists):
        return lists[0] if len(lists) == 1 else [['or', *lists]]

    def check_size(clauses, at):
        m = _measure(clauses)
        if m['chain'] > CHAIN_CAP or m['clauses'] > CLAUSE_CAP or m['tables'] > TABLE_CAP:
            fail(at, 'This pattern is too large to run. Use fewer units, conditions and repetitions')
        if depth_cap is not None and m['depth'] > depth_cap:
            fail(at, 'The conditions here are nested too deep')

    def document_of(v):
        return [['document', '?D', {}], ['=', f'{v}.doc', '?D']]

    # The documents a result, or its sentence, is kept to.
    def kept(v):
        return [*document_of(v), *everywhere] if everywhere else []

    where = [*either([a['clauses'] for a in alternatives]), *kept(results[0])]
    count = ['count', *results]

    # What makes `?S` a sentence with a result in it. Core takes no comparison
    # of two fields under a negation, so a pattern with one is joined.
    def sentence_clauses(a):
        own = [c for c in a['clauses'] if not any(c is x for x in a['stand_ins'])]
        held = ['within', results[0], '?S']
        return own if held in own else own + [held]
    in_sentence = [sentence_clauses(a) for a in alternatives]
    compares = any(w['kind'] == 'compare' for w in tree['where'])
    sentences_where = [['token', '?S', {'layer': layers['s']}],
                       *(either(in_sentence) if compares else [_some(*in_sentence)]), *kept('?S')]
    check_size(where, tree['seq']['at'])
    if not of_sentences:
        check_size(sentences_where, tree['seq']['at'])
    # The fields a result's brackets name are read here in compile.js, for the
    # hits' columns. Every one of them was resolved for its clauses above.

    def values():
        alts = alternatives
        for i, k in enumerate(output_keys):
            def read(a):
                if k.get('doc'):
                    return [{'clauses': [], 'paths': [['?D', '?D.name']]}]
                return [{'clauses': r['clauses'], 'paths': [[r.get('entity') or r['path']]]}
                        for r in readings(k, a['names'], f'?k{i + 1}')]
            alts = widen(alts, read, k['at'])
        by_signature: Dict[str, list] = {}
        for a in alts:
            by_signature.setdefault(json.dumps(a['paths']), []).append(a)
        # One result can have one value by two readings (a morpheme's own form
        # and another's surface) unless each key's item is one of the results.
        fixed = all(k.get('doc') or (len({a['names'][k['name']]['v'] for a in alternatives}) == 1
                                     and alternatives[0]['names'][k['name']]['v'] in results) for k in output_keys)
        distinct = len(by_signature) > 1 and not fixed
        needs_document = any(k.get('doc') for k in output_keys)
        held = kept(results[0])
        queries = []
        for group in by_signature.values():
            clauses = [*either([a['clauses'] for a in group]), *held,
                       *(document_of(results[0]) if needs_document and not everywhere else [])]
            check_size(clauses, output_keys[0]['at'])
            queries.append({'where': clauses, 'limit': ROW_CAP,
                            'return': {'group': [*_flat(group[0]['paths']), *(results if distinct else [])],
                                       'aggregates': [count]}})

        def key(k):
            if k.get('doc'):
                return {'kind': 'doc', 'label': 'doc'}
            f = k['field']
            return {'kind': resolve_field(f, alternatives[0]['names'][k['name']]['unit'])['kind'],
                    'label': f'{k["name"]}.' + (f'`{f["name"]}`' if f['quoted'] else f['name'])}
        return {'keys': [key(k) for k in output_keys], 'distinct': distinct, 'queries': queries}

    return Plan(
        kind='hits' if not tree['output'] else 'values' if output_keys else 'count',
        results=results, units=units, where=where,
        sentences=None if of_sentences or not layers['s'] else {
            'where': sentences_where, 'return': {'group': [], 'aggregates': [['count', '?S']]}},
        values=values() if output_keys else None)


def _padded(slots: List[int], width: int) -> List[int]:
    return slots + slots[-1:] * (width - len(slots))


def _measure(clauses: List[list]) -> Dict[str, int]:
    """What a list of clauses comes to: ``depth``, how deep it nests, and the
    three CAPs. A ``not`` or an ``or`` holds lists of its own."""
    held = _flat([_measure(c[1:])] if c[0] == 'not' else [_measure(x) for x in c[1:]] if c[0] == 'or' else []
                 for c in clauses)

    def most(key):
        return max([0, *(m[key] for m in held)])
    # A test of a token's surface takes its text as well.
    bound = set()
    for c in clauses:
        if c[0] in BINDS:
            bound.add(c[1])
            if c[0] == 'token' and c[2].get('value'):
                bound.add(f'{c[1]} text')
    tables = len(bound) + sum({'covers': 1, 'vocab-link': 2, 'link-token': 1}.get(c[0], 0) for c in clauses)
    return {
        'depth': 1 + most('depth') if held else 0,
        'clauses': len(clauses) + sum(m['clauses'] for m in held),
        'tables': max(tables, most('tables')),
        'chain': (10 + most('chain') if held else 0) + sum(3 if c[0] in BINDS else 2 for c in clauses),
    }
