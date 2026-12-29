import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { APP_ROUTES } from '../../appRoutes.js';
import { Button } from '@ui/components/ui/button';
import { Textarea } from '@ui/components/ui/textarea';
import { cpSlice } from '@larc-iu/plaid-client';
import { useEditLog } from '@ui/hooks/useEditLog.js';
import { removedStretches } from '@ui/lib/editLog.js';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { t, tc, listOf, locale } from '@ui/lib/i18n.js';
import { lossPhrase } from '@ui/domain/annotationLoss.js';
import { containsToken } from '../../utils/udLayerUtils.js';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { DELETE_BUTTON_CLASS } from '@ui/lib/destructive.js';
import { canEditProject, canManageProject, readOnlyReason } from '@ui/domain/permissions.js';
import { NotSetUpNotice } from '@ui/components/shared/NotSetUpNotice.jsx';
import { setupHref } from '../projects/setup.jsx';
import { TokenVisualizer } from './TokenVisualizer.jsx';
import { useDocumentEditor } from '@ui/hooks/useDocumentEditor.js';
import { ParseDialog } from './services/ParseDialog.jsx';
import { TokenizeDialog } from './services/TokenizeDialog.jsx';
import { useDocumentTitle } from '@ui/hooks/useDocumentTitle.js';
import { useUnsavedDraft } from '@ui/hooks/useUnsavedDraft.js';
import { sentenceNumberOf } from './hooks/useSentenceDeepLink.js';
import { notifyError } from '../../utils/feedback.jsx';

// "a", "a and b", "a, b and c", leaving out the empty ones.
const listed = (parts) => listOf(parts.filter(Boolean));

// The sentences, tokens and words a deletion takes, each a counted clause.
const tokensLost = (loss) =>
  listed([
    loss.sentences > 0 &&
      t('{n, plural, one {# sentence} other {# sentences}}', { n: loss.sentences }),
    loss.tokens > 0 && t('{n, plural, one {# token} other {# tokens}}', { n: loss.tokens }),
    loss.words > 0 && t('{n, plural, one {# word} other {# words}}', { n: loss.words }),
  ]);

// "Deletes 2 tokens, with 3 annotations."
const deletesWith = (what, on) =>
  on ? t('Deletes {what}, with {on}.', { what, on }) : t('Deletes {what}.', { what });

export const TextEditor = () => {
  // Project, document, the breadcrumbs/tab strip and the version-counter
  // subscription all come from DocumentEditorShell, which guarantees both the
  // project and the document are loaded before this renders.
  const { projectId, documentId, doc, project, services, writeLockHeld } = useDocumentEditor();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const sentParam = searchParams.get('sent');
  const [flashSentId, setFlashSentId] = useState(null);
  const scrolledForRef = useRef(null);
  const [lastSaved, setLastSaved] = useState(null);
  const { user } = useAuth();
  const confirm = useConfirm();
  // The box grows with the text rather than scrolling, the way it did before:
  // a treebank's source text is read as a whole, and an inner scrollbar inside
  // a page that also scrolls is two places to lose your position.
  const textareaRef = useRef(null);

  // Alt+click a token: hand over to Annotate at that sentence, using the same
  // `?sent=` the Search results already land on.
  const openInAnnotate = (sentenceTokenId) =>
    navigate(APP_ROUTES.sentence(projectId, documentId, sentenceTokenId));

  // The other direction: arriving from Annotate with `?sent=`, scroll that
  // sentence's block into view and flash it. Once per id, so a later render
  // does not yank the page back to it.
  //
  // The block is not there on the first pass: this tab loads the text into
  // local state before the visualizer can group anything into sentences, and
  // that is not a change any dependency here can watch. So wait for it, on a
  // bounded loop, and give up quietly if the document has no tokens at all.
  useEffect(() => {
    if (!sentParam || scrolledForRef.current === sentParam) return;
    let frame = null;
    let flashTimer = null;
    const deadline = Date.now() + 3000;
    const attempt = () => {
      frame = null;
      // An id, else a sentence number counted from 1.
      const blocks = [...document.querySelectorAll('[data-sentence-block]')];
      const number = sentenceNumberOf(sentParam);
      const el =
        blocks.find((b) => b.getAttribute('data-sentence-block') === String(sentParam)) ||
        (number != null ? blocks[number - 1] : null);
      if (el) {
        scrolledForRef.current = sentParam;
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const id = el.getAttribute('data-sentence-block');
        setFlashSentId(id);
        flashTimer = setTimeout(() => setFlashSentId(null), 2000);
        // The caret goes to where that sentence begins in the text box, so
        // Edit text lands where the editing is. Not into text typed and not
        // saved, whose offsets are not the tokens'.
        const box = textareaRef.current;
        const sentence = (doc?.layerInfo?.sentenceTokenLayer?.tokens || []).find(
          (tok) => String(tok.id) === id,
        );
        if (box && !box.readOnly && sentence && box.value === doc?.body) {
          const at = cpSlice(box.value, 0, sentence.begin).length;
          box.focus({ preventScroll: true });
          box.setSelectionRange(at, at);
        }
        return;
      }
      if (Date.now() > deadline) return;
      frame = requestAnimationFrame(attempt);
    };
    attempt();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      // A cleanup before the outline faded (StrictMode's second run on mount)
      // leaves the id unanswered, so the next run outlines it again with a
      // timer of its own. Kept answered, the outline would stay for good.
      if (flashTimer) {
        clearTimeout(flashTimer);
        scrolledForRef.current = null;
      }
    };
  }, [sentParam, doc]);

  useDocumentTitle(t('Text Editor'), doc?.name, project?.name);

  const serverText = doc.layerInfo.textLayer?.text?.body || '';
  const serverDigest = doc.layerInfo.textLayer?.text?.digest ?? null;

  // What was typed in the box, as edits over the stored body they were typed
  // on (plaid-ui lib/editLog.js). The box shows the body the log makes, and
  // its base is what a save sends the edits against (ConlluDocument.saveText).
  const editLog = useEditLog();
  const { log } = editLog;
  const textContent = log.body;
  // The box's text as it is stored, where every `\r` the stored body holds
  // is kept (the box shows `\r\n` as `\n`). Token offsets and the measure of
  // what is unsaved are in this form.
  const rawText = log.raw;
  // What a save on its way has sent, split off the log (`send`). The edits
  // typed meanwhile are logged over the body it makes.
  const [sending, setSending] = useState(null);

  // Mirror the server's text into the textarea whenever it changes underneath
  // us: the initial load, a save's answer, or a service that rewrote the
  // body. Keyed on the body itself rather than on the doc instance, so the
  // many emits from ordinary token edits don't stomp on what the user is
  // typing. A draft is kept across a new body: its edits are moved onto it,
  // and when they touch a passage the new body changed too, the box and its
  // base stay as they were. While a save is on its way the save settles the
  // log itself (handleSaveText). Done while rendering, so the box and the
  // tokens change in one render.
  const [mirrored, setMirrored] = useState({ documentId: null, body: null });
  if (mirrored.documentId !== documentId || (serverText && mirrored.body !== serverText)) {
    setMirrored({ documentId, body: serverText });
    const sameDocument = mirrored.documentId === documentId;
    if (!sameDocument || !sending) {
      if (sameDocument && log.raw !== log.base) editLog.rebase(serverText, serverDigest);
      else editLog.reset(serverText, serverDigest);
    }
  }

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [textContent]);

  // --- thin wrappers around doc methods, kept for the bits that need to
  // poke TextEditor-local state (originalTokenizedText, lastSaved, etc.). ---

  // A throw anywhere in a save is reported and leaves the draft as it was,
  // so Save works again (rather than a button that does nothing).
  const handleSaveText = async () => {
    const at = { sent: null, settled: false };
    try {
      await saveText(at);
    } catch (err) {
      if (at.sent && !at.settled) editLog.unsend(at.sent);
      setSending(null);
      notifyError(err, t('Failed to save text'));
    }
  };

  const saveText = async (at) => {
    if (!doc) return;
    if (!textContent.trim() || doc.isSaving) return;
    // A save that deletes tokens, or a sentence with fields, asks first,
    // naming what goes with them on this editor's layers (R44, R45), and so
    // does one that joins tokens with anything on them that one token cannot
    // keep. One that only adds text or cuts a token down asks nothing.
    const words = (doc.layerInfo.wordTokenLayer?.tokens || []).map((tok) => [tok.begin, tok.end]);
    const removed = removedStretches(editLog.log.base, editLog.gaps(), words);
    const loss =
      removed.length > 0
        ? doc.textDeleteLoss(removed, doc.tokensJoinedBySave(editLog.log.base, editLog.gaps()))
        : null;
    const onThem = loss && loss.annotations + loss.relations + loss.links > 0;
    if (loss?.tokens > 0 || loss?.sentenceFields > 0 || onThem) {
      const what = tokensLost(loss);
      const on = listed([
        loss.annotations > 0 &&
          t('{n, plural, one {# annotation} other {# annotations}}', { n: loss.annotations }),
        loss.relations > 0 &&
          t('{n, plural, one {# relation} other {# relations}}', { n: loss.relations }),
        loss.links > 0 && lossPhrase({ links: loss.links }),
        loss.sentenceFields > 0 &&
          t('{n, plural, one {# sentence field} other {# sentence fields}}', {
            n: loss.sentenceFields,
          }),
      ]);
      const deletes = what ? deletesWith(what, on) : t('Deletes {what}.', { what: on });
      const ok = await confirm({
        title: t('Save text?'),
        description: loss.joined
          ? `${t('Joins {n} tokens.', { n: loss.joined })} ${deletes}`
          : deletes,
        confirmLabel: t('Save'),
        destructive: true,
      });
      if (!ok) return;
    }
    const sent = editLog.send();
    at.sent = sent;
    setSending(sent);
    let stored = null;
    const ok = await doc.saveText(sent, {
      onStored: (body, digest) => {
        stored = { body, digest };
      },
    });
    at.settled = true;
    setSending(null);
    const text = doc.layerInfo.textLayer?.text;
    const read = text?.body ?? '';
    if (!ok || stored == null) {
      // Not saved: the sent edits go back in the box's log, in front of what
      // was typed since, and onto the stored body if it has moved on.
      const back = editLog.unsend(sent);
      if (read && read !== back.base) editLog.rebase(read, text?.digest ?? null);
      return;
    }
    setLastSaved(new Date());
    // What was stored can hold another user's changes merged in. Text typed
    // while the save was on its way is kept, on top of it.
    const now = text?.body === stored.body ? text : stored;
    editLog.rebase(now.body, now.digest ?? null);
  };

  // The box's text and its base go back to what is stored.
  const handleDiscard = () => {
    editLog.reset(serverText, serverDigest);
    setLastSaved(null);
  };

  const handleTextChange = (e) => {
    editLog.onChange(e);
    if (lastSaved) setLastSaved(null);
  };

  // The question names what goes on every layer of the text, whoever made it.
  const handleClearTokens = async () => {
    if (!doc) return;
    const loss = doc.clearLoss();
    const what = tokensLost(loss);
    const on = lossPhrase(loss);
    const ok = await confirm({
      title: t('Clear all tokens?'),
      description: what ? deletesWith(what, on) : undefined,
      confirmLabel: t('Clear'),
      destructive: true,
    });
    if (!ok) return;
    await doc.clearTokens();
  };

  const handleWordCreate = async (begin, end) => {
    if (!doc) return;
    // The offsets are the box's, so they name other letters of the stored text.
    if (isTextDirty) {
      doc.refuse(t('Save the text first.'));
      return;
    }
    await doc.createWord(begin, end, rawText);
  };

  // What goes with a token's words, as the question before it goes names it.
  // Null when nothing does. Deleting the token also loses its words' forms
  // (a multiword token's split, a respelled word), and everything the text's
  // other layers hold on the token.
  const lossOf = (word, { deleting = false } = {}) => {
    const loss = doc.annotationLossForWord(word);
    const other = deleting ? doc.otherLossForWord(word) : { annotations: 0, links: 0 };
    const annotations = loss.annotations + (deleting ? loss.forms : 0) + other.annotations;
    const { relations } = loss;
    // Counted as `${n}` always printed them, with no digit grouping.
    const parts = listed([
      annotations > 0 &&
        t('{n, plural, one {# annotation} other {# annotations}}', { n: annotations }),
      relations > 0 && t('{n, plural, one {# relation} other {# relations}}', { n: relations }),
      other.links > 0 &&
        t('{n, plural, one {# vocabulary link} other {# vocabulary links}}', {
          n: other.links,
        }),
    ]);
    // A link or annotation that also covers a token that stays is only cut
    // down, and named apart (REV-N5-APPS R8).
    const cut = lossPhrase(other.shortened || {});
    if (!parts && !cut) return null;
    const surface = cpSlice(serverText, word.begin, word.end);
    if (!parts) return t('Shortens {cut} on “{surface}”.', { cut, surface });
    return cut
      ? t('Deletes {parts} on “{surface}”, and shortens {cut}.', { parts, surface, cut })
      : t('Deletes {parts} on “{surface}”.', { parts, surface });
  };

  // A token that carries annotations, on any layer, asks before it goes. The
  // server takes everything under it with everything on them.
  const handleWordDelete = async (wordId) => {
    if (!doc) return;
    const word = doc.layerInfo.wordTokenLayer?.tokens?.find((tok) => tok.id === wordId);
    const loss = word ? lossOf(word, { deleting: true }) : null;
    if (loss) {
      const ok = await confirm({
        title: t('Delete token?'),
        description: loss,
        confirmLabel: t('Delete'),
        destructive: true,
      });
      if (!ok) return;
    }
    doc.deleteWord(wordId);
  };
  // Tokenize asks first when its sentences would take relations another
  // layer keeps inside one sentence (REV-N5-CORE F3). The built-in's breaks
  // are known, a service's are not, so for a service the count is the most
  // the new breaks can take. A service also gives a text with no sentences
  // its sentences, and resets a lone sentence with everything in it, this
  // editor's trees included, so its count takes that in, and a yes is its
  // leave to overwrite: it refuses to delete a person's work without one.
  const handleTokenize = async (text) => {
    if (!doc) return;
    const service = !!services.tokenize.spot.service;
    // What is counted, and the version it is counted on, are the stored
    // document's, with every edit made here in it.
    if (service) await doc.whenSaved();
    const version = doc.storedVersion;
    const loss = lossPhrase(service ? doc.serviceTokenizeLoss() : doc.tokenizeLoss(text));
    if (loss) {
      const ok = await confirm({
        title: t('Tokenize?'),
        description: service
          ? t('Deletes up to {loss}.', { loss })
          : t('Deletes {what}.', { what: loss }),
        confirmLabel: t('Tokenize'),
        destructive: true,
      });
      if (!ok) return;
    }
    // The leave is for what was counted, at the version it was counted on: a
    // service run refuses when the document changed since.
    return service && loss
      ? services.tokenize.start(text, { overwrite: true, version })
      : services.tokenize.start(text);
  };

  // A split that would take relations another layer keeps inside one
  // sentence asks first. This editor's own dependencies go without asking. A
  // join that would delete the joined sentence's fields asks first too (R54).
  const handleSentenceBoundaryToggle = async (charPos) => {
    if (!doc) return;
    // Counted by name: two joined sentences that both hold a field name it once.
    const fields = [...new Set(doc.sentenceFieldsLostByJoin(charPos))];
    if (fields.length > 0) {
      const ok = await confirm({
        title: t('Join sentences?'),
        description: t(
          'Deletes {n, plural, one {# sentence field} other {# sentence fields}}: {fields}.',
          { n: fields.length, fields: fields.join(', ') },
        ),
        confirmLabel: tc('sentences', 'Join'),
        destructive: true,
      });
      if (!ok) return;
      return doc.toggleSentenceBoundary(charPos);
    }
    const loss = lossPhrase(doc.otherLossForSentenceSplit(charPos));
    if (loss) {
      const ok = await confirm({
        title: t('Split sentence?'),
        description: t('Deletes {what}.', { what: loss }),
        confirmLabel: t('Split'),
        destructive: true,
      });
      if (!ok) return;
    }
    return doc.toggleSentenceBoundary(charPos);
  };
  // As many words as before respells them and keeps what is on them. Another
  // count replaces them, and asks first when that deletes annotations.
  const handleSetWordMorphemes = async (word, forms) => {
    if (!doc) return;
    const count = (doc.layerInfo.morphemeTokenLayer?.tokens || []).filter((m) =>
      containsToken(word, m),
    ).length;
    const loss = count === forms.length ? null : lossOf(word);
    if (loss) {
      const ok = await confirm({
        title: t('Change words?'),
        description: loss,
        confirmLabel: tc('verb', 'Change'),
        destructive: true,
      });
      if (!ok) return;
    }
    await doc.setWordMorphemes(word, forms);
  };

  const layerInfo = doc.layerInfo;
  const sentenceTokens = layerInfo.sentenceTokenLayer?.tokens || [];
  const wordTokens = layerInfo.wordTokenLayer?.tokens || [];
  const morphemeTokens = layerInfo.morphemeTokenLayer?.tokens || [];

  // morpheme id -> Form span value (overrides text substring for display).
  const morphemeForms = new Map();
  (layerInfo.formLayer?.spans || []).forEach((span) => {
    const tokenId = Array.isArray(span.tokens) && span.tokens.length > 0 ? span.tokens[0] : null;
    if (tokenId != null && span.value != null) morphemeForms.set(tokenId, span.value);
  });

  // Typed and not yet on the server: every way out of the tab asks first. The
  // measure is the saved body, not the tokenized one, so text typed into a
  // document that has no tokens yet counts too. It is the body as last copied
  // into the box rather than `serverText` itself: for the one render between a
  // load and that copy the two differ, and a draft that comes and goes in one
  // tick adds and takes out a history entry under the router.
  useUnsavedDraft(
    canEditProject(project, user) && (sending || rawText !== log.base)
      ? t('The text you have typed')
      : null,
    null,
    { one: t('The text you have typed is not saved. Leaving loses it.') },
  );
  const hasTokens = sentenceTokens.length > 0 || wordTokens.length > 0 || morphemeTokens.length > 0;

  // The tokens are always at their places in the stored body, which comes in
  // the same render as they do. It is what the token view moves them from.
  const originalTokenizedText = hasTokens ? serverText : '';
  // Typed and not saved, with or without tokens: the measure Save and the
  // leave guard use, for "Unsaved changes" and Tokenize's "Save the text first".
  const isTextDirty = rawText !== log.base;
  // Typed over a body that has changed since, and not put onto it: the two
  // changed the same passage.
  const behind = !sending && rawText !== log.base && Boolean(serverText) && log.base !== serverText;
  const hasText = Boolean(layerInfo.textLayer?.text?.body?.trim());
  const saving = doc.isSaving;

  // Viewer-access users get the text editor read-only: the textarea is locked,
  // the save/tokenize/clear actions are hidden, and the visualizer's edit
  // handlers are withheld (it already null-guards every interaction). A service
  // run writing to this document folds in the same way: it ends in a reload
  // that would discard anything typed underneath it.
  //
  // A project UD has not adopted is only looked at, here as in Annotate: its
  // sentences and words may be another app's, and a Clear tokens there takes
  // that app's annotation with them. The document model refuses the same
  // writes (ConlluDocument._canWrite).
  const setupIncomplete = !layerInfo.isConfigured;
  const canEdit = canEditProject(project, user);
  const canWrite = canEdit && !setupIncomplete;
  const readOnly = !canWrite || !!writeLockHeld;

  // A document with no text yet opens with the caret in the text box, as
  // igt's Baseline does: typing the text is the only thing to do here. In the
  // draw that shows the box, before a key can be pressed at it.
  const focusedFor = useRef(null);
  useLayoutEffect(() => {
    if (focusedFor.current === documentId) return;
    focusedFor.current = documentId;
    if (!readOnly && !serverText.trim()) textareaRef.current?.focus();
  }, [documentId, readOnly, serverText]);

  // Project-level misconfig: the three token layers exist but their
  // overlap-mode / parent chain doesn't match the UD layout. Runtime
  // validation (not legacy detection) — applies regardless of how the data
  // got there.
  const layersMisconfigured = Boolean(
    layerInfo.isConfigured &&
      layerInfo.sentenceTokenLayer &&
      layerInfo.wordTokenLayer &&
      layerInfo.morphemeTokenLayer &&
      (layerInfo.sentenceTokenLayer.overlapMode !== 'partitioning' ||
        layerInfo.wordTokenLayer.overlapMode !== 'non-overlapping' ||
        layerInfo.wordTokenLayer.parentTokenLayer !== layerInfo.sentenceTokenLayer.id ||
        layerInfo.morphemeTokenLayer.parentTokenLayer !== layerInfo.wordTokenLayer.id),
  );

  return (
    <div>
      {!canEdit && (
        <Notice className="mb-3">
          {t('Read-only. {reason}', { reason: readOnlyReason(project, user) })}
        </Notice>
      )}

      {setupIncomplete && (
        <NotSetUpNotice
          app="UD"
          canManage={canManageProject(project, user)}
          setupHref={setupHref(project.id)}
          title={false}
          className="mb-3"
        />
      )}

      {behind && !readOnly && (
        <Notice tone="warning" className="mb-3" role="alert">
          {t('Changed elsewhere in the same passage.')}{' '}
          <Button size="sm" variant="outline" className="ms-2 h-7" onClick={handleDiscard}>
            {t('Discard changes')}
          </Button>
        </Notice>
      )}

      {layersMisconfigured && (
        <Notice tone="warning" className="mb-3">
          {t(
            'This project is set up incompletely. Tokens can still be made. Recreate the project to fix it.',
          )}
        </Notice>
      )}

      {/* `min-w-0` on each column: a grid column is otherwise as wide as its
          widest row of buttons, and on a phone that pushed the page sideways. */}
      <div className="grid gap-8 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          <h4 id="ud-text-heading" className="text-base font-semibold">
            {t('Text')}
          </h4>
          <Textarea
            ref={textareaRef}
            aria-labelledby="ud-text-heading"
            value={textContent}
            spellCheck={false}
            {...editLog.handlers}
            onChange={handleTextChange}
            readOnly={readOnly}
            placeholder={readOnly ? undefined : t('Type or paste the text. One sentence per line.')}
            rows={12}
            className="resize-none overflow-hidden font-text leading-relaxed"
          />

          <div className="flex flex-wrap items-center gap-3">
            {!readOnly && (
              <Button
                onClick={handleSaveText}
                disabled={saving || !textContent.trim() || rawText === log.base}
              >
                {t('Save')}
              </Button>
            )}

            {canWrite && (
              <TokenizeDialog
                tokenize={{ ...services.tokenize, start: handleTokenize }}
                text={rawText}
                writeLockHeld={writeLockHeld}
                onOpen={services.discoverServices}
                blockedHint={
                  !textContent.trim()
                    ? t('There is no text to tokenize.')
                    : isTextDirty
                      ? t('Save the text first.')
                      : hasTokens && doc.tokenizeGaps?.(serverText) === 0
                        ? t('No untokenized text.')
                        : null
                }
              />
            )}

            {canWrite && hasText && (
              <ParseDialog
                parse={services.parse}
                isDiscovering={services.isDiscovering}
                writeLockHeld={writeLockHeld}
                blockedHint={rawText !== log.base ? t('Save the text first.') : null}
                onOpen={services.discoverServices}
              />
            )}

            {!readOnly && (
              <Button
                variant="outline"
                className={DELETE_BUTTON_CLASS}
                onClick={handleClearTokens}
                disabled={saving || !hasTokens}
              >
                {t('Clear tokens')}
              </Button>
            )}

            <span className="ms-auto whitespace-nowrap text-sm font-medium text-muted-foreground">
              {t(
                '{tokens, plural, one {# token} other {# tokens}}, {sentences, plural, one {# sentence} other {# sentences}}',
                { tokens: wordTokens.length, sentences: sentenceTokens.length },
              )}
            </span>
          </div>

          <p className="text-sm">
            {/* Offline, the shell's save status says so, over every tab. */}
            {saving && !doc.isOffline && (
              <span className="italic text-muted-foreground">{t('Saving…')}</span>
            )}
            {!saving && lastSaved && (
              <span className="text-success-foreground">
                {t('Saved: {time}', { time: lastSaved.toLocaleTimeString(locale()) })}
              </span>
            )}
            {!saving && !lastSaved && textContent && isTextDirty && (
              <span className="italic text-warning-foreground">{t('Unsaved changes')}</span>
            )}
          </p>
        </div>

        <div className="min-w-0 rounded-md border bg-muted/40 p-4">
          <h4 className="mb-4 text-base font-semibold">{t('Tokens')}</h4>
          <TokenVisualizer
            text={rawText}
            originalText={originalTokenizedText}
            sentenceTokens={sentenceTokens}
            wordTokens={wordTokens}
            morphemeTokens={morphemeTokens}
            morphemeForms={morphemeForms}
            onWordCreate={readOnly ? null : handleWordCreate}
            onWordDelete={readOnly ? null : handleWordDelete}
            onSentenceToggle={readOnly ? null : handleSentenceBoundaryToggle}
            onSetWordMorphemes={readOnly ? null : handleSetWordMorphemes}
            onOpenInAnnotate={openInAnnotate}
            flashSentenceId={flashSentId}
            textDirection={doc.textDirection ?? 'ltr'}
            setError={(msg) => doc.setError(msg)}
          />
        </div>
      </div>
    </div>
  );
};
