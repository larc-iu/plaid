"""The core must not know what any app annotates.

The harness is shared by every app's assistant, and the way it stops being
shared is one app's word creeping into it: a key prefix, a default, a phrase
in a docstring that only makes sense for interlinear text. Each of those
compiles and passes every other test, and is found later by the second app
finding it wrong.

So: the app's name does not appear in ``core/`` at all, and the app's own
modules are not importable from it.
"""

import os
import re

CORE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'src', 'plaid_agent', 'core')

# One app's word creeping into core is how it stops being shared. Every app's
# vocabulary is listed: UD's were missing, so "lemma", "feats" and the rest
# could have been written here with nothing to say so, and UMR's were missing
# after that.
APP_WORDS = re.compile(
    r'\b(igt|interlinear|morpheme|gloss(?:ed|es|ing)?|lexicon'
    r'|ud|conll-?u|deprel|upos|lemma|treebank|dependency|feats|head'
    r'|umr|concept|coreference|re-entrancy)\b'
    # A name inside an identifier: `\b` cannot see `apply_penman`.
    r'|(?<![^\W_])penman(?![^\W_])', re.I)
# Grew is UD's query language and also an English verb ("the reads grew").
APP_NAMES = re.compile(r'\bGrew\b|\bgrew_')


def _core_files():
    return sorted(f for f in os.listdir(CORE) if f.endswith('.py'))


def test_the_core_names_no_app():
    """A file here belongs to every app or to none."""
    offences = []
    for name in _core_files():
        with open(os.path.join(CORE, name), encoding='utf-8') as fh:
            for n, line in enumerate(fh, 1):
                found = APP_WORDS.search(line) or APP_NAMES.search(line)
                if found:
                    offences.append(f'{name}:{n}: {found.group(0)} in {line.strip()!r}')
    assert not offences, (
        'plaid_agent/core says what an app annotates:\n  ' + '\n  '.join(offences)
        + '\nMove the app\'s word to the app, and give the core a hook or a parameter for it.')


def _app_only_names():
    """Every tool and op-kind name one app alone declares and the core does
    not: a core that names one knows that app."""
    import importlib
    from collections import Counter
    apps = Counter()
    for app in ('igt', 'ud', 'umr'):
        tools = importlib.import_module(f'plaid_agent.{app}.toolkit').TOOLS
        apps.update({t['function']['name'] for t in tools} | set(importlib.import_module(f'plaid_agent.{app}.plan').KIND))
    names = {n for n, count in apps.items() if count == 1}
    core = ''
    for name in _core_files():
        with open(os.path.join(CORE, name), encoding='utf-8') as fh:
            core += fh.read()
    declared = set(re.findall(r"\bdef (\w+)\(|'(?:name|kind)': '(\w+)'", core))
    declared = {a or b for a, b in declared}
    # A plain word ("keep", "confirm", "link") is English as well as a name.
    return {n for n in names - declared if '_' in n}


def test_the_core_names_no_tool_or_kind_only_an_app_declares():
    """APP_WORDS catches an app's vocabulary, not its tool names, so a core
    that knew ud's ``set_head`` or ``grew_search`` passed it."""
    names = _app_only_names()
    assert {'set_head', 'grew_search', 'apply_penman'} <= names
    pattern = re.compile(r'(?<!\w)(' + '|'.join(sorted(map(re.escape, names), key=len, reverse=True)) + r')(?!\w)')
    offences = []
    for name in _core_files():
        with open(os.path.join(CORE, name), encoding='utf-8') as fh:
            for n, line in enumerate(fh, 1):
                found = pattern.search(line)
                if found:
                    offences.append(f'{name}:{n}: {found.group(0)} in {line.strip()!r}')
    assert not offences, 'plaid_agent/core names an app\'s tool or kind:\n  ' + '\n  '.join(offences)


def test_the_core_imports_no_app():
    """An import is the same leak, and the one that actually breaks a build."""
    offences = []
    for name in _core_files():
        with open(os.path.join(CORE, name), encoding='utf-8') as fh:
            for n, line in enumerate(fh, 1):
                if re.search(r'^\s*(from|import)\s+.*\b(plaid_agent\.(igt|ud|umr)|\.\.(igt|ud|umr))\b',
                             line):
                    offences.append(f'{name}:{n}: {line.strip()!r}')
    assert not offences, 'plaid_agent/core imports an app:\n  ' + '\n  '.join(offences)


def test_the_focus_note_names_the_document_and_still_allows_the_corpus():
    """Asked from inside a document, the model is told which one is open, twice
    and by name: a first version mentioned it once and ended by inviting the
    model to read anything else, and it wandered off to another document.

    The scope stays SOFT, so a question about the corpus must still be allowed.
    """
    from plaid_agent.core.turn import focus_note

    note = focus_note('Text 1')
    assert note.count('"Text 1"') >= 2
    assert 'read it first' in note
    # The escape has to survive: a comparison question must not be refused.
    assert 'corpus as a whole' in note and 'compare' in note


def test_the_base_places_a_document_and_nothing_else():
    """One hook answers all three questions (what is open, what to call it,
    what the model should be told). A DOCUMENT is the case every app has, so
    the base answers it; a screen only one app docks beside is that app's, and
    the base says nothing about it.

    The name has to be one a tool will take back: a document's name is its
    own in the project (ruling 5), so it is named by name.
    """
    from plaid_agent.core.service import BaseAssistantService

    class _Ws:
        def documents(self):
            return [{'id': 'd1', 'name': 'Story'}, {'id': 'd2', 'name': 'Notes'}, {'id': 'd3', 'name': ''}]

    class _Service(BaseAssistantService):
        APP, APP_LABEL, DESCRIPTION, SUMMARY = 'x', 'X', 'x', 'x'

        def prompt_template(self):
            return ['x'], []

    place, ws = BaseAssistantService.place, _Ws()
    assert place(_Service(), ws, {'kind': 'document', 'id': 'd1'})[:2] == ('document', 'Story')
    assert place(_Service(), ws, {'kind': 'document', 'id': 'd2'})[:2] == ('document', 'Notes')
    # A document with no name is named by its id.
    assert place(_Service(), ws, {'kind': 'document', 'id': 'd3'})[:2] == ('document', 'd3')
    assert place(_Service(), ws, {'kind': 'document', 'id': 'gone'}) is None
    assert place(_Service(), ws, {'kind': 'vocabulary', 'id': 'v1'}) is None
    assert place(_Service(), ws, None) is None


def test_the_lexicon_focus_note_names_the_vocabulary_and_keeps_the_corpus_in_play():
    """The Entries screen docks the assistant too, and what is open there is a
    vocabulary. Same shape as the document note, with one deliberate difference:
    reading the corpus is part of the job rather than the escape, because half
    the useful questions about an entry are answered in the texts.
    """
    from plaid_agent.igt.prompt import lexicon_focus_note

    note = lexicon_focus_note('Verbs')
    assert note.count('"Verbs"') >= 2
    assert 'read it first' in note
    assert 'Reading the corpus' in note
    # The escape is another VOCABULARY, not the corpus.
    assert 'Open another vocabulary only when' in note
    assert 'compare' in note


def _igt_service():
    from plaid_agent.igt.service import AssistantService

    class Project:
        vocabs = [{'id': 'v1', 'name': 'Verbs'}]

    class Ws:
        project = Project()

        class corpus:
            @staticmethod
            def ref_name(_id):
                return 'Text 1'

    return AssistantService.__new__(AssistantService), Ws()


def test_the_kind_picks_the_note_and_documents_are_the_default_case():
    """One `where` with a kind, not a field per surface. Two fields could name
    two places at once and needed a precedence rule between them; one kind
    cannot, which is the whole reason for the shape."""
    svc, ws = _igt_service()
    assert 'vocabulary "Verbs"' in svc.place(ws, {'kind': 'lexicon', 'id': 'v1'})[2]
    assert '"Text 1"' in svc.place(ws, {'kind': 'document', 'id': 'd1'})[2]
    assert svc.place(ws, None) is None
    # A vocabulary that is not this project's names NOTHING. The panel said the
    # user is in a vocabulary, so naming a document instead would be a lie
    # about where they are, and silence is the honest answer.
    assert svc.place(ws, {'kind': 'lexicon', 'id': 'nope'}) is None
    # A kind no app claims is also silence, not a guess.
    assert svc.place(ws, {'kind': 'export', 'id': 'x'}) is None


def test_the_place_noun_is_the_app_word_for_it():
    """The noun is written in front of the user's own question, so it has to be
    what the app calls the thing on screen."""
    svc, ws = _igt_service()
    assert svc.place(ws, {'kind': 'lexicon', 'id': 'v1'})[:2] == ('vocabulary', 'Verbs')
    assert svc.place(ws, {'kind': 'document', 'id': 'd1'})[:2] == ('document', 'Text 1')
    assert svc.place(ws, None) is None


def test_a_question_is_stamped_with_where_it_was_asked_only_when_that_changed():
    """A thread holds questions asked from several places once the panel stops
    belonging to one screen. Each question keeps its own place, and a thread
    that has not moved carries the stamp once rather than on every turn."""
    from plaid_agent.core.turn import stamped

    def user(text):
        return {'role': 'user', 'content': text}

    first = stamped([user('what is here')], ('document', 'Text 1'))
    assert first[0]['content'] == '[Asked from the document "Text 1"]\n\nwhat is here'

    # Same place again: nothing added, and the earlier stamp still stands.
    again = stamped(first + [{'role': 'assistant', 'content': 'ok'}, user('and now')],
                    ('document', 'Text 1'))
    assert again[-1]['content'] == 'and now'

    # Moved: the new place is stamped, which is the fact the model needs.
    moved = stamped(first + [{'role': 'assistant', 'content': 'ok'}, user('and now')],
                    ('document', 'Text 2'))
    assert moved[-1]['content'] == '[Asked from the document "Text 2"]\n\nand now'

    # Back again is a change too: the LAST stamp is what it is compared with.
    back = stamped(moved + [{'role': 'assistant', 'content': 'ok'}, user('again')],
                   ('document', 'Text 1'))
    assert back[-1]['content'] == '[Asked from the document "Text 1"]\n\nagain'

    # The noun counts: the same name in a different kind of place has moved.
    kind = stamped(first + [{'role': 'assistant', 'content': 'ok'}, user('and now')],
                   ('vocabulary', 'Text 1'))
    assert kind[-1]['content'] == '[Asked from the vocabulary "Text 1"]\n\nand now'


def test_nothing_is_stamped_when_there_is_nowhere_to_name():
    """The panel is open on a screen the assistant has no tools for, or on none
    at all. A turn must still run, unstamped."""
    from plaid_agent.core.turn import stamped

    msgs = [{'role': 'user', 'content': 'a question'}]
    assert stamped(msgs, None) is msgs
    # Not a user message last (an apply, a malformed record): left alone.
    other = [{'role': 'assistant', 'content': 'hi'}]
    assert stamped(other, ('document', 'Text 1')) is other
    assert stamped([], ('document', 'Text 1')) == []


def test_usage_is_read_off_a_response_and_a_silent_provider_is_not_invented():
    """The counts are the provider's, when it gives them. A provider that says
    nothing leaves the reader with no figure, which is correct: an estimate
    shown in the same place as a measurement reads as a measurement."""
    from plaid_agent.core.agent import usage_of

    class U:
        prompt_tokens = 1200
        completion_tokens = 340

    class Resp:
        usage = U()

    assert usage_of(Resp()) == {'sent': 1200, 'received': 340}

    class NoUsage:
        usage = None

    assert usage_of(NoUsage()) is None
    assert usage_of(object()) is None

    # A provider that counts the prompt but not the reply still answers the
    # question the tracker asks, so it is kept with a zero rather than dropped.
    class Half:
        class usage:
            prompt_tokens = 900
            completion_tokens = None

    assert usage_of(Half()) == {'sent': 900, 'received': 0}

    # A prompt count that is not a number is no count at all.
    class Bad:
        class usage:
            prompt_tokens = 'lots'
            completion_tokens = 1

    assert usage_of(Bad()) is None


def test_an_unknown_model_has_no_window_rather_than_a_guessed_one():
    """An operator can point the service at anything litellm can reach,
    including a proxy litellm has no record of."""
    from plaid_agent.core.agent import context_window

    assert context_window('gpt-4o-mini') is not None
    assert context_window('some-proxy/model-nobody-has-heard-of') is None


def test_the_reply_carries_its_usage_only_when_there_is_one():
    from plaid_agent.core.conversation import assistant_item

    with_usage = assistant_item('hi', None, [], [], '', 'm', {'sent': 10, 'received': 2, 'window': 100})
    assert with_usage['usage'] == {'sent': 10, 'received': 2, 'window': 100}
    # No key at all rather than a null, so a reader cannot mistake "not
    # reported" for "zero".
    assert 'usage' not in assistant_item('hi', None, [], [], '', 'm')
    assert 'usage' not in assistant_item('hi', None, [], [], '', 'm', None)


def test_a_turn_counts_every_model_call_as_well_as_the_last():
    """The last call answers whether the next turn fits. What the turn COST is
    every call added up: a turn of ten tool calls sends the thread ten times,
    and recording only the last call understated a conversation's spend about
    tenfold."""
    from plaid_agent.core.agent import Spend

    def resp(sent, received):
        class R:
            class usage:
                prompt_tokens = sent
                completion_tokens = received
        return R()

    class Silent:
        usage = None

    s = Spend()
    assert s.usage() is None, 'no call reported anything: no figure at all'
    s.add(resp(1000, 50))
    s.add(resp(1500, 20))
    s.add(resp(2000, 300))
    assert s.usage() == {'sent': 2000, 'received': 300,
                         'total': {'sent': 4500, 'received': 370, 'calls': 3}}
    # A call the provider said nothing about is not counted as zero in silence.
    s.add(Silent())
    assert s.usage()['total'] == {'sent': 4500, 'received': 370, 'calls': 3, 'partial': True}
    assert s.usage()['sent'] == 2000, 'the last REPORTED call stays the fullness figure'


def test_a_turn_whose_own_calls_reported_nothing_keeps_what_was_counted():
    """REV-REPLY N4: the reply check's counts, or a failed call counted by
    the tokenizer, were dropped when none of the turn's own calls reported
    any. The total stays, with no fullness figure beside it."""
    from plaid_agent.core.agent import Spend

    class Silent:
        usage = None

    class Check:
        class usage:
            prompt_tokens = 60
            completion_tokens = 4

    s = Spend()
    s.add(Silent())
    assert s.usage() is None
    s.add_aside(Check())
    assert s.usage() == {'total': {'sent': 60, 'received': 4, 'calls': 1, 'partial': True}}
    s.add_counted(500, 10)
    assert s.usage() == {'total': {'sent': 560, 'received': 14, 'calls': 2, 'partial': True}}
    # REV-ASSIST F10: ``partial`` says a call reported nothing and is not in
    # the total. A failed call the tokenizer counted is in it, so a turn
    # whose only counted call is that one has a whole total, with no
    # fullness figure beside it.
    s = Spend()
    s.add_counted(500, 10)
    assert s.usage() == {'total': {'sent': 500, 'received': 10, 'calls': 1}}
