"""The speech-to-text task: its unit (the time-alignment layer), its
examples and their normalisation, the shared split, the per-task minimum,
keep-the-better on character error rate (lower is better), a model that
transcribes nothing, the status and the report, the per-layer switch, the
channel, and a served model's write contract. All with the length plug-in
or a stub, on a CPU, with no audio decoded."""

from dataclasses import replace

import pytest
from plaid_client import testing as servicetest

import igt_fake as F
from plaid_models import cli, planner, settings
from plaid_models.channels import channel_spec
from plaid_models.home import Home
from plaid_models.plugins import FieldContext, Plugins, RequestContext
from plaid_models.plugins import speech as sp
from plaid_models.plugins.length import LengthPlugin
from plaid_models.project import Field, igt_shape
from plaid_models.serve import ChannelService, Host
from plaid_models.split import hash_fraction
from plaid_models.tasks import GLOSS, SPEECH, TRANSLATION, project_units
from plaid_models.trainer import Trainer

SPEECH_ON = {'igt': {'trainedModels': {'fields': {F.ALIGN: True}}}}
ALL_ON = {'igt': {'trainedModels': {'fields': {F.GLOSS: True, F.ALIGN: True}}}}
TEXTS = ['ev', 'geliyor', 'kedi uyuyor', 'su', 'baktı ona', 'çok güzel bir gün']


@pytest.fixture(autouse=True)
def speech_minimum():
    """These tests' projects are small: a speech-to-text unit trains on 10
    checked segments here, unless a test says otherwise."""
    settings.use(replace(settings.DEFAULTS, speech_minimum_segments=10))


def segments(i, prov='human', per=4):
    """``per`` segments, each as long in seconds as its text is in characters / 4."""
    out, t = [], 0.0
    for k in range(per):
        text = TEXTS[(i + k) % len(TEXTS)]
        out.append((text, t, t + len(text) / 4, prov))
        t += len(text) / 4 + 0.5
    return out


def sdocs(n, prefix='d', prov='human', version=1, media=True, per=4):
    return [F.speech_document(f'{prefix}{i}', segments(i, prov, per), version=version, media=media)
            for i in range(n)]


class Spy(LengthPlugin):
    """The length plug-in, scoring as a test says, or transcribing nothing."""
    name = 'sspy'

    def __init__(self, cer=(), nothing=False):
        self.cer = list(cer)
        self.cer_ignoring_case = []
        self.nothing = nothing
        self.trained = []

    def train(self, examples, workdir, ctx, log):
        self.trained.append([e['id'] for e in examples])
        return super().train(examples, workdir, ctx, log)

    def predict(self, model, clips):
        if self.nothing:
            return ['' for _ in clips]
        return super().predict(model, clips)

    def score(self, artifact, examples, log):
        out = super().score(artifact, examples, log)
        if self.cer:
            out['cer'] = self.cer.pop(0)
        if self.cer_ignoring_case:
            out['cer_ignoring_case'] = self.cer_ignoring_case.pop(0)
        return out


def trainer(client, home, speech='length', gloss='lookup', spy=None, **kw):
    made = {'sspy': spy} if spy else {}
    return Trainer(client, home, Plugins(made=made), gloss, speech_plugin=speech, log=lambda m: None, **kw)


def status_of(client):
    return client.project['config']['igt']['trainedModelsStatus']


def ctx_for(project=None):
    project = project or F.project(alignment=True)
    return FieldContext(None, project, igt_shape(project), F.ALIGN, 'Alignment', None, {})


# --- the unit ---------------------------------------------------------------------

def test_the_unit_is_the_time_alignment_layer_found_by_role():
    shape = igt_shape(F.project(alignment=True))
    assert shape.speech == Field(F.ALIGN, 'Alignment')
    [u] = [u for u in project_units(shape, (GLOSS, TRANSLATION, SPEECH)) if u.task == SPEECH]
    assert (u.id, u.task) == (F.ALIGN, 'speech-to-text') and shape.unit_field(F.ALIGN) == shape.speech
    assert igt_shape(F.project()).speech is None
    # A layer called Alignment without the role is not it: no name is read.
    unrolled = F.project(alignment=True)
    unrolled['text_layers'][0]['token_layers'][-1]['config'] = {}
    assert igt_shape(unrolled).speech is None


# --- examples ---------------------------------------------------------------------

def test_only_a_persons_or_a_verified_segment_with_a_recording_is_an_example():
    doc = F.speech_document('x', [('bir', 0.0, 1.0, 'human'), ('iki', 1.0, 2.0, 'machine'),
                                  ('üç', 2.0, 3.0, 'verified'), ('dört', 3.0, 4.0, 'contributed')])
    got = sp.speech_examples(doc, ctx_for())
    assert [(e['id'], e['text'], e['start'], e['end'], e['document_id']) for e in got] == [
        ('x-a0', 'bir', 0.0, 1.0, 'x'), ('x-a2', 'üç', 2.0, 3.0, 'x')]
    doc['media_url'] = None
    assert sp.speech_examples(doc, ctx_for()) == []


def test_examples_keep_to_the_length_bounds_and_have_text():
    doc = F.speech_document('x', [('a', 0.0, 0.29, 'human'), ('b', 1.0, 1.3, 'human'), ('c', 2.0, 32.5, 'human'),
                                  ('d', 40.0, 70.0, 'human'), ('   ', 80.0, 81.0, 'human')])
    assert [e['text'] for e in sp.speech_examples(doc, ctx_for())] == ['b', 'd']
    settings.use(replace(settings.current(), speech_longest_segment_seconds=60.0))
    assert [e['text'] for e in sp.speech_examples(doc, ctx_for())] == ['b', 'c', 'd']


def test_a_segment_without_numeric_times_is_no_example():
    doc = F.speech_document('x', [('bir', 0.0, 1.0, 'human'), ('iki', 1.0, 2.0, 'human')])
    doc['text_layers'][0]['token_layers'][-1]['tokens'][0]['metadata']['timeBegin'] = '0'
    assert [e['text'] for e in sp.speech_examples(doc, ctx_for())] == ['iki']


def test_normalisation_is_nfc_and_collapsed_space_and_keeps_case():
    assert sp.normalise('  Bir  \t iki\nÜç ') == 'Bir iki Üç'
    assert sp.normalise('e' + chr(0x301)) == chr(0xe9)
    assert sp.normalise(None) == ''


# --- training ---------------------------------------------------------------------

def test_a_first_pass_trains_speech_on_the_projects_one_split(tmp_path):
    client = F.FakeClient(F.project(ALL_ON, alignment=True), sdocs(12, per=20))
    home = Home(tmp_path)
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.ALIGN] == planner.Decision(planner.TRAIN, planner.NO_MODEL)
    [r] = home.records.runs(F.PID, F.ALIGN)
    assert r['status'] == 'trained' and r['decision'] == 'promoted' and r['plugin'] == 'length'
    assert r['split']['unit'] == 'document' and r['eligible'] == 240
    assert r['scores']['segment_count'] == r['split']['held_out'] and r['scores']['cer'] is not None
    st = status_of(client)
    u = st['units'][F.ALIGN]
    assert (u['task'], u['layerId'], u['state'], u['mainScore'], u['mainScoreBetter']) == \
        ('speech-to-text', F.ALIGN, 'ready', 'cer', 'lower')
    assert (u['eligibleSentences'], u['minimumSentences']) == (240, 10) and 'language' not in u
    assert u['model']['serviceId'] == f'trained-{F.ALIGN}' and u['model']['plugin'] == 'length'
    assert [s['key'] for s in u['model']['scores']] == ['cer', 'wer']
    assert u['model']['scores'][0]['value'] == r['scores']['cer'] and 'wordAccuracy' not in u['model']
    assert u['model']['scoresIgnoringCase'] == [{'key': 'cer', 'value': r['scores']['cer_ignoring_case']},
                                                {'key': 'wer', 'value': r['scores']['wer_ignoring_case']}]
    [h] = u['history']
    assert h['scores'] == u['model']['scores'] and h['report'] and h['recipe'] and h['inUse']
    assert u['about']['name'] == 'Length match'
    # The gloss unit has nothing to train in documents of segments alone.
    assert st['units'][F.GLOSS]['state'] == 'not-enough-data'
    recipe = dict(((g, k), v) for g, k, v in home.records.recipe(r['id']))
    assert recipe[('unit', 'task')] == 'speech-to-text' and ('unit', 'language') not in recipe
    assert recipe[('settings', 'speech_minimum_segments')] == 10 and recipe[('settings', 'ffmpeg')] == 'ffmpeg'
    docs = Host(None, home, Plugins(), log=lambda m: None).documents(F.PID)['documents']
    assert len(docs) == 12 and {c['unitId'] for c in docs[0]['eligibleSentences']} == {F.GLOSS, F.ALIGN}
    assert sum(c['count'] for d in docs for c in d['eligibleSentences'] if c['unitId'] == F.ALIGN) == 240


def test_the_recipe_takes_the_counts_the_training_used_and_scored_audio_is_forgotten(tmp_path):
    class Counting(Spy):
        def __init__(self):
            super().__init__()
            self.forgot = 0

        def recipe(self, examples):
            return [('model', 'trainSegments', len(examples))]

        @staticmethod
        def trained_recipe(artifact):
            return [('model', 'trainSegments', 3), ('model', 'segmentsWithoutAudio', 2)]

        def forget_scored(self):
            self.forgot += 1
    spy = Counting()
    client = F.FakeClient(F.project(SPEECH_ON, alignment=True), sdocs(12))
    home = Home(tmp_path)
    trainer(client, home, speech='sspy', spy=spy).run()
    [r] = home.records.runs(F.PID, F.ALIGN)
    recipe = home.records.recipe(r['id'])
    assert ('model', 'trainSegments', 3) in recipe and ('model', 'segmentsWithoutAudio', 2) in recipe
    assert [k for g, k, v in recipe].count('trainSegments') == 1
    # Once per unit of the pass, after its training ended.
    assert spy.forgot >= 1


def test_only_checked_segments_train(tmp_path):
    client = F.FakeClient(F.project(SPEECH_ON, alignment=True),
                          sdocs(12) + sdocs(4, prefix='m', prov='machine') + sdocs(3, prefix='n', media=False))
    spy = Spy()
    trainer(client, Home(tmp_path), speech='sspy', spy=spy).run()
    assert spy.trained and not any(i[0] in 'mn' for i in spy.trained[0])


def test_unchanged_skips_and_growth_retrains(tmp_path):
    client = F.FakeClient(F.project(SPEECH_ON, alignment=True), sdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.ALIGN] == planner.Decision(planner.SKIP, planner.UNCHANGED)
    client.docs.update({d['id']: d for d in sdocs(30) if hash_fraction(d['id']) >= 0.1})
    t = trainer(client, home)
    t.run()
    assert t.decisions[F.PID][F.ALIGN].action == planner.TRAIN


def test_speech_has_a_minimum_of_its_own(tmp_path):
    settings.use(settings.DEFAULTS)
    assert planner.minimum_sentences(SPEECH) == 100 and planner.minimum_sentences(GLOSS) == 10
    assert planner.next_training_at(10, SPEECH) == 100
    client = F.FakeClient(F.project(SPEECH_ON, alignment=True), sdocs(12))
    t = trainer(client, Home(tmp_path))
    t.run()
    assert t.decisions[F.PID][F.ALIGN] == planner.Decision(planner.NOT_ENOUGH_DATA, planner.TOO_FEW_SENTENCES)
    u = status_of(client)['units'][F.ALIGN]
    assert (u['state'], u['reason'], u['minimumSentences']) == ('not-enough-data', 'too-few-sentences', 100)


def test_train_now_on_a_speech_unit_the_last_pass_found_too_small_asks(tmp_path):
    from plaid_models.serve import ControlService
    settings.use(settings.DEFAULTS)
    client = F.FakeClient(F.project(SPEECH_ON, alignment=True), sdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    client.project['config']['igt']['trainedModels'] = {'fields': {F.ALIGN: True}}
    client.project['maintainers'] = ['keeper@x.com']

    class Sync:
        class projects:
            @staticmethod
            def get(pid):
                return client.project

        class users:
            @staticmethod
            def get(uid):
                return {'id': uid, 'is_admin': False}
    class Proc:
        def poll(self):
            return None
    host = Host(None, home, Plugins(), sync_client=Sync(), log=lambda m: None, speaking=True,
                train_command=lambda pid: ['train'], popen=lambda argv, **kw: Proc())
    helper = servicetest.Helper(project_id=F.PID)
    helper.requester_id = 'keeper@x.com'
    h = servicetest.run(ControlService(host, F.PID),
                        {'action': 'train', 'unit_id': F.ALIGN, 'requester_id': 'keeper@x.com'}, helper)
    # The records' count is the last pass's: the pass counts again and decides.
    assert h.errors == [] and h.results[0]['started'] is True
    assert [r['field_id'] for r in home.records.waiting_runs(F.PID)] == [F.ALIGN]


def test_keep_the_better_takes_the_lower_cer(tmp_path):
    client = F.FakeClient(F.project(SPEECH_ON, alignment=True), sdocs(20))
    home = Home(tmp_path)
    spy = Spy()
    trainer(client, home, speech='sspy', spy=spy).run()
    first = home.records.active(F.PID, F.ALIGN).run_id
    grow = [d for d in sdocs(60) if hash_fraction(d['id']) >= 0.1]
    client.docs.update({d['id']: d for d in grow[:30]})
    spy.cer = [0.6, 0.3]  # the candidate, then the incumbent: the candidate is worse
    # With case ignored the candidate would be far better: that does not count.
    spy.cer_ignoring_case = [0.05, 0.3]
    t = trainer(client, home, speech='sspy', spy=spy)
    t.run()
    assert t.decisions[F.PID][F.ALIGN].reason == planner.GREW
    last = home.records.last_run(F.PID, F.ALIGN)
    assert last['decision'] == 'kept-incumbent' and home.records.active(F.PID, F.ALIGN).run_id == first
    u = status_of(client)['units'][F.ALIGN]
    assert u['reason'] == 'kept-incumbent'
    assert u['history'][0]['incumbent']['scores'][0] == {'key': 'cer', 'value': 0.3}
    assert u['history'][0]['incumbent']['scoresIgnoringCase'][0] == {'key': 'cer', 'value': 0.3}
    assert u['history'][0]['scoresIgnoringCase'][0] == {'key': 'cer', 'value': 0.05}
    # Grown again: now the candidate's lower rate wins.
    client.docs.update({d['id']: d for d in grow})
    spy.cer = [0.1, 0.3]
    trainer(client, home, speech='sspy', spy=spy).run()
    last = home.records.last_run(F.PID, F.ALIGN)
    assert last['decision'] == 'promoted' and home.records.active(F.PID, F.ALIGN).run_id == last['id']


def test_the_planner_compares_by_the_tasks_direction():
    assert planner.choose(0.2, 0.3, higher_is_better=False).action == planner.PROMOTE
    assert planner.choose(0.3, 0.3, higher_is_better=False).action == planner.KEEP
    assert planner.choose(0.4, 0.3, higher_is_better=False).action == planner.KEEP
    assert planner.choose(0.4, None, higher_is_better=False).reason == planner.INCUMBENT_UNSCORED
    assert planner.choose(40, 30).action == planner.PROMOTE
    assert planner.choose(20, 30).action == planner.KEEP


def test_a_model_that_transcribes_nothing_fails(tmp_path):
    client = F.FakeClient(F.project(SPEECH_ON, alignment=True), sdocs(12))
    home = Home(tmp_path)
    trainer(client, home, speech='sspy', spy=Spy(nothing=True)).run()
    [r] = home.records.runs(F.PID, F.ALIGN)
    assert r['status'] == 'failed' and r['reason'] == 'predicts-nothing'
    u = status_of(client)['units'][F.ALIGN]
    assert (u['state'], u['reason']) == ('failed', 'predicts-nothing')


def test_the_report_is_per_held_out_segment_and_pages(tmp_path):
    client = F.FakeClient(F.project(SPEECH_ON, alignment=True), sdocs(12, per=20))
    home = Home(tmp_path)
    trainer(client, home).run()
    run = home.records.active(F.PID, F.ALIGN).run_id
    host = Host(None, home, Plugins(), log=lambda m: None)
    whole = host.report(F.PID, run, 0, 200, True)
    n = home.records.run(run)['split']['held_out']
    assert whole['task'] == 'speech-to-text' and whole['unitId'] == F.ALIGN
    assert whole['total'] == whole['heldOutSegments'] == n == len(whole['segments'])
    assert [s['key'] for s in whole['scores']] == ['cer', 'wer']
    assert [s['key'] for s in whole['scoresIgnoringCase']] == ['cer', 'wer']
    row = whole['segments'][0]
    assert set(row) == {'documentId', 'segmentId', 'start', 'end', 'reference', 'prediction', 'cer',
                        'cerIgnoringCase'}
    assert isinstance(row['cerIgnoringCase'], float)
    assert row['documentId'] in home.records.run(run)['split']['held_out_ids']
    assert row['segmentId'].startswith(row['documentId'] + '-a') and row['end'] > row['start']
    assert row['reference'] in TEXTS and isinstance(row['cer'], float)
    first = host.report(F.PID, run, 0, 1, False)
    assert len(first['segments']) == 1 and first['nextOffset'] == 1


def test_the_split_counts_documents_whose_only_checked_data_are_segments(tmp_path):
    # Twelve documents of segments alone: by document. Without the speech
    # plug-in the split is the same, since it is the data's alone.
    client = F.FakeClient(F.project(ALL_ON, alignment=True), sdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    with_speech = home.records.project_split(F.PID)
    trainer(client, Home(tmp_path / 'other'), speech=None).run()
    without = Home(tmp_path / 'other').records.project_split(F.PID)
    assert with_speech['unit'] == without['unit'] == 'document'
    assert with_speech['held_out_documents'] == without['held_out_documents']


def test_without_a_speech_plugin_no_speech_unit_is_shown(tmp_path):
    client = F.FakeClient(F.project(ALL_ON, alignment=True), sdocs(12))
    home = Home(tmp_path)
    trainer(client, home, speech=None).run()
    assert set(status_of(client)['units']) == {F.GLOSS}
    assert home.records.runs(F.PID, F.ALIGN) == []


def test_rescore_scores_a_speech_model_again(tmp_path):
    client = F.FakeClient(F.project(SPEECH_ON, alignment=True), sdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    run = home.records.active(F.PID, F.ALIGN).run_id
    home.records.update_run(run, scores={'cer': 9.0, 'segment_count': 1})
    trainer(client, home).rescore()
    assert home.records.run(run)['scores']['cer'] != 9.0
    assert status_of(client)['units'][F.ALIGN]['model']['scores'][0]['value'] == home.records.run(run)['scores']['cer']


# --- the switch and serving -------------------------------------------------------

def test_switched_off_keeps_its_model_and_stops_being_served(tmp_path):
    client = F.FakeClient(F.project(ALL_ON, alignment=True), sdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    host = Host(None, home, Plugins(), sync_client=client, log=lambda m: None)
    [spec] = [s for s in host.desired().values() if s.field_id == F.ALIGN]
    assert spec.extras['tasks'] == ['transcribe']
    client.project['config']['igt']['trainedModels'] = {'fields': {F.GLOSS: True}}
    trainer(client, home).run()
    assert F.ALIGN not in {s.field_id for s in host.desired().values()}
    u = status_of(client)['units'][F.ALIGN]
    assert u['state'] == 'off' and u['model']['runId'] == home.records.active(F.PID, F.ALIGN).run_id
    # A pass that trains no speech-to-text still shows the layer off.
    trainer(client, home, speech=None).run()
    assert status_of(client)['units'][F.ALIGN]['state'] == 'off'


def test_a_layer_that_loses_its_role_closes_the_unit(tmp_path):
    client = F.FakeClient(F.project(SPEECH_ON, alignment=True), sdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    assert home.records.active(F.PID, F.ALIGN)
    client.project['text_layers'][0]['token_layers'][-1]['config'] = {}
    trainer(client, home).run()
    assert home.records.active(F.PID, F.ALIGN) is None


def run_of(home):
    return home.records.run(home.records.active(F.PID, F.ALIGN).run_id)


def test_the_channel_is_a_transcribe_service_that_needs_segments(tmp_path):
    spec = channel_spec({'id': 'r1', 'project_id': F.PID, 'finished_at': '2026-12-13T00:00:00Z',
                         'split': {'held_out': 8},
                         'scores': {'cer': 0.125, 'segment_count': 8}}, Field(F.ALIGN, 'Alignment'), LengthPlugin())
    assert spec.service_id == f'trained-{F.ALIGN}' and spec.extras['tasks'] == ['transcribe']
    assert spec.extras['writes'] == ['transcript'] and spec.extras['needs'] == ['segments']
    assert 'accepts' not in spec.extras
    assert spec.extras['prefer_when_no_default'] is True and 'request_fields' not in spec.extras
    assert 'On 8 test segments: character error rate 12.5% (lower is better).' in spec.extras['summary']
    assert '2026' not in spec.extras['summary']
    assert [p['key'] for p in spec.extras['parameters']] == ['overwrite']
    assert spec.service_name == 'Length match (trained on this project)'


TEXT_LAYER_REQUEST = {'document_id': 'q1', 'project_id': F.PID, 'text_layer_id': F.TEXT_LAYER,
                      'alignment_token_layer_id': F.ALIGN, 'sentence_token_layer_id': F.SENT, 'overwrite': False}


def regions(*spans):
    return [{'time_begin': a, 'time_end': b} for a, b in spans]


def served(tmp_path):
    client = F.FakeClient(F.project(SPEECH_ON, alignment=True), sdocs(12))
    home = Home(tmp_path)
    trainer(client, home).run()
    host = Host(None, home, Plugins(), log=lambda m: None)
    plugin = host.plugins.get('length')
    return host, channel_spec(run_of(home), Field(F.ALIGN, 'Alignment'), plugin), plugin


def request_doc(segs=(), media=True):
    doc = F.speech_document('q1', list(segs), media=media)
    # The app's projects have a word layer by role, which the writer reads.
    return doc


def run_request(tmp_path, request, doc=None):
    host, spec, plugin = served(tmp_path)
    client = servicetest.FakeClient([doc or request_doc()], project=F.project(SPEECH_ON, alignment=True))
    host.client = client
    svc = ChannelService(host, spec, plugin)
    helper = servicetest.run(svc, {**TEXT_LAYER_REQUEST, **request})
    return client, helper, spec


def test_a_request_writes_each_region_as_a_machine_segment(tmp_path):
    client, helper, spec = run_request(tmp_path, {'regions': regions((0.0, 2.0), (3.0, 6.5))})
    assert helper.errors == []
    [result] = helper.results
    assert (result['segments_transcribed'], result['segments_added'], result['tokens_created']) == (2, 2, 2)
    assert result['segments_empty'] == 0 and result['language'] is None and 'reason' not in result
    [ops] = [ops for ops in client.payloads('tokens.bulk_create') if ops[0]['token_layer_id'] == F.ALIGN]
    assert [(op['metadata']['timeBegin'], op['metadata']['timeEnd']) for op in ops] == [(0.0, 2.0), (3.0, 6.5)]
    for op in ops:
        meta = op['metadata']
        assert meta['prov'] == 'inferred' and meta['provSource'] == f'service:{spec.service_id}'
        assert 'provConfirmed' not in meta and 'provProb' not in meta
        assert meta['provDetail']['model'] == 'length@1'
    [update] = client.payloads('texts.update')
    assert all(op['value'].strip() in TEXTS for op in update['args'][1])
    assert client.operations == ['Length match transcription']


def test_a_region_shorter_than_a_second_is_heard(tmp_path):
    """The shared one-second floor is for general models that make text up on
    near-silence. A trained model hears a proposal however short."""
    client, helper, _ = run_request(tmp_path, {'regions': regions((0.0, 0.4), (3.0, 3.7))})
    assert helper.errors == []
    [result] = helper.results
    assert (result['segments_transcribed'], result['segments_added'], result['segments_short']) == (2, 2, 0)


def test_a_region_longer_than_the_longest_training_segment_is_not_heard(tmp_path):
    client, helper, _ = run_request(tmp_path, {'regions': regions((0.0, 2.0), (3.0, 33.5))})
    assert helper.errors == []
    [result] = helper.results
    assert (result['segments_transcribed'], result['segments_added'], result['segments_long']) == (1, 1, 1)
    assert result['segments_short'] == 0 and result['segments_empty'] == 0
    [ops] = [ops for ops in client.payloads('tokens.bulk_create') if ops[0]['token_layer_id'] == F.ALIGN]
    assert [(op['metadata']['timeBegin'], op['metadata']['timeEnd']) for op in ops] == [(0.0, 2.0)]


def test_a_request_whose_every_region_is_too_long_is_refused(tmp_path):
    client, helper, _ = run_request(tmp_path, {'regions': regions((0.0, 31.0), (40.0, 75.0))})
    assert helper.results == [] and len(helper.errors) == 1
    assert 'longer than 30 seconds' in helper.errors[0]
    assert client.payloads('tokens.bulk_create') == []


def test_a_request_without_regions_is_refused_before_anything_is_read(tmp_path):
    client, helper, _spec = run_request(tmp_path, {})
    assert [str(e) for e in helper.errors] and 'inside segments only' in str(helper.errors[0])
    assert client.payloads('texts.update') == []


def test_a_request_for_another_layer_and_one_without_media_are_refused(tmp_path):
    _client, helper, _spec = run_request(tmp_path, {'regions': regions((0.0, 2.0)),
                                                    'alignment_token_layer_id': 'other'})
    assert 'another layer' in str(helper.errors[0])
    _client, helper, _spec = run_request(tmp_path / 'b', {'regions': regions((0.0, 2.0))},
                                         doc=request_doc(media=False))
    assert 'no media file' in str(helper.errors[0])


def test_a_persons_segment_is_kept_unless_overwrite(tmp_path):
    doc = request_doc([('benim', 0.0, 2.0, 'human')])
    client, helper, _spec = run_request(tmp_path, {'regions': regions((0.0, 2.0))}, doc=doc)
    [result] = helper.results
    assert (result['segments_added'], result['segments_kept']) == (0, 1)
    client, helper, _spec = run_request(tmp_path / 'b', {'regions': regions((0.0, 2.0)), 'overwrite': True},
                                        doc=request_doc([('benim', 0.0, 2.0, 'human')]))
    [result] = helper.results
    assert (result['segments_added'], result['segments_replaced']) == (1, 1)


def test_a_region_heard_as_nothing_stays_a_proposal(tmp_path):
    host, spec, plugin = served(tmp_path)
    client = servicetest.FakeClient([request_doc()], project=F.project(SPEECH_ON, alignment=True))
    ctx = RequestContext(client, spec.service_id, F.PID, F.ALIGN, 'Alignment')
    helper = servicetest.Helper()
    sp.transcribe_request(client, ctx, {**TEXT_LAYER_REQUEST, 'regions': regions((0.0, 2.0), (3.0, 3.5))},
                          helper, transcribe=lambda clips: ['...' for _ in clips], decodes_audio=False,
                          version='1', model='stub', label='Stub')
    [result] = helper.results
    # '...' has no letter: heard as nothing, the half-second region too.
    assert (result['segments_transcribed'], result['segments_empty'], result['segments_short']) == (0, 2, 0)
    assert result['reason'] == 'no-speech' and client.payloads('texts.update') == []


def test_a_decoding_plugin_hears_each_region_decoded_from_the_downloaded_recording(tmp_path, monkeypatch):
    asked = []

    def get_media(self, document_id, *, to_path=None, on_progress=None, timeout=None):
        self._root.record('read', document_id)
        with open(to_path, 'wb') as f:
            f.write(b'\0' * 16)
        return to_path
    monkeypatch.setattr(servicetest.FakeClient._Documents, 'get_media', get_media, raising=False)

    def fake_decode(path, start, end, channel=None, **kw):
        asked.append((path.endswith('media'), start, end, channel))
        return sp.samples_of(b'\0\0\0\0' * int((end - start) * 10))
    monkeypatch.setattr(sp, 'decode', fake_decode)
    client = servicetest.FakeClient([request_doc()], project=F.project(SPEECH_ON, alignment=True))
    ctx = RequestContext(client, 'trained-x', F.PID, F.ALIGN, 'Alignment')
    helper = servicetest.Helper()
    heard = []

    def transcribe(clips):
        heard.extend((c.start, c.end, len(c.samples)) for c in clips)
        return ['bir' for _ in clips]
    sp.transcribe_request(client, ctx, {**TEXT_LAYER_REQUEST, 'channel': 1, 'speaker': 'Ana',
                                        'regions': regions((0.0, 2.0), (3.0, 4.5))},
                          helper, transcribe=transcribe, decodes_audio=True, version='1', model='stub', label='Stub')
    assert helper.errors == []
    assert asked == [(True, 0.0, 2.0, 1), (True, 3.0, 4.5, 1)]
    assert heard == [(0.0, 2.0, 20), (3.0, 4.5, 15)]
    [ops] = [ops for ops in client.payloads('tokens.bulk_create') if ops[0]['token_layer_id'] == F.ALIGN]
    assert [op['metadata'].get('speaker') for op in ops] == ['Ana', 'Ana']
    assert client.operations == ['Stub, Ana']


def test_a_region_past_the_recordings_end_is_heard_empty():
    rec = sp.FfmpegRecording('r.wav', decode_fn=lambda p, a, b, c: sp.samples_of(b''))
    assert rec.clip(100.0, 102.0, 'x') is False
    rec = sp.FfmpegRecording('r.wav', decode_fn=lambda p, a, b, c: sp.samples_of(b'\0' * 8))
    assert rec.clip(1.0, 2.0, 'x') is True
    clip = rec.take('x')
    assert (clip.start, clip.end, len(clip.samples), clip.duration) == (1.0, 2.0, 2, 1.0)


# --- the command line -------------------------------------------------------------

def test_the_command_line_takes_a_speech_plugin_and_train_now_passes_it_on():
    args = cli.parser().parse_args(['serve', '--url', 'http://x', '--token-file', 't', '--speech-plugin', 'mms',
                                    '--mms-device', 'cuda:1'])
    argv = cli.train_argv(args, 'p1')
    assert argv[argv.index('--speech-plugin') + 1] == 'mms' and argv[argv.index('--mms-device') + 1] == 'cuda:1'
    assert cli.task_plugin_names(args) == ['cwomp', 'mms']
    train = cli.parser().parse_args(['train', '--url', 'http://x', '--token-file', 't'])
    assert train.speech_plugin is None


def test_a_run_scored_without_the_case_ignoring_figures_has_no_such_list():
    from plaid_models.status import score_lists
    assert score_lists({'cer': 0.2, 'wer': 0.5}, 'speech-to-text') == {
        'scores': [{'key': 'cer', 'value': 0.2}, {'key': 'wer', 'value': 0.5}]}
    assert score_lists({'chrf': 40.0, 'cer_ignoring_case': 0.1}, 'translation') == {
        'scores': [{'key': 'chrf', 'value': 40.0}]}
