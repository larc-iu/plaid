import { useEffect, useRef } from 'react';
import {
  claimRun,
  documentsFollowed,
  isDocumentOpen,
  onRunsChanged,
  readRunRecord,
  runAnswer,
  runPageOpen,
} from '../domain/runRecord.js';
import { attachRun } from '../lib/attachRun.js';
import { documentPlace, runEndWords, sayRunEnd } from '../lib/runEnd.jsx';
import { t } from '../lib/i18n.js';

// Says how a run ended when its document is not open: on whatever page of the
// app the tab shows then, once, with a link to the document (Luke,
// 2026-12-23). The app's shell calls it, which every page is inside of.
//
// It follows the runs this tab started or rejoined (runRecord.js), also after
// a reload, by the request still open in this page or else by rejoining it. A
// document that is open, here or in another tab, says it itself. A run that
// was over before the page loaded is not announced.
//
// `notices` is the app's words for a run's counts by its task, the same map
// its document screen takes as `runNotices`.
export function useAwayRuns(client, notices) {
  const words = useRef(notices);
  words.current = notices;

  useEffect(() => {
    if (!client) return undefined;
    let stopped = false;
    const watching = new Set(); // request ids

    const say = async (documentId, record, said) => {
      if (!said) return;
      let name = null;
      try {
        name = (await client.documents.get(documentId)).name;
      } catch (error) {
        // Deleted, or closed to this person: nothing to link to.
        if (error?.status === 403 || error?.status === 404) return;
      }
      if (stopped) return;
      sayRunEnd(
        said,
        documentPlace(record.projectId, documentId, name, `run-${record.requestId ?? documentId}`),
      );
    };

    const watch = async (documentId, atLoad) => {
      const record = readRunRecord(documentId);
      if (!record) return;
      const { requestId } = record;
      // Ended between two steps, as its document was left. Found as the page
      // loads, it ended with the page before.
      if (!requestId) {
        if (atLoad && (await runPageOpen(documentId))) return;
        if (claimRun(documentId, null) && !atLoad) {
          await say(documentId, record, runEndWords(record, {}, words.current));
        }
        return;
      }
      if (watching.has(requestId)) return;
      watching.add(requestId);
      let over = false;
      let outcome;
      try {
        const answer =
          runAnswer(requestId) ??
          attachRun(client, record.projectId, requestId, { onEnded: () => (over = true) });
        outcome = { result: await answer };
      } catch (error) {
        outcome = { error };
      }
      const elsewhere = await runPageOpen(documentId);
      if (stopped) return;
      if (elsewhere || isDocumentOpen(documentId)) {
        // That page says it. Left before it has, it is looked at again.
        watching.delete(requestId);
        return;
      }
      const { error } = outcome;
      if (error?.pending) {
        // Still out there. The record stays, for the document to rejoin, or
        // this once the document is left again.
        watching.delete(requestId);
        await say(documentId, record, {
          level: 'warning',
          title: record.label,
          message: t('Lost contact with the service. It is still running.'),
        });
        return;
      }
      // The server would not let it be rejoined: gone, or not this person's.
      // An error of the request itself comes with its words (`said`).
      const refused = Number.isFinite(error?.status) && !error.said;
      if (refused && error.status !== 403 && error.status !== 404) return;
      if (!claimRun(documentId, requestId) || over || refused) return;
      await say(documentId, record, runEndWords(record, outcome, words.current));
    };

    const look = (atLoad = false) => {
      for (const documentId of documentsFollowed()) {
        if (!isDocumentOpen(documentId)) watch(documentId, atLoad);
      }
    };
    look(true);
    const off = onRunsChanged(() => look());
    return () => {
      stopped = true;
      off();
    };
  }, [client]);
}
