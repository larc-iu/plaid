import { useState, useEffect, useMemo } from 'react';
import { cpLength, cpSlice, TASKS } from '@larc-iu/plaid-client';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { useDocumentModel } from '@ui/domain/useDocumentModel.js';
import { useServiceRequest } from '@ui/hooks/useServiceRequest.js';
import { useServiceRun } from '@ui/hooks/useServiceRun.js';
import { documentPlace, refuseElsewhere, sayRunEnd } from '@ui/lib/runEnd.jsx';
import {
  countAnnotationLossForWord,
  countSubWordAnnotationLoss,
  countSplitWordLoss,
  countReTokenizeLoss,
  countReTokenizeCut,
} from '../../../domain/annotationLoss.js';
import { BUILTIN_TOKENIZE_RULE_BASED } from '../../../domain/serviceDefaults.js';
import { tokenizeNotice } from '@ui/domain/tokenizeNotice.js';
import { notifySuccess, notifyError, notifyInfo, humanizeError } from '@/utils/feedback';
import { hasLoss } from '@ui/domain/annotationLoss.js';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { mweSplitSentences } from '../../../domain/segments.js';
import { t, msg } from '@ui/lib/i18n.js';

// The rule-based tokenizer is always available and declares no options.
const TOKENIZE_BUILTINS = [
  {
    name: BUILTIN_TOKENIZE_RULE_BASED,
    label: msg('Built-in (rule-based punctuation)'),
    description: msg('Words split at spaces and punctuation'),
  },
];

// Tokenize tab operations, backed by the shared IgtDocument. Structural edits
// (split/merge/delete/create token + sentence split/merge) delegate straight to
// the domain methods, which do the optimistic patch + morpheme cleanup +
// reload-on-error; doc.sentences re-derives the token/gap `pieces` after each.
// Only the service glue, method selection, and progress are local.
export const useTokenOperations = () => {
  const { doc, client, acquireWriteLock } = useDocumentCtx();
  const confirm = useConfirm();
  useDocumentModel(doc);
  const project = doc.project;

  const request = useServiceRequest(client);
  const { isDiscovering, discoverServices, isProcessing, hasServices } = request;

  // The built-in run and the two clears, which are not service runs.
  const [busy, setBusy] = useState(false);

  // Discover services on mount.
  useEffect(() => {
    if (project?.id) discoverServices(project.id);
  }, [project?.id, discoverServices]);

  // An NLP tokenization service. Held under the write lock for the whole run:
  // it rewrites the token layers and ends in a reload, so nothing may be
  // edited underneath it.
  const layers = doc.layerInfo;
  const builtins = useMemo(
    () =>
      TOKENIZE_BUILTINS.map((b) => ({ ...b, label: t(b.label), description: t(b.description) })),
    [],
  );
  const service = useServiceRun({
    request,
    task: TASKS.TOKENIZE,
    storageId: 'tokenize',
    builtins,
    project,
    projectId: project?.id,
    doc,
    acquireWriteLock,
    label: t('Tokenize'),
    args: {
      textLayerId: layers.primaryTextLayer?.id,
      primaryTokenLayerId: layers.primaryTokenLayer?.id,
      sentenceLayerId: layers.sentenceTokenLayer?.id,
    },
    copy: {
      successMessage: t('Tokenization complete'),
      errorTitle: t('Failed to tokenize'),
      stoppedTitle: t('Tokenize'),
      notice: tokenizeNotice,
    },
  });
  const { spot } = service;
  // `overwrite` is granted only after the user confirms a destructive
  // re-tokenize (see handleTokenize / pendingTokenize): it lets the run discard
  // the existing annotations the sentence-partition reset cascade-deletes.
  // The leave is for what was counted, at the version it was counted on: the
  // service refuses a document changed since.
  const runServiceTokenize = (overwrite, version = null) =>
    service.start(
      overwrite ? { overwrite: true, ...(version != null ? { expectVersion: version } : {}) } : {},
    );

  // --- Structural ops (delegate to the domain model) ---
  // splitToken / mergeTokens are defined below — both gated by an annotation-loss
  // confirm, since they delete the affected words' morphemes (and their glosses).

  // Token deletion: "delete or don't" — deletion is FINAL. (The old Undo
  // toast restored only IGT's own layers, silently losing other apps'
  // annotations on the same word while reporting success.) Unannotated
  // tokens delete instantly (the high-frequency mid-tokenization case); a
  // token carrying annotations — IGT's own or another app's, e.g. UD
  // material invisible here — opens a count-based confirm instead
  // (pendingDelete drives the dialog in DocumentTokenize).
  const [pendingDelete, setPendingDelete] = useState(null); // {tokenId, content, annotations, links}
  // A structural edit runs now: the document shows it before the call
  // returns and sends it after any write still in flight. A Baseline save on
  // its way is the exception: the text here is still the one before it, so an
  // edit planned on it would land in the wrong place, and is refused.
  const refusedWhileSaving = () => {
    if (!doc.savingBaseline) return false;
    notifyInfo(t('The baseline text is still being saved.'), t('Nothing changed'));
    return true;
  };
  const run = (fn) => (refusedWhileSaving() ? false : fn());
  const deleteToken = async (tokenId) => {
    if (refusedWhileSaving()) return false;
    const word = (doc.layerInfo.primaryTokenLayer?.tokens || []).find((w) => w.id === tokenId);
    const loss = countAnnotationLossForWord(doc.layerInfo, doc.vocabularies, word);
    if (!hasLoss(loss)) return run(() => doc.deleteToken(tokenId));
    setPendingDelete({
      tokenId,
      content: word ? cpSlice(doc.body || '', word.begin, word.end) : t('this token'),
      ...loss,
    });
    return false; // nothing deleted yet — the dialog decides
  };
  const confirmPendingDelete = async () => {
    if (!pendingDelete) return false;
    const { tokenId } = pendingDelete;
    setPendingDelete(null);
    return run(() => doc.deleteToken(tokenId));
  };
  const cancelPendingDelete = () => setPendingDelete(null);

  // Split and merge cascade-delete the affected words' (full-width) morphemes
  // and their morpheme-scope glosses — silent data loss unless we warn, exactly
  // as deleteToken does. Word-scope spans survive (split resizes, merge
  // reparents), so only sub-word loss is counted. pendingStructural drives a
  // confirm dialog in DocumentTokenize; null means the op already ran (nothing
  // to lose).
  const [pendingStructural, setPendingStructural] = useState(null); // {kind: 'split'|'merge'|'sentence-split', payload, label, annotations, links}
  const splitToken = async (tokenId, splitOffset) => {
    if (refusedWhileSaving()) return false;
    const word = (doc.layerInfo.primaryTokenLayer?.tokens || []).find((w) => w.id === tokenId);
    const loss = countSplitWordLoss(doc.layerInfo, doc.vocabularies, word);
    if (!hasLoss(loss)) return run(() => doc.splitToken(tokenId, splitOffset));
    setPendingStructural({
      kind: 'split',
      payload: { tokenId, splitOffset },
      label: word ? cpSlice(doc.body || '', word.begin, word.end) : t('this word'),
      ...loss,
    });
    return false; // nothing changed yet — the dialog decides
  };
  const mergeTokens = async (tokenIds) => {
    if (refusedWhileSaving()) return false;
    const ids = tokenIds instanceof Set ? Array.from(tokenIds) : Array.from(tokenIds || []);
    const words = (doc.layerInfo.primaryTokenLayer?.tokens || []).filter((w) => ids.includes(w.id));
    // Only what igt shows: a punctuation token the merge takes in (ud's, say)
    // is text to igt, and goes as untokenized punctuation would (REV8-PUNCT-3).
    const loss = countSubWordAnnotationLoss(doc.layerInfo, doc.vocabularies, words);
    if (!hasLoss(loss)) return run(() => doc.mergeTokens(ids));
    setPendingStructural({
      kind: 'merge',
      payload: { ids },
      label:
        words.map((w) => cpSlice(doc.body || '', w.begin, w.end)).join(' + ') || t('these words'),
      ...loss,
    });
    return false;
  };
  const confirmPendingStructural = async () => {
    if (!pendingStructural) return false;
    const p = pendingStructural;
    setPendingStructural(null);
    return run(() =>
      p.kind === 'split'
        ? doc.splitToken(p.payload.tokenId, p.payload.splitOffset)
        : p.kind === 'sentence-split'
          ? doc.splitSentence(p.payload.charPos)
          : doc.mergeTokens(p.payload.ids),
    );
  };
  const cancelPendingStructural = () => setPendingStructural(null);
  const mergeSentence = (sentenceId) => run(() => doc.mergeSentence(sentenceId));
  // A sentence split deletes the relations a layer rule keeps inside one
  // sentence that the new break cuts, whichever app made them, and hides or
  // cuts the multi-word expressions whose words it puts in two sentences
  // (H6-2). It asks first when there are any, and runs at once otherwise.
  // A split that deletes nothing asks through the plain confirm, as Split at
  // segments does: the red dialog is for a delete (REV-RL2-1).
  const splitSentence = async (charPos) => {
    if (refusedWhileSaving()) return false;
    const loss = doc.sentenceSplitLoss([charPos]);
    const mwes = mweSplitSentences(loss);
    if (loss.annotations + loss.links === 0) {
      if (mwes) {
        const ok = await confirm({
          title: t('Split sentence?'),
          description: mwes,
          confirmLabel: t('Split'),
          destructive: false,
        });
        if (!ok) return false;
      }
      return run(() => doc.splitSentence(charPos));
    }
    setPendingStructural({ kind: 'sentence-split', payload: { charPos }, ...loss });
    return false; // nothing changed yet, the dialog decides
  };
  const splitSentencesAt = (positions) => run(() => doc.splitSentencesAt(positions));

  // Create a token from a DOM text selection inside an untokenized `piece`.
  // The Range math (mapping the selection to char offsets) must stay here since
  // it depends on the rendered DOM; the actual create delegates to the domain.
  const createTokenFromSelection = async (event, piece) => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    const selectedText = range.toString().trim();
    if (!selectedText) return;

    try {
      // The part of the selection inside this piece, and the text before it.
      const span = document.createRange();
      span.selectNodeContents(event.target);
      const inside = span.cloneRange();
      if (range.compareBoundaryPoints(Range.START_TO_START, span) > 0) {
        inside.setStart(range.startContainer, range.startOffset);
      }
      if (range.compareBoundaryPoints(Range.END_TO_END, span) < 0) {
        inside.setEnd(range.endContainer, range.endOffset);
      }
      const text = inside.toString();
      if (text.trim() !== selectedText) {
        notifyInfo(t('Drag inside one stretch of plain text.'), t('No word made'));
        return;
      }
      const before = span.cloneRange();
      before.setEnd(inside.startContainer, inside.startOffset);
      // The spaces at either end stay out of the word. Code-point counts:
      // piece.begin / token offsets are code points, and the DOM Range strings
      // are UTF-16, so measure them in code points too.
      const leading = text.slice(0, text.length - text.trimStart().length);
      const actualStart = piece.begin + cpLength(before.toString()) + cpLength(leading);
      const actualEnd = actualStart + cpLength(selectedText);
      // Punctuation tokens in the selection (ud's, say) read as text here and
      // give way to the word, with what another app put on them, as
      // untokenized punctuation would: igt asks only about what it shows
      // (REV8-PUNCT-3).
      await run(() => doc.createToken(actualStart, actualEnd));
    } catch (error) {
      console.error('Create token from selection:', error);
    } finally {
      selection.removeAllRanges();
    }
  };

  // A service re-tokenize of a single-sentence doc resets the sentence partition,
  // cascade-deleting existing word/morpheme/sentence annotations. Surface that as
  // a confirm (pendingTokenize drives the dialog in DocumentTokenize); on approval
  // we re-run granting overwrite. null = nothing destructive / not pending.
  const [pendingTokenize, setPendingTokenize] = useState(null); // {annotations, links, cut, version}
  const handleTokenize = async () => {
    if (refusedWhileSaving()) return;
    if (spot.service) {
      // Block on unmet required service arguments before doing any work.
      const missing = Object.values(spot.params.errors);
      if (missing.length) {
        notifyError(missing[0], t('Missing required option'));
        return;
      }
      // What is counted, and the version it is counted on, are the stored
      // document's, with every edit made here in it.
      await doc.whenSaved();
      const version = doc.storedVersion;
      const loss = countReTokenizeLoss(doc.layerInfo, doc.vocabularies);
      // The new sentence breaks can also cut relations a layer keeps inside
      // one sentence, which the reset itself leaves (REV-N5-CORE F3).
      const cut = countReTokenizeCut(doc.layerInfo).annotations;
      if (loss.annotations + loss.links + cut > 0) {
        setPendingTokenize({ ...loss, cut, version });
        return; // the dialog decides
      }
      return runServiceTokenize(false);
    }

    // Built-in rule-based tokenizer fills untokenized ranges only — non-destructive.
    // It still writes and reloads, so it takes the lock like the service path.
    // No record: a built-in run is this page's own work, and dies with it.
    let place = null; // the document's, once it was left
    const lock = acquireWriteLock(t('Tokenize'), {
      onLeave: () => {
        place = documentPlace(project.id, doc.id, doc.name);
        refuseElsewhere(doc, place);
      },
    });
    if (!lock) return;
    const say = (level, message, title) => sayRunEnd({ level, message, title }, place);
    setBusy(true);
    try {
      const created = await doc.tokenize(); // built-in rule-based; reloads internally
      // null = failure (already toasted by the domain via doc.onError); 0 = nothing
      // to do; N = created.
      if (created === null) return;
      if (created > 0) say('success', t('Created {n, number} tokens', { n: created }));
      else say('info', t('Text is already fully tokenized'));
    } catch (error) {
      console.error('Tokenization failed:', error);
      say('error', humanizeError(error), t('Failed to tokenize'));
    } finally {
      setBusy(false);
      lock.release();
    }
  };
  const confirmPendingTokenize = async () => {
    if (!pendingTokenize) return;
    const { annotations, links, cut, version } = pendingTokenize;
    setPendingTokenize(null);
    // Overwrite is the service's leave to delete a person's work: what is on
    // the old tokens, and the relations the new breaks cut, which the service
    // refuses to cut without it. The question counted both.
    return runServiceTokenize(annotations + links + (cut || 0) > 0, version);
  };
  const cancelPendingTokenize = () => setPendingTokenize(null);

  const handleClearTokens = async () => {
    setBusy(true);
    const ok = await doc.clearTokens();
    if (ok) notifySuccess(t('Tokens cleared'));
    setBusy(false);
  };

  const handleClearSentences = async () => {
    setBusy(true);
    const ok = await doc.clearSentences();
    if (ok) notifySuccess(t('Reset to single sentence'));
    setBusy(false);
  };

  return {
    // structural ops
    splitToken,
    deleteToken,
    pendingDelete,
    confirmPendingDelete,
    cancelPendingDelete,
    mergeTokens,
    pendingStructural,
    confirmPendingStructural,
    cancelPendingStructural,
    pendingTokenize,
    confirmPendingTokenize,
    cancelPendingTokenize,
    mergeSentence,
    splitSentence,
    splitSentencesAt,
    createTokenFromSelection,
    // tokenization
    handleTokenize,
    handleClearTokens,
    handleClearSentences,
    // method and run
    spot,
    isTokenizing: busy,
    // service discovery
    isDiscovering,
    discoverServices,
    isProcessing,
    hasServices,
  };
};
