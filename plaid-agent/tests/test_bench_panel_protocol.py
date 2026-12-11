"""The bench's Panel speaks to the assistant as the page does (REV-PLANSTALE
R2-M1): every op it sends names the record protocol, which the service checks
before it reads anything. Its requests are run here against
`process_request` as they are built, so the two cannot drift apart."""

import sys
from pathlib import Path
from types import SimpleNamespace

from fixtures import FakeClient
from test_service_flow import PLAN1, Helper, _seed_plan, _service
from test_single_writer import _set_meta

from plaid_agent.core import turn as turn_mod
from plaid_agent.core.agent import TurnResult
from plaid_agent.core.ops import STALE_PAGE

sys.path.insert(0, str(Path(__file__).parent.parent / 'bench'))
from lib.panel import Panel  # noqa: E402


def _panel(client, sent):
    """A Panel whose requests go to an in-process service, as the server
    hands them on: the requester's client and delegated project added."""
    svc = _service()

    def request_service(project_id, service_id, data, timeout, on_progress, request_id=None,
                        project_ids=(), no_operation=False):
        sent.append(dict(data))
        helper = Helper(request_id=request_id)
        svc.process_request({**data, 'requester_client': client, 'requester_id': 'u@x',
                             'delegated_projects': [project_id]}, helper)
        if helper.errors:
            raise RuntimeError(helper.errors[0])
        return helper.done[-1] if helper.done else None
    wrapper = SimpleNamespace(messages=SimpleNamespace(request_service=request_service),
                              user_data=client.user_data)
    panel = Panel(wrapper, 'u@x', 'p1', 'igt', {'service_id': 'igt:assist:fake'})
    panel.conv_id = 'c1'
    panel.tab = 't1'
    return panel


def test_a_panel_turn_is_taken(monkeypatch):
    def fake_run_turn(cfg, kit, ws, system, transcript, on_progress, cancelled, on_text=None):
        return TurnResult('Two words.', [{'role': 'assistant', 'content': 'Two words.'}], [])
    monkeypatch.setattr(turn_mod, 'run_turn', fake_run_turn)
    client = FakeClient()
    sent = []
    out = _panel(client, sent).turn('Which words are unglossed?')
    assert out['error'] is None, out['error']
    assert STALE_PAGE not in str(out)
    assert out['result']['kind'] == 'turn'
    assert all('record' in d for d in sent)


def test_a_panel_approval_is_taken():
    client = FakeClient()
    _seed_plan(client, request_id=None)
    _set_meta(client, pending=None)
    sent = []
    panel = _panel(client, sent)
    out = panel.approve(PLAN1, as_unverified=True)
    assert out['error'] is None, out['error']
    assert out['result']['kind'] == 'applied'
    assert all('record' in d for d in sent)

