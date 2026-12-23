"""The tag task and the CRF plug-in: its units (every word or morpheme field
but the gloss fields), its examples (the sentence-counts rule, blanks as
"no value"), a tiny training and prediction on a CPU, its scores and
baseline, the pass, the status, the report, and a served model's writes
into empty units only."""

import copy
import os

import pytest
from plaid_client import testing as servicetest

import igt_fake as F
from plaid_models.baseline import baseline_scores
from plaid_models.channels import channel_spec
from plaid_models.home import Home
from plaid_models.notices import FIRST_MODEL, notice
from plaid_models.plugins import FieldContext, Plugins
from plaid_models.plugins import tagging as tg
from plaid_models.plugins.crf import CrfPlugin
from plaid_models.project import MORPHEME_LEVEL, WORD_LEVEL, igt_shape
from plaid_models.reports import build_tag_report, report_page
from plaid_models.serve import ChannelService, Host
from plaid_models.tasks import GLOSS, TAG, TASKS, project_units
from plaid_models.trainer import Trainer

# The gate installs python-crfsuite and sets PLAID_MODELS_REQUIRE_LIVE, so a
# missing package fails there, where a skip would drop this whole file unseen.
if os.environ.get('PLAID_MODELS_REQUIRE_LIVE'):
    import pycrfsuite  # noqa: F401
else:
    pytest.importorskip('pycrfsuite')

POS = 'sl-pos'
#: A small language: each word's part of speech, ``None`` for a word with none.
LEXICON = {'the': 'DET', 'a': 'DET', 'cat': 'N', 'dog': 'N', 'house': 'N', 'sees': 'V', 'runs': 'V',
           'oh': None}
PATTERNS = [['the', 'cat', 'sees', 'a', 'dog'], ['oh', 'a', 'dog', 'runs'], ['the', 'house', 'sees', 'the', 'cat'],
            ['a', 'cat', 'runs', 'oh']]
POS_ON = {'igt': {'trainedModels': {'fields': {POS: True}}}}
GLOSS_ON = {'igt': {'trainedModels': {'fields': {F.GLOSS: True}}}}


def tag_project(config=None, **kw):
    """The fake project with a word field POS (Word scope, no Lexicon field)."""
    p = F.project(config or POS_ON, **kw)
    p['text_layers'][0]['token_layers'][1]['span_layers'].append(
        {'id': POS, 'name': 'POS', 'config': {'igt': {'scope': 'Word'}}})
    return p


def meta(prov):
    return {'machine': dict(F.MACHINE_META), 'verified': dict(F.VERIFIED_META),
            'contributed': dict(F.CONTRIBUTED_META)}.get(prov, {})


def tag_doc(doc_id, sentences, version=1, prov='human', morph_values=False):
    """A document of ``sentences`` (lists of words), each word one morpheme
    a person glossed with the word in capitals, and its POS from LEXICON on
    the word (on the morpheme's Morph note too with ``morph_values``). A
    word may be ``(word, value, prov)`` to say its own value."""
    plain = [[w if isinstance(w, tuple) else (w, LEXICON.get(w), prov) for w in s] for s in sentences]
    doc = F.document(doc_id, [[(w, [(w, w.upper())], 'human') for w, _v, _p in s] for s in plain], version=version)
    layers = doc['text_layers'][0]['token_layers']
    word_spans, morph_spans = [], []
    for si, s in enumerate(plain):
        for wi, (_w, value, p) in enumerate(s):
            wid = f'{doc_id}-w{si}-{wi}'
            if value is not None:
                word_spans.append({'id': f'{wid}-pos', 'tokens': [wid], 'value': value, 'metadata': meta(p)})
                if morph_values:
                    morph_spans.append({'id': f'{wid}-m0-note', 'tokens': [f'{wid}-m0'], 'value': value,
                                        'metadata': meta(p)})
    layers[1]['span_layers'] = [{'id': POS, 'name': 'POS', 'config': {'igt': {'scope': 'Word'}},
                                 'spans': word_spans}]
    layers[2]['span_layers'][1]['spans'] = morph_spans
    return doc


def tdocs(n=12, per=2, morph_values=False):
    return [tag_doc(f'd{i}', [PATTERNS[(i + k) % len(PATTERNS)] for k in range(per)], morph_values=morph_values)
            for i in range(n)]


def ctx_for(project, field_id):
    return FieldContext(None, project, igt_shape(project), field_id, 'x', None, {})


def trainer(client, home, tag='crf', gloss='lookup'):
    return Trainer(client, home, Plugins(), gloss, tag_plugin=tag, log=lambda m: None)


def status_of(client):
    return client.project['config']['igt']['trainedModelsStatus']


def published_units(client):
    """The units the last status published, none where it published none."""
    return (client.project['config'].get('igt', {}).get('trainedModelsStatus') or {}).get('units') or {}


# --- units ----------------------------------------------------------------------

def test_every_word_and_morpheme_field_is_a_tag_unit_but_the_gloss_fields():
    shape = igt_shape(tag_project(second_gloss=True))
    units = project_units(shape, (TAG,))
    assert [(u.id, u.level) for u in units] == [(POS, WORD_LEVEL), (F.NOTE, MORPHEME_LEVEL)]
    assert all(u.task == TAG for u in units)
    # Not asked for, no tag unit: the other tasks' units are as they were.
    assert [u.task for u in project_units(shape, (GLOSS,))] == [GLOSS, GLOSS]


def test_the_gloss_field_is_found_by_its_role_never_by_its_name():
    # A gloss field named POS is still the gloss field, and a morpheme field named Gloss with no
    # Lexicon field is a tag field.
    p = tag_project(gloss_name='POS')
    p['text_layers'][0]['token_layers'][2]['span_layers'][1]['name'] = 'Gloss'
    units = project_units(igt_shape(p), (TAG,))
    assert [u.id for u in units] == [POS, F.NOTE] and F.GLOSS not in [u.id for u in units]


# --- examples ---------------------------------------------------------------------

def test_a_sentence_counts_when_a_person_gave_one_value_and_its_blanks_are_no_value():
    p = tag_project()
    doc = tag_doc('d', [
        ['oh', 'oh'],                                         # no value at all: not counted
        [('the', 'DET', 'human'), ('cat', None, 'human')],    # one value: counted, the blank is ''
        [('a', 'DET', 'verified'), ('dog', 'N', 'human')],     # verified counts
        [('a', 'DET', 'human'), ('dog', 'N', 'machine')],      # a machine value nobody checked: not counted
        [('a', 'DET', 'contributed')],                        # a contribution nobody checked: not counted
    ])
    got = tg.tag_examples(doc, ctx_for(p, POS))
    assert [e['id'] for e in got] == ['d-s1', 'd-s2']
    assert [(u['form'], u['value']) for u in got[0]['units']] == [('the', 'DET'), ('cat', '')]
    assert got[0]['position'] == 2 and got[0]['units'][0]['gloss'] is None


def test_a_morpheme_field_has_one_unit_per_stored_morpheme_with_its_gloss():
    p = tag_project()
    doc = tag_doc('d', [['the', 'cat']], morph_values=True)
    # A word nobody segmented has no stored morpheme, so no unit.
    doc['text_layers'][0]['token_layers'][2]['tokens'].pop()
    [e] = tg.tag_examples(doc, ctx_for(p, F.NOTE))
    assert [(u['form'], u['gloss'], u['value']) for u in e['units']] == [('the', 'THE', 'DET')]


def test_features_are_few_and_fixed():
    units = [{'form': 'The', 'gloss': None, 'type': None}, {'form': 'cats', 'gloss': 'cat', 'type': 'root'}]
    first, second = tg.features(units)
    assert first == ['bias', 'form=the', 'prefix1=t', 'prefix2=th', 'prefix3=the', 'suffix1=e', 'suffix2=he',
                     'suffix3=the', 'capitalised', 'start', 'after=cats']
    assert second == ['bias', 'form=cats', 'prefix1=c', 'prefix2=ca', 'prefix3=cat', 'suffix1=s', 'suffix2=ts',
                      'suffix3=ats', 'before=the', 'end', 'gloss=cat', 'type=root']


# --- training, scores and the baseline --------------------------------------------

def examples(sentences):
    return [{'id': f's{i}', 'units': [{'form': w, 'gloss': None, 'type': None, 'value': LEXICON.get(w) or ''}
                                       for w in s]} for i, s in enumerate(sentences)]


def test_a_tiny_crf_trains_and_tags_on_a_cpu(tmp_path):
    plugin = CrfPlugin()
    train = examples(PATTERNS * 3)
    artifact = plugin.train(train, tmp_path / 'work', None, lambda m: None)
    scores = plugin.score(artifact, examples([['a', 'house', 'runs', 'oh']]), lambda m: None)
    rows = scores.pop('sentences')
    # "oh" is blank and left blank: it counts not at all.
    assert scores == {'word_accuracy': 1.0, 'words': 3, 'correct': 3, 'predicted_words': 3, 'test_units': 4}
    assert rows[0]['words'][3] == {'form': 'oh', 'expected': '', 'predicted': '', 'correct': True,
                                   'counted': False}
    model = plugin.load(artifact)
    assert plugin.predict(model, [[{'form': 'the'}, {'form': 'dog'}]]) == [['DET', 'N']]
    assert dict((g, k) for g, k, _ in plugin.recipe(train)) and ('model', 'c1', 0.1) in plugin.recipe(train)


def valued(n_sentences, values_at):
    """``n_sentences`` sentences of ten units, unit ``values_at`` of each holding the value V."""
    return [{'id': f's{i}', 'units': [{'form': f'w{i}-{k}', 'gloss': None, 'type': None,
                                       'value': 'V' if k == values_at else ''} for k in range(10)]}
            for i in range(n_sentences)]


def test_a_score_counts_only_units_with_a_correct_or_proposed_value():
    held = valued(10, 0)  # 100 units, 10 with a value
    nothing = tg.score(held, [[''] * 10 for _ in held])
    nothing.pop('sentences')
    assert nothing == {'word_accuracy': 0.0, 'words': 10, 'correct': 0, 'predicted_words': 0, 'test_units': 100}
    # All ten right, and five blanks wrongly given a value.
    answers = [['V'] + (['X'] if i < 5 else ['']) + [''] * 8 for i in range(10)]
    some = tg.score(held, answers)
    rows = some.pop('sentences')
    assert some == {'word_accuracy': 10 / 15, 'words': 15, 'correct': 10, 'predicted_words': 15, 'test_units': 100}
    # The test set is 100 words big, whatever the score counts.
    said = notice(FIRST_MODEL, project_id=F.PID, task=TAG, unit_id=POS, field='POS', run_id='r1', scores=some,
                  level=WORD_LEVEL)
    assert said['body'] == 'Score: 67%. Tested on 100 words.' and said['data']['testCount'] == 100
    # A blank left blank is kept in its sentence's row, marked not counted, and never wrong.
    assert rows[0]['words'][2] == {'form': 'w0-2', 'expected': '', 'predicted': '', 'correct': True,
                                   'counted': False}
    report = build_tag_report('r1', rows, {}, {})
    assert (report['heldOutWords'], report['heldOutCorrectWords']) == (15, 10)
    assert report['mixUps'] == [{'expected': '', 'predicted': 'X', 'count': 5}]


def test_the_baseline_is_scored_on_its_own_answers_with_its_own_total():
    train = examples([['the', 'cat', 'oh'], ['the', 'dog']])
    held = examples([['the', 'zzz', 'oh']])
    scores = tg.score(held, [['DET', 'N', 'N']])
    rows = scores.pop('sentences')
    # The model gives all three a value: three counted, one right.
    assert scores == {'word_accuracy': 1 / 3, 'words': 3, 'correct': 1, 'predicted_words': 3, 'test_units': 3}
    base = baseline_scores('crf', train, held, rows)
    # the: DET, right. zzz: unseen, unanswered, and blank left blank. oh: seen blank, blank left blank.
    # So the baseline counts one unit where the model counts three. zzz counts for the model (it said N),
    # so it is the third figure's one unit, which the model got wrong.
    assert base == {'baseline_correct': 1, 'baseline_words': 1, 'baseline_unanswered': 1,
                    'correct_on_baseline_unanswered': 0}


def test_a_form_the_baseline_knows_as_blank_is_answered_and_not_in_the_third_figure():
    train = examples([['the', 'cat', 'oh'], ['a', 'dog', 'oh']])
    held = [{'id': 'h', 'units': [{'form': 'oh', 'gloss': None, 'type': None, 'value': 'X'},
                                  {'form': 'zzz', 'gloss': None, 'type': None, 'value': 'N'}]}]
    scores = tg.score(held, [['X', 'N']])
    rows = scores.pop('sentences')
    base = baseline_scores('crf', train, held, rows)
    # oh: the baseline says "no value", an answer, and wrong. zzz: unanswered, so wrong too.
    assert (base['baseline_correct'], base['baseline_words']) == (0, 2)
    # Only zzz is in the third figure, and the model got it right.
    assert (base['baseline_unanswered'], base['correct_on_baseline_unanswered']) == (1, 1)


def test_no_counted_unit_is_no_figure():
    held = valued(2, None)
    scores = tg.score(held, [[''] * 10 for _ in held])
    rows = scores.pop('sentences')
    assert scores == {'word_accuracy': None, 'words': 0, 'correct': 0, 'predicted_words': 0, 'test_units': 20}
    base = baseline_scores('crf', examples([['oh']]), held, rows)
    assert base == {'baseline_correct': 0, 'baseline_words': 0, 'baseline_unanswered': 0,
                    'correct_on_baseline_unanswered': 0}


# --- the pass, the status and the report ------------------------------------------

def test_a_pass_trains_a_field_switched_on_and_publishes_its_status(tmp_path):
    client = F.FakeClient(tag_project(), tdocs())
    home = Home(tmp_path)
    trainer(client, home).run()
    units = status_of(client)['units']
    assert {uid: u['task'] for uid, u in units.items()} == {F.GLOSS: GLOSS, POS: TAG, F.NOTE: TAG}
    unit = units[POS]
    assert unit['level'] == WORD_LEVEL and units[F.NOTE]['level'] == MORPHEME_LEVEL
    assert units[F.NOTE]['state'] == 'off' and 'level' not in units[F.GLOSS]
    assert unit['state'] == 'ready' and 'mainScore' not in unit
    model = unit['model']
    assert model['plugin'] == 'crf' and model['serviceId'] == f'trained-{POS}'
    assert model['wordAccuracy'] == 1.0 and model['heldOutCorrectWords'] == model['heldOutWords'] > 0
    assert {'baselineCorrectWords', 'baselineWords', 'baselineUnansweredWords'} <= set(model)
    assert model['baselineCorrectWords'] <= model['baselineWords']
    assert unit['about']['name'] == 'CRF tagger'
    run = home.records.run(home.records.active(F.PID, POS).run_id)
    page = report_page(__import__('json').loads(home.report_path(F.PID, POS, run['id']).read_text()))
    assert page['task'] == TAG and page['heldOutWords'] == model['heldOutWords']


def test_without_a_tag_plugin_no_tag_unit_is_read_or_shown(tmp_path):
    client = F.FakeClient(tag_project(), tdocs())
    home = Home(tmp_path)
    trainer(client, home, tag=None).run()
    assert set(status_of(client)['units']) == {F.GLOSS}
    assert home.records.runs(F.PID, POS) == []


def test_tagging_moves_no_other_units_test_set(tmp_path):
    # Documents with values and no checked gloss would decide another split if they took part.
    docs = tdocs() + [tag_doc(f'x{i}', [PATTERNS[0]]) for i in range(10)]
    for d in docs[12:]:
        d['text_layers'][0]['token_layers'][2]['span_layers'][0]['spans'] = []
    on = {'igt': {'trainedModels': {'fields': {POS: True, F.GLOSS: True}}}}
    splits = []
    for tag, folder in ((None, 'a'), ('crf', 'b')):
        client = F.FakeClient(tag_project(on), copy.deepcopy(docs))
        home = Home(tmp_path / folder)
        trainer(client, home, tag=tag).run()
        run = home.records.run(home.records.active(F.PID, F.GLOSS).run_id)
        splits.append((status_of(client)['split'], run['split']))
    assert splits[0] == splits[1]


def test_a_field_that_became_a_gloss_field_loses_its_tag_models(tmp_path):
    client = F.FakeClient(tag_project({'igt': {'trainedModels': {'fields': {F.NOTE: True}}}}),
                          tdocs(morph_values=True))
    home = Home(tmp_path)
    trainer(client, home).run()
    assert home.records.active(F.PID, F.NOTE)
    # Morph note's Lexicon field now holds the gloss role: the CRF's models are for a field it no longer is.
    client.project['text_layers'][0]['token_layers'][2]['span_layers'][1]['config']['igt']['lexiconField'] = 'gloss'
    trainer(client, home, gloss=None).run()
    assert home.records.active(F.PID, F.NOTE) is None
    assert all(r['closed_at'] for r in home.records.runs(F.PID, F.NOTE))


def test_the_tag_report_is_the_gloss_shape_with_values():
    rows = [{'id': 's1', 'words': [{'form': 'the', 'expected': 'DET', 'predicted': 'DET', 'correct': True},
                                   {'form': 'oh', 'expected': '', 'predicted': 'N', 'correct': False}]},
            {'id': 's2', 'words': [{'form': 'a', 'expected': 'DET', 'predicted': 'DET', 'correct': True}]}]
    report = build_tag_report('r1', rows, {'s1': 'd1', 's2': 'd1'}, {'s1': 3})
    assert report['task'] == TAG and (report['heldOutWords'], report['heldOutCorrectWords']) == (3, 2)
    assert report['mixUps'] == [{'expected': '', 'predicted': 'N', 'count': 1}]
    page = report_page(report)
    assert page['task'] == TAG and page['wrongSentences'] == 1 and page['total'] == 1
    assert page['sentences'][0]['position'] == 3
    assert report_page(report, wrong_only=False)['total'] == 2


def test_a_tag_notice_counts_its_words_or_morphemes():
    args = notice(FIRST_MODEL, project_id=F.PID, task=TAG, unit_id=POS, field='POS', run_id='r1',
                  scores={'word_accuracy': 0.9, 'words': 15, 'test_units': 40}, test_sentences=8,
                  level=WORD_LEVEL)
    assert args['title'] == 'The first tagging model for POS is in use'
    assert args['data']['metric'] == 'wordAccuracy' and args['data']['testCount'] == 40
    assert args['body'] == 'Score: 90%. Tested on 40 words.'
    morphemes = notice(FIRST_MODEL, project_id=F.PID, task=TAG, unit_id=F.NOTE, field='Morph note', run_id='r1',
                       scores={'word_accuracy': 0.9, 'words': 1, 'test_units': 1}, level=MORPHEME_LEVEL)
    assert morphemes['body'] == 'Score: 90%. Tested on 1 morpheme.'
    assert TASKS[TAG].metric == 'word_accuracy'


# --- serving ----------------------------------------------------------------------

def served(tmp_path):
    client = F.FakeClient(tag_project(), tdocs())
    home = Home(tmp_path)
    trainer(client, home).run()
    host = Host(None, home, Plugins(), log=lambda m: None, tagging=True)
    run = home.records.run(home.records.active(F.PID, POS).run_id)
    plugin = host.plugins.get('crf')
    spec = channel_spec(run, igt_shape(tag_project()).tag_field(POS), plugin)
    return host, spec, plugin, home


#: What the Auto-analyze dialog's Tag step sends: the declared defaults (none)
#: and the identifiers, as the client hands them to a service.
TAG_STEP = {'document_id': 'q1', 'project_id': F.PID, 'word_token_layer_id': F.WORD,
            'morpheme_token_layer_id': F.MORPH, 'sentence_token_layer_id': F.SENT}


def test_the_channel_is_a_tag_service_naming_its_field(tmp_path):
    host, spec, _plugin, home = served(tmp_path)
    extras = spec.extras
    assert extras['tasks'] == ['tag'] and extras['writes'] == ['field'] and 'needs' not in extras
    assert extras['field'] == {'scope': 'Word', 'name': 'POS', 'id': POS}
    assert extras['parameters'] == [] and 'prefer_when_no_default' not in extras
    assert spec.service_name == 'CRF tagger (POS, words, trained on this project)'
    assert 'tags' in extras['summary'] and 'words correctly' in extras['summary']
    # The server offers it while the field is on.
    client = F.FakeClient(tag_project(), [])
    host.sync_client = client
    assert [s.field_id for s in host.desired().values()] == [POS]


def test_a_morpheme_fields_tagger_needs_the_morphemes_and_follows_a_rename():
    p = tag_project()
    p['text_layers'][0]['token_layers'][2]['span_layers'][1]['name'] = 'Morph class'
    run = {'id': 'r1', 'project_id': F.PID, 'finished_at': '2026-12-13T00:00:00Z', 'scores': {}}
    extras = channel_spec(run, igt_shape(p).tag_field(F.NOTE), CrfPlugin()).extras
    assert extras['field'] == {'scope': 'Morpheme', 'name': 'Morph class', 'id': F.NOTE}
    assert extras['needs'] == ['morphemes'] and extras['writes'] == ['field'] and extras['tasks'] == ['tag']


def test_a_word_field_and_a_morpheme_field_of_one_name_get_taggers_named_apart():
    p = tag_project()
    p['text_layers'][0]['token_layers'][2]['span_layers'][1]['name'] = 'POS'
    run = {'id': 'r1', 'project_id': F.PID, 'finished_at': '2026-12-13T00:00:00Z', 'scores': {}}
    words = channel_spec(run, igt_shape(p).tag_field(POS), CrfPlugin())
    morphemes = channel_spec(run, igt_shape(p).tag_field(F.NOTE), CrfPlugin())
    assert words.service_name == 'CRF tagger (POS, words, trained on this project)'
    assert morphemes.service_name == 'CRF tagger (POS, morphemes, trained on this project)'
    assert morphemes.description == 'Proposes values for POS on each morpheme, learned from this project'


def test_a_request_writes_only_into_units_with_no_value(tmp_path):
    host, spec, plugin, _home = served(tmp_path)
    doc = tag_doc('q1', [[('oh', None, 'human'), ('the', None, 'human'), ('cat', 'X', 'human'),
                          ('sees', None, 'human'), ('the', None, 'human'), ('dog', None, 'human')]])
    spans = doc['text_layers'][0]['token_layers'][1]['span_layers'][0]['spans']
    # An empty span on "sees" is written into, never doubled.
    spans.append({'id': 'q1-empty', 'tokens': ['q1-w0-3'], 'value': '', 'metadata': {'prov': 'human'}})
    client = servicetest.FakeClient([doc], project=tag_project(),
                                    vocabularies={F.VOCAB: {'id': F.VOCAB, 'items': [], 'project': F.PID}})
    host.client = client
    helper = servicetest.run(ChannelService(host, spec, plugin), dict(TAG_STEP))
    assert helper.errors == []
    [result] = helper.results
    assert result['values_written'] == 4 and result['sentences_failed'] == []
    assert result['skipped'] == {'filled': 1, 'no_value': 1}
    [creates] = client.payloads('spans.bulk_create')
    assert sorted((c['tokens'][0], c['value']) for c in creates) == [
        ('q1-w0-1', 'DET'), ('q1-w0-4', 'DET'), ('q1-w0-5', 'N')]
    stamp = creates[0]['metadata']
    assert stamp['prov'] == 'inferred' and stamp['provSource'] == f'service:{spec.service_id}'
    assert stamp['provDetail']['value'] == creates[0]['value']
    assert [i for i, _ in client.updates('spans')] == ['q1-empty']


def test_a_request_is_refused_once_the_field_is_no_tag_field(tmp_path):
    host, spec, plugin, _home = served(tmp_path)
    project = tag_project()
    project['text_layers'][0]['token_layers'][1]['span_layers'] = []
    client = servicetest.FakeClient([tag_doc('q1', [['the']])], project=project)
    host.client = client
    helper = servicetest.run(ChannelService(host, spec, plugin), dict(TAG_STEP))
    assert helper.results == [] and client.payloads('spans.bulk_create') == []
    assert helper.errors == ['The field this model was trained for is no longer a word or morpheme field of '
                             'this project.']


def serve_one(tmp_path, doc):
    host, spec, plugin, _home = served(tmp_path)
    client = servicetest.FakeClient([doc], project=tag_project(),
                                    vocabularies={F.VOCAB: {'id': F.VOCAB, 'items': [], 'project': F.PID}})
    host.client = client
    helper = servicetest.run(ChannelService(host, spec, plugin), dict(TAG_STEP))
    assert helper.errors == []
    return client, helper.results[0]


def test_a_value_another_machine_proposed_or_a_person_verified_is_left_alone(tmp_path):
    doc = tag_doc('q1', [[('the', 'X', 'machine'), ('cat', 'Y', 'verified'), ('the', None, 'human')]])
    client, result = serve_one(tmp_path, doc)
    assert result['values_written'] == 1 and result['skipped']['filled'] == 2
    [creates] = client.payloads('spans.bulk_create')
    assert [c['tokens'] for c in creates] == [['q1-w0-2']]
    assert client.updates('spans') == []


def test_a_whitespace_value_is_blank_and_its_span_is_written_into(tmp_path):
    doc = tag_doc('q1', [[('the', None, 'human'), ('cat', 'N', 'human')]])
    spans = doc['text_layers'][0]['token_layers'][1]['span_layers'][0]['spans']
    spans.append({'id': 'q1-blank', 'tokens': ['q1-w0-0'], 'value': '  ', 'metadata': {'prov': 'human'}})
    client, result = serve_one(tmp_path, doc)
    assert result['values_written'] == 1
    assert client.payloads('spans.bulk_create') == []
    assert [i for i, _ in client.updates('spans')] == ['q1-blank']


def test_train_now_passes_the_tag_plugin_on():
    from plaid_models.cli import parser, train_argv
    args = parser().parse_args(['serve', '--url', 'http://x', '--token-file', 't', '--tag-plugin', 'crf'])
    argv = train_argv(args, F.PID)
    assert argv[argv.index('--tag-plugin') + 1] == 'crf'


def test_a_project_tagged_and_not_glossed_splits_its_tag_field_by_sentence(tmp_path):
    # No document has a checked gloss: none decides the unit, so by sentence.
    docs = tdocs(per=24)
    for d in docs:
        d['text_layers'][0]['token_layers'][2]['span_layers'][0]['spans'] = []
    client = F.FakeClient(tag_project(), docs)
    home = Home(tmp_path)
    trainer(client, home).run()
    run = home.records.run(home.records.active(F.PID, POS).run_id)
    assert run['split']['unit'] == 'sentence'


def test_a_document_only_the_tag_field_has_gives_it_no_split_of_its_own(tmp_path):
    """The review's input: nine glossed documents, none held out by the
    hash, and a tenth that only the tag field has, held out by the hash.
    Both fields are split by sentence, and no sentence is a test sentence
    for one and a training sentence for the other."""
    from plaid_models.split import hash_fraction
    names = [f'd{i}' for i in range(200)]
    glossed = [n for n in names if hash_fraction(n) >= 0.1][:9]
    tag_only = next(n for n in names if hash_fraction(n) < 0.1)
    docs = [tag_doc(n, [PATTERNS[(i + k) % len(PATTERNS)] for k in range(5)]) for i, n in enumerate(glossed)]
    only = tag_doc(tag_only, [PATTERNS[k % len(PATTERNS)] for k in range(5)])
    only['text_layers'][0]['token_layers'][2]['span_layers'][0]['spans'] = []
    on = {'igt': {'trainedModels': {'fields': {POS: True, F.GLOSS: True}}}}
    client = F.FakeClient(tag_project(on), docs + [only])
    home = Home(tmp_path)
    trainer(client, home).run()
    g = home.records.last_run(F.PID, F.GLOSS)
    t = home.records.last_run(F.PID, POS)
    assert g['split']['unit'] == t['split']['unit'] == 'sentence'
    g_held, t_held = set(g['split']['held_out_ids']), set(t['split']['held_out_ids'])
    assert g_held
    gloss_sentences = g_held | set(g['trained_on']['sentences'])
    assert t_held & gloss_sentences == g_held
    assert not g_held & set(t['trained_on']['sentences'])
    facts = home.records.project_split(F.PID)['documents']
    assert facts[tag_only]['side'] == 'sentence'


# --- inert without tagging, cheap when off, safe when broken ------------------------

def test_a_gloss_field_that_lost_its_role_is_closed_on_a_server_with_no_tag_plugin(tmp_path):
    # A home with records: Gloss trained, then switched off, then its Lexicon field lost the gloss role.
    client = F.FakeClient(tag_project(GLOSS_ON), tdocs())
    home = Home(tmp_path)
    trainer(client, home, tag=None).run()
    assert home.records.active(F.PID, F.GLOSS)
    client.project['config']['igt']['trainedModels'] = {'fields': {}}
    trainer(client, home, tag=None).run()
    assert F.GLOSS in home.records.field_ids(F.PID)
    del client.project['text_layers'][0]['token_layers'][2]['span_layers'][0]['config']['igt']['lexiconField']
    trainer(client, home, tag=None).run()
    assert F.GLOSS not in home.records.field_ids(F.PID)
    assert all(r['closed_at'] for r in home.records.runs(F.PID, F.GLOSS))
    assert not any(u['task'] == TAG for u in published_units(client).values())


def test_a_field_with_no_runs_that_lost_the_gloss_role_publishes_no_tag_unit(tmp_path):
    client = F.FakeClient(tag_project({}), tdocs())
    home = Home(tmp_path)
    trainer(client, home, tag=None).run()
    assert F.GLOSS in home.records.field_ids(F.PID)
    del client.project['text_layers'][0]['token_layers'][2]['span_layers'][0]['config']['igt']['lexiconField']
    trainer(client, home, tag=None).run()
    assert F.GLOSS not in home.records.field_ids(F.PID)
    assert not any(u['task'] == TAG for u in published_units(client).values())


def test_a_tag_field_switched_off_reads_no_examples(tmp_path, monkeypatch):
    read = []
    real = tg.tag_examples
    monkeypatch.setattr(CrfPlugin, 'examples', lambda self, doc, ctx: read.append(ctx.field_id) or real(doc, ctx))
    client = F.FakeClient(tag_project(), tdocs())
    trainer(client, Home(tmp_path)).run()
    assert read and set(read) == {POS}


def test_a_tag_field_whose_examples_fail_stops_neither_the_pass_nor_another_task(tmp_path, monkeypatch):
    def broken(self, doc, ctx):
        raise KeyError('broken')
    monkeypatch.setattr(CrfPlugin, 'examples', broken)
    client = F.FakeClient(tag_project({'igt': {'trainedModels': {'fields': {POS: True, F.GLOSS: True}}}}), tdocs())
    home = Home(tmp_path)
    trainer(client, home).run()
    assert home.records.active(F.PID, F.GLOSS) and home.records.active(F.PID, POS) is None
    # Nothing failed is kept: the next pass reads the documents again.
    monkeypatch.undo()
    trainer(client, home).run()
    assert home.records.active(F.PID, POS)


def test_a_document_with_only_tag_values_has_its_side(tmp_path):
    docs = tdocs(per=24)
    for d in docs:
        d['text_layers'][0]['token_layers'][2]['span_layers'][0]['spans'] = []
    client = F.FakeClient(tag_project(), docs)
    home = Home(tmp_path)
    trainer(client, home).run()
    split = home.records.project_split(F.PID)
    sides = {d: f['side'] for d, f in split['documents'].items()}
    assert set(sides) == {d['id'] for d in docs}
    # No document decides the unit: by sentence, and none held out whole.
    assert set(sides.values()) == {'sentence'}
    assert split['held_out_documents'] == []


def test_tag_only_documents_split_by_document_are_on_the_train_side(tmp_path):
    # Twelve documents with a checked gloss, enough to split by document, and
    # twelve more with tag values alone, which take no part in the split.
    glossed = tdocs(per=24)
    tagged = [tag_doc(f'x{i}', [PATTERNS[(i + k) % len(PATTERNS)] for k in range(24)]) for i in range(12)]
    for d in tagged:
        d['text_layers'][0]['token_layers'][2]['span_layers'][0]['spans'] = []
    on = {'igt': {'trainedModels': {'fields': {POS: True, F.GLOSS: True}}}}
    lists = []
    for tag, folder in ((None, 'a'), ('crf', 'b')):
        client = F.FakeClient(tag_project(on), copy.deepcopy(glossed + tagged))
        home = Home(tmp_path / folder)
        trainer(client, home, tag=tag).run()
        split = home.records.project_split(F.PID)
        lists.append((split['held_out_documents'], status_of(client)['split']))
        if tag:
            run = home.records.run(home.records.active(F.PID, POS).run_id)
            assert run['split']['unit'] == 'document'
            sides = {d: f['side'] for d, f in split['documents'].items()}
            assert {d['id'] for d in tagged} <= set(sides)
            assert {sides[d['id']] for d in tagged} == {'train'}
            assert not {d['id'] for d in tagged} & set(split['held_out_documents'])
            assert not {d['id'] for d in tagged} & set(run['split']['held_out_ids'])
    assert lists[0] == lists[1]


def test_always_test_on_a_tag_only_document_holds_all_its_sentences_out(tmp_path):
    """A maintainer's override holds on a document only the tag field has
    values in, by document and by sentence, and in a project with only tag
    values, though that document takes no part in the unit."""
    on = {'igt': {'trainedModels': {'fields': {POS: True, F.GLOSS: True}}}}
    glossed = tdocs(per=24)
    tagged = [tag_doc(f'x{i}', [PATTERNS[(i + k) % len(PATTERNS)] for k in range(24)]) for i in range(3)]
    for d in tagged:
        d['text_layers'][0]['token_layers'][2]['span_layers'][0]['spans'] = []
    x0 = {f'x0-s{k}' for k in range(24)}
    cases = (('document', glossed + tagged), ('sentence', glossed[:3] + tagged), ('sentence', tagged))
    for i, (unit, docs) in enumerate(cases):
        config = {'igt': {**on['igt'], 'trainedModelsSplit': {'x0': 'held-out'}}}
        client = F.FakeClient(tag_project(config), copy.deepcopy(docs))
        home = Home(tmp_path / str(i))
        trainer(client, home).run()
        run = home.records.last_run(F.PID, POS)
        assert run['split']['unit'] == unit
        sentences = {e for e in run['trained_on']['sentences']}
        assert not x0 & sentences
        if unit == 'document':
            assert 'x0' in run['split']['held_out_ids']
        else:
            assert x0 <= set(run['split']['held_out_ids'])
        facts = home.records.project_split(F.PID)['documents']
        assert facts['x0']['side'] == 'held-out' and facts['x1']['side'] == ('train' if unit == 'document'
                                                                                else 'sentence')
