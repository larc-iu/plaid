"""The status object the trainer publishes into a project's config, at
``config.igt.trainedModelsStatus``, for the app to show. Every member can
read project config, and only a maintainer (or an admin) can write it.

Its shape, version 2::

    {"version": 2,
     "checkedAt": "2026-12-12T03:20:41Z",   # when the trainer last wrote this status
     "serviceId": "trained-models",         # the project's control service (serve.py)
     "split": {                             # as of the last pass with training on
       "unit": "document",                  # or "sentence", the project's
       "heldOutDocuments": ["<document id>", ...],  # by sentence: the ones held out whole
       "heldOutShare": 0.1, "minimumDocuments": 10, "minimumHeldOutSentences": 20},
     "units": {
       "<unit id>": {                       # for task gloss, the field's span layer id
         "task": "gloss",                   # a stable code: what the model does
         "layerId": "<span layer id>",      # the layer the unit works on, when it has one
         "state": "ready",                  # not-enough-data | training | ready | failed | off, or absent
         "reason": "kept-incumbent",        # optional, a code, never prose
         "eligibleSentences": 132,
         "minimumSentences": 10,
         "nextTrainingSentences": 159,      # eligible sentences at which it retrains for growth, or null
         "heldOutBy": "document",           # or "sentence": the field's own unit, as of the last pass
         "model": {...},                    # the model in use, when there is one (model_status)
         "history": [...]}}}                # its last trainings, newest first (history_entry)

A later task whose unit is not a gloss field is one more entry in
``units`` with its own ``task`` code and unit id: a project-wide unit has no
``layerId``, and one on a text layer names that layer.

When a later candidate lost to the model in use, the model block's
held-out counts and score are that comparison's: the score shown is always
over the held-out set shown. A held-out set that changed since without a
training (sentences the model never trained on were added or are gone)
leaves that score as it was, and the model block then has
``"testSetChanged": true``: the score is over an earlier held-out set. A
project with no unit (no gloss field, and no translation unit) has no
status key.

A translation unit (task ``translation``, unit id and ``layerId`` the
translation field's span layer id) also has ``mainScore: "chrf"``, the
field's confirmed ``language`` when it has one, its model block the
``language`` that model was trained for and, where the plug-in that made it
can say, ``sameLanguage``: whether that is the field's language as the
plug-in reads the two tags (``eng`` and ``en`` are one), and in its model block,
history entries and their ``incumbent`` a ``scores`` list of ``{key, value}``
(``chrf`` first, then ``bleu``) in place of the gloss keys. Its ``about``
has ``newLanguage``, the field's language, when the plug-in's base model
has not seen that language and learns it from the project alone.

A speech-to-text unit (task ``speech-to-text``, unit id and ``layerId`` the
time-alignment token layer's id) has ``mainScore: "cer"`` and a ``scores``
list (``cer`` first, then ``wer``) like a translation unit's. Where the run
has them, its model block, history entries and their ``incumbent`` also
have ``scoresIgnoringCase``, the same list with case ignored. Its counts of
"sentences" count segments. Every unit with a ``mainScore`` also has
``mainScoreBetter``, ``"higher"`` or ``"lower"``: the direction in which
keep-the-better compares it.

A tag unit (task ``tag``, unit id and ``layerId`` the field's span layer
id) has ``level``, ``word`` or ``morpheme``: the field's values are on
words or on morphemes. Its scores are a gloss unit's keys, its "words"
being the units counted, the words or morphemes whose correct value or the
model's answer is a value (``plaid_models.plugins.tagging``), and its
baseline keys the most frequent value's (``plaid_models.baseline``), with
``baselineWords`` the baseline's own total, which its
``baselineCorrectWords`` are of. Its
counts of "sentences" count sentences with a value a person gave.

Every history entry has ``asked``: whether a person asked for that
training (Train now, or a field switched on), else it was a pass's own
(the nightly one). An asked one has ``askedByName``, the name of who asked,
where known.

A failed history entry has ``failure``, a code: ``predicts-nothing``,
``out-of-memory`` (the GPU ran out of memory), ``interrupted`` (the pass or
its training script was stopped, a killed pass found by the next one) or
``error``, which has ``failureDetail``, the error's last line cleaned of
paths and control characters, where it had one.

A history entry that trained has ``outcomeReason``, a code saying why its
model went in or not. After a comparison on the same test set: ``better``
(in use) or ``not-better`` (kept out). Kept out with no comparison:
``incumbent-could-not-be-scored`` (scoring the model in use failed, so it
stays, and the next pass trains the field again for the same reason, a
Train now's included, and puts that training's model in use when it cannot
score the model in use either). In use with no comparison:
``first-model``, ``language-changed`` (the model in use was trained for
another language), ``incumbent-trained-on-held-out`` (it trained on part of
the test set), ``incumbent-cannot-load`` (its files are gone, it no
longer loads on the base model here, or the training before could not
score it either), ``other-method-could-not-be-scored``
(it is of another plug-in or training version, and could not be scored).
Only ``better`` and ``first-model`` are a model that beat the one before it
or had none before it. A failed entry's ``failure`` may also be
``not-scored``: the new model had no main score, or ``not-started``: a
training a person asked for whose pass ended before it began (the model
server's log says why).

``nextTrainingSentences`` is null when no count of checked sentences trains
the unit: its ``reason`` is ``nothing-to-score``, or ``training-failed`` or
``predicts-nothing`` (no model, and the last training failed on its data,
which trains again once the data change), or ``last-run-failed`` with the
count already reached. It is null too where the next pass trains the unit whatever its
count: after a training a stopped pass ended (``training-interrupted``, or
``last-run-interrupted`` with a model in use), which trains again once, and
after one that could not score the model in use (state reason
``incumbent-could-not-be-scored``).

A unit no pass has decided (none reached it since it was switched on, or
the one that decided to train it stopped before it began) has the state
its facts give: ``off`` when it is switched off, ``not-enough-data`` with
``too-few-sentences`` when the last pass counted fewer eligible sentences
than the minimum, else no ``state``, and the eligible count where the last
pass counted one.

``checkedAt`` is not written on its own: a nightly pass that changes
nothing else writes nothing, to keep the audit log quiet. So it reads "as
of the last change". A unit that is off keeps its ``model`` block, the
last model in use.
"""

from typing import Dict, Iterable, List, Optional

from plaid_client.workflows.igt.config import read_igt, read_igt_namespace

from . import settings
from .failures import ERROR, OUT_OF_MEMORY
from .planner import (INCUMBENT_UNSCORED, KEEP, NOTHING_TO_SCORE, TOO_FEW_SENTENCES, minimum_sentences,
                      next_training_at)
from .project import STATUS_KEY
from .tasks import GLOSS, SPEECH, TAG, TASKS, TRANSLATION, project_units, same_language

STATUS_VERSION = 2
SERVICE_PREFIX = 'trained-'
#: The service id of every project's control channel (serve.py). A field's
#: span layer id is a UUID, so it never collides with a model's channel id.
CONTROL_SERVICE_ID = SERVICE_PREFIX + 'models'
#: The task code of a model over a gloss field.
GLOSS_TASK = GLOSS


def service_id_for(field_id: str) -> str:
    """The service id of the channel that serves a field's model. Core takes
    any string as a service id (a path segment, URL-encoded by the client),
    and a field's span layer id is unique across the server."""
    return SERVICE_PREFIX + field_id


def shown_run(records, project_id: str, field_id: str, active_run: Optional[dict]) -> Optional[dict]:
    """The model in use as the app is shown it. When a later candidate lost
    to it, the comparison scored it on that day's held-out set, and those
    scores and that held-out set are shown, so the score shown is always
    over the held-out set shown. Its own training count stays its own."""
    if not active_run:
        return None
    last = records.last_run(project_id, field_id, status='trained')
    if (last and last.get('decision') == KEEP and last.get('incumbent_run_id') == active_run['id']
            and last.get('incumbent_scores')):
        own = active_run.get('split') or {}
        return {**active_run, 'scores': last['incumbent_scores'],
                'split': {**(last.get('split') or {}), 'train': own.get('train')}}
    return active_run


def compared_on(records, project_id: str, field_id: str, active_run: Optional[dict]) -> Optional[dict]:
    """The run whose data the model in use was last compared on: its own
    run's, or a later candidate's that lost to it. Its eligible count is
    what growth is measured from."""
    if not active_run:
        return None
    last = records.last_run(project_id, field_id, status='trained')
    if (last and last.get('decision') == KEEP and last.get('incumbent_run_id') == active_run['id']
            and last.get('decision_reason') != INCUMBENT_UNSCORED):
        return last
    return active_run


#: The scores published beside the whole-word count when a run has them
#: (runs scored before round 2026-12-13 do not): the record's key, and the
#: status's. Definitions in ``plaid_models.metrics``.
EXTRA_SCORES = (('gloss_mer', 'glossMer'), ('segmentation_f1', 'segmentationF1'),
                ('segmentation_correct_words', 'segmentationCorrectWords'),
                ('gloss_correct_among_segmented_words', 'glossCorrectAmongSegmentedWords'),
                # The baseline's (``plaid_models.baseline``), from round 2026-12-15:
                # its right words of ``heldOutWords``, the test words it cannot
                # answer, and how many of those the model got right.
                ('baseline_correct', 'baselineCorrectWords'),
                ('baseline_unanswered', 'baselineUnansweredWords'),
                ('correct_on_baseline_unanswered', 'correctOnBaselineUnansweredWords'),
                # A tag model's baseline counts by its own answers, so its
                # right units are of this total, not of ``heldOutWords``.
                ('baseline_words', 'baselineWords'))


def extra_scores(scores: Optional[dict]) -> dict:
    scores = scores or {}
    return {out: scores[key] for key, out in EXTRA_SCORES if key in scores}


#: The scores of a unit of a task with a ``scores`` list, main first: the
#: record's key and the code the list names it by. Definitions in
#: ``plaid_models.metrics``.
TRANSLATION_SCORES = (('chrf', 'chrf'), ('bleu', 'bleu'))
SPEECH_SCORES = (('cer', 'cer'), ('wer', 'wer'))
TASK_SCORES = {TRANSLATION: TRANSLATION_SCORES, SPEECH: SPEECH_SCORES}
#: A speech-to-text run's same scores with case ignored, as a second list
#: ``scoresIgnoringCase`` under the same codes. Runs scored before these
#: were recorded have none, and then the list is left out.
SPEECH_SCORES_IGNORING_CASE = (('cer_ignoring_case', 'cer'), ('wer_ignoring_case', 'wer'))
#: Each task's main score code, as a unit names it in ``mainScore``.
MAIN_SCORE = {TRANSLATION: 'chrf', SPEECH: 'cer'}
#: What a unit's ``about`` may hold.
ABOUT_KEYS = ('name', 'description', 'licence', 'citation', 'url', 'newLanguage')


def score_list(scores: Optional[dict], task: str = TRANSLATION) -> list:
    """A run's scores as the status and the report give them, for a task with
    a ``scores`` list: ``[{"key": code, "value": number or null}]``, main
    first, only the keys the run has."""
    scores = scores or {}
    return [{'key': out, 'value': scores[key]} for key, out in TASK_SCORES[task] if key in scores]


def score_lists(scores: Optional[dict], task: str) -> dict:
    """``{"scores": score_list}`` for a task with a ``scores`` list, and for a
    speech-to-text run that has them ``scoresIgnoringCase`` too."""
    scores = scores or {}
    out = {'scores': score_list(scores, task)}
    if task == SPEECH and any(key in scores for key, _ in SPEECH_SCORES_IGNORING_CASE):
        out['scoresIgnoringCase'] = [{'key': code, 'value': scores[key]}
                                     for key, code in SPEECH_SCORES_IGNORING_CASE if key in scores]
    return out


def _scores(scores: Optional[dict], task: str = GLOSS) -> dict:
    scores = scores or {}
    if task in TASK_SCORES:
        return score_lists(scores, task)
    return {'wordAccuracy': scores.get('word_accuracy'), 'heldOutWords': scores.get('words'),
            'heldOutCorrectWords': scores.get('correct'), **extra_scores(scores)}


def model_status(run: dict, task: str = GLOSS) -> dict:
    split = run.get('split') or {}
    out = {'runId': run['id'], 'serviceId': service_id_for(run['field_id']), 'plugin': run['plugin'],
           'trainedAt': run.get('finished_at'), 'trainSentences': split.get('train'),
           'heldOutSentences': split.get('held_out'), **_scores(run.get('scores'), task),
           'split': split.get('unit')}
    # The language a translation model was trained for, which the unit's own
    # ``language`` (the field's, as read at the publish) need not be: it is
    # served only while the two agree.
    language = (run.get('snapshot') or {}).get('language')
    if task == TRANSLATION and language:
        out['language'] = language
    return out


def history_entry(run: dict, active_id: Optional[str], kept_ids, has_report: bool,
                  has_recipe: bool = False, task: str = GLOSS) -> dict:
    """One training of a unit as its history shows it, with the run's own
    held-out set and scores (and the incumbent's on the same set, when it
    was compared)."""
    split = run.get('split') or {}
    if run['status'] == 'failed':
        outcome = 'failed'
    else:
        outcome = run.get('decision') or 'promoted'
    snapshot = run.get('snapshot') or {}
    out = {'runId': run['id'], 'plugin': run['plugin'], 'startedAt': run.get('started_at'),
           'finishedAt': run.get('finished_at'), 'trigger': snapshot.get('trigger'),
           'outcome': outcome, 'eligibleSentences': run.get('eligible'), 'split': split.get('unit'),
           'trainSentences': split.get('train'), 'heldOutSentences': split.get('held_out'),
           **asked_by(snapshot)}
    if outcome != 'failed':
        if run.get('decision_reason'):
            out['outcomeReason'] = run['decision_reason']
        out.update(_scores(run.get('scores'), task))
        # Only when it was scored on this run's held-out set: not when it
        # trained on part of it, or could not be scored.
        if run.get('incumbent_run_id') and run.get('incumbent_scores'):
            out['incumbent'] = {'runId': run['incumbent_run_id'], **_scores(run.get('incumbent_scores'), task)}
    out['inUse'] = run['id'] == active_id
    # A kept model other than the one in use, which a maintainer may put in use.
    out['canUse'] = run['id'] in kept_ids and run['id'] != active_id
    out['report'] = has_report and outcome != 'failed'
    if outcome == 'failed':
        out['failure'], detail = failure_of(run.get('reason'))
        if detail:
            out['failureDetail'] = detail
    out['recipe'] = has_recipe
    return out


def asked_by(snapshot: dict) -> dict:
    """Whether a person asked for a training (Train now, or a field switched
    on), as a history entry and the trainings answer say it: ``asked``, and
    ``askedByName``, the name of who asked, where known."""
    out = {'asked': snapshot.get('asked') is True}
    if out['asked'] and snapshot.get('asked_by_name'):
        out['askedByName'] = snapshot['asked_by_name']
    return out


def failure_of(reason: Optional[str]):
    """A failed run's recorded reason as the status publishes it:
    ``(code, detail or None)``. The code says why: its model predicted
    nothing, the GPU ran out of memory, the pass was stopped, or an error,
    whose line is its detail."""
    reason = reason or ''
    if reason in ('predicts-nothing', 'not-scored', 'not-started', OUT_OF_MEMORY):
        return reason, None
    if reason.startswith('interrupted'):
        return 'interrupted', None
    return 'error', (reason if reason and reason != ERROR else None)


def build_status(units: Iterable[str], states: Dict[str, dict], active_runs: Dict[str, Optional[dict]],
                 *, next_at: Optional[Dict[str, int]] = None, histories: Optional[Dict[str, list]] = None,
                 split: Optional[dict] = None, tasks: Optional[Dict[str, str]] = None,
                 layers: Optional[Dict[str, str]] = None, about: Optional[dict] = None,
                 abouts: Optional[Dict[str, dict]] = None, languages: Optional[Dict[str, str]] = None,
                 field_splits: Optional[Dict[str, dict]] = None, on: Optional[set] = None,
                 counts: Optional[Dict[str, int]] = None, same: Optional[Dict[str, bool]] = None,
                 levels: Optional[Dict[str, str]] = None) -> dict:
    """The status of a project's units: ``states`` is the records' state by
    unit id, ``active_runs`` the run whose model block is shown, ``next_at``
    the eligible count of the next training, ``histories`` the entries of
    each unit's history, ``split`` the project's ``{unit, held_out_documents}``.
    A unit's task defaults to gloss and its layer to its own id. ``about``
    is the plug-in's word on its model, the same in every unit, and
    ``abouts`` the same per unit, before it. ``languages`` is a translation
    unit's field's confirmed language. ``field_splits`` is each field's own
    ``{unit, held_out_ids}`` as of the last pass (``Records.field_splits``).
    ``on`` is the units switched on, when known, and ``counts`` each unit's
    eligible sentences as the last pass counted them: they give a unit with
    no recorded state its own (``undecided``). ``same`` is a translation
    unit's model's ``sameLanguage``, where known. ``levels`` is a tag unit's
    field's level."""
    out_units = {}
    for uid in units:
        task = (tasks or {}).get(uid, GLOSS_TASK)
        st = states.get(uid) or undecided(uid in on if on is not None else None, (counts or {}).get(uid),
                                          minimum_sentences(task))
        entry = {'task': task, 'layerId': (layers or {}).get(uid, uid)}
        if st.get('state'):
            entry['state'] = st['state']
        if task in MAIN_SCORE:
            entry['mainScore'] = MAIN_SCORE[task]
            entry['mainScoreBetter'] = 'higher' if TASKS[task].higher_is_better else 'lower'
        if (languages or {}).get(uid):
            entry['language'] = languages[uid]
        if (levels or {}).get(uid):
            entry['level'] = levels[uid]
        if st.get('reason'):
            entry['reason'] = st['reason']
        if st.get('eligible') is not None:
            entry['eligibleSentences'] = st['eligible']
        minimum = minimum_sentences(task)
        entry['minimumSentences'] = minimum
        entry['nextTrainingSentences'] = next_count(st.get('reason'), st.get('eligible'),
                                                    (next_at or {}).get(uid, minimum))
        own = (field_splits or {}).get(uid) or {}
        if own.get('unit'):
            entry['heldOutBy'] = own['unit']
        run = active_runs.get(uid)
        if run:
            entry['model'] = model_status(run, task)
            if uid in (same or {}):
                entry['model']['sameLanguage'] = same[uid]
            shown = run.get('split') or {}
            if own.get('held_out_ids') is not None and (
                    shown.get('unit') != own.get('unit')
                    or sorted(shown.get('held_out_ids') or []) != sorted(own['held_out_ids'])):
                entry['model']['testSetChanged'] = True
        entry['history'] = list((histories or {}).get(uid) or [])
        said = (abouts or {}).get(uid) or about
        if said:
            entry['about'] = {k: said[k] for k in ABOUT_KEYS if said.get(k)}
        out_units[uid] = entry
    status = {'version': STATUS_VERSION, 'serviceId': CONTROL_SERVICE_ID}
    if split:
        status['split'] = {'unit': split['unit'], 'heldOutDocuments': list(split['held_out_documents']),
                           'heldOutShare': settings.current().held_out_share,
                           'minimumDocuments': settings.current().minimum_documents,
                           'minimumHeldOutSentences': settings.current().minimum_held_out_sentences}
    status['units'] = out_units
    return status


def undecided(on: Optional[bool], eligible: Optional[int], minimum: int) -> dict:
    """The state of a unit no pass has decided, from its facts: ``off`` when
    it is switched off (``on`` false), too few sentences when the last
    pass's count (``eligible``) is under ``minimum``, else no state."""
    if on is False:
        return {'state': 'off'}
    if eligible is not None and eligible < minimum:
        return {'state': 'not-enough-data', 'reason': TOO_FEW_SENTENCES, 'eligible': eligible}
    return {'eligible': eligible}


#: The field state reasons under which no count of checked sentences trains a unit.
WAITS_FOR_OTHER_DATA = (NOTHING_TO_SCORE, 'training-failed', 'predicts-nothing')
#: The field state reasons under which the next pass trains a unit, whatever its count.
TRAINS_AT_NEXT_PASS = (INCUMBENT_UNSCORED, 'last-run-interrupted', 'training-interrupted')


def next_count(reason: Optional[str], eligible: Optional[int], next_at: int) -> Optional[int]:
    """A unit's ``nextTrainingSentences``: ``next_at``, or None when no count
    trains it. With a model in use and a failed last training
    (``last-run-failed``), a count already reached waits for the data to change.
    A unit the next pass trains anyway (``TRAINS_AT_NEXT_PASS``) waits for no count."""
    if reason in WAITS_FOR_OTHER_DATA or reason in TRAINS_AT_NEXT_PASS or (reason == 'last-run-failed' and (eligible or 0) >= next_at):
        return None
    return next_at


def shown_history(records, project_id: str, field_id: str, kept: Iterable[str]) -> List[dict]:
    """A unit's history as the status shows it, newest first: its last
    ``history_length`` trainings, and every kept model's run besides, however
    old, so that each model a maintainer may put in use has its entry."""
    shown = records.history(project_id, field_id, settings.current().history_length)
    ids = {r['id'] for r in shown}
    if set(kept) <= ids:
        return shown
    # Beyond the last ones shown, so older than all of them: in the records' order.
    older = [r for r in reversed(records.runs(project_id, field_id)) if r['id'] in kept and r['id'] not in ids]
    return shown + older


def project_status(home, project_id: str, field_ids: Iterable[str], about: Optional[dict] = None, *,
                   tasks: Optional[Dict[str, str]] = None, languages: Optional[Dict[str, str]] = None,
                   abouts: Optional[Dict[str, dict]] = None, on: Optional[set] = None, plugins=None,
                   levels: Optional[Dict[str, str]] = None) -> dict:
    """The status of a project's units (``field_ids``, gloss fields unless
    ``tasks`` says otherwise) from the records and the reports in ``home``.
    ``on`` is the units switched on, when known. ``plugins`` (``.get(name)``)
    gives a translation model's plug-in, which reads whether it is for the
    field's language."""
    records = home.records
    field_ids = list(field_ids)
    tasks = tasks or {}
    actives, next_at, histories = {}, {}, {}
    for fid in field_ids:
        a = records.active(project_id, fid)
        run = records.run(a.run_id) if a else None
        actives[fid] = shown_run(records, project_id, fid, run)
        basis = compared_on(records, project_id, fid, run)
        if basis:
            next_at[fid] = next_training_at(basis.get('eligible') or 0, tasks.get(fid, GLOSS))
        kept = (records.kept_models(project_id, fid, settings.current().other_models_kept) + [a.run_id]
                if a else [])
        recipes = records.recipe_ids(project_id, fid)
        histories[fid] = [history_entry(r, a.run_id if a else None, kept,
                                        home.report_path(project_id, fid, r['id']).is_file(), r['id'] in recipes,
                                        tasks.get(fid, GLOSS))
                          for r in shown_history(records, project_id, fid, kept)]
    same = {}
    for fid, run in actives.items():
        if run and tasks.get(fid) == TRANSLATION and plugins is not None:
            try:
                plugin = plugins.get(run['plugin'])
                same[fid] = same_language(plugin, (languages or {}).get(fid),
                                          (run.get('snapshot') or {}).get('language'))
            except Exception:  # noqa: BLE001 - a plug-in that cannot load says nothing
                pass
    split = records.project_split(project_id)
    # Each unit's eligible sentences as the last pass counted them, document by document.
    counts: Dict[str, int] = {}
    for facts in ((split or {}).get('documents') or {}).values():
        for uid, n in (facts.get('eligibleSentences') or {}).items():
            counts[uid] = counts.get(uid, 0) + n
    return build_status(field_ids, records.states(project_id), actives, next_at=next_at, histories=histories,
                        split=split, about=about, tasks=tasks, languages=languages, abouts=abouts,
                        field_splits=records.field_splits(project_id), on=on, counts=counts, same=same,
                        levels=levels)


def shown_units(shape, records, project_id: str, translating: bool = False, speaking: bool = False,
                tagging: bool = False) -> list:
    """The units a project's status shows: every gloss field, the
    translation field when this process trains translation, the
    time-alignment layer when it trains speech-to-text, and every tag field
    when it trains tagging, or any of these when the records already know
    its unit (a pass that trained it once)."""
    units = project_units(shape, (GLOSS, TRANSLATION, SPEECH, TAG))
    known = set(records.field_ids(project_id))
    trains = {GLOSS: True, TRANSLATION: translating, SPEECH: speaking, TAG: tagging}
    return [u for u in units if trains[u.task] or u.id in known]


def units_status(home, project_id: str, units, abouts: Optional[Dict[str, dict]] = None,
                 on: Optional[set] = None, plugins=None) -> dict:
    """``project_status`` over ``units`` (tasks.Unit)."""
    return project_status(home, project_id, [u.id for u in units], tasks={u.id: u.task for u in units},
                          languages={u.id: u.language for u in units if u.language}, abouts=abouts, on=on,
                          plugins=plugins, levels={u.id: u.level for u in units if u.task == TAG})


def published_status(project: dict) -> Optional[dict]:
    return read_igt(project.get('config'), STATUS_KEY)


def published_abouts(project: dict) -> Dict[str, dict]:
    """Each unit's ``about`` as the project's status has it, by unit id.
    Only a training pass knows a unit's plug-in, so a status written
    between passes carries these forward."""
    units = (published_status(project) or {}).get('units') or {}
    return {uid: u['about'] for uid, u in units.items() if isinstance(u, dict) and u.get('about')}


def published_about(project: dict) -> Optional[dict]:
    """The plug-in's word on its model as the project's status has it. Only a
    training pass knows the plug-in, so a status written between passes (a
    model put in use) carries forward what the last pass wrote."""
    for unit in ((published_status(project) or {}).get('units') or {}).values():
        if isinstance(unit, dict) and unit.get('about'):
            return unit['about']
    return None


def publish(client, project: dict, status: dict, checked_at: Optional[str] = None) -> bool:
    """Write ``status`` into the project's config unless it is there already.
    A status with no field is no status: a project that has none yet gets no
    key (the app shows its Models page only where the key is), and one that
    lost its last gloss field has the key removed. ``checked_at`` goes in
    as ``checkedAt`` with a write and is not compared (see above). Returns
    whether it wrote.
    ``project['config']`` is kept current."""
    if not status.get('units'):
        if published_status(project) is None:
            return False
        client.projects.delete_config(project['id'], 'igt', STATUS_KEY, audit_message='Trained models: status')
        read_igt_namespace(project.get('config')).pop(STATUS_KEY, None)
        return True
    old = dict(published_status(project) or {})
    old.pop('checkedAt', None)
    if old == status:
        return False
    if checked_at:
        status = {**status, 'checkedAt': checked_at}
    client.projects.set_config(project['id'], 'igt', STATUS_KEY, status,
                               audit_message='Trained models: status')
    project.setdefault('config', {}).setdefault('igt', {})[STATUS_KEY] = status
    return True
