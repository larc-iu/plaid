import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog.jsx';
import { Button } from '../ui/button.jsx';
import { humanizeError } from '../../lib/errors.js';
import { notifyError } from '../../lib/notify.js';
import { t } from '../../lib/i18n.js';

// The one shape every service run wears (tokenize, transcribe, detect speech,
// auto-analyze). Body slots, in order:
//   1. what the run does and where its results land (`description`)
//   2. the method and its options (`children`, one ServiceMethodRow, or a
//      composite's several)
//   3. status: a `notice` saying why the run cannot start, an `error`, a
//      `result`
// Footer: a secondary action on the left, then Close and the run verb.
// `scope`, beside the title, says what the run covers ("6 sentences").
//
// The dialog closes when the run has started, and the banner over the
// document shows the run with its progress and Stop (RunBanner). The dialog
// has no running view. It can always be closed, and closing never cancels.
//
// A caller whose run can fail to start passes `onLaunch` instead of `onRun`:
// it answers a promise of null once the run has started (a service took the
// request, a model loaded), or of the reason it did not start. The verb turns
// while it waits. Started, the dialog closes. Not started, it stays open and
// says why in the status slot, or, closed meanwhile, says it in a toast. A
// caller with `onRun` closes the dialog itself. `onCloseWhileStarting` is
// called when the dialog is closed while its launch still waits, so a caller
// holding the document for the run can show it on the banner from then.
export function ServiceRunDialog({
  open,
  onOpenChange,
  title,
  scope = null,
  icon: Icon,
  description,
  children,
  error,
  result,
  notice,
  runLabel,
  onRun,
  onLaunch,
  onCloseWhileStarting = null,
  runDisabled = false,
  secondary,
  className = 'max-w-2xl',
}) {
  const [starting, setStarting] = useState(false);
  // Why the last launch did not start, until the dialog is opened again.
  const [unstarted, setUnstarted] = useState(null);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (open) setUnstarted(null);
  }, [open]);

  const launch = async () => {
    setStarting(true);
    setUnstarted(null);
    let reason;
    try {
      reason = (await onLaunch()) || null;
    } catch (e) {
      reason = humanizeError(e);
    }
    setStarting(false);
    if (!reason) {
      onOpenChange(false);
      return;
    }
    if (openRef.current) setUnstarted(reason);
    else notifyError(reason, typeof title === 'string' ? title : undefined);
  };

  const change = (next) => {
    if (!next && starting) onCloseWhileStarting?.();
    onOpenChange(next);
  };

  const shownError = unstarted ?? error;
  return (
    <Dialog open={open} onOpenChange={change}>
      {/* Three grid rows — header, scrolling body, footer — so the footer stays
          on screen no matter how many options the chosen method declares. */}
      <DialogContent
        className={`${className} grid-rows-[auto_minmax(0,1fr)_auto] overflow-y-hidden`}
        // The footer has a Close of its own, so the corner one says what it closes.
        closeLabel={typeof title === 'string' ? t('Close {title}', { title }) : t('Close dialog')}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {Icon && <Icon className="h-4 w-4" />}
            {title}
            {scope && (
              <span className="text-sm font-normal text-muted-foreground">
                <span aria-hidden="true">· </span>
                {scope}
              </span>
            )}
          </DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>

        {/* -mx-1/px-1 keeps focus rings from being clipped by the scroll box. */}
        <div className="-mx-1 flex flex-col gap-5 overflow-y-auto px-1 py-1">
          {children}

          {notice && <p className="text-sm text-muted-foreground">{notice}</p>}
          {shownError && (
            <p className="text-sm text-destructive" role="alert">
              {shownError}
            </p>
          )}
          {!shownError && result && <p className="text-sm text-muted-foreground">{result}</p>}
        </div>

        <DialogFooter className="sm:justify-between">
          <div>
            {secondary && (
              <Button
                variant="outline"
                onClick={secondary.onClick}
                disabled={secondary.disabled || starting}
              >
                {secondary.label}
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => change(false)}>
              {t('Close')}
            </Button>
            <Button
              onClick={onLaunch ? launch : onRun}
              disabled={starting || runDisabled}
              aria-busy={starting || undefined}
            >
              {starting && <Loader2 className="h-4 w-4 animate-spin" />}
              {runLabel}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
