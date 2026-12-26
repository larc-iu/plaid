import { useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@ui/components/ui/button';
import { Notice } from '@ui/components/shared/Notice.jsx';
import { Textarea } from '@ui/components/ui/textarea';
import { isEnter, isImeKey } from '@ui/lib/chords.js';
import { t } from '@ui/lib/i18n.js';
import { notifyWarning } from '@/utils/feedback';
import { useSentenceText } from './useSentenceText.js';

/**
 * The box a sentence's Edit text action opens over its words, holding the
 * sentence's own text. Enter saves and Escape cancels. It is drawn into
 * `host`, the place the island keeps for it in the sentence
 * (island/editor/sentenceText.js), and keeps what is typed while there is
 * none: the sentence is on another page, or a past version is on screen.
 *
 * While a save is on its way the box takes no typing, and the grid is
 * read-only until the server has said what became of the words. A person who
 * pressed Enter types on in the cell he came from, so the keys are kept, and
 * `onClosed` is told them (`{ key, shiftKey }`) for that cell to get.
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
  useLayoutEffect(takeFocus, [host]);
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
      <Textarea
        ref={boxRef}
        className="igt-sentence-text__box font-text"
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
      {edit.error && (
        <p role="alert" className="igt-sentence-text__error">
          <bdi>{edit.error}</bdi>
        </p>
      )}
      {edit.changedElsewhere && (
        <Notice tone="warning" role="alert">
          <bdi>{t('Changed elsewhere in the same passage.')}</bdi>
        </Notice>
      )}
      <div className="flex justify-end gap-2" dir="ltr">
        <Button
          variant="outline"
          size="sm"
          onMouseDown={keepFocus}
          onClick={cancel}
          disabled={edit.saving}
        >
          {t('Cancel')}
        </Button>
        <Button size="sm" onMouseDown={keepFocus} onClick={save} disabled={edit.saving || readOnly}>
          {edit.saving ? t('Saving…') : t('Save')}
        </Button>
      </div>
    </>,
    host,
  );
};
