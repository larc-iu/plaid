import { notifyInfo } from '@/utils/feedback';
import { t } from '@ui/lib/i18n.js';
import { entryForm } from '@larc-iu/plaid-client';
import { sameFormUnlinked, sameFormUnanalyzed } from '@/domain/linkEverywhere.js';
import { filterAnalysis } from '@/domain/analysisMemory.js';

// Linking a token to a lexicon entry: confirm, toggle, create, link every
// other unlinked form like it, and the hand-off to Auto-analyze.
export const linking = {
  // The toolbar button opens the React AutoAnalyzeDialog (rendered by the
  // AnalyzeIsland shell): translate, then an `analyze` service proposes
  // segmentation and glosses, then a link-vocab service links (the built-in
  // rules are gray suggestions in the grid), the same service-selection
  // idiom as the Media/Tokenize tabs. The island only asks for it to open (the
  // `onOpenAutoAnalyze` its mount handed it); results land via the shared doc's
  // reload.
  _openAutoAnalyze() {
    this.onOpenAutoAnalyze?.();
  },

  // Run a doc mutation with a focus target to re-affirm after the render it
  // causes (a popover action re-renders the opener/chip node, so a synchronous
  // focus return is lost; E2: focus never lost). A mutation that turns out to
  // be a no-op — a confirm on a link a second click already confirmed —
  // renders nothing, and a target left waiting would be honored by the next
  // unrelated render, wherever focus was by then. So a target its own
  // mutation did not consume is dropped once that mutation settles.
  _runThenFocus(target, fn) {
    this._pendingFocus = target;
    return Promise.resolve(fn()).then((result) => {
      if (this._pendingFocus === target) this._pendingFocus = null;
      return result;
    });
  },

  // "Link every ‹roa› in this text": the popover's row for the other unlinked
  // tokens reading the same as the one just linked. A row, never a default:
  // FLEx links them all on every link, which the first real user called
  // mightily annoying. Only tokens with no link of their own are taken.
  _linkEverywhere(tokenId, kind, formText, currentItem, returnFocus = false) {
    const ids = sameFormUnlinked(this.doc.sentences, kind, formText, tokenId);
    if (!ids.length || !currentItem) return;
    this._closePopover(returnFocus, { only: true });
    this._runThenFocus({ vocabOpener: tokenId }, () =>
      this.doc.linkVocabMany(ids, currentItem.id),
    ).then((ok) => {
      if (ok) {
        notifyInfo(
          t('Linked {n, number} more “{form}” to {entry}', {
            n: ids.length,
            form: formText,
            entry: this._entryLabel(currentItem),
          }),
          t('Linked in this text'),
        );
      }
    });
  },

  // The same, asked before this token has a link: it and the others go to the
  // entry in one operation ("all ×4" on a popover row, Shift+Enter).
  // `count` is how many of them have no link yet: a token that already has
  // one keeps it (linkVocabMany leaves a linked token alone), and the others
  // go with the gesture.
  _linkAll(tokenId, formText, item, others, returnFocus = false, count = others.length + 1) {
    this._closePopover(returnFocus, { only: true });
    this._runThenFocus({ vocabOpener: tokenId }, () =>
      this.doc.linkVocabMany([this._linkTokenOf(tokenId), ...others], item.id),
    ).then((ok) => {
      if (ok) {
        notifyInfo(
          t('Linked {n, number} “{form}” to {entry}', {
            n: count,
            form: formText,
            entry: this._entryLabel(item),
          }),
          t('Linked in this text'),
        );
      }
    });
  },

  // sameFormUnanalyzed as far as the grid shows: with morphemes hidden what
  // spreads is the word's own links and values, the link its chip shows from
  // its only morpheme among them (as a word link, filterAnalysis), and a word
  // with none of these offers nothing.
  _sameFormUnanalyzed(tokenId) {
    const like = sameFormUnanalyzed(this.doc.sentences, tokenId, this._ignoredCfg);
    if (!like || this._morphemesShown()) return like;
    const analysis = filterAnalysis(like.analysis, { morphemes: false });
    return analysis ? { ...like, analysis } : null;
  },

  // "Analyze every ‹again› in this text like this": the popover's row for the
  // other words spelled the same that nobody has analyzed. `like` is
  // _sameFormUnanalyzed's answer, read when the row was drawn; the mutation
  // checks each word again.
  _analyzeEverywhere(tokenId, like, returnFocus = false) {
    this._closePopover(returnFocus, { only: true });
    this._runThenFocus({ vocabOpener: tokenId }, () =>
      // The word the analysis came from is confirmed with it: asking for it
      // to be spread is endorsing it. Hidden morphemes are not.
      this.doc.applyAnalysisToWords(like.ids, like.analysis, {
        confirm: [tokenId],
        morphemes: this._morphemesShown(),
      }),
    ).then((count) => {
      if (count) {
        notifyInfo(
          t('Analyzed {n, number} more “{form}” like this one', {
            n: count,
            form: like.word.content,
          }),
          t('Analyzed in this text'),
        );
      }
    });
  },

  _confirmLink(tokenId, returnFocus = false) {
    this._closePopover(returnFocus, { only: true });
    this._pulseLink(tokenId);
    this._runThenFocus({ vocabOpener: tokenId }, () => this._acceptChipLink(tokenId));
  },

  // Accept the link a chip shows. A word's chip showing its only morpheme's
  // link (_linkTokenOf names the morpheme) vouches for that morpheme too, as
  // the same accept would with morphemes shown, so nothing is left to review
  // on the word when they come back.
  _acceptChipLink(tokenId) {
    const target = this._linkTokenOf(tokenId);
    return this.doc.confirmVocabLink(target, { withToken: target !== tokenId });
  },

  // (The old _suggestMorphemeGloss "copy a gloss on link" write is gone: the
  // gloss-guess system shows the same suggestion as a placeholder in the cell
  // itself, and only writes it — with provenance — when the user confirms.)
  // A word's or an expression's link. A morpheme's goes through the pair
  // picker (pairPicker.js). A word's link is written where it shows from
  // (_linkTokenOf), so a relink replaces it and never adds a second.
  _toggleVocab(tokenId, item, isLinked, returnFocus = false) {
    this._closePopover(returnFocus, { only: true });
    const target = this._linkTokenOf(tokenId);
    return this._runThenFocus({ vocabOpener: tokenId }, () =>
      isLinked ? this.doc.unlinkVocab(target) : this.doc.linkVocab(target, item.id),
    );
  },

  // A row of a morpheme's chip (pairPicker.js _pickPairRow). `all` links the
  // other unlinked tokens reading the same to the row's entry too, the link
  // only, once this one's pick has landed.
  _pickPair(tokenId, field, row, formText, others, returnFocus = false, all = false) {
    // A row found by searching is the person's own choice, not a suggestion.
    const searched = !!(this._popoverSearch || '').trim();
    this._closePopover(returnFocus, { only: true });
    const takeAll = all && row.named && row.itemId && others.length;
    const joins = this._rowJoins(tokenId, row).length > 0;
    if (!row.linkChange && !row.valueChange && !this._pairConfirms(row) && !takeAll && !joins) {
      return;
    }
    this._runThenFocus({ vocabOpener: tokenId }, () =>
      this._pickPairRow(tokenId, field, row, { searched, fill: true }),
    ).then((ok) => {
      if (!ok || !takeAll) return;
      this.doc.linkVocabMany(others, row.itemId).then((linked) => {
        if (linked) {
          const n = others.length + (row.linkChange ? 1 : 0);
          notifyInfo(
            t('Linked {n, number} “{form}” to {entry}', {
              n,
              form: formText,
              entry: this._entryLabel(row.item, row.vocabId),
            }),
            t('Linked in this text'),
          );
        }
      });
    });
  },

  // Turn the "+ Create" row into an inline editor prefilled with `form`
  // (selected, so typing replaces): single click / Enter edit first, a second
  // Enter creates. Double-click creates immediately without the editor.
  _openCreateEdit(form) {
    this._popoverCreateEdit = form ?? '';
    this._popoverCreateType = undefined;
    this._render(true);
    const input = this.container.querySelector('.igt-vocab-pop__create-input');
    if (input) {
      try {
        input.focus();
        input.select();
      } catch {
        /* noop */
      }
    }
  },

  _cancelCreateEdit() {
    this._popoverCreateEdit = null;
    this._popoverCreateType = undefined;
    this._render(true);
    const search = this.container.querySelector('.igt-vocab-pop__search');
    if (search) {
      try {
        search.focus();
      } catch {
        /* noop */
      }
    }
  },

  // `all`: {ids, formText} for the other unlinked tokens reading the same, when
  // the row's "all" was taken. One operation with the create. `metadata`: the
  // new entry's, its type when one was chosen in the create form.
  // What "+ Create" gives the new entry besides its form: the values the word's
  // or morpheme's cells hold in the fields that name a lexicon field, under
  // that entry field (the morpheme's gloss as the entry's gloss, H5-2). An
  // empty cell gives nothing.
  _entryValuesOf(tokenId, kind) {
    const token =
      kind === 'morpheme'
        ? this._morphContext(tokenId)?.morph
        : kind === 'word'
          ? (this.doc.sentences || []).flatMap((s) => s.tokens || []).find((w) => w.id === tokenId)
          : null;
    const out = {};
    for (const [name, ann] of Object.entries(token?.annotations || {})) {
      const key = this._lexiconFieldOf(kind, name);
      const value = typeof ann?.value === 'string' ? ann.value.trim() : '';
      if (key && value && !(key in out)) out[key] = value;
    }
    return out;
  },

  // The type a morpheme goes by, as its Type row shows it: the linked
  // entry's when that entry has one, else the morpheme's own stored type
  // (from "=", a hand pick or an import).
  _morphTypeShown(tokenId, currentItem) {
    const fromItem = currentItem?.vocabId
      ? this._vocabMemoFor(currentItem.vocabId).morphTypeOf(currentItem.id)
      : null;
    return (
      fromItem ||
      (this.doc.layerInfo.morphemeTokenLayer?.tokens || []).find((m) => m.id === tokenId)?.metadata
        ?.morphType ||
      null
    );
  },

  // The type "+ Create" gives a morpheme's new entry (M2-1): the one picked
  // in the Type row, else the type the morpheme goes by. Markers typed in
  // the form ("-s", "=na") name the type when nothing was picked (entryForm).
  _newEntryType(tokenId, form, currentItem) {
    if (this._popoverCreateType !== undefined) return this._popoverCreateType;
    if (entryForm(null, form).morphType) return null;
    return this._typeToStartOn(tokenId, currentItem);
  },

  // A morpheme in several pieces that has no type yet is a circumfix.
  _typeToStartOn(tokenId, currentItem) {
    return (
      this._morphTypeShown(tokenId, currentItem) ||
      (this.doc.isInPieces(tokenId) ? 'circumfix' : null)
    );
  },

  // What the Type row shows while "+ Create" is open: the type the create
  // would give, so a marker typed in the form shows the type it names.
  _newEntryTypeShown(tokenId, form, currentItem) {
    if (this._popoverCreateType !== undefined) return this._popoverCreateType;
    return entryForm(null, form).morphType || this._typeToStartOn(tokenId, currentItem);
  },

  async _createVocab(tokenId, vocabId, form, returnFocus = false, all = null, metadata = {}) {
    this._closePopover(returnFocus, { only: true });
    if (!form) return;
    const ok = await this._runThenFocus({ vocabOpener: tokenId }, () =>
      this.doc.createAndLinkVocabItem(this._linkTokenOf(tokenId), vocabId, form, metadata, {
        alsoLink: all?.ids ?? [],
      }),
    );
    if (ok && all?.ids.length) {
      notifyInfo(
        t('Linked {n, number} “{form}” to {entry}', {
          n: all.ids.length + 1,
          form: all.formText,
          entry: form,
        }),
        t('Linked in this text'),
      );
    }
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
