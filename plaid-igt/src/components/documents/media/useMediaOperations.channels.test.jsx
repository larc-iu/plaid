import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mountDocumentHook, fakeDocument, fakeClient } from '@/test/mountDocumentHook.jsx';
import { encodeWav } from '@/domain/media/wavFixture.js';
import { useMediaOperations } from './useMediaOperations.js';

// The Web Audio graph, faked: what matters here is whether the element is
// routed into it at all.
const mixer = vi.hoisted(() => ({ made: 0, last: null }));
// Whether the recording is an MP3 of variable bitrate is read from its link
// (mp3Seekable.js, tested on its own). Here it is none.
vi.mock('../../../domain/media/mp3Seekable.js', async (importOriginal) => ({
  ...(await importOriginal()),
  isVariableMp3At: async () => false,
}));
vi.mock('@/domain/media/channelMixer.js', async (importOriginal) => ({
  ...(await importOriginal()),
  createChannelMixer: () => {
    mixer.made += 1;
    const m = {
      attached: false,
      attach: vi.fn(() => {
        m.attached = true;
        return true;
      }),
      plain: vi.fn(),
      setGains: vi.fn(),
      dispose: vi.fn(),
    };
    mixer.last = m;
    return m;
  },
}));

// The recording's channels on the media hook: how many there are (read off a
// WAV's header the moment the file arrives), the speaker on each (written to
// the document as channelSpeakers, sized to the recording), and which are
// heard (Mute and Solo, a view setting that goes with the recording).

vi.mock('@/utils/feedback', async (importOriginal) => ({
  ...(await importOriginal()),
  notifyError: vi.fn(),
  notifyInfo: vi.fn(),
  notifyWarning: vi.fn(),
}));

const link = () => ({
  url: 'link:rec',
  expiresAt: new Date(Date.now() + 6 * 3600 * 1000).toISOString(),
});

let wav;
beforeEach(() => {
  mixer.made = 0;
  mixer.last = null;
  localStorage.clear();
  wav = new Blob(
    [encodeWav([new Float32Array(16), new Float32Array(16), new Float32Array(16)], 16000)],
    {
      type: 'audio/wav',
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, status: 200, blob: async () => wav })),
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = (h) => h.step(() => new Promise((ok) => setTimeout(ok, 20)));

const mount = async (metadata = {}) => {
  const doc = fakeDocument({
    storedMetadata: metadata,
    document: { id: 'doc-1', mediaUrl: '/api/v1/documents/doc-1/media?v=a' },
  });
  const client = fakeClient({ documents: { mediaLink: vi.fn(async () => link()) } });
  doc.client = client;
  const h = await mountDocumentHook(useMediaOperations, {
    doc,
    ctx: { client, acquireWriteLock: () => null, canWrite: true },
  });
  await settle(h);
  // The whole file is read once the player has the recording's header.
  await h.step(() => h.api.handleMediaLoaded('link:rec'));
  await settle(h);
  return { h, doc };
};

describe('useMediaOperations channels', () => {
  it('reads the channel count off a WAV as soon as the file is here', async () => {
    const { h } = await mount();
    expect(h.api.channelCount).toBe(3);
    expect(h.api.channelSpeakers).toBeNull();
    await h.unmount();
  });

  it('reads channelSpeakers from the document, and null when there is none', async () => {
    const { h } = await mount({ channelSpeakers: ['Ana', ' Ben ', ''] });
    expect(h.api.channelSpeakers).toEqual(['Ana', 'Ben', '']);
    await h.unmount();
  });

  it('a speaker set on a channel is written sized to the recording', async () => {
    const { h, doc } = await mount();
    await h.step(() => h.api.setChannelSpeaker(1, ' Ben '));
    expect(doc.setMetadataKeys).toHaveBeenCalledWith(
      { channelSpeakers: ['', 'Ben', ''] },
      'Set speaker of channel 2',
    );
    await h.step(() => h.api.setChannelSpeaker(1, ''));
    expect(doc.setMetadataKeys.mock.calls.at(-1)[1]).toBe('Clear speaker of channel 2');
    await h.unmount();
  });

  it('Mute and Solo toggle per channel', async () => {
    const { h } = await mount();
    expect([...h.api.channelMix.muted]).toEqual([]);
    await h.step(() => h.api.toggleChannelMute(1));
    expect([...h.api.channelMix.muted]).toEqual([1]);
    await h.step(() => h.api.toggleChannelMute(1));
    expect([...h.api.channelMix.muted]).toEqual([]);
    await h.step(() => h.api.toggleChannelSolo(2));
    await h.step(() => h.api.toggleChannelSolo(0));
    expect([...h.api.channelMix.solo].sort()).toEqual([0, 2]);
    await h.unmount();
  });

  it('a recording with no channelSpeakers is never routed through the mixer', async () => {
    const { h } = await mount();
    expect(h.api.channelCount).toBe(3);
    await h.step(() => h.api.setMediaElement(document.createElement('audio')));
    await settle(h);
    expect(mixer.made).toBe(0);
    await h.unmount();
  });

  it('a recording with channelSpeakers is routed through the mixer', async () => {
    const { h } = await mount({ channelSpeakers: ['Ana', 'Ben', ''] });
    const el = document.createElement('audio');
    await h.step(() => h.api.setMediaElement(el));
    await settle(h);
    expect(mixer.last.attach).toHaveBeenCalledWith(el, 3);
    await h.unmount();
  });

  // A list whose length is not the recording's channel count names another
  // recording's channels (one a History restore brought back, say).
  it('reads a list sized for another recording as none, and routes nothing', async () => {
    const { h } = await mount({ channelSpeakers: ['Ana', 'Ben'] });
    expect(h.api.channelCount).toBe(3);
    expect(h.api.channelSpeakers).toBeNull();
    await h.step(() => h.api.setMediaElement(document.createElement('audio')));
    await settle(h);
    expect(mixer.made).toBe(0);
    await h.unmount();
  });

  it('removing channelSpeakers takes the element out of the mixer', async () => {
    const { h, doc } = await mount({ channelSpeakers: ['Ana', 'Ben', ''] });
    await h.step(() => h.api.setMediaElement(document.createElement('audio')));
    await settle(h);
    expect(mixer.last.plain).not.toHaveBeenCalled();
    doc.storedMetadata = {};
    await h.setInputs({
      ctx: { client: doc.client, acquireWriteLock: () => null, canWrite: true },
    });
    await settle(h);
    expect(mixer.last.plain).toHaveBeenCalled();
    await h.unmount();
  });

  it('the channel’s proposals take the speaker, or lose it, each write named so', async () => {
    const { h, doc } = await mount();
    await h.step(() => h.api.vad.acceptServiceRegions([{ timeBegin: 1, timeEnd: 2, channel: 1 }]));
    const names = () => doc.setMetadataKeys.mock.calls.map((c) => c[1]);
    await h.step(() => h.api.setChannelSpeaker(1, 'Ben'));
    await settle(h);
    // Beside the run, whose own write was still waiting.
    expect(names()).toEqual([
      'Set speaker of channel 2',
      'Detect speech and edit proposals (1 proposed segment)',
    ]);
    doc.storedMetadata = { channelSpeakers: ['', 'Ben', ''] };
    await h.setInputs({
      ctx: { client: doc.client, acquireWriteLock: () => null, canWrite: true },
    });
    await h.step(() => h.api.setChannelSpeaker(1, ''));
    await settle(h);
    expect(names().slice(2)).toEqual([
      'Clear speaker of channel 2',
      'Clear speaker of proposed segments',
    ]);
    await h.unmount();
  });

  it('the way back asks first, and removes channelSpeakers on Remove', async () => {
    const { h, doc } = await mount({ channelSpeakers: ['Ana', 'Ben', ''] });
    const dialog = () => document.querySelector('[role="alertdialog"]');
    const answer = (label) =>
      h.step(() =>
        [...dialog().querySelectorAll('button')].find((b) => b.textContent === label).click(),
      );

    await h.step(() => void h.api.removeChannelSpeakers());
    expect(dialog().textContent).toContain('Remove speakers per channel?');
    expect(dialog().textContent).toContain(
      'Removes the speaker from every channel. This cannot be undone.',
    );
    expect(doc.setMetadataKeys).not.toHaveBeenCalled();
    await answer('Cancel');
    expect(doc.setMetadataKeys).not.toHaveBeenCalled();

    await h.step(() => void h.api.removeChannelSpeakers());
    await answer('Remove');
    expect(doc.setMetadataKeys).toHaveBeenCalledWith(
      { channelSpeakers: null },
      'Remove speakers per channel',
    );
    await h.unmount();
  });
});
