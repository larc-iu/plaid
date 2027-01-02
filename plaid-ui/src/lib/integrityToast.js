import { toast } from 'sonner';

import { appName } from './uiConfig.js';
import { msg, t } from './i18n.js';

// Saying that a loaded document did not come back the way it should have.
//
// Full detail to the console, grouped, plus ONE consolidated toast with a Copy
// details action that drops the lot onto the clipboard for a bug report.
// Findings are what the document's checks find wrong in it as stored
// (DocumentModel validateOnOpen), which nothing on open writes away.
//
// One toast id, so a document that reloads under a failing check replaces its
// own notice rather than stacking them. It never expires: a document with
// problems is a standing fact, not an event.

const TOAST_ID = 'plaid-integrity-findings';

// A message: the place that shows it calls t().
export const INTEGRITY_DESCRIPTION = msg(
  'This document has problems. Copy the details for a bug report.',
);

/**
 * The findings as one line each, machine-pasteable into a bug report. In
 * English whatever the interface's language: it is read by a developer.
 */
export const formatFindingsForClipboard = (findings, { documentId } = {}) => {
  const header = documentId
    ? `Document integrity findings (document ${documentId})` // i18n-ignore: bug report text for a developer
    : 'Document integrity findings'; // i18n-ignore: bug report text for a developer
  const lines = (findings || []).map(
    (f) => `[${f.severity}] ${f.code}: ${f.message} ${JSON.stringify(f.context || {})}`,
  );
  return [header, ...lines].join('\n');
};

export const reportIntegrityFindings = (findings, { documentId } = {}) => {
  if (!findings?.length) return;

  console.group(`[${appName()}] Document integrity findings (${findings.length})`);
  const say = { error: console.error, note: console.info };
  findings.forEach((f) => (say[f.severity] ?? console.warn)(`[${f.code}] ${f.message}`, f.context));
  console.groupEnd();
  // A note is no problem with the document: the console has it, and it goes
  // with the details of the problems there are.
  if (findings.every((f) => f.severity === 'note')) return;

  // The findings themselves are written for a developer ("3 orphan
  // morpheme(s)"), so the toast says one generic line and the findings go to
  // the console and to Copy details.
  const errors = findings.filter((f) => f.severity === 'error');
  const detail = formatFindingsForClipboard(findings, { documentId });

  const show = errors.length ? toast.error : toast.warning;
  show(t('Data integrity issue detected'), {
    id: TOAST_ID,
    description: t(INTEGRITY_DESCRIPTION),
    duration: Infinity,
    action: {
      label: t('Copy details'),
      onClick: () => navigator.clipboard?.writeText(detail).catch(() => {}),
    },
  });
};

/**
 * Drop the notice. It is sticky, so that it is not missed, but it is about ONE
 * document: a screen that leaves for another clears it rather than letting it
 * follow the reader around the app.
 */
export const dismissIntegrityFindings = () => {
  toast.dismiss(TOAST_ID);
};
