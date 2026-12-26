// The progress of a planned import, as the import screens show it.

import { t } from '@ui/lib/i18n.js';
import { formatBytes } from '../utils/formatBytes.js';

/**
 * A planned import's `onProgress` (runPlannedImport), as its bar shows it
 * (ImportPanels.jsx RunProgress): `{label, detail, pct, busy}`. The archive,
 * FLEx and CLDF screens, Copy project and the import of ELAN files show it.
 *
 * The documents fill the bar once, a request at a time, and the recordings
 * fill it once more, by the bytes read or sent, which `detail` says. `pct` is null
 * where nothing of it is done yet and how far it is cannot be known, never a
 * bar standing at 0, and `busy` marks a wait that tells nothing until it is
 * over (a request, a mix), whose bar pulses where it stands.
 */
export const plannedImportProgress = (setProgress) => (p) => {
  if (p.phase === 'finish') {
    setProgress({ label: t('Finishing import'), detail: null, pct: null, busy: true });
    return;
  }
  const ingest = p.phase === 'ingest';
  if (!ingest && p.phase !== 'media') return;
  const at = ingest ? p.part : p.index;
  const total = ingest ? p.parts : p.total;
  const { loaded = 0, total: size = null } = p.bytes ?? {};
  const moving = size > 0 && loaded < size;
  const done = at + (size > 0 ? Math.min(1, loaded / size) : 0);
  setProgress({
    label: p.doc
      ? t('{doc}: {step} ({n, number}/{total, number})', {
          doc: p.doc,
          step: t(p.step),
          n: at + 1,
          total,
        })
      : t(p.step),
    detail: moving
      ? t('{sent} of {total}', { sent: formatBytes(loaded), total: formatBytes(size) })
      : null,
    pct: moving || done > 0 ? (done / total) * 100 : null,
    busy: !moving,
  });
};
