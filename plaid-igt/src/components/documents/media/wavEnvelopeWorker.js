// The worker side of wavEnvelopeOffThread: one recording in, its envelope out.

import { envelopeBuffers, wavEnvelopeOf } from './wavEnvelope.js';

const noPause = () => Promise.resolve();

self.onmessage = async ({ data: { blob, duration, perChannel } }) => {
  try {
    const result = await wavEnvelopeOf(blob, duration, perChannel, { pause: noPause });
    self.postMessage({ result }, envelopeBuffers(result));
  } catch (error) {
    self.postMessage({ error: String(error?.message ?? error) });
  }
};
