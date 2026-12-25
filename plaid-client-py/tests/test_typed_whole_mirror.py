"""``typed_whole`` and ``fits_typed`` (plaid_client.workflows.igt.derive)
against plaid-igt's own rule (``analysisMemory.js``) over every state a word
can be in: whose form it stores and how that is spelled, one morpheme or two,
its type, its gloss and its link, each of every provenance.

It skips where it cannot run (mirror_node), and does not skip when the two
disagree."""

import itertools
import json
import os
import subprocess

from plaid_client.workflows.igt import fits_typed, typed_whole, word_state

from mirror_node import IGT_MODULES, ROOT, node_or_skip

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'typed_whole_mirror.mjs')

#: No mark is a person's, and an import's too. The last is a mark no writer makes.
MARKS = [{}, {'prov': 'inferred', 'provSource': 'service:x'},
         {'prov': 'inferred', 'provSource': 'rule:analysis-precedent'},
         {'prov': 'inferred', 'provSource': 'service:x', 'provConfirmed': True},
         {'prov': 'contributed', 'provSource': 'user:c'},
         {'prov': 'contributed', 'provSource': 'user:c', 'provConfirmed': True},
         {'provConfirmed': True}, {'prov': 'other'}]
#: (the word, the forms its morpheme may store): none, emptied, the word, the
#: word in other letter case, another form.
WORDS = [('dogs', [None, '', 'dogs', 'Dogs', 'dog']), ('Dogs', [None, 'Dogs', 'dogs']),
         ('\u0130yi', ['\u0130yi', 'iyi']), ('\u039f\u0394\u039f\u03a3', ['\u039f\u0394\u039f\u03a3', '\u03bf\u03b4\u03bf\u03c2']),
         ('ISI', ['ISI', '\u0131s\u0131']), ('Stra\u00dfe', ['Stra\u00dfe', 'STRASSE']),
         ('caf\u00e9', ['cafe\u0301', 'cafe'])]
TYPES = [None, 'stem']
#: Analyses a machine may give: a split, and one piece of each spelling.
PIECES = [['dog', 's'], ['dogs', ''], ['dogs'], ['Dogs'], ['DOGS'], ['dog'], [''], ['iyi'], ['\u0130Y\u0130'],
          ['IYI'], ['\u03bf\u03b4\u03bf\u03c2'], ['\u03bf\u03b4\u03bf\u03c3'], ['caf\u00e9'], ['CAFE\u0301'], ['cafe'],
          ['isi'], ['\u0131s\u0131'], ['ISI'], ['stra\u00dfe'], ['strasse'], ['STRASSE']]


def _span(value, mark):
    return {'id': 'g', 'value': value, 'metadata': mark}


def _words():
    glosses = [None, *(_span('G', m) for m in MARKS)]
    links = [None, *({'id': 'l', 'vocab_item': 'item', 'metadata': m} for m in MARKS)]
    out = []
    for surface, forms in WORDS:
        for form, mark, morph_type, gloss, link in itertools.product(forms, MARKS, TYPES, glosses, links):
            meta = {**mark, **({} if form is None else {'form': form}),
                    **({'morphType': morph_type} if morph_type else {})}
            first = {'metadata': meta, 'gloss': gloss, 'link': link}
            out.append({'surface': surface, 'morphemes': [first]})
            if gloss is None and link is None:
                out.append({'surface': surface, 'morphemes': [first, {'metadata': {'form': 's', **mark},
                                                                      'gloss': None, 'link': None}]})
    return out


def _derived(word):
    """The word as ``derive`` gives it."""
    ms = [{'id': f'm{i}', 'metadata': m['metadata']} for i, m in enumerate(word['morphemes'])]
    on = list(zip(ms, word['morphemes']))
    return {'surface': word['surface'], 'morphs': ms,
            'morph_spans': {t['id']: [('glossL', m['gloss'])] if m['gloss'] else [] for t, m in on},
            'morph_links': {t['id']: [m['link']] if m['link'] else [] for t, m in on}}


def test_every_word_state_is_read_as_the_app_reads_it(tmp_path):
    words = _words()
    node = node_or_skip(SCRIPT, IGT_MODULES, ROOT / 'plaid-igt' / 'src' / 'domain' / 'analysisMemory.js')
    cases = tmp_path / 'cases.json'
    cases.write_text(json.dumps({'words': words, 'pieces': PIECES}))
    ran = subprocess.run([node, SCRIPT, str(cases)], capture_output=True, text=True, timeout=120)
    assert ran.returncode == 0, ran.stderr
    wrong, seen = [], {'typed': 0, 'split': 0, 'refused': 0}
    for word, app in zip(words, json.loads(ran.stdout), strict=True):
        w = _derived(word)
        own = typed_whole(w)
        fits = [fits_typed(own, forms) for forms in PIECES]
        if own != (app['form'] if len(word['morphemes']) == 1 else None):
            wrong.append(('form', word, own, app['form']))
        if app['unanalyzed'] != (word_state(w) == 'unanalyzed'):
            wrong.append(('unanalyzed', word, word_state(w), app['unanalyzed']))
        # The app suggests on unanalyzed words alone. A service also writes on
        # one whose gloss is an unchecked machine's, by the same rule.
        if app['unanalyzed'] and fits != app['fits']:
            wrong.append(('fits', word, fits, app['fits']))
        seen['typed'] += own is not None
        seen['split'] += app['unanalyzed'] and app['fits'][0]
        seen['refused'] += app['unanalyzed'] and not app['fits'][0]
    assert not wrong, (len(wrong), wrong[:5])
    assert all(seen.values()), seen
