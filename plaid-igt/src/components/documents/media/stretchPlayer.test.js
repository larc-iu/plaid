import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createStretchPlayer } from './stretchPlayer.js';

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
