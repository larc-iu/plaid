import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createStretchPlayer } from './stretchPlayer.js';

// Whether the recording is an MP3 of variable bitrate is read from its link
// (mp3Seekable.js, tested on its own). Here it is none unless a test says so.
const mp3 = vi.hoisted(() => ({ variable: false }));
vi.mock('../../../domain/media/mp3Seekable.js', () => ({
  isVariableMp3At: async () => mp3.variable,
  seekableMp3: async (blob) => blob,
}));

// The link and the element around one stretch's play. The start, the stop at
// the end and the switch between sentences are IgtEditor.sentencePlay.test.js.

const fakeElement = () => {
  const el = {
    paused: true,
    currentTime: 0,
    src: '',
    listeners: {},
    play: vi.fn(() => {
      el.paused = false;
      return Promise.resolve();
    }),
    pause: vi.fn(() => {
      el.paused = true;
    }),
    addEventListener: (type, fn) => {
      el.listeners[type] = fn;
    },
    removeEventListener: () => {},
    removeAttribute: () => {},
    load: () => {},
  };
  return el;
};

const later = (ms) => new Date(Date.now() + ms).toISOString();
const flush = () => new Promise((r) => setTimeout(r, 0));

let el;
let getLink;
let onChange;
let onError;
let player;

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  el = fakeElement();
  let n = 0;
  getLink = vi.fn(async () => {
    n += 1;
    return { url: `https://core.test/m?link=${n}`, expiresAt: later(6 * 3600_000) };
  });
  onChange = vi.fn();
  onError = vi.fn();
  player = createStretchPlayer({ getLink, onChange, onError, makeElement: () => el });
});
afterEach(() => vi.unstubAllGlobals());

describe('the stretch player', () => {
  it('keeps its link for the same recording', async () => {
    await player.play('s-1', { start: 1, end: 2 }, 'rec-1');
    await player.play('s-2', { start: 3, end: 4 }, 'rec-1');
    expect(getLink).toHaveBeenCalledTimes(1);
  });

  it('asks for a new link for another recording, and for one about to expire', async () => {
    await player.play('s-1', { start: 1, end: 2 }, 'rec-1');
    await player.play('s-1', { start: 1, end: 2 }, 'rec-2');
    expect(getLink).toHaveBeenCalledTimes(2);
    expect(el.src).toBe('https://core.test/m?link=2');
    getLink.mockResolvedValueOnce({ url: 'https://core.test/m?link=soon', expiresAt: later(1000) });
    await player.play('s-1', { start: 1, end: 2 }, 'rec-3');
    await player.play('s-1', { start: 1, end: 2 }, 'rec-3');
    expect(getLink).toHaveBeenCalledTimes(4);
  });

  it('stops on an element error, says so, and asks for a new link next time', async () => {
    await player.play('s-1', { start: 1, end: 2 }, 'rec-1');
    expect(player.playing).toBe('s-1');
    el.listeners.error();
    expect(player.playing).toBe(null);
    expect(onChange).toHaveBeenLastCalledWith(null, 's-1');
    expect(onError).toHaveBeenCalledTimes(1);
    await player.play('s-1', { start: 1, end: 2 }, 'rec-1');
    expect(getLink).toHaveBeenCalledTimes(2);
  });

  it('says when the link cannot be had, and plays nothing', async () => {
    getLink.mockRejectedValueOnce(new Error('403'));
    await player.play('s-1', { start: 1, end: 2 }, 'rec-1');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(player.playing).toBe(null);
    expect(el.play).not.toHaveBeenCalled();
  });

  it('reads the recording only as far as a play needs', async () => {
    await player.play('s-1', { start: 1, end: 2 }, 'rec-1');
    expect(el.preload).toBe('metadata');
  });

  it('stops at the end on a timeupdate, as in a hidden tab where no frame runs', async () => {
    await player.play('s-1', { start: 1, end: 2 }, 'rec-1');
    el.currentTime = 1.5;
    el.listeners.timeupdate();
    expect(el.paused).toBe(false);
    el.currentTime = 2.2;
    el.listeners.timeupdate();
    expect(el.paused).toBe(true);
    expect(el.currentTime).toBe(2);
    expect(player.playing).toBe(null);
    expect(onChange).toHaveBeenLastCalledWith(null, 's-1');
  });

  it('pays no heed to the timeupdate of a pause before the next play has started', async () => {
    await player.play('s-1', { start: 1, end: 2 }, 'rec-1');
    let release;
    getLink.mockImplementationOnce(() => new Promise((r) => (release = r)));
    const next = player.play('s-2', { start: 3, end: 4 }, 'rec-2');
    // The pause of s-1 sends a timeupdate while s-2's link is on its way.
    el.listeners.timeupdate();
    expect(player.playing).toBe('s-2');
    release({ url: 'https://core.test/m?link=x', expiresAt: later(6 * 3600_000) });
    await next;
    expect(player.playing).toBe('s-2');
    expect(el.currentTime).toBe(3);
  });

  it('asks for the link before telling anyone of the press', async () => {
    const order = [];
    getLink.mockImplementationOnce(async () => {
      order.push('link');
      return { url: 'https://core.test/m?link=1' };
    });
    onChange.mockImplementation(() => order.push('told'));
    await player.play('s-1', { start: 1, end: 2 }, 'rec-1');
    expect(order).toEqual(['link', 'told']);
  });

  describe('with an MP3 of variable bitrate', () => {
    let release;
    let onWaiting;
    beforeEach(() => {
      mp3.variable = true;
      onWaiting = vi.fn();
      vi.stubGlobal(
        'fetch',
        vi.fn(() => new Promise((resolve, reject) => (release = { resolve, reject }))),
      );
      player = createStretchPlayer({
        getLink,
        onChange,
        onError,
        onWaiting,
        makeElement: () => el,
      });
    });
    afterEach(() => {
      mp3.variable = false;
    });
    const answer = () => release.resolve({ ok: true, blob: async () => new Blob(['x']) });

    it('reads it whole first, says it is waiting, and plays the copy from then on', async () => {
      const playing = player.play('s-1', { start: 1, end: 2 }, 'rec-1');
      await flush();
      expect(el.play).not.toHaveBeenCalled();
      expect(onWaiting.mock.calls).toEqual([['s-1']]);
      answer();
      await playing;
      expect(onWaiting).toHaveBeenLastCalledWith(null);
      expect(el.src).toMatch(/^blob:/);
      expect(el.currentTime).toBe(1);
      expect(el.play).toHaveBeenCalledTimes(1);
      await player.play('s-2', { start: 3, end: 4 }, 'rec-1');
      expect(el.currentTime).toBe(3);
      expect(getLink).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledTimes(1);
      const revoke = vi.spyOn(URL, 'revokeObjectURL');
      const file = el.src;
      player.destroy();
      expect(revoke).toHaveBeenCalledWith(file);
    });

    it('plays the stretch asked for last, from one read, and none after a stop', async () => {
      const first = player.play('s-1', { start: 1, end: 2 }, 'rec-1');
      await flush();
      const second = player.play('s-2', { start: 3, end: 4 }, 'rec-1');
      await flush();
      expect(onWaiting).toHaveBeenLastCalledWith('s-2');
      player.stop();
      expect(onWaiting).toHaveBeenLastCalledWith(null);
      const third = player.play('s-3', { start: 5, end: 6 }, 'rec-1');
      await flush();
      answer();
      await Promise.all([first, second, third]);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(el.play).toHaveBeenCalledTimes(1);
      expect(el.currentTime).toBe(5);
    });

    it('plays the stretch asked for last when its link comes before the first one’s', async () => {
      const links = [];
      getLink.mockImplementation(() => new Promise((resolve) => links.push(resolve)));
      const first = player.play('s-1', { start: 1, end: 2 }, 'rec-1');
      const second = player.play('s-2', { start: 3, end: 4 }, 'rec-1');
      links[1]({ url: 'https://core.test/m?link=2', expiresAt: later(3600_000) });
      await flush();
      expect(fetch).toHaveBeenCalledTimes(1);
      const { signal } = fetch.mock.calls[0][1];
      links[0]({ url: 'https://core.test/m?link=1', expiresAt: later(3600_000) });
      await flush();
      expect(signal.aborted).toBe(false);
      answer();
      await Promise.all([first, second]);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(el.src).toMatch(/^blob:/);
      expect(el.currentTime).toBe(3);
      expect(onError).not.toHaveBeenCalled();
    });

    it('reads nothing when the page has gone before its link comes', async () => {
      const playing = player.play('s-1', { start: 1, end: 2 }, 'rec-1');
      player.destroy();
      await playing;
      await flush();
      expect(fetch).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    });

    it('says when it cannot be read, and reads it again at the next play', async () => {
      const playing = player.play('s-1', { start: 1, end: 2 }, 'rec-1');
      await flush();
      release.reject(new Error('gone'));
      await playing;
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onWaiting).toHaveBeenLastCalledWith(null);
      expect(player.playing).toBe(null);
      const again = player.play('s-1', { start: 1, end: 2 }, 'rec-1');
      await flush();
      answer();
      await again;
      expect(el.play).toHaveBeenCalledTimes(1);
    });
  });

  it('drops a play stopped while its link is on its way', async () => {
    const playing = player.play('s-1', { start: 1, end: 2 }, 'rec-1');
    expect(player.playing).toBe('s-1');
    player.stop();
    await playing;
    await flush();
    expect(el.play).not.toHaveBeenCalled();
    expect(player.playing).toBe(null);
  });
});
