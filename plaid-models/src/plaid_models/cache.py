"""The models the server keeps loaded, and the queue its requests wait in.

At most ``capacity`` models stay loaded, or as many as fit under a cap of
GPU memory. Loading one more drops the least recently used model nobody is
using, and a model nobody used for a while is dropped at the next sync. A model in use by a request is pinned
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
import time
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


MB = 1024 * 1024


def gpu_allocated() -> int:
    """The bytes torch has allocated on every GPU now, or 0 when no plug-in
    has started CUDA (the CPU plug-ins and the tests never do)."""
    torch = sys.modules.get('torch')
    if torch is None or not torch.cuda.is_available() or not torch.cuda.is_initialized():
        return 0
    return sum(torch.cuda.memory_allocated(i) for i in range(torch.cuda.device_count()))


def gpu_memory() -> Optional[dict]:
    """``{'usedMb', 'totalMb'}`` of the GPU a plug-in already started CUDA
    on, every process's use counted, or None when no plug-in did or it
    cannot be read. torch is never imported here."""
    torch = sys.modules.get('torch')
    try:
        if torch is None or not torch.cuda.is_available() or not torch.cuda.is_initialized():
            return None
        free, total = torch.cuda.mem_get_info(torch.cuda.current_device())
        return {'usedMb': round((total - free) / MB), 'totalMb': round(total / MB)}
    except Exception:  # noqa: BLE001 - not read: not shown
        return None


class ModelCache:
    """Dropping a model loses the cache's reference only, and calls its
    ``close()`` when it has one (an adapter then leaves its base model, and
    the last adapter of a base takes the base with it). Its memory is given
    back by :meth:`free_pending`, which runs before the next load and on each
    sync of the server, once the request that used it has ended and nothing
    else refers to it.

    Two budgets, one at a time:

    * ``capacity`` counts models, when no ``memory_mb`` is given. A model
      with ``cache_weight`` counts that much instead of 1, and a model with
      ``shares`` (an adapter's base model) adds 1 for each base it shares,
      however many adapters share it.
    * ``memory_mb`` is a cap in megabytes of GPU memory. Each model's cost is
      measured: what ``probe()`` (``gpu_allocated``) grew by across its load.
      The load that opened a shared base counts toward the base, which then
      costs once however many adapters share it, and a later adapter costs
      its own growth. Before a load, the least recently used idle models go
      until the model's last measured cost fits (a model never loaded
      here borrows the last cost of its ``kind``, its plug-in, and of that
      kind's base, and one of a kind never measured loads with no idle model
      left beside it), and after it, until everything fits. A model alone over the cap still loads, alone.
      Working memory while a model runs is not counted.

    ``idle_seconds`` (0 or None: never) drops, at :meth:`drop_idle`, every
    model nobody used for that long. A model in use is never dropped."""

    def __init__(self, capacity: int = 2, on_free: Callable[[], None] = free_memory, *,
                 memory_mb: Optional[float] = None, idle_seconds: Optional[float] = None,
                 probe: Callable[[], int] = gpu_allocated, clock: Callable[[], float] = time.monotonic,
                 log: Callable[[str], None] = lambda m: None):
        self.capacity = max(1, int(capacity))
        self.memory_mb = memory_mb or None
        self.idle_seconds = idle_seconds or None
        self._models: 'OrderedDict[Hashable, Any]' = OrderedDict()
        self._pins: Dict[Hashable, int] = {}
        self._lock = threading.Lock()
        self._on_free = on_free
        self._probe = probe
        self._clock = clock
        self._log = log
        self._pending = False
        #: Loads under way. The sync's drops and its freeing wait for none,
        #: so that a load's measured growth is its own.
        self._loading = 0
        self._used: Dict[Hashable, float] = {}
        #: The last measured cost of each model, and of each shared base, in
        #: bytes. Kept after a drop, for the next load's room.
        self._cost: Dict[Hashable, int] = {}
        self._base_cost: Dict[int, int] = {}
        self._base_of: Dict[Hashable, int] = {}
        #: The last measured cost of a model of each kind (its plug-in), and
        #: the base its last model shared, for a model never loaded here.
        self._kind_cost: Dict[Hashable, int] = {}
        self._kind_base: Dict[Hashable, int] = {}
        #: Keys dropped, in order, for the operator's log and for tests.
        self.dropped = []
        #: (key, reason) of each drop: room, idle or unserved.
        self.drops = []

    def loaded(self):
        with self._lock:
            return list(self._models)

    @contextmanager
    def using(self, key: Hashable, load: Callable[[], Any], kind: Optional[Hashable] = None):
        """The model under ``key``, loaded with ``load()`` when it is not,
        and pinned until the block ends. Room is made before a load, so the
        budget holds when idle models can go. ``kind`` (the plug-in's name)
        gives a model never measured here the cost of the last model of its
        kind, and under a cap a model of a kind never measured loads only
        once every idle model is dropped."""
        with self._lock:
            model = self._models.get(key)
            if model is not None:
                self._models.move_to_end(key)
                gone = []
            else:
                gone = self._evict(incoming=key, kind=kind)
            self._pins[key] = self._pins.get(key, 0) + 1
            self._used[key] = self._clock()
        _close(gone)
        try:
            if model is None:
                self.free_pending()
                with self._lock:
                    bases_before = self._bases()
                    self._loading += 1
                # Loaded outside the lock: a load takes long, and only one
                # request runs at a time anyway.
                try:
                    before = self._probe()
                    model = load()
                    grew = max(0, self._probe() - before)
                finally:
                    with self._lock:
                        self._loading -= 1
                with self._lock:
                    self._measured(key, model, grew, bases_before, kind)
                    self._models[key] = model
                    self._models.move_to_end(key)
                    self._used[key] = self._clock()
                    gone = self._evict()
                    alone = self.memory_mb is not None and self._held() > self.memory_mb * MB
                _close(gone)
                if alone:
                    self._log(f'Model {key} needs {self._mb(self._cost_of(key))} MB, over the cap of '
                              f'{self.memory_mb:g} MB, with nothing else to drop: it is loaded over the cap.')
            yield model
        finally:
            model = None
            with self._lock:
                self._pins[key] -= 1
                if not self._pins[key]:
                    del self._pins[key]
                self._used[key] = self._clock()
                gone = self._evict()
            _close(gone)

    # --- what is held -------------------------------------------------------------

    @staticmethod
    def _mb(n: float) -> int:
        return round(n / MB)

    def _bases(self) -> set:
        return {id(m.shares) for m in self._models.values() if getattr(m, 'shares', None) is not None}

    def _measured(self, key, model, grew: int, bases_before: set, kind=None) -> None:
        base = getattr(model, 'shares', None)
        if base is not None and id(base) not in bases_before:
            # This load opened the base: its growth is the base's.
            self._base_of[key] = id(base)
            self._base_cost[id(base)] = grew
            self._cost.setdefault(key, 0)
        else:
            if base is not None:
                self._base_of[key] = id(base)
            self._cost[key] = grew
        if kind is not None:
            self._kind_cost[kind] = self._cost[key]
            if base is not None:
                self._kind_base[kind] = id(base)

    def _cost_of(self, key) -> int:
        return self._cost.get(key, 0)

    def _held(self) -> int:
        """Bytes the loaded models cost, as last measured, each base once."""
        return (sum(self._cost_of(k) for k in self._models)
                + sum(self._base_cost.get(b, 0) for b in self._bases()))

    def _size(self) -> float:
        models = list(self._models.values())
        return sum(getattr(m, 'cache_weight', 1) for m in models) + len(self._bases())

    def _need(self, key, kind) -> Optional[int]:
        """Bytes a load of ``key`` is expected to add: its own last cost, or
        its kind's, and its base's when the base is not loaded. None when
        neither was ever measured."""
        if key in self._cost:
            need, base = self._cost[key], self._base_of.get(key)
        elif kind is not None and kind in self._kind_cost:
            need, base = self._kind_cost[kind], self._kind_base.get(kind)
        else:
            return None
        if base is not None and base not in self._bases():
            need += self._base_cost.get(base, 0)
        return need

    def _over(self, incoming, kind=None) -> bool:
        if self.memory_mb is None:
            return self._size() > max(0, self.capacity - (1 if incoming is not None else 0))
        need = 0
        if incoming is not None:
            need = self._need(incoming, kind)
            if need is None:
                return True  # never measured: it loads with no idle model beside it
        return self._held() + need > self.memory_mb * MB

    def _evict(self, incoming=None, kind=None) -> list:
        """Drop idle models, least recently used first, until there is room
        (for ``incoming``, when it is about to load). -> the models dropped,
        to close once the lock is released."""
        gone = []
        while self._over(incoming, kind):
            if self.memory_mb is not None and incoming is None and len(self._models) <= 1:
                break  # a model alone over the cap stays, alone
            idle = next((k for k in self._models if k not in self._pins), None)
            if idle is None:
                break
            gone.append(self._drop(idle, 'room'))
        return gone

    def _drop(self, key, reason: str):
        model = self._models.pop(key)
        self.dropped.append(key)
        self.drops.append((key, reason))
        self._pending = True
        self._log(f'Dropped model {key} ({reason}).')
        return model

    # --- dropping on purpose ---------------------------------------------------------

    def free_pending(self) -> None:
        """Give back the memory of the models dropped since the last call.
        Not while a load is measured: the next call gives it back."""
        with self._lock:
            if self._loading:
                return
            pending, self._pending = self._pending, False
        if pending:
            self._on_free()

    def discard(self, keep: Callable[[Hashable], bool]) -> None:
        """Drop every idle model ``keep`` says no to (a model no channel serves now)."""
        gone = []
        with self._lock:
            if self._loading:
                return  # at the next sync: a load is being measured
            for k in [k for k in self._models if k not in self._pins and not keep(k)]:
                gone.append(self._drop(k, 'unserved'))
        _close(gone)

    def drop_idle(self) -> None:
        """Drop every model not used for ``idle_seconds``."""
        if not self.idle_seconds:
            return
        gone = []
        with self._lock:
            if self._loading:
                return  # at the next sync: a load is being measured
            now = self._clock()
            for k in [k for k in self._models
                      if k not in self._pins and now - self._used.get(k, now) >= self.idle_seconds]:
                gone.append(self._drop(k, 'idle'))
        _close(gone)

    def held(self) -> list:
        """``(key, megabytes)`` of each model loaded, least recently used
        first. A model's megabytes are its last measured cost (0 on CPU)."""
        with self._lock:
            return [(k, self._mb(self._cost_of(k))) for k in self._models]

    def budget(self) -> dict:
        """The cap in force: ``{'models': n}`` or ``{'megabytes': n}``."""
        return {'megabytes': self.memory_mb} if self.memory_mb is not None else {'models': self.capacity}

    def summary(self) -> str:
        """One line for the operator: models loaded, megabytes held, the budget."""
        with self._lock:
            n, held = len(self._models), self._held()
        budget = (f'cap {self.memory_mb:g} MB' if self.memory_mb is not None
                  else f'at most {self.capacity} at once')
        return f'Models loaded: {n}, {self._mb(held)} MB held, {budget}.'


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
