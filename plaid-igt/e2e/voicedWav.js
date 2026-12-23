// A recording speech detection hears speech in, made by arithmetic, since the
// repository keeps no recorded voice: a buzz at a low voice's pitch through
// the resonances of four vowels in turn, a syllable each fifth of a second,
// where `stretches` (`[begin, end]`, in seconds) say, and near silence
// between. 16 kHz mono, 16 bits.

const RATE = 16000;
const SYLLABLE = 0.2;
// The first three resonances of a, i, u and e, in Hz.
const VOWELS = [
  [730, 1090, 2440],
  [270, 2290, 3010],
  [300, 870, 2240],
  [530, 1840, 2480],
];
const WIDTHS = [80, 100, 140];

export function voicedWav(seconds, stretches) {
  const n = Math.round(seconds * RATE);
  const out = new Float64Array(n);
  for (const [begin, end] of stretches) {
    const from = Math.round(begin * RATE);
    const to = Math.min(n, Math.round(end * RATE));
    const mem = WIDTHS.map(() => [0, 0]);
    let phase = 0;
    for (let i = from; i < to; i++) {
      const at = (i - from) / RATE;
      // The pitch falls over a stretch and wavers, as a voice's does.
      phase += (135 - 8 * at + 5 * Math.sin(2 * Math.PI * 3 * at)) / RATE;
      let x = 0;
      if (phase >= 1) {
        phase -= 1;
        x = 1;
      }
      const vowel = VOWELS[Math.floor(at / SYLLABLE) % VOWELS.length];
      WIDTHS.forEach((width, k) => {
        const r = Math.exp((-Math.PI * width) / RATE);
        const [y1, y2] = mem[k];
        const y = x + 2 * r * Math.cos((2 * Math.PI * vowel[k]) / RATE) * y1 - r * r * y2;
        mem[k] = [y, y1];
        x = y * (1 - r);
      });
      out[i] = x * Math.sin((Math.PI * (at % SYLLABLE)) / SYLLABLE) ** 0.5;
    }
  }
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0) || 1;
  const wav = Buffer.alloc(44 + n * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + n * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(RATE, 24);
  wav.writeUInt32LE(RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(n * 2, 40);
  out.forEach((v, i) => wav.writeInt16LE(Math.round((v / peak) * 16000), 44 + i * 2));
  return wav;
}
