"""
LLM analysis service: retrieval-grounded interlinear glossing

Proposes a morpheme segmentation and morpheme glosses for the words of a
document with any chat model litellm can reach (OpenAI, Anthropic, Gemini,
Ollama, vLLM, any OpenAI-compatible server), grounded in the project's own
data. Serves the `analyze` task, exactly like the PolyGloss service, and
differs from it only in how a sentence becomes one interleaved
`GLOSS(seg)-GLOSS(seg)` line.

Per sentence the prompt carries, retrieved from Plaid:
  * lexicon entries whose form occurs inside one of the sentence's words,
    ranked by how often they have been linked in the project, with their
    gloss / part of speech / morph type;
  * the project's most similar sentences that a person has analyzed or
    verified, rendered in the same interleaved format, as examples of the
    project's glossing conventions;
  * the sentence's free translation, when it has one.
And once per run, in the system prompt: the tagset the gloss field is held
to, when it has one, with its tags, their meanings, and what its mode
allows, so the model glosses with the project's own abbreviations. Nothing
is enforced: a tag the model writes that is not listed lands as written and
shows in the Validation tab, which is the point (an off-list value from a
machine tells the linguist the list is incomplete or the model is wrong,
and snapping it to the nearest listed tag would hide that).
So a correction a person confirms is an example next run, and a lexicon
entry a person adds or links is evidence next run: the model improves with
the project without retraining (the GlossAssist / CWoMP loop, without
their model). Nothing here creates lexicon entries; linking proposed
morphemes to entries is the Auto-analyze dialog's link step, as for
PolyGloss.

Everything model-independent (document derivation, the write contract,
output parsing + alignment, batched writes with the recorded prediction) is
`plaid_client.workflows.igt`. The provider is chosen at launch:

    python services/igt_analyze_llm.py --url http://localhost:8085 --model openai/gpt-4o-mini
    python services/igt_analyze_llm.py --url ... --model ollama/llama3.1
    python services/igt_analyze_llm.py --url ... --model openai/my-model --api-base http://gpu-box:8000/v1 --api-key none

Keys come from the provider's environment variable or --api-key.
Requirements (on top of plaid-client): litellm.
"""

import argparse
import re
from typing import List, Optional

from plaid_client import BaseService, PRODUCTS, TASKS, Param
from plaid_client.service import requester_message
from plaid_client.workflows.llm import (BUSY_WAITING, ChatModel, UnansweredRun,
                                        add_model_arguments, setup_service)
from plaid_client.workflows.igt.config import read_lexicon_field, role_field
from plaid_client.workflows.igt.senses import build_sense_tree, morph_type_of
from plaid_client.workflows.igt.similar import Pool, features, pick
from plaid_client.workflows.igt import (
    derive, word_state, typed_whole, parse_interleaved, align_words, analysis_for,
    tagset_for, mode_rule, value_lines, entry_types_of, morph_type, gloss_of,
    PIECE_SEPARATOR, in_pieces, pieces_said,
)
from plaid_client.workflows.igt.analyze import (AnalysisProgress, begin_analysis, finish_analysis,
                                                read_analysis_request)

DEFAULT_SERVICE_ID = 'llm-analyzer'
DEFAULT_EXAMPLES = 20
DEFAULT_LEXICON_BUDGET = 60  # entries per prompt
TAGSET_BUDGET = 300  # tags shown to the model when the gloss field is held to a tagset

SUMMARY = """\
**LLM glossing** proposes a morpheme **segmentation** and **glosses** for
every word of the document with a language model, grounded in this project:
each sentence is sent with the lexicon entries found inside its words and
the project's most similar sentences that a person has analyzed, so the model
follows the project's own conventions and improves as the project grows.
If the gloss field is held to a tagset, the model is shown its tags and told
which are required, so it glosses with your abbreviations. The model reads
each word in the baseline, and the morphemes are written in the baseline.

- **Language** / **Metalanguage**: the object language's name and the
  language of glosses and translations.
- **Gloss field**: the morpheme-scope field that receives the glosses.
- **Examples**: how many analyzed sentences to show the model per sentence.
- **Overwrite human-edited annotations**: by default the service only writes
  words that have no analysis yet or whose analysis is entirely machine-made
  and unverified, other than one copied from a previous analysis. A word a
  person typed whole gets a gloss and is not split. Enable this
  to replace copied, human-made and human-verified analyses too (their
  morphemes, every morpheme field, and links are discarded).

Everything it writes is stamped machine-made and shows as unverified until a
person confirms it (edit, ✓, or Ctrl+Enter on the word).
"""

SYSTEM_PROMPT = """\
You are an expert in interlinear glossing (Leipzig Glossing Rules) working on a
documentation project. Given a sentence, produce its morpheme segmentation and
glosses in the INTERLEAVED format: for every input word, in order, one
whitespace-separated item of the form GLOSS(segment)-GLOSS(segment)..., where
each morpheme is its gloss followed by its surface segment in parentheses,
morphemes joined by '-' (affixes) or '=' (clitics). The segments of a word
must concatenate to the word as given. Output exactly one line: the glossed
words separated by single spaces, nothing else (no labels, no commentary).
Follow the project's conventions as shown by its lexicon and examples: reuse
their glosses for the same morphemes, their segmentation style, and their
gloss abbreviations. Grammatical glosses are UPPERCASE, lexical glosses are
lowercase. If a word cannot be segmented with confidence, keep it whole as
GLOSS(word)."""


#: Added to the system prompt for a run whose project holds a morpheme in
#: several pieces (:func:`load_examples`, :func:`pieces_in_lexicon`). Only then
#: is a "_" in the reply read that way: a project whose forms merely hold the
#: character keeps it as one.
PIECES_PROMPT = """\
A morpheme in several pieces (a circumfix, or a root interleaved with a
pattern) is written piece by piece where each piece is said, with '_' on the
side of a piece that faces the gap, and its one gloss repeated on every piece:
PTCP(ge_)-say(sag)-PTCP(_t). The lexicon lists it whole, as ge_t."""


def tagset_paragraph(tagset, max_values=TAGSET_BUDGET) -> str:
    """The gloss field's tagset as a rule for the model, appended to the
    system prompt for the run: what its mode allows, then the tags with
    their meanings. Empty when the field is free. It says an unlisted tag
    goes to the linguist for review rather than forbidding one, so a
    category the list lacks still comes out as itself and not as the
    nearest listed tag."""
    if not tagset:
        return ''
    head = f'The gloss field is held to the tagset "{tagset["name"]}". {mode_rule(tagset)}'
    lines = value_lines(tagset, max_values)
    if not lines:
        return head
    return (head + ' Use these tags, with these spellings, for what they cover. A tag that is not listed is '
            'shown to the linguist for review, so write one only where no listed tag means the same thing.\n'
            'Tags (tag: meaning):\n' + '\n'.join('  ' + line for line in lines))


#: A label before the glossed line, such as 'Glosses: '. A colon inside a gloss
#: ('sbj:3(ka)') has no space after it, and a gloss carries '(' or a boundary.
LABEL = re.compile(r'^[^()\-=.:]*:\s+')


def first_gloss_line(text: str) -> str:
    """The interleaved line out of a reply that may carry a label or prose."""
    for line in text.splitlines():
        s = LABEL.sub('', line.strip().strip('`'), count=1)
        if '(' in s:
            return s
    return ''


class GlossSpellings:
    """How the run writes glosses for the model. A space ends a word in the
    format, so a gloss that holds one is written with "_" ("to_go"), and read
    back as the project spells it. A gloss that has a "_" of its own is
    itself."""

    def __init__(self):
        self._stored = {}

    def write(self, gloss):
        written = '_'.join((gloss or '').split())
        if '_' in (gloss or ''):
            self._stored[written] = gloss
        elif written != gloss:
            self._stored.setdefault(written, gloss)
        return written

    def read(self, written):
        return self._stored.get(written, written)


# --- retrieval: the lexicon -----------------------------------------------------

def _field(meta, key):
    """An entry's value under ``key``, or None."""
    v = (meta or {}).get(key) if key else None
    return None if v in (None, '') else str(v)


def lexicon_field_of(project, span_layer_id):
    """The entry field an annotation field pairs with (its stored
    ``igt.lexiconField``), by the field's span layer id, or None."""
    for tl in project.get('text_layers') or []:
        for tk in tl.get('token_layers') or []:
            for sl in tk.get('span_layers') or []:
                if sl.get('id') == span_layer_id:
                    v = read_lexicon_field(sl.get('config'))
                    return v if isinstance(v, str) and v else None
    return None


def vocab_entries(items, vocab_name, *, gloss_key, pos_key) -> List[dict]:
    """One vocabulary's entries as the prompt shows them.

    A headword that leaves its own gloss empty says nothing the senses under it
    do not say better. Listing it would spend the lexicon budget on "form: ?"
    and offer the model an entry nothing is meant to link to, so it is left
    out. Its senses carry its form and are in this list already.

    Only when a sense really does carry the headword's form. Nothing enforces
    that: a sense can be added under another form, or renamed away from its
    headword. Where that has happened the headword is the only thing carrying
    its own form, so dropping it would take that form out of the model's reach
    entirely.

    Which item is a sense of which, and the morph type an item is read by
    (its own, else its headword's), are the app's sense tree
    (plaid_client.workflows.igt.senses): a parent that names the item itself,
    nothing, or lies on a cycle makes an entry.

    ``gloss_key`` and ``pos_key`` are the entry fields shown as the gloss and
    the part of speech (None for none): the gloss field's Lexicon field, else
    the vocabulary's gloss-role field, and its part-of-speech-role field."""
    items = [it for it in items if it.get('id')]
    tree = build_sense_tree(items)
    sense_forms = {}
    for it in items:
        parent = tree.parent_of.get(it['id'])
        if parent:
            sense_forms.setdefault(parent, set()).add((it.get('form') or '').casefold())
    covered = {it['id'] for it in items
               if (it.get('form') or '').casefold() in sense_forms.get(it['id'], ())}
    entries = []
    for it in items:
        meta = it.get('metadata') or {}
        gloss = _field(meta, gloss_key)
        if not gloss and it['id'] in covered:
            continue
        entries.append({
            'id': it['id'], 'form': it.get('form') or '', 'vocab': vocab_name or '',
            'gloss': gloss, 'pos': _field(meta, pos_key),
            'type': morph_type_of(tree, it['id']), 'count': 0,
        })
    return entries


def load_lexicon(client, project, on_progress=None, gloss_lexicon_field=None,
                 entry_types=None) -> List[dict]:
    """Every entry of every vocab linked to the project, with the fields the
    prompt shows and its project-wide link count (precedent). The count is
    this project's links only: a vocabulary shared with other projects is
    ranked by what was linked here (ruling, 2026-09-27).

    `entry_types`, when given, is filled with the morph type every item goes
    by, from all the items rather than the entries the prompt shows, since a
    morpheme may be linked to a headword the prompt leaves out.

    Two requests per vocabulary, one of them a query over every link in the
    project, so a big lexicon is a slow stretch: `on_progress(n, total)` names
    which vocabulary is being read rather than letting it pass in silence."""
    entries = []
    vocabs = project.get('vocabs') or []
    for n, v in enumerate(vocabs):
        if on_progress:
            on_progress(n, len(vocabs))
        vl = client.vocab_layers.get(v['id'], include_items=True)
        if entry_types is not None:
            entry_types.update(entry_types_of([vl]))
        entries.extend(vocab_entries(
            vl.get('items') or [], vl.get('name') or v.get('name'),
            gloss_key=gloss_lexicon_field or role_field(vl.get('config'), 'gloss'),
            pos_key=role_field(vl.get('config'), 'pos')))
        try:
            res = client.query({
                'where': [['vocab', '?v', {'layer': v['id']}], ['vocab-link', '?t', '?v']],
                'return': {'group': ['?v'], 'aggregates': [['count']]},
                'scope': {'project_ids': [project['id']]},
            })
            counts = {row[0]: row[1] for row in (res.get('results') or [])}
            for e in entries:
                e['count'] = counts.get(e['id'], e['count'])
        except Exception as exc:  # precedent is a ranking aid, never a blocker
            print(f'Lexicon precedent unavailable for {v["id"]}: {exc}')
    return entries


def matching_entries(entries, words, budget=DEFAULT_LEXICON_BUDGET, pieces=False) -> List[dict]:
    """Entries whose form occurs inside one of the words (casefolded), most
    linked first, then longest form first. In a run that reads a "_" as a gap
    (``pieces``), a form with one (a circumfix, ge_t) also occurs in a word
    that holds its parts in order."""
    folded = [w.casefold() for w in words]
    hits = []
    for e in entries:
        f = (e['form'] or '').casefold().strip('-=')
        if not f:
            continue
        parts = f.split(PIECE_SEPARATOR)
        spread = re.compile('.*'.join(map(re.escape, parts)), re.DOTALL) if pieces and all(parts) else None
        if any(f in w or (spread and spread.search(w)) for w in folded):
            hits.append(e)
    hits.sort(key=lambda e: (-e['count'], -len(e['form']), e['form']))
    return hits[:budget]


def pieces_in_lexicon(entries) -> bool:
    """Whether the lexicon holds a circumfix. An entry stores no gap list, so
    its type is all that says its "_" stands between pieces."""
    return any(e['type'] == 'circumfix' and PIECE_SEPARATOR in e['form'] for e in entries)


def format_entry(e) -> str:
    bits = [e['form'] + ':', e['gloss'] or '?']
    extra = [x for x in (e['type'], e['pos']) if x]
    if extra:
        bits.append('[' + ', '.join(extra) + ']')
    return ' '.join(bits)


# --- retrieval: examples --------------------------------------------------------

def _joiner(morph_type):
    t = (morph_type or '').lower()
    return '=' if 'clitic' in t else '-'


def render_sentence(sentence, gloss_layer_id, entry_types=None, write=str) -> Optional[str]:
    """A derived sentence as one interleaved line, or None when any word lacks
    a gloss (an example must be complete to teach anything). `entry_types`
    maps an entry id to the morph type it goes by: a linked morpheme goes by
    its entry's and stores no copy of it. `write` spells a gloss
    (:class:`GlossSpellings`). A morpheme in several pieces is written piece
    by piece in the order they are said (:data:`PIECES_PROMPT`)."""
    items = []
    for w in sentence['words']:
        pieces = []
        for p in pieces_said(w):
            m = p['m']
            gloss = (gloss_of(w, m, gloss_layer_id) or {}).get('value')
            if not gloss:
                return None
            pieces.append((write(gloss), p['spelled'], morph_type(w, m, entry_types)))
        if not pieces:
            return None
        s = ''
        for k, (gloss, seg, mt) in enumerate(pieces):
            if k:
                prev_mt = pieces[k - 1][2]
                s += '=' if _joiner(mt) == '=' or _joiner(prev_mt) == '=' else '-'
            s += f'{gloss}({seg})'
        items.append(s)
    return ' '.join(items)


def load_examples(client, project_id, layers, gloss_field, translation_field,
                  exclude_doc_id, on_progress=None,
                  entry_types=None, write=str) -> List[dict]:
    """Fully person-analyzed (or verified) sentences from other documents of
    the project: [{text, translation, line, feats, pieces (whether a word of
    it holds a morpheme in several pieces)}]. `entry_types` and `write` are as
    render_sentence takes them."""
    pool = []
    docs = [d for d in (client.projects.list_documents(project_id) or []) if d['id'] != exclude_doc_id]
    for n, d in enumerate(docs):
        if on_progress:
            on_progress(n, len(docs))
        try:
            doc = client.documents.get(d['id'], include_body=True)
            sentences, gloss_layer_id = derive(doc, *layers, gloss_field=gloss_field,
                                               translation_field=translation_field)
        except Exception as exc:
            print(f'Skipping document {d["id"]} as an example source: {exc}')
            continue
        for s in sentences:
            if not s['words'] or any(word_state(w) != 'protected' for w in s['words']):
                continue
            line = render_sentence(s, gloss_layer_id, entry_types, write)
            if not line:
                continue
            pool.append({'text': ' '.join(w['surface'] for w in s['words']),
                         'feats': example_features(w['surface'] for w in s['words']),
                         'translation': (s['translation'] or '').strip(), 'line': line,
                         'pieces': any(in_pieces(w) for w in s['words'])})
    return pool


def example_features(words) -> frozenset:
    """A sentence's features for the shared rule
    (plaid_client.workflows.igt.similar), its words keyed casefolded."""
    return features(w.casefold() for w in words)


def example_index(pool) -> Pool:
    """The pool's weights, computed once a run."""
    return Pool([ex['feats'] for ex in pool])


def rank_examples(pool, index, words, k=DEFAULT_EXAMPLES) -> List[dict]:
    """The ``k`` examples most like the sentence ``words``, the most alike
    first, by the rule an assistant job picks its examples by: shared words
    and character 3-grams and 4-grams, weighted by how rare they are in the
    pool, so inflected variants still count. ``index`` is
    :func:`example_index` of ``pool``."""
    return [pool[i] for i in pick(index, [example_features(words)], k)]


# --- prompt --------------------------------------------------------------------------

def build_user_prompt(language, metalanguage, words, translation, entries, examples, whole=()) -> str:
    """``whole`` is the places (from 0) of the words whose whole form a person
    gave: an analysis that splits one is not written, so the model is told."""
    parts = [f'Language: {language}. Glosses and translations in {metalanguage}.']
    if entries:
        parts.append('Lexicon entries found in this sentence (form: gloss [type, part of speech]):\n' +
                     '\n'.join('  ' + format_entry(e) for e in entries))
    if examples:
        blocks = []
        for ex in reversed(examples):
            b = f'Text: {ex["text"]}'
            if ex['translation']:
                b += f'\nTranslation: {ex["translation"]}'
            b += f'\nGlosses: {ex["line"]}'
            blocks.append(b)
        parts.append('Examples analyzed in this project, the most alike last:\n\n' + '\n\n'.join(blocks))
    tail = f'Now gloss this sentence.\nText: {" ".join(words)}'
    if translation:
        tail += f'\nTranslation: {translation}'
    if whole:
        tail += '\nKeep in one piece, as GLOSS(word): ' + ', '.join(f'{words[i]} (word {i + 1})' for i in whole)
    tail += '\nGlosses:'
    parts.append(tail)
    return '\n\n'.join(parts)


# --- the service ---------------------------------------------------------------

class AnalyzeProgress(AnalysisProgress):
    """The bar's stretches for reading the lexicon, collecting the examples
    and glossing the sentences."""

    LEXICON, EXAMPLES, GLOSS = (5, 8), (8, 20), (20, 85)


class LLMAnalyzeService(BaseService):
    def __init__(self):
        super().__init__(
            service_id=DEFAULT_SERVICE_ID,
            service_name='LLM glossing',
            description='Proposes morpheme segmentation and glosses with a language model grounded in the '
                        "project's lexicon and analyzed sentences",
            tasks=[TASKS.ANALYZE],
            writes=[PRODUCTS.MORPHEMES, PRODUCTS.GLOSSES],
            summary=SUMMARY,
            parameters=[
                Param.string('language', 'Language', required=True, placeholder='e.g. Lezgian',
                             description="The object language's name."),
                Param.string('metalanguage', 'Metalanguage', default='English',
                             description='The language of the glosses and free translations.'),
                Param.field('gloss_field', 'Gloss field', 'Morpheme', role='gloss', required=True,
                            description='The morpheme-scope field that receives the glosses.'),
                Param.field('translation_field', 'Translation field', 'Sentence', role='translation',
                            description='The sentence-scope field holding the free translation.'),
                Param.number('examples', 'Examples per sentence', default=DEFAULT_EXAMPLES, min=0,
                             description='How many of the most similar analyzed sentences to show the model.'),
                Param.boolean('overwrite', 'Overwrite human-edited annotations', default=False,
                              description='Also replace copied analyses and ones a person made or verified.'),
            ],
        )
        self.model: Optional[ChatModel] = None

    # -- CLI --
    def add_arguments(self, parser: argparse.ArgumentParser) -> None:
        add_model_arguments(parser, default_service_id=DEFAULT_SERVICE_ID)

    def setup(self, args) -> None:
        setup_service(self, args)

    # -- request --
    def process_request(self, request_data: dict, response_helper) -> None:
        request = read_analysis_request(self.client, request_data, response_helper, project=True, language=True)
        if request is None:
            return
        progress = AnalyzeProgress(response_helper)
        document_id, project_id = request.document_id, request.project_id
        language, metalanguage = request.language, request.metalanguage
        gloss_field, translation_field = request.gloss_field, request.translation_field
        n_examples = int(request_data['examples'])

        with begin_analysis(self.client, response_helper, request, fetch_percent=2) as run:
            if run is None or not run.choose_targets():
                return
            targets, skipped, gloss_layer_id = run.targets, run.skipped, run.gloss_layer_id

            # Retrieval, once per run.
            response_helper.progress(5, 'Reading the lexicon…')
            project = self.client.projects.get(project_id)
            tagset = tagset_for(project, gloss_layer_id)
            spellings = GlossSpellings()
            if tagset:
                tagset = {**tagset, 'values': [{**v, 'value': spellings.write(v['value'])}
                                               for v in tagset.get('values') or []]}
            system = SYSTEM_PROMPT + ('\n\n' + tagset_paragraph(tagset) if tagset else '')
            entry_types = {}
            lexicon = load_lexicon(
                self.client, project, gloss_lexicon_field=lexicon_field_of(project, gloss_layer_id),
                entry_types=entry_types,
                on_progress=lambda n, total: progress.count(
                    AnalyzeProgress.LEXICON, n, total, f'Reading the lexicon ({n + 1}/{total})…'))
            for e in lexicon:
                e['gloss'] = e['gloss'] and spellings.write(e['gloss'])
            pool = load_examples(
                self.client, project_id, request.layers, gloss_field, translation_field,
                exclude_doc_id=document_id,
                entry_types=entry_types,
                write=spellings.write,
                on_progress=lambda n, total: progress.count(
                    AnalyzeProgress.EXAMPLES, n, total, f'Collecting analyzed sentences ({n}/{total} documents)…'),
            ) if n_examples else []
            index = example_index(pool)
            pieces = pieces_in_lexicon(lexicon) or any(ex['pieces'] for ex in pool)
            if pieces:
                system += '\n\n' + PIECES_PROMPT

            # One model call per sentence.
            stamp_detail = self.stamp_detail(request.requester, **self.model.describe(),
                                             language=language, metalanguage=metalanguage)
            plans = []
            failed = []
            not_asked = []
            total = len(targets)
            # A model that does not answer at all is down: the run stops after two
            # sentences in a row get no answer, rather than wait out a deadline on
            # every sentence with the document locked.
            unanswered = UnansweredRun()
            for n, (s, idxs) in enumerate(targets):
                said = f'Glossing sentences ({n + 1}/{total})…'
                progress.count(AnalyzeProgress.GLOSS, n, total, said)
                words = [w['surface'] for w in s['words']]
                entries = matching_entries(lexicon, words, pieces=pieces)
                examples = rank_examples(pool, index, words, n_examples) if n_examples else []
                whole = [] if request.overwrite else [i for i in idxs if typed_whole(s['words'][i])]
                prompt = build_user_prompt(language, metalanguage, words, (s['translation'] or '').strip(),
                                           entries, examples, whole)
                try:
                    reply = self.model.complete(
                        system, prompt, should_stop=lambda: response_helper.cancelled,
                        on_busy=lambda waiting: progress.count(AnalyzeProgress.GLOSS, n, total,
                                                               BUSY_WAITING if waiting else said))
                except Exception as exc:
                    # The provider's own error text is the operator's: it can carry
                    # the endpoint, the request body, and the key that was refused.
                    print(f'Model call failed for sentence {s["id"]}: {exc}')
                    failed.append({'sentence_id': s['id'],
                                   'reason': f'model error: {requester_message(exc, secrets=self.REQUEST_SECRETS)}'})
                    if unanswered.failed(exc):
                        untried = [t[0]['id'] for t in targets[n + 1:]]
                        ended = unanswered.stop_line(len(untried), verb='glossed')
                        if untried:
                            print(f'{ended} Not asked: {", ".join(untried)}')
                        not_asked = untried
                        break
                    continue
                unanswered.answered()
                outputs = parse_interleaved(first_gloss_line(reply.text))
                if reply.truncated:
                    # The last word may be cut short, so it is not written.
                    outputs = outputs[:-1]
                    # The model ran out of room mid-line. What it did reach still
                    # aligns, so the words it glossed are written and the rest are
                    # reported: the sentence is named as one the run could not
                    # finish rather than quietly left half done. It is named once,
                    # whether or not any glossed word came before the cut.
                    failed.append({'sentence_id': s['id'],
                                   'reason': 'the reply was cut off at the token limit'})
                if not outputs:
                    if not reply.truncated:
                        failed.append({'sentence_id': s['id'], 'reason': 'no glossed line in the reply'})
                    continue
                mapping = align_words(words, outputs)
                for i in idxs:
                    out = mapping[i]
                    if out is None:
                        skipped['unaligned'] += 1
                        continue
                    w = s['words'][i]
                    # Before a word that could not be read joins its glosses
                    # into one, which no longer spells any of them.
                    out.glosses = [spellings.read(g) for g in out.glosses]
                    plans.append({'word': w, 'analysis': analysis_for(w['surface'], out, pieces),
                                  'sentence_id': s['id']})

            print(self.model.usage_line())
            finish_analysis(self.client, response_helper, run, plans, service_id=self.service_id,
                            label='LLM glossing', stamp_detail=stamp_detail,
                            failed=failed, not_asked=not_asked,
                            lexicon_entries=len(lexicon), example_sentences=len(pool),
                            tagset=tagset['name'] if tagset else None)


def main():
    LLMAnalyzeService().run()


if __name__ == '__main__':
    main()
