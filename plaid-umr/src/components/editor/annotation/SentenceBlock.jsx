import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { arrowStep } from '@ui/lib/bidi.js';
import { isImeKey } from '@ui/lib/chords.js';
import {
  curvePath,
  layoutSentence,
  revealShift,
  routeBetween,
  stageLeftOffset,
} from '../../../domain/umrLayout.js';
import { LINE_FAMILIES, lineFamily } from './docLines.js';
import { CANVAS_ACTIONS, keys } from '../../../lib/keymap.js';
import { whichInDirection } from '../../../lib/siblingMoves.js';
import { useCanvasMeasure } from './useCanvasMeasure.js';
import { UmrNode } from './UmrNode.jsx';
import { TokenRow } from './TokenRow.jsx';
import { InlineEditor } from './InlineEditor.jsx';
import { AttributePopover } from './AttributePopover.jsx';
import { NodeMenu } from './NodeMenu.jsx';
import { provMark } from './provMarks.js';
import { linkedEntries } from '../../../domain/vocabLexicon.js';
import { docTagsOf } from '../../../domain/sentenceGraph.js';
import { PenmanEditor } from './PenmanEditor.jsx';
import { conceptProblem } from '../../../domain/format/penman.js';
import { nodeUnderAttributeProblem } from '../../../domain/format/validate.js';
import {
  roleOptions,
  normalizeRole,
  conceptOptions,
  wordOptions,
  docRelationOptions,
  nodeOptions,
  focusValue,
} from './pickers.js';
import {
  DOC_CONSTANTS,
  MODAL_CONSTANTS,
  TEMPORAL_CONSTANTS,
  groupOfConstant,
} from '../../../domain/format/inventory.js';
import { followIds, stableKey } from '@ui/domain/pendingIds.js';
import { useFollowedState } from '@ui/hooks/useFollowedState.js';
import { SentenceComments } from '@ui/components/shared/SentenceComments';
import { SENTENCE_ACTION, SENTENCE_REVIEW } from '@ui/components/shared/sentenceActions.js';
import { cn } from '@ui/lib/utils.js';
import { Parentheses } from 'lucide-react';
import { AssistantMark } from '@ui/components/assistant/PlaidMarks.jsx';
import { CATEGORICAL, DYES } from '@ui/domain/dyes.js';
import './canvas.css';
import { t } from '@ui/lib/i18n.js';

// The margin to the left of every graph, where the document graph's
// constants are pinned, and how the constants stack in it.
// The margin column, and the air between its constants and the graph: a
// chip sitting flush against the root node was the whole of what made the
// top left of a block dense.
const MARGIN = 208;
const CONST_GAP = 28;
const CONST_STEP = 30;
const CONST_TOP = 16;
const ALWAYS_PINNED = ['author', 'root', 'document-creation-time'];

// The head on an edge, as a marker on its own path. Defined inside the
// block's SVG rather than once for the page, because the colors are custom
// properties of `.umr-block` and a marker elsewhere would not see them;
// hence ids carrying the block's own key.
const Arrow = ({ id, color }) => (
  <marker
    id={id}
    viewBox="0 0 8 8"
    refX="7"
    refY="4"
    markerWidth="5"
    markerHeight="5"
    orient="auto-start-reverse"
    markerUnits="strokeWidth"
  >
    <path d="M 0 1 L 7 4 L 0 7 z" fill={color} />
  </marker>
);

// A chain's color, from its index, cycling through the cloth's dyes (plaid-ui's
// categorical palette), which hold no red (an error), violet or amber (the
// machine's and the contributor's). Less the teal, which is the primary and
// lights the selection, and the madder, which is the coreference family.
const CHAIN_COLORS = CATEGORICAL.filter((c) => c !== DYES.teal && c !== DYES.madder);
const chainColor = (index) => CHAIN_COLORS[index % CHAIN_COLORS.length];

// The actions that need no focused node, and of them the two that walk the
// sentences, which work read-only too.
const SENTENCE_ACTIONS = ['canvas.nextSentence', 'canvas.previousSentence'];
const NO_NODE_ACTIONS = ['canvas.newRoot', ...SENTENCE_ACTIONS];

// Every option of a picker's list, groups flattened.
const flatItems = (options) => options.flatMap((o) => ('group' in o ? o.items : [o]));

// The whole document's nodes, read from the document at the moment of each
// lookup. A block renders again only when its own sentence does (the domain
// keeps an untouched sentence's object across versions), so a map handed down
// as a prop was a new one every version and re-rendered every block on the
// page, and a map kept from the block's last render would be stale by the
// time a key or a pick reads it. What the block DRAWS from other sentences
// (a far end's variable, concept, sentence, chain) is part of what makes its
// sentence a new object, so reading live never draws something stale.
const liveNodes = (doc) => ({
  get: (id) => doc.graph.nodesById.get(id),
  has: (id) => doc.graph.nodesById.has(id),
  values: () => doc.graph.nodesById.values(),
});

// How a node hangs from its parent, for its accessible name: "ARG0 of
// leave-02", and an inverse role reads on its own, "ARG0-of person".
const parentWords = (edge, nodesById) => {
  const parent = edge ? nodesById.get(edge.source) : null;
  if (!parent) return null;
  const role = edge.role.replace(/^:/, '');
  const name = parent.concept || parent.var;
  return /-of$/.test(role) ? `${role} ${name}` : t('{role} of {name}', { role, name });
};

// One sentence: the graph over its words. Nodes are HTML boxes placed by the
// layout, edges an SVG underlay of the same size, the token row beneath.
//
// Every gesture ends in one call on the document. What is in flight between
// two steps of a gesture (a dropped edge waiting for its role, a picked word
// waiting for its concept) lives in `editor` and `mode`, never in the
// document.
export const SentenceBlock = React.memo(function SentenceBlock({
  doc,
  sentence,
  // Jump to a node anywhere in the document. The canvas owns it, because the
  // node may be on a page that is not in the DOM yet.
  goToNode,
  // Focus the root of the sentence `step` places on from this one (1 or -1),
  // turning the page when it is on another. False when there is none. The
  // canvas owns it, for the same reason.
  goToSentence = null,
  direction = 'ltr',
  readOnly = true,
  frames = null,
  // The project's vocabularies as a lexicon (vocabLexicon.js).
  lexicon = null,
  problems = [],
  // Told which node of this block is active (hovered, or focused while the
  // block holds focus), so the canvas can draw what reaches other sentences.
  onActive = null,
  // The Comment action: the document's CommentStore (null at a past state,
  // or while none has loaded), the caption the thread is headed with, and
  // what the reader may do there.
  comments = null,
  commentAnchorLabel = null,
  canComment = false,
  canDeleteAnyComment = false,
  // Opens the assistant on this sentence. Absent where there is no assistant,
  // no room for its panel, or a past state is on screen.
  onAskAssistant = undefined,
}) {
  const confirm = useConfirm();
  const nodesById = useMemo(() => liveNodes(doc), [doc]);
  // Problems by the node they name, for the marks; the rest belong to the
  // sentence as a whole.
  const problemsByNode = useMemo(() => {
    const byVar = new Map();
    problems.forEach((p) => {
      if (!p.var) return;
      if (!byVar.has(p.var)) byVar.set(p.var, []);
      byVar.get(p.var).push(p);
    });
    const map = new Map();
    sentence.nodes.forEach((n) => {
      if (n.var && byVar.has(n.var)) map.set(n.id, byVar.get(n.var));
    });
    return map;
  }, [problems, sentence]);
  const errorCount = problems.filter((p) => p.level === 'error').length;
  const warningCount = problems.length - errorCount;
  const [showProblems, setShowProblems] = useState(false);
  // The list closes with its last problem: the toggle that would close it
  // goes then, and a problem coming back later does not reopen it unasked.
  useEffect(() => {
    if (!problems.length) setShowProblems(false);
  }, [problems.length]);
  // Text mode: the graph as PENMAN in place of the canvas until applied.
  const [textMode, setTextMode] = useState(false);
  const textModeRef = useRef(false);
  textModeRef.current = textMode;
  // Text typed and applied, back in text mode because the apply did not
  // land: refused, or after a conflict refused unsent.
  const [unapplied, setUnapplied] = useState(null);
  // An apply on its way: the editor stays mounted, out of sight, so one that
  // does not land brings back the same box, its undo history with it.
  const [parked, setParked] = useState(false);
  // Out of text mode, focus goes to the graph: the node focused before, else
  // the root, else the block. The textarea it was in is gone. The node is
  // read from the DOCUMENT, which already holds what the apply made, and not
  // from this render's sentence: a blank sentence's first graph has no root
  // here. The effect further down focuses it once it is drawn.
  const refocusRef = useRef(null);
  const leaveTextMode = () => {
    setTextMode(false);
    setUnapplied(null);
    const kept = focusedId && doc?.node?.(focusedId) ? focusedId : null;
    refocusRef.current = { id: kept || doc?.sentence?.(sentence.index)?.roots[0]?.id || null };
  };
  // Whether the text in text mode differs from the stored graph. Cancel and the
  // Text toggle both ask before a typed graph is dropped.
  const penmanDirtyRef = useRef(false);
  const askLeaveTextMode = async (dirty) => {
    if (dirty) {
      const ok = await confirm({
        title: t('Leave the text unapplied?'),
        description: t('Typed text is not stored.'),
        confirmLabel: t('Leave'),
        destructive: true,
        // Focus goes to the graph on Leave and to the text on Cancel, below,
        // not back to the Text toggle (H3-8-2).
        returnFocus: false,
      });
      if (!ok) {
        requestAnimationFrame(() => sectionRef.current?.querySelector('.umr-penman-text')?.focus());
        return;
      }
    }
    leaveTextMode();
  };
  // Text mode is an editor, so a read-only view has none: the History drawer's
  // past state kept one open, and its Apply wrote the past's plan into the
  // current document.
  useEffect(() => {
    if (readOnly) setTextMode(false);
  }, [readOnly]);
  const [focusedId, setFocusedId] = useFollowedState(null);
  const [hoveredId, setHoveredId] = useFollowedState(null);
  // Whether focus is in this block. `focusedId` outlives it, because the
  // block hands focus back to that node when an editor closes, but a node
  // shows as focused, with its lines, only while focus is here: otherwise
  // every block the annotator had clicked into kept a focused node lit.
  const [focusWithin, setFocusWithin] = useState(false);
  const sectionRef = useRef(null);
  // A blur to nothing keeps the block's focus (see onBlur below), so the
  // block that next takes focus has to be the one to end it: focus arriving
  // in ANOTHER block clears this one's. A portaled editor of this block's is
  // in no block and leaves it alone.
  useEffect(() => {
    if (!focusWithin) return undefined;
    const onFocusIn = (e) => {
      const block = e.target?.closest?.('.umr-block');
      if (block && block !== sectionRef.current) setFocusWithin(false);
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [focusWithin]);
  // The node menu: which node it is about and where it was asked for, in
  // graph coordinates.
  const [menu, setMenu] = useFollowedState(null);
  // The node the block last handed focus to, or that took it. The menu hands
  // focus back only after its exit animation, by which time the action it ran
  // may have moved focus on (a delete hands it to the parent), so it reads
  // this then and not the node it was opened on.
  const focusTargetRef = useRef(null);
  const takeFocus = useCallback(
    (id) => {
      focusTargetRef.current = id;
      setFocusedId(id);
    },
    [setFocusedId],
  );
  // How far the canvas has scrolled sideways, on the stage's own physical
  // axis (stageLeftOffset). The margin sticks to the visible left edge, so a
  // line to a constant ends where the chip is seen.
  const scrollerRef = useRef(null);
  const [scrollLeft, setScrollLeft] = useState(0);
  // A mode waits for a click: `{ kind: 'anchor' | 'move' | 'reentrancy' |
  // 'child', nodeId }`. Anchor mode also takes word numbers from the
  // keyboard: `typed` is the number so far, `missing` one the sentence does
  // not have. Move and second parent open a list of the sentence's nodes
  // beside the mode (`askTarget`), so a click or a pick ends them.
  const [mode, setMode] = useFollowedState(null);
  // An open editor: `{ kind, x, y, ... }`, see askRole and askNewNode.
  const [editor, setEditor] = useFollowedState(null);
  const editorRef = useRef(null);
  editorRef.current = editor;
  // A mode waits for a click in THIS sentence: focus arriving in another
  // block ends it, or a later click here carried out a move asked for before
  // the annotator went elsewhere.
  useEffect(() => {
    if (!mode) return undefined;
    const onFocusIn = (e) => {
      const block = e.target?.closest?.('.umr-block');
      if (block && block !== sectionRef.current) setMode(null);
    };
    // A word takes no focus, so a click on another sentence's word left this
    // mode on with focus on the page body, where Escape never reached it and
    // only Done could end it.
    const onPointerDown = (e) => {
      if (!sectionRef.current?.contains(e.target)) setMode(null);
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [mode, setMode]);
  // A drag in progress: `{ kind: 'edge' | 'move', sourceId, edgeId, x, y, over }`.
  const [drag, setDrag] = useFollowedState(null);
  const dragRef = useRef(null);
  // Whether the last press on the graph began on empty space.
  const pressedEmptyRef = useRef(false);
  // Whether that press came with an editor or the menu open.
  const pressedWithEditorRef = useRef(false);
  // Measured again whenever the sentence is a new object, which is whenever
  // anything it draws has changed.
  const { canvasRef, wordRef, nodeRef, nodeRefs, columns, sizes } = useCanvasMeasure(sentence);

  const layout = useMemo(() => {
    const first = sentence.words[0];
    return layoutSentence(
      sentence,
      nodesById,
      {
        columns,
        sizes,
        sentenceX: first ? (columns.get(first.id)?.x ?? 40) : 40,
      },
      { direction },
    );
  }, [sentence, nodesById, columns, sizes, direction]);

  // A sentence with no words (its tokens cleared in IGT) has no columns to
  // wait for: its nodes are all unaligned, and are placed from the
  // sentence's start once their boxes are.
  const measured = columns.size >= sentence.words.length;
  // A node wider than its word overhangs the first or last column, and a
  // re-entrant edge can bow out past both. The stage is padded by the
  // overhang, which moves the words and the graph together and so changes no
  // measurement. On the right that has to be padding too and not a wider
  // graph: an RTL word row fills the stage and sits against its right edge,
  // so a wider stage moved the first word, its node, and so the width, for
  // ever (#63).
  const width = Math.ceil(layout.right + 16);
  const pad = Math.ceil(-layout.left);
  let wordsRight = 0;
  columns.forEach((c) => {
    wordsRight = Math.max(wordsRight, c.right);
  });
  const padRight = measured ? Math.max(0, width - Math.ceil(wordsRight)) : 0;
  // An RTL canvas opens at its right edge, so it starts a whole overflow
  // width along the stage before anything is scrolled, and the width changes
  // as the graph is laid out.
  useLayoutEffect(() => {
    if (scrollerRef.current) setScrollLeft(stageLeftOffset(scrollerRef.current, direction));
  }, [direction, width, pad, padRight]);

  // A focused node that the last edit removed is no longer focused.
  useEffect(() => {
    if (focusedId && !nodesById.has(focusedId)) setFocusedId(null);
  }, [focusedId, nodesById, sentence, setFocusedId]);

  // Focus back into the box when a refused apply brings it back.
  const boxFocusRef = useRef(false);
  useEffect(() => {
    if (!textMode || !boxFocusRef.current) return;
    boxFocusRef.current = false;
    sectionRef.current?.querySelector('.umr-penman-text')?.focus();
  });

  // Focus back from text mode (leaveTextMode). A node the document has and
  // this block has not drawn yet is waited for. With none, or once it has
  // gone (a refused apply taken back), focus rests in the block.
  useEffect(() => {
    const want = refocusRef.current;
    if (!want || textMode) return;
    const el = want.id ? nodeRefs.current.get(followIds(want.id)) : null;
    if (want.id && !el && doc?.node?.(want.id)) return;
    refocusRef.current = null;
    if (el) el.focus();
    else restFocus();
  });

  const shownFocusId = focusWithin ? focusedId : null;
  const active = hoveredId || shownFocusId;
  const activeNode = active ? nodesById.get(active) : null;
  useEffect(() => {
    if (!onActive) return undefined;
    onActive(sentence.index, active);
    return () => onActive(sentence.index, null);
  }, [onActive, sentence.index, active]);

  // The document lane. Constants pinned in the margin: the three every
  // document has, plus any this sentence's triples name. A triple with a
  // constant at one end or both ends in this sentence is drawn here, one
  // reaching another sentence is drawn by the canvas across the blocks, and
  // one between two constants (`root :modal author`), which belongs to no
  // node, is listed under the graph.
  const lane = useMemo(() => {
    const names = [...ALWAYS_PINNED];
    const triples = sentence.triples || [];
    triples.forEach((tr) => {
      [tr.source, tr.target].forEach((id) => {
        const n = nodesById.get(id);
        if (n?.constant && !names.includes(n.var)) names.push(n.var);
      });
    });
    const constants = names.map((name, i) => ({
      name,
      node: doc?.constantNode?.(name) || null,
      y: CONST_TOP + i * CONST_STEP,
      used: triples.some((tr) => {
        const a = nodesById.get(tr.source);
        const b = nodesById.get(tr.target);
        return (a?.constant && a.var === name) || (b?.constant && b.var === name);
      }),
    }));
    const constY = new Map(constants.map((c) => [c.name, c.y]));
    const drawn = [];
    const listed = [];
    triples.forEach((tr) => {
      const a = nodesById.get(tr.source);
      const b = nodesById.get(tr.target);
      if (!a || !b) return;
      const here = (n) => !n.constant && n.sentence === sentence.index;
      if ((a.constant && here(b)) || (b.constant && here(a))) {
        drawn.push({
          ...tr,
          kind: 'margin',
          node: a.constant ? b : a,
          constant: a.constant ? a : b,
        });
      } else if (here(a) && here(b)) {
        drawn.push({ ...tr, kind: 'inner', a, b });
      } else if (a.constant && b.constant) {
        listed.push({ ...tr, a, b });
      }
    });
    return { constants, constY, drawn, listed };
  }, [sentence, nodesById, doc]);

  // The graph is at least as tall as the margin's column: the constants, and
  // under them the triples between two constants.
  const listedTop = CONST_TOP + lane.constants.length * CONST_STEP;
  const stageHeight = Math.max(layout.height, listedTop + lane.listed.length * CONST_STEP + 8);

  // The document edges of the ACTIVE node, in STAGE coordinates (the
  // margin's origin). At rest the document level is tags on the nodes and
  // nothing else: every triple drawn as a curve, on a long sentence, was the
  // tangle. Focus or hover a node and its own relations light up, a line to
  // the margin constant or to the other node, unlabeled. A relation to
  // another sentence is the canvas's to draw (CrossLinks.jsx).
  const docEdges = useMemo(() => {
    if (!measured || !active) return [];
    const dx = MARGIN + pad;
    return lane.drawn
      .map((triple) => {
        const tr = { ...triple, family: lineFamily(triple, nodesById) };
        if (tr.kind === 'margin') {
          if (tr.node.id !== active) return null;
          const p = layout.nodes.get(tr.node.id);
          if (!p) return null;
          const x1 = p.x - p.width / 2 + dx;
          const y1 = p.y + p.height / 2;
          const x2 = MARGIN - CONST_GAP + scrollLeft;
          const y2 = lane.constY.get(tr.constant.var) + 11;
          const k = Math.max(24, Math.abs(x1 - x2) / 2);
          // Drawn in the triple's own direction, so the head at the far end
          // points where the relation does. Nearly every one of these runs
          // FROM the constant (`author :full-affirmative x`).
          const fromNode = tr.source === tr.node.id;
          return {
            ...tr,
            path: fromNode
              ? `M ${x1} ${y1} C ${x1 - k} ${y1}, ${x2 + k} ${y2}, ${x2} ${y2}`
              : `M ${x2} ${y2} C ${x2 + k} ${y2}, ${x1 - k} ${y1}, ${x1} ${y1}`,
          };
        }
        if (tr.a.id !== active && tr.b.id !== active) return null;
        const pa = layout.nodes.get(tr.a.id);
        const pb = layout.nodes.get(tr.b.id);
        if (!pa || !pb) return null;
        // No label on the line: each end wears the relation as a tag.
        if (pa.row === pb.row) {
          // One row: a dip under it, as a re-entrant edge takes.
          const curve = routeBetween(pa, pb, layout.nodes, {}, [tr.a.id, tr.b.id]);
          return { ...tr, path: curvePath(curve, dx) };
        }
        // Rows apart: the short S from the side facing the other node to the
        // side facing back, a quarter in from the right, clear of where the
        // tree edges meet the box. Boxes are opaque, so a box in the way hides
        // the line rather than being crossed by it, and a detour round every
        // box made a transient line a long swoop across the whole graph.
        const x1 = pa.x + pa.width / 4 + dx;
        const x2 = pb.x + pb.width / 4 + dx;
        const down = pb.y > pa.y;
        const y1 = down ? pa.y + pa.height : pa.y;
        const y2 = down ? pb.y : pb.y + pb.height;
        const k = Math.max(24, Math.abs(y2 - y1) / 2) * (down ? 1 : -1);
        return {
          ...tr,
          path: `M ${x1} ${y1} C ${x1} ${y1 + k}, ${x2} ${y2 - k}, ${x2} ${y2}`,
        };
      })
      .filter(Boolean);
  }, [lane, layout, measured, pad, active, scrollLeft, nodesById]);

  // The document triples of each node, as tags: the triple with the node's
  // own variable left out, `author :full-affirmative`, `:before s3b` on the
  // source and `s3d :before` on the target, whichever sentence the other
  // end is in.
  // Each tag carries its triple's provenance mark (provMarks.js).
  const docTagsByNode = useMemo(() => {
    const map = new Map();
    sentence.nodes.forEach((n) => {
      const meta = new Map(
        [...(n.docOut || []), ...(n.docIn || [])].map((tr) => [tr.id, tr.metadata]),
      );
      const tags = docTagsOf(n, nodesById).map((tr) => {
        const prov = provMark(meta.get(tr.id));
        return { ...tr, prov: prov.mark, provTitle: prov.title };
      });
      if (tags.length) map.set(n.id, tags);
    });
    return map;
  }, [sentence, nodesById]);
  // The provenance of each edge of the sentence, for its relation label.
  const edgeProv = useMemo(
    () => new Map(sentence.edges.map((e) => [e.id, provMark(e.metadata)])),
    [sentence],
  );

  // The chain chip of each node, as one object per node for as long as the
  // chains stay as they are, so a memoized node is not drawn again for a new
  // but equal one.
  const chains = doc?.graph?.chains;
  const chainByNode = useMemo(() => {
    const map = new Map();
    sentence.nodes.forEach((node) => {
      const chain = node.chain == null ? null : chains?.[node.chain];
      if (chain) {
        map.set(node.id, {
          index: chain.index,
          color: chainColor(chain.index),
          size: chain.nodes.length,
        });
      }
    });
    return map;
  }, [sentence, chains]);
  const onChainClick = (index, nodeId) => {
    const chain = doc.graph.chains[index];
    if (!chain) return;
    const i = chain.nodes.indexOf(nodeId);
    goToNode(chain.nodes[(i + 1) % chain.nodes.length]);
  };
  const litWords = useMemo(() => new Set(activeNode?.wordIds || []), [activeNode]);
  const anchoredWords = useMemo(
    () => new Set(sentence.nodes.flatMap((n) => n.wordIds || [])),
    [sentence],
  );

  // ----- navigation -----

  const focusNode = useCallback(
    (id) => {
      if (!id) return;
      takeFocus(id);
      const el = nodeRefs.current.get(followIds(id));
      if (!el) return;
      el.focus();
      // Clear of the lane: focus alone leaves a node that is partly on
      // screen where it is, and that part may be under the lane.
      const canvas = scrollerRef.current;
      if (!canvas?.clientWidth) return;
      const pad = parseFloat(getComputedStyle(canvas).paddingLeft) || 0;
      const shift = revealShift(
        el.getBoundingClientRect(),
        canvas.getBoundingClientRect(),
        pad + MARGIN - CONST_GAP,
      );
      if (shift) canvas.scrollLeft += shift;
    },
    [nodeRefs, takeFocus],
  );

  // A node just made is in the document before React has drawn it, so its
  // element exists only from the next frame. Not from a box the person has
  // gone on to type in, another sentence's among them: its blur would write
  // what it holds (H3-9-3).
  const focusWhenDrawn = ({ nodeId }) =>
    requestAnimationFrame(() => {
      if (document.activeElement?.matches?.('input, textarea')) return;
      focusNode(nodeId);
    });

  const treeEdgeInto = (id) => {
    const node = nodesById.get(id);
    if (!node) return null;
    // Inside this block only. After another app splits a sentence, a node's
    // one remaining parent can be in the other half, and following it moved
    // focus to a node this block does not draw while the ring stayed here:
    // the next key then edited that far node.
    const here = (e) => layout.nodes.has(e.source);
    return (
      node.in.find((e) => layout.tree.treeEdgeIds.has(e.id) && here(e)) ||
      node.in.find(here) ||
      null
    );
  };
  // A node's children in READING order, as `rowNeighbor` below: ArrowDown
  // goes to the first child a reader meets, the rightmost in an RTL sentence.
  const treeChildren = (id) => {
    const sign = direction === 'rtl' ? -1 : 1;
    return (nodesById.get(id)?.out || [])
      .filter((e) => layout.tree.treeEdgeIds.has(e.id))
      .map((e) => e.target)
      .sort((a, b) => sign * ((layout.nodes.get(a)?.x ?? 0) - (layout.nodes.get(b)?.x ?? 0)));
  };
  // The next node along the row in READING order, which is the x order in an
  // LTR sentence and its reverse in an RTL one: the words run right to left
  // and the nodes are placed over them. `arrowStep` says which way a key
  // means to go, so the two have to answer in the same order.
  const rowNeighbor = (id, step) => {
    const me = layout.nodes.get(id);
    if (!me) return null;
    const sign = direction === 'rtl' ? -1 : 1;
    const row = [...layout.nodes.entries()]
      .filter(([, p]) => p.row === me.row)
      .sort((a, b) => sign * (a[1].x - b[1].x))
      .map(([nid]) => nid);
    const i = row.indexOf(id);
    return row[i + step] || null;
  };

  // ----- editors -----

  const positionBelow = (nodeId) => {
    const p = layout.nodes.get(nodeId);
    return p ? { x: p.x - 110, y: p.y + p.height + 6 } : { x: 16, y: 16 };
  };
  const positionAtLabel = (edgeId) => {
    const e = layout.edges.find((x) => x.id === edgeId);
    return e ? { x: e.label.x - 90, y: e.label.y - 12 } : { x: 16, y: 16 };
  };
  // Closing an editor hands focus straight back to the node, before any
  // write is awaited: the next key may come sooner than the server does.
  //
  // Unless focus has already gone somewhere: an editor closed by a click on
  // another node, in this sentence or another, must not pull focus back
  // from it. An editor that simply went (Enter, Escape, a click on empty
  // canvas) leaves focus on nothing.
  //
  // Every lookup of a node's element goes through `followIds`: the node made
  // a moment ago may have its server id by the time the lookup runs, and its
  // element is kept under that one.
  //
  // When focus is still in the editor (Enter, Escape), it moves at once, in
  // the same task as the key: a tick later, a key typed straight after
  // Enter went to the page. The editor has already committed or cancelled
  // by then, so the blur this causes does nothing.
  const closeEditor = () => {
    setEditor(null);
    if (!focusedId) {
      // An editor opened with no node focused (`n` on an empty sentence, a
      // double-click on empty space) hands focus back to where it came from.
      if (document.activeElement?.closest?.('.umr-inline-editor')) restFocus();
      return;
    }
    if (document.activeElement?.closest?.('.umr-inline-editor')) {
      nodeRefs.current.get(followIds(focusedId))?.focus();
    }
    setTimeout(() => {
      const now = document.activeElement;
      if (now && now !== document.body) return;
      nodeRefs.current.get(followIds(focusedId))?.focus();
    }, 0);
  };

  // The role for an edge about to exist (`sourceId` and `targetId`, or a
  // `newNode` still to be made), or for an existing one (`edgeId`).
  const askRole = (pending, at) =>
    setEditor({ kind: 'role', pending, ...at, value: pending.edgeId ? pending.role : '' });

  // The concept for a node about to exist: a word of the sentence, picked by
  // its number, or any concept typed. Then its role, unless it has no parent
  // or the role is known (`role`, a child opened again after a refusal).
  const askNewNode = (parentId, wordIds, at, initial = '', role = undefined) =>
    setEditor({ kind: 'new', parentId, wordIds, ...at, value: initial, role });

  // A document-level triple about to exist (`triple: { source, target,
  // group }`, either end a node id or a constant's name), or an existing one
  // (`tripleId`).
  const askDocRole = (pending, at) =>
    setEditor({ kind: 'docRole', pending, ...at, value: pending.tripleId ? pending.role : '' });

  // Pick the other end of a document-level relation: a constant or a node
  // anywhere in the document.
  const askPick = (group, nodeId) =>
    setEditor({ kind: 'pick', group, nodeId, ...positionBelow(nodeId), value: '' });

  // A typed edit the server refused once it was shown (someone changed this
  // sentence meanwhile): its editor opens again with what was typed, when
  // what it was for is still there, no other editor or text mode is open
  // and focus has not gone to another part of the page. The refusal has
  // already put the stored graph back on the canvas.
  const offerAgain = (reopen) => () => {
    if (editorRef.current || textModeRef.current) return;
    const active = document.activeElement;
    if (active && active !== document.body && !sectionRef.current?.contains(active)) return;
    const next = reopen();
    if (next) setEditor(next);
  };
  // A new node's concept, again: under its parent while that is there, on
  // the words of it still in the sentence, with the vocabulary entry it was
  // picked from and the relation typed for it.
  const newNodeAgain = (newNode, at) =>
    offerAgain(() => {
      if (newNode.parentId && !doc.node(newNode.parentId)) return null;
      // By this block's sentence, not by its number: a split in another app
      // moves the numbers of the sentences after it (H3-9-2).
      const words = doc.sentences?.find((x) => x.tokenId === sentence.tokenId)?.words || [];
      const wordIds = newNode.wordIds.filter((id) => words.some((w) => w.id === id));
      return {
        kind: 'new',
        parentId: newNode.parentId,
        wordIds,
        ...at,
        value: newNode.concept,
        entry: newNode.entry,
        role: newNode.role,
      };
    });

  const commitEditor = async (text, option = null) => {
    const ed = editor;
    if (!ed) return;
    if (ed.kind === 'docRole') {
      const rel = normalizeRole(text);
      const p = ed.pending;
      closeEditor();
      // Open again with what was typed, while what it was for is still there
      // (the triple, or both ends of the one it would make).
      const endThere = (x) => DOC_CONSTANTS.includes(x) || !!doc.node(x);
      const again = offerAgain(() =>
        (
          p.tripleId
            ? doc.triple(p.tripleId)
            : endThere(p.triple.source) && endThere(p.triple.target)
        )
          ? { kind: 'docRole', pending: p, x: ed.x, y: ed.y, value: rel }
          : null,
      );
      if (p.tripleId) await doc.setTripleRelation(p.tripleId, rel, { onRefused: again });
      else {
        await doc.createTriple({
          ...p.triple,
          rel,
          sentenceIndex: sentence.index,
          onRefused: again,
        });
      }
      return;
    }
    if (ed.kind === 'docList') {
      // By the option's triple when one was picked: two tags can read alike.
      const tag = (docTagsByNode.get(ed.nodeId) || []).find((tr) =>
        option?.tripleId ? tr.id === option.tripleId : tr.text === text,
      );
      setEditor(null);
      if (tag) {
        askDocRole(
          {
            tripleId: tag.id,
            role: tag.rel,
            group: tag.group,
            ends: { source: tag.source, target: tag.target },
          },
          positionBelow(ed.nodeId),
        );
      } else closeEditor();
      return;
    }
    if (ed.kind === 'target') {
      const name = String(text).trim().split(/\s+/)[0];
      const other = option?.nodeId
        ? nodesById.get(option.nodeId)
        : sentence.nodes.find((n) => n.var === name);
      if (other) pickTarget(ed.purpose, ed.nodeId, other.id);
      else endTarget();
      return;
    }
    if (ed.kind === 'pick') {
      const name = String(text).trim().split(/\s+/)[0];
      setEditor(null);
      const at = positionBelow(ed.nodeId);
      if (DOC_CONSTANTS.includes(name)) {
        askDocRole({ triple: { source: name, target: ed.nodeId, group: ed.group } }, at);
        return;
      }
      // The option picked carries its node; typed text names a variable,
      // which is unique by convention only.
      let other = option?.nodeId ? nodesById.get(option.nodeId) : null;
      if (!other) {
        const named = [...nodesById.values()].filter((n) => n.var === name && !n.constant);
        if (named.length > 1) {
          doc.setError(
            t('{name} names {n} nodes. Pick one from the list.', { name, n: named.length }),
          );
          closeEditor();
          return;
        }
        other = named[0] || null;
      }
      if (!other || other.id === ed.nodeId) {
        closeEditor();
        return;
      }
      // A coreference relation runs from this node to the other. A modal one
      // runs from the conceiver picked to this node, and a temporal one from
      // the reference time picked to this node, as a constant's does above:
      // UMR's temporal label says how the child stands to its parent, so
      // `t` on s9p, s3b, `:before` is `(s3b :before s9p)`, s9p before s3b.
      const triple =
        ed.group === 'coref'
          ? { source: ed.nodeId, target: other.id, group: 'coref' }
          : { source: other.id, target: ed.nodeId, group: ed.group };
      askDocRole({ triple }, at);
      return;
    }
    if (ed.kind === 'role') {
      const role = normalizeRole(text);
      const p = ed.pending;
      if (p.newNode) {
        setEditor(null);
        doc.createNode({
          ...p.newNode,
          role,
          onShown: focusWhenDrawn,
          onRefused: newNodeAgain({ ...p.newNode, role }, { x: ed.x, y: ed.y }),
        });
        return;
      }
      closeEditor();
      // Not when the edge it would make is there now (the other person made
      // the same one).
      const roleAgain = offerAgain(() =>
        (
          p.edgeId
            ? doc.edge(p.edgeId)
            : doc.node(p.sourceId) &&
              doc.node(p.targetId) &&
              !doc.hasEdge(p.sourceId, p.targetId, role)
        )
          ? { kind: 'role', pending: p, x: ed.x, y: ed.y, value: role }
          : null,
      );
      if (p.edgeId) await doc.setRole(p.edgeId, role, { onRefused: roleAgain });
      else await doc.createEdge(p.sourceId, p.targetId, role, { onRefused: roleAgain });
    } else if (ed.kind === 'new') {
      setEditor(null);
      // A number names a word only when no word was dropped on: a word whose
      // form is a numeral is a concept like any other.
      const picked =
        !ed.wordIds.length && /^\d+$/.test(text) ? sentence.words[Number(text) - 1] : null;
      // A word picked by its number is where the node is anchored, not what
      // its concept is: the picker asks for the concept next, the word's own
      // senses first, as a drop on the word does. Its form is almost never
      // the concept.
      if (picked) {
        askNewNode(ed.parentId, [picked.id], { x: ed.x, y: ed.y }, picked.text, ed.role);
        return;
      }
      const newNode = {
        sentenceIndex: sentence.index,
        concept: text,
        entry: entryFor(ed, text, option),
        wordIds: ed.wordIds,
        parentId: ed.parentId,
      };
      // A child opened again after a refusal (newNodeAgain) has the relation
      // typed for it already.
      if (ed.parentId && !ed.role) {
        askRole({ newNode }, { x: ed.x, y: ed.y });
      } else {
        const child = ed.parentId ? { ...newNode, role: ed.role } : newNode;
        doc.createNode({
          ...child,
          onShown: focusWhenDrawn,
          onRefused: newNodeAgain(child, { x: ed.x, y: ed.y }),
        });
      }
    } else if (ed.kind === 'concept') {
      closeEditor();
      const entry = entryFor(ed, text, option);
      await doc.setConcept(ed.nodeId, text, {
        entry,
        onRefused: offerAgain(() =>
          doc.node(ed.nodeId)
            ? { kind: 'concept', nodeId: ed.nodeId, x: ed.x, y: ed.y, value: text, entry }
            : null,
        ),
      });
    } else if (ed.kind === 'variable') {
      closeEditor();
      await doc.setVariable(ed.nodeId, text);
    }
  };

  // The vocabulary entry a concept was picked from, so the role picker
  // offers that entry's arguments. Typed text names no entry.
  const entryPicked = (text, option) =>
    option?.entryId && option.value === text ? option.entryId : null;
  // The same, in an editor opened again after a refusal (offerAgain): its
  // text is what was picked, and Enter on it unchanged keeps the entry.
  const entryFor = (ed, text, option) =>
    entryPicked(text, option) ?? (ed.entry && text === ed.value ? ed.entry : null);

  // A new node's word, named by its number: one the sentence has. Typed
  // before a word was dropped on, a number names a word, never a concept.
  const missingWord = (ed, text) =>
    !ed.wordIds.length && /^\d+$/.test(text) && !sentence.words[Number(text) - 1]
      ? t('Sentence {n} has no word {word}.', { n: sentence.number ?? sentence.index, word: text })
      : null;

  // ----- deleting -----

  // Shift+Backspace deletes the edge into a node, with what only it
  // reached. Mod+Shift+Backspace deletes the node itself with everything
  // under it. Either asks first when more than one node goes; a leaf goes
  // without a question, since history keeps it.
  //
  // The node is the one `runAction` was given, not whichever happens to be
  // focused: it was the one action that read the focus behind runAction's
  // back, which held only because every route focuses first.
  const deleteInto = async (wholeNode, id) => {
    const node = nodesById.get(id);
    if (!node) return;
    const edge = wholeNode ? null : treeEdgeInto(node.id);
    // A root has no edge to delete; the node itself is the other chord's.
    if (!wholeNode && !edge) return;
    const doomed = edge ? doc.exclusiveDescendants(edge.id) : [node, ...doc.orphanedBy(node.id)];
    const next = edge ? edge.source : treeEdgeInto(node.id)?.source || null;
    if (doomed.length > 1) {
      const n = doomed.length;
      // The document relations on the nodes that go, which go with them.
      const docRelations = new Set(
        doomed.flatMap((d) => [...(d.docOut || []), ...(d.docIn || [])].map((tr) => tr.id)),
      ).size;
      const also = docRelations
        ? t('Also removes {n, plural, one {# document relation} other {# document relations}}.', {
            n: docRelations,
          })
        : null;
      // The concepts in the description are data, listed as they are written.
      const ok = await confirm({
        title: edge
          ? t('Delete {role} and {n, plural, one {# node} other {# nodes}}?', {
              role: edge.role,
              n,
            })
          : t('Delete {n} nodes?', { n }),
        description: [
          `${doomed.map((d) => d.concept).join(', ')}.`,
          also,
          t('Restorable from History.'),
        ]
          .filter(Boolean)
          .join(' '),
        confirmLabel: t('Delete'),
        destructive: true,
      });
      // The dialog had nothing to hand focus back to.
      if (!ok) {
        requestAnimationFrame(() => focusNode(node.id));
        return;
      }
    }
    // Gone from the canvas as soon as the call returns; the save follows.
    if (edge) doc.deleteEdge(edge.id);
    else doc.deleteNode(node.id);
    // A root has no parent to hand focus to, and focus on the page body
    // leaves every key dead until the annotator clicks. The sentence's own
    // first node takes it, and the block itself when nothing is left.
    const gone = new Set(doomed.map((d) => d.id));
    const left = sentence.nodes.find((n) => !gone.has(n.id));
    if (next) focusNode(next);
    else if (left) focusNode(left.id);
    else unfocus();
  };

  // No node focused: its lines and its lit words go. Focus stays in the
  // block, on the section itself, so the page does not jump and the next
  // click or key starts from here.
  const unfocus = () => {
    takeFocus(null);
    restFocus();
  };
  // Whether a key came to the block where focus rests with no node focused
  // (see restFocus): the section itself, or an empty graph's stop.
  const atRest = (e) =>
    e.target === sectionRef.current || (e.target === canvasRef.current && e.target.tabIndex === 0);
  // Where focus rests in the block with no node focused: the empty graph's
  // own stop when it has no nodes, else the section.
  const restFocus = () => {
    const stop = canvasRef.current?.tabIndex === 0 ? canvasRef.current : sectionRef.current;
    stop?.focus({ preventScroll: true });
  };

  // Accept graph: the button goes with the draft, so the root takes focus,
  // and the canvas keys go on working.
  const acceptGraph = () => {
    doc.confirmSentence(sentence.index);
    const first = sentence.roots[0]?.id ?? sentence.nodes[0]?.id;
    requestAnimationFrame(() => {
      if (first) focusNode(first);
      else unfocus();
    });
  };

  // Discard graph: the sentence's drafted nodes and relations go, after a
  // question. What stays takes focus, since the button goes with the draft.
  const discardRef = useRef(null);
  const discardDraft = async () => {
    const { nodes, relations, otherRelations } = doc.discardPlan(sentence.index);
    if (!nodes.length && !relations.length) return;
    // The sentence's own relations first, then what other sentences lose
    // with the nodes that go (their drafted coreference onto them).
    const ownRelations = relations.length - otherRelations;
    const v = { nodes: nodes.length, relations: ownRelations };
    const own =
      v.nodes && v.relations
        ? t(
            '{nodes, plural, one {# node} other {# nodes}} and {relations, plural, one {# relation} other {# relations}}.',
            v,
          )
        : v.nodes
          ? t('{nodes, plural, one {# node} other {# nodes}}.', v)
          : t('{relations, plural, one {# relation} other {# relations}}.', v);
    const others =
      otherRelations > 0
        ? t(
            'Also removes {n, plural, one {# drafted relation from another sentence} other {# drafted relations from other sentences}}.',
            { n: otherRelations },
          )
        : null;
    const ok = await confirm({
      title: t('Discard the drafted graph?'),
      description: [own, others, t('Restorable from History.')].filter(Boolean).join(' '),
      confirmLabel: t('Discard'),
      destructive: true,
    });
    if (!ok) {
      requestAnimationFrame(() => discardRef.current?.focus());
      return;
    }
    const gone = new Set(nodes.map((n) => n.id));
    doc.discardSentence(sentence.index);
    const left = sentence.nodes.find((n) => !gone.has(n.id));
    requestAnimationFrame(() => {
      if (left) focusNode(left.id);
      else unfocus();
    });
  };

  // ----- keys -----

  const handleKeyDown = async (e) => {
    // The node menu is portaled but inside this block's React tree, so its
    // keys bubble here. They are the menu's: its Escape closed the menu and
    // then unfocused the node it had been opened on.
    if (e.target.closest?.('[role="menu"]')) return;
    // Read-only too: a node focused to look at it (a deep link) lets go.
    if (e.key === 'Escape' && readOnly && focusedId && !editor && !menu) {
      e.preventDefault();
      unfocus();
      return;
    }
    if (editor || menu || isImeKey(e)) return;
    // A text box inside the block owns its keys. The bare letters below are
    // `outsideText` in the table, and this is where that is kept.
    if (e.target.closest?.('input, textarea, [contenteditable="true"]')) return;
    // Walking the sentences, read-only too. Tab from the sentence itself
    // (where Escape leaves focus) goes on to the next sentence's root rather
    // than back into this one's header and nodes, and off the last sentence
    // it goes wherever Tab would.
    if (e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && atRest(e)) {
      if (goToSentence?.(sentence.index, 1)) e.preventDefault();
      return;
    }
    const walk = keys.which(SENTENCE_ACTIONS, e);
    if (walk) {
      e.preventDefault();
      await runAction(walk, null);
      return;
    }
    if (readOnly) return;
    // Shift+Tab is the way out of the block for a keyboard.
    if (e.key === 'Tab' && e.shiftKey) return;
    // The header's buttons (Accept graph, Text, Comment) keep their own keys:
    // with a node focused, Enter on Comment opened that node's concept editor.
    // Escape still leaves a mode from there.
    if (e.key !== 'Escape' && e.target.closest?.('.umr-block-header')) return;
    if (e.key === 'Escape') {
      if (mode) {
        e.preventDefault();
        setMode(null);
      } else if (focusedId) {
        e.preventDefault();
        unfocus();
      }
      return;
    }
    const id = focusedId;
    // This block's own nodes: `nodesById` is the whole document's. With none
    // focused (an empty sentence, or after Escape) the one key that needs no
    // node still works.
    if (!id || !layout.nodes.has(id)) {
      if (keys.is('canvas.newRoot', e)) {
        e.preventDefault();
        await runAction('canvas.newRoot', null);
      }
      return;
    }
    const plain = !e.altKey && !e.ctrlKey && !e.metaKey;
    // A mode waits for a click on its target. The arrows still move, and Tab
    // on the mode's own node still starts a child typed instead of clicked
    // (the menu's "Add a child", then Tab). Every other key waits with it, as
    // the node's menu and its parts do: Enter on the node the arrows had
    // reached opened that node's editor with the mode still waiting, a mode
    // and an editor at once on two nodes.
    if (mode?.kind === 'anchor' && plain) {
      // A word by its number, as the child picker reads them: digits, then
      // Enter toggles that word.
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        setMode((m) => (m ? { ...m, typed: `${m.typed || ''}${e.key}`, missing: null } : m));
        return;
      }
      if (e.key === 'Backspace' && mode.typed) {
        e.preventDefault();
        setMode((m) => (m ? { ...m, typed: m.typed.slice(0, -1) } : m));
        return;
      }
      if (e.key === 'Enter' && mode.typed) {
        e.preventDefault();
        const word = sentence.words[Number(mode.typed) - 1];
        setMode((m) => (m ? { ...m, typed: '', missing: word ? null : m.typed } : m));
        if (word) await toggleAnchorWord(mode.nodeId, word.id);
        return;
      }
      // Enter with no number typed, on the node being anchored, is Done.
      if (e.key === 'Enter' && id === mode.nodeId) {
        e.preventDefault();
        setMode(null);
        focusNode(mode.nodeId);
        return;
      }
    }
    if (mode) {
      const arrow = e.key.startsWith('Arrow') && plain;
      const ownTab = e.key === 'Tab' && plain && id === mode.nodeId;
      if (!arrow && !ownTab) {
        if (e.key === 'Enter' || e.key === 'Tab' || keys.which(CANVAS_ACTIONS, e)) {
          e.preventDefault();
        }
        return;
      }
    }
    const fixedKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab', 'Enter'];
    if (fixedKeys.includes(e.key) && plain) {
      e.preventDefault();
      if (e.key === 'ArrowUp') focusNode(treeEdgeInto(id)?.source);
      else if (e.key === 'ArrowDown') focusNode(treeChildren(id)[0]);
      else if (e.key === 'ArrowLeft')
        focusNode(rowNeighbor(id, arrowStep(false, direction === 'rtl')));
      else if (e.key === 'ArrowRight')
        focusNode(rowNeighbor(id, arrowStep(true, direction === 'rtl')));
      else if (e.key === 'Tab') {
        // A child by typing instead: whatever mode was waiting is over,
        // child mode included, or its next click would act a second time.
        setMode(null);
        askNewNode(id, [], positionBelow(id));
      } else if (e.key === 'Enter') await runAction('node.concept', id);
      return;
    }
    // Earlier and later are READING order, so in an RTL sentence their
    // sideways arrows mirror (siblingMoves.js).
    const action = whichInDirection(keys, CANVAS_ACTIONS, e, direction);
    if (!action) return;
    e.preventDefault();
    await runAction(action, id);
  };

  // What each action DOES, however it was asked for: a key, or the node's
  // menu. One definition, so a gesture cannot come to mean two things
  // depending on which way it was reached.
  const runAction = async (action, id = focusedId) => {
    const node = nodesById.get(id);
    if (!node && !NO_NODE_ACTIONS.includes(action)) return;
    switch (action) {
      case 'node.concept':
        setEditor({ kind: 'concept', nodeId: id, ...positionBelow(id), value: node.concept });
        break;
      // The concept a changed vocabulary entry now gives, for this node or
      // every node picked from that entry.
      case 'node.takeEntry':
        await doc.takeEntryValue(id);
        break;
      case 'node.takeEntryAll':
        await doc.takeEntryValue(id, { everywhere: true });
        break;
      case 'node.relation': {
        const edge = treeEdgeInto(id);
        if (edge) askRole({ edgeId: edge.id, role: edge.role }, positionAtLabel(edge.id));
        break;
      }
      case 'node.attributes':
        setEditor({ kind: 'attrs', nodeId: id, ...positionBelow(id) });
        break;
      case 'node.variable':
        setEditor({ kind: 'variable', nodeId: id, ...positionBelow(id), value: node.var });
        break;
      // A sentence with no words has nothing to anchor to.
      case 'node.anchor':
        if (sentence.words.length) {
          setMode({ kind: 'anchor', nodeId: id });
          // The words to click, which a tall graph had below the fold.
          sectionRef.current?.querySelector('.umr-tokens')?.scrollIntoView({ block: 'nearest' });
        }
        break;
      // The grip drag as two clicks: the menu, then where the child is.
      case 'node.child':
        setMode({ kind: 'child', nodeId: id });
        break;
      case 'node.move':
        if (treeEdgeInto(id)) askTarget('move', id);
        break;
      case 'node.earlier':
      case 'node.later': {
        const edge = treeEdgeInto(id);
        if (edge) await doc.shiftEdge(edge.id, action === 'node.earlier' ? -1 : 1);
        break;
      }
      case 'node.reentrancy':
        askTarget('reentrancy', id);
        break;
      case 'node.root':
        await doc.setRoot(id);
        break;
      case 'node.confirm':
        await doc.confirmNode(id);
        break;
      case 'node.delete':
        await deleteInto(false, id);
        break;
      case 'node.deleteNode':
        await deleteInto(true, id);
        break;
      case 'node.coref':
        askPick('coref', id);
        break;
      case 'node.temporal':
        askPick('temporal', id);
        break;
      case 'node.modal':
        askPick('modal', id);
        break;
      // Every document relation of a node, listed to pick one to change or
      // delete: the keyboard's and the menu's way to a tag, and the `+N`
      // chip's to the ones past what the node shows.
      case 'node.docRelations':
        if (docTagsByNode.get(id)?.length) {
          setEditor({ kind: 'docList', nodeId: id, ...positionBelow(id), value: '' });
        }
        break;
      case 'canvas.newRoot':
        askNewNode(null, [], { x: 16, y: stageHeight - 44 });
        break;
      case 'canvas.nextSentence':
        goToSentence?.(sentence.index, 1);
        break;
      case 'canvas.previousSentence':
        goToSentence?.(sentence.index, -1);
        break;
      default:
    }
  };

  // Right-click a node, or click its ⋯: the menu, about that node, at the
  // point it was asked for. The node takes focus first, so every action runs
  // against the same node the keyboard would.
  const openMenu = (id, clientX, clientY) => {
    if (readOnly || mode) return;
    focusNode(id);
    setMenu({ id, ...graphPoint(clientX, clientY) });
  };

  // What the menu greys out: an action that has nothing to act on. A root
  // has no relation to a parent, a first child cannot move earlier.
  const menuDisabled = (() => {
    if (!menu) return null;
    const node = nodesById.get(menu.id);
    if (!node) return null;
    const edge = treeEdgeInto(menu.id);
    const siblings = edge
      ? [...(nodesById.get(edge.source)?.out || [])].sort((a, b) => a.order - b.order)
      : [];
    const at = edge ? siblings.findIndex((x) => x.id === edge.id) : -1;
    return {
      'node.relation': !edge,
      'node.anchor': !sentence.words.length,
      'node.move': !edge,
      'node.earlier': at <= 0,
      'node.later': at < 0 || at >= siblings.length - 1,
      'node.root': !!node.root,
      'node.confirm': !doc.canConfirm(menu.id),
      'node.delete': !edge,
      'node.docRelations': !docTagsByNode.get(menu.id)?.length,
      'node.takeEntry': !doc.entryChange?.(menu.id),
      'node.takeEntryAll': !doc.entryChange?.(menu.id),
    };
  })();
  // A row whose label names what it will do here: the count of nodes the
  // entry's new value goes to, read before the click.
  const menuLabels = (() => {
    const count = menu ? doc.entryChangeCount?.(menu.id) : 0;
    if (!count) return null;
    return {
      'node.takeEntryAll':
        count === 1
          ? t('Take entry value for 1 node')
          : t('Take entry value for all {n} nodes', { n: count }),
    };
  })();

  // ----- the new parent and the second parent -----

  // `m` and `r` wait for the node, picked from a list of the sentence's
  // nodes as `c`, `t` and `o` pick theirs, or clicked. The list is an editor
  // and the click a mode, open together, and either one ends both.
  const askTarget = (kind, nodeId) => {
    setMode({ kind, nodeId });
    setEditor({ kind: 'target', purpose: kind, nodeId, ...positionBelow(nodeId), value: '' });
  };
  const endTarget = () => {
    setMode(null);
    closeEditor();
  };
  // What the list offers: every node of the sentence for a second parent,
  // the node itself too (an edge to itself under a cycle role, as Text mode
  // takes it, wouldCycle), and for a move every other node but the parent it
  // has or a node under it.
  const targetOptions = (ed) => {
    const edge = ed.purpose === 'move' ? treeEdgeInto(ed.nodeId) : null;
    const fits = (n) =>
      (ed.purpose !== 'move' || n.id !== ed.nodeId) &&
      n.var &&
      (!edge || (n.id !== edge.source && !doc.wouldCycle?.(n.id, ed.nodeId, edge.role)));
    return [
      {
        group: t('Sentence {n}', { n: sentence.number ?? sentence.index }),
        items: sentence.nodes
          .filter(fits)
          .map((n) => ({ value: n.var, label: `${n.var} ${n.concept}`, nodeId: n.id })),
      },
    ];
  };
  const targetProblem = (ed, text) => {
    const name = String(text).trim().split(/\s+/)[0];
    if (flatItems(targetOptions(ed)).some((o) => o.value === name)) return null;
    return sentence.nodes.some((n) => n.var === name)
      ? t('{name} cannot be picked here.', { name })
      : t('Sentence {n} has no node {name}.', { n: sentence.number ?? sentence.index, name });
  };
  // Why a name typed for the other end of a document relation cannot be
  // taken. Several nodes under one name are said when it is taken, since a
  // pick from the list names its node.
  const pickProblem = (ed, text) => {
    const name = String(text).trim().split(/\s+/)[0];
    if (DOC_CONSTANTS.includes(name)) return null;
    const named = [...nodesById.values()].filter((n) => n.var === name && !n.constant);
    if (named.some((n) => n.id !== ed.nodeId)) return null;
    return named.length
      ? t('{name} cannot be picked here.', { name })
      : t('No node is named {name}.', { name });
  };
  // Why a relation cannot be taken for the edge being made or relabelled,
  // as the document refuses it.
  const roleProblem = (pending, text) => {
    const role = normalizeRole(text);
    const { edgeId } = pending;
    return (
      doc.relationProblem(text, { edgeId }) ||
      (edgeId && doc.edge(edgeId)?.role === role
        ? null
        : nodeUnderAttributeProblem(role, parentOf(pending)?.concept))
    );
  };
  const pickTarget = (kind, nodeId, targetId) => {
    setMode(null);
    setEditor(null);
    if (kind === 'move') {
      const edge = treeEdgeInto(nodeId);
      if (edge && targetId !== nodeId) doc.moveEdge(edge.id, targetId);
      focusNode(nodeId);
    } else {
      askRole({ sourceId: targetId, targetId: nodeId }, positionBelow(targetId));
    }
  };

  // ----- clicks in a mode -----

  const clickNode = async (id) => {
    if (readOnly || !mode) {
      focusNode(id);
      return;
    }
    if (mode.kind === 'move' || mode.kind === 'reentrancy') {
      pickTarget(mode.kind, mode.nodeId, id);
    } else if (mode.kind === 'child') {
      // An existing node as the child, as a grip dropped on it.
      setMode(null);
      if (id !== mode.nodeId) askRole({ sourceId: mode.nodeId, targetId: id }, positionBelow(id));
    } else {
      focusNode(id);
    }
  };

  // A new child's word, asked for its concept (see askNewNode below).
  const childAtWord = (parentId, wordId) => {
    const word = sentence.words.find((w) => w.id === wordId);
    const col = columns.get(wordId);
    askNewNode(
      parentId,
      [wordId],
      { x: (col?.x ?? 16) - 110, y: stageHeight - 44 },
      word?.text || '',
    );
  };

  const clickWord = async (wordId) => {
    if (readOnly) return;
    if (mode?.kind === 'child') {
      setMode(null);
      childAtWord(mode.nodeId, wordId);
      return;
    }
    if (mode?.kind !== 'anchor') return;
    const node = nodesById.get(mode.nodeId);
    if (!node) return;
    // A word takes no focus, so a click on one left it on the page, where
    // Escape and the arrows never reach the block: back to the node.
    nodeRefs.current.get(followIds(node.id))?.focus({ preventScroll: true });
    await toggleAnchorWord(node.id, wordId);
  };

  // A word in or out of a node's anchor, by a click or by its number.
  const toggleAnchorWord = async (nodeId, wordId) => {
    // Read from the document, which already shows any earlier click still
    // being saved.
    const current = doc.node(nodeId);
    if (!current) return;
    const has = current.wordIds.includes(wordId);
    const next = has ? current.wordIds.filter((w) => w !== wordId) : [...current.wordIds, wordId];
    await doc.setAnchor(current.id, next);
  };

  // A parentless node over a word. The concept picker opens prefilled with
  // the word, the same as dropping a grip on it: an inflected surface form
  // is almost never the concept, and the frame file's senses of the word are
  // the first thing the picker offers. Enter takes the word as typed.
  //
  // An editor open for another word or node goes, unsaved: its blur on the
  // first click has already written it or refused it, and a refused one kept
  // open took the next concept typed onto the wrong word. One for this word
  // stays: the first click of the pair may be what opened it (a word in
  // child mode), and this would throw it away.
  const doubleClickWord = (wordId) => {
    if (readOnly || mode) return;
    if (editor?.kind === 'new' && editor.wordIds.includes(wordId)) return;
    const word = sentence.words.find((w) => w.id === wordId);
    if (!word) return;
    const col = columns.get(wordId);
    askNewNode(null, [wordId], { x: (col?.x ?? 16) - 110, y: stageHeight - 44 }, word.text);
  };

  // ----- dragging -----

  const graphPoint = (clientX, clientY) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return rect ? { x: clientX - rect.left, y: clientY - rect.top } : { x: 0, y: 0 };
  };
  // What is under the pointer: a node or a word of this block, empty canvas,
  // or nothing of ours.
  const under = (clientX, clientY) => {
    const el = document.elementFromPoint(clientX, clientY);
    const nodeEl = el?.closest?.('[data-node-id]');
    if (nodeEl && canvasRef.current?.contains(nodeEl)) {
      return { kind: 'node', id: nodeEl.dataset.nodeId };
    }
    if (nodeEl) return { kind: 'foreign', id: nodeEl.dataset.nodeId };
    const constEl = el?.closest?.('[data-const-name]');
    if (constEl) return { kind: 'const', name: constEl.dataset.constName };
    const wordEl = el?.closest?.('[data-word-id]');
    if (wordEl && canvasRef.current?.parentElement?.contains(wordEl)) {
      return { kind: 'word', id: wordEl.dataset.wordId };
    }
    return canvasRef.current?.contains(el) ? { kind: 'empty' } : null;
  };

  const startDrag = (kind, ids, e) => {
    if (readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    const p = graphPoint(e.clientX, e.clientY);
    // Ctrl/Cmd, read once as the drag begins, makes the drop a temporal
    // relation between two events rather than an edge.
    const d = { kind, ...ids, x: p.x, y: p.y, over: null, doc: e.ctrlKey || e.metaKey };
    dragRef.current = d;
    setDrag(d);
  };

  // The drag listens on the window (handlers read off a ref), so the hand
  // follows the pointer past the block's edges and the drop lands wherever
  // the pointer is released.
  useEffect(() => {
    if (!drag) return undefined;
    const move = (e) => {
      const d = dragRef.current;
      if (!d) return;
      const p = graphPoint(e.clientX, e.clientY);
      const next = { ...d, x: p.x, y: p.y, over: under(e.clientX, e.clientY) };
      dragRef.current = next;
      setDrag(next);
    };
    const up = async (e) => {
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!d) return;
      const over = under(e.clientX, e.clientY);
      const p = graphPoint(e.clientX, e.clientY);
      if (d.kind === 'edge') {
        if (over?.kind === 'const') {
          const group = groupOfConstant(over.name);
          askDocRole(
            { triple: { source: over.name, target: d.sourceId, group } },
            positionBelow(d.sourceId),
          );
        } else if (over?.kind === 'foreign') {
          // Onto another sentence's node: temporal with Ctrl/Cmd, else
          // coreference. A temporal drop, like one on a constant, makes the
          // node dropped on the reference time of the node dragged from.
          const triple = d.doc
            ? { source: over.id, target: d.sourceId, group: 'temporal' }
            : { source: d.sourceId, target: over.id, group: 'coref' };
          askDocRole({ triple }, positionBelow(d.sourceId));
        } else if (over?.kind === 'node' && over.id !== d.sourceId && d.doc) {
          askDocRole(
            { triple: { source: over.id, target: d.sourceId, group: 'temporal' } },
            positionBelow(over.id),
          );
        } else if (over?.kind === 'node' && over.id !== d.sourceId) {
          askRole({ sourceId: d.sourceId, targetId: over.id }, positionBelow(over.id));
        } else if (over?.kind === 'word') {
          childAtWord(d.sourceId, over.id);
        } else if (over?.kind === 'empty') {
          askNewNode(d.sourceId, [], { x: p.x - 110, y: p.y });
        }
      } else if (d.kind === 'move' && over?.kind === 'node') {
        const edge = doc.edge(d.edgeId);
        if (edge && over.id !== edge.source && over.id !== edge.target) {
          await doc.moveEdge(d.edgeId, over.id);
        }
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    // Armed once per drag; everything it reads comes off refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag !== null]);

  const handPath = useMemo(() => {
    if (!drag) return null;
    let from;
    if (drag.kind === 'edge') {
      const src = layout.nodes.get(drag.sourceId);
      from = src ? { x: src.x, y: src.y + src.height } : { x: drag.x, y: drag.y };
    } else {
      const e = layout.edges.find((x) => x.id === drag.edgeId);
      from = e ? { x: e.label.x, y: e.label.y } : { x: drag.x, y: drag.y };
    }
    const k = Math.max(16, Math.abs(drag.y - from.y) * 0.6);
    return `M ${from.x} ${from.y} C ${from.x} ${from.y + k}, ${drag.x} ${drag.y - k}, ${drag.x} ${drag.y}`;
  }, [drag, layout]);

  const overNodeId = drag?.over?.kind === 'node' ? drag.over.id : null;
  const overWordId = drag?.over?.kind === 'word' ? drag.over.id : null;
  const overConst = drag?.over?.kind === 'const' ? drag.over.name : null;

  // The parent whose arguments a role editor lists first.
  const parentOf = (pending) => {
    const id = pending.edgeId
      ? doc.edge(pending.edgeId)?.source
      : pending.sourceId || pending.newNode?.parentId;
    return id ? nodesById.get(id) : null;
  };

  // The vocabulary entries the given words are linked to, on the words
  // themselves or on their morphemes, and the lexicon for what is typed.
  const vocabFor = (words) => {
    if (!lexicon || !lexicon.entries.length) return null;
    const within = (m) => words.some((w) => m.begin >= w.begin && m.end <= w.end);
    const tokenIds = [
      ...words.map((w) => w.id),
      ...(sentence.morphemes || []).filter(within).map((m) => m.id),
    ];
    return { linked: linkedEntries(lexicon, doc?.vocabLinks, tokenIds), lexicon };
  };

  const editorOptions = (ed) => {
    if (!ed) return [];
    if (ed.kind === 'role') {
      const parent = parentOf(ed.pending);
      return roleOptions(frames, parent?.concept, lexicon, parent?.metadata?.umr?.entry);
    }
    if (ed.kind === 'new') {
      const words = ed.wordIds.length
        ? sentence.words.filter((w) => ed.wordIds.includes(w.id))
        : [];
      return [
        ...(ed.wordIds.length ? [] : [{ group: t('Words'), items: wordOptions(sentence.words) }]),
        ...conceptOptions(words, frames, ed.typed || '', vocabFor(words)),
      ];
    }
    if (ed.kind === 'concept') {
      const node = nodesById.get(ed.nodeId);
      const words = sentence.words.filter((w) => node?.wordIds.includes(w.id));
      return conceptOptions(words, frames, ed.typed || '', vocabFor(words));
    }
    if (ed.kind === 'docRole') {
      const p = ed.pending;
      const ends = p.tripleId ? p.ends : p.triple;
      // A constant's end is its name, a node's its id.
      const nameOf = (end) => nodesById.get(end)?.var ?? end;
      return docRelationOptions(
        p.tripleId ? p.group : p.triple.group,
        'validator',
        ends ? { source: nameOf(ends.source), target: nameOf(ends.target) } : null,
      );
    }
    if (ed.kind === 'docList') {
      return [
        {
          group: t('Document relations'),
          items: (docTagsByNode.get(ed.nodeId) || []).map((tr) => {
            const other = nodesById.get(tr.otherId);
            return {
              value: tr.text,
              label: other && !other.constant ? `${tr.text} (${other.concept})` : tr.text,
              tripleId: tr.id,
            };
          }),
        },
      ];
    }
    if (ed.kind === 'target') return targetOptions(ed);
    if (ed.kind === 'pick') {
      const constants =
        ed.group === 'modal' ? MODAL_CONSTANTS : ed.group === 'temporal' ? TEMPORAL_CONSTANTS : [];
      return [
        ...(constants.length ? [{ group: t('Constants'), items: constants }] : []),
        ...nodeOptions(doc.graph, ed.nodeId),
      ];
    }
    return [];
  };

  // The empty graph's keyboard stop (see `.umr-graph` below).
  const emptyStop = !readOnly && !textMode && sentence.nodes.length === 0;

  // Unique to this block, so two blocks' markers cannot collide.
  const arrows = `umr-arrow-${sentence.tokenId}`;

  const modeHint = mode
    ? {
        anchor: mode.missing
          ? t('Sentence {n} has no word {word}.', {
              n: sentence.number ?? sentence.index,
              word: mode.missing,
            })
          : mode.typed
            ? t('Word {word}, Enter to anchor.', { word: mode.typed })
            : t('Click words or type their numbers to anchor to them. Enter to finish.'),
        move: t('Pick or click the new parent.'),
        reentrancy: t('Pick or click the second parent.'),
        child: sentence.words.length
          ? t("Click the child's word, an existing node, or empty space for no word.")
          : t('Click an existing node, or empty space for a new node.'),
      }[mode.kind]
    : null;

  // Once the menu has gone: whatever it opened takes focus, and failing that
  // the node the block last focused, so a mode's Escape and the next shortcut
  // reach the block.
  const menuClosed = () =>
    requestAnimationFrame(() => {
      // A menu opened again meanwhile keeps the focus it took.
      if (latest.current.menu) return;
      // The inline editor is in place, the attribute picker is portaled out
      // of the canvas (it would be clipped there), so they are looked for in
      // different places. Focusing the node instead would dismiss the picker
      // as an interaction outside it.
      const input = canvasRef.current?.querySelector('.umr-inline-editor input');
      const picker = document.querySelector('.umr-attr-popover');
      if (input) input.focus();
      else if (picker) focusValue(picker);
      else if (focusTargetRef.current) focusNode(focusTargetRef.current);
      else sectionRef.current?.focus({ preventScroll: true });
    });
  // A document tag clicked on a node: its relation, to change or delete.
  const docTagClick = (nodeId, tr) =>
    askDocRole(
      {
        tripleId: tr.id,
        role: tr.rel,
        group: tr.group,
        ends: { source: tr.source, target: tr.target },
      },
      positionBelow(nodeId),
    );

  // What the nodes, the word row and the menu are handed to call, the same
  // functions for the life of the block, each calling the one this render
  // made. Every node, the row and the menu are memoized, and functions made
  // anew on each render drew all of them again for a hover, a focus or a
  // step of a drag that changed one node.
  const latest = useRef(null);
  latest.current = {
    clickNode,
    openMenu,
    runAction,
    onChainClick,
    clickWord,
    doubleClickWord,
    menuClosed,
    docTagClick,
    startDrag,
    menu,
  };
  const handlers = useMemo(
    () => ({
      clickNode: (id) => latest.current.clickNode(id),
      openMenu: (id, x, y) => latest.current.openMenu(id, x, y),
      runAction: (action, id) => latest.current.runAction(action, id),
      onChainClick: (index, nodeId) => latest.current.onChainClick(index, nodeId),
      clickWord: (wordId) => latest.current.clickWord(wordId),
      doubleClickWord: (wordId) => latest.current.doubleClickWord(wordId),
      // A row of a menu already closed does nothing.
      menuAction: (action) => {
        const menu = latest.current.menu;
        if (menu) latest.current.runAction(action, menu.id);
      },
      menuClose: () => setMenu(null),
      menuClosed: () => latest.current.menuClosed(),
    }),
    [setMenu],
  );
  // The same for what one node's grip and tags call, made once per node.
  const nodeHandlers = useRef(new Map());
  const handlersOf = (nodeId) => {
    let made = nodeHandlers.current.get(nodeId);
    if (!made) {
      made = {
        grip: (e) => latest.current.startDrag('edge', { sourceId: nodeId }, e),
        docTag: (tr) => latest.current.docTagClick(nodeId, tr),
      };
      nodeHandlers.current.set(nodeId, made);
    }
    return made;
  };

  // The comment toggle, the same element while what it shows is the same:
  // it draws a popover's worth of parts, and nothing of the graph reaches it.
  const commentToggle = useMemo(
    () =>
      comments ? (
        <SentenceComments
          store={comments}
          sentenceId={sentence.tokenId}
          anchorLabel={commentAnchorLabel}
          canWrite={canComment}
          canDeleteAny={canDeleteAnyComment}
          className="umr-comment-toggle"
        />
      ) : null,
    [comments, sentence.tokenId, commentAnchorLabel, canComment, canDeleteAnyComment],
  );

  return (
    <section
      ref={sectionRef}
      className={`umr-block${mode ? ` umr-block--mode-${mode.kind}` : ''}`}
      aria-label={t('Sentence {n}', { n: sentence.number ?? sentence.index })}
      // Somewhere for focus to land when the node that had it is deleted.
      tabIndex={-1}
      data-sentence-index={sentence.index}
      onKeyDown={handleKeyDown}
      onFocus={() => setFocusWithin(true)}
      // A blur to nothing (a click on empty canvas, a word, another window)
      // leaves the node focused as far as the block is concerned. One to
      // somewhere else takes it: a portaled editor of this block's (React
      // bubbles its focus here) gives it straight back.
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setFocusWithin(false);
      }}
    >
      <header className="umr-block-header">
        <span className="umr-block-index">{sentence.number ?? sentence.index}</span>
        <span className="umr-block-text" dir="auto">
          {sentence.text}
        </span>
        {modeHint && (
          <span className="umr-block-note umr-block-note--mode" role="status">
            {modeHint}
            {/* Escape leaves a mode, and anchor mode ends no other way: a
                click there is a word, not a way out. */}
            <button
              type="button"
              className="umr-mode-end"
              onClick={() => {
                const id = mode.nodeId;
                setMode(null);
                if (editor?.kind === 'target') setEditor(null);
                focusNode(id);
              }}
            >
              {mode.kind === 'anchor' ? t('Done') : t('Cancel')}
            </button>
          </span>
        )}
        {sentence.roots.length > 1 && (
          <span className="umr-block-note">
            {t('{n} unconnected graphs', { n: sentence.roots.length })}
          </span>
        )}
        {/* A sentence with no graph says so by being empty, so it carries no
            note. The one below is the opposite case and matters more for it:
            a sentence whose graph could not be READ looks just as empty, and
            that note is the only thing between an annotator and starting it
            again over the top of one that is already there. */}
        {sentence.rawGraph && (
          <span className="umr-block-note">
            {/* With nodes made over it, the kept graph is not shown or
                exported until they are deleted (H3-8-1). */}
            {sentence.nodes.length === 0
              ? t('Unreadable graph, stored as text')
              : t('Unreadable graph stored as text, not exported')}
          </span>
        )}
        {/* The sentence's actions, in the treatment every app's wear
            (plaid-ui's sentenceActions.js): Accept and Discard outlined, the
            rest quiet. */}
        <span className="umr-block-actions">
          {!readOnly && !textMode && doc?.canConfirmSentence(sentence.index) && (
            <button
              type="button"
              className={cn(SENTENCE_REVIEW, 'umr-review plaid-review plaid-review--accept')}
              onClick={acceptGraph}
            >
              {t('Accept graph')}
            </button>
          )}
          {!readOnly && !textMode && doc?.canDiscardSentence(sentence.index) && (
            <button
              type="button"
              ref={discardRef}
              className={cn(SENTENCE_REVIEW, 'umr-review plaid-review plaid-review--discard')}
              onClick={discardDraft}
            >
              {t('Discard graph')}
            </button>
          )}
          {!readOnly && (
            <button
              type="button"
              className={cn(SENTENCE_ACTION, 'umr-text-toggle')}
              aria-pressed={textMode}
              onClick={() => {
                if (textMode) {
                  askLeaveTextMode(penmanDirtyRef.current);
                  return;
                }
                setUnapplied(null);
                setTextMode(true);
              }}
            >
              <Parentheses width={12} height={12} />
              {t('Text')}
            </button>
          )}
          {onAskAssistant && (
            <button
              type="button"
              className={SENTENCE_ACTION}
              onClick={() =>
                onAskAssistant({
                  ref: `s${sentence.number ?? sentence.index}`,
                  label: t('Sentence'),
                })
              }
              title={t('Ask the assistant about this sentence')}
            >
              <AssistantMark className="h-3.5 w-3.5" />
              {t('Ask')}
            </button>
          )}
          {/* Comments are about the sentence, not the graph, so a reader sees
              the thread too (and a writer can start one) whatever the mode. */}
          {commentToggle}
        </span>
        {problems.length > 0 && (
          <button
            type="button"
            className="umr-problems-toggle"
            aria-expanded={showProblems}
            onClick={() => setShowProblems((v) => !v)}
          >
            {errorCount > 0 && <span className="umr-count umr-count--error">{errorCount}</span>}
            {warningCount > 0 && (
              <span className="umr-count umr-count--warning">{warningCount}</span>
            )}
          </button>
        )}
      </header>
      {showProblems && problems.length > 0 && (
        <ul className="umr-problems">
          {problems.map((p, i) => (
            <li key={i} className={`umr-problem umr-problem--${p.level}`}>
              <span className="umr-problem-code">{p.code}</span>
              <span>{p.message}</span>
            </li>
          ))}
        </ul>
      )}
      {(textMode || parked) && !readOnly && (
        <div hidden={!textMode}>
          <PenmanEditor
            initial={doc.penmanOf(sentence.index)}
            typed={unapplied}
            plan={(text) => doc.planPenman(sentence.index, text)}
            onApply={(text) => {
              // The editor applies only a text whose plan has no problem, and
              // the plan is on the canvas as soon as this returns. When the
              // write does not land, the reload takes the plan off the canvas
              // again, and text mode comes back with the text as typed, in
              // the box it was typed in.
              setParked(true);
              doc.applyPenman(sentence.index, text).then((ok) => {
                setParked(false);
                if (ok !== false || textModeRef.current) return;
                setUnapplied(text);
                setTextMode(true);
                // Focused once the box is shown again (the effect below): a
                // frame can come before React draws it, and a hidden box
                // takes no focus, which left it on the page's body.
                refocusRef.current = null;
                boxFocusRef.current = true;
              });
              leaveTextMode();
            }}
            onCancel={askLeaveTextMode}
            dirtyRef={penmanDirtyRef}
            frozen={parked}
          />
        </div>
      )}
      <div
        className="umr-canvas"
        ref={scrollerRef}
        dir={direction}
        hidden={textMode && !readOnly}
        onScroll={(e) => setScrollLeft(stageLeftOffset(e.currentTarget, direction))}
        onMouseOver={(e) => {
          const el = e.target.closest?.('[data-node-id]');
          setHoveredId(el ? el.dataset.nodeId : null);
        }}
        onMouseLeave={() => setHoveredId(null)}
      >
        <div
          className="umr-stage"
          style={{
            paddingLeft: `${MARGIN + pad}px`,
            paddingRight: `${padRight}px`,
            '--umr-margin': `${MARGIN}px`,
            '--umr-pad': `${pad}px`,
            '--umr-lane-width': `${MARGIN - CONST_GAP}px`,
            '--umr-lane-height': `${stageHeight}px`,
          }}
        >
          <div
            className={['umr-margin', scrollLeft > 0 ? 'umr-margin--over' : '']
              .filter(Boolean)
              .join(' ')}
            aria-label={t('Document constants')}
          >
            {lane.constants.map((c) => (
              <span
                key={c.name}
                className={[
                  'umr-const',
                  c.used ? 'umr-const--used' : '',
                  overConst === c.name ? 'umr-const--drop' : '',
                  // A constant this sentence does not use is ink on every
                  // block for a target nobody is aiming at. It comes back
                  // when a node is focused or a drag is under way, which is
                  // when one might be. Its place is held either way, so
                  // nothing moves as it appears.
                  c.used || active || drag ? '' : 'umr-const--idle',
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={{ position: 'absolute', top: `${c.y}px`, right: `${CONST_GAP}px` }}
                data-const-name={c.name}
                title={
                  readOnly
                    ? undefined
                    : t(
                        'Drag a node here for a {group, select, modal {modal} other {temporal}} relation',
                        {
                          group: groupOfConstant(c.name),
                        },
                      )
                }
              >
                {c.name}
              </span>
            ))}
            {/* A triple between two constants (`root :modal author`) belongs
                to no node, so it is written with the constants, under them.
                Under the graph it floated wherever the words ended. */}
            {lane.listed.map((tr, i) => {
              const prov = provMark(tr.metadata);
              return (
                <span
                  key={stableKey(tr.id)}
                  className={`umr-doc-chip${prov.mark ? ` umr-doc-chip--${prov.mark}` : ''}`}
                  data-prov={prov.mark || undefined}
                  title={prov.title || undefined}
                  style={{
                    position: 'absolute',
                    top: `${listedTop + i * CONST_STEP}px`,
                    right: `${CONST_GAP}px`,
                  }}
                  role={readOnly ? undefined : 'button'}
                  tabIndex={-1}
                  data-triple-id={tr.id}
                  onClick={
                    readOnly
                      ? undefined
                      : (ev) => {
                          ev.stopPropagation();
                          askDocRole(
                            {
                              tripleId: tr.id,
                              role: tr.rel,
                              group: tr.group,
                              ends: { source: tr.source, target: tr.target },
                            },
                            { x: 8, y: listedTop + i * CONST_STEP + 24 },
                          );
                        }
                  }
                >
                  {tr.a.var} {tr.rel} {tr.b.var}
                </span>
              );
            })}
          </div>
          <svg
            className="umr-doc-edges"
            width={MARGIN + pad + Math.max(width, 1)}
            height={stageHeight}
            aria-hidden="true"
          >
            <defs>
              {Object.entries(LINE_FAMILIES).map(([family, color]) => (
                <Arrow key={family} id={`${arrows}-doc-${family}`} color={color} />
              ))}
            </defs>
            {docEdges.map((tr) => (
              <path
                key={stableKey(tr.id)}
                d={tr.path}
                className="umr-doc-edge"
                data-family={tr.family}
                markerEnd={`url(#${arrows}-doc-${tr.family})`}
              />
            ))}
          </svg>
          <div
            className="umr-graph"
            ref={canvasRef}
            style={{ height: `${stageHeight}px` }}
            // A sentence with no graph has no node to Tab to, so the graph
            // itself is the keyboard's way in, where `n` starts one.
            tabIndex={emptyStop ? 0 : undefined}
            aria-label={
              emptyStop
                ? t('No graph. {key} to add a node.', { key: keys.words('canvas.newRoot') })
                : undefined
            }
            // Empty space in child mode: a child with no word, where the
            // click was. Only when the press began on empty space too: a drag
            // from a grip or a label ends in a click on this, the common
            // ancestor of where it began and ended.
            // Otherwise a click there unfocuses the node, unless it is the
            // click that closed an editor, which hands focus back.
            // A click on a node while the list of `m` or `r` is open is the
            // pick. The press must not move focus out of the list first, or
            // the list would close on the blur and take the mode with it.
            onMouseDown={(e) => {
              if (editor?.kind === 'target' && e.target.closest?.('[data-node-id]')) {
                e.preventDefault();
              }
            }}
            onPointerDown={(e) => {
              pressedEmptyRef.current = !e.target.closest?.(
                '[data-node-id], .umr-edge-label, .umr-inline-editor',
              );
              pressedWithEditorRef.current = !!editor || !!menu;
            }}
            onClick={(e) => {
              if (!pressedEmptyRef.current || e.target.closest?.('[data-node-id]')) return;
              if (!mode) {
                if (!pressedWithEditorRef.current && focusedId) unfocus();
                return;
              }
              if (mode.kind !== 'child') return;
              const parentId = mode.nodeId;
              setMode(null);
              const p = graphPoint(e.clientX, e.clientY);
              askNewNode(parentId, [], { x: p.x - 110, y: p.y });
            }}
            onDoubleClick={(e) => {
              if (readOnly || mode || editor) return;
              if (e.target.closest?.('[data-node-id]')) return;
              const p = graphPoint(e.clientX, e.clientY);
              askNewNode(null, [], { x: p.x - 110, y: p.y });
            }}
          >
            {!textMode && sentence.nodes.length === 0 && !sentence.rawGraph && (
              <p className="umr-graph-empty" aria-hidden="true">
                {emptyStop
                  ? t('No graph. {key} to add a node.', { key: keys.words('canvas.newRoot') })
                  : t('No graph.')}
              </p>
            )}
            <svg
              className="umr-edges"
              width={Math.max(width, 1)}
              height={stageHeight}
              aria-hidden="true"
            >
              <defs>
                <Arrow id={`${arrows}-edge`} color="var(--umr-edge)" />
                <Arrow id={`${arrows}-lit`} color="var(--umr-edge-lit)" />
              </defs>
              {measured &&
                layout.edges.map((e) => {
                  const lit = active && (e.source === active || e.target === active);
                  return (
                    <path
                      key={stableKey(e.id)}
                      d={e.path}
                      className={[
                        'umr-edge',
                        e.tree ? '' : 'umr-edge--reentrant',
                        lit ? 'umr-edge--lit' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      // Which way the relation runs. A tree edge's direction
                      // is legible from the rows alone; a re-entrant one's is
                      // not, since it can point anywhere.
                      markerEnd={`url(#${arrows}-${lit ? 'lit' : 'edge'})`}
                    />
                  );
                })}
              {handPath && <path d={handPath} className="umr-edge umr-edge--hand" />}
            </svg>
            {sentence.nodes.map((node, i) => (
              <UmrNode
                key={stableKey(node.id)}
                node={node}
                nodeRef={nodeRef(node.id)}
                position={measured ? layout.nodes.get(node.id) : null}
                focused={shownFocusId === node.id}
                dropTarget={overNodeId === node.id}
                modeTarget={
                  !!mode &&
                  mode.kind !== 'anchor' &&
                  (mode.nodeId !== node.id || mode.kind === 'reentrancy')
                }
                onFocus={takeFocus}
                onClick={handlers.clickNode}
                onGripPointerDown={readOnly ? null : handlersOf(node.id).grip}
                // The mouse paths for what a key does. They are off during a
                // mode, when a click on a node means "this one" instead.
                onMenu={readOnly || mode ? null : handlers.openMenu}
                onAction={readOnly || mode ? null : handlers.runAction}
                tabIndex={i === 0 ? 0 : -1}
                readOnly={readOnly}
                problems={problemsByNode.get(node.id)}
                parent={parentWords(treeEdgeInto(node.id), nodesById)}
                chain={chainByNode.get(node.id) || null}
                onChainClick={handlers.onChainClick}
                docTags={docTagsByNode.get(node.id)}
                onDocTagClick={readOnly ? undefined : handlersOf(node.id).docTag}
              />
            ))}
            {measured &&
              layout.edges.map((e) => {
                const prov = edgeProv.get(e.id) || {};
                return (
                  <span
                    key={stableKey(e.id)}
                    className={[
                      'umr-edge-label',
                      e.tree ? '' : 'umr-edge-label--reentrant',
                      prov.mark ? `umr-edge-label--${prov.mark}` : '',
                      active && (e.source === active || e.target === active)
                        ? 'umr-edge-label--lit'
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    style={{ left: `${e.label.x}px`, top: `${e.label.y}px` }}
                    role={readOnly ? undefined : 'button'}
                    tabIndex={-1}
                    data-edge-id={e.id}
                    onClick={
                      readOnly
                        ? undefined
                        : (ev) => {
                            ev.stopPropagation();
                            askRole({ edgeId: e.id, role: e.role }, positionAtLabel(e.id));
                          }
                    }
                    onPointerDown={
                      readOnly || !e.tree
                        ? undefined
                        : (ev) => {
                            if (ev.button !== 0) return;
                            startDrag('move', { edgeId: e.id }, ev);
                          }
                    }
                    data-prov={prov.mark || undefined}
                    title={
                      [
                        prov.title,
                        readOnly ? null : t('Click to change, drag to move under another node'),
                      ]
                        .filter(Boolean)
                        .join('. ') || undefined
                    }
                  >
                    {e.role}
                  </span>
                );
              })}
            <NodeMenu
              at={menu}
              direction={direction}
              disabled={menuDisabled}
              labels={menuLabels}
              onAction={handlers.menuAction}
              onClose={handlers.menuClose}
              onClosed={handlers.menuClosed}
            />
            {editor?.kind === 'attrs' && nodesById.has(editor.nodeId) && (
              <AttributePopover
                nodeId={editor.nodeId}
                attrs={nodesById.get(editor.nodeId).attrs}
                relationProblem={(rel) => doc.relationProblem(rel, { nodeId: editor.nodeId })}
                valueProblem={(rel, value) =>
                  doc.attrValueProblem(rel, value, { nodeId: editor.nodeId })
                }
                onChange={(attrs) => doc.setAttrs(editor.nodeId, attrs)}
                onClose={closeEditor}
              />
            )}
            {editor && editor.kind !== 'attrs' && (
              <InlineEditor
                // Keyed by what it edits, so one editor replacing another of the same
                // kind (a new node's word, then its concept) is a fresh one.
                key={`${editor.kind}:${editor.nodeId || editor.pending?.edgeId || editor.pending?.tripleId || editor.wordIds?.join(',') || 'new'}`}
                x={editor.x}
                y={editor.y}
                value={editor.value || ''}
                options={editorOptions(editor)}
                placeholder={
                  {
                    role: t('Relation'),
                    docRole: t('Relation'),
                    pick: t('Variable or constant'),
                    target: t('Variable'),
                    docList: t('Relation'),
                    new: sentence.words.length ? t('Word number or concept') : t('Concept'),
                    concept: t('Concept'),
                    variable: t('Variable'),
                  }[editor.kind]
                }
                strict={editor.kind === 'docList'}
                onCommit={commitEditor}
                onCancel={editor.kind === 'target' ? endTarget : closeEditor}
                onDelete={
                  editor.kind === 'role' && editor.pending.edgeId
                    ? async () => {
                        const id = editor.pending.edgeId;
                        const from = doc.edge(id)?.source;
                        closeEditor();
                        doc.deleteEdge(id, { subtree: false });
                        focusNode(from);
                      }
                    : editor.kind === 'docRole' && editor.pending.tripleId
                      ? async () => {
                          const id = editor.pending.tripleId;
                          const at = editor.nodeId || focusedId;
                          closeEditor();
                          doc.deleteTriple(id);
                          focusNode(at);
                        }
                      : undefined
                }
                onTyped={(tr) => setEditor((ed) => (ed ? { ...ed, typed: tr } : ed))}
                complete={editor.kind === 'role' || editor.kind === 'docRole'}
                check={
                  editor.kind === 'target'
                    ? (text) => targetProblem(editor, text)
                    : editor.kind === 'variable'
                      ? (text) => doc.variableProblem(editor.nodeId, text)
                      : editor.kind === 'new'
                        ? (text) => missingWord(editor, text) || conceptProblem(text)
                        : editor.kind === 'concept'
                          ? conceptProblem
                          : editor.kind === 'role'
                            ? (text) => roleProblem(editor.pending, text)
                            : editor.kind === 'docRole'
                              ? (text) =>
                                  doc.relationProblem(
                                    text,
                                    editor.pending.tripleId
                                      ? { tripleId: editor.pending.tripleId }
                                      : { group: editor.pending.triple.group },
                                  )
                              : editor.kind === 'pick'
                                ? (text) => pickProblem(editor, text)
                                : undefined
                }
              />
            )}
          </div>
          <TokenRow
            sentence={sentence}
            wordRef={wordRef}
            anchoredWordIds={anchoredWords}
            highlightedWordIds={litWords}
            dropWordId={overWordId}
            direction={direction}
            onWordClick={readOnly ? null : handlers.clickWord}
            onWordDoubleClick={readOnly ? null : handlers.doubleClickWord}
            pickingWords={mode?.kind === 'anchor' || mode?.kind === 'child'}
          />
        </div>
      </div>
    </section>
  );
});
