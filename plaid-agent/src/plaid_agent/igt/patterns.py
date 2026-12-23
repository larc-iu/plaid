"""Writing a search for a person: the ``search_pattern`` tool.

Asked for a search the person can see or run ("write me a search for verbs
with no mood suffix"), the model writes a pattern in the language of the app's
Search tab. ``check`` reads it and counts what it finds, for the model.
``show`` does the same and puts the pattern on the reply as a SEARCH CARD
(``ws.search_cards``, carried as the reply's ``searches``): the pattern as
text to copy, how many hits it had, and a link that runs it in the Search tab.
The card is drawn from the record, so a pattern that does not read, or names a
field the project lacks, never gets one.

How the assistant searches for its own reading is its other tools' business.
The language is read by :mod:`.pattern_syntax` and :mod:`.pattern_compile`,
and its manual is the user guide's own two sections on it.
"""

import json
import unicodedata
from typing import Any, Dict, List, Optional

from ..core.limits import QUERY_SECONDS
from ..core.tools import ToolError, is_query_timeout, truncate
from .guide import guide_source, parse, sections_called
from .pattern_compile import UNIT_WORDS, Plan, compile_search, field_list, search_target
from .pattern_syntax import (SearchPatternError, code, entry_ids_in, entry_tests, field_name, letter_cases,
                             list_of, quote)

#: The most searches one reply carries.
MAX_CARDS = 5
#: Rows of a ``count by`` and documents of a search named to the model.
ROWS_SAID = 10
#: Other letter cases of one value named to the model.
CASES_SAID = 3

_HOW = '''search_pattern writes a search for the user: a pattern in the language of the app's Search tab. Use it when \
they ask for a search they can see or run. To find something out yourself, use whatever tool answers it.
- action "check", with pattern: whether the pattern reads and its fields exist here, and how many hits it has. The \
user is shown nothing.
- action "show", with pattern: the same, and puts the pattern on your reply as a card, with its number of hits and a \
link that runs it in the Search tab. Check a pattern you are unsure of before you show it: a card shown stays on the \
reply. At most {cards} a reply.
To search for one entry of several spelled alike, name it by its id: entry="ka" & entry.id="...". A search that \
ends count by a.entry, checked, says how each such entry is written. The id alone decides, and the text directly \
before it is for the user to read.
The count is of what the pattern finds: sentences, words, morphemes, or pairs of them. m[] .. m[] finds every pair, \
so one sentence can hold several. Where the user asks for sentences, wrap the units in s{{ }}, which finds each \
sentence once.
In the reply, say in plain words what the search finds and how many hits it has. Do not write the pattern out there: \
the card shows it.
When you answered a question with other tools and the user asks for the search, show a pattern for it, and where its \
number of hits is not the number you gave, say so and why.'''


def _help(ws) -> str:
    target = search_target(ws.project)
    fields = [f'  {unit} ({word}): {", ".join(names) or "no fields"}'
              for unit, word in (('s', 'sentence'), ('w', 'word'), ('m', 'morpheme'))
              for names in [field_list(target, unit)] if unit != 'm' or ws.project.morphemes_shown]
    if not ws.project.morphemes_shown:
        fields.append('  This project does not use morphemes: write no m.')
    documents = ', '.join(field_name(n) for n in target['documentFields'])
    if documents:
        fields.append(f'  document fields, after where doc. : {documents}')
    return '\n'.join([_HOW.format(cards=MAX_CARDS), '', "THIS PROJECT'S FIELDS, as a pattern writes them:", *fields, '',
                      'THE LANGUAGE, from the user guide:', '',
                      *[s.text() for s in sections_called(parse(guide_source()), 'Search patterns')]])


def _refusal(e: SearchPatternError) -> str:
    caret = ' ' * (e.col - 1) + '^'
    return f'Line {e.line}, column {e.col}: {e.message}\n  {e.source_line}\n  {caret}'


def _run(ws, query: Dict[str, Any]) -> Dict[str, Any]:
    try:
        return ws.corpus.run(query)
    except ToolError as e:
        if is_query_timeout(e.__context__):
            raise ToolError(f'The server gave up on this pattern after {QUERY_SECONDS} s, as it would in the Search '
                            'tab. Narrow it: a condition on each unit, or fewer of them.', kind=e.kind) from None
        raise


def _sentences(ws, plan: Plan) -> int:
    """How many sentences the results are in."""
    rows = _run(ws, plan.sentences).get('results') or []
    return rows[0][0] if rows else 0


def _count(ws, plan: Plan) -> Dict[str, Any]:
    """What run.js's ``countResults`` answers: the hits by document, and the
    sentences they are in (None when they are sentences)."""
    by_doc = [(d, n) for d, n in _run(ws, plan.by_doc).get('results') or []]
    found = {'hits': sum(n for _, n in by_doc), 'documents': len(by_doc)}
    if plan.sentences:
        found['sentences'] = _sentences(ws, plan)
    return {**found, 'by_doc': sorted(by_doc, key=lambda r: -r[1])}


def _count_by_keys(ws, plan: Plan) -> List[Dict[str, Any]]:
    """What run.js's ``countByKeys`` answers: ``{cells, n}`` a row, the most
    frequent first. A document key takes two cells, its id and its name."""
    values = plan.values
    width = sum(2 if k['kind'] == 'doc' else 1 for k in values['keys'])
    rows: Dict[str, Dict[str, Any]] = {}
    for query in values['queries']:
        for row in _run(ws, query).get('results') or []:
            r = rows.setdefault(json.dumps(row[:width]), {'cells': row[:width], 'n': 0, 'seen': set()})
            if values['distinct']:
                r['seen'].add(tuple(row[width:-1]))
            else:
                r['n'] += row[-1]
    out = [{'cells': r['cells'], 'n': len(r['seen']) if values['distinct'] else r['n']} for r in rows.values()]
    return sorted(out, key=lambda r: -r['n'])


def _entries_named(ws, text: str) -> List[Dict[str, Any]]:
    """The entries a pattern names by id that are in the project's lexicons:
    compilePattern.js's ``namedEntries``."""
    ids = set(entry_ids_in(text))
    return [{'id': it['id']} for v in (ws.project.vocabs if ids else []) for it in ws.lexicon(v) if it['id'] in ids]


def _entries_said(ws, entries: List[Dict[str, Any]]) -> str:
    """The entries a pattern names by id as they go by now, which the spellings
    written beside the ids need not say."""
    labels = [f'{quote(e["id"])} is {ws.view_of_item(e["id"]).label(e["id"])}' for e in entries]
    return f' The entry with id {", ".join(labels)}.' if labels else ''


def _homonyms(ws) -> set:
    """The ids of the entries another entry of the project is spelled like."""
    alike: Dict[str, List[str]] = {}
    for v in ws.project.vocabs:
        for it in ws.lexicon(v):
            alike.setdefault(unicodedata.normalize('NFC', it.get('form') or ''), []).append(it['id'])
    return {i for ids in alike.values() if len(ids) > 1 for i in ids}


def _row_said(ws, homonyms: set, keys: List[Dict[str, str]], cells: List[Any]) -> str:
    left = list(cells)
    said = []
    for k in keys:
        value = left.pop(0)
        if k['kind'] == 'doc':
            value = left.pop(0)
        elif k['kind'] == 'entry':
            item_id, view = value, ws.view_of_item(value, removed=True)
            value = view.label(item_id) if view else item_id
            if item_id in homonyms:
                value += f' ({entry_tests(view.tree.by_id[item_id].get("form") or "", item_id)})'
        said.append(str(value))
    return ' + '.join(said)


def _n(n: int, one: str) -> str:
    return f'{n:,} {one}{"" if n == 1 else "s"}'


def _unit(plan: Plan, n: int) -> str:
    """What one result of the pattern is, or ``n`` of them: "words", "pairs
    of morphemes", "sets of 2 to 3 words"."""
    many = list_of([UNIT_WORDS[u][1] for u in plan.units], 'or')
    size = len(plan.results)
    if size == 1:
        return list_of([UNIT_WORDS[u][0] for u in plan.units], 'or') if n == 1 else many
    if plan.least == size == 2:
        return f'pair{"" if n == 1 else "s"} of {many}'
    return f'set{"" if n == 1 else "s"} of {size if plan.least == size else f"{plan.least} to {size}"} {many}'


def _counted(ws, plan: Plan):
    """``(card fields, what the model is told)`` of what the pattern finds."""
    if plan.kind == 'values':
        rows = _count_by_keys(ws, plan)
        total = sum(r['n'] for r in rows)
        ws.note_read(min(len(rows), ROWS_SAID), 'row', of=len(rows))
        said = f'{_n(len(rows), "distinct value")}, {_n(total, "occurrence")} ({_unit(plan, total)})'
        if plan.sentences:
            said += f' in {_n(_sentences(ws, plan), "sentence")}'
        if rows:
            entries = any(k['kind'] == 'entry' for k in plan.values['keys'])
            alike = _homonyms(ws) if entries else set()
            most = ', '.join(f'{_row_said(ws, alike, plan.values["keys"], r["cells"])} {r["n"]:,}' for r in rows[:ROWS_SAID])
            said += (': ' if len(rows) <= ROWS_SAID else '. The most frequent: ') + most
        return {'kind': 'values', 'values': len(rows), 'hits': total}, said + '.'
    found = _count(ws, plan)
    by_doc = found.pop('by_doc')
    ws.note_read(found['hits'], 'match')
    said = f'{_n(found["hits"], "hit")} ({_unit(plan, found["hits"])})'
    if 'sentences' in found:
        said += f' in {_n(found["sentences"], "sentence")}'
    said += f' in {_n(found["documents"], "document")}'
    if by_doc:
        names = ws.corpus.doc_names()
        said += (': ' if len(by_doc) <= ROWS_SAID else '. Those with most: ') + ', '.join(
            f'"{names.get(str(d), d)}" {n:,}' for d, n in by_doc[:ROWS_SAID])
    return {'kind': 'hits', **found}, said + '.'


def _cases_said(ws, text: str) -> str:
    """Which values the pattern looks for in their exact case that the project
    also has in another, with their counts: run.js's ``otherCases``. A fixed
    rule and one query a value, said whatever the pattern found."""
    said = []
    for case in letter_cases(text):
        try:
            rows = _count_by_keys(ws, compile_search(case['pattern'], search_target(ws.project)))
        except SearchPatternError:  # a text too long to be written as a regular expression
            continue
        except ToolError as e:
            if e.kind != 'too-large':
                raise
            said.append(' Other letter cases were not all counted: the server gave up.')
            break
        named = {unicodedata.normalize('NFC', t) for t in case['named']}
        others = [(str(r['cells'][0]), r['n']) for r in rows]
        others = [(v, n) for v, n in others if unicodedata.normalize('NFC', v) not in named]
        if not others:
            continue
        shown = [f'{quote(v)} {_n(n, "time")}' for v, n in others[:CASES_SAID]]
        if len(others) > CASES_SAID:
            shown.append(f'{len(others) - CASES_SAID} more')
        said.append(f' {case["field"]}={quote(case["text"])} matches its exact case only. This project also has '
                    f'{list_of(shown)}. For any case write {case["anyCase"]}.')
    return ''.join(said)


def count_card(ws, plan: Plan):
    """``(card fields, what the model is told)`` of what a read pattern finds."""
    ws.on_progress('Counting what the pattern finds…')
    return _counted(ws, plan)


def read_pattern(ws, text: str, refused: str = 'Nothing was planned.'):
    """``(plan, the entries it names by id)`` of a pattern, or the refusal of
    one that does not read here, which ends in ``refused``."""
    if any('\ud800' <= c <= '\udfff' for c in text):
        # Half of a pair, as a broken escape leaves it: no address can hold
        # it, and the page fails on writing the link.
        raise ToolError('The pattern holds half of a character without its other half. Write the whole character.',
                        kind='invalid-argument')
    try:
        limits = ws.client.server.limits()
    except Exception:  # noqa: BLE001 - the server then refuses what is past them
        limits = None
    try:
        entries = _entries_named(ws, text)
        return compile_search(text, {**search_target(ws.project), 'entries': entries}, limits), entries
    except SearchPatternError as e:
        raise ToolError(f'{_refusal(e)}\n{refused}', kind='query-refused') from None


def t_search_pattern(ws, action: str, pattern: Optional[str] = None) -> str:
    """Check a search pattern, or put it on the reply (see the module's
    note)."""
    act = action.strip().lower() if isinstance(action, str) else ''
    if act == 'help':
        return _help(ws)
    if act not in ('check', 'show'):
        raise ToolError('action is help, check or show. Call with action "help" first.', kind='invalid-argument')
    text = pattern.strip() if isinstance(pattern, str) else ''
    if not text:
        raise ToolError('Give the pattern, e.g. w[form="..."]. Action "help" has the language.',
                        kind='invalid-argument')
    plan, entries = read_pattern(ws, text, 'Nothing was shown to the user. Action "help" has the language and this '
                                 'project\'s fields.')
    home = ws.reach.home if ws.reach is not None else ws
    card = {'project': ws.project.id, 'pattern': text,
            **({} if home is ws else {'project_name': ws.project.name})}
    cards = [c for c in home.search_cards if (c['project'], c['pattern']) != (card['project'], text)]
    if act == 'show' and len(cards) >= MAX_CARDS:
        raise ToolError(f'This reply already shows {MAX_CARDS} searches. Offer the rest in your reply, for the user '
                        'to ask for.', kind='too-large')
    counted, said = count_card(ws, plan)
    if act == 'check' and plan.sentences and plan.kind != 'values':
        said += (f' The count is of {_unit(plan, 2)}: if the user asked for sentences, wrap the units in s{{ }}, which '
                 'finds each sentence once.')
    said += _entries_said(ws, entries) + _cases_said(ws, text)
    if act == 'check':
        return truncate(f'The pattern {code(text)} reads. {said}\nThe user has not seen it. Action "show" puts it on '
                        'your reply.')
    home.search_cards = cards + [{**card, **counted}]
    return truncate(f'On your reply as a card with a link that runs it in the Search tab: {code(text)}. {said}\n'
                    'Say in the reply what it finds and how many. The card shows the pattern, so do not write it out '
                    'there.')
