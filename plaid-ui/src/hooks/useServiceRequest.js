import { useState, useCallback, useRef } from 'react';
import { notifySuccess, notifyError, notifyInfo, notifyWarning } from '../lib/notify.js';
import { CHANGED_ELSEWHERE, humanizeError } from '../lib/errors.js';
import { showRunNotice } from '../lib/runNotice.js';
import { discoverServices as readServices } from '../lib/discoverServices.js';
import { attachRun } from '../lib/attachRun.js';
import { seeRun } from '../domain/runRecord.js';
import { uuidv4 } from '../../../plaid-client-js/src/ids.js';
import { t } from '../lib/i18n.js';

// What a stopped or failed run did to its document, as its version says. A
// moved version is not called the run's own writes: before the service takes
// the document's lock someone else may write, and a service of another
// author may not take it at all, so the page cannot tell whose the change is.
const changedLine = (changed) =>
  changed ? t('The document changed during the run.') : t('Nothing was written.');

// How long a version read may take before it is given up as unread. It is
// awaited before the request goes out and before a failed run lets go of the
// document, so a read that hangs must not hold up either (REV-G5-R2-1). It is
// not sent beside the request: a read that landed after the service's first
// write would make "Nothing was written." false.
const VERSION_READ_MS = 2000;

// The document's version on the server, or null when it cannot be read in
// time.
const readVersion = async (client, documentId) => {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), VERSION_READ_MS);
  });
  try {
    const read = Promise.resolve(client.documents.get(documentId)).then(
      (d) => (d?.version === undefined ? null : d.version),
      () => null,
    );
    return await Promise.race([read, late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

// What a failed request says, in one line. A service that is not running is
// named as the person knows it, never by its id (N2-SERVICES-4). A request
// still out (`pending`) is not called failed.
const failureWords = (error, copy) => {
  if (error?.pending) return copy.lostMessage;
  if (error?.notLive) {
    return copy.serviceName
      ? t('{name} is not running on this project.', { name: copy.serviceName })
      : t('The service is not running on this project.');
  }
  return humanizeError(error, copy.errorMessage);
};

// One service request, from discovery to result, with the progress contract
// every run in every app wears.
//
// The `client` comes in rather than out of a context: each app reaches its own
// (plaid-igt through a StrictMode-safe context, plaid-ud through its auth
// provider), and a package that picked one would only work in that app.
export const useServiceRequest = (client) => {
  const [availableServices, setAvailableServices] = useState([]);
  // The services last discovered, for the name of one a request names.
  const servicesSeen = useRef([]);
  servicesSeen.current = availableServices;
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  // null until the service says otherwise: "we don't know yet" is not 0%, and
  // a determinate bar pinned at 0 reads as a hang.
  const [progressPercent, setProgressPercent] = useState(null);
  const [progressMessage, setProgressMessage] = useState('');
  // The request in flight, so it can be cancelled or found again after a reload.
  const inFlight = useRef(null); // { projectId, requestId, stopAsked }
  // The discovery whose answer is still the one wanted, read at call time
  // rather than captured. It carries the project id because this hook outlives
  // a project: one route component serves every document in plaid-ud, so the
  // screen can be looking at project B while A's discovery is still out.
  const discovering = useRef(null); // { projectId }

  // Discover available services.
  //
  // A second call for the SAME project while one is out is the re-entrancy this
  // has always skipped. A call for a DIFFERENT project is not: it SUPERSEDES.
  // Skipping it dropped the new project's services and left the old project's
  // in the method lists, and the answer that did land was for a project nobody
  // was looking at any more.
  const discoverServices = useCallback(
    async (projectId) => {
      if (!projectId || discovering.current?.projectId === projectId) return;
      const call = { projectId };
      discovering.current = call;
      setIsDiscovering(true);

      let services;
      try {
        services = await readServices(client, projectId);
      } catch (error) {
        console.error('[ServiceDiscovery] Failed to discover services:', error);
        services = [];
      }
      // Superseded while it was out: the newer call owns the state and the
      // spinner, and these services belong to a project that has been left.
      if (discovering.current !== call) return services;
      discovering.current = null;
      setAvailableServices(services);
      setIsDiscovering(false);
      return services;
    },
    [client],
  );

  const applyProgress = useCallback((payload) => {
    const percent = payload?.percent;
    setProgressPercent(Number.isFinite(percent) ? percent : null);
    // Keep the last real message rather than blanking the line.
    if (payload?.message) setProgressMessage(payload.message);
  }, []);

  const begin = useCallback(() => {
    setIsProcessing(true);
    setProgressPercent(null);
    setProgressMessage(t('Starting the service…'));
  }, []);

  // A stopped request comes back as a normal result carrying `stopped: true`
  // (the service was asked and agreed), so it is neither a success to
  // celebrate nor an error to report. It needs its own title as well as its
  // own words: telling someone who has just pressed Stop that "Tokenization
  // Complete. Stopped." reads as a contradiction. `stoppedTitle` is the run's
  // plain name, the way the banner and the run record already name it.
  //
  // `changed` is what the run did to the document, read from its version
  // (`runName` below): false, true or null when it could not be read.
  const succeed = useCallback((result, copy, changed = null) => {
    const stopped = result?.stopped === true;
    setProgressPercent(stopped ? null : 100);
    setProgressMessage(stopped ? t('Stopped.') : t('Finished.'));
    if (stopped) {
      // A caller's own stop words are more exact than "Nothing was written."
      // ("No report was written."), so they stand while the document did not
      // change, and when its version could not be read (REV-G5-R2-2).
      const message =
        changed === true || (changed === false && !copy.ownStopWords)
          ? changedLine(changed)
          : copy.stoppedMessage;
      notifyInfo(message, copy.stoppedTitle || copy.successTitle);
      return;
    }
    // A service reports a per-item failure in its counts rather than by
    // failing the request, so a run where every item was skipped still comes
    // back a success. A caller that can read the counts passes `notice`, and
    // what it returns replaces the fixed copy, warning where a fixed
    // "Finished" would have congratulated an untouched document.
    // A `sticky` notice stays until dismissed: one that names what failed is
    // the only record of it once the toast is gone.
    const notice = copy.notice?.(result);
    if (notice) showRunNotice(notice);
    // Null from a caller that says the outcome of several requests itself.
    else if (copy.successMessage !== null) notifySuccess(copy.successMessage, copy.successTitle);
  }, []);

  // An error carrying `pending` means the client gave up waiting but the
  // REQUEST is still out there: the service goes on working and goes on
  // writing. Saying "it failed" would be false, and the caller must keep the
  // run record so a reload can rejoin it. A caller that keeps NO record (speech
  // detection) says so instead of promising a reload that finds nothing.
  const fail = useCallback((error, copy, changed = null) => {
    if (error?.pending) {
      setProgressMessage(t('Lost contact with the service.'));
      notifyWarning(copy.lostMessage, copy.stoppedTitle);
      return;
    }
    const said = failureWords(error, copy);
    // Nor does `requestGone` say it failed: the server restarted, or the run
    // ended while this page slept. A service may still be in its writes, so an
    // unchanged document is not called unwritten.
    if (error?.requestGone) {
      setProgressMessage(said);
      notifyWarning(changed ? `${said} ${changedLine(true)}` : said, copy.stoppedTitle);
      return;
    }
    // A run the server stopped because the document changed under it
    // (H3-10-4): no edit of the person's to redo, and maybe nothing written.
    if (said === t(CHANGED_ELSEWHERE)) {
      const conflict = t('Changed elsewhere during the run.');
      setProgressMessage(conflict);
      notifyError(
        copy.runName
          ? t('Changed elsewhere during the run. Run {name} again.', { name: copy.runName })
          : conflict,
        copy.errorTitle,
      );
      return;
    }
    setProgressMessage(said);
    // A run that never reached its service wrote nothing, and says so as it
    // is (`notLive`). Any other failure says what became of the document.
    if (changed === null || error?.notLive) {
      notifyError(said, copy.errorTitle);
      return;
    }
    const ended = /[.!?]$/.test(said) ? said : `${said}.`;
    notifyError(
      changed
        ? t('{error} The document changed during the run. Run {name} again to finish.', {
            error: ended,
            name: copy.runName,
          })
        : t('{error} Nothing was written.', { error: ended }),
      copy.errorTitle,
    );
  }, []);

  const cancelFlight = useCallback(
    async ({ projectId, requestId }) => {
      try {
        await client.messages.cancelServiceRequest(projectId, requestId);
        setProgressMessage(t('Stopping…'));
        return true;
      } catch (error) {
        // 409 once finished, 404 if it is not there, or not there yet
        // (`stopAsked`).
        console.warn('Could not cancel the service request:', error);
        return false;
      }
    },
    [client],
  );

  // Generic service request with progress tracking.
  //
  // The id is MINTED here rather than learned from the server's `accepted`
  // event, so `onRequestId` can write it down before the request is even
  // submitted — otherwise a reload in that window loses the run for good.
  // Progress comes from the request's own stream: the old project-wide
  // `messages.listen` also delivered other people's service progress into
  // whichever dialog happened to be open.
  const requestService = useCallback(
    async (projectId, documentId, serviceId, serviceParams, options = {}) => {
      if (!projectId || !documentId || !serviceId || isProcessing) return;

      const {
        successTitle,
        successMessage = t('Finished.'),
        errorTitle = t('Failed to run the service'),
        errorMessage = t('The service reported an error.'),
        // The run's plain name, for the one message that is neither a success
        // nor a failure. Whatever a stopped run had already written is kept, so
        // a run that writes nothing (speech detection) says something else.
        stoppedTitle,
        stoppedMessage = t('Stopped partway. Earlier results are in the document.'),
        // `(result) => {level, title, message}`, for a caller that can tell a
        // real success from a run that did nothing. See `succeed`.
        notice,
        // Said when the client gives up but the request has not: only true for
        // a run this page wrote down, which is what a reload looks for.
        lostMessage = t(
          'Lost contact with the service. It is still running. Reload to pick it back up.',
        ),
        timeout = 300000,
        onRequestId,
        // A service run is its own action, so the request carries no open
        // operation and the service's writes are a group of their own: the
        // client holds one open operation, and an edit still saving would
        // otherwise take the whole run in, under the edit's kind. A caller
        // that opened an operation FOR this run, to hold its own writes beside
        // the service's, says so.
        inOperation = false,
        // Each progress event as it lands, `{percent, message}`, for a caller
        // that shows it somewhere this hook's state does not reach: the write
        // lock's banner, which outlives the tab whose hook made the request.
        onProgress,
        // Read when the request settles: true says nothing out loud. For a
        // page that was left while its request was out: the app's shell says
        // how it went (useAwayRuns), or the document's page if it is open
        // again by then (useResumedRun).
        quiet,
        // The run's own name ("Parse"), given by a run on one document: a
        // stopped or failed run then reads the document's version before and
        // after, and says whether it changed rather than guessing (H2-9-5).
        runName,
        // Called once the server has taken the request (its `accepted` event,
        // sent before the request is pushed to the service's channel, so a
        // service that drops at that moment fails as a run, not as a launch),
        // or once a request whose answer was lost is rejoined: the run has
        // started. A request refused before then (the service is not running,
        // the server said no) never calls it.
        onAccepted,
      } = options;

      const requestId = uuidv4();
      const flight = { projectId, requestId, stopAsked: false };
      inFlight.current = flight;
      // A run that is written down can be asked for its answer here
      // (runRecord.js).
      const run = onRequestId ? seeRun(requestId) : null;
      onRequestId?.(requestId);

      // The document's version as the run starts, or null when it is not
      // asked for or cannot be read.
      let before = null;
      const changedSince = async () => {
        if (before === null) return null;
        const now = await readVersion(client, documentId);
        return now === null ? null : now !== before;
      };

      try {
        begin();
        if (runName) before = await readVersion(client, documentId);
        // A stop asked before the request went out: it does not go out.
        const unsent = flight.stopAsked;
        const result = unsent
          ? { stopped: true }
          : await client.messages.requestService(
              projectId,
              serviceId,
              serviceParams,
              timeout,
              onProgress
                ? (payload) => {
                    applyProgress(payload);
                    onProgress(payload);
                  }
                : applyProgress,
              undefined,
              {
                requestId,
                noOperation: !inOperation,
                onAccepted: (...accepted) => {
                  // One asked while it was going out, which the server could
                  // not know the request of, is asked now.
                  if (flight.stopAsked) cancelFlight(flight);
                  return onAccepted?.(...accepted);
                },
              },
            );
        run?.resolve(result);
        const stopped = result?.stopped === true;
        const changed = stopped && !quiet?.() ? !unsent && (await changedSince()) : null;
        // Asked last: the page may be left while the version is read.
        if (!quiet?.()) {
          succeed(
            result,
            {
              successMessage,
              successTitle,
              stoppedTitle,
              stoppedMessage,
              ownStopWords: options.stoppedMessage !== undefined,
              notice,
            },
            changed,
          );
        }
        return result;
      } catch (error) {
        console.error('Failed to request service:', error);
        const serviceName = servicesSeen.current.find(
          (s) => s.serviceId === serviceId,
        )?.serviceName;
        // The failure in words, for a caller that keeps quiet and says it
        // itself (a dialog whose run did not start).
        if (error && typeof error === 'object') {
          error.said = failureWords(error, { errorMessage, lostMessage, serviceName });
        }
        run?.reject(error);
        const changed = error?.pending || quiet?.() ? null : await changedSince();
        if (!quiet?.()) {
          fail(
            error,
            { errorMessage, errorTitle, stoppedTitle, lostMessage, serviceName, runName },
            changed,
          );
        }
        // Said out loud already (or kept quiet on purpose), so a caller's own
        // catch does not say it again.
        if (error && typeof error === 'object') error.reported = true;
        throw error;
      } finally {
        inFlight.current = null;
        setIsProcessing(false);
      }
    },
    [client, isProcessing, begin, succeed, fail, applyProgress, cancelFlight],
  );

  // Rejoin a request made earlier — by this page before a reload, or by this
  // user in another tab (attachRun).
  // A 404 means it is gone (unknown, or finished and collected), which is not
  // an error worth showing: the caller just forgets it.
  const attachToRequest = useCallback(
    async (projectId, requestId, { timeout, onProgress } = {}) => {
      inFlight.current = { projectId, requestId };
      try {
        begin();
        return await attachRun(client, projectId, requestId, {
          timeout,
          onProgress: (payload) => {
            applyProgress(payload);
            onProgress?.(payload);
          },
        });
      } finally {
        inFlight.current = null;
        setIsProcessing(false);
      }
    },
    [client, begin, applyProgress],
  );

  // Ask the service to stop. The request still ends with whatever the service
  // reports next, which arrives on the stream we are already awaiting, so the
  // caller's own finally-block is what tidies up.
  const cancelRequest = useCallback(async () => {
    const current = inFlight.current;
    if (!current) return false;
    current.stopAsked = true;
    return cancelFlight(current);
  }, [cancelFlight]);

  return {
    // Service discovery
    availableServices,
    isDiscovering,
    discoverServices,

    // Processing status
    isProcessing,
    progressPercent,
    progressMessage,

    // Actions
    requestService,
    attachToRequest,
    cancelRequest,

    // Computed flags. Discovery also returns previously-seen OFFLINE services
    // (for the Services settings tab); only online ones can take work.
    hasServices: availableServices.some((s) => s.online !== false),
  };
};
