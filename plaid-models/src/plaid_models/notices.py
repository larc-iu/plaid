"""The notice a training posts to its project's maintainers when it ends,
shown in the bell of every app.

One notice per training, of one of four kinds:

- ``models.training-failed``: the training failed, with the failure's code
  and detail as the status publishes them (``status.failure_of``). Posted
  only when the unit's previous training did not fail with the same code,
  so a field that fails the same way every night posts once.
- ``models.first-model``: the unit's first model is in use.
- ``models.new-model``: the new model replaced the one in use.
- ``models.not-better``: the model in use stays.

``title`` and ``body`` are plain English, which an app that does not know
the kind shows as they are. ``data`` holds what an app needs to word the
notice itself::

    {"task": "gloss",              # gloss | translation | speech-to-text | tag
     "unitId": "<layer id>",       # the unit's layer, as the status names it
     "field": "Gloss",             # the field's name
     "runId": "<run id>",          # the training's id
     "metric": "wordAccuracy",     # wordAccuracy (a share), chrf (0 to 100) or cer (a share)
     "score": 0.85,                # the training's main score, kinds but a failure
     "previousScore": 0.8,         # the model in use's on the same test set, when it was scored
     "testCount": 96,              # what the scores are over: test words (gloss, and a tag field's
                                   # words or morphemes), sentences or segments
     "testSentences": 12,          # gloss: the test sentences those words are in, as the Models tab counts them
     "failure": "error",           # a failure's code, as the status's history entry has it
     "failureDetail": "..."}       # an error's cleaned line, when it had one

``link`` opens the training's page in the IGT app.

Posting never fails a pass: a refused post is one log line, and a server
too old to have the route says so once per process.
"""

import math
from typing import Callable, Optional

from .status import failure_of
from .project import MORPHEME_LEVEL
from .tasks import GLOSS, SPEECH, TAG, TRANSLATION

FAILED = 'models.training-failed'
FIRST_MODEL = 'models.first-model'
NEW_MODEL = 'models.new-model'
NOT_BETTER = 'models.not-better'

#: Each task's main score: the record's key, and the code ``data`` names it by.
METRICS = {GLOSS: ('word_accuracy', 'wordAccuracy'), TRANSLATION: ('chrf', 'chrf'), SPEECH: ('cer', 'cer'),
           TAG: ('word_accuracy', 'wordAccuracy')}

_TASK_NAMES = {GLOSS: 'word analysis', TRANSLATION: 'translation', SPEECH: 'speech-to-text', TAG: 'tagging'}

#: How big each task's test set is, as a notice says it: the record's count key, and its noun. A tag
#: unit's is every unit of its test sentences, blank ones included, not only those its score counts.
SIZES = {GLOSS: ('words', 'word'), TRANSLATION: ('sentence_count', 'sentence'), SPEECH: ('segment_count', 'segment'),
         TAG: ('test_units', 'word')}

_TITLES = {
    FAILED: 'The {task} model{for_field} failed to train',
    FIRST_MODEL: 'The first {task} model{for_field} is in use',
    NEW_MODEL: 'A new {task} model{for_field} is in use',
    NOT_BETTER: 'The {task} model{for_field} was trained again',
}

#: A ``not-better`` notice's first sentence, before its scores.
STAYS = 'The current model stays.'

_NOTHING = {GLOSS: 'Its model proposed no analysis, so it will not be used.',
            TRANSLATION: 'Its model translated nothing, so it will not be used.',
            SPEECH: 'Its model transcribed nothing, so it will not be used.',
            TAG: 'Its model proposed no value, so it will not be used.'}

#: Whether this process has said its server has no notifications route.
_said_too_old = False


def link(project_id: str, run_id: str) -> str:
    """The training's page in the IGT app, as the bell takes a link."""
    return f'/igt/projects/{project_id}?tab=models&training={run_id}'


def main_score(task: str, scores: Optional[dict]) -> Optional[float]:
    v = (scores or {}).get(METRICS[task][0])
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def score_text(task: str, value: float) -> str:
    """A score as the Models tab shows it: a gloss unit's share of words
    right as a whole percentage, chrF to one decimal place, CER as a
    percentage to one decimal place."""
    if task in (GLOSS, TAG):
        return f'{math.floor(value * 100 + 0.5)}%'
    if task == SPEECH:
        return f'CER {value * 100:.1f}%'
    return f'chrF {value:.1f}'


def test_count(task: str, scores: Optional[dict]) -> Optional[int]:
    """How many test words (gloss), sentences or segments the scores are over, or None."""
    n = (scores or {}).get(SIZES[task][0])
    return n if isinstance(n, int) and not isinstance(n, bool) and n > 0 else None


def _counted(n: int, noun: str) -> str:
    return f'{n} {noun}{"" if n == 1 else "s"}'


def tested_on(task: str, n: int, both: bool, sentences: Optional[int] = None,
              noun: Optional[str] = None) -> Optional[str]:
    """The sentence that says what the scores are over: a gloss unit's test
    sentences with their words, as the Models tab counts the test set, any
    other unit's sentences or segments, or a tag unit's words or morphemes
    (``noun``). None for a gloss unit with no sentence count."""
    if task == GLOSS:
        if not sentences:
            return None
        what = f'{_counted(sentences, "sentence")} ({_counted(n, "word")})'
    else:
        what = _counted(n, noun or SIZES[task][1])
    return f'{"Both tested" if both else "Tested"} on {what}.'


def title(kind: str, task: str, field: str) -> str:
    # The speech-to-text unit is the time-alignment layer, whose name says nothing.
    for_field = '' if task == SPEECH else f' for {field}'
    return _TITLES[kind].format(task=_TASK_NAMES[task], for_field=for_field)


def failure_body(task: str, failure: str, detail: Optional[str]) -> str:
    """The failure's sentence, as a training's page says it."""
    if failure == 'predicts-nothing':
        return _NOTHING[task]
    if failure == 'out-of-memory':
        return 'Training ran out of GPU memory.'
    if failure == 'interrupted':
        return 'It was stopped before it finished.'
    if failure == 'not-scored':
        return f'Its model got no score on the test {"segments" if task == SPEECH else "sentences"}, so it will not be used.'
    if failure == 'not-started':
        return 'The model server could not start it.'
    return f'It stopped on an error: {detail}' if detail else 'It stopped on an error.'


def score_body(kind: str, task: str, score: Optional[float], previous: Optional[float],
               count: Optional[int] = None, sentences: Optional[int] = None,
               noun: Optional[str] = None) -> Optional[str]:
    """The scores' sentences, as the Models tab names its columns: a model
    kept says first that the current model stays. ``count`` is what they
    are over, said last, with a gloss unit's test ``sentences``."""
    if kind == NOT_BETTER:
        parts = [STAYS]
    elif score is None:
        return None
    else:
        parts = []
    if score is not None:
        if kind == NOT_BETTER:
            parts.append(f'New model: {score_text(task, score)}.')
            if previous is not None:
                parts.append(f'Current model: {score_text(task, previous)}.')
        else:
            parts.append(f'Score: {score_text(task, score)}.')
            if previous is not None:
                parts.append(f'Previous model: {score_text(task, previous)}.')
        tested = tested_on(task, count, previous is not None, sentences, noun) if count else None
        if tested:
            parts.append(tested)
    return ' '.join(parts)


def notice(kind: str, *, project_id: str, task: str, unit_id: str, field: str, run_id: str,
           scores: Optional[dict] = None, previous_scores: Optional[dict] = None,
           reason: Optional[str] = None, test_sentences: Optional[int] = None,
           level: Optional[str] = None) -> dict:
    """The arguments of ``projects.notify`` for one training. ``reason`` is
    a failed run's recorded reason, ``test_sentences`` how many test
    sentences a gloss unit's test words are in, ``level`` a tag unit's
    field's level, whose words or morphemes its scores count."""
    data = {'task': task, 'unitId': unit_id, 'field': field, 'runId': run_id}
    if kind == FAILED:
        failure, detail = failure_of(reason)
        data['failure'] = failure
        if detail:
            data['failureDetail'] = detail
        body = failure_body(task, failure, detail)
    else:
        score, previous = main_score(task, scores), main_score(task, previous_scores)
        data['metric'] = METRICS[task][1]
        data['score'] = score
        if previous is not None:
            data['previousScore'] = previous
        count = test_count(task, scores) if score is not None else None
        if count:
            data['testCount'] = count
        sentences = test_sentences if task == GLOSS and count and test_sentences else None
        if sentences:
            data['testSentences'] = sentences
        noun = ('morpheme' if level == MORPHEME_LEVEL else 'word') if task == TAG else None
        body = score_body(kind, task, score, previous, count, sentences, noun)
    out = {'kind': kind, 'title': title(kind, task, field), 'link': link(project_id, run_id), 'data': data,
           'to': 'maintainers'}
    if body:
        out['body'] = body
    return out


def repeats_failure(reason: Optional[str], previous_run: Optional[dict]) -> bool:
    """Whether a failure is the unit's previous training's again: that one
    failed too, with the same code. Such a failure posts nothing."""
    return (previous_run is not None and previous_run.get('status') == 'failed'
            and failure_of(previous_run.get('reason'))[0] == failure_of(reason)[0])


def one_line(e: BaseException) -> str:
    """An exception as one log line: its type and its message, whitespace
    runs joined."""
    return ' '.join(f'{type(e).__name__}: {e}'.split())


def _too_old(e: BaseException) -> bool:
    """Whether the server answered that it has no such route: a 404 or 405
    with no error of its own (a project it does not know answers one)."""
    data = getattr(e, 'response_data', None)
    return getattr(e, 'status', None) in (404, 405) and not (isinstance(data, dict) and data.get('error'))


def post(client, project_id: str, args: dict, log: Callable[[str], None]) -> bool:
    """Post one notice to the project's maintainers. Never raises: a refusal
    is one log line. Returns whether it was posted."""
    global _said_too_old
    if _said_too_old:
        return False
    try:
        client.projects.notify(project_id, **args)
        return True
    except Exception as e:  # noqa: BLE001 - a notice is never a reason to fail a pass
        if _too_old(e):
            _said_too_old = True
            log('This Plaid server has no notifications: no notice is posted to maintainers.')
        else:
            log(f'  The notice to the maintainers of project {project_id} was not posted: {one_line(e)}')
        return False
