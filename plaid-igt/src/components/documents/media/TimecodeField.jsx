import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSavedOnLeave } from './useSavedOnLeave.js';
import { cn } from '@ui/lib/utils';
import { formatTime, parseTime } from '@/domain/media/formatTime.js';
import { keys as keymap } from '@/lib/keymap.js';
import { isEnter } from '@ui/lib/chords.js';
import { msg, t } from '@ui/lib/i18n.js';

// A duration as a row of numbers, `m:ss.mmm` (with hours once a recording is
// that long): one small box per number, digits only. Typing fills the number
// under the caret and moves on when it is full, Left/Right move between the
// numbers, Up/Down step the number under the caret (milliseconds by 10, 100
// with Shift; seconds and minutes by 1, 10 with Shift), Enter saves and keeps
// the caret where it is, Esc puts the time back, leaving the field saves, and
// Shift+Space plays or pauses the segment, and the row's Alt+Enter and Alt+M
// split and merge it (`onReshape`). Nothing but a digit ever lands in a box.
//
// Hand-rolled rather than vendored: the only off-the-shelf segmented time
// input (React Aria's) does wall-clock times with no milliseconds and no
// durations, so it would need a fork to do this job.
//
// The group is ONE tab stop, as a segmented input should be: only the box that
// was last in owns the tab index, and Left/Right move within. Six boxes each
// taking a stop meant reaching the start's minutes from the text field was
// Shift+Tab back through the speaker and five digit boxes, so in practice
// nobody used the keyboard for it.
//
// A click anywhere in the group lands in a box, the nearest one. The boxes are
// as narrow as their digits and the separators between them are plain text, so
// aiming at the middle of "0:02.846" and hitting the "." focused nothing at
// all and the next arrow key scrolled the page.
//
// A transcript row shows its times as plain text and mounts these boxes only
// while a time is edited (see TranscriptList's RowTimes). `focusAt` puts the
// caret in a box as the field mounts: the box nearest `x`, where the time was
// clicked, or the milliseconds box for the keyboard. `onDone` is told when
// Enter has saved, or Escape has put the time back, so the row can close the
// boxes. A refused Enter leaves them open with the stored time in them.

const SEGMENTS = {
  h: { label: msg('{name} hours'), width: 2, max: 99, step: 3600, shiftStep: 3600 },
  m: { label: msg('{name} minutes'), width: 2, max: 59, step: 60, shiftStep: 600 },
  s: { label: msg('{name} seconds'), width: 2, max: 59, step: 1, shiftStep: 10 },
  ms: { label: msg('{name} milliseconds'), width: 3, max: 999, step: 0.01, shiftStep: 0.1 },
};
const ORDER = ['h', 'm', 's', 'ms'];

const pad = (n, width) => String(n).padStart(width, '0');

// Seconds -> the boxes' contents. Minutes are unpadded when there is no hours
// box, matching formatTime.
const split = (seconds, withHours) => {
  const total = Math.max(0, Math.round((Number(seconds) || 0) * 1000));
  const h = Math.floor(total / 3_600_000);
  const m = withHours ? Math.floor((total % 3_600_000) / 60_000) : Math.floor(total / 60_000);
  return {
    h: pad(h, 2),
    m: withHours ? pad(m, 2) : String(m),
    s: pad(Math.floor((total % 60_000) / 1000), 2),
    ms: pad(total % 1000, 3),
  };
};

// The milliseconds box reads as the decimal it shows after the point: a
// partly typed "5" is .5, half a second, not 5 ms.
const join = (parts, withHours) =>
  Math.round(
    ((withHours ? Number(parts.h) * 3600 : 0) +
      Number(parts.m) * 60 +
      Number(parts.s) +
      Number(parts.ms.padEnd(3, '0')) / 1000) *
      1000,
  ) / 1000;

export const TimecodeField = memo(function TimecodeField({
  value,
  label,
  duration = 0,
  onCommit,
  onPlayToggle,
  focusAt = null,
  onDone = null,
  onReshape = null,
}) {
  const withHours = (Number(duration) || 0) >= 3600 || (Number(value) || 0) >= 3600;
  const keys = withHours ? ORDER : ORDER.slice(1);
  const [parts, setPartsState] = useState(() => split(value, withHours));
  const partsRef = useRef(parts);
  const dirtyRef = useRef(false);
  const inFlight = useRef(null);
  const inputs = useRef({});
  // Which box the group's single tab stop is on. It follows the last box that
  // was focused, so tabbing away and back returns to where the caret was.
  const [tabKey, setTabKey] = useState('ms');
  // A box Backspace zeroed is selected once the zeros are on screen, so the
  // next digit replaces them rather than adding to them.
  const selectAfterRender = useRef(null);
  useLayoutEffect(() => {
    const key = selectAfterRender.current;
    selectAfterRender.current = null;
    if (key && document.activeElement === inputs.current[key]) inputs.current[key].select();
  });
  const setParts = (next) => {
    partsRef.current = next;
    setPartsState(next);
  };

  useEffect(() => {
    if (!dirtyRef.current) setParts(split(value, withHours));
  }, [value, withHours]);

  const currentSeconds = () => join(partsRef.current, withHours);

  const revert = () => {
    dirtyRef.current = false;
    setParts(split(value, withHours));
  };

  const commit = () => {
    if (inFlight.current) return inFlight.current;
    const run = async () => {
      if (!dirtyRef.current) return true;
      const seconds = currentSeconds();
      if (Math.abs(seconds - value) < 0.0005) {
        revert();
        return true;
      }
      dirtyRef.current = false;
      // Normalize what was typed (a lone "7" in seconds is 07) before the answer.
      setParts(split(seconds, withHours));
      const ok = await onCommit(seconds);
      if (!ok) setParts(split(value, withHours));
      return ok;
    };
    inFlight.current = run().finally(() => {
      inFlight.current = null;
    });
    return inFlight.current;
  };
  useSavedOnLeave(() => dirtyRef.current, commit);

  // The box whose centre is nearest a pointer's x.
  const nearest = (x) => {
    let best = null;
    for (const key of keys) {
      const el = inputs.current[key];
      if (!el) continue;
      const box = el.getBoundingClientRect();
      const d = Math.abs((box.left + box.right) / 2 - x);
      if (!best || d < best.d) best = { key, d };
    }
    return best?.key ?? null;
  };

  // A click on a separator, or on the group's own padding, goes to the box
  // whose centre is nearest the pointer rather than nowhere.
  const onGroupMouseDown = (e) => {
    if (e.target.tagName === 'INPUT' || e.button !== 0) return;
    const key = nearest(e.clientX);
    if (!key) return;
    e.preventDefault();
    focusSegment(key);
  };

  // The caret, as the field mounts to edit a time.
  useEffect(() => {
    if (!focusAt) return;
    focusSegment((Number.isFinite(focusAt.x) && nearest(focusAt.x)) || 'ms');
    // Once, on mounting: the boxes open where the time was clicked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const focusSegment = (key) => {
    const el = inputs.current[key];
    if (!el) return;
    el.focus({ preventScroll: true });
    el.select();
  };
  const neighbour = (key, dir) => {
    const i = keys.indexOf(key);
    return keys[i + dir] ?? null;
  };

  // The whole time moves by the step of the number under the caret, so a
  // nudge carries across the numbers (3.995 + 10 ms is 4.005) and never
  // leaves a box holding something it cannot show.
  const nudge = (key, direction, shift) => {
    const seg = SEGMENTS[key];
    const step = shift ? seg.shiftStep : seg.step;
    const ceiling = withHours ? Infinity : 3599.999;
    const next = Math.min(ceiling, Math.max(0, currentSeconds() + direction * step));
    dirtyRef.current = true;
    setParts(split(next, withHours));
  };

  const setSegment = (key, digits) => {
    const seg = SEGMENTS[key];
    const typed = digits.replace(/\D/g, '').slice(-seg.width);
    const n = Math.min(seg.max, Number(typed || '0'));
    dirtyRef.current = true;
    if (!typed) {
      // Whatever was typed held no digit: the box shows zeros, never junk.
      setParts({ ...partsRef.current, [key]: pad(0, key === 'm' && !withHours ? 1 : seg.width) });
      return;
    }
    // A number no further digit could extend (seconds "7" can only be 07) is
    // complete: show it padded and move on. Otherwise show the digits as typed.
    const complete = typed.length >= seg.width || n * 10 > seg.max;
    setParts({
      ...partsRef.current,
      [key]: complete ? pad(n, key === 'm' && !withHours ? 1 : seg.width) : typed,
    });
    if (complete) {
      const nextKey = neighbour(key, 1);
      if (nextKey) focusSegment(nextKey);
    }
  };

  const onKeyDown = (key) => (e) => {
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    // The row's split and merge, from its times too: the time is saved
    // first, so the split is of the segment as it now is.
    const reshape = onReshape && keymap.which(['media.split', 'media.merge'], e);
    if (reshape) {
      e.preventDefault();
      e.stopPropagation();
      commit().then((ok) => ok && onReshape(reshape));
      return;
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && plain) {
      // Up and Down step the box, Shift for the bigger step. Claimed here and
      // stopped, so the transcript's speed chord (Shift+Up/Down) does not fire
      // on the same press; Alt+Up/Down is left to bubble, it is the row move.
      e.preventDefault();
      e.stopPropagation();
      nudge(key, e.key === 'ArrowUp' ? 1 : -1, e.shiftKey);
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && plain && !e.shiftKey) {
      // Plain arrows move between boxes; Shift+Arrow is the tab's seek and is
      // left for the document to handle.
      e.preventDefault();
      const nextKey = neighbour(key, e.key === 'ArrowLeft' ? -1 : 1);
      if (nextKey) focusSegment(nextKey);
    } else if (isEnter(e)) {
      e.preventDefault();
      commit().then((ok) => ok && onDone?.());
    } else if (e.key === 'Escape') {
      e.preventDefault();
      revert();
      onDone?.();
    } else if (keymap.is('media.playSegment', e)) {
      // Once per press: a held key's repeats do nothing.
      e.preventDefault();
      if (!e.repeat) onPlayToggle?.();
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      // Only the plain key zeroes the box. A chord, such as the row's
      // Alt+Delete or a word delete, does nothing in a time.
      e.preventDefault();
      if (!plain || e.shiftKey) return;
      dirtyRef.current = true;
      selectAfterRender.current = key;
      setParts({
        ...partsRef.current,
        [key]: pad(0, key === 'm' && !withHours ? 1 : SEGMENTS[key].width),
      });
    } else if (e.key.length === 1 && plain && !/\d/.test(e.key)) {
      e.preventDefault(); // nothing but a digit lands in a box
    }
  };

  // A pasted time replaces the whole value; pasted junk is ignored.
  const onPaste = (e) => {
    const text = e.clipboardData?.getData('text') ?? '';
    e.preventDefault();
    const seconds = parseTime(text);
    if (seconds === null) return;
    dirtyRef.current = true;
    setParts(split(seconds, withHours));
  };

  const onGroupBlur = (e) => {
    if (e.currentTarget.contains(e.relatedTarget)) return;
    commit();
  };

  const displayed = formatTime(currentSeconds());

  return (
    <div
      role="group"
      aria-label={label}
      data-value={displayed}
      className="inline-flex cursor-text items-baseline font-mono text-[11px] leading-4 tabular-nums text-muted-foreground"
      onBlur={onGroupBlur}
      onPaste={onPaste}
      onMouseDown={onGroupMouseDown}
    >
      {keys.map((key, i) => {
        const seg = SEGMENTS[key];
        const width = key === 'm' && !withHours ? Math.max(1, parts[key].length) : seg.width;
        return (
          <React.Fragment key={key}>
            {i > 0 && <span aria-hidden="true">{key === 'ms' ? '.' : ':'}</span>}
            <input
              ref={(el) => {
                inputs.current[key] = el;
              }}
              type="text"
              inputMode="numeric"
              value={parts[key]}
              aria-label={t(seg.label, { name: label })}
              spellCheck={false}
              autoComplete="off"
              style={{ width: `${width}ch` }}
              tabIndex={key === (keys.includes(tabKey) ? tabKey : keys[0]) ? 0 : -1}
              className={cn(
                'h-4 rounded-sm border-b border-transparent bg-transparent p-0 text-center',
                'hover:border-input focus:border-primary focus:text-foreground focus:outline-none',
              )}
              onFocus={(e) => {
                setTabKey(key);
                e.target.select();
              }}
              onChange={(e) => setSegment(key, e.target.value)}
              onKeyDown={onKeyDown(key)}
            />
          </React.Fragment>
        );
      })}
    </div>
  );
});
