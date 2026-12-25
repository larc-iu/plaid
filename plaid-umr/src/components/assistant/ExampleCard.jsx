import { useState } from 'react';
import { cn } from '@ui/lib/utils';
import { CitationFrame } from '@ui/components/assistant/CitationFrame.jsx';
import { citationTitle, sentenceHref } from './cite.js';
import { msg, t } from '@ui/lib/i18n.js';

// A cited sentence as UMR draws it: its graph in PENMAN, or the words with the
// gloss lines under them. The model says which one with view= on its cite tag,
// and the reader can switch: the model's choice is a starting point, not a
// decision taken away from them.
//
// No canvas. The canvas is the editor's, it needs the whole document model to
// lay a graph out, and a reader who wants it has the link in the header.

const VIEWS = [
  { id: 'graph', label: msg('Graph') },
  { id: 'words', label: msg('Words') },
];

// The graph with the cited nodes picked out. Marking is per LINE: a variable
// is written once where its node is defined, so the line it opens is the line
// the reader's eye should land on.
const Graph = ({ penman, focus }) => {
  const marked = new Set(focus || []);
  return (
    <pre className="mt-1.5 overflow-x-auto whitespace-pre rounded bg-background/60 p-2 font-mono text-xs leading-5">
      {penman.split('\n').map((line, i) => {
        const cited = [...marked].some((v) => line.includes(`(${v} /`));
        return (
          <div
            key={i}
            data-cited={cited ? '' : undefined}
            className={cn('px-1', cited && 'rounded bg-highlight font-medium')}
          >
            {line}
          </div>
        );
      })}
    </pre>
  );
};

// The words with their numbers, and the gloss lines that line up with them.
// A line with a different number of items is a sentence-level one, so it is
// written out under the table rather than forced into a column.
const Words = ({ c }) => {
  const words = c.words || [];
  const perWord = (c.lines || []).filter((l) => (l.items || []).length === words.length);
  const loose = (c.lines || []).filter((l) => (l.items || []).length !== words.length);
  return (
    <div className="mt-1.5 overflow-x-auto">
      <table className="border-separate border-spacing-0 whitespace-nowrap text-xs">
        <tbody>
          <tr>
            {words.map((w) => (
              <td key={w.index} className="px-1.5 text-[11px] leading-5 text-muted-foreground">
                {w.index}
              </td>
            ))}
          </tr>
          <tr>
            {words.map((w) => (
              <td key={w.index} className="px-1.5 align-top font-text leading-5">
                {w.text}
              </td>
            ))}
          </tr>
          {perWord.map((line) => (
            <tr key={line.header}>
              {line.items.map((item, i) => (
                <td
                  key={i}
                  className="px-1.5 align-top font-text leading-5 text-muted-foreground"
                  title={line.header}
                >
                  {item}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {loose.map((line) => (
        <div key={line.header} className="mt-1 text-xs text-muted-foreground">
          {line.header}: {line.items.join(' ')}
        </div>
      ))}
    </div>
  );
};

export const ExampleCard = ({ c, projectId }) => {
  // The model's choice opens the card; the switch is the reader's.
  const [view, setView] = useState(VIEWS.some((v) => v.id === c.view) ? c.view : 'graph');

  // A sentence nobody has annotated has no graph to show, so that view is not
  // offered rather than offered and empty.
  const hasGraph = !!c.penman;
  const shown = view === 'graph' && !hasGraph ? 'words' : view;
  const offered = VIEWS.filter((v) => v.id !== 'graph' || hasGraph);

  return (
    <CitationFrame
      href={sentenceHref('', projectId, c)}
      title={citationTitle(c)}
      linkTitle={t('Open this document in the editor')}
      views={offered}
      shown={shown}
      onView={setView}
      text={c.text}
    >
      {shown === 'graph' ? <Graph penman={c.penman} focus={c.focus} /> : <Words c={c} />}
    </CitationFrame>
  );
};
