import { t } from '@ui/lib/i18n.js';
// What a finished Transcribe says, from the counts the service reports
// (`segmentsAdded`, `segmentsSkipped`). A run that added nothing, every
// segment it heard overlapping one already here (a second press, say), says
// so instead of "Transcription complete" (REV-N5-APPS R6), and a recording
// with no speech in it (`reason: 'no-speech'`, R23) says that. A run inside
// the proposed segments also counts those it heard nothing in
// (`segmentsEmpty`), which stay proposals. A service that reports no counts
// gets the fixed copy (null).
export function transcribeNotice(result) {
  const empty = Number.isInteger(result?.segmentsEmpty) ? result.segmentsEmpty : 0;
  if (result?.reason === 'no-speech') {
    return {
      level: 'warning',
      title: t('Nothing to transcribe'),
      message: empty
        ? t('No speech found in the proposed segments.')
        : t('No speech found in the recording.'),
    };
  }
  const added = result?.segmentsAdded;
  if (!Number.isInteger(added)) return null;
  const skipped = Number.isInteger(result?.segmentsSkipped) ? result.segmentsSkipped : 0;
  if (added === 0) {
    return {
      level: 'warning',
      title: t('Nothing new to transcribe'),
      message:
        skipped && empty
          ? t(
              'Every segment heard overlaps one already here. No speech found in {empty, plural, one {# proposed segment} other {# proposed segments}}.',
              { empty },
            )
          : skipped
            ? t('Every segment heard overlaps one already here.')
            : t('No speech was added to the transcript.'),
    };
  }
  let message;
  if (skipped && empty) {
    message = t(
      'Added {added, plural, one {# segment} other {# segments}}. Skipped {skipped, plural, one {# segment that overlaps} other {# segments that overlap}} segments already here. No speech found in {empty, plural, one {# proposed segment} other {# proposed segments}}.',
      { added, skipped, empty },
    );
  } else if (skipped) {
    message = t(
      'Added {added, plural, one {# segment} other {# segments}}. Skipped {skipped, plural, one {# segment that overlaps} other {# segments that overlap}} segments already here.',
      { added, skipped },
    );
  } else if (empty) {
    message = t(
      'Added {added, plural, one {# segment} other {# segments}}. No speech found in {empty, plural, one {# proposed segment} other {# proposed segments}}.',
      { added, empty },
    );
  } else {
    message = t('Added {added, plural, one {# segment} other {# segments}}.', { added });
  }
  return { level: 'success', title: t('Transcription complete'), message };
}
