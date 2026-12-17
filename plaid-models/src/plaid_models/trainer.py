"""One training pass over the projects, then exit. An operator's nightly
timer runs it (``python -m plaid_models train``).

Per IGT project and per unit (a gloss field, the translation field, the
time-alignment layer, or a tag field, each trained by the plug-in given for its task): read the eligible sentences
(from the documents that changed since the last pass, the rest from the
cache), split them, and decide (planner.py). A unit whose field is not
switched on is ``off``. A unit that trains gets a run in the records, a
model folder of its own, its score and the incumbent's on the same held-out
set, and the better of the two in use. The project's status is published
after each state change.

The records name a unit by its layer's id in their ``field_id`` columns,
whatever its task.
"""

import contextlib
import fcntl
import hashlib
import json
import shutil
import time
import traceback
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional

from plaid_client.workflows.igt import derive, project_entry_types

from . import notices, planner, settings
from .baseline import baseline_scores, train_side
from .access import EVERY, Reach
from .cache import free_memory
from .failures import INTERRUPTED, failure_reason
from .home import Home, is_safe_id, safe_id
from .planner import Active, Decision
from .plugins import FieldContext, Plugins, registry
from .plugins.base_model import OtherBase
from .project import IgtShape, enabled_fields, igt_shape, is_igt, read_overrides
from .recipe import code_version, plain, training_recipe
from .records import ASKER_KEYS, is_ask, now_iso
from .reports import build_report, build_speech_report, build_tag_report, build_translation_report, write_report
from .split import DOCUMENT, HELD_OUT, SENTENCE, SENTENCE_IDS, TRAIN, Split, project_split, split
from .status import CONTROL_SERVICE_ID, compared_on, publish, published_abouts, shown_units, units_status
from .tasks import (GLOSS, SPEECH, TAG, TASKS, TRANSLATION, Unit, language_code, language_problem, new_language,
                    predicts_nothing, project_units, same_language, task_of)

#: Every task, in the order a project's units are listed.
ALL_TASKS = (GLOSS, TRANSLATION, SPEECH, TAG)
#: The tasks whose checked sentences decide the project's split. A tag
#: field's examples take no part in it, so turning tagging on moves no
#: other unit's test set: a tag field is split as the others are.
SPLIT_TASKS = (GLOSS, TRANSLATION, SPEECH)

#: The key of a cached document's checked sentences per unit, read by the
#: fixed rules that decide the split (``checked_sentence_ids``).
CHECKED = '__checked__'
#: The key of a cached document's sentence numbers, ``{sentence id: n}``,
#: from 1 in the document's order as the Analyze editor numbers them, for
#: the rows of a report.
POSITIONS = '__positions__'
#: Bumped when ``checked_sentence_ids`` reads documents differently, or
#: what the trainer adds to examples (``segment_sentences``) changes.
CHECKED_VERSION = 3

# Field states
#: How often a pass waiting for another (``lock_wait_hours``) looks.
LOCK_POLL_S = 30

NOT_ENOUGH_DATA = 'not-enough-data'
#: A run's status while it is asked for and not begun (records.waiting_runs).
WAITING = 'waiting'
TRAINING = 'training'
READY = 'ready'
FAILED = 'failed'
OFF = 'off'

# Published reasons for a failure: codes, never the exception's text, which
# stays in the records and the log.
LAST_RUN_FAILED = 'last-run-failed'
TRAINING_FAILED = 'training-failed'
#: The field's last training was stopped before it ended (a killed pass, a
#: stopped script): no failure of its data, so the next pass trains it
#: again. With a model in use, and without one.
LAST_RUN_INTERRUPTED = 'last-run-interrupted'
TRAINING_INTERRUPTED = 'training-interrupted'
#: A run whose model proposed no analysis for any held-out word: broken, not
#: a low score, so it fails, a first model included.
PREDICTS_NOTHING = 'predicts-nothing'
#: A run whose model has no main score on the held-out set: it never goes in.
NOT_SCORED = 'not-scored'


class PredictsNothing(Exception):
    pass


class NotScored(Exception):
    """A new model whose main score came out as none: it never goes in."""


def files_gone(run: dict) -> bool:
    """Whether a model's files are gone from the model server."""
    path = run.get('artifact_path')
    return not path or bool(run.get('artifact_deleted')) or not Path(path).is_dir()


def structure_fingerprint(project: dict, entry_types: dict, plugin) -> str:
    """What a document's examples depend on beyond the document: the
    project's layers and their config, the vocabularies' field schemas,
    the type each entry goes by, and the plug-ins' reading (``plugin`` is
    one plug-in or a list of the pass's). A change to any of them reads
    every document again."""
    plugins = list(plugin) if isinstance(plugin, (list, tuple)) else [plugin]
    def layer(x):
        return {'id': x.get('id'), 'name': x.get('name'), 'config': x.get('config'),
                'children': [layer(c) for k in ('token_layers', 'span_layers') for c in x.get(k) or []]}
    shape = {'layers': [layer(t) for t in project.get('text_layers') or []],
             'vocabs': [{'id': v.get('id'), 'config': v.get('config')} for v in project.get('vocabs') or []],
             'entry_types': entry_types, 'plugin': [plugins[0].name, plugins[0].examples_version]}
    if len(plugins) > 1:
        shape['more_plugins'] = [[p.name, p.examples_version] for p in plugins[1:]]
    shape['checked'] = CHECKED_VERSION
    # A speech-to-text example's longest length decides which segments are examples.
    shape['speech_longest'] = settings.current().speech_longest_segment_seconds
    return hashlib.sha256(json.dumps(shape, sort_keys=True, default=str).encode()).hexdigest()


def data_digest(field_id: str, plugin_name: str, plugin_version: str, versions: Dict[str, int],
                split_unit: str, held_out_ids: Iterable[str], language: Optional[str] = None) -> str:
    """What a failed run is not tried again on: the field, the plug-in and its
    version (a fixed plug-in tries again), the documents' versions, the
    split (a changed held-out set tries again), and a translation unit's
    language (a changed language tries again)."""
    payload = [field_id, plugin_name, plugin_version, sorted(versions.items()), split_unit, sorted(held_out_ids)]
    if language is not None:
        payload.append(language)
    return hashlib.sha256(json.dumps(payload).encode()).hexdigest()


def sentence_positions(doc: dict, shape: IgtShape) -> Dict[str, int]:
    """Each sentence's number in a document, ``{sentence id: n}`` from 1, in
    the order the Analyze editor numbers them (the translation plug-in's
    ``position``). Empty when the document lacks a layer."""
    try:
        sentences, _ = derive(doc, *shape.layers, gloss_field=None)
    except ValueError:
        return {}
    return {s['id']: i + 1 for i, s in enumerate(sentences)}


def checked_sentence_ids(doc: dict, ctx, task: str) -> List[str]:
    """The ids of a document's checked sentences for a unit, by one fixed rule
    per task whatever plug-in trains it: for a gloss field, every word made
    or verified by a person (the lookup plug-in's reading), for the
    translation field, a translation a person wrote or verified, and for the
    time-alignment layer, a segment a person made or verified in a document
    with a recording (``plugins.speech``). These, and nothing about the
    plug-ins a process was started with or the switches, decide the
    project's split."""
    from .plugins.lookup import LookupPlugin
    from .plugins.speech import speech_examples
    from .plugins.translation import translation_examples
    try:
        if task == TRANSLATION:
            examples = translation_examples(doc, ctx)
        elif task == SPEECH:
            examples = speech_examples(doc, ctx)
        else:
            examples = LookupPlugin().examples(doc, ctx)
    except ValueError:  # the document lacks the field or a layer
        return []
    return [e['id'] for e in examples]


def segment_sentences(doc: dict, segment_layer_id: str, sentence_layer_id: str) -> Dict[str, List[str]]:
    """``{segment id: [sentence id]}``: the sentences each token of the
    time-alignment layer overlaps in its own text, by character extent. A
    shared boundary is no overlap."""
    out: Dict[str, List[str]] = {}
    for tl in doc.get('text_layers') or []:
        layers = {tk.get('id'): tk.get('tokens') or [] for tk in tl.get('token_layers') or []}
        if segment_layer_id not in layers:
            continue
        sentences = layers.get(sentence_layer_id) or []
        for seg in layers[segment_layer_id]:
            out[seg['id']] = [s['id'] for s in sentences if s['begin'] < seg['end'] and seg['begin'] < s['end']]
    return out


def with_sentences(examples: List[dict], doc: dict, ctx) -> List[dict]:
    """A speech-to-text unit's examples, each with the sentences its segment
    overlaps (``split.SENTENCE_IDS``), which decide its side by sentence."""
    overlaps = segment_sentences(doc, ctx.field_id, ctx.shape.layers[2])
    return [{**e, SENTENCE_IDS: overlaps.get(e['id'], [])} for e in examples]


def trained_on(sp: Split, examples_by_document: Dict[str, List[dict]]) -> dict:
    """The documents and sentences a model trained on, to tell later whether
    it saw a held-out set."""
    train_ids = {e['id'] for e in sp.train}
    docs = sorted(d for d, exs in examples_by_document.items() if any(e['id'] in train_ids for e in exs))
    return {'documents': docs, 'sentences': sorted(train_ids)}


class ExampleCache:
    """The examples read from each document, per field, kept with the
    document's version and the project's structure fingerprint, so an
    unchanged document is not fetched again."""

    def __init__(self, folder: Path):
        self.folder = Path(folder)

    def _path(self, doc_id: str) -> Path:
        return self.folder / f'{safe_id(doc_id)}.json'

    def get(self, doc_id: str, version, fingerprint: str, field_ids: Iterable[str]) -> Optional[Dict[str, list]]:
        try:
            data = json.loads(self._path(doc_id).read_text(encoding='utf-8'))
        except (OSError, ValueError):
            return None
        if data.get('version') != version or data.get('fingerprint') != fingerprint:
            return None
        fields = data.get('fields') or {}
        return fields if all(f in fields for f in field_ids) else None

    def put(self, doc_id: str, version, fingerprint: str, fields: Dict[str, list]) -> None:
        self.folder.mkdir(parents=True, exist_ok=True)
        tmp = self._path(doc_id).with_suffix('.tmp')
        tmp.write_text(json.dumps({'version': version, 'fingerprint': fingerprint, 'fields': fields}),
                       encoding='utf-8')
        tmp.replace(self._path(doc_id))

    def keep_only(self, doc_ids: Iterable[str]) -> None:
        keep = {f'{d}.json' for d in doc_ids}
        if self.folder.is_dir():
            for p in self.folder.glob('*.json'):
                if p.name not in keep:
                    p.unlink(missing_ok=True)


class Trainer:
    def __init__(self, client, home: Home, plugins: Plugins, plugin_name: Optional[str], *,
                 translation_plugin: Optional[str] = None, speech_plugin: Optional[str] = None,
                 tag_plugin: Optional[str] = None, dry_run: bool = False, retry_failed: bool = False, force: bool = False, asked_only: bool = False,
                 reach: Reach = EVERY, notify: Optional[bool] = None, log: Callable[[str], None] = print):
        """``plugin_name`` trains the gloss units, ``translation_plugin`` the
        translation unit, ``speech_plugin`` the speech-to-text unit and
        ``tag_plugin`` the tag units. Any
        may be None, and a task with none is not trained (its units stay as
        the records have them). ``reach`` is the projects the token covers
        (access.py). ``notify`` posts a notice to a project's maintainers
        when a training ends (notices.py), by default as the settings say."""
        self.client = client
        self.reach = reach
        self.home = home
        self.records = home.records
        self.plugins = plugins
        #: The plug-in of each task this pass trains.
        self.task_plugins: Dict[str, object] = {}
        for task, name in ((GLOSS, plugin_name), (TRANSLATION, translation_plugin), (SPEECH, speech_plugin),
                           (TAG, tag_plugin)):
            if name is None:
                continue
            plugin = self._plugin(name)
            if task_of(plugin) != task:
                raise SystemExit(f'The plug-in "{name}" trains {task_of(plugin)}, not {task}.')
            self.task_plugins[task] = plugin
        #: The gloss plug-in, or None.
        self.plugin = self.task_plugins.get(GLOSS)
        self.dry_run = dry_run
        #: Train a field again even on the data its last run failed on (a
        #: failure of the machine rather than of the data, fixed since).
        self.retry_failed = retry_failed
        #: A maintainer's Train now: train every field that has enough data,
        #: without the growth wait and even on data its last run failed on.
        self.force = force
        #: The pass serve starts for a Train now: only the units asked for.
        self.asked_only = asked_only
        self.notify = settings.current().notify if notify is None else notify
        self.log = log
        #: Per project id, per unit id, what the pass decided (for a caller or a test).
        self.decisions: Dict[str, Dict[str, Decision]] = {}
        #: The trainings this pass began, and how many projects raised, for
        #: its record (records.end_pass).
        self._began: List[str] = []
        self._projects_failed = 0
        #: This code's version, ``(commit or package version, changed)``,
        #: read once when the pass starts (``code``).
        self._code = None

    def code(self):
        """The code version this pass runs, read once: a ``git pull`` during
        a long pass does not change what its runs record."""
        if self._code is None:
            self._code = code_version()
        return self._code

    def _failed_state(self, pid: str, fid: str, reason: Optional[str], eligible,
                      stopped: Optional[bool] = None) -> None:
        """A field's state once a run of it ended failed with ``reason``.
        ``stopped``: whether the next pass trains it again, by default when
        it was interrupted."""
        stopped = reason == INTERRUPTED if stopped is None else stopped
        if self.records.active(pid, fid):
            self.records.set_state(pid, fid, READY, LAST_RUN_INTERRUPTED if stopped else LAST_RUN_FAILED, eligible)
        else:
            self.records.set_state(pid, fid, FAILED, TRAINING_INTERRUPTED if stopped
                                   else PREDICTS_NOTHING if reason == PREDICTS_NOTHING else TRAINING_FAILED, eligible)

    def _retries(self, pid: str, fid: str, run: dict) -> bool:
        """Whether a run a stopped pass ended trains again at the next pass:
        once, and not when the run before it was stopped on the same data too."""
        before = self.records.previous_run(pid, fid, run['id'])
        return not (before and before['status'] == 'failed' and before.get('reason') == INTERRUPTED
                    and before.get('digest') == run.get('digest'))

    def _plugin(self, name: str):
        """A plug-in of this process, given the client when it asks for it."""
        plugin = self.plugins.get(name)
        bind = getattr(plugin, 'bind_client', None)
        if bind:
            bind(self.client)
        return plugin

    # --- the pass ---------------------------------------------------------------

    @contextlib.contextmanager
    def _locked(self):
        """One pass at a time per home: two would train the same field at
        once, and one's retention would delete the other's candidate. A pass
        that finds the lock held waits up to ``lock_wait_hours`` for it, so that a
        Train now running when the nightly starts delays the nightly rather
        than skipping every project."""
        with open(self.home.path / 'train.lock', 'w') as lock:
            hours = settings.current().lock_wait_hours
            waited = 0.0
            while True:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if waited >= hours * 3600:
                        raise SystemExit(f'Another training pass is running on {self.home.path}, '
                                         f'and still was after {hours:g} hours.') from None
                    if not waited:
                        self.log(f'Another training pass is running on {self.home.path}: waiting for it.')
                    time.sleep(LOCK_POLL_S)
                    waited += LOCK_POLL_S
            yield

    def run(self, project_ids: Optional[List[str]] = None) -> None:
        with self._locked():
            # This pass's decisions, trainings and failed projects only, so
            # that its counts are its own. Recorded from the start, so that
            # a pass that cannot reach Plaid, or whose plug-in fails its
            # check, is a failed pass and not none.
            self.decisions, self._began, self._projects_failed = {}, [], 0
            pass_id = None if self.dry_run else self.records.begin_pass(self._pass_kind())
            ended = 'failed'
            try:
                self.code()
                self._check_server()
                for plugin in self.task_plugins.values():
                    preflight = getattr(plugin, 'preflight', None)
                    if preflight:
                        preflight()
                if not self.dry_run:
                    # Scratch, and runs, a killed pass left behind.
                    shutil.rmtree(self.home.path / 'work', ignore_errors=True)
                    self._end_interrupted()
                    # What a killed pass had decided to train and not begun: not
                    # a person's ask, so not a reason for serve to start a pass.
                    self.records.drop_waiting(r['id'] for r in self.records.waiting_runs() if not is_ask(r))
                self._run(project_ids)
                ended = 'failed' if self._projects_failed else 'finished'
            except KeyboardInterrupt:
                ended = 'stopped'
                raise
            finally:
                if pass_id is not None:
                    self.records.end_pass(pass_id, ended, sum(len(d) for d in self.decisions.values()),
                                          self._began, self._projects_failed)

    def _pass_kind(self) -> str:
        """How this pass was started, for the admin area: by serve for a
        Train now, by ``--now``, else nightly (``train`` by hand included)."""
        return 'asked' if self.asked_only else 'now' if self.force else 'nightly'

    # --- scoring the kept models again ------------------------------------------

    def rescore(self, project_ids: Optional[List[str]] = None) -> None:
        """Score each kept model of the plug-in (the one in use and the one
        before) again on its own recorded held-out documents or sentences, as
        they read today, store the scores and the report in place of the old
        ones, and publish each project's status. Nothing is trained, and no
        model changes use."""
        wanted = set(project_ids or [])
        with self._locked():
            self._check_server()
            for p in self.client.projects.list() or []:
                if (wanted and p['id'] not in wanted) or not is_igt(p.get('config')):
                    continue
                if not self.reach.covers(p):
                    self.log(self.reach.skipped(p))
                    continue
                try:
                    holder = self._served_by_another(p['id'])
                    if holder is not None:
                        self.log(f'{p.get("name")} ({p["id"]}): skipped, the model server of {holder} holds it.')
                        continue
                    self._rescore_project(p['id'])
                except Exception:  # noqa: BLE001 - one project's failure is not the others'
                    self.log(f'Project {p.get("name")} ({p["id"]}) failed:\n{traceback.format_exc()}')

    def _rescore_project(self, project_id: str) -> None:
        project = self.client.projects.get(project_id)
        shape = igt_shape(project)
        if shape is None:
            return
        units = self._pass_units(shape)
        kept = {u.id: [r for r in self.records.runs(project_id, u.id)
                       if r['status'] == 'trained' and r['plugin'] == self.task_plugins[u.task].name
                       and r.get('artifact_path') and not r.get('artifact_deleted')
                       and Path(r['artifact_path']).is_dir()]
                for u in units}
        if not any(kept.values()):
            names = ', '.join(p.name for p in self.task_plugins.values())
            self.log(f'{project.get("name")} ({project_id}): no kept {names} model.')
            return
        entry_types = project_entry_types(self.client, project)
        contexts = {u.id: (self._context(project, shape, u, entry_types), self.task_plugins[u.task]) for u in units}
        by_field, _, _, positions = self._examples(project, contexts, entry_types, {})
        try:
            for u in units:
                # The last unit's kept audio, never needed again.
                self._forget_scored()
                plugin = self.task_plugins[u.task]
                by_doc = by_field[u.id]

                # Every example as it reads today, whose ones a run trained on its baseline learns from.
                everything = [e for exs in by_doc.values() for e in exs]

                def held_out(recorded):
                    held = set(recorded.get('held_out_ids') or [])
                    if recorded.get('unit') == DOCUMENT:
                        return [e for d in sorted(by_doc) if d in held for e in by_doc[d]]
                    return [e for d in sorted(by_doc) for e in by_doc[d] if e['id'] in held]
                for run in kept[u.id]:
                    recorded = run.get('split') or {}
                    examples = held_out(recorded)
                    if not examples:
                        self.log(f'  {u.name} ({u.id}), run {run["id"]}: its held-out {TASKS[u.task].items} '
                                 'are gone. Kept as it was.')
                        continue
                    scores = dict(plugin.score(Path(run['artifact_path']), examples, self.log))
                    rows = scores.pop('sentences', None)
                    self._add_baseline(u.task, plugin.name, scores, train_side(everything, run), examples, rows)
                    if rows is not None:
                        document_of = {e['id']: d for d, exs in by_doc.items() for e in exs}
                        write_report(self.home.report_path(project_id, u.id, run['id']),
                                     _report(u.task, run['id'], rows, document_of, positions))
                    # Its held-out count as scored now, so that its entry agrees with its report.
                    self.records.update_run(run['id'], scores=scores,
                                            split={**recorded, 'held_out': len(examples)})
                    self.log(f'  {u.name} ({u.id}), run {run["id"]}: held-out {_score(u.task, scores)} '
                             f'on {len(examples)} {TASKS[u.task].items}.')
                # The model block shows the model in use over the held-out set of
                # the later candidate that lost to it (status.shown_run): score it
                # again there too, as that candidate's incumbent scores. Only
                # while that set reads as many sentences as the candidate's
                # record says: the block shows that count beside the score,
                # and both must be of one set.
                a = self.records.active(project_id, u.id)
                last = self.records.last_run(project_id, u.id, status='trained')
                if (a and last and last.get('decision') == planner.KEEP
                        and last.get('incumbent_run_id') == a.run_id
                        and last.get('incumbent_scores') and last['id'] != a.run_id):
                    inc = self.records.run(a.run_id)
                    examples = held_out(last.get('split') or {})
                    if len(examples) != (last.get('split') or {}).get('held_out'):
                        self.log(f'  {u.name} ({u.id}): the test set it was last compared on changed since. '
                                 'That comparison is kept as it was.')
                    elif examples and inc and inc.get('plugin') == plugin.name and not inc.get('artifact_deleted'):
                        scores = dict(plugin.score(Path(inc['artifact_path']), examples, self.log))
                        rows = scores.pop('sentences', None)
                        self._add_baseline(u.task, plugin.name, scores, train_side(everything, inc), examples,
                                           rows)
                        self.records.update_run(last['id'], incumbent_scores=scores)
        finally:
            self._forget_scored()
        self._publish(project, shape)

    def _amend_recipe(self, run_id: str, plugin, artifact: Path) -> None:
        """Put in the recipe what the plug-in says its training used
        (``trained_recipe``), in place of the rows of the same keys."""
        trained = getattr(plugin, 'trained_recipe', None)
        recipe = self.records.recipe(run_id)
        if not trained or recipe is None:
            return
        try:
            new = {(g, k): plain(v) for g, k, v in trained(artifact)}
            rows = [(g, k, new.pop((g, k), v)) for g, k, v in recipe]
            self.records.set_recipe(run_id, rows + [(g, k, v) for (g, k), v in new.items()])
        except Exception:  # noqa: BLE001 - a recipe is a record, never a reason to fail
            self.log(f'  The recipe of run {run_id} keeps the counts from before the training:\n'
                     f'{traceback.format_exc()}')

    def _forget_scored(self) -> None:
        """Every plug-in drops what its last ``score`` kept for the next one."""
        for plugin in self.plugins.made():
            forget = getattr(plugin, 'forget_scored', None)
            if forget:
                forget()

    def _pass_units(self, shape: IgtShape) -> List[Unit]:
        """The units this pass trains: each of a task this pass has a plug-in for."""
        return project_units(shape, self.task_plugins)

    def _context(self, project, shape, unit: Unit, entry_types) -> FieldContext:
        return FieldContext(self.client, project, shape, unit.id, unit.name,
                            shape.translation.name if shape.translation else None, entry_types,
                            language=unit.language if unit.task == TRANSLATION else None)

    def _check_server(self) -> None:
        """A home folder serves one Plaid server, the one its first pass
        named: a pass against another would prune every project of the
        first as gone."""
        url = getattr(self.client, 'base_url', None)
        if not url:
            return
        url = url.rstrip('/')
        bound = self.home.path / 'server'
        if bound.exists():
            was = bound.read_text(encoding='utf-8').strip()
            if was != url:
                raise SystemExit(f'{self.home.path} holds the models of {was}, not {url}. '
                                 'Give this server a --home of its own.')
        elif not self.dry_run:
            bound.write_text(url + '\n', encoding='utf-8')

    def _run(self, project_ids: Optional[List[str]]) -> None:
        wanted = set(project_ids or [])
        listed = self.client.projects.list() or []
        for p in listed:
            if wanted and p['id'] not in wanted:
                continue
            if not is_igt(p.get('config')):
                continue
            if not self.reach.covers(p):
                self.log(self.reach.skipped(p))
                continue
            try:
                holder = self._served_by_another(p['id'])
                if holder is not None:
                    self.log(f'{p.get("name")} ({p["id"]}): skipped, the model server of {holder} holds it.')
                    continue
                self.project_pass(p['id'])
            except Exception:  # noqa: BLE001 - one project's failure is not the others'
                self._projects_failed += 1
                self.log(f'Project {p.get("name")} ({p["id"]}) failed:\n{traceback.format_exc()}')
        # Only a whole listing says a project is gone: never one narrowed by
        # --project, and a listing that failed raised before this. Only an
        # admin's lists every project. A maintainer's pass deletes nothing, so
        # a project they no longer maintain keeps its models and is skipped.
        if not wanted and self.reach.admin:
            self._prune_projects({p['id'] for p in listed})

    def _served_by_another(self, project_id: str) -> Optional[str]:
        return served_by_another(self.client, project_id)

    def _end_interrupted(self) -> None:
        """End as failed the runs a killed pass left ``training``, with
        their fields' states, and delete any model folder they moved in.
        Their reason is ``INTERRUPTED``: a stopped pass is no failure of the
        data, so the next pass that reaches the field trains it again, once
        (``_retries``), and its state says so (``last-run-interrupted``,
        ``training-interrupted``). Stopped a second time on the same data, it
        waits as a failed run does, so a training that kills the pass does
        not end every pass before the projects after it.

        The pass holds ``train.lock``, so a run still ``training`` here is one
        whose pass died: killed, or the machine stopped. Each project with
        one has its status published again at once, so that its page says
        the training was interrupted before this pass reaches it, or when it
        never does (``--project``, training off since)."""
        touched = {}
        for run in self.records.interrupted_runs():
            pid, fid = run['project_id'], run['field_id']
            touched.setdefault(pid, []).append(run['id'])
            self.log(f'Run {run["id"]} of field {fid} was interrupted: marked failed.')
            self.records.update_run(run['id'], status='failed', finished_at=now_iso(), reason=INTERRUPTED,
                                    artifact_deleted=1)
            shutil.rmtree(self.home.model_dir(pid, fid, run['id']), ignore_errors=True)
            state = (self.records.states(pid).get(fid) or {}).get('state')
            if state == TRAINING:
                self._failed_state(pid, fid, INTERRUPTED, run.get('eligible'),
                                   stopped=self._retries(pid, fid, {**run, 'status': 'failed'}))
        for pid, run_ids in touched.items():
            try:
                # Another account's model server owns that project's status
                # and notices: this home's records only are ended.
                holder = self._served_by_another(pid)
                if holder is not None:
                    self.log(f'Project {pid}: not published, the model server of {holder} holds it.')
                    continue
                project = self.client.projects.get(pid)
                shape = igt_shape(project)
                if shape is not None:
                    self._publish(project, shape)
            except Exception:  # noqa: BLE001 - a project gone or unreadable is the pass's to find
                self.log(f'Project {pid}: its status could not be published:\n{traceback.format_exc()}')
                continue
            if shape is None:
                continue
            # Each notifies as a failure, when its unit is still one of the project's.
            try:
                units = {u.id: u for u in project_units(shape, ALL_TASKS)}
                ended = [(units[r['field_id']], r) for r in map(self.records.run, run_ids)
                         if r and r['field_id'] in units]
            except Exception as e:  # noqa: BLE001 - a notice is never a reason to fail a pass
                self.log(f'Project {pid}: no notice of its interrupted runs: {notices.one_line(e)}')
                continue
            for u, run in ended:
                self._notify(project, u, run['id'], notices.FAILED, reason=run['reason'])

    def _prune_projects(self, listed: set) -> None:
        """Delete what the home folder holds of projects an admin's listing no
        longer has (a project delete is a true delete): example cache, model
        and work folders, and the records closed."""
        gone = (set(self.records.project_ids()) | self.home.known_project_dirs()) - listed
        if not gone:
            return
        if self.dry_run:
            self.log(f'Would delete what is kept of {len(gone)} project(s) no longer on the server.')
            return
        for pid in sorted(gone):
            for run in self.records.runs(pid):
                shutil.rmtree(self.home.work_dir(run['id']), ignore_errors=True)
            shutil.rmtree(self.home.cache_dir(pid), ignore_errors=True)
            shutil.rmtree(self.home.project_models_dir(pid), ignore_errors=True)
            shutil.rmtree(self.home.reports_dir(pid), ignore_errors=True)
            self.records.close(pid)
            self.log(f'Project {pid} is no longer on the server: its cache, models and records are closed.')

    def project_pass(self, project_id: str) -> None:
        project = self.client.projects.get(project_id)
        label = f'{project.get("name")} ({project_id})'
        shape = igt_shape(project)
        if shape is None:
            self.log(f'{label}: no IGT word, morpheme and sentence layers. Skipped.')
            return
        self._forget_gone_fields(project_id, shape)
        on = enabled_fields(project.get('config'))
        # A tag field switched off costs nothing: no context, no examples.
        units = [u for u in self._pass_units(shape) if u.task != TAG or u.id in on]
        if not self.dry_run:
            # Every unit the status shows, those of a task this pass does not train too.
            for u in self._shown_units(shape, project_id):
                if u.id not in on:
                    self.records.set_state(project_id, u.id, OFF)
        live = [u for u in units if u.id in on]
        # Trainings asked for (Train now, by serve) on this project: a unit
        # asked for trains as Train now would, and an ask on a unit that is
        # off is dropped here. An ask of a task this pass does not train
        # stays, for a pass that does (serve's).
        asked = {r['field_id']: r for r in self.records.waiting_runs(project_id) if is_ask(r)}
        if not self.dry_run:
            self.records.drop_waiting(r['id'] for fid, r in asked.items() if fid not in on)
        if not live:
            self.log(f'{label}: no field has trained models on.' if units else f'{label}: nothing to train.')
            self._publish(project, shape)
            return
        entry_types = project_entry_types(self.client, project)
        contexts = {u.id: (self._context(project, shape, u, entry_types), self.task_plugins[u.task]) for u in units}
        # The split is the project's data's alone: decided over every
        # eligible unit's checked sentences, whatever plug-ins this process
        # has and whatever fields are switched on.
        every = {u.id: (self._context(project, shape, u, entry_types), u.task)
                 for u in project_units(shape, SPLIT_TASKS)}
        by_field, versions, checked, positions = self._examples(project, contexts, entry_types, every)
        overrides = read_overrides(project.get('config'))
        documents = sorted(d for d, by_unit in checked.items() if any(by_unit.values()))
        # Every field, a tag field's too, is split by the project's rule over
        # the same documents, so every field has the same unit, and by
        # document the same held-out documents.
        sentences = {uid: {d: checked[d][uid] for d in checked} for uid in every}
        splits = {u.id: split(by_field[u.id], overrides, documents) for u in units}
        if not self.dry_run:
            self._record_split(project_id, documents, overrides, by_field, splits, sentences)
        self.decisions[project_id] = {}
        # Every unit is decided first, and each that trains waits its turn
        # as a ``waiting`` run, so the page shows the later ones waiting.
        planned = []
        try:
            for u in live:
                ask = asked.get(u.id)
                if self.asked_only and ask is None:
                    continue
                # An ask trains as Train now would, unless the unit has run
                # since it was made (an older pass reached it first): it is
                # then decided as any pass decides, so it trains once.
                last = self.records.last_run(project_id, u.id) if ask else None
                fresh = ask is not None and not (last and last['started_at'] > ask['started_at'])
                plan = self._unit_pass(project, shape, u, contexts[u.id], by_field[u.id], versions, splits[u.id],
                                       force=self.force or fresh)
                if plan is None:
                    if ask and not self.dry_run:
                        self.records.drop_waiting([ask['id']])
                    continue
                planned.append((u, plan, self._wait(project_id, u, contexts[u.id][1], plan, ask)))
            for u, plan, run_id in planned:
                try:
                    self.train_unit(project, shape, u, contexts[u.id], by_field[u.id], splits[u.id], *plan,
                                    overrides=overrides, positions=positions, run_id=run_id)
                finally:
                    self._forget_scored()
        finally:
            # A pass stopped on an error leaves nothing of its own waiting.
            # What a person asked for stays, for the next pass.
            if not self.dry_run:
                mine = {r['id'] for r in asked.values()}
                self.records.drop_waiting(run_id for _u, _p, run_id in planned if run_id not in mine)
        self._publish(project, shape)

    def _wait(self, project_id: str, u: Unit, plugin, plan: tuple, ask: Optional[dict]) -> str:
        """The ``waiting`` run of a unit this pass will train: the one asked
        for, or a new one. Its ``asked_at`` is when it was asked for."""
        eligible, digest, used, active_run, trigger = plan
        asked_at = ask['started_at'] if ask else now_iso()
        # Who asked, where the ask says it.
        said = {k: v for k, v in (ask.get('snapshot') or {}).items() if k in ASKER_KEYS} if ask else {}
        fields = dict(field_name=u.name, plugin=plugin.name, plugin_version=plugin.version, eligible=eligible,
                      digest=digest, snapshot={'trigger': trigger, 'asked_at': asked_at, 'asked': ask is not None,
                                               **said})
        if ask:
            self.records.update_run(ask['id'], **fields)
            return ask['id']
        return self.records.add_run(project_id=project_id, field_id=u.id, status=WAITING, started_at=asked_at,
                                    **fields)

    def _record_split(self, project_id, documents, overrides, by_field, splits, sentences) -> None:
        """Keep the project's split, each field's unit and held-out set, and
        each document's facts, as of this pass, for the status and the
        server's documents request. ``sentences`` is every eligible field's
        checked sentences per document. A document's side is its override,
        else its side by the hash when the project is split by document,
        else ``sentence``. The held-out documents recorded are the ones on
        the held-out side. A document only a tag field has examples in takes
        no part in the unit: by document it is on the train side unless its
        override says otherwise."""
        unit, held_docs = project_split(documents, overrides)
        held_set = set(held_docs)
        units = {**dict.fromkeys(sentences, unit), **dict.fromkeys(splits, unit)}
        held_sentences = {fid: {e['id'] for e in sp.held_out} for fid, sp in splits.items()}
        tag_only = sorted({d for fid in splits if fid not in sentences
                           for d, exs in by_field[fid].items() if exs} - set(documents))
        facts = {}
        for d in list(documents) + tag_only:
            override = overrides.get(d)
            if override:
                side = override
            elif unit == DOCUMENT:
                side = HELD_OUT if d in held_set else TRAIN
            else:
                side = SENTENCE
            facts[d] = {
                'eligibleSentences': {fid: len(by_doc.get(d) or []) for fid, by_doc in by_field.items()},
                'heldOutSentences': {fid: sum(1 for e in by_field[fid].get(d) or [] if e['id'] in held_sentences[fid])
                                     for fid in by_field},
                'side': side, 'override': override}
        # A tag-only document keeps its side in the facts, out of the project's held-out list.
        self.records.set_project_split(project_id, unit, [d for d in documents if facts[d]['side'] == HELD_OUT],
                                       facts)
        self.records.set_field_splits(project_id, {
            fid: (u, splits[fid].held_out_ids if fid in splits else None) for fid, u in units.items()})

    def _forget_gone_fields(self, project_id: str, shape: IgtShape) -> None:
        """Close the units of a project read whole whose field is gone or
        lost its role (a gloss field, the one translation field, the
        time-alignment layer, or a tag field), or whose field is now of
        another task than its runs' plug-ins (a gloss field whose Lexicon
        field lost the gloss role is a tag field), or that is a tag field on
        a server that trains no tagging and holds no tag model, and delete
        their model folders."""
        # Every translation-role field counts, however many: two of them stop
        # training and serving, never delete what was trained.
        kinds = {**{f.id: TAG for f in shape.tag_fields}, **{f.id: GLOSS for f in shape.gloss_fields},
                 **dict.fromkeys(shape.translation_field_ids, TRANSLATION)}
        if shape.speech is not None:
            kinds[shape.speech.id] = SPEECH
        classes = registry()

        def gone(fid):
            if fid not in kinds:
                return True
            tasks = [task_of(classes[r['plugin']]) for r in self.records.runs(project_id, fid)
                     if not r.get('closed_at') and r.get('plugin') in classes]
            if any(t != kinds[fid] for t in tasks):
                return True
            # A tag field is a unit only on a server that trains tagging, or
            # while it holds a tag model: otherwise this change is inert.
            return kinds[fid] == TAG and TAG not in self.task_plugins and not tasks
        folder = self.home.project_models_dir(project_id)
        on_disk = ({p.name for p in folder.iterdir() if p.is_dir() and not p.is_symlink() and is_safe_id(p.name)}
                   if folder.is_dir() else set())
        for fid in sorted(f for f in set(self.records.field_ids(project_id)) | on_disk if gone(f)):
            if self.dry_run:
                self.log(f'Layer {fid} is no longer a gloss, translation, time-alignment or tag layer of project '
                         f'{project_id}: would be closed.')
                continue
            self.log(f'Layer {fid} is no longer a gloss, translation, time-alignment or tag layer of project '
                     f'{project_id}: its models are deleted.')
            shutil.rmtree(self.home.field_models_dir(project_id, fid), ignore_errors=True)
            shutil.rmtree(self.home.reports_dir(project_id, fid), ignore_errors=True)
            self.records.close(project_id, fid)

    def _examples(self, project, contexts, entry_types, every):
        """``contexts`` is {unit id: (FieldContext, plug-in)}, the units this
        pass trains, and ``every`` {unit id: (FieldContext, task)}, every
        eligible unit, whose checked sentences decide the split.
        -> ({unit id: {document id: [example]}}, {document id: version},
        {document id: {unit id: [checked sentence id]}}, {sentence id: its
        number in its document})."""
        pid = project['id']
        plugins = []
        for _ctx, plugin in contexts.values():
            if plugin not in plugins:
                plugins.append(plugin)
        fingerprint = structure_fingerprint(project, entry_types, plugins)
        shape = igt_shape(project)
        cache = ExampleCache(self.home.cache_dir(pid))
        field_ids = list(contexts)
        docs = self.client.projects.list_documents(pid) or []
        by_field: Dict[str, Dict[str, list]] = {f: {} for f in field_ids}
        checked: Dict[str, Dict[str, list]] = {}
        positions: Dict[str, int] = {}
        versions = {}
        fetched = 0
        for d in docs:
            versions[d['id']] = d.get('version')
            got = cache.get(d['id'], d.get('version'), fingerprint, field_ids + [CHECKED, POSITIONS])
            if got is not None and not set(every) <= set(got[CHECKED]):
                got = None
            if got is None:
                doc = self.client.documents.get(d['id'], include_body=True)
                got = {}
                failed = False
                for fid, (ctx, plugin) in contexts.items():
                    try:
                        got[fid] = plugin.examples(doc, ctx)
                        if task_of(plugin) == SPEECH:
                            got[fid] = with_sentences(got[fid], doc, ctx)
                    except ValueError as e:  # a Refusal: the document lacks the field or a layer
                        self.log(f'Document {d.get("name") or d["id"]}: {e}')
                        got[fid] = []
                    except Exception:  # noqa: BLE001 - one tag field's failure is not the pass's
                        if task_of(plugin) != TAG:
                            raise
                        self.log(f'Document {d.get("name") or d["id"]}: the examples of tag field {fid} failed:\n'
                                 f'{traceback.format_exc()}')
                        got[fid] = []
                        failed = True
                got[CHECKED] = {uid: checked_sentence_ids(doc, ctx, task) for uid, (ctx, task) in every.items()}
                got[POSITIONS] = sentence_positions(doc, shape)
                # A failed read is tried again at the next pass, never kept.
                if not self.dry_run and not failed:
                    cache.put(d['id'], d.get('version'), fingerprint, got)
                fetched += 1
            for fid in field_ids:
                by_field[fid][d['id']] = got.get(fid) or []
            checked[d['id']] = {uid: got[CHECKED].get(uid) or [] for uid in every}
            positions.update(got[POSITIONS])
        if not self.dry_run:
            cache.keep_only(versions)
        self.log(f'{project.get("name")} ({pid}): {len(docs)} documents, {fetched} read again.')
        return by_field, versions, checked, positions

    def _active(self, project_id: str, field_id: str):
        """-> (planner.Active of the field's model in use, its run), or
        (None, None). Nothing is loaded: whether a model still loads on its
        base model shows only when a training scores it."""
        a = self.records.active(project_id, field_id)
        run = self.records.run(a.run_id) if a else None
        if not run:
            return None, None
        # The data the model in use was last compared on: its own run's, or
        # a later candidate's that lost to it. Otherwise a candidate that
        # lost on growth or a new held-out set would be trained again every
        # night on the same data.
        basis = compared_on(self.records, project_id, field_id, run)
        snapshot = basis.get('snapshot') or {}
        # The language is the model in use's own: a model trained for another
        # language trains again, whatever a later candidate was trained for.
        # Its code is the basis's: a candidate trained under a new code for
        # the same language that lost to it is not trained again.
        seen = run.get('trained_on') or {}
        # The method of each candidate that lost to it on the basis's count:
        # not tried again until growth.
        lost = frozenset((r['plugin'], (r.get('snapshot') or {}).get('training_version'))
                         for r in self.records.runs(project_id, field_id)
                         if r.get('decision_reason') == planner.NOT_BETTER and r.get('incumbent_run_id') == run['id']
                         and r.get('eligible') == basis.get('eligible'))
        own = run.get('snapshot') or {}
        return Active(run['plugin'], basis.get('eligible') or 0, own.get('training_version'),
                      own.get('language'), snapshot.get('language_code'),
                      frozenset(seen.get('documents') or ()), frozenset(seen.get('sentences') or ()),
                      lost, files_gone(run)), run

    @staticmethod
    def _language_problem(u: Unit, plugin) -> Optional[str]:
        """Why a translation unit cannot train for its field's language, as
        the plug-in says it, or None."""
        if u.task != TRANSLATION:
            return None
        return language_problem(plugin, u.language)

    def _unit_pass(self, project, shape, u: Unit, context, by_doc, versions, sp: Split,
                   force: Optional[bool] = None) -> Optional[tuple]:
        """Decide a unit, and record what that decides unless it trains.
        Returns ``(eligible, digest, used, active run, trigger)`` for a unit
        to train (``train_unit``'s), else None."""
        ctx, plugin = context
        force = self.force if force is None else force
        pid = project['id']
        examples = [e for exs in by_doc.values() for e in exs]
        eligible = len(examples)
        active, active_run = self._active(pid, u.id)
        used = {d: versions.get(d) for d, exs in by_doc.items() if exs}
        language = u.language if u.task == TRANSLATION else None
        digest = data_digest(u.id, plugin.name, plugin.version, used, sp.unit, sp.held_out_ids, language)
        last = self.records.last_run(pid, u.id)
        failed = last is not None and last['status'] == 'failed'
        # A run a stopped pass ended never failed on its data: it trains again, for its own reason.
        # Once: a second interruption on the same data waits like a failure,
        # so a training that kills the pass does not end every pass.
        interrupted = failed and last.get('reason') == INTERRUPTED and self._retries(pid, u.id, last)
        failed_digest = last['digest'] if failed and not interrupted and not self.retry_failed else None
        # A training that could not score the model in use kept it, and its
        # field trains again at the next pass, for that training's own
        # reason (a Train now's too), where that pass's candidate goes in
        # (``_score_incumbent``).
        unscored = (not failed and last is not None and last.get('decision') == planner.KEEP
                    and last.get('decision_reason') == planner.INCUMBENT_UNSCORED
                    and active_run is not None and last.get('incumbent_run_id') == active_run['id'])
        retry = ((last.get('snapshot') or {}).get('trigger') or planner.ASKED) if interrupted or unscored else None
        problem = self._language_problem(u, plugin)
        if problem:
            # Before any count: a translation field with no language has
            # nothing to train, whatever its data.
            decision = planner.Decision(planner.NOT_ENOUGH_DATA, problem)
        else:
            decision = planner.plan(eligible, sp, plugin.name, active, failed_digest, digest, force=force,
                                    training_version=getattr(plugin, 'training_version', None),
                                    language=language, task=u.task,
                                    language_code=language_code(plugin, language),
                                    same_language=lambda a, b: same_language(plugin, a, b), retry=retry)
            can_train = getattr(plugin, 'can_train', None)
            if decision.action == planner.TRAIN and can_train and not can_train(list(sp.train)):
                decision = planner.Decision(planner.NOT_ENOUGH_DATA, planner.NOTHING_TO_SCORE)
        self.decisions[pid][u.id] = decision
        self.log(f'  {u.name} ({u.id}, {u.task}): {eligible} eligible {TASKS[u.task].items}, split by {sp.unit} '
                 f'({len(sp.train)} train, {len(sp.held_out)} held out): {decision.action}, {decision.reason}.')
        if self.dry_run:
            return None
        if decision.action == planner.NOT_ENOUGH_DATA:
            if active is None:
                if self.records.set_state(pid, u.id, NOT_ENOUGH_DATA, decision.reason, eligible):
                    self.records.add_run(project_id=pid, field_id=u.id, field_name=u.name, plugin=plugin.name,
                                         plugin_version=plugin.version, status=NOT_ENOUGH_DATA,
                                         reason=decision.reason, finished_at=now_iso(), eligible=eligible,
                                         digest=digest, split=sp.manifest(),
                                         snapshot={'documents': used, 'counts': {'eligible': eligible},
                                                   'code': self.code()[0]})
            else:
                self.records.set_state(pid, u.id, READY, decision.reason, eligible)
            return None
        if decision.action == planner.SKIP:
            if decision.reason == planner.FAILED_ON_THIS_DATA:
                self.log('    Its last run failed on this data: pass --retry-failed to try it again.')
                self._failed_state(pid, u.id, last.get('reason'), eligible, stopped=False)
            elif active is not None:
                prior = self.records.states(pid).get(u.id) or {}
                keep_reason = prior.get('reason') if prior.get('state') == READY else None
                self.records.set_state(pid, u.id, READY, keep_reason, eligible)
            return None
        return eligible, digest, used, active_run, decision.reason

    # --- one training run ---------------------------------------------------------

    def train_unit(self, project, shape, u: Unit, context, by_doc, sp: Split, eligible: int,
                   digest: str, used: dict, active_run: Optional[dict], trigger: Optional[str] = None,
                   overrides: Optional[dict] = None, positions: Optional[Dict[str, int]] = None,
                   run_id: Optional[str] = None) -> str:
        """Train one unit. ``run_id`` is its ``waiting`` run, which becomes
        the training's, started now."""
        ctx, plugin = context
        pid = project['id']
        task = TASKS[u.task]
        language = u.language if u.task == TRANSLATION else None
        snapshot = {'documents': used, 'trigger': trigger, 'code': self.code()[0],
                    'training_version': getattr(plugin, 'training_version', None),
                    'counts': {'eligible': eligible, 'train': len(sp.train), 'held_out': len(sp.held_out)}}
        if language is not None:
            snapshot['language'] = language
            code = language_code(plugin, language)
            if code is not None:
                snapshot['language_code'] = code
        fields = dict(field_name=u.name, plugin=plugin.name, plugin_version=plugin.version, status=TRAINING,
                      eligible=eligible, digest=digest, split=sp.manifest(), snapshot=snapshot,
                      trained_on=trained_on(sp, by_doc), incumbent_run_id=active_run['id'] if active_run else None)
        if run_id is None:
            run_id = self.records.add_run(project_id=pid, field_id=u.id, **fields)
        else:
            waited = self.records.run(run_id) or {}
            before = waited.get('snapshot') or {}
            snapshot['asked_at'] = before.get('asked_at') or waited.get('started_at')
            # Whether a person asked for it, and who, for "Started by".
            snapshot['asked'] = before.get('asked') is True
            snapshot.update({k: before[k] for k in ASKER_KEYS if before.get(k)})
            self.records.update_run(run_id, started_at=now_iso(), **fields)
        self._began.append(run_id)
        self.records.set_state(pid, u.id, TRAINING, None, eligible)
        try:
            self._publish(project, shape)
        except Exception as e:  # noqa: BLE001 - published again when the run ends, never a reason to strand it
            self.log(f'  The status saying run {run_id} started could not be published: {notices.one_line(e)}')
        work = self.home.work_dir(run_id)
        final = self.home.model_dir(pid, u.id, run_id)
        # The notice of how it ended: (kind, its keyword arguments).
        ended = None
        try:
            try:
                self.records.set_recipe(run_id, training_recipe(
                    plugin=plugin, trigger=trigger, digest=digest, split=sp, eligible=eligible,
                    overrides=overrides or {}, train_examples=sp.train, task=u.task, language=language,
                    code=self.code()))
            except Exception:  # noqa: BLE001 - a recipe is a record, never a reason to fail
                self.log(f'  No recipe recorded for run {run_id}:\n{traceback.format_exc()}')
            self.log(f'  Training {plugin.name} on {len(sp.train)} {task.items} (run {run_id})...')
            made = plugin.train(list(sp.train), work, ctx, self.log)
            final.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(made), str(final))
            self.records.update_run(run_id, artifact_path=str(final))
            self._amend_recipe(run_id, plugin, final)
            scores = dict(plugin.score(final, list(sp.held_out), self.log))
            free_memory()
            if predicts_nothing(u.task, scores):
                raise PredictsNothing(f'The model proposed nothing for any of {scores[task.count]} held-out items.')
            if scores.get(task.metric) is None:
                raise NotScored()
            rows = scores.pop('sentences', None)
            self._add_baseline(u.task, plugin.name, scores, sp.train, sp.held_out, rows)
            if rows is not None:
                document_of = {e['id']: d for d, exs in by_doc.items() for e in exs}
                write_report(self.home.report_path(pid, u.id, run_id),
                             _report(u.task, run_id, rows, document_of, positions))
            # A model in use trained for another language is no comparison:
            # its scores are for another language, and the candidate goes in.
            # One of another plug-in or training version is compared like any other.
            if (u.task == TRANSLATION and active_run is not None and not same_language(
                    plugin, (active_run.get('snapshot') or {}).get('language'), language)):
                inc_scores, no_comparison = None, planner.LANGUAGE_CHANGED
            else:
                inc_scores, no_comparison = self._score_incumbent(active_run, sp, plugin, task.metric)
            choice = planner.choose(scores[task.metric], (inc_scores or {}).get(task.metric), no_comparison,
                                    task.higher_is_better)
            # Recorded before the switch: a pass killed between the two
            # leaves the old model in use, never a model in use still `training`.
            self.records.update_run(run_id, status='trained', finished_at=now_iso(), scores=scores,
                                    incumbent_scores=inc_scores, decision=choice.action,
                                    decision_reason=choice.reason)
            if choice.action == planner.PROMOTE:
                self.records.promote(pid, u.id, run_id)
                kind = notices.NEW_MODEL if active_run else notices.FIRST_MODEL
            else:
                kind = notices.NOT_BETTER
            ended = (kind, {'scores': scores, 'previous_scores': inc_scores, 'test_sentences': len(sp.held_out)})
            self.log(f'  Held-out {_score(u.task, scores)}, incumbent {_score(u.task, inc_scores)}: '
                     f'{choice.action} ({choice.reason}).')
            # A model kept out after a comparison it lost, or one that never
            # happened (``incumbent-could-not-be-scored``): the page says which.
            self.records.set_state(pid, u.id, READY, None if choice.action == planner.PROMOTE
                                   else planner.KEEP if choice.reason == planner.NOT_BETTER else choice.reason,
                                   eligible)
        except (Exception, SystemExit) as e:  # noqa: BLE001 - recorded, and the model in use stays
            # SystemExit too: CWoMP's training steps say a failed script so.
            self.log(f'  Training failed:\n{traceback.format_exc()}')
            reason = (PREDICTS_NOTHING if isinstance(e, PredictsNothing) else NOT_SCORED if isinstance(e, NotScored)
                      else failure_reason(e))
            self.records.update_run(run_id, status='failed', finished_at=now_iso(), reason=reason)
            ended = (notices.FAILED, {'reason': reason})
            self._failed_state(pid, u.id, reason, eligible)
        finally:
            shutil.rmtree(work, ignore_errors=True)
            self._retain(pid, u.id)
        self._publish(project, shape)
        if ended:
            self._notify(project, u, run_id, ended[0], **ended[1])
        return run_id

    def _notify(self, project: dict, u: Unit, run_id: str, kind: str, **kw) -> None:
        """Post the notice of a training that ended to the project's
        maintainers: one per training, and a failure only when the unit's
        previous training did not fail with the same code. Never raises."""
        if not self.notify or self.dry_run:
            return
        try:
            pid = project['id']
            if kind == notices.FAILED and notices.repeats_failure(
                    kw.get('reason'), self.records.previous_run(pid, u.id, run_id)):
                self.log('  Its previous training failed the same way: no notice.')
                return
            args = notices.notice(kind, project_id=pid, task=u.task, unit_id=u.id, field=u.name, run_id=run_id,
                                  level=u.level if u.task == TAG else None, **kw)
        except Exception as e:  # noqa: BLE001 - a notice is never a reason to fail a pass
            self.log(f'  No notice for run {run_id}: {notices.one_line(e)}')
            return
        if notices.post(self.client, pid, args, self.log):
            self.log(f'  Notified the maintainers: {args["title"]}.')

    def _score_incumbent(self, active_run: Optional[dict], sp: Split, plugin, metric: str):
        """-> (the model in use's scores on today's held-out set or None, why
        the two cannot be compared or None: a ``planner.choose`` reason). A
        model in use of the candidate's method whose scoring fails, or gives
        no main score, has no scores and no reason: it stays in use. The
        second time in a row, against the same model in use, it reads as a
        model that cannot load, and the candidate goes in."""
        if not active_run:
            return None, planner.FIRST_MODEL
        seen = active_run.get('trained_on') or {}
        if planner.saw_held_out(seen.get('documents') or (), seen.get('sentences') or (), sp):
            return None, planner.INCUMBENT_SAW_HELD_OUT
        if files_gone(active_run):
            return None, planner.INCUMBENT_CANNOT_LOAD
        other_method = (active_run.get('plugin'), (active_run.get('snapshot') or {}).get('training_version')) \
            != (plugin.name, getattr(plugin, 'training_version', None))
        try:
            scores = dict(self._plugin(active_run['plugin']).score(
                Path(active_run['artifact_path']), list(sp.held_out), self.log))
            rows = scores.pop('sentences', None)
            # The examples are the new training's plug-in's: its reader reads them.
            self._add_baseline(task_of(plugin), plugin.name, scores, train_side(sp.train, active_run),
                               sp.held_out, rows)
        except OtherBase:
            self.log('  The model in use no longer loads on the base model here.')
            return None, planner.INCUMBENT_CANNOT_LOAD
        except Exception:  # noqa: BLE001 - an incumbent that cannot be scored is no comparison
            self.log(f'  The model in use could not be scored:\n{traceback.format_exc()}')
            scores = None
        finally:
            free_memory()
        if (scores or {}).get(metric) is None:
            if other_method:
                return None, planner.OTHER_METHOD_UNSCORED
            # The second training in a row that cannot score this model: it is
            # read as a model that cannot load, so the field stops training
            # at every pass.
            last = self.records.last_run(active_run['project_id'], active_run['field_id'], status='trained')
            if (last and last.get('decision_reason') == planner.INCUMBENT_UNSCORED
                    and last.get('incumbent_run_id') == active_run['id']):
                self.log('  The model in use could not be scored at the training before either.')
                return None, planner.INCUMBENT_CANNOT_LOAD
        return scores, None

    def _add_baseline(self, task: str, plugin_name: str, scores: dict, train: List[dict],
                      held_out: List[dict], rows: Optional[List[dict]]) -> None:
        """Add to a word-analysis model's ``scores`` the baseline's
        (``plaid_models.baseline``), learned from ``train``, the sentences
        the model trained on, and tested on ``held_out``, the ones it was
        scored on. A tag model's likewise. Other tasks get none. Never raises."""
        if task not in (GLOSS, TAG):
            return
        try:
            scores.update(baseline_scores(plugin_name, train, held_out, rows))
        except Exception:  # noqa: BLE001 - a baseline is a figure, never a reason to fail
            self.log(f'  No baseline:\n{traceback.format_exc()}')

    def _retain(self, project_id: str, field_id: str) -> None:
        """Delete the model folders of a field but the one in use and the
        ``other_models_kept`` most recently in use before it, and the reports
        of runs its history no longer shows, but the kept models' (the page
        opens the report of ``model.runId`` too, which may be older than the
        history shown)."""
        s = settings.current()
        a = self.records.active(project_id, field_id)
        kept = ({a.run_id, *self.records.kept_models(project_id, field_id, s.other_models_kept)} if a else set())
        shown = {r['id'] for r in self.records.history(project_id, field_id, s.history_length)} | kept
        self.records.delete_recipes(self.records.recipe_ids(project_id, field_id) - shown)
        folder = self.home.reports_dir(project_id, field_id)
        if folder.is_dir():
            for p in folder.glob('*.json'):
                if p.stem not in shown:
                    p.unlink(missing_ok=True)
        runs = {r['id']: r for r in self.records.runs(project_id, field_id)
                if r.get('artifact_path') and not r.get('artifact_deleted')}
        for run_id in planner.artifacts_to_delete(runs, kept):
            shutil.rmtree(runs[run_id]['artifact_path'], ignore_errors=True)
            self.records.update_run(run_id, artifact_deleted=1)

    def _shown_units(self, shape: IgtShape, project_id: str) -> List[Unit]:
        return shown_units(shape, self.records, project_id, TRANSLATION in self.task_plugins,
                           SPEECH in self.task_plugins, TAG in self.task_plugins)

    def _publish(self, project: dict, shape: IgtShape) -> None:
        if self.dry_run:
            return
        units = self._shown_units(shape, project['id'])
        # Each unit says what its plug-in says of its model. A unit of a task
        # this pass does not train keeps what the last pass that did wrote.
        abouts = published_abouts(project)
        for u in units:
            plugin = self.task_plugins.get(u.task)
            about = getattr(plugin, 'about', None)
            if about:
                # A language the base model has not seen, named so the page says so.
                abouts[u.id] = ({**about, 'newLanguage': u.language}
                                if u.task == TRANSLATION and new_language(plugin, u.language) else about)
        status = units_status(self.home, project['id'], units, abouts, enabled_fields(project.get('config')),
                              self.plugins)
        if publish(self.client, project, status, checked_at=now_iso()):
            self.log(f'  Published the status of {len(units)} unit(s).')


def served_by_another(client, project_id: str) -> Optional[str]:
    """The name of the account that holds the project's control service
    when it is not the client's, else None. That account's model server
    owns the project's status and answers its Models page, so nothing of
    this home is written there. Core says whether the claim is the caller's,
    online or not, so a server of this account briefly down changes nothing."""
    for s in client.messages.discover_services(project_id) or []:
        if s.get('service_id') == CONTROL_SERVICE_ID and s.get('claimed_by_you') is False:
            return s.get('claimed_by_name') or 'another member'
    return None


def _report(task: str, run_id: str, rows, document_of, positions=None) -> dict:
    if task == TRANSLATION:
        return build_translation_report(run_id, rows, document_of)
    if task == SPEECH:
        return build_speech_report(run_id, rows, document_of)
    if task == TAG:
        return build_tag_report(run_id, rows, document_of, positions)
    return build_report(run_id, rows, document_of, positions)


def _score(task: str, scores) -> str:
    """A run's main score for the log."""
    metric = TASKS[task].metric
    v = (scores or {}).get(metric)
    return f'{metric} ' + ('none' if v is None else f'{v:.3f}')

