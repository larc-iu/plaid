import { createContext, useCallback, useContext, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
} from '../ui/alert-dialog.jsx';
import { CONFIRM_DELETE_CLASS } from '../../lib/destructive.js';
import { t } from '../../lib/i18n.js';

// App-wide imperative confirmation modal. Replaces native window.confirm()
// so every "are you sure?" in the app uses one consistent shadcn AlertDialog
// (native confirm also blocks the renderer, which breaks automation + feels
// off-brand). Usage:
//
//   const confirm = useConfirm();
//   if (!(await confirm({ title, description, confirmLabel, destructive }))) return;
//
// The promise resolves true on confirm, false on cancel / dismiss / Escape.
//
// An optional `checkbox: { label, description, defaultChecked, confirmLabel }`
// adds an opt-in under the description. Confirm then resolves `{ checked }`
// instead of `true` (still `false` on cancel), and `checkbox.confirmLabel`
// names the button while the box is ticked.
//
// `returnFocus: false` leaves focus where the caller puts it once the dialog
// closes, rather than sending it back to what had it before.
//
// `signal`, an AbortSignal, closes the dialog as a cancel when it aborts, such
// as when the screen that asked is gone.

const ConfirmContext = createContext(null);

// A function, so the words are read in the interface's language when asked.
const empty = () => ({
  title: t('Are you sure?'),
  description: '',
  confirmLabel: t('Confirm'),
  cancelLabel: t('Cancel'),
  destructive: false,
  checkbox: null,
  returnFocus: true,
});

export function ConfirmProvider({ children }) {
  const [open, setOpen] = useState(false);
  const [opts, setOpts] = useState(empty);
  const [checked, setChecked] = useState(false);
  const resolverRef = useRef(null);

  const settle = useCallback((result) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setOpen(false);
    if (resolve) resolve(result);
  }, []);

  const confirm = useCallback(
    (options = {}) => {
      // A second confirm() while one is open cancels the first (last wins),
      // so we never strand a promise.
      if (resolverRef.current) resolverRef.current(false);
      setOpts({ ...empty(), ...options });
      setChecked(!!options.checkbox?.defaultChecked);
      setOpen(true);
      return new Promise((resolve) => {
        resolverRef.current = resolve;
        const { signal } = options;
        const gone = () => resolverRef.current === resolve && settle(false);
        if (signal?.aborted) gone();
        else signal?.addEventListener('abort', gone, { once: true });
      });
    },
    [settle],
  );

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <AlertDialog
        open={open}
        onOpenChange={(o) => {
          if (!o) settle(false);
        }}
      >
        <AlertDialogContent
          className="max-w-md"
          onCloseAutoFocus={opts.returnFocus === false ? (e) => e.preventDefault() : undefined}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {opts.destructive && (
                <AlertTriangle
                  aria-hidden="true"
                  className="mr-2 inline h-4 w-4 align-[-2px] text-destructive"
                />
              )}
              {opts.title}
            </AlertDialogTitle>
            {opts.description && (
              <AlertDialogDescription className="whitespace-pre-line">
                {opts.description}
              </AlertDialogDescription>
            )}
          </AlertDialogHeader>
          {opts.checkbox && (
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 cursor-pointer accent-primary"
                checked={checked}
                onChange={(e) => setChecked(e.target.checked)}
              />
              <span className="min-w-0">
                <span>{opts.checkbox.label}</span>
                {opts.checkbox.description && (
                  <span className="block text-xs text-muted-foreground">
                    {opts.checkbox.description}
                  </span>
                )}
              </span>
            </label>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => settle(false)}>{opts.cancelLabel}</AlertDialogCancel>
            <AlertDialogAction
              className={opts.destructive ? CONFIRM_DELETE_CLASS : undefined}
              onClick={() => settle(opts.checkbox ? { checked } : true)}
            >
              {(checked && opts.checkbox?.confirmLabel) || opts.confirmLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </ConfirmContext.Provider>
  );
}

// Returns confirm(options) => Promise<boolean>. Outside a provider it falls
// back to a resolved-false promise (never throws), so a stray call can't crash.
// Outside a provider every ask is declined. One function, so a callback that
// depends on it keeps its identity from render to render.
const declineAll = () => Promise.resolve(false);

export function useConfirm() {
  const ctx = useContext(ConfirmContext);
  return ctx || declineAll;
}
