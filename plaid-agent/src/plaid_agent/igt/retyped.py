"""Word references into a sentence the plan retypes (BRIEF RR).

A retype (``retype_sentence``, an ``edit_text`` op naming its sentence) may
insert, remove or join words, so once a plan holds one, ``sN.wK`` of that
sentence names the K-th word of the sentence AS PLANNED: the words the retype
leaves, numbered as a read numbers them once it is applied. The retype's op
carries them (``planned_words``: each word's surface, and the id of the word it
was when it is a word the sentence already has), and its tool answer lists them.

Only word field values are planned on those words (``set_field``): a
``set_span`` naming its word by its place in the planned sentence
(``planned_word``), written in the text edit's follow-up once the server has
made the words and the sentence came out as planned (``plan._write_text_edit``).
Every other change naming a word or a morpheme of a retyped sentence is refused,
in both orders, with what to do instead.

Which words the retype leaves is the server's plain rule (a word keeps its
token while a letter of it is left, typed text against a word's edge joins it,
two words whose space goes and that touch afterwards become the first of them,
and "Tokenize new text" makes the words of the text typed between). The
numbering read here follows that rule for the edits the executor sends
(``plan._region_gaps``), and the executor checks it against the words the
server made before it writes a value: a sentence that came out otherwise is
refused, never written on another word.
"""

from difflib import SequenceMatcher
from types import SimpleNamespace
from typing import Any, Callable, Dict, List, Optional, Tuple

from plaid_client.workflows.igt.ignored import is_ignorable_char, is_token_ignored
from plaid_client.workflows.igt.word_breaks import is_js_space, is_kept_out

from ..core.bidi import qv
from ..core.refs import read_ref, same_form
from ..core.tools import ToolError
from ..core.workspace import WORDS, print_part
from .project import Morpheme, Word, render_word, resolve, split_sentences

#: The key of a value planned on a word of a retyped sentence.
PLANNED = 'planned_word'

RENUMBERED = ('{where}: s{n} is retyped in this plan, so its words are renumbered when it is applied. {advice} '
              'Only word field values can be planned on its words in this plan (set_field, by the references the '
              'retype listed).')
RENUMBERED_ADVICE = 'Plan this once the retype is applied.'
UNNUMBERED = ('{where}: s{n} is retyped in this plan, and its new text changes its words in a way that cannot be '
              'numbered before it is applied.')
UNNUMBERED_ADVICE = 'Plan values on its words once the retype is applied, or discard_plan to start over.'


def renumbered_refusal(where: str, s) -> ToolError:
    """RENUMBERED for sentence ``s``, its advice a chat's alone
    (``core.tools.advised``)."""
    return ToolError(RENUMBERED.format(where=where, n=s.index, advice='{advice}'), kind='conflict',
                     code='retyped', advice=RENUMBERED_ADVICE, sentence_id=s.id)


def unnumbered_refusal(where: str, s) -> ToolError:
    return ToolError(UNNUMBERED.format(where=where, n=s.index), kind='conflict', code='retyped', advice=UNNUMBERED_ADVICE,
                     sentence_id=s.id)


# --- the retype's edits, word by word ------------------------------------------------


def word_runs(text: str, cfg=None) -> List[Tuple[int, int]]:
    """The words of ``text`` as a retype pairs them: each run of characters
    that are neither whitespace (JavaScript's, as the editor reads it) nor
    one the word layer's ignored-tokens rule keeps out of words (``cfg``,
    punctuation under the default rule), which stand between words."""
    out, i = [], 0
    stop = lambda c: is_js_space(c) or is_kept_out(c, cfg)  # noqa: E731
    while i < len(text):
        if stop(text[i]):
            i += 1
            continue
        j = i + 1
        while j < len(text) and not stop(text[j]):
            j += 1
        out.append((i, j))
        i = j
    return out


def paired_words(old: List[str], new: List[str]) -> List[Tuple[int, int]]:
    """``(i, j)``: old word i is new word j, the longest common subsequence
    of the two by exact text, and of the longest ones the one that pairs each
    new word with the earliest old word it can."""
    n, m = len(old), len(new)
    best = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n - 1, -1, -1):
        for j in range(m - 1, -1, -1):
            best[i][j] = best[i + 1][j + 1] + 1 if old[i] == new[j] else max(best[i + 1][j], best[i][j + 1])
    out, i, j = [], 0, 0
    while i < n and j < m:
        if old[i] == new[j] and best[i][j] == best[i + 1][j + 1] + 1:
            out.append((i, j))
            i, j = i + 1, j + 1
        elif best[i + 1][j] >= best[i][j + 1]:
            i += 1
        else:
            j += 1
    return out


def _letters(old: str, ob: int, oe: int, new: str, nb: int, ne: int) -> List[Dict[str, Any]]:
    """The gaps that make ``new[nb:ne]`` of ``old[ob:oe]``, letter by letter
    (a diff of the two pieces alone)."""
    return [{'start': ob + i1, 'end': ob + i2, 'value': new[nb + j1:nb + j2]}
            for tag, i1, i2, j1, j2 in SequenceMatcher(None, old[ob:oe], new[nb:ne], autojunk=False).get_opcodes()
            if tag != 'equal']


def word_gaps(old: str, new: str, at: int = 0, cfg=None) -> List[Dict[str, Any]]:
    """The gaps (``{start, end, value}``, code points, ``at`` added) a retype
    of ``old`` as ``new`` is sent as, read word by word:

    - old and new words (``word_runs``, ``cfg`` the word layer's
      ignored-tokens rule) are paired by exact text
      (``paired_words``), and a paired word is left as it is;
    - between two paired words (or a sentence's edge), as many old words as
      new: the k-th old word is the k-th new word, changed letter by letter,
      and so is each stretch between words (spaces, punctuation);
    - between them, fewer new words than old, none: the old words go whole,
      with the stretch after them up to the paired word after them (before
      them at the sentence's end), and the stretch left is changed letter by
      letter into the new one;
    - more new words than old, none: the new words are typed whole, with
      the stretch after them, at the paired word after them (with the
      stretch before them, after the paired word before them, at the
      sentence's end);
    - words on both sides, another number: the old words, from the first
      one's start to the last one's end, are typed over by the new ones as
      one stretch, which core reads by its own rule (a stretch over two or
      more words goes whole, R60; one word typed over keeps the letters it
      shares at either end, Q2).

    Touching gaps are one gap, as core composes them."""
    ow, nw = word_runs(old, cfg), word_runs(new, cfg)
    pairs = paired_words([old[b:e] for b, e in ow], [new[b:e] for b, e in nw])
    gaps: List[Dict[str, Any]] = []
    anchors = [(-1, -1)] + pairs + [(len(ow), len(nw))]
    for (i0, j0), (i1, j1) in zip(anchors, anchors[1:]):
        o, n = ow[i0 + 1:i1], nw[j0 + 1:j1]
        ob = ow[i0][1] if i0 >= 0 else 0
        oe = ow[i1][0] if i1 < len(ow) else len(old)
        nb = nw[j0][1] if j0 >= 0 else 0
        ne = nw[j1][0] if j1 < len(nw) else len(new)
        if len(o) == len(n):
            ocut = [ob] + [x for w in o for x in w] + [oe]
            ncut = [nb] + [x for w in n for x in w] + [ne]
            for k in range(len(ocut) - 1):
                gaps += _letters(old, ocut[k], ocut[k + 1], new, ncut[k], ncut[k + 1])
        elif o and n:
            gaps += _letters(old, ob, o[0][0], new, nb, n[0][0])
            gaps.append({'start': o[0][0], 'end': o[-1][1], 'value': new[n[0][0]:n[-1][1]]})
            gaps += _letters(old, o[-1][1], oe, new, n[-1][1], ne)
        elif o:
            if i1 < len(ow):
                gaps += _letters(old, ob, o[0][0], new, nb, ne)
                gaps.append({'start': o[0][0], 'end': oe, 'value': ''})
            elif i0 >= 0:
                gaps.append({'start': ob, 'end': o[-1][1], 'value': ''})
                gaps += _letters(old, o[-1][1], oe, new, nb, ne)
            else:
                gaps.append({'start': ob, 'end': oe, 'value': new[nb:ne]})
        else:
            if i1 < len(ow):
                gaps += _letters(old, ob, oe, new, nb, n[0][0])
                gaps.append({'start': oe, 'end': oe, 'value': new[n[0][0]:ne]})
            elif i0 >= 0:
                gaps.append({'start': ob, 'end': ob, 'value': new[nb:n[-1][1]]})
                gaps += _letters(old, ob, oe, new, n[-1][1], ne)
            else:
                gaps.append({'start': ob, 'end': oe, 'value': new[nb:ne]})
    out: List[Dict[str, Any]] = []
    for g in sorted(gaps, key=lambda g: (g['start'], g['end'])):
        if g['start'] == g['end'] and not g['value']:
            continue
        if out and out[-1]['end'] == g['start']:
            out[-1] = {**out[-1], 'end': g['end'], 'value': out[-1]['value'] + g['value']}
        else:
            out.append(dict(g))
    return [{'start': g['start'] + at, 'end': g['end'] + at, 'value': g['value']} for g in out]


def trimmed(body: str, gaps: List[Dict[str, Any]], words) -> List[Dict[str, Any]]:
    """``gaps`` as core reads them (``plaid.algos.text.read/trim-gap``): each
    less the text its new value shares with the old at either end, back to a
    word edge where the gap is over two or more of ``words`` (the word
    layer's ``(begin, end)``, R60), and none where nothing is left."""
    out = []
    for g in gaps:
        start, end, v = g['start'], g['end'], g['value']
        n, k = len(v), end - start
        p = 0
        while p < n and p < k and v[p] == body[start + p]:
            p += 1
        s = 0
        while s < n - p and s < k - p and v[n - 1 - s] == body[end - 1 - s]:
            s += 1
        over = [(b, e) for b, e in words if b < max(end, start + 1) and e > start and b < e]
        several = p + s > 0 and len([1 for b, e in over if b < end and start < e]) > 1
        x, y = start + p, end - s
        if several:
            inside = lambda q: next(((b, e) for b, e in words if b < q < e), None)  # noqa: E731
            while (w := inside(x)) is not None and start < x:
                x = max(start, w[0])
            while (w := inside(y)) is not None and y < end:
                y = min(end, w[1])
        p, s = x - start, end - y
        if p == 0 and s == 0:
            out.append(dict(g))
        elif p + s == n and p + s == k:
            continue
        else:
            out.append({'start': start + p, 'end': end - s, 'value': v[p:n - s]})
    return out


def reaches(gaps, b: int, e: int, cfg=None) -> bool:
    """Whether edits ``gaps`` (``(start, end, value)``, as core reads them:
    :func:`trimmed`) change the token at ``(b, e)``: one deletes or replaces
    a character of it, types inside it, or types text at its edge with no
    whitespace or character its layer keeps out of words between, which the
    token takes (the server's plain rule)."""
    def joins(c: str) -> bool:
        return bool(c) and not c.isspace() and not is_kept_out(c, cfg)
    for gb, ge, value in gaps:
        if gb < e and ge > b:
            return True
        if gb == ge == e and joins(value[:1]):
            return True
        if gb == ge == b and joins(value[-1:]):
            return True
        if gb == ge and b < gb < e:
            return True
    return False


def retype_effects(project, body: str, words, begin: int, old: str, text: str, extents=(),
                   planned: Optional[List[Dict[str, Any]]] = None) -> Tuple[int, int]:
    """``(words added, existing tokens changed or removed)`` by a retype of
    ``old`` (a sentence's text at ``begin`` in ``body``) as ``text`` (RPF-A8):
    its edits as the executor sends them and core reads them, word by word
    (:func:`word_gaps`, :func:`trimmed`). A token of the sentence, a word or
    a punctuation token (``extents``, the word layer's tokens), is changed or
    removed when the edits reach it (:func:`reaches`). The words added are
    the new words of ``planned`` (:func:`planned_words`), or, where those
    cannot be numbered, the words of ``text`` less the old words a letter of
    which is left."""
    cfg = project.ignored_cfg
    spans = list(extents) or [(w.begin, w.end) for w in words]
    gaps = [(g['start'], g['end'], g['value']) for g in trimmed(body, word_gaps(old, text, begin, cfg), spans)]
    end = begin + len(old)
    mine = [(b, e) for b, e in spans if begin <= b and e <= end and b < e]
    changed = sum(1 for b, e in mine if reaches(gaps, b, e, cfg))
    if planned is not None:
        return sum(1 for p in planned if p.get('word_id') is None), changed
    kept = sum(1 for w in words if not all(any(gb <= i < ge for gb, ge, _ in gaps)
                                           for i in range(w.begin, w.end) if not body[i].isspace()))
    new = sum(1 for b, e in word_runs(text, cfg) if not is_token_ignored(text[b:e], cfg))
    return max(0, new - kept), changed


def _joined(project, body: str, words, text: str, found: List[list], kept) -> List[list]:
    """``found`` (``[lo, hi, word id]`` in ``text``, the words the sentence
    had, in order, ``kept`` the places in ``text`` of the characters it had)
    with each run of words the retype joins as one, on a word layer that
    splits on space (core's ``join-parted-words``): two words with whitespace
    between them in ``body`` that touch in ``text`` are one word under the
    first one's id, and the ids of the others follow it. A word that is only
    punctuation, or one the project ignores, joins none, and neither does a
    word a typed space parts that keeps a part of its own: a neighbour takes
    the letters of the part it touches (core's ``split-spaced-words``)."""
    if not project.split_on_space:
        return [f + [[]] for f in found]
    cfg = project.ignored_cfg
    listed = cfg.get('blacklist') or [] if isinstance(cfg, dict) and cfg.get('type') == 'blacklist' else None

    def apart(lo: int, hi: int) -> bool:
        said = text[lo:hi]
        return is_token_ignored(said, cfg) or all(
            is_ignorable_char(c, cfg) and (listed is None or c in listed) for c in said)

    def letters(part) -> int:
        return sum(1 for i in range(part[0], part[1]) if i in kept and not is_js_space(text[i]))

    by_id = {w.id: w for w in words}
    runs: List[list] = []
    parts_of: Dict[str, list] = {}
    for lo, hi, wid in found:
        parts = [p for p in _parts(text, lo, hi, kept) if letters(p)] or [(lo, hi)]
        parts_of[wid] = parts
        for lo_, hi_ in parts:
            last = runs[-1][-1] if runs else None
            if (last is not None and last[1] == lo_ and last[2] != wid
                    and not apart(last[0], last[1]) and not apart(lo_, hi_)
                    and any(is_js_space(c) for c in body[by_id[last[2]].end:by_id[wid].begin])):
                runs[-1].append((lo_, hi_, wid))
            else:
                runs.append([(lo_, hi_, wid)])
    given = {p[:2] for run in runs if len(run) > 1 for p in run}
    home = {}
    for wid, parts in parts_of.items():
        most = max(parts, key=letters)
        others = [p for p in parts if p not in given and not apart(*p)]
        home[wid] = max(others, key=letters) if most in given and others else most
    out = []
    for run in runs:
        ids = [wid for lo, hi, wid in run if home[wid] == (lo, hi)]
        if ids:
            out.append([run[0][0], run[-1][1], ids[0], ids[1:]])
    return out


def _parts(text: str, lo: int, hi: int, kept) -> List[Tuple[int, int]]:
    """``text[lo:hi]``, a word, cut at each stretch of whitespace holding some
    the retype typed (outside ``kept``)."""
    out, start, i = [], lo, lo
    while i < hi:
        j = i
        while j < hi and is_js_space(text[j]):
            j += 1
        if any(x not in kept for x in range(i, j)):
            out.append((start, i))
            start = j
        i = max(j, i + 1)
    return out + [(start, hi)]


def planned_words(project, body: str, words, begin: int, old: str, text: str,
                  extents=()) -> Optional[List[Dict[str, Any]]]:
    """The words a sentence holds once ``old`` (its text, at ``begin`` in
    ``body``) is retyped as ``text``, in order, as a read numbers them (the
    ignored tokens left out): ``{surface, word_id}``, ``word_id`` the id of
    the word of ``words`` (the sentence's words as read) it is, None for a
    word "Tokenize new text" makes, and ``joined``, on a word the retype joins
    others into, their ids (:func:`_joined`). None when they cannot be numbered here:
    the new text is several sentences, or a space typed inside a word.
    ``extents`` are the word layer's tokens as ``(begin, end)``, punctuation
    tokens too, which core's trim reads.

    The server's plain rule, for the edits the executor sends
    (:func:`word_gaps`, as core trims them, :func:`trimmed`): a word with a
    letter of it left keeps its token, from its first kept letter to its
    last, and takes text typed against its edges up to whitespace or a
    character its layer keeps out of words. The rest of the text typed is cut
    into words at whitespace and those characters, each made a word when it
    holds a typed letter and is not a token the project ignores."""
    words_left, numbered = words_once_retyped(project, body, words, begin, old, text, extents)
    return words_left if numbered and len(split_sentences(text)) <= 1 else None


def words_once_retyped(project, body: str, words, begin: int, old: str, text: str,
                       extents=()) -> Tuple[List[Dict[str, Any]], bool]:
    """The words :func:`planned_words` lists, and whether they can be
    numbered: not where whitespace stands inside a word that stays. New text
    of several sentences is read the same, which the card says the joined words
    of."""
    numbered = True
    cfg = project.ignored_cfg
    gaps = trimmed(body, word_gaps(old, text, begin, cfg), extents or [(w.begin, w.end) for w in words])
    to_new: Dict[int, int] = {}
    shift, gi = 0, 0
    for i in range(begin, begin + len(old)):
        while gi < len(gaps) and gaps[gi]['end'] <= i and not (gaps[gi]['start'] == gaps[gi]['end'] == i):
            shift += len(gaps[gi]['value']) - (gaps[gi]['end'] - gaps[gi]['start'])
            gi += 1
        while gi < len(gaps) and gaps[gi]['start'] == gaps[gi]['end'] == i:
            shift += len(gaps[gi]['value'])
            gi += 1
        if gi < len(gaps) and gaps[gi]['start'] <= i < gaps[gi]['end']:
            continue
        to_new[i] = i - begin + shift
    kept = set(to_new.values())

    def joins(j: int) -> bool:
        return j not in kept and not is_js_space(text[j]) and not is_kept_out(text[j], cfg)

    found: List[list] = []
    taken: set = set()
    for w in sorted(words, key=lambda x: x.begin):
        at = [to_new[i] for i in range(w.begin, w.end) if i in to_new and not is_js_space(body[i])]
        if not at:
            continue  # every letter of it goes: the word goes
        lo, hi = min(at), max(at) + 1
        if any(is_js_space(c) for c in text[lo:hi]):
            numbered = False
        while hi < len(text) and hi not in taken and joins(hi):
            hi += 1
        while lo > 0 and lo - 1 not in taken and joins(lo - 1):
            lo -= 1
        taken.update(range(lo, hi))
        found.append([lo, hi, w.id])
    found = _joined(project, body, words, text, found, kept)
    if project.tokenize_new_text:
        j = 0
        while j < len(text):
            if j in taken or is_js_space(text[j]) or is_kept_out(text[j], cfg):
                j += 1
                continue
            k = j + 1
            while k < len(text) and k not in taken and not is_js_space(text[k]) and not is_kept_out(text[k], cfg):
                k += 1
            if any(x not in kept for x in range(j, k)) and not is_token_ignored(text[j:k], cfg):
                found.append([j, k, None, []])
            j = k
    found.sort(key=lambda f: f[:2])
    return [{'surface': text[lo:hi], 'word_id': wid, **({'joined': joined} if joined else {})}
            for lo, hi, wid, joined in found if not is_token_ignored(text[lo:hi], cfg)], numbered


#: What a word no reference names exactly can do instead, worded for a
#: chat and for a job's piece (``core.tools.next_step``).
NO_EXACT_LATER = ('Plan its value once this plan is applied.', 'It cannot take a value in this piece.')
NO_EXACT_LISTED = ('A word listed with no exact reference takes a value once this plan is applied.',
                   'A word listed with no exact reference cannot take a value in this piece.')


def later(ws, said) -> str:
    """``said`` (one of the pairs above) worded by who reads it."""
    from ..core.tools import next_step
    return next_step(ws, *said)


def held_by(ws) -> Callable[[Word, int], str]:
    """What a word holds, as a read prints it after its form
    (``project.render_word``), for :func:`listing`: '' when nothing."""
    def held(w: Word, n: int) -> str:
        line = render_word(w, ws.project, n, name=ws.link_name)
        return line.split(' | ', 1)[1] if ' | ' in line else ''
    return held


def listing(s, planned: List[Dict[str, Any]], earlier=(), then: str = NO_EXACT_LISTED[0],
            held: Optional[Callable[[Word, int], str]] = None) -> str:
    """The planned words of sentence ``s`` as the retype's answer lists
    them: each as a reference ready to copy, the one :func:`exact_ref`
    finds, so each listed reference stages on the word it lists. A word no
    reference names exactly is listed by its number alone, which a value
    cannot be planned by, and ``then`` says what to do instead.
    ``earlier`` as :func:`is_exact` takes it.

    Where a new word is spelled like another word of the sentence once
    retyped, which of them is new is easy to lose (2026-12-07, a second
    "∅" given the old one's values). Each word of that form is then listed
    with what it holds: a kept one with its values as a read prints them
    (``held``, :func:`held_by`), a new one with none."""
    n = s.index
    if not planned:
        return f's{n} has no words once retyped.'
    none = []
    alike = {k for k, p in enumerate(planned, start=1)
             if any(same_form(p['surface'], q['surface']) for j, q in enumerate(planned, start=1) if j != k)
             and any(same_form(p['surface'], q['surface']) and q['word_id'] is None for q in planned)}
    by_id = {w.id: w for w in s.words}

    def holds(k: int, p: Dict[str, Any]) -> str:
        if p['word_id'] is None:
            return ' (new with no values)' if k in alike else ' (new)'
        if k not in alike or held is None or p['word_id'] not in by_id:
            return ''
        got = held(by_id[p['word_id']], n)
        return f' (kept with {got})' if got else ' (kept with no values)'

    def one(k: int, p: Dict[str, Any]) -> str:
        ref = exact_ref(s, planned, k, earlier)
        new = holds(k, p)
        if ref is None:
            none.append(k)
            return f'w{k} {qv(p["surface"])}{new} (no exact reference in this plan)'
        # A word named by its form is said where it stands.
        at = '' if ref.startswith(f's{n}.w{k} ') else f' (w{k})'
        return f'{ref}{at}{new}'
    words = ', '.join(one(k, p) for k, p in enumerate(planned, start=1))
    return (f's{n} once retyped: {words}. In this plan, name these words with their forms, as listed.'
            + (f' {then}' if none else ''))


# --- which word a reference names, in each numbering the model was shown ---------------
#
# Once a plan retypes a sentence, several numberings of it are in the model's
# context: the read, the retype's listing, and the listing of every other
# retype of the sentence the conversation showed, whether a later retype
# replaced it, discard_plan dropped it (REV-GUARD M2, REV2-GUARD M1), or it was
# shown in an earlier turn whose plan was discarded, replaced or still waits.
# A reference names a word in each (or none). Where every numbering that has a
# word for it gives the same word, the reference is exact and its value is
# staged on that word. Where two give different words, nothing in the
# reference says which the model meant (REV-DAY-S-4 meant the one as read, a
# later conversation the one once retyped), so it is never staged: the answer
# names each, with a reference that is exact, for the model to choose.
#
# The same word is the same id. A word a retype makes has no id, and nothing
# but its form and its place: two listings' new words are the same word when
# the reference carries that form (by number or by form) and each listing
# gives a new word of it there (REV2-GUARD M2). A bare number never names a
# new word another listing also numbers, since the form is what says it is
# the same.
#
# A listing is kept with the words part of the print of the sentence it was
# made from (``words_print``, ``print_part``), and one an earlier turn showed
# is asked only while the sentence's words part is that. Only the words part,
# since a listing numbers words and never morphemes: a gloss or segmentation
# in the sentence leaves it asked (REV4 S1). Once a retype is applied its
# words are new and the listing no longer numbers them. Showing a listing
# also counts as reading the sentence as it is then (:func:`note_listing`),
# so after the retype is applied the moved-sentence guard asks for one read
# before a word is named by number, whether or not the words came out as
# listed (REV4 S3). This turn's listings are always asked, since no plan of
# this turn has been applied.


def _as_planned(words) -> List[Dict[str, Any]]:
    """A listing as kept on the reply (``[word id or None, form]`` each) in
    the shape a plan's ``planned_words`` has."""
    return [{'surface': form, 'word_id': wid} for wid, form in words]


def shown_listings(ws, s) -> List[List[Dict[str, Any]]]:
    """Every listing of sentence ``s``'s planned words the conversation
    showed, oldest first: an earlier turn's while ``s`` is as it was listed
    from, then this turn's. Kept apart from the plan, so a later retype,
    discard_plan, a rolled back call or a plan another turn staged leaves
    them, as they stay in the model's context."""
    out: List[List[Dict[str, Any]]] = []
    before = [e for e in ws.numberings_before if e['sentence'] == s.id]
    if before:
        now = print_part(ws.words_print(s), WORDS)
        out = [_as_planned(e['words']) for e in before if e['print'] == now]
    for e in ws.shown_listings.get(s.id) or []:
        if e['words'] not in out:
            out.append(e['words'])
    return out


def note_listing(ws, doc, s, planned: List[Dict[str, Any]]) -> None:
    """Keep ``planned`` as a listing of sentence ``s`` of ``doc`` this turn
    showed, with the words part of the print of ``s`` it was made from. The
    sentence as it is now is also kept as read this turn: a model that counts its words by
    the listing has no other numbering of them once the retype is applied,
    and the words may come out otherwise than listed, so a later turn's
    number into it is refused until it is read again (REV4 S3)."""
    ws.note_numbered(doc, [s.index])
    got = ws.shown_listings.setdefault(s.id, [])
    if all(e['words'] != planned for e in got):
        got.append({'print': print_part(ws.words_print(s), WORDS), 'words': [dict(p) for p in planned]})


def other_listings(ws, s, planned) -> List[List[Dict[str, Any]]]:
    """The listings of sentence ``s`` the conversation showed other than
    ``planned`` (the plan's own, whose numbering is the one a value is
    staged by)."""
    return [x for x in shown_listings(ws, s) if x != planned]


def _loaded_sentence(ws, sentence_id: str):
    """Sentence ``sentence_id`` in a document this turn loaded, or None."""
    for doc in ws._docs.values():
        hit = doc.find(sentence_id)
        if hit is not None and hit[1] is None:
            return hit[0]
    return None


def kept_listings(ws) -> List[Dict[str, Any]]:
    """What the reply keeps of the listings the conversation showed
    (``BaseWorkspace.numberings_kept``), oldest first: the earlier turns',
    then this turn's, each ``{sentence, print, words: [[word id or None,
    form], ...]}``. A list, never a map keyed by id: the client recases the
    keys of a stored value (a hyphen comes back an underscore). An earlier
    listing of a sentence this turn loaded whose print is no longer the
    sentence's goes, since it is never asked again (a retype of the sentence
    was applied). One of a sentence not loaded stays as it is. Past
    :data:`NUMBERINGS_KEPT_MAX` listings the oldest go."""
    from ..core.limits import NUMBERINGS_KEPT_MAX
    now = [{'sentence': sid, 'print': e['print'], 'words': [[p['word_id'], p['surface']] for p in e['words']]}
           for sid, got in ws.shown_listings.items() for e in got]
    out = []
    for e in ws.numberings_before:
        s = _loaded_sentence(ws, e['sentence'])
        if (s is None or print_part(ws.words_print(s), WORDS) == e['print']) and e not in now and e not in out:
            out.append(e)
    out += now
    return out[max(0, len(out) - NUMBERINGS_KEPT_MAX):]


def as_read(s, r) -> List[Any]:
    """The words of sentence ``s`` as read that reference ``r`` may name:
    the word at its number when its form, if given, is that word's, or every
    word of its form (the ``#`` one when given) for a word named by form.
    Empty when it names none as read."""
    if r.by_form:
        words = [w for w in s.words if same_form(r.form, w.surface)]
        if r.nth is not None:
            return words[r.nth - 1:r.nth] if r.nth >= 1 else []
        return words
    wi = r.parts[0]
    if wi is None or not 1 <= wi <= len(s.words):
        return []
    w = s.words[wi - 1]
    return [w] if not r.form or same_form(r.form, w.surface) else []


def once_retyped(planned: List[Dict[str, Any]], r) -> Optional[int]:
    """The number of the planned word reference ``r`` names in ``planned``
    (the same reading :func:`planned_ref` refuses when it finds none), or
    None."""
    if r.by_form:
        ks = [k for k, p in enumerate(planned, start=1) if same_form(r.form, p['surface'])]
        if r.nth is not None:
            return ks[r.nth - 1] if 1 <= r.nth <= len(ks) else None
        return ks[0] if len(ks) == 1 else None
    wi = r.parts[0]
    if wi is None or not 1 <= wi <= len(planned):
        return None
    return wi if not r.form or same_form(r.form, planned[wi - 1]['surface']) else None


def listed_before(earlier, r) -> List[Tuple[int, Dict[str, Any]]]:
    """``(number, word)`` of every word reference ``r`` may name in each
    listing of ``earlier`` (other listings of the sentence the conversation
    showed), as :func:`as_read` reads the sentence: a form there twice may
    name either."""
    out = []
    for listed in earlier:
        if r.by_form:
            ks = [k for k, p in enumerate(listed, start=1) if same_form(r.form, p['surface'])]
            if r.nth is not None:
                ks = ks[r.nth - 1:r.nth] if r.nth >= 1 else []
        else:
            wi = r.parts[0]
            ks = [wi] if wi is not None and 1 <= wi <= len(listed) and (
                not r.form or same_form(r.form, listed[wi - 1]['surface'])) else []
        out += [(k, listed[k - 1]) for k in ks]
    return out


def same_word(entry: Dict[str, Any], p: Dict[str, Any], r) -> bool:
    """Whether word ``p`` of another listing, which reference ``r`` names
    there, is ``entry``: the same id, or both new words when ``r`` carries
    their form (a candidate there is of that form, and so is ``entry``)."""
    if p['word_id'] is not None:
        return p['word_id'] == entry['word_id']
    return entry['word_id'] is None and bool(r.form)


def is_exact(s, entry: Dict[str, Any], r, earlier=()) -> bool:
    """Whether ``r``, which names ``entry`` once retyped, names no other
    word in any numbering the model was shown: every word it may name as
    read is that word, and so is every word it names in another listing of
    the sentence (``earlier``, :func:`same_word`)."""
    return (all(w.id == entry['word_id'] for w in as_read(s, r))
            and all(same_word(entry, p, r) for _k, p in listed_before(earlier, r)))


def exact_ref(s, planned: List[Dict[str, Any]], k: int, earlier=()) -> Optional[str]:
    """A reference that names planned word ``k`` of sentence ``s`` and no
    other word in any numbering (:func:`is_exact`), for an answer to offer:
    its number with its form, else its form alone, else its form with its
    occurrence. None when none of them is exact, which happens when words
    spelled alike move past each other between the numberings."""
    n, form = s.index, planned[k - 1]['surface']
    nth = sum(1 for p in planned[:k] if same_form(form, p['surface']))
    for ref in (f's{n}.w{k} "{form}"', f's{n}."{form}"', f's{n}."{form}"#{nth}'):
        r = read_ref(ref, 'wm')
        if (r is not None and r.parts[1] is None and once_retyped(planned, r) == k
                and is_exact(s, planned[k - 1], r, earlier)):
            return ref
    return None


class TwoReadings:
    """A reference into a sentence the plan retypes that names one word in
    one numbering the model was shown and another word in another
    (:func:`planned_ref`). Never staged: ``said`` names each word, each with
    an exact reference to send. ``words`` are the planned words it may
    name, each ``{word_id, index}`` (a new word by its planned number), so a
    job can tell whether a later call staged a value on one of them."""

    def __init__(self, ref: str, sentence_id: str, said: str, words: Optional[List[Dict[str, Any]]] = None):
        self.ref, self.sentence_id, self.said = ref, sentence_id, said
        self.words = words or []


#: How a reading is named in an answer.
AS_READ, BEFORE, NOW = 'as read', 'as an earlier retype listed it', 'once retyped'


def two_readings(s, planned: List[Dict[str, Any]], ref: str, r, k: int, earlier=(),
                 then: str = NO_EXACT_LATER[0]) -> str:
    """What the answer says of ``ref`` (read as ``r``), which names planned
    word ``k`` once retyped and is not exact: each other word it names, and
    for each word the reference that names it alone, or why there is none
    and what to do instead (``then``). A bare number naming a new word that
    another listing also gives as new is told to carry its form."""
    n = s.index
    entry = planned[k - 1]
    wid = entry['word_id']
    # (the reading, its word's id, its form, its number in that reading)
    others = [(AS_READ, w.id, w.surface, w.index) for w in as_read(s, r) if w.id != wid]
    for at, p in listed_before(earlier, r):
        if not same_word(entry, p, r) and not (p['word_id'] is None and wid is None
                                                and same_form(p['surface'], entry['surface'])):
            got = (BEFORE, p['word_id'], p['surface'], at)
            if got not in others:
                others.append(got)

    def offer(name: str, at: Optional[int], why: str = '') -> str:
        if at is None:
            return f'{name[0].upper()}{name[1:]} {why}, so no value can be planned on it.'
        got = exact_ref(s, planned, at, earlier)
        return (f'For {name} send {got}.' if got is not None
                else f'No reference names {name} alone in this plan. {then}')
    if not others:
        # Only the form is missing: another listing gives a new word of the
        # same form there, which a bare number does not say is this one.
        return (f'{ref} is {qv(entry["surface"])} once retyped, a new word, and an earlier retype also listed a new '
                f'{qv(entry["surface"])} there: only its form says they are the same word. '
                f'{offer(qv(entry["surface"]), k)}')
    forms = [entry['surface']] + [f for _r, _i, f, _n in others]
    # Words spelled alike are told apart by which reading gives them.
    apart = not any(same_form(a, b) for i, a in enumerate(forms) for b in forms[i + 1:])
    last = ', and ' if len(others) > 1 else ' and '
    if r.by_form:
        was = ', '.join(f's{n}.w{at} {qv(f)} {how}' for how, _i, f, at in others)
        head = f'{ref} is {was}{last}s{n}.w{k} {qv(entry["surface"])} once retyped'
    elif apart:
        was = ', '.join(f'{qv(f)} {how}' for how, _i, f, _at in others)
        head = f'{ref} is {was}{last}{qv(entry["surface"])} once retyped'
    else:
        was = ', '.join(f'one word {qv(f)} {how}' for how, _i, f, _at in others)
        head = f'{ref} is {was}{last}another once retyped'
    offers = [offer(qv(entry['surface']) if apart else 'the word once retyped', k)]
    for how, i, f, at in others:
        mine = next((j for j, p in enumerate(planned, start=1) if i is not None and p['word_id'] == i), None)
        if apart:
            name = qv(f) if mine is not None else f'{qv(f)} {how}'
        else:
            name = f'the word {how}' if len(others) == 1 else f'the word s{n}.w{at} {how}'
        if i is None:
            # A new word of that retype, which this one does not make there
            # with that form, so no word of this retype is it.
            why = f'was a new word of that retype, and this retype makes no new {qv(f)} there'
        else:
            why = 'goes in this retype'
        offers.append(offer(name, mine, why))
    return f'{head}. {" ".join(offers)}'


def gone_words(s, planned: List[Dict[str, Any]]) -> str:
    """The words of sentence ``s`` a retype takes, each by its number as read
    and its spelling, for the retype's answer: '' when it takes none."""
    kept = {p['word_id'] for p in planned}
    gone = [f's{s.index}.w{w.index} {qv(w.surface)}' for w in s.words if w.id not in kept]
    return f' Words that go: {", ".join(gone)}.' if gone else ''


def retype_of(ops, sentence_id: Optional[str]) -> Optional[Dict[str, Any]]:
    """The retype of sentence ``sentence_id`` the plan holds, or None."""
    if not sentence_id:
        return None
    return next((o for o in ops if o.get('kind') == 'edit_text' and o.get('sentence_id') == sentence_id), None)


def retyped_tokens(ops) -> Dict[str, Dict[str, Any]]:
    """Each word and morpheme of a sentence the plan retypes, to its retype."""
    out: Dict[str, Dict[str, Any]] = {}
    for o in ops:
        if o.get('kind') == 'edit_text' and o.get('sentence_id'):
            for i in list(o.get('word_ids') or []) + list(o.get('morpheme_ids') or []):
                out[i] = o
    return out


def named_tokens(op: Dict[str, Any]) -> set:
    """Every word, morpheme or sentence id an op names."""
    out = set()
    for key in ('word_id', 'morpheme_id', 'token_id', 'token_id_hint', 'analysis_word_id', 'entity_id'):
        if isinstance(op.get(key), str):
            out.add(op[key])
    for key in ('token_ids', 'other_ids', 'word_ids', 'morpheme_ids'):
        out.update(i for i in op.get(key) or [] if isinstance(i, str))
    for m in op.get('existing') or []:
        if isinstance(m, dict) and m.get('id'):
            out.add(m['id'])
    return out


def sentence_number(doc, sentence_id: str) -> Optional[int]:
    return next((s.index for s in doc.sentences if s.id == sentence_id), None) if doc is not None else None


def planned_ref(ws, doc, ref: str, where: str):
    """For a reference into a sentence the plan retypes: ``None`` for a
    sentence or one not retyped, else ``(sentence, index, planned word,
    retype)`` for a word of it AS PLANNED, or a :class:`TwoReadings` when
    the reference also names another word in another numbering the model
    was shown, which the caller leaves out and names. A morpheme of it, a
    word past the planned count or one its form does not match, and a
    retype whose words cannot be numbered, are refused."""
    r = read_ref(ref, 'wm')
    if r is None or not 1 <= r.sentence <= len(doc.sentences):
        return None
    s = doc.sentences[r.sentence - 1]
    edit = retype_of(ws.ops, s.id)
    wi, mi = r.parts
    if edit is None or (wi is None and not r.by_form):
        return None
    if mi is not None:
        raise renumbered_refusal(where, s)
    # The model's numbering as read must be the sentence's now, as for any
    # reference by number (``resolve_in``): another person's edit since the
    # read would make "as read" here a numbering it never saw (REV-GUARD
    # M1). A reference by form is asked too, since which word it names as
    # read is decided against the words now as well.
    ws.refuse_moved_sentence(doc, r.sentence, ref)
    planned = edit.get('planned_words')
    if planned is None:
        raise unnumbered_refusal(where, s)
    earlier = other_listings(ws, s, planned)
    then = later(ws, NO_EXACT_LISTED)
    if r.by_form:
        from .project import _word_by_form
        shown = SimpleNamespace(index=s.index, words=[SimpleNamespace(surface=p['surface'], index=i)
                                                      for i, p in enumerate(planned, start=1)])
        wi = _word_by_form(shown, ref, r).index
    if not 1 <= wi <= len(planned):
        raise ToolError(f'{ref}: {listing(s, planned, earlier, then, held_by(ws))}', kind='not-found')
    if r.form and not same_form(r.form, planned[wi - 1]['surface']):
        raise ToolError(f'{ref}: s{s.index}.w{wi} is {qv(planned[wi - 1]["surface"])} once retyped, not '
                        f'{qv(r.form)}. {listing(s, planned, earlier, then, held_by(ws))}', kind='not-found')
    if not is_exact(s, planned[wi - 1], r, earlier):
        # A reference naming one word in one numbering and another in
        # another: the model may mean either (REV-DAY-S-4, a value by the
        # number as read landed on the new word), so none is chosen for it.
        named = {w.id for w in as_read(s, r)} | {p['word_id'] for _k, p in listed_before(earlier, r) if p['word_id']}
        words = [{'word_id': p['word_id'], 'index': k} for k, p in enumerate(planned, start=1)
                 if k == wi or (p['word_id'] is not None and p['word_id'] in named)]
        return TwoReadings(ref, s.id, two_readings(s, planned, ref, r, wi, earlier, later(ws, NO_EXACT_LATER)),
                           words)
    return s, wi, planned[wi - 1], edit


def refuse_listed_otherwise(ws, doc, ref: str, r, obj) -> None:
    """A word (or a morpheme, by its word's number) of a sentence the plan
    does not retype, named where a retype the conversation showed listed the
    sentence's words otherwise (discard_plan dropped it, REV2-GUARD M1, or an
    earlier turn's plan was discarded, replaced or still waits): refused unless
    every listing gives the same word, as :func:`is_exact` asks of a
    retyped sentence. The words as read are the plan's numbering here."""
    if getattr(ws, 'restaging', False):
        return
    hit = doc.find(obj.id) if isinstance(obj, (Word, Morpheme)) else None
    if hit is None or hit[1] is None:
        return
    s, w = hit[0], hit[1]
    listings = shown_listings(ws, s)
    if not listings or retype_of(ws.ops, s.id) is not None:
        return
    morpheme = r.parts[1] is not None
    if morpheme:
        # A morpheme is named by its word's number, whatever form is beside.
        from ..core.refs import Ref
        r = Ref(r.sentence, (r.parts[0], None))
    read = [{'surface': x.surface, 'word_id': x.id} for x in s.words]
    entry = read[w.index - 1]
    if all(same_word(entry, p, r) for _k, p in listed_before(listings, r)):
        return
    there = ', '.join(sorted({qv(p['surface']) for _k, p in listed_before(listings, r) if not same_word(entry, p, r)}))
    head = (f'{ws.doc_label(doc.id)} {ref}: s{s.index}.w{w.index} is {qv(w.surface)} as read, but an earlier retype '
            f'listed s{s.index} with {there} there, and that retype is not in this turn\'s plan.')
    # A word may be named with its form, which says which. A morpheme is
    # named under its word's number alone, so nothing names it while the
    # listing is asked, which is until the sentence's words change.
    got = None if morpheme else exact_ref(s, read, w.index, listings)
    if got is not None:
        raise ToolError(f'{head} For {qv(w.surface)} as read send {got}.', kind='conflict', sentence_id=s.id)
    alone = ('A morpheme is named by its word\'s number alone, so it cannot say which.'
             if morpheme else f'No reference names {qv(w.surface)} alone in every numbering shown.')
    raise ToolError(f'{head} {alone}', kind='conflict', advice=numbered_otherwise(s), sentence_id=s.id)


def listed_otherwise(ws, s, w) -> List[str]:
    """The forms the listings of sentence ``s`` the conversation showed give
    at word ``w``'s number where they give another word, quoted, for a tool
    that names a word by its number alone and takes no form beside it (split_sentence's
    ``before_word``, analyze_sentence's items). The rule of
    :func:`refuse_listed_otherwise` for a bare number: [] when no listing
    was shown, when the plan holds a retype of ``s`` (whose own guards
    refuse such a tool), or when every listing gives ``w`` or no word there."""
    if getattr(ws, 'restaging', False):
        return []
    listings = shown_listings(ws, s)
    if not listings or retype_of(ws.ops, s.id) is not None:
        return []
    from ..core.refs import Ref
    r = Ref(s.index, (w.index, None))
    entry = {'surface': w.surface, 'word_id': w.id}
    return sorted({qv(p['surface']) for _k, p in listed_before(listings, r) if not same_word(entry, p, r)})


def numbered_otherwise(s) -> str:
    """What a chat's model is told to do when a change in sentence ``s``
    can be named only by a number that a listing the conversation showed
    gives to another word (a morpheme, before_word, analyze_sentence's
    words, or a word no reference names alone). It cannot do it: a listing
    is asked in every later turn while the sentence's words are as listed
    from, and a later read does not set it aside, since the listing is still
    in the model's context (REV4 S4). So it tells the person, who can. Not a
    new conversation of its own, which a model cannot open. A job's piece
    reads its closing line instead (``core.tools.advised``)."""
    return (f'This conversation cannot make this change in s{s.index}, since an earlier retype numbered its words '
            'otherwise and that numbering is still in your context. Tell the user so: they can make it by hand, or '
            'in a new conversation. Discarding that retype\'s plan does not change this.')


def refuse_cut_listed_otherwise(ws, s, w, n: int, where: str) -> None:
    """split_sentence's ``before_word`` ``n`` (word ``w`` of ``s`` as read)
    refused where a retype the conversation showed listed ``s`` with another
    word at that number and is not in the plan (discard_plan dropped it, or
    an earlier turn's plan holds it): the model may have counted by that
    listing, and before_word takes no form to say which (REV2-GUARD's rule
    for every numbering shown)."""
    there = listed_otherwise(ws, s, w)
    if not there:
        return
    raise ToolError(f'{where}: before_word {n} is w{n} {qv(w.surface)} as read, but an earlier retype listed '
                    f's{s.index} with {", ".join(there)} there, and that retype is not in this turn\'s plan. '
                    'before_word takes a number alone, so it cannot say which.', kind='conflict', code='text',
                    advice=numbered_otherwise(s), sentence_id=s.id)


def run_listed_otherwise(ws, s, words) -> Optional[Tuple[str, bool]]:
    """What analyze_sentence says of ``words`` of ``s`` (those its items
    write), named by number alone, when a retype the conversation showed
    listed ``s`` with other words at some of those numbers and is not in the
    plan: each such
    word, what the listing gives there, and the reference set_analysis takes
    to name it alone (:func:`exact_ref`), else that none does, with True when
    one has none (its next step is :func:`numbered_otherwise`). None when every
    number names the same word in every numbering shown."""
    off = [(w, there) for w in words for there in [listed_otherwise(ws, s, w)] if there]
    if not off:
        return None
    listings = shown_listings(ws, s)
    read = [{'surface': x.surface, 'word_id': x.id} for x in s.words]
    said, sends, none = [], [], []
    for w, there in off:
        said.append(f'w{w.index} is {qv(w.surface)} as read and {", ".join(there)} there.')
        got = exact_ref(s, read, w.index, listings)
        if got is not None:
            sends.append(got)
        else:
            none.append(qv(w.surface))
    out = (f'an earlier retype listed s{s.index} with other words at these numbers, and that retype is not in this '
           f'turn\'s plan. {" ".join(said)} analyze_sentence names words by number alone, so it cannot say which.')
    if sends:
        out += f' Segment such a word with set_analysis, naming it with its form: {", ".join(sends)}.'
    if none:
        out += f' No reference names {", ".join(none)} alone in every numbering shown.'
    return out, bool(none)


def planned_token(s, entry: Dict[str, Any]) -> str:
    """The token a planned value names: the word it was, else (a word the
    retype makes) its sentence, with ``planned_word`` saying which word."""
    return entry['word_id'] or s.id


def _where(ws, doc_id: Optional[str], sentence_id: Optional[str]) -> Tuple[Optional[int], str]:
    doc = ws._docs.get(doc_id) if doc_id else None
    if doc is None:
        doc = next((d for d in ws._docs.values() if d.find(sentence_id) is not None), None) if sentence_id else None
    n = sentence_number(doc, sentence_id)
    return n, (f'{ws.doc_label(doc.id)} s{n}' if doc is not None else f's{n}')


def refuse_split_and_retype(ws, op: Dict[str, Any], others) -> None:
    """A sentence split and a retype of the same sentence never share a plan,
    whichever is staged first: the split reads the words of the sentence as
    read (``before_word``) and is written before the retype, at the place
    it read, so a split named by the words the retype listed would land
    elsewhere (REV-RR-1), and a retype after a split is listed and checked
    against the one sentence it was read as (REV-RR-2)."""
    kind, sid = op.get('kind'), op.get('sentence_id')
    if kind == 'split_sentence' and retype_of(others, sid) is not None:
        n, where = _where(ws, retype_of(others, sid).get('document_id'), sid)
        raise ToolError(f'{where}: this plan retypes s{n}, and a split reads its words as they are now.',
                        kind='conflict', code='text', advice='Split it once the retype is applied.', sentence_id=sid)
    if kind == 'edit_text' and sid and any(o.get('kind') == 'split_sentence' and o.get('sentence_id') == sid
                                           for o in others):
        n, where = _where(ws, op.get('document_id'), sid)
        raise ToolError(f'{where}: this plan splits s{n}, and a retype reads it as one sentence.', kind='conflict',
                        code='text', advice='Retype it once the split is applied.', sentence_id=sid)


def _rule_hit(ws, found, retyped: Dict[str, Dict[str, Any]]):
    """``(the retype, doc, sentence, word)`` of the first change of ``found``
    (a rule's changes) naming a word or morpheme of a retyped sentence."""
    for o in found:
        hit = named_tokens(o) & set(retyped)
        if hit:
            edit = retyped[next(iter(hit))]
            doc = ws._docs.get(edit.get('document_id'))
            got = doc.find(next(iter(hit))) if doc is not None else None
            if got is not None:
                return edit, doc, got[0], got[1]
    return None


def refuse_rule_on_retyped(ws, tool: str, found, ops) -> None:
    """A rule (``tool``, a corpus-wide change) whose changes (``found``) name
    a word or morpheme of a sentence the plan retypes: refused. Approval
    finds a rule's changes before the text edit and leaves out every change
    on a retyped sentence's words, so its value there was dropped without a
    word (REV-RR-6). The other order is :func:`refuse_retype_under_rule`."""
    got = _rule_hit(ws, found, retyped_tokens(ops))
    if got is None:
        return
    _edit, doc, s, w = got
    what = f' s{s.index}.w{w.index} {qv(w.surface)}' if w is not None else ''
    raise ToolError(f'{tool} would change{what} in {ws.doc_label(doc.id)} s{s.index}, a sentence this plan '
                    'retypes.', kind='conflict',
                    code='retyped', advice='Plan it once the retype is applied.', sentence_id=s.id)


def refuse_retype_under_rule(ws, edit: Dict[str, Any], where: str, n: int) -> None:
    """A retype staged after a rule whose changes name a word or morpheme of
    its sentence: refused (:func:`refuse_rule_on_retyped`)."""
    from ..core import rules
    mine = {i: edit for i in list(edit.get('word_ids') or []) + list(edit.get('morpheme_ids') or [])}
    for op in ws.ops:
        if not rules.is_rule(op):
            continue
        if _rule_hit(ws, ws.rule_found.get(rules.target(op)) or [], mine) is not None:
            raise ToolError(f'{where}: this plan\'s {op.get("tool")} changes words of s{n}, which a retype '
                            'renumbers.', kind='conflict', code='shape', advice='Retype it once the plan is applied.',
                            sentence_id=edit.get('sentence_id'))


def refuse_on_retyped(ws, op: Dict[str, Any], others) -> None:
    """A change naming a word or a morpheme of a sentence the plan retypes,
    other than a planned word value: refused (``RENUMBERED``). And a sentence
    split beside a retype of the sentence (:func:`refuse_split_and_retype`)."""
    from .plan import KIND, TEXT_SHAPE
    refuse_split_and_retype(ws, op, others)
    if op.get(PLANNED) is not None or KIND.get(op.get('kind')) is None or KIND[op['kind']].shape == TEXT_SHAPE:
        return
    # A confirmation over a scope leaves out what the plan may delete when it
    # is applied (``plan.normalize_ops``): only one naming words is refused.
    if op.get('kind') == 'confirm' and not op.get('named'):
        return
    retyped = retyped_tokens(others)
    hit = named_tokens(op) & set(retyped)
    if not hit:
        return
    edit = retyped[next(iter(hit))]
    doc = ws._docs.get(edit.get('document_id'))
    n = sentence_number(doc, edit.get('sentence_id'))
    where = f'{ws.doc_label(doc.id)} s{n}' if doc is not None else f's{n}'
    raise renumbered_refusal(where, SimpleNamespace(index=n, id=edit.get('sentence_id')))


def restage_on_retype(ws, doc, s, edit: Dict[str, Any], where: str) -> List[Tuple[int, Dict[str, Any]]]:
    """A retype of ``s`` staged after changes naming its words: the word
    values planned on them, each moved to the number its word has once
    retyped (``(index in the plan, the value as planned)``), and every other
    change refused, as is a value on a word the retype takes, a value on a
    word an earlier retype of the sentence made, and any value when the new
    words cannot be numbered."""
    from .plan import KIND, TEXT_SHAPE
    mine = set(edit.get('word_ids') or []) | set(edit.get('morpheme_ids') or [])
    planned = edit.get('planned_words')
    out = []
    for i, op in enumerate(ws.ops):
        spec = KIND.get(op.get('kind'))
        if spec is None or spec.shape == TEXT_SHAPE or (op.get('kind') == 'confirm' and not op.get('named')):
            continue
        p = op.get(PLANNED)
        if p is not None:
            if p.get('sentence_id') != s.id:
                continue
        elif not named_tokens(op) & mine:
            continue
        f = ws.project.field_by_layer(op.get('layer_id')) if op.get('kind') == 'set_span' else None
        label = op.get('label') or op.get('kind')
        if f is None or f.scope != 'Word':
            raise ToolError(f'{where}: this plan already has a change on a word of this sentence ({label}), and '
                            'a retype renumbers its words when it is applied.', kind='conflict',
                            code='shape', advice='Plan one of them, or discard_plan to start over', sentence_id=s.id)
        word_id = p.get('word_id') if p is not None else op.get('token_id')
        if planned is None:
            raise unnumbered_refusal(where, s)
        k = next((k for k, x in enumerate(planned, start=1) if word_id and x['word_id'] == word_id), None)
        if k is None:
            raise ToolError(f'{where}: this plan already has a value on a word this retype takes away or that an '
                            f'earlier retype made ({label}).', kind='conflict',
                            code='shape', advice='Plan one of them, or discard_plan to start over', sentence_id=s.id)
        out.append((i, planned_value(ws, doc, s, k, planned[k - 1], f, op.get('value') or '',
                                     span_id=op.get('span_id'), old=old_value(doc, word_id, f))))
    return out


def old_value(doc, word_id: Optional[str], f):
    hit = doc.find(word_id) if word_id else None
    w = hit[1] if hit is not None else None
    return w.fields.get(f.name) if w is not None else None


def planned_value(ws, doc, s, k: int, entry: Dict[str, Any], f, value: str, span_id=None, old=None) -> Dict[str, Any]:
    """The set_span of field ``f`` = ``value`` on word ``k`` of sentence
    ``s`` as its retype plans it (``entry``). ``old`` the word's span as read,
    for a word the sentence already has."""
    from ..core.plan import labelled
    new = entry['word_id'] is None
    place = f'{ws.doc_label(doc.id)} s{s.index}.w{k} {qv(entry["surface"][:40])}' + (' (new)' if new else '')
    was = old.value if old is not None else ''
    change = f'{f.name} ' + (f'{qv(was)} → {qv(value)}' if was != '' else f'= {qv(value)}') \
        + (' (cleared)' if value == '' else '')
    return {'kind': 'set_span', 'layer_id': f.layer_id, 'token_id': planned_token(s, entry),
            'span_id': (old.id if old is not None else span_id) if not new else None, 'value': value,
            'doc': doc.id,
            PLANNED: {'sentence_id': s.id, 'index': k, 'surface': entry['surface'], 'word_id': entry['word_id']},
            **labelled(place, change)}


# --- bare numbers a planned split, merge or word delete renumbers ---------------------

#: The plan ops that change how many words a sentence has without changing
#: its text: a word ref after them names the word as read, by its number now.
WORD_RESHAPES = ('split_word', 'merge_words', 'delete_word')


def numbers_after(s, shapes) -> Dict[str, int]:
    """Each word of sentence ``s`` that ``shapes`` (split, merge and delete
    ops) leave, to its number once they run: a split word is followed by its
    right part, a deleted word and a word merged into another are gone."""
    split = {o.get('word_id') for o in shapes if o.get('kind') == 'split_word'}
    gone = {o.get('word_id') for o in shapes if o.get('kind') == 'delete_word'}
    for o in shapes:
        if o.get('kind') == 'merge_words':
            gone.update(o.get('other_ids') or [])
    out, n = {}, 0
    for w in s.words:
        if w.id in gone:
            continue
        n += 1
        out[w.id] = n
        if w.id in split:
            n += 1
    return out


def _shapes_in(ops, s) -> List[Dict[str, Any]]:
    ids = {w.id for w in s.words}
    return [o for o in ops if o.get('kind') in WORD_RESHAPES and o.get('word_id') in ids]


def _kept_numbers(s, after: Dict[str, int]) -> str:
    """Which words keep their numbers once the plan runs, for a refusal."""
    first = next((w.index for w in s.words if after.get(w.id, w.index) != w.index or w.id not in after), None)
    if first is None or first == 1:
        return 'No word of it keeps its number.'
    return f'Words before w{first} keep their numbers.'


def renumbering(ws, s, w):
    """``(the reshapes' kinds joined by "and", the word's number once
    applied, every word's number then)`` when a split, merge or word delete
    the plan holds in sentence ``s`` gives word ``w`` another number, else
    None. A word the reshape itself takes has no number after: None."""
    shapes = _shapes_in(ws.ops, s)
    if not shapes:
        return None
    after = numbers_after(s, shapes)
    new = after.get(w.id)
    if new is None or new == w.index:
        return None
    return ' and '.join(dict.fromkeys(o.get('kind') for o in shapes)), new, after


def renumbered(ws, doc, ref: str, obj) -> None:
    """Refuse ``obj`` (what ``ref`` names in ``doc``) when ``ref`` names a
    word, or a morpheme of it, by the word's number alone and a split, merge
    or word delete the plan holds in its sentence gives that word another
    number once applied, as plaid-ud's ``renumbered_refusal``: the number
    names one word now and another once the plan runs, and the model may mean
    either. A word with its form beside the number, or by form alone, is the
    one read. A morpheme is named by its word's number whatever form is
    beside it (the morpheme's own, which words spelled alike share), and no
    reference names a morpheme under a word named by its form, so a morpheme
    of a renumbered word is refused outright (REV-RR2-1). A word the reshape
    itself takes (a deleted word, one merged into another) has no number
    after and is left to the shape guards."""
    if getattr(ws, 'restaging', False):
        return
    r = read_ref(ref, 'wm')
    if r is None or r.by_form or not isinstance(obj, (Word, Morpheme)):
        return
    morpheme = r.parts[1] is not None
    if r.form and not morpheme:
        return
    hit = doc.find(obj.id)
    if hit is None or hit[1] is None:
        return
    s, w = hit[0], hit[1]
    moved = renumbering(ws, s, w)
    if moved is None:
        return
    by, new, after = moved
    here = f's{s.index}.w{w.index}'
    renumber = f'renumber{"" if " and " in by else "s"}'
    if morpheme:
        raise ToolError(f'{ws.doc_label(doc.id)} {ref}: {here} is {qv(w.surface)} now, but this plan\'s {by} '
                        f'{renumber} s{s.index}: once it is applied, {qv(w.surface)} is w{new}, and a morpheme is '
                        'named by its word\'s number.', kind='conflict',
                        code='text', advice='Plan it once the plan is applied.',
                        sentence_id=s.id)
    # Only a split makes a word (its right part): a delete makes none, and a
    # merge's word is its first, named as read (REV-RR-7).
    made = ' The right part of a split word is named once the plan is applied.' if 'split_word' in by else ''
    raise ToolError(f'{ws.doc_label(doc.id)} {ref}: {here} is {qv(w.surface)} now, but this '
                    f'plan\'s {by} {renumber} s{s.index}: once it is applied, '
                    f'{qv(w.surface)} is w{new}. {_kept_numbers(s, after)} A plan names words by their numbers as '
                    f'read now, so add the form to say which you mean: {here} "{w.surface}".{made}', kind='conflict')


def renumbered_cut(ws, s, w, where: str, n: int) -> None:
    """split_sentence's ``before_word`` ``n`` (word ``w`` of sentence ``s``
    as read) refused when a split, merge or word delete the plan holds in the
    sentence gives that word another number or takes it: the number names one
    word now and another once the plan runs, and before_word takes no form
    (REV-RR2-3). A word the plan takes is said to be taken, not renumbered,
    and when no word has its number once applied (the last word deleted)
    the refusal says so (REV-RR3-1)."""
    shapes = _shapes_in(ws.ops, s)
    after = numbers_after(s, shapes) if shapes else {}
    if not shapes or after.get(w.id) == w.index:
        return
    by = ' and '.join(dict.fromkeys(o.get('kind') for o in shapes))
    plural = ' and ' in by
    if w.id in after:
        what = f'renumber{"" if plural else "s"} s{s.index}, so the number names another word'
    else:
        then = 'the number names another word' if n in after.values() else 'no word has that number'
        what = f'take{"" if plural else "s"} that word, so {then}'
    raise ToolError(f'{where}: before_word {n} is w{n} {qv(w.surface)} now, but this plan\'s {by} {what} once it is '
                    'applied.', kind='conflict', code='text', advice='Split the sentence once the plan is applied.',
                    sentence_id=s.id)


def resolve_in(ws, doc, ref: str, renumber: bool = True):
    """``project.resolve`` for a reference a tool was given: the thing it
    names, refused when it is a bare word number the plan's reshapes
    renumber (:func:`renumbered`), unless ``renumber`` is False (a tool that
    asks it after its own guards).

    A word named by its number alone (a morpheme by its word's), in a
    staging call, is refused first when its sentence's words are not as this
    conversation last read them, and a sentence by its number when the
    number names another sentence now (``BaseWorkspace.refuse_moved_sentence``).
    A word named with its form beside the number, or by its form alone, is
    the one read, and only its sentence's number is asked: it must still
    name the sentence read."""
    r = read_ref(ref, 'wm')
    if r is not None and 1 <= r.sentence <= len(doc.sentences):
        if r.parts[0] is None or (r.form and r.parts[1] is None):
            # A sentence by its number, or a word by its form: the number
            # must still name the sentence read.
            ws.refuse_moved_sentence(doc, r.sentence, ref, words=False)
        elif not r.form or r.parts[1] is not None:
            # A morpheme is named by its number within its word too, which
            # the word's segmentation as read gives.
            ws.refuse_moved_sentence(doc, r.sentence, ref, parts=r.parts[1] is not None)
    try:
        obj = resolve(doc, ref)
    except ValueError:
        # A word past the count as read, in a sentence the plan retypes:
        # its words are the retype's, which another tool cannot name yet,
        # never the count as read (REV-RR-7).
        r = read_ref(ref, 'wm')
        if r is not None and r.parts[0] is not None and 1 <= r.sentence <= len(doc.sentences):
            s = doc.sentences[r.sentence - 1]
            edit = retype_of(ws.ops, s.id)
            if edit is not None:
                raise renumbered_refusal(f'{ws.doc_label(doc.id)} {ref}', s) from None
        raise
    if renumber:
        renumbered(ws, doc, ref, obj)
    r = read_ref(ref, 'wm')
    if r is not None and (r.parts[0] is not None or r.by_form):
        refuse_listed_otherwise(ws, doc, ref, r, obj)
    return obj
