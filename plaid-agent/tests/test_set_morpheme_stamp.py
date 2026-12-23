"""An approved correction of one morpheme (set_morpheme) is stamped as the
editor's updateMorphemeForm and setMorphemeType stamp it, so a corrected
machine morpheme is reviewed work and a re-analysis without Overwrite leaves
it alone. A type change is stamped as the editor's: a verifier's approval
confirms a machine morpheme and leaves a person's alone, and an approval as
unverified writes nothing on provenance (PROVAUDIT A2). A respelling carried
into a morpheme's form is stamped as Bulk Edit stamps a respell, so the
respelled form is the person's (A4)."""

import pytest
from plaid_client.testing import as_fragment

from fixtures import FakeClient, document_raw, fake_ws

from plaid_agent.igt.plan import execute_plan
from plaid_agent.igt.toolkit import call_tool

MACHINE = {'prov': 'inferred', 'provSource': 'service:igt:analyze:llm', 'provDetail': {'form': 'di'}}
SOURCE = 'service:igt:assist:x'


def machine_analysed():
    """The fixture with w1's two morphemes and their glosses made by a model."""
    raw = document_raw()
    for tl in raw['text_layers']:
        for tk in tl['token_layers']:
            for t in tk.get('tokens', []):
                if t['id'] in ('m-1a', 'm-1b'):
                    t['metadata'] = {**t['metadata'], **MACHINE}
            for sl in tk.get('span_layers', []):
                for sp in sl.get('spans', []):
                    if set(sp.get('tokens') or []) & {'m-1a', 'm-1b'}:
                        sp['metadata'] = dict(MACHINE)
    return raw


def _token_patch(c, token_id):
    return next(as_fragment(p) for tid, p in c.patches('tokens') if tid == token_id)


def test_an_approved_form_correction_is_stamped():
    w = fake_ws(FakeClient(documents={'d1': machine_analysed()}))
    assert 'Planned 1' in call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m2', 'form': 'de'})
    w.client.calls.clear()
    execute_plan(w.client, w.ops, source=SOURCE, label='l', project=w.project)
    patch = _token_patch(w.client, 'm-1b')
    assert patch['form'] == 'de'
    assert patch['prov'] == 'inferred' and patch['provSource'] == SOURCE and patch['provConfirmed'] is True
    # What the analyzer recorded describes the form this replaces.
    assert patch['provDetail'] is None


def test_an_approved_type_correction_is_stamped_and_a_contributors_is_contributed():
    w = fake_ws(FakeClient(documents={'d1': machine_analysed()}))
    # m1, since m2 is linked and goes by its entry's type.
    call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'type': 'root'})
    w.client.calls.clear()
    execute_plan(w.client, w.ops, source=SOURCE, label='l', project=w.project,
                 stamp_mode='contributed', contributor='bob@x.com')
    patch = _token_patch(w.client, 'm-1a')
    assert patch['morphType'] == 'root'
    assert patch['prov'] == 'contributed' and patch['provSource'] == 'user:bob@x.com'
    assert patch['provConfirmed'] is None


def test_a_respelling_carried_into_a_morphemes_form_is_not_stamped():
    ops = [{'kind': 'set_morpheme_form', 'morpheme_id': 'm-1b', 'form': 'de', 'label': ''}]
    c = FakeClient(documents={'d1': machine_analysed()})
    execute_plan(c, ops, source=SOURCE, label='l')
    assert _token_patch(c, 'm-1b') == {'form': 'de'}


def _one_morpheme(metadata):
    """The fixture with w1 holding one morpheme, spelt as the word, with
    ``metadata``."""
    raw = document_raw()
    for tl in raw['text_layers']:
        for tk in tl['token_layers']:
            tk['tokens'] = [t for t in tk.get('tokens', []) if t['id'] != 'm-1b']
            for t in tk['tokens']:
                if t['id'] == 'm-1a':
                    t['metadata'] = {'form': 'Ali-di', **metadata}
            for sl in tk.get('span_layers', []):
                sl['spans'] = [sp for sp in sl.get('spans', []) if 'm-1b' not in (sp.get('tokens') or [])]
            for v in tk.get('vocabs', []) or []:
                v['vocab_links'] = [l for l in v.get('vocab_links', []) if 'm-1b' not in l['tokens']]
    return raw


def _type_patch(stored, mode, contributor=None):
    w = fake_ws(FakeClient(documents={'d1': _one_morpheme(stored)}))
    call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'type': 'root'})
    w.client.calls.clear()
    execute_plan(w.client, w.ops, source=SOURCE, label='l', project=w.project, stamp_mode=mode,
                 contributor=contributor, detail={'job': 'j-1'} if mode == 'machine' else None)
    patch = _token_patch(w.client, 'm-1a')
    assert patch.pop('morphTypeFromEquals', None) is None
    return patch


def test_a_type_change_leaves_a_persons_morpheme_a_persons_under_every_approval():
    for mode in ('verified', 'unverified', 'human'):
        patch = _type_patch({}, mode)
        assert patch == {'morphType': 'root'}, mode


def test_a_type_change_approved_as_verified_confirms_a_machine_morpheme_and_keeps_its_origin():
    assert _type_patch(MACHINE, 'verified') == {'morphType': 'root', 'provConfirmed': True}


def test_a_type_change_approved_as_unverified_writes_nothing_on_provenance():
    assert _type_patch(MACHINE, 'unverified') == {'morphType': 'root'}


def _respell_patch(stored, mode, contributor=None):
    w = fake_ws(FakeClient(documents={'d1': _one_morpheme(stored)}))
    assert 'Planned' in call_tool(w, 'respell', {'document': 'd1', 'ref': 's1.w1', 'new_text': 'Ali-de'})
    w.client.calls.clear()
    execute_plan(w.client, w.ops, source=SOURCE, label='l', project=w.project, stamp_mode=mode,
                 contributor=contributor, detail={'job': 'j-1'} if mode == 'machine' else None)
    return _token_patch(w.client, 'm-1a')


FORMS = {**MACHINE, 'provProb': 0.4, 'provDetail': {'form': 'Ali-di', 'formProbs': {'Ali-di': 0.4, 'Ali-de': 0.3}}}


def test_a_respelling_approved_by_a_verifier_makes_the_machine_form_theirs():
    patch = _respell_patch(FORMS, 'verified')
    assert patch == {'form': 'Ali-de', 'prov': None, 'provSource': None, 'provProb': None, 'provDetail': None}


def test_a_respelling_approved_by_a_contributor_is_their_contribution_with_the_forms_probability():
    patch = _respell_patch(FORMS, 'contributed', 'bob@x.com')
    assert patch == {'form': 'Ali-de', 'prov': 'contributed', 'provSource': 'user:bob@x.com',
                     'provConfirmed': None, 'provProb': 0.3}


def test_a_respelling_of_a_persons_form_writes_no_mark_for_a_verifier():
    assert _respell_patch({}, 'verified') == {'form': 'Ali-de'}


def test_a_respelling_approved_as_unverified_is_the_assistants_value():
    patch = _respell_patch(FORMS, 'unverified')
    assert patch['prov'] == 'inferred' and patch['provSource'] == SOURCE and not patch.get('provConfirmed')


# A person's form, and a checked one, stay as they are under "Approve as
# unverified" and under a job: those modes restamp only unchecked machine
# work (PROVFIX fix round, S1). A verifier's approval leaves a person's form
# plain, a contributor's marks it theirs.
MODES = [('verified', None), ('human', None), ('unverified', None), ('machine', None), ('contributed', 'bob@x.com')]
CHECKED = {**MACHINE, 'provConfirmed': True}


@pytest.mark.parametrize('mode,contributor', MODES)
def test_a_respelling_never_makes_a_persons_form_machine_work(mode, contributor):
    patch = _respell_patch({}, mode, contributor)
    if mode == 'contributed':
        assert patch['prov'] == 'contributed', patch
    else:
        assert patch == {'form': 'Ali-de'}, patch


@pytest.mark.parametrize('mode', ['unverified', 'machine'])
def test_a_respelling_leaves_a_checked_form_checked_under_unverified_and_a_job(mode):
    assert _respell_patch(CHECKED, mode) == {'form': 'Ali-de'}


def test_a_jobs_respelling_of_a_machine_form_is_the_jobs():
    patch = _respell_patch(FORMS, 'machine')
    assert patch['prov'] == 'inferred' and patch['provDetail'] == {'job': 'j-1'}, patch


@pytest.mark.parametrize('mode,contributor', MODES)
def test_a_type_change_never_makes_a_persons_morpheme_machine_work(mode, contributor):
    patch = _type_patch({}, mode, contributor)
    if mode == 'contributed':
        assert patch['prov'] == 'contributed', patch
    else:
        assert patch == {'morphType': 'root'}, patch


# Two changes to one morpheme in one plan (its form and its type) are
# stamped from the morpheme as the plan has written it so far, so the second
# never leaves a confirmation on a mark the first took off (REV-PROVFIX
# R2-N1).
@pytest.mark.parametrize('mode,contributor', MODES)
@pytest.mark.parametrize('stored', [MACHINE, {}, CHECKED])
def test_a_form_and_a_type_in_one_plan_leave_a_whole_stamp(mode, contributor, stored):
    from plaid_client.metadata_ops import apply_metadata_ops
    w = fake_ws(FakeClient(documents={'d1': _one_morpheme(stored)}))
    out = call_tool(w, 'set_morpheme', {'document': 'd1', 'ref': 's1.w1.m1', 'form': 'Ali-de', 'type': 'root',
                                       'replace_typed': True})
    assert 'Planned' in out, out
    w.client.calls.clear()
    execute_plan(w.client, w.ops, source=SOURCE, label='l', project=w.project, stamp_mode=mode,
                 contributor=contributor, detail={'job': 'j-1'} if mode == 'machine' else None)
    md = {'form': 'Ali-di', **stored}
    for tid, ops in w.client.patches('tokens'):
        if tid == 'm-1a':
            md = apply_metadata_ops(md, ops)
    assert md['form'] == 'Ali-de' and md['morphType'] == 'root', md
    assert not (md.get('provConfirmed') and not md.get('prov')), md
