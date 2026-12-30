import { html } from 'lit-html';
import { t } from '@ui/lib/i18n.js';
import { isEnter } from '@ui/lib/chords.js';
import { keys } from '@/lib/keymap.js';
import { AUTO_LINK_SOURCE, buildItemIndex, linkSuggestionsForWord } from '@/domain/autoLink';
import { linkCountsState } from '@/domain/precedentCache';
import { SLOT_LINK } from '@/domain/precedent';
import { canReach, isDrawn, numHtml } from './shared.js';

const NONE = new Map();

// Link suggestions (domain/autoLink.js): the entry an unlinked word or
// morpheme would take, drawn as a gray chip where the hidden "+ link" opener
// sits, and written only when a person accepts it. Nothing is stored for it,
// so exports, search, the archive and the assistant never see one.
//
// Gray italic is a guess's look (a placeholder, nothing stored), never
// violet, which is what a machine wrote. Read-only views and History draw
// none, as they draw no gloss guess, and nothing is drawn while the counts
// load, so a chip never changes its entry a second after the page shows.
// When the counts were cut at the server's cap or could not be read, the rule
// runs with no counts at all, never part of them: a form with exactly one
// entry is suggested it, and a form with several is suggested nothing
// (REV-CP-3, the owner's option b, as the Auto-analyze link step did).
//
// What a chip reads is the redraw's contract (redraw.js): the counts for the
// forms of its own word (changedForms, with the lowercased forms in
// formsOfSentence), the vocabularies' entry lists, and whether the counts are
// whole, all three in `_redrawWorld` or the changed forms.
//
// Accepting: Enter on a chip writes that link with the adoption stamp a
// gloss guess gets, and Ctrl/Cmd+Enter in any cell of a word writes the
// word's chips with its guesses (review.js).
export const suggestions = {
  // Whether this view draws link suggestions, and from what: false for
  // none, 'whole' from the project's counts, 'cut' or 'failed' from no counts
  // (the only entry of a form). In the redraw's world list, so a change of
  // state draws every sentence again.
  _suggestsLinks() {
    if (this.readOnly || !this.doc || this.doc.asOf) return false;
    if (!Object.keys(this.doc.vocabularies || {}).length) return false;
    // None while the analysis suggestions' sources are read, so a chip never
    // shows on a word that is about to show a whole analysis instead.
    if (this._analysisStatus() === 'loading') return false;
    const state = linkCountsState(this.doc, this._ignoredCfg);
    return state === 'loading' ? false : state;
  },

  // The entry index the rule matches forms against, and each entry by id with
  // its vocabulary's id, kept while every vocabulary's entry list is the same
  // list (a link write changes the vocabularies object, not their entries).
  _itemIndexMemoFor() {
    const vocabs = this.doc.vocabularies || {};
    const lists = Object.values(vocabs).map((v) => v?.items);
    const kept = this._itemIndexMemo;
    if (kept && kept.lists.length === lists.length && kept.lists.every((l, i) => l === lists[i])) {
      return kept;
    }
    const byId = new Map();
    for (const [vocabId, v] of Object.entries(vocabs)) {
      for (const it of v?.items || []) byId.set(it.id, { ...it, vocabId });
    }
    this._itemIndexMemo = { lists, items: buildItemIndex(vocabs), byId };
    return this._itemIndexMemo;
  },

  _itemIndex() {
    return this._itemIndexMemoFor().items;
  },

  // What the rule reads, the same object while none of it changed, or null
  // when nothing is suggested.
  _linkSuggestCtx() {
    const state = this._suggestsLinks();
    if (!state) return null;
    const tally = state === 'whole' ? this._precedentTally() : null;
    const items = this._itemIndex();
    const morphemes = this._morphemesShown();
    const ignoredCfg = this._ignoredCfg;
    const c = this._suggestCtx;
    if (
      c &&
      c.tally === tally &&
      c.items === items &&
      c.morphemes === morphemes &&
      c.ignoredCfg === ignoredCfg
    ) {
      return c;
    }
    this._suggestCtx = { tally, items, morphemes, ignoredCfg, byWord: new WeakMap() };
    return this._suggestCtx;
  },

  // tokenId -> suggestion for one word and its morphemes, worked out once
  // per word object and context, so a page costs one pass over its words.
  _linkSuggestionsOf(word) {
    const ctx = this._linkSuggestCtx();
    if (!ctx || !word) return NONE;
    // A word showing an analysis suggestion shows no link suggestion of its
    // own (analysisSuggestions.js): the analysis carries its links.
    if (this._analysisSuggestionOf(word)) return NONE;
    let out = ctx.byWord.get(word);
    if (!out) {
      out = linkSuggestionsForWord(word, ctx);
      ctx.byWord.set(word, out);
    }
    return out;
  },

  // What the chip and its tooltip say the suggestion stands on.
  _suggestionBasis(sg) {
    return sg.count
      ? t('linked {n, plural, one {# time} other {# times}} in this project', { n: sg.count })
      : t('the only entry with this form');
  },

  // What the opener of token `id` shows for suggestion `sg` (grid.js
  // _vocabFace): the entry and its number in the guess's gray, a tooltip
  // saying what it stands on, and the suggestion itself, which rides on the
  // element as a property, never a data attribute lit would leave stale. A
  // click opens the lexicon popover with the suggested entry first, and
  // Enter accepts (_suggestionKeydown).
  _suggestionShown(id, sg, formText) {
    const item = this._entryOf(sg.vocabItemId);
    const entry = this._entryLabel(item ?? { form: '' });
    this._recordSuggestion('suggestion.shown', {
      targetId: id,
      field: SLOT_LINK,
      value: sg.vocabItemId,
      source: AUTO_LINK_SOURCE,
    });
    return {
      face: html`${item?.form ?? ''}${numHtml(item ? this._itemNumber(item) : null, 'igt-vocab')}`,
      title: t(
        'Suggested link: {entry}, {basis}. Enter to accept it, {key} to accept the whole word',
        { entry, basis: this._suggestionBasis(sg), key: keys.words('analyze.accept') },
      ),
      label: t('Link {form} to {entry}: suggested', { form: formText ?? '', entry }),
      suggest: { targetId: id, vocabItemId: sg.vocabItemId },
    };
  },

  // An entry by id, with its vocabulary's id, from any vocabulary.
  _entryOf(itemId) {
    return this._itemIndexMemoFor().byId.get(itemId) ?? null;
  },

  // The entry the gray chip on `tokenId` suggests, with its vocabulary's id,
  // or null: read off the chip as drawn, so the popover lists what is shown.
  _suggestedEntryOf(tokenId) {
    const chip = [...this.container.querySelectorAll('button.igt-vocab__hint--guess')].find(
      (el) => el.igtSuggest?.targetId === tokenId,
    );
    return chip ? this._entryOf(chip.igtSuggest.vocabItemId) : null;
  },

  // A morpheme chip's pair rows (pairPicker.js) with the suggested entry's
  // rows first and the keyboard on the first of them, while nothing is typed.
  // A gloss already there that is another entry's own puts the keyboard on
  // that entry: "sing" typed on sai is sai 2 "sing", not the suggested sai 1
  // "water".
  _suggestedPairsFirst({ rows, more }, suggestedId, search) {
    const mine = suggestedId && !search.trim() ? rows.filter((r) => r.itemId === suggestedId) : [];
    if (!mine.length) return { limited: rows, truncated: more, best: this._pairDefaultRow(rows) };
    const limited = [...mine, ...rows.filter((r) => r.itemId !== suggestedId)];
    return { limited, truncated: more, best: Math.max(0, this._ownValueRow(limited)) };
  },

  // Enter on a gray chip: write its link, stamped as an adopted guess, and
  // move to the next gray chip, as Enter on a violet one moves to the next.
  // True when the key was taken.
  _suggestionKeydown(e) {
    const el = e.target;
    if (!el?.classList?.contains('igt-vocab__hint--guess') || !el.igtSuggest) return false;
    if (!isEnter(e) || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return false;
    e.preventDefault();
    const { targetId } = el.igtSuggest;
    const next = this._grayChipAfter(el);
    this._pulseLink(targetId);
    const accept = () => this._acceptSuggestedLink(el.igtSuggest);
    if (next) {
      this._runThenFocus({ vocabOpener: next.dataset.vocabOpener }, accept);
      next.focus();
    } else this._runThenFocus({ vocabOpener: targetId }, accept);
    return true;
  },

  // The accept key on a gray chip takes its whole word, as its tooltip says
  // and as in the word's cells. Focus stays on the chip, which is on no row.
  _grayChipAccept(e) {
    const el = e.target;
    if (!el?.classList?.contains('igt-vocab__hint--guess')) return false;
    const wordId = el.closest('[data-word-col]')?.dataset.wordCol;
    if (!wordId) return false;
    this._runThenFocus({ vocabOpener: el.dataset.vocabOpener }, () =>
      this._maybeConfirmWord(e, wordId),
    );
    return e.defaultPrevented;
  },

  _grayChipAfter(el) {
    const chips = [
      ...this.container.querySelectorAll('button.igt-vocab__hint--guess:not([disabled])'),
    ].filter(canReach);
    return chips[chips.indexOf(el) + 1] ?? null;
  },

  _acceptSuggestedLink({ targetId, vocabItemId }) {
    const stamp = this.doc.adoptStamp(AUTO_LINK_SOURCE, { value: vocabItemId });
    const event = this._suggestionEvent('suggestion.adopted', {
      targetId,
      field: SLOT_LINK,
      value: vocabItemId,
      source: AUTO_LINK_SOURCE,
    });
    return this._recordWhenSaved(
      this.doc.linkVocab(targetId, vocabItemId, stamp, { kind: 'guess-adoption' }),
      event ? [event] : [],
    );
  },

  // The gray chips of one word's column, as confirmWordAnalysis's `links`.
  _wordLinkAdoptions(wordId) {
    const col = this.container.querySelector(`[data-word-col="${wordId}"]`);
    if (!col) return [];
    return [...col.querySelectorAll('button.igt-vocab__hint--guess')]
      .filter(isDrawn)
      .map((el) => el.igtSuggest)
      .filter(Boolean)
      .map(({ targetId, vocabItemId }) => ({
        targetId,
        vocabItemId,
        metadata: this.doc.adoptStamp(AUTO_LINK_SOURCE, { value: vocabItemId }),
      }));
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
