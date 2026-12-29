"""Plan tools that change the segmentation of the text itself: splitting,
merging, and deleting words, and splitting, merging and deleting sentences. They mirror
the editor's mutations (``mutations/tokens.js``, ``mutations/sentences.js``)
including their side effects, which the plan labels spell out: a word split
or merge deletes the affected words' morpheme analyses (a boundary change
invalidates them, and the server would otherwise cascade-split them into
nonsense), a merge combines the words' or sentences' field values losslessly
(distinct values joined with " | ") and keeps one lexicon link, and a deleted
word takes its analysis, values, and links with it while the text stays. The
merge's combining is the server's: the layer rules igt declares (one span per
token per field, one link per word) make it join the values and drop the
extra links in the merge's own transaction, so the plan writes only the merge
and the card says what it will combine."""

import dataclasses
from typing import Any, Dict, List, Optional, Sequence, Tuple

from plaid_client.constraints import value_set_allows

from ..core.bidi import plain_quote, qv
from ..core.args import whole
from ..core.loss import count_delete_loss, loss_note, other_layers_crossing
from ..core.plan import character_start, clip_caption, held_changes, labelled
from ..core.tools import ToolError, next_step
from .plan import reshaped_subjects, written_before_merge
from .project import (Link, Morpheme, Sentence, Span, Word, plain_ref, planned_word_count, resolve, shown_link_holder,
                      split_sentences, word_ref)
from .retyped import (NO_EXACT_LISTED, PLANNED, gone_words, held_by, later, listing, note_listing, other_listings,
                      planned_words, reaches, refuse_cut_listed_otherwise, refuse_retype_under_rule, renumbered,
                      renumbered_cut, resolve_in, restage_on_retype, retype_effects, retype_of, trimmed, word_gaps,
                      words_once_retyped)
from .tools import (reshape_guards, refuse_comment_and_text_edit, refuse_shape_and_analysis,
                    refuse_shape_and_respell, refuse_text_in_deleted_sentence)
from .workspace import Workspace, _need, _refs
from ..core.plan import held_of


def refuse_rule_on_merged(ws: Workspace, op) -> None:
    """A merge of what a planned rule changes a value on (`bulk`)."""
    from .bulk import refuse_rule_on_merged as refuse
    refuse(ws, op)


def _guard(ws: Workspace, obj, ref: str, merging: bool = False, word_ids=None) -> None:
    """A word or sentence takes part in at most one merge per plan, and a
    merge takes no word or sentence another shape op changes. A repeated
    split or delete of one item simply replaces the earlier op (last wins).

    A word whose analysis this plan rewrites is not reshaped either, whichever
    came first: see :func:`refuse_shape_and_analysis`.
    """
    if obj.id in reshaped_subjects(ws.ops, merges_only=not merging):
        raise ToolError(f'{ref} is already split, merged, or deleted in this plan;', kind='conflict',
                        code='text', advice='discard_plan to start over')
    if isinstance(obj, Word):
        refuse_shape_and_respell(ws, [obj], ref)
    refuse_shape_and_analysis(ws, word_ids if word_ids is not None else obj.id, ref, analysing=False)


def _joined_spans(units, project) -> List[Dict[str, Any]]:
    """What the server's merge does to the units' field values, for the card:
    every unit's spans sit on the survivor after a merge, and the layer rule
    each field declares (one span per token) makes the server keep the
    survivor's own span (else the one with the smallest id), give it the
    distinct values that are not blank (JavaScript's trim, as the server
    reads it) joined with " | " in text order, and delete the rest, in the
    merge's own transaction. A value-set rule stored on the layer that refuses
    the joined value leaves the kept value as it is (core's
    ``remedy-single-span!``, plaid-igt's ``applyMergeRules``).

    Nothing here is written by the plan: it is what the card says the merge
    combines and what the plan's guards count as gone."""
    layers: Dict[str, List] = {}
    for u in units:
        for sp in u.fields.values():
            layers.setdefault(sp.layer_id, []).append(sp)
    own = list(units[0].fields.values()) if units else []
    out = []
    for layer_id, spans in layers.items():
        if len(spans) < 2:
            continue
        keep = next((sp for sp in spans if any(sp is o for o in own)), None) \
            or min(spans, key=lambda sp: sp.id or '')
        joined = keep.value
        f = project.field_by_layer(layer_id) if project is not None else None
        if keep.value is None or isinstance(keep.value, str):
            values: List[str] = []
            for sp in [keep] + [sp for sp in spans if sp is not keep]:
                if isinstance(sp.value, str) and not _blank(sp.value) and sp.value not in values:
                    values.append(sp.value)
            if values:
                # Joined as core joins them, with the rule's join-with.
                joined = (f.join_with if f is not None else ' | ').join(values)
        refused = any(not value_set_allows(c, joined) for c in (f.value_sets if f else ()))
        out.append({'layer_id': layer_id, 'keep_id': keep.id,
                    'value': joined if joined != keep.value and not refused else None,
                    'delete_ids': [sp.id for sp in spans if sp is not keep and sp.id]})
    return out


def _as_planned(ws: Workspace, units: list) -> list:
    """The words or sentences as the plan leaves them before their merge:
    with the values and the links it writes on them, which approval writes
    first (`plan._merge`), so the merge joins and keeps those. Which ops
    those are is `plan.written_before_merge`, the executor's reading too. A
    value the plan makes has no id yet, and a cleared one is none."""
    out = []
    for u in units:
        fields = {sp.layer_id: sp for sp in u.fields.values()}
        held: Dict[str, Any] = {'fields': fields}
        for op in ws.ops:
            if written_before_merge(op) != u.id:
                continue
            if op.get('kind') == 'set_span':
                if op.get('value'):
                    fields[op['layer_id']] = Span(op.get('span_id'), op['value'], layer_id=op['layer_id'])
                else:
                    fields.pop(op['layer_id'], None)
            elif op.get('kind') == 'link':
                held['link'] = Link(None, op.get('item_id'), op.get('entry_form') or '', None)
        out.append(dataclasses.replace(u, **held))
    return out


def _other_layers(ws: Workspace, doc) -> Dict[str, Any]:
    """The whole document, every app's layers, for what a reshape takes from
    the layers this assistant does not read (``core/loss.py``). Read once a
    turn for each version of a document (a workspace is a turn's), not once
    for every delete, merge or split (REV-D7-FAKES). Read only."""
    cache = ws.__dict__.setdefault('_whole_documents', {})
    key = (doc.id, doc.version)
    if key not in cache:
        cache[key] = ws.client.documents.get(doc.id, include_body=True)
    return cache[key]


def _own_layers(ws: Workspace) -> tuple:
    """The layers this assistant counts on a card itself."""
    p = ws.project
    return tuple(i for i in (p.sentence_layer_id, p.word_layer_id, p.morpheme_layer_id) if i)


def _blank(value: str) -> bool:
    """Blank as the server reads a value: nothing a value-set would check is
    left (JavaScript's trim, which is what the server and the apps use)."""
    return value_set_allows({'values': []}, value)


def _combined_values(spans: List[Dict[str, Any]], project) -> str:
    bits = []
    for sp in spans:
        if sp['value'] is not None:
            f = project.field_by_layer(sp['layer_id'])
            bits.append(f'{f.name if f else sp["layer_id"]} "{sp["value"]}"')
    return ', '.join(bits)


def _kept_link(words: List[Word], unlinked=frozenset()) -> Dict[str, Any]:
    """Which lexicon link the server's merge keeps, for the card: the
    survivor's own, else the one with the smallest id. The others are deleted
    by the layer rule the word layer declares (one link per word), in the
    merge's own transaction. A link the plan ``unlinked`` is gone before the
    merge runs (an unlink of a merged word is staged ahead of its merge, see
    :func:`restage_merges`), so it is none of them."""
    links = [w.link for w in words if w.link and w.link.id not in unlinked]
    if len(links) < 2:
        return {'keep_id': links[0].id if links else None, 'delete_ids': []}
    own = words[0].link if any(words[0].link is l for l in links) else None
    keep = own or min(links, key=lambda l: l.id or '')
    return {'keep_id': keep.id, 'delete_ids': [l.id for l in links if l is not keep and l.id]}


def _members_left(ws: Workspace, link, going=(), merging=()) -> int:
    """How many words multi-word expression ``link`` keeps once the plan's
    word deletes and merges stand, with this call's deletes (``going``) or
    merge (``merging``, its words in text order) beside them: a deleted
    member is gone, and members merged into one word count once. One member
    left is no expression, which core drops (R1-4)."""
    gone = set(going)
    into: Dict[str, str] = {}
    for op in ws.ops:
        if op.get('kind') == 'delete_word':
            gone.add(op.get('word_id'))
        elif op.get('kind') == 'merge_words':
            into.update((o, op.get('word_id')) for o in op.get('other_ids') or [])
    into.update((o, merging[0]) for o in merging[1:])
    return len({into.get(t, t) for t in link.tokens if t not in gone})


def _collapsed_mwes(ws: Workspace, words: List[Word]) -> list:
    """Multi-word expressions the merge leaves on one word, counting the
    plan's other deletes and merges: after the merge they would sit on one
    token, which is no expression; the server would keep a phrase link on a
    single word, so the plan removes them. One keeping another member stays."""
    ids = [w.id for w in words]
    out, seen = [], set()
    for w in words:
        for l in w.mwes:
            if l.id not in seen and _members_left(ws, l, merging=ids) < 2:
                seen.add(l.id)
                out.append(l)
    return out


def _planned_unlinks(ws: Workspace) -> set:
    return {op.get('link_id') for op in ws.ops if op.get('kind') == 'unlink'}


def merged_ids(op) -> set:
    """The words or sentences a planned merge takes, the survivor with them."""
    if op.get('kind') == 'merge_words':
        return {op.get('word_id'), *(op.get('other_ids') or [])}
    if op.get('kind') == 'merge_sentences':
        return {op.get('sentence_id'), op.get('other_id')}
    return set()


def restage_merges(ws: Workspace, doc, ids) -> None:
    """Stage again, after everything planned so far, each word or sentence
    merge of ``doc`` that takes one of ``ids``: an unlink just staged on one
    of them changes which link the merge keeps (R1-6), and a value or a link
    on one changes what it joins and keeps (R1 S3), which the merge's card
    line says. The merge then runs after them, as its line reads."""
    for op in [o for o in ws.ops if merged_ids(o) & set(ids)]:
        ws.ops[:] = [o for o in ws.ops if o is not op]
        ws._gone_at = -1
        if op['kind'] == 'merge_sentences':
            t_merge_sentences(ws, doc.id, f's{next(s.index for s in doc.sentences if s.id == op["other_id"])}')
            continue
        refs = []
        for wid in [op['word_id'], *op['other_ids']]:
            s, w, _m = doc.find(wid)
            refs.append(word_ref(s, w))
        # The merge the plan held already, its words named here by their
        # numbers as read: none of them is asked again (`retyped.renumbered`).
        ws.restaging = True
        try:
            t_merge_words(ws, doc.id, refs)
        finally:
            ws.restaging = False


CUT_IN_MERGE = ('{ref}: a sentence boundary and a word merge are planned at the same place, and a merged word '
                'cannot be cut by a sentence boundary.')
CUT_IN_MERGE_ADVICE = 'Plan one of them, or discard_plan to start over'


def _refuse_cut_in_merge(ws: Workspace, sentence_id: str, words: List[Word], ref: str) -> None:
    """A word merge whose words a sentence split in the plan puts a boundary
    between: the cut would fall inside the merged word, cutting it again into
    a word ending in a space and a bare one (R1-2). ``words`` are the merged
    words in text order, and a boundary between two of them is at the start
    of the second."""
    cuts = {op.get('position') for op in ws.ops
            if op.get('kind') == 'split_sentence' and op.get('sentence_id') == sentence_id}
    if any(w.begin in cuts for w in words[1:]):
        raise ToolError(CUT_IN_MERGE.format(ref=ref), kind='conflict', code='text', advice=CUT_IN_MERGE_ADVICE)


def t_split_word(ws: Workspace, document: str, ref: str, at) -> str:
    """PLAN: split one word into two at a character position."""
    doc = ws.doc(document)
    reshape_guards(ws, doc)
    w = _need(resolve_in(ws, doc, ref), Word, ref)
    _guard(ws, w, ref)
    # `at` is either a count or the left part itself, so the number is read
    # first and the text is what is left when it is not one. `whole` and not
    # `int`: `isdigit` is true of "²", and `int(2.7)` used to cut a word
    # after two characters for an argument that named no position at all.
    try:
        n = whole(at, 'at')
    except ValueError:
        left = at.strip() if isinstance(at, str) else ''
        if not left:
            raise ToolError('at must be the number of characters in the left part (a whole number), '
                            'or the left part itself', kind='invalid-argument') from None
        if not w.surface.startswith(left):
            raise ToolError(f'"{left}" is not the start of "{w.surface}"; give the left part, or the number of characters in it',
                            kind='invalid-argument') from None
        n = len(left)
    if not 0 < n < len(w.surface):
        raise ToolError(f'at must be between 1 and {len(w.surface) - 1} for "{w.surface}"', kind='invalid-argument')
    # A cut next to whitespace (in a word made over a space, as phrase
    # imports make them) goes around the whole run of it, as the editor's
    # split does: the right part starts after the run and the left part ends
    # before it, so neither begins or ends with a space. ``space`` is the
    # run's length, counted back from the cut, so it holds wherever the word
    # has moved to by approval.
    end, cut = n, n
    while end > 0 and w.surface[end - 1].isspace():
        end -= 1
    while cut < len(w.surface) and w.surface[cut].isspace():
        cut += 1
    if end == 0 or cut == len(w.surface):
        end, cut = n, n
    left, right = w.surface[:end], w.surface[cut:]
    morphs = [m.id for m in w.morphemes]
    note = ''
    if ws.project.morphemes_hidden:
        # Morphemes off: its analysis is not seen, but the link the word
        # shows from its only morpheme is, and goes with it.
        note = _shown_links_dropped([w])
    elif w.morphemes and (len(w.morphemes) > 1 or w.morphemes[0].fields or w.morphemes[0].link
                          or (w.morphemes[0].metadata or {}).get('form')):
        note = f' (its {len(w.morphemes)}-morpheme analysis is deleted)'
    if w.fields or w.link:
        note += ' (word values and link go to the left part)'
    # The word's extent as read: the cut moves with the word when an edit
    # before its sentence has moved it (core.fingerprint, `token_at`).
    ws.add_op({'kind': 'split_word', 'word_id': w.id, 'position': w.begin + cut,
               **({'space': cut - end} if cut > end else {}),
               'token_at': {'begin': w.begin, 'end': w.end}, 'morpheme_ids': morphs,
               **held_of([w.metadata]),
               **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)} {qv(w.surface)}', f'split into {qv(left)} + {qv(right)}{note}')})
    return ws.planned_note(1)


def _shown_links_dropped(words) -> str:
    """What a split or a merge says, with morphemes off, of the links its
    words show from their only morpheme (``shown_link_holder``), which go
    with the morphemes it deletes: " (its link "gam" goes)", or ''."""
    links = [h.link for h in map(shown_link_holder, words) if isinstance(h, Morpheme)]
    if not links:
        return ''
    names = ', '.join(qv(l.form) for l in links)
    return f' (the link{"s" if len(links) != 1 else ""} {names} shown on {"it" if len(words) == 1 else "these words"} ' \
           f'go{"es" if len(links) == 1 else ""})'


def _merge_note(ws: Workspace, doc, words: List[Word], held, spans, links, collapsed) -> str:
    """What becoming one word does to what is on ``words``, for the card, by a
    merge or by a retype that joins them. ``held`` the words as the plan leaves
    them, ``spans`` :func:`_joined_spans` and ``links`` :func:`_kept_link` of
    them, ``collapsed`` :func:`_collapsed_mwes`."""
    analysed = sum(1 for w in words if len(w.morphemes) > 1 or any(m.fields or m.link for m in w.morphemes))
    note = ''
    if ws.project.morphemes_hidden:
        note += _shown_links_dropped(words)
    elif analysed:
        note += f' ({analysed} morpheme analys{"es" if analysed != 1 else "is"} deleted)'
    comb = _combined_values(spans, ws.project)
    if comb:
        note += f' (values combined: {comb})'
    if links['delete_ids']:
        kept = next(w.link.form for w in held if w.link and w.link.id == links['keep_id'])
        note += f' (keeps the link "{kept}", drops {len(links["delete_ids"])})'
    if collapsed:
        note += ' (the multi-word expression ' + ', '.join(f'"{l.form}"' for l in collapsed) \
            + ' is dropped: its words become one)'
    # A layer that keeps its tokens coextensive with the words loses the
    # merged words' tokens, and what is on them, in the merge's own
    # transaction.
    note += loss_note(**count_delete_loss(_other_layers(ws, doc), [w.id for w in words], under=True,
                                          skip=_own_layers(ws)))
    return note


def t_merge_words(ws: Workspace, document: str, refs) -> str:
    """PLAN: merge consecutive words of one sentence into one."""
    doc = ws.doc(document)
    reshape_guards(ws, doc)
    refs = _refs(refs)
    if len(refs) < 2:
        raise ToolError('Give at least two word references in one sentence, e.g. ["s3.w2", "s3.w3"]',
                        kind='invalid-argument')
    named = [(r, _need(resolve_in(ws, doc, r, renumber=False), Word, r)) for r in refs]
    words = [w for _, w in named]
    sents = {resolve(doc, r.split('.')[0]).id for r in refs}
    if len(sents) != 1:
        raise ToolError('Words to merge must be in the same sentence', kind='invalid-argument')
    words.sort(key=lambda w: w.begin)
    for a, b in zip(words, words[1:]):
        if b.index != a.index + 1:
            raise ToolError(f'w{a.index} and w{b.index} are not consecutive; merge only adjacent words',
                            kind='invalid-argument')
        gap = doc.body[a.end:b.begin]
        if gap.strip():
            raise ToolError(f'"{gap.strip()}" lies between "{a.surface}" and "{b.surface}"; a merge would swallow it. '
                            'Respell or delete the punctuation first if the merge is really wanted.', kind='conflict')
    for w in words:
        _guard(ws, w, word_ref(next(s for s in doc.sentences if s.id in sents), w), merging=True)
    # After the guards: a word the plan already reshapes is said so first.
    for r, w in named:
        renumbered(ws, doc, r, w)
    _refuse_cut_in_merge(ws, next(iter(sents)), words, ' + '.join(refs))
    first, last = words[0], words[-1]
    merged = doc.body[first.begin:last.end]
    held = _as_planned(ws, words)
    spans = _joined_spans(held, ws.project)
    links = _kept_link(held, _planned_unlinks(ws))
    morphs = [m.id for w in words for m in w.morphemes]
    collapsed = _collapsed_mwes(ws, words)
    note = _merge_note(ws, doc, words, held, spans, links, collapsed)
    s = next(s for s in doc.sentences if s.id in sents)
    op = {'kind': 'merge_words', 'document_id': doc.id, 'word_id': first.id, 'other_ids': [w.id for w in words[1:]],
          'morpheme_ids': morphs, 'spans': spans, 'links': links,
          **held_of([w.metadata for w in words], merge=True),
          'mwe_ids': [l.id for l in collapsed],
          **labelled(f'{ws.doc_label(doc.id)} s{s.index}',
                     'merge ' + ' + '.join(f'w{w.index} {qv(w.surface)}' for w in words) + f' → {qv(merged)}{note}')}
    refuse_rule_on_merged(ws, op)
    ws.add_op(op)
    return ws.planned_note(1)


def t_delete_word(ws: Workspace, document: str, refs) -> str:
    """PLAN: delete word tokens (the text stays. Analysis, values, and links go)."""
    doc = ws.doc(document)
    reshape_guards(ws, doc)
    staged: List[Dict[str, Any]] = []
    words = [(ref, _need(resolve_in(ws, doc, ref), Word, ref)) for ref in _refs(refs)]
    going = {w.id for _, w in words}
    gone_mwes = set()
    full = _other_layers(ws, doc) if words else None
    deleted: List[Word] = []
    before = {'annotations': 0, 'links': 0}
    for ref, w in words:
        _guard(ws, w, ref)
        had = bool(w.fields or w.link or len(w.morphemes) > 1 or any(m.fields or m.link for m in w.morphemes))
        # The server trims a multi-word expression to its remaining members;
        # one member left is no expression, so the plan removes it outright.
        dropped = []
        for l in w.mwes:
            if l.id in gone_mwes:
                continue
            if _members_left(ws, l, going) < 2:
                gone_mwes.add(l.id)
                dropped.append(l)
        note = ' (its analysis, values, and link are deleted, the text is unchanged)' if had else ' (the text is unchanged)'
        if dropped:
            note += ' (the multi-word expression ' + ', '.join(f'"{l.form}"' for l in dropped) + ' goes with it)'
        elif w.mwes:
            note += ' (the multi-word expression ' + ', '.join(f'"{l.form}"' for l in w.mwes) + ' is left with its other words)'
        # Everything nested under the word on the layers this assistant does
        # not read goes with it, as core cascades the delete. Each row counts
        # what this word adds to the rows before it, so a relation between
        # two deleted words is counted once.
        upto = count_delete_loss(full, [x.id for x in deleted + [w]], skip=_own_layers(ws))
        note += loss_note(upto['annotations'] - before['annotations'], upto['links'] - before['links'])
        deleted.append(w)
        before = upto
        staged.append({'kind': 'delete_word', 'word_id': w.id, 'morpheme_ids': [m.id for m in w.morphemes],
                       'link_ids': [l.id for l in dropped],
                       **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)} {qv(w.surface)}', f'delete the word token{note}')})
    ws.add_ops(staged)
    return ws.planned_note(len(staged))


def sentence_start_at(body: str, before: int, begin: int) -> int:
    """Where a sentence starting with the word at ``begin`` starts, as a
    Ctrl+click on it does (``sentenceStartAt``): the marks right against the
    word go with it ("¿", an opening quote), unless they touch the word
    before too, which ends at ``before``."""
    between = body[before:begin]
    marks = len(between) - max((i + 1 for i, ch in enumerate(between) if ch.isspace()), default=0)
    return begin - marks if marks < len(between) else begin


def t_split_sentence(ws: Workspace, document: str, ref: str, before_word: int) -> str:
    """PLAN: start a new sentence at a word of an existing one."""
    doc = ws.doc(document)
    reshape_guards(ws, doc)
    s = _need(resolve(doc, ref), Sentence, ref)
    # before_word is a word number, read when the sentence was.
    ws.refuse_moved_sentence(doc, s.index, ref)
    _guard(ws, s, ref)
    try:
        n = whole(before_word, 'before_word')
    except ValueError:
        raise ToolError('before_word must be a word number (the first word of the new sentence)',
                        kind='invalid-argument') from None
    if not 2 <= n <= len(s.words):
        raise ToolError(f'before_word must be between 2 and {len(s.words)} for {ref} (a split before w1 changes nothing)',
                        kind='invalid-argument')
    w = s.words[n - 1]
    # The same, staged the other way round: a word a merge folds into the
    # word before it starts no sentence.
    if any(w.id in (op.get('other_ids') or []) for op in ws.ops if op.get('kind') == 'merge_words'):
        raise ToolError(CUT_IN_MERGE.format(ref=ref), kind='conflict', code='text', advice=CUT_IN_MERGE_ADVICE)
    renumbered_cut(ws, s, w, f'{ws.doc_label(doc.id)} {ref}', n)
    refuse_cut_listed_otherwise(ws, s, w, n, f'{ws.doc_label(doc.id)} {ref}')
    cut = sentence_start_at(doc.body, s.words[n - 2].end, w.begin)
    left = doc.body[s.begin:cut].strip()
    right = doc.body[cut:s.end].strip()
    note = ' (sentence values such as the translation stay with the first part)' if s.fields else ''
    # A relation a layer keeps inside one sentence goes when the cut leaves
    # its ends on two sides, in the split's own transaction.
    note += loss_note(len(other_layers_crossing(_other_layers(ws, doc), ws.project.sentence_layer_id,
                                                s.id, cut)))
    # A multi-word expression this plan links is cut by the split as one in
    # the document is (an expression never spans sentences), so it is told
    # the same. One that replaces an expression over the same words is that
    # expression, counted once.
    planned = [(op.get('existing_link_id') or f'planned {i}', op['token_ids'])
               for i, op in enumerate(ws.ops) if op.get('kind') == 'link_phrase']
    note += split_mwe_note(doc, s, n, planned)
    ws.add_op({'kind': 'split_sentence', 'sentence_id': s.id, 'position': cut,
               'token_at': {'begin': s.begin, 'end': s.end}, **held_of([s.metadata]),
               **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)}',
                          f'split before w{n} {qv(w.surface)} → {qv(left[:40])} | {qv(right[:40])}{note}')})
    return ws.planned_note(1)


def _mwe_words_drawn(tokens: List[str], place: Dict[str, tuple]) -> int:
    """How many of a multi-word expression's words are drawn, as plaid-igt
    derive.js ``attachMwes`` draws it: its words in the sentence of its first
    word (``place``, a word id's sentence key), when there are two or more,
    else none."""
    homes = [place[t] for t in tokens if t in place]
    if not homes:
        return 0
    here = homes.count(min(homes))
    return here if here >= 2 else 0


def split_mwe_note(doc, s: Sentence, n: int, planned: Sequence[tuple] = ()) -> str:
    """What splitting ``s`` before its word ``n`` does to the multi-word
    expressions over its words, by plaid-igt's rule for the split dialog
    (``sentenceSplitLoss``, RL2): one left with fewer than two words in the
    sentence of its first word is not shown, one left with fewer words than
    before is shown in part. Neither is deleted: a merge shows it whole
    again. " (1 multi-word expression will not be shown until the sentences
    are merged again)", or ''. ``planned`` adds the expressions a plan
    links, each ``(key, token ids)``, the key the link id it replaces if any."""
    before = {w.id: (t.index, 0) for t in doc.sentences for w in t.words}
    after = dict(before)
    after.update({w.id: (s.index, 1) for w in s.words[n - 1:]})
    expressions = {link.id: link.tokens for w in s.words for link in w.mwes}
    expressions.update(planned)
    hidden = partial = 0
    for tokens in expressions.values():
        was, now = _mwe_words_drawn(tokens, before), _mwe_words_drawn(tokens, after)
        if now >= was:
            continue
        if now == 0:
            hidden += 1
        else:
            partial += 1

    def many(k: int) -> str:
        return f'{k} multi-word expression{"s" if k != 1 else ""}'
    said = ([f'{many(hidden)} will not be shown'] if hidden else []) + (
        [f'{many(partial)} will be shown only in part'] if partial else [])
    return f' ({" and ".join(said)} until the sentences are merged again)' if said else ''


def link_merge(kept: Sentence, gone: Sentence, unlinked=frozenset()) -> Optional[dict]:
    """What a merge of ``gone`` into ``kept`` writes of their links, as the
    app's merge does (plaid-igt mutations/sentences.js planLinkMerge), so the
    merged sentence keeps the links of both: each relation on gone's end moves
    to kept's end, one that would join kept to itself or repeat one kept holds
    (same ends, same label) is deleted, and gone's end goes. None when either
    has no end: the server moves a lone end with its links itself. The
    relations the plan removes (``unlinked``) are left out: they are gone by then.
    ``{gone_end, kept_end, moves: [{id, end}], drops: [id]}``."""
    if not gone.link_end or not kept.link_end:
        return None
    at = lambda e: kept.link_end if e == gone.link_end else e  # noqa: E731
    seen = {l.id: l for l in [*kept.links, *gone.links] if l.id not in unlinked}
    on_gone = [l for l in seen.values() if gone.link_end in (l.source_end, l.target_end)]
    held = {(l.source_end, l.target_end, l.label) for l in seen.values() if l not in on_gone}
    moves, drops = [], []
    for l in on_gone:
        key = (at(l.source_end), at(l.target_end), l.label)
        if key[0] == key[1] or key in held:
            drops.append(l.id)
            continue
        held.add(key)
        if l.source_end == gone.link_end:
            moves.append({'id': l.id, 'end': 'source'})
        if l.target_end == gone.link_end:
            moves.append({'id': l.id, 'end': 'target'})
    return {'gone_end': gone.link_end, 'kept_end': kept.link_end, 'moves': moves, 'drops': drops}


def t_merge_sentences(ws: Workspace, document: str, ref: str) -> str:
    """PLAN: merge a sentence into the one before it."""
    doc = ws.doc(document)
    reshape_guards(ws, doc)
    s = _need(resolve(doc, ref), Sentence, ref)
    ws.refuse_moved_sentence(doc, s.index, ref, words=False)
    if s.index < 2:
        raise ToolError(f'{ref} is the first sentence; name the sentence to merge into the one before it',
                        kind='invalid-argument')
    prev = doc.sentences[s.index - 2]
    _guard(ws, s, ref, merging=True)
    _guard(ws, prev, f's{prev.index}', merging=True)
    spans = _joined_spans(_as_planned(ws, [prev, s]), ws.project)
    comb = _combined_values(spans, ws.project)
    links = link_merge(prev, s, {op['link_id'] for op in ws.ops if op.get('kind') == 'unlink_sentences'})
    op = {'kind': 'merge_sentences', 'sentence_id': prev.id, 'other_id': s.id, 'spans': spans,
          **held_of([prev.metadata, s.metadata], merge=True),
          **({'links': links} if links else {}),
          **labelled(ws.doc_label(doc.id), f'merge s{s.index} {qv(s.text[:30])} into s{prev.index} {qv(prev.text[:30])}'
                     + (f' (values combined: {comb})' if comb else ''))}
    refuse_rule_on_merged(ws, op)
    with ws.staging():
        # A link the merge removes takes no new label.
        ws.take_back([o for o in ws.ops if o.get('kind') == 'relabel_sentence_link'
                      and o['link_id'] in ((links or {}).get('drops') or [])])
        ws.add_op(op)
    return ws.planned_note(1)


def delete_text_ops(body: str, begin: int, end: int) -> Tuple[List[Dict[str, Any]], Tuple[int, int]]:
    """The text ops deleting the text at ``begin``-``end`` of ``body``, and
    the stretch they delete, in code points. Mirror of plaid-igt's
    ``planDeleteText`` (``domain/mutations/alignment.js``): the text and the
    whitespace around it go, keeping one separator when text is left on both
    sides, at the end of the text before. It is a line break when there is
    one on either side or in the deleted text's own ends, else the first
    whitespace there is, and none where there is none."""
    before, after, text = body[:begin], body[end:], body[begin:end]
    space_before = before[len(before.rstrip()):]
    space_after = after[:len(after) - len(after.lstrip())]
    start, stop = begin - len(space_before), end + len(space_after)
    both = start > 0 and stop < len(body)
    lead = text[:len(text) - len(text.lstrip())]
    trail = text[len(lead):][len(text.strip()):]
    spaces = space_before + lead + trail + space_after if both else ''
    separator = '\n' if '\n' in spaces else spaces[:1]
    kept = 1 if both and space_before else 0
    index = start + kept
    ops: List[Dict[str, Any]] = [{'type': 'delete', 'index': index, 'value': stop - index}]
    if separator and not (kept and space_before[0] == separator):
        ops.append({'type': 'insert', 'index': start, 'value': separator})
        if kept:
            ops.append({'type': 'delete', 'index': start + 1, 'value': 1})
    return ops, (index, stop)


def _tokens_within(raw, begin: int, end: int) -> List[str]:
    """The tokens of every layer of the document ``raw`` that a deletion of
    ``begin``-``end`` leaves no letter of: those inside it, and a zero-width
    one strictly inside it."""
    return [t['id'] for tl in (raw or {}).get('text_layers') or [] for layer in tl.get('token_layers') or []
            for t in layer.get('tokens') or []
            if begin <= t['begin'] and t['end'] <= end and (t['begin'] < t['end'] or begin < t['begin'] < end)]


def t_delete_sentence(ws: Workspace, document: str, refs) -> str:
    """PLAN: delete whole sentences, their text and everything on them."""
    doc = ws.doc(document)
    reshape_guards(ws, doc)
    refs = _refs(refs)
    if not refs:
        raise ToolError('Give the sentences to delete, e.g. ["s3"]', kind='invalid-argument')
    found = []
    for ref in refs:
        s = _need(resolve(doc, ref), Sentence, ref)
        ws.refuse_moved_sentence(doc, s.index, ref, words=False)
        if all(s.id != x.id for _, x in found):
            found.append((ref, s))
    full = _other_layers(ws, doc)
    staged: List[Dict[str, Any]] = []
    for ref, s in found:
        where = f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)}'
        word_ids = [w.id for w in s.words]
        morpheme_ids = [m.id for w in s.words for m in w.morphemes]
        _guard(ws, s, ref, word_ids=word_ids)
        # The other order of `refuse_text_in_deleted_sentence`.
        for op in ws.ops:
            if op.get('kind') == 'edit_text' and op.get('document_id') == doc.id \
                    and op['begin'] < max(s.end, s.begin + 1) and s.begin < max(op['end'], op['begin'] + 1):
                raise ToolError(f'{where}: this plan already retypes this sentence.', kind='conflict',
                                code='text', advice='Plan one of them, or discard_plan to start over', sentence_id=s.id)
        if any(b < s.end and s.begin < e for b, e in ws.planned_respells(doc.text_id)):
            raise ToolError(f'{where}: this plan already respells a word of this sentence.', kind='conflict',
                            code='text', advice='Plan one of them, or discard_plan to start over', sentence_id=s.id)
        spans = [sp.id for sp in s.fields.values()] + [sp.id for w in s.words for sp in w.fields.values()] \
            + [sp.id for w in s.words for m in w.morphemes for sp in m.fields.values()]
        links = [l.id for w in s.words for l in [w.link] + [m.link for m in w.morphemes] if l is not None]
        # A multi-word expression left with one member in another sentence
        # is no expression: it goes first, as with a deleted word. One whose
        # members all go is taken with them.
        mwes = [l.id for l in {l.id: l for w in s.words for l in w.mwes}.values()
                if 0 < _members_left(ws, l, word_ids) < 2]
        # What the deletion takes of the layers this assistant does not read:
        # every token with no letter left.
        others = count_delete_loss(full, _tokens_within(full, *delete_text_ops(doc.body, s.begin, s.end)[1]),
                                   skip=_own_layers(ws))
        cut = s.text[:40] + ('…' if len(s.text) > 40 else '')
        staged.append({'kind': 'delete_sentence', 'document_id': doc.id, 'sentence_id': s.id, 'old': s.text,
                       'word_ids': word_ids, 'morpheme_ids': morpheme_ids, 'span_ids': spans,
                       'link_ids': links + mwes, 'mwe_ids': mwes,
                       **labelled(where, f'delete the sentence {qv(cut)} and everything on it'
                                  + loss_note(others['annotations'], others['links']))})
    ws.add_ops(staged)
    return ws.planned_note(len(staged))


# --- text edits ----------------------------------------------------------------

def _guard_text_edit(ws: Workspace, text_id: Optional[str], begin: int, end: int, where: str,
                     token_ids=()) -> None:
    """The refusals every text edit owes, whichever tool stages it.

    A region edit shifts everything after it, so it may only sit after every
    respelling of the same text in the plan (the executor runs region edits
    first, then respellings with their still-valid offsets), and regions must
    not overlap. ``token_ids`` is the words and morphemes the edit will name
    as deleted, which nothing else in the plan may be anchored to."""
    for b, e in ws.planned_respells(text_id):
        if e > begin:
            raise ToolError(f'{where}: a respelling is planned at {b}-{e} in the same text, after this point;',
                            kind='conflict',
                            code='text', advice='plan the respellings in a separate plan (or discard_plan)')
    for op in ws.ops:
        if op.get('kind') == 'edit_text' and op.get('text_id') == text_id and (op['begin'], op['end']) != (begin, end) \
                and op['begin'] < max(end, begin + 1) and begin < max(op['end'], op['begin'] + 1):
            raise ToolError(f'{where}: overlaps a text edit already planned at {op["begin"]}-{op["end"]}',
                            kind='conflict')
    refuse_text_in_deleted_sentence(ws, next((d for d in ws._docs.values() if d.text_id == text_id), None),
                                    begin, end, where)
    refuse_comment_and_text_edit(ws, token_ids, where, commenting=False)


def _clean_text(text: str) -> str:
    text = (text or '').replace('\r\n', '\n').strip('\n')
    if not text.strip():
        raise ToolError('text must not be empty', kind='invalid-argument')
    return text


def t_append_text(ws: Workspace, document: str, text: str) -> str:
    """PLAN: add sentences at the end of a document."""
    doc = ws.doc(document)
    reshape_guards(ws, doc)
    text = _clean_text(text)
    at = len(doc.body)
    _guard_text_edit(ws, doc.text_id, at, at, f'{ws.doc_label(doc.id)}: append')
    sep = '' if not doc.body or doc.body.endswith('\n') else '\n'
    # Every append stands at the end of the stored text, so a second one goes
    # on from the text the plan already adds there.
    earlier = next((op for op in ws.ops if op.get('kind') == 'edit_text' and op.get('text_id') == doc.text_id
                    and op.get('sentence_id') is None and op['begin'] == op['end'] == at), None)
    if earlier is not None:
        text = earlier['new'][len(sep):] + '\n' + text
    sents = split_sentences(text)
    words = planned_word_count(ws.project, text)
    op = {'kind': 'edit_text', 'document_id': doc.id, 'text_id': doc.text_id, 'sentence_id': None,
          'begin': at, 'end': at, 'old': '', 'new': sep + text, 'word_ids': [], 'morpheme_ids': [],
          'words_added': words, 'tokens_changed': 0,
          **labelled(ws.doc_label(doc.id), f'append {len(sents)} sentence{"s" if len(sents) != 1 else ""} '
                     f'({words} words): {qv(text[:60] + ("…" if len(text) > 60 else ""))}')}
    with ws.staging():
        if earlier is not None:
            ws.take_back([earlier])
        ws.add_op(op)
    return ws.planned_note(1) + (' The text goes after the text this plan already adds at the end of the document, '
                                 'as one change.' if earlier is not None else '')


def t_retype_sentence(ws: Workspace, document: str, ref: str, text: str) -> str:
    """PLAN: replace one sentence's baseline text."""
    doc = ws.doc(document)
    reshape_guards(ws, doc)
    s = _need(resolve(doc, ref), Sentence, ref)
    # Its words too: the new text is typed against the words the model read,
    # and another person's edit since then would be typed over unseen, and
    # the words it numbers as read would not be the ones it read (REV-GUARD
    # M1). The sentence first, so a number another sentence has now is said
    # as that.
    ws.refuse_moved_sentence(doc, s.index, ref, words=False)
    try:
        ws.refuse_moved_sentence(doc, s.index, ref)
    except ToolError:
        # Said for a retype, which names no word (REV2-GUARD S1).
        raise ToolError(f'{plain_quote(doc.name or "")} {ref}: s{s.index} has changed since this conversation read '
                        f'it. Read s{s.index} again with read_document, then retype it.', kind='conflict',
                        sentence_id=s.id) from None
    if not (text or '').strip():
        raise ToolError('text must not be empty (delete_sentence deletes a sentence)', kind='invalid-argument')
    text = _clean_text(text)
    b, e = s.begin, s.end
    while b < e and doc.body[b].isspace():
        b += 1
    while e > b and doc.body[e - 1].isspace():
        e -= 1
    old = doc.body[b:e]
    prev = retype_of(ws.ops, s.id)
    if old == text:
        if prev is not None:
            return _take_back_retype(ws, doc, s, ref, prev)
        return ws.planned_note(0)
    # The word ids, not the sentence's: a retype may respell or remove any
    # word of the sentence, and the analysis guard compares word ids. Handed a
    # sentence id it could never fire, so set_analysis then retype staged both
    # and approval silently dropped one of them.
    word_ids = [w.id for w in s.words]
    morpheme_ids = [m.id for w in s.words for m in w.morphemes]
    _guard(ws, s, ref, word_ids=word_ids)
    _guard_text_edit(ws, doc.text_id, b, e, f'{ws.doc_label(doc.id)} {ref}', word_ids + morpheme_ids)
    n = len(split_sentences(text))
    # The sentence's words once retyped, which its word references name from
    # now on in this plan (`retyped`).
    extents = _word_extents(ws, doc)
    planned = planned_words(ws.project, doc.body, s.words, b, old, text, extents)
    left, _numbered = words_once_retyped(ws.project, doc.body, s.words, b, old, text, extents)
    # What it adds and what of the sentence's tokens it changes or removes,
    # punctuation included, which a job's report counts (RPF-A8).
    added, changed = retype_effects(ws.project, doc.body, s.words, b, old, text, extents, planned)
    op = {'kind': 'edit_text', 'document_id': doc.id, 'text_id': doc.text_id, 'sentence_id': s.id,
          'begin': b, 'end': e, 'old': old, 'new': text,
          'word_ids': word_ids, 'morpheme_ids': morpheme_ids, 'planned_words': planned,
          'words_added': added, 'tokens_changed': changed,
          **labelled(f'{ws.doc_label(doc.id)} {plain_ref(doc, ref)}',
                     'retype {} → {}'.format(*map(qv, retype_sides(old, text)))
                     + (f' ({n} sentences)' if n > 1 else '')
                     + f' ({_retype_effects(ws, s, b, old, text, extents, doc.body, left)})'
                     + _joins_note(ws, doc, s, left))}
    moved = restage_on_retype(ws, doc, s, op, f'{ws.doc_label(doc.id)} {ref}')
    refuse_retype_under_rule(ws, op, f'{ws.doc_label(doc.id)} {ref}', s.index)
    # Each value planned earlier on a word of the sentence follows its word,
    # and where that word's number changes the answer says so: a model that
    # meant the number of the text it was about to type sees where the value
    # is (REV-GUARD S1).
    shifted = []
    for i, value in moved:
        was = ws.ops[i]
        p = was.get(PLANNED)
        if p is not None:
            before, form, how = p.get('index'), p.get('surface') or '', 'as an earlier retype listed it'
        else:
            w = next((w for w in s.words if w.id == was.get('token_id')), None)
            before, form, how = (w.index, w.surface, 'as read') if w is not None else (None, '', '')
        after = value[PLANNED]['index']
        if before != after:
            f = ws.project.field_by_layer(value.get('layer_id'))
            # Its old place with its form and its numbering, so it cannot be
            # read as the word at that number in another (REV2-GUARD note).
            shifted.append(f'{f.name if f else "the value"} planned on s{s.index}.w{before} {qv(form)} {how} is '
                           f'now on s{s.index}.w{after} {qv(value[PLANNED]["surface"])}')
    ws.add_op(op)
    for i, value in moved:
        ws.replace_op(i, value)
    ws._gone_at = -1
    note = ws.planned_note(1)
    if shifted:
        note += f' Values planned earlier stay on their words: {", ".join(shifted)}.'
    if planned is not None:
        said = listing(s, planned, other_listings(ws, s, planned), later(ws, NO_EXACT_LISTED), held_by(ws))
        # Shown now, it stays in the model's context whatever the plan does.
        note_listing(ws, doc, s, planned)
        return f'{note}{gone_words(s, planned)} {said}'
    return f'{note} Its words cannot be numbered before it is applied: ' + next_step(
        ws, 'plan values on them once the retype is applied.',
        'no value can be planned on them in this piece: they are offered for filling straight after.')


def _take_back_retype(ws: Workspace, doc, s, ref: str, prev) -> str:
    """A retype back to the text the sentence has: the plan's retype of it
    is taken back (REV-GUARD N5). Its listing stays in the model's context
    and keeps being asked of every reference into the sentence
    (``retyped.refuse_listed_otherwise``). A value planned on its words by
    the retype's numbering needs the retype, so then it stays and the
    answer says why."""
    on = [o for o in ws.ops if (o.get(PLANNED) or {}).get('sentence_id') == s.id]
    if on:
        named = ', '.join(o.get('label') or o.get('kind') for o in on[:3]) + (' and more' if len(on) > 3 else '')
        raise ToolError(f'{ws.doc_label(doc.id)} {ref}: this is the text s{s.index} has now, and this plan retypes '
                        f'it as {qv(prev.get("new") or "")} with values on its words as that retype numbers them '
                        f'({named}), so the retype stays in the plan.', kind='conflict',
                        advice='To keep the text as it is, discard_plan drops the whole plan, then plan again '
                               'without the retype.', sentence_id=s.id)
    ws.take_back([prev])
    held = held_changes(ws)
    return (f'Took back the planned retype of s{s.index}: it keeps its text. The plan now holds {held} '
            f'change{"s" if held != 1 else ""}.')


#: How much of each side of a retype its card line shows, in code points,
#: and at most how far before the first difference a cut there starts.
RETYPE_SHOWN, RETYPE_BEFORE = 40, 20


def retype_sides(old: str, new: str) -> tuple:
    """The two texts of a retype as its card line shows them, each cut to
    :data:`RETYPE_SHOWN` with an ellipsis where text is left out. Cut from
    the start while the first difference is inside what is shown. Past it,
    where both cuts would read the same (2026-12-07, a change at word 9),
    both are cut from the start of the word before the one the difference
    is in, at most :data:`RETYPE_BEFORE` before it, after an ellipsis. A
    cut never falls inside a character a person sees as one."""
    def cut(text: str, at: int) -> str:
        part = clip_caption(text[at:], RETYPE_SHOWN)
        return ('…' if at else '') + part + ('…' if at + len(part) < len(text) else '')
    d = 0
    while d < min(len(old), len(new)) and old[d] == new[d]:
        d += 1
    if d < max(len(clip_caption(old, RETYPE_SHOWN)), len(clip_caption(new, RETYPE_SHOWN))):
        return cut(old, 0), cut(new, 0)
    at = d
    while at > 0 and not old[at - 1].isspace():
        at -= 1
    while at > 0 and old[at - 1].isspace():
        at -= 1
    while at > 0 and not old[at - 1].isspace():
        at -= 1
    at = character_start(old, max(at, d - RETYPE_BEFORE))
    return cut(old, at), cut(new, at)


def _word_extents(ws: Workspace, doc) -> List[tuple]:
    """Every token of the word layer as ``(begin, end)``, punctuation tokens
    too, which core's trim of an edit reads (``retyped.trimmed``)."""
    raw = _other_layers(ws, doc)
    return [(t['begin'], t['end']) for tl in (raw or {}).get('text_layers') or []
            for layer in tl.get('token_layers') or [] if layer.get('id') == ws.project.word_layer_id
            for t in layer.get('tokens') or []]


def _joins_note(ws: Workspace, doc, s: Sentence, left) -> str:
    """The words a retype joins, for the card: each group by its numbers as
    read, with what becoming one word does to what is on them, as a merge's
    card says it."""
    by_id = {w.id: w for w in s.words}
    out = ''
    for p in left:
        words = [by_id[i] for i in [p['word_id'], *(p.get('joined') or [])] if i in by_id]
        if len(words) < 2:
            continue
        held = _as_planned(ws, words)
        out += (' (joins ' + ' + '.join(f's{s.index}.w{w.index} {qv(w.surface)}' for w in words)
                + f' → {qv(p["surface"])})'
                + _merge_note(ws, doc, words, held, _joined_spans(held, ws.project),
                              _kept_link(held, _planned_unlinks(ws)), _collapsed_mwes(ws, words)))
    return out


def _retype_effects(ws: Workspace, s: Sentence, at: int, old: str, text: str, extents=(), body: str = '',
                    left=()) -> str:
    """What a retype does to the sentence's words, for the card. The text is
    sent as edits at their place, word by word (``retyped.word_gaps``), and
    the server's plain rule decides: a word with a letter of it left keeps
    its token and its analysis, a word all of whose letters the edits replace
    or delete is deleted with its analysis, and text between words becomes
    new words with none. A character the word layer's ignored-tokens rule
    leaves out of a word, typed at its edge, stays out of it. The analyzed
    words an edit reaches are named, those that carry their analysis onto a
    new spelling apart from those that lose it. The words the retype joins
    (``left``) are left to :func:`_joins_note`."""
    from .stats import _analyzed
    gaps = [(g['start'], g['end'], g['value'])
            for g in trimmed(body, word_gaps(old, text, at, ws.project.ignored_cfg), extents or [(w.begin, w.end) for w in s.words])]

    cfg = ws.project.ignored_cfg

    def reached(w) -> bool:
        # Typed at an edge with no space or left-out character between: the
        # word takes it (``retyped.reaches``, the one rule).
        return reaches(gaps, w.begin, w.end, cfg)

    def lost(w) -> bool:
        # every letter of it inside a stretch the edits delete or replace
        return all(any(gb <= i < ge for gb, ge, _ in gaps)
                   for i in range(w.begin, w.end) if not old[i - at].isspace())

    joined = {i for p in left if p.get('joined') for i in [p['word_id'], *p['joined']]}
    touched = [w for w in s.words if _analyzed(w) and reached(w) and w.id not in joined]
    kept = [w for w in touched if not lost(w)]
    gone = [w for w in touched if lost(w)]
    out = ('Changed words keep their analysis while a letter of theirs is left, words all of whose letters '
           'change or go lose theirs, new words start unanalyzed. Sentence fields stay')
    # Each by its number as read beside its spelling: two words spelled
    # alike are told apart (REV-RR-3).
    if kept:
        out += '. Analyzed words changed: ' + ', '.join(f's{s.index}.w{w.index} {qv(w.surface)}' for w in kept)
    if gone:
        out += '. Analyzed words that lose their analysis: ' + ', '.join(f's{s.index}.w{w.index} {qv(w.surface)}'
                                                                          for w in gone)
    return out
