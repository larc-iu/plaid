import { useState } from 'react';
import { appPrefix } from '../lib/uiConfig.js';
import { topPlace } from '../lib/placeKeeper.js';
import { useStickyState } from './useStickyState.js';

const isBoolean = (v) => typeof v === 'boolean';

/**
 * "Highlight changes" over a past state: whether what the entry changed is
 * marked in the document, remembered in this browser and on until turned off,
 * and the step from one changed sentence to the next. `offered` is whether the
 * screen can mark anything, and `goTo(id)` goes to a sentence.
 *
 * Returns `{on, control(changes)}`. `control` is what HistoricalBanner draws,
 * given the changes as the app read them: null where there is nothing to
 * switch, which is also so for an entry that turned out too large to read, or
 * could not be read.
 *
 * The first step goes from the sentence at the top of the window, and each
 * one after it from the last.
 */
export function useHistoryHighlight({ offered, entryId, goTo }) {
  const [wanted, setWanted] = useStickyState(`${appPrefix()}_history_highlight`, true, isBoolean);
  // The step last taken, of the entry it was taken in.
  const [step, setStep] = useState(null);
  const on = offered && wanted;

  const control = (changes) => {
    if (!offered || (on && !changes?.marks && !changes?.reading)) return null;
    const steps = (on && changes.marks?.steps) || null;
    const at = step?.entryId === entryId ? step.at : null;
    const go = (by) => {
      let next;
      if (at !== null) next = at + by;
      else {
        const top = topPlace()?.at ?? 0;
        const from = steps.findIndex((s) => s.at >= top);
        const after = from < 0 ? steps.length : from;
        next = by > 0 ? after : after - 1;
      }
      // Round the end, as Find in a browser does.
      next = (next + steps.length) % steps.length;
      setStep({ entryId, at: next });
      goTo(steps[next].id);
    };
    return {
      on,
      onChange: setWanted,
      count: steps ? steps.length : null,
      at,
      onPrevious: () => go(-1),
      onNext: () => go(1),
    };
  };
  return { on, control };
}
