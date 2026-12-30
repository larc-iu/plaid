import { stableKey } from '@ui/domain/pendingIds.js';
import { html, svg, nothing } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import { guard } from 'lit-html/directives/guard.js';
import { PROV, PROV_STATES, reviewsAnyone } from '@larc-iu/plaid-client';
import { readOrthographies, readIgnoredTokens, morphemesEnabled } from '@/domain/igtConfig';
import { translationFieldsOf } from '@/domain/sentenceRole';
import { columnUnits } from '@/domain/columnUnits.js';
import { PRECEDENT_SOURCE, VOCAB_ENTRY_SOURCE } from '@/domain/glossGuess';
import { bracketPieces } from '@/domain/mwe';
import { shownWordLink } from '@/domain/wordLink.js';
import { humanizeError } from '@/utils/feedback';
import { provConfidence, provTitle, tlit } from './shared.js';
import { keys } from '@/lib/keymap.js';
import { NOT_SET_UP } from '@ui/domain/setupGuard.js';
import { saveStateText } from '@ui/lib/saveState.js';
import { buttonVariants } from '@ui/components/ui/button.jsx';
import {
  RUN_BAR,
  RUN_BUTTON,
  HELP_TOGGLE,
  HELP_MARK,
  HELP_PANEL,
  RUN_COUNT,
  PAGER,
  PAGER_BUTTON,
  PAGER_LABEL,
  PAGER_FOOT,
} from '@ui/components/shared/runBar.js';
import {
  LEGEND_ROW,
  LEGEND_TITLE,
  LEGEND_CLAUSES,
  LEGEND_LINE,
  LEGEND_KEY,
} from '@ui/components/shared/legend.js';
import { t } from '@ui/lib/i18n.js';
import { PAGE_SIZES, writePageSize } from './pageSize.js';
import { formatNumber } from '@ui/lib/formatNumber.js';

// The grid's frame: the page template, the pager and toolbar, the legend,
// the tooltips' wording, and one sentence's block.
// An action's chord as keycaps, in whatever the person has bound it to.
const kbd = (id) =>
  keys.caps(id).map((cap, i) => html`${i ? '+' : ''}<kbd class=${LEGEND_KEY}>${cap}</kbd>`);
// A key's cap by its name, which is the key's and stays as it is.
const cap = (name) => html`<kbd class=${LEGEND_KEY}>${name}</kbd>`;
// A legend row in plaid-ui's look (legend.js), as LegendRow draws it in ud,
// umr and the Media tab: its clauses one bullet each, or else one line.
const legendRow = (title, { clauses, line }) =>
  html`<div class="igt-legend__row ${LEGEND_ROW}">
    <strong class=${LEGEND_TITLE}>${title}</strong>
    ${clauses
      ? html`<ul class=${LEGEND_CLAUSES}>
          ${clauses.map((c) => html`<li>${c}</li>`)}
        </ul>`
      : html`<span class=${LEGEND_LINE}>${line}</span>`}
  </div>`;

// lucide's Sparkles, the Auto-analyze dialog's own icon, and its spinner while
// a run is on, as ServiceRunButton draws them in ud and umr.
export const ICON = (body, extra = '', size = 'h-4 w-4') =>
  html`<svg
    class="${size} ${extra}"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    ${body}
  </svg>`;
const SPARKLES = svg`<path
    d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"
  /><path d="M20 2v4" /><path d="M22 4h-4" /><circle cx="4" cy="20" r="2" />`;
const SPINNER = svg`<path d="M21 12a9 9 0 1 1-6.219-8.56" />`;
// lucide's CheckCheck, for Accept suggestions.
const CHECKS = svg`<path d="M18 6 7 17l-5-5" /><path d="m22 10-7.5 7.5L13 16" />`;
// lucide's chevrons, as RunBarPager draws its steps in ud and umr.
const FIRST = svg`<path d="m17 18-6-6 6-6" /><path d="M7 6v12" />`;
const PREV = svg`<path d="m15 18-6-6 6-6" />`;
const NEXT = svg`<path d="m9 18 6-6-6-6" />`;
const LAST = svg`<path d="m7 18 6-6-6-6" /><path d="M17 6v12" />`;

export const chrome = {
  // Whether the grid draws morphemes (morphemesEnabled). Off, the grid is
  // the grid of a project with no morpheme layer, and nothing from here
  // writes to a morpheme a person cannot see: every write that would is
  // asked this first. What is left is the link a word's chip shows from its
  // only morpheme (_wordLink), which is seen, and with it that morpheme's
  // provenance (an accept or a discard of the link reviews the morpheme too)
  // and the entry's type a link or an unlink caches on it (R2).
  _morphemesShown() {
    return morphemesEnabled(this.doc?.layerInfo?.morphemeTokenLayer);
  },

  // The link a word's chip shows and the token it sits on (shownWordLink).
  _wordLink(word) {
    return shownWordLink(word, this._morphemesShown());
  },

  // The token a link action from a chip writes to: for a word's chip, the
  // token its shown link sits on (_wordLink), for any other chip its own.
  // The chip, its focus and its popover keep the word's id.
  _linkTokenOf(tokenId) {
    const word = this.doc?.tokenLookup?.get(tokenId);
    return word ? this._wordLink(word).tokenId : tokenId;
  },

  _template() {
    this._redrawn = null;
    const doc = this.doc;
    const info = doc.layerInfo;
    // Not set up is a plain fact: the muted empty state, never a warm one.
    // An empty state draws no sentence, so the next grid is drawn whole
    // (redraw.js: what was last drawn is forgotten).
    if (!info.primaryTokenLayer) {
      this._drawnState = null;
      return html` <div class="igt-island__empty">
        <p>${t(NOT_SET_UP)}</p>
      </div>`;
    }
    const sentences = doc.sentences;
    const hasTokens = sentences.some((s) => s.tokens.length > 0);
    if (!hasTokens) {
      this._drawnState = null;
      // One muted line and the app's own outline button, as every other empty
      // state draws it. A document with no text is sent to Baseline (H16-6).
      // Someone who cannot write reads the fact alone.
      const [line, tab, label] = /[^\s\u0085]/u.test(doc.body ?? '')
        ? [
            sentences.length
              ? this.readOnly
                ? t('No words.')
                : t('No words. Split the text into words on the Tokenize tab.')
              : this.readOnly
                ? t('No sentences.')
                : t('No sentences. Split the text on the Tokenize tab.'),
            'tokenize',
            t('Go to Tokenize'),
          ]
        : [
            this.readOnly ? t('No text.') : t('No text. Add it on the Baseline tab.'),
            'baseline',
            t('Go to Baseline'),
          ];
      return html` <div class="igt-island__empty">
        <p>${line}</p>
        ${this.readOnly
          ? nothing
          : html`<button
              type="button"
              class="igt-empty__cta ${buttonVariants({ variant: 'outline', size: 'sm' })}"
              @click=${(e) => {
                e.stopPropagation();
                this._navigateTab(tab);
              }}
            >
              ${label}
            </button>`}
      </div>`;
    }

    const orthographies = (readOrthographies(info.primaryTokenLayer.config) || []).map(
      (o) => o.name,
    );
    const wordFields = info.spanLayers.word.map((l) => l.name);
    const hasMorphemes = this._morphemesShown();
    const morphFields = hasMorphemes ? info.spanLayers.morpheme.map((l) => l.name) : [];
    const sentFields = info.spanLayers.sentence.map((l) => l.name);
    const ignoredCfg = readIgnoredTokens(info.primaryTokenLayer.config);
    this._ignoredCfg = ignoredCfg; // the popover trims a new entry's form by it

    // Gloss guesses (pluggable — see domain/glossGuess.js; assign
    // this.guessSourceFactory to swap the algorithm). They read project
    // precedent, fetched once per document (re-rendering when it lands);
    // null in read-only mode so historical views never show suggestions.
    if (!this.readOnly) this._ensurePrecedent();
    const guess = this.readOnly ? null : this._guessSource(sentences, wordFields, morphFields);

    const ctx = {
      orthographies,
      wordFields,
      morphFields,
      sentFields,
      translationFields: translationFieldsOf(info.spanLayers.sentence),
      hasMorphemes,
      ignoredCfg,
      guess,
      // The legend explains the contributed mark only where it can appear:
      // when the project reviews anyone's work.
      reviewsSomeone: reviewsAnyone(this.doc.project?.config),
    };
    // _computeRowMenuPos needs the row list to estimate the menu's height, and
    // it runs from a click handler rather than from render.
    this._lastCtx = ctx;

    // One page of sentences in the DOM (_perPage). Sentence numbering stays
    // GLOBAL; cross-page movement is handled by the pager and the search
    // click-through (_consumeFocusRequest pages first).
    const size = this._perPage();
    const pageCount = Math.max(1, Math.ceil(sentences.length / size));
    const clamped = Math.min(Math.max(0, this._page), pageCount - 1);
    // A page past the end (a link, or deletes that took pages away) shows the
    // last, and the URL is told so in place: it never names a page not shown.
    if (clamped !== this._page) {
      this._page = clamped;
      this._tell(clamped, { replace: true });
    }
    const pageStart = this._page * size;
    const pageSentences = sentences.slice(pageStart, pageStart + size);
    // Which of them this render works out again (redraw.js): their guard key
    // moves, and every other sentence keeps the drawing it has.
    const redrawn = this._sentencesToRedraw(this._renderWhy || {}, pageSentences, pageStart);
    this._renderWhy = null;
    this._popoverLeft = null;
    this._redrawn = redrawn;
    if (!redrawn) this._drawnAll = (this._drawnAll || 0) + 1;
    else {
      this._drawnOne ||= new Map();
      for (const id of redrawn) this._drawnOne.set(id, (this._drawnOne.get(id) || 0) + 1);
    }

    return html`
      ${this._toolbar(sentences, ctx, pageCount)} ${this._helpOpen ? this._legend(ctx) : nothing}
      ${doc.error
        ? html`<div class="igt-island__error" role="alert">
            ${humanizeError(doc.errorCause ?? doc.error, doc.error)}
          </div>`
        : nothing}
      ${repeat(
        pageSentences,
        (s) => s.id,
        // A sentence is worked out again only when everything is drawn or a
        // render names it (above).
        (s, i) =>
          guard([this._drawnAll, this._drawnOne?.get(s.id) || 0], () => {
            this._drewSentence(s, pageStart + i);
            return this._sentence(s, pageStart + i, ctx);
          }),
      )}
      ${pageCount > 1 ? this._pager(sentences.length, pageCount, 'bottom') : nothing}
      ${this._rowMenu ? this._rowMenuPanel(ctx) : nothing}
    `;
  },

  // A cell still focused on the page going away is taken off first, so what
  // was typed into it commits: the render removes the cell, and a browser
  // need not fire blur on a removed element. The pager's own buttons blur on
  // mousedown, a citation or a search hit landing on another page does not.
  //
  // `tell: false` is a turn the page around asked for (its URL changed), which
  // it need not be told about.
  _setPage(page, scrollToTop = false, { replace = false, tell = true } = {}) {
    if (page === this._page) return;
    const el = document.activeElement;
    if (el && el !== document.body && this.container.contains(el)) el.blur();
    // Words gathered for a multi-word expression are of the page going away.
    this._mweSel = null;
    this._resetPopover();
    this._page = page;
    if (tell) this._tell(page, { replace });
    this._render(true);
    if (scrollToTop) {
      try {
        this.container.scrollIntoView({ block: 'start' });
      } catch {
        /* noop */
      }
    }
  },

  // How many sentences a page holds now.
  _perPage() {
    return this._pageSize ?? this.constructor.PAGE_SIZE;
  },

  // Show `size` sentences a page from now on, in this browser for every
  // document (editor/pageSize.js). The page shown is the one holding the
  // sentence the reader was on: the cell's they came to the select from, else
  // the first sentence on screen. The URL is told in place, as a page no one
  // turned to. Chrome changes a closed select on every arrow key, so a change
  // from the foot keeps focus on the foot select, or puts it on the top one
  // when the new size leaves a single page and the foot pager goes, and the
  // window moves only as far as it takes to keep that select in sight.
  _setPageSize(size, where = 'top') {
    if (!PAGE_SIZES.includes(size) || size === this._perPage()) return;
    const sentences = this.doc.sentences || [];
    const anchor = this._sizeAnchor ?? this._firstSentenceOnScreen();
    let at = anchor == null ? -1 : sentences.findIndex((s) => s.id === anchor);
    if (at < 0) at = Math.min(this._page * this._perPage(), Math.max(0, sentences.length - 1));
    this._pageSize = size;
    writePageSize(size);
    const page = Math.floor(at / size);
    if (page !== this._page) {
      this._page = page;
      this._tell(page, { replace: true });
    }
    const kept = this._sizeAnchor;
    this._render(true);
    if (where === 'bottom') {
      const select =
        this.container.querySelector('.igt-pager-foot select.igt-pager__size') ??
        this.container.querySelector('.igt-toolbar select.igt-pager__size');
      if (select && document.activeElement !== select) {
        select.focus();
        // Its focus came from no cell: the sentence the first pick kept
        // stays the one the next pick keeps.
        this._sizeAnchor = kept;
      }
      try {
        select?.scrollIntoView({ block: 'nearest' });
      } catch {
        /* noop */
      }
    }
  },

  // The id of the first sentence of the page still on screen, or null.
  _firstSentenceOnScreen() {
    for (const el of this.container.querySelectorAll('.igt-sentence')) {
      if (el.getBoundingClientRect().bottom > 0) return el.dataset.sentenceId;
    }
    return null;
  },

  // The select of sentences per page, beside the pager or the count. Not
  // drawn for a document no larger than the smallest choice. The sentence
  // of the cell focus came from is kept while the select has focus, so each
  // pick in it keeps that sentence on the page (_setPageSize).
  _pageSizeSelect(total, where) {
    if (total <= PAGE_SIZES[0]) return nothing;
    const size = this._perPage();
    return html`<select
      class="igt-pager__size"
      aria-label=${t('Sentences per page')}
      @click=${(e) => e.stopPropagation()}
      @focus=${(e) => {
        const from = e.relatedTarget;
        this._sizeAnchor = from && this.container.contains(from) ? this._sentenceOf(from) : null;
      }}
      @blur=${() => {
        this._sizeAnchor = null;
      }}
      @change=${(e) => {
        e.stopPropagation();
        this._setPageSize(Number(e.target.value), where);
      }}
    >
      ${PAGE_SIZES.map(
        (n) =>
          html`<option value=${String(n)} .selected=${n === size}>
            ${t('{n} per page', { n })}
          </option>`,
      )}
    </select>`;
  },

  // Tell the page around the island the page shown, kept until its echo
  // comes back (setPage).
  _tell(page, opts) {
    if (!this.onPageChange) return;
    this._told.push(page);
    this.onPageChange(page, opts);
  },

  // plaid-ui's RunBarPager in lit-html: in the run row at the top, and the
  // same pager centred under the last sentence.
  _pager(total, pageCount, where) {
    const start = this._page * this._perPage();
    const end = Math.min(total, start + this._perPage());
    const btn = (icon, target, title, disabled) =>
      html` <button
        type="button"
        class="igt-pager__btn ${PAGER_BUTTON}"
        ?disabled=${disabled}
        title=${title}
        aria-label=${title}
        @click=${(e) => {
          e.stopPropagation();
          this._setPage(target, where === 'bottom');
          this._tellPagePlace();
        }}
      >
        ${ICON(icon, '', 'h-3.5 w-3.5')}
      </button>`;
    const pager = html`
      <div class="igt-pager ${PAGER}">
        ${btn(FIRST, 0, t('First page'), this._page === 0)}
        ${btn(PREV, this._page - 1, t('Previous page'), this._page === 0)}
        <span class="igt-pager__label ${PAGER_LABEL}"
          >${t('{start}–{end} of {total}', {
            start: formatNumber(start + 1),
            end: formatNumber(end),
            total: formatNumber(total),
          })}</span
        >
        ${btn(NEXT, this._page + 1, t('Next page'), this._page >= pageCount - 1)}
        ${btn(LAST, pageCount - 1, t('Last page'), this._page >= pageCount - 1)}
      </div>
    `;
    return where === 'bottom'
      ? html`<div class="igt-pager-foot ${PAGER_FOOT}">
          ${pager}${this._pageSizeSelect(total, 'bottom')}
        </div>`
      : pager;
  },

  // Glossing progress: morphemes with at least one filled gloss field / total.
  // The save-status pill. It has a lit root of its own inside the static mount
  // above, so a save repaints it without re-rendering the grid (_paintStatus).
  _statusPill() {
    const state = this._statusState || 'idle';
    return html`<span class="igt-status" role="status" aria-live="polite" data-state=${state}
      >${saveStateText(state)}</span
    >`;
  },

  // The RunBar every annotation tab shares (plaid-ui's runBar.js), with the
  // legend under the row. Here the run sits at the end beside the help toggle
  // (owner, 2026-12-13), the sentence count and page size at the start.
  // The status pill's mount takes the free space (ms-auto), so the pill sits
  // just before the run. A second ms-auto would split the space and leave the
  // pill floating in the middle of the row.
  _toolbar(sentences, ctx, pageCount = 1) {
    const nSent = sentences.length;
    const running = this._autoAnalyzeRunning;
    return html`
      <div class="igt-toolbar ${RUN_BAR}">
        ${pageCount > 1
          ? this._pager(nSent, pageCount, 'top')
          : html`<span class="igt-toolbar__count ${RUN_COUNT}"
              >${t('{n, plural, one {# sentence} other {# sentences}}', { n: nSent })}</span
            >`}
        ${this._pageSizeSelect(nSent, 'top')}
        <span class="igt-status-mount ms-auto"></span>
        <div class="igt-toolbar__end flex items-center gap-3">
          ${this._acceptSuggestionsButton()}
          ${
            /* Gated on canAutoAnalyze rather than readOnly: an Auto-analyze run
                takes the document read-only, and this button turns while it
                runs, so it must outlive the lock it caused. */
            this.canAutoAnalyze
              ? html`<button
                  type="button"
                  class="igt-toolbar__btn ${RUN_BUTTON}"
                  aria-busy=${running ? 'true' : nothing}
                  ?disabled=${running}
                  title=${
                    /* A phrase, like every other button here. The steps it can
                       run are the dialog's own checkboxes. */
                    t('Analyze the document automatically')
                  }
                  @click=${(e) => {
                    e.stopPropagation();
                    this._openAutoAnalyze();
                  }}
                >
                  ${running ? ICON(SPINNER, 'animate-spin') : ICON(SPARKLES)} ${t('Auto-analyze')}
                </button>`
              : nothing
          }
          <button
            type="button"
            class="igt-help-btn ${HELP_TOGGLE}"
            aria-expanded=${this._helpOpen ? 'true' : 'false'}
            @click=${(e) => {
              e.stopPropagation();
              this._toggleHelp();
            }}
          >
            <span aria-hidden="true" class=${HELP_MARK}>?</span>${t('Keys and marks')}
          </button>
        </div>
      </div>
    `;
  },

  // "Accept suggestions": every gray suggestion in the document written as
  // unconfirmed proposals (suggestions.js). For the people who may run
  // Auto-analyze, beside it, and disabled with nothing to accept or while a
  // run holds the document.
  _acceptSuggestionsButton() {
    if (!this.canAutoAnalyze) return nothing;
    const none =
      this.readOnly ||
      this._autoAnalyzeRunning ||
      !(this._hasAnalysisSuggestions() || this._hasLinkSuggestions());
    return html`<button
      type="button"
      class="igt-toolbar__btn igt-toolbar__accept ${RUN_BUTTON}"
      ?disabled=${none}
      title=${t('Write every suggestion in the document, unconfirmed')}
      @click=${(e) => {
        e.stopPropagation();
        this._acceptAllSuggestions();
      }}
    >
      ${ICON(CHECKS)} ${t('Accept suggestions')}
    </button>`;
  },

  // The tooltip of a marked cell (see provStateText): its value and state,
  // with the two origins of a confirmed value told apart.
  _cellTitle(value, state, origin, note = null, accepts = undefined) {
    return provTitle(value, state, origin, this.doc.isContributor, note, this.readOnly, accepts);
  },

  // A machine value's confidence against the project's threshold
  // (provConfidence).
  _confidence(metadata) {
    return provConfidence(metadata, this.doc.confidenceThreshold);
  },

  // What a suggestion is standing on, so a person can weigh it before pressing
  // Enter: the entry it came from (and whether that link is confirmed), or how
  // often the project has already said this for the same form.
  _guessBasis(g) {
    if (g.source === VOCAB_ENTRY_SOURCE) {
      const name = g.entryId
        ? this._entryLabel({ id: g.entryId, form: g.entryForm }, g.vocabId)
        : g.entryForm;
      if (name) {
        return g.trusted
          ? t('from the entry “{name}”', { name })
          : t('from the entry “{name}”, unconfirmed link', { name });
      }
      return g.trusted ? t('from the linked entry') : t('from the linked entry, unconfirmed link');
    }
    if (g.source === PRECEDENT_SOURCE && g.count)
      return t('seen {n, plural, one {# time} other {# times}} in this project', { n: g.count });
    return null;
  },

  // The tooltip of a link chip or MWE label: what it links to and, for a
  // marked link, its state and what the click does. `single` is a word's or
  // morpheme's own chip (the MWE label prefixes the words itself). Without
  // `canLink` the chip does not open (a reader, a History version), so the
  // text names the state and no action. `words` is an MWE label's words, which
  // the text then starts with.
  _linkStateText(state, origin, form, canLink, single = false, words = null) {
    const v = {
      form,
      words,
      mwe: !single && words != null ? 'yes' : 'no',
      manage: canLink ? 'yes' : 'no',
    };
    if (state === PROV_STATES.MACHINE) {
      return canLink
        ? t(
            '{mwe, select, yes {“{words}” auto-linked} other {Auto-linked}} to "{form}": open to accept or change',
            v,
          )
        : t(
            '{mwe, select, yes {“{words}” auto-linked} other {Auto-linked}} to "{form}", unconfirmed',
            v,
          );
    }
    if (state === PROV_STATES.CONTRIBUTED) {
      if (this.doc.isContributor) {
        return t(
          '{mwe, select, yes {“{words}” linked} other {Linked}} to "{form}": contributed, awaiting review{manage, select, yes { · manage} other {}}',
          v,
        );
      }
      return canLink
        ? t(
            '{mwe, select, yes {“{words}” linked} other {Linked}} to "{form}": contributed. Open to accept or change',
            v,
          )
        : t(
            '{mwe, select, yes {“{words}” linked} other {Linked}} to "{form}": contributed, unconfirmed',
            v,
          );
    }
    if (state === PROV_STATES.VERIFIED) {
      return t(
        '{mwe, select, yes {“{words}” linked} other {Linked}} to "{form}": {origin, select, contributed {contributed} other {auto-linked}}, confirmed{manage, select, yes { · manage} other {}}',
        { ...v, origin: origin === PROV.CONTRIBUTED ? 'contributed' : 'machine' },
      );
    }
    return t(
      '{mwe, select, yes {“{words}” linked} other {Linked}} to "{form}"{manage, select, yes { · manage} other {}}',
      v,
    );
  },

  _legend(ctx) {
    const enter = cap('↵');
    const esc = cap('Esc'); // i18n-ignore: a key's name
    const hasVocabs = Object.keys(this.doc.vocabularies || {}).length > 0;
    return html`
      <div class="igt-legend ${HELP_PANEL}">
        ${legendRow(t('Scopes'), {
          line: html`<span class="igt-legend__chip igt-legend__chip--orth"
              >${t('Orthography')}</span
            >
            <span class="igt-legend__chip igt-legend__chip--word">${t('Word')}</span>
            ${ctx.hasMorphemes
              ? html`<span class="igt-legend__chip igt-legend__chip--morph">${t('Morpheme')}</span>`
              : nothing}
            <span class="igt-legend__chip igt-legend__chip--sent">${t('Sentence')}</span>`,
        })}
        ${legendRow(t('Marks'), {
          line: html`<span class="igt-legend__prov--machine">${t('machine-made')}</span> ·
            <span class="igt-legend__prov--machine igt-legend__prov--doubtful"
              >${t('low confidence')}</span
            >
            ·
            ${ctx.reviewsSomeone
              ? html`<span class="igt-legend__prov--contributed">${t('contributed')}</span> · `
              : nothing}<span class="igt-legend__prov--verified">${t('confirmed')}</span> ·
            ${t("plain: a person's")}`,
        })}
        ${legendRow(t('Suggestions'), {
          line: html`<span class="igt-legend__guess">${t('from this project')}</span> ·
            <span class="igt-legend__guess">${t('previous analysis')}</span> ·
            <span class="igt-legend__guess igt-legend__guess--entry"
              >${t('from the linked entry')}</span
            >${hasVocabs
              ? html` ·
                  <span class="igt-legend__guess igt-legend__guess--link"
                    >${t('suggested link')}</span
                  >`
              : nothing}`,
        })}
        ${legendRow(t('Review'), {
          clauses: [
            tlit({ enter }, (m) => t('{enter} to accept a suggestion or a marked cell', m)),
            tlit({ key: kbd('analyze.accept') }, (m) =>
              t('{key} to accept a word and move to the next', m),
            ),
            tlit({ key: kbd('analyze.discard') }, (m) => t('{key} to discard its proposal', m)),
            tlit(
              { prev: kbd('analyze.prevUnverified'), next: kbd('analyze.nextUnverified') },
              (m) => t('{prev} {next} the previous / next proposal', m),
            ),
          ],
        })}
        ${legendRow(t('Grid'), {
          clauses: [
            tlit(
              {
                enter: cap('Enter'), // i18n-ignore: a key's name
                tab: cap('Tab'), // i18n-ignore: a key's name
                shift: cap('⇧'),
              },
              (m) => t('{enter} or {tab} to the next cell, {shift}+ to the previous', m),
            ),
            ...(ctx.sentFields.length
              ? [
                  tlit(
                    { enter: cap('Enter') }, // i18n-ignore: a key's name
                    (m) => t('{enter} in a sentence field to save it and leave it', m),
                  ),
                ]
              : []),
            tlit({ up: cap('↑'), down: cap('↓') }, (m) =>
              t('{up} {down} the row above or below', m),
            ),
            tlit({ left: cap('←'), right: cap('→') }, (m) =>
              t('{left} {right} along the row, from the ends of a value', m),
            ),
            tlit({ esc }, (m) => t('{esc} to cancel the edit', m)),
            tlit({ key: kbd('analyze.alternatives') }, (m) => t('{key} to list earlier values', m)),
            tlit({ key: kbd('analyze.respell') }, (m) =>
              t('{key} to respell the word, or split it with a space', m),
            ),
            tlit({ key: kbd('analyze.editText') }, (m) =>
              t('{key} to edit the text of the sentence', m),
            ),
            tlit(
              { alt: cap('Alt') }, // i18n-ignore: a key's name
              (m) => t('{alt}+click a word to open it in Tokenize', m),
            ),
            t('click a row label to pick the rows shown'),
          ],
        })}
        ${hasVocabs
          ? legendRow(t('Lexicon'), {
              clauses: [t('click the entry or link under a word or morpheme to manage its link')],
            })
          : nothing}
        ${ctx.hasMorphemes
          ? legendRow(t('Morphemes'), {
              clauses: [
                tlit({ hyphen: cap('-'), equals: cap('=') }, (m) =>
                  t('{hyphen} to split, {equals} to split at a clitic', m),
                ),
                tlit({ backspace: cap('⌫') }, (m) =>
                  t('{backspace} at the start to merge with the previous', m),
                ),
                tlit(
                  { hyphen: kbd('morph.literalHyphen'), equals: kbd('morph.literalEquals') },
                  (m) => t('{hyphen} / {equals} literal character', m),
                ),
                tlit({ key: kbd('morph.zero'), zero: html`<em>∅</em>` }, (m) =>
                  t('{key} to type a zero morph {zero}', m),
                ),
              ],
            })
          : nothing}
        ${legendRow(t('Characters'), {
          clauses: [
            tlit(
              {
                backslash: cap('\\'),
                sw: html`<em>\\sw</em>`, // i18n-ignore: one of Praat's codes
                ng: html`<em>\\ng</em>`, // i18n-ignore: one of Praat's codes
                glottal: html`<em>\\?g</em>`,
                zero: html`<em>\\00</em>`,
              },
              (m) =>
                t(
                  '{backslash} and a two-letter code in any text field: {sw} → ə, {ng} → ŋ, {glottal} → ʔ, {zero} → ∅',
                  m,
                ),
            ),
            tlit({ example: html`<em>\\u0250</em>` }, (m) =>
              t('{example} → any character by number', m),
            ),
            tlit({ backslashes: [cap('\\'), cap('\\')] }, (m) =>
              t('{backslashes} for a plain backslash', m),
            ),
          ],
        })}
      </div>
    `;
  },

  _toggleHelp() {
    this._helpOpen = !this._helpOpen;
    this._render(true);
  },

  // Ask the React shell to switch the active editor tab. The island is
  // framework-agnostic, so it calls the `onNavigateTab` its mount handed it
  // (AnalyzeIsland, the document's goToTab) rather than a router.
  _navigateTab(tab) {
    this.onNavigateTab?.(tab);
  },

  _sentence(sentence, index, ctx) {
    // Render word columns interleaved with the baseline text that no word token
    // covers (punctuation, stray characters): each such run gets a slim,
    // non-editable "gap" column so it stays visible in its true position.
    // A word and the uncovered text after it wrap as one.
    const units = columnUnits(sentence.pieces);
    // Multi-word expressions: the word band grows one line per lane of
    // brackets, and one more while words are being gathered in this sentence
    // (the pending bracket, drawn from the selection rather than the data).
    const lanes = sentence.mweLanes || 0;
    const posMap = this.doc.tokenPositionMaps.get(sentence.id);
    const sel = this._mweSel?.sentenceId === sentence.id ? this._mweSel : null;
    let pending = null;
    let pendingIdx = null;
    if (sel) {
      pendingIdx = [...sel.tokenIds]
        .map((id) => posMap.get(id))
        .filter((i) => i != null)
        .sort((a, b) => a - b);
      pending =
        pendingIdx.length >= 2
          ? bracketPieces(sentence.tokens.length, pendingIdx)
          : sentence.tokens.map((_tok, i) => (i === pendingIdx[0] ? 'solo' : null));
    }
    const changed = !!this._marks?.ids.has(sentence.id);
    // While the bubble of its Edit text or Link is open, the rest of the
    // sentence is not to be pressed or typed in.
    const boxed = this._hasTextBox(sentence.id);
    const held = boxed || this._heldSentence === sentence.id;
    const sctx = { sentence, index, posMap, lanes, pending, pendingIdx: sel ? pendingIdx : null };
    return html`
      <div
        class=${
          // The popover, the copy menu or a bubble open in it (igt-editor.css).
          held
            ? 'igt-sentence igt-sentence--holds-pop igt-sentence--held'
            : (this._popover && this._popoverSentence === sentence.id) ||
                this._copyMenu === sentence.id
              ? 'igt-sentence igt-sentence--holds-pop'
              : 'igt-sentence'
        }
        data-sentence-id=${sentence.id}
        data-place=${sentence.id}
        data-place-at=${index}
        dir=${this.doc.textDirection}
        style=${`--igt-mwe-lanes:${lanes + (sel ? 1 : 0)};--igt-piece-lanes:${ctx.hasMorphemes ? this._pieceLanes(sentence) : 0}`}
        role="group"
        aria-label=${t('Sentence {n}', { n: index + 1 })}
      >
        <h3 class="igt-sr-only">
          ${t('Sentence {n}', { n: index + 1 })}${changed ? ` (${t('Changed in this entry')})` : ''}
        </h3>
        <span class="igt-sentence__num">
          <span
            aria-hidden="true"
            class=${changed ? 'igt-changed' : ''}
            title=${changed ? t('Changed in this entry') : nothing}
            >${index + 1}</span
          >
          ${this._commentBadge('token', sentence.id, t('sentence {n}', { n: index + 1 }))}
        </span>
        ${this._playControl(sentence)}
        <div class="igt-sentence__tools">
          <div class="igt-sentence__toolrow" dir="ltr">
            ${this._assistantControl(sentence, index)} ${this._editTextControl(sentence, index)}
            ${this._linkControl(sentence, index)} ${this._copyControl(sentence, ctx)}
          </div>
          ${boxed ? this._textBoxPlace() : nothing}
        </div>
        <div class="igt-grid" ?inert=${held}>
          <div
            class=${
              // A row holding a conflict's note is padded to make room for it
              // (igt-editor.css). The rule that finds such a row asks the grid
              // with :has(), which costs on every cell of a page, so it is
              // asked only while the cell engine holds anything at all.
              !this.readOnly && this._cells.size > 0 ? 'igt-tokens igt-tokens--noted' : 'igt-tokens'
            }
          >
            ${this._labels(ctx)}
            ${repeat(
              units,
              // The new part of a word just split keeps its column, and the
              // focus in it, when the server's id takes the place of its own.
              (u) =>
                u.token ? stableKey(u.token.id) : `gap:${u.before[0].begin}-${u.before[0].end}`,
              (u) => {
                const gaps = (list) => list.map((p) => this._gapCol(p, sctx));
                if (!u.token) return gaps(u.before);
                const col = this._tokenCol(u.token, ctx, sctx);
                if (!u.before.length && !u.after.length) return col;
                return html`<div class="igt-col-group">
                  ${gaps(u.before)}${col}${gaps(u.after)}
                </div>`;
              },
            )}
          </div>
        </div>
        ${this._sentenceAnnos(sentence, index, ctx, held)}
        ${this._sentenceLinkRow(sentence, index, held)}
      </div>
    `;
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
