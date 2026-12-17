"""What the server offers, decided as pure functions: the channel each
model in use should have, what to open, close or reopen to get there, and
which of the server's own ids a project still lists that nobody serves.

A channel is one ``(project, unit)``, a gloss field, the translation field,
the time-alignment layer or a tag field, with its own service id
(``status.service_id_for``) and its own ``extras``. Its extras ride the
channel's query string, so a change to them (a newer model, a renamed
field) is a reopen. A channel serving a request is left alone until the
request ends: closing it would end the request with it.
"""

import json
import urllib.parse
from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Set, Tuple

from plaid_client import PRODUCTS, build_extras
from plaid_client.transforms import transform_request

from .planner import KEEP
from .project import MORPHEME_LEVEL, Field
from .status import SERVICE_PREFIX, service_id_for
from .tasks import SPEECH, TAG, TRANSLATION, task_of

#: The extras flag saying "offer me first when the project set no default
#: for this task". Python's snake_case goes on the wire as
#: ``prefer-when-no-default`` and reads ``preferWhenNoDefault`` in the
#: JavaScript client, as every extras key does.
PREFER_FLAG = 'prefer_when_no_default'

#: Past this many bytes of query string a proxy may refuse the channel
#: (nginx's default header buffer is 8 KB, the whole request line in it).
#: Extras longer than this drop their summary to its first paragraph.
MAX_QUERY_BYTES = 6000

Key = Tuple[str, str]  # (project id, field id)


@dataclass(frozen=True)
class ChannelSpec:
    project_id: str
    field_id: str
    run_id: str
    plugin: str
    service_id: str
    service_name: str
    description: str
    extras_json: str = field(repr=False)

    @property
    def key(self) -> Key:
        return self.project_id, self.field_id

    @property
    def extras(self) -> dict:
        return json.loads(self.extras_json)


def _percent(x: float) -> str:
    return f'{round(x * 100)}%'


def _tested_on(run: dict, unit: str) -> str:
    """The test set a run's scores are over, as the Models tab counts it:
    ``"2 test sentences"``, or '' when the run does not say. ``run`` is the
    one ``status.shown_run`` gives, so this is the set the card names."""
    n = (run.get('split') or {}).get('held_out')
    if not isinstance(n, int) or isinstance(n, bool) or n <= 0:
        return ''
    return f'{n} test {unit}' + ('' if n == 1 else 's')


# The summary is Markdown, which the app shows as it comes in every language,
# so it gives no date: an app formats a date for its reader, and the Models tab
# says when each model was trained.


def scored_on_current_test(records, project_id: str, field_id: str, active_run: dict) -> bool:
    """Whether the model in use's shown scores are over the field's current
    test set: true unless a later training was scored on other data and did
    not compare itself with this model, as after a maintainer put an older
    model back in use. The Models tab's card says the same."""
    last = records.last_run(project_id, field_id, status='trained')
    return (not last or last['id'] == active_run['id']
            or (last.get('decision') == KEEP and last.get('incumbent_run_id') == active_run['id']))


def _on(tested: str, current: bool) -> str:
    """Where a score was taken: ``On 4 test sentences``, or, for a model
    put back in use, ``On its 4 test sentences when it was trained``."""
    return f'On {tested}' if current else f'On its {tested} when it was trained'


def summary_for(display_name: str, field_name: str, run: dict, current: bool = True) -> str:
    """The channel's summary, in Markdown: what it is, and its score on the
    project's test words, with the count of test sentences. ``run`` is the
    one ``status.shown_run`` gives, so the score is the one the Models tab
    shows for this model, and ``current`` whether it is over today's test
    sentences (``scored_on_current_test``)."""
    out = (f'**{display_name}**, trained on this project\'s analyses, proposes a '
           f'segmentation and glosses for the {field_name} field.')
    scores = run.get('scores') or {}
    right, words, tested = scores.get('correct'), scores.get('words'), _tested_on(run, 'sentence')
    if isinstance(right, int) and isinstance(words, int) and 0 <= right <= words and words and tested:
        verb = 'it analyzes' if current else ', it analyzed'
        out += (f'\n\n{_on(tested, current)}{" " if current else ""}{verb} {right} of {words} words correctly '
                f'({_percent(right / words)}).')
    out += '\n\nEverything it writes is stamped machine-made and shows as unverified until a person confirms it.'
    return out


def query_bytes(service_name: str, description: str, extras: dict) -> int:
    """The length of the channel's query string, as ``serve`` builds it."""
    return len(urllib.parse.urlencode({'service-name': service_name, 'description': description,
                                       'instance-id': 'x' * 32,
                                       'extras': json.dumps(transform_request(extras))}))


def translation_summary_for(display_name: str, field_name: str, run: dict, current: bool = True) -> str:
    """A translation channel's summary, in Markdown: what it is, and its
    chrF on the project's test sentences, with their count, as the Models
    tab shows them."""
    out = (f'**{display_name}**, trained on this project\'s translations, drafts a free '
           f'translation of each sentence into the {field_name} field, from its words and any glosses.')
    chrf, tested = (run.get('scores') or {}).get('chrf'), _tested_on(run, 'sentence')
    if isinstance(chrf, (int, float)) and tested:
        out += f'\n\n{_on(tested, current)}: chrF {chrf:.1f} (0 to 100, higher is better).'
    out += ('\n\nIt fills sentences with no translation and replaces earlier machine drafts. Translations a '
            'person wrote or confirmed are left alone unless Overwrite is on. Everything it writes is '
            'stamped machine-made and shows as unverified until a person confirms it.')
    return out


def speech_summary_for(display_name: str, run: dict, current: bool = True) -> str:
    """A speech-to-text channel's summary, in Markdown: what it is, and its
    character error rate on the project's test segments, with their count,
    as the Models tab shows them."""
    out = (f'**{display_name}**, trained on this project\'s transcribed segments, writes the text '
           'of each segment speech detection proposes.')
    cer, tested = (run.get('scores') or {}).get('cer'), _tested_on(run, 'segment')
    if isinstance(cer, (int, float)) and tested:
        out += f'\n\n{_on(tested, current)}: character error rate {cer * 100:.1f}% (lower is better).'
    out += ('\n\nIt hears only inside proposed segments, so it runs after speech detection or on proposals. '
            'A machine segment nobody checked is replaced, and a segment a person made or confirmed is left alone '
            'unless Overwrite is on. Everything it writes is stamped machine-made and shows as unverified until a '
            'person confirms it.')
    return out


def tag_summary_for(display_name: str, f: Field, run: dict, current: bool = True) -> str:
    """A tag channel's summary, in Markdown: what it is, and its score on the
    project's test words or morphemes, with the count of test sentences, as
    the Models tab shows them."""
    out = (f'**{display_name}**, trained on this project\'s values, proposes values for the {f.name} field.')
    scores = run.get('scores') or {}
    right, units, tested = scores.get('correct'), scores.get('words'), _tested_on(run, 'sentence')
    noun = 'morpheme' if f.level == MORPHEME_LEVEL else 'word'
    if isinstance(right, int) and isinstance(units, int) and 0 <= right <= units and units and tested:
        verb = 'it tags' if current else ', it tagged'
        out += (f'\n\n{_on(tested, current)}{" " if current else ""}{verb} {right} of {units} {noun}s correctly '
                f'({_percent(right / units)}).')
    out += (f'\n\nIt fills only {noun}s with no value in the field. Everything it writes is stamped machine-made '
            'and shows as unverified until a person confirms it.')
    return out


def channel_spec(run: dict, f: Field, plugin, current: bool = True) -> ChannelSpec:
    """The channel a unit's model in use should have: a gloss field's
    analyzes, the translation field's translates, the time-alignment
    layer's transcribes inside the segments a request hands it, a tag
    field's tags that field, named by its scope, name and layer id. ``current`` is
    whether its scores are over today's test set (``scored_on_current_test``)."""
    name = f'{plugin.display_name} ({f.name}, trained on this project)'
    products = {}
    if task_of(plugin) == SPEECH:
        name = f'{plugin.display_name} (trained on this project)'
        description = 'Transcribes proposed segments, learned from this project'
        summary = speech_summary_for(plugin.display_name, run, current)
        extra = {PREFER_FLAG: True}
        # It hears only inside the segments a request hands it.
        products = {'writes': [PRODUCTS.TRANSCRIPT], 'needs': [PRODUCTS.SEGMENTS]}
    elif task_of(plugin) == TAG:
        # Its level too: the same name may be a word field and a morpheme field.
        noun = 'morpheme' if f.level == MORPHEME_LEVEL else 'word'
        name = f'{plugin.display_name} ({f.name}, {noun}s, trained on this project)'
        description = f'Proposes values for {f.name} on each {noun}, learned from this project'
        summary = tag_summary_for(plugin.display_name, f, run, current)
        # Offered as the field's own step, after the analysis, never as a default of a task.
        extra = {}
        # Its field by scope, current name and layer id. A morpheme field's
        # tagger reads the morphemes, so it needs them there.
        products = {'writes': [PRODUCTS.FIELD],
                    'field': {'scope': 'Morpheme' if f.level == MORPHEME_LEVEL else 'Word', 'name': f.name,
                              'id': f.id}}
        if f.level == MORPHEME_LEVEL:
            products['needs'] = [PRODUCTS.MORPHEMES]
    elif task_of(plugin) == TRANSLATION:
        description = f'Drafts free translations into {f.name}, learned from this project'
        summary = translation_summary_for(plugin.display_name, f.name, run, current)
        extra = {PREFER_FLAG: True}
        products = {'writes': [PRODUCTS.TRANSLATION]}
    else:
        description = f'Proposes segmentation and glosses for {f.name}, learned from this project'
        summary = summary_for(plugin.display_name, f.name, run, current)
        extra = {PREFER_FLAG: True}
        # It segments and glosses together.
        products = {'writes': [PRODUCTS.MORPHEMES, PRODUCTS.GLOSSES]}
    extras = build_extras(tasks=plugin.tasks, summary=summary, parameters=plugin.parameters(), extra=extra,
                          **products)
    extras['version'] = plugin.version
    if query_bytes(name, description, extras) > MAX_QUERY_BYTES:
        extras['summary'] = summary.split('\n\n')[0]
    return ChannelSpec(run['project_id'], f.id, run['id'], plugin.name, service_id_for(f.id), name, description,
                       json.dumps(extras, sort_keys=True))


@dataclass(frozen=True)
class Action:
    kind: str  # open | close | reopen
    key: Key
    spec: Optional[ChannelSpec] = None


def plan_channels(desired: Dict[Key, ChannelSpec], live: Dict[Key, ChannelSpec],
                  busy: Iterable[Key] = ()) -> List[Action]:
    """The opens, closes and reopens that make the live channels the desired
    ones. A busy channel (serving a request) is not closed or reopened yet."""
    busy = set(busy)
    out = []
    for key in sorted(live):
        if key not in desired and key not in busy:
            out.append(Action('close', key))
    for key in sorted(desired):
        if key not in live:
            out.append(Action('open', key, desired[key]))
        elif live[key] != desired[key] and key not in busy:
            out.append(Action('reopen', key, desired[key]))
    return out


def stale_service_ids(discovered: Iterable[dict], serving: Set[str]) -> List[str]:
    """This server's ids a project lists offline that no channel serves:
    left alone, they would linger as offline services until a maintainer
    forgot them. An id already forgotten (``seen: false``, which only an
    admin is shown, for the account's claim on it) is left as it is: the
    claim keeps the id this server's when its channel opens again."""
    return sorted(s['service_id'] for s in discovered or []
                  if str(s.get('service_id') or '').startswith(SERVICE_PREFIX)
                  and not s.get('online') and s.get('seen') is not False and s['service_id'] not in serving)
