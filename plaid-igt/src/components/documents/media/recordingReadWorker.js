// The worker side of readRecording: one recording's link in, its progress,
// its envelope as it comes (a WAV) and the file itself out.

import { readArriving } from './recordingStream.js';

self.onmessage = async ({ data: { url, envelope } }) => {
  try {
    // Kept out of the HTTP cache: a read writing the link's cache entry holds
    // it, and the player's range requests on the same link waited behind it
    // until the whole file was in. The page keeps the file it gets.
    const response = await fetch(url, { cache: 'no-store' });
    await readArriving(response, {
      envelope,
      post: (message, transfer) => self.postMessage(message, transfer ?? []),
    });
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error?.message ?? error) });
  }
};
