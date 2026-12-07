"""A reference that names one word as read and another once retyped
(GUARD-DESIGN option B, with option A's wording), and every other
numbering the model was shown (REV-GUARD).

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
import unicodedata

import pytest

from fixtures import GLOSS, MORPH_LAYER, SENT_LAYER, WORD_LAYER, FakeClient, document_raw, fake_ws, project_raw

from plaid_agent.core.bidi import for_model
from plaid_agent.core.tools import Refusal
from plaid_agent.igt.retyped import shown_listings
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

#: Words of one and several letters, words spelled alike and alike but for
#: case, a zero, right-to-left letters, and one word as a precomposed letter
#: and as a letter with a combining mark.
SYLLABLES = ['ka', 'ta', 'a', 'Ka', 'KA', '∅', 'kata', 'ak', 'تا', 'ت', 'kä', 'kä']


def same(x, y):
    """Two forms as a reader compares them, written here from Unicode alone:
    composition and case do not count."""
    def norm(t):
        return unicodedata.normalize('NFC', t.strip()).casefold()
    return norm(x) == norm(y)


class Oracle:
    """Which word a generated reference names in each numbering the model
    was shown (the sentence as read, every earlier retype's listing, the
    latest listing), worked out here from the words and ids alone, apart
    from the code under test. ``planned`` and ``earlier`` are listings as
    the retype's op holds them."""

    def __init__(self, old_ids, old, planned, earlier=()):
        self.old = list(zip(old_ids, old))
        self.planned = [(p['word_id'], p['surface']) for p in planned]
        self.earlier = [[(p['word_id'], p['surface']) for p in e] for e in earlier]

    @staticmethod
    def pick(words, shape):
        """The positions (from 1) ``shape`` may name in ``words``, a list of
        ``(id, form)``: a number names its place when the form, if given,
        is the one there, a form names every place spelled so (the ``#`` one
        when given)."""
        kind, num, form, nth = shape
        if kind == 'form':
            hits = [k for k, (_i, f) in enumerate(words, start=1) if same(f, form)]
            return hits[nth - 1:nth] if nth else hits
        if not 1 <= num <= len(words):
            return []
        return [num] if form is None or same(words[num - 1][1], form) else []

    def once_retyped(self, shape):
        """The latest listing's word, which a reference must name alone."""
        hits = self.pick(self.planned, shape)
        if shape[0] == 'form' and not shape[3] and len(hits) != 1:
            return None
        return hits[0] if hits else None

    @staticmethod
    def same(a, b, shape):
        """Whether two numberings' words ``(id, form)`` are one word: the
        same id, or, for words a retype makes (no id, nothing to them but a
        form and a place), both made and named by a reference that carries
        their form, which both have since both were picked by it."""
        if a[0] is not None or b[0] is not None:
            return a[0] == b[0]
        return shape[2] is not None and same(a[1], b[1])

    def exact(self, shape):
        """The latest listing's word number when every other numbering
        names that same word or none, else None."""
        k = self.once_retyped(shape)
        if k is None:
            return None
        for words in [self.old] + self.earlier:
            for j in self.pick(words, shape):
                if not self.same(words[j - 1], self.planned[k - 1], shape):
                    return None
        return k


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


def mutate(rng, old):
    """``old`` changed as people retype a sentence: inserts at the start, the
    middle and the end (the shape every recorded retype had), removals,
    replacements, respellings that keep a letter (the word keeps its token),
    joins, splits, swaps and case changes, one to three at a time."""
    new = list(old)
    for _ in range(rng.randint(1, 3)):
        op = rng.choice(['start', 'middle', 'end', 'remove', 'replace', 'respell', 'join', 'split', 'swap', 'case'])
        if op in ('start', 'middle', 'end') or len(new) < 2:
            at = 0 if op == 'start' else len(new) if op == 'end' else rng.randint(0, len(new))
            new.insert(at, rng.choice(SYLLABLES))
        elif op == 'remove':
            del new[rng.randrange(len(new))]
        elif op == 'replace':
            new[rng.randrange(len(new))] = rng.choice(SYLLABLES)
        elif op == 'respell':
            i = rng.randrange(len(new))
            new[i] = new[i] + rng.choice(['a', 'k', 'ta']) if rng.random() < .6 else (new[i][1:] or 'k')
        elif op == 'join':
            i = rng.randrange(len(new) - 1)
            new[i:i + 2] = [new[i] + new[i + 1]]
        elif op == 'split':
            i = rng.randrange(len(new))
            if len(new[i]) > 1:
                new[i:i + 1] = [new[i][:1], new[i][1:]]
        elif op == 'swap':
            i = rng.randrange(len(new) - 1)
            new[i], new[i + 1] = new[i + 1], new[i]
        else:
            i = rng.randrange(len(new))
            new[i] = new[i].swapcase()
    return new


def every_shape(old, *listings):
    words = [list(old)] + [[p['surface'] for p in planned] for planned in listings]
    forms = sorted({f for ws_ in words for f in ws_})
    out = []
    for num in range(1, max(len(x) for x in words) + 2):
        out.append(('num', num, None, None))
        for f in {f for ws_ in words for f in ws_[num - 1:num]}:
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


def check_listing(old, new, planned):
    """What the planned words must be whatever the server's rule pairs:
    the letters of the new text in order (two words typed together stay two
    tokens, which only a merge joins), no word across a space, each kept
    word an id of the sentence as read, kept in the order they were read."""
    assert ''.join(p['surface'] for p in planned) == ''.join(new), (old, new, planned)
    assert not any(' ' in p['surface'] for p in planned), (old, new, planned)
    kept = [int(p['word_id'].rsplit('-', 1)[1]) for p in planned if p['word_id']]
    assert kept == sorted(set(kept)), (old, new, planned)


def check_references(w, old, planned, earlier, out, rng, tally, fields=('Gloss',)):
    """Every reference shape, alone and in one call together, against the
    oracle, and every listed and offered reference sent back."""
    # A listing shown again word for word is the same numbering, not another.
    earlier = [e for e in earlier if e != planned]
    oracle = Oracle([f'w-1-{i}' for i in range(1, len(old) + 1)], old, planned, earlier)
    base = w.snapshot()

    def send(refs, values=None):
        w.restore(base)
        args = {'values': values} if values else {'field': 'Gloss', 'value': 'V'}
        return say(w, 'set_field', refs=refs, **args)

    def lands(ref, k, why):
        """Sending ``ref`` alone stages one value on planned word ``k``."""
        got = send([ref])
        assert not got.startswith('Error'), (why, old, planned, ref, got)
        [v] = planned_values(w)
        assert v[1] == k and v[2] == (planned[k - 1]['word_id'] or ''), (why, old, planned, ref, v)

    for k, ref in listed(out):
        assert oracle.exact(shape_of(ref)) == k, (old, planned, earlier, ref)
        lands(ref, k, 'listed')
    good = []
    for shape in every_shape(old, planned, *earlier):
        ref = text_of(shape)
        got = send([ref])
        k, there = oracle.exact(shape), oracle.once_retyped(shape)
        if k is not None:
            tally['staged'] += 1
            good.append(ref)
            assert not got.startswith('Error'), (old, planned, earlier, ref, got)
            [v] = planned_values(w)
            assert v[1] == k and v[2] == (planned[k - 1]['word_id'] or ''), (old, planned, ref, v)
            if not v[2]:
                # On a new word: no word as read is named, and every word
                # named in another listing is a new word of its form, named
                # by a reference that carries that form.
                tally['new'] += 1
                assert not Oracle.pick(list(oracle.old), shape), (ref, planned)
                there = [e[j - 1] for e in earlier for j in Oracle.pick([(x['word_id'], x['surface']) for x in e],
                                                                        shape)]
                assert all(x['word_id'] is None for x in there), (ref, planned, earlier)
                if there:
                    assert shape[2] is not None and all(same(x['surface'], shape[2]) for x in there), (ref, there)
                    assert same(shape[2], planned[k - 1]['surface'])
                    tally['new across listings'] = tally.get('new across listings', 0) + 1
            continue
        assert got.startswith('Error') and not planned_values(w), (old, planned, earlier, ref, got)
        if there is None:
            continue
        tally['refused'] += 1
        good.append(ref)
        assert 'once retyped' in got, got
        for offered in offers(got):
            k2 = oracle.exact(shape_of(offered))
            assert k2 is not None, (old, planned, earlier, ref, offered)
            lands(offered, k2, 'offered')
    if not good:
        return
    pick = rng.sample(good, min(len(good), rng.randint(2, 6)))
    values = {'Gloss': 'V', 'POS': 'N'} if rng.random() < .3 else None
    got = send(pick, values)
    want = {oracle.exact(shape_of(r)) for r in pick} - {None}
    unsure = [r for r in pick if oracle.exact(shape_of(r)) is None]
    held = planned_values(w)
    assert {v[1] for v in held} == want, (old, planned, pick, got)
    if values:
        # Each word staged takes both fields, a word left out neither.
        assert sorted((v[1], v[3]) for v in held) == sorted((k, f) for k in want for f in (GLOSS, POS)), held
    if not want:
        assert got.startswith('Error') and got.endswith('Nothing was planned.'), got
    elif unsure:
        tally['partial'] += 1
        assert got.startswith(f'Not planned: {len(unsure)} of {len(set(pick))} references'), got


def test_no_value_is_ever_staged_on_a_word_one_numbering_does_not_give():
    """For generated retypes, and second retypes of the same sentence, and
    every reference shape: a reference is staged exactly when every
    numbering the model was shown names the same word or none, and its
    value lands on that word. Every reference the listing or a refusal
    offers is itself exact. A value staged before the retype stays on its
    word, and the retype says where it moved. A sentence read before
    another person changed it takes no reference at all."""
    rng = random.Random(20261202)
    tally = {'staged': 0, 'refused': 0, 'partial': 0, 'second': 0, 'moved': 0, 'stale': 0, 'new': 0,
             'discarded': 0, 'taken back': 0}
    for _ in range(260):
        old = [rng.choice(SYLLABLES) for _ in range(rng.randint(1, 5))]
        new = mutate(rng, old)
        if new == old:
            continue
        text = ' '.join(new) + '.'
        w = ws_of([old])
        out = say(w, 'retype_sentence', ref='s1', text=text)
        assert not out.startswith('Error'), (old, new, out)
        planned = w.ops[-1]['planned_words']
        if planned is None:
            continue
        check_listing(old, new, planned)
        check_references(w, old, planned, [], out, rng, tally)

        # A second retype of the same sentence: the first listing is still
        # in the model's context.
        again = mutate(rng, new)
        if again != old and again != new:
            w2 = ws_of([old])
            say(w2, 'retype_sentence', ref='s1', text=text)
            out2 = say(w2, 'retype_sentence', ref='s1', text=' '.join(again) + '.')
            planned2 = next(o for o in w2.ops if o.get('kind') == 'edit_text')['planned_words']
            if not out2.startswith('Error') and planned2 is not None:
                tally['second'] += 1
                check_listing(old, again, planned2)
                check_references(w2, old, planned2, [planned], out2, rng, tally)

        # discard_plan, then another retype: the first listing is still in
        # the model's context, and still asked (REV2-GUARD M1).
        if again != old and again != new:
            w5 = ws_of([old])
            say(w5, 'retype_sentence', ref='s1', text=text)
            assert not call_tool(w5, 'discard_plan', {}).startswith('Error')
            out5 = say(w5, 'retype_sentence', ref='s1', text=' '.join(again) + '.')
            planned5 = next(o for o in w5.ops if o.get('kind') == 'edit_text')['planned_words']
            if not out5.startswith('Error') and planned5 is not None:
                tally['discarded'] += 1
                check_references(w5, old, planned5, [planned], out5, rng, tally)

        # discard_plan and no retype after: a word named into the sentence
        # as read must name the same word in the listing still in context.
        w6 = ws_of([old])
        say(w6, 'retype_sentence', ref='s1', text=text)
        call_tool(w6, 'discard_plan', {})
        read = [{'surface': f, 'word_id': f'w-1-{i}'} for i, f in enumerate(old, start=1)]
        oracle6 = Oracle([x['word_id'] for x in read], old, read, [planned])
        for shape in every_shape(old, planned):
            if oracle6.once_retyped(shape) is None:
                continue
            got = say(w6, 'set_field', refs=[text_of(shape)], field='Gloss', value='V')
            held = [o for o in w6.ops if o.get('kind') == 'set_span']
            k6 = oracle6.exact(shape)
            if k6 is None:
                assert got.startswith('Error') and not held, (old, new, text_of(shape), got)
            else:
                assert [o['token_id'] for o in held] == [f'w-1-{k6}'], (old, new, text_of(shape), got)
            tally['taken back'] += 1
            call_tool(w6, 'discard_plan', {})

        # A value staged by its number as read, then the retype: it stays on
        # its word, or the retype is refused when it takes that word.
        k = rng.randint(1, len(old))
        w3 = ws_of([old])
        assert say(w3, 'set_field', refs=[f's1.w{k}'], field='Gloss', value='V').startswith('Planned')
        out3 = say(w3, 'retype_sentence', ref='s1', text=text)
        if out3.startswith('Error'):
            assert 'takes away' in out3, out3
            assert f'w-1-{k}' not in {p['word_id'] for p in planned}
        else:
            [v] = planned_values(w3)
            assert v[2] == f'w-1-{k}', (old, new, k, v)
            assert (f'Gloss planned on s1.w{k} "{old[k - 1]}" as read is now on s1.w{v[1]} ' in out3) == (v[1] != k), out3
            tally['moved'] += v[1] != k

        # Read before another person changed the sentence: every reference
        # into it is refused, the retype first of all.
        w4 = ws_of([old])
        say(w4, 'retype_sentence', ref='s1', text=text)
        stale(w4)
        for shape in rng.sample(every_shape(old, planned), 3):
            got = say(w4, 'set_field', refs=[text_of(shape)], field='Gloss', value='V')
            assert 'have changed since this conversation read them' in got and not planned_values(w4), got
            tally['stale'] += 1
        assert 'has changed since this conversation read it' in say(w4, 'retype_sentence', ref='s1', text='∅ ' + text)
    # The generator reaches every outcome.
    assert all(n > 20 for n in tally.values()), tally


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
    assert got == ('Not planned: 2 of 6 references, each naming different words in the numberings of a sentence '
                   'this plan retypes. s1.w2 is "ta" as read and "∅" once retyped. For "∅" send s1.w2 "∅". '
                   'For "ta" send s1.w3 "ta". s1.w3 is "pa" as read and "ta" once retyped. For "ta" send s1.w3 "ta". '
                   'For "pa" send s1.w4 "pa". Planned 4 changes on the other 4 references (nothing is written until '
                   'the user approves; the plan now holds 5 changes). Describe the plan to the user in your reply.'), got
    assert [v[1:3] for v in planned_values(w)] == [(1, 'w-1-1'), (2, ''), (4, 'w-1-3')]
    assert [o['token_id'] for o in w.ops if o.get('kind') == 'set_span' and not o.get('planned_word')] == ['w-2-1']
    assert w.step_label == 'Planned 4 changes. Not planned: s1.w2, s1.w3 (different words in different numberings)'
    # The offered references stage the rest, on the words they name.
    got = say(w, 'set_field', refs=['s1.w3 "ta"', 's1.w4 "pa"'], field='Gloss', value='Y')
    assert got.startswith('Planned 2 changes'), got
    assert [v[1:3] + (v[4],) for v in planned_values(w)] == [
        (1, 'w-1-1', 'X'), (2, '', 'X'), (3, 'w-1-2', 'Y'), (4, 'w-1-3', 'Y')]


def test_a_call_with_one_reference_ambiguous_says_which():
    w = mixed()
    got = say(w, 'set_field', refs=['s1.w1', 's1.w2'], field='Gloss', value='X')
    assert got.startswith('Not planned: 1 of 2 references, which names different words in the numberings of a '
                          'sentence this plan retypes. s1.w2 is "ta" as read'), got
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
        'Error: Not planned: the 2 references, each naming different words in the numberings of a sentence this '
        'plan retypes. s1.w2 is "ta" as read and "∅" once retyped. For "∅" send s1.w2 "∅". For "ta" send s1.w3 '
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
    words, the others staged, and the one left out is kept for the report
    (REV-GUARD S2), by its sentence, field and reference."""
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
    assert [(e['sentence_id'], e['code'], e['what']) for e in w.left()] == [
        ('s-1', 'ambiguous', 'Gloss on s1.w2, which names different words in the numberings of a sentence this job '
                             'retypes')], w.left()


def test_a_job_reports_each_reference_left_out_until_a_later_call_stages_one_of_its_words():
    """The report names every value set_field left out as ambiguous, once per
    field, by its document and sentence: plain data the job page labels by its
    code. A later call of the piece that stages the field on a word the
    reference may name takes it off the list. A value in another field does
    not."""
    from plaid_agent.igt.job import IgtRunner
    w = job_ws()
    got = say(w, 'set_field', refs=['s1.w1', 's1.w2', 's1.w3'], values={'Gloss': 'X', 'POS': 'N'})
    assert got.startswith('Not planned: 2 of 3 references'), got
    left = IgtRunner.refused_of(w, 'd1')
    assert [(e['document'], e['sentence'], e['code'], e['what'].split(',')[0]) for e in left] == [
        ('d1', 's1', 'ambiguous', 'Gloss on s1.w2'), ('d1', 's1', 'ambiguous', 'Gloss on s1.w3'),
        ('d1', 's1', 'ambiguous', 'POS on s1.w2'), ('d1', 's1', 'ambiguous', 'POS on s1.w3')], left
    # The offer for "∅", the new word s1.w2 may name, sent with the value
    # left out, in Gloss only.
    assert 'Error' not in say(w, 'set_field', refs=['s1.w2 "∅"'], field='Gloss', value='X')
    assert [e['what'].split(',')[0] for e in w.left()] == ['Gloss on s1.w3', 'POS on s1.w2', 'POS on s1.w3']
    # Another value on a word it may name is another value.
    assert 'Error' not in say(w, 'set_field', refs=['s1.w3 "ta"'], field='POS', value='V')
    assert [e['what'].split(',')[0] for e in w.left()] == ['Gloss on s1.w3', 'POS on s1.w2', 'POS on s1.w3']
    # "ta", the word s1.w2 named as read and s1.w3 names once retyped, given
    # the POS left out: one staged value clears one entry, the earliest it
    # matches, so POS on s1.w3 stays listed (REV-ASSIST F4).
    assert 'Error' not in say(w, 'set_field', refs=['s1.w3 "ta"'], field='POS', value='N')
    assert [e['what'].split(',')[0] for e in w.left()] == ['Gloss on s1.w3', 'POS on s1.w3']


def test_a_value_staged_before_the_reference_was_left_out_clears_nothing():
    """REV-ASSIST F4: only a LATER call clears an entry. Here "∅" holds the
    Gloss X from an earlier call, and the ambiguous s1.w2 left out after it
    stays listed."""
    w = job_ws()
    assert 'Error' not in say(w, 'set_field', refs=['s1.w2 "∅"'], field='Gloss', value='X')
    got = say(w, 'set_field', refs=['s1.w1', 's1.w2'], field='Gloss', value='X')
    assert got.startswith('Not planned: 1 of 2 references'), got
    assert [e['what'].split(',')[0] for e in w.left()] == ['Gloss on s1.w2']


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


# --- REV-GUARD: the numberings the model was shown ---------------------------------------

def stale(w):
    """The conversation read s1 before another person changed it: its print
    as read is not the sentence's now. Set after the retype, which a stale
    read would refuse first, so the read the retype's listing counts as
    (``retyped.note_listing``, REV4 S3) is taken back with it."""
    w.read_before = {'d1': {'1': w.words_print(w.doc('d1').sentences[0])[:5] + 'stale000:stale000'}}
    w.read_now = {}
    w.planning = True


#: What a chat's model is told when a change in s1 can be named only by a
#: number an earlier listing gives to another word (REV4 S4).
NUMBERED_OTHERWISE = ('This conversation cannot make this change in s1, since an earlier retype numbered its words '
                      'otherwise and that numbering is still in your context. Tell the user so: they can make it by '
                      'hand, or in a new conversation. Discarding that retype\'s plan does not change this.')


MOVED_WORDS = ('Error: "Text 1" {ref}: the words of s1 have changed since this conversation read them. Read s1 '
               'again with read_document and name its words by the numbers it shows now.')


def test_a_reference_into_a_retyped_sentence_read_before_another_persons_edit_is_refused():
    """REV-GUARD M1: the conversation read s1 as "a b c", another person
    typed "x" in front, and a retype was planned. "As read" is the model's
    read, not the sentence now: s1.w3 was "c" to the model and is "b" now
    and once retyped, so it was staged on "b". Now any reference into the
    sentence, by number or by form, is refused as any other is."""
    w = ws_of([['x', 'a', 'b', 'c']])
    assert not say(w, 'retype_sentence', ref='s1', text='x a ∅ b c.').startswith('Error')
    stale(w)
    for ref in ('s1.w3', 's1.w4 "b"', 's1."b"'):
        assert say(w, 'set_field', refs=[ref], field='Gloss', value='C') == MOVED_WORDS.format(ref=ref)
    assert not planned_values(w)


def test_a_retype_of_a_sentence_read_before_another_persons_edit_is_refused():
    """The new text is typed against the words read: another person's word
    would be typed over unseen. The refusal fits a retype, which names no
    word (REV2-GUARD S1)."""
    w = ws_of([['x', 'a', 'b', 'c']])
    stale(w)
    assert say(w, 'retype_sentence', ref='s1', text='a ∅ b c.') == (
        'Error: "Text 1" s1: s1 has changed since this conversation read it. Read s1 again with read_document, then '
        'retype it.')
    assert not w.ops


def test_a_second_retype_keeps_the_first_listing_as_a_numbering():
    """REV-GUARD M2: s1 "a b c" retyped "∅ a b c" (w1 is "∅"), then "a ∅ b
    c" (w1 is "a"). A bare s1.w1 names "a" as read and once retyped, and "∅"
    by the first listing, still in the model's context: it was staged on
    "a". Now it is refused, with what each listing gave."""
    w = ws_of([['a', 'b', 'c']])
    say(w, 'retype_sentence', ref='s1', text='∅ a b c.')
    out = say(w, 'retype_sentence', ref='s1', text='a ∅ b c.')
    assert out.endswith('s1 once retyped: s1.w1 "a", s1.w2 "∅" (new), s1.w3 "b", s1.w4 "c". In this plan, name '
                        'these words with their forms, as listed.'), out
    got = say(w, 'set_field', refs=['s1.w1'], field='Gloss', value='he')
    assert got == ('Error: Not planned, in a sentence this plan retypes: s1.w1 is "∅" as an earlier retype listed it '
                   'and "a" once retyped. For "a" send s1.w1 "a". "∅" as an earlier retype listed it was a new word '
                   'of that retype, and this retype makes no new "∅" there, so no value can be planned on it. '
                   'Nothing was planned.'), got
    assert not planned_values(w)
    assert say(w, 'set_field', refs=['s1.w1 "a"', 's1.w3 "b"'], field='Gloss', value='x').startswith(
        'Planned 2 changes')
    assert [v[1:3] for v in planned_values(w)] == [(1, 'w-1-1'), (3, 'w-1-2')]


def test_a_third_retype_keeps_both_earlier_listings():
    w = ws_of([['a', 'b', 'c']])
    for text in ('∅ a b c.', 'a ∅ b c.', 'a b ∅ c.'):
        say(w, 'retype_sentence', ref='s1', text=text)
    assert [[p['surface'] for p in e] for e in shown_listings(w, w.doc('d1').sentences[0])] == [
        ['∅', 'a', 'b', 'c'], ['a', '∅', 'b', 'c'], ['a', 'b', '∅', 'c']]
    # w2 is "a" by the first, "∅" by the second and "b" now.
    assert 'Not planned' in say(w, 'set_field', refs=['s1.w2'], field='Gloss', value='x')


def test_a_new_word_two_retypes_make_takes_a_value_by_its_form():
    """REV2-GUARD M2: a zero typed in front, then the sentence retyped again
    to fix a spelling. The zero is a new word in both listings, at w1: no id
    says it is the same word, its form and place do. With its form it takes
    the value, a bare number is told to carry the form, and the listing
    offers it."""
    w = ws_of([['ali', 'gam', 'akuna']])
    say(w, 'retype_sentence', ref='s1', text='∅ ali gam akuna.')
    out = say(w, 'retype_sentence', ref='s1', text='∅ ali gam akunna.')
    assert out.endswith('s1 once retyped: s1.w1 "∅" (new), s1.w2 "ali", s1.w3 "gam", s1.w4 "akunna". In this plan, '
                        'name these words with their forms, as listed.'), out
    got = say(w, 'set_field', refs=['s1.w1'], field='Gloss', value='he')
    assert got == ('Error: Not planned, in a sentence this plan retypes: s1.w1 is "ali" as read and "∅" once '
                   'retyped. For "∅" send s1.w1 "∅". For "ali" send s1.w2 "ali". Nothing was planned.'), got
    for ref in ('s1.w1 "∅"', 's1."∅"', 's1."∅"#1'):
        w2 = ws_of([['ali', 'gam', 'akuna']])
        say(w2, 'retype_sentence', ref='s1', text='∅ ali gam akuna.')
        say(w2, 'retype_sentence', ref='s1', text='∅ ali gam akunna.')
        assert say(w2, 'set_field', refs=[ref], field='Gloss', value='he').startswith('Planned 1 change'), ref
        assert [v[1:3] for v in planned_values(w2)] == [(1, '')], ref


def test_a_bare_number_on_a_new_word_two_retypes_list_is_told_to_carry_its_form():
    """Past the count as read, so only the listings number it: both give a
    new zero there."""
    w = ws_of([['ali', 'gam']])
    say(w, 'retype_sentence', ref='s1', text='ali gam ∅.')
    say(w, 'retype_sentence', ref='s1', text='alli gam ∅.')
    got = say(w, 'set_field', refs=['s1.w3'], field='Gloss', value='he')
    assert got == ('Error: Not planned, in a sentence this plan retypes: s1.w3 is "∅" once retyped, a new word, and '
                   'an earlier retype also listed a new "∅" there: only its form says they are the same word. For '
                   '"∅" send s1.w3 "∅". Nothing was planned.'), got


def test_a_word_with_no_exact_reference_says_what_to_do_instead():
    """No reference names it alone: the listing and the refusal say a value
    waits for the plan to be applied, and a job's piece that it cannot take
    one there."""
    w = ws_of([['a', 'b']])
    out = say(w, 'retype_sentence', ref='s1', text='A a b.')
    assert 'w1 "A" (new with no values) (no exact reference in this plan)' in out, out
    assert out.endswith('A word listed with no exact reference takes a value once this plan is applied.'), out
    got = say(w, 'set_field', refs=['s1.w1 "A"'], field='Gloss', value='x')
    assert got.endswith('No reference names the word once retyped alone in this plan. Plan its value once this plan '
                        'is applied. For the word as read send s1.w2 "a". Nothing was planned.'), got


def test_after_discard_plan_the_listings_shown_are_still_asked():
    """REV2-GUARD M1: s1 "a b c" retyped "∅ a b c" (listing: w2 "a", w3 "b",
    w4 "c"), discard_plan, then retyped "a b c ∅". Bare s1.w2, s1.w3 and s1.w4
    were staged on "b", "c" and the zero, the first listing still in the
    model's context. Now each is refused, and with no retype after the
    discard a bare number into the sentence is held to the listing too."""
    w = ws_of([['a', 'b', 'c']])
    say(w, 'retype_sentence', ref='s1', text='∅ a b c.')
    call_tool(w, 'discard_plan', {})
    say(w, 'retype_sentence', ref='s1', text='a b c ∅.')
    for ref in ('s1.w2', 's1.w3', 's1.w4'):
        assert say(w, 'set_field', refs=[ref], field='Gloss', value='x').startswith('Error: Not planned'), ref
    assert not planned_values(w)
    w = ws_of([['a', 'b', 'c']])
    say(w, 'retype_sentence', ref='s1', text='∅ a b c.')
    call_tool(w, 'discard_plan', {})
    got = say(w, 'set_field', refs=['s1.w2'], field='Gloss', value='x')
    assert got == ('Error: Text 1 s1.w2: s1.w2 is "b" as read, but an earlier retype listed s1 with "a" there, and '
                   'that retype is not in this turn\'s plan. For "b" as read send s1.w2 "b".'), got
    assert say(w, 'set_field', refs=['s1.w2 "b"'], field='Gloss', value='x').startswith('Planned 1 change')
    assert [o['token_id'] for o in w.ops] == ['w-1-2']


def test_a_value_staged_before_the_retype_is_said_to_move_with_its_word():
    """REV-GUARD S1: set_field s1.w1 then a retype typing a zero in front.
    The value stays on "a", now w2, and the answer says so, its old place
    with its form and numbering, so a model that meant the zero sees it."""
    w = ws_of([['a', 'b', 'c']])
    say(w, 'set_field', refs=['s1.w1'], field='Gloss', value='he')
    out = say(w, 'retype_sentence', ref='s1', text='∅ a b c.')
    assert ('Values planned earlier stay on their words: Gloss planned on s1.w1 "a" as read is now on s1.w2 "a". '
            's1 once retyped: ') in out, out
    assert [v[1:3] for v in planned_values(w)] == [(2, 'w-1-1')]
    # After a second retype, the old place is the earlier listing's.
    out = say(w, 'retype_sentence', ref='s1', text='∅ ∅ a b c.')
    assert 'Gloss planned on s1.w2 "a" as an earlier retype listed it is now on s1.w3 "a"' in out, out
    # A value whose number does not change is not said.
    w = ws_of([['a', 'b', 'c']])
    say(w, 'set_field', refs=['s1.w1'], field='Gloss', value='he')
    assert 'Values planned earlier' not in say(w, 'retype_sentence', ref='s1', text='a b ∅ c.')


def test_retyping_a_sentence_back_to_its_text_takes_the_retype_back():
    """REV-GUARD N5: the answer was "Planned 0 changes" while the plan kept
    the earlier retype. It is taken back now, its listing still asked. With
    values on its words by its numbering it stays, and the answer says
    why."""
    w = ws_of([['a', 'b', 'c']])
    say(w, 'retype_sentence', ref='s1', text='∅ a b c.')
    got = say(w, 'retype_sentence', ref='s1', text='a b c.')
    assert got == 'Took back the planned retype of s1: it keeps its text. The plan now holds 0 changes.', got
    assert not w.ops
    assert say(w, 'set_field', refs=['s1.w1'], field='Gloss', value='x').startswith('Error: Text 1 s1.w1: s1.w1 is')
    w = ws_of([['a', 'b', 'c']])
    say(w, 'retype_sentence', ref='s1', text='∅ a b c.')
    say(w, 'set_field', refs=['s1.w1 "∅"'], field='Gloss', value='he')
    got = say(w, 'retype_sentence', ref='s1', text='a b c.')
    assert got == ('Error: Text 1 s1: this is the text s1 has now, and this plan retypes it as "∅ a b c." with values '
                   'on its words as that retype numbers them (Text 1 s1.w1 "∅" (new): Gloss = "he"), so the retype '
                   'stays in the plan. To keep the text as it is, discard_plan drops the whole plan, then plan again '
                   'without the retype.'), got
    assert len(w.ops) == 2
    # with no retype planned, the same text is no change, as before
    assert say(ws_of([['a', 'b', 'c']]), 'retype_sentence', ref='s1', text='a b c.').startswith('Planned 0 changes')


def test_the_executor_refuses_a_value_whose_number_and_word_disagree_before_writing_anything():
    """REV-GUARD N1, REV2-GUARD S2: the value is checked against the word
    it was staged on in the retype's own planned words before the text edit
    is sent, so a disagreement writes nothing, the edit included."""
    import copy
    from fixtures import FakeClient as FC, fake_ws as fws
    from test_retype_word_refs import INSERTED, _Server, _glossed
    from plaid_agent.igt.plan import PlanError, execute_plan, normalize_ops
    from plaid_agent.igt.project import load_project
    from plaid_agent.core.tools import ValueRefusal
    c = FC(documents={'d1': _glossed()})
    _Server(c, INSERTED)
    body = c._documents['d1']['text_layers'][0]['text']['body']
    w = fws(c)
    call_tool(w, 'retype_sentence', {'document': 'd1', 'ref': 's1', 'text': 'Ali-di ∅ gam akuna.'})
    call_tool(w, 'set_field', {'document': 'd1', 'refs': ['s1.w3 "gam"'], 'field': 'Gloss', 'value': 'fish!'})
    ops, _notes = normalize_ops(copy.deepcopy(w.ops))
    ops[1]['planned_word']['index'] = 4  # "akuna", while its word is "gam"
    with pytest.raises((ValueRefusal, PlanError), match='does not name the word at its place in the retype'):
        execute_plan(c, ops, source='s', label='l', project=load_project(c, 'p1'))
    assert not c.writes and not c.batches
    assert c._documents['d1']['text_layers'][0]['text']['body'] == body



# --- tools that take a word number alone ---------------------------------------------------
# split_sentence's before_word, analyze_sentence's items (by place in a
# sentence or a run) and a morpheme of a planned analysis (sN.wN.mN, found
# by its word's number outside resolve_in) take no form beside a number, so
# each is held to every numbering the conversation showed: refused where a listing
# not in the plan gives another word at that number, and refused in a
# sentence the plan retypes, as before.

def discarded(text, words=('a', 'b', 'c')):
    """s1 as ``words``, retyped as ``text``, then discard_plan: the listing
    stays in the model's context, the plan holds nothing."""
    w = ws_of([list(words)])
    say(w, 'retype_sentence', ref='s1', text=text)
    call_tool(w, 'discard_plan', {})
    assert not w.ops
    return w


def test_split_before_a_number_a_dropped_listing_gives_another_word_is_refused():
    w = discarded('a b x c.')
    got = say(w, 'split_sentence', ref='s1', before_word=3)
    assert got == ('Error: Text 1 s1: before_word 3 is w3 "c" as read, but an earlier retype listed s1 with "x" '
                   'there, and that retype is not in this turn\'s plan. before_word takes a number alone, so it cannot '
                   'say which. ' + NUMBERED_OTHERWISE), got
    assert not w.ops
    # w2 is "b" in both numberings: split there.
    assert say(w, 'split_sentence', ref='s1', before_word=2).startswith('Planned 1 change')
    assert w.ops[0]['position'] == w.doc('d1').sentences[0].words[1].begin


def test_split_in_a_sentence_the_plan_retypes_is_refused():
    w = ws_of([['a', 'b', 'c']])
    say(w, 'retype_sentence', ref='s1', text='∅ a b c.')
    got = say(w, 'split_sentence', ref='s1', before_word=2)
    assert 'this plan retypes s1' in got and 'Split it once the retype is applied.' in got, got
    assert [o['kind'] for o in w.ops] == ['edit_text']


def test_analyze_sentence_by_numbers_a_dropped_listing_gives_otherwise_is_refused_whole():
    w = discarded('∅ a b c.')
    got = say(w, 'analyze_sentence', sentences=[{'ref': 's1', 'words': ['a x', 'b y', 'c z']}])
    assert got == ('Error: s1 not staged: an earlier retype listed s1 with other words at these numbers, and that '
                   'retype is not in this turn\'s plan. w1 is "a" as read and "∅" there. w2 is "b" as read and "a" '
                   'there. w3 is "c" as read and "b" there. analyze_sentence names words by number alone, so it '
                   'cannot say which. Segment such a word with set_analysis, naming it with its form: s1.w1 "a", '
                   's1.w2 "b", s1.w3 "c".'), got
    assert not w.ops
    # A run is held to it the same way.
    got = say(w, 'analyze_sentence', sentences=[{'ref': 's1.w2-w3', 'words': ['b y', 'c z']}])
    assert got.startswith('Error: s1.w2-w3 not staged: an earlier retype listed s1'), got
    # The form named, set_analysis stages on the word as read.
    assert say(w, 'set_analysis', ref='s1.w2 "b"', morphemes=[{'form': 'b'}]).startswith(('Planned', 'Nothing'))


def test_analyze_sentence_writes_the_words_every_numbering_agrees_on():
    w = discarded('a b x c.')
    got = say(w, 'analyze_sentence', sentences=[{'ref': 's1', 'words': ['a-i x-y', 'b-j y-z', '_']}])
    assert not got.startswith('Error'), got
    assert {o['word_id'] for o in w.ops if o['kind'] == 'set_analysis'} == {'w-1-1', 'w-1-2'}
    # w3 is "c" as read and the new "x" in the listing: refused.
    w = discarded('a b x c.')
    got = say(w, 'analyze_sentence', sentences=[{'ref': 's1', 'words': ['_', '_', 'c-k z-q']}])
    assert got.startswith('Error: s1 not staged: an earlier retype listed s1') and 'w3 is "c" as read and "x"' in got
    assert not w.ops


def test_analyze_sentence_in_a_sentence_the_plan_retypes_is_refused():
    w = ws_of([['a', 'b', 'c']])
    say(w, 'retype_sentence', ref='s1', text='∅ a b c.')
    got = say(w, 'analyze_sentence', sentences=[{'ref': 's1', 'words': ['a x', 'b y', 'c z']}])
    assert got.startswith('Error: s1 not staged: s1.w1 is in a sentence retyped in this plan'), got
    assert [o['kind'] for o in w.ops] == ['edit_text']


@pytest.mark.parametrize('tool,args', [
    ('set_field', {'refs': ['s1.w2.m1'], 'field': 'Morph Gloss', 'value': 'q'}),
    ('set_morpheme', {'ref': 's1.w2.m2', 'type': 'suffix'}),
    ('link_entry', {'refs': ['s1.w2.m1'], 'entry_form': 'Ali'}),
    ('unlink_entry', {'refs': ['s1.w2.m1']}),
])
def test_a_morpheme_of_a_planned_analysis_is_held_to_a_dropped_listing(tool, args):
    """The analysis planned on "b" by its form, then a morpheme named under
    the bare number w2, which the dropped listing gives to "a"."""
    w = discarded('∅ a b c.')
    assert say(w, 'set_analysis', ref='s1.w2 "b"', morphemes=[{'form': 'b'}, {'form': 'x'}]).startswith('Planned')
    before = [dict(o) for o in w.ops]
    got = say(w, tool, **args)
    assert got.startswith('Error: Text 1 s1.w2.m'), got
    assert ('s1.w2 is "b" as read, but an earlier retype listed s1 with "a" there, and that retype is not in this '
            'turn\'s plan. A morpheme is named by its word\'s number alone, so it cannot say which. '
            + NUMBERED_OTHERWISE) in got, got
    assert w.ops == before


def test_a_morpheme_of_a_planned_analysis_every_numbering_agrees_on_is_staged():
    w = discarded('a b x c.')
    assert say(w, 'set_analysis', ref='s1.w2', morphemes=[{'form': 'b'}, {'form': 'x'}]).startswith('Planned')
    got = say(w, 'set_morpheme', ref='s1.w2.m2', type='suffix')
    assert got.startswith('Planned'), got


def test_a_later_call_naming_a_value_its_word_holds_already_clears_the_entry():
    """REV-ASSIST F9, under R1: a later call naming a value its word holds
    already stages nothing, and counts as giving it, when the word came to
    hold it after the entry was left out. s1.w2 ("∅" or "ta") and s1.w3
    ("ta" or "pa") are left out with X. Call 2 gives "ta" X, which takes off
    the earliest entry. Call 3 says "ta" X again: nothing is staged, and the
    second entry goes too. A value the word held before the entry was left
    clears nothing (``test_a_restatement_of_a_value_planned_before_the_entry_clears_nothing``)."""
    w = job_ws()
    got = say(w, 'set_field', refs=['s1.w1', 's1.w2', 's1.w3'], field='Gloss', value='X')
    assert got.startswith('Not planned: 2 of 3 references'), got
    assert [e['what'].split(',')[0] for e in w.left()] == ['Gloss on s1.w2', 'Gloss on s1.w3']
    say(w, 'set_field', refs=['s1.w3 "ta"'], field='Gloss', value='X')
    assert [e['what'].split(',')[0] for e in w.left()] == ['Gloss on s1.w3']
    got = say(w, 'set_field', refs=['s1.w3 "ta"'], field='Gloss', value='X')
    assert got.startswith('Nothing to change'), got
    assert w.left() == []


def test_a_reference_left_out_is_kept_when_a_word_it_may_mean_holds_a_value_the_next_piece_will_not_fill():
    """REV-ASSIST F8: after a text edit a job takes the sentence again and
    fills what is empty (RPF3-B), so a refusal that only fills empty words is
    not listed. s1.w2 is "∅", new and empty, once retyped, and "ta", which
    holds a gloss, as read. Judged by "∅" alone it was not listed, and a
    value meant for "ta" was lost with no line in the report."""
    from plaid_agent.igt import targets as tg
    w = job_ws()
    w.fills = [t for t in tg.fillable(w.project) if t.name == 'Gloss']
    args = {'document': 'd1', 'refs': ['s1.w2'], 'field': 'Gloss', 'value': 'X'}
    w.calling = ('set_field', args)
    say(w, 'set_field', refs=['s1.w2'], field='Gloss', value='X')
    assert [e['what'].split(',')[0] for e in w.left()] == ['Gloss on s1.w2']
    # A reference whose every word is new or empty is the next piece's.
    w = job_ws()
    w.fills = [t for t in tg.fillable(w.project) if t.name == 'POS']
    w.calling = ('set_field', {**args, 'field': 'POS'})
    say(w, 'set_field', refs=['s1.w2'], field='POS', value='N')
    assert w.left() == []


def test_after_discard_plan_the_reference_offered_names_the_word_in_every_listing():
    """s1 "a a" retyped "∅ a a" and discarded: s1.w2 is the second "a" as
    read and the first in the listing, so its form beside the number does
    not say which. The refusal offers the reference that names it in both,
    by form and occurrence, and that one is staged on it."""
    w = ws_of([['a', 'a']])
    say(w, 'retype_sentence', ref='s1', text='∅ a a.')
    call_tool(w, 'discard_plan', {})
    got = say(w, 'set_field', refs=['s1.w2'], field='Gloss', value='x')
    assert got == ('Error: Text 1 s1.w2: s1.w2 is "a" as read, but an earlier retype listed s1 with "a" there, and '
                   'that retype is not in this turn\'s plan. For "a" as read send s1."a"#2.'), got
    assert say(w, 'set_field', refs=['s1."a"#2'], field='Gloss', value='x').startswith('Planned 1 change')
    assert [o['token_id'] for o in w.ops] == ['w-1-2']


def test_a_word_two_earlier_listings_give_alike_is_named_once():
    """Two earlier retypes both listed "a" at s1.w2: the answer names that
    word once, with one reference for it."""
    w = ws_of([['a', 'b', 'c']])
    say(w, 'retype_sentence', ref='s1', text='∅ a b c.')
    say(w, 'retype_sentence', ref='s1', text='∅ a b c d.')
    say(w, 'retype_sentence', ref='s1', text='∅ ∅ a b c.')
    got = say(w, 'set_field', refs=['s1.w2'], field='Gloss', value='x')
    assert got == ('Error: Not planned, in a sentence this plan retypes: s1.w2 is "b" as read, "a" as an earlier '
                   'retype listed it, and "∅" once retyped. For "∅" send s1.w2 "∅". For "b" send s1.w4 "b". For "a" '
                   'send s1.w3 "a". Nothing was planned.'), got


def test_a_morpheme_named_with_its_form_is_held_to_a_dropped_listing_all_the_same():
    """The form beside a morpheme's number is the morpheme's, never its
    word's, so it says nothing of which word the number names: the
    morpheme is refused as one named by its word's number alone."""
    w = discarded('∅ a b c.')
    assert say(w, 'set_analysis', ref='s1.w2 "b"', morphemes=[{'form': 'b'}, {'form': 'x'}]).startswith('Planned')
    before = [dict(o) for o in w.ops]
    got = say(w, 'set_field', refs=['s1.w2.m1 "b"'], field='Morph Gloss', value='q')
    assert got.startswith('Error: Text 1 s1.w2.m1'), got
    assert 'A morpheme is named by its word\'s number alone, so it cannot say which.' in got, got
    assert w.ops == before


def test_a_merge_staged_again_after_a_value_is_not_held_to_a_dropped_listing():
    """A value on a merged word stages the merge again after it, by its
    words' numbers as read (``restage_merges``). That is the plan's own
    merge, not a number the model wrote, so a listing never refuses it and
    the merge stays in the plan."""
    w = discarded('∅ a b c.')
    assert say(w, 'merge_words', refs=['s1.w2 "b"', 's1.w3 "c"']).startswith('Planned')
    got = say(w, 'set_field', refs=['s1.w2 "b"'], field='Gloss', value='x')
    assert got.startswith('Planned'), got
    assert [o['kind'] for o in w.ops] == ['set_span', 'merge_words']


def test_a_restatement_of_a_value_planned_before_the_entry_clears_nothing():
    """REV-ASSIST R1: "ta" got POS N in call 1. Call 2 left s1.w2 out with
    POS N. Call 3 restating "ta" POS N stages nothing and decides nothing
    new, so the entry stays."""
    w = job_ws()
    assert 'Error' not in say(w, 'set_field', refs=['s1.w3 "ta"'], field='POS', value='N')
    say(w, 'set_field', refs=['s1.w1', 's1.w2'], field='POS', value='N')
    assert [e['what'].split(',')[0] for e in w.left()] == ['POS on s1.w2']
    got = say(w, 'set_field', refs=['s1.w3 "ta"'], field='POS', value='N')
    assert got.startswith('Nothing to change'), got
    assert [e['what'].split(',')[0] for e in w.left()] == ['POS on s1.w2']


def test_a_second_retype_keeps_what_cleared_an_entry():
    """REV-ASSIST R2: a retype of the sentence again replaces each value op
    planned in it with one at its word's new number, and the record of the
    call that staged it went with the old op, so the entry came back."""
    w = job_ws()
    say(w, 'set_field', refs=['s1.w1', 's1.w2'], field='POS', value='N')
    say(w, 'set_field', refs=['s1.w3 "ta"'], field='POS', value='N')
    assert w.left() == []
    for text in ('ka ∅ ta pa.', 'ka ∅ ta pa ra.'):
        assert not say(w, 'retype_sentence', ref='s1', text=text).startswith('Error')
        assert w.left() == [], text


def test_a_failed_staging_block_puts_back_the_call_that_staged_a_value():
    """A staging block that restated a value op and then failed puts the old
    op back in the plan, and with it the record of the call that staged it:
    without it the value no longer cleared its entry, which came back on the
    job's report."""
    w = job_ws()
    say(w, 'set_field', refs=['s1.w1', 's1.w2'], field='POS', value='N')
    say(w, 'set_field', refs=['s1.w3 "ta"'], field='POS', value='N')
    assert w.left() == []
    # The op of the second call, which clears the entry the first one left.
    i = max(i for i, o in enumerate(w.ops) if o.get('kind') == 'set_span' and o.get('value') == 'N')
    restated = dict(w.ops[i])
    with pytest.raises(RuntimeError):
        with w.staging():
            w.replace_op(i, restated)
            raise RuntimeError('refused')
    assert w.ops[i] is not restated
    assert w.left() == []
