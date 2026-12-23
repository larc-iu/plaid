import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { SafeMarkdown } from '@ui/components/shared/markdown.jsx';
import { Suspended } from '@ui/components/shared/Suspended';
import { isEnter, isImeKey } from '@ui/lib/chords.js';
import { cn } from '@ui/lib/utils';
import { t, tx } from '@ui/lib/i18n.js';
import { LinkCard } from './LinkCard.jsx';
import { LinkList } from './LinkList.jsx';
import { linkPart, openingOf } from './linkPart.js';
import { editorNow } from './noteEditor.js';
import { EVIDENCE } from './noteFocus.js';
import { HANDLE_PATTERN, handleParts } from './noteHandles.js';
import { hasEvidence, searchesOf } from './noteModel.js';

// A handle by what it stands for: its count, underlined as a number that moves
// with the texts, or the handle as typed.
const HANDLE_CLASS = {
  ok: 'underline decoration-muted-foreground/60 underline-offset-4',
  loading: 'text-muted-foreground',
  gone: 'text-destructive',
  error: 'text-destructive',
};
const handleTitle = (state, handle) =>
  ({
    ok: handle,
    gone: handle.startsWith('r')
      ? t('No link {handle}', { handle })
      : t('No search {handle}', { handle }),
    error: t('No count'),
  })[state];

/** The searches and the links of a note, as "{" offers them. */
const optionsOf = (note, read) => [
  ...searchesOf(note).map(({ handle, label, pattern }) => ({
    text: `{${handle}}`,
    label: label || pattern,
    hint: read(handle).text,
  })),
  ...(note.links ?? []).map((link) => {
    const { text, gloss } = read(link.handle).link?.reads ?? link.was;
    return {
      text: `{${link.handle}}`,
      label: link.token ? text : openingOf(text),
      hint: gloss && `‘${gloss}’`,
    };
  }),
];

// GuidelineEditor, the same one until the text is left.
const TextEditor = (props) => {
  const [Editor] = useState(editorNow);
  return <Editor {...props} />;
};

// What is typed before the editor stands, at the end of the text.
const withTyped = (text, typed) => text.trimEnd() + typed;

// The text being written. The editor stands some moments after it is asked for,
// later still where it is not loaded yet, so a plain box has the keyboard until
// then. What is typed there is kept in the note as it is typed, and the editor,
// opened on the text as it was, types it again where the caret is.
const WrittenText = ({ value, label, writing, read, onChange, ...props }) => {
  // The editor holds its own text, so an argument the assistant's plan replaced
  // while it is open is opened again.
  const [told, setTold] = useState({ value, opened: 0 });
  // { base, typed }, null once the editor has the keyboard.
  const [early, setEarly] = useState({ base: value, typed: writing.typed ?? '' });
  if (told.value !== value) {
    setTold({ value, opened: told.opened + 1 });
    setEarly(early && { base: value, typed: '' });
  }
  const tell = (next) => {
    setTold((was) => ({ ...was, value: next }));
    onChange(next);
  };
  const typeEarly = (typed) => {
    setEarly({ ...early, typed });
    tell(withTyped(early.base, typed));
  };

  const before = useRef(null);
  const box = useRef(null);
  useLayoutEffect(() => {
    // The key that opened the text.
    if (writing.typed) typeEarly(writing.typed);
    box.current.focus({ preventScroll: true });
    box.current.setSelectionRange(box.current.value.length, box.current.value.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const takeTyped = () => {
    if (!early) return '';
    // Out of the way now, since the editor finds the caret's place by where its
    // text stands.
    before.current.style.display = 'none';
    setEarly(null);
    return early.typed;
  };

  return (
    <>
      {early && (
        <div ref={before}>
          {early.base.trim() && read(early.base)}
          <textarea
            ref={box}
            rows={1}
            aria-label={label}
            value={early.typed}
            spellCheck={false}
            dir="auto"
            onChange={(e) => typeEarly(e.target.value)}
            className={cn(
              'block w-full resize-none bg-transparent text-sm outline-none [field-sizing:content]',
              early.base.trim() && !early.typed && 'sr-only',
            )}
          />
        </div>
      )}
      <Suspended fallback={null}>
        <TextEditor
          {...props}
          key={told.opened}
          value={early ? early.base : value}
          onChange={tell}
          takeTyped={takeTyped}
          inPlace
          autoFocus={writing.point ?? true}
        />
      </Suspended>
    </>
  );
};

// The box of a text, the same read and written, so that nothing moves as it
// opens.
const BOX = '-mx-2 rounded-md border px-2 py-1';

/** A claim's argument or a text block, read, and written in place: a click puts
 * the caret there, and Enter or typing on it writes at its end. Typing is kept as
 * it is made. A click or Tab to another part of the note leaves it, and so does
 * Escape, which undoes nothing. The searches and examples do not leave it, since
 * their words are linked in it. `id` is the edit button's, `label` its name,
 * `writing` NotePage's `editing` when it is this text, and `page` what NotePage
 * hands all its parts. */
export const NoteArgument = ({ id, label, value, writing, page, onWrite, onChange }) => {
  const { readHandle: read, projectId, leave } = page;
  const markText = useCallback(
    (text) =>
      handleParts(text)?.map((part) => {
        if (!part.handle) return part;
        const { state, text: number, link } = read(part.handle);
        if (link) return linkPart(link, projectId);
        return {
          text: number ?? part.text,
          className: HANDLE_CLASS[state],
          title: handleTitle(state, part.handle),
        };
      }) ?? null,
    [read, projectId],
  );
  const box = useRef(null);
  const text = useRef(null);
  const isWriting = !!writing;
  const onLeave = useRef(null);
  onLeave.current = () => onWrite(null);
  useEffect(() => {
    if (!isWriting) return undefined;
    // A press moves the focus before its click, and closing the text then would
    // move the thing pressed from under the pointer.
    let pressing = false;
    // The click that opened the text is still on its way up the page.
    const since = performance.now();
    const press = () => (pressing = true);
    const release = () => (pressing = false);
    const goTo = (e) => {
      if (e.timeStamp < since || (e.type === 'focusin' && pressing)) return;
      const { target } = e;
      const note = box.current?.closest('[data-note]');
      if (!note?.contains(target) || box.current.contains(target)) return;
      if (!target.closest(EVIDENCE)) leave(writing);
    };
    const events = { pointerdown: press, pointerup: release, pointercancel: release };
    for (const [name, fn] of Object.entries(events)) document.addEventListener(name, fn, true);
    // A button that went as it was pressed, such as Accept on a link, leaves the
    // keyboard on nothing.
    const key = (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented && e.target === document.body)
        onLeave.current();
    };
    document.addEventListener('keydown', key);
    document.addEventListener('focusin', goTo);
    document.addEventListener('click', goTo);
    return () => {
      for (const [name, fn] of Object.entries(events)) document.removeEventListener(name, fn, true);
      document.removeEventListener('keydown', key);
      document.removeEventListener('focusin', goTo);
      document.removeEventListener('click', goTo);
    };
  }, [isWriting, writing, leave]);

  const reading = (markdown) => (
    <LinkCard page={page}>
      <SafeMarkdown className="max-w-3xl" markText={markText}>
        {markdown}
      </SafeMarkdown>
    </LinkCard>
  );

  if (isWriting) {
    const note = page.noteNow();
    return (
      <div
        ref={box}
        className={cn(BOX, 'flex flex-col gap-2 border-input bg-background ring-1 ring-ring')}
        data-writing
        // On its way down, before the editor, which takes every Escape. One that
        // shut a list or a popover is taken already.
        onKeyDownCapture={(e) => {
          if (e.key === 'Escape' && !e.defaultPrevented && !isImeKey(e)) onWrite(null);
        }}
      >
        <WrittenText
          value={value}
          label={label}
          writing={writing}
          read={reading}
          onChange={onChange}
          insertRef={page.insert}
          atoms={{ pattern: HANDLE_PATTERN, mark: markText, options: optionsOf(note, read) }}
        />
        <LinkList page={page} />
        {hasEvidence(note) && (
          <p className="text-xs text-muted-foreground">
            {tx('Click a word or morpheme to link it, or type {brace} for a search or link.', {
              brace: <code>{'{'}</code>,
            })}
          </p>
        )}
      </div>
    );
  }

  const click = (e) => {
    // A link is followed, and text being selected is to be copied.
    if (e.target.closest('a, button') || !window.getSelection().isCollapsed) return;
    const { left, top } = (text.current.querySelector('.md-body') ?? text.current)
      // Where the text begins, as the editor that takes its place does.
      .getBoundingClientRect();
    onWrite({ point: { x: e.clientX - left, y: e.clientY - top } });
  };
  const key = (e) => {
    const types = e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (isImeKey(e) || !(types || isEnter(e))) return;
    e.preventDefault();
    onWrite(types ? { typed: e.key } : {});
  };
  return (
    <div
      className={cn(
        BOX,
        'relative cursor-text border-transparent hover:border-input has-[[data-write]:focus-visible]:ring-2 has-[[data-write]:focus-visible]:ring-ring',
      )}
      data-reading
      onClick={click}
    >
      <button
        type="button"
        id={id}
        className="sr-only"
        aria-label={label}
        data-write
        onKeyDown={key}
        onClick={() => onWrite({})}
      />
      <div ref={text}>
        {value.trim() ? (
          reading(value)
        ) : (
          <span className="text-sm text-muted-foreground">{t('Empty')}</span>
        )}
      </div>
    </div>
  );
};
