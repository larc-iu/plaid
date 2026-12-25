"""The lookup plug-in's own rules: which spelling answers a word, and a
morpheme in several pieces learned, scored and answered whole."""

import igt_fake as F
from plaid_client.workflows.igt import derive
from plaid_models.plugins import lookup


def word(form, segments, glosses, gaps=None):
    return {'form': form, 'segments': segments, 'glosses': glosses, 'joiners': ['-'] * (len(segments) - 1),
            **({'gaps': gaps} if gaps else {})}


GESAGT = word('gesagt', ['ge_t', 'sag'], ['PTCP', 'say'], [[1], None])


def learned(tmp_path, *words):
    plugin = lookup.LookupPlugin()
    return plugin.load(plugin.train([{'id': 's', 'words': list(words)}], tmp_path, None, lambda m: None))


def test_the_exact_spelling_answers_first_and_then_any_letter_case(tmp_path):
    model = learned(tmp_path, word('Dogs', ['Dog', 's'], ['dog', 'PL']), word('DOGS', ['DOG', 'S'], ['dog', 'PL']),
                    word('dogs', ['dogs'], ['hounds']), word('Cats', ['Cats'], ['cats']))
    a, share = lookup.answer_for(model, 'dogs')
    assert (a['segments'], share) == (['dogs'], 1)
    # Never seen as "dOgs": the split, twice of three, in small letters.
    a, share = lookup.answer_for(model, 'dOgs')
    assert (a['segments'], round(share, 2)) == (['dog', 's'], 0.67)
    # One piece that is the word takes the word's own spelling.
    assert lookup.answer_for(model, 'cats')[0]['segments'] == ['cats']
    assert lookup.answer_for(model, 'CATS')[0]['segments'] == ['CATS']
    assert lookup.answer_for(model, 'birds') is None
    # What people typed for this spelling is theirs, and is written so.
    model = learned(tmp_path, word('Der', ['der'], ['the']))
    a, _ = lookup.answer_for(model, 'Der')
    assert (a['segments'], a['as_typed']) == (['der'], True)
    assert 'as_typed' not in lookup.answer_for(model, 'DER')[0]


def test_a_capital_that_two_small_letters_have_finds_either_and_writes_its_letters(tmp_path):
    model = learned(tmp_path, word('ışıklar', ['ışık', 'lar'], ['light', 'PL']),
                    word('straße', ['straße'], ['street']))
    assert lookup.answer_for(model, 'IŞIKLAR')[0]['segments'] == ['ışık', 'lar']
    assert lookup.answer_for(model, 'STRASSE')[0]['segments'] == ['STRASSE']
    assert lookup.answer_for(model, 'işiklar') is None and lookup.answer_for(model, 'strasse') is None


def test_a_word_that_begins_with_a_capital_i_is_counted_once(tmp_path):
    model = learned(tmp_path, word('Ivans', ['Ivan', 's'], ['Ivan', 'PL']))
    got, share = lookup.answer_for(model, 'IVANS')
    assert got['segments'] == ['ivan', 's'] and share == 1.0


def test_a_word_in_pieces_is_learned_whole_and_scored_piece_by_piece(tmp_path):
    model = learned(tmp_path, GESAGT)
    assert lookup.answer_for(model, 'Gesagt')[0]['gaps'] == [[1], None]
    assert lookup.as_text(GESAGT) == {'morphemes': 'ge-sag-t', 'glosses': 'PTCP-say-PTCP'}
    artifact = tmp_path / 'model'
    scores = lookup.LookupPlugin().score(artifact, [{'id': 'h', 'words': [
        GESAGT, word('gesagt', ['ge', 'sag', 't'], ['PTCP', 'say', 'PTCP'])]}], lambda m: None)
    # Three separate morphemes are another analysis, said alike.
    assert (scores['correct'], scores['words'], scores['gloss_mer'], scores['segmentation_f1']) == (1, 2, 0, 1)


def test_a_words_gap_lists_are_read_from_the_document():
    doc = F.document('x', [[('gesagt', [('ge_t', 'PTCP'), ('sag', 'say')], 'human')]])
    layers = next(tl for tl in doc['text_layers'])['token_layers']
    morphs = next(tk for tk in layers if tk['id'] == F.MORPH)['tokens']
    morphs[0]['metadata']['pieceGaps'] = [1]
    [s], gloss = derive(doc, F.WORD, F.MORPH, F.SENT, gloss_field='Gloss')
    assert lookup.trusted_word(s['words'][0], gloss, {}) == GESAGT
    # A word with none keeps the shape a trained model already holds.
    del morphs[0]['metadata']['pieceGaps']
    [s], gloss = derive(doc, F.WORD, F.MORPH, F.SENT, gloss_field='Gloss')
    assert 'gaps' not in lookup.trusted_word(s['words'][0], gloss, {})
    assert lookup.key_of(word('a', ['a'], ['x'])) == '[["a"], ["x"], []]'
