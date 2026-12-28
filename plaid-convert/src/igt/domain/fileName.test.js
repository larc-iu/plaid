import { describe, expect, it } from 'vitest';
import { fileEnding, nameAfterUpload, recordingUploadName, storedFileName } from './fileName.js';

// plaid-core's `sent-name` cases (plaid.sql.file), which this repeats.
describe('storedFileName', () => {
  it.each([
    ['notes.txt', 'notes.txt'],
    ['../../etc/passwd', 'passwd'],
    ['C:\\field\\notes.txt', 'notes.txt'],
    ['Cafe\u0301.txt', 'Caf\u00e9.txt'],
    ['a\u0000b\n.txt', 'a_b_.txt'],
    ['folder/', ''],
    ['   ', ''],
    [undefined, ''],
  ])('%j is kept as %j', (sent, kept) => expect(storedFileName(sent)).toBe(kept));
});

it('an upload stores %22 as the quote a multipart name writes with it', () => {
  expect(nameAfterUpload('say "hi".txt')).toBe('say "hi".txt');
  expect(nameAfterUpload('100%22.txt')).toBe('100".txt');
});

it('a recording is sent under its stored name only when that ends as its file does', () => {
  expect(recordingUploadName('Talk.MP3', 'A.mp3')).toBe('Talk.MP3');
  expect(recordingUploadName('Talk', 'A.mp3')).toBe('A.mp3');
  expect(recordingUploadName('Talk.v2', 'A.mp3')).toBe('A.mp3');
  expect(recordingUploadName('', 'A.mp3')).toBe('A.mp3');
  expect(fileEnding('.gitignore')).toBe('.gitignore');
  expect(fileEnding('a. b')).toBe('');
});
