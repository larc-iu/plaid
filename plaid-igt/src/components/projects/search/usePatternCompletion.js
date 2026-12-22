import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { completionAt, narrowed, searchTarget, valueOption } from '@/search/index.js';
import { isEnter } from '@ui/lib/chords.js';
import { keys } from '@/lib/keymap.js';
import { readValues } from './completionValues.js';

/** The most values listed at once. */
const SHOWN_MAX = 50;

const NONE = { shown: [], more: 0 };
const bare = (e) => !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;

/**
 * Completion in the pattern box: `value` is the pattern and `textarea` a ref
 * to its box. The list opens as the person types, or with `pattern.complete`,
 * and is about the place the caret had then, so it closes when the caret goes
 * anywhere else. The values of a field are asked for once while the box is on
 * screen.
 */
export function usePatternCompletion({ client, project, layerInfo, value, textarea }) {
  const listId = useId();
  const target = useMemo(() => searchTarget(project, layerInfo), [project, layerInfo]);
  // The pattern and the place the list is for, or null when it is closed.
  const [place, setPlace] = useState(null);
  const [active, setActive] = useState(0);
  // By the field: null while its values are read, then { options } or { failed }.
  const [read, setRead] = useState(() => new Map());
  const asked = useRef(new Set());
  const accepting = useRef(false);

  const completion = useMemo(
    () => (place && place.value === value ? completionAt(value, place.caret, target) : null),
    [place, value, target],
  );
  const wanted = completion?.values ? JSON.stringify(completion.values) : null;
  useEffect(() => {
    if (!wanted || asked.current.has(wanted)) return;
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
  }, [wanted, client, project, target]);

  const answer = wanted ? read.get(wanted) : null;
  const options = completion?.options ?? answer?.options;
  const { shown, more } = useMemo(
    () => (completion && options ? narrowed(completion, options, SHOWN_MAX) : NONE),
    [completion, options],
  );
  const loading = Boolean(wanted) && !answer;
  const failed = Boolean(answer?.failed);
  const open = Boolean(completion) && (shown.length > 0 || loading || failed);

  const close = () => setPlace(null);
  const openAt = (element, text) => {
    const caret = element.selectionStart;
    setPlace({ value: text, caret });
    setActive(completionAt(text, caret, target)?.resting ? -1 : 0);
  };

  const accept = (option) => {
    const box = textarea.current;
    accepting.current = true;
    box.focus();
    box.setSelectionRange(completion.start, completion.end);
    // As typed, so the browser's undo has it (CodeEditor).
    document.execCommand('insertText', false, option.insert);
    accepting.current = false;
    close();
  };

  /** The box's text changed to `text` by typing. */
  const onType = (text, element) => {
    if (!accepting.current) openAt(element, text);
  };

  const onKeyDown = (e) => {
    if (keys.is('pattern.complete', e)) {
      e.preventDefault();
      openAt(e.currentTarget, value);
      return;
    }
    if (!open || !bare(e)) return;
    const last = shown.length - 1;
    if (e.key === 'Escape') close();
    else if (last < 0) return;
    else if (e.key === 'ArrowDown') setActive(active >= last ? 0 : active + 1);
    else if (e.key === 'ArrowUp') setActive(active <= 0 ? last : active - 1);
    else if ((isEnter(e) || e.key === 'Tab') && active >= 0) accept(shown[active]);
    else return;
    e.preventDefault();
  };

  const onSelect = (e) => {
    const box = e.currentTarget;
    if (place && (box.selectionStart !== place.caret || box.selectionEnd !== place.caret)) close();
  };

  return {
    list: { open, listId, shown, more, active, loading, failed, start: completion?.start ?? 0 },
    accept,
    close,
    onType,
    onKeyDown,
    textareaProps: {
      onSelect,
      onBlur: close,
      'aria-autocomplete': 'list',
      'aria-controls': open ? listId : undefined,
      'aria-activedescendant':
        open && active >= 0 && shown.length ? `${listId}-${active}` : undefined,
    },
  };
}
