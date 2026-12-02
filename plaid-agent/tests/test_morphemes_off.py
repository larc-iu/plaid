"""A project with "Enable morphemes" off (the morpheme layer's
``config.igt.showInAnalyze`` false and no morpheme field): the Analyze grid
draws no morpheme, so the assistant plans none. Its prompt says so in one
sentence, the tools that only segment are not offered and refuse when
called, a link of a word goes where the word's chip shows it from, reads
draw words as the grid does, and a job fills no segmentation. The rule is
igtConfig.js's ``morphemesEnabled``, word for word."""

import copy

import pytest

from fixtures import FakeClient, GLOSS, MORPH_LAYER, PID, VOCAB, document_raw, fake_ws, project_raw

from plaid_agent.core.tools import Refusal
from plaid_agent.igt import targets as tg
from plaid_agent.igt.project import MORPHEMES_OFF, MORPHEMES_OFF_SAID, load_project, morphemes_enabled
from plaid_agent.igt.prompt import build_job_prompt, build_system_prompt
from plaid_agent.igt.toolkit import MORPHEME_TOOLS, call_tool, tools_for


def off_project(stored=False):
    """The fixture's project with no morpheme field and "Enable morphemes"
    stored as ``stored`` (None: never set)."""
    raw = project_raw()
    morph = raw['text_layers'][0]['token_layers'][2]
    morph['span_layers'] = []
    if stored is not None:
        morph['config'] = {**morph['config'], 'igt': {'showInAnalyze': stored}}
    return raw


def off_document():
    """The fixture's document without morpheme values, and gam (s1.w2) with
    one stored morpheme linked to gam 'fish', as the app's auto-link leaves
    an unsegmented word: the link the word's chip shows with morphemes off.
    Ali-di (s1.w1) keeps its hidden segmentation and the link of -di."""
    raw = copy.deepcopy(document_raw())
    morph = raw['text_layers'][0]['token_layers'][2]
    morph['span_layers'] = []
    morph['vocabs'][0]['vocab_links'].append(
        {'id': 'l-gam', 'vocab_item': {'id': 'vi-gam', 'form': 'gam'}, 'tokens': ['m-2'],
         'metadata': {'prov': 'inferred', 'provSource': 'svc'}})
    return raw


def ws(stored=False):
    return fake_ws(FakeClient(project=off_project(stored), documents={'d1': off_document()}))


def refused(out):
    return isinstance(out, Refusal) and MORPHEMES_OFF in str(out)


# --- the rule ----------------------------------------------------------------------

def test_the_rule_is_the_apps():
    layer = {'id': MORPH_LAYER, 'config': {'igt': {'showInAnalyze': False}}, 'span_layers': []}
    assert morphemes_enabled(layer) is False
    # A morpheme field forces them on, whatever is stored.
    assert morphemes_enabled({**layer, 'span_layers': [{'config': {'igt': {'scope': 'Morpheme'}}}]}) is True
    # A word field does not.
    assert morphemes_enabled({**layer, 'span_layers': [{'config': {'igt': {'scope': 'Word'}}}]}) is False
    # Never set, or set to anything but false: on.
    assert morphemes_enabled({'id': MORPH_LAYER, 'config': {}}) is True
    assert morphemes_enabled({'id': MORPH_LAYER, 'config': {'igt': {'showInAnalyze': True}}}) is True
    # No morpheme layer: not enabled, and not "hidden" either (its own refusals).
    assert morphemes_enabled(None) is False


def test_project_reads_it():
    c = FakeClient(project=off_project())
    assert load_project(c, PID).morphemes_hidden
    assert not load_project(FakeClient(project=off_project(None)), PID).morphemes_hidden
    # The fixture has a morpheme field, which forces them on.
    raw = project_raw()
    raw['text_layers'][0]['token_layers'][2]['config']['igt'] = {'showInAnalyze': False}
    assert not load_project(FakeClient(project=raw), PID).morphemes_hidden


# --- the prompt and the tools --------------------------------------------------------

def test_prompt_says_so_once():
    w = ws()
    out = build_system_prompt(w.project)
    assert out.count(MORPHEMES_OFF_SAID) == 1
    assert 'set_analysis_for_form' not in out
    assert 'set_analysis (re)segments a word' not in out
    on = build_system_prompt(ws(None).project)
    assert MORPHEMES_OFF_SAID not in on and 'set_analysis_for_form' in on
    job = build_job_prompt(w.project)
    assert job.count(MORPHEMES_OFF_SAID) == 1 and 'set_analysis' not in job


def test_overview_says_so():
    w = ws()
    assert MORPHEMES_OFF_SAID in str(call_tool(w, 'project_overview', {}))


def test_morpheme_tools_not_offered():
    names = {t['function']['name'] for t in tools_for(ws())}
    assert not names & set(MORPHEME_TOOLS)
    assert 'link_entry' in names and 'set_field' in names
    # No description names a tool that is not offered.
    text = ' '.join(t['function']['description'] for t in tools_for(ws()))
    assert not any(n in text for n in MORPHEME_TOOLS)
    on = {t['function']['name'] for t in tools_for(ws(None))}
    assert set(MORPHEME_TOOLS) <= on


@pytest.mark.parametrize('name,args', [
    ('set_analysis', {'document': 'd1', 'ref': 's1.w2', 'morphemes': [{'form': 'ga'}, {'form': 'm'}]}),
    ('analyze_sentence', {'document': 'd1', 'sentences': [{'ref': 's2', 'words': ['Gam-ar fish-FOC']}]}),
    ('set_morpheme', {'document': 'd1', 'ref': 's1.w1.m2', 'type': 'enclitic'}),
    ('set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'form': 'Al'}),
    ('set_analysis_for_form', {'form': 'gam', 'morphemes': [{'form': 'ga'}, {'form': 'm'}]}),
    ('replace_in_field', {'field': 'morpheme form', 'pattern': 'di', 'replacement': 'de'}),
    ('link_entry', {'document': 'd1', 'refs': ['s1.w1.m2'], 'entry_form': 'Ali'}),
    ('unlink_entry', {'document': 'd1', 'refs': ['s1.w1.m2']}),
    ('confirm', {'document': 'd1', 'refs': ['s1.w2.m1']}),
])
def test_morpheme_writes_refused(name, args):
    w = ws()
    out = call_tool(w, name, args)
    assert refused(out), out
    assert w.ops == []


def test_guard_refuses_every_other_way_in():
    """What code's plan() or a rule could stage, refused where it is staged."""
    from plaid_agent.core.tools import ToolError
    w = ws()
    w.doc('d1')
    for op in ({'kind': 'set_morph_type', 'morpheme_id': 'm-1b', 'morph_type': 'stem'},
               {'kind': 'set_morpheme_form', 'morpheme_id': 'm-1b', 'form': 'de', 'restamp': True},
               {'kind': 'link', 'token_id': 'm-1a', 'item_id': 'vi-ali', 'new_entry_key': None,
                'existing_link_id': None, 'entry_form': 'Ali'},
               {'kind': 'link', 'token_id': 'virtual:w-3', 'item_id': 'vi-ali', 'new_entry_key': None,
                'existing_link_id': None, 'entry_form': 'Ali'},
               {'kind': 'unlink', 'link_id': 'l-2', 'token_id_hint': 'm-1b'}):
        with pytest.raises(ToolError, match='morphemes turned off'):
            w.guard_op({**op, 'label': 'x', 'doc': 'd1'})


def test_word_link_goes_on_the_word():
    w = ws()
    out = call_tool(w, 'link_entry', {'document': 'd1', 'refs': ['s1.w3'], 'entry_form': 'gam', 'entry_gloss': 'net'})
    assert not isinstance(out, Refusal), out
    assert [(o['kind'], o['token_id']) for o in w.ops] == [('link', 'w-3')]


def test_relink_replaces_the_link_the_word_shows():
    """gam's link sits on its only morpheme: a relink of the word replaces
    it there, never a second link on the word beside it."""
    w = ws()
    out = call_tool(w, 'link_entry', {'document': 'd1', 'refs': ['s1.w2'], 'entry_form': 'gam', 'entry_gloss': 'net'})
    assert not isinstance(out, Refusal), out
    [op] = w.ops
    assert (op['token_id'], op['existing_link_id'], op['item_id']) == ('m-2', 'l-gam', 'vi-gam2')
    # Linked back to the entry it shows: nothing to do.
    w2 = ws()
    call_tool(w2, 'link_entry', {'document': 'd1', 'refs': ['s1.w2'], 'entry_form': 'gam', 'entry_gloss': 'fish'})
    assert w2.ops == []


def test_unlink_takes_the_link_the_word_shows():
    w = ws()
    out = call_tool(w, 'unlink_entry', {'document': 'd1', 'refs': ['s1.w2']})
    assert not isinstance(out, Refusal), out
    assert [(o['kind'], o['link_id']) for o in w.ops] == [('unlink', 'l-gam')]


def test_confirm_and_discard_take_the_shown_link_only():
    w = ws()
    call_tool(w, 'confirm', {'document': 'd1', 'refs': ['s1.w2']})
    [op] = w.ops
    assert op['link_ids'] == ['l-gam'] and op['token_ids'] == []
    w = ws()
    call_tool(w, 'discard_analysis', {'document': 'd1', 'refs': ['s1.w2']})
    [op] = w.ops
    assert op['link_ids'] == ['l-gam'] and op['morpheme_ids'] == [] and op['renumber'] == []
    assert 'segmentation' not in op['label']


def test_reads_draw_words_as_the_grid_does():
    w = ws()
    out = str(call_tool(w, 'read_document', {'document': 'd1'}))
    # The words of s1, in order.
    w1, w2, w3 = [x.strip() for x in out.splitlines() if x.strip()[:1] == 'w'][:3]
    assert 'seg=' not in out and 'mlinks=' not in out
    # The word's own link, and the link gam shows from its only morpheme.
    assert w1.startswith('w1 Ali-di') and 'link=Ali' in w1
    assert w2.startswith('w2 gam') and 'link=gam' in w2
    assert 'link=' not in w3
    # With morphemes on, the same document shows them.
    on = str(call_tool(ws(None), 'read_document', {'document': 'd1'}))
    assert 'seg=' in on and 'mlinks=' in on


# --- jobs ---------------------------------------------------------------------------

def test_a_job_fills_no_segmentation():
    w = ws()
    ids = [t.id for t in tg.fillable(w.project)]
    assert tg.SEGMENTATION not in ids and GLOSS in ids
    # A plan that names it keeps none of it.
    assert [t.id for t in tg.of_ids(w.project, [tg.SEGMENTATION, GLOSS])] == [GLOSS]
    assert tg.SEGMENTATION in [t.id for t in tg.fillable(ws(None).project)]


def test_a_piece_of_a_job_is_offered_no_morpheme_tool():
    from plaid_agent.igt.toolkit import job_piece_tools
    w = ws()
    names = {t['function']['name'] for t in job_piece_tools(w)}
    assert not names & set(MORPHEME_TOOLS)


def test_harmonize_rewrites_nothing():
    """Harmonize compares a form's analyses by their morphemes, which with
    morphemes off a job writes none of: two analyses of "ka" the job left
    stay as they are, and nothing is written."""
    from job_fixtures import JobClient, document, job_project, recorded, runner, start
    p = job_project()
    morph = p['text_layers'][0]['token_layers'][2]
    morph['span_layers'] = []
    morph['config'] = {**morph['config'], 'igt': {'showInAnalyze': False}}
    words = [('ka', [('ka', 'go')], 'J'), ('ka', [('ka', 'go')], 'J'), ('ka', [('ka', 'come')], 'J')]
    client = JobClient({'d1': document('d1', 'Story', [{'words': words}])}, project=p)
    job = start(client, id='J')
    job.update_row('d1', state='done')
    recorded(job)
    before = len(client.calls)
    out = runner(job).harmonize(job)
    assert out == {'changed': [], 'left': []}
    assert not [c for c in client.calls[before:] if c[0].startswith(('spans', 'tokens', 'batch'))]
