import { t } from '@ui/lib/i18n.js';
// What a finished Transcribe says, from the counts the service reports
// (`segmentsAdded`, `segmentsSkipped`). A run that added nothing, every
// segment it heard overlapping one already here (a second press, say), says
// so instead of "Transcription complete" (REV-N5-APPS R6), and a recording
// with no speech in it (`reason: 'no-speech'`, R23) says that. A run inside
// the proposed segments also counts those it heard nothing in
// (`segmentsEmpty`) and those shorter than a second it did not hear
// (`segmentsShort`). Both stay proposals. A service that reports no counts
// gets the fixed copy (null).
//
// The message is whole sentences, each a message of its own, one per count
// that is not zero.
const count = (result, key) => (Number.isInteger(result?.[key]) ? result[key] : 0);

const joinSentences = (sentences) => sentences.filter(Boolean).join(' ');

export function transcribeNotice(result) {
  const empty = count(result, 'segmentsEmpty');
  const short = count(result, 'segmentsShort');
  const emptySentence = empty
    ? t(
        'No speech found in {empty, plural, one {# proposed segment} other {# proposed segments}}.',
        { empty },
      )
    : null;
  const shortSentence = short
    ? t(
        'Skipped {short, plural, one {# proposed segment} other {# proposed segments}} shorter than a second.',
        { short },
      )
    : null;
  if (result?.reason === 'no-speech') {
    return {
      level: 'warning',
      title: t('Nothing to transcribe'),
      message: short
        ? joinSentences([emptySentence, shortSentence])
        : empty
          ? t('No speech found in the proposed segments.')
          : t('No speech found in the recording.'),
    };
  }
  const added = result?.segmentsAdded;
  if (!Number.isInteger(added)) return null;
  const skipped = count(result, 'segmentsSkipped');
  if (added === 0) {
    return {
      level: 'warning',
      title: t('Nothing new to transcribe'),
      message: joinSentences([
        skipped
          ? t('Every segment heard overlaps one already here.')
          : t('No speech was added to the transcript.'),
        emptySentence,
        shortSentence,
      ]),
    };
  }
  return {
    level: 'success',
    title: t('Transcription complete'),
    message: joinSentences([
      t('Added {added, plural, one {# segment} other {# segments}}.', { added }),
      skipped
        ? t(
            'Skipped {skipped, plural, one {# segment that overlaps} other {# segments that overlap}} segments already here.',
            { skipped },
          )
        : null,
      emptySentence,
      shortSentence,
    ]),
  };
}
