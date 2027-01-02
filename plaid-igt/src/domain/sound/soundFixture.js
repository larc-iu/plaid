// Made-up sounds for the tests, worked out from a formula so that no
// recording is kept here. Every clip is 2 s of mono at 16 kHz.

export const CLIP_RATE = 16000;
const SECONDS = 2;

// Noise from -1 to 1 that is the same every time.
const noise = (seed) => {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return s / 0x3fffffff - 1;
  };
};

// A voice: the harmonics of `hz(t)` up to 4 kHz, each weaker than the last,
// times `loud(t)`, with `hiss` of noise under it.
const voice = ({ hz, loud = () => 0.3, tilt = 1, first = 1, hiss = 0, seed = 1 }) => {
  const out = new Float32Array(SECONDS * CLIP_RATE);
  const random = noise(seed);
  let phase = 0;
  for (let i = 0; i < out.length; i += 1) {
    const t = (i + 0.5) / CLIP_RATE;
    const f = hz(t);
    phase += f / CLIP_RATE;
    let sum = 0;
    for (let h = first; h * f < 4000 && h <= 20; h += 1) {
      sum += Math.sin(2 * Math.PI * h * phase) / h ** tilt;
    }
    out[i] = loud(t) * sum * 0.5 + hiss * random();
  }
  return out;
};

const between = (a, b, t) => a * (b / a) ** (t / SECONDS);

/** `{ name: () => Float32Array }` */
export const CLIPS = {
  level: () => voice({ hz: () => 120 }),
  rise: () => voice({ hz: (t) => between(90, 300, t) }),
  fall: () =>
    voice({ hz: (t) => between(400, 150, t), loud: (t) => 0.4 * Math.sin((Math.PI * t) / 2) }),
  // Three levels with silence between them, as of three syllables.
  steps: () =>
    voice({
      hz: (t) => (t < 0.6 ? 130 : t < 1.3 ? 155 : 185),
      loud: (t) =>
        (t > 0.1 && t < 0.5) || (t > 0.7 && t < 1.2) || (t > 1.4 && t < 1.9) ? 0.35 : 0,
      hiss: 0.0005,
    }),
  // Dying away into noise.
  fading: () => voice({ hz: () => 210, loud: (t) => 0.5 * 10 ** (-1.5 * t), hiss: 0.004, seed: 7 }),
  vibrato: () => voice({ hz: (t) => 180 + 12 * Math.sin(2 * Math.PI * 5 * t), tilt: 2 }),
  // No fundamental, as of a voice through a telephone.
  telephone: () => voice({ hz: (t) => between(140, 110, t), first: 3, hiss: 0.01, seed: 3 }),
  hiss: () => voice({ hz: () => 100, loud: () => 0, hiss: 0.1, seed: 5 }),
};
