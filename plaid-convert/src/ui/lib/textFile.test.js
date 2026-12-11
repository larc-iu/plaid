import { describe, it, expect } from 'vitest';
import { decodeText, readTextFile, NotUtf8FileError } from './textFile.js';

const utf16le = (s, bom = true) => {
  const out = bom ? [0xff, 0xfe] : [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xff, s.charCodeAt(i) >> 8);
  return new Uint8Array(out);
};
const utf16be = (s) => {
  const out = [0xfe, 0xff];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) >> 8, s.charCodeAt(i) & 0xff);
  return new Uint8Array(out);
};
const utf8 = (s) => new TextEncoder().encode(s);
const MESSAGE = 'This file is not UTF-8. Save it as UTF-8 and import it again.';
const NUL =
  'This file holds a NUL character. Remove it, or save the file as UTF-8 if it is UTF-16, and import it again.';

describe('decodeText', () => {
  it('reads UTF-8, with or without its byte order mark', () => {
    expect(decodeText(utf8('kai tát \u{10330}'))).toBe('kai tát \u{10330}');
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8('kai')]))).toBe('kai');
    expect(decodeText(new Uint8Array([]))).toBe('');
  });

  it('reads UTF-16 by its byte order mark, either byte order', () => {
    const s = '# text = kai tát \u{1F600}\n1\tkai';
    expect(decodeText(utf16le(s))).toBe(s);
    expect(decodeText(utf16be(s))).toBe(s);
  });

  it('refuses UTF-16 with no byte order mark', () => {
    expect(() => decodeText(utf16le('kai tat', false))).toThrow(NotUtf8FileError);
    expect(() => decodeText(utf16le('kai tat', false))).toThrow(NUL);
  });

  it('refuses any NUL as a NUL, never as "not UTF-8", and names the file when told it', () => {
    expect(() => decodeText(utf8('kai\u0000'), 'words.tsv')).toThrow(
      'words.tsv holds a NUL character. Remove it, or save the file as UTF-8 if it is UTF-16, and import it again.',
    );
    expect(() => decodeText(utf8('kai\u0000'))).toThrow(NotUtf8FileError);
  });

  it('refuses a byte the encoding cannot hold, never a U+FFFD in its place', () => {
    // "café" in cp1252: 0xE9 is not UTF-8.
    const cp1252 = new Uint8Array([0x63, 0x61, 0x66, 0xe9]);
    expect(() => decodeText(cp1252)).toThrow(MESSAGE);
    expect(() => decodeText(cp1252, 'w.csv')).toThrow(
      'w.csv is not UTF-8. Save it as UTF-8 and import it again.',
    );
    // A cut multi-byte sequence, and a lone surrogate in UTF-16.
    expect(() => decodeText(utf8('tát').slice(0, 2))).toThrow(NotUtf8FileError);
    expect(() => decodeText(new Uint8Array([0xff, 0xfe, 0x00, 0xd8, 0x61, 0x00]))).toThrow(
      NotUtf8FileError,
    );
    // A U+FFFD the file really holds is text like any other.
    expect(decodeText(utf8('caf\uFFFD'))).toBe('caf\uFFFD');
  });

  it('takes an ArrayBuffer as well as bytes', () => {
    expect(decodeText(utf8('kai').buffer)).toBe('kai');
  });
});

describe('readTextFile', () => {
  it('reads a picked file through the same checks', async () => {
    const file = new File([utf16le('kai')], 'a.conllu');
    expect(await readTextFile(file)).toBe('kai');
    await expect(readTextFile(new File([utf16le('kai', false)], 'b.conllu'))).rejects.toThrow(NUL);
    await expect(
      readTextFile(new File([new Uint8Array([0x63, 0xe9])], 'c.csv'), 'c.csv'),
    ).rejects.toThrow('c.csv is not UTF-8.');
  });
});
