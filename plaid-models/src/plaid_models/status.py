"""The status object the trainer publishes into a project's config, at
``config.igt.trainedModelsStatus``, for the app to show. Every member can
read project config, and only a maintainer (or an admin) can write it.

Its shape, version 1::

    {"version": 1,
     "fields": {
       "<gloss field's span layer id>": {
         "state": "ready",            # not-enough-data | training | ready | failed | off
         "reason": "kept-incumbent",  # optional, a code (see planner.py), never prose
         "eligibleSentences": 132,    # sentences a person analyzed or verified in every word
         "model": {                   # the model in use, when there is one
           "serviceId": "trained-<field id>",
           "plugin": "cwomp",
           "trainedAt": "2026-12-12T03:12:09Z",
           "trainSentences": 118,
           "heldOutSentences": 14,
           "wordAccuracy": 0.8125,    # on the held-out sentences, when trained
           "heldOutWords": 96,        # what wordAccuracy is over
           "split": "document",       # or "sentence"
           "heldOutDocuments": ["<document id>", ...]   # with split "document" only
         }}}}

It changes only when a state or the model in use does, so a nightly pass
that changes nothing writes nothing (core leaves no audit row for a value
the key already holds, and the trainer does not send one).
"""

from typing import Dict, Iterable, Optional

from .project import STATUS_KEY
from .split import DOCUMENT

STATUS_VERSION = 1
SERVICE_PREFIX = 'trained-'


def service_id_for(field_id: str) -> str:
    """The service id of the channel that serves a field's model. Core takes
    any string as a service id (a path segment, URL-encoded by the client),
    and a field's span layer id is unique across the server."""
    return SERVICE_PREFIX + field_id


def model_status(run: dict) -> dict:
    split = run.get('split') or {}
    scores = run.get('scores') or {}
    out = {
        'serviceId': service_id_for(run['field_id']),
        'plugin': run['plugin'],
        'trainedAt': run.get('finished_at'),
        'trainSentences': split.get('train'),
        'heldOutSentences': split.get('held_out'),
        'wordAccuracy': scores.get('word_accuracy'),
        'heldOutWords': scores.get('words'),
        'split': split.get('unit'),
    }
    if split.get('unit') == DOCUMENT:
        out['heldOutDocuments'] = list(split.get('held_out_ids') or [])
    return out


def build_status(field_ids: Iterable[str], states: Dict[str, dict], active_runs: Dict[str, Optional[dict]]) -> dict:
    """The status of a project's gloss fields: ``states`` is the records'
    field state by field id, ``active_runs`` the run of the model in use."""
    fields = {}
    for fid in field_ids:
        st = states.get(fid) or {}
        entry = {'state': st.get('state') or 'not-enough-data'}
        if st.get('reason'):
            entry['reason'] = st['reason']
        if st.get('eligible') is not None:
            entry['eligibleSentences'] = st['eligible']
        run = active_runs.get(fid)
        if run:
            entry['model'] = model_status(run)
        fields[fid] = entry
    return {'version': STATUS_VERSION, 'fields': fields}


def published_status(project: dict) -> Optional[dict]:
    return ((project.get('config') or {}).get('igt') or {}).get(STATUS_KEY)


def publish(client, project: dict, status: dict) -> bool:
    """Write ``status`` into the project's config unless it is there already.
    Returns whether it wrote. ``project['config']`` is kept current."""
    if published_status(project) == status:
        return False
    client.projects.set_config(project['id'], 'igt', STATUS_KEY, status,
                               audit_message='Trained models: status')
    project.setdefault('config', {}).setdefault('igt', {})[STATUS_KEY] = status
    return True
