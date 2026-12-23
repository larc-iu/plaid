"""set_words respells in place when the count of words stays, as the editor's
``setWordMorphemes`` / ``_respellWords`` do, refuses a call that changes
nothing, and says on the card what a real reshape discards. set_head never
leaves a sentence with two roots. The fixture: "Vamos al mar." with "al" =
a (ADP, case) + el (DET, det), and Vamos the root."""

import pytest

from plaid_agent.ud.plan import execute_plan
from plaid_agent.ud.project import load_project
from plaid_agent.ud.toolkit import call_tool
from plaid_agent.ud.tools import Workspace
from ud_fixtures import FORM, PID, document_raw, ud_client


@pytest.fixture
def ws():
    client = ud_client()
    return Workspace(client, load_project(client, PID))


def run(ws, name, **args):
    return call_tool(ws, name, args)


def test_respelling_one_word_of_a_multiword_token_keeps_both_words_and_their_annotation(ws):
    out = run(ws, 'set_words', document='Viaje', ref='s1.w2-3', forms=['a', 'él'])
    assert out.startswith('Planned respelling "al" in s1 as "a" + "él"'), out
    [op] = ws.ops
    assert op['kind'] == 'set_span' and op['field'] == 'form' and op['layer_id'] == FORM
    assert (op['token_id'], op['span_id'], op['value']) == ('uw-2b', 'sp-f2b', 'él')
    assert op['label'] == 'form "el" → "él"' and op['ref'] == 's1.w3'
    c = ws.client
    counts = execute_plan(c, ws.ops, source='s', label='l', project=ws.project)
    assert counts == {'field values': 1}
    # Nothing deleted, nothing made: the words, their lemmas, tags and arcs stay.
    assert not c.payloads('tokens.bulk_delete') and not c.payloads('tokens.bulk_create')
    assert not [k for k, _ in c.writes if k.startswith('relations.')]
    assert c.updates('spans') == [('sp-f2b', 'él')]


def test_a_set_words_that_changes_nothing_is_refused(ws):
    for ref, forms in (('s1.w1', ['Vamos']), ('s1.w2-3', ['a', 'el'])):
        out = run(ws, 'set_words', document='Viaje', ref=ref, forms=forms)
        assert out.startswith('Error: Nothing to change'), out
    assert ws.ops == []


def test_a_reshape_says_on_its_row_what_it_discards_and_flags_the_arcs_it_takes(ws):
    run(ws, 'set_words', document='Viaje', ref='s1.w4', forms=['ma', 'r'])
    [op] = ws.ops
    # mar's lemma and UPOS, its obl head and the case and det arcs it heads.
    assert op['label'] == '"mar" becomes "ma" + "r" (discards 2 annotation value(s) and 3 dependencies)'
    payload = ws.plan_payload()
    [stored] = payload['ops']
    assert stored.get('replaces_work')
    assert set(op['relation_ids']) == {'r-2a', 'r-2b', 'r-3'}


def _al_with(form, form_text):
    """The fixture with "al" holding the form an import gave it."""
    raw = document_raw()
    al = next(t for t in raw['text_layers'][0]['token_layers'][1]['tokens'] if t['id'] == 'ut-2')
    al['metadata'] = {'form': form, 'formText': form_text}
    client = ud_client(documents={'ud1': raw})
    return Workspace(client, load_project(client, PID))


@pytest.mark.parametrize('form_text, forms, patch', [
    # Given for the text as it is: it stays, however the token divides.
    ('al', ['a', 'l', 'l'], None),
    # Given for another text, or on a token back to one word: both keys go.
    ('ol', ['a', 'l', 'l'], [{'op': 'set', 'path': ['form'], 'value': 'al'},
                             {'op': 'delete', 'path': ['formText']}]),
    ('al', ['al'], [{'op': 'delete', 'path': ['form']}, {'op': 'delete', 'path': ['formText']}]),
])
def test_the_form_an_import_gave_a_token_outlives_a_change_to_its_words(form_text, forms, patch):
    ws = _al_with('AL', form_text)
    assert run(ws, 'set_words', document='Viaje', ref='s1.w2-3', forms=forms).startswith('Planned')
    execute_plan(ws.client, ws.plan_payload()['ops'], source='s', label='l', project=ws.project)
    assert [p[1] for p in ws.client.patches('tokens')] == ([patch] if patch else [])


def test_a_second_root_is_refused_unless_the_old_root_is_given_a_head(ws):
    out = run(ws, 'set_head', document='Viaje', ref='s1.w4', head=0)
    assert 's1.w1 ("Vamos") is the root of s1, and a sentence has one' in out and 'old_root_head' in out
    assert ws.ops == []
    out = run(ws, 'set_head', document='Viaje', ref='s1.w4', head=0, old_root_head=4, old_root_deprel='acl')
    assert out.startswith('Planned'), out
    assert [(op['word_id'], op['head_id'], op['deprel']) for op in ws.ops] == [
        ('uw-3', 'uw-3', 'root'), ('uw-1', 'uw-3', 'acl')]
    # Applied, the tree has one root.
    c = ws.client
    execute_plan(c, ws.ops, source='s', label='l', project=ws.project)
    made = [p['args'] for k, p in c.writes if k == 'relations.create']
    assert [a[3] for a in made] == ['root', 'acl']


def test_a_root_the_plan_already_moved_is_not_counted(ws):
    run(ws, 'del_relation', document='Viaje', refs=['s1.w1'])
    assert run(ws, 'set_head', document='Viaje', ref='s1.w4', head=0).startswith('Planned')
    # and a root the plan makes is
    out = run(ws, 'set_head', document='Viaje', ref='s1.w5', head=0)
    assert 's1.w4 ("mar") is the root of s1' in out


def test_old_root_arguments_belong_to_head_0(ws):
    out = run(ws, 'set_head', document='Viaje', ref='s1.w4', head=1, deprel='obj', old_root_head=4)
    assert 'go with head 0' in out and ws.ops == []


# --- a merge and a replacement keep the one-root rule (REV-FX3-AGENT-5, -6) ------

def test_a_merge_of_two_rooted_sentences_is_refused_unless_one_root_is_placed(ws):
    # s2 "Corre ." with a root too, so both sentences have one.
    from ud_fixtures import document_raw
    raw = document_raw()
    words = raw['text_layers'][0]['token_layers'][2]
    lemma = next(sl for sl in words['span_layers'] if sl['id'] == 'u-lemma')
    lemma['spans'].append({'id': 'sp-l5', 'value': 'correr', 'tokens': ['uw-5']})
    lemma['relation_layers'][0]['relations'].append({'id': 'r-5', 'source': 'sp-l5', 'target': 'sp-l5',
                                                     'value': 'root'})
    c = ud_client(documents={'ud1': raw})
    w2 = Workspace(c, load_project(c, PID))
    out = run(w2, 'merge_sentences', document='Viaje', ref='s2')
    assert 'each have a root ("Vamos" and "Corre")' in out and 'root_head' in out, out
    assert w2.ops == []
    # REV-HFU-3: the demoted root's label is held to CoNLL-U's no-space rule.
    out = run(w2, 'merge_sentences', document='Viaje', ref='s2', root_head='s1.w1', root_deprel='para taxis')
    assert 'A dependency relation cannot contain spaces.' in out and w2.ops == [], out
    out = run(w2, 'merge_sentences', document='Viaje', ref='s2', root_head='s1.w1', root_deprel='parataxis')
    assert out.startswith('Planned: s1 and s2 become one sentence, and s2.w1 ("Corre") parataxis of s1.w1'), out
    assert [op['kind'] for op in w2.ops] == ['merge_sentences', 'set_head']
    payload = w2.plan_payload()
    c.calls.clear()
    execute_plan(c, payload['ops'], source='s', label='l', project=w2.project)
    kinds = [k for k, _ in c.writes]
    # The merge, then the old root's self-relation goes and its new arc is drawn.
    assert kinds.index('tokens.merge') < kinds.index('relations.delete') < kinds.index('relations.create')


def test_a_merge_where_one_sentence_has_no_root_needs_nothing(ws):
    out = run(ws, 'merge_sentences', document='Viaje', ref='s2')
    assert out.startswith('Planned: s1 and s2 become one sentence.'), out
    client = ud_client()
    fresh = Workspace(client, load_project(client, PID))
    out = run(fresh, 'merge_sentences', document='Viaje', ref='s2', root_head='s1.w1', root_deprel='parataxis')
    assert 'do not' in out


def test_a_deprel_replacement_never_makes_or_unmakes_a_root():
    from plaid_agent.ud.bulk import changes, root_rule, replacer
    rel = lambda i, v, s, t: [{'id': i, 'value': v, 'document': 'd', 'source': s, 'target': t}]  # noqa: E731
    rows = [rel('r1', 'acl', 'a', 'b'), rel('r2', 'root', 'c', 'c')]
    assert 'belongs to head 0' in root_rule(changes(rows, 'deprel', replacer('acl', 'root', False, True, False)))
    assert 'relabel 1 root' in root_rule(changes(rows, 'deprel', replacer('root', 'dep', False, True, False)))
    assert root_rule(changes(rows, 'deprel', replacer('acl', 'acl:relcl', False, True, False))) is None
