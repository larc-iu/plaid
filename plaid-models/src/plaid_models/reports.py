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
returns none leaves its runs without a report.

A report is kept for each run a field's history shows (``history_length``
in ``settings``) and for the kept models, and deleted with the run's entry
when it falls off.
"""

import json
from collections import Counter
from pathlib import Path
from typing import Dict, List, Optional

from . import settings

REPORT_VERSION = 1
#: The sentences one page of a report may hold, and the default.
PAGE_MAX = 200
PAGE_DEFAULT = 50


def build_report(run_id: str, rows: List[dict], document_of: Dict[str, str]) -> dict:
    """The stored report of a run from the plug-in's ``sentences`` and the
    document each sentence id is in."""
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
        sentences.append({'documentId': document_of.get(row.get('id')), 'sentenceId': row.get('id'),
                          'wrongWords': sum(1 for w in out_words if not w['correct']), 'words': out_words})
    mix_ups = [{'expected': json.loads(e), 'predicted': json.loads(p), 'count': n}
               for (e, p), n in sorted(mix.items(), key=lambda kv: (-kv[1], kv[0]))[:settings.current().report_mix_ups]]
    return {'version': REPORT_VERSION, 'runId': run_id, 'heldOutWords': words, 'heldOutCorrectWords': correct,
            'mixUps': mix_ups, 'sentences': sentences}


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
    chosen = [s for s in all_sentences if s.get('wrongWords')] if wrong_only else all_sentences
    offset = max(0, int(offset))
    limit = min(PAGE_MAX, max(1, int(limit)))
    page = chosen[offset:offset + limit]
    end = offset + len(page)
    return {'runId': report.get('runId'),
            'heldOutSentences': len(all_sentences),
            'wrongSentences': sum(1 for s in all_sentences if s.get('wrongWords')),
            'heldOutWords': report.get('heldOutWords'),
            'heldOutCorrectWords': report.get('heldOutCorrectWords'),
            'mixUps': report.get('mixUps') or [],
            'total': len(chosen), 'offset': offset,
            'nextOffset': end if end < len(chosen) else None,
            'sentences': page}
