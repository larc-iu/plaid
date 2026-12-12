"""The server (``python -m plaid_models serve``): offers each model in use as
an ordinary Plaid service on its project, one channel per (project, gloss
field), and keeps the channels in step with the records.

Every ``sync_interval`` seconds it reads the records and the projects,
works out the channels there should be (channels.py) and opens, closes or
reopens them. A project whose trained models are switched off, or that is
no longer an IGT project, gets none, and a field that is no longer a gloss
field loses its own. The ids it stopped serving are forgotten on their
project, so they do not linger in its list as offline services.

Requests run one at a time across the process and the rest wait in turn,
each saying so while it waits (cache.py). Each request pins the model its
channel was opened with.
"""

import contextlib
import threading
import time
import traceback
from pathlib import Path
from typing import Callable, Dict, Optional

from plaid_client.service import BaseService, progress_heartbeat
from plaid_client.services import Refusal, ServiceCancelled, ServiceRegistrationError

from .cache import ModelCache, RequestQueue
from .channels import ChannelSpec, Key, channel_spec, plan_channels, stale_service_ids
from .home import Home
from .plugins import Plugins, RequestContext
from .project import igt_shape, is_igt, models_enabled
from .status import shown_run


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

        thread = threading.Thread(target=run, name=f'plaid-models-{self.spec.service_id}', daemon=True)
        thread.start()
        return thread

    def process_request(self, request_data, response_helper) -> None:
        spec, host = self.spec, self.host
        run = host.records.run(spec.run_id)
        path = Path(run['artifact_path']) if run and run.get('artifact_path') else None
        if not path or run.get('artifact_deleted') or not path.is_dir():
            raise Refusal('This model was replaced since the list of services was read. Run it again.')
        with contextlib.ExitStack() as stack:
            # Loaded before the document is held, so nobody waits on it meanwhile.
            with progress_heartbeat(response_helper, 2, 'Loading the model…'):
                model = stack.enter_context(host.cache.using(spec.run_id, lambda: self.plugin.load(path)))
            project = self.client.projects.get(spec.project_id)
            shape = igt_shape(project)
            f = shape.field(spec.field_id) if shape else None
            if f is None:
                raise Refusal('The field this model was trained for is no longer a gloss field of this project.')
            request_data['gloss_field'] = f.name
            self.plugin.handle(model, request_data, response_helper,
                               RequestContext(self.client, spec.service_id, spec.project_id, f.id, f.name))


class Host:
    def __init__(self, client, home: Home, plugins: Plugins, *, capacity: int = 2,
                 sync_interval: float = 30.0, sync_client=None, log: Callable[[str], None] = print):
        #: The client requests are served with.
        self.client = client
        #: The client the sync loop reads and opens channels with, so its
        #: calls never meet a request's strict mode or operation group.
        self.sync_client = sync_client or client
        self.home = home
        self.records = home.records
        self.plugins = plugins
        self.cache = ModelCache(capacity)
        self.queue = RequestQueue()
        self.sync_interval = sync_interval
        self.log = log
        self.channels: Dict[Key, tuple] = {}  # key -> (spec, registration, service)
        self._busy: Dict[Key, int] = {}
        self._busy_lock = threading.Lock()
        self._refused: Dict[Key, ChannelSpec] = {}
        self._to_forget: Dict[str, set] = {}
        self._swept = False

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
        """The channel of every model in use whose project is an IGT project
        with trained models on and whose field is still a gloss field."""
        if projects is None:
            projects = self.sync_client.projects.list() or []
        summaries = {p['id']: p for p in projects}
        by_project: Dict[str, list] = {}
        for a in self.records.all_active():
            by_project.setdefault(a.project_id, []).append(a)
        out = {}
        for pid, actives in by_project.items():
            p = summaries.get(pid)
            if not p or not is_igt(p.get('config')) or not models_enabled(p.get('config')):
                continue
            shape = igt_shape(self.sync_client.projects.get(pid))
            if shape is None:
                continue
            for a in actives:
                f = shape.field(a.field_id)
                run = self.records.run(a.run_id)
                if f is None or not run or run.get('artifact_deleted') or not run.get('artifact_path'):
                    continue
                try:
                    plugin = self.plugins.get(run['plugin'])
                except Exception as e:  # noqa: BLE001 - a plug-in that cannot load serves nothing
                    self.log(f'Cannot offer the {run["plugin"]} model of field {f.id}: {e}')
                    continue
                spec = channel_spec(shown_run(self.records, pid, a.field_id, run), f, plugin)
                out[spec.key] = spec
        return out

    # --- one pass -------------------------------------------------------------------

    def sync(self) -> bool:
        """Make the live channels the desired ones. Returns whether the
        server could be read."""
        try:
            projects = self.sync_client.projects.list() or []
            desired = self.desired(projects)
        except Exception as e:  # noqa: BLE001 - the server is down: keep what is open, try again
            self.log(f'Cannot read the projects ({e}). Will try again.')
            return False
        for key, (spec, reg, _svc) in list(self.channels.items()):
            if not reg.is_running():  # refused for good by the server, already said why
                del self.channels[key]
        live = {k: spec for k, (spec, _r, _s) in self.channels.items()}
        for action in plan_channels(desired, live, self.busy()):
            if action.kind in ('close', 'reopen'):
                self._close(action.key)
            if action.kind in ('open', 'reopen'):
                self._open(action.spec)
        self._forget_stale(projects, desired)
        serving_runs = {s.run_id for s, _r, _s in self.channels.values()}
        self.cache.discard(lambda run_id: run_id in serving_runs)
        self.cache.free_pending()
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
            self.log(f'Cannot serve {spec.service_id} on project {spec.project_id}: {e}')
            return
        except Exception as e:  # noqa: BLE001 - tried again next pass
            self.log(f'Cannot open {spec.service_id} on project {spec.project_id} yet: {e}')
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

    def _on_status(self, event, project_id, detail=None) -> None:
        if event in ('disconnected', 'stopped', 'waiting'):
            self.log(f'Channel on project {project_id}: {event} ({detail}).')

    def _forget_stale(self, projects, desired: Dict[Key, ChannelSpec]) -> None:
        """Forget this server's ids a project still lists but nobody serves:
        on every IGT project on the first pass, then where a channel closed."""
        serving = {s.service_id for s in desired.values()}
        listed = {p['id'] for p in projects}
        # A project deleted since its channel closed has nothing to forget,
        # and asking it would fail every pass from now on.
        for pid in set(self._to_forget) - listed:
            self._to_forget.pop(pid, None)
        if not self._swept:
            targets = {p['id'] for p in projects if is_igt(p.get('config'))}
        else:
            targets = set(self._to_forget)
        for pid in targets:
            try:
                found = self.sync_client.messages.discover_services(pid)
                for sid in stale_service_ids(found, serving):
                    self.sync_client.messages.discard_service(pid, sid)
                    self.log(f'Forgot {sid} on project {pid}.')
                self._to_forget.pop(pid, None)
            except Exception as e:  # noqa: BLE001 - a channel not yet seen closed: next pass
                self.log(f'Could not forget stale services on project {pid} yet: {e}')
        self._swept = True

    # --- the loop -------------------------------------------------------------------

    def stop(self) -> None:
        for key in list(self.channels):
            self._close(key)

    def preflight(self) -> None:
        """Each plug-in a model in use needs checks its setup (CWoMP: one
        GPU) before anything loads."""
        for name in sorted({r['plugin'] for r in (self.records.run(a.run_id) for a in self.records.all_active())
                            if r}):
            check = getattr(self.plugins.get(name), 'preflight', None)
            if check:
                check()

    def run_forever(self) -> None:
        self.preflight()
        self.log(f'plaid-models serving from {self.home.path}, syncing every {self.sync_interval:g}s. '
                 'Ctrl+C to stop.')
        try:
            while True:
                try:
                    self.sync()
                except Exception:  # noqa: BLE001 - one bad pass is not the end
                    self.log(f'Sync failed:\n{traceback.format_exc()}')
                time.sleep(self.sync_interval)
        except KeyboardInterrupt:
            self.log('Stopping…')
        finally:
            self.stop()
