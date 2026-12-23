"""Sentences named past the most one read shows are named as not shown, never
dropped in silence."""

import pytest

from fixtures import FakeClient, document_raw, fake_ws
from plaid_agent.core import tools as core_tools
from plaid_agent.igt import reads
from plaid_agent.igt.toolkit import call_tool


@pytest.fixture
def one(monkeypatch):
    monkeypatch.setattr(core_tools, 'MAX_SENTENCES_PER_READ', 1)
    monkeypatch.setattr(reads, 'MAX_SENTENCES_PER_READ', 1)
    return fake_ws(FakeClient())


def test_read_document_names_what_it_left(one):
    out = call_tool(one, 'read_document', {'document': 'Text 1', 'sentences': ['s1', 's2', 's99']})
    assert 'Showing s1.' in out
    assert 's2 not shown: one call shows at most 1 sentences. Ask for them in another call.' in out
    assert 's99 not' not in out


def test_read_sentences_names_what_it_left(one):
    out = call_tool(one, 'read_sentences', {'items': [{'document': 'Text 1', 'sentences': [2, 1]}]})
    assert 'Showing s2.' in out and 'Not read, as they did not fit: "Text 1" s1.' in out


def test_a_read_within_the_cap_says_nothing_of_it():
    out = call_tool(fake_ws(FakeClient()), 'read_document', {'document': 'Text 1', 'sentences': [1, 2]})
    assert 'not shown' not in out.lower()


def test_ud_names_what_it_left(monkeypatch):
    from ud_fixtures import PID, ud_client
    from plaid_agent.ud.project import load_project
    from plaid_agent.ud.toolkit import call_tool as ud_call
    from plaid_agent.ud.workspace import Workspace
    monkeypatch.setattr(core_tools, 'MAX_SENTENCES_PER_READ', 1)
    c = ud_client()
    w = Workspace(c, load_project(c, PID))
    n = len(w.doc('Viaje').sentences)
    assert n > 1
    out = ud_call(w, 'read_document', {'document': 'Viaje', 'sentences': list(range(1, n + 1))})
    assert 's2' in out.split('not shown')[0].splitlines()[-1]
