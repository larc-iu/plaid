"""An "optional" clause in a query a model writes: layer names inside it are
resolved, a clause inside it written as an object is read as one anywhere
else is, and a null it leaves in a row renders."""

from plaid_agent.core import query as core_query

IDX = {'gloss': [('span-layer', 'id-gloss', 'Gloss')], 'words': [('token-layer', 'id-words', 'Words')]}


def test_the_clauses_inside_an_optional_are_read_as_clauses():
    q = core_query.parse_query({'find': ['?w', '?g'],
                          'where': [['token', '?w', {'layer': 'Words'}],
                                    ['optional', {'span': '?g', 'layer': 'Gloss'}, ['covers', '?g', '?w']]]})
    assert core_query.rewrite(q, IDX, str)['where'][1] == [
        'optional', ['span', '?g', {'layer': 'id-gloss'}], ['covers', '?g', '?w']]


def test_a_null_cell_renders():
    row = {'return': 'entities', 'columns': ['w', 'g'], 'count': 1,
           'results': [[{'id': 'x' * 36, 'begin': 0, 'end': 2, 'value': 'aa', 'layer': 'l'}, None]]}
    assert core_query.render(row, {}, 10, {}, {}, {}).splitlines()[1].endswith('\tNone')
