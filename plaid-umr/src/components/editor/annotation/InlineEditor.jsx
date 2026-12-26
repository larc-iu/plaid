import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Combobox } from '@ui/components/shared/combobox';
import { textIncludes } from '@ui/domain/collation.js';
import { foldAlif } from '../../../domain/lexicon.js';
import { keys } from '../../../lib/keymap.js';
import { t } from '@ui/lib/i18n.js';

// `option` as typed text takes it. Text names a value and not one of several
// entries that share it, so it takes the entry only when there is one, or one
// linked to the words the node stands on. The arrows and a click pick any.
const withoutGuess = (option, all) => {
  if (!option.entryId) return option;
  const alike = all.filter((o) => o.entryId && o.value === option.value);
  const linked = alike.filter((o) => o.linked);
  const ids = new Set((linked.length ? linked : alike).map((o) => o.entryId));
  if (ids.size === 1) return option;
  const { entryId: _several, ...rest } = option;
  return rest;
};

// A small editor floating over the canvas at a point of the graph: a
// Combobox seeded with options, a free value allowed unless `strict`.
//
// Enter commits what was typed: the option the arrows moved to, else the
// option whose value is exactly what was typed, else, with `complete`, the
// first option whose value begins with it, else the text itself. The list
// also shows options whose LABEL holds the text, to find by description, but
// Enter never takes one of those unarrowed: typing `place` under escape-01
// wrote `:ARG1`, whose label reads "place or thing escaped", and `thing`
// kept `chase-01` ("thing followed"). A click on an option commits it. Blur
// commits too, and what Enter would, since the editor is the one thing with
// focus and leaving it is leaving the edit: `arg2` and a click away is :ARG2.
// Escape cancels. A `done` ref keeps the blur that follows an explicit Enter
// or Escape from firing a second time.
//
// `complete` is for a closed list, relations: `ARG` finishes as `:ARG0`. A
// concept is any word, so `rat` stays `rat` and is not finished as
// `ratio-of`.
//
// `check` says why a value cannot be taken, or nothing when it can. Enter,
// Tab, a click on an option or a blur on a refused value leaves the editor
// open with the reason under it, so what was typed is there to correct and
// nothing is dropped without a word. After a refused blur, focus comes back
// to the input unless it went to another field or into a menu, dialog or
// list, which hold on to focus themselves. Escape closes the editor wherever
// focus is, so the keyboard is never left with no way out.
export function InlineEditor({
  x,
  y,
  width = 220,
  value: initial = '',
  options = [],
  placeholder,
  strict = false,
  renderOption,
  onCommit,
  onCancel,
  onDelete,
  onTyped,
  check,
  complete = false,
  className = '',
}) {
  const [value, setValue] = useState(initial);
  // How far the box moves sideways to stay in view: it is placed centred
  // under a node or a word, and one at the edge of the canvas (the first
  // word of a right-to-left sentence) put half of it past the window.
  const [nudge, setNudge] = useState(0);
  const [problem, setProblem] = useState(null);
  const [pristine, setPristine] = useState(true);
  // Whether the arrows have picked an option. A hovered option is highlighted
  // too, and the list opens wherever the pointer happens to rest (under the
  // word an edge was just dropped on), so Enter on an untouched editor trusts
  // the highlight only once the keyboard has moved it.
  const navigatedRef = useRef(false);
  const doneRef = useRef(false);
  const rootRef = useRef(null);
  const once = (fn) => {
    if (doneRef.current) return;
    doneRef.current = true;
    fn();
  };
  // What is committed, and the option it came from when one was chosen, so
  // a caller can act on what the option carries rather than on its text.
  const commit = (v, option = null) => {
    const text = String(v ?? '').trim();
    if (!text) {
      onCancel();
      return;
    }
    if (strict && !flatValues(options).includes(text)) {
      onCancel();
      return;
    }
    onCommit(text, option);
  };
  // The option Enter takes for typed text when the arrows chose none. A
  // relation is typed with or without its colon.
  const matchFor = (typed) => {
    const text = String(typed ?? '').trim();
    if (!text) return null;
    // Alif read as the frame file keys it, so أعلن-01 typed is اعلن-01.
    const bare = (v) => foldAlif(String(v).replace(/^:/, ''));
    const all = flatOptions(options);
    // The one spelled as typed comes before one that only reads the same.
    const exact =
      all.find((o) => o.value === text) || all.find((o) => bare(o.value) === bare(text));
    if (exact) return withoutGuess(exact, all);
    if (!complete) return null;
    // A relation is one name however it is typed, so `arg0` is `:ARG0`, as
    // the list it is picked from has it. A lone colon is the beginning of
    // every relation and so of none: it takes the first option otherwise.
    const typed_ = bare(text).toLowerCase();
    if (!typed_) return null;
    const same = all.find((o) => bare(o.value).toLowerCase() === typed_);
    return same || all.find((o) => bare(o.value).toLowerCase().startsWith(typed_)) || null;
  };
  // Whether `check` refuses the value, saying why when it does.
  const refuse = (v) => {
    const text = String(v ?? '').trim();
    const why = text && check ? check(text) : null;
    setProblem(why || null);
    return !!why;
  };
  // What Enter or Tab commits: see the header. A blur has no highlight to
  // trust, so it takes what Enter takes when the arrows chose nothing.
  const chosen = (combo) => {
    if (combo && navigatedRef.current && combo.activeValue != null) {
      return { text: combo.activeValue, option: combo.activeOption };
    }
    const match = pristine ? null : matchFor(value);
    return match ? { text: match.value, option: match } : { text: value, option: null };
  };
  // Every way of committing comes through here, so none takes what `check`
  // refuses, and a refusal stays on screen rather than closing the editor.
  const attempt = ({ text, option }) => {
    if (doneRef.current || refuse(text)) return false;
    once(() => commit(text, option));
    return true;
  };
  // A refused blur: the canvas ignores keys while an editor is open, so focus
  // left on it or on the page would leave nothing that answers the keyboard.
  // At once, before the next key: a moment later, a key typed straight after the
  // click went to the page.
  //
  // Once Enter or Escape has closed it, the blur is the block handing focus to
  // the node, not a refusal: taken back, the next key went to the page.
  const blurred = (e) => {
    if (doneRef.current || attempt(chosen(null))) return;
    // The window losing focus leaves the box its own.
    if (document.activeElement === e.target || !fellToPage(e.relatedTarget)) return;
    e.target.focus();
  };
  // Escape wherever focus is, while a refusal shows: focus may have gone to
  // another field, which the input's own keys do not reach.
  useEffect(() => {
    if (!problem) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape' || rootRef.current?.contains(document.activeElement)) return;
      e.preventDefault();
      once(onCancel);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // Where it sits unmoved, read off what it is placed in rather than off
    // the box itself, so a move never feeds back into the next one.
    const parent = root.offsetParent;
    const origin = parent ? parent.getBoundingClientRect().left + parent.clientLeft : 0;
    const left = origin + x;
    const boxWidth = root.getBoundingClientRect().width || width;
    const [lo, hi] = visibleSpan(root);
    // Moved in from whichever edge it crosses, the start edge winning in a
    // space too narrow for it.
    let next = 0;
    if (left + boxWidth > hi - EDGE) next = hi - EDGE - (left + boxWidth);
    if (left + next < lo + EDGE) next = lo + EDGE - left;
    setNudge(next);
  }, [x, width]);
  const filter = ({ options: all, search }) => {
    const q = String(search || '').trim();
    if (pristine || !q) return all;
    // Alif folded on both sides, as the frame search folds it: the file keys
    // اعلن-01 without the hamza a person types in أعلن.
    const typed = foldAlif(q);
    const keep = (item) =>
      textIncludes(foldAlif(item.value), typed) || textIncludes(foldAlif(item.label || ''), typed);
    return all
      .map((o) => ('group' in o ? { ...o, items: o.items.filter(keep) } : keep(o) ? o : null))
      .filter((o) => o && (!('group' in o) || o.items.length));
  };

  return (
    <div
      ref={rootRef}
      className={`umr-inline-editor ${className}`}
      style={{ left: `${x + nudge}px`, top: `${y}px`, width: `${width}px` }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {/* What the keymap's node.delete chord does, for a mouse: the only way to delete a
          re-entrant edge or a document-level relation, neither of which the
          node's own menu can name. The pointer-down is swallowed so the
          input never blurs, because a blur COMMITS. */}
      {onDelete && (
        <button
          type="button"
          className="umr-inline-delete"
          title={t('Delete')}
          aria-label={t('Delete')}
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onClick={(event) => {
            event.stopPropagation();
            once(onDelete);
          }}
        >
          <Trash2 size={13} aria-hidden="true" />
        </button>
      )}
      <Combobox
        options={options}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        renderOption={renderOption}
        onChange={(v) => {
          setValue(v);
          setPristine(false);
          setProblem(null);
          // A highlight the arrows chose among the options before this
          // keystroke is not a choice among the ones after it.
          navigatedRef.current = false;
          onTyped?.(v);
        }}
        onFocus={(e) => {
          setPristine(true);
          // At once, before any key can arrive: the editor opens with the caret
          // already in it, after the click or key that opened it. Left to a
          // timer, a busy page typed letters first, and the late select took
          // them for the next letter to replace.
          e.target.select();
        }}
        onBlur={blurred}
        onSubmit={(v, option) => attempt({ text: v, option })}
        onKeyDown={(e, combo) => {
          // The canvas listens for keys too: none of these are its.
          e.stopPropagation();
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            navigatedRef.current = true;
          } else if (e.key === 'Enter') {
            e.preventDefault();
            attempt(chosen(combo));
          } else if (e.key === 'Escape') {
            e.preventDefault();
            once(onCancel);
          } else if (pristine && onDelete && keys.is('node.delete', e)) {
            // While the label is as it opened: once typed in, Shift is a
            // shifted character's, not a chord's.
            e.preventDefault();
            once(onDelete);
          } else if (e.key === 'Tab') {
            e.preventDefault();
            attempt(chosen(combo));
          }
        }}
        filter={filter}
        autoHighlight={false}
        autoFocus
        className="umr-inline-input"
        optionClassName="px-2 py-0.5 text-xs"
      />
      {problem && (
        <p className="umr-inline-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

// Whether focus, after a blur, sits where nothing else answers the keyboard:
// on the page, or on something plain like a node or a button. Never in a
// field, which the keyboard types into, and never in a menu, dialog or list,
// which trap focus and would pull it straight back.
const fellToPage = (el) => {
  if (!el || el === document.body || el === document.documentElement) return true;
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable) return false;
  return !el.closest?.(FOCUS_HOLDERS);
};

const FOCUS_HOLDERS =
  '[role="menu"], [role="menubar"], [role="dialog"], [role="alertdialog"], [role="listbox"]';

// The room kept between the box and the edge it was moved in from.
const EDGE = 8;

// The horizontal span of the window in which `el` can be seen: the window,
// narrowed by every ancestor that clips what overflows it sideways (a
// sentence's canvas scrolls in its own box).
const visibleSpan = (el) => {
  let lo = 0;
  let hi = document.documentElement.clientWidth || window.innerWidth;
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const overflow = getComputedStyle(p).overflowX;
    if (overflow === 'visible') continue;
    const r = p.getBoundingClientRect();
    if (r.width <= 0) continue;
    lo = Math.max(lo, r.left);
    hi = Math.min(hi, r.right);
  }
  return [lo, hi];
};

// Every option as `{ value, label? }`, groups flattened.
const flatOptions = (options) =>
  options.flatMap((o) =>
    o && typeof o === 'object' && 'group' in o
      ? o.items.map((i) => (typeof i === 'string' ? { value: i } : i))
      : [typeof o === 'string' ? { value: o } : o],
  );

const flatValues = (options) => flatOptions(options).map((o) => o.value);
