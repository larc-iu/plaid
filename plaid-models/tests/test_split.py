"""The split: by document when the project has enough documents, stable as
documents are added, by sentence otherwise, and nothing held out on the
train side."""

from plaid_models import split as S
from plaid_models.settings import DEFAULTS


def corpus(n_docs, per_doc=10, prefix='doc'):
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
    assert len(sp.train) + len(sp.held_out) == 400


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


def test_with_no_sentence_under_the_share_nothing_is_held_out():
    ids = [f's{i}' for i in range(200) if S.hash_fraction(f's{i}') >= DEFAULTS.held_out_share][:5]
    sp = S.split({'d': [{'id': i} for i in ids]})
    assert sp.unit == S.SENTENCE and sp.held_out_ids == [] and not sp.held_out
    assert len(sp.train) == 5 and not sp.scorable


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
    whole = corpus(40)
    # Seven train-side documents and two held-out ones of 10 sentences each.
    data = {d: whole[d] for d in [f'doc{i}' for i in range(7)] + ['doc16', 'doc25']}
    others = sorted(whole)
    assert S.split(data).unit == S.SENTENCE
    sp = S.split(data, documents=others)
    assert sp.unit == S.DOCUMENT and sp.held_out_ids == ['doc16', 'doc25']


def test_an_override_that_holds_out_every_document_splits_by_sentence():
    data = corpus(DEFAULTS.minimum_documents)
    sp = S.split(data, {d: 'held-out' for d in data})
    assert sp.unit == S.SENTENCE and not sp.train
    assert not sp.scorable


# --- one split for every field --------------------------------------------------

def expected_split(examples_by_document, overrides=None, documents=None):
    """The project's split applied to one field, written out plainly."""
    overrides = S.clean_overrides(overrides)
    docs = sorted(d for d, exs in examples_by_document.items() if exs)
    unit, held_docs = S.project_split(docs if documents is None else documents, overrides)
    if unit == S.DOCUMENT:
        held = set(held_docs)
        return S.Split(S.DOCUMENT, [d for d in held_docs if examples_by_document.get(d)],
                       train=[e for d in docs if d not in held for e in examples_by_document[d]],
                       held_out=[e for d in docs if d in held for e in examples_by_document[d]])
    held_ids = {e['id'] for d in docs for e in examples_by_document[d]
                if overrides.get(d) == S.HELD_OUT or (d not in overrides and S.held_out_by_hash(e['id']))}
    examples = [e for d in docs for e in examples_by_document[d]]
    return S.Split(S.SENTENCE, sorted(held_ids), train=[e for e in examples if e['id'] not in held_ids],
                   held_out=[e for e in examples if e['id'] in held_ids])


def random_project(rng):
    """A random field: documents of random sizes, some empty, and random overrides."""
    n = rng.randrange(1, 60)
    data = {f'r{rng.randrange(10 ** 6)}': [] for _ in range(n)}
    for d in data:
        data[d] = [{'id': f'{d}-s{k}'} for k in range(rng.choice([0, 1, 2, 5, 10, 25]))]
    overrides = {d: rng.choice(['train', 'held-out']) for d in data if rng.random() < 0.1}
    if rng.random() < 0.1:
        overrides['gone'] = 'held-out'
    return data, overrides


def test_every_field_is_split_by_the_projects_rule():
    import random
    rng = random.Random(7)
    seen = {S.DOCUMENT: 0, S.SENTENCE: 0}
    for _ in range(3000):
        data, overrides = random_project(rng)
        others = list(data) + [f'x{k}' for k in range(rng.randrange(0, 30))]
        sp = S.split(data, overrides, documents=others)
        assert sp == expected_split(data, overrides, documents=others)
        assert sp.unit == S.project_split(others, S.clean_overrides(overrides))[0]
        seen[sp.unit] += 1
    # Both units were reached, so the comparison covered both.
    assert seen[S.DOCUMENT] > 100 and seen[S.SENTENCE] > 100


def test_a_field_with_few_sentences_in_the_held_out_documents_is_scored_on_those():
    data = corpus(40, per_doc=4)  # four held-out documents of 4 sentences: 16
    sp = S.split(data)
    assert sp.unit == S.DOCUMENT and sp.held_out_ids == ['doc16', 'doc25', 'doc26', 'doc38']
    assert len(sp.held_out) == 16 and sp.scorable


def test_a_field_with_nothing_in_the_held_out_documents_has_nothing_to_score():
    whole = corpus(40)
    held = S.split(whole).held_out_ids
    data = {d: exs for d, exs in whole.items() if d not in held}
    sp = S.split(data, documents=sorted(whole))
    assert sp.unit == S.DOCUMENT and sp.held_out_ids == [] and not sp.held_out
    assert not sp.scorable


def test_the_split_does_not_depend_on_the_order_of_its_inputs():
    import random
    rng = random.Random(3)
    for _ in range(500):
        data, overrides = random_project(rng)
        sp = S.split(data, overrides)
        items = list(data.items())
        rng.shuffle(items)
        shuffled = {d: rng.sample(exs, len(exs)) for d, exs in items}
        o = list(overrides.items())
        rng.shuffle(o)
        again = S.split(shuffled, dict(o), documents=[d for d in reversed(list(shuffled)) if shuffled[d]])
        assert (again.unit, again.held_out_ids) == (sp.unit, sp.held_out_ids)
        assert sorted(e['id'] for e in again.held_out) == sorted(e['id'] for e in sp.held_out)
        assert sorted(e['id'] for e in again.train) == sorted(e['id'] for e in sp.train)


def test_nothing_of_a_fields_held_out_side_reaches_its_train_side():
    import random
    rng = random.Random(5)
    for _ in range(3000):
        data, overrides = random_project(rng)
        # Another field's documents take part in the project's unit.
        others = list(data) + [f'x{k}' for k in range(rng.randrange(0, 30))]
        sp = S.split(data, overrides, documents=others)
        train, held = {e['id'] for e in sp.train}, {e['id'] for e in sp.held_out}
        assert not train & held
        assert train | held == {e['id'] for exs in data.values() for e in exs}
        for d, side in overrides.items():
            ids = {e['id'] for e in data.get(d) or []}
            assert ids <= (held if side == 'held-out' else train)
        if sp.unit == S.DOCUMENT:
            assert held == {e['id'] for d in sp.held_out_ids for e in data[d]}
        else:
            assert sp.held_out_ids == sorted(held)
