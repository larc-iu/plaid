// Subtitles: SubRip (.srt) and WebVTT (.vtt), one cue per time-aligned
// segment, in time order.
//
//   SubRip                           WebVTT
//   1                                WEBVTT
//   00:00:01,250 --> 00:00:03,500
//   perros corren.                   00:00:01.250 --> 00:00:03.500
//                                    <v Ana>perros corren.
//
// WHAT A CUE IS. Only alignment segments carry times in Plaid, so a cue is a
// segment. Its text is the segment's text, or, when a sentence field is
// chosen, the field's value on every sentence the segment's text overlaps,
// joined by a space. A sentence holding two segments therefore shows its
// translation under both, and a segment over two sentences shows both
// translations.
//
// WHAT IS LEFT OUT, and counted: a segment with no time, one whose time is
// no length once written to the millisecond, one with no text to show, and a
// sentence that no segment touches.
// A document with no segments at all is written empty, with a warning.
// Overlapping cues are written as they are: both formats allow them, and
// that is how two people talking at once are shown.
//
// LINES. A cue is one line here. A line break inside the text becomes a
// space, as in the TextGrid export, since a blank line would end the cue.
//
// SPEAKERS, when asked: SubRip has no place for one, so it is written before
// the text as "Ana: ". WebVTT has the voice tag, "<v Ana>". An option left
// unset takes the format's default (FORMATS below): off for SubRip, since
// its import reads "Ana: " back as text, and on for WebVTT, whose voice
// comes back as the speaker.
//
// ESCAPING. WebVTT text may not hold a bare "&" or "<", and a ">" is escaped
// too, so the text can never hold "-->". SubRip has no escapes at all: what
// looks like a tag ("<i>", "{\an8}") is written as it is, and a player reads
// it as one.
//
// UTF-8 with no byte order mark: the export writes a string, and the zip and
// the download encode it so.
//
// Pure functions: no DOM, no client.

import { hasValidTimes } from '../domain/alignmentTimes.js';
import { message } from '../../messages.js';

// Every line break, and the whitespace around it, as one space.
const oneLine = (s) =>
  String(s ?? '')
    .replace(/[ \t]*[\n\v\f\r\u0085\u2028\u2029]+[ \t]*/g, ' ')
    .trim();

/** WebVTT cue text and voice names: "&", "<" and ">" as character references. */
export const vttEscape = (s) =>
  oneLine(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** SubRip cue text: one line, nothing escaped, since SubRip has no escapes. */
export const srtEscape = (s) => oneLine(s);

const pad = (n, width = 2) => String(n).padStart(width, '0');

/** Milliseconds as "HH:MM:SS<sep>mmm", hours always written. */
export const cueTime = (ms, sep) => {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor(ms / 60000) % 60;
  const s = Math.floor(ms / 1000) % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(ms % 1000, 3)}`;
};

// `speaker` is the format's default for the speaker option, the one place
// it is decided: a new preset stores it, and the writer and the export screen
// take it where the option is unset.
const FORMATS = {
  srt: {
    speaker: false,
    sep: ',',
    text: (text, speaker) => srtEscape(speaker ? `${speaker}: ${text}` : text),
    head: [],
  },
  vtt: {
    speaker: true,
    sep: '.',
    text: (text, speaker) =>
      speaker ? `<v ${vttEscape(speaker)}>${vttEscape(text)}` : vttEscape(text),
    head: ['WEBVTT', ''],
  },
};

/**
 * The cues of one document: [{beginMs, endMs, text, speaker, at}] in time
 * order, text unescaped, `at` where the segment starts in the text.
 * `options.sentField` names the sentence field to write instead of the
 * baseline, and `context.onWarning` hears what was left out.
 */
function subtitleCues(igtDoc, options = {}, context = {}) {
  const { onWarning = null } = context;
  const body = [...(igtDoc.body ?? '')];
  const field = options.sentField || null;
  const sentences = igtDoc.sortedSentences || [];
  const segments = igtDoc.alignmentTokens || [];
  const touch = (s, seg) => s.begin < seg.end && s.end > seg.begin;
  const bodyText = (t) => oneLine(body.slice(t.begin, t.end).join(''));
  const textOf = (seg) => {
    if (!field) return bodyText(seg);
    return sentences
      .filter((s) => touch(s, seg))
      .map((s) => oneLine(s.annotations?.[field]?.value))
      .filter((v) => v !== '')
      .join(' ');
  };

  let untimed = 0;
  let empty = 0;
  let textless = 0;
  const cues = [];
  for (const seg of segments) {
    // A negative time is no time a subtitle can hold.
    if (!hasValidTimes(seg) || seg.metadata.timeBegin < 0) {
      untimed += 1;
      continue;
    }
    const beginMs = Math.round(seg.metadata.timeBegin * 1000);
    const endMs = Math.round(seg.metadata.timeEnd * 1000);
    if (endMs <= beginMs) {
      empty += 1;
      continue;
    }
    const text = textOf(seg);
    if (!text) {
      textless += 1;
      continue;
    }
    const speaker =
      options.speaker && typeof seg.metadata.speaker === 'string'
        ? oneLine(seg.metadata.speaker)
        : '';
    cues.push({ beginMs, endMs, text, speaker, at: seg.begin });
  }
  cues.sort((a, b) => a.beginMs - b.beginMs || a.endMs - b.endMs || a.at - b.at);

  if (onWarning) {
    if (!segments.length) {
      onWarning(message('The document has no segments. Its subtitle file is empty.'));
    } else {
      const n = sentences.filter(
        (s) =>
          (field ? oneLine(s.annotations?.[field]?.value) : bodyText(s)) !== '' &&
          !segments.some((seg) => touch(s, seg)),
      ).length;
      if (n) {
        onWarning(
          message(
            '{n, plural, one {# sentence with no segment was left out.} other {# sentences with no segment were left out.}}',
            { n },
          ),
        );
      }
    }
    if (untimed) {
      onWarning(
        message(
          '{n, plural, one {# segment with no time was left out.} other {# segments with no time were left out.}}',
          { n: untimed },
        ),
      );
    }
    if (empty) {
      onWarning(
        message(
          '{n, plural, one {# segment shorter than a millisecond was left out.} other {# segments shorter than a millisecond were left out.}}',
          { n: empty },
        ),
      );
    }
    if (textless) {
      onWarning(
        field
          ? message(
              '{n, plural, one {# segment with no {field} was left out.} other {# segments with no {field} were left out.}}',
              { n: textless, field },
            )
          : message(
              '{n, plural, one {# segment with no text was left out.} other {# segments with no text were left out.}}',
              { n: textless },
            ),
      );
    }
  }
  return cues;
}

/**
 * One IGT document as subtitles. `format` is 'srt' or 'vtt'.
 *
 * options: { sentField, speaker }. sentField null writes the baseline, and
 * speaker unset is the format's default.
 * context: { onWarning }.
 */
export function buildSubtitles(igtDoc, format, options = {}, context = {}) {
  const f = FORMATS[format];
  const lines = [...f.head];
  const speaker = options.speaker ?? f.speaker;
  subtitleCues(igtDoc, { ...options, speaker }, context).forEach((cue, i) => {
    if (format === 'srt') lines.push(String(i + 1));
    lines.push(
      `${cueTime(cue.beginMs, f.sep)} --> ${cueTime(cue.endMs, f.sep)}`,
      f.text(cue.text, cue.speaker),
      '',
    );
  });
  return lines.join('\n') + (lines.length && lines.at(-1) !== '' ? '\n' : '');
}

/** A fresh preset's options for `format`: the baseline, the format's speaker default, the recording. */
export const defaultSubtitleOptions = (format) => ({
  sentField: null,
  speaker: FORMATS[format].speaker,
  includeMedia: true,
});
