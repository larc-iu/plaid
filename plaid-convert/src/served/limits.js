// What core refuses in a value before it stores it, ported from plaid-core:
// `plaid.util.storable-text` (what a text column cannot hold),
// `plaid.sql.common/assert-valid-name!` (names) and `plaid.sql.metadata`
// (metadata keys and the shape caps). Lengths are Java's, in UTF-16 units,
// where core counts with `count`.

import { refused } from './server.js';
import {
  METADATA_DEPTH,
  METADATA_KEY_COUNT,
  METADATA_STRING_LENGTH,
  METADATA_TOTAL_BYTES,
} from '../igt/import/coreLimits.js';

const bad = (error) => refused(400, { error });

const MAX_NAME = 500;
const MAX_KEY = 200;

/** What a plain-text column cannot hold in `s` (NUL, an unpaired surrogate), or null. */
function storableProblem(s) {
  let cp = 0;
  for (let i = 0; i < s.length; i++, cp++) {
    const c = s.charCodeAt(i);
    if (c === 0) return `a NUL character (U+0000) at position ${cp}`;
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
      return `an unpaired surrogate (U+${c.toString(16).toUpperCase()}) at position ${cp}`;
    }
    if (c >= 0xdc00 && c <= 0xdfff) {
      return `an unpaired surrogate (U+${c.toString(16).toUpperCase()}) at position ${cp}`;
    }
  }
  return null;
}

/** Refuses `s` with 400 when a text column cannot hold it, naming it `what`. */
export function assertStorable(what, s) {
  if (typeof s !== 'string') return;
  const p = storableProblem(s);
  if (p) throw bad(`${what} contains ${p}, which cannot be stored.`);
}

// Core's `invisible-only`: White_Space, Cc, Cf and the other default-ignorable
// code points, less the prepended concatenation marks, which are drawn.
// The class lists marks such as the combining grapheme joiner on purpose.
const IGNORABLE =
  // eslint-disable-next-line no-misleading-character-class
  /[\p{White_Space}\p{Cc}\p{Cf}\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180D\u180F\u2065\u3164\uFE00-\uFE0F\uFFA0\uFFF0-\uFFF8\u{E0000}-\u{E0FFF}]/u;
const DRAWN = /[\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2\u{110BD}\u{110CD}]/u;
const visible = (s) => [...s].some((ch) => !IGNORABLE.test(ch) || DRAWN.test(ch));

/** Why core refuses `s` as a name, in core's words, or null. */
export function nameProblem(s) {
  if (typeof s !== 'string') return 'Name must be a string';
  if (s.length > MAX_NAME) return `Name is too long: maximum is ${MAX_NAME}, got ${s.length}`;
  if (s.length < 1) return `Name is too short: minimum is 1, got ${s.length}`;
  const p = storableProblem(s);
  if (p) return `Name contains ${p}, which cannot be stored.`;
  if (!visible(s)) return 'Name cannot be blank';
  return null;
}

/** Refuses a name core would refuse: not a string, over 500 long, empty, unstorable or invisible. */
export function assertName(s) {
  const p = nameProblem(s);
  if (p) throw bad(p);
}

/** Whether core takes `k` as a metadata key. */
const validMetadataKey = (k) =>
  typeof k === 'string' &&
  k.trim() !== '' &&
  k.length <= MAX_KEY &&
  // eslint-disable-next-line no-control-regex
  !/[\u0000-\u001F\u007F]/.test(k) &&
  storableProblem(k) === null;

/** Refuses a metadata map whose top-level keys core refuses. */
function assertMetadataKeys(m) {
  for (const k of Object.keys(m)) if (!validMetadataKey(k)) throw bad('Invalid metadata key');
}

/** Core's `validate-metadata-shape!`: the error a metadata value breaks the caps with, or null. */
function metadataShapeError(m) {
  let keys = 0;
  const walk = (v, depth) => {
    if (depth > METADATA_DEPTH) return `Metadata exceeds max depth of ${METADATA_DEPTH}`;
    if (Array.isArray(v)) {
      for (const x of v) {
        const e = walk(x, depth + 1);
        if (e) return e;
      }
      return null;
    }
    if (v !== null && typeof v === 'object') {
      keys += Object.keys(v).length;
      if (keys > METADATA_KEY_COUNT)
        return `Metadata exceeds max key count of ${METADATA_KEY_COUNT}`;
      for (const x of Object.values(v)) {
        const e = walk(x, depth + 1);
        if (e) return e;
      }
      return null;
    }
    if (typeof v === 'string' && v.length > METADATA_STRING_LENGTH) {
      return `Metadata string value exceeds max length of ${METADATA_STRING_LENGTH} characters`;
    }
    return null;
  };
  const e = walk(m, 0);
  if (e) return e;
  if (JSON.stringify(m).length > METADATA_TOTAL_BYTES)
    return `Metadata exceeds max total size of ${METADATA_TOTAL_BYTES} bytes`;
  return null;
}

/** Refuses inline metadata as core's create routes do: its shape, then its keys. */
export function assertMetadata(m) {
  const e = metadataShapeError(m);
  if (e) throw bad(e);
  assertMetadataKeys(m);
}
