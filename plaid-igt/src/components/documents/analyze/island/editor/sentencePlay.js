import { html, nothing } from 'lit-html';
import { sentenceSegment, sentenceStretch } from '@/domain/sentencePlayback.js';
import { createStretchPlayer } from '@/components/documents/media/stretchPlayer.js';
import { humanizeError, notifyError } from '@/utils/feedback';
import { SENTENCE_ACTION } from '@ui/components/shared/sentenceActions.js';
import { settledId } from '@ui/domain/pendingIds.js';
import { APP_ROUTES } from '@/appRoutes';
import { t } from '@ui/lib/i18n.js';

// A sentence's play button, under its number: the stretch of the recording
// its segments cover (domain/sentencePlayback.js), played once. Pressed while
// it plays, it stops. Another sentence's stops the one playing. It writes
// nothing, so a reader has it too. The recording is not read until the first
// press (media/stretchPlayer.js).
//
// A plain button like the comment badge beside it: the grid's keys move only
// between cells (.igt-field), so the button is never one of their stops.
// lucide's AudioLines, for the sentence's words on its sound.
const ALIGN_ICON = html`<svg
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
  <path d="M2 10v3M6 6v11M10 3v18M14 8v7M18 5v13M22 10v3" />
</svg>`;

export const sentencePlay = {
  // Open in Align, among the tools of a sentence that plays something: a link
  // to the first segment it plays. A reader has it too. The Align view shows
  // the document as it is now, so a past state has none.
  _alignControl(sentence, index) {
    if (this.doc.asOf) return nothing;
    const segment = sentenceSegment(
      sentence,
      this.doc.alignmentTokens,
      !!this.doc.document?.mediaUrl,
    );
    if (!segment) return nothing;
    const projectId = this.doc.project?.id ?? this.doc._projectId;
    return html`
      <a
        class="igt-align ${SENTENCE_ACTION}"
        href=${`#${APP_ROUTES.align(projectId, this.doc.id, settledId(segment.id))}`}
        title=${t('Open sentence {n} in Align', { n: index + 1 })}
      >
        ${ALIGN_ICON} ${t('Open in Align')}
      </a>
    `;
  },

  // What the sentence plays, or null for no button.
  _sentenceStretch(sentence) {
    return sentenceStretch(sentence, this.doc.alignmentTokens, !!this.doc.document?.mediaUrl);
  },

  // The segments' offsets and times and the recording, as one value for the
  // render's world (redraw.js): a change to any of them can add, take away or
  // change a sentence's button.
  _playDigest() {
    const segments = this.doc.alignmentTokens;
    if (this._playDigestOf !== segments) {
      this._playDigestOf = segments;
      this._playDigestText = (segments || [])
        .map((s) => `${s.begin},${s.end},${s.metadata?.timeBegin},${s.metadata?.timeEnd}`)
        .join(';');
    }
    return `${this.doc.document?.mediaUrl ?? ''}\u0000${this._playDigestText}`;
  },

  _player() {
    this._stretchPlayer ??= createStretchPlayer({
      getLink: () => this.doc.client.documents.mediaLink(this.doc.document.id),
      // Only the sentence that stops and the one that starts are drawn again.
      onChange: (id, was) => {
        this._playingSentence = id;
        this._render(true, [was, id].filter(Boolean));
      },
      onWaiting: (id) => {
        const was = this._waitingSentence;
        this._waitingSentence = id;
        this._render(true, [was, id].filter(Boolean));
      },
      onError: (error) => {
        notifyError(humanizeError(error, t('The recording could not be played.')));
      },
    });
    return this._stretchPlayer;
  },

  _toggleSentencePlay(sentence) {
    const player = this._player();
    if (player.playing === sentence.id) {
      player.stop();
      return;
    }
    const stretch = this._sentenceStretch(sentence);
    if (!stretch) return;
    player.play(sentence.id, stretch, this.doc.document.mediaUrl);
  },

  _stopSentencePlay() {
    this._stretchPlayer?.destroy();
    this._stretchPlayer = null;
    this._playingSentence = null;
    this._waitingSentence = null;
  },

  _playControl(sentence) {
    if (!this._sentenceStretch(sentence)) return nothing;
    const on = this._playingSentence === sentence.id;
    const waiting = on && this._waitingSentence === sentence.id;
    const label = on ? t('Stop') : t('Play sentence');
    return html`
      <button
        type="button"
        class=${on ? 'igt-play is-playing' : 'igt-play'}
        title=${waiting ? t('Loading media…') : label}
        aria-label=${label}
        aria-busy=${waiting ? 'true' : nothing}
        @click=${(e) => {
          e.stopPropagation();
          this._toggleSentencePlay(sentence);
        }}
      >
        ${on
          ? html`<svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
              <rect x="1.5" y="1.5" width="7" height="7" rx="1" fill="currentColor" />
            </svg>`
          : html`<svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
              <path d="M2.5 1.2 L8.8 5 L2.5 8.8 Z" fill="currentColor" />
            </svg>`}
      </button>
    `;
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
