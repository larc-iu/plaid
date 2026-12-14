import { useCallback, useEffect, useRef, useState } from 'react';
import { NO_TRAININGS, readTrainings } from '@/domain/trainedModels';

// While a training of the project waits or runs, the control service and the
// project are read again this often.
const POLL_MS = 10000;
// After the list changes, this many more reads, so that the status a pass
// publishes just after a training ends reaches the page.
const SETTLE_READS = 2;

// A list's identity: which runs, in which state.
const signature = (t) => t.list.map((e) => `${e.runId}:${e.state}`).join(',');

/**
 * The project's trainings waiting or under way, as the control service says
 * (`readTrainings`), `loaded` once it first answered, and `refresh()`. Asked once the service is known to run,
 * when the page comes back into view, and every `POLL_MS` while the page is in
 * view and something waits or runs. When the list changes the project is
 * read again (`onProjectUpdate`), so a training that ended shows its result.
 * Nothing polls while nothing waits or runs.
 */
export const useTrainings = (server, onProjectUpdate) => {
  const [trainings, setTrainings] = useState(NO_TRAININGS);
  // Whether the service answered once.
  const [loaded, setLoaded] = useState(false);
  const [settle, setSettle] = useState(0);
  const last = useRef(null);
  const update = useRef(onProjectUpdate);
  update.current = onProjectUpdate;
  const { live, request } = server;

  const refresh = useCallback(async () => {
    let answer;
    try {
      answer = readTrainings(await request({ action: 'trainings' }));
    } catch {
      // Not running, the tab says so. Any other failure keeps what it had.
      setLoaded(true);
      return;
    }
    const sig = signature(answer);
    if (last.current !== null && last.current !== sig) {
      setSettle(SETTLE_READS);
      update.current?.();
    }
    last.current = sig;
    setTrainings(answer);
    setLoaded(true);
  }, [request]);

  useEffect(() => {
    if (live !== true) return undefined;
    refresh();
    const back = () => {
      if (document.visibilityState !== 'hidden') refresh();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [live, refresh]);

  const active = live === true && (trainings.list.length > 0 || settle > 0);
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => {
      // Nobody is looking: a training can run for hours.
      if (document.hidden) return;
      refresh();
      update.current?.();
      setSettle((n) => Math.max(0, n - 1));
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [active, refresh]);

  return { ...trainings, loaded, refresh };
};
