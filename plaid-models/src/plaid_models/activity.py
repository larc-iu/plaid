"""What ``serve`` did since it started, for the admin area's Model server
tab: the requests its models answered, the problems of the server itself
(a plug-in that could not load, a project Plaid refused it, the connection
to Plaid lost and back), and the projects another account's server holds.

All of it is held in memory, bounded, and lost when ``serve`` stops. Nothing
of a request's content is kept: its project, field, task, who asked, when,
how long it took, and how it ended, with the line the requester was told
when it failed.
"""

import threading
import time
from collections import deque
from typing import Dict, List, Optional

from plaid_client.services import requester_message

from .records import now_iso

#: How many requests are kept, the newest first.
REQUESTS = 200
#: How many failed requests of each task are kept besides, so that a failure
#: stays shown after many requests that went well.
FAILURES = 5
#: How many problems of the server are kept.
PROBLEMS = 50
#: A reason or a problem's detail is cut to this many characters.
TEXT = 300

#: How a request ended: answered, failed, stopped by the person who asked,
#: or ended with nobody waiting any more (the server forgot it).
DONE, FAILED, STOPPED, GONE = 'done', 'failed', 'stopped', 'gone'

#: The problems the tab names, each a code it has words for.
PLUGIN = 'plugin'              # a plug-in could not load, so a model is not offered
NOT_OFFERED = 'not-offered'    # a model could not be offered on a project yet
REFUSED = 'refused'            # Plaid refused to let it serve on a project
DISCONNECTED = 'disconnected'  # lost the connection to Plaid
RECONNECTED = 'reconnected'    # connected to Plaid again
CANNOT_CONNECT = 'cannot-connect'  # could not connect yet, and goes on trying
ENDED = 'ended'                # Plaid ended a connection for good (a token refused, rights lost)
NO_PROJECTS = 'no-projects'    # could not read the projects
CHECK_FAILED = 'check-failed'  # its periodic check of the projects failed on an error
PASS_ENDED = 'pass-ended'      # a training pass it started ended before training what was asked
NOT_PUBLISHED = 'not-published'  # a project's Models tab could not be updated


def _cut(text) -> Optional[str]:
    if text is None:
        return None
    text = str(text).strip()
    return text if len(text) <= TEXT else text[:TEXT - 1] + '…'


class _Noted:
    """A request's response helper, passed on to the service in its place,
    that notes how the request ended. Everything else is the helper's."""

    def __init__(self, helper, end):
        self._helper = helper
        self._end = end

    def __getattr__(self, name):
        return getattr(self._helper, name)

    def complete(self, data=None):
        self._end(DONE)
        return self._helper.complete(data)

    def stopped(self, data=None):
        self._end(STOPPED)
        return self._helper.stopped(data)

    def error(self, error):
        self._end(FAILED, requester_message(error))
        return self._helper.error(error)


class Request:
    """One request under way: ``helper`` goes to the service, ``end()`` is
    called once its work is over, and notes it as gone unless the helper
    said how it ended."""

    def __init__(self, activity: 'Activity', entry: dict):
        self._activity = activity
        self._entry = entry
        self._began = time.monotonic()
        self._lock = threading.Lock()
        self._ended = False
        self.helper = None

    def _finish(self, result: str, reason: Optional[str] = None) -> None:
        with self._lock:
            if self._ended:
                return
            self._ended = True
        self._activity._add({**self._entry, 'result': result, 'reason': _cut(reason) if result == FAILED else None,
                             'ms': round((time.monotonic() - self._began) * 1000)})

    def end(self) -> None:
        self._finish(GONE)


class Activity:
    """The bounded memory of one ``serve`` process."""

    def __init__(self):
        self._lock = threading.Lock()
        self._requests: deque = deque(maxlen=REQUESTS)
        self._failures: Dict[str, deque] = {}
        self._counts: Dict[str, Dict[str, int]] = {}
        self._problems: deque = deque(maxlen=PROBLEMS)
        self._held: Dict[str, Optional[str]] = {}

    # --- requests ----------------------------------------------------------------

    def request(self, helper, *, project_id: str, unit_id: str, field_name: Optional[str], task: str,
                requester: Optional[str]) -> Request:
        """A request that came now. Its ``helper`` is the one to pass on."""
        r = Request(self, {'at': now_iso(), 'projectId': project_id, 'unitId': unit_id, 'fieldName': field_name,
                           'task': task, 'requester': requester or None})
        r.helper = _Noted(helper, r._finish)
        return r

    def _add(self, entry: dict) -> None:
        with self._lock:
            self._requests.appendleft(entry)
            counts = self._counts.setdefault(entry['task'], {'requests': 0, 'failed': 0})
            counts['requests'] += 1
            if entry['result'] == FAILED:
                counts['failed'] += 1
                self._failures.setdefault(entry['task'], deque(maxlen=FAILURES)).appendleft(entry)

    # --- the server's own problems ------------------------------------------------

    def problem(self, kind: str, project_id: Optional[str] = None, detail=None) -> None:
        """Note a problem of the server now. One of the same kind and detail
        as the newest is counted into it, so a lost connection on forty
        projects is one entry: its last time, how many, and its projects."""
        # As a requester would be told it: no address of the server, a
        # network failure in one line.
        detail = _cut(requester_message(detail)) if detail is not None else None
        at = now_iso()
        with self._lock:
            last = self._problems[0] if self._problems else None
            if last and last['kind'] == kind and last['detail'] == detail:
                last['lastAt'] = at
                last['count'] += 1
                if project_id and project_id not in last['projectIds'] and len(last['projectIds']) < 20:
                    last['projectIds'].append(project_id)
                return
            self._problems.appendleft({'kind': kind, 'at': at, 'lastAt': at, 'count': 1,
                                       'projectIds': [project_id] if project_id else [], 'detail': detail})

    def held(self, project_id: str, holder: Optional[str]) -> None:
        """A project this server leaves alone because another account's
        server holds it, by that account's name when Plaid gave it."""
        with self._lock:
            self._held[project_id] = holder

    # --- what the admin area reads ------------------------------------------------

    def state(self) -> dict:
        """``{requests, tasks, problems, held}``: the requests newest first,
        each task's counts with its last failures, the problems newest first,
        and the projects another account's server holds."""
        with self._lock:
            tasks: List[dict] = [{'task': task, **counts,
                                  'failures': [dict(f) for f in self._failures.get(task, ())]}
                                 for task, counts in sorted(self._counts.items())]
            return {'requests': [dict(r) for r in self._requests], 'tasks': tasks,
                    'problems': [{**p, 'projectIds': list(p['projectIds'])} for p in self._problems],
                    'held': [{'projectId': pid, 'holder': name} for pid, name in sorted(self._held.items())]}
