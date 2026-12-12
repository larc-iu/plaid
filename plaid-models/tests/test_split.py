"""The split: by document when the project has enough documents, stable as
documents are added, by sentence otherwise, and nothing held out on the
train side."""

from plaid_models import split as S


def corpus(n_docs, per_doc=3, prefix='doc'):
    return {f'{prefix}{i}': [{'id': f'{prefix}{i}-s{k}'} for k in range(per_doc)] for i in range(n_docs)}


def test_a_document_is_held_out_by_the_hash_of_its_id():
    sp = S.split(corpus(40))
    assert sp.unit == S.DOCUMENT
    assert sp.held_out_ids == sorted(d for d in corpus(40) if S.hash_fraction(d) < S.HELD_OUT_SHARE)
    assert sp.held_out_ids and len(sp.held_out_ids) < 40


def test_adding_documents_never_moves_one_already_there():
    before = S.split(corpus(40))
    after = S.split({**corpus(40), **corpus(60, prefix='new')})
    assert after.unit == S.DOCUMENT
    old = set(corpus(40))
    assert [d for d in after.held_out_ids if d in old] == before.held_out_ids


def test_held_out_documents_give_nothing_to_the_train_side():
    data = corpus(40)
    sp = S.split(data)
    held = {e['id'] for d in sp.held_out_ids for e in data[d]}
    assert {e['id'] for e in sp.held_out} == held
    assert not held & {e['id'] for e in sp.train}
    assert len(sp.train) + len(sp.held_out) == 120


def test_too_few_documents_split_by_sentence():
    sp = S.split(corpus(S.MIN_DOCUMENTS - 1, per_doc=20))
    assert sp.unit == S.SENTENCE
    assert sp.held_out_ids == sorted(e['id'] for e in sp.held_out)
    assert all(S.hash_fraction(i) < S.HELD_OUT_SHARE for i in sp.held_out_ids)
    assert sp.scorable


def test_documents_that_all_hash_to_the_train_side_split_by_sentence():
    data = {d: exs for d, exs in corpus(200).items() if S.hash_fraction(d) >= S.HELD_OUT_SHARE}
    data = dict(list(data.items())[:S.MIN_DOCUMENTS + 2])
    assert S.split(data).unit == S.SENTENCE


def test_documents_without_examples_take_no_part():
    data = corpus(S.MIN_DOCUMENTS - 1)
    data.update({f'empty{i}': [] for i in range(20)})
    assert S.split(data).unit == S.SENTENCE


def test_with_no_sentence_under_the_share_the_smallest_hash_is_held_out():
    ids = [f's{i}' for i in range(200) if S.hash_fraction(f's{i}') >= S.HELD_OUT_SHARE][:5]
    sp = S.split({'d': [{'id': i} for i in ids]})
    assert sp.held_out_ids == [min(ids, key=S.hash_fraction)]
    assert len(sp.train) == 4 and sp.scorable


def test_one_sentence_leaves_nothing_to_score():
    assert not S.split({'d': [{'id': 'only'}]}).scorable
    assert not S.split({}).scorable


def test_the_hash_is_cwomps():
    import hashlib
    h = int(hashlib.sha256(b'abc').hexdigest()[:8], 16) / 0xFFFFFFFF
    assert S.hash_fraction('abc') == h
