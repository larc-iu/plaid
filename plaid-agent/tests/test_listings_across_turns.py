"""A retype's listing of a sentence's words, shown in an earlier turn whose
plan was discarded, replaced or still waits, is held to in a later turn as in
its own (round 2026-12-02, the cross-turn gap of REV2-GUARD M1).

The listing stays in the transcript the model reads, so a bare word number in
a later turn may be counted by it. The reply keeps the conversation's listings
(``numberings`` on the item, ``BaseWorkspace.numberings_kept``), each with the
print of the sentence it was made from, and a later turn asks one only while
the sentence is still as it was listed from: once the retype is applied its
words are new, the listing numbers them no longer, and a read numbers them.

Each turn here is run by a service made for it, on a workspace built from the
stored record alone, as a turn after a restart is."""

import copy

import pytest

from fixtures import FakeClient, document_raw

from plaid_agent.core.conversation import ConversationStore, prune
from test_moved_sentence_refs import MOVED, READ_S1, S1_ID, Conversation, _gloss, _insert_word
from test_retype_two_readings import NUMBERED_OTHERWISE

RETYPE = ('retype_sentence', {'document': 'Text 1', 'ref': 's1', 'text': 'Ali-di pro gam akuna.'})
# The retype's listing: s1.w1 "Ali-di", s1.w2 "pro" (new), s1.w3 "gam", s1.w4
# "akuna". As read: s1.w1 "Ali-di", s1.w2 "gam", s1.w3 "akuna".
TWO_WORDS = ('Error: Text 1 s1.w3: s1.w3 is "akuna" as read, but an earlier retype listed s1 with "gam" there, and '
             'that retype is not in this turn\'s plan. For "akuna" as read send s1.w3 "akuna".')


def _applied(raw):
    """The retype as core writes it, the words as planned: "pro" is typed in
    before "gam" and made a word of its own."""
    return _insert_word(raw, at=7, form='pro', wid='w-pro')


def _ended(c, how):
    """Turn 1 reads s1 and retypes it, and its plan ends ``how``."""
    if how == 'discarded':
        c.turn(READ_S1, RETYPE, ('discard_plan', {}))
    else:
        c.turn(READ_S1, RETYPE)
    if how == 'replaced':
        # A later turn stages a plan of its own, which replaces it.
        out, = c.turn(_gloss('s2.w1'))
        assert out.startswith('Planned'), out
        assert [d.get('status') for d in c.store.load('c1')[0]['display'] if d.get('plan')] == ['replaced', None]


@pytest.mark.parametrize('how', ['discarded', 'waiting', 'replaced'])
def test_a_bare_number_counted_by_an_earlier_turns_listing_is_refused_with_both_words(monkeypatch, how):
    c = Conversation(monkeypatch)
    _ended(c, how)
    bare, other = c.turn(_gloss('s1.w3'), _gloss('s1.w2'))
    assert bare == TWO_WORDS, bare
    assert other == ('Error: Text 1 s1.w2: s1.w2 is "gam" as read, but an earlier retype listed s1 with "pro" there, '
                     'and that retype is not in this turn\'s plan. For "gam" as read send s1.w2 "gam".'), other
    assert c.last_item()['plan'] is None
    # The reference the refusal offers names the word alone, and is staged.
    out, = c.turn(_gloss('s1.w3 "akuna"'))
    assert out.startswith('Planned'), out
    assert c.planned_on() == ['w-3']


@pytest.mark.parametrize('how', ['discarded', 'waiting'])
def test_a_tool_that_takes_a_number_alone_is_refused_by_an_earlier_turns_listing(monkeypatch, how):
    c = Conversation(monkeypatch)
    _ended(c, how)
    out, = c.turn(('split_sentence', {'document': 'Text 1', 'ref': 's1', 'before_word': 3}))
    assert out == ('Error: Text 1 s1: before_word 3 is w3 "akuna" as read, but an earlier retype listed s1 with "gam" '
                   'there, and that retype is not in this turn\'s plan. before_word takes a number alone, so it cannot '
                   'say which. ' + NUMBERED_OTHERWISE), out


def test_a_retype_in_a_later_turn_is_held_to_the_earlier_listing_too(monkeypatch):
    """The second retype makes s1.w3 "pro" where the first listed "gam": a
    bare s1.w3 names three words in three numberings."""
    c = Conversation(monkeypatch)
    _ended(c, 'discarded')
    _retype, out = c.turn(('retype_sentence', {'document': 'Text 1', 'ref': 's1', 'text': 'Ali-di gam pro akuna.'}),
                          _gloss('s1.w3'))
    assert out == ('Error: Not planned, in a sentence this plan retypes: s1.w3 is "akuna" as read, "gam" as an '
                   'earlier retype listed it, and "pro" once retyped. For "pro" send s1.w3 "pro". For "akuna" send '
                   's1.w4 "akuna". For "gam" send s1.w2 "gam". Nothing was planned.'), out


def test_once_the_retype_is_applied_the_new_numbering_is_the_one_asked(monkeypatch):
    c = Conversation(monkeypatch)
    _ended(c, 'waiting')
    out, = c.turn(_gloss('s1.w3'))
    assert out == TWO_WORDS, out
    c.edit(_applied)
    # Read in turn 1, the sentence has changed since: the moved-sentence
    # guard asks for a read, and the listing is not asked.
    out, = c.turn(_gloss('s1.w3'))
    assert out == f'Error: {MOVED.replace("s1.w2", "s1.w3")}', out
    _read, out = c.turn(READ_S1, _gloss('s1.w3'))
    assert out.startswith('Planned'), out
    assert c.planned_on() == ['w-2']
    # The listing is no longer kept: the sentence it was made from is gone.
    assert not c.last_item().get('numberings')
    # And in the turn after, by the numbers that read showed.
    outs = c.turn(_gloss('s1.w4'), _gloss('s1.w2'))
    assert all(o.startswith('Planned') for o in outs), outs
    assert c.planned_on() == ['w-3', 'w-pro']


def test_a_retype_never_read_and_applied_is_read_once_before_its_numbers(monkeypatch):
    """REV4 S3: showing the listing counts as reading the sentence, so once
    the retype is applied a number into it asks for one read, even where
    the words came out as listed. Then the numbers are the read's."""
    c = Conversation(monkeypatch)
    c.turn(RETYPE)
    out, = c.turn(_gloss('s1.w3'))
    assert out == TWO_WORDS, out
    c.edit(_applied)
    out, = c.turn(_gloss('s1.w3'))
    assert out == f'Error: {MOVED.replace("s1.w2", "s1.w3")}', out
    _read, out = c.turn(READ_S1, _gloss('s1.w3'))
    assert out.startswith('Planned'), out
    assert c.planned_on() == ['w-2']


def test_a_retype_never_read_and_applied_otherwise_than_listed_is_read_before_its_numbers(monkeypatch):
    """REV4 P4: the words came out otherwise than listed ("pro" after "gam",
    where the listing put it before). A bare s1.w3, "gam" by the listing, is
    "pro" now: refused until the sentence is read."""
    c = Conversation(monkeypatch)
    c.turn(RETYPE)
    c.edit(lambda raw: _insert_word(raw, at=11, form='pro', wid='w-pro'))
    out, = c.turn(_gloss('s1.w3'))
    assert out == f'Error: {MOVED.replace("s1.w2", "s1.w3")}', out
    assert c.last_item()['plan'] is None


def _segment_akuna(raw):
    """A person segments "akuna" (w-3) as aku-na: its morphemes change, its
    words do not."""
    raw = copy.deepcopy(raw)
    tl = raw['text_layers'][0]['token_layers'][2]
    tl['tokens'] += [{'id': 'm-3a', 'begin': 11, 'end': 16, 'precedence': 1, 'metadata': {'form': 'aku'}},
                     {'id': 'm-3b', 'begin': 11, 'end': 16, 'precedence': 2,
                      'metadata': {'form': 'na', 'morphType': 'suffix'}}]
    raw['version'] += 1
    return raw


def _gloss_akunas_morpheme(raw):
    """A Morph Gloss written on "akuna"'s morpheme, which it had none of
    (REV4 P1): core makes the token over the word."""
    raw = copy.deepcopy(raw)
    tl = raw['text_layers'][0]['token_layers'][2]
    tl['tokens'].append({'id': 'm-3', 'begin': 11, 'end': 16, 'precedence': 1})
    tl['span_layers'][0]['spans'].append({'id': 'sp-m3', 'value': 'fish', 'tokens': ['m-3']})
    raw['version'] += 1
    return raw


def test_a_listing_is_still_asked_after_a_morpheme_change(monkeypatch):
    """REV4 S1: a listing numbers words, so a segmentation in the sentence
    leaves it asked, and the bare number counted by it is still refused."""
    c = Conversation(monkeypatch)
    c.turn(RETYPE, ('discard_plan', {}))
    c.edit(_segment_akuna)
    out, = c.turn(_gloss('s1.w3'))
    assert out == TWO_WORDS, out
    c.edit(_gloss_akunas_morpheme)
    out, = c.turn(_gloss('s1.w3'))
    assert out == TWO_WORDS, out


@pytest.mark.parametrize('change', [_segment_akuna, _gloss_akunas_morpheme], ids=['segmented', 'glossed'])
def test_a_morpheme_change_never_refuses_a_words_number(monkeypatch, change):
    """REV4 S2: a word's number is held to the words of the sentence as read,
    and a morpheme's number to their morphemes too."""
    c = Conversation(monkeypatch)
    c.turn(READ_S1)
    c.edit(change)
    word, morpheme = c.turn(_gloss('s1.w2'), ('set_field', {'document': 'Text 1', 'refs': ['s1.w3.m1'],
                                                             'field': 'Morph Gloss', 'value': 'see'}))
    assert word.startswith('Planned'), word
    if change is _segment_akuna:
        assert morpheme == ('Error: "Text 1" s1.w3.m1: the words of s1, or their parts, have changed since this '
                            'conversation read them. Read s1 again with read_document and name its words by the '
                            'numbers it shows now.'), morpheme
    else:
        # The morpheme core made has the form the derived one had.
        assert morpheme.startswith('Planned'), morpheme


def test_after_a_restart_the_stored_listing_is_asked_the_same(monkeypatch):
    c = Conversation(monkeypatch)
    _ended(c, 'discarded')
    # A new process: a new store with nothing remembered, a new service and
    # workspace, the record as stored the only thing carried over.
    c.store = ConversationStore(c.client, 'u@x', 'p1', 'igt')
    out, = c.turn(_gloss('s1.w3'))
    assert out == TWO_WORDS, out
    c.store = ConversationStore(c.client, 'u@x', 'p1', 'igt')
    out, = c.turn(_gloss('s1.w3 "akuna"'))
    assert out.startswith('Planned') and c.planned_on() == ['w-3'], out
    c.edit(_applied)
    c.store = ConversationStore(c.client, 'u@x', 'p1', 'igt')
    _read, out = c.turn(READ_S1, _gloss('s1.w3'))
    assert out.startswith('Planned') and c.planned_on() == ['w-2'], out


def test_the_newest_reply_holds_the_listings_and_pruning_keeps_them(monkeypatch):
    c = Conversation(monkeypatch)
    _ended(c, 'discarded')
    kept = c.last_item()['numberings']
    assert [e['sentence'] for e in kept] == [S1_ID]
    assert kept[0]['words'] == [['w-1', 'Ali-di'], [None, 'pro'], ['w-2', 'gam'], ['w-3', 'akuna']]
    # A long conversation pruned to fit: the retype's answer, which showed
    # the listing, is dropped from the transcript. The listing stays.
    conv, meta = c.store.load('c1')
    thin = prune(conv, budget=1)
    assert not any(m.get('role') == 'tool' and 'once retyped' in str(m.get('content')) for m in thin['messages'])
    assert thin['display'][-1]['numberings'] == kept
    c.store.save('c1', thin, meta)
    out, = c.turn(_gloss('s1.w3'))
    assert out == TWO_WORDS, out
    # Carried to the newest reply, and off the older one.
    display = c.store.load('c1')[0]['display']
    assert [bool(d.get('numberings')) for d in display if d['kind'] == 'assistant'] == [False, True]
    assert c.last_item()['numberings'] == kept


def test_past_the_cap_the_oldest_listing_goes(monkeypatch):
    import plaid_agent.core.limits as limits
    monkeypatch.setattr(limits, 'NUMBERINGS_KEPT_MAX', 1)
    c = Conversation(monkeypatch)
    c.turn(RETYPE, ('discard_plan', {}),
           ('retype_sentence', {'document': 'Text 1', 'ref': 's2', 'text': 'Na Gam-ar.'}), ('discard_plan', {}))
    assert [e['sentence'] for e in c.last_item()['numberings']] == ['s-2']
    first, second = c.turn(_gloss('s1.w3'), _gloss('s2.w1'))
    assert first.startswith('Planned'), first
    assert second.startswith('Error: Text 1 s2.w1: s2.w1 is "Gam-ar" as read, but an earlier retype listed s2 with '
                             '"Na" there'), second


def test_an_app_that_shows_no_listing_keeps_none():
    """UMR shows none. UD keeps the listings its reshape refusals show
    (tests/test_ud_moved_sentence_refs.py)."""
    from plaid_agent.core.workspace import BaseWorkspace
    from plaid_agent.umr.workspace import Workspace as UMRWorkspace
    assert UMRWorkspace.numberings_kept is BaseWorkspace.numberings_kept
    assert BaseWorkspace.numberings_kept(None) == []


def test_a_read_in_a_document_whose_id_has_hyphens_is_found_again(monkeypatch):
    """Core's ids are UUIDs. The client recases a stored value's keys (a
    hyphen comes back an underscore), so a read map keyed by document id was
    never found again and the moved-sentence guard never fired."""
    raw = document_raw()
    raw['id'] = 'd0-a1'
    c = Conversation(monkeypatch)
    c.docs = {'d0-a1': raw}
    c.client = FakeClient(documents=c.docs)
    c.store = ConversationStore(c.client, 'u@x', 'p1', 'igt')
    c.turn(READ_S1)
    c.docs['d0-a1'] = _insert_word(copy.deepcopy(c.docs['d0-a1']))
    out, = c.turn(_gloss('s1.w2'))
    assert out == f'Error: {MOVED}', out


def _hyphenated_keys(value, path='') -> list:
    """Every key with a hyphen in the maps of ``value``, by its path."""
    if isinstance(value, dict):
        return [f'{path}/{k}' for k in value if '-' in str(k)] + [
            p for k, v in value.items() for p in _hyphenated_keys(v, f'{path}/{k}')]
    if isinstance(value, list):
        return [p for i, v in enumerate(value) for p in _hyphenated_keys(v, f'{path}[{i}]')]
    return []


def test_no_map_stored_on_a_conversation_is_keyed_by_a_hyphenated_string(monkeypatch):
    """The client recases a stored value's keys (a hyphen comes back an
    underscore), so a map keyed by an id is never found again (REV4 claim
    A). Every record a conversation that reads, retypes, discards, stages
    and fails writes is walked."""
    from test_failed_turn_reads import _turn_that_fails
    written = []
    put = ConversationStore._put

    def kept(self, key, value, guarded=False):
        written.append(value)
        return put(self, key, value, guarded)
    monkeypatch.setattr(ConversationStore, '_put', kept)
    c = Conversation(monkeypatch)
    c.turn(READ_S1, RETYPE, ('discard_plan', {}))
    c.turn(READ_S1, RETYPE, _gloss('s1.w1 "Ali-di"'))
    _turn_that_fails(c, RuntimeError('the model'), READ_S1)
    assert written
    assert [p for v in written for p in _hyphenated_keys(v)] == []


def test_a_listing_is_kept_through_a_turn_that_never_loaded_its_document(monkeypatch):
    """Turn 2 shows a listing in another document only. Its reply keeps the
    conversation's listings, so it keeps turn 1's too, whose sentence it
    could not compare: a bare number in turn 3 is still held to it."""
    c = Conversation(monkeypatch)
    other = copy.deepcopy(document_raw())
    other['id'], other['name'] = 'd-other', 'Text 2'
    c.docs['d-other'] = other
    _ended(c, 'discarded')
    c.turn(('retype_sentence', {'document': 'Text 2', 'ref': 's1', 'text': 'Ali-di pro gam akuna.'}),
           ('discard_plan', {}))
    assert {e['sentence'] for e in c.last_item()['numberings']} == {S1_ID, 's-1'}
    out, = c.turn(_gloss('s1.w3'))
    assert out == TWO_WORDS, out
