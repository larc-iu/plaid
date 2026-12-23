"""Links between two sentences of one document (plaid-igt
domain/sentenceLinks.js): "s3 is an ungrammatical form of s1".

One tool, ``sentence_links``, behind a short description and a manual under
``action="help"``, since few conversations touch a link. It lists links, and
plans making, relabelling and removing one. A link joins two sentences of ONE
document, and its label is one of the project's list: an unknown label is
refused with the list, and a label is never made here (a maintainer edits the
list under Settings, Annotation). Two sentences hold at most one link, in
either direction.

Storage, as the app keeps it: a span on each linked sentence in the span layer
marked ``igt.sentenceLinks = "ends"``, and a relation between the two spans in
the relation layer marked ``"links"``, its value the label. Both layers are
read by their mark (``project.sentence_link_layers``). A link is a person's:
the executor writes no provenance on it, so the card offers one Approve.

An unlink leaves the ends in place, so a link the same plan makes after it
can name them. A job never gets the tool (``toolkit.JOB_LEFT_OUT``) and lists a link it
somehow holds as proposed, never applied (``jobapply.PROPOSED_KINDS``).
"""

from typing import List, Optional

from ..core.bidi import qv
from ..core.plan import labelled
from ..core.tools import ToolError
from .project import Sentence, SentenceLink, resolve
from .tools import back_to_stored

LINK, RELABEL, UNLINK = 'link_sentences', 'relabel_sentence_link', 'unlink_sentences'
KINDS = (LINK, RELABEL, UNLINK)

#: The most links a list shows.
MAX_LISTED = 60
#: The most documents a project-wide list reads.
MAX_DOCUMENTS = 20

HELP = '''sentence_links: links between two sentences of one document.

A link reads from one sentence to another: s3 "ungrammatical form of" s1 means s3 is an ungrammatical \
form of s1. A read shows each sentence's links on a "Sentence links:" line: "ungrammatical form of s1" on \
s3, "s3 is ungrammatical form of this" on s1. The label is one of the project's list (below). A link never \
joins sentences of two documents, and two sentences hold at most one link.

Actions:
  list     document: that document's links. No document: every document's, up to 20 documents. label narrows \
to one label.
  link     document, sentence (the one that IS the label, "s3"), other ("s1"), label. PLAN.
  relabel  document, sentence, other, label: the link between the two, given another label. PLAN.
  unlink   document, sentence, other: the link between the two removed. PLAN.

The list of labels is the project's: a label not in it is refused, and a maintainer adds or renames a label \
under Settings, Annotation, Sentence links (a rename changes every link that uses it). A judgment mark (*, ?) is a sentence field, not a link.'''


def t_sentence_links(ws, action: str, document: Optional[str] = None, sentence: Optional[str] = None,
                     other: Optional[str] = None, label: Optional[str] = None) -> str:
    """PLAN: links between sentences, behind one action argument (see HELP)."""
    act = (action or '').strip().lower()
    if act == 'help':
        return HELP + '\n\nLabels: ' + (', '.join(qv(l) for l in ws.project.link_labels) or '(none)')
    if act == 'list':
        return _list(ws, document, (label or '').strip() or None)
    if act not in ('link', 'relabel', 'unlink'):
        raise ToolError('action is one of help, list, link, relabel, unlink. Call with action "help" first.',
                        kind='invalid-argument')
    if not ws.project.links_layer_id:
        raise ToolError('This project has no sentence links yet. A project maintainer has to make the first sentence '
                        'link, in the Analyze tab.', kind='not-found')
    doc = ws.doc(_need(document, 'document'))
    a = _sentence(doc, _need(sentence, 'sentence'))
    b = _sentence(doc, _need(other, 'other'))
    if a.id == b.id:
        raise ToolError(f'{sentence} and {other} are one sentence. A sentence is never linked to itself.',
                        kind='invalid-argument')
    held = _held(a, b)
    # A link this plan removes is gone for what the plan stages after it, so
    # unlink then link reverses a link or gives it to another pair.
    if held and any(op.get('kind') == UNLINK and op.get('link_id') == held.id for op in ws.ops):
        held = None if act == 'link' else held
    planned = _planned(ws, a, b)
    if act == 'link':
        lab = _label(ws, label)
        if held or (planned and planned.get('kind') == LINK):
            raise ToolError(f's{a.index} and s{b.index} are linked already. Use action "relabel" to change the '
                            'label, or "unlink".', kind='conflict')
        ws.add_op({'kind': LINK, 'document_id': doc.id, 'source_id': a.id, 'target_id': b.id, 'value': lab,
                   'source_end': a.link_end, 'target_end': b.link_end,
                   **_link_label(ws, doc, a, b, lab)})
        return ws.planned_note(1)
    if planned:
        # The link this plan makes, or makes again: corrected or taken out of
        # the plan, which is all there is of it.
        if act == 'unlink':
            return back_to_stored(ws, [planned], stays='the link is not made')
        lab = _label(ws, label)
        src, tgt = (a, b) if planned['source_id'] == a.id else (b, a)
        ws.add_op({**planned, 'value': lab, **_link_label(ws, doc, src, tgt, lab)})
        return ws.planned_note(1)
    if not held:
        raise ToolError(f's{a.index} and s{b.index} are not linked.', kind='not-found')
    if any(held.id in ((op.get('links') or {}).get('drops') or []) for op in ws.ops):
        raise ToolError(f'The merge this plan makes already removes the link of s{a.index} and s{b.index}.',
                        kind='conflict')
    if act == 'relabel':
        lab = _label(ws, label)
        if held.label == lab:
            return back_to_stored(ws, [op for op in ws.ops if op.get('kind') in (RELABEL, UNLINK)
                                       and op.get('link_id') == held.id])
        src, tgt = (a, b) if held.source == a.index else (b, a)
        ws.add_op({'kind': RELABEL, 'document_id': doc.id, 'link_id': held.id, 'value': lab, 'was': held.label,
                   'sentence_id': src.id,
                   **labelled(f'{ws.doc_label(doc.id)} s{src.index}',
                              f'relabel the link to s{tgt.index}: {qv(held.label)} → {qv(lab)}')})
        return ws.planned_note(1)
    src, tgt = (a, b) if held.source == a.index else (b, a)
    # The ends stay: an end holding no link is harmless, and a link the same
    # plan makes may name it (REV-SENTLINK F3).
    spare: list = []
    ws.add_op({'kind': UNLINK, 'document_id': doc.id, 'link_id': held.id, 'spare_ends': spare,
               'sentence_id': src.id,
               **labelled(f'{ws.doc_label(doc.id)} s{src.index}',
                          f'remove the link to s{tgt.index} ({qv(held.label)})')})
    return ws.planned_note(1)


def _link_label(ws, doc, a: Sentence, b: Sentence, lab: str) -> dict:
    """The card line of a link from ``a`` to ``b``."""
    return labelled(f'{ws.doc_label(doc.id)} s{a.index}',
                    f'link to s{b.index} as {qv(lab)} (s{a.index} is {lab} s{b.index})')


def _need(value, name: str) -> str:
    v = value.strip() if isinstance(value, str) else ''
    if not v:
        raise ToolError(f'This action needs {name}.', kind='invalid-argument')
    return v


def _sentence(doc, ref: str) -> Sentence:
    try:
        found = resolve(doc, ref)
    except ValueError as e:
        raise ToolError(str(e), kind='not-found') from None
    if not isinstance(found, Sentence):
        raise ToolError(f'{ref} is not a sentence. Name a sentence as sN.', kind='invalid-argument')
    return found


def _label(ws, label: Optional[str]) -> str:
    lab = (label or '').strip()
    labels = ws.project.link_labels
    if lab in labels:
        return lab
    near = [l for l in labels if l.lower() == lab.lower()]
    if near:
        return near[0]
    raise ToolError(f'{qv(lab)} is not one of the project\'s labels: ' + (', '.join(qv(l) for l in labels) or '(none)')
                    + '. Use one of them. A new label is added by a maintainer under Settings, Annotation.',
                    kind='not-found')


def _held(a: Sentence, b: Sentence) -> Optional[SentenceLink]:
    return next((l for l in a.links if {l.source, l.target} == {a.index, b.index}), None)


def _planned(ws, a: Sentence, b: Sentence) -> Optional[dict]:
    return next((op for op in ws.ops if op.get('kind') == LINK
                 and {op.get('source_id'), op.get('target_id')} == {a.id, b.id}), None)


def _links_of(doc) -> List[SentenceLink]:
    seen, out = set(), []
    for s in doc.sentences:
        for l in s.links:
            if l.id not in seen:
                seen.add(l.id)
                out.append(l)
    return sorted(out, key=lambda l: (l.source, l.target))


def _list(ws, document: Optional[str], label: Optional[str]) -> str:
    if not ws.project.links_layer_id:
        return 'This project has no sentence links.'
    if document:
        docs = [ws.doc(document)]
        unread = 0
    else:
        ids = _documents_with_links(ws, label)
        docs = [ws.doc(i) for i in ids[:MAX_DOCUMENTS]]
        unread = len(ids) - len(docs)
    lines, total = [], 0
    for doc in docs:
        links = [l for l in _links_of(doc) if label is None or l.label == label]
        if not links:
            continue
        lines.append(f'{ws.doc_label(doc.id, quote=True)}:')
        for l in links:
            total += 1
            if total <= MAX_LISTED:
                lines.append(f'  s{l.source} {l.label} s{l.target}')
    narrowed = f' labelled {qv(label)}' if label else ''
    if not total:
        return f'No sentence links{narrowed}' + (f' in {ws.doc_label(docs[0].id, quote=True)}.' if document else '.')
    head = f'{total} sentence link{"s" if total != 1 else ""}{narrowed}'
    if total > MAX_LISTED:
        head += f', the first {MAX_LISTED} shown (name a document or a label to see the rest)'
    if unread:
        head += f'. {unread} more documents hold links: name one with document='
    ws.note_read(total, 'sentence link')
    return '\n'.join([head + '.', *lines])


def _documents_with_links(ws, label: Optional[str]) -> List[str]:
    """The ids of the project's documents holding a link (with ``label``), by
    one query over the links layer."""
    rel = {'layer': ws.project.links_layer_id}
    if label is not None:
        rel['value'] = label
    res = ws.client.query({'where': [['relation', '?r', rel]],
                           'scope': {'project_ids': [ws.project.id]},
                           'return': {'group': ['?r.doc'], 'aggregates': [['count']]}})
    found = {row[0] for row in (res or {}).get('results') or []}
    return [d['id'] for d in ws.documents() if d['id'] in found]
