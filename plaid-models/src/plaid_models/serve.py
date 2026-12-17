"""The server (``python -m plaid_models serve``): offers each model in use as
an ordinary Plaid service on its project, one channel per (project, unit),
a unit being a gloss field, the translation field, the time-alignment
layer or a tag field, and keeps the channels in step with the records.

Every ``sync_interval`` seconds it reads the records and the projects,
works out the channels there should be (channels.py) and opens, closes or
reopens them. A field whose trained models are switched off, or that is no
longer a gloss or translation field, loses its channel, and a project that
is no longer an IGT project gets none. A field switched off keeps its models
and history in the home folder. The ids it stopped serving are forgotten on their
project, so they do not linger in its list as offline services.

Requests run one at a time across the process and the rest wait in turn,
each saying so while it waits (cache.py). Each request pins the model its
channel was opened with.

Every IGT project the token covers also gets one control channel, switched on
or not, ``trained-models`` (``status.CONTROL_SERVICE_ID``), which the Models page
asks for a project's documents, a training's held-out report, a training
now, or a kept model put back in use (:class:`ControlService`), and an
administrator's admin area asks for the state of the whole host. It declares no
task, so no spot in the app offers it, and it declares delegation, so a
member who only reads the project may ask it (core then requires reader,
not writer). It answers from the records of its own project only. The app
reads the channel being live as "a model server runs for this project", so
it is open even where no field is switched on: that is where a maintainer
switches on the first one.
"""

import contextlib
import fcntl
import subprocess
import threading
import time
import traceback
from pathlib import Path
from typing import Callable, Dict, List, Optional

from plaid_client.service import BaseService, progress_heartbeat
from plaid_client.services import Refusal, ServiceCancelled, ServiceRegistrationError

from plaid_client import build_extras

from .access import EVERY, Reach, refused_token_exit, token_refused
from . import activity as act
from .cache import ModelCache, RequestQueue, gpu_memory
from .channels import ChannelSpec, Key, channel_spec, plan_channels, scored_on_current_test, stale_service_ids
from .home import Home, is_safe_id
from . import settings
from .plugins import Plugins, RequestContext, registry
from .project import enabled_fields, igt_shape, is_igt
from .recipe import as_rows, code_version
from .reports import PAGE_DEFAULT, read_report, report_page
from .status import (CONTROL_SERVICE_ID, asked_by, extra_scores, failure_of, publish, published_abouts,
                     published_status, score_lists, shown_run, shown_units, units_status)
from .plugins.speech import require_regions
from .tasks import (GLOSS, SPEECH, TAG, TRANSLATION, language_problem, project_units, same_language, task_field,
                    task_of)
from .records import is_ask, now_iso
from .trainer import FAILED, LAST_RUN_FAILED, READY, TRAINING_FAILED


def waiting_message(ahead: int) -> str:
    if ahead == 1:
        return 'Waiting for one earlier request to finish…'
    return f'Waiting for {ahead} earlier requests to finish…'


class ChannelService(BaseService):
    """One channel's service: BaseService's request handling (delegation,
    the requester's operation group, parameter coercion, error reports),
    with the process's queue in front and the channel's own model behind.
    Never ``run()``: the host opens its channel."""

    def __init__(self, host: 'Host', spec: ChannelSpec, plugin):
        super().__init__(spec.service_id, spec.service_name, spec.description)
        self.host = host
        self.spec = spec
        self.plugin = plugin
        self.extras = spec.extras
        self.version = plugin.version
        self.client = host.client

    def handle_service_request(self, request_data, response_helper):
        noted = self.host.note_request(self.spec, task_of(self.plugin), response_helper)
        response_helper = noted.helper

        def run():
            key = self.spec.key
            self.host.mark_busy(key, +1)
            try:
                with self.host.queue.turn(lambda ahead: response_helper.progress(1, waiting_message(ahead))):
                    thread = BaseService.handle_service_request(self, request_data, response_helper)
                    if thread is not None:
                        thread.join()
            except ServiceCancelled:
                # Stopped while waiting its turn. A request the server
                # forgot (gone) is answered to nobody.
                if not getattr(response_helper, 'gone', False):
                    response_helper.stopped()
            finally:
                self.host.mark_busy(key, -1)
                noted.end()

        thread = threading.Thread(target=run, name=f'plaid-models-{self.spec.service_id}', daemon=True)
        thread.start()
        return thread

    def load(self, path: Path):
        """The model as served: a plug-in that shares one base model between
        projects (NLLB's and CWoMP's adapters) loads it its own way, any other as for scoring."""
        for_serving = getattr(self.plugin, 'load_for_serving', None)
        return for_serving(path, self.spec.run_id) if for_serving else self.plugin.load(path)

    def process_request(self, request_data, response_helper) -> None:
        spec, host = self.spec, self.host
        run = host.records.run(spec.run_id)
        path = Path(run['artifact_path']) if run and run.get('artifact_path') else None
        if not path or run.get('artifact_deleted'):
            raise Refusal('This model was replaced since the list of services was read. Run it again.')
        if not path.is_dir():
            raise Refusal(FILES_MISSING)
        # The field is checked before the model loads, so a refused request
        # loads nothing and evicts no other model from the cache.
        project = self.client.projects.get(spec.project_id)
        shape = igt_shape(project)
        task = task_of(self.plugin)
        if task == SPEECH:
            f = shape.speech if shape and shape.speech and shape.speech.id == spec.field_id else None
            if f is None:
                raise Refusal('The layer this model was trained for is no longer the time-alignment layer '
                              'of this project.')
            require_regions(request_data)
        elif task == TRANSLATION:
            f = shape.translation if shape and shape.translation and shape.translation.id == spec.field_id \
                else None
            if f is None:
                raise Refusal('The field this model was trained for is no longer the translation field '
                              'of this project.')
            if not serves_language(self.plugin, f.language, run):
                raise Refusal('This model was trained for another language than the field\'s.')
            request_data['translation_field'] = f.name
            request_data['translation_language'] = f.language
        elif task == TAG:
            f = shape.tag_field(spec.field_id) if shape else None
            if f is None:
                raise Refusal('The field this model was trained for is no longer a word or morpheme field of '
                              'this project.')
        else:
            f = shape.field(spec.field_id) if shape else None
            if f is None:
                raise Refusal('The field this model was trained for is no longer a gloss field of this project.')
            request_data['gloss_field'] = f.name
        with contextlib.ExitStack() as stack:
            # Loaded before the document is held, so nobody waits on it meanwhile.
            with progress_heartbeat(response_helper, 2, 'Loading the model…'):
                model = stack.enter_context(host.cache.using(spec.run_id, lambda: self.load(path), kind=self.plugin.name))
            self.plugin.handle(model, request_data, response_helper,
                               RequestContext(self.client, spec.service_id, spec.project_id, f.id, f.name, shape))


#: A model in use whose folder is gone from the home.
FILES_MISSING = 'This model\'s files are missing on the model server.'


# --- the control channel ------------------------------------------------------------

#: The code each refusal of the control channel goes out with beside its
#: sentence, so the Models page words the ones it knows in its own language.
#: A refusal not here goes out as its sentence alone.
REFUSAL_CODES = {}


def refuse(sentence: str) -> Refusal:
    """The control channel's refusal of ``sentence``, with its code."""
    return Refusal(sentence, code=REFUSAL_CODES.get(sentence))

FIELD_TRAINING = 'This field has a training waiting or under way. Try again when it ends.'
NOT_A_MAINTAINER = 'Only a maintainer of this project may do this.'
NOT_AN_ADMIN = 'Only an administrator may see this.'
#: How many ended trainings the ``host`` action lists.
RECENT_TRAININGS = 10
NO_REPORT = 'This training has no report.'


NO_RECIPE = 'This training has no recipe.'
NOT_TRAINED_HERE = 'This server does not train this field.'
NO_UNIT = 'Name the field to train.'
NO_SUCH_FIELD = 'This project has no such field.'
NOT_THIS_UNITS = 'That model is not one of this field\'s.'
ALREADY_IN_USE = 'That model is already in use.'
#: The reason of a training asked for that the pass started for it ended
#: without taking up, a code the page words (``status.failure_of``). The
#: pass's own output in the log says why.
NOT_RUN = 'not-started'
NOT_KEPT = 'That model is no longer kept, so it cannot be put in use.'
NO_MODEL_IN_USE = 'This project has no model in use there.'
NOTHING_TO_TRAIN = 'This project has nothing to train.'
TRAINING_OFF = 'Training is off for this field.'
CANNOT_TRAIN = 'This server cannot start a training.'
REFUSAL_CODES.update({
    FIELD_TRAINING: 'field-training', NOT_A_MAINTAINER: 'not-a-maintainer', NOT_AN_ADMIN: 'not-an-admin',
    NO_REPORT: 'no-report', NO_RECIPE: 'no-recipe', NOT_TRAINED_HERE: 'not-trained-here', NO_UNIT: 'no-unit',
    NO_SUCH_FIELD: 'no-such-field', NOT_THIS_UNITS: 'not-this-units', ALREADY_IN_USE: 'already-in-use',
    NOT_KEPT: 'not-kept', NO_MODEL_IN_USE: 'no-model-in-use', NOTHING_TO_TRAIN: 'nothing-to-train',
    TRAINING_OFF: 'training-off', CANNOT_TRAIN: 'cannot-train',
})


def check_use(records, project_id: str, unit_id, run_id) -> None:
    """Refuse, with the sentence for the person, to put ``run_id`` in use on
    the unit unless it is one of the unit's kept models other than the one
    in use. Whether a pass runs is the caller's to check."""
    active = records.active(project_id, unit_id) if isinstance(unit_id, str) else None
    if active is None:
        raise refuse(NO_MODEL_IN_USE)
    run = records.run(run_id) if isinstance(run_id, str) else None
    if not run or run['project_id'] != project_id or run['field_id'] != unit_id:
        raise refuse(NOT_THIS_UNITS)
    if run_id == active.run_id:
        raise refuse(ALREADY_IN_USE)
    if run_id not in records.kept_models(project_id, unit_id, settings.current().other_models_kept):
        raise refuse(NOT_KEPT)


def serves_language(plugin, language, run: dict) -> bool:
    """Whether a translation model may be offered for its field: only while
    the field's confirmed language is one the plug-in takes and is the one
    the model was trained for, as the plug-in reads the two."""
    return (language_problem(plugin, language) is None
            and same_language(plugin, language, (run.get('snapshot') or {}).get('language')))


def places_ahead(project_id: str, waiting: List[dict], under_way: int, pass_project: Optional[str],
                 covered: set, units: List[str]) -> Dict[str, int]:
    """How many trainings are ahead of each of ``project_id``'s waiting runs
    that will train, by run id, in the order this server trains them.

    ``waiting`` is ``records.waiting_runs()``, oldest first, ``under_way`` how
    many train now, ``pass_project`` the project the pass under way is on,
    ``covered`` the projects this server starts a pass for (start_waiting),
    and ``units`` the project's unit ids in the order a pass trains them.
    The pass under way trains its project's runs it decided on or took up
    (trainer ``_wait`` gives a taken ask its ``asked_at``) once it trains
    one, every ask of its project while it trains none yet (deciding). Then one pass per project, the
    project of the oldest ask left first, trains all of that project's asks.
    A run no pass will take (a killed pass's own, an ask on a project this
    server does not cover) has no place."""
    rank = {u: i for i, u in enumerate(units)}
    in_pass: List[dict] = []
    if pass_project is not None:
        theirs = [r for r in waiting if r['project_id'] == pass_project]
        taken = [r for r in theirs if not is_ask(r) or 'asked_at' in (r.get('snapshot') or {})]
        in_pass = taken if under_way else [r for r in theirs if is_ask(r)]
    passes, later = [in_pass], {}
    for r in waiting:
        if is_ask(r) and r not in in_pass and r['project_id'] in covered:
            later.setdefault(r['project_id'], []).append(r)
    passes += later.values()
    out, ahead = {}, under_way
    for runs in passes:
        if runs and runs[0]['project_id'] == project_id:
            ordered = sorted(runs, key=lambda r: rank.get(r['field_id'], len(rank)))
            for i, r in enumerate(ordered):
                out[r['id']] = ahead + i
        ahead += len(runs)
    return out


def pass_running(home: Home) -> bool:
    """Whether a training pass holds the home's lock now."""
    path = home.path / 'train.lock'
    with open(path, 'a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
        fcntl.flock(lock, fcntl.LOCK_UN)
    return False


def field_training(home: Home, project_id: str, unit_id) -> bool:
    """Whether a training of the unit waits, or is under way under a pass
    holding the home's lock. Use this model waits for it: that pass ends by
    putting a model in use there or keeping the one in use, and deletes the
    unit's model folders it no longer keeps. Another unit's training, or
    another project's, touches nothing of this unit's. A pass's own waiting
    run counts only while a pass holds the lock: one a killed pass left
    waits for nothing."""
    runs = [r for r in home.records.runs(project_id, unit_id) if r['status'] in ('waiting', 'training')]
    return any(r['status'] == 'waiting' and is_ask(r) for r in runs) or (bool(runs) and pass_running(home))


#: ``extras.host`` of the control channel: the version of the ``host``
#: action's answer, so the admin area tells a server that answers it from
#: one of older code without asking. 2 adds the requests, problems, projects
#: held by another account's server, and the last training pass.
HOST_ANSWER = 2


def control_extras() -> dict:
    """No task, so no spot in the app offers the channel, and delegation, so
    a reader may ask it."""
    extras = build_extras(tasks=[], summary='Answers the Models page of this project: its documents, the '
                          'test report and recipe of a training, Train now, Make this the current model for a '
                          'kept model, '
                          'the trainings waiting or under way, and the whole host for an administrator.',
                          delegation=True, extra={'host': HOST_ANSWER})
    return extras


class ControlService(BaseService):
    """One project's control channel. Answers at once, on its own thread,
    beside the model channels' queue: nothing it does waits on a model."""

    CONCURRENT = True

    def __init__(self, host: 'Host', project_id: str):
        super().__init__(CONTROL_SERVICE_ID, 'Trained models', 'The Models page of this project')
        self.host = host
        self.project_id = project_id
        self.extras = control_extras()
        self.client = host.sync_client
        # The extras say delegation, so core lets readers ask and sends a
        # token for the requester. Nothing here acts as the requester, so a
        # request without one is not refused.
        self.delegation = False

    def process_request(self, request_data, response_helper) -> None:
        helper_project = getattr(response_helper, 'project_id', None)
        if helper_project and helper_project != self.project_id:
            raise Refusal('This request is not for this project.')
        action = request_data.get('action')
        # Who asked, as core says it: the helper's, from the request's
        # envelope, never anything the request's own data holds.
        requester = getattr(response_helper, 'requester_id', None)
        host, pid = self.host, self.project_id
        if action == 'documents':
            result = host.documents(pid)
        elif action == 'report':
            result = host.report(pid, request_data.get('run_id'), request_data.get('offset') or 0,
                                 request_data.get('limit') or PAGE_DEFAULT,
                                 request_data.get('wrong_only') is not False)
        elif action == 'train':
            # ``unit_id``: the one field whose Train now was pressed, or that
            # was switched on.
            result = host.train_now(pid, requester, request_data.get('unit_id'))
        elif action == 'recipe':
            result = host.recipe(pid, request_data.get('run_id'))
        elif action == 'use':
            result = host.use(pid, request_data.get('unit_id'), request_data.get('run_id'), requester)
            response_helper.complete(result)
            # The channel serves the model put in use now, not at the next sync.
            try:
                host.sync()
            except Exception:  # noqa: BLE001 - the loop's next sync does it
                host.log(f'Sync failed:\n{traceback.format_exc()}')
            return
        elif action == 'trainings':
            result = host.trainings(pid)
        elif action == 'host':
            # Only who core says asked: never an id the request's data names.
            result = host.host_state(getattr(response_helper, 'requester_id', None))
        else:
            raise Refusal(f'Unknown action {action!r}. One of: documents, report, recipe, train, use, trainings, '
                          'host.')
        response_helper.complete(result)


class Host:
    def __init__(self, client, home: Home, plugins: Plugins, *, capacity: int = 2,
                 memory_mb: Optional[float] = None, idle_minutes: Optional[float] = None,
                 sync_interval: float = 30.0, sync_client=None, log: Callable[[str], None] = print,
                 train_command: Optional[Callable[[str], List[str]]] = None, popen=subprocess.Popen,
                 translating: bool = False, speaking: bool = False, reach: Reach = EVERY,
                 train_plugins=(), tagging: bool = False, glossing: bool = True):
        #: The client requests are served with.
        self.client = client
        #: The client the sync loop reads and opens channels with, so its
        #: calls never meet a request's strict mode or operation group.
        self.sync_client = sync_client or client
        self.home = home
        self.records = home.records
        self.plugins = plugins
        s = settings.current()
        memory_mb = s.gpu_memory_mb if memory_mb is None else memory_mb
        idle_minutes = s.idle_minutes if idle_minutes is None else idle_minutes
        self.cache = ModelCache(capacity, memory_mb=memory_mb or None, idle_seconds=(idle_minutes or 0) * 60,
                                log=log)
        self._said_cache: Optional[str] = None
        self.queue = RequestQueue()
        self.sync_interval = sync_interval
        self.log = log
        self.channels: Dict[Key, tuple] = {}  # key -> (spec, registration, service)
        self._busy: Dict[Key, int] = {}
        self._busy_lock = threading.Lock()
        self._refused: Dict[Key, ChannelSpec] = {}
        self._to_forget: Dict[str, set] = {}
        #: The projects swept once for stale ids since the start.
        self._swept: set = set()
        #: project id -> (registration, service) of its control channel
        self.controls: Dict[str, tuple] = {}
        #: The argv of a training pass over one project, Train now's, or
        #: None when this server cannot start one.
        self.train_command = train_command
        self.popen = popen
        #: project id -> (the pass this server started over it, the ids
        #: of the trainings asked for that it was started for)
        self._trainings: Dict[str, tuple] = {}
        self._train_lock = threading.Lock()
        self._sync_lock = threading.Lock()
        #: The plug-ins Train now's pass trains with, checked at the start (preflight).
        self.train_plugins = list(train_plugins)
        #: Whether Train now's pass trains gloss fields (``--plugin`` other than ``none``).
        self.glossing = glossing
        #: Whether Train now's pass trains translation (``--translation-plugin``).
        self.translating = translating
        #: Whether Train now's pass trains speech-to-text (``--speech-plugin``).
        self.speaking = speaking
        #: Whether Train now's pass trains tag fields (``--tag-plugin``).
        self.tagging = tagging
        #: The projects the token covers (access.py). Nothing is served,
        #: registered or forgotten on any other.
        self.reach = reach
        #: The projects whose skip the log said once already.
        self._said_skipped: set = set()
        #: The models in use whose missing folder the log said once already.
        self._said_missing: set = set()
        #: The projects whose first status this server published (``_publish_first``).
        self._published_first: set = set()
        #: When this server started, for the admin area.
        self.started_at = now_iso()
        #: The code this server runs, read at its start: a checkout pulled
        #: since does not change what it runs.
        self._code: tuple = code_version()
        #: What it served and what went wrong since it started, in memory (activity.py).
        self.activity = act.Activity()

    def mark_busy(self, key: Key, delta: int) -> None:
        with self._busy_lock:
            n = self._busy.get(key, 0) + delta
            if n > 0:
                self._busy[key] = n
            else:
                self._busy.pop(key, None)

    def busy(self):
        with self._busy_lock:
            return set(self._busy)

    # --- what should be served ---------------------------------------------------

    def desired(self, projects=None) -> Dict[Key, ChannelSpec]:
        """The channel of every model in use whose project is an IGT project,
        whose field is still a gloss or translation field, and whose field
        has trained models on."""
        if projects is None:
            projects = self.sync_client.projects.list() or []
        summaries = {p['id']: p for p in projects if self.reach.covers(p)}
        by_project: Dict[str, list] = {}
        for a in self.records.all_active():
            by_project.setdefault(a.project_id, []).append(a)
        out = {}
        for pid, actives in by_project.items():
            p = summaries.get(pid)
            on = enabled_fields(p.get('config')) if p else set()
            if not p or not is_igt(p.get('config')) or not on:
                continue
            shape = igt_shape(self.sync_client.projects.get(pid))
            if shape is None:
                continue
            for a in actives:
                f = shape.unit_field(a.field_id) if a.field_id in on else None
                run = self.records.run(a.run_id)
                if f is None or not run or run.get('artifact_deleted') or not run.get('artifact_path'):
                    continue
                if not Path(run['artifact_path']).is_dir():
                    if run['id'] not in self._said_missing:
                        self._said_missing.add(run['id'])
                        self.log(f'Not offering model {run["id"]} of field {f.id} on project {pid}: its folder '
                                 f'{run["artifact_path"]} is missing.')
                    continue
                try:
                    plugin = self.plugins.get(run['plugin'])
                except Exception as e:  # noqa: BLE001 - a plug-in that cannot load serves nothing
                    self._problem(act.PLUGIN, f'Cannot offer the {run["plugin"]} model of field {f.id}: {e}', pid,
                                  plugin=run['plugin'])
                    continue
                # Only a field of the model's own task: one that changed task waits for the pass to close it.
                if task_field(shape, task_of(plugin), a.field_id) is None:
                    continue
                if task_of(plugin) == TRANSLATION and not serves_language(plugin, f.language, run):
                    continue
                spec = channel_spec(shown_run(self.records, pid, a.field_id, run), f, plugin,
                                    scored_on_current_test(self.records, pid, a.field_id, run))
                out[spec.key] = spec
        return out

    # --- one pass -------------------------------------------------------------------

    def sync(self) -> bool:
        """Make the live channels the desired ones. Returns whether the
        server could be read. One at a time: the loop's, and the one Use
        this model runs at once."""
        with self._sync_lock:
            # A check that read the projects ends the standing problems it
            # did not find again (activity.py).
            self.activity.begin_check()
            ok = self._sync()
            if ok:
                self.activity.end_check()
            return ok

    def _sync(self) -> bool:
        try:
            listed = self.sync_client.projects.list() or []
            desired = self.desired(listed)
        except Exception as e:  # noqa: BLE001 - the server is down: keep what is open, try again
            if token_refused(e):
                # It never comes back: the token is read once, at the start.
                raise refused_token_exit(e) from None
            self._problem(act.NO_PROJECTS, f'Cannot read the projects ({e}). Will try again.')
            return False
        projects = [p for p in listed if self.reach.covers(p)]
        for p in listed:
            if p['id'] not in self._said_skipped and not self.reach.covers(p) and is_igt(p.get('config')):
                self._said_skipped.add(p['id'])
                self.log(self.reach.skipped(p))
        for key, (spec, reg, _svc) in list(self.channels.items()):
            if not reg.is_running():  # refused for good by the server, already said why
                del self.channels[key]
        live = {k: spec for k, (spec, _r, _s) in self.channels.items()}
        for action in plan_channels(desired, live, self.busy()):
            if action.kind in ('close', 'reopen'):
                self._close(action.key)
            if action.kind in ('open', 'reopen'):
                self._open(action.spec)
        wanted = {p['id'] for p in projects if is_igt(p.get('config'))}
        self._sync_controls(wanted)
        self._publish_first(projects)
        self._drop_asks_of_gone(listed)
        self._reap_trainings()
        self.start_waiting()
        self._forget_stale(projects, desired, wanted)
        serving_runs = {s.run_id for s, _r, _s in self.channels.values()}
        self.cache.discard(lambda run_id: run_id in serving_runs)
        self.cache.drop_idle()
        self.cache.free_pending()
        said = self.cache.summary()
        if said != self._said_cache:
            self.log(said)
            self._said_cache = said
        return True

    def _open(self, spec: ChannelSpec) -> None:
        if self._refused.get(spec.key) == spec:
            return
        try:
            plugin = self.plugins.get(spec.plugin)
            service = ChannelService(self, spec, plugin)
            reg = self.sync_client.messages.serve(
                spec.project_id,
                {'service_id': spec.service_id, 'service_name': spec.service_name,
                 'description': spec.description},
                service.handle_service_request, spec.extras, on_status=self._on_status)
        except ServiceRegistrationError as e:
            self._refused[spec.key] = spec
            self._problem(act.REFUSED, f'{e} This server leaves it alone until it restarts.', spec.project_id)
            return
        except Exception as e:  # noqa: BLE001 - tried again next pass
            self._problem(act.NOT_OFFERED, f'Cannot open {spec.service_id} on project {spec.project_id} yet: {e}',
                          spec.project_id)
            return
        self._refused.pop(spec.key, None)
        self.channels[spec.key] = (spec, reg, service)
        self.log(f'Serving {spec.service_name} on project {spec.project_id} (model {spec.run_id}).')

    def _close(self, key: Key) -> None:
        spec, reg, _svc = self.channels.pop(key)
        try:
            reg.stop()
        except Exception:  # noqa: BLE001
            pass
        self._to_forget.setdefault(spec.project_id, set()).add(spec.service_id)
        self.log(f'Stopped serving {spec.service_id} on project {spec.project_id}.')

    def _sync_controls(self, wanted: set) -> None:
        for pid, (reg, _svc) in list(self.controls.items()):
            if pid not in wanted or not reg.is_running():
                self.controls.pop(pid)
                try:
                    reg.stop()
                except Exception:  # noqa: BLE001
                    pass
                if pid not in wanted:
                    self._to_forget.setdefault(pid, set()).add(CONTROL_SERVICE_ID)
        for pid in sorted(wanted - set(self.controls)):
            if self._refused.get((pid, '')) is not None:
                continue
            service = ControlService(self, pid)
            try:
                reg = self.sync_client.messages.serve(
                    pid, {'service_id': CONTROL_SERVICE_ID, 'service_name': service.service_name,
                          'description': service.description},
                    service.handle_service_request, service.extras, on_status=self._on_status)
            except ServiceRegistrationError as e:
                self._refused[(pid, '')] = True
                self.log(f'{e} This server leaves it alone until it restarts.')
                self._note_refused_control(pid, e)
                continue
            except Exception as e:  # noqa: BLE001 - tried again next pass
                self._problem(act.CANNOT_CONNECT, f'Cannot open {CONTROL_SERVICE_ID} on project {pid} yet: {e}',
                              pid)
                continue
            self.controls[pid] = (reg, service)

    # --- what the control channel answers ---------------------------------------------

    def documents(self, project_id: str) -> dict:
        """The project's split as of its last pass, with each document's facts."""
        sp = self.records.project_split(project_id)
        if sp is None:
            return {'unit': None, 'heldOutDocuments': [], 'updatedAt': None, 'documents': []}
        docs = []
        for d, facts in sorted(sp['documents'].items()):
            docs.append({'documentId': d, 'side': facts.get('side'), 'override': facts.get('override'),
                         'eligibleSentences': [{'unitId': u, 'count': n}
                                               for u, n in sorted((facts.get('eligibleSentences') or {}).items())],
                         'heldOutSentences': [{'unitId': u, 'count': n}
                                              for u, n in sorted((facts.get('heldOutSentences') or {}).items())]})
        return {'unit': sp['unit'], 'heldOutDocuments': sp['held_out_documents'], 'updatedAt': sp['updated_at'],
                'documents': docs}

    def report(self, project_id: str, run_id, offset, limit, wrong_only: bool) -> dict:
        """One page of the held-out report of one of this project's runs."""
        run = self.records.run(run_id) if is_safe_id(run_id) else None
        if not run or run['project_id'] != project_id or run.get('closed_at'):
            raise refuse(NO_REPORT)
        report = read_report(self.home.report_path(project_id, run['field_id'], run['id']))
        if report is None:
            raise refuse(NO_REPORT)
        try:
            offset, limit = int(offset), int(limit)
        except (TypeError, ValueError):
            raise Refusal('offset and limit must be whole numbers.') from None
        page = report_page(report, offset, limit, wrong_only)
        if page.get('task') in (TRANSLATION, SPEECH):
            return {'unitId': run['field_id'], **page, **score_lists(run.get('scores'), page['task'])}
        return {'unitId': run['field_id'], **page, **extra_scores(run.get('scores'))}

    def recipe(self, project_id: str, run_id) -> dict:
        """The recipe of one of this project's trainings, with its times."""
        run = self.records.run(run_id) if is_safe_id(run_id) else None
        recipe = self.records.recipe(run['id']) if run and run['project_id'] == project_id \
            and not run.get('closed_at') else None
        if recipe is None:
            raise refuse(NO_RECIPE)
        times = [('run', 'status', run['status']), ('run', 'startedAt', run.get('started_at')),
                 ('run', 'finishedAt', run.get('finished_at'))]
        return {'unitId': run['field_id'], 'runId': run['id'], 'rows': as_rows(times + recipe)}

    def is_maintainer(self, project_id: str, user_id: Optional[str]) -> bool:
        """Whether ``user_id`` maintains the project or is an admin, as the
        server says now. Core puts ``requester_id`` in every request."""
        if not user_id:
            return False
        project = self.sync_client.projects.get(project_id) or {}
        if user_id in (project.get('maintainers') or []):
            return True
        try:
            return bool((self.sync_client.users.get(user_id) or {}).get('is_admin'))
        except Exception:  # noqa: BLE001 - not known: not an admin
            return False

    def name_of(self, user_id: Optional[str]) -> Optional[str]:
        """The name the server shows for ``user_id``, or None when it cannot say."""
        if not user_id:
            return None
        try:
            return (self.sync_client.users.get(user_id) or {}).get('display_name') or None
        except Exception:  # noqa: BLE001 - not known: no name
            return None

    def is_admin(self, user_id: Optional[str]) -> bool:
        """Whether ``user_id`` is an admin of the server, as it says now."""
        if not user_id:
            return False
        try:
            return bool((self.sync_client.users.get(user_id) or {}).get('is_admin'))
        except Exception:  # noqa: BLE001 - not known: not an admin
            return False

    def host_state(self, requester: Optional[str]) -> dict:
        """The whole host, for an administrator: since when it serves, its
        code, the trainings under way (any pass's, a command-line one
        included, while a pass holds the lock) and waiting, the last ones
        that ended, the models loaded and their cap, and the GPU's memory
        when a plug-in already uses it, and the projects it serves. Every
        project is named by id only."""
        if not self.is_admin(requester):
            raise refuse(NOT_AN_ADMIN)
        commit, changed = self._code
        plugins = registry()

        def task(run):
            # A training asked for and not begun names no plug-in yet, only its task.
            if run.get('plugin') in plugins:
                return task_of(plugins[run['plugin']])
            return (run.get('snapshot') or {}).get('task')

        def unit(run):
            return {'projectId': run['project_id'], 'unitId': run['field_id'], 'fieldName': run.get('field_name'),
                    'task': task(run), 'plugin': run.get('plugin') or None, 'runId': run['id']}

        training = []
        if pass_running(self.home):
            for r in self.records.interrupted_runs():
                snapshot = r.get('snapshot') or {}
                training.append({**unit(r), 'startedAt': r.get('started_at'), 'trigger': snapshot.get('trigger'),
                                 'askedAt': snapshot.get('asked_at')})
        waiting = []
        for r in self.records.waiting_runs():
            snapshot = r.get('snapshot') or {}
            waiting.append({**unit(r), 'askedAt': snapshot.get('asked_at') or r.get('started_at'),
                            'trigger': snapshot.get('trigger')})
        recent = []
        for r in self.records.finished_runs(RECENT_TRAININGS):
            failed = r['status'] == 'failed'
            entry = {**unit(r), 'startedAt': r.get('started_at'), 'finishedAt': r.get('finished_at'),
                     'trigger': (r.get('snapshot') or {}).get('trigger'),
                     'outcome': 'failed' if failed else (r.get('decision') or 'promoted')}
            if failed:
                entry['failure'] = failure_of(r.get('reason'))[0]
            elif r.get('decision_reason'):
                # Why its model went in or not, which the page words.
                entry['outcomeReason'] = r['decision_reason']
            recent.append(entry)
        loaded = []
        for run_id, mb in self.cache.held():
            r = self.records.run(run_id)
            if r:
                loaded.append({**unit(r), 'megabytes': mb})
        return {'startedAt': self.started_at, 'code': {'version': commit, 'changed': changed},
                'projects': sorted(self.controls),
                'training': training, 'waiting': waiting, 'recent': recent, 'loaded': loaded,
                'cap': self.cache.budget(), 'gpu': gpu_memory(), **self.activity_state()}

    # --- what the admin area is told besides (activity.py) -----------------------------

    def activity_state(self) -> dict:
        """The requests served since the start, the server's problems, the
        projects another account's server holds, and the last training pass
        the records know (``lastPass``, None before any), with whether a
        pass holds the home's lock now (``passRunning``)."""
        return {**self.activity.state(), 'lastPass': self.records.last_pass(), 'passRunning': pass_running(self.home)}

    def note_request(self, spec: ChannelSpec, task: str, helper) -> 'act.Request':
        """A request to one of the models, noted for the admin area."""
        try:
            name = (self.records.run(spec.run_id) or {}).get('field_name')
        except Exception:  # noqa: BLE001 - a name is not worth a request
            name = None
        return self.activity.request(helper, project_id=spec.project_id, unit_id=spec.field_id, field_name=name,
                                     task=task, requester=getattr(helper, 'requester_id', None))

    def _problem(self, kind: str, line: str, project_id: Optional[str] = None, plugin: Optional[str] = None) -> None:
        """Log ``line``, which says what went wrong, and note the problem
        for the admin area, which says only its kind and projects."""
        self.log(line)
        self.activity.problem(kind, project_id, plugin)

    def _note_refused_control(self, project_id: str, error) -> None:
        """A project whose control channel Plaid refused: held by another
        account's server when Plaid says so (403 and a claim not this
        account's), else a problem."""
        holder = None
        if getattr(error, 'status', None) == 403:
            try:
                for s in self.sync_client.messages.discover_services(project_id) or []:
                    if s.get('service_id') == CONTROL_SERVICE_ID and s.get('claimed_by_you') is False:
                        holder = s.get('claimed_by_name') or ''
            except Exception:  # noqa: BLE001 - not known: a problem, as any refusal
                holder = None
        if holder is None:
            self.activity.problem(act.REFUSED, project_id)
        else:
            self.activity.held(project_id, holder or None)

    def _note_status(self, event: str, project_id: str) -> None:
        """A connection's change, noted as a problem where it is one."""
        kind = {'disconnected': act.DISCONNECTED, 'reconnected': act.RECONNECTED, 'waiting': act.CANNOT_CONNECT,
                'stopped': act.ENDED}.get(event)
        if kind:
            self.activity.problem(kind, project_id)

    def _reap_trainings(self) -> None:
        """Forget the passes this server started that ended. What one was
        started for and never reached (it stopped before reaching the
        project, a plug-in that cannot run) fails, with a reason the field's
        card shows, so that it is not started again and again and the
        person who asked sees that it did not run. What it reached and
        decided and did not begin (the pass was stopped while an earlier
        field trained) is dropped, as the pass's own decided runs are: the
        next nightly pass decides that field again, on the same data."""
        ended = []
        with self._train_lock:
            for pid, (proc, run_ids) in list(self._trainings.items()):
                code = proc.poll()
                if code is not None:
                    self._trainings.pop(pid)
                    left = [r for r in self.records.waiting_runs(pid) if r['id'] in run_ids]
                    reached = [r for r in left if 'asked_at' in (r.get('snapshot') or {})]
                    never = [r for r in left if r not in reached]
                    if reached:
                        self.records.drop_waiting(r['id'] for r in reached)
                        self.log(f'The training pass on project {pid} ended (exit code {code}) before beginning '
                                 f'{len(reached)} training(s) asked for: dropped, for the next nightly pass.')
                    if never:
                        self._fail_asks(pid, never)
                        self._problem(act.PASS_ENDED, f'The training pass on project {pid} ended (exit code {code}) '
                                      f'without reaching {len(never)} training(s) asked for: failed. Its output '
                                      'above says why.', pid)
                        ended.append(pid)
        for pid in ended:
            try:
                self.publish_status(pid)
            except Exception as e:  # noqa: BLE001 - the next pass publishes it
                self._problem(act.NOT_PUBLISHED, f'The status of project {pid} could not be published: {e}', pid)

    def _fail_asks(self, project_id: str, runs: List[dict]) -> None:
        """End as failed the trainings asked for that a pass left waiting,
        with their units' states, as a pass ends a run it found interrupted."""
        states = self.records.states(project_id)
        for r in runs:
            self.records.update_run(r['id'], status='failed', finished_at=now_iso(), reason=NOT_RUN)
            fid = r['field_id']
            eligible = (states.get(fid) or {}).get('eligible')
            if self.records.active(project_id, fid):
                self.records.set_state(project_id, fid, READY, LAST_RUN_FAILED, eligible)
            else:
                self.records.set_state(project_id, fid, FAILED, TRAINING_FAILED, eligible)

    def publish_status(self, project_id: str) -> None:
        """Publish the project's status from the records, as a pass does."""
        project = self.sync_client.projects.get(project_id)
        shape = igt_shape(project)
        if shape is not None:
            self.reload_settings()
            units = shown_units(shape, self.records, project_id, self.translating, self.speaking, self.tagging)
            publish(self.sync_client, project, units_status(self.home, project_id, units, published_abouts(project),
                                                            enabled_fields(project.get('config')), self.plugins),
                    checked_at=now_iso())

    def _publish_first(self, projects) -> None:
        """Publish the status of each project this server holds the control
        channel of and that has none yet, once per start: its fields, all
        off until a maintainer switches one on, so that every card the
        project will have shows before its first training."""
        for p in projects:
            pid = p['id']
            if pid not in self.controls or pid in self._published_first or published_status(p) is not None:
                continue
            try:
                self.publish_status(pid)
                self._published_first.add(pid)
            except Exception as e:  # noqa: BLE001 - tried again at the next sync
                self.log(f'The status of project {pid} could not be published yet: {e}')

    def _drop_asks_of_gone(self, listed) -> None:
        """Drop the trainings asked for on a project deleted, or no longer
        an IGT project, before a pass took them up: no pass ever will."""
        igt = {p['id'] for p in listed if is_igt(p.get('config'))}
        gone = [r for r in self.records.waiting_runs() if r['project_id'] not in igt and is_ask(r)
                and 'asked_at' not in (r.get('snapshot') or {})]
        if gone:
            self.records.drop_waiting(r['id'] for r in gone)
            for pid in sorted({r['project_id'] for r in gone}):
                self.log(f'Project {pid} is gone or no longer an IGT project: the training asked for there '
                         'is dropped.')

    def _pass_busy(self) -> bool:
        """Whether a pass runs: one this server started, or any holding the home's lock."""
        return any(p.poll() is None for p, _ids in self._trainings.values()) or pass_running(self.home)

    def start_waiting(self, asking: Optional[str] = None) -> Optional[str]:
        """When no pass runs, start one over the project whose training was
        asked for first, among those this server has a control channel on
        and ``asking``, the project whose Train now asks. Returns its id."""
        if self.train_command is None:
            return None
        with self._train_lock:
            if self._pass_busy():
                return None
            # Only what a person asked for: a pass's own waiting runs are its to train.
            waiting = [r for r in self.records.waiting_runs() if is_ask(r)]
            covered = set(self.controls) | {asking}
            first = next((r for r in waiting if r['project_id'] in covered), None)
            if first is None:
                return None
            pid = first['project_id']
            argv = self.train_command(pid)
            self.log(f'Training asked for on project {pid}: {" ".join(argv)}')
            # A session of its own, so a Ctrl-C to the terminal or tmux pane
            # serve runs in stops serve only: the training goes on (stop()).
            proc = self.popen(argv, start_new_session=True)
            self._trainings[pid] = (proc, {r['id'] for r in waiting if r['project_id'] == pid})
        return pid

    def train_now(self, project_id: str, requester: Optional[str], unit_id) -> dict:
        """Train now: a training asked for on ``unit_id``, the field whose
        Train now was pressed or that was just switched on, waiting in turn
        behind any training under way, here or on another project. A pass
        over the project starts at once when none runs, else when the one
        running ends. Its output goes to this server's log. A field training
        now is not asked for again: the answer says ``training``."""
        if not self.is_maintainer(project_id, requester):
            raise refuse(NOT_A_MAINTAINER)
        if not isinstance(unit_id, str) or not unit_id:
            raise refuse(NO_UNIT)
        project = self.sync_client.projects.get(project_id) or {}
        shape = igt_shape(project)
        eligible = project_units(shape, (GLOSS, TRANSLATION, SPEECH, TAG)) if shape is not None else []
        if not eligible:
            raise refuse(NOTHING_TO_TRAIN)
        if unit_id not in {u.id for u in eligible}:
            raise refuse(NO_SUCH_FIELD)
        on = enabled_fields(project.get('config'))
        if unit_id not in on:
            raise refuse(TRAINING_OFF)
        [unit] = [u for u in eligible if u.id == unit_id]
        # The tasks Train now's pass trains, not the units the status shows,
        # which keeps a unit an earlier pass trained with another plug-in.
        if not {GLOSS: self.glossing, TRANSLATION: self.translating, SPEECH: self.speaking,
                TAG: self.tagging}[unit.task]:
            raise refuse(NOT_TRAINED_HERE)
        # No count here: the one the records hold is the last pass's, which
        # may be days old. The pass counts today's, and a unit with too few
        # ends as it does at night, its reason on the card.
        if self.train_command is None:
            raise refuse(CANNOT_TRAIN)
        if pass_running(self.home):
            if any(r['field_id'] == unit.id and r['status'] == 'training' for r in self.records.runs(project_id)):
                return {'started': False, 'waiting': False, 'training': True, 'askedAt': now_iso()}
        else:
            # What a killed pass had decided to train on the unit and not
            # begun: no pass will take it up, so it does not stand in for the ask.
            self.records.drop_waiting(r['id'] for r in self.records.waiting_runs(project_id)
                                      if r['field_id'] == unit.id and not is_ask(r))
        self.records.ask(project_id, unit.id, unit.name, task=unit.task, asked_by=requester,
                         asked_by_name=self.name_of(requester))
        self.log(f'Train now on project {project_id}, field {unit.id}, asked by {requester}.')
        started = self.start_waiting(project_id) == project_id
        return {'started': started, 'waiting': not started, 'training': False, 'askedAt': now_iso()}

    def trainings(self, project_id: str) -> dict:
        """The trainings of this project waiting or under way, oldest first,
        and whether the server is busy with another project's training.
        A run shows as training only while a pass holds the home's lock: one
        a killed pass left ``training`` shows nothing until the next pass
        closes it as interrupted. A waiting one says how many trainings are
        ahead of it (``places_ahead``), or None where no pass will take it.
        Nothing of another project is said but that it trains, and since
        when, and how many of its trainings are ahead."""
        running = pass_running(self.home)
        under_way = self.records.interrupted_runs() if running else []
        places: Dict[str, int] = {}
        waiting = self.records.waiting_runs()
        if any(r['project_id'] == project_id for r in waiting):
            with self._train_lock:
                started = [pid for pid, (proc, _ids) in self._trainings.items() if proc.poll() is None]
            pass_project = under_way[0]['project_id'] if under_way else (started[0] if started else None)
            shape = igt_shape(self.sync_client.projects.get(project_id) or {})
            units = [u.id for u in project_units(shape, (GLOSS, TRANSLATION, SPEECH, TAG))] if shape else []
            places = places_ahead(project_id, waiting, len(under_way), pass_project,
                                  set(self.controls) | {project_id}, units)
        out = []
        for r in self.records.runs(project_id):
            if r['status'] == 'waiting' or (running and r['status'] == 'training'):
                snapshot = r.get('snapshot') or {}
                split = r.get('split') or {}
                training = r['status'] == 'training'
                out.append({'unitId': r['field_id'], 'runId': r['id'], 'state': r['status'],
                            'askedAt': snapshot.get('asked_at') or (None if training else r.get('started_at')),
                            'startedAt': r.get('started_at') if training else None,
                            'trigger': snapshot.get('trigger'), **asked_by(snapshot),
                            'trainSentences': split.get('train'), 'heldOutSentences': split.get('held_out')})
                if not training:
                    out[-1]['ahead'] = places.get(r['id'])
        # interrupted_runs: every run ``training``, which is under way while a pass runs.
        others = [r for r in under_way if r['project_id'] != project_id]
        elsewhere = {'since': others[0].get('started_at')} if others else None
        return {'trainings': out, 'otherProject': elsewhere}

    def use(self, project_id: str, unit_id, run_id, requester: Optional[str]) -> dict:
        """Put one of a unit's kept models in use, and publish the status."""
        if not self.is_maintainer(project_id, requester):
            raise refuse(NOT_A_MAINTAINER)
        check_use(self.records, project_id, unit_id, run_id)
        if field_training(self.home, project_id, unit_id):
            raise refuse(FIELD_TRAINING)
        # One SQLite transaction, as the pass's own promote is. A pass that
        # decided on this unit just before compares its candidate with the
        # model in use when it decided, and at worst puts its own in use.
        self.records.promote(project_id, unit_id, run_id)
        self.log(f'Project {project_id}, field {unit_id}: model {run_id} is in use, asked by {requester}.')
        self.publish_status(project_id)
        return {'unitId': unit_id, 'runId': run_id}

    def reload_settings(self) -> None:
        """Read settings.toml again before publishing, so that a long-running
        serve never publishes values the file no longer holds. A file now
        refused keeps the settings in force, and the log says why."""
        try:
            settings.use(settings.load_home(self.home.path))
        except SystemExit as e:
            self.log(f'Settings not read again, the ones in force are kept: {e}')

    def _on_status(self, event, project_id, detail=None) -> None:
        if event in ('disconnected', 'stopped', 'waiting'):
            self.log(f'Channel on project {project_id}: {event} ({detail}).')
        self._note_status(event, project_id)

    def _forget_stale(self, projects, desired: Dict[Key, ChannelSpec], controls: set = frozenset()) -> None:
        """Forget this server's ids a project still lists but nobody serves:
        on each IGT project the first pass it is covered, then where a channel closed.
        ``projects`` are the covered ones only, so a project the token no
        longer covers is never asked."""
        serving_on: Dict[str, set] = {pid: {CONTROL_SERVICE_ID} for pid in controls}
        for s in desired.values():
            serving_on.setdefault(s.project_id, set()).add(s.service_id)
        listed = {p['id'] for p in projects}
        # A project deleted since its channel closed, or no longer covered,
        # has nothing to forget, and asking it would fail every pass from now on.
        for pid in set(self._to_forget) - listed:
            self._to_forget.pop(pid, None)
        targets = {p['id'] for p in projects if is_igt(p.get('config'))} - self._swept
        self._swept |= targets
        targets |= set(self._to_forget)
        for pid in targets:
            try:
                found = self.sync_client.messages.discover_services(pid)
                for sid in stale_service_ids(found, serving_on.get(pid, set())):
                    self.sync_client.messages.discard_service(pid, sid)
                    self.log(f'Forgot {sid} on project {pid}.')
                self._to_forget.pop(pid, None)
            except Exception as e:  # noqa: BLE001 - a channel not yet seen closed: next pass
                self.log(f'Could not forget stale services on project {pid} yet: {e}')

    # --- the loop -------------------------------------------------------------------

    def stop(self) -> None:
        """Close every channel. A training Train now started goes on."""
        for key in list(self.channels):
            self._close(key)
        for pid, (reg, _svc) in list(self.controls.items()):
            self.controls.pop(pid)
            try:
                reg.stop()
            except Exception:  # noqa: BLE001
                pass

    def preflight(self) -> None:
        """Each plug-in a model in use needs, and each Train now trains
        with, checks its setup (CWoMP: one GPU) before anything loads, so a
        server that could not train says so at its start, not at each
        Train now."""
        in_use = {r['plugin'] for r in (self.records.run(a.run_id) for a in self.records.all_active()) if r}
        for name in sorted(in_use | set(self.train_plugins)):
            check = getattr(self.plugins.get(name), 'preflight', None)
            if check:
                check()

    def run_forever(self) -> None:
        self.preflight()
        self.log(f'plaid-models serving from {self.home.path}, syncing every {self.sync_interval:g}s. '
                 'Ctrl+C to stop.')
        if self.reach.account:
            self.log(self.reach.describe())
        try:
            while True:
                try:
                    self.sync()
                except Exception as e:  # noqa: BLE001 - one bad pass is not the end
                    self._problem(act.CHECK_FAILED, f'Sync failed:\n{traceback.format_exc()}')
                time.sleep(self.sync_interval)
        except KeyboardInterrupt:
            self.log('Stopping…')
        finally:
            self.stop()
