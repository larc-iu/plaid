import { html, nothing } from 'lit-html';
import { ref } from 'lit-html/directives/ref.js';
import { SENTENCE_ACTION } from '@ui/components/shared/sentenceActions.js';
import { settledId } from '@ui/domain/pendingIds.js';
import { keys } from '@/lib/keymap.js';
import { typeText } from '@/lib/composeInput.js';
import { t } from '@ui/lib/i18n.js';
import { cellByKey } from './shared.js';

// Editing the text of one sentence in place: the Edit text action among a
// sentence's tools, and its key on any cell of the sentence. The box is the
// page's React component (SentenceTextBox), drawn into the bubble this keeps
// for it on the sentence's tools. The island asks for it through
// `onEditSentenceText`, the page opens it with `openTextBox`, and
// `onTextBoxHost` is told the place each time it is drawn or taken away.
// lucide's Pencil, as on the Baseline tab's Edit text.
const EDIT_ICON = html`<svg
  viewBox="0 0 24 24"
  width="12"
  height="12"
  fill="none"
  stroke="currentColor"
  stroke-width="2"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path
    d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"
  />
  <path d="m15 5 4 4" />
</svg>`;

// The gap between the tools and the bubble, and the least height its box is
// given, two lines of text.
const GAP = 4;
const LEAST_BOX = 50;

export const sentenceText = {
  // Offered on a writable view of a page that can open the box.
  _canEditText() {
    return !this.readOnly && !!this.onEditSentenceText;
  },

  _hasTextBox(sentenceId) {
    return this._textBox != null && settledId(this._textBox) === settledId(sentenceId);
  },

  // Whether a sentence has a letter to edit. In one of whitespace only the
  // place for new text would be against the next sentence's first word.
  _hasText({ pieces }) {
    return pieces.some((piece) => /[^\s\u0085]/u.test(piece.content));
  },

  _askEditText(sentenceId) {
    const index = (this.doc.sentences || []).findIndex((s) => s.id === sentenceId);
    if (index >= 0 && this._hasText(this.doc.sentences[index]))
      this.onEditSentenceText({ sentenceId, n: index + 1 });
  },

  _editTextControl(sentence, index) {
    // Its button stays while the save has the grid read-only.
    const open = this._hasTextBox(sentence.id);
    if (!open && (!this._canEditText() || !this._hasText(sentence))) return nothing;
    return html`
      <button
        type="button"
        class="igt-text-edit ${SENTENCE_ACTION}"
        aria-expanded=${open ? 'true' : 'false'}
        ?disabled=${this.readOnly}
        title=${t('Edit text of sentence {n} ({key})', {
          n: index + 1,
          key: keys.words('analyze.editText'),
        })}
        @mousedown=${
          // The cell being worked in keeps focus until the box takes it, so
          // focus has a cell to go back to.
          (e) => e.preventDefault()
        }
        @click=${(e) => {
          e.stopPropagation();
          this._askEditText(sentence.id);
        }}
      >
        ${EDIT_ICON} ${t('Edit text')}
      </button>
    `;
  },

  // The Edit text key, from anywhere in a sentence.
  _editTextKey(e) {
    if (!keys.is('analyze.editText', e) || !this._canEditText()) return false;
    const sentenceId = this._sentenceOf(document.activeElement);
    if (!sentenceId) return false;
    e.preventDefault();
    this._askEditText(sentenceId);
    return true;
  },

  // The place of the box, while it is open on the sentence. The grid's own
  // keys stay out of it.
  _textBoxPlace() {
    return html`<div
      class="igt-sentence-text"
      ${ref(this._onTextBoxPlace)}
      @keydown=${(e) => e.stopPropagation()}
    ></div>`;
  },

  _onTextBoxPlace(el) {
    this._textBoxEl = el ?? null;
    this.onTextBoxHost?.(this._textBoxEl);
  },

  // The side of the tools the bubble stands on, once its box is drawn in it:
  // over them, clear of the words, where all of it fits below the page's
  // pinned bars, else the side with more room. A text too long for that side
  // scrolls in the box, also when it grows as it is typed.
  placeTextBox() {
    const bubble = this._textBoxEl;
    const box = bubble?.querySelector('textarea');
    if (!box) return;
    box.style.maxHeight = '';
    const tools = bubble.parentElement.getBoundingClientRect();
    const bars = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    const height = bubble.offsetHeight;
    const above = tools.top - bars - GAP;
    const below = window.innerHeight - tools.bottom - 2 * GAP;
    const under = height > above && below > above;
    bubble.classList.toggle('igt-sentence-text--under', under);
    const rest = height - box.offsetHeight;
    const most = Math.max(LEAST_BOX, Math.floor((under ? below : above) - rest));
    box.style.maxHeight = `min(40vh, ${most}px)`;
  },

  // Open the box on a sentence. Focus goes back to the cell or button it is
  // on now once the box closes.
  openTextBox(sentenceId) {
    const active = document.activeElement;
    const from = this.container.contains(active) && !active.closest('[data-igt-pop]');
    this._textBoxFrom = {
      sentenceId,
      el: from ? active : null,
      cellKey: from ? active.dataset.cellKey : null,
    };
    this._resetPopover();
    this._textBox = sentenceId;
    this._render(true);
  },

  // Put the open box in view, on whichever page its sentence is.
  showTextBox() {
    const at = (this.doc.sentences || []).findIndex((s) => this._hasTextBox(s.id));
    if (at < 0) return;
    this._setPage(Math.floor(at / this._perPage()), false);
    const el = this._sentenceEl(this.doc.sentences[at].id);
    if (el) this._scrollSentenceIntoView(el, { nearest: true });
  },

  // `typedAhead` are the keys pressed while the save was on its way
  // (SentenceTextBox), for the cell that gets focus back.
  closeTextBox(typedAhead = []) {
    if (this._textBox == null) return;
    this._textBox = null;
    this._typedAhead = typedAhead;
    this._render(true);
    this._focusAfterTextBox();
  },

  // Focus back where it was when the box opened, unless the reader has put it
  // elsewhere. While the grid is still read-only for the save this waits for
  // it to take edits again (setReadOnly).
  _focusAfterTextBox() {
    const from = this._textBoxFrom;
    if (!from || this._textBox != null) return;
    const active = document.activeElement;
    if (active && active !== document.body) {
      this._textBoxFrom = null;
      return;
    }
    if (this.readOnly) return;
    this._textBoxFrom = null;
    const back =
      (from.cellKey && cellByKey(this.container, from.cellKey)) ||
      (!from.cellKey && from.el?.isConnected && from.el) ||
      this._sentenceEl(from.sentenceId)?.querySelector('.igt-text-edit');
    back?.focus({ preventScroll: true });
    if (from.cellKey && document.activeElement?.dataset.cellKey === from.cellKey) {
      this._typeKeys(this._typedAhead);
    }
  },

  // Keys pressed before their cell could take them, pressed now: a character
  // typed over the selection, an Enter or a Tab as the grid's own handlers
  // take it.
  _typeKeys(typed = []) {
    for (const { key, shiftKey } of typed) {
      const el = document.activeElement;
      if (!this.container.contains(el)) return;
      const press = new KeyboardEvent('keydown', {
        key,
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      if (el.dispatchEvent(press) && [...key].length === 1) typeText(el, key);
    }
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
