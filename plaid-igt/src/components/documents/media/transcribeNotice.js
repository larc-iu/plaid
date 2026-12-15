import { t } from '@ui/lib/i18n.js';
// What a finished Transcribe says, from the counts the service reports
// (`segmentsAdded`, `segmentsSkipped`). A run that added nothing, every
// segment it heard overlapping one already here (a second press, say), says
// so instead of "Transcription complete" (REV-N5-APPS R6), and a recording
// with no speech in it (`reason: 'no-speech'`, R23) says that. A run inside
// the proposed segments also counts those it heard nothing in
// (`segmentsEmpty`) and those shorter than a second it did not hear
// (`segmentsShort`), and a trained model those longer than it can transcribe
// (`segmentsLong`). All stay proposals. A service that reports no counts
// gets the fixed copy (null).
//
// A run replaces the machine segments nobody has checked that it hears
// again. It counts those (`segmentsReplaced`), the segments a person made,
// checked or annotated that it left alone (`segmentsKept`, which the
// service's Overwrite option replaces), those it could not take out without
// changing the text beside them (`segmentsTangled`) and those it heard as
// they stand (`segmentsUnchanged`). A heard segment over a kept or tangled
// one is left out and counted in `segmentsSkipped` too. Where the machine
// text under it went for another heard segment, that stretch now has no
// text (`segmentsGaps`). The overlap sentence is said only when kept or tangled
// segments do not explain it.
//
// The message is whole sentences, each a message of its own, one per count
// that is not zero.
const count = (result, key) => (Number.isInteger(result?.[key]) ? result[key] : 0);

const joinSentences = (sentences) => sentences.filter(Boolean).join(' ');

export function transcribeNotice(result) {
  const empty = count(result, 'segmentsEmpty');
  const short = count(result, 'segmentsShort');
  const long = count(result, 'segmentsLong');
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
  const longSentence = long
    ? t(
        'Skipped {long, plural, one {# proposed segment} other {# proposed segments}} longer than the model can transcribe.',
        { long },
      )
    : null;
  if (result?.reason === 'no-speech') {
    return {
      level: 'warning',
      title: t('Nothing to transcribe'),
      message:
        short || long
          ? joinSentences([emptySentence, shortSentence, longSentence])
          : empty
            ? t('No speech found in the proposed segments.')
            : t('No speech found in the recording.'),
    };
  }
  const added = result?.segmentsAdded;
  if (!Number.isInteger(added)) return null;
  const skipped = count(result, 'segmentsSkipped');
  const replaced = count(result, 'segmentsReplaced');
  const kept = count(result, 'segmentsKept');
  const tangled = count(result, 'segmentsTangled');
  const unchanged = count(result, 'segmentsUnchanged');
  const gaps = count(result, 'segmentsGaps');
  const leftAlone = [
    kept
      ? t(
          'Left {kept, plural, one {# segment} other {# segments}} alone that a person made, checked or annotated, or whose sentence holds other text (“Replace segments a person made, checked or annotated” replaces {kept, plural, one {it} other {them}}).',
          { kept },
        )
      : null,
    tangled
      ? t(
          'Left {tangled, plural, one {# segment} other {# segments}} alone that cannot be taken out without changing the text beside {tangled, plural, one {it} other {them}}.',
          { tangled },
        )
      : null,
    gaps
      ? t(
          '{gaps, plural, one {# stretch beside a kept segment now has} other {# stretches beside kept segments now have}} no text.',
          { gaps },
        )
      : null,
    unchanged
      ? t(
          'Kept {unchanged, plural, one {# segment that came} other {# segments that came}} out the same.',
          { unchanged },
        )
      : null,
  ];
  const overlapExplained = kept > 0 || tangled > 0;
  if (added === 0) {
    return {
      level: 'warning',
      title: t('Nothing new to transcribe'),
      message: joinSentences([
        overlapExplained || unchanged
          ? null
          : skipped
            ? t('Every segment heard overlaps one already here.')
            : t('No speech was added to the transcript.'),
        ...leftAlone,
        emptySentence,
        shortSentence,
        longSentence,
      ]),
    };
  }
  return {
    level: 'success',
    title: t('Transcription complete'),
    message: joinSentences([
      t('Added {added, plural, one {# segment} other {# segments}}.', { added }),
      replaced
        ? t('Replaced {replaced, plural, one {# segment} other {# segments}} already here.', {
            replaced,
          })
        : null,
      ...leftAlone,
      skipped && !overlapExplained
        ? t(
            'Skipped {skipped, plural, one {# segment that overlaps} other {# segments that overlap}} segments already here.',
            { skipped },
          )
        : null,
      emptySentence,
      shortSentence,
      longSentence,
    ]),
  };
}
