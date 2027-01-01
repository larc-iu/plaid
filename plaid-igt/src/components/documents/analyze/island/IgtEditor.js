// Vanilla-JS interlinear ("Analyze") editor island.
//
// Framework-agnostic: consumes an IgtDocument via subscribe()/getSnapshot and
// renders the interlinear grid with lit-html. No React. Mounted by the thin
// AnalyzeIsland.jsx wrapper, but could be mounted by anything.
//
// Why an island: the grid is deeply nested (sentence > token > morpheme >
// annotation) and keystroke-heavy. React reconciliation through that tree
// fights focus/IME on every keystroke. Here we own the DOM: editable cells are
// uncontrolled inputs, we re-render only when the document's *data* actually
// changes (doc.dataVersion, not every emit), and the uncontrolledValue
// directive never overwrites an input the user is actively editing.

import './igt-editor.css';
import { render, html, nothing } from 'lit-html';
import { wideEnoughToDock } from '@ui/components/assistant/panelWidth.js';
import { defaultGuessSource, VOCAB_ENTRY_SOURCE } from '@/domain/glossGuess';
import { capsAreSmallCaps, tagsetEnforces, validateValue } from '@/domain/tagsets';
import { violationText } from '@/domain/tagsetText.js';
import { handleComposeBeforeInput } from '@/lib/composeInput';
import { isVirtualMorphemeId, virtualMorphemeWordId } from '@/domain/virtualMorpheme.js';
import { precedentFetchedAt } from '@/domain/precedentCache';
import { CellEngine } from '@ui/domain/cells/CellEngine.js';
import { heldCellEngine } from '@ui/domain/cells/heldCells.js';
import { domCells } from '@ui/domain/cells/domCells.js';
import { announceCells } from '@ui/lib/cellConflict.js';
import { notifyError, notifyWarning } from '@/utils/feedback';
import {
  cellByKey,
  cellTier,
  PRECEDENT_REFRESH_MIN_MS,
  ACCEPTS_FIELD,
  provClass,
  sizesItself,
  uncontrolledValue,
} from './editor/shared.js';
import { comments } from './editor/comments.js';
import { telemetry } from './editor/telemetry.js';
import { popover } from './editor/popover.js';
import { linking } from './editor/linking.js';
import { mwe } from './editor/mwe.js';
import { cells } from './editor/cells.js';
import { alternatives } from './editor/alternatives.js';
import { review } from './editor/review.js';
import { morphForm } from './editor/morphForm.js';
import { chrome } from './editor/chrome.js';
import { copy } from './editor/copy.js';
import { assistant } from './editor/assistant.js';
import { rows } from './editor/rows.js';
import { grid } from './editor/grid.js';
import { vocabPopover } from './editor/vocabPopover.js';
import { pairPicker } from './editor/pairPicker.js';
import { conflicts } from './editor/conflicts.js';
import { respell } from './editor/respell.js';
import { wordJoin } from './editor/wordJoin.js';
import { wordSplit } from './editor/wordSplit.js';
import { redraw } from './editor/redraw.js';
import { suggestions } from './editor/suggestions.js';
import { analysisSuggestions } from './editor/analysisSuggestions.js';
import { sentencePlay } from './editor/sentencePlay.js';
import { sentenceText } from './editor/sentenceText.js';
import { readPageSize } from './editor/pageSize.js';
import { acceptMark } from './editor/acceptMark.js';
import { sentenceLinks } from './editor/sentenceLinks.js';
import { canonicalCellKey, cellKeyParts } from './editor/cellKeys.js';
import { cellEntityIds, drawnCellKey, readCell, recutOf, shapeOf } from './editor/cellReader.js';
import { keys } from '@/lib/keymap.js';
import { onOnlineChange } from '@ui/lib/retrying.js';
import { saveStateOf } from '@ui/lib/saveState.js';
import { analyzeFocus } from '../../hooks/focusHandoff.js';
import { t } from '@ui/lib/i18n.js';

export class IgtEditor {
  constructor(
    container,
    doc,
    {
      readOnly = false,
      canAutoAnalyze = false,
      canEditEntries = null,
      comments = null,
      canComment = false,
      canDeleteAnyComment = false,
      confirmDeleteComment = null,
      confirmWordSplit = null,
      confirmWordJoin = null,
      assistantOnline = false,
      onNavigateTab = null,
      onOpenAutoAnalyze = null,
      onAskAssistant = null,
      page = 0,
      onPageChange = null,
      openAt = null,
      onPlace = null,
      onSentenceLink = null,
      onEditSentenceText = null,
      onTextBoxHost = null,
      textBox = null,
      marks = null,
    } = {},
  ) {
    // Event handlers handed to lit templates, bound so `this` survives.
    for (const m of [
      '_onFieldFocus',
      '_onFieldEnter',
      '_onFieldLeave',
      '_onMorphFormFocus',
      '_onCellMouseDown',
      '_onCellMouseUp',
      '_onFieldInput',
      '_predictionKeydown',
      '_basicKeydown',
      '_onSentenceInput',
      '_sentenceKeydown',
      '_onTextBoxPlace',
    ])
      this[m] = this[m].bind(this);
    // The comment store is the SAME instance the Comments tab renders from, so
    // a comment posted in the grid shows up there without a refetch. Null when
    // comments are unavailable (no signed-in user yet), and the badges simply
    // do not render.
    this.comments = comments;
    this.canComment = canComment;
    this.canDeleteAnyComment = canDeleteAnyComment;
    // Asked before a comment is removed, and it must resolve truthy. REQUIRED
    // for the popover's delete: a comment is unaudited, so there is no history
    // entry and no restore, and a mis-click on a colleague's thread is
    // permanent. A mount that cannot ask does not get to delete.
    this.confirmDeleteComment = confirmDeleteComment;
    // Asked before a word is split (its edits, respell.js) or joined with
    // the next (the two words): null when nothing is lost, else a promise of
    // the answer.
    this.confirmWordSplit = confirmWordSplit;
    this.confirmWordJoin = confirmWordJoin;
    // Whether a sentence offers "Ask". Discovered after mount, so it also has
    // a setter (see editor/assistant.js).
    this.assistantOnline = assistantOnline;
    // No Auto-analyze run holds the document until the page says one does
    // (setAutoAnalyzeRunning). Known from the start, so the page telling the
    // new island "none" as it mounts draws nothing again.
    this._autoAnalyzeRunning = false;
    // What the island asks of the page around it, which is React and holds the
    // router, the Auto-analyze dialog and the assistant panel: another tab of
    // this document by name, the dialog opened, and the panel opened on
    // `{ ref, label }`. Each may be left out, and the gesture then does nothing.
    this.onNavigateTab = onNavigateTab;
    this.onOpenAutoAnalyze = onOpenAutoAnalyze;
    this.onAskAssistant = onAskAssistant;
    // Opens the page's popover for a link between sentences
    // (editor/sentenceLinks.js), told `{mode, sentenceId, linkId?, anchor}`.
    // Without it no sentence offers Link and no chip offers a change.
    this.onSentenceLink = onSentenceLink;
    // Opens the page's box for a sentence's text (editor/sentenceText.js),
    // told `{sentenceId, n}`. Without it no sentence offers Edit text.
    // `onTextBoxHost` is told the element to draw the box in, or null, and
    // `textBox` is the sentence whose box is open already, on an island built
    // again.
    this.onEditSentenceText = onEditSentenceText;
    this.onTextBoxHost = onTextBoxHost;
    this._textBox = textBox;
    this._textBoxEl = null;
    this._textBoxFrom = null;
    this._linkBubble = null;
    // The page of sentences turned to, which the page around keeps in its URL
    // (`?page=`), so a reload and Back open the same page. The number is a
    // page at the reader's own size (_perPage): a shared link, or a history
    // entry made before the size changed, opens that page number at the size
    // this browser keeps now.
    // Told `(page, { replace })`, replace for a turn the reader did not make
    // with the pager (a citation landing on another page).
    this.onPageChange = onPageChange;
    // Told `(sentenceId, index)`, the sentence the reader is on: the one that
    // took focus, or the first of a page they turned to.
    this.onPlace = onPlace;
    this._placeTold = null;
    // The pages told the URL and not yet echoed back (setPage).
    this._told = [];
    // And whether the window has room for the panel that Ask opens. Read once
    // here so the first paint is right, and kept current by a resize listener
    // below, which is the only thing that repaints this island for the window.
    this._dockFits = wideEnoughToDock();
    // Transient comment-popover state: which comment is being edited and its
    // draft, cleared on every open. Composer drafts are kept per thread
    // (editor/comments.js).
    this._cmtEditingId = null;
    this._cmtEditDraft = '';
    // Whether the current user adds entries to a vocabulary and changes what
    // is stored on one ("+ Create", a linked entry's type): a writer of its
    // project, wherever they stand. Linking needs only write access to the
    // document. Default: assume yes (dev/tests).
    this.canEditEntries = typeof canEditEntries === 'function' ? canEditEntries : () => true;
    this.container = container;
    // The alternatives popup renders into its OWN root, not into the grid
    // template. It is position:fixed, so it does not need to be a sibling of
    // the cell — and keeping it out means opening, filtering and closing it
    // re-render one small element instead of every cell in the document.
    this._altsRoot = document.createElement('div');
    this._altsRoot.className = 'igt-alts-root';
    document.body.appendChild(this._altsRoot);
    this.doc = doc;
    this.readOnly = readOnly;
    // The places to mark as changed, `{keys, ids}` (domain/historyMarks.js),
    // or null for none. Read by the drawing of each cell, word and link.
    this._marks = marks;
    this.canAutoAnalyze = canAutoAnalyze;
    this._lastDataVersion = -1;
    this._pendingFocus = null;
    // Vocab-link popover UI state (not document data — toggling forces a render).
    this._popover = null; // { tokenId, kind } | null
    this._popoverPos = null; // { left, top } fixed-position coords (escapes the grid's overflow clip)
    this._popoverSearch = '';
    // A multi-word expression in the making: the words gathered so far, the
    // one sentence they belong to, and the word the keyboard cursor sits on.
    // null when nothing is being gathered (see _mweKeydown / _toggleMweWord).
    this._mweSel = null; // { sentenceId, tokenIds: Set, cursorId } | null
    // Save-status pill state machine: idle -> saving -> saved(-> idle after a beat).
    // Updated imperatively on every doc emit (incl. isSaving-only emits that don't
    // bump dataVersion), so the indicator reflects in-flight saves without
    // re-rendering the grid and jittering input focus.
    this._statusState = 'idle';
    this._savedTimer = null;
    // Whether the keyboard/scope help legend is expanded.
    this._helpOpen = false;
    // Sentence pagination: big documents (hundreds of sentences) make the full
    // grid multi-second to build, so only one page of sentences is in the DOM.
    this._page = page;
    // How many sentences a page holds: the size this person picked in this
    // browser (editor/pageSize.js), else PAGE_SIZE. Read through _perPage.
    this._pageSize = readPageSize();
    const openOn = this._pageToOpen(openAt);
    // Pluggable gloss-guess source (see domain/glossGuess.js): assign a
    // different (sentences, fields) => { id, guessFor } factory to swap the
    // algorithm (e.g. a service-backed one). The default asks the linked
    // lexicon entry first, then same-form frequency in the document.
    //
    // The contract with the redraw (editor/redraw.js): a source's guess for a
    // cell may read only the cell's own form, field and linked entry, and the
    // precedent counts for that form. A data change draws again only the
    // sentences whose own data or forms' counts changed, so a guess that read
    // anything else (another word, the sentence around it, a service's answer)
    // would stay as it was drawn in every other sentence. Such a source needs
    // what it reads added to `_redrawWorld`, or its own way to name the
    // sentences it changed, before it is assigned here. The factory itself is
    // in that list, so assigning one draws everything once.
    this.guessSourceFactory = defaultGuessSource;
    this._onChange = () => {
      this._syncStatus();
      this._scheduleRender();
    };
    this._unsub = doc.subscribe(this._onChange);
    // The retrying pill names the browser's network, which changes with
    // nothing else (retrying.js).
    this._unsubOnline = onOnlineChange(() => this._paintStatus());
    // Badges and an open thread repaint when a comment lands — including one
    // that arrived from someone else over SSE. Asked for here, because
    // comments do not touch doc.dataVersion (that is the point of them being
    // separate), and only where a count changed (comments.js).
    this._unsubComments = this.comments?.subscribe
      ? this.comments.subscribe(() => this._renderComments())
      : null;
    // Per-sentence "Copy as IGT": which sentence's format menu is open, and
    // which sentence just copied (for the "Copied ✓" flash).
    this._copyMenu = null;
    this._copiedFlash = null;
    this._copiedTimer = null;
    this._linkFlash = null;
    this._linkTimer = null;
    // The sentence whose recording plays, and the player, made on the first
    // press (editor/sentencePlay.js).
    this._playingSentence = null;
    this._stretchPlayer = null;
    // Which annotation rows are minimized, and where the row menu is anchored.
    // Minimizing is a per-project VIEW preference (a field methods course cares
    // about two of twelve rows at a time), so it lives in localStorage rather
    // than project config: it is per-person, not per-project-wide.
    this._collapsedRows = this._loadCollapsedRows();
    // null, or {left, top} viewport coords of the label that opened it. Holding
    // a POSITION rather than a boolean is what keeps the menu on the row that
    // was actually clicked: the label column is re-rendered per sentence, so a
    // boolean opened an identical copy under every sentence at once.
    this._rowMenu = null;
    // The label element the menu hangs off, so it can be re-anchored on scroll.
    this._rowMenuAnchor = null;
    // Any click outside an opener/popover/menu (those stopPropagation) closes it.
    // A click into the cell the alternatives list belongs to is not outside
    // it: a governed cell opens its list on the focus that click's mousedown
    // gave, and the click itself then closed it again.
    this._onDocClick = (e) => {
      this._closePopover(false, { only: true });
      this._closeCopyMenu();
      this._closeRowMenu();
      if (!this._alts || e?.target?.dataset?.cellKey !== this._alts.cellKey) this._closeAlts();
      this._clearMweSelection();
    };
    // The alternatives list (Alt+↓ on a cell): { cellKey, active, filter,
    // visible } while open, null otherwise; positioned like the popover.
    this._alts = null;
    this._altsPos = null;
    document.addEventListener('click', this._onDocClick);
    // The popover is position:fixed; scrolling the page or the grid, or
    // resizing, would detach it from its column — re-anchor it to its opener
    // (rAF-throttled) instead of closing. Capture phase catches the grid's
    // own scroll. No-op when no popover is open.
    this._onWinChange = () => {
      this._repositionPopover();
      this._repositionRowMenu();
      this._repositionAlts();
    };
    // Refuse to let a hard reload or a tab close silently drop an uncommitted
    // cell edit (the browser shows its own prompt).
    this._onBeforeUnload = (e) => {
      if (!this._hasUnsavedWork()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', this._onBeforeUnload);
    // What becomes of a cell's refused edit (plaid-ui cells/CellEngine.js,
    // Luke's ruling Q1): put back unsent to be sent again, or a conflict with
    // another user's value (conflicts.js). What is stored under a cell is read
    // from the document (cellReader.js), so a cell on a page not drawn is
    // decided like a drawn one. The template draws the engine's state: the
    // value at rest, the unsent mark, the note. The engine is the document's
    // (heldCells.js), so an island built again on it (after a history entry
    // was on screen, or a tab switch) finds every value it held.
    this._cells = heldCellEngine(
      doc,
      'analyze',
      () => new CellEngine({ canonicalKey: canonicalCellKey }),
    ).bind({
      read: (key) => readCell(this.doc, key),
      shape: (key) => shapeOf(this.doc, key),
      recut: (snapshot) => recutOf(this.doc, snapshot),
      entityIds: (key) => cellEntityIds(this.doc, key),
      view: domCells({
        find: (key, canonical) =>
          cellByKey(this.container, key) ??
          cellByKey(this.container, drawnCellKey(this.doc, canonical)),
        putBackOf: (key) => this._cells.putBackOf(key),
        picked: (el, pick) => {
          el.igtPick = pick;
        },
        shown: (el, value) => this._syncCellClasses(el, value, el.igtTagset ?? null),
      }),
      announce: announceCells({
        client: doc.client,
        documentId: doc.id,
        me: doc.user?.id,
        warn: (message) => notifyWarning(message),
        error: (message, title) => notifyError(message, title),
      }),
    });
    this._unsubCells = this._cells.subscribe(() => this._render(true));
    this._onDockWidth = this._onDockWidth.bind(this);
    window.addEventListener('resize', this._onDockWidth);
    window.addEventListener('scroll', this._onWinChange, true);
    window.addEventListener('resize', this._onWinChange);
    // Whether anyone saved in the project since its precedent was counted is
    // asked when the tab regains focus, which is when a person resumes work.
    // The project is counted again only if so (precedentCache.js).
    this._onVisibility = () => {
      if (document.visibilityState !== 'visible' || this.readOnly) return;
      // The lexicon goes the same way as the precedent tally: entries added
      // elsewhere while this page stayed open are read again here.
      this._refreshVocabularies();
      if (Date.now() - precedentFetchedAt(this.doc) < PRECEDENT_REFRESH_MIN_MS) return;
      this._ensurePrecedent(true);
    };
    document.addEventListener('visibilitychange', this._onVisibility);
    // Keyboard review of auto-linker suggestions: Ctrl/Cmd+Arrow hops between
    // inferred vocab-link chips; Enter/Backspace confirm/remove the focused one
    // (see _predictionKeydown). Container-level so it works from any cell or chip.
    this.container.addEventListener('keydown', this._predictionKeydown);
    // Anything typed while a confirmation's beat is still running flushes it
    // FIRST, in the capture phase, so focus has already moved by the time the
    // key is handled and the character lands where the reader is looking. This
    // is also what stops a held-down Ctrl+Enter from stacking beats.
    this._flushBeatOnInput = () => this._flushBeat();
    this._flushBeatOnKey = this._flushBeatOnKey.bind(this);
    this.container.addEventListener('keydown', this._flushBeatOnKey, true);
    this.container.addEventListener('pointerdown', this._flushBeatOnInput, true);
    // Whether the focus change under way is a click's or a tap's (cells.js
    // _commitField: a refused value never takes back focus one moved). A
    // mouse's or pen's focus change happens in the same task as its
    // pointerdown, a touch tap's after touchend, just after the mousedown
    // the browser sends for it, so both set the flag.
    this._onPointerLeave = () => {
      this._pointerLeaving = true;
      setTimeout(() => {
        this._pointerLeaving = false;
      }, 0);
    };
    document.addEventListener('pointerdown', this._onPointerLeave, true);
    document.addEventListener('mousedown', this._onPointerLeave, true);
    // Backslash codes (`\sw` -> ə, `\0/` -> ∅) in every text field of the grid.
    // Delegated: `beforeinput` bubbles, and every text field here holds language
    // data, so there is nothing in the island to opt out. See lib/composeInput.js
    // for why this is not a keydown handler.
    this._onBeforeInput = (e) => {
      const el = e.target;
      // The browser's undo spans every input of the page, and its event names
      // the one it is about to change. A cell already left is saved, so its
      // earlier text would come back on screen and not be what is stored.
      // Ctrl+Z here undoes typing in the cell with focus, and no other.
      if (/^history(Undo|Redo)$/.test(e.inputType) && el !== document.activeElement) {
        e.preventDefault();
        return;
      }
      const tag = el?.tagName;
      const typed = el?.type;
      if (tag === 'TEXTAREA' || (tag === 'INPUT' && (!typed || typed === 'text'))) {
        handleComposeBeforeInput(e);
      }
    };
    this.container.addEventListener('beforeinput', this._onBeforeInput);
    // Hovering any piece of a multi-word expression's bracket lights the whole
    // bracket, so a member on the next band still reads as part of it.
    this._onMweHover = (e) => {
      const el = e.target?.closest?.('[data-mwe]');
      if (!el) return;
      const hot = e.type === 'mouseover';
      this.container
        .querySelectorAll(`[data-mwe="${el.dataset.mwe}"]`)
        .forEach((n) => n.classList.toggle('is-hot', hot));
    };
    this.container.addEventListener('mouseover', this._onMweHover);
    this.container.addEventListener('mouseout', this._onMweHover);
    // A sentence's translation wraps at the grid's width, and a render sizes
    // only the sentences it draws again. So a change of the island's width (a
    // window resized, the assistant docked) sizes every one, and so does the
    // page's fonts arriving after the first paint. Only the width is
    // compared: the sizing changes the island's height, never its width, so
    // it does not come back here.
    if (typeof ResizeObserver === 'function') {
      this._resizeObserver = new ResizeObserver((entries) => {
        const width = entries[entries.length - 1]?.contentRect?.width;
        if (width === this._sizedWidth) return;
        this._sizedWidth = width;
        this._sizeSentenceFields();
      });
      this._resizeObserver.observe(this.container);
    }
    document.fonts?.ready?.then(() => {
      if (!this._destroyed) this._sizeSentenceFields();
    });
    this._onPlaceFocus = (e) => {
      const id = this._sentenceOf(e.target);
      if (id) this._tellPlace(id);
    };
    this.container.addEventListener('focusin', this._onPlaceFocus);
    this._initAcceptMarks();
    if (this._page !== page) this._tell(this._page, { replace: true });
    this._render(true);
    this._consumeFocusRequest();
    if (openOn && openAt.land) this._landOn(openOn, openAt.land);
    else if (openOn) this._showSentence(openOn);
  }

  // Where the document opens: `openAt` is `{sentenceId, index, keepPage}`, the
  // sentence last worked on. Turns to its page, or, with `keepPage` (the
  // address names a page), leaves the page as it is. The sentence to put in
  // view is returned when it is on the page shown. One that is gone leaves the
  // page its place in the text is on, and past the end, the page as it was. A
  // handoff to a sentence the document has goes before all of it.
  _pageToOpen(openAt) {
    if (!openAt) return null;
    const sentences = this.doc.sentences || [];
    const asked = this._focusRequest();
    if (asked && sentences.some((s) => s.id === asked.sentenceId)) return null;
    const found = sentences.findIndex((s) => s.id === openAt.sentenceId);
    const at = found >= 0 ? found : openAt.index;
    if (!(at < sentences.length)) return null;
    const page = Math.floor(at / this._perPage());
    if (!openAt.keepPage) this._page = page;
    return found >= 0 && page === this._page ? openAt.sentenceId : null;
  }

  // Tell the page around the sentence the reader is on, once per sentence.
  _tellPlace(sentenceId) {
    if (sentenceId === this._placeTold) return;
    const index = (this.doc.sentences || []).findIndex((s) => s.id === sentenceId);
    if (index < 0) return;
    this._placeTold = sentenceId;
    this.onPlace?.(sentenceId, index);
  }

  // The reader turned to the page shown: its first sentence is where they are
  // until a cell takes focus.
  _tellPagePlace() {
    const first = (this.doc.sentences || [])[this._page * this._perPage()];
    if (first) this._tellPlace(first.id);
  }

  _sentenceEl(sentenceId) {
    return this.container.querySelector(`.igt-sentence[data-sentence-id="${sentenceId}"]`);
  }

  // Put the reader back at a sentence, as the page around has it (`land`, told
  // the sentence's element, scrolls to it). At once, before anything is
  // painted, and over the real heights of the sentences above it (_drawAll),
  // which the first of the page has none of.
  _landOn(sentenceId, land) {
    const el = this._sentenceEl(sentenceId);
    if (!el) return;
    if (el !== this.container.querySelector('.igt-sentence')) this._drawAll();
    land(el);
  }

  // Put the sentence the document opens at in view, unless all of it is.
  _showSentence(sentenceId) {
    requestAnimationFrame(() => {
      if (this._destroyed) return;
      const el = this._sentenceEl(sentenceId);
      if (el) this._scrollAndSettle(el, { nearest: true });
    });
  }

  // Scroll to a sentence, and once more when the fonts of a page just loaded
  // arrive and the sentences are sized again for them, which moves it, unless
  // the reader has scrolled since.
  _scrollAndSettle(el, opts) {
    this._scrollSentenceIntoView(el, opts);
    const landed = window.scrollY;
    document.fonts?.ready?.then(() => {
      if (!this._destroyed && el.isConnected && window.scrollY === landed) {
        this._scrollSentenceIntoView(el, opts);
      }
    });
  }

  // Puts a sentence in the middle of the window's part below the pinned
  // header (the page's scroll-padding-top), or its top under the header when
  // it is too tall for that. A sentence off screen has only a guessed height
  // until it is drawn (content-visibility), and a scroll over guesses lands
  // in the wrong place once the real heights arrive. So every sentence of the
  // page is drawn for the scroll, and each keeps the height it was drawn at
  // when the rule comes back. With `nearest`, one wholly in view stays put.
  _scrollSentenceIntoView(el, { nearest = false } = {}) {
    this._drawAll();
    const header = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    const { top, bottom, height } = el.getBoundingClientRect();
    if (!nearest || top < header || bottom > window.innerHeight) {
      el.scrollIntoView({ block: height <= window.innerHeight - header ? 'center' : 'start' });
    }
  }

  // Two frames, since a height is kept only once a frame has been drawn with
  // it, and the next frame's callbacks run before it is.
  _drawAll() {
    this.container.classList.add('igt-editor--all-drawn');
    requestAnimationFrame(() =>
      requestAnimationFrame(() => this.container?.classList.remove('igt-editor--all-drawn')),
    );
  }

  // Search click-through: the handoff (focusHandoff.js analyzeFocus) names a
  // sentence to focus. Page to it (it may be outside the initially rendered
  // page), scroll it into view, and flash it. The request is cleared only AFTER
  // the element is actually focused — clearing it on read would let React
  // StrictMode's dev-mode throwaway double-mount consume it before the real
  // mount runs.
  _consumeFocusRequest() {
    const req = this._focusRequest();
    if (!req) return;
    const idx = (this.doc.sentences || []).findIndex((s) => s.id === req.sentenceId);
    if (idx < 0) {
      analyzeFocus.clear(); // stale target — drop it
      return;
    }
    this._setPage(Math.floor(idx / this._perPage()), false, { replace: true });
    requestAnimationFrame(() => {
      const el = this._sentenceEl(req.sentenceId);
      if (!el) return; // throwaway mount already torn down — leave the key for the real one
      this._placeTold = null;
      analyzeFocus.clear();
      this._scrollAndSettle(el);
      el.classList.add('igt-sentence--flash');
      setTimeout(() => el.classList.remove('igt-sentence--flash'), 2400);
      // Land on the hit word itself so a long sentence doesn't leave the user
      // hunting for the word: a search hit goes to its morpheme form cell
      // (what the text matched), a hand-off from the Tokenize tab, which says
      // `level: 'word'`, to the word's own row, since a word is what was
      // pressed over there. Either falls back to any cell of the word.
      if (typeof req.begin === 'number') {
        const sentence = this.doc.sentences[idx];
        const word = (sentence?.tokens || []).find(
          (tok) => tok.begin <= req.begin && req.begin < tok.end,
        );
        const q = (sel) => this.container.querySelector(sel);
        const piece = req.morpheme && word?.morphemes?.find((m) => m.id === req.morpheme);
        const cell =
          word &&
          (req.level === 'word'
            ? q(`.igt-field[data-cell-key^="wa:${word.id}:"]`) ||
              q(`.igt-field[data-cell-key^="or:${word.id}:"]`) ||
              q(`.igt-morph-field[data-word="${word.id}"]`)
            : (piece &&
                q(`.igt-morph-field[data-word="${word.id}"][data-prec="${piece.precedence}"]`)) ||
              q(`.igt-morph-field[data-word="${word.id}"]`) ||
              q(`.igt-field[data-confirm-word="${word.id}"]`));
        if (cell) {
          try {
            cell.focus({ preventScroll: true });
          } catch {
            /* noop */
          }
        }
      }
    });
  }

  // The handoff waiting for this document, or null.
  _focusRequest() {
    try {
      const req = analyzeFocus.read();
      return req?.docId === this.doc.id ? req : null;
    } catch {
      return null;
    }
  }

  // Permissions can change without the document identity changing (a role
  // edit, or leaving a past-state view), so they are synced rather than
  // forcing a remount.
  // The page tells a new island the permissions it was built with as it
  // mounts, and those draw nothing again.
  setCommentPermissions({ canComment, canDeleteAnyComment }) {
    if (this.canComment === canComment && this.canDeleteAnyComment === canDeleteAnyComment) return;
    this.canComment = canComment;
    this.canDeleteAnyComment = canDeleteAnyComment;
    this._render(true);
  }

  // What `canEditEntries` answers has changed (the home of a borrowed
  // vocabulary was read), so the popover and its type are drawn again.
  refreshEntryRights() {
    this._render(true);
  }

  // The places to mark as changed (`_marks`), or null. Only the sentences on
  // the page whose marks come or go are drawn again.
  setMarks(marks) {
    if (this._marks === marks) return;
    const ids = new Set([...(this._marks?.ids ?? []), ...(marks?.ids ?? [])]);
    this._marks = marks;
    this._render(true, [...ids]);
  }

  // The class of a place changed in the History entry shown (igt-editor.css).
  _markCls(key) {
    return this._marks?.keys.has(key) ? 'igt-changed' : '';
  }

  // Whether this user may run Auto-analyze at all, which is NOT `!readOnly`:
  // the run itself takes the document read-only while it writes.
  setCanAutoAnalyze(can) {
    if (this.canAutoAnalyze === can) return;
    this.canAutoAnalyze = can;
    this._render(true);
  }

  // Whether an Auto-analyze run holds the document, pushed in by the React
  // shell. Its button then turns and is disabled: the banner over the
  // document shows the run, with its clock and Stop.
  setAutoAnalyzeRunning(running) {
    const next = !!running;
    if (this._autoAnalyzeRunning === next) return;
    this._autoAnalyzeRunning = next;
    this._render(true);
  }

  // The page the URL names, after Back or a link: shown, and not told back.
  // The page the URL names, from the page around the island. Each turn the
  // island makes tells the URL (onPageChange, `_told`), and the URL comes
  // back here a moment later. That echo is not a turn: two quick turns got
  // the first one's echo after the second, which turned the page back under
  // the cell just focused (REV-HFT-R2-1). So a page that is the first one
  // told and not yet echoed is dropped, and any other page lets the list go
  // and turns. `pop` (Back or Forward) is never an echo.
  // `place` says the reader is on the page from then on, which a link to a
  // sentence says for itself.
  setPage(page, { pop = false, place = true } = {}) {
    if (!pop && this._told.length && page === this._told[0]) {
      this._told.shift();
      return;
    }
    this._told = [];
    if (page === this._page) return;
    this._setPage(page, false, { tell: false });
    if (place) this._tellPagePlace();
  }

  setReadOnly(ro) {
    if (ro === this.readOnly) return;
    // Flush a focused field's pending blur-commit BEFORE flipping the flag — the
    // commit handlers (_commitField/_commitMorphForm) early-return when
    // readOnly, so blurring after setting it would silently drop the
    // in-progress edit at the read-only/time-travel transition.
    // The box of a sentence's text keeps focus: it is the save it sent that
    // takes the grid read-only, and it keeps the keys typed meanwhile.
    const active = document.activeElement;
    if (this.container.contains(active) && !this._textBoxEl?.contains(active)) active.blur();
    this.readOnly = ro;
    // Close any open popover, its openers are disabled in read-only mode.
    this._resetPopover();
    this._respell = null;
    this._mweSel = null;
    this._render(true);
    this._focusAfterTextBox();
  }

  destroy() {
    // Set FIRST, and read by both paint paths: a mutation, a clipboard write
    // or the project-precedent query can answer after the tab is gone (the
    // shell builds a new island per document, so a time-travel step or a move
    // to the next document destroys this one mid-flight), and each of them
    // paints when it lands.
    this._destroyed = true;
    this._pointerCell = null;
    this._gridExitOff?.();
    this._leavePrecedent();
    this._altsRoot?.remove();
    this._altsRoot = null;
    if (this._unsub) this._unsub();
    this._unsub = null;
    this._unsubOnline?.();
    this._unsubOnline = null;
    if (this._unsubComments) this._unsubComments();
    this._unsubComments = null;
    this._releaseCommentLive?.();
    this._releaseCommentLive = null;
    document.removeEventListener('click', this._onDocClick);
    window.removeEventListener('scroll', this._onWinChange, true);
    window.removeEventListener('resize', this._onWinChange);
    window.removeEventListener('beforeunload', this._onBeforeUnload);
    this._unsubCells?.();
    // The values it holds stay with the document, for the next island on it.
    this._cells.bind({ view: null });
    window.removeEventListener('resize', this._onDockWidth);
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.container.removeEventListener('keydown', this._predictionKeydown);
    this.container.removeEventListener('keydown', this._flushBeatOnKey, true);
    this.container.removeEventListener('pointerdown', this._flushBeatOnInput, true);
    document.removeEventListener('pointerdown', this._onPointerLeave, true);
    document.removeEventListener('mousedown', this._onPointerLeave, true);
    // A beat left running past teardown would move focus in a grid that is
    // gone; drop it rather than let it fire.
    if (this._beat) clearTimeout(this._beat.timer);
    this._beat = null;
    this.container.removeEventListener('beforeinput', this._onBeforeInput);
    this.container.removeEventListener('focusin', this._onPlaceFocus);
    this._dropAcceptMarks();
    this.container.removeEventListener('mouseover', this._onMweHover);
    this.container.removeEventListener('mouseout', this._onMweHover);
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    if (this._repositionRaf) cancelAnimationFrame(this._repositionRaf);
    clearTimeout(this._savedTimer);
    clearTimeout(this._copiedTimer);
    this._stopSentencePlay();
    clearTimeout(this._linkTimer);
    clearTimeout(this._createClickTimer);
    render(nothing, this.container);
  }

  // A focused cell whose value differs from what it was focused with (typed
  // but not yet committed by blur or Enter). A value put back after it was
  // not saved is the cell engine's question (it registers each one with
  // useUnsavedDraft, so it asks with no island drawn), and a save still on
  // its way is useSavingGuard's, which DocumentDetail asks for the document.
  _hasUnsavedWork() {
    const el = document.activeElement;
    if (!el || !this.container.contains(el) || !el.classList?.contains('igt-field')) return false;
    return (el.value ?? '') !== (el.dataset.orig ?? '');
  }

  _scheduleRender() {
    if (this.doc.dataVersion === this._lastDataVersion) return;
    this._render();
  }

  // Drive the save-status pill from the document's save state (plaid-ui
  // saveState.js, read by SaveStatus in ud and umr too), with no grid
  // re-render. The island adds the short "Saved" flash after a save lands.
  _syncStatus() {
    const now = saveStateOf(this.doc);
    if (now !== 'idle') {
      this._statusState = now;
      clearTimeout(this._savedTimer);
    } else if (['saving', 'offline', 'locked', 'busy'].includes(this._statusState)) {
      // Save just finished: flash "Saved" briefly unless it failed (the error
      // banner/toast covers failures), a conflict the cell shows included
      // (`errorCause` without `error`).
      if (this.doc.error || this.doc.errorCause) {
        this._statusState = 'idle';
      } else {
        this._statusState = 'saved';
        clearTimeout(this._savedTimer);
        this._savedTimer = setTimeout(() => {
          this._statusState = 'idle';
          this._paintStatus();
        }, 1600);
      }
    }
    this._paintStatus();
  }

  // The pill is a lit render of its own, into the toolbar's static mount.
  // Writing an attribute lit also binds leaves lit's dirty check holding a
  // value the DOM no longer has, and the next render that agrees with it paints
  // nothing: the pill would stick on "Saving…" for good.
  _paintStatus() {
    const host = this.container.querySelector('.igt-status-mount');
    if (!host) return;
    render(this._statusPill(), host);
  }

  // Run a structural edit and say whether it showed. Every mutation shows its
  // edit before it returns and resolves once the server has answered: false
  // when it was refused, before anything showed or by the server (which
  // reloads). A refusal before any change is the one case a handler puts its
  // cell back for: a refusal from the server puts back everything.
  async _showStructural(fn) {
    const before = this.doc.dataVersion;
    const saving = fn();
    if (this.doc.dataVersion !== before) return true;
    return (await saving) !== false;
  }

  // `scope` is the ids of the only sentences whose drawing changed, and the
  // others are then not worked out again (chrome.js keeps each sentence's
  // last drawing behind a guard). Only a caller that changed nothing but what
  // those sentences show may pass it: the popover's own renders do
  // (popover.js _renderPopover). A render for a change to the document's
  // data works out which sentences it changed (redraw.js), and any other
  // draws every sentence again.
  _render(force = false, scope = null) {
    if (this._destroyed) return;
    const dataChanged = this.doc.dataVersion !== this._lastDataVersion;
    if (!force && !dataChanged) return;
    this._lastDataVersion = this.doc.dataVersion;
    // Fresh alternatives memo for this pass (see _alternatives).
    this._altsMemo = new Map();
    // Defensively clear any stale suppress-commit flags so a sticky flag can't
    // swallow a later legitimate edit on a reused node (review H2).
    this.container.querySelectorAll('[data-suppress-commit]').forEach((el) => {
      delete el.dataset.suppressCommit;
    });
    this.container.classList.toggle('igt-island--readonly', !!this.readOnly);
    // Vocab-linked projects show a hint line under every word/morpheme form;
    // the CSS reserves taller form rows for it (see --igt-form-h).
    const hasVocabs = Object.keys(this.doc.vocabularies || {}).length > 0;
    this.container.classList.toggle('igt-island--vocab', hasVocabs);
    // With no lexicon a writer's morphemes carry an opener all the same ("set
    // type", grid.js), and the morpheme form row has to hold it.
    this.container.classList.toggle('igt-island--morph-opener', !hasVocabs && !this.readOnly);
    this._followPopover();
    // What the engine holds is gone over against new data first, so the
    // template draws it as it stands (a value put back whose stored value
    // moved on is a conflict now). Only new data: a render the engine asked
    // for draws what it holds, and a document that could not be read again
    // after a refusal still shows the refused value, which is not stored.
    // What the drawn cells are told (a conflict's value and focus) waits for
    // the drawing: lit reuses a morpheme's input by position, so the input
    // found before it may hold another morpheme after it.
    const cellsChanged = dataChanged && this._cells.reconcile({ quiet: true, deferViews: true });
    // What this render is for, which _template reads to decide which
    // sentences to work out again (redraw.js _sentencesToRedraw).
    this._renderWhy =
      scope && !dataChanged ? { scope } : dataChanged && !force ? { data: true, cellsChanged } : {};
    // The cell being typed in, as it stands before the drawing. A drawing can
    // take its input away: its word went to another sentence (a split or a
    // merge read from the server), or its sentence left the page. Its blur
    // then fires inside lit's render, where a commit would draw again in the
    // middle of the drawing, so the cell's blur waits for the drawing to end
    // (cells.js _blurWhileDrawing) and `_rehomeRemoved` decides after it.
    const editing = this._focusedCell();
    this._blurredWhileDrawing = null;
    this._drawing = true;
    try {
      render(this._template(), this.container);
    } finally {
      this._drawing = false;
    }
    this._rehomeDisplaced();
    this._rehomeRemoved(editing);
    this._cells.flushViews();
    // The pill lives in a nested root the template above does not write, so a
    // fresh toolbar comes back empty until this puts it back.
    this._paintStatus();
    this._fitPopover();
    this._restorePendingFocus(dataChanged);
    this._placeAcceptMarks({ drawn: true });
    // The cell with focus keeps its caret through a draw that wrote its class
    // again, or that handed its input to another cell.
    const focused = document.activeElement;
    if (focused && this.container.contains(focused)) this._markAlts(focused);
    // The cell under the pointer keeps its tooltip's count the same way.
    const pointed = this._pointerCell;
    if (pointed && pointed !== focused && this.container.contains(pointed)) {
      this._markAlts(pointed);
    }
    // Size sentence textareas to their content (uncontrolledValue may have just
    // written a programmatic value, e.g. on load / reload). A render of a
    // popover alone wrote none, and one that worked out only some sentences
    // wrote only theirs.
    const redrawn = this._redrawn;
    if (scope && !dataChanged && redrawn) return;
    this._sizeSentenceFields(redrawn);
  }

  // Size the sentence textareas of the sentences `ids` names, every one on
  // the page when null, to their content: all the reads happen between the
  // two rounds of writes, so the page lays out twice rather than once per
  // textarea. What a box needs depends on the grid's width as well as its
  // text, so a change of width sizes every one (`_resizeObserver`).
  _sizeSentenceFields(ids = null) {
    // A browser with CSS field-sizing sizes them itself (igt-editor.css), and
    // reading every box's height here laid out the whole page once more.
    if (sizesItself()) return;
    const areas = ids
      ? ids.flatMap((id) => [
          ...(this.container
            .querySelector(`.igt-sentence[data-sentence-id="${id}"]`)
            ?.querySelectorAll('textarea.igt-field--sentence') ?? []),
        ])
      : [...this.container.querySelectorAll('textarea.igt-field--sentence')];
    for (const el of areas) el.style.height = 'auto';
    const heights = areas.map((el) => Math.min(el.scrollHeight, 200));
    areas.forEach((el, i) => {
      el.style.height = `${heights[i]}px`;
    });
  }

  // `dataChanged` says whether this render follows a change to the document.
  // A forced render of the same data (a precedent fetch landing, a comment
  // arriving) can come before the write a target waits for has drawn its
  // cells: one that finds no target leaves it for the next render.
  _restorePendingFocus(dataChanged = true) {
    const pf = this._pendingFocus;
    this._pendingFocus = null;
    if (!pf) return;
    const missed = () => {
      if (!dataChanged && this._pendingFocus === null) this._pendingFocus = pf;
    };
    // If the user already moved focus into another field while the structural op
    // was in flight, don't yank it back to the computed target (review: focus theft).
    // The cell the edit was made from (`pf.from`) is not that: it still has
    // focus when the edit shows, and a DISABLED field is not either (some
    // browsers leave one as activeElement until something else takes focus).
    const active = document.activeElement;
    if (
      active &&
      active !== this.container &&
      active !== pf.from &&
      this.container.contains(active) &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') &&
      !active.disabled
    ) {
      return;
    }
    // Vocab-link review sweep: land focus on the next suggested chip after a
    // confirm/remove re-render (same data-vocab-opener idiom as _closePopover).
    if (pf.vocabOpener != null) {
      let chip = this.container.querySelector(`[data-vocab-opener="${pf.vocabOpener}"]`);
      // The morpheme of a word nobody had segmented is derived, and writing to
      // it makes it a real token under a new id: the chip asked for here is
      // gone, and focus fell to the page. The word's own morpheme row is the
      // same row, whatever it is called now.
      if (!chip && isVirtualMorphemeId(pf.vocabOpener)) {
        const wordId = virtualMorphemeWordId(pf.vocabOpener);
        const word = this.doc.tokenLookup?.get(wordId);
        const real = word?.morphemes?.length === 1 ? word.morphemes[0].id : null;
        if (real) chip = this.container.querySelector(`[data-vocab-opener="${real}"]`);
      }
      if (chip) chip.focus();
      else missed();
      return;
    }
    // A multi-word expression's bracket label, found by its first word: the
    // link id changes whenever its words do, the first word rarely does.
    if (pf.mweOf != null) {
      const label = this.container.querySelector(`[data-mwe-first="${pf.mweOf}"]`);
      if (label) label.focus();
      else missed();
      return;
    }
    if (pf.cellKey != null) {
      const cell =
        cellByKey(this.container, pf.cellKey) ??
        (pf.wordId != null
          ? this.container.querySelector(`.igt-field[data-confirm-word="${pf.wordId}"]`)
          : null);
      if (cell) cell.focus();
      else missed();
      return;
    }
    let el = null;
    if (pf.wordId != null && pf.at != null) {
      el = this.container.querySelector(
        `.igt-morph-field[data-word="${pf.wordId}"][data-at="${pf.at}"]`,
      );
    }
    if (!el) {
      missed();
      return;
    }
    el.focus();
    const c =
      pf.cursor === 'end'
        ? el.value.length
        : typeof pf.cursor === 'number'
          ? pf.cursor
          : el.value.length;
    try {
      el.setSelectionRange(c, c);
    } catch {
      /* not selectable */
    }
  }

  // A cell's tooltip when Alt+Down has more than one value to offer: what it
  // says of itself, then the key that lists them.
  _altsTitle(title, altRows, n) {
    const key = keys.words('analyze.alternatives');
    if (altRows[0]?.pair) {
      return title
        ? t('{title}. {key} to list senses and values', { title, key })
        : t('{key} to list senses and values', { key });
    }
    return title
      ? t('{title}. {key} to list {n} values seen for this form', { title, key, n })
      : t('{key} to list {n} values seen for this form', { key, n });
  }

  _field({
    key,
    value,
    apply,
    what = null,
    entityIds = null,
    extraClass = '',
    sentence = false,
    ariaLabel,
    guess = null,
    guessTarget = null,
    prov = null,
    provOrigin: origin = null,
    confidence = null,
    confirmWord = null,
    alternatives = null,
    partAlternatives = null,
    confirmSentence = null,
    fieldName = null,
    tagset = null,
    badge = null,
    gloss = null,
    analysis = null,
  }) {
    // What is stored, and what the cell shows at rest: a value put back after
    // it was not saved while `stored` is still the one it was typed over
    // (the cell engine), else what is stored.
    const v = value ?? '';
    const shown = this._cells.display(key, v);
    const filled = shown !== '';
    // Lost to another user's edit (conflicts.js): theirs shows, ours is noted.
    const conflict = !this.readOnly && !!this._cells.conflictOf(key);
    const unsent = !this.readOnly && !!this._cells.unsentOf(key);
    const tier = cellTier(cellKeyParts(key).kind, fieldName);
    // What is wrong with what is already in the cell. A closed field refuses
    // to commit these (see _commitField); an open one only flags a stray
    // delimiter. Either way the cell says so rather than looking fine.
    const violations = tagset ? validateValue(shown, tagset) : [];
    // A guess renders as a styled placeholder: the input VALUE stays empty, so
    // nothing persists unless explicitly confirmed (Enter/Tab — see
    // _maybeConfirmGuess) and stats/jump still see the cell as empty.
    const g = !sentence && !filled && !this.readOnly && guess ? guess : null;
    if (g && guessTarget) this._guessShown(g, guessTarget, fieldName);
    // Part of a word's analysis suggestion (analysisSuggestions.js), drawn as
    // a guess is but read by no guess path: Enter accepts the whole analysis,
    // and typing writes what is typed.
    const a = !sentence && !filled && !this.readOnly && !g && analysis?.value ? analysis : null;
    // Provenance shows only on a filled cell. A proposed translation is violet
    // italic until a person edits or Ctrl+Enter-confirms it, as on any cell.
    const p = filled ? prov : null;
    // What both controls carry: the classes every cell has and the attributes
    // and handlers that name it, worked out once for the two templates below.
    const sharedClass = [
      'igt-field',
      filled ? 'igt-field--filled' : 'igt-field--empty',
      violations.length ? 'igt-field--invalid' : '',
      provClass('igt-field', p),
      p && confidence?.doubtful ? 'igt-field--doubtful' : '',
      conflict ? 'igt-field--conflict' : '',
      unsent ? 'igt-field--unsent' : '',
      this._markCls(key),
    ];
    const cls = (...own) => [...sharedClass, ...own, extraClass].filter(Boolean).join(' ');
    const hasTagset = tagset ? '1' : nothing;
    const delims = tagset?.delimiters || nothing;
    const enforces = tagsetEnforces(tagset) ? '1' : nothing;
    const label = ariaLabel ?? nothing;
    const describedBy = this._conflictDescribedBy(key);
    const violationTitle = violations.length ? violationText(violations, tagset) : null;
    const onBlur = (e) => this._commitField(e, apply, tagset);
    // Sentence-scoped fields (e.g. free Translation) are full free-text values —
    // an auto-growing textarea that wraps, rather than a one-line scrolling input.
    if (sentence) {
      // Spell checking is off here too. A free translation is the one field in
      // the grid that is real prose, but a red wavy underline has to mean
      // exactly one thing in this app — an off-tagset value — and fieldwork
      // translations are full of idiomatic renderings and notation a dictionary
      // would reject anyway. A sentence-scoped field can carry a tagset too (a
      // Genre or Speech-act field is as controllable as a POS). Same picker,
      // same flagging: only the control differs, because a Translation still
      // has to wrap.
      return html`<span class="igt-cell__face${conflict ? ' igt-cell__face--noted' : ''}">
        <textarea
          class=${cls('igt-field--sentence')}
          data-cell-key=${key}
          data-tier=${tier}
          data-has-tagset=${hasTagset}
          data-tagset-delims=${delims}
          data-tagset-enforces=${enforces}
          data-confirm-sentence=${confirmSentence ?? nothing}
          data-field-name=${fieldName ?? nothing}
          aria-label=${label}
          aria-describedby=${describedBy}
          title=${violationTitle ??
          (p ? this._cellTitle(v, p, origin, confidence?.note, ACCEPTS_FIELD) : nothing)}
          rows="1"
          spellcheck="false"
          dir="auto"
          ?disabled=${this.readOnly}
          .igtAlts=${alternatives || null}
          .igtTagset=${tagset}
          .igtWhat=${what}
          .igtEntityIds=${entityIds}
          ${uncontrolledValue(shown, v)}
          @focus=${this._onFieldFocus}
          @input=${this._onSentenceInput}
          @keydown=${this._sentenceKeydown}
          @blur=${onBlur}
        ></textarea
        >${this._conflictNote(key)}</span
      >`;
    }
    // Alternatives (Alt+↓): the thunk rides on the element for _openAlts. How
    // many it holds, which the caret and the tooltip's last words say, is
    // worked out when the cell takes focus or the pointer enters it and not
    // here (cells.js _markAlts): the caret shows on focus alone and a tooltip
    // on hover alone, and building every cell's list on every draw was the
    // largest part of one. The popup itself renders elsewhere (_renderAlts).
    const basis = g ? this._guessBasis(g) : null;
    const baseTitle = g
      ? basis
        ? t(
            'Guess: {value}, {basis}. Enter to accept it, {key} to accept the whole word, type to replace',
            { value: g.value, basis, key: keys.words('analyze.accept') },
          )
        : t('Guess: {value}. Enter to accept it, {key} to accept the whole word, type to replace', {
            value: g.value,
            key: keys.words('analyze.accept'),
          })
      : p
        ? this._cellTitle(v, p, origin, confidence?.note)
        : filled
          ? v
          : (ariaLabel ?? null);
    const title = violationTitle ?? (a ? a.title : baseTitle) ?? nothing;
    // A suggestion out of the lexicon wears the faint teal of a linked
    // morpheme chip, which already means "lexically identified" here. The wash
    // says where the suggestion came from; how far to trust it is the link
    // chip's job, in the same column.
    const guessCls = g
      ? `igt-field--guess${g.source === VOCAB_ENTRY_SOURCE ? ' igt-field--guess-entry' : ''}`
      : a
        ? 'igt-field--guess'
        : '';
    // A word's or a morpheme's gloss field (`gloss`, with the reading its value
    // is read by) draws its tags in small caps at rest, as the LaTeX export
    // sets them (capsAreSmallCaps). Focused, it shows what was typed.
    const smallCaps = gloss && filled && capsAreSmallCaps(shown, gloss.reading);
    // A guess also carries WHAT a whole-word accept would write it to, because
    // the cell key cannot be read back for it: a key is a display key, and both
    // halves may hold a colon — an unanalyzed word's morpheme is `virtual:<word
    // id>`, and a field is named by whoever made the layer. Splitting one on
    // ':' named a token that does not exist, and the domain skipped the
    // adoption in silence (see _wordGuessAdoptions).
    const input = html`<input
      class=${cls(guessCls, smallCaps ? 'igt-field--smallcaps' : '')}
      data-cell-key=${key}
      data-tier=${tier}
      data-has-tagset=${hasTagset}
      data-tagset-delims=${delims}
      data-tagset-enforces=${enforces}
      data-guess-value=${g ? g.value : nothing}
      data-guess-source=${g ? g.source : nothing}
      data-guess-target=${g && guessTarget ? guessTarget : nothing}
      data-guess-field=${g && fieldName ? fieldName : nothing}
      data-confirm-word=${confirmWord ?? nothing}
      aria-label=${label}
      aria-describedby=${describedBy}
      title=${title}
      .igtAlts=${alternatives || null}
      .igtTitle=${violationTitle ? undefined : ((a ? a.title : baseTitle) ?? null)}
      .igtAnalysis=${a ? a.ref : null}
      .igtPartAlts=${partAlternatives}
      .igtTagset=${tagset}
      .igtWhat=${what}
      .igtEntityIds=${entityIds}
      placeholder=${g ? g.value : a ? a.value : nothing}
      size=${this._fieldSize(g ? g.value : a ? a.value : shown)}
      spellcheck="false"
      dir="auto"
      ?disabled=${this.readOnly}
      ${uncontrolledValue(shown, v)}
      @focus=${this._onFieldFocus}
      @mouseenter=${this._onFieldEnter}
      @mouseleave=${this._onFieldLeave}
      @mousedown=${this._onCellMouseDown}
      @mouseup=${this._onCellMouseUp}
      @input=${this._onFieldInput}
      @keydown=${this._basicKeydown}
      @blur=${onBlur}
    />`;
    // The comment badge hugs the VALUE, not the cell: a cell is as wide as its
    // column and centers its value, so a badge tangent to the cell's edge
    // lands on the neighbor's corner. The wrapper is the badge's positioning
    // context, exactly as .igt-vocab__face is for a word form.
    //
    // The wrapper is ALWAYS rendered, and only its class says whether it has
    // a box. A cell gains its badge on its first write (the span it now has
    // can be commented on), and a wrapper that appeared only then swapped
    // lit templates and recreated the input under the person's cursor: a
    // pick or an accept left the cell unfocused.
    return html`<span class="igt-cell__face${badge || conflict ? ' igt-cell__face--badged' : ''}"
      >${badge ?? nothing}${input}${this._conflictNote(key)}</span
    >`;
  }

  // The sentences on a page for a person who has not picked a size
  // (editor/pageSize.js). Tests set it lower.
  static PAGE_SIZE = 25;
}

// The editor's behavior is spread over the modules in editor/ as mixins on
// the prototype; each is one concern, and `this` inside them is the editor.
Object.assign(
  IgtEditor.prototype,
  comments,
  popover,
  linking,
  mwe,
  cells,
  alternatives,
  review,
  morphForm,
  chrome,
  copy,
  assistant,
  rows,
  grid,
  vocabPopover,
  pairPicker,
  telemetry,
  conflicts,
  respell,
  wordJoin,
  wordSplit,
  redraw,
  sentenceLinks,
  suggestions,
  analysisSuggestions,
  sentencePlay,
  sentenceText,
  acceptMark,
);

// ---------------------------------------------------------------------------
// Hot reload
//
// An island is a plain class, instantiated once when the tab mounts. A hot
// update swaps this MODULE, but the live instance keeps its old prototype, so
// edits to any method here appear to do nothing until the editor is remounted
// — a stale instance silently rendering the previous build. That is a trap:
// you fix something, the page updates, and the bug is still there.
//
// Invalidate instead, so a change to an island forces a full reload.
// ---------------------------------------------------------------------------
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
