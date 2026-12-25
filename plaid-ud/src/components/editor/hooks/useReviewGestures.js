import { useCallback, useRef, useEffect } from 'react';
import { flushSync } from 'react-dom';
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

// name-ok: DOM id, the cell ids this editor gives
const CELL_ID = /^(.*)-(lemma|xpos|upos|feats)$/;
const cellOf = (el) => {
  const m = CELL_ID.exec(el?.id || '');
  return m && { tokenId: m[1], field: m[2] };
};
const MODIFIERS = ['Control', 'Meta', 'Shift', 'Alt'];

export function useReviewGestures({ sentences, doc, readOnly, visibleFields, revealSentence }) {
  const beatRef = useRef(null);
  // The gesture whose write has not been answered yet, `{ cell, again }`. Any
  // other key takes it off, and then nothing hops: what is typed before the
  // answer goes in the cell the caret is in, all of it. `again` is a second
  // accept or discard pressed meanwhile, which is for the word hopped to.
  const waitingRef = useRef(null);

  const cancelPending = useCallback(() => {
    if (!beatRef.current) return;
    clearTimeout(beatRef.current.timer);
    const { run } = beatRef.current;
    beatRef.current = null;
    run();
  }, []);

  useEffect(
    () => () => {
      if (beatRef.current) clearTimeout(beatRef.current.timer);
    },
    [],
  );

  // Focus `${tokenId}-${field}`, turning to the sentence's page and scrolling
  // it into view. The page is drawn at once, so the caret is in the cell
  // before the next key: a cell looked for a frame later was not always there,
  // and the keys pressed until then went nowhere.
  const focusCell = useCallback(
    (sentenceId, tokenId, field) => {
      flushSync(() => revealSentence?.(sentenceId));
      const row = document.querySelector(`[data-sentence-row="${CSS.escape(String(sentenceId))}"]`);
      if (!row) return;
      row.scrollIntoView({ block: 'center' });
      const el = document.getElementById(`${tokenId}-${field}`);
      if (!el) return;
      el.focus();
      try {
        el.select?.();
      } catch {
        /* not a text input */
      }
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

  // Send a gesture's write for the word of `cell`, and hop once it has landed.
  // A write that did not land (refused, or after a conflict refused unsent)
  // resolves false, and hopping anyway carries the reader past a word that was
  // never confirmed. During a held-down sweep that is every second word.
  const send = useCallback(
    (write, cell, tokenId, field) => {
      const waiting = { cell, again: null };
      waitingRef.current = waiting;
      write([tokenId]).then((ok) => {
        if (waitingRef.current !== waiting) return;
        waitingRef.current = null;
        if (!ok) return;
        hopFrom(cell, tokenId, field);
        if (!waiting.again || document.activeElement !== cell) return;
        cancelPending();
        if (document.activeElement !== cell) actRef.current[waiting.again](document.activeElement);
      });
    },
    [hopFrom, cancelPending],
  );

  // What each gesture does to the word of a cell. This render's, for a press
  // acted on after others.
  const actRef = useRef(null);
  actRef.current = {
    // Nothing to accept: hold position. A hop with no visible change reads
    // exactly like a confirmation that never happened.
    accept: (cell) => {
      const at = cellOf(cell);
      if (!at || !wordHasMaterial(sentences, at.tokenId, doc.writer.reviewable)) return;
      send((ids) => doc.confirmTokens(ids), cell, at.tokenId, at.field);
    },
    // Discard takes MACHINE material only, whoever is looking, so the
    // "anything to do" test is that and not the writer's review scope.
    discard: (cell) => {
      const at = cellOf(cell);
      if (!at || !wordHasDiscardable(sentences, at.tokenId)) return;
      send((ids) => doc.discardTokens(ids), cell, at.tokenId, at.field);
    },
  };

  const onKeyDown = useCallback(
    (e) => {
      if (readOnly || !doc) return;
      const waiting = waitingRef.current;
      if (!MODIFIERS.includes(e.key)) waitingRef.current = null;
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
        const from = cellOf(e.target);
        e.preventDefault();
        cancelPending();
        const dir = e.key === 'ArrowDown' ? 'next' : 'previous';
        const stop = nextReviewWord(sentences, doc.writer.reviewable, from?.tokenId ?? null, dir);
        if (!stop) return;
        const field = landingField(stop.tokenId, from?.field);
        if (field) focusCell(stop.sentenceId, stop.tokenId, field);
        return;
      }

      const cell = e.target;
      if (!cellOf(cell)) return;
      const accepts = isEnter(e);
      if (!accepts && e.key !== 'Backspace' && e.key !== 'Delete') return;
      // Discard is claimed only over an UNTOUCHED input: with text typed and
      // not yet saved this chord is the browser's own delete-a-word, and taking
      // it would drop what was typed. `data-orig` is what the cell shows at
      // rest, which for a lemma with no lemma yet is the token's own form.
      if (!accepts && cell.value !== (cell.dataset.orig ?? '')) return;
      e.preventDefault();
      const gesture = accepts ? 'accept' : 'discard';
      if (waiting?.cell === cell) {
        waitingRef.current = waiting;
        if (!e.repeat) waiting.again = gesture;
        return;
      }
      const beating = !!beatRef.current;
      cancelPending();
      // Pressed in the beat, it is for the word just moved to. A held key's
      // repeat only moves there.
      const now = document.activeElement;
      const hopped = beating && now !== cell && !!cellOf(now);
      if (hopped && e.repeat) return;
      actRef.current[gesture](hopped ? now : cell);
    },
    [readOnly, doc, sentences, landingField, focusCell, cancelPending],
  );

  return onKeyDown;
}
