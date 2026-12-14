"""The trainer's decisions: when a field trains, which model stays in use,
and which model folders go."""

from plaid_models import planner as P
from plaid_models.settings import DEFAULTS
from plaid_models.split import Split


def sp(unit='document', held=('d1',), train=20, held_out=3):
    return Split(unit, list(held), train=[{'id': f't{i}'} for i in range(train)],
                 held_out=[{'id': f'h{i}'} for i in range(held_out)])


def active(eligible=20, documents=('d2',), sentences=('t0',), plugin='cwomp'):
    """The model in use, which trained on ``documents`` and ``sentences``."""
    return P.Active(plugin, eligible, trained_documents=frozenset(documents), trained_sentences=frozenset(sentences))


def test_no_model_trains():
    assert P.plan(23, sp(), 'cwomp', None) == P.Decision(P.TRAIN, P.NO_MODEL)


def test_fewer_than_ten_sentences_is_not_enough_data():
    assert P.plan(9, sp(train=8, held_out=1), 'cwomp', None) == P.Decision(P.NOT_ENOUGH_DATA, P.TOO_FEW_SENTENCES)


def test_a_split_with_an_empty_side_is_not_enough_data():
    assert P.plan(12, sp(held_out=0), 'cwomp', None).reason == P.NOTHING_TO_SCORE
    assert P.plan(12, sp(train=0), 'cwomp', active()).action == P.NOT_ENOUGH_DATA


def test_growth_under_a_fifth_skips_and_at_a_fifth_trains():
    a = active(eligible=100)
    assert P.plan(119, sp(), 'cwomp', a) == P.Decision(P.SKIP, P.UNCHANGED)
    assert P.plan(120, sp(), 'cwomp', a) == P.Decision(P.TRAIN, P.GREW)



def test_growth_by_two_hundred_sentences_trains_before_a_fifth():
    a = active(eligible=3000)
    assert P.plan(3199, sp(), 'cwomp', a) == P.Decision(P.SKIP, P.UNCHANGED)
    assert P.plan(3200, sp(), 'cwomp', a) == P.Decision(P.TRAIN, P.GREW)


def test_a_held_out_set_with_something_the_model_trained_on_trains():
    a = active(eligible=100, documents=('d2', 'd3'), sentences=('d2-s0', 'd3-s0'))
    assert P.plan(100, sp(held=('d1', 'd2')), 'cwomp', a).reason == P.HELD_OUT_CHANGED
    # By sentence, its own sentences are what count.
    assert P.plan(100, sp(unit='sentence', held=('d3-s0',)), 'cwomp', a).reason == P.HELD_OUT_CHANGED


def test_a_held_out_set_the_model_never_saw_waits_for_growth():
    a = active(eligible=100, documents=('d2', 'd3'), sentences=('d2-s0', 'd3-s0'))
    # A held-out document or sentence added, or one gone, or a change of unit
    # onto what it never trained on.
    for held in [sp(held=('d1', 'd9')), sp(held=()), sp(unit='sentence', held=('d1-s0', 'd9-s4'))]:
        assert P.plan(100, held, 'cwomp', a) == P.Decision(P.SKIP, P.UNCHANGED)
    assert P.plan(120, sp(held=('d1', 'd9')), 'cwomp', a) == P.Decision(P.TRAIN, P.GREW)
    # The document names a model trained on by sentence say nothing by sentence, and the reverse.
    assert P.plan(100, sp(unit='sentence', held=('d2',)), 'cwomp', a).action == P.SKIP
    assert P.plan(100, sp(held=('d2-s0',)), 'cwomp', a).action == P.SKIP


def test_another_plugin_trains():
    assert P.plan(100, sp(), 'lookup', active(eligible=100)).reason == P.PLUGIN_CHANGED


def test_data_a_run_failed_on_is_not_tried_again():
    assert P.plan(23, sp(), 'cwomp', None, failed_digest='x', digest='x') == \
        P.Decision(P.SKIP, P.FAILED_ON_THIS_DATA)
    assert P.plan(23, sp(), 'cwomp', None, failed_digest='x', digest='y').action == P.TRAIN


def test_the_better_model_is_kept_and_a_tie_keeps_the_incumbent():
    assert P.choose({'word_accuracy': 0.5}, None) == P.Decision(P.PROMOTE, P.FIRST_MODEL)
    assert P.choose({'word_accuracy': 0.6}, {'word_accuracy': 0.5}) == P.Decision(P.PROMOTE, P.BETTER)
    assert P.choose({'word_accuracy': 0.5}, {'word_accuracy': 0.5}) == P.Decision(P.KEEP, P.NOT_BETTER)
    assert P.choose({'word_accuracy': 0.4}, {'word_accuracy': 0.5}).action == P.KEEP
    assert P.choose({'word_accuracy': None}, {'word_accuracy': 0.1}).action == P.KEEP


def test_an_incumbent_that_saw_the_held_out_set_is_no_comparison():
    assert P.choose({'word_accuracy': 0.1}, None, P.INCUMBENT_SAW_HELD_OUT) == \
        P.Decision(P.PROMOTE, P.INCUMBENT_SAW_HELD_OUT)
    assert P.overlaps(['d1', 'd2'], ['d2'])
    assert not P.overlaps(['d1'], ['d2'])


def test_each_way_in_without_a_comparison_has_its_own_reason():
    reasons = [P.choose({'word_accuracy': 0.1}, None, state).reason
               for state in (P.NO_INCUMBENT, *P.NOT_COMPARABLE)]
    reasons.append(P.choose({'word_accuracy': 0.1}, None, P.SCORED, language_changed=True).reason)
    assert reasons == [P.FIRST_MODEL, P.INCUMBENT_SAW_HELD_OUT, P.SPLIT_CHANGED, P.INCUMBENT_FILES_MISSING,
                       P.INCUMBENT_BASE_CHANGED, P.LANGUAGE_CHANGED]
    assert P.BETTER not in reasons and len(set(reasons)) == len(reasons)


def test_an_incumbent_that_could_not_be_scored_stays():
    """MR-PLUGINS H1: scoring the model in use raised. The candidate at 0.10
    went in as ``first-model``."""
    assert P.choose({'word_accuracy': 0.10}, None, P.UNSCORABLE) == P.Decision(P.KEEP, P.INCUMBENT_UNSCORED)
    assert P.choose({'word_accuracy': 0.1}, {'word_accuracy': None}) == P.Decision(P.KEEP, P.INCUMBENT_UNSCORED)
    assert P.choose({'cer': 0.1}, None, P.UNSCORABLE, metric='cer', higher_is_better=False).action == P.KEEP


def test_a_candidate_without_a_main_score_never_goes_in():
    for state in (P.NO_INCUMBENT, *P.NOT_COMPARABLE):
        assert P.choose({'word_accuracy': None}, None, state) == P.Decision(P.KEEP, P.CANDIDATE_UNSCORED)
    assert P.choose({'cer': None}, None, metric='cer', higher_is_better=False, language_changed=True).action \
        == P.KEEP


def test_only_the_model_in_use_and_the_one_before_are_kept():
    assert P.artifacts_to_delete(['r1', 'r2', 'r3', 'r4'], {'r4', 'r2'}) == ['r1', 'r3']
    assert P.artifacts_to_delete(['r1'], {'r1'}) == []
    assert P.artifacts_to_delete(['r1', 'r2'], set()) == ['r1', 'r2']


def test_the_next_training_is_a_fifth_above_exactly():
    assert P.next_training_at(10) == 12
    assert P.next_training_at(100) == 120
    assert P.next_training_at(101) == 122
    assert P.next_training_at(0) == DEFAULTS.minimum_sentences
    a = active(eligible=10)
    assert P.plan(12, sp(), 'cwomp', a) == P.Decision(P.TRAIN, P.GREW)


def test_train_now_skips_the_growth_wait_and_a_failed_digest_but_not_the_minimum():
    a = active(eligible=100)
    assert P.plan(100, sp(), 'cwomp', a, force=True) == P.Decision(P.TRAIN, P.ASKED)
    assert P.plan(100, sp(held=('d2',)), 'cwomp', a, 'x', 'x', force=True) == \
        P.Decision(P.TRAIN, P.HELD_OUT_CHANGED)
    assert P.plan(9, sp(), 'cwomp', None, force=True).action == P.NOT_ENOUGH_DATA
    assert P.plan(12, sp(held_out=0), 'cwomp', a, force=True).action == P.NOT_ENOUGH_DATA


def test_a_new_training_version_trains_again():
    old = P.Active('cwomp', 20, None)
    assert P.plan(20, sp(), 'cwomp', old, training_version='2') == P.Decision(P.TRAIN, P.PLUGIN_CHANGED)
    same = P.Active('cwomp', 20, '2')
    assert P.plan(20, sp(), 'cwomp', same, training_version='2') == P.Decision(P.SKIP, P.UNCHANGED)


def test_a_changed_language_code_trains_again_and_a_failure_on_it_is_not_retried():
    stand_in = P.Active('nllb', 300, None, 'lez', 'ltg_Latn')
    got = P.plan(300, sp(), 'nllb', stand_in, language='lez', language_code='rus_Cyrl', task='translation')
    assert got == P.Decision(P.TRAIN, P.LANGUAGE_CHANGED)
    assert P.plan(300, sp(), 'nllb', stand_in, 'x', 'x', language='lez', language_code='rus_Cyrl',
                  task='translation') == P.Decision(P.SKIP, P.FAILED_ON_THIS_DATA)
    assert P.plan(300, sp(), 'nllb', stand_in, language='lez', language_code='ltg_Latn',
                  task='translation') == P.Decision(P.SKIP, P.UNCHANGED)
    # A basis that recorded no code compares nothing.
    old = P.Active('nllb', 300, None, 'lez')
    assert P.plan(300, sp(), 'nllb', old, language='lez', language_code='rus_Cyrl',
                  task='translation') == P.Decision(P.SKIP, P.UNCHANGED)


def test_a_method_that_lost_to_the_model_in_use_is_not_tried_again():
    """MR-TRAINER H1: two checkouts of training versions 1 and 2 on one home."""
    v1 = P.Active('lookup', 20, '1')
    assert P.plan(20, sp(), 'lookup', v1, training_version='2') == P.Decision(P.TRAIN, P.PLUGIN_CHANGED)
    lost = P.Active('lookup', 20, '1', lost_methods=frozenset({('lookup', '2')}))
    for version in ('1', '2'):
        assert P.plan(20, sp(), 'lookup', lost, training_version=version) == P.Decision(P.SKIP, P.UNCHANGED)
    assert P.plan(20, sp(), 'cwomp', lost, training_version='2') == P.Decision(P.TRAIN, P.PLUGIN_CHANGED)
    assert P.plan(24, sp(), 'lookup', lost, training_version='2') == P.Decision(P.TRAIN, P.GREW)


def test_a_model_in_use_whose_base_model_changed_trains_again():
    gone = P.Active('nllb', 20, None, base_changed=True)
    assert P.plan(20, sp(), 'nllb', gone) == P.Decision(P.TRAIN, P.BASE_CHANGED)
    assert P.plan(20, sp(), 'nllb', gone, 'x', 'x') == P.Decision(P.SKIP, P.FAILED_ON_THIS_DATA)


def test_the_language_is_compared_as_the_plugin_reads_it():
    """MR-JOURNEY M2: ``eng`` written ``en``."""
    a = P.Active('nllb', 300, None, 'eng')
    same = {('eng', 'en'), ('en', 'eng')}
    assert P.plan(300, sp(), 'nllb', a, language='en', task='translation') == \
        P.Decision(P.TRAIN, P.LANGUAGE_CHANGED)
    assert P.plan(300, sp(), 'nllb', a, language='en', task='translation',
                  same_language=lambda x, y: x == y or (x, y) in same) == P.Decision(P.SKIP, P.UNCHANGED)


def test_a_run_a_stopped_pass_ended_trains_again_for_its_reason():
    a = active(eligible=100)
    assert P.plan(100, sp(), 'cwomp', a, retry=P.GREW) == P.Decision(P.TRAIN, P.GREW)
    assert P.plan(100, sp(), 'cwomp', a, retry=P.GREW, force=True) == P.Decision(P.TRAIN, P.ASKED)
    assert P.plan(9, sp(), 'cwomp', a, retry=P.GREW).action == P.NOT_ENOUGH_DATA
