// What a Plaid server does to what it stores and serves that reading a plan
// with no server has to do the same way: the limits it serves, the orders it
// reads names and ids in, how it compares document names, the type it stores
// a recording under, and the shape of its refusals.

import CASEFOLD_TABLE from './casefold.txt?raw';
import {
  COMMENT_BODY_LENGTH,
  METADATA_DEPTH,
  METADATA_KEY_COUNT,
  METADATA_STRING_LENGTH,
  METADATA_TOTAL_BYTES,
} from '../igt/import/coreLimits.js';

/** The limits `/api/v1/info` serves, as a server with the default settings serves them. */
export const LIMITS = {
  announcementBodyLength: 20000,
  announcementTitleLength: 200,
  batchOperations: 1000,
  commentBodyLength: COMMENT_BODY_LENGTH,
  guidelineBodyLength: 20000,
  guidelineTitleLength: 100,
  importBodyBytes: 16777216,
  jsonBodyBytes: 10485760,
  lockExpirationMs: 60000,
  mediaFileBytes: 209715200,
  metadataDepth: METADATA_DEPTH,
  metadataKeyCount: METADATA_KEY_COUNT,
  metadataStringLength: METADATA_STRING_LENGTH,
  metadataTotalBytes: METADATA_TOTAL_BYTES,
  passwordMinLength: 8,
  queryBranches: 128,
  queryClauseDepth: 64,
  userDataValueBytes: 5242880,
};

/**
 * What the server refuses, as the client throws it: an Error whose message
 * starts with the status, with `status` and `responseData` beside it.
 */
export function refused(status, responseData = {}) {
  const error = new Error(
    `HTTP ${status} ${responseData.error || responseData.message || 'Refused'}`,
  );
  error.status = status;
  error.responseData = responseData;
  return error;
}

/** Strings in code unit order, which for ids is their order. */
export const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// A document name as core compares names (`plaid.sql.document-names/fold`):
// composed, folded by Python's full `str.casefold`, composed again. The
// table is a copy of core's own resources/casefold.txt, read here as it is
// (casefold.test.js holds the two the same).
const CASE_FOLDS = new Map(
  CASEFOLD_TABLE.split('\n')
    .filter((line) => line.trim() && !line.startsWith('#'))
    .map((line) => {
      const [cp, ...to] = line.trim().split(' ');
      return [parseInt(cp, 16), String.fromCodePoint(...to.map((t) => parseInt(t, 16)))];
    }),
);
export const foldName = (s) => {
  let out = '';
  for (const ch of s.normalize('NFC')) out += CASE_FOLDS.get(ch.codePointAt(0)) ?? ch;
  return out.normalize('NFC');
};

const utf8 = new TextEncoder();
// UTF-16 order is UTF-8 byte order but where a surrogate meets a character
// from U+E000 up, so the bytes are compared only for such strings.
const WIDE = /[\uD800-\uFFFF]/;
/** Strings in the order of their UTF-8 bytes, SQLite's BINARY collation. */
export const byUtf8 = (a, b) => {
  if (!WIDE.test(a) && !WIDE.test(b)) return a < b ? -1 : a > b ? 1 : 0;
  const x = utf8.encode(a);
  const y = utf8.encode(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
};

// The type a recording is stored and served under, read from its first bytes
// as core's content detection reads the common ones, and from the file name
// where core's detection cannot tell either (an MP3 that starts with padding,
// WebM, Matroska, Ogg Opus). Core uses Apache Tika, which knows far more
// formats: one this cannot tell is a gap, never a guess.
const ascii = (b, at, n) => String.fromCharCode(...b.slice(at, at + n));
const BY_EXTENSION = {
  mp4: 'video/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  aac: 'audio/aac',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
};

/**
 * The type core stores recording `b` (its first bytes at least) named `name`
 * under. Refuses with 415 a WAV no browser plays, as core does, and throws
 * `gap(message)` for a recording whose type this cannot tell.
 */
export function mediaTypeOf(b, name, gap) {
  const ext = (name || '').split('.').pop().toLowerCase();
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WAVE') {
    if (ascii(b, 12, 4) === 'fmt ') {
      const tag = b[20] | (b[21] << 8);
      const coding = tag === 0xfffe && b.length >= 46 ? b[44] | (b[45] << 8) : tag;
      const bits = b[34] | (b[35] << 8);
      if (![1, 3, 6, 7].includes(coding) || (coding === 3 && bits === 64)) {
        throw refused(415, {
          error:
            'WAV encoded this way cannot be played in a browser. Only PCM, 32-bit float, A-law and mu-law WAV are accepted.',
        });
      }
    }
    return 'audio/wav';
  }
  if (ascii(b, 0, 4) === 'fLaC') return 'audio/flac';
  if (ascii(b, 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (ascii(b, 4, 4) === 'ftyp') {
    const brand = ascii(b, 8, 4);
    if (brand.startsWith('M4A')) return 'audio/mp4';
    if (brand === 'qt  ') return 'video/quicktime';
    return 'video/mp4';
  }
  const named = ['ogg', 'webm', 'mkv', 'mp3'].includes(ext) && BY_EXTENSION[ext];
  if ((ascii(b, 0, 4) === 'OggS' || (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf)) && named) {
    return named;
  }
  throw gap(`the media type of ${name} is not modelled`);
}
