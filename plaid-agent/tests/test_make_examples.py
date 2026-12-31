"""Example sentences made into a document (tool ``make_examples``), applied to
a real server and read back: the document, its sentences and translations, the
links, and the entries' examples."""
import pytest
from fixtures import VOCAB, WORD_LAYER, document_raw, lexicon_raw, project_raw
from live import live_client, seed  # noqa: F401 - fixture

from plaid_agent.core.approval import PlanOutOfDate
from plaid_agent.core.conversation import compact_plan
from plaid_agent.core.files import Attachment, Attachments
from plaid_agent.core.plan import PlanError
from plaid_agent.igt import examples
from plaid_agent.igt.plan import check_entries, execute_plan
from plaid_agent.igt.project import load_document, load_project
from plaid_agent.igt.toolkit import JOB_LEFT_OUT, call_tool
from plaid_agent.igt.workspace import Workspace

LEX = 'Words'


@pytest.fixture
def lex(live_client):
    s = seed(live_client, project_raw(), {'d1': document_raw()}, {VOCAB: lexicon_raw()}, name='igt-agent examples test')
    v = s.client.vocab_layers.create(s.project_id, LEX)
    s.client.vocab_layers.set_config(v['id'], 'igt', 'fields', {'gloss': {'inline': True}})
    s.lex_id = v['id']
    yield s
    s.delete()


def entry(lex, form, *exs, **meta):
    rows = [{'text': e} if isinstance(e, str) else {'text': e[0], 'translation': e[1]} for e in exs]
    return lex.client.vocab_items.create(lex.lex_id, form, {**meta, **({'examples': rows} if rows else {})})['id']


def ws_of(lex, table=None):
    w = Workspace(lex.client, load_project(lex.client, lex.project_id))
    if table is not None:
        w.files = Attachments([Attachment({'id': 'f1', 'name': 'ex.csv', 'bytes': len(table), 'lines': 1, 'chunks': 1},
                                          lambda _id, _n: table)])
    return w


def ask(w, action='plan', **args):
    return call_tool(w, 'make_examples', {'action': action, 'lexicon': LEX, 'document': 'Ex', **args})


def apply(lex, w, mode='verified'):
    ops = [{**op, '_row': i} for i, op in enumerate(w.ops)]
    check_entries(lex.client, ops, w.project)
    return execute_plan(lex.client, ops, source='test', label='examples', project=w.project, stamp_mode=mode)


def examples_of(lex, item_id):
    return (lex.client.vocab_items.get(item_id).get('metadata') or {}).get('examples')


def docs_named(lex, name='Ex'):
    return [d for d in ws_of(lex).documents() if d['name'] == name]


def doc_of(lex, name='Ex'):
    [d] = docs_named(lex, name)
    return load_document(lex.client, load_project(lex.client, lex.project_id), d['id'])


def linked(doc):
    """{(sentence number, word): (entry id, link token id)}"""
    return {(s.index, w.surface): (m.link.item_id, m.id)
            for s in doc.sentences for w in s.words for m in w.morphemes if m.link}


def field(doc, name='Translation'):
    return [s.fields[name].value if name in s.fields else None for s in doc.sentences]


@pytest.mark.parametrize('mode,confirmed', [('unverified', None), ('verified', True)])
def test_text_examples_become_a_document_and_stand_at_their_place(lex, mode, confirmed):
    kai = entry(lex, 'kai', ('Kai ni, po.', 'Eat this.'), 'nothing here', ('Ha\nkai kai', 'He ate'), gloss='eat')
    ni = entry(lex, 'ni', 'kai ni')
    w = ws_of(lex)
    out = ask(w, translation_field=w.project.fields_by_scope('Sentence')[0].name)
    assert '3 sentences, 2 translations, 3 links, 3 examples' in out and '1 (no word settled' in out
    apply(lex, w, mode)
    doc = doc_of(lex)
    assert [s.text.strip() for s in doc.sentences] == ['Kai ni, po.', 'Ha kai kai', 'kai ni']
    assert field(doc, w.project.fields_by_scope('Sentence')[0].name) == ['Eat this.', 'He ate', None]
    got = linked(doc)
    assert {k: v[0] for k, v in got.items()} == {(1, 'Kai'): kai, (2, 'kai'): kai, (3, 'ni'): ni}
    # Each text example is replaced at its place by the token the link is on.
    assert examples_of(lex, kai) == [{'document': doc.id, 'token': got[1, 'Kai'][1]}, {'text': 'nothing here'},
                                     {'document': doc.id, 'token': got[2, 'kai'][1]}]
    assert examples_of(lex, ni) == [{'document': doc.id, 'token': got[3, 'ni'][1]}]
    link = next(m.link for s in doc.sentences for x in s.words for m in x.morphemes if m.link)
    assert link.metadata['prov'] == 'inferred' and link.metadata.get('provConfirmed') is confirmed
    # The assistant reads the example it made as a sentence.
    assert 'Kai ni, po.' in call_tool(ws_of(lex), 'lexicon_entry', {'entry_id': kai})
    # Nothing is left to do, and no second document is planned.
    again = ws_of(lex)
    assert 'Error' in ask(again) and not again.ops


def test_the_assistant_names_words_and_a_moved_number_is_refused(lex):
    kai = entry(lex, 'kai', 'nga kaila ni', gloss='eat')
    entry(lex, 'po', 'ha ni')
    w = ws_of(lex)
    out = ask(w, 'unsettled')
    assert '1. "kai" (eat): 1:nga 2:kaila 3:ni' in out and '2 unsettled' in out
    assert 'not "ni"' in ask(w, words=[{'number': 1, 'word': 2, 'form': 'ni'}]) and not w.ops
    assert 'No sentence is numbered 9' in ask(w, words=[{'number': 9, 'word': 2, 'form': 'ni'}])
    out = ask(w, words=[{'number': 1, 'word': 2, 'form': 'kaila'}])
    assert '1 of the words are the ones you named' in out
    assert w.ops[0]['detail']['examples']['sample'][0]['chosen'] is True
    apply(lex, w)
    assert {k: v[0] for k, v in linked(doc_of(lex)).items()} == {(1, 'kaila'): kai}


def test_an_undecided_plan_names_every_word_the_assistant_chose(lex):
    n = examples.SAMPLE_CHOSEN + 10
    entry(lex, 'kai', *((f'ha kaila{i}', f't{i}') for i in range(n)))
    entry(lex, 'ni', 'kai ni')
    w = ws_of(lex)
    ask(w, translation_field=w.project.fields_by_scope('Sentence')[0].name,
        words=[{'number': i + 1, 'word': 2, 'form': f'kaila{i}'} for i in range(n)])
    plan = w.plan_payload()
    [op], [card] = plan['ops'], plan['changes']
    shown = card['detail']['examples']
    assert shown['chosen'] == n and sum(r['chosen'] for r in shown['sample']) == examples.SAMPLE_CHOSEN
    # The row whose word the spelling settled names no entry.
    assert [(r['word'], r['entry'], r['translation']) for r in op['rows'] if 'entry' in r] == [
        (f'kaila{i}', 'kai', f't{i}') for i in range(n)]
    assert len(op['rows']) == n + 1
    # Settled, the card keeps its sample and the total.
    settled = compact_plan({'plan': plan, 'status': 'applied'})['plan']
    assert 'ops' not in settled and settled['changes'][0]['detail']['examples'] == shown


def test_named_entries_only(lex):
    entry(lex, 'kai', 'kai ni')
    ni = entry(lex, 'ni', 'ni po')
    w = ws_of(lex)
    ask(w, entries=['ni'])
    assert [r['item_id'] for r in w.ops[0]['rows']] == [ni]


TABLE = ('form,sentence,english\nkai,Kai ni.,Eat this\nnope,kai po,x\ntwo,two po,x\nkai,,x\nkai,Kai ni.,again\n'
         'KAI,ha po,He did\nni,kai ni,\n')


def test_a_table_goes_in_and_each_row_left_out_is_counted(lex):
    kai, ni = entry(lex, 'kai', 'Kai ni.', 'other'), entry(lex, 'ni')
    entry(lex, 'two'), entry(lex, 'two')
    w = ws_of(lex, TABLE)
    f = w.project.fields_by_scope('Sentence')[0].name
    out = ask(w, file='ex.csv', form_column='form', sentence_column='sentence', translation_column='english',
              translation_field=f)
    assert '3 sentences, 2 translations, 2 links, 2 examples' in out
    assert dict(w.ops[0]['detail']['examples']['left']) == {'unlinked': 1, 'unnamed': 1, 'several': 1, 'blank': 1,
                                                            'repeated': 1}
    apply(lex, w)
    doc = doc_of(lex)
    assert [s.text.strip() for s in doc.sentences] == ['Kai ni.', 'ha po', 'kai ni']
    assert field(doc, f) == ['Eat this', 'He did', None]
    got = linked(doc)
    # The sentence the entry held as text already is replaced, not doubled.
    assert examples_of(lex, kai) == [{'document': doc.id, 'token': got[1, 'Kai'][1]}, {'text': 'other'}]
    assert examples_of(lex, ni) == [{'document': doc.id, 'token': got[3, 'ni'][1]}]
    again = ws_of(lex, TABLE)
    assert 'is there already' in ask(again, file='ex.csv', form_column='form', sentence_column='sentence')


def test_several_sentence_fields_must_be_told_apart(lex):
    entry(lex, 'kai', ('kai ni', 'eat'))
    w = ws_of(lex)
    [f] = w.project.fields_by_scope('Sentence')
    w.project.fields['Other'] = type(f)(name='Other', layer_id='x', scope='Sentence')
    assert 'name the one for the translations' in ask(w) and not w.ops


def test_another_document_of_the_name_is_a_name_taken(lex):
    entry(lex, 'kai', 'kai ni')
    w = ws_of(lex)
    taken = w.documents()[0]['name']
    assert 'already exists' in ask(w, document=taken) and not w.ops


def test_an_entry_changed_since_refuses_the_plan_before_anything_is_written(lex):
    kai = entry(lex, 'kai', 'kai ni')
    w = ws_of(lex)
    ask(w)
    lex.client.vocab_items.patch_metadata(kai, [{'op': 'set', 'path': ['gloss'], 'value': 'eat'}])
    with pytest.raises(PlanOutOfDate, match='"kai" changed since'):
        apply(lex, w)
    assert not docs_named(lex)


def test_a_run_that_stops_says_what_stands_and_the_same_call_finishes_it(lex, monkeypatch):
    ids = [entry(lex, f'w{i}', f'w{i} ni', 'same w%d' % i) for i in range(4)]
    monkeypatch.setattr(examples, 'ENTRIES_PER_WRITE', 2)
    real, calls = examples._write_entries, []

    def stops(*a):
        calls.append(1)
        if len(calls) == 2:
            raise RuntimeError('stopped')
        return real(*a)
    monkeypatch.setattr(examples, '_write_entries', stops)
    w = ws_of(lex)
    ask(w)
    with pytest.raises(PlanError) as e:
        apply(lex, w)
    assert 'was made with its sentences' in str(e.value) and '4 of 8 sentences' in str(e.value)
    assert e.value.partly == [0] and e.value.partly_count == (4, 8, 'sentences') and e.value.wrote
    # An entry has all of its examples or none.
    assert [[('text' in x) for x in examples_of(lex, i)] for i in ids] == [[False] * 2] * 2 + [[True] * 2] * 2
    monkeypatch.setattr(examples, '_write_entries', real)
    again = ws_of(lex)
    out = ask(again)
    assert '4 links, 4 examples' in out and again.ops[0]['into']
    apply(lex, again)
    assert len(docs_named(lex)) == 1 and len(doc_of(lex).sentences) == 8 and len(linked(doc_of(lex))) == 8
    assert all(len(examples_of(lex, i)) == 2 and all('token' in x for x in examples_of(lex, i)) for i in ids)


def test_a_plan_of_its_own(lex):
    entry(lex, 'kai', 'kai ni')
    w = ws_of(lex)
    ask(w)
    assert 'approved on its own' in call_tool(w, 'create_entry', {'form': 'x', 'lexicon': LEX})
    assert len(w.ops) == 1
    # Asked again, it replaces the first.
    ask(w, document='Ex 2')
    assert [o['name'] for o in w.ops] == ['Ex 2']
    assert 'make_examples' in JOB_LEFT_OUT


def test_fourteen_hundred_sentences_in_one_plan(lex):
    made = lex.client.vocab_items.bulk_create([
        {'vocab_layer_id': lex.lex_id, 'form': f'w{i}',
         'metadata': {'examples': [{'text': f'ha w{i} ni', 'translation': f't{i}'}]}} for i in range(1400)])['ids']
    w = ws_of(lex)
    out = ask(w, translation_field=w.project.fields_by_scope('Sentence')[0].name)
    assert '1,400 sentences, 1,400 translations, 1,400 links, 1,400 examples' in out and len(w.ops) == 1
    apply(lex, w)
    doc = doc_of(lex)
    assert len(doc.sentences) == 1400 and len(linked(doc)) == 1400
    items = {it['id']: it for it in lex.client.vocab_layers.get(lex.lex_id, include_items=True)['items']}
    assert all(items[i]['metadata']['examples'][0]['document'] == doc.id for i in made)
    # History undoes it at once.
    _undo(lex)
    assert not docs_named(lex) and examples_of(lex, made[7]) == [{'text': 'ha w7 ni', 'translation': 't7'}]


def _undo(lex, **where):
    entries = lex.client.vocab_layers.audit(lex.lex_id)
    [e] = [e for e in entries if 'examples' in [v for v in e.values() if isinstance(v, str)]]
    return lex.client.audit.undo(e['id'], **where)


def test_undo_in_the_lexicons_history_brings_the_text_examples_back(lex):
    """The document stays, without the links: a lexicon's Undo writes its
    entries and their links alone."""
    was = [{'text': 'kai ni', 'translation': 'eat'}, {'text': 'ha'}]
    kai = entry(lex, 'kai', ('kai ni', 'eat'), 'ha')
    w = ws_of(lex)
    ask(w, translation_field=w.project.fields_by_scope('Sentence')[0].name)
    apply(lex, w)
    assert not _undo(lex, vocab_layer_id=lex.lex_id)['skipped']
    assert examples_of(lex, kai) == was and not linked(doc_of(lex))


def test_a_plan_stays_within_what_history_undoes(lex, monkeypatch):
    entry(lex, 'kai', *(f'kai a b c{i}' for i in range(5)))
    monkeypatch.setattr(examples, 'MAX_ROWS', 17)
    w = ws_of(lex)
    assert '3 more sentences did not fit' in ask(w) and len(w.ops[0]['rows']) == 2


def test_past_the_limit_the_rest_is_told(lex, monkeypatch):
    monkeypatch.setattr(examples, 'MAX_SENTENCES', 2)
    entry(lex, 'kai', 'kai a', 'kai b', 'kai c')
    w = ws_of(lex)
    assert '1 more sentence did not fit' in ask(w)
    apply(lex, w)
    table = 'f,s\nkai,kai x\nkai,kai y\nkai,kai z\n'
    w = ws_of(lex, table)
    args = dict(file='ex.csv', form_column='f', sentence_column='s')
    assert 'from_row=3' in ask(w, document='T1', **args)
    w = ws_of(lex, table)
    ask(w, document='T2', from_row=3, **args)
    assert [r['text'] for r in w.ops[0]['rows']] == ['kai z']


#: Letters, capitals, marks, right-to-left, spaces, joiners and punctuation.
PIECES = ['kai', 'Kai', 'KAI', 'ni', 'e\u0301', '\u00e9', '\u05e9\u05dc\u05d5\u05dd', '\u0645\u0627', '\U0001e2c0', '.', ',',
          '-', '\u2019', "'", '\u00a0', '\ufeff', '\u200b', '\u200f', '\n', '\r\n', '\u2028', '\x1f', ' ', ' ', ' ', '\t', '3',
          '\u00df', '\u0130', '\u0e44\u0e1b', '\u5403']


@pytest.mark.parametrize('rule', [{'type': 'unicodePunctuation', 'whitelist': ["'", '-']},
                                  {'type': 'blacklist', 'blacklist': ['.', 'ni']}, None])
def test_the_words_planned_are_the_ones_the_server_makes(lex, rule):
    """A word planned that the server does not make would leave its sentence
    without the link the card counted."""
    import random
    rnd = random.Random(1)
    lines = [examples._line(''.join(rnd.choice(PIECES) for _ in range(rnd.randint(1, 9)))) for _ in range(500)]
    lines = [t for t in lines if t]
    if rule:
        lex.client.token_layers.set_config(lex.ids[WORD_LAYER], 'plaid', 'ignoredTokens', rule)
    else:
        lex.client.token_layers.delete_config(lex.ids[WORD_LAYER], 'plaid', 'ignoredTokens')
    w = ws_of(lex)
    call_tool(w, 'create_document', {'name': 'Ex', 'text': '\n'.join(lines)})
    apply(lex, w)
    doc = doc_of(lex)
    assert len(doc.sentences) == len(lines)
    for s, text in zip(doc.sentences, lines):
        assert [(x.begin - s.begin, x.end - s.begin) for x in s.words] == examples._runs(w, text), ascii(text)


COLUMNS = {'file': 'ex.csv', 'form_column': 'form', 'sentence_column': 'sentence'}


def translation_of(w):
    return w.project.fields_by_scope('Sentence')[0].name


def test_a_sentence_twice_in_a_table_is_linked_where_its_own_translation_is(lex):
    """The first row settles no word, so its sentence stands unlinked in the
    document. The second row's word is linked in the second sentence, whose
    translation is that row's."""
    entry(lex, 'kai')
    ni = entry(lex, 'ni')
    w = ws_of(lex, 'form,sentence,english\nkai,ha ni,first\nni,ha ni,second\n')
    ask(w, **COLUMNS, translation_column='english', translation_field=translation_of(w))
    apply(lex, w)
    doc = doc_of(lex)
    assert field(doc) == ['first', 'second']
    assert {k: v[0] for k, v in linked(doc).items()} == {(2, 'ni'): ni}
    assert examples_of(lex, ni) == [{'document': doc.id, 'token': linked(doc)[2, 'ni'][1]}]


def test_a_text_example_is_not_replaced_where_its_translation_would_be_lost(lex):
    kai = entry(lex, 'kai', ('Ha\nkai', 'He ate'), ('kai po', 'Eat that'), ('kai ni', 'Eat this'))
    w = ws_of(lex, 'form,sentence,english\nkai,Ha kai,He ate\nkai,kai po,\nkai,kai ni,Eat it\n')
    ask(w, **COLUMNS, translation_column='english', translation_field=translation_of(w))
    apply(lex, w)
    exs = examples_of(lex, kai)
    # The first says all its text did, over a line break. The others stay, and
    # their rows' sentences come after them.
    assert [e.get('translation', 'sentence') for e in exs] == ['sentence', 'Eat that', 'Eat this', 'sentence', 'sentence']
    # A document of the name with the sentences and not the translations is another document.
    po = entry(lex, 'po', ('nga po', 'go'))
    w = ws_of(lex)
    call_tool(w, 'create_document', {'name': 'Mine', 'text': 'nga po'})
    apply(lex, w)
    w = ws_of(lex)
    assert 'already exists' in ask(w, entries=['po'], document='Mine', translation_field=translation_of(w))
    assert not w.ops and examples_of(lex, po) == [{'text': 'nga po', 'translation': 'go'}]


FORMS = ['kai', '\u0e44\u0e1b', 'ni', '\u00e9', '\u05e9\u05dc\u05d5\u05dd', 'KAI ni', '\u0130', '-ni', '.']


@pytest.mark.parametrize('seed_', range(4))
def test_made_up_sentences_each_link_their_own_entry(lex, seed_):
    """Every sentence linked is linked once, to the entry whose example it
    was, on a word spelled as the entry, and no example is lost or doubled."""
    import random

    from plaid_agent.igt import fit
    rnd = random.Random(seed_)
    made = {}
    for form in FORMS + ['kai']:
        exs = [(''.join(rnd.choice(PIECES) for _ in range(rnd.randint(1, 9))), rnd.choice(['', 't1', 't2']))
               for _ in range(12)]
        item_id = entry(lex, form, *exs, gloss='g')
        made[item_id] = (form, examples_of(lex, item_id))
    w = ws_of(lex)
    assert 'Planned' in ask(w, translation_field=translation_of(w))
    apply(lex, w)
    doc = doc_of(lex)
    at = {m.id: (s, x, m.link) for s in doc.sentences for x in s.words for m in x.morphemes if m.link}
    seen = []
    for item_id, (form, was) in made.items():
        now = examples_of(lex, item_id)
        assert len(now) == len(was)
        for old, new in zip(was, now):
            if 'text' in new:
                assert new == old
                continue
            s, word, link = at[new['token']]
            seen.append(new['token'])
            assert link.item_id == item_id and fit.form_key(word.surface) == fit.form_key(form)
            assert s.text.strip() == examples._line(old['text'])
            assert (s.fields['Translation'].value if 'Translation' in s.fields else '') == old['translation']
    assert sorted(seen) == sorted(at) and len(doc.sentences) == len(at) == w.ops[0]['detail']['examples']['links']


def test_an_entry_changed_while_the_plan_is_written_is_left_as_it_is(lex, monkeypatch):
    """After the check and before the links: the person's list stands, and the
    sentence is in the document without a link."""
    kai, ni = entry(lex, 'kai', 'ha', 'kai ni'), entry(lex, 'ni', 'ha ni')
    real = examples._write_document

    def meanwhile(ctx, op):
        doc_id = real(ctx, op)
        lex.client.vocab_items.patch_metadata(kai, [{'op': 'set', 'path': ['examples'], 'value': [{'text': 'kai ni'}]}])
        return doc_id
    monkeypatch.setattr(examples, '_write_document', meanwhile)
    w = ws_of(lex)
    ask(w)
    apply(lex, w)
    assert examples_of(lex, kai) == [{'text': 'kai ni'}] and len(doc_of(lex).sentences) == 2
    assert {v[0] for v in linked(doc_of(lex)).values()} == {ni}


def test_the_same_call_with_named_words_finishes_a_plan_partly_applied(lex, monkeypatch):
    ids = [entry(lex, form, f'{form}la ni', 'ha') for form in ('kai', 'po')]
    words = [{'number': 1, 'word': 1, 'form': 'kaila'}, {'number': 3, 'word': 1, 'form': 'pola'}]
    monkeypatch.setattr(examples, 'ENTRIES_PER_WRITE', 1)
    real, calls = examples._write_entries, []

    def stops(*a):
        calls.append(1)
        if len(calls) == 2:
            raise RuntimeError('stopped')
        return real(*a)
    monkeypatch.setattr(examples, '_write_entries', stops)
    w = ws_of(lex)
    assert '3. "po"' in ask(w, 'unsettled')
    ask(w, words=words)
    with pytest.raises(PlanError):
        apply(lex, w)
    monkeypatch.setattr(examples, '_write_entries', real)
    w = ws_of(lex)
    assert '1 link, 1 example' in ask(w, words=words)
    apply(lex, w)
    assert {v[0] for v in linked(doc_of(lex)).values()} == set(ids)
    assert [['text' in e for e in examples_of(lex, i)] for i in ids] == [[False, True]] * 2


def test_an_entry_of_the_same_plan_is_refused_by_name(lex):
    w = ws_of(lex)
    call_tool(w, 'create_entry', {'form': 'nga', 'lexicon': LEX})
    assert 'created by this same plan' in ask(w, entries=['nga'])


def test_with_morphemes_off_the_link_and_the_example_are_on_the_word(live_client):
    raw = project_raw()
    morphemes = raw['text_layers'][0]['token_layers'][2]
    morphemes['span_layers'], morphemes['config']['igt'] = [], {'showInAnalyze': False}
    s = seed(live_client, raw, {}, {VOCAB: lexicon_raw()}, name='igt-agent examples test, morphemes off')
    try:
        s.lex_id = s.client.vocab_layers.create(s.project_id, LEX)['id']
        kai = entry(s, 'kai', 'Kai ni.')
        w = ws_of(s)
        assert w.project.morphemes_hidden
        ask(w)
        apply(s, w)
        doc = doc_of(s)
        [word] = [x for x in doc.sentences[0].words if x.surface == 'Kai']
        assert word.link.item_id == kai and examples_of(s, kai) == [{'document': doc.id, 'token': word.id}]
        assert all(m.virtual for m in word.morphemes)
    finally:
        s.delete()
