"""Unit tests for the pure parts of the LLM analyze service (no model, no server).
Run: pytest plaid-igt/services/tests
(Lives under tests/ because bb/pipeline.clj bundles every services/*.py into the jar.)"""
import importlib.util
import pathlib

import pytest

from plaid_client.workflows.llm import Reply

_spec = importlib.util.spec_from_file_location(
    'igt_analyze_llm', pathlib.Path(__file__).parent.parent / 'igt_analyze_llm.py')
llm = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(llm)


def test_first_gloss_line_strips_labels_and_prose():
    assert llm.first_gloss_line('Glosses: house(ev)-PL(ler) come(gel)') == 'house(ev)-PL(ler) come(gel)'
    assert llm.first_gloss_line('Sure, here you go:\n`house(ev)-PL(ler)`\nHope this helps') == 'house(ev)-PL(ler)'
    assert llm.first_gloss_line('no glosses at all') == ''


def test_first_gloss_line_keeps_a_colon_inside_a_gloss():
    assert llm.first_gloss_line('sbj:3(ka)-go(pi) house(in)') == 'sbj:3(ka)-go(pi) house(in)'
    assert llm.first_gloss_line('1SG:NOM(ni) see(mi)') == '1SG:NOM(ni) see(mi)'
    assert llm.first_gloss_line('Glosses: sbj:3(ka)-go(pi)') == 'sbj:3(ka)-go(pi)'


def entry(form, gloss, count=0, type_=None, pos=None):
    return {'id': form, 'form': form, 'vocab': 'L', 'gloss': gloss, 'pos': pos, 'type': type_, 'count': count}


def test_matching_entries_are_substrings_ranked_by_precedent_then_length():
    entries = [entry('ler', 'PL', 5, 'suffix'), entry('x', 'no', 9), entry('ev', 'house', 1, pos='N'),
               entry('-den', 'ABL', 5, 'suffix'), entry('evler', 'houses', 5)]
    hits = llm.matching_entries(entries, ['Evlerden'])
    assert [e['form'] for e in hits] == ['evler', '-den', 'ler', 'ev']
    assert llm.matching_entries(entries, ['kedi']) == []
    assert llm.format_entry(entry('ler', 'PL', 5, 'suffix')) == 'ler: PL [suffix]'
    assert llm.format_entry(entry('ev', 'house', pos='N')) == 'ev: house [N]'


def test_vocab_entries_leave_out_a_headword_that_only_holds_senses():
    items = [
        {'id': 'h', 'form': 'kwatha', 'metadata': {'morphType': 'stem'}},
        {'id': 's1', 'form': 'kwatha', 'metadata': {'gloss': 'do', 'parent': 'h'}},
        {'id': 's2', 'form': 'kwatha', 'metadata': {'gloss': 'make', 'parent': 'h'}},
        # A headword with a gloss of its own stays, senses or not.
        {'id': 'g', 'form': 'ntsi', 'metadata': {'gloss': 'tree'}},
        {'id': 'gs', 'form': 'ntsi', 'metadata': {'gloss': 'wood', 'parent': 'g'}},
        # So does an entry with no gloss and nothing under it: it is all there is.
        {'id': 'bare', 'form': 'zi', 'metadata': {}},
    ]
    entries = llm.vocab_entries(items, 'L', gloss_key='gloss', pos_key='pos')
    assert [e['id'] for e in entries] == ['s1', 's2', 'g', 'gs', 'bare']
    assert all(e['vocab'] == 'L' for e in entries)
    # The form the container carried is still reachable through its senses.
    assert [e['form'] for e in llm.matching_entries(entries, ['kwatha'])] == ['kwatha', 'kwatha']


def test_a_headword_no_sense_spells_out_is_kept():
    # Nothing makes a sense carry its headword's form: it can be added under
    # another, or renamed. Then the headword is the only thing spelling it.
    items = [
        {'id': 'h', 'form': 'kwatha', 'metadata': {}},
        {'id': 's1', 'form': 'kuphika', 'metadata': {'gloss': 'do', 'parent': 'h'}},
    ]
    entries = llm.vocab_entries(items, 'L', gloss_key='gloss', pos_key='pos')
    assert [e['id'] for e in entries] == ['h', 's1']
    assert [e['form'] for e in llm.matching_entries(entries, ['kwatha'])] == ['kwatha']


def test_a_broken_parent_leaves_the_entry_in_the_model_s_reach():
    """The app's buildSenseTree ignores a parent that names the item itself,
    names nothing, or lies on a cycle, and calls those items entries. Reading
    the raw key instead dropped a glossless one from the prompt, so the form
    came back unglossed with nothing to say why."""
    lone = [{'id': 'x', 'form': 'zi', 'metadata': {'parent': 'x'}}]
    assert [e['id'] for e in llm.vocab_entries(lone, 'L', gloss_key='gloss', pos_key='pos')] == ['x']

    # A parent naming nothing: the headword is kept because no sense of it
    # spells its form, which the old rule also got right by accident, so this
    # pins the pair rather than the single item.
    dangling = [{'id': 'p', 'form': 'zi', 'metadata': {}},
                {'id': 'y', 'form': 'zi', 'metadata': {'parent': 'gone'}}]
    assert [e['id'] for e in llm.vocab_entries(dangling, 'L', gloss_key='gloss', pos_key='pos')] == ['p', 'y']

    cycle = [{'id': 'f1', 'form': 'nya', 'metadata': {'parent': 'f2'}},
             {'id': 'f2', 'form': 'nya', 'metadata': {'parent': 'f1'}}]
    assert [e['id'] for e in llm.vocab_entries(cycle, 'L', gloss_key='gloss', pos_key='pos')] == ['f1', 'f2']


def test_entries_read_the_sense_tree_as_the_app_does():
    """R1-DEBT-CORE-9: one Python reading of the sense tree, the app's
    (plaid_client.workflows.igt.senses). A sense made by hand carries no morph
    type and is read by its headword's, and an item under a cycle is a sense
    of the cycle member it names."""
    items = [{'id': 'h', 'form': 'kwatha', 'metadata': {'morphType': 'stem', 'gloss': 'do'}},
             {'id': 's', 'form': 'kwatha', 'metadata': {'gloss': 'make', 'parent': 'h'}}]
    assert [e['type'] for e in llm.vocab_entries(items, 'L', gloss_key='gloss', pos_key='pos')] == ['stem', 'stem']

    below = [{'id': 'a', 'form': 'nya', 'metadata': {'parent': 'b'}},
             {'id': 'b', 'form': 'nyo', 'metadata': {'parent': 'a', 'gloss': 'x'}},
             {'id': 'c', 'form': 'nya', 'metadata': {'parent': 'a', 'gloss': 'y'}}]
    # `a` holds no gloss and its sense `c` spells it, so it is left out
    assert [e['id'] for e in llm.vocab_entries(below, 'L', gloss_key='gloss', pos_key='pos')] == ['b', 'c']


def example(text, line=None):
    """A pool entry as load_examples makes one."""
    words = text.split()
    return {'text': text, 'translation': '', 'line': line or text, 'feats': llm.example_features(words)}


def ranked(pool, words, k):
    return [e['line'] for e in llm.rank_examples(pool, llm.example_index(pool), words, k)]


def test_a_shared_stem_outranks_more_shared_function_words():
    """The rule an assistant job picks by (plaid_client.workflows.igt.similar):
    "gamdi" shares the stem of the unseen "gamda", and the others share two
    exact words every pool sentence has."""
    pool = [example('lili na ma'), example('gamdi na'), example('zozo na ma'), example('tete na ma')]
    assert ranked(pool, ['Gamda', 'na', 'ma'], 1) == ['gamdi na']
    assert ranked(pool, ['gamda'], 0) == []


def test_the_same_pool_gives_the_same_list_twice():
    def pool():
        return [example(f'ka{i} zo{i % 3} ta') for i in range(30)]
    first = ranked(pool(), ['ka1', 'zo2'], 8)
    assert len(first) == 8 and first == ranked(pool(), ['ka1', 'zo2'], 8)


def test_the_sentence_in_hand_is_never_its_own_example(monkeypatch):
    """load_examples reads every other document and none of the one in hand,
    so an analysed sentence of it, the very sentence being glossed, is never
    shown."""
    texts = {'d1': ['gamda na'], 'd2': ['lili mumu', 'gamdi ka'], 'd3': ['zozo tete']}

    class Client:
        class projects:
            @staticmethod
            def list_documents(project_id):
                return [{'id': d} for d in texts]

        class documents:
            read = []

            @classmethod
            def get(cls, doc_id, include_body=False):
                cls.read.append(doc_id)
                return {'id': doc_id}

    def derive(doc, *layers, gloss_field=None, translation_field=None):
        return [{'words': [{'surface': w, 'morphs': []} for w in t.split()], 'translation': ''} for t in texts[doc['id']]], 'G'
    monkeypatch.setattr(llm, 'derive', derive)
    monkeypatch.setattr(llm, 'word_state', lambda w: 'protected')
    monkeypatch.setattr(llm, 'render_sentence', lambda s, g, *_: ' '.join(w['surface'] for w in s['words']))
    pool = llm.load_examples(Client, 'p', (), 'Gloss', None, exclude_doc_id='d1')
    assert Client.documents.read == ['d2', 'd3']
    assert ranked(pool, ['gamda', 'na'], 3) == ['gamdi ka', 'lili mumu', 'zozo tete']


def sentence(words):
    return {'words': words}


def morph(mid, form, gloss=None, morph_type=None, gloss_layer='G'):
    m = {'id': mid, 'metadata': {'form': form, **({'morphType': morph_type} if morph_type else {})}}
    spans = [(gloss_layer, {'value': gloss})] if gloss else []
    return m, spans


def test_render_sentence_writes_the_interleaved_line_or_nothing():
    m1, s1 = morph('m1', 'ev', 'house')
    m2, s2 = morph('m2', 'ler', 'PL', 'suffix')
    m3, s3 = morph('m3', 'da', 'TOP', 'enclitic')
    w = {'surface': 'evlerda', 'morphs': [m1, m2, m3], 'morph_spans': {'m1': s1, 'm2': s2, 'm3': s3}}
    assert llm.render_sentence(sentence([w]), 'G') == 'house(ev)-PL(ler)=TOP(da)'
    m4, s4 = morph('m4', 'kedi')  # no gloss: not an example
    assert llm.render_sentence(sentence([w, {'surface': 'kedi', 'morphs': [m4], 'morph_spans': {'m4': s4}}]), 'G') is None


def test_render_sentence_joins_a_linked_morpheme_by_its_entrys_type():
    # A linked morpheme stores no copy of its entry's type (R2, 2026-10-24).
    m1, s1 = morph('m1', 'ev', 'house')
    m2, s2 = morph('m2', 'da', 'TOP', 'suffix')
    w = {'surface': 'evda', 'morphs': [m1, m2], 'morph_spans': {'m1': s1, 'm2': s2},
         'morph_links': {'m2': [{'vocab_item': {'id': 'e-da'}, 'metadata': {}}]}}
    assert llm.render_sentence(sentence([w]), 'G') == 'house(ev)-TOP(da)'
    assert llm.render_sentence(sentence([w]), 'G', {'e-da': 'enclitic'}) == 'house(ev)=TOP(da)'


def test_build_user_prompt_layout():
    p = llm.build_user_prompt('Turkish', 'English', ['evlerden'], 'from the houses',
                              [entry('ler', 'PL', 5, 'suffix')],
                              [{'text': 'evler', 'translation': 'houses', 'line': 'house(ev)-PL(ler)'}])
    assert p.startswith('Language: Turkish. Glosses and translations in English.')
    assert 'Lexicon entries found in this sentence' in p and '  ler: PL [suffix]' in p
    assert 'Examples analyzed in this project, the most alike last:\n\nText: evler\nTranslation: houses\nGlosses: house(ev)-PL(ler)' in p
    # The examples come most alike first and are shown most alike last, as the head says.
    two = llm.build_user_prompt('Turkish', 'English', ['evlerden'], '', [],
                                [{'text': 'evler', 'translation': '', 'line': 'a'},
                                 {'text': 'ev', 'translation': '', 'line': 'b'}])
    assert ('Examples analyzed in this project, the most alike last:\n\nText: ev\nGlosses: b\n\n'
            'Text: evler\nGlosses: a\n\nNow gloss') in two
    assert p.endswith('Now gloss this sentence.\nText: evlerden\nTranslation: from the houses\nGlosses:')
    bare = llm.build_user_prompt('Turkish', 'English', ['evlerden'], '', [], [])
    assert 'Lexicon' not in bare and 'Examples' not in bare and bare.endswith('Text: evlerden\nGlosses:')


def test_tagset_paragraph_states_the_rule_and_lists_tags_within_budget():
    t = {'name': 'Leipzig', 'mode': 'mixed', 'delimiters': '.:',
         'values': [{'value': 'PL', 'description': 'plural'}, {'value': '1SG'}, {'value': 'PST', 'description': 'past'}]}
    p = llm.tagset_paragraph(t)
    assert p.startswith('The gloss field is held to the tagset "Leipzig". A grammatical tag')
    assert "joins its parts with '.' or ':'." in p
    assert 'shown to the linguist for review' in p
    assert p.endswith('Tags (tag: meaning):\n  PL: plural\n  1SG\n  PST: past')
    assert llm.tagset_paragraph(t, max_values=2).endswith('\n  1SG\n  ... and 1 more')
    assert llm.tagset_paragraph(None) == ''
    closed = llm.tagset_paragraph({'name': 'POS', 'mode': 'closed', 'delimiters': '', 'values': []})
    assert closed == 'The gloss field is held to the tagset "POS". Only the listed values are accepted.'


def test_lexicon_precedent_counts_this_project_s_links_only():
    """A vocabulary shared with another project is ranked by the links made
    in the project being glossed (ruling, 2026-09-27). The fake server
    counts over the projects the query's scope names, or over every project
    when it names none, as core does."""
    links = {'p1': {'kai1': 1}, 'p2': {'kai2': 3}}
    seen = []

    class VocabLayers:
        def get(self, vid, include_items=False):
            return {'name': 'L', 'items': [{'id': 'kai1', 'form': 'kai', 'metadata': {'gloss': 'go'}},
                                           {'id': 'kai2', 'form': 'kai', 'metadata': {'gloss': 'eat'}}]}

    class Client:
        vocab_layers = VocabLayers()

        def query(self, body):
            seen.append(body)
            counts = {}
            for p in (body.get('scope') or {}).get('project_ids') or list(links):
                for item, n in links[p].items():
                    counts[item] = counts.get(item, 0) + n
            return {'results': [[k, n] for k, n in counts.items()]}

    entries = llm.load_lexicon(Client(), {'id': 'p1', 'vocabs': [{'id': 'v', 'name': 'L'}]})
    assert {e['id']: e['count'] for e in entries} == {'kai1': 1, 'kai2': 0}
    assert [e['id'] for e in llm.matching_entries(entries, ['kai'])] == ['kai1', 'kai2']
    assert all(b['scope'] == {'project_ids': ['p1']} for b in seen)


def test_entry_types_cover_the_headwords_the_prompt_leaves_out():
    """A gloss-less headword whose sense spells it out is left out of the
    prompt's lexicon, but a morpheme linked straight to it still goes by its
    type in the examples, so the types come from every item."""
    class VocabLayers:
        def get(self, vid, include_items=False):
            return {'name': 'L', 'items': [{'id': 'h', 'form': 'ri', 'metadata': {'morphType': 'enclitic'}},
                                           {'id': 's', 'form': 'ri', 'metadata': {'gloss': 'and', 'parent': 'h'}}]}

    class Client:
        vocab_layers = VocabLayers()

        def query(self, body):
            return {'results': []}

    types = {}
    entries = llm.load_lexicon(Client(), {'id': 'p1', 'vocabs': [{'id': 'v', 'name': 'L'}]}, entry_types=types)
    assert [e['id'] for e in entries] == ['s']
    assert types == {'h': 'enclitic', 's': 'enclitic'}


def test_the_lexicon_s_gloss_and_part_of_speech_come_from_stored_settings():
    """Never from a key's name: the gloss is the entry field the gloss field
    pairs with, else the vocabulary's gloss-role field, and the part of speech
    its part-of-speech-role field. A key called gloss with neither is nothing."""
    vocab = {'config': {'igt': {'fields': {'gloss': {}, 'Meaning': {'role': 'gloss'},
                                           'Category': {'role': 'pos'}, 'pos': {}}}}}
    assert llm.role_field(vocab['config'], 'gloss') == 'Meaning' and llm.role_field(vocab['config'], 'pos') == 'Category'
    assert llm.role_field({}, 'gloss') is None
    items = [{'id': 'a', 'form': 'ev', 'metadata': {'gloss': 'no', 'Meaning': 'house', 'pos': 'X',
                                                    'Category': 'N', 'gloss (es)': 'casa'}}]
    [e] = llm.vocab_entries(items, 'L', gloss_key='Meaning', pos_key='Category')
    assert (e['gloss'], e['pos']) == ('house', 'N')
    [e] = llm.vocab_entries(items, 'L', gloss_key='gloss (es)', pos_key=None)
    assert (e['gloss'], e['pos']) == ('casa', None)
    project = {'text_layers': [{'token_layers': [{'span_layers': [
        {'id': 'g', 'config': {'igt': {'lexiconField': 'gloss (es)'}}}, {'id': 'h', 'config': {}}]}]}]}
    assert llm.lexicon_field_of(project, 'g') == 'gloss (es)' and llm.lexicon_field_of(project, 'h') is None


def test_the_core_gloss_field_comes_first_among_the_fields_holding_its_role():
    """Two fields with the gloss role: the core gloss field is the one read,
    wherever the config stores it, as the agent and the exports read it. The
    app pins only the immutable core fields, so the rest, the core pos field
    included, keep the stored order."""
    vocab = {'config': {'igt': {'fields': {'gloss (ru)': {'role': 'gloss'}, 'Category': {'role': 'pos'},
                                           'gloss': {'role': 'gloss'}, 'pos': {'role': 'pos'}}}}}
    assert llm.role_field(vocab['config'], 'gloss') == 'gloss' and llm.role_field(vocab['config'], 'pos') == 'Category'
    others = {'config': {'igt': {'fields': {'gloss (ru)': {'role': 'gloss'}, 'gloss (es)': {'role': 'gloss'}}}}}
    assert llm.role_field(others['config'], 'gloss') == 'gloss (ru)'


# --- a whole run with a fake model ----------------------------------------------

class _ReplyModel:
    """Answers every sentence with ``reply``."""

    def __init__(self, reply):
        self.reply = reply

    def complete(self, system, user, should_stop=None, on_busy=None):
        self.shown = system + user
        return self.reply

    def describe(self):
        return {'model': 'fake/m'}

    def usage_line(self):
        return 'fake/m'


def _run(reply, vocab=None, project_config=None, gloss_config=None):
    """One run over the sentence 'ev geliyor', nothing analyzed, with the
    model answering ``reply``. ``vocab`` is a linked vocabulary with its
    items. -> (service, result)"""
    from plaid_client import testing as servicetest
    doc = {'id': 'd1', 'version': 3, 'text_layers': [{
        'id': 'textL', 'text': {'id': 't', 'body': 'ev geliyor'},
        'token_layers': [
            {'id': 'sentL', 'tokens': [{'id': 's1', 'begin': 0, 'end': 10}],
             'span_layers': [{'id': 'trL', 'name': 'Translation',
                              'config': {'igt': {'scope': 'Sentence'}}, 'spans': []}]},
            {'id': 'wordL', 'tokens': [{'id': 'w1', 'begin': 0, 'end': 2, 'metadata': {}},
                                       {'id': 'w2', 'begin': 3, 'end': 10, 'metadata': {}}],
             'span_layers': [], 'vocabs': []},
            {'id': 'morphL', 'tokens': [{'id': 'm1', 'begin': 0, 'end': 2, 'precedence': 1, 'metadata': {}},
                                        {'id': 'm2', 'begin': 3, 'end': 10, 'precedence': 1, 'metadata': {}}],
             'span_layers': [{'id': 'glossL', 'name': 'Gloss',
                              'config': {'igt': {'scope': 'Morpheme'}}, 'spans': []}],
             'vocabs': []},
        ]}]}
    service = llm.LLMAnalyzeService()
    service.model = _ReplyModel(reply)
    service.REQUEST_SECRETS = ()
    layers = [{'token_layers': [{'span_layers': [{'id': 'glossL', 'config': {'igt': gloss_config or {}}}]}]}]
    service.client = servicetest.FakeClient([doc], project={
        'id': 'p1', 'config': project_config or {}, 'text_layers': layers, 'vocabs': [vocab] if vocab else []})
    if vocab:
        service.client.vocab_layers.get = lambda vid, include_items=False: vocab
    helper = servicetest.run(service, {
        'document_id': 'd1', 'project_id': 'p1', 'word_token_layer_id': 'wordL',
        'morpheme_token_layer_id': 'morphL', 'sentence_token_layer_id': 'sentL',
        'language': 'Turkish', 'gloss_field': 'Gloss', 'translation_field': 'Translation'})
    [result] = helper.results
    return service, result


def _glosses_written(service):
    return [call['args'][2] for kind, call in service.client.calls if kind == 'spans.create']


def test_the_last_word_of_a_cut_off_reply_is_not_written():
    """A truncated reply may end inside its last word, which can still align
    to its input word. That word is left unaligned and the sentence is named
    as cut off."""
    from plaid_client.workflows.llm import Reply
    service, result = _run(Reply(text='house(ev) come(gel)', truncated=True))
    assert _glosses_written(service) == ['house']
    assert result['words_written'] == 1 and result['skipped']['unaligned'] == 1
    assert result['sentences_failed'] == [{'sentence_id': 's1',
                                           'reason': 'the reply was cut off at the token limit'}]


def test_a_cut_off_reply_with_no_glossed_line_is_one_failure():
    from plaid_client.workflows.llm import Reply
    service, result = _run(Reply(text='', truncated=True))
    assert result['sentences_failed'] == [{'sentence_id': 's1',
                                           'reason': 'the reply was cut off at the token limit'}]
    assert _glosses_written(service) == []
    service, result = _run(Reply(text='I cannot gloss this.'))
    assert result['sentences_failed'] == [{'sentence_id': 's1', 'reason': 'no glossed line in the reply'}]


def test_a_gloss_with_a_space_is_written_for_the_model_with_an_underscore_and_stored_as_it_is():
    # igt-services-jobs-r2#2: "to come(gel)" was read as two words.
    from plaid_client.workflows.llm import Reply
    vocab = {'id': 'v1', 'name': 'Lexicon', 'config': {'igt': {'fields': {'gloss': {'role': 'gloss'}}}}, 'items': [
        {'id': 'i1', 'form': 'gel', 'metadata': {'gloss': 'to come'}},
        {'id': 'i2', 'form': 'ev', 'metadata': {'gloss': 'house_own'}}]}
    service, result = _run(
        Reply(text='house_own(ev) to_come(gel)-my_own(iyor)'), vocab=vocab, gloss_config={'tagset': 'Tags'},
        project_config={'igt': {'tagsets': {'Tags': {'mode': 'suggest', 'values': [{'value': 'near past'}]}}}})
    assert 'gel: to_come' in service.model.shown and 'ev: house_own' in service.model.shown
    assert 'near_past' in service.model.shown and 'near past' not in service.model.shown
    assert _glosses_written(service) == ['house_own', 'to come', 'my_own']
    assert result['words_written'] == 2
    # A word left as one morpheme, its glosses joined.
    service, _ = _run(Reply(text='house_own(ev) to_come(geliyor)-PROG()'), vocab=vocab)
    assert _glosses_written(service) == ['house_own', 'to come-PROG']


def test_a_gloss_spelled_with_an_underscore_wins_over_one_spelled_with_a_space():
    for order in (['to go', 'to_go'], ['to_go', 'to go']):
        glosses = llm.GlossSpellings()
        assert [glosses.write(g) for g in order] == ['to_go', 'to_go']
        assert glosses.read('to_go') == 'to_go'


# --- a morpheme in several pieces ------------------------------------------------

def test_a_morpheme_in_pieces_is_shown_piece_by_piece_with_its_gloss_under_each():
    m1, s1 = morph('m1', 'ge_t', 'PTCP')
    m1['metadata']['pieceGaps'] = [1]
    m2, s2 = morph('m2', 'sag', 'say')
    w = {'surface': 'gesagt', 'morphs': [m1, m2], 'morph_spans': {'m1': s1, 'm2': s2}}
    assert llm.render_sentence(sentence([w]), 'G') == 'PTCP(ge_)-say(sag)-PTCP(_t)'
    del m1['metadata']['pieceGaps']
    assert llm.render_sentence(sentence([w]), 'G') == 'PTCP(ge_t)-say(sag)'


def test_a_circumfix_entry_is_found_in_a_word_that_holds_its_pieces_in_order():
    entries = [entry('ge_t', 'PTCP', type_='circumfix'), entry('t_ge', 'X'), entry('_', 'Y'), entry('sag', 'say')]
    assert [e['form'] for e in llm.matching_entries(entries, ['gesagt'], pieces=True)] == ['ge_t', 'sag']
    # Where no "_" is a gap it is a character, and the prompt is as it was.
    assert [e['form'] for e in llm.matching_entries(entries, ['gesagt'])] == ['sag']


def _forms_written(service):
    from plaid_client import apply_metadata_ops
    metas = [apply_metadata_ops({}, c[1]) if kind == 'tokens.patch_metadata' else c['kwargs']['metadata']
             for kind, c in service.client.calls if kind in ('tokens.patch_metadata', 'tokens.create')]
    return [(m['form'], m.get('pieceGaps')) for m in metas]


@pytest.mark.parametrize('entry_type, told', [('circumfix', True), ('suffix', False)])
def test_the_spelling_is_explained_and_read_only_where_the_project_has_one(entry_type, told):
    """A project whose forms merely hold a "_" is not told, and its "_" stays
    a character."""
    vocab = {'id': 'v1', 'name': 'Lexicon', 'config': {}, 'items': [
        {'id': 'i1', 'form': 'ge_yor', 'metadata': {'gloss': 'PROG', 'morphType': entry_type}}]}
    service, result = _run(Reply(text='house(ev) PROG(ge_)-come(li)-PROG(_yor)'), vocab=vocab)
    assert result['words_written'] == 2
    assert ('A morpheme in several pieces' in service.model.shown) is told
    if told:
        assert _forms_written(service) == [('ev', None), ('ge_yor', [1]), ('li', None)]
        assert _glosses_written(service) == ['house', 'PROG', 'come']
    else:
        assert _forms_written(service) == [('ev', None), ('ge_', None), ('li', None), ('_yor', None)]
        assert _glosses_written(service) == ['house', 'PROG', 'come', 'PROG']
