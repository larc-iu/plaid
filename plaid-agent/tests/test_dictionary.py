"""A lexicon's sense tree, references between entries, and promoted usage
examples.

The point of most of these is that the agent writes what the app reads. The
shapes live in plaid-igt/src/domain/vocabDictionary.js, and the app's load-time
validator throws away anything that does not match, so a tool that writes a
form where an id belongs loses the user's work quietly.
"""

import pytest

from fixtures import FakeClient, VOCAB, project_raw, document_raw, fake_ws
from plaid_agent.igt.toolkit import call_tool

# gloss and pos are ordinary text; variantOf points at one entry, seeAlso at
# several, and etymology belongs to an entry rather than to each of its senses.
FIELDS = {
    'gloss': {'inline': True, 'role': 'gloss'},
    'pos': {'inline': True, 'role': 'pos'},
    'variantOf': {'inline': False, 'type': 'item'},
    'seeAlso': {'inline': False, 'type': 'item', 'many': True},
    'etymology': {'inline': False, 'scope': 'entry'},
}

# kwatha is an entry with two senses, the first of which has a subsense.
ITEMS = [
    {'id': 'd-kwatha', 'form': 'kwatha', 'metadata': {'gloss': 'cook', 'pos': 'v', 'etymology': 'Proto-Bantu'}},
    {'id': 'd-boil', 'form': 'kwatha', 'metadata': {'gloss': 'boil', 'parent': 'd-kwatha', 'senseOrder': 1}},
    {'id': 'd-simmer', 'form': 'kwatha', 'metadata': {'gloss': 'simmer', 'parent': 'd-boil', 'senseOrder': 1}},
    {'id': 'd-ferment', 'form': 'kwatha', 'metadata': {'gloss': 'ferment', 'parent': 'd-kwatha', 'senseOrder': 2}},
    {'id': 'd-phika', 'form': 'phika', 'metadata': {'gloss': 'cook', 'variantOf': 'd-kwatha'}},
    {'id': 'd-nyumba', 'form': 'nyumba', 'metadata': {'gloss': 'house', 'seeAlso': ['d-kwatha', 'd-phika']}},
]


def dict_ws(items=None, linked=None):
    """``linked``: ``(token, entry id)``, a link on a morpheme of the text."""
    raw = project_raw()
    raw['vocabs'][0]['config'] = {'igt': {'fields': dict(FIELDS)}}
    doc = document_raw()
    if linked:
        token, item_id = linked
        doc['text_layers'][0]['token_layers'][2]['vocabs'][0]['vocab_links'].append(
            {'id': 'l-9', 'vocab_item': {'id': item_id, 'form': 'x'}, 'tokens': [token]})
    c = FakeClient(project=raw, documents={'d1': doc})
    c._lexicon = {'id': VOCAB, 'name': 'Lexicon',
                  'items': [dict(it, metadata=dict(it['metadata'])) for it in (items or ITEMS)]}
    return fake_ws(c)


def ops_of(w, kind):
    return [o for o in w.ops if o.get('kind') == kind]


# ---- reading ---------------------------------------------------------------

def test_read_lexicon_draws_senses_under_their_entry():
    out = call_tool(dict_ws(), 'read_lexicon', {})
    assert 'Lexicon "Lexicon": 3 headwords, 3 senses' in out
    lines = [l for l in out.splitlines() if 'kwatha' in l]
    # The entry, then its senses indented and numbered as the user sees them.
    # A lone headword with senses is numbered 1, so one segment always means a
    # headword and two or more always mean a sense.
    assert lines[0].strip().startswith('1 kwatha | gloss=cook')
    assert '1.1 kwatha | sense 1.1 of "kwatha" | gloss=boil' in lines[1]
    assert lines[1].index('1.1 kwatha') > lines[0].index('1 kwatha')
    assert '1.1.1 kwatha | sense 1.1.1 of "kwatha" | gloss=simmer' in lines[2]
    assert '1.2 kwatha | sense 1.2 of "kwatha" | gloss=ferment' in lines[3]


def test_read_lexicon_keeps_a_hit_under_the_entry_it_belongs_to():
    """A pattern that matches only a sense used to print it at the left margin,
    where it reads as a headword. The entries above it come along as context,
    which is what the app's By entry view draws."""
    out = call_tool(dict_ws(), 'read_lexicon', {'pattern': 'simmer'})
    lines = [l for l in out.splitlines() if 'kwatha' in l]
    assert len(lines) == 3
    assert '(context)' in lines[0] and '1 kwatha' in lines[0]
    assert '(context)' in lines[1] and '1.1 kwatha' in lines[1]
    assert '(context)' not in lines[2] and 'gloss=simmer' in lines[2]
    assert lines[2].index('1.1.1') > lines[1].index('1.1 ')


def test_entry_gloss_reaches_a_sense():
    """A bare form names the ENTRY, but entry_gloss is how the agent singles one
    out, and in a dictionary the gloss that does it usually belongs to a sense."""
    out = call_tool(dict_ws(), 'lexicon_entry', {'entry_form': 'kwatha', 'entry_gloss': 'ferment'})
    assert 'gloss: ferment' in out and 'Sense 1.2 of headword "kwatha"' in out
    # Without it, the bare form still means the headword.
    head = call_tool(dict_ws(), 'lexicon_entry', {'entry_form': 'kwatha'})
    assert 'gloss: cook' in head and 'Sense' not in head.splitlines()[0]


def test_two_new_senses_in_one_plan_are_numbered_apart():
    """The tree is the server's, so the plan's own senses have to be counted
    too. And a sense just planned carries its entry's form, which must not make
    that form ambiguous for the next call."""
    w = dict_ws()
    call_tool(w, 'senses', {'action': 'add', 'entry_form': 'kwatha', 'fields': {'gloss': 'stew'}})
    out = call_tool(w, 'senses', {'action': 'add', 'entry_form': 'kwatha', 'fields': {'gloss': 'brew'}})
    assert 'Several entries match' not in out
    orders = [e['metadata']['senseOrder'] for e in w.new_entries.values()]
    assert orders == [3, 4]  # after the two senses the entry has


def test_reserved_keys_never_read_as_fields():
    out = call_tool(dict_ws(), 'read_lexicon', {})
    # parent and senseOrder are structure, said in words instead of printed raw.
    assert 'parent=' not in out and 'senseOrder=' not in out and 'd-kwatha' not in out
    # A reference reads as the entry it points at, not as an id.
    assert 'variantOf="kwatha"' in out and 'seeAlso="kwatha", "phika"' in out


def test_lexicon_entry_says_where_it_sits():
    w = dict_ws()
    out = call_tool(w, 'lexicon_entry', {'entry_form': 'kwatha#1.1'})
    assert 'Sense 1.1 of headword "kwatha"' in out and 'entry_form "kwatha#1.1"' in out
    assert 'Senses (1):' in out and '1.1.1 kwatha' in out
    out = call_tool(w, 'lexicon_entry', {'entry_form': 'kwatha'})
    assert 'Headword "kwatha"' in out and 'spelled that way' not in out
    assert 'Referred to by:' in out
    # Spelled as a tool takes it back, so a reader can act on the line.
    assert '"kwatha#1.1" (a sense of it)' in out and '"phika" (variantOf)' in out


# ---- addressing ------------------------------------------------------------

def test_a_bare_form_is_the_entry_and_a_suffix_is_the_sense():
    w = dict_ws()
    # Every sense here carries the headword, so without this rule a bare
    # "kwatha" would be four candidates rather than one entry.
    assert 'Headword "kwatha"' in call_tool(w, 'lexicon_entry', {'entry_form': 'kwatha'})
    assert 'Sense 1.1.1' in call_tool(w, 'lexicon_entry', {'entry_form': 'kwatha#1.1.1'})
    assert 'Sense 1.2' in call_tool(w, 'lexicon_entry', {'entry_form': 'kwatha#1.2'})
    out = call_tool(w, 'lexicon_entry', {'entry_form': 'kwatha#9'})
    assert 'no sense 9' in out.lower() or 'No lexicon entry' in out


# ---- writing fields --------------------------------------------------------

def test_a_reference_field_takes_a_form_and_stores_an_id():
    w = dict_ws()
    out = call_tool(w, 'set_entry_field', {'entry_form': 'nyumba', 'field': 'variantOf', 'value': 'phika'})
    assert 'Planned 1 change' in out
    assert w.ops[-1]['value'] == 'd-phika'
    assert w.ops[-1]['label'] == 'entry "nyumba": variantOf "phika"'


def test_a_reference_to_an_ambiguous_form_asks_which():
    w = dict_ws(items=ITEMS + [{'id': 'd-phika2', 'form': 'phika', 'metadata': {'gloss': 'burn'}}])
    out = call_tool(w, 'set_entry_field', {'entry_form': 'nyumba', 'field': 'variantOf', 'value': 'phika'})
    assert 'names several entries, so variantOf cannot tell which' in out
    assert 'id=d-phika' in out and 'id=d-phika2' in out
    assert not ops_of(w, 'set_entry_field')


def test_a_reference_that_names_nothing_is_refused_not_written_as_text():
    w = dict_ws()
    out = call_tool(w, 'set_entry_field', {'entry_form': 'nyumba', 'field': 'variantOf', 'value': 'nonesuch'})
    assert 'has no entry "nonesuch" for variantOf to refer to' in out
    assert not ops_of(w, 'set_entry_field')


def test_a_many_reference_appends_and_an_empty_value_clears():
    w = dict_ws()
    call_tool(w, 'set_entry_field', {'entry_form': 'nyumba', 'field': 'seeAlso', 'value': 'kwatha#1.2'})
    assert w.ops[-1]['value'] == ['d-kwatha', 'd-phika', 'd-ferment']
    call_tool(w, 'set_entry_field', {'entry_form': 'nyumba', 'field': 'seeAlso', 'value': ''})
    assert w.ops[-1]['value'] == ''


def test_an_entry_may_not_refer_to_itself():
    w = dict_ws()
    out = call_tool(w, 'set_entry_field', {'entry_form': 'phika', 'field': 'variantOf', 'value': 'phika'})
    assert 'cannot refer to itself' in out


def test_a_headword_only_field_is_not_reported_on_a_sense():
    """The entry form does not show it there, and set_entry_field refuses it
    there, so reporting it offers the model a value it cannot act on."""
    w = dict_ws()
    call_tool(w, 'make_sense_of', {'entry_form': 'kwatha', 'under_form': 'phika'})
    on_sense = call_tool(w, 'lexicon_entry', {'entry_form': 'phika#1.1'})
    assert 'etymology' not in on_sense
    on_entry = call_tool(w, 'lexicon_entry', {'entry_form': 'phika'})
    assert 'etymology' not in on_entry  # phika has none of its own
    assert 'etymology: Proto-Bantu' in call_tool(dict_ws(), 'lexicon_entry', {'entry_form': 'kwatha'})


def test_an_entry_scope_field_is_refused_on_a_sense():
    w = dict_ws()
    out = call_tool(w, 'set_entry_field', {'entry_form': 'kwatha#1.1', 'field': 'etymology', 'value': 'x'})
    assert 'belongs to a headword rather than to each sense' in out and 'Set it on "kwatha"' in out
    assert 'Planned 1 change' in call_tool(w, 'set_entry_field',
                                           {'entry_form': 'kwatha', 'field': 'etymology', 'value': 'x'})


@pytest.mark.parametrize('name,says', [
    ('parent', 'make_sense_of, or senses action "add" or "free"'),
    ('senseOrder', 'senses action "move"'),
    ('examples', 'senses action "promote_example"'),
    ('form', 'rename_entry'),
])
def test_a_reserved_key_is_never_a_field(name, says):
    out = call_tool(dict_ws(), 'set_entry_field', {'entry_form': 'phika', 'field': name, 'value': 'x'})
    assert f'"{name}" is not an entry field' in out and says in out


# ---- the sense tree --------------------------------------------------------

def test_add_sense_numbers_after_the_senses_there_are():
    w = dict_ws()
    out = call_tool(w, 'senses', {'action': 'add', 'entry_form': 'kwatha', 'fields': {'gloss': 'stew'}})
    assert 'Planned 1 change' in out
    op = ops_of(w, 'create_entry')[0]
    assert op['form'] == 'kwatha' and op['metadata'] == {'gloss': 'stew', 'parent': 'd-kwatha', 'senseOrder': 3}
    assert 'new sense of "kwatha"' in op['label']


def test_move_sense_renumbers_the_siblings():
    w = dict_ws()
    out = call_tool(w, 'senses', {'action': 'move', 'entry_form': 'kwatha#1.2', 'number': '1'})
    assert 'Planned 2 changes' in out
    by_id = {o['item_id']: o['metadata'] for o in ops_of(w, 'set_entry_metadata')}
    assert by_id == {'d-ferment': {'senseOrder': 1}, 'd-boil': {'senseOrder': 2}}
    assert 'sense 1.2 becomes sense 1' in ops_of(w, 'set_entry_metadata')[0]['label']


def test_moving_a_sense_nowhere_says_so_and_plans_nothing():
    w = dict_ws()
    out = call_tool(w, 'senses', {'action': 'move', 'entry_form': 'kwatha#1.1.1', 'number': '1'})
    assert 'Planned 0 changes' in out and 'no siblings to move among' in out
    assert not w.ops


def test_the_move_is_described_on_the_sense_that_moves():
    """The plan card is the only place a user says no, so it has to be true."""
    w = dict_ws()
    call_tool(w, 'senses', {'action': 'move', 'entry_form': 'kwatha#1.1', 'number': '2'})
    by_id = {o['item_id']: o['label'] for o in ops_of(w, 'set_entry_metadata')}
    # d-boil is sense 1.1, the one asked to move. d-ferment is the sibling that
    # gets renumbered, and used to carry the move's own description.
    # Said as the dotted number the user will see, not the raw sense order.
    assert 'sense 1.1 becomes sense 1.2' in by_id['d-boil']
    assert 'renumbered' in by_id['d-ferment']
    assert 'becomes' not in by_id['d-ferment']


def test_a_number_past_the_end_is_planned_as_the_place_it_lands():
    w = dict_ws()
    call_tool(w, 'senses', {'action': 'move', 'entry_form': 'kwatha#1.1', 'number': '9'})
    by_id = {o['item_id']: o for o in ops_of(w, 'set_entry_metadata')}
    assert by_id['d-boil']['metadata'] == {'senseOrder': 2}
    assert 'becomes sense 1.2' in by_id['d-boil']['label']


def test_a_move_that_renumbers_only_its_siblings_still_says_it_moved():
    """A sense already carrying the order it lands on gets no patch of its own,
    and the plan used to describe the siblings and never the gesture."""
    items = [
        {'id': 'p', 'form': 'kwatha', 'metadata': {'gloss': 'cook'}},
        {'id': 'a', 'form': 'kwatha', 'metadata': {'gloss': 'one', 'parent': 'p', 'senseOrder': 3}},
        {'id': 'b', 'form': 'kwatha', 'metadata': {'gloss': 'two', 'parent': 'p', 'senseOrder': 4}},
        {'id': 'c', 'form': 'kwatha', 'metadata': {'gloss': 'three', 'parent': 'p', 'senseOrder': 5}},
    ]
    w = dict_ws(items=items)
    call_tool(w, 'senses', {'action': 'move', 'entry_form': 'kwatha#1.1', 'number': '9'})
    labels = [o['label'] for o in ops_of(w, 'set_entry_metadata')]
    assert any('becomes sense' in l for l in labels), labels


def test_a_new_sense_names_the_headword_that_can_hold_the_field():
    """The parent of a subsense is a sense, which refuses the same write, so
    naming it sends the model somewhere that says no."""
    w = dict_ws()
    out = call_tool(w, 'senses', {'action': 'add', 'entry_form': 'kwatha#1.1', 'form': 'kwatha',
                     'fields': {'gloss': 'x', 'etymology': 'Proto-Bantu'}})
    assert 'Set it on "kwatha"' in out, out
    assert 'kwatha#1.1' not in out.split('Set it on')[1]


def test_a_number_that_is_not_a_number_is_refused():
    out = call_tool(dict_ws(), 'senses', {'action': 'move', 'entry_form': 'kwatha#1.1', 'number': 'first'})
    assert 'is not a sense number' in out


def test_every_name_a_line_prints_is_accepted_back():
    """A tool result is something a model acts on, so every entry named in one
    has to be a name the tools take. "gam (2)" and \'"kwatha" sense 1.1\' both
    read well and both failed as input."""
    w = dict_ws()
    homographs = [
        {'id': 'g-late', 'form': 'gam', 'metadata': {'gloss': 'late', 'homograph': 2}},
        {'id': 'g-early', 'form': 'gam', 'metadata': {'gloss': 'early', 'homograph': 1}},
    ]
    for item_id in [it['id'] for it in ITEMS]:
        name = w.view_of_item(item_id).label(item_id).strip('"')
        out = call_tool(w, 'lexicon_entry', {'entry_form': name})
        assert f'id {item_id}' in out, f'label {name!r} did not name {item_id}: {out}'
    # And the same for entries spelled alike, whose number is the whole point.
    w2 = dict_ws(items=ITEMS + homographs)
    for item_id in ['g-late', 'g-early']:
        name = w2.view_of_item(item_id).label(item_id).strip('"')
        assert '#' in name
        assert f'id {item_id}' in call_tool(w2, 'lexicon_entry', {'entry_form': name})


def test_a_lone_headword_answers_to_hash_one():
    """The prompt teaches "kwatha#1" for a headword, and a headword with no
    senses and no homographs is shown with no number at all."""
    w = dict_ws()
    assert 'id d-phika' in call_tool(w, 'lexicon_entry', {'entry_form': 'phika#1'})
    assert 'id d-phika' in call_tool(w, 'lexicon_entry', {'entry_form': 'phika'})


def test_an_entry_cannot_be_renumbered():
    out = call_tool(dict_ws(), 'senses', {'action': 'move', 'entry_form': 'phika', 'number': '2'})
    assert 'is a headword, and a headword is not numbered among senses' in out


def test_make_sense_of_and_free_sense():
    w = dict_ws()
    call_tool(w, 'make_sense_of', {'entry_form': 'phika', 'under_form': 'kwatha'})
    assert w.ops[-1]['metadata'] == {'parent': 'd-kwatha', 'senseOrder': 3}
    assert 'becomes a sense of "kwatha"' in w.ops[-1]['label']
    w2 = dict_ws()
    call_tool(w2, 'senses', {'action': 'free', 'entry_form': 'kwatha#1.1'})
    # The subsense below it comes along: only the parent link is cut.
    assert w2.ops[-1]['metadata'] == {'parent': None, 'senseOrder': None}
    assert 'with 1 sense below it' in w2.ops[-1]['label']


def test_a_freed_sense_keeps_the_type_it_took_from_its_headword():
    """A sense made by hand has no type of its own. Freed, it would have none."""
    typed = [dict(it, metadata={**it['metadata'], **({'morphType': 'root'} if it['id'] == 'd-kwatha' else {})})
             for it in ITEMS]
    w = dict_ws(typed)
    call_tool(w, 'senses', {'action': 'free', 'entry_form': 'kwatha#1.1'})
    assert w.ops[-1]['metadata'] == {'parent': None, 'senseOrder': None, 'morphType': 'root'}
    # A headword retyped earlier in the plan hands on the type it will have.
    w2 = dict_ws(typed)
    call_tool(w2, 'set_entry_field', {'entry_form': 'kwatha#1', 'field': 'morphType', 'value': 'stem'})
    call_tool(w2, 'senses', {'action': 'free', 'entry_form': 'kwatha#1.2'})
    assert w2.ops[-1]['metadata']['morphType'] == 'stem', w2.ops


def test_a_sense_cannot_be_moved_under_its_own_descendant():
    w = dict_ws()
    out = call_tool(w, 'make_sense_of', {'entry_form': 'kwatha', 'under_form': 'kwatha#1.1.1'})
    assert 'would make a loop' in out
    assert not w.ops


def test_a_change_to_an_entry_and_a_delete_of_it_refuse_each_other():
    """Both orders. Delete first was refused by the lexicon tools themselves.
    The other order staged clean, and the card promised a field, a headword or
    a sense on an entry the same plan removes: the field and the rename are
    written and thrown away, and the sense is left hanging off an id that
    resolves to nothing.
    """
    for tool, args, kind in (('set_entry_field', {'entry_form': 'phika', 'field': 'gloss', 'value': 'boil'},
                              'set_entry_field'),
                             ('rename_entry', {'entry_form': 'phika', 'new_form': 'fika'}, 'rename_entry'),
                             ('senses', {'action': 'add', 'entry_form': 'phika', 'fields': {'gloss': 'stew'}}, 'create_entry')):
        w = dict_ws()
        assert 'Planned 1 change' in call_tool(w, tool, args), tool
        out = call_tool(w, 'delete_entry', {'entry_form': 'phika'})
        assert 'writes to something this plan deletes' in out, tool
        assert [o['kind'] for o in w.ops] == [kind], tool
        # The delete first, then the change: refused before the registry is
        # asked, because the lexicon a tool resolves a form against is the one
        # the plan leaves behind, and that entry is not in it.
        w2 = dict_ws()
        assert 'Planned' in call_tool(w2, 'delete_entry', {'entry_form': 'phika'})
        assert call_tool(w2, tool, args).startswith('Error'), tool
        assert kind not in [o['kind'] for o in w2.ops], tool


def test_structural_tools_compose_within_one_plan():
    w = dict_ws()
    call_tool(w, 'senses', {'action': 'free', 'entry_form': 'kwatha#1.1'})
    # d-boil is a headword now, so its own former subsense sits under it.
    out = call_tool(w, 'read_lexicon', {})
    assert '4 headwords, 2 senses' in out


# ---- usage examples --------------------------------------------------------

def test_promote_and_remove_an_example():
    # The example names the morpheme the link is on, never the word over it.
    w = dict_ws(linked=('m-2', 'd-phika'))
    out = call_tool(w, 'senses', {'action': 'promote_example', 'entry_form': 'phika', 'document': 'd1', 'ref': 's1.w2'})
    assert 'Planned 1 change' in out
    assert w.ops[-1]['metadata'] == {'examples': [{'document': 'd1', 'token': 'm-2'}]}
    assert 'usage example "Text 1" s1.w2 "gam"' in w.ops[-1]['label']
    # It shows up numbered, and that number is what removes it.
    assert '[0] "Text 1" s1.w2' in call_tool(w, 'lexicon_entry', {'entry_form': 'phika'})
    # Promoted by this plan alone, so nothing is left to write.
    call_tool(w, 'senses', {'action': 'remove_example', 'entry_form': 'phika', 'index': 0})
    assert w.ops == []


def test_a_word_not_linked_to_the_entry_is_no_example_of_it():
    w = dict_ws(linked=('m-2', 'd-nyumba'))
    out = call_tool(w, 'senses', {'action': 'promote_example', 'entry_form': 'phika', 'document': 'd1', 'ref': 's1.w2'})
    assert 'is not linked to "phika"' in out and w.ops == []
    # Linked by the same plan, it is.
    call_tool(w, 'link_entry', {'document': 'd1', 'refs': ['s1.w2.m1'], 'entry_form': 'phika'})
    call_tool(w, 'senses', {'action': 'promote_example', 'entry_form': 'phika', 'document': 'd1', 'ref': 's1.w2'})
    assert w.ops[-1]['metadata'] == {'examples': [{'document': 'd1', 'token': 'm-2'}]}


def test_a_duplicate_example_is_ignored_and_a_bad_index_says_the_range():
    w = dict_ws(linked=('m-2', 'd-phika'))
    call_tool(w, 'senses', {'action': 'promote_example', 'entry_form': 'phika', 'document': 'd1', 'ref': 's1.w2'})
    out = call_tool(w, 'senses', {'action': 'promote_example', 'entry_form': 'phika', 'document': 'd1', 'ref': 's1.w2'})
    assert 'already has that example' in out
    assert 'numbered 0 to 0' in call_tool(w, 'senses', {'action': 'remove_example', 'entry_form': 'phika', 'index': 4})
    # A number the tool cannot read gets the same sentence, not int()'s. 0.5
    # is in that list because `int(0.5)` is 0: the fraction used to drop the
    # first example for an argument that named no example at all, and True
    # did the same.
    for bad in ('two', '1.5', [0], 0.5, True):
        out = call_tool(w, 'senses', {'action': 'remove_example', 'entry_form': 'phika', 'index': bad})
        assert 'numbered 0 to 0' in out and 'int()' not in out, (bad, out)
    # A null index is no index, which the action needs.
    out = call_tool(w, 'senses', {'action': 'remove_example', 'entry_form': 'phika', 'index': None})
    assert 'needs index' in out, out
    assert len([o for o in w.ops if o.get('kind') == 'set_entry_metadata']) == 1


# ---- delete and merge carry the references ---------------------------------

def test_deleting_a_typed_headword_keeps_its_type_on_the_senses_it_frees():
    """Ruling Q1: a delete does not strip a morph type. A sense with none of
    its own went by its headword's, so freed it takes that type, as the app's
    delete does (planDeleteRefs)."""
    items = [dict(it, metadata=dict(it['metadata'])) for it in ITEMS]
    items[0]['metadata']['morphType'] = 'suffix'       # kwatha, the headword
    items[3]['metadata']['morphType'] = 'enclitic'     # ferment, typed itself
    w = dict_ws(items=items)
    call_tool(w, 'delete_entry', {'entry_form': 'kwatha'})
    by_id = {o['item_id']: o['metadata'] for o in ops_of(w, 'set_entry_metadata')}
    assert by_id['d-boil'] == {'parent': None, 'senseOrder': None, 'morphType': 'suffix'}
    assert by_id['d-ferment'] == {'parent': None, 'senseOrder': None}
    assert 'd-simmer' not in by_id


def test_deleting_an_entry_frees_its_senses_and_clears_what_named_it():
    w = dict_ws()
    out = call_tool(w, 'delete_entry', {'entry_form': 'kwatha'})
    assert 'freed or cleared' in out
    by_id = {o['item_id']: o['metadata'] for o in ops_of(w, 'set_entry_metadata')}
    # Its two senses become entries; the subsense stays under the one it had.
    assert by_id['d-boil'] == {'parent': None, 'senseOrder': None}
    assert by_id['d-ferment'] == {'parent': None, 'senseOrder': None}
    assert 'd-simmer' not in by_id
    # And the fields that pointed at it let go.
    assert by_id['d-phika'] == {'variantOf': None}
    assert by_id['d-nyumba'] == {'seeAlso': ['d-phika']}


def test_merging_repoints_references_at_the_survivor():
    w = dict_ws()
    out = call_tool(w, 'merge_entries', {'keep_form': 'phika', 'remove_form': 'kwatha'})
    assert 'repointed at the survivor' in out
    by_id = {o['item_id']: o['metadata'] for o in ops_of(w, 'set_entry_metadata')}
    # A patch carries only what changes: both senses keep the order they had,
    # because phika has none of its own for them to be appended after.
    assert by_id['d-boil'] == {'parent': 'd-phika'}
    assert by_id['d-ferment'] == {'parent': 'd-phika'}
    assert by_id['d-phika'] == {'variantOf': None}       # it referred to the loser
    assert by_id['d-nyumba'] == {'seeAlso': ['d-phika']}  # deduped onto the survivor


def test_merging_carries_the_removed_entrys_examples_onto_the_survivor():
    """Ruling Q2: the examples promoted onto the entry merged away are added to
    the survivor's, each once, in the merge's own change, as the app's merge
    does (planMergeRefs)."""
    items = [dict(it, metadata=dict(it['metadata'])) for it in ITEMS]
    ex = lambda t: {'document': 'd1', 'token': t}
    items[0]['metadata']['examples'] = [ex('t1'), ex('t2')]   # kwatha, merged away
    items[4]['metadata']['examples'] = [ex('t2')]             # phika, the survivor
    w = dict_ws(items=items)
    call_tool(w, 'merge_entries', {'keep_form': 'phika', 'remove_form': 'kwatha'})
    by_id = {o['item_id']: o for o in ops_of(w, 'set_entry_metadata')}
    assert by_id['d-phika']['metadata'] == {'variantOf': None, 'examples': [ex('t2'), ex('t1')]}
    assert 'takes 1 example from the merged entry' in by_id['d-phika']['label']


def test_merging_keeps_the_removed_entrys_text_examples_at_the_end_of_the_survivors():
    """The text examples of the entry merged away (an import's, Bulk Add's) end
    the survivor's list in order, less one whose text it has, as the app's
    merge keeps them (planMergeRefs), in a second merge of the plan too."""
    items = [dict(it, metadata=dict(it['metadata'])) for it in ITEMS]
    ref = {'document': 'd1', 'token': 't1'}
    mine = {'text': 'k\u00e1i ni', 'translation': 'mine'}
    items[0]['metadata']['examples'] = [               # kwatha, merged away
        {'text': 'kai ta', 'translation': 'you eat'}, ref, {'text': ' ka\u0301i ni ', 'translation': 'theirs'}]
    items[4]['metadata']['examples'] = [mine]          # phika, the survivor
    simmer = next(it for it in items if it['id'] == 'd-simmer')
    simmer['metadata']['examples'] = [{'text': 'kai ta'}, {'text': 'kai lo'}]
    w = dict_ws(items=items)
    call_tool(w, 'merge_entries', {'keep_form': 'phika', 'remove_form': 'kwatha'})
    first = {o['item_id']: o for o in ops_of(w, 'set_entry_metadata')}['d-phika']
    assert first['metadata']['examples'] == [mine, ref, {'text': 'kai ta', 'translation': 'you eat'}]
    assert 'takes 2 examples from the merged entry' in first['label']
    call_tool(w, 'merge_entries', {'keep_form': 'phika', 'remove_id': 'd-simmer'})
    last = [o for o in ops_of(w, 'set_entry_metadata') if o['item_id'] == 'd-phika'][-1]
    assert last['metadata']['examples'] == [mine, ref, {'text': 'kai ta', 'translation': 'you eat'}, {'text': 'kai lo'}]


def test_merging_a_typed_entry_into_an_untyped_one_gives_the_survivor_its_type():
    """Luke 2026-11-01: an untyped survivor takes the type the removed entry
    goes by, in the merge's change, so the morphemes it moves keep it, as the
    app's merge does (planMergeRefs)."""
    items = [dict(it, metadata=dict(it['metadata'])) for it in ITEMS]
    items[0]['metadata']['morphType'] = 'suffix'   # kwatha, merged away
    w = dict_ws(items=items)
    out = call_tool(w, 'merge_entries', {'keep_form': 'phika', 'remove_form': 'kwatha'})
    by_id = {o['item_id']: o for o in ops_of(w, 'set_entry_metadata')}
    assert by_id['d-phika']['metadata'] == {'variantOf': None, 'morphType': 'suffix'}
    assert 'takes the type suffix from the merged entry' in by_id['d-phika']['label']
    assert 'different morph types' not in out


def test_merging_entries_of_different_types_writes_no_type_and_says_so():
    items = [dict(it, metadata=dict(it['metadata'])) for it in ITEMS]
    items[0]['metadata']['morphType'] = 'suffix'   # kwatha, merged away
    items[4]['metadata']['morphType'] = 'stem'     # phika, the survivor
    w = dict_ws(items=items)
    out = call_tool(w, 'merge_entries', {'keep_form': 'phika', 'remove_form': 'kwatha'})
    by_id = {o['item_id']: o['metadata'] for o in ops_of(w, 'set_entry_metadata')}
    assert 'morphType' not in by_id['d-phika']
    [merge] = ops_of(w, 'merge_entries')
    assert 'its morphemes will go by the type of "phika" (cook)' in merge['label']
    assert "the removed entry's morphemes will go by the survivor's" in out


# ---- the quality report ----------------------------------------------------

def test_check_lexicon_counts_entries_not_senses():
    out = call_tool(dict_ws(), 'check_lexicon', {'section': 'homographs'})
    # Three items share the form "kwatha", but they are one entry's senses.
    assert 'No homographs.' in out


def test_the_homographs_section_is_capped():
    """H17-ASSIST polish: on Lamkang the one section answered 12 KB. The
    groups with a repeated gloss, the likely duplicates, come first."""
    many = [{'id': f'h{i}-{j}', 'form': f'form{i}', 'metadata': {'gloss': f'g{i}' if i == 59 else f'g{i}-{j}'}}
            for i in range(60) for j in range(2)]
    out = call_tool(dict_ws(items=ITEMS + many), 'check_lexicon', {'section': 'homographs'})
    groups = [line for line in out.splitlines() if line.startswith('  form')]
    assert len(groups) == 30, out
    assert groups[0].startswith('  form59'), out
    assert '  … 30 more groups' in out, out


def test_senses_of_an_attested_entry_are_reported_apart():
    """A sense nothing links to is normal when its headword IS linked: the
    corpus links whichever the analyst picked. It is reported apart from the
    entries nothing reaches at all, and not at all when there are none."""
    raw = project_raw()
    raw['vocabs'][0]['config'] = {'igt': {'fields': dict(FIELDS)}}
    doc = document_raw()
    # Point the fixture's links at the headword, so its two senses are the
    # unlinked ones and the headword itself is attested.
    for tl in doc['text_layers'][0]['token_layers']:
        for vl in tl.get('vocabs') or []:
            for link in vl.get('vocab_links') or []:
                link['vocab_item'] = {'id': 'd-kwatha', 'form': 'kwatha'}
    c = FakeClient(project=raw, documents={'d1': doc})
    c._lexicon = {'id': VOCAB, 'name': 'Lexicon',
                  'items': [dict(it, metadata=dict(it['metadata'])) for it in ITEMS]}
    out = call_tool(fake_ws(c), 'check_lexicon', {'section': 'unused'})
    # boil, its subsense simmer, and ferment: every sense under the headword.
    assert '3 senses not linked from a text themselves' in out

    # With nothing attested there are no such senses, and the count says zero
    # rather than going quiet, like every other line in the report.
    bare = call_tool(dict_ws(), 'check_lexicon', {'section': 'unused'})
    assert '0 senses not linked from a text themselves' in bare

    # A lexicon with no senses at all gets no line: it would be about nothing.
    flat = [{'id': 'w1', 'form': 'zi', 'metadata': {'gloss': 'one'}},
            {'id': 'w2', 'form': 'ka', 'metadata': {'gloss': 'two'}}]
    out = call_tool(dict_ws(items=flat), 'check_lexicon', {'section': 'unused'})
    assert 'senses not linked from a text themselves' not in out


def test_a_structural_change_on_a_doomed_entry_is_refused():
    w = dict_ws()
    call_tool(w, 'delete_entry', {'entry_form': 'kwatha'})
    out = call_tool(w, 'senses', {'action': 'add', 'entry_id': 'd-kwatha', 'fields': {'gloss': 'stew'}})
    assert 'deleted or merged away by this same plan' in out
    assert not ops_of(w, 'create_entry')


def test_a_second_removal_of_the_same_entry_is_refused():
    """Every lexicon tool refused a doomed entry except the three that REMOVE
    one, which is where it matters most: a merge and a delete of one entry both
    end in a delete of it, in the batch they share, so the plan refused itself
    only once the user had approved it."""
    w = dict_ws()
    call_tool(w, 'delete_entry', {'entry_form': 'phika'})
    assert 'deleted or merged away by this same plan' in call_tool(
        w, 'rename_entry', {'entry_id': 'd-phika', 'new_form': 'phiika'})
    assert 'deleted or merged away by this same plan' in call_tool(
        w, 'merge_entries', {'keep_form': 'nyumba', 'remove_id': 'd-phika'})
    assert ops_of(w, 'rename_entry') == [] and ops_of(w, 'merge_entries') == []


def test_the_entry_a_merge_keeps_cannot_also_be_removed():
    w = dict_ws()
    call_tool(w, 'merge_entries', {'keep_form': 'nyumba', 'remove_id': 'd-phika'})
    assert 'merges into' in call_tool(w, 'delete_entry', {'entry_form': 'nyumba'})
    # Nor by a second merge: this one's links are the ones the entry holds now,
    # so the links the first merge moves would go with it when it is deleted.
    assert 'merges into' in call_tool(w, 'merge_entries', {'keep_form': 'kwatha', 'remove_form': 'nyumba'})
    assert len(ops_of(w, 'merge_entries')) == 1 and ops_of(w, 'delete_entry') == []


def test_a_refusal_names_the_entry_the_way_a_tool_takes_it_back():
    """The view a refusal would have asked leaves out what the plan removes, so
    it could only name the entry by its id: no line the user could copy."""
    w = dict_ws()
    call_tool(w, 'delete_entry', {'entry_id': 'd-boil'})
    out = call_tool(w, 'senses', {'action': 'add', 'entry_id': 'd-boil', 'fields': {'gloss': 'stew'}})
    assert '"kwatha#1.1" is deleted or merged away' in out and 'd-boil' not in out


def test_a_form_naming_an_entry_this_plan_removes_gets_the_plan_aware_refusal():
    """Every tool that names an existing entry refuses a doomed one, but the
    lookup ran against the plan's VIEW, which leaves the doomed entry out, so a
    form naming one came back as no entry at all: the model was told to use
    create_entry to add what it had just deleted. The form resolves against the
    lexicon as it was now, and the plan is checked after.

    Both wordings are still needed, so both are pinned: one for an entry this
    plan removes, the other for a form that names nothing.
    """
    for tool, args in (('set_entry_field', {'field': 'gloss', 'value': 'stew'}),
                       ('rename_entry', {'new_form': 'phiika'}),
                       ('senses', {'action': 'add', 'fields': {'gloss': 'stew'}})):
        w = dict_ws()
        call_tool(w, 'delete_entry', {'entry_form': 'phika'})
        before = list(w.ops)
        out = call_tool(w, tool, {'entry_form': 'phika', **args})
        assert '"phika" is deleted or merged away by this same plan' in out, (tool, out)
        assert 'create_entry' not in out and w.ops == before, tool

    # A form that names nothing still says so, and still says what to do.
    w = dict_ws()
    call_tool(w, 'delete_entry', {'entry_form': 'phika'})
    assert ('No lexicon entry "zimbe". Use read_lexicon to look, or create_entry to add one.'
            in call_tool(w, 'set_entry_field', {'entry_form': 'zimbe', 'field': 'gloss', 'value': 'x'}))


def test_a_number_a_planned_delete_moved_is_refused_and_never_followed():
    """A "#" number is a POSITION, and it is read against the plan's view, which
    leaves out what the plan deletes. So after deleting the sense shown as
    "kwatha#1.1", that same suffix named the NEXT sense and the tool wrote to an
    entry nobody had asked for, silently. The guard existed for the homograph
    number ("gam#2") and exempted the dotted one.
    """
    w = dict_ws()
    call_tool(w, 'delete_entry', {'entry_id': 'd-boil'})      # shown as "kwatha#1.1"
    before = list(w.ops)
    out = call_tool(w, 'set_entry_field', {'entry_form': 'kwatha#1.1', 'field': 'gloss', 'value': 'XX'})
    assert 'is not a name any more' in out, out
    assert w.ops == before and not ops_of(w, 'set_entry_field')

    # And the number the survivor used to carry is no name either: it would
    # have answered "No lexicon entry", inviting the model to create it.
    out = call_tool(w, 'set_entry_field', {'entry_form': 'kwatha#1.2', 'field': 'gloss', 'value': 'XX'})
    assert 'is not a name any more' in out, out
    assert w.ops == before

    # The headword's own number did not move, so it still names it.
    assert 'Planned' in call_tool(w, 'set_entry_field',
                                  {'entry_form': 'kwatha#1', 'field': 'gloss', 'value': 'XX'})
    assert [o['item_id'] for o in ops_of(w, 'set_entry_field')] == ['d-kwatha']


def test_a_homograph_number_a_planned_delete_moved_is_refused_too():
    """The same rule on the first segment, which is where it started: "phika#1"
    after a planned delete of the first "phika" would name the second."""
    w = dict_ws(items=ITEMS + [{'id': 'd-phika2', 'form': 'phika', 'metadata': {'gloss': 'boil over'}}])
    call_tool(w, 'delete_entry', {'entry_id': 'd-phika'})
    out = call_tool(w, 'set_entry_field', {'entry_form': 'phika#1', 'field': 'gloss', 'value': 'XX'})
    assert 'is not a name any more' in out, out
    assert not ops_of(w, 'set_entry_field')


def test_reading_an_entry_this_plan_removes_says_so_and_names_it_by_form():
    """It read the entry against the plan's VIEW, which leaves the entry out,
    so the header called it by its id and offered that id as the entry_form to
    pass back, and said nothing about the plan removing it."""
    w = dict_ws()
    call_tool(w, 'delete_entry', {'entry_id': 'd-boil'})      # shown as "kwatha#1.1"
    out = call_tool(w, 'lexicon_entry', {'entry_id': 'd-boil'})
    assert out.splitlines()[0] == 'Sense 1.1 of headword "kwatha" (id d-boil)'
    assert out.splitlines()[1] == 'This plan deletes or merges this entry away.'
    assert 'entry_form' not in out and 'gloss: boil' in out

    # A headword, and the same read reached by form.
    w = dict_ws()
    call_tool(w, 'delete_entry', {'entry_form': 'phika'})
    out = call_tool(w, 'lexicon_entry', {'entry_form': 'phika'})
    assert out.splitlines()[0] == 'Headword "phika" (id d-phika)'
    assert 'This plan deletes or merges this entry away.' in out

    # An entry the plan leaves alone still says how to name it back.
    assert 'entry_form "kwatha#1.1"' in call_tool(w, 'lexicon_entry', {'entry_id': 'd-boil'})
    assert 'deletes or merges this entry away' not in call_tool(w, 'lexicon_entry', {'entry_id': 'd-boil'})


def test_a_form_shared_with_a_doomed_entry_still_names_the_one_that_survives():
    """Resolving against the lexicon as it was is the LAST resort, so a form
    spelled like an entry the plan deletes still reaches the entry that stays."""
    w = dict_ws(items=ITEMS + [{'id': 'd-phika2', 'form': 'phika', 'metadata': {'gloss': 'boil over'}}])
    call_tool(w, 'delete_entry', {'entry_id': 'd-phika'})
    out = call_tool(w, 'set_entry_field', {'entry_form': 'phika', 'field': 'gloss', 'value': 'simmer'})
    assert 'Planned' in out, out
    assert [o['item_id'] for o in ops_of(w, 'set_entry_field')] == ['d-phika2']


def test_a_respelling_does_not_rename_an_entry_the_plan_removes():
    w = dict_ws()
    call_tool(w, 'delete_entry', {'entry_form': 'phika'})
    call_tool(w, 'respell_all', {'lexicon': True, 'pattern': 'a', 'replacement': 'e'})
    from fixtures import applied
    assert [item_id for item_id, _form in applied(w).updates('vocab_items')] == \
        ['d-kwatha', 'd-boil', 'd-simmer', 'd-ferment', 'd-nyumba']


def test_the_plan_is_what_a_later_read_sees():
    w = dict_ws()
    call_tool(w, 'delete_entry', {'entry_form': 'kwatha'})
    out = call_tool(w, 'read_lexicon', {})
    # The entry is gone and its two senses stand on their own, which is what
    # the delete actually does once approved.
    assert '4 headwords, 1 sense' in out and 'gloss=cook | pos=v' not in out
    assert 'variantOf=' not in out and 'seeAlso="phika"' in out


def test_entries_sharing_a_form_are_told_apart_by_their_shown_number():
    """The number is the app's own (buildItemNumbers): a first segment for
    entries that share a form, then the sense path under it."""
    w = dict_ws(items=ITEMS + [{'id': 'd-phika2', 'form': 'phika', 'metadata': {'gloss': 'burn'}}])
    assert '(id d-phika2, entry_form "phika#2")' in call_tool(w, 'lexicon_entry', {'entry_form': 'phika#2'})
    assert '(id d-phika, entry_form "phika#1")' in call_tool(w, 'lexicon_entry', {'entry_form': 'phika#1'})
    # kwatha is spelled uniquely, so its own segment is just 1.
    assert 'Sense 1.1.1 of headword "kwatha" (id d-simmer' in call_tool(
        w, 'lexicon_entry', {'entry_form': 'kwatha#1.1.1'})


def test_move_sense_takes_the_last_segment_of_a_dotted_number():
    """A sense is shown with a dotted number, but it moves among its siblings."""
    w = dict_ws()
    call_tool(w, 'senses', {'action': 'move', 'entry_form': 'kwatha#1.2', 'number': '1.1'})
    by_id = {o['item_id']: o['metadata'] for o in ops_of(w, 'set_entry_metadata')}
    assert by_id == {'d-ferment': {'senseOrder': 1}, 'd-boil': {'senseOrder': 2}}


# ---- homographs ------------------------------------------------------------

# Entries spelled the same, deliberately out of creation order: the second one
# created is homograph 1. A FLEx import writes FLEx's numbers this way.
HOMOGRAPHS = [
    {'id': 'h-late', 'form': 'x', 'metadata': {'gloss': 'late', 'homograph': 2}},
    {'id': 'h-early', 'form': 'x', 'metadata': {'gloss': 'early', 'homograph': 1}},
    {'id': 'h-none', 'form': 'x', 'metadata': {'gloss': 'unnumbered'}},
    {'id': 'h-sense', 'form': 'x', 'metadata': {'gloss': 'a sense', 'parent': 'h-late'}},
    {'id': 'h-solo', 'form': 'y', 'metadata': {'gloss': 'alone'}},
]


def test_the_number_follows_the_stored_homograph_order_not_creation_order():
    """The shown number is homograph segment then sense path, so a sense of the
    second entry reads 2.1. Ordering by creation instead would name a different
    entry than the user sees, which is what a FLEx import makes likely."""
    w = dict_ws(items=HOMOGRAPHS)
    out = call_tool(w, 'read_lexicon', {})
    assert 'id h-early' in call_tool(w, 'lexicon_entry', {'entry_form': 'x#1'})
    assert 'id h-late' in call_tool(w, 'lexicon_entry', {'entry_form': 'x#2'})
    assert 'id h-none' in call_tool(w, 'lexicon_entry', {'entry_form': 'x#3'})
    assert 'id h-sense' in call_tool(w, 'lexicon_entry', {'entry_form': 'x#2.1'})
    # An entry whose form is its own carries no number at all.
    assert 'entry_form "y")' in call_tool(w, 'lexicon_entry', {'entry_form': 'y'})
    assert out.count('sense 2.1') == 1


def test_order_homographs_renumbers_the_group():
    w = dict_ws(items=HOMOGRAPHS)
    out = call_tool(w, 'senses', {'action': 'order_homographs', 'entry_form': 'x#1', 'order': ['3', '1', '2']})
    assert 'Planned 3 changes' in out
    by_id = {o['item_id']: o['metadata'] for o in ops_of(w, 'set_entry_metadata')}
    assert by_id == {'h-none': {'homograph': 1}, 'h-early': {'homograph': 2}, 'h-late': {'homograph': 3}}
    # The STORED number is what the write changes; these carry none yet.
    assert '"x#3": homograph number none → 1' in ops_of(w, 'set_entry_metadata')[0]['label']


def test_order_homographs_checks_the_group_is_named_in_full():
    w = dict_ws(items=HOMOGRAPHS)
    assert 'Give all 3 headwords' in call_tool(w, 'senses', {'action': 'order_homographs', 'entry_form': 'x#1', 'order': ['1', '2']})
    assert 'named twice' in call_tool(w, 'senses', {'action': 'order_homographs', 'entry_form': 'x#1', 'order': ['1', '1', '2']})
    out = call_tool(w, 'senses', {'action': 'order_homographs', 'entry_form': 'x#1', 'order': ['1', '2', '9']})
    assert 'not one of the 3 headwords spelled "x"' in out
    assert not w.ops


def test_order_homographs_is_refused_for_a_lone_entry():
    w = dict_ws(items=HOMOGRAPHS)
    out = call_tool(w, 'senses', {'action': 'order_homographs', 'entry_form': 'y', 'order': ['1']})
    assert 'only headword spelled that way' in out


def test_the_homograph_key_is_not_a_field():
    out = call_tool(dict_ws(items=HOMOGRAPHS), 'set_entry_field',
                    {'entry_form': 'x#1', 'field': 'homograph', 'value': '3'})
    assert '"homograph" is not an entry field' in out and 'senses action "order_homographs"' in out


def test_read_lexicon_shows_the_number_on_entries_too_and_orders_by_it():
    """Without the number on an entry, three entries spelled the same read as
    three identical lines and nothing tells the model that "x#2" exists."""
    out = call_tool(dict_ws(items=HOMOGRAPHS), 'read_lexicon', {})
    lines = [l.strip() for l in out.splitlines()
             if any(g in l for g in ('gloss=early', 'gloss=late', 'gloss=unnumbered'))]
    assert lines == ['1 x | gloss=early', '2 x | gloss=late | 1 sense below', '3 x | gloss=unnumbered']
    assert '4 headwords, 1 sense' in out and '1 senses' not in out
    # A lone entry has no number to show.
    assert 'y | gloss=alone' in out


def test_a_dotted_number_sorts_numerically():
    from plaid_agent.igt.lexview import _num_key
    assert sorted(['2.10', '2.9', '10', '2'], key=_num_key) == ['2', '2.9', '2.10', '10']


def test_check_lexicon_reports_references_that_point_nowhere():
    """Only the API or another app can leave one. The app clears them when a
    maintainer opens the vocabulary, so the agent reports rather than repairs."""
    broken = [dict(it, metadata=dict(it['metadata'])) for it in ITEMS]
    broken.append({'id': 'd-lost', 'form': 'lost', 'metadata': {'gloss': 'x', 'parent': 'gone'}})
    broken.append({'id': 'd-bad', 'form': 'bad', 'metadata': {'gloss': 'y', 'variantOf': 'gone'}})
    out = call_tool(dict_ws(items=broken), 'check_lexicon', {'section': 'refs'})
    assert '2 entries whose references point nowhere' in out
    assert 'lost: its parent entry no longer exists' in out
    assert 'bad: variantOf pointed at an entry that no longer exists' in out
    assert 'No references pointing nowhere.' in call_tool(dict_ws(), 'check_lexicon', {'section': 'refs'})


def test_check_lexicon_does_not_call_a_headword_glossless():
    """A FLEx import makes a headword with no gloss over every entry that had
    several senses. Its meanings are the senses under it, so the hygiene report
    must not list it as an entry missing a gloss."""
    items = [dict(it, metadata=dict(it['metadata'])) for it in ITEMS]
    items[0]['metadata'].pop('gloss')  # kwatha, the headword over boil/ferment
    items.append({'id': 'd-bare', 'form': 'bare', 'metadata': {'pos': 'n'}})
    out = call_tool(dict_ws(items=items), 'check_lexicon', {'section': 'fields'})
    assert 'bare' in out
    assert 'kwatha' not in out.split('entries without a gloss')[1].split('\n')[0]


# ---- a tool stages everything or nothing -----------------------------------

def _fill_plan(w, n):
    """The plan within `n` of the cap, so the next staging call past that
    refuses the way a real full plan does."""
    from plaid_agent.core.plan import PLAN_MAX_OPS
    w.ops.extend({'kind': 'rename_document', 'document_id': f'x{i}', 'name': str(i),
                  'label': f'filler {i}'} for i in range(PLAN_MAX_OPS - n))


def test_a_merge_that_cannot_carry_its_references_stages_nothing():
    """The merge and the reference repairs it carries are one change. Staged
    in two calls with no rollback, a refused repair left the merge in the plan
    with the references still pointing at the entry it removes, while the model
    was told the call had failed."""
    w = dict_ws()
    _fill_plan(w, 1)   # room for the merge, none for the repairs
    before = len(w.ops)
    out = call_tool(w, 'merge_entries', {'keep_form': 'phika', 'remove_form': 'kwatha'})
    assert out.startswith('Error:') and 'plan' in out
    assert len(w.ops) == before
    assert not ops_of(w, 'merge_entries') and not ops_of(w, 'set_entry_metadata')


def test_a_delete_that_cannot_carry_its_references_stages_nothing():
    w = dict_ws()
    _fill_plan(w, 1)
    before = len(w.ops)
    out = call_tool(w, 'delete_entry', {'entry_form': 'kwatha'})
    assert out.startswith('Error:')
    assert len(w.ops) == before and not ops_of(w, 'delete_entry')


def test_a_refused_create_entry_leaves_no_phantom_entry():
    """`new_entries` is turn state beside the plan, and it was written BEFORE
    the op, outside any rollback: a refused create left an entry nothing in
    the plan makes, and every later tool in the turn read a lexicon holding
    it. Called the way the harness calls a tool, with no rollback around it."""
    w = dict_ws()
    _fill_plan(w, 0)   # no room for anything
    before = len(w.ops)
    out = call_tool(w, 'create_entry', {'form': 'ndiwo', 'fields': {'gloss': 'relish'}})
    assert out.startswith('Error:') and 'plan' in out
    assert w.new_entries == {} and len(w.ops) == before
    assert 'ndiwo' not in call_tool(w, 'read_lexicon', {})


def test_a_refused_field_leaves_the_entry_as_the_turn_found_it():
    """The patch a later tool reads the entry through was written before the
    op too, so a refused change left the field CHANGED for the rest of the
    turn: a read showed a value nothing in the plan would write."""
    w = dict_ws()
    _fill_plan(w, 0)
    out = call_tool(w, 'set_entry_field', {'entry_form': 'phika', 'field': 'gloss', 'value': 'stew'})
    assert out.startswith('Error:')
    assert w.item_patches == {}
    assert 'stew' not in call_tool(w, 'lexicon_entry', {'entry_form': 'phika'})


# Every lexicon tool that plans a change, and enough to call it with. A tool
# missing from this table is swept by nothing, so the sweep below asks the
# module which tools there are.
LEXICON_PLANS = {
    'create_entry': ({'form': 'ndiwo', 'fields': {'gloss': 'relish'}}, None),
    'set_entry_field': ({'entry_form': 'phika', 'field': 'gloss', 'value': 'stew'}, None),
    'make_sense_of': ({'entry_form': 'kwatha', 'under_form': 'phika'}, None),
    # The sense tree's actions, one tool (R35): "senses.<action>".
    'senses.add': ({'entry_form': 'kwatha', 'fields': {'gloss': 'stew'}}, None),
    'senses.move': ({'entry_form': 'kwatha#1.2', 'number': '1'}, None),
    'senses.free': ({'entry_form': 'kwatha#1.1'}, None),
    'senses.order_homographs': ({'entry_form': 'x#1', 'order': ['3', '1', '2']}, 'homographs'),
    'senses.promote_example': ({'entry_form': 'phika', 'document': 'd1', 'ref': 's1.w2'}, None),
    'senses.remove_example': ({'entry_form': 'phika', 'index': 0}, 'examples'),
}

# d-phika with a usage example already on it, for remove_example.
EXAMPLED = [dict(it, metadata={**it['metadata'], 'examples': [{'document': 'd1', 'token': 'w-2'}]})
            if it['id'] == 'd-phika' else it for it in ITEMS]


@pytest.mark.parametrize('tool', sorted(LEXICON_PLANS))
def test_a_refused_lexicon_tool_leaves_nothing_behind(tool):
    """Every route in, not the one that was just fixed: each of these writes
    what the rest of the turn reads (a pending entry, a metadata patch) and
    then stages, so each owes the same all-or-nothing."""
    import copy as _copy
    args, items = LEXICON_PLANS[tool]
    w = dict_ws(items={'homographs': HOMOGRAPHS, 'examples': EXAMPLED}.get(items))
    _fill_plan(w, 0)
    before = (len(w.ops), _copy.deepcopy(w.new_entries), _copy.deepcopy(w.item_patches))
    name, _, action = tool.partition('.')
    out = call_tool(w, name, {**({'action': action} if action else {}), **args})
    assert out.startswith('Error:'), f'{tool} was not refused: {out[:120]}'
    assert (len(w.ops), w.new_entries, w.item_patches) == before, f'{tool} left turn state behind'


def test_the_sweep_covers_every_lexicon_plan_tool():
    from plaid_agent.igt import lexicon
    from plaid_agent.igt.toolkit import _IMPL
    planned = {name for name, fn in _IMPL.items() if fn.__module__ == lexicon.__name__}
    swept = {k.partition('.')[0] for k in LEXICON_PLANS}
    assert planned == swept, sorted(planned ^ swept)
    actions = {k.partition('.')[2] for k in LEXICON_PLANS if k.startswith('senses.')}
    assert actions == set(lexicon._SENSE_ACTIONS), sorted(actions ^ set(lexicon._SENSE_ACTIONS))


def test_a_rollback_puts_back_an_entry_a_tool_had_edited():
    """`new_entries` was copied one level deep, so a rollback returned the
    same dicts: a tool that edited a pending entry's fields and then failed
    kept the edit."""
    w = dict_ws()
    call_tool(w, 'create_entry', {'form': 'ndiwo', 'fields': {'gloss': 'relish'}})
    key = next(iter(w.new_entries))
    with pytest.raises(RuntimeError):
        with w.staging():
            call_tool(w, 'set_entry_field', {'entry_form': 'ndiwo', 'field': 'gloss', 'value': 'sauce'})
            raise RuntimeError('the tool gave up')
    assert w.new_entries[key]['metadata']['gloss'] == 'relish'


def test_a_headword_counts_the_links_on_its_senses():
    """The links usually sit on the senses, so a headword that counted only its
    own said "Linked from 0 words and 0 morphemes" for an entry in wide use,
    and a model took that as the answer."""
    items = [{'id': 'd-di', 'form': '-di', 'metadata': {'gloss': 'case'}},
             {'id': 'vi-erg', 'form': '-di', 'metadata': {'gloss': 'ERG', 'parent': 'd-di', 'senseOrder': 1}},
             {'id': 'd-obl', 'form': '-di', 'metadata': {'gloss': 'OBL', 'parent': 'd-di', 'senseOrder': 2}},
             {'id': 'vi-ali', 'form': 'Ali', 'metadata': {'gloss': 'Ali'}}]
    w = dict_ws(items=items)
    out = call_tool(w, 'lexicon_entry', {'entry_form': '-di'})
    assert ('Linked from 0 words and 1 morpheme, counting its senses. '
            'The headword itself: 0 words and 0 morphemes.') in out, out
    assert '1.1 -di | sense 1.1 of "-di" | gloss=ERG (linked from 0 words and 1 morpheme)' in out, out
    assert 'gloss=OBL (linked from 0 words and 0 morphemes)' in out, out
    assert 'Examples:' in out
    # A sense and an entry with no senses read as before.
    assert 'Linked from 0 words and 1 morpheme.' in call_tool(w, 'lexicon_entry', {'entry_form': '-di#1.1'})
    assert 'Linked from 1 word and 0 morphemes.' in call_tool(w, 'lexicon_entry', {'entry_form': 'Ali'})


# ---- what a lexicon edit says back (bench glm53-stretch-3) --------------------

def test_set_entry_field_says_which_entry_it_changes_and_from_what():
    """igt-migrate-glosses-hard reps 1 and 2: set_entry_field on "tq" set the
    gloss of the headword, which had none, where the model meant the sense
    glossed RL, and was told only "Planned 1 change"."""
    w = dict_ws()
    out = call_tool(w, 'set_entry_field', {'entry_form': 'kwatha#1.1', 'field': 'gloss', 'value': 'stew'})
    assert out.startswith('Planned 1 change, entry "kwatha#1.1": gloss "boil" → "stew" ('), out
    out = call_tool(w, 'set_entry_field', {'entry_form': 'phika', 'field': 'pos', 'value': 'v'})
    assert out.startswith('Planned 1 change, entry "phika": pos = "v" ('), out


def test_a_lexicon_search_names_a_sense_as_one():
    """The same runs: search where=lexicon printed the sense glossed RL as
    "tq | gloss=RL", the way it prints a headword."""
    out = call_tool(dict_ws(), 'search', {'pattern': 'boil', 'where': 'lexicon'})
    assert 'kwatha | sense 1.1 of "kwatha" | gloss=boil' in out, out


def test_replace_in_field_offers_a_lexicon_entry_rather_than_changing_it():
    """bench glm53-stretch-3: in 6 runs (igt-bulk-abbrev-hard, igt-gloss-rename,
    igt-migrate-glosses-hard) asked to rename glosses in the texts, the model
    staged replace_in_field and, beside it, set_entry_field on every lexicon
    entry holding the old value, "so the lexicon matches the corpus"."""
    from plaid_agent.igt.toolkit import TOOLS
    desc = next(t['function']['description'] for t in TOOLS if t['function']['name'] == 'replace_in_field')
    assert 'Texts only: offer a lexicon entry with the old value in your reply.' in desc
    assert ';' not in desc
