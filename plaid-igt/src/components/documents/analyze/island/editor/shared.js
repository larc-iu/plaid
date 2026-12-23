import { html, nothing } from 'lit-html';
import { directive, Directive, PartType } from 'lit-html/directive.js';
import { provState, PROV, PROV_STATES, isDoubtful } from '@larc-iu/plaid-client';
import { confidenceNote } from '@ui/domain/confidence.js';
import { keys } from '@/lib/keymap.js';
import { t, language } from '@ui/lib/i18n.js';
import { isPendingId, settleKey, stableKey } from '@ui/domain/pendingIds.js';

// Whether two cell keys name the same cell of the same row: the same key, or
// the same row under the id the server gave it (a pending id settles), or the
// morpheme an unanalyzed word showed made real by this page's own write
// (`virtual:<word>` becomes the pending id planned for it). A morpheme column
// is drawn by POSITION in its word (see _morphemes in grid.js), so after a
// refetch the same input can hold another morpheme, one another writer made.
// That is a different cell, and what was typed into it was meant for the
// first.
export const sameCell = (a, b) => {
  if (a === b) return true;
  if (a == null || b == null) return false;
  const norm = settleKey;
  const na = norm(a);
  const nb = norm(b);
  if (na === nb) return true;
  const kind = na.slice(0, na.indexOf(':') + 1);
  if (!kind || !nb.startsWith(kind) || !na.startsWith(`${kind}virtual:`)) return false;
  // `<kind>:virtual:<word id>[:<field>]`. A word id is a server id, which
  // holds no colon.
  const restA = na.slice(kind.length);
  const virtualId = restA.split(':', 2).join(':');
  const suffix = restA.slice(virtualId.length);
  const restB = nb.slice(kind.length);
  if (!restB.endsWith(suffix)) return false;
  const made = restB.slice(0, restB.length - suffix.length);
  return isPendingId(made) || stableKey(made) !== made;
};

// The cell whose key is `key`, optionally among the elements `sel` matches.
// A key carries its field's name, which is whatever a maintainer typed
// ('Gloss "a"'), so it is compared as a value rather than put into a
// selector, where a quote in it made querySelector throw.
// Whether an element is drawn: a minimized row's cells stay in the DOM.
export const isDrawn = (el) => el.getClientRects().length > 0;

export const cellByKey = (root, key, sel = '') => {
  if (key == null) return null;
  for (const el of root.querySelectorAll(`${sel}[data-cell-key]`)) {
    if (el.dataset.cellKey === key) return el;
  }
  return null;
};

// The dotted number that tells an entry apart ("1.2"), drawn after its form as
// a SUBSCRIPT — kai₁, as FieldWorks writes a homograph number. Never a
// superscript: those mark tone. The React counterpart is FormLabel, which
// carries the rest of the story.
export const numHtml = (sub, cls) => (sub ? html`<sub class="${cls}__num">${sub}</sub>` : nothing);

export const EMPTY_SET = new Set();

// Whether the browser grows a sentence's textarea to its text by CSS alone
// (field-sizing, igt-editor.css). Where it does not, the island measures each
// box (IgtEditor.js _sizeSentenceFields, cells.js _autoGrow).
export const sizesItself = () =>
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
    ? CSS.supports('field-sizing', 'content')
    : false;
// Minimum time between tab-focus-triggered checks of the project precedent
// (see _onVisibility in the constructor and the check path in
// _ensurePrecedent). A check that finds a save made elsewhere counts again.
export const PRECEDENT_REFRESH_MIN_MS = 60_000;

// ---- uncontrolledValue: set input.value only when the user is not mid-edit
// on it. Keeps programmatic changes (split/merge form rewrites, reloads)
// reflected while never clobbering text the user has typed. A FOCUSED cell is
// still refreshed when it is untouched — showing exactly what it was focused
// with — because then there is nothing of the user's to protect and the
// stored value has moved on underneath (a whole-word accept wrote the guess
// this very cell was showing; a reload brought in another writer's edit).
// The baseline moves with it, so Escape and the change check stay honest.
class UncontrolledValueDirective extends Directive {
  constructor(partInfo) {
    super(partInfo);
    if (partInfo.type !== PartType.ELEMENT) {
      throw new Error('uncontrolledValue must be used as an element directive');
    }
  }
  // `value` is what the cell shows at rest, and `stored` what is stored under
  // it when that differs (a value put back after it was not saved, which the
  // cell engine holds and the template passes in).
  update(part, [value, stored = value]) {
    const el = part.element;
    const v = value ?? '';
    // Reused for another row's cell (see sameCell): nothing held for the one
    // it showed before stays in it. Text typed there is handed to the editor
    // as `igtDisplaced` (cells.js _rehomeDisplaced), and the cell shows what is
    // stored for the row it holds now. The data-cell-key binding comes before
    // this directive in every template, so the key read here is the new one.
    const key = el.dataset.cellKey;
    // What is stored under the cell as of this render, whatever the input
    // shows. The cell engine reads the document instead (cellReader.js), and
    // the component tests hold the two to agreeing.
    el.igtRendered = stored ?? '';
    if (el.igtFocusKey != null) {
      if (!sameCell(el.igtFocusKey, key)) {
        if (document.activeElement === el && el.value !== (el.dataset.orig ?? '')) {
          el.igtDisplaced = { key: el.igtFocusKey, typed: el.value, saved: el.dataset.orig ?? '' };
        }
        el.igtFocusKey = key;
        el.value = v;
        el.dataset.orig = v;
        return this.render(value);
      }
      el.igtFocusKey = key;
    }
    if (el && el.value !== v) {
      if (document.activeElement !== el) {
        el.value = v;
      } else if ((el.dataset.orig ?? '') === el.value) {
        // Focus selects a cell's whole text; keep it that way so typing still
        // replaces.
        const all = el.selectionStart === 0 && el.selectionEnd === el.value.length;
        el.value = v;
        el.dataset.orig = v;
        if (all) {
          try {
            el.select();
          } catch {
            /* not selectable */
          }
        }
      }
    }
    return this.render(value);
  }
  render() {
    return nothing;
  }
}
export const uncontrolledValue = directive(UncontrolledValueDirective);

// Where a floating surface sits under the thing that opened it: viewport
// coordinates, clamped into view, flipped above when it does not fit below and
// clamped into view either way when the window is too short for both.
//
// `position: fixed` is not a nicety here: .igt-grid sets overflow-x:auto, which
// forces overflow-y to a clipping value, so an absolutely positioned surface
// inside a column is cut off at the bottom of the sentence band. All three
// surfaces place themselves this way — the vocab and comment popover (centred
// on its opener), the row menu, and the alternatives list.
export const anchoredPos = (anchorEl, { width, height, gap = 4, center = false }) => {
  const r = anchorEl?.getBoundingClientRect?.();
  if (!r) return null;
  const pad = 8;
  const wanted = center ? r.left + r.width / 2 - width / 2 : r.left;
  const left = Math.max(pad, Math.min(wanted, window.innerWidth - width - pad));
  let top = r.bottom + gap;
  if (top + height > window.innerHeight) {
    const above = r.top - height - gap;
    top = above > pad ? above : Math.max(pad, window.innerHeight - height - pad);
  }
  return { left, top };
};

// A cell's TIER: its kind plus the field it holds — the logical row that Enter,
// Tab and the Ctrl+Enter hop move along, which band wrapping can put on several
// screen rows. Rendered as an attribute rather than read back out of the cell
// key, because the id in the middle of a key may itself hold a colon (an
// unanalyzed word's morpheme is `virtual:<word id>`) and so may a field name.
// Parsed, every unanalyzed word's morpheme cells landed on a tier of their own,
// so the hop found no next word and Enter dead-ended at a band edge.
export const cellTier = (kind, fieldName) => `${kind}:${fieldName ?? ''}`;

export const morphFormOf = (m) =>
  m.metadata && Object.prototype.hasOwnProperty.call(m.metadata, 'form')
    ? (m.metadata.form ?? '')
    : (m.content ?? '');

// Display-relevant provenance of an entity's metadata: null for human-made
// material (renders plain), else 'machine' (unverified: violet + dashed),
// 'contributed' (a writer's unreviewed work: amber + dashed) or 'verified'
// (confirmed: quiet). The state doubles as the CSS modifier suffix
// (igt-field--machine, igt-vocab__hint--verified, igt-legend__prov--machine).
// Empty cells are the caller's concern (_field only styles filled values).
export const provDisplay = (metadata) => {
  const s = provState(metadata);
  return s === PROV_STATES.HUMAN ? null : s;
};
export const provClass = (base, state) => (state ? `${base}--${state}` : '');

// A machine value's confidence: whether it is below the project's threshold
// (the heavier underline, igt-field--doubtful) and what its tooltip says of
// it ("38% confident"), or null when it has no probability to show.
export const provConfidence = (metadata, threshold) => ({
  doubtful: isDoubtful(metadata, threshold),
  note: confidenceNote(metadata),
});

// How long the confirmed word is left alone before focus moves on, and how
// long its pulse runs. Short enough that a reviewer working at speed never
// waits, long enough to register what changed.
export const ADVANCE_BEAT_MS = 200;
export const PULSE_MS = 400;
export const PULSE_CLASS = 'igt-confirmed';

// What a marked value's tooltip says of its state. `origin` (provOrigin of
// the entity) tells a verified value's two origins apart; `contributor`
// is whether the person looking is one, whose Ctrl+Enter takes machine
// proposals only. `readOnly`: the person cannot write here (a reader, a
// History version), so the title names no key.
// `accepts`: what the keys accept. Enter accepts the one cell and the accept
// key the whole word, while on a sentence field both accept the field alone.
// A word form (`ACCEPTS_FORM`) is no cell, so only the accept key takes it.
// It is a kind the message selects on, never words put into it.
const ACCEPTS_WORD = 'word';
export const ACCEPTS_FIELD = 'field';
const ACCEPTS_FORM = 'form';
export const provTitle = (
  value,
  state,
  origin,
  contributor,
  note = null,
  readOnly = false,
  accepts = ACCEPTS_WORD,
) => {
  const key = keys.words('analyze.accept');
  if (state === PROV_STATES.MACHINE) {
    if (readOnly) {
      return note
        ? t('{value}: machine-made, unverified, {note}', { value, note })
        : t('{value}: machine-made, unverified', { value });
    }
    return note
      ? t(
          '{value}: machine-made, unverified, {note}. Edit to fix, {accepts, select, field {Enter or {key} to accept it as is} other {Enter to accept it, {key} to accept the whole word}}',
          { value, note, key, accepts },
        )
      : t(
          '{value}: machine-made, unverified. Edit to fix, {accepts, select, field {Enter or {key} to accept it as is} other {Enter to accept it, {key} to accept the whole word}}',
          { value, key, accepts },
        );
  }
  if (state === PROV_STATES.CONTRIBUTED) {
    if (contributor) return t('{value}: contributed, awaiting review', { value });
    return readOnly
      ? t('{value}: contributed, unverified', { value })
      : t(
          '{value}: contributed, unverified. Edit to fix, {accepts, select, field {Enter or {key} to accept it as is} form {{key} to accept the whole word} other {Enter to accept it, {key} to accept the whole word}}',
          { value, key, accepts },
        );
  }
  return t('{value}: {origin, select, contributed {contributed} other {machine-made}}, confirmed', {
    value,
    origin: origin === PROV.CONTRIBUTED ? 'contributed' : 'machine',
  });
};

// The tooltip of a word form a tokenizer marked: as provTitle's, the
// machine's part named for what it made.
export const tokenProvTitle = (value, state, origin, contributor, readOnly = false) => {
  if (state === PROV_STATES.MACHINE) {
    return readOnly
      ? t('{value}: machine-tokenized, unverified', { value })
      : t('{value}: machine-tokenized, unverified. Edit to fix, {key} to accept the whole word', {
          value,
          key: keys.words('analyze.accept'),
        });
  }
  if (state === PROV_STATES.CONTRIBUTED) {
    // A word form is no cell, so no Enter accepts it alone.
    return provTitle(value, state, origin, contributor, null, readOnly, ACCEPTS_FORM);
  }
  return t(
    '{value}: {origin, select, contributed {contributed} other {machine-tokenized}}, confirmed',
    { value, origin: origin === PROV.CONTRIBUTED ? 'contributed' : 'machine' },
  );
};

// What a row is, as a row label's title and the row menu say it. `kind` is
// one of orthography, additionalOrthography, word, morpheme, sentence.
export const rowTitle = (name, kind, collapsed = false) =>
  collapsed
    ? t(
        '{name} ({kind, select, orthography {orthography} additionalOrthography {additional orthography} word {word} morpheme {morpheme} other {sentence}}), minimized',
        { name, kind },
      )
    : t(
        '{name} ({kind, select, orthography {orthography} additionalOrthography {additional orthography} word {word} morpheme {morpheme} other {sentence}})',
        { name, kind },
      );

// Words a template repeats in every cell, worked out once for the language
// rather than per cell: `const CHIP = onceInLanguage(() => ({ link: t('link') }))`
// at module level, `CHIP().link` in the template. Built on first use, so the
// language is known by then.
export const onceInLanguage = (build) => {
  let lng = null;
  let built;
  return () => {
    const now = language();
    if (now !== lng) {
      lng = now;
      built = build();
    }
    return built;
  };
};

// A message with lit-html parts in it (a <kbd>, an <em>), for the island,
// where tx() cannot go. Each part goes into the message as a marker, and the
// translated string is cut around the markers and the parts put back:
//   tlit({ key: html`<kbd>↵</kbd>` }, (m) => t('{key} to accept one', m))
// The message is the caller's own t() call, so it reads as one. Plain values
// go in beside the markers: (m) => t('…', { ...m, n }).
const MARK = String.fromCharCode(1);
export const tlit = (parts, message) => {
  const marks = {};
  for (const name of Object.keys(parts)) marks[name] = `${MARK}${name}${MARK}`;
  return message(marks)
    .split(MARK)
    .map((piece, i) => (i % 2 ? parts[piece] : piece));
};

// The CSS classes of the marked material this writer reviews (see
// IgtDocument.reviewable): the review sweep's stops and the confirm/discard
// gestures' targets. A verifier reviews machine and contributed material,
// a contributor machine material only.
export const reviewStates = (contributor) =>
  contributor ? [PROV_STATES.MACHINE] : [PROV_STATES.MACHINE, PROV_STATES.CONTRIBUTED];
export const reviewSelector = (bases, contributor) =>
  bases
    .flatMap((b) =>
      reviewStates(contributor).map((s) => (typeof b === 'function' ? b(s) : `${b}--${s}`)),
    )
    .join(', ');
