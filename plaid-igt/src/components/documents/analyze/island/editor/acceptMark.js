import { html, render, svg, nothing } from 'lit-html';
import { t } from '@ui/lib/i18n.js';
import { keys } from '@/lib/keymap.js';
import { ariaKeys } from '../../../media/ariaKeys.js';
import { ICON } from './chrome.js';
import { cellByKey, isDrawn } from './shared.js';

// lucide's Check, the Media tab's own mark for accepting a transcript row.
const CHECK = svg`<path d="M20 6 9 17l-5-5" />`;
// The mark's height and the pixel over it (igt-editor.css).
const MARK_ROOM = 16;

// The check mark that accepts a word (Luke, 2026-12-29): under the column of
// the word pointed at and of the word being worked in, while something stored
// there awaits review by this writer. A press does what the accept key does
// (review.js _acceptWord) and leaves focus and the view where they are.
//
// A page holds hundreds of words and shows two marks at most, so they are not
// in the grid's template: two holders, one for the pointer and one for focus,
// are put into the word's column by hand. A column's children are a static
// template, so lit never meets the holder, and a column it takes away takes
// the holder with it. Each draw puts the holders where they belong again.
export const acceptMark = {
  _initAcceptMarks() {
    const holder = () => {
      const el = document.createElement('span');
      el.className = 'igt-accept-holder';
      return el;
    };
    this._acceptAt = { pointer: null, focus: null };
    this._acceptHolders = { pointer: holder(), focus: holder() };
    // A finger points at nothing: its word is the one it puts focus in.
    this._onAcceptPointer = (e) => {
      if (e.pointerType === 'touch') return;
      this._acceptOn('pointer', e.type === 'pointerleave' ? null : this._wordColOf(e.target));
    };
    // Focus leaving for another cell is told by the focusin that follows. One
    // a drawing moves is read once the drawing is done (_placeAcceptMarks).
    this._onAcceptFocus = (e) => {
      if (this._drawing) return;
      if (e.type === 'focusin') this._acceptOn('focus', this._wordColOf(e.target));
      else if (!this.container.contains(e.relatedTarget)) this._acceptOn('focus', null);
    };
    this.container.addEventListener('pointerover', this._onAcceptPointer);
    this.container.addEventListener('pointerleave', this._onAcceptPointer);
    this.container.addEventListener('focusin', this._onAcceptFocus);
    this.container.addEventListener('focusout', this._onAcceptFocus);
  },

  _dropAcceptMarks() {
    this.container.removeEventListener('pointerover', this._onAcceptPointer);
    this.container.removeEventListener('pointerleave', this._onAcceptPointer);
    this.container.removeEventListener('focusin', this._onAcceptFocus);
    this.container.removeEventListener('focusout', this._onAcceptFocus);
  },

  _wordColOf(el) {
    return el?.closest?.('[data-word-col]') ?? null;
  },

  _acceptOn(which, col) {
    const wordId = col?.dataset.wordCol ?? null;
    if (wordId === this._acceptAt[which]) return;
    this._acceptAt[which] = wordId;
    this._placeAcceptMarks();
  },

  // Put each mark under its word, or take it away. After a drawing as well:
  // what a word holds, and where it is, may have changed.
  _placeAcceptMarks({ drawn = false } = {}) {
    const at = this._acceptAt;
    if (drawn) {
      const active = document.activeElement;
      at.focus = this.container.contains(active)
        ? (this._wordColOf(active)?.dataset.wordCol ?? null)
        : null;
    }
    this._placeAcceptMark('focus', at.focus);
    this._placeAcceptMark('pointer', at.pointer === at.focus ? null : at.pointer);
  },

  _placeAcceptMark(which, wordId) {
    const holder = this._acceptHolders[which];
    const col =
      wordId && !this.readOnly && this._wordHasUnverified(wordId)
        ? this.container.querySelector(`[data-word-col="${wordId}"]`)
        : null;
    if (!col) {
      holder.remove();
      return;
    }
    const word = this.doc.tokenLookup?.get(wordId)?.content ?? '';
    render(
      this._acceptButton({
        title: t('Accept word · {key}', { key: keys.words('analyze.accept') }),
        label: t('Accept {word}', { word }),
        run: () => this._pressAcceptWord(wordId),
      }),
      holder,
    );
    if (holder.parentNode !== col) col.append(holder);
  },

  // The room the mark takes right under `el`, a cell in its word's last row: a
  // list opening there stands below it. None under a cell higher up.
  _acceptRoomUnder(el) {
    const col = this._wordColOf(el);
    if (!col || this.readOnly || !this._wordHasUnverified(col.dataset.wordCol)) return 0;
    const under = col.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom;
    return under < MARK_ROOM ? under + MARK_ROOM : 0;
  },

  // The same mark after a sentence field's value (grid.js _sentenceAnnos), in
  // the template, since a sentence has few. The style shows it while the row
  // is pointed at or worked in.
  _sentenceAcceptMark(sentence, index, name) {
    const span = sentence.annotations?.[name];
    // Not over a value put back unsent, which is not the one an accept takes.
    const shows =
      !this.readOnly &&
      !!span?.value &&
      this.doc.reviewable(span.metadata) &&
      !this._cells.unsentOf(`sa:${sentence.id}:${name}`);
    return html`<span class="igt-accept-anchor"
      >${shows
        ? this._acceptButton({
            title: t('Accept {field} · {key}', {
              field: name,
              key: keys.words('analyze.accept'),
            }),
            label: t('Accept {field} of sentence {n}', { field: name, n: index + 1 }),
            run: (e) =>
              this._pressAcceptSentence(
                e.currentTarget
                  .closest('.igt-sentence-anno')
                  ?.querySelector('textarea.igt-field--sentence'),
              ),
          })
        : nothing}</span
    >`;
  },

  // Not a Tab stop: the accept key is the keyboard's way. The press leaves
  // focus where it was, so what is typed in a cell stays typed there.
  _acceptButton({ title, label, run }) {
    return html`<button
      type="button"
      class="igt-accept"
      tabindex="-1"
      title=${title}
      aria-label=${label}
      aria-keyshortcuts=${ariaKeys('analyze.accept')}
      @mousedown=${(e) => e.preventDefault()}
      @click=${run}
    >
      ${ICON(CHECK, '', 'igt-accept__icon')}
    </button>`;
  },

  _pressAcceptWord(wordId) {
    const col = this.container.querySelector(`[data-word-col="${wordId}"]`);
    if (!col || this.readOnly) return;
    const active = document.activeElement;
    const cell = col.contains(active) && active.classList.contains('igt-field') ? active : null;
    // A screen reader can put focus on the mark, which goes with the accept.
    const onMark = this._acceptHolders.focus.contains(active);
    this._acceptWord(wordId, cell, { stay: true });
    if (onMark && !this.container.contains(document.activeElement)) {
      const now = this.container.querySelector(`[data-word-col="${wordId}"]`);
      [...(now?.querySelectorAll('.igt-field') ?? [])]
        .find(isDrawn)
        ?.focus({ preventScroll: true });
    }
  },

  _pressAcceptSentence(el) {
    if (el && !this.readOnly) this._acceptSentenceField(el, { stay: true });
  },

  // An accept that goes nowhere saves what is typed in the cell with focus,
  // as leaving the cell does, and the caret stays in it.
  _saveTypedInPlace(el) {
    if (!el || el !== document.activeElement || el.value === (el.dataset.orig ?? '')) return;
    const { selectionStart, selectionEnd } = el;
    const key = el.dataset.cellKey;
    // Nobody pressed elsewhere: a value refused stays in the cell to be fixed.
    this._pointerLeaving = false;
    el.blur();
    const cell = el.isConnected ? el : cellByKey(this.container, key);
    if (!cell) return;
    // Focus coming back is no visit: a governed cell opens no list.
    this._skipAltsOnFocus = true;
    cell.focus({ preventScroll: true });
    this._skipAltsOnFocus = false;
    try {
      cell.setSelectionRange(selectionStart, selectionEnd);
    } catch {
      /* not selectable */
    }
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
