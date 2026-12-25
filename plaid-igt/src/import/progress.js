// The progress of a planned import, as the import screens show it.

import { t } from '@ui/lib/i18n.js';

/**
 * A planned import's `onProgress` (runPlannedImport), as its bar shows it:
 * each request to 85, named by the document it saves (one request can take
 * a while, so the line says what it is waiting on), then each recording to
 * 100. The archive, FLEx and CLDF screens and Copy project show it, and the
 * import of ELAN files into a project, whose bar stands at `from` when the
 * requests begin. `unnamed` is what a request with no document says, its step
 * if none is given.
 */
export const plannedImportProgress =
  (setProgress, { from = 0, unnamed = null } = {}) =>
  (p) => {
    if (p.phase === 'ingest') {
      setProgress({
        label: p.doc
          ? t('{doc}: {step} ({n, number}/{total, number})', {
              doc: p.doc,
              step: t(p.step),
              n: p.part + 1,
              total: p.parts,
            })
          : (unnamed ?? t(p.step)),
        pct: from + (p.part / p.parts) * (85 - from),
      });
    } else if (p.phase === 'media') {
      const n = (p.index ?? 0) + 1;
      setProgress({
        label: t('{doc}: {step} ({n, number}/{total, number})', {
          doc: p.doc,
          step: t(p.step),
          n,
          total: p.total,
        }),
        pct: 85 + (n / p.total) * 15,
      });
    }
  };
