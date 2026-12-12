"""The CWoMP analyze service: how a project's analyses become training data
and lexicon entries, and a whole request with the model replaced at its seam
(``service.model_for``), so no GPU, no checkpoint and no CWoMP checkout are
needed.

Run: pytest plaid-igt/services/tests
"""

import pathlib

from plaid_client import testing as servicetest

SERVICES = pathlib.Path(__file__).resolve().parent.parent
DOC = 'd1'

cwomp = servicetest.load_service(SERVICES / 'igt_analyze_cwomp.py')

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
        self.manifest = {'gloss_field': 'Gloss'}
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


def _service(picked, config=None):
    service = cwomp.CwompService()
    model = _Model(picked)
    service.model_for = lambda project_id: model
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


def test_a_project_with_no_model_is_told_how_to_train_one():
    service, _ = _service([])
    service.model_for = lambda project_id: None
    helper = servicetest.run(service, REQUEST)
    assert helper.results == []
    assert 'igt_analyze_cwomp.py train p1' in helper.errors[0]


def test_a_request_for_another_gloss_field_than_the_model_knows_is_refused():
    service, _ = _service([('gel', 'come', 0.9)])
    helper = servicetest.run(service, {**REQUEST, 'gloss_field': 'Gloss (ru)'})
    assert helper.results == []
    assert '"Gloss"' in helper.errors[0] and '"Gloss (ru)"' in helper.errors[0]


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
