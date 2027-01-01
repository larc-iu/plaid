import { anchoredPos } from './shared.js';

// The one popover surface: where it opens, how it is sized and moved, and
// how it closes, whatever it is showing.
export const popover = {
  //
  // The anchoring machinery below (position, re-anchor on scroll, fit after
  // render, focus return) is generic; only its SELECTORS were vocab-specific.
  // Rather than rename `.igt-vocab-pop` / `[data-vocab-opener]` — which the
  // vocab e2e specs select on — every popover root also carries `data-igt-pop`
  // and every opener also carries `data-pop-opener="<variant>:<id>"`. The
  // variant is part of the opener key because one word can have both a vocab
  // opener and a comment badge, and an id alone would re-anchor a comment
  // popover onto the vocab chip.
  _popEl() {
    return this.container.querySelector('[data-igt-pop]');
  },

  _openerEl(key) {
    return key ? this.container.querySelector(`[data-pop-opener="${key}"]`) : null;
  },

  // Focus whatever the open popover nominates, once it is in the DOM.
  // (lit-html `autofocus` is unreliable on nodes inserted by a re-render
  // rather than initial parse.)
  _focusPopover() {
    const el = this.container.querySelector('[data-pop-autofocus]');
    if (!el) return;
    try {
      el.focus();
    } catch {
      /* noop */
    }
  },

  // How wide each popover variant is, for the placement math. Must match the
  // width its CSS actually renders at.
  _popWidth(variant = this._popover?.variant) {
    if (variant === 'comment') return 320;
    // A morpheme's chip lists the pair picker's rows (.igt-vocab-pop--pairs),
    // in a project with a lexicon: with none its popover is the plain one
    // (vocabPopover.js _spreadPopover).
    const pairs =
      this._popover?.kind === 'morpheme' && Object.keys(this.doc?.vocabularies || {}).length > 0;
    return pairs ? 360 : 240;
  },

  // The popover's state gone, and with it a comment thread's claim on the
  // live comment stream. Every path that takes a popover down comes through
  // here: closing it, replacing it with another, and going read-only.
  _resetPopover() {
    // The sentence the popover leaves is drawn without it by the next render
    // of the popover (_renderPopover).
    // Where it is drawn, which a split or merge of its sentence made
    // elsewhere can have moved since it opened.
    if (this._popover) {
      (this._popoverLeft ||= []).push(
        this._sentenceOf(this._popEl()) ?? this._popoverSentence ?? null,
      );
    }
    this._popoverSentence = null;
    this._releaseCommentLive?.();
    this._releaseCommentLive = null;
    this._popover = null;
    this._popoverPos = null;
    this._popoverSearch = '';
    this._popoverActiveIndex = 0;
    this._popoverCreateEdit = null; // string while the "+ Create" row is being edited
    // The type picked in the Type row for the entry being created, undefined
    // while none was picked (_newEntryType).
    this._popoverCreateType = undefined;
    // The morpheme "Continues at" is about to join, while the popover says
    // what that deletes (vocabPopover.js _piecesRow).
    this._popoverJoin = null;
    // "Make one morpheme" was pressed and says what it deletes (wordSplit.js).
    this._popoverOneAsked = false;
    clearTimeout(this._createClickTimer);
    this._createClickTimer = null;
    this._popoverReturnId = null;
  },

  // The sentence a popover's opener is in, null for an opener in none.
  _sentenceOf(anchorEl) {
    return anchorEl?.closest?.('[data-sentence-id]')?.dataset.sentenceId ?? null;
  },

  // Draw a change that only the popover shows: its opening, its closing, a
  // row highlighted, a search typed. Only the sentence it is in, and any a
  // popover left since the last render, are worked out again. A popover in
  // no sentence draws everything. `also` names more sentences to draw.
  _renderPopover(also = []) {
    const ids = [...(this._popoverLeft || []), ...also];
    if (this._popover) {
      // The sentence it is drawn in and the one its opener is in now, the
      // same but after its word moved to another sentence.
      const drawn = this._sentenceOf(this._popEl());
      if (drawn) ids.push(drawn);
      ids.push(
        this._sentenceOf(this._openerEl(this._popoverReturnId)) ?? this._popoverSentence ?? null,
      );
    }
    this._popoverLeft = null;
    this._render(true, ids.length && ids.every(Boolean) ? ids : null);
  },

  _openPopover(tokenId, kind, anchorEl) {
    this._resetPopover();
    this._popover = { tokenId, kind, variant: 'vocab' };
    this._popoverSentence = this._sentenceOf(anchorEl);
    this._popoverActiveIndex = null; // the render picks the best-ranked row
    this._popoverVocabId = null; // re-default to the linked item's vocab each open
    this._popoverReturnId = `vocab:${tokenId}`;
    this._popoverPos = this._computePopoverPos(anchorEl, undefined, this._popWidth('vocab'));
    this._ensurePrecedent();
    this._renderPopover();
    this._focusPopover();
    this._refreshVocabularies({ forPopover: true });
  },

  // The token an open lexicon popover is on can change its id under it: a
  // word's first gloss makes the word's morpheme, whose id goes from the
  // virtual one to a pending one to the server's. The popover follows the
  // morpheme to its new id, where it used to close when the save landed.
  _followPopover() {
    const p = this._popover;
    if (p?.variant !== 'vocab' || typeof p.tokenId !== 'string') return;
    const now = this.doc._currentMorphemeId?.(p.tokenId);
    if (!now || now === p.tokenId) return;
    p.tokenId = now;
    this._popoverReturnId = `vocab:${now}`;
  },

  // Every lexicon this editor can show, read again in the background: entries
  // somebody else has added, or this person has added in another tab, are not
  // in the copy this page loaded with, and the popover offered to make a
  // second entry of a headword it could not see. Asked for when the tab
  // regains focus (see `_onVisibility`) and when the lexicon popover opens
  // (`forPopover`). Otherwise never while a popover is open, so no row moves
  // under the hand reaching for it: the popover that asked is drawn again
  // when the read lands, unless the user has moved to a row or is editing a
  // new entry's form, and then its next key draws it. One read in flight at
  // a time. A popover that found a read already out, which then brought
  // nothing back (an edit landed meanwhile), asks for one more, since that
  // read may have started before what it should show.
  _refreshVocabularies({ forPopover = false, again = true } = {}) {
    if (this.readOnly || (this._popover && !forPopover)) return;
    const joined = Boolean(this._vocabRefresh);
    if (!this._vocabRefresh) {
      const ids = Object.keys(this.doc.vocabularies || {});
      if (!ids.length) return;
      this._vocabRefresh = Promise.all(ids.map((id) => this.doc.refreshVocabulary?.(id))).finally(
        () => {
          this._vocabRefresh = null;
        },
      );
    }
    if (!forPopover) return;
    const opened = this._popover;
    this._vocabRefresh.then((read) => {
      if (this._popover !== opened) return;
      if (!read?.some(Boolean)) {
        if (joined && again) this._refreshVocabularies({ forPopover: true, again: false });
        return;
      }
      if (this._popoverCreateEdit != null) return;
      if (this._popoverActiveIndex !== this._popoverPickedIndex) return;
      this._popoverActiveIndex = null;
      // The popover's sentence, and every sentence when an entry list read
      // again is not the one drawn (redraw.js _redrawWorld).
      this._renderPopover();
    });
  },

  // Move the highlighted popover row. `total` includes the virtual "create" row
  // when present, so ↓ past the last item lands on Create (keyboard-reachable).
  _movePopoverActive(delta, total) {
    if (total <= 0) return;
    const cur = this._popoverActiveIndex ?? 0;
    this._popoverActiveIndex = Math.max(0, Math.min(total - 1, cur + delta));
    this._renderPopover();
    // lit-html reuses the search node across this render, so focus is retained;
    // keep the active row visible.
    const active = this._popEl()?.querySelector('.is-active');
    if (active?.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
  },

  // Keep an open popover glued to its opener while the page/grid scrolls or
  // the window resizes. Patches the fixed coords directly (no re-render per
  // frame); closes only if the opener left the DOM (e.g. a reload re-derived
  // the grid).
  _repositionPopover() {
    if (!this._popover || this._repositionRaf) return;
    this._repositionRaf = requestAnimationFrame(() => {
      this._repositionRaf = null;
      if (!this._popover) return;
      this._followPopover();
      const opener = this._openerEl(this._popoverReturnId);
      // By the height it has, as _fitPopover places it: by the estimate a
      // taller list ended past the bottom of the window.
      const el = this._popEl();
      const pos = opener
        ? this._computePopoverPos(opener, el?.offsetHeight || undefined, this._popWidth())
        : null;
      if (!pos) {
        this._closePopover();
        return;
      }
      this._popoverPos = pos;
      if (el) {
        el.style.left = `${pos.left}px`;
        el.style.top = `${pos.top}px`;
      }
    });
  },

  // Centred under the opener, as fixed coords (see anchoredPos for why).
  // `height`: the popover's measured height once rendered (see _fitPopover);
  // before the first paint an estimate is used.
  _computePopoverPos(anchorEl, height = 280, width = 240) {
    return anchoredPos(anchorEl, { width, height, center: true });
  },

  // returnFocus: send focus back to the opener (for keyboard-driven closes —
  // Escape / Enter-select). Mouse/scroll/outside-click closes must NOT, or they
  // would steal focus from wherever the user clicked.
  //
  // `only`: the caller changed nothing but the popover, so only its sentence
  // is drawn again (_renderPopover). A close that follows other changes draws
  // everything.
  _closePopover(returnFocus = false, { only = false } = {}) {
    if (!this._popover) return;
    const returnId = this._popoverReturnId;
    this._resetPopover();
    if (only) this._renderPopover();
    else this._render(true);
    if (returnFocus && returnId != null) {
      const opener = this._openerEl(returnId);
      if (opener) {
        try {
          opener.focus();
        } catch {
          /* noop */
        }
      }
    }
  },

  // Re-anchor the open popover with its REAL height: the estimate that placed
  // it may be short (rows, notes, the create editor all vary), which in a short
  // viewport flipped it above the word and let it cover the word itself.
  _fitPopover() {
    if (!this._popover) return;
    const el = this._popEl();
    const opener = this._openerEl(this._popoverReturnId);
    if (!el || !opener) return;
    const pos = this._computePopoverPos(opener, el.offsetHeight || undefined, this._popWidth());
    if (!pos || (pos.left === this._popoverPos?.left && pos.top === this._popoverPos?.top)) return;
    this._popoverPos = pos;
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
  },

  // Browsers fire mousemove when content re-flows UNDER a stationary pointer
  // (a popover re-render, a row growing). Only a real pointer movement should
  // move the keyboard highlight, or Enter can land on a row the user never
  // hovered (TEST_PLAN finding 17).
  _pointerMoved(e) {
    const last = this._lastPointer;
    this._lastPointer = { x: e.clientX, y: e.clientY };
    return !last || last.x !== e.clientX || last.y !== e.clientY;
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
