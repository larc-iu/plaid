"""A turn reads each document once and keeps that reading. A read that asks
the server finds what the server holds now, so after a person changed the
document during the turn (ran Tokenize during a long model call, prod
2026-12-03) the server can find what the turn's reading does not hold. Every
read that places server hits through the reading says how many it cannot show,
in one fixed line (``core.corpus.changed_line``), rather than dropping them in
silence. And the fixed reading keeps the approval check exact: a change
staged before the outside edit is refused when its sentence moved and
approved when only another sentence did.
"""
import pytest

from fixtures import BODY, SENT_LAYER, TEXT_ID, VOCAB, WORD_LAYER, document_raw, lexicon_raw, project_raw
from live import live_client, seed  # noqa: F401 - fixture
from test_stale_by_sentence import APPS, _edit

from plaid_agent.core.staleness import stale_documents

CHANGED = 'cannot be shown: the document was changed while this turn ran, and this turn reads it as it was. ' \
          'Say so, and ask for the message to be sent again.'


# --- every assistant: the reading is fixed, and approval checks against it ------------

def _call(spec):
    from importlib import import_module
    return import_module(f'plaid_agent.{spec["app"]}.toolkit').call_tool


@pytest.fixture(params=sorted(APPS))
def spec(request):
    return APPS[request.param]()


def _staged(spec, edit):
    client = spec['client']()
    ws = spec['workspace'](client, spec['load'](client, spec['pid']))
    name, args = spec['plan']
    out = _call(spec)(ws, name, dict(args))
    assert ws.ops, out
    _edit(client, spec, edit)
    return client, ws


def test_a_change_staged_before_an_outside_edit_to_its_sentence_is_refused(spec):
    client, ws = _staged(spec, spec['same'])
    stale = stale_documents(client, ws.plan_payload()['documents'], reread=ws.current_prints)
    assert stale and 'has changed since the plan was made' in stale[0], stale


def test_a_change_staged_before_an_outside_edit_elsewhere_is_approved(spec):
    client, ws = _staged(spec, spec['other'])
    assert stale_documents(client, ws.plan_payload()['documents'], reread=ws.current_prints) == []


# --- IGT on a private core: a word made again by another writer ------------------------

FORM = BODY[11:16]  # akuna, s1.w3


@pytest.fixture
def seeded(live_client):
    s = seed(live_client, project_raw(), {'d1': document_raw()}, {VOCAB: lexicon_raw()},
             name='igt-agent fixed reading')
    try:
        yield s
    finally:
        s.delete()


def _ws(s):
    from plaid_agent.igt.project import load_project
    from plaid_agent.igt.workspace import Workspace
    return Workspace(s.client, load_project(s.client, s.project_id))


def _remade(s, cuts=()):
    """Another writer deletes akuna and makes the stretch again (in pieces at
    ``cuts``): new ids, which the turn's reading does not hold."""
    s.client.tokens.bulk_delete([s.ids['w-3']])
    edges = [11, *cuts, 16]
    return s.client.tokens.bulk_create([{'token_layer_id': s.ids[WORD_LAYER], 'text': s.ids[TEXT_ID],
                                         'begin': a, 'end': b} for a, b in zip(edges, edges[1:])])['ids']


def _loaded(s):
    """A turn that has read the document, so it holds its reading."""
    from plaid_agent.igt.toolkit import call_tool
    w = _ws(s)
    call_tool(w, 'read_document', {'document': 'Text 1'})
    return w, call_tool


READS = [
    ('search', {'pattern': FORM}),
    ('concordance', {'pattern': FORM, 'where': 'baseline'}),
    ('analyses_of', {'form': FORM}),
    ('worklist', {'kind': 'unanalyzed', 'document': 'Text 1'}),
]


@pytest.mark.parametrize('tool,args', READS, ids=[t for t, _ in READS])
def test_igt_a_read_says_what_it_cannot_show(seeded, tool, args):
    w, call_tool = _loaded(seeded)
    assert CHANGED not in call_tool(w, tool, dict(args)), 'nothing changed yet'
    _remade(seeded)
    out = call_tool(w, tool, dict(args))
    assert f'(note) 1 hit in "Text 1" {CHANGED}' in out, out
    assert out.count(CHANGED) == 1, out


def test_igt_a_sequence_in_a_sentence_made_again_says_what_it_cannot_show(seeded):
    """sequence_search places its hits by their sentence."""
    w, call_tool = _loaded(seeded)
    args = {'sequence': [{'form': FORM}]}
    assert CHANGED not in call_tool(w, 'sequence_search', dict(args))
    s = seeded
    # Both sentences made again, as Tokenize does: a partitioning layer is
    # replaced whole.
    s.client.tokens.bulk_delete([s.ids['s-1'], s.ids['s-2']])
    s.client.tokens.bulk_create([{'token_layer_id': s.ids[SENT_LAYER], 'text': s.ids[TEXT_ID],
                                  'begin': a, 'end': b} for a, b in ((0, 18), (18, 25))])
    # Its words go with a sentence, and are made again under the new ones.
    s.client.tokens.bulk_create([{'token_layer_id': s.ids[WORD_LAYER], 'text': s.ids[TEXT_ID],
                                  'begin': a, 'end': b}
                                 for a, b in ((0, 6), (7, 10), (11, 16), (16, 17), (18, 24), (24, 25))])
    out = call_tool(w, 'sequence_search', dict(args))
    assert f'(note) 1 hit in "Text 1" {CHANGED}' in out, out


def test_igt_entry_examples_say_what_they_cannot_show(seeded):
    w, call_tool = _loaded(seeded)
    [new] = _remade(seeded)
    seeded.client.vocab_links.create(seeded.ids['vi-gam'], [new])
    out = call_tool(w, 'lexicon_entry', {'entry_form': 'gam', 'entry_gloss': 'fish'})
    assert f'1 hit in "Text 1" {CHANGED}' in out, out


def test_igt_a_corpus_wide_change_says_which_hits_it_cannot_place(seeded):
    """The change is staged by the server's ids, which name the word as it is
    now. Its row cannot give the word's place from the turn's reading, and
    the answer says why."""
    w, call_tool = _loaded(seeded)
    _remade(seeded)
    out = call_tool(w, 'set_field_for_form', {'form': FORM, 'field': 'Gloss', 'value': 'see'})
    assert f'1 hit in "Text 1" {CHANGED}' in out, out


def test_igt_stats_name_no_longest_words_from_a_reading_the_counts_disagree_with(seeded):
    w, call_tool = _loaded(seeded)
    before = call_tool(w, 'corpus_stats', {'document': 'Text 1'})
    assert CHANGED not in before and '4 words' in before, before
    _remade(seeded, cuts=[13])  # akuna is now two words
    out = call_tool(w, 'corpus_stats', {'document': 'Text 1'})
    assert '5 words' in out and 'Longest words' not in out, out
    assert f'(note) The longest words of "Text 1" {CHANGED}' in out, out


# --- UD: grew_search, on the core's grew fixture ----------------------------------------

from test_grew_search import treebank  # noqa: E402,F401 - fixture


def test_ud_grew_search_says_what_it_cannot_show(treebank):  # noqa: F811
    from plaid_agent.ud.project import load_project
    from plaid_agent.ud.toolkit import call_tool
    from plaid_agent.ud.tools import Workspace
    ws = Workspace(treebank.client, load_project(treebank.client, treebank.project.id))
    pattern = 'pattern { V [upos=VERB]; V -[obl]-> N }'
    assert CHANGED not in call_tool(ws, 'grew_search', {'pattern': pattern})
    # The turn's reading of "Viaje" as another writer left it: its first
    # sentence made again, under another id.
    ws.doc('Viaje').sentences[0].id = 'made-again'
    out = call_tool(ws, 'grew_search', {'pattern': pattern})
    assert f'(note) 1 hit in "Viaje" {CHANGED}' in out, out
    assert '"Viaje dos" (1 match' in out and '[Vamos] al [mar]' in out


# --- UMR: find_nodes and search -----------------------------------------------------------

def _umr():
    import umr_fixtures as fx
    from plaid_agent.umr.project import load_project
    from plaid_agent.umr.tools import Workspace
    client = fx.FakeClient()
    return client, Workspace(client, load_project(client, fx.PID))


@pytest.mark.parametrize('tool,args', [('find_nodes', {'concept': 'dog'}),
                                       ('search', {'pattern': 'dog', 'where': 'concepts'})])
def test_umr_corpus_wide_reads_say_what_they_cannot_show(tool, args):
    from plaid_agent.umr.toolkit import call_tool
    client, ws = _umr()
    # The engine counts what the server holds: one dog, then two once another
    # writer made bark-01 a dog after the turn read the document.
    count = {'n': 1}
    client.query = lambda body: {'return': 'aggregate', 'results': [['umr1', count['n']]]}
    call_tool(ws, 'read_document', {'document': 'Story'})
    assert CHANGED not in call_tool(ws, tool, dict(args))
    count['n'] = 2
    out = call_tool(ws, tool, dict(args))
    assert f'(note) 1 hit in "Story" {CHANGED}' in out, out
