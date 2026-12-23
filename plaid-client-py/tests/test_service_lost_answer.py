"""A service request whose answer went missing (a proxy's 502 or 504, a
dropped connection) may well have been taken and run. It is not reported
failed: it is still running, and a request whose id is known is rejoined.
One the server answers it does not have is over (core-users-services-r5#1).
Mirrors the JS ``serviceLostAnswer.test.js``."""

import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'src'))

from plaid_client import services as svc_mod  # noqa: E402
from plaid_client.http import PlaidAPIError  # noqa: E402


class Client:
    base_url = 'http://plaid.test'
    token = 't'


class Status:
    def __init__(self, status):
        self.status_code = status
        self.ok = False
        self.text = 'Bad Gateway'

    def close(self):
        pass


class Stream:
    status_code = 200
    ok = True
    raw = None

    def __init__(self, events):
        self.events = events

    def iter_lines(self, decode_unicode=True):
        for event, data in self.events:
            yield f'event: {event}'
            yield f'data: {data}'
            yield ''

    def close(self):
        pass


@pytest.fixture
def server(monkeypatch):
    """``answers['submit']`` and ``answers['attach']`` are lists of answers, one
    per call: a status, an exception to raise, or a list of SSE events."""
    answers = {'submit': [], 'attach': []}
    calls = []

    def answer(kind):
        calls.append(kind)
        a = answers[kind].pop(0)
        if isinstance(a, Exception):
            raise a
        if isinstance(a, int):
            return Status(a)
        return Stream(a)

    monkeypatch.setattr(svc_mod.requests, 'post', lambda url, **kw: answer('submit'))
    monkeypatch.setattr(svc_mod.requests, 'get', lambda url, **kw: answer('attach'))
    monkeypatch.setattr(svc_mod, 'REJOIN_DELAYS_S', (0, 0, 0))
    return answers, calls


@pytest.mark.parametrize('status', [502, 504])
def test_a_lost_answer_with_no_request_id_is_still_running(server, status):
    answers, calls = server
    answers['submit'] = [status]
    with pytest.raises(PlaidAPIError) as e:
        svc_mod.request_service(Client(), 'p1', 's1', {}, timeout=5)
    assert e.value.pending is True and e.value.status == status
    assert calls == ['submit']


def test_a_502_on_a_request_whose_id_is_known_rejoins_it(server):
    answers, calls = server
    answers['submit'] = [502]
    answers['attach'] = [[('progress', '{"progress":{"percent":90}}'),
                          ('result', '{"data":{"tokens":355}}')]]
    progress = []
    out = svc_mod.request_service(Client(), 'p1', 's1', {}, timeout=5,
                                  on_progress=progress.append, request_id='r1')
    assert out == {'tokens': 355}
    assert progress == [{'percent': 90}]
    assert calls == ['submit', 'attach']


def test_a_rejoined_request_says_it_was_accepted(server):
    # Its submit's `accepted` went missing with the answer: the attach is the
    # first word that the server has it.
    answers, _ = server
    answers['submit'] = [502]
    answers['attach'] = [[('result', '{"data":{"ok":true}}')]]
    accepted = []
    svc_mod.request_service(Client(), 'p1', 's1', {}, timeout=5, request_id='r1',
                            on_accepted=accepted.append)
    assert accepted == ['r1']


def test_a_dropped_connection_rejoins_and_tries_again_when_the_rejoin_is_lost(server):
    answers, calls = server
    answers['submit'] = [ConnectionError('reset')]
    answers['attach'] = [504, [('result', '{"data":{"ok":true}}')]]
    out = svc_mod.request_service(Client(), 'p1', 's1', {}, timeout=5, request_id='r1')
    assert out == {'ok': True}
    assert calls == ['submit', 'attach', 'attach']


def _known(**kw):
    return svc_mod.request_service(Client(), 'p1', 's1', {}, timeout=5, request_id='r1', **kw)


def test_a_request_the_server_never_had_gives_the_first_error_as_the_end_of_it(server):
    answers, calls = server
    answers['submit'] = [502]
    answers['attach'] = [404, 404, 404]
    with pytest.raises(PlaidAPIError) as e:
        _known()
    assert e.value.status == 502 and not e.value.pending
    assert not getattr(e.value, 'request_gone', False)
    assert calls == ['submit', 'attach', 'attach', 'attach'], 'it may still be on its way in'


def test_a_request_found_on_a_later_rejoin_gives_its_result(server):
    answers, _ = server
    answers['submit'] = [ConnectionError('reset')]
    answers['attach'] = [404, [('result', '{"data":{"ok":true}}')]]
    assert _known() == {'ok': True}


def test_a_request_still_unanswered_at_the_end_stays_pending(server):
    answers, _ = server
    answers['submit'] = [502]
    answers['attach'] = [404, 404, 504]
    with pytest.raises(PlaidAPIError) as e:
        _known()
    assert e.value.status == 504 and e.value.pending is True


def test_a_request_the_server_took_and_forgot_is_over_at_the_first_404(server):
    # A restart: the stream names the request, then ends with no result.
    answers, calls = server
    answers['submit'] = [[('accepted', '{"request-id":"r1"}')]]
    answers['attach'] = [404]
    accepted = []
    with pytest.raises(RuntimeError) as e:
        _known(on_accepted=accepted.append)
    assert e.value.request_gone is True and not getattr(e.value, 'pending', False)
    assert calls == ['submit', 'attach'] and accepted == ['r1']


def test_a_server_error_is_the_end_of_it(server):
    answers, calls = server
    answers['submit'] = [500]
    with pytest.raises(PlaidAPIError) as e:
        svc_mod.request_service(Client(), 'p1', 's1', {}, timeout=5, request_id='r1')
    assert not getattr(e.value, 'pending', False)
    assert calls == ['submit']
