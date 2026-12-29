import { cpLength } from '@larc-iu/plaid-client';
import { useEffect, useMemo, useState, useRef } from 'react';
import { Info, ChevronUp, Scissors } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
} from '@ui/components/ui/tooltip';
import { useTokenOperations } from './useTokenOperations.js';
import { ConfirmDeleteDialog } from '@ui/components/shared/ConfirmDeleteDialog';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { Kbd } from '@ui/components/shared/Kbd.jsx';
import { LegendRow } from '@ui/components/shared/LegendRow.jsx';
import { HELP_BUTTON } from '@ui/components/shared/legend.js';
import { HELP_PANEL } from '@ui/components/shared/runBar.js';
import { DELETE_BUTTON_CLASS } from '@ui/lib/destructive.js';
import { useConfirm } from '@ui/components/shared/ConfirmProvider';
import { lossPhrase } from '@ui/domain/annotationLoss.js';
import { notifySuccess } from '@/utils/feedback';
import {
  mweSplitNotes,
  segmentSplitDescription,
  splitPointsFromSegments,
} from '@/domain/segments.js';
import { clearSentencesFits, TOO_MANY_SENTENCES } from '@/domain/mutations/sentences.js';
import { useDocumentCtx } from '../contexts/DocumentContext.jsx';
import { useDocumentModel } from '@ui/domain/useDocumentModel.js';
import { useKeptPlace } from '@ui/hooks/useKeptPlace.js';
import { TokenizeDialog } from './TokenizeDialog.jsx';
import Lazy from '../../lazy';
import './DocumentTokenize.css';
import { t, tx, msg } from '@ui/lib/i18n.js';
import { analyzeFocus, tokenizeFocus } from '../hooks/focusHandoff.js';

// Key names stay as the keyboard shows them.
const CTRL = <Kbd>Ctrl</Kbd>; // i18n-ignore: a key name
const CMD = <Kbd>Cmd</Kbd>; // i18n-ignore: a key name
const ALT = <Kbd>Alt</Kbd>; // i18n-ignore: a key name
const ESC = <Kbd>Esc</Kbd>; // i18n-ignore: a key name
const strong = (c) => <strong>{c}</strong>;

// Under both clear questions: who can bring back what they delete.
const RESTORE_NOTE = msg('A project maintainer can restore the document from History.');

export function DocumentTokenize() {
  const { doc, readOnly, canWrite, writeLock, place } = useDocumentCtx();
  useDocumentModel(doc);
  const ops = useTokenOperations();

  const sentences = doc.sentences;
  const spots = useMemo(() => (sentences || []).map((s, at) => ({ id: s.id, at })), [sentences]);
  useKeptPlace(place, { items: spots });
  const layers = doc.layerInfo;
  const text = doc.document.text;
  const existingTokens = sentences?.flatMap((s) => s.tokens || []) || [];
  const existingSentenceTokens = sentences || [];
  // Word layer is :non-overlapping nested under sentence — every word token must be contained
  // in a sentence partition. Gate the UI so the user saves baseline text first if missing.
  const hasSentencePartition = existingSentenceTokens.length > 0;

  const [helpOpen, setHelpOpen] = useState(false);
  // Which bulk clear is awaiting confirmation: 'tokens' | 'sentences' | null.
  const [confirmClear, setConfirmClear] = useState(null);
  const confirm = useConfirm();

  // Coming from the Analyze tab: land on the sentence whose cell was focused
  // there and flash the word, the way Analyze lands on a word from here. The
  // row may still be a lazy placeholder, so it is scrolled to first, which
  // makes it render, and the word is looked for a frame later.
  useEffect(() => {
    let req = null;
    try {
      req = tokenizeFocus.read();
    } catch {
      /* noop */
    }
    if (!req || req.docId !== doc.id) return undefined;
    const row = document.querySelector(`.sentence-row[data-sentence-id="${req.sentenceId}"]`);
    // The key goes only once the landing is done (or given up on): in
    // development React runs a mount effect, cleans it up and runs it again,
    // and a key taken on the first run would leave the second with nothing.
    const done = () => tokenizeFocus.clear();
    if (!row) {
      done();
      return undefined;
    }
    row.scrollIntoView({ block: 'center' });
    row.classList.add('sentence-flash');
    // The row renders its words once it has been scrolled into view, a frame
    // or two later, so the word is looked for until it is there.
    let tries = 0;
    const timers = [];
    const flashWord = () => {
      const word =
        req.begin == null ? null : row.querySelector(`.token[data-begin="${req.begin}"]`);
      if (word) word.classList.add('token-flash');
      if (word || req.begin == null || tries++ >= 20) done();
      else timers.push(setTimeout(flashWord, 50));
    };
    flashWord();
    timers.push(
      setTimeout(() => {
        row.classList.remove('sentence-flash');
        row.querySelector('.token-flash')?.classList.remove('token-flash');
      }, 2500),
    );
    return () => timers.forEach(clearTimeout);
    // Once, on mount: a later render must not re-read a key already consumed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // One sentence per segment: the sentence breaks follow the cuts made on the
  // Media tab. Splits only, and never through a word.
  const segmentSplits = splitPointsFromSegments({
    sentences: sentences || [],
    words: (sentences || []).flatMap((s) => s.tokens || []),
    alignments: doc.alignmentTokens || [],
    body: doc.body,
  });
  const splitBlocked = segmentSplits.positions.length
    ? null
    : doc.alignmentTokens?.length
      ? t('No segment starts between two words of a sentence.')
      : t('No segments. Make them on the Media tab.');
  const splitAtSegments = async () => {
    const { positions, insideWord } = segmentSplits;
    const n = positions.length;
    const loss = doc.sentenceSplitLoss(positions);
    const ok = await confirm({
      title: t('Split sentences at segments?'),
      description: segmentSplitDescription(n, insideWord, loss),
      confirmLabel: t('Split sentences'),
      destructive: Boolean(lossPhrase(loss)),
    });
    if (!ok) return;
    if (await ops.splitSentencesAt(positions)) {
      notifySuccess(
        t('Added {n, plural, one {# sentence break} other {# sentence breaks}}', { n }),
        t('Sentences split'),
      );
    }
  };

  const busy = ops.isTokenizing || ops.isProcessing || !!writeLock;
  // Why Tokenize cannot run, stated in the dialog rather than left to a
  // disabled button with no explanation. Null means it can.
  const tokenizeBlockedHint = !layers?.primaryTokenLayer
    ? t('This project is not set up for words.')
    : !text?.body
      ? t('This document has no text yet.')
      : !hasSentencePartition
        ? t('The text has no sentences yet. Save it again on the Baseline tab.')
        : null;

  // Drag-to-merge selection state. Mirrored into a ref so synchronous DOM event
  // handlers (mousedown→mouseup→click) read the latest value without waiting for
  // a React re-render, so the trailing `click` after a plain press sees the
  // drag already cleared.
  const [drag, setDragState] = useState(null); // { sentenceId, startToken:{id,begin,end}, selectedTokenIds:Set } | null
  const dragRef = useRef(null);
  const setDrag = (next) => {
    dragRef.current = next;
    setDragState(next);
  };

  const mergeRef = useRef(ops.mergeTokens);
  mergeRef.current = ops.mergeTokens;

  // Global mouseup ends any active drag; merges if >1 token was selected.
  useEffect(() => {
    const handleGlobalMouseUp = async () => {
      const d = dragRef.current;
      if (!d) return;
      const ids = d.selectedTokenIds;
      setDrag(null);
      if (!readOnly && ids.size > 1) {
        await mergeRef.current(ids);
      }
    };
    window.addEventListener('mouseup', handleGlobalMouseUp);
    return () => window.removeEventListener('mouseup', handleGlobalMouseUp);
  }, [readOnly]);

  return (
    <TooltipProvider>
      <div className="flex flex-col gap-6">
        {/* Text Visualization */}
        <div
          className="rounded-lg border bg-card"
          style={{ flex: 1, display: 'flex', flexDirection: 'column' }}
        >
          <div className="border-b p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-base font-semibold">{t('Tokens')}</h3>
                {/* The round "?" of every legend, its rows under the header. */}
                <button
                  type="button"
                  aria-label={t('Keyboard help')}
                  title={t('Keyboard help')}
                  aria-expanded={helpOpen}
                  className={HELP_BUTTON}
                  onClick={() => setHelpOpen((v) => !v)}
                >
                  ?
                </button>
              </div>

              {/* On canWrite, not readOnly: a run of its own takes the
                  document read-only, and the button carrying that run's
                  progress must not vanish with it. */}
              {canWrite && (
                <div className="flex items-center gap-2">
                  <TokenizeDialog ops={ops} blockedHint={tokenizeBlockedHint} />
                  <Button
                    variant="outline"
                    className={DELETE_BUTTON_CLASS}
                    onClick={() => setConfirmClear('tokens')}
                    disabled={busy || !existingTokens.length}
                  >
                    {t('Clear tokens')}
                  </Button>
                  <Button
                    variant="outline"
                    className={DELETE_BUTTON_CLASS}
                    onClick={() => setConfirmClear('sentences')}
                    disabled={
                      busy || !existingSentenceTokens.length || existingSentenceTokens.length === 1
                    }
                  >
                    {t('Reset sentences')}
                  </Button>
                  {/* On the span, since a disabled button takes no pointer. */}
                  <span title={splitBlocked ?? undefined}>
                    <Button
                      variant="outline"
                      onClick={splitAtSegments}
                      disabled={busy || !!splitBlocked}
                    >
                      {t('Split at segments')}
                    </Button>
                  </span>
                </div>
              )}
            </div>

            {helpOpen && (
              <div className={HELP_PANEL}>
                <LegendRow title={t('Marks')}>
                  {t('highlighted: a token')}
                  {' · '}
                  {t('plain: not yet a token')}
                </LegendRow>
                <LegendRow
                  title={t('Tokens')}
                  clauses={[
                    t('drag across text to make a token, or across tokens to merge them'),
                    tx('click a token to split it, {esc} to close the split points', { esc: ESC }),
                    t('right-click a token to delete it'),
                    tx('{alt}+click a token to open it in Analyze', { alt: ALT }),
                  ]}
                />
                <LegendRow
                  title={t('Sentences')}
                  clauses={[
                    tx('{ctrl}/{cmd}+click a token to split the sentence there', {
                      ctrl: CTRL,
                      cmd: CMD,
                    }),
                    tx('{icon} beside the number to merge with the sentence above', {
                      icon: <ChevronUp className="inline h-3 w-3" />,
                    }),
                  ]}
                />
              </div>
            )}
          </div>

          {/* Sentence rendering */}
          <div className="sentence-container">
            {/* No text is an empty document, said in one muted line as every
                empty state is. Text without sentences is a fault, so a warning. */}
            {!hasSentencePartition && (readOnly || !text?.body) && (
              <p className="px-4 py-10 text-center font-sans text-sm text-muted-foreground">
                {!readOnly
                  ? t('No text. Add it on the Baseline tab.')
                  : text?.body
                    ? t('No sentences.')
                    : t('No text.')}
              </p>
            )}
            {!hasSentencePartition && !readOnly && text?.body && (
              <Notice tone="warning" icon={Info} className="m-4 font-sans">
                <p className="font-medium">{t('No sentences yet')}</p>
                <p>{t('The text has no sentences. Save it again on the Baseline tab.')}</p>
              </Notice>
            )}
            {sentences.map((sentence, index) => (
              <SentenceComponent
                key={sentence.id}
                sentence={sentence}
                ops={ops}
                index={index}
                drag={drag}
                setDrag={setDrag}
                dragRef={dragRef}
                readOnly={readOnly}
                dir={doc.textDirection}
              />
            ))}
          </div>
        </div>

        {/* Not set up is a plain fact, never drawn as if broken. */}
        {!layers?.primaryTokenLayer && (
          <Notice tone="info" icon={Info}>
            {t('This project is not set up for words. A project maintainer can finish setup.')}
          </Notice>
        )}
      </div>

      {/* Bulk-clear confirmations. Counts come straight from the loaded doc. */}
      <ConfirmDeleteDialog
        open={confirmClear === 'tokens'}
        onOpenChange={(o) => {
          if (!o) setConfirmClear(null);
        }}
        title={t('Clear all tokens?')}
        confirmLabel={t('Clear')}
        onConfirm={() => {
          setConfirmClear(null);
          ops.handleClearTokens();
        }}
      >
        <p>
          {tx(
            'Deletes all <strong>{n, plural, one {# word token} other {# word tokens}}</strong> in this document, with their morphemes and every annotation and vocabulary link on them.',
            { n: existingTokens.length, strong },
          )}
        </p>
        <p>{t('Sentence boundaries and sentence-level annotations are unchanged.')}</p>
        <p>{t(RESTORE_NOTE)}</p>
      </ConfirmDeleteDialog>

      <ConfirmDeleteDialog
        open={confirmClear === 'sentences'}
        onOpenChange={(o) => {
          if (!o) setConfirmClear(null);
        }}
        title={t('Reset sentences?')}
        confirmLabel={t('Reset')}
        confirmDisabled={confirmClear === 'sentences' && !clearSentencesFits(layers)}
        onConfirm={() => {
          setConfirmClear(null);
          ops.handleClearSentences();
        }}
      >
        <p>
          {tx(
            'Replaces all <strong>{n, number} sentences</strong> with a single sentence spanning the whole text. Sentence-level annotations (e.g. translations) and links between sentences are deleted with their sentences.',
            { n: existingSentenceTokens.length, strong },
          )}
        </p>
        <p>{t('Words, morphemes, and their annotations are unchanged.')}</p>
        <p>{t(RESTORE_NOTE)}</p>
        {confirmClear === 'sentences' && !clearSentencesFits(layers) && (
          <p className="text-destructive">{t(TOO_MANY_SENTENCES)}</p>
        )}
      </ConfirmDeleteDialog>

      {/* Single-token delete confirm: only opens when the token carries
          annotations (deleteToken deletes unannotated tokens instantly). */}
      <ConfirmDeleteDialog
        open={!!ops.pendingDelete}
        onOpenChange={(o) => {
          if (!o) ops.cancelPendingDelete();
        }}
        title={t('Delete token?')}
        confirmLabel={t('Delete')}
        onConfirm={() => ops.confirmPendingDelete()}
      >
        <p>
          <LossWords verb="delete" name={ops.pendingDelete?.content} loss={ops.pendingDelete} />
        </p>
      </ConfirmDeleteDialog>

      {/* Split/merge annotation-loss confirm: only opens when the affected
          word(s) carry morpheme-scope annotations the op would destroy
          (split/merge delete the words' morphemes). Word-scope spans survive.
          A sentence split opens it when the new break cuts relations a layer
          rule keeps inside one sentence, and then also names the multi-word
          expressions it hides. A split that only hides one asks through the
          plain confirm (useTokenOperations). */}
      <ConfirmDeleteDialog
        open={!!ops.pendingStructural}
        onOpenChange={(o) => {
          if (!o) ops.cancelPendingStructural();
        }}
        title={
          ops.pendingStructural?.kind === 'merge'
            ? t('Merge words?')
            : ops.pendingStructural?.kind === 'sentence-split'
              ? t('Split sentence?')
              : t('Split word?')
        }
        confirmLabel={ops.pendingStructural?.kind === 'merge' ? t('Merge') : t('Split')}
        onConfirm={() => ops.confirmPendingStructural()}
      >
        {ops.pendingStructural?.kind === 'sentence-split' ? (
          <SentenceSplitWords loss={ops.pendingStructural} />
        ) : (
          <p>
            <LossWords
              verb={ops.pendingStructural?.kind === 'merge' ? 'merge' : 'split'}
              name={ops.pendingStructural?.label}
              loss={ops.pendingStructural}
            />{' '}
            {ops.pendingStructural?.kind === 'merge'
              ? t('Other word-level annotations are joined.')
              : t('Word-level annotations are unchanged.')}
          </p>
        )}
      </ConfirmDeleteDialog>

      {/* Destructive re-tokenize confirm: a tokenizer service run on a
          single-sentence document resets the sentence partition, discarding the
          existing analysis. Only opens when there's something to lose. */}
      <ConfirmDeleteDialog
        open={!!ops.pendingTokenize}
        onOpenChange={(o) => {
          if (!o) ops.cancelPendingTokenize();
        }}
        title={t('Re-tokenize document?')}
        confirmLabel={t('Re-tokenize')}
        onConfirm={() => ops.confirmPendingTokenize()}
      >
        <p>
          {ops.pendingTokenize?.links
            ? tx(
                'Re-tokenizing re-segments this document, discarding <strong>{a, plural, one {# existing annotation} other {# existing annotations}} and {l, plural, one {# vocabulary link} other {# vocabulary links}}</strong> (word, morpheme, and sentence level).',
                { a: ops.pendingTokenize.annotations || 0, l: ops.pendingTokenize.links, strong },
              )
            : ops.pendingTokenize?.annotations
              ? tx(
                  'Re-tokenizing re-segments this document, discarding <strong>{a, plural, one {# existing annotation} other {# existing annotations}}</strong> (word, morpheme, and sentence level).',
                  { a: ops.pendingTokenize.annotations, strong },
                )
              : t('Re-tokenizing re-segments this document.')}
          {ops.pendingTokenize?.cut ? (
            <>
              {' '}
              {ops.pendingTokenize.annotations || ops.pendingTokenize.links
                ? tx(
                    'New sentence breaks delete up to <strong>{n, plural, one {# more annotation} other {# more annotations}}</strong>.',
                    { n: ops.pendingTokenize.cut, strong },
                  )
                : tx(
                    'New sentence breaks delete up to <strong>{n, plural, one {# annotation} other {# annotations}}</strong>.',
                    { n: ops.pendingTokenize.cut, strong },
                  )}
            </>
          ) : null}
        </p>
      </ConfirmDeleteDialog>
    </TooltipProvider>
  );
}

// "Deleting “kai” deletes 3 annotations on it, and shortens 1 vocabulary
// link." What a delete, split or merge takes, by count only, on whatever layer
// it lies, as one sentence per verb and per what it takes. A split keeps the
// word itself, so what it deletes is under it. A merge also drops the
// orthography values of all but the first word.
const LOSS_SENTENCES = {
  delete: {
    both: msg(
      'Deleting <strong>“{name}”</strong> deletes <strong>{gone}</strong> on it, and shortens <strong>{cut}</strong>.',
    ),
    gone: msg('Deleting <strong>“{name}”</strong> deletes <strong>{gone}</strong> on it.'),
    cut: msg('Deleting <strong>“{name}”</strong> shortens <strong>{cut}</strong>.'),
    none: msg('Deleting <strong>“{name}”</strong>.'),
  },
  merge: {
    both: msg(
      'Merging <strong>“{name}”</strong> deletes <strong>{gone}</strong> of these words, and shortens <strong>{cut}</strong>.',
    ),
    gone: msg('Merging <strong>“{name}”</strong> deletes <strong>{gone}</strong> of these words.'),
    cut: msg('Merging <strong>“{name}”</strong> shortens <strong>{cut}</strong>.'),
    none: msg('Merging <strong>“{name}”</strong>.'),
  },
  split: {
    both: msg(
      'Splitting <strong>“{name}”</strong> deletes <strong>{gone}</strong> under this word, and shortens <strong>{cut}</strong>.',
    ),
    gone: msg(
      'Splitting <strong>“{name}”</strong> deletes <strong>{gone}</strong> under this word.',
    ),
    cut: msg('Splitting <strong>“{name}”</strong> shortens <strong>{cut}</strong>.'),
    none: msg('Splitting <strong>“{name}”</strong>.'),
  },
};
function LossWords({ verb, name, loss }) {
  const gone = lossPhrase(loss || {});
  const cut = lossPhrase(loss?.shortened || {});
  const which = gone && cut ? 'both' : gone ? 'gone' : cut ? 'cut' : 'none';
  return tx(LOSS_SENTENCES[verb][which], { name, gone, cut, strong });
}

// The body of the sentence split confirmation: what the split deletes, then
// the multi-word expressions it hides or shows in part (H6-2), which it does
// not delete.
export function SentenceSplitWords({ loss }) {
  const gone = lossPhrase(loss || {});
  return (
    <>
      {gone ? (
        <p>
          {tx(
            '{n, plural, one {Splitting the sentence here deletes <strong>{gone}</strong> that crosses the new break.} other {Splitting the sentence here deletes <strong>{gone}</strong> that cross the new break.}}',
            { n: (loss.annotations || 0) + (loss.links || 0), gone, strong },
          )}
        </p>
      ) : null}
      {mweSplitNotes(loss).map(({ key, n, message }) => (
        <p key={key}>{tx(message, { n, strong })}</p>
      ))}
    </>
  );
}

// The row takes the document's direction, so an Arabic sentence reads from
// the right with its number and merge button at its start.
export function SentenceComponent({
  sentence,
  ops,
  index,
  drag,
  setDrag,
  dragRef,
  readOnly = false,
  dir,
}) {
  const handleMerge = async () => {
    await ops.mergeSentence(sentence.id);
  };

  const preview = (
    <div style={{ position: 'relative' }}>
      <div className="sentence-content sentence-content--preview">
        {sentence.pieces.map((p) => p.content).join('')}
      </div>
      <div className="blur-overlay" />
    </div>
  );
  return (
    <Lazy
      className="sentence-row"
      contentPreview={preview}
      data-sentence-id={sentence.id}
      data-place={sentence.id}
      data-place-at={index}
      dir={dir}
    >
      <div>
        {/* Sentence number */}
        <div className="text-xs text-muted-foreground sentence-number">{index + 1}</div>

        {/* Merge-with-previous button (not on first sentence) */}
        {index > 0 && !readOnly && (
          <div className="merge-button">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={handleMerge}
                  aria-label={t('Merge with above')}
                  className="merge-icon inline-flex items-center justify-center rounded-sm h-5 w-5 text-muted-foreground"
                >
                  <ChevronUp className="h-3 w-3" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t('Merge with above')}</TooltipContent>
            </Tooltip>
          </div>
        )}

        {/* Sentence content */}
        <div className="sentence-content">
          {sentence.pieces.map((piece, pieceIndex) =>
            piece.isToken ? (
              <TokenComponent
                key={piece.id}
                sentence={sentence}
                piece={piece}
                pieceIndex={pieceIndex}
                ops={ops}
                drag={drag}
                setDrag={setDrag}
                dragRef={dragRef}
                readOnly={readOnly}
              />
            ) : (
              <span
                key={`${piece.begin}-${piece.end}`}
                className="untokenized"
                onMouseUp={readOnly ? undefined : (e) => ops.createTokenFromSelection(e, piece)}
                title={readOnly ? t('Untokenized text') : t('Select text to create token')}
                style={{ cursor: readOnly ? 'default' : 'text' }}
              >
                {piece.content}
              </span>
            ),
          )}
        </div>
      </div>
    </Lazy>
  );
}

// Where Ctrl+click on a word starts a sentence: before the word and the plain
// text that touches it, so an opening quote or ¿ goes with it. Text that also
// touches the word before (a full stop with no space after it) stays with that
// word. Null when nothing but space comes before it in its sentence.
const sentenceStartAt = (pieces, index) => {
  const before = pieces
    .slice(0, index)
    .map((p) => p.content)
    .join('');
  const gap = index > 0 && !pieces[index - 1].isToken ? pieces[index - 1].content : '';
  let marks = gap.match(/\S*$/u)[0];
  if (marks === gap && index > 1) marks = '';
  if (before.slice(0, before.length - marks.length).trim() === '') return null;
  return pieces[index].begin - cpLength(marks);
};

export function TokenComponent({
  ops,
  sentence,
  piece,
  pieceIndex,
  drag,
  setDrag,
  dragRef,
  readOnly = false,
}) {
  const { doc, goToTab } = useDocumentCtx();
  const [isSplitting, setIsSplitting] = useState(false);
  const isDraggingHere = drag?.sentenceId === sentence.id;
  const isSelected = isDraggingHere && drag.selectedTokenIds.has(piece.id);

  const handleClick = async (e) => {
    // Alt+click: the same word on the Analyze tab, where Alt+click on a word
    // comes back here. (A double-click could not do this: the first click
    // replaces the word with the splitter and the second lands on that.) The
    // word was recorded on mousedown, so all that is left is to go there.
    // Works read-only too, since it changes nothing.
    if (e.altKey) {
      e.preventDefault();
      goToTab('analyze');
      return;
    }
    // Read the ref (not the closure) so a trailing click after a press sees the
    // drag already cleared by the global mouseup handler.
    if (readOnly || dragRef.current) return;

    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      await splitHere();
      return;
    }

    if (lettersOf(piece.content).length > 1) {
      setIsSplitting(true);
    }
  };

  const handleMouseDown = (e) => {
    if (e.button !== 0) return;
    // The last word pressed here is where the Analyze tab opens next, whether
    // by Shift+click or by the tab itself: the island reads this handoff when
    // it mounts, and a tab switch mounts it. The same one search click-through
    // writes, so the landing (page, scroll, flash, caret) is the same one.
    try {
      analyzeFocus.write({
        docId: doc.id,
        sentenceId: sentence.id,
        begin: piece.begin,
        level: 'word',
      });
    } catch {
      /* noop */
    }
    if (readOnly) return;
    e.preventDefault();
    setDrag({
      sentenceId: sentence.id,
      startToken: { id: piece.id, begin: piece.begin, end: piece.end },
      selectedTokenIds: new Set([piece.id]),
    });
  };

  const handleMouseEnter = () => {
    const d = dragRef.current;
    if (readOnly || !d || d.sentenceId !== sentence.id || !d.startToken) return;

    const minBegin = Math.min(d.startToken.begin, piece.begin);
    const maxEnd = Math.max(d.startToken.end, piece.end);
    const newSelectedIds = new Set();
    sentence.pieces.forEach((p) => {
      if (p.isToken && p.begin >= minBegin && p.end <= maxEnd) newSelectedIds.add(p.id);
    });
    setDrag({ ...d, selectedTokenIds: newSelectedIds });
  };

  const splitHere = async () => {
    const at = sentenceStartAt(sentence.pieces, pieceIndex);
    if (at !== null) await ops.splitSentence(at);
  };

  const handleRightClick = async (e) => {
    e.preventDefault();
    if (readOnly) return;
    // A Mac sends Ctrl+click as this event, and no click.
    if (e.ctrlKey) {
      await splitHere();
      return;
    }
    await ops.deleteToken(piece.id);
  };

  if (isSplitting && !readOnly) {
    return <TokenSplitter ops={ops} token={piece} close={() => setIsSplitting(false)} />;
  }

  return (
    <span
      onClick={handleClick}
      onMouseDown={handleMouseDown}
      onMouseEnter={handleMouseEnter}
      onContextMenu={handleRightClick}
      className={`token ${isSelected ? 'token-selected' : ''} ${isDraggingHere ? 'token-dragging' : ''}`}
      data-begin={piece.begin}
      style={{ cursor: readOnly ? 'default' : isDraggingHere ? 'grabbing' : 'pointer' }}
    >
      {piece.content}
    </span>
  );
}

// The letters of a word the splitter offers points between, by a fixed rule
// over code points (REV-HFT-2): no point before a combining mark, U+200D
// (ZWJ) or a variation selector, and none after U+200D. So a letter keeps
// its marks and an emoji sequence stays whole, while an Indic compound can
// still be split after a virama. A flag's two regional indicators and a
// skin-tone modifier are neither, so a point is offered between them. Each
// letter carries the code-point offset of its last code point in the word,
// which is what splitToken takes for a split after it.
const joinsBefore = (cp) => {
  const n = cp.codePointAt(0);
  return (
    /\p{M}/u.test(cp) ||
    n === 0x200d ||
    (n >= 0xfe00 && n <= 0xfe0f) ||
    (n >= 0xe0100 && n <= 0xe01ef)
  );
};
const lettersOf = (content) => {
  const letters = [];
  let prev = null;
  Array.from(content || '').forEach((cp, i) => {
    if (letters.length && (joinsBefore(cp) || prev === '\u200d')) {
      const last = letters[letters.length - 1];
      last.text += cp;
      last.last = i;
    } else {
      letters.push({ text: cp, last: i });
    }
    prev = cp;
  });
  return letters;
};

// Token splitter: click between two letters to split the word there.
function TokenSplitter({ ops, token, close }) {
  async function handleTokenSplit(e, wordOffset) {
    e.stopPropagation();
    close();
    await ops.splitToken(token.id, wordOffset);
  }

  // Escape closes it, wherever focus is: it is open while the pointer rests
  // on the word, and a pointer left there kept it up.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [close]);

  // The letters are boxes in a flex row, which orders them by its direction,
  // so the box takes the word's own: a Latin word or a number in an Arabic
  // sentence reads left to right, as it does in the row around it.
  const letters = lettersOf(token.content);
  return (
    <span className="splitter-box" dir="auto" onMouseLeave={close}>
      {letters.map((letter, index) => (
        <div key={token.begin + letter.last} className="splitter-char-container">
          <span className="splitter-char">{letter.text}</span>
          {index < letters.length - 1 && (
            <div className="splitter-split-point" onClick={(e) => handleTokenSplit(e, letter.last)}>
              <Scissors className="splitter-icon" size={12} />
            </div>
          )}
        </div>
      ))}
    </span>
  );
}
