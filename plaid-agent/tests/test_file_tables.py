"""An attached table is read as the table a person sees: its delimiter is the
one its header is cut by, and a quotation mark nobody closed never swallows
the rows after it."""

import pytest

from plaid_agent.core import filetools
from plaid_agent.core.files import Attachment, read_table

ROWS = ''.join(f'w{i},g{i},n{i}\n' for i in range(60))


def _file(name, text):
    a = Attachment({'id': 'f', 'name': name, 'bytes': len(text), 'lines': text.count('\n')}, lambda f, n: text)
    return a


@pytest.mark.parametrize('cell', ["kai,food,'eat'; 'food'", 'kai,food,"\'eat\'; \'food\'"', "kai,food,'food'|x"])
def test_one_quoted_cell_does_not_choose_the_delimiter(cell):
    columns, rows = read_table('lexicon.csv', f'form,gloss,note\n{ROWS}{cell}\n')
    assert columns == ['form', 'gloss', 'note'] and len(rows) == 61
    assert rows[-1]['form'] == 'kai'


@pytest.mark.parametrize('sep', [',', ';', '\t', '|'])
def test_the_header_says_the_delimiter(sep):
    other = ';' if sep == ',' else ','
    text = f'form{sep}"a{sep} b"{sep}note\n1{sep}2{other} 2{other} 2{other} 2{sep}3\n'
    assert read_table('x.csv', text)[1][0]['note'] == '3'


def test_a_file_of_one_column_stays_one_column():
    assert read_table('x.csv', 'form\nkai\n') == (['form'], [{'form': 'kai'}])


def test_an_unclosed_quote_swallows_no_rows_and_the_note_says_so():
    lines = ['form\tgloss\tn'] + [f'w{i}\tg{i}\tx' for i in range(200)]
    lines[11] = 'kai\t"to eat\tx'
    a = _file('words.tsv', '\n'.join(lines) + '\n')
    columns, rows = a.table()
    assert len(rows) == 200 and rows[10] == {'form': 'kai', 'gloss': '"to eat', 'n': 'x'}
    note = filetools.note([a])
    assert 'a table of 200 rows' in note and 'quotation mark in this file is never closed' in note


def test_an_unclosed_quote_in_a_long_file_does_not_fail_the_message():
    text = 'form,gloss\nkai,"to eat\n' + 'w,g\n' * 40000
    a = _file('words.csv', text)
    assert 'a table of 40,001 rows' in filetools.note([a])


def test_a_closed_quote_reads_as_before():
    a = _file('x.csv', 'a,b\n1,"two\nlines, ""x"""\n2,to "eat\n')
    assert a.table()[1] == [{'a': '1', 'b': 'two\nlines, "x"'}, {'a': '2', 'b': 'to "eat'}]
    assert 'never closed' not in filetools.note([a])


def test_a_stray_quote_after_a_closed_cell_never_raises():
    text = 'a,b\n1,"x"y\n2,"z\n' + 'w,g\n' * 40000
    assert len(read_table('x.csv', text)[1]) == 40002


def test_two_unclosed_quotes_do_not_close_each_other_over_the_rows_between():
    a = _file('x.csv', 'form,gloss\na,"dog\nb,"cat\nc,x\n')
    assert a.table()[1] == [{'form': 'a', 'gloss': '"dog'}, {'form': 'b', 'gloss': '"cat'}, {'form': 'c', 'gloss': 'x'}]
    assert 'never closed' in filetools.note([a])


@pytest.mark.parametrize('header,columns', [('"Form\n(ipa)";Gloss', ['Form\n(ipa)', 'Gloss']),
                                            ('"Form\n(ipa)";Gloss, en', ['Form\n(ipa)', 'Gloss, en']),
                                            ('"Form, ipa";Gloss', ['Form, ipa', 'Gloss'])])
def test_a_header_cell_in_quotation_marks_is_read_whole_for_the_delimiter(header, columns):
    assert read_table('x.csv', f'{header}\r\na;b\r\n') == (columns, [dict(zip(columns, 'ab'))])
