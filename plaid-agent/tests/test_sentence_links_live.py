"""sentence_links on a real core, approved through the assistant service:
the link the plan makes, relabels and removes reads back from the server
as the app reads it, with the span on each sentence made once and left in
place when the link goes, and one plan reverses a link.

Runs on the session's core (``live.py``), or the one PLAID_TEST_URL names."""

from fixtures import SENT_LAYER, document_raw
from igt_rules_live import base_project, seeded, workspace
from live import _skip_or_fail, login
from rule_plan_model import approve

from plaid_agent.igt.toolkit import call_tool

LABELS = ['ungrammatical form of', 'paraphrase of']


def _client():
    try:
        return login()
    except Exception as e:  # noqa: BLE001
        _skip_or_fail(f'no core: {e}')


def _with_link_layers(c, s):
    """The two layers plaid-igt's setup makes, with their marks and rules."""
    sent = s.ids[SENT_LAYER]
    ends = c.span_layers.create(sent, 'Sentence link ends')['id']
    c.span_layers.set_config(ends, 'igt', 'sentenceLinks', 'ends')
    c.span_layers.set_constraints(ends, 'igt', [{'type': 'single-span'}])
    links = c.relation_layers.create(ends, 'Sentence links')['id']
    c.relation_layers.set_config(links, 'igt', 'sentenceLinks', 'links')
    c.relation_layers.set_config(links, 'igt', 'labels', LABELS)
    c.relation_layers.set_constraints(links, 'igt', [{'type': 'value-set', 'values': LABELS}])
    return ends, links


def _links(c, s):
    """The document's links as (source sentence, target sentence, label), and its ends."""
    ws = workspace(c, s)
    doc = ws.doc(s.ids['d1'])
    links = {(l.source, l.target, l.label) for x in doc.sentences for l in x.links}
    return sorted(links), [x.link_end for x in doc.sentences]


def test_a_link_is_made_relabelled_and_removed_through_approval():
    c = _client()
    s, _ = seeded(c, base_project(), [document_raw()], name='sentence links live')
    try:
        _with_link_layers(c, s)
        ws = workspace(c, s)
        doc = s.ids['d1']
        out = call_tool(ws, 'sentence_links', {'action': 'link', 'document': doc, 'sentence': 's2', 'other': 's1',
                                               'label': 'paraphrase of'})
        assert out.startswith('Planned 1 change'), out
        assert ws.plan_payload()['stamp_choice'] is False
        _, h, _ = approve(c, s.project_id, ws)
        assert h.errors == [], h.errors
        links, ends = _links(c, s)
        assert links == [(2, 1, 'paraphrase of')] and all(ends)
        raw = c.documents.get(doc, include_body=True)
        rels = [r for tl in raw['text_layers'] for tk in tl['token_layers'] for sl in tk.get('span_layers') or []
                for rl in sl.get('relation_layers') or [] for r in rl.get('relations') or []]
        assert [r.get('metadata') or {} for r in rels] == [{}]

        ws = workspace(c, s)
        call_tool(ws, 'sentence_links', {'action': 'relabel', 'document': doc, 'sentence': 's1', 'other': 's2',
                                         'label': 'ungrammatical form of'})
        approve(c, s.project_id, ws)
        assert _links(c, s)[0] == [(2, 1, 'ungrammatical form of')]

        ws = workspace(c, s)
        call_tool(ws, 'sentence_links', {'action': 'unlink', 'document': doc, 'sentence': 's2', 'other': 's1'})
        approve(c, s.project_id, ws)
        # The ends stay, holding no link (REV-SENTLINK F3).
        links, ends = _links(c, s)
        assert links == [] and all(ends)
    finally:
        s.delete()


def test_one_plan_reverses_a_link():
    """Unlink then link the same pair the other way, in one plan: the
    unlink leaves the ends the link names (REV-SENTLINK F3)."""
    c = _client()
    s, _ = seeded(c, base_project(), [document_raw()], name='sentence links live reverse')
    try:
        _with_link_layers(c, s)
        doc = s.ids['d1']
        ws = workspace(c, s)
        call_tool(ws, 'sentence_links', {'action': 'link', 'document': doc, 'sentence': 's2', 'other': 's1',
                                         'label': 'paraphrase of'})
        approve(c, s.project_id, ws)
        ws = workspace(c, s)
        call_tool(ws, 'sentence_links', {'action': 'unlink', 'document': doc, 'sentence': 's2', 'other': 's1'})
        out = call_tool(ws, 'sentence_links', {'action': 'link', 'document': doc, 'sentence': 's1', 'other': 's2',
                                               'label': 'ungrammatical form of'})
        assert out.startswith('Planned'), out
        _, h, _ = approve(c, s.project_id, ws)
        assert h.errors == [], h.errors
        assert _links(c, s)[0] == [(1, 2, 'ungrammatical form of')]
    finally:
        s.delete()
