import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { ATTRIBUTES } from '../../../domain/format/inventory.js';
import { latticeFor, linesFor, valuesFor } from '../../../domain/lattices.js';
import { attrsToLine, focusValue, readAttrLine } from './pickers.js';
import { t } from '@ui/lib/i18n.js';

// The attributes with a value set, in the order the picker lists them.
// `:modal-strength` is last and marked: UMR 1.0 moved modality into the
// document graph, and the Validation tab warns on the attribute. It stays for
// what an import carried.
const PICKED = [
  ':aspect',
  ':polarity',
  ':mode',
  ':refer-person',
  ':refer-number',
  ':refer-definiteness',
  ':degree',
  ':polite',
  ':modal-strength',
].filter((rel) => ATTRIBUTES[rel]);
const DEPRECATED = new Set([':modal-strength']);

// The attribute picker, floating under a node. One row per attribute with a
// value set: a lattice from coarse to fine where the guidelines draw one
// (aspect, person, number), a list otherwise. Every pick writes at once and
// the picker stays open, so a node's attributes are set in one visit. What
// has no set (`:quant`, `:wiki`, `:op1`) is a text line at the bottom.
//
// Keys: arrows move between values and lines, Enter or Space picks the
// focused one, Backspace clears the focused row, Escape closes. Focus leaving
// the picker closes it too, and so does a click outside it. Both write the
// text line first, and a line the file cannot hold keeps the picker open with
// the reason. Escape gives the line up.
export function AttributePopover({
  nodeId,
  width = 470,
  attrs,
  sets,
  relationProblem,
  valueProblem,
  onChange,
  onClose,
}) {
  const rootRef = useRef(null);
  // Closed: the block takes focus back to the node in the same task, and the
  // blur that makes is not the reader leaving. Escape writes no typed line.
  const closedRef = useRef(false);
  const close = () => {
    closedRef.current = true;
    onClose();
  };
  const place = usePlacement(nodeId, width);
  const byRel = useMemo(() => new Map(attrs.map((a) => [a.rel, a])), [attrs]);
  const rows = useMemo(
    () =>
      PICKED.map((rel) => {
        const values = valuesFor(rel, sets);
        const lattice = latticeFor(rel, values);
        const current = byRel.get(rel)?.value ?? null;
        const lines = lattice
          ? linesFor(lattice, current)
          : [{ values, on: values.includes(current) ? current : null }];
        return { rel, current, lines };
      }),
    [byRel, sets],
  );
  // The attributes outside the rows, as one editable line.
  const others = useMemo(() => attrs.filter((a) => !PICKED.includes(a.rel)), [attrs]);
  const [otherLine, setOtherLine] = useState(() => attrsToLine(others));
  const [problem, setProblem] = useState(null);
  // The line as typed, for a listener on the document, which would otherwise
  // read it as it was when the listener was added.
  const lineRef = useRef(otherLine);
  // The line last written, so the leaving that follows an Enter or a blur
  // does not write it again before `attrs` comes back with it.
  const writtenRef = useRef(null);
  // Whether the line holds an edit not yet written: a refused one, or one
  // still being typed. A row's pick changes `attrs` but not the line, and
  // resetting the line then dropped a refused one while its reason showed.
  const dirtyRef = useRef(false);
  const storedLine = attrsToLine(others);
  useEffect(() => {
    writtenRef.current = null;
  }, [others]);
  useEffect(() => {
    if (dirtyRef.current) return;
    setOtherLine(storedLine);
    lineRef.current = storedLine;
  }, [storedLine]);

  // Focus lands on the first row's chosen value, or its first value: never
  // on a row's clear button, where Enter would clear the value.
  useEffect(() => {
    focusValue(rootRef.current);
  }, []);

  // A pointer down anywhere else closes it, and so does Escape wherever focus
  // is. Focus can leave without a blur: a clear button removes itself when
  // its row empties, and focus falls to the page, where no key reached this
  // and a click on another node left it open, writing to the first.
  useEffect(() => {
    const onPointerDown = (e) => {
      if (rootRef.current?.contains(e.target) || leave()) return;
      // Refused: the picker stays with the reason, and the canvas does not
      // act on the pointer down, so no drag starts there.
      e.preventDefault();
      e.stopPropagation();
    };
    const onKey = (e) => {
      if (e.key === 'Escape' && !rootRef.current?.contains(document.activeElement)) onClose();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  // A value replaces the attribute's, keeping the others in their order.
  const set = (rel, value) => {
    const kept = attrs.filter((a) => a.rel !== rel);
    onChange(value == null ? kept : [...kept, { rel, value }]);
  };
  // Nothing is written from a line the file cannot hold, and the line stays
  // as it was typed with the reason under it. Silently keeping what a scanner
  // could pick out of it dropped half of `:wiki Barack Obama`, and read
  // `quant 4`, a forgotten colon, as no attributes at all, which deleted the
  // one it was typed over.
  // Whether the line is written or needs no writing: false when it is refused.
  const commitOthers = () => {
    const line = lineRef.current.trim();
    const { attrs: next, problem: why } = readAttrLine(line, relationProblem, valueProblem);
    setProblem(why || null);
    if (why) return false;
    dirtyRef.current = false;
    if (attrsToLine(next) === storedLine || line === writtenRef.current) return true;
    // A row's attribute typed here replaces the row's value, as a pick on the
    // row does, and the line keeps only what has no row (H3-8-3).
    const typed = new Set(next.filter((a) => PICKED.includes(a.rel)).map((a) => a.rel));
    const rowValues = [...typed].map((rel) => next.findLast((a) => a.rel === rel));
    const lineOnly = next.filter((a) => !PICKED.includes(a.rel));
    const rest = attrsToLine(lineOnly);
    writtenRef.current = rest;
    setOtherLine(rest);
    lineRef.current = rest;
    onChange([
      ...attrs.filter((a) => PICKED.includes(a.rel) && !typed.has(a.rel)),
      ...rowValues,
      ...lineOnly,
    ]);
    return true;
  };
  // Leaving by a click outside or by focus going elsewhere: the line is
  // written first, and a refused one keeps the picker open. Read through a
  // ref, since the document's listener is added once.
  const leaveRef = useRef(null);
  leaveRef.current = () => {
    if (closedRef.current) return true;
    if (!commitOthers()) return false;
    close();
    return true;
  };
  const leave = () => leaveRef.current();

  // Roving focus over the value buttons, by the line they sit on.
  const move = (from, dLine, dCol) => {
    const root = rootRef.current;
    const lines = [...root.querySelectorAll('[data-line]')];
    const lineIndex = lines.findIndex((l) => l.contains(from));
    if (lineIndex < 0) return;
    const buttons = (line) => [...line.querySelectorAll('button')];
    const col = buttons(lines[lineIndex]).indexOf(from);
    const target = lines[Math.max(0, Math.min(lines.length - 1, lineIndex + dLine))];
    const row = buttons(target);
    const next = row[Math.max(0, Math.min(row.length - 1, dLine ? col : col + dCol))];
    next?.focus();
  };

  const onKeyDown = (e) => {
    // The canvas listens for keys too: none of these are its.
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.target.tagName === 'INPUT') return;
    const arrows = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
    if (arrows[e.key]) {
      e.preventDefault();
      move(e.target, ...arrows[e.key]);
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      const rel = e.target.closest('[data-rel]')?.dataset.rel;
      if (rel && byRel.has(rel)) {
        e.preventDefault();
        set(rel, null);
      }
    }
  };

  // In a PORTAL: the canvas scrolls sideways, so it clips anything taller
  // than the graph, and this is taller than a node near the foot of a
  // sentence. Fixed to the node's place on screen, above it when there is no
  // room below, and never taller than the room it has.
  //
  // Hand-placed rather than through the shared Popover: this opens from the
  // node's menu as often as not, and two focus managers in one gesture had
  // the menu's closing dismiss the picker before it could be used.
  return createPortal(
    <div
      ref={rootRef}
      className="umr-attr-popover"
      style={{ ...place, width: `${width}px` }}
      role="dialog"
      aria-label={t('Attributes')}
      // A portal's events still bubble through the React tree, so the canvas
      // below would see these.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        if (!rootRef.current?.contains(e.relatedTarget)) leave();
      }}
    >
      {rows.map((row) => (
        <div key={row.rel} className="umr-attr-row" data-rel={row.rel}>
          <div className="umr-attr-label">
            <span>{row.rel.slice(1)}</span>
            {row.current != null && (
              <button
                type="button"
                className="umr-attr-clear"
                tabIndex={-1}
                aria-label={t('Clear {name}', { name: row.rel.slice(1) })}
                onClick={(e) => {
                  // The button goes with the value, and so do the finer
                  // lines under it, so focus goes to the row's first value.
                  e.currentTarget.closest('[data-rel]')?.querySelector('.umr-attr-value')?.focus();
                  set(row.rel, null);
                }}
              >
                <X size={11} />
              </button>
            )}
            {DEPRECATED.has(row.rel) && (
              <span className="umr-attr-deprecated">{t('deprecated')}</span>
            )}
          </div>
          <div className="umr-attr-lines">
            {row.lines.map((line, i) => (
              <div key={i} className="umr-attr-line" data-line>
                {line.values.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className="umr-attr-value"
                    aria-pressed={value === row.current}
                    data-on-path={value === line.on && value !== row.current ? '' : undefined}
                    onClick={() => set(row.rel, value)}
                  >
                    {value}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      ))}
      <div className="umr-attr-row">
        <div className="umr-attr-label">
          <span>{t('other')}</span>
        </div>
        <input
          className="umr-attr-other"
          value={otherLine}
          placeholder=':quant 3 :wiki "Q42"' // i18n-ignore: an example of PENMAN, written as typed
          spellCheck={false}
          aria-invalid={problem ? true : undefined}
          onChange={(e) => {
            setOtherLine(e.target.value);
            lineRef.current = e.target.value;
            dirtyRef.current = true;
            setProblem(null);
          }}
          onBlur={() => closedRef.current || commitOthers()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitOthers();
            }
          }}
        />
      </div>
      {problem && (
        <div className="umr-attr-problem" role="alert">
          {problem}
        </div>
      )}
      <div className="umr-attr-hint">
        {t('Arrows to move, Enter to pick, Backspace to clear the row, Escape to close.')}
      </div>
    </div>,
    document.body,
  );
}

// Where the picker sits: under the node it is about, or over it when the
// room below is the smaller half, capped to the space it has either way.
// Recomputed while it is open, since the page and the canvas both scroll.
function usePlacement(nodeId, width) {
  // Measured in a LAYOUT effect, so the placeholder below never paints.
  // It must not be hidden in the meantime: a hidden element cannot take
  // focus, and the picker focuses a value of its first row as it opens.
  const [place, setPlace] = useState({ position: 'fixed', left: 0, top: 0 });
  useLayoutEffect(() => {
    const measure = () => {
      const el = nodeId && document.querySelector(`[data-node-id="${CSS.escape(nodeId)}"]`);
      const r = el?.getBoundingClientRect();
      if (!r) return;
      const gap = 6;
      const margin = 8;
      const below = window.innerHeight - r.bottom - margin;
      const above = r.top - margin;
      const goesBelow = below >= above;
      // Never past either edge: at a phone's width the right-hand clamp alone
      // put it at a negative left, cutting off the row names.
      const room = window.innerWidth - 2 * margin;
      setPlace({
        position: 'fixed',
        left: `${Math.round(Math.max(margin, Math.min(r.left, window.innerWidth - Math.min(width, room) - margin)))}px`,
        maxWidth: `${room}px`,
        [goesBelow ? 'top' : 'bottom']: `${Math.round(
          goesBelow ? r.bottom + gap : window.innerHeight - r.top + gap,
        )}px`,
        maxHeight: `${Math.round(Math.max(160, (goesBelow ? below : above) - gap))}px`,
        overflowY: 'auto',
      });
    };
    measure();
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [nodeId, width]);
  return place;
}
