"""A time-aligned segment's provenance in the igt assistant (PROVAUDIT B2,
B5). A read shows the mark of a sentence's transcript after its time, and
load() gives each segment's state. A retype that changes a segment's words
stamps the segment as an edit in its Media row does: a verifier's approval
makes it the person's, a contributor's marks it contributed. A segment whose
words it did not change keeps its mark."""

import copy

import pytest

from fixtures import FakeClient, fake_ws
from test_retype_word_refs import _Server
from test_time_alignment import ALIGN, _aligned

from plaid_agent.core.bidi import for_model
from plaid_agent.igt.plan import execute_plan
from plaid_agent.igt.toolkit import call_tool

MACHINE = {'prov': 'inferred', 'provSource': 'service:igt:transcribe', 'provProb': 0.7}
WORDS = [(0, 6, 'w-1'), (7, 10, 'w-2'), (11, 16, 'w-3'), (16, 17, 'w-p')]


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
    assert '[s2] Gam-ar. @0:04.0-0:05.0\n' in out, out


def test_a_contributors_transcript_is_marked_contributed():
    c = _client({'a-3': {'prov': 'contributed', 'provSource': 'user:bob@x.com'}})
    out = for_model(call_tool(fake_ws(c), 'read_document', {'document': 'Text 1'}))
    assert '@0:04.0-0:05.0^' in out, out


def test_load_gives_each_segment_its_state():
    c = _client({'a-1': MACHINE})
    out = for_model(call_tool(fake_ws(c), 'run_code', {
        'code': 'print([g["review"] for g in load("Text 1")["segments"]])'}))
    assert "['machine', 'human', 'human']" in out, out


def _retyped(mode, contributor=None):
    c = _client({'a-1': MACHINE, 'a-2': MACHINE})
    _Server(c, WORDS)
    w = fake_ws(c)
    out = call_tool(w, 'retype_sentence', {'document': 'd1', 'ref': 's1', 'text': 'Ali-di gum akuna.'})
    assert out.startswith('Planned'), out
    execute_plan(c, copy.deepcopy(w.plan_payload()['ops']), source='service:igt:assist:x', label='l',
                 project=w.project, stamp_mode=mode, contributor=contributor)
    return dict(c.patches('tokens'))


def test_a_verifiers_retype_makes_the_segment_theirs():
    patched = _retyped('verified')
    assert set(patched) == {'a-1'}, patched
    cleared = {o['path'][0] for o in patched['a-1'] if o['op'] == 'delete'}
    assert {'prov', 'provSource', 'provProb'} <= cleared, patched


def test_a_contributors_retype_marks_the_segment_contributed():
    patched = _retyped('contributed', 'bob@x.com')
    assert set(patched) == {'a-1'}, patched
    assert {'op': 'set', 'path': ['prov'], 'value': 'contributed'} in patched['a-1'], patched
    assert {'op': 'set', 'path': ['provSource'], 'value': 'user:bob@x.com'} in patched['a-1'], patched


# --- a respelling (the coordinator's ruling, PROVFIX) -----------------------------------
#
# A respelling changes the text of the segment the word lies in, and a person's
# change of a segment's text counts it as checked: an approved respell stamps
# it in the same batch as the text, as the editor's respell, Bulk Edit and a
# Baseline save do, so a re-run of Transcribe keeps it.

def _respelled(mode, contributor=None):
    c = _client({'a-1': MACHINE, 'a-2': MACHINE})
    w = fake_ws(c)
    out = call_tool(w, 'respell', {'document': 'd1', 'ref': 's1.w2', 'new_text': 'gham'})
    assert out.startswith('Planned'), out
    execute_plan(c, copy.deepcopy(w.plan_payload()['ops']), source='service:igt:assist:x', label='l',
                 project=w.project, stamp_mode=mode, contributor=contributor)
    return dict(c.patches('tokens'))


def test_a_verifiers_respell_makes_the_segment_theirs():
    patched = _respelled('verified')
    assert set(patched) == {'a-1'}, patched
    cleared = {o['path'][0] for o in patched['a-1'] if o['op'] == 'delete'}
    assert {'prov', 'provSource', 'provProb'} <= cleared, patched


def test_a_contributors_respell_marks_the_segment_contributed():
    patched = _respelled('contributed', 'bob@x.com')
    assert set(patched) == {'a-1'}, patched
    assert {'op': 'set', 'path': ['prov'], 'value': 'contributed'} in patched['a-1'], patched


def test_a_respell_in_a_document_with_no_segments_writes_the_text_alone():
    c = FakeClient()
    w = fake_ws(c)
    call_tool(w, 'respell', {'document': 'd1', 'ref': 's1.w2', 'new_text': 'gham'})
    execute_plan(c, copy.deepcopy(w.plan_payload()['ops']), source='s', label='l', project=w.project,
                 stamp_mode='verified')
    assert [k for k in c.kinds if k not in ('operation', 'read')] == ['texts.update']


# A person's segment stays theirs under "Approve as unverified" and under a
# job: those modes restamp only unchecked machine work, and never put the
# job's id on a person's segment (PROVFIX fix round, S1).
MODES = [('verified', None), ('human', None), ('unverified', None), ('machine', None), ('contributed', 'bob@x.com')]


def _persons(tool, args, mode, contributor):
    c = _client({})
    if tool == 'retype_sentence':
        _Server(c, WORDS)
    w = fake_ws(c)
    out = call_tool(w, tool, args)
    assert out.startswith('Planned'), out
    execute_plan(c, copy.deepcopy(w.plan_payload()['ops']), source='service:igt:assist:x', label='l',
                 project=w.project, stamp_mode=mode, contributor=contributor,
                 detail={'job': 'j-1'} if mode == 'machine' else None)
    return dict(c.patches('tokens')).get('a-1')


@pytest.mark.parametrize('mode,contributor', MODES)
@pytest.mark.parametrize('tool,args', [
    ('respell', {'document': 'd1', 'ref': 's1.w2', 'new_text': 'gham'}),
    ('retype_sentence', {'document': 'd1', 'ref': 's1', 'text': 'Ali-di gum akuna.'})])
def test_a_persons_segment_is_never_made_machine_work(tool, args, mode, contributor):
    patch = _persons(tool, args, mode, contributor)
    if mode == 'contributed':
        assert {'op': 'set', 'path': ['prov'], 'value': 'contributed'} in patch, patch
    else:
        assert patch is None, patch


def test_a_jobs_respell_of_a_machine_segment_is_the_jobs():
    c = _client({'a-1': MACHINE})
    w = fake_ws(c)
    call_tool(w, 'respell', {'document': 'd1', 'ref': 's1.w2', 'new_text': 'gham'})
    execute_plan(c, copy.deepcopy(w.plan_payload()['ops']), source='service:igt:assist:x', label='l',
                 project=w.project, stamp_mode='machine', detail={'job': 'j-1'})
    patch = dict(c.patches('tokens'))['a-1']
    assert {'op': 'set', 'path': ['provDetail'], 'value': {'job': 'j-1'}} in patch, patch
