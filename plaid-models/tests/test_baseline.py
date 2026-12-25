"""The baseline beside a word-analysis model's score (round 2026-12-15): the
most frequent analysis of each word form in the training sentences, scored
on the model's test sentences."""

import igt_fake as F
from plaid_models.baseline import READERS, answer, baseline_scores, build_table, cwomp_words, train_side
from plaid_models.home import Home
from plaid_models.plugins import Plugins, registry
from plaid_models.plugins import cwomp_model as cw
from plaid_models.split import hash_fraction
from plaid_models.status import model_status
from plaid_models.tasks import GLOSS, task_of
from plaid_models.trainer import Trainer


def word(form, segments, glosses):
    return {'form': form, 'segments': segments, 'glosses': glosses, 'joiners': ['-'] * (len(segments) - 1)}


def sentence(sid, *words):
    return {'id': sid, 'words': list(words)}


HOUSE = word('ev', ['ev'], ['house'])
HOUSE_ALSO = word('ev', ['ev'], ['home'])


def test_the_most_frequent_analysis_answers_and_a_tie_answers_nothing():
    table = build_table([('a', 1), ('a', 1), ('a', 2), ('b', 1), ('b', 2), ('c', None)])
    assert answer(table, 'a') == 1
    assert answer(table, 'b') is None
    # A word whose analysis could not be read is never learned.
    assert answer(table, 'c') is None
    assert answer(table, 'z') is None


def test_any_letter_case_answers_only_when_the_exact_form_was_never_seen():
    """plaid-igt's resolveAnalysisForForm: the other letter cases are counted
    together."""
    table = build_table([('ev', 1), ('Ev', 2), ('Ev', 3), ('Su', 4), ('EL', 5), ('El', 6), ('El', 6)])
    assert answer(table, 'su') == answer(table, 'SU') == 4
    assert answer(table, 'el') == 6
    # The exact form's tie does not fall through to any letter case.
    assert answer(table, 'Ev') is None
    assert answer(table, 'EV') is None and answer(table, 'ev') == 1


def test_a_capital_that_two_small_letters_have_answers_for_either():
    """plaid-igt's lowerForm.js: I is the capital of i and ı, SS of ss and ß,
    and small letters never stand for one another."""
    table = build_table([('ısı', 1), ('straße', 2), ('kir', 3), ('kır', 4), ('kır', 4)])
    assert [answer(table, f) for f in ('ISI', 'Isı', 'isi', 'STRASSE', 'strasse')] == [1, 1, None, 2, None]
    assert [answer(table, f) for f in ('KIR', 'Kir', 'Kır', 'KİR')] == [4, 3, 4, 3]


def test_a_word_that_begins_with_a_capital_i_is_counted_once():
    train = [sentence('t1', word('Ivans', ['Ivan', 's'], ['Ivan', 'PL']))]
    held = [sentence('h1', word('IVANS', ['ivan', 's'], ['Ivan', 'PL']))]
    assert baseline_scores('lookup', train, held)['baseline_correct'] == 1


def test_an_analysis_found_in_another_letter_case_has_small_pieces_and_a_whole_word_its_own_spelling():
    train = [sentence('t1', word('Evler', ['Ev', 'ler'], ['house', 'PL']), word('Su', ['Su'], ['water']))]
    held = [sentence('h1', word('evler', ['ev', 'ler'], ['house', 'PL']), word('SU', ['SU'], ['water']),
                     word('EVLER', ['EV', 'LER'], ['house', 'PL']))]
    assert baseline_scores('lookup', train, held)['baseline_correct'] == 2
    records = [{'id': 't1', 't': 'Evler Su', 'm': 'Ev-ler Su', 'g': 'house-PL water', 'l': ''}]
    tested = [{'id': 'h1', 't': 'evler SU EVLER', 'm': 'ev-ler SU EV-LER', 'g': 'house-PL water house-PL', 'l': ''}]
    assert baseline_scores('cwomp', records, tested)['baseline_correct'] == 2


def test_the_baseline_counts_right_and_unanswered_words_and_the_models_verdicts_on_those():
    train = [sentence('t1', HOUSE, word('su', ['su'], ['water'])), sentence('t2', HOUSE, HOUSE_ALSO),
             sentence('t3', word('kedi', ['kedi'], ['cat']), word('kedi', ['ke', 'di'], ['x', 'y']))]
    held = [sentence('h1', HOUSE, word('su', ['su'], ['WATER']), word('kedi', ['kedi'], ['cat']),
                     word('bak', ['bak'], ['look']))]
    rows = [{'id': 'h1', 'words': [{'correct': True}, {'correct': False}, {'correct': True}, {'correct': False}]}]
    out = baseline_scores('lookup', train, held, rows)
    # ev answers right, su wrongly, kedi is a tie and bak unseen.
    assert out == {'baseline_correct': 1, 'baseline_unanswered': 2, 'correct_on_baseline_unanswered': 1}


def test_without_report_rows_or_with_rows_that_do_not_match_the_model_figure_is_left_out():
    held = [sentence('h1', HOUSE)]
    assert 'correct_on_baseline_unanswered' not in baseline_scores('lookup', [], held, None)
    assert 'correct_on_baseline_unanswered' not in baseline_scores('lookup', [], held, [{'words': []}])
    assert baseline_scores('lookup', [], held, [{'words': [{'correct': True}]}])[
        'correct_on_baseline_unanswered'] == 1


def test_every_word_analysis_plugin_has_a_reader():
    gloss = sorted(name for name, cls in registry().items() if task_of(cls) == GLOSS)
    assert gloss and set(gloss) <= set(READERS)


def test_the_cwomp_reader_compares_as_cwomps_own_scoring_on_a_clitic_and_a_misaligned_record():
    """A fake CWoMP model that answers each word with the baseline's answer:
    CWoMP's held_out_scores must count right exactly the words the baseline
    counts right."""
    clitic = cw.encode_form('de', 'enclitic')
    train = [{'id': 't1', 't': 'evde su', 'm': f'ev-{clitic} su', 'g': 'house-LOC water', 'l': ''},
             {'id': 't2', 't': 'evde', 'm': 'evde', 'g': 'at.home', 'l': ''},
             {'id': 't3', 't': 'evde', 'm': f'ev-{clitic}', 'g': 'house-LOC', 'l': ''}]
    held = [{'id': 'h1', 't': 'evde su kedi', 'm': f'ev-{clitic} su kedi', 'g': 'house-LOC WATER cat', 'l': ''},
            {'id': 'h2', 't': 'evde su', 'm': f'ev-{clitic}', 'g': 'house-LOC', 'l': ''}]
    table = build_table((w for r in train for w in cwomp_words(r)), READERS['cwomp'].small)

    class Model:
        def query(self, w, t, l):
            return w

        def encode_queries(self, qs):
            return qs

        def analyze(self, emb):
            got = answer(table, cw.decode_piece(emb))
            return [(f, g, None) for f, g in got] if got else []

    own = cw.held_out_scores(Model(), held)
    out = baseline_scores('cwomp', train, held, own['sentences'])
    # evde (with its clitic) right, su wrong, kedi unseen, and the misaligned h2 wrong throughout.
    assert (own['words'], own['correct']) == (5, 1)
    assert out == {'baseline_correct': own['correct'], 'baseline_unanswered': 1, 'correct_on_baseline_unanswered': 0}


def test_a_cwomp_record_reads_as_its_scoring_compares_it():
    r = {'id': 's', 't': 'Evler su', 'm': 'ev-ler su', 'g': 'house-PL water', 'l': ''}
    assert cwomp_words(r) == [('Evler', (('ev', 'house'), ('ler', 'PL'))), ('su', (('su', 'water'),))]
    assert cwomp_words({**r, 'g': 'house-PL'}) == [('Evler', None), ('su', None)]
    out = baseline_scores('cwomp', [{**r, 't': 'evler su'}], [r])
    # Evler, never seen so spelled, answers by its lowercase form's analysis.
    assert out['baseline_correct'] == 2 and out['baseline_unanswered'] == 0


def test_the_train_side_is_the_sentences_the_run_trained_on():
    examples = [sentence('a'), sentence('b'), sentence('c')]
    assert [e['id'] for e in train_side(examples, {'trained_on': {'sentences': ['a', 'c', 'gone']}})] == ['a', 'c']
    assert train_side(examples, {}) == []


WORDS = ['ev=house', 'gel+iyor=come+PROG', 'kedi=cat', 'su=water', 'bak+tı=look+PST']


def docs(n_docs):
    return [F.document(f'd{i}', [F.human_sentence(*[WORDS[(i + k + j) % len(WORDS)] for j in range(3)])
                                 for k in range(2)]) for i in range(n_docs)]


def test_a_training_records_and_publishes_the_baseline_beside_the_model(tmp_path):
    client = F.FakeClient(F.project(), docs(12))
    Trainer(client, Home(tmp_path), Plugins(), 'lookup', log=lambda m: None).run()
    unit = client.project['config']['igt']['trainedModelsStatus']['units'][F.GLOSS]
    for block in (unit['model'], unit['history'][0]):
        # Every test form was seen with one analysis: the baseline answers each, right.
        assert block['baselineCorrectWords'] == block['heldOutWords'] > 0
        assert block['baselineUnansweredWords'] == 0
        assert block['correctOnBaselineUnansweredWords'] == 0


def test_the_model_in_use_scored_beside_a_new_training_gets_its_own_baseline(tmp_path):
    held = sorted(f'd{i}' for i in range(40) if hash_fraction(f'd{i}') < 0.1)
    client = F.FakeClient(F.project(), docs(20))
    home = Home(tmp_path)
    Trainer(client, home, Plugins(), 'lookup', log=lambda m: None).run()
    first = home.records.run(home.records.active(F.PID, F.GLOSS).run_id)
    client.docs.update({d['id']: d for d in docs(40) if d['id'] not in held})
    Trainer(client, home, Plugins(), 'lookup', log=lambda m: None).run()
    last = home.records.last_run(F.PID, F.GLOSS)
    assert last['id'] != first['id'] and last['incumbent_run_id'] == first['id']
    inc = last['incumbent_scores']
    assert inc['baseline_correct'] == inc['words'] and inc['baseline_unanswered'] == 0
    assert last['scores']['baseline_correct'] == last['scores']['words']


def test_the_baseline_learns_from_the_training_side_only_and_rescore_gives_the_same_figures(tmp_path):
    """A form only in the test sentences is unanswered, and a form whose
    majority differs between the two sides answers the training side's, at a
    training and again at a rescore."""
    client = F.FakeClient(F.project(), docs(12))
    home = Home(tmp_path)
    Trainer(client, home, Plugins(), 'lookup', log=lambda m: None).run()
    split = home.records.last_run(F.PID, F.GLOSS)['split']
    held_ids = set(split['held_out_ids'])

    def held(doc_id, si):
        return doc_id in held_ids if split['unit'] == 'document' else f'{doc_id}-s{si}' in held_ids
    changed, n_held = [], 0
    for i in range(12):
        sents = []
        for k in range(2):
            if held(f'd{i}', k):
                n_held += 1
                # New to the training side, and twice the other way round there.
                sents.append(F.human_sentence('yeni=new', 'kus=wing', 'kus=wing'))
            else:
                sents.append(F.human_sentence('kus=bird', 'ev=house', 'su=water'))
        changed.append(F.document(f'd{i}', sents, version=2))
    assert n_held
    client.docs.update({d['id']: d for d in changed})
    Trainer(client, home, Plugins(), 'lookup', log=lambda m: None, force=True).run()
    run = home.records.last_run(F.PID, F.GLOSS)
    assert run['split']['held_out_ids'] == split['held_out_ids']
    want = {'baseline_correct': 0, 'baseline_unanswered': n_held, 'correct_on_baseline_unanswered': 0}
    assert {k: run['scores'][k] for k in want} == want and run['scores']['words'] == 3 * n_held
    Trainer(client, home, Plugins(), 'lookup', log=lambda m: None).rescore()
    again = home.records.run(run['id'])['scores']
    assert {k: again[k] for k in want} == want


def test_a_run_scored_without_a_baseline_publishes_none():
    run = {'id': 'r', 'field_id': 'f', 'plugin': 'cwomp', 'split': {}, 'scores': {'word_accuracy': 0.5}}
    assert not {'baselineCorrectWords', 'baselineUnansweredWords',
                'correctOnBaselineUnansweredWords'} & set(model_status(run))
