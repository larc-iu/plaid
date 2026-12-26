// The sound a page's media element puts out, kept so a test can check what was
// heard and not only what the element's clock says.

/** Before the page loads: every element that plays has its sound kept, from its first play on. */
export const keepSound = (page) =>
  page.addInitScript(() => {
    window.__sound = [];
    const RATE = 16000;
    let context = null;
    const kept = new WeakSet();
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!kept.has(this)) {
        kept.add(this);
        context ??= new AudioContext({ sampleRate: RATE });
        const keeper = context.createScriptProcessor(1024, 1, 1);
        keeper.onaudioprocess = (e) => window.__sound.push(e.inputBuffer.getChannelData(0).slice());
        context.createMediaElementSource(this).connect(keeper);
        keeper.connect(context.destination);
        context.resume();
      }
      return play.call(this);
    };
  });

/**
 * The first and the last moment of the recording heard since the last call, in
 * seconds, for a recording whose tone tells its time: `base` Hz at its start
 * and `slope` Hz more each second. Null when under half a second was heard.
 */
export const heard = (page, { base, slope }) =>
  page.evaluate(
    ({ base, slope }) => {
      const RATE = 16000;
      const WINDOW = 3200;
      const samples = window.__sound.flatMap((part) => [...part]);
      window.__sound = [];
      const loud = (v) => Math.abs(v) > 1e-3;
      const from = samples.findIndex(loud);
      const to = samples.findLastIndex(loud) + 1;
      if (from < 0 || to - from < RATE / 2) return null;
      // The strongest pitch of a fifth of a second, which is the time of its
      // middle.
      const timeAt = (at) => {
        let best = { power: 0, hz: 0 };
        for (let hz = base; hz < 4000; hz += 1) {
          let re = 0;
          let im = 0;
          for (let i = 0; i < WINDOW; i += 1) {
            const angle = (2 * Math.PI * hz * i) / RATE;
            re += samples[at + i] * Math.cos(angle);
            im += samples[at + i] * Math.sin(angle);
          }
          const power = re * re + im * im;
          if (power > best.power) best = { power, hz };
        }
        return (best.hz - base) / slope;
      };
      const half = WINDOW / 2 / RATE;
      return { start: timeAt(from) - half, end: timeAt(to - WINDOW) + half };
    },
    { base, slope },
  );
