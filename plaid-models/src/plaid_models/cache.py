"""The models the server keeps loaded, and the queue its requests wait in.

At most ``capacity`` models stay loaded. Loading one more drops the least
recently used model nobody is using. A model in use by a request is pinned
for the length of that request, so a channel switching to a newer model
never changes the one a request already began with.

Requests run one at a time across the whole process (one GPU, one model
in memory at a time doing work). The others wait their turn in arrival
order rather than being refused: a requester gives up only after a stretch
of silence, so the wait reports progress while it lasts.
"""

import gc
import sys
import threading
from collections import OrderedDict
from contextlib import contextmanager
from typing import Any, Callable, Dict, Hashable, Optional


def free_memory() -> None:
    """Give back what dropped models held: collect them, then hand CUDA's
    cached blocks back to the driver. torch is used only when something
    already imported it (the lookup plug-in and the tests never do)."""
    gc.collect()
    torch = sys.modules.get('torch')
    if torch is not None and torch.cuda.is_available() and torch.cuda.is_initialized():
        torch.cuda.empty_cache()


def _close(models: list) -> None:
    """Close the dropped models, then forget them, so that no reference here
    keeps their memory from being given back."""
    for m in models:
        close = getattr(m, 'close', None)
        if close:
            close()
    models.clear()


class ModelCache:
    """Dropping a model loses the cache's reference only, and calls its
    ``close()`` when it has one (an adapter then leaves its base model). Its
    memory is given back by :meth:`free_pending`, which runs before the next
    load and on each sync of the server, once the request that used it has
    ended and nothing else refers to it.

    ``capacity`` counts models. A model with ``cache_weight`` counts that
    much instead of 1, and a model with ``shares`` (an adapter's base model)
    adds 1 for each base it shares, however many adapters share it."""

    def __init__(self, capacity: int = 2, on_free: Callable[[], None] = free_memory):
        self.capacity = max(1, int(capacity))
        self._models: 'OrderedDict[Hashable, Any]' = OrderedDict()
        self._pins: Dict[Hashable, int] = {}
        self._lock = threading.Lock()
        self._on_free = on_free
        self._pending = False
        #: Keys dropped, in order, for the operator's log and for tests.
        self.dropped = []

    def loaded(self):
        with self._lock:
            return list(self._models)

    @contextmanager
    def using(self, key: Hashable, load: Callable[[], Any]):
        """The model under ``key``, loaded with ``load()`` when it is not,
        and pinned until the block ends. Room is made before a load, so no
        more than ``capacity`` models are held at once when one can go."""
        with self._lock:
            model = self._models.get(key)
            if model is not None:
                self._models.move_to_end(key)
                gone = []
            else:
                gone = self._evict(room_for=1)
            self._pins[key] = self._pins.get(key, 0) + 1
        _close(gone)
        try:
            if model is None:
                self.free_pending()
                # Loaded outside the lock: a load takes long, and only one
                # request runs at a time anyway.
                model = load()
                with self._lock:
                    self._models[key] = model
                    self._models.move_to_end(key)
                    gone = self._evict()
                _close(gone)
            yield model
        finally:
            model = None
            with self._lock:
                self._pins[key] -= 1
                if not self._pins[key]:
                    del self._pins[key]
                gone = self._evict()
            _close(gone)

    def _size(self) -> float:
        models = list(self._models.values())
        bases = {id(m.shares) for m in models if getattr(m, 'shares', None) is not None}
        return sum(getattr(m, 'cache_weight', 1) for m in models) + len(bases)

    def _evict(self, room_for: int = 0) -> list:
        """Drop idle models until there is room. -> the models dropped, to
        close once the lock is released."""
        gone = []
        while self._size() > max(0, self.capacity - room_for):
            idle = next((k for k in self._models if k not in self._pins), None)
            if idle is None:
                break
            gone.append(self._models.pop(idle))
            self.dropped.append(idle)
            self._pending = True
        return gone

    def free_pending(self) -> None:
        """Give back the memory of the models dropped since the last call."""
        with self._lock:
            pending, self._pending = self._pending, False
        if pending:
            self._on_free()

    def discard(self, keep: Callable[[Hashable], bool]) -> None:
        """Drop every idle model ``keep`` says no to (a model no channel serves now)."""
        gone = []
        with self._lock:
            for k in [k for k in self._models if k not in self._pins and not keep(k)]:
                gone.append(self._models.pop(k))
                self.dropped.append(k)
                self._pending = True
        _close(gone)


class RequestQueue:
    """One request at a time, the rest in arrival order."""

    def __init__(self):
        self._cond = threading.Condition()
        self._next_ticket = 0
        self._serving = 0
        self._left = set()

    def waiting(self) -> int:
        with self._cond:
            return self._next_ticket - self._serving

    @contextmanager
    def turn(self, on_wait: Optional[Callable[[int], None]] = None, interval: float = 10.0):
        """Wait for this request's turn, calling ``on_wait(ahead)`` on the
        way in and every ``interval`` seconds while others are ahead (a
        progress report, which raises when the requester stops: the request
        then leaves the queue)."""
        with self._cond:
            ticket = self._next_ticket
            self._next_ticket += 1
        try:
            while True:
                with self._cond:
                    self._skip_left()
                    if self._serving == ticket:
                        break
                    ahead = ticket - self._serving
                if on_wait:
                    on_wait(ahead)
                with self._cond:
                    self._skip_left()
                    if self._serving == ticket:
                        break
                    self._cond.wait(interval)
        except BaseException:
            with self._cond:
                self._left.add(ticket)
                self._skip_left()
                self._cond.notify_all()
            raise
        try:
            yield
        finally:
            with self._cond:
                self._serving += 1
                self._skip_left()
                self._cond.notify_all()

    def _skip_left(self) -> None:
        while self._serving in self._left:
            self._left.discard(self._serving)
            self._serving += 1
