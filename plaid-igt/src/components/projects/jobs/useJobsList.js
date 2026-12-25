import { useEffect, useState } from 'react';
import { JOB_POLL_MS, isJobActive } from '@ui/domain/jobs.js';

/**
 * A list of jobs, read again every JOB_POLL_MS while one of them is active,
 * so a job's row moves as its worker does, and every `idleMs` while none is
 * (null: no more). `read` answers `{ jobs, ... }`, and a new `read` starts
 * over. A read that fails once the list is there is tried again, quietly.
 *
 * `answer` is the last answer, null before the first. `error` is the first
 * read's failure, and `retry` reads again after it.
 */
export function useJobsList(read, { idleMs = null } = {}) {
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    let timer = null;
    let loaded = false;
    const poll = async () => {
      try {
        const next = await read();
        if (!live) return;
        loaded = true;
        setAnswer(next);
        setError(null);
        const wait = next.jobs.some(isJobActive) ? JOB_POLL_MS : idleMs;
        if (wait !== null) timer = setTimeout(poll, wait);
      } catch (err) {
        if (!live) return;
        if (loaded) timer = setTimeout(poll, JOB_POLL_MS);
        else setError(err);
      }
    };
    poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [read, idleMs, attempt]);

  return { answer, error, retry: () => setAttempt((n) => n + 1) };
}
