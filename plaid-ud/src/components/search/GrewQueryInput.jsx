import { Search } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { highlightGrew } from './grewSyntax.js';
import { CodeEditor } from '@ui/components/shared/CodeEditor.jsx';
import { caretLine } from '@ui/lib/caretLine.js';
import { isEnter } from '@ui/lib/chords.js';
import { t } from '@ui/lib/i18n.js';

// The query editor: a syntax-highlighted code box (CodeEditor + our tolerant
// Grew highlighter) + Run, plus an inline error panel. Parse/compile errors
// render here with a caret; server errors render as a message.

// The <pre> and the <textarea> inside CodeEditor must agree on every metric
// that decides where a glyph lands, so the metrics are one object passed to
// both rather than two sets of classes that could drift apart.
const EDITOR_STYLE = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize: 13,
  lineHeight: 1.5,
  minHeight: 72,
};

export const GrewQueryInput = ({
  value,
  onChange,
  onRun,
  running,
  disabled = false,
  error,
  action = t('Search'),
}) => {
  const onKeyDown = (e) => {
    if ((e.metaKey || e.ctrlKey) && isEnter(e)) {
      e.preventDefault();
      onRun();
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="max-h-[280px] overflow-auto rounded-md border bg-background focus-within:ring-1 focus-within:ring-ring">
        <CodeEditor
          value={value}
          onValueChange={onChange}
          highlight={highlightGrew}
          onKeyDown={onKeyDown}
          padding={10}
          textareaId="grew-query"
          label={t('Grew pattern')}
          placeholder={'pattern { X [upos=VERB]; Y [upos=NOUN]; X -[nsubj]-> Y }'} // i18n-ignore: Grew syntax
          spellCheck={false}
          style={EDITOR_STYLE}
        />
      </div>
      <div>
        <Button onClick={onRun} disabled={running || disabled}>
          <Search className="h-4 w-4" />
          {running ? t('Running…') : action}
        </Button>
      </div>
      {error && <QueryError error={error} />}
    </div>
  );
};

function QueryError({ error }) {
  const isUnsupported = error.name === 'GrewUnsupportedError';
  const { line } = error;
  const title =
    error.name === 'GrewParseError'
      ? line
        ? t('Syntax error (line {line})', { line })
        : t('Syntax error')
      : isUnsupported
        ? t('Unsupported feature')
        : error.name === 'GrewRuntimeError'
          ? line
            ? t('Rule error (line {line})', { line })
            : t('Rule error')
          : t('Failed to search');
  return (
    <Notice tone={isUnsupported ? 'warning' : 'error'} role="alert">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-medium">{title}</p>
        <p>{error.message}</p>
        {error.name === 'GrewParseError' && error.sourceLine != null && (
          // The caret sits under the offending column, so the block must not
          // wrap and must not collapse the padding spaces before it.
          <pre className="overflow-x-auto rounded bg-background/60 p-2 text-xs text-foreground">
            {error.sourceLine}
            {'\n'}
            {caretLine(error.sourceLine, error.col || 1)}
          </pre>
        )}
      </div>
    </Notice>
  );
}
