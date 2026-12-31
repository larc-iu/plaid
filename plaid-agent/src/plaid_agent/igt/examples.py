"""Example sentences made into a document, in bulk (tool ``make_examples``).

A text example is a sentence stored on a lexicon entry (``{text,
translation?}``). A real one is a sentence of a document with a word linked to
the entry (``{document, token}``). One plan op of kind ``make_examples`` makes
real examples out of many sentences: a new document of them, their
translations, a link from one word of each to its entry, and that word as the
entry's example. The sentences are the text examples of a lexicon's entries,
or the rows of an attached table.

The word is the first one spelled as the entry's form, or the one the model
names. Nothing fuzzier. A sentence with neither is left on its entry, or, from
a table, goes in the document without a link.

The first half plans (:func:`t_make_examples`), the second writes
(:func:`write_examples`, called by ``plan._execute``).
"""

import logging
from collections import Counter
from types import SimpleNamespace
from typing import Any, Dict, List, Optional, Tuple

import regex
from plaid_client import compose_text, metadata_ops
from plaid_client.workflows.igt.ignored import is_token_ignored
from plaid_client.workflows.igt.word_breaks import is_break_char, is_js_space

from ..core.args import whole
from ..core.bidi import plain_quote, qv
from ..core.files import FileGone
from ..core.opkind import ROW
from ..core.plan import PlanError, outcome_unknown
from ..core.tools import ToolError
from ..core.workspace import name_fold

from . import fit
from .fields import _visible
from .lexview import _dict_hits
from .plan import _sentence_rows, entry_stamp
from .project import is_virtual, load_document, shown_link_holder
from .vocab import all_examples, descendants_of
from .workspace import Workspace

logger = logging.getLogger(__name__)

#: The sentences one plan makes real, so that its document stays one a person
#: can open and work in.
MAX_SENTENCES = 1500
#: The rows one plan writes: each sentence, its words, its translation, and the
#: link, its morpheme and the entry. History undoes at most 20,000 at once
#: (core's ``plaid.history.undo/max-rows``).
MAX_ROWS = 19000
#: The unsettled sentences one read lists.
LISTED = 60
#: The entries whose links and examples go in one request.
ENTRIES_PER_WRITE = 200
#: The card's sample: the words the assistant chose, then the spelling's. The
#: card of an undecided plan reads the rest of the chosen ones from the op's
#: ``rows``, which a settled plan no longer has (`compact_plan`).
SAMPLE_CHOSEN = 50
SAMPLE_SPELLED = 5

MAKE_EXAMPLES_HELP = f'''The make_examples tool turns example sentences into a new document, with their \
translations, a link from one word of each sentence to its entry, and that word as the entry's usage example. \
The sentences can then be searched and glossed. One call is one plan, always a plan of its own.
Where the sentences come from, one of:
- the entries: every text example stored in the lexicon (lexicon where the project has several), or on the \
entries named in entries (each "form", "form#2" or an entry id). A text example made real is replaced at its place.
- an attached table: file, form_column, sentence_column and, where it has one, translation_column. A row whose \
form names no entry of the lexicon, or several, is left out and counted. Create missing entries first.
Actions:
- unsettled: the sentences in which no word is spelled as the entry's form, numbered, each with its words \
numbered. from_number goes on from a number.
- plan (document, translation_field, words, from_row): plan it. document is the new document's name. \
translation_field is the sentence field for the translations, which must be named where the project has several. \
words says which word it is for unsettled sentences: [{{"number": 12, "word": 3, "form": "kaila"}}], with the \
number and the word's position and spelling as unsettled lists them. Name a word only where you can tell from \
the form and the gloss that it is the entry's word. Leave the others out: from the entries they stay text \
examples, from a table they go in the document without a link. Text in a script written without spaces between words \
(Chinese, Thai, Burmese) gets no words, so nothing in it can be linked.
Call unsettled first with the same source, then plan. One plan takes at most {MAX_SENTENCES:,} sentences, fewer when \
they are long, and the answer says how to go on with the rest. If a plan was partly applied, make the same call again with the \
same document name: it adds only the links and examples that are missing.'''


# --- the sentences ------------------------------------------------------------

def _line(text) -> str:
    """A sentence as the document holds it: composed, and on one line, since
    a line is a sentence."""
    return compose_text(' '.join(p.strip() for p in str(text or '').splitlines() if p.strip()))[0]


#: The scripts "Tokenize new text" makes no word of, since they put no space
#: between words (plaid-igt ``tools/spacelessScripts.mjs``).
_SPACELESS = regex.compile('[' + ''.join(rf'\p{{Script={s}}}' for s in (
    'Han', 'Hiragana', 'Katakana', 'Bopomofo', 'Yi', 'Thai', 'Lao', 'Khmer', 'Myanmar', 'Tibetan', 'Tai_Le',
    'New_Tai_Lue', 'Tai_Tham', 'Tai_Viet', 'Balinese', 'Javanese')) + ']')


def _runs(ws: Workspace, text: str) -> List[Tuple[int, int]]:
    """The words the server will make of ``text``, a sentence of the new
    document (plaid-core ``plaid.algos.text.tokenize/new-words``)."""
    cfg = ws.project.ignored_cfg
    out, i = [], 0
    while i < len(text):
        j = i
        while j < len(text) and not is_js_space(text[j]) and not is_break_char(text[j], cfg):
            j += 1
        word = text[i:j]
        if word and _visible(word) and not is_token_ignored(word, cfg) and not _SPACELESS.search(word):
            out.append((i, j))
        i = j + 1
    return out


def _row(number: int, item: Optional[dict], text: str, translation: str, at: Optional[int]) -> SimpleNamespace:
    return SimpleNamespace(number=number, item=item, text=text, translation=translation, at=at, word=None, chosen=False)


def _from_entries(ws: Workspace, vocab: dict, entries) -> Tuple[List[SimpleNamespace], Counter, set]:
    """The text examples, what is left out, and the numbers of the examples
    that are sentences of a document already. Those are counted too, so a
    sentence keeps its number when an earlier one is made real, and the call
    of a plan partly applied can be made again as it was."""
    view = ws.view(vocab)
    if entries:
        items = []
        for name in ([entries] if isinstance(entries, str) else entries):
            known = view.tree.by_id.get(name)
            if known is None:
                kind, known = ws.find_entry(str(name), vocab['name'], None)
                if kind == 'new':
                    raise ToolError(f'{qv(str(name))} is created by this same plan and has no example yet.',
                                    kind='conflict')
            if all(known['id'] != it['id'] for it in items):
                items.append(known)
    else:
        items = [it for root in view.tree.roots for it in [root, *descendants_of(view.tree, root['id'])]]
    rows, left, real, n = [], Counter(), set(), 0
    for it in items:
        seen = set()
        for at, e in enumerate(all_examples(it)):
            n += 1
            if not isinstance(e.get('text'), str):
                real.add(n)
                continue
            text = _line(e['text'])
            if not text:
                continue
            if text in seen:
                left['repeated'] += 1
                continue
            seen.add(text)
            rows.append(_row(n, it, text, _line(e.get('translation')), at))
    return rows, left, real


def _from_table(ws: Workspace, vocab: dict, file: str, form_column, sentence_column, translation_column,
                from_row: int) -> Tuple[List[SimpleNamespace], Counter]:
    if not ws.files:
        raise ToolError(f'No file called "{file}" is attached to this conversation.', kind='not-found')
    a = ws.files.get(file)
    try:
        table = a.table()
    except FileGone as e:
        raise ToolError(str(e), kind='not-found') from e
    if table is None:
        raise ToolError(f'"{a.name}" is not a table, so it has no rows.', kind='invalid-argument')
    if a.source:
        # A page from the web: its text is read here, as read_file reads it.
        ws.read_untrusted = True
    columns, data = table
    for arg, col in (('form_column', form_column), ('sentence_column', sentence_column),
                     ('translation_column', translation_column)):
        if col is None and arg == 'translation_column':
            continue
        if col not in columns:
            raise ToolError(f'{arg} must name a column of "{a.name}". Its columns: ' + ', '.join(columns),
                            kind='invalid-argument')
    view = ws.view(vocab)
    rows, left, seen = [], Counter(), set()
    for n, r in enumerate(data, start=1):
        if n < from_row:
            continue
        text, form = _line(r.get(sentence_column)), str(r.get(form_column) or '').strip()
        if not text:
            left['blank'] += 1
            continue
        hits = _dict_hits(view, form, None) if form else []
        if len(hits) != 1:
            left['several' if hits else 'unnamed'] += 1
            continue
        item = hits[0]
        if (item['id'], text) in seen:
            left['repeated'] += 1
            continue
        seen.add((item['id'], text))
        translation = _line(r.get(translation_column)) if translation_column else ''
        # A sentence the entry already holds as text is replaced, not doubled,
        # unless its text has a translation the row does not give, which would
        # be lost with it.
        at = next((i for i, e in enumerate(all_examples(item)) if isinstance(e.get('text'), str)
                   and _line(e['text']) == text and _line(e.get('translation')) in ('', translation)), None)
        rows.append(_row(n, item, text, translation, at))
    return rows, left


def _settle(ws: Workspace, rows: List[SimpleNamespace]) -> None:
    """The first word of each sentence spelled as its entry's form."""
    for r in rows:
        want = fit.form_key(r.item.get('form'))
        r.word = next(((b, e) for b, e in _runs(ws, r.text) if want and fit.form_key(r.text[b:e]) == want), None)


def _choose(ws: Workspace, rows: List[SimpleNamespace], words, real=frozenset()) -> int:
    """The words the model names, each checked against its spelling, so a
    number that moved since it was read never links another word. Returns how
    many it names in ``real``, sentences of a document already, which an
    earlier run of the same call settled."""
    past = 0
    by_number = {r.number: r for r in rows}
    if not isinstance(words or [], list):
        raise ToolError('words is a list of {"number", "word", "form"}.', kind='invalid-argument')
    for w in words or []:
        if not isinstance(w, dict) or not {'number', 'word', 'form'} <= set(w):
            raise ToolError('Each of words is {"number", "word", "form"}.', kind='invalid-argument')
        n, k = whole(w['number'], 'number'), whole(w['word'], 'word')
        r = by_number.get(n)
        if n in real:
            past += 1
            continue
        if r is None:
            raise ToolError(f'No sentence is numbered {n} here. Call unsettled again with the same source.',
                            kind='not-found')
        if r.word is not None:
            raise ToolError(f'Sentence {n} already has its word, {qv(r.text[slice(*r.word)])}. Name words only for '
                            'the sentences unsettled lists, each once.', kind='conflict')
        runs = _runs(ws, r.text)
        there = r.text[slice(*runs[k - 1])] if 1 <= k <= len(runs) else None
        if there is None or fit.surface_key(there) != fit.surface_key(str(w['form'])):
            raise ToolError(f'Word {k} of sentence {n} is {qv(there) if there else "not there"}, not '
                            f'{qv(str(w["form"]))}. Call unsettled again with the same source.', kind='conflict')
        r.word, r.chosen = runs[k - 1], True
    return past


# --- the tool -------------------------------------------------------------------

def t_make_examples(ws: Workspace, action: str, lexicon: Optional[str] = None, entries=None,
                    file: Optional[str] = None, form_column: Optional[str] = None,
                    sentence_column: Optional[str] = None, translation_column: Optional[str] = None,
                    document: Optional[str] = None, translation_field: Optional[str] = None, words=None,
                    from_row=None, from_number=None) -> str:
    """PLAN: example sentences made into a document (see MAKE_EXAMPLES_HELP)."""
    act = action.strip().lower() if isinstance(action, str) else ''
    if act == 'help':
        return MAKE_EXAMPLES_HELP
    if act not in ('unsettled', 'plan'):
        raise ToolError('action is one of help, unsettled, plan. Call with action "help" first.',
                        kind='invalid-argument')
    start = whole(from_row, 'from_row') if from_row is not None else 1
    first = whole(from_number, 'from_number') if from_number is not None else 1
    vocab = ws.project.vocab(lexicon)
    if file:
        if entries:
            raise ToolError('Give entries or file, not both.', kind='invalid-argument')
        (rows, left), real = _from_table(ws, vocab, file, form_column, sentence_column, translation_column,
                                         start), frozenset()
    else:
        rows, left, real = _from_entries(ws, vocab, entries)
    _settle(ws, rows)
    if act == 'unsettled':
        return _unsettled(ws, vocab, rows, left, first)
    past = _choose(ws, rows, words, real)
    return _plan(ws, vocab, rows, left, bool(file), document, translation_field) + (
        f' {_plural(past, "word")} you named belong to sentences that are in a document already.' if past else '')


#: What was left out, as a line for the model says it. The card has its own
#: words (plaid-igt ``ExamplesChange.jsx``).
LEFT = {'unsettled': 'no word settled, still text examples',
        'unlinked': 'in the document with no link, no word settled',
        'unnamed': 'the form names no entry', 'several': 'the form names several entries',
        'blank': 'no sentence', 'repeated': 'the same sentence again for the same entry',
        'elsewhere': 'the word is linked otherwise, or changed'}


def _left_line(left: Counter) -> str:
    return ', '.join(f'{left[k]:,} ({LEFT[k]})' for k in LEFT if left[k])


def _gloss_of(vocab: dict, item: dict) -> str:
    """The entry's fields shown inline, which tell what it means."""
    names = [f['name'] for f in vocab.get('fields') or [] if f.get('inline')]
    return ', '.join(str(v) for v in ((item.get('metadata') or {}).get(n) for n in names) if v)


def _unsettled(ws: Workspace, vocab: dict, rows, left: Counter, start: int) -> str:
    open_ = [r for r in rows if r.word is None]
    out = [f'{len(rows):,} sentences, {len(rows) - len(open_):,} with a word spelled as the entry\'s form, '
           f'{len(open_):,} unsettled.' + (f' Left out: {_left_line(left)}.' if left else '')]
    view = ws.view(vocab)
    shown = [r for r in open_ if r.number >= start]
    for r in shown[:LISTED]:
        gloss = _gloss_of(vocab, r.item)
        out.append(f'{r.number}. {view.label(r.item["id"])}' + (f' ({gloss})' if gloss else '') + ': '
                   + ' '.join(f'{i}:{r.text[b:e]}' for i, (b, e) in enumerate(_runs(ws, r.text), start=1))
                   + (f' || {r.translation}' if r.translation else ''))
    if len(shown) > LISTED:
        out.append(f'{len(shown) - LISTED:,} more: from_number={shown[LISTED].number}.')
    return '\n'.join(out)


def _field(ws: Workspace, name: Optional[str], rows) -> Optional[Any]:
    fields = ws.project.fields_by_scope('Sentence')
    if name:
        f = next((f for f in fields if f.name.lower() == str(name).strip().lower()), None)
        if f is None:
            raise ToolError(f'No sentence field "{name}". Sentence fields: '
                            + (', '.join(f.name for f in fields) or '(none)'), kind='not-found')
        return f
    if not any(r.translation for r in rows):
        return None
    if not fields:
        raise ToolError('The project has no sentence field, so the translations have nowhere to go. The user can '
                        'add one, or a table can be planned without translation_column.', kind='not-found')
    if len(fields) > 1:
        raise ToolError('Several sentence fields: name the one for the translations in translation_field. '
                        + ', '.join(f.name for f in fields), kind='ambiguous')
    return fields[0]


def _plan(ws: Workspace, vocab: dict, rows, left: Counter, table: bool, document: Optional[str],
          translation_field: Optional[str]) -> str:
    name = (document or '').strip()
    if not name:
        raise ToolError('document must name the new document.', kind='invalid-argument')
    if not table:
        left['unsettled'] = sum(1 for r in rows if r.word is None)
        rows = [r for r in rows if r.word is not None]
    n = _fits(ws, rows)
    rows, more = rows[:n], rows[n:]
    if not rows:
        raise ToolError('No sentence to put in a document' + (f': {_left_line(left)}.' if +left else
                        '. The entries hold no text examples.'), kind='not-found')
    field = _field(ws, translation_field, rows)
    into = next((d for d in ws.documents() if name_fold(d.get('name') or '') == name_fold(name)), None)
    if into is not None:
        rows = _still_missing(ws, into, rows, left, field)
    elif not (ws.project.word_layer_id and ws.project.tokenize_new_text):
        raise ToolError('This project does not split new text into words ("Tokenize new text" is off), so no word '
                        'could be linked. The user can turn it on in the project\'s settings.', kind='not-allowed')
    elif not any(r.word for r in rows):
        raise ToolError(f'No sentence has a word to link, so none would become an example. Call unsettled and '
                        f'name the words. Left out: {_left_line(left) or "none"}.', kind='not-found')
    if table and into is None:
        left['unlinked'] = sum(1 for r in rows if r.word is None)
    linked = [r for r in rows if r.word is not None]
    named = {r.item['id']: r.item for r in linked}
    stored = {it['id']: it for it in ws.lexicon(vocab)}
    counts = {'sentences': 0 if into else len(rows),
              'translations': sum(1 for r in rows if r.translation) if field and not into else 0,
              'links': len(linked), 'examples': len(linked), 'chosen': sum(1 for r in linked if r.chosen),
              'entries': len(named)}
    view = ws.view(vocab)

    def entry_of(r):
        return view.label(r.item['id']).strip('"')

    op = {'kind': 'make_examples', 'name': name, 'into': into['id'] if into else None, 'vocab_id': vocab['id'],
          'field_id': field.layer_id if field else None,
          'rows': [{'text': r.text, **({'translation': r.translation} if r.translation and field else {}),
                    **({'item_id': r.item['id'], 'begin': r.word[0], 'word': r.text[slice(*r.word)]}
                       if r.word else {}),
                    **({'entry': entry_of(r)} if r.chosen else {}),
                    **({'at': r.at} if r.word and r.at is not None else {})} for r in rows],
          'read': [[i, entry_stamp(stored[i])] for i in named], 'entry_form': None}
    op['label'] = _label(op, counts, left, vocab)
    op['detail'] = {'examples': {
        'document': name, 'lexicon': vocab['name'], 'into': bool(into), **counts,
        'left': [[k, left[k]] for k in LEFT if left[k]], 'later': len(more),
        'sample': [{'text': r.text, 'translation': r.translation if field else '', 'begin': r.word[0],
                    'end': r.word[1], 'entry': entry_of(r), 'chosen': r.chosen}
                   for r in _sample(linked)]}}
    ws.add_op(op)
    said = ws.planned_note(1) + ' ' + op['label'] + '.'
    if counts['chosen']:
        said += f' {counts["chosen"]:,} of the words are the ones you named.'
    if more:
        said += (f' {_plural(len(more), "more sentence")} did not fit in this plan. Tell the user. Once it is '
                 'applied, call again with another document name'
                 + (f' and from_row={more[0].number}.' if table else '.'))
    return said


def _fits(ws: Workspace, rows: List[SimpleNamespace]) -> int:
    """How many of ``rows``, from the first, one plan takes."""
    held = 0
    for i, r in enumerate(rows[:MAX_SENTENCES]):
        held += 1 + len(_runs(ws, r.text)) + (1 if r.translation else 0) + (3 if r.word else 0)
        if held > MAX_ROWS and i:
            return i
    return min(len(rows), MAX_SENTENCES)


def _sample(linked: List[SimpleNamespace]) -> List[SimpleNamespace]:
    chosen = [r for r in linked if r.chosen]
    spelled = [r for r in linked if not r.chosen]
    step = max(1, len(spelled) // SAMPLE_SPELLED)
    return chosen[:SAMPLE_CHOSEN] + spelled[::step][:SAMPLE_SPELLED]


def _plural(n: int, one: str) -> str:
    return f'{n:,} {one}{"" if n == 1 else "s"}'


def _label(op, counts: Dict[str, int], left: Counter, vocab: dict) -> str:
    made = f'{_plural(counts["links"], "link")}, {_plural(counts["examples"], "example")}'
    if op['into']:
        out = f'Examples of {qv(vocab["name"])} from document {qv(op["name"])}: {made}'
    else:
        out = (f'New document {qv(op["name"])} of example sentences for {qv(vocab["name"])}: '
               f'{_plural(counts["sentences"], "sentence")}, {_plural(counts["translations"], "translation")}, {made}')
    return out + (f'. Left out: {_left_line(left)}' if +left else '')


def _still_missing(ws: Workspace, into: dict, rows, left: Counter, field) -> List[SimpleNamespace]:
    """The rows whose link or example ``into``, a document of the name asked
    for, still lacks. It must hold every sentence with its translation, as an
    earlier run of the same call left it: another document of that name is a
    name taken, and a translation it lacks would be lost with the text
    example."""
    doc = ws.doc(into['id'])
    have = Counter(_line(s.text) for s in doc.sentences)
    told = Counter((_line(s.text), _said(s, field)) for s in doc.sentences)
    if Counter(r.text for r in rows) - have or Counter((r.text, r.translation) for r in rows if r.translation) - told:
        raise ToolError(f'A document named {plain_quote(into.get("name"))} already exists, and it does not hold '
                        'these sentences with these translations. Pick a different name.', kind='conflict')
    linked = [r for r in rows if r.word is not None]
    asked = [{'text': r.text, 'translation': r.translation, 'item_id': r.item['id'], 'begin': r.word[0],
              'word': r.text[slice(*r.word)]}
             for r in linked]
    out = []
    for r, found in zip(linked, _places(ws.project, doc, asked, field)):
        if found is None:
            left['elsewhere'] += 1
        elif {'document': doc.id, 'token': found[1]} not in all_examples(r.item):
            out.append(r)
    if not out:
        raise ToolError(f'Every example of {plain_quote(into.get("name"))} that can be made is there already'
                        + (f'. Left out: {_left_line(left)}' if +left else '') + '.', kind='conflict')
    return out


# --- finding the words in the document ------------------------------------------

def _holder(project, w):
    """``(token, link)`` a link to the word ``w`` is written on, or None where
    it cannot be: its one morpheme with morphemes on (which an unsegmented
    word has only once something is written on it), else the word."""
    if project.morphemes_hidden or not project.morpheme_layer_id:
        return shown_link_holder(w)
    return w.morphemes[0] if len(w.morphemes) == 1 else None


def _said(sentence, field) -> str:
    """The sentence's translation in ``field``, '' without one."""
    span = sentence.fields.get(field.name) if field else None
    return _line(span.value) if span else ''


def _places(project, doc, rows: List[Dict[str, Any]], field) -> List[Optional[tuple]]:
    """For each row, ``(word, token id, linked)``: its word in a sentence of
    ``doc`` that reads as the row does, with the row's translation in
    ``field``, and whether it is linked to the row's entry already. A row with
    no translation takes a sentence without one first. None where there is no such word free to link. A sentence
    serves one row: first the rows whose link stands, then the others in the
    document's order."""
    by_text: Dict[str, list] = {}
    for s in doc.sentences:
        by_text.setdefault(_line(s.text), []).append(s)
    out: List[Optional[tuple]] = [None] * len(rows)
    used = set()
    for linked in (True, False):
        for i, r in enumerate(rows):
            if out[i] is not None:
                continue
            told = r.get('translation') or ''
            same = by_text.get(r['text'], [])
            fits = [s for s in same if _said(s, field) == told]
            for s in fits if told else [*fits, *(s for s in same if _said(s, field))]:
                w = next((w for w in s.words if w.begin - s.begin == r['begin'] and w.surface == r['word']), None)
                holder = _holder(project, w) if w is not None and s.id not in used else None
                if holder is None or (holder.link is not None) != linked:
                    continue
                if linked and holder.link.item_id != r['item_id']:
                    continue
                # A linked morpheme stores no type, so one with a type is a
                # person's analysis, left as it is.
                if not linked and (holder.metadata or {}).get('morphType'):
                    continue
                used.add(s.id)
                out[i] = (w, holder.id, linked)
                break
    return out


# --- writing --------------------------------------------------------------------

def write_examples(ctx, op: Dict[str, Any]) -> None:
    """Write one ``make_examples``: the document with its sentences and
    translations in one request, then the links and the entries' examples,
    :data:`ENTRIES_PER_WRITE` entries a request, an entry's always whole."""
    client, project, b = ctx.client, ctx.project, ctx.b
    if project is None:
        raise ValueError('make_examples needs the project')
    # The writes are to no document the plan holds (see create_document).
    held, client.strict_mode_document_id = client.strict_mode_document_id, None
    try:
        doc_id = op.get('into')
        if not doc_id:
            doc_id = _write_document(ctx, op)
            b.applied += 1
        _write_links(ctx, op, doc_id)
    finally:
        client.strict_mode_document_id = held


def _write_document(ctx, op) -> str:
    client, project, new_id = ctx.client, ctx.project, ctx.b.new_id
    text = '\n'.join(r['text'] for r in op['rows'])
    doc_id, text_id = new_id(), new_id()
    made, sentences = _sentence_rows(project, text_id, text, new_id)
    if len(made) != len(op['rows']):
        raise RuntimeError('the sentences of the plan do not read as one line each')
    spans = [{'span_layer_id': op['field_id'], 'tokens': [sid], 'value': r['translation'],
              'metadata': ctx.stamp(), 'id': new_id()}
             for r, (_b, _e, sid) in zip(op['rows'], made) if op.get('field_id') and r.get('translation')]

    def send():
        with client.batched() as fb:
            fb.documents.create(project.id, op['name'], id=doc_id)
            fb.texts.create(project.text_layer_id, doc_id, text, id=text_id, tokenize_layer=project.word_layer_id)
            fb.tokens.bulk_create(sentences)
            if spans:
                fb.spans.bulk_create(spans)

    new_id.once(send, whole=True)
    return doc_id


def _write_links(ctx, op, doc_id: str) -> None:
    client, project, b = ctx.client, ctx.project, ctx.b
    rows = [r for r in op['rows'] if r.get('item_id')]
    done = left = 0
    try:
        doc = load_document(client, project, doc_id)
        field = project.field_by_layer(op['field_id']) if op.get('field_id') else None
        read = dict(op['read'])
        items = {it['id']: it for it in client.vocab_layers.get(op['vocab_id'], include_items=True).get('items') or []}
        by_entry: Dict[str, list] = {}
        for r, place in zip(rows, _places(project, doc, rows, field)):
            item = items.get(r['item_id'])
            # An entry somebody changed since the approval was checked is
            # left as they made it.
            if place is None or item is None or entry_stamp(item) != read.get(r['item_id']):
                left += 1
            else:
                by_entry.setdefault(r['item_id'], []).append((r, place))
        entries = list(by_entry.items())
        for i in range(0, len(entries), ENTRIES_PER_WRITE):
            chunk = entries[i:i + ENTRIES_PER_WRITE]
            _write_entries(ctx, op, doc, items, chunk)
            b.applied += 1
            done += sum(len(found) for _i, found in chunk)
    except Exception as e:  # noqa: BLE001 - told with how much of the change stands
        from plaid_client import PlaidAPIError
        from plaid_client.service import requester_message
        why = requester_message(e) if isinstance(e, PlaidAPIError) else 'The assistant stopped on an error.'
        if not b.applied and not outcome_unknown(e):
            raise
        if not isinstance(e, PlaidAPIError):
            logger.exception('A document of examples stopped on an error of the assistant\'s own')
        there = ('' if op.get('into') else
                 f'The document {qv(op["name"])} was made with its sentences and translations. ')
        raise PlanError(f'{there}The links and examples of {done:,} of {len(rows):,} sentences were written. {why}',
                        b.applied, 1, outcome_unknown(e), partly=[op[ROW]] if op.get(ROW) is not None else [],
                        partly_count=(done, len(rows), 'sentences')) from e
    if left:
        ctx.notes.append(f'{_plural(left, "sentence")} got no link and no example: the word was linked '
                         'otherwise, or the word or its entry changed.')


def _write_entries(ctx, op, doc, items, chunk) -> None:
    client, project, new_id = ctx.client, ctx.project, ctx.b.new_id
    morphemes, links, patches = [], [], []
    for item_id, found in chunk:
        examples = list((items[item_id].get('metadata') or {}).get('examples') or [])
        shown = all_examples(items[item_id])
        at = {}
        for r, (w, token, linked) in found:
            if is_virtual(token):
                token = new_id()
                morphemes.append({'token_layer_id': project.morpheme_layer_id, 'text': w.text_id, 'begin': w.begin,
                                  'end': w.end, 'precedence': 1, 'metadata': ctx.stamp(), 'id': token})
            if not linked:
                links.append({'vocab_item': item_id, 'tokens': [token], 'metadata': ctx.stamp(), 'id': new_id()})
            ref = {'document': doc.id, 'token': token}
            was = shown[r['at']] if r.get('at') is not None and r['at'] < len(shown) else None
            if was is not None and _line(was.get('text')) == r['text']:
                at[id(was)] = ref
            elif ref not in examples:
                examples.append(ref)
        patches.append((item_id, [at.get(id(e), e) for e in examples]))

    def send():
        with client.batched() as fb:
            if morphemes:
                fb.tokens.bulk_create(morphemes)
            if links:
                fb.vocab_links.bulk_create(links)
            for item_id, examples in patches:
                fb.vocab_items.patch_metadata(item_id, metadata_ops({'examples': examples}))

    new_id.once(send, whole=True)
