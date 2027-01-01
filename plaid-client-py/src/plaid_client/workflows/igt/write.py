"""Write proposed analyses onto a document.

A plan is ``{'word': <derive word>, 'analysis': <analysis_for result>}``.
Per word, the proposal replaces the whole analysis: every stored morpheme
of an analyzed word is deleted, which takes its spans (every field, not
only the gloss) and its lexicon links with it, and every slot is created
afresh under an id minted here, with its gloss naming that id in the same
batch. Nothing of the old analysis carries over, so no link names an entry
of a form that is gone and no ``provConfirmed`` survives onto the model's
work. An unanalyzed word's one stored morpheme (the word itself, with no
type, span or link) is patched in place instead: it has no analysis to
discard, and whatever else it carries (an import's record, a comment
anchored on it) stays. Its ``provConfirmed`` goes. A word nobody has
segmented has only its virtual morpheme, which is not stored, so its first
slot is created. A word whose whole form a person gave
(:func:`~.derive.typed_whole`) keeps its morpheme with its form, type and
marks: an analysis in one piece of the same spelling writes its gloss and its
link there, in place of the unverified ones, and any other analysis of it is
not written (:func:`writable_plans`), unless ``overwrite``. One atomic batch per chunk, and chunks stay under the
server's per-batch op cap.

Everything is stamped machine-made (``stamp_inferred``) with the recorded
prediction from the provenance convention: ``provDetail.form`` on each
morpheme (plus ``boundaries``, ``degraded`` and ``surfaceMismatch`` on the
first), ``provDetail.value`` on each gloss span. An analysis may carry
``probs``, one calibrated probability per segment or None, which goes on
the gloss and the link as ``provProb``, and on the morpheme too unless
``form_probs`` gives the form's own (a form several entries share is more
likely than any one of them), and ``links``, one vocab item id
per segment or None: the morpheme is linked to that item, stamped like the
morpheme (``provDetail.vocabItem`` records the pick). A proposer links only
to items that exist, and only when it knows which one is meant. A linked
morpheme goes by its entry's type, so it stores none, nor the "=" rule's
record, when its entry goes by one, as igt's link takes them off (vocab.js
``_typedMorphemes``, R2). Under an entry that goes by none it keeps the type
the analysis gives, which the analyze services all give as the "=" rule's
with its record (``types_from_equals``, R47 to R49), so the app's own link
would keep it too. An analysis
may also carry ``gaps``, the gap list of each segment or None: a segment with
one is a morpheme in several pieces (:mod:`~.pieces`), one token with one
gloss and one link like any other. The lists of an old analysis go with it.
A word given as one whole segment that differs from it in letter case alone
is stored in the word's own spelling, as the app's own suggestion is
(analysisMemory.js ``resolveAnalysisForForm``), and ``provDetail.form`` keeps
what the model gave. An analysis with ``as_typed`` is one people gave this very
spelling, and is stored as they typed it. An analysis may carry
``gloss_details``, one dict or None per segment, merged into
the gloss span's ``provDetail`` (``valueProbs``, the alternatives a model
weighed, which igt lists under Alt+Down). Callers are expected to
have applied the write contract already (:func:`select_targets`).
"""

from plaid_client.ids import uuid7
from plaid_client.metadata_ops import metadata_ops
from plaid_client.provenance import PROV_CONFIRMED_KEY, PROV_PROB_KEY, is_probability, stamp_inferred

from .derive import fits_typed, same_but_for_case, typed_whole, word_state
from .interlinear import EQUALS_BEFORE_KEY, EQUALS_TYPE_KEY, enclitic_after
from .pieces import PIECE_GAPS_KEY

BATCH_OP_BUDGET = 800  # the server caps one atomic batch at 1000 ops


def _stored(w):
    """The word's morphemes that exist as tokens (not its virtual one)."""
    return [m for m in w['morphs'] if not m.get('virtual')]


def writable_plans(plans, overwrite=False):
    """``(plans, left)``: the plans that may be written and how many may not,
    since they split or respell a word whose whole form a person gave. With
    ``overwrite``, which a person asked for, every plan may."""
    kept = [p for p in plans
            if overwrite or fits_typed(typed_whole(p['word']), p['analysis']['segments'])]
    return kept, len(plans) - len(kept)


def _forms_of(w, a):
    """The form each segment of analysis ``a`` is stored in: as given, and a
    whole word in the word's own letter case, unless people typed it
    (``as_typed``)."""
    segments = a['segments']
    if a.get('as_typed'):
        return segments
    whole = len(segments) == 1 and not (a.get('gaps') or [None])[0]
    return [w['surface']] if whole and same_but_for_case(segments[0], w['surface']) else segments


def _held_on(w, mid, gloss_layer_id):
    """The ids of the glosses and of the links morpheme ``mid`` holds."""
    return ([sp['id'] for layer, sp in w['morph_spans'].get(mid, []) if layer == gloss_layer_id],
            [link['id'] for link in w['morph_links'].get(mid, [])])


def _ops_for(p):
    w = p['word']
    n = len(p['analysis']['segments'])
    links = sum(1 for item in p['analysis'].get('links') or [] if item)
    held = sum(len(on.get(m['id'], [])) for m in _stored(w) for on in (w['morph_spans'], w['morph_links'])) \
        if typed_whole(w) else 0
    return len(_stored(w)) + held + n + n + links


def _freed(a, links, entry_types):
    """The segments of an analysis whose enclitic type goes: the one right
    after a segment linked to a proclitic entry, where "=" alone typed it, as
    the app's links take it off (``enclitic_after``)."""
    if not a.get('types_from_equals'):
        return frozenset()
    gaps = a.get('gaps') or [None] * len(a['segments'])
    pieces = [{'form': f, 'gaps': gaps[k], 'morph_type': a['types'][k], 'type_from_equals': a['types'][k],
               'equals_before': k > 0 and a['joiners'][k - 1] == '='} for k, f in enumerate(a['segments'])]
    return frozenset(enclitic_after(pieces, k) for k, item in enumerate(links)
                     if item and entry_types.get(item) == 'proclitic')


def chunk_plans(plans, budget=BATCH_OP_BUDGET):
    """Pack plans into chunks whose batch op count stays under
    ``budget`` (a chunk always holds at least one plan)."""
    chunks, cur, cur_ops = [], [], 0
    for p in plans:
        k = _ops_for(p)
        if cur and cur_ops + k > budget:
            chunks.append(cur)
            cur, cur_ops = [], 0
        cur.append(p)
        cur_ops += k
    if cur:
        chunks.append(cur)
    return chunks


def write_analyses(client, plans, gloss_layer_id, morph_layer_id, source, detail,
                   on_progress=None, entry_types=None, overwrite=False):
    """Write every plan that may be written (:func:`writable_plans`); returns
    the number of words written. ``overwrite`` is the run's own, which
    replaces a form a person gave too. ``source`` is the
    producer id (``service_source(...)``), ``detail`` the provDetail base
    (model, language, ...) each stamp extends. ``entry_types`` is the type
    each entry goes by (:func:`~.derive.project_entry_types`), required when
    a plan links a morpheme.

    ``on_progress(done, total)`` is called with the count of chunks written: a
    document of several thousand words is a dozen batches and a minute or more
    of writing, which used to pass without a word to the requester."""
    plans, _left = writable_plans(plans, overwrite)
    if not plans:
        return 0
    if entry_types is None and any(any(p['analysis'].get('links') or []) for p in plans):
        raise ValueError('write_analyses links morphemes: pass entry_types')
    text_id = plans[0]['word']['text_id']
    written = 0
    chunks = chunk_plans(plans)
    for n, chunk in enumerate(chunks):
        if on_progress:
            on_progress(n, len(chunks))
        with client.batched() as b:
            for p in chunk:
                w, a = p['word'], p['analysis']
                stored = _stored(w)
                typed = not overwrite and typed_whole(w)
                keep = stored[0]['id'] if stored and (typed or word_state(w) == 'unanalyzed') else None
                if not keep:
                    for m in stored:
                        b.tokens.delete(m['id'])  # cascades its spans + links
                # The kept morpheme is slot 1, and the new slots go after it,
                # numbered as igt's nullSlots numbers pieces beside it: past
                # its stored precedence, or, when it stores none (which reads
                # after every stored one, R4-1-2), it is numbered 1 first.
                base = 1
                if typed:
                    # A person's form: only the gloss and the link are the run's.
                    glosses, held_links = _held_on(w, keep, gloss_layer_id)
                    for sid in glosses:
                        b.spans.delete(sid)
                    for lid in held_links:
                        b.vocab_links.delete(lid)
                elif keep:
                    kept_at = stored[0].get('precedence')
                    if kept_at is None:
                        b.tokens.update(keep, precedence=1)
                        kept_at = 1
                    base = kept_at
                probs = a.get('probs') or [None] * len(a['segments'])
                links = a.get('links') or [None] * len(a['segments'])
                form_probs = a.get('form_probs') or probs
                gloss_details = a.get('gloss_details') or [None] * len(a['segments'])
                piece_gaps = a.get('gaps') or [None] * len(a['segments'])
                freed = _freed(a, links, entry_types)
                for j, segment in enumerate(_forms_of(w, a)):
                    prob = probs[j]
                    form_prob = form_probs[j]
                    form_detail = {**detail, 'form': a['segments'][j]}
                    if j == 0:
                        form_detail.update({
                            'boundaries': ''.join(a['joiners']),
                            **({'surfaceMismatch': True} if a['surface_mismatch'] else {}),
                            **({'degraded': True} if a['degraded'] else {})})
                    meta = {'form': segment, **({PIECE_GAPS_KEY: piece_gaps[j]} if piece_gaps[j] else {}),
                            **stamp_inferred(source, prob=form_prob, detail=form_detail)}
                    # A type the "=" rule gave carries its record, and a "=" the
                    # proposer wrote its key on the morpheme after it (R47).
                    from_equals = a['types'][j] if a.get('types_from_equals') else None
                    typed_before = (j > 0 and a.get('types_from_equals')
                                    and a['joiners'][j - 1] == '=')
                    morph_type = a['types'][j]
                    if j in freed or (links[j] and entry_types.get(links[j])):
                        # It goes by its entry's type, and stores no copy, or
                        # the "=" is the proclitic's before it.
                        morph_type = from_equals = None
                    if typed:
                        mid = keep
                    elif j == 0 and keep:
                        mid = keep
                        b.tokens.patch_metadata(mid, metadata_ops({
                            **({PIECE_GAPS_KEY: None} if PIECE_GAPS_KEY in (stored[0].get('metadata') or {}) else {}),
                            **meta, 'morphType': morph_type, EQUALS_TYPE_KEY: from_equals,
                            EQUALS_BEFORE_KEY: None,
                            PROV_CONFIRMED_KEY: None,
                            PROV_PROB_KEY: form_prob if is_probability(form_prob) else None}))
                    else:
                        if morph_type:
                            meta['morphType'] = morph_type
                        if from_equals:
                            meta[EQUALS_TYPE_KEY] = from_equals
                        if typed_before:
                            meta[EQUALS_BEFORE_KEY] = True
                        mid = uuid7()
                        b.tokens.create(morph_layer_id, text_id, w['token']['begin'], w['token']['end'],
                                        precedence=base + j, metadata=meta, id=mid)
                    if links[j]:
                        b.vocab_links.create(links[j], [mid], stamp_inferred(
                            source, prob=prob, detail={**detail, 'vocabItem': links[j]}), id=uuid7())
                    gloss = a['glosses'][j]
                    if gloss:
                        b.spans.create(gloss_layer_id, [mid], gloss, stamp_inferred(
                            source, prob=prob,
                            detail={**detail, **(gloss_details[j] or {}), 'value': gloss}))
        written += len(chunk)
    if on_progress:
        on_progress(len(chunks), len(chunks))
    return written


def analysis_result(document_id, sentences, sentences_sent, skipped, *, written=0, replaced=0,
                    failed=(), not_asked=(), translation_missing=None, **extra):
    """The result every ``analyze`` service sends, in one shape (the core
    manual, "Service results"). The app words what the person is told from
    these counts, so a service sends no notice of its own.

    ``sentences`` is how many the document has and ``sentences_sent`` how
    many held a word the run could write. ``skipped`` counts words left
    alone: ``protected`` (a person's analysis, or a whole form a person gave
    that the model split or respelled, Overwrite off), ``precedent``
    (an unconfirmed copy of a person's analysis) and ``unaligned`` (the
    model gave the word no analysis). ``failed`` names each sentence the run
    could not analyze as ``{'sentence_id', 'reason'}``, and ``not_asked`` the
    ids of the sentences never sent because the model stopped answering.
    ``translation_missing``
    is the translation field the request named and the document lacks, read
    for context only. ``extra`` adds a service's own counts beside them."""
    return {
        'document_id': document_id, 'status': 'success',
        'sentences': sentences, 'sentences_sent': sentences_sent,
        'words_written': written, 'words_replaced': replaced,
        'skipped': {'protected': 0, 'precedent': 0, 'unaligned': 0, **(skipped or {})},
        'sentences_failed': list(failed),
        'sentences_not_asked': list(not_asked),
        'translation_field_missing': translation_missing,
        **extra,
    }
