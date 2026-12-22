"""Every read says what it showed the model.

A step's label and the summary line are built from what the tool noted
(``BaseWorkspace.note_read``): ``Searched the baseline for “ka”: 30 of 412
matches``. A read that notes nothing reads in the Assistant tab like a scan of
the whole corpus, so every READ and DOCUMENT tool of every app is run here
through its app's ``call_tool`` and must leave a note behind, even when it
found nothing ("0 matches" says what it read as well as "30 matches" does).
"""

import sys

import pytest

sys.path.insert(0, 'tests')

import test_read_tools_smoke as smoke  # noqa: E402
from live import require_sandbox  # noqa: E402
from plaid_agent.core import sandbox  # noqa: E402
from plaid_agent.core.trace import DOCUMENT, READ, UNITS, Tracer, summarize_steps, trace_step  # noqa: E402
from plaid_agent.igt import toolkit as igt_toolkit  # noqa: E402
from plaid_agent.igt.trace import TRACER as IGT_TRACER  # noqa: E402
from plaid_agent.ud import toolkit as ud_toolkit  # noqa: E402
from plaid_agent.ud.trace import TRACER as UD_TRACER  # noqa: E402
from plaid_agent.umr import toolkit as umr_toolkit  # noqa: E402
from plaid_agent.umr.trace import TRACER as UMR_TRACER  # noqa: E402

# Reads that look at no project data, so have nothing to say they read. A
# reference page is bookkeeping, as query_help (META) is: it is the same text
# whatever the project holds.
EXEMPT = {'code_help'}
# Not a read at all: drafting a job (igt's propose_job) is a plan step or, for
# its help, bookkeeping, by its action (the tracer's ``kind_of``), and shows the
# model no project data.
EXEMPT |= {'propose_job'}

# Reads run only against the engine that answers nothing, since ud's and umr's
# fake clients refuse their queries.
ENGINE_ONLY = {('igt', 'query'), ('ud', 'query'), ('ud', 'grew_search'), ('umr', 'query'),
               ('ud', 'check_consistency'), ('umr', 'frequency_list')}

APPS = {
    'igt': (igt_toolkit, IGT_TRACER, smoke._igt, smoke.IGT_ARGS),
    'ud': (ud_toolkit, UD_TRACER, smoke._ud, smoke.UD_ARGS),
    'umr': (umr_toolkit, UMR_TRACER, smoke._umr, smoke.UMR_ARGS),
}


def _cases():
    out = []
    for app, (toolkit, tracer, _, values) in APPS.items():
        for t in toolkit.TOOLS:
            f = t['function']
            name = f['name']
            if tracer.kind(name) not in (READ, DOCUMENT) or name in EXEMPT:
                continue
            params = f.get('parameters') or {}
            args = dict(smoke.EXTRA[app].get(name) or {})
            for k in params.get('required') or []:
                if k not in args:
                    args[k] = values[k]
            if 'document' in (params.get('properties') or {}):
                args.setdefault('document', values['document'])
            for empty in ((True,) if (app, name) in ENGINE_ONLY else (False, True)):
                out.append(pytest.param(app, name, args, empty,
                                        id=f'{app}-{name}-{"empty" if empty else "fixture"}'))
    return out


CASES = _cases()


@pytest.mark.parametrize('app,name,args,empty', CASES)
def test_every_read_notes_what_it_showed(app, name, args, empty):
    toolkit, _, make, _ = APPS[app]
    if name == 'run_code' and sandbox.available():
        pytest.skip(sandbox.available())
    ws = make(empty_engine=empty)
    ws.reads = []
    out = toolkit.call_tool(ws, name, dict(args))
    assert not out.startswith('Error'), out
    assert ws.reads, f'{app} {name} noted nothing it showed:\n{out[:400]}'
    for s in ws.reads:
        assert s['unit'] in UNITS, s


def test_the_guard_covers_every_app():
    """Green on an empty case list would guard nothing."""
    for app in APPS:
        names = {c.values[1] for c in CASES if c.values[0] == app}
        assert 'read_document' in names and 'search' in names and len(names) >= 10, (app, names)


@require_sandbox()
def test_run_code_notes_what_the_code_read_and_printed():
    """Documents loaded, queries run, and the lines printed, in that order,
    replacing whatever the reads the code made noted on their own."""
    ws = smoke._ud(empty_engine=True)
    ws.reads = [{'n': 99, 'unit': 'match'}]
    out = ud_toolkit.call_tool(ws, 'run_code', {'code': (
        'd = load("Viaje")\nd2 = load("Viaje")\n'
        'q = query({"find": ["?t"], "where": [["token", "?t", {"layer": "words"}]]})\n'
        'rows = file_rows("wordlist.csv")\nprint("a")\nprint("b")')})
    assert not out.startswith('Error'), out
    units = [s['unit'] for s in ws.reads]
    assert units == ['document', 'query', 'row', 'printed'], ws.reads
    assert ws.reads[0]['n'] == 1 and ws.reads[1]['n'] == 1 and ws.reads[3]['n'] == 2


def test_a_long_read_notes_the_sentences_shown_not_asked(monkeypatch):
    """Past the render budget a read shows fewer sentences than it asked
    for, and the note is what the model saw."""
    from plaid_agent.core import tools
    ws = smoke._ud()
    doc = ws.doc('Viaje')
    total = len(doc.sentences)
    assert total >= 2
    # A budget one sentence fits under.
    one = len(ws.render(doc, from_sentence=1, to_sentence=1, budget=10 ** 9))
    monkeypatch.setattr(tools, 'RENDER_BUDGET', one + 1)
    ws.reads = []
    tools.read_document(ws, document='Viaje', from_sentence=1, to_sentence=total)
    assert len(ws.reads) == 1
    note = ws.reads[0]
    assert note['unit'] == 'sentence' and note['of'] == total
    assert note['n'] < total, note


TRACER = Tracer(kind=lambda n: DOCUMENT if n == 'read_document' else READ,
                describe=lambda n, a: f'Searched for {a.get("pattern")}', progress=lambda n, a: '',
                search=lambda n: n == 'search')


def test_a_document_read_says_the_sentences_it_showed():
    item = trace_step(TRACER, 'c1', 'read_document', {'document': 'Text 1', 'from_sentence': 3},
                      saw=[{'n': 5, 'unit': 'sentence', 'of': 120, 'which': '3–7'}])
    assert item['label'] == 'Read “Text 1”: sentences 3–7 of 120'


def test_a_search_says_how_many_of_how_many():
    item = trace_step(TRACER, 'c1', 'search', {'pattern': 'ka'},
                      saw=[{'n': 30, 'unit': 'match', 'of': 412}])
    assert item['label'].endswith(': 30 of 412 matches')
    item = trace_step(TRACER, 'c1', 'search', {'pattern': 'ka'}, saw=[{'n': 0, 'unit': 'match'}])
    assert item['label'].endswith(': 0 matches')


def test_the_summary_counts_the_sentences_read():
    steps = [trace_step(TRACER, f'c{i}', 'read_document', {'document': f'D{i % 40}'},
                        saw=[{'n': 1, 'unit': 'sentence', 'of': 10, 'which': str(i // 40 + 1)}])
             for i in range(87)]
    steps.append(trace_step(TRACER, 'x', 'search', {'pattern': 'ka'}, saw=[{'n': 3, 'unit': 'match'}]))
    assert summarize_steps(steps) == 'read 87 sentences in 40 documents · 1 search · 88 steps'


def test_a_sentence_read_again_counts_once():
    # Six reads of the first 11 sentences of one document read 11 sentences,
    # not 66. The same numbers in another document are other sentences, and a
    # note that does not say which counts in full.
    steps = [trace_step(TRACER, f'c{i}', 'read_document', {'document': 'D'},
                        saw=[{'n': 11, 'unit': 'sentence', 'of': 72, 'which': '1–11'}]) for i in range(6)]
    steps.append(trace_step(TRACER, 'd', 'read_document', {'document': 'D'},
                            saw=[{'n': 3, 'unit': 'sentence', 'of': 72, 'which': '10–12'}]))
    steps.append(trace_step(TRACER, 'e', 'read_document', {'document': 'E'},
                            saw=[{'n': 2, 'unit': 'sentence', 'of': 9, 'which': '1, 3'}]))
    cut = '1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 2…'
    steps.append(trace_step(TRACER, 'f', 'read_document', {'document': 'F'},
                            saw=[{'n': 30, 'unit': 'sentence', 'of': 90, 'which': cut}]))
    assert summarize_steps(steps) == 'read 44 sentences in 3 documents · 9 steps'


def test_one_document_read_of_the_named_document_says_no_count():
    """"Read the document graph of “Story”: 1 document" said nothing the label
    did not. The note stays on the step, and a project-wide call keeps its count."""
    describe = lambda n, a: f'Read the document graph of {a.get("document")}'  # noqa: E731
    tracer = Tracer(kind=lambda n: READ, describe=describe, progress=lambda n, a: '')
    one = [{'n': 1, 'unit': 'document'}]
    item = trace_step(tracer, 'c1', 'document_graph', {'document': 'Story'}, saw=one)
    assert item['label'] == 'Read the document graph of Story' and item['saw'] == one
    item = trace_step(tracer, 'c1', 'check', {}, saw=one)
    assert item['label'].endswith(': 1 document')
    item = trace_step(tracer, 'c1', 'check', {'document': 'Story'},
                      saw=[{'n': 1, 'unit': 'document'}, {'n': 3, 'unit': 'match'}])
    assert item['label'].endswith(': 3 matches')
