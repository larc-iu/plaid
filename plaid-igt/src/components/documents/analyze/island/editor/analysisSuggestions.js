import { html } from 'lit-html';
import { t } from '@ui/lib/i18n.js';
import { isEnter } from '@ui/lib/chords.js';
import { keys } from '@/lib/keymap.js';
import { shownMorphemeJoiner, equalsBefore, joinerBetween } from '@/domain/affixMarkers';
import { jointBetween, slotPieces } from '@/domain/wordPieces.js';
import {
  ANALYSIS_COPY_SOURCE,
  analysisSignature,
  computeAnalysisCopyProposals,
  suggestedAnalysis,
} from '@/domain/analysisMemory.js';
import {
  analysisSourcesStatus,
  analysisTable,
  changedAnalysisForms,
  openAnalysisSources,
  writableAnalysis,
} from '@/domain/analysisSuggest.js';
import { numHtml } from './shared.js';

// Analysis suggestions (domain/analysisMemory.js, analysisSuggest.js): the
// whole analysis an unanalyzed word's form has been given elsewhere, drawn
// gray in the word's own cells, as a gloss guess is, and written only when a
// person accepts it. One suggestion per word, accepted whole.
//
// Where it shows: each word or morpheme field shows its value as the
// placeholder. With one morpheme spelled as the word, the morpheme's cells
// and chip show its values. With several morphemes or another form, the
// morpheme form cell starts empty with the chain as its placeholder
// ("dog-s"), each morpheme field shows the values joined the same way
// ("DOG-PL"), and the chip shows the entries joined. Typing into a cell
// writes only what is typed, as over a guess, and the word is analyzed then,
// so the suggestion is gone.
//
// A word with an analysis suggestion shows nothing else: no gloss guess and
// no link suggestion. No suggestion builds on another unsaved one.
//
// Nothing shows while the other documents are being read, or when they could
// not be, in a read-only view, or in History.
export const analysisSuggestions = {
  // Whether this view draws analysis suggestions, starting the read of the
  // other documents the first time it is asked. The answer goes into the
  // redraw's world (redraw.js), so the page draws again when it lands.
  _analysisStatus() {
    if (this.readOnly || !this.doc || this.doc.asOf) return null;
    const pending = openAnalysisSources(this.doc);
    if (pending && pending !== this._analysisPending) {
      this._analysisPending = pending;
      pending.finally(() => {
        if (!this._destroyed) this._render(true);
      });
    }
    return analysisSourcesStatus(this.doc);
  },

  _analysisTable() {
    return this._analysisStatus() === 'ready' ? analysisTable(this.doc, this._ignoredCfg) : null;
  },

  // What the rule reads, the same object while none of it changed.
  _analysisCtx() {
    const table = this._analysisTable();
    if (!table) return null;
    const morphemes = this._morphemesShown();
    const { layerInfo: info, project, vocabularies } = this.doc;
    const c = this._analysisCtxMemo;
    if (
      c &&
      c.table === table &&
      c.morphemes === morphemes &&
      c.info === info &&
      c.project === project &&
      c.vocabularies === vocabularies
    ) {
      return c;
    }
    this._analysisCtxMemo = {
      table,
      morphemes,
      info,
      project,
      vocabularies,
      byWord: new WeakMap(),
    };
    return this._analysisCtxMemo;
  },

  // The analysis suggested for one derived word, as the document can write
  // it (writableAnalysis), or null.
  _analysisSuggestionOf(word) {
    const ctx = this._analysisCtx();
    if (!ctx || !word) return null;
    if (ctx.byWord.has(word)) return ctx.byWord.get(word);
    const found = suggestedAnalysis(word, ctx.table, {
      ignoredCfg: this._ignoredCfg,
      morphemes: ctx.morphemes,
    });
    const out = writableAnalysis(found, word.content ?? '', this.doc);
    ctx.byWord.set(word, out);
    return out;
  },

  // The forms whose suggestion changed since the table `before`, for the
  // redraw to draw their sentences again, and the table now.
  _analysisChanges(before) {
    const now = this._analysisTable();
    return { table: now, forms: changedAnalysisForms(before, now) };
  },

  // How the grid draws a word's suggestion, or null: what each cell shows
  // and what Enter in it accepts.
  _analysisShown(word) {
    const analysis = this._analysisSuggestionOf(word);
    if (!analysis) return null;
    const ctx = this._analysisCtx();
    let shown = ctx.shown?.get(word);
    if (shown) return shown;
    const slots = analysis.morphemes || [];
    const joined =
      slots.length > 1 || (slots[0] && (slots[0].form ?? word.content) !== word.content);
    const joiners = slots.map((m, i) =>
      i
        ? shownMorphemeJoiner(
            slots[i - 1].goesBy ?? slots[i - 1].morphType,
            m.goesBy ?? m.morphType,
            equalsBefore(m.equals),
          )
        : '',
    );
    // A piece that carries a boundary mark of its own on the edge that meets
    // the next ("-PL", "ni=") takes no second one (joinerBetween), as the
    // exports and Copy as IGT join it.
    const joint = (texts, i) =>
      i && joinerBetween({ text: texts[i - 1] }, { text: texts[i] }) !== '' ? joiners[i] : '';
    // Piece by piece as said, a value under each piece of its morpheme.
    const said = slotPieces(slots);
    const chain = (pick) => {
      const texts = said.map((p) => pick(p.m, p) ?? '');
      const mark = (i) =>
        i && joinerBetween({ text: texts[i - 1] }, { text: texts[i] }) !== ''
          ? jointBetween(said[i - 1], said[i]).glyph
          : '';
      return texts.map((x, i) => `${mark(i)}${x}`).join('');
    };
    // An entry as a link chip draws it, its number as a subscript.
    const items = slots.map((m) => (m.vocabItemId ? this._entryOf(m.vocabItemId) : null));
    const face = (item) => html`${item.form ?? ''}${numHtml(this._itemNumber(item), 'igt-vocab')}`;
    const wordItem = analysis.word.vocabItemId ? this._entryOf(analysis.word.vocabItemId) : null;
    const morphLinked = items.some(Boolean);
    const forms = items.map((item) => item?.form ?? '');
    const ref = { wordTokenId: word.id, analysis };
    shown = {
      ref,
      joined,
      form: joined ? chain((m, p) => p.text) : null,
      wordField: (name) => analysis.word.fields?.[name] ?? null,
      morphField: (name) =>
        slots.some((m) => (m.fields?.[name] ?? '') !== '')
          ? chain((m) => m.fields?.[name] ?? '')
          : null,
      wordChip: wordItem ? face(wordItem) : null,
      morphChip: morphLinked
        ? html`${items.map((item, i) => html`${joint(forms, i)}${item ? face(item) : ''}`)}`
        : null,
      title: t(
        'Suggested analysis: {analysis}, {basis}. Enter to accept it, {key} to accept the whole word',
        {
          analysis: chain((m, p) => (m.form == null ? word.content : p.text)) || word.content,
          basis: t('given most often in this project'),
          key: keys.words('analyze.accept'),
        },
      ),
    };
    (ctx.shown ||= new WeakMap()).set(word, shown);
    if (!ctx.recorded?.has(word.id)) {
      (ctx.recorded ||= new Set()).add(word.id);
      this._recordSuggestion('suggestion.shown', {
        targetId: word.id,
        field: 'analysis',
        value: analysisSignature(analysis),
        source: ANALYSIS_COPY_SOURCE,
      });
    }
    return shown;
  },

  // Plain Enter in an empty cell, or on a chip, that draws part of a word's
  // analysis suggestion: write the whole analysis and move to the next word.
  // True when the key was taken.
  _analysisKeydown(e) {
    const el = e.target;
    const ref = el?.igtAnalysis;
    if (!ref || e.defaultPrevented || this.readOnly) return false;
    if (!isEnter(e) || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return false;
    // A cell typed into writes what was typed instead.
    if (el.tagName !== 'BUTTON' && el.value !== (el.dataset.orig ?? el.value)) return false;
    e.preventDefault();
    e.stopPropagation();
    this._acceptSuggestedAnalysis(ref.wordTokenId, el);
    return true;
  },

  // Write a word's suggested analysis as a guess the person took, and go on
  // to the same row of the next word, as the word's accept does.
  _acceptSuggestedAnalysis(wordId, from) {
    const word = this.doc.tokenLookup?.get(wordId);
    const analysis = word ? this._analysisSuggestionOf(word) : null;
    if (!analysis) return false;
    const stamp = this.doc.adoptStamp(ANALYSIS_COPY_SOURCE, {
      value: analysisSignature(analysis),
    });
    const event = this._suggestionEvent('suggestion.adopted', {
      targetId: wordId,
      field: 'analysis',
      value: analysisSignature(analysis),
      source: ANALYSIS_COPY_SOURCE,
    });
    this._recordWhenSaved(
      this.doc.adoptWordAnalysis(wordId, analysis, stamp, { morphemes: this._morphemesShown() }),
      event ? [event] : [],
    );
    this._pulseWord(wordId);
    this._afterABeat(() => {
      if (!from?.isConnected) return;
      // Off the page's last word, the next page's first cell of the row, as
      // the word's accept goes. A chip is on no row, and stays.
      // The accept was drawn before the beat, so focus stays where it goes.
      if (!this._advanceToNextWord(from, wordId) && from.classList.contains('igt-field'))
        this._navAcrossPage(from, this._tierOf(from), 'next');
    });
    return true;
  },

  // Whether the document holds any analysis suggestion, for the toolbar's
  // button: stops at the first.
  _hasAnalysisSuggestions() {
    const ctx = this._analysisCtx();
    if (!ctx) return false;
    const sentences = this.doc.sentences;
    if (ctx.anyOf === sentences) return ctx.any;
    ctx.anyOf = sentences;
    ctx.any = (sentences || []).some((s) =>
      (s.tokens || []).some((w) => this._analysisSuggestionOf(w)),
    );
    return ctx.any;
  },

  // Every analysis suggestion in the document, for "Accept suggestions" and
  // the model step's words to leave alone.
  _documentAnalysisSuggestions() {
    const ctx = this._analysisCtx();
    if (!ctx) return [];
    return computeAnalysisCopyProposals({
      sentences: this.doc.sentences,
      ignoredCfg: this._ignoredCfg,
      table: ctx.table,
      morphemes: ctx.morphemes,
    })
      .map((p) => ({ ...p, analysis: writableAnalysis(p.analysis, p.form ?? '', this.doc) }))
      .filter((p) => p.analysis);
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
