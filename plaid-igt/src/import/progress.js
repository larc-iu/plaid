// Progress reporting shared by the importers (flex, native, cldf).
//
// Each engine walks a list of documents and, inside each, a fixed sequence of
// steps. Both numbers have to reach the UI or the bar cannot move: the engines
// used to emit the document index only on the "Starting" event and omit it
// from every step after, so the counter snapped back to 1/N on the next step
// and the bar with it.
//
// A step is a message marked with msg() where the engine names it, kept in
// English so it can be found in the engine's step list, and translated here
// where it is shown.

import { t } from '@ui/lib/i18n.js';

/**
 * An `onProgress` emitter bound to one document.
 *
 * `steps` is that engine's ordered step list, used to report how far through
 * the document we are. Without it a long single document leaves the bar
 * parked, which looks identical to being stuck.
 */
export function documentProgress({ onProgress, doc, index, total, steps = [] }) {
  return (step) => {
    const at = steps.indexOf(step);
    // Steps are reported as they BEGIN, so the first one is 0 progress. A step
    // the list does not know about does not move the bar backwards.
    const within = at < 0 || steps.length === 0 ? 0 : at / steps.length;
    onProgress?.({ phase: 'document', doc, step, index, total, within });
  };
}

/**
 * How far through the document phase a progress event is, 0..1. `index` is the
 * document being worked on, `within` how far into it, so the bar advances
 * across documents AND inside a single long one.
 */
export function documentFraction(progress, fallbackTotal) {
  const total = progress?.total ?? fallbackTotal ?? 0;
  if (!total) return 0;
  const done = (progress?.index ?? 0) + (progress?.within ?? 0);
  return Math.max(0, Math.min(done / total, 1));
}

/** "Name: step (3/78)" for the progress line. */
export function documentLabel(progress, fallbackTotal) {
  const total = progress?.total ?? fallbackTotal ?? 0;
  const n = (progress?.index ?? 0) + 1;
  const doc = progress?.doc ?? '';
  const step = progress?.step ? t(progress.step) : '';
  if (step && total) return t('{doc}: {step} ({n}/{total})', { doc, step, n, total });
  if (step) return t('{doc}: {step}', { doc, step });
  if (total) return t('{doc} ({n}/{total})', { doc, n, total });
  return doc;
}

/**
 * The archive import's `onProgress`, as its bar shows it: the vocabularies
 * from 15 to 30, the documents from 30 to 100 (setup takes the first 15).
 * The archive import and Copy project both show it.
 */
export const nativeImportProgress = (setProgress, totalDocs) => (p) => {
  if (p.phase === 'vocabulary') {
    setProgress({
      label: t('Importing vocabulary "{name}" ({done}/{total})', {
        name: p.name,
        done: p.done,
        total: p.total,
      }),
      pct: 15 + (p.total ? (p.done / p.total) * 15 : 15),
    });
  } else if (p.phase === 'document') {
    setProgress({
      label: documentLabel(p, totalDocs),
      pct: 30 + documentFraction(p, totalDocs) * 70,
    });
  }
};
