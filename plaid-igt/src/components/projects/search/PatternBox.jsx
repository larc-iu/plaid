import { useCallback, useMemo, useRef, useState } from 'react';
import { Button } from '@ui/components/ui/button';
import { CodeEditor } from '@ui/components/shared/CodeEditor.jsx';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { patternMarks } from '@/search/index.js';
import { caretLine } from '@ui/lib/caretLine.js';
import { isEnter } from '@ui/lib/chords.js';
import { t } from '@ui/lib/i18n.js';
import { keys } from '@/lib/keymap.js';
import { CompletionList } from './CompletionList.jsx';
import { PatternEntries } from './PatternEntries.jsx';
import { highlightPattern } from './patternSyntax.js';
import { usePatternCompletion } from './usePatternCompletion.js';

// Every metric that decides where a glyph lands, for both of CodeEditor's
// layers.
const EDITOR_STYLE = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize: 13,
  lineHeight: 1.5,
  minHeight: 60,
};

// Where the character at `offset` of the box is drawn. CodeEditor paints the
// same text, glyph for glyph, in the <pre> before the textarea.
const placeOf = (textarea, offset) => {
  const painted = textarea.previousElementSibling;
  const box = painted.getBoundingClientRect();
  const { paddingLeft, paddingTop, lineHeight } = getComputedStyle(painted);
  const [x, y, height] = [paddingLeft, paddingTop, lineHeight].map((v) => parseFloat(v) || 0);
  const nodes = document.createTreeWalker(painted, NodeFilter.SHOW_TEXT);
  let left = offset;
  let node = nodes.nextNode();
  while (node && left > node.length) {
    left -= node.length;
    node = nodes.nextNode();
  }
  if (node) {
    const range = document.createRange();
    range.setStart(node, left);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    if (rect.height) return rect;
    // An empty line has no place of its own. It is the one under the line
    // break before it.
    if (left > 0) {
      range.setStart(node, left - 1);
      range.setEnd(node, left);
      return new DOMRect(box.left + x, range.getBoundingClientRect().top + height, 0, height);
    }
  }
  // The start of the first line, which is empty.
  return new DOMRect(box.left + x, box.top + y, 0, height);
};

/** The box a pattern is typed in, with its label and its completion from the
 * project. `onRun` is Ctrl/Cmd+Enter and `since` the last result
 * (PatternEntries, useFieldValues). `hitsOf` is the pattern of the hits on screen, or null: while
 * the box holds that one, each element is on the colour of its hits. */
export const PatternField = ({
  value,
  onChange,
  onRun,
  client,
  project,
  layerInfo,
  since = null,
  hitsOf = null,
}) => {
  const textarea = useRef(null);
  const completion = usePatternCompletion({ client, project, layerInfo, value, textarea, since });
  const marks = useMemo(() => (value === hitsOf ? patternMarks(value) : []), [value, hitsOf]);
  const { start } = completion.list;
  // How far the box is scrolled, by which the list is placed again.
  const [scrolled, setScrolled] = useState(0);
  const placeOfStart = useCallback(
    (box) => placeOf(box, start),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [start, scrolled],
  );
  // The list goes with its text, and closes when that is scrolled out of view.
  const onScroll = (e) => {
    if (!completion.list.open) return;
    const view = e.currentTarget.getBoundingClientRect();
    const at = placeOf(textarea.current, start);
    if (at.bottom <= view.top || at.top >= view.bottom) completion.close();
    else setScrolled(e.currentTarget.scrollTop + e.currentTarget.scrollLeft);
  };
  return (
    <>
      <label htmlFor="search-pattern" className="text-sm font-medium">
        {t('Pattern')}
      </label>
      {/* A pattern is a format and reads one way in any project. */}
      <div
        dir="ltr"
        onScroll={onScroll}
        className="max-h-60 overflow-auto rounded-md border bg-background focus-within:ring-1 focus-within:ring-ring"
      >
        <CodeEditor
          value={value}
          onValueChange={(text, element) => {
            onChange(text);
            completion.onType(text, element);
          }}
          textareaRef={textarea}
          textareaProps={completion.textareaProps}
          highlight={(code) => highlightPattern(code, marks)}
          onKeyDown={(e) => {
            if (isEnter(e) && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              completion.close();
              onRun();
            } else completion.onKeyDown(e);
          }}
          padding={10}
          textareaId="search-pattern"
          placeholder={'w{ m[gloss="NEG"] .. m[gloss="PST"] }'} // i18n-ignore: a search pattern
          style={EDITOR_STYLE}
        />
      </div>
      <PatternEntries pattern={value} project={project} client={client} since={since} />
      <CompletionList
        list={completion.list}
        box={textarea}
        placeOf={placeOfStart}
        onAccept={completion.accept}
        onClose={completion.close}
      />
    </>
  );
};

/** The search pattern, its Run button, and what is wrong with it. `error` is
 * { message } and, for one in the pattern, { line, col, sourceLine }. With
 * `hint`, the pattern is part of a larger form that has its own button: the
 * hint says what Ctrl/Cmd+Enter does, and there is no Run button. */
export const PatternBox = ({ value, onRun, busy, error, hint = null, ...field }) => (
  <div className="flex flex-col gap-2">
    <PatternField value={value} onRun={onRun} {...field} />
    <div className="flex items-center gap-3">
      {!hint && (
        <Button onClick={onRun} disabled={busy || !value.trim()}>
          {busy ? t('Searching…') : t('Run pattern')}
        </Button>
      )}
      <span className="text-xs text-muted-foreground">{hint ?? t('Ctrl/Cmd+Enter to run')}</span>
      <span className="text-xs text-muted-foreground">
        {t('{key} to complete', { key: keys.words('pattern.complete') })}
      </span>
    </div>
    {error && <PatternError error={error} />}
  </div>
);

export const PatternError = ({ error }) => (
  <Notice tone="error" role="alert">
    <div className="flex min-w-0 flex-col gap-1">
      <p className="font-medium">
        {error.line
          ? t('Error in the pattern (line {line}, column {col})', {
              line: error.line,
              col: error.col,
            })
          : t('Failed to search')}
      </p>
      <p className="break-words">{error.message}</p>
      {error.line && (
        // The caret sits under the column, so nothing wraps or collapses.
        <pre
          dir="ltr"
          className="overflow-x-auto rounded bg-background/60 p-2 text-xs text-foreground"
        >
          {error.sourceLine}
          {'\n'}
          {caretLine(error.sourceLine, error.col)}
        </pre>
      )}
    </div>
  </Notice>
);
