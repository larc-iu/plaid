"""A request on one project's channel is answered with that project's model
and context only, two projects' requests queued at once, with one model
loaded at a time."""

import copy
import threading
import time

from plaid_client import TASKS
from plaid_client import testing as servicetest

import igt_fake as F
from plaid_models.channels import channel_spec
from plaid_models.home import Home
from plaid_models.plugins import Plugins
from plaid_models.project import Field
from plaid_models.serve import ChannelService, Host


class Stub:
    name, version, examples_version, display_name, tasks = 'stub', '1', '1', 'Stub', [TASKS.ANALYZE]

    def __init__(self):
        self.seen, self.gate = [], threading.Event()

    def parameters(self):
        return []

    def load(self, path):
        return (path / 'who').read_text()

    def handle(self, model, request_data, helper, ctx):
        self.gate.wait(5)
        self.seen.append((ctx.project_id, helper.project_id, model))


def project(pid):
    p = F.project()
    p['id'] = pid
    return p


class Client:
    class _P:
        def get(self, pid):
            return copy.deepcopy(project(pid))
    projects = _P()


def test_two_projects_queued_at_once_each_get_their_own_model(tmp_path):
    home = Home(tmp_path)
    stub = Stub()
    host = Host(Client(), home, Plugins(made={'stub': stub}), capacity=1, log=lambda m: None)
    services = {}
    for pid in ('pA', 'pB'):
        run_id = home.records.add_run(project_id=pid, field_id=F.GLOSS, plugin='stub', status='trained')
        d = home.model_dir(pid, F.GLOSS, run_id)
        d.mkdir(parents=True)
        (d / 'who').write_text(pid)
        home.records.update_run(run_id, artifact_path=str(d))
        home.records.promote(pid, F.GLOSS, run_id)
        spec = channel_spec(home.records.run(run_id), Field(F.GLOSS, 'Gloss'), stub)
        services[pid] = ChannelService(host, spec, stub)
    helpers, threads = {}, []
    for pid in ('pA', 'pB', 'pA'):
        h = servicetest.Helper()
        h.project_id = pid
        helpers.setdefault(pid, []).append(h)
        body = {'project_id': pid}
        threads.append(services[pid].handle_service_request(body, h))
        time.sleep(0.05)
    stub.gate.set()
    for t in threads:
        t.join(10)
    assert sorted(stub.seen) == sorted([
        ('pA', 'pA', 'pA'), ('pB', 'pB', 'pB'), ('pA', 'pA', 'pA')])
    assert all(h.errors == [] for hs in helpers.values() for h in hs)
    assert len(host.cache.loaded()) == 1
