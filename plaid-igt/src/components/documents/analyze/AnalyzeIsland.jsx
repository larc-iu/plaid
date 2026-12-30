import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { useNavigationType } from 'react-router-dom';
import { useAddressParams } from '@ui/hooks/useAddressParams.js';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { heldBy } from '@ui/components/services/runHeld.js';
import { IgtEditor } from './island/IgtEditor.js';
import { AutoAnalyzeDialog } from './AutoAnalyzeDialog.jsx';
import { SentenceLinkPopover } from './SentenceLinkPopover.jsx';
import { SentenceTextBox } from './SentenceTextBox.jsx';
import { notifyInfo } from '@/utils/feedback';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { useAuth } from '../../../contexts/AuthContext.jsx';
import { canEditVocabularyEntries } from '@ui/domain/permissions.js';
import { settledId } from '@ui/domain/pendingIds.js';
import { useVocabularyHomes, vocabularyHome } from '../../../hooks/useVocabularyHomes.js';
import { useAskAssistant } from '@ui/components/assistant/subject.js';
import { onSentenceFocus } from '../hooks/focusHandoff.js';
import { readLastSentence, writeLastSentence } from './lastSentence.js';
import { joinQuestion, splitQuestion } from './wordQuestions.js';
import { t, tc } from '@ui/lib/i18n.js';

// Thin React shell around the vanilla IgtEditor island. Consumes the single
// shared IgtDocument from DocumentContext (the same instance the other tabs use)
// instead of loading its own — this is what kills the old double-fetch. The
// island owns all rendering + edits; React just manages the mount lifecycle.
//
// Time-travel: DocumentDetail reloads the shared doc when `asOf` changes, so the
// doc identity changes and the mount effect below re-mounts the island onto the
// new historical snapshot automatically. readOnly is synced without remounting.
const PAGE_PARAM = 'page';
const pageFromParam = (raw) => {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 ? n - 1 : 0;
};

// The params that name a sentence (useSentenceFocus.js). They leave the
// address once the reader is on another sentence, so a reload opens where they
// are and not where the link led.
const dropFocus = (params) => {
  for (const key of ['focusSentence', 'focusWord', 'focusMorpheme']) params.delete(key);
  return params;
};

export const AnalyzeIsland = () => {
  const {
    doc,
    client,
    readOnly: noWrites,
    comments,
    canWrite,
    canManage,
    assistantOnline,
    goToTab,
    writeLock,
    place,
    highlight = null,
  } = useDocumentCtx();
  // The text here is the one before a Baseline save until the save is
  // answered, and an edit planned on it would land at the word's old place, so
  // the grid is read-only until then. The Tokenize tab refuses the same.
  const subscribeDoc = useCallback((fn) => doc?.subscribe?.(fn) ?? (() => {}), [doc]);
  const savingBaseline = useSyncExternalStore(subscribeDoc, () => !!doc?.savingBaseline);
  const readOnly = noWrites || savingBaseline;
  const hostRef = useRef(null);
  const editorRef = useRef(null);
  // The island's Auto-analyze toolbar button opens this React-side modal
  // (service discovery + param forms are React machinery).
  const [autoAnalyzeOpen, setAutoAnalyzeOpen] = useState(false);
  // A sentence's Link action and a link chip's change button open this
  // React-side popover, anchored on the control pressed.
  const [linkRequest, setLinkRequest] = useState(null);
  const linkRequestRef = useRef(linkRequest);
  linkRequestRef.current = linkRequest;
  const closeLink = () => {
    // At once, so that focus can go back to a chip of the sentence.
    editorRef.current?.holdSentence(null);
    setLinkRequest(null);
  };
  // The sentence it is open on. With that gone, or nothing to be written, it
  // closes, and the sentence is let go.
  const linkFrom = useSyncExternalStore(subscribeDoc, () =>
    linkRequest && !readOnly
      ? doc?.sentences?.find((s) => settledId(s.id) === settledId(linkRequest.sentenceId))?.id
      : undefined,
  );
  useEffect(() => {
    if (linkRequest && !linkFrom) closeLink();
  }, [linkRequest, linkFrom]);
  // The sentence whose text is being edited, `{ sentenceId, n }`, and the
  // element the island keeps for its box, null while it draws none. One box
  // at a time: with text not saved in it, Edit text elsewhere goes back to it.
  const [textEdit, setTextEdit] = useState(null);
  const [textBoxHost, setTextBoxHost] = useState(null);
  const textEditRef = useRef(textEdit);
  textEditRef.current = textEdit;
  const textBoxRef = useRef(null);
  // Drawn before the press is over, so the key that comes next is typed in it.
  const editText = (request) => {
    const open = textEditRef.current;
    if (open && (open.sentenceId === request.sentenceId || textBoxRef.current?.dirty)) {
      if (open.sentenceId !== request.sentenceId) {
        notifyInfo(t('The text of sentence {n} is not saved.', { n: open.n }));
      }
      flushSync(() => editorRef.current?.showTextBox());
      textBoxRef.current?.focus();
      return;
    }
    flushSync(() => {
      setTextEdit(request);
      editorRef.current?.openTextBox(request.sentenceId);
    });
  };
  const closeText = (typedAhead) => {
    setTextEdit(null);
    editorRef.current?.closeTextBox(typedAhead);
  };

  // What the island asks of the page, read through refs because the island is
  // built once. goToTab changes with the query string it closes over, and a
  // stale one would write the tab onto an outdated URL. Ask opens the shell's
  // assistant panel on what was pointed at, the channel a React screen uses.
  const goToTabRef = useRef(goToTab);
  goToTabRef.current = goToTab;
  const ask = useAskAssistant();
  const askRef = useRef(ask);
  askRef.current = ask;

  // The page of sentences lives in the URL as `?page=`, 1-based. Turning a
  // page is a push, so Back undoes it. Page 1 is written too, unlike a paged
  // list's: an address with no page opens at the sentence its reader last
  // worked on, and one copied from page 1 has to open page 1.
  const [params, setParams] = useAddressParams();
  const urlPage = pageFromParam(params.get(PAGE_PARAM));
  const urlPageRef = useRef(urlPage);
  urlPageRef.current = urlPage;
  const setParamsRef = useRef(setParams);
  setParamsRef.current = setParams;
  // The island tells it each page it turns to, and takes the echo of that
  // as no turn. Back and Forward are always one.
  const navigationType = useNavigationType();
  const navigationTypeRef = useRef(navigationType);
  navigationTypeRef.current = navigationType;
  const focusParam = params.get('focusSentence');
  const focusParamRef = useRef(focusParam);
  focusParamRef.current = focusParam;
  useEffect(() => {
    editorRef.current?.setPage(urlPage, {
      pop: navigationTypeRef.current === 'POP',
      place: !focusParamRef.current,
    });
  }, [urlPage]);

  // A citation in the panel into this document, while the grid is up.
  useEffect(() => onSentenceFocus((req) => editorRef.current?.focusSentence(req)), []);

  // A link to another sentence of this document followed with the grid up (a
  // link chip): the page wrote the handoff as the URL changed, and the island
  // built before it has to be told. The sentence the island was built on it
  // found for itself.
  const focusSeenRef = useRef(focusParam);
  useEffect(() => {
    if (focusParam === focusSeenRef.current) return;
    focusSeenRef.current = focusParam;
    if (doc && focusParam)
      editorRef.current?.focusSentence({ documentId: doc.id, focus: focusParam });
  }, [focusParam, doc]);

  // Adding an entry and changing a linked entry's type are for a writer of
  // the vocabulary's project, wherever they stand: for a vocabulary this
  // project borrows, its home is read, and someone who cannot read it holds
  // no role there. Linking a word to an entry needs only write access to the
  // document. The island asks through a ref and is told when the homes land.
  const { user } = useAuth();
  const homes = useVocabularyHomes(client ?? doc?.client, doc?.project);
  const homesRef = useRef(homes);
  homesRef.current = homes;
  const canEditEntries = (vocab) =>
    canEditVocabularyEntries(vocab, vocabularyHome(vocab, doc?.project, homesRef.current), user);
  useEffect(() => {
    editorRef.current?.refreshEntryRights();
  }, [homes]);

  // The island is built once, so the confirm it holds reads through a ref and
  // its identity never has to change. Same dialog the entry panel asks with:
  // two renderings of a thread should not ask differently.
  const confirm = useConfirm();
  const confirmRef = useRef(confirm);
  confirmRef.current = confirm;

  // The document last built, and whether the address names a page, read when
  // the island is built.
  const builtRef = useRef(null);
  const pageAskedRef = useRef(false);
  pageAskedRef.current = params.has(PAGE_PARAM);
  // The place the island was last opened at after the page changed what it
  // shows: development builds an island twice, and the second opens there too.
  const keptRef = useRef(null);
  const highlightRef = useRef(highlight);
  highlightRef.current = highlight;

  useEffect(() => {
    if (!doc || !hostRef.current) return undefined;
    // The document opens at the sentence the address names (a tab come back
    // to), else, with none named or that one gone, at the one last worked on,
    // kept to the page the address names.
    // Before either, where the reader was when the page changed what it shows
    // (a History entry opened, left, or its changes looked at).
    const built = builtRef.current;
    builtRef.current = doc;
    const kept = place?.target((doc.sentences || []).map((s, at) => ({ id: s.id, at })));
    if (kept) keptRef.current = { doc, sentenceId: kept.id };
    let openAt = null;
    if (keptRef.current?.doc === doc) {
      openAt = {
        sentenceId: keptRef.current.sentenceId,
        land: (el) => place.land(el, 'document'),
      };
    } else if (!built || built === doc || built.id !== doc.id) {
      const named = (doc.sentences || []).some((s) => s.id === focusParamRef.current);
      const last = readLastSentence(doc.id);
      openAt = named
        ? { sentenceId: focusParamRef.current }
        : last && { ...last, keepPage: pageAskedRef.current };
    }
    // The question before a word is split or joined, null for none. The island
    // puts focus on the word after it, and it closes with the island.
    const left = new AbortController();
    const ask = (description, said) =>
      description
        ? confirmRef.current({
            ...said,
            description,
            destructive: true,
            returnFocus: false,
            signal: left.signal,
          })
        : null;
    editorRef.current = new IgtEditor(hostRef.current, doc, {
      readOnly,
      // Not `!readOnly`: an Auto-analyze run takes the document read-only for
      // as long as it writes, and its button carries the run's progress.
      canAutoAnalyze: canWrite,
      canEditEntries,
      // The SAME store the Comments tab renders from, so a comment posted on a
      // word is already there when you switch tabs.
      comments,
      canComment: canWrite,
      canDeleteAnyComment: canManage,
      confirmDeleteComment: (comment) =>
        confirmRef.current({
          title:
            comment.authorId === comments?.currentUserId
              ? t('Delete your comment?')
              : t("Delete {name}'s comment?", { name: comments?.authorName(comment.authorId) }),
          description: t('This cannot be undone.'),
          confirmLabel: t('Delete'),
          destructive: true,
        }),
      confirmWordSplit: (gaps) =>
        ask(splitQuestion(doc, gaps), { title: t('Split word?'), confirmLabel: t('Split') }),
      confirmWordJoin: (words) =>
        ask(joinQuestion(doc, words), {
          title: t('Join words?'),
          confirmLabel: tc('words', 'Join'),
        }),
      assistantOnline,
      onNavigateTab: (tab) => {
        if (tab) goToTabRef.current?.(tab);
      },
      onOpenAutoAnalyze: () => setAutoAnalyzeOpen(true),
      onSentenceLink: (request) => {
        // The button of the open popover closes it.
        if (linkRequestRef.current?.anchor === request.anchor) return closeLink();
        editorRef.current?.holdSentence(request);
        setLinkRequest(request);
      },
      onEditSentenceText: editText,
      onTextBoxHost: setTextBoxHost,
      textBox: doc.asOf ? null : (textEditRef.current?.sentenceId ?? null),
      onAskAssistant: (subject) => {
        if (subject) askRef.current(subject);
      },
      page: urlPageRef.current,
      openAt,
      marks: highlightRef.current,
      onPlace: (sentenceId, index) => {
        if (!doc.asOf) writeLastSentence(doc.id, { sentenceId, index });
        if (focusParamRef.current && focusParamRef.current !== sentenceId) {
          setParamsRef.current(dropFocus, { replace: true });
        }
      },
      onPageChange: (next, { replace }) =>
        setParamsRef.current(
          (prev) => {
            const out = new URLSearchParams(prev);
            out.set(PAGE_PARAM, String(next + 1));
            return out;
          },
          { replace },
        ),
    });
    return () => {
      if (editorRef.current) {
        editorRef.current.destroy();
        editorRef.current = null;
      }
      left.abort();
      // The control the Link popover hangs off goes with this island.
      setLinkRequest(null);
    };
    // readOnly intentionally excluded — synced via the effect below without
    // tearing down the island. doc identity changes on (re)load / time-travel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, comments]);

  // An address that names no page is given page 1, in place. Any other page
  // the island opened on or landed on it has told by now, and that stands.
  const pageAsked = params.has(PAGE_PARAM);
  useEffect(() => {
    if (!doc || pageAsked) return;
    setParams(
      (prev) => {
        if (!prev.has(PAGE_PARAM)) prev.set(PAGE_PARAM, '1');
        return prev;
      },
      { replace: true },
    );
  }, [doc, pageAsked, setParams]);

  useEffect(() => {
    if (editorRef.current) editorRef.current.setReadOnly(readOnly);
  }, [readOnly]);

  useEffect(() => {
    editorRef.current?.setMarks(highlight);
  }, [highlight]);

  useEffect(() => {
    editorRef.current?.setCanAutoAnalyze(canWrite);
  }, [canWrite]);

  // While an Auto-analyze run holds the document, whichever page started it,
  // its button turns and is disabled: the banner shows the run and has Stop.
  // Told again when the island is built anew (a new doc, a tab come back to).
  // The run holds the lock under its name in the interface's language.
  const autoAnalyzing = heldBy(writeLock, t('Auto-analyze'));
  useEffect(() => {
    editorRef.current?.setAutoAnalyzeRunning(autoAnalyzing);
  }, [autoAnalyzing, doc, comments]);

  useEffect(() => {
    editorRef.current?.setAssistantOnline(assistantOnline);
  }, [assistantOnline]);

  useEffect(() => {
    editorRef.current?.setCommentPermissions({
      canComment: canWrite,
      canDeleteAnyComment: canManage,
    });
  }, [canWrite, canManage]);

  return (
    <div className="igt-analyze-mount">
      {!doc && (
        <div style={{ padding: 24, color: 'hsl(var(--muted-foreground))' }}>
          {t('Loading interlinear editor…')}
        </div>
      )}
      <div ref={hostRef} className="igt-island" style={{ display: doc ? 'block' : 'none' }} />
      {doc && (
        <AutoAnalyzeDialog open={autoAnalyzeOpen} onOpenChange={setAutoAnalyzeOpen} doc={doc} />
      )}
      {linkFrom && (
        <SentenceLinkPopover
          doc={doc}
          request={{ ...linkRequest, sentenceId: linkFrom }}
          onClose={closeLink}
        />
      )}
      {doc && textEdit && (
        <SentenceTextBox
          key={textEdit.sentenceId}
          {...textEdit}
          host={textBoxHost}
          readOnly={noWrites}
          handleRef={textBoxRef}
          onDrawn={() => editorRef.current?.placeTextBox()}
          onClosed={closeText}
        />
      )}
    </div>
  );
};
