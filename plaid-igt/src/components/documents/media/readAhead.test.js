import { describe, it, expect } from 'vitest';
import { createReadAhead, holds } from './readAhead.js';

// A stand-in for the silent element: what the read ahead sets on it.
const fakeElement = () => {
  const listeners = {};
  const el = {
    readyState: 0,
    currentTime: 0,
    loads: 0,
    attrs: {},
    set src(v) {
      this.attrs.src = v;
      this.readyState = 0;
    },
    get src() {
      return this.attrs.src ?? '';
    },
    removeAttribute(name) {
      delete this.attrs[name];
    },
    load() {
      this.loads += 1;
    },
    addEventListener(type, fn) {
      (listeners[type] ??= []).push(fn);
    },
    fire(type) {
      if (type === 'loadedmetadata') this.readyState = 1;
      for (const fn of listeners[type] ?? []) fn();
    },
  };
  return el;
};

const ranges = (...pairs) => ({
  length: pairs.length,
  start: (i) => pairs[i][0],
  end: (i) => pairs[i][1],
});

describe('holds', () => {
  it('says whether one range holds the whole stretch', () => {
    expect(holds(ranges([0, 20]), 5, 7)).toBe(true);
    expect(holds(ranges([0, 6], [6.5, 20]), 5, 7)).toBe(false);
    expect(holds(ranges(), 5, 7)).toBe(false);
    expect(holds(null, 5, 7)).toBe(false);
  });
});

describe('createReadAhead', () => {
  it('gives one silent element the link, and seeks it once the link is read', () => {
    const made = [];
    const ahead = createReadAhead(() => {
      const el = fakeElement();
      made.push(el);
      return el;
    });
    ahead.start('link:a', 120);
    const [el] = made;
    expect(el.muted).toBe(true);
    expect(el.preload).toBe('metadata');
    expect(el.src).toBe('link:a');
    expect(el.currentTime).toBe(0);
    el.fire('loadedmetadata');
    expect(el.currentTime).toBe(120);
  });

  it('seeks the same element for the next stretch, with no new link, and the newest wins', () => {
    const made = [];
    const ahead = createReadAhead(() => {
      const el = fakeElement();
      made.push(el);
      return el;
    });
    ahead.start('link:a', 120);
    made[0].fire('loadedmetadata');
    made[0].attrs.src = 'link:a';
    const setSrc = Object.getOwnPropertyDescriptor(made[0], 'src');
    let srcSets = 0;
    Object.defineProperty(made[0], 'src', {
      set(v) {
        srcSets += 1;
        setSrc.set.call(this, v);
      },
      get: setSrc.get,
    });
    ahead.start('link:a', 200);
    ahead.start('link:a', 40);
    expect(made).toHaveLength(1);
    expect(srcSets).toBe(0);
    expect(made[0].currentTime).toBe(40);
  });

  it('takes a new link, and seeks once that link is read', () => {
    const made = [];
    const ahead = createReadAhead(() => {
      const el = fakeElement();
      made.push(el);
      return el;
    });
    ahead.start('link:a', 120);
    made[0].fire('loadedmetadata');
    ahead.start('link:b', 30);
    expect(made[0].src).toBe('link:b');
    expect(made[0].currentTime).toBe(120);
    made[0].fire('loadedmetadata');
    expect(made[0].currentTime).toBe(30);
  });

  it('lets the link go on stop, and is given it again afterwards', () => {
    const el = fakeElement();
    const ahead = createReadAhead(() => el);
    ahead.stop();
    expect(el.loads).toBe(0);
    ahead.start('link:a', 120);
    ahead.stop();
    expect(el.src).toBe('');
    expect(el.loads).toBe(1);
    el.fire('loadedmetadata');
    expect(el.currentTime).toBe(0);
    ahead.start('link:a', 60);
    expect(el.src).toBe('link:a');
  });

  it('on halt stops a read under way, and only forgets one already done', () => {
    const el = fakeElement();
    const ahead = createReadAhead(() => el);
    ahead.halt();
    ahead.start('link:a', 120);
    el.fire('loadedmetadata');
    el.duration = 600;
    el.buffered = ranges([0, 3], [120, 121]);
    expect(ahead.target()).toBe(120);
    ahead.halt();
    expect(ahead.target()).toBeNull();
    expect(el.src).toBe('');
    expect(el.loads).toBe(1);

    ahead.start('link:a', 60);
    el.fire('loadedmetadata');
    el.buffered = ranges([0, 3], [60, 62.8]);
    ahead.halt();
    expect(ahead.target()).toBeNull();
    expect(el.src).toBe('link:a');
    expect(el.loads).toBe(1);
    // The next read ahead seeks, with no new link.
    ahead.start('link:a', 200);
    expect(el.currentTime).toBe(200);
  });

  it('gives a finished read once, says what it holds, and forgets a read', () => {
    const el = fakeElement();
    const ahead = createReadAhead(() => el);
    expect(ahead.has(10)).toBe(false);
    expect(ahead.finished()).toBeNull();
    ahead.start('link:a', 120);
    el.fire('loadedmetadata');
    el.duration = 600;
    el.buffered = ranges([0, 20], [120, 121]);
    expect(ahead.has(5)).toBe(true);
    expect(ahead.finished()).toBeNull();
    expect(ahead.target()).toBe(120);
    el.buffered = ranges([0, 20], [120, 122.8]);
    expect(ahead.finished()).toBe(120);
    expect(ahead.finished()).toBeNull();
    expect(ahead.target()).toBeNull();
    ahead.start('link:a', 300);
    ahead.forget();
    expect(ahead.target()).toBeNull();
    // Let go of the link, it holds nothing.
    ahead.stop();
    expect(ahead.has(5)).toBe(false);
  });
});
