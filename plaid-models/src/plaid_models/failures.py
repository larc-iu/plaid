"""Why a training failed, in the few words a run records and the status
publishes: a code the app words itself, or the last meaningful line of the
error, which it shows as it comes.

- ``out-of-memory``: the GPU ran out of memory (CUDA's own message, in the
  exception or in a training script's output).
- ``interrupted: ...``: the pass, or a training script, was stopped before
  the run ended (``INTERRUPTED``). A script killed by another signal, a
  crash, says its signal.
- anything else: the error's last meaningful line, trimmed.
"""

import re
import signal
import traceback
from typing import Optional

#: A run's reason when the GPU ran out of memory.
OUT_OF_MEMORY = 'out-of-memory'
#: A run's reason when the pass or its training script was stopped.
INTERRUPTED = 'interrupted: the pass was stopped before this run ended'
#: How long an error's line may be in the records and the status.
DETAIL_LENGTH = 300

# CUDA's and torch's words for it: "CUDA out of memory", "CUDA error: out of
# memory", torch.cuda.OutOfMemoryError, and cuDNN/cuBLAS failing to allocate.
_OOM = re.compile(r'CUDA out of memory|CUDA error: out of memory|OutOfMemoryError'
                  r'|CUBLAS_STATUS_ALLOC_FAILED|CUDNN_STATUS_ALLOC_FAILED|CUDNN_STATUS_NOT_ENOUGH_WORKSPACE')
#: The signals that stop a script on purpose (Ctrl+C, kill, a closed terminal).
_STOPPED = {signal.SIGINT, signal.SIGTERM, signal.SIGHUP}
_ANSI = re.compile(r'\x1b\[[0-9;?]*[A-Za-z]')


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
        return f'{e} Killed by {name}.'[:DETAIL_LENGTH]
    line = last_line(tail) if tail else None
    if not line:
        line = str(e) if isinstance(e, SystemExit) else last_line(text)
    return (line or type(e).__name__)[:DETAIL_LENGTH]


def last_line(text: str) -> Optional[str]:
    """The last meaningful line of what a script printed: the exception's
    line of its last traceback when it printed one (the first line after it
    that is not indented), otherwise its last line with text. A progress bar
    redrawn with a carriage return counts by its last drawing."""
    lines = [_ANSI.sub('', ln.split('\r')[-1]).rstrip() for ln in text.split('\n')]
    starts = [i for i, ln in enumerate(lines) if ln.startswith('Traceback (most recent call last)')]
    if starts:
        for ln in lines[starts[-1] + 1:]:
            if ln and not ln[0].isspace():
                return ln
    lines = [ln.strip() for ln in lines if ln.strip()]
    return lines[-1] if lines else None
