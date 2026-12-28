import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { humanizeError } from '@ui/lib/errors.js';
import { buildRawDoc, resetIds, makeIgtDoc } from '../test-helpers.js';

// The speaker on each channel of a mixed recording rides with the recording:
// written after the upload lands, so a failed upload leaves no list, and
// dropped with the recording, and by a plain upload, so a plain recording
// never carries a list from before it.

beforeEach(() => resetIds());

describe('uploadMedia with channelSpeakers', () => {
  it('writes the list after the upload, in the same send, then reloads', async () => {
    const doc = makeIgtDoc({ raw: buildRawDoc() });
    const ok = await doc.uploadMedia(new Blob(['x']), { channelSpeakers: ['Ana', ''] });
    expect(ok).toBe(true);
    const kinds = doc.client.calls.map((c) => c.kind).filter((k) => k.startsWith('documents.'));
    expect(kinds.indexOf('documents.uploadMedia')).toBeLessThan(
      kinds.indexOf('documents.patchMetadata'),
    );
    const patch = doc.client.calls.find((c) => c.kind === 'documents.patchMetadata');
    expect(patch.args).toEqual([
      'doc-1',
      [{ op: 'set', path: ['channelSpeakers'], value: ['Ana', ''] }],
    ]);
  });

  it('writes no list for a plain upload', async () => {
    const doc = makeIgtDoc({ raw: buildRawDoc() });
    await doc.uploadMedia(new Blob(['x']));
    expect(doc.client.calls.map((c) => c.kind)).not.toContain('documents.patchMetadata');
  });

  // The cuts name the recording they were measured on by its print, so the
  // screen shows none of them for another recording, and the same recording
  // uploaded again (onto an archive imported without its media) has them.
  it('a plain upload drops a stored list and keeps the detected cuts, after the upload', async () => {
    const doc = makeIgtDoc({
      raw: buildRawDoc({
        metadata: {
          speechDetection: { media: '4:abc', method: 'builtin', regions: [1, 2], dismissed: [] },
          channelSpeakers: ['Ana', 'Ben'],
          source: 'tape 4',
        },
      }),
    });
    expect(await doc.uploadMedia(new Blob(['x']))).toBe(true);
    const kinds = doc.client.calls.map((c) => c.kind).filter((k) => k.startsWith('documents.'));
    expect(kinds.indexOf('documents.uploadMedia')).toBeLessThan(
      kinds.indexOf('documents.patchMetadata'),
    );
    const patch = doc.client.calls.find((c) => c.kind === 'documents.patchMetadata');
    expect(patch.args[1]).toEqual([{ op: 'delete', path: ['channelSpeakers'] }]);
  });

  it('a plain upload onto kept cuts and no list writes no metadata', async () => {
    const doc = makeIgtDoc({
      raw: buildRawDoc({
        metadata: {
          speechDetection: { media: '4:abc', method: 'builtin', regions: [1, 2], dismissed: ['a'] },
        },
      }),
    });
    expect(await doc.uploadMedia(new Blob(['x']))).toBe(true);
    expect(doc.client.calls.map((c) => c.kind)).not.toContain('documents.patchMetadata');
  });

  it('a mix replaces a stored list and keeps the detected cuts', async () => {
    const doc = makeIgtDoc({
      raw: buildRawDoc({
        metadata: {
          speechDetection: { media: '4:abc', method: 'builtin', regions: [1, 2], dismissed: [] },
          channelSpeakers: ['Ana', 'Ben'],
        },
      }),
    });
    await doc.uploadMedia(new Blob(['x']), { channelSpeakers: ['Cy', 'Di'] });
    const patch = doc.client.calls.find((c) => c.kind === 'documents.patchMetadata');
    expect(patch.args[1]).toEqual([{ op: 'set', path: ['channelSpeakers'], value: ['Cy', 'Di'] }]);
  });

  // The recording is there: the toast says what was not saved, not that the
  // upload failed.
  it('a refused list after the upload landed is said as the list not saved', async () => {
    const doc = makeIgtDoc({ raw: buildRawDoc() });
    const errors = [];
    doc.onError = (msg, err, label) => errors.push({ msg, err, label });
    doc.client.documents.patchMetadata = async () => {
      throw Object.assign(new Error('The server hit an unexpected error.'), { status: 500 });
    };
    await doc.uploadMedia(new Blob(['x']), { channelSpeakers: ['Ana', 'Ben'] });
    expect(errors.map((e) => e.label)).toEqual(['Speakers per channel not saved']);
    expect(errors[0].err.status).toBe(500);
  });

  it('writes no list when the upload fails', async () => {
    const doc = makeIgtDoc({ raw: buildRawDoc() });
    doc.client.documents.uploadMedia = async () => {
      throw Object.assign(new Error('HTTP 415'), { status: 415 });
    };
    expect(await doc.uploadMedia(new Blob(['x']), { channelSpeakers: ['Ana', 'Ben'] })).toBe(false);
    expect(doc.client.calls.map((c) => c.kind)).not.toContain('documents.patchMetadata');
  });
});

// The first send stored the file and its answer was lost, so the resend is
// refused because a recording is stored. A stored recording of the size sent
// is this upload's own: the upload has landed and its list is written. Any
// other size is refused as before, and so is a first send.
describe('uploadMedia into a project with no room for the recording', () => {
  it('sends nothing, and says how much is used', async () => {
    const doc = makeIgtDoc({ raw: buildRawDoc() });
    doc._projectId = 'p1';
    doc.client.projects.get = async () => ({ fileUsage: { usedBytes: 4000, maxBytes: 5000 } });
    doc.onError = vi.fn();
    expect(await doc.uploadMedia(new Blob(['x'.repeat(1001)]))).toBe(false);
    expect(doc.client.calls.map((c) => c.kind)).not.toContain('documents.uploadMedia');
    expect(humanizeError(doc.onError.mock.calls[0][1])).toBe(
      "Over the project's file limit (4 KB of 5 KB used).",
    );
    expect(await doc.uploadMedia(new Blob(['x'.repeat(1000)]))).toBe(true);
  });
});

describe('uploadMedia whose resend finds a recording stored', () => {
  const lost = () =>
    Object.assign(new Error('Network error at http://x/api/v1/documents/doc-1/media'), {
      status: 0,
      method: 'PUT',
    });
  const exists = () =>
    Object.assign(new Error('Media file already exists. Delete existing file first.'), {
      status: 409,
      responseData: {
        error: 'Media file already exists. Delete existing file first.',
        'media-exists': true,
        'media-url': '/api/v1/documents/doc-1/media?v=1-3',
      },
    });
  // A server whose upload answers each send in turn from `answers`, holding
  // a recording of `storedBytes`, read back by its length in a range read.
  const open = ({ answers, storedBytes }) => {
    const doc = makeIgtDoc({ raw: buildRawDoc() });
    doc._writes._retryDelay = () => 5;
    const errors = [];
    doc.onError = (msg, err, label) => errors.push(label);
    let sends = 0;
    doc.client.documents.uploadMedia = async () => {
      doc.client.calls.push({ kind: 'documents.uploadMedia' });
      const answer = answers[sends++];
      if (answer) throw answer();
      return { message: 'ok' };
    };
    const get = doc.client.documents.get;
    doc.client.documents.get = (...args) => {
      doc.client.calls.push({ kind: 'documents.get' });
      return get(...args);
    };
    doc.client.documents.mediaLink = async (id) => ({
      url: `http://x/api/v1/documents/${id}/media?media-token=t`,
      expiresAt: '2026-11-10T20:00:00Z',
    });
    const ranges = [];
    vi.stubGlobal('fetch', async (url, init) => {
      ranges.push({ url, range: init?.headers?.Range });
      return new Response('R', {
        status: 206,
        headers: { 'Content-Range': `bytes 0-0/${storedBytes}` },
      });
    });
    return { doc, errors, ranges };
  };
  const kinds = (doc) => doc.client.calls.map((c) => c.kind);
  afterEach(() => vi.unstubAllGlobals());

  it('takes a stored recording of the size sent as this upload, and writes its speakers', async () => {
    const { doc, errors, ranges } = open({ answers: [lost, exists], storedBytes: 3 });
    const ok = await doc.uploadMedia(new Blob(['abc']), { channelSpeakers: ['Ana', 'Ben'] });
    expect(ok).toBe(true);
    expect(errors).toEqual([]);
    expect(doc.error).toBeFalsy();
    expect(ranges).toEqual([
      { url: 'http://x/api/v1/documents/doc-1/media?media-token=t', range: 'bytes=0-0' },
    ]);
    const patch = doc.client.calls.find((c) => c.kind === 'documents.patchMetadata');
    expect(patch.args[1]).toEqual([
      { op: 'set', path: ['channelSpeakers'], value: ['Ana', 'Ben'] },
    ]);
    // The list goes after a read, at the version the stored upload made,
    // which the lost answer never told.
    const order = kinds(doc).filter((k) => /uploadMedia|documents\.get|patchMetadata/.test(k));
    expect(order.slice(0, 4)).toEqual([
      'documents.uploadMedia',
      'documents.uploadMedia',
      'documents.get',
      'documents.patchMetadata',
    ]);
  });

  it('a plain upload landed the same way is not refused', async () => {
    const { doc, errors } = open({ answers: [lost, exists], storedBytes: 3 });
    expect(await doc.uploadMedia(new Blob(['abc']))).toBe(true);
    expect(errors).toEqual([]);
    expect(kinds(doc)).not.toContain('documents.patchMetadata');
  });

  it('refuses the resend as before when the stored recording is another size', async () => {
    const { doc, errors } = open({ answers: [lost, exists], storedBytes: 4 });
    expect(await doc.uploadMedia(new Blob(['abc']), { channelSpeakers: ['Ana', 'Ben'] })).toBe(
      false,
    );
    expect(errors).toEqual(['Failed to upload media']);
    expect(kinds(doc)).not.toContain('documents.patchMetadata');
  });

  it('refuses a first send as before, whatever the stored size, and reads nothing', async () => {
    const { doc, errors, ranges } = open({ answers: [exists], storedBytes: 3 });
    expect(await doc.uploadMedia(new Blob(['abc']), { channelSpeakers: ['Ana', 'Ben'] })).toBe(
      false,
    );
    expect(errors).toEqual(['Failed to upload media']);
    expect(ranges).toEqual([]);
    expect(kinds(doc)).not.toContain('documents.patchMetadata');
  });
});

describe('deleteMedia with channelSpeakers', () => {
  it('drops the channel speakers with the recording, beside the detected cuts', async () => {
    const raw = buildRawDoc({
      metadata: {
        speechDetection: { media: '4:abc', method: 'builtin', regions: [1, 2], dismissed: [] },
        channelSpeakers: ['Ana', 'Ben'],
        source: 'tape 4',
      },
    });
    raw.mediaUrl = '/api/v1/documents/doc-1/media?v=1-4';
    const doc = makeIgtDoc({ raw });
    expect(await doc.deleteMedia()).toBe(true);
    const patch = doc.client.calls.find((c) => c.kind === 'documents.patchMetadata');
    expect(patch.args[1]).toEqual([
      { op: 'delete', path: ['speechDetection'] },
      { op: 'delete', path: ['channelSpeakers'] },
    ]);
    expect(doc.storedMetadata.channelSpeakers).toBeUndefined();
    expect(doc.storedMetadata.source).toBe('tape 4');
  });

  it('drops the channel speakers alone when there were no cuts', async () => {
    const raw = buildRawDoc({ metadata: { channelSpeakers: ['Ana', 'Ben'] } });
    raw.mediaUrl = '/api/v1/documents/doc-1/media?v=1-4';
    const doc = makeIgtDoc({ raw });
    expect(await doc.deleteMedia()).toBe(true);
    const patch = doc.client.calls.find((c) => c.kind === 'documents.patchMetadata');
    expect(patch.args[1]).toEqual([{ op: 'delete', path: ['channelSpeakers'] }]);
  });
});

describe('knownSpeakers with channelSpeakers', () => {
  it("counts the speaker on each channel among the document's speakers", () => {
    const doc = makeIgtDoc({
      raw: buildRawDoc({ metadata: { channelSpeakers: ['Zed', '', 'Ana'] } }),
    });
    expect(doc.knownSpeakers).toEqual(['Ana', 'Zed']);
  });
});
