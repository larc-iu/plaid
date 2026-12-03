"""A search over a document that was changed while the turn ran says so. The
engine answers from the document as it is, and the hits are printed from the
document as the turn first loaded it, so a hit on a token made since had no
place and was dropped in silence: on prod (2026-12-03) a person ran Tokenize
during a three-minute model call, and four searches for a word in the text
answered "No hits in word forms." """
from fixtures import BODY, TEXT_ID, VOCAB, WORD_LAYER, document_raw, lexicon_raw, project_raw
from live import live_client, seed  # noqa: F401 - fixture

from plaid_agent.igt.project import load_project
from plaid_agent.igt.workspace import Workspace
from plaid_agent.igt.toolkit import call_tool


def test_a_hit_on_a_token_made_during_the_turn_is_reported(live_client):
    s = seed(live_client, project_raw(), {'d1': document_raw()}, {VOCAB: lexicon_raw()},
             name='igt-agent search changed document')
    try:
        w = Workspace(s.client, load_project(s.client, s.project_id))
        form = BODY[11:16]
        before = call_tool(w, 'search', {'pattern': form})
        assert before.startswith('1 hit'), before
        # Another writer makes the word again, as Tokenize does.
        s.client.tokens.bulk_delete([s.ids['w-3']])
        s.client.tokens.bulk_create([{'token_layer_id': s.ids[WORD_LAYER], 'text': s.ids[TEXT_ID],
                                      'begin': 11, 'end': 16}])
        after = call_tool(w, 'search', {'pattern': form})
        assert 'No hits' not in after, after
        assert '1 hit in' in after and 'cannot be shown: the document was changed while this turn ran' in after, after
        # A new turn reads the document as it is.
        fresh = Workspace(s.client, load_project(s.client, s.project_id))
        assert call_tool(fresh, 'search', {'pattern': form}).startswith('1 hit'), 'a new turn'
    finally:
        s.delete()
