import { useCallback, useEffect, useRef, useState } from 'react';
import { SafeMarkdown } from '@ui/components/shared/markdown.jsx';
import { Suspended } from '@ui/components/shared/Suspended';
import { isEnter, isImeKey } from '@ui/lib/chords.js';
import { lazyNamed } from '@ui/lib/lazyNamed';
import { cn } from '@ui/lib/utils';
import { t, tx } from '@ui/lib/i18n.js';
import { LinkCard } from './LinkCard.jsx';
import { LinkList } from './LinkList.jsx';
import { linkPart, openingOf } from './linkPart.js';
import { EVIDENCE } from './noteFocus.js';
import { HANDLE_PATTERN, handleParts } from './noteHandles.js';
import { hasEvidence, searchesOf } from './noteModel.js';

// The guideline editor, and so its Markdown. It is the only thing here that
// loads Tiptap, so it waits until someone is about to write.
const importEditor = () => import('@ui/components/guidelines/GuidelineEditor.jsx');
const GuidelineEditor = lazyNamed(importEditor, 'GuidelineEditor');
const loadEditor = () => {
  // One that fails is said when the text opens.
  importEditor().catch(() => {});
};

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
  // The editor holds its own text, so an argument the assistant's plan replaced
  // while it is open is opened again.
  const [typed, setTyped] = useState({ value, opened: 0 });
  if (typed.value !== value) setTyped({ value, opened: typed.opened + 1 });
  const type = (next) => {
    setTyped((was) => ({ ...was, value: next }));
    onChange(next);
  };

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

  const reading = value.trim() ? (
    <LinkCard page={page}>
      <SafeMarkdown className="max-w-3xl" markText={markText}>
        {value}
      </SafeMarkdown>
    </LinkCard>
  ) : (
    <span className="text-sm text-muted-foreground">{t('Empty')}</span>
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
        <Suspended fallback={value.trim() ? reading : null}>
          <GuidelineEditor
            key={typed.opened}
            value={value}
            onChange={type}
            insertRef={page.insert}
            atoms={{ pattern: HANDLE_PATTERN, mark: markText, options: optionsOf(note, read) }}
            inPlace
            autoFocus={writing.point ?? true}
            typed={typed.opened ? '' : writing.typed}
          />
        </Suspended>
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
      onPointerEnter={loadEditor}
    >
      <button
        type="button"
        id={id}
        className="sr-only"
        aria-label={label}
        data-write
        onFocus={loadEditor}
        onKeyDown={key}
        onClick={() => onWrite({})}
      />
      <div ref={text}>{reading}</div>
    </div>
  );
};
