"""A project with "Enable morphemes" off (the morpheme layer's
``config.igt.showInAnalyze`` false and no morpheme field): the Analyze grid
draws no morpheme, so the assistant plans none. Its prompt says so in one
sentence, the tools that only segment are not offered and refuse when
called, a link of a word goes where the word's chip shows it from, reads
draw words as the grid does, and a job fills no segmentation. The rule is
igtConfig.js's ``morphemesEnabled``, word for word."""

import copy
import re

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


# --- REV3-AGENT ----------------------------------------------------------------------

MACHINE = {'prov': 'inferred', 'provSource': 'svc'}


def stamped(link_machine=True, m2_machine=True, m1b_machine=False):
    """``off_document`` with gam's only morpheme m-2 machine-made when
    ``m2_machine``, its link machine-made or a person's, and Ali-di's
    hidden -di machine-made when ``m1b_machine``."""
    raw = off_document()
    morph = raw['text_layers'][0]['token_layers'][2]
    for t in morph['tokens']:
        if (t['id'] == 'm-2' and m2_machine) or (t['id'] == 'm-1b' and m1b_machine):
            t['metadata'] = {**(t.get('metadata') or {}), **MACHINE}
    for l in morph['vocabs'][0]['vocab_links']:
        if l['id'] == 'l-gam':
            l['metadata'] = dict(MACHINE) if link_machine else {}
    return raw


def ws_of(raw):
    return fake_ws(FakeClient(project=off_project(), documents={'d1': raw}))


def test_confirm_takes_the_shown_link_and_its_morphemes_own_mark():
    """S1: as the app's accept (_reviewableIdsOf with morphemes off)."""
    w = ws_of(stamped())
    call_tool(w, 'confirm', {'document': 'd1', 'refs': ['s1.w2']})
    [op] = w.ops
    assert op['link_ids'] == ['l-gam'] and op['token_ids'] == ['m-2']
    # The link a person's, its morpheme machine-made: the morpheme alone.
    w = ws_of(stamped(link_machine=False))
    call_tool(w, 'confirm', {'document': 'd1', 'refs': ['s1.w2']})
    [op] = w.ops
    assert op['link_ids'] == [] and op['token_ids'] == ['m-2']


def test_worklist_unverified_agrees_with_confirm():
    """S1: a hidden morpheme's mark is not listed (Ali-di's -di), the mark
    under a shown link is, and confirm takes what worklist lists."""
    w = ws_of(stamped(link_machine=False, m1b_machine=True))
    out = str(call_tool(w, 'worklist', {'kind': 'unverified', 'document': 'd1'}))
    assert 'gam' in out and 'ali' not in out.lower(), out
    w = ws_of(stamped(link_machine=False, m2_machine=False, m1b_machine=True))
    out = str(call_tool(w, 'worklist', {'kind': 'unverified', 'document': 'd1'}))
    assert 'gam' not in out and 'ali' not in out.lower(), out
    assert str(call_tool(w, 'confirm', {'document': 'd1', 'refs': ['s1.w1', 's1.w2']})).startswith('Nothing')


def test_discard_resets_the_shown_links_machine_morpheme_as_the_app_does():
    """N3: the link a person's, its morpheme machine-made: the app's
    discard resets the morpheme (analysisCopy.js discardWordAnalysis)."""
    w = ws_of(stamped(link_machine=False))
    call_tool(w, 'discard_analysis', {'document': 'd1', 'refs': ['s1.w2']})
    [op] = w.ops
    assert op['reset_first_id'] == 'm-2' and op['link_ids'] == [] and op['morpheme_ids'] == []
    assert 'segmentation' not in op['label'] and 'hidden morpheme' in op['label']


def test_worklist_unlinked_counts_the_shown_link():
    """S2: gam shows its morpheme's link, so it is linked."""
    w = ws()
    out = str(call_tool(w, 'worklist', {'kind': 'unlinked', 'document': 'd1'}))
    assert '\takuna\t' in out and '\tgam\t' not in out, out
    on = str(call_tool(ws(None), 'worklist', {'kind': 'unlinked', 'document': 'd1', 'level': 'word'}))
    assert '\tgam\t' in on, on


def test_worklist_by_morpheme_is_refused():
    """S5."""
    assert refused(call_tool(ws(), 'worklist', {'kind': 'unlinked', 'level': 'morpheme'}))


def test_the_code_view_draws_words_as_the_grid_does():
    """S2: the shown link is the word's, and no morpheme is listed."""
    from plaid_agent.igt.sandbox import api, view
    w = ws()
    doc = view(w.doc('d1'), w.project)
    w1, w2, w3 = doc['sentences'][0]['words'][:3]
    assert (w1['link'], w2['link'], w2['link_id'], w3['link']) == ('Ali', 'gam', 'vi-gam', None)
    assert all(x['morphemes'] == [] for x in (w1, w2, w3))
    # What code's load() hands it.
    loaded = api(w)['load']('d1')
    assert loaded['sentences'][0]['words'][1]['link'] == 'gam'
    on = ws(None)
    assert view(on.doc('d1'), on.project)['sentences'][0]['words'][1]['link'] is None


def test_respell_names_no_tool_that_is_not_offered():
    """S3: Ali-di's hidden forms are kept, and nothing is said of them."""
    out = str(call_tool(ws(), 'respell', {'document': 'd1', 'ref': 's1.w1', 'new_text': 'Aly-di'}))
    assert not refused(out) and 'set_analysis' not in out and 'Morpheme forms' not in out, out


def _every_prompt(project):
    from plaid_agent.igt.prompt import build_findings_prompt, build_plan_prompt, build_summary_prompt
    out = [build_system_prompt(project), build_system_prompt(project, web=True), build_plan_prompt(project),
           build_summary_prompt(project), build_findings_prompt(project)]
    targets = tg.fillable(project)
    for sentences in (False, True):
        for edits in (False, True):
            for findings in (False, True):
                out.append(build_job_prompt(project, sentences=sentences, edits_text=edits, findings=findings,
                                            targets=targets))
    for t in targets:
        out.append(build_job_prompt(project, sentences=True, targets=[t]))
    return out


def test_no_dropped_tool_is_named_in_any_prompt_or_description():
    """S3, S5: every prompt variant and every tool description offered with
    morphemes off, the chat's, a piece's and the planning context's."""
    from plaid_agent.igt.toolkit import job_plan_tools, job_piece_tools
    w = ws()
    for text in _every_prompt(w.project):
        assert not [n for n in MORPHEME_TOOLS if n in text], [n for n in MORPHEME_TOOLS if n in text]
    tools = list(tools_for(w)) + list(job_piece_tools(w)) + list(job_plan_tools(w))
    import json
    for t in tools:
        said = json.dumps(t['function'], ensure_ascii=False)
        assert not [n for n in MORPHEME_TOOLS if n in said], (t['function']['name'], said)
    descs = {t['function']['name']: t['function']['description'] for t in tools_for(w)}
    assert descs['link_entry'].startswith('PLAN: link words to a lexicon entry') and 'morpheme' not in descs['link_entry']
    assert 'morpheme' not in descs['confirm'] and 'morpheme' not in descs['split_word']
    # The worked examples, at word level.
    assert 'then staged their glosses with set_field and their links with link_entry' in build_system_prompt(w.project)
    assert 'You set the gloss of s6.w1 and of s6.w3' in build_job_prompt(w.project)


#: What may still be said of morphemes or segments with morphemes off: the
#: line saying they are off and the refusal naming it, the fixture's
#: guideline (a person's text), a lexicon entry's type (the lexicon shows it
#: whatever the setting), an entry address's segments, and a recording's
#: time segments.
_SAID_ANYWAY = (MORPHEMES_OFF_SAID, MORPHEMES_OFF, 'Loanwords are **not** segmented.', 'form, morph type, and',
                'type is the morph type', '"type" the morph type', 'One segment is a headword', '"segments"',
                'the segments inside it', 'the one segment around it')
_MORPHEME_WORDS = re.compile(r'morph|segment|\bmN\b|\.m\d|\.m[,"\]]|\bm\d,', re.I)


def _morpheme_words(text):
    for said in _SAID_ANYWAY:
        text = text.replace(said, '')
    return sorted({text[max(0, m.start() - 60):m.end() + 60] for m in _MORPHEME_WORDS.finditer(text)})


def test_nothing_offered_with_morphemes_off_speaks_of_morphemes():
    """Every prompt variant, every tool and argument description a chat, a
    piece (in sentences or not, editing the text or not) or the planning
    context is offered, and the code help, say nothing of morphemes or
    segmenting beyond the line that says they are off. A new text that does
    fails here, wherever it is added."""
    import json
    from plaid_agent.igt.toolkit import job_plan_tools, job_piece_tools
    w = ws()
    texts = {f'prompt {i}': p for i, p in enumerate(_every_prompt(w.project))}
    tools = {f'chat {t["function"]["name"]}': t for t in tools_for(w)}
    tools.update({f'plan {t["function"]["name"]}': t for t in job_plan_tools(w)})
    for edits in (False, True):
        for fills in ((), tg.fillable(w.project)):
            w.edits_text, w.in_sentences, w.fills = edits, bool(fills), list(fills)
            tools.update({f'piece {edits} {bool(fills)} {t["function"]["name"]}': t for t in job_piece_tools(w)})
    w.edits_text, w.in_sentences, w.fills = False, False, []
    texts.update({k: json.dumps(t['function'], ensure_ascii=False) for k, t in tools.items()})
    texts['code_help'] = str(call_tool(w, 'code_help', {}))
    found = {k: _morpheme_words(v) for k, v in texts.items()}
    assert not {k: v for k, v in found.items() if v}, {k: v for k, v in found.items() if v}
    # The same texts with morphemes on do speak of them: the scan reads them.
    on = ws(None)
    assert _morpheme_words(build_system_prompt(on.project)) and _morpheme_words(str(call_tool(on, 'code_help', {})))


def test_with_morphemes_on_every_cut_finds_its_text():
    """S3: a cut whose text moved fails, never silently cuts nothing."""
    from plaid_agent.igt.prompt import MORPHEMES_OFF_CHAT_CUTS, MORPHEMES_OFF_JOB_CUTS
    on = ws(None).project
    assert all(said in build_system_prompt(on) for said, _ in MORPHEMES_OFF_CHAT_CUTS)
    assert all(said in build_job_prompt(on) for said, _ in MORPHEMES_OFF_JOB_CUTS)
    from plaid_agent.igt.prompt import without_morphemes
    with pytest.raises(AssertionError):
        without_morphemes('a prompt that moved', ws().project)


def test_a_job_card_naming_segmentation_says_morphemes_are_off():
    """S4: never "deleted" or "gone"."""
    from plaid_agent.igt import jobread
    p = ws().project
    seg = {'fills': [{'id': tg.SEGMENTATION, 'name': 'segmentation'}], 'text': False}
    setup = tg.setup_of(p, seg)
    assert setup.targets == () and setup.gone == () and setup.all_gone
    assert setup.off == ({'id': tg.SEGMENTATION, 'name': 'segmentation'},)
    said = tg.said_setup(seg, off=[tg.SEGMENTATION])
    assert said == ('This job was set up to fill only "segmentation" (morphemes are turned off in this project\'s '
                    'settings). It may not edit the text.'), said
    plan = {'by': 'none', 'why': tg.MORPHEMES_OFF_REASON, 'off': seg['fills']}
    assert jobread.plan_line({'plan': plan}) == ("Morphemes are turned off in this project's settings, so this job's "
                                                 'segmentation was not done. Nothing was written.')
    # With other fills, the rest is filled and segmentation said apart.
    mixed = {'fills': [{'id': tg.SEGMENTATION, 'name': 'segmentation'}, {'id': GLOSS, 'name': 'Gloss'}],
             'text': False}
    setup = tg.setup_of(p, mixed)
    assert [t.id for t in setup.targets] == [GLOSS] and setup.gone == () and not setup.all_gone


def test_a_job_set_up_only_to_segment_ends_with_its_own_reason(monkeypatch):
    """S4, through the worker: its reason and plan row, and read_job."""
    from job_fixtures import JobClient
    from test_job_fields import role_document, role_project
    from test_job_setup import INSIDE, _planned, _written
    from plaid_agent.core.job import run_job
    from plaid_agent.igt import jobread
    from job_fixtures import runner
    p = role_project()
    morph = p['text_layers'][0]['token_layers'][2]
    morph['span_layers'] = []
    morph['config'] = {**morph['config'], 'igt': {'showInAnalyze': False}}
    client = JobClient({'d1': role_document()}, project=p)
    seg = {'fills': [{'id': tg.SEGMENTATION, 'name': 'segmentation'}], 'text': False}
    job, model = _planned(client, seg, [INSIDE], monkeypatch)
    finished = run_job(job, runner(job))
    assert finished['state'] == 'failed' and finished['reason'] == tg.MORPHEMES_OFF_REASON, finished
    plan = finished['report']['plan']
    assert plan['why'] == tg.MORPHEMES_OFF_REASON and plan['off'] == seg['fills'] and 'gone' not in plan
    assert model.calls == [] and not _written(client)
    said = jobread.summary({'id': job.id, 'state': 'failed', 'reason': tg.MORPHEMES_OFF_REASON, 'instructions': 'x',
                            'documents': [], 'setup': seg, 'report': finished['report']})
    assert tg.MORPHEMES_OFF_PLAN in said and 'deleted' not in said and 'gone' not in said, said


def test_split_and_merge_say_the_shown_link_goes():
    """N1: gam's link sits on its only morpheme, which a split or a merge
    deletes."""
    w = ws()
    call_tool(w, 'split_word', {'document': 'd1', 'ref': 's1.w2', 'at': 'ga'})
    [op] = w.ops
    assert op['label'].endswith('(the link "gam" shown on it goes)'), op['label']
    assert 'morpheme' not in op['label']
    w = ws()
    call_tool(w, 'merge_words', {'document': 'd1', 'refs': ['s1.w2', 's1.w3']})
    [op] = [o for o in w.ops if o['kind'] == 'merge_words']
    assert '(the link "gam" shown on these words goes)' in op['label'] and 'morpheme' not in op['label'], op['label']


# --- the reads (REV3-AGENT S5) --------------------------------------------------------
# Every read draws a word as the grid does with morphemes off: its word
# fields and the link its chip shows, and no segmentation, morpheme form,
# type, field or link. A read of morphemes alone is refused.

def stored():
    """``off_document`` with more the grid does not draw: Gam-ar (s2.w1)
    keeps its hidden segmentation Gam=ar with its first morpheme stored as
    "kam", which no word is spelled, and its -ar linked to the entry -di.
    gam (s1.w2) shows its only morpheme's link, Ali-di (s1.w1) its own."""
    raw = off_document()
    morph = raw['text_layers'][0]['token_layers'][2]
    for t in morph['tokens']:
        if t['id'] == 'm-4a':
            t['metadata'] = {**t['metadata'], 'form': 'kam'}
    morph['vocabs'][0]['vocab_links'].append(
        {'id': 'l-ar', 'vocab_item': {'id': 'vi-erg', 'form': '-di'}, 'tokens': ['m-4b']})
    return raw


def ws_stored(stored_off=False):
    return fake_ws(FakeClient(project=off_project(stored_off), documents={'d1': stored()}))


#: What no read may show with morphemes off: a segmentation, a morpheme
#: field or link, a morpheme reference, a slot, a hidden morpheme form.
SHOWS_MORPHEMES = ('seg=', 'types=', 'mlinks=', 'morpheme', 'segment', 'slot', 'kam')


def shows_morphemes(text):
    """What of :data:`SHOWS_MORPHEMES` ``text`` holds, less the two things a
    read may say of morphemes: that they are off, and a count of links on
    morphemes not shown."""
    import re
    low = re.sub(r'morphemes? not shown while morphemes are off', '',
                 text.replace(MORPHEMES_OFF_SAID, '')).casefold()
    return [m for m in SHOWS_MORPHEMES if m in low] + re.findall(r's\d+\.w\d+\.m\d+|\bm\d+:', low)


def test_analyses_of_draws_the_word_alone():
    w = ws_stored()
    ali = str(call_tool(w, 'analyses_of', {'form': 'Ali-di'}))
    assert 'Links: Ali (1)' in ali and not shows_morphemes(ali), ali
    # gam's link is the one its chip shows.
    gam = str(call_tool(w, 'analyses_of', {'form': 'gam'}))
    assert 'Links: gam#1 (1)' in gam and not shows_morphemes(gam), gam
    # A form only a hidden morpheme holds is no word's.
    kam = str(call_tool(w, 'analyses_of', {'form': 'kam'}))
    assert kam == 'Word "kam": no occurrences.', kam
    on = str(call_tool(ws_stored(None), 'analyses_of', {'form': 'Ali-di'}))
    assert 'Segmentation by slot' in on and 'Morpheme links' in on and 'Morpheme "Ali-di"' in on


@pytest.mark.parametrize('name,args', [
    ('search', {'pattern': 'kam', 'where': 'morpheme'}),
    ('search', {'pattern': 'kam', 'where': 'morphemes'}),
    ('concordance', {'pattern': 'kam', 'where': 'morpheme'}),
    ('frequency_list', {'what': 'morpheme'}),
    ('frequency_list', {'where': {'morpheme': 'kam'}}),
    ('frequency_list', {'where': {'type': 'enclitic'}}),
    ('sequence_search', {'sequence': [{'morpheme': 'kam'}]}),
    ('sequence_search', {'sequence': [{'form': 'Ali-di'}, {'type': 'stem'}]}),
    ('worklist', {'kind': 'unlinked', 'level': 'morpheme'}),
])
def test_a_read_of_morphemes_alone_is_refused(name, args):
    out = call_tool(ws_stored(), name, args)
    assert refused(out) and 'Read words by their forms and word fields instead.' in str(out), out
    # With morphemes on it reads them.
    assert not isinstance(call_tool(ws_stored(None), name, args), Refusal)


def test_a_plans_search_of_morphemes_is_refused():
    from plaid_agent.core.tools import ToolError
    from plaid_agent.igt.toolkit import plan_search
    with pytest.raises(ToolError, match='morphemes turned off'):
        plan_search(ws_stored(), {'pattern': 'kam', 'where': 'morpheme'}, ['d1'])


def test_an_empty_search_names_no_morpheme_form():
    """"kam" is only a hidden morpheme's form: with morphemes on the empty
    search points at it, off it does not."""
    off = str(call_tool(ws_stored(), 'search', {'pattern': 'kam'}))
    assert off == 'No hits in word forms.', off
    on = str(call_tool(ws_stored(None), 'search', {'pattern': 'kam'}))
    assert 'where="morpheme"' in on, on


def test_concordance_reads_word_forms():
    w = ws_stored()
    out = str(call_tool(w, 'concordance', {'pattern': 'Gam-ar'}))
    assert out.startswith('1 occurrence of "Gam-ar" in baseline.') and not shows_morphemes(out), out
    assert 's2.w1 # [Gam-ar] #' in out
    on = str(call_tool(ws_stored(None), 'concordance', {'pattern': 'Gam-ar', 'where': 'baseline'}))
    assert 'seg=kam-ar' in on, on
    # Its default is the morpheme with them on.
    assert 'in morpheme' in str(call_tool(ws_stored(None), 'concordance', {'pattern': 'kam'}))


def _pct(text, label):
    import re
    return re.search(label + r': (\d+)%', text).group(1)


def test_counts_agree_with_what_the_reads_show():
    """Gam-ar's hidden segmentation and its hidden morpheme link do not
    make it analysed or linked, gam's shown link does: corpus_stats says
    what worklist lists."""
    w = ws_stored()
    stats = str(call_tool(w, 'corpus_stats', {}))
    assert not shows_morphemes(stats), stats
    unlinked = str(call_tool(w, 'worklist', {'kind': 'unlinked', 'document': 'd1'}))
    unanalyzed = str(call_tool(w, 'worklist', {'kind': 'unanalyzed', 'document': 'd1'}))
    assert unlinked.startswith('2 words not linked') and '\tgam-ar\t' in unlinked, unlinked
    assert unanalyzed.startswith('2 words with no analysis') and '\tgam-ar\t' in unanalyzed, unanalyzed
    # 4 words, 2 of them each way.
    assert _pct(stats, 'linked to the lexicon') == '50' and _pct(stats, 'Words with any analysis') == '50', stats
    table = str(call_tool(w, 'corpus_stats', {'by': 'document'}))
    assert table.splitlines()[1].split('\t')[3:5] == ['50%', '50%'], table
    on = str(call_tool(ws_stored(None), 'corpus_stats', {}))
    assert _pct(on, 'linked to the lexicon') == '75' and _pct(on, 'Words with any analysis') == '75', on
    assert '5 morphemes' in on


def test_lexicon_reads_count_the_links_words_show():
    w = ws_stored()
    gam = str(call_tool(w, 'lexicon_entry', {'entry_form': 'gam#1'}))
    assert 'Linked from 1 word.' in gam and 's1.w2 gam | link=gam#1~' in gam and not shows_morphemes(gam), gam
    # -di is linked from two hidden morphemes only: counted, never shown.
    di = str(call_tool(w, 'lexicon_entry', {'entry_form': '-di'}))
    assert 'Linked from 0 words, and from 2 morphemes not shown while morphemes are off.' in di, di
    assert 'Examples' not in di and not shows_morphemes(di), di
    assert 'Linked from 0 words and 2 morphemes.' in str(call_tool(ws_stored(None), 'lexicon_entry',
                                                                   {'entry_form': '-di'}))


def test_an_entry_hidden_morphemes_link_to_is_in_use():
    """-di is linked from two hidden morphemes only: check_lexicon counts
    every stored link, so it is never called unused (a delete of it would
    take links nobody sees), and says how many are not shown."""
    check = str(call_tool(ws_stored(), 'check_lexicon', {}))
    assert ('4 entries in Lexicon, 4 links (2 of them on morphemes not shown while morphemes are off);'
            in check), check
    assert '1 entries never linked from a text: gam' in check, check
    on = str(call_tool(ws_stored(None), 'check_lexicon', {}))
    assert ', 4 links;' in on and '1 entries never linked from a text: gam' in on, on


def test_a_delete_or_merge_of_an_entry_counts_the_links_not_shown():
    """The card and the answer count every link the change takes, and say
    how many are on morphemes not shown."""
    hidden = '2 of them on morphemes not shown while morphemes are off'
    w = ws_stored()
    out = str(call_tool(w, 'delete_entry', {'entry_form': '-di'}))
    assert out.endswith(f' 2 link(s) would be removed, {hidden}.'), out
    assert [o['label'] for o in w.ops] == [f'Delete entry "-di" (ERG) (2 links removed, {hidden})']
    w = ws_stored()
    out = str(call_tool(w, 'merge_entries', {'keep_form': 'Ali', 'remove_form': '-di'}))
    assert f' 2 link(s) will move. The entry has 2 link(s), {hidden}.' in out, out
    assert w.ops[0]['label'] == f'Merge entry "-di" (ERG) into "Ali" (Ali): move 2 links, {hidden}, delete the former'
    # A link a word shows is no hidden one.
    w = ws_stored()
    call_tool(w, 'delete_entry', {'entry_form': 'gam#1'})
    assert w.ops[0]['label'] == 'Delete entry "gam#1" (fish) (1 link removed)', w.ops[0]['label']
    # With morphemes on nothing is said of them.
    on = ws_stored(None)
    assert str(call_tool(on, 'delete_entry', {'entry_form': '-di'})).endswith(' 2 link(s) would be removed.')
    assert on.ops[0]['label'] == 'Delete entry "-di" (ERG) (2 links removed)'


def test_a_plan_tools_condition_on_a_morpheme_gets_the_line_of_a_change():
    out = call_tool(ws_stored(), 'set_field_for_form', {'form': 'gam', 'field': 'Gloss', 'value': 'x',
                                                        'where': {'morpheme': 'gam'}})
    assert refused(out) and 'Read words' not in str(out), out
    out = call_tool(ws_stored(), 'replace_in_field', {'field': 'Gloss', 'pattern': 'Ali', 'replacement': 'A',
                                                      'where': {'type': 'suffix'}})
    assert refused(out) and 'Read words' not in str(out), out


def test_check_consistency_counts_the_shown_link():
    out = str(call_tool(ws_stored(), 'check_consistency', {'field': 'Gloss'}))
    assert '1 linked but with no Gloss value: s1.w2 gam → gam#1' in out, out


def test_check_integrity_reads_no_segmentation():
    out = str(call_tool(ws_stored(), 'check_integrity', {}))
    assert not shows_morphemes(out), out
    on = str(call_tool(ws_stored(None), 'check_integrity', {}))
    assert 'do not add up to the surface' in on and 's2.w1 Gam-ar ≠ kam-ar' in on, on


#: The reads the walk below does not call, each for its reason: the app's
#: manual and the two tools' own, the plan, jobs, a search written for the user,
#: which answers only counts, and the raw engine and code,
#: whose view of a document is test_the_code_view_draws_words_as_the_grid_does's.
NOT_WALKED = ('app_guide', 'code_help', 'query_help', 'discard_plan', 'plan_status', 'propose_job', 'read_job',
              'query', 'run_code', 'search_pattern')

WALK = {
    'project_overview': {}, 'list_documents': {}, 'read_document': {'document': 'd1'},
    'read_sentences': {'items': [{'document': 'd1', 'sentences': ['s1', 's2']}]},
    'search': {'pattern': 'a'}, 'read_lexicon': {}, 'concordance': {'pattern': 'gam'},
    'analyses_of': {'forms': ['Ali-di', 'gam', 'akuna', 'Gam-ar', 'di']},
    'lexicon_entry': {'entry_form': '-di'}, 'check_consistency': {'field': 'Gloss'},
    'recent_changes': {}, 'comments': {'document': 'd1'}, 'corpus_stats': {'document': 'd1'},
    'frequency_list': {}, 'worklist': {'kind': 'unverified', 'document': 'd1'}, 'check_lexicon': {},
    'check_integrity': {}, 'sequence_search': {'sequence': [{'form': 'gam'}, {'form': 'akuna'}]},
}


def test_no_read_shows_a_morpheme():
    """Every read offered with morphemes off, on a document holding hidden
    segmentations, types and morpheme links: none of it in any answer. The
    walk covers every read offered (a new one fails here until it is
    walked), and with morphemes on the same calls show them."""
    from plaid_agent.igt.toolkit import WRITE_TOOLS
    w = ws_stored()
    reads = {t['function']['name'] for t in tools_for(w)} - set(WRITE_TOOLS) - set(NOT_WALKED)
    assert reads == set(WALK), reads ^ set(WALK)
    for name, args in WALK.items():
        out = call_tool(w, name, args)
        assert not isinstance(out, Refusal), (name, out)
        assert not shows_morphemes(str(out)), (name, shows_morphemes(str(out)), str(out))
    on = ws_stored(None)
    said = '\n'.join(str(call_tool(on, name, args)) for name, args in WALK.items())
    assert all(m in said.casefold() for m in ('seg=', 'types=', 'mlinks=', 'kam', 'slot')), said


def test_the_reads_are_described_without_morphemes():
    """Each read's description and argument offered with morphemes off is
    worded for words, its morpheme option dropped, and each replaced text is
    what the tool says with morphemes on, so a cut whose text moved fails."""
    import json
    from plaid_agent.igt.toolkit import MORPHEMES_OFF_ARGS, MORPHEMES_OFF_WORDING
    on = {t['function']['name']: t['function'] for t in tools_for(ws_stored(None))}
    off = {t['function']['name']: t['function'] for t in tools_for(ws_stored())}
    for name, cuts in MORPHEMES_OFF_WORDING.items():
        if name in off:
            assert all(said in on[name]['description'] and said not in off[name]['description']
                       for said, _ in cuts), name
    for name, args in MORPHEMES_OFF_ARGS.items():
        for arg, cuts in args.items():
            assert arg in on[name]['parameters']['properties'], (name, arg)
            if cuts is None:
                assert arg not in off[name]['parameters']['properties'], (name, arg)
                continue
            assert all(said in on[name]['parameters']['properties'][arg]['description']
                       and said not in off[name]['parameters']['properties'][arg]['description']
                       for said, _ in cuts), (name, arg)
    reads = ('project_overview', 'read_document', 'read_sentences', 'search', 'concordance', 'analyses_of',
             'corpus_stats', 'frequency_list', 'worklist', 'check_integrity', 'sequence_search', 'comments',
             'check_consistency', 'list_documents')
    for name in reads:
        said = json.dumps(off[name], ensure_ascii=False).casefold()
        assert 'morph' not in said and 'segment' not in said and '.mn' not in said, (name, said)
    assert 'how many words link to it' in off['lexicon_entry']['description']


# --- a job's evidence and similar sentences -------------------------------------------

def _job_project_off():
    from job_fixtures import fields_project
    p = fields_project()
    morph = p['text_layers'][0]['token_layers'][2]
    morph['span_layers'] = []
    morph['config'] = {**morph['config'], 'igt': {'showInAnalyze': False}}
    return p


def test_a_job_piece_is_shown_words_as_the_grid_draws_them(monkeypatch):
    """A job that fills the word field Role: its piece's document, its
    evidence and its similar sentences show no segmentation of the
    segmented words around it, where with morphemes on the similar
    sentences do ("gam-di")."""
    from job_fixtures import ROLE, JobClient, Model, document, reply, runner, start, use, with_values
    from plaid_agent.core.job import run_job
    from plaid_agent.igt import evidence, similar

    def asked(project):
        people = with_values(document('P', 'Other', [
            {'words': [('gamdi', [('gam', 'fish'), ('di', 'ERG')], 'human'), ('ka', [('ka', 'eat')], 'human')],
             'translation': ('The fish ate.', 'human')}]), [(ROLE, 'P-s1w1', 'animate', 'human')])
        piece = document('A', 'Doc A', [{'words': [('gamdi', [('gam', 'fish'), ('di', 'ERG')], 'human'),
                                                   ('zo', [('zo', 'y')], 'human')]}])
        client = JobClient({'A': piece, 'P': people}, project=project)
        job = start(client, id='JM', documents=['A'], fills=(ROLE,))
        model = use(monkeypatch, Model(lambda a, n, kwargs: reply('Done.')))
        run_job(job, runner(job))
        # The piece's message up to the starter's instructions, which are
        # the fixture's words.
        return next(c['asked'] for c in model.calls if c['n'] == 1).split('\n\nInstructions from', 1)[0]
    from job_fixtures import fields_project
    off = asked(_job_project_off())
    head = 'Role on other words of these forms'
    assert similar.HEAD in off and head in off, off
    block = off.split(similar.HEAD, 1)[1]
    assert 'Words: ["gamdi", "ka"]' in block, block
    assert '- "gamdi": people: animate (1)' in off, off
    assert not shows_morphemes(off) and 'gam-di' not in off and 'ERG' not in off, off
    assert evidence.ANALYSED_HEAD not in off
    on = asked(fields_project())
    assert 'Words: ["gam-di", "ka"]' in on, on
