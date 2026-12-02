"""A reference that names one word as read and another once retyped
(GUARD-DESIGN option B, with option A's wording).

Once a plan retypes a sentence, two numberings of it are in the model's
context: the read and the retype's listing. A reference that names the same
word in both, or a word only the numbering once retyped has, is exact and its
value is staged. One that names two different words is never staged, since
nothing in it says which the model meant (REV-DAY-S-4 meant the word as read,
a later conversation the word once retyped). set_field stages every exact
reference of a call and names every other one in one answer, each with both
words and a reference that names each alone.

The property: over generated retypes and every reference shape, a value is
staged only on the word both readings give, or the one only the numbering
once retyped gives, never on a word only one of two readings gives."""

import random
import re

import pytest

from fixtures import GLOSS, MORPH_LAYER, SENT_LAYER, WORD_LAYER, FakeClient, document_raw, fake_ws, project_raw

from plaid_agent.core.bidi import for_model
from plaid_agent.core.tools import Refusal
from plaid_agent.igt.toolkit import call_tool

POS = 'sl-pos'


def raw_of(sentences, glossed=True):
    """The fixture's project over ``sentences`` (each a list of words, ended
    by a full stop that is a token of its own), word ``i`` of sentence ``k``
    ``w-k-i``, glossed ``gK.I`` when ``glossed``, analysed as one morpheme."""
    raw = document_raw()
    tl = raw['text_layers'][0]
    body, sents, words = '', [], []
    for k, ws_ in enumerate(sentences, start=1):
        if body:
            body += ' '
        start = len(body)
        for i, form in enumerate(ws_, start=1):
            if i > 1:
                body += ' '
            words.append({'id': f'w-{k}-{i}', 'begin': len(body), 'end': len(body) + len(form)})
            body += form
        words.append({'id': f'w-{k}-p', 'begin': len(body), 'end': len(body) + 1})
        body += '.'
        sents.append({'id': f's-{k}', 'begin': start, 'end': len(body)})
    tl['text']['body'] = body
    plain = [w for w in words if not w['id'].endswith('-p')]
    for layer in tl['token_layers']:
        if layer['id'] == SENT_LAYER:
            layer['tokens'] = sents
            layer['span_layers'][0]['spans'] = []
        elif layer['id'] == WORD_LAYER:
            layer['tokens'] = words
            layer['span_layers'] = [
                {'id': GLOSS, 'spans': [{'id': f'sp-{w["id"]}', 'value': 'g' + w['id'][2:], 'tokens': [w['id']]}
                                        for w in plain] if glossed else []},
                {'id': POS, 'spans': []}]
            layer['vocabs'][0]['vocab_links'] = []
        elif layer['id'] == MORPH_LAYER:
            layer['tokens'] = [{'id': f'm-{w["id"]}', 'begin': w['begin'], 'end': w['end'], 'precedence': 1}
                               for w in plain]
            layer['span_layers'][0]['spans'] = []
            layer['vocabs'][0]['vocab_links'] = []
    return raw


def project_with_pos():
    """The fixture's project with a second word field, POS."""
    raw = project_raw()
    for layer in raw['text_layers'][0]['token_layers']:
        if layer['id'] == WORD_LAYER:
            layer['span_layers'].append({'id': POS, 'name': 'POS', 'config': {'igt': {'scope': 'Word'}}})
    return raw


def ws_of(sentences):
    return fake_ws(FakeClient(project=project_with_pos(), documents={'d1': raw_of(sentences)}))


def say(w, tool, **args):
    return for_model(call_tool(w, tool, {'document': 'd1', **args}))


def planned_values(w):
    """``(sentence id, planned index, word id, field layer, value)`` of each
    value the plan holds on a word of a retyped sentence."""
    return sorted((o['planned_word']['sentence_id'], o['planned_word']['index'], o['planned_word']['word_id'] or '',
                   o['layer_id'], o['value']) for o in w.ops if o.get('planned_word'))


# --- the property ------------------------------------------------------------------------

ALPHABET = ['a', 'b', 'c', 'A', '∅']


def same(x, y):
    return x.casefold() == y.casefold()


class Oracle:
    """Which word a generated reference names in each reading, worked out
    here from the words alone, apart from the code under test."""

    def __init__(self, old_ids, old, planned):
        self.old = list(zip(old_ids, old))
        self.planned = [(p['word_id'], p['surface']) for p in planned]

    def as_read(self, shape):
        kind, num, form, nth = shape
        if kind == 'form':
            hits = [i for i, f in self.old if same(f, form)]
            return hits[nth - 1:nth] if nth else hits
        if not 1 <= num <= len(self.old):
            return []
        i, f = self.old[num - 1]
        return [i] if form is None or same(f, form) else []

    def once_retyped(self, shape):
        """The planned word's number, or None."""
        kind, num, form, nth = shape
        if kind == 'form':
            ks = [k for k, (_i, f) in enumerate(self.planned, start=1) if same(f, form)]
            if nth:
                return ks[nth - 1] if nth <= len(ks) else None
            return ks[0] if len(ks) == 1 else None
        if not 1 <= num <= len(self.planned):
            return None
        return num if form is None or same(self.planned[num - 1][1], form) else None

    def exact(self, shape):
        """The planned word's number when the reference names no other word
        as read, else None."""
        k = self.once_retyped(shape)
        if k is None:
            return None
        return k if all(i == self.planned[k - 1][0] for i in self.as_read(shape)) else None


def text_of(shape):
    kind, num, form, nth = shape
    if kind == 'form':
        return f's1."{form}"' + (f'#{nth}' if nth else '')
    return f's1.w{num}' + (f' "{form}"' if form is not None else '')


def shape_of(ref):
    m = re.fullmatch(r's1\.w(\d+)(?: "([^"]*)")?', ref)
    if m:
        return ('num', int(m.group(1)), m.group(2), None)
    m = re.fullmatch(r's1\."([^"]*)"(?:#(\d+))?', ref)
    assert m, ref
    return ('form', None, m.group(1), int(m.group(2)) if m.group(2) else None)


def retypes(rng):
    """``(old words, new words)`` pairs: inserts at the start, the middle,
    the end and several at once, the shape every recorded retype had, and
    removals, respellings and mixes for completeness."""
    out = []
    for _ in range(300):
        old = [rng.choice(ALPHABET) for _ in range(rng.randint(1, 5))]
        new = list(old)
        how = rng.choice(['start', 'middle', 'end', 'inserts', 'remove', 'replace', 'mix'])
        if how == 'start':
            new.insert(0, rng.choice(ALPHABET))
        elif how == 'middle':
            new.insert(rng.randint(1, max(1, len(new) - 1)), rng.choice(ALPHABET))
        elif how == 'end':
            new.append(rng.choice(ALPHABET))
        elif how == 'inserts':
            for _ in range(rng.randint(2, 3)):
                new.insert(rng.randint(0, len(new)), rng.choice(ALPHABET))
        elif how == 'remove' and len(new) > 1:
            del new[rng.randrange(len(new))]
        elif how == 'replace':
            new[rng.randrange(len(new))] = rng.choice(ALPHABET)
        else:
            for _ in range(rng.randint(1, 3)):
                op = rng.choice(['insert', 'remove', 'replace'])
                if op == 'insert' or len(new) < 2:
                    new.insert(rng.randint(0, len(new)), rng.choice(ALPHABET))
                elif op == 'remove':
                    del new[rng.randrange(len(new))]
                else:
                    new[rng.randrange(len(new))] = rng.choice(ALPHABET)
        if new != old:
            out.append((old, new))
    # The recorded shape and the cases that pin the wording, always in.
    out += [(['a', 'b', 'c'], ['∅', 'a', 'b', 'c']), (['a', 'a'], ['∅', 'a', 'a']), (['a', 'b', 'c'], ['b', 'c', 'a']),
            (['a', 'a', 'b'], ['a', 'b', 'a']), (['A', 'a'], ['a', 'A']), (['a', 'b'], ['a', '∅', 'b', '∅'])]
    return out


def every_shape(old, planned):
    forms = sorted({*old, *(p['surface'] for p in planned)})
    out = []
    for num in range(1, max(len(old), len(planned)) + 2):
        out.append(('num', num, None, None))
        for f in {*(old[num - 1:num]), *(p['surface'] for p in planned[num - 1:num])}:
            out.append(('num', num, f, None))
    for f in forms:
        out += [('form', None, f, None)] + [('form', None, f, j) for j in (1, 2, 3)]
    return out


def offers(text):
    """The references an answer offers, by what they are offered for."""
    return re.findall(r'send (s1\.(?:w\d+ "[^"]*"|"[^"]*"(?:#\d+)?))\.', text)


def listed(text):
    """``(planned number, reference)`` of each word the retype's answer lists
    with a reference."""
    body = text.split(' once retyped: ', 1)[1].split('. In this plan,', 1)[0]
    out = []
    for item in body.split(', '):
        m = re.match(r'(s1\.w(\d+) "[^"]*")', item) or re.match(r'(s1\."[^"]*"(?:#\d+)?) \(w(\d+)\)', item)
        if m:
            out.append((int(m.group(2)), m.group(1)))
        else:
            assert 'no exact reference in this plan' in item, item
    return out


def test_no_value_is_ever_staged_on_a_word_only_one_reading_gives():
    """For every generated retype and every reference shape, alone and in
    one call together: a reference is staged exactly when it names the same
    word in both readings or a word only the numbering once retyped has, and
    its value lands on that word. Every reference the retype's listing or a
    refusal offers is itself exact and names the word it is offered for."""
    rng = random.Random(20261202)
    staged_n = refused_n = partial_n = 0
    for old, new in retypes(rng):
        w = ws_of([old])
        out = say(w, 'retype_sentence', ref='s1', text=' '.join(new) + '.')
        assert not out.startswith('Error'), (old, new, out)
        retype = w.ops[-1]
        planned = retype['planned_words']
        assert planned is not None, (old, new)
        oracle = Oracle([f'w-1-{i}' for i in range(1, len(old) + 1)], old, planned)
        base = w.snapshot()

        def check(ref, k):
            """Sending ``ref`` alone stages one value on planned word ``k``."""
            w.restore(base)
            got = say(w, 'set_field', refs=[ref], field='Gloss', value='V')
            assert not got.startswith('Error'), (old, new, ref, got)
            [v] = planned_values(w)
            assert v[1] == k and v[2] == (planned[k - 1]['word_id'] or ''), (old, new, ref, v)

        for k, ref in listed(out):
            assert oracle.exact(shape_of(ref)) == k, (old, new, ref)
            check(ref, k)
        good = []
        for shape in every_shape(old, planned):
            ref = text_of(shape)
            w.restore(base)
            got = say(w, 'set_field', refs=[ref], field='Gloss', value='V')
            k, there = oracle.exact(shape), oracle.once_retyped(shape)
            if k is not None:
                staged_n += 1
                good.append(ref)
                assert not got.startswith('Error'), (old, new, ref, got)
                [v] = planned_values(w)
                assert v[1] == k and v[2] == (planned[k - 1]['word_id'] or ''), (old, new, ref, v)
                assert all(i == v[2] for i in oracle.as_read(shape)), (old, new, ref)
                continue
            assert got.startswith('Error') and not planned_values(w), (old, new, ref, got)
            if there is None:
                continue
            refused_n += 1
            good.append(ref)
            # Both words are named, and each offer names one of them alone.
            assert 'as read' in got and 'once retyped' in got, got
            read_at = [next((j for j, p in enumerate(planned, start=1) if p['word_id'] == i), None)
                       for i in oracle.as_read(shape)]
            for offered in offers(got):
                k2 = oracle.exact(shape_of(offered))
                assert k2 is not None and (k2 == there or k2 in read_at), (old, new, ref, offered)
                check(offered, k2)
        # Together in one call: the exact ones staged, the rest named.
        w.restore(base)
        pick = rng.sample(good, min(len(good), rng.randint(2, 6))) if good else []
        if not pick:
            continue
        got = say(w, 'set_field', refs=pick, field='Gloss', value='V')
        want = {oracle.exact(shape_of(r)) for r in pick} - {None}
        unsure = [r for r in pick if oracle.exact(shape_of(r)) is None]
        assert {v[1] for v in planned_values(w)} == want, (old, new, pick, got)
        if not want:
            assert got.startswith('Error') and got.endswith('Nothing was planned.'), got
        elif unsure:
            partial_n += 1
            assert got.startswith(f'Not planned: {len(unsure)} of {len(set(pick))} references'), got
    # The generator reaches every outcome.
    assert staged_n > 500 and refused_n > 100 and partial_n > 20, (staged_n, refused_n, partial_n)


# --- what the model reads -----------------------------------------------------------------

def test_the_recorded_shape_offers_both_words():
    """A zero inserted at the first word: every later word moves, and a bare
    number names two words. Both are offered, each with its form, and the
    one as read is the number it has once retyped."""
    w = ws_of([['Ali-di', 'gam', 'akuna']])
    out = say(w, 'retype_sentence', ref='s1', text='∅ Ali-di gam akuna.')
    assert out.endswith('s1 once retyped: s1.w1 "∅" (new), s1.w2 "Ali-di", s1.w3 "gam", s1.w4 "akuna". In this '
                        'plan, name these words with their forms, as listed.'), out
    got = say(w, 'set_field', refs=['s1.w2'], field='Gloss', value='X')
    assert got == ('Error: Not planned, in a sentence this plan retypes: s1.w2 is "gam" as read and "Ali-di" once '
                   'retyped. For "Ali-di" send s1.w2 "Ali-di". For "gam" send s1.w3 "gam". Nothing was planned.'), got
    assert not planned_values(w)


def test_a_word_the_retype_takes_is_said_to_go():
    """The word as read goes in the retype: only the other has a reference,
    and the answer says why the first has none."""
    w = ws_of([['a', 'b', 'c']])
    say(w, 'retype_sentence', ref='s1', text='b c.')
    got = say(w, 'set_field', refs=['s1.w1'], field='Gloss', value='X')
    assert got == ('Error: Not planned, in a sentence this plan retypes: s1.w1 is "a" as read and "b" once retyped. '
                   'For "b" send s1.w1 "b". "a" as read goes in this retype, so no value can be planned on it. '
                   'Nothing was planned.'), got


def test_two_words_spelled_alike_are_told_apart_by_reading():
    """"∅ a a": s1.w2 "a" is the first "a" once retyped and the second as
    read, so even its form does not say which. Each is offered by a
    reference that names it alone, and the listing gives the first by its
    form and occurrence."""
    w = ws_of([['a', 'a']])
    out = say(w, 'retype_sentence', ref='s1', text='∅ a a.')
    assert out.endswith('s1 once retyped: s1.w1 "∅" (new), s1."a"#1 (w2), s1.w3 "a". In this plan, name these '
                        'words with their forms, as listed.'), out
    got = say(w, 'set_field', refs=['s1.w2 "a"'], field='Gloss', value='X')
    assert got == ('Error: Not planned, in a sentence this plan retypes: s1.w2 "a" is one word "a" as read and '
                   'another once retyped. For the word once retyped send s1."a"#1. For the word as read send '
                   's1.w3 "a". Nothing was planned.'), got
    assert say(w, 'set_field', refs=['s1."a"#1'], field='Gloss', value='X').startswith('Planned 1 change')
    assert planned_values(w)[0][1:3] == (2, 'w-1-1')


#: s1 "ka ta pa" retyped "∅ ka ta pa", s2 "sa na" untouched.
MIXED = [['ka', 'ta', 'pa'], ['sa', 'na']]


def mixed(w=None):
    w = w or ws_of(MIXED)
    assert not say(w, 'retype_sentence', ref='s1', text='ka ∅ ta pa.').startswith('Error')
    return w


def test_a_call_with_some_references_ambiguous_stages_the_rest_and_names_them_all():
    """An untouched sentence's word, a number naming the same word both ways,
    a number past the count as read, a form, and two ambiguous numbers: the
    first four are staged, both ambiguous ones named with both words, led by
    the count, and the plan's size said is the plan's."""
    w = mixed()
    got = say(w, 'set_field', refs=['s2.w1', 's1.w1', 's1.w4', 's1."∅"', 's1.w2', 's1.w3'], field='Gloss',
              value='X')
    assert got == ('Not planned: 2 of 6 references, each naming one word as read and another once retyped in a '
                   'sentence this plan retypes. s1.w2 is "ta" as read and "∅" once retyped. For "∅" send s1.w2 "∅". '
                   'For "ta" send s1.w3 "ta". s1.w3 is "pa" as read and "ta" once retyped. For "ta" send s1.w3 "ta". '
                   'For "pa" send s1.w4 "pa". Planned 4 changes on the other 4 references (nothing is written until '
                   'the user approves; the plan now holds 5 changes). Describe the plan to the user in your reply.'), got
    assert [v[1:3] for v in planned_values(w)] == [(1, 'w-1-1'), (2, ''), (4, 'w-1-3')]
    assert [o['token_id'] for o in w.ops if o.get('kind') == 'set_span' and not o.get('planned_word')] == ['w-2-1']
    assert w.step_label == 'Planned 4 changes. Not planned: s1.w2, s1.w3 (one word as read, another once retyped)'
    # The offered references stage the rest, on the words they name.
    got = say(w, 'set_field', refs=['s1.w3 "ta"', 's1.w4 "pa"'], field='Gloss', value='Y')
    assert got.startswith('Planned 2 changes'), got
    assert [v[1:3] + (v[4],) for v in planned_values(w)] == [
        (1, 'w-1-1', 'X'), (2, '', 'X'), (3, 'w-1-2', 'Y'), (4, 'w-1-3', 'Y')]


def test_a_call_with_one_reference_ambiguous_says_which():
    w = mixed()
    got = say(w, 'set_field', refs=['s1.w1', 's1.w2'], field='Gloss', value='X')
    assert got.startswith('Not planned: 1 of 2 references, which names one word as read and another once retyped '
                          'in a sentence this plan retypes. s1.w2 is "ta" as read'), got
    assert 'Planned 1 change on the other 1 reference (' in got, got


def test_a_call_with_no_reference_ambiguous_reads_as_before():
    w = mixed()
    got = say(w, 'set_field', refs=['s1.w1', 's1.w2 "∅"', 's2.w2'], field='Gloss', value='X')
    assert got.startswith('Planned 3 changes (nothing is written') and 'Not planned' not in got, got
    assert w.step_label is None


def test_a_call_with_every_reference_ambiguous_stages_nothing_and_is_refused():
    w = mixed()
    before = list(w.ops)
    got = call_tool(w, 'set_field', {'document': 'd1', 'refs': ['s1.w2', 's1.w3'], 'field': 'Gloss', 'value': 'X'})
    assert isinstance(got, Refusal) and got.kind == 'conflict'
    assert for_model(got) == (
        'Error: Not planned: the 2 references, each naming one word as read and another once retyped in a sentence '
        'this plan retypes. s1.w2 is "ta" as read and "∅" once retyped. For "∅" send s1.w2 "∅". For "ta" send s1.w3 '
        '"ta". s1.w3 is "pa" as read and "ta" once retyped. For "ta" send s1.w3 "ta". For "pa" send s1.w4 "pa". '
        'Nothing was planned.')
    assert w.ops == before


def test_an_ambiguous_reference_is_left_out_of_every_field():
    """values with two word fields: the ambiguous reference gets neither,
    the exact one both, and the reference is counted once."""
    w = mixed()
    got = say(w, 'set_field', refs=['s1.w2', 's1.w4'], values={'Gloss': 'X', 'POS': 'N'})
    assert got.startswith('Not planned: 1 of 2 references'), got
    assert 'Planned 2 changes on the other 1 reference' in got, got
    assert [(v[1], v[3]) for v in planned_values(w)] == [(4, GLOSS), (4, POS)]


def test_a_new_word_by_its_form_takes_several_fields():
    """An offer may name a word by its form, and the word a retype makes is
    not in the sentence as read: values reads a reference by form as a word
    without resolving it there."""
    w = mixed()
    got = say(w, 'set_field', refs=['s1."∅"'], values={'Gloss': 'he', 'POS': 'PRO'})
    assert got.startswith('Planned 2 changes'), got
    assert [(v[1], v[2], v[3]) for v in planned_values(w)] == [(2, '', GLOSS), (2, '', POS)]


def test_a_value_already_held_beside_an_ambiguous_reference():
    """The other references change nothing: the answer says so, and the
    ambiguous one first."""
    w = mixed()
    got = say(w, 'set_field', refs=['s1.w2', 's2.w1'], field='Gloss', value='g2-1')
    assert got.startswith('Not planned: 1 of 2 references') and got.endswith(
        'Nothing to change on the other 1 reference: each value named there already holds what was given. The plan '
        'now holds 1 change.'), got
    assert w.step_label.startswith('Planned nothing. Not planned: s1.w2')


def test_a_sentence_field_on_an_ambiguous_word_is_refused_as_any_word_is():
    w = mixed()
    got = say(w, 'set_field', refs=['s1.w2'], field='Translation', value='X')
    assert got == 'Error: s1.w2 is a word, and Translation is a sentence field', got


# --- a job's piece -----------------------------------------------------------------------

def job_ws():
    """A job's piece over MIXED whose plan may change the text, s1 retyped."""
    from plaid_agent.igt.job import JobWorkspace
    from plaid_agent.igt.project import load_project
    c = FakeClient(project=project_with_pos(), documents={'d1': raw_of(MIXED)})
    j = JobWorkspace(c, load_project(c, 'p1'))
    j.edits_text = True
    return mixed(j)


def test_a_jobs_items_refuse_each_ambiguous_item_with_both_words():
    """Each item is its own call: an ambiguous one is refused with both
    words, the others staged, and nothing is left as refused for the report,
    since the piece can send it again with a reference the answer gives."""
    from plaid_agent.igt.items import stage_items
    from plaid_agent.igt import toolkit
    w = job_ws()
    got = for_model(stage_items(w, 'set_field', {'document': 'd1', 'field': 'Gloss', 'items': [
        {'ref': 's1.w1', 'value': 'A'}, {'ref': 's1.w2', 'value': 'B'}, {'ref': 's1.w3 "ta"', 'value': 'C'}]},
        toolkit.call_tool))
    lines = got.split('\n')
    assert lines[0].startswith('Staged 2 of 3 values.'), got
    assert lines[1] == ('Refused: item 2 s1.w2: Not planned, in a sentence this plan retypes: s1.w2 is "ta" as read '
                        'and "∅" once retyped. For "∅" send s1.w2 "∅". For "ta" send s1.w3 "ta". Nothing was '
                        'planned.'), got
    assert not w.left_by_refusal


def test_a_jobs_set_field_with_refs_says_staged():
    w = job_ws()
    got = say(w, 'set_field', refs=['s1.w1', 's1.w2'], field='Gloss', value='X')
    assert got.startswith('Not planned: 1 of 2 references') and 'Staged 1 change on the other 1 reference.' in got, got


# --- the recorded conversation's shape, replayed -------------------------------------------

def test_the_recorded_shape_takes_two_calls_where_it_took_one_per_sentence():
    """Five sentences, three retyped with a zero at the first word, then
    eight word values over the five by bare numbers, as 9b415aa4 sent them.
    Before, the call was refused at its first ambiguous reference, one
    sentence a round. Now the first call stages every exact one and names
    every other, and a second call made of the offers for the words once
    retyped stages the rest: two calls, and each value on the word meant."""
    text = [['ka', 'ta', 'pa'], ['sa', 'na'], ['ma', 'la', 'ra'], ['da', 'ga'], ['ba', 'fa', 'ha']]
    w = ws_of(text)
    for n in (1, 3, 5):
        s = text[n - 1]
        assert not say(w, 'retype_sentence', ref=f's{n}', text='∅ ' + ' '.join(s) + '.').startswith('Error')
    refs = ['s1.w1', 's1.w2', 's2.w1', 's3.w1', 's3.w3', 's4.w2', 's5.w4', 's5.w2']
    got = say(w, 'set_field', refs=refs, field='Gloss', value='X')
    # The untouched sentences' words and s5.w4, past the count as read, are
    # staged. The five numbers that name other words as read are named.
    assert got.startswith('Not planned: 5 of 8 references'), got
    assert 'Planned 3 changes on the other 3 references' in got, got
    calls = 1
    # The model sends the offers for the words once retyped.
    again = [m.group(1) for m in re.finditer(r'once retyped\. For "[^"]*" send (s\d+\.w\d+ "[^"]*")\.', got)]
    assert len(again) == 5, got
    got = say(w, 'set_field', refs=again, field='Gloss', value='X')
    calls += 1
    assert got.startswith('Planned 5 changes'), got
    assert calls == 2
    # Each value is on the word the numbering once retyped gives.
    want = {('s-1', 1, ''), ('s-1', 2, 'w-1-1'), ('s-3', 1, ''), ('s-3', 3, 'w-3-2'), ('s-5', 4, 'w-5-3'),
            ('s-5', 2, 'w-5-1')}
    assert {v[:3] for v in planned_values(w)} == want
    assert sorted(o['token_id'] for o in w.ops if o.get('kind') == 'set_span' and not o.get('planned_word')) == [
        'w-2-1', 'w-4-2']
