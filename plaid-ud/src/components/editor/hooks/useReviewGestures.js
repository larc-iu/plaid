import { useCallback, useRef, useEffect } from 'react';
import {
  adjacentWord,
  findWord,
  markedFields,
  nextReviewWord,
  wordHasDiscardable,
  wordHasMaterial,
} from '../../../domain/reviewTargets.js';
import { isEnter } from '@ui/lib/chords.js';

// The review gestures, owned at document level because every one of them can
// cross a sentence boundary and a SentenceRow only knows its own sentence:
//
//   Ctrl/Cmd+Enter      accept this word's proposal, then move to the next word
//   Ctrl/Cmd+Backspace  discard it, then move to the next word
//   Ctrl/Cmd+Shift+↑/↓  jump to the previous / next word that still needs a look
//
// Every cell's input carries the id `${tokenId}-${field}`, so the gesture reads
// its target off the event rather than off document.activeElement: the cell's
// own Enter handler may already have blurred by the time this bubbling handler
// runs.

// A beat between the write and the hop, so the mark going away is visible
// before the browser scrolls the next cell into view. Anything the reader does
// during it flushes it: holding the chord down must not stack delays, and a
// character typed in the window belongs to the cell being moved to.
const ADVANCE_BEAT_MS = 200;

export function useReviewGestures({ sentences, doc, readOnly, visibleFields, revealSentence }) {
  const beatRef = useRef(null);
  const rafRef = useRef(null);

  const cancelPending = useCallback(() => {
    if (beatRef.current) {
      clearTimeout(beatRef.current.timer);
      const { run } = beatRef.current;
      beatRef.current = null;
      run();
    }
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      if (beatRef.current) clearTimeout(beatRef.current.timer);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  // Focus `${tokenId}-${field}`, turning to the sentence's page and scrolling
  // it into view. A sentence on the current page is in the DOM already, so the
  // first attempt lands it. One on another page exists only once the page turn
  // has rendered, so a miss is retried on the next frame and then given up on:
  // a sweep that dead-ends quietly is better than one that throws.
  const focusCell = useCallback(
    (sentenceId, tokenId, field) => {
      const land = () => {
        const row = document.querySelector(
          `[data-sentence-row="${CSS.escape(String(sentenceId))}"]`,
        );
        if (!row) return false;
        row.scrollIntoView({ block: 'center' });
        const el = document.getElementById(`${tokenId}-${field}`);
        if (!el) return false;
        el.focus();
        try {
          el.select?.();
        } catch {
          /* not a text input */
        }
        return true;
      };
      revealSentence?.(sentenceId);
      if (land()) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        land();
      });
    },
    [revealSentence],
  );

  // Which cell of `target` to land on: the first visible field that earned the
  // stop, else the row the caret is already in, else the first visible row.
  const landingField = useCallback(
    (tokenId, fromField) => {
      const visible = ['lemma', 'xpos', 'upos', 'feats'].filter((f) => visibleFields?.[f]);
      if (!visible.length) return null;
      const entry = findWord(sentences, tokenId);
      const marked = markedFields(entry, doc.writer.reviewable).filter((f) => visible.includes(f));
      if (marked.length) return marked[0];
      return visible.includes(fromField) ? fromField : visible[0];
    },
    [sentences, doc, visibleFields],
  );

  const hopToNextWord = useCallback(
    (tokenId, fromField) => {
      const next = adjacentWord(sentences, tokenId, 'next');
      if (!next) return;
      const field = landingField(next.tokenId, fromField);
      if (field) focusCell(next.sentenceId, next.tokenId, field);
    },
    [sentences, landingField, focusCell],
  );

  // Hop on from the cell a gesture was pressed in, a beat after its write has
  // landed. Only while the caret is still in that cell, asked now and again
  // when the beat is over: a slow answer must not take it from a cell the
  // person has gone on to.
  const hopFrom = useCallback(
    (cell, tokenId, field) => {
      if (document.activeElement !== cell) return;
      const run = () => {
        if (document.activeElement === cell) hopToNextWord(tokenId, field);
      };
      cancelPending();
      beatRef.current = {
        run,
        timer: setTimeout(() => {
          beatRef.current = null;
          run();
        }, ADVANCE_BEAT_MS),
      };
    },
    [cancelPending, hopToNextWord],
  );

  const onKeyDown = useCallback(
    (e) => {
      if (readOnly || !doc) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (!ctrl) {
        // Any other keystroke during the beat flushes it, so a character never
        // lands in the cell being left.
        if (beatRef.current) cancelPending();
        return;
      }

      // Ctrl/Cmd+Shift+↑/↓: the sweep. Reads the caret's word off the event
      // target, so it works from any cell.
      if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        // name-ok: DOM id, the cell ids this editor gives
        const m = /^(.*)-(lemma|xpos|upos|feats)$/.exec(e.target?.id || '');
        e.preventDefault();
        cancelPending();
        const dir = e.key === 'ArrowDown' ? 'next' : 'previous';
        const stop = nextReviewWord(sentences, doc.writer.reviewable, m?.[1] ?? null, dir);
        if (!stop) return;
        const field = landingField(stop.tokenId, m?.[2]);
        if (field) focusCell(stop.sentenceId, stop.tokenId, field);
        return;
      }

      // name-ok: DOM id, the cell ids this editor gives
      const m = /^(.*)-(lemma|xpos|upos|feats)$/.exec(e.target?.id || '');
      if (!m) return;
      const [, tokenId, field] = m;
      const cell = e.target;

      if (isEnter(e)) {
        e.preventDefault();
        cancelPending();
        // Nothing to accept: hold position. A hop with no visible change reads
        // exactly like a confirmation that never happened.
        if (!wordHasMaterial(sentences, tokenId, doc.writer.reviewable)) return;
        // A confirm that did not land (refused, or after a conflict refused unsent)
        // resolves false, and hopping anyway carries the reader past a word
        // that was never confirmed. During a held-down sweep that is every
        // second word.
        doc.confirmTokens([tokenId]).then((ok) => {
          if (ok) hopFrom(cell, tokenId, field);
        });
        return;
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        // Claimed only over an UNTOUCHED input: with text typed and not yet
        // saved this chord is the browser's own delete-a-word, and taking it
        // would drop what was typed. `data-orig` is what the cell shows at
        // rest, which for a lemma with no lemma yet is the token's own form.
        if (cell.value !== (cell.dataset.orig ?? '')) return;
        e.preventDefault();
        cancelPending();
        // Discard takes MACHINE material only, whoever is looking, so the
        // "anything to do" test is that and not the writer's review scope.
        if (!wordHasDiscardable(sentences, tokenId)) return;
        doc.discardTokens([tokenId]).then((ok) => {
          if (ok) hopFrom(cell, tokenId, field);
        });
      }
    },
    [readOnly, doc, sentences, landingField, focusCell, hopFrom, cancelPending],
  );

  return onKeyDown;
}
