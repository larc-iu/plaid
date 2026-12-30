import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Selection, TextSelection } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';
import {
  Bold,
  Code,
  Heading2,
  Heading3,
  Italic,
  Link2,
  Link2Off,
  List,
  ListOrdered,
  Quote,
  Strikethrough,
  Table as TableIcon,
} from 'lucide-react';
import { Button } from '../ui/button.jsx';
import { Input } from '../ui/input.jsx';
import { Textarea } from '../ui/textarea.jsx';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover.jsx';
import { cn } from '../../lib/utils.js';
import { GUIDELINE_EXTENSIONS, parseMarkdown, serializeMarkdown } from './guidelineMarkdown.js';
import { AtomList } from './AtomList.jsx';
import { atomExtension, matching, openedAt, withAtoms, withoutAtoms } from './textAtoms.js';
import './guidelines.css';
import { isEnter, isImeKey } from '../../lib/chords.js';
import { t } from '../../lib/i18n.js';

// The body editor. Rich text by default, with the Markdown underneath one
// click away.
//
// This module is the only thing in the package that pulls in Tiptap, and
// `GuidelinesTab` loads it lazily, so a reader who never opens the editor never
// downloads it. Keep it that way: importing this file (or
// `guidelineMarkdown.js`) from the tab itself would put the whole editor in
// every app's main bundle.
//
// What the author types is a Tiptap document; what is SAVED is Markdown, which
// `serializeMarkdown` produces and which `lib/markdown.js` renders for every
// reader. `guidelineMarkdown.js` explains why those two have to agree and
// `guidelineMarkdown.test.js` holds them to it.

// The start of a change made from outside the text, which takes the keyboard back
// at once: Tiptap's own way to it waits for the next frame, and a key pressed
// until then would go elsewhere.
const changeIn = (editor) => {
  if (editor.view.hasFocus()) return editor.chain();
  editor.view.focus();
  return editor.chain().scrollIntoView();
};

/** One toolbar button. `active` draws the pressed state, for a mark that is on. */
const ToolButton = ({ icon: Icon, label, active, disabled, onClick }) => (
  <Button
    type="button"
    variant="ghost"
    size="icon"
    aria-label={label}
    title={label}
    aria-pressed={active}
    disabled={disabled}
    // The toolbar must not take focus from the text: a button that steals the
    // selection applies its mark to nothing.
    onMouseDown={(e) => e.preventDefault()}
    onClick={onClick}
    className={cn('h-8 w-8', active && 'bg-accent text-accent-foreground')}
  >
    <Icon className="h-4 w-4" />
  </Button>
);

// An address typed without its beginning is one on the web, or an email's, and
// not a page of Plaid's own server. "/" and "#" are how those are written.
const fullAddress = (typed) => {
  if (!typed || /^([a-z][a-z\d+.-]*:\/\/|mailto:|tel:|[/#])/i.test(typed)) return typed;
  return `${/^[^\s/@]+@[^\s/@]+$/.test(typed) ? 'mailto:' : 'https://'}${typed}`;
};

/** The link control: a popover holding the URL, since a browser prompt blocks the page. */
const LinkButton = ({ editor }) => {
  const [open, setOpen] = useState(false);
  const [href, setHref] = useState('');
  const linked = editor?.isActive('link');

  const apply = () => {
    const url = fullAddress(href.trim());
    if (!url) return;
    changeIn(editor).extendMarkRange('link').setLink({ href: url }).run();
    setOpen(false);
  };

  return (
    <>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setHref(editor?.getAttributes('link')?.href ?? '');
        }}
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t('Link')}
            title={t('Link')}
            aria-pressed={linked}
            onMouseDown={(e) => e.preventDefault()}
            className={cn('h-8 w-8', linked && 'bg-accent text-accent-foreground')}
          >
            <Link2 className="h-4 w-4" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-72 p-2" align="start">
          <div className="flex gap-2">
            <Input
              autoFocus
              value={href}
              spellCheck={false}
              placeholder="https://" // i18n-ignore: a URL scheme
              aria-label={t('Address')}
              onChange={(e) => setHref(e.target.value)}
              onKeyDown={(e) => {
                if (isEnter(e)) {
                  e.preventDefault();
                  apply();
                }
              }}
            />
            <Button type="button" size="sm" onClick={apply}>
              {t('Apply')}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      {linked && (
        <ToolButton
          icon={Link2Off}
          label={t('Remove link')}
          onClick={() => changeIn(editor).extendMarkRange('link').unsetLink().run()}
        />
      )}
    </>
  );
};

const docOf = (markdown, atoms) => {
  const doc = parseMarkdown(markdown);
  return atoms ? withAtoms(doc, atoms.pattern) : doc;
};

// Types `text` at the cursor a key at a time, as the keyboard would, so that what
// typing does ("- " begins a list) is done. A paste goes in as the editor's own.
const typeIn = (view, { text, pasted, html }) => {
  if (pasted) {
    if (html) view.pasteHTML(html);
    else view.pasteText(text);
    return;
  }
  for (const key of text) {
    if (key === '\n') {
      const enter = new KeyboardEvent('keydown', { key: 'Enter' });
      view.someProp('handleKeyDown', (handle) => handle(view, enter));
      continue;
    }
    const { from, to } = view.state.selection;
    const insert = () => view.state.tr.insertText(key, from, to);
    if (!view.someProp('handleTextInput', (handle) => handle(view, from, to, key, insert))) {
      view.dispatch(insert());
    }
  }
};

// The list "{" opens over the text, `null` while it is shut: { from, to, query,
// active, closed }, `closed` once Escape shut it for the "{" it is at.
const nextMenu = (was, at, typed) => {
  if (!at || !(typed || was)) return null;
  const same = was?.from === at.from;
  return {
    ...at,
    active: same && was.query === at.query ? was.active : 0,
    closed: same && was.closed,
  };
};

/**
 * Edit one guideline body.
 *
 * `value` is Markdown and `onChange` is handed Markdown. The component holds
 * the Tiptap document in between, so a parent never sees the editor's shape.
 * `compact` gives it a shorter box, for a form with other fields to show, and
 * `autoFocus` puts the cursor at the end of the text, or at the point { x, y }
 * from the corner of the text. The editor stands some moments after it is drawn.
 * `takeTyped` is called once it does, just before it takes the keyboard, and
 * answers what was typed until then, [{ text, pasted, html }], which is typed at
 * the cursor. Without `focuses` the keyboard stays where it is. `insertRef` is
 * given a function that puts a text at the cursor.
 *
 * `inPlace` is for a text edited where it is read: no box, the text at the top
 * and the toolbar under it, so that nothing moves as it opens.
 *
 * `atoms`, fixed as the editor opens but for what its functions answer, makes
 * the runs of the text that match `atoms.pattern` stand as one unit each
 * (textAtoms.js), drawn by `atoms.mark`, a SafeMarkdown `markText`. Typing "{"
 * offers `atoms.options`, [{ text, label, hint }]. The Markdown is the same
 * with and without them.
 */
export function GuidelineEditor({
  value,
  onChange,
  disabled,
  compact = false,
  autoFocus = false,
  takeTyped = null,
  focuses = true,
  inPlace = false,
  insertRef = null,
  atoms = null,
}) {
  const [source, setSource] = useState(false);
  const atomsNow = useRef(atoms);
  atomsNow.current = atoms;
  const [redraw] = useState(() => new Set());
  const [extensions] = useState(() =>
    atoms
      ? [...GUIDELINE_EXTENSIONS, atomExtension({ read: () => atomsNow.current, redraw })]
      : GUIDELINE_EXTENSIONS,
  );
  const [menu, setMenu] = useState(null);
  const offered = menu && !menu.closed ? matching(atoms.options, menu.query) : [];
  const listId = useId();
  // The document as last told. The editor reports an update as it opens too,
  // and the text it opens on, perhaps written another way ("* a" for "- a"), is
  // no edit. Nor are the blank lines after it, which the editor adds itself.
  const told = useRef(null);
  told.current ??= serializeMarkdown(parseMarkdown(value)).trimEnd();

  const editor = useEditor(
    {
      extensions,
      content: docOf(value, atoms),
      editable: !disabled,
      // The editor mounts in an effect rather than during render, which is what
      // React 19's stricter double-render wants.
      immediatelyRender: false,
      // The toolbar says what the cursor is in, wherever it moves.
      shouldRerenderOnTransaction: true,
      editorProps: {
        attributes: {
          class: cn(
            'guideline-editor__doc md-body',
            compact && 'guideline-editor__doc--compact',
            inPlace && 'guideline-editor__doc--in-place',
          ),
          // Language data goes in a guideline, and half of it is not English.
          spellcheck: 'false',
        },
        handleKeyDown: (_, e) => listKey.current(e),
      },
      onTransaction: ({ editor: ed, transaction }) => {
        if (atomsNow.current) {
          setMenu((was) => nextMenu(was, openedAt(ed.state), transaction.docChanged));
        }
      },
      onBlur: () => setMenu(null),
      onUpdate: ({ editor: ed }) => {
        // Without the empty line the editor keeps after a list or a table.
        const markdown = serializeMarkdown(withoutAtoms(ed.getJSON())).replace(/\n+$/, '');
        if (markdown.trimEnd() === told.current) return;
        told.current = markdown.trimEnd();
        onChange(markdown);
      },
    },
    // Rebuilt on `disabled` and `compact`. `value` is deliberately absent, since
    // reloading content on every keystroke would fight the cursor.
    [disabled, compact],
  );

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  // The keyboard is taken here and at once, as in changeIn.
  const opening = useRef(null);
  opening.current = { autoFocus, takeTyped, focuses };
  const opened = useRef(false);
  useLayoutEffect(() => {
    const { autoFocus: at, takeTyped: take, focuses: takes } = opening.current;
    if (!editor || !at) return;
    const typed = take?.() ?? [];
    const { view } = editor;
    const { doc, tr } = view.state;
    let place = null;
    // The point was one of the text as it was read, which stood just here.
    if (at !== true && !opened.current) {
      const { left, top } = view.dom.getBoundingClientRect();
      place = view.posAtCoords({ left: left + at.x, top: top + at.y });
    }
    opened.current = true;
    tr.setSelection(place ? TextSelection.near(doc.resolve(place.pos)) : Selection.atEnd(doc));
    view.dispatch(takes ? tr.scrollIntoView() : tr);
    if (takes) {
      view.focus();
      // React's development checks take the editor out and put it back once
      // this is done, and the keyboard with it.
      queueMicrotask(() => !editor.isDestroyed && view.focus());
    }
    for (const piece of typed) typeIn(view, piece);
  }, [editor]);

  const mark = atoms?.mark;
  useEffect(() => {
    for (const draw of redraw) draw();
  }, [redraw, mark]);

  // The browser tells of a moved caret some moments later, and the editor hears
  // it only while it has the keyboard. A press elsewhere takes that away, so the
  // caret is read first, or what the press puts in the text goes where it was.
  useEffect(() => {
    if (!editor) return undefined;
    const readCaret = () => {
      if (!editor.isDestroyed && editor.view.hasFocus()) editor.view.domObserver.flush();
    };
    document.addEventListener('pointerdown', readCaret, true);
    return () => document.removeEventListener('pointerdown', readCaret, true);
  }, [editor]);

  const pick = ({ text }) => {
    changeIn(editor)
      .insertContentAt({ from: menu.from, to: menu.to }, { type: 'text', text })
      .run();
  };
  // Whether a key was the list's. The editor asks before it acts on one.
  const listKey = useRef(null);
  listKey.current = (e) => {
    if (!offered.length || isImeKey(e)) return false;
    const step = { ArrowDown: 1, ArrowUp: offered.length - 1 }[e.key];
    if (step) setMenu({ ...menu, active: (menu.active + step) % offered.length });
    else if (isEnter(e) || (e.key === 'Tab' && !e.shiftKey)) pick(offered[menu.active]);
    else if (e.key === 'Escape') setMenu({ ...menu, closed: true });
    else return false;
    e.preventDefault();
    return true;
  };
  const activeId = offered.length ? `${listId}-${menu.active}` : null;
  useEffect(() => {
    const box = editor?.isInitialized ? editor.view.dom : null;
    if (activeId) box?.setAttribute('aria-activedescendant', activeId);
    else box?.removeAttribute('aria-activedescendant');
  }, [editor, activeId]);

  const sourceBox = useRef(null);
  useEffect(() => {
    if (!insertRef || !editor) return undefined;
    insertRef.current = (text) => {
      const box = sourceBox.current;
      if (!box) {
        changeIn(editor).insertContent({ type: 'text', text }).run();
        return;
      }
      box.setRangeText(text, box.selectionStart, box.selectionEnd, 'end');
      onChange(box.value);
      box.focus();
    };
    return () => {
      insertRef.current = null;
    };
  }, [insertRef, editor, onChange]);

  // Coming back from the source view, the text typed there is the document.
  const leaveSource = useCallback(() => {
    setSource(false);
    editor?.commands.setContent(docOf(value, atomsNow.current));
  }, [editor, value]);

  // The other view takes the keyboard, at its end, or what is typed next would
  // go nowhere.
  const viewed = useRef(source);
  useEffect(() => {
    if (viewed.current === source) return;
    viewed.current = source;
    const box = sourceBox.current;
    if (!box) {
      if (!editor) return;
      editor.view.focus();
      editor.commands.focus('end');
      return;
    }
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }, [source, editor]);

  if (source) {
    const bar = (
      <div className="flex items-center justify-between">
        {/* i18n-ignore: a format name */}
        <span className="text-xs text-muted-foreground">Markdown</span>
        <Button type="button" variant="outline" size="sm" onClick={leaveSource}>
          {t('Rich text')}
        </Button>
      </div>
    );
    return (
      <div className="flex flex-col gap-2">
        {!inPlace && bar}
        <Textarea
          ref={sourceBox}
          value={value ?? ''}
          disabled={disabled}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          className={cn(
            'font-mono text-xs',
            inPlace
              ? 'min-h-0 [field-sizing:content]'
              : compact
                ? 'min-h-[10rem]'
                : 'min-h-[24rem]',
          )}
          aria-label="Markdown" // i18n-ignore: a format name
        />
        {inPlace && bar}
      </div>
    );
  }

  const chain = () => changeIn(editor);

  const toolbar = (
    <div className="flex flex-wrap items-center gap-0.5 rounded-md border bg-muted/40 p-1">
      <ToolButton
        icon={Bold}
        label={t('Bold')}
        active={editor?.isActive('bold')}
        onClick={() => chain().toggleBold().run()}
      />
      <ToolButton
        icon={Italic}
        label={t('Italic')}
        active={editor?.isActive('italic')}
        onClick={() => chain().toggleItalic().run()}
      />
      <ToolButton
        icon={Strikethrough}
        label={t('Strikethrough')}
        active={editor?.isActive('strike')}
        onClick={() => chain().toggleStrike().run()}
      />
      <ToolButton
        icon={Code}
        label={t('Code')}
        active={editor?.isActive('code')}
        onClick={() => chain().toggleCode().run()}
      />
      <span className="mx-1 h-5 w-px bg-border" />
      <ToolButton
        icon={Heading2}
        label={t('Heading')}
        active={editor?.isActive('heading', { level: 2 })}
        onClick={() => chain().toggleHeading({ level: 2 }).run()}
      />
      <ToolButton
        icon={Heading3}
        label={t('Subheading')}
        active={editor?.isActive('heading', { level: 3 })}
        onClick={() => chain().toggleHeading({ level: 3 }).run()}
      />
      <span className="mx-1 h-5 w-px bg-border" />
      <ToolButton
        icon={List}
        label={t('Bulleted list')}
        active={editor?.isActive('bulletList')}
        onClick={() => chain().toggleBulletList().run()}
      />
      <ToolButton
        icon={ListOrdered}
        label={t('Numbered list')}
        active={editor?.isActive('orderedList')}
        onClick={() => chain().toggleOrderedList().run()}
      />
      <ToolButton
        icon={Quote}
        label={t('Quote')}
        active={editor?.isActive('blockquote')}
        onClick={() => chain().toggleBlockquote().run()}
      />
      <ToolButton
        icon={TableIcon}
        label={t('Table')}
        active={editor?.isActive('table')}
        // A table inside a cell cannot be written in Markdown.
        disabled={editor?.isActive('table')}
        onClick={() => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
      />
      <span className="mx-1 h-5 w-px bg-border" />
      <LinkButton editor={editor} />
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="ml-auto"
        onClick={() => setSource(true)}
      >
        {/* i18n-ignore: a format name */}
        Markdown
      </Button>
    </div>
  );

  return (
    <div className="flex flex-col gap-2">
      {!inPlace && toolbar}
      <EditorContent editor={editor} />
      {inPlace && toolbar}
      {offered.length > 0 && (
        <AtomList
          id={listId}
          editor={editor}
          from={menu.from}
          options={offered}
          active={menu.active}
          onPick={pick}
          onClose={() => setMenu((was) => was && { ...was, closed: true })}
        />
      )}
    </div>
  );
}
