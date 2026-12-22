import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderComponent, all } from '@ui/test/renderComponent.jsx';

// The one awaited `play()` on this tab. Two of the three ways it rejects say
// nothing about the file: an AbortError is a seek or a pause landing on top of
// the play, and a NotAllowedError is the browser's autoplay policy. Reported as
// a codec, they raised a banner that nothing takes down, over a recording that
// goes on playing.

vi.mock('./MediaHelp.jsx', () => ({ MediaHelpPopover: () => null }));

const { MediaPlayer } = await import('./MediaPlayer.jsx');
const { createPlaybackClock } = await import('./playbackClock.js');

const mediaOps = (over = {}) => ({
  clock: createPlaybackClock(),
  authenticatedMediaUrl: 'blob:rec',
  mediaReady: true,
  handleMediaLoaded: vi.fn(),
  isLoadingMedia: false,
  mediaLoadError: null,
  mediaBlob: {},
  duration: 10,
  isPlaying: false,
  volume: 0.8,
  playbackRate: 1,
  loopSegment: false,
  setLoopSegment: vi.fn(),
  handleTimeUpdate: vi.fn(),
  handleDurationChange: vi.fn(),
  handlePlayingChange: vi.fn(),
  handleVolumeChange: vi.fn(),
  setMediaElement: vi.fn(),
  handleSeek: vi.fn(),
  handleDeleteMedia: vi.fn(),
  handlePlaybackRateChange: vi.fn(),
  ...over,
});

const named = (error, name) => Object.assign(error, { name });

const mountWith = async (rejection) => {
  const view = await renderComponent(<MediaPlayer mediaOps={mediaOps()} />);
  const element = view.container.querySelector('video');
  await view.step(() => element.dispatchEvent(new Event('loadedmetadata')));
  element.play = vi.fn(() => Promise.reject(rejection));
  element.pause = vi.fn();
  const play = all(view.container, 'button').find((b) => b.getAttribute('aria-label') === 'Play');
  await view.step(async () => {
    play.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
  });
  return view;
};

const banner = (container) => (container.textContent.includes('Playback error') ? 'shown' : 'none');

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Play while the player takes the whole recording in place of the link', () => {
  it('can be pressed, and the tab keeps the press', async () => {
    const keepWhileSwapping = vi.fn(() => true);
    const view = await renderComponent(
      <MediaPlayer
        mediaOps={mediaOps({ mediaReady: false, mediaSwapping: true, keepWhileSwapping })}
      />,
    );
    const element = view.container.querySelector('video');
    element.play = vi.fn(async () => {});
    const button = (name) =>
      all(view.container, 'button').find((b) => b.getAttribute('aria-label') === name);
    expect(button('Play').disabled).toBe(false);
    // A skip has nothing to move until the recording has loaded.
    expect(button('Skip forward 5 seconds').disabled).toBe(true);
    await view.step(() => button('Play').click());
    expect(keepWhileSwapping).toHaveBeenCalledTimes(1);
    expect(element.play).not.toHaveBeenCalled();
    await view.unmount();
  });
});

describe('a play() the browser refuses', () => {
  it('says nothing when a seek or a pause aborted it', async () => {
    const view = await mountWith(
      named(new Error('The play() request was interrupted'), 'AbortError'),
    );
    expect(banner(view.container)).toBe('none');
    await view.unmount();
  });

  it('says nothing when the autoplay policy refused it', async () => {
    const view = await mountWith(
      named(new Error('play() failed because the user did not interact'), 'NotAllowedError'),
    );
    expect(banner(view.container)).toBe('none');
    await view.unmount();
  });

  it('still names an unplayable file', async () => {
    const view = await mountWith(named(new Error('no supported source'), 'NotSupportedError'));
    expect(banner(view.container)).toBe('shown');
    expect(view.container.textContent).toContain('This browser cannot play this format.');
    await view.unmount();
  });
});

// The recording arrives as a whole file after the tab opens, and a skip or a
// seek made before the element has it moved nothing: the playhead stayed at
// 0:00.000 once the file had loaded. The transport waits for the file.
describe('the transport before the recording has loaded', () => {
  const TRANSPORT = ['Skip back 5 seconds', 'Play', 'Skip forward 5 seconds'];
  const states = (container) =>
    TRANSPORT.map((label) => {
      const b = all(container, 'button').find((x) => x.getAttribute('aria-label') === label);
      return `${label}: ${b.disabled ? 'off' : 'on'}`;
    });
  const seekOff = (container) =>
    container.querySelectorAll('[role="slider"]')[0].hasAttribute('data-disabled');

  it('is off until the element has the file, then on', async () => {
    const view = await renderComponent(<MediaPlayer mediaOps={mediaOps({ mediaReady: false })} />);
    expect(states(view.container)).toEqual(TRANSPORT.map((l) => `${l}: off`));
    expect(seekOff(view.container)).toBe(true);
    await view.rerender(<MediaPlayer mediaOps={mediaOps({ mediaReady: true })} />);
    expect(states(view.container)).toEqual(TRANSPORT.map((l) => `${l}: on`));
    expect(seekOff(view.container)).toBe(false);
    await view.unmount();
  });

  // Which file has loaded is the hook's to keep (it gates the keys and the
  // transcript rows too). The player tells it, naming the file.
  it('tells the tab which file the element has read', async () => {
    const ops = mediaOps({ mediaReady: false });
    const view = await renderComponent(<MediaPlayer mediaOps={ops} />);
    const element = view.container.querySelector('video');
    await view.step(() => element.dispatchEvent(new Event('loadedmetadata')));
    expect(ops.handleMediaLoaded.mock.calls).toEqual([['blob:rec']]);
    await view.unmount();
  });
});

// A WebM made by MediaRecorder has no duration in its header: the element says
// Infinity at loadedmetadata and learns the real length only once it has read
// to the end. The timeline and the slider were stuck at 0:00.000 for good.
describe('a recording whose length the header does not give', () => {
  const mount = async (ops) => {
    const view = await renderComponent(<MediaPlayer mediaOps={ops} />);
    const element = view.container.querySelector('video');
    const seeks = [];
    let duration = Infinity;
    Object.defineProperty(element, 'duration', { get: () => duration, configurable: true });
    Object.defineProperty(element, 'currentTime', {
      get: () => seeks.at(-1) ?? 0,
      set: (t) => {
        seeks.push(t);
      },
      configurable: true,
    });
    return { view, element, seeks, setDuration: (d) => (duration = d) };
  };

  it('finds the length by a seek to the end, then goes back to the start', async () => {
    const ops = mediaOps();
    const { view, element, seeks, setDuration } = await mount(ops);
    await view.step(() => element.dispatchEvent(new Event('loadedmetadata')));
    // Not loaded yet: a play or a seek now would be lost to the one below.
    expect(ops.handleMediaLoaded).not.toHaveBeenCalled();
    expect(ops.handleDurationChange).not.toHaveBeenCalled();
    expect(seeks).toEqual([Number.MAX_SAFE_INTEGER]);
    setDuration(24.923);
    await view.step(() => element.dispatchEvent(new Event('durationchange')));
    expect(ops.handleDurationChange).toHaveBeenLastCalledWith(24.923);
    expect(seeks.at(-1)).toBe(0);
    expect(ops.handleMediaLoaded).toHaveBeenCalledWith('blob:rec');
    await view.unmount();
  });

  it('takes a length the element learns later, from playing to the end', async () => {
    const ops = mediaOps();
    const { view, element, setDuration } = await mount(ops);
    setDuration(12);
    await view.step(() => element.dispatchEvent(new Event('loadedmetadata')));
    expect(ops.handleDurationChange).toHaveBeenLastCalledWith(12);
    expect(ops.handleMediaLoaded).toHaveBeenCalledTimes(1);
    setDuration(12.5);
    await view.step(() => element.dispatchEvent(new Event('durationchange')));
    expect(ops.handleDurationChange).toHaveBeenLastCalledWith(12.5);
    expect(ops.handleMediaLoaded).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});

describe('the element failing to read its link', () => {
  const failWith = async (view, code) => {
    const element = view.container.querySelector('video');
    Object.defineProperty(element, 'error', { value: { code }, configurable: true });
    await view.step(() => element.dispatchEvent(new Event('error')));
  };
  const tryAgain = (container) =>
    all(container, 'button').find((b) => b.textContent === 'Try again');

  it('says nothing while a new link is on its way', async () => {
    const ops = mediaOps({ relinkMedia: vi.fn(() => true), retryMedia: vi.fn() });
    const view = await renderComponent(<MediaPlayer mediaOps={ops} />);
    await failWith(view, 2);
    expect(ops.relinkMedia).toHaveBeenCalledWith(2);
    expect(banner(view.container)).toBe('none');
    await view.unmount();
  });

  it('offers Try again for a dropped connection, and clears for the new link', async () => {
    const ops = mediaOps({ relinkMedia: vi.fn(() => false), retryMedia: vi.fn() });
    const view = await renderComponent(<MediaPlayer mediaOps={ops} />);
    await failWith(view, 2);
    expect(view.container.textContent).toContain('The recording stopped loading.');
    await view.step(() => tryAgain(view.container).click());
    expect(ops.retryMedia).toHaveBeenCalledTimes(1);
    expect(banner(view.container)).toBe('none');

    await failWith(view, 4);
    expect(banner(view.container)).toBe('shown');
    expect(tryAgain(view.container)).toBeTruthy();
    // The new link arrives: the old link's error goes with it.
    await view.rerender(<MediaPlayer mediaOps={{ ...ops, authenticatedMediaUrl: 'blob:other' }} />);
    expect(banner(view.container)).toBe('none');
    await view.unmount();
  });

  it('offers nothing for a file that does not decode', async () => {
    const ops = mediaOps({ relinkMedia: vi.fn(() => false), retryMedia: vi.fn() });
    const view = await renderComponent(<MediaPlayer mediaOps={ops} />);
    await failWith(view, 3);
    expect(banner(view.container)).toBe('shown');
    expect(tryAgain(view.container)).toBeUndefined();
    await view.unmount();
  });

  // The channel list, for a recording with two or more channels: the speaker
  // on each (what the document says, else the channel's number), Mute, Solo.
  it('lists the channels of a multichannel recording, and none of a mono one', async () => {
    const channels = {
      channelCount: 2,
      channelSpeakers: ['Ana', ''],
      channelMix: { muted: new Set(), solo: new Set([1]) },
      toggleChannelMute: vi.fn(),
      toggleChannelSolo: vi.fn(),
      setChannelSpeaker: vi.fn(),
      doc: { knownSpeakers: ['Ana'] },
    };
    const view = await renderComponent(<MediaPlayer mediaOps={mediaOps(channels)} />);
    expect(view.container.querySelectorAll('[data-channel]')).toHaveLength(2);
    expect(view.container.querySelector('[aria-label="Ana speaker"]').value).toBe('Ana');
    expect(
      view.container.querySelector('[aria-label="Solo Channel 2"]').getAttribute('aria-pressed'),
    ).toBe('true');
    await view.step(() => view.container.querySelector('[aria-label="Mute Ana"]').click());
    expect(channels.toggleChannelMute).toHaveBeenCalledWith(0);
    await view.rerender(<MediaPlayer mediaOps={mediaOps({ ...channels, channelCount: 1 })} />);
    expect(view.container.querySelector('[data-channel-list]')).toBeNull();
    await view.unmount();
  });

  // A recording with no speakers on its channels shows as any other, whatever
  // its channel count: no channel list and nothing in the header to add one.
  it('a stereo recording with no channelSpeakers shows nothing extra', async () => {
    const ops = {
      channelCount: 2,
      channelSpeakers: null,
      channelMix: { muted: new Set(), solo: new Set() },
      doc: { knownSpeakers: [] },
    };
    const view = await renderComponent(<MediaPlayer mediaOps={mediaOps(ops)} />);
    expect(view.container.querySelector('[data-channel-list]')).toBeNull();
    expect(view.container.textContent).not.toContain('per channel');
    expect(all(view.container, 'button').map((b) => b.getAttribute('aria-label'))).not.toContain(
      'Speakers per channel',
    );
    await view.rerender(<MediaPlayer mediaOps={mediaOps({ ...ops, channelSpeakers: ['', ''] })} />);
    expect(view.container.querySelectorAll('[data-channel]')).toHaveLength(2);
    await view.unmount();
  });
});

describe('a version from History', () => {
  // The media route has no as-of: the old transcript stands over the recording
  // the document has now, and nothing said so.
  it('says the recording is the current one', async () => {
    const view = await renderComponent(<MediaPlayer mediaOps={mediaOps()} past />);
    expect(view.container.textContent).toContain('The document’s current recording');
  });

  it('says nothing of it on the document as it is now', async () => {
    const view = await renderComponent(<MediaPlayer mediaOps={mediaOps()} />);
    expect(view.container.textContent).not.toContain('current recording');
  });
});

describe('the player row', () => {
  // The tab gives the player a box of the layout's own for the picture,
  // beside the rows on a wide window. The element is mounted there once, and
  // not until the box is there, so the recording is not loaded twice.
  it('puts the element in the slot it is given', async () => {
    const slot = document.createElement('div');
    document.body.appendChild(slot);
    const view = await renderComponent(<MediaPlayer mediaOps={mediaOps()} videoSlot={slot} />);
    expect(view.container.querySelector('video')).toBeNull();
    expect(slot.querySelector('video')).not.toBeNull();
    await view.unmount();
    slot.remove();
  });

  it('waits for a slot that is not mounted yet', async () => {
    const ops = mediaOps();
    const view = await renderComponent(<MediaPlayer mediaOps={ops} videoSlot={null} />);
    expect(document.querySelector('video')).toBeNull();
    expect(ops.setMediaElement).not.toHaveBeenCalled();
    await view.unmount();
  });

  // Run openers the tab supplies sit at the end of the row.
  it('shows the actions it is given', async () => {
    const view = await renderComponent(
      <MediaPlayer mediaOps={mediaOps()} actions={<button type="button">Run it</button>} />,
    );
    expect(all(view.container, 'button').some((b) => b.textContent === 'Run it')).toBe(true);
  });
});

// A recording whose sound and the player's length for it disagree
// (soundLength.js): both lengths and what to do, in an info notice, to whoever
// can upload it again, and never of a video, whose length is its picture's.
describe('a recording whose lengths disagree', () => {
  const mismatch = { lengthMismatch: { sound: 3.684, length: 12 } };
  const mountAs = async (props, { width = 0 } = {}) => {
    const view = await renderComponent(<MediaPlayer mediaOps={mediaOps(mismatch)} {...props} />);
    const element = view.container.querySelector('video');
    Object.defineProperty(element, 'videoWidth', { value: width });
    Object.defineProperty(element, 'videoHeight', { value: width });
    await view.step(() => element.dispatchEvent(new Event('loadedmetadata')));
    return view;
  };
  const shown = (view) => view.container.querySelector('[data-length-mismatch]');

  it('says so with both lengths as information, and says nothing otherwise', async () => {
    const view = await mountAs({});
    expect(shown(view).getAttribute('data-tone')).toBe('info');
    expect(shown(view).textContent).toBe(
      'The recording has 0:03.684 of sound, but its timeline runs to 0:12.000. Convert the file to MP3 or PCM WAV and upload it again.',
    );
    expect(shown(view).querySelector('button')).toBeNull();
    await view.rerender(<MediaPlayer mediaOps={mediaOps({ lengthMismatch: null })} />);
    expect(shown(view)).toBeNull();
    await view.unmount();
  });

  it('says nothing to a reader, nor of a video', async () => {
    const reader = await mountAs({ readOnly: true });
    expect(shown(reader)).toBeNull();
    await reader.unmount();
    const video = await mountAs({}, { width: 320 });
    expect(shown(video)).toBeNull();
    await video.unmount();
  });
});
