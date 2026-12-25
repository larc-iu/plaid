"""
UMR drafting service: a language model writes the first draft of a graph.

Proposes a sentence-level UMR graph for every sentence of a document with any
chat model litellm can reach (OpenAI, Anthropic, Gemini, Ollama, vLLM, any
OpenAI-compatible server). The draft is not the annotation: everything it
writes is stamped machine-made, and the annotator corrects it on the canvas.
That is the whole point of the service. The Chinese UMR group measured a
drafted article going from 7-9 hours of annotation to under 3.

Per sentence the prompt carries the numbered words, whatever gloss lines the
project's own layers hold for them (IGT's morphemes, word- and
sentence-scoped fields), and the project's language. The system prompt is a
compact UMR reference: the role inventory, the attributes and their value
sets, the aspect lattice, the PENMAN shape and the alignment block.

The model answers with ONE PENMAN graph and an `# alignment:` block. A graph
written flat, one block per node linked by variables, is joined back into one
(`join_flat_graph`). The graph is read here into the same storage the `.umr`
importer writes: one node token per contiguous anchor piece (the whole
sentence when the concept is not overtly realized), one concept span per node
carrying
`metadata.umr = {var, attrs, root?}`, and one relation per edge carrying
`metadata.umr = {order}`. Variables are re-generated under the project's own
rule (`s{N}{initial}{counter}`, unique per document), so a model that invents
its own naming cannot collide with what is already stored.

The storage model itself -- which layer is which, how a document reads back as
sentence graphs, what PENMAN means and how a variable is minted -- is
`plaid_client.workflows.umr`, shared with the skeleton service and with the
assistant in plaid-agent. Its PENMAN reader is a port of the app's
`src/domain/format/penman.js` rather than the `penman` PyPI package: the app's
grammar is the one `umrtools/validate.py` scans, and the service needs child
ORDER, because attributes and edges share one order space.

    python services/umr_draft_llm.py --url http://localhost:8085 --model openai/gpt-4o-mini
    python services/umr_draft_llm.py --url ... --model ollama/llama3.1
    python services/umr_draft_llm.py --url ... --model openai/my-model --api-base http://gpu-box:8000/v1 --api-key none

Keys come from the provider's environment variable or --api-key.
Requirements (on top of plaid-client): litellm.
"""

import argparse
import re
from typing import Any, Dict, List, Optional

from plaid_client import BaseService, TASKS
from plaid_client.service import requester_message
from plaid_client.workflows.llm import (BUSY_WAITING, ChatModel, UnansweredRun, add_model_arguments,
                                        setup_service)
from plaid_client.workflows.umr import (DraftProgress, anchor_pieces, drafting,
                                        cycle_edges, draft_params, finish_draft, join_flat_graph,
                                        next_variable, parse_penman, project_language, run_label,
                                        tree_edges, unknown_relation_problem)
from plaid_client.workflows.umr.inventory import (ATTRIBUTE_VALUES, edge_only,
                                                  list_item_problem,
                                                  node_under_attribute_problem)

DEFAULT_SERVICE_ID = 'umr-draft-llm'

SUMMARY = """\
**Draft with a language model** writes a first UMR graph for each sentence of
the document: concepts, roles, attributes and word alignments, ready to be
corrected on the canvas.

Each sentence is sent with its numbered words and whatever gloss lines the
project already holds for them, plus the project's language. The model answers
with one PENMAN graph and an alignment block, which land as nodes, edges and
anchors.

- **Scope**: the whole document, or one sentence by its number.
- **Sentence**: which sentence to draft, when the scope is one sentence.
- **Overwrite existing graphs**: off by default, so a sentence that already
  has nodes is left alone and counted. Enable it to replace those graphs,
  discarding their nodes, edges and anchors.

Everything it writes is stamped machine-made and shows as unverified until a
person edits or confirms it.
"""

# The compact UMR reference the model works from: drawn from the schema tables
# in docs/umr/DIGEST.md, not from the full guidelines, which no prompt budget
# survives. Roles, attribute value sets and the aspect lattice are listed in
# full because an off-inventory value is a correction the annotator has to make
# by hand; everything else is named rather than enumerated. The closed value
# sets come from the shared inventory, the validator's own, so the prompt never
# teaches a value `validate_graph` refuses.
SYSTEM_PROMPT = """\
You are an expert annotator of Uniform Meaning Representation (UMR). Given one
sentence with its numbered words, write that sentence's sentence-level graph.

GRAPH SHAPE. PENMAN notation: (variable / concept :role value :role value ...).
A value is a nested node, a bare variable defined elsewhere in the same graph
(re-entrancy), a quoted string, or an atom. One graph, one root, every variable
defined once. A concept is a lemma; an eventive concept carries a PropBank-style
sense number (say-01, run-02) and takes :ARG0 through :ARG5. Inverse roles
(:ARG0-of, :actor-of) put the argument at the head and keep the graph acyclic.

ROLES. Participant: :actor :co-actor :undergoer :theme :recipient :force :causer
:experiencer :stimulus :instrument :companion :material :source :place :start
:goal :affectee :cause :manner :reason :purpose :result :temporal :extent
:other-role. Non-participant: :direction :path :quant :degree :duration
:frequency :mod :topic :vocative :medium :possessor :part :group :age :example
:ord. Spatial: :size :color :configuration :orientation :anchor :axis.
Also :name (to a (n / name :op1 "..." :op2 "...")) and :wiki (a quoted Wikidata
id). Every role starts with a colon.

ATTRIBUTES take an atom, never a node. :aspect on every event, one of: {aspect}.
:modal-strength one of {modal_strength}. :polarity - or +. :mode
interrogative, imperative or expressive. :refer-person one of {refer_person}.
:refer-number one of {refer_number}. :degree downtoner or equal. :polite + or -.
:quant a number. :li on an item of a list, its place (1, 2, -1 for the last) or
its label in quotes ("(a)").

ABSTRACT CONCEPTS where no word carries the meaning: person thing animal event
place temporal quantity; umr-unknown truth-value umr-choice umr-empty;
date-entity with :year :month :day :weekday :time; and the -91 rolesets
(identity-91, have-role-91, have-mod-91, have-quant-91, exist-91, have-place-91,
have-possession-91, say-91, publication-91), which are ordinary nodes with :ARGn
children.

OUTPUT. First the PENMAN graph. Then a line reading exactly `# alignment:`. Then
one line per variable in the graph, `variable: begin-end`, where begin and end
are 1-based inclusive indices into the numbered words, `0-0` for a concept no
word realizes, and comma-separated ranges for a discontiguous anchor. List every
variable of the graph exactly once. Write nothing else: no prose, no explanation,
no code fences, no other comment lines.""".format(
    aspect=' '.join(ATTRIBUTE_VALUES[':aspect']),
    modal_strength=' '.join(ATTRIBUTE_VALUES[':modal-strength']),
    refer_person=' '.join(ATTRIBUTE_VALUES[':refer-person']),
    refer_number=' '.join(ATTRIBUTE_VALUES[':refer-number']))


#: One alignment line: a variable, an optional space, a colon, then ranges.
#: Spacing varies across released files (`s1p: 1-1`, `s1a :0-0`), and both parse.
_ALIGNMENT_LINE = re.compile(r'^\s*([^\s:]+)\s*:\s*(.+?)\s*$')
_RANGE = re.compile(r'^([0-9]+)-([0-9]+)$')


def parse_alignment(text: str) -> Dict[str, List[Any]]:
    """Read the alignment block into ``{variable: [(begin, end), ...]}``.

    ``0-0`` (not overtly realized) reads as an empty list, which is what an
    unaligned node is. A line that cannot be read is dropped: the node then
    falls back to unaligned, which the annotator fixes with one gesture, where
    refusing the whole sentence would throw away a usable graph.
    """
    out: Dict[str, List[Any]] = {}
    for line in (text or '').splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith('#'):
            continue
        m = _ALIGNMENT_LINE.match(stripped)
        if not m:
            continue
        variable, body = m.group(1), m.group(2)
        ranges = []
        for piece in body.split(','):
            r = _RANGE.match(piece.strip())
            if not r:
                ranges = []
                break
            begin, end = int(r.group(1)), int(r.group(2))
            if begin == 0 or end == 0 or end < begin:
                continue
            ranges.append((begin, end))
        out[variable] = ranges
    return out


_FENCE = re.compile(r'^\s*```[A-Za-z]*\s*$')
_ALIGNMENT_HEADER = re.compile(r'^\s*#\s*alignment\s*:?\s*$', re.IGNORECASE)


def split_reply(text: str):
    """The graph half and the alignment half of one reply.

    Code fences are dropped: a model that has been told not to write them still
    does, and a fence is the one piece of stray text worth forgiving rather
    than failing a sentence over.
    """
    lines = [line for line in (text or '').splitlines() if not _FENCE.match(line)]
    for i, line in enumerate(lines):
        if _ALIGNMENT_HEADER.match(line):
            return '\n'.join(lines[:i]), '\n'.join(lines[i + 1:])
    return '\n'.join(lines), ''


# --- one sentence as writes -----------------------------------------------------

def plan_sentence(graph, alignment, sentence, taken):
    """One sentence's draft as writes: ``(pieces, nodes, edges)``.

    ``pieces`` are token extents; a node names the pieces it takes by index and
    carries the `umr` half of its metadata; an edge names its endpoints by node
    index. Attributes and edges share ONE order space, the child's position in
    the PENMAN node, so the canvas and the exporter read them back in the order
    the model wrote them. The shape `write_graphs` takes.
    """
    order_of_var = list(graph.nodes)
    index_of_var = {}
    variables = {}
    pieces = []
    nodes = []
    edges = []

    for var in order_of_var:
        variables[var] = next_variable(sentence.number, graph.nodes[var].concept, taken)
        taken.add(variables[var])

    for var in order_of_var:
        node = graph.nodes[var]
        first_piece = len(pieces)
        extents = anchor_pieces(alignment.get(var), sentence.words, ())
        # Asked for no extent of its own, so a node aligned to no word is told
        # from one aligned to every word of a sentence with no newline after.
        aligned = extents != [()]
        if not aligned:
            extents = [(sentence.begin, sentence.end)]
        pieces.extend(extents)
        attrs = [{'rel': child.rel, 'value': child.value, 'order': order}
                 for order, child in enumerate(node.children) if child.kind != 'node']
        meta = {'var': variables[var], 'attrs': attrs}
        if var == graph.root:
            meta['root'] = True
        # A node aligned to no word records its sentence, as the app does: the
        # record is what says so, and the anchor covers the whole sentence, so
        # an edit to the text around it resizes the anchor rather than taking
        # the node with it (plaid-umr src/domain/umrReconcile.js).
        if not aligned:
            meta['sentence'] = sentence.id
        index_of_var[var] = len(nodes)
        nodes.append({'concept': node.concept, 'meta': meta,
                      'piece_indexes': list(range(first_piece, len(pieces)))})

    for var in order_of_var:
        for order, child in enumerate(graph.nodes[var].children):
            if child.kind != 'node':
                continue
            target = index_of_var.get(child.value)
            if target is None:
                continue
            edges.append({'source': index_of_var[var], 'target': target,
                          'role': child.rel, 'order': order})
    return pieces, nodes, edges


#: A token a model writes as a variable of its own: a letter, then digits
#: (``p``, ``e2``). The reader takes an undefined one for an atom.
_MODEL_VARIABLE = re.compile(r'[a-z][0-9]*')


def _inverse_of(rel: str) -> str:
    """``:ARG0`` for ``:ARG0-of`` and the other way round."""
    return rel[:-3] if rel.endswith('-of') else rel + '-of'


def merge_restated_edges(graph) -> int:
    """Drop every edge that states again a relation the graph already has the
    other way round: ``(p / person :ARG0-of (g / go-01 :ARG0 p))`` says
    ``g :ARG0 p`` twice, once as an inverse role. It is the commonest cycle a
    model writes, and it is one relation, not two, so the copy that is not
    where its node is written out goes (the bare ``p``), and the graph is
    drafted. A cycle left after that is a real one, refused by
    :func:`validate_graph`. Returns how many edges were dropped."""
    nodes = graph.nodes
    tree = tree_edges(graph)
    drop = set()
    for var, node in nodes.items():
        for i, child in enumerate(node.children):
            if child.kind != 'node' or (var, i) in drop or child.value == var:
                continue
            other = nodes.get(child.value)
            if other is None:
                continue
            for j, back in enumerate(other.children):
                if (back.kind == 'node' and back.value == var
                        and back.rel == _inverse_of(child.rel)
                        and (child.value, j) not in drop):
                    # Keep the edge the node is written out at, so the graph
                    # stays one tree with the same shape.
                    drop.add((child.value, j) if (var, i) in tree else (var, i))
                    break
    for var, node in nodes.items():
        node.children = [c for i, c in enumerate(node.children) if (var, i) not in drop]
    return len(drop)


def _namer(graph, alignment=None, sentence=None):
    """How a refusal names a node of the reply: by its concept, with the words
    it is aligned to (``person ("ikian")``), never by the reply's variable,
    which the requester never sees: stored variables are minted afresh."""
    words = sentence.words if sentence is not None else []

    def name(var):
        node = graph.nodes.get(var)
        concept = (node.concept if node is not None else '') or 'a node'
        said = [w.text for begin, end in (alignment or {}).get(var) or []
                for w in words[begin - 1:end]]
        return f'{concept} ("{" ".join(said)}")' if said else concept
    return name


def validate_graph(graph, alignment=None, sentence=None) -> Optional[str]:
    """What is wrong with a parsed graph, in one line for the requester, or
    None. Everything here would otherwise land as an unreadable node the
    annotator has to find and delete. A relation UMR does not have is refused
    with the inventory's own check, the one the assistant's guard uses, and so
    is a value outside an attribute's closed set.

    A node is named by its concept and the words of ``sentence`` it is
    aligned to, never by the reply's own variable. ``alignment`` is the
    reply's alignment block as read: a value the block lists as a variable is
    one the graph never defined, not an atom."""
    aligned = set(alignment or ())
    name = _namer(graph, alignment, sentence)
    if graph.errors:
        # The parser's own message quotes the reply, which goes to the
        # operator's log instead.
        return 'The reply is not a readable graph.'
    if not graph.root or graph.root not in graph.nodes:
        return 'The reply carries no graph.'
    for var, node in graph.nodes.items():
        if not node.concept:
            return 'A node of the reply has no concept.'
        for child in node.children:
            if not str(child.rel).startswith(':'):
                return f"The relation {child.rel} on {name(var)} does not start with a colon."
            unknown = unknown_relation_problem(child.rel)
            if unknown:
                return unknown
            if child.kind == 'node' and child.value not in graph.nodes:
                return f"{name(var)} {child.rel} names a node the reply does not define."
            if child.kind == 'node':
                under = node_under_attribute_problem(child.rel, node.concept)
                if under:
                    return f"{name(var)}: {under}"
                continue
            value = str(child.value)
            if edge_only(child.rel, node.concept):
                if value in aligned or _MODEL_VARIABLE.fullmatch(value):
                    return f"{name(var)} {child.rel} names a node the reply does not define."
                return f"{name(var)} {child.rel} takes a node, not the value {value}."
            listed = list_item_problem(child.rel, value)
            if listed:
                return f"{name(var)}: {listed}"
            closed = ATTRIBUTE_VALUES.get(child.rel)
            if closed and value not in closed:
                return f"{value} is not a value of {child.rel}."
    # A cycle UMR does not allow, refused as the canvas and Text mode refuse
    # the edge that closes it (cycle_edges, the app's rule). A relation stated
    # both ways is one relation (merge_restated_edges, called first).
    closing = cycle_edges(graph)
    if closing:
        source, rel, target = closing[0]
        return f"{name(source)} {rel} {name(target)} would close a cycle."
    return None


# --- the prompt -----------------------------------------------------------------

def gloss_lines_for(sentence, gloss_layers, values):
    """The project's own annotation of this sentence, as `(name, text)` lines.

    Deliberately flat: each layer is named and its values are listed against
    the word numbers, rather than reproducing the `.umr` token block. The model
    needs to know what the words mean, not what an ILG line looks like."""
    lines = []
    for layer in gloss_layers:
        of = values.get(layer.id) or {}
        if layer.scope == 'sentence':
            value = of.get(sentence.id)
            if value:
                lines.append((layer.name, value))
            continue
        if layer.scope == 'word':
            items = [of.get(w.id) for w in sentence.words]
        else:
            items = []
            for w in sentence.words:
                parts = [of.get(m.id) or '_' for m in sentence.morphemes_of(w)]
                items.append('-'.join(parts) if any(p != '_' for p in parts) else None)
        if not any(items):
            continue
        lines.append((layer.name,
                      '  '.join(f'{i + 1} {item}' for i, item in enumerate(items) if item)))
    return lines


def build_user_prompt(sentence, gloss_lines, language) -> str:
    parts = []
    if language:
        parts.append(f'Language: {language}.')
    parts.append(f'Sentence {sentence.number}: {sentence.text}')
    numbered = '\n'.join(f'  {w.index} {w.text}' for w in sentence.words)
    parts.append(f'Words (numbered):\n{numbered}')
    for name, text in gloss_lines:
        parts.append(f'{name}: {text}')
    parts.append(f'Write the UMR graph for sentence {sentence.number}, then its alignment.')
    return '\n\n'.join(parts)


# --- the service ----------------------------------------------------------------

class UmrDraftService(BaseService):
    """Drafts UMR graphs with a chat model, one call per sentence.

    Built on the shared BaseService SDK (client bootstrap, registration, the
    single-flight lock, the CLI loop). The model is an OPERATOR choice at
    launch, not a request parameter, so nobody can point the service at another
    endpoint with the operator's key.
    """

    def __init__(self):
        super().__init__(
            service_id=DEFAULT_SERVICE_ID,
            service_name='UMR drafting',
            description='Drafts a sentence-level UMR graph with a language model, for correction '
                        'on the canvas',
            tasks=[TASKS.DRAFT_GRAPH],
            summary=SUMMARY,
            parameters=draft_params(),
        )
        self.model: Optional[ChatModel] = None

    # -- CLI --
    def add_arguments(self, parser: argparse.ArgumentParser) -> None:
        add_model_arguments(parser, default_service_id=DEFAULT_SERVICE_ID)

    def setup(self, args) -> None:
        setup_service(self, args)

    # -- request --
    def process_request(self, request_data: Dict[str, Any], response_helper) -> None:
        # The document is held from this read through the last write (R17),
        # and the result goes once it is let go.
        with drafting(self.client, request_data, response_helper) as run:
            if run is None:
                return
            progress = run.progress

            # The project's language, the one thing the prompt needs that the
            # document does not carry. Context only: a project that has not set one
            # is drafted without it rather than refused. A read that fails fails
            # the run.
            progress.report(DraftProgress.READ, 0.5, 'Reading the project…')
            language = project_language(self.client.projects.get(run.project_id))
            progress.report(DraftProgress.READ, 1.0, 'Reading the document…')

            frag = self.stamp(**self.model.describe(), **({'language': language} if language else {}))

            # One model call per sentence. A sentence the model fails is counted and
            # named; the rest of the document is still drafted, because a run that
            # threw away twenty good graphs over one bad reply would be worse than
            # useless on a long document.
            # A model that does not answer at all is down, and would cost a full
            # deadline per sentence with the document locked: the run stops after
            # UNANSWERED_IN_A_ROW sentences in a row get no answer.
            plans = []
            failures = []
            not_drafted = []
            unanswered = UnansweredRun()
            total = len(run.targets)
            for n, sentence in enumerate(run.targets):
                message = f'Drafting sentence {sentence.number} ({n + 1} of {total})…'
                progress.report(DraftProgress.DRAFT, n / total, message)
                gloss_lines = gloss_lines_for(sentence, run.layers.gloss_layers, run.document.gloss)
                prompt = build_user_prompt(sentence, gloss_lines, language)
                try:
                    with progress.heartbeat(DraftProgress.DRAFT, n / total, message) as say:
                        reply = self.model.complete(SYSTEM_PROMPT, prompt,
                                                    should_stop=lambda: response_helper.cancelled,
                                                    on_busy=lambda waiting: say(BUSY_WAITING if waiting
                                                                                else message))
                except Exception as exc:
                    # The provider's own error text is the operator's: it can carry
                    # the endpoint, the request body and the key that was refused.
                    print(f'Model call failed for sentence {sentence.number}: {exc}')
                    failures.append({'sentence': sentence.number,
                                     'reason': requester_message(exc, secrets=self.REQUEST_SECRETS)})
                    if unanswered.failed(exc):
                        not_drafted = [s.number for s in run.targets[n + 1:]]
                        break
                    continue
                unanswered.answered()
                if reply.truncated:
                    # Half a graph is not a graph: a cut-off reply is a failure, not
                    # a partial result to write.
                    failures.append({'sentence': sentence.number,
                                     'reason': 'The reply was cut off at the token limit.'})
                    continue
                graph_text, alignment_text = split_reply(reply.text)
                # A graph written one block per node is one graph in another
                # layout: joined here, then read and checked like any other.
                graph = parse_penman(join_flat_graph(graph_text))
                alignment = parse_alignment(alignment_text)
                merge_restated_edges(graph)
                problem = validate_graph(graph, alignment, sentence)
                if problem:
                    # The reply itself goes to the operator's log: what the model
                    # wrote is what anyone improving the prompt needs to see.
                    detail = f'{problem} {graph.errors[0].message}' if graph.errors else problem
                    print(f'Reply for sentence {sentence.number} refused ({detail}):\n{reply.text}')
                    failures.append({'sentence': sentence.number, 'reason': problem})
                    continue
                pieces, nodes, edges = plan_sentence(graph, alignment, sentence, run.taken)
                plans.append({'sentence': sentence, 'pieces': pieces, 'nodes': nodes, 'edges': edges})
            if run.targets:
                print(self.model.usage_line())

            finish_draft(self.client, response_helper, run, plans, failures, frag,
                         service_id=self.service_id,
                         operation=lambda written: run_label('UMR draft', written),
                         writing=f"Writing {len(plans)} graph{'' if len(plans) == 1 else 's'}…",
                         not_drafted=not_drafted)


def main():
    UmrDraftService().run()


if __name__ == '__main__':
    # CLI (handled by BaseService.run):
    #   python umr_draft_llm.py --model openai/gpt-4o-mini            → every accessible project
    #   python umr_draft_llm.py --model ... PROJECT_ID                → one project
    #   --url URL                                                     → Plaid API URL (default :8080)
    main()
