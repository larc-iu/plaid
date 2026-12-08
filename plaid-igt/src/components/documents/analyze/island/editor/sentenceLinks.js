import { html, nothing } from 'lit-html';
import { SENTENCE_ACTION } from '@ui/components/shared/sentenceActions.js';
import { APP_ROUTES } from '@/appRoutes';
import { t } from '@ui/lib/i18n.js';

// Links between two sentences of the document (domain/sentenceLinks.js): the
// Link action among a sentence's tools, and a row of chips under the
// sentence, one per link it is in. A chip states the link and is a real link
// to the other sentence. Choosing the sentence and the label, and changing or
// removing a link, happen in the page's React popover (SentenceLinkPopover),
// which the island asks for through `onSentenceLink`.
export const sentenceLinks = {
  // Each sentence's number as the grid shows it, by id.
  _sentenceNumbers() {
    const sentences = this.doc.sentences || [];
    if (this._numbersOf !== sentences) {
      this._numbersOf = sentences;
      this._numbers = new Map(sentences.map((s, i) => [s.id, i + 1]));
    }
    return this._numbers;
  },

  // What every sentence's link row reads, for redraw.js: each link with the
  // numbers its sentences have now, so a split or merge elsewhere that moves
  // a number draws the chips again.
  _linksDigest() {
    const links = this.doc.sentenceLinks || [];
    const numbers = this._sentenceNumbers();
    if (this._linksDigestOf !== links || this._linksNumbersOf !== numbers) {
      this._linksDigestOf = links;
      this._linksNumbersOf = numbers;
      this._linksDigestText = links
        .map((l) => [l.id, numbers.get(l.source), numbers.get(l.target), l.label].join('\u0000'))
        .join('\u0001');
    }
    return this._linksDigestText;
  },

  // Whether links can be made here: a writable view of a project that has
  // the layers, and a page that can open the popover.
  _canLink() {
    const info = this.doc.layerInfo;
    return (
      !this.readOnly &&
      !!info?.sentenceLinks?.id &&
      !!info?.sentenceLinkEnds?.id &&
      !!this.onSentenceLink
    );
  },

  // The address of sentence `sentenceId` in this view: the URL as it stands
  // with the sentence to focus on, so a past state or a page stays as it is.
  _sentenceHref(sentenceId) {
    const projectId = this.doc?.project?.id ?? this.doc?._projectId;
    const docPath = APP_ROUTES.document(projectId, this.doc.id);
    const m = /^#([^?]*)(?:\?(.*))?$/.exec(window.location.hash || '');
    if (!m || m[1] !== docPath) {
      return `#${APP_ROUTES.sentence(projectId, this.doc.id, sentenceId)}`;
    }
    const params = new URLSearchParams(m[2] || '');
    params.set('focusSentence', sentenceId);
    params.delete('focusWord');
    return `#${m[1]}?${params}`;
  },

  // A plain click on a chip whose address is the one the page is at already
  // (the same chip twice) changes nothing the router hears: put the sentence
  // in view here. Any other click is the link's.
  _onLinkChipClick(e, sentenceId) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (e.currentTarget.getAttribute('href') !== window.location.hash) return;
    e.preventDefault();
    this.focusSentence({ documentId: this.doc.id, focus: sentenceId });
  },

  _openSentenceLink(e, request) {
    e.stopPropagation();
    this.onSentenceLink?.({ ...request, anchor: e.currentTarget });
  },

  // The Link action, among the sentence's tools.
  _linkControl(sentence, index) {
    if (!this._canLink() || (this.doc.sentences || []).length < 2) return nothing;
    return html`
      <button
        type="button"
        class="igt-slink-add ${SENTENCE_ACTION}"
        title=${t('Link sentence {n} to another sentence', { n: index + 1 })}
        @click=${(e) => this._openSentenceLink(e, { mode: 'create', sentenceId: sentence.id })}
      >
        ${t('Link')}
      </button>
    `;
  },

  // The links a sentence is in, as chips under it: on the linked sentence the
  // label and the other's number ("ungrammatical form of 9"), on the sentence
  // it links to the other's number and the label ("12 is ungrammatical form
  // of this"). Nothing when it is in none.
  _sentenceLinkRow(sentence, index) {
    const mine = (this.doc.sentenceLinks || []).filter(
      (l) => l.source === sentence.id || l.target === sentence.id,
    );
    if (!mine.length) return nothing;
    const numbers = this._sentenceNumbers();
    const editable = this._canLink();
    return html`
      <div class="igt-sentence-links">
        <span class="igt-sentence-links__label">${t('Links')}</span>
        <span class="igt-sentence-links__chips">
          ${mine.map((l) => {
            const out = l.source === sentence.id;
            const other = out ? l.target : l.source;
            const n = numbers.get(other);
            const text = out
              ? t('{label} {n}', { label: l.label, n })
              : t('{n} is {label} this', { n, label: l.label });
            return html`<span
              class="igt-slink ${out ? 'igt-slink--out' : 'igt-slink--in'}"
              data-link-id=${l.id}
            >
              <a
                class="igt-slink__go"
                href=${this._sentenceHref(other)}
                dir="auto"
                title=${t('Go to sentence {n}', { n })}
                @click=${(e) => this._onLinkChipClick(e, other)}
                >${text}</a
              >${editable
                ? html`<button
                    type="button"
                    class="igt-slink__edit"
                    aria-label=${t('Change the link between sentences {a} and {b}', {
                      a: index + 1,
                      b: n,
                    })}
                    title=${t('Change or remove')}
                    @click=${(e) =>
                      this._openSentenceLink(e, {
                        mode: 'edit',
                        sentenceId: sentence.id,
                        linkId: l.id,
                      })}
                  >
                    ▾
                  </button>`
                : nothing}
            </span>`;
          })}
        </span>
      </div>
    `;
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
