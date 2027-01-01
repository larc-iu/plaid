import { html, nothing } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import { cpLength, provOrigin, PROV_STATES } from '@larc-iu/plaid-client';
import { allowedGuess } from '@/domain/glossGuess';
import { linkMark, wordMark } from '@/domain/historyMarks.js';
import { jointBetween, piecesInOrder, tieLines } from '@/domain/wordPieces.js';
import { KINDS } from '@/domain/precedent';
import { extractAnalysis } from '@/domain/analysisMemory.js';
import { capsAreSmallCaps } from '@ui/domain/glossCase.js';
import { pieceGapsOf } from '@ui/domain/pieces.js';
import {
  cellByKey,
  cellTier,
  morphFormOf,
  numHtml,
  onceInLanguage,
  provClass,
  provDisplay,
  rowTitle,
  tokenProvTitle,
  uncontrolledValue,
} from './shared.js';
import { isEnter } from '@ui/lib/chords.js';
import { t } from '@ui/lib/i18n.js';

// The chips' constant words, which every word and morpheme draws.
const CHIP = onceInLanguage(() => ({
  linkTitle: t('Link to a lexicon entry'),
  link: t('link'),
  analyzeTitle: t('Analyze every word spelled like this one, like this one'),
  analyze: t('analyze'),
  setTypeTitle: t('Set morpheme type'),
  setType: t('set type'),
}));

// The cells themselves: row labels, a word's column, its morphemes, gaps
// and inert columns, sentence annotations, and the face of a vocab chip.
export const grid = {
  _labels(ctx) {
    // Each label is truncated with an ellipsis (see .igt-row-label__text) so a
    // long field/orthography name can't spill into the token grid; the row's
    // title attr keeps the full name available on hover.
    // Clicking any label opens the row menu (minimize / expand). The whole label
    // is the hit target rather than a separate affordance: the column is narrow,
    // and a 6px minimized row has no room for an icon.
    const openMenu = (e) => this._openRowMenuFrom(e);
    // `kind` is what the title calls the row: an orthography's row is an
    // additional one, beside the word forms (the Baseline row above it).
    // The labels repeat on every sentence, so their words are worked out once
    // a render, on the render's ctx.
    const words = (ctx.labelWords ||= {
      titles: new Map(),
      baselineTitle: t('Baseline: the text as typed'),
      baseline: t('Baseline'),
      morphemes: t('Morphemes'),
    });
    const lbl = (cls, name, scope, key, kind = scope) => {
      const collapsed = this._isCollapsed(key);
      const memoKey = `${kind}\u0000${collapsed}\u0000${name}`;
      let title = words.titles.get(memoKey);
      if (title == null) words.titles.set(memoKey, (title = rowTitle(name, kind, collapsed)));
      return html` <div
        class="igt-row-label ${cls}${this._rowCls(key)}"
        data-row=${key}
        title=${title}
        role="button"
        tabindex="0"
        aria-expanded=${collapsed ? 'false' : 'true'}
        @click=${openMenu}
        @keydown=${(e) => {
          // preventDefault: Space on a div scrolls the page.
          if (isEnter(e) || e.key === ' ') {
            e.preventDefault();
            openMenu(e);
          }
        }}
      >
        <span class="igt-row-label__text">${name}</span>
      </div>`;
    };
    return html`
      <div class="igt-labels">
        <div class="igt-row-label igt-row-label--spacer" title=${words.baselineTitle}>
          <span class="igt-row-label__text">${words.baseline}</span>
        </div>
        ${ctx.orthographies.map((n) =>
          lbl('igt-row-label--orth', n, 'orthography', `orth:${n}`, 'additionalOrthography'),
        )}
        ${ctx.wordFields.map((n) => lbl('igt-row-label--word', n, 'word', `word:${n}`))}
        ${ctx.hasMorphemes
          ? lbl(
              'igt-row-label--morph igt-row-label--morphform',
              words.morphemes,
              'morpheme',
              'morphform',
            )
          : nothing}
        ${ctx.hasMorphemes
          ? ctx.morphFields.map((n) => lbl('igt-row-label--morph', n, 'morpheme', `morph:${n}`))
          : nothing}
      </div>
    `;
  },

  // Cross-browser content sizing fallback (for browsers without CSS
  // field-sizing): the input's `size` attr tracks its value's code-point length.
  _fieldSize(v) {
    return Math.max(5, cpLength(v ?? '') + 1);
  },

  _tokenCol(token, ctx, sctx) {
    // Marked word tokens (a tokenizer service stamps prov on token metadata)
    // show the same violet/dashed treatment on the form band; Ctrl+Enter on
    // the word confirms the token along with its analysis.
    const wp = provDisplay(token.metadata);
    // The value is put in front after the word is swapped, so a word that
    // reads "machine-made" is not the one swapped.
    const wpTitle = wp
      ? tokenProvTitle(
          token.content,
          wp,
          provOrigin(token.metadata),
          this.doc.isContributor,
          this.readOnly,
        )
      : token.content;
    // Multi-word expressions: a member of the selection (or of the MWE whose
    // popover is open) is outlined; while gathering, every word is a target.
    const selected = this._selectedWordIds().has(token.id);
    const gathering = this._canLinkMwe() && (!!this._mweSel || !!this._openMwe());
    const brackets = this._mweBrackets(token, sctx);
    // With morphemes hidden, the link the word's only morpheme carries shows
    // here (_wordLink), for the chip and for the guess from its entry.
    const wordLink = this._wordLink(token).vocabItem;
    // The word's analysis suggestion, which its cells draw gray in place of
    // any guess (analysisSuggestions.js).
    const an = this._analysisShown(token);
    const anCell = (value) =>
      an && value != null ? { value, ref: an.ref, title: an.title } : null;
    return html`
      <div class="igt-token-col" data-word-col=${token.id}>
        <div
          class="igt-token-form ${provClass('igt-token-form', wp)} ${selected
            ? 'is-selected'
            : ''} ${gathering ? 'igt-token-form--selectable' : ''}"
          title=${wpTitle}
          @mousedown=${(e) => {
            // Shift+click gathers words and Alt+click leaves for Tokenize; keep
            // the browser from selecting text under either.
            if (e.shiftKey || e.altKey) e.preventDefault();
            this._rememberForTokenize(e.currentTarget);
          }}
          @click=${(e) => this._onWordFormClick(e, sctx.sentence, token)}
        >
          ${this._vocabFace(this._respellFace(token) ?? token.content, {
            id: token.id,
            vocabItem: wordLink,
            suggestion: this._linkSuggestionsOf(token).get(token.id),
            analysis: anCell(an?.wordChip),
            formText: token.content,
            kind: 'word',
            // Anchored to the FORM, not to the cell: a column is as wide as the
            // widest morpheme beneath it, so a badge pinned to the cell's right
            // edge floats far from the word it is about.
            badge: this._commentBadge('token', token.id, token.content),
            laneRows: brackets.laneRows,
          })}
          ${brackets.rules}
        </div>
        ${ctx.orthographies.map(
          (name) => html`
            <div class="igt-cell${this._rowCls(`orth:${name}`)}" data-row=${`orth:${name}`}>
              ${this._field({
                key: `or:${token.id}:${name}`,
                what: this._cellShown(name, { word: token }, sctx.index),
                entityIds: [token.id],
                value: token.orthographies?.[name] ?? '',
                apply: (v) =>
                  this.doc.labelled(
                    this._editLabel(name, `"${token.content}"`, sctx.index, v),
                    () => this.doc.updateOrthography(token.id, name, v),
                  ),
                ariaLabel: t('{field} for {word}', { field: name, word: token.content }),
                fieldName: name,
                // Ctrl/Cmd+Enter and Ctrl/Cmd+Backspace mean the same thing
                // in every cell of a word's column, this one included; without
                // this they degraded to a plain Enter and the browser's
                // delete-word here.
                confirmWord: token.id,
              })}
            </div>
          `,
        )}
        ${ctx.wordFields.map(
          (name) =>
            html`<div class="igt-cell${this._rowCls(`word:${name}`)}" data-row=${`word:${name}`}>
              ${this._field({
                key: `wa:${token.id}:${name}`,
                gloss: {},
                what: this._cellShown(name, { word: token }, sctx.index),
                entityIds: [token.annotations?.[name]?.id],
                badge: token.annotations?.[name]?.id
                  ? this._commentBadge(
                      'span',
                      token.annotations[name].id,
                      t('{field} of {word}', { field: name, word: token.content }),
                    )
                  : null,
                value: token.annotations?.[name]?.value ?? '',
                // A gloss goes again by itself past another user's value on
                // another word (DocumentModel.resendsByEntity).
                apply: (v, meta, _pair, prob = null) =>
                  this.doc.resendsByEntity(() =>
                    this.doc.labelled(
                      this._editLabel(name, `"${token.content}"`, sctx.index, v),
                      () =>
                        this.doc.updateTokenSpan(token.id, name, v, meta, {
                          adopted: meta != null,
                          prob,
                        }),
                    ),
                  ),
                ariaLabel: t('{field} for {word}', { field: name, word: token.content }),
                fieldName: name,
                tagset: this._tagsetFor('word', name),
                guessTarget: token.id,
                analysis: anCell(an?.wordField(name)),
                guess: an
                  ? null
                  : allowedGuess(
                      ctx.guess?.guessFor(
                        'word',
                        this._precedentForm(token.content, KINDS.WORD),
                        name,
                        {
                          vocabItem: wordLink,
                          lexiconField: this._lexiconFieldOf('word', name),
                        },
                      ) ?? null,
                      this._tagsetFor('word', name),
                    ),
                alternatives: () =>
                  this._alternatives({
                    precedent: this._precedentTally(),
                    kind: KINDS.WORD,
                    form: this._precedentForm(token.content, KINDS.WORD),
                    field: name,
                    vocabItem: wordLink,
                    lexiconField: this._lexiconFieldOf('word', name),
                    span: token.annotations?.[name],
                    tagset: this._tagsetFor('word', name),
                  }),
                prov: provDisplay(token.annotations?.[name]?.metadata),
                provOrigin: provOrigin(token.annotations?.[name]?.metadata),
                confidence: this._confidence(token.annotations?.[name]?.metadata),
                confirmWord: token.id,
              })}
            </div>`,
        )}
        ${ctx.hasMorphemes ? this._morphemes(token, ctx, sctx.index) : nothing}
      </div>
    `;
  },

  // A slim, non-editable column for baseline text that carries no annotation:
  // both gaps (text no token covers) and ignored word tokens (e.g. punctuation)
  // render this way — the text in the header, nothing editable below, a
  // full-height column rule so it reads as a real grid column. Only the top
  // (word-form) band is occupied, so the gray header strip stays continuous.
  _inertCol(content, title, rules = nothing) {
    const text = (content || '').trim();
    return html`
      <div class="igt-gap-col">
        <div class="igt-gap-form" title=${title}>${text}${rules}</div>
      </div>
    `;
  },

  // A run of baseline text that no word token covers — punctuation, stray
  // characters, anything between or around tokens.
  _gapCol(piece, sctx) {
    const text = (piece.content || '').trim();
    return this._inertCol(
      text,
      t('{text}: not part of any word', { text }),
      this._mweGapRules(piece, sctx),
    );
  },

  // A gap (text no word covers, such as a comma) that lies inside a
  // multi-word expression's span draws the dotted pass-through on that lane,
  // so the line reads as one line from first word to last.
  _mweGapRules(piece, sctx) {
    const tokens = sctx.sentence.tokens;
    let next = tokens.findIndex((tok) => tok.begin >= piece.end);
    if (next < 0) next = tokens.length;
    const rules = [];
    for (const m of sctx.sentence.mwes || []) {
      if (m.first < next && next <= m.last) rules.push(this._mweRule('pass', m.lane, m));
    }
    const pi = sctx.pendingIdx;
    if (pi && pi.length >= 2 && pi[0] < next && next <= pi[pi.length - 1]) {
      rules.push(this._mweRule('pass', sctx.lanes, null));
    }
    return rules;
  },

  // How many lines that tie the pieces of a morpheme lie above one another in
  // a sentence, which the morpheme row grows by (igt-editor.css).
  _pieceLanes(sentence) {
    return (sentence.tokens || []).reduce((most, { morphemes = [] }) => {
      if (!morphemes.some((m) => pieceGapsOf(m.metadata))) return most;
      return Math.max(most, tieLines(piecesInOrder(morphemes)).lanes);
    }, 0);
  },

  _morphemes(token, ctx, index) {
    const morphemes = token.morphemes || [];
    // One column for every piece, in the order they are said: one a morpheme,
    // but for a morpheme in several pieces (@ui/domain/pieces.js).
    const said = piecesInOrder(morphemes);
    const ties = tieLines(said);
    // The affix joint ("-", or "=" for clitics) belongs to the BOUNDARY, not to
    // either morpheme — it renders between the columns, straddling the gap.
    return html`
      <div class="igt-morphemes">
        ${repeat(
          said,
          // Keyed by POSITION in the word, not by token id. A word nobody has
          // analyzed shows a morpheme that is not stored (virtualMorpheme.js),
          // and committing into it gives it a real id. Keyed by id, lit would
          // tear the column down and rebuild it, dropping the caret out of the
          // cell the user had just moved to.
          (_, at) => at,
          (p, at) => {
            // "=" sits on its clitic's side of the gap (R49).
            const joint = jointBetween(said[at - 1], p);
            const spot = {
              at,
              piece: p.piece,
              text: p.text,
              before: said[at - 1]?.text ?? null,
              after: said[at + 1] ?? null,
              several: p.gapBefore || p.gapAfter,
              ties: ties.at[at].map((x) => this._tieRule(x, morphemes[x.morpheme])),
            };
            return html`
              ${joint
                ? html`<span
                    class=${joint.side
                      ? `igt-morph-joiner igt-morph-joiner--${joint.side}`
                      : 'igt-morph-joiner'}
                    aria-hidden="true"
                    @mousedown=${(e) => this._caretAfterJoint(e, token.id, at)}
                    >${joint.glyph}</span
                  >`
                : nothing}
              ${p.piece
                ? this._pieceCol(p.m, token, morphemes, ctx, index, spot)
                : this._morphCol(p.m, token, morphemes, ctx, index, spot)}
            `;
          },
        )}
      </div>
    `;
  },

  // The line over one piece's column that ties the pieces of `morph`: solid
  // over a piece of it, dotted over what stands between them. Its colour is
  // the morpheme's provenance, as a multi-word expression's line has its
  // link's.
  _tieRule({ lane, part }, morph) {
    return html`<span
      class="igt-tie igt-tie--${part} ${provClass('igt-tie', provDisplay(morph.metadata))}"
      style=${`--igt-lane:${lane}`}
      aria-hidden="true"
    ></span>`;
  },

  // The form cell of one piece. `an` is the word's analysis suggestion and
  // `anForm` its chain, which an empty cell shows as its placeholder
  // (_morphCol).
  _morphFormInput(morph, word, siblings, index, spot, { an = null, anForm = null } = {}) {
    const formKey = spot.piece ? `mf:${morph.id}:${spot.piece}` : `mf:${morph.id}`;
    const value = anForm ? '' : spot.text;
    // What the form cell shows at rest (the cell engine, as in _field).
    const shown = this._cells.display(formKey, value);
    const filled = shown !== '';
    const conflict = !this.readOnly && !!this._cells.conflictOf(formKey);
    const unsent = !this.readOnly && !!this._cells.unsentOf(formKey);
    const k = morph.precedence ?? siblings.indexOf(morph) + 1;
    const formWhat = spot.several
      ? this._cellWhat(
          'Form',
          `piece ${spot.piece + 1} of morpheme ${k} of "${word.content}"`,
          index,
        ) // i18n-ignore: History's label, stored with the edit
      : siblings.length <= 1
        ? this._cellWhat('Morpheme form', `"${word.content}"`, index) // i18n-ignore: History's label, stored with the edit
        : this._cellWhat('Form', `morpheme ${k} of "${word.content}"`, index); // i18n-ignore: History's label, stored with the edit
    // The same cell as the leave question names it, in the reader's language.
    const named = { k, word: word.content, n: index + 1 };
    const formShown = spot.several
      ? t('Piece {p} of morpheme {k} of "{word}" in sentence {n}', { ...named, p: spot.piece + 1 })
      : siblings.length <= 1
        ? t('Morpheme form of "{word}" in sentence {n}', named)
        : t('Form of morpheme {k} of "{word}" in sentence {n}', named);
    // Machine-made segmentation (copied analyses) marks the morpheme TOKEN's
    // metadata; the form cell carries the unverified/verified styling.
    const prov = provDisplay(morph.metadata);
    const confidence = prov ? this._confidence(morph.metadata) : null;
    const label = spot.several
      ? t('Piece {p} of morpheme {form}', { p: spot.piece + 1, form: morphFormOf(morph) })
      : value
        ? t('Morpheme form {form}', { form: value })
        : t('Morpheme form');
    return html`<input
      class="igt-field igt-morph-field ${filled ? 'igt-field--filled' : 'igt-field--empty'} ${anForm
        ? 'igt-field--guess'
        : ''} ${provClass('igt-field', prov)} ${confidence?.doubtful
        ? 'igt-field--doubtful'
        : ''} ${conflict ? 'igt-field--conflict' : ''} ${unsent
        ? 'igt-field--unsent'
        : ''} ${this._markCls(formKey)}"
      data-cell-key=${formKey}
      data-tier=${cellTier('mf', null)}
      data-word=${word.id}
      data-prec=${morph.precedence ?? 1}
      data-at=${spot.at}
      data-confirm-word=${word.id}
      aria-label=${label}
      aria-describedby=${this._conflictDescribedBy(formKey)}
      title=${an
        ? an.title
        : prov
          ? this._cellTitle(value, prov, provOrigin(morph.metadata), confidence?.note)
          : filled
            ? value
            : nothing}
      placeholder=${anForm ?? nothing}
      size=${this._fieldSize(anForm ?? shown)}
      spellcheck="false"
      dir="auto"
      ?disabled=${this.readOnly}
      .igtWhat=${formShown}
      .igtEntityIds=${[morph.id]}
      .igtAnalysis=${an ? an.ref : null}
      .igtBlankOver=${anForm ? spot.text : null}
      ${uncontrolledValue(shown, value)}
      @focus=${this._onMorphFormFocus}
      @mousedown=${this._onCellMouseDown}
      @mouseup=${this._onCellMouseUp}
      @input=${this._onFieldInput}
      @keydown=${this._morphFormKeydown(morph, word, spot)}
      @paste=${this._onMorphPaste(morph, word, spot)}
      @blur=${(e) => this._commitMorphForm(e, morph.id, spot, (v) => this._labelFor(formWhat, v))}
    />`;
  },

  // The column of a morpheme's second piece or a later one: its piece of the
  // form, and each field's value as the morpheme's own column holds it. The
  // copy is no cell: the cursor does not stop there, and a click goes to the
  // cell it copies.
  _pieceCol(morph, word, siblings, ctx, index, spot) {
    return html`
      <div class="igt-morph-col igt-morph-col--piece">
        <div class="igt-morph-form ${this._rowCls('morphform')}" data-row="morphform">
          ${spot.ties}
          <span class="igt-vocab"
            ><span class="igt-vocab__face"
              >${this._morphFormInput(morph, word, siblings, index, spot)}${this._conflictNote(
                `mf:${morph.id}:${spot.piece}`,
              )}</span
            >${
              // Where the morpheme's own column has its link chip, so that the
              // forms stand on one line.
              morph.vocabItem || !this.readOnly
                ? html`<span class="igt-piece-slot"></span>`
                : nothing
            }</span
          >
        </div>
        ${ctx.morphFields.map((name) => {
          const key = `ma:${morph.id}:${name}`;
          const span = morph.annotations?.[name];
          const value = this._cells.display(key, span?.value ?? '');
          const { reading } = this._morphFieldReading(morph, word, name);
          return html`
            <div
              class="igt-morph-cell${this._rowCls(`morph:${name}`)}"
              data-row=${`morph:${name}`}
              data-copy-of=${key}
              @mousedown=${(e) => e.preventDefault()}
              @click=${() => cellByKey(this.container, key)?.focus()}
            >
              <span
                class="igt-piece-copy ${provClass(
                  'igt-piece-copy',
                  provDisplay(span?.metadata),
                )} ${value && capsAreSmallCaps(value, reading)
                  ? 'igt-piece-copy--smallcaps'
                  : ''} ${this._markCls(key)}"
                dir="auto"
                aria-hidden="true"
                >${value}</span
              >
            </div>
          `;
        })}
      </div>
    `;
  },

  _morphCol(morph, word, siblings, ctx, index, spot) {
    const formKey = `mf:${morph.id}`;
    // An unanalyzed word's analysis suggestion (analysisSuggestions.js). Split
    // or spelled otherwise, the form cell starts empty with the chain as its
    // placeholder ("dog-s"), as a guess is drawn, unless the cell holds a
    // value put back after a failed write.
    const an = this._analysisShown(word);
    const anCell = (v) => (an && v != null ? { value: v, ref: an.ref, title: an.title } : null);
    // The whole form, as the lexicon and every count know it.
    const stored = morphFormOf(morph);
    const anForm = an?.joined && this._cells.display(formKey, stored) === stored ? an.form : null;
    const value = anForm ? '' : stored;
    return html`
      <div class="igt-morph-col">
        <div class="igt-morph-form ${this._rowCls('morphform')}" data-row="morphform">
          ${spot.ties}
          ${this._vocabFace(
            this._morphFormInput(morph, word, siblings, index, spot, { an, anForm }),
            {
              id: morph.id,
              vocabItem: morph.vocabItem,
              suggestion: this._linkSuggestionsOf(word).get(morph.id),
              analysis: anCell(an?.morphChip),
              formText: stored,
              kind: 'morpheme',
              badge: [
                this._commentBadge(
                  'token',
                  morph.id,
                  stored ? t('morpheme {form}', { form: stored }) : t('morpheme'),
                ),
                this._conflictNote(formKey),
              ],
            },
          )}
        </div>
        ${ctx.morphFields.map((name) => {
          // The tagset as this cell reads its gloss: an affix's with no
          // fall-back, a stem's together with the word's other stems' glosses.
          const { reading, tagset } = this._morphFieldReading(morph, word, name);
          const valueList = () =>
            this._alternatives({
              precedent: this._precedentTally(),
              kind: KINDS.MORPHEME,
              form: stored,
              field: name,
              vocabItem: morph.vocabItem,
              lexiconField: this._lexiconFieldOf('morpheme', name),
              span: morph.annotations?.[name],
              tagset,
            });
          return html`
            <div class="igt-morph-cell${this._rowCls(`morph:${name}`)}" data-row=${`morph:${name}`}>
              ${this._field({
                key: `ma:${morph.id}:${name}`,
                gloss: { reading },
                what: this._cellShown(name, { morph, word, siblings }, index),
                entityIds: [morph.annotations?.[name]?.id],
                badge: morph.annotations?.[name]?.id
                  ? this._commentBadge(
                      'span',
                      morph.annotations[name].id,
                      stored
                        ? t('{field} of morpheme {form}', { field: name, form: stored })
                        : t('{field} of morpheme', { field: name }),
                    )
                  : null,
                value: morph.annotations?.[name]?.value ?? '',
                // As a word's gloss (DocumentModel.resendsByEntity). A row of
                // the pair picker (`pair`) goes through the picker's one path,
                // which labels and batches it (pairPicker.js _pickPairRow).
                apply: (v, meta, pair = null, prob = null) =>
                  pair
                    ? this._pickPairRow(morph.id, name, pair, { typed: v })
                    : this.doc.resendsByEntity(() =>
                        this.doc.labelled(
                          this._editLabel(
                            name,
                            this._morphemeSubject(morph, word, siblings),
                            index,
                            v,
                          ),
                          () =>
                            this.doc.updateMorphemeSpan(morph.id, name, v, meta, {
                              adopted: meta != null,
                              prob,
                            }),
                        ),
                      ),
                extraClass: 'igt-morph-field',
                ariaLabel: stored
                  ? t('{field} for morpheme {form}', { field: name, form: stored })
                  : t('{field} for morpheme', { field: name }),
                fieldName: name,
                tagset,
                guessTarget: morph.id,
                analysis: anCell(an?.morphField(name)),
                guess: an
                  ? null
                  : allowedGuess(
                      ctx.guess?.guessFor('morpheme', value, name, {
                        vocabItem: morph.vocabItem,
                        lexiconField: this._lexiconFieldOf('morpheme', name),
                      }) ?? null,
                      tagset,
                    ),
                // A field with a Lexicon field lists the pair picker's rows,
                // sense and value together. With a tagset that splits values,
                // typing lists the parts as any such cell does.
                alternatives: this._opensPicker(name)
                  ? () => this._cellPairRows(morph, name, tagset)
                  : valueList,
                partAlternatives: this._opensPicker(name) && tagset?.delimiters ? valueList : null,
                prov: provDisplay(morph.annotations?.[name]?.metadata),
                provOrigin: provOrigin(morph.annotations?.[name]?.metadata),
                confidence: this._confidence(morph.annotations?.[name]?.metadata),
                confirmWord: word.id,
              })}
            </div>
          `;
        })}
      </div>
    `;
  },

  // Sentence-scoped fields, under the grid. They minimize from the same row menu
  // as the grid rows, and their label is the same kind of opener. Unlike a grid
  // row, a minimized one drops its field entirely rather than keeping an empty
  // box: nothing down here has to stay in lockstep with the token columns.
  _sentenceAnnos(sentence, index, ctx, inert = false) {
    if (!ctx.sentFields.length) return nothing;
    return html`
      <div class="igt-sentence-annos" ?inert=${inert}>
        ${ctx.sentFields.map((name) => {
          const key = `sent:${name}`;
          const collapsed = this._isCollapsed(key);
          return html`
            <div class="igt-sentence-anno${this._rowCls(key)}">
              <span
                class="igt-sentence-anno__label"
                data-row=${key}
                title=${rowTitle(name, 'sentence', collapsed)}
                role="button"
                tabindex="0"
                aria-expanded=${collapsed ? 'false' : 'true'}
                @click=${(e) => this._openRowMenuFrom(e)}
                @keydown=${(e) => {
                  if (isEnter(e) || e.key === ' ') {
                    e.preventDefault();
                    this._openRowMenuFrom(e);
                  }
                }}
              >
                <span class="igt-sentence-anno__text">${name}</span>
              </span>
              ${collapsed
                ? nothing
                : html`
                    ${this._field({
                      key: `sa:${sentence.id}:${name}`,
                      what: this._cellShown(name, null, index),
                      entityIds: [sentence.annotations?.[name]?.id],
                      value: sentence.annotations?.[name]?.value ?? '',
                      // As a word's gloss (DocumentModel.resendsByEntity).
                      apply: (v) =>
                        this.doc.resendsByEntity(() =>
                          this.doc.labelled(this._editLabel(name, null, index, v), () =>
                            this.doc.updateSentenceSpan(sentence.id, name, v),
                          ),
                        ),
                      sentence: true,
                      ariaLabel: t('{field} for sentence {n}', { field: name, n: index + 1 }),
                      tagset: this._tagsetFor('sentence', name),
                      // Only worth building for a governed field: an ungoverned
                      // sentence field is free prose with no list to offer.
                      alternatives: this._tagsetFor('sentence', name)
                        ? () =>
                            this._alternatives({
                              precedent: this._precedentTally(),
                              kind: KINDS.WORD,
                              form: null,
                              field: name,
                              span: sentence.annotations?.[name],
                              tagset: this._tagsetFor('sentence', name),
                            })
                        : null,
                      prov: provDisplay(sentence.annotations?.[name]?.metadata),
                      provOrigin: provOrigin(sentence.annotations?.[name]?.metadata),
                      confidence: this._confidence(sentence.annotations?.[name]?.metadata),
                      confirmSentence: sentence.id,
                      fieldName: name,
                    })}
                    ${sentence.annotations?.[name]?.id
                      ? this._commentBadge(
                          'span',
                          sentence.annotations[name].id,
                          t('{field} of sentence {n}', { field: name, n: index + 1 }),
                          { inline: true },
                        )
                      : nothing}
                    ${this._sentenceAcceptMark(sentence, index, name)}
                  `}
            </div>
          `;
        })}
      </div>
    `;
  },

  // Display a baseline form (word/morpheme) with a vocab-link affordance: the
  // linked item's form as a chip (click to manage), or a "link" control when
  // nothing is linked (hidden at rest, revealed on column hover / keyboard
  // focus — see .igt-vocab__link in the CSS). Both are real <button>s so
  // they're keyboard-focusable and operable (Enter/Space). `face` may be a
  // string or an input template. opts: { id, vocabItem, suggestion, formText,
  // kind }
  // Whether this word has an analysis somebody stood behind, which is what
  // "Analyze every word spelled like this one" copies. Read off the word
  // alone: whether any other word is waiting for it is the popover's question
  // to ask, once, when it opens.
  _canSpread(wordTokenId) {
    const token = this.doc.tokenLookup?.get(wordTokenId);
    return Boolean(token && extractAnalysis(token));
  },

  _vocabFace(face, opts) {
    const { id, vocabItem, formText, kind } = opts;
    const hasVocabs = Object.keys(this.doc.vocabularies || {}).length > 0;
    // Variant matters, not just the id: a comment popover on a WORD stores
    // that word's token id too, so matching on the id alone opened the lexicon
    // menu underneath the comment thread.
    const open = this._popover?.variant === 'vocab' && this._popover.tokenId === id;
    const canLink = hasVocabs && !this.readOnly;
    const openerClick = (e) => {
      e.stopPropagation();
      open
        ? this._closePopover(false, { only: true })
        : this._openPopover(id, kind, e.currentTarget);
    };
    let opener = nothing;
    if (vocabItem) {
      // Machine-unverified violet, contributed amber, and everything settled
      // renders plain. derive.js always sets vocabItem.prov (and provOrigin).
      //
      // CONFIRMED links look exactly like hand-made ones on purpose. They used
      // to carry a violet dotted underline saying "a machine made this and a
      // person confirmed it", which was imperceptible at 10px without zooming
      // in, and marking it harder would have been worse: across the corpora
      // there are 216,318 confirmed links against 68 made by hand, so the mark
      // was on 97% of everything and distinguished nothing. What is left
      // violet at rest is only what still wants review, which is what violet
      // is for and is legible precisely because it is rare. The origin is
      // still in the data, in queries, and in this button's own tooltip.
      //
      // Cells are the OPPOSITE and keep their mark (.igt-field--verified):
      // 476 confirmed against 1,897,067 typed by hand, so there it is the
      // exception it looks like.
      const state = vocabItem.prov;
      const settled = state === PROV_STATES.HUMAN || state === PROV_STATES.VERIFIED;
      const stateClass = provClass('igt-vocab__hint', settled ? null : state);
      const title = this._linkStateText(state, vocabItem.provOrigin, vocabItem.form, canLink, true);
      const sub = this._itemNumber(vocabItem);
      opener = html`<button
        type="button"
        class="igt-vocab__opener igt-vocab__hint ${stateClass} ${this._markCls(
          linkMark(this._linkTokenOf(id)),
        )}"
        dir="auto"
        data-vocab-opener=${id}
        data-pop-opener=${`vocab:${id}`}
        ?disabled=${!canLink}
        title=${title}
        @click=${openerClick}
      >
        ${vocabItem.form}${numHtml(sub, 'igt-vocab')}
      </button>`;
    } else if (canLink) {
      // One button whether or not a link is suggested (suggestions.js), so
      // the element, and its focus, stay when the counts land and a
      // suggestion shows on it. Suggested, it is shown at rest.
      const sg = opts.analysis
        ? {
            face: opts.analysis.value,
            title: opts.analysis.title,
            label: opts.analysis.title,
            suggest: null,
          }
        : opts.suggestion
          ? this._suggestionShown(id, opts.suggestion, formText)
          : null;
      opener = html`<button
        type="button"
        class="igt-vocab__opener ${sg
          ? 'igt-vocab__hint igt-vocab__hint--guess'
          : 'igt-vocab__link'}"
        dir=${sg ? 'auto' : nothing}
        data-vocab-opener=${id}
        data-pop-opener=${`vocab:${id}`}
        title=${sg ? sg.title : CHIP().linkTitle}
        aria-label=${sg ? sg.label : t('Link {form} to a lexicon entry', { form: formText ?? '' })}
        .igtSuggest=${sg ? sg.suggest : null}
        .igtAnalysis=${opts.analysis ? opts.analysis.ref : null}
        @click=${openerClick}
      >
        ${sg ? sg.face : CHIP().link}
      </button>`;
    } else if (!hasVocabs && !this.readOnly && kind === 'word' && this._canSpread(id)) {
      // A project with no lexicon has no chip at all, which left "Analyze
      // every word spelled like this one" with nowhere to be asked for. The
      // word's own analysis is what it opens.
      opener = html`<button
        type="button"
        class="igt-vocab__opener igt-vocab__link"
        data-vocab-opener=${id}
        data-pop-opener=${`vocab:${id}`}
        title=${CHIP().analyzeTitle}
        aria-label=${t('Analyze every {form} like this one', { form: formText ?? '' })}
        @click=${openerClick}
      >
        ${CHIP().analyze}
      </button>`;
    } else if (!hasVocabs && !this.readOnly && kind === 'morpheme') {
      // With no lexicon there is no chip either, and the morpheme's type is
      // set in the same popover (R48).
      opener = html`<button
        type="button"
        class="igt-vocab__opener igt-vocab__link"
        data-vocab-opener=${id}
        data-pop-opener=${`vocab:${id}`}
        title=${CHIP().setTypeTitle}
        aria-label=${t('Set the type of {form}', { form: formText ?? '' })}
        @click=${openerClick}
      >
        ${CHIP().setType}
      </button>`;
    }
    // A word's stack holds, between the word and its chip, one row per lane
    // of multi-word expressions (the sentence sets how many); the first
    // member's row carries the label, the lines themselves lie over the
    // column (see _mweBrackets).
    return html`
      <span class="igt-vocab">
        <span class="igt-vocab__face"
          >${kind === 'word'
            ? html`<span class=${this._markCls(wordMark(id))}>${face}</span>`
            : face}${opts.badge ?? nothing}</span
        >
        ${kind === 'word'
          ? html`<span class="igt-vocab__mwe-lanes">${opts.laneRows ?? nothing}</span>`
          : nothing}
        ${opener} ${open ? this._vocabPopover(id, formText, vocabItem, kind) : nothing}
      </span>
    `;
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
