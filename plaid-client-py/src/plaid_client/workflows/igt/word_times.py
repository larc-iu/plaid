"""The time of a word: the ``timing`` key of a word token's metadata,
``{'begin', 'end', 'of', ...provenance}``. The Python side of plaid-convert's
``igt/domain/wordTimes.js``, held to the same cases,
``wordTimes.conformance.json`` beside that file, by
``tests/test_igt_word_times_mirror.py``.

``begin`` and ``end`` are seconds on the recording, as a segment's are. ``of``
is the word's text when the time was set. The provenance keys are the ordinary
ones and speak of the time alone, and every helper of
:mod:`plaid_client.provenance` takes the map as it is.

A time is current while ``of`` is the word's text (compared in NFC), and out of
date once it is not. Any app, service or script can change a word without
knowing of its time, so nobody trusts a time without asking for it here
(:func:`current_timing`). An out-of-date time is kept until a person sets it
again or says it is still right.

A word's time lies inside the time of the segment that covers the word. The
current times of one segment's words follow the text and do not overlap. Gaps
are fine, and every time is optional. Two edges up to ``TOLERANCE`` on the
wrong side of each other are the same moment.

A word here is ``{'text', 'timing'}`` and a segment's time ``{'timeBegin',
'timeEnd'}``.
"""

import math
from typing import Any, Dict, List, Optional, Sequence

from ...metadata_ops import merge_metadata
from ...provenance import PROV_PROB_KEY, same_stored_value, surviving_provenance

#: The key of a word's time in its token's metadata.
TIMING_KEY = 'timing'

#: The shortest time anything may leave behind, in seconds (the app's
#: MIN_SEGMENT, alignmentTimes.js).
MIN_SEGMENT = 0.01

#: How far one edge may pass another and still be on it, in seconds. Times made
#: by adding floats (a begin and a length) miss each other by about 1e-15, and
#: nobody hears a millionth of a second.
TOLERANCE = 1e-6

Timing = Optional[Dict[str, Any]]


def _is_time(n) -> bool:
    # A bool is an int in Python and not in JSON.
    return isinstance(n, (int, float)) and not isinstance(n, bool) and math.isfinite(n)


def _reaches(a, b) -> bool:
    """Whether ``a`` is no later than ``b``."""
    return a - b <= TOLERANCE


def _is_inside(time, segment) -> bool:
    return _reaches(segment['timeBegin'], time['begin']) and _reaches(time['end'], segment['timeEnd'])


def read_timing(metadata) -> Timing:
    """A word's time as stored, or None when it has none that can be read."""
    timing = (metadata or {}).get(TIMING_KEY)
    if not isinstance(timing, dict):
        return None
    return timing if _is_time(timing.get('begin')) and _is_time(timing.get('end')) else None


def is_current_timing(timing, text) -> bool:
    """Whether ``timing`` was set on the word as it reads now, ``text``."""
    of = (timing or {}).get('of')
    return isinstance(of, str) and same_stored_value(of, text)


def current_timing(metadata, text) -> Timing:
    """The time a reader may trust: current, and ending after it begins. Else
    None."""
    timing = read_timing(metadata)
    return timing if timing and is_current_timing(timing, text) and timing['begin'] < timing['end'] else None


def new_timing(begin, end, text, stamp=None) -> Dict[str, Any]:
    """A time for the word ``text``, which had none. ``stamp`` is its writer's:
    ``stamp_inferred`` for a machine writer, a person's
    ``WriterPolicy.create_stamp`` (None for a verifier)."""
    return {'begin': begin, 'end': end, 'of': text, **(stamp or {})}


def placed_timing(timing, begin, end, text, writer) -> Dict[str, Any]:
    """The time of the word ``text`` as a person sets it over ``timing``, what
    the word has (None for none). ``writer`` is the person's WriterPolicy.
    Another begin or end is a change of the value. The same two are the time
    accepted as it is, which also makes an out-of-date one current."""
    if not timing:
        return new_timing(begin, end, text, writer.create_stamp)
    changes = timing['begin'] != begin or timing['end'] != end
    return merge_metadata({**timing, 'begin': begin, 'end': end, 'of': text},
                          writer.value_edit_stamp(timing, changes=changes))


def confirmed_timing(timing, writer) -> Dict[str, Any]:
    """``timing`` with the confirm of ``writer``, or as it is with nothing to
    confirm."""
    stamp = writer.confirm_stamp(timing)
    return merge_metadata(timing, stamp) if stamp else timing


def respelled_timing(timing, was, text) -> Timing:
    """The time of a word respelled from ``was`` to ``text``: a current one
    stays current, and one that was out of date is left as it is, neither
    cleared nor made current. Typed back to the text it was set on, it reads
    as current again."""
    if not timing or same_stored_value(was, text):
        return timing
    if is_current_timing(timing, was):
        return {**timing, 'of': text}
    return timing


def _without_prob(timing) -> Dict[str, Any]:
    """A time without the producer's probability, which was for another
    stretch."""
    return {k: v for k, v in timing.items() if k != PROV_PROB_KEY}


def merged_timing(words: Sequence[Dict[str, Any]], text) -> Timing:
    """The time of the word ``text`` merged from ``words``: from the earliest
    begin to the latest end when every one has a current time, else None. It
    takes the mark that most needs review, as the merged word does, without the
    producer's probability, which was for another stretch. A split gives
    neither half a time."""
    timings = [current_timing({TIMING_KEY: w.get('timing')}, w['text']) for w in words]
    if not timings or not all(timings):
        return None
    return new_timing(min(t['begin'] for t in timings), max(t['end'] for t in timings), text,
                      _without_prob(surviving_provenance(timings)))


def trimmed_timing(timing, segment) -> Timing:
    """``timing`` inside its segment's time, current or not: as it is when it
    lies there already, trimmed, or None when less than MIN_SEGMENT of it is
    left. Its mark stays, without the probability of the time it was."""
    if _is_inside(timing, segment):
        return timing
    begin = max(timing['begin'], segment['timeBegin'])
    end = min(timing['end'], segment['timeEnd'])
    return None if end - begin < MIN_SEGMENT - TOLERANCE else {**_without_prob(timing), 'begin': begin, 'end': end}


def timing_patch(metadata, timing) -> Dict[str, Any]:
    """The metadata fragment (for ``merge_metadata`` and ``metadata_ops``) that
    gives a word holding ``metadata`` the time ``timing``, or none for None.
    Empty when that is what it has."""
    had = (metadata or {}).get(TIMING_KEY)
    return {} if had == timing else {TIMING_KEY: timing}


def timing_problem(words: Sequence[Dict[str, Any]], index: int, time, segment) -> Optional[str]:
    """Why the word at ``index`` of ``words``, one segment's in the order of
    the text, may not have the time ``time`` (``begin``, ``end``):
    ``'reversed'`` when it does not end after it begins, ``'outside'`` when it
    leaves the segment's time (or ``segment`` is None, a word no segment
    covers), ``'overlap'`` when it meets the current time of another word or
    stands on the wrong side of it. None for a good one."""
    begin, end = time['begin'], time['end']
    if not begin < end:
        return 'reversed'
    if not segment or not _is_inside(time, segment):
        return 'outside'
    for i, w in enumerate(words):
        other = None if i == index else current_timing({TIMING_KEY: w.get('timing')}, w['text'])
        if other and not (_reaches(other['end'], begin) if i < index else _reaches(end, other['begin'])):
            return 'overlap'
    return None


def words_by_segment(words, segments) -> List[Dict[str, Any]]:
    """``words`` by the segment that covers the whole of each: ``[{'segment',
    'words'}]`` in the order of the text, every segment once, and last the
    words no segment covers, with ``segment`` None. Words and segments are
    tokens (``begin``, ``end``), in any order, and no two segments overlap in
    the text."""
    groups: List[Dict[str, Any]] = [{'segment': s, 'words': []} for s in sorted(segments, key=lambda s: s['begin'])]
    uncovered: Dict[str, Any] = {'segment': None, 'words': []}
    at = 0
    for word in sorted(words, key=lambda w: w['begin']):
        while at < len(groups) and groups[at]['segment']['end'] <= word['begin']:
            at += 1
        group = groups[at] if at < len(groups) else None
        covers = group and group['segment']['begin'] <= word['begin'] and word['end'] <= group['segment']['end']
        (group if covers else uncovered)['words'].append(word)
    return groups + [uncovered]


def check_timings(words: Sequence[Dict[str, Any]], segment) -> Dict[str, Any]:
    """What is wrong with the times of one segment's ``words``, in the order of
    the text: ``problems``, ``[{'index', 'problem'}]`` as
    :func:`timing_problem` names them, the later word of an overlap, and
    ``outOfDate``, the indexes of the words whose time is out of date. Such a
    time is no fault, and is asked nothing more."""
    problems = []
    out_of_date = []
    reached = -math.inf
    for index, w in enumerate(words):
        timing = w.get('timing')
        if not timing:
            continue
        if not is_current_timing(timing, w['text']):
            out_of_date.append(index)
            continue
        problem = timing_problem([], index, timing, segment) or (None if _reaches(reached, timing['begin']) else 'overlap')
        if problem:
            problems.append({'index': index, 'problem': problem})
        if problem != 'reversed':
            reached = max(reached, timing['end'])
    return {'problems': problems, 'outOfDate': out_of_date}


def usable_timings(words: Sequence[Dict[str, Any]], segment) -> List[Optional[Dict[str, Any]]]:
    """The times of one segment's ``words``, in the order of the text, that an
    export may write and an import may keep: for each word its time where that
    is current, lies inside ``segment`` and does not meet the one kept before
    it, else None. Of two that overlap the later word's is not used, and one
    that is not used takes no room from the next."""
    reached = -math.inf
    out: List[Optional[Dict[str, Any]]] = []
    for w in words:
        good = current_timing({TIMING_KEY: w.get('timing')}, w['text'])
        if not good or timing_problem([], 0, good, segment) or not _reaches(reached, good['begin']):
            out.append(None)
            continue
        reached = good['end']
        out.append(good)
    return out
