import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@ui/lib/utils';
import { CitationFrame } from '@ui/components/assistant/CitationFrame.jsx';
import { centeredScrollLeft } from '@ui/components/assistant/citations.js';
import { citationTitle, sentenceHref } from './cite.js';
import { layout } from './depTree.js';
import { msg, t } from '@ui/lib/i18n.js';

// A cited sentence as UD draws it, as a tree or as its CoNLL-U rows. The model
// says which one with view= on its cite tag, and the reader can switch: the
// model's choice is a starting point, not a decision taken away from them.
//
// A tree opens on the relations the citation named, over the whole sentence.
// All of them at once is the switch under it.
//
// There was a third view, a grid of the two or three columns the model named
// in fields=. It was the CoNLL-U table minus some columns, chosen by the model
// for a reader who could not choose differently, so it went (Luke's call).

// The labels are messages, shown through t().
const VIEWS = [
  { id: 'tree', label: msg('Tree') },
  { id: 'table', label: 'CoNLL-U' }, // i18n-ignore: a format name
];

const DepTree = ({ c, tree }) => {
  if (!tree.words.length) return null;
  // What a long sentence has to be scrolled to: the words the citation marked,
  // and the head each of their relations comes from. Taken from the marks
  // rather than from what is drawn, so revealing the rest does not move it.
  const marked = new Set();
  tree.words.forEach((w, i) => w.focus && marked.add(i));
  tree.arcs.forEach((a) => {
    if (tree.words[a.to]?.focus && a.from !== undefined) marked.add(a.from);
  });
  return (
    <svg
      width={tree.width}
      height={tree.height}
      viewBox={`0 0 ${tree.width} ${tree.height}`}
      role="img"
      aria-label={t('Dependency tree for sentence {sentence}', { sentence: c.sentence })}
    >
      {/* Arcs first, then every label, as the editor's tree does: SVG has no
          z-index, so paint order is what keeps a label from being drawn over
          by an arc running above the one it belongs to. */}
      {tree.arcs.map((a, i) => (
        <g key={i} className="text-muted-foreground">
          <path d={a.d} fill="none" stroke="currentColor" strokeWidth="1" opacity="0.7" />
          {/* The arrowhead sits on the dependent: which way a relation points
              is most of what a tree says. */}
          <path
            d={`M ${a.tipX - 3} ${tree.baseY - 5} L ${a.tipX} ${tree.baseY} L ${a.tipX + 3} ${tree.baseY - 5} Z`}
            fill="currentColor"
            opacity="0.7"
          />
        </g>
      ))}
      {tree.arcs.map((a, i) =>
        a.deprel ? (
          <text
            key={i}
            x={a.labelX}
            y={a.labelY}
            textAnchor="middle"
            fontSize="9"
            fill="currentColor"
            className="text-primary"
          >
            {a.deprel}
          </text>
        ) : null,
      )}
      {tree.words.map((w, i) => (
        <text
          key={i}
          x={w.x}
          y={tree.baseY + 12}
          textAnchor="middle"
          fontSize="11"
          fill="currentColor"
          data-cited={marked.has(i) ? '' : undefined}
          className={cn(w.focus ? 'font-bold text-primary' : 'text-foreground')}
        >
          {w.form}
        </text>
      ))}
    </svg>
  );
};

const Table = ({ c, columns, scroller }) => (
  <div ref={scroller} className="mt-1.5 overflow-x-auto">
    <table className="border-separate border-spacing-0 whitespace-nowrap text-xs">
      <thead>
        <tr>
          {columns.map((col) => (
            <th
              key={col}
              scope="col"
              className="px-1.5 text-left align-bottom text-[11px] font-normal leading-5 text-muted-foreground"
            >
              {col}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {(c.rows || []).map((r, i) => (
          <tr key={i}>
            {columns.map((col, j) => (
              <td
                key={col}
                data-cited={r.focus && j === 0 ? '' : undefined}
                className={cn(
                  'px-1.5 align-top leading-5',
                  r.token && 'text-muted-foreground',
                  r.focus && (r.token ? 'bg-highlight/50' : 'bg-highlight'),
                  r.focus && j === 0 && 'rounded-l',
                  r.focus && j === columns.length - 1 && 'rounded-r',
                )}
              >
                {r[col]}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

export const ExampleCard = ({ c, projectId }) => {
  const columns = c.columns || [];
  // The model's choice opens the card; the switch is the reader's.
  // A conversation from before a view was retired still carries its name.
  const [view, setView] = useState(VIEWS.some((v) => v.id === c.view) ? c.view : 'table');
  // The relations the citation named, until the reader asks for the rest.
  const [allArcs, setAllArcs] = useState(false);
  const scroller = useRef(null);
  const tree = useMemo(
    () => layout(c.rows || [], { maxHeight: 150, all: allArcs }),
    [c.rows, allArcs],
  );

  // A sentence nobody has parsed has no tree to draw, so that view is not
  // offered rather than offered and empty.
  const hasTree = (c.rows || []).some((r) => !r.token && r.head !== '' && r.head != null);
  const shown = view === 'tree' && !hasTree ? 'table' : view;
  const offered = VIEWS.filter((v) => v.id !== 'tree' || hasTree);

  // A wide table or a long sentence scrolls inside the card, so bring the
  // cited rows and the cited relations into view: centre them before the card
  // is painted (only the card scrolls, never the page).
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box || box.scrollWidth <= box.clientWidth) return;
    const marks = [...box.querySelectorAll('[data-cited]')].map((m) => m.getBoundingClientRect());
    if (!marks.length) return;
    const outer = box.getBoundingClientRect();
    const left = Math.min(...marks.map((r) => r.left)) - outer.left + box.scrollLeft;
    const right = Math.max(...marks.map((r) => r.right)) - outer.left + box.scrollLeft;
    box.scrollLeft = centeredScrollLeft(left, right, box.clientWidth, box.scrollWidth);
  }, [c, shown]);

  return (
    <CitationFrame
      href={sentenceHref('', projectId, c)}
      title={citationTitle(c)}
      linkTitle={t('Open this sentence in the editor')}
      views={offered}
      shown={shown}
      onView={setView}
      text={c.text}
    >
      {shown === 'tree' ? (
        <div className="mt-1.5">
          <div ref={scroller} className="overflow-x-auto">
            <DepTree c={c} tree={tree} />
          </div>
          {tree.hidden > 0 && (
            <div className="mt-1 flex justify-end">
              <button
                type="button"
                onClick={() => setAllArcs((on) => !on)}
                aria-pressed={allArcs}
                className={cn(
                  'rounded border px-1.5 py-0.5 text-[11px]',
                  allArcs
                    ? 'bg-primary/15 font-medium text-foreground'
                    : 'bg-background text-muted-foreground hover:bg-muted',
                )}
              >
                {t('All relations')}
              </button>
            </div>
          )}
        </div>
      ) : (
        columns.length > 0 && <Table c={c} columns={columns} scroller={scroller} />
      )}
    </CitationFrame>
  );
};
