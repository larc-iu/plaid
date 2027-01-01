import { html } from 'lit-html';
import { provState, PROV_STATES } from '@larc-iu/plaid-client';
import { entrySplit } from '@/domain/entrySplit.js';
import { trimIgnoredEdges } from '@/domain/igtConfig';
import { notifyWarning } from '@/utils/feedback';
import { t } from '@ui/lib/i18n.js';
import { morphFormOf, tlit } from './shared.js';

const named = (span) => (span?.value ?? '') !== '';

// A link or a value of the morpheme that is not an unconfirmed machine's.
const holdsPersonsWork = (m) =>
  (!!m.vocabItem && m.vocabItem.prov !== PROV_STATES.MACHINE) ||
  Object.values(m.annotations || {}).some(
    (span) => named(span) && provState(span.metadata) !== PROV_STATES.MACHINE,
  );

// Every link and value of the morphemes, in the order they are read.
const lostWith = (morphemes) =>
  morphemes
    .flatMap((m) => [
      ...(m.vocabItem ? [t('the link to “{entry}”', { entry: m.vocabItem.form })] : []),
      ...Object.entries(m.annotations || {})
        .filter(([, span]) => named(span))
        .map(([field, { value }]) => t('{field} “{value}”', { field, value })),
    ])
    .join(', '); // i18n-ignore: punctuation between whole phrases

// Two rows of the link popover that change a word's morphemes: on the
// morpheme of an unsplit word, the split into two lexicon entries
// (domain/entrySplit.js), and on a split word, "Make one morpheme".
export const wordSplit = {
  // The list's row for the split, null where none is offered. A morpheme with
  // a link has its entry already.
  _splitRow(morphId) {
    if (this.readOnly) return null;
    const { morph, word } = this._morphContext(morphId) ?? {};
    if (!morph || word.morphemes.length !== 1 || morph.vocabItem) return null;
    const form = morphFormOf(morph);
    const split = entrySplit({
      form,
      lexiconForm: trimIgnoredEdges(form, this._ignoredCfg),
      lexicons: this._pickerLexicons(),
    });
    return split && { split, wordId: word.id };
  },

  _splitRowCells({ split: { forms, joiner } }) {
    const chain = html`<span class="igt-vocab-pop__form" dir="auto">${forms.join(joiner)}</span>`;
    return html`<span class="igt-vocab-pop__main"
      ><span>${tlit({ split: chain }, (m) => t('Split: {split}', m))}</span></span
    >`;
  },

  // The write typing the boundary in the morpheme row makes.
  _pickSplit(morphId, { split: { forms, joiner }, wordId }, returnFocus = false) {
    if (this._stopAtUnsaved(wordId)) return;
    this._closePopover(returnFocus, { only: true });
    this._runThenFocus({ vocabOpener: morphId }, () =>
      this.doc.splitMorphemeMulti(morphId, forms, { joiners: [joiner] }),
    );
  },

  // "Make one morpheme" in a split word's popover. Not offered where the
  // morphemes it deletes are hidden. Where a person made or confirmed a link or
  // a value of one, it is done on a second press, of the row that comes under a
  // line saying what goes, as with "Continues at" (vocabPopover.js _piecesRow).
  _oneMorphemeRows(wordId) {
    const word = this.doc.tokenLookup?.get(wordId);
    if (this.readOnly || !this._morphemesShown() || !(word?.morphemes?.length > 1)) return [];
    const write = () => {
      if (this._stopAtUnsaved(wordId)) return;
      this._closePopover(true, { only: true });
      this._runThenFocus({ vocabOpener: wordId }, () => this.doc.makeOneMorpheme(wordId));
    };
    const asks = word.morphemes.some(holdsPersonsWork);
    const title = t('Replace the morphemes of “{form}” with one, without their links and values', {
      form: word.content,
    });
    const rows = [
      {
        kind: 'one',
        label: t('Make one morpheme'),
        title,
        onSelect: () => {
          if (!asks) return write();
          if (this._stopAtUnsaved(wordId)) return;
          this._popoverOneAsked = true;
          this._renderPopover();
        },
      },
    ];
    if (asks && this._popoverOneAsked) {
      rows.push({
        kind: 'one',
        label: t('Make one'),
        title,
        note: t('Making one morpheme deletes {items}.', { items: lostWith(word.morphemes) }),
        onSelect: write,
      });
    }
    return rows;
  },

  // Text typed in a cell of the word and not stored is not dropped: the cursor
  // goes to it instead, as "Join with next word" does.
  _stopAtUnsaved(wordId) {
    const unsaved = this._unsavedCellOf(wordId);
    if (!unsaved) return false;
    this._closePopover(false, { only: true });
    unsaved.focus();
    notifyWarning(t('A cell of this word is not saved'), t('Nothing changed'));
    return true;
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
