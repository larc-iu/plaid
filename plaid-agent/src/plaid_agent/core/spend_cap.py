"""The operator's spending limit (``--spend-cap USD`` with ``--spend-file``).

What every model call of the service costs, priced by litellm's own price
table for the model, is added to a running total kept in a small JSON file,
so the total survives a restart. Once it reaches the cap, a new turn is
refused before any model call, and a turn under way stops after the call
that crossed it (``core.agent``, ``core.turn``).

The total is what this service counted, so it is an estimate: a call the
provider billed that the service never saw the end of (a stream abandoned at
a stop, a request that timed out) is not in it, and the price table may lag
the provider's prices. One process per file is assumed: the lock here keeps
the turns of one process from losing each other's additions, and nothing
keeps two processes from doing so.
"""

import json
import os
import re
import tempfile
import threading
import traceback
from pathlib import Path
from typing import Any, Dict, Optional

import litellm

#: What the reader is told of a turn refused or stopped at the cap.
SPEND_CAP_LINE = 'This assistant has reached its spending limit. Ask the person who runs it.'


def call_cost(model: str, sent: int, received: int, cache_read: int = 0, cache_write: int = 0) -> float:
    """The dollars one call costs by litellm's price table for ``model``.
    ``sent`` is the whole prompt, the tokens read from or written to the
    provider's cache included, as litellm's ``prompt_tokens`` counts it, and
    litellm prices those two parts at the model's cache rates. Raises what
    litellm raises for a model it cannot price."""
    prompt, completion = litellm.cost_per_token(model=model, prompt_tokens=sent, completion_tokens=received,
                                                cache_read_input_tokens=cache_read,
                                                cache_creation_input_tokens=cache_write)
    return float(prompt) + float(completion)


def unpriced(model: str) -> Optional[str]:
    """Why litellm cannot price ``model``, or None when it can. A model it
    prices at nothing counts as one it cannot price: a cap on a total that
    never grows guards nothing."""
    try:
        cost = call_cost(model, 1_000_000, 1_000_000)
    except Exception:  # noqa: BLE001 - litellm raises its own kinds for a model it has no record of
        return f'litellm has no price for {model}'
    if not cost > 0:
        return f'litellm prices {model} at nothing'
    return None


def default_spend_file(service_id: str) -> Path:
    """Where the total of service ``service_id`` is kept when the operator
    names no file: the user's state directory, by the service id."""
    base = os.environ.get('XDG_STATE_HOME') or os.path.join(os.path.expanduser('~'), '.local', 'state')
    slug = re.sub(r'[^A-Za-z0-9._-]+', '-', service_id).strip('-')
    return Path(base) / 'plaid-agent' / f'spend-{slug}.json'


class SpendLedger:
    """The running total of one service's model calls, in dollars, against
    its cap, kept in ``path``. Every addition is written at once, to a
    temporary file then moved over the old one, so the file always holds a
    whole total."""

    def __init__(self, path: Path, cap: float, model: str):
        self.path = Path(path)
        self.cap = cap
        self.model = model
        self._lock = threading.Lock()
        self.total = self._read()

    def _read(self) -> float:
        """The total kept so far, 0 for a file not yet written. Raises
        ValueError for a file that holds no total."""
        try:
            raw = self.path.read_text(encoding='utf-8')
        except FileNotFoundError:
            return 0.0
        try:
            total = json.loads(raw).get('spent_usd')
        except (ValueError, AttributeError):
            total = None
        if isinstance(total, bool) or not isinstance(total, (int, float)) or total < 0:
            raise ValueError(f'{self.path} holds no spent_usd total')
        return float(total)

    def _write(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=f'.{self.path.name}.', suffix='.tmp')
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump({'spent_usd': self.total, 'cap_usd': self.cap, 'model': self.model}, f)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, self.path)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise

    def add(self, usd: float) -> None:
        """Add ``usd`` to the total and write it."""
        if not usd:
            return
        with self._lock:
            was = self.total
            self.total += usd
            self._write()
            crossed = was < self.cap <= self.total
        if crossed:
            print(f'Spend cap reached: ${self.total:.2f} of ${self.cap:.2f} counted. New turns are refused.')

    def charge(self, usage: Optional[Dict[str, Any]]) -> None:
        """Add one call's cost, from its counts as `agent.usage_of` gives
        them (``sent``, ``received``, and ``cache_read`` and ``cache_write``
        when the provider named them). A count that cannot be priced is
        logged and adds nothing: the model was priced at startup."""
        if not usage:
            return
        try:
            usd = call_cost(self.model, usage.get('sent') or 0, usage.get('received') or 0,
                            usage.get('cache_read') or 0, usage.get('cache_write') or 0)
        except Exception:  # noqa: BLE001 - a price is never a reason to fail the turn
            traceback.print_exc()
            return
        self.add(usd)

    def reached(self) -> bool:
        """Whether the total has reached the cap."""
        with self._lock:
            return self.total >= self.cap
