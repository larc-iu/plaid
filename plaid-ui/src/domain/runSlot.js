import { t } from '../lib/i18n.js';
import { holdReload } from '../lib/holdReload.js';

// What a run's holder may say to its banner (RunBanner), whatever holds it:
// the document's write lock (useWriteLock) or the run slot below. `update`
// merges a patch into what the banner shows, and ignores it once the run has
// ended.
//
// `step(i)` moves to step `i`, whose fraction is unknown until the worker says
// it and whose name is the status line until then. `report` takes what the
// worker reports: a percent left out stays as it was, null means unknown, and
// an empty message keeps the last real one. `onProgress` takes a service's
// progress event, as a request's `onProgress`: one with no percent says the
// fraction is unknown. `cancel` is the banner's Stop, which says "Stopping…"
// at once: a stop is answered at the worker's next checkpoint, which may be a
// while, and the banner is the only place the run shows (REV-RUN-2).
export function holderOf(update, onCancel) {
  const report = ({ percent, message } = {}) => {
    const patch = {};
    if (percent !== undefined) patch.percent = Number.isFinite(percent) ? percent : null;
    if (message) patch.message = message;
    if (Object.keys(patch).length) update(patch);
  };
  return {
    report,
    step: (index) => update({ stepIndex: index, percent: null, message: '' }),
    onProgress: (event) => report({ percent: event?.percent ?? null, message: event?.message }),
    cancel: onCancel
      ? () => {
          report({ percent: null, message: t('Stopping…') });
          return onCancel();
        }
      : null,
  };
}

// What the banner shows as a run starts: unknown progress, never 0%, and a
// step list that names at least the run itself.
export const startOf = (label, { startedAt = null, steps = null, cancel = null } = {}) => ({
  label,
  startedAt: Number.isFinite(startedAt) ? startedAt : Date.now(),
  steps: steps?.length ? steps : [label],
  stepIndex: 0,
  percent: null,
  message: '',
  cancel,
});

// A run on the document's banner that holds no write lock, so the document
// stays editable under it: speech detection, which writes nothing, and whose
// proposals are accepted by typing into them. It shows where a writing run's
// banner shows, in the same banner with the same Stop, without "Editing
// paused.".
//
// It lives outside React and only the banner reads it (RunSlotBanner), so a
// report draws the banner and nothing else: the tab that started the run is
// not drawn again for every step of its progress.
//
// One run at a time: `show` answers null while one is shown, and otherwise
// the holder (`holderOf`) plus `end`, which takes the run off the banner and
// may be called twice. The run's owner ends it, also when its page goes.
export function createRunSlot() {
  let shown = null;
  const listeners = new Set();
  const set = (next) => {
    shown = next;
    for (const listener of listeners) listener();
  };
  const show = (label, { onCancel = null, steps = null } = {}) => {
    if (shown) return null;
    let ended = false;
    // The new-version dialog waits while the run is on the banner.
    const release = holdReload();
    const update = (patch) => {
      if (!ended) set({ ...shown, ...patch });
    };
    const holder = holderOf(update, onCancel);
    set(startOf(label, { steps, cancel: holder.cancel }));
    return {
      step: holder.step,
      report: holder.report,
      onProgress: holder.onProgress,
      end: () => {
        if (ended) return;
        ended = true;
        release();
        set(null);
      },
    };
  };
  return {
    get: () => shown,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    show,
  };
}
