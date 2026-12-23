"""A word's features are matched one Key=Value at a time, as each is stored
and as the query engine reads them, whether or not a document is named."""

from plaid_agent.ud.project import load_project
from plaid_agent.ud.toolkit import call_tool
from plaid_agent.ud.tools import Workspace
from ud_fixtures import PID, FakeClient, document_raw, project_raw


def _ws():
    client = FakeClient(project=project_raw(), documents={'ud1': document_raw()})
    return Workspace(client, load_project(client, PID))


def run(ws, name, **args):
    return call_tool(ws, name, {'document': 'Viaje', **args})


def test_one_feature_of_a_bundle_is_found_whole():
    """vamos holds Mood=Ind and Number=Plur: a whole match read them as one
    string and found neither."""
    out = run(_ws(), 'search', field='features', pattern='Number=Plur', whole=True)
    assert 's1.w1' in out and 'Mood=Ind|Number=Plur' in out, out
    out = run(_ws(), 'search', field='features', pattern='^Number=', regex=True)
    assert 's1.w1' in out, out


def test_nothing_is_found_across_two_features():
    out = run(_ws(), 'search', field='features', pattern='Ind|Number')
    assert 's1.w1' not in out, out


def test_a_word_with_no_feature_is_missing_them_and_one_with_some_is_not():
    out = run(_ws(), 'worklist', kind='missing', field='features')
    assert 's1.w2' in out and 's1.w1' not in out, out
