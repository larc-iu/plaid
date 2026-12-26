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
  const edit = useSentenceText({ id: sentenceId, n: openedAs, onClosed });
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
    edit.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone]);

  if (!host) return null;

  const save = () => {
    if (!readOnly && !edit.saving) edit.save();
  };
  const onKeyDown = (e) => {
    edit.editLogHandlers.onKeyDown(e);
    if (isImeKey(e)) return;
    if (isEnter(e)) {
      e.preventDefault();
      save();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (!edit.saving) edit.cancel();
    }
  };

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
        readOnly={readOnly}
        value={edit.text}
        {...edit.editLogHandlers}
        onKeyDown={onKeyDown}
        onChange={edit.handleTextChange}
      />
      {edit.error && (
        <p role="alert" className="igt-sentence-text__error">
          {edit.error}
        </p>
      )}
      {edit.changedElsewhere && (
        <Notice tone="warning" role="alert">
          {t('Changed elsewhere in the same passage.')}
        </Notice>
      )}
      <div className="flex justify-end gap-2" dir="ltr">
        <Button variant="outline" size="sm" onClick={edit.cancel} disabled={edit.saving}>
          {t('Cancel')}
        </Button>
        <Button size="sm" onClick={save} disabled={edit.saving || readOnly}>
          {edit.saving ? t('Saving…') : t('Save')}
        </Button>
      </div>
    </>,
    host,
  );
};
