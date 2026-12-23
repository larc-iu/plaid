import { useEffect, useRef } from 'react';
import { notifyWarning } from '../lib/notify.js';
import {
  claimRun,
  documentOpened,
  followInTab,
  holdRunPage,
  readRunRecord,
  runPageOpen,
} from '../domain/runRecord.js';
import { reloadAfterRun } from '../lib/runReload.js';
import { runEndWords, sayRunEnd } from '../lib/runEnd.jsx';
import { t } from '../lib/i18n.js';
import { useServiceRequest } from './useServiceRequest.js';

// Picks a service run back up after the page that started it went away.
//
// A request outlives its requester: the service keeps working, the server keeps
// its progress, and the result waits fifteen minutes. Without this, reloading
// the tab mid-run left the document editable while a service rewrote it, and
// the results appeared later with no explanation — the worst version of the
// thing the progress work was meant to prevent.
//
// Runs once per opened document. A record that names a request the server no
// longer knows (404: expired, or finished and collected) is simply forgotten,
// and so is a run that was over before this load of the page: it ended with
// the app closed, and is not announced late (Luke, 2026-12-23). The document
// is read again, so what it wrote shows. While the document is not open, the
// app's shell says how a run ends (useAwayRuns).
//
// The page that orders a run's steps may still be open in another tab. This
// page then follows the run, step by step, and leaves its end to that page to
// announce (`follow`).
//
// `notices` maps a task (the run record's `task`) to the app's notice
// function for it, the one the page that started the run passed as `notice`:
// it words the result's counts, so a rejoined run says what the run would
// have said on the page that started it (R18).
//
// `openId` is the document's id from before it has loaded, so the shell knows
// from the start that it is open.
// How often a followed run is looked at between its steps.
const FOLLOW_MS = 500;

export function useResumedRun(
  client,
  doc,
  acquireWriteLock,
  notices = {},
  openId = doc?.id ?? null,
) {
  const { attachToRequest, cancelRequest } = useServiceRequest(client);
  const documentId = doc?.id ?? null;
  // One attempt per document, even under StrictMode's double-invoke.
  const triedFor = useRef(null);
  // Whether a run was out as the document opened: one that ended while it
  // loaded may have written after it was read.
  const runAtOpen = useRef(null);
  if (runAtOpen.current === null) runAtOpen.current = !!readRunRecord(openId);

  useEffect(() => (openId ? documentOpened(openId) : undefined), [openId]);

  useEffect(() => {
    if (!documentId || triedFor.current === documentId) return;
    triedFor.current = documentId;

    const readAgain = async () => {
      const lock = acquireWriteLock(t('A service'), { shown: false });
      await reloadAfterRun(() => doc._reload());
      lock?.release();
    };

    if (!readRunRecord(documentId)) {
      if (runAtOpen.current) readAgain();
      return;
    }
    runPageOpen(documentId).then((open) => {
      if (open) return follow();
      const record = readRunRecord(documentId);
      return record ? rejoin(record, true) : readAgain();
    });

    // Until the page that orders the run is done with it, or is closed.
    const follow = async () => {
      const first = readRunRecord(documentId);
      let left = false;
      let stopAsked = false;
      const lock = acquireWriteLock(first?.label || t('A service'), {
        onCancel: () => {
          stopAsked = true;
          return cancelRequest();
        },
        onLeave: () => {
          left = true;
        },
        startedAt: first?.startedAt,
      });
      if (!lock) return;
      let seen = null; // the last step's request joined
      while (!left && (await runPageOpen(documentId))) {
        const record = readRunRecord(documentId);
        if (record?.requestId && record.requestId !== seen) {
          seen = record.requestId;
          const step = attachToRequest(record.projectId, seen, { onProgress: lock.onProgress });
          // Stop was pressed between two steps.
          if (stopAsked) cancelRequest();
          await step.catch(() => {}); // the other page says how it went
        } else {
          await new Promise((resolve) => setTimeout(resolve, FOLLOW_MS));
        }
      }
      if (left) return;
      const record = readRunRecord(documentId);
      if (!record) await reloadAfterRun(() => doc._reload());
      lock.release();
      // Closed with the run unfinished: this page takes it from there.
      if (record) rejoin(record);
    };

    // `atOpen` is a record found as the document opened, not one this page
    // has followed.
    const rejoin = (record, atOpen = false) => {
      const { requestId } = record;
      // Nothing to rejoin: the run stopped in this browser, and only what did
      // not run is left to say.
      if (!requestId) {
        if (claimRun(documentId, null) && !atOpen) {
          const said = runEndWords(record, {}, notices);
          if (said) sayRunEnd(said);
        }
        return;
      }
      followInTab(documentId);

      // The record's start, so the banner's clock counts the whole run and not
      // just the time since the reload. What it knows is one step, the one in
      // flight, with its percent and message as the request reports them.
      let left = false;
      let releasePage = null;
      const lock = acquireWriteLock(record.label || t('A service'), {
        onCancel: cancelRequest,
        // Left again: the shell says how it went, or the page that comes back.
        onLeave: () => {
          left = true;
          releasePage?.();
        },
        startedAt: record.startedAt,
      });
      if (!lock) return; // something already holds it; this page did not reload
      releasePage = holdRunPage(documentId);
      lock.report({ message: t('Rejoining…') });

      let stillOut = false; // the request survived our giving up on it
      let over = false; // it had ended before this page knew of it
      // How it went, said once, after the document shows what it wrote.
      const end = async (outcome) => {
        lock.report({ percent: null, message: t('Loading results…') });
        if (!left) await reloadAfterRun(() => doc._reload());
        if (left) return;
        const said = over ? null : runEndWords(record, outcome, notices);
        if (claimRun(documentId, requestId) && said) sayRunEnd(said);
      };
      (async () => {
        try {
          let outcome;
          try {
            const result = await attachToRequest(record.projectId, requestId, {
              onProgress: lock.onProgress,
              onEnded: () => {
                over = true;
              },
            });
            outcome = { result };
          } catch (error) {
            if (left) return;
            if (error?.status === 404) {
              // Gone: it expired, or the server restarted. Read again, so
              // anything it wrote is on screen. What it came to is lost.
              over = true;
              outcome = {};
            } else if (error?.pending) {
              // Still out there: we stopped waiting, it did not stop working. Keep
              // the record so the next reload rejoins it again. (attachToRequest
              // does not toast, unlike a submitted request, so this says it.)
              stillOut = true;
              notifyWarning(
                t('Lost contact with the service. It is still running. Reload to pick it back up.'),
                record.label,
              );
              return;
            } else if (Number.isFinite(error?.status) && !error.said) {
              // A refusal of the rejoin itself carries its status. The service's
              // own error, kept by the server for whoever comes back, does not.
              console.error('Could not rejoin the service request:', error);
              notifyWarning(t('Failed to rejoin the run.'), record.label);
              return;
            } else outcome = { error };
          }
          await end(outcome);
        } finally {
          if (!stillOut && !left) claimRun(documentId, requestId);
          releasePage();
          lock.release();
          // A run of several requests went on to its next (one per channel).
          const next = stillOut || left ? null : readRunRecord(documentId);
          if (next?.requestId && next.requestId !== requestId) rejoin(next);
        }
      })();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId]);
}
