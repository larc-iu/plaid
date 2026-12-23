"""The translation task: its units, its examples, the shared split, the
planner's triggers and the language rule, keep-the-better on chrF, a model
that predicts nothing, the status and the report, the per-field switch, and
a served model's write contract. All with the memory plug-in or a stub,
on a CPU, without torch."""


from dataclasses import replace

import pytest
from plaid_client import testing as servicetest

import igt_fake as F
from plaid_models import planner, settings
from plaid_models.channels import channel_spec
from plaid_models.home import Home
from plaid_models.plugins import FieldContext, Plugins
from plaid_models.plugins.memory import MemoryPlugin
from plaid_models.plugins import nllb
from plaid_models.plugins.nllb import NllbPlugin
from plaid_models.project import Field, igt_shape
from plaid_models.serve import ChannelService, Host
from plaid_models.split import hash_fraction
from plaid_models.tasks import GLOSS, TRANSLATION, project_units
from plaid_models.trainer import Trainer

WORDS = ['ev=house', 'gel+iyor=come+PROG', 'kedi=cat', 'su=water', 'bak+tı=look+PST']
BOTH_ON = {'igt': {'trainedModels': {'fields': {F.GLOSS: True, F.TRANS: True}}}}


def small_translation_minimum(minimum=10):
    settings.use(replace(settings.DEFAULTS, translation_minimum_sentences=minimum))


@pytest.fixture(autouse=True)
def translation_minimum():
    """These tests' projects are small: a translation unit trains on 10
    checked sentences here, as a gloss unit does, unless a test says otherwise."""
    small_translation_minimum()


def english(spec):
    return ' '.join(w.split('=')[1].replace('+', '-') for w in spec)


def tdocs(n, prefix='d', prov='human', version=1, per=2):
    """``n`` documents of ``per`` glossed sentences, each with a translation."""
    out = []
    for i in range(n):
        specs = [[WORDS[(i + k + j) % len(WORDS)] for j in range(3)] for k in range(per)]
        out.append(F.document(f'{prefix}{i}', [F.human_sentence(*w) for w in specs], version=version,
                              translations=[(english(w), prov) for w in specs]))
    return out


class Spy(MemoryPlugin):
    """The memory plug-in, scoring as a test says, or predicting nothing."""
    name = 'tspy'

    def __init__(self, chrf=(), nothing=False):
        self.chrf = list(chrf)
        self.nothing = nothing
        self.trained = []

    def train(self, examples, workdir, ctx, log):
        self.trained.append([e['id'] for e in examples])
        return super().train(examples, workdir, ctx, log)

    def predict(self, model, inputs):
        if self.nothing:
            return ['' for _ in inputs]
        return super().predict(model, inputs)

    def score(self, artifact, examples, log):
        out = super().score(artifact, examples, log)
        if self.chrf:
            out['chrf'] = self.chrf.pop(0)
        return out


class NllbLanguages(Spy):
    """The spy, reading languages as the NLLB plug-in does."""

    def language_problem(self, tag):
        return NllbPlugin().language_problem(tag)

    def language_code(self, tag):
        return NllbPlugin().language_code(tag)

    def knows_language(self, tag):
        return NllbPlugin().knows_language(tag)


def trainer(client, home, translation='memory', gloss='lookup', spy=None, **kw):
    made = {'tspy': spy} if spy else {}
    return Trainer(client, home, Plugins(made=made), gloss, translation_plugin=translation,
                   log=lambda m: None, **kw)


def status_of(client):
    return client.project['config']['igt']['trainedModelsStatus']


def without_translation_field(project):
    project['text_layers'][0]['token_layers'][0]['span_layers'] = []
    return project


# --- units ------------------------------------------------------------------------

def test_a_project_has_a_translation_unit_only_with_exactly_one_translation_field():
    assert project_units(igt_shape(without_translation_field(F.project())), (GLOSS, TRANSLATION)) == \
        project_units(igt_shape(F.project()), (GLOSS,))
    [one] = [u for u in project_units(igt_shape(F.project(language='fr')), (GLOSS, TRANSLATION))
             if u.task == TRANSLATION]
    assert (one.id, one.name, one.language) == (F.TRANS, 'Translation', 'fr')
    several = igt_shape(F.project(second_translation=True))
    assert several.translation is None
    assert [u.task for u in project_units(several, (GLOSS, TRANSLATION))] == [GLOSS]


def test_no_translation_field_publishes_no_translation_unit(tmp_path):
    client = F.FakeClient(without_translation_field(F.project(BOTH_ON)), tdocs(12))
    trainer(client, Home(tmp_path)).run()
    assert set(status_of(client)['units']) == {F.GLOSS}


def test_without_a_translation_plugin_nothing_of_translation_is_read_or_shown(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home, translation=None).run()
    assert set(status_of(client)['units']) == {F.GLOSS}
    assert home.records.runs(F.PID, F.TRANS) == []


# --- examples ---------------------------------------------------------------------

def examples_of(doc, project=None):
    project = project or F.project(language='en')
    shape = igt_shape(project)
    ctx = FieldContext(None, project, shape, F.TRANS, 'Translation', 'Translation', {}, language='en')
    return MemoryPlugin().examples(doc, ctx)


def test_only_a_persons_or_a_verified_translation_is_an_example():
    doc = F.document('x', [F.human_sentence('ev=house')] * 4,
                     translations=[('house', 'human'), ('a house', 'machine'), ('the house', 'verified'), None])
    got = examples_of(doc)
    assert [(e['id'], e['translation']) for e in got] == [('x-s0', 'house'), ('x-s2', 'the house')]
    assert [e['position'] for e in got] == [1, 3]


def test_an_example_has_its_gloss_line_when_it_has_glosses_and_none_without():
    glossed = F.human_sentence('ev=house', 'gel+iyor=come+PROG')
    bare = [('ev', None, 'human'), ('geliyor', None, 'human')]
    doc = F.document('x', [glossed, bare], translations=[('it comes home', 'human'), ('home it comes', 'human')])
    a, b = examples_of(doc)
    assert a['words'] == ['ev', 'geliyor'] and a['glosses'] == 'house come-PROG'
    assert b['words'] == ['ev', 'geliyor'] and b['glosses'] is None
    # A circumfix's gloss stands where each of its pieces is said.
    doc = F.document('y', [[('gesagt', [('ge_t', 'PTCP'), ('sag', 'say')], 'human')]], translations=[('said', 'human')])
    morphs = next(tk for tk in doc['text_layers'][0]['token_layers'] if tk['id'] == F.MORPH)['tokens']
    morphs[0]['metadata']['pieceGaps'] = [1]
    assert examples_of(doc)[0]['glosses'] == 'PTCP-say-PTCP'


def test_training_pairs_hold_each_sentence_bare_and_with_its_glosses():
    from plaid_models.plugins import translation as tr
    pairs = tr.training_pairs([{'words': ['ev'], 'glosses': 'house', 'translation': 'home'},
                               {'words': ['su'], 'glosses': None, 'translation': 'water'}])
    assert pairs == [('ev', 'home'), ('ev ||| house', 'home'), ('su', 'water')]


# --- the pass ---------------------------------------------------------------------

def test_a_first_pass_trains_both_tasks_on_one_split(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12, per=20))
    home = Home(tmp_path)
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.TRANS] == planner.Decision(planner.TRAIN, planner.NO_MODEL)
    [g] = home.records.runs(F.PID, F.GLOSS)
    [r] = home.records.runs(F.PID, F.TRANS)
    assert r['status'] == 'trained' and r['decision'] == 'promoted' and r['plugin'] == 'memory'
    # One split: the same unit and the same held-out documents for both tasks.
    assert r['split']['unit'] == g['split']['unit'] == 'document'
    assert r['split']['held_out_ids'] == g['split']['held_out_ids']
    assert r['scores']['chrf'] > 0 and r['scores']['sentence_count'] == r['split']['held_out']
    assert r['snapshot']['language'] == 'en'
    st = status_of(client)
    u = st['units'][F.TRANS]
    assert (u['task'], u['layerId'], u['state'], u['mainScore'], u['language']) == \
        ('translation', F.TRANS, 'ready', 'chrf', 'en')
    assert u['model']['serviceId'] == f'trained-{F.TRANS}' and u['model']['plugin'] == 'memory'
    assert [s['key'] for s in u['model']['scores']] == ['chrf', 'bleu']
    assert u['model']['scores'][0]['value'] == r['scores']['chrf']
    assert 'wordAccuracy' not in u['model']
    [h] = u['history']
    assert h['scores'] == u['model']['scores'] and h['report'] and h['recipe'] and h['inUse']
    assert u['about']['name'] == 'Translation memory'
    assert st['units'][F.GLOSS]['about']['name'] == 'Lookup' and 'mainScore' not in st['units'][F.GLOSS]
    # The documents request counts each unit.
    docs = Host(None, home, Plugins(), log=lambda m: None).documents(F.PID)['documents']
    assert {c['unitId'] for c in docs[0]['eligibleSentences']} == {F.GLOSS, F.TRANS}


def test_only_checked_translations_train(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'),
                          tdocs(12) + tdocs(4, prefix='m', prov='machine'))
    spy = Spy()
    trainer(client, Home(tmp_path), translation='tspy', spy=spy).run()
    assert spy.trained and not any(i.startswith('m') for i in spy.trained[0])


def test_unchanged_skips_and_a_changed_language_retrains(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.TRANS] == planner.Decision(planner.SKIP, planner.UNCHANGED)
    client.project['text_layers'][0]['token_layers'][0]['span_layers'][0]['config']['igt']['language'] = 'fr'
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.TRANS] == planner.Decision(planner.TRAIN, planner.LANGUAGE_CHANGED)
    last = home.records.last_run(F.PID, F.TRANS)
    assert last['snapshot']['language'] == 'fr' and last['snapshot']['trigger'] == 'language-changed'
    assert status_of(client)['units'][F.TRANS]['language'] == 'fr'
    recipe = dict(((g, k), v) for g, k, v in home.records.recipe(last['id']))
    assert recipe[('unit', 'task')] == 'translation' and recipe[('unit', 'language')] == 'fr'
    # The gloss unit was not touched by the language.
    assert t.decisions[F.PID][F.GLOSS] == planner.Decision(planner.SKIP, planner.UNCHANGED)


def test_a_field_with_no_language_does_not_train(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON), tdocs(12))
    home = Home(tmp_path)
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.TRANS] == planner.Decision(planner.NOT_ENOUGH_DATA, 'no-language')
    u = status_of(client)['units'][F.TRANS]
    assert (u['state'], u['reason']) == ('not-enough-data', 'no-language') and 'language' not in u
    assert [r['status'] for r in home.records.runs(F.PID, F.TRANS)] == ['not-enough-data']
    # The gloss unit trained as ever.
    assert status_of(client)['units'][F.GLOSS]['state'] == 'ready'


def test_a_language_the_base_model_has_not_seen_trains_under_the_stand_in(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='lez'), tdocs(12))
    home = Home(tmp_path)
    spy = NllbLanguages()
    t = trainer(client, home, translation='tspy', spy=spy)
    t.run()
    assert t.decisions[F.PID][F.TRANS].action == planner.TRAIN and spy.trained
    run = home.records.run(home.records.active(F.PID, F.TRANS).run_id)
    assert (run['snapshot']['language'], run['snapshot']['language_code']) == ('lez', nllb.UNSEEN_LANGUAGE)
    u = status_of(client)['units'][F.TRANS]
    assert (u['state'], u['language'], u['about']['newLanguage']) == ('ready', 'lez', 'lez')
    assert served_fields(home, client, spy) == {F.GLOSS, F.TRANS}
    # A language the base model has: no word of a new one.
    set_language(client, 'eng')
    trainer(client, home, translation='tspy', spy=spy).run()
    u = status_of(client)['units'][F.TRANS]
    assert u['state'] == 'ready' and 'newLanguage' not in u['about']
    run = home.records.run(home.records.active(F.PID, F.TRANS).run_id)
    assert (run['snapshot']['language'], run['snapshot']['language_code']) == ('eng', 'eng_Latn')


def stand_in_model(tmp_path, monkeypatch, chrf=50.0):
    """A field of ``lez`` with a model trained under the stand-in, then the
    tables learning ``lez``: -> (client, home, spy, the model's run id)."""
    client = F.FakeClient(F.project(BOTH_ON, language='lez'), tdocs(12))
    home = Home(tmp_path)
    spy = NllbLanguages(chrf=[chrf])
    trainer(client, home, translation='tspy', spy=spy).run()
    first = home.records.active(F.PID, F.TRANS).run_id
    t = trainer(client, home, translation='tspy', spy=spy)
    t.run()
    assert t.decisions[F.PID][F.TRANS] == planner.Decision(planner.SKIP, planner.UNCHANGED)
    monkeypatch.setitem(nllb.LANGUAGES, 'lez', 'rus_Cyrl')
    return client, home, spy, first


def pass_decision(client, home, spy):
    t = trainer(client, home, translation='tspy', spy=spy)
    t.run()
    return t.decisions[F.PID][F.TRANS]


def test_a_stand_in_model_trains_again_once_the_tables_learn_its_language(tmp_path, monkeypatch):
    client, home, spy, first = stand_in_model(tmp_path, monkeypatch)
    spy.chrf = [60.0, 50.0]  # the candidate, then the incumbent on the same test sentences
    assert pass_decision(client, home, spy) == planner.Decision(planner.TRAIN, planner.LANGUAGE_CHANGED)
    run = home.records.run(home.records.active(F.PID, F.TRANS).run_id)
    assert run['id'] != first and run['snapshot']['language_code'] == 'rus_Cyrl'
    assert run['decision_reason'] == planner.BETTER
    assert 'newLanguage' not in status_of(client)['units'][F.TRANS]['about']
    # Once, and then not again.
    assert pass_decision(client, home, spy) == planner.Decision(planner.SKIP, planner.UNCHANGED)
    assert len(spy.trained) == 2


def test_a_worse_model_under_the_new_code_does_not_replace_the_stand_in_one(tmp_path, monkeypatch):
    client, home, spy, first = stand_in_model(tmp_path, monkeypatch)
    spy.chrf = [10.0, 50.0]
    assert pass_decision(client, home, spy) == planner.Decision(planner.TRAIN, planner.LANGUAGE_CHANGED)
    assert home.records.active(F.PID, F.TRANS).run_id == first
    # The candidate that lost is the basis now: no training every pass.
    assert pass_decision(client, home, spy) == planner.Decision(planner.SKIP, planner.UNCHANGED)
    assert len(spy.trained) == 2


def test_a_failed_retrain_under_the_new_code_is_not_retried_on_the_same_data(tmp_path, monkeypatch):
    client, home, spy, first = stand_in_model(tmp_path, monkeypatch)
    spy.nothing = True
    assert pass_decision(client, home, spy) == planner.Decision(planner.TRAIN, planner.LANGUAGE_CHANGED)
    assert home.records.last_run(F.PID, F.TRANS)['status'] == 'failed'
    assert home.records.active(F.PID, F.TRANS).run_id == first
    assert pass_decision(client, home, spy) == planner.Decision(planner.SKIP, planner.FAILED_ON_THIS_DATA)
    assert len(spy.trained) == 2


def test_switching_away_from_the_plugin_is_a_plugin_change_not_a_language_change(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='lez'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home, translation='tspy', spy=NllbLanguages()).run()
    # The model in use, scored by its own plug-in, does worse: the new one goes in, compared.
    t = trainer(client, home, spy=NllbLanguages(chrf=[0.0]))
    t.run()
    assert t.decisions[F.PID][F.TRANS] == planner.Decision(planner.TRAIN, planner.PLUGIN_CHANGED)
    run = home.records.run(home.records.active(F.PID, F.TRANS).run_id)
    assert run['plugin'] == 'memory' and run['decision_reason'] == planner.BETTER
    assert run['snapshot']['trigger'] == planner.PLUGIN_CHANGED


def test_a_field_an_older_trainer_refused_trains_at_the_next_pass(tmp_path):
    """An older trainer recorded ``not-enough-data`` for ``language-not-supported``
    (it read only two-letter codes, so even ``eng``). The next pass trains it
    and the state is replaced."""
    client = F.FakeClient(F.project(BOTH_ON, language='eng'), tdocs(12))
    home = Home(tmp_path)
    home.records.set_state(F.PID, F.TRANS, 'not-enough-data', 'language-not-supported', 24)
    home.records.add_run(project_id=F.PID, field_id=F.TRANS, field_name='Translation', plugin='tspy',
                         plugin_version='old', status='not-enough-data', reason='language-not-supported',
                         eligible=24)
    spy = NllbLanguages()
    t = trainer(client, home, translation='tspy', spy=spy)
    t.run()
    assert t.decisions[F.PID][F.TRANS] == planner.Decision(planner.TRAIN, planner.NO_MODEL) and spy.trained
    u = status_of(client)['units'][F.TRANS]
    assert u['state'] == 'ready' and u.get('reason') != 'language-not-supported'
    assert home.records.states(F.PID)[F.TRANS]['reason'] != 'language-not-supported'


def test_too_few_sentences_after_the_language(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(3))
    trainer(client, Home(tmp_path)).run()
    u = status_of(client)['units'][F.TRANS]
    assert (u['state'], u['reason']) == ('not-enough-data', 'too-few-sentences')


def test_keep_the_better_compares_chrf(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(20))
    home = Home(tmp_path)
    spy = Spy()
    trainer(client, home, translation='tspy', spy=spy).run()
    first = home.records.active(F.PID, F.TRANS).run_id
    # Twenty more train-side documents: past a fifth more sentences, the held-out set as it was.
    client.docs.update({d['id']: d for d in tdocs(40) if hash_fraction(d['id']) >= 0.1})
    spy.chrf = [30.0, 60.0]  # the candidate, then the incumbent
    t = trainer(client, home, translation='tspy', spy=spy)
    t.run()
    assert t.decisions[F.PID][F.TRANS].reason == planner.GREW
    last = home.records.last_run(F.PID, F.TRANS)
    assert last['decision'] == 'kept-incumbent' and home.records.active(F.PID, F.TRANS).run_id == first
    u = status_of(client)['units'][F.TRANS]
    assert u['reason'] == 'kept-incumbent'
    assert u['history'][0]['incumbent'] == {'runId': first, 'scores': [
        {'key': 'chrf', 'value': 60.0}, {'key': 'bleu', 'value': last['incumbent_scores']['bleu']}]}


def test_a_model_that_translates_nothing_fails(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home, translation='tspy', spy=Spy(nothing=True)).run()
    [r] = home.records.runs(F.PID, F.TRANS)
    assert r['status'] == 'failed' and r['reason'] == 'predicts-nothing'
    assert home.records.active(F.PID, F.TRANS) is None
    u = status_of(client)['units'][F.TRANS]
    assert (u['state'], u['reason']) == ('failed', 'predicts-nothing')
    assert u['history'][0]['failure'] == 'predicts-nothing'


def test_the_report_is_per_held_out_sentence_and_pages(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12, per=20))
    home = Home(tmp_path)
    trainer(client, home).run()
    run = home.records.active(F.PID, F.TRANS).run_id
    host = Host(None, home, Plugins(), log=lambda m: None)
    whole = host.report(F.PID, run, 0, 200, True)
    n = home.records.run(run)['split']['held_out']
    assert whole['task'] == 'translation' and whole['unitId'] == F.TRANS
    # wrongOnly does not apply to a translation: every sentence comes.
    assert whole['total'] == whole['heldOutSentences'] == n == len(whole['sentences'])
    assert whole['scores'][0]['key'] == 'chrf'
    row = whole['sentences'][0]
    assert set(row) == {'documentId', 'sentenceId', 'position', 'source', 'glosses', 'reference', 'prediction',
                        'chrf'}
    assert row['documentId'] in home.records.run(run)['split']['held_out_ids'] and row['position'] in range(1, 21)
    assert row['glosses'] and '\t' not in row['reference']
    first = host.report(F.PID, run, 0, 1, False)
    assert len(first['sentences']) == 1 and first['nextOffset'] == 1
    last = host.report(F.PID, run, n - 1, 1, False)
    assert last['nextOffset'] is None


# --- the per-field switch ---------------------------------------------------------

def test_one_gloss_field_on_and_another_off(tmp_path):
    client = F.FakeClient(F.project({'igt': {'trainedModels': {'fields': {F.GLOSS: True}}}}, second_gloss=True),
                          tdocs(12))
    home = Home(tmp_path)
    t = trainer(client, home, translation=None)
    t.run()
    units = status_of(client)['units']
    assert units[F.GLOSS]['state'] == 'ready' and units[F.GLOSS2]['state'] == 'off'
    assert set(t.decisions[F.PID]) == {F.GLOSS}
    assert home.records.runs(F.PID, F.GLOSS2) == []


def test_translation_on_while_gloss_is_off(tmp_path):
    client = F.FakeClient(F.project({'igt': {'trainedModels': {'fields': {F.TRANS: True}}}}, language='en'),
                          tdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    units = status_of(client)['units']
    assert units[F.GLOSS]['state'] == 'off' and units[F.TRANS]['state'] == 'ready'
    assert home.records.runs(F.PID, F.GLOSS) == []
    # Served: the translation model alone, with the translate task.
    host = Host(None, home, Plugins(), sync_client=client, log=lambda m: None)
    [spec] = host.desired().values()
    assert spec.field_id == F.TRANS and spec.extras['tasks'] == ['translate']


def test_a_field_switched_off_keeps_its_model_and_stops_being_served(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    host = Host(None, home, Plugins(), sync_client=client, log=lambda m: None)
    assert {s.field_id for s in host.desired().values()} == {F.GLOSS, F.TRANS}
    client.project['config']['igt']['trainedModels'] = {'fields': {F.GLOSS: True}}
    trainer(client, home).run()
    assert {s.field_id for s in host.desired().values()} == {F.GLOSS}
    u = status_of(client)['units'][F.TRANS]
    assert u['state'] == 'off' and u['model']['runId'] == home.records.active(F.PID, F.TRANS).run_id
    # A pass that trains no translation still shows the field off.
    client.project['config']['igt']['trainedModels'] = {'fields': {F.GLOSS: True, F.TRANS: True}}
    trainer(client, home).run()
    client.project['config']['igt']['trainedModels'] = {'fields': {F.GLOSS: True}}
    trainer(client, home, translation=None).run()
    assert status_of(client)['units'][F.TRANS]['state'] == 'off'


def test_the_old_switch_reads_as_all_off(tmp_path):
    client = F.FakeClient(F.project({'igt': {'trainedModels': {'enabled': True}}}, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    units = status_of(client)['units']
    assert {u['state'] for u in units.values()} == {'off'} and set(units) == {F.GLOSS, F.TRANS}
    assert client.fetched == [] and home.records.runs(F.PID) == []


# --- serving ----------------------------------------------------------------------

REQUEST = {'document_id': 'q1', 'project_id': F.PID, 'word_token_layer_id': F.WORD,
           'morpheme_token_layer_id': F.MORPH, 'sentence_token_layer_id': F.SENT, 'overwrite': False}


def served(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    host = Host(None, home, Plugins(), log=lambda m: None)
    run = home.records.run(home.records.active(F.PID, F.TRANS).run_id)
    plugin = host.plugins.get('memory')
    spec = channel_spec(run, Field(F.TRANS, 'Translation', 'en'), plugin)
    return host, spec, plugin


def request_doc():
    words = [('kedi', None, 'human'), ('su', None, 'human')]
    return F.document('q1', [words, words, words, words, [('zzz', None, 'human')]],
                      translations=[None, ('old draft', 'machine'), ('mine', 'human'), ('checked', 'verified'),
                                    None])


def run_request(tmp_path, overwrite):
    host, spec, plugin = served(tmp_path)
    client = servicetest.FakeClient([request_doc()], project=F.project(language='en'))
    host.client = client
    svc = ChannelService(host, spec, plugin)
    helper = servicetest.run(svc, {**REQUEST, 'overwrite': overwrite})
    return client, helper, spec


def test_the_channel_is_a_translate_service():
    plugin = MemoryPlugin()
    spec = channel_spec({'id': 'r1', 'project_id': F.PID, 'finished_at': '2026-12-13T00:00:00Z',
                         'split': {'held_out': 8},
                         'scores': {'chrf': 41.25, 'sentence_count': 8}}, Field(F.TRANS, 'Translation'), plugin)
    assert spec.service_id == f'trained-{F.TRANS}' and spec.extras['tasks'] == ['translate']
    assert spec.extras['prefer_when_no_default'] is True and 'request_fields' not in spec.extras
    assert 'On 8 test sentences: chrF 41.2 (0 to 100, higher is better).' in spec.extras['summary']
    assert '2026' not in spec.extras['summary']
    assert [p['key'] for p in spec.extras['parameters']] == ['overwrite']
    assert spec.service_name == 'Translation memory (Translation, trained on this project)'


def test_a_request_writes_the_empty_replaces_a_machine_draft_and_skips_a_persons(tmp_path):
    client, helper, spec = run_request(tmp_path, overwrite=False)
    assert helper.errors == []
    [result] = helper.results
    assert result['sentences_written'] == 2 and result['sentences_replaced'] == 1
    assert result['skipped'] == {'protected': 2, 'empty': 0}
    assert [f['sentence_id'] for f in result['sentences_failed']] == ['q1-s4']
    [creates] = client.payloads('spans.bulk_create')
    assert [c['tokens'] for c in creates] == [['q1-s0']]
    stamp = creates[0]['metadata']
    assert stamp['prov'] == 'inferred' and stamp['provSource'] == f'service:{spec.service_id}'
    assert stamp['provDetail']['value'] == creates[0]['value'] and 'provProb' not in stamp
    assert [i for i, _ in client.updates('spans')] == ['q1-s1-t']


def test_overwrite_replaces_a_persons_and_a_verified_translation(tmp_path):
    client, helper, _spec = run_request(tmp_path, overwrite=True)
    [result] = helper.results
    assert result['sentences_replaced'] == 3 and result['skipped']['protected'] == 0
    assert sorted(i for i, _ in client.updates('spans')) == ['q1-s1-t', 'q1-s2-t', 'q1-s3-t']
    # The verified one loses its confirmation with its old stamp.
    patches = dict(client.patches('spans'))
    assert any(op.get('path') == '/provConfirmed' or 'provConfirmed' in str(op) for op in patches['q1-s3-t'])


def test_rescore_scores_a_translation_model_again(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    run_id = home.records.active(F.PID, F.TRANS).run_id
    report = home.report_path(F.PID, F.TRANS, run_id)
    report.unlink()
    Trainer(client, home, Plugins(), None, translation_plugin='memory', log=lambda m: None).rescore()
    assert report.is_file() and home.records.run(run_id)['scores']['chrf'] > 0


# --- fix round: the language a model is served for ---------------------------------

def set_language(client, tag):
    cfg = client.project['text_layers'][0]['token_layers'][0]['span_layers'][0]['config']['igt']
    if tag is None:
        cfg.pop('language', None)
    else:
        cfg['language'] = tag


def served_fields(home, client, spy=None):
    made = {'tspy': spy} if spy else {}
    host = Host(None, home, Plugins(made=made), sync_client=client, log=lambda m: None)
    return {s.field_id for s in host.desired().values()}


def test_a_translation_model_is_not_served_once_its_language_is_removed(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    assert served_fields(home, client) == {F.GLOSS, F.TRANS}
    set_language(client, None)
    assert served_fields(home, client) == {F.GLOSS}
    # The model stays in use, for when the language comes back.
    assert home.records.active(F.PID, F.TRANS) is not None
    set_language(client, 'en')
    assert served_fields(home, client) == {F.GLOSS, F.TRANS}


def test_a_translation_model_is_not_served_for_a_language_it_was_not_trained_for(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    spy = NllbLanguages()
    trainer(client, home, translation='tspy', spy=spy).run()
    assert served_fields(home, client, spy) == {F.GLOSS, F.TRANS}
    set_language(client, 'tlh')
    assert served_fields(home, client, spy) == {F.GLOSS}
    # A pass trains for it under the stand-in, and that model is served.
    trainer(client, home, translation='tspy', spy=spy).run()
    assert served_fields(home, client, spy) == {F.GLOSS, F.TRANS}


def test_a_translation_model_is_not_served_for_another_supported_language(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    set_language(client, 'fr')
    # Until a pass trains for French, the English model offers nothing.
    assert served_fields(home, client) == {F.GLOSS}
    trainer(client, home).run()
    assert served_fields(home, client) == {F.GLOSS, F.TRANS}


def test_another_spelling_of_the_same_language_keeps_the_model_served(tmp_path):
    """MR-JOURNEY M2: ``eng`` and ``en`` are one language to the plug-in, so
    the model trained for ``eng`` stays served. Two languages the plug-in
    has no code of its own for are two languages, under one stand-in."""
    from plaid_models.serve import same_language
    client = F.FakeClient(F.project(BOTH_ON, language='eng'), tdocs(12))
    home = Home(tmp_path)
    spy = NllbLanguages()
    trainer(client, home, translation='tspy', spy=spy).run()
    set_language(client, 'en')
    assert served_fields(home, client, spy) == {F.GLOSS, F.TRANS}
    assert same_language(spy, 'EN-us', 'eng') and not same_language(spy, 'en', 'fr')
    assert not same_language(spy, 'kmr-Arab', 'azj-Arab') and same_language(spy, 'tlh', 'tlh')
    # A plug-in with no codes reads the tags as they are.
    assert not same_language(Plugins().get('memory'), 'en', 'eng')


def test_after_a_language_change_the_candidate_goes_in_even_with_a_lower_score(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    spy = Spy(chrf=[90.0])
    trainer(client, home, translation='tspy', spy=spy).run()
    first = home.records.active(F.PID, F.TRANS).run_id
    set_language(client, 'fr')
    spy.chrf = [10.0, 99.0]  # the candidate, then the incumbent if it were scored
    t = trainer(client, home, translation='tspy', spy=spy)
    t.run()
    assert t.decisions[F.PID][F.TRANS] == planner.Decision(planner.TRAIN, planner.LANGUAGE_CHANGED)
    last = home.records.last_run(F.PID, F.TRANS)
    assert home.records.active(F.PID, F.TRANS).run_id == last['id'] != first
    assert last['decision'] != 'kept-incumbent' and not last.get('incumbent_scores')
    assert spy.chrf == [99.0]  # the incumbent was never scored
    assert served_fields(home, client, spy) == {F.GLOSS, F.TRANS}


def test_a_model_that_translates_nothing_keeps_its_reason_at_the_next_pass(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home, translation='tspy', spy=Spy(nothing=True)).run()
    trainer(client, home, translation='tspy', spy=Spy(nothing=True)).run()
    u = status_of(client)['units'][F.TRANS]
    assert (u['state'], u['reason']) == ('failed', 'predicts-nothing')


# --- fix round: the split is the data's alone ---------------------------------------

def mixed_docs():
    """Six documents glossed and translated by a person, and eight whose
    glosses are a machine's but whose translations are a person's."""
    out = tdocs(6)
    for i in range(8):
        specs = [[WORDS[(i + k + j) % len(WORDS)] for j in range(3)] for k in range(2)]
        sentences = [[(s, p, 'machine') for s, p, _ in F.human_sentence(*w)] for w in specs]
        out.append(F.document(f'm{i}', sentences, translations=[(english(w), 'human') for w in specs]))
    return out


def split_after(tmp_path, name, config, translation):
    client = F.FakeClient(F.project(config, language='en'), mixed_docs())
    home = Home(tmp_path / name)
    trainer(client, home, translation=translation).run()
    sp = home.records.project_split(F.PID)
    return sp['unit'], sp['held_out_documents']


def test_the_split_is_the_same_with_and_without_the_translation_plugin(tmp_path):
    both = split_after(tmp_path, 'a', BOTH_ON, 'memory')
    gloss_only = split_after(tmp_path, 'b', BOTH_ON, None)
    # Fourteen documents have a checked sentence: by document, whatever trains.
    assert both == gloss_only and both[0] == 'document'


def test_the_split_is_the_same_with_a_field_switched_off(tmp_path):
    both = split_after(tmp_path, 'a', BOTH_ON, 'memory')
    gloss_off = split_after(tmp_path, 'b', {'igt': {'trainedModels': {'fields': {F.TRANS: True}}}}, 'memory')
    trans_off = split_after(tmp_path, 'c', {'igt': {'trainedModels': {'fields': {F.GLOSS: True}}}}, 'memory')
    assert both == gloss_off == trans_off


# --- fix round: a second translation field ------------------------------------------

def test_a_second_translation_field_deletes_nothing(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    active = home.records.active(F.PID, F.TRANS)
    folder = home.project_models_dir(F.PID) / F.TRANS
    assert folder.is_dir()
    two = F.project(BOTH_ON, language='en', second_translation=True)
    client.project['text_layers'] = two['text_layers']
    t = trainer(client, home)
    t.run()
    assert F.TRANS not in t.decisions.get(F.PID, {})
    assert folder.is_dir() and home.records.active(F.PID, F.TRANS) == active
    assert home.records.runs(F.PID, F.TRANS)
    assert served_fields(home, client) == {F.GLOSS}
    # One translation field again: it is served and trains as before.
    client.project['text_layers'] = F.project(BOTH_ON, language='en')['text_layers']
    assert served_fields(home, client) == {F.GLOSS, F.TRANS}


def test_a_request_stamps_the_language_and_writes_into_an_empty_span(tmp_path):
    host, spec, plugin = served(tmp_path)
    words = [('kedi', None, 'human'), ('su', None, 'human')]
    doc = F.document('q1', [words, words], translations=[('', 'human'), None])
    client = servicetest.FakeClient([doc], project=F.project(language='en'))
    host.client = client
    helper = servicetest.run(ChannelService(host, spec, plugin), dict(REQUEST))
    [result] = helper.results
    assert result['sentences_written'] == 2 and result['sentences_replaced'] == 0
    [creates] = client.payloads('spans.bulk_create')
    assert [c['tokens'] for c in creates] == [['q1-s1']]
    assert [i for i, _ in client.updates('spans')] == ['q1-s0-t']
    assert creates[0]['metadata']['provDetail']['language'] == 'en'


def test_a_request_is_refused_once_the_language_changed(tmp_path):
    host, spec, plugin = served(tmp_path)
    client = servicetest.FakeClient([request_doc()], project=F.project(language='fr'))
    host.client = client
    loaded = []
    real_load = plugin.load
    plugin.load = lambda path: loaded.append(path) or real_load(path)
    helper = servicetest.run(ChannelService(host, spec, plugin), dict(REQUEST))
    assert helper.results == [] and client.payloads('spans.bulk_create') == []
    # Refused before the model loads.
    assert loaded == []


# --- review round: the model's language, and the split from the data alone ----------

def test_the_model_block_names_the_language_its_model_was_trained_for(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    u = status_of(client)['units'][F.TRANS]
    assert u['language'] == u['model']['language'] == 'en'
    assert 'language' not in status_of(client)['units'][F.GLOSS]['model']
    # The field's language removed: the unit names none, the model still its own.
    set_language(client, None)
    trainer(client, home).run()
    u = status_of(client)['units'][F.TRANS]
    assert 'language' not in u and u['model']['language'] == 'en' and u['reason'] == 'no-language'
    # Another language: the model trained for it goes in, and says so.
    set_language(client, 'fr')
    trainer(client, home).run()
    u = status_of(client)['units'][F.TRANS]
    assert u['language'] == u['model']['language'] == 'fr'


def split_with(tmp_path, name, gloss, translation, language='en'):
    client = F.FakeClient(F.project(BOTH_ON, language=language), mixed_docs())
    home = Home(tmp_path / name)
    trainer(client, home, translation=translation, gloss=gloss).run()
    sp = home.records.project_split(F.PID)
    return sp['unit'], sp['held_out_documents']


def test_no_plugin_choice_or_language_changes_the_split(tmp_path):
    both = split_with(tmp_path, 'a', 'lookup', 'memory')
    assert both[0] == 'document'
    assert split_with(tmp_path, 'b', None, 'memory') == both
    assert split_with(tmp_path, 'c', 'lookup', None) == both
    assert split_with(tmp_path, 'd', 'lookup', 'memory', language=None) == both
    assert split_with(tmp_path, 'e', 'lookup', 'memory', language='tlh') == both



# --- the minimum is per task --------------------------------------------------------

def test_translation_has_a_minimum_of_its_own(tmp_path):
    settings.use(settings.DEFAULTS)
    assert (settings.DEFAULTS.minimum_sentences, settings.DEFAULTS.translation_minimum_sentences) == (10, 200)
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))  # 24 checked sentences each
    t = trainer(client, Home(tmp_path))
    t.run()
    assert t.decisions[F.PID][F.TRANS] == planner.Decision(planner.NOT_ENOUGH_DATA, planner.TOO_FEW_SENTENCES)
    units = status_of(client)['units']
    assert (units[F.TRANS]['minimumSentences'], units[F.TRANS]['nextTrainingSentences']) == (200, 200)
    assert (units[F.TRANS]['state'], units[F.TRANS]['reason']) == ('not-enough-data', 'too-few-sentences')
    # The gloss unit goes by its own minimum and trains.
    assert units[F.GLOSS]['minimumSentences'] == 10 and units[F.GLOSS]['state'] == 'ready'


def test_each_task_reads_its_own_minimum():
    small_translation_minimum(30)
    assert (planner.minimum_sentences('gloss'), planner.minimum_sentences('translation')) == (10, 30)
    # The growth thresholds never fall below the unit's own minimum.
    assert planner.next_training_at(5, 'gloss') == 10 and planner.next_training_at(5, 'translation') == 30
    assert planner.next_training_at(100, 'translation') == 120


def test_a_translation_model_stays_in_use_under_a_raised_minimum(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='en'), tdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    in_use = home.records.active(F.PID, F.TRANS).run_id
    settings.use(settings.DEFAULTS)
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.TRANS].reason == planner.TOO_FEW_SENTENCES
    u = status_of(client)['units'][F.TRANS]
    assert (u['state'], u['reason'], u['minimumSentences']) == ('ready', 'too-few-sentences', 200)
    assert u['model']['runId'] == in_use == home.records.active(F.PID, F.TRANS).run_id
    host = Host(None, home, Plugins(), sync_client=client, log=lambda m: None)
    assert {s.field_id for s in host.desired().values()} == {F.GLOSS, F.TRANS}
    # A gloss unit under its own raised minimum keeps its model the same way.
    settings.use(replace(settings.DEFAULTS, minimum_sentences=100))
    trainer(client, home).run()
    g = status_of(client)['units'][F.GLOSS]
    assert (g['state'], g['reason'], g['minimumSentences']) == ('ready', 'too-few-sentences', 100)


def test_a_field_sparse_in_the_test_documents_keeps_the_test_documents(tmp_path):
    """The gloss field and the translation field share the project's two
    test documents, though they hold only 10 of the translation field's
    checked sentences: it is scored on those 10, and no test document's
    translation is trained on."""
    small_translation_minimum(20)
    assert sorted(f'd{i}' for i in range(40) if hash_fraction(f'd{i}') < 0.1) == ['d0', 'd34']
    translated = {'d0': 5, 'd34': 5, **{f'd{i}': 10 for i in range(3, 40, 3)}}
    data = []
    for i in range(40):
        specs = [[WORDS[(i + k + j) % len(WORDS)] for j in range(3)] for k in range(10)]
        n = translated.get(f'd{i}', 0)
        data.append(F.document(f'd{i}', [F.human_sentence(*w) for w in specs],
                               translations=[(english(w), 'human') if k < n else None
                                             for k, w in enumerate(specs)]))
    client = F.FakeClient(F.project(BOTH_ON, language='en'), data)
    home = Home(tmp_path)
    trainer(client, home).run()
    [g] = home.records.runs(F.PID, F.GLOSS)
    [r] = home.records.runs(F.PID, F.TRANS)
    assert g['split']['unit'] == 'document' and g['split']['held_out_ids'] == ['d0', 'd34']
    assert r['split']['unit'] == 'document' and r['split']['held_out_ids'] == ['d0', 'd34']
    assert not any(s.startswith(('d0-', 'd34-')) for s in r['trained_on']['sentences'])
    assert sum(home.records.project_split(F.PID)['documents'][d]['heldOutSentences'][F.TRANS]
               for d in ('d0', 'd34')) == 10
    facts = home.records.project_split(F.PID)['documents']
    assert facts['d0']['side'] == facts['d34']['side'] == 'held-out'
    assert facts['d1']['side'] == 'train' and facts['d3']['side'] == 'train'
    st = status_of(client)
    assert st['split']['heldOutDocuments'] == ['d0', 'd34']
    assert 'heldOutBy' not in st['units'][F.TRANS]


def test_a_sentence_too_long_for_the_model_is_not_written_and_is_counted(tmp_path, monkeypatch):
    """MR-PLUGINS M4: a model's None is a sentence it cannot translate whole.
    Nothing is written for it, and the result counts it with a reason, which
    the editor shows as a sentence it could not translate."""
    from plaid_models.plugins import translation as tr
    monkeypatch.setattr(MemoryPlugin, 'predict',
                        lambda self, model, inputs: [None if words == ['kedi', 'su'] else 'x' for words, _ in inputs])
    client, helper, _spec = run_request(tmp_path, overwrite=False)
    [result] = helper.results
    assert result['sentences_written'] == 1
    assert {f['sentence_id']: (f['reason'], f['code']) for f in result['sentences_failed']} == {
        'q1-s0': (tr.TOO_LONG, 'too-long'), 'q1-s1': (tr.TOO_LONG, 'too-long')}
    [creates] = client.payloads('spans.bulk_create')
    assert [c['tokens'] for c in creates] == [['q1-s4']] and client.updates('spans') == []
    # Scored, it is a sentence the model did not translate.
    scores = tr.score([{'id': 'a', 'words': ['w'], 'translation': 'the dog'}], [None])
    assert scores['predicted_sentences'] == 0 and scores['sentences'][0]['prediction'] == ''


def test_training_leaves_out_and_counts_the_sentences_past_the_token_limits():
    """MR-PLUGINS M4: a sentence whose words and gloss line, or whose
    translation, pass the limits is left out of training and counted, never
    cut."""
    settings.use(replace(settings.DEFAULTS, nllb=replace(settings.DEFAULTS.nllb, max_source_tokens=8,
                                                         max_target_tokens=8)))

    def tokens(text):
        return len(text.split()) + 2  # a language code and the end, as NLLB's tokenizer adds

    short = {'id': 's', 'words': ['a', 'b'], 'glosses': 'A B', 'translation': 'one two'}
    # Its words fit, but with its gloss line they do not.
    glossed = {'id': 'g', 'words': ['a', 'b', 'c'], 'glosses': 'A B C', 'translation': 'one'}
    wordy = {'id': 't', 'words': ['a'], 'glosses': None, 'translation': 'one two three four five six seven'}
    kept, out = nllb.within_limits([short, glossed, wordy], tokens, tokens)
    assert [e['id'] for e in kept] == ['s'] and out == 2
    assert nllb.trained_counts(kept, [], out) == {'trainSentences': 1, 'calibrationSentences': 0,
                                                 'trainingPairs': 2, 'sentencesTooLong': 2}
    # Serving: a source past the limit is not translated, and an output
    # without its end-of-sentence token was cut.
    assert nllb.readable([3, 8, 9]) == [0, 1]
    assert nllb.ended([2, 256047, 15, 2, 1], 2) and not nllb.ended([2, 256047, 15, 16], 2)


def test_the_training_details_give_the_count_of_sentences_too_long(tmp_path):
    import json
    manifest = nllb.manifest_of(language='en', target='eng_Latn', base='x', gloss_field_id=None, best_epoch=1,
                                calibration_chrf=1.0, epochs=[], device='cpu',
                                trained={'trainSentences': 3, 'sentencesTooLong': 4})
    (tmp_path / nllb.MANIFEST).write_text(json.dumps(manifest), encoding='utf-8')
    assert NllbPlugin.trained_recipe(tmp_path) == [('model', 'trainSentences', 3), ('model', 'sentencesTooLong', 4)]


def test_translating_no_sentence_reads_no_tokenizer():
    """REV L-a: a calibration set emptied by the length limits is never
    handed to the tokenizer, which raises on an empty list."""
    assert NllbPlugin._translate(None, None, [], 'eng_Latn', 'cpu') == []


def test_the_same_language_written_another_way_trains_nothing(tmp_path):
    """MR-JOURNEY M2: a field's language ``eng`` is written ``en``. The next
    pass retrained with "Language changed" and put in whatever scored."""
    client = F.FakeClient(F.project(BOTH_ON, language='eng'), tdocs(12))
    home = Home(tmp_path)
    spy = NllbLanguages()
    assert pass_decision(client, home, spy) == planner.Decision(planner.TRAIN, planner.NO_MODEL)
    first = home.records.active(F.PID, F.TRANS).run_id
    set_language(client, 'en')
    assert pass_decision(client, home, spy) == planner.Decision(planner.SKIP, planner.UNCHANGED)
    assert home.records.active(F.PID, F.TRANS).run_id == first and len(spy.trained) == 1
    # The card reads the two as one language too (REV-FIX-SERVE L6).
    model = status_of(client)['units'][F.TRANS]['model']
    assert (model['language'], model['sameLanguage']) == ('eng', True)
    # Another language still trains again.
    set_language(client, 'fra')
    assert pass_decision(client, home, spy) == planner.Decision(planner.TRAIN, planner.LANGUAGE_CHANGED)


def test_a_retrain_for_more_data_after_the_language_was_respelled_is_compared(tmp_path):
    client = F.FakeClient(F.project(BOTH_ON, language='eng'), tdocs(12))
    home = Home(tmp_path)
    spy = NllbLanguages()
    pass_decision(client, home, spy)
    first = home.records.active(F.PID, F.TRANS).run_id
    set_language(client, 'en')
    client.docs.update({d['id']: d for d in tdocs(12, prefix='g')})
    spy.chrf = [10.0, 50.0]  # the candidate, then the model in use
    assert pass_decision(client, home, spy) == planner.Decision(planner.TRAIN, planner.GREW)
    last = home.records.last_run(F.PID, F.TRANS)
    assert (last['decision'], last['decision_reason']) == (planner.KEEP, planner.NOT_BETTER)
    assert home.records.active(F.PID, F.TRANS).run_id == first


def test_the_use_command_publishes_two_tags_of_one_language_as_one(tmp_path, monkeypatch):
    """REV-LEFT L3: after a command-line use, the card read a changed
    language until the next pass, the command having no plug-ins to ask."""
    from plaid_models import cli
    from plaid_models.access import EVERY
    client = F.FakeClient(F.project(BOTH_ON, language='eng'), tdocs(12))
    home = Home(tmp_path)
    spy = NllbLanguages()
    pass_decision(client, home, spy)
    first = home.records.active(F.PID, F.TRANS).run_id
    set_language(client, 'en')
    monkeypatch.setattr(cli, '_client', lambda url, token_file: client)
    monkeypatch.setattr(cli, '_reach', lambda client, say=True: EVERY)
    monkeypatch.setattr(cli, 'Plugins', lambda args=None: Plugins(made={'tspy': spy}))
    import plaid_models.serve as serve_mod
    # The model in use put in use again, which the command would refuse.
    monkeypatch.setattr(serve_mod, 'check_use', lambda *a, **k: None)
    cli.main(['use', '--url', 'http://x', '--token-file', '/t', '--home', str(tmp_path),
              '--project', F.PID, '--field', F.TRANS, '--run', first])
    model = status_of(client)['units'][F.TRANS]['model']
    assert (model['language'], model['sameLanguage']) == ('eng', True)
