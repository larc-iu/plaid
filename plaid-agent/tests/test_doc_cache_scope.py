"""The parsed-document cache is shared by every turn of a process, and a
document id at one version is not one document everywhere: two servers, or
two copies of one database, hold different content under it, and a database
restored from a backup brings back versions the cache has seen. A parse is
cached under the server, the version and the time of the last write, so none
of these is ever served another's document (bench note 6)."""

import pytest

from fixtures import FakeClient as IgtClient, document_raw as igt_document, fake_ws
from ud_fixtures import PID, document_raw, ud_client

from plaid_agent.ud import workspace as ud_workspace
from plaid_agent.ud.project import load_project
from plaid_agent.ud.workspace import Workspace


@pytest.fixture
def ud_cache():
    ud_workspace._DOC_CACHE.clear()
    yield ud_workspace._DOC_CACHE
    ud_workspace._DOC_CACHE.clear()


def _client(base_url, modified='2026-10-01T10:00:00Z'):
    raw = document_raw()
    raw['time_modified'] = modified
    c = ud_client(documents={'ud1': raw})
    c.no_doc_cache = False
    c.base_url = base_url
    return c


def _doc(c):
    return Workspace(c, load_project(c, PID)).doc('Viaje')


def test_a_turn_on_the_same_server_reuses_the_parse(ud_cache):
    c = _client('http://one:8085')
    assert _doc(c) is _doc(c)


def test_another_server_with_the_same_id_and_version_reads_its_own(ud_cache):
    a = _doc(_client('http://one:8085'))
    b = _doc(_client('http://two:8085'))
    assert a is not b


def test_a_restored_database_written_again_is_read_afresh(ud_cache):
    before = _doc(_client('http://one:8085', modified='2026-10-01T10:00:00Z'))
    # Restored to an older backup, then written back up to the same version.
    after = _doc(_client('http://one:8085', modified='2026-10-05T09:30:00Z'))
    assert after is not before


def test_a_version_a_query_answered_takes_the_listing_time_or_is_not_cached(fresh_document_cache):
    c = IgtClient()
    c.no_doc_cache = False
    raw = igt_document()
    raw['time_modified'] = '2026-10-01T10:00:00Z'
    c._documents['d1'] = raw
    w = fake_ws(c)
    listed = w._version_of(w.documents()[0])
    assert w._version_of({'id': 'd1', 'version': raw['version']}) == listed
    assert listed.server == c.base_url and listed.modified == '2026-10-01T10:00:00Z'
    # Moved on since the listing: nothing to tell a restored copy apart by.
    assert w._version_of({'id': 'd1', 'version': raw['version'] + 1}) is None
    assert w._version_of({'version': raw['version']}) is None


def _igt(c):
    from plaid_agent.igt.project import load_project as load
    from plaid_agent.igt.workspace import Workspace as Igt
    return Igt(c, load(c, 'p1'))


def _igt_client():
    c = IgtClient()
    c.no_doc_cache = False
    raw = igt_document()
    raw['time_modified'] = '2026-10-01T10:00:00Z'
    c._documents[raw['id']] = raw
    return c


def _word_layer(c):
    return next(t for x in c.project['text_layers'] for t in x['token_layers']
                if (t.get('config') or {}).get('plaid', {}).get('role') == 'word')


def test_a_changed_ignored_tokens_rule_is_read_by_at_once(fresh_document_cache):
    """No document version moves for a setting. "Word 2" has to be the word
    the editor numbers 2 under the rule the project has now."""
    c = _igt_client()
    before = [w.surface for w in _igt(c).doc('Text 1').sentences[0].words]
    assert _igt(c).doc('Text 1') is _igt(c).doc('Text 1'), 'an unchanged project reuses the parse'
    _word_layer(c)['config']['plaid']['ignoredTokens'] = {'type': 'blacklist', 'blacklist': [before[0]]}
    after = [w.surface for w in _igt(c).doc('Text 1').sentences[0].words]
    assert after[0] == before[1] and before[0] not in after


def test_a_renamed_field_is_read_under_its_new_name(fresh_document_cache):
    c = _igt_client()
    _igt(c).doc('Text 1')
    layer = next(s for s in _word_layer(c)['span_layers'])
    was, layer['name'] = layer['name'], 'Renamed'
    w = _igt(c)
    words = [x for s in w.doc('Text 1').sentences for x in s.words]
    assert not any(was in x.fields for x in words)
