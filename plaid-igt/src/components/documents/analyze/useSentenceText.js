import { useRef, useState } from 'react';
import { applyTextOps, cpSlice, gapsToOps } from '@larc-iu/plaid-client';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { settledId } from '@ui/domain/pendingIds.js';
import { t } from '@ui/lib/i18n.js';
import { useBaselineOperations } from '../baseline/useBaselineOperations.js';

// The text of one sentence, edited in Analyze (SentenceTextBox.jsx). The box
// shows a window onto the document's text: the sentence without the
// whitespace at its ends. What is typed in it is handed to the Baseline tab's
// own operations as an edit of the whole text at that place, so what is
// kept, asked, sent and refused is what the Baseline tab does for it.

// Every line break as a text box shows it, a `\n`.
const shown = (text) => text.replace(/\r\n?/g, '\n');

// What of `body` stands before and after the text of `sentence`, as lengths of
// the text a box shows (UTF-16).
const windowOn = (body, sentence) => {
  const text = cpSlice(body, sentence.begin, sentence.end);
  const lead = /^[\s\u0085]*/u.exec(text)[0];
  const trail = /[\s\u0085]*$/u.exec(text.slice(lead.length))[0];
  return {
    front: shown(cpSlice(body, 0, sentence.begin) + lead).length,
    back: shown(trail + cpSlice(body, sentence.end)).length,
  };
};

const NO_WINDOW = { front: Infinity, back: Infinity };

// The window that also holds every one of `gaps`, so nothing typed is unseen.
const widened = ({ front, back }, body, gaps) => {
  if (!gaps.length) return { front, back };
  return {
    front: Math.min(front, shown(cpSlice(body, 0, gaps[0].start)).length),
    back: Math.min(back, shown(cpSlice(body, gaps[gaps.length - 1].end)).length),
  };
};

const LINE_BREAK = /[\n\r\u0085\u2028\u2029]/u;
const LETTERS = /[^\s\u0085]/u;

export function useSentenceText({ id, n: openedAs, onClosed }) {
  const { doc } = useDocumentCtx();
  const [error, setError] = useState(null);
  const sentences = doc.sentences || [];
  const index = sentences.findIndex((s) => settledId(s.id) === settledId(id));
  const n = index < 0 ? openedAs : index + 1;

  const view = useRef(null);
  view.current ??= index < 0 ? { front: 0, back: 0 } : windowOn(doc.body || '', sentences[index]);
  const inView = (whole) => {
    const { front, back } = view.current;
    return whole.slice(front, whole.length - back);
  };

  const ops = useBaselineOperations({
    sentence: { id, n },
    onClosed,
    // A sentence is not emptied or split here.
    check: (base, gaps) => {
      const refusal = LETTERS.test(inView(shown(applyTextOps(base, gapsToOps(gaps)))))
        ? gaps.some((gap) => LINE_BREAK.test(gap.value))
          ? t('No line breaks. Use Tokenize to split a sentence.')
          : null
        : t('Type at least one character.');
      setError(refusal);
      return !refusal;
    },
    // The text stored since is another one before or after the sentence too.
    onRebased: (stored, gaps) => {
      const now = (doc.sentences || []).find((s) => settledId(s.id) === settledId(id));
      view.current = widened(now ? windowOn(stored, now) : NO_WINDOW, stored, gaps);
    },
  });

  // The box as the Baseline tab's box would be, holding the whole text. One
  // per element, since the edit log knows its box by it.
  const whole = shown(ops.editedText);
  const wholeRef = useRef(whole);
  wholeRef.current = whole;
  const boxes = useRef(new WeakMap());
  const wholeBox = (el) => {
    let box = boxes.current.get(el);
    if (!box) {
      const at = () => view.current.front;
      box = {
        get value() {
          const { front, back } = view.current;
          const text = wholeRef.current;
          return text.slice(0, front) + el.value + text.slice(text.length - back);
        },
        set value(text) {
          el.value = inView(text);
        },
        get selectionStart() {
          return el.selectionStart + at();
        },
        get selectionEnd() {
          return el.selectionEnd + at();
        },
        setSelectionRange: (start, end) =>
          el.setSelectionRange(Math.max(0, start - at()), Math.max(0, end - at())),
        addEventListener: (...args) => el.addEventListener(...args),
        removeEventListener: (...args) => el.removeEventListener(...args),
      };
      boxes.current.set(el, box);
    }
    return box;
  };
  const onWhole = (event) => {
    const box = wholeBox(event.currentTarget);
    return { target: box, currentTarget: box, nativeEvent: event.nativeEvent };
  };
  const { onSelect, onKeyDown, onMouseUp, onFocus } = ops.editLogHandlers;

  return {
    n,
    gone: index < 0,
    text: inView(whole),
    dirty: ops.dirty,
    error,
    saving: ops.saving,
    changedElsewhere: ops.changedElsewhere,
    save: ops.handleSave,
    cancel: ops.handleCancel,
    handleTextChange: (event) => {
      setError(null);
      ops.handleTextChange(onWhole(event));
    },
    editLogHandlers: {
      onSelect: (event) => onSelect(onWhole(event)),
      onKeyDown: (event) => onKeyDown(onWhole(event)),
      onMouseUp: (event) => onMouseUp(onWhole(event)),
      onFocus: (event) => onFocus(onWhole(event)),
    },
  };
}
