// The Import card's line of values not imported: how many, and two buttons
// that step through them, each shown marked in its drawing with its reason
// (ElanScreen.jsx showOutcome).

import { useEffect, useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { cn } from '@ui/lib/utils';
import { t } from '@ui/lib/i18n.js';
import { useHostWords } from './hostWords.js';
import { placeIn, stepFrom } from './lostValues.js';

/**
 * @param lost  lostValues of the build
 * @param shown  the value marked in the drawing shown, `{file, ann}`, or null
 * @param busy  whether the build, and `lost` with it, is behind the settings:
 *   a step does nothing, since it could go to a value now imported
 * @param onStep  `(outcome)`, one stepped to
 * @param onLeave  the focus has left the buttons
 */
export const ElanLost = ({ lost, shown, busy, onStep, onLeave }) => {
  const words = useHostWords();
  const last = useRef(null);
  const i = placeIn(lost, shown);
  useEffect(() => {
    if (i >= 0) last.current = { file: lost[i].file, ann: lost[i].ann, i };
  }, [lost, i]);
  if (!lost.length) return null;
  // Not `disabled` while busy, which would drop the keyboard focus.
  const step = (dir) => {
    if (!busy) onStep(lost[stepFrom(lost, last.current, dir)]);
  };
  return (
    <div
      data-lost
      className={cn('mt-2 flex items-center gap-1.5 text-sm', busy && 'opacity-50')}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onLeave();
      }}
    >
      <span className="me-auto tabular-nums" aria-live="polite">
        {i >= 0
          ? t(words.lost.at, { i: i + 1, n: lost.length })
          : t(words.marker, { n: lost.length })}
      </span>
      {[
        [-1, words.lost.previous, ChevronLeft],
        [1, words.lost.next, ChevronRight],
      ].map(([dir, label, Icon]) => (
        <Button
          key={dir}
          type="button"
          variant="outline"
          size="icon"
          className="h-6 w-6"
          aria-label={t(label)}
          aria-disabled={busy || undefined}
          onClick={() => step(dir)}
        >
          <Icon className="h-3.5 w-3.5" aria-hidden />
        </Button>
      ))}
    </div>
  );
};
