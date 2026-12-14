"""What ``serve`` did since it started, for the admin area's Model server
tab: the requests its models answered, the problems of the server itself
(a plug-in that could not load, a project Plaid refused it, the connection
to Plaid lost and back), and the projects another account's server holds.

All of it is held in memory, bounded, and lost when ``serve`` stops. Nothing
of a request's content is kept: its project, field, task, who asked, when,
how long it took, and how it ended, with the line the requester was told
when it failed. A problem is kept as its kind, its projects and, for a
plug-in, the plug-in's name: what went wrong in detail is in the server's
log only, since it names files, classes and addresses.
"""

import itertools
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
#: A reason is cut to this many characters.
TEXT = 300
#: The window, in seconds, of ``failedLastHour`` and ``problemsLastHour``:
#: what the tab's status line counts, both as of the same answer.
LAST_HOUR = 3600
#: How many projects a problem names. Its ``projectCount`` counts them all.
PROJECT_NAMES = 20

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

#: Problems that stand until something changes, found again at every check
#: of the projects: each is one entry with its first and last time and no
#: count, since a count would be the number of checks. The others are
#: events, each counted.
STANDING = frozenset({PLUGIN, NOT_OFFERED, CANNOT_CONNECT, NO_PROJECTS, CHECK_FAILED})
#: The problems a connection that came back ends.
HEALED_BY_RECONNECT = frozenset({DISCONNECTED, CANNOT_CONNECT})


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

    # Noted once sent: a send that raises is noted as gone by ``end()``.
    def complete(self, data=None):
        out = self._helper.complete(data)
        self._end(DONE)
        return out

    def stopped(self, data=None):
        out = self._helper.stopped(data)
        self._end(STOPPED)
        return out

    def error(self, error):
        out = self._helper.error(error)
        self._end(FAILED, requester_message(error))
        return out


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
        self._ids = itertools.count(1)
        # When requests failed (time.monotonic), for the last hour's count.
        self._failed_at: deque = deque(maxlen=10000)
        # The standing problems found in the check of the projects under way.
        self._found: Optional[set] = None

    # --- requests ----------------------------------------------------------------

    def request(self, helper, *, project_id: str, unit_id: str, field_name: Optional[str], task: str,
                requester: Optional[str]) -> Request:
        """A request that came now. Its ``helper`` is the one to pass on."""
        r = Request(self, {'id': next(self._ids), 'at': now_iso(), 'projectId': project_id, 'unitId': unit_id, 'fieldName': field_name,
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
                self._failed_at.append(time.monotonic())
                self._failures.setdefault(entry['task'], deque(maxlen=FAILURES)).appendleft(entry)

    # --- the server's own problems ------------------------------------------------

    def problem(self, kind: str, project_id: Optional[str] = None, plugin: Optional[str] = None) -> None:
        """Note a problem of the server now. One of the same kind (and
        plug-in) as an earlier one is that one again: its last time, its
        projects, and for an event its count, and it moves to the front. So
        a lost connection on forty projects is one entry, and a plug-in that
        cannot load is one entry however often it is found. A problem noted
        again is no longer over."""
        at = now_iso()
        with self._lock:
            same = next((p for p in self._problems if p['kind'] == kind and p['plugin'] == plugin), None)
            if same is None:
                same = {'kind': kind, 'plugin': plugin, 'at': at, 'lastAt': at, 'overAt': None,
                        'count': None if kind in STANDING else 0, 'projects': []}
            else:
                self._problems.remove(same)
            same['lastAt'] = at
            same['_noted'] = time.monotonic()
            same['overAt'] = None
            if same['count'] is not None:
                same['count'] += 1
            if project_id and project_id not in same['projects']:
                same['projects'].append(project_id)
            self._problems.appendleft(same)
            if kind == RECONNECTED:
                for p in self._problems:
                    if p['kind'] in HEALED_BY_RECONNECT and p['overAt'] is None:
                        p['overAt'] = at
            if kind in STANDING and self._found is not None:
                self._found.add((kind, plugin))

    def begin_check(self) -> None:
        """A check of the projects begins: the standing problems it finds
        are noted as found."""
        with self._lock:
            self._found = set()

    def end_check(self) -> None:
        """A check of the projects ran to its end: a standing problem it did
        not find again is over, now."""
        at = now_iso()
        with self._lock:
            found, self._found = self._found or set(), None
            for p in self._problems:
                if p['kind'] in STANDING and p['overAt'] is None and (p['kind'], p['plugin']) not in found:
                    p['overAt'] = at

    def held(self, project_id: str, holder: Optional[str]) -> None:
        """A project this server leaves alone because another account's
        server holds it, by that account's name when Plaid gave it."""
        with self._lock:
            self._held[project_id] = holder

    # --- what the admin area reads ------------------------------------------------

    def state(self) -> dict:
        """``{requests, tasks, failedLastHour, problemsLastHour, problems,
        held}``: the requests newest first, each once, the last ones kept
        besides the failures of each task, the counts of each task, how many
        requests failed and how many problems were noted in the last hour, the problems newest first (each with when
        it was over, or None), and the projects another account's server
        holds."""
        with self._lock:
            kept = {r['id']: r for r in self._requests}
            for failures in self._failures.values():
                for f in failures:
                    kept.setdefault(f['id'], f)
            requests = sorted(kept.values(), key=lambda r: r['id'], reverse=True)
            since = time.monotonic() - LAST_HOUR
            problems = [{k: v for k, v in p.items() if k != 'projects' and not k.startswith('_')}
                        | {'projectIds': p['projects'][:PROJECT_NAMES], 'projectCount': len(p['projects'])}
                        for p in self._problems]
            return {'requests': [dict(r) for r in requests],
                    'tasks': [{'task': task, **counts} for task, counts in sorted(self._counts.items())],
                    'failedLastHour': sum(1 for t in self._failed_at if t >= since),
                    # A connection that came back is no problem to look at.
                    'problemsLastHour': sum(1 for p in self._problems
                                            if p['kind'] != RECONNECTED and p['_noted'] >= since),
                    'problems': problems,
                    'held': [{'projectId': pid, 'holder': name} for pid, name in sorted(self._held.items())]}
