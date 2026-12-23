// The rules of the three formats no installed program checks: a Praat
// TextGrid (long text form), SubRip and WebVTT. Each answers what is wrong
// with a file's text, one line per fault, and nothing for a file its programs
// read. They are written from the formats, not from our writers or readers:
//
// - TextGrid: Praat's manual, "TextGrid file formats". The tiers and intervals
//   counted are the ones there, a tier covers the grid from its start to its
//   end with no gap and no overlap, and every interval has a length.
// - SubRip: cues numbered from 1, `HH:MM:SS,mmm --> HH:MM:SS,mmm`, text, and a
//   blank line. It has no standard, so this is what players agree on.
// - WebVTT: the W3C's file structure: the WEBVTT line, cues starting in time
//   order and ending after they start, and text whose "&" and "<" only begin a
//   character reference or a tag.

const NUMBER = '(-?\\d+(?:\\.\\d+)?)';
const STRING = '"((?:[^"]|"")*)"';

export function textGridFaults(text) {
  const lines = text.split('\n').map((l) => l.trim());
  while (lines.at(-1) === '') lines.pop();
  let at = 0;
  // The next line, which has to read as `pattern`: its value, or a throw.
  const take = (pattern) => {
    const m = new RegExp(`^${pattern}$`).exec(lines[at] ?? '');
    if (!m)
      throw new Error(`line ${at + 1} is ${JSON.stringify(lines[at] ?? null)}, not ${pattern}`);
    at += 1;
    return m[1];
  };
  const faults = [];
  try {
    take('File type = "ooTextFile"');
    take('Object class = "TextGrid"');
    take('');
    const begin = Number(take(`xmin = ${NUMBER}`));
    const end = Number(take(`xmax = ${NUMBER}`));
    if (!(end > begin)) faults.push(`the grid ends at ${end}, not after its start at ${begin}`);
    take('tiers\\? <exists>');
    const tiers = Number(take('size = (\\d+)'));
    take('item \\[\\]:');
    for (let t = 1; t <= tiers; t += 1) {
      take(`item \\[${t}\\]:`);
      take('class = "IntervalTier"');
      take(`name = ${STRING}`);
      let last = Number(take(`xmin = ${NUMBER}`));
      const stop = Number(take(`xmax = ${NUMBER}`));
      if (last !== begin || stop !== end) faults.push(`tier ${t} does not span the grid`);
      const size = Number(take('intervals: size = (\\d+)'));
      for (let i = 1; i <= size; i += 1) {
        take(`intervals \\[${i}\\]:`);
        const from = Number(take(`xmin = ${NUMBER}`));
        const to = Number(take(`xmax = ${NUMBER}`));
        take(`text = ${STRING}`);
        if (from !== last) faults.push(`tier ${t} interval ${i} starts at ${from}, not ${last}`);
        if (!(to > from)) faults.push(`tier ${t} interval ${i} runs from ${from} to ${to}`);
        last = to;
      }
      if (last !== stop) faults.push(`tier ${t} ends at ${last}, not ${stop}`);
    }
    if (at < lines.length) faults.push(`line ${at + 1} is past the last tier`);
  } catch (err) {
    faults.push(err.message);
  }
  return faults;
}

const ms = (h, m, s, f) => ((Number(h || 0) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number(f);

/** The file's blocks, a blank line between each, as lists of lines. */
const blocksOf = (text) =>
  text
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((b) => b.split('\n').filter((l) => l !== ''))
    .filter((b) => b.length);

export function srtFaults(text) {
  const TIMES = /^(\d{2,}):([0-5]\d):([0-5]\d),(\d{3}) --> (\d{2,}):([0-5]\d):([0-5]\d),(\d{3})$/;
  return blocksOf(text).flatMap((lines, i) => {
    const cue = `cue ${i + 1}`;
    if (lines[0] !== String(i + 1)) return [`${cue} is numbered ${JSON.stringify(lines[0])}`];
    const m = TIMES.exec(lines[1] ?? '');
    if (!m) return [`${cue} has no times: ${JSON.stringify(lines[1] ?? null)}`];
    const faults = [];
    if (ms(...m.slice(5)) <= ms(...m.slice(1, 5)))
      faults.push(`${cue} does not end after it starts`);
    if (!lines.slice(2).some((l) => l.trim())) faults.push(`${cue} has no text`);
    return faults;
  });
}

export function vttFaults(text) {
  const TIMES =
    /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3}) --> (?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})(?:[ \t].*)?$/;
  // A tag or a character reference, the only things "<" and "&" may begin.
  const MARKUP =
    /<(?:v(?:\.[^\s<>&.]+)*[ \t][^<>\n]+|lang [^<>\n]+|\/?(?:c|i|b|u|ruby|rt)(?:\.[^\s<>&.]+)*|\/(?:v|lang)|(?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{3})>|&(?:[a-z][a-z0-9]*|#\d+|#x[0-9a-f]+);/gi;
  const [head, ...cues] = blocksOf(text);
  if (!/^\uFEFF?WEBVTT(?:[ \t]|$)/.test(text.split('\n')[0]) || !head) {
    return ['the first line is not WEBVTT'];
  }
  const faults = [];
  if (head.length > 1) faults.push('no blank line after WEBVTT');
  let last = 0;
  cues.forEach((lines, i) => {
    if (/^(NOTE|STYLE|REGION)\b/.test(lines[0])) return;
    const cue = `cue ${i + 1}`;
    const rest = lines[0].includes('-->') ? lines : lines.slice(1);
    const m = TIMES.exec(rest[0] ?? '');
    if (!m) {
      faults.push(`${cue} has no times: ${JSON.stringify(rest[0] ?? null)}`);
      return;
    }
    const start = ms(...m.slice(1, 5));
    if (ms(...m.slice(5)) <= start) faults.push(`${cue} does not end after it starts`);
    if (start < last) faults.push(`${cue} starts before the one above it`);
    last = start;
    const said = rest.slice(1).join('\n');
    if (!said.trim()) faults.push(`${cue} has no text`);
    if (said.includes('-->')) faults.push(`${cue} holds "-->" in its text`);
    if (/[<&]/.test(said.replace(MARKUP, ''))) faults.push(`${cue} has a bare "<" or "&": ${said}`);
  });
  return faults;
}
