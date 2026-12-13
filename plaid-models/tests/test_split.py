"""The split: by document when the project has enough documents, stable as
documents are added, by sentence otherwise, and nothing held out on the
train side."""

from plaid_models import split as S
from plaid_models.settings import DEFAULTS


def corpus(n_docs, per_doc=3, prefix='doc'):
    return {f'{prefix}{i}': [{'id': f'{prefix}{i}-s{k}'} for k in range(per_doc)] for i in range(n_docs)}


def test_a_document_is_held_out_by_the_hash_of_its_id():
    sp = S.split(corpus(40))
    assert sp.unit == S.DOCUMENT
    assert sp.held_out_ids == sorted(d for d in corpus(40) if S.hash_fraction(d) < DEFAULTS.held_out_share)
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
    sp = S.split(corpus(DEFAULTS.minimum_documents - 1, per_doc=20))
    assert sp.unit == S.SENTENCE
    assert sp.held_out_ids == sorted(e['id'] for e in sp.held_out)
    assert all(S.hash_fraction(i) < DEFAULTS.held_out_share for i in sp.held_out_ids)
    assert sp.scorable


def test_documents_that_all_hash_to_the_train_side_split_by_sentence():
    data = {d: exs for d, exs in corpus(200).items() if S.hash_fraction(d) >= DEFAULTS.held_out_share}
    data = dict(list(data.items())[:DEFAULTS.minimum_documents + 2])
    assert S.split(data).unit == S.SENTENCE


def test_documents_without_examples_take_no_part():
    data = corpus(DEFAULTS.minimum_documents - 1)
    data.update({f'empty{i}': [] for i in range(20)})
    assert S.split(data).unit == S.SENTENCE


def test_with_no_sentence_under_the_share_the_smallest_hash_is_held_out():
    ids = [f's{i}' for i in range(200) if S.hash_fraction(f's{i}') >= DEFAULTS.held_out_share][:5]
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


# --- a maintainer's overrides ---------------------------------------------------

def test_an_override_replaces_the_hash_of_its_document():
    data = corpus(40)
    auto = S.split(data)
    trained = auto.held_out_ids[0]
    held = next(d for d in sorted(data) if d not in auto.held_out_ids)
    sp = S.split(data, {trained: 'train', held: 'held-out'})
    assert sp.unit == S.DOCUMENT
    assert held in sp.held_out_ids and trained not in sp.held_out_ids
    assert {e['id'] for e in data[held]} <= {e['id'] for e in sp.held_out}
    assert not {e['id'] for e in data[held]} & {e['id'] for e in sp.train}


def test_by_sentence_an_override_puts_its_whole_document_on_its_side():
    data = corpus(DEFAULTS.minimum_documents - 1, per_doc=20)
    sp = S.split(data, {'doc0': 'held-out', 'doc1': 'train'})
    assert sp.unit == S.SENTENCE
    held = {e['id'] for e in sp.held_out}
    assert {e['id'] for e in data['doc0']} <= held
    assert not {e['id'] for e in data['doc1']} & held
    assert not held & {e['id'] for e in sp.train}
    # The other documents' sentences go by their hash, as without overrides.
    rest = {i for i in held if not i.startswith(('doc0-', 'doc1-'))}
    assert rest == {i for i in S.split(data).held_out_ids if not i.startswith(('doc0-', 'doc1-'))}


def test_overrides_of_unknown_documents_and_other_values_take_no_part():
    data = corpus(40)
    assert S.split(data, {'gone': 'held-out', 'doc3': 'maybe', 'doc4': None}).held_out_ids == \
        S.split(data).held_out_ids
    assert S.clean_overrides(['doc1']) == {}


def test_the_projects_documents_decide_the_unit_for_every_field():
    data = corpus(DEFAULTS.minimum_documents - 1)
    others = sorted(corpus(40))
    assert S.split(data).unit == S.SENTENCE
    sp = S.split(data, documents=others)
    assert sp.unit == S.DOCUMENT
    assert all(d in data for d in sp.held_out_ids)


def test_an_override_that_holds_out_every_document_splits_by_sentence():
    data = corpus(DEFAULTS.minimum_documents)
    sp = S.split(data, {d: 'held-out' for d in data})
    assert sp.unit == S.SENTENCE and not sp.train
    assert not sp.scorable
