"""The UD assistant holds a word number across turns as the IGT one does
(tests/test_moved_sentence_refs.py, tests/test_listings_across_turns.py).

A UD tool names a word by its number in its sentence (``s1.w4``), and the
numbers move when a token is split or joined, its words set again, or a
sentence split or merged: by a person in the editor between two turns, or by
a plan of the conversation's own once applied. What a turn's read showed of
each sentence is kept on its reply (``read``, a list, since the client
recases a stored map's keys) as a print of its tokens and their words
(``Workspace.words_print``), and a staging call in a later turn that names a
sentence changed since is refused until it is read again.

A plan's reshape is listed in a refusal with the words as they will be once
it runs. When that plan is no longer the turn's (replaced, discarded, or
still waiting from an earlier message), the listing stays in the model's
context, so a bare number that names another word there is refused, and the
same number with the form is planned (``numberings``, kept on the reply).
"""

import copy

from ud_fixtures import FORM, PID, SENT_LAYER, UPOS, WORD_LAYER, FakeClient, document_raw

from plaid_agent.core import turn as turn_mod
from plaid_agent.core.agent import ModelConfig, TurnResult
from plaid_agent.core.conversation import ConversationStore, build_meta, user_item
from test_service_flow import Helper
from plaid_agent.core.ops import RECORD_PROTOCOL

#: Core's ids are UUIDs, whose hyphens the client recases when one is the key
#: of a stored map: every conversation here runs on such a document.
DOC_ID = '0193c1f2-7a3b-7c4d-8e5f-0123456789ab'

MOVED = ('"Viaje" s1.w4: the words of s1 have changed since this conversation read them. Read s1 again with '
         'read_document and name its words by the numbers it shows now.')


def _uuid_document():
    raw = copy.deepcopy(document_raw())
    raw['id'] = DOC_ID
    return raw


def _service():
    from plaid_agent.ud.service import AssistantService
    svc = AssistantService()
    svc.cfg = ModelConfig(model='fake/model')
    svc.service_id = 'ud:assist:fake'
    svc.kit = svc.toolkit()
    return svc


def _request(client):
    return {'requester_client': client, 'requester_id': 'u@x', 'project_id': PID, 'delegated_projects': [PID],
            'conversation_id': 'c1', 'tab': 't1', 'record': RECORD_PROTOCOL, 'op': 'send', 'text': 'x'}


def _join_al(raw):
    """``raw`` with "al" made one plain word by a person: its second word and
    everything on it gone, the first spelled as the token. s1 was Vamos a el
    mar . and is Vamos al mar ."""
    raw = copy.deepcopy(raw)
    raw['version'] += 1
    words = next(tk for tk in raw['text_layers'][0]['token_layers'] if tk['id'] == WORD_LAYER)
    words['tokens'] = [t for t in words['tokens'] if t['id'] != 'uw-2b']
    gone = set()
    for sl in words['span_layers']:
        kept = []
        for sp in sl['spans']:
            if 'uw-2b' in sp['tokens'] or (sl['id'] == FORM and 'uw-2a' in sp['tokens']):
                gone.add(sp['id'])
            else:
                kept.append(sp)
        sl['spans'] = kept
        for rl in sl.get('relation_layers') or []:
            rl['relations'] = [r for r in rl['relations'] if r['source'] not in gone and r['target'] not in gone]
    return raw


def _tag_upos(raw):
    """A value changed in s1 by a person: its words are as they were."""
    raw = copy.deepcopy(raw)
    raw['version'] += 1
    words = next(tk for tk in raw['text_layers'][0]['token_layers'] if tk['id'] == WORD_LAYER)
    upos = next(sl for sl in words['span_layers'] if sl['id'] == UPOS)
    next(sp for sp in upos['spans'] if sp['id'] == 'sp-u3')['value'] = 'PROPN'
    return raw


class Conversation:
    """A UD conversation on the fake, one turn at a time, each turn a script
    of tool calls run through the service as a model's would be."""

    def __init__(self, monkeypatch):
        self.monkeypatch = monkeypatch
        self.docs = {DOC_ID: _uuid_document()}
        self.client = FakeClient(documents=self.docs)
        self.store = ConversationStore(self.client, 'u@x', PID, 'ud')
        self.n = 0

    def turn(self, *calls):
        self.n += 1
        text = f'message {self.n}'
        if self.n == 1:
            conv, meta = {'messages': [], 'display': []}, None
        else:
            conv, meta = self.store.load('c1')
        conv['messages'].append({'role': 'user', 'content': text})
        conv['display'].append(user_item(text))
        rid = f'r{self.n}'
        self.store.save('c1', conv, build_meta(meta, 'c1', conv, 'ud:assist:fake', 'fake/model',
                                               pending={'kind': 'turn', 'request_id': rid}))
        outs = []

        def fake_run_turn(cfg, kit, ws, system, transcript, on_progress, cancelled, on_text=None):
            for name, args in calls:
                outs.append(kit.call_tool(ws, name, args))
            return TurnResult('Done.', [{'role': 'assistant', 'content': 'Done.'}], [])

        self.monkeypatch.setattr(turn_mod, 'run_turn', fake_run_turn)
        helper = Helper(request_id=rid)
        _service().process_request(_request(self.client), helper)
        assert not helper.errors, helper.errors
        return [str(o) for o in outs]

    def edit(self, change):
        self.docs[DOC_ID] = change(self.docs[DOC_ID])

    def last_item(self):
        return self.store.load('c1')[0]['display'][-1]

    def planned_on(self):
        return [op.get('word_id') or op.get('token_id') for op in (self.last_item()['plan'] or {}).get('ops') or []]


READ_S1 = ('read_document', {'document': 'Viaje', 'sentences': ['s1']})


def _lemma(ref, value='x'):
    return 'set_field', {'document': 'Viaje', 'refs': [ref], 'field': 'lemma', 'value': value}


def test_a_number_seen_only_in_a_search_result_is_held_to_the_sentence_as_searched(monkeypatch):
    c = Conversation(monkeypatch)
    found, = c.turn(('search', {'field': 'form', 'pattern': 'mar', 'document': 'Viaje'}))
    assert 's1.w' in found, found
    c.edit(_join_al)
    out, = c.turn(_lemma('s1.w4'))
    assert out == f'Error: {MOVED}'


def test_a_sentence_a_person_retokenized_since_the_last_read_is_refused_by_number(monkeypatch):
    c = Conversation(monkeypatch)
    c.turn(READ_S1)
    read = c.last_item()['read']
    assert isinstance(read, list) and set(dict(read)[DOC_ID]) == {'1'}
    c.edit(_join_al)
    out, = c.turn(_lemma('s1.w4'))
    assert out == f'Error: {MOVED}'
    assert c.last_item()['plan'] is None


def test_read_again_in_the_turn_the_same_number_is_planned(monkeypatch):
    c = Conversation(monkeypatch)
    c.turn(READ_S1)
    c.edit(_join_al)
    _read, out = c.turn(READ_S1, _lemma('s1.w3'))
    assert out.startswith('Planned'), out
    assert c.planned_on() == ['uw-3']


def test_an_unchanged_sentence_and_a_word_named_by_form_are_planned(monkeypatch):
    c = Conversation(monkeypatch)
    c.turn(READ_S1)
    c.edit(_tag_upos)
    out, = c.turn(_lemma('s1.w4'))
    assert out.startswith('Planned'), out
    assert c.planned_on() == ['uw-3']
    c.edit(_join_al)
    form, number = c.turn(_lemma('s1."Vamos"', 'y'), _lemma('s1.w3 "mar"'))
    assert form.startswith('Planned') and number.startswith('Planned'), (form, number)


def test_a_head_and_a_sentence_named_by_number_are_held_too(monkeypatch):
    c = Conversation(monkeypatch)
    c.turn(READ_S1)
    c.edit(_join_al)
    head, = c.turn(('set_head', {'document': 'Viaje', 'ref': 's1.w4', 'head': 1, 'deprel': 'obl'}))
    assert head == f'Error: {MOVED}'
    split, = c.turn(('split_sentence', {'document': 'Viaje', 'ref': 's1.w4'}))
    assert split == f'Error: {MOVED}'


def test_a_listing_a_waiting_plan_showed_holds_a_bare_number_in_a_later_turn(monkeypatch):
    c = Conversation(monkeypatch)
    _read, joined, bare = c.turn(READ_S1, ('set_words', {'document': 'Viaje', 'ref': 's1.w2-3', 'forms': ['al']}),
                                 _lemma('s1.w4'))
    assert joined.startswith('Planned'), joined
    # The plan's own reshape renumbers s1, and the refusal lists the words
    # as they will be.
    assert 'once it is applied, "mar" is w3' in bare, bare
    kept = c.last_item()['numberings']
    assert [e['sentence'] for e in kept] == ['us-1'] and [w[1] for w in kept[0]['words']] == \
        ['Vamos', 'al', 'mar', '.']
    # The plan waits on its card. A later turn stages by the numbers as read,
    # and a bare number that the listing gives another word is refused.
    out, = c.turn(_lemma('s1.w4'))
    assert out.startswith('Error: s1.w4 is "mar" now, but a listing of s1') and 'gave "." there' in out, out
    assert c.last_item()['plan'] is None
    # With the form it says which, and a number both give alike needs none.
    form, same = c.turn(_lemma('s1.w4 "mar"'), _lemma('s1.w1'))
    assert form.startswith('Planned') and same.startswith('Planned'), (form, same)
    assert c.planned_on() == ['uw-3', 'uw-1']


def test_a_listing_is_dropped_once_the_sentence_it_numbered_has_changed(monkeypatch):
    c = Conversation(monkeypatch)
    c.turn(READ_S1, ('set_words', {'document': 'Viaje', 'ref': 's1.w2-3', 'forms': ['al']}), _lemma('s1.w4'))
    # The reshape applied (as a person or the approval would write it).
    c.edit(_join_al)
    # Unread since, a number into it is refused, and once read the number
    # the listing gave is the sentence's own.
    moved, = c.turn(_lemma('s1.w3'))
    assert moved.startswith('Error: "Viaje" s1.w3: the words of s1 have changed'), moved
    _read, out = c.turn(READ_S1, _lemma('s1.w3'))
    assert out.startswith('Planned'), out
    assert c.planned_on() == ['uw-3']
    assert not c.last_item().get('numberings')


def test_a_listing_this_turn_showed_holds_once_the_reshape_is_discarded(monkeypatch):
    c = Conversation(monkeypatch)
    _read, _joined, _bare, _dropped, out = c.turn(
        READ_S1, ('set_words', {'document': 'Viaje', 'ref': 's1.w2-3', 'forms': ['al']}), _lemma('s1.w4'),
        ('discard_plan', {}), _lemma('s1.w3'))
    assert out.startswith('Error: s1.w3 is "el" now, but a listing of s1') and 'gave "mar" there' in out, out


# --- review round (REV-ASSIST) ------------------------------------------------------------


def test_a_plain_head_number_is_held_whatever_named_the_dependent(monkeypatch):
    """F1: the dependent named by its form, or by number and form, passed,
    and the plain head 4 the model read as "mar" went on "." instead."""
    c = Conversation(monkeypatch)
    c.turn(READ_S1)
    c.edit(_join_al)
    for ref in ('s1."al"', 's1.w2 "al"'):
        out, = c.turn(('set_head', {'document': 'Viaje', 'ref': ref, 'head': 4, 'deprel': 'case'}))
        # Named by what the model wrote, the head number.
        assert out == f'Error: {MOVED.replace("s1.w4:", "head 4:")}', out
        assert c.last_item()['plan'] is None


def test_a_plain_old_root_head_is_held_too(monkeypatch):
    c = Conversation(monkeypatch)
    c.turn(READ_S1)
    c.edit(_join_al)
    out, = c.turn(('set_head', {'document': 'Viaje', 'ref': 's1."mar"', 'head': 0, 'deprel': 'root',
                                'old_root_head': 4, 'old_root_deprel': 'dep'}))
    assert out == f'Error: {MOVED.replace("s1.w4:", "old_root_head 4:")}', out


def test_an_earlier_listing_holds_a_bare_number_when_this_plan_reshapes_the_sentence_again(monkeypatch):
    """F2: turn 1's listing (Vamos al mar .) still waits on its card. Turn 2
    reshapes "mar" in s1, and a bare s1.w3, "el" as read and "mar" in that
    listing, went on "el". A number must name one word in every listing."""
    c = Conversation(monkeypatch)
    c.turn(READ_S1, ('set_words', {'document': 'Viaje', 'ref': 's1.w2-3', 'forms': ['al']}), _lemma('s1.w4'))
    reshape, bare = c.turn(('set_words', {'document': 'Viaje', 'ref': 's1.w4 "mar"', 'forms': ['ma', 'r']}),
                           _lemma('s1.w3'))
    assert reshape.startswith('Planned'), reshape
    assert bare.startswith('Error: s1.w3 is "el" now, but a listing of s1') and 'gave "mar" there' in bare, bare
    # This plan's own listing is renumbered_refusal's: w1 names Vamos in all.
    ok, = c.turn(('set_words', {'document': 'Viaje', 'ref': 's1.w4 "mar"', 'forms': ['ma', 'r']}),
                 _lemma('s1.w1'))[1:]
    assert ok.startswith('Planned'), ok


def test_a_number_past_the_end_of_a_shorter_listing_is_not_refused_by_it(monkeypatch):
    """F5: the listing (Vamos al mar .) has four words, so s1.w5, "." as
    read, names no word there and nothing to tell apart (as IGT's
    ``listed_before`` counts)."""
    c = Conversation(monkeypatch)
    c.turn(READ_S1, ('set_words', {'document': 'Viaje', 'ref': 's1.w2-3', 'forms': ['al']}), _lemma('s1.w4'),
           ('discard_plan', {}))
    out, = c.turn(_lemma('s1.w5'))
    assert out.startswith('Planned'), out
    assert c.planned_on() == ['uw-4']


def _split_s1(raw):
    """A person splits s1 "Vamos al mar." into "Vamos al" and "mar.": s2 is
    now "mar." and "Corre." is s3."""
    raw = copy.deepcopy(raw)
    raw['version'] += 1
    sl = next(tk for tk in raw['text_layers'][0]['token_layers'] if tk['id'] == SENT_LAYER)
    sl['tokens'] = [{'id': 'us-1', 'begin': 0, 'end': 8, 'metadata': {'sent_id': 'train-1'}},
                    {'id': 'us-1b', 'begin': 9, 'end': 13},
                    {'id': 'us-2', 'begin': 14, 'end': 20}]
    return raw


def test_a_word_by_its_form_is_held_to_the_sentence_read(monkeypatch):
    """F3: s2 was "Corre." when read. After a split s2 is "mar.", and
    s2."." went on its full stop."""
    c = Conversation(monkeypatch)
    c.turn(('read_document', {'document': 'Viaje', 'sentences': ['s1', 's2']}))
    c.edit(_split_s1)
    by_form, with_number = c.turn(_lemma('s2."."'), _lemma('s2.w2 "."'))
    for ref, out in (('s2."."', by_form), ('s2.w2 "."', with_number)):
        assert out == (f'Error: "Viaje" {ref}: s2 now names another sentence than when this conversation read it. '
                       'Read s2 again with read_document and use the numbers it shows now.'), out
    assert c.last_item()['plan'] is None
