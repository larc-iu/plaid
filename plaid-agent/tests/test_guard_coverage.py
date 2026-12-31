"""Every tool that can add to a plan reaches the refusals a plan owes.

A guard written once, in a helper, and reached by only some of its callers is
the failure this package has had most often: the tests cover the guarded path
and pass, so the hole is invisible. These sweep the whole tool table instead of
naming the tools somebody remembered.
"""

import sys

import pytest

sys.path.insert(0, 'tests')

from plaid_agent.igt.toolkit import WRITE_TOOLS as IGT_WRITE, call_tool as igt_call  # noqa: E402
from plaid_agent.ud.toolkit import WRITE_TOOLS as UD_WRITE, call_tool as ud_call  # noqa: E402

# Enough of each tool's arguments to get past its own argument checks and reach
# the plan. A tool that refuses for some other reason is still a pass: what is
# asserted is that nothing joins the plan, not which sentence comes back.
IGT_ARGS = {'document': 'Text 1', 'ref': 's1.w1', 'refs': ['s1.w1'], 'field': 'Gloss', 'value': 'x',
            'pattern': 'gam', 'replacement': 'y', 'form': 'gam', 'new_form': 'z', 'name': 'New',
            'text': 'a b c', 'body': 'a note', 'as_of': '2026-01-01T00:00:00Z', 'at': 2,
            'before_word': 2, 'entry_form': 'gam', 'keep_form': 'gam', 'remove_form': 'Ali',
            'morphemes': [{'form': 'gam'}], 'sequence': [{'Gloss': 'ERG'}], 'indexes': [1],
            'orthography': 'IPA', 'target': 'IPA', 'source': 'baseline', 'forms': ['a', 'b'],
            'gloss': 'fish', 'number': 1, 'index': 0, 'type': 'stem', 'entry_id': 'vi-gam',
            'scope': 'word', 'documents': ['all'], 'fields': {'gloss': 'x'}, 'order': ['1', '2'], 'new_name': 'Renamed',
            'sentences': [{'ref': 's1', 'words': ['Ali-di gam-x', 'a', 'b']}]}
UD_ARGS = {'document': 'Viaje', 'ref': 's1.w2', 'refs': ['s1.w2'], 'field': 'lemma', 'value': 'x',
           'pattern': 'mar', 'replacement': 'y', 'head': 1, 'deprel': 'obj', 'feature': 'Number',
           'body': 'a note', 'as_of': '2026-01-01T00:00:00Z', 'forms': ['a', 'b'],
           'documents': ['Viaje'], 'language': 'es', 'indexes': [1]}

# Where the shared values above do not reach the plan (a reference of the
# wrong shape, an entry that needs telling apart from its homograph).
IGT_OVERRIDES = {
    'respell': {'ref': 's1.w1', 'new_text': 'Ali-du'},
    'set_morpheme': {'ref': 's1.w1.m1', 'form': 'Ali'},
    'merge_sentences': {'ref': 's2'},
    'split_sentence': {'ref': 's1', 'before_word': 2},
    'retype_sentence': {'ref': 's1', 'text': 'Ali-di gam akunax.'},
    'delete_sentence': {'refs': ['s1']},
    'merge_words': {'refs': ['s1.w1', 's1.w2']},
    'link_phrase': {'refs': ['s1.w1', 's1.w2']},
    'unlink_phrase': {'refs': ['s1.w2', 's1.w3']},
    'make_sense_of': {'under_id': 'vi-ali', 'entry_id': 'vi-gam'},
    'merge_entries': {'keep_id': 'vi-gam', 'remove_id': 'vi-ali'},
    'set_document_metadata': {'field': 'Date', 'value': '2021'},
    'confirm': {'documents': ['all']},
}
UD_OVERRIDES = {}

# A tool with several actions is swept once per action that plans, each with
# the arguments it takes (R35 folded the sense tree and the guidelines into one
# tool each).
_GUIDELINE_ACTIONS = [{'action': 'add', 'title': 'Loanwords', 'body': 'Not segmented.'}]
ACTIONS = {
    'senses': [{'action': 'add', 'entry_id': 'vi-gam', 'fields': {'gloss': 'x'}},
               {'action': 'move', 'entry_id': 'vi-gam', 'number': 1},
               {'action': 'free', 'entry_id': 'vi-gam'},
               {'action': 'order_homographs', 'entry_id': 'vi-gam', 'order': ['2', '1']},
               {'action': 'promote_example', 'entry_id': 'vi-ali', 'document': 'Text 1', 'ref': 's1.w1'},
               {'action': 'remove_example', 'entry_id': 'vi-gam', 'index': 0}],
    'guidelines': _GUIDELINE_ACTIONS,
    'grammar_note': [{'action': 'create_note', 'text': 'Case', 'claims': [{'text': 'Ergative subjects.'}]}],
    'tagsets': [{'action': 'edit', 'tagset': 'Leipzig', 'changes': {'add': ['NOM']}}],
}

IGT_RESTORE = {'kind': 'restore_document', 'document_id': 'd1', 'as_of': '2026-01-01T00:00:00Z',
               'doc': 'd1', 'label': 'Text 1: restore'}
UD_RESTORE = {'kind': 'restore_document', 'document_id': 'ud1', 'as_of': '2026-01-01T00:00:00Z',
              'label': 'restore "Viaje"'}


def _igt_ws():
    from fixtures import project_raw, document_raw, lexicon_raw
    from fixtures import FakeClient
    from plaid_agent.igt.project import load_project
    from plaid_agent.igt.workspace import Workspace
    project = {**project_raw(), 'maintainers': ['a@b.com']}
    c = FakeClient(project=project, documents={'d1': document_raw()}, lexicon=lexicon_raw(),
                   restore_summary=None)
    ws = Workspace(c, load_project(c, 'p1'))
    # Whose notes grammar_note reads: without a person it refuses every
    # action. A maintainer, since the fields and tagsets are theirs to change.
    ws.requester_id = 'a@b.com'
    return ws


def _ud_ws():
    from ud_fixtures import PID, FakeClient, project_raw, document_raw
    from plaid_agent.ud.project import load_project
    from plaid_agent.ud.tools import Workspace
    c = FakeClient(project=project_raw(), documents={'ud1': document_raw()}, restore_summary=None)
    return Workspace(c, load_project(c, PID))


def _args(tool, tools, values, overrides):
    if isinstance(tool, tuple):
        return dict(ACTIONS[tool[0]][tool[1]])
    spec = next(t['function'] for t in tools if t['function']['name'] == tool)
    props = (spec.get('parameters') or {}).get('properties') or {}
    return {**{k: values[k] for k in props if k in values}, **overrides.get(tool, {})}


def _name(tool):
    return tool[0] if isinstance(tool, tuple) else tool


def _write_tools(app):
    if app == 'igt':
        from plaid_agent.igt.toolkit import TOOLS
        names = IGT_WRITE
    else:
        from plaid_agent.ud.toolkit import TOOLS
        names = UD_WRITE
    out = []
    for name in sorted(names):
        out += [(name, i) for i in range(len(ACTIONS[name]))] if name in ACTIONS else [name]
    return out, TOOLS


IGT_TOOLS, IGT_TABLE = _write_tools('igt')
UD_TOOLS, UD_TABLE = _write_tools('ud')

# A tool that only ever takes changes OUT of the plan. It is a write tool by
# the table's reckoning (its description starts with PLAN:), and refusing it
# beside a restore would leave the model no way to drop the restore.
TAKES_AWAY = {'discard_plan'}


@pytest.mark.parametrize('tool', IGT_TOOLS, ids=[str(t) for t in IGT_TOOLS])
def test_no_igt_tool_joins_a_plan_that_holds_a_restore(tool):
    if tool in TAKES_AWAY:
        pytest.skip('it only removes changes')
    ws = _igt_ws()
    ws.ops.append(dict(IGT_RESTORE))
    igt_call(ws, _name(tool), _args(tool, IGT_TABLE, IGT_ARGS, IGT_OVERRIDES))
    assert ws.ops == [IGT_RESTORE], f'{tool} added to a plan holding a restore'


@pytest.mark.parametrize('tool', UD_TOOLS, ids=[str(t) for t in UD_TOOLS])
def test_no_ud_tool_joins_a_plan_that_holds_a_restore(tool):
    if tool in TAKES_AWAY:
        pytest.skip('it only removes changes')
    ws = _ud_ws()
    ws.ops.append(dict(UD_RESTORE))
    ud_call(ws, _name(tool), _args(tool, UD_TABLE, UD_ARGS, UD_OVERRIDES))
    assert ws.ops == [UD_RESTORE], f'{tool} added to a plan holding a restore'


# UMR has no restore tool, so the two restore tests below run for the apps
# that have one. Listing umr here would run UD's branch under umr's name.
@pytest.mark.parametrize('app', ['igt', 'ud'])
def test_a_restore_does_not_join_a_plan_that_holds_anything(app):
    """The other half of the same rule. It used to live in the restore tool
    rather than in the funnel, so a second kind that owns its plan would have
    got one half by being declared and the other not at all."""
    ws, call = (_igt_ws(), igt_call) if app == 'igt' else (_ud_ws(), ud_call)
    ws.ops.append({'kind': 'set_span', 'layer_id': 'L', 'token_id': 'T', 'value': 'x', 'label': 'a value'})
    before = list(ws.ops)
    doc = 'Text 1' if app == 'igt' else 'Viaje'
    out = call(ws, 'restore_document', {'document': doc, 'as_of': '2026-01-01T00:00:00Z'})
    assert out.startswith('Error:') and 'plan of its own' in out
    assert ws.ops == before


def _restoring_ws(app):
    """A workspace whose server answers a restore dry run, so the tool really
    stages one (the fixtures above report nothing to restore)."""
    if app == 'igt':
        from fixtures import FakeClient, fake_ws
        return fake_ws(FakeClient()), igt_call, 'Text 1'
    from ud_fixtures import PID, ud_client
    from plaid_agent.ud.project import load_project
    from plaid_agent.ud.tools import Workspace
    c = ud_client()
    return Workspace(c, load_project(c, PID)), ud_call, 'Viaje'


@pytest.mark.parametrize('app', ['igt', 'ud'])
def test_a_second_restore_of_one_document_replaces_the_first(app):
    """The same gesture answered differently in the two apps. Both restore
    tools asked the funnel WITHOUT the op they were about to stage, so the
    early question was stricter than the real one: IGT refused a re-planned
    restore its own registry says SUPERSEDES the first, and UD's registry
    named no target at all, so a model correcting an as_of it had just planned
    had to discard the plan to do it."""
    ws, call, doc = _restoring_ws(app)
    first = call(ws, 'restore_document', {'document': doc, 'as_of': '2026-09-05T18:45:49Z'})
    assert not first.startswith('Error:'), first
    second = call(ws, 'restore_document', {'document': doc, 'as_of': '2026-09-06T09:00:00Z'})
    assert not second.startswith('Error:'), second
    assert [op['kind'] for op in ws.ops] == ['restore_document']
    assert ws.ops[0]['as_of'] == '2026-09-06T09:00:00Z'
    # And the exclusivity still holds: nothing else joins the plan it owns.
    out = call(ws, 'add_comment', {'document': doc, 'ref': 's1', 'body': 'a note'})
    assert out.startswith('Error:') and len(ws.ops) == 1


def test_the_sweep_found_the_write_tools():
    """Without this both sweeps are green on an empty tool list."""
    assert len(IGT_TOOLS) >= 30 and len(UD_TOOLS) >= 10
    assert 'restore_document' in IGT_TOOLS and 'restore_document' in UD_TOOLS


def _reached(app):
    """The write tools whose refusal is the one the funnel makes, rather than
    an argument check they never got past."""
    if app == 'igt':
        tools, table, args, over, ws_of, call = IGT_TOOLS, IGT_TABLE, IGT_ARGS, IGT_OVERRIDES, _igt_ws, igt_call
        restore, phrase = IGT_RESTORE, 'holds a restore'
    else:
        tools, table, args, over, ws_of, call = UD_TOOLS, UD_TABLE, UD_ARGS, UD_OVERRIDES, _ud_ws, ud_call
        restore, phrase = UD_RESTORE, 'restores a document'
    out = []
    for tool in tools:
        if tool in TAKES_AWAY:
            continue
        ws = ws_of()
        ws.ops.append(dict(restore))
        if phrase in call(ws, _name(tool), _args(tool, table, args, over)):
            out.append(tool)
    return out


# The write tools the sweep's fixtures do not take as far as the guard, each
# with what stops it first. Nothing here proves the guard holds for them.
NOT_REACHED = {
    'igt': {
        'confirm': 'the fixture document has nothing awaiting review',
        'discard_analysis': 'the fixture document has no machine analysis',
        'restore_document': 'the fixture reports nothing to restore',
        'sentence_links': 'the fixture project has no sentence-link layers',
        'unlink_phrase': 'the fixture document has no multi-word expression',
        'make_examples': 'the fixture entries have no text examples',
        ('senses', 'move'): 'the fixture lexicon has no senses',
        ('senses', 'free'): 'the fixture lexicon has no senses',
        ('senses', 'remove_example'): 'the fixture entries have no examples',
    },
    'ud': {
        'replace_in_field': 'the fake client runs no query',
        'restore_document': 'the fixture reports nothing to restore',
    },
}


@pytest.mark.parametrize('app', ['igt', 'ud'])
def test_the_write_tools_are_refused_by_the_funnel_itself(app):
    """The sweep above passes for a tool that refused its own arguments and
    never reached the plan at all, so the ones that stop short are named. A
    new write tool whose arguments are not here fails until they are, or until
    it is listed with its reason, and one that starts to reach the guard comes
    off the list."""
    reached = _reached(app)
    tools = IGT_TOOLS if app == 'igt' else UD_TOOLS
    short = {(t[0], ACTIONS[t[0]][t[1]]['action']) if isinstance(t, tuple) else t
             for t in tools if t not in reached and t not in TAKES_AWAY}
    assert short == set(NOT_REACHED[app])


# --- UMR: the certain-delete refusal ------------------------------------------
#
# UMR has no restore, so the sweeps above do not reach it. The other refusal a
# plan owes IS its: a change to something the plan certainly deletes, refused
# as the plan is built rather than dropped from a card the user approved. A
# node delete takes the concept span, every relation on it and every
# document-level triple on it, so all three are what the guard has to see.

UMR_DELETE = {'kind': 'delete_node', 'document_id': 'umr1', 'sentence': 1, 'span_id': 'mc-d',
              'var': 's1d', 'token_ids': ['mn-2'], 'relation_ids': ['md-1', 'mr-1'],
              'staging': 'earlier', 'label': 'remove (s1d / dog)'}

# Each names something the delete above takes away: the node's concept span,
# the node as an end of a new triple, and the document-level triple the
# cascade removes.
UMR_CASES = [
    ('set_attributes', {'document': 'Story', 'sentence': 1, 'var': 's1d', 'line': ':polarity -'}),
    ('add_triple', {'document': 'Story', 'a': 's2t', 'rel': ':before', 'b': 's1d'}),
    ('delete_triple', {'document': 'Story', 'a': 's2t', 'rel': ':same-entity', 'b': 's1d'}),
]


@pytest.mark.parametrize('tool,args', UMR_CASES, ids=[t for t, _ in UMR_CASES])
def test_no_umr_tool_joins_a_plan_that_deletes_what_it_names(tool, args):
    from umr_fixtures import PID, umr_client
    from plaid_agent.umr.project import load_project
    from plaid_agent.umr.toolkit import call_tool
    from plaid_agent.umr.tools import Workspace
    c = umr_client()
    ws = Workspace(c, load_project(c, PID))
    ws.doc('Story')
    ws.ops.append(dict(UMR_DELETE))
    out = call_tool(ws, tool, args)
    assert out.startswith('Error:') and 'this plan deletes' in out, out
    assert ws.ops == [UMR_DELETE], f'{tool} added to a plan that deletes what it names'
