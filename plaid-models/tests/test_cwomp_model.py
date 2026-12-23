"""CWoMP's model code at its seams: how a project's analyses become training
data and lexicon entries, a whole request with the model stood in, the dev
set CWoMP's training can evaluate, and a model folder as trained before
the code moved here loading as it did. No torch and no GPU."""

import json
import sys
import types

import pytest
from plaid_client import BaseService, testing as servicetest

from plaid_models.plugins import cwomp_model as cwomp

DOC = 'd1'

REQUEST = {
    'document_id': DOC,
    'project_id': 'p1',
    'word_token_layer_id': 'wordL',
    'morpheme_token_layer_id': 'morphL',
    'sentence_token_layer_id': 'sentL',
    'gloss_field': 'Gloss',
    'translation_field': 'Translation',
    'overwrite': False,
}


# --- the lexicon's spelling ----------------------------------------------------

def test_a_clitic_keeps_its_side_and_an_affix_of_the_same_form_stays_apart():
    enc = cwomp.encode_form('ra', 'enclitic')
    pro = cwomp.encode_form('ra', 'proclitic')
    affix = cwomp.encode_form('ra', 'suffix')
    assert len({enc, pro, affix}) == 3
    assert cwomp.decode_form(enc) == ('ra', 'enclitic')
    assert cwomp.decode_form(pro) == ('ra', 'proclitic')
    assert cwomp.decode_form(affix) == ('ra', None)
    # None of them is split by CWoMP's own reading of a word.
    for f in (enc, pro, affix):
        assert '-' not in f and '=' not in f


def test_hyphens_equals_and_spaces_inside_a_piece_survive_the_round_trip():
    for s in ('self-made', 'a=b', 'go out', 'plain'):
        e = cwomp.encode_piece(s)
        assert not set(e) & {'-', '=', ' '}
        assert cwomp.decode_piece(e) == s


def test_every_kind_of_whitespace_stays_inside_one_piece():
    for s_ in ('a\u00a0b', 'a\tb', 'a\u2009b', 'a b'):
        e = cwomp.encode_piece(s_)
        assert len(e.split()) == 1 and cwomp.decode_piece(e) == s_


def test_joiners_put_equals_on_the_clitic_side():
    assert cwomp.joiners_for([None, None, 'enclitic']) == ['-', '=']
    assert cwomp.joiners_for(['proclitic', None]) == ['=']
    assert cwomp.joiners_for([None]) == []


# --- training data -------------------------------------------------------------

def _word(surface, morphs, glosses):
    """A derived word: `morphs` [(form, metadata)], `glosses` [(value, metadata)]."""
    ms = [{'id': f'{surface}-{k}', 'metadata': {'form': f, **meta}} for k, (f, meta) in enumerate(morphs)]
    return {'surface': surface, 'morphs': ms, 'morph_links': {},
            'morph_spans': {m['id']: [('glossL', {'value': v, 'metadata': gm})]
                            for m, (v, gm) in zip(ms, glosses)}}


MACHINE = {'prov': 'inferred', 'provSource': 'service:x'}
VERIFIED = {**MACHINE, 'provConfirmed': True}


def test_a_word_counts_only_when_a_person_made_or_verified_every_piece():
    person = _word('evler', [('ev', {}), ('ler', {})], [('house', {}), ('PL', VERIFIED)])
    assert cwomp.trusted_analysis(person, 'glossL') == [('ev', 'house'), ('ler', 'PL')]
    machine_gloss = _word('evler', [('ev', {}), ('ler', {})], [('house', {}), ('PL', MACHINE)])
    assert cwomp.trusted_analysis(machine_gloss, 'glossL') is None
    machine_form = _word('evler', [('ev', MACHINE), ('ler', {})], [('house', {}), ('PL', {})])
    assert cwomp.trusted_analysis(machine_form, 'glossL') is None
    missing = _word('evler', [('ev', {}), ('ler', {})], [('house', {})])
    assert cwomp.trusted_analysis(missing, 'glossL') is None


def test_a_sentence_is_training_data_only_when_every_word_is_trusted():
    good = _word('ev', [('ev', {})], [('house', {})])
    bad = _word('gel', [('gel', {})], [('come', MACHINE)])
    s = {'id': 's1', 'translation': 'the  house', 'words': [good, good]}
    assert cwomp.sentence_record(s, 'glossL') == {
        'id': 's1', 't': 'ev ev', 'm': 'ev ev', 'g': 'house house', 'l': 'the house'}
    assert cwomp.sentence_record({**s, 'words': [good, bad]}, 'glossL') is None


def test_the_training_file_is_sigmorphon_lines(tmp_path):
    path = tmp_path / 'prj-train'
    cwomp.write_split(path, [{'t': 'a b', 'm': 'a b-c', 'g': 'x y-Z', 'l': 'tr'},
                             {'t': 'd', 'm': 'd', 'g': 'q', 'l': ''}])
    assert path.read_text() == '\\t a b\n\\m a b-c\n\\g x y-Z\n\\l tr\n\n\\t d\n\\m d\n\\g q\n'


def _linked(surface, morphs, links):
    """A word whose morphemes a person analyzed, with `links` [(item, metadata) or None]."""
    w = _word(surface, morphs, [('g%d' % k, {}) for k in range(len(morphs))])
    w['morph_links'] = {m['id']: ([{'vocab_item': {'id': l[0]}, 'metadata': l[1]}] if l else [])
                        for m, l in zip(w['morphs'], links)}
    return w


def test_an_entry_links_to_the_item_people_always_linked_it_to():
    c = cwomp.Confirmed()
    c.add_word(_linked('ev', [('ev', {})], [('item-ev', {})]), 'glossL')
    c.add_word(_linked('ev', [('ev', {})], [('item-ev', VERIFIED)]), 'glossL')
    assert c.link_for(('ev', 'g0')) == 'item-ev'
    # An unreviewed machine link is no evidence.
    c.add_word(_linked('ev', [('ev', {})], [('item-x', MACHINE)]), 'glossL')
    assert c.link_for(('ev', 'g0')) == 'item-ev'
    # A link this service proposed and a person confirmed with the rest of
    # the word is the service's own guess, not people's evidence.
    own = cwomp.Confirmed('service:cwomp')
    own.add_word(_linked('ev', [('ev', {})], [('item-x', {**VERIFIED, 'provSource': 'service:cwomp'})]), 'glossL')
    own.add_word(_linked('ev', [('ev', {})], [('item-ev', {**VERIFIED, 'provSource': 'service:other'})]), 'glossL')
    assert own.link_for(('ev', 'g0')) == 'item-ev'
    # People disagree: no link.
    c.add_word(_linked('ev', [('ev', {})], [('item-y', {})]), 'glossL')
    assert c.link_for(('ev', 'g0')) is None
    # Never linked: no link.
    c.add_word(_linked('su', [('su', {})], [None]), 'glossL')
    assert ('su', 'g0') in c.entries and c.link_for(('su', 'g0')) is None


def test_a_link_to_an_item_that_is_gone_is_forgotten():
    c = cwomp.Confirmed()
    c.add_word(_linked('ev', [('ev', {})], [('item-gone', {})]), 'glossL')
    c.add_word(_linked('ev', [('ev', {})], [('item-ev', {})]), 'glossL')
    assert c.link_for(('ev', 'g0')) is None   # disagreement
    c.keep_items({'item-ev'})                  # item-gone was merged into item-ev
    assert c.link_for(('ev', 'g0')) == 'item-ev'
    c.keep_items(set())
    assert c.link_for(('ev', 'g0')) is None


def test_merged_tallies_add_up():
    a, b = cwomp.Confirmed(), cwomp.Confirmed()
    a.add_word(_linked('ev', [('ev', {})], [('item-ev', {})]), 'glossL')
    b.add_word(_linked('ev', [('ev', {})], [('item-z', {})]), 'glossL')
    m = a.merged(b)
    assert m.entries == {('ev', 'g0')} and m.link_for(('ev', 'g0')) is None
    assert a.link_for(('ev', 'g0')) == 'item-ev'


# --- a request -----------------------------------------------------------------

class _Model:
    """Stands in for a loaded CwompModel: every word gets `picked`."""

    def __init__(self, picked):
        self.picked = picked
        self.lexicon = []
        self.queries = []

    def describe(self):
        return {'model': 'cwomp-test'}

    def set_lexicon(self, entries):
        self.lexicon = sorted(entries)

    def query(self, word, transcript, translation):
        q = f'{word}|{transcript}|{translation}'
        self.queries.append(q)
        return q

    def encode_queries(self, queries):
        return list(queries)

    def analyze_full(self, emb):
        return [{'form': f, 'gloss': g, 'prob': p, 'alternatives': dict(alts),
                 'form_prob': None if p is None else min(1.0, sum(alts.values()) if alts else p)}
                for f, g, p, *rest in self.picked for alts in [rest[0] if rest else {}]]


def _document():
    return {
        'id': DOC, 'version': 3,
        'text_layers': [{
            'id': 'textL', 'text': {'id': 't', 'body': 'ev geliyor .'},
            'token_layers': [
                {'id': 'sentL', 'name': 'Sentences', 'tokens': [{'id': 's1', 'begin': 0, 'end': 12}],
                 'span_layers': [{'id': 'trL', 'name': 'Translation', 'config': {'igt': {'scope': 'Sentence'}},
                                  'spans': [{'id': 'tr1', 'tokens': ['s1'], 'value': 'the house comes'}]}],
                 'vocabs': []},
                {'id': 'wordL', 'name': 'Words',
                 'config': {'plaid': {'ignoredTokens': {'type': 'unicodePunctuation', 'whitelist': []}}},
                 'tokens': [{'id': 'w1', 'text': 't', 'begin': 0, 'end': 2, 'metadata': {}},
                            {'id': 'w2', 'text': 't', 'begin': 3, 'end': 10, 'metadata': {}},
                            {'id': 'w3', 'text': 't', 'begin': 11, 'end': 12, 'metadata': {}}],
                 'span_layers': [], 'vocabs': []},
                {'id': 'morphL', 'name': 'Morphemes', 'tokens': [],
                 'span_layers': [{'id': 'glossL', 'name': 'Gloss', 'config': {'igt': {'scope': 'Morpheme'}},
                                  'spans': []}],
                 'vocabs': []},
            ],
        }],
    }


class _Analyzer(cwomp.CwompAnalyzer, BaseService):
    """The analyzer with its model given, run as a service is (the host's
    ChannelService does the same with the plug-in's ``handle``)."""

    def __init__(self, model):
        BaseService.__init__(self, 'trained-g', 'CWoMP (Gloss, trained on this project)', 'A test channel')
        cwomp.CwompAnalyzer.__init__(self)
        self.service_id = 'trained-g'
        self.model = model

    def process_request(self, request_data, response_helper):
        self.process(self.model, request_data, response_helper)


def _service(picked, config=None):
    model = _Model(picked)
    service = _Analyzer(model)
    confirmed = cwomp.Confirmed()
    confirmed.entries = {('ev', 'house'), ('gel', 'come')}
    confirmed.links = {('gel', 'come'): cwomp.Counter({'item-gel': 3})}
    service.confirmed_for = lambda *a: confirmed
    service.live_vocab = lambda project: ({'item-gel'}, {})
    service.client = servicetest.FakeClient([_document()], project={'id': 'p', 'config': config or {}})
    return service, model


def test_every_morpheme_and_gloss_carries_its_probability_and_a_clitic_its_side():
    enclitic = cwomp.encode_form('yor', 'enclitic')
    service, model = _service([('gel', 'come', 0.9, {'come': 0.9, 'arrive': 0.08, 'go': 0.002}),
                               (enclitic, 'PROG', 0.4)])
    helper = servicetest.run(service, REQUEST)
    assert helper.errors == []
    [result] = helper.results
    assert result['words_written'] == 2
    # The query had the word, its sentence and the translation.
    assert model.queries[0] == 'ev|ev geliyor|the house comes'
    morphs = [c['kwargs']['metadata'] for kind, c in service.client.calls if kind == 'tokens.create']
    assert [m['form'] for m in morphs] == ['gel', 'yor', 'gel', 'yor']
    assert [m.get('morphType') for m in morphs] == [None, 'enclitic', None, 'enclitic']
    # A morpheme's probability is its form's: every entry of that form summed.
    assert [round(m['provProb'], 3) for m in morphs] == [0.982, 0.4, 0.982, 0.4]
    assert morphs[0]['provDetail']['boundaries'] == '='
    glosses = [(c['args'][2], c['args'][3]) for kind, c in service.client.calls if kind == 'spans.create']
    # `gel` was always linked to one item, the enclitic never: only `gel` is linked.
    # The alternatives the model weighed ride on the gloss, with the item each
    # would link to; one alternative alone is no list.
    details = [m['provDetail'] for _, m in glosses]
    assert details[0]['valueProbs'] == {'come': 0.9, 'arrive': 0.08}
    assert details[0]['valueLinks'] == [{'value': 'come', 'item': 'item-gel', 'prob': 0.9}]
    assert 'valueProbs' not in details[1]
    links = [c['args'] for kind, c in service.client.calls if kind == 'vocab_links.create']
    assert [(item, meta['provProb']) for item, _, meta in links] == [('item-gel', 0.9)] * 2
    assert [(v, m['provProb']) for v, m in glosses] == [('come', 0.9), ('PROG', 0.4)] * 2


def test_a_clitic_linked_to_a_typed_entry_stores_no_type_of_its_own():
    """A linked morpheme goes by its entry's type (R2): over an entry that goes
    by one, the clitic type CWoMP read off the form is a hidden copy the app's
    link takes off. Over an untyped entry it stays. The types are read when
    the run writes, not from the cached lexicon."""
    enclitic = cwomp.encode_form('yor', 'enclitic')
    for entry_types, stored in (({'item-yor': 'suffix'}, None), ({}, 'enclitic')):
        service, _ = _service([('gel', 'come', 0.9), (enclitic, 'PROG', 0.9)])
        service.confirmed_for('p', 'Gloss', None, print).links[(enclitic, 'PROG')] = cwomp.Counter({'item-yor': 2})
        service.live_vocab = lambda project, t=entry_types: ({'item-gel', 'item-yor'}, t)
        servicetest.run(service, REQUEST)
        morphs = [c['kwargs']['metadata'] for kind, c in service.client.calls if kind == 'tokens.create']
        assert [m.get('morphType') for m in morphs] == [None, stored] * 2, entry_types
        links = [c['args'][0] for kind, c in service.client.calls if kind == 'vocab_links.create']
        assert links == ['item-gel', 'item-yor'] * 2


def _written_chains(service):
    """Each word's new morphemes' metadata, in the order written."""
    morphs = [c['kwargs']['metadata'] for kind, c in service.client.calls if kind == 'tokens.create']
    return [morphs[:len(morphs) // 2], morphs[len(morphs) // 2:]]


def test_a_clitic_carries_the_equals_rules_record_linked_or_not():
    """CWoMP's clitic types are read off "="-spelled lexicon forms, so they
    are written as the "=" rule's, with its record and the "=" before the
    morpheme after it, as a person typing "=" leaves them. Without the record
    a person's later link to an untyped entry took the type off, and the
    "=" with it (REV-FX-CLEANUP-1)."""
    enclitic = cwomp.encode_form('yor', 'enclitic')
    for linked in (False, True):
        service, _ = _service([('gel', 'come', 0.9), (enclitic, 'PROG', 0.9)])
        if linked:
            service.confirmed_for('p', 'Gloss', None, print).links[(enclitic, 'PROG')] = cwomp.Counter({'item-yor': 2})
            service.live_vocab = lambda project: ({'item-gel', 'item-yor'}, {})
        servicetest.run(service, REQUEST)
        for gel, yor in _written_chains(service):
            assert 'morphType' not in gel and 'equalsBefore' not in gel, linked
            assert (yor['morphType'], yor['morphTypeFromEquals'], yor['equalsBefore']) == \
                ('enclitic', 'enclitic', True), linked


def test_a_later_edit_reads_the_same_types_the_service_wrote():
    """The "=" rule reads a chain by position (R47): a two-piece word's "="
    types its last piece, a "=" after the first piece of a longer word types
    that piece, whichever side CWoMP read. Its sides are
    written as the rule reads them, so reading the word again (rereadEquals,
    on any later edit) changes nothing."""
    from plaid_client.workflows.igt.interlinear import reread_equals
    pro = cwomp.encode_form('ka', 'proclitic')
    enc = cwomp.encode_form('yor', 'enclitic')
    for picked, types in (([(pro, 'DET'), ('gel', 'come')], [None, 'enclitic']),
                          ([(pro, 'DET'), ('gel', 'come'), ('ler', 'PL')], ['proclitic', None, None]),
                          ([('gel', 'come'), (enc, 'PROG'), ('ler', 'PL')], ['proclitic', None, None]),
                          ([('gel', 'come'), ('ler', 'PL'), (enc, 'PROG')], [None, None, 'enclitic'])):
        service, _ = _service([(f, g, 0.9) for f, g in picked])
        servicetest.run(service, REQUEST)
        for chain in _written_chains(service):
            assert [m.get('morphType') for m in chain] == types, picked
            pieces = [{'morph_type': m.get('morphType'), 'type_from_equals': m.get('morphTypeFromEquals'),
                       'equals_before': m.get('equalsBefore'), 'entry_type': None} for m in chain]
            assert reread_equals(pieces) == [None] * len(chain), picked
            # The "=" CWoMP read stays where it was.
            joints = ['=' if m.get('equalsBefore') else '-' for m in chain[1:]]
            assert joints == cwomp.joiners_for([cwomp.decode_form(f)[1] for f, _ in picked]), picked


def test_a_link_the_model_doubts_is_not_proposed():
    service, _ = _service([('gel', 'come', 0.45)], config={'plaid': {'confidence': {'threshold': 0.5}}})
    servicetest.run(service, REQUEST)
    assert not [c for kind, c in service.client.calls if kind == 'vocab_links.create']
    service, _ = _service([('gel', 'come', 0.45)], config={'plaid': {'confidence': {'threshold': 0.4}}})
    servicetest.run(service, REQUEST)
    assert [c for kind, c in service.client.calls if kind == 'vocab_links.create']


def test_an_uncalibrated_model_writes_no_probability():
    service, _ = _service([('gel', 'come', None)])
    servicetest.run(service, REQUEST)
    morphs = [c['kwargs']['metadata'] for kind, c in service.client.calls if kind == 'tokens.create']
    assert morphs and all('provProb' not in m for m in morphs)


def test_a_translation_field_of_another_scope_is_named_as_missing():
    # derive reads the translation only from a Sentence-scope field, so a field
    # of that name with another scope gives no translation, and the run says so.
    service, _ = _service([('gel', 'come', 0.9)])
    service.client = servicetest.FakeClient([_scoped_translation(_document(), 'Word')],
                                            project={'id': 'p', 'config': {}})
    helper = servicetest.run(service, REQUEST)
    assert helper.errors == []
    assert helper.results[0]['translation_field_missing'] == 'Translation'


def _scoped_translation(doc, scope):
    doc['text_layers'][0]['token_layers'][0]['span_layers'][0]['config']['igt']['scope'] = scope
    return doc


def test_the_result_is_the_analyze_shape_and_the_run_is_held_from_the_read():
    """R15 and R18: the document is held from its read through the writes,
    and the result is the one analyze shape every analyzer sends: a word the
    model gave nothing for counts under skipped.unaligned, and
    sentences_failed is always there."""
    service, model = _service([])
    helper = servicetest.run(service, REQUEST)
    assert helper.errors == []
    [result] = helper.results
    assert result['words_written'] == 0
    assert result['skipped'] == {'protected': 0, 'precedent': 0, 'unaligned': 2}
    assert result['sentences_failed'] == []
    assert 'message' not in result and 'notice' not in result
    kinds = service.client.kinds
    reads = [i for i, k in enumerate(kinds) if k == 'read']
    assert kinds.index('lock') < min(reads) and kinds[-1] == 'unlock'


# --- the lexicon a request sets ----------------------------------------------------

def test_a_requests_lexicon_replaces_the_last_ones():
    """A served model is given each project's confirmed entries per request.
    Embeddings are kept for the entries in use only, so they do not grow
    with every request, and an entry is embedded once while it stays."""
    import contextlib

    class Torch:
        no_grad = staticmethod(contextlib.nullcontext)
        stack = staticmethod(lambda xs: list(xs))
        cat = staticmethod(lambda parts: type('V', (), {'to': lambda self, d: self})())

    class Encoder:
        encoded = []

        def encode(self, passages, **kw):
            self.encoded += passages
            return list(passages)

    class Eos:
        def unsqueeze(self, d):
            return 'eos'

    m = object.__new__(cwomp.CwompModel)
    m.torch, m.encoder, m.eos, m.device = Torch(), Encoder(), Eos(), 'cpu'
    m.use_spaces, m.trained, m._embedded = False, [('ev', 'house')], {}
    m.passage = lambda e: f'{e[0]}={e[1]}'
    m.set_lexicon([('a', 'A')])
    m.set_lexicon([('b', 'B')])
    assert set(m._embedded) == {('ev', 'house'), ('b', 'B')}
    m.set_lexicon([('b', 'B')])
    assert m.encoder.encoded == ['a=A', 'ev=house', 'b=B']


# --- the type a linked morpheme goes by (R2) -----------------------------------

TYPES_CLITIC = cwomp.encode_form('de', 'enclitic')


def _typed_word(entry_ids, own_types):
    forms = ['ev', 'de']
    ms = [{'id': f'm{k}', 'metadata': {'form': f, **({'morphType': t} if t else {})}}
          for k, (f, t) in enumerate(zip(forms, own_types))]
    return {'surface': 'evde', 'morphs': ms,
            'morph_links': {m['id']: ([{'vocab_item': {'id': e}, 'metadata': {}}] if e else [])
                            for m, e in zip(ms, entry_ids)},
            'morph_spans': {m['id']: [('glossL', {'value': g, 'metadata': {}})]
                            for m, g in zip(ms, ['house', 'LOC'])}}


def test_a_linked_morpheme_is_spelled_by_its_entrys_type():
    types = {'e-de': 'enclitic'}
    w = _typed_word([None, 'e-de'], [None, None])
    assert cwomp.trusted_analysis(w, 'glossL', types) == [('ev', 'house'), (TYPES_CLITIC, 'LOC')]
    # Without the lexicon the morpheme has no type of its own to go by.
    assert cwomp.trusted_analysis(w, 'glossL') == [('ev', 'house'), ('de', 'LOC')]


def test_an_entry_with_no_type_leaves_the_morphemes_own():
    w = _typed_word([None, 'e-de'], [None, 'enclitic'])
    assert cwomp.trusted_analysis(w, 'glossL', {}) == [('ev', 'house'), (TYPES_CLITIC, 'LOC')]


def test_the_entrys_type_is_read_over_one_the_morpheme_holds():
    w = _typed_word([None, 'e-de'], [None, 'suffix'])
    assert cwomp.trusted_analysis(w, 'glossL', {'e-de': 'enclitic'}) == [
        ('ev', 'house'), (TYPES_CLITIC, 'LOC')]


def test_confirmed_entries_and_training_records_take_the_types():
    types = {'e-de': 'enclitic'}
    c = cwomp.Confirmed(entry_types=types)
    c.add_word(_typed_word([None, 'e-de'], [None, None]), 'glossL')
    assert c.entries == {('ev', 'house'), (TYPES_CLITIC, 'LOC')}
    s = {'id': 's1', 'translation': '', 'words': [_typed_word([None, 'e-de'], [None, None])]}
    assert cwomp.sentence_record(s, 'glossL', types)['m'] == f'ev-{TYPES_CLITIC}'


# --- the dev set CWoMP's training evaluates ---------------------------------------

def _rec(i, t, m, g):
    return {'id': f's{i}', 't': t, 'm': m, 'g': g, 'l': ''}


def test_a_dev_word_with_a_train_side_entry_is_a_query():
    trn = [_rec(1, 'evler', 'ev-ler', 'house-PL')]
    assert cwomp.dev_has_queries(trn, [_rec(2, 'ev', 'ev', 'house')])
    # One known morpheme of a word is enough, as in the evaluator's relevant docs.
    assert cwomp.dev_has_queries(trn, [_rec(2, 'kediler', 'kedi-ler', 'cat-PL')])


def test_a_dev_side_of_unseen_entries_has_no_query():
    """The crash seen on a very small field: every calibration word's entries
    are new, so CWoMP's evaluator gets no query and fails at the first epoch's
    end (mat1 and mat2 shapes cannot be multiplied)."""
    trn = [_rec(1, 'evler', 'ev-ler', 'house-PL')]
    assert not cwomp.dev_has_queries(trn, [_rec(2, 'kedi', 'kedi', 'cat')])
    # The same form with another gloss is another entry.
    assert not cwomp.dev_has_queries(trn, [_rec(2, 'ev', 'ev', 'home')])
    assert not cwomp.dev_has_queries(trn, [])
    # A word whose two sides do not align is skipped there, and here.
    assert not cwomp.dev_has_queries(trn, [_rec(2, 'evler', 'ev-ler', 'house')])


def test_entries_are_read_as_cwomps_scripts_read_them():
    """Our pieces never hold - or = (encode_piece), so the scripts' split on
    both and their strip leave each piece as written, clitic marks included."""
    enc = cwomp.encode_form('de', 'enclitic')
    rec = _rec(1, 'evde self-made', f'ev-{enc} {cwomp.encode_piece("self-made")}', 'house-LOC make')
    assert cwomp._entries(rec) == [[('ev', 'house'), (enc, 'LOC')], [(cwomp.encode_piece('self-made'), 'make')]]


# --- the calibration set, apart from the held-out one (round 2026-12-13) ----------

def test_the_calibration_set_is_a_tenth_of_the_train_side_rounded_up_even_split_by_sentence():
    """Split by sentence, the train side holds no sentence the held-out hash
    picks. The calibration set is chosen by a salted hash, so it still gets
    its tenth. Before, it got one moved sentence."""
    from plaid_models.split import held_out_by_hash
    ids = [f'd{i // 7}-s{i % 7}' for i in range(400)]
    train_side = [_rec(0, 'a', 'a', 'A') | {'id': i} for i in ids if not held_out_by_hash(i)]
    trn, dev = cwomp.split_records(train_side[:109])
    assert len(dev) == 11 and len(trn) == 98
    assert {r['id'] for r in trn} | {r['id'] for r in dev} == {r['id'] for r in train_side[:109]}
    for n, want in ((1, 0), (2, 1), (10, 1), (11, 2), (20, 2)):
        assert len(cwomp.split_records(train_side[:n])[1]) == want, n


def test_the_calibration_set_is_fixed_by_the_ids_alone():
    recs = [_rec(i, 'a', 'a', 'A') for i in range(50)]
    _, dev = cwomp.split_records(recs)
    _, again = cwomp.split_records(list(reversed(recs)))
    assert {r['id'] for r in dev} == {r['id'] for r in again}
    assert [r['id'] for r in dev] == [r['id'] for r in recs if r in dev]  # in the records' order
    assert {r['id'] for r in dev} == {r['id'] for r in sorted(recs, key=lambda r: cwomp.calibration_rank(r['id']))[:5]}


def test_validation_leaves_out_words_an_empty_guess_would_score_right():
    """CWoMP's pointer validation drops a gold pair missing from the train
    lexicon. A word with no known pair then has an empty gold, and a model
    that predicts nothing scores it 1.0."""
    trn = [_rec(1, 'evler su', 'ev-ler su', 'house-PL water')]
    dev = [_rec(2, 'kediler kedi ev', 'kedi-ler kedi ev', 'cat-PL cat house'),  # kedi: no known pair
           _rec(3, 'kedi', 'kedi', 'cat'),                                     # nothing left
           _rec(4, 'a b', 'a', 'A')]                                           # misaligned
    assert cwomp.validation_records(trn, dev) == [_rec(2, 'kediler ev', 'kedi-ler ev', 'cat-PL house')]


def test_train_model_writes_the_validation_file_and_keeps_the_last_decoder_when_none_was_best(tmp_path, monkeypatch):
    fake_labse(tmp_path, monkeypatch)
    repo = tmp_path / 'repo'
    (repo / 'src').mkdir(parents=True)
    (repo / 'config').mkdir()
    work, staged, logs = tmp_path / 'work', tmp_path / 'staged', []

    def run_step(python, script, args, cwd, log, gpus=None):
        if script == 'make_lexicons.py':
            lex = cwd / 'outputs' / 'lexicons' / cwomp.LANGUAGE
            lex.mkdir(parents=True)
            (lex / 'morpheme_lexicon_train.csv').write_text('')
        elif script == 'lora_retrieval.py':
            # The adapter's script was put beside CWoMP's own before the stage ran.
            assert (cwd / 'src' / 'lora_retrieval.py').read_text() == cwomp.LORA_SOURCE.read_text()
            assert 'lora_rank=16' in args and 'learning_rate=2e-4' in args
            (cwd / 'outputs' / 'retrieval' / f'retrieval_{cwomp.LANGUAGE}').mkdir(parents=True)
            (cwd / 'outputs' / 'retrieval' / f'retrieval_{cwomp.LANGUAGE}' / 'modules.json').write_text('{}')
        else:
            pointer = cwd / 'outputs' / 'retrieval' / f'pointer_{cwomp.LANGUAGE}'
            pointer.mkdir(parents=True)
            (pointer / 'final_model.pt').write_text('last')
    seen = {}
    monkeypatch.setattr(cwomp, 'run_step', run_step)
    monkeypatch.setattr(cwomp, 'CwompModel', lambda staged, repo, device=None: 'model')
    monkeypatch.setattr(cwomp, 'calibrate', lambda m, dev, log: seen.setdefault('calibrated', dev) and {'temperature': None})
    trn = [_rec(1, 'evler', 'ev-ler', 'house-PL')]
    dev = [_rec(2, 'kedi ev', 'kedi ev', 'cat house')]
    cwomp.train_model(work, staged, trn, dev, repo=repo, epochs=1, manifest={}, log=logs.append)
    written = (work / 'data' / 'new_languages' / cwomp.LANGUAGE / 'parsed' / f'{cwomp.LANGUAGE_CODE}-dev').read_text()
    assert 'kedi' not in written and 'house' in written
    assert seen['calibrated'] == dev  # calibration reads the whole dev set
    assert (staged / 'decoder.pt').read_text() == 'last'
    assert any('last epoch' in m for m in logs)


# --- a model folder trained before the code moved loads as it did ----------------

#: model.json exactly as plaid-models wrote it at 6e9da6918, when the model
#: code was plaid-igt/services/igt_analyze_cwomp.py: the plug-in's manifest
#: (project and fields), train_model's update, then the calibration.
OLD_MODEL_JSON = {
    'project_id': 'p1', 'gloss_field': 'Gloss', 'gloss_field_id': 'g1', 'translation_field': 'Translation',
    'cwomp_commit': 'f095281', 'trained_at': '2026-12-12T03:12:09+00:00',
    'encoder': 'encoder', 'decoder': 'decoder.pt',
    'sentences': {'train': 106, 'held_out': 12}, 'epochs': 100,
    'settings': {'use_spaces': True, 'use_transcript': True, 'use_translation': True},
    'calibration': {'temperature': 1.37, 'held_out_words': 40, 'held_out_steps': 95, 'nll_before': 0.9,
                    'nll_after': 0.7, 'ece_before': 0.12, 'ece_after': 0.04, 'morpheme_accuracy': 0.8},
    'temperature': 1.37,
}


class _Vec(list):
    def unsqueeze(self, dim):
        return _Vec([self])

    def to(self, device):
        return self


def _fake_model_libraries(monkeypatch, seen):
    """torch, sentence-transformers and CWoMP's decoder and retrieval_utils,
    each just enough for CwompModel to load, recording what it read."""
    torch = types.ModuleType('torch')
    torch.device = lambda name: name
    torch.cuda = types.SimpleNamespace(is_available=lambda: False, is_initialized=lambda: False)
    torch.no_grad = __import__('contextlib').nullcontext
    torch.stack = lambda xs: _Vec(xs)
    torch.cat = lambda parts: _Vec([x for p in parts for x in p])

    def load(path, map_location=None):
        seen['decoder'] = path
        return {'embedding_dim': 768, 'vocab_size': 0, 'num_blocks': 4, 'num_heads': 8,
                'dim_feedforward': 2048, 'dropout': 0.1, 'model_state_dict': {'w': 1}}
    torch.load = load

    st = types.ModuleType('sentence_transformers')

    class SentenceTransformer:
        def __init__(self, path, device=None):
            seen['encoder'] = path

        def eval(self):
            pass

        def encode(self, x, **kw):
            return _Vec([x]) if isinstance(x, str) else [_Vec([t]) for t in x]
    st.SentenceTransformer = SentenceTransformer

    models, pointer = types.ModuleType('models'), types.ModuleType('models.pointer')

    class PointerNetwork:
        def __init__(self, **kw):
            seen['pointer'] = kw

        def to(self, device):
            return self

        def load_state_dict(self, sd):
            seen['state'] = sd

        def eval(self):
            pass
    pointer.PointerNetwork = PointerNetwork
    models.pointer = pointer
    ru = types.ModuleType('retrieval_utils')
    ru.format_passage = lambda entry, use_spaces: f"{entry['morpheme']}|{entry['gloss']}"
    for name, mod in (('torch', torch), ('sentence_transformers', st), ('models', models),
                      ('models.pointer', pointer), ('retrieval_utils', ru)):
        monkeypatch.setitem(sys.modules, name, mod)


def fake_labse(tmp_path, monkeypatch):
    """A copy of LaBSE in the Hugging Face cache, as the training read it."""
    from labse_fake import make_labse
    labse = make_labse(tmp_path / 'labse')
    monkeypatch.setattr(cwomp, 'labse_folder', lambda: labse)
    return labse


def test_a_trained_model_records_the_labse_it_read_or_the_training_fails(tmp_path, monkeypatch):
    """MR-PLUGINS M5: a model records LaBSE's name and digest, taken before
    anything trains. A training with no copy, which cannot fetch one, fails,
    since its model would be refused at every load."""
    labse = fake_labse(tmp_path, monkeypatch)
    assert cwomp.base_record() == {'base_model': 'sentence-transformers/LaBSE', 'base_digest': cwomp.labse_digest(labse)}
    monkeypatch.setattr(cwomp, 'labse_folder', lambda: None)
    monkeypatch.setattr(cwomp, 'run_step', lambda *a, **k: None)
    repo = tmp_path / 'repo'
    for d in ('src', 'config'):
        (repo / d).mkdir(parents=True)
    with pytest.raises(RuntimeError, match='could not be fetched'):
        cwomp.train_model(tmp_path / 'work', tmp_path / 'staged', [], [], repo=repo, epochs=1, manifest={},
                          log=lambda m: None)


def test_a_model_folder_written_before_the_move_loads_from_its_place_in_the_home(tmp_path, monkeypatch):
    from plaid_models.home import Home
    from plaid_models.plugins.cwomp import CwompPlugin
    seen = {}
    _fake_model_libraries(monkeypatch, seen)
    monkeypatch.setattr(sys, 'path', list(sys.path))
    # Where the trainer put it, and what train_model left in it.
    folder = Home(tmp_path).model_dir('p1', 'g1', 'r1')
    (folder / 'encoder').mkdir(parents=True)
    (folder / 'encoder' / 'modules.json').write_text('[]')
    (folder / 'decoder.pt').write_bytes(b'')
    (folder / 'lexicon.csv').write_text('morpheme,gloss,frequency\nev,house,3\nler,PL,2\n', encoding='utf-8')
    # The LaBSE it was trained on, which is the one here.
    fake_labse(tmp_path, monkeypatch)
    (folder / 'model.json').write_text(json.dumps({**OLD_MODEL_JSON, **cwomp.base_record()}, indent=2),
                                       encoding='utf-8')

    p = CwompPlugin(device='cpu')
    model = p.load(folder)
    assert seen['encoder'] == str(folder / 'encoder') and seen['decoder'] == folder / 'decoder.pt'
    assert seen['pointer'] == {'embedding_dim': 768, 'vocab_size': 0, 'num_blocks': 4, 'num_heads': 8,
                               'dim_feedforward': 2048, 'dropout': 0.1}
    assert seen['state'] == {'w': 1}
    assert model.temperature == 1.37
    assert model.trained == [('ev', 'house'), ('ler', 'PL')] and model.lexicon == model.trained
    assert (model.use_spaces, model.use_transcript, model.use_translation) == (True, True, True)
    assert model.describe() == {'model': 'cwomp@f095281', 'trainedAt': '2026-12-12T03:12:09+00:00'}
    assert str(p.repo / 'src') in sys.path


def test_held_out_scores_give_the_report_rows():
    class Model:
        def query(self, w, t, l):
            return w

        def encode_queries(self, qs):
            return qs

        def analyze(self, emb):
            return {'geliyor': [('gel', 'come', 0.9), ('iyor', 'PROG', 0.9)],
                    'ev': [('ev', 'home', 0.9)]}.get(emb, [])

    recs = [{'id': 's1', 't': 'ev geliyor su', 'm': 'ev gel-iyor su', 'g': 'house come-PROG water', 'l': ''}]
    out = cwomp.held_out_scores(Model(), recs)
    assert (out['words'], out['correct']) == (3, 1)
    [row] = out['sentences']
    assert row['id'] == 's1'
    assert row['words'] == [
        {'form': 'ev', 'expected': {'morphemes': 'ev', 'glosses': 'house'},
         'predicted': {'morphemes': 'ev', 'glosses': 'home'}, 'correct': False},
        {'form': 'geliyor', 'expected': {'morphemes': 'gel-iyor', 'glosses': 'come-PROG'},
         'predicted': {'morphemes': 'gel-iyor', 'glosses': 'come-PROG'}, 'correct': True},
        {'form': 'su', 'expected': {'morphemes': 'su', 'glosses': 'water'}, 'predicted': None, 'correct': False}]


# --- the score compares what the lexicon holds (round 2026-12-13) ----------------

def _vendor_lexicon_module(monkeypatch):
    """CWoMP's own make_lexicons.py, imported with stand-ins for hydra,
    omegaconf and torch, which it imports but its lexicon code never uses."""
    import importlib
    src = cwomp.cwomp_src(cwomp.Path(cwomp.__file__).parent / 'cwomp_vendor')
    hydra = types.ModuleType('hydra')
    hydra.main = lambda **kw: (lambda f: f)
    omegaconf = types.ModuleType('omegaconf')
    omegaconf.DictConfig, omegaconf.OmegaConf = dict, object
    torch_data = types.ModuleType('torch.utils.data')
    torch_data.DataLoader = object
    for name, mod in {'hydra': hydra, 'omegaconf': omegaconf, 'torch': types.ModuleType('torch'),
                      'torch.utils': types.ModuleType('torch.utils'), 'torch.utils.data': torch_data}.items():
        monkeypatch.setitem(sys.modules, name, sys.modules.get(name) or mod)
    for name in ('make_lexicons', 'data_utils'):
        monkeypatch.delitem(sys.modules, name, raising=False)
    assert str(src) in sys.path
    return importlib.import_module('make_lexicons'), importlib.import_module('data_utils')


def test_every_gold_pair_of_a_training_sentence_is_a_lexicon_entry_as_the_score_spells_it(tmp_path, monkeypatch):
    make_lexicons, data_utils = _vendor_lexicon_module(monkeypatch)
    decomposed = 'e' + chr(0x301) + 'v'  # an accent as a combining mark, kept as typed
    words = [
        _typed_word([None, 'e-de'], [None, 'enclitic']),                       # ev=de, a clitic
        _word('Evler', [('Ev', {}), ('ler', {})], [('house', {}), ('PL', {})]),  # a capital
        _word('a-b', [('a-b', {})], [('one-two', {})]),                          # hyphens inside pieces
        _word('x', [('x y', {})], [('big  dog', {})]),                           # spaces inside pieces
        _word(decomposed, [(decomposed, {})], [('3SG.NOM', {})]),
        _word("ki'", [("ki'", {})], [('"Q"', {})]),                              # quotes and apostrophes
    ]
    rec = cwomp.sentence_record({'id': 's1', 'translation': 'tr', 'words': words}, 'glossL', {'e-de': 'enclitic'})
    path = tmp_path / 'prj-train'
    cwomp.write_split(path, [rec])
    gen = object.__new__(make_lexicons.LexiconGenerator)
    gen.output_dir = tmp_path / 'lex'
    _, morphemes = gen.process_data(data_utils.DataFile(str(path)))
    gen.generate_morpheme_lexicon_csv(morphemes, 'train')
    lexicon = set(cwomp.read_lexicon(tmp_path / 'lex' / 'morpheme_lexicon_train.csv'))
    gold = [pair for seg, gloss in zip(rec['m'].split(), rec['g'].split())
            for pair in zip(seg.split('-'), gloss.split('-'))]
    assert len(gold) == 8 and set(gold) == lexicon


def test_an_empty_gloss_leaves_its_word_out_rather_than_misaligning_the_sentence():
    blank = _word('ev', [('ev', {})], [('  ', {})])
    assert cwomp.trusted_analysis(blank, 'glossL') is None
    good = _word('su', [('su', {})], [('water', {})])
    assert cwomp.sentence_record({'id': 's', 'translation': '', 'words': [blank, good]}, 'glossL') is None


def test_held_out_scores_count_a_misaligned_sentence_wrong_and_score_clitics_readably():
    class Model:
        def query(self, w, t, l):
            return w

        def encode_queries(self, qs):
            return qs

        def analyze(self, emb):
            return {'evde': [('ev', 'house', None), (TYPES_CLITIC, 'LOC', None)]}.get(emb, [])

    recs = [{'id': 'bad', 't': 'a b', 'm': 'a', 'g': 'A', 'l': ''},
            {'id': 'ok', 't': 'evde', 'm': f'ev-{TYPES_CLITIC}', 'g': 'house-LOC', 'l': ''}]
    out = cwomp.held_out_scores(Model(), recs)
    assert (out['words'], out['correct']) == (3, 1)
    assert out['sentences'][0]['words'][1] == {'form': 'b', 'expected': None, 'predicted': None, 'correct': False}
    word = out['sentences'][1]['words'][0]
    assert word['expected'] == word['predicted'] == {'morphemes': 'ev=de', 'glosses': 'house=LOC'}
    assert out['segmentation_correct_words'] == 1 and out['gloss_correct_among_segmented_words'] == 1
    assert out['gloss_mer'] == 0.0 and out['segmentation_f1'] == 1.0


def test_report_rows_are_decoded_and_joined_as_written():
    class Model:
        def query(self, w, t, l):
            return w

        def encode_queries(self, qs):
            return qs

        def analyze(self, emb):
            return [(cwomp.encode_form('ev', None), 'house', 0.9), (cwomp.encode_form('de', 'enclitic'), 'LOC', 0.9)]

    word = cwomp.encode_piece('ev-de x')
    seg = '-'.join([cwomp.encode_form('ev', None), cwomp.encode_form('de', 'enclitic')])
    recs = [{'id': 's1', 't': word, 'm': seg, 'g': 'house-' + cwomp.encode_piece('in place'), 'l': ''}]
    [row] = cwomp.held_out_scores(Model(), recs)['sentences']
    [w] = row['words']
    assert w['form'] == 'ev-de x'
    assert w['expected'] == {'morphemes': 'ev=de', 'glosses': 'house=in place'}
    assert w['predicted'] == {'morphemes': 'ev=de', 'glosses': 'house=LOC'} and w['correct'] is False


def test_the_encoder_stage_takes_fewer_epochs_unless_the_corpus_is_small_or_the_operator_says():
    cw = cwomp
    # Not small: the decoder's 100 and the encoder's 30. Small: both 1000.
    assert cw.training_epochs(400) == 100 and cw.retrieval_epochs(400) == 30
    assert cw.training_epochs(50) == 1000 and cw.retrieval_epochs(50) == 1000
    # --cwomp-epochs sets both.
    assert cw.training_epochs(400, 7) == 7 and cw.retrieval_epochs(400, 7) == 7
    steps = cw.stage_overrides(100, 30)
    assert 'num_epochs=30' in steps['train_retrieval'] and 'num_epochs=100' in steps['train_pointer']


def test_the_adapter_script_takes_its_own_arguments_and_passes_the_rest_on():
    from plaid_models.plugins import cwomp_lora_retrieval as lr
    mine, rest = lr.take_lora_arguments(['language=Project', 'lora_rank=8', 'batch_size=64', 'lora_alpha=16',
                                         'lora_dropout=0.1', 'learning_rate=2e-4'])
    assert mine == {'lora_rank': '8', 'lora_alpha': '16', 'lora_dropout': '0.1'}
    assert rest == ['language=Project', 'batch_size=64', 'learning_rate=2e-4']


def test_the_adapter_settings_come_from_the_settings():
    from dataclasses import replace
    from plaid_models import settings
    base = settings.current()
    settings.use(replace(base, cwomp=replace(base.cwomp, lora_rank=8, lora_alpha=16, lora_dropout=0.0)))
    try:
        steps = cwomp.stage_overrides(100, 30)['train_retrieval']
    finally:
        settings.use(base)
    assert 'lora_rank=8' in steps and 'lora_alpha=16' in steps and 'lora_dropout=0.0' in steps


@pytest.mark.parametrize('best_saved', [True, False])
def test_train_model_stages_the_encoder_without_the_run_folders(tmp_path, monkeypatch, best_saved):
    fake_labse(tmp_path, monkeypatch)
    """The best encoder is the retrieval folder itself when it has one, else
    its final_model. Either way the staged encoder has the model's files and
    none of the run's folders, final_model included."""
    repo = tmp_path / 'repo'
    (repo / 'src').mkdir(parents=True)
    (repo / 'config').mkdir()
    work, staged = tmp_path / 'work', tmp_path / 'staged'

    def run_step(python, script, args, cwd, log, gpus=None):
        out = cwd / 'outputs'
        if script == 'make_lexicons.py':
            (out / 'lexicons' / cwomp.LANGUAGE).mkdir(parents=True)
            (out / 'lexicons' / cwomp.LANGUAGE / 'morpheme_lexicon_train.csv').write_text('')
        elif script == cwomp.LORA_SCRIPT:
            retrieval = out / 'retrieval' / f'retrieval_{cwomp.LANGUAGE}'
            for d in ('final_model', 'final_model/1_Pooling', 'checkpoints', 'runs', 'eval'):
                (retrieval / d).mkdir(parents=True, exist_ok=True)
            (retrieval / 'final_model' / 'modules.json').write_text('final')
            (retrieval / 'final_model' / '1_Pooling' / 'config.json').write_text('{}')
            if best_saved:
                (retrieval / 'modules.json').write_text('best')
                (retrieval / '1_Pooling').mkdir()
        else:
            pointer = out / 'retrieval' / f'pointer_{cwomp.LANGUAGE}'
            pointer.mkdir(parents=True)
            (pointer / 'final_model.pt').write_text('last')
    monkeypatch.setattr(cwomp, 'run_step', run_step)
    monkeypatch.setattr(cwomp, 'CwompModel', lambda staged, repo, device=None: 'model')
    monkeypatch.setattr(cwomp, 'calibrate', lambda m, dev, log: {'temperature': None})
    cwomp.train_model(work, staged, [_rec(1, 'evler', 'ev-ler', 'house-PL')], [_rec(2, 'ev', 'ev', 'house')],
                      repo=repo, epochs=1, manifest={}, log=lambda m: None)
    encoder = staged / 'encoder'
    assert (encoder / 'modules.json').read_text() == ('best' if best_saved else 'final')
    assert (encoder / '1_Pooling').is_dir()
    assert not any((encoder / d).exists() for d in ('final_model', 'checkpoints', 'runs', 'eval'))


# --- a morpheme in several pieces ------------------------------------------------

def _katab(gaps=((1, 1), (1,))):
    w = _linked('katab', [('k_t_b', {}), ('a_a', {})], [('item-ktb', {}), None])
    for m, g in zip(w['morphs'], gaps):
        m['metadata']['pieceGaps'] = list(g)
    return w


def test_a_morpheme_in_pieces_is_learned_piece_by_piece_and_reads_back_whole():
    """Each piece is an entry with the morpheme's gloss, in the order it is
    said, and the entries make the same morphemes again."""
    O = cwomp.OPEN
    entries = cwomp.trusted_analysis(_katab(), 'glossL')
    assert entries == [(f'k{O}', 'g0'), (f'a{O}', 'g1'), (f'{O}t{O}', 'g0'), (f'{O}a', 'g1'), (f'{O}b', 'g0')]
    a = cwomp.decode_pieces(entries)
    assert (a['segments'], a['glosses'], a['gaps']) == (['k_t_b', 'a_a'], ['g0', 'g1'], [[1, 1], [1]])
    assert cwomp.sentence_record({'id': 's', 'translation': '', 'words': [_katab()]}, 'glossL')['g'] == 'g0-g1-g0-g1-g0'
    # The report and the scores read the pieces.
    assert cwomp.readable(entries)[2] == {'morphemes': 'k-a-t-a-b', 'glosses': 'g0-g1-g0-g1-g0'}
    c = cwomp.Confirmed()
    c.add_word(_katab(), 'glossL')
    assert c.link_for((f'k{O}', 'g0')) == c.link_for((f'{O}b', 'g0')) == 'item-ktb'
    # A "_" of a form's own is no gap, and a piece with no partner is a form.
    plain = _word('x', [('ge_', {}), ('sag', {}), ('_t', {})], [('a', {}), ('b', {}), ('a', {})])
    entries = cwomp.trusted_analysis(plain, 'glossL')
    assert [f for f, _ in entries] == ['ge_', 'sag', '_t'] and cwomp.decode_pieces(entries) is None
    assert cwomp.decode_pieces([(f'ge{O}', 'a'), ('x_', 'b')])['segments'] == ['ge', 'x_']
    both = cwomp.decode_pieces([(f'ge{O}', 'a'), ('x_', 'b'), ('_y', 'c'), (f'{O}t', 'a')])
    assert (both['segments'], both['gaps']) == (['ge_t', 'x_', '_y'], [[2], None, None])


def test_a_circumfix_is_written_as_one_morpheme_with_one_gloss_one_link_and_its_least_probability():
    O = cwomp.OPEN
    service, _ = _service([(f'ge{O}', 'PTCP', 0.9), ('gel', 'come', 0.8), (f'{O}iyor', 'PTCP', 0.7)])
    links = service.confirmed_for('p', 'Gloss', None, print).links
    links[(f'ge{O}', 'PTCP')] = links[(f'{O}iyor', 'PTCP')] = cwomp.Counter({'item-gel': 2})
    servicetest.run(service, REQUEST)
    ge, gel = _written_chains(service)[0]
    assert (ge['form'], ge['pieceGaps'], ge['provProb'], ge['provDetail']['form']) == ('ge_iyor', [1], 0.7, 'ge_iyor')
    assert gel['form'] == 'gel' and 'pieceGaps' not in gel
    glosses = [(c['args'][2], c['args'][3]['provProb']) for kind, c in service.client.calls if kind == 'spans.create']
    assert glosses == [('PTCP', 0.7), ('come', 0.8)] * 2
    assert len([c for kind, c in service.client.calls if kind == 'vocab_links.create']) == 4


def test_a_circumfix_is_linked_to_the_entry_people_linked_all_its_pieces_to():
    """German ge_t and ge_en share the piece ge."""
    O = cwomp.OPEN
    ge, t, en, st = (f'ge{O}', 'PTCP'), (f'{O}t', 'PTCP'), (f'{O}en', 'PTCP'), (f'{O}st', 'PTCP')
    c = cwomp.Confirmed()
    c.links = {ge: cwomp.Counter({'ge_t': 2}), t: cwomp.Counter({'ge_t': 2})}

    def linked(*entries):
        a = cwomp.analysis_of([{'form': f, 'gloss': g, 'prob': 1.0, 'form_prob': 1.0, 'alternatives': {}}
                               for f, g in entries], c, lambda es, prob: c.link_for(*es))
        return a['links']
    assert linked(ge, ('sag', 'say'), t) == ['ge_t', None]
    assert linked(ge, ('sag', 'say'), en) == [None, None]
    c.links.update({ge: cwomp.Counter({'ge_t': 2, 'ge_en': 1}), en: cwomp.Counter({'ge_en': 1})})
    assert linked(ge, ('sag', 'say'), t) == ['ge_t', None]
    assert linked(ge, ('sag', 'say'), en) == ['ge_en', None]
    assert linked(ge, ('sag', 'say'), st) == [None, None]
