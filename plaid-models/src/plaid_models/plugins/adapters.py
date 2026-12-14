"""One base model in a serving process and the adapters of each project's
model attached to it: what NLLB's and CWoMP's plug-ins serve with, so a base
is in memory once however many projects use it."""

import itertools
import re
import threading
from pathlib import Path
from typing import Callable, Optional


class AdapterHost:
    """A serving process's one base model and the adapters attached to it.

    The base is opened at the first attach and dropped when the last adapter
    leaves, so a process serving no model of the kind holds none. One lock covers
    attaching, detaching, and choosing an adapter then running the base with it,
    so the base runs one request at a time across projects.

    ``backend`` makes the library calls (NLLB's ``PeftBackend``, CWoMP's
    ``EncoderBackend``), so that this
    bookkeeping is tested with a fake one: ``open_base() -> (model,
    tokenizer)``, ``first_adapter(base, path, name) -> model``,
    ``load_adapter(model, path, name)``, ``set_adapter(model, name)`` and
    ``delete_adapter(model, name)``."""

    def __init__(self, backend):
        self.backend = backend
        self.lock = threading.Lock()
        self.model = None
        self.tokenizer = None
        self.names: set = set()
        self.active: Optional[str] = None

    def attach(self, name: str, path: Path) -> None:
        with self.lock:
            if name in self.names:
                return
            if self.model is None:
                base, tokenizer = self.backend.open_base()
                self.model = self.backend.first_adapter(base, path, name)
                self.tokenizer = tokenizer
                self.active = name
            else:
                self.backend.load_adapter(self.model, path, name)
            self.names.add(name)

    def detach(self, name: str) -> None:
        with self.lock:
            if name not in self.names:
                return
            self.names.discard(name)
            if not self.names:
                # The last one: the base goes with it, given back at the
                # cache's next free_pending.
                self.model = self.tokenizer = self.active = None
                return
            if self.active == name:
                self.active = sorted(self.names)[0]
                self.backend.set_adapter(self.model, self.active)
            self.backend.delete_adapter(self.model, name)

    def run(self, name: str, fn: Callable):
        """``fn(model, tokenizer)`` with adapter ``name`` active, under the lock."""
        with self.lock:
            if name not in self.names:
                raise RuntimeError('This model was unloaded since the request started.')
            if self.active != name:
                self.backend.set_adapter(self.model, name)
                self.active = name
            return fn(self.model, self.tokenizer)


#: Numbers each serving load's adapter name.
_LOADS = itertools.count(1)


def adapter_name(key: str) -> str:
    """An adapter's name from a run id: letters, digits and underscores only."""
    return 'run_' + re.sub(r'\W', '_', str(key))
