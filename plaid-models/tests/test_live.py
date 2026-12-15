"""The whole loop against a real core, with the lookup plug-in: an IGT
project made through the client, ``train`` run as its command, the records
and the published status read back, ``serve`` offering the model, a
request sent as an app sends one, the machine values it writes and the
person's left alone, and the off switch closing the channel.

The core is a private one, booted by plaid-agent's ``tests/private_core.py``
(its own port, its own database, stopped at the end), or the one
``PLAID_TEST_URL`` names. ``PLAID_MODELS_CORE_PORT`` pins the private core's
port. With no core to run the test skips, and ``PLAID_MODELS_REQUIRE_LIVE=1``
makes that a failure, as ``bb test`` sets it.
"""

import importlib.util
import os
import time
from pathlib import Path

import pytest

import igt_fake as F
from plaid_client import PlaidClient
from plaid_client.ids import uuid7
from plaid_models.settings import DEFAULTS
from plaid_models.split import hash_fraction

REPO = Path(__file__).resolve().parents[2]


def _private_core_module():
    spec = importlib.util.spec_from_file_location('plaid_models_private_core',
                                                  REPO / 'plaid-agent' / 'tests' / 'private_core.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    port = os.environ.get('PLAID_MODELS_CORE_PORT')
    if port:
        module._free_port = lambda: int(port)
    return module


def _skip_or_fail(why):
    if os.environ.get('PLAID_MODELS_REQUIRE_LIVE'):
        raise AssertionError(f'{why} (PLAID_MODELS_REQUIRE_LIVE is set)')
    pytest.skip(why)


@pytest.fixture(scope='module')
def core():
    """(url, admin client)."""
    pc = _private_core_module()
    named = os.environ.get('PLAID_TEST_URL')
    if named:
        if not pc.answers(named):
            _skip_or_fail(f'no Plaid server at PLAID_TEST_URL={named}')
        yield named, PlaidClient.login(named, os.environ.get('PLAID_TEST_USER', pc.ADMIN_EMAIL),
                                       os.environ.get('PLAID_TEST_PASSWORD', pc.ADMIN_PASSWORD))
        return
    try:
        c = pc.start()
    except pc.Unavailable as e:
        _skip_or_fail(str(e))
    try:
        yield c.url, PlaidClient.login(c.url, pc.ADMIN_EMAIL, pc.ADMIN_PASSWORD)
    finally:
        c.stop()


# --- an IGT project, made through the client -----------------------------------------

def seed(client, docs):
    """F.project()'s layers and ``docs`` (igt_fake specs) in a new project.
    Returns {'project': id, 'docs': {spec id: real id}}."""
    pid = client.projects.create(f'plaid-models live {uuid7()[:8]}', id=uuid7())['id']
    raw = F.project()
    ids = {}

    def mint(key):
        ids[key] = uuid7()
        return ids[key]

    with client.batched() as b:
        b.projects.set_config(pid, 'igt', 'initialized', True)
        for v in raw['vocabs']:
            b.vocab_layers.create(pid, v['name'], id=mint(v['id']))
            b.vocab_layers.set_config(ids[v['id']], 'igt', 'fields', v['config']['igt']['fields'])
        tl = raw['text_layers'][0]
        b.text_layers.create(pid, tl['name'], id=mint(tl['id']))
        b.text_layers.set_config(ids[tl['id']], 'plaid', 'role', 'baseline')
        parents = {F.WORD: F.SENT, F.MORPH: F.WORD}
        modes = {F.SENT: 'partitioning', F.WORD: 'non-overlapping', F.MORPH: 'any'}
        for tk in tl['token_layers']:
            kw = {'overlap_mode': modes[tk['id']]}
            if tk['id'] in parents:
                kw['parent_token_layer_id'] = ids[parents[tk['id']]]
            b.token_layers.create(ids[tl['id']], tk['name'], id=mint(tk['id']), **kw)
            for ns, cfg in tk['config'].items():
                for k, val in cfg.items():
                    b.token_layers.set_config(ids[tk['id']], ns, k, val)
            for sl in tk['span_layers']:
                b.span_layers.create(ids[tk['id']], sl['name'], id=mint(sl['id']))
                for k, val in sl['config']['igt'].items():
                    b.span_layers.set_config(ids[sl['id']], 'igt', k, val)
        b.projects.set_config(pid, 'igt', 'trainedModels', {'fields': {ids[F.GLOSS]: True}})
        for d in docs:
            _document(b, pid, d, ids, mint)
    return pid, ids


def _document(b, pid, d, ids, mint):
    did = mint(d['id'])
    if d['id'] == 'd0':
        # One document certain to be held out, so the split is by document.
        while hash_fraction(did) >= DEFAULTS.held_out_share:
            did = mint(d['id'])
    b.documents.create(pid, d['name'], id=did)
    layer = d['text_layers'][0]
    text_id = mint(f'{d["id"]}:text')
    body = layer['text']['body']
    b.texts.create(ids[F.TEXT_LAYER], did, body, id=text_id)
    by = {tk['id']: tk for tk in layer['token_layers']}
    sents = sorted(by[F.SENT]['tokens'], key=lambda t: t['begin'])
    ends = [s['begin'] for s in sents[1:]] + [len(body)]
    b.tokens.bulk_create([{'id': mint(s['id']), 'token_layer_id': ids[F.SENT], 'text': text_id,
                           'begin': (0 if i == 0 else s['begin']), 'end': e}
                          for i, (s, e) in enumerate(zip(sents, ends))])
    for w in by[F.WORD]['tokens']:
        b.tokens.create(ids[F.WORD], text_id, w['begin'], w['end'], id=mint(w['id']))
    for m in by[F.MORPH]['tokens']:
        b.tokens.create(ids[F.MORPH], text_id, m['begin'], m['end'], id=mint(m['id']),
                        precedence=m['precedence'], metadata=m['metadata'])
    for sp in by[F.MORPH]['span_layers'][0]['spans']:
        b.spans.create(ids[F.GLOSS], [ids[t] for t in sp['tokens']], sp['value'], sp['metadata'] or {},
                       id=mint(sp['id']))


def _morphs(client, doc_id, ids):
    doc = client.documents.get(doc_id, include_body=True)
    for tk in doc['text_layers'][0]['token_layers']:
        if tk['id'] == ids[F.MORPH]:
            return tk['tokens'], {sp['tokens'][0]: sp for sl in tk['span_layers'] for sp in sl.get('spans') or []}
    raise AssertionError('no morpheme layer')


def test_train_serve_request_and_switch_off(core, tmp_path):
    from plaid_models import cli
    from plaid_models.home import Home
    from plaid_models.plugins import Plugins
    from plaid_models.serve import Host

    url, admin = core
    words = ['ev=house', 'gel+iyor=come+PROG', 'kedi=cat', 'su=water', 'bak+tı=look+PST']
    # d0, the document certain to be held out, has 20 sentences: enough for the field to be split by document.
    docs = [F.document(f'd{i}', [F.human_sentence(*[words[(i + k + j) % 5] for j in range(3)])
                                 for k in range(20 if i == 0 else 2)])
            for i in range(12)]
    target = F.document('q1', [[('ev', None, 'human'), ('geliyor', None, 'human'),
                                ('kedi', [('ke', 'X'), ('di', 'Y')], 'human')]])
    pid, ids = seed(admin, docs + [target])
    token_file = tmp_path / 'token'
    token_file.write_text(admin.token)
    home_dir = tmp_path / 'home'
    try:
        # --- train, as its command ---
        cli.main(['train', '--url', url, '--token-file', str(token_file), '--home', str(home_dir),
                  '--plugin', 'lookup', '--project', pid])
        home = Home(home_dir)
        gloss = ids[F.GLOSS]
        [run] = home.records.runs(pid, gloss)
        assert run['status'] == 'trained' and run['decision'] == 'promoted'
        assert run['split']['unit'] == 'document' and run['eligible'] == 42
        status = admin.projects.get(pid)['config']['igt']['trainedModelsStatus']
        field = status['units'][gloss]
        assert field['state'] == 'ready' and field['eligibleSentences'] == 42
        assert field['model']['serviceId'] == f'trained-{gloss}'
        assert status['split']['heldOutDocuments'] == run['split']['held_out_ids']
        assert field['model']['wordAccuracy'] == run['scores']['word_accuracy']

        # A second pass reads nothing again and writes no status.
        before = admin.projects.get(pid)['config']
        cli.main(['train', '--url', url, '--token-file', str(token_file), '--home', str(home_dir),
                  '--plugin', 'lookup', '--project', pid])
        assert len(home.records.runs(pid, gloss)) == 1
        assert admin.projects.get(pid)['config'] == before

        # --- serve ---
        host = Host(PlaidClient(url, admin.token), home, Plugins(), sync_client=PlaidClient(url, admin.token),
                    log=print)
        try:
            assert host.sync()
            sid = f'trained-{gloss}'
            found = {s['service_id']: s for s in admin.messages.discover_services(pid)}
            assert found[sid]['online']
            extras = found[sid]['extras']
            assert extras['prefer_when_no_default'] is True and extras['tasks'] == ['analyze']
            assert 'words correctly' in extras['summary'] and 'test sentence' in extras['summary']

            # --- a request, as the app sends one ---
            asker = PlaidClient(url, admin.token)
            result = asker.messages.request_service(pid, sid, {
                'document_id': ids['q1'], 'word_token_layer_id': ids[F.WORD],
                'morpheme_token_layer_id': ids[F.MORPH], 'sentence_token_layer_id': ids[F.SENT],
                'overwrite': False}, timeout=60)
            assert result['words_written'] == 2 and result['skipped']['protected'] == 1
            morphs, glosses = _morphs(admin, ids['q1'], ids)
            machine = [m for m in morphs if (m.get('metadata') or {}).get('prov') == 'inferred']
            assert sorted(m['metadata']['form'] for m in machine) == ['ev', 'gel', 'iyor']
            assert {m['metadata']['provSource'] for m in machine} == {f'service:{sid}'}
            assert all(m['metadata']['provProb'] == 1.0 for m in machine)
            assert sorted(glosses[m['id']]['value'] for m in machine) == ['PROG', 'come', 'house']
            # The person's ke-di is as it was.
            person = sorted((m['metadata']['form'], glosses[m['id']]['value']) for m in morphs
                            if 'prov' not in (m.get('metadata') or {}))
            assert person == [('di', 'Y'), ('ke', 'X')]

            # --- the off switch ---
            admin.projects.set_config(pid, 'igt', 'trainedModels', {'fields': {}})
            host.sync()
            assert host.channels == {}
            # Forgotten: no member sees it, and an admin sees only the
            # account's claim on the id (seen: false).
            def listed():
                return [s for s in admin.messages.discover_services(pid)
                        if s['service_id'] == sid and s.get('seen') is not False]
            deadline = time.monotonic() + 20
            while listed() and time.monotonic() < deadline:
                time.sleep(1)
                host.sync()
            assert listed() == []

            # And the trainer says so.
            cli.main(['train', '--url', url, '--token-file', str(token_file), '--home', str(home_dir),
                      '--plugin', 'lookup', '--project', pid])
            status = admin.projects.get(pid)['config']['igt']['trainedModelsStatus']
            assert status['units'][gloss]['state'] == 'off'
        finally:
            host.stop()
    finally:
        admin.projects.delete(pid)


def test_the_control_channel_answers_documents_reports_train_now_and_go_back(core, tmp_path):
    import sys

    from plaid_models import cli
    from plaid_models.home import Home
    from plaid_models.plugins import Plugins
    from plaid_models.serve import NOT_A_MAINTAINER, Host

    url, admin = core
    words = ['ev=house', 'gel+iyor=come+PROG', 'kedi=cat', 'su=water', 'bak+tı=look+PST']
    # d0, the document certain to be held out, has 20 sentences: enough for the field to be split by document.
    docs = [F.document(f'd{i}', [F.human_sentence(*[words[(i + k + j) % 5] for j in range(3)])
                                 for k in range(20 if i == 0 else 2)])
            for i in range(12)]
    pid, ids = seed(admin, docs)
    token_file = tmp_path / 'token'
    token_file.write_text(admin.token)
    home_dir = tmp_path / 'home'
    reader_email = f'reader-{uuid7()[:8]}@example.com'
    admin.users.create(reader_email, 'reader-password-1', False)
    admin.projects.add_reader(pid, reader_email)
    reader = PlaidClient.login(url, reader_email, 'reader-password-1')

    def train_command(project_id):
        return [sys.executable, '-m', 'plaid_models', 'train', '--url', url, '--token-file', str(token_file),
                '--home', str(home_dir), '--plugin', 'lookup', '--project', project_id]

    try:
        cli.main(['train', '--url', url, '--token-file', str(token_file), '--home', str(home_dir),
                  '--plugin', 'lookup', '--project', pid])
        home = Home(home_dir)
        gloss = ids[F.GLOSS]
        [first] = home.records.runs(pid, gloss)
        host = Host(PlaidClient(url, admin.token), home, Plugins(), sync_client=PlaidClient(url, admin.token),
                    log=print, train_command=train_command)
        try:
            assert host.sync()
            found = {s['service_id']: s for s in admin.messages.discover_services(pid)}
            control = found['trained-models']
            assert control['online'] and control['extras']['tasks'] == []
            assert control['extras']['delegation'] is True

            # --- a reader reads the documents and a report ---
            out = reader.messages.request_service(pid, 'trained-models', {'action': 'documents'}, timeout=30)
            assert out['unit'] == 'document' and len(out['documents']) == 12
            assert {d['documentId'] for d in out['documents']} == {ids[f'd{i}'] for i in range(12)}
            page = reader.messages.request_service(pid, 'trained-models', {
                'action': 'report', 'run_id': first['id'], 'wrong_only': False, 'limit': 2}, timeout=30)
            assert page['runId'] == first['id'] and page['heldOutSentences'] == first['split']['held_out']
            assert len(page['sentences']) == min(2, first['split']['held_out'])
            assert page['sentences'][0]['words'][0]['expected']['morphemes']

            # --- the server reads roles as core holds them ---
            keeper = f'keeper-{uuid7()[:8]}@example.com'
            admin.users.create(keeper, 'keeper-password-1', False)
            admin.projects.add_maintainer(pid, keeper)
            assert host.is_maintainer(pid, keeper) and not host.is_maintainer(pid, reader_email)
            admin.users.delete(keeper)

            # --- but may not train ---
            with pytest.raises(RuntimeError, match=NOT_A_MAINTAINER):
                reader.messages.request_service(pid, 'trained-models', {'action': 'train', 'unit_id': gloss},
                                                timeout=30)
            # --- not even by naming an admin as the requester in the data ---
            admin_id = os.environ.get('PLAID_TEST_USER', _private_core_module().ADMIN_EMAIL)
            assert host.is_maintainer(pid, admin_id)
            with pytest.raises(RuntimeError, match=NOT_A_MAINTAINER):
                reader.messages.request_service(
                    pid, 'trained-models', {'action': 'train', 'unit_id': gloss, 'requester_id': admin_id}, timeout=30)

            # --- a maintainer moves a trained document to the held-out side and trains now ---
            moved = next(ids[f'd{i}'] for i in range(12) if ids[f'd{i}'] not in first['split']['held_out_ids'])
            admin.projects.set_config(pid, 'igt', 'trainedModelsSplit', {moved: 'held-out'})
            # --- a Train now names its one field, and one that does not is refused ---
            with pytest.raises(RuntimeError, match='Name the field to train.'):
                admin.messages.request_service(pid, 'trained-models', {'action': 'train'}, timeout=30)
            started = admin.messages.request_service(pid, 'trained-models', {'action': 'train', 'unit_id': gloss},
                                                     timeout=30)
            assert started['started'] is True
            assert host._trainings[pid][0].wait(timeout=180) == 0
            runs = home.records.runs(pid, gloss)
            assert len(runs) == 2 and runs[1]['decision'] == 'promoted'
            assert moved in runs[1]['split']['held_out_ids']
            assert moved not in runs[1]['trained_on']['documents']
            status = admin.projects.get(pid)['config']['igt']['trainedModelsStatus']
            assert moved in status['split']['heldOutDocuments']
            unit = status['units'][gloss]
            assert unit['task'] == 'gloss' and [h['trigger'] for h in unit['history']] == ['held-out-changed', 'no-model']

            # --- and puts the first model back in use ---
            entries = {h['runId']: h for h in unit['history']}
            assert entries[first['id']]['canUse'] is True
            back = admin.messages.request_service(
                pid, 'trained-models', {'action': 'use', 'unit_id': gloss, 'run_id': first['id']}, timeout=30)
            assert back == {'unitId': gloss, 'runId': first['id']}
            status = admin.projects.get(pid)['config']['igt']['trainedModelsStatus']
            assert status['units'][gloss]['model']['runId'] == first['id']
            assert [h['runId'] for h in status['units'][gloss]['history'] if h['canUse']] == [runs[1]['id']]
        finally:
            host.stop()
    finally:
        admin.projects.delete(pid)
        try:
            admin.users.delete(reader_email)
        except Exception:  # noqa: BLE001 - a private core goes away anyway
            pass


def test_an_admins_named_token_covers_every_project(core):
    """The live host runs on an admin's named API token: read as anything
    but an admin, it would stop serving every project its owner does not
    maintain."""
    from plaid_models.access import Reach, reach_of
    url, admin = core
    me = reach_of(admin).account
    token = admin.api_tokens.create(me, f'plaid-models {uuid7()[-8:]}')['token']
    assert reach_of(PlaidClient(url, token)) == Reach(me, True)


def test_a_maintainers_token_trains_and_serves_only_the_projects_its_owner_maintains(core, tmp_path, capsys):
    """train and serve on a maintainer's named API token: the project it
    maintains trains, publishes and is served, a writer's request is
    answered and Train now works, and a project where it is only a writer is
    skipped with one line and left untouched."""
    from plaid_models import cli
    from plaid_models.access import reach_of
    from plaid_models.home import Home
    from plaid_models.plugins import Plugins
    from plaid_models.serve import NOT_A_MAINTAINER, Host

    url, admin = core
    words = ['ev=house', 'gel+iyor=come+PROG', 'kedi=cat', 'su=water', 'bak+tı=look+PST']
    docs = [F.document(f'd{i}', [F.human_sentence(*[words[(i + k + j) % 5] for j in range(3)]) for k in range(2)])
            for i in range(12)]
    target = F.document('q1', [[('ev', None, 'human'), ('geliyor', None, 'human')]])
    mine, ids = seed(admin, docs + [target])
    theirs, _ = seed(admin, docs)
    keeper, member = f'keeper-{uuid7()[-8:]}@example.com', f'member-{uuid7()[-8:]}@example.com'
    admin.users.create(keeper, 'keeper-password-1', False)
    admin.users.create(member, 'member-password-1', False)
    admin.projects.add_maintainer(mine, keeper)
    admin.projects.add_writer(mine, member)
    admin.projects.add_writer(theirs, keeper)
    token = PlaidClient.login(url, keeper, 'keeper-password-1').api_tokens.create(keeper, 'plaid-models')['token']
    token_file = tmp_path / 'token'
    token_file.write_text(token)
    home_dir = tmp_path / 'home'
    gloss = ids[F.GLOSS]
    try:
        cli.main(['train', '--url', url, '--token-file', str(token_file), '--home', str(home_dir),
                  '--plugin', 'lookup'])
        said = capsys.readouterr().out
        assert f'only the projects {keeper} maintains are covered' in said
        assert said.count(f'({theirs}): skipped, {keeper} does not maintain it.') == 1
        home = Home(home_dir)
        assert {r['project_id'] for r in home.records.runs()} == {mine}
        assert admin.projects.get(mine)['config']['igt']['trainedModelsStatus']['units'][gloss]['state'] == 'ready'
        assert 'trainedModelsStatus' not in admin.projects.get(theirs)['config']['igt']

        def train_command(project_id):
            return cli.train_argv(cli.parser().parse_args(
                ['serve', '--url', url, '--token-file', str(token_file), '--home', str(home_dir),
                 '--plugin', 'lookup']), project_id)
        keeper_client = PlaidClient(url, token)
        host = Host(keeper_client, home, Plugins(), sync_client=PlaidClient(url, token), log=print,
                    train_command=train_command, reach=reach_of(keeper_client))
        try:
            assert host.sync()
            sid = f'trained-{gloss}'
            assert {s['service_id'] for s in admin.messages.discover_services(mine) if s['online']} == \
                {sid, 'trained-models'}
            assert admin.messages.discover_services(theirs) == []

            asker = PlaidClient.login(url, member, 'member-password-1')
            result = asker.messages.request_service(mine, sid, {
                'document_id': ids['q1'], 'word_token_layer_id': ids[F.WORD],
                'morpheme_token_layer_id': ids[F.MORPH], 'sentence_token_layer_id': ids[F.SENT],
                'overwrite': False}, timeout=60)
            assert result['words_written'] == 2
            with pytest.raises(RuntimeError, match=NOT_A_MAINTAINER):
                asker.messages.request_service(mine, 'trained-models', {'action': 'train', 'unit_id': gloss},
                                               timeout=30)
            started = PlaidClient.login(url, keeper, 'keeper-password-1').messages.request_service(
                mine, 'trained-models', {'action': 'train', 'unit_id': gloss}, timeout=30)
            assert started['started'] is True
            assert host._trainings[mine][0].wait(timeout=180) == 0
            assert len(home.records.runs(mine, gloss)) == 2
        finally:
            host.stop()
        # MR-SERVE H1. serve is down: the claim stays the keeper's, so the
        # keeper's own pass trains. An admin's pass from another home holds
        # no claim there: it skips the project and writes nothing.
        cli.main(['train', '--url', url, '--token-file', str(token_file), '--home', str(home_dir),
                  '--plugin', 'lookup', '--project', mine, '--now'])
        assert len(home.records.runs(mine, gloss)) == 3
        status = admin.projects.get(mine)['config']['igt']['trainedModelsStatus']
        admin_file = tmp_path / 'admin-token'
        admin_file.write_text(admin.api_tokens.create(reach_of(admin).account, f'plaid-models {uuid7()[-8:]}')['token'])
        capsys.readouterr()
        cli.main(['train', '--url', url, '--token-file', str(admin_file), '--home', str(tmp_path / 'other-home'),
                  '--plugin', 'lookup', '--project', mine])
        assert 'skipped, the model server of' in capsys.readouterr().out
        assert Home(tmp_path / 'other-home').records.runs(mine) == []
        assert admin.projects.get(mine)['config']['igt']['trainedModelsStatus'] == status
    finally:
        admin.projects.delete(mine)
        admin.projects.delete(theirs)
        for u in (keeper, member):
            try:
                admin.users.delete(u)
            except Exception:  # noqa: BLE001 - a private core goes away anyway
                pass


def test_a_maintainers_server_opens_the_control_channel_where_nothing_is_switched_on(core, tmp_path):
    """A maintainer's serve opens the control channel on a project it
    maintains with no field switched on, and on no project it does not
    maintain. Through it a reader gets the documents, and Train now is
    refused in plain words until a field is on."""
    from plaid_models.access import reach_of
    from plaid_models.home import Home
    from plaid_models.plugins import Plugins
    from plaid_models.serve import Host

    url, admin = core
    mine, mine_ids = seed(admin, [])
    theirs, _ = seed(admin, [])
    for pid in (mine, theirs):
        admin.projects.set_config(pid, 'igt', 'trainedModels', {'fields': {}})
    keeper, reader = f'keeper-{uuid7()[-8:]}@example.com', f'reader-{uuid7()[-8:]}@example.com'
    admin.users.create(keeper, 'keeper-password-1', False)
    admin.users.create(reader, 'reader-password-1', False)
    admin.projects.add_maintainer(mine, keeper)
    admin.projects.add_reader(mine, reader)
    admin.projects.add_writer(theirs, keeper)
    token = PlaidClient.login(url, keeper, 'keeper-password-1').api_tokens.create(keeper, 'plaid-models')['token']
    keeper_client = PlaidClient(url, token)
    said = []
    host = Host(keeper_client, Home(tmp_path / 'home'), Plugins(), sync_client=PlaidClient(url, token),
                log=said.append, reach=reach_of(keeper_client))
    try:
        assert host.sync() and host.sync()
        assert {s['service_id'] for s in admin.messages.discover_services(mine) if s['online']} == \
            {'trained-models'}
        assert admin.messages.discover_services(theirs) == []
        assert len([m for m in said if f'({theirs}): skipped' in m]) == 1
        asker = PlaidClient.login(url, reader, 'reader-password-1')
        assert asker.messages.request_service(mine, 'trained-models', {'action': 'documents'}, timeout=30) == {
            'unit': None, 'heldOutDocuments': [], 'updatedAt': None, 'documents': []}
        with pytest.raises(RuntimeError, match='Training is off for this field.'):
            PlaidClient.login(url, keeper, 'keeper-password-1').messages.request_service(
                mine, 'trained-models', {'action': 'train', 'unit_id': mine_ids[F.GLOSS]}, timeout=30)
    finally:
        host.stop()
        admin.projects.delete(mine)
        admin.projects.delete(theirs)
        for u in (keeper, reader):
            try:
                admin.users.delete(u)
            except Exception:  # noqa: BLE001 - a private core goes away anyway
                pass


def test_a_training_notifies_the_projects_maintainers(core, tmp_path):
    """``train`` on an admin's named token posts one notice per training to
    the project's maintainers, which they read back with ``data`` as sent."""
    from plaid_models import cli
    from plaid_models.access import reach_of

    url, admin = core
    words = ['ev=house', 'gel+iyor=come+PROG', 'kedi=cat', 'su=water', 'bak+tı=look+PST']
    docs = [F.document(f'd{i}', [F.human_sentence(*[words[(i + k + j) % 5] for j in range(3)]) for k in range(2)])
            for i in range(12)]
    pid, ids = seed(admin, docs)
    keeper = f'keeper-{uuid7()[-8:]}@example.com'
    admin.users.create(keeper, 'keeper-password-1', False)
    admin.projects.add_maintainer(pid, keeper)
    me = reach_of(admin).account
    token_file = tmp_path / 'token'
    token_file.write_text(admin.api_tokens.create(me, f'plaid-models {uuid7()[-8:]}')['token'])
    try:
        argv = ['train', '--url', url, '--token-file', str(token_file), '--home', str(tmp_path / 'home'),
                '--plugin', 'lookup', '--project', pid]
        cli.main(argv)
        cli.main(argv)  # trains nothing: no second notice
        cli.main(argv[:-2] + ['--project', pid, '--now', '--no-notify'])
        reader = PlaidClient.login(url, keeper, 'keeper-password-1')
        mine = [n for n in reader.notifications.list() if n['project'] == pid]
        assert len(mine) == 1
        [n] = mine
        assert n['kind'] == 'models.first-model'
        assert n['title'] == 'The first word analysis model for Gloss is in use'
        assert n['body'].startswith('Score: ') and n['link'].startswith(f'/igt/projects/{pid}?tab=models&training=')
        assert n['data']['task'] == 'gloss' and n['data']['unitId'] == ids[F.GLOSS]
        assert n['data']['metric'] == 'wordAccuracy' and isinstance(n['data']['score'], float)
        assert n['data']['runId'] in n['link']
        # The admin made the project, so maintains it too, and has the same one.
        assert [x['id'] for x in admin.notifications.list() if x['project'] == pid] != [n['id']]
        assert len([x for x in admin.notifications.list() if x['project'] == pid]) == 1
    finally:
        admin.projects.delete(pid)
        try:
            admin.users.delete(keeper)
        except Exception:  # noqa: BLE001 - a private core goes away anyway
            pass


# --- speech-to-text, with the length plug-in -------------------------------------------

def _silent_wav(seconds=12.0, rate=8000):
    import struct
    data = b'\0\0' * int(seconds * rate)
    return (b'RIFF' + struct.pack('<I', 36 + len(data)) + b'WAVEfmt '
            + struct.pack('<IHHIIHH', 16, 1, 1, rate, rate * 2, 2, 16) + b'data' + struct.pack('<I', len(data)) + data)


def seed_speech(client, docs):
    """F.project(alignment=True)'s layers and ``docs`` (F.speech_document
    specs, each with a recording) in a new project, speech-to-text on."""
    pid = client.projects.create(f'plaid-models live speech {uuid7()[:8]}', id=uuid7())['id']
    raw = F.project(alignment=True)
    ids = {}

    def mint(key):
        ids[key] = uuid7()
        return ids[key]

    with client.batched() as b:
        b.projects.set_config(pid, 'igt', 'initialized', True)
        for v in raw['vocabs']:
            b.vocab_layers.create(pid, v['name'], id=mint(v['id']))
            b.vocab_layers.set_config(ids[v['id']], 'igt', 'fields', v['config']['igt']['fields'])
        tl = raw['text_layers'][0]
        b.text_layers.create(pid, tl['name'], id=mint(tl['id']))
        b.text_layers.set_config(ids[tl['id']], 'plaid', 'role', 'baseline')
        parents = {F.WORD: F.SENT, F.MORPH: F.WORD}
        modes = {F.SENT: 'partitioning', F.WORD: 'non-overlapping', F.MORPH: 'any', F.ALIGN: 'non-overlapping'}
        for tk in tl['token_layers']:
            kw = {'overlap_mode': modes[tk['id']]}
            if tk['id'] in parents:
                kw['parent_token_layer_id'] = ids[parents[tk['id']]]
            b.token_layers.create(ids[tl['id']], tk['name'], id=mint(tk['id']), **kw)
            for ns, cfg in tk['config'].items():
                for k, val in cfg.items():
                    b.token_layers.set_config(ids[tk['id']], ns, k, val)
            for sl in tk['span_layers']:
                b.span_layers.create(ids[tk['id']], sl['name'], id=mint(sl['id']))
                for k, val in sl['config']['igt'].items():
                    b.span_layers.set_config(ids[sl['id']], 'igt', k, val)
        b.projects.set_config(pid, 'igt', 'trainedModels', {'fields': {ids[F.ALIGN]: True}})
        for d in docs:
            did = mint(d['id'])
            if d['id'] == 'd0':
                while hash_fraction(did) >= DEFAULTS.held_out_share:
                    did = mint(d['id'])
            b.documents.create(pid, d['name'], id=did)
            layer = d['text_layers'][0]
            text_id = mint(f'{d["id"]}:text')
            body = layer['text']['body']
            b.texts.create(ids[F.TEXT_LAYER], did, body, id=text_id)
            by = {tk['id']: tk for tk in layer['token_layers']}
            sents = by[F.SENT]['tokens']
            if sents:
                ends = [s['begin'] for s in sents[1:]] + [len(body)]
                b.tokens.bulk_create([{'id': mint(s['id']), 'token_layer_id': ids[F.SENT], 'text': text_id,
                                       'begin': (0 if i == 0 else s['begin']), 'end': e}
                                      for i, (s, e) in enumerate(zip(sents, ends))])
            for a in by[F.ALIGN]['tokens']:
                b.tokens.create(ids[F.ALIGN], text_id, a['begin'], a['end'], id=mint(a['id']),
                                metadata=a['metadata'])
    for d in docs:
        client.documents.upload_media(ids[d['id']], ('rec.wav', _silent_wav(), 'audio/wav'))
    return pid, ids


def test_speech_to_text_trains_serves_and_writes_segments(core, tmp_path):
    from plaid_models import cli
    from plaid_models.home import Home
    from plaid_models.plugins import Plugins
    from plaid_models.serve import Host

    url, admin = core
    texts = ['ev', 'geliyor', 'kedi uyuyor', 'su', 'baktı ona', 'çok güzel']

    def segs(i):
        # d0, certain to be held out, has 20: enough for the layer to be split by document.
        return [(texts[(i + k) % 6], k * 2.5, k * 2.5 + 0.5 + len(texts[(i + k) % 6]) / 6, 'human')
                for k in range(20 if i == 0 else 4)]
    docs = [F.speech_document(f'd{i}', segs(i)) for i in range(12)]
    target = F.speech_document('q1', [('benim', 0.0, 1.5, 'human')])
    pid, ids = seed_speech(admin, docs + [target])
    token_file = tmp_path / 'token'
    token_file.write_text(admin.token)
    home_dir = tmp_path / 'home'
    home_dir.mkdir()
    (home_dir / 'settings.toml').write_text('speech_minimum_segments = 10\n', encoding='utf-8')
    align = ids[F.ALIGN]
    try:
        cli.main(['train', '--url', url, '--token-file', str(token_file), '--home', str(home_dir),
                  '--plugin', 'none', '--speech-plugin', 'length', '--project', pid])
        home = Home(home_dir)
        [run] = home.records.runs(pid, align)
        assert run['status'] == 'trained' and run['decision'] == 'promoted'
        # Every segment of the twelve documents, and the target's one.
        assert run['eligible'] == 65 and run['split']['unit'] == 'document'
        unit = admin.projects.get(pid)['config']['igt']['trainedModelsStatus']['units'][align]
        assert (unit['task'], unit['layerId'], unit['mainScore'], unit['mainScoreBetter']) == \
            ('speech-to-text', align, 'cer', 'lower')

        host = Host(PlaidClient(url, admin.token), home, Plugins(), sync_client=PlaidClient(url, admin.token),
                    log=print, speaking=True)
        try:
            assert host.sync()
            sid = f'trained-{align}'
            extras = {s['service_id']: s for s in admin.messages.discover_services(pid)}[sid]['extras']
            assert extras['tasks'] == ['transcribe'] and extras['writes'] == ['transcript']
            assert extras['needs'] == ['segments']
            asker = PlaidClient(url, admin.token)
            result = asker.messages.request_service(pid, sid, {
                'document_id': ids['q1'], 'text_layer_id': ids[F.TEXT_LAYER], 'alignment_token_layer_id': align,
                'sentence_token_layer_id': ids[F.SENT], 'overwrite': False,
                'regions': [{'time_begin': 0.0, 'time_end': 1.5}, {'time_begin': 3.0, 'time_end': 5.0}]},
                timeout=60)
            assert (result['segments_transcribed'], result['segments_added'], result['segments_kept']) == (2, 1, 1)
            doc = admin.documents.get(ids['q1'], include_body=True)
            [layer] = doc['text_layers']
            [tokens] = [tk['tokens'] for tk in layer['token_layers'] if tk['id'] == align]
            mine = [t for t in tokens if 'prov' not in (t.get('metadata') or {})]
            made = [t for t in tokens if (t.get('metadata') or {}).get('prov') == 'inferred']
            assert [layer['text']['body'][t['begin']:t['end']] for t in mine] == ['benim']
            assert len(made) == 1 and made[0]['metadata']['provSource'] == f'service:{sid}'
            assert (made[0]['metadata']['timeBegin'], made[0]['metadata']['timeEnd']) == (3.0, 5.0)
            assert layer['text']['body'][made[0]['begin']:made[0]['end']] in texts
        finally:
            host.stop()
    finally:
        admin.projects.delete(pid)
