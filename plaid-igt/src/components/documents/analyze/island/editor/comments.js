import { html, nothing } from 'lit-html';
import { withReturnedDraft } from '@ui/domain/CommentStore';
import { setUnsavedDraft } from '@ui/hooks/useUnsavedDraft.js';
import { commentThread } from '@/components/documents/comments/island/CommentThread.js';
import { buildAnchorIndex, describeAnchor, anchorCaption } from '@/domain/commentAnchors';
import { isVirtualMorphemeId } from '@/domain/virtualMorpheme';
import { notifyWarning } from '@/utils/feedback';
import { t } from '@ui/lib/i18n.js';

// How long after a refused post its anchor is watched for going (the
// document read again after the refusal), so the typed text can follow it.
const RESCUE_WATCH_MS = 30_000;

// Comment badges on cells and the comment popover they open.
export const comments = {
  //
  // The island draws a badge and opens a popover; the thread itself is the
  // shared `commentThread` view, the same one the lexicon's entry panel mounts.
  // Comment state lives in the CommentStore, not here — this owns only which
  // comment is being edited and what is typed, as every other host does.

  /**
   * @param inline  place the badge in the flow instead of tangent to the right
   *   edge of its positioned ancestor. A sentence field's row has no such
   *   ancestor around the VALUE — the row itself is the containing block — so
   *   an absolute badge there flew to the far end of a full-width row, nowhere
   *   near the field it belongs to.
   * @param label  what the badge is on, a translated name ("sentence 3"),
   *   which its title and its popover's heading show.
   */
  _commentBadge(entityType, entityId, label, { inline = false } = {}) {
    const store = this.comments;
    // An unanalyzed word's morpheme is not stored, so nothing can be anchored
    // to it. The word's own badge sits beside it over the same text.
    if (!store || !entityId || isVirtualMorphemeId(entityId)) return nothing;
    const n = store.countFor(entityId);
    // Nothing to show and nothing to add: a reader (or a past-state view) sees
    // counts but is never offered a control they cannot use.
    if (!n && !this.canComment) return nothing;
    const open = this._popover?.variant === 'comment' && this._popover.entityId === entityId;
    const title = n
      ? t('{n, plural, one {# comment} other {# comments}} on {label}', { n, label })
      : t('Comment on {label}', { label });
    return html`
      <button
        type="button"
        class=${`igt-cmt-badge${n ? '' : ' igt-cmt-badge--add'}${open ? ' is-open' : ''}${
          inline ? ' igt-cmt-badge--inline' : ''
        }`}
        data-pop-opener=${`comment:${entityId}`}
        title=${title}
        aria-label=${title}
        @click=${(e) => {
          e.stopPropagation();
          if (open) this._closePopover(false, { only: true });
          else this._openCommentPopover(entityType, entityId, e.currentTarget);
        }}
      >
        ${n || '+'}
      </button>
      ${open ? this._commentPopover(entityType, entityId, label) : nothing}
    `;
  },

  // The comment counts a sentence's badges show, as one string: its own,
  // its words' and morphemes', and those of every value in it.
  _commentCounts(sentence) {
    const store = this.comments;
    if (!store) return '';
    const counts = [];
    const add = (id) => counts.push(id ? store.countFor(id) : 0);
    const addSpans = (annotations) => {
      for (const span of Object.values(annotations || {})) add(span?.id);
    };
    add(sentence.id);
    addSpans(sentence.annotations);
    for (const tok of sentence.tokens || []) {
      add(tok.id);
      addSpans(tok.annotations);
      for (const m of tok.morphemes || []) {
        add(m.id);
        addSpans(m.annotations);
      }
    }
    return counts.join(',');
  },

  // The comment store changed: what is posted, edited or deleted here, and
  // what arrives from someone else. A comment is not the document's data, so
  // only the sentences whose badge counts changed are drawn again, with the
  // open comment popover's (its thread), among the sentences on the page.
  // Nothing changed there, nothing drawn.
  _renderComments() {
    const ids = [];
    const size = this.constructor.PAGE_SIZE;
    const start = this._page * size;
    for (const s of (this.doc.sentences || []).slice(start, start + size)) {
      const was = this._drawnWith?.get(s.id);
      if (was && this._commentCounts(was.sentence) !== was.comments) ids.push(s.id);
    }
    // A thread open in a comment popover is drawn again whatever the counts
    // say: an edit changes no count. Another popover reads no comment.
    const thread = this._popover?.variant === 'comment';
    if (thread || this._popoverLeft?.length) this._renderPopover(ids);
    else if (ids.length) this._render(true, ids);
  },

  // The caption a comment is posted with: the same words the Comments tab
  // heads its thread with, so an outdated comment later reads the way its
  // heading did. The index is memoized on dataVersion, as the tab's is.
  _commentCaption(entityType, entityId) {
    const version = this.doc?.dataVersion ?? 0;
    if (this._cmtAnchorVersion !== version) {
      this._cmtAnchorIndex = buildAnchorIndex(this.doc);
      this._cmtAnchorVersion = version;
    }
    return anchorCaption(describeAnchor(this._cmtAnchorIndex, entityType, entityId));
  },

  _openCommentPopover(entityType, entityId, anchorEl) {
    this._closePopover(false, { only: true });
    // Live updates for as long as a thread is on screen — see
    // CommentStore.watchLive for why this is not held for the whole session.
    this._releaseCommentLive = this.comments?.watchLive?.() ?? null;
    this._popover = {
      tokenId: entityId,
      kind: entityType,
      variant: 'comment',
      entityType,
      entityId,
    };
    this._popoverReturnId = `comment:${entityId}`;
    this._popoverSentence = this._sentenceOf(anchorEl);
    // An edit in progress is kept for its comment, and this thread opens on
    // the one kept for it, if any.
    this._cmtStashEdit();
    const resumed = (this.comments?.threadFor(entityId) ?? []).find((c) =>
      this._cmtEdits?.has(c.id),
    );
    this._cmtResumeEdit(resumed ?? null);
    this._cmtSyncUnsaved();
    this._popoverPos = this._computePopoverPos(anchorEl, 300, this._popWidth('comment'));
    this._renderPopover();
    // Into the box to type in, or onto Close for someone who can only read:
    // the badge that opened it is behind the popover, and focus left on the
    // page made a comment start with a click.
    const pop = this.container.querySelector('.igt-cmt-pop');
    (
      pop?.querySelector('textarea.igt-cmt__input') ?? pop?.querySelector('.igt-cmt-pop__close')
    )?.focus();
    // The thread's real height is rarely the 300px estimate above.
    this._fitPopover();
  },

  // What is typed into a comment being edited, by comment, kept when the
  // popover closes or another edit starts, so the edit opens again on it.
  _cmtStashEdit() {
    const id = this._cmtEditingId;
    if (id) {
      (this._cmtEdits ||= new Map()).set(id, {
        draft: this._cmtEditDraft,
        original: this._cmtEditOriginal,
      });
    }
    this._cmtEditingId = null;
    this._cmtEditDraft = '';
  },

  // Start editing `comment`, on what was typed into it before if anything
  // was, or on its body. Null edits nothing.
  _cmtResumeEdit(comment) {
    if (!comment) {
      this._cmtEditingId = null;
      this._cmtEditDraft = '';
      return;
    }
    const kept = this._cmtEdits?.get(comment.id);
    this._cmtEdits?.delete(comment.id);
    this._cmtEditingId = comment.id;
    this._cmtEditDraft = kept?.draft ?? comment.body;
    this._cmtEditOriginal = kept?.original ?? comment.body;
  },

  // What is typed into each thread's composer, by entity, kept when the
  // popover closes so reopening it finds the text again.
  _cmtDraftFor(entityId) {
    return (this._cmtDrafts ||= new Map()).get(entityId) || '';
  },

  _cmtSetDraft(entityId, text) {
    (this._cmtDrafts ||= new Map()).set(entityId, text);
    this._cmtSyncUnsaved();
  },

  // Tell the leave question whether anything typed in a comment popover is
  // unsaved: a composer's text (open or not), an edit being typed, or a post
  // or edit still on its way. The island's own teardown unsubscribes from the
  // store, so the registration is dropped there too (wrapped once, here).
  _cmtSyncUnsaved() {
    if (this._destroyed) return;
    if (!this._cmtUnsavedHeld) {
      this._cmtUnsavedHeld = true;
      const unsubscribe = this._unsubComments;
      this._unsubComments = () => {
        unsubscribe?.();
        setUnsavedDraft(this, null);
      };
    }
    const typed = [...(this._cmtDrafts?.values() ?? [])].some((d) => d.trim());
    const changed = (draft, original) => !!draft.trim() && draft.trim() !== original;
    // A kept edit of a comment gone meanwhile has nothing left to save into.
    const live = new Set((this.comments?.all ?? []).map((c) => c.id));
    const editing =
      (this._cmtEditingId && changed(this._cmtEditDraft, this._cmtEditOriginal)) ||
      [...(this._cmtEdits?.entries() ?? [])].some(
        ([id, e]) => live.has(id) && changed(e.draft, e.original),
      );
    setUnsavedDraft(
      this,
      this._cmtSending || typed || editing ? 'The comment you have typed' : null,
      'comments you have typed',
      {
        one: t('The comment you have typed is not saved. Leaving loses it.'),
        several: (n) => t('{n} comments you have typed are not saved. Leaving loses them.', { n }),
      },
    );
  },

  // The anchors a comment on `entityId` falls back to when it is deleted, the
  // nearest first: a value's word, morpheme or sentence, then theirs. Each
  // `{ entityType, entityId }`, as their badges post.
  _cmtFallbacks(entityId) {
    const index = buildAnchorIndex(this.doc);
    const out = [];
    for (let id = index.get(entityId)?.parentId; id && index.has(id); ) {
      out.push({ entityType: 'token', entityId: id });
      id = index.get(id).parentId;
    }
    return out;
  },

  // A post refused because its anchor was deleted meanwhile (someone cleared
  // the value) keeps its text where a cell opens it again: once the document
  // read after the refusal lacks the anchor, the text moves to the nearest
  // anchor still there (`fallbacks`) and that thread opens with it in its
  // composer. Never left under an id no cell opens.
  _cmtWatchAnchor(entityId, fallbacks) {
    this._cmtUnwatch?.();
    const doc = this.doc;
    if (this._cmtRescue(entityId, fallbacks)) return;
    let seen = doc.dataVersion;
    const unsubscribe = doc.subscribe(() => {
      if (doc.dataVersion === seen) return;
      seen = doc.dataVersion;
      if (this._destroyed || this.doc !== doc || this._cmtRescue(entityId, fallbacks)) stop();
    });
    const timer = setTimeout(() => stop(), RESCUE_WATCH_MS);
    const stop = () => {
      unsubscribe();
      clearTimeout(timer);
      if (this._cmtUnwatch === stop) this._cmtUnwatch = null;
    };
    this._cmtUnwatch = stop;
  },

  // Moves the text typed for `entityId` to the nearest of `fallbacks` the
  // document holds, once it holds no `entityId`, and opens that thread unless
  // another popover is open. With none of them left, or no badge to open,
  // the text is shown in a notice that stays until closed, to copy. Answers whether the anchor is gone.
  _cmtRescue(entityId, fallbacks) {
    const index = buildAnchorIndex(this.doc);
    if (index.has(entityId)) return false;
    const draft = this._cmtDraftFor(entityId);
    if (!draft.trim()) return true;
    this._cmtDrafts.delete(entityId);
    const target = fallbacks.find((f) => index.has(f.entityId));
    if (!target) {
      this._cmtSyncUnsaved();
      notifyWarning(draft, t('Comment not posted'), { duration: Infinity });
      return true;
    }
    this._cmtSetDraft(
      target.entityId,
      withReturnedDraft(draft, this._cmtDraftFor(target.entityId)),
    );
    const free = !this._popover || this._popover.entityId === entityId;
    if (free) this._closePopover();
    this._render(true);
    const opener = free && this._openerEl(`comment:${target.entityId}`);
    if (opener) this._openCommentPopover(target.entityType, target.entityId, opener);
    else notifyWarning(draft, t('Comment not posted'), { duration: Infinity });
    return true;
  },

  _commentPopover(entityType, entityId, label) {
    const pos = this._popoverPos;
    const posStyle = pos
      ? `position:fixed;left:${pos.left}px;top:${pos.top}px;transform:none;margin-top:0;`
      : '';
    const store = this.comments;
    return html`
      <div
        class="igt-cmt-pop"
        dir="ltr"
        data-igt-pop
        style=${posStyle}
        role="dialog"
        aria-label=${t('Comments on {label}', { label })}
        @click=${(e) => e.stopPropagation()}
        @keydown=${(e) => {
          // Escape closes the popover, not the cell edit behind it.
          if (e.key === 'Escape') {
            e.stopPropagation();
            this._closePopover(true, { only: true });
            return;
          }
          // Every other key belongs to what is being typed. The grid's own
          // chords read anything that reached it from a cell: Shift+Right in
          // a draft started gathering a multi-word expression, and the Enter
          // meant as a newline then closed the popover and threw the draft
          // away.
          e.stopPropagation();
        }}
      >
        <header class="igt-cmt-pop__head">
          <span class="igt-cmt-pop__title">${label}</span>
          <button
            class="igt-cmt-pop__close"
            type="button"
            title=${t('Close')}
            aria-label=${t('Close comments')}
            @click=${() => this._closePopover(true, { only: true })}
          >
            ×
          </button>
        </header>
        ${commentThread({
          store,
          comments: store.threadFor(entityId),
          canWrite: this.canComment,
          canDeleteAny: this.canDeleteAnyComment,
          editingId: this._cmtEditingId,
          editDraft: this._cmtEditDraft,
          composerDraft: this._cmtDraftFor(entityId),
          on: {
            startEdit: (c) => {
              this._cmtStashEdit();
              this._cmtResumeEdit(c);
              this._renderPopover();
            },
            cancelEdit: () => {
              this._cmtEditingId = null;
              this._cmtEditDraft = '';
              this._cmtSyncUnsaved();
              this._renderPopover();
            },
            changeEdit: (v) => {
              this._cmtEditDraft = v;
              this._cmtSyncUnsaved();
            },
            saveEdit: async () => {
              const id = this._cmtEditingId;
              const draft = this._cmtEditDraft;
              if (!id || !draft.trim()) return;
              // Closed at once, since the body shows the edit. A refused edit
              // opens it again on what was typed, while this thread is still
              // the one open and no other edit has started.
              this._cmtEditingId = null;
              this._cmtEditDraft = '';
              this._cmtSending = (this._cmtSending || 0) + 1;
              this._cmtSyncUnsaved();
              this._renderPopover();
              const ok = await store.edit(id, draft);
              this._cmtSending -= 1;
              const here =
                this._popover?.variant === 'comment' && this._popover.entityId === entityId;
              if (!ok && here && !this._cmtEditingId && !this._destroyed) {
                this._cmtEditingId = id;
                this._cmtEditDraft = draft;
                this._renderPopover();
              }
              this._cmtSyncUnsaved();
            },
            remove: async (c) => {
              if (!this.confirmDeleteComment) return;
              if (!(await this.confirmDeleteComment(c))) return;
              if (this._cmtEditingId === c.id) this._cmtEditingId = null;
              this._cmtEdits?.delete(c.id);
              await store.remove(c.id);
              this._fitPopover();
            },
            changeComposer: (v) => {
              this._cmtSetDraft(entityId, v);
            },
            // The composer empties at once, and a refused post puts the text
            // back in it, in front of anything typed since.
            submit: async () => {
              const draft = this._cmtDraftFor(entityId).trim();
              if (!draft) return;
              // Where the text goes if the anchor is deleted meanwhile, read
              // while the page still holds it.
              const fallbacks = this._cmtFallbacks(entityId);
              this._cmtSending = (this._cmtSending || 0) + 1;
              this._cmtSetDraft(entityId, '');
              this._renderPopover();
              const created = await store.post(
                entityType,
                entityId,
                draft,
                this._commentCaption(entityType, entityId),
              );
              this._cmtSending -= 1;
              if (!created && !this._destroyed) {
                this._cmtSetDraft(entityId, withReturnedDraft(draft, this._cmtDraftFor(entityId)));
                this._renderPopover();
                this._cmtWatchAnchor(entityId, fallbacks);
              }
              this._cmtSyncUnsaved();
              // A new row makes the popover taller; keep it anchored.
              this._fitPopover();
            },
          },
        })}
      </div>
    `;
  },
};

// See the note at the end of IgtEditor.js: an island's live instance keeps
// its old prototype, so a change here forces a full reload.
if (import.meta.hot) {
  import.meta.hot.accept(() => import.meta.hot.invalidate());
}
