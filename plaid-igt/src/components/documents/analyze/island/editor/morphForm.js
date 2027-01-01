import { sameStoredValue } from '@larc-iu/plaid-client';
import { splitChainText } from '@/domain/affixMarkers';
import { composeAppend, composePending } from '@/domain/compose';
import { blankAsEmpty } from '@/domain/blankValue';
import { ZERO_MORPH } from '@/domain/zeroMorph';
import { activeComposeTable, composePendingOn } from '@/lib/composeInput';
import { cellByKey, morphFormOf } from './shared.js';
import { cellKeyParts } from './cellKeys.js';
import { keys } from '@/lib/keymap.js';
import { isEnter } from '@ui/lib/chords.js';
import { t } from '@ui/lib/i18n.js';

// "-" and "=" out of splitChainText's sight, as two private-use characters,
// and back.
const HELD = { '-': String.fromCharCode(0xe000), '=': String.fromCharCode(0xe001) };
const held = (text) => text.replace(/[-=]/g, (c) => HELD[c]);
const unheld = (text) => text.replaceAll(HELD['-'], '-').replaceAll(HELD['='], '=');

// The morpheme form field: split, merge, and delete from the keyboard, paste
// that splits, and the commit of a form.
export const morphForm = {
  // `spot` is the piece the cell shows (grid.js _morphemes): `at` its place
  // among the word's pieces as said, `piece` which one of its morpheme it is,
  // `several` whether the morpheme has more, `before` the text of the piece
  // before it and `after` the piece after it (null for none).
  _morphFormKeydown(morph, word, spot) {
    return async (e) => {
      // While a split is in flight the destination cell doesn't exist yet, but
      // the (still-focused, not-disabled) source input keeps receiving keys.
      // Buffer them and replay into the new morpheme once it renders, so fast
      // typing ("ngo-ko") never drops characters (review: split key-drop).
      if (this._morphSplit) {
        if (this._composing(e)) return;
        e.preventDefault();
        const st = this._morphSplit;
        const lastSplit = st.splits?.[st.splits.length - 1];
        // A backslash code half-typed into the buffer: `-` and `=` belong to
        // the code (`\i-` is ɨ, `\-5` is ˥), not to a new boundary.
        const midCode = composePending(st.buffer, st.buffer.length, { escapedAt: st.escapedAt });
        if (isEnter(e)) st.commitKey = 'enter';
        else if (e.key === 'Tab') st.commitKey = 'tab';
        else if (e.key === 'Backspace') {
          // Takes back whatever was typed last: a boundary if one sits at the
          // end of the buffer, else a character.
          if (lastSplit && lastSplit.at === st.buffer.length) st.splits.pop();
          else st.buffer = st.buffer.slice(0, -1);
        } else if (
          (e.key === '-' || e.key === '=') &&
          !e.altKey &&
          !e.ctrlKey &&
          !e.metaKey &&
          !midCode
        ) {
          // A further split typed mid-flight ("ngo-ko-mi" fast): remember the
          // boundary (and whether it was a clitic one) instead of inserting a
          // literal, and replay it as another split once the new cell exists.
          st.splits = [...(st.splits || []), { at: st.buffer.length, joiner: e.key }];
        } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          // Composed as it goes, never in one pass at replay: `st.splits` holds
          // offsets into this buffer, and a late pass would move the text out
          // from under them.
          const next = composeAppend(st.buffer, e.key, {
            escapedAt: st.escapedAt,
            table: activeComposeTable(),
          });
          st.buffer = next.value;
          st.escapedAt = next.escapedAt;
        }
        // Arrows / Escape / etc. mid-flight are swallowed (no meaningful target).
        return;
      }
      if (this._composing(e)) return;
      this._conflictKeys(e);
      if (this._mweKeydown(e)) return;
      if (this._maybeConfirmWord(e)) return;
      if (this._maybeDiscardWord(e)) return;
      // The review sweep's chords belong to the container listener.
      if (this._isSweepChord(e)) return;
      if (this._maybeArrowOutOfCell(e)) return;
      if (this._analysisKeydown(e)) return;
      // A proposed form nobody changed is accepted by plain Enter, which then
      // moves on (review.js _maybeConfirmCell).
      if (this._maybeConfirmCell(e)) return;
      if (isEnter(e)) {
        e.preventDefault();
        if (!this._navMove(e.target, e.shiftKey ? 'prev' : 'next')) e.target.blur();
        return;
      }
      if (e.key === 'Tab') {
        // Same-tier like Enter (next/previous morpheme form); default tab-out
        // when the tier is exhausted.
        if (this._navMove(e.target, e.shiftKey ? 'prev' : 'next')) e.preventDefault();
        return;
      }
      // A chord bound to one of this cell's own actions is answered below,
      // not read as a move: rebinding the zero morph to Alt+Up left it dead,
      // because the cursor took the key first.
      const boundHere = keys.which(['morph.literalHyphen', 'morph.literalEquals', 'morph.zero'], e);
      if (e.key === 'ArrowDown' && !boundHere) {
        // Under a later piece are copies of the values, whose cells are in the
        // morpheme's own column.
        const own = spot.piece ? this._firstValueCell(morph.id) : null;
        if (own) {
          own.focus();
          e.preventDefault();
        } else if (this._navMove(e.target, 'down')) e.preventDefault();
        return;
      }
      if (e.key === 'ArrowUp' && !boundHere) {
        if (this._navMove(e.target, 'up')) e.preventDefault();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        this._escapeCell(e);
        return;
      }
      if (this.readOnly) return;
      const el = e.target;

      // Restore the optimistic DOM if a structural op was dropped/failed.
      //
      // `disabled` goes back to what READ-ONLY says, never to false: lit binds
      // it too, and it only writes an attribute that differs from the one it
      // last committed. A run that takes the document read-only mid-flight
      // (Auto-analyze does) makes lit write disabled once, and a hand-written
      // false after that is the last word — leaving one editable cell in a
      // read-only grid, whose commits the guards then drop in silence.
      // A structural edit shows before its call returns, and the render that
      // shows it clears the commit suppression below, so the cell's baseline is
      // set to what it shows first: the blur that follows then writes nothing
      // (and a cell lit reuses for a neighbour takes the neighbour's text).
      const stamped = el.dataset.orig;
      const settleBaseline = () => {
        el.dataset.orig = el.value;
      };
      const restore = (origValue) => {
        el.disabled = this.readOnly;
        if (origValue != null) el.value = origValue;
        if (stamped == null) delete el.dataset.orig;
        else el.dataset.orig = stamped;
        delete el.dataset.suppressCommit;
        this._pendingFocus = null;
        el.focus();
      };

      // Alt+0 types the zero morph. It sits with Alt+- and Alt+= because it is
      // the same gesture (Alt inserts a character this cell would otherwise
      // read as a command), and it earns a chord of its own rather than only
      // the `\0/` code because a zero is roughly one morpheme in eight in real
      // data, common enough that a student meets it on their first text.
      // The chord answers to the physical key as well as the character, since
      // macOS rewrites the character under Option (see @ui/lib/chords.js).
      // Asked for together, so the chord the person typed decides rather than
      // the order these are written in: on a layout where `=` is Shift+0,
      // Alt+= is also Alt+0, and the zero morph used to win.
      const inserts = boundHere;
      if (inserts === 'morph.zero') {
        e.preventDefault();
        this._insertLiteral(el, ZERO_MORPH);
        return;
      }
      // "-" splits at an affix boundary, "=" at a clitic boundary (the clitic
      // side is typed by the shared positional rule, see affixMarkers.js).
      // Ctrl/Cmd+- and Ctrl/Cmd+= are the browser's zoom keys: leave them.
      // A half-typed backslash code owns these keys first: 22 codes END in one
      // (`\i-` ɨ, `\l-` ɬ, `\u-` ʉ) and 18 BEGIN with one (the `\-5`..`\-1`
      // tone bars). Falling through lets beforeinput compose them.
      // Alt+- / Alt+= inserts the literal character (reduplication forms, forms
      // that contain a hyphen) rather than splitting the morpheme.
      const literal = inserts === 'morph.zero' ? null : inserts;
      if (literal && !composePendingOn(el)) {
        e.preventDefault();
        this._insertLiteral(el, literal === 'morph.literalHyphen' ? '-' : '=');
        return;
      }
      const joiner = e.key === '-' || e.key === '=' ? e.key : null;
      if (joiner && !e.altKey && !e.ctrlKey && !e.metaKey && !composePendingOn(el)) {
        e.preventDefault();
        const pos = el.selectionStart ?? el.value.length;
        const left = el.value.slice(0, pos);
        // Typed over a selection, which it replaces.
        const right = el.value.slice(el.selectionEnd ?? pos);
        // Nothing before the caret: a split would leave an empty morpheme.
        if (blankAsEmpty(left) === '') return;
        if (spot.several && this._cutsPiece(morph, right)) return;
        const orig = el.value;
        el.value = left;
        el.dataset.suppressCommit = '1';
        // The split shows as the call returns, so the new cell is there to
        // move into. Keys typed before it (a split refused by a check that
        // yields first) are buffered by the top-of-handler guard and replayed.
        this._morphSplit = {
          buffer: '',
          escapedAt: -1,
          commitKey: null,
          right,
          wordId: word.id,
          at: spot.at + 1,
        };
        settleBaseline();
        const shown = await this._showStructural(() =>
          this.doc.splitMorphemeMulti(morph.id, [left, right], {
            joiners: [joiner],
            piece: spot.piece,
          }),
        );
        const split = this._morphSplit;
        this._morphSplit = null;
        if (!shown) {
          restore(orig);
          return;
        }
        this._applyMorphSplitReplay(split);
        return;
      }

      // Plain Backspace only: Ctrl+Backspace, Cmd+Backspace and Option+Backspace
      // are the platform's delete-word and delete-to-line-start, and a
      // structural merge must never ride on one of those.
      if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const atStart = (el.selectionStart ?? 0) === 0 && (el.selectionEnd ?? 0) === 0;
        // A later piece is part of its morpheme, and goes into no other.
        if (spot.piece > 0 && (atStart || el.value.trim() === '')) {
          e.preventDefault();
          this._refusePieceMerge(morph);
          return;
        }
        // Delete an emptied non-first morpheme, with every piece it has. The
        // cursor goes to the piece before it.
        if (el.value.trim() === '' && spot.at > 0) {
          e.preventDefault();
          el.dataset.suppressCommit = '1';
          this._pendingFocus = { from: el, wordId: word.id, at: spot.at - 1, cursor: 'end' };
          settleBaseline();
          if (!(await this._showStructural(() => this.doc.deleteMorpheme(morph.id)))) {
            restore(null);
          }
          return;
        }
        // Merge into what is said before it when the cursor is at the very start.
        if (atStart && spot.at > 0) {
          e.preventDefault();
          el.dataset.suppressCommit = '1';
          this._pendingFocus = {
            from: el,
            wordId: word.id,
            at: spot.at - 1,
            cursor: spot.before.length,
          };
          settleBaseline();
          if (!(await this._showStructural(() => this.doc.mergeMorphemes(morph.id, el.value)))) {
            restore(null);
          }
          return;
        }
      }

      // Plain Delete at the very end merges the next one into this, as
      // Backspace at the start of the next does. Shift+Delete is a cut.
      if (
        e.key === 'Delete' &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.shiftKey &&
        spot.after &&
        el.selectionStart === el.value.length
      ) {
        e.preventDefault();
        if (spot.after.piece > 0) {
          this._refusePieceMerge(spot.after.m);
          return;
        }
        const typed = el.value;
        el.dataset.suppressCommit = '1';
        this._pendingFocus = { from: el, wordId: word.id, at: spot.at, cursor: typed.length };
        settleBaseline();
        const shown = await this._showStructural(() =>
          this.doc.mergeMorphemes(
            spot.after.m.id,
            this._morphCellAt(word.id, spot.at + 1)?.value,
            typed,
          ),
        );
        if (!shown) restore(null);
      }
    };
  },

  _refusePieceMerge(morph) {
    this.doc.refuse(
      t('A piece of “{form}” cannot be merged with the piece before it', {
        form: morphFormOf(morph),
      }),
    );
  },

  // The form cell of a word's piece, by its place among the pieces as said.
  _morphCellAt(wordId, at) {
    return this.container.querySelector(`.igt-morph-field[data-word="${wordId}"][data-at="${at}"]`);
  },

  // A press on the "-" or "=" drawn before the piece at `at` puts the caret at
  // the start of that piece, where Backspace merges it into the one before.
  _caretAfterJoint(e, wordId, at) {
    if (this.readOnly || e.button !== 0) return;
    // The browser would take focus off the cell again.
    e.preventDefault();
    const el = this._morphCellAt(wordId, at);
    el?.focus();
    el?.setSelectionRange(0, 0);
  },

  // The topmost value cell drawn for a morpheme, or null.
  _firstValueCell(morphId) {
    return (
      this._navFields().find((el) => {
        const { kind, row } = cellKeyParts(el.dataset.cellKey);
        return kind === 'ma' && row === morphId;
      }) ?? null
    );
  },

  // Whether a boundary typed or pasted before `rest` would cut a piece of a
  // morpheme in several in two, which is refused: after its end the boundary
  // starts another morpheme.
  _cutsPiece(morph, rest) {
    if (blankAsEmpty(rest) === '') return false;
    this.doc.refuse(t('A piece of “{form}” cannot be split', { form: morphFormOf(morph) }));
    return true;
  },

  // Flush keystrokes buffered while a split was in flight into the freshly
  // rendered + focused new morpheme cell, then honor a buffered commit key.
  // The morpheme id behind a form cell (`data-cell-key="mf:<id>"`).
  _morphIdOf(el) {
    const { kind, row } = cellKeyParts(el?.dataset?.cellKey);
    return kind === 'mf' ? row : null;
  },

  // `split` describes the cell the buffer belongs in: `left` and `right` are
  // the text around the caret as stored ('' and the split's right-hand form
  // for a fresh split), `buffer` the characters typed since, `splits` the
  // boundaries typed among them (offsets into `buffer`), `commitKey`
  // 'enter' or 'tab', whichever was typed last.
  async _applyMorphSplitReplay(split) {
    if (!split) return;
    const el = this._morphCellAt(split.wordId, split.at);
    if (!el) return; // new cell didn't render as expected — nothing to replay into
    el.focus(); // stamps dataset.orig with the stored form, for the commit
    const left = split.left || '';
    const right = split.right || '';
    const buffer = split.buffer || '';
    // Built from the split's own pieces rather than read off the cell, and
    // typed into place: buffered characters went in at the caret.
    const text = left + buffer + right;
    const caret = left.length + buffer.length;
    if (el.value !== text) {
      el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    try {
      el.setSelectionRange(caret, caret);
    } catch {
      /* not selectable */
    }
    // Further boundaries typed during the flight: split this cell again at
    // those positions (a real split each, never a literal; a "=" cut keeps
    // its clitic meaning). Keys typed while THAT split is in flight are
    // buffered again, against the last new piece, and replayed the same way,
    // so "ngo-ko-mi-ta" typed in one burst lands piece by piece however slow
    // the server is.
    const byCut = new Map();
    for (const { at, joiner } of split.splits || []) {
      const abs = left.length + at;
      if (abs > 0 && abs < text.length && !byCut.has(abs)) byCut.set(abs, joiner);
    }
    const cuts = [...byCut.keys()].sort((a, b) => a - b);
    if (cuts.length) {
      const segments = [];
      const joiners = [];
      let last = 0;
      for (const c of cuts) {
        segments.push(text.slice(last, c));
        joiners.push(byCut.get(c));
        last = c;
      }
      segments.push(text.slice(last));
      const morphId = this._morphIdOf(el);
      const lastCut = cuts[cuts.length - 1];
      const lastSeg = segments[segments.length - 1];
      const caretInLast = Math.max(0, Math.min(lastSeg.length, caret - lastCut));
      // This cell keeps the first segment. Show that now, so the blur that
      // moving on causes has nothing else to write (the render clears the
      // suppression flag; `orig` is realigned below once the split is stored).
      el.value = segments[0];
      el.dataset.suppressCommit = '1';
      const stampedBefore = el.dataset.orig;
      el.dataset.orig = el.value;
      this._morphSplit = {
        buffer: '',
        escapedAt: -1,
        commitKey: split.commitKey,
        splits: [],
        left: lastSeg.slice(0, caretInLast),
        right: lastSeg.slice(caretInLast),
        wordId: split.wordId,
        at: split.at + segments.length - 1,
      };
      const shown = await this._showStructural(() =>
        this.doc.splitMorphemeMulti(morphId, segments, { joiners }),
      );
      const chained = this._morphSplit;
      this._morphSplit = null;
      if (!shown) {
        el.value = text;
        if (stampedBefore == null) delete el.dataset.orig;
        else el.dataset.orig = stampedBefore;
        delete el.dataset.suppressCommit;
        el.focus();
        return;
      }
      await this._applyMorphSplitReplay(chained);
      return;
    }
    // A buffered Enter/Tab commits the new cell and advances (blur → commit).
    if (split.commitKey === 'enter') {
      if (!this._navMove(el, 'next')) el.blur();
    } else if (split.commitKey === 'tab') {
      this._navMove(el, 'next');
    }
  },

  // Paste-splitting: pasting text containing "-" or "=" into a morpheme form
  // splits it into a morpheme chain at those boundaries (the bulk-entry idiom
  // from the early single-input prototype — unambiguous here because the paste
  // target is a single known morpheme); "=" boundaries type their clitic side.
  // Boundary-free pastes fall through to the browser default.
  _onMorphPaste(morph, word, spot) {
    return async (e) => {
      if (this.readOnly) return;
      // Line breaks go, as the browser drops them from any other paste into a
      // one-line box.
      const text = (e.clipboardData?.getData('text/plain') ?? '').replace(/[\r\n]+/g, '');
      if (!/[-=]/.test(text)) return;
      e.preventDefault();
      const el = e.target;
      const s = el.selectionStart ?? el.value.length;
      const en = el.selectionEnd ?? s;
      // Only the pasted text's own boundaries split. A hyphen the cell held
      // already is part of a form ("wiki-wiki", typed with Alt+-).
      const combined = held(el.value.slice(0, s)) + text + held(el.value.slice(en));
      const chain = splitChainText(combined);
      const { joiners } = chain;
      const segments = chain.segments.map(unheld);
      if (segments.length <= 1) {
        // All boundaries were leading/trailing/doubled — just insert the cleaned text.
        el.value = segments[0] ?? '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      if (spot.several && this._cutsPiece(morph, el.value.slice(en))) return;
      const orig = el.value;
      const stamped = el.dataset.orig;
      el.value = segments[0];
      el.dataset.suppressCommit = '1';
      // The render that shows the split clears the suppression, so the
      // baseline is what the cell shows: a blur of it then writes nothing.
      el.dataset.orig = el.value;
      this._pendingFocus = {
        from: el,
        wordId: word.id,
        at: spot.at + segments.length - 1,
        cursor: 'end',
      };
      const shown = await this._showStructural(() =>
        this.doc.splitMorphemeMulti(morph.id, segments, { joiners, piece: spot.piece }),
      );
      if (!shown) {
        el.value = orig;
        if (stamped == null) delete el.dataset.orig;
        else el.dataset.orig = stamped;
        delete el.dataset.suppressCommit;
        this._pendingFocus = null;
        el.focus();
      }
    };
  },

  // `label(value)` is the History label of the write (see _editLabel).
  _commitMorphForm(e, morphId, spot, label = null) {
    if (this._blurWhileDrawing(e)) return;
    const el = e.target;
    // Leaving the cell: what focus took up is the input's own now (cell engine).
    const taken = this._cells.leave(el.igtFocusKey ?? el.dataset.cellKey);
    if (this.readOnly) return;
    if (el.dataset.suppressCommit) {
      delete el.dataset.suppressCommit;
      return;
    }
    if (!this._stillFocusedCell(el)) return;
    const next = this._leftValue(el);
    this._syncCellClasses(el, next);
    if (sameStoredValue(next, el.dataset.orig ?? '')) {
      this._leaveUnchanged(el);
      // A value put back and let go: a suggestion it hid is drawn again.
      if (taken) this._render(true);
      return;
    }
    if (this._lostOnLeave(el, next)) return;
    this._runKeepingFocus(el, next, () =>
      this.doc.labelled(label?.(next), () =>
        this.doc.updateMorphemeForm(morphId, next, { piece: spot.piece }),
      ),
    );
    const to = cellKeyParts(e.relatedTarget?.dataset?.cellKey);
    if (to.kind === 'ma' && to.row === morphId && !spot.several) {
      this._followJoined(el.dataset.word, spot.at, to.field);
    }
  },

  // Focus was on its way from a form cell to the value cell `field` under it.
  // A closing piece typed there ("_t") is part of an earlier morpheme by now,
  // and that cell is a copy: focus goes to the one it copies. After the event,
  // so that the browser has given up on the cell that went.
  _followJoined(wordId, at, field) {
    queueMicrotask(() => {
      if (this._destroyed || document.activeElement !== document.body) return;
      const el = this._morphCellAt(wordId, at);
      const { row, field: piece } = cellKeyParts(el?.dataset?.cellKey);
      if (piece) cellByKey(this.container, `ma:${row}:${field}`)?.focus();
    });
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
