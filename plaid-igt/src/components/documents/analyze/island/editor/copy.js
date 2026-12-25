import { html, nothing } from 'lit-html';
import { SENTENCE_ACTION } from '@ui/components/shared/sentenceActions.js';
import { notifyError } from '@/utils/feedback';
import { APP_ROUTES } from '@/appRoutes';
import { COPY_FORMATS, COPY_FORMAT_STORAGE_KEY, formatSentence } from '@/domain/igtExport';
import { t } from '@ui/lib/i18n.js';

// Copy as IGT: the format menu, the clipboard write, and a sentence's link.
export const copy = {
  // Non-mutating, so it works in read-only/historical views too. The main
  // button copies in the user's favorite format (persisted in localStorage);
  // the caret opens a format menu, and picking a format copies AND becomes
  // the new favorite.
  // Storage that cannot be read (blocked site data) gives the default, and
  // one that refuses the write leaves the favorite as it was.
  _favoriteCopyFormat() {
    let stored = null;
    try {
      stored = localStorage.getItem(COPY_FORMAT_STORAGE_KEY);
    } catch {
      /* storage unavailable */
    }
    return COPY_FORMATS.some((f) => f.id === stored) ? stored : 'plain';
  },

  // The caret that opened the format menu, when focus is inside the menu:
  // closing it takes away the row the focus is on, and focus would fall to the
  // page. Read BEFORE the render that removes it, as the popover's does.
  _copyMenuAnchor() {
    const menu = this.container.querySelector('.igt-copy__menu');
    return menu?.contains(document.activeElement)
      ? (menu.closest('.igt-copy')?.querySelector('.igt-copy__caret') ?? null)
      : null;
  },

  _closeCopyMenu() {
    if (this._copyMenu == null) return;
    const back = this._copyMenuAnchor();
    this._copyMenu = null;
    this._render(true);
    if (back?.isConnected) back.focus();
  },

  async _copySentence(sentence, ctx, format) {
    // Picking a format closes the menu too, so it hands focus back the same way.
    const caret = this._copyMenuAnchor();
    const fields = {
      morphFields: ctx.morphFields,
      wordFields: ctx.wordFields,
      sentFields: ctx.sentFields,
      translationFields: ctx.translationFields,
      // Hidden morphemes copy as they show: the word as written, unsegmented.
      ...(ctx.hasMorphemes ? {} : { wordLine: 'surface' }),
    };
    const text = formatSentence(sentence, fields, format);
    const written = await this._writeClipboard(text);
    // The clipboard can answer late: focus that went on to a cell meanwhile
    // stays there.
    const at = document.activeElement;
    const back = !at || at === document.body || this._copyMenuAnchor() ? caret : null;
    this._copyMenu = null;
    if (!written) {
      this._render(true);
      if (back?.isConnected) back.focus();
      return;
    }
    this._copiedFlash = sentence.id;
    clearTimeout(this._copiedTimer);
    this._copiedTimer = setTimeout(() => {
      this._copiedFlash = null;
      this._render(true);
    }, 1400);
    this._render(true);
    if (back?.isConnected) back.focus();
  },

  /**
   * Write to the clipboard, and say whether it landed: both routes can fail
   * (a refused permission, an insecure context where execCommand is disabled
   * too), and the ✓ that follows this is a lie when they do.
   */
  async _writeClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Clipboard API unavailable (insecure context): textarea fallback.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok;
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      } finally {
        ta.remove();
      }
      if (!ok) notifyError(t('Clipboard access was refused.'), t('Failed to copy'));
      return ok;
    }
  },

  // A shareable deep link to one sentence: the Analyze tab of this document,
  // focused on this sentence (DocumentDetail reads ?focusSentence= and the
  // island scrolls to it and flashes it — see _consumeFocusRequest).
  //
  // Built off location.origin + pathname, NOT a hard-coded root: in the packaged
  // jar the app is served under /igt/, and the routes live in the hash. Same
  // reason PlaidClient.inviteUrl takes the app URL from the caller.
  _sentenceLink(sentence) {
    const { origin, pathname } = window.location;
    const base = `${origin}${pathname}`.replace(/\/$/, '');
    const projectId = this.doc?.project?.id ?? this.doc?._projectId;
    return `${base}/#${APP_ROUTES.sentence(projectId, this.doc.id, sentence.id)}`;
  },

  async _copySentenceLink(sentence) {
    if (!(await this._writeClipboard(this._sentenceLink(sentence)))) return;
    this._linkFlash = sentence.id;
    clearTimeout(this._linkTimer);
    this._linkTimer = setTimeout(() => {
      this._linkFlash = null;
      this._render(true);
    }, 1400);
    this._render(true);
  },

  _copyControl(sentence, ctx) {
    const fav = this._favoriteCopyFormat();
    // The formats' names are their own table's (domain/igtExport.js), shown
    // through t() as a table of labels is.
    const label = (f) => t(f.label);
    const favFormat = COPY_FORMATS.find((f) => f.id === fav);
    const favLabel = favFormat ? label(favFormat) : fav;
    const linkLabel = t('Copy a link to this sentence');
    const open = this._copyMenu === sentence.id;
    const copied = this._copiedFlash === sentence.id;
    const linked = this._linkFlash === sentence.id;
    return html`
      <div class="igt-copy" @click=${(e) => e.stopPropagation()}>
        <button
          type="button"
          class="igt-copy__link ${SENTENCE_ACTION} ${linked ? 'is-copied' : ''}"
          title=${linkLabel}
          aria-label=${linkLabel}
          @click=${() => this._copySentenceLink(sentence)}
        >
          ${linked
            ? html`<span class="igt-copy__linkok" aria-hidden="true">✓</span>`
            : html`<svg
                viewBox="0 0 24 24"
                width="13"
                height="13"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                aria-hidden="true"
              >
                <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.5 1.5" />
                <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.5-1.5" />
              </svg>`}
        </button>
        <button
          type="button"
          class="igt-copy__btn ${SENTENCE_ACTION}"
          title=${t('Copy as IGT: {format}', { format: favLabel })}
          @click=${() => this._copySentence(sentence, ctx, fav)}
        >
          <svg
            viewBox="0 0 24 24"
            width="12"
            height="12"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
            <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
          </svg>
          ${copied ? t('Copied ✓') : t('Copy')}
        </button>
        <button
          type="button"
          class="igt-copy__caret ${SENTENCE_ACTION}"
          aria-label=${t('Choose copy format')}
          aria-expanded=${open ? 'true' : 'false'}
          @click=${() => {
            this._copyMenu = open ? null : sentence.id;
            this._render(true);
          }}
        >
          ▾
        </button>
        ${open
          ? html` <div class="igt-copy__menu" role="menu">
              ${COPY_FORMATS.map(
                (f) => html`
                  <button
                    type="button"
                    class="igt-copy__item ${f.id === fav ? 'is-fav' : ''}"
                    role="menuitem"
                    @click=${() => {
                      try {
                        localStorage.setItem(COPY_FORMAT_STORAGE_KEY, f.id);
                      } catch {
                        /* storage unavailable */
                      }
                      this._copySentence(sentence, ctx, f.id);
                    }}
                  >
                    <span>${label(f)}</span>
                    ${f.id === fav ? html`<span class="igt-copy__fav">★</span>` : nothing}
                  </button>
                `,
              )}
              <div class="igt-copy__hint">${t('picking a format makes it the default')}</div>
            </div>`
          : nothing}
      </div>
    `;
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
