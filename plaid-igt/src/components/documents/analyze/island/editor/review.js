import { sameStoredValue } from '@larc-iu/plaid-client';
import { notifyError, notifyInfo } from '@/utils/feedback';
import { t } from '@ui/lib/i18n.js';
import { keys } from '@/lib/keymap.js';
import { tagsetEnforces, validateValue } from '@/domain/tagsets';
import { violationText } from '@/domain/tagsetText.js';
import {
  ADVANCE_BEAT_MS,
  cellByKey,
  canReach,
  isDrawn,
  PULSE_CLASS,
  PULSE_MS,
  reviewSelector,
  reviewStates,
} from './shared.js';
import { isEnter, isImeKey } from '@ui/lib/chords.js';
import { AUTO_LINK_SOURCE } from '@/domain/autoLink';
import { SLOT_LINK } from '@/domain/precedent';

// Reviewing proposals: the beat and pulse that say a confirmation landed,
// Ctrl+Enter and Ctrl+Backspace on a word, the jump between unverified
// words, and the chip-to-chip sweep over auto-linked entries.
export const review = {
  // Confirming and hopping used to happen in the same frame, so you saw
  // neither: the word went from violet to plain exactly as the browser jumped
  // the view to reveal the next cell. A beat between them is enough to see
  // what you just did.
  //
  // The beat is on the FOCUS MOVE, not on a scroll of our own. Moving focus is
  // what makes the browser reveal the next cell, and revealing focus is its
  // job, not ours -- past that the scroll position is the reader's to control.
  //
  // Anything the reader does DURING the beat flushes it immediately: a second
  // Ctrl+Enter, or any keystroke at all. Without that, holding the key down
  // would stack delays, and a character typed in the window would land in the
  // cell being left rather than the one being moved to.
  _afterABeat(run) {
    this._flushBeat();
    this._beat = { run, timer: setTimeout(() => this._flushBeat(), ADVANCE_BEAT_MS) };
  },

  _flushBeat() {
    const beat = this._beat;
    if (!beat) return false;
    this._beat = null;
    clearTimeout(beat.timer);
    // Someone who went on to a control outside the grid during the beat keeps
    // their place there.
    const at = document.activeElement;
    if (at && at !== document.body && !this.container.contains(at)) return true;
    beat.run();
    return true;
  },

  // A key pressed during the beat. A keydown keeps the target it was fired at
  // though the flush moves focus, so the key is given to the cell focus moved
  // to, whose handlers then answer it. What they leave to the browser (a
  // character typed) it does where focus is.
  _flushBeatOnKey(e) {
    if (!this._flushBeat()) return;
    const to = document.activeElement;
    if (isImeKey(e)) return;
    if (!to || to === e.target || !this.container.contains(to)) return;
    e.stopPropagation();
    if (!to.dispatchEvent(new KeyboardEvent('keydown', e))) e.preventDefault();
  },

  // Something says it took the confirmation. Restarted rather than queued, so a
  // fast run of the gesture pulses each target in turn instead of falling
  // behind.
  //
  // The class goes on a wrapper, never on the input or the chip itself. lit
  // rewrites a bound class attribute WHOLESALE, taking a hand-added class with
  // it, and a confirmation re-renders the grid. An input's class carries its
  // filled/empty and provenance state, so it is rewritten by the very
  // mutation being announced. The wrappers survive: `.igt-token-col` and
  // `.igt-vocab` are static, and `.igt-cell`/`.igt-morph-cell`/
  // `.igt-sentence-anno` interpolate only _rowCls, which says whether the row
  // is COLLAPSED and so cannot change while a confirmation is landing. (If
  // _rowCls ever grows a second input, these pulses get cut short and the
  // wrappers need a static class of their own.) All of them are transparent,
  // so the wash reads as the cell's or the link's own.
  _pulse(el) {
    if (!el) return;
    el.classList.remove(PULSE_CLASS);
    void el.offsetWidth; // restart the animation rather than ignore a re-add
    el.classList.add(PULSE_CLASS);
    setTimeout(() => el.classList.remove(PULSE_CLASS), PULSE_MS);
  },

  _pulseWord(wordId) {
    this._pulse(this.container.querySelector(`[data-word-col="${wordId}"]`));
  },

  // The wash for a link: the chip's whole stack, so the form above it is lit
  // too. That is the unit a link is about, and the chip alone is a few pixels
  // tall.
  _pulseLink(openerId) {
    const opener = this.container.querySelector(`[data-vocab-opener="${openerId}"]`);
    this._pulse(opener?.closest('.igt-vocab') ?? opener);
  },

  // Ctrl/Cmd+Enter on any cell of a word column: accept EVERYTHING proposed on
  // that word in one gesture, then hop to the same-tier cell of the NEXT word —
  // the review flow is "glance, Ctrl+Enter, glance, Ctrl+Enter" across a
  // sentence. "Proposed" means what the annotator sees, not where it came
  // from: machine-unverified material is confirmed, and every cell showing a
  // guess is written (the same born-verified write plain Enter makes on one
  // cell). The two look identical on screen by design, so splitting the
  // gesture by which of them a cell holds would only be the data model showing
  // through. The scope split is the real one, and it stays: plain Enter is one
  // cell then the next cell (a guess written, or a written value accepted,
  // _maybeConfirmCell), Ctrl+Enter is one word then the next word.
  //
  // The hop skips the rest of the current word (just accepted wholesale) but
  // does NOT happen when there was nothing to accept: hopping on a no-op reads
  // exactly like a confirmation that never happened, which is how this was
  // first reported.
  _maybeConfirmWord(e, wordId = e.target.dataset.confirmWord) {
    if (!keys.is('analyze.accept', e)) return false;
    if (!wordId || this.readOnly) return false;
    e.preventDefault();
    this._acceptWord(wordId, e.target);
    return true;
  },

  // The accept itself, for the key and for the check mark under the word
  // (acceptMark.js). `from` is the cell or chip it was pressed in, or null.
  // With `stay` nothing moves on: what is typed in `from` is saved where it
  // is, which the key's hop does by leaving the cell.
  _acceptWord(wordId, from, { stay = false } = {}) {
    // A word with an analysis suggestion holds nothing else to accept: the
    // analysis is written whole (analysisSuggestions.js). Not over a cell
    // typed into: what was typed is the person's, and the suggestion's value
    // for that cell would be written under it and then replaced by it.
    const typed = !!from && (from.value ?? '') !== (from.dataset.orig ?? from.value ?? '');
    if (!typed && this._acceptSuggestedAnalysis(wordId, stay ? null : from)) return;
    const adoptions = this._wordGuessAdoptions(wordId);
    const links = this._wordLinkAdoptions(wordId);
    if (!adoptions.length && !links.length && !this._wordHasUnverified(wordId)) {
      notifyInfo(
        t('Everything here was made by a person already. Enter to accept a guess in one cell.'),
        t('Nothing to accept on this word'),
      );
      return;
    }
    // A value a closed list refuses would sink the whole accept (it is one
    // write), so say which cell holds it and stay there instead of moving on.
    if (
      this._refuseOffList(this._wordReviewCells(wordId), t('Nothing accepted on this word'), from)
    )
      return;
    // Each guess taken is recorded once the write lands, and only a guess the
    // accept writes: one it skips is no answer. Asked before the accept, which
    // changes what the word holds.
    // Hidden morphemes are neither confirmed nor written: the accept vouches
    // for what the column shows.
    const shown = this._wordKeyScope(wordId);
    const taken = this.doc.wordAdoptionsWritten(wordId, adoptions, shown);
    const linked = links.map((l) => ({
      targetId: l.targetId,
      field: SLOT_LINK,
      value: l.vocabItemId,
      source: AUTO_LINK_SOURCE,
    }));
    this._recordWhenSaved(
      this.doc.confirmWordAnalysis(wordId, adoptions, { ...shown, links }),
      [...taken, ...linked]
        .map((a) => this._suggestionEvent('suggestion.adopted', a))
        .filter(Boolean),
    );
    this._pulseWord(wordId);
    if (stay) {
      this._saveTypedInPlace(from);
      return;
    }
    this._afterABeat(() => {
      // Off the page's last word: the next page's first cell of the tier,
      // as Enter goes (H2-14-1). Only from a cell still drawn: one the
      // reload replaced has no place on the page to be last at.
      if (
        !this._advanceToNextWord(from, wordId) &&
        !(from.isConnected && this._navAcrossPage(from, this._tierOf(from), 'next'))
      ) {
        // Last word of the document: commit (blur) but keep the caret here rather
        // than dropping focus to <body> (E2). The accept was drawn before the
        // beat, so no focus target is left for a later redraw to act on.
        const key = from.dataset.cellKey;
        if (!key) return;
        from.blur();
        cellByKey(this.container, key)?.focus();
      }
    });
  },

  // Plain Enter on a cell holding a value this writer reviews, unchanged:
  // accept that one cell, then Enter moves on as it always does (Luke,
  // 2026-12-07). The rest of the word stays as it was. A cell typed into
  // commits on the way out instead, which makes the value the person's own,
  // and a plain or confirmed cell only moves. Nothing records an event, as
  // the word accept records none for what it confirms. True when Enter must
  // stay: the value is off its closed list, which the toast names, as the
  // word accept refuses it.
  _maybeConfirmCell(e) {
    const el = e.target;
    if (!isEnter(e) || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (this.readOnly || el.disabled) return false;
    if (el.value === '' || !sameStoredValue(el.value, el.dataset.orig ?? '')) return false;
    if (!this._isReviewable(el, 'igt-field')) return false;
    const accept = this._cellAccept(el);
    if (!accept) return false;
    if (this._refuseOffList([el], t('Nothing accepted in {field}', { field: accept.field }), el)) {
      e.preventDefault();
      return true;
    }
    accept.run();
    // The word accept's pulse, on the one cell.
    this._pulse(el.closest('.igt-cell, .igt-morph-cell, .igt-morph-form, .igt-sentence-anno'));
    return false;
  },

  // What accepting this one cell writes: its field's name (for a refusal's
  // title) and the confirm, or null for a cell with nothing to confirm on
  // its own (an orthography). Read from what the cell is bound to, never
  // from its key.
  _cellAccept(el) {
    const sid = el.dataset.confirmSentence;
    if (sid) {
      const field = el.dataset.fieldName;
      return field ? { field, run: () => this.doc.confirmSentenceSpan(sid, field) } : null;
    }
    const [kind, ...rest] = (el.dataset.tier ?? '').split(':');
    const id = el.igtEntityIds?.[0];
    if (!id) return null;
    if (kind === 'wa' || kind === 'ma') {
      const scope = kind === 'wa' ? 'word' : 'morpheme';
      return { field: rest.join(':'), run: () => this.doc.confirmWordCell({ scope, spanId: id }) };
    }
    if (kind === 'mf') {
      return {
        field: t('Morpheme form'),
        run: () => this.doc.confirmWordCell({ morphemeId: id }),
      };
    }
    return null;
  },

  // Every cell in this word's column that is showing a guess right now, as
  // adoption records for confirmWordAnalysis. Read off the rendered cells
  // (they already carry the guess in data-guess-*) rather than recomputed, so
  // "everything proposed on this word" is exactly what the grid is showing.
  // The token and field come from the guess's own attributes, never from the
  // cell key: a key is a display key and both halves may hold a colon (see
  // _field). Only a word or morpheme annotation cell carries them, which is
  // the whole of what a guess renders on -- orthographies and morpheme forms
  // never show one, and sentence fields are their own gesture.
  _wordGuessAdoptions(wordId) {
    const col = this.container.querySelector(`[data-word-col="${wordId}"]`);
    if (!col) return [];
    const out = [];
    for (const el of col.querySelectorAll('.igt-field[data-guess-value]')) {
      if (el.disabled || el.value !== '' || !isDrawn(el)) continue;
      const targetId = el.dataset.guessTarget;
      const field = el.dataset.guessField;
      const value = el.dataset.guessValue;
      if (!targetId || !field || !value) continue;
      const source = el.dataset.guessSource || 'unknown';
      out.push({
        targetId,
        field,
        value,
        source,
        metadata: this.doc.adoptStamp(source, { value }),
      });
    }
    return out;
  },

  // The cells of this word's column that the accept would confirm.
  _wordReviewCells(wordId) {
    const col = this.container.querySelector(`[data-word-col="${wordId}"]`);
    return col ? [...col.querySelectorAll(this._reviewColSelector())].filter(isDrawn) : [];
  },

  // What the word's keys act on: the morphemes only where they are shown, and
  // nothing a minimized row holds (`leave`: the ids of its values and
  // morphemes, and of the tokens whose links it holds).
  _wordKeyScope(wordId) {
    const col = this.container.querySelector(`[data-word-col="${wordId}"]`);
    const leave = new Set();
    for (const el of col?.querySelectorAll(this._reviewColSelector()) ?? []) {
      if (isDrawn(el)) continue;
      const id = el.igtEntityIds?.[0];
      if (id) leave.add(id);
      if (el.dataset.vocabOpener) leave.add(`link:${el.dataset.vocabOpener}`);
    }
    return { morphemes: this._morphemesShown(), ...(leave.size ? { leave } : {}) };
  },

  // Before an accept (a word's Ctrl+Enter or a sentence field's): the first
  // of `cells` whose value its enforcing tagset refuses, read with the tagset
  // each cell reads its value by (a morpheme gloss's reading included). The
  // server would refuse the whole accept, so it is refused here: the toast
  // names the value, that cell takes the caret, nothing is sent and nothing
  // moves on. True when refused.
  _refuseOffList(cells, title, from) {
    const el = cells.find(
      (c) =>
        c.classList.contains('igt-field') &&
        tagsetEnforces(c.igtTagset ?? null) &&
        validateValue(c.value, c.igtTagset).length > 0,
    );
    if (!el) return false;
    notifyError(violationText(validateValue(el.value, el.igtTagset), el.igtTagset), title);
    if (el !== from) el.focus();
    return true;
  },

  // The selector for material this writer reviews in a word column — the
  // review sweep's stops and what Ctrl+Enter / Ctrl+Backspace act on.
  // A multi-word expression counts on every member's column: its line there
  // (never the dotted pass-through under a skipped word) and its label.
  _reviewColSelector() {
    return reviewSelector(
      [
        '.igt-field',
        '.igt-token-form',
        (s) => `button.igt-vocab__hint--${s}:not([disabled])`,
        (s) => `.igt-mwe.igt-mwe--${s}:not(.igt-mwe--pass)`,
        (s) => `button.igt-mwe__label--${s}:not([disabled])`,
      ],
      this.doc.isContributor,
    );
  },

  // Whether an element carries one of the review states this writer acts on.
  _isReviewable(el, base) {
    return reviewStates(this.doc.isContributor).some((s) => el.classList.contains(`${base}--${s}`));
  },

  // Whether this word column holds any material this writer reviews — the
  // same selector the review sweep uses to find its next stop.
  _wordHasUnverified(wordId) {
    return this._wordReviewCells(wordId).length > 0;
  },

  // Says so when a discard would change nothing on this word. Marks can still
  // show there: a machine morpheme with a person's gloss stays.
  _refuseEmptyDiscard(wordId) {
    if (this.doc.canDiscardWord(wordId, this._wordKeyScope(wordId))) return false;
    notifyInfo(
      t(
        'Only unverified proposals can be discarded this way. Morphemes with a person’s gloss or link are not discarded.',
      ),
      t('Nothing to discard on this word'),
    );
    return true;
  },

  // Ctrl/Cmd+Backspace (or Delete) on any cell of a word column: discard the
  // WHOLE word's machine-unverified proposal — the mirror of Ctrl+Enter for a
  // proposal that is wrong wholesale (a model's segmentation and glosses
  // together). Human and verified pieces survive. Then hops to the next word
  // on the same tier like confirm does, so "Ctrl+Enter, Ctrl+Enter,
  // Ctrl+Backspace, Ctrl+Enter" reads a sentence's proposals left to right.
  // The reload that follows re-renders the island; the hop target is
  // re-affirmed through _pendingFocus.
  _maybeDiscardWord(e) {
    if (!keys.is('analyze.discard', e)) return false;
    const wordId = e.target.dataset.confirmWord;
    if (!wordId || this.readOnly) return false;
    // Claimed only over an UNTOUCHED cell, as in a translation field: with
    // text typed and not yet saved this is the browser's own delete-a-word,
    // and hopping away (with the commit suppressed) would drop what was typed.
    if (e.target.value !== (e.target.dataset.orig ?? '')) return false;
    e.preventDefault();
    // Like confirm, hold position when there is nothing to act on: a hop with
    // no visible change reads as a discard that never happened, and the
    // suppressed commit used to leave the cell showing text nobody saved.
    if (this._refuseEmptyDiscard(wordId)) return true;
    e.target.dataset.suppressCommit = '1';
    // The hop comes first: the discard shows at once and can remove this very
    // cell (a discarded machine morpheme takes its cells with it), and a cell
    // no longer drawn has no next word.
    const shown = this._wordKeyScope(wordId);
    const moved =
      this._advanceToNextWord(e.target, wordId) ||
      this._navAcrossPage(e.target, this._tierOf(e.target), 'next');
    // On the last word of the document, stay here rather than dropping focus
    // to <body>, as confirm does, or on the word's first remaining cell.
    if (!moved) e.target.blur();
    const key = moved ? document.activeElement?.dataset?.cellKey : e.target.dataset.cellKey;
    if (key) this._pendingFocus = moved ? { cellKey: key } : { cellKey: key, wordId };
    this.doc.discardWordAnalysis(wordId, shown);
    if (!moved && !this.container.contains(document.activeElement)) {
      cellByKey(this.container, key)?.focus();
    }
    return true;
  },

  // The words on this page with any machine-unverified material (cells or
  // link chips), each represented by its first such element in DOM order:
  // the review sweep's "next word that needs a look" targets.
  _unverifiedWordAnchors() {
    const anchors = [];
    const seen = new Set();
    const contributor = this.doc.isContributor;
    const els = [...this.container.querySelectorAll(this._reviewColSelector())].filter(canReach);
    const firstDrawn = (col, selector) => [...col.querySelectorAll(selector)].find(isDrawn);
    for (const el of els) {
      const col = el.closest('[data-word-col]');
      const wordId = col?.dataset.wordCol;
      if (!wordId || seen.has(wordId)) continue;
      seen.add(wordId);
      // Prefer a marked CELL in the column (where Ctrl+Enter / Ctrl+Backspace
      // act on the word); a column whose only marked material is a link
      // lands on the chip.
      // A column whose only marked material is an expression's line lands
      // on the word's first cell, where the word keys act on it.
      const target =
        firstDrawn(col, reviewSelector(['.igt-field'], contributor)) ||
        (el.matches('input, button')
          ? el
          : firstDrawn(
              col,
              reviewSelector([(s) => `button.igt-vocab__hint--${s}`], contributor),
            )) ||
        firstDrawn(col, '.igt-field[data-confirm-word]');
      if (target) anchors.push({ wordId, el: target });
    }
    // Proposed sentence values (a translation) are stops too, keyed by their
    // cell so the sweep can tell where it is.
    for (const el of this.container.querySelectorAll(
      reviewSelector([(s) => `textarea.igt-field--sentence.igt-field--${s}`], contributor),
    )) {
      if (canReach(el)) anchors.push({ wordId: `sentence:${el.dataset.cellKey}`, el });
    }
    anchors.sort((a, b) =>
      a.el === b.el
        ? 0
        : a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING
          ? -1
          : 1,
    );
    return anchors;
  },

  // Jump to the next/previous word with unverified material, relative to the
  // word the focus is in (or from the top/bottom when focus is elsewhere).
  _jumpToUnverifiedWord(dir) {
    const anchors = this._unverifiedWordAnchors();
    if (!anchors.length) return false;
    const active = document.activeElement;
    const curWord =
      active?.closest?.('[data-word-col]')?.dataset.wordCol ??
      (active?.classList?.contains('igt-field--sentence')
        ? `sentence:${active.dataset.cellKey}`
        : null);
    let idx = anchors.findIndex((a) => a.wordId === curWord);
    let target;
    if (idx === -1) {
      if (!active || !this.container.contains(active)) {
        target = dir === 'next' ? anchors[0] : anchors[anchors.length - 1];
      } else {
        // Focus is in a word without unverified material: the next anchor in
        // document order after (or before) it.
        target =
          dir === 'next'
            ? anchors.find(
                (a) => active.compareDocumentPosition(a.el) & Node.DOCUMENT_POSITION_FOLLOWING,
              )
            : [...anchors]
                .reverse()
                .find(
                  (a) => active.compareDocumentPosition(a.el) & Node.DOCUMENT_POSITION_PRECEDING,
                );
      }
    } else {
      target = anchors[dir === 'next' ? idx + 1 : idx - 1];
    }
    if (!target) return false;
    target.el.focus();
    try {
      target.el.select?.();
    } catch {
      /* not selectable */
    }
    return true;
  },

  // A sweep key with no stop left on this page goes on to the next
  // ('next') or previous pages, as Enter and Tab do at a page's edge
  // (H2-14-1): each page in turn until `stops()` lists one there, and the
  // first (going back, the last) takes focus. Only the page landed on is told
  // to the URL. With no stop in the rest of the document the page and focus
  // stay as they were and false is returned. The cell being left is committed
  // first, and a value it refuses keeps the page (REV-HFT-1).
  _sweepAcrossPages(dir, stops) {
    const pageCount = Math.ceil((this.doc.sentences || []).length / this._perPage());
    const from = this._page;
    const step = dir === 'next' ? 1 : -1;
    if (from + step < 0 || from + step >= pageCount) return false;
    const active = document.activeElement;
    const inGrid = this.container.contains(active);
    const key = inGrid ? (active.dataset?.cellKey ?? null) : null;
    const opener = inGrid ? (active.dataset?.vocabOpener ?? null) : null;
    this._refusedLeave = null;
    if (inGrid) active.blur();
    if (this._refusedLeave) {
      this._refusedLeave = null;
      return true;
    }
    for (let p = from + step; p >= 0 && p < pageCount; p += step) {
      this._setPage(p, false, { tell: false });
      const found = stops();
      const el = dir === 'next' ? found[0] : found[found.length - 1];
      if (!el) continue;
      this._tell(p, {});
      this._navAnchor = null;
      el.focus();
      try {
        el.scrollIntoView({ block: 'nearest' });
        el.select?.();
      } catch {
        /* not selectable */
      }
      return true;
    }
    this._setPage(from, false, { tell: false });
    const back = key
      ? cellByKey(this.container, key)
      : opener
        ? this.container.querySelector(`[data-vocab-opener="${opener}"]`)
        : null;
    if (back) back.focus();
    return false;
  },

  // Focus the first cell after `el` (DOM order) that sits on the same tier but
  // belongs to a different word column. Words missing the tier (and inert
  // punctuation columns) are skipped naturally; sentence boundaries are
  // crossed. False when there is no later word on this page.
  _advanceToNextWord(el, wordId) {
    const tier = this._tierOf(el);
    const fields = this._navFields();
    const start = fields.indexOf(el);
    if (start === -1) return false;
    for (let i = start + 1; i < fields.length; i++) {
      const f = fields[i];
      if (f.dataset.confirmWord && f.dataset.confirmWord !== wordId && this._tierOf(f) === tier) {
        f.focus();
        try {
          f.select();
        } catch {
          /* not selectable */
        }
        return true;
      }
    }
    return false;
  },

  // The auto-linker leaves its suggestions as machine-unverified ("inferred")
  // violet chips. These turn reviewing them into a keyboard sweep, independent
  // of the cell grid (chips are buttons, not .igt-field cells, so _navMove never
  // reaches them): Ctrl/Cmd+Arrow hops chip-to-chip, Enter confirms, Backspace/
  // Delete removes, each advancing to the next — Space/click still opens the
  // popover to change the link.

  // Inferred, actionable chips in DOM (= reading) order.
  _inferredChips() {
    // Word and morpheme chips, and the labels of auto-linked multi-word
    // expressions, in document order.
    return [
      ...this.container.querySelectorAll(
        reviewSelector(
          [
            (s) => `button.igt-vocab__hint--${s}:not([disabled])`,
            (s) => `.igt-mwe__label--${s}:not([disabled])`,
          ],
          this.doc.isContributor,
        ),
      ),
    ].filter(canReach);
  },

  // The inferred chip after ('next') / before ('prev') the current focus, or
  // null at the ends (no wrap). Anchored on document.activeElement so it works
  // from a field cell or a chip; falls back to the first/last when focus is
  // outside the grid.
  _adjacentChip(dir) {
    const chips = this._inferredChips();
    if (!chips.length) return null;
    const anchor = document.activeElement;
    if (!anchor || !this.container.contains(anchor)) {
      return dir === 'prev' ? chips[chips.length - 1] : chips[0];
    }
    if (dir === 'next') {
      return (
        chips.find(
          (c) =>
            c !== anchor && anchor.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING,
        ) || null
      );
    }
    let prev = null;
    for (const c of chips) {
      if (c !== anchor && anchor.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_PRECEDING)
        prev = c;
    }
    return prev;
  },

  // The four chords of the review sweep, which the container listener owns. A
  // cell's own handler stands aside for them.
  _isSweepChord(e) {
    return (
      keys.which(
        [
          'analyze.nextUnverified',
          'analyze.prevUnverified',
          'analyze.nextLink',
          'analyze.prevLink',
        ],
        e,
      ) != null
    );
  },

  _predictionKeydown(e) {
    // Escape closes the floating menus (rows, copy format) and the popover.
    // Handled at the container, above the read-only guard: the opener keeps
    // focus, and all three work in a read-only view. No preventDefault — a
    // cell edit's own Escape has already reverted it by the time this bubbles
    // up.
    //
    // The popover needs this because it is not always FOCUSED: the vocab one
    // autofocuses its search box, whose keydown handles Escape and stops
    // propagation, but the comment one has no autofocus target, so focus stays
    // on the badge that opened it and the popover's own Escape handler never
    // sees the key. Closing here matches the outside click that already closes
    // all three (_onDocClick).
    if (e.key === 'Escape') {
      this._closeRowMenu();
      this._closeCopyMenu();
      const hadPopover = !!this._popover;
      // Keyboard-driven, so focus goes back to the opener.
      this._closePopover(true);
      // With no popover to close, Escape drops the words gathered for a
      // multi-word expression (a second Escape, when the popover was open).
      if (!hadPopover) this._clearMweSelection();
    }
    if (this.readOnly) return;
    if (this._respellKey(e)) return;
    if (this._editTextKey(e)) return;
    // Enter on a gray link suggestion accepts it (suggestions.js), on a chip
    // showing part of an analysis suggestion the analysis.
    if (this._analysisKeydown(e)) return;
    if (this._suggestionKeydown(e)) return;
    if (this._grayChipAccept(e)) return;
    // Gathering words for a multi-word expression from a chip or a bracket
    // label. A cell runs the same keys through its own handler first.
    if (!e.igtMweSeen && this._mweKeydown(e)) return;
    // Ctrl/Cmd+Shift+Arrow: hop between WORDS with unverified material (a
    // model's proposals, copied analyses, auto-links) — the whole-word review
    // sweep that pairs with Ctrl+Enter (confirm) and Ctrl+Backspace (discard).
    const jump = keys.which(['analyze.nextUnverified', 'analyze.prevUnverified'], e);
    if (jump) {
      const dir = jump === 'analyze.nextUnverified' ? 'next' : 'prev';
      if (
        this._jumpToUnverifiedWord(dir) ||
        this._sweepAcrossPages(dir, () => this._unverifiedWordAnchors().map((a) => a.el))
      )
        e.preventDefault();
      return;
    }
    // Navigate between suggestions from anywhere in the grid. Only claim the
    // chord when suggestions exist (else leave Cmd+Arrow's default scroll alone).
    const hop = keys.which(['analyze.nextLink', 'analyze.prevLink'], e);
    if (hop) {
      const dir = hop === 'analyze.nextLink' ? 'next' : 'prev';
      const here = this._inferredChips().length > 0;
      const chip = here ? this._adjacentChip(dir) : null;
      if (chip) chip.focus();
      else if (this._sweepAcrossPages(dir, () => this._inferredChips())) e.preventDefault();
      if (here) e.preventDefault();
      return;
    }
    // Accept/reject the focused suggestion (Space/click still opens the popover
    // to change it). Only an inferred chip is actionable here.
    const el = document.activeElement;
    const isChip = !!el?.classList && this._isReviewable(el, 'igt-vocab__hint');
    // The label of an auto-linked multi-word expression reviews the same way.
    const isMweLabel = !!el?.classList && this._isReviewable(el, 'igt-mwe__label');
    if (!isChip && !isMweLabel) return;
    const tokenId = el.dataset.vocabOpener;
    if (!tokenId) return;
    const mweLinkId = isMweLabel ? tokenId.slice('mwe:'.length) : null;
    // Ctrl/Cmd+Backspace on a chip discards the WHOLE word's proposal, like
    // on a cell (cells handle it themselves and mark the event consumed).
    if (keys.is('analyze.discard', e)) {
      if (e.defaultPrevented) return;
      const wordId = el.closest('[data-word-col]')?.dataset.wordCol;
      if (!wordId) return;
      e.preventDefault();
      if (this._refuseEmptyDiscard(wordId)) return;
      this.doc.discardWordAnalysis(wordId, this._wordKeyScope(wordId));
      return;
    }
    if (isEnter(e)) {
      e.preventDefault();
      // One link, so the pulse is on that link, and focus hops to the next
      // chip as before. Backspace below removes rather than confirms, and a
      // removal is its own announcement: the chip is simply gone.
      this._pulseLink(tokenId);
      this._reviewLink(() =>
        mweLinkId ? this.doc.confirmMweLink(mweLinkId) : this._acceptChipLink(tokenId),
      );
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      this._reviewLink(() =>
        mweLinkId
          ? this.doc.unlinkMwe(mweLinkId)
          : this.doc.unlinkVocab(this._linkTokenOf(tokenId)),
      );
    }
  },

  // Confirm/remove the focused suggestion, then advance to the next one —
  // captured BEFORE the mutation so the re-render lands focus on it. Confirming/
  // removing one token doesn't touch sibling chips, so the synchronous focus
  // usually survives lit's re-render; _restorePendingFocus re-affirms it.
  _reviewLink(mutate) {
    const next = this._adjacentChip('next');
    if (!next) {
      mutate();
      return;
    }
    this._runThenFocus({ vocabOpener: next.dataset.vocabOpener }, mutate);
    next.focus();
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
