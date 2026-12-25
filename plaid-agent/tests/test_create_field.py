"""The create_field tool: a new field the user asked for, staged as a plan of
its own and created by the app with the approver's session (plaid-igt
``domain/fieldPlan.js``), then read back on approval.

The staging is checked on the fake project. What approval does is checked on
a real core with igt's own write under node (``field_page_write``): the app
writes the field through the save its Fields settings make, core decides
whether the approver may, and the approval only reads it back.
"""

import os
import re

import pytest
from fixtures import project_raw, document_raw, lexicon_raw, VOCAB, FakeClient
from live import _Session, live_client, seed  # noqa: F401 - fixture
from page_write import PageRefused, field_page_write
from test_tagset_tools import _user, declare_igt_rules

from plaid_agent.core.plan import PlanError
from plaid_agent.igt import jobapply, prompt, toolkit
from plaid_agent.igt.fields import OWN_ENTRY_FIELDS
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


def test_one_trim_rule_is_javascripts():
    """The Fields settings trim with JavaScript's trim(), and so does the
    tool: a byte order mark and an ideographic space go, a next line (U+0085)
    and a zero width space stay, as they stay in the app (REV-FIELDS-2)."""
    from plaid_agent.igt.fields import app_name
    bom, nbsp, ideo, nel, zwsp = chr(0xFEFF), chr(0xA0), chr(0x3000), chr(0x85), chr(0x200B)
    assert app_name(f'{nbsp} Remark{bom}{ideo}\n') == 'Remark'
    assert app_name(f'{nel}Remark{zwsp}') == f'{nel}Remark{zwsp}'
    ws = _ws()
    _create(ws, 'word', 'Remark' + bom)
    assert ws.ops[-1]['name'] == 'Remark'


@pytest.mark.parametrize('name', [chr(0x200B), chr(0x200B) + chr(0x2060), chr(0xFE0F)])
def test_a_name_core_takes_as_blank_is_refused(name):
    ws = _ws()
    out = _create(ws, 'word', name)
    assert 'needs a visible character' in out and ws.ops == [], out


def test_a_name_longer_than_core_takes_is_refused_counted_as_core_counts():
    from plaid_agent.igt.fields import NAME_MAX
    ws = _ws()
    assert 'at most 500 characters' in _create(ws, 'word', 'x' * (NAME_MAX + 1)) and ws.ops == []
    assert 'Planned' in _create(ws, 'word', 'x' * NAME_MAX)
    # A character outside the BMP is two UTF-16 units to core.
    astral = chr(0x10900)
    assert 'at most' in _create(ws, 'sentence', astral * (NAME_MAX // 2 + 1))
    assert 'Planned' in _create(ws, 'sentence', astral * (NAME_MAX // 2))


def test_names_are_the_same_as_the_app_compares_them():
    """plaid-igt sameNameIgnoringCase: composed, then lower-cased, so
    "STRASSE" is not "Straße" there, nor here (REV-FIELDS-5)."""
    from plaid_agent.igt.fields import same_name
    assert same_name('Gloss', 'GLOSS') and same_name('Cafe' + chr(0x301), 'CAF' + chr(0xC9))
    assert not same_name('Straße', 'STRASSE')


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


def test_the_apps_own_entry_fields_are_the_apps():
    src = open(os.path.join(os.path.dirname(__file__), '../../plaid-igt/src/domain/vocabFieldLabels.js'),
               encoding='utf-8').read()
    shown = dict(re.findall(r"(\w+): msg\('([^']*)'\)", src.split('const SHOWN = {')[1].split('};')[0]))
    # Left out there too: any field may hold the Status role.
    del shown['status']
    assert shown == OWN_ENTRY_FIELDS


@pytest.mark.parametrize('typed, key, label', [
    ('POS', 'pos', 'POS'), ('pos', 'pos', 'POS'), ('Definition', 'definition', 'Definition'),
    ('lexeme form', 'lexemeForm', 'Lexeme Form'), ('Part of speech', 'Part of speech', 'Part of speech')])
def test_a_built_in_entry_field_is_staged_under_its_own_key(typed, key, label):
    ws = _ws()
    lex = ws.project.vocabs[0]
    lex['fields'] = [f for f in lex['fields'] if f['name'] in ('morphType', 'gloss')]
    assert 'Planned' in _create(ws, 'entry', typed)
    assert ws.ops == [{'kind': 'create_field', 'owner': lex['id'], 'scope': None, 'name': key,
                       'label': f'New entry field "{label}" in the lexicon "{lex["name"]}"'}]


def test_a_built_in_entry_field_held_under_its_label_is_not_added_again():
    ws = _ws()
    lex = ws.project.vocabs[0]
    lex['fields'] = [{**lex['fields'][0], 'name': 'Lexeme Form'}]
    assert 'already has an entry field "Lexeme Form"' in _create(ws, 'entry', 'Lexeme form')
    assert ws.ops == []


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


def test_an_entry_field_typed_pos_is_stored_as_the_apps_own(proj):
    """The field the lexicon's Fields table adds for "POS": the key `pos`
    with its role, and no second field called "POS"."""
    ws = _ws_of(proj)
    lexicon = ws.project.vocab(None)['id']
    fields = proj.client.vocab_layers.get(lexicon)['config']['igt']['fields']
    proj.client.vocab_layers.set_config(lexicon, 'igt', 'fields', {k: v for k, v in fields.items() if k != 'pos'})
    try:
        ws = _ws_of(proj)
        assert 'Planned' in _create(ws, 'entry', 'POS')
        assert field_page_write(proj.client, proj.project_id, ws.ops) is True
        stored = proj.client.vocab_layers.get(lexicon)['config']['igt']['fields']
        assert stored['pos']['role'] == 'pos' and 'POS' not in stored, stored
        assert execute_plan(proj.client, ws.ops, source='test', label='fields', project=ws.project) == {
            'new fields': 1}
    finally:
        proj.client.vocab_layers.set_config(lexicon, 'igt', 'fields', fields)


def test_a_name_with_a_trailing_byte_order_mark_is_read_back(proj):
    """Staged trimmed, written as staged, so the read-back finds it
    (REV-FIELDS-2)."""
    ws = _ws_of(proj)
    _create(ws, 'word', 'Remark' + chr(0xFEFF))
    assert field_page_write(proj.client, proj.project_id, ws.ops) is True
    assert _span_layer(proj, 'Word', 'Remark') is not None
    assert execute_plan(proj.client, ws.ops, source='test', label='fields', project=ws.project) == {
        'new fields': 1}


@pytest.mark.parametrize('name, said', [('x' * 600, 'Name is too long'), (chr(0x200B), 'Name cannot be blank')])
def test_a_name_core_refuses_at_approval_is_said_plainly(proj, name, said):
    """A plan staged before the tool refused such names: core's own
    sentence, without the request's address (REV-FIELDS-4)."""
    op = {'kind': 'create_field', 'owner': 'project', 'scope': 'Word', 'name': name, 'label': 'x'}
    with pytest.raises(PageRefused) as e:
        field_page_write(proj.client, proj.project_id, [op])
    message = str(e.value)
    assert e.value.status == 400 and message.startswith(said) and message.endswith('. Nothing was written.')
    assert 'http' not in message and 'HTTP' not in message, message


def test_a_field_made_by_hand_before_approval_settles_in_force(proj):
    from plaid_agent.core.page_writes import IN_FORCE
    from test_page_written_approval import _applied, _ask, _item, _ready, _seed
    ws = _ws_of(proj)
    _create(ws, 'word', 'Note')
    plan = ws.plan_payload()
    store = _seed(proj, plan)
    assert field_page_write(proj.client, proj.project_id, ws.ops) is True  # by hand
    assert _ready(_ask(proj, plan, preflight=True))
    h = _ask(proj, plan, request_id='r10')  # the page found nothing to write
    assert _applied(h) and h.done[0]['message'] == IN_FORCE and h.done[0]['applied'] == 0, (h.errors, h.done)
    assert _item(store)[0]['status'] == 'applied'


def test_the_preflight_asks_an_entry_field_of_the_lexicons_home_project(proj):
    """A writer of the lexicon's home project, and a maintainer of a
    project the lexicon is lent to, are both refused (REV-FIELDS-7)."""
    from test_page_written_approval import _ask, _seed
    admin = proj.client
    lexicon = admin.vocab_layers.get(_ws_of(proj).project.vocab(None)['id'])['name']
    _user(admin, 'entry-writer@x.org')
    admin.projects.add_writer(proj.project_id, 'entry-writer@x.org')
    writer = _user(admin, 'entry-writer@x.org')
    ws = _ws_of(proj)
    _create(ws, 'entry', 'Etymology')
    plan = ws.plan_payload()
    _seed(proj, plan, user='entry-writer@x.org', client=writer)
    h = _ask(proj, plan, user='entry-writer@x.org', client=writer, preflight=True)
    assert h.errors == [f'Only a maintainer of the project the lexicon "{lexicon}" belongs to may approve new fields '
                        'in that lexicon. Nothing was written.'], (h.errors, h.done)
    other = admin.projects.create('igt-agent new field lending project')
    lent = admin.vocab_layers.create(other['id'], 'Lent lexicon')
    admin.projects.link_vocab(proj.project_id, lent['id'])
    try:
        _user(admin, 'entry-maint@x.org')
        admin.projects.add_maintainer(proj.project_id, 'entry-maint@x.org')
        maintainer = _user(admin, 'entry-maint@x.org')
        # The tool refuses a lent lexicon, so the op is staged by hand, as a
        # plan staged before the lexicon was lent would hold it.
        ws = _ws_of(proj)
        ws.add_op({'kind': 'create_field', 'owner': lent['id'], 'scope': None, 'name': 'Etymology',
                   'label': 'New entry field "Etymology" in the lexicon "Lent lexicon"'})
        plan = ws.plan_payload()
        _seed(proj, plan, conv_id='c2', user='entry-maint@x.org', client=maintainer)
        h = _ask(proj, plan, conv_id='c2', user='entry-maint@x.org', client=maintainer, preflight=True)
        assert h.errors == ['Only a maintainer of the project the lexicon "Lent lexicon" belongs to may approve new '
                            'fields in that lexicon. Nothing was written.'], (h.errors, h.done)
    finally:
        admin.projects.unlink_vocab(proj.project_id, lent['id'])
        admin.projects.delete(other['id'])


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
