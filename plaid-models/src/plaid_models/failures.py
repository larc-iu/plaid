"""Why a training failed, in the few words a run records and the status
publishes: a code the app words itself, or the last meaningful line of the
error, which it shows as it comes.

- ``out-of-memory``: the GPU ran out of memory (CUDA's own message, in the
  exception or in a training script's output).
- ``interrupted: ...``: the pass, or a training script, was stopped before
  the run ended (``INTERRUPTED``). A script killed by another signal, a
  crash, says its signal.
- ``error``: an error with no line to show (only progress bars printed).
- anything else: the error's last meaningful line, cleaned (:func:`clean`).
"""

import re
import signal
import traceback
from typing import Optional

#: A run's reason when the GPU ran out of memory.
OUT_OF_MEMORY = 'out-of-memory'
#: A run's reason when the pass or its training script was stopped.
INTERRUPTED = 'interrupted: the pass was stopped before this run ended'
#: A run's reason when it failed on an error with no line to show.
ERROR = 'error'
#: How long an error's line may be in the records and the status.
DETAIL_LENGTH = 300

# CUDA's and torch's own words for it, nothing looser.
_OOM = re.compile(r'CUDA out of memory|torch\.(?:cuda\.)?OutOfMemoryError')
#: The signals that stop a script on purpose (Ctrl+C, kill, a closed terminal).
_STOPPED = {signal.SIGINT, signal.SIGTERM, signal.SIGHUP}
_ANSI = re.compile(r'\x1b\[[0-9;?]*[A-Za-z]')
_CONTROL = re.compile(r'[\x00-\x1f\x7f-\x9f]')
# An absolute path: a slash that does not follow a word, a dot, a colon or
# another slash (so a URL or 3/4 is left alone), up to a space, quote,
# bracket, comma, semicolon or colon (so file.py:12 keeps its line).
_PATH = re.compile(r'(?<![\w.:/~])/[^\s\'"()\[\]<>,;:]*')
# A tqdm bar: "45%|####".
_BAR = re.compile(r'%\|')


class StepFailed(RuntimeError):
    """A training script that ended with an error: its exit code, and the
    end of what it printed, which says why."""

    def __init__(self, message: str, returncode: int, output_tail: str = ''):
        super().__init__(message)
        self.returncode = returncode
        self.output_tail = output_tail


def failure_reason(e: BaseException) -> str:
    """The reason a run that raised ``e`` records."""
    tail = getattr(e, 'output_tail', '') or ''
    text = ''.join(traceback.format_exception_only(type(e), e))
    if _OOM.search(text) or _OOM.search(tail):
        return OUT_OF_MEMORY
    returncode = getattr(e, 'returncode', None)
    if isinstance(returncode, int) and returncode < 0:
        # Killed by a signal: stopped by someone, or a crash or the kernel's
        # out-of-memory killer, which is no interruption. Its signal says which.
        if -returncode in _STOPPED:
            return INTERRUPTED
        try:
            name = signal.Signals(-returncode).name
        except ValueError:
            name = f'signal {-returncode}'
        return clean(f'{e} Killed by {name}.')
    if tail:
        line = last_line(tail)
    else:
        line = str(e) if isinstance(e, SystemExit) else last_line(text)
    return clean(line or '') or ERROR


def clean(line: str) -> str:
    """An error's line as every member of a project may read it: each
    absolute path cut to its last component, so that no home folder or
    server layout shows, control characters and escape codes removed, and
    at most ``DETAIL_LENGTH`` characters."""
    line = _CONTROL.sub('', _ANSI.sub('', line.replace('\t', ' ')))

    def last(m):
        parts = [p for p in m.group(0).split('/') if p]
        return parts[-1] if parts else m.group(0)

    return _PATH.sub(last, line).strip()[:DETAIL_LENGTH]


def last_line(text: str) -> Optional[str]:
    """The last meaningful line of what a script printed: the exception's
    line of its last traceback when it printed one (the first line after it
    that is not indented), otherwise its last line with text that is not a
    progress line (one redrawn with a carriage return, or a tqdm bar). None
    when nothing is left."""
    raw = [ln[:-1] if ln.endswith('\r') else ln for ln in text.split('\n')]
    lines = [_ANSI.sub('', ln.split('\r')[-1]).rstrip() for ln in raw]
    starts = [i for i, ln in enumerate(lines) if ln.startswith('Traceback (most recent call last)')]
    if starts:
        for ln in lines[starts[-1] + 1:]:
            if ln and not ln[0].isspace():
                return ln
    kept = [ln.strip() for r, ln in zip(raw, lines) if ln.strip() and '\r' not in r and not _BAR.search(ln)]
    return kept[-1] if kept else None
