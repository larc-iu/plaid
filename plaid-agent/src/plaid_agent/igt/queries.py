"""Corpus-wide reads and target finding on the query engine.

The tools that look across the whole project (search, concordance, the
worklists, statistics, consistency and lexicon reports, sequence search,
and the bulk plan tools) ask the server's query engine for counts, grouped
tallies, and the ids of matching entities, instead of fetching every
document and scanning it in Python. Documents are fetched only to render
the handful of hits a tool shows (positional references, context), so cost
follows what is displayed, not the size of the corpus. With ``document=``
the same queries are held to that one document (``Corpus.within``).

One function per tool, named ``q_<tool>``. The clauses they are built from,
and the document lookups that turn an entity id back into a printable
reference, are in ``corpus.py``.
"""

import re
import unicodedata
from collections import Counter, defaultdict
from typing import Any, Dict, List, Optional, Tuple

from plaid_client.workflows.igt.config import orthography_key
from plaid_client.workflows.igt.glossing import is_zero_morph
from plaid_client.workflows.igt.pieces import (PIECE_SEPARATOR, layout_pieces, piece_gaps_of, pieces_of_form,
                                               separators_in)

from ..core.bidi import plain_quote, qv
from ..core.corpus import rx, spread
from ..core import rules
from ..core.limits import RENDER_BUDGET, ROW_LIMIT
from ..core.plan import held_of, labelled
from ..core.tools import ToolError
from .corpus import MORPHEMES_OFF_READ, Corpus, RENDER_DOC_BUDGET, Unanalyzed, review_stamps
from .project import MORPHEMES_OFF, is_token_ignored, virtual_morpheme_id
from .workspace import Workspace

MORE_DOCS_NOTE = '  … more hits in other documents (name a document, or narrow the pattern)'


# --- search ---------------------------------------------------------------------

def _hit_lines(c: Corpus, rows: List[list], token_col: int, limit: int, field=None,
               per_doc: Optional[int] = None, budget: int = RENDER_BUDGET) -> Tuple[List[str], int]:
    """Render token hits under their sentence: the sentence once,
    ``"Doc" [sN] <sentence>``, then a line per word hit in it (deduplicated),
    ``  sN.wN <word>``, or for a sentence field one line per sentence.
    ``per_doc`` caps the hits shown from any one document, with a line
    saying how many more it holds. Returns the lines and the number of hits
    they show, which stops short of ``limit`` where the lines would pass
    ``budget``, with a line saying so.

    The sentence used to follow every hit, so a sentence holding five hits
    was printed five times and a search or concordance of a common form
    ended at the result cap (FABLE-REVIEW 2026-11-12)."""
    from .project import render_word, word_ref
    out: List[str] = []
    seen = set()
    loaded = set()
    shown_in: Dict[str, int] = {}
    skipped_in: Dict[str, int] = {}
    used = shown = 0
    under = None  # the (document, sentence) the last hit was printed under
    stopped = False
    for row in rows:
        ent = row[token_col]
        if not isinstance(ent, dict):
            continue
        if field is None and c.ignored(ent.get('value')):
            continue
        if not c.may_load(ent['document'], loaded):
            out.append(MORE_DOCS_NOTE)
            break
        doc, s, w, m = c.locate(ent['document'], ent['id'])
        if s is None:
            continue
        key = (doc.id, s.id, w.id if w else None)
        if key in seen:
            continue
        seen.add(key)
        if per_doc is not None and shown_in.get(doc.id, 0) >= per_doc:
            skipped_in[doc.id] = skipped_in.get(doc.id, 0) + 1
            continue
        tag = c.tag(doc.id)
        if w is None:
            sp = s.fields.get(field.name) if field else None
            lines = [f'{tag}s{s.index} {field.name}={sp.value if sp else ""} | {s.text}']
        else:
            lines = [] if under == (doc.id, s.id) else [f'{tag}[s{s.index}] {s.text}']
            lines.append(f'  {word_ref(s, w)} {render_word(w, c.p, name=c.ws.link_name)[len(w.ref) + 1:]}')
        cost = sum(len(x) + 1 for x in lines)
        if shown and used + cost > budget:
            stopped = True
            break
        out += lines
        used += cost
        under = (doc.id, s.id)
        shown += 1
        shown_in[doc.id] = shown_in.get(doc.id, 0) + 1
        if shown >= limit:
            break
    for doc_id, n in skipped_in.items():
        out.append(f'  … {n} more in {c.tag(doc_id).strip() or "this document"} (name the document to see them all)')
    # Hits on a token the turn's reading does not have (``Corpus.locate``
    # counts them) are said here, among the hits, so a search never answers
    # "No hits" for a word in the text (prod 2026-12-03).
    out += c.ws.unplaced_lines()
    if stopped:
        out.append(f'  … stopped at {shown} hits, the most one answer holds: name a document or narrow the pattern '
                   f'for the rest')
    return out, shown


def _spread_fetch(c: Corpus, where: List[Any], find: List[str], doc_var: str, limit: int,
                  rows_per_hit: int) -> Tuple[List[list], int, int]:
    """Entity rows for a corpus-wide search, drawn from several documents.

    Rows ordered by document filled the limit from the first document alone,
    so forty hits for a common form were forty lines from one text. The
    engine says how many hits each document has; a handful are picked evenly
    down that list (not from the top, which is the largest documents), and
    the rows are fetched from those alone. Returns ``(rows, per_doc, docs)``:
    the rows, how many hits each document may show, and how many documents
    have hits at all.
    """
    grouped = c.group(where, [f'{doc_var}.doc'])
    docs = sorted([(r[0], r[-1]) for r in grouped if r[0]], key=lambda x: -x[1])
    if not docs:
        return [], limit, 0
    picked = spread(docs, limit, RENDER_DOC_BUDGET)
    # One small fetch per document: a single fetch with one limit was filled
    # by the first document alone whenever the pattern was common.
    rows: List[list] = []
    for did in picked.ids:
        rows += c.entities(where + [['in', f'{doc_var}.doc', [did]]], find,
                           picked.per_doc * rows_per_hit + 1, [[f'{doc_var}.begin']], sample=True)
    return rows, picked.per_doc, picked.documents


def ignored_values(c: Corpus) -> List[str]:
    """The word forms of the project the ignored-tokens rule leaves out (a
    punctuation token ud made, an imported `,`), which igt reads as text."""
    return sorted({v for v, _n in c.group([c.word('?pt')], ['?pt.value']) if v and c.ignored(v)})


def shown_word(c: Corpus, var: str, skip: List[str]) -> List[Any]:
    """The clause that holds ``var`` to a word igt shows: none of ``skip``
    (``ignored_values``), so a search and a sequence read the text as where
    the punctuation has no token (REV8-PUNCT-4)."""
    return [['not', c.word(var, value=skip)]] if skip else []


def _spread_note(hits: Tuple[List[str], int], docs: int) -> Tuple[List[str], int]:
    lines, shown = hits
    if docs > RENDER_DOC_BUDGET:
        return [f'  (hits in {docs} documents; a few from each of {RENDER_DOC_BUDGET} of them are shown. '
                f'Name a document to search it whole.)'] + lines, shown
    return lines, shown


def q_search(ws: Workspace, pattern: str, where_l: str, field, regex: bool, limit: int,
             case_sensitive: bool = False) -> Tuple[List[str], int, int, Optional[int]]:
    """Hits for search over the whole project: (lines, shown, total,
    morphemes), where a morpheme search counts the words that hold a match
    and, apart, the morphemes that match (None for any other search)."""
    c = ws.corpus
    spec = rx(pattern, regex=regex, case_sensitive=case_sensitive)
    where, _var = search_clauses(c, spec, where_l, field)
    if where_l == 'baseline':
        total = c.word_count(where)
        rows, per_doc, docs = _spread_fetch(c, where, ['?t'], '?t', limit, 2)
        return (*_spread_note(_hit_lines(c, rows, 0, limit, per_doc=per_doc), docs), total, None)
    if where_l == 'morpheme':
        total = c.count(where, ['?w'])  # words
        rows, per_doc, docs = _spread_fetch(c, where, ['?m', '?w'], '?w', limit, 3)
        return (*_spread_note(_hit_lines(c, rows, 1, limit, per_doc=per_doc), docs), total, c.count(where, ['?m']))
    if field.scope == 'Morpheme':
        total = c.count(where, ['?w'])
        rows, per_doc, docs = _spread_fetch(c, where, ['?s', '?w'], '?w', limit, 3)
        return (*_spread_note(_hit_lines(c, rows, 1, limit, per_doc=per_doc), docs), total, c.count(where, ['?t']))
    total = c.count(where, ['?t'])
    rows, per_doc, docs = _spread_fetch(c, where, ['?s', '?t'], '?t', limit, 2)
    hits = _hit_lines(c, rows, 1, limit, field=field if field.scope == 'Sentence' else None, per_doc=per_doc)
    return (*_spread_note(hits, docs), total, None)


def search_clauses(c: Corpus, spec: Dict[str, Any], where_l: str, field) -> Tuple[List[Any], str]:
    """What search matches, as clauses, and the variable of the token each
    hit is in: a word (``?t``) for word forms and word fields, the word
    (``?w``) holding a morpheme for morpheme forms and morpheme fields, the
    sentence (``?t``) for a sentence field. One home for :func:`q_search`
    and :func:`q_search_sentences`, so a plan limited by a search takes the
    sentences the search finds (SF)."""
    if where_l == 'baseline':
        return [c.word('?t', value=spec)] + shown_word(c, '?t', ignored_values(c)), '?t'
    if where_l == 'morpheme':
        return c.morph_form_clauses('?m', spec) + c.in_word('?m', '?w'), '?w'
    layer = c.scope_layer(field.scope)
    where = [c.span('?s', field.layer_id, value=spec), ['covers', '?s', '?t'], ['token', '?t', {'layer': layer}]]
    if field.scope == 'Morpheme':
        return where + c.in_word('?t', '?w'), '?w'
    return where, '?t'


def q_search_sentences(ws: Workspace, pattern: str, where_l: str, fields, regex: bool,
                       case_sensitive: bool, most: int) -> Tuple[int, Dict[str, List[str]]]:
    """The sentences a search matches, within the documents the corpus is
    held to: ``(n, {document id: [sentence ids]})``, ``n`` the number of
    sentences, the ids left out (empty) when ``n`` passes ``most``. ``fields``
    are the fields of a field search, all of a name several share as search
    answers for each (else ``[None]``)."""
    c = ws.corpus
    spec = rx(pattern, regex=regex, case_sensitive=case_sensitive)
    found: Dict[str, set] = {}
    for field in fields:
        where, var = search_clauses(c, spec, where_l, field)
        if field is not None and field.scope == 'Sentence':
            sentence = var
        else:
            sentence = '?psent'
            where = where + [c.sent(sentence), ['within', var, sentence]]
        for doc, sid, _n in c.group(where, [f'{sentence}.doc', f'{sentence}.id']):
            if doc and sid:
                found.setdefault(doc, set()).add(sid)
    n = sum(len(v) for v in found.values())
    return n, ({} if n > most else {d: sorted(v) for d, v in found.items()})


#: What a pattern typed for regex=true looks like: anchors, alternation, an
#: escape, a class, a repeated dot. A lone dot is left out, as "e.g." is text.
REGEX_SYNTAX = re.compile(r'^\^|\$$|[|\\]|\.[*+?]|\[[^\]]+\]')


def looks_like_regex(pattern: str) -> bool:
    return bool(REGEX_SYNTAX.search(pattern or ''))


def where_label(where_l: str, field) -> str:
    """What a search or concordance looked in, as its empty answer says it."""
    if field is not None:
        return f'the {field.name} field'
    return 'morpheme forms' if where_l == 'morpheme' else 'word forms'


def q_empty_hint(ws: Workspace, pattern: str, where_l: str, field, regex: bool, case_sensitive: bool,
                 whole: bool) -> List[str]:
    """Why a search or concordance found nothing, from at most two count or
    group queries. Models retried an empty search under other spellings
    about thirty times in the 2026-10-12 survey, where the answer was a
    literal pattern, a boundary mark, a whole-value match, or another field."""
    c = ws.corpus
    if not regex and looks_like_regex(pattern):
        return [f'{qv(pattern)} was read as literal text. Pass regex=true to read it as a regular expression.']
    if not regex and where_l == 'morpheme' and pattern.strip('-=') and pattern.strip('-=') != pattern:
        return [f'Morpheme forms are stored without boundary marks (- or =). Search for {qv(pattern.strip("-="))}.']
    if whole and not regex:
        # Concordance matches whole values. One grouped read of the values
        # that contain the pattern says whether that is why.
        spec = rx(pattern, case_sensitive=case_sensitive)
        if where_l == 'baseline':
            rows = [(r[0], r[-1]) for r in c.group([c.word('?h', value=spec)], ['?h.value'], limit=200)]
        elif where_l == 'morpheme':
            rows = [(Corpus.morph_key(r[0], r[1]), r[-1])
                    for r in c.group(c.morph_form_clauses('?h', spec), ['?h.metadata.form', '?h.value'], limit=200)]
        else:
            rows = [(r[0], r[-1]) for r in c.group([c.span('?h', field.layer_id, value=spec)], ['?h.value'], limit=200)]
        values: Counter = Counter()
        for v, n in rows:
            if v not in (None, ''):
                values[v] += n
        if values:
            many = f'{len(values)} or more values contain' if c.truncated else (
                f'{len(values)} value{"s" if len(values) != 1 else ""} contain{"s" if len(values) == 1 else ""}')
            eg = ', '.join(f'{qv(v)} ({n})' for v, n in values.most_common(3))
            return [f'{many} it, e.g. {eg}. Pass regex=true, or use search.']
    # Not here, but maybe as a form: one count where it most likely is.
    spec = rx(pattern, regex=regex, whole=whole, case_sensitive=case_sensitive)
    if where_l == 'baseline' or (field is not None and field.scope == 'Morpheme'):
        # With morphemes off no morpheme form is offered (MORPHEMES_OFF_READ).
        other = 'morpheme' if c.M and not c.p.morphemes_hidden else None
    else:
        other = 'baseline'
    if other == 'morpheme':
        n = c.count(c.morph_form_clauses('?h', spec), ['?h'])
    elif other == 'baseline':
        n = c.word_count([c.word('?h', value=spec)], '?h')
    else:
        n = 0
    if n:
        return [f'{qv(pattern)} occurs {n} time{"s" if n != 1 else ""} as a {where_label(other, None)[:-1]}: '
                f'pass where="{other}".']
    return []


# --- shared tallies --------------------------------------------------------------

def _casefold_tally(rows: List[list], keyfn, spelled=None) -> Tuple[Counter, Dict[str, set]]:
    """Fold grouped rows into casefolded counts, remembering the raw spellings
    behind each key (for follow-up ``in`` queries). ``spelled``, a dict, is
    filled with how often each key is written each way."""
    counts: Counter = Counter()
    raw: Dict[str, set] = defaultdict(set)
    for row in rows:
        key, rawval = keyfn(row)
        if key is None:
            continue
        counts[key] += row[-1]
        raw[key].add(rawval)
        if spelled is not None:
            text = rawval if isinstance(rawval, str) else (rawval[0] if rawval[0] not in (None, '') else rawval[1])
            spelled.setdefault(key, Counter())[text or ''] += row[-1]
    return counts, raw


def _commonest(spellings: Counter, key: str) -> str:
    """How a folded key is shown: its commonest spelling, the folded form
    itself on a tie, else the first in code point order."""
    top = max(spellings.values())
    best = sorted(t for t, n in spellings.items() if n == top)
    return key if key in best else best[0]


#: A span value that is not empty: a span holding '' is an empty field to
#: every read, as project_overview counts it (H16-IGT-TOOLS-8).
FILLED = {'regex': '[\\s\\S]'}


def _chunks(items: List[Any], n: int = 200):
    for i in range(0, len(items), n):
        yield items[i:i + n]


# --- project_overview --------------------------------------------------------------

def q_field_fill(ws: Workspace) -> Dict[str, Dict[str, int]]:
    """How full each field is, in six grouped reads whatever the number of
    fields: ``filled`` maps a field's layer to its values that are not empty,
    ``of`` a scope (Sentence, Word, Morpheme) to its stored items. Counted
    over the whole project. Words are counted as every other read counts
    them, punctuation left out (H16-REVIEW-2), and so are a word field's
    values."""
    c = ws.corpus
    p = ws.project
    layers = {f.layer_id for f in p.fields.values()}
    filled = {layer: n for layer, n in c.group([['span', '?s', {'layer': '?sl'}], ['!=', '?s.value', '']], ['?sl'])
              if layer in layers}
    # A value on an ignored token (punctuation an import glossed) is left out,
    # as the token is, for words and morphemes alike, as corpus_stats counts.
    for scope, token in (('Word', c.word), ('Morpheme', c.morph if c.M else None)):
        scope_layers = {f.layer_id for f in p.fields_by_scope(scope)}
        if not scope_layers or token is None:
            continue
        for layer, value, n in c.group([['span', '?s', {'layer': '?sl'}], ['!=', '?s.value', ''],
                                        ['covers', '?s', '?t'], token('?t')], ['?sl', '?t.value']):
            if layer in scope_layers and c.ignored(value):
                filled[layer] = filled.get(layer, 0) - n
    scopes = {c.S: 'Sentence', c.W: 'Word', c.M: 'Morpheme'}
    of = {scopes[layer]: n for layer, n in c.group([['token', '?t', {'layer': '?tl'}]], ['?tl'])
          if layer in scopes and layer}
    if c.W:
        of['Word'] = c.word_count([c.word('?t')])
    if c.M:
        of['Morpheme'] = sum(n for value, n in c.group([c.morph('?m')], ['?m.value']) if not c.ignored(value))
    return {'filled': filled, 'of': of}


# --- time alignment (media.py) -----------------------------------------------------

def q_segments(ws: Workspace) -> Dict[str, Dict[str, float]]:
    """Per document, its time-aligned segments: how many, the seconds they
    cover summed (overlapping cross-talk counted for each voice), and the
    first start and last end. One grouped read. {} without an alignment layer."""
    layer = ws.project.alignment_layer_id
    if not layer:
        return {}
    c = ws.corpus
    seg = '?ta'
    where = [['token', seg, {'layer': layer}], ['>=', f'{seg}.metadata.timeEnd', f'{seg}.metadata.timeBegin']]
    out: Dict[str, Dict[str, float]] = {}
    for doc, n, ends, begins, first, last in c.group(
            where, [f'{seg}.doc'], [['count'], ['sum', f'{seg}.metadata.timeEnd'], ['sum', f'{seg}.metadata.timeBegin'],
                                    ['min', f'{seg}.metadata.timeBegin'], ['max', f'{seg}.metadata.timeEnd']]):
        if doc and n:
            out[doc] = {'segments': int(n), 'seconds': float(ends or 0) - float(begins or 0),
                        'first': float(first or 0), 'last': float(last or 0)}
    return out


def q_backward_segments(ws: Workspace) -> int:
    """How many time-aligned segments end before they start, which every
    read leaves out as the editor does (``hasValidTimes``). 0 without an
    alignment layer."""
    layer = ws.project.alignment_layer_id
    if not layer:
        return 0
    seg = '?ta'
    return ws.corpus.count([['token', seg, {'layer': layer}],
                            ['<', f'{seg}.metadata.timeEnd', f'{seg}.metadata.timeBegin']], [seg])


# --- frequency_list ---------------------------------------------------------------

def q_frequency_list(ws: Workspace, what_l: str, field, limit: int, min_count: int,
                     cond: Optional[Dict[str, Any]] = None):
    """(items [(key, n)], spread {key: documents}, empty) over the whole project,
    or over what ``cond`` holds it to: the words meeting one word's
    conditions, and the morphemes and values on them."""
    c = ws.corpus
    empty = 0
    c.forget_clipping()
    # Forms are counted case folded, and each is shown as it is most often
    # written, so a capital-only letter such as Ӏ is not printed as ӏ.
    spelled: Dict[str, Counter] = {}
    if what_l in ('wordform', 'word'):
        unit = [c.word('?t')] + target_condition(c, cond, '?t', 'Word', read=True)
        counts, raw = _casefold_tally(c.group(unit, ['?t.value']),
                                      lambda r: ((r[0].casefold(), r[0]) if r[0] and not c.ignored(r[0]) else (None, None)),
                                      spelled)
    elif what_l == 'morpheme':
        unit = c.shown_morph('?m') + target_condition(c, cond, '?m', 'Morpheme', read=True)
        counts, raw = _casefold_tally(c.group(unit, ['?m.metadata.form', '?m.value']),
                                      lambda r: ((Corpus.morph_key(r[0], r[1]) or None, (r[0], r[1])) if not c.ignored(r[1]) else (None, None)),
                                      spelled)
    else:
        layer = c.scope_layer(field.scope)
        held = ([['covers', '?s', '?ft'], ['token', '?ft', {'layer': layer}]]
                + target_condition(c, cond, '?ft', field.scope, read=True)) if cond else []
        unit = [c.span('?s', field.layer_id)] + held
        counts, raw = _casefold_tally(c.group(unit, ['?s.value']),
                                      lambda r: ((r[0], r[0]) if r[0] not in (None, '') else (None, None)))
        where = [['token', '?t', {'layer': layer}], ['not', c.span('?s', field.layer_id, value=FILLED), ['covers', '?s', '?t']]]
        where += target_condition(c, cond, '?t', field.scope, read=True)
        empty = c.word_count(where) if field.scope == 'Word' else c.count(where, ['?t'])
    items = sorted(((k, n) for k, n in counts.items() if n >= min_count), key=lambda kv: (-kv[1], kv[0]))
    shown = items[:limit]
    # Document dispersion for the shown items only (a second, narrow query).
    spread: Dict[str, set] = defaultdict(set)
    if what_l in ('wordform', 'word'):
        values = list(dict.fromkeys(v for k, _ in shown for v in raw[k]))
        for chunk in _chunks(values):
            for value, doc, _n in c.group(unit + [['in', '?t.value', chunk]], ['?t.value', '?t.doc']):
                spread[value.casefold()].add(doc)
    elif what_l == 'morpheme':
        # A form is held by many morphemes with different values: each once.
        forms = list(dict.fromkeys(f for k, _ in shown for f, v in raw[k] if f not in (None, '')))
        values = list(dict.fromkeys(v for k, _ in shown for f, v in raw[k] if f in (None, '')))
        held = target_condition(c, cond, '?m', 'Morpheme', read=True)
        for chunk in _chunks(forms):
            for form, doc, _n in c.group([c.morph('?m'), ['in', '?m.metadata.form', chunk]] + held,
                                         ['?m.metadata.form', '?m.doc']):
                spread[form.casefold()].add(doc)
        for chunk in _chunks(values):
            for value, doc, _n in c.group(c.shown_morph('?m') + [['not', c.has_form('?m')], ['in', '?m.value', chunk]]
                                          + held, ['?m.value', '?m.doc']):
                spread[value.casefold()].add(doc)
    else:
        values = [k for k, _ in shown]
        for chunk in _chunks(values):
            for value, doc, _n in c.group(unit + [['in', '?s.value', chunk]], ['?s.value', '?s.doc']):
                spread[value].add(doc)
    if spelled:
        label = {k: _commonest(spelled[k], k) for k in counts}
        items = [(label[k], n) for k, n in items]
        spread = {label.get(k, k): docs for k, docs in spread.items()}
    return items, spread, empty


def q_ngrams(ws: Workspace, field, n: int):
    """(items [(key, n)], spread {key: documents}) for every sequence of ``n``
    adjacent words inside one sentence: their forms (case folded), or the
    values of the word field ``field`` they hold, joined by spaces. Never
    across punctuation: a punctuation token, or punctuation in the text
    between two words, which is where a FLEx import or text typed in the app
    keeps it (H16-IGT-TOOLS-4). One grouped read, and one of the texts."""
    c = ws.corpus
    c.forget_clipping()
    gv = [f'?g{i}' for i in range(n)]
    where: List[Any] = [['seq', {'layer': c.W}, *[['token', {}, 'as', v] for v in gv]], c.sent('?gs')]
    where += [['within', v, '?gs'] for v in gv]
    if field is not None:
        for i, v in enumerate(gv):
            where += [c.span(f'?gv{i}', field.layer_id), ['covers', f'?gv{i}', v]]
        keys = [f'?gv{i}.value' for i in range(n)]
    else:
        keys = [f'{v}.value' for v in gv]
    # The text between each pair of neighbours, by its offsets.
    gaps = [k for i in range(n - 1) for k in (f'{gv[i]}.end', f'{gv[i + 1]}.begin')]
    rows = c.group(where, keys + [f'{gv[0]}.doc'] + gaps)
    texts = _texts(c, {row[n] for row in rows if row[n]})
    counts: Counter = Counter()
    spread: Dict[str, set] = defaultdict(set)
    for row in rows:
        values, doc, k = row[:n], row[n], row[-1]
        if any(v in (None, '') for v in values):
            continue
        if field is None:
            if any(c.ignored(v) for v in values):
                continue
            values = [v.casefold() for v in values]
        offsets = row[n + 1:n + 1 + len(gaps)]
        if any(_punctuated(c, texts.get(doc), offsets[j], offsets[j + 1]) for j in range(0, len(gaps), 2)):
            continue
        key = ' '.join(values)
        counts[key] += k
        spread[key].add(doc)
    items = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return items, spread


def _texts(c, docs) -> Dict[str, str]:
    """{document id: the text body its words are cut from}."""
    out: Dict[str, str] = {}
    docs = sorted(docs)
    for chunk in _chunks(docs):
        for doc, body, _n in c.group([['text', '?x', {'doc': chunk}]], ['?x.doc', '?x.body']):
            if isinstance(body, str):
                # A document has one baseline text, which the words are cut from.
                out.setdefault(doc, body)
    return out


def _punctuated(c, body: Optional[str], begin, end) -> bool:
    """Whether the text from ``begin`` to ``end`` holds punctuation: a
    character the project's ignored-token rule calls punctuation, or any P or
    S character where the project has no such rule."""
    from plaid_client.workflows.igt.ignored import is_letter_like, is_punct_char
    if not isinstance(body, str) or not isinstance(begin, int) or not isinstance(end, int) or end <= begin:
        return False
    cfg = c.p.ignored_cfg
    return any(is_punct_char(ch) and not is_letter_like(ch, cfg) for ch in body[begin:end])


# --- worklist ---------------------------------------------------------------------

def q_review_docs(ws: Workspace, f=None) -> List[str]:
    """Ids of the documents holding a span (of field ``f`` when given) or a
    morpheme that awaits review, for a project-wide confirm."""
    c = ws.corpus
    out: List[str] = []
    for stamp in review_stamps('unverified'):
        layer = f.layer_id if f else '?sl'
        for doc, _n in c.group([['span', '?s', {'layer': layer, 'metadata': stamp}],
                                ['not', ['span', '?s', {'metadata': {'provConfirmed': True}}]]], ['?s.doc']):
            if doc not in out:
                out.append(doc)
        if f is None:
            if c.M:
                for doc, _n in c.group([c.morph('?m', metadata=stamp),
                                        ['not', ['token', '?m', {'metadata': {'provConfirmed': True}}]]], ['?m.doc']):
                    if doc not in out:
                        out.append(doc)
            for doc, _n in c.group([['link', '?l', {'metadata': stamp}],
                                    ['not', ['link', '?l', {'metadata': {'provConfirmed': True}}]]], ['?l.doc']):
                if doc not in out:
                    out.append(doc)
    return out


def q_worklist(ws: Workspace, kind: str, f, lvl: str, user: Optional[str] = None, refs: bool = False):
    """{form: count}, plus {form: examples}: the documents with the most, or
    with ``refs`` (reads held to one document) every reference, in text order.
    For sentence fields the groups are documents."""
    from .project import word_ref
    c = ws.corpus
    names = c.doc_names()
    c.forget_clipping()
    examples: Dict[str, List[str]] = {}

    def at(var: str) -> str:
        """Where each row is: its document, or with ``refs`` the entity itself."""
        return var if refs else f'{var}.doc'

    def ref(eid: str):
        """(text order, reference) of an entity of the held document. A word
        at the morpheme level stands for the morpheme the editor derives."""
        _doc, s, w, m = c.locate(c.document, eid)
        if s is None:
            return None
        if w is None:
            return (s.index, 0, 0), f's{s.index} {s.text[:50]}'
        mi = m.index if m else (1 if lvl == 'morpheme' else 0)
        return (s.index, w.index, mi), word_ref(s, w) + (f'.m{mi}' if mi else '')

    if lvl == 'sentence':
        rows = c.group([c.sent('?t'), ['not', c.span('?s', f.layer_id, value=FILLED), ['covers', '?s', '?t']]], [at('?t')])
        if not refs:
            return {names.get(d, d): n for d, n in rows}, examples
        found = sorted(r for r in (ref(sid) for sid, _n in rows) if r)
        name = names.get(c.document, c.document)
        return ({name: len(found)} if found else {}), {name: [text for _k, text in found]}
    if kind == 'unanalyzed':
        where = [c.word('?w')] + Unanalyzed.clauses(c, '?w')
        counts = c.word_tally(where, '?w')
        by_doc = c.group(where, ['?w.value', at('?w')])
    elif kind in ('unverified', 'contributed'):
        # Distinct words carrying any span, morpheme, or link (their own, a
        # multi-word expression's, or a morpheme's) awaiting review.
        ids: Dict[str, Tuple[str, str]] = {}
        for stamp in review_stamps(kind, user):
            span = ['span', '?s', {'layer': '?sl', 'metadata': stamp}]
            unconfirmed = ['not', ['span', '?s', {'metadata': {'provConfirmed': True}}]]
            link = ['link', '?l', {'metadata': stamp}]
            unconfirmed_link = ['not', ['link', '?l', {'metadata': {'provConfirmed': True}}]]
            for wid, value, doc, _n in c.group([c.word('?w'), span, ['covers', '?s', '?w'], unconfirmed],
                                               ['?w', '?w.value', '?w.doc']):
                ids[wid] = (value, wid if refs else doc)
            for wid, value, doc, _n in c.group([c.word('?w'), link, ['link-token', '?l', '?w'], unconfirmed_link],
                                               ['?w', '?w.value', '?w.doc']):
                ids[wid] = (value, wid if refs else doc)
            if c.M and c.p.morphemes_hidden:
                # With morphemes off only what a word shows of its morphemes
                # awaits review: the link its only morpheme holds for a word
                # with none of its own, and that morpheme's own mark, which
                # confirm takes with it (tools._review_pieces).
                holder = c.sole_in_word('?m', '?w') + [['vocab-link', '?m', '?hv'],
                                                       ['not', ['vocab-link', '?w', '?wv']]]
                for where in (holder + [c.morph('?m', metadata=stamp),
                                        ['not', ['token', '?m', {'metadata': {'provConfirmed': True}}]]],
                              holder + [link, ['link-token', '?l', '?m'], unconfirmed_link]):
                    for wid, value, doc, _n in c.group(where, ['?w', '?w.value', '?w.doc']):
                        ids[wid] = (value, wid if refs else doc)
            elif c.M:
                for wid, value, doc, _n in c.group(c.in_word('?m', '?w') + [c.morph('?m', metadata=stamp),
                                                    ['not', ['token', '?m', {'metadata': {'provConfirmed': True}}]]],
                                                   ['?w', '?w.value', '?w.doc']):
                    ids[wid] = (value, wid if refs else doc)
                for wid, value, doc, _n in c.group(c.in_word('?m', '?w') + [span, ['covers', '?s', '?m'], unconfirmed],
                                                   ['?w', '?w.value', '?w.doc']):
                    ids[wid] = (value, wid if refs else doc)
                for wid, value, doc, _n in c.group(c.in_word('?m', '?w') + [link, ['link-token', '?l', '?m'], unconfirmed_link],
                                                   ['?w', '?w.value', '?w.doc']):
                    ids[wid] = (value, wid if refs else doc)
        counts = Counter()
        by_doc = []
        for value, doc in ids.values():
            if c.ignored(value):
                continue
            counts[value.casefold()] += 1
            by_doc.append((value, doc, 1))
    elif lvl == 'word':
        if kind == 'unlinked':
            # With morphemes off a word shows its only morpheme's link as its
            # own, so a word showing one is linked (project.shown_link_holder).
            where = [c.word('?w'), ['not', c.shows_link('?w')] if c.p.morphemes_hidden
                     else ['not', ['vocab-link', '?w', '?v']]]
        else:
            where = [c.word('?w'), ['not', c.span('?s', f.layer_id, value=FILLED), ['covers', '?s', '?w']]]
        counts = c.word_tally(where, '?w')
        by_doc = c.group(where, ['?w.value', at('?w')])
    else:
        if kind == 'unlinked':
            # A formless morpheme beside others is a gap (shown_morph), not
            # one under its word's surface.
            where = c.in_word('?m', '?w') + c.shown_morph('?m') + [
                ['not', ['vocab-link', '?m', '?v']], ['not', ['vocab-link', '?w', '?v2']]]
            bare = c.bare_word('?w') + [['not', ['vocab-link', '?w', '?v2']]]
        else:
            where = c.shown_morph('?m') + [['not', c.span('?s', f.layer_id, value=FILLED), ['covers', '?s', '?m']]]
            bare = c.bare_word('?w')
        rows = c.group(where, ['?m.metadata.form', '?m.value', at('?m')])
        # A word nobody has segmented has the derived morpheme the editor
        # shows (the whole word), with no value and no link of its own.
        rows += [(None, value, doc, n) for value, doc, n in c.group(bare, ['?w.value', at('?w')])]
        counts = Counter()
        by_doc = []
        for form, value, doc, n in rows:
            key = Corpus.morph_key(form, value)
            if not key or c.ignored(value):  # a punctuation token's morpheme is not work
                continue
            counts[key] += n
            by_doc.append((key, doc, n))
    docs_of: Dict[str, Counter] = defaultdict(Counter)
    for value, doc, n in by_doc:
        if value:
            docs_of[value.casefold()][doc] += n
    for key, dc in docs_of.items():
        if refs and c.ignored(key):
            # A punctuation token is no work, and no reading holds one.
            examples[key] = []
            continue
        if refs:
            examples[key] = [text for _k, text in sorted(r for r in map(ref, dc) if r)]
        else:
            examples[key] = [plain_quote(names.get(d, d)) for d, _ in dc.most_common(3)]
    return dict(counts), examples


# --- corpus_stats ------------------------------------------------------------------

def q_corpus_numbers(ws: Workspace, per_doc: bool):
    """The numbers ``corpus_stats`` reports, from grouped queries: one dict
    (project-wide) or ``{doc_id: dict}``. ``longest`` is not computed here."""
    c = ws.corpus
    p = c.p
    c.forget_clipping()
    fields = list(p.fields.values())

    def fresh():
        return {'sentences': 0, 'words': 0, 'forms': 0, 'hapax': 0, 'morphemes': 0, 'morpheme_forms': 0,
                'morpheme_hapax': 0, 'analyzed': 0, 'linked': 0, 'ttr': 0.0, 'longest': [],
                **{f'field:{f.name}': [0, 0] for f in fields}}

    rows: Dict[str, dict] = defaultdict(fresh)
    key = (lambda d: d) if per_doc else (lambda d: '*')
    # sentences
    for doc, n in c.group([c.sent('?t')], ['?t.doc']):
        rows[key(doc)]['sentences'] += n
    # words: (doc, form) pairs when per document, else forms
    forms: Dict[str, Counter] = defaultdict(Counter)
    if per_doc:
        for doc, value, n in c.group([c.word('?t')], ['?t.doc', '?t.value']):
            if value and not c.ignored(value):
                forms[doc][value.casefold()] += n
    else:
        forms['*'] = c.word_tally([c.word('?t')])
    for k, tally in forms.items():
        r = rows[k]
        r['_forms'] = tally
        r['words'] = sum(tally.values())
        r['forms'] = len(tally)
        r['hapax'] = sum(1 for n in tally.values() if n == 1)
        r['ttr'] = (r['forms'] / r['words']) if r['words'] else 0.0
    # morphemes, none with morphemes off, as the grid draws none
    if c.M and not p.morphemes_hidden:
        mforms: Dict[str, Counter] = defaultdict(Counter)
        group = ['?m.doc', '?m.metadata.form', '?m.value'] if per_doc else ['?m.metadata.form', '?m.value']
        # A formless morpheme beside others is a gap, not a form (shown_morph).
        for row in c.group(c.shown_morph('?m'), group):
            doc = row[0] if per_doc else '*'
            if c.ignored(row[-2]):
                continue
            mforms[doc][Corpus.morph_key(row[-3], row[-2])] += row[-1]
        # Every morpheme counts, a gap among them.
        totals: Counter = Counter()
        for doc, value, n in c.group([c.morph('?m')], ['?m.doc', '?m.value']):
            if not c.ignored(value):
                totals[doc if per_doc else '*'] += n
        for k in totals:
            rows[k]['morphemes'] = totals[k]
        for k, tally in mforms.items():
            r = rows[k]
            r['_mforms'] = tally
            r['morpheme_forms'] = len([f for f in tally if f])
            r['morpheme_hapax'] = sum(1 for f, n in tally.items() if f and n == 1)
    # analyzed = words - unanalyzed
    unan = [c.word('?w')] + Unanalyzed.clauses(c, '?w')
    for row in c.group(unan, ['?w.doc', '?w.value'] if per_doc else ['?w.value']):
        value = row[-2]
        if value and not c.ignored(value):
            rows[key(row[0]) if per_doc else '*']['unanalyzed'] = rows[key(row[0]) if per_doc else '*'].get('unanalyzed', 0) + row[-1]
    for r in rows.values():
        r['analyzed'] = r['words'] - r.pop('unanalyzed', 0)
    # linked words
    if p.vocabs:
        linked: Dict[str, set] = defaultdict(set)
        # With morphemes off a word is linked by the link its chip shows, as
        # worklist counts it (Corpus.shows_link), never by a hidden one.
        ways = ([[c.word('?w'), c.shows_link('?w')]] if p.morphemes_hidden else
                [[c.word('?w'), ['vocab-link', '?w', '?v']],
                 *([c.in_word('?m', '?w') + [['vocab-link', '?m', '?v']]] if c.M else [])])
        for where in ways:
            for wid, value, doc, _n in c.group(where, ['?w', '?w.value', '?w.doc']):
                if not c.ignored(value):
                    linked[key(doc)].add(wid)
        for k, ids in linked.items():
            rows[k]['linked'] = len(ids)
    # field coverage
    # A value on an ignored token is left out, as the token is (q_field_fill).
    for f in fields:
        token = {'Word': c.word, 'Morpheme': c.morph if c.M else None}.get(f.scope)
        if token is None:
            for doc, n in c.group([c.span('?s', f.layer_id), ['!=', '?s.value', '']], ['?s.doc']):
                rows[key(doc)][f'field:{f.name}'][0] += n
            continue
        for doc, value, n in c.group([c.span('?s', f.layer_id), ['!=', '?s.value', ''], ['covers', '?s', '?t'],
                                      token('?t')], ['?s.doc', '?t.value']):
            if not c.ignored(value):
                rows[key(doc)][f'field:{f.name}'][0] += n
    for k, r in rows.items():
        for f in fields:
            of = r['sentences'] if f.scope == 'Sentence' else r['words'] if f.scope == 'Word' else r['morphemes']
            r[f'field:{f.name}'] = (r[f'field:{f.name}'][0], of)
    if per_doc:
        return dict(rows)
    return rows['*']


def _empty_numbers(project):
    return {'sentences': 0, 'words': 0, 'forms': 0, 'hapax': 0, 'morphemes': 0, 'morpheme_forms': 0,
            'morpheme_hapax': 0, 'analyzed': 0, 'linked': 0, 'ttr': 0.0, 'longest': [],
            **{f'field:{f.name}': (0, 0) for f in project.fields.values()}}


q_corpus_numbers.empty = _empty_numbers


# --- concordance -------------------------------------------------------------------

def concordance_where(c: Corpus, pattern: str, where_l: str, field, regex: bool, case_sensitive: bool = False):
    """(clauses, the hit's morpheme variable or None) for a concordance's
    occurrences: ``?w`` is the word, ``?m`` the morpheme hit when it is one.
    The clauses are held to the ids of what the pattern matches, found in
    one read (:func:`_pinned`): the pattern runs over text no index serves,
    and the hits and the tallies make about ten reads. [] when nothing
    matches."""
    spec = rx(pattern, regex=regex, whole=not regex, case_sensitive=case_sensitive)
    if where_l == 'baseline':
        return _pinned(c, [c.word('?w', value=spec)], '?w', [c.word('?w')]), None
    if where_l == 'morpheme':
        return _pinned(c, c.morph_form_clauses('?m', spec) + c.in_word('?m', '?w'), '?m',
                       c.in_word('?m', '?w')), '?m'
    if field.scope == 'Word':
        rest, mvar = [['covers', '?s', '?w'], c.word('?w')], None
    else:
        rest, mvar = [['covers', '?s', '?m']] + c.in_word('?m', '?w'), '?m'
    return _pinned(c, [c.span('?s', field.layer_id, value=spec)] + rest, '?s',
                   [c.span('?s', field.layer_id)] + rest), mvar


def q_concordance_hits(ws: Workspace, where: List[Any], mvar: Optional[str], where_l: str, limit: int):
    """[(doc, sentence, word, hit morpheme|None)] for the shown occurrences
    of ``where`` (:func:`concordance_where`), ordered by document and
    position, the total number of occurrences, and whether the per-call
    document budget stopped the hits short of the limit."""
    c = ws.corpus
    if not where:
        return [], 0, False
    if mvar is None:
        total = c.word_count(where, '?w') if where_l == 'baseline' else c.count(where, ['?w'])
        rows = c.entities(where, ['?w'], limit * 2 if where_l == 'baseline' else limit, [['?w.doc'], ['?w.begin']],
                          sample=True)
        picks = [(r[0], None) for r in rows]
    else:
        total = c.count(where, ['?m'])
        rows = c.entities(where, ['?w', '?m'], limit, [['?w.doc'], ['?w.begin'], ['?m.precedence']], sample=True)
        picks = [(r[0], r[1]) for r in rows]
    hits = []
    loaded = set()
    cut = False
    for went, ment in picks:
        if not isinstance(went, dict) or (where_l == 'baseline' and c.ignored(went.get('value'))):
            continue
        if not c.may_load(went['document'], loaded):
            cut = True
            break
        doc, s, w, _ = c.locate(went['document'], went['id'])
        if w is None:
            continue
        hit = None
        if isinstance(ment, dict):
            hit = next((m for m in w.morphemes if m.id == ment['id']), None)
            if hit is None:
                continue
        hits.append((doc, s, w, hit))
        if len(hits) >= limit:
            break
    return hits, total, cut


#: The most punctuation tokens in a row a concordance's neighbour is read past.
PUNCT_RUN = 4


def q_concordance_tally(ws: Workspace, where: List[Any], wvar: str, mvar: Optional[str], top: int = 25):
    """The tallies a concordance gives over EVERY occurrence ``where`` finds,
    not the ones shown (survey item 10), each one grouped read: the hit's own
    values per field (a morpheme hit's morpheme fields, a word hit's word
    fields), the words it occurs in (by form, and slot for a morpheme), and
    the word before and after (``#`` at a sentence edge). Lines to print."""
    c = ws.corpus
    p = c.p
    hit = mvar or wvar
    total = c.count(where, [hit])
    lines: List[str] = []
    scope = 'Morpheme' if mvar else 'Word'
    own: Dict[str, Counter] = defaultdict(Counter)
    for layer, value, n in c.group(where + [['span', '?ts', {'layer': '?tl'}], ['covers', '?ts', hit]],
                                   ['?tl', '?ts.value']):
        f = p.field_by_layer(layer)
        if f is not None and f.scope == scope and value not in (None, ''):
            own[f.name][value] += n
    for f in p.fields_by_scope(scope):
        cnt = own.get(f.name) or Counter()
        blank = total - sum(cnt.values())
        if blank > 0:
            cnt['(blank)'] += blank
        if cnt:
            lines.append(f'The hit\'s own {f.name}: ' + ', '.join(f'{v} {k}' for v, k in cnt.most_common(top))
                         + (f', and {len(cnt) - top} more values' if len(cnt) > top else '') + '.')
    words: Counter = Counter()
    if mvar:
        for form, prec, n in c.group(where, [f'{wvar}.value', f'{mvar}.precedence']):
            if form:
                words[f'{form.casefold()} m{prec or 1}'] += n
    else:
        for form, n in c.group(where, [f'{wvar}.value']):
            if form:
                words[form.casefold()] += n
    if words and (mvar or len(words) > 1):
        lines.append('In words' + (' (form, slot)' if mvar else '') + ': '
                     + ', '.join(f'{k} {n}' for k, n in words.most_common(top))
                     + (f', and {len(words) - top} more' if len(words) > top else '') + '.')
    # The neighbour is the nearest word, past any punctuation token, as the
    # occurrence lines show it (H16-REVIEW-4): the punctuation the corpus
    # holds may stand between, up to PUNCT_RUN tokens of it (the engine takes
    # only a bounded run), and a row naming punctuation is the same
    # occurrence again.
    # Read one distance at a time, the next only while some occurrence's
    # neighbour at this one is punctuation: one read with a `rep` of up to
    # PUNCT_RUN tokens cost 6 to 10 s on Kalamang whatever the hits
    # (H17-ASSIST-6), and most occurrences have a word right beside them.
    # At distance k the tokens between are punctuation, so an occurrence's
    # nearest word is counted at one distance only.
    skip = sorted({v for v, _n in c.group([c.word('?pt')], ['?pt.value']) if v and c.ignored(v)})
    for label, first in (('Word before', True), ('Word after', False)):
        near: Counter = Counter()
        for k in range(PUNCT_RUN + 1):
            gap = [['token', {'value': skip}]] * k
            pair = [['token', {}, 'as', '?nb'], *gap, ['token', {}, 'as', wvar]] if first else \
                [['token', {}, 'as', wvar], *gap, ['token', {}, 'as', '?nb']]
            further = 0
            # The neighbour is in the hit's sentence when it begins (ends) in
            # it: a compare, where a second `within` cost 4 of a read's 4.3 s
            # on 48,000 words with a word in every sentence.
            inside = ['>=', '?nb.begin', '?ns.begin'] if first else ['<=', '?nb.end', '?ns.end']
            for form, n in c.group(where + [['seq', {'layer': c.W}, *pair], c.sent('?ns'),
                                            ['within', wvar, '?ns'], inside], ['?nb.value']):
                if form and not c.ignored(form):
                    near[form.casefold()] += n
                elif form:
                    further += n
            if not further or not skip:
                break
        edge = total - sum(near.values())
        if edge > 0:
            near['#'] += edge
        if near:
            lines.append(f'{label}: ' + ', '.join(f'{k} {n}' for k, n in near.most_common(top))
                         + (f', and {len(near) - top} more' if len(near) > top else '') + '.')
    return lines


# --- analyses_of --------------------------------------------------------------------

def _tally_line(label: str, pairs, fmt=lambda k: k) -> Optional[str]:
    pairs = [(k, n) for k, n in pairs if k not in (None, '')]
    if not pairs:
        return None
    return f'  {label}: ' + ', '.join(f'{fmt(k)} ({n})' for k, n in sorted(pairs, key=lambda kv: (-kv[1], str(kv[0]))))


#: The references analyses_of(value=...) lists per form and level.
VALUE_REFS = 60


def _value_refs(ws: Workspace, where: List[Any], var: str, value: str, morpheme: bool) -> List[str]:
    """The lines naming every occurrence ``where`` finds (``var`` its word or
    morpheme), as references grouped by document, up to :data:`VALUE_REFS`
    and the documents a call may load, each cut said with how to see the
    rest (survey item 7)."""
    from .project import word_ref
    c = ws.corpus
    n = c.count(where, [var])
    what = 'morpheme' if morpheme else 'word'
    if not n:
        return [f'  With the value {qv(value)}: none.']
    rows = c.entities(where, [var], VALUE_REFS + 1, [[f'{var}.doc'], [f'{var}.begin']])
    by_doc: Dict[str, List[str]] = {}
    left: Counter = Counter()
    loaded: set = set()
    shown = 0
    for row in rows[:VALUE_REFS]:
        ent = row[0]
        if not isinstance(ent, dict):
            continue
        d = ent['document']
        if not c.may_load(d, loaded):
            left[d] += 1
            continue
        _doc, s, w, m = c.locate(d, ent['id'])
        if w is None:
            continue
        by_doc.setdefault(d, []).append(word_ref(s, w) + (f'.m{m.index}' if morpheme and m else ''))
        shown += 1
    lines = [f'  With the value {qv(value)}: {n} {what}{"s" if n != 1 else ""}'
             + (f', the first {shown} by document:' if shown < n else ':')]
    for d, refs in by_doc.items():
        lines.append(f'    {c.tag(d)}' + ' '.join(refs))
    if shown < n:
        lines.append(f'    {n - shown} more' + (' (' + ', '.join(f'{plain_quote(c.ref_name(d))} {k}' for d, k in left.most_common())
                                                 + ')' if left else '')
                     + ': name a document to list them.')
    return lines


def _with_value(c: Corpus, var: str, spec: Dict[str, Any], morpheme: bool) -> List[Any]:
    """``var`` (a word, or a morpheme) holds ``spec`` in some field. A word
    also holds what any of its morphemes holds, but with morphemes off,
    where the grid draws none."""
    own = [['span', '?vs', {'layer': '?vl', 'value': spec}], ['covers', '?vs', var]]
    if morpheme or not c.M or c.p.morphemes_hidden:
        return own
    inner = c.in_word('?vm', var, 'v') + [['span', '?vs2', {'layer': '?vl2', 'value': spec}], ['covers', '?vs2', '?vm']]
    return [['or', own, inner]]


#: The most hits of one form whose ids analyses_of holds its reads to.
PIN_MAX = 20000


def _pinned(c: Corpus, where: List[Any], var: str, bare: List[Any]) -> List[Any]:
    """``where`` as the clauses ``bare`` held to the ids of the ``var`` it
    finds, found in one read, or [] when it finds none. The form's regex
    runs over text no index serves, so every read that carried it scanned
    the project again: about a dozen scans a form, minutes for a sentence
    on a large project. A form with more hits than :data:`PIN_MAX` keeps
    ``where`` as it is."""
    res = c.run({'find': [var], 'where': where, 'limit': PIN_MAX})
    if res.get('truncated'):
        return where
    ids = [row[0] for row in res.get('results') or []]
    return bare + [['in', f'{var}.id', ids]] if ids else []


def q_analyses_of(ws: Workspace, form: str, found: List[int], value: Optional[str] = None) -> str:
    """Precedent tallies for a form, from grouped queries: per field, per
    morpheme slot, links, and a few rendered examples. The occurrences
    tallied are added to ``found``. With ``value``, the references of the
    occurrences holding that value in a field, so a minority analysis can be
    reviewed or planned from."""
    from .project import render_word, word_ref
    c = ws.corpus
    p = c.p
    spec = rx(form, whole=True)
    vspec = rx(value, whole=True, case_sensitive=True) if value else None
    # With morphemes off the word is all the grid draws: no segmentation, no
    # morpheme field, no morpheme link and no morpheme of the form, and its
    # link the one its chip shows (project.shown_link_holder).
    hidden = p.morphemes_hidden
    item_form: Dict[str, str] = {}
    for v in p.vocabs:
        for it in ws.lexicon(v):
            item_form[it['id']] = ws.entry_address(it['id'], it.get('form') or '')
    lines: List[str] = []

    def examples(where, find, order):
        out = []
        for row in c.entities(where, find, 3, order, sample=True):
            ent = row[0]
            if not isinstance(ent, dict):
                continue
            doc, s, w, _ = c.locate(ent['document'], ent['id'])
            if w is not None:
                out.append(f'    {c.tag(doc.id)}{word_ref(s, w)} {render_word(w, p, name=ws.link_name)[len(w.ref) + 1:]}')
        return out

    # the word
    word = _pinned(c, [c.word('?w', value=spec)], '?w', [c.word('?w')])
    n = c.word_count(word, '?w') if word else 0
    found.append(n)
    if not n:
        lines.append(f'Word "{form}": no occurrences.')
    else:
        lines.append(f'Word "{form}": {n} occurrence{"s" if n != 1 else ""}.')
        # One query for every word field: spans on any layer covering the word.
        per_field: Dict[str, Counter] = defaultdict(Counter)
        for layer, v, k in c.group(word + [['span', '?s', {'layer': '?sl'}], ['covers', '?s', '?w']], ['?sl', '?s.value']):
            f = p.field_by_layer(layer)
            if f and v not in (None, ''):
                per_field[f.name][v] += k
        for f in p.fields_by_scope('Word'):
            line = _tally_line(f.name, per_field.get(f.name, {}).items())
            if line:
                lines.append(line)
        if c.M and not hidden:
            slots: Dict[int, Counter] = defaultdict(Counter)
            for prec, mform, mvalue, mtype, k in c.typed_group(word + c.in_word('?m', '?w'),
                                                              ['?m.precedence', '?m.metadata.form', '?m.value']):
                key = Corpus.morph_key(mform, mvalue) + (f' ({mtype})' if mtype else '')
                slots[prec or 0][key] += k
            if slots:
                lines.append('  Segmentation by slot: ' + '; '.join(
                    f'm{prec}: ' + ', '.join(f'{k} ({n2})' for k, n2 in sorted(cnt.items(), key=lambda kv: (-kv[1], kv[0])))
                    for prec, cnt in sorted(slots.items())))
            # One query for every morpheme field, by slot.
            fslots: Dict[str, Dict[int, Counter]] = defaultdict(lambda: defaultdict(Counter))
            for layer, prec, svalue, k in c.group(word + c.in_word('?m', '?w') + [['span', '?s', {'layer': '?sl'}], ['covers', '?s', '?m']],
                                                  ['?sl', '?m.precedence', '?s.value']):
                f = p.field_by_layer(layer)
                if f and svalue not in (None, ''):
                    fslots[f.name][prec or 0][svalue] += k
            for f in p.fields_by_scope('Morpheme'):
                if fslots.get(f.name):
                    lines.append(f'  {f.name} by slot: ' + '; '.join(
                        f'm{prec}: ' + ', '.join(f'{k} ({n2})' for k, n2 in sorted(cnt.items(), key=lambda kv: (-kv[1], kv[0])))
                        for prec, cnt in sorted(fslots[f.name].items())))
        if p.vocabs:
            # A word's own links only: a link over several words (a multi-word
            # expression) is not what this word was linked to, as in the
            # editor's precedent (plaid-igt linkPrecedentQueries, H2-14-2).
            own_links = [['link-token', '?l', '?w'], ['link-item', '?l', '?v'],
                   ['not', ['link-token', '?l', '?w2'], ['precedes*', '?w', '?w2']],
                   ['not', ['link-token', '?l', '?w2'], ['precedes*', '?w2', '?w']]]
            links: Counter = Counter()
            for iid, k in c.group(word + own_links, ['?v']):
                links[iid] += k
            if hidden:
                for iid, k in c.group(word + c.sole_in_word('?m', '?w') + [['vocab-link', '?m', '?v'],
                                                                           ['not', ['vocab-link', '?w', '?wv']]],
                                      ['?v']):
                    links[iid] += k
            line = _tally_line('Links', links.items(), lambda iid: item_form.get(iid, iid))
            if line:
                lines.append(line)
            if c.M and not hidden:
                line = _tally_line('Morpheme links', ((f'm{prec}:{item_form.get(iid, iid)}', k) for prec, iid, k in
                                                      c.group(word + c.in_word('?m', '?w') + [['vocab-link', '?m', '?v']], ['?m.precedence', '?v'])))
                if line:
                    lines.append(line)
        lines.append('  Examples:')
        lines.extend(examples(word, ['?w'], [['?w.doc'], ['?w.begin']]))
        if value:
            lines.extend(_value_refs(ws, word + _with_value(c, '?w', vspec, False), '?w', value, False))
    # the morpheme
    if c.M and not hidden:
        morph = _pinned(c, c.morph_form_clauses('?m', spec) + c.in_word('?m', '?w'), '?m',
                        c.in_word('?m', '?w'))
        n = c.count(morph, ['?m']) if morph else 0
        found.append(n)
        if not n:
            lines.append(f'Morpheme "{form}": no occurrences.')
        else:
            lines.append(f'Morpheme "{form}": {n} occurrence{"s" if n != 1 else ""}.')
            # Containing words, type and slot from one grouped query. Every
            # morpheme field from one more.
            words_t: Counter = Counter()
            types_t: Counter = Counter()
            slots_t: Counter = Counter()
            for wv, prec, mtype, k in c.typed_group(morph, ['?w.value', '?m.precedence']):
                if wv:
                    words_t[wv.casefold()] += k
                if mtype:
                    types_t[mtype] += k
                slots_t[f'm{prec}'] += k
            line = _tally_line('In words', words_t.items())
            if line:
                lines.append(line)
            per_field = defaultdict(Counter)
            for layer, v, k in c.group(morph + [['span', '?s', {'layer': '?sl'}], ['covers', '?s', '?m']], ['?sl', '?s.value']):
                f = p.field_by_layer(layer)
                if f and v not in (None, ''):
                    per_field[f.name][v] += k
            for f in p.fields_by_scope('Morpheme'):
                line = _tally_line(f.name, per_field.get(f.name, {}).items())
                if line:
                    lines.append(line)
            line = _tally_line('Type', types_t.items())
            if line:
                lines.append(line)
            line = _tally_line('Slot', slots_t.items())
            if line:
                lines.append(line)
            if p.vocabs:
                line = _tally_line('Links', ((iid, k) for iid, k in c.group(morph + [['vocab-link', '?m', '?v']], ['?v'])),
                                   lambda iid: item_form.get(iid, iid))
                if line:
                    lines.append(line)
            lines.append('  Examples:')
            lines.extend(examples(morph, ['?w', '?m'], [['?w.doc'], ['?w.begin']]))
            if value:
                lines.extend(_value_refs(ws, morph + _with_value(c, '?m', vspec, True), '?m', value, True))
    return '\n'.join(lines)


# --- check_consistency ---------------------------------------------------------------

def q_consistency(ws: Workspace, f):
    """(values Counter, by_form {form: Counter}, unlinked (n, examples), linked_empty (n, examples))."""
    from .project import word_ref
    ws.corpus.forget_clipping()
    c = ws.corpus
    layer = c.scope_layer(f.scope)
    values: Counter = Counter()
    for v, n in c.group([c.span('?s', f.layer_id)], ['?s.value']):
        if v not in (None, ''):
            values[v] += n
    by_form: Dict[str, Counter] = {}
    unlinked = (0, [])
    linked_empty = (0, [])
    if f.scope == 'Sentence':
        return values, by_form, unlinked, linked_empty
    unit = ['token', '?u', {'layer': layer}]
    covered = [c.span('?s', f.layer_id), ['covers', '?s', '?u'], unit]
    if f.scope == 'Word':
        for form, v, n in c.group(covered, ['?u.value', '?s.value']):
            if v not in (None, '') and form and not c.ignored(form):
                by_form.setdefault(form.casefold(), Counter())[v] += n
    else:
        for mform, value, v, n in c.group(covered, ['?u.metadata.form', '?u.value', '?s.value']):
            if v not in (None, '') and not c.ignored(value):
                by_form.setdefault(Corpus.morph_key(mform, value), Counter())[v] += n
    if not c.p.vocabs:
        return values, by_form, unlinked, linked_empty

    def examples(where, find, fmt):
        out = []
        for row in c.entities(where, find, 15, [['?u.doc'], ['?u.begin']], sample=True):
            ent = row[0]
            if not isinstance(ent, dict):
                continue
            doc, s, w, m = c.locate(ent['document'], ent['id'])
            if w is None:
                continue
            ref = f'{c.tag(doc.id)}{word_ref(s, w)}' + (f'.m{m.index}' if m else '')
            out.append(fmt(ref, m or w, row))
        return out
    # With morphemes off a word is linked by the link its chip shows
    # (project.shown_link_holder), as every other read counts it. Such a
    # project has no morpheme field.
    hidden = c.p.morphemes_hidden
    linked = c.shows_link('?u') if hidden else ['vocab-link', '?u', '?v']
    where = covered + [['!=', '?s.value', ''], ['not', linked]]
    n = c.count(where, ['?u'])
    unlinked = (n, examples(where, ['?u', '?s'], lambda ref, u, row: f'{ref} {u.form if f.scope == "Morpheme" else u.surface} ({row[1].get("value")})') if n else [])
    where = [unit, linked, ['not', c.span('?s', f.layer_id, value=FILLED), ['covers', '?s', '?u']]]
    n = c.count(where, ['?u'])
    from .project import shown_link_holder
    from .reads import linked_form
    holder = (lambda u: shown_link_holder(u) if f.scope == 'Word' else u) if hidden else (lambda u: u)
    linked_empty = (n, examples(where, ['?u'], lambda ref, u, row: f'{ref} {u.form if f.scope == "Morpheme" else u.surface} → {linked_form(holder(u), c.ws.link_name)}') if n else [])
    return values, by_form, unlinked, linked_empty


# --- check_lexicon --------------------------------------------------------------------

def q_lexicon_usage(ws: Workspace, vocabs: List[dict], items: Dict[str, dict]):
    """(uses, use_docs, corpus_gloss, gloss_items, stale, stale_docs,
    not_shown) for check_lexicon, from grouped queries over the links of the
    given lexicons. ``stale_docs`` is a document holding each stale pair.
    ``uses`` and ``use_docs`` count every stored link, so an entry anything
    links to is never called unused, and ``not_shown`` is how many of them
    sit on morphemes not shown while morphemes are off (0 with them on)."""
    from .stats import _note_stale
    c = ws.corpus
    c.forget_clipping()
    p = c.p
    gm, gw = p.gloss_field('Morpheme'), p.gloss_field('Word')
    uses: Counter = Counter()
    use_docs: Dict[str, set] = defaultdict(set)
    corpus_gloss: Dict[str, Counter] = defaultdict(Counter)
    gloss_items: Dict[str, set] = defaultdict(set)
    stale: Counter = Counter()
    stale_docs: Dict[tuple, str] = {}
    # Each level: what holds the link, the gloss field read on it, the
    # token that field covers, and what its links count as. With
    # morphemes off a link's gloss is read as the word's chip shows it
    # (project.shown_link_holder): its own, or its only morpheme's for a
    # word with none, with the word's gloss. Every morpheme link is a use
    # all the same: an entry a hidden morpheme links to is in use, and a
    # delete of it would take that link.
    hidden = p.morphemes_hidden
    sole = c.sole_in_word('?t', '?ws', 'lu') + [['not', ['vocab-link', '?ws', '?wsv']]] if hidden else []
    levels = [([c.word('?t')], gw, '?t', 'use')]
    if hidden:
        levels += [([c.morph('?t')], None, '?t', 'morpheme'), ([c.morph('?t')] + sole, gw, '?ws', 'shown')]
    elif c.M:
        levels.append(([c.morph('?t')], gm, '?t', 'use'))
    morph_uses = shown_uses = 0
    for v in vocabs:
        base = [['vocab', '?v', {'layer': v['id']}], ['vocab-link', '?t', '?v']]
        for tok, gloss_field, glossed, kind in levels:
            where = base + tok
            for iid, n in c.group(where, ['?v']):
                if iid not in items:
                    continue
                if kind == 'shown':
                    shown_uses += n
                    continue
                uses[iid] += n
                if kind == 'morpheme':
                    morph_uses += n
            if kind != 'shown':
                for iid, doc, _n in c.group(where, ['?v', '?t.doc']):
                    if iid in items:
                        use_docs[iid].add(doc)
            if gloss_field:
                for iid, value, n in c.group(where + [c.span('?s', gloss_field.layer_id), ['covers', '?s', glossed]],
                                             ['?v', '?s.value']):
                    if iid in items and value not in (None, ''):
                        corpus_gloss[iid][value] += n
                        gloss_items[value].add(iid)
        # Stale links, link by link through the link entity: a multi-word
        # expression's form is its members' surfaces in text order, exactly
        # as the editor shows it.
        per_link: Dict[str, tuple] = {}
        item_links = [['vocab', '?v', {'layer': v['id']}], ['link-item', '?l', '?v'], ['link-token', '?l', '?t']]
        for iid, lid, value, begin, doc, _n in c.group(item_links + [c.word('?t')],
                                                       ['?v', '?l', '?t.value', '?t.begin', '?t.doc']):
            if iid in items and value is not None and not c.ignored(value):
                per_link.setdefault(lid, (iid, [], doc))[1].append((begin, value))
        if hidden:
            # The form a shown link is seen on is its word's.
            for iid, lid, value, begin, doc, _n in c.group(item_links + [c.morph('?t')] + sole,
                                                           ['?v', '?l', '?ws.value', '?ws.begin', '?t.doc']):
                if iid in items and value is not None and not c.ignored(value):
                    per_link.setdefault(lid, (iid, [], doc))[1].append((begin, value))
        elif c.M:
            for iid, lid, form, value, doc, _n in c.group(item_links + [c.morph('?t')],
                                                          ['?v', '?l', '?t.metadata.form', '?t.value', '?t.doc']):
                raw = form if form not in (None, '') else (value or '')
                if iid in items and raw and not c.ignored(value):
                    per_link.setdefault(lid, (iid, [], doc))[1].append((0, raw))
        for iid, parts, doc in per_link.values():
            key = _note_stale(stale, items[iid], ' '.join(f for _b, f in sorted(parts)))
            if key:
                stale_docs.setdefault(key, doc)
    return uses, use_docs, corpus_gloss, gloss_items, stale, stale_docs, morph_uses - shown_uses


# --- sequence_search ----------------------------------------------------------------

def q_sequence(ws: Workspace, sequence: List[Dict[str, Any]], adjacent: bool, regex: bool, limit: int):
    """[(doc, sentence, [matched word ids])] for the first match in each of
    the shown sentences, the number of matching sentences, the condition keys
    a word field and a morpheme field share, and how many documents the shown
    ones come from when the document budget ended the list, else None."""
    c = ws.corpus
    p = c.p
    n = len(sequence)
    ws.corpus.forget_clipping()
    wvars = [f'?w{i}' for i in range(n)]
    extra: List[Any] = []
    shared: List[str] = []
    token_cons: List[Dict[str, Any]] = []
    for i, cond in enumerate(sequence):
        cons, more, both = word_condition(c, cond, wvars[i], str(i), regex)
        extra += more
        shared += both
        token_cons.append(cons)
    # A word igt leaves out (punctuation with a token of its own) is never
    # an element, and between two adjacent ones it is skipped, as text with
    # no token (REV8-PUNCT-4).
    skip = ignored_values(c)
    where: List[Any] = []
    if adjacent and skip:
        # Each word after the one before it, with no word that is shown
        # between them, as a Search tab pattern reads adjacency. A `seq` with a
        # run of punctuation in each gap ran out of the engine's time on two
        # words of a 50,000-word project.
        for i, cons in enumerate(token_cons):
            where.append(c.word(wvars[i], **cons))
            if i:
                gap = f'?gap{i}'
                where += [['precedes*', wvars[i - 1], wvars[i]],
                          ['not', c.word(gap), ['precedes*', wvars[i - 1], gap], ['precedes*', gap, wvars[i]],
                           ['not', c.word(gap, value=skip)]]]
    elif adjacent:
        seq: List[Any] = ['seq', {'layer': c.W}]
        for i, cons in enumerate(token_cons):
            seq.append(['token', cons, 'as', wvars[i]])
        where.append(seq)
    else:
        for i, cons in enumerate(token_cons):
            where.append(c.word(wvars[i], **cons))
            if i:
                where.append(['precedes*', wvars[i - 1], wvars[i]])
    where += extra
    for v in wvars:
        where += shown_word(c, v, skip)
    where += [c.sent('?sent')] + [['within', v, '?sent'] for v in wvars]
    total = c.count(where, ['?sent'])
    order = [['?sent.doc'], ['?sent.begin']] + [[f'{v}.begin'] for v in wvars]
    rows = c.entities(where, ['?sent'] + wvars, limit * 4, order, sample=True)
    out = []
    stopped = None
    seen = set()
    loaded = set()
    for row in rows:
        sent = row[0]
        if not isinstance(sent, dict) or sent['id'] in seen:
            continue
        seen.add(sent['id'])
        if not c.may_load(sent['document'], loaded):
            stopped = len({d.id for d, _s, _w in out})
            break
        doc, s, _, _ = c.locate(sent['document'], sent['id'])
        if s is None:
            continue
        out.append((doc, s, [w['id'] for w in row[1:] if isinstance(w, dict)]))
        if len(out) >= limit:
            break
    return out, total, list(dict.fromkeys(shared)), stopped


def word_condition(c: Corpus, cond: Dict[str, Any], wvar: str, tag: str, regex: bool = False,
                   read: bool = True):
    """One word's conditions, as a sequence_search step takes them (``{"form":
    "di"}``, ``{"Gloss": "CAUS"}``): (constraints on the word token itself,
    the clauses that tie morphemes and spans to it, and the keys a word field
    and a morpheme field share, which match either). Whole values, ignoring
    case, unless ``regex``. ``tag`` keeps the variables of several words
    apart. sequence_search and the ``where`` of the corpus-wide plan tools
    read conditions here, so they take the same keys. With morphemes off a
    condition on a morpheme is refused: a read's with the read line, a
    plan tool's (``read`` False) with the line every change gives."""
    if not isinstance(cond, dict) or not cond:
        raise ToolError('A condition is an object of keys and values, e.g. {"form": "di"} or {"Gloss": "CAUS"}.',
                        kind='invalid-argument')
    p = c.p
    cons: Dict[str, Any] = {}
    extra: List[Any] = []
    shared: List[str] = []
    for key, pat in cond.items():
        spec = rx(str(pat), regex=regex, whole=not regex)
        k = (key or '').lower()
        if k in ('form', 'word', 'baseline'):
            cons['value'] = spec
        elif k in ('morpheme', 'type') and p.morphemes_hidden:
            # A word is what the grid draws: no morpheme to hold it to.
            raise ToolError(MORPHEMES_OFF_READ if read else MORPHEMES_OFF, kind='not-allowed')
        elif k == 'morpheme':
            extra += c.morph_form_clauses(f'?m{tag}f', spec) + c.in_word(f'?m{tag}f', wvar, f'{tag}f')
        elif k == 'type':
            extra += c.morph_type_clauses(f'?m{tag}t', spec, str(pat), regex) + c.in_word(f'?m{tag}t', wvar, f'{tag}t')
        else:
            # A bare name a word field and a morpheme field share ("Gloss",
            # "POS") is either, as search reads it: the tool's own example
            # was refused as ambiguous in most projects (2026-10-12 survey).
            alike = p.fields_sharing_name(key)
            fields = [f for f in alike if f.scope != 'Sentence'] or [_condition_field(p, key)]
            if len(fields) > 1:
                shared.append(key)
            branches = []
            for f in fields:
                if f.scope == 'Word':
                    branches.append([c.span(f'?s{tag}w', f.layer_id, value=spec), ['covers', f'?s{tag}w', wvar]])
                elif f.scope == 'Morpheme':
                    branches.append([c.span(f'?s{tag}m', f.layer_id, value=spec), ['covers', f'?s{tag}m', f'?m{tag}g']]
                                    + c.in_word(f'?m{tag}g', wvar, f'{tag}g'))
                else:
                    raise ToolError(f'"{f.name}" is a sentence field; conditions are on a word',
                                    kind='invalid-argument')
            extra += branches[0] if len(branches) == 1 else [['or', *branches]]
    return cons, extra, shared


def target_condition(c: Corpus, cond: Optional[Dict[str, Any]], var: str, scope: str,
                     read: bool = False) -> List[Any]:
    """The clauses that hold a corpus-wide change to the targets whose word
    meets ``cond`` (one word's conditions, :func:`word_condition`): ``var``
    is the word itself for a word value, the morpheme's word for a morpheme
    value. [] without a condition. ``read`` for a read's (frequency_list),
    which a condition on a morpheme refuses with the read line."""
    if not cond:
        return []
    if scope == 'Sentence':
        raise ToolError('where is a condition on a word, and a sentence field has no one word to hold it to. '
                        'Use query or run_code to choose sentences.', kind='invalid-argument')
    wvar = var if scope == 'Word' else '?cw'
    cons, extra, _shared = word_condition(c, cond, wvar, 'c', read=read)
    out = [c.word(wvar, **cons)] + extra
    if scope != 'Word':
        out += c.in_word(var, wvar, 'cw')
    return out


def condition_holds(ws: Workspace, cond: Optional[Dict[str, Any]], scope: str, token_ids) -> set:
    """Which of ``token_ids`` (words, or morphemes for a morpheme scope) meet
    ``cond``, asked of the stored project. A derived morpheme (an
    unsegmented word's) is asked as its word."""
    from .project import VIRTUAL_PREFIX, is_virtual
    ids = [t for t in dict.fromkeys(token_ids) if t]
    if not cond:
        return set(ids)
    if not ids:
        return set()
    c = ws.corpus
    out = set()
    words = {t[len(VIRTUAL_PREFIX):]: t for t in ids if is_virtual(t)}
    stored = [t for t in ids if not is_virtual(t)]
    for group, sc, back in ((stored, scope, {}), (list(words), 'Word', words)):
        for part in _chunks(group):
            where = target_condition(c, cond, '?u', sc) + [['in', '?u.id', part]]
            for row in c.entities(where, ['?u'], len(part) + 1):
                u = row[0]
                if isinstance(u, dict):
                    out.add(back.get(u['id'], u['id']))
    return out


#: The keys a sequence condition takes besides a field's name.
SEQUENCE_KEYS = ('form', 'morpheme', 'type')


def _condition_field(p, key: str):
    """The field a condition key names, or a refusal that lists every key a
    condition takes. Models invent keys such as "form_regex"."""
    try:
        return p.field(key)
    except ValueError as e:
        if 'names several' in str(e):
            raise
        fields = [f.name for f in p.fields.values() if f.scope != 'Sentence']
        keys = ('form',) if p.morphemes_hidden else SEQUENCE_KEYS
        raise ToolError(f'No condition key "{key}". A condition takes ' + ', '.join(f'"{k}"' for k in keys)
                        + (', or a field: ' + ', '.join(f'"{f}"' for f in fields) if fields else '')
                        + '. regex is a flag on the call (regex=true), not a key.', kind='invalid-argument') from None


# --- lexicon_entry --------------------------------------------------------------------

def q_not_shown_links(ws: Workspace, item_id: str) -> int:
    """How many links to entry ``item_id`` sit on morphemes the grid does
    not draw with morphemes off: every morpheme link but the one a word with
    none of its own shows from its only morpheme
    (``project.shown_link_holder``). 0 with morphemes on."""
    c = ws.corpus
    if not c.p.morphemes_hidden:
        return 0
    entry = [['vocab', '?v', {}], ['=', '?v.id', item_id], c.morph('?t'), ['vocab-link', '?t', '?v']]
    shown = c.sole_in_word('?t', '?w', 'ns') + [['not', ['vocab-link', '?w', '?wv']]]
    return c.count(entry, ['?t']) - c.count(entry + shown, ['?t'])


def q_entry_usage(ws: Workspace, item_id: str, examples: int):
    """(word links, morpheme links, multi-word expressions, example lines) for
    one lexicon entry. Word and morpheme counts are per linked token; an
    expression is one link over two or more of them."""
    from .project import render_word, word_ref
    c = ws.corpus
    entry = [['vocab', '?v', {}], ['=', '?v.id', item_id]]
    where = entry + [['vocab-link', '?t', '?v']]
    word_links = morph_links = 0
    if c.p.morphemes_hidden:
        # With morphemes off a link is the one a word's chip shows
        # (Corpus.shown_link), counted as the word's. A hidden morpheme's
        # link is no example, and is counted apart (q_not_shown_links).
        where = entry + [c.word('?t'), c.shown_link('?t', '?v')]
        word_links = c.count(where, ['?t'])
        morph_links = q_not_shown_links(ws, item_id)
    else:
        for layer, n in c.group(where, ['?t.layer']):
            if layer == c.W:
                word_links += n
            elif layer == c.M:
                morph_links += n
    mwes = sum(1 for _l, n in c.group([['link', '?l', {'item': item_id}], ['link-token', '?l', '?t']], ['?l']) if n >= 2)
    exs = []
    if examples:
        for row in c.entities(where, ['?t'], examples * 2, [['?t.doc'], ['?t.begin']], sample=True):
            ent = row[0]
            if not isinstance(ent, dict):
                continue
            doc, s, w, _ = c.locate(ent['document'], ent['id'])
            if w is None or any(e.endswith(f'|| {s.text}') and word_ref(s, w) in e for e in exs):
                continue
            exs.append(f'  {c.ws.doc_tag(doc)}{word_ref(s, w)} {render_word(w, c.p, name=c.ws.link_name)[len(w.ref) + 1:]} || {s.text}')
            if len(exs) >= examples:
                break
    return word_links, morph_links, mwes, exs


def q_entry_links(ws: Workspace, item_id: str) -> List[Dict[str, Any]]:
    """[{link_id, token_ids}] for an entry: the documents its links live in
    are found by query and only those are loaded (link ids are not queryable)."""
    from .bulk import links_to_in
    c = ws.corpus
    rows = c.entities([['vocab', '?v', {}], ['=', '?v.id', item_id], ['vocab-link', '?t', '?v']], ['?t'], ROW_LIMIT)
    if c.truncated:
        # The documents come from these rows, so a clipped read loses whole
        # documents' links. A merge or a delete that misses one moves nothing
        # there and the entry takes those links with it when it goes.
        raise ToolError('That entry holds more links than one read will return, so this cannot tell where all '
                        'of them are. Merge or delete it in the editor, which works one document at a time.',
                        kind='too-large')
    doc_ids = list(dict.fromkeys(r[0]['document'] for r in rows if isinstance(r[0], dict)))
    out = []
    for did in doc_ids:
        out.extend(links_to_in(ws.doc(did), item_id))
    return out


# --- bulk plan tools -----------------------------------------------------------------

def _docs_of(rows: List[list]) -> set:
    return {e['document'] for r in rows for e in r if isinstance(e, dict) and e.get('document')}


def equal_value(pattern: str, regex: bool, whole: bool, case_sensitive: bool) -> Optional[str]:
    """The value a replacement's pattern matches by equality, or None. Text
    typed as text (not a regex), matched against the whole value with case
    counting, matches exactly the values equal to it, and canonically
    equivalent ones, as the engine's equality compares them too. Sent as an
    equality its index serves it: an anchored regex read every value of the
    layer, 0.9 to 1.9 s against 1 ms on production (SQLPERF 2c). The one
    difference is a value stored as a JSON number, which a literal such as
    "3" no longer matches (igt and the assistant write only strings)."""
    return pattern if (not regex and whole and case_sensitive) else None


def q_replace_matches(ws: Workspace, f, spec: Dict[str, Any], cap: int,
                      cond: Optional[Dict[str, Any]] = None, equal: Optional[str] = None) -> List[list]:
    """The (span, token) rows whose value matches ``spec``, or equals
    ``equal`` when it is given (:func:`equal_value`), ``cap + 1`` at most so
    the caller can tell a capped read from a full one.

    The engine applies the pattern, so only matches come back: reading every
    value of the field and matching here meant a field with more values than
    the cap could never be searched at all, and a pattern that matched only
    later documents answered "nothing matched" for a corpus full of matches.
    """
    c = ws.corpus
    layer = c.scope_layer(f.scope)
    # A list of one: a list's member is always a literal, where a bare value
    # that begins with `?` is read as a variable.
    value = spec if equal is None else [equal]
    where = [c.span('?s', f.layer_id, value=value), ['covers', '?s', '?t'], ['token', '?t', {'layer': layer}]]
    where += target_condition(c, cond, '?t', f.scope)
    return c.entities(where, ['?s', '?t'], cap + 1, [['?t.doc'], ['?t.begin']])


def q_replace_changes(ws: Workspace, f, rep, rows: List[list]) -> List[Dict[str, Any]]:
    """The set_span ops a replacement makes over matched rows: one per span
    whose value actually differs afterwards."""
    c = ws.corpus
    budget = _docs_of(rows)
    staged = []
    for sp, tok in rows:
        if not (isinstance(sp, dict) and isinstance(tok, dict)):
            continue
        cur = ws.planned_value(f.layer_id, tok['id'], sp.get('value') or '')
        if cur == '':
            continue
        new = rep(cur)
        if new == cur:
            continue
        what = (tok.get('metadata') or {}).get('form') if f.scope == 'Morpheme' else None
        what = what or (tok.get('value') or '').strip()
        head = c.label_ref(tok['document'], tok['id'], budget)
        ws.note_metadata(sp['id'], sp.get('metadata'))
        ws.note_stored(f.layer_id, tok['id'], sp.get('value'))
        # From the value stored to the one written, an earlier rule's step
        # between them included.
        staged.append({'kind': 'set_span', 'layer_id': f.layer_id, 'token_id': tok['id'], 'span_id': sp['id'],
                       'value': new, 'doc': tok['document'],
                       **labelled(f'{head} {qv(what[:30])}',
                                  f'{f.name} {qv(sp.get("value") or cur)} → {qv(new)}'
                                  + (' (cleared)' if new == '' else ''))})
    return staged


def q_replace_in_field(ws: Workspace, f, rep, spec: Dict[str, Any], cap: int,
                       cond: Optional[Dict[str, Any]] = None, equal: Optional[str] = None) -> List[Dict[str, Any]]:
    """The edits a replacement would make, or a refusal when more values match
    than one pass may consider. ``cond``: only values on a word that meets it
    (:func:`target_condition`). ``equal`` as :func:`q_replace_matches` takes it."""
    rows = q_replace_matches(ws, f, spec, cap, cond, equal)
    if len(rows) > cap:
        raise ToolError(f'More than {cap} {f.name} values match, which is more than one pass may '
                        f'consider. Narrow it (a document, a stricter pattern) and go in passes.', kind='too-large')
    return q_replace_changes(ws, f, rep, rows)


#: The key a morpheme form change a rule finds carries for the rules after
#: it: the word the morpheme is in, so a later respelling of that word finds
#: the form this one leaves (:func:`respelled_before`).
OF_WORD = 'of_word'

#: The key a respelling or a headword rename a rule finds carries: the
#: spelling stored before any rule, so a later rule that sets it back is read
#: as no change (``bulk.writes_stored``).
STORED = 'stored'


def respelled_before(earlier) -> Tuple[Dict[str, dict], Dict[str, dict], Dict[str, dict]]:
    """(words, morpheme forms, headwords) the plan's earlier rules leave, each
    by id with the change of the latest rule that makes it: a later
    respelling reads the spelling they leave, as rules compose in plan order
    (``bulk.resolve_rule``)."""
    words: Dict[str, dict] = {}
    morphs: Dict[str, dict] = {}
    entries: Dict[str, dict] = {}
    for found in earlier or ():
        for op in found:
            kind = op.get('kind')
            if kind == 'respell' and op.get(rules.FOUND_ON):
                words[op[rules.FOUND_ON][1]] = op
            elif kind == 'set_morpheme_form' and op.get('morpheme_id'):
                morphs[op['morpheme_id']] = op
            elif kind == 'rename_entry' and op.get('item_id'):
                entries[op['item_id']] = op
    return words, morphs, entries


def _place_of(op: Dict[str, Any]) -> str:
    """The place an op's label names, without its change."""
    at = op.get('change_at') or 0
    return (op.get('label') or '')[:max(0, at - 2)]


def _in_reach(c, doc_id: Optional[str]) -> bool:
    """Whether a document is among those the reads are held to now."""
    if c.document and doc_id != c.document:
        return False
    return not c.documents or doc_id in c.documents


#: The attribute the workspace a plan is approved with holds the plan's
#: changes under (``igt.plan.resolve_scopes``), for the guards a rule runs
#: where it is found. A turn's workspace has none: its plan is ``ops``.
PLAN_OPS = 'plan_ops'


def respell_guard(ws: Workspace, words: List[Dict[str, Any]], earlier_words: Dict[str, dict]) -> None:
    """The refusals a respelling rule owes, run where it is found, at staging
    and at approval alike, over the offsets read then: the plan may not
    reshape text or words in a document it respells (a respelling rewrites
    the text, and the two would meet first in the batch), and two respellings
    of one text never overlap. Two respelling rules of one word compose (the
    later reads what the earlier leaves), so they meet in one range.

    At approval the plan's changes are those being applied (:data:`PLAN_OPS`),
    at staging the turn's plan."""
    from .bulk import clear_of_reshapes
    if not words:
        return
    plan = getattr(ws, PLAN_OPS, None)
    plan = ws.ops if plan is None else plan
    clear_of_reshapes(plan, {op.get('doc') for op in words}, 'respelling')
    at: Dict[str, List[tuple]] = {}
    for op in earlier_words.values():
        at.setdefault(op['text_id'], []).append((op['begin'], op['end']))
    for op in words:
        for b, e in at.get(op['text_id'], ()):
            if (b, e) != (op['begin'], op['end']) and b < op['end'] and op['begin'] < e:
                raise ToolError(f'{_place_of(op)}: overlaps a respelling already planned for {b}-{e} in the same '
                                'text. Apply one, then plan the other.', kind='conflict')


# The page's whitespace: JS's \s, which holds U+FEFF, and NEL (REV-HFT-R2-4).
_RESPELL_SPACE = re.compile(r'[\s\u0085\ufeff]')


def respell_refusal(new: str, ignored_cfg: Optional[dict]) -> Optional[str]:
    """Why ``new`` cannot be a word's new spelling, as igt's Respell box and
    Bulk Edit refuse it (plaid-igt domain/respell.js respellRefusal), or None.
    An empty spelling is refused by each caller in its own words."""
    if _RESPELL_SPACE.search(new):
        return (f'{qv(new)} has a space or a line break, so it is not one word. Split a word with split_word, '
                'or change the text with retype_sentence')
    if new and unicodedata.category(new[0]).startswith('M'):
        return (f'{qv(new)} starts with a combining mark, which would join the letter before the word. '
                'Start the spelling with a letter')
    if is_token_ignored(new, ignored_cfg):
        return (f'{qv(new)} is an ignored token under this project\'s rule, so the word and its analysis would '
                'leave the grid. Give the spelling at least one letter')
    return None


#: On a respelling of a word whose morpheme forms it leaves (:func:`_forms_kept`).
KEEPS_FORMS = 'keeps_forms'


def respelled_form(rep, form: str, gaps) -> str:
    """``form`` as ``rep`` respells it: a morpheme in several pieces piece by
    piece, each as it is said, as Bulk Edit does (bulkPlan.js ``formUnder``)."""
    return PIECE_SEPARATOR.join(rep(piece) for piece in pieces_of_form(form, gaps))


def _loses_pieces(form: str, gaps, new: str) -> bool:
    """Whether a new form gives a morpheme in several pieces more or fewer of
    them (bulkPlan.js ``changesPieces``), or an empty one."""
    return bool(gaps) and (separators_in(new) != separators_in(form) or '' in pieces_of_form(new, gaps))


def _forms_kept(ws: Workspace, rep, spelled: Dict[str, Tuple[str, str]], changing: set, before_m) -> set:
    """The words of ``changing`` whose morpheme forms a respelling leaves as
    they are, as Bulk Edit's does (bulkPlan.js ``misspells``): each has a form
    of its own, together they spell the word, and respelled they would not
    spell the new one, as when ``^k`` matches at every form's start. So is a
    word where a morpheme in several pieces would have more or fewer of them. A zero
    morph spells nothing, and forms that spell the word but for capitals are
    asked the same of the new one. ``spelled`` is each word's spelling before and after,
    and a form an earlier rule sets (``before_m``) is read as it leaves it."""
    c = ws.corpus
    forms: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for part in _chunks(sorted(changing)):
        for m, w in c.entities([c.word('?w'), ['in', '?w.id', part], c.morph('?m')] + c.in_word('?m', '?w'),
                               ['?m', '?w'], ROW_LIMIT, [['?w.doc'], ['?w.begin'], ['?m.precedence']]):
            if isinstance(m, dict) and isinstance(w, dict):
                was = before_m.get(m['id'])
                forms[w['id']].append({'form': (was['form'] if was else (m.get('metadata') or {}).get('form')) or '',
                                       'gaps': piece_gaps_of(m.get('metadata'))})

    def nfc(s):
        return unicodedata.normalize('NFC', s)

    def any_case(s):
        return nfc(s).lower()

    def joined(parts):
        return ''.join(f for f in parts if not is_zero_morph(f))
    kept = set()
    for wid, chain in forms.items():
        # The forms as they spell the word: each piece where it is said.
        own = [p['text'] for p in layout_pieces(chain)]
        old, new = spelled[wid]
        read = next((r for r in (nfc, any_case) if all(own) and r(joined(own)) == r(old)), None)
        if (read and read(joined([rep(f) for f in own])) != read(new)) or any(
                _loses_pieces(m['form'], m['gaps'], respelled_form(rep, m['form'], m['gaps'])) for m in chain):
            kept.add(wid)
    return kept


def q_respell_all(ws: Workspace, rep, spec: Dict[str, Any], morpheme_forms: bool, cap: int, earlier=()):
    """(word respell and morpheme form ops in text order, words, morpheme
    forms) for every word the pattern hits, read through what the plan's
    ``earlier`` rules leave (their found changes, in plan order): a word one
    of them respells is read as it spells it, so "a" → "ä" then "o" → "ö"
    respells "kano" as "känö", one respelling. Offsets are read here, at
    staging and at approval, and the digest names each word by its id
    (``rules.FOUND_ON``), so text typed elsewhere does not move it."""
    c = ws.corpus
    rows = c.entities([c.word('?t', value=spec)], ['?t'], cap + 1, [['?t.doc'], ['?t.begin']])
    # The read caps candidates in document order: past it the later documents
    # were never looked at, whatever the rows read hold (H12-RULES-2).
    if len(rows) > cap:
        raise ToolError(f'More than {cap:,} words match, which is more than one pass may consider. '
                        f'Narrow it (a document, a stricter pattern) and go in passes.', kind='too-large')
    budget = _docs_of(rows)
    before_w, before_m, _before_e = respelled_before(earlier)
    # (word id, text, begin, end, document, place, stored spelling, spelling as the rules before leave it)
    seen: List[tuple] = []
    for (tok,) in rows:
        if not isinstance(tok, dict) or c.ignored(tok.get('value')):
            continue
        stored = tok.get('value') or ''
        was = before_w.get(tok['id'])
        seen.append((tok['id'], tok['text'], tok['begin'], tok['end'], tok['document'],
                     _place_of(was) if was else None, stored, was['value'] if was else stored))
    have = {t[0] for t in seen}
    # A word an earlier rule respells that the pattern did not match as stored.
    for wid, was in before_w.items():
        if wid not in have and _in_reach(c, was.get('doc')):
            seen.append((wid, was['text_id'], was['begin'], was['end'], was.get('doc'), _place_of(was),
                         was.get(STORED, ''), was['value']))
    words, respelled = [], set()
    for wid, text_id, begin, end, doc, place, stored, old in seen:
        new = rep(old)
        if new == old:
            continue
        head = place if place is not None else c.label_ref(doc, wid, budget)
        if not new.strip():
            raise ToolError(f'{head}: "{old}" would become empty; there is no delete-word tool',
                            kind='invalid-argument')
        refused = respell_refusal(new, ws.project.ignored_cfg)
        if refused:
            raise ToolError(f'{head}: respelling {qv(old)}: {refused}.', kind='invalid-argument')
        respelled.add(wid)
        words.append({'kind': 'respell', 'text_id': text_id, 'begin': begin, 'end': end, 'value': new,
                      'doc': doc, **labelled(head, f'respell {qv(stored)} → {qv(new)}'),
                      rules.FOUND_ON: ['word', wid], STORED: stored,
                      '_pos': (doc, begin, 0, 0)})
    respell_guard(ws, words, before_w)
    morphs = []
    kept = set()
    if morpheme_forms and c.M and words:
        mrows = c.entities([c.word('?w', value=spec), c.morph('?m', metadata={'form': spec})] + c.in_word('?m', '?w'),
                           ['?m', '?w'], cap + 1, [['?w.doc'], ['?w.begin'], ['?m.precedence']])
        if len(mrows) > cap:
            raise ToolError(f'More than {cap:,} morpheme forms match, which is more than one pass may '
                            f'consider. Narrow it (a document, a stricter pattern) and go in passes.', kind='too-large')
        found: List[tuple] = []
        for m, w in mrows:
            if not (isinstance(m, dict) and isinstance(w, dict)) or c.ignored(w.get('value')):
                continue
            # A word an earlier rule respells carries this one's change only
            # if this one respells it as that rule leaves it.
            if w['id'] in before_w and w['id'] not in respelled:
                continue
            ws.note_metadata(m['id'], m.get('metadata'))
            was = before_m.get(m['id'])
            stored = (m.get('metadata') or {}).get('form') or ''
            found.append((m['id'], w['id'], m['document'], m['begin'], m.get('precedence') or 0,
                          _place_of(was) if was else f'{c.label_ref(m["document"], m["id"], budget)} '
                                                      f'(in {qv(w.get("value"))})',
                          stored, was['form'] if was else stored, piece_gaps_of(m.get('metadata'))))
        have = {t[0] for t in found}
        # A form an earlier rule left on a word this one respells.
        for mid, was in before_m.items():
            if mid in have or was.get(OF_WORD) not in respelled:
                continue
            _, md = ws.metadata_of(mid)
            stored = ((md or {}).get('form') or '') if isinstance(md, dict) else ''
            word = next(op for op in words if op[rules.FOUND_ON][1] == was[OF_WORD])
            found.append((mid, was[OF_WORD], was.get('doc'), word['begin'], 0, _place_of(was), stored, was['form'],
                          piece_gaps_of(md if isinstance(md, dict) else None)))
        kept = _forms_kept(ws, rep, {wid: (old, rep(old)) for wid, *_x, old in seen if wid in respelled},
                           {t[1] for t in found if respelled_form(rep, t[7], t[8]) != t[7]}, before_m)
        for op in words:
            if op[rules.FOUND_ON][1] in kept:
                op[KEEPS_FORMS] = True
        for mid, wid, doc, begin, prec, head, stored, old, gaps in found:
            new = respelled_form(rep, old, gaps)
            if wid in kept or new == old or not new.strip():
                continue
            morphs.append({'kind': 'set_morpheme_form', 'morpheme_id': mid, 'form': new, 'doc': doc,
                           'respelled': True, **held_of([ws.metadata_of(mid)[1]]),
                           **labelled(head, f'morpheme form {qv(stored)} → {qv(new)}'), OF_WORD: wid,
                           '_pos': (doc, begin, 1, prec)})
    # Interleaved: each word, then its morpheme forms.
    ordered = sorted(words + morphs, key=lambda op: op['_pos'])
    for op in ordered:
        op.pop('_pos', None)
    return ordered, len(words), len(morphs)


def refuse_lost_pieces(head: str, form: str, gaps, new: str) -> None:
    if _loses_pieces(form, gaps, new):
        raise ToolError(f'{head}: "{form}" is one morpheme in {len(gaps) + 1} pieces and would become "{new}". '
                        'Narrow the pattern.', kind='invalid-argument')


def q_morpheme_forms(ws: Workspace, rep, spec: Dict[str, Any], cap: int,
                     cond: Optional[Dict[str, Any]] = None, earlier=()) -> List[Dict[str, Any]]:
    """The stored morpheme forms a replacement changes, in text order: one
    set_morpheme_form op for each whose form differs afterwards. A morpheme
    showing its word's surface stores no form, and is respell_all's.

    Each form is read as the plan's ``earlier`` rules leave it (their found
    changes in plan order), as value rules and respellings compose: "ka" →
    "kb" then "kb" → "kc" writes "kc", and a form an earlier rule took away
    from this one's pattern is not changed from what is stored."""
    _w, before, _e = respelled_before(earlier)
    c = ws.corpus
    where = [c.word('?w'), c.morph('?m', metadata={'form': spec})] + c.in_word('?m', '?w')
    where += target_condition(c, cond, '?m', 'Morpheme')
    rows = c.entities(where, ['?m', '?w'], cap + 1, [['?w.doc'], ['?w.begin'], ['?m.precedence']])
    if len(rows) > cap:
        raise ToolError(f'More than {cap} morpheme forms match, which is more than one pass may '
                        f'consider. Narrow it (a document, a stricter pattern) and go in passes.', kind='too-large')
    budget = _docs_of(rows)
    staged = []
    seen = set()
    for m, w in rows:
        if not (isinstance(m, dict) and isinstance(w, dict)):
            continue
        seen.add(m['id'])
        stored = (m.get('metadata') or {}).get('form') or ''
        old = (before[m['id']].get('form') or '') if m['id'] in before else stored
        gaps = piece_gaps_of(m.get('metadata'))
        new = respelled_form(rep, old, gaps)
        if new == old:
            continue
        head = c.label_ref(m['document'], m['id'], budget)
        if not new.strip():
            raise ToolError(f'{head}: "{old}" would become empty', kind='invalid-argument')
        refuse_lost_pieces(head, old, gaps, new)
        ws.note_metadata(m['id'], m.get('metadata'))
        staged.append({'kind': 'set_morpheme_form', 'morpheme_id': m['id'], 'form': new, 'doc': m['document'],
                       'respelled': True, **held_of([m.get('metadata')]),
                       **labelled(f'{head} (in {qv(w.get("value"))})', f'morpheme form {qv(stored)} → {qv(new)}'),
                       OF_WORD: w['id']})
    # The forms an earlier rule leaves that this one changes in turn, where
    # the stored form did not match it.
    held = c.held_documents()
    left = {mid: op for mid, op in before.items()
            if mid not in seen and not (held and op.get('doc') not in held)}
    meets = condition_holds(ws, cond, 'Morpheme', list(left)) if cond and left else None
    for mid, op in left.items():
        if meets is not None and mid not in meets:
            continue
        old = op.get('form') or ''
        hit, md = ws.metadata_of(mid)
        gaps = piece_gaps_of(md if isinstance(md, dict) else None)
        new = respelled_form(rep, old, gaps)
        if new == old or not old:
            continue
        head = _place_of(op)
        if not new.strip():
            raise ToolError(f'{head}: "{old}" would become empty', kind='invalid-argument')
        refuse_lost_pieces(head, old, gaps, new)
        stored = ((md or {}).get('form') if hit else None) or old
        staged.append({**{k: v for k, v in op.items() if k not in ('label', 'change_at')}, 'form': new,
                       **labelled(head, f'morpheme form {qv(stored)} → {qv(new)}')})
    return staged


def q_copy_to_orthography(ws: Workspace, target: str, src: Optional[str], overwrite: bool, cap: int):
    c = ws.corpus
    where = [c.word('?t')]
    if not overwrite:
        where.append(['not', ['token', '?t', {'metadata': {orthography_key(target): {'regex': '.'}}}]])
    rows = c.entities(where, ['?t'], cap + 1, [['?t.doc'], ['?t.begin']])
    if len(rows) > cap:
        # One pass reads the first `cap` words, in document order. Filling
        # where empty, the next pass finds the rest. Overwriting, it would
        # read the same words again, so it is refused.
        if overwrite:
            raise ToolError(f'More than {cap:,} words are candidates, which is more than one pass may '
                            f'consider. Narrow it to a document and go in passes.', kind='too-large')
        rows = rows[:cap]
        ws.partial_read = [cap, c.count(where, ['?t'])]
    budget = _docs_of(rows)
    staged = []
    for (tok,) in rows:
        if not isinstance(tok, dict) or c.ignored(tok.get('value')):
            continue
        meta = tok.get('metadata') or {}
        cur = meta.get(orthography_key(target)) or ''
        if cur and not overwrite:
            continue
        value = tok.get('value') if src is None else meta.get(orthography_key(src), '')
        if not value or value == cur:
            continue
        head = c.label_ref(tok['document'], tok['id'], budget)
        ws.note_metadata(tok['id'], meta)
        staged.append({'kind': 'set_orthography', 'word_id': tok['id'], 'key': orthography_key(target), 'value': value,
                       'doc': tok['document'], **labelled(f'{head} {qv(tok.get("value") or "")}', f'{target} = {qv(value)}')})
    return staged


def q_set_field_for_form(ws: Workspace, form: str, f, value: str, only_empty: bool, cap: int,
                         cond: Optional[Dict[str, Any]] = None):
    from .project import Span
    c = ws.corpus
    spec = rx(form, whole=True)
    if f.scope == 'Word':
        unit = [c.word('?u', value=spec)] + target_condition(c, cond, '?u', 'Word')
    else:
        unit = c.morph_form_clauses('?u', spec) + target_condition(c, cond, '?u', 'Morpheme')
    # Its two reads held to the units found in one (the form's regex scans).
    unit = _pinned(c, unit, '?u', [c.word('?u') if f.scope == 'Word' else c.morph('?u')])
    with_span = c.entities(unit + [c.span('?s', f.layer_id), ['covers', '?s', '?u']], ['?u', '?s'], cap + 1,
                         [['?u.doc'], ['?u.begin']]) if unit else []
    without = c.entities(unit + [['not', c.span('?s', f.layer_id), ['covers', '?s', '?u']]], ['?u'], cap + 1,
                         [['?u.doc'], ['?u.begin']]) if unit else []
    rows = [(u, s) for u, s in with_span] + [(u, None) for (u,) in without]
    # A word of that form nobody has segmented: its morpheme is the derived
    # one the editor shows, stored nowhere and so holding no value, which the
    # plan makes when it writes the value (``virtual_at``).
    bare = c.entities(c.bare_word('?u', value=spec) + target_condition(c, cond, '?u', 'Word'), ['?u'], cap + 1,
                      [['?u.doc'], ['?u.begin']]) if f.scope == 'Morpheme' else []
    rows += [(_derived_morpheme(ws, u), None) for (u,) in bare if isinstance(u, dict) and not c.ignored(u.get('value'))]
    # Every read caps CANDIDATES, not matches, and they are ordered by document.
    # Past the cap the later documents were never looked at, so a form whose
    # first `cap` occurrences all hold the value already would answer "nothing
    # to change" for a corpus full of changes. The same refusal
    # `q_replace_in_field` gives for the same shape.
    if len(with_span) > cap or len(without) > cap or len(bare) > cap:
        raise ToolError(f'"{form}" occurs more than {cap} times, which is more than one pass can '
                        f'read, so setting {f.name} across the project here would only see part of '
                        f'the corpus. Narrow it to a document and go in passes.', kind='too-large')
    budget = _docs_of([[u] for u, _ in rows])
    staged = []
    for tok, sp in rows:
        if not isinstance(tok, dict):
            continue
        what = ((tok.get('metadata') or {}).get('form') if f.scope == 'Morpheme' else None) or tok.get('value') or ''
        old = Span(sp['id'], sp.get('value') or '', sp.get('metadata'), f.layer_id) if isinstance(sp, dict) else None
        cur = ws.planned_value(f.layer_id, tok['id'], old.value if old else '')
        if cur == value or (only_empty and cur != ''):
            continue
        head = c.label_ref(tok['document'], tok['id'], budget)
        if old is not None:
            ws.note_metadata(old.id, old.metadata)
        ws.note_stored(f.layer_id, tok['id'], old.value if old else '')
        op = {'kind': 'set_span', 'layer_id': f.layer_id, 'token_id': tok['id'], 'span_id': old.id if old else None,
              'value': value, 'doc': tok['document'], **({'virtual_at': tok['virtual_at']} if 'virtual_at' in tok else {}),
              **labelled(f'{head} {qv(what[:40])}',
                         f'{f.name} ' + (f'{qv(old.value)} → {qv(value)}' if old and old.value != '' else f'= {qv(value)}')
                         + (' (cleared)' if value == '' else '')),
              '_pos': (tok['document'], tok['begin'], tok.get('precedence') or 0)}
        staged.append(op)
    staged.sort(key=lambda op: op['_pos'])
    for op in staged:
        op.pop('_pos', None)
    return staged


def _derived_morpheme(ws: Workspace, word: Dict[str, Any]) -> Dict[str, Any]:
    """The derived morpheme of an unsegmented word a query returned, shaped
    as a morpheme row: the word's own id, extent and surface under the
    editor's derived id, and where the plan makes it (``virtual_at``)."""
    return {**word, 'id': virtual_morpheme_id(word['id']), 'metadata': {},
            'virtual_at': {'layer_id': ws.project.morpheme_layer_id, 'text_id': word.get('text'),
                           'begin': word.get('begin'), 'end': word.get('end')}}


def q_analysis_targets(ws: Workspace, form: str, skip_analyzed: bool, cap: int):
    """Word occurrences of a form with their current morpheme chains (ids,
    precedence, span ids), each morpheme's spans by layer as ``(span id,
    value)``, and the entry each linked morpheme of them is linked to,
    without loading documents."""
    c = ws.corpus
    where = [c.word('?w', value=rx(form, whole=True))]
    if skip_analyzed:
        where += Unanalyzed.clauses(c, '?w')
    rows = c.entities(where, ['?w'], cap + 1, [['?w.doc'], ['?w.begin']])
    if len(rows) > cap:
        raise ToolError(f'"{form}" occurs more than {cap:,} times, more than one plan may hold. '
                        f'Narrow it to a document and go in passes.', kind='too-large')
    words = [r[0] for r in rows if isinstance(r[0], dict) and not c.ignored(r[0].get('value'))]
    chains: Dict[str, List[dict]] = defaultdict(list)
    spans: Dict[str, List[str]] = defaultdict(list)
    values: Dict[str, Dict[str, tuple]] = defaultdict(dict)
    entries: Dict[str, str] = {}
    if c.M and words:
        # Even an unanalyzed word carries its default morpheme, which the executor reuses.
        # Held to the words already found: the form's regex runs over text
        # no index serves, so each read carrying it scanned the project again.
        base = [c.word('?w'), ['in', '?w.id', [w['id'] for w in words]]] + c.in_word('?m', '?w')
        for m, w in c.entities(base, ['?m', '?w'], ROW_LIMIT, [['?w.doc'], ['?w.begin'], ['?m.precedence']]):
            if isinstance(m, dict) and isinstance(w, dict):
                chains[w['id']].append(m)
                ws.note_metadata(m['id'], m.get('metadata'))
        word_of = {m['id']: w for w, ms in chains.items() for m in ms}
        for sp, m in c.entities(base + [['span', '?s', {'layer': '?sl'}], ['covers', '?s', '?m']], ['?s', '?m'], ROW_LIMIT):
            if isinstance(sp, dict) and isinstance(m, dict):
                spans[m['id']].append(sp['id'])
                values[m['id']][sp.get('layer')] = (sp['id'], sp.get('value') or '')
                ws.note_metadata(sp['id'], sp.get('metadata'))
                # What the word holds, which its new analysis may carry.
                ws.word_held.setdefault((word_of.get(m['id']), sp.get('layer')), set()).add(sp.get('value'))
        if c.p.vocabs:
            for m, v in c.entities(base + [['vocab-link', '?m', '?v']], ['?m', '?v'], ROW_LIMIT):
                if isinstance(m, dict) and isinstance(v, dict):
                    entries[m['id']] = v['id']
    return words, chains, spans, values, entries
