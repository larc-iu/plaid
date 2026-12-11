"""A time-aligned segment's provenance in the igt assistant (PROVAUDIT B5).
A read shows the mark of a sentence's transcript after its time, and load()
gives each segment's state."""

from fixtures import FakeClient, fake_ws
from test_time_alignment import ALIGN, _aligned

from plaid_agent.core.bidi import for_model
from plaid_agent.igt.toolkit import call_tool

MACHINE = {'prov': 'inferred', 'provSource': 'service:igt:transcribe', 'provProb': 0.7}


def _client(stamps):
    raw, doc = _aligned()
    for t in next(l for l in doc['text_layers'][0]['token_layers'] if l['id'] == ALIGN)['tokens']:
        t['metadata'].update(stamps.get(t['id'], {}))
    c = FakeClient(project=raw)
    c._documents['d1'] = doc
    return c


def test_a_read_marks_a_machine_transcript_after_its_time():
    c = _client({'a-1': MACHINE, 'a-2': {'prov': 'contributed', 'provSource': 'user:bob@x.com'}})
    out = for_model(call_tool(fake_ws(c), 'read_document', {'document': 'Text 1'}))
    assert '@0:00.5-0:03.2~' in out, out
    assert '@0:04.0-0:05.0\n' in out or '@0:04.0-0:05.0 ' in out or out.rstrip().endswith('@0:04.0-0:05.0'), out


def test_a_contributors_transcript_is_marked_contributed():
    c = _client({'a-3': {'prov': 'contributed', 'provSource': 'user:bob@x.com'}})
    out = for_model(call_tool(fake_ws(c), 'read_document', {'document': 'Text 1'}))
    assert '@0:04.0-0:05.0^' in out, out


def test_load_gives_each_segment_its_state():
    c = _client({'a-1': MACHINE})
    out = for_model(call_tool(fake_ws(c), 'run_code', {
        'code': 'print([g["review"] for g in load("Text 1")["segments"]])'}))
    assert "['machine', 'human', 'human']" in out, out
