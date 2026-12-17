"""The CWoMP plug-in with no torch and no GPU: training and the model are
stood in at their seams, and the cwomp extra's presence is faked."""

import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from plaid_client import testing as servicetest

import igt_fake as F
from plaid_models import cli
from plaid_models.home import Home
from plaid_models.plugins import FieldContext, Plugins, RequestContext
from plaid_models.plugins import cwomp, cwomp_model as cw
from plaid_models.plugins.cwomp import CwompPlugin, device_visibility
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


def test_a_morpheme_form_a_person_emptied_is_no_analysis_never_the_whole_word():
    """``dogs`` as ``dog`` and a morpheme whose form a person cleared, glossed
    ``dog`` and ``PL``. The app shows that form empty, so neither CWoMP nor
    Lookup trains on ``dogs`` as the morpheme ``PL``, and the sentence is not
    checked."""
    from plaid_models.plugins.lookup import LookupPlugin
    doc = F.document('d1', [[('dogs', [('dog', 'dog'), ('', 'PL')], 'human'), ('run', [('run', 'run')], 'human')],
                            F.human_sentence('ev=house')])
    assert [r['id'] for r in plugin().examples(doc, ctx())] == ['d1-s1']
    assert [e['id'] for e in LookupPlugin().examples(doc, ctx())] == ['d1-s1']
    # A morpheme with no form key at all is the word's own, as in the app.
    w = {'surface': 'ev', 'morphs': [{'id': 'm', 'metadata': {}}]}
    assert cw.morph_form(w, w['morphs'][0]) == 'ev'
    assert cw.morph_form(w, {'id': 'm', 'metadata': {'form': None}}) == ''


def test_the_channels_parameters_are_as_before():
    """What a channel declared before the model code moved into the package,
    copied from its extras then."""
    assert plugin().parameters() == [
        {'default': '', 'description': 'The sentence-scope field holding the free translation.',
         'key': 'translation_field', 'label': 'Translation field', 'required': False, 'role': 'translation',
         'scope': 'Sentence', 'type': 'field'},
        {'default': False, 'description': 'Also replace copied analyses and ones a person made or verified.',
         'key': 'overwrite', 'label': 'Overwrite human-edited annotations', 'required': False,
         'type': 'boolean'}]
    assert plugin().version.startswith('cwomp@f095281+')


def test_training_gets_the_train_side_only_and_calibrates_on_a_part_of_it(tmp_path, monkeypatch):
    p = plugin()
    seen = {}

    def train_model(work, staged, trn, dev, *, repo, epochs, device, manifest, log, gpus):
        seen.update(trn=[r['id'] for r in trn], dev=[r['id'] for r in dev], manifest=dict(manifest), work=work)
        staged.mkdir(parents=True)
        (staged / 'model.json').write_text('{}')
        work.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(cw, 'train_model', train_model)
    monkeypatch.setattr(cw, 'cwomp_src', lambda repo: None)
    examples = [{'id': f's{i}', 't': 'a', 'm': 'a', 'g': 'A', 'l': ''} for i in range(40)]
    out = p.train(examples, tmp_path / 'w', ctx(), lambda m: None)
    assert out == tmp_path / 'w' / 'model' and (out / 'model.json').exists()
    assert sorted(seen['trn'] + seen['dev']) == sorted(e['id'] for e in examples)
    assert seen['dev'] == [e['id'] for e in examples if e['id'] in {r['id'] for r in cw.split_records(examples)[1]}]
    assert len(seen['dev']) == 4
    assert seen['manifest']['gloss_field_id'] == F.GLOSS
    assert not seen['work'].exists()  # the scratch goes, the model stays


def test_can_train_asks_whether_the_calibration_set_has_a_word_to_evaluate():
    examples = [{'id': f's{i}', 't': 'a', 'm': 'a', 'g': 'A', 'l': ''} for i in range(40)]
    assert plugin().can_train(examples)
    # Every dev sentence's morphemes unseen on the train side.
    trn, dev = cw.split_records(examples)
    unseen = [dict(r, m='zz', g='Z') if r in dev else r for r in examples]
    assert not plugin().can_train(unseen)


def test_cwomps_code_is_the_vendored_copy():
    """What train_model copies and CwompModel imports from is in the package,
    with its NOTICE."""
    p = plugin()
    assert p.repo == cwomp.VENDORED
    for f in ('NOTICE', 'src/make_lexicons.py', 'src/train_retrieval.py', 'src/train_pointer.py',
              'src/data_utils.py', 'src/retrieval_utils.py', 'src/models/__init__.py', 'src/models/pointer.py',
              'config/hydra/make_lexicons.yaml', 'config/hydra/train_retrieval.yaml',
              'config/hydra/train_pointer.yaml'):
        assert (p.repo / f).is_file(), f
    assert 'f0952813e7c7d168493836501b86173a1e93a803' in (p.repo / 'NOTICE').read_text()


def test_a_missing_copy_is_an_error_not_an_exit(tmp_path):
    with pytest.raises(RuntimeError, match='No CWoMP code'):
        cw.cwomp_src(tmp_path)


class StubModel:
    """Stands in for a loaded CwompModel."""

    def __init__(self):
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


def test_a_request_uses_the_given_model_and_stamps_the_channels_id():
    p = plugin()
    doc = F.document('d1', [[('ev', None, 'human'), ('kedi', [('kedi', 'cat')], 'human')]])
    client = servicetest.FakeClient([doc], project={'id': F.PID, 'config': {}, 'vocabs': []})
    a = p.analyzer
    a.confirmed_for = lambda *args: cw.Confirmed()
    a.live_vocab = lambda project: (set(), {})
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
    assert morphs[0]['provDetail']['model'] == 'cwomp-stub'
    assert morphs[0]['provDetail']['version'].endswith('+' + cw.service_version(cw.__file__).split('+')[1])


# --- one GPU ------------------------------------------------------------------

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


def stub_training(monkeypatch, body):
    def train_model(work, staged, trn, dev, *, repo, epochs, device, manifest, log, gpus):
        body(work, device, log, gpus)
        staged.mkdir(parents=True)
        (staged / 'model.json').write_text('{}')

    monkeypatch.setattr(cw, 'train_model', train_model)
    monkeypatch.setattr(cw, 'cwomp_src', lambda repo: None)


EXAMPLES = [{'id': f's{i}', 't': 'a', 'm': 'a', 'g': 'A', 'l': ''} for i in range(20)]


def test_every_training_script_sees_the_named_gpu_alone(tmp_path, monkeypatch):
    cwomp.number_gpus_as_nvidia_smi()  # as cli.main does first
    p = CwompPlugin(device='cuda:3')
    seen = {}

    def body(work, device, log, gpus):
        # The model's own step runner, on a script that reports what it sees.
        src = tmp_path / 'repo' / 'src'
        src.mkdir(parents=True)
        (src / 'env.py').write_text(
            'import os, pathlib\n'
            "pathlib.Path('seen').write_text(os.environ.get('CUDA_VISIBLE_DEVICES', 'unset') + ' '"
            " + os.environ.get('CUDA_DEVICE_ORDER', 'unset'))\n")
        cw.run_step(sys.executable, 'env.py', [], tmp_path / 'repo', log, gpus)
        seen['device'] = device

    stub_training(monkeypatch, body)
    p.train(EXAMPLES, tmp_path / 'w', ctx(), lambda m: None)
    assert (tmp_path / 'repo' / 'seen').read_text() == '3 PCI_BUS_ID'
    # This process runs CWoMP on the same GPU by its own number, and still sees every GPU.
    assert seen['device'] == 'cuda:3' and 'CUDA_VISIBLE_DEVICES' not in os.environ


def fake_nvidia_smi(monkeypatch, tmp_path, listing):
    bin_dir = tmp_path / 'bin'
    bin_dir.mkdir(exist_ok=True)
    (bin_dir / 'nvidia-smi').write_text('#!/bin/sh\ncat <<EOF\n' + listing + 'EOF\n')
    (bin_dir / 'nvidia-smi').chmod(0o755)
    monkeypatch.setenv('PATH', f'{bin_dir}:{os.environ["PATH"]}')


TWO_GPUS = ('GPU 0: NVIDIA RTX A6000 (UUID: GPU-a2d9cbef-86a7)\n'
            'GPU 1: NVIDIA RTX A6000 (UUID: GPU-77f0e1aa-0b12)\n'
            '  MIG 1g.10gb Device 0: (UUID: MIG-11112222)\n')


def test_a_uuid_is_its_own_gpu_for_the_scripts_and_its_index_here(tmp_path, monkeypatch):
    fake_nvidia_smi(monkeypatch, tmp_path, TWO_GPUS)
    cwomp.number_gpus_as_nvidia_smi()  # as cli.main does first
    p = CwompPlugin(device='GPU-77f0e1aa-0b12')
    seen = {}
    stub_training(monkeypatch, lambda work, device, log, gpus: seen.update(device=device, gpus=gpus))
    p.train(EXAMPLES, tmp_path / 'w', ctx(), lambda m: None)
    assert seen == {'device': 'cuda:1', 'gpus': 'GPU-77f0e1aa-0b12'}
    assert os.environ['CUDA_DEVICE_ORDER'] == 'PCI_BUS_ID' and 'CUDA_VISIBLE_DEVICES' not in os.environ
    # One nvidia-smi does not list, or a MIG slice, has no index here.
    for unknown in ('GPU-00000000', 'MIG-11112222'):
        with pytest.raises(SystemExit, match='no GPU with that UUID'):
            CwompPlugin(device=unknown).preflight()


def test_the_cwomp_device_changes_no_other_plugins_device(tmp_path, monkeypatch):
    """MR-PLUGINS M1, with the manual's two-GPU example: CWoMP on GPU 0,
    NLLB on GPU 1. And cpu for CWoMP leaves NLLB and MMS the GPU named for
    them. With two GPUs visible, NLLB and MMS with no device named refuse
    (REV H-B), naming their option."""
    from plaid_models.plugins.mms import MmsPlugin
    from plaid_models.plugins.nllb import NllbPlugin
    monkeypatch.setattr(cwomp, 'machine_gpu_count', lambda: 2)
    CwompPlugin(device='cuda:0').preflight()
    assert NllbPlugin(device='cuda:1')._device_name() == 'cuda:1' and visible_gpus() == 2
    p = CwompPlugin(device='cpu')
    p.preflight()
    assert p.inner_device == 'cpu' and visible_gpus() == 2
    assert MmsPlugin(device='cuda:1')._device_name() == 'cuda:1'
    for plugin, option in ((NllbPlugin(home=tmp_path), '--nllb-device'), (MmsPlugin(home=tmp_path), '--mms-device')):
        with pytest.raises(SystemExit, match=f'no {option} names one'):
            plugin.preflight()
        with pytest.raises(RuntimeError, match=f'no {option} names one'):
            plugin._device_name()
    # One visible GPU, as CUDA_VISIBLE_DEVICES naming one: as before.
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', 'GPU-a2d9')
    assert NllbPlugin()._device_name() == 'cuda' and MmsPlugin()._device_name() == 'cuda'


def visible_gpus():
    return cwomp.visible_gpu_count()


def test_the_production_command_line_works_unchanged(tmp_path, monkeypatch):
    """CUDA_VISIBLE_DEVICES pins the process to one GPU by UUID, and
    --cwomp-device names the same UUID with --mms-device cuda:0: CWoMP and
    MMS both run on that one GPU, and nothing is renumbered."""
    from plaid_models.plugins.mms import MmsPlugin
    uuid = 'GPU-a2d9cbef-86a7-6ae4-691f-387454bcd2e0'
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', uuid)
    p = CwompPlugin(device=uuid)
    seen = {}
    stub_training(monkeypatch, lambda work, device, log, gpus: seen.update(device=device, gpus=gpus))
    p.preflight()
    p.train(EXAMPLES, tmp_path / 'w', ctx(), lambda m: None)
    assert seen == {'device': 'cuda:0', 'gpus': uuid}
    assert os.environ['CUDA_VISIBLE_DEVICES'] == uuid and 'CUDA_DEVICE_ORDER' not in os.environ
    assert MmsPlugin(device='cuda:0')._device_name() == 'cuda:0'


def test_with_several_gpus_visible_and_none_named_training_is_refused(tmp_path, monkeypatch):
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '0,1')
    p = CwompPlugin()
    stub_training(monkeypatch, lambda *a: pytest.fail('trained'))
    with pytest.raises(RuntimeError, match='refuses on purpose'):
        p.train(EXAMPLES, tmp_path / 'w', ctx(), lambda m: None)
    with pytest.raises(SystemExit, match='More than one GPU'):
        p.preflight()
    # One visible GPU, or a named one, is fine.
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '1')
    p.preflight()


def test_a_pass_with_several_gpus_and_none_named_records_nothing(tmp_path, monkeypatch):
    from plaid_models.trainer import Trainer
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '0,1')
    home = Home(tmp_path)
    client = F.FakeClient(F.project(), [])
    with pytest.raises(SystemExit):
        Trainer(client, home, Plugins(), 'cwomp', log=lambda m: None).run()
    assert home.records.runs() == [] and client.config_writes == []


def test_a_failed_training_script_is_an_error_not_an_exit(tmp_path):
    src = tmp_path / 'src'
    src.mkdir()
    (src / 'fail.py').write_text('raise SystemExit(3)\n')
    with pytest.raises(RuntimeError, match=r'fail.py failed \(exit 3\)'):
        cw.run_step(sys.executable, 'fail.py', [], tmp_path, lambda m: None)


def test_a_log_that_cannot_be_written_does_not_hang_a_training_script(tmp_path, monkeypatch):
    class Full:
        def write(self, s):
            raise OSError(28, 'No space left on device')

        def flush(self):
            pass

    monkeypatch.setattr(sys, 'stdout', Full())
    src = tmp_path / 'src'
    src.mkdir()
    # More than a pipe holds, then the error: the step ends and keeps its tail.
    (src / 'big.py').write_text('import sys\nsys.stdout.write("x" * 300000 + "\\n")\nraise ValueError("late")\n')
    import signal

    def hung(*_):
        raise AssertionError('run_step hung on a full pipe')

    old = signal.signal(signal.SIGALRM, hung)
    signal.alarm(30)
    try:
        with pytest.raises(RuntimeError) as e:
            cw.run_step(sys.executable, 'big.py', [], tmp_path, lambda m: None)
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old)
    assert 'ValueError: late' in e.value.output_tail


def test_a_stopped_step_stops_its_script(tmp_path, monkeypatch):
    import signal
    import time
    src = tmp_path / 'src'
    src.mkdir()
    (src / 'slow.py').write_text('import os, pathlib, time\n'
                                 "pathlib.Path('pid').write_text(str(os.getpid()))\ntime.sleep(60)\n")

    def stop(*_):
        raise KeyboardInterrupt

    old = signal.signal(signal.SIGALRM, stop)
    signal.alarm(2)
    try:
        with pytest.raises(KeyboardInterrupt):
            cw.run_step(sys.executable, 'slow.py', [], tmp_path, lambda m: None)
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old)
    pid = int((tmp_path / 'pid').read_text())
    time.sleep(0.2)
    with pytest.raises(ProcessLookupError):
        os.kill(pid, 0)


def test_a_device_never_widens_what_the_callers_environment_allows(tmp_path, monkeypatch):
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '2')
    with pytest.raises(SystemExit, match='already "2"'):
        CwompPlugin(device='cuda:0').preflight()
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '')
    with pytest.raises(SystemExit, match='already ""'):
        CwompPlugin(device='1').preflight()
    # The same GPU, or cpu, is fine, and the caller's order and setting are kept.
    monkeypatch.setenv('CUDA_VISIBLE_DEVICES', '2')
    p = CwompPlugin(device='cuda:2')
    p.preflight()
    assert p.inner_device == 'cuda:0'
    assert os.environ['CUDA_VISIBLE_DEVICES'] == '2' and 'CUDA_DEVICE_ORDER' not in os.environ
    p = CwompPlugin(device='cpu')
    p.preflight()
    assert p.inner_device == 'cpu' and os.environ['CUDA_VISIBLE_DEVICES'] == '2'


def test_without_nvidia_smi_the_device_files_count(tmp_path, monkeypatch):
    for name in ('nvidia0', 'nvidia1', 'nvidiactl', 'nvidia-uvm'):
        (tmp_path / name).touch()
    assert cwomp.device_files_gpu_count(tmp_path) == 2
    monkeypatch.undo()
    monkeypatch.delenv('CUDA_VISIBLE_DEVICES', raising=False)
    monkeypatch.setenv('PATH', str(tmp_path / 'nowhere'))
    monkeypatch.setattr(cwomp, 'device_files_gpu_count', lambda dev=None: 2)
    with pytest.raises(SystemExit, match='More than one GPU'):
        CwompPlugin().preflight()


# --- the cwomp extra -----------------------------------------------------------

def without_extra(monkeypatch, missing=('torch', 'hydra')):
    monkeypatch.setattr(cwomp.importlib.util, 'find_spec', lambda name: None if name in missing else object())


def with_extra(monkeypatch):
    monkeypatch.setattr(cwomp, 'missing_libraries', lambda: [])


def test_without_the_extra_it_says_to_install_it_in_one_line(monkeypatch):
    without_extra(monkeypatch)
    with pytest.raises(SystemExit) as e:
        plugin().check_installed()
    assert str(e.value) == ('CWoMP needs the plaid-models[cwomp] extra, which this Python lacks (torch, hydra). '
                            "Install it: pip install 'larc-plaid-models[cwomp]', "
                            "or pip install -e 'plaid-models[cwomp]' in a Plaid checkout.")
    with_extra(monkeypatch)
    plugin().check_installed()


def test_the_check_imports_nothing(monkeypatch):
    cwomp.missing_libraries()
    assert 'torch' not in sys.modules and 'sentence_transformers' not in sys.modules


def token_file(tmp_path):
    f = tmp_path / 'token'
    f.write_text('t')
    return str(f)


def test_train_without_the_extra_fails_at_once(tmp_path, monkeypatch):
    without_extra(monkeypatch)
    monkeypatch.setattr(cli, '_client', lambda *a: pytest.fail('reached the server'))
    with pytest.raises(SystemExit, match=r"^CWoMP needs the plaid-models\[cwomp\] extra"):
        cli.main(['train', '--home', str(tmp_path), '--url', 'http://localhost:1',
                  '--token-file', token_file(tmp_path)])


def test_a_dry_run_and_the_lookup_plugin_need_no_extra(tmp_path, monkeypatch):
    without_extra(monkeypatch)
    ran = []

    class FakeTrainer:
        def __init__(self, client, home, plugins, name, **kw):
            ran.append((name, kw['dry_run']))

        def run(self, projects):
            pass

    monkeypatch.setattr('plaid_models.trainer.Trainer', FakeTrainer)
    monkeypatch.setattr(cli, '_client', lambda url, token_file: None)
    monkeypatch.setattr(cli, '_reach', lambda client, say=True: None)
    cli.main(['train', '--home', str(tmp_path), '--url', 'u', '--token-file', 't', '--dry-run'])
    cli.main(['train', '--home', str(tmp_path), '--url', 'u', '--token-file', 't', '--plugin', 'lookup'])
    assert ran == [('cwomp', True), ('lookup', False)]


def active_model(home: Home, plugin: str) -> None:
    run_id = home.records.add_run(project_id='p1', field_id='f1', field_name='Gloss', plugin=plugin,
                                  plugin_version='1', status='trained')
    home.records.promote('p1', 'f1', run_id)


def test_serve_needs_the_extra_for_a_cwomp_model_in_use_or_to_train_with(tmp_path, monkeypatch):
    """MR-SERVE H2: Train now trains with ``--plugin``, cwomp by default, so
    serve checks it at its start as it checks the models in use."""
    without_extra(monkeypatch)
    served = []

    class FakeHost:
        def __init__(self, *a, **kw):
            pass

        def run_forever(self):
            served.append(True)

    monkeypatch.setattr('plaid_models.serve.Host', FakeHost)
    monkeypatch.setattr(cli, '_client', lambda url, token_file: None)
    monkeypatch.setattr(cli, '_reach', lambda client, say=True: None)
    argv = ['serve', '--home', str(tmp_path), '--url', 'u', '--token-file', 't', '--plugin', 'lookup']
    home = Home(tmp_path)
    active_model(home, 'lookup')
    cli.main(argv)
    assert served == [True]
    with pytest.raises(SystemExit, match=r'^CWoMP needs the plaid-models\[cwomp\] extra'):
        cli.main(argv[:-2])
    active_model(home, 'cwomp')
    with pytest.raises(SystemExit, match=r'^CWoMP needs the plaid-models\[cwomp\] extra'):
        cli.main(argv)
    assert served == [True]
    with_extra(monkeypatch)
    cli.main(argv)
    assert served == [True, True]


def test_serve_started_while_the_server_is_down_waits_for_it(tmp_path, monkeypatch, capsys):
    served, tries = [], []

    class FakeHost:
        def __init__(self, *a, reach=None, **kw):
            self.reach = reach

        def run_forever(self):
            served.append(self.reach)

    def reach(client, say=True):
        tries.append(say)
        if len(tries) < 3:
            raise ConnectionError('the server is down')
        return 'covered'

    monkeypatch.setattr('plaid_models.serve.Host', FakeHost)
    monkeypatch.setattr(cli, '_client', lambda url, token_file: None)
    monkeypatch.setattr(cli, '_reach', reach)
    monkeypatch.setattr(cli.time, 'sleep', lambda s: None)
    cli.main(['serve', '--home', str(tmp_path), '--url', 'u', '--token-file', 't', '--plugin', 'lookup'])
    assert served == ['covered'] and len(tries) == 3
    assert capsys.readouterr().out.count('Cannot read the account (the server is down). Will try again.') == 2


# --- serving: one LaBSE, each model's adapter on it ---------------------------------

class FakeEncoders:
    """``AdapterHost``'s backend with no library behind it."""

    def __init__(self):
        self.calls = []

    def open_base(self):
        self.calls.append('open')
        return 'base', None

    def first_adapter(self, base, path, name):
        self.calls.append(('first', Path(path).name, name))
        return base

    def load_adapter(self, model, path, name):
        self.calls.append(('load', Path(path).name, name))

    def set_adapter(self, model, name):
        self.calls.append(('set', name))

    def delete_adapter(self, model, name):
        self.calls.append(('delete', name))


@pytest.fixture
def labse(tmp_path, monkeypatch):
    """A copy of LaBSE in the Hugging Face cache, as the files it has."""
    from labse_fake import make_labse
    folder = make_labse(tmp_path / 'hf' / 'snapshots' / 'abc')
    monkeypatch.setattr(cw, 'labse_folder', lambda: folder)
    return folder


def _adapter_model(folder, base='sentence-transformers/LaBSE'):
    (folder / 'encoder').mkdir(parents=True)
    (folder / 'encoder' / 'adapter_config.json').write_text(json.dumps({'base_model_name_or_path': base}))
    (folder / 'model.json').write_text(json.dumps(cw.base_record()))
    return folder


def test_serving_attaches_each_models_adapter_to_one_base(tmp_path, monkeypatch, labse):
    from plaid_models.plugins.adapters import AdapterHost
    p = CwompPlugin(device='cpu')
    backend = FakeEncoders()
    p._encoders = AdapterHost(backend)
    made = []

    def model(artifact, repo, device=None, shared=None):
        made.append((Path(artifact).name, shared))
        return SimpleNamespace(shares=shared[0], close=lambda: shared[0].detach(shared[1]))
    monkeypatch.setattr(cw, 'CwompModel', model)
    a = p.load_for_serving(_adapter_model(tmp_path / 'a'), 'run-a')
    b = p.load_for_serving(_adapter_model(tmp_path / 'b'), 'run-b')
    assert a.shares is b.shares is p._encoders
    (_, (_, name_a)), (_, (_, name_b)) = made
    assert name_a.startswith('run_run_a_') and name_b.startswith('run_run_b_') and name_a != name_b
    # One base opened, the second model's adapter loaded onto it.
    assert backend.calls == ['open', ('first', 'encoder', name_a), ('load', 'encoder', name_b)]
    a.close()
    b.close()
    assert p._encoders.model is None and not p._encoders.names


def test_a_model_that_fails_to_load_leaves_the_base(tmp_path, monkeypatch, labse):
    from plaid_models.plugins.adapters import AdapterHost
    p = CwompPlugin(device='cpu')
    p._encoders = AdapterHost(FakeEncoders())

    def model(artifact, repo, device=None, shared=None):
        raise RuntimeError('no decoder')
    monkeypatch.setattr(cw, 'CwompModel', model)
    with pytest.raises(RuntimeError, match='no decoder'):
        p.load_for_serving(_adapter_model(tmp_path / 'a'), 'run-a')
    assert not p._encoders.names


def test_a_model_on_another_copy_of_labse_or_none_recorded_is_refused_plainly(tmp_path, monkeypatch, labse, capsys):
    """MR-PLUGINS M5, M6 and L6: a model records the LaBSE it was trained on,
    and loads on no other copy, for scoring or serving. One that records none
    (trained before it did, or holding a whole encoder) is refused alike.
    The refusal names no folder."""
    from plaid_client.service import Refusal
    from plaid_models.plugins.base_model import OTHER_BASE
    p = CwompPlugin(device='cpu')
    seen = []
    monkeypatch.setattr(cw, 'CwompModel', lambda artifact, repo, device=None, shared=None: seen.append(shared) or 'model')
    ok = _adapter_model(tmp_path / 'ok')
    assert json.loads((ok / 'model.json').read_text())['base_digest'] == cw.labse_digest(labse)
    assert p.load(ok) == 'model'
    # The copy in the cache changed since: another revision's config.
    (labse / '2_Dense' / 'config.json').write_text('{"out_features": 768}')
    old = (tmp_path / 'none' / 'encoder')
    old.mkdir(parents=True)
    (tmp_path / 'none' / 'model.json').write_text(json.dumps({'cwomp_commit': 'f095281'}))
    for artifact in (ok, tmp_path / 'none'):
        for load in (p.load, lambda a: p.load_for_serving(a, 'r1')):
            with pytest.raises(Refusal) as e:
                load(artifact)
            assert str(e.value) == OTHER_BASE and str(tmp_path) not in str(e.value)
    assert seen == [None] and p._encoders is None
    assert 'another copy of sentence-transformers/LaBSE' in capsys.readouterr().err


def test_the_labse_digest_reads_its_named_files_alone(tmp_path, labse):
    """MR-PLUGINS M5 and REV M-A: the digest reads the files a load by name
    reads, the configs by their bytes and the weights by their size. A file
    a library fetches later changes nothing, and a missing one is no copy."""
    first = cw.labse_digest(labse)
    (labse / 'model.safetensors').write_bytes(b'1' * 64)
    assert cw.labse_digest(labse) == first  # the same size
    (labse / 'pytorch_model.bin').write_bytes(b'x' * 999)
    (labse / 'README.md').write_text('LaBSE')
    assert cw.labse_digest(labse) == first  # files outside the list
    (labse / 'model.safetensors').write_bytes(b'1' * 65)
    assert cw.labse_digest(labse) != first
    (labse / 'vocab.txt').unlink()
    assert cw.labse_digest(labse) is None
    assert cw.labse_digest(None) is None and cw.labse_digest(tmp_path / 'nothing') is None


def test_the_recipe_names_labse_and_its_digest_as_the_training_recorded_it(tmp_path, labse):
    rows = {(g, k): v for g, k, v in CwompPlugin(device='cpu').recipe(EXAMPLES)}
    assert rows[('model', 'baseModel')] == 'sentence-transformers/LaBSE'
    assert rows[('model', 'baseModelDigest')] == cw.labse_digest(labse) and ('libraries', 'huggingface-hub') in rows
    art = tmp_path / 'model'
    art.mkdir()
    (art / 'model.json').write_text(json.dumps({'base_digest': 'abc'}))
    assert CwompPlugin.trained_recipe(art) == [('model', 'baseModelDigest', 'abc')]


def test_an_adapter_that_fails_to_load_leaves_the_one_in_use():
    class AutoModel:
        # As transformers does: the new adapter is in use before its weights are read.
        def __init__(self):
            self.active = ['run_a']

        def active_adapters(self):
            return list(self.active)

        def load_adapter(self, path, adapter_name):
            self.active = [adapter_name]
            raise OSError('no adapter weights')

        def set_adapter(self, names):
            self.active = [names] if isinstance(names, str) else list(names)

    base = SimpleNamespace(auto_model=AutoModel())
    with pytest.raises(OSError):
        cw.EncoderBackend('cpu').load_adapter(base, Path('b'), 'run_b')
    assert base.auto_model.active == ['run_a']


def test_a_server_without_labse_fetches_it_once_then_checks_it(tmp_path, monkeypatch, capsys):
    """A server that serves a model it did not train has no LaBSE in its
    cache: it is fetched, as loading it by name did, and then checked. One
    that cannot be fetched refuses the model plainly."""
    monkeypatch.setattr(cw, 'labse_folder', lambda: None)
    m = {'base_model': cw.BASE_MODEL, 'base_digest': 'x'}
    assert 'not there' in cw.base_mismatch(m)  # the download is refused here (conftest)
    assert 'a test tried to download' in capsys.readouterr().err
    from labse_fake import make_labse
    fetched = make_labse(tmp_path / 'fetched')
    monkeypatch.setattr(cw, 'fetch_labse', lambda: fetched)
    assert cw.base_mismatch({**m, 'base_digest': cw.labse_digest(fetched)}) is None


def test_a_cached_labse_that_lacks_a_file_is_fetched_at_a_load_as_at_a_training(tmp_path, monkeypatch):
    """REV-FIX-PLUGINS R2-a: a cache whose snapshot lacks a counted file
    (an older library fetched another weight format) was never fetched
    into, so every load was refused and every training failed."""
    from labse_fake import make_labse
    partial = make_labse(tmp_path / 'partial')
    (partial / '2_Dense' / 'model.safetensors').unlink()
    monkeypatch.setattr(cw, 'labse_folder', lambda: partial)
    whole = make_labse(tmp_path / 'whole')
    fetched = []
    monkeypatch.setattr(cw, 'fetch_labse', lambda: fetched.append(1) or whole)
    m = {'base_model': cw.BASE_MODEL, 'base_digest': cw.labse_digest(whole)}
    assert cw.base_mismatch(m) is None and fetched == [1]
    assert cw.base_record(fetch=True)['base_digest'] == cw.labse_digest(whole)
    # Nothing fetched: the log says what to do.
    monkeypatch.setattr(cw, 'fetch_labse', lambda: None)
    assert 'run the model server once with network access' in cw.base_mismatch(m)


def test_the_cli_numbers_gpus_as_nvidia_smi_before_anything_else(monkeypatch):
    """REV M-B: cli.main sets the order before any plug-in can start CUDA,
    unless the caller set CUDA_VISIBLE_DEVICES or CUDA_DEVICE_ORDER."""
    with pytest.raises(SystemExit):
        cli.main(['--help'])
    assert os.environ['CUDA_DEVICE_ORDER'] == 'PCI_BUS_ID'
    monkeypatch.setenv('CUDA_DEVICE_ORDER', 'FASTEST_FIRST')
    with pytest.raises(SystemExit):
        cli.main(['--help'])
    assert os.environ['CUDA_DEVICE_ORDER'] == 'FASTEST_FIRST'


def test_a_server_fetches_only_the_files_of_labse_that_count(monkeypatch):
    """REV M-A: the fetch asks for the digest's files alone, never the
    repository's other weight formats."""
    import sys
    import types
    asked = {}
    monkeypatch.setitem(sys.modules, 'huggingface_hub', types.SimpleNamespace(
        snapshot_download=lambda **kw: asked.update(kw) or '/nowhere'))
    cw.fetch_labse()
    assert asked == {'repo_id': cw.BASE_MODEL, 'allow_patterns': [f for f, _ in cw.LABSE_FILES]}


def test_a_model_whose_base_is_missing_is_refused_as_not_loadable_now_never_as_one_to_train_again():
    """REV-LEFT L2: with no whole LaBSE and no network, the requester read
    that the model had to be trained again, which would not help."""
    from plaid_models.plugins import base_model
    missing = base_model.refuse_other_base('CWoMP', base_model.Missing(cw.LABSE_MISSING))
    assert str(missing) == base_model.BASE_MISSING and not isinstance(missing, base_model.OtherBase)
    other = base_model.refuse_other_base('CWoMP', 'another copy')
    assert str(other) == base_model.OTHER_BASE and isinstance(other, base_model.OtherBase)
