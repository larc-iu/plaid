"""What the server offers, decided as pure functions: the channel each
model in use should have, what to open, close or reopen to get there, and
which of the server's own ids a project still lists that nobody serves.

A channel is one ``(project, gloss field)``, with its own service id
(``status.service_id_for``) and its own ``extras``. Its extras ride the
channel's query string, so a change to them (a newer model, a renamed
field) is a reopen. A channel serving a request is left alone until the
request ends: closing it would end the request with it.
"""

import json
import urllib.parse
from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Set, Tuple

from plaid_client import build_extras
from plaid_client.transforms import transform_request
from plaid_client.workflows.igt import ANALYZE_REQUEST_FIELDS

from .project import Field
from .status import SERVICE_PREFIX, service_id_for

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


def summary_for(display_name: str, field_name: str, run: dict) -> str:
    """The channel's summary, in Markdown: what it is, when it was trained,
    and its score on the project's held-out words, with the count."""
    trained = (run.get('finished_at') or '')[:10]
    out = (f'**{display_name}**, trained on this project\'s analyses on {trained}, proposes a '
           f'segmentation and glosses for the {field_name} field.')
    scores = run.get('scores') or {}
    acc, words = scores.get('word_accuracy'), scores.get('words')
    if acc is not None and words:
        out += (f'\n\nHeld-out words it analyzes correctly: {round(acc * words)} of {words} '
                f'({_percent(acc)}).')
    out += '\n\nEverything it writes is stamped machine-made and shows as unverified until a person confirms it.'
    return out


def query_bytes(service_name: str, description: str, extras: dict) -> int:
    """The length of the channel's query string, as ``serve`` builds it."""
    return len(urllib.parse.urlencode({'service-name': service_name, 'description': description,
                                       'instance-id': 'x' * 32,
                                       'extras': json.dumps(transform_request(extras))}))


def channel_spec(run: dict, f: Field, plugin) -> ChannelSpec:
    """The channel a field's model in use should have."""
    name = f'{plugin.display_name} ({f.name}, trained here)'
    description = f'Proposes segmentation and glosses for {f.name}, learned from this project'
    summary = summary_for(plugin.display_name, f.name, run)
    extras = build_extras(tasks=plugin.tasks, summary=summary, parameters=plugin.parameters(),
                          extra={'request_fields': ANALYZE_REQUEST_FIELDS, PREFER_FLAG: True})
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
