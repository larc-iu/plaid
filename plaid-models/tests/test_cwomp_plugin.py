"""The CWoMP plug-in drives plaid-igt's service file through its seams, with
no torch, no GPU and no CWoMP checkout: the training and the model are
stood in at those seams."""

import sys
from pathlib import Path

from plaid_client import testing as servicetest

import igt_fake as F
from plaid_models.plugins import FieldContext, Plugins, RequestContext
from plaid_models.project import igt_shape


def plugin():
    return Plugins().get('cwomp')


def ctx(proj=None):
    proj = proj or F.project()
    shape = igt_shape(proj)
    return FieldContext(None, proj, shape, F.GLOSS, 'Gloss', 'Translation', {})


def test_loading_the_plugin_imports_no_model_library():
    plugin()
    assert 'torch' not in sys.modules and 'sentence_transformers' not in sys.modules


def test_a_documents_examples_are_cwomps_training_records():
    doc = F.document('d1', [F.human_sentence('ev=house', 'gel+iyor=come+PROG'),
                            [('kedi', [('kedi', 'cat')], 'machine')]])
    [rec] = plugin().examples(doc, ctx())
    assert rec == {'id': 'd1-s0', 't': 'ev geliyor', 'm': 'ev gel-iyor', 'g': 'house come-PROG', 'l': ''}


def test_training_gets_the_train_side_only_and_calibrates_on_a_part_of_it(tmp_path, monkeypatch):
    p = plugin()
    seen = {}

    def train_model(work, staged, trn, dev, *, repo, epochs, device, manifest, log):
        seen.update(trn=[r['id'] for r in trn], dev=[r['id'] for r in dev], manifest=dict(manifest), work=work)
        staged.mkdir(parents=True)
        (staged / 'model.json').write_text('{}')
        work.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(p.cw, 'train_model', train_model)
    monkeypatch.setattr(p.cw, 'cwomp_src', lambda repo: None)
    examples = [{'id': f's{i}', 't': 'a', 'm': 'a', 'g': 'A', 'l': ''} for i in range(40)]
    out = p.train(examples, tmp_path / 'w', ctx(), lambda m: None)
    assert out == tmp_path / 'w' / 'model' and (out / 'model.json').exists()
    assert sorted(seen['trn'] + seen['dev']) == sorted(e['id'] for e in examples)
    assert seen['dev'] == [e['id'] for e in examples if p.cw.is_dev(e['id'])] and seen['dev']
    assert seen['manifest']['gloss_field_id'] == F.GLOSS
    assert not seen['work'].exists()  # the scratch goes, the model stays


def test_a_missing_checkout_is_an_error_not_an_exit(tmp_path):
    p = Plugins().get('cwomp')
    p.repo = tmp_path / 'no-checkout'
    try:
        p.load(tmp_path)
    except RuntimeError as e:
        assert 'No CWoMP checkout' in str(e)
    else:
        raise AssertionError('loaded without a checkout')


class StubModel:
    """Stands in for a loaded CwompModel (as plaid-igt's own tests do)."""

    def __init__(self):
        # Trained on a field of another name: the channel names its field by
        # id, so the service's check of the name is off.
        self.manifest = {'gloss_field': 'Old name'}
        self.lexicon = []

    def describe(self):
        return {'model': 'cwomp-stub'}

    def set_lexicon(self, entries):
        self.lexicon = sorted(entries)

    def query(self, word, transcript, translation):
        return word

    def encode_queries(self, queries):
        return list(queries)

    def analyze_full(self, emb):
        return [{'form': emb, 'gloss': 'G', 'prob': 0.7, 'form_prob': 0.7, 'alternatives': {}}]


def test_a_request_uses_the_pinned_model_and_stamps_the_channels_id():
    p = plugin()
    doc = F.document('d1', [[('ev', None, 'human'), ('kedi', [('kedi', 'cat')], 'human')]])
    client = servicetest.FakeClient([doc], project={'id': F.PID, 'config': {}, 'vocabs': []})
    svc = p.service
    svc.confirmed_for = lambda *a: p.cw.Confirmed()
    svc.live_vocab = lambda project: (set(), {})
    request = {'document_id': 'd1', 'project_id': F.PID, 'word_token_layer_id': F.WORD,
               'morpheme_token_layer_id': F.MORPH, 'sentence_token_layer_id': F.SENT,
               'gloss_field': 'Gloss', 'translation_field': '', 'overwrite': False}
    helper = servicetest.Helper()
    p.handle(StubModel(), dict(request), helper, RequestContext(client, 'trained-x', F.PID, F.GLOSS, 'Gloss'))
    assert helper.errors == []
    [result] = helper.results
    # The unanalyzed word is written, the person's analysis is left alone.
    assert result['words_written'] == 1 and result['skipped']['protected'] == 1
    morphs = [c['kwargs']['metadata'] for kind, c in client.calls if kind == 'tokens.create']
    assert [m['provSource'] for m in morphs] == ['service:trained-x']
    assert morphs[0]['provProb'] == 0.7


# --- one GPU ------------------------------------------------------------------

import os

import pytest

from plaid_models.plugins.cwomp import CwompPlugin, device_visibility


@pytest.mark.parametrize('given, visible, inner', [
    (None, None, None), ('cpu', '', 'cpu'), ('cuda:1', '1', 'cuda:0'), ('1', '1', 'cuda:0'),
    ('cuda:0', '0', 'cuda:0'), ('GPU-5c1f0e2a-aaaa', 'GPU-5c1f0e2a-aaaa', 'cuda:0'),
])
def test_a_device_is_one_visible_gpu_seen_inside_as_the_first(given, visible, inner):
    assert device_visibility(given) == (visible, inner)


@pytest.mark.parametrize('given', ['cuda', 'cuda:0,1', 'gpu1'])
def test_a_device_that_names_no_single_gpu_is_refused(given):
    with pytest.raises(SystemExit):
        CwompPlugin(device=given)


def stub_training(p, monkeypatch, body):
    def train_model(work, staged, trn, dev, *, repo, epochs, device, manifest, log):
        body(work, device, log)
        staged.mkdir(parents=True)
        (staged / 'model.json').write_text('{}')

    monkeypatch.setattr(p.cw, 'train_model', train_model)
    monkeypatch.setattr(p.cw, 'cwomp_src', lambda repo: None)


EXAMPLES = [{'id': f's{i}', 't': 'a', 'm': 'a', 'g': 'A', 'l': ''} for i in range(20)]


def test_every_training_script_sees_the_named_gpu_alone(tmp_path, monkeypatch):
    p = CwompPlugin(device='cuda:3')
    seen = {}

    def body(work, device, log):
        # The service's own step runner, on a script that reports what it sees.
        src = tmp_path / 'repo' / 'src'
        src.mkdir(parents=True)
        (src / 'env.py').write_text(
            'import os, pathlib\n'
            "pathlib.Path('seen').write_text(os.environ.get('CUDA_VISIBLE_DEVICES', 'unset') + ' '"
            " + os.environ.get('CUDA_DEVICE_ORDER', 'unset'))\n")
        p.cw.run_step(sys.executable, 'env.py', [], tmp_path / 'repo', log)
        seen['device'] = device

    stub_training(p, monkeypatch, body)
    p.train(EXAMPLES, tmp_path / 'w', ctx(), lambda m: None)
    assert (tmp_path / 'repo' / 'seen').read_text() == '3 PCI_BUS_ID'
    assert seen['device'] == 'cuda:0'


def test_a_uuid_is_passed_through(tmp_path, monkeypatch):
    p = CwompPlugin(device='GPU-abc')
    stub_training(p, monkeypatch, lambda work, device, log: None)
    p.train(EXAMPLES, tmp_path / 'w', ctx(), lambda m: None)
    assert os.environ['CUDA_VISIBLE_DEVICES'] == 'GPU-abc' and 'CUDA_DEVICE_ORDER' not in os.environ


def test_with_several_gpus_visible_and_none_named_training_is_refused(tmp_path, monkeypatch):
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '0,1')
    p = CwompPlugin()
    stub_training(p, monkeypatch, lambda *a: pytest.fail('trained'))
    with pytest.raises(RuntimeError, match='refuses on purpose'):
        p.train(EXAMPLES, tmp_path / 'w', ctx(), lambda m: None)
    with pytest.raises(SystemExit, match='More than one GPU'):
        p.preflight()
    # One visible GPU, or a named one, is fine.
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '1')
    p.preflight()


def test_a_pass_with_several_gpus_and_none_named_records_nothing(tmp_path, monkeypatch):
    from plaid_models.home import Home
    from plaid_models.trainer import Trainer
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '0,1')
    home = Home(tmp_path)
    client = F.FakeClient(F.project(), [])
    with pytest.raises(SystemExit):
        Trainer(client, home, Plugins(), 'cwomp', log=lambda m: None).run()
    assert home.records.runs() == [] and client.config_writes == []


def test_a_failed_training_script_is_an_error_not_an_exit(tmp_path, monkeypatch):
    p = CwompPlugin(device='cpu')

    def body(work, device, log):
        raise SystemExit('train_retrieval.py failed (exit 1).')

    stub_training(p, monkeypatch, body)
    with pytest.raises(RuntimeError, match='train_retrieval.py failed'):
        p.train(EXAMPLES, tmp_path / 'w', ctx(), lambda m: None)


def test_a_device_never_widens_what_the_callers_environment_allows(tmp_path, monkeypatch):
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '2')
    with pytest.raises(SystemExit, match='already "2"'):
        CwompPlugin(device='cuda:0').preflight()
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '')
    with pytest.raises(SystemExit, match='already ""'):
        CwompPlugin(device='1').preflight()
    # The same GPU, or cpu, is fine, and the caller's order is kept.
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '2')
    CwompPlugin(device='cuda:2').preflight()
    assert os.environ['CUDA_VISIBLE_DEVICES'] == '2' and 'CUDA_DEVICE_ORDER' not in os.environ
    CwompPlugin(device='cpu').preflight()
    assert os.environ['CUDA_VISIBLE_DEVICES'] == ''


def test_without_nvidia_smi_the_device_files_count(tmp_path, monkeypatch):
    from plaid_models.plugins import cwomp
    for name in ('nvidia0', 'nvidia1', 'nvidiactl', 'nvidia-uvm'):
        (tmp_path / name).touch()
    assert cwomp.device_files_gpu_count(tmp_path) == 2
    monkeypatch.undo()
    monkeypatch.delenv('CUDA_VISIBLE_DEVICES', raising=False)
    monkeypatch.setenv('PATH', str(tmp_path / 'nowhere'))
    monkeypatch.setattr(cwomp, 'device_files_gpu_count', lambda dev=None: 2)
    with pytest.raises(SystemExit, match='More than one GPU'):
        CwompPlugin().preflight()
