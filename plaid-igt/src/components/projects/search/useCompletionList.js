import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { narrowed, searchTarget, valueOption } from '@/search/index.js';
import { isEnter } from '@ui/lib/chords.js';
import { readValues } from './completionValues.js';

/** The most values listed at once. */
const SHOWN_MAX = 50;

const NONE = { shown: [], more: 0 };
const bare = (e) => !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;

/**
 * The values of the project's fields, each field asked for once while the
 * caller is on screen, and again after each new result (`since`), which may come
 * after an edit. The values read before stand until then. `read` holds, by the field as JSON, { options } or
 * { failed } and nothing while it is being read, and `ask(field)` asks.
 */
export function useFieldValues({ client, project, layerInfo, since = null }) {
  const target = useMemo(() => searchTarget(project, layerInfo), [project, layerInfo]);
  const [read, setRead] = useState(() => new Map());
  const asked = useRef(new Set());
  useEffect(() => asked.current.clear(), [since]);
  const ask = useCallback(
    (wanted) => {
      if (asked.current.has(wanted)) return;
      asked.current.add(wanted);
      const keep = (answer) => setRead((old) => new Map(old).set(wanted, answer));
      readValues(client, project, target, JSON.parse(wanted)).then(
        (values) => keep({ options: values.map(valueOption) }),
        (error) => {
          console.error('Failed to read the values of a field:', error);
          // Asked again the next time the list is wanted.
          asked.current.delete(wanted);
          keep({ failed: true });
        },
      );
    },
    [client, project, target],
  );
  return { target, read, ask };
}

/**
 * The list of a completion ({ typed, options | values, resting }, or null when
 * it is closed), its values out of `values` (useFieldValues), and its keys:
 * the arrows, Enter or Tab for the row they are on, and Escape. A resting
 * completion has no row chosen until an arrow chooses one, and one with `oneLine`
 * lists no value with a line break.
 */
export function useCompletionList({ completion, values, onAccept, onClose }) {
  const listId = useId();
  const [active, setActive] = useState(0);
  const wanted = completion?.values ? JSON.stringify(completion.values) : null;
  const answer = wanted ? values.read.get(wanted) : null;
  const all = completion?.options ?? answer?.options;
  const oneLine = Boolean(completion?.oneLine);
  const options = useMemo(
    () => (oneLine ? all?.filter((o) => !/[\r\n]/.test(o.text)) : all),
    [all, oneLine],
  );
  const { shown, more } = useMemo(
    () => (completion && options ? narrowed(completion, options, SHOWN_MAX) : NONE),
    [completion, options],
  );
  const loading = Boolean(wanted) && !answer;
  const failed = Boolean(answer?.failed);
  const open = Boolean(completion) && (shown.length > 0 || loading || failed);

  /** The list is about to be for `next`: its values are asked for, and its
   * first row is chosen unless it rests. */
  const opening = (next) => {
    if (next?.values) values.ask(JSON.stringify(next.values));
    setActive(next?.resting ? -1 : 0);
  };

  /** Whether the key was the list's. */
  const onKeyDown = (e) => {
    // The keys of an input method while it composes are its own.
    if (!open || !bare(e) || (e.nativeEvent ?? e).isComposing) return false;
    const last = shown.length - 1;
    if (e.key === 'Escape') onClose();
    else if (last < 0) return false;
    else if (e.key === 'ArrowDown') setActive(active >= last ? 0 : active + 1);
    else if (e.key === 'ArrowUp') setActive(active <= 0 ? last : active - 1);
    else if ((isEnter(e) || e.key === 'Tab') && active >= 0) onAccept(shown[active]);
    else return false;
    e.preventDefault();
    return true;
  };

  return {
    list: { open, listId, shown, more, active, loading, failed },
    opening,
    onKeyDown,
    boxProps: {
      'aria-autocomplete': 'list',
      'aria-controls': open ? listId : undefined,
      'aria-activedescendant':
        open && active >= 0 && shown.length ? `${listId}-${active}` : undefined,
    },
  };
}

/** Writes `text` over a part of a box as if typed, so the browser's undo has
 * it (CodeEditor). */
export const typeOver = (box, start, end, text) => {
  box.focus();
  box.setSelectionRange(start, end);
  document.execCommand('insertText', false, text);
};
