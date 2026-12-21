// Read one SubRip (.srt) or WebVTT (.vtt) file into the IR readEaf produces,
// so subtitles go through the ELAN import as a Praat TextGrid does: the same
// tier review, the same roles, the same build. Pure: text in, structures out.
//
// THE FILE. Both formats are blocks separated by blank lines. A cue block is
// an optional first line (SubRip's number, WebVTT's identifier), a time line
// "start --> end", and the text on the lines after it. The reading is the
// same for both and lenient in the same ways:
//
//   - a byte order mark is dropped, and CRLF and CR read as LF
//   - a time may leave out the hours ("01:02.500"), its fraction may have
//     fewer than three digits, and either "," or "." comes before it
//   - anything after the end time is cue settings, and is not read
//   - a .vtt without its WEBVTT line is read all the same. With one, the
//     header block it starts (YouTube's Kind and Language lines) is skipped.
//   - NOTE, STYLE and REGION blocks are skipped and counted
//   - a block with no time line is skipped and counted
//
// THE TEXT. A cue's lines are kept as lines here. The ELAN build makes one
// sentence of each cue, and a line break inside it becomes a space there, as
// for an .eaf or a TextGrid. Markup is stripped and the text inside it kept:
//
//   - WebVTT: every tag ("<i>", "<c.yellow>", "<00:00:01.000>"), then the
//     character references (&amp; &lt; &gt; &nbsp; &lrm; &rlm; and numeric).
//     The first voice tag's name ("<v Ana>") is the cue's speaker. A voice
//     with a class and no name ("<v.speaker1>") names nobody.
//   - SubRip: HTML-like tags ("<i>", "<font color=...>") and style marks
//     ("{\an8}"). SubRip has no speakers, and a "Name:" before the text is
//     kept as text, never guessed to be a speaker.
//
// Nothing else is changed. Rolling captions that repeat the line before (as
// YouTube writes them) come in as written, repeats and all. A cue that ends
// before it starts, overlapping cues, cues out of order and an empty cue are
// left to the build, which rules on them as for any .eaf.
//
// SPEAKERS. Cues with a speaker go on a tier "Subtitles@Speaker", the others
// on "Subtitles", so the build reads the speaker by the one name rule
// (settings.js tierName).

import { FormatError, message } from '../../../messages.js';

/** A subtitle file refused as it is read. */
export class SubtitleError extends FormatError {
  constructor(m) {
    super(m);
    this.name = 'SubtitleError';
  }
}

const TIER = 'Subtitles'; // i18n-ignore: a tier name, kept as data
const TYPE = 'Subtitles'; // i18n-ignore: a linguistic type name, kept as data

const LINGUISTIC_TYPES = Object.freeze({
  [TYPE]: { constraint: null, timeAlignable: true },
});

const TIME = /^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})\s*$/;

/** A subtitle time ("00:01:02,500", "01:02.5") in seconds, or null. */
export function parseCueTime(s) {
  const m = TIME.exec(s);
  if (!m) return null;
  const [, h, min, sec, frac] = m;
  return Number(h ?? 0) * 3600 + Number(min) * 60 + Number(sec) + Number(`0.${frac}`);
}

// "start --> end [settings]", or null.
function timeLine(line) {
  const at = line.indexOf('-->');
  if (at < 0) return null;
  const begin = parseCueTime(line.slice(0, at));
  const end = parseCueTime(
    line
      .slice(at + 3)
      .trim()
      .split(/\s+/)[0] ?? '',
  );
  return begin === null || end === null ? null : { begin, end };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', nbsp: '\u00a0', lrm: '\u200e', rlm: '\u200f' };

const decodeEntities = (s) =>
  s.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));/g, (all, dec, hex, name) => {
    if (dec || hex) {
      const cp = dec ? Number(dec) : parseInt(hex, 16);
      // A surrogate, or a control character other than tab, is no character
      // of text, so its reference stays as written.
      const control = (cp < 0x20 && cp !== 0x09) || (cp >= 0x7f && cp <= 0x9f);
      const surrogate = cp >= 0xd800 && cp <= 0xdfff;
      return cp > 0 && cp <= 0x10ffff && !control && !surrogate ? String.fromCodePoint(cp) : all;
    }
    return ENTITIES[name] ?? all;
  });

// No pattern here crosses a "<", so an unclosed one cannot make it slow.
const VOICE = /<v(?:\.[^\s<>]*)?(?:[ \t]+([^<>]*))?>/g;

// A WebVTT cue's text and speaker, and how many voices it names.
function vttText(raw) {
  const voices = [...raw.matchAll(VOICE)].map((m) => decodeEntities(m[1] ?? '').trim());
  const named = voices.filter(Boolean);
  const text = decodeEntities(raw.replace(/<[^<>]*>/g, ''));
  return { text, speaker: named[0] ?? '', voices: new Set(named).size };
}

// A SubRip cue's text with its tags and style marks taken out.
const srtText = (raw) => ({
  text: raw.replace(/\{\\[^{}]*\}/g, '').replace(/<\/?[a-zA-Z][^<>]*>/g, ''),
  speaker: '',
  voices: 0,
});

/**
 * Parse subtitles. `fileName` says which format by its extension. The result
 * has readEaf's shape, so the rest of the ELAN import reads it unchanged, and
 * `warnings` says what the file held that was not read.
 */
export function readSubtitles(text, fileName = 'file.srt') {
  const vtt = /\.vtt$/i.test(fileName);
  const lines = String(text ?? '')
    .replace(/^\ufeff/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n');

  // Blocks: runs of lines that are not blank.
  const runs = [];
  let block = [];
  for (const line of lines) {
    if (line.trim() === '') {
      if (block.length) runs.push(block);
      block = [];
    } else block.push(line);
  }
  if (block.length) runs.push(block);

  // A later time line inside a block starts a new cue, as WebVTT rules for
  // any line holding "-->". In SubRip a bare number on the line before it is
  // that cue's number.
  const cut = (b) => {
    const out = [];
    let start = 0;
    let own = timeLine(b[0]) ? 0 : b.length > 1 && timeLine(b[1]) ? 1 : -1;
    for (let i = 1; i < b.length; i += 1) {
      if (i <= own || !timeLine(b[i])) continue;
      const from =
        !vtt && i - 1 > Math.max(own, start) && /^\d+$/.test(b[i - 1].trim()) ? i - 1 : i;
      out.push(b.slice(start, from));
      start = from;
      own = i;
    }
    out.push(b.slice(start));
    return out;
  };
  const blocks = runs.flatMap(cut);

  if (vtt && blocks.length && /^WEBVTT(?:[ \t]|$)/.test(blocks[0][0])) {
    // The header block, unless the cue right after "WEBVTT" was written with
    // no blank line between.
    const cueAt = blocks[0].findIndex((l) => l.includes('-->'));
    if (cueAt < 0) blocks.shift();
    else blocks[0] = blocks[0].slice(Math.max(1, cueAt - 1));
  }

  const cues = [];
  let skippedBlocks = 0;
  let unreadable = 0;
  let manyVoices = 0;
  for (const b of blocks) {
    // name-ok: WebVTT's own block keywords, a format's identifiers
    if (vtt && /^(?:NOTE|STYLE|REGION)(?:[ \t]|$)/.test(b[0]) && !b[0].includes('-->')) {
      skippedBlocks += 1;
      continue;
    }
    // The time line is the first line, or the second after an identifier.
    const at = timeLine(b[0]) ? 0 : b.length > 1 && timeLine(b[1]) ? 1 : -1;
    if (at < 0) {
      unreadable += 1;
      continue;
    }
    const { begin, end } = timeLine(b[at]);
    const raw = b.slice(at + 1).join('\n');
    const read = vtt ? vttText(raw) : srtText(raw);
    if (read.voices > 1) manyVoices += 1;
    cues.push({
      begin,
      end,
      speaker: read.speaker,
      value: read.text
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .join('\n')
        .normalize('NFC'),
    });
  }

  if (!cues.length) {
    throw new SubtitleError(message('{file} holds no subtitle cues.', { file: fileName }));
  }

  const warnings = [];
  if (skippedBlocks) {
    warnings.push(
      message(
        '{n, plural, one {# NOTE, STYLE or REGION block not read} other {# NOTE, STYLE or REGION blocks not read}}',
        { n: skippedBlocks },
      ),
    );
  }
  if (unreadable) {
    warnings.push(
      message(
        '{n, plural, one {# block with no time line not read} other {# blocks with no time line not read}}',
        { n: unreadable },
      ),
    );
  }
  if (manyVoices) {
    warnings.push(
      message(
        '{n, plural, one {# cue names more than one voice. Its first is its speaker.} other {# cues name more than one voice. The first in each is its speaker.}}',
        { n: manyVoices },
      ),
    );
  }

  // One tier per speaker, in the order the file first names them.
  const tiers = new Map();
  let seq = 0;
  for (const cue of cues) {
    const id = cue.speaker ? `${TIER}@${cue.speaker}` : TIER;
    if (!tiers.has(id)) {
      tiers.set(id, {
        id,
        // The voice is the speaker exactly as written, an "@" in it too
        // (settings.js tierName).
        ...(cue.speaker ? { voice: cue.speaker } : {}),
        participant: '',
        annotator: '',
        typeRef: TYPE,
        parentRef: null,
        annotations: [],
      });
    }
    tiers.get(id).annotations.push({
      id: `a${++seq}`,
      kind: 'alignable',
      value: cue.value,
      ref: null,
      previous: null,
      slotIndex: null,
      beginMs: Math.round(cue.begin * 1000),
      endMs: Math.round(cue.end * 1000),
      beginSeconds: Math.round(cue.begin * 1000) / 1000,
      endSeconds: Math.round(cue.end * 1000) / 1000,
    });
  }

  return {
    fileName,
    documentName:
      String(fileName)
        .split(/[\\/]/)
        .pop()
        .replace(/\.(srt|vtt)$/i, '') || 'Imported text', // i18n-ignore: a document name, stored
    properties: {},
    media: [],
    linguisticTypes: { ...LINGUISTIC_TYPES },
    tiers: [...tiers.values()],
    warnings,
    // A cue is a sentence (settings.js withPresets).
    subtitles: true,
  };
}
