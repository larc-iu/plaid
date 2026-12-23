// Reading a job's rows of work (`jobs.piecesPage`), for its page's work list
// (JobActivity) and its plan.
import { useEffect, useMemo, useRef, useState } from 'react';
import { JOB_POLL_MS } from '@ui/domain/jobs.js';

// The most rows one read of the route answers (core's page cap).
export const PIECES_MAX = 1000;

// The page of the address's `?page=`, 0-based, as usePagedList reads it.
export const pageOfParam = (raw) => {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n - 1 : 0;
};

// The job's rows of work, read with each read of the job: `{page, rows,
// plan, limit}`, `page` the route's answer (null until the first), `rows` its
// rows with the plan's taken out, `plan` the plan once found, `limit` the
// limit `page` was read at (a running job's read is short of every row).
export const useJobPieces = (client, jobId, readAt, limit, enabled = true) => {
  const [read, setRead] = useState({ page: null, limit: null });
  const page = read.page;
  const [plan, setPlan] = useState(null);
  // The job whose plan row was found, or looked for past the first page.
  const planFor = useRef(null);
  // Counts the reads that failed: each is made again.
  const [failed, setFailed] = useState(0);
  const showing = useRef(jobId);
  useEffect(() => {
    showing.current = jobId;
    setRead({ page: null, limit: null });
    setPlan(null);
    planFor.current = null;
  }, [jobId]);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    let timer = null;
    const planOf = (entries) => (entries || []).find((r) => r.piece?.plan)?.piece.plan ?? null;
    client.jobs
      .piecesPage(jobId, { limit })
      .then(async (next) => {
        if (!live) return;
        setRead({ page: next, limit });
        if (planFor.current === jobId) return;
        let found = planOf(next?.entries);
        if (!found && next?.nextCursor) {
          found = planOf((await client.jobs.piecesPage(jobId, { limit: PIECES_MAX }))?.entries);
          // Answered for this job, also where a newer read has begun since.
          if (showing.current !== jobId) return;
          planFor.current = jobId;
        }
        if (found) {
          planFor.current = jobId;
          setPlan(found);
        }
      })
      // A read that fails keeps what the list shows, and is made again: an
      // ended job is not read again, so nothing else would ask.
      .catch(() => {
        if (live) timer = setTimeout(() => setFailed((n) => n + 1), JOB_POLL_MS);
      });
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, jobId, limit, readAt, enabled, failed]);
  const rows = useMemo(() => (page?.entries || []).filter((r) => !r.piece.plan), [page]);
  return { page, rows, plan, limit: read.limit };
};
