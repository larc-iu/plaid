import { nextWordOf } from '@/domain/nextWord.js';
import { notifyWarning } from '@/utils/feedback';
import { t } from '@ui/lib/i18n.js';

// "Join with next word", in the word's popover (Luke, 2026-12-29): the word
// and the next one of its sentence become one, and the space between them
// goes. The write is the document's `joinWithNextWord`, shown at once, after
// the question a merge on the Tokenize tab asks when it deletes something.
// Not offered while the grid is read-only, on the last word of a sentence, or
// with anything but whitespace between the two (nextWord.js).
export const wordJoin = {
  _nextToJoin(tokenId) {
    return this.readOnly ? null : nextWordOf(this.doc, tokenId);
  },

  // The popover's row, null where it is not offered.
  _joinRow(tokenId) {
    const found = this._nextToJoin(tokenId);
    if (!found) return null;
    return {
      kind: 'join',
      label: t('Join with next word'),
      title: t('Join “{word}” and “{next}” into one word', {
        word: found.word.content,
        next: found.next.content,
      }),
      onSelect: () => this._joinWithNext(tokenId),
    };
  },

  // A cell of the word holding text that is not stored: refused and waiting to
  // be sent again, or in conflict with another person's (the cell engine). What
  // is typed in any other cell was sent as the cell was left, on the way here.
  // Not told by the input's `dataset.orig`, which is the value the cell was
  // last entered with, and still that after the text typed over it is saved.
  _unsavedCellOf(tokenId) {
    const cells = this.container.querySelectorAll(
      `[data-word-col="${tokenId}"] .igt-field[data-cell-key]`,
    );
    return [...cells].find(({ dataset: { cellKey } }) => {
      return this._cells.unsentOf(cellKey) || this._cells.conflictOf(cellKey);
    });
  },

  async _joinWithNext(tokenId) {
    const found = this._nextToJoin(tokenId);
    if (!found) return;
    const unsaved = this._unsavedCellOf(tokenId) ?? this._unsavedCellOf(found.next.id);
    if (unsaved) {
      this._closePopover(false, { only: true });
      unsaved.focus();
      notifyWarning(t('A cell of these words is not saved'), t('Nothing changed'));
      return;
    }
    const asked = this.confirmWordJoin?.([found.word, found.next]);
    this._closePopover(!asked, { only: true });
    if (asked && !(await asked)) {
      if (!this._destroyed) this._focusWord(tokenId);
      return;
    }
    // Read again after a question: the words may have changed under it.
    const now = this._destroyed ? null : this._nextToJoin(tokenId);
    if (now?.next.id !== found.next.id) return;
    this.doc.joinWithNextWord(tokenId);
    this._render(true);
    this._focusWord(tokenId);
  },

  // Focus on a word: its chip, or its first cell where it has none.
  _focusWord(tokenId) {
    const el =
      this._openerEl(`vocab:${tokenId}`) ??
      this.container.querySelector(`[data-word-col="${tokenId}"] .igt-field`);
    el?.focus({ preventScroll: true });
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
