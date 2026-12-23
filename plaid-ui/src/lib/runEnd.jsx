import { appRoutes } from './uiConfig.js';
import { humanizeError } from './errors.js';
import { listOf, t, tm } from './i18n.js';
import { dismissToast, notifyError, notifyInfo, notifySuccess, notifyWarning } from './notify.js';

// How a run ended, said by a page other than the one that started it: the
// document's page that rejoined it (useResumedRun), and the app's shell when
// its document is not open (useAwayRuns). The same words in both.

const SAY = {
  success: (...said) => notifySuccess(...said),
  info: (...said) => notifyInfo(...said),
  warning: (...said) => notifyWarning(...said),
  error: (...said) => notifyError(...said),
};

// A message that carries a link stays long enough to follow it.
const LINKED_MS = 15000;

/** The steps of a run ordered in the browser that did not run, or ''. */
const stepsNotRun = (record) =>
  record.stepsAfter?.length ? t('{steps} did not run.', { steps: listOf(record.stepsAfter) }) : '';

/**
 * What a run came to, `{level, title, message, sticky?}`, or null when there
 * is nothing to say. `outcome` is `{result}`, `{error}` (the service's own
 * error, or a 404 where the server no longer has the request) or `{}` for a
 * run that ended between two steps. `notices` maps the
 * run's task to the app's words for its counts, the ones the page that
 * started it passes as `notice` (R18).
 */
export function runEndWords(record, outcome, notices) {
  const said = wordsOf(record, outcome, notices);
  if (!record.part || !said?.message) return said;
  return { ...said, message: t('{name}: {message}', { name: record.part, message: said.message }) };
}

function wordsOf(record, { result, error }, notices) {
  const title = record.label;
  const after = stepsNotRun(record);
  // Nothing is known of how it went but which steps did not follow it.
  if (!record.requestId || (error?.status === 404 && !error.said)) {
    return after ? { level: 'warning', title, message: after } : null;
  }
  if (error) {
    // `said` is the request hook's words, where the request was made here.
    const said = error.said ?? humanizeError(error, t('The service reported an error.'));
    // The server forgot the request as it was waited on. The run may have
    // finished, so it is not said to have failed.
    if (error.requestGone) {
      return { level: 'warning', title, message: after ? `${said} ${after}` : said };
    }
    const failed = t('{name} failed: {error}', {
      name: record.step || record.label,
      error: /[.!?]$/.test(said) ? said : `${said}.`,
    });
    return { level: 'error', title, message: after ? `${failed} ${after}` : failed };
  }
  // Someone stopped it. Not a finish, and not a failure. Whether it wrote
  // anything first is not known here.
  if (result?.stopped === true) return { level: 'info', title, message: t('Stopped.') };
  // A run that failed every item still comes back a success, and only the
  // counts say so. A task the app words nothing for is said to have finished.
  const notice = record.task ? notices?.[record.task]?.(result) : null;
  if (after) {
    // The step's own words come first, then the steps that did not run.
    const message = notice?.message
      ? `${notice.message} ${after}`
      : t('The step that was running finished. {after}', { after });
    return { level: 'warning', title, message, sticky: notice?.sticky };
  }
  if (notice) {
    const level = notice.level === 'success' ? 'success' : 'warning';
    const { title: named, message, sticky } = notice;
    return { level, title: named || undefined, message: message || undefined, sticky };
  }
  return { level: 'success', title, message: t('{name} finished.', { name: record.label }) };
}

/**
 * Have a document say its refusals as `sayRunEnd` does, for a built-in run
 * that goes on once its page was left.
 */
export const refuseElsewhere = (doc, place) => {
  doc.onError = (message, error, title) =>
    sayRunEnd(
      { level: 'error', title, message: error ? humanizeError(error, message) : message },
      place,
    );
};

/** A document as `sayRunEnd` names it. `id` is the toast's. */
export const documentPlace = (projectId, documentId, name, id = `run-${documentId}`) => ({
  id,
  href: `#${appRoutes().document(projectId, documentId)}`,
  name: name || t('Open document'),
});

/**
 * Say it. `place` (documentPlace) is given on any page but the document's own,
 * and the message then names the document and links to it.
 */
export function sayRunEnd({ level, title, message, sticky }, place = null) {
  const options = {
    ...(sticky ? { duration: Infinity } : {}),
    ...(place
      ? {
          id: place.id,
          duration: sticky ? Infinity : LINKED_MS,
          // The message is the title where there is no other.
          description: (
            <>
              {title && message ? <span className="block">{tm(message)}</span> : null}
              <a
                href={place.href}
                className="font-medium underline underline-offset-2"
                onClick={() => dismissToast(place.id)}
              >
                {place.name}
              </a>
            </>
          ),
        }
      : {}),
  };
  SAY[level](message, title, ...(Object.keys(options).length ? [options] : []));
}
