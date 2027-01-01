import { html, nothing } from 'lit-html';
import { entryForm } from '@larc-iu/plaid-client';
import { live } from 'lit-html/directives/live.js';
import { readVocabFields, trimIgnoredEdges } from '@/domain/igtConfig';
import { morphTypeOptions } from '@/domain/affixMarkers';
import { morphTypeDisplayLabel } from '@/domain/vocabFieldLabels';
import { groupRankedByHeadword, itemLabel, lexiconView, refIds } from '@/domain/vocabDictionary';
import { FIELD_TYPES, RESERVED_ITEM_KEYS } from '@/domain/vocabFields';
import { rankVocabItems, TIERS } from '@/domain/vocabRank';
import { isMweType } from '@/domain/mwe';
import {
  SLOT_LINK,
  createTally,
  foldDocument,
  mergeTally,
  precedentCounts,
  precedentForm,
} from '@/domain/precedent';
import { leavePrecedent, openPrecedent, precedentBase } from '@/domain/precedentCache';
import { sameFormUnlinked } from '@/domain/linkEverywhere.js';
import { numHtml, tlit } from './shared.js';
import { keys } from '@/lib/keymap.js';
import { isEnter, isImeKey } from '@ui/lib/chords.js';
import { t, tc, listOf } from '@ui/lib/i18n.js';
import { isolate } from '@ui/lib/bidi.js';
import { fromTextValue, withFromText } from '@/domain/fromText.js';

// Lines short enough to keep their element on one line, so it holds the
// sentence and no whitespace around it.
const everyUse = () => t('Applies to every use of this entry.');
const moreLine = (n) => t('+ {n} more. Type to narrow', { n });

// The vocab popover: the ranked entries for a form, the precedent tally that
// ranks them, the entry detail, and the morph type row.
export const vocabPopover = {
  // Everything the popover derives from one vocabulary: the sense tree, the
  // dotted numbers, the id index, the morph type each entry goes by, and
  // which fields are shown inline. Built again only when the vocabulary's
  // entry list or configuration is another object: reading a vocabulary
  // again changes both without a new data version, and an edit that leaves
  // the list alone keeps it (IgtDocument keepUnchangedLists). The popover
  // re-renders on every keystroke in its search box and reads these once per
  // row of a list that can hold the whole lexicon.
  _vocabMemoFor(vocabId) {
    const vocab = (this.doc?.vocabularies || {})[vocabId];
    const memo = (this._vocabMemo ||= new Map());
    const hit = memo.get(vocabId);
    if (hit && hit.items === vocab?.items && hit.config === vocab?.config) return hit.view;
    const fields = readVocabFields(vocab?.config) || {};
    const inlineNames = Object.keys(fields).filter((n) => fields[n]?.inline);
    const view = {
      ...lexiconView(vocab?.items || []),
      fields,
      inlineNames,
      hasRefs: inlineNames.some((n) => fields[n]?.type === FIELD_TYPES.ITEM),
    };
    memo.set(vocabId, { items: vocab?.items, config: vocab?.config, view });
    return view;
  },

  // The dotted number an entry goes by (buildItemNumbers), which tells apart
  // both the senses under an entry and the entries spelled alike.
  _itemNumbersFor(vocabId) {
    return this._vocabMemoFor(vocabId).numbers;
  },

  // The sense tree the popover groups its candidates by.
  _senseTreeFor(vocabId) {
    return this._vocabMemoFor(vocabId).tree;
  },

  // Precedent (domain/precedent.js) behind the popover's ranking and the
  // gloss guesses: the project-wide link and annotation-value tallies with
  // this document taken out (domain/precedentCache.js, which reads them once
  // per project), plus this document's own links and values folded live from
  // the derived sentences, so a decision made a moment ago already counts and
  // nothing is counted twice. Until the queries answer, everything ranks on
  // the document alone; the island re-renders when they land. A failed read
  // keeps it that way (popover and guesses still work).
  //
  // `check` asks the server whether anyone saved in the project since it was
  // counted, and counts it again if so (see the visibilitychange listener in
  // the constructor). Opening a document asks the same.
  _ensurePrecedent(check = false) {
    const pending = openPrecedent(this.doc, { check });
    // Asked on every render, and answered with the same promise until it
    // settles: one repaint per read, not one per render.
    if (!pending || pending === this._precedentPending) return;
    this._precedentPending = pending;
    pending.finally(() => {
      if (this._precedentPending === pending) this._precedentPending = null;
      if (!this._destroyed) this._render(true);
    });
  },

  // Called from destroy(): what this document now holds stands in for its
  // project rows in the next document opened, if it changed while open.
  // Read-only or not: an editor taken read-only by a look at the history or
  // by a run still closes the live document, with the edits made in it.
  // Whether it changed is the cache's to say (a history snapshot never did).
  _leavePrecedent() {
    if (!this.doc) return;
    const info = this.doc.layerInfo;
    leavePrecedent(this.doc, {
      wordFields: (info?.spanLayers?.word || []).map((l) => l.name),
      morphFields: (info?.spanLayers?.morpheme || []).map((l) => l.name),
      ignoredCfg: this._ignoredCfg,
    });
  },

  _precedentTally() {
    const base = precedentBase(this.doc, this._ignoredCfg);
    // Kept while what it is counted from is the same: the project's counts,
    // the derived sentences (derived again on a data change, and when a
    // vocabulary read anew changes them, IgtDocument refreshVocabulary) and
    // the layers that name the fields.
    const sentences = this.doc?.sentences;
    const info = this.doc?.layerInfo;
    const memo = this._precedentMemo;
    if (
      !memo ||
      memo.base !== base ||
      memo.sentences !== sentences ||
      memo.info !== info ||
      memo.ignoredCfg !== this._ignoredCfg
    ) {
      // This document's own counts are kept apart as well: a render after a
      // data change draws again only the sentences holding a form whose
      // counts changed (redraw.js).
      const own = foldDocument(createTally(), sentences, {
        wordFields: (info?.spanLayers?.word || []).map((l) => l.name),
        morphFields: (info?.spanLayers?.morpheme || []).map((l) => l.name),
        ignoredCfg: this._ignoredCfg,
      });
      const tally = mergeTally(base ? mergeTally(createTally(), base) : createTally(), own);
      this._precedentMemo = { base, sentences, info, ignoredCfg: this._ignoredCfg, tally, own };
    }
    return this._precedentMemo.tally;
  },

  // The project's counts the tally above starts from, or null.
  _precedentBase() {
    return this.readOnly ? null : precedentBase(this.doc, this._ignoredCfg);
  },

  // This document's own counts in the tally above, as of the same data.
  _ownPrecedent() {
    this._precedentTally();
    return this._precedentMemo.own;
  },

  // The tally key for a word/morpheme: a word loses edge punctuation by the
  // ignore rule (as the auto-linker and "+ Create" do), a morpheme form is
  // taken verbatim.
  _precedentForm(formText, kind) {
    return precedentForm(formText, kind, this._ignoredCfg);
  },

  // An entry as plain text, with the number that tells it from the entries
  // spelled alike (itemLabel): 'kai 1.2'. `vocabId` defaults to the item's.
  _entryLabel(item, vocabId = item?.vocabId) {
    if (!item) return '';
    return vocabId ? itemLabel(item, this._itemNumbersFor(vocabId)) : (item.form ?? '');
  },

  _itemNumber(vocabItem) {
    if (!vocabItem?.vocabId) return null;
    return this._itemNumbersFor(vocabItem.vocabId).get(vocabItem.id) ?? null;
  },

  // The secondary line for a popover item row: values of the vocab's
  // inline-flagged custom fields (vocab config igt.fields {name: {inline}}),
  // falling back to the item's first non-empty metadata value when no field
  // is flagged — so glosses/definitions show out of the box and homophonous
  // forms are distinguishable.
  _vocabItemDetail(item, vocab) {
    const meta = item.metadata || {};
    const memo = this._vocabMemoFor(vocab?.id);
    const { fields, inlineNames, hasRefs } = memo;
    // The fallback reads whatever the entry carries, so it has to skip the
    // reserved keys: `parent` is an id, and it is written first, so a
    // vocabulary with no inline field would show a UUID here.
    const names = inlineNames.length
      ? inlineNames
      : Object.keys(meta).filter((n) => !RESERVED_ITEM_KEYS.has(n));
    // A field of type `item` holds entry ids. It reads as the entries they
    // name, numbered as everything else in the popover is.
    const refLabel = (id) => itemLabel(memo.byId.get(id), memo.numbers);
    const valueOf = (n) => {
      if (n === 'morphType') return morphTypeDisplayLabel(meta[n]);
      if (!hasRefs || fields[n]?.type !== FIELD_TYPES.ITEM) return meta[n];
      return refIds(item, { name: n }).map(refLabel).filter(Boolean).join(', ');
    };
    const vals = names
      .map(valueOf)
      .filter((v) => v != null && String(v).trim() !== '')
      .map(String);
    return inlineNames.length ? vals.join(' · ') : (vals[0] ?? '');
  },

  // What a row deletes, on a line over it.
  _rowNote(row) {
    return row.note
      ? html`<div
          class="igt-vocab-pop__pieces igt-vocab-pop__pieces--asked igt-vocab-pop__row-note"
          role="alert"
          dir="auto"
        >
          ${row.note}
        </div>`
      : nothing;
  },

  // The popover a project with no lexicon gets: one row, the word's analysis
  // onto the words nobody has analyzed, and the morph type when it is opened
  // from a morpheme.
  _spreadPopover(tokenId, formText, kind) {
    const like = kind === 'mwe' ? null : this._sameFormUnanalyzed(tokenId);
    const wordRows = (
      kind === 'word' ? [this._joinRow(tokenId), ...this._oneMorphemeRows(tokenId)] : []
    ).filter(Boolean);
    const pos = this._popoverPos;
    const posStyle = pos
      ? `position:fixed;left:${pos.left}px;top:${pos.top}px;transform:none;margin-top:0;`
      : '';
    return html`<div
      class="igt-vocab-pop"
      data-igt-pop
      role="dialog"
      aria-label=${t('Analyze “{form}”', { form: formText })}
      style=${posStyle}
      @click=${(e) => e.stopPropagation()}
      @keydown=${(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          this._closePopover(true, { only: true });
        }
      }}
    >
      ${like
        ? html`<button
            type="button"
            class="igt-vocab-pop__all"
            data-pop-autofocus
            title=${this._morphemesShown()
              ? t(
                  'Give the {n} unanalyzed “{form}” in this text this word’s morphemes and values',
                  { n: like.ids.length, form: like.word.content },
                )
              : t('Give the {n} unanalyzed “{form}” in this text this word’s values', {
                  n: like.ids.length,
                  form: like.word.content,
                })}
            @click=${(e) => {
              e.stopPropagation();
              this._analyzeEverywhere(tokenId, like, true);
            }}
          >
            ${t('Analyze every “{form}” in this text like this', { form: like.word.content })}
            <span class="igt-vocab-pop__prec">×${like.ids.length}</span>
          </button>`
        : html`<div class="igt-vocab-pop__empty" data-pop-autofocus tabindex="-1">
            ${t('Nothing else in this text is spelled “{form}” and unanalyzed.', {
              form: formText,
            })}
          </div>`}
      ${kind === 'word' && this._canRespell(tokenId)
        ? html`<button
            type="button"
            class="igt-vocab-pop__all"
            title=${t('Change the spelling of “{form}” · {key}', {
              form: formText,
              key: keys.words('analyze.respell'),
            })}
            @click=${(e) => {
              e.stopPropagation();
              this._openRespell(tokenId);
            }}
          >
            ${t('Respell')}
          </button>`
        : nothing}
      ${wordRows.map(
        (r) =>
          html`${this._rowNote(r)}<button
              type="button"
              class="igt-vocab-pop__all"
              title=${r.title}
              @click=${(e) => {
                e.stopPropagation();
                r.onSelect();
              }}
            >
              ${r.label}
            </button>`,
      )}
      ${kind === 'morpheme'
        ? html`${this._piecesRow(tokenId)}${this._morphTypeRow(tokenId, null)}`
        : nothing}
    </div>`;
  },

  _vocabPopover(tokenId, formText, currentItem, kind) {
    const vocabs = Object.values(this.doc.vocabularies || {});
    // A project with no lexicon has nothing to link to, and everything below
    // is about linking. What it can still offer is the word's own analysis,
    // spread over the words spelled the same, which needs no lexicon at all
    // and used to be unreachable because this popover never opened.
    if (!vocabs.length) return this._spreadPopover(tokenId, formText, kind);
    const search = (this._popoverSearch || '').trim();
    // A morpheme's chip lists the pair picker's rows (pairPicker.js), each a
    // sense and a value, from every vocabulary. A word's and an expression's
    // list entries.
    const pairs = kind === 'morpheme' ? this._chipPairs(tokenId, search) : null;
    // The entry the gray chip suggests, listed first (suggestions.js).
    const suggested = currentItem ? null : this._suggestedEntryOf(tokenId);
    // The vocabularies a new entry may go into: those whose project the user
    // writes in (canEditEntries), this one or the home of one it borrows. The
    // others are read only here, though their entries are linked to like any.
    const canAddTo = (v) => !!v && !this.readOnly && this.canEditEntries(v);
    // The popover is scoped to ONE vocabulary at a time, chosen by the thin
    // selector at the bottom. Default to the linked item's vocab (so an existing
    // link is visible), else the first. The list, create, and manage row all
    // follow the active vocab. On a morpheme's chip the selector only chooses
    // where "+ Create" puts a new entry, so it offers only the vocabularies
    // one may go into.
    const tabVocabs = pairs && !this.readOnly ? vocabs.filter(canAddTo) : vocabs;
    const activeVocab =
      tabVocabs.find((v) => v.id === this._popoverVocabId) ||
      tabVocabs.find((v) => v.id === currentItem?.vocabId) ||
      tabVocabs.find((v) => v.id === suggested?.vocabId) ||
      tabVocabs[0] ||
      null;
    this._popoverVocabId = activeVocab?.id ?? null;
    const isMwe = kind === 'mwe';
    const precForm = isMwe ? formText : this._precedentForm(formText, kind);
    const list = pairs
      ? this._suggestedPairsFirst(pairs, suggested?.id, search)
      : this._entryList(activeVocab, formText, kind, search, currentItem, suggested?.id);
    // The split into two entries stands over the rows of an unsplit word's
    // morpheme (wordSplit.js), and the keyboard starts where it would without.
    const splitRow = pairs && !search ? this._splitRow(tokenId) : null;
    const { truncated } = list;
    const limited = splitRow ? [splitRow, ...list.limited] : list.limited;
    // The form a new entry would get: the word/morpheme's surface with edge
    // punctuation trimmed by the project's own ignored-tokens rule
    // (`derechos.` → `derechos`; user decision 2026-08-26).
    const createForm = trimIgnoredEdges(formText || '', this._ignoredCfg);
    // A single "+ Create" row, into the active vocab, when there's a form and
    // a new entry may go there (canAddTo). Renaming and deleting are the
    // vocabulary's maintainers', and the popover offers neither.
    const canCreate = !!(createForm && canAddTo(activeVocab));
    const best =
      !splitRow || list.best < 0
        ? list.best
        : list.limited.length || canCreate
          ? list.best + 1
          : -1;
    // Where no "+ Create" row is offered only because the lexicon is
    // another project's, one line says so in its place: the lexicon shown,
    // or on a morpheme's chip every lexicon when none takes a new entry.
    const readOnlyLexicons =
      createForm && !canCreate && !this.readOnly
        ? pairs
          ? tabVocabs.length
            ? []
            : vocabs
          : activeVocab
            ? [activeVocab]
            : []
        : [];
    // While the row is being edited the entry's form is whatever is typed.
    const editingCreate = canCreate && this._popoverCreateEdit != null;
    // The values the cells hold in fields that name a lexicon field
    // (_entryValuesOf), written with the create, and a morpheme's new entry
    // takes the type the Type row is on (_newEntryType).
    const createMeta = canCreate && !isMwe ? this._entryValuesOf(tokenId, kind) : {};
    const createMetaFor = (form) => {
      const type = kind === 'morpheme' ? this._newEntryType(tokenId, form, currentItem) : null;
      return type ? { ...createMeta, morphType: type } : createMeta;
    };
    const effectiveForm = (editingCreate ? this._popoverCreateEdit.trim() : createForm).normalize(
      'NFC',
    );
    // If the form already exists in the active vocab, the new entry would be
    // spelled like an existing one. Preview the number it would get (existing
    // count + 1) and say so, since a duplicate is usually a mis-click on the
    // existing entry. Only ENTRIES count, since a new one is an entry.
    // An entry whose parent is gone, or whose parent chain loops, is an
    // entry, as the sense tree reads it.
    const liveParent =
      canCreate && effectiveForm ? this._senseTreeFor(activeVocab.id).parentOf : null;
    // Compared as it would be stored, without its affix mark (`asEntry`).
    const newForm = liveParent
      ? entryForm(createMetaFor(effectiveForm).morphType ?? null, effectiveForm).form
      : effectiveForm;
    const newFormDupes = liveParent
      ? (activeVocab.items || []).filter((it) => it.form === newForm && !liveParent.get(it.id))
          .length
      : 0;
    const newFormSub = newFormDupes >= 1 ? String(newFormDupes + 1) : null;
    // Rows on a WORD's popover for its multi-word expressions: one per MWE it
    // belongs to (opens that one), then "Part of a longer expression…", which
    // starts gathering words around it.
    const extraRows = [];
    if (kind === 'word' && this._canLinkMwe()) {
      const word = this.doc.tokenLookup.get(tokenId);
      const sentence = word && this.doc.findSentenceForToken(word);
      for (const m of sentence?.mwes || []) {
        if (!m.memberTokenIds.includes(tokenId)) continue;
        extraRows.push({
          kind: 'in',
          label: m.item.form,
          sub: this._itemNumber(this._mweItem(m)),
          title: t('Open the multi-word expression “{words}”', {
            words: this._mweWords(m.memberTokenIds),
          }),
          onSelect: () => this._openMweByLink(m.linkId),
        });
      }
      if (sentence) {
        extraRows.push({
          kind: 'start',
          label: t('Gather into a multi-word expression'),
          title: t('Gather this word with others into one multi-word expression'),
          onSelect: () => this._startMweSelection(sentence.id, tokenId),
        });
      }
    }
    // A word's own spelling, changed in place (respell.js).
    if (kind === 'word' && this._canRespell(tokenId)) {
      extraRows.push({
        kind: 'respell',
        label: t('Respell'),
        title: t('Change the spelling of “{form}” · {key}', {
          form: formText,
          key: keys.words('analyze.respell'),
        }),
        onSelect: () => this._openRespell(tokenId),
      });
    }
    const join = kind === 'word' ? this._joinRow(tokenId) : null;
    if (join) extraRows.push(join);
    if (kind === 'word') extraRows.push(...this._oneMorphemeRows(tokenId));
    // Rows the keyboard can land on: every item, the create row, the extras.
    const total = limited.length + (canCreate ? 1 : 0) + extraRows.length;
    // The row the render picked, told apart from one the user moved to, so a
    // lexicon read landing while this is open picks again (see
    // _refreshVocabularies) only when the user has not.
    if (this._popoverActiveIndex == null) {
      // A pair list may start on no row (pairPicker.js _pairDefaultRow), an
      // entry list whose form chose no entry on "+ Create" (_entryList).
      // A search with no match and no "+" row starts on none: the rows left
      // are other actions.
      const typed = !!search.trim() && (limited.length > 0 || canCreate);
      this._popoverActiveIndex =
        best >= 0 || typed ? Math.max(0, best) : pairs || !canCreate ? -1 : limited.length;
      this._popoverPickedIndex = this._popoverActiveIndex;
    }
    const activeIdx = Math.min(this._popoverActiveIndex ?? 0, Math.max(0, total - 1));
    // The other tokens in this text that read the same and have no link. While
    // THIS token has none either, a row can take them all along with it ("all
    // ×3" on the highlighted row, Shift+Enter). Once it is linked they are the
    // "Link every…" row at the bottom. Never the default: see _linkEverywhere.
    const others = isMwe ? [] : sameFormUnlinked(this.doc.sentences, kind, formText, tokenId);
    // A token that already has a link can still take the others along: the
    // gesture used to fall through to the plain toggle there, which deleted
    // the link it was pressed on.
    const canTakeAll = others.length > 0;
    const allCount = others.length + (currentItem ? 0 : 1);
    const allValues = { n: others.length, form: formText, key: keys.words('popover.linkAll') };
    const allTitle = currentItem
      ? t('Link the {n} other unlinked “{form}” in this text · Shift+click or {key}', allValues)
      : t(
          'Link this and the {n} other unlinked “{form}” in this text · Shift+click or {key}',
          allValues,
        );
    // The actions, routed by mode: a word's or morpheme's own link, or the
    // multi-word expression's. `all` takes the others along.
    const act = {
      pick: (row, rf, all = false) =>
        row.split
          ? this._pickSplit(tokenId, row, rf)
          : this._pickPair(tokenId, pairs.field, row, formText, canTakeAll ? others : [], rf, all),
      confirm: (rf) =>
        isMwe ? this._confirmMwe(currentItem.linkId, rf) : this._confirmLink(tokenId, rf),
      toggle: (it, linked, rf, all = false) =>
        isMwe
          ? this._toggleMwe(it, linked, rf)
          : all && canTakeAll
            ? this._linkAll(tokenId, formText, it, others, rf, allCount)
            : this._toggleVocab(tokenId, it, linked, rf),
      create: (form, rf, all = false) =>
        isMwe
          ? this._createMwe(activeVocab.id, form, rf)
          : this._createVocab(
              tokenId,
              activeVocab.id,
              form,
              rf,
              all && canTakeAll ? { ids: others, formText } : null,
              createMetaFor(form),
            ),
    };
    const pos = this._popoverPos;
    const posStyle = pos
      ? `position:fixed;left:${pos.left}px;top:${pos.top}px;transform:none;margin-top:0;`
      : '';

    // For a link this writer reviews, selecting the linked row CONFIRMS it (the
    // gesture that merges the writer's confirm stamp); for any other link it
    // unlinks (toggle), as before. The explicit "unlink" mini-action is always
    // available.
    const inferredCurrent = this.doc.reviewableState(currentItem?.prov);
    const selectActive = (immediate = false, all = false) => {
      if (activeIdx < 0) return;
      if (pairs && activeIdx < limited.length) {
        act.pick(limited[activeIdx], true, all);
      } else if (activeIdx < limited.length) {
        const it = limited[activeIdx];
        const linked = currentItem && it.id === currentItem.id;
        // Asked to take the others along, the row does what its chip does.
        if (linked && inferredCurrent && !(all && canTakeAll)) act.confirm(true);
        else act.toggle(it, linked, true, all);
      } else if (canCreate && activeIdx === limited.length) {
        // Enter on the create row opens the inline editor (edit the form
        // first); Ctrl/Cmd+Enter creates as-is, like a double-click.
        if (immediate) act.create(createForm, true, all);
        else this._openCreateEdit(createForm);
      } else {
        extraRows[activeIdx - limited.length - (canCreate ? 1 : 0)]?.onSelect();
      }
    };
    // Inline create editor keys: Enter creates (non-empty), Escape goes back
    // to the search box, Tab stays trapped in the dialog.
    const onCreateEditKey = (e) => {
      e.stopPropagation();
      // A key pressed while an input method composes is the input method's.
      if (isImeKey(e)) return;
      // Creating is what this box is for, so only the "and link them all"
      // half of either chord says anything here.
      const takeAll = keys.which(['popover.createAndLinkAll', 'popover.linkAll'], e);
      if (isEnter(e) || takeAll) {
        e.preventDefault();
        const v = (e.target.value || '').trim();
        if (v) act.create(v, true, !!takeAll);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this._cancelCreateEdit();
      } else if (e.key === 'Tab') {
        e.preventDefault();
      }
    };
    // Click on the create row: a click opens the editor at once, so what is
    // typed next is the form, and a second click within 250ms (a double click)
    // creates it. While editing, the row's "+ Create" button creates the typed
    // form.
    const onCreateClick = (e) => {
      e.stopPropagation();
      if (editingCreate) {
        const v = effectiveForm;
        if (v) act.create(v, false, e.shiftKey);
        return;
      }
      // Shift+click creates as typed and takes the others along, like the chip.
      if (e.shiftKey && canTakeAll) {
        act.create(createForm, false, true);
        return;
      }
      this._openCreateEdit(createForm);
      this._createClickTimer = setTimeout(() => {
        this._createClickTimer = null;
      }, 250);
    };
    const onSearchKey = (e) => {
      // Popover keys must not bubble to the container's review-sweep handler:
      // Enter here selects a row, which moves focus onto a chip, and the same
      // keydown would then be read as "Enter on a focused chip" (a stray
      // confirm + focus hop to the next suggestion).
      e.stopPropagation();
      if (isImeKey(e)) return;
      // A bound chord is asked about BEFORE the arrows and Enter this panel
      // reads by position: rebinding one of these actions to Alt+Down left it
      // dead, because the row cursor took the key first.
      const bound = keys.which(
        ['popover.createAndLinkAll', 'popover.linkAll', 'popover.createNow'],
        e,
      );
      if (e.key === 'Escape') {
        e.preventDefault();
        this._closePopover(true, { only: true });
      } else if (!bound && e.key === 'ArrowDown') {
        e.preventDefault();
        this._movePopoverActive(1, total);
      } else if (!bound && e.key === 'ArrowUp') {
        e.preventDefault();
        this._movePopoverActive(-1, total);
      } else if (isEnter(e) || bound) {
        e.preventDefault();
        // One chord asks for both at once, and it is a row in the table like
        // the other two rather than a Ctrl-and-Shift test made here.
        const both = bound === 'popover.createAndLinkAll';
        selectActive(
          both || keys.is('popover.createNow', e),
          both || keys.is('popover.linkAll', e),
        );
      } else if (e.key === 'Tab') {
        e.preventDefault();
      } // trap focus in the search box
    };
    const selectVocab = (id) => {
      this._popoverVocabId = id;
      this._popoverActiveIndex = null; // another lexicon, another best row
      this._renderPopover();
      // The search box holds the keys (typing, the arrows, Enter), so a tab
      // chosen by click or by key hands focus back to it.
      this._focusPopover();
    };

    // The create row reads + New entry “magko”, and where the project has
    // several lexicons, the one it goes into: the tabs at the foot change that.
    // While its form is edited the box holds the form, and + is the button
    // beside it.
    const createLabel = tlit(
      { form: html`${createForm}${numHtml(newFormSub, 'igt-vocab-pop')}` },
      (m) =>
        activeVocab && vocabs.length > 1
          ? t('New entry “{form}” in {name}', { ...m, name: isolate(activeVocab.name) })
          : t('New entry “{form}”', m),
    );
    // The create row's tail, the same whether its form is being edited or not.
    const createExtras = html`${canTakeAll && activeIdx === limited.length
      ? html`<span
          class="igt-vocab-pop__take-all"
          role="button"
          tabindex="-1"
          title=${allTitle}
          @click=${(e) => {
            e.stopPropagation();
            if (effectiveForm) act.create(effectiveForm, false, true);
          }}
          >${t('all ×{n, number}', { n: others.length + 1 })}</span
        >`
      : nothing}
    ${newFormSub != null
      ? html`<span class="igt-vocab-pop__note"
          >${t('“{form}” already exists. This adds a separate entry', {
            form: effectiveForm,
          })}</span
        >`
      : nothing}`;

    // `dir="ltr"` on the panel: it is chrome, not data, and reads one way
    // whatever the grid under it is doing, the way a menu does. The entry forms
    // inside it carry `dir="auto"` and decide for themselves.
    return html`
      <div
        class="igt-vocab-pop ${pairs ? 'igt-vocab-pop--pairs' : ''}"
        data-igt-pop
        style=${posStyle}
        role="dialog"
        dir="ltr"
        aria-label=${isMwe ? t('Link words to lexicon') : t('Link to lexicon')}
        @click=${(e) => e.stopPropagation()}
      >
        ${isMwe ? this._mweMembersStrip() : nothing}
        <input
          class="igt-vocab-pop__search"
          spellcheck="false"
          dir="auto"
          data-pop-autofocus
          placeholder=${t('Search lexicon…')}
          aria-label=${t('Search lexicon')}
          .value=${live(this._popoverSearch || '')}
          @input=${(e) => {
            this._popoverSearch = e.target.value;
            this._popoverActiveIndex = null; // re-pick the best-ranked row
            this._renderPopover();
          }}
          @keydown=${onSearchKey}
        />
        <div class="igt-vocab-pop__list">
          ${limited.length
            ? limited.map((it, i) => {
                if (it.split) {
                  return this._popRow({
                    i,
                    activeIdx,
                    cls: '',
                    onClick: () => act.pick(it, false),
                    main: this._splitRowCells(it),
                  });
                }
                // A morpheme's pair row, or a word's or expression's entry row,
                // in the same shell.
                if (pairs) {
                  const linked = it.current && !!it.item;
                  return this._popRow({
                    i,
                    activeIdx,
                    cls: `igt-pair ${linked ? 'is-linked' : ''} ${it.context ? 'is-context' : ''}`,
                    depth: it.depth,
                    // Shift+click takes the others along, as Shift+Enter does.
                    onClick: (e) => act.pick(it, false, e.shiftKey),
                    main: this._pairRowCells(it, {
                      multiVocab: vocabs.length > 1,
                      morphId: tokenId,
                      entryLink: linked ? this._lexiconHref(it.vocabId, it.itemId) : null,
                      extra: html`${canTakeAll && i === activeIdx && it.named && it.itemId
                        ? this._takeAllMark(allTitle, others.length + (it.linkChange ? 1 : 0), () =>
                            act.pick(it, false, true),
                          )
                        : nothing}
                      ${linked
                        ? this._unlinkMark(() => this._toggleVocab(tokenId, it.item, true))
                        : nothing}`,
                    }),
                  });
                }
                const linked = currentItem && it.id === currentItem.id;
                const confirmable = linked && inferredCurrent;
                return this._popRow({
                  i,
                  activeIdx,
                  cls: `${linked ? 'is-linked' : ''} ${it._context ? 'is-context' : ''}`,
                  depth: it._depth,
                  // Shift+click is the chip's gesture on the whole row, as
                  // Shift+Enter is from the keyboard.
                  onClick: (e) =>
                    confirmable && !(e.shiftKey && canTakeAll)
                      ? act.confirm()
                      : act.toggle(it, linked, false, e.shiftKey),
                  main: html`<span class="igt-vocab-pop__main" dir="auto">
                      ${linked
                        ? html`<a
                            class="igt-vocab-pop__form igt-vocab-pop__goto"
                            href=${this._lexiconHref(activeVocab.id, it.id)}
                            title=${t('Open this entry in the lexicon')}
                            @click=${(e) => e.stopPropagation()}
                            >${it.form}${numHtml(it._sub, 'igt-vocab-pop')}</a
                          >`
                        : html`<span class="igt-vocab-pop__form"
                            >${it.form}${numHtml(it._sub, 'igt-vocab-pop')}</span
                          >`}
                      ${it._prec
                        ? html`<span
                            class="igt-vocab-pop__prec"
                            title=${t(
                              '“{form}” was linked to this entry {n, plural, one {# time} other {# times}} in this project',
                              { form: precForm, n: it._prec },
                            )}
                            >×${it._prec}</span
                          >`
                        : nothing}
                      ${confirmable
                        ? html`<span class="igt-vocab-pop__ok">${t('accept')}</span>`
                        : nothing}
                      ${canTakeAll && i === activeIdx
                        ? this._takeAllMark(allTitle, allCount, () =>
                            act.toggle(it, false, false, true),
                          )
                        : nothing}
                      ${linked ? this._unlinkMark(() => act.toggle(it, true)) : nothing}
                    </span>
                    ${it._detail
                      ? html`<span class="igt-vocab-pop__detail">${it._detail}</span>`
                      : nothing}`,
                });
              })
            : html`<div class="igt-vocab-pop__empty">${t('No matches')}</div>`}
          ${truncated > 0
            ? html`<div class="igt-vocab-pop__more">${moreLine(truncated)}</div>`
            : nothing}
        </div>
        ${canCreate
          ? editingCreate
            ? // While the form is being edited the row is NOT a button: a
              // browser activates the button around a focused box on Space,
              // which created the entry from the text before the space (H5-3).
              // "+" is the button, beside the box.
              html`<div
                class="igt-vocab-pop__create is-editing ${activeIdx === limited.length
                  ? 'is-active'
                  : ''}"
                @click=${(e) => {
                  // The second click of a double click on the row lands here.
                  if (this._createClickTimer) onCreateClick(e);
                  else e.stopPropagation();
                }}
              >
                <button
                  type="button"
                  class="igt-vocab-pop__create-go"
                  title=${t('Create the entry as typed · Enter')}
                  @click=${onCreateClick}
                >
                  <span aria-hidden="true">+</span><span class="igt-sr-only">${t('Create')}</span>
                </button>
                <input
                  class="igt-vocab-pop__create-input"
                  spellcheck="false"
                  dir="auto"
                  aria-label=${t('New entry form')}
                  title=${t('Enter to create the entry as typed · Esc to cancel')}
                  .value=${live(this._popoverCreateEdit)}
                  @input=${(e) => {
                    this._popoverCreateEdit = e.target.value;
                    this._renderPopover();
                  }}
                  @keydown=${onCreateEditKey}
                />${numHtml(newFormSub, 'igt-vocab-pop')} ${createExtras}
              </div>`
            : html`<button
                type="button"
                class="igt-vocab-pop__create ${activeIdx === limited.length ? 'is-active' : ''}"
                @mousemove=${(e) => {
                  if (!this._pointerMoved(e)) return;
                  const idx = limited.length;
                  if (this._popoverActiveIndex !== idx) {
                    this._popoverActiveIndex = idx;
                    this._renderPopover();
                  }
                }}
                title=${t('Click to edit the form before creating · double-click to create as is')}
                @click=${onCreateClick}
              >
                <span aria-hidden="true">+</span> ${createLabel} ${createExtras}
              </button>`
          : readOnlyLexicons.length
            ? this._borrowedNote(readOnlyLexicons)
            : nothing}
        ${extraRows.map((r, j) => {
          const idx = limited.length + (canCreate ? 1 : 0) + j;
          return html`${this._rowNote(r)}<button
              type="button"
              class="igt-vocab-pop__mwe ${idx === activeIdx ? 'is-active' : ''}"
              title=${r.title}
              @mousemove=${(e) => {
                if (!this._pointerMoved(e)) return;
                if (this._popoverActiveIndex !== idx) {
                  this._popoverActiveIndex = idx;
                  this._renderPopover();
                }
              }}
              @click=${(e) => {
                e.stopPropagation();
                r.onSelect();
              }}
            >
              ${['respell', 'join', 'one'].includes(r.kind)
                ? nothing
                : html`<svg viewBox="0 0 16 12" aria-hidden="true">
                    <path d="M1.5 3v6h13V3" stroke-width="1.2" stroke-linecap="round"></path>
                  </svg>`}
              ${r.kind === 'in'
                ? html`<span class="igt-vocab-pop__mwe-in">${t('In:')}</span> ${r.label}${numHtml(
                      r.sub,
                      'igt-vocab-pop',
                    )}`
                : r.label}
            </button>`;
        })}
        ${(() => {
          // Offered once the token is linked and there is anything to link.
          if (!currentItem || !others.length) return nothing;
          return html`<button
            type="button"
            class="igt-vocab-pop__all"
            title=${t('Link the {n} other unlinked “{form}” in this text to {entry}', {
              n: others.length,
              form: formText,
              entry: currentItem.form,
            })}
            @click=${(e) => {
              e.stopPropagation();
              this._linkEverywhere(tokenId, kind, formText, currentItem, true);
            }}
          >
            ${t('Link every “{form}” in this text', { form: formText })}
            <span class="igt-vocab-pop__prec">×${others.length}</span>
          </button>`;
        })()}
        ${(() => {
          // The whole word's analysis onto the other words spelled the same
          // that nobody has touched. Offered from the word and from any of
          // its morphemes, once there is an analysis a person stands behind.
          const like = isMwe ? null : this._sameFormUnanalyzed(tokenId);
          if (!like) return nothing;
          const form = like.word.content;
          return html`<button
            type="button"
            class="igt-vocab-pop__all"
            title=${this._morphemesShown()
              ? t(
                  'Give the {n} unanalyzed “{form}” in this text this word’s morphemes, links and values',
                  { n: like.ids.length, form },
                )
              : t('Give the {n} unanalyzed “{form}” in this text this word’s links and values', {
                  n: like.ids.length,
                  form,
                })}
            @click=${(e) => {
              e.stopPropagation();
              this._analyzeEverywhere(tokenId, like, true);
            }}
          >
            ${t('Analyze every “{form}” in this text like this', { form })}
            <span class="igt-vocab-pop__prec">×${like.ids.length}</span>
          </button>`;
        })()}
        ${kind === 'morpheme'
          ? editingCreate
            ? this._newEntryTypeRow(tokenId, effectiveForm, currentItem)
            : html`${this._piecesRow(tokenId)}${this._morphTypeRow(tokenId, currentItem)}`
          : isMwe
            ? this._mweTypeRow(editingCreate ? null : currentItem)
            : nothing}
        ${activeVocab
          ? html`<div class="igt-vocab-pop__vocabsel">
              ${tabVocabs.length > 1
                ? // Which lexicon the list shows, and on a morpheme's chip,
                  // whose list is every lexicon's, only which one a new entry
                  // goes into (M2-3), which the create row names.
                  html`<div
                    class="igt-vocab-pop__vocabtabs"
                    role="tablist"
                    aria-label=${pairs ? t('Lexicon for new entry') : t('Choose lexicon')}
                  >
                    ${tabVocabs.map((v) => {
                      const isActive = v.id === activeVocab.id;
                      return html`<button
                        type="button"
                        class="igt-vocab-pop__vocabtab ${isActive ? 'is-active' : ''}"
                        role="tab"
                        aria-selected=${isActive ? 'true' : 'false'}
                        title=${pairs
                          ? t('Create in “{name}”', { name: v.name })
                          : t('Switch to “{name}”', { name: v.name })}
                        @click=${(e) => {
                          e.stopPropagation();
                          selectVocab(v.id);
                        }}
                      >
                        <span class="igt-vocab-pop__vtab-name">${v.name}</span>
                      </button>`;
                    })}
                  </div>`
                : nothing}
              <a
                class="igt-vocab-pop__open"
                href=${editingCreate
                  ? this._lexiconHref(activeVocab.id, 'new', {
                      form: effectiveForm,
                      type: isMwe
                        ? this._mweTypeFor(this._mweTargetIds())
                        : createMetaFor(effectiveForm).morphType,
                    })
                  : this._lexiconHref(activeVocab.id)}
                target="_blank"
                rel="noopener"
                title=${editingCreate
                  ? t('Open the new entry form of “{name}” in a new tab', {
                      name: activeVocab.name,
                    })
                  : t('Open “{name}” in a new tab', { name: activeVocab.name })}
                @click=${(e) => e.stopPropagation()}
                ><span class="igt-vocab-pop__vtab-name"
                  >${tabVocabs.length > 1
                    ? t('Open lexicon')
                    : t('Open “{name}”', { name: activeVocab.name })}</span
                ><span class="igt-vocab-pop__vtab-ext" aria-hidden="true">↗</span></a
              >
            </div>`
          : nothing}
      </div>
    `;
  },

  // A lexicon's address, or one of its entries', with the sentence the popover
  // is on, so the lexicon page has the way back to it (domain/fromText.js).
  // `new` for the entry is the page's new-entry form, which `start` (`form`
  // and `type`) fills in.
  _lexiconHref(vocabId, itemId = null, start = {}) {
    const query = new URLSearchParams(
      Object.entries({ item: itemId, ...start }).filter(([, value]) => value),
    ).toString();
    return withFromText(
      `#/vocabularies/${vocabId}${query ? `?${query}` : ''}`,
      fromTextValue({
        projectId: this.doc.project?.id,
        documentId: this.doc.id,
        sentenceId: this._popoverSentence,
      }),
    );
  },

  // The line in place of the create row when the lexicons a new entry would go
  // into belong to other projects: “X” belongs to another project. Each
  // name is data and takes its own direction.
  _borrowedNote(list) {
    const parts = Object.fromEntries(
      list.map((v, i) => [`v${i}`, html`“<span dir="auto">${v.name}</span>”`]),
    );
    const homes = new Set(list.map((v) => v.project ?? null));
    const line = tlit(parts, (m) => {
      const names = listOf(Object.values(m));
      if (list.length === 1) return t('{names} belongs to another project.', { names });
      return homes.size === 1
        ? t('{names} belong to another project.', { names })
        : t('{names} belong to other projects.', { names });
    });
    return html`<div class="igt-vocab-pop__borrowed">${line}</div>`;
  },

  // A row of the list: a button the pointer makes active and a click picks,
  // indented under its headword. `main` is what it shows.
  _popRow({ i, activeIdx, cls, depth, onClick, main }) {
    return html`<button
      type="button"
      class="igt-vocab-pop__item ${cls} ${i === activeIdx ? 'is-active' : ''}"
      style=${depth ? `--igt-depth:${depth}` : ''}
      @mousemove=${(e) => {
        if (!this._pointerMoved(e)) return;
        if (this._popoverActiveIndex !== i) {
          this._popoverActiveIndex = i;
          this._renderPopover();
        }
      }}
      @click=${(e) => {
        e.stopPropagation();
        onClick(e);
      }}
    >
      ${main}
    </button>`;
  },

  // "all ×N" on the active row: link the other unlinked tokens reading the same.
  _takeAllMark(title, count, onClick) {
    return html`<span
      class="igt-vocab-pop__take-all"
      role="button"
      tabindex="-1"
      title=${title}
      @click=${(e) => {
        e.stopPropagation();
        onClick();
      }}
      >${t('all ×{n, number}', { n: count })}</span
    >`;
  },

  _unlinkMark(onClick) {
    return html`<span
      class="igt-vocab-pop__x"
      role="button"
      tabindex="-1"
      @click=${(e) => {
        e.stopPropagation();
        onClick();
      }}
      >${t('unlink')}</span
    >`;
  },

  // A word's or an expression's list: the vocabulary's entries ranked
  // against the form or the typed search (vocabRank.js), grouped by headword,
  // capped, and the row the keyboard starts on.
  _entryList(activeVocab, formText, kind, search, currentItem, suggestedId = null) {
    const numIdx = activeVocab ? this._itemNumbersFor(activeVocab.id) : null;
    // Ranked by vocabRank.js: what this form was linked to before comes
    // first, then form-match tiers; a typed search ranks against the typed
    // text alone.
    const isMwe = kind === 'mwe';
    const precForm = isMwe ? formText : this._precedentForm(formText, kind);
    const items = rankVocabItems(
      (activeVocab?.items || []).map((it) => ({
        ...it,
        _detail: this._vocabItemDetail(it, activeVocab),
        _sub: numIdx ? numIdx.get(it.id) : null,
      })),
      {
        // The form "+ Create" would give a new entry (edge punctuation
        // trimmed), so "derechos." is spelled like the entry "derechos".
        form: trimIgnoredEdges(formText || '', this._ignoredCfg),
        search,
        // Precedent is tallied per word or morpheme form; the joined form of
        // a multi-word expression has none.
        precedent: isMwe
          ? null
          : precedentCounts(this._precedentTally(), kind, precForm, SLOT_LINK),
      },
    );
    // The ranked order, before the phrase entries are drawn first: the row the
    // keyboard starts on is chosen from it (H2-14-3).
    const ranked = items.slice();
    // In MWE mode the phrase-typed entries come first, in their ranked order.
    // Single-word entries stay listed: a fixed spelling can be what is wanted.
    if (isMwe) {
      const typeOf = activeVocab
        ? (it) => this._vocabMemoFor(activeVocab.id).morphTypeOf(it.id)
        : (it) => it.metadata?.morphType;
      const phrases = items.filter((it) => isMweType(typeOf(it)));
      const others = items.filter((it) => !isMweType(typeOf(it)));
      items.length = 0;
      for (const it of phrases) items.push(it);
      for (const it of others) items.push(it);
    }
    // The current link first, else with nothing typed the suggested entry.
    const lead = currentItem?.id ?? (search.trim() ? null : suggestedId);
    if (lead) {
      const i = items.findIndex((it) => it.id === lead);
      if (i > 0) {
        const [x] = items.splice(i, 1);
        items.unshift(x);
      }
    }
    // The candidates read like the dictionary: each headword once, its senses
    // under it, numbered; a headword that only carries senses is shown for
    // context, dimmed. Each row keeps its rank.
    const grouped = activeVocab
      ? groupRankedByHeadword(items, activeVocab.items || [], this._senseTreeFor(activeVocab.id))
      : items.map((it) => ({ item: it, depth: 0 }));
    const entryRows = grouped.slice(0, 30).map((r) => ({
      ...r.item,
      // A row shown only for context never went through the ranking, so it
      // arrives undecorated: give it the same number and detail line, or a
      // headword reads like a lone entry.
      _sub: r.item._sub ?? (numIdx ? numIdx.get(r.item.id) : null),
      _detail: r.item._detail ?? this._vocabItemDetail(r.item, activeVocab),
      _depth: r.depth,
      _context: !!r.context,
    }));
    // What the cap left out, counted in candidates: a headword drawn only
    // as context above its senses was never one.
    const truncated = items.length - entryRows.filter((r) => !r._context).length;
    // Where the keyboard lands before it is moved: the best-ranked candidate
    // that is not a headword standing over one of its own same-form senses
    // in the list. Such a headword ranks level with its senses (same form,
    // same tier) and, created first by an import, would win the tie on id;
    // the auto-linker drops it for the same reason (dropCoveredHeadwords).
    // A headword the form was linked to before keeps its place: precedent is
    // a person's own choice. Every row stays selectable by arrow or click:
    // linking to a headword is the user's call, just never the one Enter
    // makes on its own.
    const rankedIds = new Set(items.map((it) => it.id));
    const tree = activeVocab ? this._senseTreeFor(activeVocab.id) : null;
    const covered = (it) =>
      it._tier !== TIERS.PRECEDENT &&
      (tree?.childrenOf.get(it.id) || []).some((c) => c.form === it.form && rankedIds.has(c.id));
    // The current link first, then the ranked order: with nothing typed an
    // unrelated phrase entry drawn at the top never takes the keyboard from an
    // entry spelled like the gathered words (H2-14-3). With a search typed the
    // list as drawn decides, so the keyboard starts on its top row (REV-G4-3).
    const current = lead && items.find((it) => it.id === lead);
    const base = search.trim() ? items : ranked;
    const order = current ? [current, ...base.filter((it) => it !== current)] : base;
    const first = order.find((it) => !covered(it)) ?? order[0];
    // With nothing typed, Enter takes a row only when the form chose it: the
    // current link, what the form was linked to before, or an entry spelled
    // like it or starting with it. An entry that only contains the form, or
    // is only near it by edit distance, is a guess, and Enter linked "thei"
    // to the enclitic "na" (H5-1). -1 then, and the popover starts on
    // "+ Create".
    const chosen =
      !!search.trim() || (lead && first?.id === lead) || (first && first._tier <= TIERS.PREFIX);
    const best = chosen ? entryRows.findIndex((r) => !r._context && r.id === first?.id) : -1;
    return { limited: entryRows, truncated, best };
  },

  // While "+ Create" is open the Type row is the new entry's (R56). It starts
  // on the type the morpheme goes by (M2-1) and shows the type a marker
  // typed in the form names, a pick is held and goes with the create, and
  // focus goes back to the form so Enter creates. Cancelling the create
  // brings back the row of the linked entry or the morpheme.
  _newEntryTypeRow(tokenId, form, currentItem) {
    const current = this._newEntryTypeShown(tokenId, form, currentItem) || '';
    return html`
      <label
        class="igt-vocab-pop__type"
        title=${t('Type of the new entry')}
        @click=${(e) => e.stopPropagation()}
      >
        <span>${t('Type (new entry)')}</span>
        <select
          ?disabled=${this.readOnly}
          aria-label=${t('New entry morpheme type')}
          @change=${(e) => {
            e.stopPropagation();
            this._popoverCreateType = e.target.value || null;
            this._renderPopover();
            this.container.querySelector('.igt-vocab-pop__create-input')?.focus();
          }}
        >
          <option value="" ?selected=${current === ''}>—</option>
          ${morphTypeOptions(current).map(
            (type) =>
              html`<option value=${type} ?selected=${current === type}>
                ${morphTypeDisplayLabel(type)}
              </option>`,
          )}
        </select>
      </label>
    `;
  },

  // A morpheme in several pieces (@ui/domain/pieces.js): "Continues at" lists
  // the later morphemes of the word, and picking one makes it a piece of this
  // one. One with a link or a person's values is joined on a second press,
  // under a line that says they go. "Separate" makes one morpheme a piece.
  _piecesRow(morphemeId) {
    if (this.readOnly) return nothing;
    const later = this.doc.morphemesAfter(morphemeId);
    const inPieces = this.doc.isInPieces(morphemeId);
    if (!later.length && !inPieces) return nothing;
    const write = (fn) => {
      this._closePopover(true, { only: true });
      this._runThenFocus({ vocabOpener: morphemeId }, fn);
    };
    const join = (id) => write(() => this.doc.continueMorphemeAt(morphemeId, id));
    const asked = later.find((m) => m.id === this._popoverJoin);
    return html`${later.length
      ? html`<div
          class="igt-vocab-pop__pieces"
          role="group"
          aria-label=${t('Continues at')}
          @click=${(e) => e.stopPropagation()}
        >
          <span>${t('Continues at')}</span>
          ${later.map(
            (m) =>
              html`<button
                type="button"
                class="igt-vocab-pop__piece"
                dir="auto"
                aria-pressed=${asked === m ? 'true' : 'false'}
                title=${t('Join “{form}”, number {n} in the word, to this morpheme', {
                  form: m.text,
                  n: m.n,
                })}
                @click=${() => {
                  if (!this.doc.morphemeHoldsWork(m.id)) return join(m.id);
                  this._popoverJoin = m.id;
                  this._renderPopover();
                }}
              >
                ${m.text || '—'}
              </button>`,
          )}
        </div>`
      : nothing}
    ${asked
      ? html`<div class="igt-vocab-pop__pieces igt-vocab-pop__pieces--asked" role="alert">
          <span
            >${t('Joining deletes the link or values of “{form}”.', {
              form: asked.text,
            })}</span
          >
          <button type="button" class="igt-vocab-pop__piece" @click=${() => join(asked.id)}>
            ${tc('morpheme', 'Join')}
          </button>
        </div>`
      : nothing}
    ${inPieces
      ? html`<button
          type="button"
          class="igt-vocab-pop__all"
          title=${t('Make one morpheme of each piece')}
          @click=${(e) => {
            e.stopPropagation();
            write(() => this.doc.separateMorpheme(morphemeId));
          }}
        >
          ${t('Separate')}
        </button>`
      : nothing}`;
  },

  // A choice that changes nothing ("—" on a sense, which then goes by its
  // headword's type) draws nothing again, so the type box is put back by hand.
  _showTypeInForce(select, { vocabId, id }) {
    select.value = this._vocabMemoFor(vocabId).morphTypeOf(id) ?? '';
  },

  // Morpheme type editor (popover footer row): metadata.morphType from FLEx's
  // exact inventory, or "—" for untyped. Pure metadata — geometry, precedence,
  // and the form are untouched; the display-only affix joints ("-"/"=") react
  // immediately.
  // A morpheme linked to an entry that has a type goes by the entry's (R2),
  // so the row shows and edits the entry, for a writer of the vocabulary's
  // project (canEditEntries), and says the change applies to every use.
  // Linked to an entry with none, it goes by its own, so the row shows and
  // edits that, as on an unlinked morpheme (REV-CLITIC CL-3).
  _morphTypeRow(morphemeId, currentItem) {
    const morph = (this.doc.layerInfo.morphemeTokenLayer?.tokens || []).find(
      (m) => m.id === morphemeId,
    );
    const linked = !!currentItem?.vocabId;
    const vocab = linked ? this.doc.vocabularies?.[currentItem.vocabId] : null;
    const fromItem = linked
      ? this._vocabMemoFor(currentItem.vocabId).morphTypeOf(currentItem.id)
      : null;
    const editsEntry = !!fromItem;
    const current = (editsEntry ? fromItem : morph?.metadata?.morphType) || '';
    const canEditEntry = editsEntry && !!vocab && this.canEditEntries(vocab);
    const disabled = this.readOnly || (editsEntry && !canEditEntry);
    // Disabled on a document the user writes only because the entry is in a
    // lexicon of a project they hold no role in, which the title says.
    const title = !editsEntry
      ? t('Type of this morpheme')
      : canEditEntry || this.readOnly
        ? t('Type of the linked lexicon entry')
        : t('Type of the linked lexicon entry, from another project');
    return html`
      <label class="igt-vocab-pop__type" title=${title} @click=${(e) => e.stopPropagation()}>
        <span>${editsEntry ? t('Type (entry)') : t('Type')}</span>
        <select
          ?disabled=${disabled}
          aria-label=${editsEntry ? t('Lexicon entry morpheme type') : t('Morpheme type')}
          @change=${(e) => {
            e.stopPropagation();
            const value = e.target.value || null;
            if (editsEntry) {
              this.doc.setVocabItemMorphType(currentItem.vocabId, currentItem.id, value);
              this._showTypeInForce(e.target, currentItem);
            } else this.doc.setMorphemeType(morphemeId, value);
          }}
        >
          <option value="" ?selected=${current === ''}>—</option>
          ${morphTypeOptions(current).map(
            (type) =>
              html`<option value=${type} ?selected=${current === type}>
                ${morphTypeDisplayLabel(type)}
              </option>`,
          )}
        </select>
      </label>
      ${canEditEntry ? html`<div class="igt-vocab-pop__type-note">${everyUse()}</div>` : nothing}
    `;
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
