import { useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { SENTENCE_ACTION } from '@ui/components/shared/sentenceActions.js';
import { isEnter, isImeKey } from '@ui/lib/chords.js';
import { t } from '@ui/lib/i18n.js';
import { notifyWarning } from '@/utils/feedback';
import { useSentenceText } from './useSentenceText.js';

const ACTION = `${SENTENCE_ACTION} disabled:cursor-default disabled:opacity-50`;

/**
 * The box in the bubble a sentence's Edit text action opens, holding the
 * sentence's own text. Enter saves and Escape cancels. It is drawn into
 * `host`, the place the island keeps for it in the sentence
 * (island/editor/sentenceText.js), and keeps what is typed while there is
 * none: the sentence is on another page. A past version put on screen drops
 * it, as the question before it says (useBaselineOperations).
 *
 * While a save is on its way the box takes no typing, and the grid is
 * read-only until the server has said what became of the words. A person who
 * pressed Enter types on in the cell he came from, so the keys are kept, and
 * `onClosed` is told them (`{ key, shiftKey }`) for that cell to get.
 *
 * `onDrawn` is called with the box in `host`, before it takes focus.
 *
 * `handleRef` gets `{ dirty, focus }`: whether the box holds text not saved,
 * and the caret put in it, now or as soon as it is drawn.
 */
export const SentenceTextBox = ({
  sentenceId,
  n: openedAs,
  host,
  readOnly,
  handleRef,
  onDrawn,
  onClosed,
}) => {
  const typedAhead = useRef([]);
  const edit = useSentenceText({
    id: sentenceId,
    n: openedAs,
    onClosed: () => onClosed(typedAhead.current),
  });
  const cancel = () => {
    typedAhead.current = [];
    edit.cancel();
  };
  const { n } = edit;
  const boxRef = useRef(null);

  // The caret at the end of the text, in the press that opens the box, for
  // the key that comes next.
  const wantsFocus = useRef(true);
  const takeFocus = () => {
    const box = boxRef.current;
    if (!box || !wantsFocus.current) return;
    wantsFocus.current = false;
    box.setSelectionRange(box.value.length, box.value.length);
    box.focus();
  };
  useLayoutEffect(() => {
    if (host) onDrawn?.();
    takeFocus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host]);
  useImperativeHandle(handleRef, () => ({
    dirty: edit.dirty || edit.saving,
    focus: () => {
      wantsFocus.current = true;
      takeFocus();
    },
  }));

  // Merged into another sentence or deleted by someone else: nowhere to save
  // to. A past version is another text, and says nothing of this one.
  const gone = edit.gone && !readOnly && !edit.saving;
  useEffect(() => {
    if (!gone) return;
    if (edit.dirty) {
      notifyWarning(t('Sentence {n} was removed elsewhere. The typed text is not saved.', { n }));
    }
    cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone]);

  // A press outside the bubble closes it, as it does any, unless that would
  // drop typed text.
  const pressOutside = useRef(null);
  pressOutside.current = (e) => {
    if (!host || edit.dirty || edit.saving || host.contains(e.target)) return;
    // Edit text of the same sentence goes back to the box.
    if (host.parentElement?.querySelector('.igt-text-edit')?.contains(e.target)) return;
    cancel();
  };
  useEffect(() => {
    const onPress = (e) => pressOutside.current(e);
    document.addEventListener('pointerdown', onPress, true);
    return () => document.removeEventListener('pointerdown', onPress, true);
  }, []);

  if (!host) return null;

  const save = () => {
    if (readOnly || edit.saving) return;
    typedAhead.current = [];
    edit.save();
  };
  // A character, and once there is one, the Enter or Tab that leaves the cell.
  const typeAhead = (e) => {
    const letter =
      [...e.key].length === 1 &&
      !e.metaKey &&
      (!e.ctrlKey || !!e.nativeEvent.getModifierState?.('AltGraph'));
    const leaves = isEnter(e) || e.key === 'Tab';
    if (!letter && !leaves) return;
    e.preventDefault();
    if (letter || (typedAhead.current.length && !e.repeat)) {
      typedAhead.current.push({ key: e.key, shiftKey: e.shiftKey });
    }
  };
  const onKeyDown = (e) => {
    edit.editLogHandlers.onKeyDown(e);
    if (isImeKey(e)) return;
    if (edit.saving) return typeAhead(e);
    if (isEnter(e)) {
      e.preventDefault();
      save();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    }
  };
  // A press of a button keeps focus in the box, for the keys that follow it.
  const keepFocus = (e) => e.preventDefault();

  return createPortal(
    <>
      <textarea
        ref={boxRef}
        className="igt-sentence-text__box font-text"
        dir="auto"
        aria-label={t('Text of sentence {n}', { n })}
        aria-invalid={edit.error ? 'true' : undefined}
        title={t('Enter to save, Esc to cancel')}
        rows={1}
        spellCheck={false}
        readOnly={readOnly || edit.saving}
        value={edit.text}
        {...edit.editLogHandlers}
        onKeyDown={onKeyDown}
        onChange={edit.handleTextChange}
      />
      <div className="igt-sentence-text__actions" dir="ltr">
        <button
          type="button"
          className={`igt-sentence-text__save ${ACTION}`}
          onMouseDown={keepFocus}
          onClick={save}
          disabled={edit.saving || readOnly}
        >
          {edit.saving ? t('Saving…') : t('Save')}
        </button>
        <button
          type="button"
          className={ACTION}
          onMouseDown={keepFocus}
          onClick={cancel}
          disabled={edit.saving}
        >
          {t('Cancel')}
        </button>
      </div>
      {edit.error && (
        <p role="alert" className="igt-sentence-text__note igt-sentence-text__error">
          <bdi>{edit.error}</bdi>
        </p>
      )}
      {edit.changedElsewhere && (
        <div className="igt-sentence-text__note">
          <Notice tone="warning" role="alert">
            <bdi>{t('Changed elsewhere in the same passage.')}</bdi>
          </Notice>
        </div>
      )}
    </>,
    host,
  );
};
