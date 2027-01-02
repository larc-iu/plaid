// A radix-2 fast Fourier transform, in place, for the pitch tracker and the
// spectrogram.

/** `transform(re, im)` of `size` points, `size` a power of two. */
export function createFft(size) {
  const cos = new Float64Array(size / 2);
  const sin = new Float64Array(size / 2);
  for (let i = 0; i < size / 2; i += 1) {
    cos[i] = Math.cos((2 * Math.PI * i) / size);
    sin[i] = Math.sin((2 * Math.PI * i) / size);
  }
  const reversed = new Uint32Array(size);
  for (let i = 1; i < size; i += 1) {
    reversed[i] = (reversed[i >> 1] >> 1) | (i & 1 ? size >> 1 : 0);
  }
  return (re, im) => {
    for (let i = 0; i < size; i += 1) {
      const j = reversed[i];
      if (j <= i) continue;
      const r = re[i];
      re[i] = re[j];
      re[j] = r;
      const m = im[i];
      im[i] = im[j];
      im[j] = m;
    }
    for (let half = 1; half < size; half *= 2) {
      const step = size / (2 * half);
      for (let k = 0; k < half; k += 1) {
        const c = cos[k * step];
        const s = -sin[k * step];
        for (let a = k; a < size; a += 2 * half) {
          const b = a + half;
          const r = re[b] * c - im[b] * s;
          const m = re[b] * s + im[b] * c;
          re[b] = re[a] - r;
          im[b] = im[a] - m;
          re[a] += r;
          im[a] += m;
        }
      }
    }
  };
}

/**
 * The power spectra of two real signals from one transform: `re` and `im`
 * hold one each, and come back holding the power at every point.
 */
export function powerOfTwo(transform, re, im) {
  transform(re, im);
  const size = re.length;
  for (let k = 0; k <= size / 2; k += 1) {
    const j = (size - k) % size;
    const ar = (re[k] + re[j]) / 2;
    const ai = (im[k] - im[j]) / 2;
    const br = (im[k] + im[j]) / 2;
    const bi = (re[j] - re[k]) / 2;
    const a = ar * ar + ai * ai;
    const b = br * br + bi * bi;
    re[k] = a;
    re[j] = a;
    im[k] = b;
    im[j] = b;
  }
}
