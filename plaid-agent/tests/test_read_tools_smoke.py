"""Every read tool, on both paths, with every enum value its schema declares.

Sixty-four IGT tool bodies and twenty-six UD ones, and nothing called most of
them. UMR joined the sweep in 2026-09, having been outside it since it was
built. The ones that failed, failed as Python: a variable bound on one branch
and read on another answered "what are the commonest forms?" with
UnboundLocalError, and it shipped because no test had ever asked that question.

A refusal is an answer here: ToolError and ValueError are how a tool says no
to the model. Anything else is a fault in the tool, so the calls go through
the implementations rather than ``call_tool``, which turns every exception
into text and would hide exactly what this is looking for.

In one document with an engine that answers from the fixture (igt's is the
session's core, ``live.answer``), and project-wide with an engine that answers
nothing, the state the tools handle worst. Arguments come from each tool's own
schema, so a new enum value is covered the day it is added.
"""

import sys

import pytest

sys.path.insert(0, 'tests')

from file_fixtures import WORDLIST, attached  # noqa: E402
from plaid_agent.core.tools import ToolError  # noqa: E402
from plaid_agent.igt.toolkit import (TOOLS as IGT_TOOLS, WRITE_TOOLS as IGT_WRITES,  # noqa: E402
                                     _IMPL as IGT_IMPL)
from plaid_agent.ud.toolkit import (TOOLS as UD_TOOLS, WRITE_TOOLS as UD_WRITES,  # noqa: E402
                                    _IMPL as UD_IMPL)
from plaid_agent.umr.toolkit import (TOOLS as UMR_TOOLS, WRITE_TOOLS as UMR_WRITES,  # noqa: E402
                                     _IMPL as UMR_IMPL)

REFUSALS = (ToolError, ValueError)

# A value for every parameter a read tool requires or declares an enum for.
IGT_ARGS = {'title': 'Glossing', 'document': 'Text 1', 'pattern': 'a', 'field': 'Gloss', 'sequence': [{'Gloss': 'ERG'}], 'code': 'print(1)',
            'indexes': [1], 'query': {'find': ['?t'], 'where': [['token', '?t', {'layer': 'words'}]]},
            'name': 'wordlist.csv', 'items': [{'document': 'Text 1', 'sentences': ['s1']}]}
UD_ARGS = {'title': 'Glossing', 'document': 'Viaje', 'pattern': 'a', 'field': 'lemma', 'what': 'lemma', 'indexes': [1], 'code': 'print(1)',
           'query': {'find': ['?t'], 'where': [['token', '?t', {'layer': 'words'}]]},
           'name': 'wordlist.csv'}
UMR_ARGS = {'title': 'Aspect', 'document': 'Story', 'pattern': 'dog', 'what': 'concept',
            'kind': 'ungraphed', 'where': 'words', 'indexes': [1], 'code': 'print(1)',
            'query': {'find': ['?t'], 'where': [['token', '?t', {'layer': 'words'}]]},
            'name': 'wordlist.csv'}

SKIP = ('web_search', 'read_url')   # the network is not the tools' contract

# Arguments a tool needs to do anything, where its schema requires none or the
# shared value above means nothing to it (grew_search's pattern is Grew, not a
# substring). Without them the tool refuses every call, which the sweep accepts
# as an answer and which leaves its body unrun (see
# test_every_read_tool_answered_at_least_once).
EXTRA = {'igt': {'analyses_of': {'forms': ['gam']}, 'lexicon_entry': {'entry_form': 'gam#1'},
                 'propose_job': {'action': 'help', 'documents': ['all'],
                                 'brief': 'Gloss every word.'},
                 'search_pattern': {'action': 'show', 'pattern': 'w[form="gam"]'},
                 # No job: the project's jobs (a section narrowed by a
                 # document needs a job, which the fixture has none of).
                 'read_job': {'document': None}},
         'ud': {'grew_search': {'pattern': 'pattern { V [upos=VERB] }'}},
         'umr': {'find_nodes': {'concept': 'dog'}}}


def _cases(tools, write_tools, values, in_document: bool, extra=None):
    """(name, args) per read tool, once per enum value, with or without a
    document. A tool that does not take one is listed once either way."""
    out, seen = [], set()
    for t in tools:
        f = t['function']
        name = f['name']
        if name in write_tools or name in SKIP:
            continue
        params = f.get('parameters') or {}
        props = params.get('properties') or {}
        base = dict((extra or {}).get(name) or {})
        for k in params.get('required') or []:
            assert k in base or k in values, f'{name} requires "{k}" and this test has no value for it'
            base.setdefault(k, values.get(k))
        if 'document' in props and 'document' not in base:
            if in_document:
                base['document'] = values['document']
        elif in_document:
            continue   # nothing new to try: the same call as the other pass
        enums = {k: v['enum'] for k, v in props.items() if isinstance(v, dict) and v.get('enum')}
        for args in ([base] if not enums else
                     [{**base, k: v} for k, vals in enums.items() for v in vals]):
            key = (name, tuple(sorted(args)), tuple(str(v) for v in args.values()))
            if key not in seen:
                seen.add(key)
                out.append((name, args))
    return out


# Which tools actually ANSWERED, per app. A refusal is a legitimate answer to
# one call, so it cannot fail a case on its own; but a tool that refuses every
# call the sweep makes has not been exercised at all, and the whole suite of
# 106 cases could have gone green having run no tool body. The last test here
# holds every read tool to answering at least once.
ANSWERED: dict = {'igt': set(), 'ud': set(), 'umr': set()}


def _run(app, impl, ws, name, args):
    try:
        answer = impl[name](ws, **args)
    except REFUSALS:
        return          # a refusal is an answer to THIS call
    assert isinstance(answer, str), f'{name} answered with {type(answer).__name__}'
    ANSWERED[app].add(name)


def _empty_engine(client):
    """An engine answering every query with nothing: a real state (an empty
    project, a pattern that matches nothing) and the one the two paths
    disagree about most."""
    client.query = lambda body: {'return': body.get('return'), 'columns': [], 'results': [],
                                 'count': 0, 'truncated': False}
    return client


def _igt(empty_engine: bool = False):
    # FakeClient, not FakeClient: it serves the comments table, the audit
    # windows and the restore dry run, so those tool bodies actually run.
    from fixtures import project_raw, document_raw, lexicon_raw
    from fixtures import FakeClient
    from plaid_agent.igt.project import load_project
    from plaid_agent.igt.workspace import Workspace
    c = FakeClient(project=project_raw(), documents={'d1': document_raw()}, lexicon=lexicon_raw(),
                  comments=[{'id': 'c1', 'document_id': 'd1', 'entity_type': 'document', 'entity_id': 'd1',
                             'body': 'a note', 'created_at': '2026-09-01T10:00:00Z',
                             'updated_at': '2026-09-01T10:00:00Z', 'author_id': 'a@b.com'}])
    if empty_engine:
        _empty_engine(c)
    w = Workspace(c, load_project(c, 'p1'))
    # A file on the conversation, so read_file has something to read: its
    # refusal when nothing is attached would otherwise count as an answer and
    # leave the body unrun.
    w.files = attached(('wordlist.csv', WORDLIST))
    return w


def _ud(empty_engine: bool = False):
    # This app's FakeClient, whose audit log names this project's document: the
    # other app's named a document the UD project does not have, so the history
    # tools answered "nothing has changed" and the sweep took it for an answer.
    from ud_fixtures import FakeClient, project_raw, document_raw
    from plaid_agent.ud.project import load_project
    from plaid_agent.ud.tools import Workspace
    c = FakeClient(project=project_raw(), documents={'ud1': document_raw()},
                  comments=[{'id': 'c1', 'document_id': 'ud1', 'entity_type': 'document', 'entity_id': 'ud1',
                             'body': 'a note', 'created_at': '2026-09-01T10:00:00Z',
                             'updated_at': '2026-09-01T10:00:00Z', 'author_id': 'a@b.com'}])
    if empty_engine:
        _empty_engine(c)
    w = Workspace(c, load_project(c, 'p1'))
    w.files = attached(('wordlist.csv', WORDLIST))
    return w


def _umr(empty_engine: bool = False):
    from umr_fixtures import FakeClient, project_raw, document_raw
    from plaid_agent.umr.project import load_project
    from plaid_agent.umr.tools import Workspace
    c = FakeClient(project=project_raw(), documents={'umr1': document_raw()},
                  comments=[{'id': 'c1', 'document_id': 'umr1', 'entity_type': 'document',
                             'entity_id': 'umr1', 'body': 'a note',
                             'created_at': '2026-09-01T10:00:00Z',
                             'updated_at': '2026-09-01T10:00:00Z', 'author_id': 'a@b.com'}])
    if empty_engine:
        _empty_engine(c)
    w = Workspace(c, load_project(c, 'mp1'))
    w.files = attached(('wordlist.csv', WORDLIST))
    return w


def _ids(cases):
    return [f'{n}-{"-".join(f"{k}={v}" for k, v in sorted(a.items()) if isinstance(v, str))}'
            for n, a in cases]


IGT_IN_DOC = _cases(IGT_TOOLS, IGT_WRITES, IGT_ARGS, in_document=True, extra=EXTRA['igt'])
IGT_PROJECT = _cases(IGT_TOOLS, IGT_WRITES, IGT_ARGS, in_document=False, extra=EXTRA['igt'])
UD_IN_DOC = _cases(UD_TOOLS, UD_WRITES, UD_ARGS, in_document=True, extra=EXTRA['ud'])
UD_PROJECT = _cases(UD_TOOLS, UD_WRITES, UD_ARGS, in_document=False, extra=EXTRA['ud'])
UMR_IN_DOC = _cases(UMR_TOOLS, UMR_WRITES, UMR_ARGS, in_document=True, extra=EXTRA['umr'])
UMR_PROJECT = _cases(UMR_TOOLS, UMR_WRITES, UMR_ARGS, in_document=False, extra=EXTRA['umr'])


@pytest.mark.parametrize('name,args', IGT_IN_DOC, ids=_ids(IGT_IN_DOC))
def test_igt_read_tools_in_one_document(name, args):
    _run('igt', IGT_IMPL, _igt(), name, args)


@pytest.mark.parametrize('name,args', IGT_PROJECT, ids=_ids(IGT_PROJECT))
def test_igt_read_tools_project_wide(name, args):
    _run('igt', IGT_IMPL, _igt(empty_engine=True), name, args)


@pytest.mark.parametrize('name,args', UD_IN_DOC, ids=_ids(UD_IN_DOC))
def test_ud_read_tools_in_one_document(name, args):
    _run('ud', UD_IMPL, _ud(), name, args)


@pytest.mark.parametrize('name,args', UD_PROJECT, ids=_ids(UD_PROJECT))
def test_ud_read_tools_project_wide(name, args):
    _run('ud', UD_IMPL, _ud(empty_engine=True), name, args)


@pytest.mark.parametrize('name,args', UMR_IN_DOC, ids=_ids(UMR_IN_DOC))
def test_umr_read_tools_in_one_document(name, args):
    _run('umr', UMR_IMPL, _umr(), name, args)


@pytest.mark.parametrize('name,args', UMR_PROJECT, ids=_ids(UMR_PROJECT))
def test_umr_read_tools_project_wide(name, args):
    _run('umr', UMR_IMPL, _umr(empty_engine=True), name, args)


@pytest.mark.parametrize('app,name,message', [('igt', 'Text 1', 'Assistant: 2 field values'),
                                              ('ud', 'Viaje', 'Assistant: 2 field values'),
                                              ('umr', 'Story', 'Assistant: 2 concepts')])
def test_the_history_a_sweep_case_reads_actually_holds_a_change(app, name, message):
    """A sweep case takes any string for an answer, and "nothing has changed
    here" is a string. UD's fixture client carried the other app's audit log,
    which named a document this project does not have, so recent_changes ran
    its empty branch in every one of those cases and nothing said so.
    """
    ws, impl = {'igt': (_igt, IGT_IMPL), 'ud': (_ud, UD_IMPL), 'umr': (_umr, UMR_IMPL)}[app]
    out = impl['recent_changes'](ws(), document=name)
    assert 'Luke G' in out and message in out and name in out


def test_the_sweep_actually_covers_the_read_tools():
    """Without this the test above is green on an empty case list."""
    for cases, tools, writes, least in ((IGT_PROJECT, IGT_TOOLS, IGT_WRITES, 20),
                                        (UD_PROJECT, UD_TOOLS, UD_WRITES, 12),
                                        (UMR_PROJECT, UMR_TOOLS, UMR_WRITES, 12)):
        reads = {t['function']['name'] for t in tools} - set(writes) - set(SKIP)
        assert {n for n, _ in cases} == reads
        assert len(cases) >= least


# A tool that cannot answer in this fixture, with the reason. Keep it short:
# every name here is a tool body the sweep does not actually run.
NEVER_ANSWERS = {
    # run_code and code_help: the sandbox worker binary is not on every machine.
    'igt': {'run_code', 'code_help'},
    'ud': {'run_code', 'code_help'},
    'umr': {'run_code', 'code_help'},
}


def test_every_read_tool_answered_at_least_once():
    """Without this the sweep is green when every case refuses.

    The cases go through the implementations rather than through call_tool, so
    an exception fails them; but a REFUSAL is caught, and a tool that refuses
    everything the sweep asks has had none of its body run. That is the shape
    the sweep exists to catch, so it is asserted rather than assumed.

    A tool no case of this run has answered yet gets its cases run here, so
    the verdict is the same alone, in any order, or after the whole sweep
    (which leaves nothing to run).
    """
    sweeps = {'igt': (IGT_IMPL, ((IGT_PROJECT, lambda: _igt(empty_engine=True)), (IGT_IN_DOC, _igt))),
              'ud': (UD_IMPL, ((UD_PROJECT, lambda: _ud(empty_engine=True)), (UD_IN_DOC, _ud))),
              'umr': (UMR_IMPL, ((UMR_PROJECT, lambda: _umr(empty_engine=True)), (UMR_IN_DOC, _umr)))}
    for app, tools, writes in (('igt', IGT_TOOLS, IGT_WRITES), ('ud', UD_TOOLS, UD_WRITES),
                               ('umr', UMR_TOOLS, UMR_WRITES)):
        reads = {t['function']['name'] for t in tools} - set(writes) - set(SKIP)
        impl, groups = sweeps[app]
        for cases, workspace in groups:
            for name, args in cases:
                if name not in ANSWERED[app] and name not in NEVER_ANSWERS[app]:
                    _run(app, impl, workspace(), name, args)
        silent = reads - ANSWERED[app] - NEVER_ANSWERS[app]
        assert not silent, (f'{app}: these read tools refused every call the sweep made, so none of '
                            f'their bodies ran: {sorted(silent)}')
