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
import { reloadHeld } from '../../lib/holdReload.js';
import { PAGE_BUILD } from '../../lib/build.js';
import { t } from '../../lib/i18n.js';

/** How long "Not yet" hides the dialog before it comes back. */
export const SNOOZE_MS = 2 * 60 * 1000;
/** How often a waiting dialog looks again at what is still being sent. */
export const BUSY_POLL_MS = 1000;

// Text on screen that only the person can save: a draft registered with
// useUnsavedDraft (a form, a comment, a cell being typed in), or text the
// server refused that a document keeps until it is dismissed.
const anyDraft = () => !!hasUnsavedDraft() || anyDocumentHoldsUnsaved();

// Writes on their way, or a long operation a reload would kill (holdReload).
const anyBusy = () => anyWriteInFlight() || reloadHeld();

const keepOpen = (e) => e.preventDefault();

// A key pressed in the dialog goes no further than the dialog, so the page's
// own shortcuts, which listen on the document, do not hear it behind it.
const keepKeys = (e) => e.stopPropagation();

// The build a Reload from this dialog left, kept for the tab across the
// reload. A page that comes back as that same build was served the old one
// again (a cached page, a proxy): it says so once and stops blocking, rather
// than asking for a reload that cannot help, over and over.
const RELOADED_FROM = 'plaid.reloadedFrom';
const readReloadedFrom = () => {
  try {
    const was = sessionStorage.getItem(RELOADED_FROM);
    sessionStorage.removeItem(RELOADED_FROM);
    return was;
  } catch {
    return null;
  }
};
const writeReloadedFrom = (build) => {
  try {
    sessionStorage.setItem(RELOADED_FROM, build);
  } catch {
    // No storage: every reload is taken as one that may work.
  }
};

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
//  - While a long operation holds it off (holdReload: an upload, a mix, a
//    run on the banner, an assistant turn, an export, an import), the same.
//    A hold never let go keeps it away for good, and old code goes on.
//  - Opened while the person has typed something only they can save, it says
//    so and offers "Not yet" beside Reload, which hides it for two minutes.
//    Then it comes back, by the same rules.
//  - On a page that a Reload from it brought back as the same build, it
//    opens once, says the reload did not take, and closes like any dialog.
//  - Reload is the page's own reload, so whatever is still unsaved gets the
//    browser's own question first.
//
// It opens with focus on itself rather than on Reload, so a key pressed in a
// cell as it appears does not reload the page. Tab reaches the buttons.
export function NewVersionDialog({
  pageBuild,
  readBuild,
  period,
  busy = anyBusy,
  drafted = anyDraft,
  reload = () => window.location.reload(),
}) {
  const build = pageBuild === undefined ? PAGE_BUILD : pageBuild;
  const isNew = useNewVersion({ pageBuild: build, readBuild, period });
  // Whether this page is what a Reload from the dialog brought back, as the
  // same build. Read once.
  const [cameBackSame] = useState(() => !!build && readReloadedFrom() === build);
  // null while closed, else which sentence it opened with.
  const [open, setOpen] = useState(null);
  const [snoozed, setSnoozed] = useState(false);
  // The "did not take" dialog was closed: nothing more on this page.
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!isNew || open || snoozed || done) return undefined;
    const tryOpen = () => {
      if (busy()) return false;
      setOpen(cameBackSame ? 'stuck' : drafted() ? 'draft' : 'plain');
      return true;
    };
    if (tryOpen()) return undefined;
    const timer = setInterval(() => {
      if (tryOpen()) clearInterval(timer);
    }, BUSY_POLL_MS);
    return () => clearInterval(timer);
  }, [isNew, open, snoozed, done, cameBackSame, busy, drafted]);

  useEffect(() => {
    if (!snoozed) return undefined;
    const timer = setTimeout(() => setSnoozed(false), SNOOZE_MS);
    return () => clearTimeout(timer);
  }, [snoozed]);

  const notYet = () => {
    setOpen(null);
    setSnoozed(true);
  };

  const close = () => {
    setOpen(null);
    setDone(true);
  };

  const reloadNow = () => {
    writeReloadedFrom(build);
    reload();
  };

  const stuck = open === 'stuck';
  return (
    <Dialog open={!!open} onOpenChange={(next) => !next && stuck && close()}>
      {open && (
        <DialogContent
          className="max-w-md outline-none"
          showClose={false}
          onEscapeKeyDown={stuck ? undefined : keepOpen}
          onInteractOutside={stuck ? undefined : keepOpen}
          onKeyDown={keepKeys}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            e.currentTarget.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('Plaid was updated')}</DialogTitle>
            <DialogDescription>
              {stuck
                ? t('This page still runs the old version after reloading.')
                : open === 'draft'
                  ? t('Something typed is not saved yet. Save it, then reload.')
                  : t('Reload to keep working.')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            {open === 'draft' && (
              <Button type="button" variant="outline" onClick={notYet}>
                {t('Not yet')}
              </Button>
            )}
            {stuck && (
              <Button type="button" variant="outline" onClick={close}>
                {t('Close')}
              </Button>
            )}
            <Button type="button" onClick={reloadNow}>
              <RotateCcw className="h-4 w-4" /> {t('Reload')}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
