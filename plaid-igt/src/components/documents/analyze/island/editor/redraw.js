import { changedForms, formsOfSentence } from '@/domain/precedent';
import { anyCaseKeys } from '@/domain/analysisMemory.js';
import { keys } from '@/lib/keymap.js';
import { language } from '@ui/lib/i18n.js';

// Which sentences a render works out again (chrome.js keeps each sentence's
// last drawing behind a guard, IgtEditor.js _render bumps it).
//
// After a change to the document's data, a sentence on the page is drawn
// again when
//   - it was not on the page in the last render,
//   - its derived data (words, morphemes, values, links, brackets) is not
//     equal to what it was last drawn with, or its number changed,
//   - or a form of one of its words or morphemes had its counts in this
//     document change (precedent.js changedForms): its cells' guesses and
//     the values Alt+Down lists for them read those counts,
//   - or the analysis suggested for one of its words' forms changed
//     (analysisSuggestions.js, the exact form or the lowercased one),
//   - or the open popover was in it a moment ago.
// Everything else a sentence's drawing reads from outside itself is in
// `_redrawWorld`, and any change there draws every sentence. So does a data
// change while the grid is read-only, while a popover, a multi-word selection
// or a respelling is open, and while the cell engine holds a value or a
// conflict anywhere. Any other render draws everything, except a popover's
// own (popover.js _renderPopover).

// Whether two derived values are equal, member by member. The derivation
// (derive.js) is plain data with no cycles.
const sameData = (a, b) => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || !sameData(a[k], b[k])) return false;
  }
  return true;
};

const sameList = (a, b) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

// A layer as the drawing reads it: its name and its configuration (fields,
// tagsets, orthographies, the ignore rule, whether morphemes show).
const layerDigest = (layer) =>
  layer ? `${layer.id}\u0000${layer.name}\u0000${JSON.stringify(layer.config ?? null)}` : '';

export const redraw = {
  // What every sentence's drawing reads from outside the sentence, as a list
  // compared member by member with the last render's.
  _redrawWorld() {
    const doc = this.doc;
    const info = doc.layerInfo;
    // layerInfo is derived again on each data version, so its digest is too.
    if (this._layersDigestOf !== info) {
      this._layersDigestOf = info;
      const span = info?.spanLayers || {};
      this._layersDigest = [
        info?.primaryTextLayer,
        info?.primaryTokenLayer,
        info?.sentenceTokenLayer,
        info?.morphemeTokenLayer,
        ...(span.word || []),
        ...(span.morpheme || []),
        ...(span.sentence || []),
      ]
        .map(layerDigest)
        .join('\u0001');
    }
    // A vocabulary's entries are one list kept as it is while unchanged
    // (IgtDocument keepUnchangedLists, vocabCache.js): the entry numbers, an
    // entry's guess and the pair picker's rows read it. Its links are in the
    // derived sentences.
    const vocabs = [];
    for (const [id, v] of Object.entries(doc.vocabularies || {})) {
      vocabs.push(id, v?.items, v?.name, JSON.stringify(v?.config ?? null));
    }
    return [
      doc.project,
      this._layersDigest,
      doc.textDirection,
      doc.confidenceThreshold,
      doc.isContributor,
      this._precedentBase(),
      // Whether link suggestions are drawn, and from whole counts or from
      // none (suggestions.js). The counts and the entries they read are
      // above and below.
      this._suggestsLinks(),
      // Whether the analysis suggestions' sources are read; the table the
      // open document's counts make is compared in _sentencesToRedraw.
      this._analysisStatus(),
      this.guessSourceFactory,
      this.readOnly,
      this.canComment,
      this.comments,
      this.assistantOnline,
      this._dockFits,
      this._page,
      this._perPage(),
      [...this._collapsedRows].join('\u0000'),
      this._copyMenu,
      this._copiedFlash,
      this._linkFlash,
      // Which sentences have a play button (sentencePlay.js). Which one
      // plays is drawn by a render of the two sentences a press changes.
      this._playDigest(),
      // The links between sentences with the numbers their sentences have
      // now, and whether this view may change them (sentenceLinks.js).
      this._linksDigest(),
      this._canLink(),
      // While a multi-word expression's popover is open, a click on a word
      // of any sentence starts a selection there (mwe.js _onWordFormClick),
      // and every word shows it.
      !!this._openMwe(),
      // How many values the cell engine holds, which a cell's drawing shows
      // at rest. A cell taking one up as it gets focus tells no one (the cell
      // shows it already), and the cell's drawing over what is stored is
      // then the next render's to make.
      this._cells.size,
      // Kept in the browser, and another tab of it can change it.
      this._favoriteCopyFormat(),
      language(),
      keys.overrides(),
      ...vocabs,
    ];
  },

  // The ids of the page's sentences to work out again in this render, or
  // null for all of them. `why` is what the render is for: `{ scope }` for a
  // popover's own render, `{ data: true }` for a change to the data, and
  // `{}` for any other.
  _sentencesToRedraw(why, pageSentences, pageStart) {
    const world = this._redrawWorld();
    const own = this.readOnly ? null : this._ownPrecedent();
    const last = this._drawnState;
    // The sentences on the page this render, kept for the next: one that was
    // not on the page is drawn afresh whatever it was last drawn with.
    const page = new Set(pageSentences.map((s) => s.id));
    const { table: analysis, forms: analysisForms } = this._analysisChanges(last?.analysis ?? null);
    this._drawnState = { world, own, page, analysis };
    if (!last || !sameList(world, last.world)) return null;
    if (why.scope) return why.scope;
    if (!why.data) return null;
    if (this.readOnly || !own || !last.own) return null;
    if (why.cellsChanged || this._cells.size > 0) return null;
    if (this._popover || this._mweSel || this._respell) return null;
    const forms = changedForms(last.own, own);
    const ids = [...(this._popoverLeft || [])];
    pageSentences.forEach((s, i) => {
      const was = this._drawnWith?.get(s.id);
      if (!was || !last.page.has(s.id) || was.index !== pageStart + i || !sameData(was.sentence, s))
        ids.push(s.id);
      else if (forms.size && [...formsOfSentence(s, this._ignoredCfg)].some((f) => forms.has(f)))
        ids.push(s.id);
      else if (
        analysisForms.size &&
        (s.tokens || []).some(
          (t) =>
            analysisForms.has(t.content ?? '') ||
            anyCaseKeys(t.content ?? '').some((key) => analysisForms.has(key)),
        )
      )
        ids.push(s.id);
    });
    return ids;
  },

  // Called by each sentence as it is worked out: what it was drawn with.
  _drewSentence(sentence, index) {
    (this._drawnWith ||= new Map()).set(sentence.id, {
      sentence,
      index,
      comments: this._commentCounts(sentence),
    });
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
