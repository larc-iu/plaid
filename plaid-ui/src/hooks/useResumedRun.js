import { useEffect, useRef } from 'react';
import { notifySuccess, notifyWarning, notifyInfo, notifyError } from '../lib/notify.js';
import { humanizeError } from '../lib/errors.js';
import { showRunNotice } from '../lib/runNotice.js';
import { clearRunRecord, readRunRecord, runPageOpen } from '../domain/runRecord.js';
import { reloadAfterRun } from '../lib/runReload.js';
import { listOf, t } from '../lib/i18n.js';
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
// longer knows (404: expired, or finished and collected) is simply forgotten.
//
// The page that orders a run's steps may still be open in another tab. This
// page then follows the run, step by step, and leaves its end to that page to
// announce (`follow`).
//
// `notices` maps a task (the run record's `task`) to the app's notice
// function for it, the one the page that started the run passed as `notice`:
// it words the result's counts, so a rejoined run says what the run would
// have said on the page that started it (R18).
// How often a followed run is looked at between its steps.
const FOLLOW_MS = 500;

export function useResumedRun(client, doc, acquireWriteLock, notices = {}) {
  const { attachToRequest, cancelRequest } = useServiceRequest(client);
  const documentId = doc?.id ?? null;
  // One attempt per document, even under StrictMode's double-invoke.
  const triedFor = useRef(null);

  useEffect(() => {
    if (!documentId || triedFor.current === documentId) return;
    triedFor.current = documentId;

    if (!readRunRecord(documentId)) return;
    runPageOpen(documentId).then((open) => (open ? follow() : rejoin(readRunRecord(documentId))));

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

    const rejoin = (record) => {
      if (!record) return;
      // Auto-analyze's steps are ordered in the browser, so the page that went
      // away took the steps after this one with it: whatever this step came to,
      // they did not run.
      const notRun = Array.isArray(record.stepsAfter) ? record.stepsAfter : [];
      const after = notRun.length ? t('{steps} did not run.', { steps: listOf(notRun) }) : '';
      // Nothing to rejoin: the run stopped in this browser, and only what did
      // not run is left to say.
      if (!record.requestId) {
        if (after) notifyWarning(after, record.label);
        clearRunRecord(documentId);
        return;
      }

      // The record's start, so the banner's clock counts the whole run and not
      // just the time since the reload. What it knows is one step, the one in
      // flight, with its percent and message as the request reports them.
      let left = false;
      const lock = acquireWriteLock(record.label || t('A service'), {
        onCancel: cancelRequest,
        // Left again: the page that comes back rejoins it and says how it went.
        onLeave: () => {
          left = true;
        },
        startedAt: record.startedAt,
      });
      if (!lock) return; // something already holds it; this page did not reload
      lock.report({ message: t('Rejoining…') });

      let stillOut = false; // the request survived our giving up on it
      let answered = false; // the request's own answer came, so a throw is ours
      (async () => {
        try {
          const result = await attachToRequest(record.projectId, record.requestId, {
            onProgress: lock.onProgress,
          });
          answered = true;
          lock.report({ percent: null, message: t('Loading results…') });
          await reloadAfterRun(() => doc._reload());
          if (left) return;
          if (result?.stopped === true) {
            // Someone stopped it — from this page's banner, or another of their
            // tabs. Not a finish, and not a failure.
            notifyInfo(t('Stopped partway. Earlier results are in the document.'), record.label);
          } else {
            // The app's words for the counts, as the page that started the run
            // would have shown them (useServiceRequest's `succeed`): a run that
            // failed every item still comes back a success, and only the counts
            // say so. A task the app words nothing for is said to have finished.
            const notice = record.task ? notices?.[record.task]?.(result) : null;
            if (after) {
              // The step's own words come first, then the steps that did not run.
              notifyWarning(
                notice?.message
                  ? `${notice.message} ${after}`
                  : t('The step that was running finished. {after}', { after }),
                record.label,
                ...(notice?.sticky ? [{ duration: Infinity }] : []),
              );
            } else if (notice) showRunNotice(notice);
            else notifySuccess(t('{name} finished.', { name: record.label }), record.label);
          }
        } catch (error) {
          if (left) return;
          if (error?.status === 404) {
            // Gone: it expired, or it finished and its result was collected by
            // the page that made it. Reload so anything it wrote is on screen.
            // What it came to is lost with it, but not which steps did not run.
            await reloadAfterRun(() => doc._reload());
            if (after) notifyWarning(after, record.label);
          } else if (error?.pending) {
            // Still out there: we stopped waiting, it did not stop working. Keep
            // the record so the next reload rejoins it again. (attachToRequest
            // does not toast, unlike a submitted request, so this says it.)
            stillOut = true;
            notifyWarning(
              t('Lost contact with the service. It is still running. Reload to pick it back up.'),
              record.label,
            );
          } else if (!answered && !Number.isFinite(error?.status)) {
            // The service's own error, kept by the server for the page that
            // comes back: a refusal of the rejoin itself carries its status.
            // Said as the page that started it would have said it.
            await reloadAfterRun(() => doc._reload());
            const said = humanizeError(error, t('The service reported an error.'));
            const stop = /[.!?]$/.test(said) ? '' : '.';
            notifyError(
              [
                t('{name} failed: {error}', {
                  name: record.step || record.label,
                  error: `${said}${stop}`,
                }),
                after,
              ]
                .filter(Boolean)
                .join(' '),
              record.label,
            );
          } else {
            console.error('Could not rejoin the service request:', error);
            notifyWarning(t('Failed to rejoin the run.'), record.label);
          }
        } finally {
          if (!stillOut && !left) clearRunRecord(documentId);
          lock.release();
        }
      })();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId]);
}
