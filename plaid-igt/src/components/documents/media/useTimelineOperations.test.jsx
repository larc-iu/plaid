import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mountDocumentHook, fakeDocument, fakeClient } from '@/test/mountDocumentHook.jsx';
import { fakeRaf } from '@/test/fakeRaf.js';
import { useMediaOperations } from './useMediaOperations.js';
import { OPEN_ZOOM, useTimelineOperations } from './useTimelineOperations.js';
import { createPlaybackClock } from './playbackClock.js';
import { readTimelineView, writePlaybackPosition, writeTimelineView } from './timelineView.js';

// The timeline's two moving parts: the needle, which follows the tab's
// playback clock with no render, and the drag that makes a selection.
//
// The drag keeps its origin in React state, so a second gesture could carry
// the first one's start. What is asserted here is where the needle was SHOWN
// after each step, and what each gesture did with the pointer it was handed.
//
// One `step` per event, because that is what a browser does: mousedown and
// mouseup are discrete, and React commits between them. Two events inside one
// `act` commit nothing until the act ends, which is a state the real timeline
// is never in.

// Whether the recording is an MP3 of variable bitrate is read from its link
// (mp3Seekable.js, tested on its own). Here it is none.
vi.mock('../../../domain/media/mp3Seekable.js', async (importOriginal) => ({
  ...(await importOriginal()),
  isVariableMp3At: async () => false,
}));
let raf;
beforeEach(() => {
  raf = fakeRaf().install();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// A recording the hook can read a clock off and seek.
const fakeMediaElement = (over = {}) => ({
  currentTime: 0,
  duration: 60,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  ...over,
});

// The media tab's operations object, as the timeline sees it. A fresh one per
// render in the app, so nothing here may depend on its identity.
const makeOps = (over = {}) => {
  const clock = over.clock ?? createPlaybackClock();
  return {
    clock,
    doc: { alignmentTokens: over.alignmentTokens ?? [] },
    // Both, as the real operations object carries them: the ref for the media
    // tab's own imperative work, the state for everything that has to re-render
    // when the element arrives. The timeline must read the state.
    mediaElement: 'mediaElement' in over ? over.mediaElement : fakeMediaElement(),
    mediaElementRef: { current: over.mediaElement ?? null },
    // The element has read the file, which is when the length is known.
    mediaReady: true,
    duration: 60,
    pixelsPerSecond: 10,
    currentTime: 0,
    isPlaying: false,
    selection: null,
    mediaBlob: null,
    setCurrentTime: vi.fn((t) => clock.set(t)),
    // As the real one: a ready element takes the place, and the clock with it.
    moveTo: vi.fn(function moveTo(t) {
      if (!this.mediaReady || !this.mediaElement) return false;
      this.mediaElement.currentTime = t;
      this.setCurrentTime(t);
      return true;
    }),
    setPlayingSelection: vi.fn(),
    setSelection: vi.fn(),
    playedAs: vi.fn(),
    selectBlock: vi.fn(),
    setPixelsPerSecond: vi.fn(),
    ...over,
  };
};

// The bit of the Timeline the hook needs to exist: a scrolling box, the lane
// that takes the pointer, and the needle it moves.
// Every render of the lane is counted, so a test can say that something
// happened with no render at all.
let renderCount = 0;
const lane = (ops) => (
  renderCount++,
  (
    <div ref={ops.attachTimelineContainer}>
      <div
        ref={ops.timelineRef}
        data-testid="lane"
        onMouseDown={ops.handleMouseDown}
        onMouseMove={ops.handleMouseMove}
        onMouseUp={ops.handleMouseUp}
      >
        <div ref={ops.needleRef} data-testid="needle" />
      </div>
    </div>
  )
);

const needle = (h) => h.container.querySelector('[data-testid="needle"]').style.transform;
// Where the needle stands for a time, at the fakes' zoom of 10 px/s unless
// another is named, on a whole pixel.
const at = (seconds, pps = 10) => `translateX(${Math.round(seconds * pps)}px)`;

// One pointer event, committed before the next one is sent. `clientX` is a
// pixel on the lane, which starts at 0 in this environment, so at 10 px/s a
// clientX of 50 is five seconds in.
// A move is drawn at the next frame, so a move is followed by one.
const mouse = (h, type, clientX) =>
  h.step(() => {
    h.container
      .querySelector('[data-testid="lane"]')
      .dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX }));
    if (type === 'mousemove') raf.pump();
  });

const mount = (ops, extra = {}) =>
  mountDocumentHook(useTimelineOperations, { args: [ops], render: lane, ...extra });

describe('useTimelineOperations: the needle', () => {
  it('a click lands the needle where the pointer was', async () => {
    const media = fakeMediaElement();
    const ops = makeOps({ isPlaying: true, mediaElement: media });
    const h = await mount(ops);
    expect(needle(h)).toBe(at(0));

    // A press and a release a few pixels apart is a click, not a drag: it
    // seeks rather than selecting.
    await mouse(h, 'mousedown', 50);
    await mouse(h, 'mouseup', 50.5);
    expect(media.currentTime).toBe(5);
    expect(ops.setSelection).not.toHaveBeenCalled();
    expect(needle(h)).toBe(at(5));
    await h.unmount();
  });

  it('a click pressed before the length of the recording is known is still a click', async () => {
    // The length arrives with the recording's metadata, and a press on the
    // timeline can come first. Read as a recording 0 s long, the press was
    // pinned to 0 s, the release after the length arrived was not, and the
    // click became a drag from the start: a selection, and a "New segment"
    // new-segment row that took the caret from the row the click was focusing.
    const media = fakeMediaElement();
    const before = makeOps({ duration: 0, mediaReady: false, mediaElement: media });
    const h = await mount(before);

    await mouse(h, 'mousedown', 50);
    await h.setInputs({ args: [{ ...before, duration: 60, mediaReady: true }] });
    await mouse(h, 'mouseup', 50.5);

    expect(before.setSelection).not.toHaveBeenCalled();
    expect(media.currentTime).toBe(5);
    await h.unmount();
  });

  it('a drag makes a selection and leaves playback where it was', async () => {
    const media = fakeMediaElement({ currentTime: 2 });
    const ops = makeOps({ isPlaying: true, mediaElement: media });
    ops.clock.set(2);
    const h = await mount(ops);
    expect(needle(h)).toBe(at(2));

    await mouse(h, 'mousedown', 50);
    await mouse(h, 'mousemove', 200);
    await mouse(h, 'mouseup', 200);
    expect(ops.setSelection).toHaveBeenCalledWith({ start: 5, end: 20, free: true });
    expect(media.currentTime).toBe(2);
    expect(needle(h)).toBe(at(2));
    await h.unmount();
  });

  it('zoomed to a millisecond a pixel, a short drag selects and a press that hardly moved still seeks', async () => {
    // Measured in time, a tenth of a second was a hundred pixels at this
    // zoom: a drag of fifty seeked instead of selecting.
    const media = fakeMediaElement();
    const ops = makeOps({ pixelsPerSecond: 1000, mediaElement: media });
    const h = await mount(ops);

    await mouse(h, 'mousedown', 5000);
    await mouse(h, 'mousemove', 5050);
    await mouse(h, 'mouseup', 5050);
    expect(ops.setSelection).toHaveBeenLastCalledWith({ start: 5, end: 5.05, free: true });

    await mouse(h, 'mousedown', 7000);
    await mouse(h, 'mouseup', 7002);
    expect(ops.setSelection).toHaveBeenCalledTimes(1);
    expect(media.currentTime).toBe(7);
    await h.unmount();
  });

  it('a second drag uses its own origin', async () => {
    const ops = makeOps({ isPlaying: true });
    const h = await mount(ops);

    await mouse(h, 'mousedown', 50);
    await mouse(h, 'mousemove', 200);
    await mouse(h, 'mouseup', 200);
    expect(ops.setSelection).toHaveBeenLastCalledWith({ start: 5, end: 20, free: true });

    await mouse(h, 'mousedown', 300);
    await mouse(h, 'mousemove', 320);
    expect(h.api.tempSelection).toEqual({ start: 30, end: 32 });

    await mouse(h, 'mouseup', 320);
    expect(ops.setSelection).toHaveBeenLastCalledWith({ start: 30, end: 32, free: true });
    await h.unmount();
  });

  it('follows the clock with no render, and a render never pulls it back', async () => {
    const ops = makeOps({ isPlaying: true });
    const h = await mount(ops);
    const renders = renderCount;
    // What the tab's playback loop does every frame.
    ops.clock.set(4);
    expect(needle(h)).toBe(at(4));
    expect(renderCount).toBe(renders);
    // The tab's React time lags the clock while playing. A render with it
    // leaves the needle where the clock put it.
    await h.setInputs({ args: [{ ...ops, currentTime: 3.8 }] });
    expect(needle(h)).toBe(at(4));
    await h.unmount();
  });

  it('stands on a whole device pixel', async () => {
    const ops = makeOps({ isPlaying: true });
    const h = await mount(ops);
    ops.clock.set(4.26);
    expect(needle(h)).toBe('translateX(43px)');
    const dpr = window.devicePixelRatio;
    window.devicePixelRatio = 2;
    try {
      ops.clock.set(4.24);
      expect(needle(h)).toBe('translateX(42.5px)');
    } finally {
      window.devicePixelRatio = dpr;
    }
    await h.unmount();
  });

  it('a zoom moves the needle with the track', async () => {
    const ops = makeOps();
    ops.clock.set(6);
    const h = await mount(ops);
    await h.setInputs({ args: [{ ...ops, pixelsPerSecond: 40 }] });
    expect(needle(h)).toBe(at(6, 40));
    await h.unmount();
  });

  it('stops following the clock once unmounted', async () => {
    const ops = makeOps();
    const h = await mount(ops);
    const el = h.container.querySelector('[data-testid="needle"]');
    await h.unmount();
    ops.clock.set(9);
    expect(el.style.transform).toBe(at(0));
  });
});

// The seam between the player and the timeline: the player mounts the element
// and the timeline draws from it. Both hooks run here, over one fake document.
// With no recording on it nothing is asked for. With one, the link and the
// fetch answer at once, named for the recording.
const usePlayerAndTimeline = (showElement) => {
  const mediaOps = useMediaOperations();
  const timelineOps = useTimelineOperations(mediaOps);
  return { showElement, mediaOps, timelineOps };
};

const playerAndLane = (api) => (
  <>
    {api.showElement && <video ref={api.mediaOps.setMediaElement} data-testid="player" />}
    {lane(api.timelineOps)}
  </>
);

const mountBoth = (showElement, { recording = null } = {}) => {
  if (recording) {
    // The whole file never arrives: the element plays the link throughout.
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );
  }
  const mediaLink = async () => ({ url: `link:${recording}`, expiresAt: '2026-10-09T23:00:00Z' });
  return mountDocumentHook(usePlayerAndTimeline, {
    doc: fakeDocument({ document: { mediaUrl: recording && `/media?v=${recording}` } }),
    ctx: { client: fakeClient({ documents: { mediaLink } }), canWrite: true },
    args: [showElement],
    render: playerAndLane,
  });
};

describe('the timeline and the player', () => {
  it('the playback loop starts on the first frame after the element mounts', async () => {
    const h = await mountBoth(false);
    await h.step(() => h.api.mediaOps.handleDurationChange(60));
    // Playback is already running when the element arrives, which is the case
    // a ref read during render can never see.
    await h.step(() => h.api.mediaOps.handlePlayingChange(true));
    expect(raf.pending).toBe(0);

    await h.setInputs({ args: [true] });

    // Nothing else was touched: mounting the element is the only thing that
    // has happened since.
    expect(raf.pending).toBe(1);
    const el = h.container.querySelector('[data-testid="player"]');
    el.currentTime = 4;
    await h.step(() => raf.pump());
    expect(needle(h)).toBe(at(4, 25));

    // And it goes again when the element does.
    await h.setInputs({ args: [false] });
    expect(raf.pending).toBe(0);
    await h.unmount();
  });

  it('playback re-renders neither hook, frame by frame or a few times a second; the clock has the time', async () => {
    const h = await mountBoth(true);
    await h.step(() => h.api.mediaOps.handleDurationChange(60));
    await h.step(() => h.api.mediaOps.handlePlayingChange(true));
    const el = h.container.querySelector('[data-testid="player"]');
    // The first frame shows the time at once.
    el.currentTime = 1;
    await h.step(() => raf.pump(1000));
    const renders = renderCount;
    el.currentTime = 1.016;
    await h.step(() => raf.pump(1016));
    expect(needle(h)).toBe(at(1.016, 25));
    expect(renderCount).toBe(renders);
    // A fifth of a second on, still nothing re-renders: what shows the time
    // as text reads the clock itself (useRunningTime).
    el.currentTime = 1.2;
    await h.step(() => raf.pump(1200));
    expect(renderCount).toBe(renders);
    expect(h.api.mediaOps.clock.get()).toBe(1.2);
    await h.unmount();
  });

  it('a timeline click reaches the element on the commit that mounted it', async () => {
    // The element has to ARRIVE while the timeline is already on screen, and
    // the seek has to be the next thing that happens. Mounted from the first
    // render, and reached through the pointer, this was green under a full
    // revert of the fix it names: a mousedown is a state change, so the
    // re-render it causes fills a ref in before the mouseup seeks.
    const h = await mountBoth(false, { recording: 'rec' });
    await h.step(() => new Promise((r) => setTimeout(r, 0)));
    expect(h.api.mediaOps.authenticatedMediaUrl).toBe('link:rec');
    // A recording with no duration has no positions to click on.
    await h.step(() => h.api.mediaOps.handleDurationChange(60));
    expect(h.container.querySelector('[data-testid="player"]')).toBeNull();

    await h.setInputs({ args: [true] });
    const el = h.container.querySelector('[data-testid="player"]');
    expect(el.currentTime).toBe(0);
    // The element reads the file. It has not re-rendered anything the
    // timeline reads the element from.
    await h.step(() => h.api.mediaOps.handleMediaLoaded('link:rec'));

    // Nothing has re-rendered since the commit that mounted it, which is the
    // state a ref read during render can never leave.
    await h.step(() => h.api.timelineOps.handleTimelineClick(3));
    expect(el.currentTime).toBe(3);

    // And through the pointer, which is how a reader gets there.
    await mouse(h, 'mousedown', 50);
    await mouse(h, 'mouseup', 50.5);
    // 25 px/s is the tab's starting zoom, so 50 px in is two seconds.
    expect(el.currentTime).toBe(2);
    await h.unmount();
  });
});

describe('the timeline before the recording has loaded', () => {
  // The load puts the playhead back to 0, so a seek made before it is lost,
  // and the needle would be left where the click put it.
  it('a click moves neither the element nor the needle', async () => {
    const h = await mountBoth(true, { recording: 'rec' });
    await h.step(() => new Promise((r) => setTimeout(r, 0)));
    await h.step(() => h.api.mediaOps.handleDurationChange(60));
    const el = h.container.querySelector('[data-testid="player"]');
    await h.step(() => h.api.timelineOps.handleTimelineClick(3));
    expect(el.currentTime).toBe(0);
    expect(h.api.mediaOps.clock.get()).toBe(0);

    await h.step(() => h.api.mediaOps.handleMediaLoaded('link:rec'));
    await h.step(() => h.api.timelineOps.handleTimelineClick(3));
    expect(el.currentTime).toBe(3);
    expect(h.api.mediaOps.clock.get()).toBe(3);
    await h.unmount();
  });
});

describe('useTimelineOperations: the wheel', () => {
  it('a scrolling box that mounts later still takes the wheel', async () => {
    let boxMounted = false;
    const ops = makeOps();
    const h = await mountDocumentHook(useTimelineOperations, {
      args: [ops],
      render: (api) => (
        <>
          {boxMounted && <div ref={api.attachTimelineContainer} data-testid="box" />}
          <div ref={api.timelineRef} data-testid="lane" />
        </>
      ),
    });

    boxMounted = true;
    // The SAME operations object, so nothing else about the hook has changed.
    // An effect keyed on anything but the box would not run again.
    await h.setInputs({ args: [ops] });

    const box = h.container.querySelector('[data-testid="box"]');
    Object.defineProperty(box, 'scrollWidth', { value: 1000, configurable: true });
    // A bare wheel pans, by the distance the gesture reports.
    const wheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: 120,
      deltaMode: 0,
    });
    box.dispatchEvent(wheel);

    expect(wheel.defaultPrevented).toBe(true);
    expect(box.scrollLeft).toBe(120);
    await h.unmount();
  });

  // B5: the wheel over a timeline with nothing to pan scrolled nothing.
  it("is the page's when the whole recording fits, and Ctrl+wheel still zooms", async () => {
    const ops = makeOps();
    const h = await mountDocumentHook(useTimelineOperations, {
      args: [ops],
      render: (api) => (
        <>
          <div ref={api.attachTimelineContainer} data-testid="box" />
          <div ref={api.timelineRef} data-testid="lane" />
        </>
      ),
    });
    await h.setInputs({ args: [ops] });
    const box = h.container.querySelector('[data-testid="box"]');
    // jsdom's WheelEvent takes no modifiers, so Ctrl is put on by hand.
    const wheel = (ctrlKey = false) => {
      const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 });
      Object.defineProperty(e, 'ctrlKey', { value: ctrlKey });
      box.dispatchEvent(e);
      return e;
    };
    expect(wheel().defaultPrevented).toBe(false);
    expect(wheel(true).defaultPrevented).toBe(true);
    await h.unmount();
  });

  // Review M1: over the ribbon's band, the wheel scrolled or zoomed the page.
  it("is the timeline's over the band above it too: a wheel pans, Ctrl+wheel zooms", async () => {
    const ops = makeOps();
    const h = await mountDocumentHook(useTimelineOperations, {
      args: [ops],
      render: (api) => (
        <div ref={api.attachWheelArea} data-testid="area">
          <div data-testid="band" />
          <div ref={api.attachTimelineContainer} data-testid="box" />
          <div ref={api.timelineRef} data-testid="lane" />
        </div>
      ),
    });
    await h.setInputs({ args: [ops] });
    const band = h.container.querySelector('[data-testid="band"]');
    const box = h.container.querySelector('[data-testid="box"]');
    Object.defineProperty(box, 'scrollWidth', { value: 1000, configurable: true });
    const wheel = (ctrlKey = false) => {
      const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 });
      Object.defineProperty(e, 'ctrlKey', { value: ctrlKey });
      band.dispatchEvent(e);
      return e;
    };
    expect(wheel().defaultPrevented).toBe(true);
    expect(box.scrollLeft).toBe(120);
    expect(wheel(true).defaultPrevented).toBe(true);
    expect(ops.setPixelsPerSecond).toHaveBeenCalled();
    await h.unmount();
  });
});

// Ctrl+wheel zooms about the pointer. The view is 1000 px wide from x = 200,
// inside a 1 px border, on a 60 s recording at 100 px/s, scrolled to 20 s.
describe('useTimelineOperations: Ctrl+wheel holds the time under the pointer', () => {
  const setup = async (over = {}) => {
    const ops = makeOps({ pixelsPerSecond: 100, ...over });
    const h = await mount(ops);
    const box = h.container.firstChild;
    Object.defineProperty(box, 'clientWidth', { value: 1000 });
    Object.defineProperty(box, 'clientLeft', { value: 1 });
    box.getBoundingClientRect = () => ({ left: 199, right: 1201, width: 1002 });
    box.scrollLeft = 2000;
    let pps = 100;
    const send = (deltaY, clientX, { meta = false } = {}) => {
      const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY });
      Object.defineProperty(e, meta ? 'metaKey' : 'ctrlKey', { value: true });
      Object.defineProperty(e, 'clientX', { value: clientX });
      box.dispatchEvent(e);
      return e;
    };
    // The zoom last asked for, drawn, as the tab's state draws it.
    const draw = async (more = {}) => {
      pps = ops.setPixelsPerSecond.mock.lastCall?.[0] ?? pps;
      await h.setInputs({ args: [{ ...ops, ...more, pixelsPerSecond: pps }] });
      return pps;
    };
    const timeAt = (clientX) => (box.scrollLeft + clientX - 200) / pps;
    return { h, ops, box, send, draw, timeAt };
  };

  for (const [where, clientX, time] of [
    ['left edge', 200, 20],
    ['middle', 700, 25],
    ['right edge', 1200, 30],
  ]) {
    it(`at the ${where}, step by step and back out`, async () => {
      const { h, box, send, draw, timeAt } = await setup();
      for (let i = 0; i < 10; i++) {
        send(-100, clientX, { meta: i % 2 === 1 });
        await draw();
        expect(timeAt(clientX)).toBeCloseTo(time, 6);
      }
      for (let i = 0; i < 10; i++) {
        send(100, clientX);
        await draw();
      }
      expect(timeAt(clientX)).toBeCloseTo(time, 6);
      expect(box.scrollLeft).toBeCloseTo(2000, 6);
      await h.unmount();
    });
  }

  it('counts every step sent before the zoom is drawn', async () => {
    const { h, send, draw, timeAt } = await setup();
    for (let i = 0; i < 3; i++) send(-100, 700);
    expect(await draw()).toBeCloseTo(133.1, 6);
    expect(timeAt(700)).toBeCloseTo(25, 6);
    await h.unmount();
  });

  // A pinch on a trackpad comes as many small Ctrl+wheel events, each the
  // fingers' own spread since the last: 100 * ln(scale) in Chrome.
  it('a pinch zooms by as much as the fingers spread, however many events it comes in', async () => {
    for (const events of [10, 40]) {
      const { h, send, draw, timeAt } = await setup();
      for (let i = 0; i < events; i++) {
        send((-100 * Math.log(1.5)) / events, 700);
        await draw();
      }
      expect(await draw()).toBeCloseTo(150, 6);
      expect(timeAt(700)).toBeCloseTo(25, 6);
      for (let i = 0; i < events; i++) send((100 * Math.log(1.5)) / events, 700);
      expect(await draw()).toBeCloseTo(100, 6);
      await h.unmount();
    }
  });

  it('a notch of a mouse wheel is one step, whatever distance it reports', async () => {
    for (const delta of [100, 120, 53]) {
      const { h, send, draw } = await setup();
      send(-delta, 700);
      expect(await draw()).toBeCloseTo(110, 6);
      send(delta, 700);
      expect(await draw()).toBeCloseTo(100, 6);
      await h.unmount();
    }
  });

  it('moves nothing at the ends of the zoom, or for a wheel turned sideways', async () => {
    const { h, ops, box, send } = await setup({ pixelsPerSecond: 1000 });
    expect(send(-100, 700).defaultPrevented).toBe(true);
    expect(send(0, 700).defaultPrevented).toBe(true);
    expect(ops.setPixelsPerSecond).not.toHaveBeenCalled();
    expect(box.scrollLeft).toBe(2000);
    await h.unmount();
  });

  // The playhead at 21 s, the pointer at 29 s: zoomed in, the playhead is out
  // of the view, and the next frame of playback pulled the view back to it.
  it('is not undone by playback, which is followed again once it is moved', async () => {
    const heard = {};
    const media = fakeMediaElement({
      addEventListener: (type, fn) => {
        heard[type] = fn;
      },
    });
    const { h, ops, box, send, draw, timeAt } = await setup({
      isPlaying: true,
      mediaElement: media,
    });
    ops.clock.set(21);
    for (let i = 0; i < 5; i++) {
      send(-100, 1100);
      await draw();
      ops.clock.set(21 + (i + 1) / 60);
    }
    expect(timeAt(1100)).toBeCloseTo(29, 6);
    // Paused there, the view stays too.
    await draw({ isPlaying: false });
    ops.clock.set(21.2);
    expect(timeAt(1100)).toBeCloseTo(29, 6);
    media.currentTime = 40;
    ops.clock.set(40);
    heard.seeked();
    expect(box.scrollLeft).toBeCloseTo(40 * 161.051 - 250, 3);
    await h.unmount();
  });

  it('follows the playhead again when it runs out of the view the zoom left', async () => {
    const { h, ops, box, send, draw } = await setup({ isPlaying: true });
    ops.clock.set(25);
    send(-100, 700);
    const pps = await draw();
    const { scrollLeft } = box;
    // Near the right edge, still in view: the view stays.
    ops.clock.set((scrollLeft + 990) / pps);
    expect(box.scrollLeft).toBe(scrollLeft);
    ops.clock.set((scrollLeft + 1010) / pps);
    expect(box.scrollLeft).toBeCloseTo(scrollLeft + 1010 - 900, 6);
    await h.unmount();
  });
});

describe('useTimelineOperations: the stretch drawn', () => {
  it('is the screen and half a screen either side, and moves when the screen leaves it', async () => {
    // A screen of 100 px at 10 px/s is ten seconds.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
    const h = await mount(makeOps());
    expect(h.api.drawn).toEqual({ from: 0, to: 15 });
    const box = h.container.firstElementChild;
    // Within what is drawn: nothing moves.
    box.scrollLeft = 40;
    await h.step(() => h.api.handleTimelineScroll());
    expect(h.api.drawn).toEqual({ from: 0, to: 15 });
    // Past it: drawn again around the screen.
    box.scrollLeft = 300;
    await h.step(() => h.api.handleTimelineScroll());
    expect(h.api.drawn).toEqual({ from: 25, to: 45 });
    await h.unmount();
  });
});

describe('useTimelineOperations: resizing a segment', () => {
  const segment = { id: 'a-1', metadata: { timeBegin: 1, timeEnd: 2 } };
  const resizable = () => ({
    alignmentTokens: [segment],
    updateAlignmentBounds: vi.fn(async () => true),
  });
  // A press at clientX, on the edge itself unless a test says otherwise (at
  // 10 px/s the start is at 10 px and the end at 20 px).
  const grab = (clientX) => ({ clientX, stopPropagation: vi.fn(), preventDefault: vi.fn() });
  const move = (clientX) => {
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX }));
    raf.pump();
  };
  const release = () => document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));

  it('draws the last of several moves in a frame once, and a release before the frame saves it and draws nothing', async () => {
    const doc = resizable();
    const h = await mount(makeOps({ doc }));
    await h.step(() => h.api.handleResizeStart(grab(20), segment.id, 'right'));
    await h.step(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 250 }));
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 300 }));
    });
    // Not drawn before its frame.
    expect(h.api.tempTokenBounds).toEqual({ start: 1, end: 2 });
    await h.step(() => raf.pump());
    expect(h.api.tempTokenBounds).toEqual({ start: 1, end: 30 });
    await h.step(() =>
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 350 })),
    );
    await h.step(() => release());
    expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('a-1', { timeBegin: 1, timeEnd: 35 });
    // The frame the last move asked for comes after the release, and changes nothing.
    await h.step(() => raf.pump());
    expect(h.api.tempTokenBounds).toBeNull();
    await h.unmount();
  });

  it('takes a segment by id and drags it as stored, after a text edit moved its offsets and a write moved its start', async () => {
    const doc = resizable();
    const h = await mount(makeOps({ doc }));
    // What the document holds now: the same segment, other offsets and a later
    // start. A block drawn before these writes still names it by id only.
    doc.alignmentTokens = [
      { id: 'a-1', begin: 7, end: 9, metadata: { timeBegin: 1.5, timeEnd: 2 } },
    ];
    await h.step(() => h.api.handleResizeStart(grab(20), 'a-1', 'right'));
    expect(h.api.tempTokenBounds).toEqual({ start: 1.5, end: 2 });
    expect(h.api.resizingId).toBe('a-1');
    await h.step(() => move(300));
    await h.step(() => release());
    expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('a-1', { timeBegin: 1.5, timeEnd: 30 });
    expect(h.api.resizingId).toBeNull();
    await h.unmount();
  });

  it('writes nothing when the segment is gone by the release', async () => {
    const doc = resizable();
    const h = await mount(makeOps({ doc }));
    await h.step(() => h.api.handleResizeStart(grab(20), 'a-1', 'right'));
    await h.step(() => move(300));
    doc.alignmentTokens = [];
    await h.step(() => release());
    expect(doc.updateAlignmentBounds).not.toHaveBeenCalled();
    expect(h.api.isResizing).toBe(false);
    await h.unmount();
  });

  it('commits the bounds of its last move, across separate commits', async () => {
    const doc = resizable();
    const h = await mount(makeOps({ doc }));
    await h.step(() => h.api.handleResizeStart(grab(20), segment.id, 'right'));
    expect(h.api.isResizing).toBe(true);

    await h.step(() => move(300));
    expect(h.api.tempTokenBounds).toEqual({ start: 1, end: 30 });
    await h.step(() => move(400));
    expect(h.api.tempTokenBounds).toEqual({ start: 1, end: 40 });
    await h.step(() => release());

    expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('a-1', { timeBegin: 1, timeEnd: 40 });
    expect(h.api.isResizing).toBe(false);
    expect(h.api.tempTokenBounds).toBeNull();
    await h.unmount();
  });

  it('while an edge saves, the track takes a press and another edge is dragged and saved', async () => {
    const doc = resizable();
    const answers = [];
    doc.updateAlignmentBounds = vi.fn((id, times) => {
      // Shown at once, as the document's own does, and answered much later.
      doc.alignmentTokens = [{ id, metadata: times }];
      return new Promise((resolve) => answers.push(resolve));
    });
    const ops = makeOps({ doc });
    const h = await mount(ops);
    await h.step(() => h.api.handleResizeStart(grab(20), 'a-1', 'right'));
    await h.step(() => move(300));
    await h.step(() => release());
    expect(h.api.isResizing).toBe(false);
    await mouse(h, 'mousedown', 400);
    await mouse(h, 'mouseup', 400);
    expect(ops.mediaElement.currentTime).toBe(40);

    await h.step(() => h.api.handleResizeStart(grab(10), 'a-1', 'left'));
    await h.step(() => move(50));
    // The first save lands in mid-drag, and the drag goes on.
    await h.step(async () => answers[0](true));
    expect(h.api.isResizing).toBe(true);
    await h.step(() => move(80));
    await h.step(() => release());
    expect(doc.updateAlignmentBounds).toHaveBeenLastCalledWith('a-1', {
      timeBegin: 8,
      timeEnd: 30,
    });
    await h.unmount();
  });

  it('commits the last move even when the release lands in the same commit', async () => {
    const doc = resizable();
    const h = await mount(makeOps({ doc }));
    await h.step(() => h.api.handleResizeStart(grab(20), segment.id, 'right'));

    // Both moves and the release before React commits anything: the release
    // must read what the second move worked out, not what it was created with.
    await h.step(() => {
      move(300);
      move(400);
      release();
    });

    expect(doc.updateAlignmentBounds).toHaveBeenCalledTimes(1);
    expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('a-1', { timeBegin: 1, timeEnd: 40 });
    await h.unmount();
  });

  it('a press and release with no move writes nothing', async () => {
    // A stray click on a grip would rewrite the times and confirm a machine
    // segment.
    const doc = resizable();
    const h = await mount(makeOps({ doc }));
    await h.step(() => h.api.handleResizeStart(grab(20), segment.id, 'right'));
    await h.step(() => release());

    expect(doc.updateAlignmentBounds).not.toHaveBeenCalled();
    expect(h.api.isResizing).toBe(false);
    expect(h.api.tempTokenBounds).toBeNull();
    await h.unmount();
  });

  it('a second release writes nothing', async () => {
    const doc = resizable();
    const h = await mount(makeOps({ doc }));
    await h.step(() => h.api.handleResizeStart(grab(20), segment.id, 'right'));
    await h.step(() => {
      move(400);
      release();
      release();
    });

    expect(doc.updateAlignmentBounds).toHaveBeenCalledTimes(1);
    await h.unmount();
  });

  it('the left handle moves the start and leaves the end', async () => {
    const doc = resizable();
    const h = await mount(makeOps({ doc }));
    await h.step(() => h.api.handleResizeStart(grab(10), segment.id, 'left'));
    await h.step(() => move(5));
    await h.step(() => release());

    expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('a-1', { timeBegin: 0.5, timeEnd: 2 });
    await h.unmount();
  });

  it('an edge pressed inside its grip moves by the pointer, not to it', async () => {
    // At a millisecond a pixel, a press 3 px inside the end jumped the edge
    // 3 ms back on the first move.
    const doc = resizable();
    const h = await mount(makeOps({ doc, pixelsPerSecond: 1000 }));
    await h.step(() => h.api.handleResizeStart(grab(1997), segment.id, 'right'));
    await h.step(() => move(1997));
    expect(h.api.tempTokenBounds).toEqual({ start: 1, end: 2 });
    await h.step(() => move(2047));
    expect(h.api.tempTokenBounds.end).toBeCloseTo(2.05, 9);
    await h.step(() => release());

    await h.step(() => h.api.handleResizeStart(grab(1003), segment.id, 'left'));
    await h.step(() => move(1003));
    expect(h.api.tempTokenBounds.start).toBeCloseTo(1, 9);
    await h.step(() => release());
    await h.unmount();
  });
});

// Every drag marks exactly the stretch dragged, from a gap as from inside a
// segment, straight over its neighbours (Luke 2026-12-12: "I still can't seem
// to drag to create an overlapping segment"). Only a dragged edge stops at a
// neighbour, below.
describe('useTimelineOperations: a drag over other segments', () => {
  const seg = (id, timeBegin, timeEnd) => ({ id, metadata: { timeBegin, timeEnd } });

  it('from a gap goes over the segment before it and the one after it', async () => {
    const ops = makeOps({ alignmentTokens: [seg('a', 4, 6.2), seg('b', 9, 12)] });
    const h = await mount(ops);
    await mouse(h, 'mousedown', 80);
    await mouse(h, 'mousemove', 50);
    expect(h.api.tempSelection).toEqual({ start: 5, end: 8 });
    await mouse(h, 'mouseup', 50);
    expect(ops.setSelection).toHaveBeenLastCalledWith({ start: 5, end: 8, free: true });

    await mouse(h, 'mousedown', 70);
    await mouse(h, 'mousemove', 100);
    expect(h.api.tempSelection).toEqual({ start: 7, end: 10 });
    await mouse(h, 'mouseup', 100);
    expect(ops.setSelection).toHaveBeenLastCalledWith({ start: 7, end: 10, free: true });
    await h.unmount();
  });

  it('from a gap goes across two segments, wholly over both', async () => {
    const ops = makeOps({ alignmentTokens: [seg('a', 4, 6.2), seg('b', 9, 12)] });
    const h = await mount(ops);
    await mouse(h, 'mousedown', 20);
    await mouse(h, 'mouseup', 140);
    expect(ops.setSelection).toHaveBeenLastCalledWith({ start: 2, end: 14, free: true });

    await mouse(h, 'mousedown', 140);
    await mouse(h, 'mouseup', 20);
    expect(ops.setSelection).toHaveBeenLastCalledWith({ start: 2, end: 14, free: true });
    await h.unmount();
  });

  // The 2026-12-10 clamp stopped a slip of a pixel into a neighbour at its
  // edge. Now the slip is part of the stretch, an overlap the save labels.
  it('from a gap, a slip of 1 px into the next segment marks the overlap', async () => {
    const ops = makeOps({ alignmentTokens: [seg('a', 4, 6.2), seg('b', 9, 12)] });
    const h = await mount(ops);
    await mouse(h, 'mousedown', 70);
    await mouse(h, 'mouseup', 91);
    expect(ops.setSelection).toHaveBeenLastCalledWith({ start: 7, end: 9.1, free: true });
    await h.unmount();
  });

  // A press that moves less than the click slop is still a click: it seeks
  // and marks nothing, beside a segment as anywhere.
  it.each([1, 2])('a press that moves %i px is a click', async (px) => {
    const ops = makeOps({ alignmentTokens: [seg('a', 4, 6.2)] });
    const h = await mount(ops);
    await mouse(h, 'mousedown', 70);
    await mouse(h, 'mouseup', 70 - px);
    expect(ops.setSelection).not.toHaveBeenCalled();
    await h.unmount();
  });

  it('leaves a drag that starts inside a segment as drawn', async () => {
    const ops = makeOps({ alignmentTokens: [seg('a', 4, 6.2)] });
    const h = await mount(ops);
    await mouse(h, 'mousedown', 50);
    await mouse(h, 'mouseup', 80);
    expect(ops.setSelection).toHaveBeenLastCalledWith({ start: 5, end: 8, free: true });
    await h.unmount();
  });
});

// A drag only marks a stretch, for the new-segment row. A click on a segment
// or a proposal selects it, and is told from a drag by the track on the
// release: the click the browser sends after a drag made over a block lands
// on that block, and must not select it.
describe('useTimelineOperations: a click on the track', () => {
  const click = async (h, x, target = '[data-testid="lane"]') => {
    for (const type of ['mousedown', 'mouseup']) {
      await h.step(() =>
        h.container
          .querySelector(target)
          .dispatchEvent(
            new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x }),
          ),
      );
    }
  };
  // The lane with a segment and a proposal on it.
  const withBlocks = (ops) => (
    <div ref={ops.attachTimelineContainer}>
      <div
        ref={ops.timelineRef}
        data-testid="lane"
        onMouseDown={ops.handleMouseDown}
        onMouseMove={ops.handleMouseMove}
        onMouseUp={ops.handleMouseUp}
      >
        <div ref={ops.needleRef} data-testid="needle" />
        <div data-segment-block="seg-a">
          <span data-testid="seg-text">words</span>
        </div>
        <div data-vad-proposal="vad-4" />
      </div>
    </div>
  );

  it('lets go of a dragged stretch when it lands outside it, and keeps it inside', async () => {
    const outside = makeOps({ selection: { start: 4, end: 6, free: true } });
    const h = await mount(outside);
    await click(h, 80);
    expect(outside.setSelection).toHaveBeenLastCalledWith(null);
    await h.unmount();

    const inside = makeOps({ selection: { start: 4, end: 6, free: true } });
    const k = await mount(inside);
    await click(k, 50);
    expect(inside.setSelection).not.toHaveBeenCalled();
    expect(inside.mediaElement.currentTime).toBe(5);
    await k.unmount();
  });

  it("keeps a segment's selection wherever it lands", async () => {
    const ops = makeOps({ selection: { start: 4, end: 6 } });
    const h = await mount(ops);
    await click(h, 80);
    expect(ops.setSelection).not.toHaveBeenCalled();
    await h.unmount();
  });

  it('selects the segment or the proposal it lands on, and seeks nothing itself', async () => {
    const ops = makeOps();
    const h = await mount(ops, { render: withBlocks });
    await click(h, 50, '[data-testid="seg-text"]');
    expect(ops.selectBlock).toHaveBeenLastCalledWith('seg-a', 5);
    await click(h, 70, '[data-vad-proposal]');
    expect(ops.selectBlock).toHaveBeenLastCalledWith('vad-4', 7);
    expect(ops.mediaElement.currentTime).toBe(0);
    expect(ops.setSelection).not.toHaveBeenCalled();
    await h.unmount();
  });

  it('a drag made over a block marks a stretch and selects no block', async () => {
    const ops = makeOps();
    const h = await mount(ops, { render: withBlocks });
    const seg = '[data-testid="seg-text"]';
    for (const [type, x] of [
      ['mousedown', 50],
      ['mousemove', 80],
      ['mouseup', 80],
    ]) {
      await h.step(() => {
        h.container
          .querySelector(seg)
          .dispatchEvent(
            new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x }),
          );
        if (type === 'mousemove') raf.pump();
      });
    }
    expect(ops.setSelection).toHaveBeenLastCalledWith({ start: 5, end: 8, free: true });
    expect(ops.selectBlock).not.toHaveBeenCalled();
    await h.unmount();
  });

  it("a reader's press selects or seeks, and never marks a stretch", async () => {
    const ops = makeOps();
    const h = await mountDocumentHook(useTimelineOperations, {
      args: [ops, { readOnly: true }],
      render: withBlocks,
    });
    await mouse(h, 'mousedown', 20);
    await mouse(h, 'mousemove', 40);
    expect(h.api.tempSelection).toBeNull();
    await mouse(h, 'mouseup', 40);
    expect(ops.setSelection).not.toHaveBeenCalled();
    expect(ops.mediaElement.currentTime).toBe(2);
    await h.unmount();
  });
});

describe('useTimelineOperations: the view kept per document', () => {
  // The scrolling box a test can scroll: jsdom lays nothing out.
  const box = (h) => h.container.firstChild;

  it('opens where the document was left, and keeps where it is left next', async () => {
    localStorage.clear();
    vi.useFakeTimers();
    try {
      writeTimelineView('doc-7', { pixelsPerSecond: 10, left: 12 });
      const ops = makeOps({ document: { id: 'doc-7' }, pixelsPerSecond: 10 });
      const h = await mount(ops);
      await h.step(() => h.api.openView());
      expect(box(h).scrollLeft).toBe(120);

      // Scrolled on, and left to rest.
      box(h).scrollLeft = 300;
      await h.step(() => h.api.handleTimelineScroll());
      await h.step(() => vi.advanceTimersByTime(500));
      expect(readTimelineView('doc-7')).toEqual({ pixelsPerSecond: 10, left: 30 });
      await h.unmount();
    } finally {
      vi.useRealTimers();
      localStorage.clear();
    }
  });

  it('keeps a scroll made just before the tab is left', async () => {
    localStorage.clear();
    writeTimelineView('doc-13', { pixelsPerSecond: 10, left: 12 });
    const h = await mount(makeOps({ document: { id: 'doc-13' }, pixelsPerSecond: 10 }));
    await h.step(() => h.api.openView());
    box(h).scrollLeft = 300;
    await h.step(() => h.api.handleTimelineScroll());
    await h.unmount();
    expect(readTimelineView('doc-13')).toEqual({ pixelsPerSecond: 10, left: 30 });
    localStorage.clear();
  });

  it('keeps nothing before the view it opens on is back', async () => {
    localStorage.clear();
    vi.useFakeTimers();
    try {
      writeTimelineView('doc-8', { pixelsPerSecond: 10, left: 12 });
      const h = await mount(makeOps({ document: { id: 'doc-8' }, pixelsPerSecond: 10 }));
      await h.step(() => h.api.handleTimelineScroll());
      await h.step(() => vi.advanceTimersByTime(500));
      expect(readTimelineView('doc-8')).toEqual({ pixelsPerSecond: 10, left: 12 });
      await h.unmount();
    } finally {
      vi.useRealTimers();
      localStorage.clear();
    }
  });

  it('a document never opened opens at 100 px/s, playback a quarter of the way in', async () => {
    localStorage.clear();
    writePlaybackPosition('doc-9', null, 30);
    const ops = makeOps({ document: { id: 'doc-9' } });
    const h = await mount(ops);
    Object.defineProperty(box(h), 'clientWidth', { value: 800, configurable: true });
    await h.step(() => h.api.openView());
    expect(ops.setPixelsPerSecond).toHaveBeenCalledWith(OPEN_ZOOM);
    await h.setInputs({ args: [{ ...ops, pixelsPerSecond: OPEN_ZOOM }] });
    // 30 s is 3000 px in, 200 px from the left edge.
    expect(box(h).scrollLeft).toBe(2800);
    await h.unmount();
    localStorage.clear();
  });

  // REV N4: a position kept past the end opened the timeline scrolled to the
  // end while playback was at 0.
  it('a position kept past the end of the recording is ignored', async () => {
    localStorage.clear();
    writePlaybackPosition('doc-12', null, 500);
    const ops = makeOps({ document: { id: 'doc-12' } });
    const h = await mount(ops);
    Object.defineProperty(box(h), 'clientWidth', { value: 800, configurable: true });
    await h.step(() => h.api.openView());
    await h.setInputs({ args: [{ ...ops, pixelsPerSecond: OPEN_ZOOM }] });
    expect(box(h).scrollLeft).toBe(0);
    await h.unmount();
    localStorage.clear();
  });

  it('Fit still fits the recording to the width', async () => {
    localStorage.clear();
    const ops = makeOps({ document: { id: 'doc-11' } });
    const h = await mount(ops);
    Object.defineProperty(box(h), 'clientWidth', { value: 608, configurable: true });
    await h.step(() => h.api.fitToWidth());
    // (608 - 8) px over a 60 s recording.
    expect(ops.setPixelsPerSecond).toHaveBeenCalledWith(10);
    await h.unmount();
  });

  it('a zoom other than the one kept is put back through the zoom', async () => {
    localStorage.clear();
    writeTimelineView('doc-10', { pixelsPerSecond: 40, left: 5 });
    const ops = makeOps({ document: { id: 'doc-10' }, pixelsPerSecond: 10 });
    const h = await mount(ops);
    await h.step(() => h.api.openView());
    expect(ops.setPixelsPerSecond).toHaveBeenCalledWith(40);
    await h.setInputs({ args: [{ ...ops, pixelsPerSecond: 40 }] });
    expect(box(h).scrollLeft).toBe(200);
    await h.unmount();
    localStorage.clear();
  });
});

// A row entered brings its segment's box into view, by one rule: while
// paused and not wholly in view, its start a quarter of the way in.
describe('useTimelineOperations: a row brings its box into view', () => {
  const box = (h) => h.container.firstChild;
  // 10 px/s over a view 200 px wide, opened at the start.
  const opened = async (over = {}) => {
    localStorage.clear();
    writeTimelineView('doc-r', { pixelsPerSecond: 10, left: 0 });
    const ops = makeOps({ document: { id: 'doc-r' }, playingNow: () => false, ...over });
    const h = await mount(ops);
    Object.defineProperty(box(h), 'clientWidth', { value: 200, configurable: true });
    await h.step(() => h.api.openView());
    return { h, ops };
  };

  it('moves a box out of view a quarter of the way in, and leaves one in view alone', async () => {
    const { h, ops } = await opened();
    // 30 to 32 s is 300 to 320 px: its start at 50 px into the view.
    await h.step(() => h.api.revealRange({ start: 30, end: 32 }));
    expect(box(h).scrollLeft).toBe(250);
    // Wholly in view (310 to 330 px of 250 to 450): nothing moves.
    await h.step(() => h.api.revealRange({ start: 31, end: 33 }));
    expect(box(h).scrollLeft).toBe(250);
    // Partly out (440 to 460 px): its start a quarter of the way in.
    await h.step(() => h.api.revealRange({ start: 44, end: 46 }));
    expect(box(h).scrollLeft).toBe(390);
    // A box wider than the view shows its start, the same each time.
    await h.step(() => h.api.revealRange({ start: 10, end: 40 }));
    expect(box(h).scrollLeft).toBe(50);
    await h.step(() => h.api.revealRange({ start: 10, end: 40 }));
    expect(box(h).scrollLeft).toBe(50);
    // Neither the zoom nor playback moved.
    expect(ops.setPixelsPerSecond).not.toHaveBeenCalled();
    expect(ops.setCurrentTime).not.toHaveBeenCalled();
    await h.unmount();
    localStorage.clear();
  });

  it('does nothing while the recording plays', async () => {
    const { h } = await opened({ playingNow: () => true });
    await h.step(() => h.api.revealRange({ start: 30, end: 32 }));
    expect(box(h).scrollLeft).toBe(0);
    await h.unmount();
    localStorage.clear();
  });

  it('does nothing before the view it opens on is back', async () => {
    localStorage.clear();
    const h = await mount(makeOps({ document: { id: 'doc-s' }, playingNow: () => false }));
    Object.defineProperty(box(h), 'clientWidth', { value: 200, configurable: true });
    await h.step(() => h.api.revealRange({ start: 30, end: 32 }));
    expect(box(h).scrollLeft).toBe(0);
    await h.unmount();
  });
});

// A proposal's edge is dragged as a segment's is. It stays a proposal, kept
// with the proposals, stops at the next proposal, and a selected one stays
// selected at its new times.
describe("useTimelineOperations: a proposal's edge", () => {
  const grab = (clientX) => ({ clientX, stopPropagation: vi.fn(), preventDefault: vi.fn() });
  const move = (clientX) => {
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX }));
    raf.pump();
  };
  const release = () => document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));

  it('moves, stops at the next proposal, and is kept as a proposal', async () => {
    const proposals = [
      { id: 'vad-1.000-2.000', timeBegin: 1, timeEnd: 2 },
      { id: 'vad-3.000-4.000', timeBegin: 3, timeEnd: 4 },
    ];
    const reshape = vi.fn();
    const doc = { alignmentTokens: [], updateAlignmentBounds: vi.fn() };
    const ops = makeOps({ doc, vad: { proposals, reshape }, playedAs: vi.fn() });
    const h = await mount(ops);
    await h.step(() => h.api.handleResizeStart(grab(20), proposals[0].id, 'right'));
    await h.step(() => move(25));
    expect(h.api.tempTokenBounds).toEqual({ start: 1, end: 2.5 });
    await h.step(() => move(45));
    expect(h.api.tempTokenBounds).toEqual({ start: 1, end: 3 });
    await h.step(() => release());
    expect(doc.updateAlignmentBounds).not.toHaveBeenCalled();
    const [edit, action] = reshape.mock.calls[0];
    expect(action).toBe('retime');
    expect(
      edit([
        { timeBegin: 1, timeEnd: 2 },
        { timeBegin: 3, timeEnd: 4 },
      ]),
    ).toEqual([
      { timeBegin: 1, timeEnd: 3 },
      { timeBegin: 3, timeEnd: 4 },
    ]);
    // Selected, it stays selected under its new id, its times.
    const keep = ops.setSelection.mock.calls.at(-1)[0];
    const sel = { start: 1, end: 2, kind: 'proposal', id: 'vad-1.000-2.000' };
    expect(keep(sel)).toEqual({ start: 1, end: 3, kind: 'proposal', id: 'vad-1.000-3.000' });
    const other = { start: 3, end: 4, kind: 'proposal', id: 'vad-3.000-4.000' };
    expect(keep(other)).toBe(other);
    // So does what was played of it.
    expect(ops.playedAs).toHaveBeenCalledExactlyOnceWith('vad-1.000-2.000', 'vad-1.000-3.000');
    await h.unmount();
  });

  // REV M3: an edge dragged into a segment stored a proposal under it, which
  // the tab hides, so the proposal went with no word.
  it("stops at a segment as at a proposal, and passes another speaker's", async () => {
    const proposals = [{ id: 'vad-1.000-2.000', timeBegin: 1, timeEnd: 2 }];
    const reshape = vi.fn();
    const doc = {
      alignmentTokens: [{ id: 's', metadata: { timeBegin: 3, timeEnd: 4 } }],
      updateAlignmentBounds: vi.fn(),
    };
    const ops = makeOps({ doc, vad: { proposals, reshape } });
    const h = await mount(ops);
    await h.step(() => h.api.handleResizeStart(grab(20), proposals[0].id, 'right'));
    await h.step(() => move(45));
    expect(h.api.tempTokenBounds).toEqual({ start: 1, end: 3 });
    await h.step(() => release());
    await h.unmount();
    // A labelled proposal beside another speaker's segment may cross it.
    const ana = [{ id: 'vad-1.000-2.000', timeBegin: 1, timeEnd: 2, speaker: 'Ana' }];
    const doc2 = {
      alignmentTokens: [{ id: 's', metadata: { timeBegin: 3, timeEnd: 4, speaker: 'Ben' } }],
      updateAlignmentBounds: vi.fn(),
    };
    const ops2 = makeOps({ doc: doc2, vad: { proposals: ana, reshape } });
    const h2 = await mount(ops2);
    await h2.step(() => h2.api.handleResizeStart(grab(20), ana[0].id, 'right'));
    await h2.step(() => move(45));
    expect(h2.api.tempTokenBounds).toEqual({ start: 1, end: 4.5 });
    await h2.step(() => release());
    await h2.unmount();
  });
});

describe('useTimelineOperations: Esc during an edge drag', () => {
  it('puts the edge back and writes nothing', async () => {
    const own = { id: 'a', metadata: { timeBegin: 1, timeEnd: 2 } };
    const doc = { alignmentTokens: [own], updateAlignmentBounds: vi.fn() };
    const ops = makeOps({ doc });
    const h = await mount(ops);
    const grab = { clientX: 20, stopPropagation: vi.fn(), preventDefault: vi.fn() };
    await h.step(() => h.api.handleResizeStart(grab, 'a', 'right'));
    await h.step(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 25 }));
      raf.pump();
    });
    expect(h.api.tempTokenBounds).toEqual({ start: 1, end: 2.5 });
    await h.step(() =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(h.api.tempTokenBounds).toBeNull();
    expect(h.api.isResizing).toBe(false);
    await h.step(() => document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })));
    expect(doc.updateAlignmentBounds).not.toHaveBeenCalled();
    expect(ops.selectBlock).not.toHaveBeenCalled();
    await h.unmount();
  });
});

describe('useTimelineOperations: a still press on a grip', () => {
  it('is a click on its block', async () => {
    const own = { id: 'a', metadata: { timeBegin: 1, timeEnd: 2 } };
    const doc = { alignmentTokens: [own], updateAlignmentBounds: vi.fn() };
    const ops = makeOps({ doc });
    const h = await mount(ops);
    const grab = { clientX: 20, stopPropagation: vi.fn(), preventDefault: vi.fn() };
    await h.step(() => h.api.handleResizeStart(grab, 'a', 'right'));
    await h.step(() => document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })));
    expect(doc.updateAlignmentBounds).not.toHaveBeenCalled();
    expect(ops.selectBlock).toHaveBeenCalledWith('a', 2);
    await h.unmount();
  });
});

// ASTRA F3: the segment changed while the grip was held (a save refused
// read the document again). A still release wrote the times seen at the
// press back over the new ones. Now it writes nothing, and a real drag over
// a segment that changed underneath is dropped, the block showing the
// document's times.
describe('useTimelineOperations: a segment changed while its grip is held', () => {
  const grab = (clientX) => ({ clientX, stopPropagation: vi.fn(), preventDefault: vi.fn() });
  const changed = (doc) => {
    doc.alignmentTokens = [{ id: 'a', metadata: { timeBegin: 1, timeEnd: 9 } }];
  };

  it('writes nothing on a still release', async () => {
    const doc = {
      alignmentTokens: [{ id: 'a', metadata: { timeBegin: 1, timeEnd: 2 } }],
      updateAlignmentBounds: vi.fn(),
    };
    const ops = makeOps({ doc });
    const h = await mount(ops);
    await h.step(() => h.api.handleResizeStart(grab(10), 'a', 'left'));
    changed(doc);
    await h.step(() => document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })));
    expect(doc.updateAlignmentBounds).not.toHaveBeenCalled();
    await h.unmount();
  });

  it('drops a drag', async () => {
    const doc = {
      alignmentTokens: [{ id: 'a', metadata: { timeBegin: 1, timeEnd: 2 } }],
      updateAlignmentBounds: vi.fn(),
    };
    const h = await mount(makeOps({ doc }));
    await h.step(() => h.api.handleResizeStart(grab(10), 'a', 'left'));
    await h.step(() => {
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 5 }));
      raf.pump();
    });
    changed(doc);
    await h.step(() => document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })));
    expect(doc.updateAlignmentBounds).not.toHaveBeenCalled();
    expect(h.api.tempTokenBounds).toBeNull();
    await h.unmount();
  });
});

// A dragged edge stops at a neighbour it may not overlap as stored, so an
// edge aimed at an unlabelled neighbour's lands on it. Cross-talk, two
// different speakers, may still be dragged over.
describe('useTimelineOperations: an edge beside other segments', () => {
  const grab = (clientX) => ({ clientX, stopPropagation: vi.fn(), preventDefault: vi.fn() });
  const move = (clientX) => {
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX }));
    raf.pump();
  };
  const release = () => document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  const seg = (id, timeBegin, timeEnd, speaker) => ({
    id,
    metadata: { timeBegin, timeEnd, ...(speaker ? { speaker } : {}) },
  });

  it.each([1, 2, 4])(
    'a slip of %i px into an unlabelled neighbour stops at its edge',
    async (px) => {
      const own = seg('a', 1, 2);
      const doc = {
        alignmentTokens: [own, seg('b', 3, 4)],
        updateAlignmentBounds: vi.fn(async () => true),
      };
      const h = await mount(makeOps({ doc }));
      await h.step(() => h.api.handleResizeStart(grab(20), own.id, 'right'));
      await h.step(() => move(30 + px));
      expect(h.api.tempTokenBounds).toEqual({ start: 1, end: 3 });
      await h.step(() => release());
      expect(doc.updateAlignmentBounds).toHaveBeenCalledWith('a', { timeBegin: 1, timeEnd: 3 });
      await h.unmount();
    },
  );

  it('goes over another speaker and stops at the same speaker', async () => {
    const own = seg('a', 1, 2, 'Ana');
    const doc = {
      alignmentTokens: [own, seg('b', 3, 4, 'Ben'), seg('c', 5, 6, 'Ana')],
      updateAlignmentBounds: vi.fn(async () => true),
    };
    const h = await mount(makeOps({ doc }));
    await h.step(() => h.api.handleResizeStart(grab(20), own.id, 'right'));
    await h.step(() => move(80));
    expect(h.api.tempTokenBounds).toEqual({ start: 1, end: 5 });
    await h.step(() => release());
    await h.unmount();
  });
});
