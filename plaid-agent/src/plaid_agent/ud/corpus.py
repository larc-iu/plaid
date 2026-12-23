"""Corpus-wide reads, through the query engine.

How a query runs, how a pattern is written, and the three shapes of answer are
:mod:`plaid_agent.core.corpus`. What is here is the clauses that name what a
treebank annotates, and the reads built on them.

Two things that shape everything here:

* a span is joined to its token with ``['covers', '?span', '?token']``. A span
  clause itself takes only ``doc``, ``layer``, ``metadata`` and ``value``.
* a grouped result is read whole and sorted here. That is why the group limit
  is high: the whole group set has to arrive for the top of it to be the real
  top.
"""

from typing import Any, Dict, List

from ..core.corpus import Corpus as BaseCorpus, rx  # noqa: F401 - rx is re-exported
# A span that holds a value: a word whose lemma was never given, or was
# cleared, keeps a valueless lemma span while a relation hangs on it.
from .grew import ANY_VALUE  # noqa: F401 - re-exported
from .project import UdProject
from .tools import Workspace

# Documents a corpus read loads to show its hits. IGT sets the same budget
# lower: a hit there renders as a block of aligned lines rather than one KWIC
# line, so fewer documents fit in the same answer.
RENDER_DOC_BUDGET = 12


class Corpus(BaseCorpus):
    """Query helpers bound to one workspace."""

    def __init__(self, ws: Workspace):
        super().__init__(ws)
        self.p: UdProject = ws.project

    # --- clauses ----------------------------------------------------------

    def word(self, var: str = '?t', **c) -> list:
        """A syntactic word: the token every annotation hangs on."""
        return ['token', var, {'layer': self.p.word_layer_id, **c}]

    def field(self, name: str, var: str = '?s', **c) -> list:
        return ['span', var, {'layer': self.p.layer(name), **c}]

    def on(self, span_var: str, word_var: str = '?t') -> list:
        """The span sits on that word."""
        return ['covers', span_var, word_var]

    def dep(self, var: str = '?r', **c) -> list:
        return ['relation', var, {'layer': self.p.relation_layer_id, **c}]

    def unconfirmed(self, span_var: str = '?s') -> list:
        """A value a machine made that nobody has confirmed."""
        return ['not', ['span', span_var, {'metadata': {'provConfirmed': True}}]]

    def unconfirmed_relation(self, var: str = '?r') -> list:
        """The same, for a head: a dependency is a relation, not a span."""
        return ['not', ['relation', var, {'metadata': {'provConfirmed': True}}]]

    def bare_tokens(self) -> List[tuple]:
        """[(document id, tokens)] of the surface tokens no UD word is on
        yet (another app made them). A read shows each as a word with nothing
        on it, and it has no row on the word layer for a query to find."""
        return self.documents_with([['token', '?k', {'layer': self.p.token_layer_id}],
                                    ['not', self.word('?t'), ['within', '?t', '?k']]], '?k')

    # --- forms ----------------------------------------------------------
    #
    # A word's FORM is its token's surface text, unless a Form span overrides
    # it, which is what the parts of a multi-word token have ("al" is one
    # token, "a" and "el" are its Form spans). The engine does not know that
    # rule, but it knows both halves: the surface of every token WITHOUT a
    # Form span, and every Form span's value. Together they are the forms
    # exactly. Before this the form tools read twelve documents by name and
    # called it the corpus.

    def no_form_span(self, tok: str = '?t') -> list:
        return ['not', ['span', '?f', {'layer': self.p.layer('form')}], ['covers', '?f', tok]]

    def _merged_groups(self, first: List[list], second: List[list]) -> List[list]:
        """Two grouped results with the same key shape, summed by key and
        sorted by count.

        Both reads have already run by the time this is called, so the
        clipping of the FIRST one cannot be recovered here: it is remembered
        as each read happens (Clipping), and `clipped_note` answers for both.
        """
        counts: Dict[tuple, int] = {}
        for rows in (first, second):
            for row in rows:
                key = tuple(row[:-1])
                counts[key] = counts.get(key, 0) + int(row[-1] or 0)
        return sorted([list(k) + [n] for k, n in counts.items()], key=lambda r: -r[-1])

    def form_documents(self, spec: Dict[str, Any]) -> List[tuple]:
        """[(document id, hits)] for forms matching ``spec``, most hits first."""
        surface = self.group([self.word('?t', value=spec), self.no_form_span('?t')], ['?t.doc'])
        spans = self.group([self.field('form', '?f', value=spec)], ['?f.doc'])
        return [(row[0], row[-1]) for row in self._merged_groups(surface, spans) if row[0]]

    def form_values(self) -> List[list]:
        """[[form, count]] over the corpus."""
        surface = self.group([self.word('?t'), self.no_form_span('?t')], ['?t.value'])
        spans = self.group([self.field('form', '?f')], ['?f.value'])
        return self._merged_groups(surface, spans)

    def form_lemma_pairs(self) -> List[list]:
        """[[form, lemma, count]] over the corpus."""
        return self.form_pairs('lemma')

    def form_pairs(self, field: str) -> List[list]:
        """[[form, value of ``field``, count]] over the corpus: one grouped
        read for the words with a Form span and one for those without."""
        surface = self.group([self.word('?t'), self.no_form_span('?t'),
                              self.field(field, '?l'), self.on('?l')], ['?t.value', '?l.value'])
        spans = self.group([self.word('?t'), self.field('form', '?f'), self.on('?f'),
                            self.field(field, '?l'), self.on('?l')], ['?f.value', '?l.value'])
        return self._merged_groups(surface, spans)

    # --- size -------------------------------------------------------------

    def sizes(self) -> Dict[str, int]:
        """How much corpus there is: sentences and words."""
        # A sentence holding no word has no number in the app, and none here.
        return {'sentences': self.count([['token', '?s', {'layer': self.p.sentence_layer_id}],
                                         ['token', '?w', {'layer': self.p.token_layer_id}],
                                         ['within', '?w', '?s']], ['?s']),
                'words': self.count([self.word('?t')], ['?t'])}
