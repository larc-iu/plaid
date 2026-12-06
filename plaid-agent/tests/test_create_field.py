"""The create_field tool: a new field the user asked for, staged as a plan of
its own and created by the app with the approver's session (plaid-igt
``domain/fieldPlan.js``), then read back on approval.

The staging is checked on the fake project. What approval does is checked on
a real core with igt's own write under node (``field_page_write``): the app
writes the field through the save its Fields settings make, core decides
whether the approver may, and the approval only reads it back.
"""

import pytest
from fixtures import project_raw, document_raw, lexicon_raw, VOCAB, FakeClient
from live import _Session, live_client, seed  # noqa: F401 - fixture
from page_write import PageRefused, field_page_write
from test_tagset_tools import _user, declare_igt_rules

from plaid_agent.core.plan import PlanError
from plaid_agent.igt import jobapply, prompt, toolkit
from plaid_agent.igt.plan import KIND, SETTINGS_KINDS, execute_plan
from plaid_agent.igt.project import load_project
from plaid_agent.igt.toolkit import call_tool
from plaid_agent.igt.workspace import Workspace


def _ws():
    return Workspace(FakeClient(), load_project(FakeClient(), 'p1'))


def _create(ws, scope, name, **more):
    return call_tool(ws, 'create_field', {'scope': scope, 'name': name, **more})


# --- staging -------------------------------------------------------------------------

def test_the_schema_is_one_short_tool_with_a_scope():
    schema = next(t for t in toolkit.TOOLS if t['function']['name'] == 'create_field')
    assert len(schema['function']['description']) < 400
    assert schema['function']['parameters']['properties']['scope']['enum'] == ['word', 'morpheme', 'sentence',
                                                                              'entry']
    assert 'create_field' in toolkit.WRITE_TOOLS
    assert 'only when the user asks' in schema['function']['description'].lower()


def test_it_is_settings_staged_for_the_app():
    assert KIND['create_field'].stage == 'app' and 'create_field' in SETTINGS_KINDS


def test_a_project_field_is_staged_with_its_scope_and_name():
    ws = _ws()
    out = _create(ws, 'word', 'Note')
    assert 'Planned 1 change' in out and 'Approval creates it' in out and 'later message' in out
    assert ws.ops == [{'kind': 'create_field', 'owner': 'project', 'scope': 'Word', 'name': 'Note',
                       'label': 'New Word field "Note"'}]
    _create(ws, 'Sentence', 'Comment')
    assert ws.ops[-1]['scope'] == 'Sentence' and ws.ops[-1]['label'] == 'New Sentence field "Comment"'


def test_a_name_is_composed_and_trimmed_as_the_app_stores_it():
    ws = _ws()
    _create(ws, 'morpheme', '  Café ')
    assert ws.ops[-1]['name'] == 'Café' and ws.ops[-1]['scope'] == 'Morpheme'


def test_a_name_the_scope_has_in_any_case_is_refused():
    ws = _ws()
    out = _create(ws, 'word', 'gloss')
    assert 'already has a Word field "Gloss"' in out and ws.ops == []
    # Another scope may have it, as the app allows.
    assert 'Planned' in _create(ws, 'sentence', 'Gloss')


def test_the_same_field_asked_twice_is_one_change():
    ws = _ws()
    _create(ws, 'word', 'Note')
    _create(ws, 'word', 'note')
    assert [op['name'] for op in ws.ops] == ['note']


def test_an_entry_field_names_its_lexicon():
    ws = _ws()
    lex = ws.project.vocabs[0]
    out = _create(ws, 'entry', 'Etymology')
    assert 'Planned' in out
    assert ws.ops == [{'kind': 'create_field', 'owner': lex['id'], 'scope': None, 'name': 'Etymology',
                       'label': f'New entry field "Etymology" in the lexicon "{lex["name"]}"'}]


@pytest.mark.parametrize('name, said', [('Examples', 'reserved name'), ('POS', 'already has an entry field "pos"')])
def test_an_entry_field_that_cannot_be_is_refused(name, said):
    ws = _ws()
    out = _create(ws, 'entry', name)
    assert said in out and ws.ops == []


def test_a_borrowed_lexicon_is_refused():
    ws = _ws()
    ws.project.vocabs[0]['borrowed'] = True
    out = _create(ws, 'entry', 'Etymology')
    assert 'belongs to another project' in out and ws.ops == []


def test_a_lexicon_goes_with_the_entry_scope_only():
    ws = _ws()
    out = _create(ws, 'word', 'Note', lexicon='Lexicon')
    assert 'scope "entry" only' in out and ws.ops == []


def test_a_requester_who_maintains_nothing_is_refused_before_anything_is_planned():
    ws = _ws()
    ws.requester_id = 'someone@x'
    ws.requester_is_admin = lambda: False
    out = _create(ws, 'word', 'Note')
    assert 'Only a Maintainer of this project' in out and ws.ops == []


def test_a_new_field_is_a_plan_of_its_own():
    ws = _ws()
    call_tool(ws, 'set_field', {'document': 'Text 1', 'refs': ['s1.w1'], 'field': 'Gloss', 'value': 'x'})
    out = _create(ws, 'word', 'Note')
    assert 'A new field is a plan of its own' in out and all(op['kind'] != 'create_field' for op in ws.ops)
    # Apart from tagset changes too, in both orders.
    ws = _ws()
    call_tool(ws, 'tagsets', {'action': 'edit', 'tagset': 'Leipzig', 'changes': {'add': ['NOM']}})
    out = _create(ws, 'word', 'Note')
    assert 'A new field is a plan of its own' in out and [op['kind'] for op in ws.ops] == ['set_tagset']
    ws = _ws()
    _create(ws, 'word', 'Note')
    out = call_tool(ws, 'tagsets', {'action': 'edit', 'tagset': 'Leipzig', 'changes': {'add': ['NOM']}})
    assert 'A new field is a plan of its own' in out and [op['kind'] for op in ws.ops] == ['create_field']
    out = call_tool(ws, 'set_field', {'document': 'Text 1', 'refs': ['s1.w1'], 'field': 'Gloss', 'value': 'x'})
    assert 'A new field is a plan of its own' in out and [op['kind'] for op in ws.ops] == ['create_field'], out


# --- never in a job ------------------------------------------------------------------

def test_a_job_is_never_offered_the_tool_and_lists_one_as_proposed():
    assert 'create_field' in toolkit.JOB_LEFT_OUT
    assert 'create_field' in jobapply.SETUP_KINDS
    assert 'create_field' not in prompt.JOB_SYSTEM and 'NEW FIELD' not in prompt.JOB_SYSTEM


def test_a_job_workspace_refuses_it_from_code():
    from plaid_agent.igt.job import JobWorkspace
    from plaid_agent.igt.fields import t_create_field
    from plaid_agent.core.tools import ToolError
    ws = JobWorkspace(FakeClient(), load_project(FakeClient(), 'p1'))
    with pytest.raises(ToolError) as e:
        t_create_field(ws, 'word', 'Note')
    assert 'A job does not create fields' in str(e.value) and ws.ops == []
    out = toolkit.job_piece_call(ws, 'create_field', {'scope': 'word', 'name': 'Note'})
    assert ws.ops == [], out


def test_the_chat_prompt_says_only_when_asked():
    assert '- A NEW FIELD ONLY WHEN ASKED.' in prompt.SYSTEM and 'own initiative' in prompt.SYSTEM


def test_with_morphemes_off_no_morpheme_field_is_offered_or_planned():
    """A morpheme field would turn morphemes back on in the app, which only
    the settings switch does."""
    from test_morphemes_off import ws as off_ws
    from plaid_agent.igt.project import MORPHEMES_OFF
    w = off_ws()
    tool = next(t for t in toolkit.tools_for(w) if t['function']['name'] == 'create_field')
    assert tool['function']['parameters']['properties']['scope']['enum'] == ['word', 'sentence', 'entry']
    out = _create(w, 'morpheme', 'Note')
    assert MORPHEMES_OFF in str(out) and w.ops == [], out

@pytest.fixture
def proj(live_client):
    s = seed(live_client, project_raw(), {'d1': document_raw()}, {VOCAB: lexicon_raw()},
             name='igt-agent new field test')
    declare_igt_rules(s)
    yield s
    s.delete()


def _ws_of(s, client=None):
    c = client or s.client
    return Workspace(c, load_project(c, s.project_id))


def _span_layer(s, scope, name):
    p = s.client.projects.get(s.project_id)
    return next((sl for tl in p['text_layers'] for tk in tl['token_layers'] for sl in tk.get('span_layers') or []
                 if sl['name'] == name and ((sl.get('config') or {}).get('igt') or {}).get('scope') == scope), None)


def test_approval_reads_back_the_field_the_app_made_and_a_later_turn_fills_it(proj):
    ws = _ws_of(proj)
    _create(ws, 'word', 'Gloss (nl)')
    with pytest.raises(PlanError) as e:
        execute_plan(proj.client, ws.ops, source='test', label='fields', project=ws.project)
    assert 'Approve it from the app' in str(e.value) and _span_layer(proj, 'Word', 'Gloss (nl)') is None
    assert field_page_write(proj.client, proj.project_id, ws.ops) is True
    layer = _span_layer(proj, 'Word', 'Gloss (nl)')
    # As the Fields settings make it: its language from its name, its
    # rules declared.
    assert layer['config']['igt']['lang'] == 'nl'
    assert {'type': 'single-span'} in (layer.get('constraints') or {}).get('igt')
    assert execute_plan(proj.client, ws.ops, source='test', label='fields', project=ws.project) == {
        'new fields': 1}
    # Sent again after a lost answer: nothing is made twice.
    assert field_page_write(proj.client, proj.project_id, ws.ops) is False
    # The next turn loads the project with the field in it, and fills it.
    later = _ws_of(proj)
    out = call_tool(later, 'set_field', {'document': 'Text 1', 'refs': ['s1.w1'], 'field': 'Gloss (nl)',
                                         'value': 'hond'})
    assert 'Planned' in out, out
    assert later.ops[-1]['layer_id'] == layer['id']


def test_an_entry_field_is_added_to_the_lexicon(proj):
    ws = _ws_of(proj)
    _create(ws, 'entry', 'Etymology')
    field_page_write(proj.client, proj.project_id, ws.ops)
    vocab = proj.client.vocab_layers.get(ws.ops[0]['owner'])
    fields = vocab['config']['igt']['fields']
    assert fields['Etymology'] == {'inline': False}
    assert execute_plan(proj.client, ws.ops, source='test', label='fields', project=ws.project) == {
        'new fields': 1}


def test_a_writer_is_refused_by_the_preflight_and_by_core(proj):
    from test_page_written_approval import _ask, _seed
    admin = proj.client
    _user(admin, 'field-writer@x.org')
    admin.projects.add_writer(proj.project_id, 'field-writer@x.org')
    writer = _user(admin, 'field-writer@x.org')
    # Planned by a maintainer's turn, approved by a writer.
    ws = _ws_of(proj)
    _create(ws, 'word', 'Note')
    plan = ws.plan_payload()
    _seed(proj, plan, user='field-writer@x.org', client=writer)
    h = _ask(proj, plan, user='field-writer@x.org', client=writer, preflight=True)
    assert h.errors == ['Only a maintainer of this project may approve new fields in it. Nothing was written.'], \
        (h.errors, h.done)
    # The app's own write is refused by core, plainly, and writes nothing.
    with pytest.raises(PageRefused) as e:
        field_page_write(writer, proj.project_id, ws.ops)
    assert e.value.status == 403 and str(e.value) == 'Only a maintainer may create these fields. Nothing was written.'
    assert _span_layer(proj, 'Word', 'Note') is None


def test_the_page_write_lands_in_the_plans_own_operation(proj):
    from test_service_flow import _service
    ws = _ws_of(proj)
    _create(ws, 'sentence', 'Comment')
    plan = ws.plan_payload()
    field_page_write(proj.client, proj.project_id, ws.ops,
                     {'message': 'Assistant: 1 new field', 'kind': 'assistant-plan',
                      'ref': f'conv:c1/plan:{plan["id"]}/service:igt:assist:fake'})
    assert _service().page_operation_wrote(proj.client, proj.project_id, ws.ops, plan['id'], None) is True
    assert _service().page_wrote(proj.client, proj.project_id, ws.ops) == {'new fields': 1}
    assert _span_layer(proj, 'Sentence', 'Comment') is not None
