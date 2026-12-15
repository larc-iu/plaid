"""The held-out report of a training run: the model's analysis of every
word of every held-out sentence beside the checked one, kept in the home
folder (``<home>/reports/<project>/<field>/<run>.json``) and read by the
server for the app, never put in project config.

A plug-in's ``score`` may return, beside its scores, ``sentences``: one
entry per held-out example, in order, ``{"id": sentence id, "words":
[{"form", "expected", "predicted", "correct"}]}``, where ``expected`` and
``predicted`` are ``{"morphemes": "gel-iyor", "glosses": "come-PROG"}``
(``predicted`` is None for a word the model gave nothing) and ``correct``
is the plug-in's own verdict, the one its score counts. A plug-in that
returns none leaves its runs without a report. The trainer adds each
sentence's ``position``, its number in its document from 1 as the Analyze
editor numbers it. A report written before it has none.

A translation plug-in's ``sentences`` are one entry per held-out example,
in order, ``{"id", "position", "source", "glosses", "reference",
"prediction", "chrf"}``: the sentence's words and its gloss line (None when
it has none) as the model read them, the checked translation, the model's
(empty when it gave none) and the sentence's own chrF. Its report holds
``task: "translation"`` and those rows with their document ids.

A speech-to-text plug-in's ``sentences`` are one entry per held-out
segment, in order, ``{"id", "start", "end", "reference", "prediction",
"cer"}``: the segment's times in seconds, its checked text and the model's
(empty when it gave none), both normalised, and the segment's own character
error rate. Its report holds ``task: "speech-to-text"`` and those rows with
their document ids, and each row's character error rate with case ignored
(``cerIgnoringCase``), taken here from its two texts.

A tag plug-in's ``sentences`` are the gloss shape, each word one unit (a
word, or a morpheme of a morpheme field) whose ``expected`` and
``predicted`` are values, ``''`` for none. Its report holds ``task: "tag"``,
the gloss report's counts and mix-ups, with values in place of analyses.

A report is kept for each run a field's history shows (``history_length``
in ``settings``) and for the kept models, and deleted with the run's entry
when it falls off.
"""

import json
from collections import Counter
from pathlib import Path
from typing import Dict, List, Optional

from . import settings
from .metrics import segment_cer_ignoring_case

REPORT_VERSION = 1
#: The sentences one page of a report may hold, and the default.
PAGE_MAX = 200
PAGE_DEFAULT = 50


def build_report(run_id: str, rows: List[dict], document_of: Dict[str, str],
                 position_of: Optional[Dict[str, int]] = None) -> dict:
    """The stored report of a run from the plug-in's ``sentences``, the
    document each sentence id is in, and each sentence's number in its
    document (``position``, left out where it is not known)."""
    sentences, mix = [], Counter()
    words = correct = 0
    for row in rows or []:
        out_words = []
        for w in row.get('words') or []:
            ok = bool(w.get('correct'))
            words += 1
            correct += ok
            expected = _analysis(w.get('expected'))
            predicted = _analysis(w.get('predicted'))
            out_words.append({'form': str(w.get('form') or ''), 'expected': expected, 'predicted': predicted,
                              'correct': ok})
            if not ok:
                mix[(json.dumps(expected, sort_keys=True), json.dumps(predicted, sort_keys=True))] += 1
        sentence = {'documentId': document_of.get(row.get('id')), 'sentenceId': row.get('id'),
                    'wrongWords': sum(1 for w in out_words if not w['correct']), 'words': out_words}
        position = (position_of or {}).get(row.get('id'))
        if position:
            sentence['position'] = position
        sentences.append(sentence)
    mix_ups = [{'expected': json.loads(e), 'predicted': json.loads(p), 'count': n}
               for (e, p), n in sorted(mix.items(), key=lambda kv: (-kv[1], kv[0]))[:settings.current().report_mix_ups]]
    return {'version': REPORT_VERSION, 'runId': run_id, 'heldOutWords': words, 'heldOutCorrectWords': correct,
            'mixUps': mix_ups, 'sentences': sentences}


TRANSLATION = 'translation'
TAG = 'tag'


def build_tag_report(run_id: str, rows: List[dict], document_of: Dict[str, str],
                     position_of: Optional[Dict[str, int]] = None) -> dict:
    """The stored report of a tag run from the plug-in's ``sentences``."""
    sentences, mix = [], Counter()
    words = correct = 0
    for row in rows or []:
        out_words = []
        for w in row.get('words') or []:
            ok = bool(w.get('correct'))
            expected, predicted = str(w.get('expected') or ''), str(w.get('predicted') or '')
            word = {'form': str(w.get('form') or ''), 'expected': expected, 'predicted': predicted, 'correct': ok}
            # A unit blank and left blank is shown with its sentence and counted nowhere.
            if w.get('counted') is False:
                word['counted'] = False
            else:
                words += 1
                correct += ok
                if not ok:
                    mix[(expected, predicted)] += 1
            out_words.append(word)
        sentence = {'documentId': document_of.get(row.get('id')), 'sentenceId': row.get('id'),
                    'wrongWords': sum(1 for w in out_words if not w['correct']), 'words': out_words}
        position = (position_of or {}).get(row.get('id'))
        if position:
            sentence['position'] = position
        sentences.append(sentence)
    mix_ups = [{'expected': e, 'predicted': p, 'count': n}
               for (e, p), n in sorted(mix.items(), key=lambda kv: (-kv[1], kv[0]))[:settings.current().report_mix_ups]]
    return {'version': REPORT_VERSION, 'task': TAG, 'runId': run_id, 'heldOutWords': words,
            'heldOutCorrectWords': correct, 'mixUps': mix_ups, 'sentences': sentences}


#: The marks a morpheme may carry itself to say how it attaches.
BOUNDARY_MARKS = ('-', '=')


def join_morphemes(parts, joiners) -> str:
    """A word's morphemes (or their glosses) as a report shows them: each
    joined to the last by its joiner, except where either side already ends
    or begins with a boundary mark of its own. Data that writes ``i=`` and
    ``-preg`` reads ``i=preg`` and ``te-nmatun``, never ``i=-preg``."""
    out = parts[0] if parts else ''
    for j, p in zip(joiners, parts[1:]):
        marked = out.endswith(BOUNDARY_MARKS) or p.startswith(BOUNDARY_MARKS)
        out += p if marked else j + p
    return out


def one_line(text) -> str:
    """A text as one line of a tab-separated table: tabs and line breaks become spaces."""
    return ' '.join(str(text or '').replace('\t', ' ').splitlines())


def build_translation_report(run_id: str, rows: List[dict], document_of: Dict[str, str]) -> dict:
    """The stored report of a translation run from the plug-in's ``sentences``."""
    sentences = []
    for row in rows or []:
        glosses = row.get('glosses')
        sentences.append({'documentId': document_of.get(row.get('id')), 'sentenceId': row.get('id'),
                          'position': row.get('position'), 'source': one_line(row.get('source')),
                          'glosses': one_line(glosses) if glosses else None,
                          'reference': one_line(row.get('reference')), 'prediction': one_line(row.get('prediction')),
                          'chrf': row.get('chrf')})
    return {'version': REPORT_VERSION, 'task': TRANSLATION, 'runId': run_id, 'sentences': sentences}


SPEECH = 'speech-to-text'


def build_speech_report(run_id: str, rows: List[dict], document_of: Dict[str, str]) -> dict:
    """The stored report of a speech-to-text run from the plug-in's ``sentences``."""
    segments = [{'documentId': document_of.get(row.get('id')), 'segmentId': row.get('id'),
                 'start': row.get('start'), 'end': row.get('end'), 'reference': one_line(row.get('reference')),
                 'prediction': one_line(row.get('prediction')), 'cer': row.get('cer'),
                 'cerIgnoringCase': segment_cer_ignoring_case(row.get('prediction') or '',
                                                              row.get('reference') or '')}
                for row in rows or []]
    return {'version': REPORT_VERSION, 'task': SPEECH, 'runId': run_id, 'sentences': segments}


def _analysis(a) -> Optional[dict]:
    if not isinstance(a, dict):
        return None
    return {'morphemes': str(a.get('morphemes') or ''), 'glosses': str(a.get('glosses') or '')}


def write_report(path: Path, report: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(report, ensure_ascii=False), encoding='utf-8')
    tmp.replace(path)


def read_report(path: Path) -> Optional[dict]:
    try:
        return json.loads(Path(path).read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None


def report_page(report: dict, offset: int = 0, limit: int = PAGE_DEFAULT, wrong_only: bool = True) -> dict:
    """One page of a report as the server answers it: the counts and the
    mix-ups on every page, then up to ``limit`` sentences from ``offset``
    (only those with a wrong word unless ``wrong_only`` is false)."""
    all_sentences = report.get('sentences') or []
    task = report.get('task')
    # A translation or a transcription is scored by a rate, never simply
    # right or wrong, so wrong_only does not apply to it.
    chosen = ([s for s in all_sentences if s.get('wrongWords')] if wrong_only and task in (None, TAG)
              else all_sentences)
    offset = max(0, int(offset))
    limit = min(PAGE_MAX, max(1, int(limit)))
    page = chosen[offset:offset + limit]
    end = offset + len(page)
    if task == SPEECH:
        return {'runId': report.get('runId'), 'task': SPEECH, 'heldOutSegments': len(all_sentences),
                'total': len(chosen), 'offset': offset, 'nextOffset': end if end < len(chosen) else None,
                'segments': page}
    if task == TRANSLATION:
        return {'runId': report.get('runId'), 'task': TRANSLATION, 'heldOutSentences': len(all_sentences),
                'total': len(chosen), 'offset': offset, 'nextOffset': end if end < len(chosen) else None,
                'sentences': page}
    own = {'task': TAG} if task == TAG else {}
    return {'runId': report.get('runId'), **own,
            'heldOutSentences': len(all_sentences),
            'wrongSentences': sum(1 for s in all_sentences if s.get('wrongWords')),
            'heldOutWords': report.get('heldOutWords'),
            'heldOutCorrectWords': report.get('heldOutCorrectWords'),
            'mixUps': report.get('mixUps') or [],
            'total': len(chosen), 'offset': offset,
            'nextOffset': end if end < len(chosen) else None,
            'sentences': page}
