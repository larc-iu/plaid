import { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button } from '../ui/button.jsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog.jsx';
import { useNewVersion } from '../../hooks/useNewVersion.js';
import { hasUnsavedDraft } from '../../hooks/useUnsavedDraft.js';
import { anyDocumentHoldsUnsaved, anyWriteInFlight } from '../../hooks/useSavingGuard.js';
import { t } from '../../lib/i18n.js';

/** How long "Save first" hides the dialog before it comes back. */
export const SNOOZE_MS = 2 * 60 * 1000;
/** How often a waiting dialog looks again at what is still being sent. */
export const BUSY_POLL_MS = 1000;

// Text on screen that only the person can save: a draft registered with
// useUnsavedDraft (a form, a comment, a cell being typed in), or text the
// server refused that a document keeps until it is dismissed.
const anyDraft = () => !!hasUnsavedDraft() || anyDocumentHoldsUnsaved();

const keepOpen = (e) => e.preventDefault();

// Once the server serves another build than the page runs (useNewVersion), a
// dialog over the whole app that only Reload ends, so old code stops writing.
// Nothing closes it: no close button, and Esc and a click outside do nothing.
// The page behind is out of reach while it is open (Radix's modal: focus kept
// in the dialog, pointer events off and the rest hidden from assistive tech).
//
// Fixed rules, no more:
//  - While anything is on its way to the server (a document's writes, a run
//    holding a write lock, a project import), it waits, looking again every
//    second, and opens once all of it has landed.
//  - Opened while the person has typed something only they can save, it says
//    so and offers "Save first" beside Reload, which hides it for two minutes.
//    Then it comes back, by the same rules.
//  - Reload is the page's own reload, so whatever is still unsaved gets the
//    browser's own question first.
//
// It opens with focus on itself rather than on Reload, so a key pressed in a
// cell as it appears does not reload the page. Tab reaches the buttons.
export function NewVersionDialog({
  pageBuild,
  readBuild,
  period,
  busy = anyWriteInFlight,
  drafted = anyDraft,
  reload = () => window.location.reload(),
}) {
  const isNew = useNewVersion({ pageBuild, readBuild, period });
  // null while closed, else which sentence it opened with.
  const [open, setOpen] = useState(null);
  const [snoozed, setSnoozed] = useState(false);

  useEffect(() => {
    if (!isNew || open || snoozed) return undefined;
    const tryOpen = () => {
      if (busy()) return false;
      setOpen(drafted() ? 'draft' : 'plain');
      return true;
    };
    if (tryOpen()) return undefined;
    const timer = setInterval(() => {
      if (tryOpen()) clearInterval(timer);
    }, BUSY_POLL_MS);
    return () => clearInterval(timer);
  }, [isNew, open, snoozed, busy, drafted]);

  useEffect(() => {
    if (!snoozed) return undefined;
    const timer = setTimeout(() => setSnoozed(false), SNOOZE_MS);
    return () => clearTimeout(timer);
  }, [snoozed]);

  const saveFirst = () => {
    setOpen(null);
    setSnoozed(true);
  };

  return (
    <Dialog open={!!open}>
      {open && (
        <DialogContent
          className="max-w-md outline-none"
          showClose={false}
          onEscapeKeyDown={keepOpen}
          onInteractOutside={keepOpen}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            e.currentTarget.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('Plaid was updated')}</DialogTitle>
            <DialogDescription>
              {open === 'draft'
                ? t('Save what you have typed, then reload.')
                : t('Reload to keep working.')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            {open === 'draft' && (
              <Button type="button" variant="outline" onClick={saveFirst}>
                {t('Save first')}
              </Button>
            )}
            <Button type="button" onClick={reload}>
              <RotateCcw className="h-4 w-4" /> {t('Reload')}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
