import { useMemo, useRef, useState } from 'react';
import { accepted, completionAt } from '@/search/index.js';
import { keys } from '@/lib/keymap.js';
import { typeOver, useCompletionList, useFieldValues } from './useCompletionList.js';

/**
 * Completion in the pattern box: `value` is the pattern and `textarea` a ref
 * to its box. The list opens as the person types, or with `pattern.complete`,
 * and is about the place the caret had then, so it closes when the caret goes
 * anywhere else. The values of a field are asked for once after each result
 * (`since`, useFieldValues).
 */
export function usePatternCompletion({ client, project, layerInfo, value, textarea, since }) {
  const values = useFieldValues({ client, project, layerInfo, since });
  const { target } = values;
  // The pattern and the place the list is for, or null when it is closed.
  const [place, setPlace] = useState(null);
  const accepting = useRef(false);
  const completion = useMemo(
    () => (place && place.value === value ? completionAt(value, place.caret, target) : null),
    [place, value, target],
  );

  const close = () => setPlace(null);
  const accept = (option) => {
    accepting.current = true;
    const { start, end, text } = accepted(completion, option);
    typeOver(textarea.current, start, end, text);
    accepting.current = false;
    close();
  };
  const { list, opening, onKeyDown, boxProps } = useCompletionList({
    completion,
    values,
    onAccept: accept,
    onClose: close,
  });
  const openAt = (element, text) => {
    const caret = element.selectionStart;
    setPlace({ value: text, caret });
    opening(completionAt(text, caret, target));
  };

  /** The box's text changed to `text` by typing. */
  const onType = (text, element) => {
    if (!accepting.current) openAt(element, text);
  };

  const onSelect = (e) => {
    const box = e.currentTarget;
    if (place && (box.selectionStart !== place.caret || box.selectionEnd !== place.caret)) close();
  };

  return {
    list: { ...list, start: completion?.start ?? 0 },
    accept,
    close,
    onType,
    onKeyDown: (e) => {
      if (keys.is('pattern.complete', e)) {
        e.preventDefault();
        openAt(e.currentTarget, value);
      } else onKeyDown(e);
    },
    textareaProps: { onSelect, onBlur: close, ...boxProps },
  };
}
