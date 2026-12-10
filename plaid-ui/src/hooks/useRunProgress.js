import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../lib/i18n.js';

// Progress for one run of one service, in the shape every spot reports it.
//
// The point is that a run NEVER looks stalled while it is working. Three things
// carry that, and a caller gets all three for free:
//   - an elapsed clock that ticks whether or not the worker says anything,
//   - a named step out of a known total, so a long silence still has a place,
//   - an indeterminate bar when the fraction is genuinely unknown, rather than
//     a determinate bar pinned at 0%, which reads as broken.
//
// A worker that reports no percent is normal (a model pass emits messages, an
// import emits fractions), so `percent: null` means unknown and is not an error.
const NO_STEPS = [];

export function useRunProgress() {
  const [run, setRun] = useState(null); // { id, steps, startedAt } while running
  // Which run this is, counting from the first. What tells one run from the
  // next on a screen that has several: see `useMirroredProgress`.
  const runs = useRef(0);
  const [stepIndex, setStepIndex] = useState(0);
  const [percent, setPercent] = useState(null);
  const [message, setMessage] = useState('');
  const [elapsedMs, setElapsedMs] = useState(0);
  const startedAt = run?.startedAt ?? null;

  // Half-second tick so the seconds readout never visibly lags. This is the
  // only moving part when a worker goes quiet mid-step.
  useEffect(() => {
    if (!startedAt) return undefined;
    setElapsedMs(Date.now() - startedAt);
    const id = setInterval(() => setElapsedMs(Date.now() - startedAt), 500);
    return () => clearInterval(id);
  }, [startedAt]);

  const start = useCallback((steps = ['']) => {
    runs.current += 1;
    setRun({ id: runs.current, steps, startedAt: Date.now() });
    setStepIndex(0);
    setPercent(null);
    setMessage(steps[0] || '');
  }, []);

  // Move to step `index`; a step always starts with its fraction unknown.
  const step = useCallback((index) => {
    setStepIndex(index);
    setPercent(null);
    setRun((r) => {
      setMessage(r?.steps?.[index] || '');
      return r;
    });
  }, []);

  // What a worker reports. Either field may be omitted.
  const report = useCallback(({ percent: p, message: m } = {}) => {
    if (p !== undefined) setPercent(Number.isFinite(p) ? p : null);
    // Keep the last real message rather than blanking on an empty update.
    if (m) setMessage(m);
  }, []);

  const finish = useCallback(() => {
    setRun(null);
    setPercent(null);
    setMessage('');
    setStepIndex(0);
  }, []);

  const steps = run?.steps ?? NO_STEPS;
  const stepCount = steps.length;

  // Overall fraction across the whole run (overallPercent).
  const overall = useMemo(
    () => (run ? overallPercent(stepCount, stepIndex, percent) : null),
    [run, stepCount, stepIndex, percent],
  );

  // The line under the bar: what the worker last said, else the step's name.
  const shownMessage = message || steps[stepIndex] || t('Working…');

  // One object while nothing in it changes, so a screen that passes it on
  // does not draw what it is passed to again for nothing.
  return useMemo(
    () => ({
      running: !!run,
      runId: run?.id ?? null,
      steps,
      stepIndex,
      stepCount,
      percent: overall,
      message: shownMessage,
      elapsedMs,
      start,
      step,
      report,
      finish,
    }),
    [
      run,
      steps,
      stepIndex,
      stepCount,
      overall,
      shownMessage,
      elapsedMs,
      start,
      step,
      report,
      finish,
    ],
  );
}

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

// Feed a useServiceRequest's live progress into a run. The hook reports
// percent/message as SSE events land, and this mirrors them without the
// caller wiring an effect per spot.
//
// The source keeps the last run's percent and message until the next run's
// `begin()` replaces them, and a screen with two spots has a mirror per spot
// reading that one source. So a spot whose mirror had passed nothing on yet
// (Transcribe, after a detect-speech run) opened by passing on the FINISHED
// run's last line, and showed "Finished." under a bar that had just started.
// A value that was already there when this run began belongs to the run
// before it, whichever spot ran it.
export function useMirroredProgress(progress, { percent, message, active }) {
  const report = progress.report;
  const runId = progress.runId;
  const seen = useRef({ runId: null, key: '' });
  useEffect(() => {
    if (!active) return;
    const key = `${percent}|${message}`;
    if (seen.current.runId !== runId) {
      // First sight of this run: adopt what is there without passing it on.
      seen.current = { runId, key };
      return;
    }
    if (seen.current.key === key) return;
    seen.current.key = key;
    report({ percent: Number.isFinite(percent) ? percent : null, message });
  }, [active, percent, message, report, runId]);
}
