// What a run's progress reads as, wherever it shows: the banner over the
// document (RunBanner), an import's progress, the assistant's clock.
//
// The point is that a run NEVER looks stalled while it is working. An elapsed
// clock ticks whether or not the worker says anything, and a fraction that is
// not known is null, an indeterminate bar, never a determinate one pinned at
// 0%, which reads as broken.

// A run's fraction across all its steps, from the step it is on and that
// step's own fraction. Null (indeterminate, a pulsing bar) whenever the step
// it is on has not said its fraction: a determinate bar standing still reads
// as a hang, and on a first step it stood at 0% (REV-RUN-4). The step list
// says how many steps are done.
export function overallPercent(stepCount, stepIndex, percent) {
  if (!Number.isFinite(percent)) return null;
  if (stepCount <= 1) return percent;
  return ((stepIndex + percent / 100) / stepCount) * 100;
}

// m:ss, counting past an hour rather than wrapping.
export function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
