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
    expect(onChange).toHaveBeenLastCalledWith(null);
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
